// B-LEG-M13-02 — teste -db de remocoes e guarda (fatia 02a, servidor): condutor/UOP lidos do banco
// real e auditoria de exportacao com metadata allowlist, sem placa, nome, valor ou tenant.
import "dotenv/config";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaProcessReportRepository } from "../src/modules/reports/report.process.repository.js";
import { ProcessReportService } from "../src/modules/reports/report.process.service.js";
import { PrismaReportRepository } from "../src/modules/reports/report.repository.js";
import { ReportService } from "../src/modules/reports/report.service.js";
import type { RemovalsFilters } from "../src/modules/reports/report.process.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

const TENANT_A = "b1302000-0000-4000-8000-000000000104";
const USER_A = "b1302000-1000-4000-8000-000000000010";
const JOB_A = "b1302000-0001-4000-8000-000000000010";
const YARD_A = "b1302000-0002-4000-8000-000000000010";
const BRANCH_A = "b1302000-0003-4000-8000-000000000010";
const UOP_A = "b1302000-0004-4000-8000-000000000010";
const PROC_A = "b1302000-a001-4000-8000-000000000010";
const ENTERED = new Date("2026-11-05T12:00:00.000Z");
const TYPE_A = "b1302000-0005-4000-8000-000000000010";

if (!url) {
  test("B-LEG-M13-02 remoções DB requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;

  async function clearOwn(): Promise<void> {
    await admin.auditLog.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.userAccessScope.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.impoundRelease.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.vehicleType.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.yard.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.branch.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.user.deleteMany({ where: { tenant_id: TENANT_A } });
    await admin.tenant.deleteMany({ where: { id: TENANT_A } });
  }

  before(async () => {
    await clearOwn();
    await admin.tenant.create({ data: { id: TENANT_A, name: "Organização fictícia remoções", slug: "leg-m13-02-rem" } });
    await admin.branch.create({ data: { id: BRANCH_A, tenant_id: TENANT_A, name: "Filial remoções", code: "REMOV" } });
    await admin.branch.create({ data: { id: UOP_A, tenant_id: TENANT_A, name: "UOP fictícia", code: "UOP01" } });
    await admin.jurisdictionProfile.create({ data: { id: JOB_A, tenant_id: TENANT_A, name: "Perfil remoções", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15, daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [] } });
    await admin.yard.create({ data: { id: YARD_A, tenant_id: TENANT_A, branch_id: BRANCH_A, name: "Pátio remoções", address: "Rua remoções" } });
    await admin.user.create({ data: { id: USER_A, tenant_id: TENANT_A, name: "Usuário remoções", email: "b13020001000remov@fixture.example", status: "active" } });
    await admin.userAccessScope.create({ data: { tenant_id: TENANT_A, user_id: USER_A, scope_type: "ORGANIZATION", branch_id: null, yard_id: null, team_id: null, jurisdiction_profile_id: null, created_by: USER_A, updated_by: USER_A } });
    await admin.vehicleType.create({ data: { tenant_id: TENANT_A, id: TYPE_A, name: "Automóvel fictício", category: "CAR" } });
    await admin.impoundProcess.create({ data: {
      id: PROC_A,
      tenant_id: TENANT_A,
      profile_id: JOB_A,
      yard_id: YARD_A,
      branch_id: BRANCH_A,
      uop_id: UOP_A,
      vehicle_type_id: TYPE_A,
      origin_authority: "PRF",
      vehicle_plate: "REM-A1",
      vehicle_brand: "Marca fictícia",
      vehicle_model: "Modelo fictício",
      status: "ACTIVE_CUSTODY",
      entered_at: ENTERED,
      driver_name: "Condutor Banco",
      owner_name: "Proprietário Banco",
      regime_scope: "PUBLIC_AGREEMENT",
      regime_owner_notif_days: 5,
      regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15,
      regime_daily_model: "CALENDAR",
      regime_daily_cap: "SIX_MONTHS",
      regime_release_requirements: [],
    } });
    role = await createEphemeralRole(admin, url);
  });

  after(async () => {
    if (role) await role.drop();
    await clearOwn();
    await admin.$disconnect();
  });

  test("M10-05 T2-db: opções de remoção trazem os valores usados pelo filtro", async () => {
    const repo = new PrismaReportRepository(role!.client);
    const storedScope = {
      listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: YARD_A }],
    };
    const service = new ReportService(repo, storedScope);
    const options = await service.listScopes({
      tenantId: TENANT_A, userId: USER_A, roles: ["manager"], permissions: ["reports:read"], explicitPermissions: true,
    });
    assert.deepEqual(options.uops, [{ id: UOP_A, label: "UOP fictícia", kind: "UOP" }]);
    assert.deepEqual(options.vehicleTypes, [{ id: TYPE_A, label: "Automóvel fictício", kind: "TIPO_VEICULO" }]);
    assert.deepEqual(options.origins, [{ id: "PRF", label: "PRF", kind: "ORIGEM" }]);
  });

  test("M13-02 T-D7: remoções e auditoria de exportação no banco real (A8, A12)", async () => {
    const service = new ProcessReportService(
      new PrismaProcessReportRepository(role!.client),
      new RlsUserAccessScopeRepository(role!.client),
    );
    const actor = {
      tenantId: TENANT_A,
      userId: USER_A,
      roles: ["manager"],
      permissions: ["reports:read", "reports:export", "parties:read_personal"],
      explicitPermissions: true,
    };
    const filters: RemovalsFilters = { dateType: "auto" };
    const result = await service.queryRemovals(actor, filters, { limit: 50, offset: 0 });
    assert.equal(result.totalVehicles, 1);
    assert.equal(result.pagination.total, 1);
    assert.equal(result.items[0]?.driverName, "Condutor Banco");
    assert.equal(result.items[0]?.uopName, "UOP fictícia");
    assert.equal(result.items[0]?.yardName, "Pátio remoções");

    const group = await service.queryRemovals(actor, {
      dateType: "entry", from: new Date("2026-11-05"), toExclusive: new Date("2026-11-06"),
      uopId: UOP_A, profileId: JOB_A, origin: "PRF",
    }, { limit: 1, offset: 1 });
    assert.deepEqual(group.items, []);
    assert.equal(group.pagination.total, 1);
    assert.deepEqual(group.byAuthority, [{ id: JOB_A, label: "Perfil remoções", total: 1 }]);
    const filteredOut = await service.queryRemovals(actor, { ...filters, origin: "Outra origem" }, { limit: 1, offset: 0 });
    assert.deepEqual(filteredOut.byAuthority, []);
    assert.equal(filteredOut.totalVehicles, 0);

    const exported = await service.exportReport(actor, filters, "csv", "removals");
    assert.equal(exported.status, 200);
    const audit = await admin.auditLog.findFirst({ where: { tenant_id: TENANT_A, action: "reports.export.completed" } });
    assert.ok(audit, "auditoria de exportação gravada");
    const metadata = audit!.metadata as Record<string, unknown>;
    assert.deepEqual(Object.keys(metadata).sort(), [
      "report", "group", "date_type", "from", "to_exclusive", "branch_id", "yard_id", "uop_id",
      "profile_id", "vehicle_type_id", "supplier_id", "tow_driver_id", "status", "format", "record_count",
    ].sort());
    assert.equal(metadata.record_count, 1);
    const raw = JSON.stringify(metadata);
    assert.ok(!raw.includes("REM-A1"));
    assert.ok(!raw.includes("Proprietário Banco"));
    assert.ok(!raw.includes("Condutor Banco"));
    assert.ok(!raw.includes(TENANT_A));
    assert.ok(!/"amount"/i.test(raw));
  });
}
