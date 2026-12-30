import { isMockMode } from "../../../config/env";
import { ApiError, apiBlobRequest, apiRequest, type ApiErrorReleaseConflict } from "../../../services/api/client";
import {
  adaptCarrierCheck,
  adaptReleaseCheckResponse,
  adaptReleaseData,
  adaptReleaseTerm,
  adaptReleaseView,
  adaptSettlementPreview,
  adaptSettlementReceipt,
  adaptSettlementReceiptList,
  adaptSettlementReversal,
  adaptSettleResult,
  ReceiptContractError,
  releaseActionErrorMessage,
  SettlementContractError,
} from "./release.adapter";
import type {
  ApproveInput,
  CarrierCheckDto,
  ForRepairInput,
  RecipientContactKey,
  RecipientInput,
  ReleaseApiContext,
  ReleaseCheckDto,
  ReleaseDto,
  ReleaseTerm,
  ReleaseView,
  RevertInput,
  SettlementPreview,
  SettlementReceipt,
  SettlementReceiptListItem,
  SettlementReversal,
  SettlementReversalBody,
  SettleResult,
  TransportInput,
  UndoApprovalInput,
} from "./release.types";

// Ω5P PR-11 — cliente da Liberação I5. TODAS as chamadas passam pelo cliente HTTP COMPARTILHADO (`apiRequest`:
// base URL, Bearer, headers de mock, refresh-retry de 401 + limpeza de sessão) — MESMO caminho de
// transição/allocate/settle. A UI NÃO reimplementa regra: o gate I5, o freeze e a hash-chain vivem no backend.

// Erro tipado da ação de liberação — carrega o `reason` do corpo do backend (o cliente HTTP guarda `reason` no
// ApiError; aqui o embrulhamos numa mensagem PT-BR white-label, MESMO padrão do TransitionError/fsm.ts). NÃO vaza
// corpo cru para a UI.
export class ReleaseActionError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
    readonly conflict?: ApiErrorReleaseConflict,
    discountLimitMessage?: string,
  ) {
    super(discountLimitMessage ?? releaseErrorMessage(reason, status));
    this.name = "ReleaseActionError";
  }
}

// B-LEG-M01-05 (05c, D6) — as duas recusas da idempotência da revogação (o id ausente ou inválido, e o mesmo id com
// outros dados), em frase de negócio. As demais seguem `releaseActionErrorMessage`.
function releaseErrorMessage(reason: string | null, status: number): string {
  switch (reason) {
    case "invalid_client_action_id":
      return "Não foi possível identificar este envio. Recarregue o dossiê e tente de novo.";
    case "revert_client_action_payload_mismatch":
      return "Este envio já foi registrado com outros dados. Recarregue o dossiê.";
    // B-SUPERVISOR-AUTORIZA-SAIDA — as recusas da autorização dada por dentro.
    case "authority_reference_required":
      return "Informe o número do documento de liberação.";
    case "release_document_required":
      return "O documento escolhido não serve ou não está mais guardado. Escolha ou anexe o documento desta passagem do veículo.";
    case "release_second_person_required":
      return "Você conferiu a cobrança do sistema antigo deste veículo: peça a outra pessoa para autorizar ou escreva o motivo.";
    // B-AUTORIZACAO-INTERNA-DESFAZER — as recusas de desfazer a autorização da saída.
    case "undo_reason_invalid":
      return "Escreva o motivo com pelo menos 3 letras e até 500 caracteres.";
    case "undo_client_action_payload_mismatch":
      return "Este pedido já foi registrado com outro motivo. Confira a linha do tempo do veículo.";
    case "vehicle_already_left":
      return "O veículo já saiu do pátio. A autorização não pode mais ser desfeita.";
    case "release_approved_in_portal":
      return "Esta autorização foi dada pela autoridade, no portal dela. Aqui ela não se desfaz.";
    case "release_approval_changed":
      return "O veículo foi autorizado de novo enquanto esta tela estava aberta. Confira a autorização que vale agora.";
    case "release_undo_not_allowed":
      return "Só quem autorizou, ou quem pode estornar liberações, desfaz esta autorização.";
    case "approval_already_undone":
      return "Esta autorização já foi desfeita.";
    default:
      return releaseActionErrorMessage(reason, status);
  }
}

