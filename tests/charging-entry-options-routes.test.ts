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
    const withoutScreen = await api.options(api.a, processId, ["charging:entry_items"]);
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
      const expected = grants.has("charging:entry_items") && grants.has("screen:impound_charges") ? 200 : 403;
      const result = await api.options(api.a, processId, undefined, role);
      assert.equal(result.status, expected, `${role}: ${JSON.stringify(result.body)}`);
      if (expected === 200) allowed += 1;
    }
    assert.equal(allowed, 9);
  });
});

test("T-E02 elegibilidade e vigência: insumos da tarifa vêm de loadAccrualContext, a data é a da entrada e a lista mede N", async () => {
  const { listEntryChargeOptions } = await import("../src/modules/charging/charge.entry-options.js");
  const tenantId = randomUUID();
  const processId = randomUUID();
  const enteredAt = new Date("2026-11-20T10:00:00.000Z");
  const reajuste = new Date("2026-12-01T00:00:00.000Z");
  const branchId = randomUUID();
  const services = Array.from({ length: 103 }, (_, index) => service(tenantId, `Serviço ${String(index).padStart(3, "0")}`));
  services.push({ ...service(tenantId, "Inativo"), status: "inactive", isActive: false });
  const counters = { list: 0, meta: 0, tariff: 0 };
  const tariffInputs: Array<Record<string, unknown>> = [];
  const ports = {
    getProcess: async () => ({ id: processId }),
    repository: { loadAccrualContext: async (t: string, p: string) => (t === tenantId && p === processId ? { tenantId, processId, enteredAt, timezone: "UTC", scope: "PRIVATE_CONTRACT", model: "ROLLING_24H", cap: "SIX_MONTHS", branchId, vehicleCategory: "MOTO", suspensions: [] } : undefined) },
    catalog: {
      list: async (input: { tenantId: string; limit?: number; offset?: number }) => {
        counters.list += 1;
        const own = services.filter((item) => item.tenantId === input.tenantId);
        const offset = input.offset ?? 0;
        return { items: own.slice(offset, offset + (input.limit ?? 100)), total: own.length, limit: input.limit ?? 100, offset };
      },
    },
    resolveCatalogMeta: async ({ serviceCatalogId }: { serviceCatalogId: string }) => {
      counters.meta += 1;
      if (serviceCatalogId === services[1]!.id) return undefined; // sem termos
      return { freeAllowance: serviceCatalogId === services[2]!.id ? Number.NaN : null, quantityCap: null };
    },
    resolveTariff: async (input: { serviceCatalogId: string; date: Date } & Record<string, unknown>) => {
      counters.tariff += 1;
      tariffInputs.push(input);
      if (input.serviceCatalogId === services[3]!.id) return undefined; // sem tarifa
      if (input.serviceCatalogId === services[4]!.id) return tariff("DAILY");
      if (input.serviceCatalogId === services[5]!.id) return tariff(undefined); // sem modalidade
      // reajuste posterior à entrada: a tarifa da data de entrada é UNIT; depois do reajuste viraria DAILY (excluída)
      return input.date.getTime() < reajuste.getTime() ? tariff("UNIT") : tariff("DAILY");
    },
  };
  const actor = { tenantId, userId: randomUUID(), roles: ["tenant_admin"], permissions: ["charging:create", "screen:impound_charges"] } as never;
  const started = performance.now();
  const result = await listEntryChargeOptions(actor, processId, ports as never);
  const wallMs = performance.now() - started;
  // 103 ativos − sem termos − termo não finito − sem tarifa − DAILY − sem modalidade = 98; o inativo nem entra.
  assert.equal(result.items.length, 98);
  assert.ok(result.items.every((item) => item.billingMode === "UNIT"), "tarifa vigente NA ENTRADA vence o reajuste posterior");
  assert.ok(!result.items.some((item) => ["Inativo", services[1]!.name, services[2]!.name, services[3]!.name, services[4]!.name, services[5]!.name].includes(item.serviceCatalogName)));
  assert.ok(result.items.some((item) => item.serviceCatalogId === services[102]!.id), "elegível depois da página 1 aparece");
  assert.ok(tariffInputs.every((input) => input.tenantId === tenantId && input.scope === "PRIVATE_CONTRACT" && input.branchId === branchId && input.vehicleCategory === "MOTO" && (input.date as Date).getTime() === enteredAt.getTime()));
  assert.deepEqual(result.items.map((item) => item.serviceCatalogName), [...result.items.map((item) => item.serviceCatalogName)].sort((x, y) => x.localeCompare(y, "pt-BR")));
  // Medida (R1-T, T-E02): N de candidatos, N de chamadas às duas portas e tempo de parede.
  console.log(`# medida T-E02: candidatos=${services.length} paginas=${counters.list} resolveCatalogMeta=${counters.meta} resolveTariff=${counters.tariff} parede_ms=${wallMs.toFixed(1)}`);
  assert.equal(counters.list, 2, "lotes de 100 até o total");
  assert.equal(counters.meta, 103, "uma leitura de termos por candidato ativo");
  assert.equal(counters.tariff, 101, "uma resolução de tarifa por candidato com termos finitos");
  const empty = await listEntryChargeOptions(actor, processId, { ...ports, catalog: { list: async () => ({ items: [], total: 0, limit: 100, offset: 0 }) } } as never);
  assert.deepEqual(empty, { items: [] }, "vazio honesto, sem preço zero inventado");
});

