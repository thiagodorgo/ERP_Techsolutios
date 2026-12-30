// B-LEG-IMPRESSOS-F2c-srv — a projeção "itens do termo" (plano F2, Emenda 3, E3.2 e E3.6; E4.3; E5.4).
// Só dado fictício. A função pura recebe o livro, os comentários, o catálogo e o teto da diária e devolve a
// tabela do termo; o leitor em memória compõe as portas que já existem.
import assert from "node:assert/strict";
import test from "node:test";

process.env.CORE_SAAS_PERSISTENCE = "memory";
process.env.LOG_LEVEL = "silent";

import { applyItemTerms, capBaseFor, toHundredths } from "../src/modules/charging/charge.item-terms.js";
import { buildChargeTermItems, createMemoryChargeTermItemsReader, type ChargeTermItemsInput } from "../src/modules/charging/charge.term-items.js";
import { ChargeError, type ProcessCharge } from "../src/modules/charging/charge.types.js";

const TENANT = "00000000-0000-4000-8000-0000000000aa";
const PROCESS = "00000000-0000-4000-8000-0000000000bb";
const ITEM_KEYS = ["name", "billingModeLabel", "quantity", "maxQuantity", "unitAmount", "total", "periodText"];
const TOP_KEYS = ["items", "showMaxQuantity", "showPeriod", "total", "currency", "observation"];

const CAT_REMOVAL = "10000000-0000-4000-8000-000000000001";
const CAT_DAILY = "10000000-0000-4000-8000-000000000002";
const CAT_KM = "10000000-0000-4000-8000-000000000003";
const CAT_VALUE = "10000000-0000-4000-8000-000000000004";
const CAT_HOUR = "10000000-0000-4000-8000-000000000005";
const CAT_MISSING = "10000000-0000-4000-8000-000000000009";

function at(minute: number): Date {
  return new Date(Date.UTC(2026, 0, 2, 12, minute, 0));
}

