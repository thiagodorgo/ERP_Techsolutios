import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsPrismaImpoundRepository } from "../src/modules/impound/impound-prisma.repository.js";
import { ImpoundService } from "../src/modules/impound/impound.service.js";
import { ProcessSheetReport } from "../src/modules/reports/report.process-sheet.js";
import { InMemoryReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { createEphemeralRole } from "./helpers/auth-identity-fixture.js";
import { cleanupGrvTenants, createGrvTenant, seedImpoundProcess } from "./helpers/grv-custodia-fixture.js";

test("T-G1P-scope-db planilha e lista usam a mesma seleção persistida de pátio e período", async () => {
  const url = process.env.DATABASE_URL;
  assert.ok(url, "O GitHub fornece PostgreSQL descartável migrado");
  const admin = createPrismaClient(url);
  const created: string[] = [];
  const role = await createEphemeralRole(admin, url);
  try {
    const tenant = await createGrvTenant(admin, "m09-sheet", created);
    const yards = await withTenantRls(admin, tenant.tenantId, async (tx) => {
      const branch = await tx.branch.create({ data: { tenant_id: tenant.tenantId, name: "Filial sintética", code: randomUUID() } });
      return Promise.all(["Alfa", "Beta"].map((name) => tx.yard.create({ data: {
        tenant_id: tenant.tenantId, branch_id: branch.id, name: `Pátio ${name}`, address: "Endereço sintético",
      } })));
    });
    const plates = ["ABC1D23", "ABC1D24", "ABC1D25"];
    for (const [index, plate] of plates.entries()) {
      const id = await seedImpoundProcess(admin, tenant.tenantId, randomUUID().slice(0, 8));
      await withTenantRls(admin, tenant.tenantId, (tx) => tx.impoundProcess.updateMany({
        where: { tenant_id: tenant.tenantId, id },
        data: { yard_id: yards[index === 2 ? 1 : 0]!.id, vehicle_plate: plate, entered_at: new Date("2026-12-01T12:00:00.000Z") },
      }));
    }
    const actor: ReportActor = { tenantId: tenant.tenantId, userId: tenant.userId, roles: ["manager"],
      permissions: ["impound:read", "reports:read", "reports:export", "screen:reports.processMovements"] };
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
    const empty = await report.request(actor, { ...filters, yard_id: yards[1]!.id, profile: "process_sheet", format: "csv" });
    assert.ok(empty.status === 200 && empty.file.rowCount === 0, "o filtro é intersectado com o alcance vigente");
  } finally {
    await role.cleanup();
    await cleanupGrvTenants(admin, created);
    await admin.$disconnect();
  }
});
