import Link from "next/link";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import type { ActorContext } from "@/modules/permissions/types";
import { INQUIRY_STAGES } from "@/modules/crm/constants";
import { fillCrm, WHATSAPP_TEMPLATES, type CrmDict, type CrmDictKey, type CrmLang } from "@/modules/crm/i18n";
import {
  addDays,
  getContactCard,
  listCrmAgents,
  listCrmOptions,
  listRecentDoctors,
  localParts,
  searchCrm,
  type CallView,
  type CardEventView,
  type CrmOptionView,
  type InquiryView,
} from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { avatar, dateTimeOf, optLabel } from "../../_ui/lang";
import { AppointmentButton, MarketingButton, OwnerButton, ReconcileButton, TaskDoneButton, TransferButton } from "../../_ui/quick-actions";
import { CallPanel, type Preset } from "./call-panel";
import { AssignOwnerForm, EditContactForm, LinkPatientForm, NewInquiryForm, RescheduleForm, TaskForm, TransferForm, UnlinkPatientButton } from "./card-forms";

function inquiryStatus(q: InquiryView, d: CrmDict): string {
  return d[(q.status === "answered" || q.status === "lost" ? `status_${q.status}` : `stage_${q.status}`) as CrmDictKey];
}

function eventLine(e: CardEventView, d: CrmDict): string {
  const key = `ev_${e.action.replace(/\./g, "_")}` as CrmDictKey;
  const values = { ...e.values };
  if (e.action === "crm.appointment_status" && values.status) values.status = d[`appt_${values.status}` as CrmDictKey] ?? values.status;
  if (e.action === "crm.appointment_reconcile" && values.status) values.status = d[`rec_${values.status}` as CrmDictKey] ?? values.status;
  if (e.action === "crm.contact_owner" && !values.owner) values.owner = d.noOwner;
  return key in d ? fillCrm(d[key], values) : e.action;
}

function callLine(c: CallView, d: CrmDict): string {
  const parts = [d[`out_${c.outcome}` as CrmDictKey]];
  for (const k of ["need", "bestTime", "retryOn"]) {
    const v = c.details[k];
    if (typeof v === "string" && v) parts.push(v);
  }
  if (typeof c.details.team === "string") parts.push(d[`team_${c.details.team}` as CrmDictKey]);
  parts.push(...c.detailLabels);
  if (c.note) parts.push(c.note);
  return parts.join(" · ");
}

/**
 * C1 (ADR-046): one person's card — who they are, what they asked for, the call outcome,
 * appointments and follow-ups. Shown on its own page, or beside a list (compact) with a
 * close link, as in the prototype. Returns null when the person does not exist.
 */
