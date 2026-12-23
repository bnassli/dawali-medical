import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import {
  auditLogs,
  crmAppointments,
  crmCalls,
  crmContacts,
  crmInquiries,
  crmMissedCalls,
  crmOptions,
  crmTasks,
  patientExternalIds,
  patients,
  users,
} from "@/db/schema";
import { writeAudit, type Tx } from "@/modules/audit/service";
import { EXTERNAL_ID_SYSTEMS } from "@/modules/patients/constants";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { hasPermission, requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import {
  CrmConflictError,
  CrmError,
  isAfterHours,
  meta,
  minutesWaiting,
  optionalText,
  text,
} from "./common";
import {
  CONTACT_LANGUAGES,
  NO_ANSWER_WHATSAPP_AFTER,
  OPEN_INQUIRY_STATUSES,
  PENDING_APPOINTMENT_STATUSES,
  type AppointmentStatus,
  type CallOutcome,
  type ContactLanguage,
  type InquiryStatus,
  type ReconciliationStatus,
  type TaskTeam,
} from "./constants";
import { requireOption } from "./options";
import { digitsOf, formatPhone, phoneKey, phoneTail } from "./phone";

/**
 * C1 (ADR-046): people and their inquiries. A contact is one person; a shared
 * number (a family) gives several contacts, and staff confirm which person before
 * linking a contact to a patient file.
 */

const uuid = z.string().uuid();

const inquiryFields = {
  interestId: uuid,
  sourceId: uuid,
  channelId: uuid,
  branchId: uuid,
  campaign: optionalText(200),
};

export const createContactSchema = z.object({
  /** Chosen by the screen, so a repeated submit is not a second person. */
  id: uuid,
  inquiryId: uuid,
  fullName: text(120).min(1, "Write the caller's name."),
  phone: text(40),
  language: z.enum(CONTACT_LANGUAGES).default("ar"),
  ...inquiryFields,
});
export type CreateContactInput = z.input<typeof createContactSchema>;

/** Load a contact for a change, under its row lock, checking the version the screen was based on. */
export async function lockContact(tx: Tx, id: string, expectedVersion?: number) {
  const [row] = await tx.select().from(crmContacts).where(eq(crmContacts.id, id)).limit(1).for("update");
  if (!row) throw new CrmError("Unknown caller.", "unknownContact");
  if (expectedVersion !== undefined && row.version !== expectedVersion) throw new CrmConflictError();
  return row;
}

async function bumpContact(tx: Tx, id: string, actor: ActorContext, set: Partial<typeof crmContacts.$inferInsert> = {}) {
  await tx
    .update(crmContacts)
    .set({ ...set, version: sql`${crmContacts.version} + 1`, updatedAt: new Date(), updatedBy: actor.userId })
    .where(eq(crmContacts.id, id));
}

async function insertInquiry(
  tx: Tx,
  actor: ActorContext,
  contactId: string,
  input: { id: string; interestId: string; sourceId: string; channelId: string; branchId: string; campaign: string | null },
  now: Date,
  timeZone: string,
) {
  await requireOption(tx, input.interestId, "interest");
  await requireOption(tx, input.sourceId, "source");
  await requireOption(tx, input.channelId, "channel");
  await requireOption(tx, input.branchId, "branch");
  await tx.insert(crmInquiries).values({
    id: input.id,
    contactId,
    interestOptionId: input.interestId,
    sourceOptionId: input.sourceId,
    channelOptionId: input.channelId,
    branchOptionId: input.branchId,
    campaign: input.campaign,
    afterHours: isAfterHours(now, timeZone),
    createdBy: actor.userId,
    createdAt: now,
    updatedBy: actor.userId,
    updatedAt: now,
  });
}

/** Register a new person with their first inquiry. Resolves missed calls from the same number. */
export async function createContact(
  db: Database,
  actor: ActorContext,
  raw: CreateContactInput,
  clock: { now?: Date; timeZone: string },
): Promise<{ id: string; replayed: boolean }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_contact" });
  const input = createContactSchema.parse(raw);
  const key = phoneKey(input.phone);
  if (!key) throw new CrmError("Write the full phone number.", "badPhone");
  const now = clock.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm_contact:${input.id}`}, 0))`);
    const [existing] = await tx.select().from(crmContacts).where(eq(crmContacts.id, input.id)).limit(1);
    if (existing) {
      if (existing.createdBy !== actor.userId) throw new CrmError("This id was already used.", "idUsed");
      return { id: existing.id, replayed: true };
    }
    await tx.insert(crmContacts).values({
      id: input.id,
      fullName: input.fullName,
      phoneDisplay: input.phone.trim(),
      phoneKey: key,
      language: input.language,
      ownerUserId: actor.userId,
      createdBy: actor.userId,
      createdAt: now,
      updatedBy: actor.userId,
      updatedAt: now,
    });
    await insertInquiry(tx, actor, input.id, { ...input, id: input.inquiryId }, now, clock.timeZone);
    const resolved = await tx
      .update(crmMissedCalls)
      .set({ resolvedAt: now, resolvedBy: actor.userId, contactId: input.id })
      .where(and(eq(crmMissedCalls.phoneKey, key), isNull(crmMissedCalls.resolvedAt)))
      .returning({ id: crmMissedCalls.id });
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.contact_create",
      entityType: "crm_contact",
      entityId: input.id,
      after: { ...input, phoneKey: key, resolvedMissedCalls: resolved.map((r) => r.id) },
      metadata: meta(actor),
    });
    return { id: input.id, replayed: false };
  });
}

