import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

async function setup() {
  const [{ default: express }, { createPayoutRouter }, { getMemoryYardRepositoryForTests }, { getMemoryUserAccessScopeStoreForTests }] = await Promise.all([
    import("express"), import("../src/modules/payouts/payout.routes.js"), import("../src/modules/yard/yard.service.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"),
  ]);
  const tenantId = randomUUID(), otherTenant = randomUUID(), userId = randomUUID();
  const yardRepo = getMemoryYardRepositoryForTests();
  const makeYard = (tenant: string) => yardRepo.createYard({ tenantId: tenant, branchId: randomUUID(), name: "Pátio sintético", address: "Local sintético", timezone: "UTC" });
  const yard = await makeYard(tenantId), otherYard = await makeYard(tenantId), foreignYard = await makeYard(otherTenant);
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId,
    scopes: [{ scopeType: "YARD", resourceId: yard.id }] });
  const app = express(); app.use(express.json()); app.use("/api/v1", createPayoutRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const request = async (role: string, path: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${url}${path}`, { method, headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  return { tenantId, yard, otherYard, foreignYard, request,
    close: () => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())) };
}

test("T-N9-CONTA: cadastro exige referência de conta e não grava na recusa", async () => {
  const h = await setup();
  try {
    const path = `/payouts/yards/${h.yard.id}/recipients`;
    const input = { displayName: "Recebedor", effectiveFrom: "2026-01-01" };
    for (const paymentAccountRef of [undefined, null, "", "   "]) {
      const response = await h.request("finance", path, "POST", { ...input, paymentAccountRef });
      assert.equal(response.status, 422, "criação sem referência de conta");
      assert.equal(response.body.error.code, "UNPROCESSABLE_ENTITY");
      assert.equal(response.body.error.reason, "payment_account_required");
      assert.deepEqual(response.body.error.fields, ["paymentAccountRef"]);
      assert.deepEqual((await h.request("finance", path)).body, { items: [] });
    }
    const invalidRef = "conta-sintetica".repeat(20);
    const invalid = await h.request("finance", path, "POST", { ...input, paymentAccountRef: invalidRef });
    assert.equal(invalid.status, 422);
    assert.equal(invalid.body.error.reason, "invalid_payment_account");
    assert.equal(JSON.stringify(invalid.body).includes(invalidRef), false);
    assert.deepEqual((await h.request("finance", path)).body, { items: [] });
  } finally { await h.close(); }
});

test("T-12/T-19: fluxo HTTP de recebedor e regra sem divulgar conta", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const effectiveFrom = "2026-01-01T00:00:00.000Z";
    const missingRecipientDate = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Sem vigência" });
    assert.equal(missingRecipientDate.status, 422);
    assert.equal(missingRecipientDate.body.error.reason, "payout_recipient_vigency_required");
    const created = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Recebedor", effectiveFrom, paymentAccountRef: "conta-sintetica-secreta" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(JSON.stringify(created.body).includes("conta-sintetica-secreta"), false);
    const id = created.body.id as string;
    assert.ok(id);
    assert.equal(created.body.status, "PENDING_ACCOUNT");
    assert.equal(created.body.accountConfirmed, false);
    assert.equal(created.body.effectiveFrom, effectiveFrom);
    const read = await h.request("manager", `${root}/recipients`);
    assert.equal(read.status, 200);
    assert.deepEqual(read.body.items.map((item: { id: string }) => item.id), [id]);
    assert.equal(JSON.stringify(read.body).includes("conta-sintetica-secreta"), false);
    const confirmPath = `${root}/recipients/${id}/confirm-account`;
    for (const paymentAccountRef of [null, "", "  "]) {
      const rejected = await h.request("finance", confirmPath, "POST", { paymentAccountRef });
      assert.equal(rejected.status, 422);
    }
    const confirmed = await h.request("finance", confirmPath, "POST", {});
    assert.equal(confirmed.status, 200);
    assert.equal(confirmed.body.status, "ACTIVE");
    assert.equal(confirmed.body.accountConfirmed, true);
    const rule = { scope: "YARD", recipientId: id, percentage: "10", reason: "configuração" };
    const missingRuleDate = await h.request("finance", `${root}/rules`, "POST", rule);
    assert.equal(missingRuleDate.status, 422);
    assert.equal(missingRuleDate.body.error.reason, "payout_rule_vigency_required");
    const draft = await h.request("finance", `${root}/rules`, "POST", { ...rule, effectiveFrom });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    assert.equal(draft.body.effectiveFrom, effectiveFrom);
    const missingVigency = await h.request("manager", `${root}/rules?missingVigency=true`);
    assert.equal(missingVigency.status, 200);
    assert.deepEqual(missingVigency.body, { items: [] });
    const active = await h.request("finance", `${root}/rules/${draft.body.id}/activate`, "POST", { reason: "ativação" });
    assert.equal(active.status, 200, JSON.stringify(active.body));
    assert.equal(active.body.status, "ACTIVE");
    const readRule = await h.request("manager", `${root}/rules?scope=YARD`);
    assert.equal(readRule.status, 200);
    assert.equal(readRule.body.id, active.body.id);
    assert.equal(JSON.stringify(readRule.body).includes("conta-sintetica-secreta"), false);
  } finally { await h.close(); }
});

test("B-LEG-M05-10: histórico devolve as versões que valeram, da mais nova para a mais antiga, sem conta nem identificador de pessoa", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    assert.deepEqual((await h.request("auditor", `${root}/rules/history`)).body, { items: [] });
    const effectiveFrom = "2026-01-01T00:00:00.000Z";
    const recipient = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Recebedor", effectiveFrom, paymentAccountRef: "conta-sintetica-secreta" });
    await h.request("finance", `${root}/recipients/${recipient.body.id}/confirm-account`, "POST", {});
    for (const [percentage, reason] of [["10", "primeiro acordo"], ["12.5", "novo acordo"]]) {
      const draft = await h.request("finance", `${root}/rules`, "POST", { scope: "YARD", recipientId: recipient.body.id, percentage, reason: "rascunho", effectiveFrom });
      assert.equal((await h.request("finance", `${root}/rules/${draft.body.id}/activate`, "POST", { reason })).status, 200);
    }
    for (const role of ["finance", "manager", "auditor"]) {
      const history = await h.request(role, `${root}/rules/history`);
      assert.equal(history.status, 200, role);
      assert.deepEqual(history.body.items.map((item: Record<string, unknown>) => [item.version, item.status, item.reason]), [[2, "ACTIVE", "novo acordo"], [1, "ARCHIVED", "primeiro acordo"]]);
      assert.deepEqual(history.body.items[1].shares, [{ recipientId: recipient.body.id, recipientName: "Recebedor", percentage: "10.000000" }]);
      assert.equal(history.body.items[1].effectiveTo, history.body.items[0].effectiveFrom, "uma versão acaba quando a outra começa");
      assert.doesNotMatch(JSON.stringify(history.body), /secreta|tenant|confirmedBy"|createdBy/);
    }
    for (const id of [h.otherYard.id, h.foreignYard.id]) assert.equal((await h.request("finance", `/payouts/yards/${id}/rules/history`)).status, 404);
    assert.equal((await h.request("operator", `${root}/rules/history`)).status, 403);
    assert.equal((await h.request("finance", `${root}/rules/history?limit=1`)).status, 422);
  } finally { await h.close(); }
});

test("T-16/T-19: permissões, plataforma e escopo recusam antes de gravar", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    assert.equal((await h.request("manager", `${root}/recipients`, "POST", { displayName: "Negado" })).status, 403);
    assert.equal((await h.request("operator", `${root}/recipients`)).status, 403);
    for (const role of ["platform_admin", "super_admin"]) {
      const denied = await h.request(role, `${root}/recipients`);
      assert.equal(denied.status, 403);
      assert.equal(denied.body.error.reason, "platform_identity_forbidden");
    }
    for (const id of [h.otherYard.id, h.foreignYard.id]) {
      const denied = await h.request("finance", `/payouts/yards/${id}/recipients`, "POST", { displayName: "Negado" });
      assert.equal(denied.status, 404);
      assert.equal(denied.body.error.reason, "not_found");
    }
    const after = await h.request("manager", `${root}/recipients`);
    assert.deepEqual(after.body.items, []);
  } finally { await h.close(); }
});

test("T-12/T-19: payload não escolhe organização nem pátio", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const response = await h.request("finance", `${root}/recipients`, "POST", { displayName: "Negado", tenantId: randomUUID(), yardId: h.otherYard.id });
    assert.equal(response.status, 422);
    const after = await h.request("finance", `${root}/recipients`);
    assert.deepEqual(after.body.items, []);
  } finally { await h.close(); }
});

test("F18: filtros de recebedores no pátio não incluem cadastros completos e únicos", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}/recipients`;
    const created = await h.request("finance", root, "POST", {
      displayName: "Recebedor único",
      effectiveFrom: "2026-01-01T00:00:00Z",
      paymentAccountRef: "conta-sintetica",
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.deepEqual((await h.request("manager", root)).body.items.map((item: { id: string }) => item.id), [created.body.id]);
    for (const filter of ["duplicates", "missingVigency"]) {
      const response = await h.request("manager", `${root}?${filter}=true`);
      assert.equal(response.status, 200);
      assert.deepEqual(response.body.items, []);
    }
  } finally { await h.close(); }
});

test("T-19P: montagem real serve a leitura tenant e exige módulo de pátio", async () => {
  const [{ app }, { getMemoryYardRepositoryForTests }, { getMemoryUserAccessScopeStoreForTests }, { classifyRoute }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/yard/yard.service.js"),
    import("../src/modules/core-saas/services/user-access-scope.service.js"), import("../src/modules/navigation/route-modules.js"),
  ]);
  const tenantId = randomUUID(), userId = randomUUID();
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId, branchId: randomUUID(), name: "Pátio", address: "Endereço", timezone: "UTC" });
  await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yard.id }] });
  for (const method of ["GET", "POST"]) {
    assert.deepEqual(classifyRoute(method, `/payouts/yards/${yard.id}/recipients`), { kind: "MODULO", modules: ["patios"] });
    assert.deepEqual(classifyRoute(method, `/payouts/yards/${yard.id}/rules`), { kind: "MODULO", modules: ["patios"] });
  }
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts/yards/${yard.id}/recipients`,
      { headers: { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" } });
    assert.equal(response.status, 200, await response.text());
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("T-16: token de plataforma é recusado pelo app antes do gate de módulo", async () => {
  const [{ app }, { signAccessToken }] = await Promise.all([import("../src/app.js"), import("../src/modules/auth/services/jwt.service.js")]);
  const token = await signAccessToken({ user_id: randomUUID(), tenant_id: "platform", email: "ator@example.test", roles: ["platform_admin"] });
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts/yards/${randomUUID()}/recipients`;
    for (const method of ["GET", "POST"]) {
      const response = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, ...(method === "POST" ? { body: "{}" } : {}) });
      const body = await response.json() as { error?: { reason?: string } };
      assert.equal(response.status, 403);
      assert.equal(body.error?.reason, "platform_identity_forbidden");
    }
  } finally { await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())); }
});

test("CEN-ROTA: papéis de campo não alcançam nenhuma das sete rotas", async () => {
  const h = await setup();
  try {
    const root = `/payouts/yards/${h.yard.id}`;
    const routes: ReadonlyArray<readonly [string, string]> = [
      ["GET", `${root}/recipients`], ["POST", `${root}/recipients`],
      ["POST", `${root}/recipients/${randomUUID()}/confirm-account`],
      ["GET", `${root}/rules?scope=YARD`], ["POST", `${root}/rules`], ["GET", `${root}/rules/history`],
      ["POST", `${root}/rules/${randomUUID()}/activate`],
    ];
    for (const role of ["field_technician", "technician"]) for (const [method, path] of routes) {
      const response = await h.request(role, path, method, method === "POST" ? {} : undefined);
      assert.equal(response.status, 403, `${role} ${method} ${path}`);
    }
  } finally { await h.close(); }
});
