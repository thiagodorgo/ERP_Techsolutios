// B-LEG-M03-04a — provas em MEMÓRIA do ato de quitação manual no balcão (plano B-LEG-M03-04 §4: T-01, T-02,
// T-03 e T-04). A autoridade da atomicidade/corrida é a suíte -db (b-leg-m03-04a-settlement-db.test.ts); aqui
// o dublê de memória exercita o CONTRATO do ato: título bruto único + recebimento único + saldo, replay/409,
// parcial explícito, valor forjado e a porta HTTP (RBAC, cross-tenant, allowlist).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { deriveCompetencia } from "../src/config/business-time.js";
import {
  getMemoryFinancialAccountRepositoryForTests,
  resetFinancialAccountRuntimeForTests,
} from "../src/modules/financial-accounts/financial-account.service.js";
import {
  getMemoryFinancialEntryRepositoryForTests,
  resetFinancialEntryRuntimeForTests,
} from "../src/modules/financial-entries/financial-entry.service.js";
import {
  getMemoryFinancialPeriodCloseRepositoryForTests,
  getMemoryFinancialTitleRepositoryForTests,
  resetFinancialTitleRuntimeForTests,
} from "../src/modules/financial-titles/financial-title.service.js";
import { resetFinancialUowRuntimeForTests } from "../src/modules/financial-uow/index.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";

function actor(tenantId: string, userId: string = randomUUID()): ChargeActorContext {
  return { tenantId, userId, roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
}

// Processo de custódia em RECEPTION (quitação permitida — antes de lista/leilão), no molde dos testes de memória
// do charging (charging-statement-balance.test.ts).
async function openProcess(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: t0,
    actorId: undefined,
  });
  await impound.applyTransition({
    tenantId,
    processId: process.id,
    expectedFrom: "IN_REMOVAL",
    to: "RECEPTION",
    setEnteredAt: true,
    setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined },
  });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  await placeProcessInTenantYard(tenantId, process.id); // GRV-PI CA-05: só arranjo
  return process.id;
}

async function seedAccount(tenantId: string, name = "Caixa do balcão"): Promise<string> {
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId,
    name,
    kind: "cash",
    currency: "BRL",
    openingBalance: 0,
    status: "active",
  });
  await setTenantYardAccountIfEmpty(tenantId, account.id); // GRV-PI CA-05: só arranjo
  return account.id;
}

function settleBody(accountId: string, amount: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { account_id: accountId, payment_method: "cash", amount, client_action_id: randomUUID(), ...overrides };
}

async function reasonOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    return (error as { reason?: string }).reason ?? String(error);
  }
  return "<resolved>";
}

async function listEntries(tenantId: string) {
  const result = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
  return result.items;
}

async function seedRemoval(who: ChargeActorContext, processId: string, amount: string) {
  return getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId: who.tenantId,
    processId,
    kind: "REMOVAL",
    quantity: "1.00",
    unitAmount: amount,
    totalAmount: amount,
    currency: "BRL",
    actorId: who.userId,
    occurredAt: new Date(),
  });
}

test("T-M02-14-03: quitação total sem vistoria de recepção", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const intake = await getMemoryImpoundRepositoryForTests().getIntakeState(tenantId, processId);
  assert.equal(intake?.inspection, undefined, "a recepção começa sem vistoria");
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  await seedRemoval(who, processId, "150.00");
  await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  const accountId = await seedAccount(tenantId);
  const body = settleBody(accountId, "190.00");

  const result = await service.settle(who, processId, body);

  assert.equal(result.replayed, false);
  assert.equal(result.receipt.version, 2); // B-LEG-M03-04b (F2b): todo recibo novo nasce v2
  assert.equal(result.receipt.amount, "190.00");
  assert.equal(result.receipt.currency, "BRL");
  assert.equal(result.receipt.settledCount, 2);
  assert.equal(result.receipt.estornoCount, 0);
  assert.equal(result.receipt.chargeIds.length, 2);
  assert.equal(result.receipt.lines.length, 2);

  // UM título do ATO (direction receivable, source_type impound_process, source_id = id do ato), quitado.
  const title = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, result.receipt.titleId);
  assert.ok(title, "o título do ato existe");
  assert.equal(title.amount, 190);
  assert.equal(title.paidAmount, 190);
  assert.equal(title.status, "paid");
  assert.equal(title.partyType, "other");
  assert.equal(title.sourceId, result.receipt.settlementId, "source_id = id do ato de quitação (Emenda P5b)");
  assert.equal(result.receipt.titleId, title.id);

  // UM recebimento ligado ao título, à conta e à chave do cliente.
  const entries = await listEntries(tenantId);
  assert.equal(entries.length, 1);
  const entry = entries[0];
  assert.equal(entry.direction, "in");
  assert.equal(entry.amount, 190);
  assert.equal(entry.paymentMethod, "cash");
  assert.equal(entry.titleId, title.id);
  assert.equal(entry.accountId, accountId);
  assert.equal(entry.clientActionId, body.client_action_id);
  assert.equal(result.receipt.entryId, entry.id);

  // Saldo zerado, linhas carimbadas e o gate de liberação vê débitos quitados.
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 0);
  const lines = await service.list(who, processId);
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.ok(line.settledAt, `a linha ${line.kind} foi carimbada`);
  }
  assert.equal((await service.getReleaseChargeState(tenantId, processId))?.debtsSettled, true);
  assert.equal((await getMemoryImpoundRepositoryForTests().getIntakeState(tenantId, processId))?.inspection, undefined);
});

