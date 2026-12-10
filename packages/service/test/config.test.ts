import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config";

const base = { DATABASE_URL: "postgresql://u:p@h:5432/d", WHATSAPP_APP_SECRET: "a-real-secret-0123456789", WHATSAPP_VERIFY_TOKEN: "verify-token-1", INTAKE_TOKEN: "t" };

describe("config", () => {
  it("allows the test-only sandbox header in local production builds", () => {
    expect(parseConfig({ ...base, NODE_ENV: "production", ALLOW_SANDBOX_HEADER: "1" }).ALLOW_SANDBOX_HEADER).toBe("1");
  });
  it("refuses it, and local-default secrets, on any public deployment", () => {
    expect(() => parseConfig({ ...base, VERCEL_ENV: "preview", ALLOW_SANDBOX_HEADER: "1" })).toThrow(/ALLOW_SANDBOX_HEADER/);
    expect(() => parseConfig({ ...base, DEPLOY_ENV: "public", WHATSAPP_APP_SECRET: "local-only-whatsapp-secret-change-me" })).toThrow(/WHATSAPP_APP_SECRET/);
    expect(() => parseConfig({ ...base, VERCEL_ENV: "production", INTAKE_TOKEN: "" })).toThrow(/INTAKE_TOKEN/);
  });
  it("names what is wrong without echoing values", () => {
    expect(() => parseConfig({ ...base, WHATSAPP_APP_SECRET: "short" })).toThrow(/WHATSAPP_APP_SECRET/);
    try { parseConfig({ ...base, WHATSAPP_APP_SECRET: "short" }); } catch (e) { expect(String(e)).not.toContain("short\""); }
  });
});

describe("blank values", () => {
  it("treats KEY= in .env as unset, so the default applies", () => {
    expect(parseConfig({ ...base, SHEET_ID: "" }).SHEET_ID).toBe("lead-router-mock");
  });
});
