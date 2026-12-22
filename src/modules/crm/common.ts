import { z } from "zod";
import type { ActorContext } from "@/modules/permissions/types";
import { CLINIC_HOURS } from "./constants";

/**
 * C1 (ADR-046): shared pieces of the CRM services — errors the screens can show
 * in the user's language, the audit metadata, and clinic-time helpers (dates and
 * times are entered and shown in the clinic's time zone, APP_TIME_ZONE).
 */

export class CrmError extends Error {
  /** A message key so the screens can show it in the user's language. */
  constructor(
    message: string,
    readonly key?: string,
  ) {
    super(message);
    this.name = "CrmError";
  }
}

/** Someone else changed the record after it was opened (optimistic concurrency). */
export class CrmConflictError extends CrmError {
  constructor() {
    super("Someone else changed this after you opened it. Reload the page and try again.", "conflict");
    this.name = "CrmConflictError";
  }
}

export const meta = (actor: ActorContext) => ({ ip: actor.ip ?? null, userAgent: actor.userAgent ?? null });

export const text = (max: number) => z.string().trim().max(max);
export const optionalText = (max: number) =>
  text(max)
    .nullable()
    .optional()
    .transform((v) => (v ? v : null));

export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2027-01-31.");
export const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 14:30.");

interface LocalParts {
  date: string;
  time: string;
  weekday: number;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** The wall-clock date, time and weekday of an instant in a time zone. */
export function localParts(instant: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
    weekday: WEEKDAYS[get("weekday")] ?? 0,
  };
}

/** The instant of a clinic-local date and time ("2027-01-31", "14:30"). */
export function zonedToUtc(date: string, time: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = time.split(":").map(Number);
  const wall = Date.UTC(y!, m! - 1, d!, hh!, mm!);
  let guess = wall;
  // Two passes settle the offset, also across a DST change.
  for (let i = 0; i < 2; i++) {
    const p = localParts(new Date(guess), timeZone);
    const [py, pm, pd] = p.date.split("-").map(Number);
    const [ph, pmin] = p.time.split(":").map(Number);
    const shown = Date.UTC(py!, pm! - 1, pd!, ph!, pmin!);
    guess += wall - shown;
  }
  return new Date(guess);
}

/** A calendar date plus n days (YYYY-MM-DD, no time zone involved). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

/** Outside the clinic's opening hours at this instant? */
export function isAfterHours(instant: Date, timeZone: string): boolean {
  const p = localParts(instant, timeZone);
  const hours = CLINIC_HOURS[p.weekday];
  if (!hours) return true;
  return p.time < hours.open || p.time >= hours.close;
}

/**
 * When the clinic could first answer something that arrived at `instant`: the
 * instant itself inside opening hours, otherwise the next opening.
 */
export function answerableFrom(instant: Date, timeZone: string): Date {
  const start = localParts(instant, timeZone);
  for (let i = 0; i < 8; i++) {
    const date = addDays(start.date, i);
    const weekday = (start.weekday + i) % 7;
    const hours = CLINIC_HOURS[weekday];
    if (!hours) continue;
    const open = zonedToUtc(date, hours.open, timeZone);
    const close = zonedToUtc(date, hours.close, timeZone);
    if (instant < close) return instant > open ? instant : open;
  }
  return instant;
}

/** Whole minutes something has waited for an answer (counted from the next opening when it came after hours). */
export function minutesWaiting(createdAt: Date, now: Date, timeZone: string): number {
  return Math.max(0, Math.floor((now.getTime() - answerableFrom(createdAt, timeZone).getTime()) / 60000));
}
