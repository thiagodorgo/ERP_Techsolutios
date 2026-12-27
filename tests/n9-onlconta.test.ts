import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { Prisma } from "@prisma/client";

import { InMemoryFinancialAccountRepository } from "../src/modules/financial-accounts/financial-account.repository.js";
import { InMemoryImpoundPaymentRepository } from "../src/modules/impound-payments/impound-payment.repository.js";
import { ImpoundPaymentService, ORGANIZATION_SCOPE_READER } from "../src/modules/impound-payments/impound-payment.service.js";
import { PAYMENT_METHODS } from "../src/modules/impound-payments/impound-payment.types.js";
import { RlsPrismaYardRepository } from "../src/modules/yard/yard-prisma.repository.js";
import { InMemoryYardRepository } from "../src/modules/yard/yard.repository.js";
import { YardService } from "../src/modules/yard/yard.service.js";

const incomplete = { statusCode: 422, code: "YARD_INCOMPLETE", reason: "yard_incomplete" };
const actorForTest = () => ({ tenantId: randomUUID(), userId: randomUUID(), roles: [], permissions: [] });
const yardInput = { name: "Pátio", address: "Rua de teste, 1", timezone: "America/Sao_Paulo" };

test("N9-T1a · pátio ativo não perde a conta", async () => {
  const actor = actorForTest();
  const repository = new InMemoryYardRepository();
  const service = new YardService(repository);
  const accountId = randomUUID();
  const yard = await repository.createYard({ ...yardInput, tenantId: actor.tenantId, financialAccountId: accountId });

  await assert.rejects(service.update(actor, yard.id, { financial_account_id: null }), incomplete);
  assert.equal((await service.get(actor, yard.id)).financialAccountId, accountId);
});

test("N9-T1b · pátio inativo sem conta só reativa com conta", async () => {
  const actor = actorForTest();
  const repository = new InMemoryYardRepository();
  const service = new YardService(repository);
  const yard = await repository.createYard({ ...yardInput, tenantId: actor.tenantId, active: false });

  await assert.rejects(service.update(actor, yard.id, { active: true }), incomplete);
  assert.equal((await service.get(actor, yard.id)).active, false);
  const accountId = randomUUID();
  const updated = await service.update(actor, yard.id, { active: true, financialAccountId: accountId });
  assert.equal(updated.active, true);
  assert.equal(updated.financialAccountId, accountId);
});

test("N9-T1c · pátio ativo legado sem conta admite edição de outros campos", async () => {
  const actor = actorForTest();
  const repository = new InMemoryYardRepository();
  const service = new YardService(repository);
  const yard = await repository.createYard({ ...yardInput, tenantId: actor.tenantId });

  const updated = await service.update(actor, yard.id, { name: "Pátio legado" });
  assert.equal(updated.name, "Pátio legado");
  assert.equal(updated.active, true);
  assert.equal(updated.financialAccountId, undefined);
});

function paymentFixture() {
  const actor = actorForTest();
  const processId = randomUUID();
  const accounts = new InMemoryFinancialAccountRepository();
  const yards: InMemoryYardRepository = new InMemoryYardRepository((tenantId, yardId) => payments.hasOutstandingForYard(tenantId, yardId));
  const state = { processStatus: "RELEASE_IN_PROGRESS", activeReleaseKind: "STANDARD" as const, yardId: undefined as string | undefined };
  const payments: InMemoryImpoundPaymentRepository = new InMemoryImpoundPaymentRepository({
    processState: async (tenantId, id) => tenantId === actor.tenantId && id === processId ? state : undefined,
    settleableDue: async () => ({ dueCents: 1_000, currency: "BRL", overAccruedUnreconciled: false }),
    findYardAccount: async (tenantId, yardId) => {
      const yard = await yards.findYardById(tenantId, yardId);
      return yard?.financialAccountId ? accounts.findById(tenantId, yard.financialAccountId) : undefined;
    },
  });
  const connectionId = randomUUID();
  const service = new ImpoundPaymentService(
    payments,
    { resolve: async (tenantId) => ({
      ok: true, account: { scope: "organization", connectionId, ownerTenantId: tenantId },
      provider: "stripe", methods: PAYMENT_METHODS,
    }) },
    { isEnabled: async () => true },
    undefined,
    ORGANIZATION_SCOPE_READER,
    { get: async () => ({}) },
  );
  const createPayment = (clientActionId?: string) => service.create(actor, processId, {
    payerName: "Pessoa Teste", payerDocument: "529.982.247-25", ...(clientActionId ? { clientActionId } : {}),
  });
  const createAccount = (overrides: { currency?: string; status?: string; isActive?: boolean } = {}) => accounts.create({
    tenantId: actor.tenantId, name: "Conta de teste", kind: "cash", currency: "BRL", openingBalance: 0, status: "active", ...overrides,
  });
  return { actor, yards, state, payments, accounts, createPayment, createAccount };
}

