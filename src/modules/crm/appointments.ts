import { and, asc, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { crmAppointments, crmContacts, crmInquiries, crmOptions, crmTasks, visits } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { addDays, clockTime, CrmConflictError, CrmError, isoDate, localParts, meta, optionalText, text, zonedToUtc } from "./common";
import {
  ATTENDANCE_GRACE_MINUTES,
  PENDING_APPOINTMENT_STATUSES,
  RECONCILIATION_STATUSES,
  type AppointmentStatus,
  type ReconciliationStatus,
} from "./constants";
import { formatPhone } from "./phone";
import { requireOption } from "./options";

/**
 * C1 (ADR-046): appointments booked in Clinicy and followed here — confirm the day
 * before, attended or no-show on the day, and whether the row matches Clinicy.
 * Attendance is marked on the appointment itself; the visit, when there is one,
 * is linked to it (so a second visit never closes the wrong booking). An
 * appointment whose time has passed by more than the grace period without a
 * decision is "awaiting attendance decision".
 */

const uuid = z.string().uuid();

export interface AppointmentRow {
  id: string;
  version: number;
  contactId: string;
  fullName: string;
  phone: string;
  startsAt: Date;
  /** Clinic-local "14:30". */
  time: string;
  date: string;
  doctorName: string | null;
  branch: string;
  status: AppointmentStatus;
  reconciliation: ReconciliationStatus;
  externalRef: string | null;
  /** Past its time + grace and still booked/confirmed. */
  awaitingDecision: boolean;
  visitId: string | null;
}

function isAwaiting(status: string, startsAt: Date, now: Date): boolean {
  return PENDING_APPOINTMENT_STATUSES.includes(status as AppointmentStatus) && startsAt.getTime() + ATTENDANCE_GRACE_MINUTES * 60000 < now.getTime();
}

async function rows(db: Database, where: ReturnType<typeof and>, now: Date, timeZone: string): Promise<AppointmentRow[]> {
  const list = await db
    .select({ a: crmAppointments, fullName: crmContacts.fullName, phone: crmContacts.phoneDisplay, branch: crmOptions.label })
    .from(crmAppointments)
    .innerJoin(crmContacts, eq(crmContacts.id, crmAppointments.contactId))
    .innerJoin(crmOptions, eq(crmOptions.id, crmAppointments.branchOptionId))
    .where(where)
    .orderBy(asc(crmAppointments.startsAt));
  return list.map(({ a, fullName, phone, branch }) => {
    const p = localParts(a.startsAt, timeZone);
    return {
      id: a.id,
      version: a.version,
      contactId: a.contactId,
      fullName,
      phone: formatPhone(phone),
      startsAt: a.startsAt,
      time: p.time,
      date: p.date,
      doctorName: a.doctorName,
      branch,
      status: a.status as AppointmentStatus,
      reconciliation: a.reconciliation as ReconciliationStatus,
      externalRef: a.externalRef,
      awaitingDecision: isAwaiting(a.status, a.startsAt, now),
      visitId: a.visitId,
    };
  });
}

/** The appointments of one clinic day (and the cancelled / rescheduled ones, for the record). */
export async function listAppointmentsForDay(
  db: Database,
  actor: ActorContext,
  input: { date: string; branchId?: string | null },
  clock: { now?: Date; timeZone: string },
): Promise<AppointmentRow[]> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_appointment" });
  const date = isoDate.parse(input.date);
  const from = zonedToUtc(date, "00:00", clock.timeZone);
  const to = zonedToUtc(addDays(date, 1), "00:00", clock.timeZone);
  const conds = [gte(crmAppointments.startsAt, from), lt(crmAppointments.startsAt, to)];
  if (input.branchId) conds.push(eq(crmAppointments.branchOptionId, uuid.parse(input.branchId)));
  return rows(db, and(...conds), clock.now ?? new Date(), clock.timeZone);
}

/** Past appointments still booked/confirmed beyond the grace period (last 14 days). */
export async function listAwaitingDecision(db: Database, actor: ActorContext, clock: { now?: Date; timeZone: string }): Promise<AppointmentRow[]> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_appointment" });
  const now = clock.now ?? new Date();
  const cutoff = new Date(now.getTime() - ATTENDANCE_GRACE_MINUTES * 60000);
  const since = new Date(now.getTime() - 14 * 86400000);
  return rows(
    db,
    and(inArray(crmAppointments.status, [...PENDING_APPOINTMENT_STATUSES]), lt(crmAppointments.startsAt, cutoff), gte(crmAppointments.startsAt, since)),
    now,
    clock.timeZone,
  );
}

async function lockAppointment(tx: Database, id: string, expectedVersion: number) {
  const [row] = await tx.select().from(crmAppointments).where(eq(crmAppointments.id, id)).limit(1).for("update");
  if (!row) throw new CrmError("Unknown appointment.", "unknownAppointment");
  if (row.version !== expectedVersion) throw new CrmConflictError();
  return row;
}

