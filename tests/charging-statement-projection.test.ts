// B-LEG-M03-03b — T-17 do plano v3 (§9) e A-17: a simulação da retirada por data (R-9) no serviço, em memória.
//   - as diárias ainda NÃO lançadas até o instante simulado viram `projection.lines` (sem id, `projected: true`,
//     unitário = tarifa vigente na ENTRADA), com total e saldo projetados;
//   - nada é gravado: o ledger e a cadeia de custódia têm a MESMA contagem antes e depois;
//   - data anterior a hoje NA DATA LOCAL DO PÁTIO → 422 `as_of_in_past`; formato inválido → 400 `invalid_date`;
//   - processo congelado usa min(pedido, frozen_at) e responde `asOfSource: "frozen"`;
//   - sem serviço de diária ou sem tarifa: `blocked: "no_current_tariff"` e nenhuma linha simulada.
// O instante "agora" é FIXO (o serviço recebe `now`): 2026-12-06T01:30Z = 05/12 22:30 em São Paulo.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  createMemoryChargeService,
  getMemoryChargeRepositoryForTests,
  resetChargeRuntimeForTests,
} from "../src/modules/charging/charge.service.js";
import { ChargeError, type ChargeActorContext } from "../src/modules/charging/charge.types.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { getMemoryPriceTableRepositoryForTests, resetPriceTableRuntimeForTests } from "../src/modules/price-tables/price-table.service.js";
import { getMemoryTariffRepositoryForTests, resetTariffRuntimeForTests } from "../src/modules/tariffs/tariff.service.js";

const NOW = new Date("2026-12-06T01:30:00.000Z"); // 05/12 22:30 em São Paulo
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function actor(tenantId: string): ChargeActorContext {
  return { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:project"] };
}

type Opened = { tenantId: string; processId: string };

async function open(options: { t0: Date; tariff?: number | null; frozenAt?: Date; enter?: boolean }): Promise<Opened> {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetTariffRuntimeForTests();
  resetPriceTableRuntimeForTests();
  const tenantId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const profileId = randomUUID();
  const dailyServiceCatalogId = randomUUID();
  const process = await impound.openFromRemovalAtomic({
    tenantId,
    serviceOrderId: randomUUID(),
    profileId,
    originAuthority: "Autoridade solicitante",
    unidentifiedReason: "Aguardando vistoria de recepção",
    completedAt: options.t0,
    actorId: undefined,
  });
  if (options.enter !== false) {
    await impound.applyTransition({
      tenantId,
      processId: process.id,
      expectedFrom: "IN_REMOVAL",
      to: "RECEPTION",
      setEnteredAt: true,
      setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from: "IN_REMOVAL", to: "RECEPTION", reason: null }, occurredAt: options.t0, actorId: undefined },
    });
  }
  if (options.frozenAt) {
    await impound.applyTransition({
      tenantId,
      processId: process.id,
      expectedFrom: "RECEPTION",
      to: "RELEASED",
      setEnteredAt: false,
      setFrozenAt: true,
      event: { type: "STATUS_CHANGE", payload: { from: "RECEPTION", to: "RELEASED", reason: null }, occurredAt: options.frozenAt, actorId: undefined },
    });
  }
  const charges = getMemoryChargeRepositoryForTests();
  charges.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT",
    model: "ROLLING_24H",
    cap: "SIX_MONTHS",
    ...(options.tariff === null ? {} : { dailyServiceCatalogId }),
  });
  charges.setTimezoneForTests(tenantId, process.id, "America/Sao_Paulo");
  if (options.tariff !== undefined && options.tariff !== null) {
    const table = await getMemoryPriceTableRepositoryForTests().create({ tenantId, name: "Tabela", currency: "BRL", version: 1, status: "published" });
    await getMemoryTariffRepositoryForTests().create({
      tenantId,
      priceTableId: table.id,
      serviceCatalogId: dailyServiceCatalogId,
      name: "Diária",
      unitPrice: options.tariff,
      currency: "BRL",
      origin: "test",
      billingMode: "DAILY",
      status: "active",
    });
  }
  return { tenantId, processId: process.id };
}

async function counts(opened: Opened): Promise<[number, number]> {
  const lines = await getMemoryChargeRepositoryForTests().listCharges({ tenantId: opened.tenantId, processId: opened.processId });
  const events = await getMemoryImpoundRepositoryForTests().listEvents(opened.tenantId, opened.processId);
  return [lines.length, events.length];
}

async function rejects(promise: Promise<unknown>, status: number, reason: string): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof ChargeError, String(error));
    assert.equal(error.statusCode, status);
    assert.equal(error.reason, reason);
    return true;
  });
}

