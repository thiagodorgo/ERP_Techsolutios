import { apiRequest, ApiError } from "../../services/api/client";
import type { RollbackRow, RollbackView } from "./legacy-rollback.service";

type Step = {
  label: string;
  detail: string;
  path: string;
  reasonCode: string;
  kind?: "platform" | "group" | "finance";
};

/** Um ato por etapa da volta. A lista do que esta pessoa pode fazer vem sempre do servidor. */
export const rollbackSteps = {
  REQUEST: {
    label: "Solicitar volta", path: "requests", reasonCode: "legacy_rollback_requested",
    detail: "Abre o pedido de volta ao sistema antigo. Nada muda na operação até os carimbos e a execução.",
  },
  APPROVE_PLATFORM: {
    label: "Carimbar pela Plataforma", path: "approvals", kind: "platform", reasonCode: "legacy_rollback_approved",
    detail: "Registra a aprovação da Plataforma. Depois dela, o Grupo precisa aprovar com outra pessoa.",
  },
  APPROVE_GROUP: {
    label: "Carimbar pelo Grupo", path: "approvals", kind: "group", reasonCode: "legacy_rollback_approved",
    detail: "Registra a aprovação do gestor do grupo. Quem aprovou pela Plataforma não pode aprovar aqui.",
  },
  APPROVE_FINANCE: {
    label: "Carimbar pelo Financeiro", path: "approvals", kind: "finance", reasonCode: "legacy_rollback_approved",
    detail: "Registra a aprovação do Financeiro, obrigatória quando há pagamento ou documento fiscal depois da abertura.",
  },
  EXECUTE_BEFORE_OPEN: {
    label: "Executar a volta", path: "execute-before-open", reasonCode: "legacy_rollback_executed",
    detail: "Desfaz a virada antes da abertura. O lote deixa de valer e a organização continua congelada até a conclusão.",
  },
  AUTHORIZE_REOPEN: {
    label: "Autorizar reabertura", path: "authorize-legacy-reopen", reasonCode: "legacy_rollback_reopen_authorized",
    detail: "Autoriza o responsável técnico a reabrir o sistema antigo para esta organização.",
  },
  CONFIRM_REOPEN: {
    label: "Confirmar reabertura", path: "confirm-legacy-reopen", reasonCode: "legacy_rollback_reopen_confirmed",
    detail: "Registra que o sistema antigo voltou a funcionar, com o código informado pelo responsável técnico.",
  },
  FINALIZE_BEFORE_OPEN: {
    label: "Concluir a volta", path: "finalize-before-open", reasonCode: "legacy_rollback_finalized",
    detail: "Encerra a volta. Depois disso, não há novos registros neste pedido.",
  },
  FREEZE: {
    label: "Congelar o ERP", path: "freeze-after-open", reasonCode: "legacy_rollback_writes_frozen",
    detail: "Interrompe novos registros da organização no ERP. A consulta continua disponível.",
  },
  CAPTURE: {
    label: "Capturar registros", path: "capture-after-open", reasonCode: "legacy_rollback_captured",
    detail: "Reúne tudo o que foi registrado desde a abertura e define o destino de cada item.",
  },
  CONFIRM_DESTINATION: {
    label: "Confirmar destino", path: "confirm-reentry", reasonCode: "legacy_rollback_destination_confirmed",
    detail: "Confirma onde este registro ficou. Pagamento e documento fiscal confirmados nunca são emitidos de novo.",
  },
  FINALIZE_AFTER_OPEN: {
    label: "Concluir a volta", path: "finalize-after-open", reasonCode: "legacy_rollback_finalized",
    detail: "Encerra a volta depois da conciliação dos dois sistemas.",
  },
} as const satisfies Record<string, Step>;

export type RollbackStep = keyof typeof rollbackSteps;
export const REFERENCE_PATTERN = /^[a-zA-Z0-9_-]{1,80}$/;

