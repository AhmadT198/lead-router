// The queue this process uses, chosen by QUEUE_BACKEND. Same port, two adapters (QStash arrives in milestone 5).
import type { Queue } from "@lr/core";
import { BullMqQueue } from "@lr/adapters";
import { config } from "./config";

let q: (Queue & { close?: () => Promise<void> }) | undefined;
export function queue(): Queue & { close?: () => Promise<void> } {
  if (q) return q;
  const c = config();
  if (c.QUEUE_BACKEND === "qstash") throw new Error("QUEUE_BACKEND=qstash is not wired yet (milestone 5)");
  return (q = new BullMqQueue({ redisUrl: c.REDIS_URL, prefix: c.REDIS_PREFIX, attempts: c.JOB_ATTEMPTS }));
}
export async function closeQueue() {
  await q?.close?.();
  q = undefined;
}
