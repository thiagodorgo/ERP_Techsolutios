import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Prisma } from "@prisma/client";

import { computeEfficiency } from "../src/modules/fuel-logs/fuel-log.efficiency.js";
import { PrismaFuelLogRepository } from "../src/modules/fuel-logs/fuel-log-prisma.repository.js";
import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import {
  FuelLogService,
  type FuelLogReferenceResolvers,
} from "../src/modules/fuel-logs/fuel-log.service.js";
import { toFuelLogDto } from "../src/modules/fuel-logs/fuel-log.dto.js";
import type { FuelLog, FuelLogActorContext } from "../src/modules/fuel-logs/fuel-log.types.js";
import { InventoryService } from "../src/modules/inventory/inventory.service.js";
import { InMemoryInventoryRepository } from "../src/modules/inventory/inventory.repository.js";
import {
  parseFuelType,
  parseLiters,
  parseOdometer,
  parseStationType,
} from "../src/modules/fuel-logs/fuel-log.validators.js";

const TENANT = randomUUID();
const USER = randomUUID();
const VEHICLE_V = randomUUID();
const VEHICLE_W = randomUUID();
const SUPPLIER_S = randomUUID();

const actor: FuelLogActorContext = {
  tenantId: TENANT,
  userId: USER,
  roles: [],
  permissions: [],
};

const isActiveOperator: NonNullable<FuelLogReferenceResolvers["isActiveOperator"]> =
  async (requester, id) => requester.tenantId === TENANT && id === USER;

test("[G2.2] Prisma inclui o código de Diesel S10 na consulta e na contagem pelo rótulo", async () => {
  const queries: (Prisma.FuelLogWhereInput | undefined)[] = [];
  const client = {
    fuelLog: {
      findMany: async ({ where }: Prisma.FuelLogFindManyArgs) => { queries.push(where); return []; },
      count: async ({ where }: Prisma.FuelLogCountArgs) => { queries.push(where); return 0; },
    },
  } as unknown as Prisma.TransactionClient;
  const repository = new PrismaFuelLogRepository(client);

  for (const search of ["Diesel S10", "dIeSeL s"]) {
    queries.length = 0;
    await repository.list({ tenantId: TENANT, search, limit: 8, offset: 0 });
    assert.equal(queries.length, 2);
    assert.deepEqual(queries[1], queries[0]);
    const matchingCodes = queries[0]?.OR?.map((clause) => clause.fuel_type)
      .find((filter) => typeof filter === "object" && "in" in filter);
    assert.deepEqual(matchingCodes, { in: ["diesel_s10"] }, search);
  }
});

