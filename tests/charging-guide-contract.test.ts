import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { toProcessChargeListDto, toChargeStatementDto } from "../src/modules/charging/charge.dto.js";
import { withChargeCatalogNames } from "../src/modules/charging/charge.names.js";
import type { ChargeStatement, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { InMemoryServiceCatalogRepository } from "../src/modules/service-catalog/service-catalog.repository.js";

test("T-E06 nome resolvido só na organização: rótulo atual e financeiro histórico intacto", async () => {
  const a = randomUUID();
  const b = randomUUID();
  const catalog = new InMemoryServiceCatalogRepository();
  const own = await catalog.create({ tenantId: a, name: "Remoção inicial", requiresDestination: false, status: "active" });
  const foreign = await catalog.create({ tenantId: b, name: "Nome privado B", requiresDestination: false, status: "active" });
  const charges = [charge(a, own.id), charge(a, foreign.id), charge(a, randomUUID())];
  const before = charges.map(({ description, totalAmount }) => ({ description, totalAmount }));
  const first = await withChargeCatalogNames(a, charges, catalog);
  assert.deepEqual(first.map((line) => line.serviceCatalogName), ["Remoção inicial", null, null]);
  assert.deepEqual(first.map(({ description, totalAmount }) => ({ description, totalAmount })), before);
  assert.deepEqual(toProcessChargeListDto(first).items.map((line) => line.serviceCatalogName), ["Remoção inicial", null, null]);
  const statement = statementOf(first);
  assert.deepEqual(toChargeStatementDto(statement).lines.map((line) => line.serviceCatalogName), ["Remoção inicial", null, null]);
  await catalog.update({ tenantId: a, serviceId: own.id, name: "Remoção atualizada" });
  const renamed = await withChargeCatalogNames(a, charges, catalog);
  assert.equal(renamed[0]?.serviceCatalogName, "Remoção atualizada");
  assert.deepEqual(renamed.map(({ description, totalAmount }) => ({ description, totalAmount })), before);
});

function charge(tenantId: string, serviceCatalogId: string): ProcessCharge {
  const now = new Date("2026-12-06T12:00:00.000Z");
  return { id: randomUUID(), tenantId, processId: randomUUID(), kind: "ADDITIONAL", serviceCatalogId, description: "Descrição histórica", quantity: "1.00", unitAmount: "40.00", totalAmount: "40.00", currency: "BRL", createdAt: now, updatedAt: now };
}

function statementOf(lines: readonly ProcessCharge[]): ChargeStatement {
  return { processId: randomUUID(), currency: "BRL", lines, subtotals: [{ kind: "ADDITIONAL", total: "120.00", paid: "0.00", balance: "120.00" }], total: "120.00", paidTotal: "0.00", balance: "120.00", asOfSource: "now", asOf: "2026-12-06T12:00:00.000Z", reconciliationPending: false, overAccruedDailies: 0 };
}

test("T-E06 pela rota: GET charges e statement trazem o nome da própria organização e só o rótulo muda", async () => {
  process.env.LOG_LEVEL = "silent";
  process.env.CORE_SAAS_PERSISTENCE = "memory";
  const [appModule, coreModule, adapterModule, storeModule, impound, chargeModule, catalogModule] = await Promise.all([
    import("../src/app.js"),
    import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"),
    import("../src/modules/core-saas/store/core-saas.store.js"),
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/service-catalog/service-catalog.service.js"),
  ]);
  const reset = () => {
    impound.resetImpoundRuntimeForTests();
    chargeModule.resetChargeRuntimeForTests();
    catalogModule.resetServiceCatalogRuntimeForTests();
  };
  reset();
  const core = new coreModule.CoreSaasRegistry(new storeModule.InMemoryCoreSaasStore());
  const a = core.createTenant({ name: "Organização A", modules: ["dashboard"] });
  const b = core.createTenant({ name: "Organização B", modules: ["dashboard"] });
  const server = appModule.createApp(new adapterModule.MemoryCoreSaasAdapter(core)).listen(0);
  try {
    if (!server.listening) await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const catalog = catalogModule.getMemoryServiceCatalogRepositoryForTests();
    const charges = chargeModule.getMemoryChargeRepositoryForTests();
    const own = await catalog.create({ tenantId: a.id, name: "Remoção inicial", requiresDestination: false, status: "active" });
    const foreign = await catalog.create({ tenantId: b.id, name: "Nome privado B", requiresDestination: false, status: "active" });
    const t0 = new Date(Date.now() - 3_600_000);
    const profileId = randomUUID();
    const repository = impound.getMemoryImpoundRepositoryForTests();
    const opened = await repository.openFromRemovalAtomic({ tenantId: a.id, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined });
    await repository.applyTransition({ tenantId: a.id, processId: opened.id, expectedFrom: "IN_REMOVAL", to: "RECEPTION", setEnteredAt: true, setFrozenAt: false, event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: t0, actorId: undefined } });
    charges.setProfileForTests(a.id, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
    charges.setTimezoneForTests(a.id, opened.id, "UTC");
    const item = (serviceCatalogId: string, unitAmount: string) => charges.createChargeWithItem({ tenantId: a.id, processId: opened.id, kind: "ADDITIONAL", serviceCatalogId, billingMode: "UNIT", informedQuantity: "1.00", franchise: null, itemCap: null, unitAmount, currency: "BRL", occurredAt: t0 });
    await item(own.id, "40.00");
    await item(foreign.id, "59.99");
    await item(randomUUID(), "0.01");
    await charges.createManualCharge({ tenantId: a.id, processId: opened.id, kind: "ADDITIONAL", description: "Linha antiga sem item", quantity: "1.00", unitAmount: "0.10", totalAmount: "0.10", currency: "BRL", occurredAt: t0 } as never);
    const headers = { "x-tenant-id": a.id, "x-user-id": randomUUID(), "x-role": "tenant_admin", "x-permissions": "charging:read,screen:impound_charges" };
    const read = async () => {
      const list = await fetch(`${base}/api/v1/impound-processes/${opened.id}/charges`, { headers });
      const statement = await fetch(`${base}/api/v1/impound-processes/${opened.id}/charges/statement`, { headers });
      return { list: { status: list.status, body: await list.json() as RouteBody }, statement: { status: statement.status, body: await statement.json() as RouteBody } };
    };
    const first = await read();
    assert.equal(first.list.status, 200, JSON.stringify(first.list.body));
    assert.equal(first.statement.status, 200, JSON.stringify(first.statement.body));
    const names = (lines: readonly RouteLine[]) => lines.map((line) => [line.totalAmount, line.serviceCatalogName]);
    const expected = [["40.00", "Remoção inicial"], ["59.99", null], ["0.01", null], ["0.10", null]];
    assert.deepEqual(names(first.list.body.items ?? []), expected);
    assert.deepEqual(names(first.statement.body.lines ?? []), expected);
    assert.equal(JSON.stringify(first).includes("Nome privado B"), false, "nome do catálogo de B nunca aparece para A");
    assert.equal(first.statement.body.total, "100.10");
    assert.equal(first.statement.body.balance, "100.10", "saldo do servidor, não falsificado");
    await catalog.update({ tenantId: a.id, serviceId: own.id, name: "Remoção atualizada" });
    const second = await read();
    assert.equal(second.list.body.items?.[0]?.serviceCatalogName, "Remoção atualizada");
    assert.equal(second.statement.body.lines?.[0]?.serviceCatalogName, "Remoção atualizada");
    const ledger = (body: RouteBody) => (body.items ?? body.lines ?? []).map(({ description, totalAmount, quantity, unitAmount }) => ({ description, totalAmount, quantity, unitAmount }));
    assert.deepEqual(ledger(second.list.body), ledger(first.list.body), "descrição e valores históricos iguais depois de renomear");
    assert.deepEqual(ledger(second.statement.body), ledger(first.statement.body));
    assert.equal(second.statement.body.total, first.statement.body.total);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    reset();
  }
});

type RouteLine = { serviceCatalogName: string | null; description?: string | null; totalAmount: string; quantity: string; unitAmount: string };
type RouteBody = { items?: RouteLine[]; lines?: RouteLine[]; total?: string; balance?: string };
