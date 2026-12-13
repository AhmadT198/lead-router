import type { Metadata } from "next";

export const metadata: Metadata = { title: "Video walkthrough", robots: { index: false } };

// Not linked from the nav until the video exists.
export default function Video() {
  return (
    <div className="max-w-[760px]">
      <h1 className="text-[1.875rem] font-semibold leading-tight tracking-[-0.02em]">Video walkthrough of Lead Router</h1>
      <p className="mt-3 text-base leading-relaxed text-muted">
        The walkthrough isn&apos;t recorded yet. It will show a lead going from WhatsApp to HubSpot and Slack, the same person
        writing again, the follow-ups stopping when they reply, and the load test with a worker killed halfway.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <a className="btn btn-primary" href="/">Try the demo</a>
        <a className="btn btn-secondary" href="/scale">See the load tests</a>
      </div>
    </div>
  );
}
