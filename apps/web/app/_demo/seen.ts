// What the visitor has already seen on each card. News (they wrote back, a follow-up went out by itself) turns a card's
// bar green until "Mark as seen".
import { useCallback, useEffect, useState } from "react";
import type { Contact } from "./types";
import { newsOf } from "./last-update";

const KEY = "lr-seen";

/** Which news the visitor has seen, per card, kept across reloads (in memory only when storage is off). */
export function useSeen() {
  const [seen, setSeen] = useState<Record<string, string>>({});
  useEffect(() => { try { setSeen(JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, string>); } catch { /* starts empty */ } }, []);
  const save = useCallback((next: Record<string, string>) => { try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* memory only */ } return next; }, []);
  const markSeen = useCallback((c: Contact) => {
    const news = newsOf(c);
    if (news) setSeen((s) => (s[c.id] === news ? s : save({ ...s, [c.id]: news })));
  }, [save]);
  const forget = useCallback(() => setSeen(save({})), [save]);
  return { isNew: (c: Contact) => { const news = newsOf(c); return !!news && seen[c.id] !== news; }, markSeen, forget };
}