test("T-F3-BAIXA: conta válida, rollback e reenvio sem segunda baixa", async () => {
  const { getMemoryFinancialAccountRepositoryForTests } = await import("../src/modules/financial-accounts/financial-account.service.js");
  const { getMemoryFinancialTitleRepositoryForTests } = await import("../src/modules/financial-titles/financial-title.service.js");
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  const repository = new InMemoryFuelLogRepository();
  const service: FuelLogService = new FuelLogService(repository, {
    resolveVehicle: async () => true, isActiveOperator,
    unit: { run: (requester, work) => service.runMemoryUnit(requester, work, true) },
  });
  const payer: FuelLogActorContext = { ...actor, permissions: ["financial_entries:create"] };
  const account = await accounts.create({
    tenantId: TENANT, name: "Conta do abastecimento", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  const body = {
    vehicle_id: VEHICLE_V, operator_id: USER, liters: 12, total_value: 80.50, odometer: 1000,
    payment_mode: "paid_now", payment_method: "pix", financial_account_id: account.id, client_action_id: randomUUID(),
  };
  await assert.rejects(() => service.create(payer, { ...body, financial_account_id: randomUUID() }), { reason: "account_not_found" });
  assert.equal((await service.list(payer, {})).total, 0);
  const { entry } = await service.createOrReplay(payer, body);
  const retry = await service.createOrReplay(payer, body);
  assert.equal(retry.replayed, true);
  assert.equal(retry.entry.fuelLog.id, entry.fuelLog.id);
  const title = await getMemoryFinancialTitleRepositoryForTests().findActiveBySource(TENANT, "fuel_log", entry.fuelLog.id, "payable");
  assert.deepEqual([title?.status, title?.paidAmount], ["paid", 80.50]);
});

test("T-F3-PAGO-NA-HORA-TARDIO: pago na hora lançado com o mês fechado entra no mês aberto, com e sem conta, com OS, sem duplicar", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-13T12:00:00Z") });
  const { getMemoryFinancialAccountRepositoryForTests } = await import("../src/modules/financial-accounts/financial-account.service.js");
  const { getMemoryFinancialTitleRepositoryForTests, getMemoryFinancialPeriodCloseRepositoryForTests } = await import("../src/modules/financial-titles/financial-title.service.js");
  const { getMemoryFinancialEntryRepositoryForTests } = await import("../src/modules/financial-entries/financial-entry.service.js");
  const accounts = getMemoryFinancialAccountRepositoryForTests();
  const titles = getMemoryFinancialTitleRepositoryForTests();
  const entries = getMemoryFinancialEntryRepositoryForTests();
  const periods = getMemoryFinancialPeriodCloseRepositoryForTests();
  const tenantId = randomUUID();
  periods.setPeriodStatus(tenantId, "2026-11", "closed");
  const account = await accounts.create({
    tenantId, name: "Conta da baixa tardia", kind: "bank", currency: "BRL", openingBalance: 500, status: "active",
  });
  const repository = new InMemoryFuelLogRepository();
  const myIsActiveOperator = async (requester: FuelLogActorContext, id: string) => requester.tenantId === tenantId && id === USER;
  const service: FuelLogService = new FuelLogService(repository, {
    resolveVehicle: async () => true, isActiveOperator: myIsActiveOperator,
    unit: { run: (requester, work) => service.runMemoryUnit(requester, work, true) },
  });
  const common = {
    vehicle_id: VEHICLE_V, operator_id: USER, liters: 12, total_value: 80.50, odometer: 1002,
    payment_mode: "paid_now", fueled_at: "2026-11-10T12:00:00Z", work_order_id: randomUUID(),
  };

  // SEM conta (sem alçada): a gaveta fica aberta, o gasto entra no mês corrente e a data real fica no vencimento.
  const noPerm: FuelLogActorContext = { tenantId, userId: USER, roles: [], permissions: [] };
  const openKey = randomUUID();
  const openFirst = await service.createOrReplay(noPerm, { ...common, client_action_id: openKey });
  assert.equal(openFirst.replayed, false);
  const openTitle = await titles.findActiveBySource(tenantId, "fuel_log", openFirst.entry.fuelLog.id, "payable");
  assert.equal(openTitle?.status, "open");
  assert.equal(openTitle?.competencia, "2026-12");
  assert.equal(openTitle?.dueDate.toISOString().slice(0, 10), "2026-11-10");
  assert.deepEqual(openFirst.entry.accountingPosting, { incurredPeriod: "2026-11", postedPeriod: "2026-12" });
  const openReplay = await service.createOrReplay(noPerm, { ...common, client_action_id: openKey });
  assert.equal(openReplay.replayed, true);
  assert.equal(openReplay.entry.fuelLog.id, openFirst.entry.fuelLog.id);
  assert.deepEqual(openReplay.entry.accountingPosting, { incurredPeriod: "2026-11", postedPeriod: "2026-12" });
  const openTitles = await titles.list({ tenantId, sourceTypes: ["fuel_log"], sourceId: openFirst.entry.fuelLog.id, direction: "payable", includeDeleted: true, limit: 10, offset: 0 });
  assert.equal(openTitles.total, 1);

  // COM conta (com alçada): baixa no ato, título pago e lançamento da baixa no mês corrente (nunca no mês fechado).
  const payer: FuelLogActorContext = { tenantId, userId: USER, roles: [], permissions: ["financial_entries:create"] };
  const paidKey = randomUUID();
  const paidFirst = await service.createOrReplay(payer, {
    ...common, client_action_id: paidKey, payment_method: "pix", financial_account_id: account.id,
  });
  assert.equal(paidFirst.replayed, false);
  const paidTitle = await titles.findActiveBySource(tenantId, "fuel_log", paidFirst.entry.fuelLog.id, "payable");
  assert.equal(paidTitle?.status, "paid");
  assert.equal(paidTitle?.competencia, "2026-12");
  assert.deepEqual(paidFirst.entry.accountingPosting, { incurredPeriod: "2026-11", postedPeriod: "2026-12" });
  const paidEntries = (await entries.list({ tenantId, limit: 100, offset: 0 })).items.filter((entry) => entry.titleId === paidTitle?.id);
  assert.equal(paidEntries.length, 1);
  assert.equal(paidEntries[0]?.competencia, "2026-12");
  assert.equal(paidEntries[0]?.occurredAt.toISOString(), "2026-12-13T12:00:00.000Z");
  const paidReplay = await service.createOrReplay(payer, {
    ...common, client_action_id: paidKey, payment_method: "pix", financial_account_id: account.id,
  });
  assert.equal(paidReplay.replayed, true);
  assert.equal(paidReplay.entry.fuelLog.id, paidFirst.entry.fuelLog.id);
  assert.deepEqual(paidReplay.entry.accountingPosting, { incurredPeriod: "2026-11", postedPeriod: "2026-12" });
  assert.equal((await entries.list({ tenantId, limit: 100, offset: 0 })).items.filter((entry) => entry.titleId === paidTitle?.id).length, 1);
});

test("[F1] forma reservada expense_report não pode ser enviada pelo corpo", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "expense_report" }),
    (error: any) => error.reason === "invalid_payment_mode",
  );
});

