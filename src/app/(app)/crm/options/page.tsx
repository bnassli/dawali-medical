import { notFound } from "next/navigation";
import { getDb } from "@/db/client";
import { requireActor } from "@/modules/auth/current-actor";
import { CRM_OPTION_LISTS } from "@/modules/crm/constants";
import type { CrmDictKey } from "@/modules/crm/i18n";
import { listCrmOptions } from "@/modules/crm/service";
import { PERMISSIONS } from "@/modules/permissions/constants";
import { crmLang } from "../_ui/lang";
import { OptionActiveButton } from "../_ui/quick-actions";
import { AddOptionForm } from "./option-form";

/** C1 (ADR-046): the values staff pick from — data, added and retired by a manager (crm.manage). */
export default async function CrmOptionsPage() {
  const actor = await requireActor();
  if (!actor.permissions.has(PERMISSIONS.CRM_MANAGE)) notFound();
  const { d } = await crmLang();
  const options = await listCrmOptions(getDb(), actor, { includeInactive: true });
  return (
    <>
      <section className="crm-card">
        <h2>{d.optionsTitle}</h2>
        <p className="crm-muted" style={{ margin: 0 }}>
          {d.optionsHint}
        </p>
      </section>
      {CRM_OPTION_LISTS.map((code) => (
        <section key={code} className="crm-card">
          <h3>{d[`list_${code}` as CrmDictKey]}</h3>
          <div className="crm-list" style={{ marginBottom: 12 }}>
            {options
              .filter((o) => o.listCode === code)
              .map((o) => (
                <div key={o.id} className="crm-item" style={{ padding: "6px 12px" }}>
                  <div className="crm-grow">
                    <span style={{ fontWeight: 600 }}>{o.label}</span>
                    {o.labelEn ? <span className="crm-muted"> · {o.labelEn}</span> : null}
                    {o.groupLabel ? <span className="crm-badge t-lav">{o.groupLabel}</span> : null}
                    {!o.isActive ? <span className="crm-badge t-peach">{d.retired}</span> : null}
                  </div>
                  <OptionActiveButton id={o.id} isActive={!o.isActive} label={o.isActive ? d.retire : d.reactivate} />
                </div>
              ))}
          </div>
          <AddOptionForm d={d} listCode={code} withGroup={code === "interest"} />
        </section>
      ))}
    </>
  );
}
