// The lead board: one card per contact (not per message), so a second message from the same person lands on the
// same card. Spam sits apart, collapsed.
import { useState } from "react";
import { Building2, CalendarClock, Check, CheckCheck, CheckCircle2, ChevronDown, CircleSlash, Clock, Hourglass, Languages, LoaderCircle, Mail, MessageCircle, MessageSquareReply, PanelTop, PenLine, Phone, TriangleAlert, Undo2, Wallet, X } from "lucide-react";
import { onMessagesToggle } from "./follow-card";
import { NextStep, type Next, type NextActions } from "./NextStep";
import type { Channel, Contact, Followup, Message, Tier } from "./types";
import { CHANNEL_NAME, clockDay, clockTime, languageName, money, TIER_NAME, unscored } from "./format";
import { countLine, dayOf, dueIn, lastUpdate, viewOf, type FollowupView, type Update } from "./last-update";
import { MATCHED_BY, MessageRow } from "./MessageRow";

const ICON: Record<Channel, typeof Mail> = { whatsapp: MessageCircle, form: PanelTop, email: Mail };
const TIER_CLASS: Record<Tier, string> = {
  hot: "bg-hot-soft text-hot", warm: "bg-warm-soft text-warm", cold: "bg-cold-soft text-cold", spam: "bg-surface-2 text-muted",
};

export function TierChip({ tier, score }: { tier: Tier; score: number | null }) {
  return (
    <span className={`stamp tabular ${TIER_CLASS[tier]}`}>
      {TIER_NAME[tier]} lead{tier !== "spam" && score !== null ? ` · ${score}` : ""}
    </span>
  );
}

function CheckChip({ label }: { label: string }) {
  return <span className="stamp border border-warm bg-warm-soft text-warm">{label}</span>;
}

type Shown = (m: Message) => number;

export type Decide = (c: Contact, f: Followup, action: "approve" | "edit" | "reject", text?: string) => void;

