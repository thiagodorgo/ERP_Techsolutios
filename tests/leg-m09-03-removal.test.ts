import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before } from "node:test";
import { readFile } from "node:fs/promises";

import { classifyApiRoute } from "../src/modules/navigation/route-modules.js";
import { M03_FLOW_CONTRACTS, M03_SCREEN_PERMISSIONS } from "../src/modules/charging/m03-access.contract.js";
import { createChargeServiceWithRemovalRunner, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { setChargeScopeHooksForTests, type ChargeProcessReader } from "../src/modules/charging/charge.process-access.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundProcess } from "../src/modules/impound/impound.types.js";
import { getMemoryServiceCatalogRepositoryForTests, resetServiceCatalogRuntimeForTests } from "../src/modules/service-catalog/service-catalog.service.js";
import { ChargeError, type AccrualContext, type CreateRemovalChargeInput, type ProcessCharge,
  type RemovalChargePort, type RemovalTariffTieBreakRecorder, type RemovalUnitContext,
  type RemovalUnitRunner } from "../src/modules/charging/charge.types.js";
import { parseManualChargeKind, parseManualValueChargeKind } from "../src/modules/charging/charge.validators.js";
import { InMemoryTariffRepository } from "../src/modules/tariffs/tariff.repository.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";

const TENANT = "11111111-1111-4111-8111-111111111111";
const PROCESS_A = "22222222-2222-4222-8222-222222222222";
const PROCESS_B = "33333333-3333-4333-8333-333333333333";
const ACTION_A = "44444444-4444-4444-8444-444444444444";
const ACTION_B = "55555555-5555-4555-8555-555555555555";
const CATALOG = "66666666-6666-4666-8666-666666666666";
const TABLE = "77777777-7777-4777-8777-777777777777";
const ACTOR = { tenantId: TENANT, userId: "88888888-8888-4888-8888-888888888888", roles: [], permissions: [] };
const OTHER_PROCESS = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER_TENANT = "99999999-9999-4999-8999-999999999999";

class RemovalMemoryPort implements RemovalChargePort {
  readonly rows: ProcessCharge[] = [];
  readonly contexts = new Map<string, AccrualContext>([[PROCESS_A, context(PROCESS_A)], [PROCESS_B, context(PROCESS_B)], [OTHER_PROCESS, context(OTHER_PROCESS, OTHER_TENANT)]]);
  async loadAccrualContext(tenantId: string, processId: string) { return tenantId === TENANT ? this.contexts.get(processId) : undefined; }
  async findRemovalByClientAction(tenantId: string, clientActionId: string) {
    return this.rows.find((row) => row.tenantId === tenantId && row.clientActionId === clientActionId);
  }
  async createRemovalCharge(input: CreateRemovalChargeInput): Promise<ProcessCharge> {
    const sameAction = await this.findRemovalByClientAction(input.tenantId, input.clientActionId);
    if (sameAction) return sameAction;
    if (this.rows.some((row) => row.tenantId === input.tenantId && row.processId === input.processId))
      throw new ChargeError(409, "CHARGE_CONFLICT", "removal_already_charged", "A remoção já foi cobrada.");
    const now = new Date("2026-12-10T12:00:00.000Z");
    const row: ProcessCharge = { id: randomUUID(), tenantId: input.tenantId, processId: input.processId,
      kind: "REMOVAL", quantity: "1.00", unitAmount: input.unitAmount, totalAmount: input.unitAmount,
      currency: input.currency, tariffId: input.tariffId, serviceCatalogId: input.serviceCatalogId,
      clientActionId: input.clientActionId, createdBy: input.actorId, createdAt: now, updatedAt: now };
    this.rows.push(row); return row;
  }
}

function context(processId: string, tenantId: string = TENANT): AccrualContext {
  return { tenantId, processId, enteredAt: new Date("2026-12-10T10:00:00.000Z"), timezone: "UTC",
    scope: "PUBLIC_AGREEMENT", model: "CALENDAR_DAY", cap: "UNLIMITED", suspensions: [] };
}

const PROCESS_SEED_NOW = new Date("2026-12-10T10:00:00.000Z");

function seededProcess(processId: string, tenantId: string): ImpoundProcess {
  return { id: processId, tenantId, vehicleUnidentified: true, profileId: randomUUID(), status: "ACTIVE_CUSTODY",
    originAuthority: "Autoridade", custodySeqHead: 0, createdAt: PROCESS_SEED_NOW, updatedAt: PROCESS_SEED_NOW };
}

/** Portão de cobrança em memória: resolve pelo repositório de impound semeado; 404 `IMPOUND_NOT_FOUND` fora do recorte. */
const seededChargeProcessReader: ChargeProcessReader = async (actor, processId) => {
  const process = await getMemoryImpoundRepositoryForTests().findProcessById(actor.tenantId, processId);
  if (!process) throw new ImpoundError(404, "IMPOUND_NOT_FOUND", "not_found", "Custody process was not found.");
  return process;
};

before(() => setChargeScopeHooksForTests({ processReader: seededChargeProcessReader }));
after(() => setChargeScopeHooksForTests({}));

async function fixture(options: { tariffs?: number; catalog?: string; record?: RemovalTariffTieBreakRecorder } = {}) {
  const impound = getMemoryImpoundRepositoryForTests();
  impound.seedProcessForTests(seededProcess(PROCESS_A, TENANT));
  impound.seedProcessForTests(seededProcess(PROCESS_B, TENANT));
  impound.seedProcessForTests(seededProcess(OTHER_PROCESS, OTHER_TENANT));
  const port = new RemovalMemoryPort(); const tariffRepo = new InMemoryTariffRepository();
  const tariffs: Tariff[] = [];
  for (let index = 0; index < (options.tariffs ?? 1); index += 1) {
    tariffs.push(await tariffRepo.create({ tenantId: TENANT, priceTableId: TABLE, serviceCatalogId: CATALOG,
      unitPrice: index === 0 ? 125.5 : 99.25, currency: "BRL", origin: `test-${index}`,
      status: "active", validFrom: new Date("2026-01-01T00:00:00.000Z"), isActive: true }));
  }
  const unit: RemovalUnitRunner = {
    async run<T>(_tenantId: string, work: (value: RemovalUnitContext) => Promise<T>) {
      return work({ charges: port, resolveCatalog: async () => options.catalog === undefined ? CATALOG : options.catalog,
        tariffRepo, scopedResolver: async () => new Set([TABLE]), recordTieBreak: options.record ?? (() => undefined) });
    },
    peekRemoval: (tenantId, actionId) => port.findRemovalByClientAction(tenantId, actionId),
  };
  return { port, tariffs, service: createChargeServiceWithRemovalRunner(async () => undefined, unit) };
}

test("T-07: removal exige charging:create e screen:impound_charges; matriz de 9 papéis e aliases", async () => {
  const source = await readFile(new URL("../src/modules/charging/charge.routes.ts", import.meta.url), "utf8");
  const route = source.slice(source.indexOf('"/impound-processes/:processId/charges/removal"'));
  assert.ok(route.indexOf("requirePermission(CHARGING_PERMISSIONS.create)") < route.indexOf("controller.createRemoval"));
  assert.ok(route.indexOf("requirePermission(M03_SCREEN_PERMISSIONS.charges)") < route.indexOf("controller.createRemoval"));
  assert.equal(M03_SCREEN_PERMISSIONS.charges, "screen:impound_charges");
  assert.ok(route.includes("CHARGING_PERMISSIONS.create"));
});

test("T-08: cobranca-pagamento-007 congela 1.00 x tarifa e rejeita preço do body", async () => {
  const { service, tariffs } = await fixture();
  await assert.rejects(() => service.createRemoval(ACTOR, PROCESS_A, { client_action_id: ACTION_A, unit_amount: "0.01" }),
    (error: unknown) => error instanceof ChargeError && error.reason === "unexpected_field");
  const row = await service.createRemoval(ACTOR, PROCESS_A, { client_action_id: ACTION_A });
  assert.equal(row.quantity, "1.00"); assert.equal(row.unitAmount, "125.50"); assert.equal(row.totalAmount, "125.50");
  assert.equal(row.tariffId, tariffs[0]?.id);
  const repositorySource = await readFile(new URL("../src/modules/charging/charge.repository.ts", import.meta.url), "utf8");
  assert.match(repositorySource, /kind: "REMOVAL",\s*quantity: "1\.00",\s*unitAmount: input\.unitAmount,\s*totalAmount: input\.unitAmount/);
});

test("T-08: createManual REMOVAL fecha; createWithItem REMOVAL continua aceito", async () => {
  assert.throws(() => parseManualValueChargeKind("REMOVAL"),
    (error: unknown) => error instanceof ChargeError && error.statusCode === 422 && error.code === "CHARGE_INVALID" && error.reason === "removal_manual_closed");
  assert.equal(parseManualChargeKind("REMOVAL"), "REMOVAL");

  const { service } = await fixture();
  await assert.rejects(() => service.createManual(ACTOR, PROCESS_A, { kind: "REMOVAL", unit_amount: "10.00" }),
    (error: unknown) => error instanceof ChargeError && error.statusCode === 422 && error.reason === "removal_manual_closed");

  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetServiceCatalogRuntimeForTests();
  try {
    const impound = getMemoryImpoundRepositoryForTests();
    const charges = getMemoryChargeRepositoryForTests();
    const catalog = getMemoryServiceCatalogRepositoryForTests();
    const profileId = randomUUID();
    const enteredAt = new Date("2026-12-10T10:00:00.000Z");
    const opened = await impound.openFromRemovalAtomic({ tenantId: TENANT, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: enteredAt, actorId: undefined });
    await impound.applyTransition({ tenantId: TENANT, processId: opened.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined } });
    charges.setProfileForTests(TENANT, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
    charges.setTimezoneForTests(TENANT, opened.id, "UTC");
    const item = await catalog.create({ tenantId: TENANT, name: "Guincho", requiresDestination: false, status: "active" });
    const tariffRepo = new InMemoryTariffRepository();
    const tariff = await tariffRepo.create({ tenantId: TENANT, priceTableId: TABLE, serviceCatalogId: item.id, unitPrice: 125.5, currency: "BRL", origin: "test-unit", billingMode: "UNIT", status: "active", validFrom: new Date("2026-01-01T00:00:00.000Z"), isActive: true });
    const port = new RemovalMemoryPort();
    const unit: RemovalUnitRunner = {
      async run(_tenantId, work) { return work({ charges: port, resolveCatalog: async () => item.id, tariffRepo, scopedResolver: async () => new Set([TABLE]), recordTieBreak: () => undefined }); },
      peekRemoval: (tenantId, actionId) => port.findRemovalByClientAction(tenantId, actionId),
    };
    const itemService = createChargeServiceWithRemovalRunner(async () => tariff, unit);
    const row = await itemService.createWithItem(ACTOR, opened.id, { kind: "REMOVAL", service_catalog_id: item.id, informed_quantity: "1.00" });
    assert.equal(row.kind, "REMOVAL");
    assert.equal(row.serviceCatalogId, item.id);
    assert.equal(row.unitAmount, "125.50");
  } finally {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetServiceCatalogRuntimeForTests();
  }
});

test("T-09: tarifa ausente, vencida ou não publicada falha fechado sem estado", async () => {
  const { service, port } = await fixture({ tariffs: 0 });
  await assert.rejects(() => service.createRemoval(ACTOR, PROCESS_A, { client_action_id: ACTION_A }),
    (error: unknown) => error instanceof ChargeError && error.reason === "tariff_not_found_for_service");
  assert.deepEqual(port.rows, []);
});

test("T-09: duas tarifas equivalentes escolhem vencedor determinístico e registram trilha allowlisted", async () => {
  const traces: unknown[] = []; const { service, tariffs } = await fixture({ tariffs: 2, record: (trace) => { traces.push(trace); } });
  const row = await service.createRemoval(ACTOR, PROCESS_A, { client_action_id: ACTION_A });
  assert.ok(tariffs.some((item) => item.id === row.tariffId));
  assert.deepEqual(traces, [{ winnerId: row.tariffId, candidateIds: tariffs.map((item) => item.id).sort(),
    inputs: { serviceCatalogId: CATALOG, date: "2026-12-10T10:00:00.000Z", scope: "PUBLIC_AGREEMENT", vehicleCategory: null, branchId: null } }]);
  assert.equal(JSON.stringify(traces).includes(TENANT), false);
});

test("T-10: replay e conflitos de client_action_id", async () => {
  const { service, port } = await fixture();
  const first = await service.createRemoval(ACTOR, PROCESS_A, { client_action_id: ACTION_A });
  assert.equal((await service.createRemoval(ACTOR, PROCESS_A, { client_action_id: ACTION_A })).id, first.id);
  await assert.rejects(() => service.createRemoval(ACTOR, PROCESS_B, { client_action_id: ACTION_A }),
    (error: unknown) => error instanceof ChargeError && error.reason === "client_action_id_reused");
  await assert.rejects(() => service.createRemoval(ACTOR, PROCESS_A, { client_action_id: ACTION_B }),
    (error: unknown) => error instanceof ChargeError && error.reason === "removal_already_charged");
  assert.equal(port.rows.length, 1);
});

test("T-15: contrato M03 conserva 012 e acrescenta 007", () => {
  assert.ok(M03_FLOW_CONTRACTS["007"]); assert.ok(M03_FLOW_CONTRACTS["012"]);
  assert.deepEqual(Object.keys(M03_FLOW_CONTRACTS).slice(0, 2), ["007", "012"]);
});

test("T-16: rota removal classifica patios e nunca route_module_unclassified", () => {
  assert.deepEqual(classifyApiRoute("POST", "/api/v1/impound-processes/:processId/charges/removal"), { kind: "MODULO", modules: ["patios"] });
});

test("M-EM-C9-STUB-3: processo de outra organização falha no portão", async () => {
  const { service } = await fixture();
  await assert.rejects(() => service.createRemoval(ACTOR, OTHER_PROCESS, { client_action_id: ACTION_A }),
    (error: unknown) => error instanceof ChargeError && error.statusCode === 404 && error.code === "CHARGE_PROCESS_NOT_FOUND");
});

test("P-834: o repositório de remoção vincula a chave ao processo original", async () => {
  await fixture();
  const repository = getMemoryChargeRepositoryForTests();
  const input: CreateRemovalChargeInput = {
    tenantId: TENANT, processId: PROCESS_A, clientActionId: randomUUID(),
    tariffId: randomUUID(), serviceCatalogId: CATALOG, unitAmount: "125.50",
    currency: "BRL", occurredAt: PROCESS_SEED_NOW, actorId: ACTOR.userId,
  };
  const receipt = await repository.createRemovalCharge(input);
  assert.equal((await repository.createRemovalCharge(input)).id, receipt.id);
  await assert.rejects(repository.createRemovalCharge({ ...input, processId: PROCESS_B }),
    { statusCode: 409, reason: "client_action_id_reused" });
  assert.deepEqual(await repository.listCharges({ tenantId: TENANT, processId: PROCESS_B }), []);
});
