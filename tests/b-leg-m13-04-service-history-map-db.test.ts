import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { payloadSchemaVersion } from "../src/modules/legacy-archive/legacy-archive.types.js";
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
  { key: "00|7", name: "Apoio norte", sectorKey: "501", itemKey: "601", catalogCompany: company },
  { key: "008", name: "Apoio sul", sectorKey: "502", itemKey: "602", catalogCompany: company },
  { key: "009", name: "Repetido", sectorKey: "503", itemKey: "603", catalogCompany: company },
  { key: "010", name: " Repetido ", sectorKey: "504", itemKey: "604", catalogCompany: company },
  { key: "011", name: "Origem sem empresa", sectorKey: "505", itemKey: "605" },
  { key: "012", name: "Origem divergente", sectorKey: "506", itemKey: "606", catalogCompany: "8" },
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

test("T-H1-db escritor M03 resolve UUIDs distintos e mantém pendentes homônimos e empresa ausente ou divergente", { skip: !url }, async () => {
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
      itens_planilha: catalogItems.map(({ key, name, catalogCompany }) => sourceRow("itens_planilha", {
        it_id: key, it_descricao: name, it_apagado: "N",
        ...(catalogCompany === undefined ? {} : { it_empresa: catalogCompany }),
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
    assert.deepEqual([m03Work.created, m03Work.held], [4, 2]);

    const mapped = await admin.legacyRecordMap.findMany({
      where: { ...where, source_system: sourceSystem, source_table: "itens_planilha", target_model: "ServiceCatalog" },
    });
    const idsByKey = new Map(mapped.map(({ source_key, target_id }) => [source_key, target_id]));
    assert.deepEqual([...idsByKey.keys()].sort(), ["008", "00|7", "011", "012"].sort());
    assert.equal(new Set(idsByKey.values()).size, 4);
    assert.ok(mapped.every(({ relation_type }) => relation_type === "1:1"));
    const services = await admin.serviceCatalog.findMany({ where, select: { id: true, name: true } });
    assert.deepEqual(new Map(services.map(({ id, name }) => [id, name])), new Map(
      catalogItems.filter(({ key }) => idsByKey.has(key)).map(({ key, name }) => [idsByKey.get(key)!, name]),
    ));
    assert.equal(await admin.legacyRecordMap.count({
      where: { ...where, source_table: "itens_planilha", target_model: "HistoricalRecord", relation_type: "1:1" },
    }), catalogItems.length);
    const issues = await admin.legacyImportIssue.findMany({ where: { ...where, source_table: "itens_planilha" } });
    for (const key of ["009", "010"]) {
      const issue = issues.find(({ source_key_ref }) => source_key_ref === legacyIssueKeyRef(sourceSystem, "itens_planilha", key));
      assert.match(issue?.reason ?? "", /Nome de serviço repetido/);
    }

    const pendingReasons = new Map([
      ["009", "map_missing"], ["010", "map_missing"], ["011", "catalog_company_missing"], ["012", "catalog_mismatch"],
    ]);
    for (const { key, itemKey, catalogCompany } of catalogItems) {
      const archived = await admin.historicalRecord.findFirstOrThrow({
        where: { ...where, source_system: sourceSystem, source_table: "itens_planilha", source_key: encodeURIComponent(key) },
      });
      assert.equal(archived.payload_schema_version, payloadSchemaVersion("itens_planilha"));
      assert.equal((archived.payload as Record<string, unknown>).it_empresa, catalogCompany);
      const reason = pendingReasons.get(key);
      assert.deepEqual(await readHistoricalServiceMap(role.client, { ...where, source_system: sourceSystem }, itemKey),
        reason ? { kind: "pending_review", reason } : { kind: "resolved", serviceId: idsByKey.get(key) });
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
