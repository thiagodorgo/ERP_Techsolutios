import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { InMemoryFuelLogRepository } from "../src/modules/fuel-logs/fuel-log.repository.js";
import { FuelLogService, type FuelLogUnitOfWork } from "../src/modules/fuel-logs/fuel-log.service.js";
import type { FinancialUowContext } from "../src/modules/financial-uow/financial-uow.js";

const tenantId = randomUUID(), userId = randomUUID(), yardA = randomUUID(), yardB = randomUUID();
const actor = { tenantId, userId, roles: [], permissions: [] };

async function fixture() {
  const repo = new InMemoryFuelLogRepository();
  const log = await repo.create({ tenantId, vehicleId: randomUUID(), fueledAt: new Date("2026-07-01T12:00:00Z"), fuelType: "gasolina", liters: 10, totalValue: 100, odometer: 1000, stationType: "external", paymentMode: "on_account", paymentDueDate: "2026-07-01" });
  const title = { id: randomUUID(), yardId: yardB, competencia: "2026-07", amount: 100, paidAmount: 0, abatementAmount: 0, issueDate: log.fueledAt, dueDate: new Date("2026-07-01T03:00:00Z"), partyType: "other", partyName: "Posto não informado", status: "open" };
  const events: string[] = [];
  let insideUnit = false;
  const scope = { organizationWide: false, yardIds: new Set([yardA]), branchIds: new Set<string>(), teamIds: new Set<string>(), authorityIds: new Set<string>() };
  const finance = {
    lockActorYardScope: async () => { events.push(insideUnit ? "scope-in-unit" : "scope-outside-unit"); events.push("scope"); return scope; },
    assertPeriodOpenShared: async () => { events.push("period"); },
    titles: {
      findActiveBySource: async () => title,
      findByIdForUpdate: async () => title,
      update: async (input: { amount: number }) => { title.amount = input.amount; return { outcome: "updated", title }; },
    },
    abatements: { findActiveByTitle: async () => undefined },
    cheques: { findPendingByTitle: async () => [] },
    titleChanges: { record: async () => {} },
  } as unknown as FinancialUowContext;
  const unit: FuelLogUnitOfWork = { run: async (_actor, work) => { events.push("unit-start"); insideUnit = true; try { return await work({ fuelLogs: repo, finance, postExit: async () => {}, reverseExit: async () => {}, hasReversedExit: async () => false }); } finally { insideUnit = false; } } };
  return { repo, log, title, scope, events, service: new FuelLogService(repo, { unit }) };
}

test("pátio A não pode alterar conta do pátio B; nada é gravado", async () => {
  const { repo, log, title, service } = await fixture();
  await assert.rejects(() => service.update(actor, log.id, { total_value: 200 }), (error: any) => error.statusCode === 404 && error.reason === "title_not_found");
  assert.deepEqual(await repo.findById(tenantId, log.id), log);
  assert.equal(title.amount, 100);
});

// A reprodução deve rodar antes da alteração de produção.

test("conta do mesmo pátio pode ser alterada", async () => {
  const { service, log, title } = await fixture();
  title.yardId = yardA;
  await service.update(actor, log.id, { total_value: 200 });
  assert.equal(title.amount, 200);
});

test("alcance da organização pode alterar conta de outro pátio", async () => {
  const { service, log, title, scope } = await fixture();
  scope.organizationWide = true;
  await service.update(actor, log.id, { total_value: 200 });
  assert.equal(title.amount, 200);
});

test("editar observação não altera a conta fora do alcance", async () => {
  const { service, log, title } = await fixture();
  await service.update(actor, log.id, { notes: "observação" });
  assert.equal(title.amount, 100);
});// Pendentes: mutações, banco, roteamento, TypeScript e commit.

test("alcance é travado antes do período na unidade financeira", async () => {
  const { service, log, title, events } = await fixture();
  title.yardId = yardA;
  await service.update(actor, log.id, { total_value: 200 });
  assert.equal(events.filter((event) => event === "unit-start").length, 1);
  assert.equal(events[1], "scope-in-unit");
  assert.ok(events.indexOf("period") > events.indexOf("scope"));
});// Prova o alcance na transação: a leitura de escopo deve ocorrer antes das travas financeiras.

test("conta trocada por outro pátio na trava é recusada sem gravação", async () => {
  const { repo, log, title, service } = await fixture();
  title.yardId = yardA;
  const originalUpdate = repo.update.bind(repo);
  const originalLock = repo.findByIdForUpdate.bind(repo);
  repo.update = async (input) => {
    title.yardId = yardB;
    return originalUpdate(input);
  };
  repo.findByIdForUpdate = async (tenant, id) => {
    title.yardId = yardB;
    return originalLock(tenant, id);
  };
  await assert.rejects(() => service.update(actor, log.id, { total_value: 200 }), (error: any) => error.statusCode === 404 && error.reason === "title_not_found");
  assert.deepEqual(await repo.findById(tenantId, log.id), log);
  assert.equal(title.amount, 100);
});
