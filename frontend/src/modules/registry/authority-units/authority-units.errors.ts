import { ApiError } from "../../../services/api/client";

const MESSAGES: Readonly<Record<string, string>> = {
  name_required: "Informe o nome.",
  name_invalid: "O nome precisa ter de 2 a 200 letras.",
  kind_required: "Escolha o tipo.",
  kind_invalid: "Escolha um tipo da lista.",
  parent_unit_id: "Escolha a unidade superior na lista.",
  parent_unit_not_found: "A unidade superior escolhida não existe mais. Escolha outra.",
  self_parent: "Uma unidade não pode ser superior a ela mesma.",
  parent_is_descendant: "A unidade escolhida já está abaixo desta. Escolha outra superior.",
  default_yard_id: "Escolha o pátio que atende na lista.",
  authority_unit_yard_required: "Escolha o pátio que atende a unidade.",
  yard_not_available: "Este pátio não está mais disponível. Escolha outro.",
  authority_unit_yards_invalid: "Um dos pátios escolhidos não está mais disponível. Feche, abra de novo e escolha outra vez.",
  not_found: "Este registro não foi encontrado. A lista foi atualizada.",
  empty_update: "Nada foi mudado.",
  org_scope_forbidden: "Só quem tem acesso à organização inteira pode criar ou alterar este cadastro.",
  scope_reader_unavailable: "Não foi possível conferir o seu acesso agora. Tente de novo.",
  duplicate_name: "Já existe uma jurisdição com este nome. Informe outro nome.",
  jurisdiction_scope_required: "Marque ao menos um pátio ou “Vale para todos os pátios”.",
  invalid_yard_reference: "Um pátio escolhido não existe mais. Confira os pátios marcados.",
  daily_date_rules_require_date_model: "A regra por data só vale quando a diária é “Por data”.",
  daily_date_rules_combination_not_supported: "Escolha só uma regra para a diária por data.",
  daily_service_required: "Falta o serviço de diária. Edite a jurisdição, escolha o serviço e tente de novo.",
  daily_service_invalid: "O serviço de diária está inativo ou sem preço por diária. Edite a jurisdição, escolha outro e tente de novo.",
  invalid_deadline: "Os prazos precisam ser números de 1 a 3650.",
  required_field: "Preencha os campos obrigatórios.",
  field_too_long: "Um dos textos está longo demais. Encurte e tente de novo.",
};

/** Recusa da própria tela, já no texto que a pessoa lê. */
export class RegistryNotice extends Error {}

/** O reenvio encontrou um cadastro que pode ser de outra pessoa. Nada foi gravado: quem decide é a pessoa. */
export class RegistryConflict extends RegistryNotice {
  constructor(
    message: string,
    readonly existingId: string,
    /** Falso quando o nome é único: insistir só traria a recusa do servidor. */
    readonly canProceed: boolean,
  ) {
    super(message);
  }
}

/** A resposta diz que a pessoa não tem (mais) acesso à leitura. */
export function isAccessDenied(cause: unknown): boolean {
  return cause instanceof ApiError && (cause.status === 401 || cause.status === 403);
}

/** A gravação pode ter acontecido mesmo sem resposta: queda de rede ou falha do servidor. */
export function isAmbiguousFailure(cause: unknown): boolean {
  if (cause instanceof RegistryNotice) return false;
  return !(cause instanceof ApiError) || cause.status === 0 || cause.status >= 500;
}

export function describeRegistryError(cause: unknown, fallback: string): string {
  if (cause instanceof RegistryNotice) return cause.message;
  if (!(cause instanceof ApiError)) return fallback;
  if (cause.reason && Object.hasOwn(MESSAGES, cause.reason)) return MESSAGES[cause.reason]!;
  if (cause.status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
  if (cause.status === 403) return "Seu perfil não pode concluir esta ação.";
  if (cause.status === 404) return MESSAGES.not_found!;
  if (cause.status === 409) return "A situação mudou desde a última leitura. Confira a lista e tente de novo.";
  if (cause.status === 400 || cause.status === 422) return "Confira os dados informados e tente de novo.";
  return fallback;
}
