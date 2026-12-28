# Lead Router: design system

Written from the built UI in `apps/web`. Lead Router has its own identity. It borrows from none of the sibling demos.
Read this before changing the UI.

## Direction

- **Thesis: a dispatch board.** Lead Router is a switchboard. Three inlets (WhatsApp, web form, email) feed one line
  of stations, and each station stamps its real time. The visual world is routing: lines, stations, stamps, times.
- **Mode:** Persuade on top of Operate. The first screen says what it is ("Reliable AI lead intake for WhatsApp, web
  forms and email"), shows the measured numbers, and offers "Try the demo", which jumps to the labelled demo.
- **Dials:** variance 6, motion 5, density 6.
- **Signature: the route** (`app/_demo/Route.tsx`, drawing in `app/_demo/NodeRoute.tsx`). It follows the visitor's latest inquiry down the six stations in
  the order `runLead` runs them (`packages/service/src/pipeline.ts`): Read, Match, HubSpot, Slack, Follow-ups, Sheet.
  - **Drawn in sequence, never in parallel:** the steps run one after another and their times add up.
  - **Real divergences only:**
    - spam stops after Read ("Not spam" runs the route again from the start, on the full path);
    - Slack is skipped unless the lead is hot, or marked to check;
    - a merged lead skips Follow-ups ("Same person: no new follow-ups"); its card says the message joined it.
  - **Drawn as an isometric node graph** (line style after `@lucasmarkes/hairline`, no code from it): three inlet
    tiles, the five trunk stations, and real branches as spurs (spam bin after Read, Slack off HubSpot, Day 0 / 2 / 5
    off Follow-ups). An amber ball hops one stage at a time and lands on the centre of the tile the lead has reached;
    a tile lights when its step is done, skipped steps stay dim. **The ball sets the pace:** it heads for the station
    being worked on (Slack shares HubSpot's stop) and the station list shows a result only once the ball has landed
    there, so drawing and list never disagree. The row it is heading for shows a spinner; Read says what it waits on
    (the live model, a recorded answer replayed at the time it took live, or the rule-based mock). A new inquiry starts
    at its inlet; one already finished when the page opens shows complete, without a replay. The board cards fill in
    with the ball too (card at Match, HubSpot and Slack at their stop, the follow-up track at Follow-ups). Each tile
    carries a flat icon (Lucide and Tabler, licences in `public/licenses/`); station icons face back up the track, day
    icons don't turn. Labels are page text in the SVG, Read and the days sit below their tiles so no track crosses a
    label. The drawing is `aria-hidden`; the station list under it says the same as text.
  - **Only real times.** A stage shows a time only when it comes from a real call: Read shows the live model's time,
    Follow-ups the live model's time for writing the three messages, and Match its real database work. HubSpot, Slack and Sheet show "stand-in, no live call"
    while a stand-in answers for them (`stand-ins.ts`), and the route gives no total then.
  - **Each station carries a few words on what it guarantees.**
  - **When every station is done**, the route says the total ("All six stations in 283 ms"), or just "All six stations done." while stand-ins answer.
  - **Everything around it stays quiet.**
  - **The page follows the running station** (`followStations`): after a send, one loop keeps the current station in view,
    with the drawing while both fit, down to the closing line. Its speed carries over from station to station, and it never scrolls past the green section, so no paper shows under it. A wheel,
    touch, press or key ends it. Reduced motion: it jumps, and only when the station is off screen. "Try the demo" links
    glide too (`useGlidingLinks`).
  - **Then on to the card** (`follow-card.ts`): a second after the sixth station the page glides to the card the run left
    (or its line under spam) and the card glows twice in the ball's amber. It never scrolls when the card is already in
    view, someone is typing, or the route is off screen, and never on a reload. Reduced motion: it jumps, and one steady
    highlight fades.
- **Light-first.** The scene is a studio owner on a laptop in daylight. Dark is its own palette, chosen from the same
  hues, not an inversion.

## Grounds

Two grounds, one set of role names:

- **Ink field** (`.ink`): the header, every page's title band, and on `/` the hero, composer and route. Inside `.ink`
  the role variables (`--text`, `--muted`, `--surface`, `--line`, `--action`, `--accent`, …) are redefined, so the
  same component reads right on ink or on paper.
- **Paper:** everything below: the board, tables, charts, notes.

## Tokens (`apps/web/app/globals.css`)

| Role | Light | Dark | Use |
|---|---|---|---|
| `--paper` | `#eef2ef` | `#0c1412` | page ground (cool grey-green, not cream) |
| `--surface` / `--surface-2` | `#f9fbf9` / `#e3e9e5` | `#131d1a` / `#1a2622` | dockets, inputs / table heads, tracks |
| `--line` / `--line-strong` | `#d3dcd7` / `#7f8e88` | `#24322d` / `#5d6e67` | rules / input borders (≥ 3:1) |
| `--text` / `--muted` / `--faint` | `#10201c` / `#44544f` / `#56665f` | `#e4ece8` / `#a3b3ad` / `#8c9c96` | three text tiers |
| `--ink` / `--ink-2` | `#0f3b35` / `#164a42` | `#0e2a25` / `#143731` | the ink field / raised areas on it |
| `--on-ink` / `--on-ink-muted` | `#eaf2ee` / `#a8c4bb` | same / `#9db9b0` | text on ink |
| `--route-idle` / `--route-lit` | `#3e6b62` / `#9be0bf` | `#2f5a51` / same | route lines and stations |
| `--amber` | `#f2b544` | same | live only: the moving marker, the selected inlet and ticket, focus on ink, "Hot" on the route |
| `--accent` | `#0b6152` | `#6fd0b3` | links, focus ring, done states on paper |
| `--action` / `--on-action` | ink / paper | `#9be0bf` / `#0c1412` | filled buttons; on ink they flip to paper with ink text |
| `--chart` | `#0f8a6f` | `#36b08b` | data marks (passes the dataviz validator on `--surface`) |
| `--hot` / `--warm` / `--cold` (+ `-soft`) | `#a3301c` / `#7f4a00` / `#3f5560` | `#ff9a85` / `#f2be62` / `#a9bcc6` | tier stamps |
| `--good` / `--danger` | `#1f6b45` / `#b3261e` | `#7fd6a4` / `#ff7a70` | done checks / errors and the HubSpot limit line |

Every text pair is ≥ 4.5:1 and every input border ≥ 3:1 in both themes; axe checks it on every page (see Checks).

## Type

Self-hosted from `app/fonts` via `next/font/local`, so no build fetches fonts. All three are under the OFL; see
`app/fonts/OFL.txt`.

- **Bricolage Grotesque** (`.display`) for headings and the big proof figures. 700, tracking −0.025em, line-height 1.04.
- **Public Sans** for UI and body, 16 px, line-height 1.55.
- **JetBrains Mono** (`.num`) only for measured numbers: step times, clock, budget, ids, table figures. Never as a
  label or decoration.
- **Scale:** 12 / 14 / 16 body; 18 / 20 / 28 section heads; 32–52 page titles.

## Shape, depth, spacing

- **Radii:** 2 (tags, stamps) / 4 (controls, tickets) / 6 (dockets, panels).
- **Depth:** tonal layers (ink vs paper, `--surface` on `--paper`), with a hairline on dockets. No shadows.
- **Route lines:** 2 px. Stations are 14 px rings that fill when done.
- **Spacing:** 4 px base. Sections on paper are 56 px apart, with more space above a heading than below.

## Components

- **Demo band** (`Demo.tsx`): "Try the demo" with a persistent amber-bordered "Demo data · …" badge, one promise line,
  then the **step tracker** (`Steps.tsx`): ① Send a lead → ② Approve the day 0 message (Require approval only) →
  ③ Skip ahead 2 days → ④ Reply as the lead. It shows progress
  only: the current step is amber-ringed with a link "On the lead's card"; done steps are filled and checked. "Start over"
  sits apart on the right, and only here.
  On a phone only the current step keeps its words, so the composer's Send still lands on screen after the jump.
- **Left column tabs**: "Send a lead | Rules", the same underline tabs as the channels, arrow keys move. The Rules tab
  reads "your own" in amber once the board's rules differ from the defaults, and the Send tab says that samples now go
  to the live AI.
- **Rules** (`Rules.tsx`):
  - First, the sending switch: a two-option radio group, "Auto-send | Require approval" (selected: amber fill), with a
    line saying what the selected mode does.
  - Then two lists, "Scoring rules" and "How follow-ups are written": one textarea per rule, sized to its text, with a
    Lucide trash button; "Add a … rule"; "Reset to default" when a list differs.
  - Edits are a draft: "Save rules" and "Discard changes" stick to the bottom of the screen while there are changes.
  - With no live AI (stand-in or no key) the lists are disabled under a lock note that says why; the switch still works.
- **Composer** (`Composer.tsx`):
  - The three channel tabs are the inlets: amber underline when selected, arrow keys move.
  - Samples are tickets, and the first one is picked on load, so a first visit is one press.
  - "Write your own" opens the fields; "Edit this message" copies a sample into them.
- **The route** (`Route.tsx`):
  - The node graph (`NodeRoute.tsx`, icons in `route-icons.ts`). Rendered on the server as plain SVG; only the ball
    animates: an 800 ms hop per stage (cubic ease in and out, a short rest between hops), and at rest it bobs about 2 px
    and its glow breathes. Under reduced motion it glides flat along the track in 450 ms, never bobs, and only its
    glow's opacity breathes. Hovering a tile (fine pointers; a still hit area per tile, so the lift can't flicker)
    lifts it, brightens its edge and label, and shows that station's line and time under the drawing. Styled by the `.nr-*` classes in `globals.css`:
    tiles in steps of the route green, lit path and ball in `--amber`, labels 11px (14px on phones).
  - Then a vertical line of six stations. Each has a name, a few words on its guarantee, its time on the right, and an
    extra where it applies: the tier on Read, "Merged, same phone" on Match, Day 0 / 2 / 5 on Follow-ups.
- **Docket** (`Board.tsx`), one per contact, summary first:
  - **Who, and what matters:** display-face name with its tier stamp (squared, 1.5 px border) beside it, then what they need in
    one line. To the right, behind a hairline, a side list (`dl`): Budget, Timeline, Language, Company, Email, Phone, each
    an icon and a quiet label with the value in semibold, all values on one left edge. Missing ones are left out. When the
    card itself is narrow (a container query, not the window), the list moves under the need. Never behind the messages button.
  - **The bar on top** is the card's only notification: the latest event in words with an icon for its kind (`last-update.ts`,
    on the board's clock), so nothing is said twice. Amber (`--amber`, with the card's border): a message needs approval, and
    it stays until decided. Green (`--accent-soft`): they wrote back or a follow-up went out by itself, until "Mark as seen"
    (kept in `localStorage`, `seen.ts`). Plain: nothing to do. The bold part says what happened ("Day 2 message needs your
    approval", "Replied 2 days ago"), the rest what they said or what came before. What the visitor did themselves is never
    news. Beside "Your leads", a count: "1 needs your approval", "1 new update".
  - **Where it went,** quiet, beside the Reply button: "In HubSpot", "Slack alert sent".
  - The follow-up messages the AI wrote. One decision at a time: a message asks for approval on its own day, and only
    then is it open on the card. The rest sit in a closed dropdown that counts them ("1 sent, 2 to come"). One bordered row per day with its channel, state (Waiting
    for approval in the warm tone with a warm border; Approved or Will send; Sent ✓; Cancelled or Rejected, text struck
    through), and the full text. Waiting rows carry Approve, Edit and Reject; rows still to come carry
    Edit and Cancel, never Approve. Edit swaps the text for a textarea ("Save and approve" or "Save"), and an edited row offers
    "Edited by you · see the AI's draft". Counted in demo days.
  - **Next step** (`NextStep.tsx`), on the card of the lead being followed only: a quiet `surface-2` strip under the
    follow-ups that says what comes next and holds its button (Skip ahead, Reply as …, Send another lead). Every step
    after "Send" happens here, so nobody scrolls back up. After a press the page moves only if the next button is off
    screen (`showNext`), and "Send another lead" glides to the composer. Approve, Edit and Reject stay on the message.
  - On other leads' cards, "Reply as …" once a message was sent to the lead and until they reply or write again, then a full-width bordered button that says what it opens ("See their message and how it was scored"; opening it glides to the messages, closing it back to the whole card) holding the messages, latest first.
  - **Each message** (`MessageRow.tsx`) reads top down: who and when, their words (the largest text here), "Why this score",
    then one sentence for what was done with it, built only from what its steps say ("Saved to HubSpot and the Sheet. Slack
    alerted. Three follow-ups written."). The six steps with their times are behind "See the 6 steps"; where the times come
    from is said once under them.
  - A lead marked to check: the chip says "Check this lead" instead of a tier whose score means nothing, and a bordered
    list under the name says why. Its follow-ups always wait for approval.
  - Spam is an open list under the board, each message with a "Not spam" button: what the filter hides must stay easy to
    see and undo.
- **Proof strip** (`page.tsx`, values in `_site/proof.ts`):
  - "Your leads, all in one place", then five things it does for you, each linked to where it shows. The load claim is
    the real run (1,000 inquiries in 10 s through the real Gemini, HubSpot, Slack and Google Sheets), and a source
    line says so.
  - Two columns on a phone, five on a laptop.
- **FAQ** (`_site/Questions.tsx`): six "What if…?" worries as `<details>` dropdowns, closed until clicked, rows as wide
  as the board (answer text held to 72ch). Each answer is a sentence or two with one measured number, linked to where
  it was measured. A link to a question (the proof strip's `#faq-cost`) opens it (`_site/OpenFromLink.tsx`).
- **Skip ahead** is offered only while a follow-up is still scheduled; a stopped day shows as a dashed tile in the route
  drawing.
- **Page head** (`_site/PageHead.tsx`): the ink title band used by `/scale`, `/n8n`, `/admin` and `/video`.
- **Charts** (`/scale`):
  - One series each, so no legend.
  - Labels are direct, with the reference lines named (budget 90, limit 100).
  - The results table below is the table view.
- **Buttons:**
  - primary (filled `--action`), secondary (bordered), quiet (text);
  - minimum height 44 (36 for `btn-sm`);
  - labels are a verb plus an object.

## Motion

- **Hero entrance**, once on load: the title, then the lead, fade up 12 px (620 ms).
- **The route:**
  - Each finished station appears at least 250 ms after the previous one.
  - The segment down to the next station draws with `scaleY` (240 ms, `cubic-bezier(.22,1,.36,1)`).
  - The station in progress pulses amber only while a lead is in flight.
- **Dockets and messages** arrive with a 300 ms fade-up of 6 px. Mini-route bars fill in 280 ms. Stamps settle in 260 ms.
- **Buttons:** 1 px lift on fine-pointer hover; 1 px press at scale .985.
- **Nothing moves on scroll.** On screens under 1024 px a send scrolls the route into view, smoothly unless motion is
  reduced.
- **`prefers-reduced-motion`** turns every animation and transition off. Stations still reveal one by one, without
  movement.

## Checks

`pnpm --filter @lr/web e2e` (Playwright + axe) runs the whole demo script, including the route reaching all six
stations and the tracker moving through its three steps. It then checks that "Try the demo" sits in the first screen
at 1440×900 and 390×664, and that pressing it brings the Send button into view. Last, it
runs axe and a no-sideways-scroll check on every page at 1440, 768, 390 and 320 px in light and dark.
