import Link from "next/link";
import { getDb } from "@/db/client";
import { requireActor } from "@/modules/auth/current-actor";
import { fillCrm, type CrmDictKey } from "@/modules/crm/i18n";
import { listCrmOptions, searchCrm, type CrmOptionView } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { avatar, crmLang, optLabel } from "../_ui/lang";
import { WithCard, withOpen } from "../_ui/with-card";
import { CardFromFileButton, MissedCallButton, NewContactForm, type Pick } from "./new-contact-form";

/** C1 (ADR-046): find the person on the line, or register them. */
export default async function CrmContactsPage({ searchParams }: { searchParams: Promise<{ q?: string; new?: string; open?: string; in?: string }> }) {
  const actor = await requireActor();
  const { lang, d } = await crmLang();
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  // Reached from the "incoming call" button: the call is logged as inbound by default.
  const incoming = sp.in === "1";
  const inParam = incoming ? "1" : undefined;
  const db = getDb();
  const [result, options] = await Promise.all([searchCrm(db, actor, q), listCrmOptions(db, actor)]);
  const canWrite = actor.permissions.has(PERMISSIONS.CRM_WRITE);
  const list = (code: CrmOptionView["listCode"]): Pick[] =>
    options.filter((o) => o.listCode === code).map((o) => ({ id: o.id, label: optLabel(o, lang), group: o.groupLabel }));
  const notFound = q.length > 0 && result.contacts.length === 0 && result.patients.length === 0;
  const showForm = canWrite && (sp.new === "1" || (notFound && result.phoneKey !== null));
  const def = (code: CrmOptionView["listCode"]) => list(code)[0]?.id ?? "";
  // Which of the four steps the agent is on: search, pick or register, then the card's outcome.
  const step = sp.open ? 3 : q || sp.new === "1" ? 2 : 1;
  const steps = [d.step1, d.step2, d.step3, d.step4];
  const openHref = (id: string) => withOpen("/crm/contacts", { q: q || undefined, in: inParam }, id);

  const body = (
    <>
      <section className="crm-card">
        <div className="crm-steps" aria-label={d.steps}>
          {steps.map((label, i) => (
            <span key={label} className={i + 1 === step ? "now" : undefined} aria-current={i + 1 === step ? "step" : undefined}>
              {label}
            </span>
          ))}
        </div>
        <form className="crm-row" action="/crm/contacts" method="get">
          <label className="crm-field" style={{ flex: "1 1 320px" }}>
            <span>{d.searchLabel}</span>
            <input name="q" defaultValue={q} placeholder={d.searchPlaceholder} autoFocus autoComplete="off" />
          </label>
          {incoming ? <input type="hidden" name="in" value="1" /> : null}
          <button type="submit">{d.search}</button>
          {canWrite ? (
            <Link className="crm-btn soft" href={`/crm/contacts?new=1${q ? `&q=${encodeURIComponent(q)}` : ""}${incoming ? "&in=1" : ""}`}>
              {d.newContact}
            </Link>
          ) : null}
        </form>
      </section>

      {result.sharedNumber ? <p className="crm-msg bad">{d.sharedNumber}</p> : null}

      {result.contacts.length > 0 ? (
        <section className="crm-card">
          <h2>{d.contactsFound}</h2>
          <div className="crm-list">
            {result.contacts.map((c) => {
              const av = avatar(c.fullName);
              return (
                <div key={c.id} className={`crm-item${sp.open === c.id ? " selected" : ""}`}>
                  <span className={`crm-av ${av.cls}`} aria-hidden="true">
                    {av.initial}
                  </span>
                  <div className="crm-grow">
                    <div style={{ fontWeight: 600 }}>
                      <bdi>{c.fullName}</bdi>
                      {c.status ? <span className="crm-badge t-lav">{d[(["answered", "lost"].includes(c.status) ? `status_${c.status}` : `stage_${c.status}`) as CrmDictKey]}</span> : null}
                    </div>
                    <div className="crm-muted">
                      <span className="crm-ltr">{c.phone}</span>
                      {c.interest ? ` · ${c.interest}` : ""} · {c.fileNo ? fillCrm(d.file, { n: c.fileNo }) : d.noFile}
                    </div>
                  </div>
                  <Link className={`crm-btn small${result.sharedNumber ? " soft" : ""}`} href={openHref(c.id)}>
                    {result.sharedNumber ? d.thisIsThePerson : d.open}
                  </Link>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {result.patients.length > 0 ? (
        <section className="crm-card">
          <h2>{d.patientsFound}</h2>
          <div className="crm-list">
            {result.patients.map((p) => {
              const av = avatar(p.fullName);
              return (
                <div key={p.id} className="crm-item">
                  <span className={`crm-av ${av.cls}`} aria-hidden="true">
                    {av.initial}
                  </span>
                  <div className="crm-grow">
                    <div style={{ fontWeight: 600 }}>
                      <bdi>{p.fullName}</bdi>
                    </div>
                    <div className="crm-muted">
                      {p.phone ? <span className="crm-ltr">{p.phone}</span> : null}
                      {p.fileNo ? ` · ${fillCrm(d.file, { n: p.fileNo })}` : ""}
                    </div>
                  </div>
                  {p.contactId ? (
                    <Link className="crm-btn small" href={openHref(p.contactId)}>
                      {d.hasCard}
                    </Link>
                  ) : canWrite ? (
                    <CardFromFileButton
                      d={d}
                      patientId={p.id}
                      interestId={def("interest")}
                      sourceId={list("source").find((s) => s.label === (lang === "en" ? "Patient referral" : "من مريض"))?.id ?? def("source")}
                      channelId={def("channel")}
                      branchId={def("branch")}
                      incoming={incoming}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      {notFound ? (
        <section className="crm-card">
          <p style={{ margin: 0 }}>{d.noOneFound}</p>
          {canWrite && result.phoneKey ? (
            <div style={{ marginTop: 10 }}>
              <MissedCallButton d={d} phone={q} />
            </div>
          ) : null}
        </section>
      ) : null}

      {showForm ? (
        <NewContactForm d={d} phone={result.phoneKey ? q : ""} interests={list("interest")} branches={list("branch")} channels={list("channel")} sources={list("source")} incoming={incoming} />
      ) : null}
    </>
  );
  return (
    <WithCard actor={actor} openId={sp.open} closeHref={withOpen("/crm/contacts", { q: q || undefined, in: inParam }, null)} lang={lang} d={d} incoming={incoming}>
      {body}
    </WithCard>
  );
}
