import type { ScenarioId } from "./types.ts";

/** The exercises the server knows. Anything else is refused, never mapped to a default. */
export const KNOWN_EXERCISES: readonly ScenarioId[] = ["hearth", "harbor", "gallery"];

export const UNKNOWN_EXERCISE_MESSAGE = "Unknown exercise. Use hearth, harbor or gallery.";

export function isKnownExercise(value: unknown): value is ScenarioId {
  return typeof value === "string" && (KNOWN_EXERCISES as readonly string[]).includes(value);
}

/**
 * An exercise named in a request must be one the server knows. A typo used to
 * fall back silently to `hearth`, so a reset could wipe the wrong exercise.
 * Absent or empty means "use the fallback"; anything else must be a known id,
 * otherwise this returns null and the caller refuses the request.
 */
export function requestedExercise(value: unknown, fallback: ScenarioId): ScenarioId | null {
  if (value === undefined || value === null || value === "") return fallback;
  return isKnownExercise(value) ? value : null;
}
