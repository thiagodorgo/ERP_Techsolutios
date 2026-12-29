import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test, { after } from "node:test";
import type { PrismaClient } from "@prisma/client";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { PrismaPriceTableRepository } from "../src/modules/price-tables/price-table-prisma.repository.js";
import { resolvePublishedPriceTableIdsScoped } from "../src/modules/price-tables/price-table-resolution.js";
import { PrismaTariffRepository } from "../src/modules/tariffs/tariff-prisma.repository.js";
import { resolveTariff } from "../src/modules/tariffs/tariff-resolution.js";
import { LegacyImportBatchRunner, type RunLegacyImportInput } from "../src/modules/legacy-import/import-batch.runner.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import type { M03ArchiveSource, M03CatalogCriteria, M03WorkCheckpoint } from "../src/modules/legacy-import/importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES } from "../src/modules/legacy-import/importers/m03.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const client = url ? createPrismaClient(url) : undefined;
const tenants: string[] = [];
let role: Promise<EphemeralRole> | undefined;

after(async () => {
  if (!client) return;
  try {
    for (const tenantId of tenants) {
      const where = { tenant_id: tenantId };
      await client.legacyImportTenantLease.deleteMany({ where });
      await client.legacyRecordMap.deleteMany({ where });
      await client.legacyImportIssue.deleteMany({ where });
      await client.historicalRecord.deleteMany({ where });
      await client.legacyImportBatch.deleteMany({ where });
      await client.tariff.deleteMany({ where });
      await client.priceTable.deleteMany({ where });
      await client.serviceCatalog.deleteMany({ where });
      await client.yard.deleteMany({ where });
      await client.legacyImportTenantBranchBinding.deleteMany({ where });
      await client.branch.deleteMany({ where });
      await client.tenant.delete({ where: { id: tenantId } });
    }
  } finally {
    try { if (role) await (await role).drop(); } finally { await client.$disconnect(); }
  }
});

const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }));
const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [table, column, description, usage] = line.split(";");
    return { itemId: table + "." + column, description, usage };
  });
const sourceSystem = "patio_legacy";
const approved = {
  category: "Apoio", serviceType: "outro", pricingMode: "on_estimate", isVehicleService: false,
} satisfies M03CatalogCriteria;

function item(it_id: string, it_descricao: string, it_apagado: string | null = "N") {
  return { it_id, it_descricao, it_apagado };
}

async function setup(rows: readonly ReturnType<typeof item>[], catalogCriteria: ReadonlyMap<string, M03CatalogCriteria>) {
  const suffix = randomUUID();
  const admin = client!;
  const tenant = await admin.tenant.create({ data: { name: "Catálogo sintético M03", slug: "m03-f11b-" + suffix } });
  tenants.push(tenant.id);
  const appClient = (await (role ??= createEphemeralRole(admin, url!))).client;
  const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({
    name,
    keyColumns: name === "itens_planilha" ? ["it_id"] : [],
    rows: name === "itens_planilha" ? rows.map(({ it_id }) => ({
      it_id, it_franquia: "0.90", it_cobranca_max: "12.34",
    })) : [],
  }));
  const input: RunLegacyImportInput = {
    tenantId: tenant.id, sourceSystem, sourceSnapshot: suffix,
    extractorVersion: "extractor-test", transformerVersion: "transformer-test", dictionaryVersion: "dic-test", scope: "archive",
    columns, tables, manifest: Object.fromEntries(tables.map(({ name, rows }) => [name, rows.length])),
    m03Projection: {
      inventory, rows: { itens_planilha: rows }, catalogCriteria,
      manifest: Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
        table, table === "itens_planilha" ? rows.length : 0,
      ])) as M03ArchiveSource["manifest"],
    },
  };
  const where = { tenant_id: tenant.id };
  return { admin, appClient, input, where, runner: new LegacyImportBatchRunner(new PrismaLegacyImportRepository(appClient)) };
}

function workCheckpoint(checkpoint: unknown): M03WorkCheckpoint {
  return (checkpoint as { m03Work: M03WorkCheckpoint }).m03Work;
}

