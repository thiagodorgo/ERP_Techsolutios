import { isMockMode } from "../../../config/env";
import { apiBlobRequest, ApiError, apiFormDataRequest, apiRequest } from "../../../services/api/client";
import { adaptBranchReceita, adaptBranchResponse, adaptBranchesResponse } from "./branches.adapter";
import type {
  BranchCreatePayload,
  BranchItem,
  BranchUpdatePayload,
  BranchesApiContext,
  BranchesData,
  BranchesFilters,
} from "./branches.types";

const EMPTY_PAGINATION = { limit: 20, offset: 0, total: 0 } as const;

// D-007: nunca fabricar linhas. Modo mock → dataset vazio (mock honesto); erro real → fallback vazio.
export async function listBranchesFromApi(context: BranchesApiContext, params: Partial<BranchesFilters> = {}): Promise<BranchesData> {
  if (isMockMode()) {
    return { items: [], pagination: { ...EMPTY_PAGINATION }, source: "mock" };
  }

  try {
    const response = await apiRequest<unknown>(`/branches${buildQuery(params)}`, context);
    return adaptBranchesResponse(response, "api");
  } catch (error) {
    return {
      // 401/403 é recusa do servidor, não queda: a tela tira o que mostrava.
      ...(error instanceof ApiError && (error.status === 401 || error.status === 403) ? { refused: true } : {}),
      items: [],
      pagination: { ...EMPTY_PAGINATION },
      source: "fallback",
      fallbackReason: "Não foi possível consultar as Filiais.",
    };
  }
}

export async function lookupBranchReceita(context: BranchesApiContext, cnpj: string, signal: AbortSignal) {
  const response = await apiRequest<unknown>("/branches/receita-lookup", {
    ...context,
    method: "POST",
    body: { cnpj },
    signal,
    retryOnUnauthorized: false,
  });
  const lookup = adaptBranchReceita(response, cnpj);
  if (!lookup) throw new ApiError(502, "Não foi possível ler a consulta.", undefined, "unexpected_receita_result");
  return lookup;
}

export async function getBranch(context: BranchesApiContext, id: string, signal?: AbortSignal): Promise<BranchItem | null> {
  const response = await apiRequest<unknown>(`/branches/${encodeURIComponent(id)}`, { ...context, signal });
  return adaptBranchResponse(response);
}

export async function createBranch(context: BranchesApiContext, payload: BranchCreatePayload, signal?: AbortSignal): Promise<BranchItem | null> {
  const response = await apiRequest<unknown>("/branches", {
    ...context,
    method: "POST",
    body: payload,
    signal,
  });
  return adaptBranchResponse(response);
}

export async function updateBranch(context: BranchesApiContext, id: string, patch: BranchUpdatePayload, signal?: AbortSignal): Promise<BranchItem | null> {
  const response = await apiRequest<unknown>(`/branches/${id}`, {
    ...context,
    method: "PATCH",
    body: patch,
    signal,
  });
  return adaptBranchResponse(response);
}

// ------------------------------------------------------------------ B-LEG-M12-11b (logo da filial)

/** Upload/substituição do logo: multipart (campo `file`); o servidor limita a PNG/JPG até 1 MB. */
export async function uploadBranchLogo(context: BranchesApiContext, branchId: string, file: File): Promise<BranchItem | null> {
  const body = new FormData();
  body.set("file", file);
  const response = await apiFormDataRequest<unknown>(`/branches/${branchId}/logo`, { ...context, method: "POST", body });
  return adaptBranchResponse(response);
}

/** Remove o logo; o servidor devolve (200 + DTO) a filial já atualizada, sem logo. */
export async function removeBranchLogo(context: BranchesApiContext, branchId: string): Promise<BranchItem | null> {
  const response = await apiRequest<unknown>(`/branches/${branchId}/logo`, { ...context, method: "DELETE" });
  return adaptBranchResponse(response);
}

/** Prévia autenticada: o binário vem como blob (object URL de quem chama; nunca URL assinada/storage key). */
export async function fetchBranchLogoObjectUrl(context: BranchesApiContext, branchId: string, attachmentId?: string): Promise<string> {
  const query = attachmentId === undefined ? "" : `?attachmentId=${encodeURIComponent(attachmentId)}`;
  const result = await apiBlobRequest(`/branches/${encodeURIComponent(branchId)}/logo${query}`, context);
  return URL.createObjectURL(result.blob);
}

/**
 * B-LEG-IMPRESSOS-F2b (E4.1) — o logo do pátio para os documentos impressos: só a imagem (todo membro da organização
 * lê), sem ler o cadastro do pátio nem o da filial. Blob → object URL de quem chama.
 */
export async function fetchYardLogoObjectUrl(context: BranchesApiContext, yardId: string): Promise<string> {
  const result = await apiBlobRequest(`/branches/logo-by-yard/${encodeURIComponent(yardId)}`, context);
  return URL.createObjectURL(result.blob);
}

/**
 * B-LEG-M12-11b (emenda E-M12-11b-A2-A3, item 1) — a FILIAL EMISSORA de um documento é a do pátio onde o veículo
 * está guardado: `GET /yards/:id` → `branchId`. Nunca "a primeira filial" nem filial escolhida pela tela; sem pátio,
 * sem vínculo ou sem permissão, devolve `null` e o documento sai sem marca de filial (nunca com a de outra).
 */
export async function getYardBranchId(context: BranchesApiContext, yardId: string): Promise<string | null> {
  const response = await apiRequest<unknown>(`/yards/${yardId}`, context);
  const raw = response && typeof response === "object" && "data" in response ? (response as { data: unknown }).data : response;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const branchId = record.branchId ?? record.branch_id;
  return typeof branchId === "string" && branchId.trim() ? branchId : null;
}

// Filiais NÃO têm `is_active` — o filtro server-side é o query param `status` (enum).
function buildQuery(params: Partial<BranchesFilters>): string {
  const query = new URLSearchParams();
  const search = params.search?.trim();
  if (search) query.set("search", search);
  if (params.kind) query.set("kind", params.kind);
  if (params.isActive === "active") query.set("status", "active");
  if (params.isActive === "inactive") query.set("status", "inactive");
  if (params.limit && Number.isFinite(params.limit)) query.set("limit", String(params.limit));
  if (params.offset && Number.isFinite(params.offset)) query.set("offset", String(params.offset));
  return query.size ? `?${query.toString()}` : "";
}
