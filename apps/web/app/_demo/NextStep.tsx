// What to do next in the demo, on the lead's own card: the button is always beside what it changes, so nobody has to
// go back up to the tracker. These play the demo (time passing, the lead answering); Approve, Edit and Reject are the product.
import { FastForward, LoaderCircle, MessageSquareReply, Send } from "lucide-react";

export type Next =
  | { kind: "approve" }
  | { kind: "skip" }
  /** `dueDay`: a later message waits for approval above. `nextDay`: the next one still to come. */
  | { kind: "reply"; dueDay: number | null; nextDay: number | null }
  | { kind: "answering" }
  /** `stopped`: the reply came before the last message had gone out. */
  | { kind: "finished"; stopped: boolean };
export type NextActions = { onSkip: () => void; onSkipNext: () => void; onAgain: () => void };

export function NextStep({ next, place, name, canReply, busy, onReply, onSkip, onSkipNext, onAgain }: NextActions & {
  next: Next; place: string | null; name: string; canReply: boolean; busy: boolean; onReply: () => void;
}) {
  const reply = (main: boolean) => canReply && (
    <button key="reply" type="button" className={`btn btn-sm ${main ? "btn-primary" : "btn-secondary"}`} onClick={onReply} disabled={busy}>
      <MessageSquareReply size={16} aria-hidden /> Reply as {name}
    </button>
  );
  const again = <button type="button" className="btn btn-primary btn-sm" onClick={onAgain}><Send size={16} aria-hidden /> Send another lead</button>;
  const stuck = next.kind === "reply" && !canReply && next.dueDay === null && next.nextDay === null; // every message was rejected
  const text = next.kind === "approve" ? "Approve the message above to send it."
    : next.kind === "skip" ? (canReply ? "Let two days pass without an answer or let them answer." : "Let two days pass, to the next message.")
    : next.kind === "answering" ? "Their message is going through the same six steps."
    : next.kind === "finished" ? (next.stopped ? "That's the whole demo. They answered, so no more follow-ups will be sent." : "That's the whole demo. They answered after the last follow-up.")
    : stuck ? "Nothing was sent to them, so there is nothing to answer."
    : next.dueDay !== null ? `Approve the day ${next.dueDay} message above to send it.`
    : next.nextDay !== null ? `Let them answer, or wait for day ${next.nextDay}.`
    : "Let them answer.";
  return (
    <div data-next={next.kind} role="group" aria-label={`Next step for ${name}`} className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 rounded-control bg-surface-2 px-3.5 py-3">
      <p className="min-w-0 text-[0.9375rem] leading-snug">
        <span className="block text-sm text-muted">{next.kind === "finished" || stuck ? "Demo finished" : `Next in the demo${place ? ` · ${place}` : ""}`}</span>
        <span className="font-semibold">{text}</span>
      </p>
      <div className="flex flex-wrap gap-2 empty:hidden">
        {next.kind === "answering" && <LoaderCircle size={20} aria-hidden className="text-muted motion-safe:animate-spin" />}
        {next.kind === "skip" && (
          <>
            <button type="button" className="btn btn-primary btn-sm" onClick={onSkip} disabled={busy}><FastForward size={16} aria-hidden /> Skip ahead 2 days</button>
            {reply(false)}
          </>
        )}
        {next.kind === "reply" && !stuck && next.dueDay === null && ( // one thing at a time: a due message is approved first
          <>
            {reply(true)}
            {next.nextDay !== null && (
              <button type="button" className={`btn btn-sm ${canReply ? "btn-secondary" : "btn-primary"}`} onClick={onSkipNext} disabled={busy}><FastForward size={16} aria-hidden /> Skip ahead to day {next.nextDay}</button>
            )}
          </>
        )}
        {(next.kind === "finished" || stuck) && again}
      </div>
    </div>
  );
}
