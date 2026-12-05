import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { getMemoryBranchRepositoryForTests, resetBranchRuntimeForTests } from "../src/modules/branches/branch.service.js";
import { createMemoryChargeService, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import type { UserAccessScopeReader } from "../src/modules/core-saas/access-scope/user-access-scope.js";
import { toEntryChargePreviewDto } from "../src/modules/impound/impound.dto.js";
import {
  ImpoundService,
  NO_CURRENT_TARIFF_MESSAGE,
  getMemoryImpoundRepositoryForTests,
  resetImpoundRuntimeForTests,
} from "../src/modules/impound/impound.service.js";
import { ImpoundError, type ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import {
  getMemoryServiceCatalogRepositoryForTests,
  resetServiceCatalogRuntimeForTests,
} from "../src/modules/service-catalog/service-catalog.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { resetVehicleTypeRuntimeForTests } from "../src/modules/vehicle-types/vehicle-types.service.js";

// B-LEG-M12-12C (fatia 2) — prévia dos itens de cobrança da entrada: remoção sugerida pelo perfil (Q7 = A) e diária
// sugerida pelo tipo de veículo, com as MESMAS entradas do motor de diárias. Dados sintéticos; preços fictícios.

const DAY_MS = 86_400_000;

type Ctx = { readonly actor: ImpoundActorContext; readonly profileId: string; readonly yardId: string };

function resetAll(): void {
  resetImpoundRuntimeForTests();
  resetBranchRuntimeForTests();
  resetVehicleTypeRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetServiceCatalogRuntimeForTests();
}

function scenario(yardBranchId?: string): Ctx {
  resetAll();
  const actor: ImpoundActorContext = {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["manager"],
    permissions: ["impound:read", "impound:create", "charging:read", "charging:create"],
  };
  const ctx = { actor, profileId: randomUUID(), yardId: randomUUID() };
  getMemoryBranchRepositoryForTests().registerYardForTests(actor.tenantId, ctx.yardId, yardBranchId);
  return ctx;
}

function service(accessScopes?: UserAccessScopeReader): ImpoundService {
  return new ImpoundService(getMemoryImpoundRepositoryForTests(), undefined, accessScopes);
}

async function seedCatalog(tenantId: string, name: string): Promise<string> {
  return (await getMemoryServiceCatalogRepositoryForTests().create({ tenantId, name, requiresDestination: false, status: "active" })).id;
}

async function seedTariff(
  tenantId: string,
  serviceCatalogId: string,
  unitPrice: number,
  table: { readonly vehicleCategory?: string; readonly branchId?: string; readonly validFrom?: Date; readonly validTo?: Date } = {},
  billingMode: "AMOUNT" | "DAILY" = "AMOUNT",
): Promise<string> {
  const priceTable = await getMemoryPriceTableRepositoryForTests().create({
    tenantId,
    name: `Tabela ${randomUUID().slice(0, 6)}`,
    currency: "BRL",
    version: 1,
    status: "published",
    ...table,
  });
  return (
    await getMemoryTariffRepositoryForTests().create({
      tenantId,
      priceTableId: priceTable.id,
      serviceCatalogId,
      name: `Tarifa ${randomUUID().slice(0, 4)}`,
      unitPrice,
      currency: "BRL",
      origin: "test",
      status: "active",
      billingMode,
    })
  ).id;
}

function query(ctx: Ctx, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { profile_id: ctx.profileId, yard_id: ctx.yardId, ...extra };
}

const isError = (status: number, reason: string, field?: string) => (error: unknown) =>
  error instanceof ImpoundError && error.statusCode === status && error.reason === reason && (field === undefined || error.field === field);

test("T-U22: perfil com catálogo de remoção e tarifa publicada ⇒ items[0] REMOVAL com o unitário da tarifa, 'Por valor'", async () => {
  const ctx = scenario();
  const removal = await seedCatalog(ctx.actor.tenantId, "Remoção");
  getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(ctx.actor.tenantId, ctx.profileId, removal);
  const tariffId = await seedTariff(ctx.actor.tenantId, removal, 210);
  const preview = await service().previewEntryCharges(ctx.actor, query(ctx));
  assert.equal(preview.items.length, 1);
  const [item] = preview.items;
  assert.deepEqual(
    { kind: item?.kind, kindLabel: item?.kindLabel, unitAmount: item?.unitAmount, totalAmount: item?.totalAmount, tariffId: item?.tariffId, serviceCatalogId: item?.serviceCatalogId, billingModeLabel: item?.billingModeLabel, quantity: item?.quantity },
    { kind: "REMOVAL", kindLabel: "Remoção", unitAmount: "210.00", totalAmount: "210.00", tariffId, serviceCatalogId: removal, billingModeLabel: "Por valor", quantity: "1" },
  );
});

test("T-U23: diária do perfil + tarifa por categoria ⇒ daily.unitAmount da tarifa da categoria, previewOnly, 'Por dia'", async () => {
  const ctx = scenario();
  const daily = await seedCatalog(ctx.actor.tenantId, "Diária");
  getMemoryImpoundRepositoryForTests().setEntryPricingProfileForTests(ctx.actor.tenantId, ctx.profileId, { scope: "PUBLIC_AGREEMENT", dailyServiceCatalogId: daily });
  await seedTariff(ctx.actor.tenantId, daily, 30, {}, "DAILY");
  const truckTariff = await seedTariff(ctx.actor.tenantId, daily, 48, { vehicleCategory: "TRUCK" }, "DAILY");
  const preview = await service().previewEntryCharges(ctx.actor, query(ctx, { vehicle_category: "TRUCK" }));
  assert.equal(preview.daily?.unitAmount, "48.00");
  assert.equal(preview.daily?.tariffId, truckTariff);
  assert.equal(preview.daily?.previewOnly, true);
  assert.equal(preview.daily?.billingModeLabel, "Por dia");
  assert.equal(preview.daily?.serviceCatalogName, "Diária");
  const generic = await service().previewEntryCharges(ctx.actor, query(ctx, { vehicle_category: "CAR" }));
  assert.equal(generic.daily?.unitAmount, "30.00", "controle: sem tabela da categoria, vale a geral");
});

test("T-U24: sem tarifa vigente ⇒ daily null e o aviso com a MESMA frase de ChargeService.getEntryTariffWarning", async () => {
  const ctx = scenario();
  const preview = await service().previewEntryCharges(ctx.actor, query(ctx));
  assert.equal(preview.daily, null);
  assert.deepEqual(preview.items, []);
  const fromCharging = await createMemoryChargeService().getEntryTariffWarning(ctx.actor.tenantId, randomUUID());
  const tariffWarning = preview.warnings.find((warning) => warning.code === "NO_CURRENT_TARIFF");
  assert.equal(tariffWarning?.message, fromCharging?.message);
  assert.equal(tariffWarning?.message, NO_CURRENT_TARIFF_MESSAGE);
  assert.ok(preview.warnings.some((warning) => warning.code === "NO_REMOVAL_SERVICE"));
});

test("T-U25: dois catálogos no mesmo perfil ⇒ vence created_at ASC, id ASC (determinístico)", async () => {
  const ctx = scenario();
  const repo = getMemoryServiceCatalogRepositoryForTests();
  const first = await seedCatalog(ctx.actor.tenantId, "Remoção A");
  const second = await seedCatalog(ctx.actor.tenantId, "Remoção B");
  const [smaller, greater] = [first, second].sort();
  for (const id of [first, second]) {
    getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(ctx.actor.tenantId, ctx.profileId, id);
    await seedTariff(ctx.actor.tenantId, id, id === smaller ? 111 : 222);
  }
  const setCreatedAt = async (id: string, at: Date) => Object.assign((await repo.findById(ctx.actor.tenantId, id)) as object, { createdAt: at });

  // Mesmo created_at ⇒ desempata pelo id ASC.
  const same = new Date("2026-01-01T00:00:00.000Z");
  await setCreatedAt(smaller!, same);
  await setCreatedAt(greater!, same);
  assert.equal((await service().previewEntryCharges(ctx.actor, query(ctx))).items[0]?.serviceCatalogId, smaller);

  // created_at vem antes do id: o mais antigo vence mesmo com o id maior.
  await setCreatedAt(greater!, new Date("2025-01-01T00:00:00.000Z"));
  assert.equal((await service().previewEntryCharges(ctx.actor, query(ctx))).items[0]?.serviceCatalogId, greater);
});

test("T-U26: pátio com filial própria + outra filial na query ⇒ a resolução usa a filial do PÁTIO", async () => {
  const yardBranch = randomUUID();
  const ctx = scenario(yardBranch);
  const queryBranch = randomUUID();
  const removal = await seedCatalog(ctx.actor.tenantId, "Remoção");
  getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(ctx.actor.tenantId, ctx.profileId, removal);
  const yardTariff = await seedTariff(ctx.actor.tenantId, removal, 210, { branchId: yardBranch });
  await seedTariff(ctx.actor.tenantId, removal, 300, { branchId: queryBranch });
  const preview = await service().previewEntryCharges(ctx.actor, query(ctx, { branch_id: queryBranch }));
  assert.equal(preview.items[0]?.tariffId, yardTariff);
  assert.equal(preview.items[0]?.unitAmount, "210.00");
});

test("T-U27: pátio fora do recorte do ator ⇒ 404 not_found", async () => {
  const ctx = scenario();
  const scoped: UserAccessScopeReader = { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: randomUUID() }] as never };
  await assert.rejects(() => service(scoped).previewEntryCharges(ctx.actor, query(ctx)), isError(404, "not_found"));
});

