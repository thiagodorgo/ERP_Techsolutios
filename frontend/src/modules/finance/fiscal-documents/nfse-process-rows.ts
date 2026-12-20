import { isPositiveAmount, situationOf, type FiscalSituation } from "./fiscal-documents.labels";
import type { FiscalDocument } from "./fiscal-documents.types";

// B-NFSE-TELA (F3) — as linhas do painel "Notas fiscais de serviço" da ficha do processo: UMA por serviço da guia de
// débitos, com a nota que o servidor tem para aquele serviço. Puro (testável sem React). Regras de exibição, nenhuma
// decisão: quem decide se a nota sai é o servidor (`POST …/nfse` responde 422 com o motivo).
//   - Serviço COM nota: a situação da nota (a mais recente do serviço; "Parada na prefeitura" é o `isStuck` do servidor).
//   - Serviço SEM nota, valor zero ou negativo: "Não gera nota" (ajuste e desconto; o servidor recusa `non_positive_amount`).
//   - Serviço SEM nota, processo ainda não liberado ou serviço não quitado: "Aguarda a liberação".
//   - Serviço SEM nota, quitado, positivo, processo liberado: "A emitir".
// Sem a guia (perfil que não lê os débitos), as linhas vêm só das notas.

export type NfseChargeLine = {
  readonly id: string;
  readonly kindLabel: string;
  readonly description: string | null;
  readonly serviceCatalogName: string | null;
  readonly periodSeq: number | null;
  readonly totalAmount: string;
  readonly settledAt: string | null;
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
  /** Pode pedir a emissão desta linha (sem nota, ou nota rejeitada pela prefeitura). */
  readonly issuable: boolean;
};

export function serviceLabel(line: NfseChargeLine): string {
  const base = line.serviceCatalogName ?? line.description ?? line.kindLabel;
  return line.periodSeq !== null ? `${base} · diária ${line.periodSeq}` : base;
}

/** A nota mais recente de cada serviço (a lista do servidor vem da mais nova para a mais antiga). */
function latestByCharge(documents: readonly FiscalDocument[]): Map<string, FiscalDocument> {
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
    }));
  }
  const rows: NfseRow[] = lines.map((line) => {
    const document = byCharge.get(line.id) ?? null;
    if (document) {
      return { chargeId: line.id, service: serviceLabel(line), amount: document.totalAmount, situation: situationOf(document), document, note: null, issuable: released && document.status === "REJECTED" };
    }
    if (!isPositiveAmount(line.totalAmount)) {
      return { chargeId: line.id, service: serviceLabel(line), amount: line.totalAmount, situation: "NONE", document: null, note: "valor zero ou negativo não gera nota", issuable: false };
    }
    if (!released || line.settledAt === null) {
      return { chargeId: line.id, service: serviceLabel(line), amount: line.totalAmount, situation: "WAITING", document: null, note: "a nota fica pronta quando a liberação for concluída, com a guia quitada", issuable: false };
    }
    return { chargeId: line.id, service: serviceLabel(line), amount: line.totalAmount, situation: "TO_ISSUE", document: null, note: null, issuable: true };
  });
  // Nota de um serviço que não está mais na guia (raro): aparece no fim, para nada sumir da ficha.
  const known = new Set(lines.map((line) => line.id));
  for (const document of byCharge.values()) {
    if (!known.has(document.chargeId)) {
      rows.push({ chargeId: document.chargeId, service: "Serviço da guia", amount: document.totalAmount, situation: situationOf(document), document, note: null, issuable: false });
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
