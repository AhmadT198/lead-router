// The demo in a real browser: the whole script from the brief, then accessibility and layout on every page.
//   Send -> steps arrive -> deliver again (ignored) -> skip ahead -> reply -> later follow-ups stop -> same person by form, merged
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";

const card = (page: Page, name: string) => page.locator("article", { has: page.getByRole("heading", { name, level: 3 }) });

test("the demo script", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Reliable AI lead intake for WhatsApp, web forms and email");
  await expect(page.getByRole("heading", { name: "Try the demo", level: 2 })).toBeVisible();
  await expect(page.getByText(/^Demo data ·/)).toBeVisible(); // the demo says it is one
  const steps = page.getByRole("list", { name: "Demo steps" });
  await expect(steps.locator("li[aria-current=step]")).toContainText("Send a lead");
  await expect(page.getByText("No leads yet.")).toBeVisible();
  await expect(page.getByText(/^Local stand-ins, not the real services/)).toBeVisible(); // says what is a stand-in

  await page.getByRole("button", { name: /Dental clinic wants a chatbot/ }).click();
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await expect(page.getByText("Received and queued.")).toBeVisible({ timeout: 20_000 }); // a board's first send waits for Cloudflare's bot check, up to 15 s

  const lead = card(page, "Demo user 1");
  await expect(lead.getByText("Hot lead · 90")).toBeVisible({ timeout: 20_000 });
  const need = (await lead.locator("[data-need]").innerText()).trim(); // the model's own words, so read, not typed in
  expect(need).toMatch(/chatbot/i);
  await expect(lead.locator("[data-facts]")).toBeVisible(); // budget, timing and contact are on the card itself, before opening the details
  await expect(lead.locator("[data-facts]")).toContainText(/Budget\s*\$2,000/);
  await expect(lead.locator("[data-facts]")).toContainText("+15550100101");
  await lead.locator("summary[data-messages]").click(); // the card opens on a summary and its follow-ups; the messages and steps are one click in
  // the route above the board follows the same message to its end
  const route = page.getByRole("list", { name: "Pipeline route for your latest inquiry" });
  await expect(route.locator('li[data-state="done"]')).toHaveCount(6, { timeout: 20_000 });
  await expect(page.getByText(/All six stations (in|done)/)).toBeVisible();
  // what was done with it is one sentence; the six steps and their times are one more click in
  await expect(lead.locator("summary[data-outcome]")).toContainText("Saved to HubSpot and the Sheet. Slack alerted. Three follow-ups written.", { timeout: 20_000 });
  const rail = lead.getByRole("list", { name: "Pipeline steps" }).first();
  await expect(rail).toBeHidden();
  await lead.locator("summary[data-outcome]").click();
  for (const step of ["Read", "Match", "HubSpot", "Slack", "Follow-ups", "Sheet"]) {
    await expect(rail.locator('li[data-state="done"]', { hasText: step })).toBeVisible({ timeout: 20_000 });
  }
  await expect(lead.getByText("Slack alert sent")).toBeVisible();
  await expect(lead.getByText(/In HubSpot/)).toBeVisible({ timeout: 20_000 });

  // a webhook delivered twice is one message
  await page.getByRole("button", { name: "Deliver it again" }).click();
  await expect(page.getByText("Ignored: this message id was already received.")).toBeVisible();
  await expect(lead.getByRole("list", { name: /^Messages from this contact/ }).locator("> li")).toHaveCount(1);

  // follow-ups: the AI drafted three; only today's asks for approval, the others on their day (a new board starts on Require approval)
  const followups = lead.getByRole("region", { name: "Follow-up messages" });
  const update = lead.locator("[data-last-update]");
  await expect(update).toHaveText("Last update: Day 0 message needs your approval");
  await expect(followups.locator('[data-followup="waiting"]')).toHaveCount(1);
  await expect(followups.locator('[data-followup="later"]')).toHaveCount(2);
  await expect(followups.locator("[data-decided] > summary")).toContainText("2 to come");
  await expect(update).toHaveAttribute("data-signal", "action"); // the bar on top asks for it
  const summary = page.locator("[data-board-summary]");
  await expect(summary).toHaveText("1 needs your approval");
  await expect(steps.locator("li[aria-current=step]")).toContainText("Approve the day 0 message");
  await expect(steps.getByRole("button", { name: /Approve|Skip|Reply/ })).toHaveCount(0); // the tracker shows progress; the buttons are on the card
  await lead.getByRole("button", { name: "Approve Demo user 1's day 0 message" }).click();
  await expect(page.getByText("Demo user 1's day 0 message is approved and sent.")).toBeVisible();
  await expect(followups.locator('[data-day="0"]')).toHaveAttribute("data-followup", "sent");
  // a decided message leaves the card for the closed dropdown; the waiting ones stay open
  await expect(followups.locator('[data-day="0"]')).toBeHidden();
  await expect(followups.locator('[data-day="2"]')).toBeHidden(); // not its day yet
  await expect(update).toHaveAttribute("data-signal", "none"); // nothing to decide, and what you just did yourself isn't news
  await expect(update).toHaveText("Last update: Day 0 sent just now, no reply yet");
  await expect(steps.locator("li[aria-current=step]")).toContainText("Skip ahead 2 days");
  await lead.getByRole("button", { name: "Skip ahead 2 days" }).click();
  await expect(page.getByText(/Two days later: 0 follow-ups sent, 1 waiting for your approval/)).toBeVisible();
  await expect(followups.locator('[data-day="2"]')).toHaveAttribute("data-followup", "waiting"); // due, but not approved: not sent
  await expect(followups.locator('[data-day="2"]')).toBeVisible();
  await expect(followups.locator('[data-day="5"]')).toBeHidden();
  await expect(update).toContainText("Day 2 message needs your approval");
  await expect(update).toHaveAttribute("data-signal", "action");
  await expect(lead.getByText("Approve the day 2 message above to send it.")).toBeVisible();

  // edit day 2, then approve it: the edited text is what goes out, and the AI's draft is kept
  const day2 = followups.locator('[data-day="2"]');
  const draft = (await day2.locator("p").first().innerText()).trim();
  await day2.getByRole("button", { name: /^Edit/ }).click();
  await day2.getByRole("textbox").fill("Hi! Checking in on the chatbot for your clinic. Would a short call on Thursday work? – Demo Studio");
  await day2.getByRole("button", { name: "Save and approve" }).click();
  await expect(day2).toHaveAttribute("data-followup", "sent");
  await followups.locator("[data-decided] > summary").click();
  await expect(day2.getByText("Would a short call on Thursday work?", { exact: false })).toBeVisible();
  await day2.getByText("Edited by you").click();
  await expect(day2.getByText(draft)).toBeVisible();

  await expect(steps.locator("li[aria-current=step]")).toContainText("Reply as Demo user 1");
  await expect(lead.getByRole("button", { name: "Skip ahead to day 5" })).toBeVisible(); // replying now isn't forced
  await expect(lead.getByRole("button", { name: "Reply as Demo user 1" })).toBeVisible();
  // from the click on, the card must never claim there was nothing to stop: day 5 hadn't gone out
  await page.evaluate(() => {
    const w = window as unknown as { wrong: boolean };
    w.wrong = false;
    new MutationObserver(() => { w.wrong ||= document.body.innerText.includes("They answered after the last follow-up"); }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await lead.getByRole("button", { name: "Reply as Demo user 1" }).click();
  await expect(page.getByText("Demo user 1 replied by WhatsApp.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reply as Demo user 1" })).toHaveCount(0, { timeout: 1_000 }); // gone at once: one reply is enough
  await expect(lead.getByText("They replied, so the ones not sent yet won't be.")).toBeVisible({ timeout: 20_000 }); // the dropdown stays open through the board's updates
  expect(await page.evaluate(() => (window as unknown as { wrong: boolean }).wrong)).toBe(false);
  await expect(followups.locator("[data-decided] > summary")).toContainText("2 sent, 1 cancelled");
  await expect(update.locator("p").first()).toHaveText("Last update: Replied just now", { timeout: 20_000 }); // on the board's clock, not "2 days ago"
  await expect(update.locator("[data-said]")).toHaveText(/.+[.?]$/); // what they said
  await expect(update).toHaveAttribute("data-signal", "news");
  await expect(summary).toHaveText("1 new update");
  await page.reload();
  await expect(update).toHaveAttribute("data-signal", "news", { timeout: 10_000 }); // still unseen after a reload
  await update.getByRole("button", { name: "Mark as seen" }).click();
  await expect(update).toHaveAttribute("data-signal", "none");
  await expect(summary).toHaveCount(0);
  await page.reload();
  await expect(update).toContainText("Replied", { timeout: 10_000 });
  await expect(update).toHaveAttribute("data-signal", "none"); // seen stays seen
  await lead.locator("summary[data-messages]").click();
  await followups.locator("[data-decided] > summary").click();
  await expect(followups.locator('[data-day="5"]').getByText("Cancelled: lead replied")).toBeVisible({ timeout: 20_000 });
  await expect(followups.locator('[data-day="5"]').getByRole("button")).toHaveCount(0); // nothing left to approve
  await expect(lead.getByRole("list", { name: /^Messages from this contact/ }).locator("> li")).toHaveCount(2, { timeout: 20_000 });
  const times = await lead.getByRole("list", { name: /^Messages from this contact/ }).locator("> li time").evaluateAll((e) => e.map((t) => Date.parse(t.getAttribute("datetime")!)));
  expect(times[0]).toBeGreaterThan(times[1]!); // the latest message comes first
  await expect(lead.locator('li[data-state="done"]', { hasText: "Sheet" })).toHaveCount(2, { timeout: 20_000 }); // the reply is fully processed
  const did = lead.locator("summary[data-outcome]");
  await expect(did.first()).toContainText("Added to this card (same phone). Saved to HubSpot and the Sheet. Not hot, so no Slack alert. No new follow-ups.");
  await expect(did.last()).toContainText("Slack alerted. Three follow-ups written."); // each message says only what happened to it
  await expect(lead.getByText("Hot lead · 90")).toBeVisible(); // "yes, let's talk" doesn't turn a hot lead cold
  await expect(lead.locator("[data-need]")).toHaveText(need); // the reply's own "need" doesn't replace theirs
  await expect(page.getByText("All steps done.", { exact: false })).toBeVisible();
  await expect(lead.getByText("They answered, so no more follow-ups will be sent.", { exact: false })).toBeVisible();
  await expect(page.getByRole("button", { name: /Skip ahead/ })).toHaveCount(0); // nothing left that a skip would send

  // the same person by the web form: merged into the same card, not a second contact
  await page.getByRole("tab", { name: "Web form" }).click();
  await page.getByRole("button", { name: /Demo user 1 again, by form/ }).click();
  await page.getByRole("button", { name: "Submit the demo form" }).click();
  await expect(lead.getByText(/web form message .* joined this card/)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("article h3", { hasText: "Demo user 1" })).toHaveCount(1);

  // spam is filtered, not on the board
  await page.getByRole("tab", { name: "WhatsApp" }).click();
  await page.getByRole("button", { name: /Followers offer/ }).click();
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await expect(page.getByText(/Filtered as spam \(1\)/)).toBeVisible({ timeout: 20_000 });

  // the filled board, in both themes
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" }); // no colour transitions mid-check
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(r.violations.map((v) => `${scheme}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  }

  await page.getByRole("button", { name: "Start over" }).click();
  await expect(page.getByText("No leads yet.")).toBeVisible();
});

const rulesTab = (page: Page) => page.getByRole("tab", { name: /^Rules/ });

test("Auto-send: follow-ups go out on their day without approval, and one can be cancelled before it goes", async ({ page }) => {
  await page.goto("/");
  await rulesTab(page).click();
  await page.getByRole("radio", { name: "Auto-send" }).click();
  await expect(page.getByText("Auto-send is on.")).toBeVisible({ timeout: 20_000 }); // a new visitor's first action waits for the bot check's token
  await expect(page.getByRole("radio", { name: "Auto-send" })).toHaveAttribute("aria-checked", "true");
  await page.getByRole("tab", { name: "Send a lead" }).click();
  await page.getByRole("tab", { name: "Web form" }).click();
  await page.getByRole("button", { name: "Submit the demo form" }).click();
  const lead = page.locator("article").first();
  const followups = lead.getByRole("region", { name: "Follow-up messages" });
  await expect(followups.locator('[data-day="0"]')).toHaveAttribute("data-followup", "sent", { timeout: 30_000 }); // the worker sent it, nobody approved it
  const steps = page.getByRole("list", { name: "Demo steps" });
  await expect(steps.getByText("Approve the day 0 message")).toHaveCount(0); // no approval step on Auto-send
  const day5 = followups.locator('[data-day="5"]');
  await expect(day5).toHaveAttribute("data-followup", "approved");
  await followups.locator("[data-decided] > summary").click(); // nothing needs a decision, so all three are in the dropdown
  await day5.getByRole("button", { name: /^Cancel/ }).click();
  await expect(day5.getByText("Cancelled by you")).toBeVisible();
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(page.getByText("No leads yet.")).toBeVisible();
  await rulesTab(page).click();
  await expect(page.getByRole("radio", { name: "Require approval" })).toHaveAttribute("aria-checked", "true"); // Start over resets the mode
});

test("rules: shown as lists; editable with the live AI, locked with the reason when there is none; Start over resets them", async ({ page }) => {
  await page.goto("/");
  await rulesTab(page).click();
  const panel = page.getByRole("tabpanel", { name: /^Rules/ });
  await expect(panel.getByRole("heading", { name: "Scoring rules" })).toBeVisible();
  await expect(panel.getByRole("heading", { name: "How follow-ups are written" })).toBeVisible();
  await expect(panel.getByRole("textbox", { name: "Scoring rule 3" })).toHaveValue("Raises the score: a stated budget of $1,500 or more.");
  const state = await page.evaluate(() => fetch("/api/demo/state").then((r) => r.json()));
  if (state.freeTextCode === "mock" || state.freeTextCode === "no-model") {
    await expect(panel.getByRole("status")).toContainText("can't change anything");
    await expect(panel.getByRole("textbox", { name: "Scoring rule 1" })).toBeDisabled();
    return;
  }
  await panel.getByRole("button", { name: "Add a writing rule" }).click();
  await panel.getByRole("textbox", { name: "Writing rule 8" }).fill("Always mention their budget.");
  await panel.getByRole("button", { name: "Save rules" }).click();
  await expect(panel.getByText("Rules saved.", { exact: false })).toBeVisible();
  await expect(rulesTab(page)).toContainText("your own");
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(rulesTab(page)).not.toContainText("your own");
  await expect(panel.getByRole("textbox", { name: "Writing rule 8" })).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Save rules" })).toHaveCount(0);
});

test("two leads, Start over while the first is still running, then a clean second run", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await page.getByRole("button", { name: "Start over" }).click(); // mid-run, before the ball reaches the end
  await expect(page.getByText("No leads yet.")).toBeVisible({ timeout: 20_000 });
  const steps = page.getByRole("list", { name: "Demo steps" });
  await expect(steps.locator("li[aria-current=step]")).toContainText("Send a lead");

  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await expect(card(page, "Demo user 1").getByText("Hot lead · 90")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("tab", { name: "Email" }).click();
  await page.getByRole("button", { name: "Send the demo email" }).click();
  await expect(page.locator("article")).toHaveCount(2, { timeout: 30_000 });
  const second = page.locator("article").filter({ hasNot: page.getByRole("heading", { name: "Demo user 1", level: 3 }) });
  const name = (await second.getByRole("heading", { level: 3 }).innerText()).trim();
  await expect(second.getByRole("group", { name: /^Next step/ })).toContainText("Approve the message above", { timeout: 20_000 }); // the next step is on the newest lead's card
  await expect(card(page, "Demo user 1").getByRole("group", { name: /^Next step/ })).toHaveCount(0); // and only there
  // the older card's own buttons still work
  await card(page, "Demo user 1").getByRole("button", { name: "Approve Demo user 1's day 0 message" }).click();
  await expect(card(page, "Demo user 1").locator('[data-day="0"]')).toHaveAttribute("data-followup", "sent");
  await card(page, "Demo user 1").getByRole("button", { name: "Reply as Demo user 1" }).click();
  await expect(card(page, "Demo user 1").locator("[data-last-update]")).toContainText("Replied just now", { timeout: 20_000 });
  await expect(page.locator("article").filter({ hasText: name }).locator("[data-last-update]")).toContainText("needs your approval");
  await expect(card(page, "Demo user 1").getByRole("button", { name: /^Reply as/ })).toHaveCount(0);
  await expect(page.locator("article").filter({ hasText: name }).getByRole("button", { name: /^Reply as/ })).toHaveCount(0); // nothing was sent to the other lead yet, so it has nothing to reply to
  // the tracker follows the second lead from its own step 2: nothing of the first lead's run carries over
  await expect(steps.locator("li[aria-current=step]")).toContainText("Approve the day 0 message");
  await expect(page.getByRole("button", { name: /Skip ahead/ })).toHaveCount(0);

  // reload in the middle: finished leads show complete, nothing replays from scratch
  await page.reload();
  await expect(page.locator("article")).toHaveCount(2, { timeout: 20_000 });
  expect(errors).toEqual([]);
});

for (const [width, height] of [[1440, 900], [390, 780], [320, 640]] as const) {
  test(`the whole demo without scrolling: each next button is already on screen (${width} px)`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#demo");
    const lead = card(page, "Demo user 1");
    /** Presses where the button is, like a person: never through Playwright's own scrolling. */
    const press = async (b: Locator) => {
      await expect(b).toBeInViewport({ ratio: 1, timeout: 45_000 });
      await expect(b).toBeEnabled();
      let last = -1;
      await expect.poll(async () => { const y = (await b.boundingBox())!.y; const still = y === last; last = y; return still; }, { intervals: [150] }).toBe(true); // the glide has ended
      const r = (await b.boundingBox())!;
      await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    };
    const send = page.getByRole("button", { name: "Send demo WhatsApp message" });
    if (height < 700) await send.scrollIntoViewIfNeeded(); // a very small phone: one scroll to the first button, none after
    await press(send);
    await press(lead.getByRole("button", { name: /^Approve .* day 0/ }));
    await press(lead.getByRole("button", { name: "Skip ahead 2 days" }));
    await press(lead.getByRole("button", { name: /^Approve .* day 2/ }));
    await press(lead.getByRole("button", { name: "Reply as Demo user 1" }));
    await expect(lead.getByText("Their message is going through the same six steps.")).toBeVisible();
    await press(lead.getByRole("button", { name: "Send another lead" }));
    await expect(send).toBeInViewport({ ratio: 1, timeout: 5_000 }); // back where the next lead is picked
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  });
}

const glowing = (el: Locator) => el.evaluate((e) => new Promise<boolean>((done) => { // resolves once the glow plays, or after 25 s
  const t0 = Date.now();
  const look = () => (e.getAnimations().some((a) => a.id === "glow") ? done(true) : Date.now() - t0 > 25_000 ? done(false) : requestAnimationFrame(look));
  look();
}));

for (const [what, size, motion] of [["desktop", { width: 1440, height: 900 }, "no-preference"], ["phone, reduced motion", { width: 390, height: 780 }, "reduce"]] as const) {
  test(`all six stations done: the page goes to the card and it glows (${what})`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto("/#demo");
    await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
    const lead = card(page, "Demo user 1");
    await lead.waitFor({ timeout: 30_000 });
    expect(await glowing(lead)).toBe(true);
    await expect(page.getByText("All six stations", { exact: false })).toHaveCount(1); // not before the last station
    const top = await lead.evaluate((e) => e.getBoundingClientRect().top);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(top).toBeLessThan(size.height / 2);
    // a reload shows the same finished lead: no scroll, no glow
    await page.goto("/");
    await page.reload();
    await lead.waitFor({ timeout: 20_000 });
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(3000);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  });
}

/** From now until the route is complete: where the route is on screen in every frame (scrollY also moves when something above changes height), and how far the running station was out of view. */
const record = (page: Page) => page.evaluate(() => {
  const log: { t: number; y: number; scroll: number; at: string; out: number; under: number }[] = [];
  (window as unknown as { log: typeof log }).log = log;
  const look = () => {
    const li = document.querySelector('#route-h')!.closest("section")!.querySelector('li[data-state="now"]');
    const r = li?.getBoundingClientRect();
    log.push({ t: performance.now(), y: -document.querySelector("#route-h")!.getBoundingClientRect().top, scroll: scrollY, under: Math.round(innerHeight - document.querySelector("#demo")!.getBoundingClientRect().bottom), at: li?.textContent?.slice(0, 5) ?? "", out: r ? Math.max(0, r.bottom - innerHeight, -r.top) : 0 });
    requestAnimationFrame(look);
  };
  look();
});
type Frame = { t: number; y: number; scroll: number; at: string; out: number; under: number };
const frames = (page: Page) => page.evaluate(() => (window as unknown as { log: Frame[] }).log);
/** Fastest move, in px per second, over any 100 ms. A jump shows as many thousands. */
const topSpeed = (log: Frame[]) => { let max = 0, i = 0; for (const f of log) { while (f.t - log[i]!.t > 100) i++; if (f.t - log[i]!.t > 50) max = Math.max(max, Math.abs(f.y - log[i]!.y) / (f.t - log[i]!.t) * 1000); } return max; };

for (const [width, height] of [[1440, 900], [1280, 640], [390, 780]] as const) {
  test(`after Send the page follows the running station smoothly (${width}x${height})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#demo");
    const send = page.getByRole("button", { name: "Send demo WhatsApp message" });
    await send.scrollIntoViewIfNeeded();
    await record(page);
    await send.click();
    await page.getByText("All six stations", { exact: false }).waitFor({ timeout: 45_000 });
    await expect(page.getByText("All six stations", { exact: false })).toBeInViewport();
    const log = await frames(page), first = log.find((f) => f.at)!.t;
    expect(new Set(log.map((f) => f.at).filter(Boolean)).size).toBeGreaterThanOrEqual(5); // it watched the stations go by
    expect(log.filter((f) => f.t > first + 1200 && f.out > 0)).toEqual([]); // the first one gets a moment to come into view
    expect(topSpeed(log)).toBeLessThan(2000);
    expect(Math.max(...log.map((f) => f.under))).toBeLessThanOrEqual(0); // the page under the green section never flashes up
    for (let i = 1; i < log.length; i++) expect(Math.max(log[i]!.y - log[i - 1]!.y, log[i]!.scroll - log[i - 1]!.scroll)).toBeGreaterThanOrEqual(-2); // never scrolls back up
  });
}

test("an old answer about the board that arrives late doesn't empty it or stop the page following", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#demo");
  await page.getByText("No leads yet.").waitFor({ timeout: 20_000 });
  const empty = await (await page.request.get("/api/demo/state")).text();
  let sent = false, held = false;
  await page.route("**/api/demo/send", async (r) => { const res = await r.fetch(); sent = true; await r.fulfill({ response: res }); });
  await page.route("**/api/demo/state", async (r) => {
    if (!sent || held) return r.continue();
    held = true; // the first one after the send: asked before the lead was stored, answered 2 s later
    await new Promise((d) => setTimeout(d, 2000));
    await r.fulfill({ contentType: "application/json", body: empty });
  });
  await page.evaluate(() => {
    const w = window as unknown as { emptied: boolean }; let had = false; w.emptied = false;
    const look = () => { const run = document.querySelector("#route-h")!.closest("section")!.dataset.run; if (run) had = true; else if (had) w.emptied = true; requestAnimationFrame(look); };
    look();
  });
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  const closing = page.getByText("All six stations", { exact: false });
  await closing.waitFor({ timeout: 45_000 });
  expect(held).toBe(true);
  expect(await page.evaluate(() => (window as unknown as { emptied: boolean }).emptied)).toBe(false);
  await expect(closing).toBeInViewport();
});

test("scrolling while the stations run gives the page back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await page.goto("/#demo");
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await page.locator('li[data-state="now"]', { hasText: "Match" }).waitFor({ timeout: 45_000 });
  await page.mouse.move(200, 300);
  await page.mouse.wheel(0, -250);
  await page.waitForTimeout(400);
  const y = await page.evaluate(() => scrollY);
  await page.locator('li[data-state="now"]', { hasText: "Follow-ups" }).waitFor({ timeout: 20_000 });
  expect(Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThan(5);
});

test("Try the demo glides there instead of jumping; reduced motion goes straight there", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 });
  for (const motion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto("/");
    await page.getByText("No leads yet.").waitFor({ timeout: 20_000 }); // the page is live
    await record(page);
    await page.getByRole("link", { name: "Try the demo" }).click();
    await expect.poll(() => page.locator("#demo").evaluate((e) => Math.round(e.getBoundingClientRect().top))).toBe(16);
    expect(new URL(page.url()).hash).toBe("#demo");
    const steps = new Set((await frames(page)).map((f) => Math.round(f.y))).size;
    if (motion === "reduce") expect(steps).toBeLessThanOrEqual(3);
    else expect(steps).toBeGreaterThan(12);
    expect(await page.evaluate(() => document.activeElement?.id)).toBe("demo-h");
  }
});

