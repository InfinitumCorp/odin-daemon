import { currentGeoNote, peerFromRequest } from "../geo/hook.server.ts";
import type { GeoNote } from "../geo/hook.ts";
import { type AuthOptions, identityFromRequest } from "./identity.server.ts";
import {
  asScenario,
  health,
  picture,
  resetExercise,
  stepExercise,
  type Actor,
} from "./service.server.ts";
import type { Command, Role, Roe } from "./types.ts";

const MAX_BODY_BYTES = 16 * 1024;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status });
}

function commandsOf(value: unknown): Command[] {
  if (!Array.isArray(value)) return [];
  const out: Command[] = [];
  for (const item of value.slice(0, 8)) {
    if (!item || typeof item !== "object") continue;
    const command = item as Command;
    if (
      (command.type === "approve" || command.type === "deny") &&
      typeof command.engagementId === "string"
    ) {
      out.push(command);
    } else if (command.type === "launch" && typeof command.assetId === "string") {
      out.push(command);
    } else if (command.type === "adopt" && typeof command.coaId === "string") {
      out.push(command);
    } else if (command.type === "roe" && (command.roe === "HOLD" || command.roe === "TIGHT")) {
      out.push({ type: "roe", roe: command.roe satisfies Roe });
    }
  }
  return out;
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
    json(geo ? { role, signedIn, ...body, geo } : { role, signedIn, ...body }, status);
  try {
    const identity = await identityFromRequest(request, auth);
    role = identity.role;
    signedIn = identity.subject !== null;
    const actor: Actor = { role: identity.role, subject: identity.subject };

    if (request.method === "GET" && (path === "health" || path === "")) {
      return send({ ...(await health()) });
    }
    if (request.method === "GET" && path === "picture") {
      const exercise = asScenario(url.searchParams.get("exercise"));
      const world = await picture(exercise);
      return send({ ok: true, role: actor.role, signedIn, exercise, world });
    }
    if (request.method === "GET" && path === "audit") {
      const { auditTrail } = await import("./audit.server.ts");
      const { verifyAuditChain } = await import("./audit.ts");
      const exercise = asScenario(url.searchParams.get("exercise"));
      const entries = await auditTrail(exercise, actor);
      const chainVerified = await verifyAuditChain(entries);
      // The trail is the newest window. `truncated` means older entries exist and were not returned.
      const truncated = (entries[0]?.seq ?? 1) > 1;
      return send({
        ok: true,
        role: actor.role,
        signedIn,
        exercise,
        chainVerified,
        truncated,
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

    if (path === "step") {
      const exercise = asScenario(body.exercise);
      const steps = Number.isFinite(body.steps) ? Math.floor(body.steps as number) : 1;
      const world = await stepExercise(exercise, actor, steps, commandsOf(body.commands));
      return send({ ok: true, role: actor.role, signedIn, exercise, world });
    }
    if (path === "reset") {
      const scenario = asScenario(body.scenario ?? body.exercise);
      const seed = Number.isFinite(body.seed) ? Math.floor(body.seed as number) : 1107;
      const world = await resetExercise(scenario, seed, actor);
      return send({ ok: true, role: actor.role, signedIn, exercise: scenario, world });
    }
    return send({ ok: false, error: "Not found." }, 404);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("Commander clearance")) {
      return send({ ok: false, error: message }, 403);
    }
    console.error("[odin] request failed", error);
    return send({ ok: false, error: "The exercise backend failed." }, 500);
  }
}
