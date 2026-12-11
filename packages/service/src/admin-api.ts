// /admin's API: dead letters with Replay, and counters for the last 7 days.
//
// Access: with ADMIN_TOKEN set, POST /api/admin/login with the token sets an httpOnly cookie holding an HMAC of it
// (the token itself is never stored in the browser). Without ADMIN_TOKEN the admin is open, which config.ts allows
// only off a public deploy (local, CI, kind).
import { z } from "zod";
import { db } from "@lr/db";
import { config } from "./config";
import { replayDeadLetters } from "./jobs";
import { ADMIN_COOKIE, adminAllowed, proof, same } from "./admin-auth";

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

export async function adminLoginPost(req: Request): Promise<Response> {
  const token = config().ADMIN_TOKEN;
  if (!token) return json(200, { ok: true });
  const b = z.object({ token: z.string().max(200) }).safeParse(await req.json().catch(() => null));
  if (!b.success || !same(b.data.token, token)) return json(401, { ok: false, error: "That token isn't right." });
  const secure = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  return json(200, { ok: true }, { "set-cookie": `${ADMIN_COOKIE}=${proof(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=43200${secure ? "; Secure" : ""}` });
}

export async function adminSummary() {
  const since = new Date(Date.now() - 7 * 86_400_000);
  const [byChannel, byTier, done, dead] = await Promise.all([
    db().inboundMessage.groupBy({ by: ["channel"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    db().lead.groupBy({ by: ["tier"], where: { createdAt: { gte: since } }, _count: { _all: true } }),
    db().lead.findMany({ where: { createdAt: { gte: since }, completedAt: { not: null } }, select: { createdAt: true, completedAt: true }, orderBy: { createdAt: "desc" }, take: 5000 }),
    db().deadLetter.findMany({ orderBy: { failedAt: "desc" }, take: 100 }),
  ]);
  const times = done.map((l) => l.completedAt!.getTime() - l.createdAt.getTime()).sort((a, b) => a - b);
  const tiers = Object.fromEntries(byTier.map((t) => [t.tier ?? "unread", t._count._all]));
  const scored = (tiers.hot ?? 0) + (tiers.warm ?? 0) + (tiers.cold ?? 0);
  return {
    since: since.toISOString(),
    channels: Object.fromEntries(byChannel.map((c) => [c.channel, c._count._all])) as Record<string, number>,
    tiers: tiers as Record<string, number>,
    hotRate: scored ? (tiers.hot ?? 0) / scored : null,
    medianLeadMs: times.length ? times[Math.floor(times.length / 2)]! : null,
    leadsTimed: times.length,
    deadLetters: dead.map((d) => ({
      id: d.id, jobName: d.jobName, error: d.error.slice(0, 300), attempts: d.attempts,
      failedAt: d.failedAt.toISOString(), replayedAt: d.replayedAt?.toISOString() ?? null,
    })),
  };
}

export async function adminSummaryGet(req: Request): Promise<Response> {
  if (!adminAllowed(req)) return json(401, { ok: false, error: "Sign in first." });
  return json(200, { ok: true, ...(await adminSummary()) });
}

const ReplayBody = z.union([z.object({ id: z.uuid() }), z.object({ all: z.literal(true) })]);
export async function adminReplayPost(req: Request): Promise<Response> {
  if (!adminAllowed(req)) return json(401, { ok: false, error: "Sign in first." });
  if (!(req.headers.get("content-type") ?? "").includes("application/json")) return json(415, { ok: false, error: "send JSON" });
  const b = ReplayBody.safeParse(await req.json().catch(() => null));
  if (!b.success) return json(400, { ok: false, error: "Say which dead letter to replay, or all." });
  const replayed = await replayDeadLetters("id" in b.data ? { id: b.data.id } : { all: true });
  return json(200, { ok: true, replayed });
}
