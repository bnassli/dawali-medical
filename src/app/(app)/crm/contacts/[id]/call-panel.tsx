"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { newMutationId } from "@/modules/clinical/autosave-client";
import { CALL_OUTCOMES, type CallOutcome } from "@/modules/crm/constants";
import type { CrmDict, CrmDictKey } from "@/modules/crm/i18n";
import { logCallAction } from "../../actions";

export interface Opt {
  id: string;
  label: string;
}
export interface Preset {
  key: string;
  label: string;
  date: string;
  time: string;
}

const DEFAULT_FOLLOW_UP: Partial<Record<CallOutcome, string>> = { no_answer: "in2h", busy: "in2h", interested: "tomorrowNoon" };

function Chips({ items, value, onChange, label }: { items: Opt[]; value: string | null; onChange: (id: string) => void; label: string }) {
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

/**
 * C1 (ADR-046): log the call — one tap for the outcome, then only the details that
 * outcome needs, and when to call again. Saving is one call row; a repeated submit
 * is not a second call.
 */
export function CallPanel({
  d,
  contactId,
  inquiryId,
  taskId,
  branchId,
  branches,
  topics,
  lostReasons,
  wrongReasons,
  referralKinds,
  presets,
  tomorrow,
  retryDate,
}: {
  d: CrmDict;
  contactId: string;
  inquiryId: string | null;
  taskId: string | null;
  branchId: string;
  branches: Opt[];
  topics: Opt[];
  lostReasons: Opt[];
  wrongReasons: Opt[];
  referralKinds: Opt[];
  presets: Preset[];
  tomorrow: string;
  retryDate: string;
}) {
  const router = useRouter();
  const [callId, setCallId] = useState(newMutationId);
  const [apptId, setApptId] = useState(newMutationId);
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [need, setNeed] = useState("");
  const [bestTime, setBestTime] = useState("");
  const [topicId, setTopic] = useState<string | null>(null);
  const [reasonId, setReason] = useState<string | null>(null);
  const [retry, setRetry] = useState(false);
  const [referralKindId, setKind] = useState<string | null>(null);
  const [team, setTeam] = useState<"doctor" | "supervisor" | null>(null);
  const [note, setNote] = useState("");
  const [ref, setRef] = useState("");
  const [date, setDate] = useState(tomorrow);
  const [time, setTime] = useState("");
  const [doctor, setDoctor] = useState("");
  const [bookBranch, setBookBranch] = useState(branchId);
  const [follow, setFollow] = useState<string>("none");
  const [fDate, setFDate] = useState(tomorrow);
  const [fTime, setFTime] = useState("12:00");
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, start] = useTransition();

  function pick(o: CallOutcome) {
    setOutcome(o);
    setReason(null);
    setResult(null);
    setFollow(DEFAULT_FOLLOW_UP[o] ?? "none");
  }

  function reset() {
    setCallId(newMutationId());
    setApptId(newMutationId());
    setOutcome(null);
    setNeed("");
    setBestTime("");
    setTopic(null);
    setReason(null);
    setRetry(false);
    setKind(null);
    setTeam(null);
    setNote("");
    setRef("");
    setTime("");
    setDoctor("");
    setFollow("none");
  }

  function save() {
    if (!outcome) return;
    const preset = presets.find((p) => p.key === follow);
    const followUp = follow === "custom" ? { date: fDate, time: fTime, reason: need || bestTime || null } : preset ? { date: preset.date, time: preset.time, reason: need || bestTime || null } : null;
    start(async () => {
      const r = await logCallAction({
        id: callId,
        contactId,
        inquiryId,
        taskId,
        direction: "outbound",
        outcome,
        note: note || null,
        need: need || null,
        bestTime: bestTime || null,
        topicId,
        reasonId,
        retryOn: retry ? retryDate : null,
        referralKindId,
        team,
        booking: outcome === "booked" ? { appointmentId: apptId, clinicyRef: ref, date, time, doctorName: doctor || null, branchId: bookBranch } : null,
        followUp,
      });
      setResult({ ok: r.ok, text: r.message });
      if (r.ok) {
        reset();
        router.refresh();
      }
    });
  }

  const followChips: Opt[] = [{ id: "none", label: d.noFollowUp }, ...presets.map((p) => ({ id: p.key, label: p.label })), { id: "custom", label: d.exactTime }];
  const lost = outcome === "not_interested" || outcome === "wrong_number";

  return (
    <div className="crm-field">
      <h3 style={{ margin: 0 }}>{d.outcome}</h3>
      <span className="crm-muted crm-small">{d.outcomeHint}</span>
      <div className="crm-outcomes" role="group" aria-label={d.outcome}>
        {CALL_OUTCOMES.map((o) => (
          <button key={o} type="button" className="crm-outcome" aria-pressed={outcome === o} onClick={() => pick(o)}>
            {d[`out_${o}` as CrmDictKey]}
          </button>
        ))}
      </div>

      {outcome ? (
        <div className="crm-panel lav">
          {outcome === "interested" ? (
            <div className="crm-row">
              <label className="crm-field" style={{ flex: "2 1 220px" }}>
                <span>{d.need}</span>
                <input value={need} maxLength={200} onChange={(e) => setNeed(e.target.value)} />
              </label>
              <label className="crm-field" style={{ flex: "1 1 160px" }}>
                <span>{d.bestTime}</span>
                <input value={bestTime} maxLength={100} onChange={(e) => setBestTime(e.target.value)} />
              </label>
            </div>
          ) : null}
          {outcome === "answered" ? <Chips label={d.topic} items={topics} value={topicId} onChange={setTopic} /> : null}
          {lost ? (
            <>
              <Chips label={d.reason} items={outcome === "wrong_number" ? wrongReasons : lostReasons} value={reasonId} onChange={setReason} />
              {outcome === "not_interested" ? (
                <label className="crm-row" style={{ alignItems: "center" }}>
                  <input type="checkbox" checked={retry} onChange={(e) => setRetry(e.target.checked)} style={{ minHeight: 20, width: 20 }} />
                  <span>{d.retryIn3}</span>
                </label>
              ) : null}
            </>
          ) : null}
          {outcome === "referred" ? (
            <>
              <Chips label={d.referralKind} items={referralKinds} value={referralKindId} onChange={setKind} />
              <Chips
                label={d.toTeam}
                items={[
                  { id: "doctor", label: d.team_doctor },
                  { id: "supervisor", label: d.team_supervisor },
                ]}
                value={team}
                onChange={(v) => setTeam(v as "doctor" | "supervisor")}
              />
            </>
          ) : null}
          {outcome === "booked" ? (
            <>
              <strong>{d.bookingTitle}</strong>
              <div className="crm-row">
                <label className="crm-field" style={{ flex: "1 1 160px" }}>
                  <span>{d.clinicyRef}</span>
                  <input dir="ltr" required value={ref} maxLength={60} onChange={(e) => setRef(e.target.value)} />
                </label>
                <label className="crm-field">
                  <span>{d.date}</span>
                  <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
                </label>
                <label className="crm-field">
                  <span>{d.time}</span>
                  <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
                </label>
                <label className="crm-field" style={{ flex: "1 1 160px" }}>
                  <span>{d.doctor}</span>
                  <input value={doctor} maxLength={120} onChange={(e) => setDoctor(e.target.value)} />
                </label>
              </div>
              <Chips label={d.branch} items={branches} value={bookBranch} onChange={setBookBranch} />
            </>
          ) : null}
          <label className="crm-field">
            <span>{d.note}</span>
            <textarea value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
          </label>
          {outcome !== "answered" && !lost && outcome !== "referred" ? (
            <>
              <Chips label={d.followUp} items={followChips} value={follow} onChange={setFollow} />
              {follow === "custom" ? (
                <div className="crm-row">
                  <label className="crm-field">
                    <span>{d.date}</span>
                    <input type="date" value={fDate} onChange={(e) => setFDate(e.target.value)} />
                  </label>
                  <label className="crm-field">
                    <span>{d.time}</span>
                    <input type="time" value={fTime} onChange={(e) => setFTime(e.target.value)} />
                  </label>
                </div>
              ) : null}
            </>
          ) : null}
          <div>
            <button type="button" disabled={pending} onClick={save}>
              {d.saveCall}
            </button>
          </div>
        </div>
      ) : null}
      {result ? (
        <p role={result.ok ? "status" : "alert"} className={`crm-msg ${result.ok ? "ok" : "bad"}`}>
          {result.text}
        </p>
      ) : null}
    </div>
  );
}
