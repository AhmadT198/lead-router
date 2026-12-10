import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts", "mocks/test/**/*.test.ts", "suite/test/**/*.test.ts"],
    testTimeout: 20_000,
  },
});
