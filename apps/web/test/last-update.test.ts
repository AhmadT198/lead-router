import { describe, expect, it } from "vitest";
import { countLine, lastUpdate, newsOf, viewOf } from "../app/_demo/last-update";
import type { Contact, Followup, Message } from "../app/_demo/types";

const DAY = 86_400_000;
const T0 = Date.parse("2026-12-27T04:00:00Z");
const at = (days: number) => new Date(T0 + days * DAY).toISOString();
const f = (n: number, o: Partial<Followup> = {}): Followup => ({
  id: `f${n}`, n, dueAt: at([0, 2, 5][n - 1]!), state: "scheduled", sentAt: null, stoppedReason: null, channel: "whatsapp", text: "Hi", approval: "pending", approvedAt: null, originalText: null, ...o,
});
const sent = (n: number, day: number) => f(n, { state: "sent", approval: "approved", approvedAt: at(day), sentAt: at(day) });
const rejected = (n: number) => f(n, { state: "stopped", approval: "rejected", stoppedReason: "rejected by you" });
const msg = (need: string, o: Partial<Message> = {}) => ({ id: "m", channel: "whatsapp", demoReply: true, lead: { merged: true, need }, ...o }) as Message;
const say = (c: Partial<Contact>, day: number, read = true) => lastUpdate({ repliedAt: null, messages: [], followups: [], ...c }, at(day), 86_400, () => read);

describe("the card's last update", () => {
  it("names the last follow-up sent, and that nobody replied", () => {
    expect(say({ followups: [sent(1, 0), sent(2, 2), f(3)] }, 4)).toMatchObject({ kind: "sent", text: "Day 2 sent 2 days ago, no reply yet" });
  });
  it("says what the reply asked for", () => {
    const c = { followups: [sent(1, 0), sent(2, 2), f(3)], repliedAt: at(3), messages: [msg("Asks for a meeting this Friday")] };
    expect(say(c, 5)).toEqual({ kind: "reply", text: "Replied 2 days ago", said: "Asks for a meeting this Friday." });
    expect(say(c, 5, false)).toEqual({ kind: "reply", text: "Replied 2 days ago", said: null }); // not read yet on the page
  });
  it("names the channel when a new message, not the reply button, joined the card", () => {
    expect(say({ followups: [sent(1, 0)], repliedAt: at(1), messages: [msg("Three locations.", { demoReply: false, channel: "form" })] }, 1)).toEqual({ kind: "reply", text: "Wrote again by web form just now", said: "Three locations." });
  });
  it("a day 0 message approved after their reply is the latest, and doesn't claim there was no reply", () => {
    expect(say({ followups: [sent(1, 2), f(2), f(3)], repliedAt: at(1), messages: [msg("x")] }, 2)).toMatchObject({ kind: "sent", text: "Day 0 sent just now" });
  });
  it("before anything is sent: waiting, approved ahead, on Auto-send, or all turned down", () => {
    expect(say({ followups: [f(1), f(2), f(3)] }, 0)).toMatchObject({ kind: "waiting", text: "Day 0 message needs your approval" });
    expect(say({ followups: [rejected(1), f(2, { approval: "approved", approvedAt: at(0) }), f(3)] }, 0)).toMatchObject({ kind: "approved", text: "Day 2 approved, due in 2 days" });
    expect(say({ followups: [f(1, { approval: "approved" })] }, 0)).toMatchObject({ kind: "approved", text: "Day 0 message due now" });
    expect(say({ followups: [rejected(1), rejected(2), rejected(3)] }, 0)).toMatchObject({ kind: "none", text: "Every follow-up was turned down, nothing sent" });
    expect(say({}, 0)).toBeNull();
  });
  it("counts what the dropdown holds", () => {
    const list = [sent(1, 0), rejected(2), f(3)];
    expect(countLine(list.map((x) => viewOf(x, null, at(2))))).toBe("1 sent, 1 to come, 1 rejected");
    expect(countLine(list.map((x) => viewOf(x, at(1), at(2))))).toBe("1 sent, 1 rejected, 1 cancelled");
  });
  it("asks for one approval at a time, each on its day", () => {
    const c = { followups: [sent(1, 0), f(2), f(3)] };
    expect(say(c, 1)).toMatchObject({ kind: "sent" });
    expect(say(c, 2)).toEqual({ kind: "waiting", text: "Day 2 message needs your approval", said: "Day 0 sent 2 days ago, no reply yet." });
    expect(say(c, 5)).toMatchObject({ text: "2 messages need your approval" });
    expect(say({ followups: [f(1), f(2)], repliedAt: at(0), messages: [msg("Wants a call")] }, 0)).toEqual({ kind: "waiting", text: "Day 0 message needs your approval", said: "Replied just now. Wants a call." });
    expect(say({ followups: [rejected(1), f(2), f(3)] }, 0)).toMatchObject({ kind: "approved", text: "Day 2 message due in 2 days" });
    expect([0, 2, 5].map((d) => viewOf(f(3), null, at(d)))).toEqual(["later", "later", "waiting"]);
    expect(viewOf(f(2), at(1), at(2))).toBe("cancelled"); // they replied: nothing left to approve
  });
  it("rings for what happened by itself, not for what the visitor did", () => {
    const none = { repliedAt: null, messages: [], followups: [] };
    expect(newsOf(none)).toBeNull();
    expect(newsOf({ ...none, followups: [sent(1, 0)] })).toBeNull(); // approved by hand, sent at once
    expect(newsOf({ ...none, followups: [f(1, { state: "sent", approval: "approved", sentAt: at(0) })] })).toBe("sent:f1"); // Auto-send
    expect(newsOf({ ...none, followups: [sent(1, 0)], repliedAt: at(1), messages: [msg("x")] })).toBe("wrote:m");
  });
});
