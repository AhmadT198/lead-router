// Every move the page makes by itself. While a sent lead runs, the page follows the running station (followStations).
// When the route finishes a new inquiry, take the visitor to what it left on the board: glide down to that card, then
// let it glow twice in the ball's amber, so it's clear the card belongs to the run they just watched.
import { useEffect, useRef } from "react";

const READ_MS = 1000; // time to read the last station and the total first
const GLIDE_MS = 1000;
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const TAKEN = ["wheel", "touchstart", "pointerdown", "keydown"]; // any of these: the visitor has the page
let stopFollowing = () => {}; // one mover at a time: a glide ends the following

const typing = () => !!document.activeElement?.matches("input, textarea, select");
const inView = (el: Element | null) => { const r = el?.getBoundingClientRect(); return !!r && r.bottom > 0 && r.top < innerHeight; };

/** Our own glide: the browser's covers a long way in half a second, which reads as a jump. Any touch of the page ends it. */
function glide(by: number): Promise<void> {
  stopFollowing();
  const from = scrollY;
  if (Math.abs(by) < 2) return Promise.resolve();
  if (calm()) { scrollTo({ top: from + by, behavior: "instant" }); return Promise.resolve(); }
  const ms = Math.min(GLIDE_MS, 350 + Math.abs(by)); // a short way takes less
  return new Promise((done) => {
    const taken = new AbortController();
    for (const e of TAKEN) addEventListener(e, () => taken.abort(), { signal: taken.signal, passive: true });
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, now - t0) / ms);
      if (!taken.signal.aborted) scrollTo({ top: from + by * (k < 0.5 ? 4 * k ** 3 : 1 - (2 - 2 * k) ** 3 / 2), behavior: "instant" });
      if (k < 1 && !taken.signal.aborted) requestAnimationFrame(step);
      else { taken.abort(); done(); }
    };
    requestAnimationFrame(step);
  });
}

const route = () => document.getElementById("route-h")?.closest("section") ?? null;
/** The inquiry the route is showing now. Read it before sending, so followStations can tell the new one from it. */
export const runOnRoute = () => route()?.dataset.run ?? null;

/**
 * After a send: keep the station being worked on in view, down to the closing line. One loop chases the latest station,
 * and its speed carries over when the station changes, so the page never stops and restarts between them. The drawing
 * stays in view too while both fit. `before`: the run on the route before the send.
 */
export function followStations(before: string | null) {
  stopFollowing();
  if (!inView(document.getElementById("demo"))) return; // gone to read something else while it was being sent
  const still = calm(), taken = new AbortController(), t0 = performance.now();
  for (const e of TAKEN) addEventListener(e, () => taken.abort(), { signal: taken.signal, passive: true });
  stopFollowing = () => taken.abort();
  let y = scrollY, speed = 0, last = t0, run: string | null = null;
  const step = (now: number) => {
    const box = route();
    if (taken.signal.aborted || !box || now - t0 > 90_000) return taken.abort();
    const shown = box.dataset.run ?? null;
    if (run === null && shown !== before) run = shown;
    if (run !== null && shown !== run) return taken.abort(); // started over, or another inquiry took the route
    const complete = run !== null && box.dataset.complete === "true";
    const at = complete ? box.querySelector("[data-closing]") : ((run !== null && box.querySelector('li[data-state="now"]')) || box.querySelector("li"));
    if (!at) return taken.abort();
    const r = at.getBoundingClientRect(), top = box.getBoundingClientRect().top;
    // Low enough to show what comes next under it, but the drawing stays unless the station and the next one need the room.
    const down = Math.min(r.bottom - innerHeight * 0.72, Math.max(top - 16, r.bottom - innerHeight + (complete ? 32 : 96)));
    // Never past the end of the green section: its height grows as results come in, so the page under it would show for a
    // moment and be covered again. The station is always well inside it.
    const end = document.getElementById("demo")!.getBoundingClientRect().bottom - innerHeight - 8;
    const by = r.top < 16 ? r.top - 72 : Math.max(0, Math.min(down, end));
    if (Math.abs(scrollY - y) > 2) y = scrollY; // the layout moved the page
    if (still) { if (r.top < 0 || r.bottom > innerHeight) scrollTo({ top: scrollY + by, behavior: "instant" }); y = scrollY; }
    else {
      const dt = Math.min(0.05, Math.max(0, now - last) / 1000), W = 4; // a critically damped spring: no overshoot
      const goal = Math.min(scrollY + by, document.documentElement.scrollHeight - innerHeight);
      const d = y - goal, k = (speed + W * d) * dt, e = Math.exp(-W * dt);
      speed = (speed - W * k) * e;
      y = goal + (d + k) * e;
      if (d < 0 && y > goal) { y = goal; speed = 0; } // the goal can come closer mid-move
      scrollTo({ top: y, behavior: "instant" });
      if (complete && Math.abs(y - goal) < 1 && Math.abs(speed) < 5) return taken.abort();
    }
    if (still && complete) return taken.abort();
    last = now;
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Links to the demo on this page glide there instead of jumping. Everything else a link does stays: the address, the way back, the focus. */
export function useGlidingLinks() {
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!(e.target as Element).closest?.('a[href="#demo"]')) return;
      const demo = document.getElementById("demo"), title = document.getElementById("demo-h");
      if (!demo || !title) return;
      e.preventDefault();
      if (location.hash !== "#demo") history.pushState(null, "", "#demo");
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      void glide(demo.getBoundingClientRect().top - 16);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, []);
}

