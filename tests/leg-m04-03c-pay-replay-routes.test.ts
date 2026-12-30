import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import {
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import { resetFinancialTitleRuntimeForTests } from "../src/modules/financial-titles/index.js";
import { resetFinancialEntryRuntimeForTests } from "../src/modules/financial-entries/index.js";
import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";
import { seedMemoryTitleAccount } from "./financial-title-account-fixture.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

type SeedData = { readonly tenantA: Tenant; readonly tenantB: Tenant };
type ApiContext = { readonly baseUrl: string; readonly seed: SeedData };

function resetAll(): void {
  resetFinancialEntryRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
}

function authHeaders(tenant: Tenant, role: string, userId = randomUUID()): Record<string, string> {
  return { "x-tenant-id": tenant.id, "x-user-id": userId, "x-role": role };
}

async function requestJson(
  baseUrl: string,
  pathName: string,
  options: { readonly method?: string; readonly headers?: Record<string, string>; readonly body?: unknown } = {},
) {
  await grantOrganizationScope(options.headers?.["x-tenant-id"], options.headers?.["x-user-id"]);
  const response = await fetch(`${baseUrl}${pathName}`, {
    method: options.method ?? "GET",
    headers: { "content-type": "application/json", ...options.headers },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function getBaseUrl(server: Server): Promise<string> {
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.notEqual(address, null);
  assert.notEqual(typeof address, "string");
  return `http://127.0.0.1:${(address as AddressInfo).port}`;
}

async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
}

async function withApi(callback: (context: ApiContext) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenantA = core.createTenant({ name: "Tenant Replay A", modules: ["dashboard", "finance"] });
  const tenantB = core.createTenant({ name: "Tenant Replay B", modules: ["dashboard", "finance"] });
  const app = createApp(new MemoryCoreSaasAdapter(core));
  const server = app.listen(0);
  const baseUrl = await getBaseUrl(server);
  try {
    await callback({ baseUrl, seed: { tenantA, tenantB } });
  } finally {
    await closeServer(server);
    resetAll();
  }
}

async function createAccount(baseUrl: string, tenant: Tenant, role = "finance") {
  const res = await requestJson(baseUrl, "/api/v1/financial-accounts", {
    method: "POST",
    headers: authHeaders(tenant, role),
    body: { name: `Caixa ${randomUUID()}` },
  });
  assert.equal(res.status, 201, "createAccount");
  return res.body.data as { id: string };
}

async function createTitle(baseUrl: string, tenant: Tenant) {
  const res = await requestJson(baseUrl, "/api/v1/financial-titles", {
    method: "POST",
    headers: authHeaders(tenant, "finance"),
    body: { account_id: await seedMemoryTitleAccount(tenant.id), direction: "receivable", party_type: "customer", party_name: "Cliente", amount: 500, due_date: "2026-08-10", issue_date: "2026-07-10" },
  });
  assert.equal(res.status, 201, "createTitle");
  return res.body.data as { id: string };
}

async function pay(baseUrl: string, tenant: Tenant, titleId: string, body: Record<string, unknown>, userId: string) {
  return requestJson(baseUrl, `/api/v1/financial-titles/${titleId}/pay`, {
    method: "POST",
    headers: authHeaders(tenant, "finance", userId),
    body,
  });
}

test("T10: POST pay devolve replay completo ou conflito opaco (sem details no conflito)", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const account = await createAccount(baseUrl, seed.tenantA);
    const title = await createTitle(baseUrl, seed.tenantA);
    const cid = randomUUID();
    const userId = randomUUID();
    const body = { amount: 200, account_id: account.id, payment_method: "pix", client_action_id: cid };

    const first = await requestJson(baseUrl, `/api/v1/financial-titles/${title.id}/pay`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance", userId),
      body,
    });
    assert.equal(first.status, 201);

    const replay = await requestJson(baseUrl, `/api/v1/financial-titles/${title.id}/pay`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance", userId),
      body,
    });
    assert.equal(replay.status, 409);
    assert.equal(replay.body.error.reason, "duplicate_payment");
    assert.equal(replay.body.error.details.replayed, true);
    assert.equal(replay.body.error.details.reversed, false);
    assert.deepEqual(replay.body.error.details.entry, first.body.data, "details.entry é o mesmo corpo do 201");

    const intruder = await requestJson(baseUrl, `/api/v1/financial-titles/${title.id}/pay`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance"),
      body,
    });
    assert.equal(intruder.status, 409);
    assert.equal(intruder.body.error.reason, "client_action_conflict");
    assert.equal(intruder.body.error.details, undefined, "conflito não revela details");

    const different = await requestJson(baseUrl, `/api/v1/financial-titles/${title.id}/pay`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance", userId),
      body: { ...body, amount: 201 },
    });
    assert.equal(different.status, 409);
    assert.equal(different.body.error.reason, "client_action_conflict");
    assert.equal(different.body.error.details, undefined);
  });
});

