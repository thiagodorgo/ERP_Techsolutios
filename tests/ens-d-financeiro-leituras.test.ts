// Ensaio de 02/01: o que o Financeiro lê. O vencido do resumo segue a regra da lista (dia de São Paulo) e quem lança
// conta a pagar escolhe o pátio sem abrir a tela de Pátios. App inteiro em memória, sem banco.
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

const ID = "10000000-0000-4000-8000-000000000001";

test("resumo do Financeiro: o título só vence depois que o dia do vencimento acaba em São Paulo, como na lista", async () => {
  const [{ InMemoryFinancialSummaryRepository }, { getMemoryFinancialTitleRepositoryForTests }, { isTitleOverdue }] = await Promise.all([
    import("../src/modules/financial-summary/financial-summary.repository.js"),
    import("../src/modules/financial-titles/financial-title.service.js"),
    import("../src/modules/financial-titles/index.js"),
  ]);
  const tenantId = randomUUID();
  const yardId = randomUUID();
  const title = await getMemoryFinancialTitleRepositoryForTests().create({
    tenantId, yardId, direction: "payable", partyType: "supplier", partyName: "Fornecedor fictício", amount: 320, currency: "BRL",
    issueDate: new Date("2026-12-20T00:00:00Z"), dueDate: new Date("2027-01-02T00:00:00Z"), competencia: "2026-12", status: "open",
  } as never);
  for (const [moment, overdue] of [
    ["2027-01-02T08:00:00-03:00", false],
    ["2027-01-02T23:30:00-03:00", false],
    ["2027-01-03T00:01:00-03:00", true],
  ] as const) {
    const now = new Date(moment);
    const summary = await new InMemoryFinancialSummaryRepository().getSummary({ tenantId, yardIds: [yardId], now });
    assert.equal(isTitleOverdue(title.status, title.dueDate, now), overdue, `lista em ${moment}`);
    assert.equal(summary.payable.overdueCount, overdue ? 1 : 0, `quantidade em ${moment}`);
    assert.equal(summary.payable.overdueAmount, overdue ? 320 : 0, `valor em ${moment}`);
    assert.equal(summary.payable.openAmount, 320, "o total em aberto não muda");
    assert.equal(summary.recentTitles[0]?.overdue, overdue, `título recente em ${moment}`);
  }
});

test("o Financeiro escolhe o pátio da conta a pagar recebendo só identificador, nome e situação", async (t) => {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }, { signAccessToken }, { CANONICAL_MODULE_KEYS }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/auth/services/jwt.service.js"),
    import("../src/modules/platform/platform-modules.service.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = await core.createTenant({ name: "Organização fictícia", modules: [...CANONICAL_MODULE_KEYS] as never });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const caller = async (role: string) => {
    const email = `${randomUUID()}@example.invalid`;
    const user = await core.createUser({ tenantId: tenant.id, name: "Pessoa fictícia", email, roles: [role] as never });
    const token = await signAccessToken({ user_id: user.id, tenant_id: tenant.id, email, roles: [role] as never });
    return (method: string, path: string) => fetch(base + path, {
      method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(method === "GET" ? {} : { body: "{}" }),
    });
  };
  const finance = await caller("finance");
  assert.equal((await finance("GET", "/yards")).status, 200, "a lista de escolha abre");
  for (const [method, path] of [["GET", `/yards/${ID}`], ["GET", `/yards/${ID}/occupancy`], ["POST", "/yards"], ["PATCH", `/yards/${ID}`]] as const) {
    assert.equal((await finance(method, path)).status, 403, `${method} ${path} segue fechada`);
  }
  assert.equal((await (await caller("support"))("GET", "/yards")).status, 403, "quem não lança conta a pagar segue sem a lista");

  const { YardController } = await import("../src/modules/yard/yard.controller.js");
  const row = { id: ID, name: "Pátio fictício", address: "Rua fictícia", timezone: "America/Sao_Paulo", active: true, createdAt: new Date() };
  const controller = new YardController(async () => ({ list: async () => ({ items: [row], limit: 50, offset: 0, total: 1 }) }) as never);
  const { body } = await controller.list({ query: {}, tenantContext: { tenantId: ID, userId: ID, roles: ["finance"], permissions: ["financial_titles:create"] } } as never);
  assert.deepEqual(Object.keys((body as { items: object[] }).items[0]!).sort(), ["active", "id", "name"]);
});
