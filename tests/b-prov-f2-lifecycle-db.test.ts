import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";

import { ensurePermission } from "./helpers/db-permissions.js";
import {
  administradorDe, desmontarSessaoReal, montarSessaoReal, novaOrganizacao,
  type SessaoRealHarness,
} from "./helpers/users-seg-desativado-sessao.js";
import { databaseErrorCodes } from "../src/database/transient-db-error.js";
import { withTenantRls } from "../src/database/rls.js";

const databaseUrl = process.env.DATABASE_URL;
process.env.CORE_SAAS_PERSISTENCE = "prisma";
process.env.JWT_SECRET ||= "dev-only-change-me";
process.env.LOG_LEVEL = "silent";

type Fixture = { tenantId: string; userId: string; headers: Record<string, string> };
type Route = "activate" | "default" | "retire";
type Hooks = {
  beforeClear?: () => Promise<void>;
  failAudit?: boolean;
};

function observeTransactions(db: PrismaClient, hooks: Hooks): PrismaClient {
  return new Proxy(db, {
    get(target, key, receiver) {
      if (key !== "$transaction") return Reflect.get(target, key, receiver);
      return (work: (tx: Prisma.TransactionClient) => Promise<unknown>, options?: { timeout?: number }) =>
        db.$transaction(tx => work(new Proxy(tx, {
          get(target, key, receiver) {
            if (key === "auditLog" && hooks.failAudit) {
              return { create: async () => { throw new Error("fixture_audit_failure"); } };
            }
            if (key !== "$executeRaw" || !hooks.beforeClear) return Reflect.get(target, key, receiver);
            return async (sql: TemplateStringsArray, ...values: unknown[]) => {
              const result = await tx.$executeRaw(sql, ...values);
              if (/UPDATE provider_connections SET is_default = false/.test(sql.join(""))) {
                const hook = hooks.beforeClear;
                hooks.beforeClear = undefined;
                await hook?.();
              }
              return result;
            };
          },
        })), options);
    },
  });
}

async function organization(h: SessaoRealHarness, suffix: string): Promise<Fixture> {
  const { tenantId } = await novaOrganizacao(h, suffix);
  const admin = await administradorDe(h, tenantId);
  const role = await h.admin.role.findFirstOrThrow({ where: { tenant_id: tenantId, key: "tenant_admin" } });
  const permission = await ensurePermission(h.admin, "provider_connections:manage");
  await h.admin.rolePermission.upsert({
    where: { role_id_permission_id: { role_id: role.id, permission_id: permission.id } },
    create: { role_id: role.id, permission_id: permission.id },
    update: {},
  });
  return { tenantId, ...admin };
}

async function seedConnection(h: SessaoRealHarness, org: Fixture, input: {
  kind?: "payment" | "invoice"; environment?: "sandbox" | "production";
  status?: "draft" | "active"; isDefault?: boolean;
} = {}) {
  const { kind = "payment", environment = "sandbox", status = "active", isDefault = false } = input;
  const id = randomUUID();
  await withTenantRls(h.role.client, org.tenantId, tx => tx.$executeRaw`
    INSERT INTO provider_connections (id, tenant_id, created_by, label, kind, provider, environment, status, is_default)
    VALUES (${id}::uuid, ${org.tenantId}::uuid, ${org.userId}::uuid, 'F2', ${kind},
      ${kind === "payment" ? "stripe" : "focusnfe"}, ${environment}, ${status}, ${isDefault})`);
  return id;
}

async function post(h: SessaoRealHarness, org: Fixture, id: string, route: Route) {
  const response = await fetch(`${h.baseUrl}/api/v1/provider-connections/${id}/${route}`, {
    method: "POST",
    headers: { ...org.headers, "content-type": "application/json" },
    body: JSON.stringify(route === "retire" ? { reason: "Contrato encerrado" } : {}),
  });
  return { status: response.status, body: await response.json() };
}

function snapshot(h: SessaoRealHarness, org: Fixture) {
  return withTenantRls(h.role.client, org.tenantId, async tx => ({
    rows: await tx.$queryRaw<{ id: string; status: string; is_default: boolean; retired_at: Date | null }[]>`
      SELECT id, status, is_default, retired_at FROM provider_connections
      WHERE tenant_id = ${org.tenantId}::uuid ORDER BY id`,
    audits: await tx.auditLog.findMany({ where: { tenant_id: org.tenantId, entity: "provider_connection" }, orderBy: { id: "asc" } }),
  }));
}

async function assertCheck(h: SessaoRealHarness, org: Fixture, update: (tx: Prisma.TransactionClient) => Promise<unknown>) {
  await assert.rejects(withTenantRls(h.role.client, org.tenantId, update),
    error => databaseErrorCodes(error).includes("23514"));
}

