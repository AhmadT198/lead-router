"use client";
// Where the visitor plays the lead: pick an inlet (channel), pick a sample message or write one, send it. A sample is
// picked from the start, so a first visit is one press. Each composed message has one id (made here), so a
// double-click or "Deliver it again" is the same message, and intake ignores it.
import { useId, useRef, useState } from "react";
import { Lock, Mail, MessageCircle, PanelTop, PenLine, Send } from "lucide-react";
import type { Channel, Preset } from "./types";
import { CHANNEL_NAME } from "./format";

type Fields = { name: string; email: string; phone: string; text: string };
const EMPTY: Fields = { name: "", email: "", phone: "", text: "" };
const TABS: { channel: Channel; icon: typeof Mail }[] = [
  { channel: "whatsapp", icon: MessageCircle }, { channel: "form", icon: PanelTop }, { channel: "email", icon: Mail },
];
const SEND_LABEL: Record<Channel, string> = { whatsapp: "Send demo WhatsApp message", form: "Submit the demo form", email: "Send the demo email" };
export type SendBody = { submissionId: string; channel: Channel; presetId?: string } & Partial<Fields>;
export type SendOutcome = { ok: boolean; status?: "queued" | "duplicate"; error?: string; field?: string };

export function Composer({ presets, aiMode, onSend, freeTextOff = "", ownLeft = null }: {
  presets: Preset[]; aiMode: string; onSend: (b: SendBody) => Promise<SendOutcome>;
  /** Why the visitor's own text can't be sent right now (the day's model budget is spent); empty when it can. */
  freeTextOff?: string;
  /** Leads of their own left today (null: no limit here). */
  ownLeft?: number | null;
}) {
  const firstOf = (c: Channel) => presets.find((p) => p.channel === c)?.id ?? null;
  const [channel, setChannel] = useState<Channel>("whatsapp");
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [presetId, setPresetId] = useState<string | null>(() => firstOf("whatsapp"));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ field?: string; text: string } | null>(null);
  const [last, setLast] = useState<{ body: SendBody; note: string } | null>(null);
  const submission = useRef(crypto.randomUUID());
  const id = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const preset = presets.find((p) => p.id === presetId) ?? null;

  const fresh = () => { setError(null); submission.current = crypto.randomUUID(); };
  const choose = (c: Channel) => { setChannel(c); setPresetId(firstOf(c)); setFields(EMPTY); fresh(); };
  const pick = (p: Preset) => { setPresetId(p.id); fresh(); };
  const writeOwn = (from?: Preset) => {
    setPresetId(null);
    setFields(from ? { name: from.from.name ?? "", email: from.from.email ?? "", phone: from.from.phone ?? "", text: from.body } : EMPTY);
    fresh();
  };
  const edit = (k: keyof Fields, v: string) => setFields((f) => ({ ...f, [k]: v }));

  async function send(body: SendBody, again: boolean) {
    setSending(true);
    setError(null);
    const r = await onSend(body).catch(() => ({ ok: false, error: "The server didn't answer. Check that the web app is running, then send again." }) as SendOutcome);
    setSending(false);
    if (!r.ok) { setError({ field: r.field, text: r.error ?? "That didn't go through." }); return; }
    const note = r.status === "duplicate"
      ? "Ignored: this message id was already received. Nothing new was queued."
      : again ? "Queued." : "Received and queued. Watch the route.";
    setLast({ body, note });
    if (!again) {
      submission.current = crypto.randomUUID(); // the next message is a new one
      if (!body.presetId) setFields(EMPTY); // sent: the boxes clear for the next one (a refused send keeps what was typed)
    }
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const body: SendBody = presetId
      ? { submissionId: submission.current, channel, presetId }
      : { submissionId: submission.current, channel, ...fields };
    void send(body, false);
  };

  const onTabKey = (e: React.KeyboardEvent, i: number) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    const next = TABS[(i + d + TABS.length) % TABS.length]!.channel;
    choose(next);
    tabRefs.current[next]?.focus();
  };

  const err = (f: string) => (error?.field === f ? `${id}-err` : undefined);
  const samples = presets.filter((p) => p.channel === channel);
  const ticket = (on: boolean) =>
    `flex min-h-[44px] w-full items-center justify-between gap-3 rounded-control border px-3 py-1.5 text-left text-sm transition-colors ${
      on ? "border-amber bg-surface text-on-ink" : "border-line text-muted hover:border-line-strong hover:text-on-ink"
    }`;

  return (
    <section aria-labelledby={`${id}-h`} className="min-w-0">
      {/* On a phone the "Send a lead" tab above already says this: kept for screen readers, hidden to save the room. */}
      <div className="flex items-baseline justify-between gap-3 max-sm:sr-only">
        <h3 id={`${id}-h`} className="display text-xl">Pick a sample lead</h3>
        <p className="text-sm text-muted">You play the lead.</p>
      </div>

      <div role="tablist" aria-label="Channel" className="grid sm:mt-3 grid-cols-3 border-b border-line">
        {TABS.map(({ channel: c, icon: Icon }, i) => (
          <button
            key={c} type="button" role="tab" id={`${id}-tab-${c}`} aria-selected={channel === c} aria-controls={`${id}-panel`}
            tabIndex={channel === c ? 0 : -1} ref={(el) => { tabRefs.current[c] = el; }}
            onClick={() => choose(c)} onKeyDown={(e) => onTabKey(e, i)}
            className={`relative -mb-px flex min-h-[44px] items-center justify-center gap-1.5 border-b-2 px-1 text-sm font-semibold transition-colors ${
              channel === c ? "border-amber text-on-ink" : "border-transparent text-muted hover:text-on-ink"
            }`}
          >
            <Icon size={16} aria-hidden /> <span className="truncate">{CHANNEL_NAME[c]}</span>
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${channel}`}>
        <ul className="mt-3 flex flex-col gap-1.5">
          {samples.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => pick(p)} aria-pressed={presetId === p.id} className={ticket(presetId === p.id)}>
                <span className="min-w-0 truncate font-semibold">{p.label}</span>
                <span className="shrink-0 text-xs">{p.from.name ?? p.from.email ?? p.from.phone}</span>
              </button>
            </li>
          ))}
          <li>
            <button type="button" onClick={() => writeOwn()} aria-pressed={!presetId} className={ticket(!presetId)}>
              <span className="flex min-w-0 items-center gap-2 font-semibold"><PenLine size={15} aria-hidden /> Write your own</span>
              <span className="shrink-0 text-xs">{ownLeft === 0 ? "0 left today" : freeTextOff ? "off right now" : ownLeft !== null ? `live AI · ${ownLeft} left today` : "live AI model"}</span>
            </button>
          </li>
        </ul>

        <form className="mt-3 space-y-3" onSubmit={submit} noValidate>
          {preset ? (
            <div className="rounded-control bg-surface px-3 py-2.5">
              <p className="text-xs text-muted">From {[preset.from.name, preset.from.phone ?? preset.from.email].filter(Boolean).join(" · ")}</p>
              <blockquote className="mt-1 line-clamp-2 text-[0.9375rem] leading-snug text-on-ink sm:line-clamp-3" dir="auto">{preset.body}</blockquote>
              <button type="button" className="mt-1 text-xs font-semibold text-accent underline" onClick={() => writeOwn(preset)}>Edit this message</button>
            </div>
          ) : (
            <>
              {freeTextOff && (
                <p className="rounded-control border border-line px-3 py-2 text-sm text-on-ink" role="status">
                  <Lock size={14} aria-hidden className="mr-1.5 inline-block align-[-2px] text-muted" />{freeTextOff}
                </p>
              )}
              <fieldset disabled={!!freeTextOff} className="space-y-3 disabled:opacity-45">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="Name" value={fields.name} onChange={(v) => edit("name", v)} autoComplete="off" />
                {channel !== "email" && (
                  <Field label={channel === "whatsapp" ? "WhatsApp number" : "Phone"} type="tel" value={fields.phone} onChange={(v) => edit("phone", v)}
                    errorId={err("phone")} placeholder="+1 555 0100 777" />
                )}
                {channel !== "whatsapp" && (
                  <Field label="Email" type="email" value={fields.email} onChange={(v) => edit("email", v)} errorId={err("email")} placeholder="you@company.example"
                    wide={channel === "form"} />
                )}
              </div>
              <div>
                <label className="label" htmlFor={`${id}-text`}>Message</label>
                <textarea
                  id={`${id}-text`} className="field min-h-[84px] resize-y" rows={3} maxLength={1000} value={fields.text} dir="auto"
                  onChange={(e) => edit("text", e.target.value)} aria-invalid={!!err("text")} aria-describedby={err("text")}
                />
              </div>
              </fieldset>
            </>
          )}
          {error && <p id={`${id}-err`} className="text-sm text-danger" role="alert">{error.text}</p>}
          <button type="submit" className="btn btn-primary w-full" disabled={sending || (!presetId && !!freeTextOff)}>
            <Send size={16} aria-hidden /> {sending ? "Sending…" : SEND_LABEL[channel]}
          </button>
        </form>

        {aiMode === "recorded" && <p className="mt-2 text-xs text-muted">AI answers for the samples are recorded from the live model.</p>}
        <div aria-live="polite" className="mt-2 min-h-[2.25rem] text-sm">
          {last && (
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <span className="text-muted">{last.note}</span>
              <button type="button" className="btn btn-quiet btn-sm" disabled={sending} onClick={() => void send(last.body, true)}>
                Deliver it again
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function Field({ label, value, onChange, type = "text", errorId, placeholder, autoComplete, wide }: {
  label: string; value: string; onChange: (v: string) => void; type?: string; errorId?: string; placeholder?: string; autoComplete?: string; wide?: boolean;
}) {
  const id = useId();
  return (
    <div className={`min-w-0 ${wide ? "sm:col-span-2" : ""}`}>
      <label className="label" htmlFor={id}>{label}</label>
      <input
        id={id} className="field" type={type} value={value} placeholder={placeholder} autoComplete={autoComplete ?? "off"}
        onChange={(e) => onChange(e.target.value)} aria-invalid={!!errorId} aria-describedby={errorId}
        spellCheck={type === "email" ? false : undefined} inputMode={type === "tel" ? "tel" : type === "email" ? "email" : undefined}
      />
    </div>
  );
}
