import type { VehicleRegistryRestriction, VehicleRegistryVehicleResult } from "./external-vehicle-lookup.types.js";

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | null => typeof value === "string" && value.trim() ? value.trim() : null;
const restrictionKeys = ["comunicacaoVenda", "outrasRestricoes1", "outrasRestricoes2", "outrasRestricoes3", "outrasRestricoes4", "restricaoAdminisrativa"] as const;

/** Decodifica apenas a ficha sintética; NOT_FOUND é provisório até prova com o provedor. */
export function decodeChecktudoVehicleResponse(input: unknown): VehicleRegistryVehicleResult {
  if (!object(input) || !object(input.status) || input.status.cod !== 200 || !object(input.body)) throw new Error("checktudo_invalid_response");
  const body = input.body;
  if (body.error !== null) throw new Error("checktudo_provider_error_or_incomplete_response");
  if (body.data === undefined || (object(body.data) && Object.keys(body.data).length === 0)) return { status: "NOT_FOUND" };
  if (!object(body.data) || !object(body.data.baseEstadual) || !object(body.headerInfos) || typeof body.headerInfos.date !== "string") throw new Error("checktudo_incomplete_response");
  const date = new Date(body.headerInfos.date);
  if (Number.isNaN(date.getTime())) throw new Error("checktudo_invalid_observation_date");
  const data = body.data;
  const state = data.baseEstadual as ObjectValue;
  const restrictions: VehicleRegistryRestriction[] = [];
  for (const key of restrictionKeys) {
    if (typeof state[key] !== "string") throw new Error("checktudo_incomplete_restrictions");
    const description = (state[key] as string).trim();
    if (description && description.toLocaleUpperCase("pt-BR") !== "NADA CONSTA") restrictions.push({ code: key, description, observedAt: date });
  }
  const brandModel = text(data.marcaModelo);
  const separator = brandModel?.indexOf("/") ?? -1;
  const modelYear = text(data.anoModelo);
  const year = modelYear && /^\d{4}$/.test(modelYear) ? Number(modelYear) : null;
  return { status: "FOUND", vehicle: { brand: separator >= 0 ? text(brandModel!.slice(0, separator)) : brandModel, model: separator >= 0 ? text(brandModel!.slice(separator + 1)) : null, color: text(state.cor), year, chassis: text(data.chassi), renavam: text(state.renavam) }, restrictions, observedAt: date };
}
