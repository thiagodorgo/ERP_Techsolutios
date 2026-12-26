// B-SEG-FINANCEIRO-PATIO (§4.1) — a regra única de pátio do dinheiro, sem banco.
import assert from "node:assert/strict";
import test from "node:test";

import type { EffectiveUserAccessScope } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import type { FinancialYardAccess } from "../src/modules/financial-entries/financial-entry.repository.js";
import {
  accountReachFromYards,
  canReachAccount,
  canSeeFinancialRow,
  financialYardSlice,
  NO_FINANCIAL_REACH,
  resolveMoneyYard,
} from "../src/modules/financial-entries/financial-yard-scope.js";
import { RlsPrismaFinancialYardAccess } from "../src/modules/financial-entries/financial-entry-prisma.repository.js";
import { createFinancialUowContextForTx } from "../src/modules/financial-uow/financial-uow-prisma.js";
import { InMemoryChequeRepository } from "../src/modules/cheques/cheque.repository.js";
import { InMemoryFinancialTitleRepository } from "../src/modules/financial-titles/financial-title.repository.js";
import { readRequestedYard } from "../src/modules/financial-titles/financial-title.service.js";

const [P1, P2, FILIAL] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333"] as const;
const scope = (yardIds: readonly string[], extra: Partial<EffectiveUserAccessScope> = {}): EffectiveUserAccessScope => ({
  ...NO_FINANCIAL_REACH, yardIds: new Set(yardIds), ...extra,
});

test("a regra única: pátio gravado, sem pátio, sem concessão, filial e organização", () => {
  const org = scope([], { organizationWide: true });
  assert.deepEqual([P1, P2, undefined, null].map((yard) => canSeeFinancialRow(scope([P1]), yard)), [true, false, false, false]);
  assert.deepEqual([P1, undefined].map((yard) => canSeeFinancialRow(org, yard)), [true, true]);
  assert.deepEqual([P1, undefined].map((yard) => canSeeFinancialRow(NO_FINANCIAL_REACH, yard)), [false, false]);
  // Filial, equipe e autoridade não ampliam o dinheiro: a filial conta só pelos pátios que o leitor do alcance já soma.
  assert.equal(canSeeFinancialRow(scope([], { branchIds: new Set([FILIAL]), teamIds: new Set([P1]), authorityIds: new Set([P1]) }), P1), false);
  assert.equal(canSeeFinancialRow(undefined, undefined), true, "memória, sem recorte");

  assert.deepEqual(financialYardSlice(scope([P1])), { yardIds: [P1] });
  assert.deepEqual(financialYardSlice(NO_FINANCIAL_REACH), { yardIds: [] }, "sem concessão é lista vazia, nunca ausência de filtro");
  assert.deepEqual([financialYardSlice(org), financialYardSlice(undefined)], [{}, {}]);

  assert.deepEqual([[P1, P2], [P2], []].map((yards) => canReachAccount(scope([P1]), yards)), [true, false, false]);
  assert.equal(canReachAccount(org, []), true);
});

test("alcance da conta considera vínculos e todos os lançamentos ativos", () => {
  const links = [{ account_id: "a", yard_id: P1 }, { account_id: "b", yard_id: P1 }, { account_id: "b", yard_id: P2 }];
  const entradas = [{ account_id: "a", yard_id: P2 }];
  let reach = accountReachFromYards(links, entradas, new Set([P1]));
  assert.deepEqual([...reach.reachable].sort(), ["a", "b"]);
  assert.deepEqual([...reach.consolidated], []);
  reach = accountReachFromYards(links, entradas, new Set([P1, P2]));
  assert.deepEqual([...reach.consolidated].sort(), ["a", "b"]);
  reach = accountReachFromYards(links, [{ account_id: "a", yard_id: null }], new Set([P1, P2]));
  assert.deepEqual([...reach.consolidated], ["b"]);
});

test("lista vazia não casa nada nos repositórios", async () => {
  const base = { tenantId: P1, currency: "BRL", amount: 10, yardId: P1 };
  const cheques = new InMemoryChequeRepository();
  await cheques.create({ ...base, accountId: P2, direction: "received", chequeNumber: "1", bank: "001" });
  const titles = new InMemoryFinancialTitleRepository();
  await titles.create({ ...base, direction: "payable", partyType: "other", partyName: "X", issueDate: new Date(), dueDate: new Date(), status: "open", competencia: "2026-12" });
  const query = { tenantId: P1, includeDeleted: true, limit: 10, offset: 0 };
  for (const repository of [cheques, titles]) {
    const totals = [];
    for (const yardIds of [undefined, [P1], [P2], []]) totals.push((await repository.list({ ...query, yardIds })).total);
    assert.deepEqual(totals, [1, 1, 0, 0]);
  }
});

test("o pátio do dinheiro novo: pedido, único da conta, ou recusa", async () => {
  const access = (reach: EffectiveUserAccessScope, linked: readonly string[]): FinancialYardAccess => ({
    resolveScope: async () => reach,
    assertUsable: async (_actor, yardId) => {
      if (!canSeeFinancialRow(reach, yardId)) throw Object.assign(new Error("404"), { reason: "yard_not_found" });
    },
    linkedYardIds: async () => linked,
    involvedYardIds: async () => linked,
  });
  const who = { tenantId: P1, userId: P1 };
  const org = scope([], { organizationWide: true });
  assert.equal(await resolveMoneyYard(access(scope([P1]), [P1]), who, P1, undefined), P1);
  assert.equal(await resolveMoneyYard(access(scope([P1]), [P1, P2]), who, P1, P1.toUpperCase()), P1);
  assert.equal(await resolveMoneyYard(access(org, []), who, P1, undefined), undefined, "conta sem pátio, organização");
  await assert.rejects(() => resolveMoneyYard(access(org, [P1, P2]), who, P1, undefined), { statusCode: 400, reason: "yard_id_required" });
  await assert.rejects(() => resolveMoneyYard(access(scope([P1]), []), who, P1, undefined), { statusCode: 400, reason: "yard_id_required" });
  await assert.rejects(() => resolveMoneyYard(access(scope([P1]), [P1, P2]), who, P1, P2), { reason: "yard_not_found" });
  await assert.rejects(() => resolveMoneyYard(access(org, [P1]), who, P1, P2), { statusCode: 422, reason: "account_not_linked_to_yard" });
});

test("id de usuário fora do formato não alcança nada e não vai ao banco", async () => {
  const semBanco = new Proxy({}, { get: (_alvo, nome) => assert.fail(`foi ao banco: ${String(nome)}`) }) as never;
  assert.equal(await new RlsPrismaFinancialYardAccess(semBanco).resolveScope({ tenantId: P1, userId: "usr_000001" }), NO_FINANCIAL_REACH);
  assert.equal(await createFinancialUowContextForTx(semBanco, P1).lockActorYardScope("usr_000001"), NO_FINANCIAL_REACH);
});

test("pátio ausente, nulo e escrito são três pedidos diferentes", () => {
  assert.deepEqual([{}, { yard_id: null }, { yardId: null }, { yard_id: P1.toUpperCase() }, { yardId: P2 }].map(readRequestedYard), [undefined, null, null, P1, P2]);
  assert.throws(() => readRequestedYard({ yard_id: "x" }), { statusCode: 400 });
});
