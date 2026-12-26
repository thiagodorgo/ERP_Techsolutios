import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("T-02 requires DATABASE_URL and a migrated database", { skip: "PostgreSQL is required." });
} else {
  test("T-02: resumo inteiro respeita o recorte de filial; organização inteira preserva os totais", async () => {
    const [{ createPrismaClient }, { RlsPatiosDashboardRepository }, { PatiosDashboardService }] =
      await Promise.all([
        import("../src/database/pg-connection.js"),
        import("../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js"),
        import("../src/modules/patios-dashboard/patios-dashboard.service.js"),
      ]);
    const client = createPrismaClient(connectionString);
    const tenant = await client.tenant.create({
      data: { name: `Dashboard scope ${randomUUID()}`, slug: `dashboard-scope-${randomUUID()}` },
    });
    const tenantId = tenant.id;
    try {
      const seeded = await seed(client, tenantId);
      const actor = {
        tenantId,
        userId: randomUUID(),
        roles: ["manager" as const],
        permissions: ["impound:read" as const],
      };
      const repository = new RlsPatiosDashboardRepository(client);
      const branchService = new PatiosDashboardService(repository, {
        listByUserForTenant: async () => [{ scope_type: "BRANCH", branch_id: seeded.branchAId }],
      });
      const organizationService = new PatiosDashboardService(repository, {
        listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }],
      });
      const now = new Date("2026-12-18T12:00:00.000Z");

      const scoped = await branchService.getSummary(actor, { now });
      assert.deepEqual(scoped.occupancy.map((row) => row.yardId), [seeded.yardAId]);
      assert.equal(scoped.totalProcesses, 1);
      assert.equal(scoped.processesByPhase.CUSTODY, 1);
      assert.equal(scoped.processesByPhase.AUCTION, 0);
      assert.equal(scoped.overdueNotifications, 1);
      assert.equal(scoped.releaseQueueDepth, 1);
      assert.equal(scoped.openLots, 0);
      assert.equal(scoped.auctionRevenue.currentMonthTotal, "100.00");
      assert.equal(scoped.auctionRevenue.grandTotal, "100.00");
      assert.deepEqual(scoped.auctionRevenue.byBeneficiary, [
        { beneficiaryKind: "AUCTION_COST", totalAmount: "100.00" },
      ]);
      assert.ok(scoped.deadlineAlerts.length > 0, "o processo do recorte deve gerar alerta de prazo");
      assert.ok(scoped.deadlineAlerts.every((alert) => alert.processId === seeded.processAId));

      const organization = await organizationService.getSummary(actor, { now });
      assert.equal(organization.occupancy.length, 2);
      assert.equal(organization.totalProcesses, 2);
      assert.equal(organization.overdueNotifications, 2);
      assert.equal(organization.releaseQueueDepth, 2);
      assert.equal(organization.openLots, 1);
      assert.equal(organization.auctionRevenue.currentMonthTotal, "1000.00");
      assert.equal(organization.auctionRevenue.grandTotal, "1000.00");
      assert.ok(organization.deadlineAlerts.some((alert) => alert.processId === seeded.processBId));
    } finally {
      await teardown(client, tenantId);
    }
  });
}

type Client = import("@prisma/client").PrismaClient;

