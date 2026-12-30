// D-DONO-3012-CARGA-FINANCEIRA-ESPERA: cada conta do sistema antigo termina em um destino só (obrigação, histórico
// ou lista de conferência) e a soma fecha. Todos os dados daqui são sintéticos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  applyLegacyM04Finance, prepareM04Archive, prepareM04Money, reconcileM04AccountDestinations,
  type M04ArchivePlan, type M04SourceProof,
} from "../src/modules/legacy-import/importers/m04.import.js";
import { compileLegacyM04ColumnPlan, legacyM04RowOrigin } from "../src/modules/legacy-import/importers/m04.js";
import { reconcileM04Report } from "../src/modules/legacy-import/reconciliation.engine.js";

const inventory = readFileSync(new URL("../docs/migracao-legado/inventario-esquema-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => {
    const [itemId, , origin, description, , usage] = line.split(";");
    return { itemId: itemId!, origin: origin!, description: description!, usage: usage! };
  });
const entries = readFileSync(new URL("../docs/migracao-legado/entradas-saidas-m04.csv", import.meta.url), "utf8")
  .trimEnd().split(/\r?\n/).slice(1).map((line) => ({ id: line.split(";")[0]!, description: line.split(";")[3]! }));
const plan = compileLegacyM04ColumnPlan(inventory);
const TESTE = "Pagamento Pendente de teste";
type Row = Record<string, string | null>;
const conta = (ct_id: string, change: Row = {}): Row => ({
  ct_id, ct_receber_pagar: "R", ct_docto: "p-1", ct_cliente_forn: "7", ct_banco: "3", ct_emissao: "2026-01-05",
  ct_vencto: "2026-01-20", ct_valor: "100.00", ct_pagto: null, ct_valorpago: null, ct_taxa: null, ct_quitado: "N",
  ct_baixado_por: null, ct_canc: "N", ct_apagado: "N", ct_status_nome: null, ...change,
});
const PAGA: Row = { ct_quitado: "S", ct_pagto: "2026-02-03", ct_valorpago: "100.00", ct_baixado_por: "42" };
const provaDe = (row: Row): M04SourceProof => ({
  accountState: { state: "open", isTest: false }, accountProducer: { table: "bancos", sourceKey: "3" },
  ...(row.ct_quitado === "S" && { settlementProof: {
    paymentMethod: "pix" as const, ...(row.ct_baixado_por && { author: { table: "usuarios", sourceKey: row.ct_baixado_por } }),
  } }),
});
const decide = (change: Row, proof?: M04SourceProof) => {
  const row = conta("1", change);
  return prepareM04Money(plan, { table: "contas", sourceKey: "1" }, row, proof ?? provaDe(row));
};
const HISTORICO = { kind: "history", sourceKey: "1" };
const espera = (motive: string) => ({ kind: "hold", sourceKey: "1", motive });

function carga(rows: readonly Row[], prove: (row: Row) => M04SourceProof | null = provaDe) {
  const tables = [...new Set(plan.map(({ table }) => table))];
  const input = {
    financialMoney: true, inventory,
    rows: Object.fromEntries(tables.map((table) => [table, table === "contas" ? rows.map((row) => ({ sourceKey: row.ct_id!, row })) : []])),
    manifest: Object.fromEntries(tables.map((table) => [table, table === "contas" ? rows.length : 0])),
  } as const;
  const prepared = prepareM04Archive("org", "legacy", {
    sourceSnapshot: "s", extractorVersion: "1", transformerVersion: "1", dictionaryVersion: "1", scope: "finance",
  }, input, ({ row }) => prove(row as Row));
  return { sourceSystem: "legacy", rows: input.rows, prepared };
}

test("regra 1: a marca de cancelada ou apagada basta, com ou sem prova, e vence qualquer outra regra", () => {
  for (const mark of [{ ct_canc: "S" }, { ct_apagado: "S" }, { ct_apagado: " s " }] as Row[]) {
    for (const change of [{}, PAGA, { ct_banco: null }, { ct_valor: "0.00" }, { ct_valor: "x" }, { ...PAGA, ct_valorpago: "100.01" }] as Row[]) {
      assert.deepEqual(decide({ ...change, ...mark }), HISTORICO, JSON.stringify({ ...change, ...mark }));
      assert.deepEqual(decide({ ...change, ...mark }, {}), HISTORICO);
    }
  }
  assert.equal(decide({ ct_canc: "N", ct_apagado: null }).kind, "ready");
  assert.deepEqual(decide({}, {}), espera("status_desconhecido"), "sem marca nenhuma, a situação continua a pedir prova");
});

