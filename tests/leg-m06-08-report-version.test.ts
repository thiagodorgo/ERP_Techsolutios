import assert from "node:assert/strict";
import test from "node:test";

import { createCutoverReadinessVerifier } from "../src/modules/legacy-import/cutover-gates.js";
import type { CutoverOrigins } from "../src/modules/legacy-import/cutover-origins.js";
import { planLegacyGeography } from "../src/modules/legacy-import/importers/geographic.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import { InMemoryLegacyReconciliationRepository } from "../src/modules/legacy-import/reconciliation.repository.js";
import { LegacyReconciliationService } from "../src/modules/legacy-import/reconciliation.service.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { syntheticReconciliationSnapshot } from "./legacy-reconcile-test-support.js";

const primary = syntheticReconciliationSnapshot();
const m06Version = "legacy_reconciliation_m06@1";
const v1 = "legacy_reconciliation@1";
const v2 = "legacy_reconciliation@2";
const m06 = {
  ...primary,
  reportVersion: m06Version,
  tables: [{ sourceTable: "synthetic_auction", sourceKeys: ["sale"], preservedKeys: ["sale"], heldKeys: [], structureOnlyKeys: [] }],
  money: [],
  fiscal: [],
  media: [],
  parity: [],
} satisfies LegacyReconciliationSnapshot;
const blockedM06 = { ...m06, tables: [{ ...m06.tables[0]!, preservedKeys: [] }] };
const tenantId = "tenant-synthetic";
const actor = {
  tenantId, userId: "user-synthetic", roles: [], explicitPermissions: true,
  permissions: ["legacy_import:read", "legacy_import:read_reconciliation"] as const,
};
const scopes = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
const identity = {
  batch_ref: primary.batchId,
  snapshot_sha256: "a".repeat(64), manifest_sha256: "b".repeat(64),
  approved_head: "c".repeat(40), contract_version: "1", transformer_version: "1",
};

function verify(
  reconciliation: CutoverOrigins["reconciliation"],
  expectedReconciliationVersions?: CutoverOrigins["expectedReconciliationVersions"],
) {
  return createCutoverReadinessVerifier(async () => ({ identity, reconciliation, expectedReconciliationVersions }))({ stage: "T-7" });
}

test("T-M0608-VERSAO mantém os formatos e hashes históricos de @1 e @2", () => {
  const historical = reconcileLegacySnapshot(primary);
  const geographic = reconcileLegacySnapshot({ ...primary, geography: [] });
  assert.equal(historical.version, v1);
  assert.equal(Object.hasOwn(historical, "geography"), false);
  assert.equal(historical.integritySha256, "232482af8af154e965862b552b018961ed2e49f785f73e2141224c315a6285e9");
  assert.equal(geographic.version, v2);
  assert.deepEqual(geographic.geography, {});
  assert.equal(geographic.integritySha256, "17a00b1a949b8da98132162a84aa124fbccecc7813222dd83357dd72c1d73ddb");
});

test("T-M0608-VERSAO lê @1 e M06 no mesmo lote, com replay e bloqueio da versão M06", async () => {
  const repository = new InMemoryLegacyReconciliationRepository();
  const service = new LegacyReconciliationService(repository, scopes);
  const historical = await service.generate(tenantId, null, primary);
  const original = await repository.list(tenantId, primary.batchId);
  const report = await service.generate(tenantId, null, blockedM06);
  assert.equal(report.version, m06Version);
  assert.equal(Object.hasOwn(report, "geography"), false);
  const { reportVersion: _, ...withoutMarker } = blockedM06;
  assert.notEqual(report.integritySha256, reconcileLegacySnapshot(withoutMarker).integritySha256);
  const bothVersions = await repository.list(tenantId, primary.batchId);
  assert.equal(bothVersions.length, 10);
  assert.deepEqual(bothVersions.filter(({ report_version }) => report_version === v1), original);
  assert.deepEqual(await service.generate(tenantId, null, blockedM06), report);
  await assert.rejects(service.generate(tenantId, null, m06), /reconciliation_integrity_mismatch/);
  assert.deepEqual(await repository.list(tenantId, primary.batchId), bothVersions);

  const historicalRead = await service.get(actor, primary.batchId, v1);
  const m06Read = await service.get(actor, primary.batchId, m06Version);
  assert.equal(historicalRead.status, "ready");
  assert.equal(historicalRead.integritySha256, historical.integritySha256);
  assert.equal(m06Read.status, "blocked");
  assert.equal(m06Read.integritySha256, report.integritySha256);
  assert.deepEqual(Object.keys(m06Read.dimensions).sort(), ["counts", "fiscal", "media", "money", "parity"]);
  const combined = await service.get(actor, primary.batchId);
  assert.equal(combined.status, "blocked");
  assert.deepEqual(combined.reports, [historicalRead, m06Read].map(({ batchId: _, ...version }) => version));
});

