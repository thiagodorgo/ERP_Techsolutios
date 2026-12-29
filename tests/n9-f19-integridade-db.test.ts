import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createPrismaClient } from "../src/database/pg-connection.js";
import { withTenantRls } from "../src/database/rls.js";
import { closeServer, createEphemeralRole, getBaseUrl, requestJson } from "./helpers/auth-identity-fixture.js";

const url = process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL;
assert.ok(url, "DATABASE_URL é obrigatório");
const admin = createPrismaClient(url);
test.after(() => admin.$disconnect());

const collision = { code: "P2002" };

function classification(tenantId: string, actorId: string, code: string) {
  return {
    tenant_id: tenantId, created_by: actorId, updated_by: actorId,
    service_code: code, description: "Serviço fiscal", all_branches: true,
    effective_from: new Date("2026-01-01T00:00:00Z"),
  };
}

async function withFixture(run: (tenantId: string, actorId: string) => Promise<void>) {
  const tenantId = randomUUID();
  await admin.tenant.create({ data: { id: tenantId, slug: `f19-${tenantId}`, name: "Fiscal F19" } });
  try {
    await run(tenantId, randomUUID());
  } finally {
    await withTenantRls(admin, tenantId, async (tx) => {
      await tx.fiscalTaxRule.deleteMany({ where: { tenant_id: tenantId } });
      await tx.fiscalServiceClassification.deleteMany({ where: { tenant_id: tenantId } });
      await tx.yard.deleteMany({ where: { tenant_id: tenantId } });
    });
    await admin.branch.deleteMany({ where: { tenant_id: tenantId } });
    await admin.tenant.delete({ where: { id: tenantId } });
  }
}

test("T-3 reserva recusa outro ocupante mesmo fora do índice parcial e preserva a origem", async () => {
  await withFixture(async (tenantId, actorId) => {
    const create = (code: string) => classification(tenantId, actorId, code);
    const { origin, destination } = await withTenantRls(admin, tenantId, async (tx) => ({
      origin: await tx.fiscalServiceClassification.create({ data: { ...create("A-ORIGEM"), legacy_duplicate: true } }),
      destination: await tx.fiscalServiceClassification.create({ data: create("Z-DESTINO") }),
    }));
    const where = { tenant_id_id: { tenant_id: tenantId, id: origin.id } };
    await assert.rejects(withTenantRls(admin, tenantId, (tx) =>
      tx.fiscalServiceClassification.update({ where, data: { service_code: "Z-DESTINO" } }),
    ), collision);
    assert.deepEqual(await withTenantRls(admin, tenantId, (tx) =>
      tx.fiscalServiceClassification.findMany({
        where: { tenant_id: tenantId }, select: { id: true, service_code: true, status: true },
        orderBy: { service_code: "asc" },
      })),
    [
      { id: origin.id, service_code: "A-ORIGEM", status: "DRAFT" },
      { id: destination.id, service_code: "Z-DESTINO", status: "DRAFT" },
    ]);
    await assert.rejects(withTenantRls(admin, tenantId, (tx) =>
      tx.fiscalServiceClassification.create({ data: create("A-ORIGEM") }),
    ), collision);
  });
});

test("T-3 duas reservas concorrentes da chave livre criam um único DRAFT", async () => {
  await withFixture(async (tenantId, actorId) => {
    let release!: () => void;
    const start = new Promise<void>((resolve) => { release = resolve; });
    let ready = 0;
    const reserve = () => withTenantRls(admin, tenantId, async (tx) => {
      if (++ready === 2) release();
      await start;
      return tx.fiscalServiceClassification.create({ data: classification(tenantId, actorId, "LIVRE") });
    });
    const results = await Promise.allSettled([reserve(), reserve()]);
    const winners = results.filter((result) => result.status === "fulfilled");
    const losers = results.filter((result) => result.status === "rejected");
    assert.equal(winners.length, 1);
    assert.equal(losers.length, 1);
    assert.equal(losers[0]?.reason.code, "P2002");
    const rows = await withTenantRls(admin, tenantId, (tx) => tx.$queryRaw`
      SELECT source.id, source.status, occupied.open_count::int
      FROM fiscal_service_classifications source JOIN fiscal_open_occupancy occupied
        ON occupied.tenant_id = source.tenant_id AND occupied.fiscal_code = source.service_code
       AND occupied.scope_kind = 'CLASSIFICATION'
      WHERE source.tenant_id = ${tenantId}::uuid AND source.service_code = 'LIVRE'
    `);
    assert.deepEqual(rows, [{ id: winners[0]?.value.id, status: "DRAFT", open_count: 1 }]);
  });
});

