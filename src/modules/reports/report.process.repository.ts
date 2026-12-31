import { Prisma, type PrismaClient } from "@prisma/client";

import { withTenantRls } from "../../database/rls.js";
import { getMemoryAuthorityUnitRepository } from "../authority/authority-unit.repository.js";
import type { RemovalScopeOptions, ReportScopeOption } from "./report.types.js";
import {
  EXIT_STATUSES,
  REPORT_IN_YARD_STATUSES,
  SETTLED_STATUSES,
  type GroupCounts,
  type ProcessMovementFilters,
  type ProcessMovementQuery,
  type ProcessMovementRepositoryResult,
  type ProcessMovementRow,
  type ProcessPeriod,
  type ProcessReportBase,
  type ProcessReportSortDir,
  type ProcessReportSortField,
  type ProcessSheetFacts,
  type RemovalsAuthorityTotal,
  type RemovalsFilters,
  type RemovalsQuery,
  type RemovalsRepositoryResult,
  type RemovalRow,
  type VehicleTypeAggregation,
} from "./report.process.types.js";

export type ProcessMovementSeed = {
  readonly id: string;
  readonly status: string;
  readonly enteredAt: Date | null;
  readonly releasedAtList: readonly Date[] | null;
  readonly settledAtList: readonly Date[];
  readonly plate: string | null;
  readonly unidentified?: boolean;
  readonly brand: string | null;
  readonly model: string | null;
  readonly drv: string | null;
  readonly driverName: string | null;
  readonly ownerName: string | null;
  readonly yardId: string | null;
  readonly yardName: string | null;
  readonly branchId: string | null;
  readonly branchName: string | null;
  readonly uopId: string | null;
  readonly uopName: string | null;
  readonly profileId: string | null;
  readonly profileName: string | null;
  readonly supplierId?: string;
  readonly towDriverId?: string;
  readonly originAuthority: string;
  readonly vehicleTypeId: string | null;
  readonly vehicleTypeName: string | null;
  readonly identityId?: string;
  readonly sealNumber?: string | null;
  readonly chassis?: string | null;
  readonly entryPhotos?: number;
  readonly exitPhotos?: number;
  readonly fiscalNumbers?: readonly string[];
};

export interface ProcessReportRepository {
  listMovements(input: ProcessMovementQuery): Promise<ProcessMovementRepositoryResult>;
  /** Lacre, chassi, fotos e notas dos processos JÁ recortados por `listMovements`; nunca escolhe processo por conta própria. */
  listProcessSheetFacts(tenantId: string, processIds: readonly string[]): Promise<ReadonlyMap<string, ProcessSheetFacts>>;
  countGroups(base: ProcessReportBase, period: ProcessPeriod): Promise<GroupCounts>;
  aggregateByType(input: Omit<ProcessMovementQuery, "limit" | "offset" | "sortBy" | "sortDir">): Promise<VehicleTypeAggregation[]>;
  listRemovals(input: RemovalsQuery): Promise<RemovalsRepositoryResult>;
  countRemovals(input: Omit<RemovalsQuery, "limit" | "offset">): Promise<number>;
  /** O filtro de UOP aponta para o cadastro de Órgãos e unidades desta organização (e não para uma filial)? */
  isAuthorityUnit(tenantId: string, id: string): Promise<boolean>;
  recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void>;
}

const STATUS_LABELS: Record<string, string> = {
  IN_REMOVAL: "Em remoção",
  RECEPTION: "Recepção",
  ACTIVE_CUSTODY: "Custódia ativa",
  RELEASE_IN_PROGRESS: "Liberação em andamento",
  RELEASED_FOR_REPAIR: "Liberado para reparo",
  RELEASED: "Liberado",
  AUCTION_ELIGIBLE: "Elegível a leilão",
  AUCTION_PREP: "Em preparação de leilão",
  LOTTED: "Loteado",
  AUCTIONED: "Arrematado",
  AUCTION_CLOSED: "Leilão encerrado",
  DIRECT_RECYCLING: "Reciclagem direta",
  JUDICIAL_HOLD: "Bloqueio judicial",
  TRANSFERRED_OUT: "Transferido",
  CLOSED: "Encerrado",
};

// Fonte unica do where-base por tenant (PLANO C3 passo 1). O InMemory filtra por este tenant_id e o
// Prisma monta a clausula SQL a partir dele; a mutacao M1 (tenant_id -> undefined) quebra os dois.
function tenantWhere(input: { readonly tenantId: string }): { readonly tenant_id: string } {
  const baseWhere = { tenant_id: input.tenantId };
  return baseWhere;
}

// Fonte unica do OR de 3 ramos do date_type=auto (PLANO §3.5). Generica de proposito: o InMemory passa
// booleanos por linha e o Prisma passa clausulas Prisma.sql; a mutacao M6 (so o ramo de entrada) quebra
// os dois ao mesmo tempo.
function autoBranches<T>(exitBranch: T, settledBranch: T, entryBranch: T): readonly T[] {
  const branches = {
    OR: [exitBranch, settledBranch, entryBranch],
  };
  return branches.OR;
}

// Fonte unica do janelamento de saida do still_in_yard (PLANO §3.4): released_at NULL ou >= fim do
// periodo. O InMemory avalia booleano por linha; o Prisma gera o par IS NULL / >= a partir dos mesmos
// ramos. A mutacao M16 (remover a condicao de saida) quebra os dois.
function stillInYardReleaseWindow(toExclusive: Date): ReadonlyArray<{ readonly released_at: null | { readonly gte: Date } }> {
  const releaseWindow = {
    OR: [{ released_at: null }, { released_at: { gte: toExclusive } }],
  };
  return releaseWindow.OR;
}

function movementOrderSpec(sortBy: ProcessReportSortField, sortDir: ProcessReportSortDir): ReadonlyArray<Record<string, string>> {
  const spec = {
    orderBy: [{ [sortBy]: sortDir }, { id: "desc" }],
  };
  return spec.orderBy;
}

