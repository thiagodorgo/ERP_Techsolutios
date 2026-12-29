import { vehicleRefusalMessage } from "../../work-orders/work-order-vehicle";
import { workOrderYardRefusal } from "../../work-orders/work-orders.adapter";
import type { ServiceQuoteRow } from "./service-quotes.types";

// B-SAN3-08 / B-ORCAMENTO-COMPLETO — modelo PURO da decisão do orçamento. Aprovar e recusar só levam a versão que a pessoa
// viu: os dados da OS são os gravados no orçamento. Uma função só traduz as recusas do servidor para aprovar, recusar e salvar.

export const REJECT_REASON_REQUIRED = "Informe o motivo da recusa.";
export const YARD_UNAVAILABLE = "O pátio deste orçamento não está disponível para você.";

// F25 — a resposta de veículo e a placa completada na própria janela.
export type QuoteApproveVehicle = { readonly is_vehicle?: boolean; readonly plate?: string };

export function buildApproveBody(
  quote: Pick<ServiceQuoteRow, "version">,
  vehicle: QuoteApproveVehicle = {},
): { readonly expected_version: number } & QuoteApproveVehicle {
  return { ...vehicle,
    expected_version: quote.version,
  };
}

export function buildRejectBody(quote: Pick<ServiceQuoteRow, "version">, reason: string) {
  return { reason: reason.trim(), ...buildApproveBody(quote) };
}

// ---------- o que falta no orçamento ----------

const MISSING_LABELS: Readonly<Record<string, string>> = {
  vehicle_plate: "placa",
  vehicle_model: "modelo",
  vehicle_color: "cor",
  owner_name: "proprietário",
  yard_id: "pátio",
  origin: "origem",
  destination: "destino",
};

/** "Faltam dados neste orçamento: placa, pátio, origem." Chave que a tela não conhece vira "outros dados". */
export function missingFieldsMessage(missing: readonly string[]): string {
  const labels = [...new Set(missing.map((key) => (Object.hasOwn(MISSING_LABELS, key) ? MISSING_LABELS[key] : "outros dados")))];
  return labels.length ? `Faltam dados neste orçamento: ${labels.join(", ")}.` : "Faltam dados neste orçamento.";
}

// ---------- desfecho de cada recusa ----------

export type QuoteErrorAction =
  | "reload_here" // relê o orçamento na mesma janela
  | "close_and_reload" // a decisão já saiu: fecha e atualiza a lista
  | "complete" // só completando os dados
  | "yard_unavailable"
  | "reload_order_yard" // relê o pátio da OS
  | "keep_open"
  | "blocked";

export type QuoteErrorOutcome = { readonly message: string; readonly action: QuoteErrorAction };

// Lê `status` e `reason` PELA FORMA do objeto (sem `instanceof`, para o modelo continuar puro).
function readHttpError(error: unknown): { readonly status?: number; readonly reason?: string } {
  if (typeof error !== "object" || error === null) return {};
  const shape = error as { readonly status?: unknown; readonly reason?: unknown };
  return {
    status: typeof shape.status === "number" ? shape.status : undefined,
    reason: typeof shape.reason === "string" ? shape.reason : undefined,
  };
}

