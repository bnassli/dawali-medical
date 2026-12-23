import { and, asc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { crmCalls, crmTasks, users } from "@/db/schema";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { hasPermission, requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { addDays, CrmError, isoDate, zonedToUtc } from "./common";
import { listCrmAgents } from "./options";

/**
 * C1 (ADR-046, first release step 1): the per-agent report — for a period, each agent's
 * calls (inbound / outbound, reached, booked), follow-ups done (and on time), and the
 * follow-ups they own that are overdue now. A manager (crm.manage) sees the whole team;
 * an agent sees their own row only. Counts only: no names of callers, no notes.
 */

/** The longest period one report covers. */
export const REPORT_MAX_DAYS = 92;

/** Outcomes where nobody was reached. */
const NOT_REACHED = ["no_answer", "busy"];

export const agentReportSchema = z
  .object({ from: isoDate, to: isoDate })
  .refine((p) => p.from <= p.to, { message: "The start must be on or before the end.", path: ["to"] })
  .refine((p) => addDays(p.from, REPORT_MAX_DAYS - 1) >= p.to, { message: `A report covers at most ${REPORT_MAX_DAYS} days.`, path: ["to"] });

export interface AgentReportRow {
  agentId: string;
  agent: string;
  calls: number;
  inbound: number;
  outbound: number;
  /** Calls where someone answered (not "no answer" or "busy"). */
  reached: number;
  booked: number;
  /** booked ÷ reached, 0–1; null when nobody was reached. */
  bookingRate: number | null;
  followUpsDone: number;
  /** Done on or before the time they were due. */
  followUpsOnTime: number;
  /** Open follow-ups this agent owns whose time has passed (now, not in the period). */
  overdueNow: number;
}

export interface AgentReport {
  rows: AgentReportRow[];
  total: Omit<AgentReportRow, "agentId" | "agent">;
  /** True when the actor sees the whole team. */
  team: boolean;
}

const n = (v: unknown) => Number(v ?? 0);

export async function agentReport(
  db: Database,
  actor: ActorContext,
  raw: { from: string; to: string },
  clock: { now?: Date; timeZone: string },
): Promise<AgentReport> {
  await requirePermission(db, actor, PERMISSIONS.CRM_WRITE, { entityType: "crm_report" });
  const parsed = agentReportSchema.safeParse(raw);
  if (!parsed.success) throw new CrmError(parsed.error.issues[0]?.message ?? "Choose a valid period.", "badPeriod");
  const { from, to } = parsed.data;
  const team = hasPermission(actor, PERMISSIONS.CRM_MANAGE);
  const now = clock.now ?? new Date();
  const start = zonedToUtc(from, "00:00", clock.timeZone);
  const end = zonedToUtc(addDays(to, 1), "00:00", clock.timeZone);
  const onlyMe = team ? undefined : actor.userId;

  const [calls, done, overdue] = await Promise.all([
    db
      .select({
        agentId: crmCalls.createdBy,
        calls: sql<number>`count(*)`,
        inbound: sql<number>`count(*) filter (where ${crmCalls.direction} = 'inbound')`,
        reached: sql<number>`count(*) filter (where ${crmCalls.outcome} not in (${sql.join(NOT_REACHED.map((o) => sql`${o}`), sql`, `)}))`,
        booked: sql<number>`count(*) filter (where ${crmCalls.outcome} = 'booked')`,
      })
      .from(crmCalls)
      .where(and(gte(crmCalls.createdAt, start), lt(crmCalls.createdAt, end), onlyMe ? eq(crmCalls.createdBy, onlyMe) : undefined))
      .groupBy(crmCalls.createdBy),
    db
      .select({
        agentId: crmTasks.doneBy,
        done: sql<number>`count(*)`,
        onTime: sql<number>`count(*) filter (where ${crmTasks.doneAt} <= ${crmTasks.dueAt})`,
      })
      .from(crmTasks)
      .where(and(eq(crmTasks.status, "done"), gte(crmTasks.doneAt, start), lt(crmTasks.doneAt, end), onlyMe ? eq(crmTasks.doneBy, onlyMe) : undefined))
      .groupBy(crmTasks.doneBy),
    db
      .select({ agentId: crmTasks.ownerUserId, overdue: sql<number>`count(*)` })
      .from(crmTasks)
      .where(and(eq(crmTasks.status, "open"), lt(crmTasks.dueAt, now), onlyMe ? eq(crmTasks.ownerUserId, onlyMe) : undefined))
      .groupBy(crmTasks.ownerUserId),
  ]);

  // Everyone who can work in the CRM is listed (zero rows show who did nothing),
  // plus anyone else who appears in the numbers (e.g. an account since disabled).
  const names = new Map<string, string>();
  if (team) for (const a of await listCrmAgents(db, actor)) names.set(a.id, a.displayName);
  else names.set(actor.userId, actor.displayName);
  const seen = [...calls, ...done, ...overdue].map((r) => r.agentId).filter((id): id is string => Boolean(id) && !names.has(id!));
  if (seen.length > 0) {
    const extra = await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, [...new Set(seen)])).orderBy(asc(users.displayName));
    for (const u of extra) names.set(u.id, u.name);
  }

  const rows: AgentReportRow[] = [...names.entries()].map(([agentId, agent]) => {
    const c = calls.find((r) => r.agentId === agentId);
    const t = done.find((r) => r.agentId === agentId);
    const o = overdue.find((r) => r.agentId === agentId);
    const reached = n(c?.reached);
    const booked = n(c?.booked);
    return {
      agentId,
      agent,
      calls: n(c?.calls),
      inbound: n(c?.inbound),
      outbound: n(c?.calls) - n(c?.inbound),
      reached,
      booked,
      bookingRate: reached > 0 ? booked / reached : null,
      followUpsDone: n(t?.done),
      followUpsOnTime: n(t?.onTime),
      overdueNow: n(o?.overdue),
    };
  });
  rows.sort((a, b) => b.calls - a.calls || a.agent.localeCompare(b.agent));

  const sum = (k: keyof Omit<AgentReportRow, "agentId" | "agent" | "bookingRate">) => rows.reduce((s, r) => s + r[k], 0);
  const reached = sum("reached");
  const booked = sum("booked");
  return {
    rows,
    team,
    total: {
      calls: sum("calls"),
      inbound: sum("inbound"),
      outbound: sum("outbound"),
      reached,
      booked,
      bookingRate: reached > 0 ? booked / reached : null,
      followUpsDone: sum("followUpsDone"),
      followUpsOnTime: sum("followUpsOnTime"),
      overdueNow: sum("overdueNow"),
    },
  };
}
