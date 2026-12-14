// Read-only: what the target database already has (schemas, extensions). Reads the URL from an env file given as
// argv[2] and the variable name argv[3]; prints results only, never the URL.
import { readFileSync } from "node:fs";
import pg from "pg";

const CA = readFileSync(new URL("../supabase-root-2021.pem", import.meta.url), "utf8");
const [file, name] = process.argv.slice(2);
const line = readFileSync(file, "utf8").split("\n").find((l) => l.startsWith(`${name}=`));
if (!line) throw new Error(`${name} not found in ${file}`);
const url = line.slice(name.length + 1).trim().replace(/^["']|["']$/g, "");
// Supabase: verify against its pinned root (see src/tls.ts). sslmode in the string would override this, so it goes.
const u = new URL(url);
u.searchParams.delete("sslmode");
const c = new pg.Client({ connectionString: u.toString(), ssl: { ca: CA, rejectUnauthorized: true } });
await c.connect();
await c.query("SET default_transaction_read_only = on");
const q = async (sql) => (await c.query(sql)).rows;
console.log("version:", (await q("select current_setting('server_version') v"))[0].v);
console.log("extensions:", (await q("select e.extname, n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace order by 1")).map((r) => `${r.extname}@${r.nspname}`).join(", "));
console.log("schemas:", (await q("select nspname from pg_namespace where nspname not like 'pg_%' and nspname <> 'information_schema' order by 1")).map((r) => r.nspname).join(", "));
console.log("pg_trgm available:", (await q("select count(*)::int n from pg_available_extensions where name = 'pg_trgm'"))[0].n === 1);
await c.end();
