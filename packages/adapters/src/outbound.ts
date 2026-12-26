// The services a lead is sent to. Each takes a base URL, so the same code talks to the mock server or the real API.
import type {
  Crm, CrmContactInput, CrmDealInput, FollowupMessage, FollowupSender, HotLeadAlert, Notifier, SheetMirror, SheetRow, TokenBucket,
} from "@lr/core";
import { HOT_AT, SHEET_COLUMNS } from "@lr/core";

export class HttpError extends Error {
  constructor(readonly status: number, readonly body: string, readonly service: string) { super(`${service} answered ${status}: ${body.slice(0, 200)}`); }
}
/**
 * The request may or may not have gone through (no answer, or a 5xx). For a call that isn't safe to repeat, the
 * sender must look before it sends again.
 */
export class UnknownOutcome extends Error {}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Call = { service: string; method: string; url: string; headers?: Record<string, string>; body?: unknown; limiter?: TokenBucket; onStatus?: (s: number) => void;
  /** Repeating it would make a second copy (a Slack post, a new sheet row): only a 429, which did nothing, is retried here. */
  once?: boolean;
};

/** One HTTP call with the retries every outbound service gets: 429 (honouring Retry-After) and 5xx/network. */
async function call<T>(c: Call, attempts = 6): Promise<T> {
  let last: unknown;
  for (let i = 0; i < attempts; i++) {
    await c.limiter?.take(1);
    let r: Response;
    try {
      r = await fetch(c.url, {
        method: c.method, signal: AbortSignal.timeout(15_000),
        headers: { ...(c.body !== undefined ? { "content-type": "application/json" } : {}), ...c.headers },
        body: c.body !== undefined ? JSON.stringify(c.body) : undefined,
      });
    } catch (e) {
      if (c.once) throw new UnknownOutcome(`${c.service} gave no answer: ${String((e as Error).message ?? e)}`);
      last = e; await sleep(backoff(i)); continue;
    }
    c.onStatus?.(r.status);
    if (r.ok) return (r.status === 204 ? undefined : await r.json()) as T;
    const text = await r.text();
    last = new HttpError(r.status, text, c.service);
    if (r.status === 429) { await sleep(retryAfterMs(r.headers.get("retry-after")) ?? backoff(i)); continue; }
    if (r.status >= 500 && c.once) throw new UnknownOutcome(`${c.service} answered ${r.status}`);
    if (r.status >= 500) { await sleep(backoff(i)); continue; }
    throw last; // 4xx: retrying won't help
  }
  throw last;
}
const backoff = (i: number) => Math.min(8000, 250 * 2 ** i) * (0.5 + Math.random() / 2);
const retryAfterMs = (h: string | null) => (h && /^\d+(\.\d+)?$/.test(h) ? Number(h) * 1000 : null);

// ---------- HubSpot ----------
export type HubSpotOptions = {
  baseUrl: string; token: string; limiter: TokenBucket; onStatus?: (s: number) => void;
  /** Where a new Deal starts: HubSpot's own ids, as `pnpm hubspot:setup` prints them. */
  pipeline?: string; dealstage?: string;
  /** Currencies the account accepts (HubSpot rejects a Deal in any other). Default: USD. */
  currencies?: string[];
};
type BatchResult = { results: { id: string; properties: Record<string, string | null> }[] };

