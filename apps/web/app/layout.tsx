import type { Metadata } from "next";
import { Nav } from "./_site/Nav";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: "Lead Router: AI lead intake for a small web studio", template: "%s · Lead Router" },
  description: "Inquiries from WhatsApp, a web form and email, read by AI, matched to existing contacts, synced to HubSpot and followed up. Never lost, never twice.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-dvh">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2">
          Skip to content
        </a>
        <header className="border-b border-line bg-surface">
          <div className="mx-auto flex max-w-[1200px] flex-wrap items-center justify-between gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
            <a href="/" className="flex min-h-[44px] items-center gap-2 font-semibold no-underline">
              <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden className="text-accent">
                <path d="M3 5h7l3 6-3 6H3l3-6z" fill="currentColor" opacity=".35" />
                <path d="M10 5h9l-3 6 3 6h-9l3-6z" fill="currentColor" />
              </svg>
              Lead Router
            </a>
            <Nav />
          </div>
        </header>
        <main id="main" className="mx-auto max-w-[1200px] px-4 pb-16 pt-8 sm:px-6 sm:pt-10">{children}</main>
        <footer className="border-t border-line">
          <div className="mx-auto max-w-[1200px] px-4 py-6 text-sm text-muted sm:px-6">
            Pixel &amp; Pine Studio is a made-up business, and every lead here is fake. Source on{" "}
            <a className="text-accent-text underline" href="https://github.com/AhmadT198/lead-router">GitHub</a>.
          </div>
        </footer>
      </body>
    </html>
  );
}
