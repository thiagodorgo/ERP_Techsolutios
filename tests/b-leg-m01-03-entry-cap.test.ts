import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { dailyNetCents } from "../src/modules/charging/charge.repository.js";
import { createChargeServiceWithResolver, getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests } from "../src/modules/charging/charge.service.js";
import type { ChargeActorContext, ProcessCharge } from "../src/modules/charging/charge.types.js";
import { getMemoryFinancialAccountRepositoryForTests } from "../src/modules/financial-accounts/financial-account.service.js";
import { getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests } from "../src/modules/impound/impound.service.js";
import { setProcessYardAccount } from "./helpers/grv-patio-conta-fixture.js";

// P-TETO-181 — corrigir a entrada nunca deixa mais diárias com saldo do que o teto do veículo (180 pela lei, 30 no perfil
// legado), contadas as que o sistema antigo já cobrou. Diária de 10,00, em centavos. A régua conta os dias no calendário e
// não usa função nenhuma do produto.

const DAY = 86_400_000;
const PRICE = 1_000;
const NOW = new Date("2026-12-22T13:00:00.000Z"); // 10:00 em São Paulo
const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysAgo = (days: number): string => addDays("2026-12-22", -days);
const entryAt = (date: string): Date => new Date(`${date}T09:00:00-03:00`);

/** Dias devidos ao ERP: voltas de 24 horas desde a entrada, até o teto, menos os que o antigo cobrou. */
function dueDays(entry: string, cap: number, through = ""): string[] {
  const turns = Math.floor((NOW.getTime() - entryAt(entry).getTime()) / DAY);
  return Array.from({ length: Math.min(turns, cap) }, (_, i) => addDays(entry, i)).filter((date) => date > through);
}
const legacyDays = (entry: string, cap: number, through = ""): number => dueDays(entry, cap).length - dueDays(entry, cap, through).length;

async function open(entry: string, cap: 30 | 180, through?: string) {
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  const tenantId = randomUUID();
  const profileId = randomUUID();
  const who: ChargeActorContext = { tenantId, userId: randomUUID(), roles: ["manager"], permissions: ["charging:read", "charging:create", "charging:settle"] };
  const service = createChargeServiceWithResolver(async () => ({ id: randomUUID(), unitPrice: PRICE / 100, currency: "BRL" }) as never);
  const repo = getMemoryChargeRepositoryForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const { id: processId } = await impound.openFromRemovalAtomic({
    tenantId, serviceOrderId: randomUUID(), profileId, originAuthority: "Autoridade solicitante", ownerName: "Pessoa proprietária",
    vehiclePlate: "ABC1D23", vehicleModel: "Modelo sintético", vehicleColor: "Prata",
    unidentifiedReason: "Aguardando vistoria de recepção", completedAt: entryAt(entry), actorId: undefined,
  });
  for (const [from, to] of [["IN_REMOVAL", "RECEPTION"], ["RECEPTION", "ACTIVE_CUSTODY"]] as const) {
    await impound.applyTransition({
      tenantId, processId, expectedFrom: from, to, setEnteredAt: to === "RECEPTION", setFrozenAt: false,
      event: { type: "STATUS_CHANGE", payload: { from, to, reason: null }, occurredAt: entryAt(entry), actorId: undefined },
    });
  }
  repo.setProfileForTests(tenantId, profileId, {
    scope: "PUBLIC_AGREEMENT", model: "ROLLING_24H", cap: cap === 30 ? "THIRTY_DAYS_LEGACY" : "SIX_MONTHS", dailyServiceCatalogId: randomUUID(),
  });
  const accountId = (await getMemoryFinancialAccountRepositoryForTests().create({
    tenantId, name: "Conta do pátio", kind: "bank", currency: "BRL", openingBalance: 0, status: "active",
  })).id;
  await setProcessYardAccount(tenantId, processId, accountId);
  if (through !== undefined) {
    repo.setLegacyConferenceForTests(tenantId, processId, {
      legacyMapped: true,
      latest: { status: "confirmed", checkedAt: new Date(), legacyBilledThrough: new Date(`${through}T00:00:00.000Z`), otherCharges: "none" } as never,
    });
  }
  const lines = (): Promise<readonly ProcessCharge[]> => repo.listCharges({ tenantId, processId });
  const patch = async (fields: Record<string, unknown>): Promise<Date | undefined> => {
    const current = (await impound.findProcessById(tenantId, processId))!;
    impound.seedProcessForTests({ ...current, ...fields });
    return current.enteredAt;
  };
  const sweep = () => service.accrueProcess(tenantId, processId, NOW);
  await sweep();
  return {
    lines, patch, sweep,
    correct: async (date: string) => {
      const previous = await patch({ enteredAt: entryAt(date) });
      await service.reconcileDailyAccrual(tenantId, processId, who.userId, NOW, previous);
    },
    discount: async (date: string, cents: number) => {
      const line = [...await lines()].reverse().find((item) => item.kind === "DAILY" && item.refDate === date);
      assert.ok(line, `há diária de ${date}`);
      await service.createManual(who, processId, {
        kind: "ADJUSTMENT", unit_amount: (cents / 100).toFixed(2), total_amount: (-cents / 100).toFixed(2),
        adjustment_of_charge_id: line.id, description: "Desconto autorizado",
      });
    },
    due: async () => (await service.getSettleableDueCents(tenantId, processId, NOW))!.dueCents,
    guide: () => service.getStatement(who, processId, NOW),
    preview: () => service.getSettlementPreview(who, processId, NOW),
    pay: async (amount: string) => service.settle(who, processId, {
      client_action_id: randomUUID(), amount, account_id: accountId, payment_method: "pix", occurred_at: NOW.toISOString(),
    }, NOW),
    withBalance: async () => {
      const book = await lines();
      return book.filter((line) => line.kind === "DAILY" && dailyNetCents(line.id, book) > 0);
    },
  };
}

