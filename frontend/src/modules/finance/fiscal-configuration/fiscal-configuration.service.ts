import { apiRequest } from "../../../services/api/client";
import { adaptFiscalConfiguration, adaptYardChargeLinks } from "./fiscal-configuration.adapter";
import type { ChargeServiceEntry, FiscalApiContext, FiscalConfiguration, FiscalRecordKind, MunicipalEvidence, YardChargeLinks } from "./fiscal-configuration.types";

const linksPath = (yardId: string) => `/fiscal/yards/${encodeURIComponent(yardId)}/charge-service-links`;
const classificationPath = (id: string) => `/fiscal/service-classifications/${encodeURIComponent(id)}`;
const RECORD_PATHS: Record<FiscalRecordKind, string> = {
  classification: "/fiscal/service-classifications",
  rule: "/fiscal/tax-rules",
  issuer: "/fiscal/issuer-settings",
};

export async function getFiscalConfiguration(context: FiscalApiContext): Promise<FiscalConfiguration> {
  return adaptFiscalConfiguration(await apiRequest<unknown>("/fiscal/configuration", context));
}

export async function getYardChargeLinks(context: FiscalApiContext, yardId: string): Promise<YardChargeLinks> {
  return adaptYardChargeLinks(await apiRequest<unknown>(linksPath(yardId), context), yardId);
}

/** Uma linha por vez; os dois identificadores vão sempre explícitos, e `null` na classificação retira o vínculo. */
export async function saveChargeServiceLink(context: FiscalApiContext, yardId: string, entry: Pick<ChargeServiceEntry, "kind" | "serviceCatalogId">, classificationId: string | null): Promise<void> {
  await apiRequest<unknown>(linksPath(yardId), { ...context, method: "PUT", body: { kind: entry.kind, serviceCatalogId: entry.serviceCatalogId, classificationId } });
}

export async function saveMunicipalEvidence(context: FiscalApiContext, classificationId: string, evidence: MunicipalEvidence): Promise<void> {
  await apiRequest<unknown>(`${classificationPath(classificationId)}/municipal-evidence`, { ...context, method: "PUT", body: { ...evidence } });
}

export async function publishClassification(context: FiscalApiContext, classificationId: string): Promise<void> {
  await apiRequest<unknown>(`${classificationPath(classificationId)}/activate`, { ...context, method: "POST" });
}

export async function createFiscalRecord(context: FiscalApiContext, kind: FiscalRecordKind, body: Record<string, unknown>): Promise<void> {
  await apiRequest<unknown>(RECORD_PATHS[kind], { ...context, method: "POST", body });
}
