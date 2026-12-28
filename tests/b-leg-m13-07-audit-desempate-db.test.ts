import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PrismaClient } from "@prisma/client";

import { createPgAdapter } from "../src/database/pg-connection.js";
import { closeServer, getBaseUrl } from "./helpers/auth-identity-fixture.js";

type AuditPage = {
  data: { id: string }[];
  total: number;
  nextOffset?: number;
};

test("T-B13-desempate-db drena a auditoria financeira para impressão quando os instantes coincidem", { timeout: 900_000 }, async () => {
  const connectionString = process.env.DATABASE_URL;
  assert.ok(connectionString, "DATABASE_URL do banco descartável é obrigatório");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  const client = new PrismaClient({
    adapter: createPgAdapter(connectionString),
    log: [{ emit: "event", level: "query" }],
  });
  const pageQueries: string[] = [];
  client.$on("query", ({ query }) => {
    if (/\bFROM\s+(?:"[^"]+"\.)?"audit_logs"\s/i.test(query) && /\bLIMIT\b/i.test(query)) {
      pageQueries.push(query);
    }
  });

  const prismaGlobal = globalThis as { prisma?: PrismaClient };
  const previousPrisma = prismaGlobal.prisma;
  prismaGlobal.prisma = client;
  try {
    const suffix = randomUUID();
    const tenant = await client.tenant.create({
      data: { name: "Auditoria financeira", slug: `audit-desempate-${suffix}`, modules: ["audit"] },
    });
    try {
      const user = await client.user.create({
        data: { tenant_id: tenant.id, name: "Audit user", email: `${suffix}@example.test` },
      });
      const permission = await client.permission.upsert({
        where: { key: "audit.read" },
        update: {},
        create: { key: "audit.read", description: "Leitura da auditoria" },
      });
      const role = await client.role.create({
        data: { tenant_id: tenant.id, key: "tenant_admin", name: "Admin", scope: "tenant" },
      });
      await client.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      await client.userRoleAssignment.create({
        data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id },
      });
      const session = await client.authSession.create({
        data: { tenant_id: tenant.id, user_id: user.id, refresh_token_hash: suffix, expires_at: new Date(Date.now() + 3_600_000) },
      });

      const low = "b1307000-0000-4000-8000-000000000001";
      const middle = "b1307000-0000-4000-8000-000000000002";
      const high = "b1307000-0000-4000-8000-000000000003";
      const outsideFamily = "b1307000-0000-4000-8000-000000000004";
      const created_at = new Date("2026-01-01T00:00:00Z");
      const common = { tenant_id: tenant.id, actor_user_id: user.id, created_at };
      await client.auditLog.createMany({ data: [
        { ...common, id: middle, action: "financial_entry.deleted", entity: "entry" },
        { ...common, id: outsideFamily, action: "other.deleted", entity: "other" },
        { ...common, id: low, action: "financial_entry.reversed", entity: "entry" },
        { ...common, id: high, action: "financial_title.deleted", entity: "title" },
      ] });

      const [{ createApp }, { signAccessToken }, { PrismaCoreSaasService }] = await Promise.all([
        import("../src/app.js"),
        import("../src/modules/auth/services/jwt.service.js"),
        import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      ]);
      const token = await signAccessToken({
        user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["tenant_admin"], session_id: session.id,
      });
      const service = new PrismaCoreSaasService(undefined, client);
      const server = createApp(service).listen(0, "127.0.0.1");
      try {
        const baseUrl = await getBaseUrl(server);
        const expectedIds = [high, middle, low];
        const seen = new Set<string>();
        let offset = 0;
        for (const [index, expectedId] of expectedIds.entries()) {
          const response = await fetch(`${baseUrl}/api/v1/audit-events?eventClass=financial_adjustment&limit=1&offset=${offset}`, {
            headers: { authorization: `Bearer ${token}` },
          });
          assert.equal(response.status, 200, `status da página com offset ${offset}`);
          const page = await response.json() as AuditPage;
          const pageIds = page.data.map(({ id }) => id);
          assert.equal(page.total, expectedIds.length, `total da página com offset ${offset}`);
          for (const id of pageIds) {
            assert.ok(!seen.has(id), `evento repetido em páginas distintas: ${id}`);
            seen.add(id);
          }
          assert.deepEqual(pageIds, [expectedId], `ordem da página com offset ${offset}`);
          if (index + 1 < expectedIds.length) {
            assert.strictEqual(page.nextOffset, index + 1);
            offset = page.nextOffset;
          } else {
            assert.ok(!Object.hasOwn(page, "nextOffset"), "a última página deve encerrar a impressão");
          }
        }
        assert.deepEqual([...seen], expectedIds);

        // A ausência do desempate deve falhar mesmo se o plano do Postgres devolver os IDs na ordem esperada.
        assert.equal(pageQueries.length, expectedIds.length);
        for (const query of pageQueries) {
          assert.match(query, /\bORDER BY\s+(?:"[^"]+"\.)*"created_at"\s+DESC\s*,\s*(?:"[^"]+"\.)*"id"\s+DESC\b/i);
        }
      } finally {
        await closeServer(server);
      }
    } finally {
      await client.auditLog.deleteMany({ where: { tenant_id: tenant.id } });
      await client.user.deleteMany({ where: { tenant_id: tenant.id } });
      await client.role.deleteMany({ where: { tenant_id: tenant.id } });
      await client.tenant.delete({ where: { id: tenant.id } });
    }
  } finally {
    prismaGlobal.prisma = previousPrisma;
    await client.$disconnect();
  }
});
