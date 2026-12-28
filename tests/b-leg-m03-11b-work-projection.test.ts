import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { composeM03Archive, composeM03CatalogWork, type M03ArchiveSource } from "../src/modules/legacy-import/importers/m03.import.js";
import * as tariffWork from "../src/modules/legacy-import/importers/m03.import.js";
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

function sectorPrice(id: string, sector: string, overrides: Record<string, string | null> = {}) {
  return {
    its_id: id, its_empresa: "1", its_setor: sector, its_item: "007", its_tipo_veiculo: "8",
    its_apagado: "N", its_tipo_cobranca: "Por Hora", its_valor: "19.37", its_valor_novo: "92.11",
    its_descricao: null, ...overrides,
  };
}

const tariffBranch = "d51ff84c-50ae-466c-896d-5d84b0c8139d";
const tariffYard = (key: string, sector: string) => ({
  pa_id: key, pa_empresa: "1", pa_setor: sector, pa_apagado: "N",
});
const approvedPeriod = { scope: "PUBLIC_AGREEMENT", validFrom: "2026-04-01", approvalRef: "synthetic-receipt" } as const;
const evidenceFor = (...keys: string[]) => new Map(keys.map((key) => [JSON.stringify(["1", key]), approvedPeriod]));
const categories = new Map([['["1","8"]', "CAR"], ['["1","9"]', "MOTORCYCLE"]] as const);

function planSectorPrices(
  rows: readonly ReturnType<typeof sectorPrice>[],
  yards: readonly ReturnType<typeof tariffYard>[],
  evidence: ReadonlyMap<string, { readonly scope: "PUBLIC_AGREEMENT"; readonly validFrom: string; readonly validTo?: string; readonly approvalRef: string }>,
  vehicleCategories: ReadonlyMap<string, string> = categories,
  branchByYard = new Map(yards.map((yard) => [yard.pa_id, tariffBranch])),
) {
  const archiveRows = {
    itens_planilha_setor: rows,
    auto_socorro_planilha: [Object.fromEntries([
      ...inventory.filter(({ itemId }) => itemId.startsWith("auto_socorro_planilha."))
        .map(({ itemId }) => [itemId.split(".")[1]!, null]),
      ["asp_id", "11"], ["asp_valor", "999.00"], ["asp_apagado", "N"],
    ])],
  };
  const archive = composeM03Archive("synthetic", {
    inventory, rows: archiveRows,
    manifest: Object.fromEntries(m03.M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
      table, table === "itens_planilha_setor" || table === "auto_socorro_planilha" ? archiveRows[table].length : 0,
    ])) as M03ArchiveSource["manifest"],
  }, new Map(), new Map(), { "1": tariffBranch });
  const work = tariffWork.composeM03TariffWork(archive, yards, { "1": tariffBranch }, { evidence, vehicleCategories });
  return work.rows.map((row) => [
    row.sourceKey, tariffWork.resolveM03Tariff(row, branchByYard),
  ] as const);
}

test("T-11B-02A projeta só its_valor decimal nos modos e categorias representáveis", () => {
  const rows = [
    sectorPrice("1", "5"), sectorPrice("2", "6"),
    sectorPrice("3", "5", { its_tipo_veiculo: "9", its_valor: "8.74", its_tipo_cobranca: "Por KM Rodado" }),
    sectorPrice("4", "6", { its_tipo_veiculo: "9", its_valor: "8.74", its_tipo_cobranca: "Por KM Rodado" }),
    sectorPrice("5", "5", { its_apagado: "S" }), sectorPrice("6", "5", { its_apagado: null }),
    sectorPrice("7", "5", { its_apagado: "?" }),
    sectorPrice("8", "5", { its_item: "008", its_tipo_cobranca: "Por Valor" }),
    sectorPrice("9", "5", { its_item: "009", its_valor: "0.00" }),
  ];
  const plans = planSectorPrices(rows, [tariffYard("50", "5"), tariffYard("60", "6")], evidenceFor(...rows.map((row) => row.its_id)));
  assert.deepEqual(plans.map(([key, result]) => [
    key, "field" in result ? result.field : [result.unitPrice, result.billingMode, result.vehicleCategory, result.itemKey],
  ]), [
    ["1", ["19.37", "HOURLY", "CAR", "007"]], ["2", ["19.37", "HOURLY", "CAR", "007"]],
    ["3", ["8.74", "DISTANCE", "MOTORCYCLE", "007"]], ["4", ["8.74", "DISTANCE", "MOTORCYCLE", "007"]],
    ["8", "unitPrice"], ["9", "unitPrice"],
  ]);
});

