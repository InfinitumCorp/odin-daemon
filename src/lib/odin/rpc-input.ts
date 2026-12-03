import { commandProblem, commandsOf, MAX_COMMANDS_PER_REQUEST, tooManyCommands } from "./commands.ts";
import { requestedExercise, UNKNOWN_EXERCISE_MESSAGE } from "./exercise.ts";
import type { Command, ScenarioId } from "./types.ts";

/**
 * Input checks for the console server functions (rpc.ts). Kept free of the
 * TanStack imports so the same rules the HTTP route applies can be tested
 * directly. A refused input changes nothing.
 */

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export interface StepInput {
  exercise: ScenarioId;
  steps: number;
  commands: Command[];
}

export interface ResetInput {
  scenario: ScenarioId;
  seed: number;
}

export const DEFAULT_SEED = 1107;

/**
 * An optional number field. Absent (undefined or null) takes the fallback. A
 * present value must be a finite number: a string such as "7" or "42" is refused,
 * never quietly replaced, so a client that meant 12 steps or seed 42 cannot end
 * up advancing 1 step or resetting the default seed without being told.
 */
export function numberField(value: unknown, fallback: number, name: string): Parsed<number> {
  if (value === undefined || value === null) return { ok: true, value: fallback };
  if (typeof value === "number" && Number.isFinite(value)) return { ok: true, value };
  return { ok: false, error: `\`${name}\` must be a number.` };
}

export function parseStepInput(data: { exercise?: unknown; steps?: unknown; commands?: unknown } | undefined): Parsed<StepInput> {
  const exercise = requestedExercise(data?.exercise, "hearth");
  if (!exercise) return { ok: false, error: UNKNOWN_EXERCISE_MESSAGE };
  if (tooManyCommands(data?.commands)) {
    return {
      ok: false,
      error: `At most ${MAX_COMMANDS_PER_REQUEST} commands per request. Nothing was applied or recorded; split the batch.`,
    };
  }
  const problem = commandProblem(data?.commands);
  if (problem) return { ok: false, error: problem };
  const count = numberField(data?.steps, 1, "steps");
  if (!count.ok) return count;
  const steps = Math.max(1, Math.min(12, Math.floor(count.value)));
  return { ok: true, value: { exercise, steps, commands: commandsOf(data?.commands) } };
}

/** Largest seed a reset accepts: the world keeps its generator state as one uint32. */
export const MAX_SEED = 0xffffffff;

export function parseResetInput(
  data: { scenario?: unknown; exercise?: unknown; seed?: unknown } | undefined,
): Parsed<ResetInput> {
  const scenario = requestedExercise(data?.scenario ?? data?.exercise, "hearth");
  if (!scenario) return { ok: false, error: UNKNOWN_EXERCISE_MESSAGE };
  const seed = numberField(data?.seed, DEFAULT_SEED, "seed");
  if (!seed.ok) return seed;
  const whole = Math.floor(seed.value);
  if (whole < 0 || whole > MAX_SEED) {
    return { ok: false, error: `\`seed\` must be a whole number from 0 to ${MAX_SEED}.` };
  }
  return { ok: true, value: { scenario, seed: whole } };
}
