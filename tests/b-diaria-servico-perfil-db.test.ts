import { historicalYardFixture, runHistoricalYardFixture } from "./helpers/yard-branch-f10-drill.js";
import { insertFilialSql } from "./helpers/yard-branch-seed.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { CreateJurisdictionProfileInput } from "../src/modules/jurisdiction/jurisdiction.types.js";
import type { TariffBillingMode } from "../src/modules/tariffs/tariff.types.js";
import { recipientForStart } from "./helpers/release-recipient-start.js";
import { seedDbDailyPricing } from "./helpers/daily-pricing.js";
import { diaryApi, diaryTestOrg } from "./helpers/diaria-perfil-db.js";
import { montarSessaoReal, desmontarSessaoReal, novoUsuario, type SessaoRealHarness } from "./helpers/users-seg-desativado-sessao.js";
import { seedVehicleType } from "./helpers/tipo-de-veiculo-db.js";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

const DAY = 86_400_000;
let h: SessaoRealHarness;
before(async () => {
  assert.ok(process.env.DATABASE_URL, "o job postgres deve fornecer DATABASE_URL");
  process.env.CORE_SAAS_PERSISTENCE = "prisma";
  h = await montarSessaoReal(process.env.DATABASE_URL);
});
after(async () => { if (h) await desmontarSessaoReal(h); });

async function tenant() {
  const slug = `diaria-f1a-${randomUUID()}`;
  const row = await h.admin.tenant.create({ data: { slug, name: slug, modules: ["patios"] } });
  h.tenantIds.push(row.id);
  return row.id;
}

test("o Prisma escolhe a mesma diária que a memória", async (t) => {
  const { InMemoryTariffRepository } = await import("../src/modules/tariffs/tariff.repository.js");
  const { InMemoryPriceTableRepository } = await import("../src/modules/price-tables/price-table.repository.js");
  const { RlsPrismaTariffRepository } = await import("../src/modules/tariffs/tariff-prisma.repository.js");
  const { RlsPrismaPriceTableRepository } = await import("../src/modules/price-tables/price-table-prisma.repository.js");
  const { resolveTariff, resolveDailyTariff } = await import("../src/modules/tariffs/tariff-resolution.js");
  const { resolvePublishedPriceTableIdsScoped } = await import("../src/modules/price-tables/price-table-resolution.js");
  const date = new Date("2026-12-28T12:00:00Z");
  const earlier = new Date(date.getTime() - DAY);
  const later = new Date(date.getTime() + DAY);
  const tenantId = await tenant();
  const catalog = await h.admin.serviceCatalog.create({ data: { tenant_id: tenantId, name: "Diária" } });
  const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, code: "A", name: "Filial A" } });
  const otherBranch = await h.admin.branch.create({ data: { tenant_id: tenantId, code: "B", name: "Filial B" } });
  const customer = await h.admin.customer.create({ data: { tenant_id: tenantId, name: "Cliente distinto" } });
  const request = { tenantId, dailyServiceCatalogId: catalog.id, scope: "PUBLIC_AGREEMENT" as const, vehicleCategory: "CAR", branchId: branch.id, date };
  const dbTariffs = new RlsPrismaTariffRepository(h.client);
  const dbTables = new RlsPrismaPriceTableRepository(h.client);
  type Table = Parameters<InstanceType<typeof InMemoryPriceTableRepository>["create"]>[0];
  type Tariff = Parameters<InstanceType<typeof InMemoryTariffRepository>["create"]>[0];
  type Case = {
    label: string; expected: number | undefined;
    table?: Partial<Table>; tariff?: Partial<Tariff>;
    competitor?: { mode: TariffBillingMode; price: number; all?: boolean };
  };
  const cases: Case[] = [
    { label: "controle", expected: 40 },
    { label: "início futuro", tariff: { validFrom: later }, expected: undefined },
    { label: "rascunho", table: { status: "draft" }, expected: undefined },
    { label: "vigência da tabela encerrada", table: { validTo: earlier }, expected: undefined },
    { label: "outra filial", table: { branchId: otherBranch.id }, expected: undefined },
    { label: "outra categoria", table: { vehicleCategory: "MOTORCYCLE" }, expected: undefined },
    { label: "outro tipo de convênio", table: { scope: "PRIVATE_CONTRACT" }, expected: undefined },
    { label: "somente outro cliente", tariff: { customerId: customer.id }, expected: undefined },
    { label: "fim inclusivo", tariff: { validTo: date }, expected: 40 },
    { label: "UNIT preferido", competitor: { mode: "UNIT", price: 95 }, expected: 40 },
    { label: "AMOUNT geral preferido", competitor: { mode: "AMOUNT", price: 210, all: true }, expected: 40 },
    { label: "só UNIT", tariff: { billingMode: "UNIT" }, expected: undefined },
    { label: "sem modalidade", tariff: { billingMode: undefined }, expected: undefined },
    { label: "todos os serviços DAILY", competitor: { mode: "DAILY", price: 55, all: true }, expected: 40 },
  ];
  for (const [index, scenario] of cases.entries()) {
    await t.test(scenario.label, async () => {
      const memoryTables = new InMemoryPriceTableRepository();
      const memoryTariffs = new InMemoryTariffRepository();
      const ids: string[] = [];
      const seed = async (fields: Partial<Table>, tariff: Partial<Tariff>) => {
        const table = { tenantId, name: `Caso ${index}-${ids.length}`, currency: "BRL", version: 1, status: "published" as const, ...fields };
        const mem = await memoryTables.create(table);
        const db = await h.admin.priceTable.create({ data: {
          tenant_id: tenantId, name: table.name, status: table.status, valid_to: table.validTo,
          valid_from: table.validFrom, branch_id: table.branchId, scope: table.scope, vehicle_category: table.vehicleCategory,
        } });
        ids.push(db.id);
        const base = {
          tenantId, serviceCatalogId: catalog.id, billingMode: "DAILY" as const, validFrom: earlier,
          unitPrice: 40, status: "active", currency: "BRL", origin: "test",
          ...tariff,
        };
        await memoryTariffs.create({ ...base, priceTableId: mem.id });
        await h.admin.tariff.create({ data: {
          tenant_id: tenantId, price_table_id: db.id, service_catalog_id: base.serviceCatalogId,
          billing_mode: base.billingMode, applies_to_all_services: base.appliesToAllServices,
          customer_id: base.customerId, valid_from: base.validFrom, valid_to: base.validTo,
          unit_price: base.unitPrice, origin: base.origin,
        } });
      };
      try {
        await seed(scenario.table ?? {}, scenario.tariff ?? {});
        if (scenario.competitor) {
          const { mode, price, all } = scenario.competitor;
          await seed({ branchId: branch.id }, { serviceCatalogId: all ? undefined : catalog.id, appliesToAllServices: all, billingMode: mode, unitPrice: price });
        }
        const mem = await resolveDailyTariff(
          (input) => resolveTariff(memoryTariffs, (bucket) => resolvePublishedPriceTableIdsScoped(memoryTables, bucket), input), request,
        );
        const db = await resolveDailyTariff(
          (input) => resolveTariff(dbTariffs, (bucket) => resolvePublishedPriceTableIdsScoped(dbTables, bucket), input), request,
        );
        assert.equal(mem?.unitPrice, scenario.expected);
        assert.equal(db?.unitPrice, scenario.expected);
        if (scenario.competitor) {
          const general = await resolveTariff(dbTariffs, (bucket) => resolvePublishedPriceTableIdsScoped(dbTables, bucket), { ...request, serviceCatalogId: catalog.id });
          assert.equal(general?.unitPrice, scenario.competitor.price);
        }
      } finally {
        await h.admin.tariff.deleteMany({ where: { tenant_id: tenantId, price_table_id: { in: ids } } });
        await h.admin.priceTable.deleteMany({ where: { tenant_id: tenantId, id: { in: ids } } });
      }
    });
  }
});

