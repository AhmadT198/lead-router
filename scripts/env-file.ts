// Sets one KEY=value in the root .env (mode 600), replacing an existing line. Never prints the value.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

export const ENV = new URL("../.env", import.meta.url).pathname;
export function setEnv(key: string, value: string) {
  if (/[\r\n]/.test(value)) throw new Error(`${key}: value has a newline`);
  const lines = existsSync(ENV) ? readFileSync(ENV, "utf8").split("\n") : [];
  const i = lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) lines[i] = `${key}=${value}`;
  else lines.push(`${key}=${value}`);
  writeFileSync(ENV, lines.join("\n").replace(/\n*$/, "\n"), { mode: 0o600 });
  console.log(`saved: ${key} (in .env, value not shown)`);
}
