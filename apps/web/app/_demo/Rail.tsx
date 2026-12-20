// The mini route on each message of a docket: the six stations of that message, each with its real time. Steps
// arrive one at a time, at least 250 ms apart (the page decides how many are shown), so a fast run still reads as a
// sequence. Same order and wording as the big route above the board.
import type { Step, Tier } from "./types";
import { useContext } from "react";
import { LIVE_TIME, stepTime, STEPS } from "./format";
import { fmtMs, LIVE_CALL, STAND_IN_NOTE, StandIns } from "./stand-ins";

const SKIP_REASON: Record<string, string> = { notify: "Not hot", schedule: "None new: same person", dedupe: "Spam", crm: "Spam" };

export function Rail({ steps, shown, tier }: { steps: Step[]; shown: number; tier: Tier | null }) {
  const by = new Map(steps.map((s) => [s.step, s]));
  const standIns = useContext(StandIns);
  return (
    <ol className="grid grid-cols-3 gap-x-1 gap-y-3 sm:grid-cols-6" aria-label="Pipeline steps">
      {STEPS.map(({ step, label }, i) => {
        const s = by.get(step);
        const visible = i < shown;
        const state = visible ? (s?.state ?? "pending") : i === shown && s && s.state !== "pending" ? "running" : "pending";
        const note =
          state === "done" ? (standIns.has(step) ? (LIVE_CALL[step] ? `${fmtMs(LIVE_CALL[step].ms)} live` : "stand-in") : stepTime(s!))
          : state === "skipped" ? (tier === "spam" ? "Spam" : SKIP_REASON[step] ?? "Skipped")
          : state === "failed" ? `Failed, retrying`
          : state === "running" ? "Working…"
          : "Waiting";
        return (
          <li key={step} className="rail-step min-w-0" data-state={state}>
            <div className="flex items-center gap-1">
              <span aria-hidden className={`block size-2 shrink-0 rounded-full ${
                state === "done" ? "bg-accent" : state === "failed" ? "bg-danger" : state === "running" ? "route-now bg-signal" : "bg-line-strong"
              }`} />
              <div className="h-[2px] flex-1 overflow-hidden bg-surface-2">
                <div className={`rail-bar h-full ${state === "done" ? "bg-accent" : state === "skipped" ? "bg-line-strong" : state === "failed" ? "bg-danger" : "w-0"}`} />
              </div>
            </div>
            <span className={`mt-1.5 block truncate text-xs font-semibold ${state === "pending" ? "text-faint" : "text-text"}`}>{label}</span>
            <span title={state === "done" ? (standIns.has(step) ? (LIVE_CALL[step]?.label ?? STAND_IN_NOTE) : s!.liveMs != null ? LIVE_TIME : undefined) : undefined} className={`block truncate text-xs ${state === "done" ? "num text-muted" : state === "failed" ? "text-danger" : "text-faint"}`}>{note}{state === "done" && !standIns.has(step) && s!.liveMs != null && <span className="font-sans"> live</span>}</span>
          </li>
        );
      })}
    </ol>
  );
}
