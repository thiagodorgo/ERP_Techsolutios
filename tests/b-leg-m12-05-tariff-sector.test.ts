import assert from "node:assert/strict";
import test from "node:test";
import type { Request } from "express";

import { ChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { ImpoundController } from "../src/modules/impound/impound.controller.js";
import {
  createMemoryImpoundService,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { resolveTariff } from "../src/modules/tariffs/tariff-resolution.js";
import { withVehicleType } from "./helpers/tipo-de-veiculo.js";

const TENANT = "10000000-0000-4000-8000-000000000001";
const PROCESS = "20000000-0000-4000-8000-000000000001";
const SERVICE = "30000000-0000-4000-8000-000000000001";
const BRANCH = "40000000-0000-4000-8000-000000000001";

test("B-LEG-M12-05: diária resolve pelo setor, categoria e vigência congelada na entrada", async () => {
  const enteredAt = new Date("2026-01-02T12:00:00.000Z");
  const captured: Record<string, unknown>[] = [];
  const repository = {
    loadAccrualContext: async () => ({
      tenantId: TENANT,
      processId: PROCESS,
      enteredAt,
      timezone: "America/Sao_Paulo",
      scope: "PUBLIC_AGREEMENT",
      model: "ROLLING_24H",
      cap: "UNLIMITED",
      dailyServiceCatalogId: SERVICE,
      branchId: BRANCH,
      vehicleCategory: "MOTORCYCLE",
      suspensions: [],
    }),
    maxDailyPeriodSeq: async () => 0,
    accrueDailyCharge: async () => ({ created: true }),
  };
  const service = new ChargeService(repository as never, async (input) => {
    captured.push(input as unknown as Record<string, unknown>);
    return { id: "50000000-0000-4000-8000-000000000001", unitPrice: 17, currency: "BRL" } as never;
  });

  const result = await service.accrueProcess(TENANT, PROCESS, new Date("2026-01-03T13:00:00.000Z"));

  assert.equal(result.accrued, 1);
  assert.equal(captured[0]?.branchId, BRANCH);
  assert.equal(captured[0]?.vehicleCategory, "MOTORCYCLE");
  assert.deepEqual(captured[0]?.date, enteredAt);
});

test("B-LEG-M12-05: vários períodos conservam a tarifa vigente na entrada após nova vigência", async () => {
  const enteredAt = new Date("2026-01-02T12:00:00.000Z");
  const newTariffStartsAt = new Date("2026-01-04T00:00:00.000Z");
  const resolvedDates: Date[] = [];
  const accruedAmounts: string[] = [];
  const repository = {
    loadAccrualContext: async () => ({
      tenantId: TENANT,
      processId: PROCESS,
      enteredAt,
      timezone: "America/Sao_Paulo",
      scope: "PUBLIC_AGREEMENT",
      model: "ROLLING_24H",
      cap: "UNLIMITED",
      dailyServiceCatalogId: SERVICE,
      branchId: BRANCH,
      vehicleCategory: "MOTORCYCLE",
      suspensions: [],
    }),
    maxDailyPeriodSeq: async () => 0,
    accrueDailyCharge: async (input: { unitAmount: string }) => {
      accruedAmounts.push(input.unitAmount);
      return { created: true };
    },
  };
  const service = new ChargeService(repository as never, async (input) => {
    resolvedDates.push(input.date);
    const unitPrice = input.date < newTariffStartsAt ? 17 : 43;
    return {
      id: unitPrice === 17
        ? "50000000-0000-4000-8000-000000000001"
        : "50000000-0000-4000-8000-000000000002",
      unitPrice,
      currency: "BRL",
    } as never;
  });

  const result = await service.accrueProcess(TENANT, PROCESS, new Date("2026-01-06T13:00:00.000Z"));

  assert.ok(result.accrued > 1, "a regressão deve exercitar vários períodos");
  assert.equal(resolvedDates.length, result.accrued);
  assert.ok(resolvedDates.every((date) => date.getTime() === enteredAt.getTime()));
  assert.deepEqual(accruedAmounts, Array.from({ length: result.accrued }, () => "17.00"));
});

test("B-LEG-M12-05: entrada avisa quando falta tarifa da filial e categoria", async () => {
  const repository = {
    loadAccrualContext: async () => ({
      tenantId: TENANT,
      processId: PROCESS,
      enteredAt: new Date("2026-01-02T12:00:00.000Z"),
      timezone: "America/Sao_Paulo",
      scope: "PUBLIC_AGREEMENT",
      model: "ROLLING_24H",
      cap: "UNLIMITED",
      dailyServiceCatalogId: SERVICE,
      branchId: BRANCH,
      vehicleCategory: "TRUCK",
      suspensions: [],
    }),
  };
  const service = new ChargeService(repository as never, async () => undefined);

  assert.deepEqual(await service.getEntryTariffWarning(TENANT, PROCESS), {
    code: "NO_CURRENT_TARIFF",
    message: "Não há tarifa vigente para a filial e a categoria do veículo.",
  });
});

test("B-LEG-M12-05: controller devolve warnings ao entrar em custódia ativa sem tarifa", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const impoundService = createMemoryImpoundService();
  const actor = {
    tenantId: TENANT,
    userId: "60000000-0000-4000-8000-000000000001",
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "impound:transition"],
  } as const;
  const profileId = "70000000-0000-4000-8000-000000000001";
  getMemoryChargeRepositoryForTests().setProfileForTests(TENANT, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: SERVICE,
  });
  const process = await impoundService.create(actor, withVehicleType(actor, {
    profile_id: profileId,
    origin_authority: "Autoridade de teste",
    vehicle_plate: "ABC1D23",
    vehicle_category: "MOTORCYCLE",
    // B-LEG-M12-12 — mínimo da entrada manual (RN-PP-016) exigido pelo servidor.
    vehicle_brand: "Fiat",
    owner_name: "Proprietario de teste",
    vehicle_model: "Uno",
    vehicle_color: "Prata",
    removal_document_number: "REM-2026-0001",
    yard_id: "80000000-0000-4000-8000-000000000001",
  }));
  const transitioned = {
    ...process,
    status: "ACTIVE_CUSTODY" as const,
    enteredAt: new Date("2026-01-02T12:00:00.000Z"),
  };
  const controller = new ImpoundController(async () => ({
    transition: async () => transitioned,
  }) as never);
  const request = {
    params: { processId: process.id },
    body: { to: "ACTIVE_CUSTODY" },
    tenantContext: actor,
    method: "POST",
    path: `/api/v1/impound-processes/${process.id}/transitions`,
  } as unknown as Request;

  const response = await controller.transition(request);

  assert.deepEqual(response.data.warnings, [{
    code: "NO_CURRENT_TARIFF",
    message: "Não há tarifa vigente para a filial e a categoria do veículo.",
  }]);
});

