import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";

import { createFuelLogRouter } from "../src/modules/fuel-logs/fuel-log.routes.js";
import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import { FuelLogService } from "../src/modules/fuel-logs/fuel-log.service.js";
import type { CreateFuelLogInput, FuelLogSummary } from "../src/modules/fuel-logs/fuel-log.types.js";
import { grantFleetScreensForRouteTests } from "./helpers/fleet-screen-test-grants.js";

grantFleetScreensForRouteTests();

const vehicleA = randomUUID();
const vehicleB = randomUUID();
const userId = randomUUID();
const filters = `vehicle_id=${vehicleA}&from=2026-07-31T03:00:00Z&to=2026-08-01T02:00:00Z&is_active=true&search=ROTA`;
const fullAccess = "fuel_logs:read,screen:fleet.fuel";

function seedLogs(tenantId: string): CreateFuelLogInput[] {
  const common = { tenantId, fuelType: "diesel", odometer: 1000, stationType: "external" } as const;
  const july = { ...common, vehicleId: vehicleA, fueledAt: new Date("2026-08-01T02:00:00Z") };
  const august = { ...common, vehicleId: vehicleB, fueledAt: new Date("2026-08-01T03:00:00Z") };
  return Array.from({ length: 40 }, () => [
    { ...july, station: "Posto Rota", paymentMode: "on_account" as const, liters: 10.25, totalValue: 51.27 },
    { ...july, station: "Posto Central", notes: "Rota", paymentMode: "fleet_card" as const, liters: 30.75, totalValue: 184.51 },
    { ...august, isActive: false, liters: 20.125, totalValue: 100.11 },
  ]).flat();
}