test("T10: R6.6 — mesma chave em outro título, outra chave e outra organização gravam; o replay do 2º título classifica o lançamento certo", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const userId = randomUUID();
    const accountA = await createAccount(baseUrl, seed.tenantA);
    const titleA = await createTitle(baseUrl, seed.tenantA);
    const titleB = await createTitle(baseUrl, seed.tenantA);
    const cid = randomUUID();
    const money = { amount: 100, account_id: accountA.id, payment_method: "pix" as const };

    // E1 — titleA + chave (grava, inserido PRIMEIRO no repositório).
    const e1 = await pay(baseUrl, seed.tenantA, titleA.id, { ...money, client_action_id: cid }, userId);
    assert.equal(e1.status, 201);

    // R6.6 — a MESMA chave em OUTRO título grava (o índice é por organização + título + chave).
    const e2 = await pay(baseUrl, seed.tenantA, titleB.id, { ...money, client_action_id: cid }, userId);
    assert.equal(e2.status, 201, "mesma chave em outro título grava (R6.6)");

    // Replay do 2º título: o detentor relido TEM de ser o lançamento do 2º título. Sem o filtro por
    // título na leitura (M22), o leitor devolveria o 1º lançamento (inserido antes) e a classificação
    // viraria conflito — este caso mata M22.
    const replayB = await pay(baseUrl, seed.tenantA, titleB.id, { ...money, client_action_id: cid }, userId);
    assert.equal(replayB.status, 409);
    assert.equal(replayB.body.error.reason, "duplicate_payment");
    assert.equal(replayB.body.error.details.entry.id, e2.body.data.id, "o detentor é o lançamento do 2º título, não do 1º");
    assert.deepEqual(replayB.body.error.details.entry, e2.body.data, "details.entry é o corpo do 201 do 2º título");

    // R6.6 — outra chave no mesmo título grava.
    const otherKey = await pay(baseUrl, seed.tenantA, titleA.id, { ...money, client_action_id: randomUUID() }, userId);
    assert.equal(otherKey.status, 201, "outra chave no mesmo título grava (R6.6)");

    // R6.6 — a mesma chave em OUTRA organização grava (a leitura nunca atravessa organização).
    const accountB = await createAccount(baseUrl, seed.tenantB);
    const titleC = await createTitle(baseUrl, seed.tenantB);
    const otherOrg = await pay(baseUrl, seed.tenantB, titleC.id, { amount: 100, account_id: accountB.id, payment_method: "pix", client_action_id: cid }, userId);
    assert.equal(otherOrg.status, 201, "mesma chave em outra organização grava (R6.6)");
  });
});

test("T10: R6.7 — depois do estorno, o replay volta duplicate_payment com reversed=true e não paga de novo", async () => {
  await withApi(async ({ baseUrl, seed }) => {
    const userId = randomUUID();
    const account = await createAccount(baseUrl, seed.tenantA);
    const title = await createTitle(baseUrl, seed.tenantA);
    const cid = randomUUID();
    const body = { amount: 200, account_id: account.id, payment_method: "pix", client_action_id: cid };

    const first = await pay(baseUrl, seed.tenantA, title.id, body, userId);
    assert.equal(first.status, 201);

    const reversal = await requestJson(baseUrl, `/api/v1/financial-entries/${first.body.data.id}/reverse`, {
      method: "POST",
      headers: authHeaders(seed.tenantA, "finance", userId),
    });
    assert.equal(reversal.status, 201, "estorno do lançamento");

    // R6.7 — o original estornado continua ATIVO e dono da chave: repetir a mesma chave não paga de novo.
    const replay = await pay(baseUrl, seed.tenantA, title.id, body, userId);
    assert.equal(replay.status, 409);
    assert.equal(replay.body.error.reason, "duplicate_payment");
    assert.equal(replay.body.error.details.replayed, true);
    assert.equal(replay.body.error.details.reversed, true, "R6.7 — há estorno ativo desse lançamento");
    assert.equal(replay.body.error.details.entry.id, first.body.data.id);
  });
});
