"use client";
// The demo: on the ink field, the composer (the inlets) beside the route, which follows the latest inquiry; below on
// paper, the visitor's board. It polls /api/demo/state every 400 ms while something is in flight, then every 3 s, and
// not at all while the tab is hidden.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Contact, DemoState, Followup, Message, Preset } from "./types";
import { clockDay, finished, runOf, STEPS } from "./format";
import { Composer, type SendBody, type SendOutcome } from "./Composer";
import { followStations, glideTo, runOnRoute, showNext, useFollowCard, useGlidingLinks } from "./follow-card";
import type { Next } from "./NextStep";
import { ContactCard, Filtered, PendingCard, signalOf } from "./Board";
import { Route } from "./Route";
import { useSeen } from "./seen";
import { Rules, type RulesBody } from "./Rules";
import { progress, Steps } from "./Steps";
import { standInSteps, StandIns } from "./stand-ins";
import { SITE_KEY, Turnstile } from "./Turnstile";

const listOf = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const FAST = 400;
const SLOW = 3000;
const REVEAL_MS = 250;

type Failure = { ok?: boolean; error?: string; code?: string };
async function call<T>(path: string, body?: unknown): Promise<T & Failure> {
  const r = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await r.json().catch(() => null)) as (T & Failure) | null;
  // A server error with no body of its own still says what happened, never an empty alert.
  if (!r.ok && !data?.error) return { ...(data ?? {}), ok: false, error: `Something went wrong on our side (error ${r.status}). Please try again.` } as T & Failure;
  return (data ?? { ok: false, error: "The answer couldn't be read. Please try again." }) as T & Failure;
}


