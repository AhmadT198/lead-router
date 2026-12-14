"use client";
// Where the visitor plays the lead: pick a channel, load a sample message or write one, send it. Each composed
// message has one id (made here), so a double-click or "Deliver it again" is the same message, and intake ignores it.
import { useId, useRef, useState } from "react";
import { Mail, MessageCircle, PanelTop, Send } from "lucide-react";
import type { Channel, Preset } from "./types";
import { CHANNEL_NAME } from "./format";

type Fields = { name: string; email: string; phone: string; text: string };
const EMPTY: Fields = { name: "", email: "", phone: "", text: "" };
const TABS: { channel: Channel; icon: typeof Mail }[] = [
  { channel: "whatsapp", icon: MessageCircle }, { channel: "form", icon: PanelTop }, { channel: "email", icon: Mail },
];
const SEND_LABEL: Record<Channel, string> = { whatsapp: "Send WhatsApp message", form: "Submit the form", email: "Send the email" };
export type SendBody = { submissionId: string; channel: Channel; presetId?: string } & Partial<Fields>;
export type SendOutcome = { ok: boolean; status?: "queued" | "duplicate"; error?: string; field?: string };

export function Composer({ presets, aiMode, onSend, freeTextOff = "" }: {
  presets: Preset[]; aiMode: string; onSend: (b: SendBody) => Promise<SendOutcome>;
  /** Why the visitor's own text can't be sent right now (the day's model budget is spent); empty when it can. */
  freeTextOff?: string;
}) {
  const [channel, setChannel] = useState<Channel>("whatsapp");
  const [fields, setFields] = useState<Fields>(EMPTY);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<{ field?: string; text: string } | null>(null);
  const [last, setLast] = useState<{ body: SendBody; note: string } | null>(null);
  const submission = useRef(crypto.randomUUID());
  const id = useId();
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const choose = (c: Channel) => { setChannel(c); setPresetId(null); setFields(EMPTY); setError(null); submission.current = crypto.randomUUID(); };
  const load = (p: Preset) => {
    setPresetId(p.id);
    setFields({ name: p.from.name ?? "", email: p.from.email ?? "", phone: p.from.phone ?? "", text: p.body });
    setError(null);
    submission.current = crypto.randomUUID();
  };
  const edit = (k: keyof Fields, v: string) => { setFields((f) => ({ ...f, [k]: v })); setPresetId(null); };

  async function send(body: SendBody, again: boolean) {
    setSending(true);
    setError(null);
    const r = await onSend(body).catch(() => ({ ok: false, error: "The server didn't answer. Check that the web app is running, then send again." }) as SendOutcome);
    setSending(false);
    if (!r.ok) { setError({ field: r.field, text: r.error ?? "That didn't go through." }); return; }
    const note = r.status === "duplicate"
      ? "Ignored: this message id was already received. Nothing new was queued."
      : again ? "Queued." : "Received and queued. Watch the board.";
    setLast({ body, note });
    if (!again) submission.current = crypto.randomUUID(); // the next message is a new one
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

  return (
    <section aria-labelledby={`${id}-h`} className="card p-4 sm:p-5">
      <h2 id={`${id}-h`} className="text-lg font-semibold">Send an inquiry</h2>
      <p className="mt-1 text-sm text-muted">You are the lead. Pick how you get in touch.</p>

      <div role="tablist" aria-label="Channel" className="mt-4 grid grid-cols-3 gap-1 rounded-control bg-surface-2 p-1">
        {TABS.map(({ channel: c, icon: Icon }, i) => (
          <button
            key={c} type="button" role="tab" id={`${id}-tab-${c}`} aria-selected={channel === c} aria-controls={`${id}-panel`}
            tabIndex={channel === c ? 0 : -1} ref={(el) => { tabRefs.current[c] = el; }}
            onClick={() => choose(c)} onKeyDown={(e) => onTabKey(e, i)}
            className={`flex min-h-[40px] items-center justify-center gap-1.5 rounded-[6px] px-2 text-sm font-medium transition-colors ${
              channel === c ? "bg-surface text-text shadow-[0_1px_2px_rgb(0_0_0/0.08)]" : "text-muted hover:text-text"
            }`}
          >
            <Icon size={16} aria-hidden /> <span className="truncate">{CHANNEL_NAME[c]}</span>
          </button>
        ))}
      </div>

      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${channel}`}>
        <h3 className="mt-4 text-sm font-semibold">Sample messages</h3>
        <ul className="mt-2 flex flex-col gap-1.5">
          {samples.map((p) => (
            <li key={p.id}>
              <button
                type="button" onClick={() => load(p)} aria-pressed={presetId === p.id}
                className={`flex min-h-[44px] w-full items-center justify-between gap-3 rounded-control border px-3 py-1.5 text-left text-sm transition-colors ${
                  presetId === p.id ? "border-accent bg-accent-soft text-accent-text" : "border-line hover:border-line-strong hover:bg-surface-2"
                }`}
              >
                <span className="min-w-0 truncate font-medium">{p.label}</span>
                <span className="shrink-0 text-xs text-muted">{p.from.name ?? p.from.email ?? p.from.phone}</span>
              </button>
            </li>
          ))}
        </ul>

        <form className="mt-4 space-y-3" onSubmit={submit} noValidate>
          <h3 className="text-sm font-semibold">{presetId ? "The message" : "Or write your own"}</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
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
              id={`${id}-text`} className="field min-h-[88px] resize-y" rows={3} maxLength={1000} value={fields.text} dir="auto"
              onChange={(e) => edit("text", e.target.value)} aria-invalid={!!err("text")} aria-describedby={err("text")}
            />
          </div>
          {error && <p id={`${id}-err`} className="text-sm text-danger" role="alert">{error.text}</p>}
          {!presetId && aiMode === "mock" && fields.text && (
            <p className="text-xs text-muted">This local build reads your own text with a simple rule-based stand-in for the model.</p>
          )}
          {!presetId && freeTextOff && <p className="text-sm text-muted">{freeTextOff}</p>}
          <button type="submit" className="btn btn-primary w-full" disabled={sending || (!presetId && !!freeTextOff)}>
            <Send size={16} aria-hidden /> {sending ? "Sending…" : SEND_LABEL[channel]}
          </button>
        </form>

        <div aria-live="polite" className="mt-3 min-h-[1.25rem] text-sm">
          {last && (
            <div className="flex flex-wrap items-center justify-between gap-2">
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
    <div className={`min-w-0 ${wide ? "sm:col-span-2 lg:col-span-1 xl:col-span-2" : ""}`}>
      <label className="label" htmlFor={id}>{label}</label>
      <input
        id={id} className="field" type={type} value={value} placeholder={placeholder} autoComplete={autoComplete ?? "off"}
        onChange={(e) => onChange(e.target.value)} aria-invalid={!!errorId} aria-describedby={errorId}
      />
    </div>
  );
}
