// clcorte-2812 — conciliação do retrato composto: seca por padrão, gravada só a pedido, ao lado do que a carga já gravou.
// A comparação dos endereços volta com o retrato, sem segunda leitura.
import assert from "node:assert/strict";
import { test } from "node:test";

import { main, reconcileComposedSnapshot, type ReconcileRequest } from "../scripts/legacy-import/reconcile-snapshot.js";
import { assembleFinancialEvidence } from "../src/modules/legacy-import/financial-evidence.js";
import { evaluateFinancialCutover } from "../src/modules/legacy-import/financial-cutover-gate.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import { LEGACY_RECONCILIATION_M06_VERSION, type LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { CUTOVER_CONTEXT, cutoverEvidence, cutoverEvidenceFor } from "./helpers/m04-financial-cutover-evidence.js";

const tenantId = "11111111-1111-4111-8111-111111111111";
const actorUserId = "33333333-3333-4333-8333-333333333333";
const sha = "a".repeat(64);
const projection = {
  codes: [], historicalRecords: [], mapIntents: [], issues: [], structureOnlyTables: [],
  counters: { total: 0, projected: 0, held: 0, structureOnly: 0 }, sourceAccounting: [],
} as unknown as NonNullable<LegacyReconciliationSnapshot["geographicProjection"]>;
const address = { sourceTable: "cidades", sourceKey: "1", field: "cid_nome", sourceValue: "Origem", targetValue: "Origem" };

/** Só o banco é inventado; cada leitura e cada gravação confere a organização e o lote. */
function setup(rows = [address]) {
  const snapshot = { ...cutoverEvidence().snapshot, geographicProjection: projection } as LegacyReconciliationSnapshot;
  const calls = { geography: 0, save: 0 };
  class Repository extends InMemoryLegacyReconciliationRepository {
    private check(tenant: string, batch: string) { assert.deepEqual([tenant, batch], [tenantId, snapshot.batchId]); }
    async geographicComparisons(tenant: string, batch: string) { this.check(tenant, batch); calls.geography++; return rows; }
    async carriedParts(tenant: string, batch: string) { this.check(tenant, batch); return { geography: { records: 1, maps: 0, issues: 0, sha256: sha } }; }
    override async save(...[tenant, actor, report]: Parameters<InMemoryLegacyReconciliationRepository["save"]>) {
      this.check(tenant, report.batchId); calls.save++; return super.save(tenant, actor, report);
    }
  }
  const repository = new Repository();
  const request: ReconcileRequest = { tenantId, actorUserId, snapshot };
  return { snapshot, calls, repository, service: new LegacyReconciliationService(repository), request };
}

test("sem o pedido expresso nada é gravado; com ele, a linha nova fica ao lado da conciliação da carga", async () => {
  const { service, repository, snapshot, calls, request } = setup();
  await service.generate(tenantId, null, { batchId: snapshot.batchId, reportVersion: LEGACY_RECONCILIATION_M06_VERSION, tables: [], money: [], fiscal: [], media: [], parity: [] });
  const loaded = await repository.list(tenantId, snapshot.batchId);
  calls.save = 0;
  const dry = await reconcileComposedSnapshot(service, request, { record: false });
  assert.equal(dry.recorded, false);
  assert.equal(calls.save, 0);
  assert.deepEqual(await repository.list(tenantId, snapshot.batchId), loaded);

  const saved = await reconcileComposedSnapshot(service, request, { record: true });
  assert.deepEqual([saved.recorded, calls.save], [true, 1]);
  assert.deepEqual(saved.report, dry.report, "o ensaio mostra o mesmo relatório que grava");
  const rows = await repository.list(tenantId, snapshot.batchId);
  assert.deepEqual(rows.filter(({ report_version }) => report_version === LEGACY_RECONCILIATION_M06_VERSION), loaded, "o relatório da carga não muda");
  const added = rows.filter(({ report_version }) => report_version === saved.report.version);
  assert.ok(added.length > 0 && added.every((row) => row.generated_by === actorUserId && row.integrity_sha256 === saved.report.integritySha256));

  await reconcileComposedSnapshot(service, request, { record: true });
  assert.deepEqual(await repository.list(tenantId, snapshot.batchId), rows, "repetir o mesmo selo não duplica");
  const other = structuredClone(request) as { snapshot: { tables: { sourceTable: string }[] } } & ReconcileRequest;
  other.snapshot.tables[0]!.sourceTable = "outra_tabela";
  await assert.rejects(reconcileComposedSnapshot(service, other, { record: true }), { reason: "evidence_other_report_recorded" });
  assert.deepEqual(await repository.list(tenantId, snapshot.batchId), rows, "outro retrato não substitui o que está gravado");
});

test("a comparação dos endereços volta com o retrato, medida uma vez, e a evidência monta e abre o portão", async () => {
  const { service, calls, request, snapshot } = setup();
  const { report, snapshot: measured } = await reconcileComposedSnapshot(service, request, { record: true });
  assert.equal(calls.geography, 1, "uma só leitura dos endereços");
  assert.deepEqual(measured.geography, [address]);
  assert.equal(snapshot.geography, undefined, "o retrato recebido não muda");
  const { snapshot: _snapshot, reconciliationWitness: { batchId: _batch, integritySha256: _seal, ...witness }, ...sections } = cutoverEvidenceFor(measured);
  const parts = { ...sections, reconciliationWitness: witness };
  const stored = JSON.parse(JSON.stringify({ report, snapshot: measured })) as { report: typeof report; snapshot: LegacyReconciliationSnapshot };
  assert.throws(() => assembleFinancialEvidence(snapshot, stored.report, parts), { reason: "evidence_geography_missing" });
  const evidence = assembleFinancialEvidence(stored.snapshot, stored.report, parts);
  assert.deepEqual(evaluateFinancialCutover(evidence, CUTOVER_CONTEXT).blockers.filter((code) => /GEOGRAPHY|WITNESS|SHAPE/.test(code)), []);
});

test("endereço diferente sai como diferença no ensaio e no gravado, nunca some", async () => {
  const { service, request } = setup([{ ...address, targetValue: "Alterado" }]);
  for (const record of [false, true]) {
    const { report } = await reconcileComposedSnapshot(service, request, { record });
    assert.equal(report.status, "blocked");
    assert.ok(report.blockers.some(({ code }) => code === "GEOGRAPHY_FIELD_MISMATCH"));
  }
});

test("o comando recusa produção, banco de fora, pedido incompleto e uso errado antes de abrir o banco", async () => {
  const env = { DATABASE_URL: "postgresql://u:s@127.0.0.1:1/erp_ensaio" };
  await assert.rejects(main([], env), { reason: "reconcile_usage" });
  await assert.rejects(main(["--record", "pedido.json"], env), { reason: "reconcile_usage" });
  await assert.rejects(main(["pedido.json", "saida.json"], env), { reason: "reconcile_usage" });
  await assert.rejects(main(["pedido.json"], { ...env, NODE_ENV: "production" }), { reason: "evidence_production_forbidden" });
  await assert.rejects(main(["pedido.json"], { DATABASE_URL: "postgresql://u:s@banco.exemplo.com/erp" }), { reason: "evidence_database_not_disposable" });
  await assert.rejects(main(["nao-existe.json"], env), { reason: "evidence_request_unreadable" });
});
