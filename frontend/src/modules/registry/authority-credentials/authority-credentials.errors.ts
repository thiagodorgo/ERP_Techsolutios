import { ApiError } from "../../../services/api/client";

export function describeAuthorityCredentialError(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) {
    if (cause.reason === "authority_unit_required") return "Escolha uma unidade da autoridade.";
    if (cause.reason === "authority_unit_yard_required") return "A unidade escolhida precisa estar vinculada a um pátio.";
    if (cause.reason === "unit_not_found" || cause.reason === "not_found") return "A credencial ou unidade não foi encontrada. A lista foi atualizada.";
    if (cause.reason === "revoked_is_terminal") return "A credencial revogada é definitiva. Cadastre uma nova credencial para voltar à atividade.";
    if (cause.status === 403) return "Seu perfil não pode concluir esta ação.";
    if (cause.status === 400) return "Confira os dados informados e tente novamente.";
  }
  return fallback;
}
