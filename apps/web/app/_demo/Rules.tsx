// The board's own rules, on the "Rules" tab beside the composer: how the AI scores a lead, how it writes the three
// follow-ups, and whether follow-ups go out on their own (Auto-send) or wait for a person (Require approval).
// The two rule lists are edited as a draft and saved together; the sending switch takes effect at once.
import { useEffect, useId, useRef, useState } from "react";
import { Lock, Plus, RotateCcw, Save, Trash2 } from "lucide-react";
import type { Rules as RulesT, SendMode } from "./types";

export type RulesBody = { scoring?: string[] | null; writing?: string[] | null; sendMode?: SendMode };

const same = (a: string[], b: string[]) => a.length === b.length && a.every((r, i) => r.trim() === b[i]!.trim());

export function Rules({ rules, locked, busy, onSave }: {
  rules: RulesT;
  /** Why the rule lists can't change anything here (no live AI in this setup); empty when they can. */
  locked: string;
  busy: boolean;
  /** Saves, and says what happened in a sentence for this panel. */
  onSave: (b: RulesBody) => Promise<{ ok: boolean; message: string }>;
}) {
  const [said, setSaid] = useState<{ ok: boolean; message: string } | null>(null);
  const saveAnd = async (b: RulesBody) => { const r = await onSave(b); setSaid(r); return r.ok; };
  const [scoring, setScoring] = useState(rules.scoring);
  const [writing, setWriting] = useState(rules.writing);
  const dirty = !same(scoring, rules.scoring) || !same(writing, rules.writing);
  // Take the saved lists when they change on the server (Start over, another tab), unless this list was being edited:
  // a draft that still equals what was saved before follows the new saved lists.
  const savedKey = JSON.stringify([rules.scoring, rules.writing]);
  const before = useRef(rules);
  useEffect(() => {
    if (same(scoring, before.current.scoring)) setScoring(rules.scoring);
    if (same(writing, before.current.writing)) setWriting(rules.writing);
    before.current = rules;
  }, [savedKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const blank = [...scoring, ...writing].some((r) => !r.trim());
  const save = async () => {
    const ok = await saveAnd({
      ...(!same(scoring, rules.scoring) && { scoring: scoring.map((r) => r.trim()) }),
      ...(!same(writing, rules.writing) && { writing: writing.map((r) => r.trim()) }),
    });
    if (ok) { setScoring((l) => l.map((r) => r.trim())); setWriting((l) => l.map((r) => r.trim())); }
  };
  const own = !rules.scoringDefault || !rules.writingDefault;

  return (
    <section aria-label="Rules" className="min-w-0 space-y-6">
      <SendModeSwitch mode={rules.sendMode} busy={busy} onChange={(sendMode) => void saveAnd({ sendMode })} />
      {locked && (
        <p className="rounded-control border border-line px-3 py-2 text-sm text-on-ink" role="status">
          <Lock size={14} aria-hidden className="mr-1.5 inline-block align-[-2px] text-muted" />{locked}
        </p>
      )}

      <fieldset disabled={!!locked || busy} className="space-y-6 disabled:opacity-60">
        <RuleList
          title="Scoring rules" note="The AI scores each lead 0 to 100 by these. Hot is 75 or more, warm 40 to 74, cold below 40: those cut-offs are set in code."
          list={scoring} onChange={setScoring} defaults={rules.defaults.scoring} limits={rules.limits} noun="scoring rule"
        />
        <div>
          <RuleList
            title="How follow-ups are written" note="The AI drafts the day 0, day 2 and day 5 messages for each lead by these."
            list={writing} onChange={setWriting} defaults={rules.defaults.writing} limits={rules.limits} noun="writing rule"
          />
        </div>
      </fieldset>

      {(dirty || own) && (
        // Pinned to the bottom of the screen while there are changes, so Save is in reach from the first rule.
        <div className={`space-y-2 ${dirty ? "sticky bottom-0 z-10 -mx-2 border-t border-line bg-ink px-2 py-3" : ""}`}>
          {dirty && (
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={busy || blank || !!locked}>
                <Save size={16} aria-hidden /> Save rules
              </button>
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => { setScoring(rules.scoring); setWriting(rules.writing); }} disabled={busy}>
                Discard changes
              </button>
              {blank && <span className="text-sm text-danger">Fill in or delete the empty rule.</span>}
            </div>
          )}
          {own && !dirty && (
            <p className="text-sm text-muted">
              Your own rules are on, so the samples go to the live AI instead of the recorded answers: each takes a few seconds and counts
              toward today&apos;s AI limit.
            </p>
          )}
        </div>
      )}

      <p aria-live="polite" className={`min-h-[1.25rem] text-sm font-semibold ${said?.ok === false ? "text-danger" : "text-accent-text"}`}>{said?.message}</p>
    </section>
  );
}

function RuleList({ title, note, list, onChange, defaults, limits, noun }: {
  title: string; note: string; list: string[]; onChange: (l: string[]) => void; defaults: string[]; limits: { rules: number; chars: number }; noun: string;
}) {
  const id = useId();
  const [focusLast, setFocusLast] = useState(false);
  useEffect(() => {
    if (!focusLast) return;
    document.getElementById(`${id}-${list.length - 1}`)?.focus();
    setFocusLast(false);
  }, [focusLast, id, list.length]);
  const set = (i: number, v: string) => onChange(list.map((r, j) => (j === i ? v : r)));
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 id={`${id}-h`} className="display text-xl">{title}</h3>
        {!same(list, defaults) && (
          <button type="button" className="text-xs font-semibold text-accent underline" onClick={() => onChange([...defaults])}>
            <RotateCcw size={12} aria-hidden className="mr-1 inline-block align-[-1px]" />Reset to default
          </button>
        )}
      </div>
      <p className="mt-1 text-sm text-muted">{note}</p>
      <ol className="mt-3 space-y-2" aria-labelledby={`${id}-h`}>
        {list.map((r, i) => (
          <li key={i} className="flex items-start gap-2">
            <label htmlFor={`${id}-${i}`} className="sr-only">{`${noun[0]!.toUpperCase()}${noun.slice(1)} ${i + 1}`}</label>
            <textarea
              id={`${id}-${i}`} className="field min-h-[44px] resize-y py-2 text-sm leading-snug [field-sizing:content]" rows={Math.max(1, Math.ceil(r.length / 42))} maxLength={limits.chars} value={r} dir="auto"
              onChange={(e) => set(i, e.target.value)} aria-invalid={!r.trim()}
            />
            <button
              type="button" className="btn btn-quiet btn-sm shrink-0 px-2" onClick={() => onChange(list.filter((_, j) => j !== i))}
              disabled={list.length <= 1} aria-label={`Delete ${noun} ${i + 1}`} title="Delete"
            >
              <Trash2 size={16} aria-hidden />
            </button>
          </li>
        ))}
      </ol>
      <button
        type="button" className="btn btn-secondary btn-sm mt-2" onClick={() => { onChange([...list, ""]); setFocusLast(true); }}
        disabled={list.length >= limits.rules}
      >
        <Plus size={16} aria-hidden /> Add a {noun}
      </button>
      {list.length >= limits.rules && <span className="ml-2 text-xs text-muted">{limits.rules} rules at most.</span>}
    </div>
  );
}