export const contactFromPatientSchema = z.object({
  id: uuid,
  inquiryId: uuid,
  patientId: uuid,
  language: z.enum(CONTACT_LANGUAGES).default("ar"),
  ...inquiryFields,
});
export type ContactFromPatientInput = z.input<typeof contactFromPatientSchema>;

/**
 * Open a CRM card for a patient who already has a file (found by number, name or
 * file number). The staff member picked that patient, so the link is confirmed.
 */
export async function createContactFromPatient(
  db: Database,
  actor: ActorContext,
  raw: ContactFromPatientInput,
  clock: { now?: Date; timeZone: string },
): Promise<{ id: string; replayed: boolean }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_contact" });
  await requirePermission(db, actor, PERMISSIONS.PATIENT_READ, { entityType: "patient", patientId: raw.patientId });
  const input = contactFromPatientSchema.parse(raw);
  const now = clock.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm_contact:${input.id}`}, 0))`);
    const [existing] = await tx.select().from(crmContacts).where(eq(crmContacts.id, input.id)).limit(1);
    if (existing) {
      if (existing.createdBy !== actor.userId) throw new CrmError("This id was already used.", "idUsed");
      return { id: existing.id, replayed: true };
    }
    const [p] = await tx.select().from(patients).where(eq(patients.id, input.patientId)).limit(1);
    if (!p) throw new CrmError("Unknown patient.", "unknownPatient");
    const key = p.phone ? phoneKey(p.phone) : null;
    if (!key) throw new CrmError("This patient's file has no usable phone number.", "patientNoPhone");
    const fullName = [p.firstName, p.middleName, p.lastName].filter(Boolean).join(" ");
    await tx.insert(crmContacts).values({
      id: input.id,
      fullName,
      phoneDisplay: p.phone!.trim(),
      phoneKey: key,
      language: input.language,
      ownerUserId: actor.userId,
      patientId: p.id,
      createdBy: actor.userId,
      createdAt: now,
      updatedBy: actor.userId,
      updatedAt: now,
    });
    await insertInquiry(tx, actor, input.id, { ...input, id: input.inquiryId }, now, clock.timeZone);
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.contact_create",
      entityType: "crm_contact",
      entityId: input.id,
      patientId: p.id,
      after: { ...input, fullName, phoneKey: key, fromPatient: true },
      metadata: meta(actor),
    });
    return { id: input.id, replayed: false };
  });
}

export const openInquirySchema = z.object({ id: uuid, contactId: uuid, ...inquiryFields });
export type OpenInquiryInput = z.input<typeof openInquirySchema>;

/** A new request from a known person: its own source and status; earlier inquiries stay as they were. */
export async function openInquiry(
  db: Database,
  actor: ActorContext,
  raw: OpenInquiryInput,
  clock: { now?: Date; timeZone: string },
): Promise<{ id: string; replayed: boolean }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_inquiry" });
  const input = openInquirySchema.parse(raw);
  const now = clock.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm_inquiry:${input.id}`}, 0))`);
    const [existing] = await tx.select().from(crmInquiries).where(eq(crmInquiries.id, input.id)).limit(1);
    if (existing) {
      if (existing.createdBy !== actor.userId) throw new CrmError("This id was already used.", "idUsed");
      return { id: existing.id, replayed: true };
    }
    const contact = await lockContact(tx, input.contactId);
    await insertInquiry(tx, actor, contact.id, input, now, clock.timeZone);
    await bumpContact(tx, contact.id, actor);
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.inquiry_open",
      entityType: "crm_inquiry",
      entityId: input.id,
      patientId: contact.patientId,
      after: input,
      metadata: meta(actor),
    });
    return { id: input.id, replayed: false };
  });
}

