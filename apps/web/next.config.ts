import type { NextConfig } from "next";

// One .env for the whole repo (at its root). Variables already set (Vercel, Docker, CI) win.
try { process.loadEnvFile(new URL("../../.env", import.meta.url).pathname); } catch { /* no .env: fine in CI and prod */ }

const config: NextConfig = {
  output: "standalone", // the same image runs in compose and on kind; Vercel ignores this
  transpilePackages: ["@lr/core", "@lr/service", "@lr/adapters", "@lr/db"],
  serverExternalPackages: ["bullmq", "ioredis", "pg", "@prisma/adapter-pg"],
  outputFileTracingRoot: new URL("../..", import.meta.url).pathname,
};
export default config;
