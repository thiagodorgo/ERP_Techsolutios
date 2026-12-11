import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

// B-LEG-M01-11 (fatia 11a) — analítico do painel de pátios: caminho PostgreSQL.
// Cobre T-09..T-11 do plano. A prova por mutação (M-01/M-03/M-05/M-07) executa este arquivo; a presença do
// grupo/filtro é o que difere da suíte de M13-06 que já existia.
const connectionString = process.env.DATABASE_URL;

const PERMISSION = "impound:read_dashboard";
const GLOBAL_ROLES = [
  "legacy_consultation",
  "legacy_management_consultation",
  "legacy_release_operator",
  "legacy_unit_authority_manager",
  "legacy_unit_manager",
  "legacy_yard_operator",
  "legacy_yard_supervisor",
] as const;

type BootstrapClient = Awaited<ReturnType<typeof bootstrap>>["client"];
type TenantCtx = {
  tenantId: string;
  profileId: string;
  yardIds: string[];
  branchIds: string[];
};

function uniq(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function actorOf(ctx: TenantCtx) {
  return {
    tenantId: ctx.tenantId,
    userId: "00000000-0000-4000-8000-000000000001",
    roles: ["manager"],
    permissions: ["impound:read"],
  };
}

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, { RlsPrismaImpoundRepository }, { RlsPatiosDashboardRepository }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/modules/impound/impound-prisma.repository.js"),
    import("../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js"),
  ]);
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  const client = createPrismaClient(connection);
  const repo = new RlsPrismaImpoundRepository(client);
  return {
    client,
    dashboard: new RlsPatiosDashboardRepository(client),
    impound: new ImpoundService(repo),
  };
}

async function seedTenant(client: BootstrapClient, suffix: string): Promise<TenantCtx> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Patios Analytics ${suffix}`, slug: `patios-analytics-${suffix}` } });
  const ids = await withTenantRls(client, tenant.id, async (tx) => {
    const [profile] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    const [branch1] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenant.id}::uuid, ${`Filial 1 ${suffix}`}, ${`F1-${suffix}`}) RETURNING id
    `;
    const [branch2] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO branches (tenant_id, name, code) VALUES (${tenant.id}::uuid, ${`Filial 2 ${suffix}`}, ${`F2-${suffix}`}) RETURNING id
    `;
    const [yard1] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address) VALUES (${tenant.id}::uuid, ${branch1.id}::uuid, ${`Pátio 1 ${suffix}`}, 'Rua A, 1') RETURNING id
    `;
    const [yard2] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO yards (tenant_id, branch_id, name, address) VALUES (${tenant.id}::uuid, ${branch2.id}::uuid, ${`Pátio 2 ${suffix}`}, 'Rua B, 2') RETURNING id
    `;
    return {
      profileId: profile.id as string,
      branchIds: [branch1.id, branch2.id] as string[],
      yardIds: [yard1.id, yard2.id] as string[],
    };
  });

  return { tenantId: tenant.id, ...ids };
}

async function seedProcess(
  client: BootstrapClient,
  ctx: TenantCtx,
  input: { plate: string; status: string; enteredAt: Date; yardId?: string; branchId?: string; frozenAt?: Date },
): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const [proc] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_unidentified, status, entered_at, yard_id, branch_id, frozen_at, custody_seq_head, custody_hash_head)
      VALUES
        (${ctx.tenantId}::uuid, ${ctx.profileId}::uuid, 'Autoridade', ${input.plate}, false, ${input.status}, ${input.enteredAt}, ${input.yardId ?? null}::uuid, ${input.branchId ?? null}::uuid, ${input.frozenAt ?? null}, 1, ${"a".repeat(64)})
      RETURNING id
    `;
    await tx.$executeRaw`
      INSERT INTO custody_events (tenant_id, process_id, seq, type, payload, occurred_at, prev_hash, hash)
      VALUES (${ctx.tenantId}::uuid, ${proc.id}::uuid, 1, 'STATUS_CHANGE', '{"from":null,"to":"IN_REMOVAL"}'::jsonb, ${input.enteredAt}, ${"b".repeat(64)}, ${"a".repeat(64)})
    `;
    return proc.id as string;
  });
}

