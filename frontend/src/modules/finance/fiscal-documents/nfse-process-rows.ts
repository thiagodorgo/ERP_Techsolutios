import { isPositiveAmount, situationOf, type FiscalSituation } from "./fiscal-documents.labels";
import type { FiscalDocument } from "./fiscal-documents.types";

// B-NFSE-TELA (F3) — as linhas do painel "Notas fiscais de serviço" da ficha do processo: UMA por serviço da guia de
// débitos, com a nota que o servidor tem para aquele serviço. Puro (testável sem React). Regras de exibição, nenhuma
// decisão: quem decide se a nota sai é o servidor (`POST …/nfse` responde 422 com o motivo).
//   - Serviço COM nota: a situação da nota (a mais recente do serviço; "Parada na prefeitura" é o `isStuck` do servidor).
//   - Serviço SEM nota, valor zero ou negativo: "Não gera nota" (ajuste e desconto; o servidor recusa `non_positive_amount`).
//   - Acréscimo (ajuste positivo) SEM nota: pago junto com o encargo que ele corrige, segue as regras abaixo; compensado por
//     desconto do mesmo encargo: "Não gera nota".
//   - Serviço SEM nota, processo ainda não liberado ou serviço não quitado: "Aguarda a liberação".
//   - Serviço SEM nota, quitado, positivo, processo liberado: "A emitir".
//   - Serviço com nota CANCELADA, processo liberado: "Cancelada", com o gesto "Emitir de novo" só na própria linha (`reissuable`).
// Sem a guia (perfil que não lê os débitos), as linhas vêm só das notas.

export type NfseChargeLine = {
  readonly id: string;
  readonly kindLabel: string;
  readonly description: string | null;
  readonly serviceCatalogName: string | null;
  readonly periodSeq: number | null;
  readonly totalAmount: string;
  readonly settledAt: string | null;
  /** Só no ajuste manual, cujo carimbo é sempre nulo: a regra é do servidor (a mesma que aceita ou recusa a emissão). */
  readonly invoiceBasis?: "paid" | "unpaid" | "none";
  /** Só no encargo com desconto: o valor pelo qual a nota sai. */
  readonly invoiceAmount?: string;
};

export type NfseRow = {
  readonly chargeId: string;
  readonly service: string;
  /** String decimal canônica (da guia ou da nota). */
  readonly amount: string;
  readonly situation: FiscalSituation;
  readonly document: FiscalDocument | null;
  /** Por que não gera nota / por que ainda não sai (texto da tela). */
  readonly note: string | null;
  /** Pode entrar no LOTE de emissão (sem nota, ou nota rejeitada pela prefeitura). É ele que monta o lote. */
  readonly issuable: boolean;
  /**
   * Nota CANCELADA de processo liberado: pode ser emitida de novo, mas SÓ pelo gesto na própria linha, uma por vez.
   * Nunca entra no lote, na contagem nem no "Próximo passo": alguém a cancelou de propósito (EM-NFSE-F5-REEMISSAO).
   */
  readonly reissuable: boolean;
};

export function serviceLabel(line: NfseChargeLine): string {
  const base = line.serviceCatalogName ?? line.description ?? line.kindLabel;
  return line.periodSeq !== null ? `${base} · diária ${line.periodSeq}` : base;
}

/** A nota mais recente de cada serviço (a lista do servidor vem da mais nova para a mais antiga). */
export function latestByCharge(documents: readonly FiscalDocument[]): Map<string, FiscalDocument> {
  const map = new Map<string, FiscalDocument>();
  for (const document of documents) if (!map.has(document.chargeId)) map.set(document.chargeId, document);
  return map;
}

export function buildNfseRows(lines: readonly NfseChargeLine[] | null, documents: readonly FiscalDocument[], released: boolean): readonly NfseRow[] {
  const byCharge = latestByCharge(documents);
  if (lines === null) {
    return [...byCharge.values()].map((document) => ({
      chargeId: document.chargeId,
      service: "Serviço da guia",
      amount: document.totalAmount,
      situation: situationOf(document),
      document,
      note: null,
      issuable: false,
      reissuable: false,
    }));
  }
  const rows: NfseRow[] = lines.map((line) => {
    const document = byCharge.get(line.id) ?? null;
    if (document) {
      return { chargeId: line.id, service: serviceLabel(line), amount: document.totalAmount, situation: situationOf(document), document, note: null, issuable: released && document.status === "REJECTED", reissuable: released && document.status === "CANCELLED" };
    }
    const amount = line.invoiceAmount ?? line.totalAmount;
    if (!isPositiveAmount(amount)) {
      return { chargeId: line.id, service: serviceLabel(line), amount, situation: "NONE", document: null, note: line.invoiceAmount ? "o desconto cobriu o valor inteiro, então não há nota a emitir" : "valor zero ou negativo não gera nota", issuable: false, reissuable: false };
    }
    if (line.invoiceBasis === "none") {
      return { chargeId: line.id, service: serviceLabel(line), amount, situation: "NONE", document: null, note: "um desconto do mesmo serviço compensou este acréscimo, que não gera nota", issuable: false, reissuable: false };
    }
    if (!released || (line.settledAt === null && line.invoiceBasis !== "paid")) {
      return { chargeId: line.id, service: serviceLabel(line), amount, situation: "WAITING", document: null, note: "a nota fica pronta quando a liberação for concluída, com a guia quitada", issuable: false, reissuable: false };
    }
    return { chargeId: line.id, service: serviceLabel(line), amount, situation: "TO_ISSUE", document: null, note: null, issuable: true, reissuable: false };
  });
  // Nota de um serviço que não está mais na guia (raro): aparece no fim, para nada sumir da ficha.
  const known = new Set(lines.map((line) => line.id));
  for (const document of byCharge.values()) {
    if (!known.has(document.chargeId)) {
      rows.push({ chargeId: document.chargeId, service: "Serviço da guia", amount: document.totalAmount, situation: situationOf(document), document, note: null, issuable: false, reissuable: false });
    }
  }
  return rows;
}

/** Quantas linhas em cada situação (contagem das linhas do processo, para o gatilho da Liberação e o cabeçalho). */
export function countRows(rows: readonly NfseRow[]): Readonly<Partial<Record<FiscalSituation, number>>> {
  const counts: Partial<Record<FiscalSituation, number>> = {};
  for (const row of rows) counts[row.situation] = (counts[row.situation] ?? 0) + 1;
  return counts;
}

export type FiscalCard = "CONFIRMED" | "PROCESSING" | "TO_ISSUE" | "REJECTED";

export function matchesFiscalCard(status: FiscalSituation, card: FiscalCard | null): boolean {
  if (card === "PROCESSING") {
    return ["PROCESSING", "STUCK", "DRAFT", "UNKNOWN"].includes(status);
  }
  return card === null || status === card;
}
