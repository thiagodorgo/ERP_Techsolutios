import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { createMemoryImpoundService, getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import type { ImpoundActorContext } from "../src/modules/impound/impound.types.js";
import type { TariffResolver } from "../src/modules/tariffs/tariff-resolution.js";
import type { Tariff } from "../src/modules/tariffs/tariff.types.js";

const SP = "America/Sao_Paulo";

function makeTariff(unitPrice: number): Tariff {
  const now = new Date();
  return { id: randomUUID(), tenantId: "tenant", priceTableId: randomUUID(), name: "Diária", unitPrice, currency: "BRL", origin: "test", status: "active", isActive: true, createdAt: now, updatedAt: now };
}

const fixedResolver = (unitPrice: number): TariffResolver => async () => makeTariff(unitPrice);

function chargeActor(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read"] };
}

// SEG-7-12-01 (VOLTA · dinheiro): a correção da data de entrada DEVE reconciliar as diárias já persistidas.
// Entrada em 01/01 (SP), 5 diárias de R$ 10,00 acumuladas até 06/01; correção da entrada para 04/01 (com
// concessão por aprovador distinto) → o extrato passa a dever 2 diárias (R$ 20,00), não 5 (R$ 50,00).
test("B-LEG-M01-03 (SEG-7-12-01): corrigir a entrada para uma data posterior estorna as diárias sobre-acumuladas", async () => {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const impoundRepo = getMemoryImpoundRepositoryForTests();
  const chargeRepo = getMemoryChargeRepositoryForTests();
  chargeRepo.setProfileForTests(tenantId, profileId, { scope: "YARD", model: "ROLLING_24H", cap: "UNLIMITED", dailyServiceCatalogId: "svc-daily" });

  const t0 = new Date("2026-01-01T03:00:00.000Z"); // 01/01 00:00 em SP
  const process = await impoundRepo.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade de teste", unidentifiedReason: "Aguardando vistoria", completedAt: t0, actorId: undefined,
  });
  chargeRepo.setTimezoneForTests(tenantId, process.id, SP);

  const chargeService = createChargeServiceWithResolver(fixedResolver(10));
  const asOf = new Date("2026-01-06T03:00:00.000Z"); // 06/01 00:00 em SP
  await chargeService.accrueProcess(tenantId, process.id, asOf, undefined);

  let statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.lines.filter((line) => line.kind === "DAILY").length, 5, "cinco diárias antes da correção");
  assert.equal(statement.total, "50.00");

  const impoundService = createMemoryImpoundService();
  const requesterId = randomUUID();
  const approverId = randomUUID();
  const requester: ImpoundActorContext = { tenantId, userId: requesterId, roles: ["manager"], permissions: ["impound:read", "impound:update", "impound:correct_entry_date"] };
  const approver: ImpoundActorContext = { tenantId, userId: approverId, roles: ["manager"], permissions: ["late_entry:grant"] };
  await impoundService.grantLateEntry(approver, { requester_user_id: requesterId, reason: "Documento recebido após conferência" });
  await impoundService.update(requester, process.id, { entered_at: "2026-01-04", entry_date_reason: "Correção documental" });

  statement = await chargeService.getStatement(chargeActor(tenantId), process.id, asOf);
  assert.equal(statement.total, "20.00", "o total persistido deve acompanhar a entrada corrigida");
});