test("regra 2: sem banco, só a quitada e a aberta de teste vão ao histórico; as outras vão à lista", () => {
  for (const ct_banco of [null, "", "  "]) {
    assert.deepEqual(decide({ ...PAGA, ct_banco }), HISTORICO);
    assert.deepEqual(decide({ ct_banco, ct_status_nome: TESTE }), HISTORICO);
    assert.deepEqual(decide({ ct_banco, ct_status_nome: ` ${TESTE.toUpperCase()} ` }, {}), HISTORICO);
    assert.deepEqual(decide({ ct_banco }), espera("par_incompleto"));
    assert.deepEqual(decide({ ct_banco }, {}), espera("par_incompleto"));
    assert.deepEqual(decide({ ct_banco, ct_status_nome: "Pagamento Pendente" }), espera("par_incompleto"));
  }
  assert.deepEqual(decide({ ...PAGA, ct_banco: null, ct_valor: "0.00" }), HISTORICO, "a regra 2 vem antes do valor inválido");
  assert.equal(decide({ ct_status_nome: TESTE }).kind, "ready", "com banco, o nome da situação não decide nada");
});

test("regra 3: valor inválido, banco a confirmar e pagamento acima do valor esperam com o motivo", () => {
  assert.deepEqual(decide({ ct_valor: "0.00" }), espera("valor_invalido"));
  assert.deepEqual(decide({ ct_banco: "9" }), espera("conta_bancaria_a_confirmar"));
  assert.deepEqual(decide({ ...PAGA, ct_valorpago: "100.01" }), { kind: "hold", motive: "sobrepagamento" });
  assert.deepEqual(decide({ ...PAGA, ct_baixado_por: null, ct_valorpago: "100.01" }), { kind: "hold", motive: "sobrepagamento" }, "a regra 3 vem antes da 4");
});

test("regra 4: a paga sem autor entra paga e sem autor; autor escrito e não comprovado continua na lista", () => {
  for (const ct_baixado_por of [null, "", "  "]) {
    const money = decide({ ...PAGA, ct_baixado_por }, { ...provaDe({}), settlementProof: { paymentMethod: "pix" } });
    assert.ok(money.kind === "ready", money.kind);
    assert.deepEqual(money.settlement, { paidOn: "2026-02-03", cents: 10000n, paymentMethod: "pix" });
  }
  const semForma = provaDe({});
  const comProva = (author?: string): M04SourceProof => ({ ...semForma, settlementProof: {
    paymentMethod: "pix", ...(author && { author: { table: "usuarios", sourceKey: author } }) } });
  assert.deepEqual(decide({ ...PAGA, ct_baixado_por: null }, semForma), { kind: "hold", motive: "forma_pagamento_a_confirmar" });
  const semAutor = { kind: "hold", motive: "autor_baixa_ausente" };
  for (const proof of [semForma, comProva(), comProva("43")]) assert.deepEqual(decide(PAGA, proof), semAutor);
  assert.deepEqual(decide({ ...PAGA, ct_baixado_por: null }, comProva("42")), semAutor, "a prova não empresta autor à linha que não tem");
});

test("regra 4: o pagamento gravado fica sem autor, a repetição não duplica e o operador da carga não assume a baixa", async () => {
  const { createDefaultFinancialUnitOfWork } = await import("../src/modules/financial-uow/financial-uow.js");
  const { seedMemoryTitleAccount } = await import("./financial-title-account-fixture.js");
  const tenantId = randomUUID();
  const facts = {
    tenantId, origin: legacyM04RowOrigin("contas", "1", "legacy"), actorUserId: randomUUID(), sourceSnapshot: "s", transformerVersion: "1",
    projection: { direction: "receivable" as const, cents: 10000n, accountSourceKey: "3", partySourceKey: "7", issueDate: "2026-01-05", dueDate: "2026-01-20" },
    account: { id: await seedMemoryTitleAccount(tenantId), currency: "BRL" }, party: { id: randomUUID(), name: "Contraparte sintética" },
    settlement: { cents: 10000n, paidOn: "2026-02-03", paymentMethod: "pix" as const },
  };
  const uow = await createDefaultFinancialUnitOfWork();
  const done = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, facts, undefined));
  assert.ok(done.kind === "applied" && "entryId" in done, JSON.stringify(done));
  const again = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, { ...facts, actorUserId: randomUUID() }, done.titleId, done.entryId));
  assert.deepEqual(again, { kind: "replayed", titleId: done.titleId, entryId: done.entryId });
  const other = await uow.run(tenantId, (ctx) => applyLegacyM04Finance(ctx, {
    ...facts, settlement: { ...facts.settlement, historicalAuthorId: randomUUID() },
  }, done.titleId, done.entryId));
  assert.deepEqual(other, { kind: "hold", motive: "caixa_ja_efetivado" });
  await uow.run(tenantId, async (ctx) => {
    const entry = await ctx.entries.findById(tenantId, done.entryId!);
    assert.deepEqual([entry?.amount, entry?.createdBy ?? null, entry?.updatedBy ?? null], [100, null, null]);
    assert.equal((await ctx.titles.findById(tenantId, done.titleId))?.status, "paid");
  });
});

