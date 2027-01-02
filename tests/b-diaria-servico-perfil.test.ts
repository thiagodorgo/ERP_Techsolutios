import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import express, { type Request } from "express";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { describeCoverageGaps, matchesDailyFilter } from "../frontend/src/modules/patios/profiles/daily-service.js";
import { adaptDailyServicesResponse, adaptProfileDetailResponse, adaptProfilesResponse } from "../frontend/src/modules/patios/profiles/profiles.adapter.js";
import { getMemoryBranchRepositoryForTests } from "../src/modules/branches/branch.service.js";
import { toChargeStatementDto } from "../src/modules/charging/charge.dto.js";
import { createMemoryChargeService, getMemoryChargeRepositoryForTests, prepareSettlementInUnit } from "../src/modules/charging/charge.service.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { createMemoryReleaseService, getMemoryReleaseRepositoryForTests } from "../src/modules/release/release.service.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { deriveBusinessDate, deriveCompetencia } from "../src/config/business-time.js";
import { getMemoryFinancialTitleRepositoryForTests } from "../src/modules/financial-titles/financial-title.service.js";
import { createMemorySettlementUnitRunner, dailyNetCents, isExigibleCharge, settledLedgerCents } from "../src/modules/charging/charge.repository.js";
import { postSettlementMoneyInUnit } from "../src/modules/charging/charge.settlement-core.js";
import { registerOnlineIngressInUnit } from "../src/modules/impound-payments/impound-payment.online-money.js";
import { resolveBillableFiscalKeys } from "../src/modules/fiscal/fiscal-charge-link.js";
import { ImpoundService, getMemoryImpoundRepositoryForTests } from "../src/modules/impound/impound.service.js";
import { JurisdictionController } from "../src/modules/jurisdiction/jurisdiction.controller.js";
import { createMemoryJurisdictionService, getMemoryJurisdictionRepositoryForTests, JurisdictionService } from "../src/modules/jurisdiction/jurisdiction.service.js";
import type { JurisdictionActorContext } from "../src/modules/jurisdiction/jurisdiction.types.js";
import { getMemoryPriceTableRepositoryForTests } from "../src/modules/price-tables/price-table.service.js";
import { createMemoryServiceCatalogService, getMemoryServiceCatalogRepositoryForTests, ServiceCatalogService } from "../src/modules/service-catalog/service-catalog.service.js";
import { getMemoryTariffRepositoryForTests } from "../src/modules/tariffs/tariff.service.js";
import type { PriceTable } from "../src/modules/price-tables/price-table.types.js";
import { createServiceCatalogRouter } from "../src/modules/service-catalog/service-catalog.routes.js";
import { ServiceCatalogController } from "../src/modules/service-catalog/service-catalog.controller.js";
import { getMemoryYardRepositoryForTests } from "../src/modules/yard/yard.service.js";
import type { TariffBillingMode } from "../src/modules/tariffs/tariff.types.js";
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

const profileBody = { name: "Convênio de teste", scope: "PUBLIC_AGREEMENT", applies_to_all_yards: true };
const catalog = getMemoryServiceCatalogRepositoryForTests();
const tables = getMemoryPriceTableRepositoryForTests();
const tariffs = getMemoryTariffRepositoryForTests();
const profiles = createMemoryJurisdictionService();
const DAY = 86_400_000;
const enteredAt = new Date("2026-12-20T12:00:00Z");

function actor(): JurisdictionActorContext {
  return {
    tenantId: randomUUID(),
    userId: randomUUID(),
    roles: ["tenant_admin"],
    permissions: ["jurisdiction:read", "jurisdiction:create", "jurisdiction:update", "impound:create", "impound:read", "charging:read", "charging:project", "charging:create", "charging:settle"],
  };
}

function service(tenantId: string, name: string, isActive = true) {
  return catalog.create({ tenantId, name, requiresDestination: false, status: "active", isActive });
}

async function price(
  tenantId: string,
  serviceCatalogId: string,
  unitPrice: number,
  fields: Partial<Pick<PriceTable, "status" | "scope" | "branchId" | "vehicleCategory" | "validFrom" | "validTo">> = {},
  billingMode: TariffBillingMode = "DAILY",
  isActive = true,
) {
  const table = await tables.create({ tenantId, name: randomUUID(), version: 1, currency: "BRL", status: "published", ...fields });
  const tariff = await tariffs.create({ tenantId, priceTableId: table.id, serviceCatalogId, unitPrice, billingMode, isActive, status: "active", currency: "BRL", origin: "test" });
  return { table, tariff };
}

function rejected(statusCode: number, reason: string, message?: string) {
  return (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal((error as Error & { statusCode: number }).statusCode, statusCode);
    assert.equal((error as Error & { reason: string }).reason, reason);
    if (message !== undefined) assert.equal(error.message, message);
    return true;
  };
}

async function entered(tenantId: string, dailyServiceCatalogId?: string, storedProfileId?: string, storedYardId?: string) {
  const repo = getMemoryImpoundRepositoryForTests();
  const profileId = storedProfileId ?? randomUUID();
  const yardId = storedYardId ?? randomUUID();
  if (!storedYardId) getMemoryBranchRepositoryForTests().registerYardForTests(tenantId, yardId);
  if (!storedProfileId) repo.setEntryPricingProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", dailyServiceCatalogId });
  const process = await repo.openFromRemovalAtomic({ ownerName: "Pessoa proprietária", vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    tenantId, profileId, yardId: storedYardId, serviceOrderId: randomUUID(), originAuthority: "Autoridade de teste",
    unidentifiedReason: "Aguardando vistoria", completedAt: enteredAt,
  });
  await repo.applyTransition({
    tenantId, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION",
    setEnteredAt: true, setFrozenAt: false,
    event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: enteredAt, actorId: undefined },
  });
  const charges = getMemoryChargeRepositoryForTests();
  if (!storedProfileId) charges.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId });
  charges.setTimezoneForTests(tenantId, process.id, "UTC");
  return { processId: process.id, profileId, yardId, repo };
}

