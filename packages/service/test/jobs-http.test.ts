// The QStash callback route: only QStash-signed calls run a job, and the URL signed is ours, not req.url.
import { createHash, createHmac, randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@lr/db";
import { defaultTenant } from "../src";
import { closeDeps, closeQueue, config, jobPost, setDeps, sweepPost } from "../src";

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
/** A QStash signature: an HS256 JWT over the destination URL and the body's SHA-256. */
function sign(key: string, url: string, body: string) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({ iss: "Upstash", sub: url, exp: now + 300, nbf: now - 1, iat: now, jti: randomUUID(), body: b64url(createHash("sha256").update(body).digest()) }));
  return `${head}.${claims}.${b64url(createHmac("sha256", key).update(`${head}.${claims}`).digest())}`;
}
const call = (body: string, signature?: string, name = "process-lead", retried?: number) =>
  jobPost(new Request(`http://some-internal-host:3000/api/jobs/${name}`, {
    method: "POST", body, headers: { ...(signature ? { "upstash-signature": signature } : {}), ...(retried !== undefined ? { "upstash-retried": String(retried) } : {}) },
  }), name);
const ours = (name = "process-lead") => `${config().PUBLIC_BASE_URL}/api/jobs/${name}`;

afterAll(async () => { await closeDeps(); await closeQueue(); await closeDb(); });

describe("QStash callbacks", () => {
  const body = JSON.stringify({ messageId: randomUUID() });
  it("refuses a missing, forged or wrong-URL signature", async () => {
    expect((await call(body)).status).toBe(401);
    expect((await call(body, sign("sig_not-the-key", ours(), body))).status).toBe(401);
    expect((await call(body, sign(config().QSTASH_CURRENT_SIGNING_KEY, "http://evil.example/api/jobs/process-lead", body))).status).toBe(401);
    expect((await call(JSON.stringify({ messageId: "x" }), sign(config().QSTASH_CURRENT_SIGNING_KEY, ours(), body))).status).toBe(401); // body swapped
  });
  it("runs the job for a valid signature (current or next key), even though req.url has another host", async () => {
    for (const key of [config().QSTASH_CURRENT_SIGNING_KEY, config().QSTASH_NEXT_SIGNING_KEY]) {
      const r = await call(body, sign(key, ours(), body));
      expect(r.status).toBe(200);
      expect(await r.json()).toMatchObject({ ok: true, result: { outcome: "missing" } });
    }
  });
  it("404s an unknown job name", async () => {
    expect((await call(body, sign(config().QSTASH_CURRENT_SIGNING_KEY, ours("nope"), body), "nope")).status).toBe(404);
  });
  it("the sweep endpoint needs the cron secret", async () => {
    expect((await sweepPost(new Request("http://x/api/cron/sweep", { method: "POST" }))).status).toBe(401);
    expect((await sweepPost(new Request("http://x/api/cron/sweep", { method: "POST", headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
  });
});

describe("QStash: a job that keeps failing", () => {
  const sandbox = `t-${Date.now().toString(36)}-dlq`;
  afterAll(async () => {
    await db().inboundMessage.deleteMany({ where: { sandboxId: sandbox } });
  });
  it("answers 500 so QStash retries, and on the last retry keeps it in the dead-letter table", async () => {
    setDeps({ llm: { async extract() { throw new Error("every model down (test)"); } } });
    const t = await defaultTenant();
    const m = await db().inboundMessage.create({ data: { tenantId: t.id, sandboxId: sandbox, channel: "form", externalId: `${sandbox}-1`, body: "Need a site", receivedAt: new Date() } });
    const body = JSON.stringify({ messageId: m.id });
    const sig = () => sign(config().QSTASH_CURRENT_SIGNING_KEY, ours(), body);
    const dead = () => db().deadLetter.count({ where: { payload: { equals: { messageId: m.id } } } });

    expect((await call(body, sig(), "process-lead", 0)).status).toBe(500);
    expect(await dead()).toBe(0);
    expect((await call(body, sig(), "process-lead", config().QSTASH_RETRIES)).status).toBe(500);
    expect(await dead()).toBe(1);
    expect((await db().inboundMessage.findUniqueOrThrow({ where: { id: m.id } })).status).toBe("failed");
    await db().deadLetter.deleteMany({ where: { payload: { equals: { messageId: m.id } } } });
  });
});