function inRange(value: Date | null, from: Date | undefined, toExclusive: Date | undefined): boolean {
  return value !== null && (!from || value.getTime() >= from.getTime()) && (!toExclusive || value.getTime() < toExclusive.getTime());
}

function plateOf(seed: ProcessMovementSeed): string | null {
  if (seed.unidentified) return "sem identificação";
  return seed.plate;
}

function latestReleaseOf(seed: ProcessMovementSeed): Date | null {
  const values = (seed.releasedAtList ?? []).filter((value): value is Date => value !== null);
  return values.length === 0 ? null : new Date(Math.max(...values.map((value) => value.getTime())));
}

function settledAtListOf(seed: ProcessMovementSeed): readonly Date[] {
  return seed.settledAtList.filter((value): value is Date => value !== null);
}

function seedInCommonScope(seed: ProcessMovementSeed, input: ProcessReportBase): boolean {
  if (input.branchId !== undefined && seed.branchId !== input.branchId) return false;
  if (input.yardId !== undefined && seed.yardId !== input.yardId) return false;
  if (input.uopId !== undefined && seed.uopId !== input.uopId) return false;
  if (input.profileId !== undefined && seed.profileId !== input.profileId) return false;
  if (input.vehicleTypeId !== undefined && seed.vehicleTypeId !== input.vehicleTypeId) return false;
  if (input.supplierId !== undefined && seed.supplierId !== input.supplierId) return false;
  if (input.towDriverId !== undefined && seed.towDriverId !== input.towDriverId) return false;
  const origin = input.origin;
  const originFilter = {
    origin_authority: origin,
  };
  if (originFilter.origin_authority !== undefined && seed.originAuthority !== originFilter.origin_authority) return false;
  return true;
}

function seedInActorScope(seed: ProcessMovementSeed, input: ProcessReportBase): boolean {
  const branchIds = input.allowedBranchIds;
  const yardIds = input.allowedYardIds;
  const teamIds = input.allowedTeamIds;
  const authorityIds = input.allowedAuthorityIds;
  if (branchIds === undefined && yardIds === undefined && teamIds === undefined && authorityIds === undefined) return true;
  const granted: boolean[] = [];
  if (branchIds !== undefined && branchIds.length > 0 && seed.branchId !== null) granted.push(branchIds.includes(seed.branchId));
  if (yardIds !== undefined && yardIds.length > 0 && seed.yardId !== null) granted.push(yardIds.includes(seed.yardId));
  if (authorityIds !== undefined && authorityIds.length > 0 && seed.profileId !== null) granted.push(authorityIds.includes(seed.profileId));
  if (teamIds !== undefined && teamIds.length > 0) return true; // semente sem team_id; escopo TEAM so e exercitado no banco
  if (granted.length === 0) return false;
  return granted.includes(true);
}

function seedMatchesStatus(seed: ProcessMovementSeed, status: string | undefined): boolean {
  if (status === undefined) return true;
  if (status === "IN_YARD") return REPORT_IN_YARD_STATUSES.includes(seed.status);
  return seed.status === status;
}

function seedMatchesPlate(seed: ProcessMovementSeed, plate: string | undefined): boolean {
  if (plate === undefined) return true;
  const normalized = (seed.plate ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return normalized === plate;
}

function seedInMovementSelection(seed: ProcessMovementSeed, input: Pick<ProcessMovementQuery, "group" | "dateType" | "from" | "toExclusive">): boolean {
  const { group, dateType, from, toExclusive } = input;
  if (group === "entered") return inRange(seed.enteredAt, from, toExclusive);
  if (group === "exited") return inRange(latestReleaseOf(seed), from, toExclusive);
  if (group === "still_in_yard") return seedInStillInYard(seed, toExclusive);
  if (group === "auction_exit") return (seed.status === "AUCTIONED" || seed.status === "AUCTION_CLOSED") && inRange(latestReleaseOf(seed), from, toExclusive);
  if (dateType === "entry") return inRange(seed.enteredAt, from, toExclusive);
  if (dateType === "exit") return inRange(latestReleaseOf(seed), from, toExclusive);
  if (dateType === "payment") return settledAtListOf(seed).some((settledAt) => inRange(settledAt, from, toExclusive));
  return seedInAutoRange(seed, from, toExclusive);
}

function seedInStillInYard(seed: ProcessMovementSeed, toExclusive: Date | undefined): boolean {
  if (!REPORT_IN_YARD_STATUSES.includes(seed.status)) return false;
  if (!toExclusive) return true;
  if (seed.enteredAt === null || seed.enteredAt >= toExclusive) return false;
  const release = latestReleaseOf(seed);
  return stillInYardReleaseWindow(toExclusive).some((branch) =>
    branch.released_at === null ? release === null : release !== null && release.getTime() >= branch.released_at.gte.getTime());
}

function seedInAutoRange(seed: ProcessMovementSeed, from: Date | undefined, toExclusive: Date | undefined): boolean {
  if (!from && !toExclusive) return true;
  const exitBranch = EXIT_STATUSES.includes(seed.status) && inRange(latestReleaseOf(seed), from, toExclusive);
  const settledBranch = !EXIT_STATUSES.includes(seed.status) && settledAtListOf(seed).some((settledAt) => inRange(settledAt, from, toExclusive));
  const demaisStatus = {
    status: { notIn: [...EXIT_STATUSES, ...SETTLED_STATUSES] },
  };
  const entryBranch = !demaisStatus.status.notIn.includes(seed.status)
    && settledAtListOf(seed).every((settledAt) => !inRange(settledAt, from, toExclusive))
    && inRange(seed.enteredAt, from, toExclusive);
  return autoBranches(exitBranch, settledBranch, entryBranch).includes(true);
}

function seedRowsForSelection(seeds: readonly ProcessMovementSeed[], input: ProcessMovementQuery): ProcessMovementSeed[] {
  const filtered = seeds.filter((seed) => seedMatchesStatus(seed, input.status) && seedMatchesPlate(seed, input.plate) && seedInCommonScope(seed, input) && seedInActorScope(seed, input) && seedInMovementSelection(seed, input));
  const order = movementOrderSpec(input.sortBy, input.sortDir);
  const primaryKey = (Object.keys(order[0] ?? {})[0] ?? "entered_at") as ProcessReportSortField | "id";
  const primary = order[0];
  const direction = primary?.[primaryKey] === "asc" ? 1 : -1;
  const sorted = [...filtered].sort((left, right) => {
    const leftValue = sortValueOf(left, primaryKey);
    const rightValue = sortValueOf(right, primaryKey);
    const compared = typeof leftValue === "number" && typeof rightValue === "number"
      ? leftValue - rightValue
      : String(leftValue ?? "").localeCompare(String(rightValue ?? ""));
    return compared * direction || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0);
  });
  return sorted;
}

