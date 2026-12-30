// B-LEG-M03-09a — fronteiras de pagamento e não-portabilidade (plano B-LEG-M03-09, EMENDA R2; T-F1-01..T-F1-11).
// A catraca é um detector PURO compartilhado pela quitação manual e pela cobrança on-line: recusa, ANTES de qualquer
// normalização, leitura de valor ou escrita, (a) baixa agrupada multimeio (`financeiro-031`, Q11=B → só histórico) e
// (b) dado bruto de cartão (checkout hospedado). Cartão vence agrupado; a recusa é por PRESENÇA de propriedade; a
// resposta e a auditoria nunca ecoam nome nem valor do campo. `methods` segue sendo opção do checkout, não parcela.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import express from "express";

import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { M03_CONTRACT_VERSION, M03_FLOW_CONTRACTS } from "../src/modules/charging/m03-access.contract.js";
import {
  detectM03PaymentBoundaryViolation,
  type M03PaymentBoundaryViolation,
} from "../src/modules/charging/m03-payment-boundaries.js";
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
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import {
  ImpoundPaymentService,
  ORGANIZATION_SCOPE_READER,
  type ImpoundProcessScopePort,
} from "../src/modules/impound-payments/impound-payment.service.js";
import { parseCreateIntentBody, parsePayerName } from "../src/modules/impound-payments/impound-payment.validators.js";
import { parseSettlementBody } from "../src/modules/charging/charge.validators.js";
import { PAYMENT_METHODS, type ImpoundPaymentActorContext, type PaymentConnectionPort } from "../src/modules/impound-payments/impound-payment.types.js";

// ── listas-espelho só para iterar nos testes (o src é a autoridade) ──────────────────────────────────────────
const GROUPED_FIELDS = ["payments", "parts", "payment_methods", "paymentMethods", "allocations", "tenders", "split", "installments"];
const RAW_CARD_FIELDS = [
  "card_number", "cardNumber", "pan", "cvv", "cvc", "expiry", "expiration",
  "expiration_month", "expirationMonth", "expiration_year", "expirationYear",
  "exp_month", "expMonth", "exp_year", "expYear", "security_code", "securityCode", "card_cvv", "cardCvv",
];
const CARD_SENTINEL = "SENTINELA-PAN-4111111111111111";
const CVV_SENTINEL = "SENTINELA-CVV-321";
const CPF = "529.982.247-25";
const OPEN = { isEnabled: async () => true };
const ORG_PROCESS: ImpoundProcessScopePort = { get: async () => ({}) };
const IN_RELEASE = { processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD" as const };

function orgPort(methods = PAYMENT_METHODS): PaymentConnectionPort {
  const connectionId = randomUUID();
  return { resolve: async (tenantId) => ({ ok: true, account: { scope: "organization", connectionId, ownerTenantId: tenantId }, provider: "asaas", methods }) };
}
function fakeRepo() {
  const yardId = randomUUID();
  return new InMemoryImpoundPaymentRepository({
    findYardAccount: async () => ({ status: "active", isActive: true, currency: "BRL" }),
    processState: async () => ({ ...IN_RELEASE, yardId }),
    settleableDue: async () => ({ dueCents: 35_000, overAccruedUnreconciled: false, currency: "BRL" }),
  });
}
function onlineActor(tenantId: string): ImpoundPaymentActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: [] };
}
function chargeActor(tenantId: string, userId: string = randomUUID()): ChargeActorContext {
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
async function openProcess(tenantId: string): Promise<string> {
  const impound = getMemoryImpoundRepositoryForTests();
  const t0 = new Date(Date.now() - 3_600_000);
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata", tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined });
  await impound.applyTransition({ tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined } });
  getMemoryChargeRepositoryForTests().setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  await placeProcessInTenantYard(tenantId, process.id); // GRV-PI CA-05: só arranjo
  return process.id;
}
async function seedAccount(tenantId: string, name = "Caixa do balcão"): Promise<string> {
  const account = await getMemoryFinancialAccountRepositoryForTests().create({ tenantId, name, kind: "cash", currency: "BRL", openingBalance: 0, status: "active" });
  await setTenantYardAccountIfEmpty(tenantId, account.id); // GRV-PI CA-05: só arranjo
  return account.id;
}
async function seedRemoval(who: ChargeActorContext, processId: string, amount: string) {
  return getMemoryChargeRepositoryForTests().createManualCharge({ tenantId: who.tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: amount, totalAmount: amount, currency: "BRL", actorId: who.userId, occurredAt: new Date() });
}
function settleBody(accountId: string, amount: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { account_id: accountId, payment_method: "cash", amount, client_action_id: randomUUID(), ...overrides };
}
async function entriesCount(tenantId: string): Promise<number> {
  const r = await getMemoryFinancialEntryRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
  return r.items.length;
}
async function titlesCount(tenantId: string): Promise<number> {
  const r = await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 });
  return r.total;
}
async function caught(run: () => Promise<unknown>): Promise<{ statusCode?: number; reason?: string; message?: string; serialized: string }> {
  try {
    await run();
    return { serialized: "<resolved>" };
  } catch (error) {
    const e = error as { statusCode?: number; reason?: string; message?: string };
    const serialized = `${e.message ?? ""} ${e.reason ?? ""} ${String(error)} ${JSON.stringify(error)}`;
    return { statusCode: e.statusCode, reason: e.reason, message: e.message, serialized };
  }
}

