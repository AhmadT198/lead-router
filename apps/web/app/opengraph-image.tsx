// The link preview (Open Graph / Twitter card) shown when the site's link is pasted into a proposal, LinkedIn or Slack.
import { ImageResponse } from "next/og";

export const alt = "Lead Router: reliable AI lead intake for WhatsApp, web forms and email";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const INK = "#0f3b35", PAPER = "#eef2ef", AMBER = "#f2b544", MUTED = "#a9c2bc";
const IN = ["WhatsApp", "Web form", "Email"];
const OUT = ["Scored by AI", "One contact per person", "HubSpot + Slack", "Follow-ups until they reply"];

export default function Image() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", padding: 72, background: INK, color: PAPER, fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 30, fontWeight: 600 }}>
          <div style={{ width: 18, height: 18, borderRadius: 9, background: AMBER }} />
          Lead Router
        </div>
        <div style={{ display: "flex", fontSize: 66, fontWeight: 700, marginTop: 30, letterSpacing: -2, lineHeight: 1.1 }}>Reliable AI lead intake</div>
        <div style={{ display: "flex", fontSize: 30, marginTop: 16, color: MUTED }}>Every inquiry on one board, read, scored and followed up.</div>
        <div style={{ display: "flex", alignItems: "center", gap: 28, marginTop: 56 }}>
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {IN.map((c) => (
              <div key={c} style={{ display: "flex", border: `2px solid ${MUTED}`, borderRadius: 12, padding: "10px 22px", fontSize: 26 }}>{c}</div>
            ))}
          </div>
          <div style={{ display: "flex", width: 90, height: 4, background: AMBER }} />
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {OUT.map((c) => (
              <div key={c} style={{ display: "flex", background: PAPER, color: INK, borderRadius: 12, padding: "10px 22px", fontSize: 26, fontWeight: 600 }}>{c}</div>
            ))}
          </div>
        </div>
      </div>
    ),
    size,
  );
}
