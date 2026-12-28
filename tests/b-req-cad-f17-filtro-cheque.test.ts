import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryFinancialAccountService,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryChequeService, resetChequeRuntimeForTests, type ChequeActorContext } from "../src/modules/cheques/index.js";
import { getMemoryChequeRepositoryForTests } from "../src/modules/cheques/cheque.service.js";

// -----------------------------------------------------------------------------------------------
// B-REQUISITOS-CADASTROS · F17 (CA-F17-FILTRO) — ensaio em memória do filtro "Cheques sem bom-para"
// (emenda-B-REQUISITOS-CADASTROS-F17-2812): predicado due_date IS NULL e is_sight IS DISTINCT FROM TRUE,
// aplicado DEPOIS do escopo e ANTES da paginação e da contagem. À vista fica fora; sem data e sem
// indicação positiva de à vista entra (o legado anterior à coluna is_sight anulável, migração
// 20270101100000_cheque_sight_flag :4, cai aqui). Ausente/false preservam a consulta atual.
// -----------------------------------------------------------------------------------------------

function actor(tenantId = randomUUID()): ChequeActorContext {
  return {
    tenantId,
    userId: randomUUID(),
    roles: ["finance"],
    permissions: ["cheques:read", "cheques:create", "cheques:update"],
  };
}

function setup() {
  resetChequeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  return { cheques: createMemoryChequeService(), accounts: createMemoryFinancialAccountService() };
}

// Cenário fixo dos ensaios: 3 legados (sem data, is_sight nulo ou falso) + 1 à vista (sem data, is_sight true)
// + 1 pré-datado (com bom-para). O legado é semeado direto no repositório: pelo serviço ele é impossível
// (validateChequeSettlement exige data ou à vista) — é a forma anterior à coluna.
async function seed(ctx: ChequeActorContext) {
  const { cheques, accounts } = setup();
  const account = await accounts.create(ctx, { name: `Caixa ${randomUUID()}` });
  const repo = getMemoryChequeRepositoryForTests();
  const legacyIds: string[] = [];
  const yardId = randomUUID();
  const fixtures = [
    { chequeNumber: "L1", yardId, isSight: null },
    { chequeNumber: "L2", yardId: randomUUID(), isSight: null },
    { chequeNumber: "L3", isSight: false },
  ];
  for (const fixture of fixtures) {
    const legacy = await repo.create({
      tenantId: ctx.tenantId, accountId: account.id, ...fixture,
      direction: "received", bank: "001", amount: 100, currency: "BRL",
      createdBy: ctx.userId, updatedBy: ctx.userId,
    });
    assert.equal(legacy.isSight, fixture.isSight);
    assert.equal(legacy.dueDate, undefined, "o legado nasce sem bom-para");
    legacyIds.push(legacy.id);
  }
  const sight = await cheques.create(ctx, { direction: "received", cheque_number: "V1", bank: "Banco Alfa", amount: 1500, account_id: account.id, is_sight: true });
  const dated = await cheques.create(ctx, { direction: "received", cheque_number: "P1", bank: "Banco Alfa", amount: 1500, account_id: account.id, due_date: "2026-09-10" });
  return { cheques, account, legacyIds, sight, dated, yardId };
}

test("T-F17-FILTRO · missing_settlement=true: sem data e sem indicação positiva de à vista entra; à vista e pré-datado ficam fora", async () => {
  const ctx = actor();
  const { cheques, legacyIds, sight, dated } = await seed(ctx);
  const filtered = await cheques.list(ctx, { missing_settlement: "true" });
  assert.equal(filtered.total, 3, "só os 3 legados caem no filtro");
  const ids = filtered.items.map((cheque) => cheque.id).sort();
  assert.deepEqual(ids, [...legacyIds].sort());
  assert.ok(!ids.includes(sight.id), "cheque à vista (sem data, is_sight=true) fica FORA");
  assert.ok(!ids.includes(dated.id), "pré-datado (com data de bom para) fica FORA");
  // O alias camelCase segue o padrão dos demais filtros do GET (account_id ?? accountId).
  const alias = await cheques.list(ctx, { missingSettlement: "true" });
  assert.equal(alias.total, 3);
});

test("T-F17-FILTRO · o filtro vale antes da paginação e da contagem: página posterior tem total real", async () => {
  const ctx = actor();
  const { cheques, legacyIds } = await seed(ctx);
  const first = await cheques.list(ctx, { missing_settlement: "true", limit: 2, offset: 0 });
  assert.equal(first.total, 3, "total conta TODO o escopo filtrado, não a página");
  assert.equal(first.items.length, 2);
  const second = await cheques.list(ctx, { missing_settlement: "true", limit: 2, offset: 2 });
  assert.equal(second.total, 3, "a página posterior repete o total real do conjunto filtrado");
  assert.equal(second.items.length, 1, "o remanescente vem na segunda página");
  const union = [...first.items.map((cheque) => cheque.id), ...second.items.map((cheque) => cheque.id)].sort();
  assert.deepEqual(union, [...legacyIds].sort(), "as páginas compõem o conjunto filtrado inteiro, sem repetição nem falta");
});

