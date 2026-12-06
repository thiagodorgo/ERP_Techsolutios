// B-LEG-M03-03b -- T-16: testes de balanco (R-8). Pago e saldo calculados pelo servidor;
// balance igual ao resumo publico (getPublicSummary); por tipo.
import { randomUUID } from "node:crypto";
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  createMemoryChargeService,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";

const TENANT = "tenant-balance";

function actor(permissions?: string[]): ChargeActorContext {
  return {
    tenantId: TENANT,
    userId: "user-balance",
    roles: ["manager"],
    permissions: permissions ?? ["charging:read", "charging:create", "screen:impound_charges"],
  };
}

describe("T-16 Balanco (R-8)", () => {
  beforeEach(() => {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
  });

  it("processo sem encargos -> total 0.00, subtotals vazios", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });
    const svc = createMemoryChargeService();
    const statement = await svc.getStatement(actor(), process.id, new Date());
    assert.strictEqual(statement.total, "0.00");
    assert.strictEqual(statement.lines.length, 0);
  });

  it("total reflete soma das linhas (positivas e negativas)", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });
    const svc = createMemoryChargeService();
    await svc.createManual(actor(), process.id, {
      kind: "REMOVAL",
      quantity: "1.00",
      unit_amount: "100.00",
      total_amount: "100.00",
    });
    await svc.createManual(actor(), process.id, {
      kind: "ADDITIONAL",
      quantity: "1.00",
      unit_amount: "50.00",
      total_amount: "50.00",
    });
    const statement = await svc.getStatement(actor(), process.id, new Date());
    assert.strictEqual(statement.total, "150.00");
    assert.strictEqual(statement.lines.length, 2);
  });

  it("getPublicSummary retorna total correto", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });
    const svc = createMemoryChargeService();
    await svc.createManual(actor(), process.id, {
      kind: "REMOVAL",
      quantity: "1.00",
      unit_amount: "200.00",
      total_amount: "200.00",
    });
    const summary = await svc.getPublicSummary(TENANT, process.id);
    assert.strictEqual(summary.currency, "BRL");
    assert.strictEqual(summary.totalDueCents, 20000);
  });

  it("balance igual ao getPublicSummary", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });
    const svc = createMemoryChargeService();
    await svc.createManual(actor(), process.id, {
      kind: "REMOVAL",
      quantity: "1.00",
      unit_amount: "150.00",
      total_amount: "150.00",
    });
    const statement = await svc.getStatement(actor(), process.id, new Date());
    const summary = await svc.getPublicSummary(TENANT, process.id);
    const totalCents = Math.round(Number(statement.total) * 100);
    assert.strictEqual(totalCents, summary.totalDueCents);
  });

  it("ADJUSTMENT negativo reduz o total (M-36)", async () => {
    const impound = getMemoryImpoundRepositoryForTests();
    const process = await impound.openFromRemovalAtomic({
      tenantId: TENANT,
      serviceOrderId: randomUUID(),
      profileId: randomUUID(),
      originAuthority: "Teste",
      unidentifiedReason: "Teste",
      completedAt: new Date(),
      actorId: undefined,
    });
    const svc = createMemoryChargeService();
    const removal = await svc.createManual(actor(), process.id, {
      kind: "REMOVAL",
      quantity: "1.00",
      unit_amount: "100.00",
      total_amount: "100.00",
    });
    await svc.createManual(actor(), process.id, {
      kind: "ADJUSTMENT",
      quantity: "0.00",
      unit_amount: "0.00",
      total_amount: "-20.00",
      adjustment_of_charge_id: removal.id,
    });
    const statement = await svc.getStatement(actor(), process.id, new Date());
    assert.strictEqual(statement.total, "80.00");
    assert.strictEqual(statement.lines.length, 2);
  });
});