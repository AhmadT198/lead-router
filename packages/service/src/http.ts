// The intake endpoints as plain Request -> Response functions. The Next routes re-export them; tests call them
// directly. Each one: check the caller, parse the channel's payload, store + queue (intake.ts), answer fast.
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { parseEmail, parseForm, parseWhatsapp, verifyWhatsapp, type InboundMessage, type WhatsAppWebhook } from "@lr/core";
import { config, isPublicDeploy } from "./config";
import { intake, type IntakeContext } from "./intake";
import { queue } from "./queue";
import { defaultTenant } from "./tenant";

const json = (status: number, body: unknown) => Response.json(body, { status });

async function context(req: Request, sandbox?: string): Promise<IntakeContext> {
  const t = await defaultTenant();
  if (sandbox !== undefined) return { tenantId: t.id, sandboxId: sandbox, traceparent: req.headers.get("traceparent") ?? undefined };
  const asked = req.headers.get("x-lr-sandbox");
  const sandboxId = config().ALLOW_SANDBOX_HEADER === "1" && asked && /^[a-z0-9-]{1,40}$/.test(asked) ? asked : "";
  return { tenantId: t.id, sandboxId, traceparent: req.headers.get("traceparent") ?? undefined };
}

async function accept(req: Request, messages: InboundMessage[], sandbox?: string) {
  const results = await intake(messages, await context(req, sandbox), queue());
  return json(200, { ok: true, results });
}

const sameSecret = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

// ---- WhatsApp Cloud API ----
/** Meta's one-time subscription check: echo hub.challenge when the verify token matches. */
export async function whatsappGet(req: Request): Promise<Response> {
  const p = new URL(req.url).searchParams;
  if (p.get("hub.mode") === "subscribe" && sameSecret(p.get("hub.verify_token") ?? "", config().WHATSAPP_VERIFY_TOKEN)) {
    return new Response(p.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new Response("forbidden", { status: 403 });
}

export const whatsappPost = (req: Request): Promise<Response> => receiveWhatsapp(req);

/** `sandbox` is set only by in-process callers (the demo), never from anything the request says. */
export async function receiveWhatsapp(req: Request, sandbox?: string): Promise<Response> {
  const raw = await req.text(); // the signature covers the exact bytes, so read them before parsing
  if (!verifyWhatsapp(raw, req.headers.get("x-hub-signature-256"), config().WHATSAPP_APP_SECRET)) return json(401, { ok: false, error: "bad signature" });
  let payload: WhatsAppWebhook;
  try { payload = JSON.parse(raw) as WhatsAppWebhook; } catch { return json(400, { ok: false, error: "not JSON" }); }
  return accept(req, parseWhatsapp(payload), sandbox); // status callbacks have no text messages: acknowledged, nothing stored
}

// ---- Web form ----
const FormBody = z.object({
  formId: z.string().min(8).max(200),
  name: z.string().max(200).optional(),
  email: z.string().max(320).optional(),
  phone: z.string().max(40).optional(),
  message: z.string().trim().min(1).max(4000),
  receivedAt: z.iso.datetime().optional(),
  website: z.string().optional(), // honeypot: people never see it, bots fill it in
});

export async function formPost(req: Request): Promise<Response> {
  // On a public deploy an open form endpoint would let anyone spend the shared model budget. The real site's form
  // posts through its own backend with the token; the demo page uses /api/demo/send, which has its own guards.
  if (isPublicDeploy(process.env) && !sameSecret(req.headers.get("authorization") ?? "", `Bearer ${config().INTAKE_TOKEN}`)) {
    return json(401, { ok: false, error: "unauthorized" });
  }
  const b = FormBody.safeParse(await req.json().catch(() => null));
  if (!b.success) return json(400, { ok: false, error: "invalid form", issues: b.error.issues.map((i) => i.path.join(".")) });
  if (b.data.website) return json(200, { ok: true, results: [] }); // a bot: look accepted, store nothing
  return accept(req, [parseForm(b.data)]);
}

// ---- Email (posted by the Gmail poller, or any mail service) ----
const EmailBody = z.object({
  id: z.string().min(1).max(200),
  from: z.object({ name: z.string().max(200).optional(), email: z.string().max(320) }),
  subject: z.string().max(500).optional(),
  text: z.string().trim().min(1).max(4000),
  receivedAt: z.iso.datetime().optional(),
});

export async function emailPost(req: Request): Promise<Response> {
  const token = config().INTAKE_TOKEN;
  if (token && !sameSecret(req.headers.get("authorization") ?? "", `Bearer ${token}`)) return json(401, { ok: false, error: "unauthorized" });
  const b = EmailBody.safeParse(await req.json().catch(() => null));
  if (!b.success) return json(400, { ok: false, error: "invalid email payload", issues: b.error.issues.map((i) => i.path.join(".")) });
  return accept(req, [parseEmail(b.data)]);
}
