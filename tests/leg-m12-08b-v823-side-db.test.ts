import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

// -----------------------------------------------------------------------------------------------
// B-LEG-M12-08b VOLTA-823 — o recorte por lado da 02a (negação individual vigente, "itens E total")
// nas TRÊS leituras agregadas novas, e os centavos exatos como string até o JSON, pelo caminho de
// produção: JWT + resolvedor persistente real + Postgres. Molde do arnês:
// tests/leg-m04-02a-title-access-db.test.ts (o ambiente é definido ANTES do import dinâmico).
// -----------------------------------------------------------------------------------------------

const connectionString = process.env.DATABASE_URL;

if (!connectionString) {
  test("B-LEG-M12-08b VOLTA-823 exige DATABASE_URL", {
    skip: "Defina DATABASE_URL e aplique as migrations para executar o recorte por lado contra o Postgres.",
  });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("T-V823-P1 centro respeita negação individual por lado em itens e total", async () => {
    await withSideHarness(async (h) => {
      await h.deny("financial_receivables:read");

      const control = await h.get("/api/v1/financial-titles?direction=receivable");
      assert.equal(control.status, 403, "precedente 02a: a lista do lado negado é 403");
      assert.equal(control.body.error.reason, "direction_forbidden");

      const explicit = await h.get("/api/v1/cost-centers/usage?direction=receivable");
      assert.equal(explicit.status, 403, "o agregado do lado negado pedido é 403");
      assert.equal(explicit.body.error.reason, "direction_forbidden");

      const all = await h.get("/api/v1/cost-centers/usage");
      assert.equal(all.status, 200);
      const oficina = all.body.data.items.find((item: { id: string }) => item.id === h.centerId);
      assert.equal(oficina.openTitleCount, 1, "só o título a pagar entra na contagem");
      assert.equal(oficina.openAmountCents, "10000", "só o valor a pagar entra no total");
      assert.equal(oficina.lastUsedAt, "2026-06-10T12:00:00.000Z", "o último uso é do lado permitido");
      const point = oficina.monthlySeries.find((p: { month: string }) => p.month === h.competencia);
      assert.equal(point.openAmountCents, "10000", "a série mensal também recorta o lado");
      const soReceber = all.body.data.items.find((item: { id: string }) => item.id === h.centerBId);
      assert.equal(soReceber.openTitleCount, 0);
      assert.equal(soReceber.openAmountCents, "0");
    });
  });

  test("T-V823-P2 origem respeita negação individual por lado em itens e total", async () => {
    await withSideHarness(async (h) => {
      await h.deny("financial_receivables:read");

      const explicit = await h.get("/api/v1/financial-categories/origin-usage?direction=receivable");
      assert.equal(explicit.status, 403);
      assert.equal(explicit.body.error.reason, "direction_forbidden");

      const all = await h.get("/api/v1/financial-categories/origin-usage");
      assert.equal(all.status, 200);
      const guincho = all.body.data.items.find((item: { id: string }) => item.id === h.originId);
      assert.equal(guincho.openTitleCount, 1);
      assert.equal(guincho.openAmountCents, "10000");
      const deniedOrigin = all.body.data.items.find((item: { id: string }) => item.id === h.deniedOriginId);
      assert.equal(deniedOrigin.openTitleCount, 0, "origem usada só no lado negado não contribui");
      assert.equal(deniedOrigin.openAmountCents, "0");
      const originB = all.body.data.items.find((item: { id: string }) => item.id === h.originBId);
      assert.equal(originB.openTitleCount, 0);
      assert.equal(originB.openAmountCents, "0");
    });
  });

  test("T-V823-P3 sugestão respeita negação individual e nunca usa histórico do lado negado", async () => {
    await withSideHarness(async (h) => {
      await h.deny("financial_receivables:read");
      const base = `/api/v1/financial-categories/suggestion?party_type=supplier&party_id=${h.partyId}`;

      const explicit = await h.get(`${base}&direction=receivable`);
      assert.equal(explicit.status, 403);
      assert.equal(explicit.body.error.reason, "direction_forbidden");

      const all = await h.get(base);
      assert.equal(all.status, 200);
      assert.equal(all.body.data.costCenter.id, h.centerId, "o centro sugerido vem só do lado permitido");
      assert.equal(all.body.data.originCategory.id, h.originId, "a origem sugerida vem só do lado permitido");
    });
  });

  test("T-V823-P4 chave apenas de cadastro não concede leitura de títulos", async () => {
    await withSideHarness(async (h) => {
      const suggestion = `/api/v1/financial-categories/suggestion?party_type=supplier&party_id=${h.partyId}`;
      const centers = await h.get("/api/v1/cost-centers/usage", "cadastro");
      assert.equal(centers.status, 200);
      for (const item of centers.body.data.items) {
        assert.equal(item.openTitleCount, 0, "sem leitura de títulos, contagem zero");
        assert.equal(item.openAmountCents, "0");
        assert.equal(item.lastUsedAt, null);
      }
      const origins = await h.get("/api/v1/financial-categories/origin-usage", "cadastro");
      assert.equal(origins.status, 200);
      for (const item of origins.body.data.items) {
        assert.equal(item.openTitleCount, 0);
        assert.equal(item.openAmountCents, "0");
      }
      const suggested = await h.get(suggestion, "cadastro");
      assert.equal(suggested.status, 200);
      assert.deepEqual(suggested.body.data, { costCenter: null, originCategory: null });

      for (const direction of ["receivable", "payable"]) {
        for (const path of [
          `/api/v1/cost-centers/usage?direction=${direction}`,
          `/api/v1/financial-categories/origin-usage?direction=${direction}`,
          `${suggestion}&direction=${direction}`,
        ]) {
          const denied = await h.get(path, "cadastro");
          assert.equal(denied.status, 403, `${path} sem leitura de títulos`);
          assert.equal(denied.body.error.reason, "direction_forbidden");
        }
      }
    });
  });

  test("T-V823-P5 lado desconhecido na query é 403, como o precedente da 02a", async () => {
    await withSideHarness(async (h) => {
      const suggestion = `/api/v1/financial-categories/suggestion?party_type=supplier&party_id=${h.partyId}`;
      for (const path of [
        "/api/v1/cost-centers/usage?direction=nao-existe",
        "/api/v1/financial-categories/origin-usage?direction=nao-existe",
        `${suggestion}&direction=nao-existe`,
      ]) {
        const response = await h.get(path);
        assert.equal(response.status, 403, `${path} com token inválido`);
        assert.equal(response.body.error.reason, "direction_forbidden");
      }
    });
  });

  test("T-V823-M1 agregado acima de 2^53 preserva cada centavo até o JSON", async () => {
    await withSideHarness(async (h) => {
      const bigCenterId = await h.seedBigMoney();
      const all = await h.get("/api/v1/cost-centers/usage");
      assert.equal(all.status, 200);
      const item = all.body.data.items.find((row: { id: string }) => row.id === bigCenterId);
      assert.equal(item.openTitleCount, 9009);
      assert.equal(item.openAmountCents, "9008999999990991", "cada centavo exato, sem coerção para number");
      assert.equal(typeof item.openAmountCents, "string");
      const point = item.monthlySeries.find((p: { month: string }) => p.month === h.competencia);
      assert.equal(point.openAmountCents, "9008999999990991");
      assert.equal(typeof point.openAmountCents, "string");
      assert.equal(item.averageOpenAmountCents, "3002999999996997", "média exata em bigint, arredondada");
      assert.equal(typeof item.averageOpenAmountCents, "string");
    });
  });
}