test("[F1] forma reservada not_informed não pode ser enviada pelo corpo", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "not_informed" }),
    (error: any) => error.reason === "invalid_payment_mode",
  );
});

test("[F1] forma desconhecida não pode ser enviada pelo corpo", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "desconhecida" }),
    (error: any) => error.reason === "invalid_payment_mode",
  );
});

test("[F1] a forma informada permanece no abastecimento", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const result = await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "on_account" });
  assert.equal((result.fuelLog as FuelLog & { paymentMode?: string }).paymentMode, "on_account");
});

test("[F1] reenvio com forma de pagamento diferente é conflito", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const body = { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "on_account", client_action_id: randomUUID() };
  await service.create(actor, body);
  await assert.rejects(() => service.create(actor, { ...body, payment_mode: "paid_now" }), (error: any) => error.reason === "client_action_conflict");
});

test("[F1] reenvio com vencimento diferente é conflito", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const body = { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "on_account", payment_due_date: "2026-07-10", client_action_id: randomUUID() };
  await service.create(actor, body);
  await assert.rejects(() => service.create(actor, { ...body, payment_due_date: "2026-07-11" }), (error: any) => error.reason === "client_action_conflict");
});

test("[F1] o vencimento informado permanece no abastecimento", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const result = await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "on_account", payment_due_date: "2026-07-10" });
  assert.equal((result.fuelLog as FuelLog & { paymentDueDate?: string }).paymentDueDate, "2026-07-10");
});

test("[F1] vencimento inválido é rejeitado", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  await assert.rejects(() => service.create(actor, { vehicle_id: VEHICLE_V, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "on_account", payment_due_date: "2026-02-30" }), (error: any) => error.reason === "invalid_payment_due_date");
});

test("[F1] vencimento omitido usa a data do abastecimento", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const result = await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T12:00:00Z", liters: 40, total_value: 200, odometer: 1400, payment_mode: "on_account" });
  assert.equal(result.fuelLog.paymentDueDate, "2026-07-01");
});

test("[F1] vencimento padrão respeita o dia brasileiro na virada UTC", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const result = await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T02:00:00Z", liters: 40, total_value: 200, odometer: 1400 });
  assert.equal(result.fuelLog.paymentDueDate, "2026-06-30");
});

test("[F1] reenvio com vencimento padrão explícito corresponde ao omitido", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const body = { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T12:00:00Z", liters: 40, total_value: 200, odometer: 1400, client_action_id: randomUUID() };
  const first = await service.create(actor, body);
  const replay = await service.create(actor, { ...body, payment_due_date: "2026-07-01" });
  assert.equal(replay.fuelLog.id, first.fuelLog.id);
});