/** Three requests for any number of leads (up to 100): upsert contacts by lr_key, upsert deals by lr_deal_key, link. */
export class HubSpotCrm implements Crm {
  constructor(private o: HubSpotOptions) {}
  private req<T>(method: string, path: string, body?: unknown) {
    return call<T>({ service: "HubSpot", method, url: `${this.o.baseUrl}${path}`, headers: { authorization: `Bearer ${this.o.token}` }, body, limiter: this.o.limiter, onStatus: this.o.onStatus });
  }
  async upsertBatch(items: { contact: CrmContactInput; deal: CrmDealInput }[]) {
    if (!items.length) return [];
    // One input per key: HubSpot rejects a batch that names the same id twice. Later items win (they're newer).
    const contactList = [...new Map(items.map((i) => [i.contact.key, i.contact])).values()];
    const dealMap = new Map<string, CrmDealInput>();
    for (const { deal } of items) dealMap.set(deal.key, { ...deal, isNew: deal.isNew || !!dealMap.get(deal.key)?.isNew });
    const dealList = [...dealMap.values()];
    const contacts = await this.upsertContacts(contactList.map((c) => ({ id: c.key, idProperty: "lr_key", properties: { ...contactProps(c), lr_key: c.key } })));
    const deals = await this.req<BatchResult>("POST", "/crm/v3/objects/deals/batch/upsert", {
      inputs: dealList.map((d) => ({ id: d.key, idProperty: "lr_deal_key", properties: { ...dealProps(d, this.o.currencies ?? ["USD"]), lr_deal_key: d.key, ...(d.isNew && this.stage()) } })),
    });
    // HubSpot echoes only the properties a request sent, so on an update the id property is missing unless it is
    // also sent as a property (above). Never skip a link quietly: an unlinked Deal is invisible on the contact.
    const cid = new Map(contacts.results.map((r) => [r.properties.lr_key ?? "", r.id]));
    const did = new Map(deals.results.map((r) => [r.properties.lr_deal_key ?? "", r.id]));
    const pairs = dealList.map((d) => ({ key: d.contactKey, dealKey: d.key, contactId: cid.get(d.contactKey) ?? "", dealId: did.get(d.key) ?? "" }));
    const lost = pairs.filter((p) => !p.contactId || !p.dealId);
    if (lost.length) throw new Error(`HubSpot did not return ids for ${lost.length} contact/deal pair(s), e.g. ${lost[0]!.dealKey}`);
    await this.req("POST", "/crm/v4/associations/contacts/deals/batch/create", {
      inputs: pairs.map((p) => ({ from: { id: p.contactId }, to: { id: p.dealId }, types: [{ associationCategory: "HUBSPOT_DEFINED", associationTypeId: 4 }] })),
    });
    return pairs;
  }
  /**
   * HubSpot refuses the whole batch when one email fails its own check (e.g. a reserved domain like .example), so one
   * odd address would block up to 100 leads. Retry once without the refused emails in HubSpot's own `email` field; the
   * address stays in lr_email, and the contact is still matched by lr_key.
   */
  private async upsertContacts(inputs: { id: string; idProperty: string; properties: Record<string, string | null> }[]) {
    try {
      return await this.req<BatchResult>("POST", "/crm/v3/objects/contacts/batch/upsert", { inputs });
    } catch (e) {
      const refused = e instanceof HttpError && e.status === 400 ? refusedEmails(e.body) : [];
      if (!refused.length) throw e;
      const fixed = inputs.map((i) => (refused.includes((i.properties.email ?? "").toLowerCase()) ? { ...i, properties: { ...i.properties, email: null } } : i))
        .map((i) => ({ ...i, properties: Object.fromEntries(Object.entries(i.properties).filter(([, v]) => v !== null)) }));
      return this.req<BatchResult>("POST", "/crm/v3/objects/contacts/batch/upsert", { inputs: fixed });
    }
  }
  private stage(): Record<string, string> {
    return { pipeline: this.o.pipeline || "default", dealstage: this.o.dealstage || "appointmentscheduled" };
  }
  /** For the weekly keep-alive (a developer test account expires after 90 days without API calls). */
  ping() { return this.req("GET", "/account-info/v3/details"); }
}