async function seedRelease(client: BootstrapClient, ctx: TenantCtx, processId: string, releasedAt: Date): Promise<void> {
  const { withTenantRls } = await import("../src/database/rls.js");
  await withTenantRls(client, ctx.tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO impound_releases (tenant_id, process_id, status, released_at, settled_total)
      VALUES (${ctx.tenantId}::uuid, ${processId}::uuid, 'COMPLETED', ${releasedAt}, 0)
    `;
  });
}

async function seedProcessExit(client: BootstrapClient, ctx: TenantCtx, processId: string, exitAt: Date): Promise<void> {
  const { withTenantRls } = await import("../src/database/rls.js");
  await withTenantRls(client, ctx.tenantId, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO process_exits
        (tenant_id, process_id, kind, destination_type, destination_label, exit_at, recorded_at)
      VALUES
        (${ctx.tenantId}::uuid, ${processId}::uuid, 'OTHER_DESTINATION', 'OTHER', 'Pátio destino', ${exitAt}, ${exitAt})
    `;
  });
}

function statsInputFor(
  ctx: TenantCtx,
  options: { allowedYardIds?: string[]; allowedBranchIds?: string[] } = {},
) {
  return {
    tenantId: ctx.tenantId,
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    start: new Date("2026-11-01T00:00:00.000Z"),
    endExclusive: new Date("2026-12-01T00:00:00.000Z"),
    cutoff: new Date("2026-11-30T23:59:59.999Z"),
    analyticsType: "situation" as const,
    analyticsNow: new Date("2026-12-15T12:00:00.000Z"),
    ...(options.allowedYardIds ? { allowedYardIds: options.allowedYardIds } : {}),
    ...(options.allowedBranchIds ? { allowedBranchIds: options.allowedBranchIds } : {}),
  };
}

function groupCount(statistics: any, key: string): number {
  const group = statistics.groups.find((candidate: any) => candidate.key === key);
  assert.ok(group, `grupo ${key} presente`);
  return group.count;
}

async function teardown(client: BootstrapClient, tenantId: string): Promise<void> {
  try {
    await client.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
      await tx.$executeRawUnsafe(`DELETE FROM process_exits WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_releases WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM custody_events WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM yards WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM branches WHERE tenant_id = '${tenantId}'::uuid`);
      await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    });
    await client.tenant.deleteMany({ where: { id: tenantId } });
  } finally {
    await client.$disconnect();
  }
}