test("todo consumidor da diária usa o seletor", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Serviço");
  const branchId = randomUUID();
  const yard = await getMemoryYardRepositoryForTests().createYard({
    tenantId: who.tenantId, name: "Pátio do convênio", address: "Endereço de teste", timezone: "UTC", branchId,
  });
  await price(who.tenantId, daily.id, 65);
  const { tariff } = await price(who.tenantId, daily.id, 40, { branchId });
  await price(who.tenantId, daily.id, 95, { branchId, scope: "PUBLIC_AGREEMENT" }, "UNIT");
  const profile = await profiles.create(who, profileBody);
  const flow = await entered(who.tenantId, daily.id, profile.id, yard.id);
  const charging = createMemoryChargeService();
  const now = new Date(enteredAt.getTime() + 3 * DAY);
  const preview = await new ImpoundService(flow.repo).previewEntryCharges(who, {
    profile_id: flow.profileId, yard_id: flow.yardId, vehicle_category: "CAR",
  });
  assert.equal(preview.daily?.unitAmount, "40.00");
  assert.equal(preview.daily?.tariffId, tariff.id);
  const statement = await charging.getStatement(who, flow.processId, now, "2026-12-23");
  assert.equal(statement.projection?.lines[0]?.unitAmount, "40.00");
  assert.equal(await charging.getEntryTariffWarning(who.tenantId, flow.processId, now), undefined);
  const accrued = await charging.accrueProcess(who.tenantId, flow.processId, now);
  assert.equal(accrued.accrued, 3);
  const lines = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: who.tenantId, processId: flow.processId });
  assert.deepEqual(lines.map((line) => line.unitAmount), ["40.00", "40.00", "40.00"]);
  const { createMemoryResolveTariff } = await import("../src/modules/tariffs/tariff-resolution.js");
  const keys = await resolveBillableFiscalKeys(who.tenantId, {
    id: flow.yardId, name: "Pátio", branchId, cityIbgeCode: null, active: true,
  }, {
    items: [{ id: daily.id, name: daily.name, active: true }],
    contexts: [{ dailyServiceCatalogId: daily.id, branchId, scope: "PUBLIC_AGREEMENT", vehicleCategory: "CAR" }],
    historical: [],
    resolveTariff: createMemoryResolveTariff(),
  }, enteredAt);
  assert.deepEqual(keys.filter((key) => key.serviceCatalogId === daily.id).map((key) => key.kind), ["REMOVAL", "DAILY", "ADDITIONAL"]);
  for (const [path, count] of [
    ["charging/charge.service.ts", 4],
    ["impound/impound.service.ts", 1],
    ["release/legacy-billed-period-check.service.ts", 1],
    ["fiscal/fiscal-charge-link.ts", 1],
  ] as const) {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL(`../src/modules/${path}`, import.meta.url), "utf8");
    assert.equal([...source.matchAll(/\bresolveDailyTariff\(/g)].length, count, path);
  }
});

test("perfil grava e devolve o serviço de diária", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Diária");
  await price(who.tenantId, daily.id, 40);
  const selected = await profiles.create(who, profileBody);
  const explicit = await profiles.create(who, { ...profileBody, name: "Outro convênio", dailyServiceCatalogId: daily.id });
  assert.equal(selected.dailyServiceCatalogId, daily.id);
  assert.equal(explicit.dailyServiceCatalogId, daily.id);
  const read = await profiles.get(who, selected.id, false);
  assert.equal(read.dailyServiceName, daily.name);
  assert.equal(read.dailyServiceCatalogId, daily.id);
});

test("sem serviço de diária o perfil não nasce", async () => {
  const who = actor();
  const required = "daily_service_required";
  await assert.rejects(profiles.create(who, profileBody), rejected(422, required, "Cadastre um serviço com tarifa por diária antes de salvar o perfil."));
  await assert.rejects(profiles.create(who, { ...profileBody, active: false }), rejected(422, required));
  const first = await service(who.tenantId, "Diária A");
  const second = await service(who.tenantId, "Diária B");
  for (const item of [first, second]) await price(who.tenantId, item.id, 40);
  await assert.rejects(profiles.create(who, profileBody), rejected(422, required, "Escolha o serviço de diária deste perfil."));
  await assert.rejects(profiles.create(who, { ...profileBody, daily_service_catalog_id: null }), rejected(422, required));
  assert.equal((await profiles.list(who, {})).total, 0);
  const saved = await profiles.create(who, { ...profileBody, daily_service_catalog_id: first.id });
  await assert.rejects(profiles.update(who, saved.id, { dailyServiceCatalogId: null }), rejected(422, required));
  assert.equal((await profiles.get(who, saved.id)).dailyServiceCatalogId, first.id);
});

