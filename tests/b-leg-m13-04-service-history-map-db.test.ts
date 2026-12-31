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
        vei_valunit: "5.00", vei_valtotal: "10.00", vei_quant_cobrada: "2", vei_tipo_cobranca: "Valor",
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

    // H2 reaproveita o mapa produzido pelo runner M03 real, não um UUID fabricado no fixture.
    await admin.historicalRecord.updateMany({where:{...where,source_table:"veiculos_itens"},data:{period_state:"historical",record_class:"historical"}});
    await admin.historicalRecord.create({data:{...where,source_system:sourceSystem,source_table:"veiculos",source_key:"1",payload_schema_version:"veiculos@2",record_class:"historical",period_state:"historical",payload:{ve_id:"1",ve_empresa:company,ve_apagado:"N",ve_data_pagto:"2026-01-10"}}});
    const {PrismaBillingSource}=await import("../src/modules/reports/billing/billing.repository.js");
    const {BillingReportService}=await import("../src/modules/reports/billing/billing.service.js");
    const source = new PrismaBillingSource(role.client,"2026-02-01");
    const reports = new BillingReportService(source,{listByUserForTenant:async()=>[{scope_type:"ORGANIZATION"}]});
    const actorId=(await admin.user.create({data:{tenant_id:tenant.id,name:"Operador sintético",email:`${suffix}@example.invalid`}})).id;
    const actor={tenantId:tenant.id,userId:actorId,roles:["manager"]};
    const query={view:"services" as const,from:"2026-01-01",to:"2026-01-31",serviceCatalogId:idsByKey.get("00|7")!};
    const report=await reports.list(actor,query);
    assert.equal(report.totals.total,"10.00");assert.equal(report.totals.quantity,"2.00");assert.equal(report.total,1);
    assert.equal(report.series12Months.find(row=>row.competence==="2026-01")!.total,"10.00");
    const csv=await reports.requestExport(actor,query,"csv");
    assert.equal(csv.status,200);assert.equal(csv.file!.rowCount,1);assert.match(csv.file!.body.toString(),/10[.,]00/);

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
        await admin.auditLog.deleteMany({ where });
        await admin.user.deleteMany({ where });
        await admin.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      try { await role?.drop(); } finally { await admin.$disconnect(); }
    }
  }
});
