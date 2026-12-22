import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { crmContacts, crmTasks, users } from "@/db/schema";
import { writeAudit } from "@/modules/audit/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { clockTime, CrmConflictError, CrmError, isoDate, meta, optionalText, text, zonedToUtc } from "./common";
import { TASK_TEAMS, type TaskTeam } from "./constants";
import { formatPhone } from "./phone";

/** C1 (ADR-046): follow-ups — call this person by then; a referral is a team's task. */

const uuid = z.string().uuid();

export const createTaskSchema = z.object({
  id: uuid,
  contactId: uuid,
  inquiryId: uuid.nullable().optional(),
  reason: text(200).min(1, "Write why to call."),
  date: isoDate,
  time: clockTime,
  ownerUserId: uuid.nullable().optional(),
});
export type CreateTaskInput = z.input<typeof createTaskSchema>;

export async function createTask(db: Database, actor: ActorContext, raw: CreateTaskInput, clock: { now?: Date; timeZone: string }): Promise<{ id: string; replayed: boolean }> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_task" });
  const input = createTaskSchema.parse(raw);
  if (input.ownerUserId && input.ownerUserId !== actor.userId) {
    await requirePermission(db, actor, PERMISSIONS.CRM_MANAGE, { entityType: "crm_task" });
  }
  const now = clock.now ?? new Date();
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`crm_task:${input.id}`}, 0))`);
    const [existing] = await tx.select().from(crmTasks).where(eq(crmTasks.id, input.id)).limit(1);
    if (existing) return { id: existing.id, replayed: true };
    const [c] = await tx.select({ id: crmContacts.id, patientId: crmContacts.patientId }).from(crmContacts).where(eq(crmContacts.id, input.contactId)).limit(1);
    if (!c) throw new CrmError("Unknown caller.", "unknownContact");
    const dueAt = zonedToUtc(input.date, input.time, clock.timeZone);
    await tx.insert(crmTasks).values({
      id: input.id,
      contactId: c.id,
      inquiryId: input.inquiryId ?? null,
      reason: input.reason,
      dueAt,
      ownerUserId: input.ownerUserId === undefined ? actor.userId : input.ownerUserId,
      createdBy: actor.userId,
      createdAt: now,
    });
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: "crm.task_create",
      entityType: "crm_task",
      entityId: input.id,
      patientId: c.patientId,
      after: { ...input, dueAt },
      metadata: meta(actor),
    });
    return { id: input.id, replayed: false };
  });
}

/** Done (or cancelled) — with a short note. A team task is taken by whoever completes it. */
export async function completeTask(
  db: Database,
  actor: ActorContext,
  raw: { id: string; expectedVersion: number; cancel?: boolean; note?: string | null },
): Promise<void> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_task", entityId: raw.id });
  const input = z
    .object({ id: uuid, expectedVersion: z.number().int().positive(), cancel: z.boolean().default(false), note: optionalText(300) })
    .parse(raw);
  await db.transaction(async (tx) => {
    const [t] = await tx.select().from(crmTasks).where(eq(crmTasks.id, input.id)).limit(1).for("update");
    if (!t) throw new CrmError("Unknown task.", "unknownTask");
    if (t.version !== input.expectedVersion) throw new CrmConflictError();
    if (t.status !== "open") throw new CrmError("This task is already closed.", "taskClosed");
    const now = new Date();
    await tx
      .update(crmTasks)
      .set({ status: input.cancel ? "cancelled" : "done", doneAt: now, doneBy: actor.userId, doneNote: input.note, version: sql`${crmTasks.version} + 1` })
      .where(eq(crmTasks.id, t.id));
    await writeAudit(tx, {
      actorUserId: actor.userId,
      action: input.cancel ? "crm.task_cancel" : "crm.task_done",
      entityType: "crm_task",
      entityId: t.id,
      before: { status: t.status },
      after: { status: input.cancel ? "cancelled" : "done", note: input.note },
      metadata: meta(actor),
    });
  });
}

export const TASK_FILTERS = ["all", "mine", "unassigned", "team"] as const;
export type TaskFilter = (typeof TASK_FILTERS)[number];

export interface TaskRow {
  id: string;
  version: number;
  contactId: string;
  fullName: string;
  phone: string;
  reason: string;
  dueAt: Date;
  overdue: boolean;
  owner: string | null;
  ownerUserId: string | null;
  team: TaskTeam | null;
}

/** Open follow-ups, oldest due first. */
export async function listOpenTasks(db: Database, actor: ActorContext, filter: TaskFilter = "all", now = new Date()): Promise<TaskRow[]> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_task" });
  const conds = [eq(crmTasks.status, "open")];
  if (filter === "mine") conds.push(eq(crmTasks.ownerUserId, actor.userId));
  if (filter === "unassigned") conds.push(isNull(crmTasks.ownerUserId), isNull(crmTasks.team));
  if (filter === "team") conds.push(isNotNull(crmTasks.team));
  const list = await db
    .select({ t: crmTasks, fullName: crmContacts.fullName, phone: crmContacts.phoneDisplay, owner: users.displayName })
    .from(crmTasks)
    .innerJoin(crmContacts, eq(crmContacts.id, crmTasks.contactId))
    .leftJoin(users, eq(users.id, crmTasks.ownerUserId))
    .where(and(...conds))
    .orderBy(asc(crmTasks.dueAt))
    .limit(300);
  return list.map(({ t, fullName, phone, owner }) => ({
    id: t.id,
    version: t.version,
    contactId: t.contactId,
    fullName,
    phone: formatPhone(phone),
    reason: t.reason,
    dueAt: t.dueAt,
    overdue: t.dueAt < now,
    owner,
    ownerUserId: t.ownerUserId,
    team: (t.team as TaskTeam) ?? null,
  }));
}

export { TASK_TEAMS };
