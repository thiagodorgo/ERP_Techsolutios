// B-LEG-M13-02 — testes -db do relatorio de movimentacao de processos (fatia 02a, servidor):
// isolamento por organizacao, RLS real sob papel NOSUPERUSER NOBYPASSRLS, escopo persistido,
// contagens reais contra SQL independente, paginacao estavel com desempate por id, os tres ramos
// do date_type=auto e a agregacao paginada sobre base sintetica grande. So dado ficticio.
import "dotenv/config";
import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { RlsUserAccessScopeRepository } from "../src/modules/core-saas/repositories/user-access-scope.repository.js";
import { PrismaProcessReportRepository } from "../src/modules/reports/report.process.repository.js";
import { ProcessReportService } from "../src/modules/reports/report.process.service.js";
import { REPORT_IN_YARD_STATUSES, type ProcessMovementFilters } from "../src/modules/reports/report.process.types.js";
import type { ReportActor } from "../src/modules/reports/report.types.js";
import { ReportError } from "../src/modules/reports/report.types.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";

const url = process.env.DATABASE_URL;

const TENANT_A = "b1302000-0000-4000-8000-000000000101";
const TENANT_B = "b1302000-0000-4000-8000-000000000102";
const TENANT_P = "b1302000-0000-4000-8000-000000000103";
const IDS = [TENANT_A, TENANT_B, TENANT_P];

const USER_A = "b1302000-1000-4000-8000-000000000001";
const USER_BRANCH = "b1302000-1000-4000-8000-000000000002";
const USER_YARD = "b1302000-1000-4000-8000-000000000003";
const USER_AUTH = "b1302000-1000-4000-8000-000000000004";
const USER_P = "b1302000-1000-4000-8000-000000000005";

const JOB_A = "b1302000-0001-4000-8000-000000000001";
const JOB_B = "b1302000-0001-4000-8000-000000000002";
const JOB_P = "b1302000-0001-4000-8000-000000000003";
const YARD_A = "b1302000-0002-4000-8000-000000000001";
const YARD_B = "b1302000-0002-4000-8000-000000000002";
const YARD_P = "b1302000-0002-4000-8000-000000000003";
const BRANCH_A = "b1302000-0003-4000-8000-000000000001";
const BRANCH_B = "b1302000-0003-4000-8000-000000000002";
const BRANCH_A2 = "b1302000-0003-4000-8000-000000000004";
const UOP_A = "b1302000-0004-4000-8000-000000000001";
const VT_A = "b1302000-0005-4000-8000-000000000001";
const VT_B = "b1302000-0005-4000-8000-000000000002";
const JOB_A2 = "b1302000-0001-4000-8000-000000000004";
const YARD_A2 = "b1302000-0002-4000-8000-000000000004";

const FROM = new Date("2026-11-01T00:00:00.000Z");
const TO_EXCLUSIVE = new Date("2026-12-01T00:00:00.000Z");
const ENTERED_1 = new Date("2026-11-01T12:00:00.000Z");
const ENTERED_2 = new Date("2026-11-02T12:00:00.000Z");
const ENTERED_3 = new Date("2026-11-03T12:00:00.000Z");
const ENTERED_OUT = new Date("2026-12-05T12:00:00.000Z");
const ENTERED_OLD = new Date("2026-10-01T12:00:00.000Z");
const RELEASED_1 = new Date("2026-11-05T12:00:00.000Z");
const RELEASED_2 = new Date("2026-11-20T12:00:00.000Z");
const SETTLED = new Date("2026-11-15T12:00:00.000Z");

function processId(seq: number): string {
  return `b1302000-a000-4000-8000-${String(seq).padStart(12, "0")}`;
}

function actorFor(tenantId: string, userId: string): ReportActor {
  return {
    tenantId,
    userId,
    roles: ["manager"],
    permissions: ["reports:read", "reports:export"],
    explicitPermissions: true,
  };
}

const actorOrgA = actorFor(TENANT_A, USER_A);

