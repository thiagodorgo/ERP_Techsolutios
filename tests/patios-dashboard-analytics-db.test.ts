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
  profileIds: string[];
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

function actorFor(ctx: TenantCtx, permissions: readonly string[]): any {
  return {
    tenantId: ctx.tenantId,
    userId: "00000000-0000-4000-8000-000000000001",
    roles: ["manager"],
    permissions,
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
    impoundRepo: repo,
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
    const [profile2] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil 2 ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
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
      profileIds: [profile.id, profile2.id] as string[],
      branchIds: [branch1.id, branch2.id] as string[],
      yardIds: [yard1.id, yard2.id] as string[],
    };
  });

  return { tenantId: tenant.id, ...ids };
}

async function seedProcess(
  client: BootstrapClient,
  ctx: TenantCtx,
  input: { plate: string; status: string; enteredAt: Date; yardId?: string; branchId?: string; frozenAt?: Date; profileId?: string },
): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const [proc] = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_unidentified, status, entered_at, yard_id, branch_id, frozen_at, custody_seq_head, custody_hash_head)
      VALUES
        (${ctx.tenantId}::uuid, ${input.profileId ?? ctx.profileId}::uuid, 'Autoridade', ${input.plate}, false, ${input.status}, ${input.enteredAt}, ${input.yardId ?? null}::uuid, ${input.branchId ?? null}::uuid, ${input.frozenAt ?? null}, 1, ${"a".repeat(64)})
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
  options: {
    allowedYardIds?: string[];
    allowedBranchIds?: string[];
    allowedProfileIds?: string[];
    requestedYardId?: string;
    organizationWide?: boolean;
    start?: Date;
    endExclusive?: Date;
    analyticsNow?: Date;
    startDate?: string;
    endDate?: string;
  } = {},
) {
  return {
    tenantId: ctx.tenantId,
    startDate: options.startDate ?? "2026-11-01",
    endDate: options.endDate ?? "2026-11-30",
    start: options.start ?? new Date("2026-11-01T00:00:00.000Z"),
    endExclusive: options.endExclusive ?? new Date("2026-12-01T00:00:00.000Z"),
    cutoff: options.endExclusive ?? new Date("2026-11-30T23:59:59.999Z"),
    analyticsType: "situation" as const,
    analyticsNow: options.analyticsNow ?? new Date("2026-12-15T12:00:00.000Z"),
    ...(options.allowedYardIds ? { allowedYardIds: options.allowedYardIds } : {}),
    ...(options.allowedBranchIds ? { allowedBranchIds: options.allowedBranchIds } : {}),
    ...(options.allowedProfileIds ? { allowedProfileIds: options.allowedProfileIds } : {}),
    ...(options.requestedYardId ? { requestedYardId: options.requestedYardId } : {}),
  };
}

function groupCount(statistics: any, key: string): number {
  const group = statistics.groups.find((candidate: any) => candidate.key === key);
  assert.ok(group, `grupo ${key} presente`);
  return group.count;
}

type ScopeRow = {
  scope_type: string;
  branch_id?: string | null;
  yard_id?: string | null;
  team_id?: string | null;
  jurisdiction_profile_id?: string | null;
};

function yardScopeRow(yardId: string): ScopeRow {
  return { scope_type: "YARD", yard_id: yardId };
}

function branchScopeRow(branchId: string): ScopeRow {
  return { scope_type: "BRANCH", branch_id: branchId };
}

function authorityScopeRow(profileId: string): ScopeRow {
  return { scope_type: "AUTHORITY", jurisdiction_profile_id: profileId };
}

async function scopedImpound(impoundRepo: any, rows: ScopeRow[]) {
  const { ImpoundService } = await import("../src/modules/impound/impound.service.js");
  return new ImpoundService(impoundRepo, undefined, {
    async listByUserForTenant(): Promise<ScopeRow[]> {
      return rows;
    },
  });
}

async function scopedPatiosDashboard(dashboardRepo: any, rows: ScopeRow[]) {
  const { PatiosDashboardService } = await import("../src/modules/patios-dashboard/patios-dashboard.service.js");
  return new PatiosDashboardService(dashboardRepo, {
    async listByUserForTenant(): Promise<ScopeRow[]> {
      return rows;
    },
  });
}