test("serviço de outra organização é recusado como inexistente", async () => {
  const own = await diaryTestOrg(h, "diaria-propria");
  const foreign = await tenant();
  const foreignService = await seedDbDailyPricing(h.admin, foreign);
  const call = await diaryApi(h, own);
  const body = { name: "Convênio", scope: "PUBLIC_AGREEMENT", applies_to_all_yards: true };
  const missing = await call("POST", "/jurisdiction-profiles", { ...body, daily_service_catalog_id: randomUUID() });
  const other = await call("POST", "/jurisdiction-profiles", { ...body, daily_service_catalog_id: foreignService });
  assert.equal(missing.status, 422);
  assert.equal(missing.json.error.reason, "daily_service_invalid");
  assert.equal(other.status, 422);
  assert.deepEqual(other.json.error, missing.json.error);
  assert.equal(await h.admin.jurisdictionProfile.count({ where: { tenant_id: own.tenantId } }), 0);
});

test("a carga de cobertura só traz tarifas ativas DAILY", async () => {
  const { withTenantRls } = await import("../src/database/rls.js");
  const { loadDailyPricing } = await import("../src/modules/tariffs/daily-coverage.js");
  const tenantId = await tenant();
  const serviceId = await seedDbDailyPricing(h.admin, tenantId);
  const table = await h.admin.priceTable.findFirstOrThrow({ where: { tenant_id: tenantId } });
  const control = await h.admin.tariff.findFirstOrThrow({ where: { tenant_id: tenantId } });
  await h.admin.tariff.createMany({ data: [
    { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: serviceId, origin: "test", unit_price: 90, billing_mode: "UNIT" },
    { tenant_id: tenantId, price_table_id: table.id, service_catalog_id: serviceId, origin: "test", unit_price: 55, billing_mode: "DAILY", is_active: false },
  ] });
  const pricing = await withTenantRls(h.client, tenantId, (tx) => loadDailyPricing(tx, tenantId));
  assert.deepEqual(pricing.tariffs.map(({ id }) => id), [control.id]);
});

test("vincular e desativar ao mesmo tempo não deixa perfil sem serviço ativo", async () => {
  const { withTenantRls } = await import("../src/database/rls.js");
  const { databaseErrorCodes } = await import("../src/database/transient-db-error.js");
  const { PrismaJurisdictionRepository } = await import("../src/modules/jurisdiction/jurisdiction-prisma.repository.js");
  const { PrismaServiceCatalogRepository, RlsPrismaServiceCatalogRepository } = await import("../src/modules/service-catalog/service-catalog-prisma.repository.js");
  const { JurisdictionService } = await import("../src/modules/jurisdiction/jurisdiction.service.js");
  const reader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const invalid = { statusCode: 422, reason: "daily_service_invalid" };
  const used = { statusCode: 409, reason: "service_used_as_daily" };
  const locked = (error: unknown) => databaseErrorCodes(error).includes("55P03");
  const binding = await diaryTestOrg(h, "diaria-vinculo-primeiro");
  const serviceId = await seedDbDailyPricing(h.admin, binding.tenantId);
  const profileInput: CreateJurisdictionProfileInput = {
    tenantId: binding.tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT", ownerNotifDays: 10,
    noticeEdictDay: 30, auctionEligibleDay: 60, auctionEdictBusinessDays: 15, dailyModel: "ROLLING_24H",
    dailyCap: "SIX_MONTHS", releaseRequirements: [],
  };
  const lockedBinding = deferred<void>();
  const finishBinding = deferred<void>();
  const create = withTenantRls(h.client, binding.tenantId, (tx) =>
    new PrismaJurisdictionRepository(tx).createProfile(profileInput, async (load) => {
      assert.ok((await load()).services.some((service) => service.id === serviceId && service.isActive));
      lockedBinding.resolve();
      await finishBinding.promise;
      return { serviceId };
    }),
  );
  try {
    await Promise.race([lockedBinding.promise, create]);
    await assert.rejects(withTenantRls(h.client, binding.tenantId, (tx) => tx.$queryRaw`
      SELECT id FROM service_catalog WHERE tenant_id = ${binding.tenantId}::uuid AND id = ${serviceId}::uuid FOR UPDATE NOWAIT
    `), locked);
    const deactivation = new RlsPrismaServiceCatalogRepository(h.client).update({ tenantId: binding.tenantId, serviceId, isActive: false });
    const refused = assert.rejects(deactivation, used);
    finishBinding.resolve();
    assert.equal((await create).dailyServiceCatalogId, serviceId);
    await refused;
  } finally {
    finishBinding.resolve();
    await create;
  }
  assert.equal((await h.admin.serviceCatalog.findUniqueOrThrow({ where: { id: serviceId } })).is_active, true);

  const disabling = await diaryTestOrg(h, "diaria-desativacao-primeiro");
  const changing = await seedDbDailyPricing(h.admin, disabling.tenantId);
  const lockedDisable = deferred<void>();
  const finishDisable = deferred<void>();
  const disable = withTenantRls(h.client, disabling.tenantId, (tx) => {
    const observed = new Proxy(tx, {
      get(target, method, receiver) {
        if (method !== "$queryRaw") return Reflect.get(target, method, receiver);
        return async (query: TemplateStringsArray, ...values: unknown[]) => {
          const sql = query.join("");
          if (sql.includes("FROM jurisdiction_profiles p") && sql.includes("daily_service_catalog_id")) {
            lockedDisable.resolve();
            await finishDisable.promise;
          }
          return target.$queryRaw(query, ...values);
        };
      },
    }) satisfies Prisma.TransactionClient;
    return new PrismaServiceCatalogRepository(observed).update({ tenantId: disabling.tenantId, serviceId: changing, status: "inactive" });
  });
  try {
    await Promise.race([lockedDisable.promise, disable]);
    await assert.rejects(withTenantRls(h.client, disabling.tenantId, (tx) => tx.$queryRaw`
      SELECT id FROM service_catalog WHERE tenant_id = ${disabling.tenantId}::uuid AND id = ${changing}::uuid FOR SHARE NOWAIT
    `), locked);
    const createAfter = withTenantRls(h.client, disabling.tenantId, (tx) =>
      new JurisdictionService(new PrismaJurisdictionRepository(tx), reader).create({
        tenantId: disabling.tenantId, userId: disabling.userId, roles: ["manager"], permissions: ["jurisdiction:create"],
      }, { name: "Convênio", applies_to_all_yards: true, scope: "PUBLIC_AGREEMENT", daily_service_catalog_id: changing }),
    );
    const refused = assert.rejects(createAfter, invalid);
    finishDisable.resolve();
    assert.equal((await disable)?.status, "inactive");
    await refused;
  } finally {
    finishDisable.resolve();
    await disable;
  }
  assert.equal(await h.admin.jurisdictionProfile.count({ where: { tenant_id: disabling.tenantId } }), 0);
});

