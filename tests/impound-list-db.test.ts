import "dotenv/config";

import assert from "node:assert/strict";
import test from "node:test";

// B-LEG-M01-02 (conserto da conferência do PR #670) — a consulta PRISMA nova de listagem (busca multi-campo,
// fila, período e paginação) só tinha cobertura EM MEMÓRIA. O verificador (conf-pr670-cl-7) mediu duas mutações
// VIVAS na consulta de produção: remover `tenant_id` do `buildWhere` passava 9/9 (inclusive o teste de isolamento
// em memória, que não exercita o Prisma) e remover o RENAVAM do OR também passava 9/9. Este teste DB-gated fixa a
// query real como regressão, no mesmo padrão de tests/impound-custody-history-db.test.ts (skip sem DATABASE_URL).

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("impound-list DB-gated requires DATABASE_URL and a migrated database", {
    skip: "Set DATABASE_URL, start PostgreSQL and run migrations to execute this test.",
  });
} else {
  test("listProcesses (prisma): busca por RENAVAM acha processo e não vaza outro tenant", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    const b = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "AAA1B22", renavam: "0043211122", authority: "Autoridade A" });
      await seedProcess(client, b, { plate: "BBB2C33", renavam: "0055556677", authority: "Autoridade B" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "432111", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "busca por RENAVAM acha o processo do tenant A");
      assert.equal(found.items[0].vehicleRenavam, "0043211122");

      const cross = await repo.listProcesses({ tenantId: b.tenantId, search: "432111", limit: 20, offset: 0 });
      assert.equal(cross.total, 0, "a busca sob o tenant B não vaza o processo do tenant A");
    } finally {
      await teardown(client, a.tenantId);
      await teardown(client, b.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): busca por placa normaliza hífen (ZZZ-9Z99 acha ZZZ9Z99)", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "ZZZ9Z99", authority: "Autoridade A" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "ZZZ-9Z99", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "placa com hífen na busca acha a placa normalizada gravada");
      assert.equal(found.items[0].vehiclePlate, "ZZZ9Z99");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): busca sem hífen acha placa gravada com hífen", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "ABC-1D23", authority: "Autoridade A" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "ABC1D23", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "busca pela grafia normalizada acha a placa gravada com hífen");
      assert.equal(found.items[0].vehiclePlate, "ABC-1D23");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });

  test("listProcesses (prisma): busca global casa autoridade solicitante", async () => {
    const { client, repo } = await bootstrap(connectionString);
    const a = await seedTenant(client, uniq());
    try {
      await seedProcess(client, a, { plate: "XXX0001", authority: "Autoridade de Trânsito Municipal" });

      const found = await repo.listProcesses({ tenantId: a.tenantId, search: "municipal", limit: 20, offset: 0 });
      assert.equal(found.total, 1, "a busca global casa a autoridade solicitante");
    } finally {
      await teardown(client, a.tenantId);
      await client.$disconnect();
    }
  });
}

// ── infra (mesmo padrão de tests/impound-custody-history-db.test.ts) ─────────────────────────────────────────────
function uniq(): string {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function bootstrap(connection: string) {
  const [{ createPrismaClient }, { RlsPrismaImpoundRepository }] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/modules/impound/impound-prisma.repository.js"),
  ]);
  const client = createPrismaClient(connection);
  const repo = new RlsPrismaImpoundRepository(client);
  return { client, repo };
}

type TenantCtx = { tenantId: string; profileId: string };
type BootstrapClient = Awaited<ReturnType<typeof bootstrap>>["client"];

async function seedTenant(client: BootstrapClient, suffix: string): Promise<TenantCtx> {
  const { withTenantRls } = await import("../src/database/rls.js");
  const tenant = await client.tenant.create({ data: { name: `Impound List ${suffix}`, slug: `impound-list-${suffix}` } });
  const profileId = await withTenantRls(client, tenant.id, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO jurisdiction_profiles (tenant_id, name, scope) VALUES (${tenant.id}::uuid, ${`Perfil ${suffix}`}, 'PUBLIC_AGREEMENT') RETURNING id
    `;
    return rows[0].id;
  });
  return { tenantId: tenant.id, profileId };
}

async function seedProcess(
  client: BootstrapClient,
  ctx: TenantCtx,
  input: { plate?: string; chassis?: string; renavam?: string; authority: string; status?: string },
): Promise<string> {
  const { withTenantRls } = await import("../src/database/rls.js");
  return withTenantRls(client, ctx.tenantId, async (tx) => {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      INSERT INTO impound_processes
        (tenant_id, profile_id, origin_authority, vehicle_plate, vehicle_chassis, vehicle_renavam, vehicle_unidentified, status)
      VALUES
        (${ctx.tenantId}::uuid, ${ctx.profileId}::uuid, ${input.authority}, ${input.plate ?? null}, ${input.chassis ?? null}, ${input.renavam ?? null}, false, ${input.status ?? "ACTIVE_CUSTODY"})
      RETURNING id
    `;
    return rows[0].id;
  });
}

// Teardown escopado por tenant que ESTE teste criou (FK-safe, triggers desligados via session_replication_role).
// NUNCA mass-delete por wildcard — só as linhas do tenant semeado.
async function teardown(client: BootstrapClient, tenantId: string): Promise<void> {
  await client.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
    await tx.$executeRawUnsafe(`DELETE FROM impound_processes WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM jurisdiction_profiles WHERE tenant_id = '${tenantId}'::uuid`);
    await tx.$executeRawUnsafe(`DELETE FROM tenants WHERE id = '${tenantId}'::uuid`);
  });
}
