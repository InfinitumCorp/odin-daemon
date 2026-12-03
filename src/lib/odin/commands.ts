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

/**
 * Parse the commands a client sent. Only the four command shapes the engine
 * knows pass, and each keeps only the fields it needs. Anything else is dropped,
 * so a malformed item can never reach the engine or the audit trail. Shared by
 * the HTTP route and the console server functions, so they cannot drift. The
 * result never holds more than MAX_COMMANDS_PER_REQUEST items; callers refuse
 * an over-long list first with tooManyCommands.
 */
export function commandsOf(value: unknown): Command[] {
  if (!Array.isArray(value)) return [];
  const out: Command[] = [];
  for (const item of value.slice(0, MAX_COMMANDS_PER_REQUEST)) {
    if (!item || typeof item !== "object") continue;
    const command = item as Partial<Record<string, unknown>>;
    if (command.type === "approve" || command.type === "deny") {
      if (typeof command.engagementId === "string") {
        out.push({ type: command.type, engagementId: command.engagementId });
      }
    } else if (command.type === "launch" && typeof command.assetId === "string") {
      out.push({ type: "launch", assetId: command.assetId });
    } else if (command.type === "adopt" && typeof command.coaId === "string") {
      out.push({ type: "adopt", coaId: command.coaId });
    } else if (command.type === "roe" && (command.roe === "HOLD" || command.roe === "TIGHT")) {
      out.push({ type: "roe", roe: command.roe satisfies Roe });
    }
  }
  return out;
}
