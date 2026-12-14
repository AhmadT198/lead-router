// The lead board: one card per contact (not per message), so a second message from the same person lands on the
// same card as "Merged, not duplicated". Spam sits apart, collapsed.
import { CalendarClock, CheckCircle2, CircleSlash, Mail, MessageCircle, MessageSquareReply, PanelTop, ShieldCheck } from "lucide-react";
import type { Channel, Contact, Followup, Message, Tier } from "./types";
import { CHANNEL_NAME, clockDay, clockTime, languageName, money, relative, TIER_NAME } from "./format";
import { Rail } from "./Rail";

const ICON: Record<Channel, typeof Mail> = { whatsapp: MessageCircle, form: PanelTop, email: Mail };
const TIER_CLASS: Record<Tier, string> = {
  hot: "bg-hot-soft text-hot", warm: "bg-warm-soft text-warm", cold: "bg-cold-soft text-cold", spam: "bg-surface-2 text-muted",
};
const MATCHED_BY: Record<string, string> = { email: "same email", phone: "same phone", fuzzy: "same name and company" };

export function TierChip({ tier, score }: { tier: Tier; score: number | null }) {
  return (
    <span className={`chip tabular ${TIER_CLASS[tier]}`}>
      {TIER_NAME[tier]} lead{tier !== "spam" && score !== null ? ` · ${score}` : ""}
    </span>
  );
}

type Shown = (m: Message) => number;

export function ContactCard({ c, now, shown, onReply, busy, recordOnly = false }: {
  c: Contact; now: string; shown: Shown; onReply: (c: Contact) => void; busy: boolean; recordOnly?: boolean;
}) {
  // The card shows the person's strongest inquiry: a later "yes, let's talk" reply scores lower and says little, and
  // must not turn a hot lead cold or replace what they need. Highest score first; among equals the earlier one, since
  // a live model can score a keen reply as high as the inquiry it answers.
  const leads = c.messages.map((m) => m.lead).filter((l) => !!l && l.tier !== null && l.tier !== "spam");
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
  const synced = !!c.crmId;
  const crmQueued = c.messages.some((m) => m.steps.some((s) => s.step === "crm" && s.state === "done"));
  const alerted = c.messages.some((m) => m.steps.some((s) => s.step === "notify" && s.state === "done"));
  const contactLine = [c.company, c.email, c.phone].filter(Boolean).join(" · ");

  return (
    <article className="card arrive p-4 sm:p-5" aria-labelledby={`c-${c.id}`}>
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <div className="min-w-0">
          <h3 id={`c-${c.id}`} className="text-base font-semibold">{c.name ?? "Unnamed contact"}</h3>
          {contactLine && <p className="mt-0.5 break-words text-sm text-muted">{contactLine}</p>}
        </div>
        {tier && <TierChip tier={tier} score={score} />}
      </header>

      <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {facts.filter(([, v]) => v).map(([k, v]) => (
          <div key={k} className="min-w-0">
            <dt className="text-xs text-faint">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>

      <ul className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-sm" aria-label="Where this lead went">
        <li className="flex items-center gap-1.5">
          <CheckCircle2 size={16} aria-hidden className={synced ? "text-good" : "text-faint"} />
          {synced ? (recordOnly ? <>In the CRM copy <span className="text-faint">(the record HubSpot would get)</span></> : <>In HubSpot <span className="tabular text-faint">contact {c.crmId}</span></>) : crmQueued ? "HubSpot: in the next batch" : "HubSpot: not yet"}
        </li>
        {alerted && <li className="flex items-center gap-1.5"><CheckCircle2 size={16} aria-hidden className="text-good" />{recordOnly ? "Slack alert recorded, not posted" : "Slack alert sent"}</li>}
      </ul>

      <ol className="mt-5 space-y-5 border-t border-line pt-4" aria-label="Messages from this contact">
        {c.messages.map((m) => <MessageRow key={m.id} m={m} shown={shown(m)} />)}
      </ol>

      {c.followups.length > 0 && <Followups list={c.followups} now={now} replied={!!c.repliedAt} recordOnly={recordOnly} />}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-sm text-muted">
          {c.repliedAt ? <>Replied {relative(c.repliedAt, now)}. Follow-ups still due will stop.</> : "Write back as this lead to stop the follow-ups."}
        </p>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onReply(c)} disabled={busy}>
          <MessageSquareReply size={16} aria-hidden /> Reply as {c.name?.split(" ")[0] ?? "the lead"}
        </button>
      </div>
    </article>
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
        <time className="tabular" dateTime={m.receivedAt}>{clockTime(m.receivedAt)}</time>
        {l?.merged && shown >= 2 && (
          <span className="chip bg-shield-soft text-shield">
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

function Followups({ list, now, replied, recordOnly }: { list: Followup[]; now: string; replied: boolean; recordOnly: boolean }) {
  const days = [0, 2, 5];
  return (
    <section className="mt-5 border-t border-line pt-4" aria-label="Follow-ups">
      <h4 className="text-sm font-semibold">Follow-ups</h4>
      <ol className="mt-2 grid gap-2 sm:grid-cols-3">
        {list.map((f) => {
          const willStop = f.state === "scheduled" && replied && f.n > 1;
          const Icon = f.state === "sent" ? CheckCircle2 : f.state === "stopped" || willStop ? CircleSlash : CalendarClock;
          return (
            <li key={f.n} className="rounded-panel bg-surface-2 px-3 py-2 text-sm" title={f.text}>
              <div className="flex items-center gap-1.5 font-medium">
                <Icon size={15} aria-hidden className={f.state === "sent" ? "text-good" : "text-faint"} />
                Day {days[f.n - 1] ?? f.n}
              </div>
              <p className="tabular mt-0.5 text-xs text-muted">
                {f.state === "sent" ? `${recordOnly ? "Due and recorded" : "Sent"} ${f.sentAt ? clockDay(f.sentAt) : ""}`
                  : f.state === "stopped" ? `Stopped: ${f.stoppedReason ?? "stopped"}`
                  : willStop ? "Will stop: lead replied"
                  : `Due ${relative(f.dueAt, now)}`}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function PendingCard({ m, shown }: { m: Message; shown: number }) {
  return (
    <article className="card arrive p-4 sm:p-5" aria-label={`New ${CHANNEL_NAME[m.channel]} message, being processed`}>
      <ol><MessageRow m={m} shown={shown} /></ol>
    </article>
  );
}

export function Filtered({ list }: { list: Message[] }) {
  if (!list.length) return null;
  return (
    <details className="card p-4 sm:p-5">
      <summary className="cursor-pointer text-sm font-medium">Filtered as spam ({list.length}): no CRM record, no alert, no follow-ups</summary>
      <ul className="mt-3 space-y-3">
        {list.map((m) => (
          <li key={m.id} className="text-sm">
            <span className="text-xs text-muted">{CHANNEL_NAME[m.channel]} · {clockTime(m.receivedAt)}</span>
            <p className="break-words text-muted" dir="auto">{m.body}</p>
          </li>
        ))}
      </ul>
    </details>
  );
}
