import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsYardBranchReader } from "../src/modules/core-saas/access-scope/branch-resource-scope.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import { LEGACY_ARCHIVE_PAYLOAD_SCHEMAS } from "../src/modules/legacy-archive/legacy-archive.types.js";
import { LEGACY_M05_TABLES } from "../src/modules/legacy-import/importers/m05.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { PrismaLegacyImportIssueRepository } from "../src/modules/legacy-import/legacy-import-issues-prisma.repository.js";
import {
  legacyIssueKeyRef, LegacyImportIssuesService, upsertLegacyImportIssuePreservingReasons,
} from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const connectionString = process.env.DATABASE_URL;
const resolveInput = { state: "resolved", resolutionNote: "Conferido" } as const;
const notFound = { statusCode: 404, reason: "issue_not_found" };

test("T-F13-DB: recorte do acervo importado", { skip: !connectionString && "Executado no backend-postgres do CI." }, async (t) => {
  const admin = createPrismaClient(connectionString!);
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  t.after(async () => {
    try {
      await cleanup?.();
    } finally {
      try {
        await role?.drop();
      } finally {
        await admin.$disconnect();
      }
    }
  });
  role = await createEphemeralRole(admin, connectionString!);
  const client = role.client;
  const tenant = await admin.tenant.create({ data: { name: "Importação sintética", slug: `recf13-${randomUUID()}` } });
  const tenantId = tenant.id;
  // Registre limpeza em ordem inversa de dependências, usando o contexto normal da organização.
  cleanup = async () => {
    await withTenantRls(admin, tenantId, async (tx) => {
      await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
      await tx.legacyImportIssue.deleteMany({ where: { tenant_id: tenantId } });
      await tx.historicalLink.deleteMany({ where: { tenant_id: tenantId } });
      await tx.historicalRecord.deleteMany({ where: { tenant_id: tenantId } });
      await tx.legacyRecordMap.deleteMany({ where: { tenant_id: tenantId } });
      await tx.legacyImportBatch.deleteMany({ where: { tenant_id: tenantId } });
      await tx.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
      await tx.workOrder.deleteMany({ where: { tenant_id: tenantId } });
      await tx.jurisdictionProfile.deleteMany({ where: { tenant_id: tenantId } });
      await tx.serviceCatalog.deleteMany({ where: { tenant_id: tenantId } });
      await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId } });
      await tx.user.deleteMany({ where: { tenant_id: tenantId } });
      await tx.legacyImportTenantBranchBinding.deleteMany({ where: { tenant_id: tenantId } });
      await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
      await tx.branch.deleteMany({ where: { tenant_id: tenantId } });
    });
    await admin.tenant.delete({ where: { id: tenantId } });
  };

  const seeded = await withTenantRls(client, tenantId, async (tx) => {
    const branch = await tx.branch.create({ data: { tenant_id: tenantId, name: "Filial X", code: "X" } });
    const yardA = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio A", address: "Rua A" } });
    const yardB = await tx.yard.create({ data: { tenant_id: tenantId, branch_id: branch.id, name: "Pátio B", address: "Rua B" } });
    const createUser = (name: string) => tx.user.create({
      data: { tenant_id: tenantId, name, email: `recf13-${randomUUID()}@example.invalid` },
    });
    const operator = await createUser("Operador");
    const org = await createUser("Organização");
    const noGrant = await createUser("Sem concessão");
    await tx.userAccessScope.createMany({ data: [
      { tenant_id: tenantId, user_id: operator.id, scope_type: "YARD", yard_id: yardA.id, created_by: org.id, updated_by: org.id },
      { tenant_id: tenantId, user_id: org.id, scope_type: "ORGANIZATION", created_by: org.id, updated_by: org.id },
    ] });
    const makeBatch = (tag: string, extra: object = {}) => tx.legacyImportBatch.create({ data: {
      tenant_id: tenantId, source_snapshot: tag, extractor_version: "v1",
      transformer_version: "v1", dictionary_version: "v1", scope: "archive", ...extra,
    } });
    // CA-14/F5: a última carga concluída alimenta summary.lastLoad; processos = projected + alreadyLoaded.
    // Estado real do finalizador ("done") e started_at junto de finished_at: o CHECK
    // legacy_import_batches_finished_chk exige started_at NOT NULL e finished_at >= started_at.
    const startedAt = new Date(Date.now() - 60_000);
    const batch = await makeBatch("principal", {
      state: "done", started_at: startedAt, finished_at: new Date(),
      checkpoint: { m01: { projected: 2, alreadyLoaded: 1, held: 1, excluded: 0 } },
    });
    const second = await makeBatch("secundário");
    const sourceSystem = "pátio_sintético";
    const sourceTable = "veiculos";
    async function seedIssue(sourceKey: string, yards: readonly string[] | null, alternate = false) {
      const importBatchId = alternate ? second.id : batch.id;
      const sourceKeyRef = legacyIssueKeyRef(sourceSystem, sourceTable, sourceKey);
      const issueCode = alternate ? "TEST_ROW" : "DATE_IMPOSSIBLE";
      if (yards !== null) {
        const record = await tx.historicalRecord.create({ data: {
          tenant_id: tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: sourceKey,
          record_class: "historical", period_state: "closed", branch_id: branch.id,
          payload: {}, payload_schema_version: "veiculos@1", import_batch_id: importBatchId,
        } });
        if (yards.length) {
          await tx.historicalLink.createMany({ data: yards.map((yardId) => ({
            tenant_id: tenantId, historical_record_id: record.id, target_entity_type: "Yard",
            target_entity_id: yardId, relation: "record_yard", match_confidence: "exact",
          })) });
        }
      }
      await upsertLegacyImportIssuePreservingReasons(tx, {
        tenantId, importBatchId, issue: { sourceTable, sourceKeyRef, issueCode, severity: "review", reason: "Sintético" },
      });
      return tx.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenantId, source_key_ref: sourceKeyRef } });
    }

    const own = await seedIssue("veículo-á", [yardA.id]);
    const other = await seedIssue("veículo-b", [yardB.id]);
    await tx.legacyImportIssue.updateMany({ where: { tenant_id: tenantId, id: other.id }, data: {
      state: "resolved", resolution_note: "Decidido anteriormente", resolved_by: org.id, resolved_at: new Date(),
    } });
    const branchOnly = await seedIssue("filial", []);
    const orphan = await seedIssue("órfão", null);
    const ambiguous = await seedIssue("pátio ambíguo", [yardA.id, yardB.id]);
    const alternate = await seedIssue("lote secundário", [yardA.id], true);
    const catalog = await tx.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
    const profile = await tx.jurisdictionProfile.create({ data: {
      tenant_id: tenantId, name: "Regime", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H",
      daily_cap: "SIX_MONTHS", daily_service_catalog_id: catalog.id,
    } });
    for (const [key, yard] of [["a", yardA], ["b", yardB]] as const) {
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, yard_id: yard.id, branch_id: branch.id, profile_id: profile.id,
        origin_authority: "Autoridade sintética", vehicle_unidentified: true, unidentified_reason: "Sem identificação",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS", regime_daily_service_catalog_id: catalog.id, regime_release_requirements: [],
      } });
      await tx.legacyRecordMap.create({ data: {
        tenant_id: tenantId, import_batch_id: batch.id, source_system: sourceSystem, source_table: sourceTable,
        source_key: key, source_key_normalized: key, target_model: "ImpoundProcess", target_id: process.id, relation_type: "1:1",
      } });
    }
    return { operator, org, noGrant, branch, yardA, yardB, batch, second, own, other, branchOnly, orphan, ambiguous, alternate, catalog, profile };
  });
  const service = new LegacyImportIssuesService(
    new PrismaLegacyImportIssueRepository(client), new RlsUserAccessScopeRepository(client),
    new RlsYardBranchReader(client),
  );
  const actor = (userId: string) => ({
    tenantId, userId, permissions: ["legacy_import:read", "legacy_import:read_holds", "legacy_import:hold_resolve"],
  }) as AuthenticatedActor;
  const operator = actor(seeded.operator.id);
  const org = actor(seeded.org.id);
  const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id).sort();

  await t.test("list: encontra a pendência da carga pelo hash UTF-8 e restringe os dois totais", async () => {
    const result = await service.listWithSummary(operator, {});
    assert.deepEqual(ids(result.data), ids([seeded.own, seeded.branchOnly, seeded.alternate]));
    // CA-13: ator com recorte de pátio não recebe o resumo na lista.
    assert.equal(Object.hasOwn(result, "summary"), false);
    assert.deepEqual(await service.summary(operator, {}), {
      total: 3, byCode: [{ issueCode: "DATE_IMPOSSIBLE", count: 2 }, { issueCode: "TEST_ROW", count: 1 }],
      unidentifiedVehicles: 1, lastLoad: null,
    });
    assert.equal(JSON.stringify(result).includes(seeded.own.source_key_ref), false);
    assert.equal(JSON.stringify(result).includes("veículo-á"), false);
    const orgSummary = await service.summary(org, {});
    assert.equal(orgSummary.unidentifiedVehicles, 2);
    assert.deepEqual(orgSummary.lastLoad, { batchId: seeded.batch.id, processes: 3, waiting: 1, excluded: 0 });
  });

  for (const [name, filters, expected] of [
    ["batch_id", { batchId: seeded.batch.id }, [seeded.own, seeded.branchOnly]],
    ["issue_code", { issueCode: "TEST_ROW" }, [seeded.alternate]],
    ["state", { state: "resolved" }, []],
  ] as const) {
    await t.test(`filter-${name}`, async () => {
      const result = await service.listWithSummary(operator, filters);
      assert.deepEqual(ids(result.data), ids(expected));
      assert.equal(Object.hasOwn(result, "summary"), false);
      assert.equal((await service.summary(operator, filters)).total, expected.length);
    });
  }

  await t.test("resolve-other-404: mesma resposta, sem gravação de decisão ou auditoria", async () => {
    const snapshot = () => withTenantRls(client, tenantId, async (tx) => ({
      row: await tx.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenantId, id: seeded.other.id } }),
      audit: await tx.auditLog.count({ where: { tenant_id: tenantId, entity_id: seeded.other.id } }),
    }));
    const before = await snapshot();
    for (const id of [seeded.other.id, randomUUID()]) {
      await assert.rejects(service.resolve(operator, id, resolveInput), notFound);
    }
    assert.deepEqual(await snapshot(), before);
  });

  await t.test("resolve-own-yard", async () => {
    const result = await service.resolve(operator, seeded.own.id, resolveInput);
    assert.equal(result.state, "resolved");
    assert.equal(result.resolvedBy, operator.userId);
    assert.equal(JSON.stringify(result).includes(seeded.own.source_key_ref), false);
  });

  await t.test("branch-without-yard", async () => {
    assert.equal((await service.resolve(operator, seeded.branchOnly.id, resolveInput)).state, "resolved");
  });

  for (const key of ["orphan", "ambiguous"] as const) {
    await t.test(`${key}-org-only`, async () => {
      await assert.rejects(service.resolve(operator, seeded[key].id, resolveInput), notFound);
      assert.equal((await service.resolve(org, seeded[key].id, resolveInput)).state, "resolved");
    });
  }

  await t.test("no-grant", async () => {
    const unscoped = actor(seeded.noGrant.id);
    assert.deepEqual(await service.listWithSummary(unscoped, {}), { data: [] });
    await assert.rejects(service.resolve(unscoped, seeded.own.id, resolveInput), notFound);
  });

  await t.test("yard-map: pendências M05 pertencem ao pátio até dentro da mesma filial", async () => {
    const sourceSystem = "m05-sintético";
    const yardKey = "71";
    const divergentKey = "72";
    const ambiguousKey = "73";
    const keys = [yardKey, divergentKey, ambiguousKey];
    await withTenantRls(client, tenantId, (tx) => tx.legacyRecordMap.createMany({ data: keys.map((key) => ({
      tenant_id: tenantId, import_batch_id: seeded.batch.id, source_system: sourceSystem,
      source_table: "patios", source_key: key, source_key_normalized: key,
      target_model: "Yard", target_id: seeded.yardB.id, relation_type: "1:1",
    })) }));
    const makeRow = (table: (typeof LEGACY_M05_TABLES)[number], values: Record<string, string>) => {
      const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
      return { ...Object.fromEntries([...schema.payloadFields, ...schema.redactedFields].map((field) => [field, null])), ...values };
    };
    await new PrismaLegacyImportRepository(client).projectM05Archive(tenantId, {
      sourceSystem, importBatchId: seeded.second.id, actorUserId: org.userId,
      sourceOrganizationMap: { "1": seeded.branch.id },
      inventory: LEGACY_M05_TABLES.flatMap((table) => {
        const schema = LEGACY_ARCHIVE_PAYLOAD_SCHEMAS[table];
        return [...schema.payloadFields, ...schema.redactedFields].map((column) => ({
          itemId: `${table}.${column}`, description: "historico → HistoricalRecord", usage: "",
        }));
      }),
      rows: {
        patios: keys.map((pa_id) => makeRow("patios", { pa_id, pa_empresa: "1", pa_perc: "40" })),
        patio_split: [makeRow("patio_split", { ps_id: "1", ps_empresa: "1", ps_patio: yardKey, ps_perc: "40" })],
      },
    });

    const yardBOperator = await withTenantRls(client, tenantId, async (tx) => {
      const user = await tx.user.create({ data: {
        tenant_id: tenantId, name: "Operador B", email: `recf13-${randomUUID()}@example.invalid`,
      } });
      await tx.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: user.id, scope_type: "YARD", yard_id: seeded.yardB.id,
        created_by: org.userId, updated_by: org.userId,
      } });
      await tx.legacyRecordMap.create({ data: {
        tenant_id: tenantId, import_batch_id: seeded.batch.id, source_system: sourceSystem,
        source_table: "patios", source_key: ambiguousKey, source_key_normalized: ambiguousKey,
        target_model: "Yard", target_id: seeded.yardA.id, relation_type: "1:1",
      } });
      const secondRecord = await tx.historicalRecord.findFirstOrThrow({ where: {
        tenant_id: tenantId, source_system: sourceSystem, source_table: "patios", source_key: divergentKey,
      } });
      await tx.historicalLink.create({ data: {
        tenant_id: tenantId, historical_record_id: secondRecord.id, target_entity_type: "Yard",
        target_entity_id: seeded.yardA.id, relation: "record_yard", match_confidence: "exact",
      } });
      return actor(user.id);
    });

    const filters = { batchId: seeded.second.id, issueCode: "M05_E07" } as const;
    const issues = await withTenantRls(client, tenantId, (tx) => tx.legacyImportIssue.findMany({
      where: { tenant_id: tenantId, import_batch_id: seeded.second.id, issue_code: "M05_E07" },
    }));
    const unique = issues.find((row) => row.source_key_ref === legacyIssueKeyRef(sourceSystem, "patios", yardKey));
    assert.ok(unique);
    assert.equal(issues.length, keys.length);
    assert.deepEqual(await service.list(operator, filters), []);
    assert.equal((await service.summary(operator, filters)).total, 0);
    for (const { id } of issues) {
      await assert.rejects(service.resolve(operator, id, resolveInput), notFound);
      if (id !== unique.id) await assert.rejects(service.resolve(yardBOperator, id, resolveInput), notFound);
    }
    const yardBResult = await service.listWithSummary(yardBOperator, filters);
    assert.deepEqual(ids(yardBResult.data), [unique.id]);
    assert.equal(Object.hasOwn(yardBResult, "summary"), false);
    assert.equal((await service.summary(yardBOperator, filters)).total, 1);
    assert.deepEqual(ids(await service.list(org, filters)), ids(issues));

    const split = { batchId: seeded.second.id, issueCode: "M05_E03" } as const;
    assert.equal((await service.summary(operator, split)).total, 0);
    assert.equal((await service.summary(yardBOperator, split)).total, 1);
  });

  await t.test("archive-parent-yard: pendências filhas seguem o pátio do veículo arquivado", async () => {
    const sourceSystem = "m03-sintético";
    const sourceTable = "veiculos_custo";
    const [onlyParent, disputed] = await withTenantRls(client, tenantId, async (tx) => {
      const archive = (table: string, key: string, payload: Record<string, string>) => tx.historicalRecord.create({
        data: {
          tenant_id: tenantId, source_system: sourceSystem, source_table: table, source_key: key,
          record_class: "historical", period_state: "closed", branch_id: seeded.branch.id,
          payload, payload_schema_version: `${table}@1`, import_batch_id: seeded.batch.id,
        },
      });
      const parent = await archive("veiculos", "90", { ve_patio: "71" });
      await tx.legacyRecordMap.create({ data: {
        tenant_id: tenantId, import_batch_id: seeded.batch.id, source_system: sourceSystem,
        source_table: "patios", source_key: "71", source_key_normalized: "71",
        target_model: "Yard", target_id: seeded.yardA.id, relation_type: "1:1",
      } });

      async function seedCost(key: string) {
        const record = await archive(sourceTable, key, { vc_id_veic: parent.source_key });
        const sourceKeyRef = legacyIssueKeyRef(sourceSystem, sourceTable, key);
        await upsertLegacyImportIssuePreservingReasons(tx, {
          tenantId, importBatchId: seeded.second.id,
          issue: { sourceTable, sourceKeyRef, issueCode: "MONEY_UNEXPLAINED", severity: "blocking", reason: "Sintético" },
        });
        const issue = await tx.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenantId, source_key_ref: sourceKeyRef } });
        return { record, issue };
      }

      const own = await seedCost("1");
      const conflict = await seedCost("2");
      await tx.historicalLink.create({ data: {
        tenant_id: tenantId, historical_record_id: conflict.record.id, target_entity_type: "Yard",
        target_entity_id: seeded.yardB.id, relation: "record_yard", match_confidence: "exact",
      } });
      return [own.issue, conflict.issue] as const;
    });

    const filters = { batchId: seeded.second.id, issueCode: "MONEY_UNEXPLAINED" } as const;
    const otherOperator = await withTenantRls(client, tenantId, async (tx) => {
      const user = await tx.user.create({ data: {
        tenant_id: tenantId, name: "Operador de outro pátio", email: `recf13-${randomUUID()}@example.invalid`,
      } });
      await tx.userAccessScope.create({ data: {
        tenant_id: tenantId, user_id: user.id, scope_type: "YARD", yard_id: seeded.yardB.id,
        created_by: org.userId, updated_by: org.userId,
      } });
      return actor(user.id);
    });

    const result = await service.listWithSummary(operator, filters);
    assert.deepEqual(ids(result.data), [onlyParent.id]);
    assert.equal(Object.hasOwn(result, "summary"), false);
    assert.equal((await service.summary(operator, filters)).total, 1);
    const otherResult = await service.listWithSummary(otherOperator, filters);
    assert.deepEqual(otherResult.data, []);
    assert.equal(Object.hasOwn(otherResult, "summary"), false);
    assert.equal((await service.summary(otherOperator, filters)).total, 0);
    for (const id of [onlyParent.id, disputed.id]) {
      await assert.rejects(service.resolve(otherOperator, id, resolveInput), notFound);
    }
    assert.deepEqual(ids(await service.list(org, filters)), ids([onlyParent, disputed]));
    await assert.rejects(service.resolve(operator, disputed.id, resolveInput), notFound);
    assert.equal((await service.resolve(operator, onlyParent.id, resolveInput)).state, "resolved");
  });

  await t.test("T-F13-DB/G1: destino legado sem pátio conhecido exige alcance da organização", async (t) => {
    const sourceSystem = "g1-sintético";
    const issueCode = "DATE_IMPOSSIBLE";
    const { batchId, cases } = await withTenantRls(client, tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.create({ data: {
        tenant_id: tenantId, source_snapshot: "destinos-legados", extractor_version: "v1",
        transformer_version: "v1", dictionary_version: "v1", scope: "archive",
      } });
      const process = await tx.impoundProcess.create({ data: {
        tenant_id: tenantId, yard_id: null, branch_id: seeded.branch.id, profile_id: seeded.profile.id,
        origin_authority: "Autoridade sintética", vehicle_unidentified: true, unidentified_reason: "Sem identificação",
        regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
        regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
        regime_daily_cap: "SIX_MONTHS", regime_daily_service_catalog_id: seeded.catalog.id, regime_release_requirements: [],
      } });
      const order = await tx.workOrder.create({ data: {
        tenant_id: tenantId, yard_id: null, code: "OS-LEGADA-G1", title: "OS legada sem pátio",
      } });
      const processKey = "processo-sem-patio";
      const samples: readonly {
        key: string;
        target?: readonly [model: string, id: string];
        linkKnownYard?: boolean;
        parentKey?: string;
      }[] = [
        { key: "apenas-filial" },
        { key: processKey, target: ["ImpoundProcess", process.id] },
        { key: "os-sem-patio", target: ["WorkOrder", order.id] },
        { key: "os-sem-patio-com-vinculo", target: ["WorkOrder", order.id], linkKnownYard: true },
        { key: "processo-removido", target: ["ImpoundProcess", randomUUID()] },
        { key: "os-removida", target: ["WorkOrder", randomUUID()] },
        { key: "patio-removido", target: ["Yard", randomUUID()] },
        { key: "patio-removido-com-vinculo", target: ["Yard", randomUUID()], linkKnownYard: true },
        { key: "filho-de-processo-sem-patio", parentKey: processKey },
      ];
      const cases = [];
      for (const { key, target, linkKnownYard, parentKey } of samples) {
        const sourceTable = parentKey ? "veiculos_custo" : "veiculos";
        const record = await tx.historicalRecord.create({ data: {
          tenant_id: tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: key,
          record_class: "historical", period_state: "closed", branch_id: seeded.branch.id,
          payload: parentKey ? { vc_id_veic: parentKey } : {},
          payload_schema_version: `${sourceTable}@1`, import_batch_id: batch.id,
        } });
        if (target) {
          await tx.legacyRecordMap.create({ data: {
            tenant_id: tenantId, import_batch_id: batch.id, source_system: sourceSystem, source_table: sourceTable,
            source_key: key, source_key_normalized: key, target_model: target[0], target_id: target[1], relation_type: "1:1",
          } });
        }
        if (linkKnownYard) {
          await tx.historicalLink.create({ data: {
            tenant_id: tenantId, historical_record_id: record.id, target_entity_type: "Yard",
            target_entity_id: seeded.yardA.id, relation: "record_yard", match_confidence: "exact",
          } });
        }
        const sourceKeyRef = legacyIssueKeyRef(sourceSystem, sourceTable, key);
        await upsertLegacyImportIssuePreservingReasons(tx, {
          tenantId, importBatchId: batch.id, issue: { sourceTable, sourceKeyRef, issueCode, severity: "review", reason: "Sintético" },
        });
        const issue = await tx.legacyImportIssue.findFirstOrThrow({ where: { tenant_id: tenantId, source_key_ref: sourceKeyRef } });
        cases.push({ key, id: issue.id, branchOnly: !target && !parentKey });
      }
      return { batchId: batch.id, cases };
    });
    const filters = { batchId };
    const visibleKeys = (rows: readonly { id: string }[]) =>
      cases.filter(({ id }) => rows.some((row) => row.id === id)).map(({ key }) => key);

    await t.test("lista e painel mantêm só a pendência sem destino no alcance da filial", async () => {
      assert.deepEqual(visibleKeys(await service.list(operator, filters)), ["apenas-filial"]);
      assert.deepEqual(visibleKeys((await service.listWithSummary(operator, filters)).data), ["apenas-filial"]);
      assert.deepEqual(ids(await service.list(org, filters)), ids(cases));
    });
    await t.test("resumo conta apenas as pendências visíveis pelo mesmo alcance", async () => {
      const summary = await service.summary(operator, filters);
      assert.equal(summary.total, 1);
      assert.deepEqual(summary.byCode, [{ issueCode, count: 1 }]);
      assert.equal(Object.hasOwn(await service.listWithSummary(operator, filters), "summary"), false);
      assert.equal((await service.summary(org, filters)).total, cases.length);
    });
    for (const { key, id, branchOnly } of cases) {
      await t.test(`resolução: ${key}`, async () => {
        if (!branchOnly) await assert.rejects(service.resolve(operator, id, resolveInput), notFound);
        const decision = await service.resolve(branchOnly ? operator : org, id, resolveInput);
        assert.equal(decision.state, "resolved");
        assert.equal(decision.resolvedBy, branchOnly ? operator.userId : org.userId);
      });
    }
  });
});