test("T-U28: entered_at futuro na query ⇒ 422 entry_date_in_future", async () => {
  const ctx = scenario();
  await assert.rejects(
    () => service().previewEntryCharges(ctx.actor, query(ctx, { entered_at: new Date(Date.now() + 2 * 60 * 60_000).toISOString() })),
    isError(422, "entry_date_in_future", "enteredAt"),
  );
});

test("T-U29: entered_at informado ⇒ a tarifa é a vigente NAQUELA data (tabela de hoje exclui a data)", async () => {
  const ctx = scenario();
  const removal = await seedCatalog(ctx.actor.tenantId, "Remoção");
  getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(ctx.actor.tenantId, ctx.profileId, removal);
  const boundary = new Date(Date.now() - DAY_MS);
  const oldTariff = await seedTariff(ctx.actor.tenantId, removal, 100, { validTo: new Date(boundary.getTime() - 1) });
  const currentTariff = await seedTariff(ctx.actor.tenantId, removal, 150, { validFrom: boundary });
  const declared = new Date(Date.now() - 3 * DAY_MS);
  const past = await service().previewEntryCharges(ctx.actor, query(ctx, { entered_at: declared.toISOString() }));
  assert.equal(past.items[0]?.tariffId, oldTariff);
  assert.equal(past.items[0]?.unitAmount, "100.00");
  assert.equal(past.entryDate.toISOString(), declared.toISOString());
  const today = await service().previewEntryCharges(ctx.actor, query(ctx));
  assert.equal(today.items[0]?.tariffId, currentTariff, "controle: sem data declarada, vale a de hoje");
});

