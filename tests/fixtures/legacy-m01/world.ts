import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { TestContext } from "node:test";

import { withTenantRls } from "../../../src/database/rls.js";
import { provisionYardChecklistTemplates } from "../../../src/modules/checklists/yard-checklist.provisioning.js";
import { compileM01StatusMap, decideM01VehicleRow, M01_STATUS_CSV_HEADER, parseM01Delimited } from "../../../src/modules/legacy-import/contracts/m01-load-contract.js";
import { LegacyImportService } from "../../../src/modules/legacy-import/legacy-import.service.js";
import { m08Input } from "../../helpers/legacy-m08-input.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../../../src/modules/legacy-import/import-batch.runner.js";
import { collectM01ExcludedSignals } from "../../../src/modules/legacy-import/importers/m01-projection.js";
import { createPrismaM08PeopleTarget } from "../../../src/modules/legacy-import/importers/m08-prisma.target.js";
import { applyLegacyM08People } from "../../../src/modules/legacy-import/importers/m08.import.js";
import { planLegacyYardBranchLinks } from "../../../src/modules/legacy-import/importers/yard-branch-links.js";
import { compileLegacyColumnPlan } from "../../../src/modules/legacy-import/legacy-column-plan.js";
import { applyLegacySaleTx } from "../../../src/modules/legacy-import/importers/m06-legacy-sale.js";
import { PrismaLegacyImportRepository } from "../../../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { desmontarSessaoReal, montarSessaoReal, novaOrganizacao, type SessaoRealHarness } from "../../helpers/users-seg-desativado-sessao.js";
import { additional, inspections, patios, vehicles } from "./rows.js";

export const sourceSystem = "patio_legacy";
const cutover = "2026-11-18";
const statusMap = compileM01StatusMap(parseM01Delimited(
  readFileSync("docs/migracao-legado/m01/estados.csv", "utf8"), M01_STATUS_CSV_HEADER,
));

function inventory(module: "m08" | "m14") {
  return readFileSync(`docs/migracao-legado/inventario-esquema-${module}.csv`, "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

const columns = compileLegacyColumnPlan(inventory("m14"));
const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
  name, keyColumns: [columns.find(({ table }) => table === name)!.column], rows: [],
}));

async function organization(h: SessaoRealHarness, tag: string, yardKeys: string[]) {
  const org = await novaOrganizacao(h, `m01-${tag}`, { roleKey: "tenant_admin" });
  const { tenantId, userId } = org;
  const db = h.admin;
  await db.tenant.update({ where: { id: tenantId }, data: { modules: ["patios"] } });
  await db.userAccessScope.create({ data: {
    tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId,
  } });
  await withTenantRls(h.client, tenantId, (tx) =>
    provisionYardChecklistTemplates(tx, { tenantId, actorUserId: userId, trigger: "seed" }),
  );
  const branch = await db.branch.create({ data: { tenant_id: tenantId, name: "Filial", code: tag } });
  const batch = await db.legacyImportBatch.create({ data: {
    tenant_id: tenantId, source_snapshot: tenantId, extractor_version: "v1", transformer_version: "v1",
    dictionary_version: "v1", scope: "archive", source_organization_map_version: "mapa-v1",
    operator_id: userId,
  } });
  const yards = new Map<string, string>();
  const profiles = new Map<string, string>();
  for (const key of yardKeys) {
    const yard = await db.yard.create({ data: {
      tenant_id: tenantId, branch_id: branch.id, name: key, address: "Endereço sintético",
    } });
    const profile = await db.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: key, scope: "PUBLIC_AGREEMENT",
    } });
    yards.set(key, yard.id);
    profiles.set(key, profile.id);
    await db.legacyRecordMap.create({ data: {
      tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: key,
      source_key_normalized: key, target_model: "Yard", target_id: yard.id, relation_type: "1:1", import_batch_id: batch.id,
    } });
  }
  return { ...org, branchId: branch.id, batchId: batch.id, yards, profiles };
}

export type Organization = Awaited<ReturnType<typeof organization>>;

export async function createWorld(t: TestContext) {
  const connection = process.env.DATABASE_URL;
  assert.ok(connection, "M01-12b exige PostgreSQL migrado");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ||= "dev-only-change-me";
  const h = await montarSessaoReal(connection, { candidatosPeloAdministrador: true });
  t.after(() => desmontarSessaoReal(h));

  const posture = await h.client.$queryRaw<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>`
    SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
  `;
  assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);
  const protectedTables = ["historical_records", "impound_processes", "legacy_import_batches",
    "legacy_import_issues", "legacy_reconciliation_results", "legacy_record_maps"];
  const policies = await h.client.$queryRaw<Array<{ name: string; enabled: boolean; forced: boolean }>>`
    SELECT relname::text AS name, relrowsecurity AS enabled, relforcerowsecurity AS forced
    FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname::text = ANY(${protectedTables}::text[])
    ORDER BY relname
  `;
  assert.deepEqual(policies, protectedTables.map((name) => ({ name, enabled: true, forced: true })));
  const a = await organization(h, "a", ["P1", "P2"]);
  const b = await organization(h, "b", ["P-B"]);
  const c = await organization(h, "c", ["P-C"]);
  return { h, a, b, c };
}

