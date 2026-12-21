"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Demo" },
  { href: "/scale", label: "Load tests" },
  { href: "/n8n", label: "n8n edition" },
  { href: "/video", label: "Video" },
  // /admin is the owner's page (token sign-in), so it stays out of the visitors' menu.
];

/** Sits on the ink field. The current page carries a lit underline, like the lit segment of the route. */
export function Nav() {
  const path = usePathname();
  return (
    <nav aria-label="Main">
      <ul className="-mx-2 flex flex-wrap text-sm">
        {LINKS.map((l) => {
          const on = l.href === "/" ? path === "/" : path.startsWith(l.href);
          return (
            <li key={l.href}>
              <Link
                href={l.href} aria-current={on ? "page" : undefined}
                className={`relative flex min-h-[44px] items-center px-2.5 font-medium no-underline transition-colors sm:px-3 ${on ? "text-on-ink" : "text-muted hover:text-on-ink"}`}
              >
                {l.label}
                {on && <span aria-hidden className="absolute inset-x-2.5 bottom-1.5 h-[2px] rounded-full bg-route-lit sm:inset-x-3" />}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
