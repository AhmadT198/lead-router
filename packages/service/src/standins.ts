// What OUTBOUND=record uses instead of the real services: nothing leaves the app.
//   CRM:       the CrmMirror table, one contact row per contact key and one deal row per deal key, the same shape HubSpot gets.
//   Slack, Sheets, follow-ups: nothing is sent; the outbox row (written before any send) is the record, and the
//              board reads it. The provider id says "recorded" so no one mistakes it for a real delivery.
// Also the follow-up allowlist: with FOLLOWUP_MODE=real, a recipient not on FOLLOWUP_REAL_ALLOWLIST is refused
// before any request is made.
import type { Crm, CrmContactInput, CrmDealInput, FollowupMessage, FollowupSender, Notifier, SheetMirror } from "@lr/core";
import { db } from "@lr/db";

export class MirrorCrm implements Crm {
  private scope: { tenantId: string; sandboxId: string };
  constructor(s: { tenantId: string; sandboxId: string }) { this.scope = { tenantId: s.tenantId, sandboxId: s.sandboxId }; } // callers pass whole rows
  async upsertBatch(items: { contact: CrmContactInput; deal: CrmDealInput }[]) {
    const out: { key: string; dealKey: string; contactId: string; dealId: string }[] = [];
    for (const { contact, deal } of items) {
      for (const [objectType, key, properties] of [["contact", contact.key, contact], ["deal", deal.key, deal]] as const) {
        await db().crmMirror.upsert({
          where: { tenantId_sandboxId_objectType_key: { ...this.scope, objectType, key } },
          create: { ...this.scope, objectType, key, properties: properties as object },
          update: { properties: properties as object },
        });
      }
      out.push({ key: contact.key, dealKey: deal.key, contactId: `mirror-${contact.key.slice(0, 12)}`, dealId: `mirror-deal-${deal.key.slice(0, 16)}` });
    }
    return out;
  }
}

export const recordedNotifier: Notifier & { alreadyPosted: (leadId: string) => Promise<string | null> } = {
  hotLead: async (a) => ({ id: `recorded:${a.leadId}` }),
  alreadyPosted: async () => null, // nothing was ever posted, so "posting" again is harmless
};
export const recordedSheet: SheetMirror = { append: async () => undefined, has: async () => false };
export const recordedSender: FollowupSender = { send: async (m) => ({ id: `recorded:${m.followupId}` }) };

export class NotAllowed extends Error {}

/** Wraps the real sender: only allowlisted recipients get a real message. An empty list allows no one. */
export function allowlisted(sender: FollowupSender, list: string): FollowupSender {
  const allowed = new Set(list.split(",").map((s) => norm(s)).filter(Boolean));
  return {
    async send(m: FollowupMessage) {
      const to = m.channel === "whatsapp" ? m.to.phone : m.to.email;
      if (!to || !allowed.has(norm(to))) throw new NotAllowed("recipient is not on FOLLOWUP_REAL_ALLOWLIST; nothing was sent");
      return sender.send(m);
    },
  };
}
/** One spelling per recipient: emails lowercased, phones as digits only (+1 555-0100 and 15550100 match). */
export const norm = (s: string) => {
  const t = s.trim().toLowerCase();
  return t.includes("@") ? t : t.replace(/[^\d]/g, "");
};