test("T-11B-02B retém órfão, divergência, ausência, retenção de par e vigência inválida", () => {
  const yards = [tariffYard("50", "5"), tariffYard("60", "6")];
  const a = sectorPrice("1", "5");
  const b = sectorPrice("2", "6");
  const evidence = evidenceFor("1", "2");
  const fields = (result: ReturnType<typeof planSectorPrices>) =>
    result.map(([, row]) => "field" in row ? row.field : "apta");
  assert.deepEqual(fields(planSectorPrices([a, b], yards, evidence)), ["apta", "apta"]);
  assert.deepEqual(fields(planSectorPrices([a, sectorPrice("2", "7")], yards, evidence)), ["branchId", "branchId"]);
  assert.deepEqual(fields(planSectorPrices([a, b, sectorPrice("3", "7")], yards, evidenceFor("1", "2", "3"))),
    ["apta", "apta", "branchId"]);
  assert.deepEqual(fields(planSectorPrices([a, sectorPrice("2", "6", { its_valor: "19.38" })], yards, evidence)), ["branchId", "branchId"]);
  assert.deepEqual(fields(planSectorPrices([a, sectorPrice("2", "6", { its_tipo_cobranca: "Unitária" })], yards, evidence)),
    ["branchId", "branchId"]);
  assert.deepEqual(fields(planSectorPrices([a], yards, evidence)), ["branchId"]);
  assert.deepEqual(fields(planSectorPrices([a, sectorPrice("2", "6", { its_valor: "0" })], yards, evidence)), ["branchId", "unitPrice"]);
  assert.deepEqual(fields(planSectorPrices([a, b], yards, new Map())), ["validFrom", "validFrom"]);
  assert.deepEqual(fields(planSectorPrices([a], [yards[0]!], new Map([
    ['["1","1"]', { ...approvedPeriod, validTo: "2026-03-31" }],
  ]))), ["validFrom"]);
  assert.deepEqual(fields(planSectorPrices([a], [yards[0]!], evidence, new Map())), ["vehicleCategory"]);
  const sameCategory = new Map([['["1","8"]', "CAR"], ['["1","9"]', "CAR"]]);
  assert.deepEqual(fields(planSectorPrices([a, sectorPrice("2", "5", {
    its_valor: "11.20", its_tipo_veiculo: "9",
  })], [yards[0]!], evidence, sameCategory)), ["branchId", "branchId"]);
  assert.deepEqual(fields(planSectorPrices([a], [yards[0]!, tariffYard("51", "5")], evidence, categories, new Map([
    ["50", tariffBranch], ["51", "ffe10400-a53a-4667-a960-b9ce94a3283b"],
  ]))), ["branchId"]);
});

test("T-11B-02B J1-11B-TAR-2 exige preço vigente de todos os tipos mapeados em cada setor", () => {
  const yards = [tariffYard("50", "5"), tariffYard("60", "6")];
  const type8 = [sectorPrice("1", "5"), sectorPrice("2", "6")];
  const type9 = [
    sectorPrice("3", "5", { its_tipo_veiculo: "9" }),
    sectorPrice("4", "6", { its_tipo_veiculo: "9" }),
  ];
  const sameCategory = new Map([['["1","8"]', "CAR"], ['["1","9"]', "CAR"]]);
  const evidence = evidenceFor("1", "2", "3", "4");
  assert.deepEqual(planSectorPrices(type8, yards, evidence, sameCategory), [
    ["1", { field: "unitPrice (empresa 1, setor 5, tipo 9, categoria CAR)" }],
    ["2", { field: "unitPrice (empresa 1, setor 5, tipo 9, categoria CAR)" }],
  ]);
  const holdFields = (rows: ReturnType<typeof planSectorPrices>) =>
    rows.map(([, result]) => "field" in result ? result.field : "apta");
  assert.deepEqual(holdFields(planSectorPrices([...type8, type9[0]!], yards, evidence, sameCategory)),
    Array(3).fill("unitPrice (empresa 1, setor 6, tipo 9, categoria CAR)"));

  const complete = [...type8, ...type9];
  assert.deepEqual(holdFields(planSectorPrices(complete, yards, evidence, sameCategory)), Array(4).fill("apta"));
  const differentPeriod = new Map<string, { scope: "PUBLIC_AGREEMENT"; validFrom: string; approvalRef: string }>(evidence);
  differentPeriod.set('["1","4"]', { ...approvedPeriod, validFrom: "2026-05-01" });
  assert.deepEqual(holdFields(planSectorPrices(complete, yards, differentPeriod, sameCategory)), Array(4).fill("branchId"));
});
