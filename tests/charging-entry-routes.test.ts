import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import type { Tenant } from "../src/modules/core-saas/types/core-saas.types.js";

const CREATE = ["charging:create", "charging:entry_items", "screen:impound_charges"];
const READ = ["charging:read", "screen:impound_charges"];

test("charging-entry-contract — A-34 documenta corpo, resposta, replay e falhas", () => {
  const contract = readFileSync(new URL("../API_CONTRACTS.md", import.meta.url), "utf8");
  const row = contract.split("\n").find((line) => line.includes("`/impound-processes/:id/entry-charges`"));
  assert.ok(row, "a rota A-34 precisa constar em API_CONTRACTS.md");
  for (const literal of [
    "entry_charge_composition@2026-12-12.b-leg-m03-03c",
    "idempotentReplay:false",
    "idempotentReplay:true",
    "idempotency_key_reused",
    "no_current_tariff",
    "billing_mode_unset",
    "400 `invalid_items`, `invalid_kind`, `required_field`, `invalid_uuid`, `invalid_quantity` (formato), `invalid_amount`, `negative_amount` ou `field_too_long`",
  ]) assert.ok(row.includes(literal), `contrato A-34 sem ${literal}`);
});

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

test("B-J5-PERM: chave de itens não autoriza isenção e não grava", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  const permissions = ["charging:entry_items", "screen:impound_charges"];
  const before = await api.counts(api.a, processId);
  const denied = await api.post(api.a, processId, { clientActionId: randomUUID(), exemptionReason: "Ordem administrativa válida" }, permissions);
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  assert.equal(denied.body.error.reason, "entry_exemption_forbidden");
  assert.deepEqual(await api.counts(api.a, processId), before);
  const item = await api.item(api.a, "UNIT", 10);
  const created = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId: item }] }, permissions);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const receipt = await api.get(api.a, processId, permissions);
  assert.equal(receipt.status, 200, JSON.stringify(receipt.body));
}));

test("B-J5-PERM: valor digitado exige lançar cobrança; sem ela vale o preço da tarifa", async () => withApi(async (api) => {
  const permissions = ["charging:entry_items", "screen:impound_charges"];
  const processId = await api.open(api.a);
  const serviceCatalogId = await api.item(api.a, "AMOUNT", 100);
  const before = await api.counts(api.a, processId);
  const denied = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId, unitAmount: "0.01" }] }, permissions);
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  assert.equal(denied.body.error.reason, "entry_amount_forbidden");
  assert.deepEqual(await api.counts(api.a, processId), before);
  const created = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId }] }, permissions);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.charges[0].totalAmount, "100.00");
  const manager = await api.open(api.a);
  const typed = await api.post(api.a, manager, { clientActionId: randomUUID(), items: [{ serviceCatalogId, unitAmount: "80.00" }] });
  assert.equal(typed.status, 201, JSON.stringify(typed.body));
  assert.equal(typed.body.data.charges[0].totalAmount, "80.00");
}));

test("remoção que faltou na recepção: preço da tarifa, uma vez só, e nunca depois da saída", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  const serviceCatalogId = await api.item(api.a, "AMOUNT", 180);
  const removal = () => ({ clientActionId: randomUUID(), items: [{ serviceCatalogId, kind: "REMOVAL" }] });

  for (const status of ["RELEASED", "TRANSFERRED_OUT", "CLOSED"]) {
    const gone = await api.open(api.a);
    await api.setStatus(api.a, gone, status);
    const refused = await api.post(api.a, gone, removal());
    assert.deepEqual([refused.status, refused.body.error.reason], [409, "process_left_custody"], status);
    assert.deepEqual(await api.counts(api.a, gone), { charges: 0, receipts: 0, events: 0 });
  }

  await api.setStatus(api.a, processId, "ACTIVE_CUSTODY");
  const first = removal();
  const created = await api.post(api.a, processId, first);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.deepEqual(created.body.data.charges.map((line: any) => [line.kind, line.totalAmount]), [["REMOVAL", "180.00"]]);
  assert.equal((await api.post(api.a, processId, removal())).status, 409);
  // A repetição do MESMO envio devolve o recibo, mesmo que o veículo já tenha saído.
  await api.setStatus(api.a, processId, "RELEASED");
  assert.equal((await api.post(api.a, processId, first)).body.data.idempotentReplay, true);
  assert.equal((await api.counts(api.a, processId)).charges, 1);
}));

