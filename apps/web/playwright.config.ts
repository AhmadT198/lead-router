import { defineConfig } from "@playwright/test";

// Runs against a web app and worker that are already up (CI starts both before the prod suite), with the mocks.
// E2E_BASE_URL picks another address.
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000", trace: "retain-on-failure" },
});
