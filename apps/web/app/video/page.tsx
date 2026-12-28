import type { Metadata } from "next";
import { PageHead } from "../_site/PageHead";

export const metadata: Metadata = {
  title: "Video",
  description: "Lead Router in 78 seconds: one lead from WhatsApp to an approved follow-up, the same customer on a second channel, and the 1,000-inquiry test.",
};

export default function Video() {
  return (
    <>
      <PageHead title="Lead Router in 78 seconds">
        <p>
          One lead from first message to follow-up, the same customer writing twice, and a thousand inquiries in ten seconds.
          Narrated, with captions. All the customers are made up.
        </p>
      </PageHead>
      <div className="wrap pb-16 pt-10">
        <video className="h-auto w-full rounded-panel border border-line" src="/lead-router-90s.mp4" poster="/video-short-poster.jpg"
          aria-label="Lead Router in 78 seconds" width={1920} height={1080} controls playsInline preload="metadata" />
        <div className="mt-6 flex flex-wrap gap-3">
          <a className="btn btn-primary" href="/#demo">Try the demo</a>
          <a className="btn btn-secondary" href="https://github.com/AhmadT198/lead-router">Read the code</a>
        </div>
      </div>
    </>
  );
}
