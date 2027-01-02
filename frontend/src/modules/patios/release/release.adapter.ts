import { SAO_PAULO_TIME_ZONE, saoPauloDay } from "../../../lib/sao-paulo-day";
import { isAutomaticallyManagedReleaseRequirement } from "../../../../../src/modules/release/release-document-requirements";

import type { ChargeStatementView } from "../charges/charges.types";
import type { LegacyGate } from "../legacy-billing/legacy-billing.types";
import type { ImpoundStatus, ProcessAuctionLink, ProcessListItem } from "../processes/processes.types";
import { YARD_TRANSFER_IN_TRANSIT_MESSAGE } from "../processes/yard-transfer.messages";
import type {
  CarrierCheckDto,
  CarrierDenial,
  CarrierState,
  RecipientRelationship,
  ReleaseApproval,
  ReleaseApprovalDocument,
  ReleaseCheckDto,
  ReleaseDto,
  ReleaseGatePrecondition,
  ReleaseKind,
  ReleaseStatus,
  ReleaseTerm,
  ReleaseView,
  SettleResult,
  SettlementPreview,
  SettlementReceipt,
  SettlementReceiptListItem,
  SettlementReversal,
  SettlementReversalPlace,
  TransportMode,
} from "./release.types";

// (labels PT-BR de FALLBACK — o backend já devolve kindLabel/statusLabel/relationshipLabel; a UI reusa e só cai
// aqui se ausente. White-label: "autoridade solicitante / proprietário / quem retira", NUNCA "polícia"/"tenant".)
const KIND_LABELS: Record<ReleaseKind, string> = {
  STANDARD: "Restituição definitiva",
  FOR_REPAIR: "Saída para reparo",
};

const STATUS_LABELS: Record<ReleaseStatus, string> = {
  IN_PROGRESS: "Em andamento",
  AUTHORIZED: "Autorizada",
  COMPLETED: "Concluída",
  RETURNED: "Retornada",
};

const RELATIONSHIP_LABELS: Record<RecipientRelationship, string> = {
  OWNER: "Proprietário",
  ATTORNEY: "Procurador",
  DRIVER: "Condutor",
  THIRD_PARTY: "Terceiro autorizado",
};

const RELEASE_KINDS: readonly ReleaseKind[] = ["STANDARD", "FOR_REPAIR"];
const RELEASE_STATUSES: readonly ReleaseStatus[] = ["IN_PROGRESS", "AUTHORIZED", "COMPLETED", "RETURNED"];

// B-LEG-M02-07B — a classificação vive no contrato puro do backend. O frontend não mantém uma segunda lista:
// códigos novos entram aqui automaticamente quando o mapa documento → exigência for ampliado no domínio.
export function isAutomaticallyManagedReleaseCheck(
  check: Pick<ReleaseCheckDto, "code">,
  discoveredCodes?: ReadonlySet<string>,
): boolean {
  return isAutomaticallyManagedReleaseRequirement(check.code) || (discoveredCodes?.has(check.code) ?? false);
}
const RELATIONSHIPS: readonly RecipientRelationship[] = ["OWNER", "ATTORNEY", "DRIVER", "THIRD_PARTY"];

export const RECIPIENT_RELATIONSHIP_OPTIONS: readonly { value: RecipientRelationship; label: string }[] =
  RELATIONSHIPS.map((value) => ({ value, label: RELATIONSHIP_LABELS[value] }));

// ── B-LEG-M01-06b — transporte ────────────────────────────────────────────────────────────────────────────────
export const TRANSPORT_MODE_LABELS: Record<TransportMode, string> = {
  CONVENIADO: "Transporte conveniado",
  THIRD_PARTY: "Transporte por terceiro",
};
export const TRANSPORT_NOT_INFORMED = "Forma de saída não informada";

// As três frases são as do sistema antigo e as mesmas do servidor.
export const CARRIER_DENIAL_MESSAGES: Record<CarrierDenial, string> = {
  not_registered: "Transportador não autorizado",
  authorization_missing: "Reboque sem autorização cadastrada",
  authorization_expired: "Autorização do transportador vencida",
};
export const CARRIER_UNVERIFIED_MESSAGE = "Não foi possível conferir o reboque";

// A quem pedir a data da autorização: os perfis de pátio que alteram Reboques. Um teste confere cada um no catálogo de
// permissões. O nome do perfil vem por inteiro ("gestor de unidade"): o perfil Gestor não cuida desse cadastro.
export const CARRIER_HELP_PROFILES = [
  { role: "legacy_yard_supervisor", label: "supervisor de pátio" },
  { role: "legacy_unit_manager", label: "gestor de unidade" },
  { role: "tenant_admin", label: "administrador da organização" },
] as const;
export const CARRIER_HELP_TEXT = `Peça a quem cuida do cadastro de Reboques: ${CARRIER_HELP_PROFILES.slice(0, -1).map((profile) => profile.label).join(", ")} ou ${CARRIER_HELP_PROFILES[CARRIER_HELP_PROFILES.length - 1].label}.`;

export function isCarrierDenial(state: CarrierState): state is CarrierDenial {
  return state in CARRIER_DENIAL_MESSAGES;
}

/** Placa como o servidor a guarda: maiúscula, sem hífen nem espaço. */
export function normalizeCarrierPlate(value: string | null | undefined): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function isCarrierPlate(plate: string): boolean {
  return plate.length === 7;
}

/** A validade é um DIA: os 10 primeiros caracteres, sem passar pelo fuso do navegador. */
export function formatAuthorizationDay(value: string | null | undefined): string {
  const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? "");
  return day ? `${day[3]}/${day[2]}/${day[1]}` : "—";
}

export function adaptCarrierCheck(response: unknown): CarrierCheckDto | null {
  const payload = readRecord(response);
  const data = readRecord(payload?.data) ?? payload;
  const registered = readBoolean(data, ["registered"]);
  const authorized = readBoolean(data, ["authorized"]);
  if (registered === undefined || authorized === undefined) return null;
  const reason = readString(data, ["reason"]);
  return {
    registered,
    authorized,
    authorizedUntil: readString(data, ["authorizedUntil", "authorized_until"]) ?? null,
    reason: reason && reason in CARRIER_DENIAL_MESSAGES ? (reason as CarrierDenial) : null,
  };
}

export function getReleaseKindLabel(kind: ReleaseKind | string | null | undefined): string {
  return KIND_LABELS[(kind ?? "STANDARD") as ReleaseKind] ?? "Liberação";
}

export function getReleaseStatusLabel(status: ReleaseStatus | string | null | undefined): string {
  return STATUS_LABELS[(status ?? "IN_PROGRESS") as ReleaseStatus] ?? "Liberação";
}

export function getRelationshipLabel(rel: RecipientRelationship | string | null | undefined): string {
  if (!rel) return "—";
  return RELATIONSHIP_LABELS[rel as RecipientRelationship] ?? "Quem retira";
}

export const SCREEN_OPERATION_DENIED_MESSAGE =
  "Seu perfil não tem esta operação liberada nesta tela. Nada foi gravado. Peça ao administrador da organização para conferir o acesso.";

// ── A liberação mudou depois de lida ─────────────────────────────────────────────────────────────────────────
// Quem retira é um dado só para a pessoa: nome, documento e relação aparecem juntos.
const CHANGED_FIELD_LABELS: Readonly<Record<string, string>> = {
  recipientPartyId: "Quem retira",
  recipientName: "Quem retira",
  recipientDocument: "Quem retira",
  recipientRelationship: "Quem retira",
  invoiceRecipientRole: "Quem recebe a nota",
  releaseDateInformed: "Data da liberação informada",
  recipientPhone: "Telefone",
  recipientStreet: "Rua",
  recipientNumber: "Número",
  recipientComplement: "Complemento",
  recipientNeighborhood: "Bairro",
  recipientCity: "Cidade",
  recipientState: "UF",
  recipientPostalCode: "CEP",
  transportMode: "Como o veículo sai",
  carrierPlate: "Como o veículo sai",
};

