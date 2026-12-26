import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { M10_PARITY_CATALOG } from "../src/modules/legacy-import/reconciliation-m10-parity.catalog.js";

test("T-R-14: cada coluna lida pelos extratores M09 tem uma classificação", () => {
  const source = readFileSync(new URL("../src/modules/legacy-import/importers/m09.ts", import.meta.url), "utf8");
  const tables: Record<string, string> = {
    ProviderVehicles: "reboques",
    ProviderVehicleAuthorizations: "veiculos_autorizados",
    TowDrivers: "motoristas",
    AuthorityCredentials: "autoridades",
    RemovalCalls: "atendimento",
    VeiculoCallFields: "veiculos",
    SeguradoraRows: "atendimento_seguradora",
  };
  const units: Record<string, string> = { st: "setores", de: "delegacias", uop: "uop" };
  const expected = new Set<string>();
  for (const block of source.split("export function ").slice(1)) {
    const extractor = /^planLegacy(\w+)\(/.exec(block)?.[1];
    if (!extractor) continue;
    for (const [, column] of block.matchAll(/\brow\.([a-z_]+)\b/g)) {
      const table = extractor === "AuthorityUnits" ? units[column.split("_")[0]] : tables[extractor];
      assert.ok(table, `Extrator ou prefixo sem classificação: ${extractor}.${column}`);
      expected.add(`${table}.${column}`);
    }
  }

  const actual = new Set<string>();
  for (const entry of M10_PARITY_CATALOG) {
    for (const column of entry.sourceColumns) {
      const pair = `${entry.sourceTable}.${column}`;
      assert.equal(actual.has(pair), false, `Classificação duplicada: ${pair}`);
      actual.add(pair);
    }
    if (entry.klass === "not_applicable" || entry.klass === "gate_only") {
      assert.ok(["gate_only", "owner_without_projection", "archive_only"].includes(entry.reasonCode));
    } else if (entry.klass !== "source_key") {
      assert.ok(entry.targetModel && entry.targetColumn && entry.normalizer);
    }
  }
  assert.deepEqual(actual, expected);
  console.log(`# m09_pairs=${expected.size}`);
});