const TODAS = [
  conta("1"), conta("2", PAGA), conta("3", { ...PAGA, ct_baixado_por: null }),
  conta("4", { ct_apagado: "S", ct_valor: "7.01" }), conta("5", { ct_canc: "S", ct_banco: null, ct_emissao: null, ct_valor: "x" }),
  conta("6", { ...PAGA, ct_banco: null, ct_valor: "5.05" }), conta("7", { ct_banco: null, ct_status_nome: TESTE }),
  conta("8", { ct_banco: null, ct_valor: "3.33" }), conta("9", { ct_valor: "-1.00" }), conta("10", { ct_banco: "9" }),
  conta("11", { ...PAGA, ct_valorpago: "100.01" }), conta("12", { ct_valor: null }),
];

test("cada conta tem um destino só, a soma fecha em quantidade e centavos, e a lista diz o motivo", () => {
  const input = carga(TODAS);
  const result = reconcileM04AccountDestinations(input);
  assert.deepEqual(result.totals, {
    source: { count: 12, cents: "61439", withoutValue: 2 },
    obligation: { count: 3, cents: "30000", withoutValue: 0 },
    history: { count: 4, cents: "11206", withoutValue: 1 },
    review: { count: 5, cents: "20233", withoutValue: 1 },
  });
  assert.equal(result.balanced, true);
  assert.deepEqual(result.review, [
    { sourceKey: "8", cents: "333", motives: ["par_incompleto"] },
    { sourceKey: "9", cents: "-100", motives: ["valor_invalido"] },
    { sourceKey: "10", cents: "10000", motives: ["conta_bancaria_a_confirmar"] },
    { sourceKey: "11", cents: "10000", motives: ["sobrepagamento"] },
    { sourceKey: "12", cents: null, motives: ["valor_invalido"] },
  ]);
  // A conta do histórico sem valor legível não some na contagem: a chave sai à parte, sem entrar na lista nem parar a carga.
  assert.deepEqual(result.historyWithoutValue, ["5"]);
  for (const { origin, money, issues } of input.prepared.units.flat()) {
    if (money?.kind === "history") assert.deepEqual(issues, [], `a conta ${origin.sourceKey} do histórico não deixa pendência`);
  }
});

test("a chave da conta do histórico sem valor sai em ordem, com o valor vazio ou ilegível, antes e depois de gravar", () => {
  const input = carga([
    conta("10", { ct_canc: "S", ct_valor: "R$ x" }), conta("9", { ct_apagado: "S", ct_valor: null }), conta("8", { ...PAGA, ct_banco: null, ct_valor: "" }),
    conta("7", { ct_apagado: "S", ct_valor: "0.00" }), conta("6", { ct_valor: null }), conta("5"),
  ]);
  const archive = input.prepared.units.flat().map(({ origin, record, money }) => ({
    ...origin, payload: record.payload as Row, retentionReasons: money?.kind === "hold" ? [money.motive] : [],
  }));
  for (const result of [reconcileM04AccountDestinations(input), reconcileM04AccountDestinations(input, archive)]) {
    assert.deepEqual([result.balanced, result.totals.history.withoutValue, result.historyWithoutValue], [true, 3, ["8", "9", "10"]]);
    assert.deepEqual(result.review.map(({ sourceKey }) => sourceKey), ["6"]);
  }
});

