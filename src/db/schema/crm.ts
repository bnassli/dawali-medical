import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { users } from "./core";
import { patients } from "./patients";
import { visits } from "./visits";

/**
 * C1 (ADR-046): the call-center CRM. A contact is a PERSON (one card); each thing
 * they ask for is an INQUIRY with its own source and status; every call is an
 * append-only CALL row; appointments are booked in Clinicy for now and followed
 * here; follow-ups are TASKS. No clinical data lives in these tables: a contact
 * is linked to a patient by id only, and call-center users never get visit,
 * clinical, report or file access.
 */

/**
 * The values staff pick from (branches, what the caller wants, sources, arrival
 * channels, lost reasons...). Data, not code (CLAUDE.md rule #10): retired with
 * is_active = false, never deleted. group_label groups interests by clinic.
 */
export const crmOptions = pgTable(
  "crm_options",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    listCode: text("list_code").notNull(),
    label: text("label").notNull(),
    labelEn: text("label_en"),
    groupLabel: text("group_label"),
    // A stable code for the few options the workflow recognises (e.g. the website form channel).
    code: text("code"),
    sortOrder: integer("sort_order").notNull().default(0),
    isActive: boolean("is_active").notNull().default(true),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("crm_options_list_lower_label_idx").on(t.listCode, sql`lower(${t.label})`),
    uniqueIndex("crm_options_list_code_idx").on(t.listCode, t.code).where(sql`${t.code} IS NOT NULL`),
    check(
      "crm_options_list_code_check",
      sql`${t.listCode} IN ('branch', 'interest', 'source', 'channel', 'lost_reason', 'wrong_number_reason', 'answered_topic', 'referral_kind', 'doctor')`,
    ),
  ],
);

/** One person who called, wrote or walked in. Several may share one phone (a family). */
export const crmContacts = pgTable(
  "crm_contacts",
  {
    // Chosen by the screen, so a repeated submit is not a second person.
    id: uuid("id").primaryKey(),
    fullName: text("full_name").notNull(),
    phoneDisplay: text("phone_display").notNull(),
    // Normalised for matching (see modules/crm/phone.ts); NOT unique.
    phoneKey: text("phone_key").notNull(),
    language: text("language").notNull().default("ar"),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    // The person asked not to receive marketing; service calls still happen.
    noMarketing: boolean("no_marketing").notNull().default(false),
    // Set only after staff confirmed it is the same person (shared numbers).
    patientId: uuid("patient_id").references(() => patients.id, { onDelete: "restrict" }),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crm_contacts_phone_key_idx").on(t.phoneKey),
    index("crm_contacts_lower_name_idx").on(sql`lower(${t.fullName})`),
    index("crm_contacts_patient_idx").on(t.patientId),
    index("crm_contacts_owner_idx").on(t.ownerUserId),
    check("crm_contacts_language_check", sql`${t.language} IN ('ar', 'en')`),
  ],
);

/** One thing a person asked for, with where it came from and where it stands. */
export const crmInquiries = pgTable(
  "crm_inquiries",
  {
    id: uuid("id").primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => crmContacts.id, { onDelete: "restrict" }),
    interestOptionId: uuid("interest_option_id")
      .notNull()
      .references(() => crmOptions.id, { onDelete: "restrict" }),
    sourceOptionId: uuid("source_option_id")
      .notNull()
      .references(() => crmOptions.id, { onDelete: "restrict" }),
    channelOptionId: uuid("channel_option_id")
      .notNull()
      .references(() => crmOptions.id, { onDelete: "restrict" }),
    branchOptionId: uuid("branch_option_id")
      .notNull()
      .references(() => crmOptions.id, { onDelete: "restrict" }),
    // Campaign name or id as staff or a later integration recorded it (never a full ad URL).
    campaign: text("campaign"),
    status: text("status").notNull().default("new"),
    // Arrived outside clinic hours: its waiting time counts from the next opening.
    afterHours: boolean("after_hours").notNull().default(false),
    lostReasonOptionId: uuid("lost_reason_option_id").references(() => crmOptions.id, { onDelete: "restrict" }),
    closedNote: text("closed_note"),
    // A lost inquiry worth trying again from this day (e.g. "in 3 months").
    retryOn: date("retry_on"),
    // A transfer to another branch waits until that branch accepts it.
    transferToBranchOptionId: uuid("transfer_to_branch_option_id").references(() => crmOptions.id, { onDelete: "restrict" }),
    transferRequestedBy: uuid("transfer_requested_by").references(() => users.id, { onDelete: "set null" }),
    transferRequestedAt: timestamp("transfer_requested_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crm_inquiries_contact_idx").on(t.contactId),
    index("crm_inquiries_status_created_idx").on(t.status, t.createdAt),
    check(
      "crm_inquiries_status_check",
      sql`${t.status} IN ('new', 'contacted', 'interested', 'booked', 'attended', 'answered', 'lost')`,
    ),
    check("crm_inquiries_lost_reason_check", sql`${t.status} <> 'lost' OR ${t.lostReasonOptionId} IS NOT NULL`),
  ],
);