// ------------------------------------------------------------ contact changes

const versioned = z.object({ contactId: uuid, expectedVersion: z.number().int().positive() });

/** Take a caller (null releases them). Giving one to someone else needs crm.manage. */
export async function setContactOwner(
  db: Database,
  actor: ActorContext,
  raw: { contactId: string; expectedVersion: number; ownerUserId: string | null },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_contact", entityId: raw.contactId });
  const input = versioned.extend({ ownerUserId: uuid.nullable() }).parse(raw);
  if (input.ownerUserId !== null && input.ownerUserId !== actor.userId) {
    await requirePermission(db, actor, PERMISSIONS.CRM_MANAGE, { entityType: "crm_contact", entityId: input.contactId });
  }
  await db.transaction(async (tx) => {
    const c = await lockContact(tx, input.contactId, input.expectedVersion);
    if (input.ownerUserId) {
      const [u] = await tx.select({ id: users.id, isActive: users.isActive }).from(users).where(eq(users.id, input.ownerUserId)).limit(1);
      if (!u || !u.isActive) throw new CrmError("Unknown user.", "unknownUser");
    }
    await bumpContact(tx, c.id, actor, { ownerUserId: input.ownerUserId });
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.contact_owner",
      entityType: "crm_contact",
      entityId: c.id,
      patientId: c.patientId,
      before: { ownerUserId: c.ownerUserId },
      after: { ownerUserId: input.ownerUserId },
      metadata: meta(actor),
    });
  });
}

/** The person asked to stop (or allowed again) marketing messages. Service calls continue. */
export async function setNoMarketing(
  db: Database,
  actor: ActorContext,
  raw: { contactId: string; expectedVersion: number; noMarketing: boolean },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_contact", entityId: raw.contactId });
  const input = versioned.extend({ noMarketing: z.boolean() }).parse(raw);
  await db.transaction(async (tx) => {
    const c = await lockContact(tx, input.contactId, input.expectedVersion);
    await bumpContact(tx, c.id, actor, { noMarketing: input.noMarketing });
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.contact_marketing",
      entityType: "crm_contact",
      entityId: c.id,
      patientId: c.patientId,
      before: { noMarketing: c.noMarketing },
      after: { noMarketing: input.noMarketing },
      metadata: meta(actor),
    });
  });
}

/** Correct the name or the language of the person. */
export async function updateContact(
  db: Database,
  actor: ActorContext,
  raw: { contactId: string; expectedVersion: number; fullName: string; language: ContactLanguage },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_contact", entityId: raw.contactId });
  const input = versioned.extend({ fullName: text(120).min(1), language: z.enum(CONTACT_LANGUAGES) }).parse(raw);
  await db.transaction(async (tx) => {
    const c = await lockContact(tx, input.contactId, input.expectedVersion);
    await bumpContact(tx, c.id, actor, { fullName: input.fullName, language: input.language });
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.contact_update",
      entityType: "crm_contact",
      entityId: c.id,
      patientId: c.patientId,
      before: { fullName: c.fullName, language: c.language },
      after: { fullName: input.fullName, language: input.language },
      metadata: meta(actor),
    });
  });
}

/**
 * Link the person to a patient file (null unlinks). Staff confirm it is the same
 * person — the screen asks, because a number can be shared by a family.
 */
export async function linkContactPatient(
  db: Database,
  actor: ActorContext,
  raw: { contactId: string; expectedVersion: number; patientId: string | null },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_contact", entityId: raw.contactId });
  await requirePermission(db, actor, PERMISSIONS.PATIENT_READ, { entityType: "patient", patientId: raw.patientId });
  const input = versioned.extend({ patientId: uuid.nullable() }).parse(raw);
  await db.transaction(async (tx) => {
    const c = await lockContact(tx, input.contactId, input.expectedVersion);
    if (input.patientId) {
      const [p] = await tx.select({ id: patients.id }).from(patients).where(eq(patients.id, input.patientId)).limit(1);
      if (!p) throw new CrmError("Unknown patient.", "unknownPatient");
    }
    await bumpContact(tx, c.id, actor, { patientId: input.patientId });
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: input.patientId ? "crm.contact_link_patient" : "crm.contact_unlink_patient",
      entityType: "crm_contact",
      entityId: c.id,
      patientId: input.patientId ?? c.patientId,
      before: { patientId: c.patientId },
      after: { patientId: input.patientId },
      metadata: meta(actor),
    });
  });
}

// ------------------------------------------------------------ branch transfer

