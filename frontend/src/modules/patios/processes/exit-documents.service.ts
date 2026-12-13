import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import {
  adaptExitDocument,
  adaptPrintList,
  adaptPrintRecord,
  exitDocumentErrorMessage,
  exitDocumentSlug,
} from "./exit-documents.adapter";
import type {
  ExitDocumentPayload,
  ExitDocumentPrintList,
  ExitDocumentPrintRecord,
  ExitDocumentType,
  ExitDocumentsApiContext,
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
): Promise<ExitDocumentPayload | null> {
  if (isMockMode()) return null;
  try {
    const response = await apiRequest<unknown>(`${basePath(processId)}/${exitDocumentSlug(documentType)}`, context);
    const payload = adaptExitDocument(response);
    if (!payload) throw new ExitDocumentError(502, "document_contract_invalid");
    return payload;
  } catch (error) {
    rethrow(error);
  }
}

// POST …/exit-documents/:documentType/prints (release:process). Só depois do 201 a folha vai para a impressora.
export async function registerPrint(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: ExitDocumentType,
): Promise<ExitDocumentPrintRecord> {
  if (isMockMode()) throw new ExitDocumentError(503, "mock_mode");
  try {
    const response = await apiRequest<unknown>(`${basePath(processId)}/${exitDocumentSlug(documentType)}/prints`, {
      ...context,
      method: "POST",
      body: {},
    });
    const record = adaptPrintRecord(response);
    if (!record) throw new ExitDocumentError(502, "print_contract_invalid");
    return record;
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
