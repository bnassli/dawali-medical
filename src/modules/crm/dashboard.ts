import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { crmAppointments, crmCalls, crmInquiries, crmOptions, crmTasks } from "@/db/schema";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { addDays, CrmError, localParts, minutesWaiting, zonedToUtc } from "./common";
import { NEW_INQUIRY_ALERT_MINUTES, type AppointmentStatus, type InquiryStatus } from "./constants";
import { agentReport, agentReportSchema, type AgentReportRow } from "./report";

/**
 * C1 (ADR-046 follow-up): the manager's dashboard for a period (up to 92 days), read-only,
 * counts only (no caller names, phones or notes), for crm.manage.
 *
 * Inquiries are counted by the day they arrived (a cohort): of the inquiries that arrived in
 * the period, how many were reached, booked, attended or lost — whenever that happened.
 * Appointments are counted by their own time; calls by when they were logged; follow-ups now.
 */

const NOT_REACHED = ["no_answer", "busy"];

export interface OptionLabel {
  id: string;
  label: string;
  labelEn: string | null;
}

export interface BreakdownRow extends OptionLabel {
  inquiries: number;
  booked: number;
  attended: number;
  lost: number;
  /** booked ÷ inquiries, null when there are none. */
  conversion: number | null;
}

export interface AppointmentBreakdownRow {
  key: string;
  /** Option for a branch; null for a doctor (free-text name). */
  option: OptionLabel | null;
  name: string | null;
  total: number;
  attended: number;
  noShow: number;
  cancelled: number;
  pending: number;
  /** attended ÷ (attended + no-show), null when neither. */
  attendance: number | null;
}

export interface ManagerDashboard {
  from: string;
  to: string;
  inquiries: {
    total: number;
    reached: number;
    booked: number;
    attended: number;
    answered: number;
    lost: number;
    open: number;
    conversion: number | null;
    afterHours: number;
    /** Waiting time to the first call, counted from the next opening for after-hours arrivals. */
    response: { attempted: number; notAttempted: number; medianMinutes: number | null; withinAlert: number; alertMinutes: number };
    byStatus: Record<InquiryStatus, number>;
    lostReasons: { option: OptionLabel; count: number }[];
  };
  bySource: BreakdownRow[];
  byChannel: BreakdownRow[];
  byBranch: BreakdownRow[];
  byInterest: BreakdownRow[];
  appointments: {
    total: number;
    byStatus: Record<AppointmentStatus, number>;
    attendance: number | null;
    cancelRate: number | null;
    unchecked: number;
    mismatch: number;
    byBranch: AppointmentBreakdownRow[];
    byDoctor: AppointmentBreakdownRow[];
  };
  calls: {
    total: number;
    inbound: number;
    reached: number;
    booked: number;
    /** [weekday 0 = Sunday … 6][hour 0–23] in clinic time. */
    heat: number[][];
  };
  /** One row per day of the period. */
  daily: { date: string; inquiries: number; calls: number; booked: number }[];
  followUps: { open: number; overdue: number; dueToday: number; teamOpen: number; doneInPeriod: number; doneOnTime: number };
  team: AgentReportRow[];
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);