async function lockInquiry(tx: Tx, id: string, expectedVersion?: number) {
  const [row] = await tx.select().from(crmInquiries).where(eq(crmInquiries.id, id)).limit(1).for("update");
  if (!row) throw new CrmError("Unknown inquiry.", "unknownInquiry");
  if (expectedVersion !== undefined && row.version !== expectedVersion) throw new CrmConflictError();
  return row;
}
export { lockInquiry };

async function bumpInquiry(tx: Tx, id: string, actor: ActorContext, set: Partial<typeof crmInquiries.$inferInsert>, now = new Date()) {
  await tx
    .update(crmInquiries)
    .set({ ...set, version: sql`${crmInquiries.version} + 1`, updatedAt: now, updatedBy: actor.userId })
    .where(eq(crmInquiries.id, id));
}
export { bumpInquiry };

const inquiryVersioned = z.object({ inquiryId: uuid, expectedVersion: z.number().int().positive() });

/** Send an open inquiry to another branch; it stays with this branch until that branch accepts it. */
export async function requestBranchTransfer(
  db: Database,
  actor: ActorContext,
  raw: { inquiryId: string; expectedVersion: number; toBranchId: string },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_inquiry", entityId: raw.inquiryId });
  const input = inquiryVersioned.extend({ toBranchId: uuid }).parse(raw);
  await db.transaction(async (tx) => {
    const q = await lockInquiry(tx, input.inquiryId, input.expectedVersion);
    if (!OPEN_INQUIRY_STATUSES.includes(q.status as InquiryStatus)) throw new CrmError("This inquiry is closed.", "inquiryClosed");
    if (q.branchOptionId === input.toBranchId) throw new CrmError("The inquiry is already with this branch.", "sameBranch");
    await requireOption(tx, input.toBranchId, "branch");
    const now = new Date();
    await bumpInquiry(tx, q.id, actor, { transferToBranchOptionId: input.toBranchId, transferRequestedBy: actor.userId, transferRequestedAt: now }, now);
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.inquiry_transfer_request",
      entityType: "crm_inquiry",
      entityId: q.id,
      before: { branchOptionId: q.branchOptionId },
      after: { transferToBranchOptionId: input.toBranchId },
      metadata: meta(actor),
    });
  });
}

/** The other branch takes the inquiry (accept) or the transfer is withdrawn (cancel). */
export async function resolveBranchTransfer(
  db: Database,
  actor: ActorContext,
  raw: { inquiryId: string; expectedVersion: number; accept: boolean },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_inquiry", entityId: raw.inquiryId });
  const input = inquiryVersioned.extend({ accept: z.boolean() }).parse(raw);
  await db.transaction(async (tx) => {
    const q = await lockInquiry(tx, input.inquiryId, input.expectedVersion);
    if (!q.transferToBranchOptionId) throw new CrmError("There is no transfer waiting.", "noTransfer");
    const now = new Date();
    await bumpInquiry(
      tx,
      q.id,
      actor,
      {
        ...(input.accept ? { branchOptionId: q.transferToBranchOptionId } : {}),
        transferToBranchOptionId: null,
        transferRequestedBy: null,
        transferRequestedAt: null,
      },
      now,
    );
    if (input.accept) {
      // Whoever accepts for the other branch takes the person.
      await tx.update(crmContacts).set({ ownerUserId: actor.userId, version: sql`${crmContacts.version} + 1`, updatedAt: now, updatedBy: actor.userId }).where(eq(crmContacts.id, q.contactId));
    }
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: input.accept ? "crm.inquiry_transfer_accept" : "crm.inquiry_transfer_cancel",
      entityType: "crm_inquiry",
      entityId: q.id,
      before: { branchOptionId: q.branchOptionId, transferToBranchOptionId: q.transferToBranchOptionId },
      after: { branchOptionId: input.accept ? q.transferToBranchOptionId : q.branchOptionId },
      metadata: meta(actor),
    });
  });
}

// ------------------------------------------------------------ missed calls

export const missedCallSchema = z.object({ id: uuid, phone: text(40) });

/** A call that dropped before the person was registered: keep the number to call back. */
export async function recordMissedCall(db: Database, actor: ActorContext, raw: z.input<typeof missedCallSchema>, now = new Date()): Promise<{ id: string; replayed: boolean }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_missed_call" });
  const input = missedCallSchema.parse(raw);
  const key = phoneKey(input.phone);
  if (!key) throw new CrmError("Write the full phone number.", "badPhone");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm_missed:${input.id}`}, 0))`);
    const [existing] = await tx.select().from(crmMissedCalls).where(eq(crmMissedCalls.id, input.id)).limit(1);
    if (existing) return { id: existing.id, replayed: true };
    await tx.insert(crmMissedCalls).values({ id: input.id, phoneDisplay: input.phone.trim(), phoneKey: key, occurredAt: now, createdBy: actor.userId });
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.missed_call",
      entityType: "crm_missed_call",
      entityId: input.id,
      after: { phone: input.phone, phoneKey: key },
      metadata: meta(actor),
    });
    return { id: input.id, replayed: false };
  });
}

