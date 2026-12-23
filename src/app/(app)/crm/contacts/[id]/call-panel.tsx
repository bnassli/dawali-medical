"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { newMutationId } from "@/modules/clinical/autosave-client";
import { CALL_OUTCOMES, QUICK_BOOKING_TIMES, type CallOutcome } from "@/modules/crm/constants";
import { fillCrm, type CrmDict, type CrmDictKey } from "@/modules/crm/i18n";
import { logCallAction } from "../../actions";
import { showCrmToast } from "../../_ui/toast";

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

const DEFAULT_FOLLOW_UP: Partial<Record<CallOutcome, string>> = { no_answer: "in2h", busy: "in1h", interested: "tomorrowNoon" };

/** The call-again choices each outcome offers (plus "exact time"), as in the prototype. */
const FOLLOW_UP_KEYS: Partial<Record<CallOutcome, string[]>> = {
  no_answer: ["in2h", "tomorrowNoon", "tomorrowEve"],
  busy: ["in1h", "in2h", "tonight"],
  interested: ["tomorrowNoon", "in3days", "inWeek"],
  booked: ["tomorrowNoon", "in3days"],
};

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
  today,
  tomorrow,
  dayAfter,
  doctors,
  doctorList,
  defaultDirection = "outbound",
  noAnswerStreak,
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
  today: string;
  tomorrow: string;
  dayAfter: string;
  /** Doctor names used on recent bookings, offered as one-tap choices. */
  doctors: string[];
  /** The clinic's doctors (crm_options list "doctor"): id is the name stored on the booking. */
  doctorList: Opt[];
  /** "inbound" when the card was opened from the incoming-call button. */
  defaultDirection?: "inbound" | "outbound";
  /** Unanswered calls in a row on this inquiry so far. */
  noAnswerStreak: number;
  retryDate: string;
}) {
  const router = useRouter();
  const [callId, setCallId] = useState(newMutationId);
  const [apptId, setApptId] = useState(newMutationId);
  // Whether the person called us or we called them: inbound when the card was opened from the
  // incoming-call button, otherwise outbound; staff can change it each time.
  const [direction, setDirection] = useState<"inbound" | "outbound">(defaultDirection);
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
    setDirection(defaultDirection);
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
        direction,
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
      setResult({ ok: r.ok, text: r.ok && outcome === "no_answer" ? fillCrm(d.noAnswerSaved, { n: noAnswerStreak + 1 }) : r.message });
      if (r.ok) {
        showCrmToast(outcome === "no_answer" ? fillCrm(d.noAnswerSaved, { n: noAnswerStreak + 1 }) : r.message);
        reset();
        router.refresh();
      }
    });
  }

  const keys = (outcome && FOLLOW_UP_KEYS[outcome]) || presets.map((p) => p.key);
  const followChips: Opt[] = [
    { id: "none", label: d.noFollowUp },
    ...presets.filter((p) => keys.includes(p.key)).map((p) => ({ id: p.key, label: p.label })),
    { id: "custom", label: d.exactTime },
  ];
  const dayChips: Opt[] = [
    { id: today, label: d.dayToday },
    { id: tomorrow, label: d.dayTomorrow },
    { id: dayAfter, label: d.dayAfter },
  ];
  const lost = outcome === "not_interested" || outcome === "wrong_number";

  return (
    <div className="crm-field">
      <h3 style={{ margin: 0 }}>{d.outcome}</h3>
      <span className="crm-muted crm-small">{d.outcomeHint}</span>
      {noAnswerStreak > 0 ? <span className="crm-badge t-peach" style={{ marginInlineStart: 0, alignSelf: "flex-start" }}>{fillCrm(d.attempts, { n: noAnswerStreak })}</span> : null}
      <Chips
        label={d.callsDirection}
        items={[
          { id: "inbound", label: d.dirInboundLong },
          { id: "outbound", label: d.dirOutboundLong },
        ]}
        value={direction}
        onChange={(v) => setDirection(v as "inbound" | "outbound")}
      />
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
              <label className="crm-field" style={{ maxWidth: 280 }}>
                <span>{d.clinicyRef}</span>
                <input dir="ltr" required value={ref} maxLength={60} onChange={(e) => setRef(e.target.value)} />
              </label>
              <Chips label={d.date} items={dayChips} value={date} onChange={setDate} />
              <label className="crm-field" style={{ maxWidth: 220 }}>
                <span>{d.otherDay}</span>
                <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
              </label>
              <Chips label={d.time} items={QUICK_BOOKING_TIMES.map((t) => ({ id: t, label: t }))} value={time} onChange={setTime} />
              <label className="crm-field" style={{ maxWidth: 220 }}>
                <span>{d.otherTime}</span>
                <input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
              {doctorList.length > 0 ? <Chips label={d.list_doctor} items={doctorList} value={doctor} onChange={setDoctor} /> : null}
              {doctors.length > 0 ? <Chips label={d.recentDoctors} items={doctors.map((n) => ({ id: n, label: n }))} value={doctor} onChange={setDoctor} /> : null}
              <label className="crm-field" style={{ maxWidth: 320 }}>
                <span>{d.doctor}</span>
                <input value={doctor} maxLength={120} onChange={(e) => setDoctor(e.target.value)} />
              </label>
              <Chips label={d.branch} items={branches} value={bookBranch} onChange={setBookBranch} />
            </>
          ) : null}
          <label className="crm-field">
            <span>{outcome === "referred" ? d.referralNote : d.note}</span>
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
