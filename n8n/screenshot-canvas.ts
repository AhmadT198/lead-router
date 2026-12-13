// Takes the canvas screenshot of the n8n edition's workflow for the /n8n page and the docs, light and dark.
//   pnpm n8n:screenshot     (n8n running; login from N8N_OWNER_EMAIL / N8N_OWNER_PASSWORD in .env, never printed)
// Writes apps/web/public/img/n8n-canvas-{light,dark}.png.
import { chromium } from "@playwright/test";

const N8N = process.env.N8N_URL ?? "http://localhost:5678";
const OUT = new URL("../apps/web/public/img/", import.meta.url).pathname;

const login = await fetch(`${N8N}/rest/login`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ emailOrLdapLoginId: process.env.N8N_OWNER_EMAIL, password: process.env.N8N_OWNER_PASSWORD }),
});
if (!login.ok) throw new Error(`n8n login failed: ${login.status}`);
const auth = (login.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]!.split("="));
const cookie = auth.map(([k, ...v]) => `${k}=${v.join("=")}`).join("; ");
const list = (await (await fetch(`${N8N}/rest/workflows`, { headers: { cookie } })).json()) as { data: { id: string; name: string }[] };
const wf = list.data.find((w) => w.name === "Lead Router (n8n edition)");
if (!wf) throw new Error("workflow 'Lead Router (n8n edition)' not found; run pnpm n8n:setup");

const browser = await chromium.launch();
for (const scheme of ["light", "dark"] as const) {
  const ctx = await browser.newContext({ viewport: { width: 3000, height: 900 }, deviceScaleFactor: 2, colorScheme: scheme });
  await ctx.addCookies(auth.map(([name, ...v]) => ({ name: name!, value: v.join("="), url: N8N })));
  const page = await ctx.newPage();
  await page.goto(`${N8N}/workflow/${wf.id}`);
  await page.locator(".vue-flow__node").first().waitFor({ timeout: 30_000 });
  await page.waitForTimeout(1500);
  await page.keyboard.press("1"); // n8n: zoom to fit
  await page.waitForTimeout(800);
  // Crop to the nodes (with their labels), leaving out n8n's own toolbars.
  const boxes = (await Promise.all((await page.locator(".vue-flow__node").all()).map((n) => n.boundingBox()))).filter((b) => !!b);
  const pad = 24;
  const x = Math.max(0, Math.min(...boxes.map((b) => b.x)) - pad), y = Math.max(0, Math.min(...boxes.map((b) => b.y)) - pad);
  const right = Math.max(...boxes.map((b) => b.x + b.width)) + pad, bottom = Math.max(...boxes.map((b) => b.y + b.height)) + pad + 28; // labels sit under nodes
  await page.screenshot({ path: `${OUT}n8n-canvas-${scheme}.png`, clip: { x, y, width: right - x, height: bottom - y } });
  await ctx.close();
}
await browser.close();
console.log(`wrote ${OUT}n8n-canvas-light.png and -dark.png`);
