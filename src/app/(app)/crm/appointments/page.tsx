import Link from "next/link";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import type { CrmDictKey } from "@/modules/crm/i18n";
import { addDays, listAppointmentsForDay, listAwaitingDecision, localParts, type AppointmentRow } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { crmLang } from "../_ui/lang";
import { AppointmentButton, ReconcileButton } from "../_ui/quick-actions";
import { WithCard, withOpen } from "../_ui/with-card";

const STATUS_TONE: Record<string, string> = { booked: "t-lav", confirmed: "t-blue", attended: "t-green", no_show: "t-pink", cancelled: "t-peach", rescheduled: "t-peach" };

/** C1 (ADR-046): one day of Clinicy appointments to follow — confirm, attendance, match with Clinicy. */
export default async function CrmAppointmentsPage({ searchParams }: { searchParams: Promise<{ day?: string; open?: string }> }) {
  const actor = await requireActor();
  const { lang, d } = await crmLang();
  const timeZone = getEnv().APP_TIME_ZONE;
  const today = localParts(new Date(), timeZone).date;
  const sp = await searchParams;
  const day = sp.day === "tomorrow" ? addDays(today, 1) : sp.day && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : today;
  const db = getDb();
  const [rows, awaiting] = await Promise.all([listAppointmentsForDay(db, actor, { date: day }, { timeZone }), listAwaitingDecision(db, actor, { timeZone })]);
  const canWrite = actor.permissions.has(PERMISSIONS.CRM_WRITE);
  const earlier = awaiting.filter((a) => a.date !== day);
  const dayLabel = new Intl.DateTimeFormat(lang === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

  const table = (list: AppointmentRow[]) => (
    <table className="crm-table">
      <thead>
        <tr>
          <th>{d.time}</th>
          <th>{d.patient}</th>
          <th>{d.doctor}</th>
          <th>{d.status}</th>
          <th>{d.clinicy}</th>
          {canWrite ? <th>{d.actions}</th> : null}
        </tr>
      </thead>
      <tbody>
        {list.map((a) => (
          <tr key={a.id}>
            <td>
              <strong>{a.time}</strong>
              {a.date !== day ? <div className="crm-muted crm-small">{a.date}</div> : null}
            </td>
            <td>
              <Link href={withOpen("/crm/appointments", { day }, a.contactId)}>
                <bdi>{a.fullName}</bdi>
              </Link>
              <div className="crm-muted crm-small crm-ltr">{a.phone}</div>
            </td>
            <td>
              {a.doctorName ?? "—"}
              <div className="crm-muted crm-small">{a.branch}</div>
            </td>
            <td>
              <span className={`crm-badge ${a.awaitingDecision ? "t-peach" : STATUS_TONE[a.status]}`} style={{ marginInlineStart: 0 }}>
                {a.awaitingDecision ? d.awaiting : d[`appt_${a.status}` as CrmDictKey]}
              </span>
            </td>
            <td>
              <div className="crm-small">
                <bdi>{a.externalRef ?? "—"}</bdi>
              </div>
              <span className={`crm-badge ${a.reconciliation === "matched" ? "t-green" : a.reconciliation === "mismatch" ? "t-pink" : "t-lav"}`} style={{ marginInlineStart: 0 }}>
                {d[`rec_${a.reconciliation}` as CrmDictKey]}
              </span>
            </td>
            {canWrite ? (
              <td>
                <div className="crm-row">
                  {a.status === "booked" ? <AppointmentButton id={a.id} version={a.version} status="confirmed" label={d.confirm} className="soft small" /> : null}
                  {a.status === "booked" || a.status === "confirmed" ? (
                    <>
                      <AppointmentButton id={a.id} version={a.version} status="attended" label={d.attended} />
                      <AppointmentButton id={a.id} version={a.version} status="no_show" label={d.noShow} />
                    </>
                  ) : null}
                  {a.status === "no_show" ? <AppointmentButton id={a.id} version={a.version} status="attended" label={d.attended} /> : null}
                  {a.reconciliation === "unchecked" && a.status !== "rescheduled" ? <ReconcileButton id={a.id} version={a.version} value="matched" label={d.matched} /> : null}
                </div>
              </td>
            ) : null}
          </tr>
        ))}
      </tbody>
    </table>
  );

  const body = (
    <>
      <section className="crm-card">
        <div className="crm-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
          <div>
            <h2>{d.apptTitle}</h2>
            <p className="crm-muted" style={{ margin: 0 }}>
              {d.apptHint}
            </p>
          </div>
          <div className="crm-row" style={{ alignItems: "center" }}>
            <Link className="crm-btn plain small" href={`/crm/appointments?day=${addDays(day, -1)}`} aria-label={d.prevDay}>
              {lang === "ar" ? "→" : "←"}
            </Link>
            <form action="/crm/appointments" method="get" className="crm-row" style={{ alignItems: "center" }}>
              <input type="date" name="day" defaultValue={day} aria-label={d.day} />
              <button type="submit" className="small">
                {d.search}
              </button>
            </form>
            <Link className="crm-btn plain small" href={`/crm/appointments?day=${addDays(day, 1)}`} aria-label={d.nextDay}>
              {lang === "ar" ? "←" : "→"}
            </Link>
          </div>
        </div>
        <h3 style={{ marginTop: 14 }}>{dayLabel}</h3>
        {rows.length === 0 ? <p className="crm-muted">{d.noAppointments}</p> : table(rows)}
      </section>
      {earlier.length > 0 ? (
        <section className="crm-card">
          <h3>{d.awaiting}</h3>
          {table(earlier)}
        </section>
      ) : null}
    </>
  );
  return (
    <WithCard actor={actor} openId={sp.open} closeHref={withOpen("/crm/appointments", { day }, null)} lang={lang} d={d}>
      {body}
    </WithCard>
  );
}
