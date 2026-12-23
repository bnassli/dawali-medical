import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "@/db/client";
import { auditLogs, crmAppointments, crmCalls, crmInquiries, crmTasks } from "@/db/schema";
import {
  addCrmOption,
  agentReport,
  managerDashboard,
  answerableFrom,
  completeTask,
  createContact,
  createContactFromPatient,
  createTask,
  CrmConflictError,
  CrmError,
  dismissMissedCall,
  getContactCard,
  isAfterHours,
  linkContactPatient,
  listAppointmentsForDay,
  listCrmAgents,
  listCallLog,
  listCrmOptions,
  listOpenTasks,
  logCall,
  minutesWaiting,
  openInquiry,
  recordMissedCall,
  requestBranchTransfer,
  rescheduleAppointment,
  resolveBranchTransfer,
  searchCrm,
  setAppointmentStatus,
  setContactOwner,
  setNoMarketing,
  setReconciliation,
  listRecentDoctors,
  todayOverview,
  zonedToUtc,
  type CrmOptionView,
} from "@/modules/crm/service";
import { digitsOf, formatPhone, phoneKey } from "@/modules/crm/phone";
import { CRM_DICTS, fillCrm, WHATSAPP_TEMPLATES } from "@/modules/crm/i18n";
import { createPatient } from "@/modules/patients/service";
import { ForbiddenError } from "@/modules/permissions/service";
import type { ActorContext } from "@/modules/permissions/types";
import { createVisit } from "@/modules/visits/service";
import { createTestUser, openTestDb, uniqueSuffix } from "./helpers";

const TZ = "Asia/Riyadh";
/** A Monday at 13:00 in Riyadh: inside opening hours. */
const MONDAY_1PM = zonedToUtc("2027-03-01", "13:00", TZ);

function randomMobile(): string {
  const n = String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  return `05${n}`;
}

describe("C1 CRM: phone numbers and clinic hours (ADR-046)", () => {
  it("normalises Saudi numbers in any format, Arabic digits included", () => {
    const key = "966551234567";
    for (const typed of ["0551234567", "055 123 4567", "+966551234567", "00966 55 123 4567", "551234567", "٠٥٥١٢٣٤٥٦٧", "+9660551234567"]) {
      expect(phoneKey(typed)).toBe(key);
    }
    expect(phoneKey("+971 50 123 4567")).toBe("971501234567");
    expect(phoneKey("12345")).toBeNull();
    expect(digitsOf("۰۵۵")).toBe("055");
    expect(formatPhone("+966551234567")).toBe("055 123 4567");
    expect(formatPhone("+971 50 123 4567")).toBe("+971 50 123 4567");
  });

  it("knows the opening hours and counts waiting time from the next opening", () => {
    expect(isAfterHours(MONDAY_1PM, TZ)).toBe(false);
    expect(isAfterHours(zonedToUtc("2027-03-01", "23:40", TZ), TZ)).toBe(true);
    expect(isAfterHours(zonedToUtc("2027-03-04", "18:30", TZ), TZ)).toBe(true); // Thursday closes at 18:00
    expect(isAfterHours(zonedToUtc("2027-03-05", "14:00", TZ), TZ)).toBe(true); // Friday closed
    // Sunday 23:40 → answerable Monday 12:00; at Monday 12:20 it has waited 20 minutes.
    const lateSunday = zonedToUtc("2027-02-28", "23:40", TZ);
    expect(answerableFrom(lateSunday, TZ).toISOString()).toBe(zonedToUtc("2027-03-01", "12:00", TZ).toISOString());
    expect(minutesWaiting(lateSunday, zonedToUtc("2027-03-01", "12:20", TZ), TZ)).toBe(20);
    // Thursday 19:00 → Friday closed → Saturday 12:00.
    expect(answerableFrom(zonedToUtc("2027-03-04", "19:00", TZ), TZ).toISOString()).toBe(zonedToUtc("2027-03-06", "12:00", TZ).toISOString());
  });
});