export function quoteErrorOutcome(error: unknown, gesture: "decide" | "save" = "decide"): QuoteErrorOutcome {
  const { status, reason } = readHttpError(error);
  switch (reason) {
    case "quote_changed":
      return { message: "Este orçamento mudou depois que você abriu. Confira os dados atualizados.", action: "reload_here" };
    case "quote_incomplete":
      return { message: "Faltam dados neste orçamento. Complete antes de aprovar.", action: "reload_here" };
    case "quote_already_approved":
      return { message: "Este orçamento já foi aprovado e já gerou uma ordem de serviço.", action: "close_and_reload" };
    case "quote_already_rejected":
      return { message: "Este orçamento já foi recusado.", action: "close_and_reload" };
    case "quote_not_approvable":
    case "quote_not_editable":
      return { message: "Este orçamento não está mais em rascunho.", action: "close_and_reload" };
    case "quote_expired":
      return { message: "Este orçamento está vencido. Recuse e crie outro.", action: "keep_open" };
    case "quote_empty":
      return { message: "Este orçamento não tem valor para aprovar.", action: "keep_open" };
    case "quote_yard_outdated":
      return { message: "A ordem de serviço mudou de pátio depois deste orçamento. Atualize os dados antes de aprovar.", action: "complete" };
    case "quote_yard_mismatch":
      return { message: "O orçamento usa o pátio da ordem de serviço.", action: "reload_order_yard" };
    case "work_order_yard_missing":
      return { message: "Esta ordem de serviço está sem pátio. Defina o pátio dela ou crie o orçamento sem ordem de serviço.", action: "keep_open" };
    case "work_order_not_found":
      return { message: "Esta ordem de serviço não está disponível para você.", action: "keep_open" };
    case "yard_not_available":
      return { message: YARD_UNAVAILABLE, action: "yard_unavailable" };
    case "rejection_reason_required":
      return { message: REJECT_REASON_REQUIRED, action: "keep_open" };
    case "duplicate_quote_for_service":
      return { message: "Já existe um orçamento ativo para esta ordem de serviço e este serviço.", action: "keep_open" };
    case "tariff_not_found_for_service":
      return { message: "Não há tarifa publicada para este serviço. Publique uma Tabela de Valores com a tarifa ou informe o valor manualmente.", action: "keep_open" };
    case "client_action_reused":
      return { message: "Este envio já foi usado com outros dados. Feche e confira a lista de orçamentos.", action: "keep_open" };
  }
  const yardRefusal = workOrderYardRefusal(reason);
  if (yardRefusal) return { message: yardRefusal.message, action: "keep_open" };
  const vehicleRefusal = vehicleRefusalMessage(reason);
  if (vehicleRefusal) return { message: vehicleRefusal, action: "keep_open" };
  if (status === 403) {
    return { message: `Você não tem permissão para ${gesture === "save" ? "gravar" : "decidir"} orçamentos nesta organização.`, action: "blocked" };
  }
  if (status === 404) return { message: "Este orçamento não foi encontrado nesta organização.", action: "close_and_reload" };
  if (status !== undefined && status >= 400 && status < 500) {
    return { message: "Não foi possível concluir. Confira os dados do orçamento.", action: "keep_open" };
  }
  // 5xx ou rede: não se sabe se foi gravado, e a tela diz isso.
  return { message: "Não foi possível confirmar. Feche e confira a situação do orçamento antes de tentar de novo.", action: "keep_open" };
}

// ---------- envio (com trava de envio duplo) ----------

export type QuoteSubmitResult<T> =
  | { readonly kind: "invalid"; readonly errors: readonly string[] }
  | { readonly kind: "done"; readonly value: T }
  | { readonly kind: "failed"; readonly outcome: QuoteErrorOutcome }
  | { readonly kind: "ignored" };

/** Enquanto um envio está em voo, o segundo é ignorado (clique duplo, Enter repetido). */
export function createSubmitter<A extends readonly unknown[], T>(
  send: (...args: A) => Promise<T>,
  gesture: "decide" | "save" = "decide",
): (...args: A) => Promise<QuoteSubmitResult<T>> {
  let inFlight = false;
  return async (...args) => {
    if (inFlight) return { kind: "ignored" };
    inFlight = true;
    try {
      return { kind: "done", value: await send(...args) };
    } catch (error) {
      return { kind: "failed", outcome: quoteErrorOutcome(error, gesture) };
    } finally {
      inFlight = false;
    }
  };
}

export function createRejectSubmitter<Q, T>(send: (quote: Q, reason: string) => Promise<T>): (quote: Q, reason: string) => Promise<QuoteSubmitResult<T>> {
  const submit = createSubmitter(send);
  return async (quote, reason) => {
    if (!reason.trim()) return { kind: "invalid", errors: [REJECT_REASON_REQUIRED] };
    return submit(quote, reason);
  };
}
