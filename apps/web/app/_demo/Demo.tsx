"use client";
// The demo: the composer on the left, the visitor's board on the right. The board polls /api/demo/state every
// 400 ms while something is in flight, then every 3 s, and not at all while the tab is hidden.
import { useCallback, useEffect, useRef, useState } from "react";
import { FastForward, RotateCcw } from "lucide-react";
import type { Contact, DemoState, Message, Preset } from "./types";
import { clockDay, STEPS } from "./format";
import { Composer, type SendBody, type SendOutcome } from "./Composer";
import { ContactCard, Filtered, PendingCard } from "./Board";
import { SITE_KEY, Turnstile } from "./Turnstile";

const listOf = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const FAST = 400;
const SLOW = 3000;
const REVEAL_MS = 250;

type Failure = { ok?: boolean; error?: string; code?: string };
async function call<T>(path: string, body?: unknown): Promise<T & Failure> {
  const r = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return (await r.json()) as T & Failure;
}
const hours = (s: number) => (s < 5400 ? `${Math.max(1, Math.ceil(s / 60))} minutes` : `${Math.round(s / 3600)} hours`);

/** How many steps of a message have finished, counted in pipeline order (a failed step counts: it's shown). */
const finished = (m: Message) => {
  let n = 0;
  for (const { step } of STEPS) {
    const s = m.steps.find((x) => x.step === step);
    if (!s || s.state === "pending" || s.state === "running") break;
    n++;
    if (s.state === "failed") break;
  }
  return n;
};

