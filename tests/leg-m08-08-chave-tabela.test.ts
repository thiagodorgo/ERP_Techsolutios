// B-GRV-1034-CHAVE — a chave de origem é única na TABELA inteira, em qualquer empresa (A1 do j1034b, #1034),
// e awaitingOwnerDecision conta só a linha de conta_corrente sem outro destino (A4 do j1034b).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  applyLegacyM08People,
  type M08ProjectionTarget,
  type M08ProjectionTargetTx,
} from "../src/modules/legacy-import/importers/m08.import.js";
import { buildLegM0808Fixture } from "./helpers/leg-m08-08-fixture.js";

function inventoryRows() {
  return readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m08.csv", import.meta.url), "utf8")
    .trimEnd().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    });
}

// Alvo em memória que imita o alvo Prisma real: o archive volta cedo quando a chave já tem mapa
// (m08-prisma.target.ts:304-305) e cada runTable é uma transação que desfaz tudo se o trabalho lançar.
function realisticHarness() {
  const committed = { archives: [] as string[], holds: [] as string[], checkpoints: [] as Array<{ table: string; rowsRead: number; rowsWritten: number }> };
  const archiveMaps = new Set<string>();
  const target: M08ProjectionTarget = {
    async resolveBranchId(id) { return id; },
    async resolveYardId() { return null; },
    async resolveAuthorityUnitId() { return null; },
    async runTable(_table, _context, work) {
      const pending = { archives: [] as string[], maps: [] as string[], holds: [] as string[], checkpoints: [] as Array<{ table: string; rowsRead: number; rowsWritten: number }> };
      let party = 0;
      const tx: M08ProjectionTargetTx = {
        async resolveMap() { return null; },
        async putMap() {},
        async archive(record) {
          const key = `${record.sourceTable}#${record.sourceKey}`;
          if (archiveMaps.has(key) || pending.maps.includes(key)) return;
          pending.maps.push(key);
          pending.archives.push(`${key}@${record.branchId ?? "-"}`);
        },
        async hold(issue) { pending.holds.push(`${issue.sourceTable}:${issue.issueCode}`); },
        async recordCounterHold(issue) { pending.holds.push(`${issue.sourceTable}:${issue.issueCode}`); },
        async resolveProcessId() { return null; },
        async ensureParty() { party += 1; return { id: `party-${party}`, created: true }; },
        async ensurePartyDocument() { return { id: "document", created: true }; },
        async ensurePartyContact() { return { id: "contact", created: true }; },
        async ensurePartyKind() { return { id: "kind", created: true }; },
        async ensureProcessPartyRole() { return { id: "role", created: true }; },
        async checkpoint(input) { pending.checkpoints.push({ table: input.table, rowsRead: input.rowsRead, rowsWritten: input.rowsWritten }); },
      };
      const out = await work(tx);
      for (const key of pending.maps) archiveMaps.add(key);
      committed.archives.push(...pending.archives);
      committed.holds.push(...pending.holds);
      committed.checkpoints.push(...pending.checkpoints);
      return out;
    },
  };
  return { target, committed };
}

const notReconciled = (error: unknown) =>
  typeof error === "object" && error !== null && "reason" in error && error.reason === "legacy_import_rows_not_reconciled";

test("T-01 mesma chave em duas empresas da mesma tabela recusa a segunda particao", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP2"] });
  const [first, second] = fixture.rows.pessoas!;
  const harness = realisticHarness();
  await assert.rejects(
    applyLegacyM08People({
      sourceSystem: "patio_legacy", importBatchId: "batch-t-01", inventory: inventoryRows(),
      sourceOrganizationMap: { EMP1: "branch-1", EMP2: "branch-2" },
      rows: { pessoas: [first!, { ...second!, pe_id: first!.pe_id }] },
      target: harness.target,
    }),
    notReconciled,
  );
  assert.deepEqual(harness.committed.checkpoints, [{ table: "pessoas", rowsRead: 1, rowsWritten: 1 }]);
  assert.deepEqual(harness.committed.archives, [`pessoas#${String(first!.pe_id)}@branch-1`]);
  const written = harness.committed.checkpoints.reduce((total, checkpoint) => total + checkpoint.rowsWritten, 0);
  assert.equal(written, harness.committed.archives.length);
});

test("T-03 mesma chave entre linha sem empresa e uma empresa tambem recusa", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1"] });
  const row = fixture.rows.pessoas![0]!;
  const harness = realisticHarness();
  await assert.rejects(
    applyLegacyM08People({
      sourceSystem: "patio_legacy", importBatchId: "batch-t-03", inventory: inventoryRows(),
      sourceOrganizationMap: { EMP1: "branch-1" },
      rows: { pessoas: [row, { ...row, pe_empresa: "" }] },
      target: harness.target,
    }),
    notReconciled,
  );
  assert.equal(harness.committed.checkpoints.length, 1);
  assert.equal(harness.committed.archives.length, 1);
});

test("T-04 a unicidade e por tabela: mesma chave em tabelas diferentes e chaves distintas entre empresas fecham", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP2", "EMP3"] });
  const harness = realisticHarness();
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy", importBatchId: "batch-t-04", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1", EMP2: "branch-2", EMP3: "branch-3" },
    rows: {
      pessoas: fixture.rows.pessoas!.map((row, index) => ({ ...row, pe_id: `40${index}` })),
      motoristas: [{ ...fixture.rows.motoristas![0]!, mt_id: "400" }],
    },
    target: harness.target,
  });
  assert.deepEqual(result.reconciliation, { rowsRead: 4, accounted: 4, closed: true });
  assert.equal(harness.committed.archives.filter((entry) => entry.startsWith("pessoas#")).length, 3);
});

test("T-05 conta corrente de empresa sem de-para fica so no ORPHAN_PARENT, fora de awaitingOwnerDecision", async () => {
  const fixture = buildLegM0808Fixture({ organizations: ["EMP1", "EMP9"] });
  const harness = realisticHarness();
  const result = await applyLegacyM08People({
    sourceSystem: "patio_legacy", importBatchId: "batch-t-05", inventory: inventoryRows(),
    sourceOrganizationMap: { EMP1: "branch-1" },
    rows: { conta_corrente: fixture.rows.conta_corrente },
    target: harness.target,
  });
  assert.equal(result.awaitingOwnerDecision, 1);
  assert.deepEqual(harness.committed.holds, ["conta_corrente:ORPHAN_PARENT"]);
  assert.equal(result.byOrganization.EMP9?.byReason.ORPHAN_PARENT, 1);
  assert.deepEqual(result.reconciliation, { rowsRead: 2, accounted: 2, closed: true });
});

test("T-06 reconciliacao.md diz que a chave e unica na tabela inteira", () => {
  const document = readFileSync(new URL("../docs/migracao-legado/reconciliacao.md", import.meta.url), "utf8");
  assert.match(document, /A chave de origem é única na tabela inteira, em qualquer empresa/);
  assert.match(document, /linha de `conta_corrente` sem outro destino/);
});
