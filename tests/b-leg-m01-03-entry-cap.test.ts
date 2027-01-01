import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { dailyNetCents, dailiesLeavingQueue } from "../src/modules/charging/charge.repository.js";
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
    lines, patch, sweep, service, tenantId, processId, who,
    context: () => repo.loadAccrualContext(tenantId, processId),
    partial: async (date: string, cents: number) => {
      const line = (await lines()).find((item) => item.kind === "DAILY" && item.refDate === date)!;
      const process = (await impound.findProcessById(tenantId, processId))!;
      await patch({ status: "AUCTION_CLOSED" });
      await repo.settleProcess({ tenantId, processId, origin: "auctioneer", paymentCredits: [{ chargeId: line.id, amountCents: cents }],
        accountingReceiptId: randomUUID(), onlyChargeIds: [], estornos: [], actorId: who.userId, occurredAt: NOW });
      await patch({ status: process.status });
      return line.id;
    },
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
    /** Ajuste de pessoa num dia: negativo é desconto, positivo é acréscimo. */
    adjust: async (date: string, cents: number) => {
      const line = [...await lines()].reverse().find((item) => item.kind === "DAILY" && item.refDate === date);
      assert.ok(line, `há diária de ${date}`);
      await service.createManual(who, processId, {
        kind: "ADJUSTMENT", unit_amount: (Math.abs(cents) / 100).toFixed(2), total_amount: (cents / 100).toFixed(2),
        adjustment_of_charge_id: line.id, description: "Ajuste autorizado",
      });
    },
    /** Quitação parcial: só as diárias destes dias. */
    payOnly: async (dates: readonly string[]) => {
      const book = await lines();
      const chosen = dates.map((date) => book.find((item) => item.kind === "DAILY" && item.refDate === date && item.settledAt === undefined && dailyNetCents(item.id, book) > 0)!);
      assert.ok(chosen.every(Boolean), `há diária em aberto em ${dates.join(", ")}`);
      const cents = chosen.reduce((sum, line) => sum + dailyNetCents(line.id, book), 0);
      await service.settle(who, processId, {
        client_action_id: randomUUID(), amount: (cents / 100).toFixed(2), account_id: accountId, payment_method: "pix", occurred_at: NOW.toISOString(),
        charge_ids: chosen.map((line) => line.id),
      } as never, NOW);
    },
    net: async (date: string) => {
      const book = await lines();
      return book.filter((item) => item.kind === "DAILY" && item.refDate === date).reduce((sum, line) => sum + dailyNetCents(line.id, book), 0);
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

// ── Diária já paga que sobra: ela cobre um dia sem ajuste, e o desconto de um dia devido não se perde ────────────────────
// Diária de 10,00. Com 180 voltas, os dias do ERP vão de "180 dias atrás" a "ontem" (daysAgo(1)). O antigo cobrou os 20
// primeiros (no teto 30, os 5 primeiros). Cada valor abaixo foi contado à mão.
type PaidCase = {
  readonly label: string;
  readonly cap: 30 | 180;
  readonly legacy: boolean;
  readonly adjust: readonly (readonly [daysAgo: number, cents: number])[];
  readonly pay: readonly number[];
  readonly back: number; // dias que a entrada é antecipada
  readonly due: number;
  readonly valued: number; // diárias com valor no livro, pagas e não pagas
  readonly stays: readonly (readonly [daysAgo: number, cents: number])[]; // líquido do dia depois do acerto
};
const paidCases: readonly PaidCase[] = [
  // O antigo passa a cobrir 21; o ERP deve 159 dias (até anteontem). A paga de ontem cobre um dia SEM ajuste: sai o de 3 dias
  // atrás; anteontem fica com o desconto. 157 × 10 + 8 = 1.578,00.
  { label: "S51: legado, desconto no penúltimo, paga a última", cap: 180, legacy: true, adjust: [[2, -200]], pay: [1], back: 1, due: 157_800, valued: 159, stays: [[2, 800], [3, 0], [1, 1_000]] },
  // A última tem desconto E está paga (8,00): cobre um dia cheio; sai anteontem. 158 × 10.
  { label: "legado, desconto na última, que está paga", cap: 180, legacy: true, adjust: [[1, -200]], pay: [1], back: 1, due: 158_000, valued: 159, stays: [[1, 800], [2, 0], [3, 1_000]] },
  // Acréscimo de 1,00 anteontem: fica. 157 × 10 + 11 = 1.581,00.
  { label: "legado, acréscimo no penúltimo, paga a última", cap: 180, legacy: true, adjust: [[2, 100]], pay: [1], back: 1, due: 158_100, valued: 159, stays: [[2, 1_100], [3, 0]] },
  // A paga está DENTRO do período: quem sobra é a última, não paga, e ela sai com o desconto dela. 159 dias, 1 pago: 158 × 10.
  { label: "legado, paga no meio, desconto na última", cap: 180, legacy: true, adjust: [[1, -200]], pay: [80], back: 1, due: 158_000, valued: 159, stays: [[1, 0], [2, 1_000], [80, 1_000]] },
  // Sem legado, a paga de ontem cobre o dia novo do começo e nada sobra. 179 em aberto: 178 × 10 + 8 = 1.788,00.
  { label: "sem legado, desconto no penúltimo, paga a última", cap: 180, legacy: false, adjust: [[2, -200]], pay: [1], back: 1, due: 178_800, valued: 180, stays: [[2, 800], [1, 1_000], [181, 0]] },
  // Sem legado, a última (com desconto, não paga) não cobre o dia novo: ele é lançado e ela sai. 180 dias, 1 pago: 179 × 10.
  { label: "sem legado, paga no meio, desconto na última", cap: 180, legacy: false, adjust: [[1, -200]], pay: [80], back: 1, due: 179_000, valued: 180, stays: [[1, 0], [181, 1_000]] },
  // Teto 30, o antigo cobrou 5 e passa a 6; o ERP deve 24 dias. 22 × 10 + 8 = 228,00.
  { label: "teto 30, legado, desconto no penúltimo, paga a última", cap: 30, legacy: true, adjust: [[2, -200]], pay: [1], back: 1, due: 22_800, valued: 24, stays: [[2, 800], [3, 0]] },
  // Duas pagas sobram (ontem e anteontem); o antigo cobre 22 e o ERP deve 158 dias. Saem os dois últimos dias SEM ajuste (5 e 6
  // dias atrás); ficam os descontos de 3 e 4 dias atrás. 154 × 10 + 8 + 7 = 1.555,00.
  { label: "legado, duas pagas no fim, dois descontos antes delas, antecipa 2", cap: 180, legacy: true, adjust: [[3, -200], [4, -300]], pay: [1, 2], back: 2, due: 155_500, valued: 158, stays: [[3, 800], [4, 700], [5, 0], [6, 0], [7, 1_000]] },
  // Todos os dias que ficaram têm ajuste: a paga cobre o último deles. Teto 30, legado 5 → 6, ERP deve 24; 23 em aberto, todos
  // com 1,00 de desconto: 23 × 9 = 207,00.
  { label: "teto 30, legado, todos os dias com desconto, paga a última", cap: 30, legacy: true, adjust: Array.from({ length: 24 }, (_, i) => [i + 2, -100] as const), pay: [1], back: 1, due: 20_700, valued: 24, stays: [[2, 0], [3, 900]] },
];

for (const item of paidCases) {
  test(`diária paga que sobra: ${item.label}`, async () => {
    const entry = daysAgo(item.cap);
    const through = item.legacy ? addDays(entry, item.cap === 30 ? 4 : 19) : undefined;
    const w = await open(entry, item.cap, through);
    for (const [ago, cents] of item.adjust) await w.adjust(daysAgo(ago), cents);
    await w.payOnly(item.pay.map(daysAgo));
    const corrected = daysAgo(item.cap + item.back);
    await w.correct(corrected);
    assert.ok((await w.withBalance()).length + legacyDays(corrected, item.cap, through) <= item.cap, "teto logo após a correção");
    await w.sweep();
    assert.equal((await w.withBalance()).length, item.valued, "diárias com valor");
    assert.ok(item.valued + legacyDays(corrected, item.cap, through) <= item.cap);
    assert.equal(await w.due(), item.due, "devido");
    const guide = await w.guide();
    assert.deepEqual([guide.balance, guide.overAccruedDailies], [(item.due / 100).toFixed(2), 0], "guia");
    for (const [ago, cents] of item.stays) assert.equal(await w.net(daysAgo(ago)), cents, `líquido do dia ${daysAgo(ago)}`);
    const size = (await w.lines()).length;
    await w.sweep();
    assert.equal((await w.lines()).length, size, "repetir a varredura não grava nada");
    const preview = await w.preview();
    assert.deepEqual([preview.amount, preview.reversedDailyCount], [(item.due / 100).toFixed(2), 0], "prévia");
    await w.pay(preview.amount);
    assert.equal(await w.due(), 0);
    assert.equal((await w.withBalance()).length, item.valued, "a quitação não estorna nem lança mais nada");
  });
}

// O livro acertado e a quitação saem da MESMA decisão: com a liberação aberta a correção não acerta o livro e quem decide é
// a quitação; no pátio o livro é acertado na hora. O valor devido tem de ser o mesmo nos dois, com diárias pagas no caminho.
for (const [cap, seeds] of [[30, 40], [180, 6]] as const) {
  test(`teto ${cap}, sorteio com diárias pagas: o devido é o mesmo com o livro acertado e sem acertar`, async () => {
    for (let seed = 1; seed <= seeds; seed += 1) {
      const pick = random(seed + 500);
      const first = daysAgo(cap + 3 - pick(5));
      const through = pick(3) === 0 ? undefined : addDays(first, 3 + pick(4));
      const initial = dueDays(first, cap, through);
      const nearEnd = (): string => initial[initial.length - 1 - pick(5)]!;
      const adjusted = new Map<string, number>();
      for (let i = pick(4); i > 0; i -= 1) adjusted.set(pick(3) === 0 ? initial[pick(initial.length)]! : nearEnd(), [-137, -500, -999, 100][pick(4)]!);
      const paid = new Set<string>();
      for (let i = 1 + pick(2); i > 0; i -= 1) paid.add(pick(4) === 0 ? initial[pick(initial.length)]! : nearEnd());
      const entries = Array.from({ length: 1 + pick(2) }, () => addDays(first, -1 - pick(3) + (pick(5) === 0 ? 3 : 0)));
      const label = `teto ${cap}, semente ${seed}: ${first} → ${entries.join(" → ")}; antigo até ${through}; ajustes ${JSON.stringify([...adjusted])}; pagas ${[...paid]}`;

      const run = async (openRelease: boolean) => {
        const w = await open(first, cap, through);
        for (const [date, cents] of adjusted) await w.adjust(date, cents);
        await w.payOnly([...paid]);
        if (openRelease) await w.patch({ status: "RELEASE_IN_PROGRESS", frozenAt: NOW });
        const refused: string[] = [];
        for (const entry of entries) {
          const previous = (await w.patch({}))!;
          try {
            await w.correct(entry);
          } catch (error) {
            refused.push((error as { reason?: string }).reason ?? String(error));
            await w.patch({ enteredAt: previous });
            continue;
          }
          if (!openRelease) {
            assert.ok((await w.withBalance()).length + legacyDays(entry, cap, through) <= cap, `passou do teto na correção; ${label}`);
            await w.sweep();
            assert.ok((await w.withBalance()).length + legacyDays(entry, cap, through) <= cap, `passou do teto na varredura; ${label}`);
          }
        }
        return { w, refused, due: await w.due() };
      };
      const book = await run(false);
      if (book.refused.length === 0) assert.equal((await book.w.guide()).overAccruedDailies, 0, `livro acertado; ${label}`);
      const bookDue = book.due;
      const act = await run(true);
      assert.deepEqual(act.refused, book.refused, `a recusa é a mesma; ${label}`);
      assert.equal(act.due, bookDue, `devido com o livro acertado × pela quitação; ${label}`);
      if (act.due > 0) {
        await act.w.pay((act.due / 100).toFixed(2));
        assert.equal(await act.w.due(), 0, label);
        const entry = entries.at(-1)!;
        if (act.refused.length === 0) assert.ok((await act.w.withBalance()).length + legacyDays(entry, cap, through) <= cap, `a quitação deixa no teto; ${label}`);
      }
    }
  });
}

// Dia dispensado por pessoa que saiu do período não ocupa vaga: ao adiar a entrada, nenhuma diária boa é estornada por ele.
test("teto 30: dias dispensados que saíram do período não tiram diária boa", async () => {
  const w = await open(daysAgo(35), 30); // 30 diárias: de 35 a 6 dias atrás
  await w.adjust(daysAgo(35), -PRICE);
  await w.adjust(daysAgo(34), -PRICE);
  await w.correct(daysAgo(33)); // devidos: de 33 a 4 dias atrás
  await w.sweep();
  assert.equal((await w.withBalance()).length, 30);
  assert.equal(await w.due(), 30 * PRICE);
  assert.equal(await w.net(daysAgo(4)), PRICE);
  const size = (await w.lines()).length;
  await w.sweep();
  assert.equal((await w.lines()).length, size);
});

// P-TETO-FILTRO-SEM-TESTE: a paga excedente substitui uma diária com valor, nunca a dispensada.
test("P-TETO-FILTRO: paga excedente não ocupa a vaga de uma diária com líquido zero", async () => {
  const w = await open(daysAgo(30), 30);
  await w.discount(daysAgo(2), PRICE);
  await w.payOnly([daysAgo(1)]);
  const book = await w.lines();
  const paid = book.find((line) => line.kind === "DAILY" && line.refDate === daysAgo(1))!;
  const waived = book.find((line) => line.kind === "DAILY" && line.refDate === daysAgo(2))!;
  const plain = book.find((line) => line.kind === "DAILY" && line.refDate === daysAgo(3))!;
  assert.deepEqual(dailiesLeavingQueue([plain, waived, paid], 2, book).map((line) => line.id), [plain.id]);
  assert.deepEqual(dailiesLeavingQueue([waived, paid], 1, book), [], "a paga excedente não substitui uma diária dispensada");
});

for (const releaseOpen of [false, true]) {
test(`P-TETO-PARCIAL: recebimento parcial, liberação aberta=${releaseOpen}`, async () => {
  const entry = daysAgo(180);
  const w = await open(entry, 180, addDays(entry, 19));
  await w.discount(daysAgo(2), 200);
  const id = await w.partial(daysAgo(1), 400);
  if (releaseOpen) await w.patch({ status: "RELEASE_IN_PROGRESS", frozenAt: NOW });
  await w.correct(daysAgo(181));
  const book = await w.lines();
  assert.equal(book.find((line) => line.id === id)?.paidAmount, "4.00");
  assert.equal(dailyNetCents(id, book), PRICE);
  assert.equal(await w.due(), 158_400);
  assert.equal((await w.preview()).amount, "1584.00");
  await w.sweep();
  assert.equal(await w.due(), 158_400);
  await w.pay("1584.00");
  assert.equal(await w.due(), 0);
  assert.equal(await w.net(daysAgo(1)), PRICE, "diária parcialmente recebida não foi estornada");
});
}

for (const [cap, legacyCount] of [[180, 0], [180, 20], [30, 0], [30, 5]] as const) {
test(`P-TETO-LEITORES: teto ${cap}, legado ${legacyCount}, sobra na liberação aberta`, async (t) => {
  const entry = daysAgo(cap);
  const through = legacyCount ? addDays(entry, legacyCount - 1) : undefined;
  const w = await open(entry, cap, through);
  await w.discount(daysAgo(1), 200);
  await w.patch({ status: "RELEASE_IN_PROGRESS", frozenAt: NOW });
  await w.correct(daysAgo(cap + 1));
  const book = await w.lines();
  const ctx = (await w.context())!;
  const expected = (cap - legacyCount - (legacyCount ? 1 : 0)) * PRICE;
  const money = (expected / 100).toFixed(2);
  assert.equal((await w.preview()).amount, money);
  const original = JSON.stringify(book);
  await t.test("consulta pública", async () => assert.equal((await w.service.getPublicSummary(w.tenantId, w.processId)).totalDueCents, expected));
  await t.test("consulta itemizada", async () => {
    const itemized = await w.service.getPublicItemizedSummary(w.tenantId, w.processId, NOW);
    assert.equal(itemized.totalDueCents, expected);
    assert.equal(itemized.items.reduce((sum, item) => sum + item.subtotalCents, 0), expected);
  });
  await t.test("leilão", async () => {
    const { saleDebtSnapshot } = await import("../src/modules/auction/auction.repository.js");
    assert.equal(saleDebtSnapshot(ctx, book, NOW), money);
  });
  await t.test("saída", async () => {
    const { summarizeExitDebt } = await import("../src/modules/impound/impound-exit-authorization.js");
    assert.equal(summarizeExitDebt(book, false, ctx, NOW).openAmount, money);
  });
  await t.test("estoque", async () => {
    const { stockIntegralDueCents, stockCappedDueCents } = await import("../src/modules/charging/charge.stock.js");
    assert.equal(stockIntegralDueCents(book, ctx, NOW), expected);
    assert.equal(stockCappedDueCents(book, 180, ctx, NOW), expected);
  });
  await t.test("relatório de estoque no servidor", async () => {
    const { InMemoryReportRepository } = await import("../src/modules/reports/report.repository.js");
    const { ReportService } = await import("../src/modules/reports/report.service.js");
    const repository = new InMemoryReportRepository();
    repository.setStockProcesses(w.tenantId, [{
      processId: w.processId, plate: "ABC1D23", brand: null, model: null, vehicleTypeId: null, vehicleTypeName: null,
      yardId: null, yardName: null, branchId: null, branchName: null, enteredAt: ctx.enteredAt!, frozenAt: ctx.frozenAt!,
      timezone: ctx.timezone, dailyModel: ctx.model, dailyCap: ctx.cap, dailyDateMidnightRule: false,
      dailyDateOvernightRule: false, dailyFreeAllowance: null, dailyItemCap: null, suspensions: ctx.suspensions,
      status: "ACTIVE_CUSTODY", legacyBasis: legacyCount ? { hold: false, through: through!, paidStopCandidate: null } : null,
    }]);
    repository.setStockCharges(w.tenantId, w.processId, book);
    const report = await new ReportService(repository).listStock({ ...w.who, permissions: ["reports:read", "reports:money:read"] },
      { recorte: "estoque" }, { limit: 50, offset: 0 }, NOW);
    assert.equal(report.totalIntegral, money);
    assert.equal(report.totalCapped, money);
  });
  assert.equal(JSON.stringify(await w.lines()), original, "leitores não alteram o livro");
  await t.test("saída judicial relê o saldo antes de gravar", async () => {
    const { judicialMandado } = await import("./helpers/exit-authorization.js");
    const order = await judicialMandado(w.who, w.processId);
    await w.patch({ status: "ACTIVE_CUSTODY" });
    const result = await getMemoryImpoundRepositoryForTests().performJudicialExit({
      tenantId: w.tenantId, processId: w.processId, actorId: w.who.userId,
      courtCaseNumber: "PROCESSO-TESTE", courtName: "Vara de teste", officerName: "Oficial de teste",
      officerFunctionalId: "FUNCIONAL-TESTE", orderReference: "MANDADO-TESTE", orderDocumentId: order.document_id,
      exitAt: NOW, recordedAt: NOW, debtOpenAmount: "0.01", confirmedDebtAmount: money, debtSnapshot: {},
    });
    assert.equal(result.exit.debtOpenAmount, money);
    assert.equal((result.exit.debtSnapshot as Record<string, unknown>).settledTotal, money);
    assert.equal(JSON.stringify(await w.lines()), original, "saída preserva o livro");
  });
});
}