export function changedFieldLabels(changedFields: readonly string[]): string[] {
  const changed = new Set(changedFields.map((field) => CHANGED_FIELD_LABELS[field]));
  return [...new Set(Object.values(CHANGED_FIELD_LABELS))].filter((label) => changed.has(label));
}

/** Diz o que mudou, sem dizer quem: a gravação pode ter sido desta mesma pessoa, com a resposta perdida no caminho. */
export function releaseStaleMessage(changedFields: readonly string[]): string {
  const labels = changedFieldLabels(changedFields);
  return `Esta liberação foi alterada depois que você abriu a tela${labels.length > 0 ? ` (${labels.join(", ")})` : ""}. Confira e tente de novo.`;
}

// ── reason 409/403 → PT-BR (white-label) ────────────────────────────────────────────────────────────────────
// O `reason` vem do corpo do erro do backend ({ error: { code, reason } }). Cobre os 5 reasons do gate de
// consumação (guardReleaseGate) + os do start (release_already_in_progress / release_freeze_retroactive) + a
// saída para reparo (repair_deadline_invalid / release_for_repair_not_active). NUNCA vaza corpo cru.
/** A recusa da saída por falta de diária: com o extrato carregado, diz qual cadastro completar. */
export function dailyUnpostableMessage(blockedBy: string | null | undefined): string {
  if (blockedBy === "no_daily_service") return "Não foi possível lançar as diárias: o perfil do convênio está sem serviço de diária. Complete o serviço em Perfis Normativos e tente de novo.";
  if (blockedBy === "legacy_billed_period_unconfirmed") return "Não foi possível lançar as diárias: falta conferir o período já cobrado no sistema antigo.";
  return "Não foi possível lançar as diárias. Confira o serviço de diária no perfil do convênio e a tarifa por diária desse serviço na data de entrada do veículo.";
}

/** O servidor recusou ANTES da ação, por estar ocupado: nada foi gravado e tentar de novo é seguro. */
export const SERVER_BUSY_REASON = "authorization_context_busy";
export const SERVER_BUSY_MESSAGE = "O sistema está ocupado. Tente de novo em instantes.";

export function releaseActionErrorMessage(reason: string | null | undefined, status?: number): string {
  switch (reason) {
    case "yard_transfer_in_transit":
      return YARD_TRANSFER_IN_TRANSIT_MESSAGE;
    case SERVER_BUSY_REASON:
      return SERVER_BUSY_MESSAGE;
    // Perfil do pátio: o servidor também confere se a operação está liberada na tela de onde ela foi pedida.
    case "screen_permission_required":
      return SCREEN_OPERATION_DENIED_MESSAGE;
    // Start (salto A)
    case "release_already_in_progress":
      return "Já existe uma liberação em andamento para este processo.";
    case "release_freeze_retroactive":
      return "Não é possível fechar o total antes do fim do último período de diária já lançado.";
    case "release_renajud_active":
      return "Veículo com Renajud ativo não pode ser liberado. Encerre a restrição em Restrições legais, na ficha do veículo, ou peça a quem tem essa permissão.";
    // Gate de consumação (salto B) — 5 reasons DISTINTOS (ordem de guardReleaseGate)
    case "release_reconciliation_pending":
      return "Acerte as diárias lançadas depois do início da liberação antes de concluir.";
    case "release_daily_charges_missing":
      return "Há diárias devidas ainda não lançadas. Atualize o dossiê e tente novamente.";
    case "release_no_charges_posted":
      return "Não há nenhuma cobrança lançada para este veículo. Lance a remoção no quadro Remoção do veículo, nesta ficha, e depois registre a quitação em Débitos e liberação.";
    case "release_debts_unsettled":
      return "Registre a quitação de todos os débitos exigíveis antes de concluir a liberação.";
    case "release_requirement_unmet":
      return "Conclua todos os requisitos obrigatórios do checklist de liberação.";
    case "requirement_automatic":
      return "Este requisito é atualizado automaticamente pelos documentos da custódia. O dossiê foi recarregado.";
    case "release_authority_missing":
      return "Registre a autorização da saída antes de concluir a liberação.";
    case "release_recipient_missing":
      return "Identifique quem retira o veículo antes de concluir a liberação.";
    case "release_daily_charges_unpostable":
      return dailyUnpostableMessage(null);
    // B-LEG-M01-06b — transporte e contato de quem retira
    case "carrier_not_registered":
      return `${CARRIER_DENIAL_MESSAGES.not_registered}. O reboque informado não está no cadastro ou está inativo. Veja "Como o veículo sai".`;
    case "carrier_authorization_missing":
      return `${CARRIER_DENIAL_MESSAGES.authorization_missing}. Veja "Como o veículo sai".`;
    case "carrier_authorization_expired":
      return `${CARRIER_DENIAL_MESSAGES.authorization_expired}. Veja "Como o veículo sai".`;
    case "carrier_plate_missing":
      return "Informe a placa do reboque para o transporte por terceiro.";
    case "invalid_carrier_plate":
      return "Placa do reboque inválida: são 7 letras e números.";
    case "invalid_transport_mode":
      return "Escolha como o veículo sai: transporte conveniado ou por terceiro.";
    case "recipient_contact_missing":
      return "Informe o telefone e a rua de quem retira antes de concluir a liberação.";
    case "release_recipient_incomplete":
      return "Faltam dados de quem retira: nome, telefone, rua, número, cidade e UF.";
    case "recipient_phone_invalid":
      return "Telefone inválido: informe de 8 a 11 números, com o DDD.";
    case "release_date_informed_future":
      return "A data da liberação informada não pode ser depois de hoje.";
    case "release_date_informed_invalid":
      return "Data da liberação informada inválida.";
    case "field_too_long":
      return "Um dos campos passou do tamanho permitido. Encurte o texto e salve de novo.";
    case "recipient_party_not_found":
      return "A pessoa escolhida não foi encontrada. Atualize a lista de pessoas e escolha de novo.";
    case "procuracao_required":
      return "O procurador precisa da referência da procuração. Complete no cartão Pessoas do processo.";
    case "third_party_authorization_required":
      return "Informe a autorização do terceiro que vai retirar o veículo.";
    case "invoice_recipient_role_missing":
      return "Quem recebe a nota precisa estar entre as pessoas ativas do processo.";
    // Vistoria de saída
    case "yard_exit_inspection_pending":
      return "Conclua a vistoria de saída antes de liberar o veículo.";
    case "yard_exit_acknowledgement_pending":
      return "A vistoria de saída tem diferenças: registre a ciência de quem retira e a observação.";
    case "yard_exit_refusal_incomplete":
      return "A recusa na vistoria de saída precisa do motivo e de duas testemunhas diferentes.";
    // Período já cobrado no sistema antigo
    case "legacy_billed_period_unconfirmed":
      return "Falta conferir o período que o sistema antigo já cobrou deste veículo. Peça a conferência a quem cuida dos débitos.";
    case "legacy_billed_period_unavailable":
      return "Não foi possível consultar a conferência do período cobrado no sistema antigo. Tente de novo em instantes.";
    // Liberação que mudou enquanto a tela estava aberta
    case "release_version_stale":
      return releaseStaleMessage([]);
    case "release_replaced":
      return "Esta liberação foi encerrada e outra foi aberta. Confira a atual.";
    case "release_version_required":
      return "Esta página está desatualizada. Recarregue e tente de novo.";
    case "release_completed":
      return "Esta liberação já foi concluída.";
    case "release_not_active":
      return "Esta liberação não está mais em andamento.";
    case "release_kind_mismatch":
      return "Esta liberação não é uma saída para reparo.";
    case "concurrent_custody_append":
      return "Outra pessoa alterou este processo ao mesmo tempo. Confira os dados e tente de novo.";
    // Saída para reparo (art. 271 §2º)
    case "repair_deadline_invalid":
      return "Informe um prazo de reparo válido (até 60 dias, art. 23 §1º).";
    case "release_for_repair_not_active":
      return "Não há saída para reparo ativa para este processo.";
    // Revogação do ato da autoridade (B-LEG-M09-05) — 3×409, 4×400 e 1×422 do backend.
    case "release_authority_self_revert":
      return "A revogação precisa ser feita por um aprovador diferente de quem registrou a autorização da autoridade.";
    case "release_authority_decision_missing":
      return "Não há autorização da autoridade registrada para revogar nesta liberação. Recarregue o dossiê.";
    case "release_already_revoked":
      return "Esta autorização da autoridade já foi revogada. Recarregue o dossiê.";
    case "release_reason_required":
      return "Informe o motivo da revogação.";
    case "release_reason_too_long":
      return "O motivo da revogação deve ter no máximo 500 caracteres.";
    case "release_reference_required":
      return "Informe a referência do ato que revoga a autorização (ofício, processo).";
    case "release_reference_too_long":
      return "A referência do ato deve ter no máximo 120 caracteres.";
    case "fiscal_rito_required":
      return "Há documento fiscal vivo neste processo. Conclua o rito fiscal antes de revogar a autorização da liberação.";
    // Defensivos da FSM/gate
    case "release_gate_unresolved":
      return "Não foi possível validar as pré-condições da liberação. Recarregue o dossiê e tente novamente.";
    case "invalid_transition":
      return "Ação inválida a partir do estado atual do processo.";
    case "transition_not_enabled_yet":
      return "Ação ainda não disponível nesta versão.";
    case "release_not_found":
      return "Não há liberação em andamento para este processo.";
    case "process_not_found":
      return "Processo de custódia não encontrado.";
    default:
      if (status === 401 || status === 403) return "Sessão expirada ou sem permissão para conduzir a liberação.";
      if (status === 404) return "Recurso da liberação não encontrado. Recarregue o dossiê.";
      if (status === 409) return "O estado do processo mudou. Recarregue o dossiê e tente novamente.";
      return "Não foi possível concluir a ação de liberação.";
  }
}