export function referenceFor(step: RollbackStep, row?: RollbackRow): { label: string } | null {
  if (step === "CONFIRM_REOPEN") return { label: "Código da confirmação técnica" };
  if (step === "CONFIRM_DESTINATION" && row?.decision === "REENTER_OLD") return { label: "Número do registro no sistema antigo" };
  return null;
}

export type RollbackActionInput = { clientActionId: string; note: string; reference: string; row?: RollbackRow };

export function rollbackRequest(view: Pick<RollbackView, "batchId" | "rollbackId" | "phaseCode">, step: RollbackStep, input: RollbackActionInput) {
  const { path, reasonCode } = rollbackSteps[step];
  const base = `/legacy-import/batches/${encodeURIComponent(view.batchId)}/rollback`;
  const body: Record<string, string> = { reasonCode, reasonNote: input.note.trim(), clientActionId: input.clientActionId };
  if (step === "REQUEST") return { path: `${base}/${path}`, body: { ...body, expectedPhase: view.phaseCode } };
  if (!view.rollbackId) throw new Error("A volta ainda não foi solicitada.");
  const target = `${base}/${encodeURIComponent(view.rollbackId)}`;
  if (step === "CONFIRM_DESTINATION") {
    const { row } = input;
    if (!row?.factRef) throw new Error("Escolha o registro que terá o destino confirmado.");
    // O que fica no ERP tem o próprio registro como destino; só o que volta ao sistema antigo recebe um número de lá.
    const destinationRef = referenceFor(step, row) ? input.reference.trim() : row.factRef;
    return { path: `${target}/events/${encodeURIComponent(row.factRef)}/${path}`, body: { ...body, destinationRef } };
  }
  if (step === "CONFIRM_REOPEN") return { path: `${target}/${path}`, body: { ...body, confirmationRef: input.reference.trim() } };
  const { kind }: Step = rollbackSteps[step];
  return { path: `${target}/${path}`, body: kind ? { ...body, kind } : body };
}

export async function runRollbackStep(tenantId: string, view: RollbackView, step: RollbackStep, input: RollbackActionInput): Promise<void> {
  const { path, body } = rollbackRequest(view, step, input);
  await apiRequest(path, { method: "POST", tenantId, body });
}

const refusals: Record<string, string> = {
  legacy_rollback_not_approved: "A aprovação ou a prova exigida para este passo não está válida. Confira os carimbos e quem está assinando.",
  legacy_rollback_finance_pending: "Há pagamento ou documento fiscal depois da abertura. Falta o carimbo do Financeiro.",
  legacy_rollback_drain_pending: "Ainda há trabalho em andamento de antes do congelamento. Aguarde e tente de novo.",
  legacy_rollback_dispatch_time_unknown: "Há um envio confirmado sem horário registrado. A captura fica bloqueada até a correção.",
  legacy_rollback_reconciliation_pending: "A conciliação dos dois sistemas ainda não está pronta.",
  legacy_rollback_invalid_transition: "Esta etapa já mudou. Atualize a tela e confira a situação.",
  legacy_rollback_batch_conflict: "O lote em uso mudou. Atualize a tela antes de continuar.",
  legacy_rollback_confirmed_effect_replay: "Um pagamento, documento ou envio confirmado não pode ser refeito no sistema antigo.",
  legacy_rollback_unavailable: "Este passo ainda não está disponível nesta organização.",
  cutover_not_frozen: "A organização precisa estar congelada para este passo.",
  idempotency_conflict: "Este pedido já foi registrado com outro conteúdo. Feche a janela e comece de novo.",
};

export function rollbackRefusal(error: unknown): string {
  if (error instanceof ApiError) {
    const known = refusals[error.reason ?? ""] ?? refusals[error.code ?? ""];
    if (known) return known;
    if (error.status === 401 || error.status === 403) return "Seu perfil não pode fazer este passo.";
  }
  return "Não foi possível confirmar o passo. Tente de novo: o mesmo pedido não é registrado duas vezes.";
}
