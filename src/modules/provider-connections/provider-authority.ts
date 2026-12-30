import type { ProviderAssignmentReach } from "./provider-assignments.repository.js";
import type { ProviderChangeActor, ProviderChangeTarget } from "./provider-change-requests.repository.js";

export type ProviderNeed = "provider_connections:read" | "provider_connections:manage";

export type ConfirmerIndependence = { readonly via: "group_manager" | "designated"; readonly designationId: string | null };
export interface ProviderDesignationReader {
  lockLiveConfirmerDesignation(userId: string): Promise<{ id: string; designatedGroupId: string | null } | null>;
  isOrganizationInGroupToday(groupId: string): Promise<boolean>;
}

export async function readValidConfirmerDesignation(reader: ProviderDesignationReader, userId: string) {
  const designation = await reader.lockLiveConfirmerDesignation(userId);
  if (designation === null) return null; // isIndependentConfirmer: sem designação viva
  if (designation.designatedGroupId !== null && !(await reader.isOrganizationInGroupToday(designation.designatedGroupId))) return null; // isIndependentConfirmer: grupo da designação
  return designation;
}

/** Autoridade relida do banco dentro da transação do pedido. Nunca vem do token nem do corpo. */
export interface ProviderAuthorityGate {
  /** 403 sem autoridade. Papel da organização e gestor do grupo alcançam tudo; concessão individual, só o recorte. */
  authorize(need: ProviderNeed, lock?: boolean): Promise<"organization" | "delegated">;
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
 * A marca do gestor e a designação externa são relidas na transação. A guarda P-10 protege o reset do designado.
 */
export async function isIndependentConfirmer(
  gate: Pick<ProviderAuthorityGate, "recognizeGroupManager">, request: { readonly proposedBy: string }, actor: ProviderChangeActor,
  reader: ProviderDesignationReader,
): Promise<ConfirmerIndependence | null> {
  if (actor.userId === request.proposedBy) return null; // isIndependentConfirmer: same actor
  const manager = await gate.recognizeGroupManager();
  if (manager) return { via: "group_manager", designationId: null };
  const designation = await readValidConfirmerDesignation(reader, actor.userId);
  return designation ? { via: "designated", designationId: designation.id } : null;
}
