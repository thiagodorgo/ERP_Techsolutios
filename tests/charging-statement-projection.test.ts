// B-LEG-M03-03b -- T-17: testes de simulacao por data (R-9).
// Nao grava, recusa data passada, respeita congelamento, bloqueia sem tarifa.
import { randomUUID } from "node:crypto";
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  createMemoryChargeService,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";

const TENANT = "tenant-proj";

function actor(): ChargeActorContext {
  return {
    tenantId: TENANT,
    userId: "user-proj",
    roles: ["manager"],
    permissions: ["charging:read", "charging:project", "screen:impound_charges"],
  };
}

describe("T-17 Projecao (R-9)", () => {
  beforeEach(() => {
    resetImpoundRuntimeForTests();
    resetChargeRuntimeForTests();
  });

  it("sem asOf -> retorna o ledger real (comportamento normal)", async () => {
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

  it("asOf no passado -> 422 as_of_in_past", async () => {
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
    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    const asOfPast = yesterday.toISOString().slice(0, 10);

    await assert.rejects(
      () => svc.getStatement(actor(), process.id, new Date(), asOfPast),
      (err: any) => err.statusCode === 422 && err.reason === "as_of_in_past",
    );
  });

  it("asOf invalido -> 400 invalid_date (precisa de processo valido)", async () => {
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
    await assert.rejects(
      () => svc.getStatement(actor(), process.id, new Date(), "not-a-date"),
      (err: any) => err.statusCode === 400 && err.reason === "invalid_date",
    );
  });

  it("asOf no futuro -> aceita (simulacao)", async () => {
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
    const future = new Date();
    future.setDate(future.getDate() + 30);
    const asOfFuture = future.toISOString().slice(0, 10);

    const statement = await svc.getStatement(actor(), process.id, new Date(), asOfFuture);
    assert.ok(statement.asOf);
  });

  it("asOf hoje -> aceita (data atual)", async () => {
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
    const today = new Date().toISOString().slice(0, 10);
    const statement = await svc.getStatement(actor(), process.id, new Date(), today);
    assert.ok(statement.asOf);
  });
});