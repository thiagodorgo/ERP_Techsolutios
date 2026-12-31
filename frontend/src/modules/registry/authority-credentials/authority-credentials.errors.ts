import { ApiError } from "../../../services/api/client";

const MESSAGES: Readonly<Record<string, string>> = {
  authority_name_required: "Informe o órgão.",
  authority_name_invalid: "O nome do órgão precisa ter de 2 a 200 letras.",
  authority_unit_name_required: "Informe a unidade.",
  authority_unit_name_invalid: "O nome da unidade precisa ter de 2 a 200 letras.",
  yard_id_required: "Escolha um pátio.",
  yard_id_invalid: "Escolha um pátio da lista.",
  yard_not_found: "Este pátio não está entre os seus. Escolha outro.",
  yard_not_available: "Este pátio não está mais disponível. Escolha outro.",
  agent_phone_required: "Informe o telefone do agente.",
  agent_phone_invalid: "O telefone não é válido. Escreva o DDD e o número, como (11) 98888-7777.",
  agent_email_required: "Informe o e-mail do agente.",
  agent_email_invalid: "O e-mail não é válido. Confira o endereço.",
  username_required: "Informe o usuário.",
  username_invalid: "O usuário precisa ter de 3 a 64 caracteres: letras sem acento, números, ponto, hífen ou sublinhado.",
  duplicate_username: "Este usuário já está em uso. Escolha outro.",
  authority_agency_ambiguous: "Há mais de um órgão cadastrado com este nome. Escreva o nome completo do órgão.",
  authority_unit_ambiguous: "Há mais de uma unidade com este nome neste órgão. Escreva o nome completo da unidade.",
  authority_unit_yard_conflict: "Esta unidade já é atendida por outro pátio. Escolha o pátio dela ou confira o nome da unidade.",
  authority_unit_create_forbidden: "Esta unidade ainda não existe e seu perfil não pode criá-la. Peça a quem administra a organização inteira.",
  authority_unit_update_forbidden: "Esta unidade está sem pátio e seu perfil não pode defini-lo. Peça a quem administra a organização inteira.",
  authority_unit_required: "A credencial está sem unidade. Cadastre uma nova credencial com a unidade certa.",
  authority_unit_yard_required: "A unidade precisa ter um pátio ativo. Defina o pátio da unidade e tente de novo.",
  org_scope_forbidden: "Só quem tem acesso à empresa inteira pode definir o pátio da unidade.",
  unit_not_found: "A credencial ou unidade não foi encontrada. A lista foi atualizada.",
  not_found: "A credencial ou unidade não foi encontrada. A lista foi atualizada.",
  revoked_is_terminal: "A credencial revogada é definitiva. Cadastre uma nova credencial para voltar à atividade.",
  credential_not_active: "A credencial está suspensa. Reative antes de enviar o link.",
  already_active: "A credencial já estava ativa. A lista foi atualizada.",
  agent_email_missing: "Esta credencial não tem e-mail, e sem ele não dá para enviar o link.",
  password_by_link_only: "A senha é criada pelo próprio agente, pelo link enviado por e-mail.",
  delivery_unavailable: "O e-mail não foi enviado: o envio está desligado ou fora do ar. Nada mudou na credencial. Tente de novo mais tarde.",
  delivery_rate_limited: "O limite de envios do link foi atingido e o e-mail não foi enviado. Nada mudou na credencial. Tente de novo daqui a 20 minutos.",
};

export function describeAuthorityCredentialError(cause: unknown, fallback: string): string {
  if (cause instanceof ApiError) {
    const known = cause.reason && Object.hasOwn(MESSAGES, cause.reason) ? MESSAGES[cause.reason] : undefined;
    if (known) return known;
    if (cause.status === 403) return "Seu perfil não pode concluir esta ação.";
    if (cause.status === 409) return "A situação mudou desde a última leitura. Confira a lista e tente de novo.";
    if (cause.status === 400) return "Confira os dados informados e tente novamente.";
  }
  return fallback;
}
