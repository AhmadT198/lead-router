// The demo's HTTP API: what the page at / calls. Each visitor gets a sandbox, so their board shows only what they sent.
//
// Security rules (the sandbox decides whose rows a request reads and deletes):
//   - The sandbox id comes only from an httpOnly cookie: 128 random bits as hex, made here. Never from the body, the
//     query or the x-lr-sandbox header. A request without a well-formed id gets a fresh one. Someone can set their
//     own cookie to any 32 hex characters, but that only picks their own board: another visitor's id can't be guessed.
//   - Every read and delete filters on that id. The id "" (real, non-demo traffic) is never used here.
//   - POSTs must be JSON, so a cross-site form can't send them without a CORS preflight, and the cookie is SameSite=Lax.
//   - On a public deploy (Vercel, or DEPLOY_ENV=public) a new visitor passes Cloudflare Turnstile once, before a
//     sandbox row exists. A cookie only counts there if its sandbox row exists, so a hand-made cookie can't skip the
//     check. Every POST counts against per-network hourly limits, samples and free text separately, and free text is
//     refused once the day's model budget is spent. Locally, in CI and on kind none of this applies.
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { parseEmail, parseForm, type InboundMessage } from "@lr/core";
import { db } from "@lr/db";
import { byId, PRESETS, REPLY_TEXT } from "./demo-presets";
export { REPLY_TEXT };
import { offsetMs } from "./clock";
import { config, isPublicDeploy } from "./config";
import { simulateWhatsapp, skipAhead } from "./demo";
import { getDeps } from "./deps";
import { recordingFor } from "./recorded";
import { budgetLeft, clientIp, hit, humanCheck, LimitedError, LimitsDownError, networkKey } from "./limits";
import { intake, type IntakeResult } from "./intake";
import { queue } from "./queue";
import { defaultTenant } from "./tenant";

export const SANDBOX_COOKIE = "lr_sb";
const SANDBOX_RE = /^[a-f0-9]{32}$/;

// ---------- sandbox cookie ----------
function cookieSandbox(req: Request): string | null {
  const raw = req.headers.get("cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === SANDBOX_COOKIE) { const id = v.join("="); return SANDBOX_RE.test(id) ? id : null; }
  }
  return null;
}
const newSandboxId = () => randomBytes(16).toString("hex");

