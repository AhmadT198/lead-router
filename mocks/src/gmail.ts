// Gmail API, just what the poller uses: profile, labels, history (messageAdded), messages.get (format=full).
// Test helper: POST /_gmail/deliver { from, subject, text, label? } drops a message in the inbox.
// Its history id keeps counting across /_reset, as Gmail's does, so a poller's saved position stays valid.
import type { FastifyInstance } from "fastify";

type Msg = { id: string; historyId: number; labelIds: string[]; from: string; subject: string; text: string; internalDate: number };
const LABELS = [{ id: "INBOX", name: "INBOX", type: "system" }, { id: "Label_leads", name: "Leads", type: "user" }];

export function registerGmail(app: FastifyInstance) {
  let historyId = 1000;
  const messages: Msg[] = [];
  const base = "/gmail/v1/users/me";
  const b64 = (s: string) => Buffer.from(s).toString("base64url");

  app.get(`${base}/profile`, async () => ({ emailAddress: "leads@pixel-pine.example", messagesTotal: messages.length, historyId: String(historyId) }));
  app.get(`${base}/labels`, async () => ({ labels: LABELS }));
  app.get(`${base}/history`, async (req, reply) => {
    const q = req.query as { startHistoryId?: string; labelId?: string; pageToken?: string; maxResults?: string };
    const start = Number(q.startHistoryId);
    if (!Number.isFinite(start) || start < 1000) return reply.code(404).send({ error: { code: 404, message: "Requested entity was not found." } });
    const max = Number(q.maxResults ?? 100);
    const from = Number(q.pageToken ?? 0);
    const hits = messages.filter((m) => m.historyId > start && (!q.labelId || m.labelIds.includes(q.labelId)));
    const page = hits.slice(from, from + max);
    return {
      history: page.map((m) => ({ id: String(m.historyId), messagesAdded: [{ message: { id: m.id, threadId: m.id, labelIds: m.labelIds } }] })),
      historyId: String(historyId),
      ...(from + max < hits.length ? { nextPageToken: String(from + max) } : {}),
    };
  });
  app.get(`${base}/messages/:id`, async (req, reply) => {
    const m = messages.find((x) => x.id === (req.params as { id: string }).id);
    if (!m) return reply.code(404).send({ error: { code: 404, message: "Not Found" } });
    return {
      id: m.id, threadId: m.id, labelIds: m.labelIds, historyId: String(m.historyId), internalDate: String(m.internalDate),
      payload: {
        mimeType: "multipart/alternative",
        headers: [{ name: "From", value: m.from }, { name: "Subject", value: m.subject }, { name: "To", value: "leads@pixel-pine.example" }],
        parts: [
          { mimeType: "text/plain", body: { data: b64(m.text), size: m.text.length } },
          { mimeType: "text/html", body: { data: b64(`<p>${m.text}</p>`), size: m.text.length + 7 } },
        ],
      },
    };
  });
  app.post("/_gmail/deliver", async (req) => {
    const b = req.body as { from: string; subject?: string; text: string; label?: string };
    historyId += 1;
    const id = `18f${historyId.toString(16)}${Math.random().toString(16).slice(2, 8)}`;
    const labelIds = ["INBOX", ...(b.label === undefined || b.label === "Leads" ? ["Label_leads"] : [])];
    messages.push({ id, historyId, labelIds, from: b.from, subject: b.subject ?? "Inquiry", text: b.text, internalDate: Date.now() });
    return { id, historyId };
  });
}