test("[F1] reenvio com forma padrão explícita corresponde à omitida", async () => {
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const body = { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T12:00:00Z", liters: 40, total_value: 200, odometer: 1400, client_action_id: randomUUID() };
  const first = await service.create(actor, body);
  const replay = await service.create(actor, { ...body, payment_mode: "on_account" });
  assert.equal(replay.fuelLog.id, first.fuelLog.id);
});

function makeLog(overrides: Partial<FuelLog> & Pick<FuelLog, "id" | "vehicleId" | "fueledAt" | "odometer" | "liters">): FuelLog {
  return {
    tenantId: TENANT,
    operatorId: undefined,
    workOrderId: undefined,
    fuelType: "gasolina",
    totalValue: 0,
    station: undefined,
    stationType: "external",
    supplierId: undefined,
    notes: undefined,
    isActive: true,
    createdBy: undefined,
    updatedBy: undefined,
    createdAt: overrides.fueledAt,
    updatedAt: overrides.fueledAt,
    ...overrides,
  };
}

test("[R1.1] computeEfficiency: baseline (primeiro) sem eficiencia, derivada nos seguintes", () => {
  const first = makeLog({ id: "a", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-01T00:00:00Z"), odometer: 1000, liters: 40 });
  const second = makeLog({ id: "b", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-05T00:00:00Z"), odometer: 1400, liters: 40 });
  const history = [first, second];

  assert.deepEqual(computeEfficiency(first, history), { kmPerLiter: null, distanceKm: null, elapsedHours: null });
  assert.deepEqual(computeEfficiency(second, history), { kmPerLiter: 10, distanceKm: 400, elapsedHours: 96 });
});

test("[R1.1] computeEfficiency: eficiencia isolada por viatura", () => {
  const v1 = makeLog({ id: "v1", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-01T00:00:00Z"), odometer: 100, liters: 10 });
  const v2 = makeLog({ id: "v2", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-02T00:00:00Z"), odometer: 250, liters: 10 });
  const w1 = makeLog({ id: "w1", vehicleId: VEHICLE_W, fueledAt: new Date("2026-07-01T00:00:00Z"), odometer: 9000, liters: 20 });

  // Only same-vehicle history anchors the distance; w1 must not affect v2.
  assert.deepEqual(computeEfficiency(v2, [v1, v2]), { kmPerLiter: 15, distanceKm: 150, elapsedHours: 24 });
  assert.deepEqual(computeEfficiency(w1, [w1]), { kmPerLiter: null, distanceKm: null, elapsedHours: null });
});

test("[R1.1] computeEfficiency: predecessor inativo (fora do conjunto filtrado) ainda ancora a distancia", () => {
  const previous = makeLog({ id: "p", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-01T00:00:00Z"), odometer: 500, liters: 10, isActive: false });
  const target = makeLog({ id: "t", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-03T00:00:00Z"), odometer: 800, liters: 10 });

  // Full history (active + inactive) yields the true previous odometer.
  assert.deepEqual(computeEfficiency(target, [previous, target]), { kmPerLiter: 30, distanceKm: 300, elapsedHours: 48 });
});

test("[RN-ABA-04] computeEfficiency: Delta<=0 devolve '—' (null), nunca KM/L negativo/fabricado", () => {
  const first = makeLog({ id: "a", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-01T00:00:00Z"), odometer: 1400, liters: 40 });
  // Odometro REGREDIU (Delta < 0, ex.: correcao via "desconsiderar ultimo KM"): honesto null/null.
  const regressed = makeLog({ id: "b", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-05T00:00:00Z"), odometer: 1000, liters: 40 });
  // Odometro IGUAL (Delta = 0): tambem sem consumo derivavel.
  const flat = makeLog({ id: "c", vehicleId: VEHICLE_V, fueledAt: new Date("2026-07-10T00:00:00Z"), odometer: 1400, liters: 40 });

  assert.deepEqual(computeEfficiency(regressed, [first, regressed]), { kmPerLiter: null, distanceKm: null, elapsedHours: 96 });
  assert.deepEqual(computeEfficiency(flat, [first, flat]), { kmPerLiter: null, distanceKm: null, elapsedHours: 216 });
});

test("[validacao] parseStationType normaliza caixa, default external e rejeita invalido", () => {
  assert.equal(parseStationType(undefined, "external"), "external");
  assert.equal(parseStationType("INTERNAL", "external"), "internal");
  assert.equal(parseStationType("external", undefined), "external");
  assert.throws(() => parseStationType("posto", "external"), /station_type must be one of/);
  assert.throws(() => parseStationType(undefined, undefined), /station_type is required/);
});

test("[RN-ABA-01] EXTERNO explicito sem fornecedor retorna 422 supplier_required_for_external", async () => {
  const service = buildService();

  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, station_type: "external", liters: 40, total_value: 200, odometer: 100 }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "supplier_required_for_external");
      return true;
    },
  );
});

test("[RN-ABA-01] INTERNO com fornecedor retorna 422 supplier_not_allowed_for_internal", async () => {
  const service = buildService();

  await assert.rejects(
    () =>
      service.create(actor, {
        vehicle_id: VEHICLE_V,
        station_type: "internal",
        supplier_id: SUPPLIER_S,
        liters: 40,
        total_value: 200,
        odometer: 100,
      }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "supplier_not_allowed_for_internal");
      return true;
    },
  );
});

test("[RN-ABA-02] EXTERNO com fornecedor de outro tenant retorna 400 invalid_supplier_reference", async () => {
  const service = buildService();

  await assert.rejects(
    () =>
      service.create(actor, {
        vehicle_id: VEHICLE_V,
        station_type: "external",
        supplier_id: randomUUID(),
        liters: 40,
        total_value: 200,
        odometer: 100,
      }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 400);
      assert.equal(err.reason, "invalid_supplier_reference");
      return true;
    },
  );
});

test("[RN-ABA-01/02] EXTERNO com fornecedor valido cria e expoe supplierId + supplierName (label)", async () => {
  const service = buildService();
  const entry = await service.create(actor, {
    vehicle_id: VEHICLE_V,
    operator_id: actor.userId,
    station_type: "external",
    supplier_id: SUPPLIER_S,
    liters: 40,
    total_value: 200,
    odometer: 100,
  });

  assert.equal(entry.fuelLog.stationType, "external");
  assert.equal(entry.fuelLog.supplierId, SUPPLIER_S);
  assert.equal(entry.supplierName, "Posto Rede S");
});

test("[RN-ABA-01] INTERNO cria sem fornecedor e apenas marca o log (sem movimento de estoque)", async () => {
  const service = buildService();
  const entry = await service.create(actor, {
    vehicle_id: VEHICLE_V,
    operator_id: actor.userId,
    station_type: "internal",
    liters: 40,
    total_value: 200,
    odometer: 100,
  });

  assert.equal(entry.fuelLog.stationType, "internal");
  assert.equal(entry.fuelLog.supplierId, undefined);
  assert.equal(entry.supplierName, undefined);
});

test("[compat] sem station_type no corpo cai em external e NAO exige fornecedor", async () => {
  const service = buildService();
  const entry = await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, liters: 40, total_value: 200, odometer: 100 });

  assert.equal(entry.fuelLog.stationType, "external");
  assert.equal(entry.fuelLog.supplierId, undefined);
});

test("[RN-ABA-05] ignore_previous_odometer bypassa o guard monotonico; KM/L fica honesto '—' se Delta<=0", async () => {
  const service = buildService();
  await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1400 });

  // Sem a flag, odometro regressivo -> 422 (comportamento preservado).
  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, liters: 40, total_value: 200, odometer: 1000 }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "odometer_regressive");
      return true;
    },
  );

  // Com a flag, cria; e o KM/L nao e fabricado (Delta = 1000-1400 <= 0 -> null).
  const bypassed = await service.create(actor, {
    vehicle_id: VEHICLE_V,
    operator_id: actor.userId,
    fueled_at: "2026-07-05T00:00:00Z",
    ignore_previous_odometer: true,
    liters: 40,
    total_value: 200,
    odometer: 1000,
  });

  assert.equal(bypassed.fuelLog.odometer, 1000);
  assert.equal(bypassed.kmPerLiter, null);
  assert.equal(bypassed.distanceKm, null);
});

test("[validacao] parseFuelType default gasolina, normaliza caixa e rejeita invalido", () => {
  assert.equal(parseFuelType(undefined, "gasolina"), "gasolina");
  assert.equal(parseFuelType("DIESEL_S10", "gasolina"), "diesel_s10");
  assert.throws(() => parseFuelType("querosene", "gasolina"), /fuel_type must be one of/);
});

test("[validacao] parseLiters rejeita <= 0 e parseOdometer rejeita nao-inteiro/negativo", () => {
  assert.equal(parseLiters(42.5), 42.5);
  assert.throws(() => parseLiters(0), /liters must be greater than zero/);
  assert.throws(() => parseLiters(-1), /liters must be greater than zero/);
  assert.equal(parseOdometer(1200), 1200);
  assert.throws(() => parseOdometer(12.5), /odometer must be a non-negative integer/);
  assert.throws(() => parseOdometer(-1), /odometer must be a non-negative integer/);
});

test("[R1.2] service.create bloqueia odometro regressivo com 422 odometer_regressive", async () => {
  const service = buildService();
  await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, liters: 40, total_value: 200, odometer: 1400 });

  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, liters: 40, total_value: 200, odometer: 1200 }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 422);
      assert.equal(err.reason, "odometer_regressive");
      return true;
    },
  );
});