test("remoção depois de uma entrada só com adicionais: mesma rota e permissão, preço da tarifa, uma vez, com saída e isenção valendo", async () => withApi(async (api) => {
  const extra = await api.item(api.a, "UNIT", 50);
  const towing = await api.item(api.a, "AMOUNT", 180);
  const perKm = await api.item(api.a, "DISTANCE", 3, 10);
  const send = (processId: string, item: Record<string, unknown> = {}, clientActionId: string = randomUUID()) =>
    api.post(api.a, processId, { clientActionId, items: [{ serviceCatalogId: towing, kind: "REMOVAL", ...item }] }, ["charging:entry_items", "screen:impound_charges"]);
  const received = async () => {
    const processId = await api.open(api.a);
    assert.equal((await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId: extra }] })).status, 201);
    await api.setStatus(api.a, processId, "ACTIVE_CUSTODY");
    return processId;
  };

  const processId = await received();
  // O valor diferente da tarifa e a quantidade abaixo da franquia não gastam a única remoção.
  assert.equal((await send(processId, { unitAmount: "1.00" })).body.error.reason, "entry_amount_forbidden");
  assert.equal((await send(processId, { serviceCatalogId: perKm, informedQuantity: "5.00" })).body.error.reason, "quantity_below_allowance");
  // Outro adicional, ou a remoção junto de outro item, continua sendo uma segunda composição.
  assert.equal((await send(processId, { serviceCatalogId: extra, kind: "ADDITIONAL" })).body.error.reason, "entry_composition_already_registered");
  const mixed = await api.post(api.a, processId, { clientActionId: randomUUID(), items: [{ serviceCatalogId: towing, kind: "REMOVAL" }, { serviceCatalogId: extra }] });
  assert.equal(mixed.body.error.reason, "entry_composition_already_registered");

  const keys = [randomUUID(), randomUUID()];
  const twice = await Promise.all(keys.map((key) => send(processId, {}, key)));
  assert.deepEqual(twice.map((item) => item.status).sort(), [201, 409], JSON.stringify(twice.map((item) => item.body)));
  const won = twice.findIndex((item) => item.status === 201);
  const charges = twice[won]!.body.data.charges;
  assert.deepEqual(charges.map((line: any) => [line.kind, line.totalAmount]), [["REMOVAL", "180.00"]]);
  assert.equal((await send(processId)).body.error.reason, "removal_already_charged");
  const other = await received();
  assert.equal((await send(other, {}, keys[won])).body.error.reason, "idempotency_key_reused");
  assert.equal((await send(processId, { unitAmount: "180.00" }, keys[won])).body.error.reason, "idempotency_key_reused");
  await api.setStatus(api.a, processId, "RELEASED");
  const replay = await send(processId, {}, keys[won]);
  assert.deepEqual([replay.status, replay.body.data.idempotentReplay, replay.body.data.charges[0].id], [200, true, charges[0].id]);
  assert.deepEqual(await api.counts(api.a, processId), { charges: 2, receipts: 1, events: 2 });

  for (const status of ["RELEASED", "TRANSFERRED_OUT", "CLOSED"]) {
    const gone = await received();
    await api.setStatus(api.a, gone, status);
    const refused = await send(gone);
    assert.deepEqual([refused.status, refused.body.error?.reason], [409, "process_left_custody"], status);
    assert.equal((await api.counts(api.a, gone)).charges, 1);
  }

  const exempt = await api.open(api.a);
  assert.equal((await api.post(api.a, exempt, { clientActionId: randomUUID(), exemptionReason: "Ordem administrativa válida" })).status, 201);
  await api.setStatus(api.a, exempt, "ACTIVE_CUSTODY");
  const refused = await send(exempt);
  assert.deepEqual([refused.status, refused.body.error?.reason], [409, "entry_exempted"]);
  const viaCharges = await api.post(api.a, exempt, { kind: "REMOVAL", service_catalog_id: towing, unit_amount: "180.00" }, CREATE, "charges");
  assert.deepEqual([viaCharges.status, viaCharges.body.error?.reason], [409, "entry_exempted"]);
  assert.equal((await api.counts(api.a, exempt)).charges, 0);
}));

