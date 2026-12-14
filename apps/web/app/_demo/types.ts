// The shape of GET /api/demo/state (packages/service/src/demo-api.ts).
export type Channel = "form" | "whatsapp" | "email";
export type Tier = "hot" | "warm" | "cold" | "spam";
export type StepName = "extract" | "dedupe" | "crm" | "notify" | "schedule" | "sheet";
export type StepState = "pending" | "running" | "done" | "skipped" | "failed";

export type Step = { step: StepName; state: StepState; attempts: number; startedAt: string | null; doneAt: string | null; error: string | null };
export type Lead = {
  id: string; tier: Tier | null; score: number | null; reason: string | null; suggestedReply: string | null; model: string | null;
  merged: boolean; mergedBy: string | null; completedAt: string | null;
  need: string | null; budget: { amount: number; currency: string } | null; timeline: string | null; language: string | null; urgency: string | null;
};
export type Message = {
  id: string; channel: Channel; body: string; fromName: string | null; receivedAt: string; createdAt: string;
  status: "queued" | "processing" | "done" | "failed"; contactId: string | null; lead: Lead | null; steps: Step[];
};
export type Followup = { n: number; dueAt: string; state: "scheduled" | "sent" | "stopped"; sentAt: string | null; stoppedReason: string | null; channel: Channel; text: string };
export type Contact = {
  id: string; name: string | null; company: string | null; email: string | null; phone: string | null;
  crmId: string | null; crmDealId: string | null; repliedAt: string | null; lastInboundAt: string;
  messages: Message[]; followups: Followup[];
};
export type DemoState = {
  ok: boolean; aiMode: "mock" | "live" | "recorded"; mocked: string[]; now: string; offsetMs: number; unitSeconds: number; inFlight: number;
  /** Nothing leaves the app: the CRM is a copy kept here, alerts, sheet rows and follow-ups are only recorded. */
  recordOnly: boolean;
  hasBoard: boolean; needsHumanCheck: boolean;
  /** Today's live model calls (null with the mock); free text turns off when none are left. */
  budget: { left: number; limit: number; resetsInS: number } | null; freeText: boolean;
  contacts: Contact[]; filtered: Message[]; pending: Message[];
};
export type Preset = { id: string; label: string; channel: Channel; from: { name?: string; email?: string; phone?: string }; body: string };
