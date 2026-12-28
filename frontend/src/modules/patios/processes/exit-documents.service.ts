import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { listPartyRegistry } from "../../registry/parties/parties.service";
import { adaptParty } from "../../registry/parties/parties.adapter";
import {
  adaptExitDocument,
  adaptIssuedDocuments,
  adaptIssuedPrint,
  adaptPrintList,
  adaptPrintRecord,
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
  TransporterReadSource,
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

// POST …/exit-documents/transport-authorization/prints (release:process). Só depois do 201 a folha vai para a impressora.
export async function registerPrint(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: "TRANSPORT_AUTHORIZATION",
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

function documentsPath(processId: string): string {
  return `/impound-processes/${encodeURIComponent(processId)}/documents`;
}

export async function listActiveTransporterIds(
  context: ExitDocumentsApiContext,
  source: TransporterReadSource,
): Promise<readonly string[]> {
  if (isMockMode()) return [];
  const kind = "AUTHORIZED_TRANSPORTER";
  if (source === "registry") {
    const { rows } = await listPartyRegistry(context, { kind, filter: "active", search: "", page: 1, pageSize: 2 });
    return rows.map(({ party }) => party.id);
  }

  const { data } = await apiRequest<{ data: unknown[] }>("/parties/authorized-transporters", context);
  return data.map(adaptParty)
    .filter((party) => party.isActive && party.kinds.includes(kind))
    .map((party) => party.id);
}

// B-LEG-M02-12 — GET …/documents (impound:read): emissões deste tipo. Transporte traz só metadados.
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

// B-LEG-M02-12 — POST …/documents/:documentType/issue-and-print (release:process). Sem
// `documentId`, o servidor guarda um retrato novo e registra a impressão na mesma transação; com ele, registra a
// reimpressão do retrato que já existe. A folha imprime o que voltou daqui.
export async function issueAndPrintExitDocument(
  context: ExitDocumentsApiContext,
  processId: string,
  documentType: VersionedExitDocumentType,
  selection: { documentId?: string; partyId?: string },
): Promise<IssuedExitDocument> {
  if (isMockMode()) throw new ExitDocumentError(503, "mock_mode");
  try {
    const response = await apiRequest<unknown>(`${documentsPath(processId)}/${documentType}/issue-and-print`, {
      ...context,
      method: "POST",
      expectedStatus: 201,
      body: selection,
    });
    const issued = adaptIssuedPrint(response, documentType);
    if (!issued || (selection.documentId && issued.issue.documentId !== selection.documentId)) throw new ExitDocumentError(502, "issue_contract_invalid");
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
