// The pipeline rail: the six steps of one message, each with its real time. Steps arrive one at a time, at least
// 250 ms apart (the page decides how many are shown), so a fast run still reads as a sequence.
import type { Step, Tier } from "./types";
import { duration, STEPS } from "./format";

const SKIP_REASON: Record<string, string> = { notify: "Not hot", schedule: "Already in sequence", dedupe: "Spam", crm: "Spam" };

export function Rail({ steps, shown, tier }: { steps: Step[]; shown: number; tier: Tier | null }) {
  const by = new Map(steps.map((s) => [s.step, s]));
  return (
    <ol className="grid grid-cols-3 gap-x-2 gap-y-3 sm:grid-cols-6" aria-label="Pipeline steps">
      {STEPS.map(({ step, label }, i) => {
        const s = by.get(step);
        const visible = i < shown;
        const state = visible ? (s?.state ?? "pending") : i === shown && s && s.state !== "pending" ? "running" : "pending";
        const note =
          state === "done" ? duration(s!.startedAt, s!.doneAt)
          : state === "skipped" ? (tier === "spam" ? "Spam" : SKIP_REASON[step] ?? "Skipped")
          : state === "failed" ? `Failed, retrying`
          : state === "running" ? "Working"
          : "Waiting";
        return (
          <li key={step} className="rail-step min-w-0" data-state={state}>
            <div className="flex items-baseline justify-between gap-1">
              <span className={`truncate text-xs font-medium ${state === "pending" ? "text-faint" : "text-text"}`}>{label}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-2">
              <div
                className={`rail-bar h-full rounded-full ${
                  state === "done" ? "bg-accent"
                  : state === "skipped" ? "bg-line-strong"
                  : state === "failed" ? "bg-danger"
                  : state === "running" ? "w-1/3 bg-accent/40"
                  : "w-0"
                }`}
              />
            </div>
            <span className={`tabular mt-1 block truncate text-xs ${state === "failed" ? "text-danger" : "text-faint"}`}>{note}</span>
          </li>
        );
      })}
    </ol>
  );
}