test("T-U30: sem profile_id ⇒ 400 invalid_uuid no campo profileId", async () => {
  const ctx = scenario();
  await assert.rejects(() => service().previewEntryCharges(ctx.actor, { yard_id: ctx.yardId }), isError(400, "invalid_uuid", "profileId"));
  await assert.rejects(() => service().previewEntryCharges(ctx.actor, { profile_id: ctx.profileId }), isError(400, "invalid_uuid", "yardId"));
});

test("T-U35 (prévia): o DTO da prévia é allowlist — sem tenant_id e com dinheiro em string", async () => {
  const ctx = scenario();
  const removal = await seedCatalog(ctx.actor.tenantId, "Remoção");
  getMemoryImpoundRepositoryForTests().linkRemovalCatalogForTests(ctx.actor.tenantId, ctx.profileId, removal);
  await seedTariff(ctx.actor.tenantId, removal, 210);
  const dto = toEntryChargePreviewDto(await service().previewEntryCharges(ctx.actor, query(ctx)));
  const text = JSON.stringify(dto);
  assert.equal(text.includes(ctx.actor.tenantId), false);
  assert.doesNotMatch(text, /tenant/i);
  assert.equal(typeof dto.items[0]?.unitAmount, "string");
  assert.equal(typeof dto.items[0]?.totalAmount, "string");
});
