import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import { Nav } from "./_site/Nav";
import "./globals.css";

// Self-hosted from app/fonts (OFL, see app/fonts/OFL.txt), so a build never fetches fonts from the network.
const bricolage = localFont({ src: "./fonts/bricolage-grotesque-latin-wght-normal.woff2", variable: "--font-bricolage", weight: "200 800", display: "swap" });
const publicSans = localFont({ src: "./fonts/public-sans-latin-wght-normal.woff2", variable: "--font-public", weight: "100 900", display: "swap" });
const jetbrains = localFont({ src: "./fonts/jetbrains-mono-latin-wght-normal.woff2", variable: "--font-jetbrains", weight: "100 800", display: "swap" });

const DESCRIPTION = "Inquiries from WhatsApp, a web form and email land on one board: read and scored by AI, matched to existing contacts, synced to HubSpot and followed up until they reply. Try the demo.";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://lead-router-lilac.vercel.app"),
  openGraph: { title: "Lead Router: reliable AI lead intake", description: DESCRIPTION, type: "website", siteName: "Lead Router" },
  twitter: { card: "summary_large_image", title: "Lead Router: reliable AI lead intake", description: DESCRIPTION },
  title: { default: "Lead Router: reliable AI lead intake for WhatsApp, web forms and email", template: "%s · Lead Router" },
  description: DESCRIPTION,
};

// The browser bar matches the ink header.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#0f3b35" },
    { media: "(prefers-color-scheme: dark)", color: "#0e2a25" },
  ],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${bricolage.variable} ${publicSans.variable} ${jetbrains.variable}`}>
      <body className="flex min-h-dvh flex-col">
        <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-control focus:bg-surface focus:px-3 focus:py-2">
          Skip to content
        </a>
        <header className="ink">
          <div className="wrap flex flex-wrap items-center justify-between gap-x-6 gap-y-1 py-2">
            <a href="/" className="flex min-h-[44px] items-center gap-2.5 no-underline">
              <Mark />
              <span className="display text-[1.125rem] tracking-[-0.01em]">Lead Router</span>
            </a>
            <Nav />
          </div>
        </header>
        <main id="main" className="flex-1">{children}</main>
        <footer className="border-t border-line">
          <div className="wrap flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-6 text-sm text-muted">
            <p>Demo Studio is a made-up business, and every lead here is fake.</p>
            <p className="flex flex-wrap gap-x-5 gap-y-1">
              <a className="text-accent-text underline" href="/video">Watch the 3-minute video</a>
              <a className="text-accent-text underline" href="https://github.com/AhmadT198/lead-router">Source on GitHub</a>
              <a className="text-accent-text underline" href="https://github.com/AhmadT198">Built by Ahmad Tamer</a>
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}

/** Three inlets joining one line: the route, as a mark. */
function Mark() {
  return (
    <svg width="26" height="22" viewBox="0 0 26 22" aria-hidden fill="none" strokeWidth="2.2" strokeLinecap="round">
      <path d="M2 4c6 0 7 7 12 7M2 18c6 0 7-7 12-7M2 11h12" stroke="var(--on-ink-muted)" />
      <path d="M14 11h7" stroke="var(--route-lit)" />
      <circle cx="22.5" cy="11" r="2.6" fill="var(--amber)" stroke="none" />
    </svg>
  );
}
