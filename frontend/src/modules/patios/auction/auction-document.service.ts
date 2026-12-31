import { isMockMode } from "../../../config/env";
import { ApiError, apiRequest } from "../../../services/api/client";
import { adaptAuctionTerm, AUCTION_DOCUMENT_TYPES } from "./auction-document.adapter";
import type { AuctionDocumentRef, AuctionTermReading } from "./auction-document.types";
import type { AuctionApiContext } from "./auction.types";

// B-LEG-M06-06 (06b) — GET /impound-processes/:processId/documents/:documentId/versions/:version: a versão EXATA presa
// ao ato, nunca a última. O servidor decide a permissão e grava a leitura dos dados pessoais antes de entregar.

export class AuctionDocumentError extends Error {
  constructor(readonly status: number) {
    super(messageFor(status));
    this.name = "AuctionDocumentError";
  }
}

function messageFor(status: number): string {
  if (status === 403) return "O seu perfil não pode ver este documento.";
  if (status === 404) return "Este documento não foi encontrado para o veículo.";
  if (status === 502) return "O servidor respondeu com outro documento. Nada foi mostrado.";
  if (status === 503) return "Os documentos não estão disponíveis no modo de demonstração.";
  return "Não foi possível falar com o servidor. Confira a conexão e tente de novo.";
}

/** Só metadados da coleção existente; a prévia busca a versão selecionada e o servidor revalida o acesso. */
export async function listAuctionCommitmentTerms(context: AuctionApiContext, processId: string): Promise<readonly AuctionDocumentRef[]> {
  if (isMockMode()) throw new AuctionDocumentError(503);
  let response: { readonly items?: unknown };
  try {
    response = await apiRequest<{ readonly items?: unknown }>(`/impound-processes/${encodeURIComponent(processId)}/documents`, context);
  } catch (error) {
    throw new AuctionDocumentError(error instanceof ApiError ? error.status : 0);
  }
  if (!response || !Array.isArray(response.items)) throw new AuctionDocumentError(502);
  return response.items.flatMap((item: unknown): AuctionDocumentRef[] => {
    if (!item || typeof item !== "object" || !("documentType" in item) || item.documentType !== AUCTION_DOCUMENT_TYPES.commitment) return [];
    if (!("processId" in item) || item.processId !== processId || !("documentId" in item) || typeof item.documentId !== "string" || !item.documentId
      || !("version" in item) || typeof item.version !== "number" || !Number.isInteger(item.version) || item.version < 1) throw new AuctionDocumentError(502);
    return [{ kind: "commitment", processId, documentId: item.documentId, version: item.version }];
  });
}

export async function getAuctionTerm(context: AuctionApiContext, ref: AuctionDocumentRef): Promise<AuctionTermReading> {
  if (isMockMode()) throw new AuctionDocumentError(503);
  const path = `/impound-processes/${encodeURIComponent(ref.processId)}/documents/${encodeURIComponent(ref.documentId)}/versions/${ref.version}`;
  let response: unknown;
  try {
    response = await apiRequest<unknown>(path, context);
  } catch (error) {
    throw new AuctionDocumentError(error instanceof ApiError ? error.status : 0);
  }
  const reading = adaptAuctionTerm(response, ref);
  if (!reading) throw new AuctionDocumentError(502);
  return reading;
}
