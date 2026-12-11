# Lead Router: design system

Written from the built UI in `apps/web`. Tokens follow the sibling demo `ask-your-data/DESIGN.md`, so the demos read as
one family. Read this before changing the UI.

## Direction

- **Mode:** Operate. The visitor does a task (send a lead, watch it), so precision and scannability come first.
- **Dials:** variance 3, motion 3, density 6.
- **Thesis:** one inquiry becoming a qualified CRM record, step by step, with real timings. No metric-card dashboard
  and no marketing hero.
- **Signature:** the pipeline rail. Six steps per message (Read, Match, HubSpot, Slack, Follow-ups, Sheet), each with
  its measured time. Finished steps appear one at a time, at least 250 ms apart, so a fast run still reads as a
  sequence. Everything around it stays quiet.
- **Light and dark** both follow `prefers-color-scheme`. Dark is its own palette, not an inversion.

## Tokens (`apps/web/app/globals.css`)

| Role | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#fbfbfd` | `#0b0b0c` | page |
| `--surface` | `#ffffff` | `#161617` | cards, inputs |
| `--surface-2` | `#f5f5f7` | `#1d1d1f` | tab track, follow-up tiles, table heads |
| `--line` / `--line-strong` | `#e8e8ed` / `#d2d2d7` | `#2c2c2e` / `#3a3a3c` | borders; strong for inputs and secondary buttons |
| `--text` / `--muted` / `--faint` | `#1d1d1f` / `#58585d` / `#6e6e73` | `#f5f5f7` / `#a1a1a6` / `#8e8e93` | three text tiers |
| `--accent` | `#0071e3` | `#2997ff` | rail bars, focus ring, selected sample |
| `--accent-text` / `--accent-soft` | `#0060c0` / `#e8f1fc` | `#4aa8ff` / `#10243a` | links, notices, selected sample |
| `--action` | `#0071e3` | `#0a66c8` | filled buttons only (white text ≥ 4.5:1 in both themes) |
| `--shield` / `--shield-soft` | `#1d6f42` / `#e9f5ee` | `#4cd07d` / `#12261a` | "Merged, not duplicated" |
| `--hot` / `--hot-soft` | `#b42d1c` / `#fdece9` | `#ff8b78` / `#3a1612` | Hot chip |
| `--warm` / `--warm-soft` | `#8f5400` / `#fcf1de` | `#f6b44b` / `#33240b` | Warm chip |
| `--cold` / `--cold-soft` | `#475569` / `#eef1f5` | `#a9b7c9` / `#1f252d` | Cold chip |
| `--good` / `--danger` | `#17753a` / `#c4251c` | `#34c759` / `#ff6961` | done checks / errors only |

Every chip's text-on-fill pair is ≥ 5.4:1, checked in both themes. Spam uses neutral `surface-2` + `muted`.

## Type

- System stack (`-apple-system, "Segoe UI", Roboto, …`), letter-spacing −0.011em. Mono only for error text.
- Scale ≈ 1.2: 12 (labels, rail notes) / 13 / 14 (meta) / 15 (message body) / 16 (body) / 18 (h2) / 20 (page h2) /
  30–36 (h1, −0.02em).
- `tabular-nums` on times, scores, counters and tables.

## Shape, depth, spacing

- Radius scale: tag 6 · control 8 · panel 10 · card 14.
- Depth by borders only. No shadows except the 1 px lift on the selected channel tab.
- 4 px base. Cards pad 16/20; groups inside a card are split by a `border-t` and 16 px, not by nested cards.

## Components

- **Buttons:** primary (filled `--action`), secondary (bordered), quiet (text). Min height 44 (36 for `btn-sm`).
  Labels are verb + object: "Send WhatsApp message", "Skip ahead 2 days", "Reply as Sara", "Replay all".
- **Channel tabs:** a segmented `tablist` with arrow-key movement.
- **Sample messages:** one-line buttons with `aria-pressed`. Loading one fills the form; editing any field turns it
  into free text.
- **Contact card:** name, contact line, tier chip, facts (`dl`), where it went (HubSpot, Slack), messages with a rail
  each, follow-up tiles, "Reply as …".
- **Spam:** a collapsed `details` under the board, never a card on it.
- **Tables** that can scroll sideways sit in a focusable `role="region"` with a label.

## Motion

- Cards and messages arrive with a 360 ms fade-up of 6 px. Rail bars fill in 320 ms. Both use `cubic-bezier(.22,1,.36,1)`.
- Buttons: 1 px lift on fine-pointer hover, 1 px press at scale .985.
- No scroll-driven motion. `prefers-reduced-motion` turns every animation and transition off; the rail still
  reveals step by step, without movement.
- On screens under 1024 px a send scrolls the board into view, smoothly unless motion is reduced.

## Checks

`pnpm --filter @lr/web e2e` (Playwright + axe) runs the whole demo script, then axe and a no-sideways-scroll check on
every page at 1440, 768, 390 and 320 px in light and dark, plus axe on a filled board in both themes. CI runs it.
