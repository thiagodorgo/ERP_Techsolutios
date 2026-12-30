import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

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
import { placeProcessInTenantYard, setTenantYardAccountIfEmpty } from "./helpers/grv-patio-conta-fixture.js";

import { blocksSettlement, observeCutover } from "../src/modules/legacy-import/cutover-write-gate.js";
import { getMemoryManualSettlementStoreForTests } from "../src/modules/charging/charge.repository.js";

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

test("T-10B-EST-W: balcão recusa antes das escritas e aceita após abertura", async (t) => {
  resetAll();
  const tenantId = randomUUID();
  const processId = await openProcess(tenantId);
  const service = createMemoryChargeService();
  const who = actor(tenantId);
  await seedRemoval(who, processId, "150.00");
  const body = settleBody(await seedAccount(tenantId), "150.00");
  const repo = getMemoryChargeRepositoryForTests();
  const snapshot = async () => ({
    charges: await repo.listCharges({ tenantId, processId }),
    entries: await listEntries(tenantId),
    titles: (await getMemoryFinancialTitleRepositoryForTests().list({ tenantId, includeDeleted: false, limit: 100, offset: 0 })).items,
  });
  const before = await snapshot();
  const daily = t.mock.method(service, "accrueProcess");
  let phase = "BEFORE_OPEN";
  let mode = "FROZEN_FOR_LOAD";
  t.mock.method(repo, "observeManualCutover", async (tenant: string) => {
    assert.equal(tenant, tenantId);
    return blocksSettlement({ phase, operational_mode: mode });
  });
  await assert.rejects(service.settle(who, processId, body), { reason: "cutover_in_progress" });
  assert.equal(daily.mock.callCount(), 0);
  assert.equal(await getMemoryManualSettlementStoreForTests().findByAction(tenantId, who.userId, String(body.client_action_id)), undefined);
  assert.deepEqual(await snapshot(), before);
  phase = "AFTER_OPEN";
  mode = "OPEN";
  const result = await service.settle(who, processId, body);
  assert.ok(result && result.kind === "settlement");
  assert.equal(result.replayed, false);
  assert.equal(result.receipt.amount, "150.00");
  assert.equal((await listEntries(tenantId)).length, 1);
});

test("T-10B-EST-W: modo governa a escrita inclusive na volta fechada após abertura", () => {
  assert.equal(blocksSettlement(null), false);
  const cases = [
    ["PRE_FREEZE", "BEFORE_OPEN", false],
    ["PREPARING", "BEFORE_OPEN", false],
    ["PREPARING", "AFTER_OPEN", true],
    ["FROZEN_FOR_LOAD", "BEFORE_OPEN", true],
    ["OPEN", "AFTER_OPEN", false],
    ["FROZEN_FOR_ROLLBACK", "BEFORE_OPEN", true],
    ["FROZEN_FOR_ROLLBACK", "AFTER_OPEN", true],
    ["OPEN", "BEFORE_OPEN", true],
    ["PRE_FREEZE", "AFTER_OPEN", true],
    ["UNKNOWN", "AFTER_OPEN", true],
  ] as const;
  for (const [operational_mode, phase, blocked] of cases) {
    assert.equal(blocksSettlement({ operational_mode, phase }), blocked, `${operational_mode}/${phase}`);
  }
});

test("T-10B-EST-W: leitura simples depois da trava na mesma unidade, erro propagado", async () => {
  const calls: string[] = [];
  const failure = new Error("leitura interrompida");
  const tx = {
    async $executeRaw(sql: TemplateStringsArray, key: string) {
      assert.match(sql.join(""), /pg_advisory_xact_lock_shared/);
      assert.equal(key, "legacy_cutover:org-a");
      calls.push("shared");
    },
    async $queryRaw(sql: TemplateStringsArray, tenant: string) {
      assert.match(sql.join("?"), /WHERE tenant_id = \?::uuid AND is_current/);
      assert.equal(tenant, "ORG-A");
      calls.push("read");
      throw failure;
    },
  };
  await assert.rejects(observeCutover(tx as unknown as Parameters<typeof observeCutover>[0], "ORG-A"), (err) => err === failure);
  assert.deepEqual(calls, ["shared", "read"]);
});