async function yardFixture(tenantId: string) {
  const branch = await h.admin.branch.create({ data: { tenant_id: tenantId, name: "Filial de teste", code: "F1" } });
  const yard = await h.admin.yard.create({ data: {
    tenant_id: tenantId, branch_id: branch.id, name: "Pátio de teste", address: "Endereço de teste", timezone: "UTC",
  } });
  return yard;
}

test("perfil inativo recebe carro manual e por OS e cobra", async () => {
  const org = await diaryTestOrg(h, "diaria-perfil-inativo");
  const { tenantId } = org;
  const call = await diaryApi(h, org);
  const originalDaily = await seedDbDailyPricing(h.admin, tenantId);
  const yard = await yardFixture(tenantId);
  const vehicleType = await seedVehicleType(h.admin, tenantId);
  const created = await call("POST", "/jurisdiction-profiles", {
    name: "Perfil escolhido no formulário", scope: "PUBLIC_AGREEMENT", applies_to_all_yards: true,
  });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  const profileId = created.json.data.id as string;
  assert.equal(created.json.data.dailyServiceCatalogId, originalDaily);
  const removal = await h.admin.serviceCatalog.create({ data: {
    tenant_id: tenantId, name: "Remoção da OS", service_type: "reboque", custody_profile_id: profileId,
    category: "custodia", pricing_mode: "fixed", base_price: "210.00", is_vehicle_service: true,
  } });
  const completedAt = new Date();
  const order = await h.admin.workOrder.create({ data: {
    tenant_id: tenantId, code: "OS-1", title: "Remoção pendente", status: "completed", completed_at: completedAt,
    service_catalog_id: removal.id, yard_id: yard.id, service_details: { plate: "OSD1A23", vehicle: "Automóvel", color: "Prata" },
  } });
  const disabledProfile = await call("PATCH", `/jurisdiction-profiles/${profileId}`, { active: false });
  assert.equal(disabledProfile.status, 200, JSON.stringify(disabledProfile.json));
  const disabledRemoval = await call("PATCH", `/service-catalog/${removal.id}`, { is_active: false });
  assert.equal(disabledRemoval.status, 200, JSON.stringify(disabledRemoval.json));
  const refusedDaily = await call("PATCH", `/service-catalog/${originalDaily}`, { is_active: false });
  assert.equal(refusedDaily.status, 409, JSON.stringify(refusedDaily.json));
  assert.equal(refusedDaily.json.error.reason, "service_used_as_daily");
  assert.match(refusedDaily.json.error.message, /Perfil escolhido no formulário/);
  assert.deepEqual(refusedDaily.json.error.details, {
    profiles: [{ name: "Perfil escolhido no formulário", active: false }],
  });

  const manual = await call("POST", "/impound-processes", {
    profile_id: profileId, yard_id: yard.id, vehicle_type_id: vehicleType, origin_authority: "Autoridade de teste",
    vehicle_plate: "MNL1A23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Prata",
    owner_name: "Proprietário de teste", removal_document_number: "MANUAL-1",
  });
  assert.equal(manual.status, 201, JSON.stringify(manual.json));

  const { reconcileTenantRemovals } = await import("../src/modules/impound/impound.reconcile.service.js");
  const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
  assert.equal(await reconcileTenantRemovals(h.client, tenantId, await createDefaultImpoundService(), completedAt), 1);
  const pending = await h.admin.impoundProcess.findFirstOrThrow({ where: { tenant_id: tenantId, service_order_id: order.id } });
  const processes: string[] = [manual.json.data.process?.id ?? manual.json.data.id, pending.id];
  for (const id of processes) {
    const reception = await call("POST", `/impound-processes/${id}/transitions`, { to: "RECEPTION" });
    assert.equal(reception.status, 200, JSON.stringify(reception.json));
    const saved = await h.admin.impoundProcess.findUniqueOrThrow({ where: { id } });
    assert.equal(saved.regime_daily_service_catalog_id, originalDaily);
    assert.ok(saved.entered_at);
  }

  const replacement = await seedDbDailyPricing(h.admin, tenantId);
  const edited = await call("PATCH", `/jurisdiction-profiles/${profileId}`, { daily_service_catalog_id: replacement });
  assert.equal(edited.status, 200, JSON.stringify(edited.json));
  const dailyDeactivated = await call("PATCH", `/service-catalog/${originalDaily}`, { status: "inactive" });
  assert.equal(dailyDeactivated.status, 200, JSON.stringify(dailyDeactivated.json));
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const charging = await createDefaultChargeService();
  for (const id of processes) {
    const saved = await h.admin.impoundProcess.findUniqueOrThrow({ where: { id } });
    const late = new Date(saved.entered_at!.getTime() + DAY + 600_000);
    assert.equal((await charging.accrueProcess(tenantId, id, late)).accrued, 1);
    const line = await h.admin.processCharge.findFirstOrThrow({ where: { tenant_id: tenantId, process_id: id, kind: "DAILY" } });
    assert.equal(line.service_catalog_id, originalDaily);
    assert.equal(line.total_amount.toFixed(2), "40.00");
  }
});