// ── T-F1-01 — detector puro: presença, precedência e campo estranho ──────────────────────────────────────────
test("T-F1-01 · detector reconhece a matriz fechada de campos agrupados e cartão mesmo com valor vazio", () => {
  for (const field of GROUPED_FIELDS) {
    assert.equal(detectM03PaymentBoundaryViolation({ [field]: [{ m: "x" }] }), "grouped_multimeans_historical_only", `agrupado ${field}`);
  }
  for (const field of RAW_CARD_FIELDS) {
    assert.equal(detectM03PaymentBoundaryViolation({ [field]: "x" }), "hosted_checkout_required", `cartão ${field}`);
  }
  // contêiner `card` de primeiro nível, independentemente do valor (objeto, string, vazio)
  for (const value of [{ number: "x" }, "4111", "", null, {}]) {
    assert.equal(detectM03PaymentBoundaryViolation({ card: value }), "hosted_checkout_required", `card=${JSON.stringify(value)}`);
  }
  // precedência: cartão vence agrupado quando ambos aparecem
  assert.equal(detectM03PaymentBoundaryViolation({ payments: [], card_number: "x" }), "hosted_checkout_required");
  assert.equal(detectM03PaymentBoundaryViolation({ parts: [], card: {} }), "hosted_checkout_required");
  // campo estranho / corpo singular legítimo → sem violação
  assert.equal(detectM03PaymentBoundaryViolation({ account_id: randomUUID(), payment_method: "cash", amount: "150.00" }), undefined);
  assert.equal(detectM03PaymentBoundaryViolation({ payerName: "Maria", payerDocument: CPF, methods: ["pix", "credit_card"] }), undefined, "methods não é agrupado");
  assert.equal(detectM03PaymentBoundaryViolation({ foo: 1 }), undefined);
  // o detector devolve só o motivo fechado, nunca o valor
  const v: M03PaymentBoundaryViolation | undefined = detectM03PaymentBoundaryViolation({ card_number: CARD_SENTINEL });
  assert.equal(v, "hosted_checkout_required");
});

// ── T-F1-02 — quitação manual recusa cada forma agrupada antes de qualquer escrita ───────────────────────────
test("T-F1-02 · quitação manual recusa cada forma agrupada antes de qualquer escrita", async () => {
  for (const field of GROUPED_FIELDS) {
    resetAll();
    const tenantId = randomUUID();
    const processId = await openProcess(tenantId);
    const who = chargeActor(tenantId);
    await seedRemoval(who, processId, "150.00");
    const accountId = await seedAccount(tenantId);
    const service = createMemoryChargeService();
    const r = await caught(() => service.settle(who, processId, settleBody(accountId, "150.00", { [field]: [{ method: "cash", amount: "150.00" }] })));
    assert.equal(r.statusCode, 422, `campo ${field}`);
    assert.equal(r.reason, "grouped_multimeans_historical_only", `campo ${field}`);
    assert.equal(await entriesCount(tenantId), 0, `campo ${field}: recebimento`);
    assert.equal(await titlesCount(tenantId), 0, `campo ${field}: título`);
    assert.ok((await service.list(who, processId)).every((line) => line.settledAt === undefined), `campo ${field}: linha carimbada`);
  }
});

