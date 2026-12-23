"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import type { CrmOptionList } from "@/modules/crm/constants";
import type { CrmDict } from "@/modules/crm/i18n";
import { addOptionAction } from "../actions";

export function AddOptionForm({ d, listCode, withGroup }: { d: CrmDict; listCode: CrmOptionList; withGroup: boolean }) {
  const router = useRouter();
  const [label, setLabel] = useState("");
  const [labelEn, setLabelEn] = useState("");
  const [groupLabel, setGroup] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="crm-row"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await addOptionAction({ listCode, label, labelEn: labelEn || null, groupLabel: groupLabel || null });
          setError(r.ok ? null : r.message);
          if (r.ok) {
            setLabel("");
            setLabelEn("");
            setGroup("");
            router.refresh();
          }
        });
      }}
    >
      <label className="crm-field">
        <span>{d.label}</span>
        <input required value={label} maxLength={120} onChange={(e) => setLabel(e.target.value)} />
      </label>
      <label className="crm-field">
        <span>{d.labelEn}</span>
        <input dir="ltr" value={labelEn} maxLength={120} onChange={(e) => setLabelEn(e.target.value)} />
      </label>
      {withGroup ? (
        <label className="crm-field">
          <span>{d.clinicGroup}</span>
          <input value={groupLabel} maxLength={120} onChange={(e) => setGroup(e.target.value)} />
        </label>
      ) : null}
      <button type="submit" className="soft" disabled={pending}>
        {d.addOption}
      </button>
      {error ? <span className="crm-msg bad">{error}</span> : null}
    </form>
  );
}
