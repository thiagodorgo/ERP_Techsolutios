// clcorte-2812 — leituras novas da volta depois de abrir, sob o isolamento da organização em PostgreSQL.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { readCarriedParts } from "../src/modules/legacy-import/carried-parts.js";
import { legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import { legacyReconciliationIntegrity, reconcileLegacySnapshot, reconcileM04Money } from "../src/modules/legacy-import/reconciliation.engine.js";
import { PrismaLegacyReconciliationRepository, saveLegacyReconciliationTx } from "../src/modules/legacy-import/reconciliation-prisma.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { withPrismaReconciliation } from "../src/modules/legacy-import/rollback-fact-sources.js";
import type { ResolveAfterOpenRollbackSources } from "../src/modules/legacy-import/rollback-prisma.repository.js";
import { planAfterOpenCapture } from "../src/modules/legacy-import/rollback.service.js";

const T0 = "2027-01-03T00:00:00.000Z";
const before = new Date("2026-12-20T12:00:00.000Z");
const after = new Date("2027-01-03T12:00:00.000Z");

test("resumo do que a carga levou e abatimento da abertura, lidos do banco por organização e lote", { timeout: 300_000 }, async (t) => {
  assert.ok(process.env.DATABASE_URL, "Exige o PostgreSQL migrado do backend-postgres");
  const db = createPrismaClient(process.env.DATABASE_URL);
  t.after(() => db.$disconnect());
  const [tenantId, otherTenantId, batchId, otherBatchId, foreignBatchId] = Array.from({ length: 5 }, () => randomUUID()) as [string, string, string, string, string];
  for (const id of [tenantId, otherTenantId]) await db.tenant.create({ data: { id, name: "Organização de ensaio", slug: id } });
  for (const [id, tenant] of [[batchId, tenantId], [otherBatchId, tenantId], [foreignBatchId, otherTenantId]] as const) {
    await db.legacyImportBatch.create({ data: {
      id, tenant_id: tenant, source_snapshot: "synthetic", extractor_version: "v1", transformer_version: "v2", dictionary_version: id, scope: "archive", state: "done",
    } });
  }
  const seed = (tenant: string, batch: string, mark: string) => withTenantRls(db, tenant, async (tx) => {
    const record = { tenant_id: tenant, import_batch_id: batch, source_system: "antigo", period_state: "closed", payload_schema_version: "fixture@1" };
    await tx.historicalRecord.createMany({ data: [
      { ...record, source_table: "cidades", source_key: `7-${mark}`, record_class: "historical", payload: { cid_nome: "RECIFE" } },
      { ...record, source_table: "m10_pagamentos", source_key: `t-${mark}`, record_class: "test", payload: { pag_pago: "1.00" } },
    ] });
    const code = await tx.geographicCode.create({ data: { tenant_id: tenant, kind: "MUNICIPIO", code: "2611606", name: "Recife", uf: "PE", version: `v-${mark}` } });
    await tx.legacyRecordMap.create({ data: {
      tenant_id: tenant, import_batch_id: batch, source_system: "antigo", source_table: "cidades", source_key: `7-${mark}`, source_key_normalized: `7-${mark}`,
      target_model: "GeographicCode", target_id: code.id, relation_type: "1:1",
    } });
    const piece = { tenant_id: tenant, import_batch_id: batch, source_system: "antigo", source_table: "fotos", source_column: "arquivo", piece_role: "photo", kind: "photo" };
    await tx.historicalAttachment.createMany({ data: [
      { ...piece, source_key: `1-${mark}`, status: "stored", storage_provider: "local", storage_key: `ensaio/${tenant}/${batch}/1`, checksum_sha256: "a".repeat(64), size_bytes: 10n, integrity_verified_at: before, created_at: before },
      { ...piece, source_key: `2-${mark}`, status: "missing", created_at: before },
    ] });
    return code.id;
  });
  const codeId = await seed(tenantId, batchId, "a");
  await seed(tenantId, otherBatchId, "b");
  await seed(otherTenantId, foreignBatchId, "c");

  const all = ["media", "geography", "testRows"] as const;
  const read = (tenant: string, batch: string, opening?: Date) =>
    withTenantRls(db, tenant, (tx) => readCarriedParts(tx, { tenantId: tenant, importBatchId: batch }, all, opening));
  const counts = ({ media, geography, testRows }: Awaited<ReturnType<typeof read>>) =>
    [media?.references, media?.objects, geography?.records, geography?.maps, geography?.issues, testRows?.count];
  const loaded = await read(tenantId, batchId);
  assert.deepEqual(counts(loaded), [2, 1, 1, 1, 0, 1]);
  assert.deepEqual(counts(await read(tenantId, foreignBatchId)), [0, 0, 0, 0, 0, 0], "lote de outra organização não é lido");
  assert.deepEqual(await read(tenantId, batchId, new Date(T0)), loaded, "nada mudou: a releitura é igual à carga");

  const amounts = { calculatedCents: "100", chargedCents: "100", paidCents: "100", refundedCents: "0", netCents: "100", balanceCents: "0" };
  const report = await new LegacyReconciliationService(new PrismaLegacyReconciliationRepository(db)).generate(tenantId, null, {
    batchId: otherBatchId, tables: [], fiscal: [], parity: [], geography: [],
    media: [{ referenceKey: "f1", objectPresent: true, requiredForCutover: false }, { referenceKey: "f2", objectPresent: false, requiredForCutover: false }],
    money: [{ settlementKey: "t", recordClass: "test", group: { process: "p", account: "a", month: "2026-11", beneficiary: "b" }, source: amounts, target: amounts }],
  });
  assert.deepEqual(report.counts.carried, await read(tenantId, otherBatchId), "a carga grava o que o banco mostra");

  // Recebida depois de abrir: conta como era na abertura. Conteúdo mudado, endereço religado e linha de teste mudada aparecem.
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.historicalAttachment.updateMany({ where: { tenant_id: tenantId, source_key: "2-a" },
      data: { status: "stored", storage_provider: "local", storage_key: `ensaio/${tenantId}/${batchId}/2`, checksum_sha256: "b".repeat(64), size_bytes: 5n, integrity_verified_at: after } });
  });
  assert.deepEqual(await read(tenantId, batchId, new Date(T0)), loaded);
  await withTenantRls(db, tenantId, async (tx) => {
    await tx.historicalAttachment.updateMany({ where: { tenant_id: tenantId, source_key: "1-a" }, data: { checksum_sha256: "c".repeat(64) } });
    await tx.legacyRecordMap.updateMany({ where: { tenant_id: tenantId, target_id: codeId }, data: { target_id: randomUUID() } });
    await tx.historicalRecord.updateMany({ where: { tenant_id: tenantId, source_key: "t-a" }, data: { payload: { pag_pago: "1.01" } } });
  });
  const changed = await read(tenantId, batchId, new Date(T0));
  for (const part of all) assert.notEqual(changed[part]?.sha256, loaded[part]?.sha256, part);

  // Título quitado com abatimento na carga e desfeito depois de abrir: o grupo volta à situação da abertura.
  const userId = (await db.user.create({ data: { tenant_id: tenantId, name: "Pessoa de ensaio", email: `${randomUUID()}@example.invalid`, status: "active" } })).id;
  const accountId = (await db.financialAccount.create({ data: { tenant_id: tenantId, name: `Conta ${randomUUID()}` } })).id;
  const entry = async (id: string, over: object) => db.financialEntry.create({ data: {
    id, tenant_id: tenantId, account_id: accountId, direction: "in", amount: "90.00", payment_method: "cash", competencia: "2026-11", ...over,
  } });
  const [titleId, settledId, reversalId] = [randomUUID(), randomUUID(), randomUUID()];
  await db.financialTitle.create({ data: {
    id: titleId, tenant_id: tenantId, account_id: accountId, direction: "receivable", party_type: "other", party_name: "Parte de ensaio",
    amount: "100.00", due_date: before, competencia: "2026-11", status: "open",
  } });
  await entry(settledId, { title_id: titleId, created_at: before });
  await entry(reversalId, { direction: "out", reversal_of: settledId, created_at: after });
  const abatement = { tenant_id: tenantId, title_id: titleId, amount: "10.00", reason: "ensaio", created_by: userId };
  const given = await db.financialTitleAbatement.create({ data: { ...abatement, settlement_entry_id: settledId, created_at: before } });
  await db.financialTitleAbatement.create({ data: { ...abatement, settlement_entry_id: reversalId, reverses_abatement_id: given.id, created_at: after } });
  const moneyBatchId = randomUUID();
  await db.legacyImportBatch.create({ data: {
    id: moneyBatchId, tenant_id: tenantId, source_snapshot: "synthetic", extractor_version: "v1", transformer_version: "v2", dictionary_version: "dinheiro", scope: "archive", state: "done",
  } });
  const effects = (["obligation", "settlement"] as const).map((effect) => ({
    origin: legacyM04RowOrigin("contas", "c1", "antigo"), effect, account: accountId, month: "2026-11", status: "paid" as const, currency: "BRL",
    cents: effect === "obligation" ? "10000" : "9000",
  }));
  const money = reconcileM04Money(effects, effects);
  const census = { version: "m04_census_parity@1", status: "ready", fields: [], entries: [] };
  const integrity = legacyReconciliationIntegrity({ version: "m04_reconciliation@1", status: "ready", census, money });
  const scope = { tenantId, importBatchId: moneyBatchId, rollbackId: "volta_1" };
  const measured = await withTenantRls(db, tenantId, async (tx) => {
    for (const [target_model, target_id] of [["FinancialTitle", titleId], ["FinancialEntry", settledId]] as const) {
      await tx.legacyRecordMap.create({ data: {
        tenant_id: tenantId, import_batch_id: moneyBatchId, source_system: "antigo", source_table: "contas", source_key: "c1", source_key_normalized: "c1",
        target_model, target_id, relation_type: "1:1",
      } });
    }
    await saveLegacyReconciliationTx(tx, tenantId, null, reconcileLegacySnapshot({ batchId: moneyBatchId, tables: [], money: [], fiscal: [], media: [], parity: [] }));
    await tx.legacyReconciliationResult.createMany({ data: ["money", "parity"].map((dimension) => ({
      tenant_id: tenantId, import_batch_id: moneyBatchId, report_version: "m04_reconciliation@1", dimension, status: "ready",
      result: { data: dimension === "money" ? money : census, blockers: [] } as never, integrity_sha256: integrity,
    })) });
    await tx.$executeRaw`
      INSERT INTO public.legacy_cutover_states
        (tenant_id, import_batch_id, batch_ref, snapshot_sha256, manifest_sha256, approved_head,
         contract_version, transformer_version, is_current, t0, phase, operational_mode, policy_version)
      VALUES (${tenantId}::uuid, ${moneyBatchId}::uuid, 'synthetic-batch', ${"a".repeat(64)}, ${"b".repeat(64)}, ${"c".repeat(40)},
              'v1', 'v2', true, ${T0}, 'AFTER_OPEN', 'OPEN', 2)
    `;
    const base = { async readFacts() { return []; }, async readReconciliation() { return undefined; } };
    const sources = withPrismaReconciliation((() => base) as unknown as ResolveAfterOpenRollbackSources)(tx, scope, userId);
    return sources.measureReconciliation!(planAfterOpenCapture(scope, T0, []));
  });
  assert.ok(measured);
  assert.deepEqual(reconcileLegacySnapshot(measured).blockers, []);
});
