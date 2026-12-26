// The "Not spam" button for leads that aren't on a demo board. Lists what was filtered, or puts one back on the route:
//   pnpm not-spam            the newest 50 filtered messages, with their lead ids
//   pnpm not-spam <lead id>  that person gets a contact, a HubSpot record and follow-ups after all
import { closeDb, db } from "@lr/db";
import { closeDeps, closeQueue, releaseSpam } from "@lr/service";

const id = process.argv[2];
if (id) {
  const r = /^[0-9a-f-]{36}$/i.test(id) ? await releaseSpam("", id) : null;
  console.log(r ? `released: message ${r.messageId} is queued again` : "no filtered lead with that id");
  if (!r) process.exitCode = 1;
} else {
  const rows = await db().lead.findMany({ where: { sandboxId: "", tier: "spam" }, orderBy: { createdAt: "desc" }, take: 50, include: { message: true } });
  for (const l of rows) console.log(`${l.id}  ${l.message.receivedAt.toISOString()}  ${l.message.fromName ?? l.message.fromEmail ?? l.message.fromPhone ?? "?"}: ${l.message.body.slice(0, 100)}`);
  if (!rows.length) console.log("nothing is filtered as spam");
}
await closeDeps();
await closeQueue();
await closeDb();