test("charging-entry-routes — replay usa o corpo canônico do cliente", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  const serviceCatalogId = await api.item(api.a, "UNIT", 10);
  const clientActionId = randomUUID();
  const body = { clientActionId, items: [{ serviceCatalogId }] };
  const created = await api.post(api.a, processId, body);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  await api.reprice(api.a, serviceCatalogId, 99);
  const replay = await api.post(api.a, processId, body);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.data.idempotentReplay, true);
  assert.equal(replay.body.data.charges[0].totalAmount, "10.00");
  assert.deepEqual(await api.counts(api.a, processId), { charges: 1, receipts: 1, events: 1 });
  await api.deactivateCatalog(api.a, serviceCatalogId);
  const replayAfterDeactivation = await api.post(api.a, processId, body);
  assert.equal(replayAfterDeactivation.status, 200, JSON.stringify(replayAfterDeactivation.body));
  assert.equal(replayAfterDeactivation.body.data.idempotentReplay, true);
  const divergent = await api.post(api.a, processId, {
    clientActionId,
    items: [{ serviceCatalogId, informedQuantity: "2" }],
  });
  assert.equal(divergent.status, 409, JSON.stringify(divergent.body));
  assert.equal(divergent.body.error.reason, "idempotency_key_reused");
}));

test("charging-entry-routes — isenção em memória exige processo da organização", async () => withApi(async (api) => {
  const response = await api.post(api.a, randomUUID(), {
    clientActionId: randomUUID(),
    exemptionReason: "Ordem administrativa válida",
  });
  assert.equal(response.status, 404, JSON.stringify(response.body));
  assert.equal(response.body.error.reason, "process_not_found");
}));

test("charging-entry-routes — leitura exige os dois portões e razões tarifárias são estáveis", async () => withApi(async (api) => {
  const processId = await api.open(api.a);
  assert.equal((await api.get(api.a, processId, ["charging:read"])).status, 403);

  const withoutTariff = await api.catalog(api.a);
  const missing = await api.post(api.a, processId, {
    clientActionId: randomUUID(),
    items: [{ serviceCatalogId: withoutTariff }],
  });
  assert.equal(missing.status, 422, JSON.stringify(missing.body));
  assert.equal(missing.body.error.reason, "no_current_tariff");

  const otherProcess = await api.open(api.a);
  const withoutMode = await api.catalog(api.a);
  await api.addTariff(api.a, withoutMode, undefined, 10);
  const unset = await api.post(api.a, otherProcess, {
    clientActionId: randomUUID(),
    items: [{ serviceCatalogId: withoutMode }],
  });
  assert.equal(unset.status, 422, JSON.stringify(unset.body));
  assert.equal(unset.body.error.reason, "billing_mode_unset");
}));

