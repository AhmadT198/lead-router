// Which steps call a stand-in here instead of the real service, so the page shows no time for them: a stand-in's
// milliseconds are not what a real HubSpot, Slack or Google Sheets call takes. Filled from the state's `recordOnly`
// and `mocked`.
import { createContext } from "react";
import type { DemoState, StepName } from "./types";
import timings from "../../../../fixtures/recordings/live-timings.json" with { type: "json" };

export const StandIns = createContext<ReadonlySet<StepName>>(new Set());

export function standInSteps(s: Pick<DemoState, "recordOnly" | "mocked"> | null): ReadonlySet<StepName> {
  if (!s) return new Set();
  const off = (name: string) => s.recordOnly || s.mocked.includes(name);
  return new Set([off("HubSpot") && "crm", off("Slack") && "notify", off("Google Sheets") && "sheet"].filter(Boolean) as StepName[]);
}

export const STAND_IN_NOTE = "stand-in, no live call";

type Timing = { calls: number; medianMs: number };
const T = timings as { slack?: Timing; sheets?: Timing; hubspot?: Timing };
/** A real call's time for a step a stand-in answers here, from `pnpm record:timings`, with what to call it. */
export const LIVE_CALL: Partial<Record<StepName, { ms: number; label: string }>> = {
  ...(T.hubspot && { crm: { ms: T.hubspot.medianMs, label: `live HubSpot sync, median of ${T.hubspot.calls}` } }),
  ...(T.slack && { notify: { ms: T.slack.medianMs, label: `live Slack call, median of ${T.slack.calls}` } }),
  ...(T.sheets && { sheet: { ms: T.sheets.medianMs, label: `live Sheets call, median of ${T.sheets.calls}` } }),
};
export const fmtMs = (ms: number) => (ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