export async function prepareLoad(h: SessaoRealHarness, org: Organization, foreign: Organization) {
  const { tenantId, userId, batchId, branchId } = org;
  const repository = new PrismaLegacyImportRepository(h.client, undefined, undefined, undefined, applyLegacySaleTx);
  const sourceOrganizationMap = { E1: branchId };
  const mappedYards = await repository.readLegacyYardBranchLinks(tenantId, sourceSystem);
  const foreignKey = [...foreign.yards.keys()][0]!;
  assert.equal(mappedYards.has(foreignKey), false);
  const { yardMap } = planLegacyYardBranchLinks({
    mappedYards, sourceOrganizationMap,
    patios: [...org.yards.keys(), foreignKey].map((pa_id) => ({ pa_id, pa_empresa: "E1" })),
  });
  assert.deepEqual(yardMap, org.yards);
  const localKeys = [...org.yards.keys()];
  const rows = vehicles.map((row) => ({
    ...row, ve_patio: row.ve_id === "9" ? foreignKey : row.ve_id === "5" ? localKeys.at(-1)! : localKeys[0]!,
  }));
  const localPatios = localKeys.map((pa_id) => ({ ...patios[0]!, pa_id }));
  const createTarget = () => createPrismaM08PeopleTarget(h.client, {
    actor: { tenantId, userId, email: org.email, roles: ["tenant_admin"], authType: "jwt" },
    importBatchId: batchId,
    accessScopeReader: {
      listByUserForTenant: (user_id, tenant_id) => h.admin.userAccessScope.findMany({ where: { user_id, tenant_id } }),
    },
  });
  const archive = async (input = rows, includeRelated = true) => applyLegacyM08People({
    sourceSystem, importBatchId: batchId, inventory: inventory("m08"), sourceOrganizationMap, target: await createTarget(),
    rows: includeRelated ? { patios: localPatios, veiculos: input, veiculos_adicional: additional } : { veiculos: input },
  });
  const inspectionTables = [{ name: "vistoria", rows: inspections }];
  const excludedSignals = collectM01ExcludedSignals({
    vehicles: rows, receivables: [], currentAccount: [], fiscalDocuments: [], vehicleItems: [], inspections: inspectionTables,
  });
  const projection = {
    statusMap, yardMap, profileByYardMap: org.profiles, branchMap: new Map([["E1", branchId]]),
    originAuthorityMap: new Map([["O1", "Órgão fictício"]]), testYardKeys: new Set<string>(), excludedSignals,
  };
  const decisions = rows.map((row) => decideM01VehicleRow({
    sourceKey: row.ve_id, status: row.ve_status, yardKey: row.ve_patio, companyKey: row.ve_empresa,
    deletionMark: row.ve_apagado, confirmed: row.ve_confirmado, entryDate: row.ve_data_entrada,
    entryTime: row.ve_hora_entrada, exitDate: row.ve_data_saida,
  }, { ...projection, actorTenantId: tenantId, ceiling: cutover }));
  const runner = new LegacyImportBatchRunner(repository, () => cutover);
  const actor = { tenantId, userId, roles: ["tenant_admin"], permissions: ["legacy_import:run"], explicitPermissions: true } as const;
  const service = new LegacyImportService(runner);
  const input: RunLegacyImportInput = {
    tenantId, actorUserId: userId, sourceSystem, sourceSnapshot: tenantId, existingBatchId: batchId,
    extractorVersion: "v1", transformerVersion: "v1", dictionaryVersion: "v1", scope: "archive",
    columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    sourceOrganizationMapVersion: "mapa-v1", sourceOrganizationMap,
    m01Projection: projection,
    m08People: m08Input({ patios: localPatios, veiculos: rows, veiculos_adicional: additional }),
    m02Projection: { snapshotDate: cutover, tables: inspectionTables },
  };
  const run = () => service.run(actor, input);
  return { rows, localPatios, decisions, archive, run, input, actor, cutover };
}

export function readLoad(h: SessaoRealHarness, org: Organization) {
  const where = { tenant_id: org.tenantId };
  const orderBy = { id: "asc" as const };
  return withTenantRls(h.client, org.tenantId, async (tx) => ({
    processes: await tx.impoundProcess.findMany({ where, orderBy }),
    maps: await tx.legacyRecordMap.findMany({ where, orderBy }),
    records: await tx.historicalRecord.findMany({ where, orderBy }),
    issues: await tx.legacyImportIssue.findMany({ where, orderBy }),
    inspections: await tx.legacyInspectionMap.findMany({ where, orderBy }),
    parties: await tx.party.findMany({ where, orderBy }),
    custody: await tx.custodyEvent.count({ where }),
    charges: await tx.processCharge.count({ where }),
    outbox: await tx.impoundOutboxEvent.count({ where }),
  }));
}

export type Load = Awaited<ReturnType<typeof readLoad>>;
