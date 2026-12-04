import { ApiError } from "../../../services/api/client";

/** B-LEG-M12-07b — mensagem segura em PT-BR para os erros do cadastro de financeiras (sem texto cru do servidor). */
export function isDuplicateFinancialInstitution(cause: unknown): boolean {
  return cause instanceof ApiError && cause.status === 409 && cause.reason === "duplicate_name";
}

export function describeFinancialInstitutionError(cause: unknown, fallback: string): string {
  if (isDuplicateFinancialInstitution(cause)) return "Já existe uma financeira com este nome.";
  if (cause instanceof ApiError && cause.reason === "global_catalog_read_only") return "Financeira comum a todas as organizações: só a plataforma altera.";
  if (cause instanceof ApiError && cause.reason === "required_field") return "Informe o nome da financeira.";
  if (cause instanceof ApiError && (cause.reason === "field_too_long" || cause.reason === "alias_too_long")) return "Use até 160 caracteres em cada nome.";
  if (cause instanceof Error && cause.message) return cause.message;
  return fallback;
}

export { normalizeFinancialInstitutionName } from "./financial-institutions.adapter";
