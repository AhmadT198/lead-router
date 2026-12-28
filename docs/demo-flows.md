# Every path through the demo

This chart shows each thing a visitor can do on the demo page and what happens next. The table under it names the
test that covers each box. Service tests live in `packages/service/test/demo-flows.test.ts` (S). Browser tests live in
`apps/web/e2e/demo.spec.ts` (B).

```mermaid
flowchart TD
  open([Open the page]) --> board{Has a board?}
  board -- no --> empty[Empty board, default rules, Require approval]
  board -- yes --> resume[Finished leads show complete, running ones keep animating]
  empty --> act
  resume --> act

  act{What next?}
  act -- send a sample --> rules{Board's own rules?}
  act -- write your own --> live{Live AI here?}
  act -- Rules tab --> edit[Edit scoring and writing rules, save]
  act -- sending switch --> mode{Mode}
  act -- approve, edit, reject --> decide[Follow-up on a card]
  act -- skip ahead --> skip[Clock moves 2 days, or to the lead's next day]
  act -- reply as the lead --> reply{Has a first message gone out?}
  act -- Start over --> reset[Board, clock, rules and mode back to the start]

  rules -- default --> replay[Recorded AI answer]
  rules -- own --> live
  live -- no: stand-in, no key, no budget, bot check --> refused[Refused with the reason]
  live -- yes --> read[Live AI reads it with the board's rules]
  replay --> kind
  read --> kind

  kind{What is it?}
  kind -- spam --> filtered[Filtered list only, no contact]
  kind -- same person again --> merged[Joins their card, no new follow-ups, counts as a reply]
  kind -- same submission twice --> dup[Ignored, one message]
  kind -- new lead --> tier{Tier}
  tier -- hot --> slack[Slack alert]
  tier -- warm or cold --> noslack[No alert]
  slack --> drafts
  noslack --> drafts
  drafts[AI drafts day 0, 2 and 5] --> sendmode{Mode when drafted}
  sendmode -- Require approval --> waiting[Waiting for approval]
  sendmode -- Auto-send --> approved[Approved as drafted]

  mode -- to Auto-send --> release[Waiting ones approved, due ones go out now]
  mode -- to Require approval --> holdnew[Only new drafts wait]

  decide -- approve --> due{Due yet?}
  due -- yes --> sent[Sent once]
  due -- no --> onday[Goes out on its day]
  decide -- edit --> keepdraft[New text, AI draft kept]
  decide -- reject or cancel --> stopped[Stopped for good]

  skip --> dueapproved{Due and approved?}
  dueapproved -- yes --> skipsent[Sent once]
  dueapproved -- not approved --> stays[Stays waiting on the card]

  reply -- no --> norecipient[No Reply button yet; spam never gets one]
  reply -- yes, and nothing is due --> cancelled[Unsent day 2 and 5 cancelled, approved or waiting]
```

The card shows one next step at a time: while a later message is due, it asks for that approval first and Reply waits.

## Which test covers each box

| Box | Test |
|---|---|
| Empty board, default rules, Require approval | S: approval › a new board is on Require approval…; B: the demo script |
| Finished leads show complete | B: two leads… (reload at the end) |
| Recorded AI answer | `public-demo.test.ts` › every sample message and the reply text have a recorded answer… |
| Board's own rules go to the live AI | S: rules › the model gets the board's rules, marked as its own… |
| Refused with the reason | S: rules › the model gets the board's rules… (403 in mock mode); B: free text: locked…; B: rules: … locked with the reason |
| Live AI reads it with the board's rules | Checked by hand (a dental-clinic rule took the score from 90 to 20); not in CI, because it spends live AI calls |
| Spam: filtered list only | S: D03: spam is filtered… |
| Same person again: merged | S: the same sample twice… merges…; B: the demo script (form, same phone) |
| Same submission twice | S: a double submit… is one message; B: the demo script (Deliver it again) |
| Hot: Slack alert / warm or cold: no alert | S: each sample lands as its kind (D01, D04, D06, D07) |
| Waiting for approval | S: approval › nothing goes out until it is approved, even when due |
| Approved as drafted (Auto-send) | S: approval › Auto-send: follow-ups are approved as drafted…; B: Auto-send… |
| Switch to Auto-send / to Require approval | S: approval › switching to Auto-send approves what was waiting… |
| Approve: sent once if due, else waits for its day | S: approving a due follow-up sends it at once…; S: approving twice at once sends once |
| Edit: new text, AI draft kept | S: edit and approve sends the edited text…; B: the demo script (day 2) |
| Reject or cancel | S: reject stops a follow-up for good; B: Auto-send… (cancel day 5) |
| Skip: due and approved go out, waiting ones stay | S: approving a due follow-up…; B: the demo script ("1 waiting for your approval") |
| Skip to the lead's next day | S: skip to the next follow-up goes to the lead the button names… |
| Reply: unsent day 2 and 5 cancelled | S: a reply cancels later follow-ups whether they were approved or still waiting; S: reply before / after day 5 |
| Reply with spam only | S: with only spam on the board there is no one to reply as |
| Start over from a busy board, mid-queue, mid-AI | S: Start over › (four tests); B: two leads, Start over while the first is still running… |
| Start over resets rules and mode | S: rules › … Start over resets them; B: rules: …; B: Auto-send… (mode back to Require approval) |
| Again and again | S: the full script, three times in a row; S: random orders of actions (40 seeds in CI, 200 run by hand) |

The random orders mix every action above. After each step they check that:
- every action answers 2xx or a named 4xx, never 500;
- one person has one card;
- spam never makes a contact;
- follow-ups only move forward;
- nothing is sent after the lead replied;
- nothing waiting for approval is ever sent;
- a reset leaves an empty board with the clock at 0.

`DEMO_FLOW_SEQS=200` runs more sequences.
