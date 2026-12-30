// clcorte-2812 — quem monta a evidência do portão: as células do extrato e dos complementos saem da leitura do legado,
// antes de conciliar; o resumo da carga e o selo saem do relatório gravado. O portão real decide no fim.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { runFinancialEvidence } from "../scripts/legacy-import/financial-evidence.js";
import { assembleFinancialEvidence, composeEvidenceSnapshot } from "../src/modules/legacy-import/financial-evidence.js";
import { evaluateFinancialCutover } from "../src/modules/legacy-import/financial-cutover-gate.js";
import type { FinancialCutoverEvidence } from "../src/modules/legacy-import/financial-cutover.types.js";
import { toLegacyM10ReconciliationSnapshot, transformLegacyM10PaymentsFiscal } from "../src/modules/legacy-import/importers/m10.import.js";
import { reconcileLegacySnapshot } from "../src/modules/legacy-import/reconciliation.engine.js";
import type { LegacyReconciliationSnapshot } from "../src/modules/legacy-import/reconciliation.types.js";
import { unreadableAfterOpening } from "../src/modules/legacy-import/rollback-readability.js";
import { acceptEveryDifference, CUTOVER_CONTEXT, cutoverEvidence, cutoverEvidenceFor, withMoney } from "./helpers/m04-financial-cutover-evidence.js";

const BATCH = "8f8f8f8f-1111-4111-8111-111111111111";
const RESULT = "m13_07.result.2026-11.org.revenue.total";
const payment = (id: string, paid: string, over: Record<string, unknown> = {}) => ({
  pag_id: id, pag_processo: `proc-${id}`, pag_conta: "conta-1", pag_mes: "2026-11", pag_beneficiario: "ben",
  pag_calculado: paid, pag_cobrado: paid, pag_pago: paid, pag_liquido: paid, pag_estornado: "0.00", pag_saldo: "0.00", pag_data: "2026-11-10", ...over,
});
const refund = (id: string, process: string, value: string) => ({
  est_id: id, est_processo: process, est_conta: "conta-1", est_mes: "2026-11", est_beneficiario: "ben", est_valor: value, est_data: "2026-11-12",
});
const legacy = () => ({ payments: [payment("1", "100.00"), payment("2", "250.50")], stornos: [refund("9", "proc-3", "30.00")] });

/** Carga fictícia pelo importador do produto, com o extrato por grupo e um complemento, ainda sem células. */
function loaded(rows = legacy()): LegacyReconciliationSnapshot {
  const snapshot = toLegacyM10ReconciliationSnapshot(BATCH, transformLegacyM10PaymentsFiscal(rows));
  const facts = snapshot.money.map(({ settlementKey, group, target }) => ({
    ...group, obligationKey: `o-${group.process}`, settlementKey, currency: "BRL", state: "paid", amounts: { ...target },
  }));
  snapshot.parity.push({ reportCode: RESULT, sourceCents: "35050", targetCents: "35050" });
  return { ...snapshot, m03Money: { source: facts, target: structuredClone(facts) } };
}
const compositions = (snapshot: LegacyReconciliationSnapshot, field = "paid"): FinancialCutoverEvidence["parityCompositions"] => [{
  reportCode: RESULT,
  contributions: snapshot.money.slice(0, 2).map(({ group: { beneficiary, ...group } }) =>
    ({ ...group, beneficiaryRef: beneficiary, recordClass: "historical" as const, field: field as "paid", differenceCents: "0" })),
}];
const compose = (snapshot = loaded(), rows = legacy(), of = compositions(snapshot)) => composeEvidenceSnapshot(snapshot, rows, of);
const reasons = (result: ReturnType<typeof compose>) => result.missing.map(({ area, reason }) => `${area}:${reason}`);

test("as células do extrato e do complemento saem das linhas do legado, e a volta passa a reler os dois", () => {
  const snapshot = loaded();
  const before = structuredClone(snapshot);
  assert.deepEqual([...unreadableAfterOpening(reconcileLegacySnapshot(snapshot))].sort(), ["money.m03", `parity:${RESULT}`]);
  const result = compose(snapshot);
  assert.deepEqual(result.missing, []);
  assert.deepEqual([...new Set(result.snapshot.money.map(({ recordClass }) => recordClass))], ["historical"], "a classe do importador não existe no portão");
  assert.deepEqual(snapshot, before, "o retrato recebido não muda");
  assert.deepEqual(unreadableAfterOpening(reconcileLegacySnapshot(result.snapshot)), []);
  const cell = (sourceColumn: string, sourceKey: string, sourceTable = "m10_pagamentos") => ({ sourceTable, sourceColumn, sourceKey });
  assert.deepEqual(result.snapshot.parity[0]!.cells, [cell("pag_pago", "1"), cell("pag_pago", "2")]);
  const [first, , third] = result.snapshot.m03Money!.target;
  assert.deepEqual(first!.cells, {
    calculated: [cell("pag_calculado", "1")], charged: [cell("pag_cobrado", "1")], paid: [cell("pag_pago", "1")],
    refunded: [cell("pag_estornado", "1")], net: [cell("pag_liquido", "1")], balance: [cell("pag_saldo", "1")],
  });
  assert.deepEqual(third!.cells, { calculated: [], charged: [], paid: [], refunded: [cell("est_valor", "9", "m10_estornos")], net: [], balance: [] });
  assert.equal(result.snapshot.m03Money!.source.some((fact) => fact.cells), false);
});

