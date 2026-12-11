"use client";
import { useCallback, useEffect, useId, useState } from "react";
import { RotateCw } from "lucide-react";

type Summary = {
  ok: boolean; error?: string; since: string; channels: Record<string, number>; tiers: Record<string, number>;
  hotRate: number | null; medianLeadMs: number | null; leadsTimed: number;
  deadLetters: { id: string; jobName: string; error: string; attempts: number; failedAt: string; replayedAt: string | null }[];
};
const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const post = (path: string, body: unknown) => fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

export function AdminLogin() {
  const id = useId();
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const r = await post("/api/admin/login", { token }).catch(() => null);
    if (r?.ok) location.reload();
    else setError(r ? "That token isn't right." : "The server didn't answer. Try again.");
  }
  return (
    <form onSubmit={submit} className="card max-w-[420px] space-y-3 p-5">
      <h2 className="text-lg font-semibold">Sign in</h2>
      <div>
        <label className="label" htmlFor={id}>Admin token</label>
        <input id={id} className="field" type="password" autoComplete="current-password" value={token} onChange={(e) => setToken(e.target.value)}
          aria-invalid={!!error} aria-describedby={error ? `${id}-e` : undefined} />
        {error && <p id={`${id}-e`} role="alert" className="mt-1 text-sm text-danger">{error}</p>}
      </div>
      <button className="btn btn-primary" type="submit">Open the admin</button>
    </form>
  );
}

export function AdminPanel() {
  const [s, setS] = useState<Summary | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const load = useCallback(async () => {
    const r = await fetch("/api/admin/summary", { cache: "no-store" }).catch(() => null);
    if (!r) { setNotice("Can't reach the server."); return; }
    setS((await r.json()) as Summary);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function replay(body: { id: string } | { all: true }) {
    setBusy(true);
    const r = await post("/api/admin/replay", body).then((x) => x.json() as Promise<{ ok: boolean; replayed?: string[]; error?: string }>).catch(() => null);
    setBusy(false);
    setNotice(!r ? "Can't reach the server." : r.ok ? `Replayed ${r.replayed!.length}. They're back in the queue.` : r.error ?? "Replay failed.");
    await load();
  }

  if (!s) return <div className="card h-40 animate-pulse bg-surface-2" aria-hidden />;
  if (!s.ok) return <p role="alert" className="text-danger">{s.error}</p>;
  const open = s.deadLetters.filter((d) => !d.replayedAt);
  const total = Object.values(s.channels).reduce((a, b) => a + b, 0);
  const stats: [string, string][] = [
    ["Messages", total.toLocaleString("en-US")],
    ...(["whatsapp", "form", "email"] as const).map((c): [string, string] => [c === "form" ? "Web form" : c === "whatsapp" ? "WhatsApp" : "Email", (s.channels[c] ?? 0).toLocaleString("en-US")]),
    ["Hot leads", s.hotRate === null ? "None yet" : `${Math.round(s.hotRate * 100)}% of scored`],
    ["Median lead time", s.medianLeadMs === null ? "None yet" : s.medianLeadMs < 1000 ? `${s.medianLeadMs} ms` : `${(s.medianLeadMs / 1000).toFixed(1)} s`],
  ];

  return (
    <div className="space-y-10">
      <section aria-labelledby="dl-h">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <h2 id="dl-h" className="text-xl font-semibold">Dead letters ({open.length} waiting)</h2>
          <button type="button" className="btn btn-secondary btn-sm" disabled={busy || !open.length} onClick={() => replay({ all: true })}>
            <RotateCw size={16} aria-hidden /> Replay all
          </button>
        </div>
        <p aria-live="polite" className="mt-2 min-h-[1.25rem] text-sm text-accent-text">{notice}</p>
        {s.deadLetters.length === 0 ? (
          <p className="card mt-2 p-5 text-sm text-muted">No dead letters. Every job finished or is still retrying.</p>
        ) : (
          <ul className="mt-2 space-y-3">
            {s.deadLetters.map((d) => (
              <li key={d.id} className="card flex flex-wrap items-start justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium">{d.jobName} <span className="tabular font-normal text-faint">· {d.attempts} attempts · {when.format(new Date(d.failedAt))}</span></p>
                  <p className="mono mt-1 break-words text-muted">{d.error}</p>
                </div>
                {d.replayedAt
                  ? <span className="chip bg-surface-2 text-muted">Replayed {when.format(new Date(d.replayedAt))}</span>
                  : <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => replay({ id: d.id })}>Replay</button>}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="ct-h">
        <h2 id="ct-h" className="text-xl font-semibold">Last 7 days</h2>
        <p className="mt-1 text-sm text-muted">Every message, demo boards included.</p>
        <dl className="tabular mt-4 grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3">
          {stats.map(([k, v]) => (
            <div key={k} className="border-t border-line pt-2">
              <dt className="text-sm text-muted">{k}</dt>
              <dd className="text-lg font-semibold">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
