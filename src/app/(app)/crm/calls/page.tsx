import Link from "next/link";
import { getDb } from "@/db/client";
import { getEnv } from "@/lib/env";
import { requireActor } from "@/modules/auth/current-actor";
import { fillCrm, type CrmDictKey } from "@/modules/crm/i18n";
import {
  addDays,
  CALL_DIRECTIONS,
  CALL_LOG_LIMIT,
  CALL_OUTCOMES,
  listCallLog,
  listCrmAgents,
  localParts,
  type CallDirection,
  type CallOutcome,
} from "@/modules/crm/service";
import { clockOf, crmLang } from "../_ui/lang";
import { WithCard, withOpen } from "../_ui/with-card";

const OUTCOME_TONE: Record<CallOutcome, string> = {
  no_answer: "t-peach",
  busy: "t-peach",
  interested: "t-blue",
  booked: "t-green",
  answered: "t-lav",
  referred: "t-pink",
  not_interested: "t-pink",
  wrong_number: "t-pink",
};

/** C1 (ADR-046, first release step 1): every call of a day, who logged it and how it ended. */
export default async function CrmCallsPage({
  searchParams,
}: {
  searchParams: Promise<{ day?: string; outcome?: string; direction?: string; agent?: string; q?: string; open?: string }>;
}) {
  const actor = await requireActor();
  const { lang, d } = await crmLang();
  const timeZone = getEnv().APP_TIME_ZONE;
  const today = localParts(new Date(), timeZone).date;
  const sp = await searchParams;
  const day = sp.day && /^\d{4}-\d{2}-\d{2}$/.test(sp.day) ? sp.day : today;
  const outcome = (CALL_OUTCOMES as readonly string[]).includes(sp.outcome ?? "") ? (sp.outcome as CallOutcome) : null;
  const direction = (CALL_DIRECTIONS as readonly string[]).includes(sp.direction ?? "") ? (sp.direction as CallDirection) : null;
  const agentId = sp.agent && /^[0-9a-f-]{36}$/i.test(sp.agent) ? sp.agent : null;
  const q = (sp.q ?? "").trim().slice(0, 80);
  const db = getDb();
  const [log, agents] = await Promise.all([listCallLog(db, actor, { date: day, outcome, direction, agentId, q }, { timeZone }), listCrmAgents(db, actor)]);
  const params = { day: day === today ? undefined : day, outcome: outcome ?? undefined, direction: direction ?? undefined, agent: agentId ?? undefined, q: q || undefined };
  const dayHref = (target: string) => withOpen("/crm/calls", { ...params, day: target === today ? undefined : target }, null);
  const dayLabel = new Intl.DateTimeFormat(lang === "ar" ? "ar-SA-u-nu-latn-ca-gregory" : "en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00Z`),
  );
  const filtered = Boolean(outcome || direction || agentId || q);

  const body = (
    <section className="crm-card">
      <div className="crm-row" style={{ justifyContent: "space-between", alignItems: "center" }}>
        <div>
          <h2 style={{ margin: 0 }}>{d.callsTitle}</h2>
          <p className="crm-muted" style={{ margin: "4px 0 0" }}>
            {d.callsHint}
          </p>
        </div>
        <div className="crm-row" style={{ alignItems: "center" }}>
          <Link className="crm-btn plain small" href={dayHref(addDays(day, -1))} aria-label={d.prevDay}>
            {lang === "ar" ? "→" : "←"}
          </Link>
          {day !== today ? (
            <Link className="crm-btn plain small" href={dayHref(today)}>
              {d.callsToday}
            </Link>
          ) : null}
          <Link className="crm-btn plain small" href={dayHref(addDays(day, 1))} aria-label={d.nextDay}>
            {lang === "ar" ? "←" : "→"}
          </Link>
        </div>
      </div>

      <form action="/crm/calls" method="get" className="crm-row" style={{ margin: "14px 0 6px" }}>
        <label className="crm-field" style={{ maxWidth: 170 }}>
          <span>{d.day}</span>
          <input type="date" name="day" defaultValue={day} />
        </label>
        <label className="crm-field" style={{ maxWidth: 220 }}>
          <span>{d.callsSearch}</span>
          <input type="search" name="q" defaultValue={q} maxLength={80} />
        </label>
        <label className="crm-field" style={{ maxWidth: 170 }}>
          <span>{d.outcome}</span>
          <select name="outcome" defaultValue={outcome ?? ""}>
            <option value="">{d.callsAll}</option>
            {CALL_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {d[`out_${o}` as CrmDictKey]}
              </option>
            ))}
          </select>
        </label>
        <label className="crm-field" style={{ maxWidth: 150 }}>
          <span>{d.callsDirection}</span>
          <select name="direction" defaultValue={direction ?? ""}>
            <option value="">{d.callsAll}</option>
            {CALL_DIRECTIONS.map((o) => (
              <option key={o} value={o}>
                {d[`dir_${o}` as CrmDictKey]}
              </option>
            ))}
          </select>
        </label>
        <label className="crm-field" style={{ maxWidth: 190 }}>
          <span>{d.callsAgent}</span>
          <select name="agent" defaultValue={agentId ?? ""}>
            <option value="">{d.callsAll}</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="small">
          {d.search}
        </button>
        {filtered ? (
          <Link className="crm-btn plain small" href={withOpen("/crm/calls", { day: params.day }, null)}>
            {d.callsClear}
          </Link>
        ) : null}
      </form>

      <h3 style={{ marginTop: 14 }}>
        {dayLabel} · {fillCrm(d.callsCount, { n: log.rows.length })}
      </h3>
      {log.rows.length > 0 ? (
        <div className="crm-row" style={{ marginBottom: 8 }}>
          {CALL_OUTCOMES.filter((o) => log.byOutcome[o]).map((o) => (
            <span key={o} className={`crm-badge ${OUTCOME_TONE[o]}`}>
              {d[`out_${o}` as CrmDictKey]} {log.byOutcome[o]}
            </span>
          ))}
        </div>
      ) : null}
      {log.rows.length === 0 ? <p className="crm-muted">{filtered ? d.callsNoMatch : d.callsNone}</p> : null}
      {log.rows.length > 0 ? (
        <table className="crm-table">
          <thead>
            <tr>
              <th>{d.time}</th>
              <th>{d.callsPerson}</th>
              <th>{d.callsDirection}</th>
              <th>{d.outcome}</th>
              <th>{d.note}</th>
              <th>{d.callsAgent}</th>
            </tr>
          </thead>
          <tbody>
            {log.rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <strong dir="ltr">{clockOf(r.at, timeZone)}</strong>
                </td>
                <td>
                  <Link href={withOpen("/crm/calls", params, r.contactId)} style={{ fontWeight: 600 }}>
                    <bdi>{r.fullName}</bdi>
                  </Link>
                  <div className="crm-muted crm-small" dir="ltr" style={{ textAlign: "start" }}>
                    {r.phone}
                  </div>
                </td>
                <td>{d[`dir_${r.direction}` as CrmDictKey]}</td>
                <td>
                  <span className={`crm-badge ${OUTCOME_TONE[r.outcome]}`}>{d[`out_${r.outcome}` as CrmDictKey]}</span>
                </td>
                <td className="crm-small">{r.note ?? "—"}</td>
                <td className="crm-small">{r.agent ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {log.truncated ? <p className="crm-muted crm-small">{fillCrm(d.callsTruncated, { n: CALL_LOG_LIMIT })}</p> : null}
    </section>
  );
  return (
    <WithCard actor={actor} openId={sp.open} closeHref={withOpen("/crm/calls", params, null)} lang={lang} d={d}>
      {body}
    </WithCard>
  );
}
