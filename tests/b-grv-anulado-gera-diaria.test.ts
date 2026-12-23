import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

const { createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } = await import("../src/modules/charging/charge.service.js");
const { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } = await import("../src/modules/impound/impound.service.js");
type ImpoundProcess = import("../src/modules/impound/impound.types.js").ImpoundProcess;

// B-GRV-ANULADO-GERA-DIARIA em memória: a mesma regra da suíte -db. A memória não tem varredura (listAccrualCandidates
// devolve []), então o T-01 chama accrueProcess, que é o que a varredura faz com cada processo.

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const BASE = new Date("2026-12-10T15:00:00.000Z");

function setup() {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const yardId = randomUUID();
  const impound = getMemoryImpoundRepositoryForTests();
  const repository = getMemoryChargeRepositoryForTests();
  repository.setProfileForTests(tenantId, profileId, { scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: "SIX_MONTHS", dailyServiceCatalogId: randomUUID() });
  const charges = createChargeServiceWithResolver(async () => ({
    id: randomUUID(), tenantId, priceTableId: randomUUID(), name: "Diária", unitPrice: 50, currency: "BRL",
    origin: "test", status: "active", isActive: true, createdAt: BASE, updatedAt: BASE,
  }));
  const seed = (enteredAt: Date, over: Partial<ImpoundProcess> = {}): string => {
    const id = randomUUID();
    impound.seedProcessForTests({
      id, tenantId, yardId, profileId, vehicleUnidentified: false, originAuthority: "Autoridade de teste", status: "RECEPTION",
      enteredAt, custodySeqHead: 0, createdAt: enteredAt, updatedAt: enteredAt, ...over,
    });
    return id;
  };
  const voidAt = (processId: string, occurredAt: Date) =>
    impound.voidProcessAtomic({ tenantId, processId, yardId, actorId: randomUUID(), clientActionId: randomUUID(), requestHash: randomUUID(), reason: "Lançamento repetido", occurredAt });
  const money = async (processId: string) => ({
    lines: (await repository.listCharges({ tenantId, processId })).map((line) => line.totalAmount),
    events: (await impound.listEvents(tenantId, processId)).filter((event) => event.type === "CHARGE_ACCRUAL").length,
  });
  return { tenantId, repository, impound, charges, seed, voidAt, money };
}

test("T-01 anulado em recepção não recebe diária na varredura do dia seguinte (memória)", async () => {
  const { tenantId, impound, charges, seed, voidAt, money } = setup();
  const voided = seed(new Date(BASE.getTime() - HOUR));
  const neighbor = seed(new Date(BASE.getTime() - HOUR));
  await voidAt(voided, BASE);
  for (const day of [1, 2]) {
    for (const id of [voided, neighbor]) await charges.accrueProcess(tenantId, id, new Date(BASE.getTime() + day * DAY));
  }
  assert.deepEqual(await money(voided), { lines: [], events: 0 });
  assert.deepEqual(await money(neighbor), { lines: ["50.00", "50.00"], events: 2 });
  const process = await impound.findProcessById(tenantId, voided);
  assert.equal(process?.frozenAt?.toISOString(), BASE.toISOString(), "anular congela no instante da anulação");
});

test("T-02 anulado antigo sem congelamento para na data da anulação (memória)", async () => {
  const { tenantId, repository, charges, seed, money } = setup();
  const voidedAt = new Date(BASE.getTime() - 2 * DAY);
  const legacy = seed(new Date(BASE.getTime() - 5 * DAY), { status: "CANCELLED", voidedAt });
  assert.equal((await repository.loadAccrualContext(tenantId, legacy))?.frozenAt?.toISOString(), voidedAt.toISOString());
  await charges.accrueProcess(tenantId, legacy, BASE);
  assert.deepEqual(await money(legacy), { lines: [], events: 0 });
});

test("T-03 lançamento direto em anulado não grava (memória)", async () => {
  const { tenantId, repository, seed, money } = setup();
  const legacy = seed(new Date(BASE.getTime() - 2 * DAY - HOUR), { status: "CANCELLED", voidedAt: BASE });
  const common = { tenantId, processId: legacy, unitAmount: "50.00", currency: "BRL", occurredAt: BASE };
  assert.deepEqual(await repository.accrueDailyCharge({ ...common, periodSeq: 1, refDate: "2026-12-09" }), { created: false });
  assert.deepEqual(await money(legacy), { lines: [], events: 0 });
});

test("T-04 arrematado, ativo e já congelado seguem como hoje (memória)", async () => {
  const { tenantId, impound, charges, seed, voidAt, money } = setup();
  const enteredAt = new Date(BASE.getTime() - 4 * DAY - HOUR);
  const frozenAt = new Date(BASE.getTime() - 2 * DAY);
  const auctioned = seed(enteredAt, { status: "AUCTIONED", frozenAt });
  const active = seed(enteredAt, { status: "ACTIVE_CUSTODY" });
  const frozen = seed(enteredAt, { frozenAt });
  for (const id of [auctioned, active]) await charges.accrueProcess(tenantId, id, BASE);
  assert.equal((await money(auctioned)).lines.length, 2);
  assert.equal((await money(active)).lines.length, 4);
  await voidAt(frozen, BASE);
  const process = await impound.findProcessById(tenantId, frozen);
  assert.equal(process?.frozenAt?.toISOString(), frozenAt.toISOString(), "o congelamento anterior é preservado");
});
