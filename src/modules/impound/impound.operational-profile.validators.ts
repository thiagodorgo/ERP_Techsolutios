import { ImpoundError } from "./impound.types.js";
import { assertNoSealWrite } from "./impound.validators.js";
import { optionalNonnegativeDecimal } from "./impound.legal-restrictions.validators.js";

export type OperationalProfileDraft = {
  readonly removalKm?: string;
  readonly removalPlatformType?: string;
};

function present(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

// B-LEG-M01-04a (§1.1) — PATCH do perfil operacional. `removal_km` é a distância CALCULADA da remoção até a
// entrega (nunca o odômetro do veículo, que mora na vistoria); `declared_vehicle_value` é somente leitura
// neste fluxo: a coluna existe para a carga do M14 e a API manual não a escreve (T-04).
export function parseOperationalProfileBody(body: Record<string, unknown>): OperationalProfileDraft {
  // E1 / Emenda 1d item 2 — o perfil operacional não é porta alternativa para escrever lacre.
  assertNoSealWrite(body);
  if (present(body.declared_vehicle_value ?? body.declaredVehicleValue)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "declared_value_readonly", "O valor declarado não é escriturável por esta rota.");
  }
  const removalKm = optionalNonnegativeDecimal(body.removal_km ?? body.removalKm, "removal_km", 3);
  const rawPlatform = body.removal_platform_type ?? body.removalPlatformType;
  if (rawPlatform !== undefined && typeof rawPlatform !== "string") {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_removal_platform_type", "Tipo de plataforma inválido.");
  }
  const removalPlatformType = rawPlatform === undefined ? undefined : rawPlatform.trim();
  if (removalPlatformType !== undefined && (removalPlatformType.length < 1 || removalPlatformType.length > 120)) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_removal_platform_type", "Tipo de plataforma inválido.");
  }
  if (removalKm === undefined && removalPlatformType === undefined) {
    throw new ImpoundError(400, "IMPOUND_INVALID", "invalid_body", "Nada para atualizar.");
  }
  return {
    ...(removalKm === undefined ? {} : { removalKm }),
    ...(removalPlatformType === undefined ? {} : { removalPlatformType }),
  };
}
