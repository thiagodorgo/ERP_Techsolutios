import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";

const CREATE = ["charging:create", "screen:impound_charges"];
const READ = ["charging:read", "screen:impound_charges"];

test("charging-entry-routes — dois itens válidos", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  const distance = await api.item(api.a, "DISTANCE", 0.3);
  const unit = await api.item(api.a, "UNIT", 10);
  const result = await api.post(api.a, processId, {
    clientActionId: randomUUID(), items: [
      { serviceCatalogId: distance, informedQuantity: "0.15" },
      { serviceCatalogId: unit, informedQuantity: "2" },
    ],
  });
  assert.equal(result.status, 201, JSON.stringify(result.body));
  assert.deepEqual(result.body.data.charges.map((line: any) => line.totalAmount), ["0.05", "20.00"]);
  assert.equal(result.body.data.idempotentReplay, false);
}));

test("charging-entry-routes — lote vazio e XOR isenção", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  const unit = await api.item(api.a, "UNIT", 10);
  const empty = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [] });
  assert.equal(empty.status, 422); assert.equal(empty.body.error.reason, "no_charge_items");
  const xor = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId: unit }], exemptionReason: "Motivo válido" });
  assert.equal(xor.status, 422); assert.equal(xor.body.error.reason, "exemption_with_items");
}));

test("charging-entry-routes — matriz R-4", async () => withApi(async (api) => {
  const cases = [
    ["DISTANCE", "0", undefined, "zero_quantity"],
    ["HOURLY", "0", undefined, "zero_quantity"],
    ["AMOUNT", undefined, "0", "invalid_unit_amount"],
    ["UNIT", "1.5", undefined, "invalid_quantity"],
    ["DAILY", undefined, undefined, "daily_item_is_engine_only"],
  ] as const;
  for (const [mode, informedQuantity, unitAmount, reason] of cases) {
    const processId = await api.open(api.a);
    const serviceCatalogId = await api.item(api.a, mode, 10);
    const response = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId, informedQuantity, unitAmount }] });
    assert.equal(response.status, 422, JSON.stringify(response.body));
    assert.equal(response.body.error.reason, reason);
    assert.equal(response.body.error.details.itemIndex, 0);
  }
}));

test("charging-entry-routes — fronteira da franquia A", async () => withApi(async (api) => {
  for (const [quantity, status, total] of [["9.90", 422, undefined], ["10.00", 201, "0.00"], ["10.10", 201, "0.03"]] as const) {
    const processId = await api.open(api.a);
    const serviceCatalogId = await api.item(api.a, "DISTANCE", 0.3, 10);
    const response = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId, informedQuantity: quantity }] });
    assert.equal(response.status, status, JSON.stringify(response.body));
    if (total) assert.equal(response.body.data.charges[0].totalAmount, total);
  }
}));

test("charging-entry-routes — unicidade de remoção", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  const first = await api.item(api.a, "UNIT", 10);
  const second = await api.item(api.a, "UNIT", 20);
  const response = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [
    { serviceCatalogId: first, kind: "REMOVAL" }, { serviceCatalogId: second, kind: "REMOVAL" },
  ] });
  assert.equal(response.status, 409); assert.equal(response.body.error.reason, "removal_already_charged");
  assert.equal((await api.get(api.a, processId)).body.data.registered, false);
}));

test("charging-entry-routes — isenção", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  const created = await api.post(api.a, processId, { clientActionId: randomUUID(), exemptionReason: "  Ordem administrativa válida  " });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body.data.charges, []);
  const read = await api.get(api.a, processId);
  assert.equal(read.status, 200); assert.equal(read.body.data.exempt, true);
  assert.equal(read.body.data.exemptionReason, "Ordem administrativa válida");
}));

test("charging-entry-routes — papéis, dois portões e tenant", async () => withApi(async (api) => {
  const repositorySource = readFileSync(new URL("../src/modules/charging/charge.repository.ts", import.meta.url), "utf8");
  assert.equal(repositorySource.split("where: { tenantId_processId: { tenantId, processId } }, // M03-03c receipt tenant filter").length - 1, 1);
  const processA = await api.open(api.a);
  const processB = await api.open(api.b);
  const item = await api.item(api.a, "UNIT", 10);
  const body = { clientActionId: randomUUID(), items: [{ serviceCatalogId: item }] };
  assert.equal((await api.post(api.a, processA, body, ["screen:impound_charges"])).status, 403);
  assert.equal((await api.post(api.a, processA, body, ["charging:create"])).status, 403);
  const foreign = await api.post(api.a, processB, body);
  assert.equal(foreign.status, 404); assert.equal(foreign.body.error.reason, "process_not_found");
  const foreignRead = await api.get(api.a, processB);
  assert.equal(foreignRead.status, 404); assert.equal(foreignRead.body.error.reason, "process_not_found");
  assert.equal((await api.get(api.a, processA, ["screen:impound_charges"])).status, 403);
}));

