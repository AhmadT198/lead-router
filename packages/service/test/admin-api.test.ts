// /api/admin/*: the token gate, the counters and Replay's input check. ADMIN_TOKEN is set before config is first read.
process.env.ADMIN_TOKEN = "test-admin-token-0123456789abcdef";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb } from "@lr/db";
import { ADMIN_COOKIE, adminLoginPost, adminReplayPost, adminSummaryGet, closeQueue } from "../src";

const req = (path: string, o: { body?: unknown; cookie?: string } = {}) => new Request(`http://localhost:3000/api/admin/${path}`, {
  method: o.body === undefined ? "GET" : "POST",
  body: o.body === undefined ? undefined : JSON.stringify(o.body),
  headers: { "content-type": "application/json", ...(o.cookie ? { cookie: o.cookie } : {}) },
});
afterAll(async () => { await closeQueue(); await closeDb(); });

describe("admin", () => {
  it("refuses without the cookie, and a wrong token", async () => {
    expect((await adminSummaryGet(req("summary"))).status).toBe(401);
    expect((await adminReplayPost(req("replay", { body: { all: true } }))).status).toBe(401);
    expect((await adminLoginPost(req("login", { body: { token: "wrong" } }))).status).toBe(401);
    expect((await adminSummaryGet(req("summary", { cookie: `${ADMIN_COOKIE}=${process.env.ADMIN_TOKEN}` }))).status).toBe(401); // the token itself isn't the cookie
  });

  it("signs in with the token; the cookie holds a proof, not the token", async () => {
    const r = await adminLoginPost(req("login", { body: { token: process.env.ADMIN_TOKEN } }));
    expect(r.status).toBe(200);
    const set = r.headers.get("set-cookie")!;
    expect(set).toMatch(/HttpOnly/);
    expect(set).not.toContain(process.env.ADMIN_TOKEN!);
    const cookie = set.split(";")[0]!;
    const s = await adminSummaryGet(req("summary", { cookie }));
    expect(s.status).toBe(200);
    const body = (await s.json()) as { deadLetters: unknown[]; channels: object };
    expect(Array.isArray(body.deadLetters)).toBe(true);
    expect((await adminReplayPost(req("replay", { body: { id: "not-a-uuid" }, cookie }))).status).toBe(400);
  });
});