test("B-LEG-M12-05: moto e caminhão da mesma filial recebem preços distintos", async () => {
  const prices = new Map([
    [`${BRANCH}:MOTORCYCLE`, 17],
    [`${BRANCH}:TRUCK`, 43],
  ]);
  const scopedResolver = async (input: { branchId: string | null; vehicleCategory: string | null }) =>
    new Set(input.branchId && input.vehicleCategory && prices.has(`${input.branchId}:${input.vehicleCategory}`)
      ? [`${input.branchId}:${input.vehicleCategory}`]
      : []);
  const tariffRepo = {
    findApplicable: async (_tenantId: string, _serviceId: string, _customerId: string | undefined, ids: ReadonlySet<string>) => {
      const key = [...ids][0];
      const unitPrice = key ? prices.get(key) : undefined;
      return unitPrice === undefined ? undefined : { id: key, unitPrice, currency: "BRL" };
    },
  };
  const common = { tenantId: TENANT, serviceCatalogId: SERVICE, branchId: BRANCH, scope: "PUBLIC_AGREEMENT" as const, date: new Date("2026-01-02T12:00:00.000Z") };

  const motorcycle = await resolveTariff(tariffRepo as never, scopedResolver as never, { ...common, vehicleCategory: "MOTORCYCLE" });
  const truck = await resolveTariff(tariffRepo as never, scopedResolver as never, { ...common, vehicleCategory: "TRUCK" });

  assert.equal(motorcycle?.unitPrice, 17);
  assert.equal(truck?.unitPrice, 43);
});