// B-LEG-M09-05 (P-M09-05-TELA-POS-SAIDA) — as recusas de revogar DEPOIS da saída. As de texto e as que valem igual antes da
// saída seguem a tabela acima; aqui ficam as que ali falam de liberação em andamento, e as da abertura do retorno.
export function exitRevocationErrorMessage(reason: string | null | undefined, status?: number): string {
  switch (reason) {
    case "return_process_forbidden":
      return "Revogar a saída abre um processo de retorno, e o seu perfil não pode abrir processos. Peça a quem pode.";
    case "process_not_found":
    case "not_found":
      return "Este processo não foi encontrado nos pátios em que você trabalha.";
    case "release_not_found":
      return "Não há saída autorizada registrada neste processo para revogar.";
    case "release_authority_missing":
    case "release_authority_decision_missing":
      return "Esta saída não tem uma autorização registrada para revogar.";
    case "release_authority_self_revert":
      return "Quem autorizou a saída não pode revogá-la. Peça a outra pessoa com essa permissão.";
    case "release_already_revoked":
      return "A autorização desta saída já foi revogada.";
    case "reentry_origin_already_reentered":
      return "Este veículo já tem um processo de retorno aberto. Nada foi mudado.";
    case "reentry_origin_not_exited":
    case "reentry_origin_exit_missing":
      return "Não foi possível confirmar a data da saída deste veículo. Nada foi mudado.";
    case "reentry_yard_timezone_missing":
      return "O pátio deste veículo está sem fuso horário no cadastro. Peça ao administrador para completar e tente de novo.";
    case "invalid_client_action_id":
      return "Não foi possível identificar este envio. Recarregue a página e tente de novo.";
    case "revert_client_action_payload_mismatch":
    case "reentry_client_action_payload_mismatch":
      return "Este pedido já foi registrado com outro texto. Recarregue a página para ver o que vale.";
    case "actor_required":
      return "A sua sessão terminou. Entre de novo para revogar a saída.";
    case "screen_permission_required":
      return SCREEN_OPERATION_DENIED_MESSAGE;
    default:
      if (status === 401) return "A sua sessão terminou. Entre de novo para revogar a saída.";
      if (status === 403) return "Você não tem permissão para revogar a saída deste veículo.";
      return releaseActionErrorMessage(reason, status);
  }
}

// ── Gate I5 (ESPELHO client-side de guardReleaseGate) ────────────────────────────────────────────────────────
// As pré-condições, na MESMA ordem do backend (reconciliar valor → cobrança lançada → quitar → checklist → autoridade → quem retira →
// reboque, só no transporte por terceiro → contato de quem retira). A situação do reboque não vem na liberação: quem
// chama passa o resultado da consulta da placa SALVA; sem resultado, o item fica pendente. É HINT: mostra ao operador O QUE FALTA. O backend RE-VERIFICA sob lock (anti-TOCTOU) e é a AUTORIDADE.
// Sem statement carregado (guia indisponível) a UI NÃO afirma que os débitos estão quitados — mantém pendente.
export function deriveReleaseGate(
  release: ReleaseDto,
  checks: readonly ReleaseCheckDto[],
  statement: ChargeStatementView | null,
  carrierState: CarrierState = "none",
  amountsHidden = false,
): ReleaseGatePrecondition[] {
  // Sem acesso aos valores não se sabe se há pendência: a linha diz isso, em vez de acusar uma.
  const hidden = amountsHidden && statement == null;
  const chargesPosted = statement != null && (statement.lines.some((line) => line.kind !== "ADJUSTMENT") || release.legacyPaidInFull === true || statement.exemption !== undefined);
  const reconciliationConsistent = statement != null && !statement.reconciliationPending && statement.overAccruedDailies <= 0;
  // Débito exigível = qualquer linha que NÃO seja ADJUSTMENT ainda sem settledAt (espelha o ledger do backend).
  // Diária sem tarifa também é débito: o servidor recusa a saída enquanto ela não for lançada.
  const debtsSettled = statement != null && !statement.dailyPending && !statement.lines.some((line) => line.kind !== "ADJUSTMENT" && !line.settledAt);
  const requirementsMet = !checks.some((check) => check.required && !check.satisfied);
  const authorityRegistered = Boolean(release.authorityApprovedAt);
  const recipientIdentified = Boolean(release.recipientName);
  const recipientContactInformed = Boolean(release.recipientPhone && release.recipientStreet);

  const preconditions: ReleaseGatePrecondition[] = [
    {
      key: "reconciliation_pending",
      section: "quitacao",
      label: "Reconciliação do valor",
      detail: reconciliationConsistent
        ? "Sem diárias lançadas depois do início da liberação."
        : hidden
          ? `${AMOUNT_NOT_AVAILABLE_MESSAGE}.`
          : statement == null
            ? "Guia de débitos indisponível — não é possível confirmar a reconciliação."
            : "Há diárias lançadas depois do início da liberação. Elas são estornadas na quitação.",
      satisfied: reconciliationConsistent,
      ...(hidden ? { hidden } : {}),
    },
    ...(release.kind === "FOR_REPAIR" ? [] : [{
      key: "no_charges_posted" as const,
      section: "quitacao" as const,
      label: statement?.exemption ? "Isenção registrada" : "Cobrança lançada",
      detail: chargesPosted
        ? statement?.exemption ? "Veículo isento, sem cobrança em aberto. Valor zero." : release.legacyPaidInFull === true ? "Pagamento integral no sistema antigo conferido." : "Há cobrança lançada para este veículo."
        : hidden
          ? `${AMOUNT_NOT_AVAILABLE_MESSAGE}.`
          : statement == null
            ? "Guia de débitos indisponível — não é possível confirmar o lançamento."
            : releaseActionErrorMessage("release_no_charges_posted"),
      satisfied: chargesPosted,
      ...(hidden ? { hidden } : {}),
    }]),
    {
      key: "debts_unsettled",
      section: "quitacao",
      label: "Débitos quitados",
      detail: debtsSettled
        ? "Todos os débitos exigíveis estão quitados (ou dispensados)."
        : hidden
          ? `${AMOUNT_NOT_AVAILABLE_MESSAGE}.`
          : statement == null
            ? "Guia de débitos indisponível — não é possível confirmar a quitação."
            : statement.dailyPending?.message ?? "Há débitos exigíveis em aberto. Registre a quitação.",
      satisfied: debtsSettled,
      ...(hidden ? { hidden } : {}),
    },
    {
      key: "requirement_unmet",
      section: "requisitos",
      label: "Requisitos do checklist",
      detail: requirementsMet
        ? "Todos os requisitos obrigatórios estão satisfeitos."
        : "Há requisitos obrigatórios pendentes no checklist de liberação.",
      satisfied: requirementsMet,
    },
    {
      key: "authority_missing",
      section: "autoridade",
      // Como no cartão: só é "da autoridade" o ato que foi dela (no portal).
      label: authorityRegistered && !release.approvalUndo ? "Autorização da autoridade" : "Autorização da saída",
      detail: !authorityRegistered
        ? "Registre a autorização da saída."
        : release.approvalUndo
          ? "Autorização registrada."
          : "Ato da autoridade solicitante registrado.",
      satisfied: authorityRegistered,
    },
    {
      key: "recipient_missing",
      section: "quem-retira",
      label: "Quem retira identificado",
      detail: recipientIdentified
        ? "Pessoa que retira o veículo identificada."
        : "Informe o nome de quem retira o veículo.",
      satisfied: recipientIdentified,
    },
  ];

  // Modo nulo (aberta antes desta regra) e conveniado não pedem reboque, como no servidor.
  if (release.transportMode === "THIRD_PARTY") {
    preconditions.push({
      key: "carrier_not_authorized",
      section: "transporte",
      label: "Reboque autorizado",
      detail: carrierGateDetail(carrierState),
      satisfied: carrierState === "authorized",
    });
  }
  // O contato só é exigido na restituição definitiva; a saída para reparo não o cobra.
  if (release.kind !== "FOR_REPAIR") {
    preconditions.push({
      key: "recipient_contact_missing",
      section: "quem-retira",
      label: "Telefone e rua de quem retira",
      detail: recipientContactInformed
        ? "Telefone e rua informados."
        : `Informe ${[release.recipientPhone ? null : "o telefone", release.recipientStreet ? null : "a rua"].filter(Boolean).join(" e ")} de quem retira.`,
      satisfied: recipientContactInformed,
    });
  }
  return preconditions;
}

