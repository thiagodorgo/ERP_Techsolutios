// Sonda da crítica crit-m0309-qc4-1901 — mede o comportamento da BASE (sem F1) que o plano
// B-LEG-M03-09 R2 classifica como vermelho de produto / regressão verde. Não é entrega de produto.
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
import { parseSettlementBody } from "../src/modules/charging/charge.validators.js";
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
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { ImpoundPaymentService, ORGANIZATION_SCOPE_READER, type ImpoundProcessScopePort } from "../src/modules/impound-payments/impound-payment.service.js";
import { parseCreateIntentBody } from "../src/modules/impound-payments/impound-payment.validators.js";
import type { ImpoundPaymentActorContext, PaymentConnectionPort } from "../src/modules/impound-payments/impound-payment.types.js";

const GROUPED = ["payments", "parts", "payment_methods", "paymentMethods", "allocations", "tenders", "split", "installments"] as const;
const RAW = ["card_number", "cardNumber", "pan", "cvv", "cvc", "expiry", "expiration", "expiration_month", "expirationMonth", "expiration_year", "expirationYear", "exp_month", "expMonth", "exp_year", "expYear", "security_code", "securityCode", "card_cvv", "cardCvv", "card"] as const;
const PAN_SENTINEL = "sentinela-pan-000000";
const CVV_SENTINEL = "sentinela-cvv-000";
const CPF = "529.982.247-25";

function actor(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
}

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetFinancialAccountRuntimeForTests();
  resetFinancialEntryRuntimeForTests();
  resetFinancialTitleRuntimeForTests();
  resetFinancialUowRuntimeForTests();
}

async function openProcess(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({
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
  return process.id;
}

async function seedAccount(tenantId: string): Promise<string> {
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Caixa do balcão", kind: "cash", currency: "BRL", openingBalance: 0, status: "active",
  });
  return account.id;
}

function settleBody(accountId: string, amount: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { account_id: accountId, payment_method: "cash", amount, client_action_id: randomUUID(), ...overrides };
}

async function seedRemoval(who: ChargeActorContext, processId: string, amount: string) {
  return getMemoryChargeRepositoryForTests().createManualCharge({
    tenantId: who.tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: amount, totalAmount: amount,
    currency: "BRL", actorId: who.userId, occurredAt: new Date(),
  });
}

async function listEntries(tenantId: string) {
  const result = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
  return result.items;
}

async function manualFixture() {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);
  return { tenantId, processId, service, who, accountId };
}

const ORG_PROCESS: ImpoundProcessScopePort = { get: async () => ({}) };

function onlineFixture() {
  const repository = new InMemoryImpoundPaymentRepository({
    processState: async () => ({ processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD" as const }),
    settleableDue: async () => ({ dueCents: 35_000, overAccruedUnreconciled: false, currency: "BRL" }),
  });
  const connectionId = randomUUID();
  const port: PaymentConnectionPort = {
    resolve: async (tenantId) => ({ ok: true, account: { scope: "organization", connectionId, ownerTenantId: tenantId }, provider: "asaas", methods: ["pix", "credit_card", "debit_card"] }),
  };
  const service = new ImpoundPaymentService(repository, port, { isEnabled: async () => true }, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS);
  const who: ImpoundPaymentActorContext = { tenantId: randomUUID(), userId: randomUUID(), roles: ["manager"], permissions: [] };
  return { repository, service, who, processId: randomUUID() };
}

async function outcomeOf(run: () => Promise<unknown>): Promise<{ status?: number; reason?: string; resolved: boolean }> {
  try {
    await run();
    return { resolved: true };
  } catch (error) {
    const typed = error as { statusCode?: number; reason?: string };
    return { resolved: false, status: typed.statusCode, reason: typed.reason };
  }
}

test("P1 base: manual IGNORA cada chave agrupada e GRAVA o ato singular (vermelho de produto T-F1-02)", async () => {
  for (const key of GROUPED) {
    const { tenantId, processId, service, who, accountId } = await manualFixture();
    const result = await service.settle(who, processId, settleBody(accountId, "150.00", { [key]: "x" }));
    assert.equal(result.replayed, false, key);
    assert.equal((await listEntries(tenantId)).length, 1, `${key}: a base gravou 1 recebimento`);
    assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 0, key);
  }
});

test("P2 base: manual IGNORA cartão bruto, GRAVA e não ecoa o sentinela (vermelho de produto T-F1-03)", async () => {
  const { tenantId, processId, service, who, accountId } = await manualFixture();
  const result = await service.settle(who, processId, settleBody(accountId, "150.00", { card_number: PAN_SENTINEL, cvv: CVV_SENTINEL }));
  assert.equal((await listEntries(tenantId)).length, 1);
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes(PAN_SENTINEL), false);
  assert.equal(serialized.includes(CVV_SENTINEL), false);
});

test("P3 base: on-line responde 400 unknown_field para cada chave agrupada, zero escrita (T-F1-04)", async () => {
  for (const key of GROUPED) {
    const { repository, service, who, processId } = onlineFixture();
    const result = await outcomeOf(() => service.create(who, processId, { payerName: "Maria da Silva", payerDocument: CPF, [key]: "x" }));
    assert.equal(result.resolved, false, key);
    assert.equal(result.status, 400, key);
    assert.equal(result.reason, "unknown_field", key);
    assert.equal(repository.allIntentsForTests().length, 0, key);
    assert.equal(repository.allRefsForTests().length, 0, key);
    assert.equal(repository.outboxForTests().length, 0, key);
  }
});

