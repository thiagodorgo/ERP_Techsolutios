// B-LEG-M08-08 F2 — executor determinístico das pessoas do M08.
// O executor não conhece Prisma: o alvo concreto prende todas as operações de uma tabela ao mesmo tx/RLS.

import { issueSeverity } from "../contracts/legacy-issue-policy.js";
import { LEGACY_CARD_POLICY, sanitizeLegacyCardTable } from "../card-sanitizer.js";
import type { LegacyColumnInventoryRow } from "../legacy-column-plan.js";
import type { LegacyHistoricalRecordInput, LegacyImportCounters, LegacyM08Checkpoint } from "../legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef, reconcileLegacyImportCounters } from "../legacy-import-issues.service.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import { isLegacyRowDeleted } from "../contracts/legacy-deletion-marks.js";
import {
  LEGACY_M08_ARCHIVED_TABLES, LEGACY_M08_KEY_COLUMNS, LEGACY_M08_TABLES,
  compileLegacyM08ArchivePlan, compileLegacyM08ColumnPlan, indexLegacyM08Vehicles, planLegacyAuthorityContacts, planLegacyBuyers,
  planLegacyDocumentParties, planLegacyDriverNames, planLegacyEntryParties,
  planLegacyPresentationOwners, planLegacyRegistryPeople, planLegacySplitPersonTypes,
  planLegacyTransporters, planLegacyYardParties, summarizePartyDeduplication,
  type LegacyDeduplicationMetrics, type LegacyM08Row, type LegacyM08Table, type LegacyM08VehicleIndex,
  type LegacyPeoplePlan, type PlannedContact, type PlannedLink, type PlannedParty,
} from "./m08.js";

import type { M01ProjectionStep } from "./m01-projection.js";
import { planProcessPartyLinks } from "./m08-process-links.js";

export type M08ProjectionTargetTx = {
  resolveMap(sourceTable: string, sourceKey: string, targetModel: string): Promise<string | null>;
  putMap(input: { readonly sourceTable: string; readonly sourceKey: string; readonly targetModel: string; readonly targetId: string; readonly relationType: "1:1" | "1:N" }): Promise<void>;
  archive(record: LegacyHistoricalRecordInput): Promise<void>;
  hold(issue: LegacyImportIssueDraft): Promise<void>;
  recordCounterHold(issue: LegacyImportIssueDraft): Promise<void>;
  resolveProcessId(veiculoSourceKey: string): Promise<string | null>;
  ensureParty(input: PlannedParty): Promise<{ readonly id: string; readonly created: boolean }>;
  ensurePartyDocument(input: { readonly partyId: string; readonly type: string; readonly value: string; readonly source: "legacy_import" }): Promise<{ readonly id: string; readonly created: boolean }>;
  ensurePartyContact(input: PlannedContact & { readonly partyId: string }): Promise<{ readonly id: string; readonly created: boolean }>;
  ensurePartyKind(input: { readonly partyId: string; readonly kind: string; readonly since: Date }): Promise<{ readonly id: string; readonly created: boolean }>;
  ensureProcessPartyRole(input: {
    readonly processId: string;
    readonly partyId: string;
    readonly role: PlannedLink["role"];
    readonly snapshot: PlannedLink["snapshot"];
    readonly effectiveAt: Date;
    readonly sourceTable: string;
    readonly sourceKey: string;
  }): Promise<{ readonly id: string; readonly created: boolean }>;
  checkpoint(input: { readonly table: LegacyM08Table; readonly rowsRead: number; readonly rowsWritten: number; readonly rowsHeld: number; readonly rowsSkippedStructureOnly: number }): Promise<void>;
};

export type M08ProjectionTarget = {
  readonly checkpointManagedByRunner?: boolean;
  resolveBranchId(branchId: string): Promise<string | null>;
  resolveYardId(sourceKey: string): Promise<string | null>;
  resolveAuthorityUnitId(sourceKey: string): Promise<string | null>;
  runTable<T>(table: LegacyM08Table, context: { readonly branchId?: string | null; readonly yardId?: string | null; readonly authorityId?: string | null }, work: (target: M08ProjectionTargetTx) => Promise<T>): Promise<T>;
};