for (const [width, height] of [[1440, 700], [390, 780], [320, 640]] as const) {
  test(`opening a card's messages glides to them, closing glides back to the card (${width}x${height})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/#demo");
    await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
    const lead = card(page, "Demo user 1"), button = lead.locator("summary[data-messages]"), box = lead.locator("details", { has: page.locator("summary[data-messages]") });
    expect(await glowing(lead)).toBe(true); // the page's own move to the card is over
    await page.waitForTimeout(2500);
    await button.evaluate((e) => scrollBy({ top: e.getBoundingClientRect().bottom - innerHeight + 10, behavior: "instant" })); // the button at the window's lower edge
    const press = async () => { const r = (await button.boundingBox())!; await page.mouse.click(r.x + 60, r.y + r.height / 2); }; // no scrolling by the test
    const settled = async () => { let last = NaN; await expect.poll(async () => { const y = await page.evaluate(() => scrollY); const same = y === last; last = y; return same; }, { intervals: [250] }).toBe(true); };
    /** All of it shows, or, when it's taller than the window, it starts at the top. */
    const inFull = (l: Locator) => l.evaluate((e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && (r.bottom <= innerHeight || (r.height > innerHeight - 40 && r.top < 20)); });
    await record(page);
    await press();
    await expect(box).toHaveAttribute("open", "");
    await settled();
    expect(await inFull(box)).toBe(true);
    await press();
    await expect(box).not.toHaveAttribute("open", "");
    await settled();
    expect(await inFull(lead)).toBe(true);
    const log = await frames(page);
    expect(new Set(log.map((f) => Math.round(f.scroll))).size).toBeGreaterThan(12);
    expect(topSpeed(log)).toBeLessThan(2500);
  });
}

test("scrolling during the glide to the card stops it", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#demo");
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await page.getByText("All six stations", { exact: false }).waitFor({ timeout: 45_000 });
  await page.waitForTimeout(700); // the page has settled on the closing line; the glide to the card starts at one second
  const start = await page.evaluate(() => scrollY);
  await page.waitForFunction((y) => scrollY > y + 60, start, { timeout: 45_000, polling: "raf" });
  await page.mouse.wheel(0, -200);
  await page.waitForTimeout(1500);
  const top = await card(page, "Demo user 1").evaluate((e) => e.getBoundingClientRect().top);
  expect(top).toBeGreaterThan(400); // it never got to the card: the visitor has the page
});

test("the page doesn't pull away someone who went to read the FAQ; spam goes to its own line", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#demo");
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  const lead = card(page, "Demo user 1");
  await lead.waitFor({ timeout: 30_000 });
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  const y = await page.evaluate(() => scrollY);
  expect(await glowing(lead)).toBe(true);
  expect(Math.abs((await page.evaluate(() => scrollY)) - y)).toBeLessThan(400); // the card may grow above them; the page isn't sent to it
  await page.getByRole("button", { name: /Followers offer/ }).click();
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  const spam = page.locator("[data-filtered]");
  await spam.waitFor({ timeout: 30_000 });
  expect(await glowing(spam)).toBe(true);
  await expect(spam).toBeInViewport();
});

test("Reply as the lead shows only once something was sent to them", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  const lead = card(page, "Demo user 1");
  const reply = page.getByRole("button", { name: /^Reply as/ });
  await expect(lead.locator('[data-day="0"]')).toHaveAttribute("data-followup", "waiting", { timeout: 30_000 });
  await expect(reply).toHaveCount(0); // day 0 waits for approval: nothing to answer yet
  await lead.getByRole("button", { name: /^Reject .* day 0/ }).click();
  const current = page.getByRole("list", { name: "Demo steps" }).locator("li[aria-current=step]");
  await expect(current).toContainText("Skip ahead 2 days");
  await lead.getByRole("button", { name: "Skip ahead 2 days" }).click();
  await expect(lead.getByText("Approve the day 2 message above to send it.")).toBeVisible({ timeout: 20_000 }); // rejected, so still nothing sent
  await expect(reply).toHaveCount(0);
  await lead.getByRole("button", { name: /^Approve .* day 2/ }).click();
  await expect(lead.getByRole("button", { name: "Reply as Demo user 1" })).toBeVisible({ timeout: 20_000 });
});

test("Start over empties the composer's boxes", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await expect(page.locator("article")).toHaveCount(1, { timeout: 20_000 });
  await page.getByRole("button", { name: "Edit this message" }).click(); // copies the sample into the boxes
  await expect(page.getByRole("textbox", { name: "Message" })).not.toHaveValue("");
  await page.getByRole("button", { name: "Start over" }).click();
  await expect(page.getByText("No leads yet.")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: /Write your own/ }).click();
  await expect(page.getByRole("textbox", { name: "Message" })).toHaveValue("");
  await expect(page.getByRole("textbox", { name: "Name" })).toHaveValue("");
});

test("free text: locked until it can reach the live model, then a missing field is named and what was typed stays", async ({ page }) => {
  // A message of your own always goes to the live model, so it costs a real call: this test never sends one.
  await page.goto("/");
  await page.getByRole("button", { name: /Write your own/ }).click();
  const message = page.getByRole("textbox", { name: "Message" });
  const state = await page.evaluate(() => fetch("/api/demo/state").then((r) => r.json()));
  if (state.freeTextCode && state.freeTextCode !== "turnstile") {
    // stand-in only, no model key, or no budget left: greyed out, with the reason, and nothing to send
    await expect(message).toBeDisabled();
    await expect(page.getByRole("status").filter({ hasText: state.freeTextWhy })).toBeVisible();
    await expect(page.getByRole("button", { name: "Send demo WhatsApp message" })).toBeDisabled();
    return;
  }
  await expect(message).toBeEnabled({ timeout: 20_000 }); // the bot check passes (test keys locally), then it opens
  await message.fill("Hi, do you build booking sites for physio clinics?");
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "needs the sender's phone number" })).toBeVisible();
  await expect(message).toHaveValue("Hi, do you build booking sites for physio clinics?");
});

// 664 px is about what mobile Safari shows of a 390 x 844 phone once its toolbars are in. The first screen names the
// product, shows the measured numbers and offers "Try the demo", which jumps to the composer.
test("the first screen offers the demo, and the demo starts one press from there", async ({ page }) => {
  for (const [width, height] of [[1440, 900], [390, 664]] as const) {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    const cta = page.getByRole("link", { name: "Try the demo" });
    const box = await cta.boundingBox();
    expect(box && box.y + box.height, `${width}x${height}`).toBeLessThanOrEqual(height);
    await cta.click();
    await expect(page.getByRole("button", { name: "Send demo WhatsApp message" })).toBeInViewport();
  }
});

test("the video plays and is as long as the page says, and /n8n offers no download", async ({ page }) => {
  await page.goto("/video");
  const video = page.getByLabel("Lead Router in 78 seconds");
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => Math.round(v.duration))).toBe(78);
  await video.evaluate((v: HTMLVideoElement) => { v.muted = true; return v.play(); });
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(0.5);
  await page.goto("/n8n");
  await expect(page.getByText(/Download the workflow/)).toHaveCount(0);
  expect((await page.request.get("/api/n8n/workflow")).status()).toBe(404);
});

const PAGES = ["/", "/scale", "/n8n", "/admin", "/video"];
for (const scheme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390, 320]) {
    test(`axe and layout, ${scheme}, ${width} px`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      for (const path of PAGES) {
        await page.goto(path);
        // not "networkidle": the Cloudflare bot check widget keeps a connection busy for as long as it is shown
        await page.waitForLoadState("load");
        await page.waitForTimeout(800);
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(sideways, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
        const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        expect(r.violations.map((v) => `${path}: ${v.id} (${v.nodes.length})`)).toEqual([]);
      }
    });
  }
}

test("Not spam: a filtered message becomes a lead, with messages that wait for approval", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "WhatsApp" }).click();
  await page.getByRole("button", { name: /Followers offer/ }).click();
  await page.getByRole("button", { name: "Send demo WhatsApp message" }).click();
  await expect(page.getByRole("heading", { name: "Filtered as spam (1)" })).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("article h3", { hasText: "Demo sender" })).toHaveCount(0);

  await page.getByRole("button", { name: /^Not spam/ }).click();
  const lead = page.locator("article").filter({ has: page.getByRole("heading", { name: "Demo sender" }) });
  await expect(lead).toBeVisible({ timeout: 20_000 });
  await expect(lead.getByText(/a person marked it as not spam/)).toBeVisible();
  await expect(lead.locator('[data-followup="waiting"]')).toHaveCount(1, { timeout: 20_000 });
  await expect(page.getByText(/All six stations/)).toBeVisible({ timeout: 20_000 }); // the route ran again, to the end
  await expect(page.getByRole("heading", { name: /Filtered as spam/ })).toHaveCount(0);
});

test("every page and API answer carries the security headers, and doesn't name the framework", async ({ request }) => {
  for (const path of ["/", "/admin", "/api/health"]) {
    const h = (await request.get(path)).headers();
    expect(h["x-frame-options"], path).toBe("DENY");
    expect(h["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(h["x-content-type-options"], path).toBe("nosniff");
    expect(h["x-powered-by"], path).toBeUndefined();
  }
});
