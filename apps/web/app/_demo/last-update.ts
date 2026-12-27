// The card's "Last update": one short line on the latest thing that happened with this lead,
// and under it what they said if that was a reply. All times are on the
// board's clock ("Skip ahead 2 days" moves it).
import type { Contact, Followup, Message } from "./types";
import { CHANNEL_NAME, relative } from "./format";

export const FOLLOWUP_DAYS = [0, 2, 5];
export const dayOf = (f: Pick<Followup, "n">) => FOLLOWUP_DAYS[f.n - 1] ?? f.n;

export type FollowupView = "sent" | "waiting" | "later" | "approved" | "rejected" | "cancelled";

/** Where a follow-up stands for the reader. One nobody approved asks for it only on its day: until then it is "later". After a reply the unsent ones are off, though the sender only marks them when due. */
export function viewOf(f: Followup, repliedAt: string | null, now: string): FollowupView {
  if (f.state === "sent") return "sent";
  if (f.approval === "rejected" && f.stoppedReason !== "cancelled by you") return "rejected";
  if (f.state === "stopped" || (repliedAt && f.n > 1)) return "cancelled";
  if (f.approval !== "pending") return "approved";
  return Date.parse(f.dueAt) <= Date.parse(now) ? "waiting" : "later";
}

/** "1 sent, 2 to come": what the closed dropdown holds. */
export function countLine(views: FollowupView[]): string {
  const names: [FollowupView, string][] = [["sent", "sent"], ["approved", "to come"], ["rejected", "rejected"], ["cancelled", "cancelled"]];
  return names.map(([v, name]) => [views.filter((x) => (x === "later" ? "approved" : x) === v).length, name] as const).filter(([n]) => n > 0).map(([n, name]) => `${n} ${name}`).join(", ");
}

export function dueIn(iso: string, now: string, unitSeconds: number): string {
  const n = Math.ceil((new Date(iso).getTime() - new Date(now).getTime()) / (unitSeconds * 1000));
  return n <= 0 ? "due now" : n === 1 ? "due in 1 day" : `due in ${n} days`;
}

export type Update = { kind: "reply" | "sent" | "approved" | "waiting" | "none"; text: string; said: string | null };

/** `read`: whether the page has shown the AI's reading of a message yet (the card fills in with the route's ball). */
export function lastUpdate(c: Pick<Contact, "repliedAt" | "messages" | "followups">, now: string, unitSeconds: number, read: (m: Message) => boolean): Update | null {
  const events: (Update & { at: string })[] = [];
  for (const f of c.followups) {
    const view = viewOf(f, c.repliedAt, now);
    if (view === "sent" && f.sentAt) events.push({ at: f.sentAt, kind: "sent", text: `Day ${dayOf(f)} sent ${relative(f.sentAt, now)}${c.repliedAt ? "" : ", no reply yet"}`, said: null });
    if (view === "approved" && f.approvedAt) events.push({ at: f.approvedAt, kind: "approved", text: `Day ${dayOf(f)} approved, ${dueIn(f.dueAt, now, unitSeconds)}`, said: null });
  }
  if (c.repliedAt) {
    const m = c.messages.filter((x) => x.lead?.merged).at(-1);
    const how = m && !m.demoReply ? `Wrote again by ${m.channel === "whatsapp" ? "WhatsApp" : CHANNEL_NAME[m.channel].toLowerCase()}` : "Replied";
    // What they said, in the AI's one-line reading of that message.
    const said = m && read(m) ? m.lead?.need?.trim() : null;
    events.push({ at: c.repliedAt, kind: "reply", text: `${how} ${relative(c.repliedAt, now)}`, said: said ? (/[.!?…]$/.test(said) ? said : `${said}.`) : null });
  }
  // The latest wins; at the same moment the later one in the list (a higher day, or the reply).
  const latest = events.reduce<(typeof events)[number] | null>((a, e) => (!a || e.at >= a.at ? e : a), null);
  // A message that needs a decision comes first, with what happened before it beside it.
  const views = c.followups.map((f) => viewOf(f, c.repliedAt, now));
  const waiting = c.followups.filter((_, i) => views[i] === "waiting");
  if (waiting.length) {
    return { kind: "waiting", text: waiting.length === 1 ? `Day ${dayOf(waiting[0]!)} message needs your approval` : `${waiting.length} messages need your approval`, said: latest ? `${latest.text}.${latest.said ? ` ${latest.said}` : ""}` : null };
  }
  if (latest) return { kind: latest.kind, text: latest.text, said: latest.said };
  if (!c.followups.length) return null;
  const next = c.followups.filter((_, i) => views[i] === "approved" || views[i] === "later").sort((a, b) => a.n - b.n)[0];
  return next ? { kind: "approved", text: `Day ${dayOf(next)} message ${dueIn(next.dueAt, now, unitSeconds)}`, said: null }
    : { kind: "none", text: "Every follow-up was turned down, nothing sent", said: null };
}

/**
 * The latest thing that happened without the visitor doing it: they wrote back, or a follow-up went out on its day.
 * A stable id, so the card can tell news from what was already seen. A message sent by pressing Approve is not news.
 */
export function newsOf(c: Pick<Contact, "repliedAt" | "messages" | "followups">): string | null {
  const events = c.followups.filter((f) => f.state === "sent" && f.sentAt && (!f.approvedAt || Date.parse(f.sentAt) - Date.parse(f.approvedAt) > 60_000)).map((f) => ({ at: f.sentAt!, id: `sent:${f.id}` }));
  if (c.repliedAt) events.push({ at: c.repliedAt, id: `wrote:${c.messages.filter((m) => m.lead?.merged).at(-1)?.id ?? c.repliedAt}` });
  return events.reduce<(typeof events)[number] | null>((a, e) => (!a || e.at >= a.at ? e : a), null)?.id ?? null;
}