test("T-F17-FILTRO · ausente ou false preserva a consulta atual", async () => {
  const ctx = actor();
  const { cheques, sight, dated } = await seed(ctx);
  const all = await cheques.list(ctx, {});
  assert.equal(all.total, 5, "sem o parâmetro, a consulta é a de hoje");
  const explicitFalse = await cheques.list(ctx, { missing_settlement: "false" });
  assert.equal(explicitFalse.total, 5);
  const ids = explicitFalse.items.map((cheque) => cheque.id);
  assert.ok(ids.includes(sight.id) && ids.includes(dated.id), "à vista e pré-datado seguem visíveis sem filtro");
});

test("T-F17-FILTRO · combinável com direction/status/account_id sem mudar o alcance", async () => {
  const ctx = actor();
  const { cheques, account } = await seed(ctx);
  assert.equal((await cheques.list(ctx, { missing_settlement: "true", direction: "received" })).total, 3);
  assert.equal((await cheques.list(ctx, { missing_settlement: "true", direction: "issued" })).total, 0);
  assert.equal((await cheques.list(ctx, { missing_settlement: "true", status: "registered", account_id: account.id })).total, 3);
  assert.equal((await cheques.list(ctx, { missing_settlement: "true", account_id: randomUUID() })).total, 0);
});

test("K-F17-ESCOPO · o alcance por organização é o mesmo com e sem o filtro", async () => {
  const ctx = actor();
  const { cheques } = await seed(ctx);
  const other = actor();
  assert.equal((await cheques.list(other, {})).total, 0, "outra organização não vê nada sem filtro");
  assert.equal((await cheques.list(other, { missing_settlement: "true" })).total, 0, "outra organização não vê nada com filtro");
});

test("K-F17-ESCOPO · o filtro conserva o recorte de pátio do repositório", async () => {
  const ctx = actor();
  const { legacyIds, yardId } = await seed(ctx);
  const repo = getMemoryChequeRepositoryForTests();
  const scope = { tenantId: ctx.tenantId, yardIds: [yardId], includeDeleted: false, limit: 10, offset: 0 };
  const plain = await repo.list(scope);
  const filtered = await repo.list({ ...scope, missingSettlement: true });
  assert.deepEqual(plain.items.map((cheque) => cheque.id), [legacyIds[0]]);
  assert.deepEqual(filtered, plain);
});

test("T-F17-FILTRO · missing_settlement inválido → 400 invalid_boolean (o mesmo contrato de include_deleted)", async () => {
  const ctx = actor();
  const { cheques } = await seed(ctx);
  await assert.rejects(
    () => cheques.list(ctx, { missing_settlement: "talvez" }),
    (error: unknown) =>
      typeof error === "object" && error !== null &&
      (error as { statusCode?: number }).statusCode === 400 &&
      (error as { reason?: string }).reason === "invalid_boolean",
  );
});

test("T-F17-FILTRO · HTTP GET /cheques?missing_settlement=true atravessa a rota com o gate atual", async () => {
  const ctx = actor();
  const { cheques, account, legacyIds } = await seed(ctx);
  const express = (await import("express")).default;
  const { createChequeRouter } = await import("../src/modules/cheques/cheque.routes.js");
  const app = express();
  app.use(express.json());
  app.use(createChequeRouter(async () => cheques));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}/cheques`;
    const headers = { "content-type": "application/json", "x-tenant-id": ctx.tenantId, "x-user-id": ctx.userId, "x-role": "tenant_admin" };
    const query = `missing_settlement=true&direction=received&status=registered&account_id=${account.id}&limit=2&offset=2`;
    const response = await fetch(`${url}?${query}`, { headers });
    assert.equal(response.status, 200);
    const body = (await response.json()) as { items: Array<{ id: string; dueDate: string | null; isSight: boolean | null }>; pagination: { total: number; limit: number; offset: number } };
    assert.equal(body.pagination.total, 3, "a paginação da rota carrega o total real do conjunto filtrado");
    assert.equal(body.items.length, 1);
    const item = body.items[0]!;
    assert.ok(legacyIds.includes(item.id));
    assert.equal(item.dueDate, null);
    assert.notEqual(item.isSight, true);
    const plain = await fetch(url, { headers });
    assert.equal(plain.status, 200);
    const restrictedHeaders = { ...headers, "x-permissions": "cheques:create" };
    assert.equal((await fetch(url, { headers: restrictedHeaders })).status, 403);
    assert.equal((await fetch(`${url}?${query}`, { headers: restrictedHeaders })).status, 403);
    assert.equal(((await plain.json()) as { pagination: { total: number } }).pagination.total, 5, "o GET sem filtro mantém o alcance atual");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});