test("service.create rejeita vehicle_id que o resolver nao reconhece (400 invalid_vehicle_reference)", async () => {
  const service = buildService();

  await assert.rejects(
    () => service.create(actor, { vehicle_id: randomUUID(), liters: 40, total_value: 200, odometer: 100 }),
    (error: unknown) => {
      const err = error as { statusCode?: number; reason?: string };
      assert.equal(err.statusCode, 400);
      assert.equal(err.reason, "invalid_vehicle_reference");
      return true;
    },
  );
});

test("service.list deriva km/L por viatura a partir do conjunto ordenado", async () => {
  const service = buildService();
  await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-01T00:00:00Z", liters: 40, total_value: 200, odometer: 1000 });
  await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, fueled_at: "2026-07-05T00:00:00Z", liters: 40, total_value: 200, odometer: 1400 });
  await service.create(actor, { vehicle_id: VEHICLE_W, operator_id: actor.userId, fueled_at: "2026-07-02T00:00:00Z", liters: 20, total_value: 100, odometer: 300 });

  const result = await service.list(actor, {});
  const byId = new Map(result.items.map((entry) => [entry.fuelLog.odometer, entry]));

  assert.equal(result.total, 3);
  assert.equal(byId.get(1000)?.kmPerLiter, null);
  assert.equal(byId.get(1400)?.kmPerLiter, 10);
  assert.equal(byId.get(1400)?.distanceKm, 400);
  // Vehicle W's first log stays baseline regardless of vehicle V history.
  assert.equal(byId.get(300)?.kmPerLiter, null);
});

