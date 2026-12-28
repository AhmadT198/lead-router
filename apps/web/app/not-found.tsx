import type { Metadata } from "next";
import { PageHead } from "./_site/PageHead";

export const metadata: Metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <>
      <PageHead title="This page doesn't exist">
        <p>The link may be old or mistyped.</p>
      </PageHead>
      <div className="wrap flex flex-wrap gap-3 pb-16 pt-10">
        <a className="btn btn-primary" href="/#demo">Try the demo</a>
        <a className="btn btn-secondary" href="/scale">See the load tests</a>
      </div>
    </>
  );
}
