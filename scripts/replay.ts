// Replays dead-lettered jobs: `pnpm replay <id>` for one, `pnpm replay --all` for every one not yet replayed.
import { closeDb } from "@lr/db";
import { closeQueue, replayDeadLetters } from "@lr/service";

const arg = process.argv[2];
if (!arg) { console.error("usage: pnpm replay <dead-letter id> | --all"); process.exit(2); }
const ids = await replayDeadLetters(arg === "--all" ? { all: true } : { id: arg });
console.log(ids.length ? `replayed ${ids.length}: ${ids.join(", ")}` : "nothing to replay");
await closeQueue();
await closeDb();
