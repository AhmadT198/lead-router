// Turning what people type into keys we can compare. Each function returns null when there is nothing usable,
// so an empty value can never match another empty value.
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normEmail(raw: string | null | undefined): string | null {
  const e = raw?.trim().toLowerCase().replace(/^mailto:/, "");
  return e && EMAIL.test(e) ? e : null;
}

/**
 * E.164 (+15550100101). WhatsApp sends numbers without the "+", so a bare run of 8+ digits is read as international.
 * isPossible, not isValid: fictional 555-01xx numbers (the only kind in our fixtures) are possible but not "valid".
 */
export function normPhone(raw: string | null | undefined, region: CountryCode = "US"): string | null {
  const s = raw?.trim();
  if (!s) return null;
  const digits = s.replace(/[^\d+]/g, "");
  const input = /^\d{11,15}$/.test(digits) ? `+${digits}` : s;
  const p = parsePhoneNumberFromString(input, region);
  return p?.isPossible() ? p.number : null;
}

const TITLES = new Set(["dr", "mr", "mrs", "ms", "miss", "prof", "sir", "eng"]);

/** "Dr. Sara  Khan" -> "sara khan". Accents removed, titles dropped. */
export function normName(raw: string | null | undefined): string | null {
  const words = (raw ?? "")
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w && !TITLES.has(w));
  return words.length ? words.join(" ") : null;
}

const COMPANY_NOISE = new Set([
  "inc", "llc", "ltd", "co", "corp", "gmbh", "sa", "srl", "the", "and",
  "dental", "clinic", "clinics", "studio", "agency", "group",
]);

/** "Bright Smile Dental, LLC" -> "bright smile". Generic words are dropped so the distinctive part is compared. */
export function normCompany(raw: string | null | undefined): string | null {
  const n = normName(raw);
  if (!n) return null;
  const kept = n.split(" ").filter((w) => !COMPANY_NOISE.has(w));
  return kept.length ? kept.join(" ") : n;
}

const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "yahoo.com", "outlook.com", "hotmail.com", "live.com", "icloud.com",
  "aol.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "yandex.com", "mailbox.example",
]);

/** The email's domain, but only when it says something about the company (not gmail.com). */
export function companyDomain(email: string | null): string | null {
  const d = email?.split("@")[1];
  return d && !FREE_MAIL.has(d) ? d : null;
}