export type ApplyLegacyM08PeopleInput = {
  /** Primeira passada do M14: projeta o cadastro sem consultar ou vincular processos. */
  readonly mode?: "primary-pass" | "with-process-links";
  readonly sourceSystem: string;
  readonly importBatchId: string;
  readonly actorUserId?: string | null;
  readonly inventory: readonly LegacyColumnInventoryRow[];
  readonly sourceOrganizationMap?: Readonly<Record<string, string>>;
  readonly rows: Partial<Record<LegacyM08Table, readonly LegacyM08Row[]>>;
  readonly target: M08ProjectionTarget;
  readonly counterDirtyExplained?: readonly LegacyM08CounterDirtyExplanation[];
};

export type LegacyM08CounterDirtyExplanation = { readonly sourceKey: string; readonly reason: string };
export const LEGACY_M08_COUNTER_DIRTY_EXPLAINED: readonly LegacyM08CounterDirtyExplanation[] = [];

export type ApplyLegacyM08PeopleResult = {
  readonly rowsRead: number; readonly archived: number; readonly held: number; readonly structureOnly: number;
  readonly counters: Omit<LegacyM08Checkpoint, "links">;
  readonly partiesCreated: number; readonly partiesReused: number; readonly documents: number; readonly contacts: number;
  readonly kinds: number; readonly roles: number; readonly bankAccountHolds: number; readonly autoMerges: number;
  readonly suggestions: number; readonly byOrganization: Readonly<Record<string, LegacyDeduplicationMetrics>>;
  readonly awaitingOwnerDecision: number;
  /** Linhas fora do vivo por exclusão no antigo (a própria, ou a do veículo dono), por tabela; o original foi ao arquivo. */
  readonly deletedInSource: Readonly<Record<string, number>>;
  readonly reconciliation: { readonly rowsRead: number; readonly accounted: number; readonly closed: boolean };
};

type MutableResult = {
  rowsRead: number; archived: number; held: number; structureOnly: number;
  partiesCreated: number; partiesReused: number; documents: number; contacts: number;
  kinds: number; roles: number; bankAccountHolds: number; autoMerges: number; suggestions: number;
  awaitingOwnerDecision: number;
};
type MutableOrganizationMetrics = {
  entries: number; partiesCreated: number; partiesReused: number; autoMerges: number; suggestions: number;
  held: number; byReason: Record<string, number>; partyIds: Set<string>; plannedParties: PlannedParty[];
};
export type LegacyM08RowDestination = "estrutura" | "historico" | "trabalho" | "espera";
const DESTINATION_PRECEDENCE: readonly LegacyM08RowDestination[] = ["estrutura", "historico", "trabalho", "espera"];
type RowLedger = Map<string, Set<LegacyM08RowDestination>>;
type WriteM08Slice = (work: (target: M08ProjectionTargetTx) => Promise<void>) => Promise<void>;
export const LEGACY_M08_SLICE_SIZE = 50;
export const LEGACY_M08_NO_ORGANIZATION = "(sem empresa)";
export const LEGACY_M08_CONTA_CORRENTE_DESTINO_DECIDIDO = false;
const ARCHIVED = new Set<LegacyM08Table>(LEGACY_M08_ARCHIVED_TABLES);
const STRUCTURE_ONLY = new Set<LegacyM08Table>(
  LEGACY_M08_ARCHIVED_TABLES.filter((table) =>
    compileLegacyM08ArchivePlan(table).every((column) => column.destination === "structure_only"),
  ),
);

function* sliceRows<T>(rows: readonly T[], size: number): Iterable<readonly T[]> {
  for (let start = 0; start < rows.length; start += size) yield rows.slice(start, start + size);
}

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

function organizationCode(table: LegacyM08Table, row: LegacyM08Row): string {
  const prefixes: Partial<Record<LegacyM08Table, string>> = {
    atendimento: "at", atendimento_seguradora: "at", autoridades: "au", conta_corrente: "cc",
    itens_planilha_setor_split: "ips", motoristas: "mt", patio_split: "ps", patios: "pa", pessoas: "pe", veiculos: "ve",
    veiculos_adicional: "vea", veiculos_apresentar: "ve", veiculos_autorizados: "va", veiculos_documentos: "vd",
  };
  const prefix = prefixes[table];
  return prefix ? text(row[`${prefix}_empresa`]) : "";
}

export function partitionRowsByOrganization(
  table: LegacyM08Table,
  rows: readonly LegacyM08Row[],
): readonly (readonly [string, readonly LegacyM08Row[]])[] {
  const partitions = new Map<string, LegacyM08Row[]>();
  for (const row of rows) {
    const code = organizationCode(table, row);
    const partition = partitions.get(code);
    if (partition) partition.push(row);
    else partitions.set(code, [row]);
  }
  return [...partitions.entries()].sort(([left], [right]) => left.localeCompare(right));
}