function buildService(): FuelLogService {
  const repository = new InMemoryFuelLogRepository();
  const references: FuelLogReferenceResolvers = {
    isActiveOperator,
    resolveVehicle: async (_actor, id) => id === VEHICLE_V || id === VEHICLE_W,
    resolveSupplier: async (_actor, id) => (id === SUPPLIER_S ? { id, name: "Posto Rede S" } : null),
  };

  return new FuelLogService(repository, references);
}

// Ω4C PR-08b — reforço da BAIXA de estoque (seam consumidor→inventory) no fluxo de abastecimento INTERNO.
function buildStockService(): { readonly service: FuelLogService; readonly inventory: InventoryService } {
  const inventory = new InventoryService(new InMemoryInventoryRepository(), {});
  const references: FuelLogReferenceResolvers = {
    isActiveOperator,
    resolveVehicle: async (_actor, id) => id === VEHICLE_V || id === VEHICLE_W,
    resolveSupplier: async (_actor, id) => (id === SUPPLIER_S ? { id, name: "Posto Rede S" } : null),
    postStockExit: async (callActor, input) => {
      await inventory.createExitForSource(callActor, {
        sourceType: "fuel_log",
        sourceId: input.sourceId,
        itemId: input.stockItemId,
        quantity: input.quantity,
        vehicleId: input.vehicleId,
      });
    },
    reverseStockExit: async (callActor, fuelLogId) => {
      await inventory.removeExitForSource(callActor, "fuel_log", fuelLogId);
    },
    hasActiveStockExit: async (callActor, fuelLogId) =>
      (await inventory.findExitBySource(callActor, "fuel_log", fuelLogId)) !== undefined,
  };
  return { service: new FuelLogService(new InMemoryFuelLogRepository(), references), inventory };
}

async function seedFuelStock(inventory: InventoryService, saldo: number): Promise<string> {
  const item = await inventory.createItem(actor, { sku: `DIESEL-${randomUUID().slice(0, 8)}`, name: "Diesel", unit: "L", is_fuel: true });
  await inventory.createMovement(actor, { item_id: item.id, type: "entrada", quantidade: saldo, unit_cost: 5 });
  return item.id;
}

test("[RN-BAIXA-06] abastecimento INTERNO+combustível baixa; DTO expõe stockItemId; desativar reverte", async () => {
  const { service, inventory } = buildStockService();
  const itemId = await seedFuelStock(inventory, 100);

  const created = await service.create(actor, {
    vehicle_id: VEHICLE_V,
    operator_id: actor.userId,
    station_type: "internal",
    stock_item_id: itemId,
    liters: 40,
    total_value: 200,
    odometer: 1000,
  });
  assert.equal((await inventory.getItem(actor, itemId)).saldo, 60, "interno+combustível baixa 40");
  assert.equal(toFuelLogDto(created).stockItemId, itemId, "o DTO expõe o stockItemId");

  await service.update(actor, created.fuelLog.id, { is_active: false });
  assert.equal((await inventory.getItem(actor, itemId)).saldo, 100, "desativar reverteu a baixa");
});

