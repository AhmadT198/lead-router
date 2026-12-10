// Two Redis primitives every worker shares.
//
// RollingLimiter: at most N calls in any rolling window, across all workers. HubSpot counts "100 requests per
// rolling 10 seconds", so a token bucket is the wrong tool: a full bucket plus a window of refill lets almost twice
// the limit through one window. This keeps a log of call times (a sorted set) and admits a call only if fewer than
// N happened in the last window. Time comes from Redis (TIME), so workers with skewed clocks agree.
//
// RedisLock: all-or-nothing locks on several keys (sorted by the caller, so two workers never deadlock).
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { LockBusy, type Lock, type TokenBucket } from "@lr/core";

const ROLLING = `
local key, limit, window = KEYS[1], tonumber(ARGV[1]), tonumber(ARGV[2])
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local n = redis.call('ZCARD', key)
if n < limit then
  redis.call('ZADD', key, now, now .. '-' .. ARGV[3])
  redis.call('PEXPIRE', key, window * 2)
  return {0, n + 1}
end
local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
return {tonumber(oldest[2]) + window - now + 1, n}
`;

export class RollingLimiter implements TokenBucket {
  constructor(private redis: Redis, private key: string, private limit: number, private windowMs: number, private onWait?: (ms: number) => void) {}
  /** Takes one slot (n is accepted for the port; HubSpot counts requests, not items). Waits as long as needed. */
  async take(): Promise<void> {
    for (;;) {
      const [waitMs] = (await this.redis.eval(ROLLING, 1, this.key, this.limit, this.windowMs, randomUUID())) as [number, number];
      if (waitMs <= 0) return;
      this.onWait?.(waitMs);
      await new Promise((r) => setTimeout(r, Math.min(waitMs + Math.random() * 20, 2000)));
    }
  }
  /** Calls in the current window (for the metrics gauge). */
  async used(): Promise<number> {
    const [s, us] = (await this.redis.time()) as unknown as [string | number, string | number];
    const now = Number(s) * 1000 + Math.floor(Number(us) / 1000);
    return this.redis.zcount(this.key, now - this.windowMs, "+inf");
  }
}

const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

export class RedisLock implements Lock {
  constructor(private redis: Redis) {}
  async acquire(keys: string[], o: { ttlMs?: number; waitMs?: number } = {}): Promise<() => Promise<void>> {
    const token = randomUUID();
    const ttl = o.ttlMs ?? 10_000;
    const until = Date.now() + (o.waitMs ?? 5_000);
    for (;;) {
      const held: string[] = [];
      for (const k of keys) {
        if ((await this.redis.set(k, token, "PX", ttl, "NX")) === "OK") held.push(k);
        else break;
      }
      if (held.length === keys.length) {
        return async () => { for (const k of held) await this.redis.eval(RELEASE, 1, k, token); };
      }
      for (const k of held) await this.redis.eval(RELEASE, 1, k, token); // all or nothing
      if (Date.now() > until) throw new LockBusy(`busy: ${keys.join(", ")}`);
      // Short, jittered: one hot key (the dedupe lock) is held ~10 ms, so a long sleep would cap throughput.
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 10));
    }
  }
}