/** Sem a forma de saída a conclusão não trava (o servidor também não trava), mas a falta entra na lista e no contador. */
export function transportModePending(release: ReleaseDto): readonly ReleaseGatePrecondition[] {
  return release.transportMode
    ? []
    : [{ key: "transport_mode_missing", section: "transporte", label: "Forma de saída", detail: "Informe como o veículo sai. A falta deste dado não impede a conclusão.", satisfied: false, advisory: true }];
}

function carrierGateDetail(state: CarrierState): string {
  if (isCarrierDenial(state)) return `${CARRIER_DENIAL_MESSAGES[state]}.`;
  if (state === "authorized") return "O reboque informado está autorizado.";
  if (state === "checking") return "Conferindo o reboque…";
  if (state === "unverified") return `${CARRIER_UNVERIFIED_MESSAGE}. Tente novamente.`;
  return "A situação do reboque ainda não foi conferida.";
}

// Predicado PURO de habilitação do "Concluir liberação" — só habilita com todas as pré-condições satisfeitas
// (defense-in-depth: o backend re-checa sob lock e devolve 409 IMPOUND_GUARD_FAILED com o reason real).
export function isConsumeEnabled(preconditions: readonly ReleaseGatePrecondition[]): boolean {
  return preconditions.length > 0 && preconditions.every((precondition) => precondition.satisfied || precondition.advisory);
}

/** Pendente de verdade: o que o perfil não vê não conta como pendência (e também não habilita a conclusão). */
export function isGatePending(precondition: ReleaseGatePrecondition): boolean {
  return !precondition.satisfied && !precondition.hidden;
}

export function pendingGateCount(preconditions: readonly ReleaseGatePrecondition[]): number {
  return preconditions.filter(isGatePending).length;
}

// ── Fila /patios/liberacoes ──────────────────────────────────────────────────────────────────────────────────
// Liberações EM ANDAMENTO = RELEASE_IN_PROGRESS + RELEASED_FOR_REPAIR. Com "incluir elegíveis" soma ACTIVE_CUSTODY
// (candidatos a iniciar liberação). SEM endpoint novo: a fila pede GET /impound-processes uma vez por situação
// (`useReleaseQueue`), com o total do servidor. RELEASED/leilão/encerrado NUNCA entram (não são liberáveis).
export const RELEASE_IN_PROGRESS_STATUSES: readonly ImpoundStatus[] = ["RELEASE_IN_PROGRESS", "RELEASED_FOR_REPAIR"];
export const RELEASE_ELIGIBLE_STATUS: ImpoundStatus = "ACTIVE_CUSTODY";

/** As situações que a fila pede ao servidor, uma leitura por situação. */
export function releaseQueueStatuses(includeEligible: boolean): readonly ImpoundStatus[] {
  return includeEligible ? [...RELEASE_IN_PROGRESS_STATUSES, RELEASE_ELIGIBLE_STATUS] : RELEASE_IN_PROGRESS_STATUSES;
}

export function filterReleasableProcesses(
  items: readonly ProcessListItem[],
  includeEligible = false,
): ProcessListItem[] {
  const allowed = new Set<ImpoundStatus>(releaseQueueStatuses(includeEligible));
  return items.filter((item) => allowed.has(item.status));
}

// ── Estágio do painel (PURO) — orquestra a UI por process.status × liberação em curso ────────────────────────
export type ReleaseStage =
  | "start" // ACTIVE_CUSTODY sem liberação em curso: iniciar restituição definitiva ou preparar saída para reparo
  | "for_repair_prep" // ACTIVE_CUSTODY com dossiê FOR_REPAIR montado: quem transporta + autoridade + efetivar saída
  | "standard" // RELEASE_IN_PROGRESS: dossiê + quitação + autoridade + gate + consumar
  | "for_repair_out" // RELEASED_FOR_REPAIR: retorno + selo de prazo + comprovante da saída
  | "completed" // RELEASED: comprovante da restituição definitiva
  | "unavailable"; // demais estados (não há ato de liberação disponível)

export function releaseAuctionNotice(stage: ReleaseStage, link: ProcessAuctionLink | null | undefined) {
  if ((stage !== "start" && stage !== "for_repair_prep") || !link) return null;
  const eventName = link.name ?? "nome não informado";
  return { link, eventName, title: `Veículo no leilão: ${eventName}` };
}

export function resolveReleaseStage(status: ImpoundStatus, release: ReleaseDto | null): ReleaseStage {
  if (status === "RELEASED") return "completed";
  if (status === "RELEASED_FOR_REPAIR") return "for_repair_out";
  // A liberação já lida como concluída vale mais que a ficha ainda não relida: nunca oferece concluir de novo.
  if (status === "RELEASE_IN_PROGRESS") return release?.status === "COMPLETED" ? "completed" : "standard";
  if (status === "ACTIVE_CUSTODY") return release && release.kind === "FOR_REPAIR" ? "for_repair_prep" : "start";
  return "unavailable";
}

// ── Adapters de resposta (camelCase do backend; robusto a snake_case) ────────────────────────────────────────
export function adaptReleaseView(response: unknown): ReleaseView | null {
  const payload = readRecord(response);
  const dataRecord = readRecord(payload?.data);
  if (!dataRecord) return null;
  const release = adaptRelease(dataRecord);
  if (!release) return null;
  const checks = (readArray(payload?.checks) ?? readArray(dataRecord?.checks) ?? [])
    .map((item) => adaptCheck(item))
    .filter((item): item is ReleaseCheckDto => Boolean(item));
  const allowed = readBoolean(readRecord(payload?.approvalUndo), ["allowed"]);
  return { data: { ...release, approval: adaptApproval(payload?.approval), approvalUndo: allowed === undefined ? null : { allowed } }, checks };
}

