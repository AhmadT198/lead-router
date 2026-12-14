// The demo's sample messages: fixture messages, so in mock or recorded mode their extraction is known. Kept apart
// from demo-api.ts (no Node-only imports) so the page can list them without loading the whole service.
import fixtures from "../../../fixtures/leads.json" with { type: "json" };

export type Fixture = { id: string; message: { channel: "form" | "whatsapp" | "email"; from: { name?: string; email?: string; phone?: string }; body: string } };
export const PRESETS: { id: string; label: string }[] = [
  { id: "F01", label: "Dental clinic wants a chatbot" },
  { id: "F08", label: "Followers offer (spam)" },
  { id: "F19", label: "Law firm, intake automation" },
  { id: "F03", label: "Same clinic, now by form" },
  { id: "F11", label: "Café, in Spanish" },
  { id: "F04", label: "Realty agency website" },
  { id: "F18", label: "One-line price question" },
];
/** What "Reply as lead" sends. It has a recorded extraction too, so replying never spends the live AI budget. */
export const REPLY_TEXT = "Thanks for getting back to me. Yes, let's talk. Does tomorrow at 10 work?";

export const byId = new Map((fixtures.leads as Fixture[]).map((f) => [f.id, f]));

export function demoPresets() {
  return PRESETS.map((p) => {
    const f = byId.get(p.id)!;
    return { id: p.id, label: p.label, channel: f.message.channel, from: f.message.from, body: f.message.body };
  });
}