export function primaryLegacyM08Destination(
  found?: ReadonlySet<LegacyM08RowDestination>,
): LegacyM08RowDestination | "sem_destino" {
  for (const destination of DESTINATION_PRECEDENCE) if (found?.has(destination)) return destination;
  return "sem_destino";
}

function mark(ledger: RowLedger, key: string, destination: LegacyM08RowDestination): void {
  const found = ledger.get(key);
  if (found) found.add(destination);
  else ledger.set(key, new Set([destination]));
}

export function tableCountersFromLedger(
  table: LegacyM08Table,
  rows: readonly LegacyM08Row[],
  ledger: RowLedger,
  keysSeenInTable: Set<string>,
): LegacyImportCounters {
  let rowsWritten = 0n;
  let rowsHeld = 0n;
  let rowsSkippedStructureOnly = 0n;
  for (const row of rows) {
    const key = sourceKey(table, row);
    const destination = key.trim().length === 0 || keysSeenInTable.has(key)
      ? primaryLegacyM08Destination(undefined)
      : primaryLegacyM08Destination(ledger.get(key));
    keysSeenInTable.add(key);
    if (destination === "historico" || destination === "trabalho") rowsWritten += 1n;
    else if (destination === "espera") rowsHeld += 1n;
    else if (destination === "estrutura") rowsSkippedStructureOnly += 1n;
  }
  return { rowsRead: BigInt(rows.length), rowsWritten, rowsHeld, rowsSkippedStructureOnly };
}

function planFor(table: LegacyM08Table, rows: readonly LegacyM08Row[], vehicles?: LegacyM08VehicleIndex): LegacyPeoplePlan {
  switch (table) {
    case "veiculos": return planLegacyEntryParties(rows);
    case "veiculos_adicional": return planLegacyBuyers(rows, vehicles);
    case "veiculos_apresentar": return planLegacyPresentationOwners(rows);
    case "veiculos_autorizados": return planLegacyTransporters(rows);
    case "veiculos_documentos": return planLegacyDocumentParties(rows);
    case "pessoas": return planLegacyRegistryPeople(rows);
    case "patios": return planLegacyYardParties(rows);
    case "autoridades": return planLegacyAuthorityContacts(rows);
    case "motoristas": case "atendimento": return planLegacyDriverNames(rows);
    case "conta_corrente": case "itens_planilha_setor_split": case "patio_split": case "plataforma_pessoa": return planLegacySplitPersonTypes(rows);
    default: return { parties: [], holds: [], bankAccountHolds: [], splitTexts: [], reports: [] };
  }
}

/** Chaves primárias do de-para que o projetor usa para o acervo de uma mesma partição. */
export function planLegacyM08PartyMapKeys(
  table: LegacyM08Table,
  rows: readonly LegacyM08Row[],
  deletedVehicleKeys: ReadonlySet<string>,
): readonly Pick<PlannedParty, "sourceKey" | "mapKey">[] {
  const projected = rows.filter((row) =>
    !isLegacyRowDeleted(table, row) && !belongsToDeletedVehicle(table, row, deletedVehicleKeys) && !isClosedEntry(table, row));
  return planFor(table, projected).parties.map(({ sourceKey, mapKey }) => ({ sourceKey, mapKey }));
}

type M08ProcessLinkFiche =
  | { readonly vehicleKey: null }
  | (PlannedLink & { readonly sourceTable: string; readonly partyMapKey: string });

const PROCESS_LINK_FICHE_TABLES = new Set<LegacyM08Table>([
  "veiculos", "veiculos_adicional", "veiculos_documentos", "veiculos_apresentar", "veiculos_autorizados",
]);

/** Planeja sobre a mesma partição da primeira passada para recuperar a chave do grupo.
 * O runner pode fatiar o resultado antes de abrir a transação de gravação.
 */