function releasePath(processId: string, suffix = ""): string {
  return `/impound-processes/${encodeURIComponent(processId)}/release${suffix}`;
}

// Traduz o ApiError do cliente HTTP no erro tipado da fatia (preserva o reason discriminador do backend).
function rethrow(error: unknown): never {
  if (error instanceof ApiError) {
    const discountLimitMessage = error.reason === "charge_discount_exceeds_net" ? error.safeMessage : undefined;
    throw new ReleaseActionError(error.status, error.reason ?? null, error.releaseConflict, discountLimitMessage);
  }
  throw error;
}

// GET /impound-processes/:id/release (impound:read): a liberação em curso ou, depois da saída, a concluída (data e
// comprovante). 404 release_not_found → null (EmptyState honesto). D-007:
// modo mock → null (nunca fabrica uma liberação).
export async function getRelease(context: ReleaseApiContext, processId: string): Promise<ReleaseView | null> {
  if (isMockMode() || !processId) return null;
  try {
    const response = await apiRequest<unknown>(releasePath(processId), context);
    return adaptReleaseView(response);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

// B-LEG-IMPRESSOS-F2b — GET do termo de liberação (F2a): impound:read na rota, release:process e a alçada do pátio
// no servidor. Lança o erro tipado (403 → acesso não permitido; 404/5xx → erro com "tentar de novo"); resposta sem o
// contrato → erro, nunca termo fabricado. D-007: modo mock → null (a tela mostra que o termo não está disponível).
export async function getReleaseTerm(context: ReleaseApiContext, processId: string): Promise<ReleaseTerm | null> {
  if (isMockMode()) return null;
  try {
    const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/release/term`, context);
    const term = adaptReleaseTerm(response);
    if (!term) throw new ReleaseActionError(502, "term_contract_invalid");
    return term;
  } catch (error) {
    if (error instanceof ReleaseActionError) throw error;
    rethrow(error);
  }
}

// POST /release/start (impound:transition) — salto A: abre a liberação + freeze T_stop, já com quem retira (F22). 409 já-em-curso / freeze
// retroativo → PT-BR.
export async function startRelease(context: ReleaseApiContext, processId: string, input: RecipientInput = {}): Promise<ReleaseView | null> {
  try {
    const response = await apiRequest<unknown>(releasePath(processId, "/start"), { ...context, method: "POST", body: toRecipientBody(input) });
    return adaptReleaseView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /release/recipient (release:process) — quem retira (nome + documento + relação).
export async function setRecipient(context: ReleaseApiContext, processId: string, input: RecipientInput): Promise<ReleaseDto | null> {
  try {
    const response = await apiRequest<unknown>(releasePath(processId, "/recipient"), { ...context, method: "POST", body: toRecipientBody(input) });
    return adaptReleaseData(response);
  } catch (error) {
    rethrow(error);
  }
}

// GET /release/carrier-check (release:process) — situação do reboque pela placa, sem gravar nada. Resposta fora do contrato
// é erro: a tela nunca pode ler "autorizado" de uma resposta que não entendeu.
export async function checkCarrier(context: ReleaseApiContext, processId: string, plate: string): Promise<CarrierCheckDto> {
  try {
    const response = await apiRequest<unknown>(releasePath(processId, `/carrier-check?plate=${encodeURIComponent(plate)}`), context);
    const check = adaptCarrierCheck(response);
    if (!check) throw new ReleaseActionError(502, "carrier_check_contract_invalid");
    return check;
  } catch (error) {
    if (error instanceof ReleaseActionError) throw error;
    rethrow(error);
  }
}

// POST /release/transport (release:process) — como o veículo sai (conveniado, ou terceiro com a placa do reboque).
export async function setTransport(context: ReleaseApiContext, processId: string, input: TransportInput): Promise<ReleaseDto | null> {
  try {
    const body: Record<string, unknown> = { transport_mode: input.transportMode, expected_version: input.expectedVersion };
    if (input.transportMode === "THIRD_PARTY" && input.carrierPlate) body.carrier_plate = input.carrierPlate;
    const response = await apiRequest<unknown>(releasePath(processId, "/transport"), { ...context, method: "POST", body });
    return adaptReleaseData(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /release/checks (release:process) — marca UM requisito do checklist (code/satisfied/note?).
export async function setRequirementCheck(
  context: ReleaseApiContext,
  processId: string,
  input: { readonly code: string; readonly satisfied: boolean; readonly note?: string },
): Promise<ReleaseCheckDto | null> {
  try {
    const body: Record<string, unknown> = { code: input.code, satisfied: input.satisfied };
    if (input.note?.trim()) body.note = input.note.trim();
    const response = await apiRequest<unknown>(releasePath(processId, "/checks"), { ...context, method: "POST", body });
    // O estado GRAVADO volta na resposta: a tela aplica este, não o que o checkbox do navegador mostra.
    return adaptReleaseCheckResponse(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /release/approve (release:approve) — autorização da saída com o documento guardado (idempotente).
export async function approveRelease(context: ReleaseApiContext, processId: string, input: ApproveInput): Promise<ReleaseDto | null> {
  try {
    const body: Record<string, unknown> = {};
    if (input.documentId) body.document_id = input.documentId;
    if (input.samePersonReason?.trim()) body.same_person_reason = input.samePersonReason.trim();
    if (input.authorityReference?.trim()) body.authority_reference = input.authorityReference.trim();
    if (input.authorityNote?.trim()) body.authority_note = input.authorityNote.trim();
    const response = await apiRequest<unknown>(releasePath(processId, "/approve"), { ...context, method: "POST", body });
    return adaptReleaseData(response);
  } catch (error) {
    rethrow(error);
  }
}

// Recusas que tentar de novo não resolve: o veículo saiu, a autorização já não está de pé ou não é desta pessoa.
const FINAL_UNDO_REFUSALS: ReadonlySet<string | null> = new Set([
  "vehicle_already_left", "release_not_active", "approval_already_undone", "release_approved_in_portal",
  "release_undo_not_allowed", "process_not_found", "undo_client_action_payload_mismatch",
]);

export function isFinalUndoRefusal(reason: string | null): boolean {
  return FINAL_UNDO_REFUSALS.has(reason);
}

// POST /release/approve/undo — desfaz a autorização dada por dentro, com o motivo. A liberação segue aberta; quem pode, e
// até quando, é o servidor que decide. O painel relê, não adapta a resposta.
export async function undoApproval(context: ReleaseApiContext, processId: string, input: UndoApprovalInput): Promise<void> {
  try {
    const body = { reason: input.reason.trim(), approved_at: input.approvedAt, client_action_id: input.clientActionId };
    await apiRequest<unknown>(releasePath(processId, "/approve/undo"), { ...context, method: "POST", body });
  } catch (error) {
    // Sem autorização de pé, aqui, quer dizer que outra pessoa já desfez; no resto da tela quer dizer que falta autorizar.
    if (error instanceof ApiError && error.reason === "release_authority_missing") throw new ReleaseActionError(error.status, "approval_already_undone");
    rethrow(error);
  }
}

// POST /release/revert (release:revert + impound:transition) — B-LEG-M09-05: REVOGA o ato da autoridade (append-only;
// título, nota e cobrança nunca são revertidos). Quem aprovou não revoga (409 release_authority_self_revert) e documento
// fiscal vivo barra a revogação (422 fiscal_rito_required): a UI não reimplementa nada disso, só traduz a recusa. Em
// sucesso a liberação sai dos status ativos e o processo volta à custódia ativa — o painel relê, não adapta a resposta.
export async function revertRelease(context: ReleaseApiContext, processId: string, input: RevertInput): Promise<void> {
  try {
    const body = { reason: input.reason.trim(), reference: input.reference.trim(), client_action_id: input.clientActionId };
    await apiRequest<unknown>(releasePath(processId, "/revert"), { ...context, method: "POST", body });
  } catch (error) {
    rethrow(error);
  }
}

// A mesma rota depois da saída (release:revert + impound:transition + impound:create): a liberação continua concluída e nasce o
// processo de retorno, que volta em `returnProcessId`. `null`: a resposta não trouxe o retorno.
export async function revokeExit(context: ReleaseApiContext, processId: string, input: RevertInput): Promise<string | null> {
  try {
    const body = { reason: input.reason.trim(), reference: input.reference.trim(), client_action_id: input.clientActionId };
    const response = await apiRequest<{ readonly returnProcessId?: unknown } | null>(releasePath(processId, "/revert"), { ...context, method: "POST", body });
    const returned = response?.returnProcessId;
    return typeof returned === "string" && returned ? returned : null;
  } catch (error) {
    rethrow(error);
  }
}

// POST /release/consume (impound:transition) — salto B: consuma a liberação (I5 real). 409 IMPOUND_GUARD_FAILED
// (5 reasons) → PT-BR; o painel recarrega o dossiê (a UI é hint, o backend enforça).
export async function consumeRelease(context: ReleaseApiContext, processId: string, expectedVersion: string): Promise<ReleaseView | null> {
  try {
    const response = await apiRequest<unknown>(releasePath(processId, "/consume"), { ...context, method: "POST", body: { expected_version: expectedVersion } });
    return adaptReleaseView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /release/for-repair/start (impound:transition) — art. 271 §2º. Idempotente-para-frente: 1ª chamada MONTA o
// dossiê FOR_REPAIR (repair_deadline ≤60d); 2ª (dossiê pronto) dispara a SAÍDA. 409 repair_deadline_invalid → PT-BR.
export async function startForRepair(context: ReleaseApiContext, processId: string, input: ForRepairInput = {}): Promise<ReleaseView | null> {
  try {
    const body = toRecipientBody(input);
    if (input.repairDeadline?.trim()) body.repair_deadline = input.repairDeadline.trim();
    const response = await apiRequest<unknown>(releasePath(processId, "/for-repair/start"), { ...context, method: "POST", body });
    return adaptReleaseView(response);
  } catch (error) {
    rethrow(error);
  }
}

// POST /release/for-repair/return (impound:transition) — retorno do reparo (RELEASED_FOR_REPAIR→ACTIVE_CUSTODY).
export async function returnFromRepair(context: ReleaseApiContext, processId: string): Promise<ReleaseView | null> {
  try {
    const response = await apiRequest<unknown>(releasePath(processId, "/for-repair/return"), { ...context, method: "POST", body: {} });
    return adaptReleaseView(response);
  } catch (error) {
    rethrow(error);
  }
}

// GET /impound-processes/:id/charges/settlement-preview (as DUAS chaves do ato): o valor, a conta e as datas que a
// quitação aceita agora. Só leitura.
export async function getSettlementPreview(context: ReleaseApiContext, processId: string): Promise<SettlementPreview> {
  try {
    return adaptSettlementPreview(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/charges/settlement-preview`, context));
  } catch (error) {
    rethrow(error);
  }
}

