import { AuctionError, type AuctionAttempt, type AuctionOutcome } from "./auction.types.js";

// B-LEILAO-ENVIO-E-RETORNO (V1) — o resultado reenviado só é repetição quando diz exatamente o que já está gravado e a
// venda continua de pé. Qualquer diferença é avisada e recusada, sem gravar: corrigir o valor é outro ato, com outra
// pessoa. Funções PURAS, as mesmas no serviço, na memória e no Prisma (lá sob a trava do processo).

export type AuctionResultField = "outcome" | "sold_amount" | "winner_ref" | "sale_note_reference";

export type ComparableAuctionResult = {
  readonly outcome: AuctionOutcome;
  readonly soldAmount?: string;
  readonly winnerRef?: string;
  readonly saleNoteReference?: string;
};

export const RESULT_DIFFERS_REASON = "auction_result_differs";
export const RESULT_DIFFERS_LINE_CODE = "RESULT_DIFFERS";
export const AUCTION_DATE_REASON = "auction_date_not_accepted";
export const AUCTION_DATE_LINE_CODE = "AUCTION_DATE_NOT_ACCEPTED";

const FIELD_LABELS: Record<AuctionResultField, string> = {
  outcome: "resultado",
  sold_amount: "valor",
  winner_ref: "arrematante",
  sale_note_reference: "nota",
};
const OUTCOME_LABELS: Partial<Record<AuctionOutcome, string>> = { SOLD: "vendido", DESERTED: "sem lance", NO_PAYMENT: "não pago" };

// Centavos inteiros a partir do texto decimal, sem passar por ponto flutuante. Ausente ou fora do formato: undefined.
function centsOf(amount: string | undefined): bigint | undefined {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(amount?.trim() ?? "");
  return match ? BigInt(match[1]!) * 100n + BigInt((match[2] ?? "").padEnd(2, "0")) : undefined;
}

function textOf(value: string | undefined): string {
  return (value ?? "").trim().normalize("NFC");
}

// Campo em branco no reenvio também é diferença: o que não veio não confirma o que está gravado.
export function changedResultFields(saved: ComparableAuctionResult, incoming: ComparableAuctionResult): AuctionResultField[] {
  const changed: AuctionResultField[] = [];
  if (saved.outcome !== incoming.outcome) changed.push("outcome");
  const savedCents = centsOf(saved.soldAmount);
  const incomingCents = centsOf(incoming.soldAmount);
  if (savedCents !== incomingCents) changed.push("sold_amount");
  if (textOf(saved.winnerRef) !== textOf(incoming.winnerRef)) changed.push("winner_ref");
  if (textOf(saved.saleNoteReference) !== textOf(incoming.saleNoteReference)) changed.push("sale_note_reference");
  return changed;
}

export function sameResult(saved: ComparableAuctionResult, incoming: ComparableAuctionResult): boolean {
  return changedResultFields(saved, incoming).length === 0;
}

// A venda superada por falta de pagamento não está mais de pé: o resultado que vale para aquela rodada é "não pago".
export function standingResult(attempt: AuctionAttempt, attempts: readonly AuctionAttempt[]): ComparableAuctionResult {
  const defaulted = attempt.outcome === "SOLD"
    && attempts.some((other) => other.outcome === "NO_PAYMENT" && other.defaultedSaleRound === attempt.roundNumber);
  return {
    outcome: defaulted ? "NO_PAYMENT" : attempt.outcome,
    soldAmount: attempt.soldAmount,
    winnerRef: attempt.winnerRef,
    saleNoteReference: attempt.saleNoteReference,
  };
}

// O texto vai para o recibo da importação: traz os dois valores e os dois resultados, mas arrematante e nota só pelo
// nome do campo, nunca pelo conteúdo.
export function resultDiffersError(saved: ComparableAuctionResult, incoming: ComparableAuctionResult, hasNewerResult = false): AuctionError {
  const changed = changedResultFields(saved, incoming);
  const parts = [`O resultado enviado é diferente do que já está gravado. Mudou: ${changed.map((field) => FIELD_LABELS[field]).join(", ")}.`];
  if (changed.includes("outcome")) {
    parts.push(`Resultado gravado: ${OUTCOME_LABELS[saved.outcome] ?? "outro"}; recebido: ${OUTCOME_LABELS[incoming.outcome] ?? "outro"}.`);
    if (saved.outcome === "SOLD" && incoming.outcome === "NO_PAYMENT") parts.push("A falta de pagamento é registrada em rodada nova.");
  }
  if (changed.includes("sold_amount")) {
    parts.push(`Valor gravado: ${saved.soldAmount ?? "em branco"}; recebido: ${incoming.soldAmount ?? "em branco"}.`);
  }
  if (hasNewerResult) parts.push("Há resultado mais novo para este veículo.");
  parts.push("Nada foi alterado.");
  return new AuctionError(409, "AUCTION_CONFLICT", RESULT_DIFFERS_REASON, parts.join(" "), changed);
}

// A frase dos valores, fora do aviso de quem não vê dinheiro: ele continua sabendo QUE o valor mudou, não qual é.
const AMOUNTS_SENTENCE = / Valor gravado: (?:em branco|[\d.]*\d); recebido: (?:em branco|[\d.]*\d)\./g;

export function withoutResultAmounts(text: string): string {
  return text.replace(AMOUNTS_SENTENCE, "");
}

// Repetição ou recusa: devolve em silêncio só quando a venda gravada é a mesma e continua de pé.
export function assertSameSale(attempt: AuctionAttempt, attempts: readonly AuctionAttempt[], incoming: Omit<ComparableAuctionResult, "outcome">): void {
  const saved = standingResult(attempt, attempts);
  const received: ComparableAuctionResult = { ...incoming, outcome: "SOLD" };
  if (!sameResult(saved, received)) throw resultDiffersError(saved, received, attempts.some((other) => other.roundNumber > attempt.roundNumber));
}

// A planilha também pode trazer o título da coluna visível ao operador.
export function readAuctionDate(record: Readonly<Record<string, unknown>>): string | undefined {
  let date: string | undefined;
  for (const [name, value] of Object.entries(record)) {
    if (value === undefined || value === null || String(value).trim() === "") continue;
    const words = name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    const field = words.join("_");
    if (field === "accept_auction_date") continue;
    if (["auction_on", "auction_date", "data_do_leilao", "data_leilao"].includes(field)) {
      const received = String(value).trim();
      if (date !== undefined && date !== received) {
        throw new AuctionError(422, "AUCTION_INVALID", "auction_date_invalid", "A linha informa duas datas de leilão diferentes.");
      }
      date = received;
    } else if (words.some((word) => word === "date" || word === "data" || word === "dt") || words.at(-1) === "on" || words.at(-1) === "at") {
      throw new AuctionError(422, "AUCTION_INVALID", AUCTION_DATE_REASON, "Use a coluna de data do leilão para informar a data.");
    }
  }
  return date;
}

// Código e campos da linha (lista e importação) a partir do erro; os demais motivos saem como sempre saíram.
export function resultLineCode(reason: string | undefined): string | undefined {
  if (reason === RESULT_DIFFERS_REASON) return RESULT_DIFFERS_LINE_CODE;
  if (reason === AUCTION_DATE_REASON) return AUCTION_DATE_LINE_CODE;
  if (reason === "auction_date_invalid" || reason === "auction_date_differs" || reason === "auction_date_required") {
    return reason.toUpperCase();
  }
  return reason;
}
