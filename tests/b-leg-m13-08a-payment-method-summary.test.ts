import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { InMemoryFinancialEntryRepository } from "../src/modules/financial-entries/financial-entry.repository.js";
import { FINANCIAL_ENTRY_PAYMENT_METHODS } from "../src/modules/financial-entries/financial-entry.types.js";
import {
  computeFinancialSummary,
  summarizeByPaymentMethod,
  SETTLED_PAYMENT_METHOD_OTHER,
  type EntryRow,
} from "../src/modules/financial-summary/index.js";

// B-LEG-M13-08 fatia 08a (T-08A-01) — o resumo por MEIO DE PAGAMENTO é calculado NO SERVIDOR (o front nunca soma;
// D-MIG-M13-RECOMENDACAO decisão 2). `settledByPaymentMethod` agrupa os lançamentos da COMPETÊNCIA CORRENTE por
// `payment_method` e direção, SEMPRE com os seis meios do allowlist (inclusive zerados, na ordem canônica), e um
// item "Outro" (SETTLED_PAYMENT_METHOD_OTHER) só quando houver token fora do allowlist (dado legado), sem inventar
// valor (R-1850.4). Centavos exatos (roundMoney). A soma dos meios == settledThisMonth.
//
// Vermelho-controle na base (sem a projeção): `computeFinancialSummary(...).settledByPaymentMethod` é `undefined` e
// `summarizeByPaymentMethod` não existe — o teste fica vermelho pelo motivo certo.

const NOW = new Date("2026-07-15T12:00:00-03:00"); // competência corrente de negócio 2026-07

test("T-08A-04 memória: filtra Outro e os seis meios antes do total e da paginação", async () => {
  const repository = new InMemoryFinancialEntryRepository();
  const tenantId = randomUUID();
  const accountId = randomUUID();
  const methods = [...FINANCIAL_ENTRY_PAYMENT_METHODS, "legacy_voucher", "legacy_deposit"];
  for (const [index, paymentMethod] of methods.entries()) {
    await repository.create({
      tenantId, accountId, direction: "in", amount: 12, currency: "BRL",
      paymentMethod, occurredAt: new Date(NOW.getTime() + index), competencia: "2026-07",
    });
  }

  const page = { tenantId, includeDeleted: false, limit: 1, offset: 0 };
  const other = await repository.list({ ...page, paymentMethod: SETTLED_PAYMENT_METHOD_OTHER });
  const next = await repository.list({ ...page, paymentMethod: SETTLED_PAYMENT_METHOD_OTHER, offset: 1 });
  assert.deepEqual([other.total, next.total], [2, 2]);
  assert.deepEqual(other.items.map(({ paymentMethod }) => paymentMethod), ["legacy_deposit"]);
  assert.deepEqual(next.items.map(({ paymentMethod }) => paymentMethod), ["legacy_voucher"]);
  for (const paymentMethod of FINANCIAL_ENTRY_PAYMENT_METHODS) {
    const result = await repository.list({ ...page, paymentMethod });
    assert.equal(result.total, 1);
    assert.deepEqual(result.items.map((entry) => entry.paymentMethod), [paymentMethod]);
  }
  assert.equal((await repository.list(page)).total, methods.length);
});

function entry(over: Partial<EntryRow> = {}): EntryRow {
  return { direction: "in", amount: 100, competencia: "2026-07", paymentMethod: "pix", ...over };
}

test("T-08A-01: settledByPaymentMethod traz os SEIS meios do allowlist na ordem canônica, mesmo zerados", () => {
  const s = computeFinancialSummary({
    titles: [],
    entries: [entry({ paymentMethod: "pix", direction: "in", amount: 100 })],
    cheques: [],
    accounts: [],
    currency: "BRL",
    now: NOW,
  });
  assert.ok(Array.isArray(s.settledByPaymentMethod), "settledByPaymentMethod é um array");
  const six = s.settledByPaymentMethod.filter((item) => item.paymentMethod !== SETTLED_PAYMENT_METHOD_OTHER);
  assert.deepEqual(
    six.map((item) => item.paymentMethod),
    [...FINANCIAL_ENTRY_PAYMENT_METHODS],
    "os seis meios aparecem na ordem do allowlist",
  );
  const boleto = s.settledByPaymentMethod.find((item) => item.paymentMethod === "boleto");
  assert.deepEqual(boleto, { paymentMethod: "boleto", inflow: 0, outflow: 0, net: 0, entryCount: 0 }, "meio sem lançamento = zerado honesto");
});

