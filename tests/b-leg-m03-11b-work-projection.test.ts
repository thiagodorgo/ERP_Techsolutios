import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { LegacyImportBatch } from "@prisma/client";

import { composeM03Archive, composeM03CatalogWork, type M03ArchiveSource } from "../src/modules/legacy-import/importers/m03.import.js";
import * as tariffWork from "../src/modules/legacy-import/importers/m03.import.js";
import * as m03 from "../src/modules/legacy-import/importers/m03.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import type { LegacyImportRepository } from "../src/modules/legacy-import/legacy-import.types.js";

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
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_adicional" }), "archive");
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

test("T-11B-03 M03 ledger projection requires an open period without blocking issues", () => {
  const blocking = { severity: "blocking", issueCode: "MONEY_UNEXPLAINED" } as const;
  const ledger = { ...open, sourceTable: "veiculos_itens" } as const;
  assert.equal(m03.classifyM03WorkRow(ledger), "ledger");
  assert.equal(m03.classifyM03WorkRow({ ...ledger, periodState: "closed" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...ledger, issues: [blocking] }), "hold");
  assert.equal(m03.classifyM03WorkRow({
    ...ledger,
    periodState: "closed",
    issues: [{ severity: "info", issueCode: "CREDENTIAL_REMOVED" }, blocking],
  }), "hold");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_custo", issues: [blocking] }), "hold");
});

test("T-11B-AVISO third-party debt notice stays in the archive with exact cents", () => {
  const sourceTable = "veiculos_adicional";
  const archive = composeM03Archive("synthetic", {
    rows: {
      [sourceTable]: [{ vea_id: "017", vea_pendencias: "S", vea_val_pendencias: "1234.57" }],
    },
    inventory,
    manifest: Object.fromEntries(m03.M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
      table, table === sourceTable ? 1 : 0,
    ])) as M03ArchiveSource["manifest"],
  }, new Map(), new Map(), {});

  assert.equal(archive.length, 1);
  const { record, issues } = archive[0];
  assert.equal(record.sourceTable, sourceTable);
  assert.equal(record.payload.vea_pendencias, "S");
  assert.equal(record.payload.vea_val_pendencias, "123457");
  assert.deepEqual(issues, []);

  const notice = { ...open, sourceTable, payload: record.payload };
  assert.equal(m03.classifyM03WorkRow(notice), "archive");
  assert.equal(m03.classifyM03WorkRow({
    ...notice,
    issues: [{ severity: "blocking", issueCode: "MONEY_UNEXPLAINED" }],
  }), "hold");
  assert.equal(m03.classifyM03WorkRow({
    ...notice,
    issues: [{ severity: "info", issueCode: "CREDENTIAL_REMOVED" }],
  }), "removed-secret");
});

test("F11b open rows follow the source matrix and leave payments and vehicle mappings in the archive", () => {
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "patios_planilha" }), "tariff-scope");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos_itens" }), "ledger");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "conta_corrente" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "contas" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "veiculos" }), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...open, sourceTable: "tipo_veiculo" }), "archive");
});

test("T-11B-02A só a origem com marca viva do setor pode virar tarifa, inclusive em período aberto", () => {
  assert.equal(m03.classifyM03WorkRow({
    ...open, sourceTable: "auto_socorro_planilha", payload: { asp_apagado: "N" },
  }), "archive");
  const sectorPrice = { ...open, sourceTable: "itens_planilha_setor" } as const;
  for (const mark of ["S", null, "desconhecida"] as const) {
    assert.equal(m03.classifyM03WorkRow({ ...sectorPrice, payload: { its_apagado: mark } }), "archive");
  }
  assert.equal(m03.classifyM03WorkRow(sectorPrice), "archive");
  assert.equal(m03.classifyM03WorkRow({ ...sectorPrice, payload: { its_apagado: "N" } }), "tariff");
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

function tariffResumeInput() {
  const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
    .trim().split(/\r?\n/).slice(1).map((line) => {
      const fields = line.split(";");
      return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
    }));
  const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({ name, keyColumns: [], rows: [] }));
  const patios = [tariffYard("50", "5"), tariffYard("60", "6")];
  return {
    tenantId: "285a9076-88bf-48c5-9716-a41fd4767797", sourceSystem: "patio_legacy", sourceSnapshot: "tariff-resume",
    extractorVersion: "test", transformerVersion: "test", dictionaryVersion: "test", scope: "archive",
    columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
    sourceOrganizationMapVersion: "test", sourceOrganizationMap: { "1": tariffBranch },
    branchProjection: { sectorRows: [], uopRows: [] },
    m03Projection: {
      inventory, rows: {
        itens_planilha: [{ it_id: "007", it_descricao: "Apoio", it_apagado: "N" }],
        itens_planilha_setor: [sectorPrice("1", "5"), sectorPrice("2", "6")],
      },
      catalogCriteria: new Map<string, tariffWork.M03CatalogCriteria>([["007", {
        category: "Apoio", serviceType: "outro", pricingMode: "on_estimate", isVehicleService: false,
      }]]),
      manifest: Object.fromEntries(m03.M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
        table, table === "itens_planilha_setor" ? 2 : Number(table === "itens_planilha"),
      ])) as M03ArchiveSource["manifest"],
      tariffCriteria: {
        vehicleCategories: new Map<string, string>(categories),
        evidence: new Map<string, tariffWork.M03TariffEvidence>(evidenceFor("1", "2")),
        yardSnapshot: { declaredRows: patios.length, rows: patios },
      },
    },
  } satisfies RunLegacyImportInput;
}