test("serviço inelegível é recusado", async () => {
  const who = actor();
  const inactive = await service(who.tenantId, "Inativo", false);
  await price(who.tenantId, inactive.id, 40);
  const byStatus = await service(who.tenantId, "Status inativo");
  await catalog.update({ tenantId: who.tenantId, serviceId: byStatus.id, status: "inactive" });
  await price(who.tenantId, byStatus.id, 40);
  const wrongMode = await service(who.tenantId, "Unitário");
  await price(who.tenantId, wrongMode.id, 90, {}, "UNIT");
  const draft = await service(who.tenantId, "Rascunho");
  await price(who.tenantId, draft.id, 40, { status: "draft" });
  const wrongScope = await service(who.tenantId, "Escopo incompatível");
  await price(who.tenantId, wrongScope.id, 40, { scope: "PRIVATE_CONTRACT" });
  const inactivePrice = await service(who.tenantId, "Tarifa inativa");
  await price(who.tenantId, inactivePrice.id, 40, {}, "DAILY", false);
  for (const id of [randomUUID(), inactive.id, byStatus.id, wrongMode.id, draft.id, wrongScope.id, inactivePrice.id]) {
    await assert.rejects(profiles.create(who, { ...profileBody, daily_service_catalog_id: id }),
      rejected(422, "daily_service_invalid", "Escolha um serviço ativo com tarifa por diária para este perfil."));
  }
});

test("lacunas de preço aparecem por filial e categoria", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Diária");
  const branchId = randomUUID();
  const otherBranch = randomUUID();
  for (const id of [branchId, otherBranch]) {
    await getMemoryYardRepositoryForTests().createYard({
      tenantId: who.tenantId, branchId: id, name: id, address: "Endereço de teste", timezone: "UTC",
    });
  }
  const { table } = await price(who.tenantId, daily.id, 40, { branchId, vehicleCategory: "CAR" });
  const created = await profiles.create(who, profileBody);
  const before = await profiles.get(who, created.id, true);
  assert.equal(before.dailyCoverageGaps?.length, 7);
  assert.ok(before.dailyCoverageGaps?.some((gap) => gap.branchId === otherBranch && gap.vehicleCategory === "CAR"));
  assert.ok(!before.dailyCoverageGaps?.some((gap) => gap.branchId === branchId && gap.vehicleCategory === "CAR"));
  await tables.update({ tenantId: who.tenantId, priceTableId: table.id, status: "archived" }, branchId);
  assert.equal((await profiles.get(who, created.id, true)).dailyCoverageGaps?.length, 8);
});

test("o contrato real da diária chega à tela", async (t) => {
  const who = actor();
  const branch = await getMemoryBranchRepositoryForTests().create({
    tenantId: who.tenantId, name: "Filial Norte", code: "NORTE", kind: "FILIAL", status: "active",
  });
  const yards = getMemoryYardRepositoryForTests();
  await yards.createYard({ tenantId: who.tenantId, branchId: branch.id, name: "Pátio Norte", address: "Endereço de teste", timezone: "UTC" });
  await yards.createYard({ tenantId: who.tenantId, name: "Pátio sem filial", address: "Endereço de teste", timezone: "UTC" });
  const daily = await service(who.tenantId, "Diária de carro");
  await price(who.tenantId, daily.id, 40, { branchId: branch.id, vehicleCategory: "CAR" });
  const linked = await profiles.create(who, profileBody);
  const missing = await getMemoryJurisdictionRepositoryForTests().createProfile({ ...linked, name: "Perfil antigo" });
  const controller = new JurisdictionController(async () => profiles);
  const request = { tenantContext: who, query: { scope: profileBody.scope }, params: { profileId: linked.id } } as unknown as Request;

  await t.test("perfil e opções usam os nomes consumidos pelo adaptador", async () => {
    const profile = adaptProfileDetailResponse(await controller.get(request));
    assert.ok(profile);
    assert.equal(profile.dailyServiceCatalogId, daily.id);
    assert.equal(profile.dailyServiceName, daily.name);
    assert.equal(profile.dailyServiceMissing, false);
    // Pátios criados no mesmo milissegundo não têm ordem garantida: compara o conjunto.
    const motorcycleGaps = profile.dailyCoverageGaps.filter((gap) => gap.category === "MOTORCYCLE");
    assert.equal(motorcycleGaps.length, 2);
    assert.deepEqual([...motorcycleGaps].sort((a, b) => Number(a.branchId === null) - Number(b.branchId === null)), [
      { branchId: branch.id, branchName: branch.name, category: "MOTORCYCLE" },
      { branchId: null, branchName: null, category: "MOTORCYCLE" },
    ]);
    assert.match(describeCoverageGaps(profile.dailyCoverageGaps), /Filial Norte \([^)]*motos/);

    const list = adaptProfilesResponse((await controller.list(request)).body);
    const legacy = list.items.find((item) => item.id === missing.id);
    assert.ok(legacy);
    assert.equal(legacy.dailyServiceName, null);
    assert.ok(matchesDailyFilter(legacy, "missing"));
    assert.ok(matchesDailyFilter(profile, "gaps"));
    assert.deepEqual(adaptDailyServicesResponse(await controller.defaults(request)), {
      options: [{ id: daily.id, name: daily.name }], suggestedDailyServiceId: daily.id,
    });
  });

  await t.test("409 informa os nomes e a atividade dos perfis que usam o serviço", async () => {
    const inactive = await profiles.create(who, { ...profileBody, name: "Perfil inativo", active: false });
    const services = new ServiceCatalogController(async () => createMemoryServiceCatalogService());
    const result = await services.update({
      tenantContext: who, params: { serviceId: daily.id }, body: { is_active: false },
    } as unknown as Request);
    assert.equal(result.status, 409);
    assert.equal(result.body?.error.reason, "service_used_as_daily");
    assert.deepEqual(result.body?.error.details, {
      profiles: [{ name: linked.name, active: true }, { name: inactive.name, active: false }],
    });
  });
});