function random(seed: number): (limit: number) => number {
  let value = seed * 7_919;
  return (limit) => {
    value = (value * 48_271) % 2_147_483_647;
    return value % limit;
  };
}
function shuffled<T>(items: readonly T[], pick: (limit: number) => number): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = pick(i + 1);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

for (const [cap, seeds] of [[30, 40], [180, 8]] as const) {
  test(`teto ${cap}, sorteio: nunca passa do teto, e o valor não depende da ordem das correções`, async () => {
    for (let seed = 1; seed <= seeds; seed += 1) {
      const pick = random(seed);
      // Entradas de 3 dias antes a 5 depois do dia em que o teto fecha: parte delas ainda não chegou ao teto.
      const anyEntry = (): string => daysAgo(cap + 5 - pick(9));
      const first = anyEntry();
      const through = seed % 2 === 0 ? addDays(first, 4 + pick(6)) : undefined;
      const middle = Array.from({ length: 2 + pick(3) }, anyEntry);
      const last = anyEntry();
      // Dias com desconto: metade no fim do período, que é o que sai quando a entrada é antecipada.
      const initial = dueDays(first, cap, through);
      const discounts = new Map<string, number>();
      for (let i = 1 + pick(4); i > 0; i -= 1) {
        const date = initial[pick(2) === 0 ? initial.length - 1 - pick(4) : pick(initial.length)]!;
        discounts.set(date, [137, 500, 999][pick(3)]!);
      }
      const final = dueDays(last, cap, through);
      const expected = final.reduce((sum, date) => sum + PRICE - (discounts.get(date) ?? 0), 0);

      for (let order = 1; order <= 3; order += 1) {
        const entries = [...shuffled(middle, pick), last];
        const label = `teto ${cap}, semente ${seed}, ordem ${order}: ${first} → ${entries.join(" → ")}; antigo até ${through}; ${JSON.stringify([...discounts])}`;
        const w = await open(first, cap, through);
        const pending = new Map(discounts);
        for (const entry of entries) {
          // O desconto entra em momentos diferentes, sempre antes de o dia dele sair do período.
          const next = new Set(dueDays(entry, cap, through));
          for (const [date, cents] of pending) {
            if (next.has(date) && pick(2) === 0) continue;
            await w.discount(date, cents);
            pending.delete(date);
          }
          await w.correct(entry);
          assert.ok((await w.withBalance()).length + legacyDays(entry, cap, through) <= cap, `passou do teto na correção; ${label}`);
          await w.sweep();
          assert.ok((await w.withBalance()).length + legacyDays(entry, cap, through) <= cap, `passou do teto na varredura; ${label}`);
        }
        for (const [date, cents] of pending) await w.discount(date, cents);
        await w.sweep();
        assert.ok((await w.withBalance()).length + legacyDays(last, cap, through) <= cap, label);
        assert.equal(await w.due(), expected, label);
        if (dueDays(last, cap).length === cap) {
          const guide = await w.guide();
          assert.deepEqual([guide.balance, guide.total, guide.overAccruedDailies], [(expected / 100).toFixed(2), (expected / 100).toFixed(2), 0], label);
        }
        const size = (await w.lines()).length;
        await w.sweep();
        assert.equal((await w.lines()).length, size, `repetir a varredura não grava nada; ${label}`);
      }
    }
  });
}

test("teto 180: desconto dado depois, na diária que cobria a véspera, não abre a 181ª", async () => {
  const entry = daysAgo(180);
  const w = await open(entry, 180);
  await w.correct(daysAgo(181)); // a última, cheia, cobre o dia novo
  await w.discount(daysAgo(1), 200);
  await w.sweep(); // o dia novo é lançado, e a que o cobria sobra
  assert.equal((await w.withBalance()).length, 180);
  assert.equal((await w.guide()).balance, "1800.00"); // 180 × 10; o desconto era de um dia fora do período
  assert.equal(await w.due(), 180_000);
});

test("teto 180, liberação aberta: a diária a mais aparece na prévia e a quitação cobra só 180", async () => {
  const w = await open(daysAgo(180), 180);
  await w.discount(daysAgo(1), 200);
  await w.patch({ status: "RELEASE_IN_PROGRESS", frozenAt: NOW });
  await w.correct(daysAgo(181));
  const preview = await w.preview();
  assert.deepEqual([preview.amount, preview.chargeCount, preview.reversedDailyCount], ["1800.00", 180, 1]);
  await w.pay(preview.amount);
  assert.equal((await w.withBalance()).length, 180);
  assert.equal(await w.due(), 0);
});
