import Link from "next/link";
import { getDb } from "@/db/client";
import { requireActor } from "@/modules/auth/current-actor";
import { fillCrm, type CrmDictKey } from "@/modules/crm/i18n";
import { listCrmOptions, searchCrm, type CrmOptionView } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { avatar, crmLang, optLabel } from "../_ui/lang";
import { CardFromFileButton, MissedCallButton, NewContactForm, type Pick } from "./new-contact-form";

/** C1 (ADR-046): find the person on the line, or register them. */
export default async function CrmContactsPage({ searchParams }: { searchParams: Promise<{ q?: string; new?: string }> }) {
  const actor = await requireActor();
  const { lang, d } = await crmLang();
  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const db = getDb();
  const [result, options] = await Promise.all([searchCrm(db, actor, q), listCrmOptions(db, actor)]);
  const canWrite = actor.permissions.has(PERMISSIONS.CRM_WRITE);
  const list = (code: CrmOptionView["listCode"]): Pick[] =>
    options.filter((o) => o.listCode === code).map((o) => ({ id: o.id, label: optLabel(o, lang), group: o.groupLabel }));
  const notFound = q.length > 0 && result.contacts.length === 0 && result.patients.length === 0;
  const showForm = canWrite && (sp.new === "1" || (notFound && result.phoneKey !== null));
  const def = (code: CrmOptionView["listCode"]) => list(code)[0]?.id ?? "";

  return (
    <>
      <section className="crm-card">
        <p className="crm-muted" style={{ marginTop: 0 }}>
          {d.steps}
        </p>
        <form className="crm-row" action="/crm/contacts" method="get">
          <label className="crm-field" style={{ flex: "1 1 320px" }}>
            <span>{d.searchLabel}</span>
            <input name="q" defaultValue={q} placeholder={d.searchPlaceholder} autoFocus autoComplete="off" />
          </label>
          <button type="submit">{d.search}</button>
          {canWrite ? (
            <Link className="crm-btn soft" href={`/crm/contacts?new=1${q ? `&q=${encodeURIComponent(q)}` : ""}`}>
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
                <div key={c.id} className="crm-item">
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
                  <Link className="crm-btn small" href={`/crm/contacts/${c.id}`}>
                    {d.open}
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
                    <Link className="crm-btn small" href={`/crm/contacts/${p.contactId}`}>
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
        <NewContactForm d={d} phone={result.phoneKey ? q : ""} interests={list("interest")} branches={list("branch")} channels={list("channel")} sources={list("source")} />
      ) : null}
    </>
  );
}
