import assert from "node:assert/strict";
import test, { mock } from "node:test";

import type { FinancialYardStampPrismaRepository } from "../src/modules/financial-yard-stamps/financial-yard-stamp-prisma.repository.js";
import { FinancialYardStampService } from "../src/modules/financial-yard-stamps/financial-yard-stamp.service.js";
import type { StampFamily } from "../src/modules/financial-yard-stamps/financial-yard-stamp.types.js";

const actor = { tenantId: "tenant", userId: "user" };

function certainFamily(index: number): StampFamily {
  const familyId = String(index).padStart(3, "0");
  return {
    familyId,
    yardId: "yard",
    unlinkedAccountId: null,
    origin: "manual_settlement",
    proof: {},
    items: [{ type: "title", recordId: familyId }, { type: "entry", recordId: "entry-" + familyId }],
    certain: true,
    reason: null,
    amountCents: 100,
    personId: null,
    accountId: "account",
    occurredAt: null,
  };
}

const oldAccount = {
  ...certainFamily(0),
  certain: false,
  unlinkedAccountId: "account",
  reason: "account_not_linked",
};
const undecided = {
  ...certainFamily(102),
  certain: false,
  yardId: null,
  reason: "process_without_yard",
};

async function draftFamilies(assembled: readonly StampFamily[]) {
  const tx = {
    $queryRaw: async (
      _sql: TemplateStringsArray,
      _titleTenant: string, titleIds: string[],
      _entryTenant: string, entryIds: string[],
    ) => [
      ...titleIds.map((record_id) => ({ type: "title", record_id, amount_cents: 100n })),
      ...entryIds.map((record_id) => ({ type: "entry", record_id, amount_cents: 125n })),
    ],
    userAccessScope: {
      findMany: async () => [{ id: "org", scope_type: "ORGANIZATION" }],
    },
  };
  let saved: readonly StampFamily[] | undefined;
  const repository = {
    withBudget: async (_tenantId: string, run: (transaction: typeof tx) => unknown) => run(tx),
    saveDraft: async (_tx: typeof tx, _actor: typeof actor, _mode: string, families: readonly StampFamily[]) => {
      saved = families;
      return "draft";
    },
  };
  const service = new FinancialYardStampService(repository as unknown as FinancialYardStampPrismaRepository);
  // A montagem já classifica e fecha as famílias. Exercita a seleção e sua gravação pelo serviço real.
  Object.defineProperty(service, "assembleFamilies", { value: async () => assembled });
  const draft = await service.createBatch(actor, { mode: "certain" });
  const withoutProjection = draft.families.map((family) => ({
    ...family,
    items: family.items.map(({ amountCents, ...item }) => {
      assert.equal(amountCents, item.type === "title" ? 100 : 125);
      return item;
    }),
  }));
  assert.deepEqual(saved, withoutProjection);
  return withoutProjection;
}

const certain = Array.from({ length: 101 }, (_, index) => certainFamily(index + 1));

test("T-CB-02 memória: zero certas e conta antiga só para decisão explícita", async () => {
  assert.deepEqual(await draftFamilies([]), []);
  assert.deepEqual(await draftFamilies([undecided, oldAccount]), [oldAccount]);
});

test("T-CB-02 memória: preserva as 100 famílias completas no limite", async () => {
  const atLimit = certain.slice(0, 100);
  assert.deepEqual(await draftFamilies(atLimit), atLimit);
});

test("T-CB-02 memória: de 101 certas escolhe as mesmas 100 completas nas duas ordens", async () => {
  const expected = certain.slice(0, 100);
  assert.deepEqual(await draftFamilies(certain), expected);
  assert.deepEqual(await draftFamilies([oldAccount, ...certain].reverse()), expected);
});

test("T-CB-02 memória: conta antiga ocupa a vaga depois das certas", async () => {
  const first = certain.slice(0, 99);
  assert.deepEqual(await draftFamilies([oldAccount, ...first]), [...first, oldAccount]);
});

test("T-CB-02 memória: rascunho com chave exige autor antes de consultar o reenvio", async () => {
  const tx = {
    userAccessScope: { findMany: async () => [{ id: "org", scope_type: "ORGANIZATION" }] },
  };
  const repository = {
    withBudget: mock.fn(async (_tenantId: string, run: (transaction: typeof tx) => unknown) => run(tx)),
    readDraftReplay: mock.fn(async () => ({ batchId: "replayed", mode: "certain", families: [] })),
    saveDraft: mock.fn(async () => "new"),
  };
  const service = new FinancialYardStampService(repository as unknown as FinancialYardStampPrismaRepository);
  const request = { mode: "certain", client_action_id: "reenvio-rascunho" };
  const caller = { tenantId: actor.tenantId, permissions: [] };

  await assert.rejects(service.createBatch({ ...caller, userId: "" }, request), {
    statusCode: 401, reason: "draft_actor_required",
  });
  assert.equal(repository.withBudget.mock.callCount(), 0);
  assert.equal(repository.readDraftReplay.mock.callCount(), 0);
  assert.equal(repository.saveDraft.mock.callCount(), 0);

  const result = await service.createBatch({ ...caller, userId: "d3d08d17-4649-4a4d-8af4-4f45b32bfa61" }, request);
  assert.equal(result.batchId, "replayed");
  assert.equal(repository.readDraftReplay.mock.callCount(), 1);
  assert.equal(repository.saveDraft.mock.callCount(), 0);
});