/** Which status can follow which. A no-show can still become attended (the patient came late). */
const NEXT: Record<AppointmentStatus, AppointmentStatus[]> = {
  booked: ["confirmed", "attended", "no_show", "cancelled"],
  confirmed: ["booked", "attended", "no_show", "cancelled"],
  no_show: ["attended"],
  attended: [],
  cancelled: [],
  rescheduled: [],
};

export const setAppointmentStatusSchema = z.object({
  id: uuid,
  expectedVersion: z.number().int().positive(),
  status: z.enum(["confirmed", "attended", "no_show", "cancelled", "booked"]),
  /** The actual visit, when attended and known. */
  visitId: uuid.nullable().optional(),
  note: optionalText(300),
});
export type SetAppointmentStatusInput = z.input<typeof setAppointmentStatusSchema>;

export async function setAppointmentStatus(
  db: Database,
  actor: ActorContext,
  raw: SetAppointmentStatusInput,
  now = new Date(),
): Promise<{ taskId: string | null }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_appointment", entityId: raw.id });
  const input = setAppointmentStatusSchema.parse(raw);
  return db.transaction(async (tx) => {
    const a = await lockAppointment(tx, input.id, input.expectedVersion);
    const from = a.status as AppointmentStatus;
    if (!NEXT[from].includes(input.status)) throw new CrmError(`An appointment that is ${from} cannot become ${input.status}.`, "badTransition");
    const [contact] = await tx.select().from(crmContacts).where(eq(crmContacts.id, a.contactId)).limit(1);
    let visitId: string | null = null;
    if (input.status === "attended" && input.visitId) {
      const [v] = await tx.select({ id: visits.id, patientId: visits.patientId }).from(visits).where(eq(visits.id, input.visitId)).limit(1);
      if (!v || !contact?.patientId || v.patientId !== contact.patientId) throw new CrmError("This visit is not this person's.", "wrongVisit");
      visitId = v.id;
    }
    await tx
      .update(crmAppointments)
      .set({ status: input.status, ...(visitId ? { visitId } : {}), version: sql`${crmAppointments.version} + 1`, updatedAt: now, updatedBy: actor.userId })
      .where(eq(crmAppointments.id, a.id));

    // The inquiry follows the attendance.
    if (a.inquiryId && input.status === "attended") {
      await tx
        .update(crmInquiries)
        .set({ status: "attended", closedAt: now, version: sql`${crmInquiries.version} + 1`, updatedAt: now, updatedBy: actor.userId })
        .where(and(eq(crmInquiries.id, a.inquiryId), inArray(crmInquiries.status, ["booked", "interested", "contacted", "new"])));
    }
    let taskId: string | null = null;
    if (input.status === "no_show" || input.status === "cancelled") {
      // Someone calls to book again.
      taskId = crypto.randomUUID();
      await tx.insert(crmTasks).values({
        id: taskId,
        contactId: a.contactId,
        inquiryId: a.inquiryId,
        reason: input.status === "no_show" ? "Rebook: did not attend" : "Rebook: cancelled",
        dueAt: now,
        ownerUserId: contact?.ownerUserId ?? null,
        createdBy: actor.userId,
        createdAt: now,
      });
      if (a.inquiryId) {
        await tx
          .update(crmInquiries)
          .set({ status: "interested", version: sql`${crmInquiries.version} + 1`, updatedAt: now, updatedBy: actor.userId })
          .where(and(eq(crmInquiries.id, a.inquiryId), eq(crmInquiries.status, "booked")));
      }
    }
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.appointment_status",
      entityType: "crm_appointment",
      entityId: a.id,
      patientId: contact?.patientId ?? null,
      visitId,
      before: { status: from },
      after: { status: input.status, visitId, note: input.note, taskId },
      metadata: meta(actor),
    });
    return { taskId };
  });
}

export const rescheduleSchema = z.object({
  id: uuid,
  expectedVersion: z.number().int().positive(),
  newId: uuid,
  clinicyRef: text(60).min(1),
  date: isoDate,
  time: clockTime,
  doctorName: optionalText(120),
  branchId: uuid,
});
export type RescheduleInput = z.input<typeof rescheduleSchema>;

