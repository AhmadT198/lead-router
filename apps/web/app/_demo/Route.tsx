// The route: an isometric node graph of the pipeline (NodeRoute), then the six stations as text, in the order
// runLead runs them (packages/service/src/pipeline.ts): Read, Match, HubSpot, Slack, Follow-ups, Sheet. It follows the
// visitor's latest inquiry; each station stamps its real time from the database, revealed one at a time by the page
// (`shown`), so a fast run still reads as a sequence, and the drawing's ball hops along with it.
import { useContext, useEffect, useState } from "react";
import { Check, LoaderCircle } from "lucide-react";
import type { Contact, Message, Step } from "./types";
import { CHANNEL_NAME, clockTime, finished, runOf, LIVE_TIME, stepTime, STEPS, unscored } from "./format";
import { NodeRoute, STOP_OF } from "./NodeRoute";
import { fmtMs, LIVE_CALL, STAND_IN_NOTE, StandIns } from "./stand-ins";

const MATCHED_BY: Record<string, string> = { email: "same email", phone: "same phone", fuzzy: "same name and company" };
const DAYS = [0, 2, 5];

type Station = { label: string; blurb: string; state: "idle" | "now" | "done" | "skipped" | "failed"; note: string; noteSub?: string; extra?: React.ReactNode };

/** What each station guarantees, in a line. */
const BLURB: Record<string, string> = {
  extract: "AI reads it and scores it 0 to 100",
  dedupe: "One contact per person, across channels",
  crm: "Kept under HubSpot's rate limit",
  notify: "Hot leads and leads to check, alerted once",
  schedule: "AI drafts day 0, 2 and 5; a reply stops the rest",
  sheet: "One row per lead",
};

