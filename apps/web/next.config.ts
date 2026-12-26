import type { NextConfig } from "next";

// One .env for the whole repo (at its root). Variables already set (Vercel, Docker, CI) win.
try { process.loadEnvFile(new URL("../../.env", import.meta.url).pathname); } catch { /* no .env: fine in CI and prod */ }

// Sent with every answer: no other site may show these pages in a frame (a hidden frame could trick someone signed in to
// /admin into a click), no guessing of file types, and no plugins, foreign <base> or forms that post elsewhere.
const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

const config: NextConfig = {
  poweredByHeader: false,
  headers: async () => [{ source: "/:path*", headers: SECURITY_HEADERS }],
  output: "standalone", // the same image runs in compose and on kind; Vercel ignores this
  transpilePackages: ["@lr/core", "@lr/service", "@lr/adapters", "@lr/db"],
  serverExternalPackages: ["bullmq", "ioredis", "pg", "@prisma/adapter-pg"],
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
};
export default config;
