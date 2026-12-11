import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { currentToken } from "./cumulus-session.ts";
import {
  DEFAULT_SEED,
  parseResetInput,
  parseStepInput,
  type ResetInput,
  type StepInput,
} from "./rpc-input.ts";
import { checkRate, isolateLimits, type RequestClass } from "./rate-limit.ts";
import type { Role, ScenarioId, Trace, World } from "./types.ts";

/** The `role` field is accepted for old callers and ignored. Identity decides the role. */
interface ClientRole {
  role?: Role;
}

/**
 * Resolve the caller from the live request. Anonymous callers are observers.
 * The call counts against its request class, so the console functions have the
 * same limits as the HTTP route.
 */
async function actorFromRequest(
  cls: RequestClass,
): Promise<{ role: Role; subject: string | null }> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { identityFromRequest } = await import("./identity.server.ts");
  const request = getRequest();
  const identity = await identityFromRequest(request);
  const rate = checkRate(isolateLimits, cls, request, identity.subject);
  if (!rate.allowed) {
    throw new Error(`Too many requests. Wait ${rate.retryAfterSeconds} seconds and try again.`);
  }
  return { role: identity.role, subject: identity.subject };
}

/**
 * Sends the signed-in tab's Cumulus ID token as `Authorization: Bearer` on every
 * console call. Only the browser has the token; the server verifies it and
 * decides the role. With no token the call goes out anonymous (observer).
 */
const attachCumulusToken = createMiddleware({ type: "function" }).client(async ({ next }) => {
  const token =
    typeof window === "undefined"
      ? null
      : currentToken(window.sessionStorage, Math.floor(Date.now() / 1000));
  return next(token ? { headers: { authorization: `Bearer ${token}` } } : {});
});

/** Refuse a bad input before the handler runs: an error here changes nothing. */
function checked<T>(parsed: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

export const bootstrapSim = createServerFn({ method: "POST" })
  .middleware([attachCumulusToken])
  .validator((data: { scenario?: ScenarioId; seed?: number } & ClientRole): ResetInput =>
    checked(parseResetInput(data)),
  )
  .handler(async ({ data }): Promise<{ world: World; trace: Trace }> => {
    const started = performance.now();
    const { picture, resetExercise } = await import("./service.server.ts");
    // A bootstrap with a non-default seed may reset the exercise, so it counts as a write.
    const actor = await actorFromRequest(data.seed !== DEFAULT_SEED ? "write" : "read");
    const world =
      actor.role === "commander" && data.seed !== DEFAULT_SEED
        ? await resetExercise(data.scenario, data.seed, actor)
        : await picture(data.scenario);
    const { withGeoTrace } = await import("../geo/hook.server.ts");
    return {
      world,
      trace: await withGeoTrace({
        fn: "odin.picture",
        ms: performance.now() - started,
        bytesIn: 0,
        bytesOut: JSON.stringify(world).length,
      }),
    };
  });

export const resetSim = createServerFn({ method: "POST" })
  .middleware([attachCumulusToken])
  .validator((data: { scenario?: ScenarioId; seed?: number } & ClientRole): ResetInput =>
    checked(parseResetInput(data)),
  )
  .handler(async ({ data }): Promise<{ world: World; trace: Trace }> => {
    const started = performance.now();
    const { resetExercise } = await import("./service.server.ts");
    const actor = await actorFromRequest("write");
    const world = await resetExercise(data.scenario, data.seed, actor);
    const { withGeoTrace } = await import("../geo/hook.server.ts");
    return {
      world,
      trace: await withGeoTrace({
        fn: "odin.reset",
        ms: performance.now() - started,
        bytesIn: 0,
        bytesOut: JSON.stringify(world).length,
      }),
    };
  });

export const stepSim = createServerFn({ method: "POST" })
  .middleware([attachCumulusToken])
  .validator((data: { exercise?: ScenarioId; steps?: number; commands?: unknown } & ClientRole): StepInput =>
    checked(parseStepInput(data)),
  )
  .handler(async ({ data }): Promise<{ world: World; trace: Trace }> => {
    const started = performance.now();
    const { stepExercise } = await import("./service.server.ts");
    const actor = await actorFromRequest("write");
    const world = await stepExercise(data.exercise, actor, data.steps, data.commands);
    const { withGeoTrace } = await import("../geo/hook.server.ts");
    return {
      world,
      trace: await withGeoTrace({
        fn: "odin.step",
        ms: performance.now() - started,
        bytesIn: JSON.stringify(data.commands).length,
        bytesOut: JSON.stringify(world).length,
      }),
    };
  });

/** Who the server thinks the caller is. The console shows this, never a role it chose itself. */
export const whoamiSim = createServerFn({ method: "GET" })
  .middleware([attachCumulusToken])
  .handler(async (): Promise<{ role: Role; signedIn: boolean }> => {
    const actor = await actorFromRequest("read");
    return { role: actor.role, signedIn: actor.subject !== null };
  });
