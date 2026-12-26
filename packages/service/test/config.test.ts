import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config";

const base = { DATABASE_URL: "postgresql://u:p@h:5432/d", WHATSAPP_APP_SECRET: "a-real-secret-0123456789", WHATSAPP_VERIFY_TOKEN: "verify-token-1", INTAKE_TOKEN: "t" };
/** What every public deploy needs for the demo's guards, so each test below fails on the one thing it checks. */
const demo = { TURNSTILE_SECRET_KEY: "ts-secret", OUTBOUND: "record", AI_MODE: "recorded" };

describe("config", () => {
  it("allows the test-only sandbox header in local production builds", () => {
    expect(parseConfig({ ...base, NODE_ENV: "production", ALLOW_SANDBOX_HEADER: "1" }).ALLOW_SANDBOX_HEADER).toBe("1");
  });
  it("refuses it, and local-default secrets, on any public deployment", () => {
    expect(() => parseConfig({ ...base, VERCEL_ENV: "preview", ALLOW_SANDBOX_HEADER: "1" })).toThrow(/ALLOW_SANDBOX_HEADER/);
    expect(() => parseConfig({ ...base, VERCEL_ENV: "preview", METRICS: "1" })).toThrow(/METRICS/);
    expect(() => parseConfig({ ...base, DEPLOY_ENV: "public", WHATSAPP_APP_SECRET: "local-only-whatsapp-secret-change-me" })).toThrow(/WHATSAPP_APP_SECRET/);
    expect(() => parseConfig({ ...base, ...demo, VERCEL_ENV: "production", INTAKE_TOKEN: "" })).toThrow(/INTAKE_TOKEN/);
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

describe("QStash", () => {
  it("syncs HubSpot inline on QStash (no worker to run the batcher), and refuses batch there", () => {
    expect(parseConfig({ ...base, QUEUE_BACKEND: "qstash" }).CRM_SYNC).toBe("inline");
    expect(parseConfig({ ...base }).CRM_SYNC).toBe("batch");
    expect(() => parseConfig({ ...base, QUEUE_BACKEND: "qstash", CRM_SYNC: "batch" })).toThrow(/CRM_SYNC=batch/);
    expect(parseConfig({ ...base }).SLACK_SHEET_SYNC).toBe("inline");
    expect(() => parseConfig({ ...base, QUEUE_BACKEND: "qstash", SLACK_SHEET_SYNC: "batch" })).toThrow(/SLACK_SHEET_SYNC=batch/);
  });
});

describe("public deploy secrets", () => {
  const pub = { ...base, ...demo, DEPLOY_ENV: "public", CRON_SECRET: "c".repeat(40), ADMIN_TOKEN: "a".repeat(32) };
  it("needs the demo's guards: Turnstile, nothing sent outside, no mock model, REST Redis credentials", () => {
    expect(parseConfig(pub).OUTBOUND).toBe("record");
    expect(() => parseConfig({ ...pub, TURNSTILE_SECRET_KEY: "" })).toThrow(/TURNSTILE_SECRET_KEY/);
    expect(() => parseConfig({ ...pub, OUTBOUND: "services" })).toThrow(/OUTBOUND/);
    expect(() => parseConfig({ ...pub, AI_MODE: "mock" })).toThrow(/AI_MODE/);
    expect(() => parseConfig({ ...pub, REDIS_CLIENT: "rest" })).toThrow(/UPSTASH_REDIS_REST/);
    expect(parseConfig({ ...base, OUTBOUND: "services", AI_MODE: "mock" }).OUTBOUND).toBe("services"); // local: anything goes
  });
  it("needs a real cron secret", () => {
    expect(() => parseConfig({ ...pub, CRON_SECRET: "" })).toThrow(/CRON_SECRET/);
    expect(() => parseConfig({ ...pub, CRON_SECRET: "local-only-cron-secret-change-me-in-production-32" })).toThrow(/CRON_SECRET/);
    expect(parseConfig(pub).CRON_SECRET).toHaveLength(40);
  });
  it("needs an admin token", () => {
    expect(() => parseConfig({ ...pub, ADMIN_TOKEN: "" })).toThrow(/ADMIN_TOKEN/);
    expect(() => parseConfig({ ...pub, ADMIN_TOKEN: "short" })).toThrow(/ADMIN_TOKEN/);
  });
  it("refuses the qstash-dev signing keys on QStash", () => {
    const q = { ...pub, QUEUE_BACKEND: "qstash", QSTASH_TOKEN: "tok", QSTASH_CURRENT_SIGNING_KEY: "sig_real_current", QSTASH_NEXT_SIGNING_KEY: "sig_real_next" };
    expect(parseConfig(q).QUEUE_BACKEND).toBe("qstash");
    expect(() => parseConfig({ ...q, QSTASH_CURRENT_SIGNING_KEY: "sig_7kYjw48mhY7kAjqNGcy6cr29RJ6r" })).toThrow(/QSTASH_CURRENT_SIGNING_KEY/);
    expect(() => parseConfig({ ...q, QSTASH_NEXT_SIGNING_KEY: "" })).toThrow(/QSTASH_NEXT_SIGNING_KEY/);
    expect(() => parseConfig({ ...q, QSTASH_TOKEN: "" })).toThrow(/QSTASH_TOKEN/);
  });
});