function indicatorOf(statistics: any, key: string): any {
  const indicator = statistics.indicators.find((candidate: any) => candidate.key === key);
  assert.ok(indicator, `indicador ${key} presente`);
  return indicator;
}

async function seedVolta848Fixture(client: BootstrapClient, ctx: TenantCtx) {
  const y1active = await seedProcess(client, ctx, {
    plate: "VA1",
    status: "ACTIVE_CUSTODY",
    enteredAt: new Date("2026-11-05T12:00:00.000Z"),
    yardId: ctx.yardIds[0],
    branchId: undefined,
    profileId: ctx.profileId,
  });
  const y1out = await seedProcess(client, ctx, {
    plate: "VA2",
    status: "TRANSFERRED_OUT",
    enteredAt: new Date("2026-11-06T12:00:00.000Z"),
    yardId: ctx.yardIds[0],
    branchId: undefined,
    frozenAt: new Date("2026-11-20T12:00:00.000Z"),
    profileId: ctx.profileId,
  });
  await seedProcessExit(client, ctx, y1out, new Date("2026-11-20T12:00:00.000Z"));

  const y2released = await seedProcess(client, ctx, {
    plate: "VA3",
    status: "RELEASED",
    enteredAt: new Date("2026-11-07T12:00:00.000Z"),
    yardId: ctx.yardIds[1],
    branchId: ctx.branchIds[1],
    profileId: ctx.profileIds[1],
  });
  await seedRelease(client, ctx, y2released, new Date("2026-11-21T12:00:00.000Z"));

  const y2exited = await seedProcess(client, ctx, {
    plate: "VA4",
    status: "TRANSFERRED_OUT",
    enteredAt: new Date("2026-11-08T12:00:00.000Z"),
    yardId: ctx.yardIds[1],
    branchId: ctx.branchIds[0],
    frozenAt: new Date("2026-11-22T12:00:00.000Z"),
    profileId: ctx.profileIds[1],
  });
  await seedProcessExit(client, ctx, y2exited, new Date("2026-11-22T12:00:00.000Z"));

  return { y1: [y1active, y1out], y2: [y2released, y2exited] };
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
      assert.equal(groupCount(onlyBranch1, "situation:active_custody"), 2);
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
  test("T-V848-01 · volta848_scope_yard_branch_authority_matches_impound_list_nobypass", async () => {
    const { client, dashboard, impound, impoundRepo } = await bootstrap(connectionString);
    const a = await seedTenant(client, `va-scope-${uniq()}`);
    const b = await seedTenant(client, `vb-scope-${uniq()}`);
    try {
      const ids = await seedVolta848Fixture(client, a);
      await seedProcess(client, b, {
        plate: "VB1",
        status: "ACTIVE_CUSTODY",
        enteredAt: new Date("2026-11-05T12:00:00.000Z"),
        yardId: b.yardIds[0],
        branchId: b.branchIds[0],
      });

      const org = await dashboard.getStatistics(statsInputFor(a));
      assert.equal(indicatorOf(org, "apprehended").count, 4);
      assert.equal(indicatorOf(org, "released").count, 3);
      assert.equal(org.legacyCards?.retired, 3);
      assert.equal(org.legacyCards?.inYard, 1);

      const orgYard = await dashboard.getStatistics(statsInputFor(a, { requestedYardId: a.yardIds[0] }));
      assert.equal(indicatorOf(orgYard, "apprehended").count, 2);
      assert.equal(indicatorOf(orgYard, "released").count, 1);
      assert.equal(orgYard.legacyCards?.retired, 1);
      assert.equal(orgYard.legacyCards?.inYard, 1);

      const yard = await dashboard.getStatistics(statsInputFor(a, { allowedYardIds: [a.yardIds[0]] }));
      assert.equal(indicatorOf(yard, "apprehended").count, 2);
      assert.equal(indicatorOf(yard, "released").count, 1);
      assert.equal(yard.legacyCards?.retired, 1);
      assert.equal(yard.legacyCards?.inYard, 1);
      assert.deepEqual(new Set(yard.analyticalList.map((row) => row.processId)), new Set(ids.y1));

      const branch = await dashboard.getStatistics(statsInputFor(a, { allowedBranchIds: [a.branchIds[0]] }));
      assert.equal(indicatorOf(branch, "apprehended").count, 2);
      assert.equal(indicatorOf(branch, "released").count, 1);
      assert.equal(branch.legacyCards?.retired, 1);
      assert.equal(branch.legacyCards?.inYard, 1);
      assert.deepEqual(new Set(branch.analyticalList.map((row) => row.processId)), new Set(ids.y1));

      const authority = await dashboard.getStatistics(statsInputFor(a, { allowedProfileIds: [a.profileId] }));
      assert.equal(indicatorOf(authority, "apprehended").count, 2);
      assert.equal(indicatorOf(authority, "released").count, 1);
      assert.equal(authority.legacyCards?.retired, 1);
      assert.equal(authority.legacyCards?.inYard, 1);
      assert.deepEqual(new Set(authority.analyticalList.map((row) => row.processId)), new Set(ids.y1));

      const union = await dashboard.getStatistics(
        statsInputFor(a, { allowedYardIds: [a.yardIds[0]], allowedProfileIds: [a.profileIds[1]] }),
      );
      assert.equal(indicatorOf(union, "apprehended").count, 4, "duas dimensões disjuntas viram união, nunca AND");

      const empty = await dashboard.getStatistics(statsInputFor(a, { allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [] }));
      assert.equal(indicatorOf(empty, "apprehended").count, 0);
      assert.equal(empty.legacyCards?.retired, 0);
      assert.equal(empty.legacyCards?.inYard, 0);

      const orgList = await impound.list(actorOf(a), {});
      assert.equal(orgList.total, 4, "lista org-wide é o oráculo para o painel org-wide");
      const yardList = await (await scopedImpound(impoundRepo, [yardScopeRow(a.yardIds[0])])).list(actorOf(a), {});
      assert.equal(yardList.total, 2);
      assert.deepEqual(new Set(yardList.items.map((item) => item.id)), new Set(ids.y1));
      const branchList = await (await scopedImpound(impoundRepo, [branchScopeRow(a.branchIds[0])])).list(actorOf(a), {});
      assert.equal(branchList.total, 2, "a filial do pátio (não a filial própria do processo) é o recorte canônico");
      assert.deepEqual(new Set(branchList.items.map((item) => item.id)), new Set(ids.y1));
      const authorityList = await (await scopedImpound(impoundRepo, [authorityScopeRow(a.profileId)])).list(actorOf(a), {});
      assert.equal(authorityList.total, 2);
      assert.deepEqual(new Set(authorityList.items.map((item) => item.id)), new Set(ids.y1));
      const unionList = await (
        await scopedImpound(impoundRepo, [yardScopeRow(a.yardIds[0]), authorityScopeRow(a.profileIds[1])])
      ).list(actorOf(a), {});
      assert.equal(unionList.total, 4);

      const bStats = await dashboard.getStatistics(statsInputFor(b));
      assert.equal(indicatorOf(bStats, "apprehended").count, 1, "organização B não vê processos de A");
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
    }
  });
  test("T-V848-03 · volta848_raw_queries_apply_all_scope_dimensions", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const a = await seedTenant(client, `vr-scope-${uniq()}`);
    try {
      const { buildImpoundAccessScopeWhere } = await import("../src/modules/impound/impound-prisma.repository.js");
      assert.deepEqual(
        buildImpoundAccessScopeWhere({ allowedYardIds: [a.yardIds[0]] }),
        { OR: [{ yard_id: { in: [a.yardIds[0]] } }] },
        "uma dimensão presente é um OR de uma só perna",
      );
      assert.deepEqual(
        buildImpoundAccessScopeWhere({ allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [] }),
        { id: { in: [] } },
        "as três dimensões vazias NEGAM explicitamente (nunca { OR: [] }, que vira verdadeiro dentro de AND no Prisma 7.8)",
      );
      assert.equal(buildImpoundAccessScopeWhere({}), undefined, "ausência das três dimensões é organization-wide");

      const ids = await seedVolta848Fixture(client, a);
      for (const scoped of [
        statsInputFor(a, { allowedYardIds: [a.yardIds[0]] }),
        statsInputFor(a, { allowedBranchIds: [a.branchIds[0]] }),
        statsInputFor(a, { allowedProfileIds: [a.profileId] }),
      ]) {
        const stats = await dashboard.getStatistics(scoped);
        assert.equal(indicatorOf(stats, "apprehended").count, 2);
        assert.equal(indicatorOf(stats, "released").count, 1);
        assert.equal(stats.legacyCards?.retired, 1);
        assert.equal(stats.legacyCards?.inYard, 1);
        assert.equal(stats.legacyCards?.totalEntries12m, 2);
        assert.equal(stats.twelveMonthEntries?.find((point) => point.month === "2026-11")?.entries, 2);
        assert.deepEqual(new Set(stats.analyticalList.map((row) => row.processId)), new Set(ids.y1));
      }

      const union = await dashboard.getStatistics(
        statsInputFor(a, { allowedYardIds: [a.yardIds[0]], allowedProfileIds: [a.profileIds[1]] }),
      );
      assert.equal(indicatorOf(union, "apprehended").count, 4);
      assert.deepEqual(new Set(union.analyticalList.map((row) => row.processId)), new Set([...ids.y1, ...ids.y2]));

      const org = await dashboard.getStatistics(statsInputFor(a));
      assert.equal(indicatorOf(org, "apprehended").count, 4);
      const empty = await dashboard.getStatistics(statsInputFor(a, { allowedYardIds: [] }));
      assert.equal(indicatorOf(empty, "apprehended").count, 0);
      const allEmpty = await dashboard.getStatistics(statsInputFor(a, { allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [] }));
      assert.equal(indicatorOf(allEmpty, "apprehended").count, 0);
    } finally {
      await teardown(client, a.tenantId);
    }
  });
  test("T-V848-02 · volta848_export_matches_scoped_panel", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const a = await seedTenant(client, `vx-export-${uniq()}`);
    try {
      const ids = await seedVolta848Fixture(client, a);
      await client.user.create({
        data: {
          id: "00000000-0000-4000-8000-000000000001",
          tenant_id: a.tenantId,
          name: "Export Actor",
          email: `export-${uniq()}@example.test`,
          status: "active",
        },
      });
      const cases = [
        { rows: [yardScopeRow(a.yardIds[0])], permissions: ["impound:read", "reports:export"], expected: ids.y1 },
        { rows: [branchScopeRow(a.branchIds[0])], permissions: ["impound:read", "reports:export"], expected: ids.y1 },
        { rows: [authorityScopeRow(a.profileId)], permissions: ["impound:read", "reports:export"], expected: ids.y1 },
      ];
      for (const item of cases) {
        const stats = await dashboard.getStatistics(
          item.rows[0].scope_type === "YARD"
            ? statsInputFor(a, { allowedYardIds: [item.rows[0].yard_id!] })
            : item.rows[0].scope_type === "BRANCH"
              ? statsInputFor(a, { allowedBranchIds: [item.rows[0].branch_id!] })
              : statsInputFor(a, { allowedProfileIds: [item.rows[0].jurisdiction_profile_id!] }),
        );
        const service = await scopedPatiosDashboard(dashboard, item.rows);
        for (const format of ["csv", "xlsx"] as const) {
          const file = await service.exportStatistics(actorFor(a, item.permissions), {
            period: { startDate: "2026-11-01", endDate: "2026-11-30" },
            format,
          });
          assert.equal(file.rowCount, stats.analyticalList.length);
          assert.equal(file.rowCount, item.expected.length);
          if (format === "csv") {
            const text = file.body.toString("utf8");
            for (const id of item.expected) assert.ok(!text.includes(id), "CSV não vaza UUID interno");
          } else {
            assert.equal(file.body.subarray(0, 2).toString("ascii"), "PK");
          }
        }
      }
      await client.auditLog.deleteMany({ where: { tenant_id: a.tenantId } });
      await client.user.deleteMany({ where: { id: "00000000-0000-4000-8000-000000000001" } });
    } finally {
      await teardown(client, a.tenantId);
    }
  });


  test("T-V848-05 · volta848_business_day_window_is_consistent", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const a = await seedTenant(client, `vj-window-${uniq()}`);
    try {
      const { resolveStatisticsWindow } = await import("../src/modules/patios-dashboard/patios-dashboard.service.js");
      const window = resolveStatisticsWindow({ startDate: "2026-11-30", endDate: "2026-12-31" });
      const beforeDate = new Date("2027-01-01T03:00:00.000Z");
      const p1 = await seedProcess(client, a, {
        plate: "VJ1",
        status: "ACTIVE_CUSTODY",
        enteredAt: new Date("2026-12-01T01:30:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });
      const p2 = await seedProcess(client, a, {
        plate: "VJ2",
        status: "ACTIVE_CUSTODY",
        enteredAt: new Date("2027-01-01T01:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });
      await seedProcess(client, a, {
        plate: "VJ3",
        status: "ACTIVE_CUSTODY",
        enteredAt: beforeDate,
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });

      const stats = await dashboard.getStatistics(
        statsInputFor(a, {
          start: window.start,
          endExclusive: window.endExclusive,
          cutoff: window.endExclusive,
          startDate: "2026-11-30",
          endDate: "2026-12-31",
          analyticsNow: new Date("2027-01-15T12:00:00.000Z"),
        }),
      );
      assert.equal(indicatorOf(stats, "apprehended").count, 2);
      assert.equal(stats.analyticalList.length, 2);
      assert.deepEqual(new Set(stats.analyticalList.map((row) => row.processId)), new Set([p1, p2]));
      assert.deepEqual(new Set(stats.analyticalList.map((row) => row.entryDate)), new Set(["2026-11-30", "2026-12-31"]));
      assert.equal(stats.monthlySeries.find((point) => point.month === "2026-11")?.entries, 1);
      assert.equal(stats.monthlySeries.find((point) => point.month === "2026-12")?.entries, 1);
      assert.equal(stats.legacyCards?.totalEntries12m, 3);
      assert.equal(stats.twelveMonthEntries?.find((point) => point.month === "2026-11")?.entries, 1);
    } finally {
      await teardown(client, a.tenantId);
    }
  });

  test("T-V848-07 · volta848_cohort_lower_bound_is_enforced", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const a = await seedTenant(client, `vk-lower-${uniq()}`);
    try {
      const { resolveStatisticsWindow } = await import("../src/modules/patios-dashboard/patios-dashboard.service.js");
      const window = resolveStatisticsWindow({ startDate: "2026-11-10", endDate: "2026-11-30" });
      await seedProcess(client, a, {
        plate: "VK1",
        status: "ACTIVE_CUSTODY",
        enteredAt: new Date("2026-11-10T02:59:59.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });
      const inside = await seedProcess(client, a, {
        plate: "VK2",
        status: "ACTIVE_CUSTODY",
        enteredAt: new Date("2026-11-10T03:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });

      const stats = await dashboard.getStatistics(
        statsInputFor(a, {
          start: window.start,
          endExclusive: window.endExclusive,
          cutoff: window.endExclusive,
          startDate: "2026-11-10",
          endDate: "2026-11-30",
          analyticsNow: new Date("2026-12-15T12:00:00.000Z"),
        }),
      );
      assert.equal(indicatorOf(stats, "apprehended").count, 1);
      assert.deepEqual(new Set(stats.analyticalList.map((row) => row.processId)), new Set([inside]));
      assert.equal(groupCount(stats, "situation:active_custody"), 1);
    } finally {
      await teardown(client, a.tenantId);
    }
  });

  test("T-V848-09 · volta848_retired_requires_physical_exit_and_deduplicates", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const a = await seedTenant(client, `vl-retired-${uniq()}`);
    try {
      const released = await seedProcess(client, a, {
        plate: "VL1",
        status: "RELEASED",
        enteredAt: new Date("2026-11-10T12:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });
      await seedRelease(client, a, released, new Date("2026-11-20T12:00:00.000Z"));

      const exited = await seedProcess(client, a, {
        plate: "VL2",
        status: "TRANSFERRED_OUT",
        enteredAt: new Date("2026-11-11T12:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
        frozenAt: new Date("2026-11-21T12:00:00.000Z"),
      });
      await seedProcessExit(client, a, exited, new Date("2026-11-21T12:00:00.000Z"));

      const both = await seedProcess(client, a, {
        plate: "VL3",
        status: "TRANSFERRED_OUT",
        enteredAt: new Date("2026-11-12T12:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
        frozenAt: new Date("2026-11-22T12:00:00.000Z"),
      });
      await seedRelease(client, a, both, new Date("2026-11-22T12:00:00.000Z"));
      await seedProcessExit(client, a, both, new Date("2026-11-23T12:00:00.000Z"));

      await seedProcess(client, a, {
        plate: "VL4",
        status: "CLOSED",
        enteredAt: new Date("2026-11-13T12:00:00.000Z"),
        yardId: a.yardIds[0],
        branchId: a.branchIds[0],
      });

      const stats = await dashboard.getStatistics(
        statsInputFor(a, { startDate: "2026-11-01", endDate: "2026-11-30" }),
      );
      assert.equal(stats.legacyCards?.retired, 3);
      assert.equal(indicatorOf(stats, "released").count, 3);
      const closedRow = stats.analyticalList.find((row) => row.plate === "VL4");
      assert.equal(closedRow?.exitDate, null, "CLOSED sem saída física não tem data de saída");
    } finally {
      await teardown(client, a.tenantId);
    }
  });


  test("T-V848-13 · volta848_rls_without_context_fails_closed", async () => {
    const { client } = await bootstrap(connectionString);
    const [{ RlsPatiosDashboardRepository, PrismaPatiosDashboardRepository }, { createEphemeralRole }] = await Promise.all([
      import("../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js"),
      import("./helpers/auth-identity-fixture.js"),
    ]);
    const role = await createEphemeralRole(client, connectionString);
    const a = await seedTenant(client, `vrls-a-${uniq()}`);
    const b = await seedTenant(client, `vrls-b-${uniq()}`);
    try {
      await seedProcess(client, a, { plate: "RA1", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T12:00:00.000Z"), yardId: a.yardIds[0], branchId: a.branchIds[0] });
      await seedProcess(client, b, { plate: "RB1", status: "ACTIVE_CUSTODY", enteredAt: new Date("2026-11-05T12:00:00.000Z"), yardId: b.yardIds[0], branchId: b.branchIds[0] });

      const raw = await new PrismaPatiosDashboardRepository(role.client).getStatistics(statsInputFor(a));
      assert.equal(raw.indicators.find((indicator) => indicator.key === "apprehended")?.count, 0, "sem contexto RLS lê zero");

      const roleDashboard = new RlsPatiosDashboardRepository(role.client);
      const aStats = await roleDashboard.getStatistics(statsInputFor(a));
      assert.equal(aStats.indicators.find((indicator) => indicator.key === "apprehended")?.count, 1, "com contexto A lê apenas A");
      assert.deepEqual(new Set(aStats.analyticalList.map((row) => row.plate)), new Set(["RA1"]));

      const bWithYardA = await roleDashboard.getStatistics(statsInputFor(b, { allowedYardIds: [a.yardIds[0]] }));
      assert.equal(bWithYardA.indicators.find((indicator) => indicator.key === "apprehended")?.count, 0, "tenant B/pátio A continua zero");
    } finally {
      await role.drop();
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
    }
  });

  // B-LEG-M01-11 R3-02/R3-03 (VOLTA-848) — usuário SEM nenhum grant (não é a organização inteira) NÃO vê processo
  // nenhum: no head defeituoso o helper devolvia `{ OR: [] }`, que dentro de AND vira verdadeiro no Prisma 7.8, e a
  // lista/contagem/painel liberavam a organização inteira; o `released` do painel ainda contava liberações de pátios
  // fora do alcance. Leitura sob papel NOSUPERUSER NOBYPASSRLS.
  test("T-V848-15 · volta848_no_grant_denies_list_count_and_dashboard_db", async () => {
    const { client } = await bootstrap(connectionString);
    const [{ createEphemeralRole }, { RlsPrismaImpoundRepository }, { RlsPatiosDashboardRepository }] = await Promise.all([
      import("./helpers/auth-identity-fixture.js"),
      import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js"),
    ]);
    const a = await seedTenant(client, `vn-nogrant-${uniq()}`);
    const role = await createEphemeralRole(client, connectionString);
    const roleImpound = new RlsPrismaImpoundRepository(role.client);
    const roleDashboard = new RlsPatiosDashboardRepository(role.client);
    try {
      const [roleAttrs] = await client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.equal(roleAttrs.rolsuper, false, "o papel de leitura não é superusuário");
      assert.equal(roleAttrs.rolbypassrls, false, "o papel de leitura não faz bypass de RLS");

      await seedVolta848Fixture(client, a);

      // Controle: a organização inteira (sem allowed*) vê os 4 processos.
      const orgList = await roleImpound.listProcesses({ tenantId: a.tenantId, limit: 50, offset: 0 });
      assert.equal(orgList.total, 4, "controle: org-wide vê os 4 processos");
      const orgStats = await roleDashboard.getStatistics(statsInputFor(a));
      assert.equal(orgStats.indicators.find((i) => i.key === "apprehended")?.count, 4, "controle: painel org-wide vê 4");

      // Sem grant nenhum (três dimensões presentes e vazias): lista e contagem ZERO.
      const noGrantList = await roleImpound.listProcesses({
        tenantId: a.tenantId,
        allowedYardIds: [],
        allowedBranchIds: [],
        allowedProfileIds: [],
        limit: 50,
        offset: 0,
      });
      assert.equal(noGrantList.total, 0, "sem grant não vê processo nenhum");
      assert.deepEqual(noGrantList.items.map((p) => p.vehiclePlate), [], "sem grant a página vem vazia");

      // Busca textual não reabre o acesso de quem não tem grant.
      const noGrantSearch = await roleImpound.listProcesses({
        tenantId: a.tenantId,
        allowedYardIds: [],
        allowedBranchIds: [],
        allowedProfileIds: [],
        search: "VA",
        limit: 50,
        offset: 0,
      });
      assert.equal(noGrantSearch.total, 0, "sem grant com busca continua vazio");

      // Painel sem grant: TODOS os indicadores zero, inclusive `released` (a saída física que vazava).
      const noGrantStats = await roleDashboard.getStatistics(
        statsInputFor(a, { allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [] }),
      );
      assert.equal(indicatorOf(noGrantStats, "apprehended").count, 0, "sem grant: apreendidos 0");
      assert.equal(indicatorOf(noGrantStats, "released").count, 0, "sem grant: liberados 0 (nada de pátio fora do alcance)");
      assert.equal(noGrantStats.legacyCards?.retired, 0, "sem grant: retirados 0");
      assert.equal(noGrantStats.legacyCards?.inYard, 0, "sem grant: em pátio 0");
      assert.deepEqual(noGrantStats.analyticalList, [], "sem grant: lista analítica vazia");
      for (const group of noGrantStats.groups) {
        assert.equal(group.count, 0, `sem grant: grupo ${group.key} vazio`);
      }
    } finally {
      await role.drop();
      await teardown(client, a.tenantId);
    }
  });

  // B-LEG-M01-11 R3-03 (VOLTA-848) — paridade de recorte entre a lista de processos, o painel (indicadores + lista
  // analítica) e a exportação, para YARD/BRANCH/AUTHORITY, organização e sem grant. Y1/P1/B1 nunca traz os
  // processos de Y2; sem grant tudo zero. A composição do recorte é um elemento próprio de AND em cada consulta.
  test("T-V848-16 · volta848_list_count_panel_export_same_scope_db", async () => {
    const { client, dashboard } = await bootstrap(connectionString);
    const [{ createEphemeralRole }, { RlsPrismaImpoundRepository }, { RlsPatiosDashboardRepository }] = await Promise.all([
      import("./helpers/auth-identity-fixture.js"),
      import("../src/modules/impound/impound-prisma.repository.js"),
      import("../src/modules/patios-dashboard/patios-dashboard-prisma.repository.js"),
    ]);
    const a = await seedTenant(client, `vp-parity-${uniq()}`);
    const role = await createEphemeralRole(client, connectionString);
    const roleImpound = new RlsPrismaImpoundRepository(role.client);
    const roleDashboard = new RlsPatiosDashboardRepository(role.client);
    try {
      const [roleAttrs] = await client.$queryRawUnsafe<Array<{ rolsuper: boolean; rolbypassrls: boolean }>>(
        "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1",
        role.roleName,
      );
      assert.equal(roleAttrs.rolsuper, false, "o papel de leitura não é superusuário");
      assert.equal(roleAttrs.rolbypassrls, false, "o papel de leitura não faz bypass de RLS");

      const ids = await seedVolta848Fixture(client, a);
      const { randomUUID } = await import("node:crypto");
      const exportUserId = randomUUID();
      await client.user.create({
        data: {
          id: exportUserId,
          tenant_id: a.tenantId,
          name: "Export Actor",
          email: `export-${uniq()}@example.test`,
          status: "active",
        },
      });
      const exportActor = { tenantId: a.tenantId, userId: exportUserId, roles: ["manager"], permissions: ["impound:read", "reports:export"] };

      type Case = {
        label: string;
        repoScope: { allowedYardIds?: string[]; allowedBranchIds?: string[]; allowedProfileIds?: string[] };
        panelScope: { allowedYardIds?: string[]; allowedBranchIds?: string[]; allowedProfileIds?: string[] };
        rows: ScopeRow[] | null;
        expected: string[];
      };
      const cases: Case[] = [
        { label: "YARD Y1", repoScope: { allowedYardIds: [a.yardIds[0]], allowedBranchIds: [], allowedProfileIds: [] }, panelScope: { allowedYardIds: [a.yardIds[0]] }, rows: [yardScopeRow(a.yardIds[0])], expected: ids.y1 },
        { label: "BRANCH B1", repoScope: { allowedYardIds: [], allowedBranchIds: [a.branchIds[0]], allowedProfileIds: [] }, panelScope: { allowedBranchIds: [a.branchIds[0]] }, rows: [branchScopeRow(a.branchIds[0])], expected: ids.y1 },
        { label: "AUTHORITY P1", repoScope: { allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [a.profileId] }, panelScope: { allowedProfileIds: [a.profileId] }, rows: [authorityScopeRow(a.profileId)], expected: ids.y1 },
        { label: "ORG", repoScope: {}, panelScope: {}, rows: null, expected: [...ids.y1, ...ids.y2] },
        { label: "SEM GRANT", repoScope: { allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [] }, panelScope: { allowedYardIds: [], allowedBranchIds: [], allowedProfileIds: [] }, rows: [], expected: [] },
      ];

      for (const item of cases) {
        const list = await roleImpound.listProcesses({ tenantId: a.tenantId, ...item.repoScope, limit: 50, offset: 0 });
        assert.equal(list.total, item.expected.length, `${item.label}: total da lista`);
        assert.deepEqual(new Set(list.items.map((p) => p.id)), new Set(item.expected), `${item.label}: IDs da lista`);

        const panel = await roleDashboard.getStatistics(statsInputFor(a, item.panelScope));
        assert.equal(indicatorOf(panel, "apprehended").count, item.expected.length, `${item.label}: apreendidos = total da lista`);
        assert.deepEqual(new Set(panel.analyticalList.map((r) => r.processId)), new Set(item.expected), `${item.label}: lista analítica = lista de processos`);

        // Export: scoped service (ator com reports:export) — mesma lista analítica autorizada.
        // organização inteira = serviço sem accessScopes (org-wide); demais casos = accessScopes das rows.
        const { PatiosDashboardService } = await import("../src/modules/patios-dashboard/patios-dashboard.service.js");
        const exportService = item.rows === null
          ? new PatiosDashboardService(dashboard)
          : await scopedPatiosDashboard(dashboard, item.rows);
        for (const format of ["csv", "xlsx"] as const) {
          const file = await (exportService as any).exportStatistics(exportActor, { period: { startDate: "2026-11-01", endDate: "2026-11-30" }, format });
          assert.equal(file.rowCount, item.expected.length, `${item.label}: exportação ${format} rowCount`);
        }

        if (item.label === "SEM GRANT") {
          assert.equal(indicatorOf(panel, "released").count, 0, "sem grant: liberados 0 na paridade");
          assert.equal(panel.legacyCards?.retired, 0, "sem grant: retirados 0 na paridade");
          assert.equal(panel.legacyCards?.inYard, 0, "sem grant: em pátio 0 na paridade");
        }
      }

      await client.auditLog.deleteMany({ where: { tenant_id: a.tenantId } });
      await client.user.deleteMany({ where: { id: exportUserId } });
    } finally {
      await role.drop();
      await teardown(client, a.tenantId);
    }
  });
}