test("o que não fecha centavo a centavo fica sem célula e vira linha com o motivo", () => {
  const cent = loaded();
  cent.m03Money!.target[0]!.amounts.paidCents = "10001";
  const other = loaded();
  Object.assign(other.m03Money!.target[1]!, { currency: "USD" });
  const twice = loaded();
  (twice.m03Money!.target as unknown[]).push({ ...twice.m03Money!.target[0]!, obligationKey: "outra" });
  const outside = loaded();
  outside.tables.find(({ sourceTable }) => sourceTable === "m10_pagamentos")!.preservedKeys.splice(0, 1);
  const clash = { ...legacy(), payments: [...legacy().payments, payment("7", "1.00", { pag_processo: "proc-1" })] };
  const complement = loaded();
  complement.parity[0]!.targetCents = "35051";
  const cases: [string, ReturnType<typeof compose>, string[]][] = [
    ["um centavo", compose(cent), ["statement:cells_amount_mismatch"]],
    ["outra moeda", compose(other), ["statement:cells_currency_unknown"]],
    ["dois fatos no mesmo grupo", compose(twice), ["statement:cells_group_ambiguous", "statement:cells_group_ambiguous"]],
    ["linha que a carga não guardou", compose(outside), ["statement:cells_row_not_loaded", "reports:cells_row_not_loaded"]],
    ["duas linhas diferentes no grupo", compose(loaded(), clash), ["statement:cells_rows_conflict", "reports:cells_rows_conflict"]],
    ["grupo sem linha", compose(loaded(), { ...legacy(), payments: [payment("1", "100.00")] }), ["statement:cells_row_missing", "reports:cells_row_missing"]],
    ["complemento que não soma", compose(complement), ["reports:cells_amount_mismatch"]],
    ["complemento sem composição", compose(loaded(), legacy(), []), ["reports:composition_missing"]],
  ];
  for (const [name, result, expected] of cases) {
    assert.deepEqual(reasons(result), expected, name);
    assert.ok(unreadableAfterOpening(reconcileLegacySnapshot(result.snapshot)).length > 0, name);
  }
});

test("linha repetida igual conta uma vez, como no motor; célula já informada fica como veio", () => {
  const rows = { ...legacy(), payments: [...legacy().payments, payment("8", "100.00", { pag_processo: "proc-1" })] };
  const repeated = compose(loaded(rows), rows, compositions(loaded()));
  assert.deepEqual(repeated.missing, []);
  assert.deepEqual(repeated.snapshot.parity[0]!.cells!.map(({ sourceKey }) => sourceKey), ["1", "2"]);

  const given = loaded();
  const cells = [{ sourceTable: "conta_corrente", sourceColumn: "cc_saldo", sourceKey: "x" }];
  given.parity[0] = { ...given.parity[0]!, cells };
  const fact = given.m03Money!.target[0]!;
  const six = { calculated: cells, charged: cells, paid: cells, refunded: [], net: cells, balance: [] };
  Object.assign(fact, { cells: six });
  assert.deepEqual(compose(given).snapshot.parity[0]!.cells, cells);
  assert.deepEqual(compose(given).snapshot.m03Money!.target[0]!.cells, six);

  const held = loaded();
  const table = held.tables.find(({ sourceTable }) => sourceTable === "m10_pagamentos")!;
  table.heldKeys.push(...table.preservedKeys.splice(0, 1));
  assert.deepEqual(compose(held).missing, [], "linha em espera também está guardada no acervo");
});

