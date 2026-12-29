import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";
import { sweepTenant } from "./helpers/sweep-tenant.js";

const title = {
  direction: "receivable",
  party_type: "other",
  party_name: "Contraparte de teste",
  issue_date: "2027-03-01",
  due_date: "2027-03-10",
  amount: 10,
};

const accountMissing = {
  code: "creation_requirement_missing",
  reason: "creation_requirement_missing",
  field: "account_id",
};

const connectionString = process.env.DATABASE_URL;

type TitleResponse = {
  error?: { code: string; reason: string; field?: string; message: string };
  data?: { id: string; accountId: string | null; titles?: { id: string; accountId: string | null }[] };
};

if (!connectionString) {
  test("F13 avulso · sem conta prevista o serviço recusa título novo", async () => {
    const { createMemoryFinancialTitleService } = await import("../src/modules/financial-titles/financial-title.service.js");
    const service = createMemoryFinancialTitleService();
    await assert.rejects(
      () => service.createTitle({
        tenantId: randomUUID(),
        userId: randomUUID(),
        roles: ["finance"],
        permissions: ["financial_receivables:create"],
      }, title),
      { statusCode: 422, ...accountMissing },
    );
  });

  test("F13 parcelas · conta prevista é obrigatória e uma recusa não reserva a chave", async () => {
    const { createMemoryFinancialTitleService } = await import("../src/modules/financial-titles/financial-title.service.js");
    const { seedMemoryTitleAccount } = await import("./financial-title-account-fixture.js");
    const service = createMemoryFinancialTitleService();
    const actor = {
      tenantId: randomUUID(),
      userId: randomUUID(),
      roles: ["finance"],
      permissions: ["financial_receivables:create"],
    };
    const body = {
      ...title,
      client_action_id: randomUUID(),
      total_amount: title.amount,
      installments: [{ due_date: title.due_date, amount: title.amount }],
    };
    await assert.rejects(() => service.createInstallments(actor, body), { statusCode: 422, ...accountMissing });

    const accountId = await seedMemoryTitleAccount(actor.tenantId);
    const valid = { ...body, account_id: accountId };
    const created = await service.createInstallments(actor, valid);
    assert.equal(created.replayed, false);
    assert.deepEqual(created.titles.map((item) => item.accountId), [accountId]);
    const replay = await service.createInstallments(actor, valid);
    assert.equal(replay.replayed, true);
    assert.equal(replay.launch.id, created.launch.id);
    assert.deepEqual(replay.titles.map((item) => item.id), created.titles.map((item) => item.id));
  });

  test("F13 avulso · contrato HTTP com PostgreSQL", { skip: "Requer DATABASE_URL e migrações." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  test("F13 avulso · contrato HTTP com PostgreSQL", async (t) => {
    const [
      { prisma: db }, { withTenantRls }, { createApp }, { PrismaCoreSaasService },
      { PrismaCoreSaasStore }, repositories, { signAccessToken },
    ] = await Promise.all([
      import("../src/database/prisma.js"),
      import("../src/database/rls.js"),
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
    ]);

    let server: Server | undefined;
    let tenantId: string | undefined;
    const roleIds: string[] = [];
    try {
      const mark = randomUUID();
      const tenant = await db.tenant.create({
        data: { name: "Conta prevista", slug: `conta-prevista-${mark}`, modules: [...TODOS_OS_MODULOS] },
      });
      tenantId = tenant.id;
      const where = { tenant_id: tenant.id };
      const user = await withTenantRls(db, tenant.id, (tx) =>
        tx.user.create({ data: { ...where, name: "Tesouraria", email: `${mark}@example.invalid` } }),
      );
      const role = await db.role.create({
        data: { tenant_id: tenant.id, key: "finance", name: "Financeiro", scope: "tenant" },
      });
      roleIds.push(role.id);
      for (const key of ["financial_receivables:create", "customers:read", "customers:create"]) {
        const permission = await ensurePermission(db, key);
        await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
      }
      await db.userRoleAssignment.create({ data: { ...where, user_id: user.id, role_id: role.id } });
      await db.userAccessScope.create({
        data: { ...where, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id },
      });
      const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email: user.email, roles: ["finance"] });
      const service = new PrismaCoreSaasService(new PrismaCoreSaasStore(
        db, new repositories.TenantRepository(db), new repositories.UserRepository(db),
        new repositories.RoleRepository(db), new repositories.UserRoleRepository(db),
        new repositories.AuditLogRepository(db),
      ));
      server = createApp(service).listen(0, "127.0.0.1");
      await once(server, "listening");
      const { port } = server.address() as AddressInfo;
      async function post(body: Record<string, unknown>, suffix = "") {
        const response = await fetch(`http://127.0.0.1:${port}/api/v1/financial-titles${suffix}`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        return { status: response.status, body: (await response.json()) as TitleResponse };
      }
      const counts = () => withTenantRls(db, tenant.id, async (tx) => ({
        titles: await tx.financialTitle.count({ where }),
        entries: await tx.financialEntry.count({ where }),
        changes: await tx.financialTitleChange.count({ where }),
        launches: await tx.financialTitleLaunch.count({ where }),
        customers: await tx.customer.count({ where }),
        titleAudits: await tx.auditLog.count({
          where: { ...where, action: { in: ["financial_title.created", "customer.created"] } },
        }),
      }));
      const quick = { party_type: "customer", party: { name: "Cliente de teste", document: "52998224725", phone: "11999990000" } };
      const key = { client_action_id: randomUUID() };
      const keyedQuick = { ...quick, client_action_id: randomUUID() };

      await t.test("conta ausente recusa os quatro fluxos sem gravar título, entrada ou trilha", async () => {
        const before = await counts();
        for (const extra of [{}, quick, key, keyedQuick]) {
          const denied = await post({ ...title, ...extra });
          assert.equal(denied.status, 422, JSON.stringify(denied.body));
          assert.deepEqual(denied.body.error, { ...accountMissing, message: 'O cadastro exige o campo "account_id".' });
          assert.deepEqual(await counts(), before);
        }
      });

      await t.test("lado proibido e pátio explícito inexistente mantêm a precedência", async () => {
        const before = await counts();
        const side = await post({ ...title, direction: "payable" });
        assert.equal(side.status, 403, JSON.stringify(side.body));
        assert.equal(side.body.error?.reason, "direction_forbidden");
        const yard = await post({ ...title, yard_id: randomUUID(), ...key });
        assert.equal(yard.status, 404, JSON.stringify(yard.body));
        assert.equal(yard.body.error?.reason, "yard_not_found");
        assert.deepEqual(await counts(), before);
      });

      await t.test("conta válida grava e a mesma chave repete sem nova escrita", async () => {
        const account = await withTenantRls(db, tenant.id, (tx) =>
          tx.financialAccount.create({ data: { ...where, name: "Caixa de teste", kind: "cash" } }),
        );
        const simple = await post({ ...title, accountId: account.id });
        assert.equal(simple.status, 201, JSON.stringify(simple.body));
        assert.equal(simple.body.data?.accountId, account.id);
        const keyed = { ...title, ...keyedQuick, account_id: account.id };
        const created = await post(keyed);
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const createdTitle = created.body.data;
        assert.ok(createdTitle);
        assert.equal(createdTitle.accountId, account.id);
        const stored = await withTenantRls(db, tenant.id, (tx) =>
          tx.financialTitle.findFirstOrThrow({ where: { ...where, id: createdTitle.id } }),
        );
        assert.equal(stored.account_id, account.id);
        const before = await counts();
        const repeat = await post(keyed);
        assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
        assert.equal(repeat.body.data?.id, createdTitle.id);
        assert.deepEqual(await counts(), before);
      });

      await t.test("parcelamento sem conta não grava e conta válida preserva replay no avulso", async () => {
        const account = await withTenantRls(db, tenant.id, (tx) =>
          tx.financialAccount.create({ data: { ...where, name: "Caixa de parcelas", kind: "cash" } }),
        );
        const request = { ...title, client_action_id: randomUUID() };
        const installments = {
          ...request, total_amount: title.amount, installments: [{ due_date: title.due_date, amount: title.amount }],
        };
        const initial = await counts();
        const denied = await post(installments, "/installments");
        assert.equal(denied.status, 422, JSON.stringify(denied.body));
        assert.deepEqual(denied.body.error, { ...accountMissing, message: 'O cadastro exige o campo "account_id".' });
        assert.deepEqual(await counts(), initial);

        const installment = await post({ ...installments, account_id: account.id }, "/installments");
        assert.equal(installment.status, 201, JSON.stringify(installment.body));
        const created = installment.body.data?.titles?.[0];
        assert.ok(created);
        assert.equal(created.accountId, account.id);

        const before = await counts();
        const repeat = await post({ ...request, account_id: account.id });
        assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
        assert.deepEqual([repeat.body.data?.id, repeat.body.data?.accountId], [created.id, account.id]);
        assert.deepEqual(await counts(), before);
      });

      await t.test("replay legado sem conta devolve o título antigo sem gravar", async () => {
        const legacyKey = randomUUID();
        const old = await withTenantRls(db, tenant.id, (tx) => tx.financialTitle.create({
          data: {
            ...where, direction: title.direction, party_type: title.party_type, party_name: title.party_name,
            amount: title.amount, issue_date: new Date(title.issue_date), due_date: new Date(title.due_date),
            status: "open", competencia: "2027-03", created_by: user.id, client_action_id: legacyKey,
          },
        }));
        const before = await counts();
        const repeat = await post({ ...title, client_action_id: legacyKey });
        assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
        assert.deepEqual([repeat.body.data?.id, repeat.body.data?.accountId], [old.id, null]);
        assert.deepEqual(await counts(), before);
      });
    } finally {
      try {
        if (server) await new Promise<void>((resolve) => server?.close(() => resolve()));
        if (tenantId) {
          await db.$transaction([
            db.$executeRaw`ALTER TABLE financial_title_changes DISABLE TRIGGER financial_title_changes_block_mutation`,
            db.$executeRaw`DELETE FROM financial_title_changes WHERE tenant_id = ${tenantId}::uuid`,
            db.$executeRaw`ALTER TABLE financial_title_changes ENABLE TRIGGER financial_title_changes_block_mutation`,
          ]);
          await db.$executeRaw`DELETE FROM financial_titles WHERE tenant_id = ${tenantId}::uuid`;
          await db.$transaction([
            db.$executeRaw`ALTER TABLE financial_title_launches DISABLE TRIGGER financial_title_launches_block_mutation`,
            db.$executeRaw`DELETE FROM financial_title_launches WHERE tenant_id = ${tenantId}::uuid`,
            db.$executeRaw`ALTER TABLE financial_title_launches ENABLE TRIGGER financial_title_launches_block_mutation`,
          ]);
          await sweepTenant(db, tenantId, roleIds);
        }
      } finally {
        await db.$disconnect();
      }
    }
  });
}
