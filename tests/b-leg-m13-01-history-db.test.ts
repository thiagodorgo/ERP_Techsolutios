import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { LEGACY_M04_PAIR_CLAIM_ACTOR_ID } from "../src/modules/legacy-import/importers/m04.import.js";
import { M04_FINANCIAL_REPORT_CONTRACT as contract } from "../src/modules/legacy-import/m04-financial-report.contract.js";
import { readUnconfirmedM04TitleIds } from "../src/modules/reports/report.history.repository.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

// B-LEG-M13-01 (01b) — o consumidor lê o gravador REAL do M04 sob papel NOSUPERUSER NOBYPASSRLS e
// devolve a pendência por vínculo nominal: uma ocorrência promovida entra uma vez, linha sem prova
// (versão divergente ou lote incompleto) continua pendente e nada vaza entre organizações.
const url = process.env.DATABASE_URL;

if (!url) {
  test("B-LEG-M13-01 histórico -db exige DATABASE_URL", { skip: "DATABASE_URL ausente" });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  process.env.LOG_LEVEL = "silent";

  const admin = createPrismaClient(url, { max: 2 });
  let ephemeralRole: EphemeralRole;
  let runtime: EphemeralRole["client"];

  test.before(async () => {
    ephemeralRole = await createEphemeralRole(admin, url, (connection) => createPrismaClient(connection, { max: 2 }));
    runtime = ephemeralRole.client;
  });

  const ids = {
    tenantA: randomUUID(), tenantB: randomUUID(),
    batchAComplete: randomUUID(), batchAIncomplete: randomUUID(), batchB: randomUUID(),
    titleA1: randomUUID(), titleA2: randomUUID(), titleA3: randomUUID(), titleA4: randomUUID(), titleB1: randomUUID(),
    launchA1: randomUUID(), launchB1: randomUUID(),
    recordA1Compatible: randomUUID(), recordA3Divergent: randomUUID(), recordB1: randomUUID(),
  };

  async function seed(): Promise<void> {
    await admin.tenant.createMany({ data: [
      { id: ids.tenantA, name: "Organização dos relatórios A", slug: `m1301h-a-${ids.tenantA}` },
      { id: ids.tenantB, name: "Organização dos relatórios B", slug: `m1301h-b-${ids.tenantB}` },
    ] });
    const completeCheckpoint = { complete: true, m04: { promoted: true } };
    const doneState = contract.doneState;
    await admin.legacyImportBatch.createMany({ data: [
      { id: ids.batchAComplete, tenant_id: ids.tenantA, started_at: new Date("2026-12-09T00:00:00Z"), source_snapshot: "sv", extractor_version: "e", transformer_version: "t", dictionary_version: "d", scope: "finance", dry_run: false, state: doneState, checkpoint: completeCheckpoint, finished_at: new Date("2026-12-10T00:00:00Z") },
      { id: ids.batchAIncomplete, tenant_id: ids.tenantA, source_snapshot: "sv", extractor_version: "e", transformer_version: "t", dictionary_version: "d", scope: "finance", dry_run: false, state: doneState, finished_at: null },
      { id: ids.batchB, tenant_id: ids.tenantB, started_at: new Date("2026-12-09T00:00:00Z"), source_snapshot: "sv", extractor_version: "e", transformer_version: "t", dictionary_version: "d", scope: "finance", dry_run: false, state: doneState, checkpoint: completeCheckpoint, finished_at: new Date("2026-12-10T00:00:00Z") },
    ] });
    const titleBase = { direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 100, currency: "BRL", issue_date: new Date("2026-11-01T00:00:00Z"), due_date: new Date("2026-11-30T00:00:00Z"), status: "open", competencia: "2026-11" };
    // O lançamento nasce antes do título: a FK composta não é adiável.
    await admin.financialTitleLaunch.createMany({ data: [
      { id: ids.launchA1, tenant_id: ids.tenantA, direction: "receivable", installments_count: 1, total_amount: 100, currency: "BRL", client_action_id: "m04:claim-a1", request_fingerprint: "0".repeat(64), created_by: LEGACY_M04_PAIR_CLAIM_ACTOR_ID },
      { id: ids.launchB1, tenant_id: ids.tenantB, direction: "receivable", installments_count: 1, total_amount: 100, currency: "BRL", client_action_id: "m04:claim-b1", request_fingerprint: "0".repeat(64), created_by: LEGACY_M04_PAIR_CLAIM_ACTOR_ID },
    ] });
    await admin.financialTitle.createMany({ data: [
      { id: ids.titleA1, tenant_id: ids.tenantA, launch_id: ids.launchA1, installment_number: 1, installment_total: 1, ...titleBase },
      { id: ids.titleA2, tenant_id: ids.tenantA, ...titleBase },
      { id: ids.titleA3, tenant_id: ids.tenantA, ...titleBase },
      { id: ids.titleA4, tenant_id: ids.tenantA, ...titleBase },
      { id: ids.titleB1, tenant_id: ids.tenantB, launch_id: ids.launchB1, installment_number: 1, installment_total: 1, ...titleBase },
    ] });
    const sourceTable = contract.archivePrefix + "contas";
    const sourceSystem = "m04-fin-synth";
    const map = (id: string, tenantId: string, batchId: string, targetModel: string, targetId: string, sourceKey: string, relationType: string) => ({
      id, tenant_id: tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: sourceKey,
      source_key_normalized: sourceKey, target_model: targetModel, target_id: targetId, relation_type: relationType,
      import_batch_id: batchId,
    });
    await admin.legacyRecordMap.createMany({ data: [
      map(randomUUID(), ids.tenantA, ids.batchAComplete, contract.titleModel, ids.titleA1, "ct-a1", "1:1"),
      map(randomUUID(), ids.tenantA, ids.batchAComplete, contract.archivedEvidenceModel, ids.recordA1Compatible, "ct-a1", "1:N"),
      map(randomUUID(), ids.tenantA, ids.batchAComplete, contract.titleModel, ids.titleA3, "ct-a3", "1:1"),
      map(randomUUID(), ids.tenantA, ids.batchAComplete, contract.archivedEvidenceModel, ids.recordA3Divergent, "ct-a3", "1:N"),
      map(randomUUID(), ids.tenantA, ids.batchAIncomplete, contract.titleModel, ids.titleA2, "ct-a2", "1:1"),
      map(randomUUID(), ids.tenantB, ids.batchB, contract.titleModel, ids.titleB1, "ct-b1", "1:1"),
      map(randomUUID(), ids.tenantB, ids.batchB, contract.archivedEvidenceModel, ids.recordB1, "ct-b1", "1:N"),
    ] });
    const record = (id: string, tenantId: string, batchId: string, sourceKey: string, version: string) => ({
      id, tenant_id: tenantId, source_system: sourceSystem, source_table: sourceTable, source_key: sourceKey,
      record_class: "historical", period_state: "open", payload: {}, payload_schema_version: version, import_batch_id: batchId,
    });
    await admin.historicalRecord.createMany({ data: [
      record(ids.recordA1Compatible, ids.tenantA, ids.batchAComplete, "ct-a1", contract.evidenceVersions.contas),
      record(ids.recordA3Divergent, ids.tenantA, ids.batchAComplete, "ct-a3", "m04_fin_contas@9"),
      record(ids.recordB1, ids.tenantB, ids.batchB, "ct-b1", contract.evidenceVersions.contas),
    ] });
  }

  test("T-19-db: consumidor sob RLS identifica a cópia nominal uma vez, mantém pendência e isola tenant", async () => {
    await seed();
    const posture = await admin.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
      `select rolsuper, rolbypassrls from pg_roles where rolname='${ephemeralRole.roleName}'`,
    );
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    const resultA = await withTenantRls(runtime, ids.tenantA, (tx) => readUnconfirmedM04TitleIds(tx, ids.tenantA));

    // Cópia nominal no vivo: o mesmo id (mapa 1:1 + lançamento m04) entra uma única vez.
    assert.equal(resultA.filter((id) => id === ids.titleA1).length, 1);
    // Linha pendente: versão divergente e lote incompleto permanecem fora do dinheiro.
    assert.ok(resultA.includes(ids.titleA2), "lote incompleto fica pendente");
    assert.ok(resultA.includes(ids.titleA3), "versão divergente fica pendente");
    // Título vivo não importado não é pendente do consumidor.
    assert.ok(!resultA.includes(ids.titleA4), "título vivo não importado não é pendente");
    // Isolamento: nada do tenant B.
    assert.ok(!resultA.includes(ids.titleB1), "não vaza título de outro tenant");

    const resultB = await withTenantRls(runtime, ids.tenantB, (tx) => readUnconfirmedM04TitleIds(tx, ids.tenantB));
    assert.deepEqual(resultB, [ids.titleB1]);
  });

  test.after(async () => { await ephemeralRole.drop(); await admin.$disconnect(); });
}