for (const role of ["operator", "finance", "legacy_finance", "legacy_yard_operator"] as const) {
  test(`D01-T-14 ${role}: receber pela rota real com JWT e autoria`, async () => {
    resetAll();
    const tenantId = randomUUID();
    const userId = randomUUID();
    const processId = await openProcess(tenantId);
    await seedRemoval(actor(tenantId), processId, "12.34");
    const accountId = await seedAccount(tenantId);
    const process = await getMemoryImpoundRepositoryForTests().findProcessById(tenantId, processId);
    assert.ok(process?.yardId);
    const [{ getMemoryUserAccessScopeStoreForTests }, { signAccessToken }, { attachAuthenticatedActor }] = await Promise.all([
      import("../src/modules/core-saas/services/user-access-scope.service.js"),
      import("../src/modules/auth/services/jwt.service.js"),
      import("../src/modules/auth/middleware/authenticated-actor.middleware.js"),
    ]);
    await getMemoryUserAccessScopeStoreForTests().replace({ tenantId, userId, actorUserId: userId, scopes: [{ scopeType: "YARD", resourceId: process.yardId }] } as never);
    const app = express();
    app.use(express.json(), attachAuthenticatedActor());
    app.use("/api/v1", createChargeRouter());
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    try {
      const token = await signAccessToken({ tenant_id: tenantId, user_id: userId, email: "recebimento@example.invalid", roles: [role] });
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}/charges/settle`, {
        method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-screen-path": "/patios/caixa" },
        body: JSON.stringify(settleBody(accountId, "12.34", { payment_method: "pix" })),
      });
      const payload = await response.json();
      assert.equal(response.status, role === "legacy_yard_operator" ? 403 : 200, JSON.stringify(payload));
      const entries = await listEntries(tenantId);
      if (role === "legacy_yard_operator") assert.equal(entries.length, 0);
      else {
        assert.equal(entries.length, 1);
        assert.equal(entries[0]!.amount, 12.34);
        assert.equal(entries[0]!.createdBy, userId);
        assert.equal(entries[0]!.paymentMethod, "pix");
      }
    } finally {
      server.closeAllConnections();
      await close(server);
    }
  });
}

test("T-BALCAO-SEM-MARGEM registra 100 reais no recibo e no financeiro como recebido no balcao", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  await seedRemoval(who, processId, "100.00");
  const accountId = await seedAccount(tenantId);
  const body = settleBody(accountId, "100.00", { payment_method: "counter_received" });

  const result = await service.settle(who, processId, body);
  assert.equal(result.receipt.amount, "100.00");
  assert.equal(result.receipt.paymentMethod, "counter_received");
  assert.equal((await service.settle(who, processId, body)).replayed, true);
  assert.deepEqual((await listEntries(tenantId)).map(entry => [entry.amount, entry.paymentMethod]), [
    [100, "counter_received"],
  ]);
});

test("T-02: replay devolve o recibo original; mesma chave com corpo diverso dá 409; outro ator não colide", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const otherProcessId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const actorOne = actor(tenantId);
  const actorTwo = actor(tenantId);
  await seedRemoval(actorOne, processId, "150.00");
  await seedRemoval(actorTwo, otherProcessId, "80.00");
  const accountId = await seedAccount(tenantId);
  const clientActionId = randomUUID();
  const body = settleBody(accountId, "150.00", { client_action_id: clientActionId });

  const first = await service.settle(actorOne, processId, body);
  const replay = await service.settle(actorOne, processId, body);
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.receipt, first.receipt, "o replay devolve o MESMO recibo, sem segundo ato");
  assert.equal((await listEntries(tenantId)).length, 1, "replay não cria segundo recebimento");
  const title = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, first.receipt.titleId);
  assert.equal(title?.paidAmount, 150, "replay não paga duas vezes");

  // Mesma chave com corpo diverso → 409 duplicate_action (e nada de escrita nova).
  const divergent = await reasonOf(() =>
    service.settle(actorOne, processId, settleBody(accountId, "150.00", { client_action_id: clientActionId, note: "corpo diverso" })),
  );
  assert.equal(divergent, "duplicate_action");
  assert.equal((await listEntries(tenantId)).length, 1);

  // OUTRO ator com a MESMA chave de cliente não colide (o triplo da idempotência inclui o ator).
  const second = await service.settle(actorTwo, otherProcessId, settleBody(accountId, "80.00", { client_action_id: clientActionId }));
  assert.equal(second.replayed, false);
  assert.equal(second.receipt.amount, "80.00");
  assert.notEqual(second.receipt.settlementId, first.receipt.settlementId);
});

test("T-03: parcial explícito quita só as linhas selecionadas e cada ato tem o seu título (Emenda P5b)", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  const removal = await seedRemoval(who, processId, "150.00");
  const additional = await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  const accountId = await seedAccount(tenantId);

  const partial = await service.settle(who, processId, settleBody(accountId, "150.00", { charge_ids: [removal.id] }));
  assert.equal(partial.receipt.settledCount, 1);
  assert.deepEqual([...partial.receipt.chargeIds], [removal.id]);

  const lines = await service.list(who, processId);
  assert.ok(lines.find((line) => line.id === removal.id)?.settledAt, "a linha selecionada foi quitada");
  assert.equal(lines.find((line) => line.id === additional.id)?.settledAt, undefined, "a linha fora da seleção continua aberta");

  const title = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, partial.receipt.titleId);
  assert.equal(title?.amount, 150, "o título do ato tem o valor recebido no ato (Emenda P5b)");
  assert.equal(title?.paidAmount, 150);
  assert.equal(title?.status, "paid");
  assert.equal(title?.sourceId, partial.receipt.settlementId, "source_id = id do ato de quitação");
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 4000, "o saldo segue aberto");

  const rest = await service.settle(who, processId, settleBody(accountId, "40.00", { charge_ids: [additional.id] }));
  assert.equal(rest.receipt.settledCount, 1);
  assert.notEqual(rest.receipt.titleId, partial.receipt.titleId, "UM título por ato de quitação (Emenda P5b)");
  const restTitle = await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, rest.receipt.titleId);
  assert.equal(restTitle?.amount, 40);
  assert.equal(restTitle?.paidAmount, 40);
  assert.equal(restTitle?.status, "paid");
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 0);
  assert.equal((await listEntries(tenantId)).length, 2, "um recebimento por ato, dois atos");
});

test("T-03/A-05: valor forjado não altera total — 409 sem NENHUMA escrita", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);

  assert.equal(await reasonOf(() => service.settle(who, processId, settleBody(accountId, "10.00"))), "amount_mismatch");
  assert.equal(await reasonOf(() => service.settle(who, processId, settleBody(accountId, "999.00"))), "amount_mismatch");
  assert.equal((await listEntries(tenantId)).length, 0, "nenhum recebimento gravado");
  const titlesAfterForged = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
  assert.equal(titlesAfterForged.total, 0, "nenhum título criado");
  const lines = await service.list(who, processId);
  assert.ok(lines.every((line) => line.settledAt === undefined), "nenhuma linha carimbada");
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 15000, "o devido não mudou");
});

test("fast-fails do ato: corpo obrigatório, meio cheque, conta inválida/inativa, seleção inválida, sem pendência, período fechado", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  const removal = await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);

  // Corpo vazio (o formato ANTIGO do frontend) → 400 required_field: o ato exige meio/conta/valor/chave.
  assert.equal(await reasonOf(() => service.settle(who, processId, {})), "required_field");
  // Cheque tem fluxo próprio → 422 cheque_required.
  assert.equal(
    await reasonOf(() => service.settle(who, processId, { ...settleBody(accountId, "150.00"), payment_method: "check" })),
    "cheque_required",
  );
  // Conta inexistente → 400; conta inativa → 422.
  assert.equal(await reasonOf(() => service.settle(who, processId, settleBody(randomUUID(), "150.00"))), "invalid_account_reference");
  const inactiveId = await seedAccount(tenantId, "Conta encerrada");
  await getMemoryFinancialAccountRepositoryForTests().softDelete(tenantId, inactiveId);
  assert.equal(await reasonOf(() => service.settle(who, processId, settleBody(inactiveId, "150.00"))), "account_inactive");
  // Seleção que não é linha pendente do processo → 409 invalid_charge_selection.
  assert.equal(
    await reasonOf(() => service.settle(who, processId, settleBody(accountId, "150.00", { charge_ids: [randomUUID()] }))),
    "invalid_charge_selection",
  );
  // Período fechado bloqueia ANTES de qualquer carimbo (guard compartilhado com o payTitle).
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(tenantId, deriveCompetencia(new Date()), "closed");
  assert.equal(await reasonOf(() => service.settle(who, processId, settleBody(accountId, "150.00"))), "period_closed");
  assert.ok((await service.list(who, processId)).every((line) => line.settledAt === undefined), "período fechado não carimba");
  getMemoryFinancialPeriodCloseRepositoryForTests().setPeriodStatus(tenantId, deriveCompetencia(new Date()), "reopened");

  // Sem pendência (nada lançado) → 409 no_pending_charges (código catalogado no contrato 015).
  const emptyProcessId = await openProcess(tenantId);
  assert.equal(await reasonOf(() => service.settle(who, emptyProcessId, settleBody(accountId, "5.00"))), "no_pending_charges");
  // Processo inexistente → 404 process_not_found.
  assert.equal(await reasonOf(() => service.settle(who, randomUUID(), settleBody(accountId, "150.00"))), "process_not_found");
  assert.equal(removal.kind, "REMOVAL");
});

// ── T-04 — porta HTTP: RBAC (poder + tela), cross-tenant 404 e allowlist da resposta ──────────────────────

function routeHeaders(role: string, tenantId: string, userId: string): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role, "x-screen-path": "/patios/liberacoes", "content-type": "application/json" };
}

async function withChargeRouter(callback: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address() as AddressInfo;
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await close(server);
  }
}

async function close(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

test("T-04/A-06: a rota exige poder+tela, cross-tenant é 404 e a resposta não vaza tenant/ator", async () => {
  resetAll();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  await seedRemoval(actor(tenantId, userId), processId, "150.00");
  const accountId = await seedAccount(tenantId);
  const body = JSON.stringify(settleBody(accountId, "150.00"));

  await withChargeRouter(async (baseUrl) => {
    const url = `${baseUrl}/api/v1/impound-processes/${processId}/charges/settle`;

    // Autoridade sem charging:settle → 403 (o portão de poder vem antes do corpo).
    const forbidden = await fetch(url, {
      method: "POST",
      headers: routeHeaders("legacy_unit_authority_manager", tenantId, userId),
      body,
    });
    assert.equal(forbidden.status, 403);
    assert.equal((await forbidden.json() as { error?: { reason?: string } }).error?.reason, "permission_required");

    // B-GRV-TELA-OPERACAO-PATIO: a Liberação tem charging:settle e a tela de liberações, então a chamada chega ao
    // serviço (processo inexistente → 404 do serviço, sem quitar nada aqui). Sem a chave da tela, segue 403.
    const legacyReachesService = await fetch(`${baseUrl}/api/v1/impound-processes/${randomUUID()}/charges/settle`, {
      method: "POST",
      headers: routeHeaders("legacy_release_operator", tenantId, userId),
      body,
    });
    assert.equal(legacyReachesService.status, 404);
    assert.equal((await legacyReachesService.json() as { error?: { reason?: string } }).error?.reason, "process_not_found");
    const legacyScreenGate = await fetch(url, {
      method: "POST",
      headers: { ...routeHeaders("legacy_release_operator", tenantId, userId), "x-permissions": "charging:settle,screen:impound_settlement" },
      body,
    });
    assert.equal(legacyScreenGate.status, 403);
    assert.equal((await legacyScreenGate.json() as { error?: { reason?: string } }).error?.reason, "screen_permission_required");

    // Outra organização → 404 indistinguível de inexistente (nunca 403 que revele o processo).
    const crossTenant = await fetch(url, {
      method: "POST",
      headers: routeHeaders("manager", randomUUID(), randomUUID()),
      body,
    });
    assert.equal(crossTenant.status, 404);
    assert.equal((await crossTenant.json() as { error?: { reason?: string } }).error?.reason, "process_not_found");

    // Ator autorizado (manager — RBAC_MATRIX: admins/manager quitam) quita; a resposta traz as
    // referências do ato sem tenant_id/ator/caminho interno.
    const ok = await fetch(url, {
      method: "POST",
      headers: routeHeaders("manager", tenantId, userId),
      body,
    });
    assert.equal(ok.status, 200);
    const text = await ok.text();
    const payload = JSON.parse(text) as { data: Record<string, unknown> & { settlement: Record<string, unknown> } };
    assert.equal(payload.data.settledTotal, "150.00");
    assert.equal(payload.data.settledCount, 1);
    assert.equal(payload.data.replayed, false);
    assert.ok(payload.data.settlement.id);
    assert.equal(payload.data.settlement.amount, "150.00");
    assert.equal(text.includes(tenantId), false, "a resposta não expõe o tenant_id");
    assert.equal(text.includes(userId), false, "a resposta não expõe o ator");
  });
});
