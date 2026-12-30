import { isMockMode } from "../../../config/env";
import { apiBlobRequest, apiRequest } from "../../../services/api/client";
import { adaptDetail, adaptOptions, adaptPage } from "./requests.adapter";
import type { RemovalDetail, RemovalListQuery, RemovalOptions, RemovalPage, RequestsApiContext, TriagePatch } from "./requests.types";

/** O máximo que o servidor entrega por consulta. */
export const REMOVALS_PAGE_LIMIT = 200;

const path = (id: string, suffix = "") => `/authority-removals/${encodeURIComponent(id)}${suffix}`;

// D-007: sem linha inventada. Modo de demonstração → fila vazia; erro real sobe para a tela mostrar o estado.
export async function listRemovals(context: RequestsApiContext, query: RemovalListQuery, limit = REMOVALS_PAGE_LIMIT, signal?: AbortSignal, offset = 0): Promise<RemovalPage> {
  if (isMockMode()) return { items: [], total: 0 };
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (query.status) params.set("status", query.status);
  if (query.pending !== undefined) params.set("pending", String(query.pending));
  return adaptPage(await apiRequest<unknown>(`/authority-removals?${params.toString()}`, { ...context, signal }));
}

export async function getRemoval(context: RequestsApiContext, id: string): Promise<RemovalDetail> {
  return adaptDetail(await apiRequest<unknown>(path(id), context));
}

export async function getRemovalOptions(context: RequestsApiContext, id: string): Promise<RemovalOptions> {
  return adaptOptions(await apiRequest<unknown>(path(id, "/options"), context));
}

export async function saveTriage(context: RequestsApiContext, id: string, patch: TriagePatch): Promise<RemovalDetail> {
  return adaptDetail(await apiRequest<unknown>(path(id, "/triage"), { ...context, method: "PATCH", body: patch }));
}

/** `seenVersion`: o `updatedAt` que a pessoa viu; o servidor recusa (`request_changed`) se o pedido mudou depois. */
export async function acceptRemoval(context: RequestsApiContext, id: string, seenVersion: string): Promise<RemovalDetail> {
  // Depois de perder a resposta, o mesmo pedido e a mesma versao identificam o mesmo aceite.
  const version = seenVersion ? Date.parse(seenVersion) : "sem-versao";
  const body = {
    client_action_id: `receive:${id.toLowerCase()}:${version}`,
    ...(seenVersion ? { expectedUpdatedAt: seenVersion } : {}),
  };
  return adaptDetail(await apiRequest<unknown>(path(id, "/receive"), { ...context, method: "POST", body }));
}

export async function mergeRemoval(
  context: RequestsApiContext,
  id: string,
  targetCallId: string,
  seen: { readonly origin: string; readonly target: string },
): Promise<RemovalDetail> {
  const body = {
    targetCallId,
    ...(seen.origin ? { expectedUpdatedAt: seen.origin } : {}),
    ...(seen.target ? { targetExpectedUpdatedAt: seen.target } : {}),
  };
  return adaptDetail(await apiRequest<unknown>(path(id, "/merge"), { ...context, method: "POST", body }));
}

/** As fotos que o órgão mandou com o pedido. A resposta só traz a referência de cada uma. */
export async function listRemovalPhotos(context: RequestsApiContext, id: string): Promise<readonly string[]> {
  if (isMockMode()) return [];
  const response = await apiRequest<{ data?: unknown }>(path(id, "/photos"), context);
  if (!Array.isArray(response.data)) throw new Error("photos_unavailable");
  return response.data.flatMap((entry: { photo_ref?: unknown } | null) => (typeof entry?.photo_ref === "string" ? [entry.photo_ref] : []));
}

export async function getRemovalPhoto(context: RequestsApiContext, id: string, photoRef: string, signal?: AbortSignal): Promise<Blob> {
  return (await apiBlobRequest(path(id, `/photos/${encodeURIComponent(photoRef)}`), { ...context, signal })).blob;
}

/** Preferência pessoal do som de chamado novo, guardada no servidor. */
export async function getAlarmSound(context: RequestsApiContext): Promise<boolean> {
  if (isMockMode()) return false;
  const response = await apiRequest<{ data?: { alarmSound?: unknown } }>("/authority-removals/preferences", context);
  return response.data?.alarmSound === true;
}

export async function saveAlarmSound(context: RequestsApiContext, alarmSound: boolean): Promise<void> {
  await apiRequest<unknown>("/authority-removals/preferences", { ...context, method: "PUT", body: { alarmSound } });
}
