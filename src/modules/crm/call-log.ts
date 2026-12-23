import { and, desc, eq, gte, ilike, lt, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Database } from "@/db/client";
import { crmCalls, crmContacts, users } from "@/db/schema";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { requirePermission } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { addDays, isoDate, zonedToUtc } from "./common";
import { CALL_DIRECTIONS, CALL_OUTCOMES, type CallDirection, type CallOutcome } from "./constants";
import { digitsOf, formatPhone, phoneKey } from "./phone";

/**
 * C1 (ADR-046, first release step 1): the call log — every call logged on one day, newest
 * first, with who logged it. Read-only: calls are append-only and are logged from the card.
 */

/** A day holds at most this many rows on screen; the page says when there are more. */
export const CALL_LOG_LIMIT = 300;

export const callLogFilterSchema = z.object({
  date: isoDate,
  outcome: z.enum(CALL_OUTCOMES).nullable().optional(),
  direction: z.enum(CALL_DIRECTIONS).nullable().optional(),
  agentId: z.string().uuid().nullable().optional(),
  /** A name or a number, matched like the search screen. */
  q: z.string().trim().max(80).nullable().optional(),
});
export type CallLogFilter = z.input<typeof callLogFilterSchema>;

export interface CallLogRow {
  id: string;
  at: Date;
  contactId: string;
  fullName: string;
  phone: string;
  direction: CallDirection;
  outcome: CallOutcome;
  note: string | null;
  agentId: string | null;
  agent: string | null;
}

export interface CallLog {
  rows: CallLogRow[];
  /** More calls matched than CALL_LOG_LIMIT. */
  truncated: boolean;
  /** Calls per outcome among the matched rows shown. */
  byOutcome: Partial<Record<CallOutcome, number>>;
}

export async function listCallLog(db: Database, actor: ActorContext, raw: CallLogFilter, clock: { timeZone: string }): Promise<CallLog> {
  await requirePermission(db, actor, PERMISSIONS.CRM_READ, { entityType: "crm_call" });
  const f = callLogFilterSchema.parse(raw);
  const conds: SQL[] = [
    gte(crmCalls.createdAt, zonedToUtc(f.date, "00:00", clock.timeZone)),
    lt(crmCalls.createdAt, zonedToUtc(addDays(f.date, 1), "00:00", clock.timeZone)),
  ];
  if (f.outcome) conds.push(eq(crmCalls.outcome, f.outcome));
  if (f.direction) conds.push(eq(crmCalls.direction, f.direction));
  if (f.agentId) conds.push(eq(crmCalls.createdBy, f.agentId));
  const q = f.q ?? "";
  if (q.length >= 2) {
    const digits = digitsOf(q);
    const looksLikeNumber = digits.length >= 3 && digits.length >= q.replace(/\s/g, "").length - 1;
    const key = looksLikeNumber ? phoneKey(q) : null;
    conds.push(
      looksLikeNumber
        ? key
          ? eq(crmContacts.phoneKey, key)
          : ilike(crmContacts.phoneKey, `%${digits.replace(/^0+/, "")}%`)
        : ilike(crmContacts.fullName, `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`),
    );
  }
  const found = await db
    .select({
      id: crmCalls.id,
      at: crmCalls.createdAt,
      contactId: crmCalls.contactId,
      fullName: crmContacts.fullName,
      phone: crmContacts.phoneDisplay,
      direction: crmCalls.direction,
      outcome: crmCalls.outcome,
      note: crmCalls.note,
      agentId: crmCalls.createdBy,
      agent: users.displayName,
    })
    .from(crmCalls)
    .innerJoin(crmContacts, eq(crmContacts.id, crmCalls.contactId))
    .leftJoin(users, eq(users.id, crmCalls.createdBy))
    .where(and(...conds))
    .orderBy(desc(crmCalls.createdAt), desc(crmCalls.id))
    .limit(CALL_LOG_LIMIT + 1);
  const rows: CallLogRow[] = found.slice(0, CALL_LOG_LIMIT).map((r) => ({
    ...r,
    phone: formatPhone(r.phone),
    direction: r.direction as CallDirection,
    outcome: r.outcome as CallOutcome,
  }));
  const byOutcome: Partial<Record<CallOutcome, number>> = {};
  for (const r of rows) byOutcome[r.outcome] = (byOutcome[r.outcome] ?? 0) + 1;
  return { rows, truncated: found.length > CALL_LOG_LIMIT, byOutcome };
}
