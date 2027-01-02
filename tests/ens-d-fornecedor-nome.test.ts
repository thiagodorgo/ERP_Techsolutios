// Ensaio de 02/01, resposta do dono à Q1: o Financeiro geral vê inteiro o nome de quem recebe, só nas contas a pagar, e
// escolhe o fornecedor sem receber a ficha. Nenhum CPF, CNPJ, contato ou endereço sai, nem a busca o revela.
import "dotenv/config";

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.JWT_SECRET ??= "dev-only-change-me";
process.env.JWT_EXPIRES_IN ??= "15m";
process.env.LOG_LEVEL = "silent";
delete process.env.DATABASE_URL;
delete process.env.REDIS_URL;

const NAME = "Oficina Fictícia Modelo";
const DOCUMENT = "12345678000195";
const PRIVATE = ["12345678", "12.345.678", "contato@example.invalid", "81999990000", "Rua Fictícia", "peças-internas"];

type Row = { id: string; direction: string; partyName: string };

test("Financeiro geral: nome inteiro só na conta a pagar, fornecedor por nome e nenhum documento", async (t) => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { signAccessToken }, { CANONICAL_MODULE_KEYS }, suppliers, titles] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/platform/platform-modules.service.js"),
    import("../src/modules/suppliers/supplier.service.js"),
    import("../src/modules/financial-titles/financial-title.service.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = await core.createTenant({ name: "Organização fictícia", modules: [...CANONICAL_MODULE_KEYS] as never });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const directory = suppliers.getMemorySupplierRepositoryForTests().accessDirectory;
  const branchId = randomUUID();
  const author = randomUUID();
  directory.registerTarget(tenant.id, "BRANCH", branchId);
  directory.grant(tenant.id, author, { type: "ORGANIZATION", resourceId: null } as never);
  const caller = async (role: string) => {
    const email = `${randomUUID()}@example.invalid`;
    const user = await core.createUser({ tenantId: tenant.id, name: "Pessoa fictícia", email, roles: [role] as never });
    directory.grant(tenant.id, user.id, { type: "ORGANIZATION", resourceId: null } as never);
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email, roles: [role] as never });
    return async (path: string) => {
      const response = await fetch(base + path, { headers: { authorization: `Bearer ${token}` } });
      const raw = await response.text();
      return { status: response.status, raw, body: JSON.parse(raw) as { items: Row[]; pagination: { total: number }; data: Row } };
    };
  };

  const supplier = await (await suppliers.createDefaultSupplierService()).create(
    { tenantId: tenant.id, userId: author, roles: ["manager"], permissions: ["suppliers:read", "suppliers:create"] } as never,
    { name: NAME, document: DOCUMENT, email: "contato@example.invalid", phone: "81999990000", address: "Rua Fictícia, 10", category: "peças-internas", accessScopes: [{ type: "BRANCH", resourceId: branchId }] },
  );
  const seed = (direction: string, partyType: string) => titles.getMemoryFinancialTitleRepositoryForTests().create({
    tenantId: tenant.id, direction, partyType, partyId: partyType === "supplier" ? supplier.id : undefined, partyName: NAME, description: `Texto com ${DOCUMENT}`, amount: 320, currency: "BRL",
    issueDate: new Date("2026-12-20T00:00:00Z"), dueDate: new Date("2027-01-02T00:00:00Z"), competencia: "2026-12", status: "open",
  } as never);
  const payable = await seed("payable", "supplier");
  const receivable = await seed("receivable", "customer");
  const quiet = (raw: string, where: string) => PRIVATE.forEach((value) => assert.equal(raw.includes(value), false, `${where} não pode trazer ${value}`));

  const finance = await caller("finance");
  await t.test("contas a pagar com o nome inteiro; a receber com iniciais", async () => {
    for (const query of ["", "?view=payable_open"]) {
      const list = await finance(`/financial-titles${query}`);
      assert.equal(list.status, 200, list.raw);
      assert.equal(list.body.items.find((item) => item.id === payable.id)?.partyName, NAME, `lista ${query}`);
      quiet(list.raw, `lista ${query}`);
      assert.equal(list.raw.includes("showsPayeeName"), false);
    }
    const receivables = await finance("/financial-titles?view=receivable_open");
    assert.equal(receivables.raw.includes(NAME), false);
    assert.notEqual(receivables.body.items.find((item) => item.id === receivable.id)?.partyName, undefined);
    const paying = await finance(`/financial-titles/${payable.id}`);
    assert.equal(paying.body.data.partyName, NAME);
    quiet(paying.raw, "detalhe a pagar");
    assert.equal((await finance(`/financial-titles/${receivable.id}`)).raw.includes(NAME), false);
  });
  await t.test("quem só consulta o Financeiro segue com iniciais", async () => {
    const auditor = await (await caller("auditor"))("/financial-titles?view=payable_open");
    assert.equal(auditor.status, 200, auditor.raw);
    assert.equal(auditor.body.items.length, 1);
    assert.equal(auditor.raw.includes(NAME), false);
  });
  await t.test("fornecedor: só identificador, nome e situação; a busca não acha por documento nem categoria", async () => {
    const list = await finance("/suppliers");
    assert.equal(list.status, 200, list.raw);
    assert.deepEqual(list.body.items.map((item) => Object.keys(item).sort()), [["id", "isActive", "name"]]);
    quiet(list.raw, "fornecedores");
    const total = async (call: typeof finance, search: string) => (await call(`/suppliers?search=${encodeURIComponent(search)}`)).body.pagination.total;
    assert.equal(await total(finance, "Modelo"), 1);
    for (const search of [DOCUMENT, "12345", "peças"]) assert.equal(await total(finance, search), 0, search);
    const inventory = await caller("inventory");
    assert.equal(await total(inventory, "Modelo"), 1, "compras segue escolhendo pelo nome");
    const manager = await caller("manager");
    assert.equal(await total(manager, "12345"), 1, "quem lê a ficha segue achando pelo documento");
    assert.equal((await finance(`/suppliers/${supplier.id}`)).status, 403, "a ficha segue fechada");
  });
});