type SideHarness = {
  readonly centerId: string;
  readonly centerBId: string;
  readonly originId: string;
  readonly deniedOriginId: string;
  readonly originBId: string;
  readonly partyId: string;
  readonly competencia: string;
  readonly get: (path: string, who?: "full" | "cadastro") => Promise<{ status: number; body: any }>;
  readonly deny: (permissionKey: string) => Promise<void>;
  readonly seedBigMoney: () => Promise<string>;
};

async function withSideHarness(work: (h: SideHarness) => Promise<void>): Promise<void> {
  const [
    { createPrismaClient },
    { withTenantRls },
    { createApp },
    { PrismaCoreSaasService },
    { PrismaCoreSaasStore },
    repositories,
    { signAccessToken },
    { deriveCompetencia },
  ] = await Promise.all([
    import("../src/database/pg-connection.js"),
    import("../src/database/rls.js"),
    import("../src/app.js"),
    import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
    import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
    import("../src/modules/core-saas/repositories/index.js"),
    import("../src/modules/auth/index.js"),
    import("../src/modules/financial-titles/index.js"),
  ]);

  const client = createPrismaClient(connectionString!);
  const servers: Server[] = [];
  const mark = `v823-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  let tenantId = "";

  try {
    const tenant = await client.tenant.create({ data: { name: `VOLTA-823 ${mark}`, slug: `v823-${mark}`, modules: [...TODOS_OS_MODULOS] } });
    tenantId = tenant.id;
    const fullUser = await withTenantRls(client, tenantId, (tx) =>
      tx.user.create({ data: { tenant_id: tenantId, name: "Tesouraria", email: `${mark}-full@example.com` } }),
    );
    const cadastroUser = await withTenantRls(client, tenantId, (tx) =>
      tx.user.create({ data: { tenant_id: tenantId, name: "Cadastro", email: `${mark}-cad@example.com` } }),
    );
    const fullRole = await client.role.create({ data: { tenant_id: tenantId, key: "finance", name: `Financeiro ${mark}`, scope: "tenant" } });
    const cadastroRole = await client.role.create({ data: { tenant_id: tenantId, key: "operator", name: `Cadastro ${mark}`, scope: "tenant" } });
    for (const key of ["financial_titles:read", "cost_centers:read", "financial_categories:read"]) {
      const permission = await ensurePermission(client, key);
      await client.rolePermission.create({ data: { role_id: fullRole.id, permission_id: permission.id } });
    }
    for (const key of ["cost_centers:read", "financial_categories:read"]) {
      const permission = await ensurePermission(client, key);
      await client.rolePermission.create({ data: { role_id: cadastroRole.id, permission_id: permission.id } });
    }
    await client.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: fullUser.id, role_id: fullRole.id } });
    await client.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: cadastroUser.id, role_id: cadastroRole.id } });
    // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
    await client.userAccessScope.create({ data: { tenant_id: tenantId, user_id: fullUser.id, scope_type: "ORGANIZATION", created_by: fullUser.id, updated_by: fullUser.id } });
    await client.userAccessScope.create({ data: { tenant_id: tenantId, user_id: cadastroUser.id, scope_type: "ORGANIZATION", created_by: cadastroUser.id, updated_by: cadastroUser.id } });

    const centerId = await withTenantRls(client, tenantId, (tx) =>
      tx.costCenter.create({ data: { tenant_id: tenantId, name: "Oficina" } }),
    ).then((row) => row.id);
    const centerBId = await withTenantRls(client, tenantId, (tx) =>
      tx.costCenter.create({ data: { tenant_id: tenantId, name: "Só receber" } }),
    ).then((row) => row.id);
    const originId = await withTenantRls(client, tenantId, (tx) =>
      tx.financialCategory.create({ data: { tenant_id: tenantId, kind: "ORIGEM", name: "Guincho" } }),
    ).then((row) => row.id);
    const deniedOriginId = await withTenantRls(client, tenantId, (tx) =>
      tx.financialCategory.create({ data: { tenant_id: tenantId, kind: "ORIGEM", name: "Origem só receber" } }),
    ).then((row) => row.id);
    const originBId = await withTenantRls(client, tenantId, (tx) =>
      tx.financialCategory.create({ data: { tenant_id: tenantId, kind: "ORIGEM", name: "Origem B do receber" } }),
    ).then((row) => row.id);

    const partyId = randomUUID();
    const competencia = deriveCompetencia(new Date());
    const seedTitle = (direction: string, amount: string, costCenter: string | null, origin: string | null, createdAt: string) =>
      withTenantRls(client, tenantId, (tx) =>
        tx.$executeRawUnsafe(
          `INSERT INTO financial_titles
             (tenant_id, direction, party_type, party_name, party_id, amount, paid_amount, status, competencia, due_date,
              cost_center_id, origin_category_id, created_at)
           VALUES ($1::uuid, $2, 'supplier', 'Auto Peças', $3::uuid, $4::numeric, 0, 'open', $5, '2026-06-20T12:00:00Z',
                   $6::uuid, $7::uuid, $8::timestamptz)`,
          tenantId,
          direction,
          partyId,
          amount,
          competencia,
          costCenter,
          origin,
          createdAt,
        ),
      );
    await seedTitle("payable", "100.00", centerId, originId, "2026-06-10T12:00:00Z");
    await seedTitle("receivable", "500.00", centerId, deniedOriginId, "2026-06-12T12:00:00Z");
    for (let index = 0; index < 3; index += 1) {
      await seedTitle("receivable", "10.00", centerBId, originBId, "2026-06-13T12:00:00Z");
    }

    const service = new PrismaCoreSaasService(
      new PrismaCoreSaasStore(
        client,
        new repositories.TenantRepository(client),
        new repositories.UserRepository(client),
        new repositories.RoleRepository(client),
        new repositories.UserRoleRepository(client),
        new repositories.AuditLogRepository(client),
      ),
    );
    const server = createApp(service).listen(0);
    servers.push(server);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const fullToken = await signAccessToken({ user_id: fullUser.id, tenant_id: tenantId, email: `${mark}-full@example.com`, roles: ["finance"] });
    const cadastroToken = await signAccessToken({ user_id: cadastroUser.id, tenant_id: tenantId, email: `${mark}-cad@example.com`, roles: ["operator"] });

    await work({
      centerId,
      centerBId,
      originId,
      deniedOriginId,
      originBId,
      partyId,
      competencia,
      get: async (path, who = "full") => {
        const token = who === "full" ? fullToken : cadastroToken;
        const response = await fetch(`${baseUrl}${path}`, { headers: { authorization: `Bearer ${token}` } });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
      },
      deny: async (permissionKey) => {
        const permission = await ensurePermission(client, permissionKey);
        await withTenantRls(client, tenantId, (tx) =>
          tx.userPermissionGrant.create({
            data: {
              tenant_id: tenantId,
              user_id: fullUser.id,
              permission_id: permission.id,
              effect: "deny",
              reason: "VOLTA-823 negação individual vigente",
              starts_at: new Date(Date.now() - 1000),
              expires_at: null,
              created_by: fullUser.id,
              updated_by: fullUser.id,
            },
          }),
        );
      },
      seedBigMoney: async () => {
        const bigCenter = await withTenantRls(client, tenantId, (tx) =>
          tx.costCenter.create({ data: { tenant_id: tenantId, name: "Montante" } }),
        );
        await withTenantRls(client, tenantId, (tx) =>
          tx.$executeRawUnsafe(
            `INSERT INTO financial_titles
               (tenant_id, direction, party_type, party_name, amount, paid_amount, status, competencia, due_date, cost_center_id, created_at)
             SELECT $1::uuid, 'payable', 'supplier', 'Fornecedor grande', 9999999999.99, 0, 'open', $2, now(), $3::uuid, now()
               FROM generate_series(1, 9009)`,
            tenantId,
            competencia,
            bigCenter.id,
          ),
        );
        return bigCenter.id;
      },
    });
  } finally {
    for (const server of servers) await new Promise<void>((resolve) => server.close(() => resolve()));
    if (tenantId) {
      await client.$executeRawUnsafe("delete from user_permission_grants where tenant_id=$1::uuid", tenantId);
      await client.$transaction([
        client.$executeRawUnsafe("alter table financial_title_changes disable trigger financial_title_changes_block_mutation"),
        client.$executeRawUnsafe("delete from financial_title_changes where tenant_id=$1::uuid", tenantId),
        client.$executeRawUnsafe("alter table financial_title_changes enable trigger financial_title_changes_block_mutation"),
      ]);
      await client.$executeRawUnsafe("delete from financial_titles where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from cost_centers where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from financial_categories where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from audit_logs where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from cloud_usage_events where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from role_permissions where role_id in (select id from roles where tenant_id=$1::uuid)", tenantId);
      await client.$executeRawUnsafe("delete from user_access_scopes where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from user_role_assignments where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from roles where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from users where tenant_id=$1::uuid", tenantId);
      await client.$executeRawUnsafe("delete from tenants where id=$1::uuid", tenantId);
    }
    await client.$disconnect();
  }
}
