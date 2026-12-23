import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import { fillCrm } from "@/modules/crm/i18n";
import {
  addDays,
  CrmError,
  localParts,
  managerDashboard,
  REPORT_MAX_DAYS,
  type AppointmentBreakdownRow,
  type BreakdownRow,
  type ManagerDashboard,
} from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { crmLang, optLabel } from "../_ui/lang";

const iso = (v: string | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const pct = (v: number | null) => (v === null ? "—" : `${Math.round(v * 100)}%`);

type Dict = Awaited<ReturnType<typeof crmLang>>["d"];
type Lang = Awaited<ReturnType<typeof crmLang>>["lang"];

/** C1 (ADR-046 follow-up): the manager's dashboard — inquiries, sources, appointments and the team for a period. */
export default async function CrmDashboardPage({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  const actor = await requireActor();
  if (!actor.permissions.has(PERMISSIONS.CRM_MANAGE)) notFound();
  const { lang, d } = await crmLang();
  const timeZone = getEnv().APP_TIME_ZONE;
  const today = localParts(new Date(), timeZone).date;
  const sp = await searchParams;
  const from = iso(sp.from) ?? addDays(today, -6);
  const to = iso(sp.to) ?? (iso(sp.from) ? from : today);
  const presets = [
    { label: d.repToday, from: today, to: today },
    { label: d.repYesterday, from: addDays(today, -1), to: addDays(today, -1) },
    { label: d.repLast7, from: addDays(today, -6), to: today },
    { label: d.dashLast30, from: addDays(today, -29), to: today },
    { label: d.repThisMonth, from: `${today.slice(0, 8)}01`, to: today },
  ];
  let data: ManagerDashboard | null = null;
  let error: string | null = null;
  try {
    data = await managerDashboard(getDb(), actor, { from, to }, { timeZone });
  } catch (e) {
    if (!(e instanceof CrmError)) throw e;
    error = e.key === "badPeriod" ? fillCrm(d.repBadPeriod, { n: REPORT_MAX_DAYS }) : e.message;
  }
  // Short chart labels are plain "day/month" digits: a locale format adds direction marks that scramble inside the chart.
  const fmt = (date: string, short = false) =>
    short
      ? `${Number(date.slice(8, 10))}/${Number(date.slice(5, 7))}`
      : new Intl.DateTimeFormat(lang === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));

  return (
    <>
      <section className="crm-card">
        <h2 style={{ margin: 0 }}>{d.dashTitle}</h2>
        <p className="crm-muted" style={{ margin: "4px 0 12px" }}>
          {d.dashHint}
        </p>
        <div className="crm-row" style={{ marginBottom: 10 }}>
          {presets.map((p) => {
            const active = p.from === from && p.to === to;
            return (
              <Link key={p.label} className={`crm-btn small${active ? "" : " plain"}`} aria-current={active ? "page" : undefined} href={`/crm/dashboard?from=${p.from}&to=${p.to}`}>
                {p.label}
              </Link>
            );
          })}
        </div>
        <form action="/crm/dashboard" method="get" className="crm-row">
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
          <Link className="crm-btn small plain" href={`/crm/agent-report?from=${from}&to=${to}`}>
            {d.repTitle}
          </Link>
        </form>
      </section>

      {error ? <p className="crm-msg bad">{error}</p> : null}
      {data ? <Dashboard data={data} d={d} lang={lang} fmt={fmt} /> : null}
    </>
  );
}

function Dashboard({ data, d, lang, fmt }: { data: ManagerDashboard; d: Dict; lang: Lang; fmt: (date: string, short?: boolean) => string }) {
  const q = data.inquiries;
  const a = data.appointments;
  const r = q.response;
  const kpis = [
    { label: d.dashInquiries, value: String(q.total), sub: fillCrm(d.dashAfterHours, { n: q.afterHours }) },
    { label: d.dashConversion, value: pct(q.conversion), sub: fillCrm(d.dashConvOf, { b: q.booked, n: q.total }) },
    {
      label: d.dashResponse,
      value: r.medianMinutes === null ? "—" : fillCrm(d.dashMinutes, { n: r.medianMinutes }),
      sub: r.attempted === 0 ? d.dashNoResponse : fillCrm(d.dashWithin, { w: r.withinAlert, n: r.attempted, m: r.alertMinutes }),
    },
    { label: d.dashAttendance, value: pct(a.attendance), sub: fillCrm(d.dashAttOf, { a: a.byStatus.attended, s: a.byStatus.no_show }) },
    { label: d.repCalls, value: String(data.calls.total), sub: fillCrm(d.repInOut, { i: data.calls.inbound, o: data.calls.total - data.calls.inbound }) },
    { label: d.repOverdueNow, value: String(data.followUps.overdue), sub: fillCrm(d.dashOpenTasks, { n: data.followUps.open, t: data.followUps.dueToday }), alert: data.followUps.overdue > 0 },
    { label: d.repFollowUpsDone, value: String(data.followUps.doneInPeriod), sub: fillCrm(d.repOnTimeOf, { n: data.followUps.doneOnTime }) },
    { label: d.dashRecon, value: String(a.unchecked + a.mismatch), sub: fillCrm(d.dashReconOf, { u: a.unchecked, m: a.mismatch }) },
  ];
  const funnel = [
    { label: d.dashStepInquiries, n: q.total },
    { label: d.dashStepReached, n: q.reached },
    { label: d.dashStepBooked, n: q.booked },
    { label: d.dashStepAttended, n: q.attended },
  ];
  const statuses: { key: keyof typeof q.byStatus; label: string }[] = [
    { key: "new", label: d.stage_new },
    { key: "contacted", label: d.stage_contacted },
    { key: "interested", label: d.stage_interested },
    { key: "booked", label: d.stage_booked },
    { key: "attended", label: d.stage_attended },
    { key: "answered", label: d.status_answered },
    { key: "lost", label: d.status_lost },
  ];
  const nothing = q.total === 0 && data.calls.total === 0 && a.total === 0;

  return (
    <>
      <h3 style={{ margin: "4px 0" }}>{data.from === data.to ? fmt(data.from) : `${fmt(data.from)} – ${fmt(data.to)}`}</h3>
      <section className="crm-kpis" aria-label={d.dashTitle}>
        {kpis.map((k) => (
          <div key={k.label} className="crm-kpi">
            <span className="crm-muted">{k.label}</span>
            <strong>{k.alert ? <span className="crm-badge t-pink" style={{ fontSize: "inherit" }}>{k.value}</span> : k.value}</strong>
            <span className="crm-muted crm-small">{k.sub}</span>
          </div>
        ))}
      </section>
      {nothing ? <p className="crm-msg">{d.dashNone}</p> : null}

      <div className="crm-dash-grid">
        <section className="crm-card">
          <h3 style={{ marginTop: 0 }}>{d.dashFunnel}</h3>
          <div className="crm-bars">
            {funnel.map((f, i) => (
              <div key={f.label} className="crm-bars-row">
                <span>{f.label}</span>
                <span className="crm-bars-track" title={`${f.label}: ${f.n}`}>
                  <span className="crm-bars-fill" style={{ width: `${q.total ? (f.n / q.total) * 100 : 0}%` }} />
                </span>
                <strong>{f.n}</strong>
                <span className="crm-muted crm-small">{i === 0 ? "" : pct(q.total ? f.n / q.total : null)}</span>
              </div>
            ))}
          </div>
          {r.notAttempted > 0 ? <p className="crm-muted crm-small">{fillCrm(d.dashNotAttempted, { n: r.notAttempted })}</p> : null}
          <h4 style={{ margin: "14px 0 6px" }}>{d.dashOutcome}</h4>
          <div className="crm-row" style={{ gap: 6 }}>
            {statuses.map((s) => (
              <span key={s.key} className="crm-badge t-lav">
                {s.label}: {q.byStatus[s.key]}
              </span>
            ))}
          </div>
        </section>

        <section className="crm-card">
          <h3 style={{ marginTop: 0 }}>{d.dashLostReasons}</h3>
          {q.lostReasons.length === 0 ? (
            <p className="crm-muted">{d.dashNoLost}</p>
          ) : (
            <div className="crm-bars">
              {q.lostReasons.map((l) => {
                const label = optLabel(l.option, lang);
                return (
                  <div key={l.option.id} className="crm-bars-row">
                    <span>{label}</span>
                    <span className="crm-bars-track" title={`${label}: ${l.count}`}>
                      <span className="crm-bars-fill" style={{ width: `${(l.count / q.lost) * 100}%` }} />
                    </span>
                    <strong>{l.count}</strong>
                    <span className="crm-muted crm-small">{pct(l.count / q.lost)}</span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>

      <section className="crm-card">
        <h3 style={{ marginTop: 0 }}>{d.dashDaily}</h3>
        {data.daily.length < 2 ? (
          <p className="crm-muted">{d.dashOneDay}</p>
        ) : (
          <div className="crm-dash-grid">
            <div>
              <h4 style={{ margin: "0 0 6px" }}>{d.dashDailyInq}</h4>
              <Legend items={[{ label: d.dashSeriesInq, cls: "s1" }, { label: d.dashSeriesBooked, cls: "s2" }]} />
              <Columns
                days={data.daily.map((x) => x.date)}
                series={[
                  { label: d.dashSeriesInq, cls: "s1", values: data.daily.map((x) => x.inquiries) },
                  { label: d.dashSeriesBooked, cls: "s2", values: data.daily.map((x) => x.booked) },
                ]}
                fmt={fmt}
              />
            </div>
            <div>
              <h4 style={{ margin: "0 0 6px" }}>{d.dashDailyCalls}</h4>
              <div style={{ height: 22 }} />
              <Columns days={data.daily.map((x) => x.date)} series={[{ label: d.repCalls, cls: "s1", values: data.daily.map((x) => x.calls) }]} fmt={fmt} />
            </div>
          </div>
        )}
        {data.daily.length >= 2 ? (
          <details>
            <summary className="crm-muted crm-small">{d.dashTable}</summary>
            <table className="crm-table">
              <thead>
                <tr>
                  <th>{d.dashDate}</th>
                  <th>{d.dashSeriesInq}</th>
                  <th>{d.dashSeriesBooked}</th>
                  <th>{d.repCalls}</th>
                </tr>
              </thead>
              <tbody>
                {data.daily.map((x) => (
                  <tr key={x.date}>
                    <td>{fmt(x.date)}</td>
                    <td>{x.inquiries}</td>
                    <td>{x.booked}</td>
                    <td>{x.calls}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        ) : null}
      </section>

      <section className="crm-card">
        <h3 style={{ marginTop: 0 }}>{d.dashHeat}</h3>
        <p className="crm-muted crm-small" style={{ marginTop: 0 }}>
          {d.dashHeatHint}
        </p>
        <Heat heat={data.calls.heat} d={d} />
      </section>

      <div className="crm-dash-grid">
        <Breakdown title={d.dashBySource} rows={data.bySource} d={d} lang={lang} />
        <Breakdown title={d.dashByChannel} rows={data.byChannel} d={d} lang={lang} />
        <Breakdown title={d.dashByBranch} rows={data.byBranch} d={d} lang={lang} />
        <Breakdown title={d.dashByInterest} rows={data.byInterest} d={d} lang={lang} />
      </div>

      <section className="crm-card">
        <h3 style={{ marginTop: 0 }}>{d.dashAppointments}</h3>
        <div className="crm-row" style={{ gap: 6, marginBottom: 10 }}>
          <span className="crm-badge t-blue">
            {d.dashColTotal}: {a.total}
          </span>
          {(["booked", "confirmed", "attended", "no_show", "cancelled", "rescheduled"] as const).map((s) => (
            <span key={s} className="crm-badge t-lav">
              {d[`appt_${s}`]}: {a.byStatus[s]}
            </span>
          ))}
          <span className="crm-badge t-peach">
            {d.dashCancelRate}: {pct(a.cancelRate)}
          </span>
        </div>
        <div className="crm-dash-grid">
          <ApptTable title={d.dashApptByBranch} rows={a.byBranch} d={d} lang={lang} />
          <ApptTable title={d.dashApptByDoctor} rows={a.byDoctor} d={d} lang={lang} />
        </div>
      </section>

      <section className="crm-card">
        <h3 style={{ marginTop: 0 }}>{d.dashTeam}</h3>
        <div style={{ overflowX: "auto" }}>
          <table className="crm-table">
            <thead>
              <tr>
                <th>{d.callsAgent}</th>
                <th>{d.repCalls}</th>
                <th>{d.repReached}</th>
                <th>{d.repBooked}</th>
                <th>{d.repRate}</th>
                <th>{d.repFollowUpsDone}</th>
                <th>{d.repOnTime}</th>
                <th>{d.repOverdueNow}</th>
              </tr>
            </thead>
            <tbody>
              {data.team.map((t) => (
                <tr key={t.agentId}>
                  <td style={{ fontWeight: 600 }}>
                    <bdi>{t.agent}</bdi>
                  </td>
                  <td>{t.calls}</td>
                  <td>{t.reached}</td>
                  <td>{t.booked}</td>
                  <td>{pct(t.bookingRate)}</td>
                  <td>{t.followUpsDone}</td>
                  <td>{t.followUpsOnTime}</td>
                  <td>{t.overdueNow > 0 ? <span className="crm-badge t-pink">{t.overdueNow}</span> : 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className="crm-muted crm-small">{d.dashNotes}</p>
    </>
  );
}

function Legend({ items }: { items: { label: string; cls: string }[] }) {
  return (
    <div className="crm-legend">
      {items.map((i) => (
        <span key={i.label}>
          <span className={`crm-swatch ${i.cls}`} aria-hidden />
          {i.label}
        </span>
      ))}
    </div>
  );
}

/** Column chart, one or two series on one count axis; time runs left to right. */
function Columns({ days, series, fmt }: { days: string[]; series: { label: string; cls: string; values: number[] }[]; fmt: (date: string, short?: boolean) => string }) {
  const W = 560;
  const H = 170;
  const left = 30;
  const bottom = 20;
  const top = 8;
  const plotH = H - bottom - top;
  const maxV = Math.max(1, ...series.flatMap((s) => s.values));
  const step = maxV <= 4 ? 1 : Math.ceil(maxV / 4 / (maxV > 40 ? 10 : 1)) * (maxV > 40 ? 10 : 1);
  const yMax = Math.ceil(maxV / step) * step;
  const ticks = Array.from({ length: Math.floor(yMax / step) + 1 }, (_, i) => i * step);
  const slot = (W - left) / days.length;
  const gap = 2;
  const barW = Math.max(2, Math.min(16, (slot * 0.7 - gap * (series.length - 1)) / series.length));
  const groupW = barW * series.length + gap * (series.length - 1);
  const labelEvery = Math.ceil(days.length / 8);
  const y = (v: number) => top + plotH - (v / yMax) * plotH;
  const bar = (x: number, v: number) => {
    const h = (v / yMax) * plotH;
    if (h <= 0) return "";
    const r = Math.min(4, barW / 2, h);
    const yb = top + plotH;
    return `M${x},${yb}V${yb - h + r}Q${x},${yb - h} ${x + r},${yb - h}H${x + barW - r}Q${x + barW},${yb - h} ${x + barW},${yb - h + r}V${yb}Z`;
  };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="crm-chart" role="img" direction="ltr" aria-label={series.map((s) => s.label).join(" / ")}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={left} x2={W} y1={y(t)} y2={y(t)} className="crm-grid" />
          <text x={left - 6} y={y(t) + 4} textAnchor="end" className="crm-axis">
            {t}
          </text>
        </g>
      ))}
      {days.map((day, i) => {
        const x0 = left + i * slot + (slot - groupW) / 2;
        return (
          <g key={day}>
            <rect x={left + i * slot} y={top} width={slot} height={plotH} className="crm-hit">
              <title>{`${fmt(day)} — ${series.map((s) => `${s.label}: ${s.values[i]}`).join(" · ")}`}</title>
            </rect>
            {series.map((s, k) => {
              const d = bar(x0 + k * (barW + gap), s.values[i] ?? 0);
              return d ? <path key={s.label} d={d} className={`crm-mark ${s.cls}`} pointerEvents="none" /> : null;
            })}
            {i % labelEvery === 0 ? (
              <text x={left + i * slot + slot / 2} y={H - 5} textAnchor="middle" className="crm-axis">
                {fmt(day, true)}
              </text>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

/** Calls by weekday (rows) and hour (columns), one hue, darker = more. */
function Heat({ heat, d }: { heat: number[][]; d: Dict }) {
  const max = Math.max(0, ...heat.flat());
  if (max === 0) return <p className="crm-muted">{d.dashNone}</p>;
  const used = heat[0]!.map((_, h) => h).filter((h) => heat.some((row) => row[h]! > 0));
  const hours = Array.from({ length: Math.max(...used) - Math.min(...used) + 1 }, (_, i) => Math.min(...used) + i);
  const days = [d.dashDow0, d.dashDow1, d.dashDow2, d.dashDow3, d.dashDow4, d.dashDow5, d.dashDow6];
  const level = (n: number) => (n === 0 ? 0 : Math.min(5, Math.ceil((n / max) * 5)));
  return (
    <div style={{ overflowX: "auto" }}>
      <table className="crm-heat" dir="ltr">
        <thead>
          <tr>
            <th />
            {hours.map((h) => (
              <th key={h}>{String(h).padStart(2, "0")}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {heat.map((row, dow) => (
            <tr key={dow}>
              <th>{days[dow]}</th>
              {hours.map((h) => (
                <td key={h} className={`l${level(row[h]!)}`} title={`${days[dow]} ${String(h).padStart(2, "0")}:00 — ${row[h]}`}>
                  <span className="sr-only">{row[h]}</span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="crm-legend" dir="ltr" style={{ marginTop: 6 }}>
        <span className="crm-muted crm-small">0</span>
        {[1, 2, 3, 4, 5].map((l) => (
          <span key={l} className={`crm-heat-key l${l}`} aria-hidden />
        ))}
        <span className="crm-muted crm-small">{max}</span>
      </div>
    </div>
  );
}

function Breakdown({ title, rows, d, lang }: { title: string; rows: BreakdownRow[]; d: Dict; lang: Lang }) {
  const max = Math.max(1, ...rows.map((r) => r.inquiries));
  return (
    <section className="crm-card">
      <h3 style={{ marginTop: 0 }}>{title}</h3>
      {rows.length === 0 ? (
        <p className="crm-muted">{d.dashNone}</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="crm-table">
            <thead>
              <tr>
                <th />
                <th>{d.dashColInquiries}</th>
                <th>{d.dashColBooked}</th>
                <th>{d.dashColAttended}</th>
                <th>{d.dashColLost}</th>
                <th>{d.dashColConv}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ minWidth: 130 }}>
                    <div style={{ fontWeight: 600 }}>{optLabel(r, lang)}</div>
                    <span className="crm-bars-track thin">
                      <span className="crm-bars-fill" style={{ width: `${(r.inquiries / max) * 100}%` }} />
                    </span>
                  </td>
                  <td>{r.inquiries}</td>
                  <td>{r.booked}</td>
                  <td>{r.attended}</td>
                  <td>{r.lost}</td>
                  <td>{pct(r.conversion)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function ApptTable({ title, rows, d, lang }: { title: string; rows: AppointmentBreakdownRow[]; d: Dict; lang: Lang }) {
  return (
    <div>
      <h4 style={{ margin: "0 0 6px" }}>{title}</h4>
      {rows.length === 0 ? (
        <p className="crm-muted">{d.dashNone}</p>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="crm-table">
            <thead>
              <tr>
                <th />
                <th>{d.dashColTotal}</th>
                <th>{d.dashColAttended}</th>
                <th>{d.dashColNoShow}</th>
                <th>{d.dashColCancelled}</th>
                <th>{d.dashColPending}</th>
                <th>{d.dashColAttendance}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key}>
                  <td style={{ fontWeight: 600 }}>{r.option ? optLabel(r.option, lang) : r.name ? <bdi>{r.name}</bdi> : d.dashNoDoctor}</td>
                  <td>{r.total}</td>
                  <td>{r.attended}</td>
                  <td>{r.noShow}</td>
                  <td>{r.cancelled}</td>
                  <td>{r.pending}</td>
                  <td>{pct(r.attendance)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
