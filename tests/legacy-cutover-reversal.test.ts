import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { env as processEnv } from "node:process";
import test from "node:test";
import express from "express";

import { deriveCompetencia } from "../src/config/business-time.js";
import {
  getMemoryManualSettlementStoreForTests,
  getMemorySettlementReversalStoreForTests,
} from "../src/modules/charging/charge.repository.js";
import { env } from "../src/config/env.js";
import { EnterpriseAuditLogService } from "../src/modules/core-saas/audit/audit-log.service.js";
import { createChargeRouter } from "../src/modules/charging/charge.routes.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryFinancialEntryRepositoryForTests } from "../src/modules/financial-entries/financial-entry.service.js";
import {
  getMemoryFinancialPeriodCloseRepositoryForTests,
  getMemoryFinancialTitleRepositoryForTests,
} from "../src/modules/financial-titles/financial-title.service.js";
import { getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { blocksSettlement } from "../src/modules/legacy-import/cutover-write-gate.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

test("T-10B-EST-REV: corte recusa estorno manual antes do período e da volta à vaga", async (t) => {
  const tenantId = randomUUID();
  const userId = randomUUID();
  const actor = { tenantId, userId, roles: ["manager" as const], permissions: [] };
  const now = new Date();
  const enteredAt = new Date(now.getTime() - 3_600_000);
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const process = await impound.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade",
    unidentifiedReason: "Veículo sintético", completedAt: enteredAt, actorId: userId,
  });
  const processId = process.id;
  impound.seedProcessForTests({ ...process, status: "ACTIVE_CUSTODY", enteredAt });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta de teste", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await setProcessYardAccount(tenantId, processId, account.id);
  const charges = getMemoryChargeRepositoryForTests();
  charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
  await charges.createManualCharge({
    tenantId, processId, kind: "REMOVAL", quantity: "1.00", unitAmount: "120.00", totalAmount: "120.00",
    currency: "BRL", actorId: userId, occurredAt: enteredAt,
  });
  const service = createMemoryChargeService();
  const settlement = await service.settle(actor, processId, {
    account_id: account.id, payment_method: "pix", amount: "120.00", client_action_id: randomUUID(),
  }, now);
  assert.equal(settlement.kind, "settlement");
  const { settlementId, titleId } = settlement.receipt;
  const yards = getMemoryYardRepositoryForTests();
  const inCustody = await impound.findProcessById(tenantId, processId);
  assert.ok(inCustody?.yardId);
  const spot = (await yards.listSpotsByYard({ tenantId, yardId: inCustody.yardId }))
    .find((item) => item.currentProcessId === processId);
  assert.ok(spot);
  await yards.vacate({ tenantId, spotId: spot.id, expectedProcessId: processId });
  impound.seedProcessForTests({
    ...inCustody, status: "RELEASED", frozenAt: now, billingEntryLockedAt: now, billingEnteredAt: enteredAt,
  });
  impound.seedReleaseForTests(processId, now);

  const app = express();
  app.use(express.json());
  app.use("/api/v1", createChargeRouter(async () => service, async () => "Operador de teste"));
  const server = app.listen(0, "127.0.0.1");
  t.after(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  await once(server, "listening");
  const body = { client_action_id: randomUUID(), reason: "Quitação lançada incorretamente", vehicle_location: "IN_YARD", spot_id: spot.id };
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/impound-processes/${processId}/settlement-receipt/${settlementId}/reverse`;
  const reverse = async () => {
    const mode = env.CORE_SAAS_PERSISTENCE;
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-tenant-id": tenantId, "x-user-id": userId, "x-role": "manager" },
        body: JSON.stringify(body),
      });
      return { status: response.status, payload: await response.json() };
    } finally {
      Object.assign(env, { CORE_SAAS_PERSISTENCE: mode });
    }
  };

  const acts = getMemoryManualSettlementStoreForTests();
  const reversals = getMemorySettlementReversalStoreForTests();
  const entries = getMemoryFinancialEntryRepositoryForTests();
  const snapshot = async () => structuredClone({
    title: await getMemoryFinancialTitleRepositoryForTests().findById(tenantId, titleId),
    entries: await entries.list({ tenantId, includeDeleted: true, limit: 100, offset: 0 }),
    balance: await entries.sumByAccount(tenantId, account.id),
    act: await acts.findById(tenantId, settlementId),
    reversal: await reversals.findBySettlement(tenantId, settlementId),
    process: await impound.findProcessById(tenantId, processId),
    spot: await yards.findSpotById(tenantId, spot.id),
    charges: await charges.listCharges({ tenantId, processId }),
    events: await impound.listEvents(tenantId, processId),
  });
  const before = await snapshot();
  assert.equal(before.title?.status, "paid");
  assert.equal(before.spot?.status, "FREE");
  assert.deepEqual(before.balance, { inflow: 120, outflow: 0 });

  const periods = getMemoryFinancialPeriodCloseRepositoryForTests();
  const month = deriveCompetencia(now);
  periods.setPeriodStatus(tenantId, month, "closed");
  const period = t.mock.method(periods, "isPeriodClosed");
  let phase = "BEFORE_OPEN";
  let readError: Error | undefined;
  const observe = t.mock.method(charges, "observeManualCutover", async (observedTenant: string) => {
    assert.equal(observedTenant, tenantId);
    if (readError) throw readError;
    return blocksSettlement({ phase, operational_mode: phase === "AFTER_OPEN" ? "OPEN" : "FROZEN_FOR_LOAD" });
  });

  const blocked = await reverse();
  assert.equal(blocked.status, 409, JSON.stringify(blocked.payload));
  assert.equal(blocked.payload.error.code, "CHARGE_CONFLICT");
  assert.equal(blocked.payload.error.reason, "cutover_in_progress");
  assert.equal(observe.mock.callCount(), 1);
  assert.equal(period.mock.callCount(), 0);
  assert.deepEqual(await snapshot(), before);

  phase = "AFTER_OPEN";
  const closed = await reverse();
  assert.equal(closed.status, 422, JSON.stringify(closed.payload));
  assert.equal(closed.payload.error.reason, "period_closed");
  assert.deepEqual(await snapshot(), before);

  periods.setPeriodStatus(tenantId, month, "reopened");
  const readFailure = new Error("Falha ao ler estado da virada");
  readError = readFailure;
  const periodCalls = period.mock.callCount();
  await assert.rejects(service.reverseSettlement(actor, processId, settlementId, body), (error) => error === readFailure);
  assert.equal(period.mock.callCount(), periodCalls);
  assert.deepEqual(await snapshot(), before);
  readError = undefined;

  // A rota usa o gravador Prisma de auditoria separadamente do serviço de cobrança.
  // Substitui só a transação de auditoria e seu gravador para não abrir conexão.
  const runtime = globalThis as { prisma?: unknown };
  const originalPrisma = runtime.prisma;
  const originalMode = env.CORE_SAAS_PERSISTENCE;
  const originalUrl = processEnv.DATABASE_URL;
  t.after(() => {
    runtime.prisma = originalPrisma;
    Object.assign(env, { CORE_SAAS_PERSISTENCE: originalMode });
    if (originalUrl === undefined) delete processEnv.DATABASE_URL;
    else processEnv.DATABASE_URL = originalUrl;
  });
  processEnv.DATABASE_URL = "postgresql://fixture:fixture@127.0.0.1:1/fixture";
  runtime.prisma = {
    $transaction: (work: (tx: { $executeRaw: () => Promise<number> }) => Promise<unknown>) =>
      work({ $executeRaw: async () => 0 }),
  };
  const audit = t.mock.method(
    EnterpriseAuditLogService.prototype,
    "record",
    async (_event: Parameters<EnterpriseAuditLogService["record"]>[0]) => undefined as never,
  );
  const reverseInMemory = service.reverseSettlement.bind(service);
  t.mock.method(service, "reverseSettlement", async (...args: Parameters<typeof reverseInMemory>) => {
    const result = await reverseInMemory(...args);
    Object.assign(env, { CORE_SAAS_PERSISTENCE: "prisma" });
    return result;
  });

  const accepted = await reverse();
  assert.equal(accepted.status, 201, JSON.stringify(accepted.payload));
  assert.equal(accepted.payload.data.replayed, false);
  assert.deepEqual(audit.mock.calls.map(({ arguments: [event] }) => event.action), ["charging.settlement_reversed"]);
  const reversed = await snapshot();
  assert.equal(reversed.title?.status, "cancelled");
  assert.equal(reversed.spot?.currentProcessId, processId);
  assert.equal(reversed.process?.status, "ACTIVE_CUSTODY");
  assert.equal(reversed.charges[0]?.settledAt, undefined);
  assert.deepEqual(reversed.balance, { inflow: 120, outflow: 120 });

  phase = "BEFORE_OPEN";
  const reads = observe.mock.callCount();
  const replay = await reverse();
  assert.equal(replay.status, 200, JSON.stringify(replay.payload));
  assert.deepEqual(replay.payload, { data: { ...accepted.payload.data, replayed: true } });
  assert.equal(audit.mock.callCount(), 1, "o replay não registra outro evento de estorno");
  assert.equal(observe.mock.callCount(), reads);
  assert.deepEqual(await snapshot(), reversed);

  // Simula a leitura de um ato on-line existente. A via do provedor tem cobertura própria em n9-onlmiolo.
  assert.ok(reversed.act);
  const onlineAct = t.mock.method(acts, "findById", async () => ({ ...reversed.act!, origin: "online" as const }));
  const online = await reverse();
  assert.equal(online.status, 409, JSON.stringify(online.payload));
  assert.equal(online.payload.error.reason, "online_settlement_refund_required");
  assert.equal(observe.mock.callCount(), reads);
  onlineAct.mock.restore();
  assert.deepEqual(await snapshot(), reversed);
});
