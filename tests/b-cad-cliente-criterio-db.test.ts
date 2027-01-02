import "dotenv/config";
import { RBAC_WRITE_LOCK_SQL } from "./helpers/rbac-table-locks.js";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test, { after } from "node:test";

import type { PrismaClient } from "@prisma/client";

import type { Customer } from "../src/modules/customers/customer.types.js";
import { ensurePermission } from "./helpers/db-permissions.js";
import { TODOS_OS_MODULOS } from "./helpers/san3-18-modulos.js";

// Cliente nasce com CPF/CNPJ (dígito conferido, gravado só com dígitos) e um contato (telefone ou e-mail),
// pela rota de clientes e pelo cadastro rápido do título. Documentos e contatos abaixo são fictícios.

const connectionString = process.env.DATABASE_URL;

test("T-43c CPF e CNPJ com dígito errado são recusados; o certo é gravado só com dígitos", async () => {
  const { createMemoryCustomerService } = await import("../src/modules/customers/customer.service.js");
  const service = createMemoryCustomerService();
  const actor = { tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] };
  for (const document of ["12345678901", "529.982.247-24", "11111111111", "12.345.678/0001-90"]) {
    await assert.rejects(
      () => service.create(actor, { name: "Cliente Fictício", document, phone: "11999990000" }),
      (error: unknown) => (error as { reason?: string }).reason === "invalid_document",
      document,
    );
  }
  assert.equal((await service.list(actor, {})).total, 0);
  const cpf = await service.create(actor, { name: "A", document: "529.982.247-25", phone: "11999990000" });
  const cnpj = await service.create(actor, { name: "B", document: "12.345.678/0001-95", email: "b@example.com" });
  assert.deepEqual([cpf.document, cnpj.document], ["52998224725", "12345678000195"]);
  assert.equal((await service.list(actor, { search: "529.982" })).total, 1, "a busca pontuada acha o gravado com dígitos");
});