export function Demo({ presets }: { presets: Preset[] }) {
  const [state, setState] = useState<DemoState | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [leftTab, setLeftTab] = useState<"send" | "rules">("send");
  const [notice, setNotice] = useState("");
  const [shown, setShown] = useState<Record<string, number>>({});
  const [composerKey, setComposerKey] = useState(0); // Start over remounts the composer, so its boxes start empty
  const first = useRef(true);
  const old = useRef(new Set<string>()); // runs already finished when the page opened
  const active = useRef(0); // keep polling fast for a moment after an action, before the worker has picked it up
  const wake = useRef<() => void>(() => undefined); // poll now, instead of after the idle wait already under way
  // The bot check (public deploy, first action only): its token rides along until the server has made the board.
  const token = useRef<string | null>(null);
  const [checkKey, setCheckKey] = useState(0);
  const [checkProblem, setCheckProblem] = useState("");
  const problem = useRef(checkProblem); // the latest, for post(): once Cloudflare reports a problem there is no point waiting on
  useEffect(() => { problem.current = checkProblem; }, [checkProblem]);
  const [hasToken, setHasToken] = useState(false); // mirrors `token` so the composer can open once the check passes
  const onToken = useCallback((t: string | null) => { token.current = t; setHasToken(!!t); if (t) setCheckProblem(""); }, []);

  const asked = useRef(0), applied = useRef(0);
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const s = await call<DemoState>("/api/demo/state");
      if (mine < applied.current) return; // refreshes overlap: a newer one was answered first, so this one is out of date
      applied.current = mine;
      setState(s);
      setLoadError(false);
      if (first.current) { // what was already on the board when the page opened shows complete, without replaying
        first.current = false;
        const all = [...s.contacts.flatMap((c) => c.messages), ...s.pending, ...s.filtered];
        setShown(Object.fromEntries(all.map((m) => [m.id, finished(m)])));
        old.current = new Set(all.filter((m) => finished(m) >= STEPS.length).map(runOf));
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
    const now = () => { if (!document.hidden) { clearTimeout(t); void tick(); } };
    wake.current = now;
    document.addEventListener("visibilitychange", now);
    return () => { stop = true; clearTimeout(t); document.removeEventListener("visibilitychange", now); };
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

  // Poll fast for a while, starting now: the idle timer may have up to 3 s left, which froze the page after a send.
  const soon = () => { active.current = Date.now() + 4000; wake.current(); };

  /** A POST, with the bot-check token while this visitor has no board yet. Waits briefly for the token to arrive. */
  async function post<T>(path: string, body: object): Promise<T & Failure> {
    // Only a new board, or a message of your own, needs the bot check: never make a sample, a skip or a reply wait.
    const st = stateRef.current;
    // A sample under the board's own rules goes to the live AI too, so it needs the check like a message of your own.
    const ownRules = !!st?.rules && !(st.rules.scoringDefault && st.rules.writingDefault);
    const ownMessage = path === "/api/demo/send" && (!(body as { presetId?: string }).presetId || ownRules);
    // Before the first state load we can't tell whether this visitor has a board yet, so a press that fast carries the
    // token too (sending none made a new visitor's first sample fail the check).
    const needs = !!SITE_KEY && (st ? st.needsHumanCheck && (!st.hasBoard || ownMessage) : true);
    if (needs && !token.current) { // say why nothing happens yet, rather than stall in silence
      setNotice("Waiting for Cloudflare's bot check…");
      for (let i = 0; i < 150 && !token.current && !problem.current; i++) await new Promise((r) => setTimeout(r, 100));
      setNotice("");
    }
    const r = await call<T>(path, needs ? { ...body, turnstile: token.current } : body);
    if (needs) { token.current = null; setHasToken(false); if (r.code === "turnstile") setCheckKey((k) => k + 1); } // a token works once
    return r;
  }
  // The route's inquiry: the board shows no more of it than the route's ball has reached.
  const [routeAt, setRouteAt] = useState<{ id: string; n: number } | null>(null);
  const onRevealed = useCallback((id: string, n: number) => setRouteAt({ id, n }), []);
  const shownOf = (m: Message) => Math.min(shown[m.id] ?? 0, routeAt?.id === m.id ? routeAt.n : Infinity);

  const [follow, setFollow] = useState<string | null>(null);
  const notSpam = (m: Message) => act(
    () => post<object>("/api/demo/not-spam", { leadId: m.lead!.id }),
    () => { setFollow(m.id); return `${m.fromName ?? "The sender"} is a lead again: the steps it skipped are running now. Its sheet row keeps the first label.`; },
  );

  async function onSend(b: SendBody): Promise<SendOutcome> {
    const before = runOnRoute();
    const r = await post<{ ok: boolean; result?: { status: "queued" | "duplicate" }; error?: string; field?: string }>("/api/demo/send", b);
    soon();
    if (r.ok) setFollow(null);
    if (r.ok) setNotice(""); // an old notice ("Board cleared…") no longer describes the board
    void refresh();
    if (r.ok && r.result?.status === "queued") followStations(before);
    return { ok: r.ok, status: r.result?.status, error: r.error, field: r.field };
  }

  async function act<T>(fn: () => Promise<T>, done: (r: T) => string) {
    setBusy(true);
    try { const r = await fn(); setNotice((r as Failure).ok === false ? ((r as Failure).error ?? "That didn't go through.") : done(r)); soon(); await refresh(); }
    catch { setNotice("That didn't go through. Check that the web app is running, then try again."); }
    finally { setBusy(false); }
  }

  const replyToRef = useRef<string | null>(null); // the lead the demo's next step is about
  const onCard = (id: string | null, part: string) => (id ? document.querySelector<HTMLElement>(`[data-contact="${id}"] ${part}`) : null);

  // `next`: to the next follow-up's due time (the day-5 one is three days after day 2), else two days.
  const skip = (to?: { next: number; contactId: string }) => act(
    () => post<{ followups: { outcome: string }[] }>("/api/demo/skip", to ? { to: "next", contactId: to.contactId } : {}),
    (r) => {
      const sent = r.followups.filter((f) => f.outcome === "sent").length;
      const stopped = r.followups.filter((f) => f.outcome === "stopped").length;
      // Due but not approved: the sender leaves them alone, so count them on the board as it was before the skip.
      const st = stateRef.current;
      const now = new Date(st?.now ?? Date.now()).getTime() + (to ? 0 : 2 * (st?.unitSeconds ?? 0) * 1000);
      const held = (st?.contacts ?? []).flatMap((c) => (c.repliedAt ? c.followups.filter((f) => f.n === 1) : c.followups))
        .filter((f) => f.state === "scheduled" && f.approval === "pending" && new Date(f.dueAt).getTime() <= now).length;
      return `${to ? `Day ${to.next}` : "Two days later"}: ${sent} follow-up${sent === 1 ? "" : "s"} sent${stopped ? `, ${stopped} stopped because the lead replied` : ""}${
        held ? `, ${held} waiting for your approval below` : ""}.`;
    },
  ).then(() => showNext(() => onCard(replyToRef.current, '[data-followup="waiting"]') ?? onCard(replyToRef.current, "[data-next]"), true));

  // Leads whose reply was accepted but isn't on their card yet: their Reply buttons go at once, so a second press
  // can't send the same reply twice.
  const [justReplied, setJustReplied] = useState<string[]>([]);
  const hasReplied = (c: Contact) => !!c.repliedAt || justReplied.includes(c.id);
  const reply = (c: Contact) => act(
    () => post<{ channel?: string; error?: string }>("/api/demo/reply", { contactId: c.id }),
    (r) => {
      if (r.error) return r.error;
      setJustReplied((ids) => [...ids, c.id]);
      return `${c.name ?? "The lead"} replied by ${r.channel === "whatsapp" ? "WhatsApp" : "email"}. Their remaining follow-ups will stop.`;
    },
  );
  const seen = useSeen();
  const DAY = ["day 0", "day 2", "day 5"];
  const decide = (c: Contact, f: Followup, action: "approve" | "edit" | "reject", text?: string) => act(
    () => post<{ outcome?: string }>("/api/demo/followup", { id: f.id, action, ...(text !== undefined && { text }) }),
    (r) => {
      seen.markSeen(c); // the bar they decided from said what had happened
      const what = `${c.name ?? "The lead"}'s ${DAY[f.n - 1] ?? "follow-up"} message`;
      if (action === "reject") return `${what} won't be sent.`;
      if (action === "edit") return `${what} is saved.`;
      if (r.outcome === "sent") return stateRef.current?.recordOnly ? `${what} is approved and recorded (nothing real is sent).` : `${what} is approved and sent.`;
      return `${what} is approved: it goes out on its day.`;
    },
  ).then(() => { if (action !== "edit") showNext(() => onCard(c.id, "[data-next]")); });
  async function saveRules(b: RulesBody): Promise<{ ok: boolean; message: string }> {
    setBusy(true);
    try {
      const r = await post<{ released?: number }>("/api/demo/rules", b);
      soon();
      await refresh();
      if (r.ok === false) return { ok: false, message: r.error ?? "That didn't save." };
      if (b.sendMode === "auto") return { ok: true, message: r.released ? `Auto-send is on. ${r.released} follow-up${r.released === 1 ? " that was" : "s that were"} waiting and due went out.` : "Auto-send is on." };
      if (b.sendMode === "approval") return { ok: true, message: "Require approval is on for follow-ups drafted from now on." };
      return { ok: true, message: "Rules saved. The next lead you send is read by them." };
    } catch {
      return { ok: false, message: "That didn't save. Check that the web app is running, then try again." };
    } finally { setBusy(false); }
  }
  const reset = () => act(
    () => post("/api/demo/reset", {}),
    () => { setShown({}); seen.forget(); setComposerKey((k) => k + 1); return "Board cleared. Send a sample to start again."; },
  );

  const s = state;
  const standIns = useMemo(() => standInSteps(s), [s?.recordOnly, s?.mocked.join()]);
  const loadTests = <a href="/scale" className="whitespace-nowrap font-semibold text-accent-text underline underline-offset-2">See load tests here</a>;
  const empty = s && !s.contacts.length && !s.pending.length && !s.filtered.length;
  const ready = (s?.contacts ?? []).filter((c) => c.messages.some((m) => shownOf(m) >= 2));
  const waiting = (s?.contacts ?? []).filter((c) => !ready.includes(c));
  const signals = s ? ready.map((c) => signalOf(c, s.now, seen.isNew(c), shownOf)) : [];
  const toApproveCount = signals.filter((x) => x === "action").length;
  const newCount = signals.filter((x) => x === "news").length;
  const early = (s?.filtered ?? []).filter((m) => shownOf(m) < 1);
  const days = s ? Math.round(s.offsetMs / 86_400_000 / (s.unitSeconds / 86_400)) : 0;
  // The route follows the latest inquiry, wherever it sits now (in flight, on a contact, or filtered as spam).
  const everything = s ? [...s.pending, ...s.contacts.flatMap((c) => c.messages), ...s.filtered] : [];
  // After "Not spam" it follows that message again, until the next one is sent.
  const newest = everything.reduce<Message | null>((a, m) => (!a || m.createdAt > a.createdAt ? m : a), null);
  const latest = everything.find((m) => m.id === follow) ?? newest;
  const latestContact = latest && s ? s.contacts.find((c) => c.messages.some((x) => x.id === latest.id)) ?? null : null;
  const runDone = !!latest && routeAt?.id === latest.id && routeAt.n >= STEPS.length && latest.steps.filter((x) => x.state === "done" || x.state === "skipped").length === STEPS.length;
  // Once all six stations are done, on to the card it left (or its line under "Filtered as spam").
  useGlidingLinks();
  useFollowCard({
    run: latest ? runOf(latest) : null,
    complete: runDone,
    known: (r) => old.current.has(r),
    target: () => document.querySelector<HTMLElement>(latestContact ? `[data-contact="${latestContact.id}"]` : `[data-filtered="${latest?.id}"]`),
  });
  // Step 3 replies as the latest contact who hasn't replied yet (else the latest one).
  const byRecent = s ? [...s.contacts].sort((a, b) => b.lastInboundAt.localeCompare(a.lastInboundAt)) : [];
  const replyTo = byRecent.find((c) => !c.repliedAt) ?? byRecent[0] ?? null;
  // The next follow-up day for the lead the tracker would reply as (null once they replied or none is left).
  // Days already due don't count: on Require approval a due day 0 waits for its Approve, and skipping can't send it.
  const nowMs = s ? Date.parse(s.now) : 0;
  const nextFollowup = replyTo && !replyTo.repliedAt ? replyTo.followups.filter((x) => x.state === "scheduled" && Date.parse(x.dueAt) > nowMs).sort((a, b) => a.n - b.n)[0] : undefined;
  const approval = s?.rules.sendMode === "approval";
  // The tracker's steps are this lead's own, so a second lead starts from step 2 instead of inheriting the first's.
  const focus = replyTo;
  replyToRef.current = focus?.id ?? null;
  const focusDay0 = focus?.followups.find((f) => f.n === 1);
  // On Require approval: a later message whose day has come, for the reply step to offer before (or instead of) the reply.
  const dueNow = approval && focus && !focus.repliedAt ? focus.followups.filter((f) => f.n > 1 && f.state === "scheduled" && f.approval === "pending" && Date.parse(f.dueAt) <= nowMs).sort((a, b) => a.n - b.n)[0] : undefined;
  const nextUp = nextFollowup ? ([0, 2, 5][nextFollowup.n - 1] ?? null) : null;
  const ownRules = !!s?.rules && !(s.rules.scoringDefault && s.rules.writingDefault);
  // Rules only change what the live AI does: with the stand-in, or no model at all, editing them would change nothing.
  const rulesLocked = s?.freeTextCode === "mock" ? "These rules steer the live AI, and this setup runs a rule-based stand-in instead, so they can't change anything here. The sending switch below still works."
    : s?.freeTextCode === "no-model" ? "These rules steer the live AI, and no AI model is set up here, so they can't change anything. The sending switch below still works." : "";
  const at = { sent: everything.length > 0, approved: !!focusDay0 && focusDay0.approval !== "pending", skipped: !!focus?.followups.some((f) => f.n === 2 && Date.parse(f.dueAt) <= nowMs), replied: !!focus && hasReplied(focus) };
  const { keys, current } = progress(at, approval);
  const place = current > 0 ? `step ${current + 1} of ${keys.length}` : null;
  /** What the lead's own card offers next; null on the cards the demo isn't about right now. */
  const nextOf = (c: Contact): Next | null => {
    if (hasReplied(c)) {
      const mine = latestContact?.id === c.id;
      if ((mine && !runDone) || (!c.repliedAt && justReplied.includes(c.id))) return { kind: "answering" };
      return mine || c.id === focus?.id ? { kind: "finished", stopped: c.followups.some((f) => f.state !== "sent") } : null;
    }
    if (c.id !== focus?.id) return null;
    if (focusDay0?.state === "scheduled" && focusDay0.approval === "pending") return { kind: "approve" };
    if (!at.skipped) return { kind: "skip" };
    return { kind: "reply", dueDay: dueNow ? ([0, 2, 5][dueNow.n - 1] ?? null) : null, nextDay: nextUp };
  };
  // Up to the composer, for the next lead.
  const toComposer = () => { setLeftTab("send"); requestAnimationFrame(() => { const el = document.getElementById("left-panel-send"); if (el) void glideTo(el); }); };
  const focusReady = !!focus && focus.messages.some((m) => shownOf(m) >= 5); // its card shows the follow-ups

  return (
    <StandIns.Provider value={standIns}>
    <>
      <section id="demo" aria-labelledby="demo-h" className="ink scroll-mt-4 pb-10">
        <div className="wrap">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line pt-4 sm:pt-6">
            <h2 id="demo-h" className="display text-[1.5rem] sm:text-[1.75rem]">Try the demo</h2>
            <span className="chip border border-amber text-on-ink">{s?.recordOnly ? "Demo data · nothing real is sent" : "Demo data · sample leads only"}</span>
          </div>
          <p className="mt-1 max-w-[62ch] text-muted">Send a sample lead and watch it run through six steps. Takes about a minute.</p>
          <Steps state={at} canReset={everything.length > 0 || ownRules || s?.rules.sendMode === "auto"} approval={approval} replyName={replyTo?.name ?? null} busy={busy}
            onGo={focusReady ? () => showNext(() => onCard(focus.id, "")) : null} onReset={reset} />
        </div>
        <div className="wrap mt-4 grid gap-x-12 sm:mt-6 gap-y-8 lg:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
          <div>
            <div role="tablist" aria-label="Left panel" className="mb-4 flex gap-6 border-b border-line">
              {([["send", "Send a lead"], ["rules", "Rules"]] as const).map(([k, label]) => (
                <button
                  key={k} type="button" role="tab" id={`left-tab-${k}`} aria-selected={leftTab === k} aria-controls={`left-panel-${k}`} tabIndex={leftTab === k ? 0 : -1}
                  onClick={() => setLeftTab(k)}
                  onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { const n = k === "send" ? "rules" : "send"; setLeftTab(n); document.getElementById(`left-tab-${n}`)?.focus(); } }}
                  className={`-mb-px min-h-[44px] border-b-2 text-[0.9375rem] font-semibold transition-colors ${leftTab === k ? "border-amber text-on-ink" : "border-transparent text-muted hover:text-on-ink"}`}
                >
                  {label}
                  {k === "rules" && ownRules && <span className="ml-1.5 text-xs font-normal text-amber">your own</span>}
                </button>
              ))}
            </div>
            <div role="tabpanel" id="left-panel-send" aria-labelledby="left-tab-send" hidden={leftTab !== "send"}>
            {ownRules && (
              <p className="mb-3 text-sm text-muted">
                Your own rules are on: samples are read by the live AI.{" "}
                <button type="button" className="font-semibold text-accent underline" onClick={() => setLeftTab("rules")}>See the rules</button>
              </p>
            )}
            <Composer key={composerKey} presets={presets} aiMode={s?.aiMode ?? "mock"} onSend={onSend} ownLeft={s?.ownLeft ?? null}
              freeTextOff={!s ? "" : s.freeTextCode === "turnstile" ? (hasToken ? "" : s.freeTextWhy) /* the check's own problem, if any, shows under the widget */ : s.freeText ? "" : s.freeTextWhy} />
            </div>
            <div role="tabpanel" id="left-panel-rules" aria-labelledby="left-tab-rules" hidden={leftTab !== "rules"}>
              {s && <Rules rules={s.rules} busy={busy} onSave={saveRules} locked={rulesLocked} />}
            </div>
            {s?.needsHumanCheck && <div className="mt-3"><Turnstile key={checkKey} onToken={onToken} onProblem={setCheckProblem} /></div>}
            {checkProblem && <p role="alert" className="mt-2 text-sm text-danger">{checkProblem}</p>}
          </div>
          <div className="min-w-0 lg:border-l lg:border-line lg:pl-12">
            <Route m={latest} contact={latestContact} live={(s?.inFlight ?? 0) > 0} onRevealed={onRevealed} />
          </div>
        </div>
      </section>

      <section aria-labelledby="board-h" className="wrap min-w-0 pt-10 pb-16">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="board-h" className="display text-[1.75rem]">Your leads</h2>
            <p className="mt-1 text-sm text-muted">
              Demo clock <span className="num text-text">{s ? clockDay(s.now) : "…"}</span>{days > 0 ? ` (${days} days ahead)` : ""}
            </p>
          </div>
          {(toApproveCount > 0 || newCount > 0) && (
            <p data-board-summary className="flex flex-wrap gap-x-5 gap-y-1 text-[0.9375rem] font-semibold">
              {toApproveCount > 0 && <span className="flex items-center gap-2"><span aria-hidden className="size-2.5 rounded-full bg-amber" />{toApproveCount} need{toApproveCount === 1 ? "s" : ""} your approval</span>}
              {newCount > 0 && <span className="flex items-center gap-2"><span aria-hidden className="size-2.5 rounded-full bg-accent" />{newCount} new update{newCount === 1 ? "" : "s"}</span>}
            </p>
          )}
        </div>

        {s && s.mocked.length > 0 && (
          <p className="mt-3 max-w-[100ch] text-sm text-muted">
            Local stand-ins, not the real services: {listOf(s.mocked)}. {loadTests}
          </p>
        )}
        {s?.recordOnly && (
          <p className="mt-3 max-w-[100ch] text-sm text-muted">
            Nothing here is really sent.{s.aiMode === "recorded" && " Samples replay saved AI answers; your own messages use live AI."} {loadTests}
          </p>
        )}
        <p aria-live="polite" className="mt-2 min-h-[1.25rem] text-sm font-semibold text-accent-text">{notice}</p>
        {loadError && <p role="alert" className="mt-2 text-sm text-danger">Can&apos;t reach the server. The board will update when it&apos;s back.</p>}

        <div className="mt-3 space-y-4">
          {!s && <div className="card h-40 animate-pulse bg-surface-2" aria-hidden />}
          {empty && (
            <div className="py-2 text-sm text-muted">
              <p className="font-semibold text-text">No leads yet.</p>
              <p className="mt-1">Send a sample above. Each person who writes in gets one card here.</p>
            </div>
          )}
          {/* A contact's card appears once the ball reaches Match (where the contact is made); spam once Read has
              said so. Until then the message shows as being processed. */}
          {[...(s?.pending ?? []), ...waiting.flatMap((c) => c.messages), ...early].map((m) => <PendingCard key={m.id} m={m} shown={shownOf(m)} />)}
          {s && ready.map((c) => <ContactCard key={c.id} c={c} now={s.now} unitSeconds={s.unitSeconds} shown={shownOf} onReply={reply} replied={hasReplied(c)} onDecide={decide} busy={busy} recordOnly={s.recordOnly} isNew={seen.isNew(c)} onSeen={seen.markSeen}
            next={((n) => n && { next: n, place, onSkip: () => skip(), onSkipNext: () => nextUp !== null && skip({ next: nextUp, contactId: c.id }), onAgain: toComposer })(nextOf(c))} />)}
          {s && <Filtered list={s.filtered.filter((m) => shownOf(m) >= 1)} onNotSpam={notSpam} busy={busy} />}
        </div>
      </section>
    </>
    </StandIns.Provider>
  );
}
