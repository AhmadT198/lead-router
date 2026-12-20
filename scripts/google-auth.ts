// One-time Google consent for Sheets (write) and Gmail (read-only), using the OAuth client copied from ops-agent.
// Opens nothing itself: prints a consent link, listens on 127.0.0.1 for Google's redirect, swaps the code for a
// refresh token and saves it to .env as GOOGLE_REFRESH_TOKEN. The token is never printed.
//
//   pnpm google:auth
//
// Sign in with the DEMO Google account (the inbox the "Leads" label lives in), not a personal one.
// If the client is a "Web application" type, add http://127.0.0.1:53682/ to its authorized redirect URIs first;
// a "Desktop" client accepts any loopback port. Or reuse a redirect the client already lists, with port and path:
//   GOOGLE_AUTH_REDIRECT=http://localhost:3000/api/auth/google/callback pnpm google:auth   (ops-agent's; stop the
//   web app on :3000 first)
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { setEnv } from "./env-file";

const SCOPES = ["https://www.googleapis.com/auth/spreadsheets", "https://www.googleapis.com/auth/gmail.readonly"];
const PORT = Number(process.env.GOOGLE_AUTH_PORT ?? 53682);
const id = process.env.GOOGLE_OAUTH_CLIENT_ID, secret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;
if (!id || !secret) { console.error("GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET are not in .env (run pnpm env:bootstrap)"); process.exit(1); }

const redirect = process.env.GOOGLE_AUTH_REDIRECT ?? `http://127.0.0.1:${PORT}/`;
const listen = new URL(redirect);
if (!["localhost", "127.0.0.1"].includes(listen.hostname)) { console.error("GOOGLE_AUTH_REDIRECT must be a localhost address"); process.exit(1); }
const state = randomBytes(16).toString("hex");
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const url = `https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({
  client_id: id, redirect_uri: redirect, response_type: "code", scope: SCOPES.join(" "), access_type: "offline", prompt: "consent",
  state, code_challenge: challenge, code_challenge_method: "S256",
})}`;

const server = createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", redirect);
  const q = u.searchParams;
  if (u.pathname !== listen.pathname || (!q.get("code") && !q.get("error"))) { res.writeHead(404).end(); return; }
  const done = (msg: string, code = 0) => { res.writeHead(200, { "content-type": "text/plain" }).end(msg); server.close(); setTimeout(() => process.exit(code), 100); };
  if (q.get("state") !== state) return done("State mismatch: start again with pnpm google:auth.", 1);
  if (q.get("error")) return done(`Google said: ${q.get("error")}`, 1);
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code: q.get("code")!, client_id: id, client_secret: secret, redirect_uri: redirect, grant_type: "authorization_code", code_verifier: verifier }),
  });
  const b = (await r.json()) as { refresh_token?: string; scope?: string; error?: string };
  if (!b.refresh_token) { console.error(`no refresh token (${r.status} ${b.error ?? ""})`); return done("Failed: see the terminal.", 1); }
  setEnv("GOOGLE_REFRESH_TOKEN", b.refresh_token);
  console.log(`granted scopes: ${b.scope}`);
  done("Connected. You can close this tab.");
});
server.listen(Number(listen.port || 80), listen.hostname === "localhost" ? "localhost" : "127.0.0.1", () => {
  console.log(`Open this link, sign in with the demo Google account and allow access:\n\n${url}\n\nWaiting on ${redirect} …`);
});
