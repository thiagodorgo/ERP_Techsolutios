import { normalizeExternalOwner } from "./external-lookup.normalize.js";
import type { VehicleRegistryLookupResult } from "./external-lookup.types.js";

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Decodifica a resposta sintética 2070; ausência de dados é provisoriamente não encontrado. */
export function decodeChecktudoOwnerResponse(raw: Readonly<Record<string, unknown>>): VehicleRegistryLookupResult {
  const body = raw.body;
  if (!record(body) || !("error" in body)) throw new Error("checktudo_owner_invalid_response");
  if (body.error !== null) throw new Error("checktudo_owner_provider_error");
  const data = body.data;
  if (data == null || (record(data) && Object.keys(data).length === 0)) {
    return { status: "NOT_FOUND", opaqueResult: raw };
  }
  if (!record(data) || !record(data.proprietarioAtual)) throw new Error("checktudo_owner_invalid_response");
  const source = data.proprietarioAtual;
  if (typeof source.nomeProprietario !== "string" || !source.nomeProprietario.trim()) {
    throw new Error("checktudo_owner_invalid_response");
  }
  const documentKey = typeof source.docProprietario === "string" ? source.docProprietario : undefined;
  const length = documentKey?.replace(/\D/g, "").length;
  const owner = normalizeExternalOwner({
    displayName: source.nomeProprietario,
    documentType: length === 11 ? "CPF" : length === 14 ? "CNPJ" : "NONE",
    documentKey,
  });
  if (!owner) throw new Error("checktudo_owner_invalid_response");
  return { status: "FOUND", owner, opaqueResult: raw };
}