test("reativar perfil confere o serviço de novo", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Diária");
  const { tariff } = await price(who.tenantId, daily.id, 40);
  const profile = await profiles.create(who, profileBody);
  await tariffs.update({ tenantId: who.tenantId, tariffId: tariff.id, isActive: false });
  assert.equal((await profiles.update(who, profile.id, { owner_notif_days: 15 })).ownerNotifDays, 15);
  assert.equal((await profiles.update(who, profile.id, { active: false })).active, false);
  await assert.rejects(profiles.update(who, profile.id, { active: true }), rejected(422, "daily_service_invalid"));
  assert.equal((await profiles.get(who, profile.id)).active, false);
  await tariffs.update({ tenantId: who.tenantId, tariffId: tariff.id, isActive: true });
  assert.equal((await profiles.update(who, profile.id, { active: true })).active, true);
});

test("serviço usado como diária não é desativado", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Diária");
  await price(who.tenantId, daily.id, 40);
  const profile = await profiles.create(who, profileBody);
  const error = rejected(409, "service_used_as_daily", "Troque o serviço de diária antes de desativá-lo. Perfis: Convênio de teste.");
  const services = createMemoryServiceCatalogService();
  await assert.rejects(services.update(who, daily.id, { is_active: false }), error);
  await profiles.update(who, profile.id, { active: false });
  await assert.rejects(services.update(who, daily.id, { is_active: false }), error);
  await assert.rejects(services.update(who, daily.id, { status: "inactive" }), error);
  const stored = await services.get(who, daily.id);
  assert.equal(stored.isActive, true);
  assert.equal(stored.status, "active");
});

test("entrada sempre passa e avisa o cadastro certo", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Diária");
  const charging = createMemoryChargeService();
  for (const [id, expected] of [[undefined, "NO_DAILY_SERVICE"], [daily.id, "NO_CURRENT_TARIFF"]] as const) {
    const flow = await entered(who.tenantId, id);
    const warning = await charging.getEntryTariffWarning(who.tenantId, flow.processId);
    assert.equal(warning?.code, expected);
    const preview = await new ImpoundService(flow.repo).previewEntryCharges(who, { profile_id: flow.profileId, yard_id: flow.yardId });
    assert.equal(preview.daily, null);
    assert.ok(preview.warnings.some((item) => item.code === expected && item.message === warning.message));
  }
});

test("tarifa retroativa lança os dias que faltavam uma vez", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Diária");
  const flow = await entered(who.tenantId, daily.id);
  const charging = createMemoryChargeService();
  const now = new Date(enteredAt.getTime() + 3 * DAY);
  await price(who.tenantId, daily.id, 55, { scope: "PUBLIC_AGREEMENT", validFrom: new Date(enteredAt.getTime() + DAY) });
  assert.equal((await charging.accrueProcess(who.tenantId, flow.processId, now)).accrued, 0);
  const { tariff } = await price(who.tenantId, daily.id, 40, { validFrom: enteredAt });
  assert.equal((await charging.accrueProcess(who.tenantId, flow.processId, now)).accrued, 3);
  assert.equal((await charging.accrueProcess(who.tenantId, flow.processId, now)).accrued, 0);
  const lines = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: who.tenantId, processId: flow.processId });
  assert.deepEqual(lines.map(({ tariffId, totalAmount }) => [tariffId, totalAmount]), Array.from({ length: 3 }, () => [tariff.id, "40.00"]));
});

test("opções de diária só para quem edita, e a troca é auditada", async () => {
  const who = actor();
  const oldService = await service(who.tenantId, "Diária A");
  await price(who.tenantId, oldService.id, 40);
  const created = await profiles.create(who, profileBody);
  const controller = new JurisdictionController(async () => profiles);
  const request = (context: JurisdictionActorContext) =>
    ({ tenantContext: context, query: { scope: profileBody.scope }, params: { profileId: created.id } }) as unknown as Request;
  const viewer = { ...who, permissions: ["jurisdiction:read"] as const };
  assert.ok(!("dailyServiceOptions" in (await controller.defaults(request(viewer))).data));
  assert.ok(!("dailyCoverageGaps" in (await controller.get(request(viewer))).data));
  const options = (await controller.defaults(request(who))).data;
  assert.deepEqual(Reflect.get(options, "dailyServiceOptions"), [{ id: oldService.id, name: oldService.name }]);
  assert.equal(Reflect.get(options, "suggestedDailyServiceId"), oldService.id);
  assert.ok("dailyCoverageGaps" in (await controller.get(request(who))).data);
  const newService = await service(who.tenantId, "Diária B");
  await price(who.tenantId, newService.id, 45);
  const limited = new JurisdictionService(getMemoryJurisdictionRepositoryForTests(), { listByUserForTenant: async () => [{ scope_type: "YARD", yard_id: randomUUID() }] });
  await assert.rejects(limited.update(who, created.id, { daily_service_catalog_id: newService.id }), rejected(403, "org_scope_forbidden"));
  const updated = await profiles.updateWithChanges(who, created.id, { daily_service_catalog_id: newService.id });
  assert.deepEqual(updated.changes.daily_service_catalog_id, { from: oldService.id, to: newService.id });
});

