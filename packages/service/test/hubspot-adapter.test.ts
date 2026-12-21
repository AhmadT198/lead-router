// The HubSpot adapter against the stand-in, on the three things real HubSpot taught us (pnpm hubspot:check, 2026-12-21):
// an update echoes only the properties sent, one refused email fails the whole batch, and a currency the account
// hasn't turned on is refused.
import { describe, expect, it } from "vitest";
import { HubSpotCrm, dealProps, refusedEmails } from "@lr/adapters";
import type { CrmContactInput, CrmDealInput } from "@lr/core";
import { config } from "../src";

const MOCKS = config().MOCK_BASE_URL;
const crm = new HubSpotCrm({ baseUrl: `${MOCKS}/hubspot`, token: "mock", limiter: { take: async () => {} } as never, currencies: ["USD"] });
const stats = async () => ((await (await fetch(`${MOCKS}/_stats`)).json()) as { hubspot: unknown }).hubspot as { contacts: Record<string, string>[]; deals: Record<string, string>[]; links: string[] };
const run = Date.now().toString(36);
const contact = (key: string, email: string | null): CrmContactInput =>
  ({ key, email, phone: null, name: "Demo user", company: null, nameNorm: "demo user", companyNorm: null, domain: null, lastInboundAt: new Date().toISOString(), repliedAt: null }) as CrmContactInput;
const deal = (key: string, contactKey: string, isNew: boolean, budget: [number, string] | null = null): CrmDealInput =>
  ({ key, contactKey, isNew, name: `Demo – ${key}`, amount: budget?.[0] ?? null, currency: budget?.[1] ?? null, tier: "warm", score: 50, need: "A website" }) as CrmDealInput;

describe("HubSpot adapter", () => {
  it("links a new deal to a contact that already exists (an update reply has no lr_key unless it was sent)", async () => {
    const k = `a.${run}@example.com`;
    await crm.upsertBatch([{ contact: contact(k, k), deal: deal(k, k, true) }]);
    const r = await crm.upsertBatch([{ contact: contact(k, k), deal: deal(`${k}:2`, k, true) }]);
    expect(r[0]!.contactId).not.toBe("");
    const s = await stats();
    const c = s.contacts.find((x) => x.lr_key === k)!;
    const d2 = s.deals.find((x) => x.lr_deal_key === `${k}:2`)!;
    expect(s.links).toContain(`${c.id}->${d2.id}`);
  });

  it("one email HubSpot refuses doesn't block the rest of the batch; the address stays in lr_email", async () => {
    const good = `b.${run}@example.com`, odd = `c.${run}@mailbox.example`;
    const r = await crm.upsertBatch([{ contact: contact(good, good), deal: deal(good, good, true) }, { contact: contact(odd, odd), deal: deal(odd, odd, true) }]);
    expect(r).toHaveLength(2);
    const s = await stats();
    expect(s.contacts.find((x) => x.lr_key === good)?.email).toBe(good);
    const o = s.contacts.find((x) => x.lr_key === odd)!;
    expect(o.email ?? null).toBeNull();
    expect(o.lr_email).toBe(odd);
  });

  it("a budget in a currency the account doesn't take goes in the description, never mislabelled", async () => {
    expect(dealProps(deal("x", "x", true, [4000, "EUR"]), ["USD"])).toMatchObject({ amount: null, description: "A website Stated budget: 4000 EUR." });
    expect(dealProps(deal("x", "x", true, [4000, "EUR"]), ["USD"])).not.toHaveProperty("deal_currency_code");
    expect(dealProps(deal("x", "x", true, [1200, "usd"]), ["USD"])).toMatchObject({ amount: "1200", deal_currency_code: "USD", description: "A website" });
    const k = `d.${run}@example.com`;
    await crm.upsertBatch([{ contact: contact(k, k), deal: deal(k, k, true, [4000, "EUR"]) }]);
    expect((await stats()).deals.find((x) => x.lr_deal_key === k)?.description).toMatch(/Stated budget: 4000 EUR/);
  });

  it("reads refused addresses out of HubSpot's error body", () => {
    const body = '{"message":"Property values were not valid: [{\\"message\\":\\"Email address A@b.example is invalid\\",\\"error\\":\\"INVALID_EMAIL\\"}]"}';
    expect(refusedEmails(body)).toEqual(["a@b.example"]);
    expect(refusedEmails('{"category":"VALIDATION_ERROR"}')).toEqual([]);
  });
});