describe("C1 CRM: callers, calls, appointments, follow-ups (ADR-046)", () => {
  let db: Database;
  let close: () => Promise<void>;
  let agent: ActorContext;
  let agent2: ActorContext;
  let reception: ActorContext;
  let doctor: ActorContext;
  let admin: ActorContext;
  let storekeeper: ActorContext;
  let opts: CrmOptionView[];
  const opt = (list: string, label: string) => opts.find((o) => o.listCode === list && o.label === label)!.id;
  const clock = (now = MONDAY_1PM) => ({ now, timeZone: TZ });

  beforeAll(async () => {
    ({ db, close } = openTestDb());
    agent = (await createTestUser(db, { roleCode: "CALL_CENTER", displayName: `Sara ${uniqueSuffix()}` })).actor;
    agent2 = (await createTestUser(db, { roleCode: "CALL_CENTER" })).actor;
    reception = (await createTestUser(db, { roleCode: "RECEPTION" })).actor;
    doctor = (await createTestUser(db, { roleCode: "DOCTOR" })).actor;
    admin = (await createTestUser(db, { roleCode: "ADMIN" })).actor;
    storekeeper = (await createTestUser(db, { roleCode: "INVENTORY" })).actor;
    opts = await listCrmOptions(db, agent);
  });
  afterAll(async () => close());

  async function newCaller(name = `Caller ${uniqueSuffix()}`, phone = randomMobile(), now = MONDAY_1PM, actor = agent) {
    const id = randomUUID();
    const inquiryId = randomUUID();
    await createContact(
      db,
      actor,
      {
        id,
        inquiryId,
        fullName: name,
        phone,
        interestId: opt("interest", "دوالي الساقين"),
        sourceId: opt("source", "سناب شات"),
        channelId: opt("channel", "الرقم الموحد"),
        branchId: opt("branch", "الرياض"),
      },
      clock(now),
    );
    return { id, inquiryId, phone };
  }
  const call = (contactId: string, extra: Record<string, unknown>, now = MONDAY_1PM, actor = agent) =>
    logCall(db, actor, { id: randomUUID(), contactId, ...extra } as Parameters<typeof logCall>[2], clock(now));
  const status = async (inquiryId: string) => (await db.select().from(crmInquiries).where(eq(crmInquiries.id, inquiryId)))[0]!.status;

  it("seeds the option lists as data, grouped by clinic", () => {
    expect(opts.filter((o) => o.listCode === "branch").map((o) => o.label)).toEqual(["الرياض", "الدمام", "جدة"]);
    expect(opts.find((o) => o.label === "ألياف الرحم")!.groupLabel).toBe("العيادة النسائية");
    expect(opts.some((o) => o.listCode === "lost_reason" && o.label === "الطبيب غير متوفر")).toBe(true);
  });

  it("registers a caller with a first inquiry, audited, and finds them by any number format", async () => {
    const { id, inquiryId, phone } = await newCaller("نورة العتيبي");
    const card = (await getContactCard(db, agent, id, MONDAY_1PM))!;
    expect(card.fullName).toBe("نورة العتيبي");
    expect(card.ownerUserId).toBe(agent.userId);
    expect(card.current!.id).toBe(inquiryId);
    expect(card.current!.status).toBe("new");
    expect(card.current!.clinic).toBe("عيادة الدوالي");
    expect(card.current!.afterHours).toBe(false);
    const arabic = phone.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    for (const q of [phone, `+966${phone.slice(1)}`, arabic, `${phone.slice(0, 3)} ${phone.slice(3, 6)} ${phone.slice(6)}`]) {
      const r = await searchCrm(db, agent, q);
      expect(r.contacts.map((c) => c.id)).toEqual([id]);
    }
    expect((await searchCrm(db, agent, "نورة العت")).contacts.some((c) => c.id === id)).toBe(true);
    const audit = await db.select().from(auditLogs).where(and(eq(auditLogs.entityType, "crm_contact"), eq(auditLogs.entityId, id)));
    expect(audit.map((a) => a.action)).toContain("crm.contact_create");
  });

  it("a repeated submit is not a second person; a bad number is refused", async () => {
    const id = randomUUID();
    const input = {
      id,
      inquiryId: randomUUID(),
      fullName: "Twice",
      phone: randomMobile(),
      interestId: opt("interest", "دوالي الساقين"),
      sourceId: opt("source", "تيك توك"),
      channelId: opt("channel", "واتساب"),
      branchId: opt("branch", "جدة"),
    };
    expect((await createContact(db, agent, input, clock())).replayed).toBe(false);
    expect((await createContact(db, agent, input, clock())).replayed).toBe(true);
    await expect(createContact(db, agent, { ...input, id: randomUUID(), inquiryId: randomUUID(), phone: "123" }, clock())).rejects.toThrow(CrmError);
  });

  it("shows everyone on a shared number and lets staff link the right patient file", async () => {
    const phone = randomMobile();
    const s = uniqueSuffix();
    const patient = await createPatient(db, reception, {
      firstName: `Khaled-${s}`,
      lastName: "Otaibi",
      middleName: undefined,
      dateOfBirth: undefined,
      sex: undefined,
      phone: `+966 ${phone.slice(1)}`,
      email: undefined,
      icareFileNo: `F-${s}`,
    });
    const { id } = await newCaller(`Noura-${s}`, phone);
    const r = await searchCrm(db, agent, phone);
    expect(r.sharedNumber).toBe(true);
    expect(r.contacts.map((c) => c.id)).toEqual([id]);
    expect(r.patients.map((p) => p.fileNo)).toEqual([`F-${s}`]);
    // By file number too.
    expect((await searchCrm(db, agent, `F-${s}`)).patients.map((p) => p.id)).toEqual([patient.id]);
    expect((await searchCrm(db, agent, `Khaled-${s}`)).patients.map((p) => p.id)).toEqual([patient.id]);

    // Opening a card from the file links it.
    const fromFile = randomUUID();
    await createContactFromPatient(
      db,
      agent,
      { id: fromFile, inquiryId: randomUUID(), patientId: patient.id, interestId: opt("interest", "دوالي الساقين"), sourceId: opt("source", "من مريض"), channelId: opt("channel", "الرقم الموحد"), branchId: opt("branch", "الرياض") },
      clock(),
    );
    const card = (await getContactCard(db, agent, fromFile))!;
    expect(card.patient!.fileNo).toBe(`F-${s}`);
    expect(card.samePhone.map((x) => x.id)).toEqual([id]);
    // The search now shows the patient once, as the card.
    const again = await searchCrm(db, agent, phone);
    expect(again.contacts.map((c) => c.id).sort()).toEqual([id, fromFile].sort());
    expect(again.patients).toHaveLength(0);

    // Link / unlink the other person, with optimistic concurrency.
    const other = (await getContactCard(db, agent, id))!;
    await linkContactPatient(db, agent, { contactId: id, expectedVersion: other.version, patientId: patient.id });
    await expect(linkContactPatient(db, agent, { contactId: id, expectedVersion: other.version, patientId: null })).rejects.toThrow(CrmConflictError);
  });

  it("a doctor reads but cannot write; the storekeeper sees nothing", async () => {
    const { id } = await newCaller();
    expect(await getContactCard(db, doctor, id)).not.toBeNull();
    await expect(call(id, { outcome: "interested" }, MONDAY_1PM, doctor)).rejects.toThrow(ForbiddenError);
    await expect(searchCrm(db, storekeeper, "05")).rejects.toThrow(ForbiddenError);
    const denied = await db.select().from(auditLogs).where(and(eq(auditLogs.action, "access.denied"), eq(auditLogs.actorUserId, storekeeper.userId)));
    expect(denied.length).toBeGreaterThan(0);
  });

  it("call outcomes move the inquiry: interested, answered (closed, not lost), not interested (reason required)", async () => {
    const a = await newCaller();
    await call(a.id, { outcome: "interested", need: "Laser session", bestTime: "after 5", followUp: { date: "2027-03-02", time: "17:30" } });
    expect(await status(a.inquiryId)).toBe("interested");
    const tasks = await db.select().from(crmTasks).where(eq(crmTasks.contactId, a.id));
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.dueAt.toISOString()).toBe(zonedToUtc("2027-03-02", "17:30", TZ).toISOString());

    const b = await newCaller();
    await expect(call(b.id, { outcome: "answered" })).rejects.toThrow();
    await call(b.id, { outcome: "answered", topicId: opt("answered_topic", "التأمين") });
    expect(await status(b.inquiryId)).toBe("answered");

    const c = await newCaller();
    await call(c.id, { outcome: "interested", followUp: { date: "2027-03-03", time: "13:00" } });
    await expect(call(c.id, { outcome: "not_interested" })).rejects.toThrow();
    await call(c.id, { outcome: "not_interested", reasonId: opt("lost_reason", "السعر"), retryOn: "2027-06-01", note: "Too expensive now" });
    const [q] = await db.select().from(crmInquiries).where(eq(crmInquiries.id, c.inquiryId));
    expect(q!.status).toBe("lost");
    expect(q!.retryOn).toBe("2027-06-01");
    // Its open follow-up is closed with it.
    expect((await db.select().from(crmTasks).where(and(eq(crmTasks.contactId, c.id), eq(crmTasks.status, "open"))))).toHaveLength(0);
    // A closed inquiry cannot be marked interested: open a new one.
    await expect(call(c.id, { outcome: "interested" })).rejects.toThrow(CrmError);
    await openInquiry(db, agent, { id: randomUUID(), contactId: c.id, interestId: opt("interest", "ألياف الرحم"), sourceId: opt("source", "إنستغرام"), channelId: opt("channel", "واتساب"), branchId: opt("branch", "الرياض") }, clock());
    await call(c.id, { outcome: "interested" });
    const card = (await getContactCard(db, agent, c.id))!;
    expect(card.inquiries).toHaveLength(2);
    expect(card.current!.interest).toBe("ألياف الرحم");
    expect(card.current!.status).toBe("interested");
  });

  it("counts no-answer attempts and suggests WhatsApp after three; a repeated call is not logged twice", async () => {
    const a = await newCaller();
    const callId = randomUUID();
    await logCall(db, agent, { id: callId, contactId: a.id, outcome: "no_answer" }, clock());
    expect((await logCall(db, agent, { id: callId, contactId: a.id, outcome: "no_answer" }, clock())).replayed).toBe(true);
    await call(a.id, { outcome: "no_answer" });
    let card = (await getContactCard(db, agent, a.id))!;
    expect(card.noAnswerStreak).toBe(2);
    expect(card.suggestWhatsApp).toBe(false);
    await call(a.id, { outcome: "no_answer" });
    card = (await getContactCard(db, agent, a.id))!;
    expect(card.suggestWhatsApp).toBe(true);
    expect(await status(a.inquiryId)).toBe("new");
    // Calls are append-only.
    await expect(db.execute(sql`UPDATE crm_calls SET note = 'x' WHERE id = ${callId}`)).rejects.toThrow();
  });

  it("a referral or complaint becomes a team task at the top of Today", async () => {
    const a = await newCaller();
    const r = await call(a.id, { outcome: "referred", referralKindId: opt("referral_kind", "سؤال طبي"), team: "doctor", note: "Pain after the session" });
    expect(r.taskIds).toHaveLength(1);
    const team = await listOpenTasks(db, agent, "team", MONDAY_1PM);
    const mine = team.find((t) => t.contactId === a.id)!;
    expect(mine.team).toBe("doctor");
    expect(mine.reason).toContain("Pain after the session");
    const today = await todayOverview(db, agent, clock());
    expect(today.queue[0]!.kind).toBe("team");
    await completeTask(db, admin, { id: mine.id, expectedVersion: mine.version, note: "Doctor called back" });
    expect((await listOpenTasks(db, agent, "team")).some((t) => t.id === mine.id)).toBe(false);
  });

  it("follows a Clinicy appointment: booked, confirmed, attended linked to the visit; the inquiry is attended", async () => {
    const s = uniqueSuffix();
    const phone = randomMobile();
    const patient = await createPatient(db, reception, { firstName: `Fahd-${s}`, lastName: "Dosari", middleName: undefined, dateOfBirth: undefined, sex: undefined, phone, email: undefined, icareFileNo: `A-${s}` });
    const a = await newCaller(`Fahd-${s}`, phone);
    const apptId = randomUUID();
    await call(a.id, { outcome: "booked", booking: { appointmentId: apptId, clinicyRef: `CL-${s}`, date: "2027-03-02", time: "13:30", doctorName: "Dr. Ahmad", branchId: opt("branch", "الرياض") } });
    expect(await status(a.inquiryId)).toBe("booked");
    const day = await listAppointmentsForDay(db, agent, { date: "2027-03-02" }, clock());
    const row = day.find((x) => x.id === apptId)!;
    expect(row.time).toBe("13:30");
    expect(row.externalRef).toBe(`CL-${s}`);

    // Tomorrow's booked appointment is on Today to confirm.
    expect((await todayOverview(db, agent, clock())).queue.some((q) => q.kind === "confirm" && q.contactId === a.id)).toBe(true);
    await setAppointmentStatus(db, agent, { id: apptId, expectedVersion: row.version, status: "confirmed" });
    await setReconciliation(db, agent, { id: apptId, expectedVersion: row.version + 1, reconciliation: "matched" });
    // Stale version.
    await expect(setAppointmentStatus(db, agent, { id: apptId, expectedVersion: row.version, status: "attended" })).rejects.toThrow(CrmConflictError);

    // After the grace period without a decision: awaiting.
    const late = zonedToUtc("2027-03-02", "14:45", TZ);
    const today = await todayOverview(db, agent, clock(late));
    expect(today.queue.some((q) => q.kind === "awaiting" && q.contactId === a.id)).toBe(true);

    const card = (await getContactCard(db, reception, a.id))!;
    await linkContactPatient(db, reception, { contactId: a.id, expectedVersion: card.version, patientId: patient.id });
    const visit = await createVisit(db, doctor, { patientId: patient.id, reason: "EVLT" });
    const otherPatient = await createPatient(db, reception, { firstName: `X-${s}`, lastName: "Y", middleName: undefined, dateOfBirth: undefined, sex: undefined, phone: undefined, email: undefined });
    const wrongVisit = await createVisit(db, doctor, { patientId: otherPatient.id, reason: "Other" });
    await expect(setAppointmentStatus(db, reception, { id: apptId, expectedVersion: row.version + 2, status: "attended", visitId: wrongVisit.id })).rejects.toThrow(CrmError);
    await setAppointmentStatus(db, reception, { id: apptId, expectedVersion: row.version + 2, status: "attended", visitId: visit.id });
    const [stored] = await db.select().from(crmAppointments).where(eq(crmAppointments.id, apptId));
    expect(stored!.status).toBe("attended");
    expect(stored!.visitId).toBe(visit.id);
    expect(await status(a.inquiryId)).toBe("attended");
  });

  it("a no-show creates a rebooking follow-up; rescheduling keeps the history", async () => {
    const a = await newCaller();
    const apptId = randomUUID();
    await call(a.id, { outcome: "booked", booking: { appointmentId: apptId, clinicyRef: "CL-1", date: "2027-03-01", time: "12:00", doctorName: null, branchId: opt("branch", "جدة") } });
    await setAppointmentStatus(db, agent, { id: apptId, expectedVersion: 1, status: "no_show" });
    expect(await status(a.inquiryId)).toBe("interested");
    const tasks = await db.select().from(crmTasks).where(and(eq(crmTasks.contactId, a.id), eq(crmTasks.status, "open")));
    expect(tasks.map((t) => t.reason)).toContain("Rebook: did not attend");
    const newId = randomUUID();
    await rescheduleAppointment(db, agent, { id: apptId, expectedVersion: 2, newId, clinicyRef: "CL-2", date: "2027-03-08", time: "16:00", doctorName: "Dr. Huda", branchId: opt("branch", "جدة") }, clock());
    const both = await db.select().from(crmAppointments).where(eq(crmAppointments.contactId, a.id));
    expect(both.find((x) => x.id === apptId)!.status).toBe("rescheduled");
    expect(both.find((x) => x.id === newId)!.rescheduledFromId).toBe(apptId);
    expect(await status(a.inquiryId)).toBe("booked");
    // An attended appointment cannot go back.
    await setAppointmentStatus(db, agent, { id: newId, expectedVersion: 1, status: "attended" });
    await expect(setAppointmentStatus(db, agent, { id: newId, expectedVersion: 2, status: "no_show" })).rejects.toThrow(CrmError);
  });

  it("transfers an inquiry to another branch only when that branch accepts", async () => {
    const a = await newCaller();
    let card = (await getContactCard(db, agent, a.id))!;
    await requestBranchTransfer(db, agent, { inquiryId: a.inquiryId, expectedVersion: card.current!.version, toBranchId: opt("branch", "جدة") });
    card = (await getContactCard(db, agent, a.id))!;
    expect(card.current!.branch).toBe("الرياض");
    expect(card.current!.transferTo).toBe("جدة");
    expect((await todayOverview(db, agent, clock())).queue.some((q) => q.kind === "transfer" && q.inquiryId === a.inquiryId)).toBe(true);
    await resolveBranchTransfer(db, agent2, { inquiryId: a.inquiryId, expectedVersion: card.current!.version, accept: true });
    card = (await getContactCard(db, agent, a.id))!;
    expect(card.current!.branch).toBe("جدة");
    expect(card.current!.transferTo).toBeNull();
    expect(card.ownerUserId).toBe(agent2.userId);
  });

  it("owners, unowned callers and the stop-marketing flag", async () => {
    const a = await newCaller();
    let card = (await getContactCard(db, agent, a.id))!;
    await setContactOwner(db, agent, { contactId: a.id, expectedVersion: card.version, ownerUserId: null });
    card = (await getContactCard(db, agent, a.id))!;
    expect(card.ownerUserId).toBeNull();
    // Giving it to someone else needs crm.manage.
    await expect(setContactOwner(db, agent, { contactId: a.id, expectedVersion: card.version, ownerUserId: agent2.userId })).rejects.toThrow(ForbiddenError);
    await setContactOwner(db, admin, { contactId: a.id, expectedVersion: card.version, ownerUserId: agent2.userId });
    card = (await getContactCard(db, agent, a.id))!;
    expect(card.owner).toBeTruthy();
    await setNoMarketing(db, agent, { contactId: a.id, expectedVersion: card.version, noMarketing: true });
    expect((await getContactCard(db, agent, a.id))!.noMarketing).toBe(true);
    const agents = await listCrmAgents(db, agent);
    expect(agents.some((x) => x.id === agent.userId)).toBe(true);
    expect(agents.some((x) => x.id === doctor.userId)).toBe(false);
  });

  it("missed calls wait on Today until the number is registered or dismissed", async () => {
    const phone = randomMobile();
    const missed = randomUUID();
    await recordMissedCall(db, agent, { id: missed, phone }, MONDAY_1PM);
    expect((await todayOverview(db, agent, clock())).queue.some((q) => q.kind === "missed" && q.missedId === missed)).toBe(true);
    await newCaller("Callback", `+966${phone.slice(1)}`);
    expect((await todayOverview(db, agent, clock())).queue.some((q) => q.missedId === missed)).toBe(false);
    const other = randomUUID();
    await recordMissedCall(db, agent, { id: other, phone: randomMobile() }, MONDAY_1PM);
    await dismissMissedCall(db, agent, { id: other });
    expect((await todayOverview(db, agent, clock())).queue.some((q) => q.missedId === other)).toBe(false);
  });

  it("new inquiries: after-hours arrivals count from the opening, and late ones are flagged", async () => {
    const night = zonedToUtc("2027-02-28", "23:40", TZ);
    const a = await newCaller(`Night ${uniqueSuffix()}`, randomMobile(), night);
    const at = zonedToUtc("2027-03-01", "12:20", TZ);
    const item = (await todayOverview(db, agent, clock(at))).queue.find((q) => q.kind === "new" && q.contactId === a.id)!;
    expect(item.afterHours).toBe(true);
    expect(item.minutesWaiting).toBe(20);
    expect(item.late).toBe(true);
    const ordered = (await todayOverview(db, agent, clock(at))).queue.map((q) => q.kind);
    const firstNew = ordered.indexOf("new");
    expect(ordered.slice(0, firstNew).every((k) => k === "team" || k === "awaiting" || k === "missed")).toBe(true);
  });

  it("a follow-up made by hand, then done from the call; tasks with a stale version are refused", async () => {
    const a = await newCaller();
    const taskId = randomUUID();
    await createTask(db, agent, { id: taskId, contactId: a.id, reason: "Send the price list", date: "2027-03-01", time: "12:30" }, clock());
    const overdue = (await listOpenTasks(db, agent, "mine", MONDAY_1PM)).find((t) => t.id === taskId)!;
    expect(overdue.overdue).toBe(true);
    await call(a.id, { outcome: "interested", taskId });
    const [t] = await db.select().from(crmTasks).where(eq(crmTasks.id, taskId));
    expect(t!.status).toBe("done");
    await expect(completeTask(db, agent, { id: taskId, expectedVersion: 1 })).rejects.toThrow(CrmError);
    const calls = await db.select().from(crmCalls).where(eq(crmCalls.contactId, a.id));
    expect(calls).toHaveLength(1);
  });

  it("website-form requests come first among new inquiries, marked as such", async () => {
    expect(opts.find((o) => o.listCode === "channel" && o.label === "نموذج الموقع")!.code).toBe("website_form");
    const at = zonedToUtc("2027-03-01", "13:00", TZ);
    const phoneFirst = await newCaller(`Phone ${uniqueSuffix()}`, randomMobile(), zonedToUtc("2027-03-01", "12:05", TZ));
    const id = randomUUID();
    await createContact(
      db,
      agent,
      { id, inquiryId: randomUUID(), fullName: `Web ${uniqueSuffix()}`, phone: randomMobile(), interestId: opt("interest", "دوالي الساقين"), sourceId: opt("source", "إعلان جوجل"), channelId: opt("channel", "نموذج الموقع"), branchId: opt("branch", "الرياض") },
      clock(zonedToUtc("2027-03-01", "12:50", TZ)),
    );
    const news = (await todayOverview(db, agent, clock(at))).queue.filter((q) => q.kind === "new");
    const web = news.findIndex((q) => q.contactId === id);
    const phone = news.findIndex((q) => q.contactId === phoneFirst.id);
    expect(news[web]!.website).toBe(true);
    expect(news[phone]!.website).toBe(false);
    expect(web).toBeLessThan(phone);
  });

  it("offers the doctors used on recent bookings, most used first", async () => {
    const s = uniqueSuffix();
    for (const doctorName of [`Dr. A ${s}`, `Dr. A ${s}`, `Dr. B ${s}`]) {
      const a = await newCaller();
      await call(a.id, { outcome: "booked", booking: { appointmentId: randomUUID(), clinicyRef: `R-${randomUUID().slice(0, 6)}`, date: "2027-03-03", time: "14:00", doctorName, branchId: opt("branch", "الرياض") } });
    }
    const doctors = await listRecentDoctors(db, agent, new Date(), 50);
    expect(doctors.indexOf(`Dr. A ${s}`)).toBeGreaterThanOrEqual(0);
    expect(doctors.indexOf(`Dr. A ${s}`)).toBeLessThan(doctors.indexOf(`Dr. B ${s}`));
  });

  it("the clinic's doctors are a managed list: a manager adds one, staff see it, staff cannot add", async () => {
    const label = `د. ${uniqueSuffix()}`;
    await expect(addCrmOption(db, agent, { listCode: "doctor", label })).rejects.toBeInstanceOf(ForbiddenError);
    const added = await addCrmOption(db, admin, { listCode: "doctor", label, labelEn: "Dr. Test" });
    expect(added.listCode).toBe("doctor");
    const seen = await listCrmOptions(db, agent);
    expect(seen.some((o) => o.listCode === "doctor" && o.label === label)).toBe(true);
  });

  it("the call log lists one day's calls with who logged them, filtered by outcome, agent and name", async () => {
    const day = "2027-03-08";
    const at = (time: string) => zonedToUtc(day, time, TZ);
    // A letter first: an all-digit suffix would be searched as a phone number.
    const s = `x${uniqueSuffix()}`;
    const a = await newCaller(`Log A ${s}`, randomMobile(), at("12:30"));
    const b = await newCaller(`Log B ${s}`, randomMobile(), at("12:30"));
    await call(a.id, { outcome: "no_answer" }, at("13:00"));
    await call(a.id, { outcome: "interested", need: "consultation" }, at("15:00"));
    await call(b.id, { outcome: "busy" }, at("14:00"), agent2);
    await call(b.id, { outcome: "no_answer" }, zonedToUtc("2027-03-09", "13:00", TZ));
    const mine = (await listCallLog(db, agent, { date: day, q: `Log A ${s}` }, { timeZone: TZ })).rows;
    expect(mine.map((r) => r.outcome)).toEqual(["interested", "no_answer"]);
    expect(mine[0]!.agentId).toBe(agent.userId);
    const all = await listCallLog(db, agent, { date: day, q: s }, { timeZone: TZ });
    expect(all.rows).toHaveLength(3);
    expect(all.byOutcome.no_answer).toBe(1);
    expect((await listCallLog(db, agent, { date: day, q: s, outcome: "busy" }, { timeZone: TZ })).rows.map((r) => r.contactId)).toEqual([b.id]);
    expect((await listCallLog(db, agent, { date: day, q: s, agentId: agent2.userId }, { timeZone: TZ })).rows).toHaveLength(1);
    expect((await listCallLog(db, agent, { date: day, q: b.phone }, { timeZone: TZ })).rows).toHaveLength(1);
    await call(b.id, { outcome: "interested", direction: "inbound" }, at("16:00"));
    const inbound = (await listCallLog(db, agent, { date: day, q: s, direction: "inbound" }, { timeZone: TZ })).rows;
    expect(inbound.map((r) => [r.contactId, r.direction])).toEqual([[b.id, "inbound"]]);
    await expect(listCallLog(db, storekeeper, { date: day }, { timeZone: TZ })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("the manager dashboard counts inquiries by arrival day, their bookings, losses, first-call time and appointments", async () => {
    const day = "2027-04-14"; // a Wednesday
    const at = (time: string) => zonedToUtc(day, time, TZ);
    const view = () => managerDashboard(db, admin, { from: day, to: day }, { now: at("20:00"), timeZone: TZ });
    const before = await view();
    const a = await newCaller(undefined, randomMobile(), at("12:00"));
    const b = await newCaller(undefined, randomMobile(), at("12:00"));
    await newCaller(undefined, randomMobile(), at("12:00"));
    const appointmentId = randomUUID();
    await call(a.id, { outcome: "booked", inquiryId: a.inquiryId, booking: { appointmentId, clinicyRef: `R-${randomUUID().slice(0, 6)}`, date: day, time: "14:30", doctorName: "د. سارة", branchId: opt("branch", "الرياض") } }, at("12:05"));
    const lostReason = opt("lost_reason", "الطبيب غير متوفر");
    await call(b.id, { outcome: "not_interested", inquiryId: b.inquiryId, reasonId: lostReason }, at("12:20"));
    await setAppointmentStatus(db, reception, { id: appointmentId, expectedVersion: 1, status: "attended" }, at("15:00"));
    const after = await view();
    expect(after.inquiries.total - before.inquiries.total).toBe(3);
    expect(after.inquiries.booked - before.inquiries.booked).toBe(1);
    expect(after.inquiries.lost - before.inquiries.lost).toBe(1);
    expect(after.inquiries.response.attempted - before.inquiries.response.attempted).toBe(2);
    expect(after.inquiries.response.withinAlert - before.inquiries.response.withinAlert).toBe(1);
    expect(after.inquiries.response.notAttempted - before.inquiries.response.notAttempted).toBe(1);
    const reason = (x: typeof after) => x.inquiries.lostReasons.find((l) => l.option.id === lostReason)?.count ?? 0;
    expect(reason(after) - reason(before)).toBe(1);
    const snap = (x: typeof after) => x.bySource.find((s) => s.id === opt("source", "سناب شات"))?.inquiries ?? 0;
    expect(snap(after) - snap(before)).toBe(3);
    expect(after.appointments.byStatus.attended - before.appointments.byStatus.attended).toBe(1);
    const sara = (x: typeof after) => x.appointments.byDoctor.find((r) => r.name === "د. سارة")?.attended ?? 0;
    expect(sara(after) - sara(before)).toBe(1);
    expect(after.calls.heat[3]![12]! - before.calls.heat[3]![12]!).toBe(2);
    expect(after.daily).toHaveLength(1);
    await expect(managerDashboard(db, agent, { from: day, to: day }, { timeZone: TZ })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("the agent report counts calls, bookings and follow-ups per agent; an agent sees only their own row", async () => {
    const day = "2027-03-10";
    const at = (time: string) => zonedToUtc(day, time, TZ);
    const a = await newCaller(undefined, randomMobile(), at("12:00"));
    const b = await newCaller(undefined, randomMobile(), at("12:00"));
    const before = await agentReport(db, admin, { from: day, to: day }, { now: at("20:00"), timeZone: TZ });
    const row = (r: Awaited<ReturnType<typeof agentReport>>, id: string) => r.rows.find((x) => x.agentId === id)!;
    const lateTask = randomUUID();
    const onTimeTask = randomUUID();
    const openTask = randomUUID();
    await createTask(db, agent, { id: lateTask, contactId: a.id, reason: "Call back", date: day, time: "12:30" }, clock(at("12:00")));
    await createTask(db, agent, { id: onTimeTask, contactId: b.id, reason: "Call back", date: day, time: "15:00" }, clock(at("12:00")));
    await createTask(db, agent, { id: openTask, contactId: b.id, reason: "Send prices", date: day, time: "16:00" }, clock(at("12:00")));
    await call(a.id, { outcome: "no_answer", taskId: lateTask }, at("13:00"));
    await call(b.id, { outcome: "booked", direction: "inbound", taskId: onTimeTask, booking: { appointmentId: randomUUID(), clinicyRef: `R-${randomUUID().slice(0, 6)}`, date: "2027-03-12", time: "14:00", doctorName: null, branchId: opt("branch", "الرياض") } }, at("14:00"));
    await call(a.id, { outcome: "busy" }, at("15:00"), agent2);
    const after = await agentReport(db, admin, { from: day, to: day }, { now: at("20:00"), timeZone: TZ });
    expect(after.team).toBe(true);
    const mine = row(after, agent.userId);
    const was = row(before, agent.userId);
    expect(mine.calls - was.calls).toBe(2);
    expect(mine.inbound - was.inbound).toBe(1);
    expect(mine.reached - was.reached).toBe(1);
    expect(mine.booked - was.booked).toBe(1);
    expect(mine.followUpsDone - was.followUpsDone).toBe(2);
    expect(mine.followUpsOnTime - was.followUpsOnTime).toBe(1);
    expect(mine.overdueNow - was.overdueNow).toBe(1);
    expect(row(after, agent2.userId).calls - row(before, agent2.userId).calls).toBe(1);
    expect(after.total.calls).toBe(after.rows.reduce((s, r) => s + r.calls, 0));
    const own = await agentReport(db, agent, { from: day, to: day }, { now: at("20:00"), timeZone: TZ });
    expect(own.team).toBe(false);
    expect(own.rows.map((r) => r.agentId)).toEqual([agent.userId]);
    await expect(agentReport(db, agent, { from: day, to: "2027-09-01" }, { timeZone: TZ })).rejects.toBeInstanceOf(CrmError);
    await expect(agentReport(db, doctor, { from: day, to: day }, { timeZone: TZ })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("the card's history shows owner changes and transfers beside the calls", async () => {
    const a = await newCaller();
    let card = (await getContactCard(db, agent, a.id))!;
    await setContactOwner(db, agent, { contactId: a.id, expectedVersion: card.version, ownerUserId: null });
    card = (await getContactCard(db, agent, a.id))!;
    await requestBranchTransfer(db, agent, { inquiryId: a.inquiryId, expectedVersion: card.current!.version, toBranchId: opt("branch", "الدمام") });
    await call(a.id, { outcome: "no_answer" });
    card = (await getContactCard(db, agent, a.id))!;
    const actions = card.events.map((e) => e.action);
    expect(actions).toEqual(expect.arrayContaining(["crm.contact_create", "crm.contact_owner", "crm.inquiry_transfer_request"]));
    expect(actions).not.toContain("crm.call_log");
    expect(card.events.find((e) => e.action === "crm.inquiry_transfer_request")!.values.branch).toBe("الدمام");
    expect(card.calls).toHaveLength(1);
    expect(card.noAnswerStreak).toBe(1);
  });

  it("has every screen text in Arabic and English, and a ready WhatsApp message per language", () => {
    expect(Object.keys(CRM_DICTS.en).sort()).toEqual(Object.keys(CRM_DICTS.ar).sort());
    for (const k of Object.keys(CRM_DICTS.ar) as (keyof typeof CRM_DICTS.ar)[]) expect(CRM_DICTS.en[k]).toBeTruthy();
    const ar = fillCrm(WHATSAPP_TEMPLATES.ar, { name: "نورة", agent: "سارة", interest: "دوالي الساقين" });
    expect(ar).toContain("نورة");
    expect(ar).not.toMatch(/\{\w+\}/);
    expect(fillCrm(WHATSAPP_TEMPLATES.en, { name: "Aisha", agent: "Sara", interest: "Leg varicose veins" })).toContain("Aisha");
  });
});