function setCookie(res: Response, req: Request, id: string): Response {
  const secure = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  res.headers.append("set-cookie", `${SANDBOX_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400${secure ? "; Secure" : ""}`);
  return res;
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

type Body = Record<string, unknown> | null;
const publicDeploy = () => isPublicDeploy(process.env);

/**
 * Runs `fn` with the caller's sandbox (made if missing) and sets the cookie on the answer when it was new.
 * The body is read here, once: the Turnstile token rides in it on a new visitor's first POST.
 */
async function withSandbox(req: Request, fn: (sandboxId: string, body: Body, net: string) => Promise<Response>, o: { create: boolean }): Promise<Response> {
  let body: Body = null;
  if (req.method === "POST") {
    if (!(req.headers.get("content-type") ?? "").includes("application/json")) return json(415, { ok: false, error: "send JSON" });
    const b = await req.json().catch(() => null);
    body = b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
  }
  const ip = clientIp(req);
  const net = networkKey(ip);
  try {
    let existing = cookieSandbox(req);
    // On a public deploy a cookie counts only if its sandbox was made here (after the bot check), not just well formed.
    if (existing && publicDeploy() && !(await db().sandbox.findUnique({ where: { id: existing }, select: { id: true } }))) existing = null;
    if (req.method === "POST" && publicDeploy()) await hit(getDeps().redis, "network", net);
    if (existing) return await fn(existing, body, net);
    if (!o.create) return json(200, await emptyState());
    const id = newSandboxId();
    if (publicDeploy()) {
      const human = await humanCheck(body?.turnstile, ip);
      if (human === "failed") return json(403, { ok: false, error: "The bot check didn't pass. Please try it again.", code: "turnstile" });
      if (human === "unavailable") return json(503, { ok: false, error: "The bot check couldn't be reached. Please try again in a moment.", code: "turnstile" });
      await hit(getDeps().redis, "new-visitor", net);
      await touchSandbox(id); // the row is what marks this id as checked
    }
    return setCookie(await fn(id, body, net), req, id);
  } catch (e) {
    if (e instanceof LimitedError) return json(429, { ok: false, error: e.message, retryAfterS: e.retryAfterS }, { "retry-after": String(e.retryAfterS) });
    if (e instanceof LimitsDownError) return json(503, { ok: false, error: e.message });
    throw e;
  }
}

async function touchSandbox(sandboxId: string) {
  const t = await defaultTenant();
  await db().sandbox.upsert({ where: { id: sandboxId }, create: { id: sandboxId, tenantId: t.id }, update: { lastSeenAt: new Date() } });
  return t;
}

// ---------- GET /api/demo/state ----------
const unitSeconds = () => config().FOLLOWUP_UNIT_SECONDS;

/** Which outside services are stand-ins here, so the page can say so instead of implying the real thing. */
export function mockedServices(): string[] {
  const c = config();
  const out: string[] = [];
  if (c.AI_MODE === "mock") out.push("the AI model");
  if (c.OUTBOUND === "record") return out; // nothing is sent anywhere: see `recordOnly`
  if (!c.HUBSPOT_BASE_URL.includes("hubapi.com")) out.push("HubSpot");
  if (c.SLACK_MODE === "mock") out.push("Slack");
  if (c.SHEETS_MODE === "mock") out.push("Google Sheets");
  if (c.FOLLOWUP_MODE === "mock") out.push("follow-up sending");
  return out;
}

// The day's model budget, for the page. Cached for 30 s: the board polls often and each read is a Redis command.
let budgetCache: { at: number; v: Awaited<ReturnType<typeof budgetLeft>> } | undefined;
async function budget() {
  if (config().AI_MODE === "mock") return null;
  if (!budgetCache || Date.now() - budgetCache.at > 30_000) {
    try { budgetCache = { at: Date.now(), v: await budgetLeft(getDeps().redis) }; } catch { return { used: 0, limit: config().DAILY_LLM_CALLS, left: 0, resetsInS: 0 }; }
  }
  return budgetCache.v;
}

/** What the page needs besides the board: modes, whether a bot check is due, whether free text is open. */
async function meta(hasBoard: boolean) {
  const b = await budget();
  return {
    ok: true, aiMode: config().AI_MODE, mocked: mockedServices(), recordOnly: config().OUTBOUND === "record", unitSeconds: unitSeconds(),
    hasBoard, needsHumanCheck: !hasBoard && publicDeploy() && !!config().TURNSTILE_SECRET_KEY,
    budget: b && { left: b.left, limit: b.limit, resetsInS: b.resetsInS }, freeText: !b || b.left > 0,
  };
}
async function emptyState() {
  return { ...(await meta(false)), now: new Date().toISOString(), offsetMs: 0, inFlight: 0, contacts: [], filtered: [], pending: [] };
}

export const demoStateGet = (req: Request) => withSandbox(req, async (sb) => json(200, await demoState(sb)), { create: false });

export async function demoState(sandboxId: string) {
  if (!sandboxId) throw new Error("demo state needs a sandbox");
  const off = await offsetMs(sandboxId);
  const [messages, contacts] = await Promise.all([
    db().inboundMessage.findMany({ // the newest 200, then oldest first for display
      where: { sandboxId }, orderBy: { createdAt: "desc" }, take: 200,
      include: { lead: { include: { steps: true } } },
    }).then((rows) => rows.reverse()),
    db().contact.findMany({
      where: { sandboxId }, orderBy: { lastInboundAt: "desc" }, take: 100,
      include: { followups: { orderBy: { n: "asc" } } },
    }),
  ]);

  const view = (m: (typeof messages)[number]) => {
    const l = m.lead;
    const x = (l?.extracted ?? null) as null | { need?: string | null; budget?: { amount: number; currency: string } | null; timeline?: string | null; language?: string | null; urgency?: string | null; company?: string | null };
    return {
      id: m.id, channel: m.channel, body: m.body, fromName: m.fromName, receivedAt: m.receivedAt.toISOString(), createdAt: m.createdAt.toISOString(),
      status: m.status, contactId: l?.contactId ?? null,
      lead: l && {
        id: l.id, tier: l.tier, score: l.score, reason: l.reason, suggestedReply: l.suggestedReply, model: l.model,
        merged: l.merged, mergedBy: l.mergedBy, completedAt: l.completedAt?.toISOString() ?? null,
        need: x?.need ?? null, budget: x?.budget ?? null, timeline: x?.timeline ?? null, language: x?.language ?? null, urgency: x?.urgency ?? null,
      },
      steps: (l?.steps ?? []).map((s) => ({
        step: s.step, state: s.state, attempts: s.attempts,
        startedAt: s.startedAt?.toISOString() ?? null, doneAt: s.doneAt?.toISOString() ?? null,
        error: s.state === "failed" ? String((s.detail as { error?: string } | null)?.error ?? "") : null,
      })),
    };
  };
  const all = messages.map(view);
  const inFlight = all.filter((m) => m.status === "queued" || m.status === "processing").length;

  return {
    ...(await meta(true)), now: new Date(Date.now() + off).toISOString(), offsetMs: off, inFlight,
    contacts: contacts
      .map((c) => ({
        id: c.id, name: c.name, company: c.company, email: c.emailNorm, phone: c.phoneE164,
        crmId: c.crmId, crmDealId: c.crmDealId, repliedAt: c.repliedAt?.toISOString() ?? null, lastInboundAt: c.lastInboundAt.toISOString(),
        messages: all.filter((m) => m.contactId === c.id),
        followups: c.followups.map((f) => ({
          n: f.n, dueAt: f.dueAt.toISOString(), state: f.state, sentAt: f.sentAt?.toISOString() ?? null,
          stoppedReason: f.stoppedReason, channel: f.channel, text: f.text,
        })),
      }))
      .sort((a, b) => b.lastInboundAt.localeCompare(a.lastInboundAt)),
    filtered: all.filter((m) => m.lead?.tier === "spam"),
    // Not yet tied to a contact: queued, or the pipeline hasn't reached dedupe.
    pending: all.filter((m) => !m.contactId && m.lead?.tier !== "spam"),
  };
}

// ---------- POST /api/demo/send ----------
const SendBody = z.object({
  submissionId: z.uuid(), // made by the page once per composed message: a double-click or a "deliver again" is the same message
  channel: z.enum(["form", "whatsapp", "email"]),
  presetId: z.string().max(10).optional(),
  name: z.string().trim().max(80).optional(),
  email: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(30).optional(),
  text: z.string().trim().max(1000).optional(),
});

export const demoSendPost = (req: Request) => withSandbox(req, async (sb, body, net) => {
  const b = SendBody.safeParse(body);
  if (!b.success) return json(400, { ok: false, error: "Check the message fields.", issues: b.error.issues.map((i) => i.path.join(".")) });
  const sample = !!b.data.presetId;
  if (publicDeploy()) await hit(getDeps().redis, sample ? "samples" : "free-text", net);
  // Free text with no recorded answer needs a live model call: refuse it up front once the day's budget is gone,
  // rather than accept it and fail in the pipeline.
  if (!sample && config().AI_MODE !== "mock" && !recordingFor(b.data.text ?? "")) {
    const left = await budgetLeft(getDeps().redis);
    if (left.left <= 0) return json(429, { ok: false, error: new LimitedError("budget", left.resetsInS).message, code: "budget" });
  }
  const r = await demoSend(sb, b.data);
  return "error" in r ? json(400, { ok: false, error: r.error, field: r.field }) : json(200, { ok: true, ...r });
}, { create: true });

type SendInput = z.infer<typeof SendBody>;

export async function demoSend(sandboxId: string, s: SendInput): Promise<{ result: IntakeResult } | { error: string; field?: string }> {
  let from: { name?: string; email?: string; phone?: string };
  let body: string;
  let channel = s.channel;
  if (s.presetId) {
    const f = PRESETS.some((p) => p.id === s.presetId) ? byId.get(s.presetId) : undefined;
    if (!f) return { error: "Unknown sample message.", field: "presetId" };
    ({ from, body } = f.message);
    channel = f.message.channel;
  } else {
    if (!s.text) return { error: "Write a message to send.", field: "text" };
    from = { name: s.name || undefined, email: s.email || undefined, phone: s.phone || undefined };
    body = s.text;
    if (channel === "whatsapp" && !from.phone) return { error: "A WhatsApp message needs the sender's phone number.", field: "phone" };
    if (channel === "email" && !from.email) return { error: "An email needs the sender's address.", field: "email" };
    if (channel === "form" && !from.email && !from.phone) return { error: "Add an email or a phone number.", field: "email" };
    if (from.email && !z.email().safeParse(from.email).success) return { error: "That email address doesn't look right.", field: "email" };
  }

  const t = await touchSandbox(sandboxId);
  const now = new Date(Date.now() + (await offsetMs(sandboxId))).toISOString();
  if (channel === "whatsapp") {
    const res = await simulateWhatsapp(sandboxId, { name: from.name, phone: from.phone!.replace(/[^\d]/g, ""), text: body, externalId: `wamid.demo-${s.submissionId}` });
    const out = (await res.json()) as { results?: IntakeResult[]; error?: string };
    if (!out.results?.[0]) return { error: out.error ?? "The WhatsApp message was not accepted." };
    return { result: out.results[0] };
  }
  const m: InboundMessage = channel === "form"
    ? parseForm({ formId: `form-demo-${s.submissionId}`, name: from.name, email: from.email, phone: from.phone, message: body, receivedAt: now })
    : parseEmail({ id: `email-demo-${s.submissionId}`, from: { name: from.name, email: from.email! }, text: body, receivedAt: now });
  const [result] = await intake([m], { tenantId: t.id, sandboxId }, queue());
  return { result: result! };
}

// ---------- POST /api/demo/skip ----------
export const demoSkipPost = (req: Request) => withSandbox(req, async (sb) => {
  await touchSandbox(sb);
  const r = await skipAhead(sb, 2 * unitSeconds() * 1000);
  return json(200, { ok: true, ...r });
}, { create: true });

// ---------- POST /api/demo/reply ----------
const ReplyBody = z.object({ contactId: z.uuid() });

export const demoReplyPost = (req: Request) => withSandbox(req, async (sb, body) => {
  const b = ReplyBody.safeParse(body);
  if (!b.success) return json(400, { ok: false, error: "Pick a lead to reply as." });
  const r = await demoReply(sb, b.data.contactId);
  return "error" in r ? json(404, { ok: false, error: r.error }) : json(200, { ok: true, ...r });
}, { create: true });

/** The lead writes back on the channel they have: WhatsApp from their number, otherwise email from their address. */
export async function demoReply(sandboxId: string, contactId: string) {
  const c = await db().contact.findFirst({ where: { id: contactId, sandboxId } }); // the sandbox filter keeps visitors apart
  if (!c) return { error: "That lead isn't on your board." };
  const t = await touchSandbox(sandboxId);
  const externalId = randomUUID();
  if (c.phoneE164) {
    const res = await simulateWhatsapp(sandboxId, { name: c.name ?? undefined, phone: c.phoneE164.replace(/[^\d]/g, ""), text: REPLY_TEXT, externalId: `wamid.reply-${externalId}` });
    const out = (await res.json()) as { results?: IntakeResult[] };
    return { channel: "whatsapp" as const, result: out.results?.[0] ?? null };
  }
  const now = new Date(Date.now() + (await offsetMs(sandboxId))).toISOString();
  const [result] = await intake([parseEmail({ id: `email-reply-${externalId}`, from: { name: c.name ?? undefined, email: c.emailNorm! }, text: REPLY_TEXT, receivedAt: now })], { tenantId: t.id, sandboxId }, queue());
  return { channel: "email" as const, result: result ?? null };
}

// ---------- POST /api/demo/reset ----------
export const demoResetPost = (req: Request) => withSandbox(req, async (sb) => {
  await clearSandbox(sb);
  const id = newSandboxId(); // a fresh id too, so a stale tab can't write into the cleared board
  await touchSandbox(id); // this visitor already passed the bot check: their new board counts as checked
  return setCookie(json(200, { ok: true }), req, id);
}, { create: true });

export async function clearSandbox(sandboxId: string) {
  if (!sandboxId) throw new Error("refusing to clear the non-demo data");
  await db().$transaction([
    db().inboundMessage.deleteMany({ where: { sandboxId } }), // leads and steps cascade
    db().contact.deleteMany({ where: { sandboxId } }), // follow-ups cascade
    db().outbox.deleteMany({ where: { sandboxId } }),
    db().crmMirror.deleteMany({ where: { sandboxId } }),
    db().sandbox.deleteMany({ where: { id: sandboxId } }),
  ]);
}

// ---------- POST /api/cron/cleanup ----------
/** Removes demo boards nobody has touched for a day (Vercel cron, nightly). Returns how many went. */
export async function cleanupSandboxes(o: { olderThanMs?: number; now?: Date; limit?: number } = {}) {
  const cutoff = new Date((o.now ?? new Date()).getTime() - (o.olderThanMs ?? 86_400_000));
  const old = await db().sandbox.findMany({ where: { lastSeenAt: { lt: cutoff } }, select: { id: true }, take: o.limit ?? 500, orderBy: { lastSeenAt: "asc" } });
  for (const { id } of old) if (id) await clearSandbox(id);
  return old.length;
}
