import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { composeM03Archive, composeM03CatalogWork, type M03ArchiveSource } from "../src/modules/legacy-import/importers/m03.import.js";
import * as m03 from "../src/modules/legacy-import/importers/m03.js";

const open = { periodState: "open", issues: [] } as const;
const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [table, column, description, usage] = line.split(";");
    return { itemId: table + "." + column, description, usage };
  });

test("T-11B-01 composed catalog rows use the deletion mark and preserve the exact origin", () => {
  const rows = {
    itens_planilha: [
      { it_id: "00|7", it_descricao: "Item ativo", it_apagado: "N" },
      { it_id: "008", it_descricao: "Item excluído", it_apagado: "S" },
      { it_id: "009", it_descricao: "Item sem marca", it_apagado: null },
      { it_id: "010", it_descricao: "Item de marca desconhecida", it_apagado: "?" },
      { it_id: "011", it_descricao: ["4111", "1111", "1111", "1111"].join(""), it_apagado: "N" },
    ],
    veiculos_custo: [{ vc_id: "012" }],
  } satisfies M03ArchiveSource["rows"];
  const archive = composeM03Archive("synthetic", {
    rows: {
      ...rows,
      veiculos_custo: rows.veiculos_custo.map((row) => ({
        ...Object.fromEntries(inventory.filter(({ itemId }) => itemId.startsWith("veiculos_custo."))
          .map(({ itemId }) => [itemId.split(".")[1], null])),
        ...row,
      })),
    },
    inventory,
    manifest: Object.fromEntries(m03.M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
      table, table === "itens_planilha" || table === "veiculos_custo" ? rows[table].length : 0,
    ])) as M03ArchiveSource["manifest"],
  }, new Map(), new Map(), {});
  const classified = archive.map(({ record, issues }) => [
    record.sourceKey,
    record.periodState,
    m03.classifyM03WorkRow({ ...record, sourceTable: record.sourceTable as m03.M03SourceTable, issues }),
  ]);
  assert.deepEqual(classified, [
    ["00%7C7", "undetermined", "catalog"],
    ["008", "undetermined", "archive"],
    ["009", "undetermined", "archive"],
    ["010", "undetermined", "archive"],
    ["011", "undetermined", "hold"],
    ["012", "historical", "archive"],
  ]);
  const work = composeM03CatalogWork(archive, new Map([
    ["00|7", { category: "Apoio" }],
    ["00%7C7", { category: "Outra categoria" }],
  ]));
  assert.deepEqual(work.map((row) => [row.sourceKey, row.criteria?.category]), [["00|7", "Apoio"]]);
});

test("T-11B-02 provider cost and legacy split never become owner charge or active split", () => {
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_adicional" }), "charge");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_custo" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma_pessoa" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma_valores" }), "archive");

  const removed = { severity: "info", issueCode: "CREDENTIAL_REMOVED" } as const;
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "plataforma", issues: [removed] }), "removed-secret");
  assert.equal(m03.classifyM03WorkRow({
    ...open,
    sourceTable: "plataforma_valores",
    issues: [{ severity: "review", issueCode: "UNKNOWN_CODE" }],
  }), "hold");
});

test("T-11B-03 closed and held M03 rows never create operational charges", () => {
  const blocking = { severity: "blocking", issueCode: "MONEY_UNEXPLAINED" } as const;
  const charge = { ...open, sourceTable: "veiculos_adicional" } as const;
  assert.equal(m03.classifyM03WorkRow(charge), "charge");
  assert.equal(m03.classifyM03WorkRow({ ...charge, periodState: "closed" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...charge, issues: [blocking] }), "hold");
  assert.equal(m03.classifyM03WorkRow({
    ...charge,
    periodState: "closed",
    issues: [{ severity: "info", issueCode: "CREDENTIAL_REMOVED" }, blocking],
  }), "hold");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_custo", issues: [blocking] }), "hold");
});

test("F11b open rows follow the source matrix and leave payments and vehicle mappings in the archive", () => {
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "auto_socorro_planilha" }), "tariff");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "itens_planilha_setor" }), "tariff");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "patios_planilha" }), "tariff-scope");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_itens" }), "ledger");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "conta_corrente" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "contas" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "tipo_veiculo" }), "archive");
});
