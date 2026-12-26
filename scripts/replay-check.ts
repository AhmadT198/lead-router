// Runs the safety net (packages/core/src/safety.ts) over the AI answers saved by a load run, without calling the AI
// or changing anything:  pnpm check:replay <run id>
import { checkReading, looksLikeSpam, type LeadExtraction } from "@lr/core";
import { closeDb, db } from "@lr/db";

const run = process.argv[2];
if (!run || !/^[a-z0-9]+$/.test(run)) { console.error("usage: pnpm check:replay <run id>"); process.exit(2); }
const url = new URL(process.env.DATABASE_URL ?? "");
url.pathname = `/leadrouter_${run}`;
process.env.DATABASE_URL = url.toString(); // before the first db() call, which opens the connection
const rows = await db().$queryRaw<{ body: string; name: string | null; email: string | null; phone: string | null; x: LeadExtraction }[]>`
  SELECT m.body, m."fromName" AS name, m."fromEmail" AS email, m."fromPhone" AS phone, l.extracted AS x
  FROM "Lead" l JOIN "InboundMessage" m ON m.id = l."messageId" WHERE l.extracted IS NOT NULL`;
let spam = 0, kept = 0, flagged = 0, looks = 0;
const notes = new Map<string, number>();
for (const r of rows) {
  const { reading, review } = checkReading({ body: r.body, from: { name: r.name ?? undefined, email: r.email ?? undefined, phone: r.phone ?? undefined } }, r.x);
  if (r.x.isSpam) { spam++; if (!reading.isSpam) kept++; }
  if (looksLikeSpam(r.body)) looks++;
  const other = review.filter((v) => v.kind !== "not-spam");
  if (other.length) flagged++;
  for (const v of other) notes.set(`${v.note} <- ${r.body.slice(0, 110)}`, (notes.get(`${v.note} <- ${r.body.slice(0, 110)}`) ?? 0) + 1);
}
console.log(`${rows.length} answers · called spam by the AI: ${spam} · kept by the check: ${kept} · messages the code alone would call spam: ${looks} · other notes on ${flagged}`);
for (const [n, c] of [...notes].slice(0, 25)) console.log(`${c} × ${n}`);
await closeDb();
