import type { Channel, Lead, Message, StepName, Tier } from "./types";

export const STEPS: { step: StepName; label: string }[] = [
  { step: "extract", label: "Read" },
  { step: "dedupe", label: "Match" },
  { step: "crm", label: "HubSpot" },
  { step: "notify", label: "Slack" },
  { step: "schedule", label: "Follow-ups" },
  { step: "sheet", label: "Sheet" },
];

/** How many steps of a message have finished, counted in pipeline order (a failed step counts: it's shown). */
export function finished(m: { steps: { step: string; state: string }[] }): number {
  let n = 0;
  for (const { step } of STEPS) {
    const s = m.steps.find((x) => x.step === step);
    if (!s || s.state === "pending" || s.state === "running") break;
    n++;
    if (s.state === "failed") break;
  }
  return n;
}

export const CHANNEL_NAME: Record<Channel, string> = { whatsapp: "WhatsApp", form: "Web form", email: "Email" };

export const TIER_NAME: Record<Tier, string> = { hot: "Hot", warm: "Warm", cold: "Cold", spam: "Spam" };

export function duration(from: string | null, to: string | null): string {
  if (!from || !to) return "";
  const ms = Math.max(0, new Date(to).getTime() - new Date(from).getTime());
  return ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`;
}

/** A step's time. A replayed AI read takes no time, so it shows the live model's time from the recording instead
 * (the caller labels it with LIVE_TIME). */
export const LIVE_TIME = "live model time";

export function stepTime(s: { step: string; startedAt: string | null; doneAt: string | null; liveMs: number | null }): string {
  if (s.liveMs == null) return duration(s.startedAt, s.doneAt);
  return s.liveMs < 1000 ? `${s.liveMs} ms` : `${(s.liveMs / 1000).toFixed(1)} s`;
}

const time = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short" });
export const clockTime = (iso: string) => time.format(new Date(iso));
export const clockDay = (iso: string) => `${day.format(new Date(iso))}, ${time.format(new Date(iso))}`;

export function money(b: { amount: number; currency: string } | null): string | null {
  if (!b) return null;
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency: b.currency, maximumFractionDigits: 0 }).format(b.amount); }
  catch { return `${b.amount} ${b.currency}`; }
}

const languages = new Intl.DisplayNames(["en"], { type: "language" });
export function languageName(code: string | null): string | null {
  if (!code) return null;
  try { return languages.of(code) ?? code; } catch { return code; }
}

/** "just now", "3 hours ago": a past moment, relative to the sandbox clock. */
export function relative(iso: string, nowIso: string): string {
  const diff = new Date(iso).getTime() - new Date(nowIso).getTime();
  const abs = Math.abs(diff);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (abs < 60_000) return "just now";
  if (abs < 3_600_000) return rtf.format(Math.round(diff / 60_000), "minute");
  if (abs < 86_400_000) return rtf.format(Math.round(diff / 3_600_000), "hour");
  return rtf.format(Math.round(diff / 86_400_000), "day");
}

/**
 * What to say instead of the tier when the score behind it means nothing: the AI wrongly called the lead spam, or
 * never answered. Null when the score stands.
 */
export function unscored(l: Pick<Lead, "tier" | "review">): string | null {
  if (l.tier === "hot") return null;
  if (l.review.some((r) => r.kind === "released")) return "Marked not spam";
  return l.review.some((r) => r.kind === "not-spam" || r.kind === "unread") ? "Check this lead" : null;
}

/** One trip along the route: a message released with "Not spam" runs it again. */
export const runOf = (m: Message) => `${m.id}${m.lead?.review.some((r) => r.kind === "released") ? ":released" : ""}`;
