// The demo's steps, as a tracker: send a lead, (on Require approval) approve its day-0 message, skip ahead two days,
// reply as the lead. The current step carries
// its own button, so the next thing to press is always in one place; finished steps are checked. "Start over" clears the
// board and sits apart from the steps.
import { Check, CheckCheck, FastForward, MessageSquareReply, RotateCcw } from "lucide-react";

export type StepsState = { sent: boolean; approved: boolean; skipped: boolean; replied: boolean };

export function Steps({ state, canReset, approval, approveName, onApprove, replyName, dueDay, onApproveDue, waiting, stoppedByReply, nextDay, busy, onSkip, onSkipNext, onReply, onReset }: {
  /** Start over has something to undo: a lead on the board, or rules or a send mode that differ from the start. */
  canReset: boolean;
  /** Require approval is on: a step to approve the day-0 message comes before skipping ahead. */
  approval: boolean; approveName: string | null; onApprove: () => void;
  /** A later message of theirs whose day has come and that waits for approval (null: none). */
  dueDay: number | null; onApproveDue: () => void;
  /** `waiting`: a lead who hasn't replied has a follow-up still to go, so skipping ahead sends something. */
  /** `stoppedByReply`: a reply stopped follow-ups that hadn't gone out yet. */
  state: StepsState; replyName: string | null; waiting: boolean; stoppedByReply: boolean; busy: boolean;
  /** The next follow-up day for the lead being replied as (null: none left): its own skip button goes right there. */
  nextDay: number | null; onSkipNext: () => void;
  onSkip: () => void; onReply: () => void; onReset: () => void;
}) {
  type Item = { key: "send" | "approve" | "skip" | "reply"; label: string; hint: string; done: boolean };
  const items: Item[] = [
    { key: "send", label: "Send a lead", hint: "Pick a sample below and send it.", done: state.sent },
    ...(approval ? [{ key: "approve" as const, label: "Approve the day 0 message", hint: "Read what the AI wrote on the lead's card.", done: state.approved }] : []),
    { key: "skip", label: "Skip ahead 2 days", hint: approval ? "The day 2 message then asks for your approval." : "See the day-2 follow-up go out.", done: state.skipped },
    { key: "reply", label: replyName ? `Reply as ${replyName}` : "Reply as the lead", hint: "Their remaining follow-ups stop.", done: state.replied },
  ];
  const current = items.findIndex((it) => !it.done); // -1: all done
  return (
    <div className="mt-4 flex flex-wrap items-start gap-x-6 gap-y-3 border-y border-line py-3 sm:mt-5">
      <ol className="flex min-w-0 flex-1 gap-x-4 gap-y-3 max-sm:basis-full sm:flex-wrap sm:gap-x-6" aria-label="Demo steps">
        {items.map((it, i) => {
          const state = it.done ? "done" : i === current ? "current" : "todo";
          return (
            <li key={i} className={`flex min-w-0 items-start gap-2.5 ${state === "current" ? "max-sm:flex-1" : ""}`} data-step-state={state} aria-current={state === "current" ? "step" : undefined}>
              <span aria-hidden className={`mt-0.5 grid size-6 shrink-0 place-items-center rounded-full border-2 text-xs font-bold ${
                state === "done" ? "border-route-lit bg-route-lit text-ink" : state === "current" ? "border-amber text-on-ink" : "border-[var(--route-idle)] text-muted"
              }`}>
                {state === "done" ? <Check size={14} strokeWidth={3} /> : i + 1}
              </span>
              <div className="min-w-0">
                <p className={`text-sm font-semibold leading-6 ${state === "todo" ? "text-muted" : "text-on-ink"} ${state === "current" ? "" : "max-sm:sr-only"}`}>
                  {it.label}{state === "done" && <span className="sr-only"> (done)</span>}
                </p>
                {state === "current" && it.key === "send" && <p className="text-xs text-muted max-sm:hidden">{it.hint}</p>}
                {state === "current" && it.key === "approve" && (
                  approveName ? (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <button type="button" className="btn btn-primary btn-sm" onClick={onApprove} disabled={busy} aria-label={`Approve ${approveName}'s day 0 message`}>
                        <CheckCheck size={16} aria-hidden /> Approve
                      </button>
                      <span className="text-xs text-muted max-sm:hidden">or edit it on the card</span>
                    </div>
                  ) : <p className="text-xs text-muted max-sm:hidden">{it.hint}</p>
                )}
                {state === "current" && it.key === "skip" && (
                  <button type="button" className="btn btn-primary btn-sm mt-1.5" onClick={onSkip} disabled={busy}>
                    <FastForward size={16} aria-hidden /> Skip ahead 2 days
                  </button>
                )}
                {state === "current" && it.key === "reply" && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <button type="button" className="btn btn-primary btn-sm" onClick={onReply} disabled={busy || !replyName}>
                      <MessageSquareReply size={16} aria-hidden /> Reply as {replyName ?? "the lead"}
                    </button>
                    {/* Not forced to reply now: they can approve the message that is due, then go on to day 5. */}
                    {dueDay !== null && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={onApproveDue} disabled={busy}>
                        <CheckCheck size={16} aria-hidden /> Approve day {dueDay}
                      </button>
                    )}
                    {dueDay === null && nextDay !== null && (
                      <button type="button" className="btn btn-quiet btn-sm" onClick={onSkipNext} disabled={busy}>
                        <FastForward size={16} aria-hidden /> Skip ahead to day {nextDay}
                      </button>
                    )}
                  </div>
                )}
                {state === "todo" && <p className="text-xs text-muted max-sm:hidden">{it.hint}</p>}
              </div>
            </li>
          );
        })}
      </ol>
      {current === -1 && (
        <p className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          All steps done. {stoppedByReply
            ? "The reply stopped the follow-ups that hadn't gone out yet."
            : "Every follow-up had gone out before the reply, so there was nothing left to stop."}{" "}
          {waiting
            ? <>Another lead still has follow-ups to go.
                <button type="button" className="btn btn-quiet btn-sm" onClick={onSkip} disabled={busy}><FastForward size={16} aria-hidden /> Skip ahead 2 days</button></>
            : "Send another sample to run it again."}
        </p>
      )}
      <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={onReset} disabled={busy || !canReset}>
        <RotateCcw size={16} aria-hidden /> Start over
      </button>
    </div>
  );
}
