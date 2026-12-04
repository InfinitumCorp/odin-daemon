/**
 * Machine-readable description of the ODIN° DAEMON HTTP contract: the API
 * version, the routes, the request limits and the exercises. It holds no world,
 * no caller identity and no secret, so it is safe to publish to anyone. A client
 * reads `apiVersion` first and refuses to talk to a major version it does not know.
 */
import { API_VERSION } from "./telemetry.ts";
import { KNOWN_EXERCISES } from "./exercise.ts";
import { MAX_COMMANDS_PER_REQUEST } from "./commands.ts";
import { AUDIT_MEMORY_LIMIT } from "./audit.ts";
import { RATE_RULES } from "./rate-limit.ts";

export const MAX_BODY_BYTES_CONTRACT = 16 * 1024;

export interface ContractRoute {
  method: "GET" | "POST";
  path: string;
  access: "public" | "commander" | "any-verified";
  summary: string;
}

export const CONTRACT_ROUTES: readonly ContractRoute[] = [
  { method: "GET", path: "/api/odin/health", access: "public", summary: "Liveness and the storage mode." },
  { method: "GET", path: "/api/odin/contract", access: "public", summary: "This description of the API." },
  { method: "GET", path: "/api/odin/picture", access: "public", summary: "The exercise picture for the caller's role." },
  { method: "POST", path: "/api/odin/step", access: "any-verified", summary: "Advance the clock with optional commands." },
  { method: "POST", path: "/api/odin/reset", access: "commander", summary: "Reset an exercise to a scenario and seed." },
  { method: "GET", path: "/api/odin/audit", access: "commander", summary: "Read a window of the hash-chained audit trail." },
  { method: "GET", path: "/api/odin/metrics", access: "commander", summary: "Per-isolate request counters." },
];

export interface ApiContract {
  service: "odin-daemon";
  apiVersion: number;
  /** Compatibility rule for clients: a change to any shape bumps apiVersion. */
  versioning: string;
  exercises: readonly string[];
  limits: {
    maxBodyBytes: number;
    maxCommandsPerRequest: number;
    maxAuditWindow: number;
    rateLimitsPerMinute: Record<string, number>;
  };
  routes: readonly ContractRoute[];
}

/** Build the contract from the same constants the server enforces, so it cannot drift from them. */
export function apiContract(): ApiContract {
  const rateLimitsPerMinute: Record<string, number> = {};
  for (const [klass, rule] of Object.entries(RATE_RULES)) {
    rateLimitsPerMinute[klass] = rule.limit;
  }
  return {
    service: "odin-daemon",
    apiVersion: API_VERSION,
    versioning:
      "apiVersion changes on any breaking change to a response or request shape. Additive fields do not bump it.",
    exercises: [...KNOWN_EXERCISES],
    limits: {
      maxBodyBytes: MAX_BODY_BYTES_CONTRACT,
      maxCommandsPerRequest: MAX_COMMANDS_PER_REQUEST,
      maxAuditWindow: AUDIT_MEMORY_LIMIT,
      rateLimitsPerMinute,
    },
    routes: CONTRACT_ROUTES,
  };
}