test("F2 PostgreSQL e rotas de ciclo de vida", { timeout: 900000 }, async t => {
  assert.ok(databaseUrl, "DATABASE_URL é obrigatório na suíte postgres");
  const hooks: Hooks = {};
  const h = await montarSessaoReal(databaseUrl, { embrulharCliente: client => observeTransactions(client, hooks) });
  try {
    const org = await organization(h, "prov-f2-a");
    const other = await organization(h, "prov-f2-b");

    await t.test("F2 marcar padrão exige ativa e troca o padrão de forma atômica", async () => {
      const first = await seedConnection(h, org, { isDefault: true });
      const next = await seedConnection(h, org);
      const draft = await seedConnection(h, org, { status: "draft" });
      const before = await snapshot(h, org);
      assert.deepEqual(await post(h, org, draft, "default"), {
        status: 422, body: { error: "connection_not_active" },
      });
      assert.deepEqual(await snapshot(h, org), before);

      hooks.failAudit = true;
      try {
        assert.deepEqual(await post(h, org, next, "default"), {
          status: 500, body: { error: "provider_storage_error" },
        });
      } finally {
        hooks.failAudit = false;
      }
      assert.deepEqual(await snapshot(h, org), before);

      assert.equal((await post(h, org, next, "default")).status, 200);
      const after = await snapshot(h, org);
      assert.deepEqual(after.rows.filter(row => row.is_default).map(row => row.id), [next]);
      assert.equal(after.rows.find(row => row.id === first)?.is_default, false);
      assert.equal(after.audits.length, before.audits.length + 1);

      const [index] = await h.admin.$queryRaw<{ definition: string }[]>`
        SELECT pg_get_indexdef(indexrelid) AS definition FROM pg_index
        WHERE indexrelid = 'public.provider_connections_default_key'::regclass`;
      assert.equal(index?.definition.replace(/\s+/g, " "),
        "CREATE UNIQUE INDEX provider_connections_default_key ON public.provider_connections USING btree (tenant_id, kind, environment) WHERE is_default");

      const contender = await seedConnection(h, org, { kind: "invoice" });
      const winner = await seedConnection(h, org, { kind: "invoice" });
      hooks.beforeClear = async () => {
        assert.equal((await post(h, org, winner, "default")).status, 200);
      };
      assert.deepEqual(await post(h, org, contender, "default"), {
        status: 409, body: { error: "default_conflict" },
      });
      const raced = await snapshot(h, org);
      assert.deepEqual(raced.rows.filter(row => row.is_default).map(row => row.id).sort(), [next, winner].sort());
      assert.equal(raced.audits.length, after.audits.length + 1);
      assert.ok(!raced.audits.some(event => event.entity_id === contender));
    });

    await t.test("F2 ativar, marcar padrão e aposentar conexão de outra organização respondem 404 e nada muda lá", async () => {
      const draft = await seedConnection(h, other, { status: "draft" });
      const active = await seedConnection(h, other);
      const before = await snapshot(h, other);
      for (const [route, id] of [["activate", draft], ["default", active], ["retire", active]] as const) {
        assert.deepEqual(await post(h, org, id, route), { status: 404, body: { error: "connection_not_found" } });
      }
      assert.deepEqual(await snapshot(h, other), before);
    });

    await t.test("F2 o banco recusa padrão fora do estado ativo", async () => {
      const draft = await seedConnection(h, other, { status: "draft", kind: "invoice" });
      await assertCheck(h, other, tx => tx.$executeRaw`UPDATE provider_connections SET is_default = true
        WHERE tenant_id = ${other.tenantId}::uuid AND id = ${draft}::uuid`);
    });

    await t.test("F2 padrão de teste e padrão de produção convivem; marcar o de teste deixa o de produção igual", async () => {
      const production = await seedConnection(h, other, { environment: "production", isDefault: true });
      const former = await seedConnection(h, other, { isDefault: true });
      const candidate = await seedConnection(h, other);
      assert.equal((await post(h, other, candidate, "default")).status, 200);
      const { rows } = await snapshot(h, other);
      assert.deepEqual(rows.filter(row => row.is_default).map(row => row.id).sort(), [production, candidate].sort());
      assert.equal(rows.find(row => row.id === former)?.is_default, false);
    });

    await t.test("F2 o banco recusa conexão aposentada sem data de aposentadoria e data de aposentadoria em conexão viva", async () => {
      const live = await seedConnection(h, org);
      await assertCheck(h, org, tx => tx.$executeRaw`UPDATE provider_connections SET status = 'retired'
        WHERE tenant_id = ${org.tenantId}::uuid AND id = ${live}::uuid`);
      await assertCheck(h, org, tx => tx.$executeRaw`UPDATE provider_connections SET retired_at = now()
        WHERE tenant_id = ${org.tenantId}::uuid AND id = ${live}::uuid`);
      const [constraint] = await h.admin.$queryRaw<{ definition: string }[]>`
        SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint
        WHERE conrelid = 'public.provider_connections'::regclass AND conname = 'provider_connections_retired_ck'`;
      assert.equal(constraint?.definition, "CHECK (((status = 'retired'::text) = (retired_at IS NOT NULL)))");
      assert.equal((await post(h, org, live, "retire")).status, 200);
      const retired = (await snapshot(h, org)).rows.find(row => row.id === live);
      assert.equal(retired?.status, "retired");
      assert.ok(retired?.retired_at instanceof Date);
    });
  } finally {
    await desmontarSessaoReal(h);
  }
});