if (!connectionString) {
  test("b-cad-cliente-criterio (-db): exige DATABASE_URL e banco migrado", { skip: "Executado no backend-postgres do CI." });
} else {
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  process.env.LOG_LEVEL = "silent";
  process.env.JWT_SECRET ??= "dev-only-change-me";
  process.env.JWT_EXPIRES_IN ??= "15m";

  let admin: PrismaClient;
  const tenantIds: string[] = [];
  const servers: Server[] = [];

  async function client(): Promise<PrismaClient> {
    const { createPrismaClient } = await import("../src/database/pg-connection.js");
    admin ??= createPrismaClient(connectionString!);
    return admin;
  }

  after(async () => {
    for (const server of servers) server.close();
    if (!admin) return;
    await admin.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(RBAC_WRITE_LOCK_SQL);
      await tx.$executeRaw`SET LOCAL session_replication_role = 'replica'`;
      const tables = await tx.$queryRaw<{ table_name: string }[]>`
        SELECT c.table_name FROM information_schema.columns c
        JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
        WHERE c.table_schema = 'public' AND c.column_name = 'tenant_id'`;
      await tx.$executeRawUnsafe(`DELETE FROM "role_permissions" WHERE role_id IN (SELECT id FROM "roles" WHERE tenant_id = ANY($1::uuid[]))`, tenantIds);
      for (const { table_name } of tables) {
        await tx.$executeRawUnsafe(`DELETE FROM "${table_name}" WHERE tenant_id::text = ANY($1::text[])`, tenantIds);
      }
      await tx.$executeRawUnsafe(`DELETE FROM "tenants" WHERE id = ANY($1::uuid[])`, tenantIds);
    });
    await admin.$disconnect();
  });

  async function world() {
    const db = await client();
    const mark = randomUUID().replaceAll("-", "").slice(0, 12);
    const tenant = await db.tenant.create({ data: { name: `Cliente ${mark}`, slug: `cli-${mark}`, modules: [...TODOS_OS_MODULOS] } });
    tenantIds.push(tenant.id);
    const user = await db.user.create({ data: { tenant_id: tenant.id, name: "Gestão", email: `g-${mark}@example.invalid` } });
    await db.userAccessScope.create({ data: { tenant_id: tenant.id, user_id: user.id, scope_type: "ORGANIZATION", created_by: user.id, updated_by: user.id } });
    const role = await db.role.create({ data: { tenant_id: tenant.id, key: "manager", name: `Gestão ${mark}`, scope: "tenant" } });
    for (const key of ["customers:read", "customers:create", "customers:update", "financial_titles:read", "financial_titles:create"]) {
      const permission = await ensurePermission(db, key);
      await db.rolePermission.create({ data: { role_id: role.id, permission_id: permission.id } });
    }
    await db.userRoleAssignment.create({ data: { tenant_id: tenant.id, user_id: user.id, role_id: role.id } });
    const actor = { tenantId: tenant.id, userId: user.id, roles: [], permissions: [] };
    const account = await db.financialAccount.create({ data: { tenant_id: tenant.id, name: "Conta prevista", kind: "bank", currency: "BRL" } });
    return { db, tenantId: tenant.id, user, actor, accountId: account.id };
  }

  async function api(w: Awaited<ReturnType<typeof world>>) {
    const [{ createApp }, { PrismaCoreSaasService }, { PrismaCoreSaasStore }, repositories, { signAccessToken }] = await Promise.all([
      import("../src/app.js"),
      import("../src/modules/core-saas/services/prisma-core-saas.service.js"),
      import("../src/modules/core-saas/store/prisma-core-saas.store.js"),
      import("../src/modules/core-saas/repositories/index.js"),
      import("../src/modules/auth/index.js"),
    ]);
    const { db } = w;
    const app = createApp(new PrismaCoreSaasService(new PrismaCoreSaasStore(
      db,
      new repositories.TenantRepository(db),
      new repositories.UserRepository(db),
      new repositories.RoleRepository(db),
      new repositories.UserRoleRepository(db),
      new repositories.AuditLogRepository(db),
    )));
    const server = app.listen(0);
    servers.push(server);
    const token = await signAccessToken({ user_id: w.user.id, tenant_id: w.tenantId, email: w.user.email, roles: ["manager"] });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
    return async (path: string, body: unknown) => {
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as any };
    };
  }

  async function customerService(repository?: unknown) {
    const [{ CustomerService }, { RlsPrismaCustomerRepository }] = await Promise.all([
      import("../src/modules/customers/customer.service.js"),
      import("../src/modules/customers/customer-prisma.repository.js"),
    ]);
    const db = await client();
    return new CustomerService((repository as never) ?? new RlsPrismaCustomerRepository(db));
  }

  const reason = (expected: string) => (error: unknown) => (error as { reason?: string }).reason === expected;
  const customers = (w: { db: PrismaClient; tenantId: string }) => w.db.customer.count({ where: { tenant_id: w.tenantId } });

  test("T-43a (-db) pela rota de clientes: incompleto é 422 com o que falta e nada é gravado", async () => {
    const w = await world();
    const post = await api(w);
    const cases = [
      [{ phone: "11999990000" }, /Informe: documento \(CPF ou CNPJ\)\.$/],
      [{ document: "529.982.247-25" }, /Informe: contato \(telefone ou e-mail\)\.$/],
      [{}, /documento \(CPF ou CNPJ\), contato \(telefone ou e-mail\)\.$/],
    ] as const;
    for (const [fields, message] of cases) {
      const response = await post("/customers", { name: "Cliente Fictício", ...fields });
      assert.equal(response.status, 422, JSON.stringify(response.body));
      assert.equal(response.body.error.reason, "customer_incomplete");
      assert.match(response.body.error.message, message);
    }
    assert.equal(await customers(w), 0);
    const onlyPhone = await post("/customers", { name: "Só telefone", document: "529.982.247-25", phone: "11999990000" });
    const onlyEmail = await post("/customers", { name: "Só e-mail", document: "11144477735", email: "c@example.com" });
    assert.deepEqual([onlyPhone.status, onlyEmail.status], [201, 201], JSON.stringify([onlyPhone.body, onlyEmail.body]));
  });

  test("T-43b (-db) pelo cadastro rápido do título: a mesma recusa, sem cliente e sem título", async () => {
    const w = await world();
    const post = await api(w);
    const title = { account_id: w.accountId, direction: "receivable", party_type: "customer", amount: 10, due_date: "2027-03-10", issue_date: "2027-03-01" };
    for (const party of [{ name: "Sem nada" }, { name: "Sem contato", document: "529.982.247-25" }, { name: "Sem documento", phone: "11999990000" }]) {
      for (const extra of [{}, { client_action_id: randomUUID() }]) {
        const response = await post("/financial-titles", { ...title, ...extra, party });
        assert.equal(response.status, 422, JSON.stringify(response.body));
        assert.equal(response.body.error.reason, "customer_incomplete");
      }
    }
    assert.equal(await customers(w), 0);
    assert.equal(await w.db.financialTitle.count({ where: { tenant_id: w.tenantId } }), 0);
    const complete = await post("/financial-titles", { ...title, party: { name: "Completo", document: "529.982.247-25", email: "c@example.com" } });
    assert.equal(complete.status, 201, JSON.stringify(complete.body));
    assert.equal((await w.db.customer.findFirstOrThrow({ where: { tenant_id: w.tenantId } })).document, "52998224725");
  });

  test("T-43d (-db) o mesmo documento com e sem pontos é 409, inclusive contra cadastro antigo pontuado", async () => {
    const w = await world();
    const service = await customerService();
    const base = { name: "Cliente", phone: "11999990000" };
    await service.create(w.actor, { ...base, document: "529.982.247-25" });
    await assert.rejects(() => service.create(w.actor, { ...base, document: "52998224725" }), reason("duplicate_document"));
    await w.db.customer.create({ data: { tenant_id: w.tenantId, name: "Antigo", document: "111.444.777-35" } });
    await assert.rejects(() => service.create(w.actor, { ...base, document: "11144477735" }), reason("duplicate_document"));
    const other = await service.create(w.actor, { ...base, document: "12.345.678/0001-95" });
    await assert.rejects(() => service.update(w.actor, other.id, { document: "11144477735" }), reason("duplicate_document"));
    assert.equal(await customers(w), 3);
  });

  test("T-43d (-db) duas criações juntas, uma pontuada e outra não: uma nasce, a outra é 409", async () => {
    const w = await world();
    const { RlsPrismaCustomerRepository } = await import("../src/modules/customers/customer-prisma.repository.js");
    const inner = new RlsPrismaCustomerRepository(w.db);
    // Barreira: as duas já procuraram (e não acharam) antes de qualquer uma gravar.
    let waiting = 0;
    let open!: () => void;
    const both = new Promise<void>((resolve) => (open = resolve));
    const service = await customerService({
      findByDocument: async (tenantId: string, document: string) => {
        const found = await inner.findByDocument(tenantId, document);
        if (++waiting === 2) open();
        await both;
        return found;
      },
      create: (input: Parameters<typeof inner.create>[0]) => inner.create(input),
    });
    const results = await Promise.allSettled(
      ["529.982.247-25", "52998224725"].map((document) => service.create(w.actor, { name: "Junto", document, phone: "11999990000" })),
    );
    assert.deepEqual(results.map((result) => result.status).sort(), ["fulfilled", "rejected"]);
    assert.ok(reason("duplicate_document")((results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason));
    assert.equal(await customers(w), 1);
  });

  test("T-43e (-db) a ponte do título acha o cliente gravado em qualquer forma e não cria outro", async () => {
    const w = await world();
    const post = await api(w);
    const old = await w.db.customer.create({ data: { tenant_id: w.tenantId, name: "Antigo pontuado", document: "529.982.247-25" } });
    const current = await w.db.customer.create({ data: { tenant_id: w.tenantId, name: "Só dígitos", document: "11144477735" } });
    for (const [document, expected] of [["52998224725", old.id], ["529.982.247-25", old.id], ["111.444.777-35", current.id]] as const) {
      const response = await post("/financial-titles", {
        account_id: w.accountId,
        direction: "receivable", party_type: "customer", amount: 10, due_date: "2027-03-10", issue_date: "2027-03-01",
        party: { name: "Outro nome", document },
      });
      assert.equal(response.status, 201, JSON.stringify(response.body));
      assert.equal(response.body.data.partyId, expected, document);
    }
    assert.equal(await customers(w), 2);
  });

  test("T-43f (-db) editar não apaga documento nem contato e confere o documento que veio", async () => {
    const w = await world();
    const service = await customerService();
    const created = await service.create(w.actor, { name: "Cliente", document: "529.982.247-25", phone: "11999990000" });
    const kept = (customer: Customer) => [customer.document, customer.phone];
    assert.deepEqual(kept(await service.update(w.actor, created.id, { name: "Novo nome" })), ["52998224725", "11999990000"]);
    assert.deepEqual(kept(await service.update(w.actor, created.id, { document: "", phone: "", email: null })), ["52998224725", "11999990000"]);
    await assert.rejects(() => service.update(w.actor, created.id, { document: "12345678901" }), reason("invalid_document"));
    assert.deepEqual(kept(await service.get(w.actor, created.id)), ["52998224725", "11999990000"]);
    assert.equal((await service.update(w.actor, created.id, { document: "111.444.777-35" })).document, "11144477735");
  });
}
