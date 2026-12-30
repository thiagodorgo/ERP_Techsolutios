// B-GRV-ESTORNO-QUITACAO — provas em MEMÓRIA, pela rota HTTP real: o Financeiro não desfaz, sozinho, o lançamento que
// nasceu da quitação de um veículo no pátio. Antes do conserto o estorno respondia 201: o dinheiro saía do caixa, o
// título reabria e a custódia seguia quitada, com a saída liberada. A suíte irmã em banco é a autoridade do SQL e do
// isolamento (tests/b-grv-estorno-quitacao-db.test.ts); aqui se prova a regra, a ordem das recusas e a permissão.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import {
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  getMemoryFinancialEntryRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
} from "../src/modules/financial-entries/financial-entry.service.js";
import {
  getMemoryFinancialTitleRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";
import { grantOrganizationScope } from "./helpers/organization-scope.js";

const REASON = "yard_settlement_entry_immutable";

test("quitacao: estorno e exclusao pelo financeiro sao recusados e nada muda", async () => {
  await withApi(async ({ baseUrl, tenantId, otherTenantId }) => {
    const s = await settledVehicle(tenantId);
    const before = await moneyState(tenantId, s);
    assert.equal(before.exitReleased, true, "pré-condição: a custódia está quitada");
    assert.equal(before.titleStatus, "paid", "pré-condição: o título do ato está pago");
    assert.equal(before.balance, 150, "pré-condição: o dinheiro está no caixa");

    const reversed = await call(baseUrl, "POST", `/financial-entries/${s.entryId}/reverse`, headers(tenantId, "finance"));
    // O ESTADO primeiro: é o defeito medido (dinheiro fora, título aberto e veículo ainda quitado).
    assert.deepEqual(await moneyState(tenantId, s), before, "o estorno não pode mexer em caixa, título, custódia nem recibo");
    expectRefused(reversed);

    const removed = await call(baseUrl, "DELETE", `/financial-entries/${s.entryId}`, headers(tenantId, "finance"));
    assert.deepEqual(await moneyState(tenantId, s), before, "a exclusão não pode mexer em nada");
    expectRefused(removed);
    assert.doesNotMatch(String(removed.body.error.message), /reverse it instead/i, "a mensagem não pode mandar estornar: o estorno também é recusado");

    // O corpo não revela recibo, processo, título nem organização.
    for (const response of [reversed, removed]) {
      const raw = JSON.stringify(response.body);
      for (const hidden of [tenantId, s.processId, s.settlementId, s.titleId]) assert.equal(raw.includes(hidden), false);
    }

    // Outra organização: 404, corpo igual ao de um lançamento que não existe.
    for (const [method, suffix] of [["POST", "/reverse"], ["DELETE", ""]] as const) {
      const foreign = await call(baseUrl, method, `/financial-entries/${s.entryId}${suffix}`, headers(otherTenantId, "finance"));
      const missing = await call(baseUrl, method, `/financial-entries/${randomUUID()}${suffix}`, headers(otherTenantId, "finance"));
      assert.equal(foreign.status, 404);
      assert.deepEqual(foreign, missing);
    }
  });
});

test("quitacao: nenhum papel contorna", async () => {
  await withApi(async ({ baseUrl, tenantId }) => {
    const s = await settledVehicle(tenantId);
    const before = await moneyState(tenantId, s);
    const extras = { force: true, override: true, reason: "ajuste", title_id: null, titleId: null, reversal_of: null, yard_settlement: false };
    for (const roles of ["tenant_admin", "finance", "finance,manager", "tenant_admin,finance"]) {
      const reversed = await call(baseUrl, "POST", `/financial-entries/${s.entryId}/reverse?force=true`, headers(tenantId, roles), extras);
      const removed = await call(baseUrl, "DELETE", `/financial-entries/${s.entryId}?force=true`, headers(tenantId, roles), extras);
      assert.deepEqual(await moneyState(tenantId, s), before, `${roles}: nada pode mudar`);
      expectRefused(reversed);
      expectRefused(removed);
    }
  });
});

test("quitacao: os outros lancamentos seguem iguais", async () => {
  await withApi(async ({ baseUrl, tenantId }) => {
    const h = headers(tenantId, "finance");
    const s = await settledVehicle(tenantId);
    const accountId = s.accountId;

    // Avulso: estorna (201) e, em outro lançamento, exclui (200).
    const loose = await created(baseUrl, h, "/financial-entries", { account_id: accountId, direction: "in", amount: 30, payment_method: "pix" });
    const looseReversal = await call(baseUrl, "POST", `/financial-entries/${loose.id}/reverse`, h);
    assert.equal(looseReversal.status, 201);
    assert.equal(looseReversal.body.data.reversalOf, loose.id);
    assert.equal(reasonOf(await call(baseUrl, "POST", `/financial-entries/${loose.id}/reverse`, h)), "409 already_reversed");
    assert.equal(reasonOf(await call(baseUrl, "DELETE", `/financial-entries/${loose.id}`, h)), "422 reversal_pair_immutable");
    const disposable = await created(baseUrl, h, "/financial-entries", { account_id: accountId, direction: "in", amount: 5, payment_method: "pix" });
    assert.equal((await call(baseUrl, "DELETE", `/financial-entries/${disposable.id}`, h)).status, 200);

    // Baixa comum de título: excluir manda estornar, e o estorno reabre o título.
    const title = await created(baseUrl, h, "/financial-titles", {
      account_id: accountId,
      direction: "receivable", party_type: "customer", party_name: "Cliente comum", amount: 100, due_date: "2026-08-10",
    });
    const payment = await created(baseUrl, h, `/financial-titles/${title.id}/pay`, { amount: 100, account_id: accountId, payment_method: "pix" });
    assert.equal(reasonOf(await call(baseUrl, "DELETE", `/financial-entries/${payment.id}`, h)), "422 settlement_entry_immutable");
    assert.equal((await call(baseUrl, "POST", `/financial-entries/${payment.id}/reverse`, h)).status, 201);
    const reopened = await call(baseUrl, "GET", `/financial-titles/${title.id}`, h);
    assert.deepEqual([reopened.body.data.status, reopened.body.data.paidAmount], ["open", 0]);

    // Cheque compensado: recusa pelo motivo de hoje, nas duas rotas.
    const cheque = await created(baseUrl, h, "/cheques", {
      direction: "received", cheque_number: "000777", bank: "Banco Teste", amount: 80, account_id: accountId, is_sight: true,
    });
    assert.equal((await call(baseUrl, "POST", `/cheques/${cheque.id}/deposit`, h)).status, 200);
    const cleared = await call(baseUrl, "POST", `/cheques/${cheque.id}/clear`, h);
    assert.equal(cleared.status, 200);
    const chequeEntryId = cleared.body.data.clearedEntryId as string;
    assert.equal(reasonOf(await call(baseUrl, "POST", `/financial-entries/${chequeEntryId}/reverse`, h)), "422 cheque_entry_immutable");
    assert.equal(reasonOf(await call(baseUrl, "DELETE", `/financial-entries/${chequeEntryId}`, h)), "422 cheque_entry_immutable");

    // Quitação CONCILIADA: o motivo de conciliação continua vindo antes do motivo do pátio.
    const reconciled = await call(baseUrl, "PATCH", `/financial-entries/${s.entryId}/reconcile`, h, {
      reconciled: true, expected_reconciled: false, expected_reconciled_at: null,
    });
    assert.equal(reconciled.status, 200);
    assert.equal(reasonOf(await call(baseUrl, "POST", `/financial-entries/${s.entryId}/reverse`, h)), "422 entry_reconciled");
    assert.equal(reasonOf(await call(baseUrl, "DELETE", `/financial-entries/${s.entryId}`, h)), "422 entry_reconciled");
  });
});

// ---------------------------------------------------------------- arnês

type Settled = {
  readonly processId: string;
  readonly accountId: string;
  readonly settlementId: string;
  readonly entryId: string;
  readonly titleId: string;
};

/** Veículo na recepção com remoção de 150,00, quitado pela função REAL do balcão. */
async function settledVehicle(tenantId: string): Promise<Settled> {
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: t0, actorId: undefined,
  });
  await impound.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  const charges = getMemoryChargeRepositoryForTests();
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  await charges.createManualCharge({
    tenantId, processId: process.id, kind: "REMOVAL", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00",
    currency: "BRL", actorId: undefined, occurredAt: new Date(),
  });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Caixa do balcão", kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(tenantId, process.id, account.id);
  const who: ChargeActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
  const result = await createMemoryChargeService().settle(who, process.id, {
    account_id: account.id, payment_method: "cash", amount: "150.00", client_action_id: randomUUID(),
  });
  assert.equal(result.kind, "settlement");
  if (result.kind !== "settlement") throw new Error("invariante do arnês: a quitação não devolveu recibo");
  const { settlementId, entryId, titleId } = result.receipt;
  return { processId: process.id, accountId: account.id, settlementId, entryId, titleId };
}

