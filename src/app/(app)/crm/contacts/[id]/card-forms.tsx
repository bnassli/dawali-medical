"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { newMutationId } from "@/modules/clinical/autosave-client";
import type { CrmDict } from "@/modules/crm/i18n";
import type { CrmActionResult } from "../../actions";
import {
  createTaskAction,
  linkPatientAction,
  openInquiryAction,
  requestTransferAction,
  rescheduleAction,
  setOwnerAction,
  updateContactAction,
} from "../../actions";
import type { Opt } from "./call-panel";
import { showCrmToast } from "../../_ui/toast";

/** Runs a server action; on success refreshes and calls `done`. */
function useAction() {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (fn: () => Promise<CrmActionResult>, done?: () => void) =>
    start(async () => {
      const r = await fn();
      setError(r.ok ? null : r.message);
      if (r.ok) {
        showCrmToast(r.message);
        done?.();
        router.refresh();
      }
    });
  const errorEl = error ? (
    <p role="alert" className="crm-msg bad">
      {error}
    </p>
  ) : null;
  return { pending, run, errorEl };
}

function Toggle({ label, open, onClick, className }: { label: string; open: boolean; onClick: () => void; className?: string }) {
  return (
    <button type="button" className={className ?? "plain small"} aria-expanded={open} onClick={onClick}>
      {label}
    </button>
  );
}

