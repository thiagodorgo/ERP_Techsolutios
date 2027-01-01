import type {
  ListYardResult,
  SpotStatus,
  VehicleClass,
  Yard,
  YardArea,
  YardAreaKind,
  YardSpot,
} from "./yard.types.js";

// Labels PT-BR (neutralidade white-label: "pátio/área/vaga", nunca termo de público-alvo).
const KIND_LABELS: Record<YardAreaKind, string> = {
  BLOCK: "Quadra",
  CORRIDOR: "Corredor",
  ROW: "Fileira",
};

const VEHICLE_CLASS_LABELS: Record<VehicleClass, string> = {
  ANY: "Qualquer veículo",
  MOTORCYCLE: "Motocicleta",
  CAR: "Automóvel",
  TRUCK: "Caminhão / Pesado",
};

const SPOT_STATUS_LABELS: Record<SpotStatus, string> = {
  FREE: "Livre",
  OCCUPIED: "Ocupada",
  BLOCKED: "Bloqueada",
};

// §allowlist: tenant_id NUNCA é exposto (resolvido pelo ator autenticado).
// §allowlist: tenant_id NUNCA é exposto. Dados fiscais/bancários/contato saem SÓ no detalhe (GET/POST/PATCH
// sob yard:read/create/update) — nunca na lista (toYardListDto). CPF/CNPJ e dados bancários são sensíveis
// (leitura com permissão; a movimentação é M05).
// B-LEG-M01-10 (A5, fail-closed): dados bancários e CPF do responsável só saem quando o chamador tem a
// permissão de gerenciar pátios (yard:create/update). O default é OMITIR — quem esquece o flag não vaza.
// B-LEG-M01-10 (achado 5) — `document` aceita CPF (pessoa física, 11 dígitos) ou CNPJ (14). CPF é dado pessoal e
// segue a MESMA regra do A5: só sai para quem gerencia pátios. CNPJ é dado público da empresa e sai para yard:read.
export function isPersonalDocument(document: string | undefined): boolean {
  return typeof document === "string" && document.replace(/\D/g, "").length === 11;
}

export function toYardDto(yard: Yard, options?: { readonly includeSensitive?: boolean }) {
  const includeSensitive = options?.includeSensitive === true;
  const documentIsPersonal = isPersonalDocument(yard.document);
  const dto = {
    id: yard.id,
    branchId: yard.branchId ?? null,
    yardGroupId: yard.yardGroupId ?? null,
    name: yard.name,
    address: yard.address,
    capacityHint: yard.capacityHint ?? null,
    timezone: yard.timezone,
    active: yard.active,
    termTemplate: yard.termTemplate,
    ...(documentIsPersonal ? {} : { document: yard.document ?? null }),
    legalName: yard.legalName ?? null,
    tradeName: yard.tradeName ?? null,
    cityIbgeCode: yard.cityIbgeCode ?? null,
    street: yard.street ?? null,
    addressNumber: yard.addressNumber ?? null,
    addressComplement: yard.addressComplement ?? null,
    addressNeighborhood: yard.addressNeighborhood ?? null,
    addressCity: yard.addressCity ?? null,
    addressState: yard.addressState ?? null,
    zipCode: yard.zipCode ?? null,
    phone: yard.phone ?? null,
    email: yard.email ?? null,
    managerName: yard.managerName ?? null,
    policeStationId: yard.policeStationId ?? null,
    financialAccountId: yard.financialAccountId ?? null,
    latitude: yard.latitude ?? null,
    longitude: yard.longitude ?? null,
    createdBy: yard.createdBy ?? null,
    updatedBy: yard.updatedBy ?? null,
    createdAt: yard.createdAt.toISOString(),
    updatedAt: yard.updatedAt.toISOString(),
  };
  if (includeSensitive) {
    Object.assign(dto, {
      ...(documentIsPersonal ? { document: yard.document ?? null } : {}),
      managerDocument: yard.managerDocument ?? null,
      bankCode: yard.bankCode ?? null,
      bankAgency: yard.bankAgency ?? null,
      bankAgencyDigit: yard.bankAgencyDigit ?? null,
      bankAccount: yard.bankAccount ?? null,
      bankAccountDigit: yard.bankAccountDigit ?? null,
      bankAccountType: yard.bankAccountType ?? null,
    });
  }
  return dto;
}

/** Só o que o seletor precisa: resposta de quem chega à lista por compras, sem `yard:read`. */
export function toYardChoiceListDto(result: ListYardResult) {
  return {
    items: result.items.map(({ id, name, active }) => ({ id, name, active })),
    pagination: { limit: result.limit, offset: result.offset, total: result.total },
  };
}

export function toYardListDto(result: ListYardResult) {
  return {
    items: result.items.map((yard) => ({
      id: yard.id,
      branchId: yard.branchId ?? null,
      yardGroupId: yard.yardGroupId ?? null,
      name: yard.name,
      address: yard.address,
      capacityHint: yard.capacityHint ?? null,
      timezone: yard.timezone,
      active: yard.active,
      createdAt: yard.createdAt.toISOString(),
    })),
    pagination: {
      limit: result.limit,
      offset: result.offset,
      total: result.total,
    },
  };
}

export function toYardAreaDto(area: YardArea) {
  return {
    id: area.id,
    yardId: area.yardId,
    parentId: area.parentId ?? null,
    kind: area.kind,
    kindLabel: KIND_LABELS[area.kind],
    name: area.name,
    covered: area.covered,
    vehicleClass: area.vehicleClass,
    vehicleClassLabel: VEHICLE_CLASS_LABELS[area.vehicleClass],
    createdBy: area.createdBy ?? null,
    updatedBy: area.updatedBy ?? null,
    createdAt: area.createdAt.toISOString(),
    updatedAt: area.updatedAt.toISOString(),
  };
}

export function toYardAreaListDto(areas: readonly YardArea[]) {
  const topNames = new Map<string, number>();
  for (const area of areas) {
    if (!area.parentId) topNames.set(area.name, (topNames.get(area.name) ?? 0) + 1);
  }
  return { items: areas.map((area) => ({
    ...toYardAreaDto(area),
    duplicateTopName: !area.parentId && (topNames.get(area.name) ?? 0) > 1,
  })) };
}

export function toYardSpotDto(spot: YardSpot) {
  return {
    id: spot.id,
    areaId: spot.areaId,
    code: spot.code,
    covered: spot.covered,
    vehicleClass: spot.vehicleClass,
    vehicleClassLabel: VEHICLE_CLASS_LABELS[spot.vehicleClass],
    status: spot.status,
    statusLabel: SPOT_STATUS_LABELS[spot.status],
    currentProcessId: spot.currentProcessId ?? null,
    createdBy: spot.createdBy ?? null,
    updatedBy: spot.updatedBy ?? null,
    createdAt: spot.createdAt.toISOString(),
    updatedAt: spot.updatedAt.toISOString(),
  };
}

export function toYardSpotListDto(spots: readonly YardSpot[]) {
  return { items: spots.map(toYardSpotDto) };
}

// Mapa de ocupação por status (vagas livres/ocupadas/bloqueadas por pátio) — read-only.
export function toYardOccupancyDto(yardId: string, spots: readonly YardSpot[]) {
  const summary = { total: spots.length, free: 0, occupied: 0, blocked: 0 };
  for (const spot of spots) {
    if (spot.status === "FREE") summary.free += 1;
    else if (spot.status === "OCCUPIED") summary.occupied += 1;
    else summary.blocked += 1;
  }
  return {
    yardId,
    summary,
    items: spots.map(toYardSpotDto),
  };
}