if (!connectionString) {
  test("Patios dashboard analytics -db requires DATABASE_URL", {
    skip: "Set DATABASE_URL, start PostgreSQL and run migrations to execute this test.",
  });
} else {
  test("T-09 · statistics_db_group_equals_paginated_detail", async () => {
    const { client, dashboard, impound } = await bootstrap(connectionString);
    const a = await seedTenant(client, `ta-${uniq()}`);
    const b = await seedTenant(client, `tb-${uniq()}`);
    try {
      await seedProcess(client, a, { plate: "A1", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[0] });
      await seedProcess(client, a, { plate: "A2", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-06T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[0] });
      await seedProcess(client, a, { plate: "A3", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-10-30T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[0] });
      await seedProcess(client, a, { plate: "A4", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-12-01T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[0] });
      await seedProcess(client, a, { plate: "E1", status: "RECEPTION", enteredAt: new Date("2026-11-30T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[0] });
      await seedProcess(client, a, { plate: "R1", status: "RECEPTION", enteredAt: new Date("2026-11-07T12:00:00.000Z"), yardId: a.yardIds[1], branchId: a.branchIds[1] });
      await seedProcess(client, b, { plate: "B1", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T12:00:00.000Z"), yardId: b.yardIds[0], branchId: b.branchIds[0] });

      const statsA = await dashboard.getStatistics(statsInputFor(a));
      assert.equal(groupCount(statsA, "situation:active_custody"), 2, "somente as entradas de novembro do tenant A");
      assert.equal(groupCount(statsA, "situation:reception"), 2);

      let page = await impound.list(actorOf(a), {
        group: "situation:active_custody",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        period_field: "entry",
        limit: 1,
        offset: 0,
      });
      assert.equal(page.total, 2, "a lista paginada bate com o grupo do dashboard");
      const ids = new Set<string>(page.items.map((item) => item.id));
      page = await impound.list(actorOf(a), {
        group: "situation:active_custody",
        period_start: "2026-11-01",
        period_end: "2026-11-30",
        period_field: "entry",
        limit: 1,
        offset: 1,
      });
      page.items.forEach((item) => ids.add(item.id));
      assert.equal(ids.size, 2, "nenhuma linha duplicada entre páginas");

      const statsB = await dashboard.getStatistics(statsInputFor(b));
      assert.equal(groupCount(statsB, "situation:active_custody"), 1, "B não vê os processos de A");
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
    }
  });

  test("T-10 · dashboard_db_scope_and_rls", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const a = await seedTenant(client, `scope-a-${uniq()}`);
    const b = await seedTenant(client, `scope-b-${uniq()}`);
    try {
      await seedProcess(client, a, { plate: "S1", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[0] });
      await seedProcess(client, a, { plate: "S2", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-06T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[1] });
      await seedProcess(client, a, { plate: "S3", status: "RECEPTION", enteredAt: new Date("2026-11-07T12:00:00.000Z"), yardId: a.yardIds[1], branchId: a.branchIds[1] });
      await seedProcess(client, b, { plate: "S4", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T12:00:00.000Z"), yardId: b.yardIds[0], branchId: b.branchIds[0] });

      const onlyYard1 = await dashboard.getStatistics(statsInputFor(a, { allowedYardIds: [a.yardIds[0]] }));
      assert.equal(groupCount(onlyYard1, "situation:active_custody"), 2);
      assert.equal(groupCount(onlyYard1, "situation:reception"), 0);

      const onlyBranch1 = await dashboard.getStatistics(statsInputFor(a, { allowedBranchIds: [a.branchIds[0]] }));
      assert.equal(groupCount(onlyBranch1, "situation:active_custody"), 1);
      assert.equal(groupCount(onlyBranch1, "situation:reception"), 0);

      const onlyMissingYard = await dashboard.getStatistics(
        statsInputFor(a, { allowedYardIds: ["00000000-0000-4000-8000-000000000000"] }),
      );
      assert.equal(onlyMissingYard.indicators.find((indicator) => indicator.key === "apprehended")?.count, 0);

      const tenantBWithYardOfA = await dashboard.getStatistics(statsInputFor(b, { allowedYardIds: [a.yardIds[0]] }));
      assert.equal(tenantBWithYardOfA.indicators.find((indicator) => indicator.key === "apprehended")?.count, 0, "tenant B não vê pátio do tenant A");
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
    }
  });

  test("T-11 · dashboard_db_exit_date_and_grants", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const a = await seedTenant(client, `grants-${uniq()}`);
    try {
      const transferred = await seedProcess(client, a, {
        plate: "G1",
        status: "TRANSFERRED_OUT",
        enteredAt: new Date("2026-11-10T12:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
        frozenAt: new Date("2026-11-20T12:00:00.000Z"),
      });
      await seedProcessExit(client, a, transferred, new Date("2026-11-20T12:00:00.000Z"));
      const released = await seedProcess(client, a, {
        plate: "G2",
        status: "RELEASED",
        enteredAt: new Date("2026-11-11T12:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });
      await seedRelease(client, a, released, new Date("2026-11-21T12:00:00.000Z"));

      const stats = await dashboard.getStatistics(statsInputFor(a));
      assert.equal(stats.indicators.find((indicator) => indicator.key === "released")?.count, 2, "saída física do 01 + liberação completada também do 01? não: são 2 saídas distintas");
      assert.equal(stats.legacyCards?.retired, 2, "retirados conta os dois processos com data de saída física");
      assert.equal(
        stats.analyticalList.find((row) => row.processId === transferred)?.exitDate,
        "2026-11-20",
        "process_exits.exit_at é a data canônica da saída outro destino",
      );

      const permissionRows = await client.$queryRawUnsafe<Array<{ key: string }>>(
        "SELECT key FROM permissions WHERE key = $1",
        PERMISSION,
      );
      assert.deepEqual(permissionRows, [{ key: PERMISSION }]);
      const grants = await client.$queryRawUnsafe<Array<{ key: string }>>(
        `SELECT r.key
           FROM role_permissions rp
           JOIN roles r ON r.id = rp.role_id
           JOIN permissions p ON p.id = rp.permission_id
          WHERE p.key = $1 AND r.tenant_id IS NULL AND r.key = ANY($2::text[])
          ORDER BY r.key`,
        PERMISSION,
        GLOBAL_ROLES,
      );
      assert.deepEqual(grants.map((row) => row.key), GLOBAL_ROLES, "grant persistente concedido aos perfis principais globais");
    } finally {
      await teardown(client, a.tenantId);
    }
  });
}