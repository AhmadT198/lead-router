// The email channel: poll Gmail for new messages with the "Leads" label (a Gmail filter puts them there).
// Called every 15 minutes by a scheduler (GitHub Actions) with CRON_SECRET. Uses Gmail's history API from the
// last position we saved, so each poll reads only what's new. The Gmail message id is the externalId, so a
// message read twice (a poll that crashed before saving its position) is still stored once.
import { db } from "@lr/db";
import type { InboundMessage } from "@lr/core";
import { config } from "./config";
import { googleAccessToken } from "./google";
import { intake } from "./intake";
import { cronAuthorized } from "./jobs-http";
import { queue } from "./queue";
import { defaultTenant } from "./tenant";

const POSITION = "gmail:historyId";
type GmailPart = { mimeType?: string; body?: { data?: string }; parts?: GmailPart[]; headers?: { name: string; value: string }[] };
type GmailMessage = { id: string; internalDate?: string; payload?: GmailPart };

async function gmail<T>(path: string): Promise<{ status: number; body: T }> {
  const c = config();
  const token = c.GMAIL_MODE === "real" ? await googleAccessToken() : "mock-token";
  const base = c.GMAIL_MODE === "real" ? "https://gmail.googleapis.com/gmail" : c.GMAIL_BASE_URL;
  const r = await fetch(`${base}/v1/users/me${path}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(15_000) });
  if (r.status !== 404 && !r.ok) throw new Error(`Gmail answered ${r.status} for ${path.split("?")[0]}`);
  return { status: r.status, body: (await r.json()) as T };
}

/** "Ana Kovac <ana.k@mailbox.example>" -> name and address. */
export function parseFrom(v: string): { name?: string; email?: string } {
  const m = v.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  if (m) return { name: m[1]!.trim() || undefined, email: m[2]!.trim() };
  return { email: v.trim() || undefined };
}
/** The text/plain body (first one found), else the HTML with tags stripped. */
export function bodyText(p: GmailPart | undefined): string {
  const find = (q: GmailPart | undefined, type: string): string | undefined => {
    if (!q) return undefined;
    if (q.mimeType === type && q.body?.data) return Buffer.from(q.body.data, "base64url").toString("utf8");
    for (const c of q.parts ?? []) { const t = find(c, type); if (t) return t; }
    return undefined;
  };
  const text = find(p, "text/plain") ?? find(p, "text/html")?.replace(/<[^>]+>/g, " ") ?? "";
  // Drop the quoted history of a reply ("On … wrote:" and "> " lines): the new text is what matters.
  const cut = text.split(/\r?\n(?:On .+wrote:|-{2,} ?Original Message)/)[0]!;
  return cut.split(/\r?\n/).filter((l) => !l.startsWith(">")).join("\n").trim().slice(0, 4000);
}

export async function pollGmail(): Promise<{ read: number; queued: number; duplicates: number; started?: boolean }> {
  const saved = await db().keyValue.findUnique({ where: { key: POSITION } });
  const save = (v: string) => db().keyValue.upsert({ where: { key: POSITION }, create: { key: POSITION, value: v }, update: { value: v } });
  if (!saved) {
    // First run: start from now. Old mail in the label is not imported.
    const p = await gmail<{ historyId: string }>("/profile");
    await save(p.body.historyId);
    return { read: 0, queued: 0, duplicates: 0, started: true };
  }
  const labels = await gmail<{ labels: { id: string; name: string }[] }>("/labels");
  const label = labels.body.labels.find((l) => l.name === config().GMAIL_LABEL);
  if (!label) throw new Error(`Gmail label "${config().GMAIL_LABEL}" not found`);

  const ids: string[] = [];
  let latest = saved.value;
  let page: string | undefined;
  do {
    const q = new URLSearchParams({ startHistoryId: saved.value, historyTypes: "messageAdded", labelId: label.id, maxResults: "100", ...(page ? { pageToken: page } : {}) });
    const h = await gmail<{ history?: { messagesAdded?: { message: { id: string } }[] }[]; historyId: string; nextPageToken?: string }>(`/history?${q}`);
    if (h.status === 404) {
      // Our position is too old (Gmail keeps about a week of history): start again from now and say so.
      const p = await gmail<{ historyId: string }>("/profile");
      await save(p.body.historyId);
      console.warn("gmail: saved history position expired; restarted from now (messages in the gap were not read)");
      return { read: 0, queued: 0, duplicates: 0, started: true };
    }
    for (const e of h.body.history ?? []) for (const a of e.messagesAdded ?? []) if (!ids.includes(a.message.id)) ids.push(a.message.id);
    latest = h.body.historyId;
    page = h.body.nextPageToken;
  } while (page);

  const messages: InboundMessage[] = [];
  for (const id of ids) {
    const { status, body: m } = await gmail<GmailMessage>(`/messages/${id}?format=full`);
    if (status === 404) continue; // deleted since
    const header = (n: string) => m.payload?.headers?.find((h) => h.name.toLowerCase() === n)?.value ?? "";
    const text = bodyText(m.payload);
    if (!text) continue;
    const subject = header("subject");
    messages.push({
      channel: "email", externalId: m.id, from: parseFrom(header("from")),
      body: subject && !/^(re|fwd?):/i.test(subject) ? `${subject}\n\n${text}`.slice(0, 4000) : text,
      receivedAt: new Date(Number(m.internalDate ?? Date.now())).toISOString(),
    });
  }
  const t = await defaultTenant();
  const results = await intake(messages, { tenantId: t.id, sandboxId: "" }, queue());
  await save(latest); // only after everything is stored: a crash before this re-reads, and intake dedupes
  return { read: ids.length, queued: results.filter((r) => r.status === "queued").length, duplicates: results.filter((r) => r.status === "duplicate").length };
}

export async function gmailPollPost(req: Request): Promise<Response> {
  if (!cronAuthorized(req)) return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  return Response.json({ ok: true, ...(await pollGmail()) });
}
