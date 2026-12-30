import { classifyConfirmedCteTransportRoute, FiscalDocumentError, type CTeMunicipality } from "./fiscal-document.types.js";

export const CTE_TRANSPORT_PERMISSIONS = ["fiscal_documents:issue", "screen:patios:processo:cte"] as const;

export interface CTeTransportRouteScope {
  readonly tenantId: string;
  readonly processId: string;
}

export interface CTeTransportRouteIdentity extends CTeTransportRouteScope {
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

export interface CTeTransportRouteConfirmationInput extends CTeTransportRouteScope {
  readonly confirmedByUserId: string;
  readonly confirmedAt: Date;
  readonly origin: CTeMunicipality;
  readonly destination: CTeMunicipality;
}

export interface StoredCteTransportRoute extends CTeTransportRouteConfirmationInput {
  readonly version: number;
}

// Todas as operações usam a mesma transação READ COMMITTED e o contexto de organização do chamador.
export interface CTeTransportRouteRepository {
  lockProcess(scope: CTeTransportRouteScope): Promise<void>;
  findLatest(scope: CTeTransportRouteScope): Promise<StoredCteTransportRoute | null>;
  insert(confirmation: StoredCteTransportRoute): Promise<void>;
}

function toConfirmedRoute(confirmation: StoredCteTransportRoute) {
  const { tenantId, processId, version, confirmedAt, origin, destination } = confirmation;
  return { tenantId, processId, confirmationVersion: String(version), confirmedAt, origin, destination };
}

export function sameMunicipality(left: CTeMunicipality, right: CTeMunicipality): boolean {
  return left.city === right.city && left.uf === right.uf && left.ibge === right.ibge;
}

export async function confirmCteTransportRoute(
  repository: CTeTransportRouteRepository,
  input: CTeTransportRouteConfirmationInput,
  expectedVersion?: number,
) {
  await repository.lockProcess(input);
  const previous = await repository.findLatest(input);
  const currentVersion = previous?.version ?? 0;
  if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
    if (previous && currentVersion === expectedVersion + 1 && previous.confirmedByUserId === input.confirmedByUserId
      && sameMunicipality(previous.origin, input.origin) && sameMunicipality(previous.destination, input.destination)) {
      const route = toConfirmedRoute(previous);
      return resolveConfirmedCteTransportRoute(route, route);
    }
    throw new FiscalDocumentError(409, "CTE_ROUTE_CONFIRMATION_CHANGED", "cte_route_confirmation_changed",
      "O trajeto foi atualizado. Confira os municípios antes de confirmar novamente.");
  }
  const confirmation = { ...input, version: currentVersion + 1 };
  const route = toConfirmedRoute(confirmation);
  const result = resolveConfirmedCteTransportRoute(route, route);
  await repository.insert(confirmation);
  return result;
}

export type CTeTransportRouteReader = Pick<CTeTransportRouteRepository, "findLatest">;

// A escrita já detém a trava do processo. A prévia apenas consulta a versão vigente.
export async function resolveLatestCteTransportRoute(
  repository: CTeTransportRouteReader,
  scope: CTeTransportRouteScope,
  expectedVersion?: string,
) {
  const latest = await repository.findLatest(scope);
  const route = latest && toConfirmedRoute(latest);
  const confirmationVersion = expectedVersion ?? route?.confirmationVersion ?? "";
  return resolveConfirmedCteTransportRoute({ ...scope, confirmationVersion }, route);
}

// Use na unidade de escrita do ato. A trava permanece até o término da transação do chamador.
export async function resolveCteTransportRouteForUse(
  repository: CTeTransportRouteRepository,
  expected: CTeTransportRouteIdentity,
) {
  await repository.lockProcess(expected);
  return resolveLatestCteTransportRoute(repository, expected, expected.confirmationVersion ?? "");
}
