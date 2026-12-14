// Two Redis primitives every worker shares.
//
// RollingLimiter: at most N calls in any rolling window, across all workers. HubSpot counts "100 requests per
// rolling 10 seconds", so a token bucket is the wrong tool: a full bucket plus a window of refill lets almost twice
// the limit through one window. This keeps a log of call times (a sorted set) and admits a call only if fewer than
// N happened in the last window. Time comes from Redis (TIME), so workers with skewed clocks agree.
//
// RedisLock: all-or-nothing locks on several keys (sorted by the caller, so two workers never deadlock).
//
// Both take a RedisLite, so the same code runs over TCP (ioredis: workers, compose, kind) or Upstash's REST API
// (Vercel functions, where only the shared database's REST endpoint is available).
import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";
import { Redis as UpstashRedis } from "@upstash/redis";
import { LockBusy, type Lock, type TokenBucket } from "@lr/core";

/** The few Redis commands Lead Router uses. */
export interface RedisLite {
  eval(script: string, keys: string[], args: (string | number)[]): Promise<unknown>;
  /** SET key value PX ttl NX: true when set. */
  setNx(key: string, value: string, ttlMs: number): Promise<boolean>;
  incrby(key: string, n: number): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  quit(): Promise<unknown>;
}

export function tcpRedis(r: Redis): RedisLite {
  return {
    eval: (script, keys, args) => r.eval(script, keys.length, ...keys, ...args),
    setNx: async (k, v, ttl) => (await r.set(k, v, "PX", ttl, "NX")) === "OK",
    incrby: (k, n) => r.incrby(k, n),
    expire: (k, s) => r.expire(k, s),
    get: (k) => r.get(k),
    quit: () => r.quit(),
  };
}

export function restRedis(url: string, token: string): RedisLite {
  // automaticDeserialization off: values come back as the strings that were stored, as over TCP.
  const r = new UpstashRedis({ url, token, automaticDeserialization: false, retry: { retries: 2 } });
  return {
    eval: (script, keys, args) => r.eval(script, keys, args.map(String)),
    setNx: async (k, v, ttl) => (await r.set(k, v, { px: ttl, nx: true })) === "OK",
    incrby: (k, n) => r.incrby(k, n),
    expire: (k, s) => r.expire(k, s),
    get: async (k) => { const v = await r.get<string>(k); return v === null || v === undefined ? null : String(v); },
    quit: async () => undefined,
  };
}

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

const USED = `
local t = redis.call('TIME')
local now = t[1] * 1000 + math.floor(t[2] / 1000)
return redis.call('ZCOUNT', KEYS[1], now - tonumber(ARGV[1]), '+inf')
`;

export class RollingLimiter implements TokenBucket {
  constructor(private redis: RedisLite, private key: string, private limit: number, private windowMs: number, private onWait?: (ms: number) => void) {}
  /** Takes one slot (n is accepted for the port; HubSpot counts requests, not items). Waits as long as needed. */
  async take(): Promise<void> {
    for (;;) {
      const [waitMs] = (await this.redis.eval(ROLLING, [this.key], [this.limit, this.windowMs, randomUUID()])) as [number, number];
      if (waitMs <= 0) return;
      this.onWait?.(waitMs);
      await new Promise((r) => setTimeout(r, Math.min(waitMs + Math.random() * 20, 2000)));
    }
  }
  /** Calls in the current window (for the metrics gauge). */
  async used(): Promise<number> {
    return Number(await this.redis.eval(USED, [this.key], [this.windowMs]));
  }
}

const RELEASE = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end`;

export class RedisLock implements Lock {
  constructor(private redis: RedisLite) {}
  async acquire(keys: string[], o: { ttlMs?: number; waitMs?: number } = {}): Promise<() => Promise<void>> {
    const token = randomUUID();
    const ttl = o.ttlMs ?? 10_000;
    const until = Date.now() + (o.waitMs ?? 5_000);
    for (;;) {
      const held: string[] = [];
      for (const k of keys) {
        if (await this.redis.setNx(k, token, ttl)) held.push(k);
        else break;
      }
      if (held.length === keys.length) {
        return async () => { for (const k of held) await this.redis.eval(RELEASE, [k], [token]); };
      }
      for (const k of held) await this.redis.eval(RELEASE, [k], [token]); // all or nothing
      if (Date.now() > until) throw new LockBusy(`busy: ${keys.join(", ")}`);
      // Short, jittered: one hot key (the dedupe lock) is held ~10 ms, so a long sleep would cap throughput.
      await new Promise((r) => setTimeout(r, 5 + Math.random() * 10));
    }
  }
}