export function planLegacyM08ProcessLinkFiches(
  table: LegacyM08Table,
  rows: readonly LegacyM08Row[],
  deletedVehicleKeys: ReadonlySet<string>,
  vehicles?: LegacyM08VehicleIndex,
): readonly M08ProcessLinkFiche[] {
  if (!PROCESS_LINK_FICHE_TABLES.has(table)) return [];
  const safeRows = sanitizeLegacyCardTable({
    name: table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], rows,
  }, LEGACY_CARD_POLICY).rows;
  const projectedRows = safeRows.filter((row) =>
    !isLegacyRowDeleted(table, row) && !belongsToDeletedVehicle(table, row, deletedVehicleKeys) && !isClosedEntry(table, row));
  const fiches: M08ProcessLinkFiche[] = [];
  for (const party of planFor(table, projectedRows, vehicles).parties) {
    const links = party.links ?? [];
    for (const link of links) {
      fiches.push({ ...link, sourceTable: party.sourceTable, partyMapKey: party.mapKey });
    }
    // Nessas tabelas cada candidato tem papel, mas o planejador só emite links com chave de veículo.
    for (let index = links.length; index < party.snapshots.length; index += 1) {
      fiches.push({ vehicleKey: null });
    }
  }
  return fiches;
}

export type ApplyLegacyM08ProcessLinksInput = {
  readonly fiches: readonly M08ProcessLinkFiche[];
  readonly steps: readonly M01ProjectionStep[];
  readonly openIssues: ReadonlyMap<string, string>;
  readonly processIds: ReadonlyMap<string, string>;
  readonly target: Pick<M08ProjectionTargetTx, "resolveMap" | "ensureProcessPartyRole">;
};

export type ApplyLegacyM08ProcessLinksResult = {
  readonly linked: number;
  readonly countedByReason: Readonly<Record<string, number>>;
};

/** Classifica a fatia com os dados do M01 do próprio lote, antes de gravar qualquer papel. */
export async function applyLegacyM08ProcessLinks(
  { fiches, steps, openIssues, processIds, target }: ApplyLegacyM08ProcessLinksInput,
): Promise<ApplyLegacyM08ProcessLinksResult> {
  const destinations = planProcessPartyLinks(fiches, steps, openIssues, processIds);
  const countedByReason = new Map<string, number>();
  let linked = 0;
  for (const [index, destination] of destinations.entries()) {
    if (destination.kind === "counted") {
      countedByReason.set(destination.reason, (countedByReason.get(destination.reason) ?? 0) + 1);
      continue;
    }
    const fiche = fiches[index]!;
    if (fiche.vehicleKey === null) throw new Error("legacy_m08_process_missing");
    const partyId = await target.resolveMap(fiche.sourceTable, fiche.partyMapKey, "Party");
    if (partyId === null) throw new Error("legacy_m08_party_map_missing");
    await target.ensureProcessPartyRole({
      processId: destination.processId,
      partyId,
      role: fiche.role,
      snapshot: fiche.snapshot,
      effectiveAt: new Date(fiche.snapshot.recordedAt),
      sourceTable: fiche.sourceTable,
      sourceKey: fiche.sourceKey,
    });
    linked += 1;
  }
  return { linked, countedByReason: Object.fromEntries(countedByReason) };
}

function sourceKey(table: LegacyM08Table, row: LegacyM08Row): string {
  return text(row[LEGACY_M08_KEY_COLUMNS[table]]);
}

function isClosedEntry(table: LegacyM08Table, row: LegacyM08Row): boolean {
  return table === "veiculos" && text(row.ve_data_saida).trim().length > 0;
}

/** Tabelas filhas que criam pessoa a partir do veículo: a coluna que aponta o dono. */
const VEHICLE_KEY_COLUMN: Partial<Record<LegacyM08Table, string>> = {
  veiculos_adicional: "vea_id_veic",
  veiculos_documentos: "vd_id_veiculo",
};

function belongsToDeletedVehicle(table: LegacyM08Table, row: LegacyM08Row, deletedVehicleKeys: ReadonlySet<string>): boolean {
  const column = VEHICLE_KEY_COLUMN[table];
  return column !== undefined && deletedVehicleKeys.has(text(row[column]));
}

function closedEntryDocumentMaps(table: LegacyM08Table, row: LegacyM08Row) {
  if (!isClosedEntry(table, row)) return [];
  const sourceKey = text(row.ve_prop_cpfcnpj);
  return sourceKey.trim().length === 0
    ? []
    : [{ sourceTable: "veiculos.ve_prop_cpfcnpj", sourceKey, relationType: "1:N" as const }];
}

function dirtyVehicleCounter(row: LegacyM08Row): string | null {
  for (const column of ["ve_qnt_foto_reparo", "ve_qnt_foto_docto"] as const) {
    const value = row[column];
    if (value === null || value === undefined || value === "") continue;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) continue;
    if (typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value))) continue;
    return column;
  }
  return null;
}

