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

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return null;
  const text = await request.text();
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return null;
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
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
      return send({ ok: true, role: actor.role, signedIn, exercise, chainVerified, entries });
    }
    if (request.method !== "POST") return send({ ok: false, error: "Not found." }, 404);

    const body = await readBody(request);
    if (body === null) return send({ ok: false, error: "Request body too large." }, 413);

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