function sortValueOf(seed: ProcessMovementSeed, key: ProcessReportSortField | "id"): number | string | Date | null {
  if (key === "released_at") return latestReleaseOf(seed)?.getTime() ?? Number.POSITIVE_INFINITY;
  if (key === "entered_at") return seed.enteredAt?.getTime() ?? Number.POSITIVE_INFINITY;
  if (key === "vehicle_plate") return seed.plate ?? "";
  if (key === "status") return seed.status;
  return seed.id;
}

function mapSeedToMovementRow(seed: ProcessMovementSeed, siblings: readonly ProcessMovementSeed[]): ProcessMovementRow {
  return {
    id: seed.id,
    plate: plateOf(seed),
    brand: seed.brand,
    model: seed.model,
    drv: seed.drv,
    ownerName: seed.ownerName,
    status: seed.status,
    statusLabel: STATUS_LABELS[seed.status] ?? seed.status,
    yardName: seed.yardName,
    enteredAt: seed.enteredAt,
    releasedAt: latestReleaseOf(seed),
    vehicleTypeId: seed.vehicleTypeId,
    vehicleTypeName: seed.vehicleTypeName,
    branchName: seed.branchName,
    uopName: seed.uopName,
    profileName: seed.profileName,
    originAuthority: seed.originAuthority,
    entryCount: seed.identityId ? siblings.filter((item) => item.identityId === seed.identityId).length : 1,
  };
}
type MovementSelection = Pick<ProcessMovementFilters, "group" | "dateType" | "from" | "toExclusive">;
type RemovalsSelection = Pick<RemovalsFilters, "dateType" | "from" | "toExclusive">;

type RemovalOptionKind = "UOP" | "TIPO_VEICULO" | "ORIGEM";
type RemovalOption = ReportScopeOption & { readonly kind: RemovalOptionKind };

function removalOptions(rows: readonly RemovalOption[]): RemovalScopeOptions {
  const unique = (kind: RemovalOptionKind) => [...new Map(
    rows.filter((row) => row.kind === kind).map((row) => [row.id, row]),
  ).values()].sort((a, b) => a.label.localeCompare(b.label, "pt-BR") || a.id.localeCompare(b.id));
  return { uops: unique("UOP"), vehicleTypes: unique("TIPO_VEICULO"), origins: unique("ORIGEM") };
}

export async function readRemovalScopeOptions(
  tx: Prisma.TransactionClient,
  tenantId: string,
  allowedYardIds: readonly string[] | undefined,
): Promise<RemovalScopeOptions> {
  const input = { tenantId, allowedYardIds };
  const where = Prisma.join(conditionsFor(input), " AND ");
  const rows = await tx.$queryRaw<RemovalOption[]>`
    SELECT DISTINCT choice.id, choice.label, choice.kind
    ${processFromSql()}
    LEFT JOIN branches ub ON ub.tenant_id = ip.tenant_id AND ub.id = ip.uop_id
    LEFT JOIN authority_units au ON au.tenant_id = ip.tenant_id AND au.id = ip.authority_unit_id
    LEFT JOIN vehicle_types vt ON vt.tenant_id = ip.tenant_id AND vt.id = ip.vehicle_type_id
    CROSS JOIN LATERAL (VALUES
      (COALESCE(au.id, ub.id)::text, COALESCE(au.name, ub.name), 'UOP'),
      (vt.id::text, vt.name, 'TIPO_VEICULO'),
      (ip.origin_authority, ip.origin_authority, 'ORIGEM')
    ) AS choice(id, label, kind)
    WHERE ${where} AND choice.id IS NOT NULL AND btrim(choice.id) <> ''
  `;
  return removalOptions(rows);
}

// ---------- SQL helpers ----------

function tenantSql(input: { readonly tenantId: string }): Prisma.Sql {
  return Prisma.sql`ip.tenant_id = ${tenantWhere(input).tenant_id}::uuid`;
}

function processFromSql(): Prisma.Sql {
  return Prisma.sql`FROM impound_processes ip LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id`;
}

function processAuthorityJoinSql(): Prisma.Sql {
  return Prisma.sql`
    LEFT JOIN jurisdiction_profiles jp ON jp.tenant_id = ip.tenant_id AND jp.id = ip.profile_id
  `;
}

function latestReleaseSql(): Prisma.Sql {
  return Prisma.sql`(SELECT MAX(r.released_at) FROM impound_releases r WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id AND r.status = 'COMPLETED' AND r.released_at IS NOT NULL)`;
}

