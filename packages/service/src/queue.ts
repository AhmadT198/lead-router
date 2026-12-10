// The queue this process uses, chosen by QUEUE_BACKEND. Same port, two adapters.
import type { Queue } from "@lr/core";
import { BullMqQueue, QStashQueue } from "@lr/adapters";
import { config } from "./config";

let q: (Queue & { close?: () => Promise<void> }) | undefined;
export function queue(): Queue & { close?: () => Promise<void> } {
  if (q) return q;
  const c = config();
  if (c.QUEUE_BACKEND === "qstash") {
    return (q = new QStashQueue({ url: c.QSTASH_URL, token: c.QSTASH_TOKEN, publicBaseUrl: c.PUBLIC_BASE_URL, retries: c.QSTASH_RETRIES }));
  }
  return (q = new BullMqQueue({ redisUrl: c.REDIS_URL, prefix: c.REDIS_PREFIX, attempts: c.JOB_ATTEMPTS }));
}
export async function closeQueue() {
  await q?.close?.();
  q = undefined;
}