// ── T-F1-03 — quitação manual recusa cartão bruto sem ecoar valor ────────────────────────────────────────────
test("T-F1-03 · quitação manual recusa cada forma de cartão bruto sem eco", async () => {
  const cases: Record<string, unknown>[] = [
    { card_number: CARD_SENTINEL, cvv: CVV_SENTINEL },
    { pan: CARD_SENTINEL },
    { cardNumber: CARD_SENTINEL, securityCode: CVV_SENTINEL },
    { card: { number: CARD_SENTINEL, cvv: CVV_SENTINEL } },
    { expiration_month: "12", expiration_year: "2030" },
  ];
  for (const extra of cases) {
    resetAll();
    const tenantId = randomUUID();
    const processId = await openProcess(tenantId);
    const who = chargeActor(tenantId);
    await seedRemoval(who, processId, "150.00");
    const accountId = await seedAccount(tenantId);
    const service = createMemoryChargeService();
    const r = await caught(() => service.settle(who, processId, settleBody(accountId, "150.00", extra)));
    assert.equal(r.statusCode, 422, JSON.stringify(Object.keys(extra)));
    assert.equal(r.reason, "hosted_checkout_required", JSON.stringify(Object.keys(extra)));
    assert.equal(await entriesCount(tenantId), 0);
    assert.equal(await titlesCount(tenantId), 0);
    assert.equal(r.serialized.includes(CARD_SENTINEL), false, "a recusa não ecoa o PAN");
    assert.equal(r.serialized.includes(CVV_SENTINEL), false, "a recusa não ecoa o CVV");
  }
});

// ── T-F1-04 — cobrança on-line recusa cada forma agrupada sem intenção/referência/fila ───────────────────────
test("T-F1-04 · cobrança on-line recusa cada forma agrupada sem intent referência ou outbox", async () => {
  for (const field of GROUPED_FIELDS) {
    const repo = fakeRepo();
    const service = new ImpoundPaymentService(repo, orgPort(), OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS);
    const r = await caught(() => service.create(onlineActor(randomUUID()), randomUUID(), { payerName: "Maria", payerDocument: CPF, [field]: [{ method: "pix" }] }));
    assert.equal(r.statusCode, 422, `campo ${field}`);
    assert.equal(r.reason, "grouped_multimeans_historical_only", `campo ${field}`);
    assert.equal(repo.allIntentsForTests().length, 0, `campo ${field}: intent`);
    assert.equal(repo.allRefsForTests().length, 0, `campo ${field}: ref`);
    assert.equal(repo.outboxForTests().length, 0, `campo ${field}: outbox`);
  }
});

// ── T-F1-05 — cobrança on-line recusa cartão bruto, sem eco, sem escrita ─────────────────────────────────────
test("T-F1-05 · cobrança on-line recusa cada forma de cartão bruto sem eco", async () => {
  const cases: Record<string, unknown>[] = [
    { card_number: CARD_SENTINEL },
    { pan: CARD_SENTINEL, cvv: CVV_SENTINEL },
    { cardNumber: CARD_SENTINEL, cvc: CVV_SENTINEL },
    { card: { number: CARD_SENTINEL } },
    { expiry: "12/30" },
  ];
  for (const extra of cases) {
    const repo = fakeRepo();
    const service = new ImpoundPaymentService(repo, orgPort(), OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS);
    const r = await caught(() => service.create(onlineActor(randomUUID()), randomUUID(), { payerName: "Maria", payerDocument: CPF, ...extra }));
    assert.equal(r.statusCode, 422, JSON.stringify(Object.keys(extra)));
    assert.equal(r.reason, "hosted_checkout_required", JSON.stringify(Object.keys(extra)));
    assert.equal(repo.allIntentsForTests().length, 0);
    assert.equal(repo.allRefsForTests().length, 0);
    assert.equal(repo.outboxForTests().length, 0);
    assert.equal(r.serialized.includes(CARD_SENTINEL), false, "a recusa não ecoa o PAN");
    assert.equal(r.serialized.includes(CVV_SENTINEL), false, "a recusa não ecoa o CVV");
  }
});