function scopeSql(input: ProcessReportBase, alias = "ip", yardAlias = "y"): Prisma.Sql | null {
  const allowedBranchIds = input.allowedBranchIds;
  const allowedYardIds = input.allowedYardIds;
  const allowedTeamIds = input.allowedTeamIds;
  const allowedAuthorityIds = input.allowedAuthorityIds;
  if (allowedBranchIds === undefined && allowedYardIds === undefined && allowedTeamIds === undefined && allowedAuthorityIds === undefined) return null;
  const branches: Prisma.Sql[] = [];
  if (allowedBranchIds !== undefined && allowedBranchIds.length > 0) branches.push(Prisma.sql`COALESCE(${Prisma.raw(alias)}.branch_id, ${Prisma.raw(yardAlias)}.branch_id) = ANY(${[...allowedBranchIds]}::uuid[])`);
  if (allowedYardIds !== undefined && allowedYardIds.length > 0) branches.push(Prisma.sql`${Prisma.raw(alias)}.yard_id = ANY(${[...allowedYardIds]}::uuid[])`);
  if (allowedTeamIds !== undefined && allowedTeamIds.length > 0) branches.push(Prisma.sql`EXISTS (SELECT 1 FROM work_orders wo WHERE wo.tenant_id = ${Prisma.raw(alias)}.tenant_id AND wo.id = ${Prisma.raw(alias)}.service_order_id AND wo.team_id = ANY(${[...allowedTeamIds]}::uuid[]))`);
  if (allowedAuthorityIds !== undefined && allowedAuthorityIds.length > 0) branches.push(Prisma.sql`${Prisma.raw(alias)}.profile_id = ANY(${[...allowedAuthorityIds]}::uuid[])`);
  if (branches.length === 0) return Prisma.sql`FALSE`;
  return Prisma.sql`(${Prisma.join(branches, " OR ")})`;
}

function commonFilterSql(input: ProcessReportBase & { readonly status?: string; readonly plate?: string }): Prisma.Sql | null {
  const conditions: Prisma.Sql[] = [];
  if (input.branchId !== undefined) conditions.push(Prisma.sql`ip.branch_id = ${input.branchId}::uuid`);
  if (input.yardId !== undefined) conditions.push(Prisma.sql`ip.yard_id = ${input.yardId}::uuid`);
  if (input.uopId !== undefined) conditions.push(Prisma.sql`(ip.authority_unit_id = ${input.uopId}::uuid OR ip.uop_id = ${input.uopId}::uuid)`);
  if (input.profileId !== undefined) conditions.push(Prisma.sql`ip.profile_id = ${input.profileId}::uuid`);
  if (input.vehicleTypeId !== undefined) conditions.push(Prisma.sql`ip.vehicle_type_id = ${input.vehicleTypeId}::uuid`);
  if (input.supplierId !== undefined) conditions.push(Prisma.sql`ip.supplier_id = ${input.supplierId}::uuid`);
  if (input.towDriverId !== undefined) conditions.push(Prisma.sql`ip.tow_driver_id = ${input.towDriverId}::uuid`);
  if (input.origin !== undefined) conditions.push(Prisma.sql`ip.origin_authority = ${input.origin}`);
  if (input.status === "IN_YARD") conditions.push(Prisma.sql`ip.status = ANY(${[...REPORT_IN_YARD_STATUSES]}::text[])`);
  else if (input.status !== undefined) conditions.push(Prisma.sql`ip.status = ${input.status}`);
  if (input.plate !== undefined) conditions.push(Prisma.sql`REGEXP_REPLACE(UPPER(COALESCE(ip.vehicle_plate, '')), '[^A-Z0-9]', '', 'g') = ${input.plate}`);
  return conditions.length === 0 ? null : Prisma.join(conditions, " AND ");
}

function rangeSql(column: Prisma.Sql, from: Date | undefined, toExclusive: Date | undefined): Prisma.Sql {
  const bounds: Prisma.Sql[] = [];
  if (from) bounds.push(Prisma.sql`${column} >= ${from}`);
  if (toExclusive) bounds.push(Prisma.sql`${column} < ${toExclusive}`);
  return bounds.length === 0 ? Prisma.empty : Prisma.join(bounds, " AND ");
}

function enteredRangeSql(from: Date | undefined, toExclusive: Date | undefined, allowOpen: boolean): Prisma.Sql {
  if (!from && !toExclusive) return allowOpen ? Prisma.sql`ip.entered_at IS NOT NULL` : Prisma.sql`FALSE`;
  return rangeSql(Prisma.sql`ip.entered_at`, from, toExclusive);
}

function releaseRangeSql(from: Date | undefined, toExclusive: Date | undefined): Prisma.Sql {
  if (!from && !toExclusive) return Prisma.sql`FALSE`;
  return Prisma.sql`EXISTS (SELECT 1 FROM impound_releases r WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id AND r.status = 'COMPLETED' AND ${rangeSql(Prisma.sql`r.released_at`, from, toExclusive)})`;
}

function chargeRangeSql(from: Date | undefined, toExclusive: Date | undefined): Prisma.Sql {
  if (!from && !toExclusive) return Prisma.sql`EXISTS (SELECT 1 FROM process_charges c WHERE c.tenant_id = ip.tenant_id AND c.process_id = ip.id AND c.settled_at IS NOT NULL)`;
  return Prisma.sql`EXISTS (SELECT 1 FROM process_charges c WHERE c.tenant_id = ip.tenant_id AND c.process_id = ip.id AND ${rangeSql(Prisma.sql`c.settled_at`, from, toExclusive)})`;
}

function stillInYardSql(toExclusive: Date | undefined): Prisma.Sql {
  const statuses = [...REPORT_IN_YARD_STATUSES];
  if (!toExclusive) return Prisma.sql`ip.status = ANY(${statuses}::text[])`;
  const window = stillInYardReleaseWindow(toExclusive);
  const gteBranch = window.find((branch): branch is { readonly released_at: { readonly gte: Date } } => branch.released_at !== null);
  const releaseCondition = gteBranch
    ? Prisma.sql`(${latestReleaseSql()} IS NULL OR ${latestReleaseSql()} >= ${gteBranch.released_at.gte})`
    : Prisma.sql`(${latestReleaseSql()} IS NULL)`;
  return Prisma.sql`ip.status = ANY(${statuses}::text[]) AND ip.entered_at < ${toExclusive} AND ${releaseCondition}`;
}

