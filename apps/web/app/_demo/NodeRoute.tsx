"use client";
// The route drawn as an isometric node graph (line style after github.com/lucasmarkes/hairline; no code from it).
// Tiles are stations, tracks join them, real branches are spurs: spam drops off after Read, Slack hangs off HubSpot
// (hot leads only), the follow-ups fan out to Day 0, 2 and 5. A ball hops one stage at a time to the stage the
// latest lead has reached and lands on that tile's centre. The drawing is decoration (aria-hidden): the station
// list under it carries the same facts as text. Icons: see ./route-icons.ts.
import { useEffect, useRef, useState } from "react";
import type { Channel } from "./types";
import { ICON, type IconName } from "./route-icons";

export type StationState = "idle" | "now" | "done" | "skipped" | "failed";

const S = 18, C = Math.cos(Math.PI / 6);
type V3 = [number, number, number?];
const P = ([x, y, z = 0]: V3): [number, number] => [(x - y) * C * S, (x + y) * 0.5 * S - z * S];
const f = (n: number) => n.toFixed(1);
const pts = (a: V3[]) => a.map((p) => P(p).map(f).join(",")).join(" ");
const path = (a: [number, number][]) => "M" + a.map(([x, y]) => P([x, y]).map(f).join(",")).join(" L");

type Tile = { id: string; at: [number, number]; w?: number; h?: number; label: string; icon: IconName; bin?: boolean; below?: boolean };
const TILES: Tile[] = [
  { id: "whatsapp", at: [0, -3], w: 1.3, h: 0.35, label: "WhatsApp", icon: "whatsapp" },
  { id: "form", at: [0, 0], w: 1.3, h: 0.35, label: "Form", icon: "form" },
  { id: "email", at: [0, 3], w: 1.3, h: 0.35, label: "Email", icon: "email" },
  { id: "extract", at: [3, 0], label: "Read", icon: "read", below: true },
  { id: "dedupe", at: [7, 0], label: "Match", icon: "match" },
  { id: "crm", at: [11, 0], label: "HubSpot", icon: "crm" },
  { id: "schedule", at: [15, 0], label: "Follow-ups", icon: "follow" },
  { id: "sheet", at: [19, 0], label: "Sheet", icon: "sheet" },
  { id: "spam", at: [3, -3.6], w: 1.2, h: 0.6, label: "Spam", icon: "spam", bin: true },
  { id: "notify", at: [11, -3.6], w: 1.3, h: 0.35, label: "Slack", icon: "slack" },
  { id: "d0", at: [12.5, 3.6], w: 1.1, h: 0.3, label: "Day 0", icon: "day", below: true },
  { id: "d2", at: [15, 3.6], w: 1.1, h: 0.3, label: "Day 2", icon: "day", below: true },
  { id: "d5", at: [17.5, 3.6], w: 1.1, h: 0.3, label: "Day 5", icon: "day", below: true },
];
const BY = Object.fromEntries(TILES.map((t) => [t.id, t])) as Record<string, Tile>;
const SORTED = [...TILES].sort((a, b) => a.at[0] + a.at[1] - (b.at[0] + b.at[1]));

const FEED: Record<Channel, [number, number][]> = {
  whatsapp: [[0, -3], [1, -3], [2.1, 0]],
  form: [[0, 0], [2.1, 0]],
  email: [[0, 3], [1, 3], [2.1, 0]],
};
const TRUNK: [number, number][] = [[3, 0], [7, 0], [11, 0], [15, 0], [19, 0]];
/** Where the ball can stop: the inlet, then the five tiles on the trunk. */
const STOPS = ["inlet", "extract", "dedupe", "crm", "schedule", "sheet"] as const;
/** The ball's stop for each station, in pipeline order: Slack is a branch off HubSpot, so it shares HubSpot's stop. */
export const STOP_OF = [1, 2, 3, 3, 4, 5];
const SPAM_SPUR: [number, number][] = [[3, 0], [3, -3.1]];
const SLACK_SPUR: [number, number][] = [[11, 0], [11, -3.1]];
const DAY_SPURS: [number, number][][] = [
  [[15, 0], [15, 2], [12.5, 2], [12.5, 3.1]],
  [[15, 0], [15, 3.1]],
  [[15, 0], [15, 2], [17.5, 2], [17.5, 3.1]],
];

const DAY_IDS = ["d0", "d2", "d5"];
const height = (t: Tile) => t.h ?? 0.5;
const width = (t: Tile) => t.w ?? 1.8;