test("[RN-BAIXA-06] EXTERNO+stock → 422; INTERNO+item não-combustível → 422 item_not_fuel (nada gravado)", async () => {
  const { service, inventory } = buildStockService();
  const fuelItem = await seedFuelStock(inventory, 100);
  const partItem = await inventory.createItem(actor, { sku: `PECA-${randomUUID().slice(0, 8)}`, name: "Peça", unit: "un" });
  await inventory.createMovement(actor, { item_id: partItem.id, type: "entrada", quantidade: 50, unit_cost: 3 });

  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, station_type: "external", supplier_id: SUPPLIER_S, stock_item_id: fuelItem, liters: 10, total_value: 80, odometer: 5 }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 422);
      assert.equal((error as { reason?: string }).reason, "stock_item_not_allowed_for_external");
      return true;
    },
  );
  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, station_type: "internal", stock_item_id: partItem.id, liters: 10, total_value: 80, odometer: 5 }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 422);
      assert.equal((error as { reason?: string }).reason, "item_not_fuel");
      return true;
    },
  );
  assert.equal((await service.list(actor, {})).total, 0, "nenhum abastecimento criado");
});

test("[RN-BAIXA-01/07] saldo insuficiente → 409 sem consumo órfão; editar litros com EXIT ativo → 409 lock", async () => {
  const { service, inventory } = buildStockService();
  const itemId = await seedFuelStock(inventory, 30);

  await assert.rejects(
    () => service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, station_type: "internal", stock_item_id: itemId, liters: 40, total_value: 200, odometer: 5 }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 409);
      assert.equal((error as { reason?: string }).reason, "insufficient_balance");
      return true;
    },
  );
  assert.equal((await service.list(actor, {})).total, 0, "EXIT-first: nada persistido");

  const created = await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, station_type: "internal", stock_item_id: itemId, liters: 20, total_value: 100, odometer: 5 });
  await assert.rejects(
    () => service.update(actor, created.fuelLog.id, { liters: 25 }),
    (error: unknown) => {
      assert.equal((error as { statusCode?: number }).statusCode, 409);
      assert.equal((error as { reason?: string }).reason, "stock_baixa_locked");
      return true;
    },
  );
});

test("[F0a] mesma chave devolve o mesmo abastecimento; conteúdo ou pessoa diferente → 409; a chave não vai no DTO", async () => {
  const { service, inventory } = buildStockService();
  const itemId = await seedFuelStock(inventory, 100);
  const pedido = {
    client_action_id: randomUUID(),
    vehicle_id: VEHICLE_V,
    operator_id: actor.userId,
    station_type: "internal",
    stock_item_id: itemId,
    fueled_at: "2026-01-02T10:00:00.000Z",
    liters: 40,
    total_value: 200,
    odometer: 1000,
  };
  const primeiro = await service.createOrReplay(actor, pedido);
  // Outro abastecimento da mesma viatura avança o hodômetro: a repetição do primeiro não volta a ser julgada por ele.
  await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, liters: 10, total_value: 50, odometer: 2000 });
  const repetido = await service.createOrReplay(actor, { ...pedido, liters: "40.00" });
  assert.deepEqual([primeiro.replayed, repetido.replayed], [false, true]);
  assert.equal(repetido.entry.fuelLog.id, primeiro.entry.fuelLog.id);
  assert.equal((await inventory.getItem(actor, itemId)).saldo, 60, "uma baixa só");
  assert.doesNotMatch(JSON.stringify(toFuelLogDto(repetido.entry)), /clientAction|client_action/);

  const conflito = (error: unknown) =>
    (error as { statusCode?: number }).statusCode === 409 && (error as { reason?: string }).reason === "client_action_conflict";
  await assert.rejects(() => service.create(actor, { ...pedido, liters: 41 }), conflito);
  await assert.rejects(() => service.create({ ...actor, userId: randomUUID() }, pedido), conflito);
  assert.equal((await inventory.getItem(actor, itemId)).saldo, 60);
});