test("apagada com conteúdo num campo que devia estar vazio aparece só na lista, e nunca como dívida", () => {
  const { totals, review, balanced } = reconcileM04AccountDestinations(carga([conta("1", { ct_apagado: "S", ct_json: "{}" })]));
  assert.deepEqual([balanced, totals.history.count, totals.obligation.count, review], [true, 0, 0,
    [{ sourceKey: "1", cents: "10000", motives: ["campo_estrutural_preenchido"] }]]);
});

test("a lista segue o que o banco segurou de verdade, e conta sem registro no acervo não fecha", () => {
  const input = carga(TODAS);
  const planned = new Map(reconcileM04AccountDestinations(input).review.map(({ sourceKey, motives }) => [sourceKey, motives]));
  const archive = input.prepared.units.flat().map(({ origin, record }) => ({
    ...origin, payload: record.payload as Row, retentionReasons: origin.sourceKey === "1" ? ["periodo_fechado"] : [...planned.get(origin.sourceKey) ?? []],
  }));
  const after = reconcileM04AccountDestinations(input, archive);
  assert.equal(after.balanced, true);
  assert.equal(after.totals.obligation.count, 2);
  assert.deepEqual(after.review[0], { sourceKey: "1", cents: "10000", motives: ["periodo_fechado"] });
  assert.equal(reconcileM04AccountDestinations(input, archive.slice(1)).balanced, false);
  assert.equal(reconcileM04AccountDestinations(input, archive.map((row) =>
    row.sourceKey === "4" ? { ...row, payload: { ...row.payload, ct_valor: "7.02" } } : row)).balanced, false, "um centavo já não fecha");
  const closed = reconcileM04AccountDestinations(input, archive.map((row) => ({ ...row, openRetentionReasons: [] })));
  assert.equal(closed.review.length, 5, "fechar a pendência à mão não transforma a conta em dívida nem em histórico");
});

test("soma que não fecha para a carga antes de gravar, e bloqueia o relatório", () => {
  // Uma linha que muda de valor entre a leitura e o acervo: a carga para em vez de escolher um dos dois.
  let cents = 0;
  const unstable = Object.defineProperty(conta("1"), "ct_valor", { enumerable: true, get: () => `10.${String(cents += 1).padStart(2, "0")}` });
  assert.throws(() => carga([unstable]), /legacy_m04_account_destination_unbalanced/);
  const input = carga(TODAS);
  const [first, ...others] = input.prepared.units;
  const cut = (units: M04ArchivePlan["units"]) => reconcileM04AccountDestinations({ ...input, prepared: { ...input.prepared, units } });
  assert.equal(cut(others).balanced, false);
  assert.equal(cut([first!, first!, ...others.slice(1)]).balanced, false, "uma repetida no lugar de outra não fecha");
  const blank = carga([{ ...conta("1"), ct_id: "" }, { ...conta("2"), ct_id: "" }]);
  const [unit] = blank.prepared.units;
  assert.equal(reconcileM04AccountDestinations(blank).balanced, true);
  assert.equal(reconcileM04AccountDestinations({ ...blank, prepared: { units: [unit!, unit!] } }).balanced, false, "sem chave na origem, a repetida também não fecha");
  const empty = { inventory, entries, source: [], target: [], money: { source: [], target: [] } };
  const BLOCKER = "M04_ACCOUNT_DESTINATION_UNBALANCED";
  const open = reconcileM04Report({ ...empty, accounts: cut(others) });
  assert.deepEqual([open.money.status, (open.money.blockers as string[]).includes(BLOCKER)], ["blocked", true]);
  const closed = reconcileM04Report({ ...empty, accounts: cut(input.prepared.units) });
  assert.deepEqual("accounts" in closed.money && closed.money.accounts, reconcileM04AccountDestinations(input));
  assert.equal((closed.money.blockers as string[]).includes(BLOCKER), false);
  assert.notEqual(closed.money.integritySha256, reconcileM04Report(empty).money.integritySha256);
  const listed = reconcileM04AccountDestinations(input);
  const otherList = reconcileM04Report({ ...empty, accounts: { ...listed, review: listed.review.slice(1) } });
  assert.notEqual(closed.money.integritySha256, otherList.money.integritySha256, "o selo cobre a lista");
  const otherKeys = reconcileM04Report({ ...empty, accounts: { ...listed, historyWithoutValue: [] } });
  assert.notEqual(closed.money.integritySha256, otherKeys.money.integritySha256, "o selo cobre as chaves sem valor");
});
