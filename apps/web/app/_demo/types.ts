// The shape of GET /api/demo/state (packages/service/src/demo-api.ts).
export type Channel = "form" | "whatsapp" | "email";
export type Tier = "hot" | "warm" | "cold" | "spam";
export type StepName = "extract" | "dedupe" | "crm" | "notify" | "schedule" | "sheet";
export type StepState = "pending" | "running" | "done" | "skipped" | "failed";

export type Step = { step: StepName; state: StepState; attempts: number; startedAt: string | null; doneAt: string | null; error: string | null; liveMs: number | null };
export type Lead = {
  id: string; tier: Tier | null; score: number | null; reason: string | null; suggestedReply: string | null; model: string | null;
  merged: boolean; mergedBy: string | null; completedAt: string | null;
  need: string | null; budget: { amount: number; currency: string } | null; timeline: string | null; language: string | null; urgency: string | null;
  /** What a person should check: the AI's answer didn't hold up against the message (packages/core/src/safety.ts). */
  review: { kind: "not-spam" | "unread" | "contact" | "budget" | "released"; note: string }[];
};
export type Message = {
  id: string; channel: Channel; body: string; fromName: string | null; receivedAt: string; createdAt: string;
  status: "queued" | "processing" | "done" | "failed"; contactId: string | null; lead: Lead | null; steps: Step[];
  /** How Read gets its answer: the live model, a recorded answer replayed at its live speed, or the rule-based mock. */
  ai: "live" | "replay" | "mock";
  /** Sent by the demo's "Reply as …" button. */
  demoReply: boolean;
};
export type Followup = {
  id: string; n: number; dueAt: string; state: "scheduled" | "sent" | "stopped"; sentAt: string | null; stoppedReason: string | null; channel: Channel; text: string;
  /** Require approval: pending until a person approves; Auto-send: approved as drafted. */
  approval: "pending" | "approved" | "rejected";
  /** When a person approved it (null on Auto-send). */
  approvedAt: string | null;
  /** The model's draft, when a person edited the text. */
  originalText: string | null;
};
export type SendMode = "auto" | "approval";
export type Rules = {
  scoring: string[]; writing: string[]; sendMode: SendMode; scoringDefault: boolean; writingDefault: boolean;
  defaults: { scoring: string[]; writing: string[] }; limits: { rules: number; chars: number };
};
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
  /** Why messages of your own are off, in a sentence for the page ("" when they're on). */
  freeTextWhy: string; freeTextCode: "mock" | "no-model" | "budget" | "turnstile" | "used-up" | null;
  /** Leads of the visitor's own left today (null where there is no limit, as on a local run). */
  ownLeft: number | null;
  rules: Rules;
  contacts: Contact[]; filtered: Message[]; pending: Message[];
};
export type Preset = { id: string; label: string; channel: Channel; from: { name?: string; email?: string; phone?: string }; body: string };
