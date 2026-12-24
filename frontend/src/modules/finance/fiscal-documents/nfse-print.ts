import type { FiscalDocument, FiscalDocumentsPage } from "./fiscal-documents.types";
import { latestByCharge } from "./nfse-process-rows";

// B-LEG-M07-06 (06b) — abrir e imprimir UMA nota. O arquivo é o oficial de quem emitiu, repassado pelo servidor (rota
// `…/nfse/pdf`): aqui nunca há endereço do arquivo, só os bytes. Quem decide se a nota abre é o servidor; estas regras
// só escolhem quando o botão aparece e o que a tela diz. Puro (testável sem React).

/** Só nota emitida ou cancelada tem documento para abrir (a mesma lista do servidor). As outras mostram só a situação. */
export function isPrintable(document: Pick<FiscalDocument, "status"> | null | undefined): boolean {
  return document?.status === "CONFIRMED" || document?.status === "CANCELLED";
}

/** O botão diz o que vai sair: a nota cancelada nunca se apresenta como uma nota comum. */
export function printLabel(document: Pick<FiscalDocument, "status">): string {
  return document.status === "CANCELLED" ? "Imprimir nota cancelada" : "Imprimir";
}

/** Nome do arquivo quando o navegador bloqueia a nova aba: número da nota e, se for o caso, "cancelada". */
export function printFileName(document: Pick<FiscalDocument, "status" | "number">): string {
  const number = document.number?.replace(/[^0-9A-Za-z]+/g, "-").replace(/^-|-$/g, "") ?? "";
  return `nota-fiscal${number ? `-${number}` : ""}${document.status === "CANCELLED" ? "-cancelada" : ""}.pdf`;
}

/**
 * O pedido do arquivo é por SERVIÇO: se a nota mudou depois que a lista foi lida (cancelada, emitida de novo), o arquivo
 * recebido não é o da nota que a pessoa clicou. Só vale se a releitura mostra a MESMA nota na MESMA situação.
 */
export function isStillTheSameNote(page: FiscalDocumentsPage, clicked: Pick<FiscalDocument, "id" | "chargeId" | "status">): boolean {
  const current = latestByCharge(page.items).get(clicked.chargeId);
  return current?.id === clicked.id && current.status === clicked.status;
}

export const PRINT_CHANGED = "A nota deste serviço mudou enquanto era aberta, por isso nada foi mostrado. Confira a situação na lista e abra de novo.";
export const PRINT_UNCONFIRMED = "Não deu para conferir a situação atual da nota, por isso nada foi mostrado. Tente de novo em instantes.";
export const PRINT_DOWNLOADED = "O navegador bloqueou a nova aba; a nota foi baixada como arquivo.";

const PRINT_REFUSALS: Readonly<Record<string, string>> = {
  document_not_printable: "Esta nota não pode ser impressa na situação em que está. Confira a situação na lista.",
  document_not_available: "O arquivo desta nota ainda não está disponível.",
  issuer_closed: "A busca do arquivo da nota está desligada no momento. Nada foi aberto.",
  issuer_unavailable: "O arquivo da nota não chegou agora. Tente de novo em instantes.",
};

export function printRefusalMessage(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof reason === "string" && PRINT_REFUSALS[reason]) return PRINT_REFUSALS[reason]!;
  if (status === 403) return "O seu perfil não pode abrir esta nota.";
  if (status === 404) return "A nota não foi encontrada.";
  return "Não foi possível abrir a nota. Tente de novo em instantes.";
}