export function Demo({ presets }: { presets: Preset[] }) {
  const [state, setState] = useState<DemoState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [shown, setShown] = useState<Record<string, number>>({});
  const first = useRef(true);
  const active = useRef(0); // keep polling fast for a moment after an action, before the worker has picked it up
  // The bot check (public deploy, first action only): its token rides along until the server has made the board.
  const token = useRef<string | null>(null);
  const [checkKey, setCheckKey] = useState(0);
  const [checkProblem, setCheckProblem] = useState("");
  const onToken = useCallback((t: string | null) => { token.current = t; if (t) setCheckProblem(""); }, []);

  const refresh = useCallback(async () => {
    try {
      const s = await call<DemoState>("/api/demo/state");
      setState(s);
      setLoadError(false);
      if (first.current) { // what was already on the board when the page opened shows complete, without replaying
        first.current = false;
        const all = [...s.contacts.flatMap((c) => c.messages), ...s.pending, ...s.filtered];
        setShown(Object.fromEntries(all.map((m) => [m.id, finished(m)])));
      }
    } catch { setLoadError(true); }
  }, []);

  // poll
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    let stop = false;
    const tick = async () => {
      if (!document.hidden) await refresh();
      if (stop) return;
      const fast = (stateRef.current?.inFlight ?? 0) > 0 || Date.now() < active.current;
      t = setTimeout(tick, fast ? FAST : SLOW);
    };
    void tick();
    const wake = () => { if (!document.hidden) { clearTimeout(t); void tick(); } };
    document.addEventListener("visibilitychange", wake);
    return () => { stop = true; clearTimeout(t); document.removeEventListener("visibilitychange", wake); };
  }, [refresh]);
  const stateRef = useRef(state);
  stateRef.current = state;

  // reveal one more finished step per message every 250 ms
  useEffect(() => {
    const t = setInterval(() => {
      const s = stateRef.current;
      if (!s) return;
      const all = [...s.contacts.flatMap((c) => c.messages), ...s.pending, ...s.filtered];
      setShown((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const m of all) {
          const have = prev[m.id] ?? 0;
          if (have < finished(m)) { next[m.id] = have + 1; changed = true; }
        }
        return changed ? next : prev;
      });
    }, REVEAL_MS);
    return () => clearInterval(t);
  }, []);

  const soon = () => { active.current = Date.now() + 4000; };

  /** A POST, with the bot-check token while this visitor has no board yet. Waits briefly for the token to arrive. */
  async function post<T>(path: string, body: object): Promise<T & Failure> {
    const needs = stateRef.current?.needsHumanCheck && SITE_KEY;
    if (needs) for (let i = 0; i < 50 && !token.current; i++) await new Promise((r) => setTimeout(r, 100));
    const r = await call<T>(path, needs ? { ...body, turnstile: token.current } : body);
    if (needs) { token.current = null; if (r.code === "turnstile") setCheckKey((k) => k + 1); } // a token works once
    return r;
  }
  const shownOf = (m: Message) => shown[m.id] ?? 0;

  async function onSend(b: SendBody): Promise<SendOutcome> {
    const r = await post<{ ok: boolean; result?: { status: "queued" | "duplicate" }; error?: string; field?: string }>("/api/demo/send", b);
    soon();
    void refresh();
    // On a phone the board is below the composer: bring it into view so the steps can be seen arriving.
    if (r.ok && r.result?.status === "queued" && window.matchMedia("(max-width: 1023px)").matches) {
      const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      document.getElementById("board-h")?.scrollIntoView({ behavior: smooth ? "smooth" : "auto", block: "start" });
    }
    return { ok: r.ok, status: r.result?.status, error: r.error, field: r.field };
  }

  async function act<T>(fn: () => Promise<T>, done: (r: T) => string) {
    setBusy(true);
    try { const r = await fn(); setNotice((r as Failure).ok === false ? ((r as Failure).error ?? "That didn't go through.") : done(r)); soon(); await refresh(); }
    catch { setNotice("That didn't go through. Check that the web app is running, then try again."); }
    finally { setBusy(false); }
  }

  const skip = () => act(
    () => post<{ followups: { outcome: string }[] }>("/api/demo/skip", {}),
    (r) => {
      const sent = r.followups.filter((f) => f.outcome === "sent").length;
      const stopped = r.followups.filter((f) => f.outcome === "stopped").length;
      return `Two days later: ${sent} follow-up${sent === 1 ? "" : "s"} sent${stopped ? `, ${stopped} stopped because the lead replied` : ""}.`;
    },
  );
  const reply = (c: Contact) => act(
    () => post<{ channel?: string; error?: string }>("/api/demo/reply", { contactId: c.id }),
    (r) => (r.error ? r.error : `${c.name ?? "The lead"} replied by ${r.channel === "whatsapp" ? "WhatsApp" : "email"}. Their remaining follow-ups will stop.`),
  );
  const reset = () => act(
    () => post("/api/demo/reset", {}),
    () => { setShown({}); return "Board cleared."; },
  );

  const s = state;
  const empty = s && !s.contacts.length && !s.pending.length && !s.filtered.length;
  const days = s ? Math.round(s.offsetMs / 86_400_000 / (s.unitSeconds / 86_400)) : 0;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)] lg:gap-8">
      <div className="lg:sticky lg:top-6 lg:self-start">
        <Composer presets={presets} aiMode={s?.aiMode ?? "mock"} onSend={onSend}
          freeTextOff={s && !s.freeText ? `Today's AI budget for the demo is used up, so messages of your own are off for the next ${hours(s.budget?.resetsInS ?? 0)}. The sample messages still work: they replay answers recorded from the live model.` : ""} />
        {s?.needsHumanCheck && <div className="mt-3"><Turnstile key={checkKey} onToken={onToken} onProblem={setCheckProblem} /></div>}
        {checkProblem && <p role="alert" className="mt-2 text-sm text-danger">{checkProblem}</p>}
      </div>

      <section aria-labelledby="board-h" className="min-w-0">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="board-h" className="text-lg font-semibold">Your leads</h2>
            <p className="tabular mt-0.5 text-sm text-muted">
              Demo clock: {s ? clockDay(s.now) : "…"}{days > 0 ? ` (${days} days ahead)` : ""}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn btn-secondary btn-sm" onClick={skip} disabled={busy || !s || empty === true}>
              <FastForward size={16} aria-hidden /> Skip ahead 2 days
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={reset} disabled={busy || !s || empty === true}>
              <RotateCcw size={16} aria-hidden /> Clear board
            </button>
          </div>
        </div>

        {s && s.mocked.length > 0 && (
          <p className="mt-2 text-sm text-muted">
            In this build {listOf(s.mocked)} {s.mocked.length === 1 ? "is a" : "are a"} local mock server that answers like the real {s.mocked.length === 1 ? "one" : "ones"}.
          </p>
        )}
        {s?.recordOnly && (
          <p className="mt-2 text-sm text-muted">
            Nothing you send here leaves the app. The HubSpot contact, the Slack alert, the sheet row and the follow-ups are kept as records on your board, not sent.
            {s.aiMode === "recorded" && <> Sample messages replay what Gemini answered when they were recorded; your own messages go to the live model{s.budget ? ` (${s.budget.left} of ${s.budget.limit} left today)` : ""}.</>}
          </p>
        )}
        <p aria-live="polite" className="mt-2 min-h-[1.25rem] text-sm text-accent-text">{notice}</p>
        {loadError && <p role="alert" className="mt-2 text-sm text-danger">Can't reach the server. The board will update when it's back.</p>}

        <div className="mt-3 space-y-4">
          {!s && <div className="card h-40 animate-pulse bg-surface-2" aria-hidden />}
          {empty && (
            <div className="card p-6 text-sm text-muted">
              <p className="font-medium text-text">No leads yet.</p>
              <p className="mt-1">Load a sample message on the left and send it. Each step of the pipeline shows up here as the worker finishes it, with how long it took.</p>
            </div>
          )}
          {s?.pending.map((m) => <PendingCard key={m.id} m={m} shown={shownOf(m)} />)}
          {s?.contacts.map((c) => <ContactCard key={c.id} c={c} now={s.now} shown={shownOf} onReply={reply} busy={busy} recordOnly={s.recordOnly} />)}
          {s && <Filtered list={s.filtered} />}
        </div>
      </section>
    </div>
  );
}