// Só entra o que a tela entende: tipo desconhecido ou documento sem id não viram opção.
function adaptApproval(input: unknown): ReleaseApproval | null {
  const record = readRecord(input);
  const documentType = readString(record, ["documentType", "document_type"]);
  if (!record || (documentType !== "oficio" && documentType !== "mandado")) return null;
  const documents = (readArray(record.documents) ?? []).flatMap((item): ReleaseApprovalDocument[] => {
    const row = readRecord(item);
    const id = readString(row, ["id"]);
    return id
      ? [{ id, uploadedAt: readString(row, ["uploadedAt", "uploaded_at"]) ?? "", uploadedByName: readString(row, ["uploadedByName", "uploaded_by_name"]) ?? null }]
      : [];
  });
  return {
    documentType,
    documents,
    checkedLegacy: readBoolean(record, ["checkedLegacy", "checked_legacy"]) ?? false,
    samePersonReason: readString(record, ["samePersonReason", "same_person_reason"]) ?? null,
  };
}

export function adaptReleaseData(response: unknown): ReleaseDto | null {
  const payload = readRecord(response);
  return adaptRelease(readRecord(payload?.data) ?? payload);
}

export function adaptSettleResult(response: unknown): SettleResult {
  const payload = readRecord(response);
  const record = readRecord(payload?.data) ?? payload ?? {};
  const settledTotal = readString(record, ["settledTotal", "settled_total"]);
  const settledCount = readNumber(record, ["settledCount", "settled_count"]);
  // Dinheiro: resposta sem o total não prova que o ato foi registrado. Quem chama confere no servidor.
  const settlement = readRecord(record?.settlement);
  const amount = settlement ? readString(settlement, ["amount"]) : null; // ACT_AMOUNT
  if (!settledTotal || !MONEY.test(settledTotal) || settledCount === undefined || (amount !== null && !MONEY.test(amount ?? ""))) throw new SettlementContractError();
  const chargeIds = (readArray(record?.chargeIds) ?? readArray(record?.charge_ids) ?? [])
    .map((value) => (typeof value === "string" ? value : String(value)))
    .filter(Boolean);
  return {
    settledTotal,
    settledCount,
    estornoCount: readNumber(record, ["estornoCount", "estorno_count"]) ?? 0,
    chargeIds,
    titleId: readString(settlement, ["titleId", "title_id"]) ?? null,
    settlementId: readString(settlement, ["id"]) ?? null, // RECEIPT_OF_THIS_ACT
    accountId: readString(settlement, ["accountId"]) ?? null,
    entryId: readString(settlement, ["entryId"]) ?? null,
    paidOn: saoPauloDay(readString(settlement, ["paidAt"])),
    amount: amount ?? null,
    replayed: record.replayed === true,
  };
}

/** O livro do processo soma mais do que entrou neste ato: houve pagamento antes, e ele tem rótulo próprio. */
export const hasEarlierPayments = (result: SettleResult): boolean => result.settledTotal !== (result.amount ?? "0.00");

/** Resposta da quitação fora do contrato: a tela mostra erro, nunca troca o que falta por zero. */
export class SettlementContractError extends Error {
  constructor() {
    super("Resposta da quitação fora do contrato.");
    this.name = "SettlementContractError";
  }
}

const MONEY = /^\d+\.\d{2}$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ACCOUNT_PROBLEMS: readonly unknown[] = ["yard_account_missing", "yard_account_inactive", "account_currency_mismatch", null];

export function adaptSettlementPreview(response: unknown): SettlementPreview {
  const data = readRecord(readRecord(response)?.data);
  const isCount = (value: unknown) => typeof value === "number" && Number.isInteger(value) && value >= 0;
  const isDay = (value: unknown) => typeof value === "string" && ISO_DAY.test(value);
  const account = data?.account === null ? null : readRecord(data?.account);
  const dailyPending = readRecord(data?.dailyPending);
  const valid =
    data !== undefined &&
    (data.kind === "payment" || data.kind === "reconciliation" || data.kind === "nothing_due") &&
    typeof data.amount === "string" &&
    MONEY.test(data.amount) &&
    (data.kind === "payment") === /[1-9]/.test(data.amount) &&
    typeof data.currency === "string" &&
    data.currency !== "" &&
    isCount(data.chargeCount) &&
    isCount(data.reversedDailyCount) &&
    (account === null || (typeof account?.id === "string" && account.id !== "" && typeof account.name === "string")) &&
    ACCOUNT_PROBLEMS.includes(data.accountProblem) &&
    isDay(data.today) &&
    isDay(data.earliestPaidOn) &&
    (data.cashSessionOpen === null || typeof data.cashSessionOpen === "boolean");
  if (!valid) throw new SettlementContractError();
  return {
    kind: data.kind,
    amount: data.amount,
    currency: data.currency,
    chargeCount: data.chargeCount,
    reversedDailyCount: data.reversedDailyCount,
    account: account ? { id: account.id, name: account.name } : null,
    accountProblem: data.accountProblem,
    today: data.today,
    earliestPaidOn: data.earliestPaidOn,
    cashSessionOpen: data.cashSessionOpen,
    dailyPending: typeof dailyPending?.code === "string" && typeof dailyPending.message === "string"
      ? { code: dailyPending.code, message: dailyPending.message }
      : null,
  } as SettlementPreview;
}

export const AMOUNT_NOT_AVAILABLE_MESSAGE = "Valor não disponível para o seu perfil";

/**
 * Recusa da quitação em frase de quem atende o balcão. `null` = motivo que o contrato não prevê: não dá para afirmar que
 * nada foi gravado, e quem chama trata como resposta que não chegou.
 */
export function settlementRefusalMessage(reason: string | null | undefined, status?: number): string | null {
  if (reason === "charge_discount_exceeds_net") return "Há um desconto anterior acima do valor do encargo. Confira os lançamentos na guia de débitos.";
  switch (reason) {
    case "amount_mismatch":
      return "O valor em aberto mudou. Confira o valor novo com quem está pagando.";
    case "no_pending_charges":
      return "Não há mais nada em aberto neste veículo: o débito já foi quitado em outro registro. Confira os recebimentos antes de receber de novo.";
    case "duplicate_action":
      return "Este envio já tinha sido usado em outro registro. Confira os dados e registre de novo.";
    case "settlement_reversed":
      return "Ela foi estornada depois de registrada, e o débito voltou a ficar em aberto. Para receber, registre outra.";
    case "ledger_conflict_retry":
      return "Outra pessoa alterou os débitos deste veículo ao mesmo tempo, e nada foi gravado. Envie de novo.";
    case "receipt_identity_incomplete":
      return "Complete o nome do proprietário, a placa, o modelo e a cor na ficha do veículo antes de receber."
    case "settle_after_auction_list":
      return "Este veículo já entrou em um lote de leilão. A quitação não é mais feita por aqui.";
    case "legacy_billed_period_unconfirmed":
      return "Este veículo veio do sistema antigo e ainda está em conferência. Conclua a conferência antes de receber.";
    case "fiscal_rito_required":
      return "Há nota fiscal ativa neste processo e a quitação acertaria diárias já faturadas. Resolva a nota antes de receber.";
    case "settlement_date_in_future":
      return "A data do pagamento não pode ser depois de hoje.";
    case "settlement_date_before_freeze":
      return "A data do pagamento não pode ser antes do dia em que a liberação foi iniciada.";
    case "settlement_cash_date_not_today":
      return "Dinheiro só é registrado com a data de hoje, porque entra no caixa aberto agora. Confira e registre de novo.";
    case "period_closed":
      return "O mês desta data já foi fechado no Financeiro. Use uma data de um mês aberto ou fale com o Financeiro.";
    case "invalid_account_reference":
      return "A conta de recebimento do pátio mudou enquanto a janela estava aberta. Confira a conta e registre de novo.";
    case "account_inactive":
    case "yard_account_inactive":
      return "A conta de recebimento deste pátio está desativada. Peça ao gestor para reativar ou trocar em Pátios.";
    case "yard_account_missing":
      return "Este pátio não tem conta de recebimento. Peça ao gestor para cadastrar em Pátios.";
    case "currency_mismatch":
    case "account_currency_mismatch":
      return "A conta de recebimento deste pátio é de outra moeda. Peça ao gestor para trocar em Pátios.";
    case "cash_session_required":
      return "Para receber em dinheiro, o caixa do pátio precisa estar aberto.";
    case "cheque_required":
      return "Cheque não é recebido por aqui. Registre o cheque no Financeiro.";
    case "hosted_checkout_required":
    case "grouped_multimeans_historical_only":
    case "invalid_charge_selection":
    case "required_field":
    case "unknown_field":
    case "invalid_amount":
    case "invalid_date":
    case "invalid_payment_method":
    case "invalid_uuid":
    case "invalid_charge_ids":
      return "O servidor não aceitou os dados deste envio, e nada foi gravado. Confira o preenchimento e, se continuar, recarregue a página.";
    case "module_not_enabled":
      return "O módulo Pátios está desligado nesta organização. Fale com o administrador.";
    case "screen_permission_required":
      return SCREEN_OPERATION_DENIED_MESSAGE;
    case "permission_required":
      return "Seu perfil não registra quitação. Peça ao administrador da organização para conferir o acesso.";
    case "process_not_found":
      return "Este processo não está disponível para você.";
    default:
      if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
      if (status === 403) return "Seu perfil não registra quitação. Peça ao administrador da organização para conferir o acesso.";
      if (status === 404) return "Este processo não está disponível para você.";
      return null;
  }
}