test("PATCH decide com o perfil relido na unidade de escrita", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Diária");
  await price(who.tenantId, daily.id, 40);
  const created = await profiles.create(who, profileBody);
  const repo = getMemoryJurisdictionRepositoryForTests();
  const wrapped = new Proxy(repo, {
    get(target, property) {
      if (property === "findProfileById") {
        return async () => { throw new Error("leitura fora da unidade de escrita"); };
      }
      const member = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
  const subject = new JurisdictionService(wrapped, { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] });
  assert.equal((await subject.update(who, created.id, { owner_notif_days: 14 })).ownerNotifDays, 14);
});

async function settlementFixture() {
  const who = actor();
  const daily = await service(who.tenantId, "Guarda");
  const yard = await getMemoryYardRepositoryForTests().createYard({ tenantId: who.tenantId, name: "Patio de teste", address: "Rua Um", timezone: "UTC" });
  const flow = await entered(who.tenantId, daily.id, undefined, yard.id);
  const current = (await flow.repo.findProcessById(who.tenantId, flow.processId))!;
  flow.repo.seedProcessForTests({ ...current, status: "ACTIVE_CUSTODY" });
  getMemoryReleaseRepositoryForTests().setProfileRequirementsForTests(who.tenantId, flow.profileId, []);
  const ledger = getMemoryChargeRepositoryForTests();
  const removal = await ledger.createManualCharge({
    tenantId: who.tenantId, processId: flow.processId, kind: "REMOVAL",
    quantity: "1.00", unitAmount: "210.00", totalAmount: "210.00", currency: "BRL", occurredAt: enteredAt,
  });
  const account = await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId: who.tenantId, name: "Conta de teste", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  });
  await getMemoryYardRepositoryForTests().updateYard({ tenantId: who.tenantId, yardId: yard.id, financialAccountId: account.id });
  const charging = createMemoryChargeService();
  const pay = (at: Date, amount: string, chargeIds?: string[]) =>
    charging.settle(who, flow.processId, {
      client_action_id: randomUUID(), amount, occurred_at: at.toISOString(),
      ...(amount === "0.00" ? {} : { account_id: account.id, payment_method: "pix" }),
      ...(chargeIds ? { charge_ids: chargeIds } : {}),
    }, at);
  return {
    who, daily, flow, charging, removal, pay, account, ledger,
    context: () => ledger.loadAccrualContext(who.tenantId, flow.processId),
    lines: () => ledger.listCharges({ tenantId: who.tenantId, processId: flow.processId }),
  };
}

const settlementNow = new Date(enteredAt.getTime() + 3 * DAY + 3_600_000);

async function overDiscountedDailyFixture() {
  const f = await settlementFixture();
  await price(f.who.tenantId, f.daily.id, 41, { validFrom: enteredAt });
  assert.equal((await f.charging.accrueProcess(f.who.tenantId, f.flow.processId, settlementNow)).accrued, 3);
  const daily = (await f.lines()).find((line) => line.kind === "DAILY");
  assert.ok(daily);
  const discount = {
    kind: "ADJUSTMENT", unit_amount: "50.00", total_amount: "-50.00",
    adjustment_of_charge_id: daily.id, description: "Desconto autorizado",
  };
  await assert.rejects(f.charging.createManual(f.who, f.flow.processId, discount), rejected(422, "charge_discount_exceeds_net"));
  // Livro antigo: o desconto acima da diária foi gravado antes de existir o limite.
  (f.ledger as unknown as { charges: (typeof daily)[] }).charges.push({
    ...daily, id: randomUUID(), kind: "ADJUSTMENT", periodSeq: undefined, adjustmentOfChargeId: daily.id,
    unitAmount: "50.00", totalAmount: "-50.00", description: "Desconto antigo",
  });
  return f;
}

for (const origin of ["balcão", "on-line"] as const) {
  test(`N1: desconto maior que a diária mantém o total da prévia no recibo (${origin})`, async () => {
    const f = await overDiscountedDailyFixture();
    const amounts = async () => (await f.lines()).map((line) => [line.id, line.totalAmount]);
    const before = await amounts();
    const preview = await f.charging.getSettlementPreview(f.who, f.flow.processId, settlementNow);
    // Remoção 210,00 + duas diárias de 41,00: os 9,00 que sobram do desconto não abatem os outros encargos.
    assert.equal(preview.amount, "292.00");
    const paid = origin === "balcão" ? await f.pay(settlementNow, preview.amount) : await applyOnline(f, preview.amount);
    assert.equal(paid.kind, "settlement");
    assert.equal(paid.receipt.amount, preview.amount);
    assert.equal(paid.receipt.settledTotal, preview.amount);
    assert.equal(paid.receipt.origin ?? "balcão", origin === "on-line" ? "online" : origin);
    assert.deepEqual(await amounts(), before);
    assert.equal((await f.charging.getReleaseChargeState(f.who.tenantId, f.flow.processId, settlementNow))?.debtsSettled, true);
    assert.ok((await f.context())?.dailyPaidStopAt);
  });
}

