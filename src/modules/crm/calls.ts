import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { crmAppointments, crmCalls, crmContacts, crmInquiries, crmTasks } from "@/db/schema";
import { writeAudit, type Tx } from "@/modules/audit/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { clockTime, CrmError, isoDate, meta, optionalText, text, zonedToUtc } from "./common";
import { CALL_DIRECTIONS, CALL_OUTCOMES, OPEN_INQUIRY_STATUSES, TASK_TEAMS, type CallOutcome, type InquiryStatus } from "./constants";
import { bumpInquiry, lockContact, lockInquiry } from "./contacts";
import { requireOption } from "./options";

/**
 * C1 (ADR-046): logging a call. The outcome is one tap; its details depend on it.
 * The call row is append-only; the inquiry moves along with the outcome:
 *   interested → interested · booked → booked (+ the Clinicy appointment) ·
 *   answered → closed, not a loss · not interested / wrong number → lost (reason
 *   required) · referred → a task for the doctors or the supervisor.
 * No answer and busy leave the inquiry where it is. A follow-up (date and time)
 * becomes a task; the task the call was made from is marked done.
 */

const uuid = z.string().uuid();

export const logCallSchema = z
  .object({
    /** Chosen by the screen: a repeated submit is not a second call. */
    id: uuid,
    contactId: uuid,
    /** The inquiry the call is about; defaults to the person's newest open inquiry. */
    inquiryId: uuid.nullable().optional(),
    direction: z.enum(CALL_DIRECTIONS).default("outbound"),
    outcome: z.enum(CALL_OUTCOMES),
    note: optionalText(500),
    // interested
    need: optionalText(200),
    bestTime: optionalText(100),
    // answered
    topicId: uuid.nullable().optional(),
    // not interested / wrong number
    reasonId: uuid.nullable().optional(),
    /** A lost inquiry worth trying again from this day. */
    retryOn: isoDate.nullable().optional(),
    // referred
    referralKindId: uuid.nullable().optional(),
    team: z.enum(TASK_TEAMS).nullable().optional(),
    // booked (C1: booked in Clinicy, followed here)
    booking: z
      .object({
        appointmentId: uuid,
        clinicyRef: text(60).min(1, "Write the Clinicy appointment number."),
        date: isoDate,
        time: clockTime,
        doctorName: optionalText(120),
        branchId: uuid,
      })
      .nullable()
      .optional(),
    /** Call again at (clinic time). */
    followUp: z.object({ date: isoDate, time: clockTime, reason: optionalText(200) }).nullable().optional(),
    /** The task this call was made from; it is marked done. */
    taskId: uuid.nullable().optional(),
  })
  .superRefine((c, ctx) => {
    if (c.outcome === "booked" && !c.booking) ctx.addIssue({ code: "custom", path: ["booking"], message: "Write the appointment booked in Clinicy." });
    if ((c.outcome === "not_interested" || c.outcome === "wrong_number") && !c.reasonId) ctx.addIssue({ code: "custom", path: ["reasonId"], message: "Choose the reason." });
    if (c.outcome === "answered" && !c.topicId) ctx.addIssue({ code: "custom", path: ["topicId"], message: "Choose what was answered." });
    if (c.outcome === "referred" && (!c.referralKindId || !c.team)) ctx.addIssue({ code: "custom", path: ["team"], message: "Choose what it is and who takes it." });
  });
export type LogCallInput = z.input<typeof logCallSchema>;

/** Outcomes that need an open inquiry to change. */
const NEEDS_INQUIRY: CallOutcome[] = ["interested", "booked", "answered", "not_interested"];

const TEAM_LABEL: Record<string, string> = { doctor: "doctors", supervisor: "supervisor" };