/** Called back and nothing to register (e.g. a wrong number): take it off the list. */
export async function dismissMissedCall(db: Database, actor: ActorContext, raw: { id: string }): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_missed_call", entityId: raw.id });
  const id = uuid.parse(raw.id);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(crmMissedCalls).where(eq(crmMissedCalls.id, id)).limit(1).for("update");
    if (!row) throw new CrmError("Unknown missed call.", "unknownMissed");
    if (row.resolvedAt) return;
    await tx.update(crmMissedCalls).set({ resolvedAt: new Date(), resolvedBy: actor.userId }).where(eq(crmMissedCalls.id, id));
    await writeAudit(tx, { actorUserId: actor.userId, action: "crm.missed_call_dismiss", entityType: "crm_missed_call", entityId: id, metadata: meta(actor) });
  });
}

// ------------------------------------------------------------ search

export interface ContactHit {
  id: string;
  fullName: string;
  phone: string;
  patientId: string | null;
  fileNo: string | null;
  interest: string | null;
  status: InquiryStatus | null;
}

export interface PatientHit {
  id: string;
  fullName: string;
  phone: string | null;
  fileNo: string | null;
  /** The CRM card already opened for this patient, if any. */
  contactId: string | null;
}

export interface CrmSearchResult {
  contacts: ContactHit[];
  /** Patient files that match (only for users who may see patients). */
  patients: PatientHit[];
  /** The number is used by more than one person: confirm who is calling. */
  sharedNumber: boolean;
  /** The query looks like a whole phone number (so "not found" can offer registering it). */
  phoneKey: string | null;
}

const LIMIT = 25;

async function fileNumbers(db: Database, patientIds: string[]): Promise<Map<string, string>> {
  if (patientIds.length === 0) return new Map();
  const rows = await db
    .select({ patientId: patientExternalIds.patientId, value: patientExternalIds.value })
    .from(patientExternalIds)
    .where(and(inArray(patientExternalIds.patientId, patientIds), eq(patientExternalIds.system, EXTERNAL_ID_SYSTEMS.ICARE_FILE_NO)));
  return new Map(rows.map((r) => [r.patientId, r.value]));
}

