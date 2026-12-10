// Builds .env from .env.example, copying the shared keys from the sibling demos' env files.
// It never prints a value: only which names were copied or not found. Run: pnpm env:bootstrap [--force]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const demos = join(root, "..");
const SOURCES: Record<string, string[]> = {
  "ask-your-data/.env": ["GOOGLE_API_KEY", "NVIDIA_API_KEY", "OPENROUTER_API_KEY"],
  "ops-agent/.env.prod": ["SLACK_BOT_TOKEN", "SLACK_SIGNING_SECRET", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"],
};

function parse(file: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(file)) return out;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) out.set(m[1]!, m[2]!.replace(/\s+#.*$/, "").trim().replace(/^"(.*)"$/, "$1"));
  }
  return out;
}

const target = join(root, ".env");
if (existsSync(target) && !process.argv.includes("--force")) {
  console.log(".env already exists; run with --force to rebuild it (keys are copied again).");
  process.exit(0);
}
const copied = new Map<string, string>();
for (const [rel, names] of Object.entries(SOURCES)) {
  const vals = parse(join(demos, rel));
  for (const n of names) {
    const v = vals.get(n);
    if (v) { copied.set(n, v); console.log(`copied: ${n} (from ${rel})`); }
    else console.log(`not found: ${n} (in ${rel})`);
  }
}
const lines = readFileSync(join(root, ".env.example"), "utf8").split("\n").map((line) => {
  const m = line.match(/^([A-Z0-9_]+)=/);
  return m && copied.has(m[1]!) ? `${m[1]}=${copied.get(m[1]!)}` : line;
});
writeFileSync(target, lines.join("\n"), { mode: 0o600 });
console.log(`wrote .env (${copied.size} keys copied, values not shown)`);