test("T-11B-04 replay reuses the exact map, preserves terms and never deduces price", { skip: !url }, async () => {
  const h = await setup([item("00|7", "  Apoio  "), item("008", "Excluído", "S")], new Map([["00|7", approved]]));
  const first = await h.runner.run(h.input);
  const sameBatch = await h.runner.run({ ...h.input, existingBatchId: first.id });
  assert.equal(sameBatch.rows_written, 2n);
  assert.deepEqual(workCheckpoint(sameBatch.checkpoint), workCheckpoint(first.checkpoint));

  const newBatch = await h.runner.run(h.input);
  assert.equal(workCheckpoint(newBatch.checkpoint).reused, 1);
  const maps = await h.admin.legacyRecordMap.findMany({ where: { ...h.where, target_model: "ServiceCatalog" } });
  assert.deepEqual(maps.map(({ source_key, relation_type }) => [source_key, relation_type]), [["00|7", "1:1"]]);
  const catalog = await h.admin.serviceCatalog.findMany({ where: h.where });
  assert.deepEqual(catalog.map((service) => [
    service.id, service.name, service.category, service.service_type, service.pricing_mode, service.is_vehicle_service,
    service.base_price, service.free_allowance?.toString(), service.quantity_cap?.toString(),
  ]), [[maps[0]!.target_id, "Apoio", "Apoio", "outro", "on_estimate", false, null, "0.9", "12.34"]]);
  assert.equal(await h.admin.historicalRecord.count({ where: h.where }), 2);
});

test("F11b retains incomplete criteria, existing names and every duplicate in the source", { skip: !url }, async () => {
  const h = await setup([
    item("001", "Sem categoria"), item("002", "Já existe"), item("003", " Repetido "), item("004", "Repetido"),
    item("005", "Sem preço fixo"),
  ], new Map([
    ["001", { ...approved, category: undefined }],
    ["002", approved], ["003", approved], ["004", approved], ["005", { ...approved, pricingMode: "fixed" }],
  ]));
  const existing = await h.admin.serviceCatalog.create({
    data: {
      ...h.where, name: "Já existe", category: "Apoio", service_type: "outro",
      pricing_mode: "on_estimate", is_vehicle_service: false,
    },
  });
  const batch = await h.runner.run(h.input);
  assert.equal(workCheckpoint(batch.checkpoint).held, 5);
  assert.deepEqual(await h.admin.serviceCatalog.findMany({ where: h.where, select: { id: true } }), [{ id: existing.id }]);
  assert.equal(await h.admin.legacyRecordMap.count({ where: { ...h.where, target_model: "ServiceCatalog" } }), 0);
  const issues = await h.admin.legacyImportIssue.findMany({ where: h.where });
  assert.equal(issues.length, 5);
  const byKey = new Map(issues.map((issue) => [issue.source_key_ref, issue]));
  for (const [key, field] of [["001", "category"], ["005", "base_price"]] as const) {
    const issue = byKey.get(legacyIssueKeyRef(sourceSystem, "itens_planilha", key));
    assert.ok(issue);
    assert.equal(issue.issue_code, "hold_missing_criteria");
    assert.ok(issue.reason.includes(field));
  }
  for (const key of ["002", "003", "004"]) {
    const issue = byKey.get(legacyIssueKeyRef(sourceSystem, "itens_planilha", key));
    assert.ok(issue);
    assert.equal(issue.issue_code, "UNKNOWN_CODE");
    assert.match(issue.reason, /Nome de serviço repetido/);
  }
});

