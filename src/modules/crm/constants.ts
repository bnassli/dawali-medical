/**
 * C1 (ADR-046): structural codes of the CRM. These drive the workflow (which
 * inquiry is still open, which call outcome closes it, which appointment still
 * needs an attendance decision), so they are fixed sets enforced by CHECK
 * constraints, like the inventory movement types. The VALUES staff choose from
 * (branches, what the caller wants, where they heard of us, lost reasons...)
 * are data in crm_options (CLAUDE.md rule #10).
 */

/** The lists kept in crm_options. */
export const CRM_OPTION_LISTS = [
  "branch",
  "interest",
  "source",
  "channel",
  "lost_reason",
  "wrong_number_reason",
  "answered_topic",
  "referral_kind",
  "doctor",
] as const;
export type CrmOptionList = (typeof CRM_OPTION_LISTS)[number];

/**
 * One inquiry = one thing a person asked for. new → contacted → interested →
 * booked → attended is the open path; answered (a question was answered, not a
 * loss) and lost close it.
 */
export const INQUIRY_STATUSES = ["new", "contacted", "interested", "booked", "attended", "answered", "lost"] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];
export const OPEN_INQUIRY_STATUSES: readonly InquiryStatus[] = ["new", "contacted", "interested", "booked"];
/** The stage stepper on the card. */
export const INQUIRY_STAGES: readonly InquiryStatus[] = ["new", "contacted", "interested", "booked", "attended"];

export const CALL_OUTCOMES = [
  "no_answer",
  "busy",
  "interested",
  "booked",
  "answered",
  "referred",
  "not_interested",
  "wrong_number",
] as const;
export type CallOutcome = (typeof CALL_OUTCOMES)[number];

export const CALL_DIRECTIONS = ["inbound", "outbound"] as const;
export type CallDirection = (typeof CALL_DIRECTIONS)[number];

/**
 * C1 follows appointments that are booked in Clinicy. The row has its own
 * internal id from the start, so C2 (booking inside Dawali) keeps these rows
 * and only stops needing the Clinicy reference.
 */
export const APPOINTMENT_STATUSES = ["booked", "confirmed", "attended", "no_show", "cancelled", "rescheduled"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];
/** Still waiting for the patient. */
export const PENDING_APPOINTMENT_STATUSES: readonly AppointmentStatus[] = ["booked", "confirmed"];

export const RECONCILIATION_STATUSES = ["unchecked", "matched", "mismatch"] as const;
export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number];

export const APPOINTMENT_EXTERNAL_SYSTEMS = ["CLINICY"] as const;

/** After this many minutes past its time, a booked appointment needs an attendance decision. */
export const ATTENDANCE_GRACE_MINUTES = 60;

export const TASK_STATUSES = ["open", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** A referral goes to a team, not to one call-center agent. */
export const TASK_TEAMS = ["doctor", "supervisor"] as const;
export type TaskTeam = (typeof TASK_TEAMS)[number];

export const CONTACT_LANGUAGES = ["ar", "en"] as const;
export type ContactLanguage = (typeof CONTACT_LANGUAGES)[number];

/** A new inquiry not taken by anyone for this long is flagged on the Today list. */
export const NEW_INQUIRY_ALERT_MINUTES = 15;

/** No-answer attempts after which the card suggests WhatsApp. */
export const NO_ANSWER_WHATSAPP_AFTER = 3;

/**
 * Clinic opening hours by weekday (0 = Sunday ... 6 = Saturday), as published on the
 * clinic's website: Saturday to Wednesday 12:00–20:00, Thursday 12:00–18:00, Friday
 * closed. Used to flag an inquiry that arrived after hours and to count its waiting
 * time from the next opening. null = closed.
 */
export const CLINIC_HOURS: Record<number, { open: string; close: string } | null> = {
  0: { open: "12:00", close: "20:00" },
  1: { open: "12:00", close: "20:00" },
  2: { open: "12:00", close: "20:00" },
  3: { open: "12:00", close: "20:00" },
  4: { open: "12:00", close: "18:00" },
  5: null,
  6: { open: "12:00", close: "20:00" },
};

/** Option codes the workflow recognises (crm_options.code). */
export const CRM_OPTION_CODES = {
  /** The channel of requests sent from the clinic website's form: they come first among new inquiries. */
  WEBSITE_FORM: "website_form",
} as const;

/** Usual appointment times offered as one-tap choices when recording a Clinicy booking. */
export const QUICK_BOOKING_TIMES = ["12:30", "14:00", "16:00", "18:00"] as const;