/** Find people by phone (any format, Arabic digits too), name, or file number. */
export async function searchCrm(db: Database, actor: ActorContext, query: string): Promise<CrmSearchResult> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_contact" });
  const q = query.trim().slice(0, 80);
  const empty: CrmSearchResult = { contacts: [], patients: [], sharedNumber: false, phoneKey: null };
  if (q.length < 2) return empty;
  const digits = digitsOf(q);
  const key = phoneKey(q);
  const looksLikeNumber = digits.length >= 3 && digits.length >= q.replace(/\s/g, "").length - 1;
  const seePatients = hasPermission(actor, PERMISSIONS.PATIENT_READ);

  // Contacts
  const contactWhere = looksLikeNumber
    ? key
      ? eq(crmContacts.phoneKey, key)
      : ilike(crmContacts.phoneKey, `%${digits.replace(/^0+/, "")}%`)
    : ilike(crmContacts.fullName, `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`);
  const contactRows = await db.select().from(crmContacts).where(contactWhere).orderBy(desc(crmContacts.updatedAt)).limit(LIMIT);

  // Patients (phone stored as typed: compare digits; also name and file number)
  let patientRows: { id: string; firstName: string; middleName: string | null; lastName: string; phone: string | null }[] = [];
  if (seePatients) {
    const tail = key ? phoneTail(key) : digits.replace(/^0+/, "");
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const where = looksLikeNumber
      ? or(
          sql`regexp_replace(coalesce(${patients.phone}, ''), '\\D', '', 'g') LIKE ${`%${tail}%`}`,
          inArray(
            patients.id,
            db
              .select({ id: patientExternalIds.patientId })
              .from(patientExternalIds)
              .where(and(eq(patientExternalIds.system, EXTERNAL_ID_SYSTEMS.ICARE_FILE_NO), eq(patientExternalIds.value, digits))),
          ),
        )
      : or(
          ilike(patients.firstName, like),
          ilike(patients.lastName, like),
          sql`(${patients.firstName} || ' ' || ${patients.lastName}) ILIKE ${like}`,
          // A file number with letters (e.g. "F-1234").
          inArray(
            patients.id,
            db
              .select({ id: patientExternalIds.patientId })
              .from(patientExternalIds)
              .where(and(eq(patientExternalIds.system, EXTERNAL_ID_SYSTEMS.ICARE_FILE_NO), sql`lower(${patientExternalIds.value}) = lower(${q})`)),
          ),
        );
    if (tail.length >= 3 || !looksLikeNumber) {
      patientRows = await db
        .select({ id: patients.id, firstName: patients.firstName, middleName: patients.middleName, lastName: patients.lastName, phone: patients.phone })
        .from(patients)
        .where(and(eq(patients.isActive, true), where))
        .orderBy(asc(patients.lastName), asc(patients.firstName))
        .limit(LIMIT);
    }
  }

  const files = await fileNumbers(db, [...new Set([...contactRows.map((c) => c.patientId).filter((x): x is string => !!x), ...patientRows.map((p) => p.id)])]);
  const latest = contactRows.length
    ? await db
        .selectDistinctOn([crmInquiries.contactId], { contactId: crmInquiries.contactId, status: crmInquiries.status, interest: crmOptions.label })
        .from(crmInquiries)
        .innerJoin(crmOptions, eq(crmOptions.id, crmInquiries.interestOptionId))
        .where(inArray(crmInquiries.contactId, contactRows.map((c) => c.id)))
        .orderBy(crmInquiries.contactId, desc(crmInquiries.createdAt))
    : [];
  const linked = patientRows.length
    ? await db.select({ id: crmContacts.id, patientId: crmContacts.patientId }).from(crmContacts).where(inArray(crmContacts.patientId, patientRows.map((p) => p.id)))
    : [];

  const contacts: ContactHit[] = contactRows.map((c) => {
    const l = latest.find((x) => x.contactId === c.id);
    return {
      id: c.id,
      fullName: c.fullName,
      phone: formatPhone(c.phoneDisplay),
      patientId: seePatients ? c.patientId : null,
      fileNo: seePatients && c.patientId ? files.get(c.patientId) ?? null : null,
      interest: l?.interest ?? null,
      status: (l?.status as InquiryStatus) ?? null,
    };
  });
  // A patient who already has a card shows once, as the card.
  const cardPatients = new Set(contactRows.map((c) => c.patientId).filter(Boolean));
  const patientHits: PatientHit[] = patientRows
    .filter((p) => !cardPatients.has(p.id))
    .map((p) => ({
      id: p.id,
      fullName: [p.firstName, p.middleName, p.lastName].filter(Boolean).join(" "),
      phone: p.phone ? formatPhone(p.phone) : null,
      fileNo: files.get(p.id) ?? null,
      contactId: linked.find((l) => l.patientId === p.id)?.id ?? null,
    }));
  const people = contacts.length + patientHits.length;
  return { contacts, patients: patientHits, sharedNumber: looksLikeNumber && !!key && people > 1, phoneKey: key };
}

// ------------------------------------------------------------ the card

export interface InquiryView {
  id: string;
  version: number;
  interest: string;
  /** The interest's English label, when it has one. */
  interestEn: string | null;
  clinic: string | null;
  source: string;
  channel: string;
  branchId: string;
  branch: string;
  campaign: string | null;
  status: InquiryStatus;
  afterHours: boolean;
  lostReason: string | null;
  closedNote: string | null;
  retryOn: string | null;
  transferTo: string | null;
  transferToId: string | null;
  createdAt: Date;
  open: boolean;
}

export interface CallView {
  id: string;
  outcome: CallOutcome;
  direction: string;
  details: Record<string, unknown>;
  /** Option ids in the details, resolved to labels. */
  detailLabels: string[];
  note: string | null;
  by: string | null;
  at: Date;
  inquiryId: string | null;
}

export interface CardAppointmentView {
  id: string;
  version: number;
  startsAt: Date;
  status: AppointmentStatus;
  reconciliation: ReconciliationStatus;
  externalRef: string | null;
  doctorName: string | null;
  branch: string;
  pending: boolean;
}

export interface CardTaskView {
  id: string;
  version: number;
  reason: string;
  dueAt: Date;
  overdue: boolean;
  owner: string | null;
  team: TaskTeam | null;
}

/** Something that happened on the card besides a call (from the audit trail of the CRM records). */
export interface CardEventView {
  id: string;
  action: string;
  at: Date;
  by: string | null;
  /** Values for the event's sentence: branch, owner, status, date... */
  values: Record<string, string>;
}