test("T-11B-TX rolls back destination, map and cursor while retaining the confirmed archive and prior unit", { skip: !url }, async () => {
  const h = await setup([item("007", "Primeiro"), item("008", "Segundo")], new Map([["007", approved], ["008", approved]]));
  const faultBetweenDestinationAndMap = new Error("falha sintética antes do mapa");
  const faultAfterCursor = new Error("falha sintética após a escrita do cursor");
  let stage: "map" | "cursor" = "map";
  const faulty = h.appClient.$extends({
    query: {
      legacyRecordMap: {
        create({ args, query }) {
          if (stage === "map" && args.data.target_model === "ServiceCatalog" && args.data.source_key === "008") {
            throw faultBetweenDestinationAndMap;
          }
          return query(args);
        },
      },
      legacyImportBatch: {
        async update({ args, query }) {
          const saved = await query(args);
          const next = (args.data.checkpoint as { m03Work?: M03WorkCheckpoint } | undefined)?.m03Work;
          if (stage === "cursor" && next?.lastKey === "008") throw faultAfterCursor;
          return saved;
        },
      },
    },
  });
  const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(faulty as unknown as PrismaClient));
  const readBatch = () => h.admin.legacyImportBatch.findFirstOrThrow({ where: h.where });
  async function assertRolledBack(batch: Awaited<ReturnType<typeof readBatch>>) {
    assert.equal(batch.state, "failed");
    assert.equal(workCheckpoint(batch.checkpoint).lastKey, "007");
    assert.equal(workCheckpoint(batch.checkpoint).complete, false);
    assert.equal((batch.checkpoint as { m03: { complete: boolean } }).m03.complete, true);
    assert.equal(await h.admin.historicalRecord.count({ where: h.where }), 2);
    assert.deepEqual(await h.admin.serviceCatalog.findMany({ where: h.where, select: { name: true } }), [{ name: "Primeiro" }]);
    assert.deepEqual(await h.admin.legacyRecordMap.findMany({
      where: { ...h.where, target_model: "ServiceCatalog" }, select: { source_key: true },
    }), [{ source_key: "007" }]);
  }

  await assert.rejects(runner.run(h.input), { message: faultBetweenDestinationAndMap.message });
  const failed = await readBatch();
  await assertRolledBack(failed);
  stage = "cursor";
  const retry = { ...h.input, existingBatchId: failed.id };
  await assert.rejects(runner.run(retry), { message: faultAfterCursor.message });
  await assertRolledBack(await readBatch());

  const completed = await h.runner.run(retry);
  assert.deepEqual(workCheckpoint(completed.checkpoint), {
    identity: workCheckpoint(failed.checkpoint).identity, lastKey: "008", created: 2, reused: 0, held: 0, complete: true,
  });
  assert.equal(await h.admin.serviceCatalog.count({ where: h.where }), 2);
  assert.equal(await h.admin.legacyRecordMap.count({ where: { ...h.where, target_model: "ServiceCatalog" } }), 2);
});

async function setupTariff() {
  const h = await setup([item("007", "Apoio por hora")], new Map([["007", approved]]));
  const predecessor = await h.runner.run(h.input);
  const service = await h.admin.serviceCatalog.findFirstOrThrow({ where: h.where });
  const branch = await h.admin.branch.create({
    data: { ...h.where, name: "Empresa sintética", code: "EMP-1" },
  });
  const patios = [
    { pa_id: "50", pa_empresa: "1", pa_setor: "5", pa_apagado: "N" },
    { pa_id: "60", pa_empresa: "1", pa_setor: "6", pa_apagado: "N" },
  ];
  for (const patio of patios) {
    const yard = await h.admin.yard.create({
      data: { ...h.where, branch_id: branch.id, name: patio.pa_id, address: "Endereço sintético" },
    });
    await h.admin.legacyRecordMap.create({ data: {
      ...h.where, source_system: sourceSystem, source_table: "patios", source_key: patio.pa_id,
      source_key_normalized: patio.pa_id, target_model: "Yard", target_id: yard.id, relation_type: "1:1",
      import_batch_id: predecessor.id,
    } });
  }
  const start = "2026-04-01T00:00:00.000Z";
  const priceRows = [
    { its_id: "1", its_setor: "5" }, { its_id: "2", its_setor: "6" },
  ].map((row) => ({
    ...row, its_empresa: "1", its_item: "007", its_tipo_veiculo: "8", its_apagado: "N",
    its_tipo_cobranca: "Por Hora", its_valor: "19.37", its_valor_novo: "92.11", its_descricao: null,
  }));
  const projection = h.input.m03Projection!;
  const input: RunLegacyImportInput = {
    ...h.input,
    sourceOrganizationMapVersion: "synthetic-v1",
    sourceOrganizationMap: { "1": branch.id },
    m03Projection: {
      ...projection,
      rows: { ...projection.rows, itens_planilha_setor: priceRows },
      manifest: { ...projection.manifest, itens_planilha_setor: priceRows.length },
      tariffCriteria: {
        evidence: new Map(priceRows.map(({ its_id }) => [JSON.stringify(["1", its_id]), {
          scope: "PUBLIC_AGREEMENT", validFrom: start, approvalRef: "aprovação sintética",
        }])),
        vehicleCategories: new Map([['["1","8"]', "CAR"]]),
        yardSnapshot: { declaredRows: patios.length, rows: patios },
      },
    },
  };
  return { ...h, branch, service, predecessor, input, start };
}