function countHold(organization: MutableOrganizationMetrics, code: LegacyImportIssueDraft["issueCode"]): void {
  organization.held += 1;
  organization.byReason[code] = (organization.byReason[code] ?? 0) + 1;
}

type PartitionContext = {
  readonly sourceSystem: string; readonly target: M08ProjectionTargetTx; readonly ledger: RowLedger;
  readonly organization: MutableOrganizationMetrics; readonly result: MutableResult;
};

function classifyHold(code: string, reason: string) {
  const severity = issueSeverity("m08", code, reason);
  if (severity === "reject") throw new Error("legacy_issue_rejected");
  return severity;
}

type M08RowHold = {
  readonly sourceTable: string; readonly sourceKey: string; readonly issueCode: LegacyImportIssueDraft["issueCode"];
  readonly severity: "blocking" | "review" | "info"; readonly reason: string; readonly counter?: boolean;
};

async function writeRowHold(ctx: PartitionContext, hold: M08RowHold): Promise<void> {
  const issue: LegacyImportIssueDraft = {
    sourceTable: hold.sourceTable,
    sourceKeyRef: legacyIssueKeyRef(ctx.sourceSystem, hold.sourceTable, hold.sourceKey),
    issueCode: hold.issueCode,
    severity: hold.severity,
    reason: hold.reason,
  };
  if (hold.counter) await ctx.target.recordCounterHold(issue);
  else await ctx.target.hold(issue);
  mark(ctx.ledger, hold.sourceKey, "espera");
  const { organization } = ctx;
  countHold(organization, issue.issueCode);
  ctx.result.held += 1;
}

async function projectParty(target: M08ProjectionTargetTx, party: PlannedParty, result: MutableResult, mode: NonNullable<ApplyLegacyM08PeopleInput["mode"]>): Promise<{ readonly id: string; readonly created: boolean; readonly reusedBy: "map" | "document" | null }> {
  const mappedPartyId = await target.resolveMap(party.sourceTable, party.mapKey, "Party");
  const persisted = mappedPartyId === null
    ? await target.ensureParty(party)
    : { id: mappedPartyId, created: false };
  if (persisted.created) result.partiesCreated += 1; else result.partiesReused += 1;
  await target.putMap({ sourceTable: party.sourceTable, sourceKey: party.mapKey, targetModel: "Party", targetId: persisted.id, relationType: "1:N" });
  if (party.document.documentKey !== null) {
    const document = await target.ensurePartyDocument({ partyId: persisted.id, type: party.document.documentType, value: party.document.documentKey, source: "legacy_import" });
    if (document.created) result.documents += 1;
    await target.putMap({ sourceTable: `${party.sourceTable}.${party.document.documentType}`, sourceKey: party.document.documentKey, targetModel: "Party", targetId: persisted.id, relationType: "1:N" });
  }
  for (const contact of party.contacts) {
    // O CHECK do contato exige rua e cidade. O retrato ainda leva os dados disponíveis.
    if (contact.kind === "ADDRESS" && (contact.street == null || contact.city == null)) continue;
    const persistedContact = await target.ensurePartyContact({ ...contact, partyId: persisted.id });
    if (persistedContact.created) result.contacts += 1;
  }
  const since = party.roles[0]?.snapshot.recordedAt ? new Date(party.roles[0].snapshot.recordedAt) : new Date(0);
  for (const kind of party.kinds) {
    const persistedKind = await target.ensurePartyKind({ partyId: persisted.id, kind, since });
    if (persistedKind.created) result.kinds += 1;
  }
  const links = mode === "primary-pass" ? [] : party.links ?? [];
  for (const link of links) {
    const processId = await target.resolveProcessId(link.vehicleKey);
    if (processId !== null) {
      const persistedRole = await target.ensureProcessPartyRole({
        processId, partyId: persisted.id, role: link.role, snapshot: link.snapshot,
        effectiveAt: new Date(link.snapshot.recordedAt), sourceTable: party.sourceTable, sourceKey: link.sourceKey,
      });
      if (persistedRole.created) result.roles += 1;
    }
  }
  return { id: persisted.id, created: persisted.created, reusedBy: mappedPartyId !== null ? "map" : persisted.created ? null : "document" };
}

