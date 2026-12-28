// Records the walkthrough as one continuous take, paced by the narration (voice clips + durations.json first).
//
//   node video/capture.mjs                  # against http://localhost:3000
//
// Record against a local production build with OUTBOUND=record (what the live site runs): the live site's bot
// check stops automated browsers, and a dev server shows Next's dev badge.
// Writes video/work/raw.webm and video/work/timeline.json: scene starts, plus the events the edit needs (when each
// route station lit and where it sits, clicks, page changes, and the frames the opening montage borrows).
// Punch-ins and the fades between pages happen in the browser, so they stay sharp; the edit (build.py) only holds
// frames on the route and places voice, captions and sounds.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(here, "../apps/web/package.json"));
const { chromium } = require("@playwright/test");

const BASE = process.env.BASE ?? "http://localhost:3000";
const W = 1600, H = 900;
const work = join(here, "work");
mkdirSync(join(work, "video"), { recursive: true });
const durations = JSON.parse(readFileSync(join(work, "durations.json"), "utf8"));
const script = Object.fromEntries(JSON.parse(readFileSync(join(here, "script.json"), "utf8")).scenes.map((s) => [s.id, s]));
const asset = (f, query = "") => pathToFileURL(resolve(here, "assets", f)).href + query;
const EASE_IN = "cubic-bezier(.22,1,.36,1)", EASE_INOUT = "cubic-bezier(.65,0,.35,1)";