// The icon lies flat on the tile top. Station icons face back up the track (their top towards world -x); day icons
// keep the plain mapping (icon x → world +x, icon y → world +y).
function decal(t: Tile) {
  const k = (width(t) * 0.7) / 24, [ex, ey] = P([t.at[0], t.at[1], height(t)]);
  const [a, b, c, d] = t.icon === "day" ? [C * S * k, 0.5 * S * k, -C * S * k, 0.5 * S * k] : [C * S * k, -0.5 * S * k, C * S * k, 0.5 * S * k];
  return [a, b, c, d, ex - 12 * (a + c), ey - 12 * (b + d)].map((v) => v.toFixed(3)).join(" ");
}

function TileShape({ t, on, stopped, hover }: { t: Tile; on: boolean; stopped?: boolean; hover: boolean }) {
  const [cx, cy] = t.at, w = width(t), h = height(t);
  const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - w / 2, y1 = cy + w / 2;
  return (
    <g className={`nr-tile${t.bin ? " nr-bin" : ""}`} data-on={on || undefined} data-stopped={stopped || undefined} data-hover={hover || undefined} data-tile={t.id}>
      <polygon className="nr-s1" points={pts([[x1, y0, 0], [x1, y1, 0], [x1, y1, h], [x1, y0, h]])} />
      <polygon className="nr-s2" points={pts([[x0, y1, 0], [x1, y1, 0], [x1, y1, h], [x0, y1, h]])} />
      <polygon className="nr-top" points={pts([[x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]])} />
      <g className="nr-icon" transform={`matrix(${decal(t)})`} dangerouslySetInnerHTML={{ __html: ICON[t.icon] }} />
    </g>
  );
}

/** The tile's outline before any lift, as the hover target: it never moves, so hovering can't flicker. */
function HitArea({ t, onHover }: { t: Tile; onHover(id: string | null): void }) {
  const [cx, cy] = t.at, r = width(t) / 2, h = height(t);
  const x0 = cx - r, x1 = cx + r, y0 = cy - r, y1 = cy + r;
  return (
    <polygon className="nr-hit" points={pts([[x0, y0, h + 0.3], [x1, y0, h + 0.3], [x1, y0, 0], [x1, y1, 0], [x0, y1, 0], [x0, y1, h + 0.3]])}
      onPointerEnter={() => onHover(t.id)} onPointerLeave={() => onHover(null)} />
  );
}

const FONT = 11;
function labelAt(t: Tile): [number, number] {
  const [x, y] = P([t.at[0], t.at[1], height(t)]);
  return [x, t.below ? y + (width(t) / 2) * S + height(t) * S + FONT + 2 : y - ((width(t) / 2) * S + 6)];
}

// viewBox from the tile corners and label boxes, so the server render already has the right shape.
const VIEWBOX = (() => {
  const xs: number[] = [], ys: number[] = [];
  for (const t of TILES) {
    const [cx, cy] = t.at, r = width(t) / 2;
    for (const [x, y] of [[cx - r, cy - r], [cx + r, cy - r], [cx + r, cy + r], [cx - r, cy + r]] as const)
      for (const z of [0, height(t)]) { const [sx, sy] = P([x, y, z]); xs.push(sx); ys.push(sy); }
    const [lx, ly] = labelAt(t), half = t.label.length * FONT * 0.31;
    xs.push(lx - half, lx + half); ys.push(ly - FONT, ly + 3);
  }
  const pad = 14, x = Math.min(...xs) - pad, y = Math.min(...ys) - pad;
  return `${f(x)} ${f(y)} ${f(Math.max(...xs) + pad - x)} ${f(Math.max(...ys) + pad - y)}`;
})();

/** Track length to every vertex of the lit path, in screen units. */
function measure(a: [number, number][]) {
  const s = a.map(([x, y]) => P([x, y])), cum = [0];
  for (let i = 1; i < s.length; i++) cum.push(cum[i - 1]! + Math.hypot(s[i]![0] - s[i - 1]![0], s[i]![1] - s[i - 1]![1]));
  return cum;
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2); // eases in, then eases out to land
const HOP = 800, GLIDE = 450, REST = 220; // GLIDE: the reduced-motion move, flat along the track
const FLOAT = 0.13, FLOAT_MS = 2600, GLOW_MS = 1900; // idle: bob ~2 px, glow breathes