test("varredura e liberação juntas lançam cada dia uma vez", { timeout: 30_000 }, async () => {
  const { ChargeService } = await import("../src/modules/charging/charge.service.js");
  const { RlsPrismaChargeRepository } = await import("../src/modules/charging/charge-prisma.repository.js");
  const { RlsPrismaImpoundRepository } = await import("../src/modules/impound/impound-prisma.repository.js");
  const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
  const { ReleaseService } = await import("../src/modules/release/release.service.js");
  const { createPrismaResolveTariff } = await import("../src/modules/tariffs/tariff-resolution.js");
  const tenantId = await tenant();
  const yard = await yardFixture(tenantId);
  const original = await seedDbDailyPricing(h.admin, tenantId);
  const replacement = await seedDbDailyPricing(h.admin, tenantId);
  const now = new Date();
  const enteredAt = new Date(now.getTime() - 3 * DAY - 600_000);
  const profile = await h.admin.jurisdictionProfile.create({ data: {
    tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT", daily_service_catalog_id: original,
  } });
  const process = await h.admin.impoundProcess.create({ data: {
    owner_name: "Pessoa proprietária",
    tenant_id: tenantId, yard_id: yard.id, profile_id: profile.id, status: "ACTIVE_CUSTODY",
    origin_authority: "Autoridade de teste", entered_at: enteredAt, vehicle_plate: "VAR1A23",
    vehicle_brand: "Marca", vehicle_model: "Automóvel", vehicle_color: "Prata",
    regime_scope: "PUBLIC_AGREEMENT",
    regime_owner_notif_days: 10,
    regime_notice_edict_day: 30,
    regime_auction_eligible_day: 60,
    regime_auction_edict_business_days: 15,
    regime_daily_model: "ROLLING_24H",
    regime_daily_cap: "SIX_MONTHS",
    regime_release_requirements: [],
  } });
  assert.equal(process.regime_daily_service_catalog_id, original);
  await h.admin.jurisdictionProfile.update({ where: { id: profile.id }, data: { daily_service_catalog_id: replacement } });
  const resolve = await createPrismaResolveTariff();
  const scanPricing = deferred<void>();
  const resumeScan = deferred<void>();
  const charge = new ChargeService(new RlsPrismaChargeRepository(h.client), async (input) => {
    // A varredura já decidiu quais períodos lançar. A liberação fecha os mesmos períodos
    // com o seu próprio resolvedor dentro da transação e só então liberamos a varredura.
    scanPricing.resolve();
    await resumeScan.promise;
    return resolve(input);
  });
  const release = new ReleaseService(
    new RlsPrismaReleaseRepository(h.client), new RlsPrismaImpoundRepository(h.client),
    (t, p, at) => charge.getReleaseChargeState(t, p, at),
    (t, p, at, actor) => charge.accrueProcess(t, p, at, actor),
    undefined,
    { accessScopes: { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] } } as never,
  );
  const actor = await h.admin.user.create({ data: { tenant_id: tenantId, name: "Operador", email: `${randomUUID()}@example.com` } });
  const scan = charge.accrueTenantScan(tenantId, now);
  try {
    await Promise.race([
      scanPricing.promise,
      scan.then(() => assert.fail("A varredura terminou sem consultar a tarifa")),
    ]);
    const started = await release.start({ tenantId, userId: actor.id }, process.id, { ...recipientForStart });
    assert.ok(started.release.id);
  } finally {
    resumeScan.resolve();
    await Promise.allSettled([scan]);
  }
  const result = await scan;
  assert.deepEqual([result.processed, result.errors, result.accrued], [1, 0, 0]);
  const lines = await h.admin.processCharge.findMany({
    where: { tenant_id: tenantId, process_id: process.id, kind: "DAILY" }, orderBy: { period_seq: "asc" },
  });
  assert.deepEqual(lines.map((line) => [line.period_seq, line.service_catalog_id, line.total_amount.toFixed(2)]),
    [1, 2, 3].map((seq) => [seq, original, "40.00"]));
});

async function dbSettlementFixture(priced: boolean, overdueDays = 3) {
  const org = await diaryTestOrg(h, "diaria-quitacao", "tenant_admin");
  const { tenantId, userId } = org;
  const call = await diaryApi(h, org);
  const yard = await yardFixture(tenantId);
  const account = await h.admin.financialAccount.create({ data: {
    tenant_id: tenantId, name: "Conta de teste", kind: "bank", currency: "BRL", opening_balance: 0,
    status: "active", is_active: true,
  } });
  await h.admin.yard.update({ where: { id: yard.id }, data: { financial_account_id: account.id } });
  const daily = await seedDbDailyPricing(h.admin, tenantId);
  const now = new Date();
  const enteredAt = new Date(now.getTime() - overdueDays * DAY - 600_000);
  const setPrice = (is_active: boolean, unitPrice = "41.00") => h.admin.tariff.updateMany({
    where: { tenant_id: tenantId, service_catalog_id: daily },
    data: { is_active, unit_price: unitPrice, valid_from: enteredAt },
  });
  await setPrice(priced);
  const profile = await h.admin.jurisdictionProfile.create({ data: {
    tenant_id: tenantId, name: "Convênio de teste", scope: "PUBLIC_AGREEMENT", daily_model: "ROLLING_24H",
    release_requirements: [], daily_service_catalog_id: daily,
  } });
  const process = await h.admin.impoundProcess.create({ data: {
    owner_name: "Pessoa proprietária",
    tenant_id: tenantId, yard_id: yard.id, profile_id: profile.id, status: "ACTIVE_CUSTODY",
    origin_authority: "Autoridade de teste", entered_at: enteredAt,
    vehicle_plate: "QUI1A23", vehicle_brand: "Marca", vehicle_model: "Modelo", vehicle_color: "Prata",
    regime_scope: "PUBLIC_AGREEMENT", regime_owner_notif_days: 10, regime_notice_edict_day: 30,
    regime_auction_eligible_day: 60, regime_auction_edict_business_days: 15, regime_daily_model: "ROLLING_24H",
    regime_daily_cap: "SIX_MONTHS", regime_release_requirements: [],
  } });
  await h.admin.processCharge.create({ data: {
    tenant_id: tenantId, process_id: process.id, kind: "REMOVAL", unit_amount: "210.00", total_amount: "210.00",
  } });
  return {
    tenantId, userId, process, now, setPrice,
    addCharge: (body: object) => call("POST", `/impound-processes/${process.id}/charges`, body),
    preview: () => call("GET", `/impound-processes/${process.id}/charges/settlement-preview`),
    statement: () => call("GET", `/impound-processes/${process.id}/charges/statement`),
    pay: (amount = "210.00") => call("POST", `/impound-processes/${process.id}/charges/settle`, {
      client_action_id: randomUUID(), amount, account_id: account.id, payment_method: "pix",
    }),
    receipt: (id: string) => call("GET", `/impound-processes/${process.id}/settlement-receipt/${id}`),
    dailyLines: () => h.admin.processCharge.findMany({ where: { tenant_id: tenantId, process_id: process.id, kind: "DAILY" } }),
    stoppedAt: async () => (await h.admin.impoundProcess.findUniqueOrThrow({ where: { id: process.id } })).daily_paid_stop_at,
  };
}

