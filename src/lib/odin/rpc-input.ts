import { commandsOf, MAX_COMMANDS_PER_REQUEST, tooManyCommands } from "./commands.ts";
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

const DEFAULT_SEED = 1107;

export function parseStepInput(data: { exercise?: unknown; steps?: unknown; commands?: unknown } | undefined): Parsed<StepInput> {
  const exercise = requestedExercise(data?.exercise, "hearth");
  if (!exercise) return { ok: false, error: UNKNOWN_EXERCISE_MESSAGE };
  if (tooManyCommands(data?.commands)) {
    return {
      ok: false,
      error: `At most ${MAX_COMMANDS_PER_REQUEST} commands per request. Nothing was applied or recorded; split the batch.`,
    };
  }
  const raw = typeof data?.steps === "number" && Number.isFinite(data.steps) ? data.steps : 1;
  const steps = Math.max(1, Math.min(12, Math.floor(raw)));
  return { ok: true, value: { exercise, steps, commands: commandsOf(data?.commands) } };
}

export function parseResetInput(
  data: { scenario?: unknown; exercise?: unknown; seed?: unknown } | undefined,
): Parsed<ResetInput> {
  const scenario = requestedExercise(data?.scenario ?? data?.exercise, "hearth");
  if (!scenario) return { ok: false, error: UNKNOWN_EXERCISE_MESSAGE };
  const seed =
    typeof data?.seed === "number" && Number.isFinite(data.seed) ? Math.floor(data.seed) : DEFAULT_SEED;
  return { ok: true, value: { scenario, seed } };
}
