import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { extractNdjsonTable } from "../scripts/legacy-import/extract.mjs";
import { loadLegacySnapshot } from "../scripts/legacy-import/load.mjs";
import type { AuthenticatedActor } from "../src/modules/core-saas/types/core-saas.types.js";
import type { LegacyImportBatchRunner, RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../src/modules/legacy-import/importers/m03.js";
import { LegacyImportService } from "../src/modules/legacy-import/legacy-import.service.js";

const actor: AuthenticatedActor = {
  tenantId: "synthetic-tenant",
  userId: "synthetic-operator",
  roles: ["tenant_admin"],
  permissions: ["legacy_import:run"],
  explicitPermissions: true,
};

const table = "itens_planilha_setor";
const columns = ["its_id", "its_valor", "its_valor_novo", "its_item"];
const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [inventoryTable, column, description, usage] = line.split(";");
    return { itemId: inventoryTable + "." + column, description, usage };
  });

function packageWithAmount(firstAmount: number | string) {
  const ndjson = [
    JSON.stringify({ $columns: columns }),
    JSON.stringify({ its_id: "synthetic-row-a", its_valor: firstAmount, its_valor_novo: "98.76", its_item: 12345 }),
    JSON.stringify({ its_id: "synthetic-row-b", its_valor: "41.23", its_valor_novo: "12.34", its_item: 23456 }),
  ].join("\n");
  const { rows } = extractNdjsonTable(ndjson, columns, table);
  const manifest = Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((source) => [
    source, source === table ? rows.length : 0,
  ]));
  return {
    tenantId: actor.tenantId,
    m03Projection: { inventory, rows: { [table]: rows }, manifest },
  };
}

function observeExecutor() {
  const writes: RunLegacyImportInput[] = [];
  const result = { accepted: true };
  const runner = { run: async (input: RunLegacyImportInput) => { writes.push(input); return result; } };
  const service = new LegacyImportService(runner as unknown as LegacyImportBatchRunner);
  return { service, writes, result };
}

test("M03 rehearsal returns only the exact aggregate from extracted NDJSON and does not delegate", async (t) => {
  const { service, writes } = observeExecutor();
  const run = t.mock.method(service, "run");
  const report = await loadLegacySnapshot(service, actor, packageWithAmount(41.23), undefined, { rehearsal: true });
  assert.deepEqual({ report, delegates: run.mock.callCount(), writes: writes.length }, {
    report: { blocksExtractionAcceptance: true, counts: [{ table, column: "its_valor", count: 1 }] },
    delegates: 0,
    writes: 0,
  });
});

test("M03 cutover rejects a JSON money number before delegation or writes", async (t) => {
  const { service, writes } = observeExecutor();
  const run = t.mock.method(service, "run");
  const outcome = await loadLegacySnapshot(service, actor, packageWithAmount(41.23)).then(
    (result) => ({ result }),
    (error: Error) => ({ reason: error.message }),
  );
  assert.deepEqual({ outcome, delegates: run.mock.callCount(), writes: writes.length }, {
    outcome: { reason: "legacy_m03_json_money_numbers" },
    delegates: 0,
    writes: 0,
  });
});

test("M03 cutover keeps the service authorization error before diagnosis", async () => {
  const { service, writes } = observeExecutor();
  const deniedActor = { ...actor, permissions: [] };
  const input = packageWithAmount(41.23);
  await assert.rejects(loadLegacySnapshot(service, deniedActor, input), { code: "platform_permission_required" });
  await assert.rejects(
    loadLegacySnapshot(service, deniedActor, input, undefined, { rehearsal: true }),
    { code: "platform_permission_required" },
  );
  assert.deepEqual(writes, []);
});

test("M03 cutover with text decimals delegates and uses the physical receipt", async (t) => {
  const { service, writes, result } = observeExecutor();
  const run = t.mock.method(service, "run");
  const input = {
    ...packageWithAmount("41.23"),
    m03ConferenceProjection: { sources: [{ source: "veiculos_itens", rows: [] }] },
  };
  const receiptPath = fileURLToPath(new URL("./fixtures/conference-evidence/receipt.json", import.meta.url));

  assert.deepEqual(await loadLegacySnapshot(service, actor, input, receiptPath, { rehearsal: true }), {
    blocksExtractionAcceptance: false,
    counts: [],
  });
  assert.equal(writes.length, 0);

  assert.equal(await loadLegacySnapshot(service, actor, input, receiptPath), result);
  assert.equal(run.mock.callCount(), 1);
  assert.equal(run.mock.calls[0].arguments[0], actor);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].m03Projection, input.m03Projection);
  assert.deepEqual(writes[0].m03ConferenceProjection?.sources[0].completeness, {
    source: "veiculos_itens",
    packageSha256: "a".repeat(64),
    fileSha256: "b".repeat(64),
    declaredRows: 1,
  });
});

test("legacy cutover without an M03 projection delegates the original input", async () => {
  const { service, writes, result } = observeExecutor();
  const input = { tenantId: actor.tenantId };
  assert.equal(await loadLegacySnapshot(service, actor, input), result);
  assert.equal(writes.length, 1);
  assert.equal(writes[0], input);
});