for (const scenario of ["pending", "settled com saldo retido", "settled sem saldo retido"] as const) {
  test(`N9-T2 · pátio inativo com pagamento ${scenario}`, async () => {
    const { actor, yards, state, payments, createPayment, createAccount } = paymentFixture();
    const account = await createAccount();
    const yard = await yards.createYard({ ...yardInput, tenantId: actor.tenantId, active: false, financialAccountId: account.id });
    state.yardId = yard.id;
    const intent = await createPayment();
    if (scenario !== "pending") {
      const heldCents = scenario === "settled com saldo retido" ? 100 : 0;
      payments.seedIntentForTests({
        ...intent, status: "settled", appliedCents: 1_000, paidCents: 1_000 + heldCents, heldCents,
        heldReason: heldCents ? "overpayment" : undefined,
      });
    }
    const service = new YardService(yards);
    const remove = () => service.update(actor, yard.id, { financial_account_id: null });
    if (scenario === "settled sem saldo retido") {
      assert.equal((await remove()).financialAccountId, undefined);
    } else {
      await assert.rejects(remove, { statusCode: 409, code: "YARD_ACCOUNT_IN_USE", reason: "yard_account_in_use" });
      assert.equal((await service.get(actor, yard.id)).financialAccountId, account.id);
    }
  });
}

for (const scenario of ["sem vínculo", "conta inexistente", "inativa", "status inativo", "outra moeda", "ativa em BRL"] as const) {
  test(`N9-T3 · criação do pagamento com pátio: ${scenario}`, async () => {
    const { actor, yards, state, payments, createPayment, createAccount } = paymentFixture();
    let financialAccountId: string | undefined;
    if (scenario === "conta inexistente") financialAccountId = randomUUID();
    else if (scenario !== "sem vínculo") {
      financialAccountId = (await createAccount({
        currency: scenario === "outra moeda" ? "USD" : "BRL",
        status: scenario === "status inativo" ? "inactive" : "active",
        isActive: scenario !== "inativa",
      })).id;
    }
    state.yardId = (await yards.createYard({ ...yardInput, tenantId: actor.tenantId, financialAccountId })).id;
    if (scenario === "ativa em BRL") {
      assert.equal((await createPayment()).status, "pending");
      assert.equal(payments.allIntentsForTests().length, 1);
      assert.equal(payments.allRefsForTests().length, 1);
      assert.equal(payments.outboxForTests().length, 1);
    } else {
      await assert.rejects(createPayment, {
        statusCode: 422, code: "ONLINE_PAYMENT_UNAVAILABLE", reason: "yard_account_missing",
        message: "A conta financeira do pátio precisa estar apta a receber pagamentos on-line.",
      });
      assert.deepEqual(payments.allIntentsForTests(), []);
      assert.deepEqual(payments.allRefsForTests(), []);
      assert.deepEqual(payments.outboxForTests(), []);
    }
  });
}

test("N9-T3 · replay devolve a cobrança existente mesmo com conta inativada", async () => {
  const { actor, yards, state, payments, accounts, createPayment, createAccount } = paymentFixture();
  const account = await createAccount();
  state.yardId = (await yards.createYard({ ...yardInput, tenantId: actor.tenantId, financialAccountId: account.id })).id;

  const intent = await createPayment("op-n9-replay");
  await accounts.softDelete(actor.tenantId, account.id);
  assert.equal((await createPayment("op-n9-replay")).id, intent.id);
  assert.equal(payments.outboxForTests().length, 1);
});

for (const [status, heldAmount] of [["pending", 0], ["settled", 100]] as const) {
  test(`N9-T2 SQL · pátio inativo protege intenção ${status} com retido ${heldAmount}`, async () => {
    const { tenantId, userId } = actorForTest();
    const yardId = randomUUID();
    const accountId = randomUUID();
    const tx = {
      $executeRaw: async () => 1,
      $queryRaw: async (parts: TemplateStringsArray) => {
        const sql = parts.join("?");
        if (sql.includes("FROM yards")) return [{ id: yardId, branch_id: null, active: false, financial_account_id: accountId }];
        if (sql.includes("FROM users")) return [{ id: userId }];
        if (sql.includes("FROM financial_accounts")) return [{ id: accountId }];
        throw new Error(`SQL inesperado: ${sql}`);
      },
      userAccessScope: { findMany: async () => [{ scope_type: "ORGANIZATION", branch_id: null, yard_id: null }] },
      user: { findFirst: async () => ({ branch_id: null }) },
      financialCashSession: { findFirst: async () => null },
      processCharge: { findFirst: async () => null },
      financialEntry: { findFirst: async () => null },
      impoundPaymentIntent: {
        findFirst: async ({ where }: Prisma.ImpoundPaymentIntentFindFirstArgs) => {
          assert.equal(where?.tenant_id, tenantId);
          assert.deepEqual(where?.process, { yard_id: yardId });
          const matches = where?.OR?.some((condition) => {
            if (condition.status && typeof condition.status === "object" && Array.isArray(condition.status.in)) {
              return condition.status.in.includes(status);
            }
            return heldAmount > 0 && typeof condition.held_amount === "object" && condition.held_amount.gt === 0;
          });
          return matches ? { id: randomUUID() } : null;
        },
      },
      yard: { updateManyAndReturn: async () => [] },
    };
    const repository = new RlsPrismaYardRepository({ $transaction: async (work: (client: typeof tx) => unknown) => work(tx) } as never);
    await assert.rejects(repository.updateYard({
      tenantId, yardId, financialAccountId: null, accountLink: { actorUserId: userId, confirmShared: false },
    }), { statusCode: 409, code: "YARD_ACCOUNT_IN_USE", reason: "yard_account_in_use" });
  });
}
