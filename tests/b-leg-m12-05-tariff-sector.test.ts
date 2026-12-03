import assert from "node:assert/strict";
import test from "node:test";

import { ChargeService } from "../src/modules/charging/charge.service.js";
import { resolveTariff } from "../src/modules/tariffs/tariff-resolution.js";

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