export async function ContactCardView({
  actor,
  id,
  lang,
  d,
  closeHref,
  incoming = false,
}: {
  actor: ActorContext;
  id: string;
  lang: CrmLang;
  d: CrmDict;
  /** Beside a list: where the close link goes. */
  closeHref?: string;
  /** Opened from the incoming-call button: the call form starts on "inbound". */
  incoming?: boolean;
}) {
  const db = getDb();
  const timeZone = getEnv().APP_TIME_ZONE;
  const now = new Date();
  const card = await getContactCard(db, actor, id, now);
  if (!card) return null;
  const canWrite = actor.permissions.has(PERMISSIONS.CRM_WRITE);
  const canManage = actor.permissions.has(PERMISSIONS.CRM_MANAGE);
  const seePatients = actor.permissions.has(PERMISSIONS.PATIENT_READ);
  const [options, agents, sameNumber, recentDoctors] = await Promise.all([
    listCrmOptions(db, actor),
    canManage ? listCrmAgents(db, actor) : Promise.resolve([]),
    canWrite && seePatients && !card.patient ? searchCrm(db, actor, card.phone) : Promise.resolve(null),
    canWrite ? listRecentDoctors(db, actor, now) : Promise.resolve([]),
  ]);
  const list = (code: CrmOptionView["listCode"]) => options.filter((o) => o.listCode === code).map((o) => ({ id: o.id, label: optLabel(o, lang) }));
  // The booking keeps the doctor's name as text (Clinicy is the booking system in C1), so the
  // listed doctor's Arabic label is the stored value whatever the screen language.
  const doctorList = options.filter((o) => o.listCode === "doctor").map((o) => ({ id: o.label, label: optLabel(o, lang) }));
  const doctors = recentDoctors.filter((n) => !doctorList.some((o) => o.id === n));
  const doctorNames = [...doctorList.map((o) => o.id), ...doctors];
  const local = localParts(now, timeZone);
  const tomorrow = addDays(local.date, 1);
  const inOneHour = localParts(new Date(now.getTime() + 3600000), timeZone);
  const inTwoHours = localParts(new Date(now.getTime() + 2 * 3600000), timeZone);
  // "This evening" = 18:00 today, or tomorrow 18:00 once it is past.
  const tonight = local.time < "18:00" ? { date: local.date, time: "18:00" } : { date: tomorrow, time: "18:00" };
  const presets: Preset[] = [
    { key: "in1h", label: d.in1h, date: inOneHour.date, time: inOneHour.time },
    { key: "in2h", label: d.in2h, date: inTwoHours.date, time: inTwoHours.time },
    { key: "tonight", label: d.tonight, date: tonight.date, time: tonight.time },
    { key: "tomorrowNoon", label: d.tomorrowNoon, date: tomorrow, time: "12:00" },
    { key: "tomorrowEve", label: d.tomorrowEve, date: tomorrow, time: "18:00" },
    { key: "in3days", label: d.in3days, date: addDays(local.date, 3), time: "12:00" },
    { key: "inWeek", label: d.inWeek, date: addDays(local.date, 7), time: "12:00" },
  ];
  const q = card.current;
  const stageIndex = q ? INQUIRY_STAGES.indexOf(q.status) : -1;
  const av = avatar(card.fullName);
  const nextTask = card.tasks.find((t) => !t.team) ?? null;
  const waDigits = card.phoneKey;
  // The ready WhatsApp message, in the person's language.
  const interestFor = q ? (card.language === "en" ? q.interestEn ?? q.interest : q.interest) : "";
  const waText = fillCrm(WHATSAPP_TEMPLATES[card.language], { name: card.fullName, agent: actor.displayName, interest: interestFor });
  const timeline = [
    ...card.calls.map((c) => ({ key: `c-${c.id}`, at: c.at, by: c.by, text: callLine(c, d) })),
    ...card.events.map((e) => ({ key: `e-${e.id}`, at: e.at, by: e.by, text: eventLine(e, d) })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  return (
    <div className="crm-two">
      <div className="crm-wide">
        <section className="crm-card">
          <div className="crm-row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
            <span className={`crm-av ${av.cls}`} style={{ width: 56, height: 56, fontSize: 22 }} aria-hidden="true">
              {av.initial}
            </span>
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
              <h2 style={{ margin: 0 }}>
                <bdi>{card.fullName}</bdi>
              </h2>
              <div className="crm-ltr" style={{ fontSize: 17 }}>
                {card.phone}
              </div>
              {q ? (
                <div className="crm-muted">
                  {q.interest}
                  {q.clinic ? ` · ${q.clinic}` : ""} · {q.branch} · {fillCrm(d.arrivedVia, { channel: q.channel, source: q.source })}
                  {q.campaign ? ` · ${q.campaign}` : ""}
                </div>
              ) : null}
              <div className="crm-muted">
                {card.patient ? fillCrm(d.linkedFile, { n: card.patient.fileNo ?? card.patient.fullName ?? "" }) : d.notLinked} · {d.language}: {card.language === "en" ? d.lang_en : d.lang_ar}
              </div>
              <div className="crm-chips" style={{ marginTop: 6 }}>
                <span className="crm-badge t-lav" style={{ marginInlineStart: 0 }}>
                  {d.owner}: {card.owner ?? d.noOwner}
                </span>
                {card.noMarketing ? <span className="crm-badge t-pink">{d.noMarketing}</span> : null}
                {q?.afterHours ? <span className="crm-badge t-blue">{d.afterHours}</span> : null}
                {q?.transferTo ? <span className="crm-badge t-peach">{fillCrm(d.transferPending, { b: q.transferTo })}</span> : null}
              </div>
            </div>
            {closeHref ? (
              <div className="crm-row" style={{ flexWrap: "nowrap" }}>
                <Link className="crm-btn plain small" href={`/crm/contacts/${card.id}${incoming ? "?in=1" : ""}`}>
                  {d.fullPage}
                </Link>
                <Link className="crm-btn plain small" href={closeHref} aria-label={d.closeCard}>
                  ×
                </Link>
              </div>
            ) : null}
          </div>
          {card.samePhone.length > 0 ? (
            <p className="crm-msg bad" style={{ marginBottom: 0 }}>
              {d.samePhone}{" "}
              {card.samePhone.map((s, i) => (
                <span key={s.id}>
                  {i > 0 ? "، " : ""}
                  <Link href={`/crm/contacts/${s.id}`}>
                    <bdi>{s.fullName}</bdi>
                  </Link>
                </span>
              ))}
            </p>
          ) : null}
          {q && stageIndex >= 0 ? (
            <div className="crm-stepper" aria-label={d.status} style={{ marginTop: 12 }}>
              {INQUIRY_STAGES.map((s, i) => (
                <span key={s} className={i < stageIndex ? "done" : i === stageIndex ? "now" : undefined}>
                  {d[`stage_${s}` as CrmDictKey]}
                </span>
              ))}
            </div>
          ) : q ? (
            <p className="crm-msg bad">{inquiryStatus(q, d)}</p>
          ) : null}
          <div className="crm-row" style={{ marginTop: 12 }}>
            <a className="crm-btn" href={`tel:+${waDigits}`}>
              {d.callNow}
            </a>
            <a className="crm-btn soft" href={`https://wa.me/${waDigits}?text=${encodeURIComponent(waText)}`} target="_blank" rel="noreferrer">
              {d.whatsapp}
            </a>
          </div>
          {card.suggestWhatsApp ? <p className="crm-msg ok">{fillCrm(d.suggestWhatsApp, { n: card.noAnswerStreak })}</p> : null}
        </section>

        {canWrite ? (
          <section className="crm-card">
            <CallPanel
              d={d}
              contactId={card.id}
              inquiryId={q?.open ? q.id : null}
              taskId={nextTask?.id ?? null}
              branchId={q?.branchId ?? list("branch")[0]?.id ?? ""}
              branches={list("branch")}
              topics={list("answered_topic")}
              lostReasons={list("lost_reason")}
              wrongReasons={list("wrong_number_reason")}
              referralKinds={list("referral_kind")}
              presets={presets}
              today={local.date}
              dayAfter={addDays(local.date, 2)}
              doctors={doctors}
              doctorList={doctorList}
              defaultDirection={incoming ? "inbound" : "outbound"}
              noAnswerStreak={card.noAnswerStreak}
              tomorrow={tomorrow}
              retryDate={addDays(local.date, 90)}
            />
          </section>
        ) : null}

        <section className="crm-card">
          <h3>{d.history}</h3>
          {timeline.length === 0 ? <p className="crm-muted">{d.noHistory}</p> : null}
          <ul className="crm-timeline">
            {timeline.map((t) => (
              <li key={t.key}>
                <div>{t.text}</div>
                <div className="crm-muted crm-small">
                  {dateTimeOf(t.at, timeZone, lang)}
                  {t.by ? ` · ${fillCrm(d.by, { n: t.by })}` : ""}
                </div>
              </li>
            ))}
          </ul>
          <p className="crm-muted crm-small">{d.privacy}</p>
        </section>
      </div>

      <div className="crm-narrow">
        <section className="crm-card">
          <h3>{d.inquiries}</h3>
          <div className="crm-list">
            {card.inquiries.map((x) => (
              <div key={x.id} className="crm-item" style={{ padding: "8px 12px" }}>
                <div className="crm-grow">
                  <div style={{ fontWeight: 600 }}>{x.interest}</div>
                  <div className="crm-muted crm-small">
                    {x.branch} · {x.source} · {dateTimeOf(x.createdAt, timeZone, lang)}
                    {x.lostReason ? ` · ${x.lostReason}` : ""}
                    {x.retryOn ? ` · ${x.retryOn}` : ""}
                  </div>
                </div>
                <span className={`crm-badge ${x.open ? "t-blue" : x.status === "attended" ? "t-green" : "t-peach"}`}>{inquiryStatus(x, d)}</span>
              </div>
            ))}
          </div>
          {canWrite ? (
            <div style={{ marginTop: 10, display: "flex", flexDirection: "column", gap: 10 }}>
              <NewInquiryForm d={d} contactId={card.id} interests={list("interest")} sources={list("source")} channels={list("channel")} branches={list("branch")} branchId={q?.branchId ?? ""} />
              {q?.open && q.transferToId ? (
                <div className="crm-panel">
                  <span className="crm-small">{fillCrm(d.transferPending, { b: q.transferTo ?? "" })}</span>
                  <div className="crm-row">
                    <TransferButton inquiryId={q.id} version={q.version} accept label={d.accept} />
                    <TransferButton inquiryId={q.id} version={q.version} accept={false} label={d.cancelTransfer} />
                  </div>
                </div>
              ) : q?.open ? (
                <TransferForm d={d} inquiryId={q.id} version={q.version} branches={list("branch").filter((b) => b.id !== q.branchId)} />
              ) : null}
            </div>
          ) : null}
        </section>

        <section className="crm-card">
          <h3>{d.appointments}</h3>
          {card.appointments.length === 0 ? <p className="crm-muted">{d.noAppointments}</p> : null}
          <div className="crm-list">
            {card.appointments.map((a) => (
              <div key={a.id} className="crm-item" style={{ padding: "8px 12px", alignItems: "flex-start" }}>
                <div className="crm-grow">
                  <div style={{ fontWeight: 600 }}>{dateTimeOf(a.startsAt, timeZone, lang)}</div>
                  <div className="crm-muted crm-small">
                    {a.branch}
                    {a.doctorName ? ` · ${a.doctorName}` : ""}
                    {a.externalRef ? (
                      <>
                        {" "}
                        · Clinicy <bdi>{a.externalRef}</bdi>
                      </>
                    ) : null}{" "}
                    · {d[`rec_${a.reconciliation}` as CrmDictKey]}
                  </div>
                  {canWrite && a.pending ? (
                    <div className="crm-row" style={{ marginTop: 6 }}>
                      {a.status === "booked" ? <AppointmentButton id={a.id} version={a.version} status="confirmed" label={d.confirm} className="soft small" /> : null}
                      <AppointmentButton id={a.id} version={a.version} status="attended" label={d.attended} />
                      <AppointmentButton id={a.id} version={a.version} status="no_show" label={d.noShow} />
                      <AppointmentButton id={a.id} version={a.version} status="cancelled" label={d.cancelAppt} />
                      <RescheduleForm d={d} appointmentId={a.id} version={a.version} branches={list("branch")} branchId={q?.branchId ?? list("branch")[0]?.id ?? ""} tomorrow={tomorrow} doctors={doctorNames} />
                    </div>
                  ) : null}
                  {canWrite && a.reconciliation === "unchecked" && a.status !== "rescheduled" ? (
                    <div className="crm-row" style={{ marginTop: 6 }}>
                      <ReconcileButton id={a.id} version={a.version} value="matched" label={d.matched} />
                      <ReconcileButton id={a.id} version={a.version} value="mismatch" label={d.mismatch} />
                    </div>
                  ) : null}
                </div>
                <span className={`crm-badge ${a.status === "attended" ? "t-green" : a.status === "no_show" ? "t-pink" : "t-lav"}`}>{d[`appt_${a.status}` as CrmDictKey]}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="crm-card">
          <h3>{d.tasks}</h3>
          {card.tasks.length === 0 ? <p className="crm-muted">{d.noTasks}</p> : null}
          <div className="crm-list">
            {card.tasks.map((t) => (
              <div key={t.id} className="crm-item" style={{ padding: "8px 12px" }}>
                <div className="crm-grow">
                  <div style={{ fontWeight: 600 }}>{t.reason}</div>
                  <div className="crm-muted crm-small">
                    {dateTimeOf(t.dueAt, timeZone, lang)} · {t.team ? d[`team_${t.team}` as CrmDictKey] : t.owner ?? d.noOwner}
                    {t.overdue ? <span className="crm-badge t-pink">{d.overdue}</span> : null}
                  </div>
                </div>
                {canWrite ? <TaskDoneButton id={t.id} version={t.version} label={d.markDone} /> : null}
              </div>
            ))}
          </div>
          {canWrite ? (
            <div style={{ marginTop: 10 }}>
              <TaskForm d={d} contactId={card.id} inquiryId={q?.open ? q.id : null} tomorrow={tomorrow} />
            </div>
          ) : null}
        </section>

        {canWrite ? (
          <section className="crm-card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div className="crm-row">
              {card.ownerUserId === actor.userId ? (
                <OwnerButton contactId={card.id} version={card.version} ownerUserId={null} label={d.release} />
              ) : (
                <OwnerButton className="soft small" contactId={card.id} version={card.version} ownerUserId={actor.userId} label={d.takeIt} />
              )}
              <MarketingButton contactId={card.id} version={card.version} noMarketing={!card.noMarketing} label={card.noMarketing ? d.allowMarketing : d.stopMarketing} />
            </div>
            {canManage ? <AssignOwnerForm d={d} contactId={card.id} version={card.version} ownerUserId={card.ownerUserId} agents={agents.map((a) => ({ id: a.id, label: a.displayName }))} /> : null}
            <EditContactForm d={d} contactId={card.id} version={card.version} fullName={card.fullName} language={card.language} />
            {card.patient ? (
              <UnlinkPatientButton d={d} contactId={card.id} version={card.version} />
            ) : sameNumber ? (
              <LinkPatientForm
                d={d}
                contactId={card.id}
                version={card.version}
                candidates={sameNumber.patients.filter((p) => !p.contactId).map((p) => ({ id: p.id, label: `${p.fullName}${p.fileNo ? ` · ${fillCrm(d.file, { n: p.fileNo })}` : ""}` }))}
              />
            ) : null}
          </section>
        ) : null}
      </div>
    </div>
  );
}