async function withFuelApi(
  service: FuelLogService,
  tenantId: string,
  run: (get: (path: string, permissions?: string) => Promise<Response>) => Promise<void>,
) {
  const app = express();
  app.use("/api/v1", createFuelLogRouter(async () => service));
  const server = app.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const { port } = server.address() as AddressInfo;
    await run((path, permissions = fullAccess) => fetch(`http://127.0.0.1:${port}/api/v1/fuel-logs${path}`, {
      headers: {
        "x-tenant-id": tenantId,
        "x-user-id": userId,
        "x-role": "tenant_admin",
        "x-permissions": permissions,
      },
    }));
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function readSummary(response: Response): Promise<FuelLogSummary> {
  const body = await response.json();
  assert.equal(response.status, 200, JSON.stringify(body));
  return body.data;
}

const onAccount = { totalValueCents: 205080, liters: 410, averagePricePerLiter: 5 };
const fleetCard = { totalValueCents: 738040, liters: 1230, averagePricePerLiter: 6 };
const legacy = { totalValueCents: 400440, liters: 805, averagePricePerLiter: 4.97 };
const july = { totalValueCents: 943120, liters: 1640, averagePricePerLiter: 5.75 };

test("[FI-10] resumo soma os 120 abastecimentos fora da página e das páginas vazias", async () => {
  const tenantId = randomUUID();
  const repo = new InMemoryFuelLogRepository();
  for (const row of seedLogs(tenantId)) await repo.create(row);

  await withFuelApi(new FuelLogService(repo), tenantId, async (get) => {
    const response = await get("?limit=20");
    assert.equal(response.status, 200);
    const page = await response.json();
    assert.equal(page.items.length, 20);
    assert.equal(page.pagination.total, 120);
    const summary = await readSummary(await get("/summary?limit=20"));
    assert.equal(summary.totalValueCents, 1343560);
    assert.equal(summary.liters, 2445);
    assert.equal(summary.averagePricePerLiter, 5.5);
    assert.deepEqual(summary.byMonth, [
      { month: "2026-07", ...july },
      { month: "2026-08", ...legacy },
    ]);
    assert.deepEqual(new Map(summary.byVehicle.map(({ vehicleId, ...totals }) => [vehicleId, totals])),
      new Map([[vehicleA, july], [vehicleB, legacy]]));
    assert.deepEqual(summary.byStation, [
      { station: null, ...legacy },
      { station: "Posto Central", ...fleetCard },
      { station: "Posto Rota", ...onAccount },
    ]);
    assert.deepEqual(summary.byPaymentMode, [
      { paymentMode: "fleet_card", ...fleetCard },
      { paymentMode: "not_informed", ...legacy },
      { paymentMode: "on_account", ...onAccount },
    ]);
    assert.deepEqual(await readSummary(await get("/summary?limit=20&offset=999")), summary);

    const filtered = await readSummary(await get(`/summary?${filters}&limit=20&offset=20`));
    const filteredPage = await get(`?${filters}&limit=20&offset=20`);
    assert.equal(filteredPage.status, 200);
    assert.equal((await filteredPage.json()).pagination.total, 80);
    assert.equal(filtered.totalValueCents, july.totalValueCents);
    assert.equal(filtered.liters, july.liters);
    assert.equal(filtered.averagePricePerLiter, july.averagePricePerLiter);
    for (const filter of [`vehicleId=${vehicleA}`, "to=2026-08-01T02:00:00Z", "isActive=true", "search=rota"]) {
      assert.deepEqual(await readSummary(await get(`/summary?${filter}`)), filtered, filter);
    }
    for (const filter of ["from=2026-08-01T03:00:00Z", "is_active=false"]) {
      assert.equal((await readSummary(await get(`/summary?${filter}`))).totalValueCents, legacy.totalValueCents, filter);
    }
    for (const filter of ["station=Posto%20Rota", "payment_mode=on_account"]) {
      const filteredResponse = await get(`?${filter}`);
      assert.equal(filteredResponse.status, 200);
      assert.equal((await filteredResponse.json()).pagination.total, 40);
      assert.equal((await readSummary(await get(`/summary?${filter}`))).totalValueCents, onAccount.totalValueCents);
    }
    assert.equal((await get("/summary?payment_mode=invalid")).status, 400);
    assert.deepEqual(await readSummary(await get("/summary?search=sem-registros")), {
      totalValueCents: 0, liters: 0, averagePricePerLiter: null,
      byMonth: [], byVehicle: [], byStation: [], byPaymentMode: [],
    });
  });
});

function fractionalCentLog(tenantId: string) {
  return {
    tenantId,
    vehicleId: vehicleA,
    fueledAt: new Date("2026-08-01T03:00:00Z"),
    fuelType: "diesel",
    odometer: 1000,
    stationType: "external",
    station: "Posto Fracionado",
    paymentMode: "fleet_card",
    liters: 0.1,
    totalValue: 10.004,
  } satisfies CreateFuelLogInput;
}

const fractionalCentTotals = { totalValueCents: 1000, liters: 0.1, averagePricePerLiter: 100.04 };
const fractionalCentSummary: FuelLogSummary = {
  ...fractionalCentTotals,
  byMonth: [{ month: "2026-08", ...fractionalCentTotals }],
  byVehicle: [{ vehicleId: vehicleA, ...fractionalCentTotals }],
  byStation: [{ station: "Posto Fracionado", ...fractionalCentTotals }],
  byPaymentMode: [{ paymentMode: "fleet_card", ...fractionalCentTotals }],
};

test("[FI-10 G-1] preço médio usa o valor exato antes do arredondamento", async () => {
  const tenantId = randomUUID();
  const repo = new InMemoryFuelLogRepository();
  await repo.create(fractionalCentLog(tenantId));

  await withFuelApi(new FuelLogService(repo), tenantId, async (get) => {
    assert.deepEqual(await readSummary(await get("/summary")), fractionalCentSummary);
  });
});

test("[FI-11] resumo exige as duas permissões da lista", async () => {
  await withFuelApi(new FuelLogService(new InMemoryFuelLogRepository()), randomUUID(), async (get) => {
    for (const permission of ["fuel_logs:read", "screen:fleet.fuel", "financial_titles:read"]) {
      const response = await get("/summary", permission);
      assert.equal(response.status, 403, permission);
      assert.equal((await response.json()).error.reason, "permission_required", permission);
    }
  });
});

// The backend job runs this file with migrated PostgreSQL even in memory mode.
// The local command exercises only the in-memory HTTP tests.
if (process.env.GITHUB_ACTIONS === "true") {
  test("[FI-10 Prisma] resumo e filtros coincidem com memória e com a soma do banco", async () => {
    const databaseUrl = process.env.DATABASE_URL;
    assert.ok(databaseUrl, "O backend do GitHub precisa de PostgreSQL migrado");
    const [{ createPrismaClient }, { withTenantRls }, { RlsPrismaFuelLogRepository }] = await Promise.all([
      import("../src/database/pg-connection.js"),
      import("../src/database/rls.js"),
      import("../src/modules/fuel-logs/fuel-log-prisma.repository.js"),
    ]);
    const db = createPrismaClient(databaseUrl);
    const tenantId = randomUUID();
    try {
      await db.tenant.create({ data: { id: tenantId, name: "Resumo de abastecimento", slug: `fuel-${tenantId}` } });
      try {
        const rows = seedLogs(tenantId);
        const memoryRepo = new InMemoryFuelLogRepository();
        for (const row of rows) await memoryRepo.create(row);
        const storedTotal = await withTenantRls(db, tenantId, async (tx) => {
          await tx.vehicle.createMany({ data: [
            { id: vehicleA, tenant_id: tenantId, plate: "ABC1D23", model: "Viatura A" },
            { id: vehicleB, tenant_id: tenantId, plate: "ABC2D34", model: "Viatura B" },
          ] });
          await tx.fuelLog.createMany({ data: rows.map((row) => ({
            tenant_id: tenantId,
            vehicle_id: row.vehicleId,
            fueled_at: row.fueledAt,
            fuel_type: row.fuelType,
            liters: row.liters,
            total_value: row.totalValue,
            odometer: row.odometer,
            station: row.station,
            notes: row.notes,
            payment_mode: row.paymentMode,
            is_active: row.isActive,
          })) });
          return tx.fuelLog.aggregate({ where: { tenant_id: tenantId }, _sum: { total_value: true } });
        });
        const prismaRepo = new RlsPrismaFuelLogRepository(db);
        const actor = { tenantId, userId, roles: [], permissions: [] };
        const storedSummary = await prismaRepo.summarize({ tenantId });
        assert.equal(storedSummary.totalValueCents, storedTotal._sum.total_value?.times(100).toNumber());
        const memoryService = new FuelLogService(memoryRepo);
        const prismaService = new FuelLogService(prismaRepo);
        for (const query of [
          { limit: "20" },
          { ...Object.fromEntries(new URLSearchParams(filters)), limit: "20", offset: "20" },
          { is_active: "false" },
          { search: "sem-registros" },
        ]) {
          assert.deepEqual(await prismaService.summary(actor, query), await memoryService.summary(actor, query));
        }

        const row = fractionalCentLog(tenantId);
        await memoryRepo.create(row);
        await prismaRepo.create(row);
        const query = { search: row.station };
        const memorySummary = await memoryService.summary(actor, query);
        assert.deepEqual(memorySummary, fractionalCentSummary);
        assert.deepEqual(await prismaService.summary(actor, query), memorySummary);
      } finally {
        await withTenantRls(db, tenantId, async (tx) => {
          await tx.fuelLog.deleteMany({ where: { tenant_id: tenantId } });
          await tx.vehicle.deleteMany({ where: { tenant_id: tenantId } });
        });
        await db.tenant.delete({ where: { id: tenantId } });
      }
    } finally {
      await db.$disconnect();
    }
  });
}
