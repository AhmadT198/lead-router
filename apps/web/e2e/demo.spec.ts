// The demo in a real browser: the whole script from the brief, then accessibility and layout on every page.
//   Send -> steps arrive -> deliver again (ignored) -> skip ahead -> reply -> later follow-ups stop -> same person by form, merged
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const card = (page: Page, name: string) => page.locator("article", { has: page.getByRole("heading", { name, level: 3 }) });

test("the demo script", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("AI lead intake for a small web studio");
  await expect(page.getByText("No leads yet.")).toBeVisible();
  await expect(page.getByText(/local mock server/)).toBeVisible(); // says what is a stand-in

  await page.getByRole("button", { name: /Dental clinic wants a chatbot/ }).click();
  await page.getByRole("button", { name: "Send WhatsApp message" }).click();
  await expect(page.getByText("Received and queued.")).toBeVisible();

  const sara = card(page, "Sara Khan");
  await expect(sara.getByText("Hot lead · 86")).toBeVisible({ timeout: 20_000 });
  const rail = sara.getByRole("list", { name: "Pipeline steps" }).first();
  for (const step of ["Read", "Match", "HubSpot", "Slack", "Follow-ups", "Sheet"]) {
    await expect(rail.locator('li[data-state="done"]', { hasText: step })).toBeVisible({ timeout: 20_000 });
  }
  await expect(sara.getByText("Slack alert sent")).toBeVisible();
  await expect(sara.getByText(/In HubSpot/)).toBeVisible({ timeout: 20_000 });

  // a webhook delivered twice is one message
  await page.getByRole("button", { name: "Deliver it again" }).click();
  await expect(page.getByText("Ignored: this message id was already received.")).toBeVisible();
  await expect(sara.getByRole("list", { name: "Messages from this contact" }).locator("> li")).toHaveCount(1);

  // follow-ups: day 0 goes at once, day 2 after a skip; a reply stops day 5
  const followups = sara.getByRole("region", { name: "Follow-ups" });
  await expect(followups.getByText(/^Sent/)).toHaveCount(1, { timeout: 20_000 });
  await page.getByRole("button", { name: "Skip ahead 2 days" }).click();
  await expect(page.getByText(/Two days later: 1 follow-up sent/)).toBeVisible();
  await expect(followups.getByText(/^Sent/)).toHaveCount(2);

  await sara.getByRole("button", { name: "Reply as Sara" }).click();
  await expect(page.getByText("Sara Khan replied by WhatsApp.", { exact: false })).toBeVisible();
  await expect(followups.getByText("Will stop: lead replied")).toBeVisible({ timeout: 20_000 });
  await expect(sara.getByRole("list", { name: "Messages from this contact" }).locator("> li")).toHaveCount(2, { timeout: 20_000 });
  await expect(sara.locator('li[data-state="done"]', { hasText: "Sheet" })).toHaveCount(2, { timeout: 20_000 }); // the reply is fully processed
  await expect(sara.getByText("Hot lead · 86")).toBeVisible(); // "yes, let's talk" doesn't turn a hot lead cold
  await expect(sara.getByText("A website chatbot for a dental clinic.")).toBeVisible();
  await page.getByRole("button", { name: "Skip ahead 2 days" }).click();
  await page.getByRole("button", { name: "Skip ahead 2 days" }).click();
  await expect(followups.getByText("Stopped: lead replied")).toBeVisible();

  // the same person by the web form: merged into the same card, not a second contact
  await page.getByRole("tab", { name: "Web form" }).click();
  await page.getByRole("button", { name: /Same clinic, now by form/ }).click();
  await page.getByRole("button", { name: "Submit the form" }).click();
  await expect(sara.getByText(/Merged, not duplicated · same phone/)).toBeVisible({ timeout: 20_000 });
  await expect(page.locator("article h3", { hasText: "Khan" })).toHaveCount(1);

  // spam is filtered, not on the board
  await page.getByRole("tab", { name: "WhatsApp" }).click();
  await page.getByRole("button", { name: /Followers offer/ }).click();
  await page.getByRole("button", { name: "Send WhatsApp message" }).click();
  await expect(page.getByText(/Filtered as spam \(1\)/)).toBeVisible({ timeout: 20_000 });

  // the filled board, in both themes
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" }); // no colour transitions mid-check
    const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    expect(r.violations.map((v) => `${scheme}: ${v.id} ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
  }

  await page.getByRole("button", { name: "Clear board" }).click();
  await expect(page.getByText("No leads yet.")).toBeVisible();
});

test("free text: a missing field is named, and what was typed stays", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Message").fill("Hi, do you build booking sites for physio clinics?");
  await page.getByRole("button", { name: "Send WhatsApp message" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "needs the sender's phone number" })).toBeVisible();
  await expect(page.getByLabel("Message")).toHaveValue("Hi, do you build booking sites for physio clinics?");
  await page.getByLabel("WhatsApp number").fill("+1 555 0100 777");
  await page.getByRole("button", { name: "Send WhatsApp message" }).click();
  await expect(page.locator("article")).toHaveCount(1, { timeout: 20_000 });
  await page.getByRole("button", { name: "Clear board" }).click();
});

const PAGES = ["/", "/scale", "/n8n", "/admin", "/video"];
for (const scheme of ["light", "dark"] as const) {
  for (const width of [1440, 768, 390, 320]) {
    test(`axe and layout, ${scheme}, ${width} px`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.setViewportSize({ width, height: 900 });
      for (const path of PAGES) {
        await page.goto(path);
        await page.waitForLoadState("networkidle");
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(sideways, `${path} scrolls sideways`).toBeLessThanOrEqual(0);
        const r = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
        expect(r.violations.map((v) => `${path}: ${v.id} (${v.nodes.length})`)).toEqual([]);
      }
    });
  }
}
