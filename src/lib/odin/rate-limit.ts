/**
 * Request rate limits for the ODIN° DAEMON backend.
 *
 * A fixed window per caller and per request class. Callers are keyed by their
 * verified Cumulus ID subject when they have one, else by the client address:
 * `cf-connecting-ip` (set by the Cloudflare edge, which overwrites any value a
 * client sends), else the address a reverse proxy in front of the Worker sets
 * (`x-real-ip`, then the first `x-forwarded-for` hop). A request with none of
 * these shares one "unidentified" bucket, so callers that cannot be told apart
 * cannot together exceed one caller's allowance.
 *
 * The counters live in one isolate. Cloudflare runs many isolates, so this is a
 * soft guard against a single caller hammering one isolate, not a global quota.
 * The global control is a Cloudflare rate-limiting rule, which needs a person
 * to set it in the dashboard.
 */

export type RequestClass = "read" | "audit" | "write";

export interface RateRule {
  limit: number;
  windowMs: number;
}

export type RateDecision = { allowed: true } | { allowed: false; retryAfterSeconds: number };

/** Defaults sized so one console tab (a step about every 800 ms) never trips them. */
export const RATE_RULES: Record<RequestClass, RateRule> = {
  read: { limit: 300, windowMs: 60_000 },
  audit: { limit: 60, windowMs: 60_000 },
  write: { limit: 180, windowMs: 60_000 },
};

/** Upper bound on tracked callers, so a flood of distinct addresses cannot grow memory without limit. */
export const MAX_TRACKED_CALLERS = 10_000;

interface Window {
  start: number;
  count: number;
}

export class RateLimiter {
  private readonly windows = new Map<string, Window>();
  private readonly rule: RateRule;
  private readonly now: () => number;
  private readonly maxKeys: number;

  constructor(rule: RateRule, now: () => number = Date.now, maxKeys: number = MAX_TRACKED_CALLERS) {
    this.rule = rule;
    this.now = now;
    this.maxKeys = maxKeys;
  }

  /** Count one request for `key` and say whether it is within the limit. */
  take(key: string): RateDecision {
    const t = this.now();
    let window = this.windows.get(key);
    if (!window || t - window.start >= this.rule.windowMs) {
      if (!window && this.windows.size >= this.maxKeys) this.evict(t);
      window = { start: t, count: 0 };
      // Re-insert so the map's insertion order tracks the newest windows first.
      this.windows.delete(key);
      this.windows.set(key, window);
    }
    window.count += 1;
    if (window.count <= this.rule.limit) return { allowed: true };
    const remainingMs = window.start + this.rule.windowMs - t;
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(remainingMs / 1000)) };
  }

  get size(): number {
    return this.windows.size;
  }

  /** Forget every caller. Used by tests and by nothing on the request path. */
  clear(): void {
    this.windows.clear();
  }

  /** Drop expired windows first, then the oldest ones if the map is still full. */
  private evict(t: number): void {
    for (const [key, window] of this.windows) {
      if (t - window.start >= this.rule.windowMs) this.windows.delete(key);
    }
    for (const key of this.windows.keys()) {
      if (this.windows.size < this.maxKeys) break;
      this.windows.delete(key);
    }
  }
}

export interface RouteLimits {
  read: RateLimiter;
  audit: RateLimiter;
  write: RateLimiter;
}

export function createRouteLimits(
  rules: Record<RequestClass, RateRule> = RATE_RULES,
  now: () => number = Date.now,
): RouteLimits {
  return {
    read: new RateLimiter(rules.read, now),
    audit: new RateLimiter(rules.audit, now),
    write: new RateLimiter(rules.write, now),
  };
}

/** The shared limits for this isolate. Tests pass their own `RouteLimits` instead. */
export const isolateLimits: RouteLimits = createRouteLimits();

/** Forget every counter in this isolate. Tests call it between cases so one case cannot use up another's allowance. */
export function resetIsolateLimits(limits: RouteLimits = isolateLimits): void {
  limits.read.clear();
  limits.audit.clear();
  limits.write.clear();
}

/** The bucket every caller without a subject or an address shares. */
export const UNIDENTIFIED_KEY = "unidentified";

/**
 * The caller key for a request. `subject` is the verified Cumulus ID subject, or
 * null for an anonymous caller. The edge address wins over a proxy header, and
 * a proxy header is read only when the edge header is absent. Never returns null.
 */
export function callerKey(request: Request, subject: string | null): string {
  if (subject) return `sub:${subject}`;
  const edge = request.headers.get("cf-connecting-ip")?.trim();
  if (edge) return `ip:${edge}`;
  const proxied =
    request.headers.get("x-real-ip")?.trim() ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (proxied) return `ip:${proxied}`;
  return UNIDENTIFIED_KEY;
}

/** Count the request against its class and its caller's window. */
export function checkRate(
  limits: RouteLimits,
  cls: RequestClass,
  request: Request,
  subject: string | null,
): RateDecision {
  return limits[cls].take(callerKey(request, subject));
}
