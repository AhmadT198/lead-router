# Video walkthrough: shot list

**The video on the site (78 seconds, `/video`)** has its own words in `video/script-90s.json` and its own edit in
`video/build_short.py`, cut from the same take; `python3 video/build_short.py --publish` copies it
into the site. The rest of this page is about the longer walkthrough, which isn't on the site.

**Produced 21 Dec 2026** as `video/out/lead-router-demo.mp4` (under 3 minutes, not in the repo), from [video/](../video/). The
narration is `video/script.json` and the edit's shot list is `video/shots.md`; this older shot list is the plan it
grew from. What changed: the voice is an AI-designed one (Qwen3-TTS); the route is narrated station
by station, the frame holding on each station while its line plays; real HubSpot, Slack and Google Sheet screenshots
(from `pnpm real:check`) replace live windows; an opening montage, chapter labels and soft UI sounds were added.
Rebuild: run a local production build with `OUTBOUND=record` and a worker, then
`python3 video/voice.py job`, voice it on Colab (see `video/voice.py`), `python3 video/voice.py install`,
`node video/capture.mjs` and `python3 video/build.py`.

About 3 minutes, screen recording with voice-over, 1080p. Use fake data only: the "Demo user" samples and the
`pnpm hubspot:check` records. Before recording, hide the HubSpot account name, avatar and email (crop them, or use a
browser profile with a neutral account name). Keep HubSpot's AI side panel (Breeze) closed: it greets you by your
first name. Close HubSpot's pop-ups before each take. The site's stills of these screens are in
`apps/web/public/img/hubspot-*.png`.

| # | Scene | On screen | Voice-over (plain words) | Time |
|---|---|---|---|---|
| 1 | What it is | Home page, first screen | "Lead Router reads every inquiry from WhatsApp, your web form and email, scores it, and files it in your CRM, without duplicates." | 0:15 |
| 2 | A lead arrives | Demo: send the WhatsApp sample. The ball runs Read → Match → HubSpot → Slack → Follow-ups → Sheet | "The AI reads the message: who it is, what they want, budget, how hot. Then it checks whether we know this person." | 0:25 |
| 3 | **HubSpot: what lands there** | Switch to HubSpot → Contacts. Open "Demo user 1": name, phone, company. In the Deals card on the right, open the Deal: pipeline and stage "Appointment Scheduled". Actions → View all properties, search "Lead Router": tier Hot, score 76. Then Deals → board view: the new Deals in the first column | "This is HubSpot, where a sales team works. Each person is one contact. Each request is a deal linked to them, with the AI's score, so the team starts on the hottest leads." | 0:30 |
| 4 | **HubSpot: same person again** | Back in the demo, send a second message from the same phone on email. Then refresh the HubSpot contact: still one contact, deal updated. Then show the second deal from 16 days later (from `pnpm hubspot:check`) | "Same person, different channel: still one contact. A reply within 14 days updates their deal. A new request after a quiet spell gets its own deal, so nothing is overwritten." | 0:30 |
| 5 | Slack and follow-ups | Slack alert for the hot lead. The demo's follow-up drafts on Require approval: Approve one | "Hot leads ping the team on Slack. The AI drafts follow-ups for day 0, 2 and 5, and on Require approval nothing goes out until you approve it." | 0:25 |
| 6 | The lead replies | Skip ahead 2 days, Reply as lead: the remaining follow-ups stop | "The moment they write back, on any channel, the follow-ups stop." | 0:15 |
| 7 | Under load | /scale: 1,000 inquiries in 10 s, the worker killed halfway, the HubSpot peak under the limit | "In a load test, a thousand inquiries arrived within ten seconds while we killed a worker. Every one landed once, and HubSpot was never asked more than its limit allows." | 0:25 |
| 8 | Close | Home page | "It's a demo with fake data; the code and the test results are on GitHub." | 0:10 |

Scenes 3 and 4 need a real HubSpot account with the `pnpm hubspot:check` records in it. The live demo keeps its
HubSpot records on the visitor's board instead of sending them, so the HubSpot screens are recorded from the local
setup with `CRM_MODE=hubspot`.
