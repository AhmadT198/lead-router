import type { Metadata } from "next";
import { PageHead } from "../_site/PageHead";

export const metadata: Metadata = { title: "Video walkthrough", robots: { index: false } };

// Not linked from the nav until the video exists.
export default function Video() {
  return (
    <PageHead title="Video walkthrough of Lead Router">
      <p>
        The walkthrough isn&apos;t recorded yet. It will show a lead going from WhatsApp to HubSpot and Slack, the same person
        writing again, the follow-ups stopping when they reply, and the load test with a worker killed halfway.
      </p>
      <div className="mt-6 flex flex-wrap gap-3">
        <a className="btn btn-primary" href="/">Try the demo</a>
        <a className="btn btn-secondary" href="/scale">See the load tests</a>
      </div>
    </PageHead>
  );
}
