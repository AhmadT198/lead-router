// Who may open /admin. Kept apart from admin-api.ts (no database or queue imports) so the page can check the cookie.
import { createHmac, timingSafeEqual } from "node:crypto";
import { config } from "./config";

export const ADMIN_COOKIE = "lr_admin";
export const proof = (token: string) => createHmac("sha256", token).update("lead-router admin v1").digest("hex");
/** Compares secrets in constant time. By bytes, not characters: timingSafeEqual throws when "é" makes the byte lengths differ. */
export function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookie(req: Request, name: string): string {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

export function adminAllowed(req: Request): boolean {
  const token = config().ADMIN_TOKEN;
  if (!token) return true; // config refuses an empty token on a public deploy
  return same(cookie(req, ADMIN_COOKIE), proof(token));
}

/** For the server-rendered page, which has the cookie value rather than a Request. */
export function adminAllowedCookie(value: string | undefined): boolean {
  const token = config().ADMIN_TOKEN;
  return !token || same(value ?? "", proof(token));
}

