"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { newMutationId } from "@/modules/clinical/autosave-client";
import type { CrmDict } from "@/modules/crm/i18n";
import { contactFromPatientAction, createContactAction, missedCallAction } from "../actions";

export interface Pick {
  id: string;
  label: string;
  group?: string | null;
}

function Chips({ items, value, onChange, label }: { items: Pick[]; value: string; onChange: (id: string) => void; label: string }) {
  return (
    <div className="crm-field" role="group" aria-label={label}>
      <span>{label}</span>
      <div className="crm-chips">
        {items.map((i) => (
          <button key={i.id} type="button" className="crm-chip" aria-pressed={value === i.id} onClick={() => onChange(i.id)}>
            {i.label}
          </button>
        ))}
      </div>
    </div>
  );
}

/** C1 (ADR-046): register the person on the line — phone, name, what they want, branch, how and where from. */
export function NewContactForm({
  d,
  phone: initialPhone,
  interests,
  branches,
  channels,
  sources,
  incoming = false,
}: {
  d: CrmDict;
  phone: string;
  interests: Pick[];
  branches: Pick[];
  channels: Pick[];
  sources: Pick[];
  /** Reached from the incoming-call button: the card opens with the call set to inbound. */
  incoming?: boolean;
}) {
  const router = useRouter();
  const [ids] = useState(() => ({ id: newMutationId(), inquiryId: newMutationId() }));
  const [phone, setPhone] = useState(initialPhone);
  const [fullName, setFullName] = useState("");
  const [language, setLanguage] = useState<"ar" | "en">("ar");
  const [interestId, setInterest] = useState(interests[0]?.id ?? "");
  const [branchId, setBranch] = useState(branches[0]?.id ?? "");
  const [channelId, setChannel] = useState(channels[0]?.id ?? "");
  const [sourceId, setSource] = useState(sources[0]?.id ?? "");
  const [campaign, setCampaign] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  return (
    <form
      className="crm-panel lav"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await createContactAction({ ...ids, phone, fullName, language, interestId, branchId, channelId, sourceId, campaign: campaign || null });
          if (!r.ok) return setError(r.message);
          router.push(`/crm/contacts/${ids.id}${incoming ? "?in=1" : ""}`);
        });
      }}
    >
      <h3>{d.newContactTitle}</h3>
      <div className="crm-row">
        <label className="crm-field" style={{ flex: "1 1 200px" }}>
          <span>{d.phone}</span>
          <input dir="ltr" inputMode="tel" required value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="crm-field" style={{ flex: "2 1 260px" }}>
          <span>{d.name}</span>
          <input required value={fullName} onChange={(e) => setFullName(e.target.value)} />
        </label>
      </div>
      <Chips
        label={d.language}
        items={[
          { id: "ar", label: d.lang_ar },
          { id: "en", label: d.lang_en },
        ]}
        value={language}
        onChange={(v) => setLanguage(v as "ar" | "en")}
      />
      <Chips label={d.wants} items={interests} value={interestId} onChange={setInterest} />
      <Chips label={d.branch} items={branches} value={branchId} onChange={setBranch} />
      <Chips label={d.channel} items={channels} value={channelId} onChange={setChannel} />
      <Chips label={d.source} items={sources} value={sourceId} onChange={setSource} />
      <label className="crm-field">
        <span>{d.campaign}</span>
        <input value={campaign} maxLength={200} onChange={(e) => setCampaign(e.target.value)} />
      </label>
      {error ? (
        <p role="alert" className="crm-msg bad">
          {error}
        </p>
      ) : null}
      <div>
        <button type="submit" disabled={pending}>
          {d.saveAndOpen}
        </button>
      </div>
    </form>
  );
}

/** The call dropped before the person was registered: keep the number on Today to call back. */
export function MissedCallButton({ d, phone }: { d: CrmDict; phone: string }) {
  const router = useRouter();
  const [id] = useState(newMutationId);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button
        type="button"
        className="plain"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await missedCallAction({ id, phone });
            setMsg({ ok: r.ok, text: r.message });
            if (r.ok) router.push("/crm");
          })
        }
      >
        {d.missedCall}
      </button>
      {msg && !msg.ok ? <span className={`crm-msg bad`}>{msg.text}</span> : null}
    </span>
  );
}

/** A patient found by phone / name / file number gets a CRM card linked to the file. */
export function CardFromFileButton({
  d,
  patientId,
  interestId,
  sourceId,
  channelId,
  branchId,
  incoming = false,
}: {
  d: CrmDict;
  patientId: string;
  interestId: string;
  sourceId: string;
  channelId: string;
  branchId: string;
  incoming?: boolean;
}) {
  const router = useRouter();
  const [ids] = useState(() => ({ id: newMutationId(), inquiryId: newMutationId() }));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <span style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
      <button
        type="button"
        className="soft small"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const r = await contactFromPatientAction({ ...ids, patientId, interestId, sourceId, channelId, branchId });
            if (!r.ok) return setError(r.message);
            router.push(`/crm/contacts/${ids.id}${incoming ? "?in=1" : ""}`);
          })
        }
      >
        {d.openFromFile}
      </button>
      {error ? <span className="crm-msg bad">{error}</span> : null}
    </span>
  );
}
