import { demoPresets } from "@lr/service/demo-presets";
import { Demo } from "./_demo/Demo";

export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <>
      <div className="max-w-[760px]">
        <h1 className="text-[1.875rem] font-semibold leading-tight tracking-[-0.02em] sm:text-[2.25rem]">AI lead intake for a small web studio</h1>
        <p className="mt-3 text-base leading-relaxed text-muted">
          Inquiries arrive by WhatsApp, the website form and email. Each one is read by AI, scored, matched to the person if
          they wrote before, synced to HubSpot, sent to Slack when it&apos;s hot, and followed up on day 0, 2 and 5 until they reply.
        </p>
        <p className="tabular mt-3 text-sm">
          <span className="font-medium">Load test:</span> 1,000 inquiries in 10 seconds with a worker killed halfway. 0 lost, 0 duplicated,
          the HubSpot mock never over its limit of 100 requests per 10 s.{" "}
          <a href="/scale" className="text-accent-text underline">See the numbers</a>
        </p>
      </div>
      <div className="mt-8"><Demo presets={demoPresets()} /></div>
    </>
  );
}