if (!historicalYardFixture) test("CA-1a e CA-1b: quita a remoção sem parar a conta e a liberação lança quatro diárias após cadastro", async (t) => {
  const f = await dbSettlementFixture(false);
  const preview = await f.preview();
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.data.dailyPending.code, "NO_CURRENT_TARIFF");
  const statement = await f.statement(); // B-69: a composição avisa com a mesma frase; o extrato responde sem envelope
  assert.equal(statement.status, 200, JSON.stringify(statement.json));
  const missing = statement.json.dailyPending;
  assert.match(missing.message, /^Falta tarifa para \d+ diárias?\.$/);
  assert.equal(missing.message, preview.json.data.dailyPending.message);
  const paid = await f.pay();
  assert.equal(paid.status, 200, JSON.stringify(paid.json));
  assert.equal(paid.json.data.settlement.amount, "210.00");
  assert.equal(await f.stoppedAt(), null);

  await f.setPrice(true);
  const { createDefaultReleaseService } = await import("../src/modules/release/release.service.js");
  const { RlsPrismaReleaseRepository } = await import("../src/modules/release/release-prisma.repository.js");
  const later = new Date(f.now.getTime() + DAY);
  t.mock.timers.enable({ apis: ["Date"], now: later.getTime() });
  const release = await createDefaultReleaseService();
  const actor = { tenantId: f.tenantId, userId: f.userId };
  const started = await release.start(actor, f.process.id, recipientForStart);
  const dailies = await f.dailyLines();
  assert.deepEqual(dailies.map((line) => line.total_amount.toFixed(2)), Array(4).fill("41.00"));
  assert.ok(dailies.every((line) => line.settled_at === null));
  await new RlsPrismaReleaseRepository(h.client).approve({
    tenantId: f.tenantId, releaseId: started.release.id, actorId: f.userId,
  });
  await assert.rejects(release.consume(actor, f.process.id), { statusCode: 409, reason: "release_debts_unsettled" });
});

if (!historicalYardFixture) test("CA-1c: quitação com tarifa lança o atraso sem alterar recibo e para a conta", async () => {
  const f = await dbSettlementFixture(true);
  const paid = await f.pay();
  assert.equal(paid.status, 200, JSON.stringify(paid.json));
  assert.equal(paid.json.data.settledTotal, "210.00");
  const receipt = await f.receipt(paid.json.data.settlement.id);
  assert.equal(receipt.status, 200, JSON.stringify(receipt.json));
  assert.deepEqual(receipt.json.data.lines.map(({ kind, amount }: { kind: string; amount: string }) => [kind, amount]), [["REMOVAL", "210.00"]]);
  assert.ok(await f.stoppedAt());
  assert.deepEqual((await f.dailyLines()).map((line) => line.total_amount.toFixed(2)), Array(3).fill("41.00"));
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const charge = await createDefaultChargeService();
  assert.equal((await charge.accrueProcess(f.tenantId, f.process.id, new Date(f.now.getTime() + DAY))).accrued, 0);
});

if (!historicalYardFixture) test("N1: prévia e quitação no Prisma conservam o desconto já lançado", async () => {
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const f = await dbSettlementFixture(true);
  const charge = await createDefaultChargeService();
  assert.equal((await charge.accrueProcess(f.tenantId, f.process.id, f.now, f.userId)).accrued, 3);
  const [daily] = await f.dailyLines();
  assert.ok(daily);
  const discount = await f.addCharge({
    kind: "ADJUSTMENT", unit_amount: "10.00", total_amount: "-10.00",
    adjustment_of_charge_id: daily.id, description: "Desconto autorizado", client_action_id: randomUUID(),
  });
  assert.equal(discount.status, 201, JSON.stringify(discount.json));
  const where = { tenant_id: f.tenantId, process_id: f.process.id };
  const ledger = () => h.admin.processCharge.findMany({
    where, orderBy: { id: "asc" }, select: { id: true, total_amount: true },
  });
  const book = await ledger();
  const preview = await f.preview();
  assert.equal(preview.status, 200, JSON.stringify(preview.json));
  assert.equal(preview.json.data.amount, "323.00");
  const paid = await f.pay(preview.json.data.amount);
  assert.equal(paid.status, 200, JSON.stringify(paid.json));
  assert.equal(paid.json.data.settlement.amount, preview.json.data.amount);
  const receipt = await f.receipt(paid.json.data.settlement.id);
  assert.equal(receipt.status, 200, JSON.stringify(receipt.json));
  assert.equal(receipt.json.data.originalAmount, "323.00");
  assert.deepEqual(await ledger(), book);
  assert.equal((await charge.getReleaseChargeState(f.tenantId, f.process.id, f.now))?.debtsSettled, true);
  assert.ok(await f.stoppedAt());
});

test("N4: a unidade de quitação lança as diárias e seus eventos em lote", async () => {
  const { PrismaSettlementUnitRunner } = await import("../src/modules/charging/charge-prisma.repository.js");
  const f = await dbSettlementFixture(true, 12);
  const writes = { charges: 0, chargeBatches: 0, eventBatches: 0, auditBatches: 0 };
  const observed = h.client.$extends({ query: {
    processCharge: {
      create({ args, query }) { writes.charges++; return query(args); },
      createMany({ args, query }) { writes.chargeBatches++; return query(args); },
    },
    custodyEvent: {
      createMany({ args, query }) { writes.eventBatches++; return query(args); },
    },
    auditLog: {
      createMany({ args, query }) { writes.auditBatches++; return query(args); },
    },
  } });
  const runner = new PrismaSettlementUnitRunner(observed as unknown as PrismaClient);
  const accrued = await runner.run(f.tenantId, (unit) => unit.postDueDailies(f.tenantId, f.process.id, f.now, f.userId));
  assert.deepEqual(accrued, { examined: true, accrued: 12, errors: 0 });
  assert.deepEqual(writes, { charges: 0, chargeBatches: 1, eventBatches: 1, auditBatches: 1 });
  const lines = await f.dailyLines();
  assert.deepEqual(lines.map((line) => line.period_seq).sort((a, b) => a! - b!), Array.from({ length: 12 }, (_, i) => i + 1));
  const events = await h.admin.custodyEvent.findMany({
    where: { tenant_id: f.tenantId, process_id: f.process.id }, orderBy: { seq: "asc" },
  });
  assert.deepEqual(events.map((event) => event.type), Array(12).fill("CHARGE_ACCRUAL"));
  assert.deepEqual(events.slice(1).map((event) => event.prev_hash), events.slice(0, -1).map((event) => event.hash));
  assert.equal(await h.admin.auditLog.count({
    where: { tenant_id: f.tenantId, action: "impound.custody_event.appended", entity_id: { in: events.map((event) => event.id) } },
  }), 12);
  const head = await h.admin.impoundProcess.findUniqueOrThrow({ where: { id: f.process.id } });
  assert.equal(head.custody_seq_head, 12);
  assert.equal(head.custody_hash_head, events.at(-1)?.hash);
});