/** Every call, append-only (trigger): a wrong entry is corrected by a later call, never edited. */
export const crmCalls = pgTable(
  "crm_calls",
  {
    id: uuid("id").primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => crmContacts.id, { onDelete: "restrict" }),
    inquiryId: uuid("inquiry_id").references(() => crmInquiries.id, { onDelete: "restrict" }),
    direction: text("direction").notNull(),
    outcome: text("outcome").notNull(),
    // The outcome's details (what they want, best time, reason, referral...): option ids and short text.
    details: jsonb("details").notNull().default({}),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crm_calls_contact_created_idx").on(t.contactId, t.createdAt),
    // The call log reads one day of calls.
    index("crm_calls_created_idx").on(t.createdAt),
    check("crm_calls_direction_check", sql`${t.direction} IN ('inbound', 'outbound')`),
    check(
      "crm_calls_outcome_check",
      sql`${t.outcome} IN ('no_answer', 'busy', 'interested', 'booked', 'answered', 'referred', 'not_interested', 'wrong_number')`,
    ),
  ],
);

/** A call that dropped before anyone was registered: the number, to call back. */
export const crmMissedCalls = pgTable(
  "crm_missed_calls",
  {
    id: uuid("id").primaryKey(),
    phoneDisplay: text("phone_display").notNull(),
    phoneKey: text("phone_key").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    // The person it turned out to be.
    contactId: uuid("contact_id").references(() => crmContacts.id, { onDelete: "restrict" }),
  },
  (t) => [index("crm_missed_calls_key_idx").on(t.phoneKey), index("crm_missed_calls_occurred_idx").on(t.occurredAt)],
);

/**
 * An appointment the CRM follows. C1: booked in Clinicy (external_system /
 * external_ref) and followed here — confirmed, attended, no-show. The internal
 * id is the appointment's identity, so C2 (booking inside Dawali) keeps these
 * rows. Attendance is marked on THIS appointment and the actual visit is linked
 * to it, so a second visit never closes the wrong booking.
 */
export const crmAppointments = pgTable(
  "crm_appointments",
  {
    id: uuid("id").primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => crmContacts.id, { onDelete: "restrict" }),
    inquiryId: uuid("inquiry_id").references(() => crmInquiries.id, { onDelete: "restrict" }),
    externalSystem: text("external_system"),
    externalRef: text("external_ref"),
    branchOptionId: uuid("branch_option_id")
      .notNull()
      .references(() => crmOptions.id, { onDelete: "restrict" }),
    doctorName: text("doctor_name"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("booked"),
    // Does the row match what Clinicy shows? Checked by staff until there is a link.
    reconciliation: text("reconciliation").notNull().default("unchecked"),
    visitId: uuid("visit_id").references(() => visits.id, { onDelete: "restrict" }),
    // The appointment this one replaced, when rescheduled.
    rescheduledFromId: uuid("rescheduled_from_id"),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crm_appointments_starts_idx").on(t.startsAt),
    index("crm_appointments_contact_idx").on(t.contactId),
    index("crm_appointments_external_idx").on(t.externalSystem, t.externalRef),
    check(
      "crm_appointments_status_check",
      sql`${t.status} IN ('booked', 'confirmed', 'attended', 'no_show', 'cancelled', 'rescheduled')`,
    ),
    check("crm_appointments_reconciliation_check", sql`${t.reconciliation} IN ('unchecked', 'matched', 'mismatch')`),
    check("crm_appointments_external_system_check", sql`${t.externalSystem} IS NULL OR ${t.externalSystem} IN ('CLINICY')`),
  ],
);

/** A follow-up to do by a time: by one agent, or by a team (a referral). */
export const crmTasks = pgTable(
  "crm_tasks",
  {
    id: uuid("id").primaryKey(),
    contactId: uuid("contact_id")
      .notNull()
      .references(() => crmContacts.id, { onDelete: "restrict" }),
    inquiryId: uuid("inquiry_id").references(() => crmInquiries.id, { onDelete: "restrict" }),
    reason: text("reason").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    ownerUserId: uuid("owner_user_id").references(() => users.id, { onDelete: "set null" }),
    team: text("team"),
    status: text("status").notNull().default("open"),
    doneAt: timestamp("done_at", { withTimezone: true }),
    doneBy: uuid("done_by").references(() => users.id, { onDelete: "set null" }),
    doneNote: text("done_note"),
    version: integer("version").notNull().default(1),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("crm_tasks_status_due_idx").on(t.status, t.dueAt),
    index("crm_tasks_contact_idx").on(t.contactId),
    check("crm_tasks_status_check", sql`${t.status} IN ('open', 'done', 'cancelled')`),
    check("crm_tasks_team_check", sql`${t.team} IS NULL OR ${t.team} IN ('doctor', 'supervisor')`),
  ],
);

export type CrmOption = typeof crmOptions.$inferSelect;
export type CrmContact = typeof crmContacts.$inferSelect;
export type CrmInquiry = typeof crmInquiries.$inferSelect;
export type CrmCall = typeof crmCalls.$inferSelect;
export type CrmAppointment = typeof crmAppointments.$inferSelect;
export type CrmTask = typeof crmTasks.$inferSelect;
