// CA-TP-17: chamada HTTP de início, inclusive a recusa por valor confirmado desatualizado.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { createDefaultChargeService, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";
import { getMemoryYardRepositoryForTests, resetYardRuntimeForTests } from "../src/modules/yard/yard.service.js";
import { authorizedExit } from "./helpers/exit-authorization.js";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

test("T-TP-17 M: troca e recusa por valor confirmado não lançam guincho", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  const [{ createApp }, { CoreSaasRegistry }, { MemoryCoreSaasAdapter }, { InMemoryCoreSaasStore }] = await Promise.all([
    import("../src/app.js"), import("../src/modules/core-saas/services/core-saas.service.js"),
    import("../src/modules/core-saas/services/memory-core-saas.adapter.js"), import("../src/modules/core-saas/store/core-saas.store.js"),
  ]);
  const core = new CoreSaasRegistry(new InMemoryCoreSaasStore());
  const tenant = core.createTenant({ name: "Organização" });
  const user = core.createUser({ tenantId: tenant.id, name: "Gestão", email: "gestao@example.test", roles: ["tenant_admin"] });
  const server = createApp(new MemoryCoreSaasAdapter(core)).listen(0);
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const yards = getMemoryYardRepositoryForTests();
    const place = async (name: string) => {
      const yard = await yards.createYard({ tenantId: tenant.id, name, address: "Rua", timezone: "America/Sao_Paulo" });
      const area = await yards.createArea({ tenantId: tenant.id, yardId: yard.id, kind: "BLOCK", name: "Q" });
      const spot = await yards.createSpot({ tenantId: tenant.id, areaId: area.id, code: "1" });
      return { yard, spot };
    };
    const from = await place("Origem");
    const to = await place("Destino");
    const secondTo = await place("Destino 2");
    const ledger = getMemoryChargeRepositoryForTests();
    const measured: Array<{ status: number; reason: string | undefined; adjustments: number; due: number }> = [];
    for (const confirmed of [undefined, "1.00"]) {
      const target = confirmed === undefined ? to : secondTo;
      const now = new Date();
      const processId = randomUUID();
      getMemoryImpoundRepositoryForTests().seedProcessForTests({
        id: processId, tenantId: tenant.id, yardId: from.yard.id, vehicleUnidentified: false, profileId: randomUUID(),
        status: "ACTIVE_CUSTODY", originAuthority: "Órgão", enteredAt: new Date(now.getTime() - 60_000),
        custodySeqHead: 0, createdAt: now, updatedAt: now,
      });
      const serviceCatalogId = randomUUID();
      const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId: tenant.id, name: `Tabela ${processId}`, currency: "BRL", version: 1, status: "published" });
      await getMemoryTariffRepositoryForTests().create({ tenantId: tenant.id, priceTableId: table.id, serviceCatalogId, name: "Guincho", unitPrice: 260, currency: "BRL", origin: "test", status: "active" });
      await ledger.createRemovalCharge({ tenantId: tenant.id, processId, clientActionId: randomUUID(), serviceCatalogId,
        description: "Guincho", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: now } as never);
      await ledger.settleProcess({ tenantId: tenant.id, processId, estornos: [], occurredAt: now });
      const response = await fetch(`${base}/api/v1/impound-processes/${processId}/exits`, {
        method: "POST", headers: { "content-type": "application/json", "x-tenant-id": tenant.id, "x-user-id": user.id,
          "x-role": "tenant_admin", "x-permissions": "impound:read,impound:transition,release:approve" },
        body: JSON.stringify({ ...(await authorizedExit({ tenantId: tenant.id }, processId)), destination_type: "SAME_TENANT_YARD",
          destination_yard_id: target.yard.id, destination_spot_id: target.spot.id, exit_at: new Date().toISOString(), reason: "Mudança de pátio",
          ...(confirmed === undefined ? {} : { confirmed_debt_amount: confirmed }) }),
      });
      const body = await response.json() as { error?: { reason?: string } };
      const lines = await ledger.listCharges({ tenantId: tenant.id, processId });
      measured.push({ status: response.status, reason: body.error?.reason,
        adjustments: lines.filter((line) => line.kind === "ADJUSTMENT").length,
        due: (await (await createDefaultChargeService()).getPublicSummary(tenant.id, processId)).totalDueCents });
    }
    assert.deepEqual(measured, [
      { status: 201, reason: undefined, adjustments: 0, due: 0 },
      { status: 409, reason: "exit_debt_changed", adjustments: 0, due: 0 },
    ]);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetYardRuntimeForTests();
  }
});

// Preparação da recusa: a troca não inclui guincho, mas as outras saídas continuam incluindo.
// Controle unitário complementar; não substitui o T-TP-17 pela rota.
test("recusa em memória: guincho somente quando explicitamente solicitado", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetPriceTableRuntimeForTests();
  resetTariffRuntimeForTests();
  resetYardRuntimeForTests();
  try {
    const tenantId = randomUUID();
    const actorId = randomUUID();
    const yard = await getMemoryYardRepositoryForTests().createYard({
      tenantId, name: "Origem", address: "Rua", timezone: "America/Sao_Paulo",
    });
    const ledger = getMemoryChargeRepositoryForTests();
    const repo = getMemoryImpoundRepositoryForTests();
    const serviceCatalogId = randomUUID();
    const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
    await getMemoryTariffRepositoryForTests().create({ tenantId, priceTableId: table.id, serviceCatalogId, name: "Guincho", unitPrice: 260, currency: "BRL", origin: "test", status: "active" });
    const outcomes = [];
    for (const includeRemoval of [false, true]) {
      const now = new Date();
      const processId = randomUUID();
      repo.seedProcessForTests({
        id: processId, tenantId, yardId: yard.id, vehicleUnidentified: false, profileId: randomUUID(),
        status: "ACTIVE_CUSTODY", originAuthority: "Órgão", enteredAt: new Date(now.getTime() - 60_000),
        custodySeqHead: 0, createdAt: now, updatedAt: now,
      });
      await ledger.createRemovalCharge({ tenantId, processId, clientActionId: randomUUID(), serviceCatalogId,
        description: "Guincho", quantity: "1.00", unitAmount: "200.00", totalAmount: "200.00", currency: "BRL", occurredAt: now } as never);
      await ledger.settleProcess({ tenantId, processId, estornos: [], occurredAt: now });
      await repo.postRefusedExitDebt({ tenantId, processId, actorId, occurredAt: now, includeRemoval });
      const lines = await ledger.listCharges({ tenantId, processId });
      outcomes.push({ adjustments: lines.filter((line) => line.kind === "ADJUSTMENT").length,
        due: (await (await createDefaultChargeService()).getPublicSummary(tenantId, processId)).totalDueCents });
    }
    assert.deepEqual(outcomes, [{ adjustments: 0, due: 0 }, { adjustments: 1, due: 6000 }]);
  } finally {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
    resetPriceTableRuntimeForTests();
    resetTariffRuntimeForTests();
    resetYardRuntimeForTests();
  }
});
