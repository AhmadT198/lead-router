// A Google access token from the refresh token `pnpm google:auth` saved (one OAuth client and one consent, for
// Sheets and Gmail). Cached until a minute before it expires. Mock mode needs none.
import { config } from "./config";

let cached: { token: string; until: number } | undefined;

export async function googleAccessToken(): Promise<string> {
  if (cached && Date.now() < cached.until) return cached.token;
  const c = config();
  if (!c.GOOGLE_OAUTH_CLIENT_ID || !c.GOOGLE_OAUTH_CLIENT_SECRET || !c.GOOGLE_REFRESH_TOKEN) {
    throw new Error("Google isn't connected: run `pnpm google:auth` (needs GOOGLE_OAUTH_CLIENT_ID/SECRET in .env)");
  }
  const r = await fetch(c.GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: c.GOOGLE_OAUTH_CLIENT_ID, client_secret: c.GOOGLE_OAUTH_CLIENT_SECRET, refresh_token: c.GOOGLE_REFRESH_TOKEN, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(10_000),
  });
  const b = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!r.ok || !b.access_token) throw new Error(`Google token refresh failed: ${r.status} ${b.error ?? ""}`); // never the token itself
  cached = { token: b.access_token, until: Date.now() + ((b.expires_in ?? 3600) - 60) * 1000 };
  return cached.token;
}
