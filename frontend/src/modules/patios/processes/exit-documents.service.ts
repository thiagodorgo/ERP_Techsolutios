import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import {
  adaptExitDocument,
  adaptIssuedDocumentDetail,
  adaptIssuedDocuments,
  adaptIssuedPrint,
  adaptPrintList,
  adaptPrintRecord,
  adaptTermHistory,
  type TermHistoryItem,
  exitDocumentErrorMessage,
  exitDocumentSlug,
} from "./exit-documents.adapter";
import type {
  ExitDocumentIssue,
  IssuedExitDocument,
  ExitDocumentPayload,
  ExitDocumentPrintList,
  ExitDocumentPrintRecord,
  ExitDocumentType,
  ExitDocumentsApiContext,
  VersionedExitDocumentType,
} from "./exit-documents.types";

// B-LEG-M08-06b — cliente dos documentos de saída. Todas as chamadas passam pelo cliente HTTP compartilhado
// (`apiRequest`). A tela não reimplementa regra: estado do processo, pátio e permissão são decididos no servidor.

/** Erro tipado: guarda o status e o `reason` do servidor; a mensagem é PT-BR e nunca o corpo cru. */
export class ExitDocumentError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
  ) {
    super(exitDocumentErrorMessage(reason, status));
    this.name = "ExitDocumentError";
  }
}

function basePath(processId: string): string {
  return `/impound-processes/${encodeURIComponent(processId)}/exit-documents`;
}

function rethrow(error: unknown): never {
  if (error instanceof ExitDocumentError) throw error;
  if (error instanceof ApiError) throw new ExitDocumentError(error.status, error.reason ?? null);
  throw new ExitDocumentError(0, "network");
}

// GET …/exit-documents/:documentType (release:process). 403 → acesso não permitido; 404/409/5xx → erro com "tentar
// de novo"; carga fora do contrato → erro, nunca documento fabricado. D-007: modo mock → null.
export async function getExitDocument(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: ExitDocumentType,
  printId?: string,
): Promise<ExitDocumentPayload | null> {
  if (isMockMode()) return null;
  try {
    const printed = printId === undefined ? "" : `?print_id=${encodeURIComponent(printId)}`;
    const response = await apiRequest<unknown>(`${basePath(processId)}/${exitDocumentSlug(documentType)}${printed}`, context);
    const payload = adaptExitDocument(response);
    if (!payload || (printId !== undefined && (payload.process.id !== processId || payload.documentType !== documentType))) {
      throw new ExitDocumentError(502, "document_contract_invalid");
    }
    return payload;
  } catch (error) {
    rethrow(error);
  }
}

// POST …/exit-documents/transport-authorization/prints (release:process). Só depois do 201 a folha vai para a impressora.
export async function registerPrint(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: "TRANSPORT_AUTHORIZATION",
  printId?: string,
): Promise<ExitDocumentPrintRecord> {
  if (isMockMode()) throw new ExitDocumentError(503, "mock_mode");
  try {
    const response = await apiRequest<unknown>(`${basePath(processId)}/${exitDocumentSlug(documentType)}/prints`, {
      ...context,
      method: "POST",
      expectedStatus: 201,
      body: printId === undefined ? {} : { print_id: printId },
    });
    const record = adaptPrintRecord(response);
    if (!record || record.processId !== processId || record.documentType !== documentType) {
      throw new ExitDocumentError(502, "print_contract_invalid");
    }
    return record;
  } catch (error) {
    rethrow(error);
  }
}

function documentsPath(processId: string): string {
  return `/impound-processes/${encodeURIComponent(processId)}/documents`;
}

// B-LEG-M02-12 — GET …/documents (impound:read): metadados das emissões deste tipo.
export async function listIssuedExitDocuments(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: VersionedExitDocumentType,
): Promise<readonly ExitDocumentIssue[]> {
  if (isMockMode()) return [];
  try {
    const issues = adaptIssuedDocuments(await apiRequest<unknown>(documentsPath(processId), context), documentType);
    if (!issues) throw new ExitDocumentError(502, "issued_contract_invalid");
    return issues;
  } catch (error) {
    rethrow(error);
  }
}

export async function getIssuedExitDocument(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: Exclude<VersionedExitDocumentType, "TRANSPORT_AUTHORIZATION">,
  documentId: string,
  version?: number,
): Promise<ExitDocumentPayload> {
  try {
    const documentPath = `${documentsPath(processId)}/${encodeURIComponent(documentId)}`;
    const path = version === undefined ? documentPath : `${documentPath}/versions/${version}`;
    const issue = adaptIssuedDocumentDetail(await apiRequest<unknown>(path, context), documentType, documentId, version);
    if (!issue) throw new ExitDocumentError(502, "issued_contract_invalid");
    return issue.payload;
  } catch (error) {
    rethrow(error);
  }
}

// B-LEG-M02-12 — POST …/documents/:documentType/issue-and-print (release:process). Sem
// `documentId`, o servidor guarda um retrato novo e registra a impressão na mesma transação; com ele, registra a
// reimpressão do retrato que já existe. A folha imprime o que voltou daqui. `partyId` é o transportador escolhido na
// autorização de transporte; na reimpressão ele não vai (o retrato guardado já tem o dele).
export async function issueAndPrintExitDocument(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: VersionedExitDocumentType,
  documentId?: string,
  partyId?: string,
  version?: number,
): Promise<IssuedExitDocument> {
  if (isMockMode()) throw new ExitDocumentError(503, "mock_mode");
  try {
    const response = await apiRequest<unknown>(`${documentsPath(processId)}/${documentType}/issue-and-print`, {
      ...context,
      method: "POST",
      expectedStatus: 201,
      body: documentId ? { documentId, ...(version === undefined ? {} : { version }) } : partyId ? { partyId } : {},
    });
    const issued = adaptIssuedPrint(response, documentType);
    if (!issued || (documentId && issued.issue.documentId !== documentId)) throw new ExitDocumentError(502, "issue_contract_invalid");
    if (version !== undefined && issued.issue.version !== version) throw new ExitDocumentError(502, "issue_version_mismatch");
    return issued;
  } catch (error) {
    rethrow(error);
  }
}

// GET …/exit-documents/prints (impound:read) — as impressões já registradas, a mais recente primeiro. D-007: modo mock →
// lista vazia (nunca fabrica impressão).
export async function listExitDocumentPrints(
  context: ExitDocumentsApiContext,
  processId: string,
  limit = 20,
): Promise<ExitDocumentPrintList> {
  if (isMockMode()) return { items: [], nextBefore: null };
  try {
    const response = await apiRequest<unknown>(`${basePath(processId)}/prints?limit=${limit}`, context);
    const list = adaptPrintList(response);
    if (!list) throw new ExitDocumentError(502, "print_list_contract_invalid");
    return list;
  } catch (error) {
    rethrow(error);
  }
}

// GET …/documents (impound:read) — o histórico dos termos de saída do processo. Reimprimir é o issue-and-print com o
// `documentId` escolhido.
export async function listTermHistory(context: ExitDocumentsApiContext, processId: string): Promise<readonly TermHistoryItem[]> {
  if (isMockMode()) return [];
  try {
    const history = adaptTermHistory(await apiRequest<unknown>(documentsPath(processId), context));
    if (!history) throw new ExitDocumentError(502, "issued_contract_invalid");
    return history;
  } catch (error) {
    rethrow(error);
  }
}