// ── T-F1-06 — methods são opções do checkout e criam UMA intenção bruta (regressão) ──────────────────────────
test("T-F1-06 · methods são opções do checkout e criam uma intenção bruta", async () => {
  const repo = fakeRepo();
  const service = new ImpoundPaymentService(repo, orgPort(), OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS);
  const intent = await service.create(onlineActor(randomUUID()), randomUUID(), { payerName: "Maria da Silva", payerDocument: CPF, methods: ["pix", "credit_card"] });
  assert.equal(intent.amountCents, 35_000, "o valor bruto fica intacto");
  assert.deepEqual([...intent.methods], ["pix", "credit_card"]);
  assert.equal(repo.allIntentsForTests().length, 1, "uma única intenção bruta");
  assert.equal(repo.allRefsForTests().length, 1, "uma única referência");
  assert.equal(repo.outboxForTests().length, 1, "uma única linha de fila");
});

// ── T-F1-07 — dois atos singulares em meios distintos fecham soma e saldo (regressão) ────────────────────────
test("T-F1-07 · dois atos singulares em meios distintos fecham soma e saldo", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const who = chargeActor(tenantId);
  const removal = await seedRemoval(who, processId, "150.00");
  const service = createMemoryChargeService();
  const additional = await service.createManual(who, processId, { kind: "ADDITIONAL", quantity: "1", unit_amount: "40.00" });
  const accountId = await seedAccount(tenantId);

  const first = await service.settle(who, processId, settleBody(accountId, "150.00", { payment_method: "cash", charge_ids: [removal.id] }));
  const second = await service.settle(who, processId, settleBody(accountId, "40.00", { payment_method: "pix", charge_ids: [additional.id] }));

  assert.equal(first.receipt.amount, "150.00");
  assert.equal(second.receipt.amount, "40.00");
  assert.notEqual(first.receipt.titleId, second.receipt.titleId, "um título por ato");
  assert.equal(await entriesCount(tenantId), 2, "dois recebimentos, dois atos");
  assert.equal(await titlesCount(tenantId), 2, "dois títulos, dois atos");
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 0, "saldo zerado: 150 + 40 = 190");
});

// ── T-F1-08 — contrato versionado e documentação registram as fronteiras ─────────────────────────────────────
test("T-F1-08 · contratos registram histórico, fronteiras e reasons versionados", () => {
  assert.equal(M03_CONTRACT_VERSION, "m03_access@2026-12-16.b-leg-m03-06a");
  for (const flow of ["015", "017"] as const) {
    const codes = M03_FLOW_CONTRACTS[flow].errorCodes;
    assert.ok(codes.includes("grouped_multimeans_historical_only"), `${flow} sem grouped`);
    assert.ok(codes.includes("hosted_checkout_required"), `${flow} sem hosted`);
  }
  const contracts = readFileSync(new URL("../API_CONTRACTS.md", import.meta.url), "utf8");
  assert.ok(contracts.includes("grouped_multimeans_historical_only"), "API sem o reason agrupado");
  assert.ok(contracts.includes("hosted_checkout_required"), "API sem o reason de checkout");
  assert.ok(contracts.includes("financeiro-031"), "API sem a nota de histórico");
  assert.ok(contracts.includes("checkout hospedado"), "API sem a semântica do checkout");
});