async function seed(client: Client, tenantId: string) {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, tenantId, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope)
      VALUES (${tenantId}::uuid, 'Perfil dashboard', 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const branches = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code)
      VALUES (${tenantId}::uuid, 'Filial A', 'A'), (${tenantId}::uuid, 'Filial B', 'B') RETURNING id
    `;
    const [branchA, branchB] = branches;
    const yards = await tx.$queryRaw<Array<{ id: string; branch_id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address)
      VALUES
        (${tenantId}::uuid, ${branchA.id}::uuid, 'Pátio A', 'Rua A'),
        (${tenantId}::uuid, ${branchB.id}::uuid, 'Pátio B', 'Rua B')
      RETURNING id, branch_id
    `;
    const yardA = yards.find((yard) => yard.branch_id === branchA.id)!;
    const yardB = yards.find((yard) => yard.branch_id === branchB.id)!;
    const areas = await tx.$queryRaw<Array<{ id: string; yard_id: string }>>`
      INSERT INTO yard_areas (tenant_id, yard_id, kind, name)
      VALUES
        (${tenantId}::uuid, ${yardA.id}::uuid, 'BLOCK', 'Área A'),
        (${tenantId}::uuid, ${yardB.id}::uuid, 'BLOCK', 'Área B')
      RETURNING id, yard_id
    `;
    const areaA = areas.find((area) => area.yard_id === yardA.id)!;
    const areaB = areas.find((area) => area.yard_id === yardB.id)!;

    const processes = await tx.$queryRaw<Array<{ id: string; branch_id: string }>>`
      INSERT INTO impound_processes (
        tenant_id, profile_id, yard_id, branch_id, origin_authority, vehicle_unidentified,
        unidentified_reason, status, entered_at, regime_scope, regime_owner_notif_days,
        regime_notice_edict_day, regime_auction_eligible_day, regime_auction_edict_business_days,
        regime_daily_model, regime_daily_cap, regime_release_requirements
      ) VALUES
        (${tenantId}::uuid, ${profile.id}::uuid, ${yardA.id}::uuid, ${branchA.id}::uuid, 'Autoridade', true,
         'Sem placa', 'ACTIVE_CUSTODY', '2026-11-01T12:00:00Z'::timestamptz, 'PUBLIC_AGREEMENT', 1, 2, 30, 5,
         'CALENDAR_DAY', '0', '{}'::jsonb),
        (${tenantId}::uuid, ${profile.id}::uuid, ${yardB.id}::uuid, ${branchB.id}::uuid, 'Autoridade', true,
         'Sem placa', 'LOTTED', '2026-11-01T12:00:00Z'::timestamptz, 'PUBLIC_AGREEMENT', 1, 2, 30, 5,
         'CALENDAR_DAY', '0', '{}'::jsonb)
      RETURNING id, branch_id
    `;
    const processA = processes.find((process) => process.branch_id === branchA.id)!;
    const processB = processes.find((process) => process.branch_id === branchB.id)!;

    await tx.$executeRaw`
      INSERT INTO yard_spots (tenant_id, area_id, code, status, current_process_id)
      VALUES
        (${tenantId}::uuid, ${areaA.id}::uuid, 'A-1', 'OCCUPIED', ${processA.id}::uuid),
        (${tenantId}::uuid, ${areaB.id}::uuid, 'B-1', 'OCCUPIED', ${processB.id}::uuid)
    `;
    await tx.$executeRaw`
      INSERT INTO process_notifications (tenant_id, process_id, kind, status, due_at)
      VALUES
        (${tenantId}::uuid, ${processA.id}::uuid, 'OWNER_INITIAL', 'DUE', '2026-12-01T12:00:00Z'::timestamptz),
        (${tenantId}::uuid, ${processB.id}::uuid, 'OWNER_INITIAL', 'DUE', '2026-12-01T12:00:00Z'::timestamptz)
    `;
    await tx.$executeRaw`
      INSERT INTO impound_releases (tenant_id, process_id, status)
      VALUES
        (${tenantId}::uuid, ${processA.id}::uuid, 'IN_PROGRESS'),
        (${tenantId}::uuid, ${processB.id}::uuid, 'IN_PROGRESS')
    `;
    await tx.$executeRaw`
      INSERT INTO auction_attempts (tenant_id, process_id, round_number, outcome, sold_amount)
      VALUES (${tenantId}::uuid, ${processA.id}::uuid, 1, 'SOLD', 100.00),
        (${tenantId}::uuid, ${processB.id}::uuid, 1, 'SOLD', 900.00)
    `;
    const settlements = await tx.$queryRaw<Array<{ id: string; process_id: string }>>`
      INSERT INTO settlements (tenant_id, process_id, sold_round, hammer_amount, status)
      VALUES
        (${tenantId}::uuid, ${processA.id}::uuid, 1, '100.00', 'DISTRIBUTED'),
        (${tenantId}::uuid, ${processB.id}::uuid, 1, '900.00', 'DISTRIBUTED')
      RETURNING id, process_id
    `;
    const settlementA = settlements.find((row) => row.process_id === processA.id)!;
    const settlementB = settlements.find((row) => row.process_id === processB.id)!;
    await tx.$executeRaw`
      INSERT INTO settlement_allocations (tenant_id, settlement_id, process_id, order_seq, beneficiary_kind, amount, created_at)
      VALUES
        (${tenantId}::uuid, ${settlementA.id}::uuid, ${processA.id}::uuid, 1, 'AUCTION_COST', '100.00', '2026-12-10T12:00:00Z'::timestamptz),
        (${tenantId}::uuid, ${settlementB.id}::uuid, ${processB.id}::uuid, 1, 'OWNER_BALANCE', '900.00', '2026-12-10T12:00:00Z'::timestamptz)
    `;
    return {
      branchAId: branchA.id,
      yardAId: yardA.id,
      processAId: processA.id,
      processBId: processB.id,
    };
  });
}

async function teardown(client: Client, tenantId: string): Promise<void> {
  try {
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      for (const table of [
        "settlement_allocations",
        "settlements",
        "auction_attempts",
        "impound_releases",
        "process_notifications",
        "yard_spots",
        "impound_processes",
        "yard_areas",
        "yards",
        "branches",
        "jurisdiction_profiles",
        "audit_logs",
      ]) {
        await tx.$executeRawUnsafe(`DELETE FROM ${table} WHERE tenant_id = '${tenantId}'::uuid`);
      }
    });
    await client.tenant.deleteMany({ where: { id: tenantId } });
  } finally {
    await client.$disconnect();
  }
}
