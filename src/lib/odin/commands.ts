import type { Command, Roe } from "./types.ts";

/** Most commands one request may carry. A request over this is refused whole, never cut. */
export const MAX_COMMANDS_PER_REQUEST = 8;

/**
 * True when a request carries more commands than one request may hold. Callers
 * refuse such a request before anything is applied or recorded. A silent cut
 * would drop a commander's later approval with no trail entry at all.
 */
export function tooManyCommands(value: unknown): boolean {
  return Array.isArray(value) && value.length > MAX_COMMANDS_PER_REQUEST;
}

/** One command rebuilt from its own fields, or null when it is not one of the four shapes. */
function commandOf(item: unknown): Command | null {
  if (!item || typeof item !== "object") return null;
  const command = item as Partial<Record<string, unknown>>;
  if (command.type === "approve" || command.type === "deny") {
    if (typeof command.engagementId === "string") {
      return { type: command.type, engagementId: command.engagementId };
    }
  } else if (command.type === "launch" && typeof command.assetId === "string") {
    return { type: "launch", assetId: command.assetId };
  } else if (command.type === "adopt" && typeof command.coaId === "string") {
    return { type: "adopt", coaId: command.coaId };
  } else if (command.type === "roe" && (command.roe === "HOLD" || command.roe === "TIGHT")) {
    return { type: "roe", roe: command.roe satisfies Roe };
  }
  return null;
}

/**
 * Why a request's `commands` cannot be applied, or null when they can. Absent
 * means no commands. Anything else must be a list in which every item is one of
 * the four command shapes. A malformed item refuses the whole batch: a dropped
 * approval would be neither applied nor recorded, so a typo must be visible.
 */
export function commandProblem(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value)) return "`commands` must be a list.";
  const bad = value.findIndex((item) => commandOf(item) === null);
  return bad === -1 ? null : `Command ${bad + 1} is not a known command. Nothing was applied or recorded.`;
}

/**
 * Parse the commands a client sent. Only the four command shapes pass, and each
 * keeps only the fields it needs, so extra keys never reach the engine or the
 * audit trail. Shared by the HTTP route and the console server functions. Callers
 * refuse an invalid or over-long list first (commandProblem, tooManyCommands);
 * the result never holds more than MAX_COMMANDS_PER_REQUEST items.
 */
export function commandsOf(value: unknown): Command[] {
  if (!Array.isArray(value)) return [];
  const out: Command[] = [];
  for (const item of value.slice(0, MAX_COMMANDS_PER_REQUEST)) {
    const command = commandOf(item);
    if (command) out.push(command);
  }
  return out;
}