for (const excess of [true, false]) {
  test(`N1: recibo, evento, título, guia, liberação e estorno batem com o recebido (${excess ? "com" : "sem"} excedente)`, async () => {
    const f = excess ? await overDiscountedDailyFixture() : await settlementFixture();
    if (!excess) {
      await price(f.who.tenantId, f.daily.id, 41, { validFrom: enteredAt });
      await f.charging.accrueProcess(f.who.tenantId, f.flow.processId, settlementNow);
      const daily = (await f.lines()).find((line) => line.kind === "DAILY")!;
      await f.charging.createManual(f.who, f.flow.processId, {
        kind: "ADJUSTMENT", unit_amount: "0.01", total_amount: "-0.01", adjustment_of_charge_id: daily.id, description: "Desconto parcial",
      });
    }
    const received = excess ? "292.00" : "332.99";
    const rawCents = (await f.lines()).reduce((sum, line) => sum + Math.round(Number(line.totalAmount) * 100), 0);
    assert.equal(rawCents, excess ? 28_300 : 33_299);
    const paid = await f.pay(settlementNow, received);
    assert.ok(paid.kind === "settlement");
    assert.equal(paid.receipt.amount, received);
    assert.equal(paid.receipt.settledTotal, received);
    const event = (await f.flow.repo.listEvents(f.who.tenantId, f.flow.processId)).find((item) => item.type === "SETTLEMENT");
    assert.equal((event?.payload as { settledTotal?: string }).settledTotal, received);
    const title = await getMemoryFinancialTitleRepositoryForTests().findById(f.who.tenantId, paid.receipt.titleId);
    assert.deepEqual([title?.amount, title?.paidAmount], [Number(received), Number(received)]);
    assert.equal((await f.charging.getStatement(f.who, f.flow.processId)).paidTotal, received);
    assert.equal((await f.charging.getReleaseChargeState(f.who.tenantId, f.flow.processId, settlementNow))?.settledTotal, received);
    const undone = await f.charging.reverseSettlement(f.who, f.flow.processId, paid.receipt.settlementId, {
      client_action_id: randomUUID(), reason: "Quitação lançada errada",
    });
    assert.equal(undone.amount, received);
    assert.equal((await f.charging.getSettlementPreview(f.who, f.flow.processId, settlementNow)).amount, received);
  });
}

test("N1: sem excedente, o total do livro é a soma das linhas, centavo a centavo", async () => {
  const f = await settlementFixture();
  const base = (await f.lines())[0]!;
  const cents = (value: number) => (value / 100).toFixed(2);
  let seed = 7;
  const next = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
  for (let round = 0; round < 300; round++) {
    const book: (typeof base)[] = [];
    for (let index = 0; index < 1 + next(6); index++) {
      const total = next(50_000);
      const charge = { ...base, id: randomUUID(), kind: "ADDITIONAL" as const, totalAmount: cents(total), settledAt: next(2) ? settlementNow : undefined };
      book.push(charge);
      const adjust = (value: number, extra: Partial<typeof base> = {}) => book.push({
        ...base, id: randomUUID(), kind: "ADJUSTMENT", adjustmentOfChargeId: charge.id, totalAmount: cents(value), ...extra,
      });
      if (next(2)) adjust(-next(total + 1)); // desconto parcial ou estorno inteiro
      if (next(3) === 0) adjust(next(900)); // acréscimo
      if (next(4) === 0) adjust(next(900), { clientActionId: randomUUID() }); // reajuste da saída
      if (next(5) === 0) adjust(-next(900), { adjustmentOfChargeId: undefined }); // ajuste antigo sem alvo
    }
    assert.ok(book.filter(isExigibleCharge).every((line) => dailyNetCents(line.id, book) >= 0));
    assert.equal(settledLedgerCents(book), book.reduce((sum, line) => sum + Math.round(Number(line.totalAmount) * 100), 0));
  }
});

test("CA-1a: a prévia avisa quando falta tarifa e a quitação da remoção conserva a conta de diárias", async () => {
  const f = await settlementFixture();
  const preview = await f.charging.getSettlementPreview(f.who, f.flow.processId, settlementNow);
  assert.equal(preview.amount, "210.00");
  const paid = await f.pay(settlementNow, "210.00");
  assert.equal(paid.kind, "settlement");
  assert.equal(paid.receipt.amount, "210.00");
  assert.equal((await f.context())?.dailyPaidStopAt, undefined, "sem tarifa, o pagamento não encerra a conta das diárias");
  assert.equal(preview.dailyPending?.code, "NO_CURRENT_TARIFF");
});

test("B-69: sem tarifa, a prévia e a composição dizem quantas diárias faltam e a saída segue recusada", async () => {
  const f = await settlementFixture();
  const missing = { code: "NO_CURRENT_TARIFF", message: "Falta tarifa para 3 diárias." };
  assert.deepEqual((await f.charging.getSettlementPreview(f.who, f.flow.processId, settlementNow)).dailyPending, missing);
  const statement = await f.charging.getStatement(f.who, f.flow.processId, settlementNow);
  assert.deepEqual(toChargeStatementDto(statement).dailyPending, { ...missing, count: 3 });
  const oneDay = new Date(enteredAt.getTime() + DAY + 3_600_000);
  assert.equal((await f.charging.getStatement(f.who, f.flow.processId, oneDay)).dailyPending?.message, "Falta tarifa para 1 diária.");
  await f.pay(settlementNow, "210.00");
  assert.equal((await f.charging.getStatement(f.who, f.flow.processId, settlementNow)).balance, "0.00");
  assert.equal((await f.charging.getStatement(f.who, f.flow.processId, settlementNow)).dailyPending?.count, 3, "pago o resto, o aviso continua");
  assert.equal((await f.charging.getReleaseChargeState(f.who.tenantId, f.flow.processId, settlementNow))?.dailyShortfall, 3, "a conta que barra a saída");
  await assert.rejects(createMemoryReleaseService().start(f.who, f.flow.processId, recipientForStart), (error: { reason?: string }) => {
    assert.match(String(error.reason), /^release_daily_charges_/);
    return true;
  });
});

test("B-69: com tarifa, a composição não traz aviso", async () => {
  const f = await settlementFixture();
  await price(f.who.tenantId, f.daily.id, 41, { validFrom: enteredAt });
  const waiting = toChargeStatementDto(await f.charging.getStatement(f.who, f.flow.processId, settlementNow));
  assert.ok(!("dailyPending" in waiting), "só esperando o lançamento");
  await f.charging.accrueProcess(f.who.tenantId, f.flow.processId, settlementNow);
  assert.ok(!("dailyPending" in toChargeStatementDto(await f.charging.getStatement(f.who, f.flow.processId, settlementNow))));
});

