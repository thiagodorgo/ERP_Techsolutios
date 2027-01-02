// B-LEG-M06-07 — retorno do leilão: contratos da tela, leitura da resposta e os textos de recusa. Espelha as 4 rotas de
// `/auction-events/:id/return`. O nome e o documento do arrematante já chegam mascarados pelo servidor.

export type ReturnSituation = "awaiting" | "to_review" | "sold" | "out";

export type ReturnEntry = {
  readonly id: string;
  readonly status: "PENDING" | "RETURNED" | "CONFIRMED" | "UNKNOWN";
  /** null = o perfil não vê valores. */
  readonly saleAmount: string | null;
  readonly winnerName: string | null;
  readonly winnerDocumentType: string | null;
  readonly winnerDocument: string | null;
  readonly createdByName: string | null;
  readonly createdAt: string | null;
  readonly isMine: boolean;
  /** Lançamento próprio em pátio sem outra pessoa habilitada: pode conferir sozinho, com motivo. */
  readonly canConfirmAlone: boolean;
  readonly reviewedByName: string | null;
  readonly reviewedAt: string | null;
  readonly reviewReason: string | null;
};

export type ReturnItem = {
  readonly itemId: string;
  readonly processId: string;
  readonly lotNumber: string | null;
  readonly plate: string | null;
  readonly vehicle: string | null;
  readonly situation: ReturnSituation;
  readonly saleAmount: string | null;
  readonly entry: ReturnEntry | null;
};

export type ReturnPage = {
  readonly event: { readonly name: string; readonly auctionOn: string | null; readonly cancelled: boolean };
  readonly items: readonly ReturnItem[];
  readonly total: number;
  readonly page: number;
  readonly limit: number;
  readonly counts: Readonly<Record<ReturnSituation, number>>;
  /** O dia do leilão já chegou. */
  readonly held: boolean;
  readonly canLaunch: boolean;
  readonly canReview: boolean;
};

export type LaunchReturnInput = {
  readonly client_action_id: string;
  readonly item_id: string;
  readonly sale_amount: string;
  readonly winner_name?: string;
  readonly winner_document_type?: string;
  readonly winner_document_number?: string;
};

type ResultValue = { readonly outcome: "SOLD" | "DESERTED" | "NO_PAYMENT"; /** null = sem valor, ou o perfil não vê valores. */ readonly soldAmount: string | null };
export type ResultCorrection = {
  readonly id: string;
  readonly processId: string;
  readonly plate: string | null;
  readonly vehicle: string | null;
  readonly saved: ResultValue;
  readonly proposed: ResultValue;
  readonly changesWinner: boolean;
  readonly proposedAt: string | null;
  readonly isMine: boolean;
};
export type ResultCorrections = { readonly items: readonly ResultCorrection[]; readonly canCorrect: boolean };

type Raw = Record<string, unknown>;
const SITUATIONS: readonly ReturnSituation[] = ["awaiting", "to_review", "sold", "out"];

// Resposta fora do contrato é falha de leitura, nunca lista vazia nem zero.
function broken(): never {
  throw new Error("Resposta do retorno do leilão fora do formato.");
}
const record = (value: unknown): Raw => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : broken());
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);
const required = (value: unknown): string => text(value) ?? broken();
const count = (value: unknown): number => (typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : broken());

function adaptEntry(value: unknown): ReturnEntry | null {
  if (value === null || value === undefined) return null;
  const raw = record(value);
  const status = (["PENDING", "RETURNED", "CONFIRMED"] as const).find((known) => known === raw.status) ?? "UNKNOWN";
  return {
    id: required(raw.id), status, saleAmount: text(raw.sale_amount), winnerName: text(raw.winner_name),
    winnerDocumentType: text(raw.winner_document_type), winnerDocument: text(raw.winner_document),
    createdByName: text(raw.created_by_name), createdAt: text(raw.created_at), isMine: raw.is_mine === true, canConfirmAlone: raw.can_confirm_alone === true,
    reviewedByName: text(raw.reviewed_by_name), reviewedAt: text(raw.reviewed_at), reviewReason: text(raw.review_reason),
  };
}

function adaptResult(value: unknown): ResultValue {
  const raw = record(value);
  return { outcome: (["SOLD", "DESERTED", "NO_PAYMENT"] as const).find((known) => known === raw.outcome) ?? broken(), soldAmount: text(raw.sold_amount) };
}

export function adaptResultCorrections(response: unknown): ResultCorrections {
  const raw = record(response);
  if (!Array.isArray(raw.differences)) return broken();
  return {
    canCorrect: raw.can_correct === true,
    items: raw.differences.map((value) => {
      const row = record(value);
      const changed = Array.isArray(row.changed) ? row.changed : broken();
      return {
        id: required(row.id), processId: required(row.process_id), plate: text(row.plate), vehicle: text(row.vehicle),
        saved: adaptResult(row.saved), proposed: adaptResult(row.proposed), proposedAt: text(row.proposed_at), isMine: row.is_mine === true,
        changesWinner: changed.includes("winner_ref") || changed.includes("sale_note_reference"),
      };
    }),
  };
}

