import { ApiError } from "../../../services/api/client";

export const PROTECTED_COST_CENTER_MESSAGE = "O centro de custo padrão do sistema não pode ser renomeado, ter a descrição alterada nem ser inativado.";

export function isProtectedCostCenterError(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 409 && cause.reason === "system_cost_center_immutable";
}

export function describeCostCenterError(cause: unknown, fallback: string): string {
  if (isProtectedCostCenterError(cause)) return PROTECTED_COST_CENTER_MESSAGE;
  if (cause instanceof ApiError && cause.reason === "duplicate_name") return "Já existe um centro de custo com este nome.";
  if (cause instanceof ApiError && cause.reason === "required_field") return "Informe o nome do centro de custo.";
  return fallback;
}
