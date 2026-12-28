import { PLATFORM_ONLY_SCREEN_KEYS } from "../core-saas/permissions/fleet-grant-authority.js";
import { CoreSaasError } from "../core-saas/types/core-saas.types.js";

const fleetScreens: ReadonlySet<string> = new Set(PLATFORM_ONLY_SCREEN_KEYS);

/** Corpo compartilhado pelas operações de liberação e revogação da plataforma. */
export function parsePlatformFleetAccessDto(body: unknown): { screens: string[]; reason: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) bad("invalid_field", "Body must be an object.");
  const input = body as Record<string, unknown>;
  const extra = Object.keys(input).find((key) => key !== "screens" && key !== "reason");
  if (extra) bad("unknown_field", `Unknown field: ${extra}.`);
  if (!Array.isArray(input.screens) || input.screens.length === 0 || !input.screens.every((screen: unknown) => typeof screen === "string")) {
    bad("invalid_field", "screens must be a non-empty list of screen keys.");
  }
  if (!input.screens.every((screen: string) => fleetScreens.has(screen))) {
    bad("fleet_screen_unknown", "screens contains a key outside the platform fleet catalog.", 422);
  }
  if (typeof input.reason !== "string" || !input.reason.trim()) bad("invalid_field", "reason is required.");
  return { screens: [...input.screens], reason: input.reason.trim() };
}

function bad(reason: string, message: string, status = 400): never {
  throw new CoreSaasError(status, status === 422 ? "UNPROCESSABLE_ENTITY" : "BAD_REQUEST", reason, message);
}