test("T-17/A-17 (R-9): diárias lançadas ficam no ledger; as ainda não lançadas até a data viram linhas simuladas", async () => {
  // Entrada há 2 dias e 1 hora: 2 diárias devidas e lançadas agora. Em 08/12 (mesma hora local) serão 5.
  const opened = await open({ t0: new Date(NOW.getTime() - 2 * DAY - HOUR), tariff: 30 });
  const service = createMemoryChargeService();
  const accrued = await service.accrueProcess(opened.tenantId, opened.processId, NOW);
  assert.equal(accrued.accrued, 2);
  const statement = await service.getStatement(actor(opened.tenantId), opened.processId, NOW, "2026-12-08");
  assert.equal(statement.asOfSource, "requested");
  assert.equal(statement.asOf, "2026-12-09T01:30:00.000Z", "a data pedida na hora local atual (22:30 em São Paulo)");
  assert.equal(statement.lines.length, 2, "lines é só o ledger");
  const projection = statement.projection!;
  assert.deepEqual(
    projection.lines.map((line) => [line.periodSeq, line.quantity, line.unitAmount, line.totalAmount, line.projected]),
    [
      [3, "1.00", "30.00", "30.00", true],
      [4, "1.00", "30.00", "30.00", true],
      [5, "1.00", "30.00", "30.00", true],
    ],
  );
  assert.equal(projection.total, "90.00");
  assert.equal(statement.balance, "60.00");
  assert.equal(projection.balance, "150.00", "saldo de hoje + o simulado");
  assert.equal(projection.blocked, undefined);
});

test("T-17/A-17 (R-9): a simulação não grava — ledger e cadeia de custódia com a mesma contagem antes e depois", async () => {
  const opened = await open({ t0: new Date(NOW.getTime() - 2 * DAY - HOUR), tariff: 30 });
  const service = createMemoryChargeService();
  await service.accrueProcess(opened.tenantId, opened.processId, NOW);
  const before = await counts(opened);
  for (const date of ["2026-12-05", "2026-12-08", "2027-03-01"]) {
    await service.getStatement(actor(opened.tenantId), opened.processId, NOW, date);
  }
  assert.deepEqual(await counts(opened), before);
});

test("T-17 (R-9): data anterior a hoje NA DATA LOCAL → 422 as_of_in_past; hoje local (05/12, já 06/12 em UTC) passa", async () => {
  const opened = await open({ t0: new Date(NOW.getTime() - HOUR), tariff: 30 });
  const service = createMemoryChargeService();
  await rejects(service.getStatement(actor(opened.tenantId), opened.processId, NOW, "2026-12-04"), 422, "as_of_in_past");
  const today = await service.getStatement(actor(opened.tenantId), opened.processId, NOW, "2026-12-05");
  assert.equal(today.asOf, NOW.toISOString(), "hoje = o instante atual");
  assert.equal(today.asOfSource, "requested");
  for (const bad of ["2026-02-30", "05/12/2026", "", "2026-12-5"]) {
    await rejects(service.getStatement(actor(opened.tenantId), opened.processId, NOW, bad), 400, "invalid_date");
  }
});

test("T-17/A-17 (R-9): processo congelado usa min(pedido, frozen_at) — asOfSource frozen e só as diárias até o congelamento", async () => {
  // Entrada há 6 dias, congelado em t0 + 3d10h: 3 diárias até o congelamento, nenhuma lançada.
  const t0 = new Date(NOW.getTime() - 6 * DAY);
  const frozenAt = new Date(t0.getTime() + 3 * DAY + 10 * HOUR);
  const opened = await open({ t0, tariff: 30, frozenAt });
  const service = createMemoryChargeService();
  const statement = await service.getStatement(actor(opened.tenantId), opened.processId, NOW, "2026-12-20");
  assert.equal(statement.asOfSource, "frozen");
  assert.equal(statement.asOf, frozenAt.toISOString());
  assert.equal(statement.projection!.lines.length, 3, "não passa do congelamento, por mais longe que seja a data");
  assert.equal(statement.projection!.total, "90.00");
  const plain = await service.getStatement(actor(opened.tenantId), opened.processId, NOW);
  assert.equal(plain.asOfSource, "frozen", "sem asOf também reporta o congelamento");
  assert.equal(plain.projection, undefined);
});

test("T-17/A-17 (R-9): sem tarifa vigente ou sem serviço de diária → projeção bloqueada, nenhuma linha simulada", async () => {
  for (const tariff of [undefined, null]) {
    const opened = await open({ t0: new Date(NOW.getTime() - 2 * DAY - HOUR), tariff });
    const statement = await createMemoryChargeService().getStatement(actor(opened.tenantId), opened.processId, NOW, "2026-12-08");
    assert.equal(statement.projection!.blocked, "no_current_tariff", String(tariff));
    assert.equal(statement.projection!.blockedBy, tariff === null ? "no_daily_service" : undefined, String(tariff));
    assert.deepEqual(statement.projection!.lines, [], String(tariff));
    assert.equal(statement.projection!.total, "0.00");
  }
});

test("T-17 (R-9): processo que ainda não entrou no pátio → simulação vazia; sem asOf não há projeção", async () => {
  const opened = await open({ t0: new Date(NOW.getTime() - HOUR), tariff: 30, enter: false });
  const service = createMemoryChargeService();
  const simulated = await service.getStatement(actor(opened.tenantId), opened.processId, NOW, "2026-12-10");
  assert.deepEqual(simulated.projection, { lines: [], total: "0.00", balance: "0.00" });
  const plain = await service.getStatement(actor(opened.tenantId), opened.processId, NOW);
  assert.equal(plain.projection, undefined);
  assert.equal(plain.asOfSource, "now");
});
