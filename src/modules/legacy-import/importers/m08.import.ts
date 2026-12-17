// B-LEG-M08-08 F2 — executor determinístico das pessoas do M08.
// O executor não conhece Prisma: o alvo concreto prende todas as operações de uma tabela ao mesmo tx/RLS.

import type { LegacyColumnInventoryRow } from "../legacy-column-plan.js";
import type { LegacyHistoricalRecordInput } from "../legacy-import.types.js";
import type { LegacyImportIssueDraft } from "../legacy-import-issues.types.js";
import { legacyIssueKeyRef, reconcileLegacyImportCounters } from "../legacy-import-issues.service.js";
import { transformLegacyRow, type LegacySourceRow } from "../legacy-row.transformer.js";
import {
  LEGACY_M08_ARCHIVED_TABLES, LEGACY_M08_KEY_COLUMNS, LEGACY_M08_TABLES,
  compileLegacyM08ArchivePlan, compileLegacyM08ColumnPlan, planLegacyAuthorityContacts, planLegacyBuyers,
  planLegacyDocumentParties, planLegacyDriverNames, planLegacyEntryParties,
  planLegacyPresentationOwners, planLegacyRegistryPeople, planLegacySplitPersonTypes,
  planLegacyTransporters, planLegacyYardParties, summarizePartyDeduplication,
  type LegacyDeduplicationMetrics, type LegacyM08Row, type LegacyM08Table,
  type LegacyPeoplePlan, type PlannedContact, type PlannedParty,
} from "./m08.js";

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
  ensureProcessPartyRole(input: { readonly processId: string; readonly partyId: string; readonly role: PlannedParty["roles"][number]["role"]; readonly snapshot: PlannedParty["roles"][number]["snapshot"]; readonly effectiveAt: Date }): Promise<{ readonly id: string; readonly created: boolean }>;
  checkpoint(input: { readonly table: LegacyM08Table; readonly rowsRead: number; readonly rowsWritten: number; readonly rowsHeld: number; readonly rowsSkippedStructureOnly: number }): Promise<void>;
};

export type M08ProjectionTarget = {
  resolveBranchId(branchId: string): Promise<string | null>;
  resolveYardId(sourceKey: string): Promise<string | null>;
  resolveAuthorityUnitId(sourceKey: string): Promise<string | null>;
  runTable<T>(table: LegacyM08Table, context: { readonly branchId?: string | null; readonly yardId?: string | null; readonly authorityId?: string | null }, work: (target: M08ProjectionTargetTx) => Promise<T>): Promise<T>;
};

export type ApplyLegacyM08PeopleInput = {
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
  readonly partiesCreated: number; readonly partiesReused: number; readonly documents: number; readonly contacts: number;
  readonly kinds: number; readonly roles: number; readonly bankAccountHolds: number; readonly autoMerges: number;
  readonly suggestions: number; readonly byOrganization: Readonly<Record<string, LegacyDeduplicationMetrics>>;
  readonly reconciliation: { readonly rowsRead: number; readonly accounted: number; readonly closed: boolean };
};

type MutableResult = {
  rowsRead: number; archived: number; held: number; structureOnly: number;
  partiesCreated: number; partiesReused: number; documents: number; contacts: number;
  kinds: number; roles: number; bankAccountHolds: number; autoMerges: number; suggestions: number;
};
const ARCHIVED = new Set<LegacyM08Table>(LEGACY_M08_ARCHIVED_TABLES);
const STRUCTURE_ONLY = new Set<LegacyM08Table>(
  LEGACY_M08_ARCHIVED_TABLES.filter((table) =>
    compileLegacyM08ArchivePlan(table).every((column) => column.destination === "structure_only"),
  ),
);

function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  return String(value);
}

function organizationCode(table: LegacyM08Table, row: LegacyM08Row): string {
  const prefixes: Partial<Record<LegacyM08Table, string>> = {
    atendimento: "at", autoridades: "au", motoristas: "mt", patios: "pa", pessoas: "pe", veiculos: "ve",
    veiculos_adicional: "vea", veiculos_apresentar: "ve", veiculos_autorizados: "va", veiculos_documentos: "vd",
  };
  const prefix = prefixes[table];
  return prefix ? text(row[`${prefix}_empresa`]) : "";
}

