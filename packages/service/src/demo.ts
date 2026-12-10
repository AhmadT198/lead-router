// The demo's controls, as service functions (the Next routes and tests call them).
//   skipAhead:  move the sandbox clock, then send every follow-up now due (no waiting on queue timers)
//   simulateWhatsapp: build a real WhatsApp Cloud API payload, sign it with the app secret and send it through the
//     same intake handler Meta would hit, so the demo exercises the real signature check. "Reply as lead" is this
//     with the lead's number.
import { randomUUID } from "node:crypto";
import { signWhatsapp, toWire } from "@lr/core";
import { advanceClock } from "./clock";
import { config } from "./config";
import { runDueFollowups } from "./followups";
import { receiveWhatsapp } from "./http";
import { defaultTenant } from "./tenant";

export async function skipAhead(sandboxId: string, ms: number) {
  const t = await defaultTenant();
  const now = await advanceClock(t.id, sandboxId, ms);
  const sent = await runDueFollowups({ sandboxId, now });
  return { now: now.toISOString(), followups: sent };
}

export async function simulateWhatsapp(sandboxId: string, m: { name?: string; phone: string; text: string; externalId?: string }) {
  const body = JSON.stringify(toWire({ channel: "whatsapp", externalId: m.externalId ?? `wamid.demo-${randomUUID()}`, from: { name: m.name, phone: m.phone }, body: m.text }));
  const req = new Request("http://internal/api/intake/whatsapp", {
    method: "POST", body,
    headers: { "content-type": "application/json", "x-hub-signature-256": signWhatsapp(body, config().WHATSAPP_APP_SECRET) },
  });
  return receiveWhatsapp(req, sandboxId);
}