export async function managerDashboard(
  db: Database,
  actor: ActorContext,
  raw: { from: string; to: string },
  clock: { now?: Date; timeZone: string },
): Promise<ManagerDashboard> {
  await requirePermission(db, actor, PERMISSIONS.CRM_MANAGE, { entityType: "crm_dashboard" });
  const parsed = agentReportSchema.safeParse(raw);
  if (!parsed.success) throw new CrmError(parsed.error.issues[0]?.message ?? "Choose a valid period.", "badPeriod");
  const { from, to } = parsed.data;
  const tz = clock.timeZone;
  const now = clock.now ?? new Date();
  const start = zonedToUtc(from, "00:00", tz);
  const end = zonedToUtc(addDays(to, 1), "00:00", tz);
  const inPeriod = and(gte(crmInquiries.createdAt, start), lt(crmInquiries.createdAt, end));
  const cohortIds = db.select({ id: crmInquiries.id }).from(crmInquiries).where(inPeriod);
  const today = localParts(now, tz).date;

  const [options, cohort, firstCalls, bookedInq, appts, callTotals, heatRows, dailyCalls, openTasks, team] = await Promise.all([
    db.select({ id: crmOptions.id, label: crmOptions.label, labelEn: crmOptions.labelEn }).from(crmOptions),
    db
      .select({
        id: crmInquiries.id,
        source: crmInquiries.sourceOptionId,
        channel: crmInquiries.channelOptionId,
        branch: crmInquiries.branchOptionId,
        interest: crmInquiries.interestOptionId,
        status: crmInquiries.status,
        lostReason: crmInquiries.lostReasonOptionId,
        afterHours: crmInquiries.afterHours,
        createdAt: crmInquiries.createdAt,
      })
      .from(crmInquiries)
      .where(inPeriod),
    db
      .select({
        inquiryId: crmCalls.inquiryId,
        first: sql<Date>`min(${crmCalls.createdAt})`.mapWith(crmCalls.createdAt),
        reached: sql<boolean>`bool_or(${crmCalls.outcome} not in (${sql.join(NOT_REACHED.map((o) => sql`${o}`), sql`, `)}))`,
      })
      .from(crmCalls)
      .where(inArray(crmCalls.inquiryId, cohortIds))
      .groupBy(crmCalls.inquiryId),
    db.selectDistinct({ inquiryId: crmAppointments.inquiryId }).from(crmAppointments).where(and(isNotNull(crmAppointments.inquiryId), inArray(crmAppointments.inquiryId, cohortIds))),
    db
      .select({ status: crmAppointments.status, branch: crmAppointments.branchOptionId, doctor: crmAppointments.doctorName, reconciliation: crmAppointments.reconciliation })
      .from(crmAppointments)
      .where(and(gte(crmAppointments.startsAt, start), lt(crmAppointments.startsAt, end))),
    db
      .select({
        total: sql<number>`count(*)`,
        inbound: sql<number>`count(*) filter (where ${crmCalls.direction} = 'inbound')`,
        reached: sql<number>`count(*) filter (where ${crmCalls.outcome} not in (${sql.join(NOT_REACHED.map((o) => sql`${o}`), sql`, `)}))`,
        booked: sql<number>`count(*) filter (where ${crmCalls.outcome} = 'booked')`,
      })
      .from(crmCalls)
      .where(and(gte(crmCalls.createdAt, start), lt(crmCalls.createdAt, end))),
    db
      .select({
        dow: sql<number>`extract(dow from ${crmCalls.createdAt} at time zone ${tz})::int`,
        hour: sql<number>`extract(hour from ${crmCalls.createdAt} at time zone ${tz})::int`,
        n: sql<number>`count(*)`,
      })
      .from(crmCalls)
      .where(and(gte(crmCalls.createdAt, start), lt(crmCalls.createdAt, end)))
      .groupBy(sql`1`, sql`2`),
    db
      .select({
        day: sql<string>`to_char(${crmCalls.createdAt} at time zone ${tz}, 'YYYY-MM-DD')`,
        n: sql<number>`count(*)`,
        booked: sql<number>`count(*) filter (where ${crmCalls.outcome} = 'booked')`,
      })
      .from(crmCalls)
      .where(and(gte(crmCalls.createdAt, start), lt(crmCalls.createdAt, end)))
      .groupBy(sql`1`),
    db
      .select({
        open: sql<number>`count(*)`,
        overdue: sql<number>`count(*) filter (where ${crmTasks.dueAt} < ${now})`,
        dueToday: sql<number>`count(*) filter (where ${crmTasks.dueAt} >= ${zonedToUtc(today, "00:00", tz)} and ${crmTasks.dueAt} < ${zonedToUtc(addDays(today, 1), "00:00", tz)})`,
        team: sql<number>`count(*) filter (where ${crmTasks.team} is not null)`,
      })
      .from(crmTasks)
      .where(eq(crmTasks.status, "open")),
    agentReport(db, actor, { from, to }, { now, timeZone: tz }),
  ]);

  const opt = new Map(options.map((o) => [o.id, o]));
  const first = new Map(firstCalls.map((c) => [c.inquiryId!, c]));
  const booked = new Set(bookedInq.map((b) => b.inquiryId!));
  const isBooked = (q: (typeof cohort)[number]) => booked.has(q.id) || q.status === "booked" || q.status === "attended";

  // Inquiries
  const byStatus = { new: 0, contacted: 0, interested: 0, booked: 0, attended: 0, answered: 0, lost: 0 } as Record<InquiryStatus, number>;
  const lost = new Map<string, number>();
  const waits: number[] = [];
  let reached = 0;
  let bookedCount = 0;
  for (const q of cohort) {
    byStatus[q.status as InquiryStatus] += 1;
    if (q.status === "lost" && q.lostReason) lost.set(q.lostReason, (lost.get(q.lostReason) ?? 0) + 1);
    const f = first.get(q.id);
    if (f?.reached) reached += 1;
    if (f?.first) waits.push(minutesWaiting(q.createdAt, f.first, tz));
    if (isBooked(q)) bookedCount += 1;
  }
  waits.sort((a, b) => a - b);
  const median = waits.length === 0 ? null : waits.length % 2 ? waits[(waits.length - 1) / 2]! : Math.round((waits[waits.length / 2 - 1]! + waits[waits.length / 2]!) / 2);

  const breakdown = (key: "source" | "channel" | "branch" | "interest"): BreakdownRow[] => {
    const rows = new Map<string, BreakdownRow>();
    for (const q of cohort) {
      const id = q[key];
      const o = opt.get(id) ?? { id, label: "—", labelEn: null };
      const r = rows.get(id) ?? { ...o, inquiries: 0, booked: 0, attended: 0, lost: 0, conversion: null };
      r.inquiries += 1;
      if (isBooked(q)) r.booked += 1;
      if (q.status === "attended") r.attended += 1;
      if (q.status === "lost") r.lost += 1;
      rows.set(id, r);
    }
    return [...rows.values()].map((r) => ({ ...r, conversion: ratio(r.booked, r.inquiries) })).sort((a, b) => b.inquiries - a.inquiries || a.label.localeCompare(b.label));
  };

  // Appointments
  const apptStatus = { booked: 0, confirmed: 0, attended: 0, no_show: 0, cancelled: 0, rescheduled: 0 } as Record<AppointmentStatus, number>;
  const apptGroup = (keyOf: (a: (typeof appts)[number]) => string | null, option: boolean): AppointmentBreakdownRow[] => {
    const rows = new Map<string, AppointmentBreakdownRow>();
    for (const a of appts) {
      const key = keyOf(a) ?? "";
      const r = rows.get(key) ?? {
        key,
        option: option ? (opt.get(key) ?? { id: key, label: "—", labelEn: null }) : null,
        name: option ? null : key || null,
        total: 0,
        attended: 0,
        noShow: 0,
        cancelled: 0,
        pending: 0,
        attendance: null,
      };
      r.total += 1;
      if (a.status === "attended") r.attended += 1;
      else if (a.status === "no_show") r.noShow += 1;
      else if (a.status === "cancelled" || a.status === "rescheduled") r.cancelled += 1;
      else r.pending += 1;
      rows.set(key, r);
    }
    return [...rows.values()].map((r) => ({ ...r, attendance: ratio(r.attended, r.attended + r.noShow) })).sort((a, b) => b.total - a.total);
  };
  for (const a of appts) apptStatus[a.status as AppointmentStatus] += 1;

  // Calls by weekday and hour, and per day
  const heat = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const h of heatRows) heat[Number(h.dow)]![Number(h.hour)] = Number(h.n);
  const inqPerDay = new Map<string, number>();
  for (const q of cohort) {
    const dayOf = localParts(q.createdAt, tz).date;
    inqPerDay.set(dayOf, (inqPerDay.get(dayOf) ?? 0) + 1);
  }
  const callsPerDay = new Map(dailyCalls.map((r) => [r.day, r]));
  const daily: ManagerDashboard["daily"] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const c = callsPerDay.get(date);
    daily.push({ date, inquiries: inqPerDay.get(date) ?? 0, calls: Number(c?.n ?? 0), booked: Number(c?.booked ?? 0) });
  }

  const ct = callTotals[0];
  const ot = openTasks[0];
  const decided = apptStatus.attended + apptStatus.no_show;
  return {
    from,
    to,
    inquiries: {
      total: cohort.length,
      reached,
      booked: bookedCount,
      attended: byStatus.attended,
      answered: byStatus.answered,
      lost: byStatus.lost,
      open: byStatus.new + byStatus.contacted + byStatus.interested + byStatus.booked,
      conversion: ratio(bookedCount, cohort.length),
      afterHours: cohort.filter((q) => q.afterHours).length,
      response: {
        attempted: waits.length,
        notAttempted: cohort.length - waits.length,
        medianMinutes: median,
        withinAlert: waits.filter((w) => w <= NEW_INQUIRY_ALERT_MINUTES).length,
        alertMinutes: NEW_INQUIRY_ALERT_MINUTES,
      },
      byStatus,
      lostReasons: [...lost.entries()]
        .map(([id, count]) => ({ option: opt.get(id) ?? { id, label: "—", labelEn: null }, count }))
        .sort((a, b) => b.count - a.count),
    },
    bySource: breakdown("source"),
    byChannel: breakdown("channel"),
    byBranch: breakdown("branch"),
    byInterest: breakdown("interest"),
    appointments: {
      total: appts.length,
      byStatus: apptStatus,
      attendance: ratio(apptStatus.attended, decided),
      cancelRate: ratio(apptStatus.cancelled + apptStatus.rescheduled, appts.length),
      unchecked: appts.filter((a) => a.reconciliation === "unchecked").length,
      mismatch: appts.filter((a) => a.reconciliation === "mismatch").length,
      byBranch: apptGroup((a) => a.branch, true),
      byDoctor: apptGroup((a) => a.doctor, false),
    },
    calls: { total: Number(ct?.total ?? 0), inbound: Number(ct?.inbound ?? 0), reached: Number(ct?.reached ?? 0), booked: Number(ct?.booked ?? 0), heat },
    daily,
    followUps: {
      open: Number(ot?.open ?? 0),
      overdue: Number(ot?.overdue ?? 0),
      dueToday: Number(ot?.dueToday ?? 0),
      teamOpen: Number(ot?.team ?? 0),
      doneInPeriod: team.total.followUpsDone,
      doneOnTime: team.total.followUpsOnTime,
    },
    team: team.rows,
  };
}