test("P-DIARIA-ZERO: tarifa gratuita cobre todos os dias e fica fora do recibo de banco", async () => {
  const { createDefaultChargeService } = await import("../src/modules/charging/charge.service.js");
  const f = await dbSettlementFixture(true);
  await f.setPrice(true, "0.00");
  const initial = await f.preview();
  assert.equal(initial.status, 200);
  assert.equal(initial.json.data.dailyPending.code, "DAILY_POSTING_PENDING");
  assert.deepEqual(await f.dailyLines(), []);

  const charge = await createDefaultChargeService();
  assert.equal((await charge.accrueProcess(f.tenantId, f.process.id, f.now)).accrued, 3);
  assert.equal((await charge.accrueProcess(f.tenantId, f.process.id, f.now)).accrued, 0);
  const preview = await f.preview();
  assert.deepEqual([preview.status, preview.json.data.amount, preview.json.data.chargeCount, preview.json.data.dailyPending],
    [200, "210.00", 1, null]);
  const paid = await f.pay();
  assert.equal(paid.status, 200, JSON.stringify(paid.json));
  const receipt = await f.receipt(paid.json.data.settlement.id);
  assert.deepEqual(receipt.json.data.lines.map(({ kind, amount }: { kind: string; amount: string }) => [kind, amount]), [["REMOVAL", "210.00"]]);
  assert.deepEqual((await f.dailyLines()).map((line) => [line.total_amount.toFixed(2), line.settled_at]),
    [["0.00", null], ["0.00", null], ["0.00", null]]);
  assert.equal((await charge.getReleaseChargeState(f.tenantId, f.process.id, f.now))?.debtsSettled, true);
});

test("P-DISPENSA e P-DIARIA-ACRESCIMO: a rota recusa antes de alterar o livro e a cadeia", async () => {
  const { PrismaSettlementUnitRunner } = await import("../src/modules/charging/charge-prisma.repository.js");
  const f = await dbSettlementFixture(true);
  const runner = new PrismaSettlementUnitRunner(h.client);
  await runner.run(f.tenantId, (unit) => unit.postDueDailies(f.tenantId, f.process.id, f.now, f.userId));
  const [daily] = (await f.dailyLines()).sort((a, b) => a.period_seq! - b.period_seq!);
  assert.ok(daily);
  const snapshot = async () => ({
    ledger: await h.admin.processCharge.findMany({
      where: { tenant_id: f.tenantId, process_id: f.process.id },
      orderBy: { id: "asc" }, select: { id: true, total_amount: true },
    }),
    chain: await h.admin.impoundProcess.findUniqueOrThrow({
      where: { id: f.process.id }, select: { custody_seq_head: true, custody_hash_head: true },
    }),
  });
  const beforeWaiver = await snapshot();
  const waived = await f.addCharge({
    kind: "ADJUSTMENT", unit_amount: "41.00", total_amount: "-41.00",
    adjustment_of_charge_id: daily.id, description: "   ", client_action_id: randomUUID(),
  });
  assert.deepEqual([waived.status, waived.json.error.reason], [422, "daily_waiver_description_required"]);
  assert.deepEqual(await snapshot(), beforeWaiver);
  await runner.run(f.tenantId, (unit) => unit.charges.reverseDailyCharges({
    tenantId: f.tenantId, processId: f.process.id, occurredAt: f.now,
    description: "Estorno de diária sobre-acumulada (correção da data de entrada)",
    estornos: [{ dailyChargeId: daily.id, currency: daily.currency }],
  }));
  const beforeIncrease = await snapshot();
  const increase = await f.addCharge({
    kind: "ADJUSTMENT", unit_amount: "5.00", total_amount: "5.00",
    adjustment_of_charge_id: daily.id, description: "Acréscimo solicitado", client_action_id: randomUUID(),
  });
  assert.deepEqual([increase.status, increase.json.error.reason], [409, "daily_system_reversed"]);
  assert.deepEqual(await snapshot(), beforeIncrease);
});

test("P-DIARIA-LOTE: desconto acompanha o dia relançado e a repetição não grava", async () => {
  const { PrismaSettlementUnitRunner } = await import("../src/modules/charging/charge-prisma.repository.js");
  const f = await dbSettlementFixture(true);
  const runner = new PrismaSettlementUnitRunner(h.client);
  const post = () => runner.run(f.tenantId, (unit) => unit.postDueDailies(f.tenantId, f.process.id, f.now, f.userId));
  assert.equal((await post()).accrued, 3);

  const [line] = (await f.dailyLines()).sort((a, b) => a.period_seq! - b.period_seq!);
  assert.ok(line);
  const discount = await f.addCharge({
    kind: "ADJUSTMENT", unit_amount: "10.00", total_amount: "-10.00",
    adjustment_of_charge_id: line.id, description: "Desconto autorizado", client_action_id: randomUUID(),
  });
  assert.equal(discount.status, 201, JSON.stringify(discount.json));
  await runner.run(f.tenantId, (unit) => unit.charges.reverseDailyCharges({
    tenantId: f.tenantId, processId: f.process.id, occurredAt: f.now, actorId: f.userId,
    description: "Estorno de diária sobre-acumulada (correção da data de entrada)",
    estornos: [{ dailyChargeId: line.id, currency: line.currency }],
  }));
  assert.equal((await post()).accrued, 1);
  const [replacement] = (await f.dailyLines()).filter((daily) => daily.period_seq === 4);
  assert.ok(replacement);
  assert.deepEqual(replacement.ref_date, line.ref_date);
  const carried = () => h.admin.processCharge.findMany({
    where: { tenant_id: f.tenantId, process_id: f.process.id, adjustment_of_charge_id: replacement.id },
    select: { total_amount: true },
  });
  assert.deepEqual((await carried()).map((adjustment) => adjustment.total_amount.toFixed(2)), ["-10.00"]);
  assert.equal((await post()).accrued, 0);
  assert.equal((await carried()).length, 1);
});