const MODES: { mode: SendMode; label: string; says: string }[] = [
  { mode: "auto", label: "Auto-send", says: "Follow-ups go out on their day without asking. You can still edit or cancel one before it goes. A lead marked for you to check always waits for approval." },
  { mode: "approval", label: "Require approval", says: "Each follow-up asks for your approval on its day, on its lead's card. Nothing goes out unapproved." },
];

function SendModeSwitch({ mode, busy, onChange }: { mode: SendMode; busy: boolean; onChange: (m: SendMode) => void }) {
  const id = useId();
  return (
    <div className="border-b border-line pb-5">
      <p id={`${id}-l`} className="text-sm font-semibold text-on-ink">Sending follow-ups</p>
      <div role="radiogroup" aria-labelledby={`${id}-l`} className="mt-2 inline-flex rounded-control border border-line-strong p-0.5">
        {MODES.map((m) => (
          <button
            key={m.mode} type="button" role="radio" aria-checked={mode === m.mode} disabled={busy}
            onClick={() => mode !== m.mode && onChange(m.mode)}
            onKeyDown={(e) => { if (e.key === "ArrowRight" || e.key === "ArrowLeft") { e.preventDefault(); onChange(m.mode === "auto" ? "approval" : "auto"); } }}
            tabIndex={mode === m.mode ? 0 : -1}
            className={`min-h-[40px] rounded-[calc(var(--radius-control,6px)-2px)] px-3 text-sm font-semibold transition-colors ${
              mode === m.mode ? "bg-amber text-ink" : "text-muted hover:text-on-ink"
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-sm text-muted">{MODES.find((m) => m.mode === mode)!.says}</p>
    </div>
  );
}
