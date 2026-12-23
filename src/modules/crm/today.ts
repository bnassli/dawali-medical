import { alias } from "drizzle-orm/pg-core";
import { and, asc, eq, gte, isNotNull, isNull } from "drizzle-orm";
import type { Database } from "@/db/client";
import { crmContacts, crmInquiries, crmMissedCalls, crmOptions, users } from "@/db/schema";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { listAppointmentsForDay, listAwaitingDecision } from "./appointments";
import { addDays, localParts, minutesWaiting, zonedToUtc } from "./common";
import { CRM_OPTION_CODES, NEW_INQUIRY_ALERT_MINUTES, type ContactLanguage, type TaskTeam } from "./constants";
import { formatPhone } from "./phone";
import { listOpenTasks } from "./tasks";

/**
 * C1 (ADR-046): the Today screen — one ordered list of what to do now, so an agent
 * starts at the top: work handed to a team, appointments waiting for an attendance
 * decision, missed calls, new inquiries (oldest first; flagged after 15 minutes,
 * counted from the next opening when they came after hours), overdue and due
 * follow-ups, tomorrow's appointments to confirm, and branch transfers to accept.
 */

export type QueueKind = "team" | "awaiting" | "missed" | "new" | "overdue" | "due" | "confirm" | "transfer";

export interface QueueItem {
  kind: QueueKind;
  key: string;
  contactId: string | null;
  name: string;
  phone: string;
  interest?: string;
  branch?: string;
  channel?: string;
  source?: string;
  minutesWaiting?: number;
  late?: boolean;
  afterHours?: boolean;
  /** Sent from the clinic website's form. */
  website?: boolean;
  language?: ContactLanguage;
  unowned?: boolean;
  contactVersion?: number;
  reason?: string;
  team?: TaskTeam | null;
  owner?: string | null;
  time?: string;
  doctor?: string | null;
  transferTo?: string;
  inquiryId?: string;
  inquiryVersion?: number;
  missedId?: string;
}

export interface TodayOverview {
  kpis: { newInquiries: number; followUps: number; toConfirm: number; noShowsOrAwaiting: number };
  queue: QueueItem[];
}