test("T-3 runtime só grava o contador pelos gatilhos fiscais e respeita a organização", async () => {
  const role = await createEphemeralRole(admin, url, createPrismaClient);
  try {
    assert.deepEqual(await role.client.$queryRaw`
      SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user
    `, [{ rolsuper: false, rolbypassrls: false }]);
    const predicate = "(tenant_id = (NULLIF(current_setting('app.current_tenant_id'::text, true), ''::text))::uuid)";
    assert.deepEqual(await admin.$queryRaw`
      SELECT c.relrowsecurity, c.relforcerowsecurity, p.policyname, p.qual, p.with_check
      FROM pg_class c JOIN pg_policies p ON p.tablename = c.relname
      WHERE c.oid = 'public.fiscal_open_occupancy'::regclass AND p.schemaname = 'public'
    `, [{
      relrowsecurity: true, relforcerowsecurity: true, policyname: "fiscal_open_occupancy_tenant_isolation",
      qual: predicate, with_check: predicate,
    }]);
    await withFixture(async (tenantId, actorId) => {
      await withTenantRls(role.client, tenantId, (tx) =>
        tx.fiscalServiceClassification.create({ data: classification(tenantId, actorId, "SERV") }));
      const guardError = {
        code: "P2010",
        message: /42501[\s\S]*fiscal_open_occupancy is maintained by fiscal source triggers/,
      };
      await assert.rejects(withTenantRls(role.client, tenantId, (tx) => tx.$executeRaw`
        INSERT INTO fiscal_open_occupancy (tenant_id, fiscal_code, scope_kind, scope_id, open_count)
        VALUES (${tenantId}::uuid, 'DIRETO', 'CLASSIFICATION', '00000000-0000-0000-0000-000000000000', 1)
      `), guardError);
      await assert.rejects(withTenantRls(role.client, tenantId, (tx) => tx.$executeRaw`
        UPDATE fiscal_open_occupancy SET open_count = 0 WHERE tenant_id = ${tenantId}::uuid AND fiscal_code = 'SERV'
      `), guardError);
      await assert.rejects(withTenantRls(role.client, tenantId, (tx) => tx.$executeRaw`
        DELETE FROM fiscal_open_occupancy WHERE tenant_id = ${tenantId}::uuid AND fiscal_code = 'SERV'
      `), guardError);
      await withFixture(async (otherTenantId) => {
        await withTenantRls(role.client, otherTenantId, async (tx) => {
          assert.deepEqual(await tx.$queryRaw`
            SELECT fiscal_code FROM fiscal_open_occupancy WHERE tenant_id = ${tenantId}::uuid
          `, []);
          assert.equal(await tx.$executeRaw`
            UPDATE fiscal_open_occupancy SET open_count = 0 WHERE tenant_id = ${tenantId}::uuid AND fiscal_code = 'SERV'
          `, 0);
        });
      });
      assert.deepEqual(await withTenantRls(role.client, tenantId, (tx) => tx.$queryRaw`
        SELECT fiscal_code, open_count::int FROM fiscal_open_occupancy WHERE tenant_id = ${tenantId}::uuid
      `), [{ fiscal_code: "SERV", open_count: 1 }]);
    });
  } finally {
    await role.drop();
  }
});

