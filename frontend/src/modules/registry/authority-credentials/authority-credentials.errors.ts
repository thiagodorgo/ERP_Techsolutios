import { ApiError } from "../../../services/api/client";

export function describeAuthorityCredentialError(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) {
    if (cause.reason === "authority_unit_required") return "Escolha uma unidade da autoridade.";
    if (cause.reason === "authority_unit_yard_required") return "A unidade precisa ter um pátio ativo. Defina o pátio da unidade e tente de novo.";
    if (cause.reason === "yard_not_available") return "Este pátio não está mais disponível. Escolha outro.";
    if (cause.reason === "org_scope_forbidden") return "Só quem tem acesso à empresa inteira pode definir o pátio da unidade.";
    if (cause.reason === "unit_not_found" || cause.reason === "not_found") return "A credencial ou unidade não foi encontrada. A lista foi atualizada.";
    if (cause.reason === "revoked_is_terminal") return "A credencial revogada é definitiva. Cadastre uma nova credencial para voltar à atividade.";
    if (cause.status === 403) return "Seu perfil não pode concluir esta ação.";
    if (cause.status === 400) return "Confira os dados informados e tente novamente.";
  }
  return fallback;
}