function contactProps(c: CrmContactInput): Record<string, string | null> {
  const p: Record<string, string | null> = {
    lr_last_inbound_at: c.lastInboundAt, lr_email: c.email, email: c.email, lr_phone_e164: c.phone, phone: c.phone,
    firstname: c.name, company: c.company, lr_name_norm: c.nameNorm, lr_company_norm: c.companyNorm, lr_domain: c.domain,
  };
  if (c.repliedAt) p.lr_replied_at = c.repliedAt;
  return Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null && v !== undefined));
}
/** The addresses a HubSpot 400 names as INVALID_EMAIL ("Email address x@y is invalid"). */
export function refusedEmails(body: string): string[] {
  if (!body.includes("INVALID_EMAIL")) return [];
  return [...new Set([...body.matchAll(/Email address (\S+?) is invalid/g)].map((m) => m[1]!.toLowerCase()))];
}

/** A budget in a currency the account doesn't accept would be refused (or mislabelled), so it goes in the description. */
export function dealProps(d: CrmDealInput, currencies: string[]): Record<string, string | null> {
  const fits = d.amount !== null && (!d.currency || currencies.includes(d.currency.toUpperCase()));
  const stated = d.amount !== null && !fits ? ` Stated budget: ${d.amount} ${d.currency}.` : "";
  return {
    dealname: d.name.slice(0, 200), amount: fits ? String(d.amount) : null,
    ...(fits && d.currency && { deal_currency_code: d.currency.toUpperCase() }),
    lr_tier: d.tier, lr_score: String(d.score), description: (d.need + stated).trim(),
  };
}

// ---------- Slack ----------
const HISTORY_PAGES = 25;
export type SlackOptions = { baseUrl: string; token: string; channel: string; channelId?: string };
export class SlackNotifier implements Notifier {
  /** conversations.history needs the channel's ID (C0…), not "#name": configured, or learned from the first post. */
  private channelId?: string;
  constructor(private o: SlackOptions) { this.channelId = o.channelId || undefined; }
  async hotLead(a: HotLeadAlert) {
    const r = await call<{ ok: boolean; ts?: string; channel?: string; error?: string }>({
      service: "Slack", method: "POST", once: true, url: `${this.o.baseUrl}/chat.postMessage`, headers: { authorization: `Bearer ${this.o.token}` },
      body: { channel: this.o.channel, text: hotLeadText(a), metadata: { event_type: "lr_hot_lead", event_payload: { leadId: a.leadId, contactKey: a.contactKey } } },
    });
    if (!r.ok) throw new HttpError(200, r.error ?? "not ok", "Slack");
    this.channelId ??= r.channel;
    return { id: r.ts ?? "" };
  }
  /**
   * Reconcile: did an earlier attempt for this lead already post? Looks for our metadata in recent history.
   * Throws when Slack won't say (missing scope, unknown channel): "can't tell" must never read as "not posted",
   * or a retry would post twice. The job retries later instead.
   * `since` is when the lead arrived: every message from then on is read, however many a busy channel has.
   */
  async alreadyPosted(leadId: string, since?: Date): Promise<string | null> {
    const channel = this.channelId ?? this.o.channel;
    const oldest = since ? `&oldest=${Math.floor(since.getTime() / 1000) - 60}` : ""; // a minute's margin for clock skew
    let cursor = "";
    for (let page = 0; page < HISTORY_PAGES; page++) {
      const r = await call<{ ok: boolean; error?: string; messages?: { ts: string; metadata?: { event_payload?: { leadId?: string } } }[]; response_metadata?: { next_cursor?: string } }>({
        service: "Slack", method: "GET", url: `${this.o.baseUrl}/conversations.history?channel=${encodeURIComponent(channel)}&include_all_metadata=true&limit=200${oldest}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`,
        headers: { authorization: `Bearer ${this.o.token}` },
      });
      if (!r.ok) throw new HttpError(200, `conversations.history: ${r.error ?? "not ok"} (set SLACK_CHANNEL_ID; needs channels:history)`, "Slack");
      const found = r.messages?.find((m) => m.metadata?.event_payload?.leadId === leadId);
      if (found) return found.ts;
      cursor = r.response_metadata?.next_cursor ?? "";
      if (!cursor) return null;
      if (!since && page === 0) return null; // no arrival time given: only the latest 200, as before
    }
    throw new Error(`Slack: more than ${HISTORY_PAGES * 200} messages since the lead arrived; can't tell whether its alert was posted`);
  }
}
// What a stranger wrote must stay plain text in Slack: unescaped, "<!channel>" would ping everyone and
// "<https://…|HubSpot>" would hide a link. These three are the characters Slack asks to escape.
const slackPlain = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Same text as the n8n edition's Slack node. */
export function hotLeadText(a: HotLeadAlert): string {
  const title = a.review && a.score < HOT_AT ? "Check this lead" : `Hot lead · ${a.score}`;
  return slackPlain(`${title}: ${a.name ?? a.contactKey}${a.company ? ` (${a.company})` : ""} – ${a.need}${a.budget ? `${/[.!?]$/.test(a.need) ? "" : "."} Budget ${a.budget}.` : ""}${a.review ? `\nCheck: ${a.review}` : ""}`);
}