function planFor(table: LegacyM08Table, rows: readonly LegacyM08Row[]): LegacyPeoplePlan {
  switch (table) {
    case "veiculos": return planLegacyEntryParties(rows);
    case "veiculos_adicional": return planLegacyBuyers(rows);
    case "veiculos_apresentar": return planLegacyPresentationOwners(rows);
    case "veiculos_autorizados": return planLegacyTransporters(rows);
    case "veiculos_documentos": return planLegacyDocumentParties(rows);
    case "pessoas": return planLegacyRegistryPeople(rows);
    case "patios": return planLegacyYardParties(rows);
    case "autoridades": return planLegacyAuthorityContacts(rows);
    case "motoristas": case "atendimento": return planLegacyDriverNames(rows);
    case "conta_corrente": case "itens_planilha_setor_split": case "patio_split": case "plataforma_pessoa": return planLegacySplitPersonTypes(rows);
    default: return { parties: [], holds: [], bankAccountHolds: [], splitTexts: [] };
  }
}

function sourceKey(table: LegacyM08Table, row: LegacyM08Row): string {
  return text(row[LEGACY_M08_KEY_COLUMNS[table]]);
}

function isClosedEntry(table: LegacyM08Table, row: LegacyM08Row): boolean {
  return table === "veiculos" && text(row.ve_data_saida).trim().length > 0;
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

async function writeHold(target: M08ProjectionTargetTx, sourceSystem: string, hold: { readonly sourceTable: string; readonly sourceKey: string; readonly code: string; readonly severity: "blocking" | "review" | "info"; readonly reason: string }): Promise<void> {
  await target.hold({ sourceTable: hold.sourceTable, sourceKeyRef: legacyIssueKeyRef(sourceSystem, hold.sourceTable, hold.sourceKey), issueCode: hold.code as LegacyImportIssueDraft["issueCode"], severity: hold.severity, reason: hold.reason });
}

async function projectParty(target: M08ProjectionTargetTx, party: PlannedParty, result: MutableResult): Promise<void> {
  const mapIdentity = { sourceTable: party.sourceTable, sourceKey: party.sourceKey, targetModel: "Party" } as const;
  const mappedPartyId = await target.resolveMap(mapIdentity.sourceTable, mapIdentity.sourceKey, mapIdentity.targetModel);
  const persisted = mappedPartyId === null
    ? await target.ensureParty(party)
    : { id: mappedPartyId, created: false };
  if (persisted.created) result.partiesCreated += 1; else result.partiesReused += 1;
  await target.putMap({ ...mapIdentity, targetId: persisted.id, relationType: "1:N" });
  if (party.document.documentKey !== null) {
    const document = await target.ensurePartyDocument({ partyId: persisted.id, type: party.document.documentType, value: party.document.documentKey, source: "legacy_import" });
    if (document.created) result.documents += 1;
    await target.putMap({ sourceTable: `${party.sourceTable}.${party.document.documentType}`, sourceKey: party.document.documentKey, targetModel: "Party", targetId: persisted.id, relationType: "1:N" });
  }
  for (const contact of party.contacts) {
    const persistedContact = await target.ensurePartyContact({ ...contact, partyId: persisted.id });
    if (persistedContact.created) result.contacts += 1;
  }
  const since = party.roles[0]?.snapshot.recordedAt ? new Date(party.roles[0].snapshot.recordedAt) : new Date(0);
  for (const kind of party.kinds) {
    const persistedKind = await target.ensurePartyKind({ partyId: persisted.id, kind, since });
    if (persistedKind.created) result.kinds += 1;
  }
  if (party.roles.length > 0) {
    const processId = await target.resolveProcessId(party.sourceKey);
    if (processId !== null) {
      for (const role of party.roles) {
        const persistedRole = await target.ensureProcessPartyRole({ processId, partyId: persisted.id, role: role.role, snapshot: role.snapshot, effectiveAt: new Date(role.snapshot.recordedAt) });
        if (persistedRole.created) result.roles += 1;
      }
    }
  }
}

export async function applyLegacyM08People(input: ApplyLegacyM08PeopleInput): Promise<ApplyLegacyM08PeopleResult> {
  compileLegacyM08ColumnPlan(input.inventory);
  const organizationMap = input.sourceOrganizationMap ?? {};
  const result: MutableResult = { rowsRead: 0, archived: 0, held: 0, structureOnly: 0, partiesCreated: 0, partiesReused: 0, documents: 0, contacts: 0, kinds: 0, roles: 0, bankAccountHolds: 0, autoMerges: 0, suggestions: 0 };
  const metricsByOrganization: Record<string, LegacyDeduplicationMetrics> = {};
  let reconciliationWritten = 0;
  let reconciliationHeld = 0;
  let reconciliationSkippedStructureOnly = 0;

  for (const table of LEGACY_M08_TABLES) {
    const rows = input.rows[table] ?? [];
    result.rowsRead += rows.length;
    if (rows.length === 0) {
      if (STRUCTURE_ONLY.has(table)) result.structureOnly += 1;
      continue;
    }
    const plan = planFor(table, rows.filter((row) => !isClosedEntry(table, row)));
    const branchCode = organizationCode(table, rows[0]!);
    const mappedBranchId = branchCode ? organizationMap[branchCode] ?? null : null;
    const branchId = mappedBranchId ? await input.target.resolveBranchId(mappedBranchId) : null;
    const yardId = table === "patios" ? await input.target.resolveYardId(sourceKey(table, rows[0]!)) : null;
    const authorityId = table === "autoridades" ? await input.target.resolveAuthorityUnitId(sourceKey(table, rows[0]!)) : null;

    await input.target.runTable(table, { branchId, yardId, authorityId }, async (txTarget) => {
      let written = 0; let held = 0;
      if (STRUCTURE_ONLY.has(table)) {
        result.structureOnly += 1;
        reconciliationSkippedStructureOnly += rows.length;
        await txTarget.checkpoint({ table, rowsRead: rows.length, rowsWritten: 0, rowsHeld: 0, rowsSkippedStructureOnly: rows.length });
        return;
      }
      if (ARCHIVED.has(table)) {
        const archivePlan = compileLegacyM08ArchivePlan(table as (typeof LEGACY_M08_ARCHIVED_TABLES)[number]);
        for (const row of rows) {
          const dirtyColumn = table === "veiculos" ? dirtyVehicleCounter(row) : null;
          if (dirtyColumn !== null) {
            const key = sourceKey(table, row);
            const explanation = (input.counterDirtyExplained ?? LEGACY_M08_COUNTER_DIRTY_EXPLAINED).find((entry) => entry.sourceKey === key);
            const issue: LegacyImportIssueDraft = {
              sourceTable: table,
              sourceKeyRef: legacyIssueKeyRef(input.sourceSystem, table, key),
              issueCode: "UNKNOWN_CODE",
              severity: "blocking",
              reason: explanation?.reason ?? "contador_midia_legado_sujo",
            };
            if (explanation === undefined) throw new Error("legacy_counter_dirty_unexplained");
            await txTarget.recordCounterHold(issue);
            result.held += 1; held += 1;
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
          await txTarget.archive(archiveRecord);
          result.archived += 1; written += 1;
          for (const issue of transformed.issues) { await txTarget.hold(issue); result.held += 1; held += 1; }
        }
      }
      if (branchCode && branchId === null) {
        await writeHold(txTarget, input.sourceSystem, { sourceTable: table, sourceKey: sourceKey(table, rows[0]!), code: "ORPHAN_PARENT", severity: "blocking", reason: "organizacao_sem_depara_aprovado" });
        result.held += 1; held += 1;
      } else {
        for (const party of plan.parties) { await projectParty(txTarget, party, result); written += 1; }
      }
      for (const hold of plan.holds) { await writeHold(txTarget, input.sourceSystem, hold); result.held += 1; held += 1; }
      for (const hold of plan.bankAccountHolds) { await writeHold(txTarget, input.sourceSystem, hold); result.held += 1; result.bankAccountHolds += 1; held += 1; }
      const projectedSourceKeys = new Set(plan.parties.map((party) => party.sourceKey));
      const primaryWritten = ARCHIVED.has(table)
        ? rows.length
        : rows.filter((row) => projectedSourceKeys.has(sourceKey(table, row))).length;
      const primaryHeld = rows.length - primaryWritten;
      reconciliationWritten += primaryWritten;
      reconciliationHeld += primaryHeld;
      await txTarget.checkpoint({ table, rowsRead: rows.length, rowsWritten: primaryWritten, rowsHeld: primaryHeld, rowsSkippedStructureOnly: 0 });
    });
    const metrics = summarizePartyDeduplication(plan.parties);
    for (const party of plan.parties) metricsByOrganization[party.organizationCode] = metrics;
    result.autoMerges += metrics.autoMerges; result.suggestions += metrics.suggestions;
  }

  const reconciliationCounters = {
    rowsRead: BigInt(result.rowsRead),
    rowsWritten: BigInt(reconciliationWritten),
    rowsHeld: BigInt(reconciliationHeld),
    rowsSkippedStructureOnly: BigInt(reconciliationSkippedStructureOnly),
  };
  reconcileLegacyImportCounters(reconciliationCounters);
  const accounted = reconciliationCounters.rowsWritten + reconciliationCounters.rowsHeld + reconciliationCounters.rowsSkippedStructureOnly;
  return { ...result, byOrganization: metricsByOrganization, reconciliation: { rowsRead: result.rowsRead, accounted: Number(accounted), closed: true } };
}
