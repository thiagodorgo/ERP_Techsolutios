import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { LegacyImportBatchRunner } from "../src/modules/legacy-import/import-batch.runner.js";
import type { M03ArchiveSource, M03CatalogCriteria, M03WorkCheckpoint } from "../src/modules/legacy-import/importers/m03.import.js";
import { M03_ARCHIVE_FINANCIAL_SOURCES, type M03SourceTable } from "../src/modules/legacy-import/importers/m03.js";
import { compileLegacyColumnPlan } from "../src/modules/legacy-import/legacy-column-plan.js";
import { legacyIssueKeyRef } from "../src/modules/legacy-import/legacy-import-issues.service.js";
import { PrismaLegacyImportRepository } from "../src/modules/legacy-import/legacy-import-prisma.repository.js";
import { readHistoricalServiceMap } from "../src/modules/reports/billing/billing-history.repository.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;
const sourceSystem = "patio_legacy";
const company = "7";
const catalogItems = [
  { key: "00|7", name: "Apoio norte", sectorKey: "501", itemKey: "601" },
  { key: "008", name: "Apoio sul", sectorKey: "502", itemKey: "602" },
  { key: "009", name: "Repetido", sectorKey: "503", itemKey: "603" },
  { key: "010", name: " Repetido ", sectorKey: "504", itemKey: "604" },
];
const approved = {
  category: "Apoio", serviceType: "outro", pricingMode: "on_estimate", isVehicleService: false,
} satisfies M03CatalogCriteria;

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m03.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const [table, column, description, usage] = line.split(";");
    return { itemId: table + "." + column, description, usage };
  });
const columns = compileLegacyColumnPlan(readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m14.csv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map((line) => {
    const fields = line.split(";");
    return { itemId: fields[0]!, description: fields[3]!, usage: fields[5]! };
  }));
const tables = [...new Set(columns.map(({ table }) => table))].map((name) => ({ name, keyColumns: [], rows: [] }));

function sourceRow(table: M03SourceTable, values: Record<string, unknown>) {
  const emptyFields = inventory.filter(({ itemId }) => itemId.startsWith(table + "."))
    .map(({ itemId }) => [itemId.split(".")[1], null]);
  return { ...Object.fromEntries(emptyFields), ...values };
}

test("T-H1-db escritor M03 produz dois UUIDs, retém homônimos e evidencia a lacuna de empresa do acervo", { skip: !url }, async () => {
  const admin = createPrismaClient(url!);
  const suffix = randomUUID();
  let tenantId: string | undefined;
  let role: Awaited<ReturnType<typeof createEphemeralRole>> | undefined;
  try {
    const tenant = await admin.tenant.create({ data: { name: "Acervo nominal sintético", slug: "service-map-" + suffix } });
    tenantId = tenant.id;
    const where = { tenant_id: tenant.id };
    const branch = await admin.branch.create({ data: { ...where, name: "Filial sintética", code: "M13" } });
    role = await createEphemeralRole(admin, url!);
    const runner = new LegacyImportBatchRunner(new PrismaLegacyImportRepository(role.client));
    const rows: M03ArchiveSource["rows"] = {
      itens_planilha: catalogItems.map(({ key, name }) => sourceRow("itens_planilha", {
        it_id: key, it_descricao: name, it_apagado: "N",
      })),
      itens_planilha_setor: catalogItems.map(({ key, sectorKey }) => sourceRow("itens_planilha_setor", {
        its_id: sectorKey, its_empresa: company, its_item: key, its_apagado: "N",
      })),
      veiculos_itens: catalogItems.map(({ key, sectorKey, itemKey }) => sourceRow("veiculos_itens", {
        vei_id: itemKey, vei_id_veic: "1", vei_empresa: company, vei_item: key, vei_id_planilha_setor: sectorKey,
        vei_descricao: "Descrição em comum", vei_apagado: "N", vei_selecionado: "S",
      })),
    };
    const batch = await runner.run({
      tenantId: tenant.id, sourceSystem, sourceSnapshot: suffix, scope: "archive",
      extractorVersion: "extractor-test", transformerVersion: "transformer-test", dictionaryVersion: "dic-test",
      sourceOrganizationMapVersion: "synthetic-v1", sourceOrganizationMap: { [company]: branch.id },
      columns, tables, manifest: Object.fromEntries(tables.map(({ name }) => [name, 0])),
      m03Projection: {
        inventory, rows,
        manifest: Object.fromEntries(M03_ARCHIVE_FINANCIAL_SOURCES.map((table) => [
          table, rows[table]?.length ?? 0,
        ])) as M03ArchiveSource["manifest"],
        catalogCriteria: new Map(catalogItems.map(({ key }) => [key, approved])),
      },
    });
    const { m03Work } = batch.checkpoint as { m03Work: M03WorkCheckpoint };
    assert.deepEqual([m03Work.created, m03Work.held], [2, 2]);

    const mapped = await admin.legacyRecordMap.findMany({
      where: { ...where, source_system: sourceSystem, source_table: "itens_planilha", target_model: "ServiceCatalog" },
    });
    assert.equal(mapped.length, 2);
    const north = mapped.find(({ source_key }) => source_key === "00|7");
    const south = mapped.find(({ source_key }) => source_key === "008");
    assert.equal(north?.relation_type, "1:1");
    assert.equal(south?.relation_type, "1:1");
    assert.notEqual(north!.target_id, south!.target_id);
    const services = await admin.serviceCatalog.findMany({ where, select: { id: true, name: true } });
    assert.deepEqual(new Map(services.map(({ id, name }) => [id, name])), new Map([
      [north!.target_id, "Apoio norte"], [south!.target_id, "Apoio sul"],
    ]));
    assert.equal(await admin.legacyRecordMap.count({
      where: { ...where, source_table: "itens_planilha", target_model: "HistoricalRecord", relation_type: "1:1" },
    }), catalogItems.length);
    const issues = await admin.legacyImportIssue.findMany({ where: { ...where, source_table: "itens_planilha" } });
    for (const key of ["009", "010"]) {
      const issue = issues.find(({ source_key_ref }) => source_key_ref === legacyIssueKeyRef(sourceSystem, "itens_planilha", key));
      assert.match(issue?.reason ?? "", /Nome de serviço repetido/);
    }

    // A catalog UUID alone cannot prove the company of the archived catalog source.
    for (const { key, itemKey } of catalogItems) {
      const archived = await admin.historicalRecord.findFirstOrThrow({
        where: { ...where, source_system: sourceSystem, source_table: "itens_planilha", source_key: encodeURIComponent(key) },
      });
      assert.equal(Object.hasOwn(archived.payload as object, "it_empresa"), false);
      assert.deepEqual(await readHistoricalServiceMap(role.client, { ...where, source_system: sourceSystem }, itemKey), {
        kind: "pending_review", reason: "catalog_company_missing",
      });
    }
  } finally {
    try {
      if (tenantId) {
        const where = { tenant_id: tenantId };
        await admin.legacyImportTenantLease.deleteMany({ where });
        await admin.legacyRecordMap.deleteMany({ where });
        await admin.legacyImportIssue.deleteMany({ where });
        await admin.historicalRecord.deleteMany({ where });
        await admin.legacyImportBatch.deleteMany({ where });
        await admin.$executeRaw`DELETE FROM legacy_import_tenant_branch_bindings WHERE tenant_id = ${tenantId}::uuid`;
        await admin.serviceCatalog.deleteMany({ where });
        await admin.branch.deleteMany({ where });
        await admin.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      try { await role?.drop(); } finally { await admin.$disconnect(); }
    }
  }
});