if (!url) {
  test("B-LEG-M13-02 process-movements DB requer DATABASE_URL", { skip: "backend-postgres fornece banco migrado" });
} else {
  const admin = createPrismaClient(url);
  let role: EphemeralRole | undefined;

  async function clearOwn(): Promise<void> {
    await admin.auditLog.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.userAccessScope.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.processCharge.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.impoundRelease.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.attachment.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.intakeInspection.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.vehicleType.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.yard.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.branch.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.jurisdictionProfile.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.user.deleteMany({ where: { tenant_id: { in: IDS } } });
    await admin.tenant.deleteMany({ where: { id: { in: IDS } } });
  }

  async function seedTenant(tenantId: string, slug: string): Promise<void> {
    await admin.tenant.create({ data: { id: tenantId, name: `Organizacao ficticia ${slug}`, slug: `leg-m13-02-${slug}` } });
    await admin.jurisdictionProfile.create({ data: {
      id: tenantId === TENANT_A ? JOB_A : tenantId === TENANT_B ? JOB_B : JOB_P,
      tenant_id: tenantId,
      name: `Perfil ficticio ${slug}`,
      scope: "PUBLIC_AGREEMENT",
      owner_notif_days: 5,
      notice_edict_day: 10,
      auction_eligible_day: 60,
      auction_edict_business_days: 15,
      daily_model: "CALENDAR",
      daily_cap: "SIX_MONTHS",
      release_requirements: [],
    } });
    if (tenantId !== TENANT_P) {
      await admin.branch.create({ data: { id: tenantId === TENANT_A ? BRANCH_A : BRANCH_B, tenant_id: tenantId, name: `Filial ${slug}`, code: slug.toUpperCase().slice(0, 6) } });
      await admin.yard.create({ data: { id: tenantId === TENANT_A ? YARD_A : YARD_B, tenant_id: tenantId, branch_id: tenantId === TENANT_A ? BRANCH_A : BRANCH_B, name: `Patio ${slug}`, address: `Rua ${slug}` } });
    }
  }

  async function seedUser(tenantId: string, userId: string, name: string): Promise<void> {
    await admin.user.create({ data: { id: userId, tenant_id: tenantId, name, email: `${userId.replaceAll("-", "")}@fixture.example`, status: "active" } });
  }

  async function seedAccessScope(
    tenantId: string,
    userId: string,
    scopeType: "ORGANIZATION" | "BRANCH" | "YARD" | "AUTHORITY",
    resourceId: string | null,
  ): Promise<void> {
    await admin.userAccessScope.create({ data: {
      tenant_id: tenantId,
      user_id: userId,
      scope_type: scopeType,
      branch_id: scopeType === "BRANCH" ? resourceId : null,
      yard_id: scopeType === "YARD" ? resourceId : null,
      team_id: null,
      jurisdiction_profile_id: scopeType === "AUTHORITY" ? resourceId : null,
      created_by: userId,
      updated_by: userId,
    } });
  }

  async function seedProcess(
    tenantId: string,
    id: string,
    input: {
      plate: string;
      status: string;
      enteredAt: Date;
      profileId?: string;
      yardId?: string;
      branchId?: string | null;
      uopId?: string | null;
      vehicleTypeId?: string | null;
      driverName?: string | null;
      ownerName?: string | null;
      removalDocumentNumber?: string | null;
      originAuthority?: string;
    },
  ): Promise<void> {
    await admin.impoundProcess.create({ data: {
      id,
      tenant_id: tenantId,
      profile_id: input.profileId ?? (tenantId === TENANT_A ? JOB_A : JOB_B),
      yard_id: input.yardId ?? (tenantId === TENANT_A ? YARD_A : YARD_B),
      branch_id: input.branchId === undefined ? null : input.branchId,
      uop_id: input.uopId ?? null,
      origin_authority: input.originAuthority ?? "PRF",
      vehicle_plate: input.plate,
      vehicle_brand: "Marca ficticia",
      vehicle_model: "Modelo ficticio",
      vehicle_type_id: input.vehicleTypeId ?? null,
      removal_document_number: input.removalDocumentNumber ?? null,
      driver_name: input.driverName ?? null,
      owner_name: input.ownerName ?? null,
      status: input.status,
      entered_at: input.enteredAt,
      regime_scope: "PUBLIC_AGREEMENT",
      regime_owner_notif_days: 5,
      regime_notice_edict_day: 10,
      regime_auction_eligible_day: 60,
      regime_auction_edict_business_days: 15,
      regime_daily_model: "CALENDAR",
      regime_daily_cap: "SIX_MONTHS",
      regime_release_requirements: [],
    } });
  }

  async function seedRelease(tenantId: string, id: string, processId: string, releasedAt: Date): Promise<void> {
    await admin.impoundRelease.create({ data: { id, tenant_id: tenantId, process_id: processId, status: "COMPLETED", released_at: releasedAt, settled_total: "120.00" } });
  }

  async function seedCharge(tenantId: string, id: string, processId: string, settledAt: Date): Promise<void> {
    await admin.processCharge.create({ data: {
      id,
      tenant_id: tenantId,
      process_id: processId,
      kind: "DAILY",
      period_seq: 1,
      ref_date: new Date("2026-11-15T00:00:00.000Z"),
      quantity: "1",
      unit_amount: "10",
      total_amount: "10",
      currency: "BRL",
      settled_at: settledAt,
    } });
  }

  async function clearTenantProcesses(tenantId: string): Promise<void> {
    await admin.processCharge.deleteMany({ where: { tenant_id: tenantId } });
    await admin.impoundRelease.deleteMany({ where: { tenant_id: tenantId } });
    await admin.attachment.deleteMany({ where: { tenant_id: tenantId } });
    await admin.intakeInspection.deleteMany({ where: { tenant_id: tenantId } });
    await admin.impoundProcess.deleteMany({ where: { tenant_id: tenantId } });
  }

  function serviceFor(tenantId: string, userId: string): ProcessReportService {
    return new ProcessReportService(
      new PrismaProcessReportRepository(role!.client),
      new RlsUserAccessScopeRepository(role!.client),
    );
  }

  function filters(over: Partial<ProcessMovementFilters> = {}): ProcessMovementFilters {
    return { dateType: "auto", sortBy: "entered_at", sortDir: "desc", ...over };
  }

  before(async () => {
    await clearOwn();
    await seedTenant(TENANT_A, "a");
    await seedTenant(TENANT_B, "b");
    await seedTenant(TENANT_P, "p");
    await seedUser(TENANT_A, USER_A, "Usuario A");
    await seedAccessScope(TENANT_A, USER_A, "ORGANIZATION", null);
    role = await createEphemeralRole(admin, url);
  });

  after(async () => {
    if (role) await role.drop();
    await clearOwn();
    await admin.$disconnect();
  });

  test("M13-02 T-D1: isolamento por organizacao no banco real (A10)", async () => {
    await seedProcess(TENANT_A, processId(1), { plate: "FIC-A1", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1 });
    await seedProcess(TENANT_B, processId(2), { plate: "FIC-B1", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1 });
    const service = serviceFor(TENANT_A, USER_A);
    const result = await service.queryMovements(actorOrgA, filters(), { limit: 50, offset: 0 });
    assert.equal(result.totalVehicles, 1);
    assert.equal(result.pagination.total, 1);
    assert.equal(result.items[0]?.plate, "FIC-A1");
    assert.equal(result.byVehicleType.length, 1);
    const exported = await service.exportReport(actorOrgA, filters(), "csv", "process_movements");
    assert.equal(exported.status, 200);
    const csv = exported.file.body.toString("utf8");
    assert.ok(csv.includes("FIC-A1"));
    assert.ok(!csv.includes("FIC-B1"));
    assert.ok(!csv.includes(processId(2)));
  });

  test("T-G1P-scope-db: a planilha de Processos conta fotos e lacre só da própria organização, sob papel sem bypass", async () => {
    await clearTenantProcesses(TENANT_A);
    await clearTenantProcesses(TENANT_B);
    for (const [tenantId, id, plate, seal, inspectionId] of [
      [TENANT_A, processId(401), "PLN-A1", "LACRE-A", "b1302000-e000-4000-8000-000000000001"],
      [TENANT_B, processId(402), "PLN-B1", "LACRE-B", "b1302000-e000-4000-8000-000000000002"],
    ] as const) {
      await seedProcess(tenantId, id, { plate, status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1 });
      await admin.impoundProcess.update({ where: { id }, data: { seal_number: seal, vehicle_chassis: `CHASSI-${plate}` } });
      await admin.intakeInspection.create({ data: { id: inspectionId, tenant_id: tenantId, process_id: id, inspected_at: ENTERED_1 } });
    }
    const photo = (tenantId: string, entityId: string, metadata: Record<string, string>, status = "stored", deletedAt: Date | null = null) =>
      admin.attachment.create({ data: { tenant_id: tenantId, entity_type: "impound_intake_inspection", entity_id: entityId, file_url: "/fixture", status, deleted_at: deletedAt, metadata } });
    const inspectionA = "b1302000-e000-4000-8000-000000000001";
    await photo(TENANT_A, inspectionA, { stage: "ENTRY", position: "FRONT" });
    await photo(TENANT_A, inspectionA, { position: "REAR" });
    await photo(TENANT_A, inspectionA, { stage: "EXIT", position: "FRONT" });
    await photo(TENANT_A, inspectionA, { stage: "REPAIRS", position: "FRONT" });
    await photo(TENANT_A, inspectionA, { stage: "ENTRY", position: "LEFT" }, "invalidated");
    await photo(TENANT_A, inspectionA, { stage: "ENTRY", position: "RIGHT" }, "stored", new Date());
    // Anexo de outra organização apontando para a vistoria da A não entra na conta.
    await photo(TENANT_B, inspectionA, { stage: "ENTRY", position: "FRONT" });

    const repository = new PrismaProcessReportRepository(role!.client);
    const facts = await repository.listProcessSheetFacts(TENANT_A, [processId(401), processId(402)]);
    assert.deepEqual([...facts], [[processId(401), { sealNumber: "LACRE-A", chassis: "CHASSI-PLN-A1", entryPhotos: 2, exitPhotos: 1, fiscalNumbers: [] }]]);
    const reader = { ...actorOrgA, permissions: [...actorOrgA.permissions, "impound:read"] };
    const exported = await serviceFor(TENANT_A, USER_A).exportReport(reader, filters({ layout: "processes" }), "csv", "process_movements");
    assert.equal(exported.status, 200);
    if (exported.status !== 200) return;
    const csv = exported.file.body.toString("utf8");
    assert.match(csv, /PLN-A1;LACRE-A;/);
    assert.doesNotMatch(csv, /PLN-B1|LACRE-B/);
    await clearTenantProcesses(TENANT_A);
    await clearTenantProcesses(TENANT_B);
  });

  test("M13-02 T-D2: RLS segura a consulta mesmo com where adulterado", async () => {
    await seedProcess(TENANT_B, processId(3), { plate: "FIC-B2", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1 });
    const rawOfB = await admin.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM impound_processes WHERE tenant_id = ${TENANT_B}::uuid
    `;
    const expectedCount = await admin.impoundProcess.count({ where: { tenant_id: TENANT_B } });
    assert.equal(rawOfB.length, expectedCount);
    await withTenantRls(role!.client, TENANT_A, async (tx) => {
      const leaked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM impound_processes WHERE tenant_id = ${TENANT_B}::uuid
      `;
      assert.deepEqual(leaked, []);
    });
  });

  test("M13-02 T-D3: escopo persistido reduz filial, patio e delegacia no servidor", async () => {
    await clearTenantProcesses(TENANT_A);
    await seedUser(TENANT_A, USER_BRANCH, "Usuario filial");
    await seedUser(TENANT_A, USER_YARD, "Usuario patio");
    await seedUser(TENANT_A, USER_AUTH, "Usuario delegacia");
    await admin.userAccessScope.deleteMany({ where: { tenant_id: TENANT_A, user_id: { in: [USER_BRANCH, USER_YARD, USER_AUTH] } } });
    await seedAccessScope(TENANT_A, USER_BRANCH, "BRANCH", BRANCH_A);
    await seedAccessScope(TENANT_A, USER_YARD, "YARD", YARD_A);
    await seedAccessScope(TENANT_A, USER_AUTH, "AUTHORITY", JOB_A);
    await admin.jurisdictionProfile.create({ data: { id: JOB_A2, tenant_id: TENANT_A, name: "Perfil delegacia B ficticio", scope: "PUBLIC_AGREEMENT", owner_notif_days: 5, notice_edict_day: 10, auction_eligible_day: 60, auction_edict_business_days: 15, daily_model: "CALENDAR", daily_cap: "SIX_MONTHS", release_requirements: [] } });
    await admin.branch.create({ data: { id: BRANCH_A2, tenant_id: TENANT_A, name: "Filial B ficticia", code: "FILB" } });
    await admin.yard.create({ data: { id: YARD_A2, tenant_id: TENANT_A, branch_id: BRANCH_A2, name: "Pátio B ficticio", address: "Rua B" } });
    await seedProcess(TENANT_A, processId(4), { plate: "ESC-A", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1, branchId: BRANCH_A, yardId: YARD_A, profileId: JOB_A });
    await seedProcess(TENANT_A, processId(5), { plate: "ESC-B", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1, branchId: BRANCH_A2, yardId: YARD_A2, profileId: JOB_A2 });

    const byBranch = await serviceFor(TENANT_A, USER_BRANCH).queryMovements(actorFor(TENANT_A, USER_BRANCH), filters(), { limit: 50, offset: 0 });
    assert.deepEqual(byBranch.items.map((item) => item.plate), ["ESC-A"]);
    const byYard = await serviceFor(TENANT_A, USER_YARD).queryMovements(actorFor(TENANT_A, USER_YARD), filters(), { limit: 50, offset: 0 });
    assert.deepEqual(byYard.items.map((item) => item.plate), ["ESC-A"]);
    const byAuthority = await serviceFor(TENANT_A, USER_AUTH).queryMovements(actorFor(TENANT_A, USER_AUTH), filters(), { limit: 50, offset: 0 });
    assert.deepEqual(byAuthority.items.map((item) => item.plate), ["ESC-A"]);

    const outOfScope = serviceFor(TENANT_A, USER_BRANCH);
    try {
      await outOfScope.queryMovements(actorFor(TENANT_A, USER_BRANCH), filters({ yardId: YARD_A2 }), { limit: 50, offset: 0 });
      assert.fail("pátio fora do escopo persistido deveria dar 403");
    } catch (error) {
      assert.ok(error instanceof ReportError);
      assert.equal((error as ReportError).statusCode, 403);
      assert.equal((error as ReportError).reason, "scope_forbidden");
    }
  });

  test("M13-02 T-D4: contagens reais batem com SQL independente (A1, A5)", async () => {
    await clearTenantProcesses(TENANT_A);
    await admin.vehicleType.create({ data: { id: VT_A, tenant_id: TENANT_A, name: "Carro utilitario", category: "LIGHT" } });
    await admin.vehicleType.create({ data: { id: VT_B, tenant_id: TENANT_A, name: "Motocicleta", category: "LIGHT" } });
    await seedProcess(TENANT_A, processId(10), { plate: "CNT-1", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1, vehicleTypeId: VT_A });
    await seedProcess(TENANT_A, processId(11), { plate: "CNT-2", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_2, vehicleTypeId: VT_A });
    await seedProcess(TENANT_A, processId(12), { plate: "CNT-3", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_3, vehicleTypeId: null });
    await seedProcess(TENANT_A, processId(13), { plate: "CNT-4", status: "RELEASED", enteredAt: ENTERED_OLD, vehicleTypeId: VT_A });
    await seedRelease(TENANT_A, "b1302000-c000-4000-8000-000000000001", processId(13), RELEASED_1);
    await seedProcess(TENANT_A, processId(14), { plate: "CNT-5", status: "AUCTION_CLOSED", enteredAt: ENTERED_OLD, vehicleTypeId: VT_B });
    await seedRelease(TENANT_A, "b1302000-c000-4000-8000-000000000002", processId(14), RELEASED_2);
    await seedProcess(TENANT_A, processId(15), { plate: "CNT-6", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_OLD, vehicleTypeId: null });
    await seedCharge(TENANT_A, "b1302000-d000-4000-8000-000000000001", processId(15), SETTLED);
    await seedProcess(TENANT_A, processId(16), { plate: "CNT-7", status: "AUCTIONED", enteredAt: ENTERED_1, vehicleTypeId: VT_A });
    await seedRelease(TENANT_A, "b1302000-c000-4000-8000-000000000003", processId(16), new Date("2026-12-05T12:00:00.000Z"));

    const service = serviceFor(TENANT_A, USER_A);
    const result = await service.queryMovements(actorOrgA, filters({ from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
    assert.equal(result.pagination.total, 6);
    assert.equal(result.totalVehicles, 6);

    const [entered] = await admin.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM impound_processes
      WHERE tenant_id = ${TENANT_A}::uuid AND entered_at >= ${FROM} AND entered_at < ${TO_EXCLUSIVE}
    `;
    const [exited] = await admin.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM impound_processes ip
      WHERE ip.tenant_id = ${TENANT_A}::uuid
        AND EXISTS (SELECT 1 FROM impound_releases r WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id AND r.status = 'COMPLETED' AND r.released_at >= ${FROM} AND r.released_at < ${TO_EXCLUSIVE})
    `;
    const [stillInYard] = await admin.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM impound_processes ip
      WHERE ip.tenant_id = ${TENANT_A}::uuid
        AND ip.status = ANY(${[...REPORT_IN_YARD_STATUSES]}::text[])
        AND ip.entered_at < ${TO_EXCLUSIVE}
        AND (NOT EXISTS (SELECT 1 FROM impound_releases r WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id AND r.status = 'COMPLETED' AND r.released_at IS NOT NULL)
          OR EXISTS (SELECT 1 FROM impound_releases r WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id AND r.status = 'COMPLETED' AND r.released_at >= ${TO_EXCLUSIVE}))
    `;
    const [auctionExit] = await admin.$queryRaw<Array<{ count: number }>>`
      SELECT COUNT(*)::int AS count FROM impound_processes ip
      WHERE ip.tenant_id = ${TENANT_A}::uuid
        AND ip.status = ANY(${["AUCTIONED", "AUCTION_CLOSED"]}::text[])
        AND EXISTS (SELECT 1 FROM impound_releases r WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id AND r.status = 'COMPLETED' AND r.released_at >= ${FROM} AND r.released_at < ${TO_EXCLUSIVE})
    `;
    assert.deepEqual(result.groups, {
      entered: entered!.count,
      exited: exited!.count,
      still_in_yard: stillInYard!.count,
      auction_exit: auctionExit!.count,
    });

    const independentByType = new Map<string | null, number>();
    const byTypeRows = await admin.$queryRaw<Array<{ vehicle_type_id: string | null; quantity: number }>>`
      SELECT ip.vehicle_type_id, COUNT(*)::int AS quantity
      FROM impound_processes ip
      WHERE ip.tenant_id = ${TENANT_A}::uuid
        AND ((ip.status = ANY(${["RELEASED", "RELEASED_FOR_REPAIR", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING", "CLOSED"]}::text[])
          AND EXISTS (SELECT 1 FROM impound_releases r WHERE r.tenant_id = ip.tenant_id AND r.process_id = ip.id AND r.status = 'COMPLETED' AND r.released_at >= ${FROM} AND r.released_at < ${TO_EXCLUSIVE}))
          OR (NOT (ip.status = ANY(${["RELEASED", "RELEASED_FOR_REPAIR", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING", "CLOSED"]}::text[]))
            AND EXISTS (SELECT 1 FROM process_charges c WHERE c.tenant_id = ip.tenant_id AND c.process_id = ip.id AND c.settled_at >= ${FROM} AND c.settled_at < ${TO_EXCLUSIVE}))
          OR (NOT (ip.status = ANY(${["RELEASED", "RELEASED_FOR_REPAIR", "AUCTIONED", "AUCTION_CLOSED", "DIRECT_RECYCLING", "CLOSED"]}::text[]))
            AND NOT EXISTS (SELECT 1 FROM process_charges c WHERE c.tenant_id = ip.tenant_id AND c.process_id = ip.id AND c.settled_at >= ${FROM} AND c.settled_at < ${TO_EXCLUSIVE})
            AND ip.entered_at >= ${FROM} AND ip.entered_at < ${TO_EXCLUSIVE}))
      GROUP BY ip.vehicle_type_id
    `;
    for (const row of byTypeRows) independentByType.set(row.vehicle_type_id, row.quantity);
    assert.equal(result.byVehicleType.length, independentByType.size);
    for (const entry of result.byVehicleType) assert.equal(entry.quantity, independentByType.get(entry.vehicleTypeId));
  });

  test("M13-02 T-D5: paginacao estavel com desempate por id (A17)", async () => {
    await clearTenantProcesses(TENANT_A);
    for (let index = 0; index < 25; index += 1) {
      await seedProcess(TENANT_A, processId(100 + index), { plate: `PAG-${index}`, status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1 });
    }
    const service = serviceFor(TENANT_A, USER_A);
    const collected: string[] = [];
    for (const offset of [0, 10, 20]) {
      const page = await service.queryMovements(actorOrgA, filters({ from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 10, offset });
      collected.push(...page.items.map((item) => item.id));
    }
    assert.deepEqual(collected, Array.from({ length: 25 }, (_, index) => processId(124 - index)));
  });

  test("M13-02 T-D6: date_type=auto no banco real, com os tres ramos (A3)", async () => {
    await clearTenantProcesses(TENANT_A);
    await seedProcess(TENANT_A, processId(200), { plate: "AUT-A", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_1 });
    await seedProcess(TENANT_A, processId(201), { plate: "AUT-B", status: "RELEASED", enteredAt: ENTERED_OLD });
    await seedRelease(TENANT_A, "b1302000-c000-4000-8000-000000000003", processId(201), RELEASED_1);
    await seedProcess(TENANT_A, processId(202), { plate: "AUT-C", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_OLD });
    await seedCharge(TENANT_A, "b1302000-d000-4000-8000-000000000002", processId(202), SETTLED);
    await seedProcess(TENANT_A, processId(203), { plate: "AUT-D", status: "ACTIVE_CUSTODY", enteredAt: ENTERED_OUT });
    const service = serviceFor(TENANT_A, USER_A);
    const auto = await service.queryMovements(actorOrgA, filters({ from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
    assert.deepEqual(auto.items.map((item) => item.plate).sort(), ["AUT-A", "AUT-B", "AUT-C"]);
    const entry = await service.queryMovements(actorOrgA, filters({ dateType: "entry", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
    assert.deepEqual(entry.items.map((item) => item.plate), ["AUT-A"]);
    const exit = await service.queryMovements(actorOrgA, filters({ dateType: "exit", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
    assert.deepEqual(exit.items.map((item) => item.plate), ["AUT-B"]);
    const payment = await service.queryMovements(actorOrgA, filters({ dateType: "payment", from: FROM, toExclusive: TO_EXCLUSIVE }), { limit: 50, offset: 0 });
    assert.deepEqual(payment.items.map((item) => item.plate), ["AUT-C"]);
  });

  test("M13-02 T-D9: agregacao paginada sobre base sintetica grande", async () => {
    await seedUser(TENANT_P, USER_P, "Usuario perf");
    await seedAccessScope(TENANT_P, USER_P, "ORGANIZATION", null);
    const branchP = await (await import("./helpers/yard-branch-seed.js")).insertFilialSql(admin, TENANT_P);
    await admin.yard.create({ data: { id: YARD_P, tenant_id: TENANT_P, branch_id: branchP, name: "Patio perf", address: "Rua perf" } });
    await admin.$executeRaw`
      INSERT INTO impound_processes (id, tenant_id, profile_id, yard_id, origin_authority, vehicle_plate,
        status, entered_at, regime_scope, regime_owner_notif_days, regime_notice_edict_day,
        regime_auction_eligible_day, regime_auction_edict_business_days, regime_daily_model,
        regime_daily_cap, regime_release_requirements, created_at, updated_at)
      SELECT ('b1302000-9010-4000-8000-' || lpad(i::text, 12, '0'))::uuid, ${TENANT_P}::uuid,
        ${JOB_P}::uuid, ${YARD_P}::uuid, 'PRF', 'PERF' || i, 'ACTIVE_CUSTODY', ${ENTERED_1},
        'PUBLIC_AGREEMENT', 5, 10, 60, 15, 'CALENDAR', 'SIX_MONTHS', '[]'::jsonb, now(), now()
      FROM generate_series(1, 50000) AS i
    `;
    const linhas = await admin.impoundProcess.count({ where: { tenant_id: TENANT_P } });
    assert.equal(linhas, 50_000);
    const service = serviceFor(TENANT_P, USER_P);
    const startedAt = performance.now();
    const page = await service.queryMovements(actorFor(TENANT_P, USER_P), filters(), { limit: 50, offset: 0 });
    const elapsedMs = performance.now() - startedAt;
    assert.ok(elapsedMs < 5000, `primeira pagina levou ${elapsedMs.toFixed(0)} ms (< 5000)`);
    assert.equal(page.items.length, 50);
    assert.equal(page.pagination.total, 50_000);
    assert.equal(page.totalVehicles, 50_000);
    assert.equal(page.groups.still_in_yard, 50_000);
  });
}
