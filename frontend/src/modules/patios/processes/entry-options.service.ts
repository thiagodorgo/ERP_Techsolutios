import { isMockMode } from "../../../config/env";
import { apiRequest } from "../../../services/api/client";
import type { EntryChargePreview, EntryChargePreviewParams, ProcessesApiContext } from "./processes.types";

// B-FECHA-RECEPCAO-TELA F0 — as leituras da abertura do processo sob a mesma chave de quem abre (impound:create): pátios
// do recorte, perfis normativos e tipos de veículo, só com id e nome; e o item de cobrança sugerido, sem valor, para quem
// não vê preço.

export type EntryOption = { readonly id: string; readonly name: string };
export type EntryOptions = {
  readonly yards: readonly EntryOption[];
  readonly profiles: readonly EntryOption[];
  readonly vehicleTypes: readonly EntryOption[];
};

function readRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function readRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(readRecord) : [];
}

function readOptions(value: unknown): EntryOption[] {
  return readRows(value)
    .map((row) => ({ id: readText(row.id), name: readText(row.name) }))
    .filter((option) => option.id && option.name);
}

/** Erro sobe para a tela decidir o estado; linha sem id ou nome cai fora. */
export async function getEntryOptions(context: ProcessesApiContext): Promise<EntryOptions> {
  if (isMockMode()) return { yards: [], profiles: [], vehicleTypes: [] };
  const data = readRecord(readRecord(await apiRequest<unknown>("/impound-processes/entry-options", context)).data);
  return { yards: readOptions(data.yards), profiles: readOptions(data.profiles), vehicleTypes: readOptions(data.vehicleTypes) };
}

/**
 * O item sugerido, na forma da prévia para a tela tratar os dois iguais, mas com a quantia VAZIA: o servidor não a manda, a
 * tela não a mostra, e valor vazio na criação quer dizer "não enviado".
 */
export async function getEntryChargeSuggestion(context: ProcessesApiContext, params: EntryChargePreviewParams): Promise<EntryChargePreview> {
  if (isMockMode()) return { currency: "", items: [], daily: null, warnings: [] };
  const query = new URLSearchParams({ profile_id: params.profileId, yard_id: params.yardId });
  if (params.vehicleTypeId) query.set("vehicle_type_id", params.vehicleTypeId);
  if (params.enteredAt) query.set("entered_at", params.enteredAt);
  const response = await apiRequest<unknown>(`/impound-processes/entry-charge-suggestion?${query.toString()}`, context);
  const items = readRows(readRecord(readRecord(response).data).items)
    .map((row) => ({
      source: "PROFILE_REMOVAL" as const,
      kind: "REMOVAL" as const,
      tariffId: readText(row.tariffId),
      serviceCatalogId: readText(row.serviceCatalogId),
      serviceCatalogName: readText(row.serviceCatalogName),
      kindLabel: readText(row.kindLabel),
      billingModeLabel: "",
      quantity: readText(row.quantity) || "1",
      unitAmount: "",
      totalAmount: "",
    }))
    .filter((item) => item.tariffId && item.serviceCatalogId);
  return { currency: "", items, daily: null, warnings: [] };
}