function tariffResumeHarness(input: ReturnType<typeof tariffResumeInput>, stopAfterFirstTariff = false) {
  const writes: string[] = [];
  const results: [string, ReturnType<typeof tariffWork.resolveM03Tariff>][] = [];
  const interruption = new Error("interrupção sintética após a primeira tarifa");
  let batch: LegacyImportBatch = {
    id: "tariff-resume", tenant_id: input.tenantId, source_snapshot: input.sourceSnapshot,
    extractor_version: input.extractorVersion, transformer_version: input.transformerVersion,
    dictionary_version: input.dictionaryVersion, scope: input.scope, dry_run: false, state: "planned",
    source_organization_map_version: input.sourceOrganizationMapVersion, target_yard_legacy_id: null,
    checkpoint: { nextTableIndex: input.tables.length }, rows_read: 0n, rows_written: 0n, rows_held: 0n,
    rows_skipped_structure_only: 0n, started_at: null, finished_at: null, operator_id: null,
    created_by: null, updated_by: null, created_at: new Date(0), updated_at: new Date(0),
  };
  const yardBranches = new Map(input.m03Projection.tariffCriteria.yardSnapshot.rows.map(({ pa_id }) => [pa_id, tariffBranch]));
  const save = (operation: string, checkpoint: LegacyImportBatch["checkpoint"]) => {
    writes.push(operation);
    batch = { ...batch, checkpoint };
    return batch;
  };
  const repository: LegacyImportRepository = {
    createBatch: async () => save("createBatch", batch.checkpoint),
    findBatch: async () => batch,
    acquireLeaseForBatch: async () => {
      writes.push("acquireLeaseForBatch");
      return { batchId: batch.id, ownerToken: "test", generation: 1n };
    },
    listTenantBranches: async (_tenantId, ids) => ids.map((id) => ({ id, kind: "FILIAL", status: "active" })),
    readLegacyImportBranchBinding: async () => null,
    countOpenBlockingIssues: async () => 0,
    listRecordMapsBySource: async () => [],
    listRecordMapsByNormalizedSource: async () => [],
    putRecordMap: async () => { throw new Error("unexpected putRecordMap"); },
    persistDictionaryEntry: async () => { throw new Error("unexpected persistDictionaryEntry"); },
    commitTable: async () => { throw new Error("unexpected commitTable"); },
    projectBranches: async () => { writes.push("projectBranches"); },
    projectM03Archive: async (_tenantId, { identity, page, complete }) => {
      const totals = { read: page.length, written: page.length, held: 0, structureOnly: 0, work: page.length };
      const last = page.at(-1)!.record;
      return save("projectM03Archive", { nextTableIndex: input.tables.length, m03: {
        identity, table: last.sourceTable, lastKey: last.sourceKey, complete, totals, byTable: { [last.sourceTable]: totals },
      } });
    },
    projectM03Work: async (_tenantId, request) => {
      if (request.phase !== "tariff") {
        return save("projectM03Work", { ...batch.checkpoint as object, m03Work: {
          identity: request.identity, lastKey: request.row.record.sourceKey, complete: request.complete,
          created: 1, reused: 0, held: 0,
        } });
      }
      if (stopAfterFirstTariff && results.length === 1) {
        stopAfterFirstTariff = false;
        throw interruption;
      }
      const result = tariffWork.resolveM03Tariff(request.row, yardBranches);
      results.push([request.row.sourceKey, result]);
      const prior = request.expected ?? { identity: request.catalogIdentity, lastKey: "", created: 0, reused: 0, held: 0, complete: true };
      const apt = results.filter(([, decision]) => !("field" in decision)).length;
      return save("projectM03Work", { ...batch.checkpoint as object, m03Work: {
        ...prior, tariff: {
          identity: request.identity, lastKey: request.row.record.sourceKey, complete: request.complete,
          created: Math.min(apt, 1), reused: Math.max(apt - 1, 0), held: results.length - apt,
        },
      } });
    },
    resumeBatch: async (_tenantId, _batchId, { checkpoint }) => save("resumeBatch", {
      ...batch.checkpoint as object, ...checkpoint as object,
    }),
  };
  const runner = new LegacyImportBatchRunner(repository);
  return { runner, results, writes, interruption, checkpoint: () => batch.checkpoint, batchId: batch.id };
}