export function adaptReturnPage(response: unknown): ReturnPage {
  const raw = record(response);
  const event = record(raw.event);
  const counts = record(raw.counts);
  if (!Array.isArray(raw.items)) return broken();
  return {
    event: { name: required(event.name), auctionOn: text(event.auction_on), cancelled: event.status === "CANCELLED" },
    items: raw.items.map((entry) => {
      const item = record(entry);
      return {
        itemId: required(item.item_id), processId: required(item.process_id), lotNumber: text(item.lot_number), plate: text(item.plate),
        vehicle: text(item.vehicle), situation: SITUATIONS.find((known) => known === item.situation) ?? broken(),
        saleAmount: text(item.sale_amount), entry: adaptEntry(item.entry),
      };
    }),
    total: count(raw.total), page: count(raw.page), limit: count(raw.limit),
    counts: { awaiting: count(counts.awaiting), to_review: count(counts.to_review), sold: count(counts.sold), out: count(counts.out) },
    held: raw.held === true, canLaunch: raw.can_launch === true, canReview: raw.can_review === true,
  };
}

/**
 * O valor digitado, no formato do servidor ("1500.00"), ou null. O ponto só vale como separador de milhar bem colocado
 * ("1.500" é mil e quinhentos): lido como decimal, "150.000" viraria cento e cinquenta reais.
 */
export function parseSaleAmount(typed: string): string | null {
  const match = /^(?:R\$)?(\d{1,3}(?:\.\d{3})+|\d+)(?:,(\d{1,2}))?$/.exec(typed.replace(/\s/g, ""));
  if (!match) return null;
  const units = match[1]!.replace(/\./g, "").replace(/^0+(?=\d)/, "");
  return units.length > 10 ? null : `${units}.${(match[2] ?? "").padEnd(2, "0")}`;
}

export const MIN_SALE_AMOUNT = 100;

export function returnErrorMessage(reason: string | null, status: number | null): string {
  switch (reason) {
    case "sale_below_min_bid": return "O valor da venda precisa ser de R$ 100,00 ou mais.";
    case "invalid_sale_amount": return "Informe o valor da venda em reais, como 1.500,00.";
    case "winner_incomplete": return "Preencha nome, tipo e número do documento do arrematante, ou deixe os três em branco.";
    case "winner_document_type_invalid": return "Escolha CPF, CNPJ ou outro documento.";
    case "winner_document_invalid": return "O número do documento do arrematante não é válido.";
    case "reason_invalid": return "Escreva o motivo, com até 500 letras.";
    case "self_review_forbidden": return "Quem lançou o valor não pode conferir. Peça a outra pessoa.";
    case "sole_reason_required": return "Escreva o motivo para conferir sozinho.";
    case "return_review_requires_money": return "O seu perfil não vê os valores do leilão, por isso não confere o retorno.";
    case "return_entry_pending": return "Outra pessoa já lançou um valor para este lote. A lista foi atualizada.";
    case "return_entry_already_decided": return "Este lançamento já foi decidido por outra pessoa. A lista foi atualizada.";
    case "return_item_sold":
    case "auction_round_already_sold": return "Este lote já tem uma venda registrada. A lista foi atualizada.";
    case "return_item_unavailable": return "Este lote não espera mais o resultado do leilão. A lista foi atualizada.";
    case "result_unchanged": return "Este já é o resultado gravado.";
    case "result_difference_pending": return "Este resultado já tem uma correção à espera de decisão. A lista foi atualizada.";
    case "self_confirmation_forbidden": return "Quem pediu a correção não pode decidir. Peça a outra pessoa.";
    case "vehicle_moved_on": return "O veículo seguiu adiante (pagamento confirmado, entrega ou outro lote). A correção não pode mais ser feita aqui.";
    case "result_difference_stale": return "O resultado gravado mudou depois do pedido. Recuse esta correção e peça outra.";
    case "default_round_not_new":
    case "auction_round_conflict":
    case "auction_reading_stale": return "Atualize a tela do leilão. A falta de pagamento usa a rodada seguinte à da venda.";
    case "result_difference_settled": return "O dinheiro deste leilão já foi acertado. A correção fica para o acerto.";
    case "result_difference_not_pending":
    case "result_difference_not_found": return "Esta correção já foi decidida ou não está disponível para você. A lista foi atualizada.";
    case "auction_daily_reversal_blocked": return "Há diária já paga ou com nota depois do leilão. Resolva essa cobrança antes de confirmar a correção.";
    case "auction_daily_charges_unpostable": return "As diárias não puderam ser recalculadas, e nada foi alterado. Confira a tabela de preços do pátio.";
    case "auction_not_held": return "O leilão ainda não aconteceu. O retorno abre no dia do leilão.";
    case "event_cancelled": return "Este leilão foi cancelado.";
    case "idempotency_conflict": return "Este lançamento já tinha sido recebido com outros dados. Confira a lista antes de lançar de novo.";
    case "event_not_found":
    case "return_item_not_found":
    case "return_entry_not_found": return "Este lote não está mais disponível para você. A lista foi atualizada.";
    default:
      if (status === 401) return "Sua sessão terminou. Entre de novo para continuar.";
      if (status === 403) return "Você não tem permissão para esta ação. Nada foi alterado.";
      if (status !== null && status >= 400 && status < 500) return "O pedido foi recusado e nada foi gravado. Abra o processo do veículo para ver a situação dele.";
      return "Não foi possível confirmar se o pedido foi concluído. Confira a lista antes de tentar de novo.";
  }
}

/** Recusas que a pessoa corrige na própria janela; nas demais a janela fecha, a lista é relida e o aviso fica na tela. */
export function isReturnFormRefusal(reason: string | null): boolean {
  return ["result_unchanged", "sale_below_min_bid", "sole_reason_required", "invalid_sale_amount", "winner_incomplete", "winner_document_type_invalid", "winner_document_invalid", "reason_invalid"].includes(reason ?? "");
}
