import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import { fillCrm } from "@/modules/crm/i18n";
import { addDays, agentReport, CrmError, localParts, REPORT_MAX_DAYS, type AgentReport } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { crmLang } from "../_ui/lang";

const iso = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

/** C1 (ADR-046, first release step 1): calls, bookings and follow-ups per agent for a period. */
export default async function CrmReportsPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const actor = await requireActor();
  if (!actor.permissions.has(PERMISSIONS.CRM_WRITE)) notFound();
  const { lang, d } = await crmLang();
  const timeZone = getEnv().APP_TIME_ZONE;
  const today = localParts(new Date(), timeZone).date;
  const sp = await searchParams;
  const from = iso(sp.from) ?? today;
  const to = iso(sp.to) ?? from;
  const presets = [
    { label: d.repToday, from: today, to: today },
    { label: d.repYesterday, from: addDays(today, -1), to: addDays(today, -1) },
    { label: d.repLast7, from: addDays(today, -6), to: today },
    { label: d.repThisMonth, from: `${today.slice(0, 8)}01`, to: today },
  ];
  let report: AgentReport | null = null;
  let error: string | null = null;
  try {
    report = await agentReport(getDb(), actor, { from, to }, { timeZone });
  } catch (e) {
    if (!(e instanceof CrmError)) throw e;
    error = e.key === "badPeriod" ? fillCrm(d.repBadPeriod, { n: REPORT_MAX_DAYS }) : e.message;
  }
  const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);
  const fmt = (date: string) =>
    new Intl.DateTimeFormat(lang === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
  const t = report?.total;

  return (
    <>
      <section className="crm-card">
        <h2 style={{ margin: 0 }}>{d.repTitle}</h2>
        <p className="crm-muted" style={{ margin: "4px 0 12px" }}>
          {report && !report.team ? d.repHintMine : d.repHint}
        </p>
        <div className="crm-row" style={{ marginBottom: 10 }}>
          {presets.map((p) => {
            const active = p.from === from && p.to === to;
            return (
              <Link key={p.label} className={`crm-btn small${active ? "" : " plain"}`} aria-current={active ? "page" : undefined} href={`/crm/agent-report?from=${p.from}&to=${p.to}`}>
                {p.label}
              </Link>
            );
          })}
        </div>
        <form action="/crm/agent-report" method="get" className="crm-row">
          <label className="crm-field" style={{ maxWidth: 170 }}>
            <span>{d.repFrom}</span>
            <input type="date" name="from" defaultValue={from} />
          </label>
          <label className="crm-field" style={{ maxWidth: 170 }}>
            <span>{d.repTo}</span>
            <input type="date" name="to" defaultValue={to} />
          </label>
          <button type="submit" className="small">
            {d.repShow}
          </button>
        </form>
      </section>

      {error ? <p className="crm-msg bad">{error}</p> : null}

      {report && t ? (
        <>
          <h3 style={{ margin: "4px 0" }}>{from === to ? fmt(from) : `${fmt(from)} – ${fmt(to)}`}</h3>
          <section className="crm-kpis" aria-label={d.repTitle}>
            {[
              { label: d.repCalls, value: String(t.calls), sub: fillCrm(d.repInOut, { i: t.inbound, o: t.outbound }) },
              { label: d.repBooked, value: String(t.booked), sub: fillCrm(d.repRateOf, { p: pct(t.bookingRate), n: t.reached }) },
              { label: d.repFollowUpsDone, value: String(t.followUpsDone), sub: fillCrm(d.repOnTimeOf, { n: t.followUpsOnTime }) },
              { label: d.repOverdueNow, value: String(t.overdueNow), sub: d.repOverdueHint },
            ].map((k) => (
              <div key={k.label} className="crm-kpi">
                <span className="crm-muted">{k.label}</span>
                <strong>{k.value}</strong>
                <span className="crm-muted crm-small">{k.sub}</span>
              </div>
            ))}
          </section>

          <section className="crm-card">
            {t.calls === 0 && t.followUpsDone === 0 && t.overdueNow === 0 ? <p className="crm-muted">{d.repEmpty}</p> : null}
            <div style={{ overflowX: "auto" }}>
              <table className="crm-table">
                <thead>
                  <tr>
                    <th>{d.callsAgent}</th>
                    <th>{d.repCalls}</th>
                    <th>{d.dir_inbound}</th>
                    <th>{d.dir_outbound}</th>
                    <th>{d.repReached}</th>
                    <th>{d.repBooked}</th>
                    <th>{d.repRate}</th>
                    <th>{d.repFollowUpsDone}</th>
                    <th>{d.repOnTime}</th>
                    <th>{d.repOverdueNow}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((r) => (
                    <tr key={r.agentId}>
                      <td style={{ fontWeight: 600 }}>
                        <bdi>{r.agent}</bdi>
                      </td>
                      <td>
                        {from === to && r.calls > 0 ? (
                          <Link href={`/crm/calls?day=${from}&agent=${r.agentId}`} title={d.repSeeCalls}>
                            {r.calls}
                          </Link>
                        ) : (
                          r.calls
                        )}
                      </td>
                      <td>{r.inbound}</td>
                      <td>{r.outbound}</td>
                      <td>{r.reached}</td>
                      <td>{r.booked}</td>
                      <td>{pct(r.bookingRate)}</td>
                      <td>{r.followUpsDone}</td>
                      <td>{r.followUpsOnTime}</td>
                      <td>{r.overdueNow > 0 ? <span className="crm-badge t-pink">{r.overdueNow}</span> : 0}</td>
                    </tr>
                  ))}
                  {report.team && report.rows.length > 1 ? (
                    <tr>
                      <td style={{ fontWeight: 700 }}>{d.repTotal}</td>
                      <td style={{ fontWeight: 700 }}>{t.calls}</td>
                      <td>{t.inbound}</td>
                      <td>{t.outbound}</td>
                      <td>{t.reached}</td>
                      <td style={{ fontWeight: 700 }}>{t.booked}</td>
                      <td>{pct(t.bookingRate)}</td>
                      <td>{t.followUpsDone}</td>
                      <td>{t.followUpsOnTime}</td>
                      <td>{t.overdueNow}</td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
            <p className="crm-muted crm-small" style={{ marginBottom: 0 }}>
              {d.repNotes}
            </p>
          </section>
        </>
      ) : null}
    </>
  );
}