test("T-M0608-VERSAO recusa o marcador M06 com geografia ou projeção geográfica", async () => {
  assert.throws(() => reconcileLegacySnapshot({ ...m06, geography: [] }), /invalid_reconciliation_input/);
  const geographicProjection = planLegacyGeography({
    sourceSystem: "synthetic", version: "1",
    cidades: [], cidadesIbge: [], ufAtendida: [], unidFed: [], tabelaServicos: [],
  });
  const repository = new InMemoryLegacyReconciliationRepository();
  const service = new LegacyReconciliationService(repository, scopes);
  await assert.rejects(service.generate(tenantId, null, { ...m06, geographicProjection }), /invalid_reconciliation_input/);
  assert.deepEqual(await repository.list(tenantId, primary.batchId), []);
});

test("T-M0608-VERSAO conserva o bloqueio de M06 nos portões do lote misto", async () => {
  const result = await verify([primary, blockedM06], [v1, m06Version]);
  assert.equal(result.gates.gate_03.passed, true);
  assert.equal(result.gates.gate_04.passed, true);
  assert.deepEqual(result.gates.gate_05, { passed: false, reason: "reconciliation_row_partition_invalid" });
});

test("T-M0608-JUNTO a leitura do lote bloqueia enquanto faltar o relatório M06", async () => {
  class CombinedRepository extends InMemoryLegacyReconciliationRepository {
    async readBatchReports(tenant: string, batchId: string) {
      return { rows: await this.list(tenant, batchId), expectedVersions: [v1, m06Version] };
    }
  }
  const service = new LegacyReconciliationService(new CombinedRepository(), scopes);
  const historical = await service.generate(tenantId, null, primary);
  const partial = await service.get(actor, primary.batchId);
  assert.equal(partial.status, "blocked");
  assert.equal(partial.integritySha256, historical.integritySha256);
  assert.equal((await service.get(actor, primary.batchId, v1)).status, "ready");

  await service.generate(tenantId, null, m06);
  const complete = await service.get(actor, primary.batchId);
  assert.equal(complete.status, "ready");
  assert.deepEqual(complete.reports?.map(({ version }) => version), [v1, m06Version]);
});

test("T-M0608-VERSAO calcula os totais públicos de @1 ou @2 com M06 em primeiro", async () => {
  for (const [snapshot, version] of [[primary, v1], [{ ...primary, geography: [] }, v2]] as const) {
    for (const expected of [undefined, [version, m06Version]] as const) {
      const { gates, summary } = await verify([m06, snapshot], expected);
      assert.equal(gates.gate_03.passed, true);
      assert.equal(gates.gate_04.passed, true);
      assert.equal(gates.gate_05.passed, true);
      assert.deepEqual(
        [summary?.source_count, summary?.target_count, summary?.held_count, summary?.structure_only_count],
        ["2", "1", "1", "0"],
      );
    }
  }
});

test("T-M0608-VERSAO exige o conjunto declarado nos três portões de reconciliação", async () => {
  const planned = [v1, m06Version] as const;
  for (const [snapshots, expected] of [
    [undefined, planned],
    [[primary], planned],
    [[primary, m06, { ...primary, geography: [] }], planned],
    [[primary, m06], [v1, v2]],
    [[primary, m06], [v1, m06Version, m06Version]],
  ] as const) {
    const { gates } = await verify(snapshots, expected);
    assert.deepEqual([gates.gate_03.passed, gates.gate_04.passed, gates.gate_05.passed], [false, false, false]);
  }
  const { gates } = await verify(primary);
  assert.deepEqual([gates.gate_03.passed, gates.gate_04.passed, gates.gate_05.passed], [true, true, true]);
});

test("T-M0608-VERSAO não usa M06 vazio como prova financeira ou fiscal", async () => {
  const { gates } = await verify([{ ...primary, money: [], fiscal: [] }, m06], [v1, m06Version]);
  assert.deepEqual(gates.gate_03, { passed: false, reason: "reconciliation_money_invalid" });
  assert.deepEqual(gates.gate_04, { passed: false, reason: "reconciliation_fiscal_invalid" });
  assert.equal(gates.gate_05.passed, true);
});
