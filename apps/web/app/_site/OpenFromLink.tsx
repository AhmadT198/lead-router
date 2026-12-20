"use client";
// Opens the <details> a link points at (#faq-cost, say), on arrival and on later in-page jumps, so a link to a closed
// question shows its answer instead of only its title.
import { useEffect } from "react";

export function OpenFromLink({ ids }: { ids: string[] }) {
  useEffect(() => {
    const open = () => {
      const id = decodeURIComponent(location.hash.slice(1));
      if (!ids.includes(id)) return;
      const el = document.getElementById(id);
      if (el instanceof HTMLDetailsElement) { el.open = true; el.scrollIntoView({ block: "start" }); }
    };
    open();
    addEventListener("hashchange", open);
    return () => removeEventListener("hashchange", open);
  }, [ids]);
  return null;
}