// In every page: a visible cursor + click ripple (headless recordings have no pointer), and a fade in from ink.
const PAGE_INIT = () => {
  // The ink cover: an adopted style sheet (it exists before <html> does, and hydration never touches it) draws
  // html::before over everything. It lifts once images are in and one-off entrance animations are done, so the first
  // frame after the cut is the finished page (looping animations are left alone; 1.5 s at most).
  const COVER = (o, ms, ease) => `html::before{content:"";position:fixed;inset:0;z-index:2147483647;background:#0f3b35;pointer-events:none;opacity:${o};transition:opacity ${ms}ms ${ease}}`;
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(COVER(1, 0, "linear"));
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  window.__cover = (o, ms, ease) => sheet.replaceSync(COVER(o, ms, ease));
  const lift = async () => {
    const once = document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished.catch(() => {}));
    await Promise.race([Promise.all(once), new Promise((r) => setTimeout(r, 1500))]);
    requestAnimationFrame(() => requestAnimationFrame(() => { window.__cover(0, 200, "cubic-bezier(.22,1,.36,1)"); window.__lifted = true; }));
  };
  if (document.readyState === "complete") lift(); else addEventListener("load", lift);
  const install = () => {
    if (location.protocol === "file:" || document.getElementById("__cur")) return; // no pointer on the full-screen cards
    const c = document.createElement("div");
    c.id = "__cur";
    c.style.cssText = "position:fixed;z-index:2147483646;left:0;top:0;width:22px;height:22px;pointer-events:none;"
      + "background:url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='22' height='22'><path d='M3 2l15 9-7 1.5L8 20z' fill='%230f3b35' stroke='white' stroke-width='1.5'/></svg>\") no-repeat;";
    document.documentElement.appendChild(c);
    const xy = JSON.parse(sessionStorage.getItem("__xy") || "[800,450]");
    c.style.transform = `translate(${xy[0]}px,${xy[1]}px)`;
    addEventListener("mousemove", (e) => { c.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; sessionStorage.setItem("__xy", JSON.stringify([e.clientX, e.clientY])); }, true);
    addEventListener("mousedown", (e) => {
      const r = document.createElement("div");
      r.style.cssText = `position:fixed;z-index:2147483645;left:${e.clientX - 18}px;top:${e.clientY - 18}px;width:36px;height:36px;border-radius:50%;`
        + "background:rgba(242,181,68,.35);pointer-events:none;transition:transform .45s ease,opacity .45s ease;";
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = "scale(2.2)"; r.style.opacity = "0"; });
      setTimeout(() => r.remove(), 500);
    }, true);
  };
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", install); else install();
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: W, height: H }, colorScheme: "light", recordVideo: { dir: join(work, "video"), size: { width: W, height: H } } });
  await ctx.addInitScript(PAGE_INIT);
  const page = await ctx.newPage();
  const tVideo = Date.now(); // the recording starts about here
  const timeline = [], events = [];
  let t0 = Date.now();
  const now = () => (Date.now() - t0) / 1000;
  const log = (kind, extra = {}) => events.push({ t: now(), kind, ...extra });
  const box = async (locator) => { const b = await locator.boundingBox(); return b && { x: b.x / W, y: b.y / H, w: b.width / W, h: b.height / H }; };

  async function moveTo(locator, { click = true } = {}) {
    await locator.scrollIntoViewIfNeeded();
    const b = await locator.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 22 });
    await sleep(200);
    if (click) { log("click"); await page.mouse.down(); await page.mouse.up(); await sleep(600); }
  }
  async function smoothScroll(locatorOrY, ms = 1000, offset = 90) {
    const y = typeof locatorOrY === "number" ? locatorOrY
      : await locatorOrY.evaluate((el, o) => el.getBoundingClientRect().top + scrollY - o, offset);
    await page.evaluate(async ([to, ms]) => {
      dispatchEvent(new WheelEvent("wheel")); // takes the page back if it is following the stations
      const from = scrollY, t = performance.now();
      await new Promise((done) => { const f = (n) => { const k = Math.min(1, (n - t) / ms); const e = k < .5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
        scrollTo(0, from + (to - from) * e); k < 1 ? requestAnimationFrame(f) : done(); }; requestAnimationFrame(f); });
    }, [y, ms]);
  }
  /** Waits until the page has stopped scrolling by itself. */
  async function settled(still = 600, max = 6000) {
    const end = Date.now() + max;
    for (let y = -1, since = Date.now(); Date.now() < end; await sleep(50)) {
      const n = await page.evaluate(() => scrollY);
      if (Math.abs(n - y) > 0.5) { y = n; since = Date.now(); } else if (Date.now() - since >= still) return;
    }
  }
  /** A page change: fade to ink, load, and the init script fades the new page in. */
  let cutAway = 0; // seconds of this scene the edit removes (the ink between "whoosh" + 0.15 and "loaded")
  async function go(url) {
    const w = now();
    log("whoosh");
    await page.evaluate(() => window.__cover?.(1, 150, "ease-in")).catch(() => {});
    await sleep(150);
    await page.goto(url, { waitUntil: "load" });
    await page.waitForFunction(() => window.__lifted === true, null, { timeout: 5000 });
    log("loaded"); // the cover is lifting now; the edit cuts the ink between "whoosh" and here
    cutAway += Math.max(0, now() - w - 0.15);
  }
  /** Punch-in: one eased zoom that brings the element to the centre, a hold, and back out. */
  async function punch(locator, { scale = 1.45, hold = 2200 } = {}) {
    const b = await locator.boundingBox();
    scale = Math.max(1.1, Math.min(scale, (0.92 * W) / b.width, (0.8 * H) / b.height)); // the whole target stays in frame
    const px = b.x + b.width / 2, py = b.y + b.height / 2;
    // Scaling about O moves P to O + s(P - O); pick O so P lands in the centre, kept inside the viewport.
    const ox = Math.min(W, Math.max(0, (scale * px - W / 2) / (scale - 1)));
    const oy = Math.min(H, Math.max(0, (scale * py - H / 2) / (scale - 1)));
    log("punch", { scale });
    await page.evaluate(([ox, oy, s, ease]) => {
      document.documentElement.style.overflow = "hidden";
      const el = document.body;
      el.style.transformOrigin = `${ox + scrollX}px ${oy + scrollY}px`;
      el.style.transition = `transform 750ms ${ease}`;
      el.style.transform = `scale(${s})`;
    }, [ox, oy, scale, EASE_IN]);
    await sleep(750 + hold);
    await page.evaluate((ease) => { document.body.style.transition = `transform 550ms ${ease}`; document.body.style.transform = ""; }, EASE_INOUT);
    await sleep(600);
    await page.evaluate(() => { document.body.style.transition = ""; document.body.style.transformOrigin = ""; document.documentElement.style.overflow = ""; });
  }
  /** A scene lasts at least its narration plus `pad`; `pace: false` lets the action set the length (the route). */
  async function scene(id, fn, pad = 0.9, pace = true, tail = null) {
    const start = now();
    cutAway = 0;
    timeline.push({ id, start });
    process.stdout.write(`▶ ${id} @ ${start.toFixed(1)}s\n`);
    await fn();
    const elapsed = now() - start;
    const want = (durations[id] ?? 0) + pad + cutAway;
    if (pace && elapsed < want) await sleep((want - elapsed) * 1000);
    if (tail) await tail();
  }
  const still = (id, img, q = "") => scene(id, async () => { await go(asset("still.html", `?img=${img}&label=${encodeURIComponent(script[id].label ?? "")}${q}`)); }, 1.1);

  // A fresh board for this take, with the page settled before the first scene.
  await page.goto(`${BASE}/`);
  await page.evaluate(() => fetch("/api/demo/reset", { method: "POST" }));
  await page.reload();
  await page.getByRole("heading", { level: 1 }).waitFor();
  await sleep(1500);
  t0 = Date.now();

  const steps = page.getByRole("list", { name: "Demo steps" });
  const lead = page.locator("article", { has: page.getByRole("heading", { name: "Demo user 1", level: 3 }) });
  const route = page.getByRole("list", { name: "Pipeline route for your latest inquiry" });
  const followups = lead.getByRole("region", { name: "Follow-up messages" });

  // a slow drift down through the hero while the intro plays (a still page for 12 s reads as a frozen video)
  await scene("title", async () => { await page.mouse.move(1180, 640, { steps: 10 }); await sleep(900); await smoothScroll(420, Math.max(4000, (durations.title - 0.6) * 1000)); });

  // Watches the route from the moment the message is sent: when each station turns done.
  const lit = [], boxes = []; // boxes: where each station sits when it lights (the page follows the run)
  let watching;
  const watchRoute = async () => {
    const until = Date.now() + 45_000;
    while (lit.length < 6 && Date.now() < until) {
      const n = await route.locator('li[data-state="done"]').count().catch(() => 0);
      while (lit.length < n) { boxes.push(await box(route.locator("li").nth(lit.length))); lit.push(now()); }
      await sleep(30);
    }
  };

  await scene("send", async () => {
    await smoothScroll(page.getByRole("heading", { name: "Try the demo", level: 2 }), 1200, 30);
    log("hook", { name: "tabs", box: await box(page.getByRole("tablist").first()) });
    await sleep(600);
    await moveTo(page.getByRole("button", { name: /Dental clinic wants a chatbot/ }));
    await page.mouse.move(W * 0.55, H * 0.2, { steps: 14 }); // off the message, so "$2k" stays readable
    await sleep(300);
    // the route sits beside the form: bring all of it into view first, so every station lights on screen
    await smoothScroll(page.getByRole("heading", { name: "The route" }), 900, 60);
    await sleep(300);
    await moveTo(page.getByRole("button", { name: "Send demo WhatsApp message" }), { click: false });
    // click on the line's last words ("I send it"), so the first station lights after the sentence ends
    const wait = timeline.at(-1).start + durations.send - 0.9 - now();
    if (wait > 0) await sleep(wait * 1000);
    log("click"); await page.mouse.down(); await page.mouse.up();
    watching = watchRoute();
  }, 0, false);

  await scene("route", async () => {
    log("route_ready");
    await watching;
    if (lit.length < 6) throw new Error(`the route lit only ${lit.length} of 6 stations`);
    lit.forEach((t, i) => events.push({ t, kind: "station", i, box: boxes[i] }));
    await sleep(500);
    await lead.getByText(/Hot lead/).first().waitFor({ timeout: 30_000 });
    await settled(); // the page glides to the card by itself
    await sleep(300); // the next scene opens on the settled card, not mid-scroll
  }, 0, false);

  await scene("card", async () => {
    const start = now();
    log("hook", { name: "hot", box: await box(lead.getByText(/Hot lead/).first()) });
    await sleep(600);
    await smoothScroll(lead, 700, 80); // the whole card, its coloured bar included
    const approve = lead.getByRole("button", { name: "Approve Demo user 1's day 0 message" });
    await moveTo(approve, { click: false });
    // click on the line's end ("I approve the first one")
    const wait = start + durations.card - 1.4 - now();
    if (wait > 0) await sleep(wait * 1000);
    log("click"); await page.mouse.down(); await page.mouse.up();
    await page.getByText(/Demo user 1's day 0 message is approved and (sent|recorded)/).waitFor();
  });

  await scene("reply", async () => {
    await moveTo(lead.getByRole("button", { name: "Skip ahead 2 days" }));
    await page.getByText(/Two days later:/).waitFor();
    await sleep(700);
    await moveTo(lead.getByRole("button", { name: /^Approve .* day 2/ }));
    await moveTo(lead.getByRole("button", { name: "Reply as Demo user 1" }));
    // the reply shows above the card until it joins it; scrolling before that would push the lead's name off screen
    await lead.locator('[data-last-update="reply"]').waitFor({ timeout: 30_000 });
    await smoothScroll(lead, 700, 60);
    await moveTo(followups.locator("[data-decided] > summary")); // decided messages sit in a closed dropdown
    await page.mouse.move(W - 120, H - 140, { steps: 12 });
    await followups.locator('[data-day="5"]').getByText("Cancelled: lead replied").waitFor({ timeout: 30_000 });
    await smoothScroll(lead, 500, 60); // the page above may have grown while the reply ran: bar and name back in view
    await sleep(1200);
    await punch(followups.locator('[data-day="5"]'), { scale: 1.5, hold: 2600 });
  }, 0.9, true, async () => {
    // the reply runs the route too: let it finish off screen, so the next scene never opens on a half-lit route
    await page.waitForFunction(() => {
      const li = document.querySelectorAll('[aria-label="Pipeline route for your latest inquiry"] li');
      return li.length === 6 && [...li].every((e) => e.dataset.state === "done" || e.dataset.state === "skipped");
    }, null, { timeout: 30_000 });
    await smoothScroll(page.getByRole("heading", { name: "Pick a sample lead" }), 1800, 120); // slow: a fast long scroll tears in the recording
  });

  await scene("merge", async () => {
    await moveTo(page.getByRole("tab", { name: "Web form" }));
    await moveTo(page.getByRole("button", { name: /Demo user 1 again, by form/ }));
    await moveTo(page.getByRole("button", { name: "Submit the demo form" }));
    // the card says it in this note about the form message
    const joined = lead.getByText(/web form message .* joined this card/);
    await joined.waitFor({ state: "attached", timeout: 30_000 }); // the route lights Match while the line says so
    await smoothScroll(lead, 1000, 60); // then the card, once the route above has stopped growing
    log("hook", { name: "merged", box: await box(joined) });
    await page.mouse.move(W - 120, H - 140, { steps: 15 });
    await sleep(500);
    await punch(joined, { scale: 1.35, hold: 2400 });
  }, 1.4); // a chapter of its own: at least 10 s

  await scene("real", async () => {
    await go(`${BASE}/scale#crm`);
    await page.locator("#crm").waitFor();
    await sleep(400);
    await smoothScroll(page.locator("#crm"), 700, 90);
  });

  await still("hs_contact", "hubspot-contact-two-deals.png");
  await still("hs_deal", "hubspot-deal-fields.png", "&fx=80&fy=60");
  await still("hs_board", "hubspot-deals-board.png");
  await still("slack", "slack-alert.png", "&w=1440");
  await still("sheet", "sheets-rows.png", "&parts=0-112,228-560,1340-1568&scale=2"); // channel, merged, mergedBy, name … score, tier

  await scene("scale", async () => {
    await go(`${BASE}/scale`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await sleep(1300);
    await punch(page.locator("#real").locator("xpath=following::ol[1]"), { scale: 1.3, hold: 6500 }); // the real run's counts
    await smoothScroll(page.locator("#times"), 1200, 40);
    await sleep(500);
    await punch(page.locator("#times").locator("xpath=following::figure[1]"), { scale: 1.3, hold: 4500 });
    await smoothScroll(page.locator("#kill"), 1300, 40);
    await sleep(900);
    await punch(page.locator("#kill").locator("xpath=following::figure[1]"), { scale: 1.3, hold: 3200 });
  });

  await scene("n8n", async () => {
    await go(`${BASE}/n8n`);
    await sleep(1600);
    await smoothScroll(page.locator("table").first(), Math.max(2600, (durations.n8n - 2.2) * 1000), 140); // drift through the whole line
  });

  await scene("end", async () => { await go(asset("end.html")); }, 2.4);

  const video = page.video();
  await ctx.close();
  await browser.close();
  // Playwright's recording starts with the context: the timeline's zero is t0, so build.py skips the warm-up.
  renameSync(await video.path(), join(work, "raw.webm"));
  writeFileSync(join(work, "timeline.json"), JSON.stringify({ warmup: (t0 - tVideo) / 1000, total: now(), size: [W, H], scenes: timeline, events }, null, 1));
  console.log(`✓ raw.webm, ${now().toFixed(1)}s of scenes, stations at ${lit.map((t) => t.toFixed(2)).join(", ")}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
