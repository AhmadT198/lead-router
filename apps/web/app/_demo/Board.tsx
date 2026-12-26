// The lead board: one card per contact (not per message), so a second message from the same person lands on the
// same card as "Merged, not duplicated". Spam sits apart, collapsed.
import { useState } from "react";
import { CheckCheck, CheckCircle2, Circle, CircleSlash, Clock, Hourglass, Mail, MessageCircle, MessageSquareReply, PanelTop, PenLine, ShieldCheck, TriangleAlert, Undo2, X } from "lucide-react";
import type { Channel, Contact, Followup, Message, SendMode, Tier } from "./types";
import { CHANNEL_NAME, clockDay, clockTime, languageName, money, relative, TIER_NAME, unscored } from "./format";
import { Rail } from "./Rail";

const ICON: Record<Channel, typeof Mail> = { whatsapp: MessageCircle, form: PanelTop, email: Mail };
const TIER_CLASS: Record<Tier, string> = {
  hot: "bg-hot-soft text-hot", warm: "bg-warm-soft text-warm", cold: "bg-cold-soft text-cold", spam: "bg-surface-2 text-muted",
};
const MATCHED_BY: Record<string, string> = { email: "same email", phone: "same phone", fuzzy: "same name and company" };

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

export function ContactCard({ c, now, unitSeconds, shown, onReply, onDecide, busy, recordOnly = false, sendMode }: {
  c: Contact; now: string; unitSeconds: number; shown: Shown; onReply: (c: Contact) => void; onDecide: Decide; busy: boolean; recordOnly?: boolean; sendMode: SendMode;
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
  const facts: [string, string | null][] = [
    ["Needs", pick("need") as string | null],
    ["Budget", money(pick("budget") as { amount: number; currency: string } | null)],
    ["Timeline", pick("timeline") as string | null],
    ["Language", languageName(pick("language") as string | null)],
  ];
  const crmQueued = c.messages.some((m) => past(m, 3, "crm"));
  const synced = !!c.crmId && crmQueued;
  const alerted = c.messages.some((m) => past(m, 4, "notify"));
  const scheduled = c.messages.some((m) => past(m, 5, "schedule"));
  const toCheck = leads.flatMap((l) => l!.review);
  const contactLine = [c.company, c.email, c.phone].filter(Boolean).join(" · ");

  const merged = c.messages.find((m) => m.lead?.merged && past(m, 2))?.lead ?? null;
  // The newest message, once the ball is past Follow-ups, if it joined this card: say what that did to the follow-ups.
  const newest = c.messages.at(-1);
  const latestMerge = newest && c.messages.length > 1 && newest.lead?.merged && !newest.demoReply && past(newest, 5) ? newest : null;
  const need = pick("need") as string | null;

  return (
    <article className="card arrive p-4 sm:p-5" aria-labelledby={`c-${c.id}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 id={`c-${c.id}`} className="display text-[1.25rem]">{c.name ?? "Unnamed contact"}</h3>
          {need && <p data-need className="mt-0.5 break-words text-[0.9375rem]">{need}</p>}
        </div>
        {ranked[0] && unscored(ranked[0]) ? <CheckChip label={unscored(ranked[0])!} /> : tier && <TierChip tier={tier} score={score} />}
      </header>
      {toCheck.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-control border border-warm px-3 py-2 text-sm" aria-label="To check on this lead">
          {toCheck.map((r, i) => (
            <li key={i} className="flex items-start gap-1.5"><TriangleAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warm" /><span className="min-w-0 break-words">{r.note}</span></li>
          ))}
        </ul>
      )}

      <ul className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted" aria-label="Where this lead went">
        <li className="flex items-center gap-1.5">
          <CheckCircle2 size={16} aria-hidden className={synced ? "text-good" : "text-faint"} />
          {synced ? (recordOnly ? "CRM record kept" : "In HubSpot") : crmQueued ? "HubSpot: next batch" : "HubSpot: not yet"}
        </li>
        {alerted && <li className="flex items-center gap-1.5"><CheckCircle2 size={16} aria-hidden className="text-good" />{recordOnly ? "Slack alert recorded" : "Slack alert sent"}</li>}
        {merged && (
          <li className="flex items-center gap-1.5 text-shield">
            <ShieldCheck size={16} aria-hidden /> Merged{merged.mergedBy ? `, ${MATCHED_BY[merged.mergedBy] ?? merged.mergedBy}` : ""}
          </li>
        )}
      </ul>
      {latestMerge && (
        <p className="mt-2 text-sm text-muted">
          Their {CHANNEL_NAME[latestMerge.channel].toLowerCase()} message ({clockTime(latestMerge.receivedAt)}) joined this card: same person,
          {latestMerge.lead?.mergedBy ? ` ${MATCHED_BY[latestMerge.lead.mergedBy] ?? "same details"},` : ""} so no new follow-ups were started.
          Writing again counts as a reply, so the ones below that weren&apos;t sent yet stop.
        </p>
      )}
      {scheduled && <FollowupList c={c} now={now} unitSeconds={unitSeconds} busy={busy} recordOnly={recordOnly} sendMode={toCheck.length ? "approval" : sendMode} checked={toCheck.length > 0} onDecide={onDecide} />}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onReply(c)} disabled={busy}>
          <MessageSquareReply size={16} aria-hidden /> Reply as {c.name ?? "the lead"}
        </button>
        {c.repliedAt && <p className="text-sm text-muted">Replied {relative(c.repliedAt, now)}.</p>}
      </div>

      <details className="group mt-4 border-t border-line pt-3">
        <summary className="cursor-pointer text-sm font-semibold text-accent-text">
          <span className="group-open:hidden">Show details</span><span className="hidden group-open:inline">Hide details</span>
          <span className="font-normal text-muted"> · {c.messages.length} message{c.messages.length === 1 ? "" : "s"}</span>
        </summary>
        {contactLine && <p className="mt-3 break-words text-sm text-muted">{contactLine}</p>}
        <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
          {facts.filter(([k, v]) => v && k !== "Needs").map(([k, v]) => (
            <div key={k} className="min-w-0">
              <dt className="text-xs font-semibold text-faint">{k}</dt>
              <dd className={`break-words ${k === "Budget" ? "num" : ""}`}>{v}</dd>
            </div>
          ))}
        </dl>
        <ol className="mt-4 space-y-6 border-t border-line pt-4" aria-label="Messages from this contact">
          {c.messages.map((m) => <MessageRow key={m.id} m={m} shown={shown(m)} />)}
        </ol>
      </details>
    </article>
  );
}

const FOLLOWUP_DAYS = [0, 2, 5];

/**
 * The three follow-up messages the AI drafted for this lead (day 0, 2 and 5), each with its text and where it stands.
 * On Require approval each waits for Approve (or Edit, or Reject); on Auto-send it goes out on its day unless edited
 * or cancelled first. Times are in demo days (a demo "day" can be seconds long when testing).
 */
function FollowupList({ c, now, unitSeconds, busy, recordOnly, sendMode, checked, onDecide }: {
  c: Contact; now: string; unitSeconds: number; busy: boolean; recordOnly: boolean; sendMode: SendMode; checked: boolean; onDecide: Decide;
}) {
  if (!c.followups.length) return null;
  const list = [...c.followups].sort((a, b) => a.n - b.n);
  const inDays = (iso: string) => {
    const n = Math.ceil((new Date(iso).getTime() - new Date(now).getTime()) / (unitSeconds * 1000));
    return n <= 0 ? "due now" : n === 1 ? "due in 1 day" : `due in ${n} days`;
  };
  return (
    <section className="mt-4" aria-labelledby={`fu-${c.id}`}>
      <h4 id={`fu-${c.id}`} className="text-xs font-semibold text-faint">
        {checked ? "Follow-up messages" : "Follow-up messages the AI wrote"} · {sendMode === "approval" ? "each waits for your approval" : "sent automatically on their day"}
      </h4>
      <ol className="mt-2 space-y-2">
        {list.map((f) => <FollowupItem key={f.id} c={c} f={f} busy={busy} recordOnly={recordOnly} due={inDays(f.dueAt)} onDecide={onDecide} />)}
      </ol>
      {c.repliedAt && <p className="mt-1.5 text-xs text-muted">They replied, so the ones not sent yet won&apos;t be.</p>}
    </section>
  );
}

function FollowupItem({ c, f, busy, recordOnly, due, onDecide }: { c: Contact; f: Followup; busy: boolean; recordOnly: boolean; due: string; onDecide: Decide }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(f.text);
  const day = FOLLOWUP_DAYS[f.n - 1] ?? f.n;
  const replyStops = f.state === "scheduled" && !!c.repliedAt && f.n > 1; // the sender stops it when due; to the visitor it's already off
  const state = f.state === "sent" ? "sent" : f.state === "stopped" || replyStops ? "cancelled" : f.approval === "pending" ? "waiting" : "approved";
  const Icon = { sent: CheckCircle2, cancelled: CircleSlash, waiting: Hourglass, approved: Clock }[state];
  const tone = { sent: "text-good", cancelled: "text-muted", waiting: "text-warm", approved: "text-accent-text" }[state];
  const status = state === "sent" ? `${recordOnly ? "Recorded" : "Sent"}${f.sentAt ? ` ${clockDay(f.sentAt)}` : ""}`
    : state === "cancelled" ? (replyStops ? "Cancelled: lead replied" : f.approval === "rejected" ? (f.stoppedReason === "cancelled by you" ? "Cancelled by you" : "Rejected") : `Cancelled: ${f.stoppedReason ?? "stopped"}`)
    : state === "waiting" ? `Waiting for approval · ${due}`
    : due === "due now" ? "Approved · going out now" : `${f.originalText ? "Approved" : "Will send"} · ${due}`;
  const open = state === "waiting" || state === "approved";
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
              onClick={() => { onDecide(c, f, f.approval === "pending" ? "approve" : "edit", text); setEditing(false); }}>
              <CheckCheck size={16} aria-hidden /> {f.approval === "pending" ? "Save and approve" : "Save"}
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

export function MessageRow({ m, shown }: { m: Message; shown: number }) {
  const Icon = ICON[m.channel];
  const l = m.lead;
  return (
    <li className="arrive">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <Icon size={14} aria-hidden />
        <span>{CHANNEL_NAME[m.channel]}</span>
        <span aria-hidden>·</span>
        <time className="num" dateTime={m.receivedAt}>{clockTime(m.receivedAt)}</time>
        {l?.merged && shown >= 2 && (
          <span className="chip stamp-in bg-shield-soft text-shield">
            <ShieldCheck size={14} aria-hidden /> Merged, not duplicated{l.mergedBy ? ` · ${MATCHED_BY[l.mergedBy] ?? l.mergedBy}` : ""}
          </span>
        )}
      </div>
      <blockquote className="mt-1.5 break-words text-[0.9375rem] leading-relaxed" dir="auto">{m.body}</blockquote>
      {l?.reason && shown >= 1 && <p className="mt-1 text-sm text-muted">{l.reason}</p>}
      <div className="mt-3"><Rail steps={m.steps} shown={shown} tier={l?.tier ?? null} /></div>
    </li>
  );
}

export function PendingCard({ m, shown }: { m: Message; shown: number }) {
  return (
    <article className="card arrive p-4 sm:p-6" aria-label={`New ${CHANNEL_NAME[m.channel]} message, being processed`}>
      <ol><MessageRow m={m} shown={shown} /></ol>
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
          <li key={m.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 text-sm">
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