/** Retrato do dinheiro e da custódia: caixa, título, carimbo das cobranças, recibo e portão da saída. */
async function moneyState(tenantId: string, s: Settled) {
  const title = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, s.titleId);
  const entries = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
  const { inflow, outflow } = await getMemoryFinancialEntryRepositoryForTests().sumByAccount(tenantId, s.accountId);
  const charging = createMemoryChargeService();
  const lines = await getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId: s.processId });
  return {
    titleStatus: title?.status,
    titlePaid: title?.paidAmount,
    entryIds: entries.items.map((entry) => entry.id).sort(),
    balance: inflow - outflow,
    settledLines: lines.map((line) => [line.id, line.settledAt?.toISOString()]),
    exitReleased: (await charging.getReleaseChargeState(tenantId, s.processId))?.debtsSettled,
  };
}

type Reply = { readonly status: number; readonly body: any };

function expectRefused(reply: Reply): void {
  assert.equal(reasonOf(reply), `422 ${REASON}`);
  assert.equal(reply.body.error.code, "FINANCIAL_ENTRY_UNPROCESSABLE");
}

function reasonOf(reply: Reply): string {
  return `${reply.status} ${reply.body?.error?.reason ?? "<sem motivo>"}`;
}

function headers(tenantId: string, roles: string): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": randomUUID(), "x-role": roles };
}

async function call(baseUrl: string, method: string, path: string, head: Record<string, string>, body?: unknown): Promise<Reply> {
  await grantOrganizationScope(head["x-tenant-id"], head["x-user-id"]);
  const response = await fetch(`${baseUrl}/api/v1${path}`, {
    method,
    headers: { "content-type": "application/json", ...head },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

async function created(baseUrl: string, head: Record<string, string>, path: string, body: unknown): Promise<{ readonly id: string }> {
  const reply = await call(baseUrl, "POST", path, head, body);
  assert.equal(reply.status, 201, `${path}: ${JSON.stringify(reply.body)}`);
  return reply.body.data;
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
}

async function withApi(
  run: (context: { readonly baseUrl: string; readonly tenantId: string; readonly otherTenantId: string }) => Promise<void>,
): Promise<void> {
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  resetAll();
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização A", modules: ["dashboard", "finance"] });
  const other = core.createTenant({ name: "Organização B", modules: ["dashboard", "finance"] });
  const server: Server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run({ baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, tenantId: tenant.id, otherTenantId: other.id });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    resetAll();
  }
}
