import assert from "node:assert/strict";
import { buildAccrualParams, summarizeAccrual } from "../../src/modules/charging/charge.accrual.js";
import { dailyNetCents, type ChargeRepository } from "../../src/modules/charging/charge.repository.js";
import type { ChargeService } from "../../src/modules/charging/charge.service.js";
import type { ProcessCharge } from "../../src/modules/charging/charge.types.js";

// Mesmo livro e mesmos valores esperados para os dois repositórios. A data final do legado é fixa.
// Valores contados à mão, com diária de 10,00; d1 é a entrada original e d0 a véspera dela. A diária se escolhe pelo DIA e
// o desconto segue o dia: o que sai do período leva o desconto junto (`leaves`).
//   180 e 181 com desconto: o antigo cobre d0 a d20; ERP d21 a d179 = 159 × 10; o d180, com o desconto, sai = 1590,00.
//   três dias antes: o antigo cobre 23; ERP d21 a d177 = 157 × 10 = 1570,00.
//   tarifa nova menor com desconto: d0 a 5,00 + d1 a d179 a 10,00 = 1795,00; o d180 sai.
//   tarifa menor sem desconto: o d180, cheio, cobre o d0 (b-grv-desconto-parcial, caso 8) = 180 × 10 = 1800,00.
//   dois descontos: sai o d180 (1,37) e fica o d179 (1,23) = 159 × 10 − 1,23 = 1588,77.
//   desconto no meio: sai o d180, cheio; fica o desconto = 159 × 10 − 1,37 = 1588,63.
export const entryCapCases = [
  { name: "180 com desconto", days: 180, shift: -1, legacy: 20, discount: true, leaves: true, covered: 21, active: 159, cents: 159000 },
  { name: "180 sem desconto", days: 180, shift: -1, legacy: 20, covered: 21, active: 159, cents: 159000 },
  { name: "179 com desconto", days: 179, shift: -1, legacy: 20, discount: true, covered: 21, active: 159, cents: 158863 },
  { name: "181 com desconto", days: 181, shift: -1, legacy: 20, discount: true, leaves: true, covered: 21, active: 159, cents: 159000 },
  { name: "100 com desconto", days: 100, shift: -1, legacy: 20, discount: true, covered: 21, active: 80, cents: 79863 },
  { name: "1 dia", days: 1, shift: -1, legacy: 0, covered: 0, active: 2, cents: 2000 },
  { name: "180 atraso", days: 180, shift: 1, legacy: 20, covered: 19, active: 160, cents: 160000 },
  { name: "181 atraso", days: 181, shift: 1, legacy: 20, covered: 19, active: 161, cents: 161000 },
  { name: "180 pago no legado", days: 180, shift: -1, legacy: 20, paid: true, covered: 20, active: 0, cents: 0 },
  { name: "180 três dias antes", days: 180, shift: -3, legacy: 20, discount: true, leaves: true, covered: 23, active: 157, cents: 157000 },
  { name: "180 tarifa nova menor", days: 180, shift: -1, legacy: 0, discount: true, leaves: true, cheaper: true, covered: 0, active: 180, cents: 179500 },
  { name: "179 tarifa nova menor", days: 179, shift: -1, legacy: 0, discount: true, cheaper: true, covered: 0, active: 180, cents: 179363 },
  { name: "180 tarifa menor sem desconto", days: 180, shift: -1, legacy: 0, cheaper: true, coveredByLast: true, covered: 0, active: 180, cents: 180000 },
  { name: "180 dois descontos", days: 180, shift: -1, legacy: 20, discount: true, second: true, leaves: true, covered: 21, active: 159, cents: 158877 },
  { name: "180 quitado no ERP", days: 180, shift: -1, legacy: 20, settled: true, covered: 20, active: 160, cents: 160000 },
  { name: "180 desconto no meio", days: 180, shift: -1, legacy: 20, discount: true, middle: true, covered: 21, active: 159, cents: 158863 },
];

export type EntryCapCase = typeof entryCapCases[number];

export function shiftDay(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 86400000);
}

export function entryCapDates(scenario: EntryCapCase) {
  const cutoff = new Date();
  cutoff.setUTCHours(3, 0, 0, 0);
  cutoff.setUTCDate(cutoff.getUTCDate() - 1);
  const entry = shiftDay(cutoff, -scenario.days);
  const through = new Date(shiftDay(entry, scenario.legacy - 1).toISOString().slice(0, 10));
  return { cutoff, entry, through };
}

type EntryCapFixture = {
  tenantId: string;
  processId: string;
  actorId: string;
  chargeRepo: ChargeRepository;
  chargeService: ChargeService;
  accrue: () => Promise<{ accrued: number; errors: number }>;
  lowerTariff: () => Promise<unknown>;
  correct: (date: Date) => Promise<Date | undefined>;
  verify: () => Promise<boolean>;
  total: () => Promise<string | undefined>;
};

