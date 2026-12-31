import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import { conferFinancialEvidence } from "../src/modules/legacy-import/financial-conference.js";
import { parseStrictJson } from "../src/modules/legacy-import/strict-json.js";
import { runFinancialConference } from "../scripts/legacy-import/financial-conference.js";
import { acceptEveryDifference, CUTOVER_CONTEXT, cutoverEvidence, withMoney } from "./helpers/m04-financial-cutover-evidence.js";

let folder = "";
before(async () => { folder = await mkdtemp(join(tmpdir(), "erp-conferencia-")); });
after(async () => { await rm(folder, { recursive: true, force: true }); });

const confer = (evidence: unknown) => conferFinancialEvidence(evidence, CUTOVER_CONTEXT);

test("chave repetida é recusada em qualquer profundidade; texto parecido com chave não engana o leitor", () => {
  for (const text of ['{"a":1,"a":2}', '{"x":[{"b":1,"\\u0062":2}]}', '{"a":{"c":1,"d":{"c":1}, "c":2}}']) {
    assert.throws(() => parseStrictJson(text), /json_duplicate_key/);
  }
  for (const text of ['{"a":"\\"a\\":1,{","b":["a","a",{"a":1},{"a":2}]}', '[]', '"a"', '{"a":{"a":{"a":null}}}']) {
    assert.deepEqual(parseStrictJson(text), JSON.parse(text));
  }
  assert.throws(() => parseStrictJson('{"a":'), /json_invalid/);
});

test("evidência completa e sem diferença só lista o registro de estrutura, já explicado", () => {
  const { report, lines } = confer(cutoverEvidence());
  assert.equal(report.overall, "ready");
  assert.deepEqual(lines.map(({ area, explained }) => [area, explained]), [["records", true]]);
});

test("pagamento repetido: igual conta uma vez, diferente fica sem explicação", () => {
  const repeat = (paidCents: string) => confer(cutoverEvidence((evidence) => {
    const copy = structuredClone(evidence.snapshot.money[0]!);
    copy.source.paidCents = paidCents;
    evidence.snapshot.money.push(copy);
  })).lines.filter((line) => line.area === "money").map((line) => line.explained);
  const paid = cutoverEvidence().snapshot.money[0]!.source.paidCents;
  assert.deepEqual(repeat(paid), [true]);
  assert.deepEqual(repeat(`${paid}1`), [false]);
});

test("diferença de dinheiro sem aceite vira linha com os dois lados e o motivo 'sem aceite'", () => {
  const { report, lines } = confer(cutoverEvidence(withMoney({ process: "p-1", field: "paid", source: "1000", target: "900" })));
  assert.equal(report.overall, "blocked");
  const line = lines.find((item) => item.area === "money" && item.field === "paid");
  assert.deepEqual([line?.source, line?.target, line?.difference, line?.explained], ["1000", "900", "100", false]);
  assert.match(line!.reason, /sem aceite/i);
});

test("diferenças que se anulam no total continuam aparecendo grupo a grupo", () => {
  const { lines } = confer(cutoverEvidence(withMoney(
    { process: "p-1", field: "paid", source: "1000", target: "900" },
    { process: "p-2", field: "paid", source: "900", target: "1000" },
  )));
  assert.deepEqual(lines.filter((item) => item.area === "money").map((item) => item.difference).sort(), ["-100", "100"]);
});

test("diferença aceita continua no relatório, com a justificativa do aceite", () => {
  const { lines } = confer(cutoverEvidence(withMoney({ process: "p-1", field: "paid", source: "1000", target: "900" }), acceptEveryDifference));
  const line = lines.find((item) => item.area === "money");
  assert.equal(line?.explained, true);
  assert.equal(line?.reason, "lançamento de origem confere com o retrato");
});

test("chave que sumiu, chave que sobrou, nota, foto, relatório e registro de teste viram linha", () => {
  const { lines } = confer(cutoverEvidence((evidence) => {
    const [table] = evidence.snapshot.tables;
    table!.sourceKeys.push("sumiu");
    table!.preservedKeys.push("sobrou");
    evidence.snapshot.fiscal.push({ documentKey: "nota-x", type: "NFSE", series: "1", status: "CONFIRMED", sourceCount: 1, targetCount: 0 });
    evidence.snapshot.media.push({ referenceKey: "foto-x", objectPresent: false, requiredForCutover: false });
    evidence.snapshot.parity.push({ reportCode: "rel-x", sourceCents: "5", targetCents: "3" });
    evidence.snapshot.money.push({ ...structuredClone(evidence.snapshot.money[0]!), settlementKey: "teste-x", recordClass: "test" });
  }));
  const found = (area: string, reference: string) => lines.some((item) => item.area === area && item.reference.includes(reference) && item.reason);
  assert.ok(found("records", "sumiu"));
  assert.ok(found("records", "sobrou"));
  assert.ok(found("fiscal", "nota-x"));
  assert.ok(found("media", "foto-x"));
  assert.ok(found("reports", "rel-x"));
  assert.ok(found("money", "teste-x"));
});