test("P-DIARIA-LOTE: data local repetida usa duas ocorrências e lote inválido não grava", async () => {
  const { PrismaChargeRepository, PrismaSettlementUnitRunner } = await import("../src/modules/charging/charge-prisma.repository.js");
  const { withTenantRls } = await import("../src/database/rls.js");
  const f = await dbSettlementFixture(true);
  const enteredAt = new Date("2026-11-01T04:30:00Z");
  const now = new Date("2026-11-03T05:00:00Z");
  assert.ok(f.process.yard_id);
  await h.admin.yard.update({ where: { id: f.process.yard_id }, data: { timezone: "America/New_York" } });
  await h.admin.impoundProcess.update({ where: { id: f.process.id }, data: { entered_at: enteredAt } });
  await h.admin.tariff.updateMany({ where: { tenant_id: f.tenantId }, data: { valid_from: enteredAt } });
  const tariff = await h.admin.tariff.findFirstOrThrow({ where: { tenant_id: f.tenantId, billing_mode: "DAILY" } });
  assert.ok(tariff.service_catalog_id);

  const first = {
    tenantId: f.tenantId, processId: f.process.id, duePeriodSeq: 1, refDateOccurrence: 1, refDate: "2026-11-01",
    unitAmount: "41.00", currency: "BRL", serviceCatalogId: tariff.service_catalog_id, tariffId: tariff.id,
    occurredAt: now, actorId: f.userId,
  };
  const snapshot = () => h.admin.impoundProcess.findUniqueOrThrow({
    where: { id: f.process.id }, select: { custody_seq_head: true, custody_hash_head: true },
  });
  const before = await snapshot();
  await assert.rejects(withTenantRls(h.client, f.tenantId, (tx) => new PrismaChargeRepository(tx).accrueDailyChargesInTransaction([
    first, { ...first, duePeriodSeq: 2, refDateOccurrence: 1 },
  ])), { statusCode: 409, reason: "daily_not_due_under_lock" });
  assert.deepEqual(await f.dailyLines(), []);
  assert.deepEqual(await snapshot(), before);

  const runner = new PrismaSettlementUnitRunner(h.client);
  const post = () => runner.run(f.tenantId, (unit) => unit.postDueDailies(f.tenantId, f.process.id, now, f.userId));
  assert.equal((await post()).accrued, 2);
  assert.deepEqual((await f.dailyLines()).sort((a, b) => a.period_seq! - b.period_seq!)
    .map((daily) => [daily.period_seq, daily.ref_date?.toISOString().slice(0, 10)]), [[1, "2026-11-01"], [2, "2026-11-01"]]);
  assert.equal((await post()).accrued, 0);
});

test("CA-2a a CA-2d: a rota de catálogo nomeia somente os perfis no alcance", async () => {
  // Os logins dos testes anteriores saem da mesma origem; servidor novo, contagem do limite por origem nova (o limite tem teste próprio).
  await h.religarServidor();
  const org = await diaryTestOrg(h, "diaria-alcance");
  const { tenantId } = org;
  const yardA = await yardFixture(tenantId);
  const yardB = await h.admin.yard.create({ data: { tenant_id: tenantId, branch_id: await insertFilialSql(h.admin, tenantId), name: "Pátio B", address: "Rua Dois", timezone: "UTC" } });
  const daily = await seedDbDailyPricing(h.admin, tenantId);
  const otherDaily = await seedDbDailyPricing(h.admin, tenantId);
  const profile = async (name: string, serviceId: string, yardId?: string, active = true) => {
    return h.admin.$transaction(async (tx) => {
      const created = await tx.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name, active, scope: "PUBLIC_AGREEMENT", daily_service_catalog_id: serviceId,
        applies_to_all_yards: yardId === undefined,
      } });
      if (yardId) await tx.jurisdictionProfileYard.create({ data: { tenant_id: tenantId, yard_id: yardId, profile_id: created.id } });
      return created;
    });
  };
  const shown = await profile("Perfil visível", daily, yardA.id);
  const all = await profile("Perfil geral", daily);
  const hidden = await profile("Perfil reservado", daily, yardB.id, false);
  await profile("Somente reservado", otherDaily, yardB.id);
  const scoped = await novoUsuario(h, tenantId, "com-patio", "manager");
  const noYard = await novoUsuario(h, tenantId, "sem-patio", "manager");
  await h.admin.userAccessScope.create({ data: {
    tenant_id: tenantId, user_id: scoped.userId, scope_type: "YARD", yard_id: yardA.id,
    created_by: org.userId, updated_by: org.userId,
  } });
  const scopedCall = await diaryApi(h, { ...scoped, tenantId });
  const noYardCall = await diaryApi(h, { ...noYard, tenantId });
  const orgCall = await diaryApi(h, org);
  const deactivate = async (call: typeof scopedCall, serviceId: string) => {
    const result = await call("PATCH", `/service-catalog/${serviceId}`, { is_active: false });
    assert.equal(result.status, 409, JSON.stringify(result.json));
    assert.equal(result.json.error.reason, "service_used_as_daily");
    return result.json;
  };
  const restricted = await deactivate(scopedCall, daily);
  assert.deepEqual(restricted.error.details, {
    profiles: [{ name: all.name, active: true }, { name: shown.name, active: true }], otherProfiles: true,
  });
  const raw = JSON.stringify(restricted);
  for (const privateValue of [hidden.name, hidden.id, yardB.id]) assert.equal(raw.includes(privateValue), false);
  assert.deepEqual((await deactivate(scopedCall, otherDaily)).error.details, { profiles: [], otherProfiles: true });
  assert.deepEqual((await deactivate(noYardCall, daily)).error.details, { profiles: [], otherProfiles: true });
  assert.deepEqual((await deactivate(orgCall, daily)).error.details, {
    profiles: [{ name: all.name, active: true }, { name: hidden.name, active: false }, { name: shown.name, active: true }],
  });
});