test("[F0a] reativar abastecimento com o combustível devolvido → 409 stock_baixa_reversed e segue inativo", async () => {
  const { service, inventory } = buildStockService();
  const itemId = await seedFuelStock(inventory, 100);
  const criado = await service.create(actor, { vehicle_id: VEHICLE_V, operator_id: actor.userId, station_type: "internal", stock_item_id: itemId, liters: 40, total_value: 200, odometer: 1 });
  await service.update(actor, criado.fuelLog.id, { is_active: false });
  await assert.rejects(
    () => service.update(actor, criado.fuelLog.id, { is_active: true }),
    (error: unknown) => (error as { statusCode?: number }).statusCode === 409 && (error as { reason?: string }).reason === "stock_baixa_reversed",
  );
  assert.equal((await service.get(actor, criado.fuelLog.id)).fuelLog.isActive, false);
  assert.equal((await inventory.getItem(actor, itemId)).saldo, 100);
});

test("[F0a] reenvio sem data explícita preserva a chave após o relógio avançar", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-07-10T12:00:00Z") });
  const service = new FuelLogService(new InMemoryFuelLogRepository(), { resolveVehicle: async () => true, isActiveOperator });
  const body = { vehicle_id: VEHICLE_V, operator_id: actor.userId, liters: 40, total_value: 200, odometer: 1400, client_action_id: randomUUID() };
  const first = await service.create(actor, body);
  t.mock.timers.tick(2000);
  const replay = await service.create(actor, body);
  assert.equal(replay.fuelLog.id, first.fuelLog.id);
  await assert.rejects(() => service.create(actor, { ...body, fueled_at: "1970-01-01T00:00:00Z" }), (error: any) => error.reason === "client_action_conflict");
});

test("[FI-02] reenvio concorrente de tanque em memória não dá baixa órfã", async () => {
  const inventory = new InventoryService(new InMemoryInventoryRepository(), {});
  const itemId = await seedFuelStock(inventory, 100);
  let service: FuelLogService;
  let arrivals = 0;
  let release!: () => void;
  const both = new Promise<void>((resolve) => { release = resolve; });
  const references: FuelLogReferenceResolvers = {
    isActiveOperator,
    resolveVehicle: async () => { if (++arrivals === 2) release(); await both; return true; },
    postStockExit: async (a, x) => { await inventory.createExitForSource(a, { sourceType: "fuel_log", sourceId: x.sourceId, itemId: x.stockItemId, quantity: x.quantity, vehicleId: x.vehicleId }); },
    reverseStockExit: async (a, id) => { await inventory.removeExitForSource(a, "fuel_log", id); },
    hasActiveStockExit: async (a, id) => (await inventory.findExitBySource(a, "fuel_log", id)) !== undefined,
    unit: { run: (a, work) => service.runMemoryUnit(a, work, true) },
  };
  service = new FuelLogService(new InMemoryFuelLogRepository(), references);
  const body = { vehicle_id: VEHICLE_V, operator_id: actor.userId, station_type: "internal", stock_item_id: itemId, liters: 40, total_value: 200, odometer: 1000, client_action_id: randomUUID() };
  const [one, two] = await Promise.all([service.create(actor, body), service.create(actor, body)]);
  assert.equal(one.fuelLog.id, two.fuelLog.id);
  assert.equal((await inventory.getItem(actor, itemId)).saldo, 60);
});

test("[FI-02] falha depois da baixa em memória não deixa movimento nem muda saldo", async () => {
  const { createMemoryInventoryService, resetInventoryRuntimeForTests } = await import("../src/modules/inventory/inventory.service.js");
  const { createMemoryFuelLogService } = await import("../src/modules/fuel-logs/fuel-log.service.js");
  resetInventoryRuntimeForTests();
  const inventory = createMemoryInventoryService();
  const itemId = await seedFuelStock(inventory, 100);
  const service = createMemoryFuelLogService();
  const sourceId = randomUUID();
  await assert.rejects(() => service.runMemoryUnit(actor, async (unit) => {
    await unit.postExit({ sourceId, stockItemId: itemId, quantity: 40, vehicleId: VEHICLE_V });
    throw new Error("falha forçada depois da baixa");
  }, true), /falha forçada depois da baixa/);
  assert.equal((await inventory.getItem(actor, itemId)).saldo, 100);
  assert.equal(await inventory.findExitBySource(actor, "fuel_log", sourceId), undefined);
});
