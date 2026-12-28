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
//     check. Every POST counts against per-network hourly limits; a visitor sends 3 leads of their own a day; and free text is
//     refused once the day's model budget is spent. Locally, in CI and on kind none of this applies.
import { randomBytes, randomUUID } from "node:crypto";
import { z } from "zod";
import { DEFAULT_SCORING_RULE_LIST, DEFAULT_WRITING_RULES, parseEmail, parseForm, RULE_MAX_CHARS, RULES_MAX, sameRules, type InboundMessage, type Review } from "@lr/core";
import { db, Prisma } from "@lr/db";
import { byId, PRESETS, REPLY_TEXT } from "./demo-presets";
export { REPLY_TEXT };
import { offsetMs } from "./clock";
import { config, isPublicDeploy } from "./config";
import { simulateWhatsapp, skipAhead } from "./demo";
import { getDeps } from "./deps";
import { approveAllWaiting, decideFollowup } from "./followups";
import { boardRules, RuleList, type BoardRules } from "./rules";
import { recordingFor } from "./recorded";
import { budgetLeft, carryOwn, clientIp, hit, humanCheck, humanCheckOn, LimitedError, LimitsDownError, networkKey, ownLeft, reserveOwn } from "./limits";
import { intake, type IntakeResult } from "./intake";
import { releaseSpam } from "./pipeline";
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
    if (existing && humanCheckOn() && !(await db().sandbox.findUnique({ where: { id: existing }, select: { id: true } }))) existing = null;
    if (req.method === "POST" && publicDeploy()) await hit(getDeps().redis, "network", net);
    // An existing board needs no check for samples, skipping or replying: only a message of your own does, and
    // demoSendPost asks for it there. (Verifying on every POST made a sample wait on Cloudflare, up to 5 s.)
    if (existing) return await fn(existing, body, net);
    if (!o.create) return json(200, await emptyState(net));
    const id = newSandboxId();
    if (humanCheckOn()) {
      const human = await humanCheck(body?.turnstile, ip);
      if (human === "failed") return json(403, { ok: false, error: "The bot check didn't pass. Please try it again.", code: "turnstile" });
      if (human === "unavailable") return json(503, { ok: false, error: "The bot check couldn't be reached. Please try again in a moment.", code: "turnstile" });
      if (publicDeploy()) await hit(getDeps().redis, "new-visitor", net);
      await touchSandbox(id); // the row is what marks this id as checked
      await markHuman(id);
    }
    return setCookie(await fn(id, body, net), req, id);
  } catch (e) {
    if (e instanceof LimitedError) return json(429, { ok: false, error: e.message, retryAfterS: e.retryAfterS }, { "retry-after": String(e.retryAfterS) });
    if (e instanceof LimitsDownError) return json(503, { ok: false, error: e.message });
    throw e;
  }
}

// A board whose visitor passed the bot check. Kept a week; after that the check comes back before free text.
const humanKey = (sandboxId: string) => `${config().REDIS_PREFIX}:human:${sandboxId}`;
async function markHuman(sandboxId: string) { await getDeps().redis.setNx(humanKey(sandboxId), "1", 7 * 86_400_000); }
async function humanPassed(sandboxId: string) { return !humanCheckOn() || (await getDeps().redis.get(humanKey(sandboxId))) === "1"; }

/** Whether this deploy has a live model to call: a chain with at least one provider whose key is set. */
function modelReady() {
  const c = config();
  const keys: Record<string, string> = { google: c.GOOGLE_API_KEY, nvidia: c.NVIDIA_API_KEY, openrouter: c.OPENROUTER_API_KEY };
  return c.LLM_CHAIN.split(",").map((s) => s.trim()).some((s) => !!keys[s.split(":")[0] ?? ""]);
}

/**
 * Why a visitor can't send a message of their own right now, or null when they can. A message of your own always
 * goes to the live model, so it needs one (not the local stand-in), budget left today, and a passed bot check.
 */
