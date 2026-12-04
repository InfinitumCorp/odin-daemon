import { currentGeoNote, peerFromRequest } from "../geo/hook.server.ts";
import type { GeoNote } from "../geo/hook.ts";
import { type AuthOptions, identityFromRequest } from "./identity.server.ts";
import { requestedExercise, UNKNOWN_EXERCISE_MESSAGE } from "./exercise.ts";
import {
  NOT_READ_MESSAGE,
  NOT_SAVED_MESSAGE,
  health,
  picture,
  resetExercise,
  stepExercise,
  type Actor,
} from "./service.server.ts";
import { parseResetInput, parseStepInput } from "./rpc-input.ts";
import { AUDIT_MEMORY_LIMIT } from "./audit.ts";
import type { Role } from "./types.ts";
import { checkRate, isolateLimits, type RequestClass, type RouteLimits } from "./rate-limit.ts";
import { API_VERSION, logEvent, metricsSnapshot, recordRequest } from "./telemetry.ts";
import { apiContract, MAX_BODY_BYTES_CONTRACT } from "./api-contract.ts";

const MAX_BODY_BYTES = MAX_BODY_BYTES_CONTRACT;
const UNKNOWN_EXERCISE = UNKNOWN_EXERCISE_MESSAGE;

/**
 * Every response carries the caller's role, so none may be stored by a shared
 * cache and served to someone with a different token. `Vary` makes that explicit.
 */
function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-odin-api-version": String(API_VERSION),
      vary: "Authorization",
      "x-content-type-options": "nosniff",
      // JSON is never a page: refuse framing, keep the URL out of Referer, and
      // let only this origin read it from a cross-origin page.
      "x-frame-options": "DENY",
      "referrer-policy": "no-referrer",
      "cross-origin-resource-policy": "same-origin",
      ...extra,
    },
  });
}

/** Which limit a request counts against. Writes and audit reads have their own, tighter ones. */
export function requestClass(method: string, path: string): RequestClass {
  if (method === "GET" && path === "audit") return "audit";
  if (method === "POST" && (path === "step" || path === "reset")) return "write";
  return "read";
}

const BAD_AUDIT_PAGE =
  "`before` must be a sequence number above 0 and `limit` a whole number from 1 to 200.";

/**
 * Paging for the audit trail. `before` is an exclusive sequence number and
 * `limit` is 1 to AUDIT_MEMORY_LIMIT. Absent values mean the newest window at
 * full size. Anything else is refused, so a typo cannot silently change the window.
 */
export function auditPage(url: URL): { before?: number; limit?: number } | null {
  const page: { before?: number; limit?: number } = {};
  const before = url.searchParams.get("before");
  if (before !== null) {
    if (!/^[1-9]\d{0,15}$/.test(before)) return null;
    page.before = Number(before);
  }
  const limit = url.searchParams.get("limit");
  if (limit !== null) {
    if (!/^[1-9]\d{0,2}$/.test(limit) || Number(limit) > AUDIT_MEMORY_LIMIT) return null;
    page.limit = Number(limit);
  }
  return page;
}

type BodyResult = { body: Record<string, unknown> } | { status: 400 | 413 };

/**
 * Read at most MAX_BODY_BYTES. A declared length over the cap is refused
 * before any byte is read. An undeclared or chunked body is read as a stream
 * and cut off the moment it passes the cap, so memory stays bounded.
 * An empty body is an empty object. Anything else that is not a JSON object is
 * refused with 400, so a garbled command never reads as "step, no commands".
 */
async function readBody(request: Request): Promise<BodyResult> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return { status: 413 };
  const bytes = await readCapped(request.body, MAX_BODY_BYTES);
  if (bytes === null) return { status: 413 };
  const text = new TextDecoder().decode(bytes);
  if (!text.trim()) return { body: {} };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { body: parsed as Record<string, unknown> };
    }
  } catch {
    // fall through to the refusal below
  }
  return { status: 400 };
}