export interface ContactCard {
  id: string;
  version: number;
  fullName: string;
  phone: string;
  phoneKey: string;
  language: ContactLanguage;
  ownerUserId: string | null;
  owner: string | null;
  noMarketing: boolean;
  patient: { id: string; fullName: string | null; fileNo: string | null } | null;
  createdAt: Date;
  inquiries: InquiryView[];
  /** The open inquiry the card works on (the newest open one), else the newest. */
  current: InquiryView | null;
  calls: CallView[];
  /** Owner changes, transfers, marketing, appointments, follow-ups... newest first. */
  events: CardEventView[];
  appointments: CardAppointmentView[];
  tasks: CardTaskView[];
  /** No-answer calls in a row on the current inquiry. */
  noAnswerStreak: number;
  suggestWhatsApp: boolean;
  /** Other people registered on the same number. */
  samePhone: { id: string; fullName: string }[];
}

export async function getContactCard(db: Database, actor: ActorContext, id: string, now = new Date()): Promise<ContactCard | null> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_contact", entityId: id });
  if (!uuid.safeParse(id).success) return null;
  const [c] = await db.select().from(crmContacts).where(eq(crmContacts.id, id)).limit(1);
  if (!c) return null;
  const options = await db.select().from(crmOptions);
  const label = (oid: string | null) => (oid ? options.find((o) => o.id === oid)?.label ?? null : null);
  const group = (oid: string | null) => (oid ? options.find((o) => o.id === oid)?.groupLabel ?? null : null);

  const [inqRows, callRows, apptRows, taskRows, same] = await Promise.all([
    db.select().from(crmInquiries).where(eq(crmInquiries.contactId, id)).orderBy(desc(crmInquiries.createdAt)),
    db
      .select({ call: crmCalls, by: users.displayName })
      .from(crmCalls)
      .leftJoin(users, eq(users.id, crmCalls.createdBy))
      .where(eq(crmCalls.contactId, id))
      .orderBy(desc(crmCalls.createdAt))
      .limit(100),
    db.select().from(crmAppointments).where(eq(crmAppointments.contactId, id)).orderBy(desc(crmAppointments.startsAt)),
    db
      .select({ task: crmTasks, owner: users.displayName })
      .from(crmTasks)
      .leftJoin(users, eq(users.id, crmTasks.ownerUserId))
      .where(and(eq(crmTasks.contactId, id), eq(crmTasks.status, "open")))
      .orderBy(asc(crmTasks.dueAt)),
    db
      .select({ id: crmContacts.id, fullName: crmContacts.fullName })
      .from(crmContacts)
      .where(and(eq(crmContacts.phoneKey, c.phoneKey), ne(crmContacts.id, id))),
  ]);
  const [owner] = c.ownerUserId ? await db.select({ name: users.displayName }).from(users).where(eq(users.id, c.ownerUserId)).limit(1) : [];

  let patient: ContactCard["patient"] = null;
  if (c.patientId) {
    if (hasPermission(actor, PERMISSIONS.PATIENT_READ)) {
      const [p] = await db.select().from(patients).where(eq(patients.id, c.patientId)).limit(1);
      const files = await fileNumbers(db, [c.patientId]);
      patient = { id: c.patientId, fullName: p ? [p.firstName, p.middleName, p.lastName].filter(Boolean).join(" ") : null, fileNo: files.get(c.patientId) ?? null };
    } else {
      patient = { id: c.patientId, fullName: null, fileNo: null };
    }
  }

  const inquiries: InquiryView[] = inqRows.map((q) => ({
    id: q.id,
    version: q.version,
    interest: label(q.interestOptionId) ?? "",
    interestEn: q.interestOptionId ? options.find((o) => o.id === q.interestOptionId)?.labelEn ?? null : null,
    clinic: group(q.interestOptionId),
    source: label(q.sourceOptionId) ?? "",
    channel: label(q.channelOptionId) ?? "",
    branchId: q.branchOptionId,
    branch: label(q.branchOptionId) ?? "",
    campaign: q.campaign,
    status: q.status as InquiryStatus,
    afterHours: q.afterHours,
    lostReason: label(q.lostReasonOptionId),
    closedNote: q.closedNote,
    retryOn: q.retryOn,
    transferTo: label(q.transferToBranchOptionId),
    transferToId: q.transferToBranchOptionId,
    createdAt: q.createdAt,
    open: OPEN_INQUIRY_STATUSES.includes(q.status as InquiryStatus),
  }));
  const current = inquiries.find((q) => q.open) ?? inquiries[0] ?? null;

  const calls: CallView[] = callRows.map(({ call, by }) => {
    const details = (call.details ?? {}) as Record<string, unknown>;
    const detailLabels = Object.entries(details)
      .filter(([k, v]) => k.endsWith("Id") && typeof v === "string")
      .map(([, v]) => label(v as string))
      .filter((x): x is string => !!x);
    return { id: call.id, outcome: call.outcome as CallOutcome, direction: call.direction, details, detailLabels, note: call.note, by, at: call.createdAt, inquiryId: call.inquiryId };
  });
  let noAnswerStreak = 0;
  for (const call of calls.filter((x) => !current || x.inquiryId === current.id || x.inquiryId === null)) {
    if (call.outcome !== "no_answer") break;
    noAnswerStreak++;
  }

  // The card's history beyond calls: the audit entries of this person's CRM records.
  const taskIdRows = await db.select({ id: crmTasks.id }).from(crmTasks).where(eq(crmTasks.contactId, id));
  const entityIds = [
    ...inqRows.map((q) => q.id),
    ...apptRows.map((a) => a.id),
    ...taskIdRows.map((t) => t.id),
  ];
  const auditRows = await db
    .select({ a: auditLogs, by: users.displayName })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.actorUserId))
    .where(
      and(
        sql`${auditLogs.action} LIKE 'crm.%'`,
        ne(auditLogs.action, "crm.call_log"),
        or(
          and(eq(auditLogs.entityType, "crm_contact"), eq(auditLogs.entityId, id)),
          entityIds.length ? inArray(auditLogs.entityId, entityIds) : sql`false`,
        ),
      ),
    )
    .orderBy(desc(auditLogs.occurredAt))
    .limit(100);
  const ownerIds = [
    ...new Set(
      auditRows
        .map((r) => (r.a.after as Record<string, unknown> | null)?.ownerUserId)
        .filter((x): x is string => typeof x === "string"),
    ),
  ];
  const ownerNames = ownerIds.length ? await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ownerIds)) : [];
  const events: CardEventView[] = auditRows.map(({ a, by }) => {
    const after = (a.after ?? {}) as Record<string, unknown>;
    const before = (a.before ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const values: Record<string, string> = {};
    switch (a.action) {
      case "crm.contact_owner":
        values.owner = ownerNames.find((u) => u.id === after.ownerUserId)?.name ?? "";
        break;
      case "crm.inquiry_open":
        values.interest = label(str(after.interestId)) ?? "";
        break;
      case "crm.inquiry_transfer_request":
        values.branch = label(str(after.transferToBranchOptionId)) ?? "";
        break;
      case "crm.inquiry_transfer_accept":
      case "crm.inquiry_transfer_cancel":
        values.branch = label(str(before.transferToBranchOptionId)) ?? "";
        break;
      case "crm.appointment_status":
        values.status = str(after.status);
        break;
      case "crm.appointment_reconcile":
        values.status = str(after.reconciliation);
        break;
      case "crm.appointment_reschedule":
        values.date = str(after.date);
        values.time = str(after.time);
        break;
      case "crm.task_create":
        values.reason = str(after.reason);
        break;
      case "crm.contact_update":
        values.name = str(after.fullName);
        break;
    }
    return { id: String(a.id), action: a.action, at: a.occurredAt, by, values };
  });

  return {
    id: c.id,
    version: c.version,
    fullName: c.fullName,
    phone: formatPhone(c.phoneDisplay),
    phoneKey: c.phoneKey,
    language: c.language as ContactLanguage,
    ownerUserId: c.ownerUserId,
    owner: owner?.name ?? null,
    noMarketing: c.noMarketing,
    patient,
    createdAt: c.createdAt,
    inquiries,
    current,
    calls,
    events,
    appointments: apptRows.map((a) => ({
      id: a.id,
      version: a.version,
      startsAt: a.startsAt,
      status: a.status as AppointmentStatus,
      reconciliation: a.reconciliation as ReconciliationStatus,
      externalRef: a.externalRef,
      doctorName: a.doctorName,
      branch: label(a.branchOptionId) ?? "",
      pending: PENDING_APPOINTMENT_STATUSES.includes(a.status as AppointmentStatus),
    })),
    tasks: taskRows.map(({ task, owner: o }) => ({
      id: task.id,
      version: task.version,
      reason: task.reason,
      dueAt: task.dueAt,
      overdue: task.dueAt < now,
      owner: o,
      team: (task.team as TaskTeam) ?? null,
    })),
    noAnswerStreak,
    suggestWhatsApp: noAnswerStreak >= NO_ANSWER_WHATSAPP_AFTER,
    samePhone: same,
  };
}

export { minutesWaiting };
