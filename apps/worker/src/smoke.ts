// The deployment smoke test (`helm test`, and CI on kind). Sends three messages through the real web app: a form
// lead, a WhatsApp lead, and the form lead again (a re-send). Then waits for the workers and checks that the
// cluster stored 2 messages, made 2 contacts, synced both to HubSpot (the mock), and dead-lettered nothing.
// Needs the web app's URL (SMOKE_BASE_URL) and the sandbox header allowed (ALLOW_SANDBOX_HEADER=1).
import { signWhatsapp, toWire, type Channel } from "@lr/core";
import { closeDb, db } from "@lr/db";

const BASE = process.env.SMOKE_BASE_URL ?? "http://localhost:3000";
const SECRET = process.env.WHATSAPP_APP_SECRET ?? "";
const sandbox = `smoke-${Date.now().toString(36)}`;
const started = new Date();
const fail = async (why: string) => { console.error(`SMOKE FAIL: ${why}`); await closeDb(); process.exit(1); };

async function send(channel: Channel, externalId: string, from: { name: string; email?: string; phone?: string }, body: string) {
  const raw = JSON.stringify(toWire({ channel, externalId: `${sandbox}-${externalId}`, from, body, receivedAt: started.toISOString() }));
  const headers: Record<string, string> = { "content-type": "application/json", "x-lr-sandbox": sandbox };
  if (channel === "whatsapp") headers["x-hub-signature-256"] = signWhatsapp(raw, SECRET);
  const r = await fetch(`${BASE}/api/intake/${channel}`, { method: "POST", headers, body: raw });
  const text = await r.text();
  if (!r.ok) await fail(`${channel} intake answered ${r.status}: ${text.slice(0, 200)}`);
  console.log(`sent ${channel} ${externalId}: ${text.slice(0, 120)}`);
}

const health = await fetch(`${BASE}/api/health`).catch(() => null);
if (!health?.ok) await fail(`web app not healthy at ${BASE}`);
await send("form", "1", { name: "Mira Holt", email: "mira@holt-yoga.example" }, "We need a booking site for our yoga studio, budget $4k, ASAP.");
await send("whatsapp", "2", { name: "Teo Lind", phone: "+12025550142" }, "Hi, could you quote a website for my bakery?");
await send("form", "1", { name: "Mira Holt", email: "mira@holt-yoga.example" }, "We need a booking site for our yoga studio, budget $4k, ASAP.");

const where = { sandboxId: sandbox };
const deadline = Date.now() + Number(process.env.SMOKE_TIMEOUT_MS ?? 120_000);
for (;;) {
  const [messages, done, contacts, synced] = await Promise.all([
    db().inboundMessage.count({ where }),
    db().inboundMessage.count({ where: { ...where, status: "done" } }),
    db().contact.count({ where }),
    db().contact.count({ where: { ...where, crmId: { not: null } } }),
  ]);
  const dead = await db().deadLetter.count({ where: { failedAt: { gte: started } } });
  const state = `messages ${messages}, done ${done}, contacts ${contacts}, synced to HubSpot ${synced}, dead letters ${dead}`;
  if (messages === 2 && done === 2 && contacts === 2 && synced === 2 && dead === 0) {
    console.log(`SMOKE PASS: ${state}`);
    break;
  }
  if (messages > 2 || contacts > 2 || dead > 0) await fail(state);
  if (Date.now() > deadline) await fail(`timed out: ${state}`);
  await new Promise((r) => setTimeout(r, 1000));
}
// Leave nothing behind but the counts: the smoke sandbox's rows are removed.
await db().followup.deleteMany({ where });
await db().contact.deleteMany({ where });
await db().inboundMessage.deleteMany({ where });
await db().outbox.deleteMany({ where });
await closeDb();
