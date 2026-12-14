// Migrates a remote Postgres (Supabase) into schema lead_router: `node scripts/migrate-remote.mjs <env file> <VAR>`.
// The URL is read from the file and never printed. TLS is verified against Supabase's pinned root, both here and in
// Prisma's migration engine (sslcert + sslaccept=strict).
//   1. pg_trgm in schema "extensions" (Supabase's place for extensions), if missing
//   2. prisma migrate deploy, with the schema set to lead_router
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";

const [file, name] = process.argv.slice(2);
const line = readFileSync(file, "utf8").split("\n").find((l) => l.startsWith(`${name}=`));
if (!line) throw new Error(`${name} not found in ${file}`);
const raw = new URL(line.slice(name.length + 1).trim().replace(/^["']|["']$/g, ""));
if (!raw.hostname.endsWith(".supabase.com")) throw new Error("expected a Supabase host");
const caPath = fileURLToPath(new URL("../supabase-root-2021.pem", import.meta.url));
const CA = readFileSync(caPath, "utf8");

const forPg = new URL(raw);
forPg.searchParams.delete("sslmode");
const c = new pg.Client({ connectionString: forPg.toString(), ssl: { ca: CA, rejectUnauthorized: true } });
await c.connect();
await c.query("CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA extensions");
const ext = (await c.query("select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_trgm'")).rows[0];
console.log(`pg_trgm in schema: ${ext?.nspname}`);
await c.end();

const forPrisma = new URL(raw);
for (const k of ["sslmode", "schema", "sslcert", "sslaccept"]) forPrisma.searchParams.delete(k);
forPrisma.searchParams.set("schema", "lead_router");
forPrisma.searchParams.set("sslmode", "require");
forPrisma.searchParams.set("sslcert", caPath);
forPrisma.searchParams.set("sslaccept", "strict");
const r = spawnSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
  cwd: fileURLToPath(new URL("..", import.meta.url)),
  env: { ...process.env, DATABASE_URL_DIRECT: forPrisma.toString(), DATABASE_URL: forPrisma.toString() },
  encoding: "utf8",
});
const scrub = (s) => (s ?? "").replace(/postgres(ql)?:\/\/\S+/g, "<url>");
console.log(scrub(r.stdout));
if (r.status !== 0) { console.error(scrub(r.stderr)); process.exit(1); }