async function freeTextBlock(sandboxId: string | null): Promise<{ code: "mock" | "no-model" | "budget" | "turnstile"; error: string } | null> {
  const c = config();
  if (c.AI_MODE === "mock") return { code: "mock", error: "Live AI is off in this setup (it runs the rule-based stand-in), so messages of your own are off. The sample messages still work." };
  if (!modelReady()) return { code: "no-model", error: "No AI model is set up here (no model key), so messages of your own are off. The sample messages still work." };
  const b = await budget();
  if (b && b.left <= 0) return { code: "budget", error: new LimitedError("budget", b.resetsInS).message };
  if (humanCheckOn() && !(sandboxId && (await humanPassed(sandboxId)))) return { code: "turnstile", error: "Pass the bot check below to write a message of your own." };
  return null;
}

async function touchSandbox(sandboxId: string) {
  const t = await defaultTenant();
  await db().sandbox.upsert({ where: { id: sandboxId }, create: { id: sandboxId, tenantId: t.id }, update: { lastSeenAt: new Date() } });
  return t;
}

/** Why a sample can't run under the board's own rules (it needs the live model then). */
function ownRulesBlocked(code: string, why: string): string {
  if (code === "mock" || code === "no-model") return "Your own rules need the live AI, which is off in this setup. Reset the rules to default to use the samples.";
  if (code === "turnstile") return "Your own rules send samples to the live AI: pass the bot check below first.";
  return `${why} Reset the rules to default to use the recorded samples.`;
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

// The visitor's own leads left today, for the page. Cached like the budget above; a send clears it, and sending checks afresh.
const ownCache = new Map<string, { at: number; v: Awaited<ReturnType<typeof ownLeft>> }>();
const ownCacheKey = (sandboxId: string | null, net: string) => `${sandboxId ?? ""}|${net}`;
async function ownForPage(sandboxId: string | null, net: string) {
  const key = ownCacheKey(sandboxId, net);
  const had = ownCache.get(key);
  if (had && Date.now() - had.at < 30_000) return had.v;
  try {
    const v = await ownLeft(getDeps().redis, sandboxId, net);
    if (ownCache.size > 1000) ownCache.clear();
    ownCache.set(key, { at: Date.now(), v });
    return v;
  } catch { return null; } // the page just doesn't show the count
}

/** What the page needs besides the board: modes, whether a bot check is due, whether free text is open. */
async function meta(sandboxId: string | null, net: string) {
  const own = publicDeploy() ? await ownForPage(sandboxId, net) : null;
  const b = await budget();
  const block = await freeTextBlock(sandboxId);
  return {
    ok: true, aiMode: config().AI_MODE, mocked: mockedServices(), recordOnly: config().OUTBOUND === "record", unitSeconds: unitSeconds(),
    hasBoard: !!sandboxId, needsHumanCheck: humanCheckOn() && !(sandboxId && (await humanPassed(sandboxId))),
    budget: b && { left: b.left, limit: b.limit, resetsInS: b.resetsInS },
    ownLeft: own?.left ?? null,
    freeText: !block && own?.left !== 0, freeTextWhy: block?.error ?? own?.why ?? "", freeTextCode: block?.code ?? (own?.left === 0 ? "used-up" : null),
  };
}
async function emptyState(net: string) {
  return { ...(await meta(null, net)), now: new Date().toISOString(), offsetMs: 0, inFlight: 0, rules: rulesView({ ...(await boardRules("")), sendMode: "approval" }), contacts: [], filtered: [], pending: [] };
}

/** The rules as the page shows them, with the defaults so "Reset to default" needs no second request. */
function rulesView(r: BoardRules) {
  return { ...r, sendMode: r.sendMode, defaults: { scoring: [...DEFAULT_SCORING_RULE_LIST], writing: [...DEFAULT_WRITING_RULES] }, limits: { rules: RULES_MAX, chars: RULE_MAX_CHARS } };
}

export const demoStateGet = (req: Request) => withSandbox(req, async (sb, _body, net) => json(200, await demoState(sb, net)), { create: false });

export async function demoState(sandboxId: string, net = "unknown") {
  if (!sandboxId) throw new Error("demo state needs a sandbox");
  const off = await offsetMs(sandboxId);
  const rules = await boardRules(sandboxId);
  const custom = !(rules.scoringDefault && rules.writingDefault);
  // Messages first, then contacts, not both at once: a lead that got its contact in between would be on neither list,
  // and the board would go blank for one refresh. A contact always exists before a lead points at it.
  const messages = (await db().inboundMessage.findMany({ // the newest 200, then oldest first for display
    where: { sandboxId }, orderBy: { createdAt: "desc" }, take: 200,
    include: { lead: { include: { steps: true } } },
  })).reverse();
  const contacts = await db().contact.findMany({
    where: { sandboxId }, orderBy: { lastInboundAt: "desc" }, take: 100,
    include: { followups: { orderBy: { n: "asc" } } },
  });

  const view = (m: (typeof messages)[number]) => {
    const l = m.lead;
    const x = (l?.extracted ?? null) as null | { need?: string | null; budget?: { amount: number; currency: string } | null; timeline?: string | null; language?: string | null; urgency?: string | null; company?: string | null; review?: Review[] };
    return {
      id: m.id, channel: m.channel, body: m.body, fromName: m.fromName, receivedAt: m.receivedAt.toISOString(), createdAt: m.createdAt.toISOString(),
      status: m.status, contactId: l?.contactId ?? null,
      demoReply: m.body === REPLY_TEXT, // sent by "Reply as …", not a new inquiry
      // How Read gets its answer, so the page can say what it's waiting for.
      // Once read, the model name says whether it was a replay; before that, the board's rules decide (own rules: live).
      ai: config().AI_MODE === "mock" ? "mock"
        : l?.model ? (l.model.includes("(recorded") ? "replay" : "live")
        : config().AI_MODE === "recorded" && recordingFor(m.body, { ownRules: custom }) ? "replay" : "live",
      lead: l && {
        id: l.id, tier: l.tier, score: l.score, reason: l.reason, suggestedReply: l.suggestedReply, model: l.model,
        merged: l.merged, mergedBy: l.mergedBy, completedAt: l.completedAt?.toISOString() ?? null,
        need: x?.need ?? null, budget: x?.budget ?? null, timeline: x?.timeline ?? null, language: x?.language ?? null, urgency: x?.urgency ?? null, review: x?.review ?? [],
      },
      steps: (l?.steps ?? []).map((s) => ({
        step: s.step, state: s.state, attempts: s.attempts,
        startedAt: s.startedAt?.toISOString() ?? null, doneAt: s.doneAt?.toISOString() ?? null,
        error: s.state === "failed" ? String((s.detail as { error?: string } | null)?.error ?? "") : null,
        liveMs: s.state === "done" ? ((s.detail as { liveMs?: number } | null)?.liveMs ?? null) : null,
      })),
    };
  };
  const all = messages.map(view);
  const inFlight = all.filter((m) => m.status === "queued" || m.status === "processing").length;

  return {
    ...(await meta(sandboxId, net)), now: new Date(Date.now() + off).toISOString(), offsetMs: off, inFlight, rules: rulesView(rules),
    contacts: contacts
      .map((c) => ({
        id: c.id, name: c.name, company: c.company, email: c.emailNorm, phone: c.phoneE164,
        crmId: c.crmId, crmDealId: c.crmDealId, repliedAt: c.repliedAt?.toISOString() ?? null, lastInboundAt: c.lastInboundAt.toISOString(),
        messages: all.filter((m) => m.contactId === c.id),
        followups: c.followups.map((f) => ({
          id: f.id, n: f.n, dueAt: f.dueAt.toISOString(), state: f.state, sentAt: f.sentAt?.toISOString() ?? null,
          stoppedReason: f.stoppedReason, channel: f.channel, text: f.text,
          approval: f.approval, approvedAt: f.approvedAt?.toISOString() ?? null, originalText: f.originalText,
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
  // A sample is replayed from a recording only under the default rules; with the board's own rules it goes to the
  // live model like a message of your own, and needs what that needs (a model, budget, a passed bot check).
  const rules = await boardRules(sb);
  const ownRules = !(rules.scoringDefault && rules.writingDefault);
  const sample = !!b.data.presetId;
  const live = !sample || ownRules; // calls the live AI, so it counts as one of the visitor's own leads for the day
  if (publicDeploy() && !live) await hit(getDeps().redis, "samples", net);
  // A message of your own goes to the live model: refuse it up front when that can't happen (stand-in only, no model,
  // no budget left, bot check not passed), rather than accept it and fail in the pipeline. Its fields are checked
  // first, so a missing phone number is named before anything else.
  if (!sample) {
    const fieldError = freeTextFieldError(b.data);
    if (fieldError) return json(400, { ok: false, ...fieldError });
    if (config().AI_MODE !== "mock" && !recordingFor(b.data.text ?? "")) {
      const left = await budgetLeft(getDeps().redis); // read fresh, not the page's 30 s cache
      if (left.left <= 0) return json(429, { ok: false, error: new LimitedError("budget", left.resetsInS).message, code: "budget" });
    }
    // A board made before its owner passed the check (or before checks were per board) passes it here, with the token
    // the page sends along with a message of your own.
    if (humanCheckOn() && typeof body?.turnstile === "string" && !(await humanPassed(sb))) {
      const human = await humanCheck(body.turnstile, clientIp(req));
      if (human === "ok") await markHuman(sb);
      else if (human === "unavailable") return json(503, { ok: false, error: "The bot check couldn't be reached. Please try again in a moment.", code: "turnstile" });
    }
    const block = await freeTextBlock(sb);
    if (block) return json(block.code === "budget" ? 429 : 403, { ok: false, ...block });
  } else if (ownRules) {
    if (humanCheckOn() && typeof body?.turnstile === "string" && !(await humanPassed(sb))) {
      const human = await humanCheck(body.turnstile, clientIp(req));
      if (human === "ok") await markHuman(sb);
      else if (human === "unavailable") return json(503, { ok: false, error: "The bot check couldn't be reached. Please try again in a moment.", code: "turnstile" });
    }
    const block = await freeTextBlock(sb);
    if (block) return json(block.code === "budget" ? 429 : 403, { ok: false, ...block, error: ownRulesBlocked(block.code, block.error), ownRules: true });
  }
  // Last, so a refused message doesn't use one up. A lead delivered again is the same lead: it takes none.
  let release: (() => Promise<void>) | null = null;
  if (publicDeploy() && live && !(await db().inboundMessage.findFirst({ where: { sandboxId: sb, externalId: { endsWith: b.data.submissionId } }, select: { id: true } }))) {
    try { release = await reserveOwn(getDeps().redis, sb, net); } catch (e) {
      if (!(e instanceof LimitedError)) throw e;
      const error = sample ? e.message.replace("The sample leads still work.", "Reset the rules to default to use the recorded samples.") : e.message;
      return json(429, { ok: false, error, code: "used-up", retryAfterS: e.retryAfterS, ...(sample && { ownRules: true }) }, { "retry-after": String(e.retryAfterS) });
    }
    ownCache.delete(ownCacheKey(sb, net));
  }
  const r = await demoSend(sb, b.data).catch(async (e) => { await release?.(); throw e; });
  if (release && ("error" in r || r.result.status === "duplicate")) await release();
  return "error" in r ? json(400, { ok: false, error: r.error, field: r.field }) : json(200, { ok: true, ...r });
}, { create: true });

type SendInput = z.infer<typeof SendBody>;

/** What's missing or wrong in a message of your own, or null. */
function freeTextFieldError(s: SendInput): { error: string; field: string } | null {
  if (!s.text) return { error: "Write a message to send.", field: "text" };
  if (s.channel === "whatsapp" && !s.phone) return { error: "A WhatsApp message needs the sender's phone number.", field: "phone" };
  if (s.channel === "email" && !s.email) return { error: "An email needs the sender's address.", field: "email" };
  if (s.channel === "form" && !s.email && !s.phone) return { error: "Add an email or a phone number.", field: "email" };
  if (s.email && !z.email().safeParse(s.email).success) return { error: "That email address doesn't look right.", field: "email" };
  return null;
}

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
    const fieldError = freeTextFieldError(s);
    if (fieldError) return fieldError;
    from = { name: s.name || undefined, email: s.email || undefined, phone: s.phone || undefined };
    body = s.text!;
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
// Body `{ to: "next", contactId? }`: skip to just past the next follow-up due for that lead (the one the page's
// "Skip ahead to day N" names), or for any lead who hasn't replied (day 2 to day 5 is three days, which two fixed
// 2-day skips overshoot or miss). Otherwise two days.
export const demoSkipPost = (req: Request) => withSandbox(req, async (sb, body) => {
  await touchSandbox(sb);
  const day = unitSeconds() * 1000;
  let ms = 2 * day;
  if (body?.to === "next") {
    const next = await db().followup.findFirst({
      where: { sandboxId: sb, state: "scheduled", contact: { repliedAt: null }, ...(z.uuid().safeParse(body.contactId).success && { contactId: body.contactId as string }) },
      orderBy: { dueAt: "asc" }, select: { dueAt: true },
    });
    if (next) ms = Math.min(Math.max(next.dueAt.getTime() - (Date.now() + (await offsetMs(sb))) + 1000, 1000), 10 * day);
  }
  const r = await skipAhead(sb, ms);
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

// ---------- POST /api/demo/rules ----------
// Body: any of `scoring` and `writing` (a list of rules, or null for the defaults) and `sendMode`.
const RulesBody = z.object({
  scoring: RuleList.nullable().optional(),
  writing: RuleList.nullable().optional(),
  sendMode: z.enum(["auto", "approval"]).optional(),
});

export const demoRulesPost = (req: Request) => withSandbox(req, async (sb, body) => {
  const b = RulesBody.safeParse(body);
  if (!b.success) return json(400, { ok: false, error: `Each list needs 1 to ${RULES_MAX} rules of up to ${RULE_MAX_CHARS} characters.`, issues: b.error.issues.map((i) => i.path.join(".")) });
  await touchSandbox(sb);
  const before = await boardRules(sb);
  const same = (v: string[] | null | undefined, list: readonly string[]) => (v === null ? null : v && sameRules(v, list) ? null : v);
  const data: Prisma.SandboxUpdateInput = {};
  if (b.data.scoring !== undefined) data.scoringRules = same(b.data.scoring, DEFAULT_SCORING_RULE_LIST) ?? Prisma.DbNull;
  if (b.data.writing !== undefined) data.writingRules = same(b.data.writing, DEFAULT_WRITING_RULES) ?? Prisma.DbNull;
  if (b.data.sendMode) data.sendMode = b.data.sendMode;
  await db().sandbox.update({ where: { id: sb }, data });
  // Require approval -> Auto-send: what was waiting is approved now, and what is already due goes out.
  let released = 0;
  if (b.data.sendMode === "auto" && before.sendMode === "approval") {
    released = (await approveAllWaiting(sb, new Date(Date.now() + (await offsetMs(sb))))).length;
  }
  return json(200, { ok: true, rules: rulesView(await boardRules(sb)), released });
}, { create: true });

// ---------- POST /api/demo/followup ----------
const DecideBody = z.object({ id: z.uuid(), action: z.enum(["approve", "edit", "reject"]), text: z.string().trim().min(1).max(600).optional() });

export const demoFollowupPost = (req: Request) => withSandbox(req, async (sb, body) => {
  const b = DecideBody.safeParse(body);
  if (!b.success) return json(400, { ok: false, error: "A follow-up's text must be 1 to 600 characters." });
  const r = await decideFollowup(sb, b.data.id, b.data, new Date(Date.now() + (await offsetMs(sb))));
  return r ? json(200, { ok: true, ...r }) : json(404, { ok: false, error: "That follow-up isn't waiting on your board any more (it was sent, stopped, or the board was reset)." });
}, { create: true });

// ---------- POST /api/demo/not-spam ----------
export const demoNotSpamPost = (req: Request) => withSandbox(req, async (sb, body) => {
  const id = z.uuid().safeParse(body?.leadId);
  const r = id.success ? await releaseSpam(sb, id.data) : null;
  return r ? json(200, { ok: true }) : json(404, { ok: false, error: "That message isn't in your filtered list any more." });
}, { create: true }); // not create:false: that answers 200 with an empty board when this one is gone

// ---------- POST /api/demo/reset ----------
export const demoResetPost = (req: Request) => withSandbox(req, async (sb) => {
  const passed = await humanPassed(sb);
  await clearSandbox(sb);
  const id = newSandboxId(); // a fresh id too, so a stale tab can't write into the cleared board
  await touchSandbox(id); // this visitor already passed the bot check: their new board counts as checked
  // ...for messages of their own too. Without this the page asked for the check again after "Start over" and stalled
  // the next action while it waited for a fresh token.
  if (passed) await markHuman(id);
  if (publicDeploy()) await carryOwn(getDeps().redis, sb, id);
  return setCookie(json(200, { ok: true }), req, id);
}, { create: true });

export async function clearSandbox(sandboxId: string) {
  if (!sandboxId) throw new Error("refusing to clear the non-demo data");
  // Start over while a lead is still running races the worker's writes on the same rows, and Postgres may end one of
  // them as a deadlock (Prisma P2034). Clearing is safe to repeat, so try again rather than answer 500.
  for (let attempt = 1; ; attempt++) {
    try {
      await db().$transaction([
        db().inboundMessage.deleteMany({ where: { sandboxId } }), // leads and steps cascade
        db().contact.deleteMany({ where: { sandboxId } }), // follow-ups cascade
        db().outbox.deleteMany({ where: { sandboxId } }),
        db().crmMirror.deleteMany({ where: { sandboxId } }),
        db().sandbox.deleteMany({ where: { id: sandboxId } }),
      ]);
      return;
    } catch (e) {
      if (attempt >= 5 || !(e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2034")) throw e;
      await new Promise((r) => setTimeout(r, 50 * attempt + Math.random() * 50));
    }
  }
}

// ---------- POST /api/cron/cleanup ----------
/** Removes demo boards nobody has touched for a day (Vercel cron, nightly). Returns how many went. */
export async function cleanupSandboxes(o: { olderThanMs?: number; now?: Date; limit?: number } = {}) {
  const cutoff = new Date((o.now ?? new Date()).getTime() - (o.olderThanMs ?? 86_400_000));
  const old = await db().sandbox.findMany({ where: { lastSeenAt: { lt: cutoff } }, select: { id: true }, take: o.limit ?? 500, orderBy: { lastSeenAt: "asc" } });
  for (const { id } of old) if (id) await clearSandbox(id);
  await sweepOrphans({ olderThanMs: o.olderThanMs, now: o.now });
  return old.length;
}

/**
 * Outbox and CRM-copy rows whose board is gone. Nothing in the database ties them to a board, so a worker that was
 * still running when its board was cleared (Start over mid-run) can write one just after the clear. Demo rows only:
 * the real tenant's rows have sandboxId "". Returns how many went.
 */
export async function sweepOrphans(o: { olderThanMs?: number; now?: Date } = {}) {
  const cutoff = new Date((o.now ?? new Date()).getTime() - (o.olderThanMs ?? 86_400_000));
  const outbox = await db().$executeRaw`
    DELETE FROM "Outbox" o WHERE o."sandboxId" <> '' AND o."createdAt" < ${cutoff}
      AND NOT EXISTS (SELECT 1 FROM "Sandbox" s WHERE s.id = o."sandboxId")`;
  const mirror = await db().$executeRaw`
    DELETE FROM "CrmMirror" m WHERE m."sandboxId" <> '' AND m."updatedAt" < ${cutoff}
      AND NOT EXISTS (SELECT 1 FROM "Sandbox" s WHERE s.id = m."sandboxId")`;
  return outbox + mirror;
}