function auctionExitSql(from: Date | undefined, toExclusive: Date | undefined): Prisma.Sql {
  if (!from || !toExclusive) return Prisma.sql`FALSE`;
  return Prisma.sql`ip.status IN ('AUCTIONED', 'AUCTION_CLOSED') AND ${latestReleaseSql()} >= ${from} AND ${latestReleaseSql()} < ${toExclusive}`;
}

function movementAutoSql(from: Date | undefined, toExclusive: Date | undefined): Prisma.Sql {
  if (!from && !toExclusive) return Prisma.sql`TRUE`;
  const exits = [...EXIT_STATUSES];
  const exitBranch = Prisma.sql`(ip.status = ANY(${exits}::text[]) AND ${releaseRangeSql(from, toExclusive)})`;
  const settledBranch = Prisma.sql`(NOT (ip.status = ANY(${exits}::text[])) AND ${chargeRangeSql(from, toExclusive)})`;
  const entryBranch = Prisma.sql`(NOT (ip.status = ANY(${exits}::text[])) AND NOT (${chargeRangeSql(from, toExclusive)}) AND ip.entered_at >= ${from} AND ip.entered_at < ${toExclusive})`;
  return Prisma.sql`(${Prisma.join(autoBranches(exitBranch, settledBranch, entryBranch), " OR ")})`;
}

function movementSelectionSql(input: MovementSelection): Prisma.Sql {
  const { group, dateType, from, toExclusive } = input;
  if (group === "entered") return enteredRangeSql(from, toExclusive, false);
  if (group === "exited") return releaseRangeSql(from, toExclusive);
  if (group === "still_in_yard") return stillInYardSql(toExclusive);
  if (group === "auction_exit") return auctionExitSql(from, toExclusive);
  if (dateType === "entry") return enteredRangeSql(from, toExclusive, true);
  if (dateType === "exit") return releaseRangeSql(from, toExclusive);
  if (dateType === "payment") return chargeRangeSql(from, toExclusive);
  return movementAutoSql(from, toExclusive);
}

function conditionsFor(input: ProcessReportBase & { readonly status?: string; readonly plate?: string }): Prisma.Sql[] {
  const conditions: Prisma.Sql[] = [tenantSql(input)];
  const scope = scopeSql(input);
  const common = commonFilterSql(input);
  if (scope) conditions.push(scope);
  if (common) conditions.push(common);
  return conditions;
}

function movementConditions(input: ProcessReportBase & MovementSelection & { readonly status?: string; readonly plate?: string }): Prisma.Sql[] {
  return [...conditionsFor(input), movementSelectionSql(input)];
}

function removalsSelectionSql(input: RemovalsSelection): Prisma.Sql {
  const { dateType, from, toExclusive } = input;
  if (dateType === "entry") return enteredRangeSql(from, toExclusive, true);
  if (dateType === "exit") return releaseRangeSql(from, toExclusive);
  if (dateType === "payment") return chargeRangeSql(from, toExclusive);
  return movementAutoSql(from, toExclusive);
}

function removalsConditions(input: ProcessReportBase & RemovalsSelection): Prisma.Sql[] {
  return [...conditionsFor(input), removalsSelectionSql(input)];
}

function orderAuthorityTotals(rows: RemovalsAuthorityTotal[]): RemovalsAuthorityTotal[] {
  return rows.sort((a, b) => b.total - a.total || a.label.localeCompare(b.label, "pt-BR") || (a.id ?? "").localeCompare(b.id ?? ""));
}

function removalAuthorityLabel(id: string | null, name: string | null): string {
  return name ?? id ?? "Sem delegacia informada";
}

function sortColumn(sortBy: ProcessReportSortField): string {
  if (sortBy === "released_at") return "released_at";
  if (sortBy === "vehicle_plate") return "ip.vehicle_plate";
  if (sortBy === "status") return "ip.status";
  return "ip.entered_at";
}

function movementOrderSql(input: ProcessMovementQuery): Prisma.Sql {
  const order = movementOrderSpec(input.sortBy, input.sortDir);
  const primary = Object.keys(order[0] ?? {})[0] as ProcessReportSortField | undefined;
  const direction = primary !== undefined && order[0]?.[primary] === "asc" ? "ASC" : "DESC";
  const tie = order[1] ? ", ip.id DESC" : "";
  return Prisma.sql`${Prisma.raw(sortColumn(primary ?? "entered_at"))} ${Prisma.raw(direction)} NULLS LAST${Prisma.raw(tie)}`;
}

type ProcessDbRow = {
  readonly id: string;
  readonly vehicle_plate: string | null;
  readonly vehicle_unidentified: boolean;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly removal_document_number: string | null;
  readonly driver_name: string | null;
  readonly owner_name: string | null;
  readonly status: string;
  readonly entered_at: Date | null;
  readonly origin_authority: string;
  readonly identity_id: string | null;
  readonly vehicle_type_id: string | null;
  readonly vehicle_type_name: string | null;
  readonly yard_name: string | null;
  readonly branch_name: string | null;
  readonly uop_name: string | null;
  readonly profile_name: string | null;
  readonly released_at: Date | null;
  readonly entry_count: number;
};

type RemovalDbRow = {
  readonly id: string;
  readonly vehicle_plate: string | null;
  readonly vehicle_unidentified: boolean;
  readonly vehicle_brand: string | null;
  readonly vehicle_model: string | null;
  readonly removal_document_number: string | null;
  readonly driver_name: string | null;
  readonly owner_name: string | null;
  readonly entered_at: Date | null;
  readonly yard_name: string | null;
  readonly uop_name: string | null;
  readonly released_at: Date | null;
};

function mapProcessDbRow(row: ProcessDbRow): ProcessMovementRow {
  return {
    id: row.id,
    plate: row.vehicle_unidentified ? "sem identificação" : row.vehicle_plate,
    brand: row.vehicle_brand,
    model: row.vehicle_model,
    drv: row.removal_document_number,
    ownerName: row.owner_name,
    status: row.status,
    statusLabel: STATUS_LABELS[row.status] ?? row.status,
    yardName: row.yard_name,
    enteredAt: row.entered_at,
    releasedAt: row.released_at,
    vehicleTypeId: row.vehicle_type_id,
    vehicleTypeName: row.vehicle_type_name,
    branchName: row.branch_name,
    uopName: row.uop_name,
    profileName: row.profile_name,
    originAuthority: row.origin_authority,
    entryCount: row.entry_count,
  };
}