function adaptRelease(input: Record<string, unknown> | undefined): ReleaseDto | null {
  if (!input) return null;
  const id = readString(input, ["id"]);
  if (!id) return null;
  const kind = coerceKind(readString(input, ["kind"]));
  const status = coerceStatus(readString(input, ["status"]));
  const relationship = coerceRelationship(readString(input, ["recipientRelationship", "recipient_relationship"]));
  const mode = readString(input, ["transportMode", "transport_mode"]);
  const transportMode = mode && mode in TRANSPORT_MODE_LABELS ? (mode as TransportMode) : null;
  return {
    id,
    // Sem versão na resposta, a tela manda vazio e o servidor recusa: nunca grava às cegas.
    version: readString(input, ["version"]) ?? "",
    processId: readString(input, ["processId", "process_id"]) ?? "",
    kind,
    kindLabel: readString(input, ["kindLabel"]) ?? getReleaseKindLabel(kind),
    status,
    statusLabel: readString(input, ["statusLabel"]) ?? getReleaseStatusLabel(status),
    authorityApprovedBy: readString(input, ["authorityApprovedBy", "authority_approved_by"]) ?? null,
    authorityApprovedAt: readString(input, ["authorityApprovedAt", "authority_approved_at"]) ?? null,
    authorityReference: readString(input, ["authorityReference", "authority_reference"]) ?? null,
    authorityNote: readString(input, ["authorityNote", "authority_note"]) ?? null,
    approvedWithoutDocument: readBoolean(input, ["approvedWithoutDocument", "approved_without_document"]) ?? false,
    approvedBySamePerson: readBoolean(input, ["approvedBySamePerson", "approved_by_same_person"]) ?? false,
    recipientName: readString(input, ["recipientName", "recipient_name"]) ?? null,
    recipientDocument: readString(input, ["recipientDocument", "recipient_document"]) ?? null,
    recipientRelationship: relationship,
    recipientPartyId: readString(input, ["recipientPartyId", "recipient_party_id"]) ?? null,
    invoiceRecipientRole: (readString(input, ["invoiceRecipientRole", "invoice_recipient_role"]) as ReleaseDto["invoiceRecipientRole"]) ?? null,
    invoiceRecipientRoleLabel: readString(input, ["invoiceRecipientRoleLabel", "invoice_recipient_role_label"]) ?? null,
    transportMode,
    transportModeLabel: readString(input, ["transportModeLabel"]) ?? (transportMode ? TRANSPORT_MODE_LABELS[transportMode] : null),
    carrierPlate: readString(input, ["carrierPlate", "carrier_plate"]) ?? null,
    releaseDateInformed: readString(input, ["releaseDateInformed", "release_date_informed"]) ?? null,
    recipientPhone: readString(input, ["recipientPhone", "recipient_phone"]) ?? null,
    recipientPostalCode: readString(input, ["recipientPostalCode", "recipient_postal_code"]) ?? null,
    recipientStreet: readString(input, ["recipientStreet", "recipient_street"]) ?? null,
    recipientNumber: readString(input, ["recipientNumber", "recipient_number"]) ?? null,
    recipientComplement: readString(input, ["recipientComplement", "recipient_complement"]) ?? null,
    recipientNeighborhood: readString(input, ["recipientNeighborhood", "recipient_neighborhood"]) ?? null,
    recipientCity: readString(input, ["recipientCity", "recipient_city"]) ?? null,
    recipientState: readString(input, ["recipientState", "recipient_state"]) ?? null,
    recipientRelationshipLabel:
      readString(input, ["recipientRelationshipLabel"]) ?? (relationship ? getRelationshipLabel(relationship) : null),
    releasedAt: readString(input, ["releasedAt", "released_at"]) ?? null,
    legacyPaidInFull: readBoolean(input, ["legacyPaidInFull"]),
    repairDeadline: readString(input, ["repairDeadline", "repair_deadline"]) ?? null,
    repairOverdue: readBoolean(input, ["repairOverdue", "repair_overdue"]) ?? false,
    settledTotal: readString(input, ["settledTotal", "settled_total"]) ?? null,
    createdBy: readString(input, ["createdBy", "created_by"]) ?? null,
    updatedBy: readString(input, ["updatedBy", "updated_by"]) ?? null,
    createdAt: readString(input, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(input, ["updatedAt", "updated_at"]) ?? new Date().toISOString(),
  };
}

// Resposta do POST /release/checks: `{ data: check }` (release.controller.ts). A tela aplica ESTE estado (o do
// servidor), em vez de confiar no que o checkbox do navegador mostra.
export function adaptReleaseCheckResponse(response: unknown): ReleaseCheckDto | null {
  const payload = readRecord(response);
  return adaptCheck(readRecord(payload?.data) ?? payload);
}

// Aplica, na lista, o estado GRAVADO de um requisito (mesmo `code`). Só o que a gravação muda vem da resposta
// (atendido, nota, quem e quando); rótulo e obrigatoriedade continuam os da lista (snapshot do perfil, I9).
export function mergeReleaseCheck(checks: readonly ReleaseCheckDto[], saved: ReleaseCheckDto): ReleaseCheckDto[] {
  return checks.map((check) =>
    check.code === saved.code
      ? {
          ...check,
          satisfied: saved.satisfied,
          note: saved.note,
          checkedBy: saved.checkedBy,
          checkedAt: saved.checkedAt,
          updatedAt: saved.updatedAt,
        }
      : check,
  );
}

function adaptCheck(input: unknown): ReleaseCheckDto | null {
  const item = readRecord(input);
  if (!item) return null;
  const id = readString(item, ["id"]);
  const code = readString(item, ["code"]);
  if (!id || !code) return null;
  return {
    id,
    releaseId: readString(item, ["releaseId", "release_id"]) ?? "",
    code,
    label: readString(item, ["label"]) ?? code,
    required: readBoolean(item, ["required"]) ?? false,
    satisfied: readBoolean(item, ["satisfied"]) ?? false,
    note: readString(item, ["note"]) ?? null,
    attachmentId: readString(item, ["attachmentId", "attachment_id"]) ?? null,
    checkedBy: readString(item, ["checkedBy", "checked_by"]) ?? null,
    checkedAt: readString(item, ["checkedAt", "checked_at"]) ?? null,
    createdAt: readString(item, ["createdAt", "created_at"]) ?? new Date().toISOString(),
    updatedAt: readString(item, ["updatedAt", "updated_at"]) ?? new Date().toISOString(),
  };
}

function coerceKind(value: string | undefined): ReleaseKind {
  return value && RELEASE_KINDS.includes(value as ReleaseKind) ? (value as ReleaseKind) : "STANDARD";
}

function coerceStatus(value: string | undefined): ReleaseStatus {
  return value && RELEASE_STATUSES.includes(value as ReleaseStatus) ? (value as ReleaseStatus) : "IN_PROGRESS";
}

function coerceRelationship(value: string | undefined): RecipientRelationship | null {
  return value && RELATIONSHIPS.includes(value as RecipientRelationship) ? (value as RecipientRelationship) : null;
}

function readArray(value: unknown): unknown[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function readString(input: Record<string, unknown> | undefined, keys: readonly string[]): string | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function readNumber(input: Record<string, unknown> | undefined, keys: readonly string[]): number | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function readBoolean(input: Record<string, unknown> | undefined, keys: readonly string[]): boolean | undefined {
  if (!input) return undefined;
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "boolean") return value;
    if (value === "true") return true;
    if (value === "false") return false;
  }
  return undefined;
}

