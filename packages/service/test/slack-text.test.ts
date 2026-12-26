import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { hotLeadText } from "@lr/adapters";

const base = { leadId: "l1", contactKey: "k1", name: "Demo user 1", company: "Demo Bike Shop", score: 82, channel: "email" as const };

describe("Slack hot-lead text", () => {
  it("ends the need with a full stop before the budget", () => {
    expect(hotLeadText({ ...base, need: "A new website for the bike shop", budget: "4000 EUR" }))
      .toBe("Hot lead · 82: Demo user 1 (Demo Bike Shop) – A new website for the bike shop. Budget 4000 EUR.");
  });
  it("keeps a need's own question mark", () => {
    expect(hotLeadText({ ...base, need: "Can it take PayPal?", budget: "6500 EUR" })).toMatch(/PayPal\? Budget 6500 EUR\.$/);
  });
  it("shows what a stranger wrote as plain text: no channel ping, no disguised link", () => {
    const t = hotLeadText({ ...base, name: "<!channel>", need: "Site for Tom & Co <https://evil.example|HubSpot>", budget: null });
    expect(t).toContain("&lt;!channel&gt;");
    expect(t).toContain("Tom &amp; Co &lt;https://evil.example|HubSpot&gt;");
    expect(t).not.toMatch(/[<>]/);
  });
  it("the n8n edition escapes the same way", async () => {
    const wf = JSON.parse(await readFile(new URL("../../../n8n/lead-router.workflow.json", import.meta.url), "utf8"));
    const body: string = wf.nodes.find((n: { name: string }) => n.name === "Slack alert").parameters.jsonBody;
    const lead = { check: "", key: "k", leadId: "l", who: { displayName: "<!channel>", displayCompany: null }, x: { score: 90, need: "Tom & Co", budget: null } };
    const run = new Function("$", "$env", `return ${body.replace(/^=\{\{/, "").replace(/\}\}$/, "")}`);
    const text = JSON.parse(run(() => ({ first: () => ({ json: lead }) }), {})).text;
    expect(text).toBe("Hot lead · 90: &lt;!channel&gt; – Tom &amp; Co");
  });
  it("adds nothing when there is no budget", () => {
    expect(hotLeadText({ ...base, need: "A booking chatbot", budget: null })).toMatch(/– A booking chatbot$/);
  });
});