/** Concatenate a body stream up to `limit` bytes; null once it would exceed the limit. */
export async function readCapped(
  stream: ReadableStream<Uint8Array> | null,
  limit: number,
): Promise<Uint8Array | null> {
  if (!stream) return new Uint8Array(0);
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * HTTP contract. The body never contains a world, and it never contains a
 * role: the role comes from the verified Cumulus ID token (see identity.ts).
 * A `role` field in the body or query is ignored.
 */
export async function handleDaemonRequest(
  request: Request,
  splat: string,
  auth: AuthOptions = {},
  limits: RouteLimits = isolateLimits,
): Promise<Response> {
  const response = await routeDaemonRequest(request, splat, auth, limits);
  const path = splat.replace(/^\/+|\/+$/g, "");
  recordRequest(requestClass(request.method, path), response.status);
  return response;
}

async function routeDaemonRequest(
  request: Request,
  splat: string,
  auth: AuthOptions,
  limits: RouteLimits,
): Promise<Response> {
  const path = splat.replace(/^\/+|\/+$/g, "");
  const url = new URL(request.url);
  let geo: GeoNote | null = null;
  try {
    geo = await currentGeoNote(peerFromRequest(request));
  } catch {
    geo = null;
  }
  let role: Role = "observer";
  let signedIn = false;
  const send = (body: object, status = 200) =>
    json(
      geo
        ? { apiVersion: API_VERSION, role, signedIn, ...body, geo }
        : { apiVersion: API_VERSION, role, signedIn, ...body },
      status,
    );
  try {
    const identity = await identityFromRequest(request, auth);
    role = identity.role;
    signedIn = identity.subject !== null;
    const actor: Actor = { role: identity.role, subject: identity.subject };

    // Refused before any body is read or any state is touched, so a flood costs little.
    const rate = checkRate(limits, requestClass(request.method, path), request, identity.subject);
    if (!rate.allowed) {
      logEvent("rate_limited", { requestClass: requestClass(request.method, path), status: 429, role });
      return json(
        { ok: false, role, signedIn, error: "Too many requests. Wait and try again." },
        429,
        { "retry-after": String(rate.retryAfterSeconds) },
      );
    }

    if (request.method === "GET" && (path === "health" || path === "")) {
      return send({ ...(await health()) });
    }
    if (request.method === "GET" && path === "contract") {
      return send({ ok: true, contract: apiContract() });
    }
    if (request.method === "GET" && path === "metrics") {
      if (actor.role !== "commander") {
        logEvent("request_refused", { requestClass: "read", status: 403, role });
        return send({ ok: false, error: "Commander clearance is required to read metrics." }, 403);
      }
      return send({ ok: true, metrics: metricsSnapshot() });
    }
    if (request.method === "GET" && path === "picture") {
      const exercise = requestedExercise(url.searchParams.get("exercise"), "hearth");
      if (!exercise) return send({ ok: false, error: UNKNOWN_EXERCISE }, 400);
      const world = await picture(exercise);
      return send({ ok: true, role: actor.role, signedIn, exercise, world });
    }
    if (request.method === "GET" && path === "audit") {
      const { auditTrail } = await import("./audit.server.ts");
      const { verifyAuditChain } = await import("./audit.ts");
      const exercise = requestedExercise(url.searchParams.get("exercise"), "hearth");
      if (!exercise) return send({ ok: false, error: UNKNOWN_EXERCISE }, 400);
      const page = auditPage(url);
      if (!page) return send({ ok: false, error: BAD_AUDIT_PAGE }, 400);
      const entries = await auditTrail(exercise, actor, page);
      const chainVerified = await verifyAuditChain(entries);
      // `truncated` means older entries exist below this window. `nextBefore` is the
      // value to pass as `before` to read the next older window.
      const oldest = entries[0]?.seq ?? 1;
      const truncated = oldest > 1;
      return send({
        ok: true,
        role: actor.role,
        signedIn,
        exercise,
        chainVerified,
        truncated,
        nextBefore: truncated ? oldest : null,
        entries,
      });
    }
    if (request.method !== "POST") return send({ ok: false, error: "Not found." }, 404);

    const read = await readBody(request);
    if (!("body" in read)) {
      return read.status === 413
        ? send({ ok: false, error: "Request body too large." }, 413)
        : send({ ok: false, error: "Request body must be a JSON object." }, 400);
    }
    const body = read.body;

    // Step and reset inputs are parsed by the same rules the console uses (rpc-input.ts),
    // so a refused input is refused the same way on both paths and changes nothing.
    if (path === "step") {
      const parsed = parseStepInput(body);
      if (!parsed.ok) return send({ ok: false, error: parsed.error }, 400);
      const { exercise, steps, commands } = parsed.value;
      const world = await stepExercise(exercise, actor, steps, commands);
      return send({ ok: true, role: actor.role, signedIn, exercise, world });
    }
    if (path === "reset") {
      const parsed = parseResetInput(body);
      if (!parsed.ok) return send({ ok: false, error: parsed.error }, 400);
      const { scenario, seed } = parsed.value;
      const world = await resetExercise(scenario, seed, actor);
      return send({ ok: true, role: actor.role, signedIn, exercise: scenario, world });
    }
    return send({ ok: false, error: "Not found." }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("Commander clearance")) {
      logEvent("request_refused", { status: 403, role });
      return send({ ok: false, error: message }, 403);
    }
    // A refused save is the one failure the caller can act on: retry later. The
    // message says the picture did not change, so the client need not guess.
    if (message === NOT_SAVED_MESSAGE || message === NOT_READ_MESSAGE) {
      logEvent("save_refused", { status: 503, role });
      return send({ ok: false, error: message }, 503);
    }
    logEvent("request_failed", { status: 500, role });
    console.error("[odin] request failed", error);
    return send({ ok: false, error: "The exercise backend failed." }, 500);
  }
}