test("T-11B-TAR-TX-db preserva tarifa vigente, reverte tabela/tarifa/mapa/cursor e retoma sem duplicatas", { skip: !url }, async () => {
  const h = await setupTariff();
  const table = await h.admin.priceTable.create({ data: {
    ...h.where, name: "Preço vigente sintético", scope: "PUBLIC_AGREEMENT", vehicle_category: "CAR",
    status: "published", valid_from: new Date(h.start),
  } });
  const previous = await h.admin.tariff.create({ data: {
    ...h.where, price_table_id: table.id, service_catalog_id: h.service.id,
    billing_mode: "HOURLY", unit_price: "7.52", origin: "synthetic",
    valid_from: new Date(h.start),
  } });
  const currentPrice = () => withTenantRls(h.appClient, h.input.tenantId, (tx) =>
    resolveTariff(
      new PrismaTariffRepository(tx),
      (input) => resolvePublishedPriceTableIdsScoped(new PrismaPriceTableRepository(tx), input),
      {
        tenantId: h.input.tenantId, serviceCatalogId: h.service.id, branchId: h.branch.id,
        vehicleCategory: "CAR", scope: "PUBLIC_AGREEMENT", date: new Date("2026-06-01"),
      },
    ),
  );
  assert.equal((await currentPrice())?.id, previous.id);
  const fault = new Error("falha sintética antes do mapa de tarifa");
  const faulty = h.appClient.$extends({ query: { legacyRecordMap: {
    create({ args, query }) {
      if (args.data.target_model === "Tariff") throw fault;
      return query(args);
    },
  } } });
  await assert.rejects(new LegacyImportBatchRunner(new PrismaLegacyImportRepository(faulty as unknown as PrismaClient)).run(h.input), fault);
  const failed = await h.admin.legacyImportBatch.findFirstOrThrow({ where: { ...h.where, state: "failed" } });
  assert.equal(await h.admin.priceTable.count({ where: h.where }), 1);
  assert.equal(await h.admin.tariff.count({ where: h.where }), 1);
  assert.equal(await h.admin.legacyRecordMap.count({ where: { ...h.where, target_model: { in: ["PriceTable", "Tariff"] } } }), 0);
  assert.equal(workCheckpoint(failed.checkpoint).tariff, undefined);
  assert.equal(workCheckpoint(failed.checkpoint).lastKey, "007");
  assert.equal((failed.checkpoint as { m03: { complete: boolean } }).m03.complete, true);
  assert.equal(await h.admin.historicalRecord.count({ where: h.where }), 3);
  assert.equal((await currentPrice())?.id, previous.id);

  const completed = await h.runner.run({ ...h.input, existingBatchId: failed.id });
  const imported = await h.admin.tariff.findFirstOrThrow({
    where: { ...h.where, origin: "legacy_m03_itens_planilha_setor" }, include: { price_table: true },
  });
  assert.equal((await currentPrice())?.id, previous.id);
  assert.equal((await currentPrice())?.unitPrice, 7.52);
  assert.equal(imported.price_table.status, "draft");
  assert.equal(imported.price_table.branch_id, h.branch.id);
  assert.equal(imported.price_table.vehicle_category, "CAR");
  assert.equal(imported.price_table.scope, "PUBLIC_AGREEMENT");
  assert.equal(imported.valid_from?.toISOString(), h.start);
  assert.equal(imported.unit_price.toString(), "19.37");
  assert.equal(imported.billing_mode, "HOURLY");
  assert.equal(imported.service_catalog_id, h.service.id);
  const tariffCursor = workCheckpoint(completed.checkpoint).tariff;
  assert.deepEqual(tariffCursor, { identity: tariffCursor?.identity, lastKey: "2", created: 1, reused: 1, held: 0, complete: true });
  const replay = await h.runner.run(h.input);
  assert.equal(workCheckpoint(replay.checkpoint).tariff?.reused, 2);
  assert.equal(await h.admin.priceTable.count({ where: h.where }), 2);
  assert.equal(await h.admin.tariff.count({ where: h.where }), 2);
  const maps = await h.admin.legacyRecordMap.findMany({
    where: { ...h.where, target_model: "Tariff" }, orderBy: { source_key: "asc" },
  });
  assert.deepEqual(maps.map(({ source_key, target_id }) => [source_key, target_id]), [
    ['["1","1"]', imported.id], ['["1","2"]', imported.id],
  ]);
});