const sha = "a".repeat(64);
/** O retrato conciliado, o relatório que a carga gravou e as seções que as pessoas preenchem. */
function saved() {
  const { snapshot } = compose();
  snapshot.media.push({ referenceKey: "foto-1", objectPresent: true, requiredForCutover: false });
  const report = JSON.parse(JSON.stringify(reconcileLegacySnapshot({ ...snapshot, carried: { media: { references: 1, objects: 1, sha256: sha } } })));
  const complete = cutoverEvidenceFor(snapshot);
  const { snapshot: _snapshot, reconciliationWitness: { batchId: _batch, integritySha256: _seal, ...witness }, ...sections } = complete;
  sections.parityCompositions = compositions(snapshot);
  return { snapshot, report, sections: { ...sections, reconciliationWitness: witness } };
}

test("a evidência leva a cópia do resumo e o selo do relatório gravado, e o portão real abre com ela", () => {
  const { snapshot, report, sections } = saved();
  const evidence = assembleFinancialEvidence(snapshot, report, sections);
  assert.deepEqual(evidence.snapshot.carried, report.counts.carried);
  assert.deepEqual([evidence.reconciliationWitness.batchId, evidence.reconciliationWitness.integritySha256], [BATCH, report.integritySha256]);
  assert.deepEqual(evaluateFinancialCutover(evidence, CUTOVER_CONTEXT).blockers, []);
});

/** Retrato, relatório e seções de um lucro: as duas vendas somam; o custo e o gasto fixo entram subtraindo. */
function profit(reportCode: string, cents: string, costs: readonly number[], negative: object = { negative: true }) {
  const rows = { payments: [...legacy().payments, payment("3", "100.00"), payment("4", "20.25")], stornos: [] };
  const plain = loaded(rows);
  plain.parity[0] = { reportCode, sourceCents: cents, targetCents: cents };
  const part = (index: number, sign: object = {}) => {
    const { beneficiary, ...group } = plain.money[index]!.group;
    return { ...group, beneficiaryRef: beneficiary, recordClass: "historical" as const, field: "paid" as const, differenceCents: "0", ...sign };
  };
  const of = [{ reportCode, contributions: [part(0), part(1), ...costs.map((index) => part(index, negative))] }] as FinancialCutoverEvidence["parityCompositions"];
  const { snapshot, missing } = compose(plain, rows, of);
  const { snapshot: _snapshot, reconciliationWitness: { batchId: _batch, integritySha256: _seal, ...witness }, ...sections } = cutoverEvidenceFor(snapshot);
  const report = JSON.parse(JSON.stringify(reconcileLegacySnapshot(snapshot)));
  return { snapshot, missing, report, sections: { ...sections, parityCompositions: of, reconciliationWitness: witness } };
}

// Relatório de resultados do legado: lucro bruto = vendas - custo; lucro líquido = vendas - custo - gastos fixos.
test("lucro bruto e lucro líquido fecham no portão real com o custo subtraindo, e a volta relê o sinal", () => {
  for (const [name, code, cents, costs] of [
    ["bruto", "m13_07.result.2026-11.org.gross_result", "25050", [2]],
    ["líquido", "m13_07.result.2026-11.org.net_result", "23025", [2, 3]],
  ] as const) {
    const { snapshot, missing, report, sections } = profit(code, cents, costs);
    assert.deepEqual(missing, [], name);
    assert.deepEqual(snapshot.parity[0]!.cells!.map(({ sourceKey, negative }) => [sourceKey, negative ?? false]),
      [["1", false], ["2", false], ...costs.map((index) => [String(index + 1), true])], name);
    const evidence = assembleFinancialEvidence(snapshot, report, sections);
    assert.deepEqual(evaluateFinancialCutover(evidence, CUTOVER_CONTEXT).blockers, [], name);
    assert.deepEqual(unreadableAfterOpening(reconcileLegacySnapshot(snapshot)), [], name);

    const flipped = structuredClone(evidence);
    for (const part of flipped.parityCompositions[0]!.contributions) delete (part as { negative?: true }).negative;
    assert.deepEqual(evaluateFinancialCutover(flipped, CUTOVER_CONTEXT).blockers, ["CUTOVER_PARITY"], `${name}: custo somando não fecha`);
    const sale = structuredClone(evidence);
    Object.assign(sale.parityCompositions[0]!.contributions[0]!, { negative: true });
    assert.deepEqual(evaluateFinancialCutover(sale, CUTOVER_CONTEXT).blockers, ["CUTOVER_PARITY"], `${name}: venda subtraindo não fecha`);
    assert.deepEqual(profit(code, cents, costs, {}).missing.map(({ reason }) => reason), ["cells_amount_mismatch"], name);
    assert.throws(() => assembleFinancialEvidence(snapshot, report, { ...sections,
      parityCompositions: [{ ...evidence.parityCompositions[0]!, contributions: [{ ...evidence.parityCompositions[0]!.contributions[0]!, negative: false as never }] }] }),
    { reason: "evidence_sections_invalid" }, "o sinal só tem uma escrita");
  }
});

