import { isMockMode } from "../../../config/env";
import { apiBlobRequest, apiFormDataRequest, apiRequest } from "../../../services/api/client";
import { FiscalContractError } from "./fiscal-documents.adapter";
import type { FiscalApiContext } from "./fiscal-documents.types";
import { MANUAL_NOTE_STATUSES, MANUAL_NOTE_TYPES, type ManualNote, type ManualNoteFile, type ManualNoteInput } from "./manual-notes.types";

// Cada função é uma rota real de `src/modules/fiscal/fiscal.routes.ts`. O corpo é `unknown` até provar a forma, e o erro
// segue como `ApiError` (a tela fala pelo `reason`). Modo mock: lista vazia, nunca nota inventada.

type Raw = Record<string, unknown>;

function record(value: unknown): Raw {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new FiscalContractError("nota lançada à mão inválida");
  return value as Raw;
}

const data = (body: unknown): unknown => record(body).data;

function text(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new FiscalContractError("nota lançada à mão inválida");
  return value;
}

const optional = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

function oneOf<T extends string>(value: unknown, allowed: readonly T[]): T {
  const found = allowed.find((item) => item === value);
  if (found === undefined) throw new FiscalContractError("nota lançada à mão inválida");
  return found;
}

export function adaptManualNote(raw: unknown): ManualNote {
  const item = record(raw);
  return {
    id: text(item.id),
    documentType: oneOf(item.documentType, MANUAL_NOTE_TYPES),
    documentNumber: text(item.documentNumber),
    issueDate: text(item.issueDate),
    documentUrl: optional(item.documentUrl),
    status: oneOf(item.status, MANUAL_NOTE_STATUSES),
    voidedAt: optional(item.voidedAt),
    createdAt: text(item.createdAt),
    justification: optional(item.justification),
    notes: optional(item.notes),
    voidReason: optional(item.voidReason),
  };
}

function adaptManualNoteFile(raw: unknown): ManualNoteFile {
  const item = record(raw);
  return {
    id: text(item.id),
    fileName: optional(item.fileName) ?? "arquivo",
    sizeBytes: typeof item.sizeBytes === "number" ? item.sizeBytes : null,
    status: text(item.status),
    uploadedAt: optional(item.uploadedAt),
  };
}

function list(body: unknown): readonly unknown[] {
  const items = data(body);
  if (!Array.isArray(items)) throw new FiscalContractError("lista de notas inválida");
  return items;
}

const notesPath = (processId: string) => `/impound-processes/${encodeURIComponent(processId)}/manual-fiscal-documents`;
const filesPath = (processId: string, noteId: string) => `${notesPath(processId)}/${encodeURIComponent(noteId)}/files`;

export async function listManualNotes(context: FiscalApiContext, processId: string): Promise<readonly ManualNote[]> {
  if (isMockMode()) return [];
  return list(await apiRequest<unknown>(notesPath(processId), context)).map(adaptManualNote);
}

/** Lança a nota. Repetir com a mesma chave e os mesmos dados devolve a mesma nota: o servidor não duplica. */
export async function registerManualNote(context: FiscalApiContext, processId: string, input: ManualNoteInput, clientActionId: string): Promise<ManualNote> {
  return adaptManualNote(data(await apiRequest<unknown>(notesPath(processId), { ...context, method: "POST", body: { ...input, client_action_id: clientActionId } })));
}

/** Anula a nota. O registro e os arquivos ficam. */
export async function voidManualNote(context: FiscalApiContext, processId: string, noteId: string, reason: string, clientActionId: string): Promise<ManualNote> {
  const path = `${notesPath(processId)}/${encodeURIComponent(noteId)}/void`;
  return adaptManualNote(data(await apiRequest<unknown>(path, { ...context, method: "POST", body: { reason, client_action_id: clientActionId } })));
}

export async function listManualNoteFiles(context: FiscalApiContext, processId: string, noteId: string): Promise<readonly ManualNoteFile[]> {
  return list(await apiRequest<unknown>(filesPath(processId, noteId), context)).map(adaptManualNoteFile);
}

export async function uploadManualNoteFile(context: FiscalApiContext, processId: string, noteId: string, file: File, clientActionId: string): Promise<void> {
  const body = new FormData();
  body.set("client_action_id", clientActionId);
  body.set("file", file);
  await apiFormDataRequest<unknown>(filesPath(processId, noteId), { ...context, method: "POST", body });
}

export async function fetchManualNoteFile(context: FiscalApiContext, processId: string, noteId: string, fileId: string): Promise<Blob> {
  return (await apiBlobRequest(`${filesPath(processId, noteId)}/${encodeURIComponent(fileId)}`, context)).blob;
}