test("T-08A-01: agrupa por meio e direção da competência corrente, centavos exatos, net = inflow − outflow", () => {
  const entries: EntryRow[] = [
    entry({ paymentMethod: "pix", direction: "in", amount: 0.1 }),
    entry({ paymentMethod: "pix", direction: "in", amount: 0.2 }),
    entry({ paymentMethod: "pix", direction: "out", amount: 0.05 }),
    entry({ paymentMethod: "cash", direction: "in", amount: 1234.56 }),
    entry({ paymentMethod: "card", direction: "out", amount: 33.33 }),
    entry({ paymentMethod: "pix", direction: "in", amount: 999, competencia: "2026-06" }), // fora da competência: não conta
  ];
  const result = summarizeByPaymentMethod(entries, "2026-07");
  const pix = result.find((item) => item.paymentMethod === "pix");
  assert.deepEqual(pix, { paymentMethod: "pix", inflow: 0.3, outflow: 0.05, net: 0.25, entryCount: 3 }, "pix: centavos exatos e net");
  const cash = result.find((item) => item.paymentMethod === "cash");
  assert.deepEqual(cash, { paymentMethod: "cash", inflow: 1234.56, outflow: 0, net: 1234.56, entryCount: 1 });
  const card = result.find((item) => item.paymentMethod === "card");
  assert.deepEqual(card, { paymentMethod: "card", inflow: 0, outflow: 33.33, net: -33.33, entryCount: 1 });
});

test("T-08A-01: token fora do allowlist agrega em 'Outro' só quando houver; sem inventar valor", () => {
  const semLegado = summarizeByPaymentMethod([entry({ paymentMethod: "pix" })], "2026-07");
  assert.equal(semLegado.find((item) => item.paymentMethod === SETTLED_PAYMENT_METHOD_OTHER), undefined, "sem dado legado, não existe bloco Outro");

  const comLegado = summarizeByPaymentMethod(
    [entry({ paymentMethod: "ted-legado", direction: "in", amount: 10 }), entry({ paymentMethod: "ted-legado", direction: "out", amount: 4 })],
    "2026-07",
  );
  const outro = comLegado.find((item) => item.paymentMethod === SETTLED_PAYMENT_METHOD_OTHER);
  assert.deepEqual(outro, { paymentMethod: SETTLED_PAYMENT_METHOD_OTHER, inflow: 10, outflow: 4, net: 6, entryCount: 2 }, "Outro soma os tokens não-allowlisted");
  assert.equal(comLegado[comLegado.length - 1]?.paymentMethod, SETTLED_PAYMENT_METHOD_OTHER, "Outro vem por último");
});

test("T-08A-01: a soma de inflow/outflow dos meios == settledThisMonth (sem drift de centavo)", () => {
  const entries: EntryRow[] = [
    entry({ paymentMethod: "pix", direction: "in", amount: 0.1 }),
    entry({ paymentMethod: "cash", direction: "in", amount: 0.2 }),
    entry({ paymentMethod: "boleto", direction: "out", amount: 0.3 }),
    entry({ paymentMethod: "desconhecido", direction: "in", amount: 5 }),
  ];
  const s = computeFinancialSummary({ titles: [], entries, cheques: [], accounts: [], currency: "BRL", now: NOW });
  const totalIn = Math.round(s.settledByPaymentMethod.reduce((sum, item) => sum + item.inflow, 0) * 100) / 100;
  const totalOut = Math.round(s.settledByPaymentMethod.reduce((sum, item) => sum + item.outflow, 0) * 100) / 100;
  assert.equal(totalIn, s.settledThisMonth.inflow, "Σ inflow dos meios == settledThisMonth.inflow");
  assert.equal(totalOut, s.settledThisMonth.outflow, "Σ outflow dos meios == settledThisMonth.outflow");
});

test("T-08A-01: paymentMethod ausente (projeção antiga) cai em 'Outro', nunca quebra o resumo", () => {
  const id = randomUUID();
  void id;
  const result = summarizeByPaymentMethod([{ direction: "in", amount: 7, competencia: "2026-07" } as EntryRow], "2026-07");
  const outro = result.find((item) => item.paymentMethod === SETTLED_PAYMENT_METHOD_OTHER);
  assert.deepEqual(outro, { paymentMethod: SETTLED_PAYMENT_METHOD_OTHER, inflow: 7, outflow: 0, net: 7, entryCount: 1 });
});