// ---------- Google Sheets ----------
export type SheetsOptions = { baseUrl: string; sheetId: string; accessToken?: () => Promise<string | null> };
export class SheetsMirror implements SheetMirror {
  constructor(private o: SheetsOptions) {}
  private async headers(): Promise<Record<string, string>> {
    const t = await this.o.accessToken?.();
    return t ? { authorization: `Bearer ${t}` } : {};
  }
  append(row: SheetRow) { return this.appendMany([row]); }
  /** Any number of rows in one request (Google counts requests, not rows). All of them land, or none. */
  async appendMany(rows: SheetRow[]) {
    if (!rows.length) return;
    await call({
      service: "Sheets", method: "POST", once: true, url: `${this.o.baseUrl}/v4/spreadsheets/${this.o.sheetId}/values/Leads!A1:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
      headers: await this.headers(), body: { values: rows.map((row) => { const r = row as unknown as Record<string, unknown>; return SHEET_COLUMNS.map((c) => r[c] ?? ""); }) },
    });
  }
  async has(leadId: string) { return (await this.leadIds()).has(leadId); }
  /** Every lead id in column A, to find rows an interrupted append already wrote. */
  async leadIds(): Promise<Set<string>> {
    const r = await call<{ values?: unknown[][] }>({ service: "Sheets", method: "GET", url: `${this.o.baseUrl}/v4/spreadsheets/${this.o.sheetId}/values/Leads!A:A`, headers: await this.headers() });
    return new Set((r.values ?? []).map((v) => String(v[0])));
  }
}

// ---------- Follow-ups (WhatsApp Cloud API or email) ----------
export type FollowupOptions = { baseUrl: string; whatsappToken?: string; phoneNumberId?: string };
export class HttpFollowupSender implements FollowupSender {
  constructor(private o: FollowupOptions) {}
  async send(m: FollowupMessage) {
    if (m.channel === "whatsapp" && m.to.phone) {
      const r = await call<{ messages?: { id: string }[] }>({
        service: "WhatsApp", method: "POST", url: `${this.o.baseUrl}/whatsapp/v21.0/${this.o.phoneNumberId || "0"}/messages`,
        headers: this.o.whatsappToken ? { authorization: `Bearer ${this.o.whatsappToken}` } : {},
        body: { messaging_product: "whatsapp", to: m.to.phone.replace("+", ""), type: "text", text: { body: m.text } },
      }, 3);
      return { id: r.messages?.[0]?.id ?? "" };
    }
    if (!m.to.email) throw new Error("no address to follow up on");
    const r = await call<{ id: string }>({ service: "Mail", method: "POST", url: `${this.o.baseUrl}/mail/send`, body: { to: m.to.email, subject: "Re: your inquiry", text: m.text } }, 3);
    return { id: r.id };
  }
}
