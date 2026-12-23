import Link from "next/link";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import { fillCrm, type CrmDict, type CrmDictKey } from "@/modules/crm/i18n";
import { localParts, todayOverview, type QueueItem } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { avatar, crmLang } from "./_ui/lang";
import { ClaimButton, DismissMissedButton, TransferButton } from "./_ui/quick-actions";
import { WithCard, withOpen } from "./_ui/with-card";

const KIND_TONE: Record<QueueItem["kind"], string> = {
  team: "t-pink",
  awaiting: "t-peach",
  missed: "t-peach",
  new: "t-blue",
  overdue: "t-pink",
  due: "t-green",
  confirm: "t-lav",
  transfer: "t-peach",
};

function why(q: QueueItem, d: CrmDict): string {
  const parts: string[] = [];
  switch (q.kind) {
    case "team":
      parts.push(q.reason ?? "", q.team ? d[`team_${q.team}` as CrmDictKey] : "");
      break;
    case "awaiting":
      parts.push(fillCrm(d.apptPassed, { t: q.time ?? "" }), q.doctor ? fillCrm(d.withDoctor, { d: q.doctor }) : "", q.branch ?? "");
      break;
    case "missed":
      parts.push(fillCrm(d.missedAt, { t: q.time ?? "" }));
      break;
    case "new":
      parts.push(q.interest ?? "", q.branch ?? "", q.channel ?? "", q.source ?? "");
      if (q.afterHours) parts.push(d.afterHours);
      if (q.language === "en") parts.push(d.english);
      parts.push(fillCrm(d.waited, { n: q.minutesWaiting ?? 0 }));
      break;
    case "overdue":
    case "due":
      parts.push(q.reason ?? "", q.time ?? "", q.owner ?? "");
      break;
    case "confirm":
      parts.push(fillCrm(d.apptTomorrow, { t: q.time ?? "" }), q.doctor ? fillCrm(d.withDoctor, { d: q.doctor }) : "", q.branch ?? "");
      break;
    case "transfer":
      parts.push(fillCrm(d.transferWaiting, { from: q.branch ?? "", to: q.transferTo ?? "" }));
      break;
  }
  return parts.filter(Boolean).join(" · ");
}

/** C1 (ADR-046): Today — one ordered list of what to do now. */
export default async function CrmTodayPage({ searchParams }: { searchParams: Promise<{ open?: string }> }) {
  const actor = await requireActor();
  const { lang, d } = await crmLang();
  const { open } = await searchParams;
  const timeZone = getEnv().APP_TIME_ZONE;
  const today = await todayOverview(getDb(), actor, { timeZone });
  const morning = localParts(new Date(), timeZone).time < "12:00";
  const canWrite = actor.permissions.has(PERMISSIONS.CRM_WRITE);
  const k = today.kpis;
  const kpis = [
    { n: k.newInquiries, label: d.kpiNew, href: "/crm", tone: "t-blue" },
    { n: k.followUps, label: d.kpiFollowUps, href: "/crm/tasks", tone: "t-green" },
    { n: k.toConfirm, label: d.kpiConfirm, href: "/crm/appointments?day=tomorrow", tone: "t-lav" },
    { n: k.noShowsOrAwaiting, label: d.kpiNoShow, href: "/crm/appointments", tone: "t-pink" },
  ];
  const list = (
    <>
      <section className="crm-hero">
        <h2>{fillCrm(morning ? d.greetingMorning : d.greetingEvening, { name: actor.displayName })}</h2>
        <p>{fillCrm(d.greetingCount, { n: today.queue.length })}</p>
        {canWrite ? (
          <div>
            <Link className="crm-btn" href="/crm/contacts?new=1">
              {d.incomingCall}
            </Link>
          </div>
        ) : null}
      </section>
      <section className="crm-kpis" aria-label={d.navToday}>
        {kpis.map((x) => (
          <Link key={x.label} href={x.href} className="crm-kpi">
            <span className={`crm-dot ${x.tone}`} aria-hidden="true" />
            <strong>{x.n}</strong>
            <span className="crm-muted crm-small">{x.label}</span>
          </Link>
        ))}
      </section>
      <section className="crm-card">
        <h2>{d.workNow}</h2>
        <p className="crm-muted">{d.workNowHint}</p>
        <div className="crm-list">
          {today.queue.length === 0 ? <p>{d.allDone}</p> : null}
          {today.queue.map((q) => {
            const av = avatar(q.name);
            const late = q.kind === "new" && q.late;
            return (
              <div key={q.key} className={`crm-item${open && q.contactId === open ? " selected" : ""}`}>
                <span className={`crm-av ${av.cls}`} aria-hidden="true">
                  {av.initial}
                </span>
                <div className="crm-grow">
                  <div style={{ fontWeight: 600 }}>
                    <bdi>{q.name}</bdi>
                    <span className={`crm-badge ${late ? "t-pink" : KIND_TONE[q.kind]}`}>{d[`kind_${q.kind}` as CrmDictKey]}</span>
                    {q.kind === "new" && q.website ? <span className="crm-badge t-blue">{d.kind_website}</span> : null}
                    {q.kind === "new" && q.unowned ? <span className="crm-badge t-peach">{d.unowned}</span> : null}
                  </div>
                  <div className="crm-muted">{why(q, d)}</div>
                </div>
                {canWrite && q.kind === "new" && q.unowned && q.contactId && q.contactVersion ? (
                  <ClaimButton contactId={q.contactId} version={q.contactVersion} userId={actor.userId} label={d.claim} />
                ) : null}
                {canWrite && q.kind === "transfer" && q.inquiryId && q.inquiryVersion ? (
                  <TransferButton inquiryId={q.inquiryId} version={q.inquiryVersion} accept label={d.accept} />
                ) : null}
                {q.kind === "missed" ? (
                  <>
                    <Link className="crm-btn small" href={`/crm/contacts?q=${encodeURIComponent(q.phone)}`}>
                      {d.callBack}
                    </Link>
                    {canWrite && q.missedId ? <DismissMissedButton id={q.missedId} label={d.dismiss} /> : null}
                  </>
                ) : q.contactId ? (
                  <Link className="crm-btn small" href={withOpen("/crm", {}, q.contactId)}>
                    {d.open}
                  </Link>
                ) : null}
              </div>
            );
          })}
        </div>
      </section>
    </>
  );
  return (
    <WithCard actor={actor} openId={open} closeHref="/crm" lang={lang} d={d}>
      {list}
    </WithCard>
  );
}