export function ContactCard({ c, now, unitSeconds, shown, onReply, replied, onDecide, busy, recordOnly = false, isNew, onSeen, next = null }: {
  c: Contact; now: string; unitSeconds: number; shown: Shown; onReply: (c: Contact) => void; replied: boolean; onDecide: Decide; busy: boolean; recordOnly?: boolean;
  /** Something happened on this card that the visitor hasn't marked as seen yet. */
  isNew: boolean; onSeen: (c: Contact) => void;
  /** The demo's next step, on the card it is about. */
  next?: ({ next: Next; place: string | null } & NextActions) | null;
}) {
  // Each part of the card waits until the route's ball has reached its station (`shown`: stations revealed, in
  // pipeline order: 1 Read, 2 Match, 3 HubSpot, 4 Slack, 5 Follow-ups, 6 Sheet), so the card fills in with the ball.
  const past = (m: Message, station: number, step?: string) =>
    shown(m) >= station && (!step || m.steps.some((s) => s.step === step && s.state === "done"));
  // The card shows the person's strongest inquiry: a later "yes, let's talk" reply scores lower and says little, and
  // must not turn a hot lead cold or replace what they need. Highest score first; among equals the earlier one, since
  // a live model can score a keen reply as high as the inquiry it answers.
  const leads = c.messages.filter((m) => past(m, 1)).map((m) => m.lead).filter((l) => !!l && l.tier !== null && l.tier !== "spam");
  const ranked = leads.map((l, i) => ({ l: l!, i })).sort((a, b) => (b.l.score ?? -1) - (a.l.score ?? -1) || a.i - b.i).map((x) => x.l);
  const pick = <K extends keyof NonNullable<(typeof leads)[number]>>(k: K) => ranked.find((l) => l[k] !== null && l[k] !== undefined)?.[k] ?? null;
  const tier = ranked[0]?.tier ?? null;
  const score = ranked[0]?.score ?? null;
  const facts = ([
    ["Budget", money(pick("budget") as { amount: number; currency: string } | null), Wallet],
    ["Timeline", pick("timeline") as string | null, CalendarClock],
    ["Language", languageName(pick("language") as string | null), Languages],
    ["Company", c.company, Building2],
    ["Email", c.email, Mail],
    ["Phone", c.phone, Phone],
  ] as [string, string | null, typeof Mail][]).filter(([, v]) => v);
  const crmQueued = c.messages.some((m) => past(m, 3, "crm"));
  const synced = !!c.crmId && crmQueued;
  const alerted = c.messages.some((m) => past(m, 4, "notify"));
  const scheduled = c.messages.some((m) => past(m, 5, "schedule"));
  const toCheck = leads.flatMap((l) => l!.review);

  // The newest message, once the ball is past Follow-ups, if it joined this card: say what that did to the follow-ups.
  const newest = c.messages.at(-1);
  const latestMerge = newest && c.messages.length > 1 && newest.lead?.merged && !newest.demoReply && past(newest, 5) ? newest : null;
  const need = pick("need") as string | null;
  const update = scheduled ? lastUpdate(c, now, unitSeconds, (m) => past(m, 1)) : null;
  const signal = signalOf(c, now, isNew, shown);
  const working = !scheduled && c.messages.some((m) => m.status !== "failed");

  return (
    <article className="card arrive @container overflow-hidden" aria-labelledby={`c-${c.id}`} data-contact={c.id} data-signal={signal ?? "none"}>
      {update ? <UpdateBar u={update} signal={signal} onSeen={() => onSeen(c)} />
        : working && <div className="card-bar"><LoaderCircle size={18} aria-hidden className="mt-[3px] shrink-0 motion-safe:animate-spin" /><p>Working through the steps</p></div>}
      <div className="p-4 sm:p-5">
      <div className={facts.length ? "grid gap-x-7 gap-y-4 @xl:grid-cols-[minmax(0,1fr)_18rem] @3xl:grid-cols-[minmax(0,1fr)_23rem]" : ""}>
        <div className="min-w-0">
          <header className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h3 id={`c-${c.id}`} className="display min-w-0 break-words text-[1.25rem]">{c.name ?? "Unnamed contact"}</h3>
            {ranked[0] && unscored(ranked[0]) ? <CheckChip label={unscored(ranked[0])!} /> : tier && <TierChip tier={tier} score={score} />}
          </header>
          {need && <p data-need className="mt-1.5 max-w-[65ch] break-words text-[0.9375rem]">{need}</p>}
          {toCheck.length > 0 && (
            <ul className="mt-3 space-y-1 rounded-control border border-warm px-3 py-2 text-sm" aria-label="To check on this lead">
              {toCheck.map((r, i) => (
                <li key={i} className="flex items-start gap-1.5"><TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warm" /><span className="min-w-0 break-words">{r.note}</span></li>
              ))}
            </ul>
          )}
        </div>
        {facts.length > 0 && (
          <dl data-facts className="space-y-1.5 border-t border-line pt-3.5 text-[0.9375rem] leading-snug @xl:border-l @xl:border-t-0 @xl:pl-6 @xl:pt-0">
            {facts.map(([k, v, Icon]) => (
              <div key={k} className="grid grid-cols-[6.75rem_minmax(0,1fr)] items-start">
                <dt className="flex items-center gap-2 text-sm leading-[1.3rem] text-muted"><Icon size={15} aria-hidden className="shrink-0" />{k}</dt>
                <dd className="tabular break-words font-semibold">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>

      {latestMerge && (
        <p className="mt-2 text-sm text-muted">
          Their {CHANNEL_NAME[latestMerge.channel].toLowerCase()} message ({clockTime(latestMerge.receivedAt)}) joined this card: same person,
          {latestMerge.lead?.mergedBy ? ` ${MATCHED_BY[latestMerge.lead.mergedBy] ?? "same details"},` : ""} so no new follow-ups were started.
          Writing again counts as a reply, so the ones that weren&apos;t sent yet stop.
        </p>
      )}
      {scheduled && <FollowupList c={c} now={now} unitSeconds={unitSeconds} busy={busy} recordOnly={recordOnly} onDecide={onDecide} />}

      {scheduled && next && <NextStep {...next} name={c.name ?? "the lead"} canReply={canReply(c)} busy={busy} onReply={() => onReply(c)} />}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        {!next && canReply(c) && !replied && ( // one reply shows it: another would change nothing on the card
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onReply(c)} disabled={busy}>
            <MessageSquareReply size={16} aria-hidden /> Reply as {c.name ?? "the lead"}
          </button>
        )}
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm leading-6 text-muted" aria-label="Where this lead went">
          <li className="flex items-center gap-1.5">
            <CheckCircle2 size={16} aria-hidden className={synced ? "text-good" : "text-faint"} />
            {synced ? (recordOnly ? "CRM record kept" : "In HubSpot") : crmQueued ? "HubSpot: next batch" : "HubSpot: not yet"}
          </li>
          {alerted && <li className="flex items-center gap-1.5"><CheckCircle2 size={16} aria-hidden className="text-good" />{recordOnly ? "Slack alert recorded" : "Slack alert sent"}</li>}
        </ul>
      </div>

      <details className="group mt-4" onToggle={onMessagesToggle}>
        <summary data-messages className="flex min-h-[44px] cursor-pointer list-none items-center gap-2.5 rounded-control border border-line-strong px-3.5 py-2 text-[0.9375rem] font-semibold leading-snug transition-colors hover:bg-surface-2 [&::-webkit-details-marker]:hidden">
          <MessageCircle size={18} aria-hidden className="shrink-0 text-accent-text" />
          <span className="min-w-0 flex-1"><span className="group-open:hidden">See</span><span className="hidden group-open:inline">Hide</span> {messagesLabel(c)}</span>
          <ChevronDown size={18} aria-hidden className="shrink-0 text-muted transition-transform group-open:rotate-180" />
        </summary>
        <ol className="mt-5 space-y-5" aria-label="Messages from this contact, latest first">
          {[...c.messages].reverse().map((m) => (
            <MessageRow key={m.id} m={m} shown={shown(m)} synced={!!c.crmId} recordOnly={recordOnly}
              label={c.messages.length === 1 ? "Their message" : m === c.messages[0] ? "First message" : m.demoReply ? "Their reply" : "Another message"} />
          ))}
        </ol>
      </details>
      </div>
    </article>
  );
}

/** What opening a card's messages shows: what they wrote, and the AI's reason when it scored them. */
function messagesLabel(c: Contact) {
  const n = c.messages.length, scored = c.messages.some((m) => m.lead?.tier && !unscored(m.lead));
  return `their ${n === 1 ? "message" : `${n} messages`}${scored ? ` and how ${n === 1 ? "it was" : "they were"} scored` : ""}`;
}

const UPDATE_ICON = { reply: MessageSquareReply, sent: CheckCircle2, approved: Clock, waiting: Hourglass, none: CircleSlash } as const;

export type Signal = "action" | "news" | null;

/** The lead can write back only once we have written to them: before the first message goes out there is nothing to answer. */
export const canReply = (c: Contact) => c.followups.some((f) => f.state === "sent");

/** What a card asks of the visitor: a message to approve, news they haven't seen, or nothing. Only once its follow-ups show. */
export function signalOf(c: Contact, now: string, isNew: boolean, shown: Shown): Signal {
  if (!c.messages.some((m) => shown(m) >= 5 && m.steps.some((s) => s.step === "schedule" && s.state === "done"))) return null;
  return c.followups.some((f) => viewOf(f, c.repliedAt, now) === "waiting") ? "action" : isNew ? "news" : null;
}

/**
 * The bar on top of a card: the latest thing that happened, in words. Amber when it needs a decision, green for news
 * until it is marked as seen, plain otherwise. The card's only notification, so nothing is said twice.
 */
function UpdateBar({ u, signal, onSeen }: { u: Update; signal: Signal; onSeen: () => void }) {
  const Icon = UPDATE_ICON[u.kind];
  return (
    <div data-last-update={u.kind} data-signal={signal ?? "none"} className="card-bar">
      <Icon size={18} aria-hidden className="mt-[3px] shrink-0" />
      <div className="flex min-w-0 flex-1 flex-wrap gap-x-2.5">
        <p className="min-w-0 break-words font-semibold"><span className="sr-only">Last update: </span>{u.text}</p>
        {u.said && <p data-said className="min-w-0 break-words" dir="auto">{u.said}</p>}
      </div>
      {signal === "news" && (
        <button type="button" onClick={onSeen} className="card-seen"><Check size={16} aria-hidden /> Mark as seen</button>
      )}
    </div>
  );
}

/**
 * The three follow-up messages the AI drafted for this lead (day 0, 2 and 5), each with its text and where it stands.
 * On Require approval each asks for Approve (or Edit, or Reject) on its own day, so there is one decision at a time; on
 * Auto-send it goes out on its day unless edited or cancelled first. Only one that needs a decision now is open on the
 * card; the rest (still to come, sent, rejected, cancelled) sit in a closed dropdown that counts them. Times are in demo days (a "day" can be seconds long when testing).
 */
function FollowupList({ c, now, unitSeconds, busy, recordOnly, onDecide }: {
  c: Contact; now: string; unitSeconds: number; busy: boolean; recordOnly: boolean; onDecide: Decide;
}) {
  if (!c.followups.length) return null;
  const list = [...c.followups].sort((a, b) => a.n - b.n);
  const view = (f: Followup) => viewOf(f, c.repliedAt, now);
  const waiting = list.filter((f) => view(f) === "waiting");
  const decided = list.filter((f) => !waiting.includes(f));
  const item = (f: Followup) => <FollowupItem key={f.id} c={c} f={f} view={view(f)} busy={busy} recordOnly={recordOnly} due={dueIn(f.dueAt, now, unitSeconds)} onDecide={onDecide} />;
  return (
    <section className="mt-4 space-y-3" aria-label={`Follow-up messages to ${c.name ?? "this lead"}`}>
      {waiting.length > 0 && (
        <div>
          <h4 className="sr-only">Needs your approval</h4>
          <ol className="space-y-2">{waiting.map(item)}</ol>
        </div>
      )}
      {decided.length > 0 && (
        <details data-decided>
          <summary className="cursor-pointer text-sm font-semibold text-accent-text">
            Follow-up messages<span className="font-normal text-muted"> · {countLine(decided.map(view))}</span>
          </summary>
          <ol className="mt-2 space-y-2">{decided.map(item)}</ol>
          {c.repliedAt && decided.some((f) => view(f) === "cancelled") && <p className="mt-1.5 text-xs text-muted">They replied, so the ones not sent yet won&apos;t be.</p>}
        </details>
      )}
    </section>
  );
}

function FollowupItem({ c, f, view, busy, recordOnly, due, onDecide }: { c: Contact; f: Followup; view: FollowupView; busy: boolean; recordOnly: boolean; due: string; onDecide: Decide }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(f.text);
  const day = dayOf(f);
  const replyStops = f.state === "scheduled" && !!c.repliedAt && f.n > 1; // the sender stops it when due; to the visitor it's already off
  const state = view === "rejected" ? "cancelled" : view;
  const Icon = { sent: CheckCircle2, cancelled: CircleSlash, waiting: Hourglass, later: Clock, approved: Clock }[state];
  const tone = { sent: "text-good", cancelled: "text-muted", waiting: "text-warm", later: "text-muted", approved: "text-accent-text" }[state];
  const status = state === "sent" ? `${recordOnly ? "Recorded" : "Sent"}${f.sentAt ? ` ${clockDay(f.sentAt)}` : ""}`
    : state === "cancelled" ? (replyStops ? "Cancelled: lead replied" : f.approval === "rejected" ? (f.stoppedReason === "cancelled by you" ? "Cancelled by you" : "Rejected") : `Cancelled: ${f.stoppedReason ?? "stopped"}`)
    : state === "waiting" ? "Waiting for approval"
    : state === "later" ? `Asks for your approval on the day · ${due}`
    : due === "due now" ? "Approved · going out now" : `${f.approvedAt ? "Approved" : "Will send"} · ${due}`;
  const open = state === "waiting" || state === "later" || state === "approved"; // before its day it can be edited or cancelled, not approved
  const label = `${c.name ?? "the lead"}'s day ${day} message`;
  return (
    <li className={`rounded-control border px-3 py-2.5 ${state === "waiting" ? "border-warm" : "border-line"}`} data-followup={state} data-day={day}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <span className="font-semibold">Day {day} · {CHANNEL_NAME[f.channel === "whatsapp" ? "whatsapp" : "email"]}</span>
        <span className={`inline-flex items-center gap-1 ${tone}`}><Icon size={15} aria-hidden /> {status}</span>
      </div>
      {editing ? (
        <div className="mt-2">
          <label className="sr-only" htmlFor={`t-${f.id}`}>Text of {label}</label>
          <textarea id={`t-${f.id}`} className="field min-h-[84px] resize-y text-sm" rows={3} maxLength={600} dir="auto" value={text} onChange={(e) => setText(e.target.value)} />
          <div className="mt-2 flex flex-wrap gap-2">
            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !text.trim()}
              onClick={() => { onDecide(c, f, state === "waiting" ? "approve" : "edit", text); setEditing(false); }}>
              <CheckCheck size={16} aria-hidden /> {state === "waiting" ? "Save and approve" : "Save"}
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setText(f.text); setEditing(false); }}>Cancel</button>
          </div>
        </div>
      ) : (
        <p className={`mt-1 whitespace-pre-line break-words text-[0.9375rem] leading-snug ${state === "cancelled" ? "text-muted line-through decoration-1" : ""}`} dir="auto">{f.text}</p>
      )}
      {f.originalText && !editing && (
        <details className="mt-1 text-xs text-muted">
          <summary className="cursor-pointer">Edited by you · see the AI&apos;s draft</summary>
          <p className="mt-1 whitespace-pre-line" dir="auto">{f.originalText}</p>
        </details>
      )}
      {open && !editing && (
        <div className="mt-2 flex flex-wrap gap-2">
          {state === "waiting" && (
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => onDecide(c, f, "approve")} aria-label={`Approve ${label}`}>
              <CheckCheck size={16} aria-hidden /> Approve
            </button>
          )}
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => { setText(f.text); setEditing(true); }} aria-label={`Edit ${label}`}>
            <PenLine size={16} aria-hidden /> Edit
          </button>
          <button type="button" className="btn btn-quiet btn-sm" disabled={busy} onClick={() => onDecide(c, f, "reject")} aria-label={`${state === "waiting" ? "Reject" : "Cancel"} ${label}`}>
            <X size={16} aria-hidden /> {state === "waiting" ? "Reject" : "Cancel"}
          </button>
        </div>
      )}
    </li>
  );
}

