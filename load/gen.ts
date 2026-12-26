// Writes a load run's requests, ready to post as they are (WhatsApp ones already signed), plus what the run must
// end with. k6 only replays the file, so the numbers verify.ts checks are known before the run starts.
//
//   tsx load/gen.ts --run <id> --people 847 --resends 61 --cross 92
//
// - people:  distinct fake people, one first message each, spread over the three channels
// - resends: an exact copy of an earlier request (same message id): must be stored once, processed once
// - cross:   a person who wrote on WhatsApp writes again through the form (email + the same phone): same contact
// Everyone gets their own email domain, so no two generated people can fuzzy-match each other.
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { signWhatsapp, toWire, type Channel } from "@lr/core";

const { values: a } = parseArgs({
  options: {
    run: { type: "string" }, people: { type: "string", default: "847" }, resends: { type: "string", default: "61" },
    cross: { type: "string", default: "92" }, out: { type: "string", default: "load/out" }, seed: { type: "string", default: "7" },
    // For a run against the real HubSpot: people no earlier run used, at addresses it accepts (it refuses .example).
    real: { type: "boolean", default: false },
  },
});
const run = a.run ?? `l${Date.now().toString(36)}`;
const people = Number(a.people), resends = Number(a.resends), cross = Number(a.cross);
const SECRET = process.env.WHATSAPP_APP_SECRET ?? "local-only-whatsapp-secret-change-me";
const TOKEN = process.env.INTAKE_TOKEN ?? "";

// A small seeded PRNG, so the same arguments give the same file.
let s = Number(a.seed) >>> 0;
const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);

const FIRST = ["Ava", "Ben", "Chloe", "Dev", "Elif", "Farah", "Gus", "Hana", "Ivan", "Jade", "Kofi", "Lina", "Milo", "Nora", "Omar", "Pia", "Quinn", "Rosa", "Sami", "Tara", "Umar", "Vera", "Wes", "Xena", "Yusuf", "Zoe", "Amir", "Bea", "Cyrus", "Dina", "Emil", "Faye", "Gio", "Hugo", "Iris", "Jon", "Kira", "Leo", "Maya", "Nico"];
const LAST = ["Abbott", "Bishop", "Castro", "Doyle", "Ekman", "Fischer", "Grant", "Haddad", "Ito", "Jansen", "Kaur", "Larsen", "Moreau", "Novak", "Okafor", "Patel", "Quist", "Rossi", "Sato", "Tanaka", "Ueda", "Varga", "Weber", "Xu", "Yilmaz", "Zane", "Arden", "Brandt", "Cole", "Dunn", "Ervin", "Frost", "Gale", "Hale", "Irwin", "Joyce", "Kerr", "Lowe", "Marsh", "Nash"];
const NEEDS = ["a booking website for our clinic", "an online shop for handmade candles", "a new logo and brand kit", "a landing page for a product launch", "a members area for our gym", "a redesign of our bakery's site"];

type Req = { id: string; path: string; headers: Record<string, string>; body: string; kind: "first" | "resend" | "cross" };
const reqs: Req[] = [];
let ext = 0;

function request(channel: Channel, from: { name: string; email?: string; phone?: string }, body: string, kind: Req["kind"]): Req {
  const m = { channel, externalId: `${run}-${++ext}`, from, body, receivedAt: new Date().toISOString() };
  const raw = JSON.stringify(toWire(m));
  const headers: Record<string, string> = { "content-type": "application/json", "x-lr-sandbox": run };
  if (channel === "whatsapp") headers["x-hub-signature-256"] = signWhatsapp(raw, SECRET);
  if (channel === "email" && TOKEN) headers.authorization = `Bearer ${TOKEN}`;
  return { id: m.externalId, path: `/api/intake/${channel}`, headers, body: raw, kind };
}

const area = a.real ? 210 + (Math.floor(Date.now() / 60_000) % 78) * 10 : 200; // ten area codes per run
const persons = Array.from({ length: people }, (_, i) => {
  const name = `${FIRST[i % FIRST.length]} ${LAST[Math.floor(i / FIRST.length) % LAST.length]}`;
  const slug = `p${String(i).padStart(4, "0")}`;
  // Fictional North American numbers: area code, then 555-01NN (possible, never assigned).
  const phone = `+1${area + Math.floor(i / 100)}55501${String(i % 100).padStart(2, "0")}`;
  const channel: Channel = (["form", "whatsapp", "email"] as const)[i % 3]!;
  // Tiers from the mock model's rules: urgent + budget -> hot, budget -> warm, neither -> cold.
  const need = NEEDS[i % NEEDS.length]!;
  const body = i % 5 === 0 ? `Hi, we urgently need ${need}, budget $${3 + (i % 7)}k, can you start ASAP?`
    : i % 2 === 0 ? `Hello, looking for ${need}. Our budget is about $${2 + (i % 5)}k.` : `Hi, I'd like a quote for ${need}.`;
  return { name, email: a.real ? `${slug}@${slug}.${run}.example.com` : `${slug}@${slug}-studio.example`, phone, channel, body };
});

for (const p of persons) {
  reqs.push(p.channel === "whatsapp" ? request("whatsapp", { name: p.name, phone: p.phone }, p.body, "first")
    : p.channel === "email" ? request("email", { name: p.name, email: p.email }, p.body, "first")
    : request("form", { name: p.name, email: p.email, phone: p.phone }, p.body, "first"));
}
// Cross-channel: WhatsApp people write again through the form with their email and the same phone.
const whatsappPeople = persons.filter((p) => p.channel === "whatsapp");
if (cross > whatsappPeople.length) throw new Error(`--cross ${cross} is more than the ${whatsappPeople.length} WhatsApp people`);
for (const p of whatsappPeople.slice(0, cross)) {
  reqs.push(request("form", { name: p.name, email: p.email, phone: p.phone }, `Following up on my WhatsApp message: ${p.body}`, "cross"));
}
// Resends: exact copies of random earlier requests (same body, same signature, same message id).
const originals = [...reqs];
for (let i = 0; i < resends; i++) reqs.push({ ...originals[Math.floor(rnd() * originals.length)]!, kind: "resend" });
// Shuffle: a copy may even arrive before its original; either order must give one message.
for (let i = reqs.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [reqs[i], reqs[j]] = [reqs[j]!, reqs[i]!]; }

const uniqueMessages = new Set(reqs.map((r) => r.id)).size;
const expected = {
  run, requests: reqs.length, uniqueMessages, contacts: people, resends, cross,
};
const dir = `${a.out}/${run}`;
mkdirSync(dir, { recursive: true });
writeFileSync(`${dir}/requests.json`, JSON.stringify(reqs));
writeFileSync(`${dir}/expected.json`, JSON.stringify(expected, null, 2));
console.log(JSON.stringify(expected));
