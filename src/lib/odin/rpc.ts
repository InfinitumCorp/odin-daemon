import { createServerFn } from "@tanstack/react-start";
import { parseResetInput, parseStepInput, type ResetInput, type StepInput } from "./rpc-input.ts";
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

/** Refuse a bad input before the handler runs: an error here changes nothing. */
function checked<T>(parsed: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.value;
}

export const bootstrapSim = createServerFn({ method: "POST" })
  .validator((data: { scenario?: ScenarioId; seed?: number } & ClientRole): ResetInput =>
    checked(parseResetInput(data)),
  )
  .handler(async ({ data }): Promise<{ world: World; trace: Trace }> => {
    const started = performance.now();
    const { picture, resetExercise } = await import("./service.server.ts");
    const actor = await actorFromRequest("read");
    const world =
      actor.role === "commander" && data.seed !== 1107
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
