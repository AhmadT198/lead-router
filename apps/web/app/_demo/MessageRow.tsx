// One message of a lead, for reading: what they wrote, why it got its score, and in one sentence what was done with it.
// The six steps with their times are proof for whoever wants it, one click in.
import { useContext } from "react";
import { Check, LoaderCircle, Minus, TriangleAlert } from "lucide-react";
import type { Message, Step, StepName } from "./types";
import { CHANNEL_NAME, clockTime, stepTime, STEPS, unscored } from "./format";
import { onStepsToggle } from "./follow-card";
import { fmtMs, LIVE_CALL, STAND_IN_NOTE, StandIns } from "./stand-ins";

export const MATCHED_BY: Record<string, string> = { email: "same email", phone: "same phone", fuzzy: "same name and company" };
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/** What was done with a message, in plain words: only what its steps say happened. */
export function outcome(m: Message, shown: number, o: { synced: boolean; recordOnly: boolean }): { state: "running" | "failed" | "done"; text: string } {
  const by = new Map(m.steps.map((s) => [s.step, s]));
  const state = (s: StepName) => by.get(s)?.state;
  const failed = STEPS.findIndex(({ step }, i) => i < shown && state(step) === "failed");
  if (failed >= 0) return { state: "failed", text: `${STEPS[failed]!.label} failed, retrying.` };
  if (shown < STEPS.length) return { state: "running", text: `Step ${shown + 1} of ${STEPS.length}: ${STEPS[shown]!.label}…` };
  if (m.lead?.tier === "spam") return { state: "done", text: "Filtered as spam: it only got its row in the Sheet." };
  const joined = m.lead?.merged ? `Added to this card (${MATCHED_BY[m.lead.mergedBy ?? ""] ?? "same person"}). ` : "";
  const saved = o.recordOnly ? "Recorded for HubSpot and the Sheet." : o.synced ? "Saved to HubSpot and the Sheet." : "Saved to the Sheet, and to HubSpot with its next batch.";
  const slack = state("notify") === "done" ? (o.recordOnly ? "Slack alert recorded." : "Slack alerted.") : "Not hot, so no Slack alert.";
  const drafts = state("schedule") === "done" ? "Three follow-ups written." : "No new follow-ups.";
  return { state: "done", text: `${joined}${saved} ${slack} ${drafts}` };
}

export function MessageRow({ m, shown, label, synced = false, recordOnly = false }: { m: Message; shown: number; label: string; synced?: boolean; recordOnly?: boolean }) {
  const l = m.lead;
  const did = outcome(m, shown, { synced, recordOnly });
  return (
    <li className="arrive border-line [&+li]:border-t [&+li]:pt-5">
      <p className="text-sm text-muted">
        <span className="font-semibold text-text">{label}</span> · {CHANNEL_NAME[m.channel]} · <time className="tabular" dateTime={m.receivedAt}>{clockTime(m.receivedAt)}</time>
      </p>
      <blockquote className="mt-1 max-w-[85ch] text-pretty break-words text-[1.125rem] leading-[1.45]" dir="auto">{m.body}</blockquote>
      {l?.reason && shown >= 1 && (
        <p className="mt-2.5 max-w-[75ch] text-[0.9375rem] text-muted"><span className="font-semibold text-text">{unscored(l) ? "The AI’s note:" : "Why this score:"}</span> {l.reason}</p>
      )}
      <details className="group/steps mt-2.5" onToggle={onStepsToggle}>
        <summary data-outcome={did.state} className="flex cursor-pointer list-none items-start gap-2.5 text-[0.9375rem] [&::-webkit-details-marker]:hidden">
          {did.state === "done" ? <Check size={16} aria-hidden className="mt-1 shrink-0 text-good" />
            : did.state === "failed" ? <TriangleAlert size={16} aria-hidden className="mt-1 shrink-0 text-danger" />
            : <LoaderCircle size={16} aria-hidden className="mt-1 shrink-0 text-muted motion-safe:animate-spin" />}
          <span className="min-w-0">
            {did.text}{" "}
            <span className="inline-block font-semibold text-accent-text underline underline-offset-[3px]"><span className="group-open/steps:hidden">See</span><span className="hidden group-open/steps:inline">Hide</span> the 6 steps</span>
          </span>
        </summary>
        <StepList m={m} shown={shown} />
      </details>
    </li>
  );
}

function StepList({ m, shown }: { m: Message; shown: number }) {
  const standIns = useContext(StandIns);
  const by = new Map(m.steps.map((s) => [s.step, s]));
  const spam = m.lead?.tier === "spam";
  const time = (s: Step) => (standIns.has(s.step) ? (LIVE_CALL[s.step] ? fmtMs(LIVE_CALL[s.step]!.ms) : STAND_IN_NOTE) : stepTime(s));
  const rows = STEPS.map(({ step, label }, i) => {
    const s = by.get(step);
    const state = i < shown ? (s?.state ?? "pending") : i === shown && s && s.state !== "pending" ? "running" : "pending";
    const note = state === "done" ? time(s!) + (step === "dedupe" && m.lead?.merged ? ` · ${MATCHED_BY[m.lead.mergedBy ?? ""] ?? "same person"}` : "")
      : state === "skipped" ? (spam ? "Skipped, spam" : step === "notify" ? "Not hot, no alert" : step === "schedule" ? "None new, same person" : "Skipped")
      : state === "failed" ? "Failed, retrying" : state === "running" ? "Working…" : "Waiting";
    return { step, label, state, note, s };
  });
  // Where the times come from, said once: some are a recorded real call's, not this message's own.
  const done = rows.filter((r) => r.state === "done");
  const calls = done.filter((r) => standIns.has(r.step) && LIVE_CALL[r.step]).map((r) => r.label);
  const model = done.filter((r) => !standIns.has(r.step) && r.s!.liveMs != null).map((r) => r.label);
  return (
    <div className="ml-[26px] mt-3 max-w-[27rem]">
      <ol className="space-y-1.5 text-[0.9375rem] leading-snug" aria-label="Pipeline steps">
        {rows.map(({ step, label, state, note }) => (
          <li key={step} data-state={state} className="grid grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-x-2.5">
            {state === "done" ? <Check size={16} aria-hidden className="text-good" />
              : state === "failed" ? <TriangleAlert size={16} aria-hidden className="text-danger" />
              : state === "running" ? <LoaderCircle size={16} aria-hidden className="text-muted motion-safe:animate-spin" />
              : <Minus size={16} aria-hidden className="text-faint" />}
            <span className={state === "done" || state === "failed" ? "" : "text-muted"}>{label}</span>
            <span className={`tabular text-right text-sm ${state === "failed" ? "text-danger" : "text-muted"}`}>{note}</span>
          </li>
        ))}
      </ol>
      {(calls.length > 0 || model.length > 0) && (
        <p className="mt-2.5 text-[0.8125rem] leading-snug text-muted">
          {[calls.length && `${and(calls)}: the usual time of a live call.`, model.length && `${and(model)}: the live AI model’s time.`].filter(Boolean).join(" ")}
        </p>
      )}
    </div>
  );
}
