// The demo's steps, as progress: send a lead, (on Require approval) approve its day-0 message, skip ahead two days,
// reply as the lead. After "Send a lead" every button is on the lead's card (NextStep.tsx); this shows where you are and
// takes you there. "Start over" clears the board and sits apart from the steps.
import { ArrowDown, Check, RotateCcw } from "lucide-react";

export type StepsState = { sent: boolean; approved: boolean; skipped: boolean; replied: boolean };
export type StepKey = "send" | "approve" | "skip" | "reply";

/** The steps in order, and the one to do now (-1: all done). */
export function progress(state: StepsState, approval: boolean): { keys: StepKey[]; current: number } {
  const done: Record<StepKey, boolean> = { send: state.sent, approve: state.approved, skip: state.skipped, reply: state.replied };
  const keys = (["send", "approve", "skip", "reply"] as const).filter((k) => k !== "approve" || approval);
  return { keys, current: keys.findIndex((k) => !done[k]) };
}

export function Steps({ state, canReset, approval, replyName, busy, onGo, onReset }: {
  state: StepsState;
  /** Start over has something to undo: a lead on the board, or rules or a send mode that differ from the start. */
  canReset: boolean;
  /** Require approval is on: a step to approve the day-0 message comes before skipping ahead. */
  approval: boolean; replyName: string | null; busy: boolean;
  /** To the lead's card, where the current step's button is (null: its card isn't ready yet). */
  onGo: (() => void) | null; onReset: () => void;
}) {
  const { keys, current } = progress(state, approval);
  const TEXT: Record<StepKey, { label: string; hint: string }> = {
    send: { label: "Send a lead", hint: "Pick a sample below and send it." },
    approve: { label: "Approve the day 0 message", hint: "Read what the AI wrote on the lead's card." },
    skip: { label: "Skip ahead 2 days", hint: approval ? "The day 2 message then asks for your approval." : "See the day-2 follow-up go out." },
    reply: { label: replyName ? `Reply as ${replyName}` : "Reply as the lead", hint: "Their remaining follow-ups stop." },
  };
  return (
    <div className="mt-4 flex flex-wrap items-start gap-x-6 gap-y-3 border-y border-line py-3 sm:mt-5">
      <ol className="flex min-w-0 flex-1 gap-x-4 gap-y-3 max-sm:basis-full sm:flex-wrap sm:gap-x-6" aria-label="Demo steps">
        {keys.map((key, i) => {
          const at = current === -1 || i < current || (i > current && state[key === "send" ? "sent" : key === "approve" ? "approved" : key === "skip" ? "skipped" : "replied"]) ? "done" : i === current ? "current" : "todo";
          return (
            <li key={key} className={`flex min-w-0 items-start gap-2.5 ${at === "current" ? "max-sm:flex-1" : ""}`} data-step-state={at} aria-current={at === "current" ? "step" : undefined}>
              <span aria-hidden className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border-2 text-xs font-bold ${
                at === "done" ? "border-route-lit bg-route-lit text-ink" : at === "current" ? "border-amber text-on-ink" : "border-[var(--route-idle)] text-muted"
              }`}>
                {at === "done" ? <Check size={14} strokeWidth={3} /> : i + 1}
              </span>
              <div className="min-w-0">
                <p className={`text-sm font-semibold leading-6 ${at === "todo" ? "text-muted" : "text-on-ink"} ${at === "current" ? "" : "max-sm:sr-only"}`}>
                  {TEXT[key].label}{at === "done" && <span className="sr-only"> (done)</span>}
                </p>
                {at !== "done" && <p className="text-xs text-muted max-sm:hidden">{TEXT[key].hint}</p>}
                {at === "current" && key !== "send" && onGo && (
                  <button type="button" className="-ml-1 mt-0.5 inline-flex min-h-[32px] items-center gap-1.5 rounded-control px-1 text-sm font-semibold text-accent underline underline-offset-4" onClick={onGo}>
                    On the lead&apos;s card <ArrowDown size={15} aria-hidden />
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {current === -1 && <p className="basis-full text-sm text-muted">All steps done. Send another sample to run it again.</p>}
      <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={onReset} disabled={busy || !canReset}>
        <RotateCcw size={16} aria-hidden /> Start over
      </button>
    </div>
  );
}
