import { defineConfig } from "vitest/config";

// Integration tests use the local stack (pnpm infra:up) and the root .env; variables already set win.
// Tests read with the stand-in model and no local bot check, whatever the root .env is set to for trying the site
// by hand: a test must never spend a live model call. Tests that need another mode set it themselves.
process.env.AI_MODE ??= "mock";
process.env.NEXT_PUBLIC_TURNSTILE_TEST ??= "0";
try { process.loadEnvFile(new URL("./.env", import.meta.url).pathname); } catch { /* CI sets its own */ }
// Tests get their own queues: a worker running beside them (pnpm dev) must never pick up a test's jobs.
process.env.REDIS_PREFIX = "lrtest";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "mocks/test/**/*.test.ts", "suite/test/**/*.test.ts"],
    testTimeout: 20_000,
    hookTimeout: 30_000,
    fileParallelism: false, // integration tests share one database and Redis
  },
});