test("T-E04 recorte: processo de pátio fora do recorte do ator responde 404 process_not_found, igual a inexistente", async () => {
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [{ listEntryChargeOptions }, impound, { ChargeError }] = await Promise.all([
    import("../src/modules/charging/charge.entry-options.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/charging/charge.types.js"),
  ]);
  impound.resetImpoundRuntimeForTests();
  const tenantId = randomUUID();
  const repository = impound.getMemoryImpoundRepositoryForTests();
  const opened = await repository.openFromRemovalAtomic({ tenantId, serviceOrderId: randomUUID(), profileId: randomUUID(), originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: new Date(), actorId: undefined });
  let rows: Array<{ scope_type: string; yard_id?: string | null }> = [{ scope_type: "YARD", yard_id: randomUUID() }];
  const scoped = new impound.ImpoundService(repository, undefined, { listByUserForTenant: async () => rows });
  const loadAccrualContext = async () => ({ tenantId, processId: opened.id, timezone: "UTC", scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", suspensions: [] });
  const ports = {
    getProcess: (actor: never, id: string) => scoped.get(actor, id),
    repository: { loadAccrualContext },
    catalog: { list: async () => ({ items: [], total: 0, limit: 100, offset: 0 }) },
    resolveCatalogMeta: async () => undefined,
    resolveTariff: async () => undefined,
  };
  const actor = { tenantId, userId: randomUUID(), roles: ["legacy_yard_supervisor"], permissions: ["charging:create", "screen:impound_charges"] } as never;
  const outside = await listEntryChargeOptions(actor, opened.id, ports as never).then(() => null, (error: unknown) => error);
  const absent = await listEntryChargeOptions(actor, randomUUID(), ports as never).then(() => null, (error: unknown) => error);
  for (const error of [outside, absent]) {
    assert.ok(error instanceof ChargeError, String(error));
    assert.equal((error as InstanceType<typeof ChargeError>).statusCode, 404);
    assert.equal((error as InstanceType<typeof ChargeError>).reason, "process_not_found");
  }
  rows = [{ scope_type: "ORGANIZATION", yard_id: null }];
  assert.deepEqual(await listEntryChargeOptions(actor, opened.id, ports as never), { items: [] }, "controle: com o recorte da organização inteira o mesmo processo responde 200");
  impound.resetImpoundRuntimeForTests();
});

test("T-E03 sem JWT válido: 401; sem credencial nenhuma: recusa fechada; e os papéis nomeados no R1-A1", async () => {
  await withApi(async (api) => {
    const processId = await api.openProcess(api.a);
    const url = `${api.base}/api/v1/impound-processes/${processId}/entry-charge-options`;
    const invalid = await fetch(url, { headers: { authorization: "Bearer token-forjado" } });
    assert.equal(invalid.status, 401, await invalid.text());
    // Divergência registrada no diário (plano diz "sem JWT=401"): sem credencial nenhuma, o portão comum do app
    // responde 403 tenant_required, como nas rotas irmãs; nada é listado.
    const anonymous = await fetch(url);
    const anonymousBody = await anonymous.json() as { data?: unknown; error?: { reason?: string } };
    assert.equal(anonymous.status, 403, JSON.stringify(anonymousBody));
    assert.equal(anonymousBody.error?.reason, "tenant_required");
    assert.equal(anonymousBody.data, undefined);
    for (const [role, expected] of [["legacy_yard_supervisor", 200], ["legacy_release_operator", 200], ["operator", 403], ["auditor", 403], ["finance", 403]] as const) {
      const result = await api.options(api.a, processId, undefined, role);
      assert.equal(result.status, expected, `${role}: ${JSON.stringify(result.body)}`);
    }
  });
});

test("T-E04 consulta forjada e organizações B/C intactas", async () => {
  await withApi(async (api) => {
    const processA = await api.openProcess(api.a);
    const processB = await api.openProcess(api.b);
    await api.addItem(api.a, "Item A", "UNIT");
    await api.addItem(api.b, "Item B", "UNIT");
    await api.addItem(api.c, "Item C", "UNIT");
    const before = await api.snapshot([api.b.id, api.c.id], processB);
    const plain = await api.options(api.a, processA);
    const forged = await api.options(api.a, processA, undefined, undefined, `?tenantId=${api.b.id}&tenant_id=${api.b.id}&branchId=${randomUUID()}&profileId=${randomUUID()}&scope=PRIVATE_CONTRACT&date=2020-01-01`);
    assert.equal(forged.status, 200, JSON.stringify(forged.body));
    assert.deepEqual(forged.body, plain.body, "a consulta forjada não muda o contexto nem a resolução");
    assert.deepEqual(await api.snapshot([api.b.id, api.c.id], processB), before, "B/C byte a byte iguais");
  });
});

function service(tenantId: string, name: string) {
  return { id: randomUUID(), tenantId, name, requiresDestination: false, status: "active", isActive: true, createdAt: new Date(), updatedAt: new Date() };
}

function tariff(billingMode: string | undefined) {
  return { id: randomUUID(), tenantId: randomUUID(), priceTableId: randomUUID(), name: "Tarifa", unitPrice: 10, currency: "BRL", origin: "test", status: "active", isActive: true, createdAt: new Date(), updatedAt: new Date(), ...(billingMode === undefined ? {} : { billingMode }) };
}

type Reply = { status: number; body: { data: { items: Array<{ serviceCatalogId: string; serviceCatalogName: string }> }; error: { reason: string } } };
type Api = {
  a: Tenant; b: Tenant; c: Tenant; base: string;
  openProcess(tenant: Tenant): Promise<string>;
  addItem(tenant: Tenant, name: string, mode?: "UNIT" | "DAILY", freeAllowance?: number, quantityCap?: number): Promise<string>;
  addCatalogOnly(tenant: Tenant, name: string): Promise<string>;
  options(tenant: Tenant, processId: string, permissions?: readonly string[], role?: string, query?: string): Promise<Reply>;
  trackCatalogLookups(): { ids: string[]; stop(): void };
  snapshot(tenantIds: readonly string[], processId: string): Promise<string>;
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
      a, b, c, base,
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
      async snapshot(tenantIds, processId) {
        const catalogRepo = catalog.getMemoryServiceCatalogRepositoryForTests();
        const parts: unknown[] = [];
        for (const tenantId of tenantIds) {
          parts.push(await catalogRepo.list({ tenantId, limit: 500, offset: 0 }));
          parts.push(await tariffs.getMemoryTariffRepositoryForTests().list({ tenantId, limit: 500, offset: 0 } as never));
          parts.push(await charge.getMemoryChargeRepositoryForTests().listCharges({ tenantId, processId }));
        }
        return JSON.stringify(parts);
      },
      async options(tenant, processId, permissions = ["charging:entry_items", "screen:impound_charges"], role = "tenant_admin", query = "") {
        const response = await fetch(`${base}/api/v1/impound-processes/${processId}/entry-charge-options${query}`, { headers: { "x-tenant-id": tenant.id, "x-user-id": randomUUID(), "x-role": role, "x-permissions": permissions.join(",") } });
        return { status: response.status, body: await response.json() as Reply["body"] };
      },
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    reset();
  }
}
