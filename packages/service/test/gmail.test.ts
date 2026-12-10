// The Gmail poll against the mock Gmail API: reads only new mail in the Leads label, once, from where it stopped.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@lr/db";
import { bodyText, closeDeps, closeQueue, config, gmailPollPost, parseFrom, pollGmail } from "../src";

const POSITION = "gmail:historyId";
const MOCKS = config().MOCK_BASE_URL;
const ids: string[] = [];
let before: string | undefined;
const deliver = async (m: { from: string; subject?: string; text: string; label?: string }) => {
  const r = (await (await fetch(`${MOCKS}/_gmail/deliver`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(m) })).json()) as { id: string };
  ids.push(r.id);
  return r.id;
};

beforeAll(async () => {
  before = (await db().keyValue.findUnique({ where: { key: POSITION } }))?.value;
  await db().keyValue.deleteMany({ where: { key: POSITION } });
});
afterAll(async () => {
  await db().inboundMessage.deleteMany({ where: { channel: "email", externalId: { in: ids } } });
  if (before) await db().keyValue.upsert({ where: { key: POSITION }, create: { key: POSITION, value: before }, update: { value: before } });
  else await db().keyValue.deleteMany({ where: { key: POSITION } });
  await closeDeps(); await closeQueue(); await closeDb();
});

describe("Gmail poll", () => {
  it("parses senders and bodies", () => {
    expect(parseFrom('"Ana Kovac" <ana.k@mailbox.example>')).toEqual({ name: "Ana Kovac", email: "ana.k@mailbox.example" });
    expect(parseFrom("tom@becker-bikes.example")).toEqual({ email: "tom@becker-bikes.example" });
    const b64 = (s: string) => Buffer.from(s).toString("base64url");
    expect(bodyText({ mimeType: "multipart/alternative", parts: [{ mimeType: "text/plain", body: { data: b64("Yes, Thursday works.\n\nOn Mon, Dec 8, Pixel & Pine wrote:\n> Hi Ana") } }] })).toBe("Yes, Thursday works.");
    expect(bodyText({ mimeType: "text/html", body: { data: b64("<p>Need a <b>site</b></p>") } })).toBe("Need a  site");
  });

  it("starts from now, then reads only new mail in the Leads label, once", async () => {
    await deliver({ from: "Old <old@mailbox.example>", text: "Sent before the first poll: not imported" });
    expect(await pollGmail()).toMatchObject({ started: true, read: 0 });

    const lead = await deliver({ from: "Ana Kovac <ana.k@mailbox.example>", subject: "Website for my bakery", text: "Hi, we need a simple site. Budget around $1,500." });
    await deliver({ from: "News <news@shop.example>", text: "Weekly offers", label: "" }); // not in Leads
    expect(await pollGmail()).toEqual({ read: 1, queued: 1, duplicates: 0 });
    const row = await db().inboundMessage.findFirstOrThrow({ where: { channel: "email", externalId: lead } });
    expect([row.fromName, row.fromEmail, row.body.split("\n")[0]]).toEqual(["Ana Kovac", "ana.k@mailbox.example", "Website for my bakery"]);
    expect(await pollGmail()).toEqual({ read: 0, queued: 0, duplicates: 0 });
  });

  it("a poll that died before saving its position re-reads, and stores nothing twice", async () => {
    const pos = (await db().keyValue.findUniqueOrThrow({ where: { key: POSITION } })).value;
    await deliver({ from: "Kenji Watanabe <kenji@watanabe-law.example>", text: "Following up on the intake form." });
    expect(await pollGmail()).toEqual({ read: 1, queued: 1, duplicates: 0 });
    await db().keyValue.update({ where: { key: POSITION }, data: { value: pos } }); // as if the save never happened
    expect(await pollGmail()).toEqual({ read: 1, queued: 0, duplicates: 1 });
  });

  it("an expired position restarts from now instead of failing every poll", async () => {
    await db().keyValue.update({ where: { key: POSITION }, data: { value: "5" } });
    expect(await pollGmail()).toMatchObject({ started: true });
  });

  it("the endpoint needs the cron secret", async () => {
    expect((await gmailPollPost(new Request("http://x/api/intake/gmail/poll", { method: "POST" }))).status).toBe(401);
    const ok = await gmailPollPost(new Request("http://x/api/intake/gmail/poll", { method: "POST", headers: { authorization: `Bearer ${config().CRON_SECRET}` } }));
    expect(ok.status).toBe(200);
  });
});