// ── T-F1-09 — cartão bruto vence agrupado em payload misto, nas duas superfícies ─────────────────────────────
test("T-F1-09 · cartão bruto vence agrupado em payload misto", async () => {
  // manual
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const who = chargeActor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);
  const service = createMemoryChargeService();
  const manual = await caught(() => service.settle(who, processId, settleBody(accountId, "150.00", { payments: [{ amount: "150.00" }], card_number: CARD_SENTINEL })));
  assert.equal(manual.statusCode, 422);
  assert.equal(manual.reason, "hosted_checkout_required", "cartão vence agrupado no manual");
  assert.equal(await entriesCount(tenantId), 0);
  assert.equal(await titlesCount(tenantId), 0);
  assert.equal(manual.serialized.includes(CARD_SENTINEL), false);

  // on-line
  const repo = fakeRepo();
  const online = new ImpoundPaymentService(repo, orgPort(), OPEN, undefined, ORGANIZATION_SCOPE_READER, ORG_PROCESS);
  const r = await caught(() => online.create(onlineActor(randomUUID()), randomUUID(), { payerName: "Maria", payerDocument: CPF, parts: [], card: { number: CARD_SENTINEL } }));
  assert.equal(r.statusCode, 422);
  assert.equal(r.reason, "hosted_checkout_required", "cartão vence agrupado no on-line");
  assert.equal(repo.allIntentsForTests().length, 0);
  assert.equal(repo.allRefsForTests().length, 0);
  assert.equal(repo.outboxForTests().length, 0);
  assert.equal(r.serialized.includes(CARD_SENTINEL), false);
});

// ── T-F1-10 — presença não depende de truthiness ─────────────────────────────────────────────────────────────
test("T-F1-10 · presença não depende de truthiness", async () => {
  for (const value of ["", undefined, null, false, 0]) {
    assert.equal(detectM03PaymentBoundaryViolation({ payments: value }), "grouped_multimeans_historical_only", `payments=${String(value)}`);
    assert.equal(detectM03PaymentBoundaryViolation({ card_number: value }), "hosted_checkout_required", `card_number=${String(value)}`);
  }
  // via parser on-line real: `split` presente com string vazia continua recusado (não cai em unknown_field nem passa)
  const r = await caught(async () => parseCreateIntentBody({ payerName: "Maria", payerDocument: CPF, split: "" }));
  assert.equal(r.statusCode, 422);
  assert.equal(r.reason, "grouped_multimeans_historical_only");
});

// ── T-F1-11 — ato singular divergente não cria troco automático (regressão) ──────────────────────────────────
test("T-F1-11 · ato singular divergente não cria troco automático", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const who = chargeActor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);
  const service = createMemoryChargeService();

  assert.equal((await caught(() => service.settle(who, processId, settleBody(accountId, "10.00")))).reason, "amount_mismatch", "abaixo do devido");
  assert.equal((await caught(() => service.settle(who, processId, settleBody(accountId, "999.00")))).reason, "amount_mismatch", "acima do devido");
  assert.equal(await entriesCount(tenantId), 0, "divergência não grava recebimento (sem troco)");
  assert.equal(await titlesCount(tenantId), 0, "divergência não grava título");
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 15000, "o devido não mudou");

  // o ato exato segue aceito
  const ok = await service.settle(who, processId, settleBody(accountId, "150.00"));
  assert.equal(ok.receipt.amount, "150.00");
  assert.equal((await service.getSettleableDueCents(tenantId, processId))?.dueCents, 0);
});