// B-LEG-IMPRESSOS-F2b — termo de liberação (GET …/release/term). Lê SÓ as chaves do contrato da F2a (allowlist); o
// texto vai para a folha como o servidor o mandou (sem trim, sem desmascarar). Envelope sem os blocos → null (a tela
// mostra o erro; nunca fabrica um termo).
export function adaptReleaseTerm(response: unknown): ReleaseTerm | null {
  const data = readRecord(readRecord(response)?.data);
  const issuer = readRecord(data?.issuer);
  const letterhead = readRecord(data?.letterhead);
  const vehicle = readRecord(data?.vehicle);
  const recipient = readRecord(data?.recipient);
  const yard = readRecord(data?.yard);
  const amount = readRecord(data?.amount);
  const charges = readRecord(data?.charges);
  if (!data || !issuer || !letterhead || !vehicle || !recipient || !yard || !amount) return null;
  const text = (input: Record<string, unknown>, key: string): string => (typeof input[key] === "string" ? (input[key] as string) : "");
  const nullableText = (input: Record<string, unknown>, key: string): string | null => (typeof input[key] === "string" ? (input[key] as string) : null);
  const instant = (input: Record<string, unknown>, key: string): string | null => (typeof input[key] === "string" && (input[key] as string) ? (input[key] as string) : null);
  const chargeItems = (readArray(charges?.items) ?? [])
    .map((item) => readRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      name: text(item, "name"),
      billingModeLabel: text(item, "billingModeLabel"),
      quantity: text(item, "quantity"),
      maxQuantity: instant(item, "maxQuantity"),
      unitAmount: nullableText(item, "unitAmount"),
      total: nullableText(item, "total"),
      periodText: instant(item, "periodText"),
    }));
  return {
    kind: coerceKind(readString(data, ["kind"])),
    titleVariant: text(data, "titleVariant"),
    issuer: { legalName: text(issuer, "legalName"), document: text(issuer, "document"), configured: issuer.configured === true },
    letterhead: {
      source: letterhead.source === "YARD" ? "YARD" : "BRANCH",
      branchId: instant(letterhead, "branchId"),
      hasLogo: letterhead.hasLogo === true,
      address: text(letterhead, "address"),
      phone: text(letterhead, "phone"),
      email: text(letterhead, "email"),
    },
    vehicle: {
      enteredDate: text(vehicle, "enteredDate"),
      enteredTime: text(vehicle, "enteredTime"),
      origin: text(vehicle, "origin"),
      removalDocumentNumber: text(vehicle, "removalDocumentNumber"),
      typeName: text(vehicle, "typeName"),
      plate: text(vehicle, "plate"),
      brand: text(vehicle, "brand"),
      model: text(vehicle, "model"),
      color: text(vehicle, "color"),
      chassis: text(vehicle, "chassis"),
      renavam: text(vehicle, "renavam"),
      ownerName: text(vehicle, "ownerName"),
      ownerDocument: text(vehicle, "ownerDocument"),
    },
    recipient: {
      name: text(recipient, "name"),
      document: text(recipient, "document"),
      documentKind: recipient.documentKind === "FOREIGN" ? "FOREIGN" : "CPF_CNPJ",
      phone: text(recipient, "phone"),
    },
    yard: { addressLine: text(yard, "addressLine"), neighborhood: text(yard, "neighborhood"), cityState: text(yard, "cityState"), city: text(yard, "city"), ...(instant(yard, "timeZone") ? { timeZone: text(yard, "timeZone") } : {}) },
    amount: { receivedTotal: nullableText(amount, "receivedTotal"), paidAt: instant(amount, "paidAt"), releasedAt: instant(amount, "releasedAt") },
    charges: charges
      ? {
          items: chargeItems,
          showMaxQuantity: charges.showMaxQuantity === true,
          showPeriod: charges.showPeriod === true,
          total: nullableText(charges, "total"),
          currency: nullableText(charges, "currency"),
          observation: text(charges, "observation"),
        }
      : null,
    personalDataMasked: data.personalDataMasked === true,
  };
}

// ── B-LEG-M03-04c — conferência do sistema antigo e recibo de quitação ────────────────────────────────────────────────

/** A saída definitiva só abre com a conferência resolvida: sem leitura, pendente ou divergente, fica fechada. */
export function isLegacyBilledPeriodOpen(view: LegacyGate | null): boolean {
  return view !== null && ["not_applicable", "confirmed"].includes(view.status);
}

const RECEIPT_MONEY = /^\d+\.\d{2}$/;

/** Resposta fora do contrato vira erro: recibo de dinheiro nunca sai com campo inventado nem valor zerado. */
export class ReceiptContractError extends Error {
  constructor() {
    super("O recibo veio incompleto do servidor.");
    this.name = "ReceiptContractError";
  }
}

function receiptText(input: Record<string, unknown> | undefined, key: string): string {
  const value = readString(input, [key]);
  if (value === undefined) throw new ReceiptContractError();
  return value;
}

function receiptMoney(input: Record<string, unknown>, key: string, signed = false): string {
  const value = receiptText(input, key);
  const magnitude = signed && value.startsWith("-") ? value.slice(1) : value;
  if (!RECEIPT_MONEY.test(magnitude)) throw new ReceiptContractError();
  return value;
}

function receiptInstant(input: Record<string, unknown>, key: string): string {
  const value = receiptText(input, key);
  if (Number.isNaN(Date.parse(value))) throw new ReceiptContractError();
  return value;
}

export function adaptSettlementReceiptList(response: unknown): SettlementReceiptListItem[] {
  const data = readRecord(response)?.data;
  if (!Array.isArray(data)) throw new ReceiptContractError();
  return data.map((raw) => {
    const item = readRecord(raw);
    // Sem a marca do estorno no corpo, a tela não sabe se o recibo vale.
    if (!item || item.reversedAt === undefined) throw new ReceiptContractError();
    return {
      id: receiptText(item, "id"),
      paidAt: receiptInstant(item, "paidAt"),
      amount: receiptMoney(item, "amount"),
      currency: receiptText(item, "currency"),
      paymentMethod: receiptText(item, "paymentMethod"),
      reversedAt: item.reversedAt === null ? null : receiptInstant(item, "reversedAt"),
    };
  });
}

