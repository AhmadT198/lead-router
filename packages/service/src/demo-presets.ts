// The demo's sample messages (fixtures/demo-samples.json: placeholder people such as "Demo user 1"), so in mock or
// recorded mode their extraction is known. Kept apart from demo-api.ts (no Node-only imports) so the page can list them without loading the whole service.
import samples from "../../../fixtures/demo-samples.json" with { type: "json" };

export type Fixture = { id: string; message: { channel: "form" | "whatsapp" | "email"; from: { name?: string; email?: string; phone?: string }; body: string } };
// English only: the board has no translation yet. The Spanish sample (D05) stays in the fixtures and recordings, unlisted.
export const PRESETS: { id: string; label: string }[] = [
  { id: "D01", label: "Dental clinic wants a chatbot" },
  { id: "D03", label: "Followers offer (spam)" },
  { id: "D04", label: "Law firm, intake automation" },
  { id: "D02", label: "Demo user 1 again, by form" },
  { id: "D06", label: "Realty agency website" },
  { id: "D07", label: "One-line price question" },
];
/** What "Reply as lead" sends. It has a recorded extraction too, so replying never spends the live AI budget. */
export const REPLY_TEXT = "Thanks for getting back to me. Yes, let's talk. Does tomorrow at 10 work?";

export const byId = new Map((samples.leads as Fixture[]).map((f) => [f.id, f]));

export function demoPresets() {
  return PRESETS.map((p) => {
    const f = byId.get(p.id)!;
    return { id: p.id, label: p.label, channel: f.message.channel, from: f.message.from, body: f.message.body };
  });
}

