import { classifyConfirmedCteTransportRoute, FiscalDocumentError, type CTeMunicipality } from "./fiscal-document.types.js";

export interface CTeTransportRouteIdentity {
  readonly tenantId: string;
  readonly processId: string;
  readonly confirmationVersion: string;
}

// Registro congelado pela confirmação da pessoa, com os dois extremos da mesma versão.
export interface ConfirmedCteTransportRoute extends CTeTransportRouteIdentity {
  readonly confirmedAt: Date;
  readonly origin: CTeMunicipality;
  readonly destination: CTeMunicipality;
}

function isConfirmedMunicipality(municipality: CTeMunicipality | null | undefined): boolean {
  return municipality != null
    && typeof municipality.city === "string" && municipality.city.trim() !== ""
    && typeof municipality.uf === "string" && /^[A-Z]{2}$/.test(municipality.uf)
    && typeof municipality.ibge === "string" && /^\d{7}$/.test(municipality.ibge);
}

// A reserva informa a versão esperada e o registro selecionado pela fonte comum para transporte.
export function resolveConfirmedCteTransportRoute(
  expected: CTeTransportRouteIdentity,
  route: ConfirmedCteTransportRoute | null | undefined,
) {
  if (!route || !expected.confirmationVersion?.trim() || !route.confirmationVersion?.trim()
    || !(route.confirmedAt instanceof Date) || !Number.isFinite(route.confirmedAt.getTime())) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "cte_route_confirmation_required",
      "Confirme o trajeto antes de emitir.");
  }

  if (!expected.tenantId?.trim() || !expected.processId?.trim()
    || route.tenantId !== expected.tenantId || route.processId !== expected.processId
    || route.confirmationVersion !== expected.confirmationVersion) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "cte_route_confirmation_mismatch",
      "O trajeto confirmado não corresponde à versão solicitada para este processo.");
  }

  if (!isConfirmedMunicipality(route.origin) || !isConfirmedMunicipality(route.destination)) {
    throw new FiscalDocumentError(422, "FISCAL_DOCUMENT_PENDING", "cte_route_municipality_invalid",
      "Confirme cidade, UF e código IBGE de origem e destino.");
  }

  return { route, documentType: classifyConfirmedCteTransportRoute(route.origin, route.destination) };
}