export function PendingCard({ m, shown }: { m: Message; shown: number }) {
  return (
    <article className="card arrive p-4 sm:p-6" aria-label={`New ${CHANNEL_NAME[m.channel]} message, being processed`}>
      <ol><MessageRow m={m} shown={shown} label="New message" /></ol>
    </article>
  );
}

export function Filtered({ list, onNotSpam, busy }: { list: Message[]; onNotSpam: (m: Message) => void; busy: boolean }) {
  if (!list.length) return null;
  return (
    <section className="border-t border-line pt-4" aria-labelledby="filtered-h">
      <h3 id="filtered-h" className="text-sm font-semibold">Filtered as spam ({list.length})</h3>
      <p className="mt-1 max-w-[75ch] text-sm text-muted">The AI called these spam, and the message itself reads like a sales pitch or a scam. They get no CRM record, no alert and no follow-ups, unless you say otherwise.</p>
      <ul className="mt-3 divide-y divide-line">
        {list.map((m) => (
          <li key={m.id} data-filtered={m.id} className="-mx-3 flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-3 py-3 text-sm">
            <div className="min-w-0 flex-1 basis-60">
              <span className="text-xs text-muted">{m.fromName ? `${m.fromName} · ` : ""}{CHANNEL_NAME[m.channel]} · {clockTime(m.receivedAt)}</span>
              <p className="break-words" dir="auto">{m.body}</p>
            </div>
            <button type="button" className="btn btn-secondary btn-sm" disabled={busy || m.status !== "done"} onClick={() => onNotSpam(m)} aria-label={`Not spam: the message from ${m.fromName ?? "this sender"}`}>
              <Undo2 size={16} aria-hidden /> Not spam
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
