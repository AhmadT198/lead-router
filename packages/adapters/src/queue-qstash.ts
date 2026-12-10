// The serverless queue: each job is an HTTP callback that QStash delivers (and retries) to
// PUBLIC_BASE_URL/api/jobs/<name>, signed so the route can tell it came from QStash. Same Queue port as BullMQ.
import { Client, Receiver } from "@upstash/qstash";
import type { EnqueueOptions, JobName, Queue } from "@lr/core";

export type QStashOptions = { url: string; token: string; publicBaseUrl: string; retries: number };

export class QStashQueue implements Queue {
  private client: Client;
  constructor(private o: QStashOptions) {
    this.client = new Client({ baseUrl: o.url, token: o.token });
  }
  async enqueue<T extends object>(name: JobName, payload: T, opts: EnqueueOptions) {
    // A redelivery gets a suffix that changes every 30 s, so the sweeper can re-send while one copy stays the rule.
    const id = opts.redelivery ? `${opts.dedupeId}-r${Math.floor(Date.now() / 30_000)}` : opts.dedupeId;
    await this.client.publishJSON({
      url: `${this.o.publicBaseUrl}/api/jobs/${name}`,
      body: payload,
      deduplicationId: id,
      delay: opts.delayMs && opts.delayMs > 0 ? Math.ceil(opts.delayMs / 1000) : undefined,
      retries: this.o.retries,
      retryDelay: "pow(2, retried) * 4000", // 4 s, 8 s, …: longer than a held lock, so a retry finds it free
      timeout: 60,
    });
  }
}

export type SigningKeys = { current: string; next: string };
/** Checks a QStash callback. `url` is the URL QStash was asked to call (PUBLIC_BASE_URL/...), not req.url. */
export async function verifyQStash(keys: SigningKeys, signature: string | null, body: string, url: string): Promise<boolean> {
  if (!signature || !keys.current) return false;
  try {
    return await new Receiver({ currentSigningKey: keys.current, nextSigningKey: keys.next }).verify({ signature, body, url });
  } catch {
    return false;
  }
}