test("o que a volta não relê sai com o motivo e o formato aceito; o que é exigido no retrato só avisa", () => {
  const { report, lines } = confer(cutoverEvidence((evidence) => {
    for (const list of [evidence.snapshot.parity, evidence.parityCompositions]) list[0]!.reportCode = "rel-1";
    evidence.approvedInventory.parityReports = ["rel-1"];
    evidence.snapshot.media.push({ referenceKey: "foto-x", objectPresent: true, requiredForCutover: true });
    evidence.approvedInventory.mediaReferences = ["foto-x"];
  }));
  assert.deepEqual(report.blockers, ["ROLLBACK_UNREADABLE"]);
  const found = lines.filter((item) => item.area === "return");
  assert.deepEqual(found.map((item) => [item.reference, item.explained]), [["media", true], ["parity:rel-1", false]]);
  assert.match(found[0]!.reason, /decisão do dono.*volta depois de abrir.*pendente/);
  assert.match(found[1]!.reason, /portão não abre.*<tabela>\.<coluna>.*m10_pagamentos\.pag_pago.*conta_corrente\.cc_saldo/);
});

test("dinheiro do M03 confere nos dois sentidos e a moeda não se mistura", () => {
  const amounts = { calculatedCents: "0", chargedCents: "0", paidCents: "10", refundedCents: "0", netCents: "0", balanceCents: "0" };
  const fact = { obligationKey: "o1", settlementKey: "s1", currency: "BRL", process: "p", account: "c", month: "2026-11", beneficiary: "b", state: "paid", amounts };
  const { lines } = confer(cutoverEvidence((evidence) => {
    evidence.snapshot.m03Money = { source: [fact, { ...fact, settlementKey: "s2" }], target: [{ ...fact, currency: "USD" }, { ...fact, settlementKey: "s2", state: "open" }] };
  }));
  const m03 = lines.filter((item) => item.area === "statement");
  assert.deepEqual(m03.map((item) => [item.source, item.target]).sort(), [["0", "10"], ["10", "0"], ["10", "10"]].sort());
});

test("prova malformada bloqueia e diz qual seção falta, sem quebrar", () => {
  const { report, lines } = confer({ ...cutoverEvidence(), snapshot: undefined });
  assert.equal(report.overall, "blocked");
  assert.ok(lines.some((item) => item.area === "evidence" && item.reference === "snapshot"));
});

test("todo impedimento do portão aparece também como linha", () => {
  const { report, lines } = confer(cutoverEvidence((evidence) => { evidence.gatewayProbe.credentialRemoved = false; }));
  assert.ok(report.blockers.length > 0);
  for (const code of report.blockers) assert.ok(lines.some((item) => item.area === "gate" && item.reference === code), code);
});

test("o comando é seco por padrão, só grava com --record e nunca devolve chave privada na tela", async () => {
  const input = join(folder, "evidencia.json");
  await writeFile(input, JSON.stringify(cutoverEvidence(withMoney({ process: "p-segredo", field: "paid", source: "1000", target: "900" }))));
  const before = await readdir(folder);
  const dry = await runFinancialConference([input], CUTOVER_CONTEXT);
  assert.equal(dry.recorded, false);
  assert.equal(dry.report.overall, "blocked");
  assert.ok(dry.lines.money! > 0 && dry.unexplained > 0);
  assert.doesNotMatch(JSON.stringify(dry), /p-segredo/);
  assert.deepEqual(await readdir(folder), before);

  const output = join(folder, "relatorio.json");
  assert.equal((await runFinancialConference(["--record", input, output], CUTOVER_CONTEXT)).recorded, true);
  assert.match(await readFile(output, "utf8"), /p-segredo/);
  await assert.rejects(runFinancialConference(["--record", input, output], CUTOVER_CONTEXT), /evidence_destination_exists/);
});

test("o comando recusa arquivo com chave repetida antes de conferir", async () => {
  const input = join(folder, "repetida.json");
  await writeFile(input, JSON.stringify(cutoverEvidence()).replace("{", '{"mode":"final",'));
  await assert.rejects(runFinancialConference([input], CUTOVER_CONTEXT), /json_duplicate_key/);
});