if (!historicalYardFixture) {
  test("CA-3a: recorte anterior à filial obrigatória", async (t) => {
    t.diagnostic(await runHistoricalYardFixture(process.env.ADMIN_DATABASE_URL ?? process.env.DATABASE_URL!, import.meta.url));
  });
} else test("CA-3a: Prisma acusa lacuna de cobertura de pátio legado sem filial com UOP", async () => {
  const org = await diaryTestOrg(h, "diaria-cobertura-sem-filial");
  const { tenantId, userId } = org;
  const [yard] = await h.admin.$queryRaw<Array<{ id: string; branch_id: string | null }>>`
    INSERT INTO yards (tenant_id, name, address, timezone)
    VALUES (${tenantId}::uuid, 'Pátio legado', 'Rua Um', 'UTC') RETURNING id, branch_id`;
  assert.ok(yard);
  const uop = await h.admin.branch.create({ data: {
    tenant_id: tenantId, name: "Unidade", code: "UOP", kind: "UOP", yard_id: yard.id,
  } });
  assert.equal(yard.branch_id, null);
  const daily = await seedDbDailyPricing(h.admin, tenantId);
  await h.admin.priceTable.updateMany({ where: { tenant_id: tenantId }, data: { branch_id: uop.id } });
  const profile = await h.admin.jurisdictionProfile.create({ data: {
    tenant_id: tenantId, name: "Convênio de teste", scope: "PUBLIC_AGREEMENT",
    applies_to_all_yards: true, daily_service_catalog_id: daily,
  } });
  const { buildPrismaJurisdictionService } = await import("../src/modules/jurisdiction/jurisdiction.service.js");
  const { createDefaultImpoundService } = await import("../src/modules/impound/impound.service.js");
  const who = { tenantId, userId, roles: ["manager"] as const, permissions: ["jurisdiction:read", "impound:create"] as const };
  const detail = await buildPrismaJurisdictionService(h.client).get(who, profile.id, true);
  const preview = await (await createDefaultImpoundService()).previewEntryCharges(who, {
    profile_id: profile.id, yard_id: yard.id, vehicle_category: "CAR",
  });
  assert.equal(preview.daily, null);
  assert.ok(preview.warnings.some(({ code }) => code === "NO_CURRENT_TARIFF"));
  assert.deepEqual(detail.dailyCoverageGaps?.filter(({ vehicleCategory }) => vehicleCategory === "CAR"), [
    { branchId: null, branchName: null, vehicleCategory: "CAR" },
  ]);
});

test("T-11 PATCH: trocar o serviço de perfil existente e desativar respeitam a ordem das travas", async (t) => {
  const { withTenantRls } = await import("../src/database/rls.js");
  const { databaseErrorCodes } = await import("../src/database/transient-db-error.js");
  const { PrismaJurisdictionRepository } = await import("../src/modules/jurisdiction/jurisdiction-prisma.repository.js");
  const { PrismaServiceCatalogRepository, RlsPrismaServiceCatalogRepository } = await import("../src/modules/service-catalog/service-catalog-prisma.repository.js");
  const { JurisdictionService } = await import("../src/modules/jurisdiction/jurisdiction.service.js");
  const reader = { listByUserForTenant: async () => [{ scope_type: "ORGANIZATION" }] };
  const locked = (error: unknown) => databaseErrorCodes(error).includes("55P03");

  for (const patchFirst of [true, false]) {
    await t.test(patchFirst ? "PATCH primeiro: desativação recebe 409" : "desativação primeiro: PATCH recebe 422", async () => {
      const { tenantId, userId } = await diaryTestOrg(h, patchFirst ? "patch-diaria-primeiro" : "desativar-antes-patch");
      const original = await seedDbDailyPricing(h.admin, tenantId);
      const replacement = await seedDbDailyPricing(h.admin, tenantId);
      const profile = await h.admin.jurisdictionProfile.create({ data: {
        tenant_id: tenantId, name: "Convênio", scope: "PUBLIC_AGREEMENT",
        applies_to_all_yards: true, daily_service_catalog_id: original,
      } });
      const holding = deferred<void>();
      const finish = deferred<void>();
      const patch = (pauseAfterUpdate: boolean) => withTenantRls(h.client, tenantId, async (tx) => {
        const profiles = new JurisdictionService(new PrismaJurisdictionRepository(tx), reader);
        const changed = await profiles.updateWithChanges(
          { tenantId, userId, roles: ["manager"], permissions: ["jurisdiction:update"] },
          profile.id, { daily_service_catalog_id: replacement },
        );
        if (pauseAfterUpdate) {
          holding.resolve();
          await finish.promise;
        }
        return changed;
      });
      const disable = (pauseBeforeRead: boolean) => {
        if (!pauseBeforeRead) {
          return new RlsPrismaServiceCatalogRepository(h.client).update({ tenantId, serviceId: replacement, isActive: false });
        }
        return withTenantRls(h.client, tenantId, (tx) => {
          const observed = new Proxy(tx, {
            get(target, method, receiver) {
              if (method !== "$queryRaw") return Reflect.get(target, method, receiver);
              return async (query: TemplateStringsArray, ...values: unknown[]) => {
                const sql = query.join("");
                if (sql.includes("FROM jurisdiction_profiles p") && sql.includes("daily_service_catalog_id")) {
                  holding.resolve();
                  await finish.promise;
                }
                return target.$queryRaw(query, ...values);
              };
            },
          }) satisfies Prisma.TransactionClient;
          return new PrismaServiceCatalogRepository(observed).update({ tenantId, serviceId: replacement, isActive: false });
        });
      };

      if (patchFirst) {
        const first = patch(true);
        try {
          await Promise.race([holding.promise, first]);
          await assert.rejects(withTenantRls(h.client, tenantId, (tx) => tx.$queryRaw`
            SELECT id FROM service_catalog WHERE tenant_id = ${tenantId}::uuid AND id = ${replacement}::uuid FOR UPDATE NOWAIT
          `), locked);
          const denied = assert.rejects(disable(false), { statusCode: 409, reason: "service_used_as_daily" });
          finish.resolve();
          assert.equal((await first).profile.dailyServiceCatalogId, replacement);
          await denied;
        } finally {
          finish.resolve();
          await first;
        }
      } else {
        const first = disable(true);
        try {
          await Promise.race([holding.promise, first]);
          await assert.rejects(withTenantRls(h.client, tenantId, (tx) => tx.$queryRaw`
            SELECT id FROM service_catalog WHERE tenant_id = ${tenantId}::uuid AND id = ${replacement}::uuid FOR SHARE NOWAIT
          `), locked);
          const denied = assert.rejects(patch(false), { statusCode: 422, reason: "daily_service_invalid" });
          finish.resolve();
          assert.equal((await first)?.isActive, false);
          await denied;
        } finally {
          finish.resolve();
          await first;
        }
      }
      const saved = await h.admin.jurisdictionProfile.findUniqueOrThrow({ where: { id: profile.id } });
      assert.equal(saved.daily_service_catalog_id, patchFirst ? replacement : original);
      const selected = await h.admin.serviceCatalog.findUniqueOrThrow({ where: { id: replacement } });
      assert.equal(selected.is_active, patchFirst);
    });
  }
});