export async function checkEntryCap(scenario: EntryCapCase, dates: ReturnType<typeof entryCapDates>, fixture: EntryCapFixture) {
  const { tenantId, processId, actorId, chargeRepo, chargeService, accrue, correct, verify, total } = fixture;
  const { cutoff, entry } = dates;
  const list = () => chargeRepo.listCharges({ tenantId, processId });
  const initial = scenario.paid ? 0 : Math.min(180, scenario.days) - scenario.legacy;
  const accrued = await accrue();
  assert.equal(accrued.errors, 0);
  assert.equal(accrued.accrued, initial);
  const selected = (await list()).find((line) => line.periodSeq === (scenario.middle ? 90 : initial));
  if (scenario.discount) {
    assert.ok(selected);
    await chargeRepo.createManualCharge({
      tenantId, processId, actorId, kind: "ADJUSTMENT", description: "Desconto autorizado",
      quantity: "1.00", unitAmount: "1.37", totalAmount: "-1.37", currency: "BRL",
      adjustmentOfChargeId: selected.id, occurredAt: cutoff,
    });
  }
  if (scenario.second) {
    const previous = (await list()).find((line) => line.periodSeq === initial - 1);
    assert.ok(previous);
    await chargeRepo.createManualCharge({
      tenantId, processId, actorId, kind: "ADJUSTMENT", description: "Desconto autorizado",
      quantity: "1.00", unitAmount: "1.23", totalAmount: "-1.23", currency: "BRL",
      adjustmentOfChargeId: previous.id, occurredAt: cutoff,
    });
  }
  if (scenario.settled) await chargeRepo.settleProcess({ tenantId, processId, actorId, estornos: [], occurredAt: cutoff });
  if (scenario.cheaper) await fixture.lowerTariff();
  const original = await list();
  const target = shiftDay(entry, scenario.shift);
  if (scenario.settled) {
    await assert.rejects(correct(target), { reason: "entry_correction_paid_daily_excess" });
    assert.deepEqual(await list(), original, "a recusa preserva o livro quitado");
  } else {
    assert.equal((await correct(target))?.toISOString(), target.toISOString());
    const corrected = await list();
    for (const row of original) assert.deepEqual(corrected.find((line) => line.id === row.id), row);
    assert.equal((await correct(target))?.toISOString(), target.toISOString());
    assert.deepEqual(await list(), corrected, "repetição sem escrita");
    assert.equal((await accrue()).errors, 0);
    assert.equal((await accrue()).accrued, 0);
  }
  assert.equal(await verify(), true);
  const book = await list();
  const active = book.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, book) > 0);
  const context = await chargeRepo.loadAccrualContext(tenantId, processId);
  assert.ok(context?.enteredAt);
  assert.equal(context.enteredAt.toISOString(), (scenario.settled ? entry : target).toISOString());
  const { legacyCoveredCount: covered } = summarizeAccrual(buildAccrualParams(context, cutoff));
  const state = await chargeService.getReleaseChargeState(tenantId, processId, cutoff);
  const cents = book.reduce((sum, line) => sum + Math.round(Number(line.totalAmount) * 100), 0);
  assert.deepEqual(
    { covered, active: active.length, sum: covered + active.length, cents, consistent: state?.reconciliationConsistent },
    { covered: scenario.covered, active: scenario.active, sum: scenario.covered + scenario.active, cents: scenario.cents, consistent: true },
  );
  assert.equal(await total(), (scenario.cents / 100).toFixed(2));
  if (!scenario.settled) assert.equal(state?.settledTotal, (scenario.cents / 100).toFixed(2), "o devido é o saldo do livro");
  if (scenario.discount) assert.equal(dailyNetCents(selected!.id, book), scenario.leaves ? 0 : 863);
  if (scenario.cheaper) {
    assert.equal(active.find((line) => line.refDate === target.toISOString().slice(0, 10))?.totalAmount, scenario.coveredByLast ? undefined : "5.00");
  }
  if (scenario.settled) assert.ok(active.every((line) => line.settledAt));
  if (scenario.paid) assert.ok(context.legacyPaidStopAt);
  return normalize(book);
}

function normalize(book: readonly ProcessCharge[]) {
  const seq = new Map(book.map((row) => [row.id, row.periodSeq]));
  return book.map((row) => [
    row.kind, row.periodSeq ?? 0, row.refDate ?? "", row.totalAmount,
    seq.get(row.adjustmentOfChargeId ?? "") ?? 0, !!row.settledAt,
  ])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}