export async function applyLegacyM08People(input: ApplyLegacyM08PeopleInput): Promise<ApplyLegacyM08PeopleResult> {
  compileLegacyM08ColumnPlan(input.inventory);
  const mode = input.mode ?? "with-process-links";
  const organizationMap = input.sourceOrganizationMap ?? {};
  const safeRows = new Map(LEGACY_M08_TABLES.map((name) => [
    name, sanitizeLegacyCardTable({
      name, keyColumns: [LEGACY_M08_KEY_COLUMNS[name]], rows: input.rows[name] ?? [],
    }, LEGACY_CARD_POLICY).rows,
  ] as const));
  const result: MutableResult = { rowsRead: 0, archived: 0, held: 0, structureOnly: 0, partiesCreated: 0, partiesReused: 0, documents: 0, contacts: 0, kinds: 0, roles: 0, bankAccountHolds: 0, autoMerges: 0, suggestions: 0, awaitingOwnerDecision: 0 };
  const byOrganization = new Map<string, MutableOrganizationMetrics>();
  const deletedInSource: Record<string, number> = {};
  const deletedVehicleKeys = new Set(
    (safeRows.get("veiculos") ?? []).filter((row) => isLegacyRowDeleted("veiculos", row)).map((row) => sourceKey("veiculos", row)),
  );
  // CA-46 — índice dos veículos da entrada já sanitizada, por empresa + ve_id, sem os excluídos:
  // a ficha adicional só resolve o veículo dentro da mesma empresa.
  const vehicleIndex = indexLegacyM08Vehicles(
    (safeRows.get("veiculos") ?? []).filter((row) => !isLegacyRowDeleted("veiculos", row)),
  );
  let reconciliationWritten = 0;
  let reconciliationHeld = 0;
  let reconciliationSkippedStructureOnly = 0;

  for (const table of LEGACY_M08_TABLES) {
    const rows = safeRows.get(table) ?? [];
    result.rowsRead += rows.length;
    if (rows.length === 0) {
      if (STRUCTURE_ONLY.has(table)) result.structureOnly += 1;
      continue;
    }
    if (STRUCTURE_ONLY.has(table)) result.structureOnly += 1;
    const keysSeenInTable = new Set<string>();
    for (const [branchCode, partitionRows] of partitionRowsByOrganization(table, rows)) {
      const organization = byOrganization.get(branchCode) ?? {
        entries: 0, partiesCreated: 0, partiesReused: 0, autoMerges: 0, suggestions: 0,
        held: 0, byReason: {}, partyIds: new Set<string>(), plannedParties: [],
      };
      byOrganization.set(branchCode, organization);
      organization.entries += partitionRows.length;
      const liveRows = partitionRows.filter((row) => !isLegacyRowDeleted(table, row));
      const projectedRows = liveRows.filter((row) => !belongsToDeletedVehicle(table, row, deletedVehicleKeys));
      if (projectedRows.length < partitionRows.length) {
        deletedInSource[table] = (deletedInSource[table] ?? 0) + partitionRows.length - projectedRows.length;
      }
      const plan = planFor(table, projectedRows.filter((row) => !isClosedEntry(table, row)), vehicleIndex);
      organization.plannedParties.push(...plan.parties);
      organization.suggestions = summarizePartyDeduplication(organization.plannedParties).suggestions;
      const isZeroOrganization = branchCode === "0";
      const mappedBranchId = branchCode && !isZeroOrganization ? organizationMap[branchCode] ?? null : null;
      const branchId = mappedBranchId ? await input.target.resolveBranchId(mappedBranchId) : null;
      const organizationIssueCode = "ORPHAN_PARENT" as const;
      const persistedOrganizationReason = "organizacao_sem_depara_aprovado";
      // O código zero e a ausência de de-para vão à conferência. Um de-para fornecido
      // cuja filial não resolve mantém a recusa antes de abrir a partição.
      const organizationReason = isZeroOrganization
        ? "organizacao_codigo_zero"
        : mappedBranchId ? persistedOrganizationReason : "organizacao_sem_depara_informado";
      const organizationHold = branchCode && branchId === null ? {
        issueCode: organizationIssueCode,
        severity: classifyHold(organizationIssueCode, organizationReason),
        reason: isZeroOrganization ? organizationReason : persistedOrganizationReason,
      } : null;
      // Valide todos os motivos da partição antes da escrita. A coluna só compõe o texto exibido.
      const classifiedHolds = new Map<string, M08RowHold[]>();
      for (const hold of [...plan.holds, ...plan.bankAccountHolds]) {
        const classified = {
          sourceTable: hold.sourceTable,
          sourceKey: hold.sourceKey,
          issueCode: hold.code as LegacyImportIssueDraft["issueCode"],
          severity: classifyHold(hold.code, hold.reason),
          reason: "column" in hold && hold.column ? `${hold.reason} (${hold.column})` : hold.reason,
        };
        const rowHolds = classifiedHolds.get(hold.sourceKey);
        if (rowHolds) rowHolds.push(classified);
        else classifiedHolds.set(hold.sourceKey, [classified]);
      }
      const unusedTableCode = "TABELA_SEM_USO_NO_CODIGO" as const;
      const unusedTableReason = "tabela_sem_uso_no_codigo";
      const unusedTableHold = table === "atendimento_seguradora"
        ? { issueCode: unusedTableCode, severity: classifyHold(unusedTableCode, unusedTableReason), reason: unusedTableReason }
        : null;
      const yardId = table === "patios" ? await input.target.resolveYardId(sourceKey(table, partitionRows[0]!)) : null;
      const authorityId = table === "autoridades" ? await input.target.resolveAuthorityUnitId(sourceKey(table, partitionRows[0]!)) : null;

      const context = { branchId, yardId, authorityId };
      const writePartition = async (write: WriteM08Slice): Promise<LegacyImportCounters> => {
        const ledger: RowLedger = new Map();
        const contextFor = (target: M08ProjectionTargetTx): PartitionContext =>
          ({ sourceSystem: input.sourceSystem, target, ledger, organization, result });
        async function writeSlices<T>(items: readonly T[], persist: (item: T, ctx: PartitionContext) => Promise<void>) {
          for (const slice of sliceRows(items, LEGACY_M08_SLICE_SIZE)) {
            await write(async (target) => {
              const ctx = contextFor(target);
              for (const item of slice) await persist(item, ctx);
            });
          }
        }
        if (STRUCTURE_ONLY.has(table)) {
          for (const row of partitionRows) mark(ledger, sourceKey(table, row), "estrutura");
        }
        const archivePlan = ARCHIVED.has(table) && !STRUCTURE_ONLY.has(table)
          ? compileLegacyM08ArchivePlan(table as (typeof LEGACY_M08_ARCHIVED_TABLES)[number])
          : null;
        if (archivePlan !== null || organizationHold !== null || classifiedHolds.size > 0 || unusedTableHold !== null) {
          // Acervo e pendências da ficha são confirmados na mesma fatia.
          await writeSlices(partitionRows, async (row, ctx) => {
            const key = sourceKey(table, row);
            if (archivePlan !== null) {
              const dirtyColumn = table === "veiculos" ? dirtyVehicleCounter(row) : null;
              if (dirtyColumn !== null) {
                const explanation = (input.counterDirtyExplained ?? LEGACY_M08_COUNTER_DIRTY_EXPLAINED).find((entry) => entry.sourceKey === key);
                if (explanation === undefined) throw new Error("legacy_counter_dirty_unexplained");
                await writeRowHold(ctx, { sourceTable: table, sourceKey: key, issueCode: "UNKNOWN_CODE", severity: "blocking", reason: explanation.reason, counter: true });
              }
              const transformed = transformLegacyRow({ sourceSystem: input.sourceSystem, table, keyColumns: [LEGACY_M08_KEY_COLUMNS[table]], columns: archivePlan }, row as LegacySourceRow);
              const archiveRecord = isClosedEntry(table, row)
                ? {
                    ...transformed.record,
                    branchId,
                    periodState: "closed" as const,
                    recordMaps: [...transformed.record.recordMaps, ...closedEntryDocumentMaps(table, row)],
                  }
                : { ...transformed.record, branchId };
              await ctx.target.archive(archiveRecord);
              result.archived += 1;
              mark(ledger, key, "historico");
              for (const issue of transformed.issues) {
                await writeRowHold(ctx, { sourceTable: table, sourceKey: key, issueCode: issue.issueCode, severity: issue.severity, reason: issue.reason });
              }
            }
            if (organizationHold !== null) {
              await writeRowHold(ctx, { ...organizationHold, sourceTable: table, sourceKey: key });
            }
            for (const hold of classifiedHolds.get(key) ?? []) {
              await writeRowHold(ctx, hold);
              if (hold.issueCode === "CONTA_BANCARIA_A_CONFIRMAR") result.bankAccountHolds += 1;
            }
            if (unusedTableHold !== null) {
              await writeRowHold(ctx, { ...unusedTableHold, sourceTable: table, sourceKey: key });
            }
          });
        }
        // `autoridades` e `motoristas` são arquivadas pelo M09: a linha excluída já tem destino, só não cria pessoa.
        for (const row of partitionRows) if (isLegacyRowDeleted(table, row)) mark(ledger, sourceKey(table, row), "historico");
        if (organizationHold === null) {
          await writeSlices(plan.parties, async (party, ctx) => {
            const persisted = await projectParty(ctx.target, party, result, mode);
            organization.partyIds.add(persisted.id);
            if (persisted.created) organization.partiesCreated += 1;
            else organization.partiesReused += 1;
            const mergedByDocument = (party.document.documentKey !== null ? party.snapshots.length - 1 : 0) + (persisted.reusedBy === "document" ? 1 : 0);
            organization.autoMerges += mergedByDocument;
            for (const key of party.sourceKeys) mark(ledger, key, "trabalho");
          });
        }
        // CA-46 — caso só contado no relatório por organização e motivo (comprador em branco que foi a
        // leilão e já saiu): não gera espera, não toca o total de fichas nem o arquivamento.
        for (const report of plan.reports) organization.byReason[report.reason] = (organization.byReason[report.reason] ?? 0) + 1;
        if (table === "conta_corrente" && !LEGACY_M08_CONTA_CORRENTE_DESTINO_DECIDIDO) {
          for (const row of partitionRows) {
            const key = sourceKey(table, row);
            if (primaryLegacyM08Destination(ledger.get(key)) !== "sem_destino") continue;
            mark(ledger, key, "espera");
            result.awaitingOwnerDecision += 1;
          }
        }
        const counters = tableCountersFromLedger(table, partitionRows, ledger, keysSeenInTable);
        reconcileLegacyImportCounters(counters);
        return counters;
      };

      const tableCounters = input.target.checkpointManagedByRunner
        ? await writePartition((work) => input.target.runTable(table, context, work))
        : await input.target.runTable(table, context, async (txTarget) => {
            const counters = await writePartition((work) => work(txTarget));
            await txTarget.checkpoint({
              table,
              rowsRead: Number(counters.rowsRead),
              rowsWritten: Number(counters.rowsWritten),
              rowsHeld: Number(counters.rowsHeld),
              rowsSkippedStructureOnly: Number(counters.rowsSkippedStructureOnly),
            });
            return counters;
          });
      reconciliationWritten += Number(tableCounters.rowsWritten);
      reconciliationHeld += Number(tableCounters.rowsHeld);
      reconciliationSkippedStructureOnly += Number(tableCounters.rowsSkippedStructureOnly);
    }
  }

  const metricsByOrganization: Record<string, LegacyDeduplicationMetrics> = {};
  for (const [code, organization] of byOrganization) {
    organization.suggestions = summarizePartyDeduplication(organization.plannedParties).suggestions;
    const metrics: LegacyDeduplicationMetrics = {
      entries: organization.entries,
      parties: organization.partyIds.size,
      partiesCreated: organization.partiesCreated,
      partiesReused: organization.partiesReused,
      autoMerges: organization.autoMerges,
      suggestions: organization.suggestions,
      held: organization.held,
      byReason: organization.byReason,
    };
    metricsByOrganization[code || LEGACY_M08_NO_ORGANIZATION] = metrics;
    result.autoMerges += metrics.autoMerges;
    result.suggestions += metrics.suggestions;
  }

  const reconciliationCounters = {
    rowsRead: BigInt(result.rowsRead),
    rowsWritten: BigInt(reconciliationWritten),
    rowsHeld: BigInt(reconciliationHeld),
    rowsSkippedStructureOnly: BigInt(reconciliationSkippedStructureOnly),
  };
  reconcileLegacyImportCounters(reconciliationCounters);
  const accounted = reconciliationCounters.rowsWritten + reconciliationCounters.rowsHeld + reconciliationCounters.rowsSkippedStructureOnly;
  return {
    ...result, byOrganization: metricsByOrganization, deletedInSource,
    counters: { total: result.rowsRead, written: reconciliationWritten, held: reconciliationHeld, skipped: reconciliationSkippedStructureOnly },
    reconciliation: { rowsRead: result.rowsRead, accounted: Number(accounted), closed: true },
  };
}