export async function todayOverview(db: Database, actor: ActorContext, clock: { now?: Date; timeZone: string }): Promise<TodayOverview> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_today" });
  const now = clock.now ?? new Date();
  const tz = clock.timeZone;
  const today = localParts(now, tz).date;
  const endOfToday = zonedToUtc(addDays(today, 1), "00:00", tz);
  const interest = alias(crmOptions, "q_interest");
  const branch = alias(crmOptions, "q_branch");
  const channel = alias(crmOptions, "q_channel");
  const source = alias(crmOptions, "q_source");
  const target = alias(crmOptions, "q_target");

  const [teamTasks, allTasks, awaiting, tomorrow, todaysAppts, missed, fresh, transfers] = await Promise.all([
    listOpenTasks(db, actor, "team", now),
    listOpenTasks(db, actor, "all", now),
    listAwaitingDecision(db, actor, { now, timeZone: tz }),
    listAppointmentsForDay(db, actor, { date: addDays(today, 1) }, { now, timeZone: tz }),
    listAppointmentsForDay(db, actor, { date: today }, { now, timeZone: tz }),
    db
      .select()
      .from(crmMissedCalls)
      .where(and(isNull(crmMissedCalls.resolvedAt), gte(crmMissedCalls.occurredAt, new Date(now.getTime() - 7 * 86400000))))
      .orderBy(asc(crmMissedCalls.occurredAt)),
    db
      .select({
        q: crmInquiries,
        name: crmContacts.fullName,
        phone: crmContacts.phoneDisplay,
        language: crmContacts.language,
        ownerUserId: crmContacts.ownerUserId,
        contactVersion: crmContacts.version,
        owner: users.displayName,
        interest: interest.label,
        branch: branch.label,
        channel: channel.label,
        channelCode: channel.code,
        source: source.label,
      })
      .from(crmInquiries)
      .innerJoin(crmContacts, eq(crmContacts.id, crmInquiries.contactId))
      .leftJoin(users, eq(users.id, crmContacts.ownerUserId))
      .innerJoin(interest, eq(interest.id, crmInquiries.interestOptionId))
      .innerJoin(branch, eq(branch.id, crmInquiries.branchOptionId))
      .innerJoin(channel, eq(channel.id, crmInquiries.channelOptionId))
      .innerJoin(source, eq(source.id, crmInquiries.sourceOptionId))
      .where(eq(crmInquiries.status, "new"))
      .orderBy(asc(crmInquiries.createdAt))
      .limit(200),
    db
      .select({ q: crmInquiries, name: crmContacts.fullName, phone: crmContacts.phoneDisplay, branch: branch.label, target: target.label })
      .from(crmInquiries)
      .innerJoin(crmContacts, eq(crmContacts.id, crmInquiries.contactId))
      .innerJoin(branch, eq(branch.id, crmInquiries.branchOptionId))
      .innerJoin(target, eq(target.id, crmInquiries.transferToBranchOptionId))
      .where(isNotNull(crmInquiries.transferToBranchOptionId))
      .orderBy(asc(crmInquiries.transferRequestedAt)),
  ]);

  const personal = allTasks.filter((t) => !t.team && t.dueAt < endOfToday);
  const queue: QueueItem[] = [
    ...teamTasks.map((t) => ({ kind: "team" as const, key: `t-${t.id}`, contactId: t.contactId, name: t.fullName, phone: t.phone, reason: t.reason, team: t.team, owner: t.owner })),
    ...awaiting.map((a) => ({ kind: "awaiting" as const, key: `a-${a.id}`, contactId: a.contactId, name: a.fullName, phone: a.phone, time: a.time, doctor: a.doctorName, branch: a.branch })),
    ...missed.map((m) => ({
      kind: "missed" as const,
      key: `m-${m.id}`,
      contactId: null,
      name: formatPhone(m.phoneDisplay),
      phone: formatPhone(m.phoneDisplay),
      time: localParts(m.occurredAt, tz).time,
      missedId: m.id,
    })),
    // Website-form requests first, then the rest; each group oldest first.
    ...[...fresh.filter((f) => f.channelCode === CRM_OPTION_CODES.WEBSITE_FORM), ...fresh.filter((f) => f.channelCode !== CRM_OPTION_CODES.WEBSITE_FORM)].map((f) => {
      const waited = minutesWaiting(f.q.createdAt, now, tz);
      return {
        kind: "new" as const,
        key: `n-${f.q.id}`,
        contactId: f.q.contactId,
        name: f.name,
        phone: formatPhone(f.phone),
        interest: f.interest,
        branch: f.branch,
        channel: f.channel,
        source: f.source,
        minutesWaiting: waited,
        late: waited > NEW_INQUIRY_ALERT_MINUTES,
        afterHours: f.q.afterHours,
        website: f.channelCode === CRM_OPTION_CODES.WEBSITE_FORM,
        language: f.language as ContactLanguage,
        unowned: !f.ownerUserId,
        owner: f.owner,
        contactVersion: f.contactVersion,
        inquiryId: f.q.id,
      };
    }),
    ...personal.filter((t) => t.overdue).map((t) => ({ kind: "overdue" as const, key: `t-${t.id}`, contactId: t.contactId, name: t.fullName, phone: t.phone, reason: t.reason, owner: t.owner, time: localParts(t.dueAt, tz).time })),
    ...personal.filter((t) => !t.overdue).map((t) => ({ kind: "due" as const, key: `t-${t.id}`, contactId: t.contactId, name: t.fullName, phone: t.phone, reason: t.reason, owner: t.owner, time: localParts(t.dueAt, tz).time })),
    ...tomorrow
      .filter((a) => a.status === "booked")
      .map((a) => ({ kind: "confirm" as const, key: `c-${a.id}`, contactId: a.contactId, name: a.fullName, phone: a.phone, time: a.time, doctor: a.doctorName, branch: a.branch })),
    ...transfers.map((t) => ({
      kind: "transfer" as const,
      key: `x-${t.q.id}`,
      contactId: t.q.contactId,
      name: t.name,
      phone: formatPhone(t.phone),
      branch: t.branch,
      transferTo: t.target,
      inquiryId: t.q.id,
      inquiryVersion: t.q.version,
    })),
  ];

  return {
    kpis: {
      newInquiries: fresh.length,
      followUps: personal.length,
      toConfirm: tomorrow.filter((a) => a.status === "booked").length,
      noShowsOrAwaiting: todaysAppts.filter((a) => a.status === "no_show").length + awaiting.length,
    },
    queue,
  };
}