test("F11b espera por mapa do serviço ou por tabela com nome igual sem vínculo de origem", { skip: !url }, async () => {
  const h = await setupTariff();
  const hash = createHash("sha256").update(JSON.stringify([
    sourceSystem, h.branch.id, "PUBLIC_AGREEMENT", "CAR", h.start, null,
  ])).digest("hex");
  const conflictingTable = await h.admin.priceTable.create({ data: {
    ...h.where, name: `Importação M03 · ${hash}`, status: "draft",
    branch_id: h.branch.id, scope: "PUBLIC_AGREEMENT", vehicle_category: "CAR", valid_from: new Date(h.start),
  } });
  const projection = h.input.m03Projection!;
  const result = await h.runner.run({
    ...h.input, m03Projection: {
      ...projection, rows: {
        ...projection.rows,
        itens_planilha_setor: [
          ...projection.rows.itens_planilha_setor!,
          ...projection.rows.itens_planilha_setor!.map((row, index) => ({
            ...row, its_id: String(index + 3), its_item: "999",
          })),
        ],
      },
      manifest: { ...projection.manifest, itens_planilha_setor: 4 },
      tariffCriteria: {
        ...projection.tariffCriteria!,
        evidence: new Map(["1", "2", "3", "4"].map((id) => [
          JSON.stringify(["1", id]), { scope: "PUBLIC_AGREEMENT", validFrom: h.start, approvalRef: "synthetic" },
        ])),
      },
    },
  });
  assert.equal(workCheckpoint(result.checkpoint).tariff?.held, 4);
  assert.equal(await h.admin.tariff.count({ where: h.where }), 0);
  assert.deepEqual(await h.admin.priceTable.findMany({ where: h.where, select: { id: true } }), [{ id: conflictingTable.id }]);
  const issues = await h.admin.legacyImportIssue.findMany({ where: { ...h.where, issue_code: "hold_missing_criteria" } });
  const byKey = new Map(issues.map((issue) => [issue.source_key_ref, issue.reason]));
  for (const [key, field] of [["1", "priceTableId"], ["2", "priceTableId"], ["3", "serviceCatalogId"], ["4", "serviceCatalogId"]]) {
    assert.ok(byKey.get(legacyIssueKeyRef(sourceSystem, "itens_planilha_setor", key!))?.includes(field!));
  }
});

test("F11b mantém em espera tarifa com limite indefinido ou serviço com duas origens", { skip: !url }, async () => {
  const h = await setupTariff();
  await h.admin.serviceCatalog.update({ where: { id: h.service.id }, data: { quantity_cap: null } });
  const result = await h.runner.run(h.input);
  assert.equal(workCheckpoint(result.checkpoint).tariff?.held, 2);
  assert.equal(await h.admin.tariff.count({ where: h.where }), 0);
  assert.equal(await h.admin.priceTable.count({ where: h.where }), 0);
  const issues = await h.admin.legacyImportIssue.findMany({ where: { ...h.where, issue_code: "hold_missing_criteria" } });
  assert.equal(issues.length, 2);
  assert.ok(issues.every(({ reason }) => reason.includes("quantity_cap")));
  const replay = await h.runner.run(h.input);
  assert.equal(workCheckpoint(replay.checkpoint).tariff?.held, 2);
  assert.equal(await h.admin.legacyImportIssue.count({ where: { ...h.where, issue_code: "hold_missing_criteria" } }), 2);

  await h.admin.legacyRecordMap.create({ data: {
    ...h.where, source_system: sourceSystem, source_table: "itens_planilha", source_key: "999",
    source_key_normalized: "999", target_model: "ServiceCatalog", target_id: h.service.id,
    relation_type: "1:1", import_batch_id: h.predecessor.id,
  } });
  const conflicting = await h.runner.run(h.input);
  assert.equal(workCheckpoint(conflicting.checkpoint).tariff?.held, 2);
  const newIssues = await h.admin.legacyImportIssue.findMany({
    where: { ...h.where, issue_code: "hold_missing_criteria", import_batch_id: conflicting.id },
  });
  assert.equal(newIssues.length, 2);
  assert.ok(newIssues.every(({ reason }) => reason.includes("serviceCatalogId")));
});