function mapRemovalDbRow(row: RemovalDbRow): RemovalRow {
  return {
    id: row.id,
    plate: row.vehicle_unidentified ? "sem identificação" : row.vehicle_plate,
    brand: row.vehicle_brand,
    model: row.vehicle_model,
    drv: row.removal_document_number,
    ownerName: row.owner_name,
    driverName: row.driver_name,
    uopName: row.uop_name,
    yardName: row.yard_name,
    enteredAt: row.entered_at,
    releasedAt: row.released_at,
  };
}

export class PrismaProcessReportRepository implements ProcessReportRepository {
  constructor(private readonly client: PrismaClient) {}

  listMovements(input: ProcessMovementQuery): Promise<ProcessMovementRepositoryResult> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<ProcessDbRow[]>`
        SELECT ip.id, ip.vehicle_plate, ip.vehicle_unidentified, ip.vehicle_brand, ip.vehicle_model,
               ip.removal_document_number, ip.driver_name, ip.owner_name, ip.status, ip.entered_at,
               ip.origin_authority, ip.identity_id, ip.vehicle_type_id,
               vt.name AS vehicle_type_name, y.name AS yard_name,
               sb.name AS branch_name, COALESCE(au.name, ub.name) AS uop_name, jp.name AS profile_name,
               ${latestReleaseSql()} AS released_at,
               (SELECT COUNT(*)::int FROM impound_processes ip2
                 LEFT JOIN yards y2 ON y2.tenant_id = ip2.tenant_id AND y2.id = ip2.yard_id
                 WHERE ip2.tenant_id = ip.tenant_id AND ip2.identity_id = ip.identity_id AND ip.identity_id IS NOT NULL
                   AND ${scopeSql(input, "ip2", "y2") ?? Prisma.sql`TRUE`}) AS entry_count
        FROM impound_processes ip
        LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
        LEFT JOIN branches sb ON sb.tenant_id = ip.tenant_id AND sb.id = ip.branch_id
        LEFT JOIN branches ub ON ub.tenant_id = ip.tenant_id AND ub.id = ip.uop_id
        LEFT JOIN authority_units au ON au.tenant_id = ip.tenant_id AND au.id = ip.authority_unit_id
        ${processAuthorityJoinSql()}
        LEFT JOIN vehicle_types vt ON vt.tenant_id = ip.tenant_id AND vt.id = ip.vehicle_type_id
        WHERE ${Prisma.join(movementConditions(input), " AND ")}
        ORDER BY ${movementOrderSql(input)}
        LIMIT ${input.limit} OFFSET ${input.offset}
      `;
      const totalRows = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count ${processFromSql()} WHERE ${Prisma.join(movementConditions(input), " AND ")}
      `;
      return { items: rows.map((row) => mapProcessDbRow(row)), total: totalRows[0]?.count ?? 0 };
    });
  }

  listProcessSheetFacts(tenantId: string, processIds: readonly string[]): Promise<ReadonlyMap<string, ProcessSheetFacts>> {
    if (processIds.length === 0) return Promise.resolve(new Map());
    return withTenantRls(this.client, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; seal_number: string | null; vehicle_chassis: string | null; entry_photos: number; exit_photos: number; fiscal_numbers: string[] }>>`
        SELECT ip.id, ip.seal_number, ip.vehicle_chassis,
               COALESCE(photos.entry_photos, 0)::int AS entry_photos, COALESCE(photos.exit_photos, 0)::int AS exit_photos,
               ARRAY(
                 SELECT doc.number FROM (
                   SELECT fd.number AS number FROM fiscal_documents fd
                    WHERE fd.tenant_id = ${tenantId}::uuid AND fd.process_id = ip.id
                      AND fd.status = 'CONFIRMED' AND fd.archived_at IS NULL AND fd.number IS NOT NULL
                   UNION
                   SELECT md.document_number FROM fiscal_manual_documents md
                    WHERE md.tenant_id = ${tenantId}::uuid AND md.process_id = ip.id
                      AND md.status = 'REGISTERED' AND md.voided_at IS NULL
                 ) doc ORDER BY doc.number
               ) AS fiscal_numbers
          FROM impound_processes ip
          LEFT JOIN LATERAL (
            SELECT COUNT(*) FILTER (WHERE COALESCE(a.metadata->>'stage', 'ENTRY') = 'ENTRY') AS entry_photos,
                   COUNT(*) FILTER (WHERE a.metadata->>'stage' = 'EXIT') AS exit_photos
              FROM impound_intake_inspections ii
              JOIN attachments a ON a.tenant_id = ${tenantId}::uuid AND a.entity_type = 'impound_intake_inspection'
                                AND a.entity_id = ii.id AND a.status = 'stored' AND a.deleted_at IS NULL
             WHERE ii.tenant_id = ${tenantId}::uuid AND ii.process_id = ip.id
          ) photos ON TRUE
         WHERE ip.tenant_id = ${tenantId}::uuid AND ip.id = ANY(${[...processIds]}::uuid[])
      `;
      return new Map(rows.map((row) => [row.id, {
        sealNumber: row.seal_number, chassis: row.vehicle_chassis, entryPhotos: row.entry_photos, exitPhotos: row.exit_photos, fiscalNumbers: row.fiscal_numbers,
      }]));
    });
  }

  countGroups(base: ProcessReportBase, period: ProcessPeriod): Promise<GroupCounts> {
    return withTenantRls(this.client, base.tenantId, async (tx) => {
      const countFor = async (groupSql: Prisma.Sql): Promise<number> => {
        const rows = await tx.$queryRaw<Array<{ count: number }>>`
          SELECT COUNT(*)::int AS count ${processFromSql()} WHERE ${Prisma.join([...conditionsFor(base), groupSql], " AND ")}
        `;
        return rows[0]?.count ?? 0;
      };
      const [entered, exited, still_in_yard, auction_exit] = await Promise.all([
        countFor(enteredRangeSql(period.from, period.toExclusive, false)),
        countFor(releaseRangeSql(period.from, period.toExclusive)),
        countFor(stillInYardSql(period.toExclusive)),
        countFor(auctionExitSql(period.from, period.toExclusive)),
      ]);
      return { entered, exited, still_in_yard, auction_exit };
    });
  }

  aggregateByType(input: Omit<ProcessMovementQuery, "limit" | "offset" | "sortBy" | "sortDir">): Promise<VehicleTypeAggregation[]> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ vehicle_type_id: string | null; name: string; quantity: number }>>`
        SELECT ip.vehicle_type_id, COALESCE(vt.name, 'Sem tipo informado') AS name, COUNT(*)::int AS quantity
        FROM impound_processes ip
        LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
        LEFT JOIN vehicle_types vt ON vt.tenant_id = ip.tenant_id AND vt.id = ip.vehicle_type_id
        WHERE ${Prisma.join(movementConditions(input), " AND ")}
        GROUP BY ip.vehicle_type_id, vt.name
        ORDER BY quantity DESC, name ASC
      `;
      return rows.map((row) => ({ vehicleTypeId: row.vehicle_type_id, name: row.name, quantity: row.quantity, percent: null }));
    });
  }

  listRemovals(input: RemovalsQuery): Promise<RemovalsRepositoryResult> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const where = Prisma.join(removalsConditions(input), " AND ");
      const rows = await tx.$queryRaw<RemovalDbRow[]>`
        SELECT ip.id, ip.vehicle_plate, ip.vehicle_unidentified, ip.vehicle_brand, ip.vehicle_model,
               ip.removal_document_number, ip.driver_name, ip.owner_name, ip.entered_at,
               y.name AS yard_name, COALESCE(au.name, ub.name) AS uop_name,
               ${latestReleaseSql()} AS released_at
        FROM impound_processes ip
        LEFT JOIN yards y ON y.tenant_id = ip.tenant_id AND y.id = ip.yard_id
        LEFT JOIN branches ub ON ub.tenant_id = ip.tenant_id AND ub.id = ip.uop_id
        LEFT JOIN authority_units au ON au.tenant_id = ip.tenant_id AND au.id = ip.authority_unit_id
        WHERE ${where}
        ORDER BY ip.entered_at DESC, ip.id DESC
        LIMIT ${input.limit} OFFSET ${input.offset}
      `;
      const items = rows.map(mapRemovalDbRow);
      if (input.includeAuthorityTotals) {
        const groups = await tx.$queryRaw<Array<{ id: string | null; name: string | null; total: number }>>`
          SELECT ip.profile_id AS id, jp.name, COUNT(*)::int AS total
          ${processFromSql()}
          ${processAuthorityJoinSql()}
          WHERE ${where}
          GROUP BY ip.profile_id, jp.name
        `;
        const byAuthority = orderAuthorityTotals(groups.map(({ id, name, total }) => ({ id, label: removalAuthorityLabel(id, name), total })));
        return { items, total: byAuthority.reduce((sum, row) => sum + row.total, 0), byAuthority };
      }
      const totalRows = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count ${processFromSql()} WHERE ${where}
      `;
      return { items, total: totalRows[0]?.count ?? 0 };
    }, input.includeAuthorityTotals ? { isolationLevel: "RepeatableRead" } : undefined);
  }

  countRemovals(input: Omit<RemovalsQuery, "limit" | "offset">): Promise<number> {
    return withTenantRls(this.client, input.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count ${processFromSql()} WHERE ${Prisma.join(removalsConditions(input), " AND ")}
      `;
      return rows[0]?.count ?? 0;
    });
  }

  isAuthorityUnit(tenantId: string, id: string): Promise<boolean> {
    return withTenantRls(this.client, tenantId, async (tx) => (await tx.authorityUnit.count({ where: { tenant_id: tenantId, id } })) > 0);
  }

  recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void> {
    return withTenantRls(this.client, tenantId, async (tx) => {
      await tx.auditLog.create({ data: { tenant_id: tenantId, actor_user_id: actorUserId, action: "reports.export.completed", entity: "process_report", metadata } });
    });
  }
}
// ---------- InMemory (espelha o Prisma 1:1; a corrida/RLS real = teste DB-gated) ----------

export class InMemoryProcessReportRepository implements ProcessReportRepository {
  private processes: { tenantId: string; seed: ProcessMovementSeed }[] = [];
  readonly audits: { tenantId: string; actorUserId: string; metadata: Prisma.InputJsonObject }[] = [];
  lastMovementsQuery: ProcessMovementQuery | undefined;
  lastRemovalsQuery: RemovalsQuery | undefined;

  setProcesses(tenantId: string, seeds: readonly ProcessMovementSeed[]): void {
    this.processes = [...this.processes.filter((stored) => stored.tenantId !== tenantId), ...seeds.map((seed) => ({ tenantId, seed }))];
  }

  reset(): void {
    this.processes = [];
    this.audits.length = 0;
    this.lastMovementsQuery = undefined;
    this.lastRemovalsQuery = undefined;
  }

  private seedsFor(input: { readonly tenantId: string }): ProcessMovementSeed[] {
    return this.processes.filter((stored) => stored.tenantId === tenantWhere(input).tenant_id).map((stored) => stored.seed);
  }

  async isAuthorityUnit(tenantId: string, id: string): Promise<boolean> {
    return (await getMemoryAuthorityUnitRepository().findById(tenantId, id)) !== undefined;
  }

  listRemovalScopeOptions(tenantId: string, allowedYardIds: readonly string[] | undefined): RemovalScopeOptions {
    const input = { tenantId, allowedYardIds };
    const rows: RemovalOption[] = [];
    for (const seed of this.seedsFor(input)) {
      if (!seedInActorScope(seed, input)) continue;
      if (seed.uopId && seed.uopName) rows.push({ id: seed.uopId, label: seed.uopName, kind: "UOP" });
      if (seed.vehicleTypeId && seed.vehicleTypeName) rows.push({ id: seed.vehicleTypeId, label: seed.vehicleTypeName, kind: "TIPO_VEICULO" });
      if (seed.originAuthority.trim()) rows.push({ id: seed.originAuthority, label: seed.originAuthority, kind: "ORIGEM" });
    }
    return removalOptions(rows);
  }

  async listMovements(input: ProcessMovementQuery): Promise<ProcessMovementRepositoryResult> {
    this.lastMovementsQuery = input;
    const seeds = this.seedsFor(input);
    const selected = seedRowsForSelection(seeds, input);
    return { items: selected.slice(input.offset, input.offset + input.limit).map((seed) => mapSeedToMovementRow(seed, selected)), total: selected.length };
  }

  async listProcessSheetFacts(tenantId: string, processIds: readonly string[]): Promise<ReadonlyMap<string, ProcessSheetFacts>> {
    const wanted = new Set(processIds);
    return new Map(this.seedsFor({ tenantId }).filter((seed) => wanted.has(seed.id)).map((seed) => [seed.id, {
      sealNumber: seed.sealNumber ?? null, chassis: seed.chassis ?? null, entryPhotos: seed.entryPhotos ?? 0, exitPhotos: seed.exitPhotos ?? 0, fiscalNumbers: seed.fiscalNumbers ?? [],
    }]));
  }

  async countGroups(base: ProcessReportBase, period: ProcessPeriod): Promise<GroupCounts> {
    const seeds = this.seedsFor(base);
    const count = (predicate: (seed: ProcessMovementSeed) => boolean) => seeds.filter((seed) => seedInCommonScope(seed, base) && seedInActorScope(seed, base) && predicate(seed)).length;
    return {
      entered: count((seed) => inRange(seed.enteredAt, period.from, period.toExclusive)),
      exited: count((seed) => inRange(latestReleaseOf(seed), period.from, period.toExclusive)),
      still_in_yard: count((seed) => seedInStillInYard(seed, period.toExclusive)),
      auction_exit: count((seed) => (seed.status === "AUCTIONED" || seed.status === "AUCTION_CLOSED") && inRange(latestReleaseOf(seed), period.from, period.toExclusive)),
    };
  }

  async aggregateByType(input: Omit<ProcessMovementQuery, "limit" | "offset" | "sortBy" | "sortDir">): Promise<VehicleTypeAggregation[]> {
    const seeds = this.seedsFor(input);
    const selected = seedRowsForSelection(seeds, { ...input, sortBy: "entered_at", sortDir: "desc", limit: 1_000_000, offset: 0 });
    const buckets = new Map<string, { vehicleTypeId: string | null; name: string; quantity: number }>();
    for (const seed of selected) {
      const key = seed.vehicleTypeId ?? "sem-tipo";
      const current = buckets.get(key) ?? { vehicleTypeId: seed.vehicleTypeId, name: seed.vehicleTypeId ? (seed.vehicleTypeName ?? "") : "Sem tipo informado", quantity: 0 };
      current.quantity += 1;
      buckets.set(key, current);
    }
    return [...buckets.values()].sort((left, right) => right.quantity - left.quantity || left.name.localeCompare(right.name)).map((row) => ({ ...row, percent: null }));
  }

  async listRemovals(input: RemovalsQuery): Promise<RemovalsRepositoryResult> {
    this.lastRemovalsQuery = input;
    const filtered = this.filteredRemovals(input);
    const sorted = [...filtered].sort((left, right) => (right.enteredAt?.getTime() ?? 0) - (left.enteredAt?.getTime() ?? 0) || left.id.localeCompare(right.id));
    const items = sorted.slice(input.offset, input.offset + input.limit)
      .map((seed): RemovalRow => ({ id: seed.id, plate: plateOf(seed), brand: seed.brand, model: seed.model, drv: seed.drv, ownerName: seed.ownerName, driverName: seed.driverName, uopName: seed.uopName, yardName: seed.yardName, enteredAt: seed.enteredAt, releasedAt: latestReleaseOf(seed) }));
    if (!input.includeAuthorityTotals) return { items, total: filtered.length };
    const groups = new Map<string | null, RemovalsAuthorityTotal>();
    for (const { profileId: id, profileName } of filtered) {
      const label = removalAuthorityLabel(id, profileName);
      groups.set(id, { id, label, total: (groups.get(id)?.total ?? 0) + 1 });
    }
    return { items, total: filtered.length, byAuthority: orderAuthorityTotals([...groups.values()]) };
  }

  async countRemovals(input: Omit<RemovalsQuery, "limit" | "offset">): Promise<number> {
    return this.filteredRemovals(input).length;
  }

  private filteredRemovals(input: Omit<RemovalsQuery, "limit" | "offset">): ProcessMovementSeed[] {
    return this.seedsFor(input).filter((seed) =>
      seedInCommonScope(seed, input) && seedInActorScope(seed, input) && seedInRemovalsSelection(seed, input));
  }

  async recordExport(tenantId: string, actorUserId: string, metadata: Prisma.InputJsonObject): Promise<void> {
    this.audits.push({ tenantId, actorUserId, metadata });
  }
}

export const memoryProcessReportRepository = new InMemoryProcessReportRepository();

function seedInRemovalsSelection(seed: ProcessMovementSeed, input: RemovalsSelection): boolean {
  const { dateType, from, toExclusive } = input;
  if (dateType === "entry") return inRange(seed.enteredAt, from, toExclusive);
  if (dateType === "exit") return inRange(latestReleaseOf(seed), from, toExclusive);
  if (dateType === "payment") return settledAtListOf(seed).some((settledAt) => inRange(settledAt, from, toExclusive));
  return seedInAutoRange(seed, from, toExclusive);
}
