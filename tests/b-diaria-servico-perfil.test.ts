import assert from "node:assert/strict";
import { test } from "node:test";
import { InMemoryTariffRepository } from "../src/modules/tariffs/tariff.repository.js";
import { resolveTariff, type ResolveTariffInput } from "../src/modules/tariffs/tariff-resolution.js";

test("preço por unidade ou valor nunca vira diária", async () => {
  const repo = new InMemoryTariffRepository();
  const date = new Date("2026-12-28T12:00:00Z");
  const input: ResolveTariffInput = {
    tenantId: "org",
    serviceCatalogId: "service",
    scope: "PUBLIC_AGREEMENT",
    vehicleCategory: "CAR",
    date,
  };
  const resolve = (request: ResolveTariffInput) => resolveTariff(repo, async ({ scope, vehicleCategory }) => {
    if (scope === "PUBLIC_AGREEMENT" && vehicleCategory === "CAR") return new Set(["specific"]);
    if (scope === null && vehicleCategory === null) return new Set(["general"]);
    return new Set<string>();
  }, request);
  const common = { tenantId: "org", currency: "BRL", origin: "test", status: "active", validFrom: date };
  const daily = await repo.create({
    ...common, priceTableId: "general", serviceCatalogId: "service", billingMode: "DAILY", unitPrice: 40,
  });
  for (const mode of ["UNIT", "AMOUNT", undefined, "DAILY"] as const) {
    const specific = await repo.create({
      ...common,
      priceTableId: "specific",
      serviceCatalogId: mode === "DAILY" ? undefined : "service",
      appliesToAllServices: mode === "DAILY",
      billingMode: mode,
      unitPrice: 95,
    });
    assert.equal((await resolve(input))?.id, specific.id);
    const selected = await resolve({ ...input, billingMode: "DAILY" });
    assert.equal(selected?.unitPrice, 40, `modalidade específica: ${mode}`);
    assert.equal(selected?.id, daily.id);
    await repo.update({ tenantId: "org", tariffId: specific.id, isActive: false });
  }
  await repo.update({ tenantId: "org", tariffId: daily.id, isActive: false });
  assert.equal(await resolve({ ...input, billingMode: "DAILY" }), undefined);
});
