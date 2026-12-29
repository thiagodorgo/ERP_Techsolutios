import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { getMemoryUserAccessScopeStoreForTests } from "../src/modules/core-saas/services/user-access-scope.service.js";

process.env.LOG_LEVEL = "silent";
process.env.CORE_SAAS_PERSISTENCE = "memory";

// B-LEG-M05-10 — a ativação declara a regra que a pessoa viu; o servidor compara na hora da troca e reconhece o reenvio.
type Reply = { readonly status: number; readonly body: Record<string, any> };

async function setup() {
  const [{ default: express }, { createPayoutRouter }, { getMemoryYardRepositoryForTests }] = await Promise.all([
    import("express"), import("../src/modules/payouts/payout.routes.js"), import("../src/modules/yard/yard.service.js"),
  ]);
  const tenantId = randomUUID(), ana = randomUUID(), bia = randomUUID();
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId, branchId: randomUUID(), name: "Pátio sintético", address: "Local sintético", timezone: "UTC" });
  for (const userId of [ana, bia]) {
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: yard.id }] });
  }
  const app = express(); app.use(express.json()); app.use("/api/v1", createPayoutRouter());
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/payouts/yards/${yard.id}`;
  const call = async (userId: string, path: string, body?: unknown): Promise<Reply> => {
    const response = await fetch(`${root}${path}`, { method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "finance" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() as Record<string, any> };
  };
  const effectiveFrom = "2026-01-01T00:00:00.000Z";
  const recipient = await call(ana, "/recipients", { displayName: "Recebedor", effectiveFrom, paymentAccountRef: "conta-sintetica" });
  assert.equal((await call(ana, `/recipients/${recipient.body.id}/confirm-account`, {})).status, 200);
  const draft = async (userId: string, percentage: string): Promise<string> => {
    const created = await call(userId, "/rules", { scope: "YARD", recipientId: recipient.body.id, percentage, reason: "primeira regra", effectiveFrom });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.id;
  };
  const activate = (userId: string, id: string, body: Record<string, unknown> = {}) => call(userId, `/rules/${id}/activate`, { reason: "primeira regra", ...body });
  const active = async () => (await call(ana, "/rules?scope=YARD")).body;
  const draftFromProfile = async () => {
    const { createDefaultPayoutService } = await import("../src/modules/payouts/index.js");
    const service = await createDefaultPayoutService();
    const profile = await service.publishYardPayoutProfile({ tenantId, userId: ana }, {
      yardId: yard.id, receiptMode: "PLATFORM_ACCOUNT", shares: [{ recipientId: recipient.body.id, percentage: "100" }],
    });
    return call(ana, "/rules", { scope: "YARD", profileId: profile.id, reason: "regra por perfil", effectiveFrom });
  };
  return { ana, bia, draft, draftFromProfile, activate, active, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

test("GR-01 quem viu o pátio sem regra não troca a regra que outra pessoa ativou no meio", async () => {
  const h = await setup();
  try {
    const mine = await h.draft(h.ana, "12.5");
    const other = await h.activate(h.bia, await h.draft(h.bia, "30"), { expectedActiveRuleId: null });
    assert.equal(other.status, 200, JSON.stringify(other.body));
    const activeBefore = await h.active();
    assert.equal(activeBefore.id, other.body.id);
    assert.deepEqual(activeBefore.shares, [{
      recipientId: other.body.recipientId,
      recipientName: "Recebedor",
      percentage: "30.000000",
    }]);
    const refused = await h.activate(h.ana, mine, { expectedActiveRuleId: null });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error.reason, "payout_active_rule_changed");
    assert.deepEqual(await h.active(), activeBefore, "a regra da outra pessoa continua valendo, intacta");

    // Vista e confirmada, a troca vale; a mesma confirmação velha não serve para trocar de novo.
    const swapped = await h.activate(h.ana, mine, { expectedActiveRuleId: other.body.id });
    assert.equal(swapped.status, 200, JSON.stringify(swapped.body));
    assert.deepEqual([swapped.body.percentage, swapped.body.version], ["12.500000", 2]);
    const late = await h.activate(h.bia, await h.draft(h.bia, "40"), { expectedActiveRuleId: other.body.id });
    assert.equal(late.status, 409);
    assert.equal((await h.active()).id, swapped.body.id);
  } finally { await h.close(); }
});

test("GR-01 o campo é opcional: sem ele a troca segue como antes; valor inválido é recusado", async () => {
  const h = await setup();
  try {
    assert.equal((await h.activate(h.ana, await h.draft(h.ana, "10"))).status, 200);
    const second = await h.draft(h.bia, "20");
    for (const expectedActiveRuleId of ["", "x", 3]) assert.equal((await h.activate(h.bia, second, { expectedActiveRuleId })).status, 422, String(expectedActiveRuleId));
    const swapped = await h.activate(h.bia, second);
    assert.deepEqual([swapped.status, swapped.body.version], [200, 2]);
  } finally { await h.close(); }
});

test("GR-02 reenvio da mesma ativação devolve a regra já criada, sem versão nova", async () => {
  const h = await setup();
  try {
    const mine = await h.draft(h.ana, "12.5");
    const first = await h.activate(h.ana, mine, { expectedActiveRuleId: null });
    assert.equal(first.status, 200);
    assert.notEqual(first.body.id, mine, "a regra em vigor não é a linha do rascunho");
    for (const body of [{ expectedActiveRuleId: null }, {}]) {
      const again = await h.activate(h.ana, mine, body);
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.deepEqual(again.body, first.body);
    }
    // Outra pessoa, ou outro motivo, não é o mesmo pedido.
    assert.equal((await h.activate(h.bia, mine, { expectedActiveRuleId: null })).status, 404);
    assert.equal((await h.activate(h.ana, mine, { expectedActiveRuleId: null, reason: "outro" })).status, 404);

    const other = await h.activate(h.bia, await h.draft(h.bia, "30"), { expectedActiveRuleId: first.body.id });
    assert.equal(other.status, 200);
    const superseded = await h.activate(h.ana, mine, { expectedActiveRuleId: null });
    assert.deepEqual([superseded.status, superseded.body.error.reason], [409, "payout_rule_superseded"]);
    assert.equal((await h.active()).id, other.body.id);
  } finally { await h.close(); }
});

test("T-D15SOC-API: rascunho por perfil exige percentual do patio ao publicar", async () => {
  const h = await setup();
  try {
    const draft = await h.draftFromProfile();
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    assert.equal(draft.body.yardPercentage, null);
    const denied = await h.activate(h.ana, draft.body.id);
    assert.equal(denied.status, 422, JSON.stringify(denied.body));
    assert.equal(denied.body.error.reason, "payout_yard_percentage_required");
    assert.equal(await h.active(), null);
    const published = await h.activate(h.ana, draft.body.id, { yardPercentage: "80" });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.equal(published.body.profileId, draft.body.profileId);
    assert.equal(published.body.yardPercentage, "80.000000");
    const active = await h.active();
    assert.equal(active.yardPercentage, "80.000000");
    assert.equal(active.shares[0].percentage, "100.000000");
  } finally { await h.close(); }
});