test("J1-11B-TAR-2 retomada recusa cada mudança no snapshot antes de gravar", async (t) => {
  const input = tariffResumeInput();
  const projection = input.m03Projection;
  const criteria = projection.tariffCriteria;
  const withCriteria = (change: Partial<typeof criteria>) => ({ ...projection, tariffCriteria: { ...criteria, ...change } });
  const withPriceRow = (change: Partial<ReturnType<typeof sectorPrice>>) => ({ ...projection, rows: {
    ...projection.rows,
    itens_planilha_setor: [projection.rows.itens_planilha_setor[0]!, { ...projection.rows.itens_planilha_setor[1]!, ...change }],
  } });
  const withEvidence = (change: Partial<tariffWork.M03TariffEvidence>) => withCriteria({
    evidence: new Map(criteria.evidence).set('["1","2"]', { ...approvedPeriod, ...change }),
  });
  const changes = {
    "de-para tipo → categoria": withCriteria({ vehicleCategories: new Map(criteria.vehicleCategories).set('["1","8"]', "TRUCK") }),
    "lista de tipos exigidos": withCriteria({ vehicleCategories: new Map(criteria.vehicleCategories).set('["1","9"]', "CAR") }),
    "setores dos pátios": withCriteria({ yardSnapshot: { ...criteria.yardSnapshot, rows: [tariffYard("50", "5"), tariffYard("60", "7")] } }),
    "setor da linha": withPriceRow({ its_setor: "7" }),
    "preço": withPriceRow({ its_valor: "20.37" }),
    "modo": withPriceRow({ its_tipo_cobranca: "Diária" }),
    "início da vigência": withEvidence({ validFrom: "2026-05-01" }),
    "fim da vigência": withEvidence({ validTo: "2026-12-31" }),
    "escopo da vigência": withEvidence({ scope: "PRIVATE_CONTRACT" }),
    "recibo de vigência": withEvidence({ approvalRef: "synthetic-other-receipt" }),
    "critérios do catálogo": { ...projection, catalogCriteria: new Map([["007", {
      ...projection.catalogCriteria.get("007")!, isVehicleService: true,
    }]]) },
  };
  for (const [field, m03Projection] of Object.entries(changes)) {
    await t.test(field, async () => {
      const h = tariffResumeHarness(input, true);
      await assert.rejects(h.runner.run(input), h.interruption);
      assert.equal(h.results.length, 1);
      assert.ok("unitPrice" in h.results[0]![1]);
      const before = structuredClone(h.checkpoint());
      h.writes.length = 0;
      await assert.rejects(h.runner.run({ ...input, m03Projection, existingBatchId: h.batchId }), {
        message: "legacy_m03_tariff_snapshot_mismatch",
      });
      assert.deepEqual(h.writes, []);
      assert.deepEqual(h.checkpoint(), before);
      assert.equal(h.results.length, 1);
    });
  }
});

test("J1-11B-TAR-2 retomada com snapshot idêntico equivale à carga única em qualquer ordem", async () => {
  const input = tariffResumeInput();
  const unique = tariffResumeHarness(input);
  await unique.runner.run(input);
  const resumed = tariffResumeHarness(input, true);
  await assert.rejects(resumed.runner.run(input), resumed.interruption);
  const { m03Projection: projection } = input;
  const criteria = projection.tariffCriteria;
  await resumed.runner.run({ ...input, existingBatchId: resumed.batchId, m03Projection: {
    ...projection, rows: { ...projection.rows, itens_planilha_setor: [...projection.rows.itens_planilha_setor].reverse() },
    tariffCriteria: {
      vehicleCategories: new Map([...criteria.vehicleCategories].reverse()),
      evidence: new Map([...criteria.evidence].reverse().map(([key, value]) => [key, {
        approvalRef: value.approvalRef, validFrom: value.validFrom, scope: value.scope,
      }])),
      yardSnapshot: { ...criteria.yardSnapshot, rows: [...criteria.yardSnapshot.rows].reverse() },
    },
  } });
  assert.deepEqual(unique.results.map(([key, result]) => [key, "unitPrice" in result && result.unitPrice]), [["1", "19.37"], ["2", "19.37"]]);
  assert.deepEqual(resumed.results, unique.results);
  assert.deepEqual(resumed.checkpoint(), unique.checkpoint());
});
