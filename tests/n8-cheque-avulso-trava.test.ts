import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { mock } from "node:test";

import { ChequeService, getMemoryChequeRepositoryForTests } from "../src/modules/cheques/cheque.service.js";
import type { Cheque, ChequeActorContext } from "../src/modules/cheques/cheque.types.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/index.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import type { FinancialYardAccess } from "../src/modules/financial-entries/financial-entry.repository.js";
import { NO_FINANCIAL_REACH } from "../src/modules/financial-entries/financial-yard-scope.js";
import { createDefaultFinancialUnitOfWork } from "../src/modules/financial-uow/financial-uow.js";
import type { FinancialUnitOfWork } from "../src/modules/financial-uow/financial-uow.js";

async function setup(options: {
  readonly status?: "deposited" | "cleared";
  readonly restricted?: boolean;
  readonly beforeUnit?: (cheque: Cheque, linked: Set<string>) => readonly Cheque[];
} = {}) {
  const tenantId = randomUUID();
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  const { id: accountId } = await accounts.create({
    tenantId, name: "Conta", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  const originalYard = randomUUID();
  const newYard = randomUUID();
  const linked = new Set([originalYard, newYard]);
  const scope = {
    ...NO_FINANCIAL_REACH,
    organizationWide: !options.restricted,
    yardIds: new Set([originalYard]),
  };
  const yardAccess: FinancialYardAccess = {
    async resolveScope() { return scope; },
    async assertUsable() {},
    async linkedYardIds() { return [...linked]; },
    async involvedYardIds() { return [...linked]; },
    async accountReach() { return { organizationWide: scope.organizationWide, reachable: new Set([accountId]), consolidated: new Set() }; },
  };

  const actor: ChequeActorContext = {
    tenantId, userId: randomUUID(), roles: ["finance"], permissions: ["financial_entries:create"],
  };
  const syncLinks = () => accounts.replaceLinkedYards({ tenantId, financialAccountId: accountId, yardIds: [...linked], actor });
  await syncLinks();
  const repository = getMemoryChequeRepositoryForTests();
  const registered = await repository.create({
    tenantId, accountId, yardId: originalYard, direction: "received",
    chequeNumber: "8001", bank: "Banco", amount: 125, currency: "BRL",
  });
  const cheque: Cheque = { ...registered, status: options.status ?? "deposited" };
  repository.restoreTenantForUow(tenantId, [cheque]);

  const transition = mock.fn(repository.transition.bind(repository));
  const uow = await createDefaultFinancialUnitOfWork();
  const intercepted: FinancialUnitOfWork = {
    async run(id, work) {
      if (options.beforeUnit) {
        repository.restoreTenantForUow(id, options.beforeUnit(cheque, linked));
        await syncLinks();
      }
      return uow.run(id, (ctx) => {
        const transitionInUnit = mock.method(ctx.cheques, "transition", ctx.cheques.transition);
        transition.mock.mockImplementation(transitionInUnit);
        return work({
          ...ctx,
          lockActorYardScope: async () => scope,
          cheques: { ...ctx.cheques, transition },
        });
      });
    },
  };
  const service = new ChequeService(repository, {
    async findAccount() { return { id: accountId, name: "Conta", currency: "BRL", isActive: true, openingBalance: 0 }; },
  }, async () => intercepted, undefined, yardAccess);

  return {
    actor, cheque, service, newYard, transition,
    current: () => repository.findById(tenantId, cheque.id),
    entries: () => getMemoryFinancialEntryRepositoryForTests().snapshotTenantForUow(tenantId),
  };
}

for (const operation of ["clear", "bounce"] as const) {
  test(`T-N8-PATIO-${operation}: grava no pátio relido quando o cheque muda durante a operação`, async () => {
    const newYard = randomUUID();
    const h = await setup({
      status: operation === "clear" ? "deposited" : "cleared",
      beforeUnit(cheque, linked) {
        linked.add(newYard);
        return [{ ...cheque, yardId: newYard }];
      },
    });

    const moved = operation === "clear"
      ? await h.service.clear(h.actor, h.cheque.id)
      : await h.service.bounce(h.actor, h.cheque.id, { reason: "sem fundos" });
    assert.equal(moved.yardId, newYard);
    const entries = h.entries();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].yardId, newYard);
    assert.equal(entries[0].id, operation === "clear" ? moved.clearedEntryId : moved.bounceEntryId);
  });
}

test("T-N8-ALCANCE: pátio relido fora do alcance retorna 404 antes da transição", async () => {
  const h = await setup({
    restricted: true,
    beforeUnit(cheque, linked) {
      const otherYard = [...linked].find((yardId) => yardId !== cheque.yardId);
      return [{ ...cheque, yardId: otherYard }];
    },
  });

  await assert.rejects(h.service.clear(h.actor, h.cheque.id), { statusCode: 404, reason: "cheque_not_found" });
  assert.equal(h.transition.mock.callCount(), 0);
  assert.equal((await h.current())?.status, "deposited");
  assert.equal(h.entries().length, 0);
});

for (const removed of ["ausente", "excluído"] as const) {
  test(`T-N8-REMOCAO-${removed}: cheque ${removed} durante a operação retorna 404 antes da transição`, async () => {
    const h = await setup({ beforeUnit: (cheque) => removed === "ausente" ? [] : [{ ...cheque, deletedAt: new Date() }] });

    await assert.rejects(h.service.clear(h.actor, h.cheque.id), { statusCode: 404, reason: "cheque_not_found" });
    assert.equal(h.transition.mock.callCount(), 0);
    assert.equal(h.entries().length, 0);
  });
}

test("T-N8-TITULO: vínculo adquirido durante a operação retorna 409 antes da transição", async () => {
  const titleId = randomUUID();
  const h = await setup({ beforeUnit: (cheque) => [{ ...cheque, titleId }] });

  await assert.rejects(h.service.clear(h.actor, h.cheque.id), { statusCode: 409, reason: "transition_conflict" });
  assert.equal(h.transition.mock.callCount(), 0);
  assert.equal((await h.current())?.titleId, titleId);
  assert.equal(h.entries().length, 0);
});

test("T-N8-CONTA: conta que deixou de servir ao pátio retorna 422 antes da transição", async () => {
  const h = await setup({
    beforeUnit(cheque, linked) {
      linked.delete(cheque.yardId!);
      return [cheque];
    },
  });

  await assert.rejects(h.service.clear(h.actor, h.cheque.id), { statusCode: 422, reason: "account_not_linked_to_yard" });
  assert.equal(h.transition.mock.callCount(), 0);
  assert.equal((await h.current())?.status, "deposited");
  assert.equal(h.entries().length, 0);
});

test("T-N8-NORMAL: compensação avulsa vincula exatamente um lançamento", async () => {
  const h = await setup();
  const cleared = await h.service.clear(h.actor, h.cheque.id);

  assert.equal(cleared.status, "cleared");
  assert.deepEqual(h.entries().map(({ id, yardId, amount }) => ({ id, yardId, amount })),
    [{ id: cleared.clearedEntryId, yardId: h.cheque.yardId, amount: 125 }]);
});
