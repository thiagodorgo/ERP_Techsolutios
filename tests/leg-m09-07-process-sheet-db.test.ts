import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { M09ProcessSheetRepository } from "../src/modules/reports/m09-process-sheet.repository.js";
import { ProcessSheetReport } from "../src/modules/reports/report.process-sheet.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { cleanupGrvTenants, createGrvTenant, seedImpoundProcess } from "./helpers/grv-custodia-fixture.js";

test("T-G1P-scope-db planilha e lista usam a mesma seleção persistida de pátio e período", async (t) => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "O GitHub fornece PostgreSQL descartável migrado");
  const admin = createPrismaClient(url);
  const created: string[] = [];
  const role = await createEphemeralRole(admin, url);
  const { prisma: historyClient } = await import("../src/database/prisma.js");
  try {
    const tenant = await createGrvTenant(admin, "m09-sheet", created);
    const yards = await withTenantRls(admin, tenant.tenantId, async (tx) => {
      const branch = await tx.branch.create({ data: { tenant_id: tenant.tenantId, name: "Filial sintética", code: randomUUID() } });
      return Promise.all(["Alfa", "Beta"].map((name) => tx.yard.create({ data: {
        tenant_id: tenant.tenantId, branch_id: branch.id, name: `Pátio ${name}`, address: "Endereço sintético",
      } })));
    });
    const plates = ["ABC1D23", "ABC1D24", "ABC1D25"];
    const processIds: string[] = [];
    for (const [index, plate] of plates.entries()) {
      const id = await seedImpoundProcess(admin, tenant.tenantId, randomUUID().slice(0, 8));
      processIds.push(id);
      await withTenantRls(admin, tenant.tenantId, (tx) => tx.impoundProcess.updateMany({
        where: { tenant_id: tenant.tenantId, id },
        data: { yard_id: yards[index === 2 ? 1 : 0]!.id, vehicle_plate: plate, entered_at: new Date("2026-12-01T12:00:00.000Z") },
      }));
    }
    const batch = await withTenantRls(admin, tenant.tenantId, async (tx) => {
      const batch = await tx.legacyImportBatch.create({ data: {
        tenant_id: tenant.tenantId, source_snapshot: "d".repeat(64), scope: "archive", state: "done",
        extractor_version: "extractor@1", transformer_version: "transformer@1", dictionary_version: "dictionary@1",
      } });
      for (const [index, id] of processIds.entries()) {
        const sourceKey = String(index + 1);
        await tx.historicalRecord.create({ data: {
          tenant_id: tenant.tenantId, source_system: "fixture-dfe", source_table: "veiculos", source_key: sourceKey,
          payload: index === 1 ? { ve_id: sourceKey } : { ve_id: sourceKey, ve_num_dfe: index === 0 ? "000123" : "FORA-DA-PAGINA" },
          record_class: "historical", period_state: "open", payload_schema_version: "veiculos@2", import_batch_id: batch.id,
        } });
        await tx.legacyRecordMap.create({ data: {
          tenant_id: tenant.tenantId, source_system: "fixture-dfe", source_table: "veiculos",
          source_key: sourceKey, source_key_normalized: sourceKey, target_model: "ImpoundProcess",
          target_id: id, relation_type: "1:1", import_batch_id: batch.id,
        } });
      }
      return batch;
    });
    const actor: ReportActor = { tenantId: tenant.tenantId, userId: tenant.userId, roles: ["manager"],
      permissions: ["impound:read", "screen:reports.processMovements", "reports:read", "reports:export", "fiscal_documents:read"] };
    const service = new ImpoundService(new RlsPrismaImpoundRepository(role.client), undefined, {
      listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: yards[0]!.id }],
    });
    const filters = { period_start: "2026-12-01", period_end: "2026-12-02", status: "LOTTED" };
    const list = await service.list(actor, { ...filters, limit: 100 });
    assert.deepEqual(list.items.map(({ vehiclePlate }) => vehiclePlate).sort(), plates.slice(0, 2));
    const report = new ProcessSheetReport(async () => service, async () => new ReportService(new InMemoryReportRepository()));
    const result = await report.request(actor, { ...filters, profile: "process_sheet", format: "csv" });
    assert.equal(result.status, 200);
    if (result.status !== 200) throw new Error("Esperado arquivo síncrono");
    assert.equal(result.file.rowCount, list.total);
    const content = result.file.body.toString("utf8");
    assert.ok(content.includes("ABC1D23") && content.includes("ABC1D24"));
    assert.ok(!content.includes("ABC1D25"));
    assert.equal(content.replace(/^\ufeff/, "").split("\r\n")[0]!.split(";").length, 14);
    await t.test("T-DFE-DB-01 fonte padrão chega à coluna 14 com zeros e deixa ausência vazia", async () => {
      const lines = content.replace(/^\ufeff/, "").split("\r\n");
      assert.equal(lines.find((line) => line.startsWith("ABC1D23;"))!.split(";")[13], "000123");
      assert.equal(lines.find((line) => line.startsWith("ABC1D24;"))!.split(";")[13], "");
      assert.ok(!content.includes("FORA-DA-PAGINA"));
      const numbers = await withTenantRls(role.client, tenant.tenantId, (tx) =>
        new M09ProcessSheetRepository().readFiscalNumbers(tx, tenant.tenantId, processIds.slice(0, 2)));
      assert.deepEqual([...numbers], [[processIds[0], "000123"]], "leitor funciona também com o cliente normal RLS");
    });
    const empty = await report.request(actor, { ...filters, yard_id: yards[1]!.id, profile: "process_sheet", format: "csv" });
    assert.ok(empty.status === 200 && empty.file.rowCount === 0, "o filtro é intersectado com o alcance vigente");
    await t.test("T-DFE-DB-03 mapa sem original recusa a leitura em vez de simular DF-e vazio", async () => {
      await withTenantRls(admin, tenant.tenantId, (tx) => tx.legacyRecordMap.updateMany({
        where: { tenant_id: tenant.tenantId, target_id: processIds[2]!, target_model: "ImpoundProcess" },
        data: { source_key: "original-ausente", source_key_normalized: "original-ausente" },
      }));
      await assert.rejects(withTenantRls(role.client, tenant.tenantId, (tx) =>
        new M09ProcessSheetRepository().readFiscalNumbers(tx, tenant.tenantId, [processIds[2]!])), { reason: "export_failed" });
    });
    await t.test("T-DFE-DB-02 duas origens do mesmo processo recusam a planilha sem auditar sucesso", async () => {
      await withTenantRls(admin, tenant.tenantId, async (tx) => {
        await tx.historicalRecord.create({ data: {
          tenant_id: tenant.tenantId, source_system: "fixture-dfe", source_table: "veiculos", source_key: "extra",
          payload: { ve_num_dfe: "000123" }, record_class: "historical", period_state: "open",
          payload_schema_version: "veiculos@2", import_batch_id: batch.id,
        } });
        await tx.legacyRecordMap.create({ data: {
          tenant_id: tenant.tenantId, source_system: "fixture-dfe", source_table: "veiculos", source_key: "extra",
          source_key_normalized: "extra", target_model: "ImpoundProcess", target_id: processIds[0]!,
          relation_type: "1:1", import_batch_id: batch.id,
        } });
      });
      let audits = 0;
      const audit = new InMemoryReportRepository();
      audit.recordExport = async () => { audits++; };
      const ambiguous = new ProcessSheetReport(async () => service, async () => new ReportService(audit));
      await assert.rejects(ambiguous.request(actor, { ...filters, profile: "process_sheet", format: "csv" }), { reason: "export_failed" });
      assert.equal(audits, 0);
    });
  } finally {
    await role.cleanup();
    await cleanupGrvTenants(admin, created);
    await historyClient.$disconnect();
    await admin.$disconnect();
  }
});
