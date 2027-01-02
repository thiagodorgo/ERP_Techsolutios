import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";

import type { InMemoryCoreSaasStore } from "../src/modules/core-saas/store/core-saas.store.js";
import { createEphemeralRole, type EphemeralRole } from "./helpers/auth-identity-fixture.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

// B-GRV-TELA-TROCA-DE-REGISTRO · F1a (T-16) — o servidor não liquida linha de outro profissional nem de outro período. Pela
// ROTA HTTP, no PostgreSQL real, com o app inteiro sob um papel efêmero NOSUPERUSER NOBYPASSRLS e o acesso de produção:
// token JWT, papel e permissões gravados no banco (concessão nominal; nada depende da semente).
//
// "Nada foi pago" é medido no banco: marca de liquidação, crédito no extrato e auditoria, antes e depois.

const connectionString = process.env.DATABASE_URL;
const GRANTED = ["commissions:read", "commissions:settle"] as const;

type Org = { readonly tenantId: string; readonly userId: string; readonly token: string; readonly policyId: string };
type Reply = { readonly status: number; readonly body: Record<string, any> };

if (!connectionString) {
  test("T-16 (liquidação confere profissional e período) exige DATABASE_URL", { skip: "PostgreSQL fixture required" });
} else {
  let admin: any;
  let role: EphemeralRole | undefined;
  let server: Server | undefined;
  let memStore: InMemoryCoreSaasStore | undefined;
  let baseUrl = "";
  let org: Org;
  let otherOrg: Org;

  const one = async (sql: string, ...params: unknown[]): Promise<string> =>
    ((await admin.$queryRawUnsafe(sql, ...params)) as Array<{ id: string }>)[0]!.id;

  async function call(actor: Org, method: string, path: string, body?: Record<string, unknown>): Promise<Reply> {
    const response = await fetch(`${baseUrl}/api/v1/commissions${path}`, {
      method,
      headers: { "content-type": "application/json", authorization: `Bearer ${actor.token}` },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Record<string, any>) : {} };
  }

  const settle = (body: Record<string, unknown>, actor = org) => call(actor, "POST", "/settlements", body);

  const seedUser = (tenantId: string, name: string) =>
    one(
      `INSERT INTO users (tenant_id, name, email, status) VALUES ($1::uuid, $2, $3, 'active') RETURNING id`,
      tenantId,
      name,
      `liquidacao-${randomUUID()}@example.invalid`,
    );

  async function professional(tenantId = org.tenantId): Promise<string> {
    const userId = await seedUser(tenantId, "Profissional");
    await one(
      `INSERT INTO operator_profiles (tenant_id, user_id, full_name, updated_at) VALUES ($1::uuid, $2::uuid, 'Profissional', now()) RETURNING id`,
      tenantId,
      userId,
    );
    return userId;
  }

  /** Comissão liberada para pagar (origem sem ordem de serviço: nada aqui depende do portão de cancelamento). */
  async function commission(payeeId: string, createdAt: string, amount = 100, target = org): Promise<string> {
    const eventId = await one(
      `INSERT INTO commission_basis_events (tenant_id, source_type, source_id, source_event_name, idempotency_key, payload, occurred_at)
       VALUES ($1::uuid, 'manual', $2, 'teste.liquidacao', $2, '{}'::jsonb, $3::timestamptz) RETURNING id`,
      target.tenantId,
      randomUUID(),
      createdAt,
    );
    return one(
      `INSERT INTO commission_calculations (tenant_id, basis_event_id, policy_id, payee_id, amount, status, calculation_snapshot, idempotency_key, created_at)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::numeric, 'approved', '{}'::jsonb, $6, $7::timestamptz) RETURNING id`,
      target.tenantId,
      eventId,
      target.policyId,
      payeeId,
      String(amount),
      randomUUID(),
      createdAt,
    );
  }

  /** O que existe de pagamento na organização: marcas nas linhas, créditos no extrato e auditorias de liquidação. */
  async function payments(target = org) {
    const [row] = (await admin.$queryRawUnsafe(
      `SELECT (SELECT coalesce(string_agg(id::text, ',' ORDER BY id), '') FROM commission_calculations
                WHERE tenant_id = $1::uuid AND settled_at IS NOT NULL) AS marked,
              (SELECT count(*)::int FROM professional_statement_entries WHERE tenant_id = $1::uuid) AS credits,
              (SELECT coalesce(sum(amount), 0)::text FROM professional_statement_entries WHERE tenant_id = $1::uuid) AS total,
              (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1::uuid AND action = 'commission.settled') AS audits`,
      target.tenantId,
    )) as Array<{ marked: string; credits: number; total: string; audits: number }>;
    return row!;
  }

  async function assertRefused(body: Record<string, unknown>, label: string): Promise<void> {
    const before = await payments();
    const reply = await settle(body);
    assert.deepEqual(
      { status: reply.status, code: reply.body.error?.code, reason: reply.body.error?.reason },
      { status: 409, code: "COMMISSION_SETTLEMENT_CONFLICT", reason: "settlement_selection_changed" },
      `${label}: ${JSON.stringify(reply.body)}`,
    );
    assert.deepEqual(await payments(), before, `${label}: nada foi pago`);
  }

  async function assertPaid(body: Record<string, unknown>, ids: readonly string[], label: string): Promise<void> {
    const reply = await settle(body);
    assert.equal(reply.status, 200, `${label}: ${JSON.stringify(reply.body)}`);
    assert.deepEqual(
      reply.body.data.lines.map((line: { calculationId: string; outcome: string }) => [line.calculationId, line.outcome]),
      ids.map((id) => [id, "settled"]),
      label,
    );
  }

  async function seedOrg(label: string): Promise<Org> {
    const { signAccessToken } = await import("../src/modules/auth/index.js");
    const slug = `liquidacao-troca-${label}-${randomUUID().slice(0, 8)}`;
    const modules = ["finance", "commissions"];
    const tenantId = await one(`INSERT INTO tenants (name, slug, modules) VALUES ($1, $1, $2::text[]) RETURNING id`, slug, modules);
    // O portão de módulos lê a organização pelo serviço em memória injetado no app: o INSERT no banco, sozinho, não o satisfaz.
    memStore!.saveTenant({ id: tenantId, name: slug, status: "active", modules, createdAt: new Date() } as never);
    const roleId = await one(`INSERT INTO roles (tenant_id, key, name, scope) VALUES ($1::uuid, 'finance', 'Financeiro', 'tenant') RETURNING id`, tenantId);
    const userId = await seedUser(tenantId, "Financeiro");
    await admin.userRoleAssignment.create({ data: { tenant_id: tenantId, user_id: userId, role_id: roleId } });
    // A trava por área (B-DEPLOY-ACESSOS-INICIAIS F6) só abre esta rota para quem vê a empresa inteira.
    await admin.userAccessScope.create({ data: { tenant_id: tenantId, user_id: userId, scope_type: "ORGANIZATION", created_by: userId, updated_by: userId } });
    for (const key of GRANTED) {
      const permission = await ensurePermission(admin, key);
      await admin.$executeRawUnsafe(
        `INSERT INTO user_permission_grants (tenant_id, user_id, permission_id, effect, starts_at, expires_at, reason, created_by, updated_by)
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'allow', now() - interval '1 minute', now() + interval '1 day', 'Arranjo do teste da liquidação', $2::uuid, $2::uuid)`,
        tenantId,
        userId,
        permission.id,
      );
    }
    const policyId = await one(
      `INSERT INTO commission_policies (tenant_id, name, scope, vertical, status, effective_from) VALUES ($1::uuid, 'Política do teste', 'tenant', 'field_services', 'active', now()) RETURNING id`,
      tenantId,
    );
    const token = await signAccessToken({ user_id: userId, tenant_id: tenantId, email: `liquidacao-${userId}@example.invalid`, roles: ["finance"] });
    return { tenantId, userId, token, policyId };
  }

  before(async () => {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin = createPrismaClient(connectionString);
    role = await createEphemeralRole(admin, connectionString);
    const posture = (await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = $1`, role.roleName)) as unknown[];
    assert.deepEqual(posture, [{ rolsuper: false, rolbypassrls: false }]);

    (globalThis as { prisma?: unknown }).prisma = role.client;
    process.env.CORE_SAAS_PERSISTENCE = "prisma";
    process.env.LOG_LEVEL = "silent";
    process.env.JWT_SECRET ??= "dev-only-change-me";
    process.env.JWT_EXPIRES_IN ??= "15m";
    const [envModule, { createApp }, { MemoryCoreSaasAdapter }, { CoreSaasRegistry }, { InMemoryCoreSaasStore }] = await Promise.all([
      import("../src/config/env.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
      import("../src/modules/core-saas/services/core-saas.service.js"),
      import("../src/modules/core-saas/store/core-saas.store.js"),
    ]);
    (envModule.env as unknown as { CORE_SAAS_PERSISTENCE: string }).CORE_SAAS_PERSISTENCE = "prisma";
    memStore = new InMemoryCoreSaasStore();
    server = createApp(new MemoryCoreSaasAdapter(new CoreSaasRegistry(memStore))).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server!.once("listening", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    org = await seedOrg("a");
    otherOrg = await seedOrg("b");
  });

  after(async () => {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    const { drainCloudUsageBestEffortForTests } = await import("../src/modules/cloud-usage/cloud-usage.service.js");
    await drainCloudUsageBestEffortForTests();
    for (const target of [org, otherOrg]) {
      if (!target) continue;
      await admin.$transaction(
        async (tx: any) => {
          await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
          await tx.$executeRawUnsafe("SET LOCAL session_replication_role = 'replica'");
          await sweepTenant(tx, target.tenantId, []);
        },
        { timeout: 60_000 },
      );
    }
    delete (globalThis as { prisma?: unknown }).prisma;
    await role?.drop();
    await admin?.$disconnect();
  });

  test("o servidor não paga linha de outro profissional nem de outro período", async (t) => {
    const december = { from: "2026-12-01", to: "2026-12-31" };

    await t.test("outro profissional: 409, e o lote com uma linha errada não paga nenhuma", async () => {
      const [ana, bruno] = [await professional(), await professional()];
      const [fromAna, fromBruno] = [await commission(ana, "2026-12-10T10:00:00Z", 900), await commission(bruno, "2026-12-10T10:00:00Z")];
      await assertRefused({ calculationIds: [fromAna], payeeId: bruno, ...december }, "linha só da Ana");
      await assertRefused({ calculationIds: [fromBruno, fromAna], payeeId: bruno, ...december }, "a certa vem antes da errada");
      await assertRefused({ calculationIds: [fromAna, fromBruno], payee_id: bruno }, "a errada vem antes, sem período");
      await assertPaid({ calculationIds: [fromBruno], payeeId: bruno, ...december }, [fromBruno], "só a linha do Bruno");
    });

    await t.test("outro período: 409 por qualquer das duas datas, e nenhuma linha do lote é paga", async () => {
      const ana = await professional();
      const [november, inside, january] = [
        await commission(ana, "2026-11-30T23:59:59.999Z"),
        await commission(ana, "2026-12-10T10:00:00Z"),
        await commission(ana, "2027-01-02T10:00:00Z"),
      ];
      await assertRefused({ calculationIds: [inside, november], payeeId: ana, ...december }, "antes da inicial");
      await assertRefused({ calculationIds: [inside, january], payeeId: ana, ...december }, "depois da final");
      await assertRefused({ calculationIds: [november], payeeId: ana, from: december.from }, "só a inicial");
      await assertRefused({ calculationIds: [january], payeeId: ana, to: december.to }, "só a final");
      await assertPaid({ calculationIds: [inside], payeeId: ana, ...december }, [inside], "dentro do período");
    });

    await t.test("linha já paga de outro profissional também recusa o lote inteiro", async () => {
      const [ana, bruno] = [await professional(), await professional()];
      const [paidLine, open] = [await commission(ana, "2026-12-10T10:00:00Z"), await commission(bruno, "2026-12-10T10:00:00Z")];
      await assertPaid({ calculationIds: [paidLine] }, [paidLine], "arranjo");
      await assertRefused({ calculationIds: [open, paidLine], payeeId: bruno, ...december }, "já paga da Ana no lote do Bruno");
    });

    await t.test("a régua do pagamento é a da lista: o que ela mostra paga, o que ela não mostra é recusado", async () => {
      const ana = await professional();
      // O período é o dia de São Paulo (UTC-3): dezembro vai de 01/12 03:00Z a 01/01 02:59:59.999Z. Um instante antes, as duas bordas, um depois.
      const dates = ["2026-12-01T02:59:59.999Z", "2026-12-01T03:00:00.000Z", "2027-01-01T02:59:59.999Z", "2027-01-01T03:00:00.000Z"];
      const lines: string[] = [];
      for (const date of dates) lines.push(await commission(ana, date));
      const listed = await call(org, "GET", `/calculations?payee_id=${ana}&from=${december.from}&to=${december.to}&limit=100`);
      assert.equal(listed.status, 200, JSON.stringify(listed.body));
      const shown = lines.filter((id) => listed.body.items.some((item: { id: string }) => item.id === id));
      assert.deepEqual(shown, [lines[1], lines[2]], "as duas bordas entram na lista");
      for (const hidden of lines.filter((id) => !shown.includes(id))) {
        await assertRefused({ calculationIds: [hidden], payeeId: ana, ...december }, "fora da lista");
      }
      await assertPaid({ calculationIds: shown, payeeId: ana, ...december }, shown, "o que a lista mostra");
    });

    await t.test("sem os campos segue como hoje: paga linhas de profissionais e meses diferentes", async () => {
      const [ana, bruno] = [await professional(), await professional()];
      const lines = [await commission(ana, "2026-11-10T10:00:00Z", 30), await commission(bruno, "2026-12-10T10:00:00Z", 70)];
      const before = await payments();
      await assertPaid({ calculationIds: lines }, lines, "sem conferência");
      const now = await payments();
      assert.deepEqual([now.credits - before.credits, Number(now.total) - Number(before.total), now.audits - before.audits], [2, 100, 1]);
    });

    await t.test("falha no segundo profissional não paga o primeiro", async () => {
      const [ana, withoutProfile] = [await professional(), await seedUser(org.tenantId, "Pessoa sem cadastro de profissional")];
      const [valid, invalid] = [await commission(ana, "2026-12-10T10:00:00Z"), await commission(withoutProfile, "2026-12-10T10:00:00Z")];
      const before = await payments();
      const reply = await settle({ calculationIds: [valid, invalid] });
      assert.deepEqual([reply.status, reply.body.error?.reason], [422, "payee_not_a_professional"], JSON.stringify(reply.body));
      assert.deepEqual(await payments(), before, "nada foi pago");
      await assertPaid({ calculationIds: [valid] }, [valid], "sozinha, a linha válida paga");
    });

    await t.test("campo inválido é 400, e linha de outra organização continua 404; nada é pago", async () => {
      const ana = await professional();
      const line = await commission(ana, "2026-12-10T10:00:00Z");
      const foreignPayee = await professional(otherOrg.tenantId);
      const foreign = await commission(foreignPayee, "2026-12-10T10:00:00Z", 100, otherOrg);
      const before = [await payments(), await payments(otherOrg)];
      const statuses: number[] = [];
      for (const body of [
        { calculationIds: [line], payeeId: "nao-e-uuid" },
        { calculationIds: [line], from: "ontem" },
        { calculationIds: [line], from: december.to, to: december.from },
        { calculationIds: [foreign], payeeId: foreignPayee, ...december },
      ]) {
        statuses.push((await settle(body)).status);
      }
      assert.deepEqual(statuses, [400, 400, 400, 404]);
      assert.deepEqual([await payments(), await payments(otherOrg)], before);
    });
  });
}