// POST /impound-processes/:id/charges/settle (charging:settle) — QUITAÇÃO manual (SEM PSP/PIX, D-Ω5P-07). A
// aritmética/reconciliação vive no backend; a UI devolve o valor da prévia e só exibe o resultado.
export async function settleCharges(context: ReleaseApiContext, processId: string, body: Record<string, unknown>): Promise<SettleResult> {
  try {
    const response = await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/charges/settle`, {
      ...context,
      method: "POST",
      body,
    });
    const result = adaptSettleResult(response);
    // Pagamento sem o valor do ato não prova o que entrou: quem chama confere no servidor.
    if (body.payment_method !== undefined && result.amount === null) throw new SettlementContractError();
    return result;
  } catch (error) {
    rethrow(error);
  }
}

// B-LEG-M03-04c — as três leituras do recibo de quitação (`impound:read` + `screen:financial_receipt_detail`). O recibo é o
// retrato gravado no ato: reimprimir nunca recalcula. No modo demonstração não há recibo.
export async function listSettlementReceipts(context: ReleaseApiContext, processId: string): Promise<SettlementReceiptListItem[]> {
  if (isMockMode()) return [];
  try {
    return adaptSettlementReceiptList(await apiRequest<unknown>(`/impound-processes/${encodeURIComponent(processId)}/settlement-receipts`, context));
  } catch (error) {
    rethrow(error);
  }
}

const receiptPath = (processId: string, receiptId: string) => `/impound-processes/${encodeURIComponent(processId)}/settlement-receipt/${encodeURIComponent(receiptId)}`;

export async function getSettlementReceipt(context: ReleaseApiContext, processId: string, receiptId: string): Promise<SettlementReceipt> {
  try {
    const receipt = adaptSettlementReceipt(await apiRequest<unknown>(receiptPath(processId, receiptId), context));
    // Recibo de outro ato é documento errado com cara de certo.
    if (receipt.id !== receiptId) throw new ReceiptContractError();
    return receipt;
  } catch (error) {
    rethrow(error);
  }
}

export type SettlementReversalSpot = { readonly id: string; readonly label: string };

export async function listSettlementReversalSpots(
  context: ReleaseApiContext,
  processId: string,
  receiptId: string,
): Promise<readonly SettlementReversalSpot[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<{ readonly data: readonly SettlementReversalSpot[] }>(
    `${receiptPath(processId, receiptId)}/reverse/spots`,
    context,
  );
  if (!Array.isArray(response?.data) ||
      response.data.some((spot) => typeof spot?.id !== "string" || typeof spot.label !== "string")) {
    throw new Error("invalid_settlement_reversal_spots");
  }
  return response.data;
}

// B-LEG-M03-08c — POST …/reverse (`charging:reverse_settlement` + `screen:impound_settlement`). Repetir o mesmo corpo é
// seguro: o servidor devolve o estorno já gravado.
export async function reverseSettlement(context: ReleaseApiContext, processId: string, receiptId: string, body: SettlementReversalBody): Promise<SettlementReversal> {
  try {
    const reversal = adaptSettlementReversal(await apiRequest<unknown>(`${receiptPath(processId, receiptId)}/reverse`, { ...context, method: "POST", body }));
    if (reversal.settlementId !== receiptId) throw new ReceiptContractError();
    return reversal;
  } catch (error) {
    rethrow(error);
  }
}

/** O logotipo guardado com o recibo, como endereço local da imagem. Quem chama libera o endereço. */
export async function fetchSettlementReceiptLogoUrl(context: ReleaseApiContext, processId: string, receiptId: string): Promise<string> {
  const { blob } = await apiBlobRequest(`${receiptPath(processId, receiptId)}/logo`, context);
  return URL.createObjectURL(blob);
}

const CONTACT_BODY_KEYS: Record<RecipientContactKey, string> = {
  recipientPhone: "recipient_phone",
  recipientPostalCode: "recipient_postal_code",
  recipientStreet: "recipient_street",
  recipientNumber: "recipient_number",
  recipientComplement: "recipient_complement",
  recipientNeighborhood: "recipient_neighborhood",
  recipientCity: "recipient_city",
  recipientState: "recipient_state",
  releaseDateInformed: "release_date_informed",
};

// Corpo em snake_case (contrato REST do backend — release.service.ts). Só campos preenchidos.
function toRecipientBody(input: RecipientInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (input.recipientName?.trim()) body.recipient_name = input.recipientName.trim();
  if (input.recipientDocument?.trim()) body.recipient_document = input.recipientDocument.trim();
  if (input.recipientRelationship) body.recipient_relationship = input.recipientRelationship;
  if (input.recipientPartyId) body.recipient_party_id = input.recipientPartyId;
  if (input.invoiceRecipient) body.invoice_recipient = input.invoiceRecipient;
  if (input.recipientAuthorization?.trim()) body.recipient_authorization = input.recipientAuthorization.trim();
  if (input.expectedVersion !== undefined) body.expected_version = input.expectedVersion;
  for (const key of Object.keys(CONTACT_BODY_KEYS) as RecipientContactKey[]) {
    const value = input[key]?.trim();
    if (value) body[CONTACT_BODY_KEYS[key]] = value;
  }
  return body;
}
