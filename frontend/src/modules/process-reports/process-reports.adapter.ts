import type { ProcessMovementsReport, ProcessReportPagination, ProcessReportRow, RemovalAuthorityTotal, RemovalsReport, ReportScopeChoice, ReportScopes, VehicleTypeSummary } from "./process-reports.types";

type UnknownRecord = Record<string, unknown>;
const record = (value: unknown): UnknownRecord | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : null;
const text = (value: unknown): string | null => typeof value === "string" ? value : null;
const number = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

export function adaptProcessMovements(input: unknown): ProcessMovementsReport {
  const raw = unwrap(input);
  const groups = record(raw.groups);
  if (!Array.isArray(raw.items) || !groups || !Array.isArray(raw.byVehicleType)) throw new Error("Relatório de entradas e saídas inválido.");
  return {
    items: raw.items.map(adaptRow).filter((item): item is ProcessReportRow => item !== null),
    pagination: adaptPagination(raw.pagination),
    groups: { entered: requiredNumber(groups.entered), exited: requiredNumber(groups.exited), still_in_yard: requiredNumber(groups.still_in_yard), auction_exit: requiredNumber(groups.auction_exit) },
    byVehicleType: raw.byVehicleType.map(adaptVehicleType).filter((item): item is VehicleTypeSummary => item !== null),
    totalVehicles: requiredNumber(raw.totalVehicles),
  };
}

export function adaptRemovals(input: unknown): RemovalsReport {
  const raw = unwrap(input);
  if (!Array.isArray(raw.items)) throw new Error("Relatório de remoções inválido.");
  return { items: raw.items.map(adaptRow).filter((item): item is ProcessReportRow => item !== null), pagination: adaptPagination(raw.pagination), totalVehicles: requiredNumber(raw.totalVehicles), ...(Array.isArray(raw.byAuthority) ? { byAuthority: raw.byAuthority.map(adaptAuthorityTotal) } : {}) };
}

function adaptAuthorityTotal(value: unknown): RemovalAuthorityTotal {
  const raw = record(value);
  if (!raw || typeof raw.label !== "string") throw new Error("Totais por delegacia inválidos.");
  return { id: text(raw.id), label: raw.label, total: requiredNumber(raw.total) };
}

export function adaptScopes(input: unknown): ReportScopes {
  const raw = unwrap(input);
  // Quem só tem o relatório de remoções recebe só UOP, tipo de veículo e origem; os outros filtros dele não aparecem.
  if (![raw.branches, raw.yards, raw.authorities].every(Array.isArray) && ![raw.uops, raw.vehicleTypes, raw.origins].every(Array.isArray)) throw new Error("Listas de filtro inválidas.");
  return { branches: adaptChoices(raw.branches), yards: adaptChoices(raw.yards), authorities: adaptChoices(raw.authorities),
    uops: adaptChoices(raw.uops), vehicleTypes: adaptChoices(raw.vehicleTypes), origins: adaptChoices(raw.origins), organizationWide: typeof raw.organizationWide === "boolean" ? raw.organizationWide : null,
  };
}

/** Lista que o servidor não manda fica vazia, e o filtro dela não aparece. */
function adaptChoices(value: unknown): ReportScopeChoice[] { return Array.isArray(value) ? value.flatMap(adaptChoice) : []; }

function adaptChoice(value: unknown): ReportScopeChoice[] {
  const raw = record(value);
  return raw && typeof raw.id === "string" && typeof raw.label === "string" ? [{ id: raw.id, label: raw.label }] : [];
}

function unwrap(input: unknown): UnknownRecord {
  const envelope = record(input);
  const raw = record(envelope?.data) ?? envelope;
  if (!raw) throw new Error("Envelope de relatório inválido.");
  return raw;
}

function adaptPagination(value: unknown): ProcessReportPagination {
  const raw = record(value);
  if (!raw) throw new Error("Paginação de relatório inválida.");
  return { limit: requiredNumber(raw.limit), offset: requiredNumber(raw.offset), total: requiredNumber(raw.total) };
}

function adaptRow(value: unknown): ProcessReportRow | null {
  const raw = record(value);
  if (!raw || typeof raw.id !== "string") return null;
  return {
    id: raw.id, plate: text(raw.plate), brand: text(raw.brand), model: text(raw.model), drv: text(raw.drv), ownerName: text(raw.ownerName),
    status: text(raw.statusLabel) ?? text(raw.status) ?? "—", yardName: text(raw.yardName), enteredAt: text(raw.enteredAt), exitedAt: text(raw.releasedAt) ?? text(raw.exitedAt),
    vehicleTypeId: text(raw.vehicleTypeId), vehicleTypeName: text(raw.vehicleTypeName), sectorName: text(raw.branchName) ?? text(raw.sectorName),
    uopName: text(raw.uopName), authorityName: text(raw.profileName) ?? text(raw.authorityName), origin: text(raw.originAuthority) ?? text(raw.origin),
    entriesInPeriod: number(raw.entryCount) ?? undefined, driverName: text(raw.driverName),
  };
}

function adaptVehicleType(value: unknown): VehicleTypeSummary | null {
  const raw = record(value);
  if (!raw || typeof raw.name !== "string" || number(raw.quantity) === null) return null;
  return {
    vehicleTypeId: text(raw.vehicleTypeId), name: raw.name, quantity: requiredNumber(raw.quantity),
    percent: typeof raw.percent === "number" ? raw.percent : null,
  };
}

function requiredNumber(value: unknown): number {
  const parsed = number(value);
  if (parsed === null) throw new Error("Número de relatório inválido.");
  return parsed;
}