async function closeInquiryTasks(tx: Tx, inquiryId: string, actor: ActorContext, now: Date, note: string) {
  await tx
    .update(crmTasks)
    .set({ status: "cancelled", doneAt: now, doneBy: actor.userId, doneNote: note, version: sql`${crmTasks.version} + 1` })
    .where(and(eq(crmTasks.inquiryId, inquiryId), eq(crmTasks.status, "open")));
}

export async function logCall(
  db: Database,
  actor: ActorContext,
  raw: LogCallInput,
  clock: { now?: Date; timeZone: string },
): Promise<{ id: string; replayed: boolean; appointmentId: string | null; taskIds: string[] }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_call" });
  const input = logCallSchema.parse(raw);
  const now = clock.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm_call:${input.id}`}, 0))`);
    const [existing] = await tx.select().from(crmCalls).where(eq(crmCalls.id, input.id)).limit(1);
    if (existing) {
      if (existing.createdBy !== actor.userId) throw new CrmError("This id was already used.", "idUsed");
      return { id: existing.id, replayed: true, appointmentId: null, taskIds: [] };
    }
    const contact = await lockContact(tx, input.contactId);

    // The inquiry the call is about.
    let inquiryId = input.inquiryId ?? null;
    if (!inquiryId) {
      const [open] = await tx
        .select({ id: crmInquiries.id })
        .from(crmInquiries)
        .where(and(eq(crmInquiries.contactId, contact.id), inArray(crmInquiries.status, [...OPEN_INQUIRY_STATUSES])))
        .orderBy(sql`${crmInquiries.createdAt} DESC`)
        .limit(1);
      inquiryId = open?.id ?? null;
    }
    const inquiry = inquiryId ? await lockInquiry(tx, inquiryId) : null;
    if (inquiry && inquiry.contactId !== contact.id) throw new CrmError("This inquiry belongs to someone else.", "unknownInquiry");
    const isOpen = inquiry ? OPEN_INQUIRY_STATUSES.includes(inquiry.status as InquiryStatus) : false;
    if (NEEDS_INQUIRY.includes(input.outcome) && (!inquiry || !isOpen)) {
      throw new CrmError("There is no open inquiry for this. Open a new inquiry first.", "noOpenInquiry");
    }

    const details: Record<string, unknown> = {};
    const taskIds: string[] = [];
    let appointmentId: string | null = null;
    let nextStatus: InquiryStatus | null = null;
    const closeSet: Partial<typeof crmInquiries.$inferInsert> = {};

    switch (input.outcome) {
      case "no_answer":
      case "busy":
        if (input.bestTime) details.bestTime = input.bestTime;
        break;
      case "interested":
        if (input.need) details.need = input.need;
        if (input.bestTime) details.bestTime = input.bestTime;
        if (inquiry!.status === "new" || inquiry!.status === "contacted") nextStatus = "interested";
        break;
      case "answered":
        await requireOption(tx, input.topicId!, "answered_topic");
        details.topicId = input.topicId;
        nextStatus = "answered";
        Object.assign(closeSet, { closedAt: now, closedNote: input.note });
        break;
      case "not_interested":
      case "wrong_number": {
        await requireOption(tx, input.reasonId!, input.outcome === "wrong_number" ? "wrong_number_reason" : "lost_reason");
        details.reasonId = input.reasonId;
        if (input.retryOn) details.retryOn = input.retryOn;
        if (inquiry && isOpen) {
          nextStatus = "lost";
          Object.assign(closeSet, { closedAt: now, closedNote: input.note, lostReasonOptionId: input.reasonId, retryOn: input.retryOn ?? null });
        }
        break;
      }
      case "referred": {
        const kind = await requireOption(tx, input.referralKindId!, "referral_kind");
        details.referralKindId = input.referralKindId;
        details.team = input.team;
        const taskId = crypto.randomUUID();
        await tx.insert(crmTasks).values({
          id: taskId,
          contactId: contact.id,
          inquiryId,
          reason: input.note ? `${kind.label}: ${input.note}` : kind.label,
          dueAt: now,
          team: input.team!,
          createdBy: actor.userId,
          createdAt: now,
        });
        taskIds.push(taskId);
        if (inquiry && inquiry.status === "new") nextStatus = "contacted";
        break;
      }
      case "booked": {
        const b = input.booking!;
        await requireOption(tx, b.branchId, "branch");
        const startsAt = zonedToUtc(b.date, b.time, clock.timeZone);
        const [dup] = await tx.select({ id: crmAppointments.id }).from(crmAppointments).where(eq(crmAppointments.id, b.appointmentId)).limit(1);
        if (dup) throw new CrmError("This appointment id was already used.", "idUsed");
        await tx.insert(crmAppointments).values({
          id: b.appointmentId,
          contactId: contact.id,
          inquiryId,
          externalSystem: "CLINICY",
          externalRef: b.clinicyRef,
          branchOptionId: b.branchId,
          doctorName: b.doctorName,
          startsAt,
          createdBy: actor.userId,
          createdAt: now,
          updatedBy: actor.userId,
          updatedAt: now,
        });
        appointmentId = b.appointmentId;
        details.appointmentId = b.appointmentId;
        nextStatus = "booked";
        break;
      }
    }
    if (input.outcome !== "no_answer" && input.outcome !== "busy" && !nextStatus && inquiry?.status === "new") nextStatus = "contacted";

    await tx.insert(crmCalls).values({
      id: input.id,
      contactId: contact.id,
      inquiryId,
      direction: input.direction,
      outcome: input.outcome,
      details,
      note: input.note,
      createdBy: actor.userId,
      createdAt: now,
    });

    if (inquiry && (nextStatus || Object.keys(closeSet).length)) {
      await bumpInquiry(tx, inquiry.id, actor, { ...(nextStatus ? { status: nextStatus } : {}), ...closeSet }, now);
    }
    if (inquiry && (nextStatus === "lost" || nextStatus === "answered")) {
      await closeInquiryTasks(tx, inquiry.id, actor, now, nextStatus === "lost" ? "Inquiry closed: lost" : "Inquiry closed: answered");
    }
    if (input.taskId) {
      await tx
        .update(crmTasks)
        .set({ status: "done", doneAt: now, doneBy: actor.userId, doneNote: `Call: ${input.outcome}`, version: sql`${crmTasks.version} + 1` })
        .where(and(eq(crmTasks.id, input.taskId), eq(crmTasks.contactId, contact.id), eq(crmTasks.status, "open")));
    }
    if (input.followUp) {
      const taskId = crypto.randomUUID();
      await tx.insert(crmTasks).values({
        id: taskId,
        contactId: contact.id,
        inquiryId,
        reason: input.followUp.reason ?? input.need ?? input.bestTime ?? input.outcome,
        dueAt: zonedToUtc(input.followUp.date, input.followUp.time, clock.timeZone),
        ownerUserId: contact.ownerUserId ?? actor.userId,
        createdBy: actor.userId,
        createdAt: now,
      });
      taskIds.push(taskId);
    }
    // Talking to someone who had no owner makes you their owner.
    if (!contact.ownerUserId) {
      await tx.update(crmContacts).set({ ownerUserId: actor.userId }).where(eq(crmContacts.id, contact.id));
    }
    await tx
      .update(crmContacts)
      .set({ version: sql`${crmContacts.version} + 1`, updatedAt: now, updatedBy: actor.userId })
      .where(eq(crmContacts.id, contact.id));

    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.call_log",
      entityType: "crm_call",
      entityId: input.id,
      patientId: contact.patientId,
      before: inquiry ? { inquiryStatus: inquiry.status } : null,
      after: { ...input, inquiryId, inquiryStatus: nextStatus ?? inquiry?.status ?? null, appointmentId, taskIds, team: input.team ? TEAM_LABEL[input.team] : null },
      metadata: meta(actor),
    });
    return { id: input.id, replayed: false, appointmentId, taskIds };
  });
}