test("charging-entry-routes — papéis, dois portões e tenant", async () => withApi(async (api) => {
  const repositorySource = readFileSync(new URL("../src/modules/charging/charge.repository.ts", import.meta.url), "utf8");
  assert.equal(repositorySource.split("where: { tenantId_processId: { tenantId, processId } }, // M03-03c receipt tenant filter").length - 1, 1);
  const processA = await api.open(api.a);
  const processB = await api.open(api.b);
  const item = await api.item(api.a, "UNIT", 10);
  const body = { clientActionId: randomUUID(), items: [{ serviceCatalogId: item }] };
  assert.equal((await api.post(api.a, processA, body, ["screen:impound_charges"])).status, 403);
  assert.equal((await api.post(api.a, processA, body, ["charging:entry_items"])).status, 403);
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
  setStatus(tenant: Tenant, processId: string, status: string): Promise<void>;
  catalog(tenant: Tenant): Promise<string>;
  addTariff(tenant: Tenant, serviceCatalogId: string, mode: "DAILY" | "DISTANCE" | "HOURLY" | "UNIT" | "AMOUNT" | undefined, price: number): Promise<void>;
  reprice(tenant: Tenant, serviceCatalogId: string, price: number): Promise<void>;
  deactivateCatalog(tenant: Tenant, serviceCatalogId: string): Promise<void>;
  counts(tenant: Tenant, processId: string): Promise<{ charges: number; receipts: number; events: number }>;
  post(tenant: Tenant, processId: string, body: unknown, permissions?: readonly string[], path?: string): Promise<{ status: number; body: any }>;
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
  const tariffIds = new Map<string, string>();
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
    async setStatus(tenant, processId, status) {
      const { processes } = impound.getMemoryImpoundRepositoryForTests() as unknown as { processes: Map<string, { status: string }> };
      const stored = await impound.getMemoryImpoundRepositoryForTests().findProcessById(tenant.id, processId);
      assert.ok(stored && processes.has(processId));
      processes.set(processId, { ...stored, status });
    },
    async catalog(tenant) {
      const item = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId: tenant.id, name: `Item ${randomUUID()}`, requiresDestination: false, status: "active" });
      return item.id;
    },
    async addTariff(tenant, serviceCatalogId, mode, price) {
      const tariff = await tariffs.getMemoryTariffRepositoryForTests().create({ tenantId: tenant.id, priceTableId: await table(tenant), serviceCatalogId, name: "Tarifa", unitPrice: price, currency: "BRL", origin: "test", ...(mode === undefined ? {} : { billingMode: mode }), status: "active" });
      tariffIds.set(`${tenant.id}:${serviceCatalogId}`, tariff.id);
    },
    async item(tenant, mode, price, allowance) {
      const item = await catalog.getMemoryServiceCatalogRepositoryForTests().create({ tenantId: tenant.id, name: `Item ${randomUUID()}`, requiresDestination: false, status: "active", ...(allowance === undefined ? {} : { freeAllowance: allowance }) });
      await api.addTariff(tenant, item.id, mode, price);
      return item.id;
    },
    async reprice(tenant, serviceCatalogId, price) {
      const tariffId = tariffIds.get(`${tenant.id}:${serviceCatalogId}`);
      assert.ok(tariffId);
      await tariffs.getMemoryTariffRepositoryForTests().update({ tenantId: tenant.id, tariffId, unitPrice: price });
    },
    async deactivateCatalog(tenant, serviceCatalogId) {
      await catalog.getMemoryServiceCatalogRepositoryForTests().update({ tenantId: tenant.id, serviceCatalogId, isActive: false });
    },
    async counts(tenant, processId) {
      const [charges, receipt, events] = await Promise.all([
        charge.getMemoryChargeRepositoryForTests().listCharges({ tenantId: tenant.id, processId }),
        charge.getMemoryChargeRepositoryForTests().getEntryComposition(tenant.id, processId),
        impound.getMemoryImpoundRepositoryForTests().listEvents(tenant.id, processId),
      ]);
      return { charges: charges.length, receipts: receipt ? 1 : 0, events: events.filter((event) => event.type === "CHARGE_ACCRUAL").length };
    },
    post: (tenant, processId, body, permissions = CREATE, path) => request(base, tenant, actor, "POST", processId, body, permissions, path),
    get: (tenant, processId, permissions = READ) => request(base, tenant, actor, "GET", processId, undefined, permissions),
  };
  try { await run(api); } finally { await new Promise<void>((resolve) => (server as Server).close(() => resolve())); reset(); }
}

async function request(base: string, tenant: Tenant, actor: string, method: string, processId: string, body: unknown, permissions: readonly string[], path = "entry-charges") {
  const response = await fetch(`${base}/api/v1/impound-processes/${processId}/${path}`, {
    method, headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": actor, "x-role": "tenant_admin", "x-permissions": permissions.join(",") },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : null };
}
