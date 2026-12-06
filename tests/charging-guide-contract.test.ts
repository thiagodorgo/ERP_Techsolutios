import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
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