// ── T-F1-03/05 (HTTP) — a resposta real da rota manual não ecoa o cartão ─────────────────────────────────────
function routeHeaders(role: string, tenantId: string, userId: string): Record<string, string> {
  return { "x-tenant-id": tenantId, "x-user-id": userId, "x-role": role, "x-screen-path": "/patios/liberacoes", "content-type": "application/json" };
}
async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}
test("T-F1-03/HTTP · a porta de quitação responde 422 hosted e não ecoa o cartão no corpo", async () => {
  resetAll();
  const tenantId = randomUUID();
  const userId = randomUUID();
  const processId = await openProcess(tenantId);
  await seedRemoval(chargeActor(tenantId, userId), processId, "150.00");
  const accountId = await seedAccount(tenantId);
  const body = JSON.stringify(settleBody(accountId, "150.00", { card_number: CARD_SENTINEL, cvv: CVV_SENTINEL }));

  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter());
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    const address = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${address.port}/api/v1/impound-processes/${processId}/charges/settle`, {
      method: "POST",
      headers: { ...routeHeaders("manager", tenantId, userId), connection: "close" },
      body,
    });
    assert.equal(response.status, 422);
    const text = await response.text();
    assert.equal((JSON.parse(text) as { error?: { reason?: string } }).error?.reason, "hosted_checkout_required");
    assert.equal(text.includes(CARD_SENTINEL), false, "o corpo da resposta não ecoa o PAN");
    assert.equal(text.includes(CVV_SENTINEL), false, "o corpo da resposta não ecoa o CVV");
    assert.equal(await entriesCount(tenantId), 0, "a rota não gravou recebimento");
  } finally {
    await closeServer(server);
  }
});

// ══ EMENDA EM-PR893-J893CX01-R3 — T-F1-30..39 ═══════════════════════════════════════════════════════════════
// Camada A: RECUSA por NOME/ESTRUTURA (recursiva, caixa-insensível, array, idioma) + allowlist manual.
// Camada B: MÁSCARA de PAN por FORMA em texto livre (note/payerName) — NÃO recusa; só os 4 últimos ficam.
const PAN16 = "4111111111111111"; // Luhn-válido (Visa de teste)
const PAN16_B = "4539578763621486"; // Luhn-válido
const CNPJ_LUHN = "10000000002350"; // 14 díg., Luhn-válido e CNPJ legítimo citável no note
const PHONE_LUHN = "+55 11 99876-5003"; // 13 díg. após separadores, Luhn-válido
const PROCESSO_CNJ = "0001234-55.2020.8.26.0100"; // número CNJ (20 díg.)
function digitsOf(value: string): string {
  return value.replace(/\D/g, "");
}
function reconBody(note: string): Record<string, unknown> {
  return { amount: "0.00", note, client_action_id: randomUUID() };
}

// ── T-F1-30 — detector recusa cartão por nome em qualquer profundidade, caixa, idioma e array ────────────────
test("T-F1-30 · detector recusa cartao por nome em qualquer profundidade caixa idioma e array", () => {
  const cases: Record<string, unknown>[] = [
    { creditCard: { number: CARD_SENTINEL, cvv: CVV_SENTINEL } },
    { CVV: CVV_SENTINEL },
    { CardNumber: CARD_SENTINEL },
    { cartao: { numero: CARD_SENTINEL } },
    { cards: [{ number: CARD_SENTINEL, cvv: CVV_SENTINEL }] },
    { tokens: [{ pan: CARD_SENTINEL }] },
    { metadata: { cardNumber: CARD_SENTINEL } },
    { note: { pan: CARD_SENTINEL } },
    { securityCode: CVV_SENTINEL },
  ];
  for (const body of cases) {
    assert.equal(detectM03PaymentBoundaryViolation(body), "hosted_checkout_required", JSON.stringify(Object.keys(body)));
  }
});

// ── T-F1-31 — detector recusa agrupado por nome inteiro e mantém methods fora ─────────────────────────────────
test("T-F1-31 · detector recusa agrupado por nome inteiro e mantem methods fora", () => {
  for (const field of GROUPED_FIELDS) {
    assert.equal(detectM03PaymentBoundaryViolation({ [field]: [{ m: "x" }] }), "grouped_multimeans_historical_only", `topo ${field}`);
  }
  // agrupado aninhado (head só enxerga o topo → vermelho de produto)
  assert.equal(detectM03PaymentBoundaryViolation({ outer: { split: [] } }), "grouped_multimeans_historical_only", "split aninhado");
  assert.equal(detectM03PaymentBoundaryViolation({ wrap: [{ installments: 3 }] }), "grouped_multimeans_historical_only", "installments em array");
  // methods e payment_method NÃO são agrupado
  assert.equal(detectM03PaymentBoundaryViolation({ methods: ["pix", "credit_card"] }), undefined, "methods fora");
  assert.equal(detectM03PaymentBoundaryViolation({ payment_method: "cash" }), undefined, "payment_method singular");
});

// ── T-F1-32 — máscara aplica a PAN em texto livre com separadores comuns e PAN + validade ─────────────────────
test("T-F1-32 · mascara aplica a PAN em texto livre com separadores comuns e PAN mais validade", async () => {
  const variantes = [
    "4111 1111 1111 1111",
    "4111.1111.1111.1111",
    "4111-1111-1111-1111",
    "4111/1111/1111/1111",
    "4111:1111:1111:1111",
    "Cartao 4111 1111 1111 1111 do cliente",
    "4111 1111 1111 1111 12/29",
    "pague no\n4111111111111111\nobrigado",
  ];
  for (const note of variantes) {
    const r = await caught(async () => parseSettlementBody(reconBody(note)));
    assert.equal(r.serialized, "<resolved>", `não recusa: ${note}`);
    const parsed = parseSettlementBody(reconBody(note));
    assert.equal(parsed.kind, "reconciliation", note);
    const stored = parsed.note ?? "";
    assert.ok(stored.includes("*"), `tem máscara: ${note} -> ${stored}`);
    assert.equal(digitsOf(stored).includes("411111111111"), false, `sem o prefixo do PAN: ${note} -> ${stored}`);
    assert.ok(stored.includes("1111"), `mantém os 4 últimos: ${note} -> ${stored}`);
    assert.equal(stored.includes(PAN16), false, `sem o PAN contíguo: ${note} -> ${stored}`);
  }
});

// ── T-F1-33 — máscara não recusa CNPJ nem telefone e preserva legítimos curtos ────────────────────────────────
test("T-F1-33 · mascara nao recusa nem altera CNPJ, telefone e processo, e preserva legitimos curtos", () => {
  // Passar no verificador não basta: sem prefixo de bandeira, ou com formato próprio, o dado sai idêntico.
  for (const note of [CNPJ_LUHN, PHONE_LUHN, PROCESSO_CNJ]) {
    const parsed = parseSettlementBody(reconBody(note));
    assert.equal(parsed.kind, "reconciliation", `aceita ${note}`);
    assert.equal(parsed.note, note, `inalterado: ${note} -> ${parsed.note}`);
  }
  for (const note of ["150.00", "2026-12-14", "R$ 1.234.567,89", "14/12/2026 23:59:59", "550e8400-e29b-41d4-a716-446655440000"]) {
    const parsed = parseSettlementBody(reconBody(note));
    assert.equal(parsed.note, note, `inalterado: ${note} -> ${parsed.note}`);
  }
});

// ── T-F1-34 — quitação manual com cartão aninhado recusa 422 antes de qualquer escrita ────────────────────────
test("T-F1-34 · quitacao manual com cartao aninhado recusa 422 antes de qualquer escrita", async () => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const who = chargeActor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);
  const service = createMemoryChargeService();
  const r = await caught(() => service.settle(who, processId, settleBody(accountId, "150.00", { creditCard: { number: CARD_SENTINEL, cvv: CVV_SENTINEL } })));
  assert.equal(r.statusCode, 422);
  assert.equal(r.reason, "hosted_checkout_required");
  assert.equal(await entriesCount(tenantId), 0, "sem recebimento");
  assert.equal(await titlesCount(tenantId), 0, "sem título");
  assert.equal(r.serialized.includes(CARD_SENTINEL), false, "não ecoa o PAN");
  assert.equal(r.serialized.includes(CVV_SENTINEL), false, "não ecoa o CVV");
});

// ── T-F1-35 — quitação manual recusa chave de topo desconhecida e aceita as 7 legítimas ───────────────────────
test("T-F1-35 · quitacao manual recusa chave de topo desconhecida e aceita as 7 legitimas", async () => {
  // chave estranha → 400 unknown_field, zero escrita
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const who = chargeActor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const accountId = await seedAccount(tenantId);
  const service = createMemoryChargeService();
  const r = await caught(() => service.settle(who, processId, settleBody(accountId, "150.00", { foo: 1 })));
  assert.equal(r.statusCode, 400);
  assert.equal(r.reason, "unknown_field");
  assert.equal(await entriesCount(tenantId), 0, "chave estranha não grava recebimento");
  assert.equal(await titlesCount(tenantId), 0, "chave estranha não grava título");
  // 7 chaves legítimas em snake e em camel → parse sem unknown_field
  const snake = parseSettlementBody({
    client_action_id: randomUUID(), amount: "150.00", account_id: randomUUID(),
    payment_method: "cash", occurred_at: "2026-12-14", note: "balcão", charge_ids: [randomUUID()],
  });
  assert.equal(snake.kind, "settlement");
  const camel = parseSettlementBody({
    clientActionId: randomUUID(), amount: "150.00", accountId: randomUUID(),
    paymentMethod: "cash", occurredAt: "2026-12-14", settlementNote: "balcão", chargeIds: [randomUUID()],
  });
  assert.equal(camel.kind, "settlement");
  // reconciliação 0,00 segue aceita
  assert.equal(parseSettlementBody({ amount: "0.00", client_action_id: randomUUID() }).kind, "reconciliation");
});

// ── T-F1-36 — quitação manual com PAN em note aceita e grava mascarado ────────────────────────────────────────
test("T-F1-36 · quitacao manual com PAN em note aceita e grava mascarado", () => {
  for (const note of [PAN16, "4111 1111 1111 1111", "4111.1111.1111.1111", "4111 1111 1111 1111 12/29"]) {
    const parsed = parseSettlementBody(reconBody(note));
    assert.equal(parsed.kind, "reconciliation", `aceita: ${note}`);
    assert.ok((parsed.note ?? "").includes("*"), `mascarado: ${note} -> ${parsed.note}`);
    assert.equal((parsed.note ?? "").includes(PAN16), false, `sem PAN contíguo: ${note} -> ${parsed.note}`);
    assert.equal(digitsOf(parsed.note ?? "").includes("411111111111"), false, `sem prefixo: ${note}`);
  }
});

// ── T-F1-37 — quitação manual aceita CNPJ e telefone legítimos em note sem recusar ────────────────────────────
test("T-F1-37 · quitacao manual aceita CNPJ e telefone legitimos em note sem recusar", async () => {
  for (const note of [CNPJ_LUHN, PHONE_LUHN, PROCESSO_CNJ]) {
    const r = await caught(async () => parseSettlementBody(reconBody(note)));
    assert.equal(r.serialized, "<resolved>", `nunca 422: ${note}`);
    const parsed = parseSettlementBody(reconBody(note));
    assert.equal(parsed.kind, "reconciliation", note);
    assert.equal((parsed.note ?? "").includes(PAN16), false, `PAN ausente: ${note}`);
  }
});

// ── T-F1-38 — cobrança on-line mascara PAN em payerName sem recusar e aceita documento ────────────────────────
test("T-F1-38 · cobranca on-line mascara PAN em payerName sem recusar e aceita documento", () => {
  for (const name of [PAN16, PAN16_B, "4111 1111 1111 1111"]) {
    const masked = parsePayerName(name);
    assert.ok(masked.includes("*"), `payerName mascarado: ${name} -> ${masked}`);
    assert.equal(masked.includes(PAN16), false, `sem PAN contíguo: ${name} -> ${masked}`);
    assert.equal(digitsOf(masked).includes("411111111111"), false, `sem prefixo: ${name}`);
  }
  // nome legítimo intacto; documento CPF/CNPJ legítimo passa
  assert.equal(parsePayerName("Maria da Silva"), "Maria da Silva");
  const intent = parseCreateIntentBody({ payerName: PAN16, payerDocument: CPF, methods: ["pix"] });
  assert.ok(intent.payerName.includes("*"), "intenção criada com payerName mascarado");
  assert.equal(intent.payerDocument, digitsOf(CPF));
});

// ── T-F1-39 — cobrança on-line recusa cartão por nome e split como agrupado ───────────────────────────────────
test("T-F1-39 · cobranca on-line recusa cartao por nome e split como agrupado", async () => {
  const hosted = await caught(async () => parseCreateIntentBody({ payerName: "Maria", payerDocument: CPF, metadata: { cvv: CVV_SENTINEL } }));
  assert.equal(hosted.statusCode, 422);
  assert.equal(hosted.reason, "hosted_checkout_required");
  const grouped = await caught(async () => parseCreateIntentBody({ payerName: "Maria", payerDocument: CPF, split: [] }));
  assert.equal(grouped.statusCode, 422);
  assert.equal(grouped.reason, "grouped_multimeans_historical_only");
  // legítimo passa
  const ok = parseCreateIntentBody({ payerName: "Maria da Silva", payerDocument: CPF, methods: ["pix", "credit_card"] });
  assert.deepEqual([...ok.methods], ["pix", "credit_card"]);
});