function Select({ label, value, onChange, items }: { label: string; value: string; onChange: (v: string) => void; items: Opt[] }) {
  return (
    <label className="crm-field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {items.map((i) => (
          <option key={i.id} value={i.id}>
            {i.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A new request from the same person, with its own source. */
export function NewInquiryForm({ d, contactId, interests, sources, channels, branches, branchId }: { d: CrmDict; contactId: string; interests: Opt[]; sources: Opt[]; channels: Opt[]; branches: Opt[]; branchId: string }) {
  const [open, setOpen] = useState(false);
  const [id, setId] = useState(newMutationId);
  const [interestId, setInterest] = useState(interests[0]?.id ?? "");
  const [sourceId, setSource] = useState(sources[0]?.id ?? "");
  const [channelId, setChannel] = useState(channels[0]?.id ?? "");
  const [branch, setBranch] = useState(branchId);
  const { pending, run, errorEl } = useAction();
  return (
    <div className="crm-field">
      <div>
        <Toggle className="soft small" label={d.newInquiry} open={open} onClick={() => setOpen(!open)} />
      </div>
      {open ? (
        <div className="crm-panel lav">
          <div className="crm-row">
            <Select label={d.wants} value={interestId} onChange={setInterest} items={interests} />
            <Select label={d.branch} value={branch} onChange={setBranch} items={branches} />
            <Select label={d.channel} value={channelId} onChange={setChannel} items={channels} />
            <Select label={d.source} value={sourceId} onChange={setSource} items={sources} />
          </div>
          {errorEl}
          <div>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(
                  () => openInquiryAction({ id, contactId, interestId, sourceId, channelId, branchId: branch }),
                  () => {
                    setOpen(false);
                    setId(newMutationId());
                  },
                )
              }
            >
              {d.openInquiry}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function TransferForm({ d, inquiryId, version, branches }: { d: CrmDict; inquiryId: string; version: number; branches: Opt[] }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(branches[0]?.id ?? "");
  const { pending, run, errorEl } = useAction();
  if (branches.length === 0) return null;
  return (
    <div className="crm-field">
      <div>
        <Toggle label={d.transfer} open={open} onClick={() => setOpen(!open)} />
      </div>
      {open ? (
        <div className="crm-panel">
          <div className="crm-row">
            <Select label={d.transferTo} value={to} onChange={setTo} items={branches} />
            <button type="button" disabled={pending} onClick={() => run(() => requestTransferAction({ inquiryId, expectedVersion: version, toBranchId: to }), () => setOpen(false))}>
              {d.send}
            </button>
          </div>
          {errorEl}
        </div>
      ) : null}
    </div>
  );
}

/** Link to one of the patient files found on this number, after confirming it is the same person. */
export function LinkPatientForm({ d, contactId, version, candidates }: { d: CrmDict; contactId: string; version: number; candidates: Opt[] }) {
  const [open, setOpen] = useState(false);
  const [patientId, setPatient] = useState(candidates[0]?.id ?? "");
  const [sure, setSure] = useState(false);
  const { pending, run, errorEl } = useAction();
  if (candidates.length === 0) return null;
  return (
    <div className="crm-field">
      <div>
        <Toggle label={d.linkFile} open={open} onClick={() => setOpen(!open)} />
      </div>
      {open ? (
        <div className="crm-panel">
          <Select label={d.patientsFound} value={patientId} onChange={setPatient} items={candidates} />
          <label className="crm-row" style={{ alignItems: "center" }}>
            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} style={{ minHeight: 20, width: 20 }} />
            <span>{d.linkConfirm}</span>
          </label>
          {errorEl}
          <div>
            <button type="button" disabled={pending || !sure} onClick={() => run(() => linkPatientAction({ contactId, expectedVersion: version, patientId }), () => setOpen(false))}>
              {d.link}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function UnlinkPatientButton({ d, contactId, version }: { d: CrmDict; contactId: string; version: number }) {
  const { pending, run, errorEl } = useAction();
  return (
    <span>
      <button type="button" className="plain small" disabled={pending} onClick={() => run(() => linkPatientAction({ contactId, expectedVersion: version, patientId: null }))}>
        {d.unlinkFile}
      </button>
      {errorEl}
    </span>
  );
}

export function EditContactForm({ d, contactId, version, fullName, language }: { d: CrmDict; contactId: string; version: number; fullName: string; language: "ar" | "en" }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(fullName);
  const [lang, setLang] = useState(language);
  const { pending, run, errorEl } = useAction();
  return (
    <div className="crm-field">
      <div>
        <Toggle label={d.edit} open={open} onClick={() => setOpen(!open)} />
      </div>
      {open ? (
        <div className="crm-panel">
          <div className="crm-row">
            <label className="crm-field" style={{ flex: "2 1 220px" }}>
              <span>{d.name}</span>
              <input value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <Select
              label={d.language}
              value={lang}
              onChange={(v) => setLang(v as "ar" | "en")}
              items={[
                { id: "ar", label: d.lang_ar },
                { id: "en", label: d.lang_en },
              ]}
            />
          </div>
          {errorEl}
          <div>
            <button type="button" disabled={pending} onClick={() => run(() => updateContactAction({ contactId, expectedVersion: version, fullName: name, language: lang }), () => setOpen(false))}>
              {d.save}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** A manager gives the person to an agent. */
export function AssignOwnerForm({ d, contactId, version, agents, ownerUserId }: { d: CrmDict; contactId: string; version: number; agents: Opt[]; ownerUserId: string | null }) {
  const [owner, setOwner] = useState(ownerUserId ?? "");
  const { pending, run, errorEl } = useAction();
  return (
    <div className="crm-row">
      <Select label={d.assignTo} value={owner} onChange={setOwner} items={[{ id: "", label: d.noOwner }, ...agents]} />
      <button type="button" className="plain small" disabled={pending} onClick={() => run(() => setOwnerAction({ contactId, expectedVersion: version, ownerUserId: owner || null }))}>
        {d.save}
      </button>
      {errorEl}
    </div>
  );
}

export function TaskForm({ d, contactId, inquiryId, tomorrow }: { d: CrmDict; contactId: string; inquiryId: string | null; tomorrow: string }) {
  const [open, setOpen] = useState(false);
  const [id, setId] = useState(newMutationId);
  const [reason, setReason] = useState("");
  const [date, setDate] = useState(tomorrow);
  const [time, setTime] = useState("12:00");
  const { pending, run, errorEl } = useAction();
  return (
    <div className="crm-field">
      <div>
        <Toggle className="soft small" label={d.addTask} open={open} onClick={() => setOpen(!open)} />
      </div>
      {open ? (
        <div className="crm-panel">
          <div className="crm-row">
            <label className="crm-field" style={{ flex: "2 1 220px" }}>
              <span>{d.whyCall}</span>
              <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
            </label>
            <label className="crm-field">
              <span>{d.date}</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="crm-field">
              <span>{d.time}</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </label>
          </div>
          {errorEl}
          <div>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                run(
                  () => createTaskAction({ id, contactId, inquiryId, reason, date, time }),
                  () => {
                    setOpen(false);
                    setReason("");
                    setId(newMutationId());
                  },
                )
              }
            >
              {d.addTaskSave}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function RescheduleForm({ d, appointmentId, version, branches, branchId, tomorrow, doctors }: { d: CrmDict; appointmentId: string; version: number; branches: Opt[]; branchId: string; tomorrow: string; doctors: string[] }) {
  const [open, setOpen] = useState(false);
  const [newId] = useState(newMutationId);
  const [ref, setRef] = useState("");
  const [date, setDate] = useState(tomorrow);
  const [time, setTime] = useState("");
  const [doctor, setDoctor] = useState("");
  const [branch, setBranch] = useState(branchId);
  const { pending, run, errorEl } = useAction();
  return (
    <span className="crm-field">
      <span>
        <Toggle label={d.reschedule} open={open} onClick={() => setOpen(!open)} />
      </span>
      {open ? (
        <span className="crm-panel">
          <span className="crm-row">
            <label className="crm-field">
              <span>{d.clinicyRef}</span>
              <input dir="ltr" value={ref} onChange={(e) => setRef(e.target.value)} />
            </label>
            <label className="crm-field">
              <span>{d.date}</span>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="crm-field">
              <span>{d.time}</span>
              <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
            </label>
            <label className="crm-field">
              <span>{d.doctor}</span>
              <input value={doctor} maxLength={120} list={`crm-doctors-${appointmentId}`} onChange={(e) => setDoctor(e.target.value)} />
              <datalist id={`crm-doctors-${appointmentId}`}>
                {doctors.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
            </label>
            <Select label={d.branch} value={branch} onChange={setBranch} items={branches} />
          </span>
          {errorEl}
          <span>
            <button
              type="button"
              disabled={pending}
              onClick={() => run(() => rescheduleAction({ id: appointmentId, expectedVersion: version, newId, clinicyRef: ref, date, time, doctorName: doctor || null, branchId: branch }), () => setOpen(false))}
            >
              {d.save}
            </button>
          </span>
        </span>
      ) : null}
    </span>
  );
}