export function adaptSettlementReceipt(response: unknown): SettlementReceipt {
  const data = readRecord(readRecord(response)?.data);
  if (!data || !Array.isArray(data.lines) || data.reversal === undefined) throw new ReceiptContractError();
  const optional = (input: Record<string, unknown> | undefined, key: string) => readString(input, [key]) ?? null;
  const payer = readRecord(data.payer);
  const letterhead = readRecord(data.letterhead);
  const entry = readRecord(data.entry);
  const call = readRecord(data.call);
  const vehicle = readRecord(data.vehicle);
  const period = readRecord(data.billingPeriod);
  const reversal = data.reversal === null ? null : readRecord(data.reversal);
  if (reversal === undefined) throw new ReceiptContractError();
  return {
    id: receiptText(data, "id"),
    ...(data.dailyGroupingVersion === 1 ? { dailyGroupingVersion: 1 as const } : {}),
    paidAmount: receiptMoney(data, "paidAmount"),
    settledTotal: optional(data, "settledTotal"),
    currency: receiptText(data, "currency"),
    paidAt: receiptInstant(data, "paidAt"),
    paymentMethod: receiptText(data, "paymentMethod"),
    issuedAt: data.issuedAt === undefined ? null : receiptInstant(data, "issuedAt"),
    payerName: receiptText(data, "partyName"),
    ...(typeof data.ownerName === "string" ? { ownerName: data.ownerName } : {}),
    payerDocumentType: optional(payer, "documentType"),
    payerDocument: optional(payer, "document"),
    note: optional(data, "note"),
    letterhead: letterhead
      ? {
          logoAvailable: letterhead.logoAvailable === true,
          legalName: optional(letterhead, "legalName"),
          street: optional(letterhead, "street"),
          number: optional(letterhead, "number"),
          district: optional(letterhead, "district"),
          city: optional(letterhead, "city"),
          state: optional(letterhead, "state"),
          phone: optional(letterhead, "phone"),
          email: optional(letterhead, "email"),
          cnpj: optional(letterhead, "cnpj"),
        }
      : null,
    entry: { date: optional(entry, "date"), time: optional(entry, "time"), timezone: optional(entry, "timezone") },
    entryNotice: optional(data, "entryNotice"),
    origin: optional(call, "origin"),
    removalDocumentNumber: optional(call, "removalDocumentNumber"),
    vehicle: {
      type: optional(vehicle, "type"),
      plate: optional(vehicle, "plate"),
      brand: optional(vehicle, "brand"),
      model: optional(vehicle, "model"),
      color: optional(vehicle, "color"),
      chassis: optional(vehicle, "chassis"),
      renavam: optional(vehicle, "renavam"),
    },
    billingPeriod: { start: optional(period, "start"), end: optional(period, "end") },
    lines: data.lines.map((raw) => {
      const line = readRecord(raw);
      if (!line) throw new ReceiptContractError();
      const chargeId = receiptText(line, "chargeId");
      const kind = optional(line, "kind") ?? undefined;
      const amount = receiptMoney(line, "amount", kind === "ADJUSTMENT");
      return {
        key: amount.startsWith("-") ? `${chargeId}:credit` : chargeId,
        kind,
        kindLabel: receiptText(line, "kindLabel"),
        description: optional(line, "description"),
        refDate: optional(line, "refDate"),
        quantity: optional(line, "quantity"),
        quantityCap: optional(line, "quantityCap"),
        unitAmount: optional(line, "unitAmount"),
        amount,
      };
    }),
    reversedAt: reversal ? receiptInstant(reversal, "reversedAt") : null,
    paidOnline: data.origin === "online",
  };
}

// ── B-LEG-M03-08c — estorno da quitação ───────────────────────────────────────────────────────────────────────────────

export function adaptSettlementReversal(response: unknown): SettlementReversal {
  const data = readRecord(readRecord(response)?.data);
  if (!data) throw new ReceiptContractError();
  return { settlementId: receiptText(data, "settlementId"), reversedAt: receiptInstant(data, "reversedAt") };
}

// Lista do que PODE, a mesma de `REVERSIBLE_PROCESS_STATUSES` no servidor: situação nova nasce sem o botão.
const REVERSIBLE_STATUSES: ReadonlySet<string> = new Set(["RECEPTION", "ACTIVE_CUSTODY", "JUDICIAL_HOLD", "RELEASE_IN_PROGRESS", "AUCTION_ELIGIBLE", "AUCTION_PREP", "LOTTED"]);
const LEFT_STATUSES: ReadonlySet<string> = new Set(["RELEASED_FOR_REPAIR", "RELEASED_BY_COURT", "TRANSFERRED_OUT"]);
export function settlementReversalPlace(status: string): SettlementReversalPlace {
  if (REVERSIBLE_STATUSES.has(status)) return "in_yard"; // REVERSAL_IN_YARD_ONLY
  if (status === "RELEASED") return "released"; // REVERSAL_ASKS_LOCATION: a única saída que o servidor deixa estornar
  return LEFT_STATUSES.has(status) ? "left" : "blocked";
}

export function settlementReversalRefusalMessage(reason: string | null | undefined, status?: number): string {
  switch (reason) {
    case "period_closed":
      return "O mês desta quitação, ou o mês atual, está fechado. Peça ao Financeiro para reabri-lo e tente de novo.";
    case "entry_reconciled":
      return "Este recebimento já foi conciliado com o banco. Desfaça a conciliação no Financeiro e tente de novo.";
    case "fiscal_rito_required":
      return "Há nota fiscal para este processo. Cancele a nota antes de estornar.";
    case "settlement_already_reversed":
      return "Esta quitação já foi estornada.";
    case "settlement_title_changed":
      return "O título desta quitação foi alterado no Financeiro. Nada foi estornado. Peça ao Financeiro para conferir.";
    case "settlement_state_changed":
      return "As cobranças desta quitação mudaram. Nada foi estornado. Confira a guia de débitos e tente de novo.";
    case "reversal_needs_daily_review":
      return "Há diárias devidas que não puderam ser lançadas, por falta de serviço de diária ou de tarifa. Nada foi estornado. Peça ao gestor para configurar a tarifa e tente de novo.";
    case "reversal_not_allowed":
      return "O veículo não está mais no pátio ou o processo mudou de situação. Nada foi estornado.";
    case "spot_not_available":
    case "spot_not_free":
      return "A vaga escolhida não está mais livre. Nada foi estornado. Escolha outra vaga.";
    case "reversal_return_in_progress":
      return "Este veículo já voltou em outro processo, e a saída deste não pode mais ser desfeita. Nada foi estornado. Se ele saiu mesmo por este processo, escolha “Já foi embora”.";
    case "online_settlement_refund_required":
      return "Este valor foi pago pela internet. A devolução é feita pela cobrança on-line, não por aqui.";
    case "duplicate_action":
      return "Este envio já foi usado com outros dados. Feche a janela, confira o recibo e comece de novo.";
    case "ledger_conflict_retry":
      return "Outra pessoa movimentou este recebimento ao mesmo tempo. Nada foi gravado. Envie de novo.";
    case "cash_session_required":
      return "O valor foi recebido em dinheiro e o caixa deste pátio está fechado. Abra o caixa e tente de novo.";
    case "cash_session_closed":
      return "O caixa deste pátio foi fechado durante o estorno. Nada foi estornado. Abra o caixa e tente de novo.";
    case "cash_drawer_insufficient":
      return "Não há dinheiro suficiente na gaveta deste pátio para devolver o valor. Confira o caixa e tente de novo.";
    case "settlement_not_found":
      return "Este recibo não está disponível para você.";
    case "yard_transfer_in_transit":
      return YARD_TRANSFER_IN_TRANSIT_MESSAGE;
    case "screen_permission_required":
      return SCREEN_OPERATION_DENIED_MESSAGE;
    default:
      return status === 401 || status === 403
        ? "O seu perfil não pode estornar esta quitação. Nada foi alterado."
        : "O estorno foi recusado. Nada foi alterado. Atualize a ficha do veículo e tente de novo.";
  }
}

const RECEIPT_METHOD_LABELS: Readonly<Record<string, string>> = {
  counter_received: "Balcão, sem meio informado",
  pix: "Pix",
  card: "Cartão",
  transfer: "Transferência",
  boleto: "Boleto",
  cash: "Dinheiro",
  check: "Cheque",
};
export const receiptMethodLabel = (method: string): string => (Object.hasOwn(RECEIPT_METHOD_LABELS, method) ? RECEIPT_METHOD_LABELS[method] : "Outro meio");

// O recibo sai sempre no fuso do pátio, nunca no do navegador: reimpresso em outro lugar, o dia é o mesmo.
export const RECEIPT_DEFAULT_TIMEZONE = SAO_PAULO_TIME_ZONE;
export function formatReceiptInstant(value: string, timezone: string | null, withTime = false): string {
  const options: Intl.DateTimeFormatOptions = {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" } : {}),
  };
  const format = (timeZone: string) => new Intl.DateTimeFormat("pt-BR", { ...options, timeZone }).format(new Date(value)).replace(",", "");
  try {
    return format(timezone ?? RECEIPT_DEFAULT_TIMEZONE);
  } catch {
    return format(RECEIPT_DEFAULT_TIMEZONE);
  }
}
