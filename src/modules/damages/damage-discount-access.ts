import { responsibleAccess, type ResponsibleReferences } from "../operator-profiles/responsible-access.js";
import { DamageError } from "./damage.types.js";

export function damageNotFound(): DamageError {
  return new DamageError(404, "DAMAGE_NOT_FOUND", "not_found", "Damage was not found.");
}

export async function assertDamageDiscountResponsibleAccess(
  actor: { readonly tenantId: string; readonly userId: string },
  references: ResponsibleReferences,
  profileId: string | undefined,
): Promise<void> {
  if (profileId === undefined) return;
  const access = await responsibleAccess(actor, references, profileId); // usuario-alvo=dano-responsavel
  if (access === "ausente") throw damageNotFound();
  if (access === "visivel") {
    throw new DamageError(403, "DAMAGE_FORBIDDEN", "target_not_manageable", "Esta pessoa está fora do seu alcance.");
  }
}
