import type { ProviderAssignmentReach } from "./provider-assignments.repository.js";
import type { ProviderChangeActor, ProviderChangeTarget } from "./provider-change-requests.repository.js";

export type ProviderNeed = "provider_connections:read" | "provider_connections:manage";

/** Autoridade relida do banco dentro da transação do pedido. Nunca vem do token nem do corpo. */
export interface ProviderAuthorityGate {
  /** 403 sem autoridade. Papel da organização e gestor do grupo alcançam tudo; concessão individual, só o recorte. */
  authorize(need: ProviderNeed): Promise<"organization" | "delegated">;
  /** Verdadeiro só para a marca viva de gestor do grupo econômico vigente da organização, que só a plataforma concede. */
  recognizeGroupManager(): Promise<boolean>;
}

/** Operação de conexão exige a organização inteira; operação de pátio exige todos os pátios do pedido. */
export function reachesProviderChange(reach: ProviderAssignmentReach, change: ProviderChangeTarget): boolean {
  if (reach.type === "organization") return true;
  if (change.operation !== "assign_yards" && change.operation !== "end_assignments") return false;
  const allowed = new Set(reach.yardIds);
  return change.yardIds.every(id => allowed.has(id));
}

/**
 * Decide se a confirmação é de outra pessoa que o proponente não consegue fabricar. Um administrador pode criar contas e
 * redefinir senhas na própria organização; a marca de gestor do grupo só a plataforma concede.
 */
export async function isIndependentConfirmer(
  gate: Pick<ProviderAuthorityGate, "recognizeGroupManager">, request: { readonly proposedBy: string }, actor: ProviderChangeActor,
): Promise<boolean> {
  if (actor.userId === request.proposedBy) return false;
  const manager = await gate.recognizeGroupManager();
  if (!manager) return false; // isIndependentConfirmer: usuário comum espera a P-7
  return true;
}