test("T-3 POST fiscal recusa DRAFT enquanto resta ACTIVE legado e abre após a última retirada", async () => {
  const role = await createEphemeralRole(admin, url, createPrismaClient);
  try {
    await withFixture(async (tenantId, actorId) => {
      const [{ default: express }, { createFiscalRouter }, { buildPrismaFiscalService }] = await Promise.all([
        import("express"),
        import("../src/modules/fiscal/fiscal.routes.js"),
        import("../src/modules/fiscal/fiscal.service.js"),
      ]);
      const email = `f19-${actorId}@example.test`;
      await admin.user.create({ data: { id: actorId, tenant_id: tenantId, email, name: "Operador fiscal" } });
      try {
        await admin.userAccessScope.create({
          data: { tenant_id: tenantId, user_id: actorId, scope_type: "ORGANIZATION", created_by: actorId, updated_by: actorId },
        });
        const yard = await admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(admin, tenantId), name: "Pátio", address: "Rua Fiscal, 1" } });
        const baseRule = {
          tenant_id: tenantId, yard_id: yard.id, scope_type: "YARD", tax_level: "MUNICIPAL", tax_code: "ISS",
          rate_percent: "5", regime: "1", source: "Lei municipal", effective_from: new Date("2026-01-01Z"),
          created_by: actorId, approved_by: actorId, approved_at: new Date(),
        };
        const active = await withTenantRls(admin, tenantId, async (tx) => {
          await tx.fiscalTaxRule.create({ data: { ...baseRule, status: "RETIRED" } });
          return tx.fiscalTaxRule.create({ data: { ...baseRule, legacy_duplicate: true, status: "ACTIVE" } });
        });

        const app = express();
        app.use(express.json());
        app.use((request, _response, next) => {
          request.actor = { tenantId, userId: actorId, email, roles: ["manager"], authType: "jwt" };
          next();
        });
        const service = buildPrismaFiscalService(role.client);
        app.use("/api/v1", createFiscalRouter(async () => service, undefined, async () => ({
          roles: ["manager"], permissions: ["fiscal_config:manage"], deniedPermissions: [],
        })));
        const server = app.listen(0, "127.0.0.1");
        try {
          const baseUrl = await getBaseUrl(server);
          const postRule = () => requestJson(baseUrl, "/api/v1/fiscal/tax-rules", {
            method: "POST",
            body: {
              scopeType: "YARD", yardId: yard.id, taxLevel: "MUNICIPAL", taxCode: "ISS",
              ratePercent: "5", regime: "1", source: "Lei municipal", effectiveFrom: "2026-01-01",
            },
          });
          const denied = await postRule();
          assert.equal(denied.status, 409, JSON.stringify(denied.body));
          assert.equal(denied.body.error?.reason, "fiscal_tax_rule_ambiguous");
          assert.deepEqual(await withTenantRls(admin, tenantId, (tx) => tx.fiscalTaxRule.findMany({
            where: { tenant_id: tenantId, status: { not: "RETIRED" } }, select: { id: true, status: true },
          })), [{ id: active.id, status: "ACTIVE" }]);
          await withTenantRls(admin, tenantId, (tx) => tx.fiscalTaxRule.update({
            where: { tenant_id_id: { tenant_id: tenantId, id: active.id } }, data: { status: "RETIRED" },
          }));
          const created = await postRule();
          assert.equal(created.status, 201, JSON.stringify(created.body));
          const data = created.body.data as { id: string; status: string };
          assert.equal(data.status, "DRAFT");
          assert.deepEqual(await withTenantRls(admin, tenantId, (tx) => tx.fiscalTaxRule.findMany({
            where: { tenant_id: tenantId, status: { not: "RETIRED" } }, select: { id: true, status: true },
          })), [{ id: data.id, status: "DRAFT" }]);
        } finally {
          await closeServer(server);
        }
      } finally {
        await withTenantRls(admin, tenantId, async (tx) => {
          await tx.auditLog.deleteMany({ where: { tenant_id: tenantId } });
          await tx.userAccessScope.deleteMany({ where: { tenant_id: tenantId, user_id: actorId } });
          await tx.user.delete({ where: { id: actorId } });
        });
      }
    });
  } finally {
    await role.drop();
  }
});
