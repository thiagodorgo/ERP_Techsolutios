import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";

test("T-E01 opções do processo: GET real expõe só campos públicos e decimais do catálogo", async () => {
  await withApi(async (api) => {
    const processId = await api.openProcess(api.a);
    const id = await api.addItem(api.a, "Serviço de remoção", "UNIT", 0.5, 100);
    const result = await api.options(api.a, processId);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.deepEqual(result.body.data.items, [{ serviceCatalogId: id, serviceCatalogName: "Serviço de remoção", billingMode: "UNIT", freeAllowance: "0.5", quantityCap: "100" }]);
    assert.deepEqual(Object.keys(result.body.data.items[0]).sort(), ["billingMode", "freeAllowance", "quantityCap", "serviceCatalogId", "serviceCatalogName"]);
  });
});

test("T-E04 isolamento: processo B e inexistente respondem igual; catálogo B/C não entra", async () => {
  await withApi(async (api) => {
    const processA = await api.openProcess(api.a);
    const processB = await api.openProcess(api.b);
    const itemA = await api.addItem(api.a, "Item A", "UNIT");
    await api.addItem(api.b, "Item B", "UNIT");
    await api.addItem(api.c, "Item C", "UNIT");
    const lookups = api.trackCatalogLookups();
    try {
      const own = await api.options(api.a, processA);
      assert.equal(own.status, 200, JSON.stringify(own.body));
      assert.deepEqual(own.body.data.items.map((item: { serviceCatalogName: string }) => item.serviceCatalogName), ["Item A"]);
      const cross = await api.options(api.a, processB);
      const absent = await api.options(api.a, randomUUID());
      assert.equal(cross.status, 404, JSON.stringify(cross.body));
      assert.equal(absent.status, 404, JSON.stringify(absent.body));
      assert.equal(cross.body.error.reason, absent.body.error.reason);
      assert.deepEqual(lookups.ids, [itemA], "não consultar metadados de itens B/C ao listar A");
    } finally {
      lookups.stop();
    }
  });
});

test("T-E02 elegibilidade: percorre 101 itens e exclui diária e item sem tarifa", async () => {
  await withApi(async (api) => {
    const processId = await api.openProcess(api.a);
    const oldest = await api.addItem(api.a, "Elegível da segunda página", "UNIT");
    for (let i = 0; i < 100; i += 1) await api.addItem(api.a, `Item ${String(i).padStart(3, "0")}`, "UNIT");
    await api.addItem(api.a, "Diária reservada", "DAILY");
    await api.addCatalogOnly(api.a, "Sem tarifa");
    await api.addItem(api.a, "Sem modalidade", undefined);
    const result = await api.options(api.a, processId);
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.data.items.length, 101);
    assert.ok(result.body.data.items.some((item: { serviceCatalogId: string }) => item.serviceCatalogId === oldest));
    assert.ok(result.body.data.items.every((item: { serviceCatalogName: string }) => item.serviceCatalogName !== "Diária reservada"));
    assert.ok(result.body.data.items.every((item: { serviceCatalogName: string }) => !["Sem tarifa", "Sem modalidade"].includes(item.serviceCatalogName)));
  });
});

test("T-E03 dois portões: create e tela são ambos necessários", async () => {
  await withApi(async (api) => {
    const processId = await api.openProcess(api.a);
    const allowed = await api.options(api.a, processId);
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    const withoutCreate = await api.options(api.a, processId, ["screen:impound_charges"]);
    assert.equal(withoutCreate.status, 403, JSON.stringify(withoutCreate.body));
    const withoutScreen = await api.options(api.a, processId, ["charging:create"]);
    assert.equal(withoutScreen.status, 403, JSON.stringify(withoutScreen.body));
  });
});

test("T-E03 catálogo de papéis: cada papel recebe o portão real da rota", async () => {
  const { DEFAULT_ROLES, ROLE_PERMISSIONS } = await import("../src/modules/core-saas/permissions/catalog.js");
  await withApi(async (api) => {
    const processId = await api.openProcess(api.a);
    let allowed = 0;
    for (const role of DEFAULT_ROLES) {
      const grants = new Set<string>((ROLE_PERMISSIONS as Record<string, readonly string[]>)[role] ?? []);
      const expected = grants.has("charging:create") && grants.has("screen:impound_charges") ? 200 : 403;
      const result = await api.options(api.a, processId, undefined, role);
      assert.equal(result.status, expected, `${role}: ${JSON.stringify(result.body)}`);
      if (expected === 200) allowed += 1;
    }
    assert.equal(allowed, 7);
  });
});

