import "dotenv/config";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { createGrvTenant, seedImpoundProcess, SOURCE_SYSTEM } from "./helpers/grv-custodia-fixture.js";

const dbUrl = process.env.DATABASE_URL;
assert.ok(dbUrl, "T-34 exige DATABASE_URL em Postgres descartável do CI");
const packageHash = "a".repeat(64);
const names = ["veiculos_itens", "contas", "conta_corrente", "documentos_fiscais"] as const;

test("evidencia db: recarga, isolamento e mapa obrigatorio", async () => {
  const admin = createPrismaClient(dbUrl);
  const role = await createEphemeralRole(admin, dbUrl);
  try {
    const created: string[] = [];
    const a = await createGrvTenant(admin, "m03a", created);
    const b = await createGrvTenant(admin, "m03b", created);
    const processId = await seedImpoundProcess(admin, a.tenantId, randomUUID().slice(0, 8));
    const batch = await withTenantRls(admin, a.tenantId, (tx) => tx.legacyImportBatch.create({ data: {
      tenant_id: a.tenantId, source_snapshot: packageHash, extractor_version: "1", transformer_version: "1", dictionary_version: "1", scope: "archive",
    } }));
    await withTenantRls(admin, a.tenantId, async (tx) => {
      for (const id of ["1", "2"]) await tx.historicalRecord.create({ data: {
        tenant_id: a.tenantId, source_system: SOURCE_SYSTEM, source_table: "veiculos", source_key: id,
        record_class: "historical", period_state: "open", payload_schema_version: "veiculos@2", import_batch_id: batch.id,
        payload: { ve_id: id, ve_empresa: "1", ve_apagado: "N", ve_data_saida: null, ve_data_pagto: null },
      } });
      await tx.legacyRecordMap.create({ data: {
        tenant_id: a.tenantId, source_system: SOURCE_SYSTEM, source_table: "veiculos", source_key: "1", source_key_normalized: "1",
        target_model: "ImpoundProcess", target_id: processId, relation_type: "1:1", import_batch_id: batch.id,
      } });
    });
    const sources = names.map((source) => ({ source, rows: [], completeness: { source, packageSha256: packageHash, fileSha256: "b".repeat(64), declaredRows: 0 } }));
    const repo = new PrismaLegacyImportRepository(role.client);
    const input = { sourceSystem: SOURCE_SYSTEM, importBatchId: batch.id, sources, actorUserId: a.userId };
    await repo.projectM03ConferenceEvidence(a.tenantId, input);
    await repo.projectM03ConferenceEvidence(a.tenantId, input);
    const own = await withTenantRls(role.client, a.tenantId, (tx) => tx.historicalRecord.findMany({ where: { tenant_id: a.tenantId, source_table: "conferencia_evidencia" } }));
    assert.deepEqual(own.map((row) => row.source_key), ["1"]);
    assert.equal(own[0]?.payload_schema_version, "conferencia_evidencia@1");
    const foreign = await withTenantRls(role.client, b.tenantId, (tx) => tx.historicalRecord.findMany({ where: { source_table: "conferencia_evidencia" } }));
    assert.deepEqual(foreign, []);
    await repo.projectM03ConferenceEvidence(a.tenantId, { ...input, sources: input.sources.slice(1) });
    const issues = await withTenantRls(role.client, a.tenantId, (tx) => tx.legacyImportIssue.findMany({ where: { tenant_id: a.tenantId, source_table: "conferencia_evidencia" } }));
    assert.equal(issues.length, 1);
    const after = await withTenantRls(role.client, a.tenantId, (tx) => tx.historicalRecord.count({ where: { tenant_id: a.tenantId, source_table: "conferencia_evidencia" } }));
    assert.equal(after, 1, "lote incompleto nao cria novo resumo");
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