type Api = {
  a: Tenant; b: Tenant;
  open(tenant: Tenant): Promise<string>;
  item(tenant: Tenant, mode: "DAILY" | "DISTANCE" | "HOURLY" | "UNIT" | "AMOUNT", price: number, allowance?: number): Promise<string>;
  post(tenant: Tenant, processId: string, body: unknown, permissions?: readonly string[]): Promise<{ status: number; body: any }>;
  get(tenant: Tenant, processId: string, permissions?: readonly string[]): Promise<{ status: number; body: any }>;
};

async function withApi(run: (api: Api) => Promise<void>): Promise<void> {
  process.env.CORE_SAAS_PERSISTENCE = "memory"; process.env.LOG_LEVEL = "silent";
  const [{ createApp }, coreModule, storeModule, adapterModule, impound, charge, catalog, tariffs, prices] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"), import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/impound/impound.service.js"), import("../src/modules/charging/charge.service.js"),
    import("../src/modules/service-catalog/service-catalog.service.js"), import("../src/modules/tariffs/tariff.service.js"),
    import("../src/modules/price-tables/price-table.service.js"),
  ]);
  const reset = () => { impound.resetImpoundRuntimeForTests(); charge.resetChargeRuntimeForTests(); catalog.resetServiceCatalogRuntimeForTests(); tariffs.resetTariffRuntimeForTests(); prices.resetPriceTableRuntimeForTests(); };
  reset();
  const core = new coreModule.CoreSaasRegistry(new storeModule.InMemoryCoreSaasStore());
  const a = core.createTenant({ name: `Organização A ${randomUUID()}`, modules: ["dashboard"] });
  const b = core.createTenant({ name: `Organização B ${randomUUID()}`, modules: ["dashboard"] });
  const server = createApp(new adapterModule.MemoryCoreSaasAdapter(core)).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const actor = randomUUID();
  const tables = new Map<string, string>();
  const table = async (tenant: Tenant) => {
    const known = tables.get(tenant.id); if (known) return known;
    const made = await prices.getMemoryPriceTableRepositoryForTests().create({ tenantId: tenant.id, name: "Tabela", currency: "BRL", version: 1, status: "published" });
    tables.set(tenant.id, made.id); return made.id;
  };
  const api: Api = {
    a, b,
    async open(tenant) {
      const profileId = randomUUID(); const now = new Date();
      const opened = await impound.getMemoryImpoundRepositoryForTests().openFromRemovalAtomic({ tenantId: tenant.id, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: now });
      charge.getMemoryChargeRepositoryForTests().setProfileForTests(tenant.id, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS" });
      return opened.id;
    },
    async item(tenant, mode, price, allowance) {
      const item = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId: tenant.id, name: `Item ${randomUUID()}`, requiresDestination: false, status: "active", ...(allowance === undefined ? {} : { freeAllowance: allowance }) });
      await tariffs.getMemoryTariffRepositoryForTests().create({ tenantId: tenant.id, priceTableId: await table(tenant), serviceCatalogId: item.id, name: "Tarifa", unitPrice: price, currency: "BRL", origin: "test", billingMode: mode, status: "active" });
      return item.id;
    },
    post: (tenant, processId, body, permissions = CREATE) => request(base, tenant, actor, "POST", processId, body, permissions),
    get: (tenant, processId, permissions = READ) => request(base, tenant, actor, "GET", processId, undefined, permissions),
  };
  try { await run(api); } finally { await new Promise<void>((resolve) => (server as Server).close(() => resolve())); reset(); }
}

async function request(base: string, tenant: Tenant, actor: string, method: string, processId: string, body: unknown, permissions: readonly string[]) {
  const response = await fetch(`${base}/api/v1/impound-processes/${processId}/entry-charges`, {
    method, headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": actor, "x-role": "tenant_admin", "x-permissions": permissions.join(",") },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : null };
}