test("CA-1b: após cadastrar tarifa, a abertura da liberação lança quatro períodos e o consumo exige a quitação", async (t) => {
  const f = await settlementFixture();
  await f.pay(settlementNow, "210.00");
  await price(f.who.tenantId, f.daily.id, 41, { validFrom: enteredAt });
  const later = new Date(settlementNow.getTime() + DAY);
  t.mock.timers.enable({ apis: ["Date"], now: later.getTime() });
  const release = createMemoryReleaseService();
  const started = await release.start(f.who, f.flow.processId, recipientForStart);
  const outstanding = (await f.lines()).filter((line) => line.kind === "DAILY" && !line.settledAt);
  assert.deepEqual(outstanding.map((line) => line.totalAmount), Array(4).fill("41.00"));
  assert.equal((await f.charging.getSettleableDueCents(f.who.tenantId, f.flow.processId, later))?.dueCents, 16_400);
  await getMemoryReleaseRepositoryForTests().approve({
    tenantId: f.who.tenantId, releaseId: started.release.id, actorId: randomUUID(),
  });
  await assert.rejects(release.consume(f.who, f.flow.processId), rejected(409, "release_debts_unsettled"));
});

test("CA-1c: quitação com tarifa lança o atraso fora do recibo e encerra as diárias posteriores", async () => {
  const f = await settlementFixture();
  await price(f.who.tenantId, f.daily.id, 41, { validFrom: enteredAt });
  const paid = await f.pay(settlementNow, "210.00");
  assert.equal(paid.kind, "settlement");
  assert.equal(paid.receipt.settledTotal, "210.00");
  assert.deepEqual(paid.receipt.lines.map(({ kind, amount }) => [kind, amount]), [["REMOVAL", "210.00"]]);
  assert.ok((await f.context())?.dailyPaidStopAt);
  assert.deepEqual((await f.lines()).filter((line) => line.kind === "DAILY").map((line) => line.totalAmount), Array(3).fill("41.00"));
  assert.equal((await f.charging.accrueProcess(f.who.tenantId, f.flow.processId, new Date(settlementNow.getTime() + DAY))).accrued, 0);
});

test("CA-1d: acerto de valor zero com dinheiro anterior conserva a conta quando falta tarifa", async () => {
  const f = await settlementFixture();
  const { tariff } = await price(f.who.tenantId, f.daily.id, 41, { validFrom: enteredAt });
  const firstDay = new Date(enteredAt.getTime() + DAY + 3_600_000);
  assert.equal((await f.charging.accrueProcess(f.who.tenantId, f.flow.processId, firstDay)).accrued, 1);
  const daily = (await f.lines()).find((line) => line.kind === "DAILY");
  assert.ok(daily);
  await f.pay(firstDay, "210.00", [f.removal.id]);
  await f.charging.createManual(f.who, f.flow.processId, {
    kind: "ADJUSTMENT", unit_amount: "41.00", total_amount: "-41.00", adjustment_of_charge_id: daily.id, description: "Dispensa autorizada",
  });
  await tariffs.update({ tenantId: f.who.tenantId, tariffId: tariff.id, isActive: false });
  const act = await f.pay(settlementNow, "0.00");
  assert.equal(act.kind, "reconciliation");
  assert.equal((await f.context())?.dailyPaidStopAt, undefined, "sem tarifa, o acerto zero não encerra a conta das diárias");
});

async function applyOnline(f: Awaited<ReturnType<typeof settlementFixture>>, amount: string) {
  const { tenantId, userId } = f.who;
  const { processId } = f.flow;
  const postingDate = deriveBusinessDate(settlementNow);
  const competencia = deriveCompetencia(settlementNow);
  const paymentIntentId = randomUUID();
  const receiptId = randomUUID();
  const amountCents = Number(amount.replace(".", ""));
  const runner = createMemorySettlementUnitRunner(f.ledger, f.flow.repo, (t, p, at, actorId) => f.charging.accrueProcess(t, p, at, actorId));
  const { result } = await runner.run(tenantId, async (unit) => {
    const process = await unit.findProcessForUpdate(tenantId, processId);
    assert.ok(process);
    const prepared = await prepareSettlementInUnit(unit, process, {
      tenantId, processId, occurredAt: settlementNow, registeredAt: settlementNow, amountCents, paymentMethod: "pix",
    });
    assert.equal(prepared.selection.kind, "settlement");
    const { event } = await registerOnlineIngressInUnit(unit, {
      tenantId, processId, paymentIntentId, receiptId,
      fact: { kind: "capture", providerFactKey: receiptId, grossCents: amountCents, occurredAt: settlementNow },
      yardAccountId: f.account.id, actorUserId: userId, currency: "BRL", paymentMethod: "pix",
      serviceCents: amountCents, resolved: { kind: "open", postingDate, competencia },
    });
    return postSettlementMoneyInUnit(unit, {
      ...prepared, tenantId, processId, process, selection: prepared.selection, registeredAt: settlementNow,
      account: { ...f.account, isActive: true }, competencia, actorUserId: userId,
      occurredAt: settlementNow, paymentMethod: "pix", clientActionId: `online:${receiptId}:1`, requestFingerprint: "a".repeat(64),
      amount, amountCents, titleDescription: "Quitação on-line",
      origin: "online", paymentIntentId, receiptId, actNumber: 1, postingDate,
      allocations: [{ moneyEventId: event.id, serviceCents: amountCents }],
    });
  });
  return result;
}

