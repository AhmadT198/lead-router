import type { Metadata } from "next";
import { PageHead } from "../_site/PageHead";
import { Player } from "./Player";

export const metadata: Metadata = {
  title: "Video",
  description: "A lead from WhatsApp to the board, the same person on a second channel, follow-ups that stop when they reply, real HubSpot, Slack and Google Sheets, and the load test.",
};

export default function Video() {
  return (
    <>
      <PageHead title="Lead Router in under three minutes">
        <p>
          A lead from WhatsApp to the board, step by step, follow-ups that stop when the lead replies, the same person merged
          across channels, what lands in real HubSpot, Slack and Google Sheets, the load test and the n8n edition. Narrated,
          with captions. All the data is made up.
        </p>
      </PageHead>
      <div className="wrap pb-16 pt-10">
        <Player />
        <div className="mt-6 flex flex-wrap gap-3">
          <a className="btn btn-primary" href="/#demo">Try the demo</a>
          <a className="btn btn-secondary" href="https://github.com/AhmadT198/lead-router">Read the code</a>
        </div>
      </div>
    </>
  );
}