/** Moved in Clinicy: the old row becomes "rescheduled" and a new row keeps the history link. */
export async function rescheduleAppointment(
  db: Database,
  actor: ActorContext,
  raw: RescheduleInput,
  clock: { now?: Date; timeZone: string },
): Promise<{ id: string }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_appointment", entityId: raw.id });
  const input = rescheduleSchema.parse(raw);
  const now = clock.now ?? new Date();
  return db.transaction(async (tx) => {
    const a = await lockAppointment(tx, input.id, input.expectedVersion);
    if (!["booked", "confirmed", "no_show"].includes(a.status)) throw new CrmError("This appointment can no longer be moved.", "badTransition");
    await requireOption(tx, input.branchId, "branch");
    await tx
      .update(crmAppointments)
      .set({ status: "rescheduled", version: sql`${crmAppointments.version} + 1`, updatedAt: now, updatedBy: actor.userId })
      .where(eq(crmAppointments.id, a.id));
    await tx.insert(crmAppointments).values({
      id: input.newId,
      contactId: a.contactId,
      inquiryId: a.inquiryId,
      externalSystem: "CLINICY",
      externalRef: input.clinicyRef,
      branchOptionId: input.branchId,
      doctorName: input.doctorName,
      startsAt: zonedToUtc(input.date, input.time, clock.timeZone),
      rescheduledFromId: a.id,
      createdBy: actor.userId,
      createdAt: now,
      updatedBy: actor.userId,
      updatedAt: now,
    });
    if (a.inquiryId) {
      await tx
        .update(crmInquiries)
        .set({ status: "booked", version: sql`${crmInquiries.version} + 1`, updatedAt: now, updatedBy: actor.userId })
        .where(and(eq(crmInquiries.id, a.inquiryId), inArray(crmInquiries.status, ["interested", "contacted", "new"])));
    }
    const [contact] = await tx.select({ patientId: crmContacts.patientId }).from(crmContacts).where(eq(crmContacts.id, a.contactId)).limit(1);
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.appointment_reschedule",
      entityType: "crm_appointment",
      entityId: a.id,
      patientId: contact?.patientId ?? null,
      before: { startsAt: a.startsAt, externalRef: a.externalRef, status: a.status },
      after: { newId: input.newId, date: input.date, time: input.time, clinicyRef: input.clinicyRef },
      metadata: meta(actor),
    });
    return { id: input.newId };
  });
}

/** Staff checked the row against Clinicy. */
export async function setReconciliation(
  db: Database,
  actor: ActorContext,
  raw: { id: string; expectedVersion: number; reconciliation: ReconciliationStatus },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_appointment", entityId: raw.id });
  const input = z.object({ id: uuid, expectedVersion: z.number().int().positive(), reconciliation: z.enum(RECONCILIATION_STATUSES) }).parse(raw);
  await db.transaction(async (tx) => {
    const a = await lockAppointment(tx, input.id, input.expectedVersion);
    await tx
      .update(crmAppointments)
      .set({ reconciliation: input.reconciliation, version: sql`${crmAppointments.version} + 1`, updatedAt: new Date(), updatedBy: actor.userId })
      .where(eq(crmAppointments.id, a.id));
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.appointment_reconcile",
      entityType: "crm_appointment",
      entityId: a.id,
      before: { reconciliation: a.reconciliation },
      after: { reconciliation: input.reconciliation },
      metadata: meta(actor),
    });
  });
}

/** The linked patient's visits around an appointment (to link attendance to the real visit). */
export async function visitsForAppointment(db: Database, actor: ActorContext, appointmentId: string): Promise<{ id: string; visitDate: Date }[]> {
  await requirePermission(db, actor, PERMISSIONS.VISIT_READ, { entityType: "visit" });
  const [a] = await db
    .select({ startsAt: crmAppointments.startsAt, patientId: crmContacts.patientId })
    .from(crmAppointments)
    .innerJoin(crmContacts, eq(crmContacts.id, crmAppointments.contactId))
    .where(eq(crmAppointments.id, uuid.parse(appointmentId)))
    .limit(1);
  if (!a?.patientId) return [];
  const from = new Date(a.startsAt.getTime() - 12 * 3600000);
  const to = new Date(a.startsAt.getTime() + 24 * 3600000);
  return db
    .select({ id: visits.id, visitDate: visits.visitDate })
    .from(visits)
    .where(and(eq(visits.patientId, a.patientId), gte(visits.visitDate, from), lt(visits.visitDate, to)))
    .orderBy(desc(visits.visitDate));
}

/** Doctor names recently used on bookings, most used first, to offer as one-tap choices. */
export async function listRecentDoctors(db: Database, actor: ActorContext, now = new Date(), limit = 8): Promise<string[]> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_appointment" });
  const since = new Date(now.getTime() - 90 * 86400000);
  const rows = await db
    .select({ name: crmAppointments.doctorName, n: sql<number>`count(*)` })
    .from(crmAppointments)
    .where(and(gte(crmAppointments.createdAt, since), sql`${crmAppointments.doctorName} IS NOT NULL AND ${crmAppointments.doctorName} <> ''`))
    .groupBy(crmAppointments.doctorName)
    .orderBy(desc(sql`count(*)`), asc(crmAppointments.doctorName))
    .limit(limit);
  return rows.map((r) => r.name!).filter(Boolean);
}