/** What a tile is, for the hover caption. Stations get the route's own line (what it guarantees, its time). */
const ABOUT: Record<string, string> = {
  whatsapp: "WhatsApp: one of three ways a lead comes in", form: "Form: one of three ways a lead comes in",
  email: "Email: one of three ways a lead comes in", spam: "Spam: stops after Read, still gets its sheet row",
  d0: "Day 0 follow-up", d2: "Day 2 follow-up", d5: "Day 5 follow-up",
};

/**
 * `channel`: where the lead came in (null before any inquiry). `run`: the inquiry's id; a new one starts the ball at its
 * inlet (or right at the end, if it had already finished when first seen, as on page load). `goal`: the stop the ball
 * heads for, the station being worked on (STOP_OF). `onLanded`: each stop as the ball lands, so the station list can
 * follow the ball. `states`: the six stations in pipeline order (extract, dedupe, crm, notify, schedule, sheet), as
 * the list shows them. `days`: the three follow-ups' states, for the latest contact. `info`: the hover line for each
 * station, keyed by step.
 */
export function NodeRoute({ channel, run, goal, complete, onLanded, states, spam, days, info }: {
  channel: Channel | null; run: string | null; goal: number; complete: boolean; onLanded: (stop: number) => void;
  states: StationState[]; spam: boolean; days: ("scheduled" | "sent" | "stopped" | null)[]; info: Record<string, string>;
}) {
  const target = channel ? goal : 0;
  const [landed, setLanded] = useState(target);
  const [hover, setHover] = useState<string | null>(null);
  const ball = useRef<SVGGElement>(null), halo = useRef<SVGCircleElement>(null);
  const shadow = useRef<SVGEllipseElement>(null), lit = useRef<SVGPathElement>(null);
  const at = useRef(target);
  const seen = useRef<string | null>(null); // the inquiry the ball is on (the effect below can restart; this survives)

  const feed = channel ? FEED[channel] : FEED.whatsapp;
  const track = [...feed, ...TRUNK];
  const cum = measure(track);
  const geo = {
    stopLen: [0, ...TRUNK.map((_, i) => cum[feed.length + i]!)],
    tile: (i: number) => BY[i === 0 ? (channel ?? "whatsapp") : STOPS[i]!]!,
    total: cum.at(-1)!,
  };
  // The loop below reads the latest stage and geometry through refs, so a new step never restarts a hop mid-air.
  const live = useRef({ target, geo, run, complete });
  live.current = { target, geo, run, complete };
  const report = useRef(onLanded);
  report.current = onLanded;
  useEffect(() => report.current(landed), [landed]);

  useEffect(() => {
    if (!channel) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const place = (pos: number, t: number) => {
      const { geo: g } = live.current;
      const i = Math.min(Math.floor(pos), STOPS.length - 2), e = ease(Math.min(pos - i, 1));
      const A = g.tile(i), B = g.tile(i + 1);
      const x = A.at[0] + (B.at[0] - A.at[0]) * e, y = A.at[1] + (B.at[1] - A.at[1]) * e;
      const base = height(A) + (height(B) - height(A)) * e, hop = still ? 0 : 1.2 * 4 * e * (1 - e);
      const bob = still ? 0 : FLOAT * (1 + Math.sin((t / FLOAT_MS) * 2 * Math.PI)) / 2;
      const glow = (1 + Math.sin((t / GLOW_MS) * 2 * Math.PI)) / 2;
      const [bx, by] = P([x, y, base + 0.22 + hop + bob]), [sx, sy] = P([x, y, base]);
      const lift = hop + bob;
      ball.current?.setAttribute("transform", `translate(${f(bx)} ${f(by)})`);
      halo.current?.setAttribute("r", f(still ? 8.5 : 7 + 3 * glow));
      halo.current?.setAttribute("opacity", (0.25 + 0.3 * glow).toFixed(2));
      shadow.current?.setAttribute("cx", f(sx)); shadow.current?.setAttribute("cy", f(sy));
      shadow.current?.setAttribute("rx", f(5 - 1.2 * Math.min(lift, 1)));
      shadow.current?.setAttribute("opacity", (0.35 - 0.2 * Math.min(lift / 1.2, 1)).toFixed(2));
      if (lit.current) lit.current.style.strokeDashoffset = String(1 - (g.stopLen[i]! + (g.stopLen[i + 1]! - g.stopLen[i]!) * e) / g.total);
    };
    let raf = 0, hopAt = 0, restUntil = 0, pos = at.current;
    const frame = (t: number) => {
      const goal = live.current.target;
      if (live.current.run !== seen.current) {                               // a new inquiry: from its inlet, or at the end
        seen.current = live.current.run; hopAt = 0; restUntil = t + REST;    // if it had already finished when first seen
        pos = live.current.complete ? goal : 0; setLanded(pos);
      }
      if (!hopAt && goal < pos) { pos = goal; setLanded(goal); }            // a reset: start over at once
      else if (pos < goal || hopAt) {                                        // hop one stage at a time, resting between
        if (!hopAt && t >= restUntil) hopAt = t;
        if (hopAt) {
          const from = Math.floor(pos), k = (t - hopAt) / (still ? GLIDE : HOP);
          if (k >= 1) { pos = from + 1; hopAt = 0; restUntil = t + REST; setLanded(pos); }
          else pos = from + k;
        }
      }
      at.current = pos;
      place(pos, t);
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [channel]);

  const done = (i: number) => states[i] === "done";
  const on = (id: string): boolean => {
    if (!channel) return false;
    switch (id) {
      case "whatsapp": case "form": case "email": return id === channel;
      case "extract": return landed >= 1 && done(0);
      case "dedupe": return landed >= 2 && done(1);
      case "crm": return landed >= 3 && done(2);
      case "notify": return landed >= 3 && done(3);
      // A merged lead skips scheduling because its contact's follow-ups are already running: that still counts.
      case "schedule": return landed >= 4 && (done(4) || (states[4] === "skipped" && !spam));
      case "sheet": return landed >= 5 && done(5);
      case "spam": return spam && landed >= 1;
      default: return landed >= 4 && days[DAY_IDS.indexOf(id)] === "sent";
    }
  };
  const dayNote = (id: string) => ({ sent: ": sent", stopped: ": stopped, they replied", scheduled: ": waiting", none: "" })[days[DAY_IDS.indexOf(id)] ?? "none"];
  const caption = hover ? (info[hover] ?? (ABOUT[hover] ? ABOUT[hover] + (DAY_IDS.includes(hover) ? dayNote(hover) : "") : "")) : "";

  return (
    <div className="relative">
      <svg viewBox={VIEWBOX} aria-hidden className="node-route" data-landed={landed}>
        <defs>
          <filter id="nr-glow" x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="2.4" /></filter>
        </defs>
        {(Object.keys(FEED) as Channel[]).filter((c) => c !== channel).map((c) => <path key={c} className="nr-track" d={path(FEED[c])} />)}
        <path className="nr-track nr-dash" d={path(SPAM_SPUR)} />
        <path className="nr-track" d={path(SLACK_SPUR)} />
        {DAY_SPURS.map((a, i) => <path key={i} className="nr-track" d={path(a)} />)}
        <path className="nr-track" d={path(track)} />
        <path className="nr-lit nr-branch" data-on={on("spam") || undefined} pathLength={1} d={path(SPAM_SPUR)} />
        <path className="nr-lit nr-branch" data-on={on("notify") || undefined} pathLength={1} d={path(SLACK_SPUR)} />
        {DAY_SPURS.map((a, i) => <path key={i} className="nr-lit nr-branch" data-on={on(DAY_IDS[i]!) || undefined} pathLength={1} d={path(a)} />)}
        <path ref={lit} className="nr-lit" pathLength={1} d={path(track)} style={{ strokeDashoffset: channel ? undefined : 1 }} />
        {SORTED.map((t) => <TileShape key={t.id} t={t} on={on(t.id)} stopped={DAY_IDS.includes(t.id) && days[DAY_IDS.indexOf(t.id)] === "stopped"} hover={hover === t.id} />)}
        {SORTED.map((t) => {
          const [x, y] = labelAt(t);
          return <text key={t.id} x={f(x)} y={f(y)} textAnchor="middle" className="nr-label" data-hover={hover === t.id || undefined}>{t.label}</text>;
        })}
        {SORTED.map((t) => <HitArea key={t.id} t={t} onHover={setHover} />)}
        {channel && (
          <>
            <ellipse ref={shadow} className="nr-shadow" rx={5} ry={2.6} />
            <g ref={ball} className="nr-ballg">
              <circle ref={halo} className="nr-halo" r={8} filter="url(#nr-glow)" />
              <circle className="nr-ball" r={4} />
            </g>
          </>
        )}
      </svg>
      <p aria-hidden className="nr-caption pointer-events-none absolute inset-x-0 bottom-0 text-center text-xs text-muted" data-show={!!caption || undefined}>
        {caption}
      </p>
    </div>
  );
}