test("CA-1e: o miolo da baixa on-line aplica o dinheiro com tarifa desativada e conserva a conta", async () => {
  const f = await settlementFixture();
  const { tariff } = await price(f.who.tenantId, f.daily.id, 41, { validFrom: enteredAt });
  await tariffs.update({ tenantId: f.who.tenantId, tariffId: tariff.id, isActive: false });
  const result = await applyOnline(f, "210.00");
  assert.equal(result.receipt.amount, "210.00");
  assert.equal(result.receipt.origin, "online");
  assert.ok((await f.lines()).find((line) => line.id === f.removal.id)?.settledAt);
  assert.equal((await f.context())?.dailyPaidStopAt, undefined);
});

test("CA-2a a CA-2d: a recusa de desativação nomeia só perfis no alcance", async () => {
  const who = actor();
  const daily = await service(who.tenantId, "Guarda");
  await price(who.tenantId, daily.id, 41);
  const yards = getMemoryYardRepositoryForTests();
  const makeYard = (name: string) => yards.createYard({ tenantId: who.tenantId, name, address: "Rua Um", timezone: "UTC" });
  const [yardA, yardB] = await Promise.all([makeYard("Pátio A"), makeYard("Pátio B")]);
  const byYard = { ...profileBody, applies_to_all_yards: false };
  const shown = await profiles.create(who, { ...byYard, name: "Perfil visível", yard_ids: [yardA.id] });
  const all = await profiles.create(who, { ...profileBody, name: "Perfil geral" });
  const hidden = await profiles.create(who, { ...byYard, name: "Perfil reservado", yard_ids: [yardB.id], active: false });
  const onlyHidden = await service(who.tenantId, "Outra guarda");
  await price(who.tenantId, onlyHidden.id, 42);
  await profiles.create(who, { ...byYard, name: "Somente reservado", yard_ids: [yardB.id], daily_service_catalog_id: onlyHidden.id });
  const noYardUser = randomUUID();
  const reader = {
    listByUserForTenant: async (id: string) => id === who.userId ? [{ scope_type: "YARD", yard_id: yardA.id }] : [],
  };
  const app = express();
  app.use(express.json(), createServiceCatalogRouter(async () => new ServiceCatalogService(catalog, reader)));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const deactivate = async (id: string, userId: string) => {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/service-catalog/${id}`, {
        method: "PATCH",
        headers: { "x-tenant-id": who.tenantId, "x-user-id": userId, "x-role": "tenant_admin", "content-type": "application/json" },
        body: JSON.stringify({ is_active: false }),
      });
      const raw = await response.text();
      assert.equal(response.status, 409, raw);
      const { error } = JSON.parse(raw);
      assert.equal(error.reason, "service_used_as_daily");
      return { raw, error };
    };
    const partial = await deactivate(daily.id, who.userId);
    assert.deepEqual(partial.error.details, {
      profiles: [{ name: all.name, active: true }, { name: shown.name, active: true }], otherProfiles: true,
    });
    for (const privateValue of [hidden.name, hidden.id, yardB.id]) assert.equal(partial.raw.includes(privateValue), false);
    assert.deepEqual((await deactivate(onlyHidden.id, who.userId)).error.details, { profiles: [], otherProfiles: true });
    assert.deepEqual((await deactivate(daily.id, noYardUser)).error.details, { profiles: [], otherProfiles: true });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  const full = new ServiceCatalogController(async () => createMemoryServiceCatalogService());
  const result = await full.update({ tenantContext: who, params: { serviceId: daily.id }, body: { is_active: false } } as unknown as Request);
  assert.equal(result.status, 409);
  assert.deepEqual(result.body?.error.details, {
    profiles: [{ name: all.name, active: true }, { name: hidden.name, active: false }, { name: shown.name, active: true }],
  });
});

test("CA-3a: cobertura de pátio legado sem filial com UOP apontando para ele", async () => {
  const who = actor();
  const yards = getMemoryYardRepositoryForTests();
  const yard = await yards.createYard({ tenantId: who.tenantId, name: "Pátio legado", address: "Rua Um", timezone: "UTC" });
  const branches = getMemoryBranchRepositoryForTests();
  branches.registerYardForTests(who.tenantId, yard.id);
  const uop = await branches.create({ tenantId: who.tenantId, name: "Unidade", code: "UOP", kind: "UOP", status: "active", yardId: yard.id });
  const daily = await service(who.tenantId, "Guarda");
  await price(who.tenantId, daily.id, 41, { branchId: uop.id });
  const { tariff: original } = await price(who.tenantId, daily.id, 41);
  const profile = await profiles.create(who, { ...profileBody, daily_service_catalog_id: daily.id });
  await tariffs.update({ tenantId: who.tenantId, tariffId: original.id, isActive: false });
  const detail = await profiles.get(who, profile.id, true);
  const preview = await new ImpoundService(getMemoryImpoundRepositoryForTests()).previewEntryCharges(who, {
    profile_id: profile.id, yard_id: yard.id, vehicle_category: "CAR", entered_at: enteredAt.toISOString(),
  });
  assert.equal(preview.daily, null);
  assert.ok(preview.warnings.some(({ code }) => code === "NO_CURRENT_TARIFF"));
  assert.deepEqual(detail.dailyCoverageGaps?.filter(({ vehicleCategory }) => vehicleCategory === "CAR"), [
    { branchId: null, branchName: null, vehicleCategory: "CAR" },
  ]);
});