test("a diferença aceita no custo segue com o sinal do próprio custo, mesmo quando ele entra subtraindo", () => {
  const evidence = cutoverEvidence(withMoney(
    { process: "venda", field: "paid", source: "35050", target: "35050" },
    { process: "custo", field: "paid", source: "10000", target: "9900" },
  ), acceptEveryDifference, (item) => {
    item.snapshot.parity = [{ reportCode: "m10_pagamentos.pag_pago", sourceCents: "25050", targetCents: "25150" }];
    Object.assign(item.parityCompositions[0]!.contributions[1]!, { negative: true });
  });
  const parity = (item: FinancialCutoverEvidence) => evaluateFinancialCutover(item, CUTOVER_CONTEXT).blockers.includes("CUTOVER_PARITY");
  assert.equal(evidence.parityCompositions[0]!.contributions[1]!.differenceCents, "100");
  assert.equal(parity(evidence), false);
  const inverted = structuredClone(evidence);
  inverted.parityCompositions[0]!.contributions[1]!.differenceCents = "-100";
  assert.equal(parity(inverted), true, "diferença invertida pelo sinal não vale");
  inverted.moneyAcceptances[0]!.differenceCents = "-100";
  assert.equal(parity(inverted), true, "aceite invertido também não");
});

test("sem o sinal, o selo do relatório é o de antes, byte a byte", () => {
  assert.equal(reconcileLegacySnapshot(compose().snapshot).integritySha256, "1e234996d5b6dbeec135edfd1a7a97f5a8cd67a80743d051fb1f179e61acee68");
});

test("relatório de outra conciliação, relatório alterado ou seção que falta não viram evidência", () => {
  const { snapshot, report, sections } = saved();
  const refuses = (reason: string, ...given: unknown[]) =>
    assert.throws(() => assembleFinancialEvidence(...(given as Parameters<typeof assembleFinancialEvidence>)), { reason });
  refuses("evidence_report_mismatch", loaded(), report, sections);
  refuses("evidence_report_mismatch", snapshot, { ...report, status: "blocked" }, sections);
  refuses("evidence_report_mismatch", snapshot, { ...report, counts: { ...report.counts, carried: undefined } }, sections);
  refuses("evidence_report_invalid", snapshot, {}, sections);
  refuses("evidence_geography_missing", { ...snapshot, geographicProjection: {} }, report, sections);
  const { holds: _holds, ...partial } = sections;
  refuses("evidence_sections_invalid", snapshot, report, partial);
});

test("o comando é seco por padrão, grava só com --record e não mostra chave privada", async () => {
  const { snapshot, report, sections } = saved();
  const files = { composicao: join(folder, "composicao.json"), montagem: join(folder, "montagem.json") };
  const plain = loaded();
  await writeFile(files.composicao, JSON.stringify({ snapshot: plain, legacy: legacy(), parityCompositions: compositions(plain) }));
  await writeFile(files.montagem, JSON.stringify({ snapshot, report, sections }));
  const names = await readdir(folder);
  const dry = await runFinancialEvidence(["compose", files.composicao]);
  assert.deepEqual(dry, { recorded: false, step: "compose", missing: {} });
  assert.deepEqual(await runFinancialEvidence(["assemble", files.montagem]), { recorded: false, step: "assemble", missing: {} });
  assert.deepEqual(await readdir(folder), names);

  const output = join(folder, "evidencia.json");
  assert.equal((await runFinancialEvidence(["--record", "assemble", files.montagem, output])).recorded, true);
  assert.deepEqual(evaluateFinancialCutover(JSON.parse(await readFile(output, "utf8")), CUTOVER_CONTEXT).blockers, []);
  await assert.rejects(runFinancialEvidence(["--record", "assemble", files.montagem, output]), /evidence_destination_exists/);
  await assert.rejects(runFinancialEvidence(["outra", files.montagem]), /evidence_usage/);
  await writeFile(files.composicao, JSON.stringify({ snapshot: plain, legacy: legacy(), parityCompositions: [] }));
  assert.deepEqual((await runFinancialEvidence(["compose", files.composicao])).missing, { reports: 1 });
  await writeFile(files.composicao, "{}");
  await assert.rejects(runFinancialEvidence(["compose", files.composicao]), /evidence_input_invalid/);
});

let folder = "";
before(async () => { folder = await mkdtemp(join(tmpdir(), "erp-evidencia-")); });
after(async () => { await rm(folder, { recursive: true, force: true }); });
