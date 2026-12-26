import { demoPresets } from "@lr/service/demo-presets";
import { ArrowDown } from "lucide-react";
import { Demo } from "./_demo/Demo";
import { REAL, PROOF, TOKENS } from "./_site/proof";
import { Questions } from "./_site/Questions";

export const dynamic = "force-dynamic";

export default function Home() {
  return (
    <>
      <div className="ink">
        <div className="wrap pb-8 pt-6 sm:pt-10 lg:pt-12">
          <h1 className="display rise max-w-[20ch] text-[1.875rem] sm:text-[2.75rem] lg:text-[3.25rem]">
            Reliable AI lead intake for WhatsApp, web forms and email
          </h1>
          <p className="rise rise-2 mt-3 max-w-[64ch] text-muted">
            Every inquiry lands on one board: read and scored by AI, matched to the person if they wrote before, synced to
            HubSpot, sent to Slack when it&apos;s hot, and followed up on day 0, 2 and 5 until they reply.
          </p>
          <div className="rise rise-2 mt-5 flex flex-wrap items-center gap-x-5 gap-y-2">
            <a href="#demo" className="btn btn-primary no-underline"><ArrowDown size={16} aria-hidden /> Try the demo</a>
            <a href="/scale" className="text-sm font-semibold text-accent underline underline-offset-2">See the load tests</a>
          </div>
          <Proof className="mt-9" />
        </div>
      </div>
      <Demo presets={demoPresets()} />
      <Questions />
    </>
  );
}

/** "Your leads, all in one place", and the measured numbers behind it, each linked to its evidence. */
function Proof({ className }: { className: string }) {
  return (
    <section aria-labelledby="proof-h" className={className}>
      <h2 id="proof-h" className="display text-[1.375rem]">Your leads, all in one place</h2>
      <p className="mt-1 text-sm text-muted">Three channels, one board, one contact per person, and you choose what gets sent.</p>
      <ul className="mt-4 grid grid-cols-2 border-t border-line lg:grid-cols-5">
        {PROOF.map((p) => (
          <li key={p.big} className="border-b border-line odd:pr-3 even:pl-3 max-lg:last:col-span-2 max-lg:last:pl-0 lg:border-b-0 lg:border-r lg:px-4 lg:first:pl-0 lg:last:border-r-0">
            <a href={p.href} className="group block py-3 no-underline">
              <span className="display block text-[1.25rem] text-text sm:text-[1.375rem]">{p.big}</span>
              <span className="mt-0.5 block text-sm text-muted group-hover:underline">{p.small}</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-muted">
        The {REAL.requests.toLocaleString("en-US")}-inquiry test ran on one machine on {REAL.on}, with made-up leads and the real services; the demo below is a
        separate setup. Tokens: average of {TOKENS.reads} sample leads by {TOKENS.model}, recorded {TOKENS.on}. <a href="/scale" className="underline">How the tests were run</a>
      </p>
    </section>
  );
}