test("P4 base: on-line responde 400 unknown_field para cartão bruto, sem eco (T-F1-05)", async () => {
  for (const key of RAW) {
    const { repository, service, who, processId } = onlineFixture();
    const value = key === "card" ? { number: PAN_SENTINEL } : PAN_SENTINEL;
    const result = await outcomeOf(() => service.create(who, processId, { payerName: "Maria da Silva", payerDocument: CPF, [key]: value }));
    assert.equal(result.resolved, false, key);
    assert.equal(result.status, 400, key);
    assert.equal(result.reason, "unknown_field", key);
    assert.equal(repository.allIntentsForTests().length, 0, key);
  }
});

test("P5 base: payload misto payments+card — manual GRAVA; on-line unknown_field (T-F1-09)", async () => {
  const manual = await manualFixture();
  const result = await manual.service.settle(manual.who, manual.processId, settleBody(manual.accountId, "150.00", { payments: [{ method: "cash" }], card: { number: PAN_SENTINEL } }));
  assert.equal(result.replayed, false);
  assert.equal((await listEntries(manual.tenantId)).length, 1);
  const online = onlineFixture();
  const refusal = await outcomeOf(() => online.service.create(online.who, online.processId, { payerName: "Maria da Silva", payerDocument: CPF, payments: [], card: {} }));
  assert.equal(refusal.reason, "unknown_field");
});

test("P6 base: presença com valor vazio — manual ignora e grava; on-line já recusa por Object.keys (T-F1-10)", async () => {
  for (const empty of ["", null, false, 0]) {
    const manual = await manualFixture();
    await manual.service.settle(manual.who, manual.processId, settleBody(manual.accountId, "150.00", { payments: empty }));
    assert.equal((await listEntries(manual.tenantId)).length, 1, `manual aceitou payments=${JSON.stringify(empty)}`);
    const online = onlineFixture();
    const refusal = await outcomeOf(() => online.service.create(online.who, online.processId, { payerName: "Maria da Silva", payerDocument: CPF, split: empty }));
    assert.equal(refusal.reason, "unknown_field", `online split=${JSON.stringify(empty)}`);
  }
  const manualUndefined = await manualFixture();
  await manualUndefined.service.settle(manualUndefined.who, manualUndefined.processId, settleBody(manualUndefined.accountId, "150.00", { payments: undefined }));
  assert.equal((await listEntries(manualUndefined.tenantId)).length, 1);
});

test("P7 regressão: methods são opções e criam UMA intent/ref/outbox com valor bruto (T-F1-06)", async () => {
  const { repository, service, who, processId } = onlineFixture();
  const intent = await service.create(who, processId, { payerName: "Maria da Silva", payerDocument: CPF, methods: ["pix", "credit_card"] });
  assert.equal(repository.allIntentsForTests().length, 1);
  assert.equal(repository.allRefsForTests().length, 1);
  assert.equal(repository.outboxForTests().length, 1);
  assert.equal(intent.amountCents, 35_000);
  assert.deepEqual(intent.methods, ["pix", "credit_card"]);
});

test("P8 regressão: dois atos singulares cash+pix por seleção fecham soma e saldo (T-F1-07)", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  const removal = await seedRemoval(who, processId, "150.00");
  const additional = await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  const accountId = await seedAccount(tenantId);
  await service.settle(who, processId, settleBody(accountId, "150.00", { charge_ids: [removal.id] }));
  await service.settle(who, processId, settleBody(accountId, "40.00", { payment_method: "pix", charge_ids: [additional.id] }));
  const entries = await listEntries(tenantId);
  assert.equal(entries.length, 2);
  assert.equal(entries.reduce((sum, entry) => sum + entry.amount, 0), 190);
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 0);
  const titles = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, limit: 100, offset: 0 });
  assert.equal(titles.items.length, 2, "um título por ato, não um título agrupado");
});

test("P9 regressão: valor acima/abaixo do devido → 409 amount_mismatch, zero escrita (T-F1-11)", async () => {
  for (const amount of ["10.00", "999.00"]) {
    const { tenantId, processId, service, who, accountId } = await manualFixture();
    const result = await outcomeOf(() => service.settle(who, processId, settleBody(accountId, amount)));
    assert.equal(result.resolved, false, amount);
    assert.equal(result.status, 409, amount);
    assert.equal(result.reason, "amount_mismatch", amount);
    assert.equal((await listEntries(tenantId)).length, 0, amount);
  }
});

test("P10 E7 base: parseCreateIntentBody com split responde 400 unknown_field (T-DOM-3 hoje)", () => {
  assert.throws(
    () => parseCreateIntentBody({ payerName: "Maria", payerDocument: CPF, split: "x" }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 400 && (error as { reason?: string }).reason === "unknown_field",
  );
  assert.ok(parseSettlementBody(settleBody(randomUUID(), "150.00", { payments: "x", card_number: PAN_SENTINEL })));
});

test("P11 HTTP: ChargeError 422 atravessa a rota manual (cheque_required), sem escrita", { timeout: 20_000 }, async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const who = actor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);
  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${processId}/charges/settle`, {
      method: "POST",
      headers: { "x-tenant-id": tenantId, "x-user-id": who.userId, "x-role": "manager", "x-screen-path": "/patios/liberacoes", "content-type": "application/json", connection: "close" },
      body: JSON.stringify(settleBody(accountId, "150.00", { payment_method: "check" })),
    });
    const body = await response.json() as { error?: { reason?: string } };
    assert.equal(response.status, 422, JSON.stringify(body));
    assert.equal(body.error?.reason, "cheque_required");
    assert.equal((await listEntries(tenantId)).length, 0);
  } finally {
    (server as Server).closeAllConnections();
    await new Promise<void>((resolve, reject) => (server as Server).close((error) => (error ? reject(error) : resolve())));
  }
});