/** So the whole element shows, with what's above it when there's room (its top, when it's taller than the window). */
export function glideTo(el: HTMLElement): Promise<void> {
  const r = el.getBoundingClientRect();
  if (r.top >= 0 && r.bottom <= innerHeight) return Promise.resolve();
  return glide(r.top - Math.max(16, Math.min(180, (innerHeight - r.height) / 2)));
}

/** Only as far as needed for the whole element to show; from its top when it's taller than the window. */
function reveal(el: Element): Promise<void> {
  const r = el.getBoundingClientRect();
  if (r.height > innerHeight - 40) return glide(r.top - 16);
  return glide(r.top < 16 ? r.top - 16 : Math.max(0, r.bottom - innerHeight + 24));
}

/** The messages on a card opened: bring them into view. Closed: back to the whole card. */
export function onMessagesToggle(e: { currentTarget: HTMLDetailsElement }) {
  const box = e.currentTarget, card = box.closest("article");
  void reveal(box.open || !card ? box : card);
}

/** A message's six steps opened: bring them into view. */
export function onStepsToggle(e: { currentTarget: HTMLDetailsElement }) {
  if (e.currentTarget.open) void reveal(e.currentTarget);
}

/** After a press on the card: what comes next, once it's drawn. The page moves only if that is off screen, and only as far as needed. */
export function showNext(find: () => HTMLElement | null, light = false) {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const el = find();
    if (!el) return;
    // The pressed button is often gone by now: keep a keyboard user at the place it was replaced by.
    if (!document.activeElement || document.activeElement === document.body) { el.tabIndex = -1; el.focus({ preventScroll: true }); }
    const r = el.getBoundingClientRect();
    const by = r.top < 16 || r.height > innerHeight - 32 ? r.top - 72 : Math.max(0, r.bottom - innerHeight + 24);
    void glide(by).then(() => { if (light) glow(el); });
  }));
}

/** Two soft pulses; one steady highlight that fades when the visitor asked for less motion. An Animation, not a class, so a re-render can't cut it. */
export function glow(el: HTMLElement) {
  const amber = (pct: number) => `color-mix(in srgb, var(--amber) ${pct}%, transparent)`;
  const off = { boxShadow: `0 0 0 0 ${amber(0)}, 0 0 0 0 ${amber(0)}` };
  const on = { boxShadow: `0 0 0 5px ${amber(75)}, 0 0 32px 10px ${amber(40)}` };
  el.animate(calm() ? [on, { ...on, offset: 0.7 }, off] : [off, { ...on, offset: 0.35 }, off],
    { id: "glow", duration: calm() ? 2000 : 1100, iterations: calm() ? 1 : 2, easing: "ease-in-out" });
}

/** `run`: the inquiry on the route (a released one counts as a new run). `target`: finds its card, or its line under spam. */
export function useFollowCard({ run, complete, known, target }: { run: string | null; complete: boolean; known: (run: string) => boolean; target: () => HTMLElement | null }) {
  const shown = useRef(new Set<string>());
  const latest = useRef({ known, target });
  latest.current = { known, target };
  useEffect(() => {
    if (!run || !complete || shown.current.has(run) || latest.current.known(run)) return;
    let acted = false; // a press while the result is being read: they are on to something else ("Send another lead")
    const listening = new AbortController();
    for (const e of ["pointerdown", "keydown"]) addEventListener(e, () => { acted = true; }, { signal: listening.signal, passive: true });
    const t = setTimeout(() => {
      listening.abort();
      shown.current.add(run);
      const el = latest.current.target();
      if (!el) return;
      // Only from the route: someone who is writing, or has gone to read another part of the page, isn't pulled away.
      const watching = !acted && !typing() && inView(route());
      void (watching ? glideTo(el) : Promise.resolve()).then(() => glow(el));
    }, READ_MS);
    return () => { clearTimeout(t); listening.abort(); }; // started over, or another inquiry took the route
  }, [run, complete]);
}