let seq = 0;
function line(partial: Partial<ProcessCharge> & Pick<ProcessCharge, "kind">): ProcessCharge {
  seq += 1;
  const quantity = partial.quantity ?? "1.00";
  const unitAmount = partial.unitAmount ?? "0.00";
  return {
    id: partial.id ?? `20000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    tenantId: TENANT,
    processId: PROCESS,
    currency: "BRL",
    createdAt: at(seq),
    updatedAt: at(seq),
    ...partial,
    quantity,
    unitAmount,
    totalAmount: partial.totalAmount ?? unitAmount,
  };
}

const CATALOG = new Map([
  [CAT_REMOVAL, { name: "Remoção leve", quantityCap: null }],
  [CAT_DAILY, { name: "Diária de pátio", quantityCap: null }],
  [CAT_KM, { name: "Quilometragem extra", quantityCap: 10 }],
  [CAT_VALUE, { name: "Taxa avulsa", quantityCap: 0 }],
  [CAT_HOUR, { name: "Hora parada", quantityCap: null }],
]);

function input(lines: readonly ProcessCharge[], extra: Partial<ChargeTermItemsInput> = {}): ChargeTermItemsInput {
  return { lines, comments: [], catalog: CATALOG, dailyItemCap: 0, ...extra };
}

function cents(value: string): number {
  return toHundredths(value);
}

function ledgerCents(lines: readonly ProcessCharge[]): number {
  return lines.reduce((acc, row) => acc + cents(row.totalAmount), 0);
}

// Livro do T-F2c-01: 1 remoção (unitária), 3 diárias do mesmo unitário, 1 adicional por KM e 1 por valor.
function baseLedger(): ProcessCharge[] {
  return [
    line({ id: "30000000-0000-4000-8000-000000000001", kind: "REMOVAL", serviceCatalogId: CAT_REMOVAL, billingMode: "UNIT", quantity: "1.00", unitAmount: "150.00", totalAmount: "150.00", createdAt: at(1) }),
    line({ id: "30000000-0000-4000-8000-000000000002", kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", periodSeq: 1, refDate: "2026-01-02", unitAmount: "40.00", totalAmount: "40.00", createdAt: at(2) }),
    line({ id: "30000000-0000-4000-8000-000000000003", kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", periodSeq: 2, refDate: "2026-01-03", unitAmount: "40.00", totalAmount: "40.00", createdAt: at(3) }),
    line({ id: "30000000-0000-4000-8000-000000000004", kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", periodSeq: 3, refDate: "2026-01-04", unitAmount: "40.00", totalAmount: "40.00", createdAt: at(4) }),
    line({ id: "30000000-0000-4000-8000-000000000005", kind: "ADDITIONAL", serviceCatalogId: CAT_KM, billingMode: "DISTANCE", quantity: "12.50", unitAmount: "4.00", totalAmount: "50.00", createdAt: at(5) }),
    line({ id: "30000000-0000-4000-8000-000000000006", kind: "ADDITIONAL", serviceCatalogId: CAT_VALUE, billingMode: "AMOUNT", quantity: "1.00", unitAmount: "33.33", totalAmount: "33.33", createdAt: at(6) }),
  ];
}

test("T-F2c-01: uma linha por item, diárias do mesmo unitário agrupadas", () => {
  const result = buildChargeTermItems(input(baseLedger()));
  assert.equal(result.items.length, 4);
  assert.deepEqual(result.items.map((item) => item.name), ["Remoção leve", "Diária de pátio", "Quilometragem extra", "Taxa avulsa"]);
  const daily = result.items[1]!;
  assert.equal(daily.quantity, "3.00");
  assert.equal(daily.unitAmount, "40.00");
  assert.equal(daily.total, "120.00");
  assert.deepEqual(result.items.map((item) => item.total), ["150.00", "120.00", "50.00", "33.33"]);
  assert.equal(result.items[2]!.quantity, "12.50");
});

test("T-F2c-02: nome e tipo resolvidos no servidor, letra por letra do velho, sem id", () => {
  const modes = buildChargeTermItems(input([
    line({ kind: "REMOVAL", serviceCatalogId: CAT_REMOVAL, billingMode: "UNIT", unitAmount: "10.00", createdAt: at(1) }),
    line({ kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", refDate: "2026-01-02", unitAmount: "10.00", createdAt: at(2) }),
    line({ kind: "ADDITIONAL", serviceCatalogId: CAT_KM, billingMode: "DISTANCE", unitAmount: "10.00", createdAt: at(3) }),
    line({ kind: "ADDITIONAL", serviceCatalogId: CAT_HOUR, billingMode: "HOURLY", unitAmount: "10.00", createdAt: at(4) }),
    line({ kind: "ADDITIONAL", serviceCatalogId: CAT_VALUE, billingMode: "AMOUNT", unitAmount: "10.00", createdAt: at(5) }),
  ]));
  assert.deepEqual(modes.items.map((item) => item.billingModeLabel), ["Unitária", "Diária", "Por KM Rodado", "Por Hora", "Por Valor"]);

  const fallbacks = buildChargeTermItems(input([
    line({ kind: "REMOVAL", description: "Remoção descrita", unitAmount: "10.00", createdAt: at(1) }),
    line({ kind: "DAILY", refDate: "2026-01-02", unitAmount: "10.00", createdAt: at(2) }),
    line({ kind: "ADDITIONAL", unitAmount: "10.00", createdAt: at(3) }),
    line({ kind: "ADDITIONAL", serviceCatalogId: CAT_MISSING, description: "Item fora do catálogo", unitAmount: "10.00", createdAt: at(4) }),
    line({ kind: "ADDITIONAL", description: "   ", unitAmount: "10.00", createdAt: at(5) }),
  ]));
  assert.deepEqual(fallbacks.items.map((item) => item.name), ["Remoção descrita", "Diária", "Adicional", "Item fora do catálogo", "Adicional"]);
  assert.deepEqual(fallbacks.items.map((item) => item.billingModeLabel), ["Por Valor", "Diária", "Por Valor", "Por Valor", "Por Valor"]);

  assert.deepEqual(Object.keys(modes), TOP_KEYS);
  for (const item of [...modes.items, ...fallbacks.items]) {
    assert.deepEqual(Object.keys(item), ITEM_KEYS);
    for (const key of Object.keys(item)) assert.equal(/Id$/.test(key), false, key);
  }
  const text = JSON.stringify([modes, fallbacks]);
  for (const id of [CAT_REMOVAL, CAT_DAILY, CAT_KM, CAT_VALUE, CAT_HOUR, CAT_MISSING, TENANT, PROCESS]) assert.equal(text.includes(id), false, id);
});

test("T-F2c-03: ajuste dobra na linha, estorno total some, franquia que zerou fica", () => {
  const partial = line({ id: "30000000-0000-4000-8000-000000000101", kind: "ADDITIONAL", serviceCatalogId: CAT_VALUE, billingMode: "UNIT", quantity: "2.00", unitAmount: "10.00", totalAmount: "20.00", createdAt: at(1) });
  const reversed = line({ id: "30000000-0000-4000-8000-000000000102", kind: "REMOVAL", serviceCatalogId: CAT_REMOVAL, billingMode: "UNIT", quantity: "1.00", unitAmount: "100.00", totalAmount: "100.00", createdAt: at(2) });
  const franchise = line({ id: "30000000-0000-4000-8000-000000000103", kind: "ADDITIONAL", serviceCatalogId: CAT_KM, billingMode: "DISTANCE", quantity: "0.00", unitAmount: "4.00", totalAmount: "0.00", createdAt: at(3) });
  const lines = [
    partial, reversed, franchise,
    line({ kind: "ADJUSTMENT", adjustmentOfChargeId: partial.id, quantity: "1.00", unitAmount: "5.00", totalAmount: "-5.00", createdAt: at(4) }),
    line({ kind: "ADJUSTMENT", adjustmentOfChargeId: reversed.id, quantity: "1.00", unitAmount: "100.00", totalAmount: "-100.00", createdAt: at(5) }),
  ];
  const result = buildChargeTermItems(input(lines));
  assert.deepEqual(result.items.map((item) => item.name), ["Taxa avulsa", "Quilometragem extra"]);
  assert.equal(result.items[0]!.quantity, "2.00");
  assert.equal(result.items[0]!.unitAmount, "10.00");
  assert.equal(result.items[0]!.total, "15.00");
  assert.equal(result.items.some((item) => item.name === "Remoção leve"), false);
  assert.equal(result.items[1]!.quantity, "0.00");
  assert.equal(result.items[1]!.total, "0.00");
  assert.equal(result.total, "15.00");
});

test("T-F2c-04: a ordem é a de lançamento, igual em qualquer ordem de entrada", () => {
  const additionalFirst = line({ id: "30000000-0000-4000-8000-000000000201", kind: "ADDITIONAL", serviceCatalogId: CAT_VALUE, billingMode: "AMOUNT", unitAmount: "7.00", createdAt: at(1) });
  const removal = line({ id: "30000000-0000-4000-8000-000000000202", kind: "REMOVAL", serviceCatalogId: CAT_REMOVAL, billingMode: "UNIT", unitAmount: "90.00", createdAt: at(2) });
  const day1 = line({ id: "30000000-0000-4000-8000-000000000203", kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", periodSeq: 1, refDate: "2026-01-02", unitAmount: "30.00", createdAt: at(3) });
  const additionalLater = line({ id: "30000000-0000-4000-8000-000000000204", kind: "ADDITIONAL", serviceCatalogId: CAT_KM, billingMode: "DISTANCE", unitAmount: "4.00", createdAt: at(4) });
  const day2 = line({ id: "30000000-0000-4000-8000-000000000205", kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", periodSeq: 2, refDate: "2026-01-03", unitAmount: "30.00", createdAt: at(5) });
  const adjust = line({ id: "30000000-0000-4000-8000-000000000206", kind: "ADJUSTMENT", adjustmentOfChargeId: removal.id, unitAmount: "1.00", totalAmount: "-1.00", createdAt: at(6) });
  const memoryOrder = [removal, day1, day2, additionalFirst, additionalLater, adjust];
  const prismaOrder = [additionalFirst, additionalLater, adjust, day1, day2, removal];
  const shuffled = [day2, adjust, additionalLater, removal, additionalFirst, day1];
  const outputs = [memoryOrder, prismaOrder, shuffled].map((lines) => buildChargeTermItems(input(lines)));
  assert.deepEqual(outputs[0]!.items.map((item) => item.name), ["Taxa avulsa", "Remoção leve", "Diária de pátio", "Quilometragem extra"]);
  assert.deepEqual(outputs[1], outputs[0]);
  assert.deepEqual(outputs[2], outputs[0]);

  const tie = at(30);
  const tied = [
    line({ id: "30000000-0000-4000-8000-000000000302", kind: "ADDITIONAL", serviceCatalogId: CAT_VALUE, billingMode: "AMOUNT", unitAmount: "1.00", createdAt: tie }),
    line({ id: "30000000-0000-4000-8000-000000000301", kind: "ADDITIONAL", serviceCatalogId: CAT_KM, billingMode: "DISTANCE", unitAmount: "1.00", createdAt: tie }),
    line({ id: "30000000-0000-4000-8000-000000000303", kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", refDate: "2026-01-02", unitAmount: "1.00", createdAt: tie }),
    line({ id: "30000000-0000-4000-8000-000000000304", kind: "REMOVAL", serviceCatalogId: CAT_REMOVAL, billingMode: "UNIT", unitAmount: "1.00", createdAt: tie }),
  ];
  const tiedNames = buildChargeTermItems(input(tied)).items.map((item) => item.name);
  assert.deepEqual(tiedNames, ["Remoção leve", "Diária de pátio", "Quilometragem extra", "Taxa avulsa"]);
  assert.deepEqual(buildChargeTermItems(input([...tied].reverse())).items.map((item) => item.name), tiedNames);
});

test("T-F2c-05: a soma dos itens é o total do servidor; livro que não fecha é recusado", () => {
  const simple = baseLedger();
  const target = simple[4]!;
  const withAdjustments = [...baseLedger(), line({ kind: "ADJUSTMENT", adjustmentOfChargeId: target.id, unitAmount: "2.50", totalAmount: "-2.50", createdAt: at(40) })];
  const removal = simple[0]!;
  const withReversal = [...baseLedger(), line({ kind: "ADJUSTMENT", adjustmentOfChargeId: removal.id, unitAmount: "150.00", totalAmount: "-150.00", createdAt: at(41) })];
  for (const lines of [simple, withAdjustments, withReversal]) {
    const result = buildChargeTermItems(input(lines));
    const rows = result.items.reduce((acc, item) => acc + cents(item.total), 0);
    assert.equal(rows, ledgerCents(lines));
    assert.equal(cents(result.total), ledgerCents(lines));
  }
  assert.equal(buildChargeTermItems(input(withAdjustments)).total, "350.83");
  assert.equal(buildChargeTermItems(input(withReversal)).total, "203.33");

  const orphan = [...baseLedger(), line({ kind: "ADJUSTMENT", adjustmentOfChargeId: "30000000-0000-4000-8000-0000000009ff", unitAmount: "9.00", totalAmount: "-9.00", createdAt: at(42) })];
  let returned: unknown;
  assert.throws(
    () => { returned = buildChargeTermItems(input(orphan)); },
    (error: unknown) => error instanceof ChargeError && error.statusCode === 409 && error.reason === "term_items_unbalanced",
  );
  assert.equal(returned, undefined);
});

test("T-G02-termo: desconto histórico de uma diária não reduz a outra no termo novo", () => {
  const first = line({ kind: "DAILY", serviceCatalogId: CAT_DAILY, unitAmount: "50.00" });
  const second = line({ kind: "DAILY", serviceCatalogId: CAT_DAILY, unitAmount: "50.00" });
  const discount = line({ kind: "ADJUSTMENT", adjustmentOfChargeId: first.id, unitAmount: "60.00", totalAmount: "-60.00" });
  const term = buildChargeTermItems(input([first, second, discount]));
  assert.equal(term.total, "50.00");
  assert.deepEqual(term.items.map(({ quantity, total }) => [quantity, total]), [["1.00", "50.00"]]);
  assert.equal(discount.totalAmount, "-60.00");

  const settled = { ...first, settledAt: at(40) };
  const historical = buildChargeTermItems(input([settled, second, discount]));
  assert.equal(historical.total, "40.00", "o desconto que compôs pagamento anterior permanece no retrato");
});

test("T-F2c-06: observação dos itens, unida por ' / ', na ordem das linhas e depois por data", () => {
  const lines = baseLedger();
  const [removal, day1, , day3, km] = lines as [ProcessCharge, ProcessCharge, ProcessCharge, ProcessCharge, ProcessCharge, ProcessCharge];
  const reversedLine = line({ id: "30000000-0000-4000-8000-000000000401", kind: "ADDITIONAL", serviceCatalogId: CAT_HOUR, billingMode: "HOURLY", unitAmount: "8.00", totalAmount: "8.00", createdAt: at(7) });
  const reversal = line({ id: "30000000-0000-4000-8000-000000000402", kind: "ADJUSTMENT", adjustmentOfChargeId: reversedLine.id, unitAmount: "8.00", totalAmount: "-8.00", createdAt: at(8) });
  const kmAdjust = line({ id: "30000000-0000-4000-8000-000000000403", kind: "ADJUSTMENT", adjustmentOfChargeId: km.id, unitAmount: "1.00", totalAmount: "-1.00", createdAt: at(9) });
  const comment = (id: string, chargeId: string | null, body: string, minute: number) => ({ id, chargeId, body, createdAt: at(minute) });
  const comments = [
    comment("40000000-0000-4000-8000-000000000001", day3.id, "Diária confirmada", 50),
    comment("40000000-0000-4000-8000-000000000002", removal.id, "  Remoção com guincho pesado  ", 60),
    comment("40000000-0000-4000-8000-000000000003", removal.id, "Remoção agendada", 55),
    comment("40000000-0000-4000-8000-000000000004", kmAdjust.id, "Desconto de 1 km", 45),
    comment("40000000-0000-4000-8000-000000000005", day1.id, "   ", 46),
    comment("40000000-0000-4000-8000-000000000006", null, "Observação geral do processo", 10),
    comment("40000000-0000-4000-8000-000000000007", reversedLine.id, "Hora estornada", 47),
    comment("40000000-0000-4000-8000-000000000008", reversal.id, "Estorno da hora", 48),
  ];
  const result = buildChargeTermItems(input([...lines, reversedLine, reversal, kmAdjust], { comments }));
  assert.equal(result.observation, "Remoção agendada / Remoção com guincho pesado / Diária confirmada / Desconto de 1 km");
  assert.equal(buildChargeTermItems(input(lines)).observation, "");
  assert.equal(buildChargeTermItems(input(lines, { comments: [comment("40000000-0000-4000-8000-000000000009", null, "Só do processo", 1)] })).observation, "");
});

test("T-F2c-07: o leitor não cruza organizações", async () => {
  const ORG_A = "00000000-0000-4000-8000-000000000001";
  const ORG_B = "00000000-0000-4000-8000-000000000002";
  const [{ getMemoryImpoundRepositoryForTests, resetImpoundRuntimeForTests }, { getMemoryChargeRepositoryForTests, resetChargeRuntimeForTests }, { createDefaultChargeCommentsService, resetChargeCommentsForTests }, { getMemoryServiceCatalogRepositoryForTests, resetServiceCatalogRuntimeForTests }] = await Promise.all([
    import("../src/modules/impound/impound.service.js"),
    import("../src/modules/charging/charge.service.js"),
    import("../src/modules/charging/charge.comments.js"),
    import("../src/modules/service-catalog/service-catalog.service.js"),
  ]);
  resetImpoundRuntimeForTests();
  resetChargeRuntimeForTests();
  resetChargeCommentsForTests();
  resetServiceCatalogRuntimeForTests();
  const impound = getMemoryImpoundRepositoryForTests();
  const charges = getMemoryChargeRepositoryForTests();
  const catalog = getMemoryServiceCatalogRepositoryForTests();
  const comments = await createDefaultChargeCommentsService();
  async function seed(tenantId: string, tag: string) {
    const process = await impound.createProcess({ tenantId, profileId: crypto.randomUUID(), vehicleUnidentified: false, vehiclePlate: `PLACA_${tag}`, originAuthority: "Autoridade", openingEvent: { type: "STATUS_CHANGE", payload: { from: null, to: "IN_REMOVAL", reason: null }, occurredAt: at(0) } });
    const item = await catalog.create({ tenantId, name: `ITEM_${tag}_ONLY`, requiresDestination: false, status: "active", quantityCap: 5 });
    const charge = await charges.createChargeWithItem({ tenantId, processId: process.id, kind: "ADDITIONAL", serviceCatalogId: item.id, billingMode: "UNIT", informedQuantity: "2.00", franchise: null, itemCap: 5, unitAmount: tag === "B" ? "777.77" : "11.00", currency: "BRL", description: `DESC_${tag}_ONLY`, occurredAt: at(1) });
    await comments.create({ tenantId, userId: crypto.randomUUID(), roles: ["manager"], permissions: ["charging:create"] }, process.id, { body: `OBS_${tag}_ONLY`, chargeId: charge.id });
    return process.id;
  }
  const processA = await seed(ORG_A, "A");
  const processB = await seed(ORG_B, "B");
  const reader = createMemoryChargeTermItemsReader();
  const now = at(59);

  const cross = await reader(ORG_A, processB, now);
  const crossText = JSON.stringify(cross ?? null);
  for (const sentinel of ["ITEM_B_ONLY", "DESC_B_ONLY", "OBS_B_ONLY", "777.77", "1555.54"]) assert.equal(crossText.includes(sentinel), false, sentinel);
  assert.equal(cross, undefined);

  const own = await reader(ORG_B, processB, now);
  assert.ok(own);
  assert.equal(own.items[0]!.name, "ITEM_B_ONLY");
  assert.equal(own.items[0]!.unitAmount, "777.77");
  assert.equal(own.total, "1555.54");
  assert.equal(own.observation, "OBS_B_ONLY");
  const ownA = await reader(ORG_A, processA, now);
  assert.equal(ownA?.items[0]!.name, "ITEM_A_ONLY");
});

test("T-F2c-10: colunas condicionais — teto como dado e período só com mais de uma diária", () => {
  const single = buildChargeTermItems(input(baseLedger(), { dailyItemCap: 30 }));
  assert.deepEqual(single.items.map((item) => item.maxQuantity), [null, "30.00", "10.00", null]);
  assert.equal(single.showPeriod, false);
  assert.deepEqual(single.items.map((item) => item.periodText), ["", "02/01/2026 a 04/01/2026", "", ""]);
  assert.equal(buildChargeTermItems(input(baseLedger(), { dailyItemCap: 0 })).items[1]!.maxQuantity, null);

  const split = buildChargeTermItems(input([
    ...baseLedger(),
    line({ kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", periodSeq: 4, refDate: "2026-01-05", unitAmount: "45.00", createdAt: at(20) }),
    line({ kind: "DAILY", serviceCatalogId: CAT_DAILY, billingMode: "DAILY", periodSeq: 5, refDate: "2026-01-06", unitAmount: "45.00", createdAt: at(21) }),
  ]));
  assert.equal(split.showPeriod, true);
  assert.deepEqual(split.items.filter((item) => item.billingModeLabel === "Diária").map((item) => [item.quantity, item.unitAmount, item.periodText]), [
    ["3.00", "40.00", "02/01/2026 a 04/01/2026"],
    ["2.00", "45.00", "05/01/2026 a 06/01/2026"],
  ]);
});

// P-F2c-3 = A (D-DONO-0612-RESPOSTAS-TARDE): "Quant.Max." segue a sequência executada pelo velho
// (services/listaItensDebitos.php:320-326): reduz a quantidade pelo teto e SÓ DEPOIS compara teto < quantidade.
// Esta função é a transcrição dessa sequência, a referência de onde saem os esperados; nada aqui vem do ERP.
function legacyShowMax(quant: number, qntMax: number, qntJaLancado: number): boolean {
  let q = quant;
  if (q + qntJaLancado > qntMax && qntMax !== 0) q = qntMax - qntJaLancado;
  return qntMax !== 0 && Math.trunc(qntMax) < Math.trunc(q);
}

test("T-F2c-14: Quant.Max. igual ao velho (compara depois da redução) e dinheiro intacto", () => {
  const cases = [
    { label: "15/10/0", launches: [15], cap: 10 },
    { label: "teto zero", launches: [15], cap: 0 },
    { label: "sem corte", launches: [5], cap: 10 },
    { label: "já lançado positivo", launches: [5, 8], cap: 10 },
  ];
  for (const scenario of cases) {
    const catalog = new Map([[CAT_KM, { name: "Quilometragem extra", quantityCap: scenario.cap }]]);
    const lines: ProcessCharge[] = [];
    let expected = false;
    let already = 0;
    for (const [index, informed] of scenario.launches.entries()) {
      // O ERP grava a linha com os seus próprios termos (applyItemTerms, R-1 a R-3); a projeção não recalcula nada.
      const terms = applyItemTerms({ billingMode: "DISTANCE", informedQuantity: `${informed}.00`, franchise: null, itemCap: scenario.cap, unitAmount: "4.00", capBase: capBaseFor(lines, CAT_KM) });
      lines.push(line({ kind: "ADDITIONAL", serviceCatalogId: CAT_KM, billingMode: "DISTANCE", informedQuantity: `${informed}.00`, quantity: terms.chargedQuantity, capApplied: terms.capApplied, unitAmount: "4.00", totalAmount: terms.totalAmount, createdAt: at(index + 1) }));
      expected = expected || legacyShowMax(informed, scenario.cap, already);
      already += Math.trunc(toHundredths(terms.chargedQuantity) / 100);
    }
    const before = JSON.stringify(lines);
    const result = buildChargeTermItems(input(lines, { catalog }));
    assert.equal(result.showMaxQuantity, expected, scenario.label);
    assert.equal(cents(result.total), ledgerCents(lines), scenario.label);
    assert.equal(JSON.stringify(lines), before, `${scenario.label}: o livro não muda`);
  }
  assert.equal(legacyShowMax(15, 10, 0), false, "o exemplo da pergunta: 15 reduzido a 10; 10 < 10 é falso");
});