/** Start of the first step to end of the last. A replayed AI read counts at its live time, as the Read station shows. */
function totalTime(steps: Step[]): string {
  const start = steps.map((s) => s.startedAt).filter(Boolean).sort()[0];
  const end = steps.map((s) => s.doneAt).filter(Boolean).sort().at(-1);
  if (!start || !end) return "";
  let ms = Math.max(0, new Date(end).getTime() - new Date(start).getTime());
  for (const s of steps) if (s.liveMs != null && s.startedAt && s.doneAt) ms += s.liveMs - (new Date(s.doneAt).getTime() - new Date(s.startedAt).getTime());
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** What Read is waiting on, while it waits. */
const READING: Record<Message["ai"], string> = {
  live: "Waiting for the AI model…",
  replay: "Waiting for the AI model: a recorded answer, at the speed it took live",
  mock: "The rule-based stand-in is reading it…",
};

export function Route({ m, contact, live, onRevealed }: {
  m: Message | null; contact: Contact | null; live: boolean; onRevealed: (messageId: string, stations: number) => void;
}) {
  const l = m?.lead ?? null;
  const spam = l?.tier === "spam";
  const by = new Map((m?.steps ?? []).map((s) => [s.step, s]));
  // The ball paces the list: it heads for the station being worked on, and a station's result shows once it lands.
  const progress = m ? finished(m) : 0; // stations the server has finished
  const failedAt = m && progress > 0 && by.get(STEPS[progress - 1]!.step)?.state === "failed" ? progress - 1 : -1;
  const goal = failedAt >= 0 ? STOP_OF[failedAt]! : STOP_OF[Math.min(progress, STEPS.length - 1)]!;
  const [landed, setLanded] = useState(0);
  const standIns = useContext(StandIns);
  const shown = STEPS.findIndex((_, i) => !(i < progress && landed >= STOP_OF[i]!));
  const revealed = shown === -1 ? STEPS.length : shown; // stations the list shows a result for
  const id = m?.id ?? null;
  useEffect(() => { if (id) onRevealed(id, revealed); }, [id, revealed, onRevealed]); // the board fills in with it too

  const stations: Station[] = STEPS.map(({ step, label }, i) => {
    const s = by.get(step);
    const blurb = BLURB[step]!;
    if (!m) return { label, blurb, state: "idle", note: "" };
    if (i >= revealed) {
      if (i > revealed) return { label, blurb, state: "idle", note: "" };
      return { label, blurb, state: "now", note: "Working…", ...(step === "extract" && { extra: <span className="font-normal text-on-ink">{READING[m.ai]}</span> }) };
    }
    if (!s) return { label, blurb, state: "idle", note: "" };
    if (s.state === "failed") return { label, blurb, state: "failed", note: "Failed, retrying" };
    if (s.state === "skipped") {
      const why = spam ? (step === "dedupe" ? "Spam: no contact made" : "Skipped: spam")
        : step === "notify" ? "Not hot, no alert"
        : step === "schedule" ? "Same person: no new follow-ups"
        : "Skipped";
      return { label, blurb, state: "skipped", note: why };
    }
    const real = LIVE_CALL[step];
    const station: Station = standIns.has(step)
      ? real ? { label, blurb, state: "done", note: fmtMs(real.ms), noteSub: real.label } // the recorded real call's time
        : { label, blurb, state: "done", note: "Done", noteSub: STAND_IN_NOTE } // a stand-in's own time isn't a real call's
      : { label, blurb, state: "done", note: stepTime(s), ...(s.liveMs != null && { noteSub: LIVE_TIME }) };
    if (step === "dedupe" && l?.merged) station.extra = <span className="text-route-lit">Merged, {MATCHED_BY[l.mergedBy ?? ""] ?? "same person"}</span>;
    if (step === "extract" && l?.tier && !spam) station.extra = unscored(l) ? <span className="text-amber">{unscored(l)}</span> : <span className={l.tier === "hot" ? "text-amber" : "text-on-ink"}>{l.tier[0]!.toUpperCase() + l.tier.slice(1)} · {l.score}</span>;
    if (step === "schedule" && contact?.followups.length) station.extra = <FollowupTicks c={contact} />;
    return station;
  });

  const all = m ? m.steps.filter((s) => s.state === "done" || s.state === "skipped") : [];
  const complete = !!m && revealed >= STEPS.length && all.length === STEPS.length;
  // No total while a stand-in answers for a real service: its milliseconds would make the sum look faster than it is.
  const total = complete && !STEPS.some(({ step }) => standIns.has(step)) ? totalTime(all) : "";

  return (
    <section aria-labelledby="route-h" className="min-w-0" data-run={m ? runOf(m) : undefined} data-complete={complete}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 id="route-h" className="display text-xl">The route</h3>
        <p className="text-sm text-muted">
          {!m ? "Waiting for your inquiry."
            : <>
                {live && !complete && <span aria-hidden className="route-now mr-1.5 inline-block size-2 rounded-full bg-amber align-middle" />}
                <span className="text-on-ink">{m.fromName ?? contact?.name ?? "A new lead"}</span> · {CHANNEL_NAME[m.channel]} · <span className="num">{clockTime(m.receivedAt)}</span>
              </>}
        </p>
      </div>

      <NodeRoute
        channel={m?.channel ?? null}
        // A released message ("Not spam") runs the route again from the start.
        run={m ? runOf(m) : null}
        goal={goal}
        complete={!!m && progress >= STEPS.length}
        onLanded={setLanded}
        states={stations.map((s) => s.state)}
        spam={spam}
        // After a reply, the ones not yet sent are off for good (the job skips them when due): draw them stopped now.
        days={[1, 2, 3].map((n) => {
          const st = contact?.followups.find((f) => f.n === n)?.state ?? null;
          return st === "scheduled" && contact?.repliedAt && n > 1 ? "stopped" : st;
        })}
        info={Object.fromEntries(STEPS.map(({ step }, i) => [step, `${stations[i]!.label}: ${stations[i]!.blurb}${stations[i]!.note ? ` · ${stations[i]!.note}` : ""}${stations[i]!.noteSub ? `, ${stations[i]!.noteSub}` : ""}`]))}
      />
      <ol aria-label="Pipeline route for your latest inquiry">
        {stations.map((s, i) => <StationItem key={s.label} s={s} last={i === stations.length - 1} lit={!!m && i + 1 < revealed && s.state === "done"} />)}
      </ol>

      <p aria-live="polite" data-closing className="mt-4 min-h-[1.5rem] text-sm text-muted">
        {complete && <>{total ? <>All six stations in <span className="num text-on-ink">{total}</span>.</> : "All six stations done."} {spam ? "Filtered as spam: no contact, no HubSpot record, no alert, no follow-ups. It still gets its sheet row." : "Below is what it left on your board."}</>}
      </p>
    </section>
  );
}

function StationItem({ s, last, lit }: { s: Station; last: boolean; lit: boolean }) {
  const dot = s.state === "done" ? "border-route-lit bg-route-lit"
    : s.state === "now" ? "border-amber bg-transparent route-now"
    : s.state === "failed" ? "border-danger bg-danger"
    : s.state === "skipped" ? "border-[var(--route-idle)] bg-[var(--route-idle)]"
    : "border-[var(--route-idle)] bg-transparent";
  return (
    <li className="relative grid grid-cols-[18px_minmax(0,1fr)_auto] gap-x-3 pb-3 last:pb-0" data-state={s.state}>
      {!last && (
        <span aria-hidden className="absolute bottom-0 left-[8px] top-[19px] w-[2px] bg-[var(--route-idle)]">
          <span className="route-seg block h-full w-full bg-route-lit" data-lit={lit} />
        </span>
      )}
      <span aria-hidden className={`route-dot mt-[3px] block size-[14px] rounded-full border-2 ${dot}`} />
      <div className="min-w-0">
        <p className="leading-5">
          <span className={`text-[0.9375rem] font-semibold ${s.state === "idle" || s.state === "skipped" ? "text-muted" : "text-on-ink"}`}>{s.label}</span>
          <span className="ml-2 text-xs text-muted">{s.blurb}</span>
        </p>
        {s.extra && <p className="stamp-in mt-1 text-xs font-semibold">{s.extra}</p>}
      </div>
      <p className={`pt-px text-right text-sm leading-5 ${s.state === "done" ? (/\d/.test(s.note) ? "num text-on-ink" : "text-on-ink") : s.state === "failed" ? "text-danger" : s.state === "now" ? "text-amber" : "text-muted"}`}>
        {s.state === "now" && <LoaderCircle size={14} aria-hidden className="mr-1.5 inline-block align-[-2px] motion-safe:animate-spin" />}
        {s.note}
        {s.noteSub && <span className="block font-sans text-xs text-muted">{s.noteSub}</span>}
      </p>
    </li>
  );
}

function FollowupTicks({ c }: { c: Contact }) {
  const waiting = c.followups.filter((f) => f.state === "scheduled" && f.approval === "pending" && !(c.repliedAt && f.n > 1)).length;
  return (
    <span className="flex flex-wrap gap-x-2 text-on-ink">
      {c.followups.map((f) => (
        <span key={f.n} className={`inline-flex items-center gap-0.5 ${f.state === "stopped" ? "text-muted line-through" : f.state === "sent" ? "text-route-lit" : "text-muted"}`}>
          Day {DAYS[f.n - 1] ?? f.n}{f.state === "sent" && <><Check size={12} strokeWidth={3} aria-hidden /><span className="sr-only">sent</span></>}{f.state === "stopped" && <span className="sr-only">stopped</span>}
        </span>
      ))}
      {waiting > 0 && <span className="text-amber">you approve each on its day</span>}
    </span>
  );
}