type Reply = { status: number; body: { data: { items: Array<{ serviceCatalogId: string; serviceCatalogName: string }> }; error: { reason: string } } };
type Api = {
  a: Tenant; b: Tenant; c: Tenant;
  openProcess(tenant: Tenant): Promise<string>;
  addItem(tenant: Tenant, name: string, mode?: "UNIT" | "DAILY", freeAllowance?: number, quantityCap?: number): Promise<string>;
  addCatalogOnly(tenant: Tenant, name: string): Promise<string>;
  options(tenant: Tenant, processId: string, permissions?: readonly string[], role?: string): Promise<Reply>;
  trackCatalogLookups(): { ids: string[]; stop(): void };
};

async function withApi(callback: (api: Api) => Promise<void>): Promise<void> {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [appModule, coreModule, adapterModule, storeModule, impound, charge, catalog, tariffs, prices] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/service-catalog/service-catalog.service.js"),
    import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
  ]);
  const reset = () => {
    impound.resetImpoundRuntimeForTests();
    charge.resetChargeRuntimeForTests();
    catalog.resetServiceCatalogRuntimeForTests();
    tariffs.resetTariffRuntimeForTests();
    prices.resetPriceTableRuntimeForTests();
  };
  reset();
  const core = new coreModule.CoreSaasRegistry(new storeModule.InMemoryCoreSaasStore());
  const a = core.createTenant({ name: "Organização A", modules: ["dashboard"] });
  const b = core.createTenant({ name: "Organização B", modules: ["dashboard"] });
  const c = core.createTenant({ name: "Organização C", modules: ["dashboard"] });
  const server = appModule.createApp(new adapterModule.MemoryCoreSaasAdapter(core)).listen(0);
  const tables = new Map<string, string>();
  async function tableOf(tenantId: string): Promise<string> {
    const existing = tables.get(tenantId);
    if (existing) return existing;
    const table = await prices.getMemoryPriceTableRepositoryForTests().create({ tenantId, name: `Tabela ${randomUUID()}`, currency: "BRL", version: 1, status: "published" });
    tables.set(tenantId, table.id);
    return table.id;
  }
  try {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${address.port}`;
    await callback({
      a, b, c,
      async openProcess(tenant) {
        const t0 = new Date(Date.now() - 3_600_000);
        const profileId = randomUUID();
        const repository = impound.getMemoryImpoundRepositoryForTests();
        const process = await repository.openFromRemovalAtomic({ tenantId: tenant.id, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined });
        await repository.applyTransition({ tenantId: tenant.id, processId: process.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined } });
        charge.getMemoryChargeRepositoryForTests().setProfileForTests(tenant.id, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
        charge.getMemoryChargeRepositoryForTests().setTimezoneForTests(tenant.id, process.id, "UTC");
        return process.id;
      },
      async addItem(tenant, name, mode, freeAllowance, quantityCap) {
        const item = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId: tenant.id, name, requiresDestination: false, status: "active", ...(freeAllowance === undefined ? {} : { freeAllowance }), ...(quantityCap === undefined ? {} : { quantityCap }) });
        await tariffs.getMemoryTariffRepositoryForTests().create({ tenantId: tenant.id, priceTableId: await tableOf(tenant.id), serviceCatalogId: item.id, name: "Tarifa", unitPrice: 10, currency: "BRL", origin: "test", status: "active", ...(mode === undefined ? {} : { billingMode: mode }) });
        return item.id;
      },
      async addCatalogOnly(tenant, name) {
        const item = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId: tenant.id, name, requiresDestination: false, status: "active" });
        return item.id;
      },
      trackCatalogLookups() {
        const repository = catalog.getMemoryServiceCatalogRepositoryForTests();
        const original = repository.findById.bind(repository);
        const ids: string[] = [];
        repository.findById = async (tenantId, id) => { ids.push(id); return original(tenantId, id); };
        return { ids, stop() { repository.findById = original; } };
      },
      async options(tenant, processId, permissions = ["charging:create", "screen:impound_charges"], role = "tenant_admin") {
        const response = await fetch(`${base}/api/v1/impound-processes/${processId}/entry-charge-options`, { headers: { "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": role, "x-permissions": permissions.join(",") } });
        return { status: response.status, body: await response.json() as Reply["body"] };
      },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    reset();
  }
}
