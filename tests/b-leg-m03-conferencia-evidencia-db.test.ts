import "dotenv/config";
import type { Prisma } from "@prisma/client";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { buildConferenceEvidence } from "../src/modules/legacy-import/importers/m03-conference-evidence.js";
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

    const paidProcessId = await seedImpoundProcess(admin, a.tenantId, randomUUID().slice(0, 8));
    const vehicle = { ve_id: "3", ve_empresa: "1", ve_apagado: "N", ve_data_saida: null,
      ve_data_entrada: "2026-06-10", ve_data_pagto: "2026-06-15" };
    const daily = {
      vei_id_veic: "3", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_travado: "S",
      vei_tipo_cobranca: "Diária", vei_inicio: null, vei_final: "2026-06-15",
      vei_quant_cobrada: "5.00", vei_valunit: "12.35", vei_valtotal: "61.75",
    };
    const title = {
      ct_docto: "3", ct_empresa: "1", ct_receber_pagar: "R", ct_apagado: "N", ct_canc: "N",
      ct_quitado: "S", ct_valorpago: "61.75",
    };
    const paidSources = sources.map((source) => {
      const rows = source.source === "veiculos_itens" ? [daily] : source.source === "contas" ? [title] : [];
      return { ...source, rows, completeness: { ...source.completeness, declaredRows: rows.length } };
    });
    const [{ sourceKey, ...current }] = buildConferenceEvidence({ vehicles: [vehicle], sources: paidSources });
    assert.ok(current.batchReceipt);
    const { entryDay, billedThrough, dailyCount } = current.batchReceipt;
    const oldPayload = { ...current, batchReceipt: { entryDay, billedThrough, dailyCount } };
    const oldHash = createHash("sha256").update(JSON.stringify(oldPayload), "utf8").digest("hex");
    const oldSummary = await withTenantRls(admin, a.tenantId, async (tx) => {
      await tx.historicalRecord.create({ data: {
        tenant_id: a.tenantId, source_system: SOURCE_SYSTEM, source_table: "veiculos", source_key: sourceKey,
        record_class: "historical", period_state: "open", payload_schema_version: "veiculos@2", import_batch_id: batch.id,
        payload: vehicle,
      } });
      await tx.legacyRecordMap.create({ data: {
        tenant_id: a.tenantId, source_system: SOURCE_SYSTEM, source_table: "veiculos", source_key: sourceKey, source_key_normalized: sourceKey,
        target_model: "ImpoundProcess", target_id: paidProcessId, relation_type: "1:1", import_batch_id: batch.id,
      } });
      return tx.historicalRecord.create({ data: {
        tenant_id: a.tenantId, source_system: SOURCE_SYSTEM, source_table: "conferencia_evidencia", source_key: sourceKey,
        record_class: "historical", period_state: "open", payload_schema_version: "conferencia_evidencia@1", import_batch_id: batch.id,
        payload: oldPayload as unknown as Prisma.InputJsonValue, integrity_sha256: oldHash,
      } });
    });

    await repo.projectM03ConferenceEvidence(a.tenantId, { ...input, sources: paidSources });
    await repo.projectM03ConferenceEvidence(a.tenantId, { ...input, sources: paidSources });
    const upgraded = await withTenantRls(role.client, a.tenantId, (tx) => tx.historicalRecord.findUniqueOrThrow({ where: { id: oldSummary.id } }));
    assert.notEqual(upgraded.integrity_sha256, oldHash, "o resumo atualizado invalida o hash antigo");
    assert.deepEqual(upgraded.payload, { ...oldPayload, batchReceipt: { entryDay, billedThrough, dailyCount, settledAmount: "61.75" } });
  } finally {
    await role.drop();
    await admin.$disconnect();
  }
});
