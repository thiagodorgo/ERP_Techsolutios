import assert from "node:assert/strict";
import test from "node:test";
import { buildConferenceEvidence, type ConferenceEvidenceSources } from "../src/modules/legacy-import/importers/m03-conference-evidence.js";

const sources = ["veiculos_itens", "contas", "conta_corrente", "documentos_fiscais"] as const;
const hash = "a".repeat(64);
function fixture(): ConferenceEvidenceSources {
  return {
    vehicles: [
      { ve_id: "1", ve_empresa: "1", ve_apagado: "N", ve_data_saida: null, ve_data_pagto: null },
      { ve_id: "2", ve_empresa: "1", ve_apagado: "S", ve_data_saida: null, ve_data_pagto: null },
      { ve_id: "3", ve_empresa: "1", ve_apagado: "N", ve_data_saida: "2026-01-01", ve_data_pagto: null },
    ],
    sources: sources.map((source) => ({ source, rows: [], completeness: { source, packageSha256: hash, fileSha256: hash, declaredRows: 0 } })),
  };
}

test("evidencia: resumo so com as quatro fontes lidas", () => {
  const complete = fixture();
  assert.equal(buildConferenceEvidence(complete).length, 1);
  for (const source of sources) {
    assert.deepEqual(buildConferenceEvidence({ ...complete, sources: complete.sources.filter((s) => s.source !== source) }), [], source);
    assert.deepEqual(buildConferenceEvidence({ ...complete, sources: complete.sources.map((s) => s.source === source ? { ...s, completeness: undefined } : s) }), [], source);
    assert.deepEqual(buildConferenceEvidence({ ...complete, sources: complete.sources.map((s) => s.source === source ? { ...s, completeness: { ...s.completeness!, declaredRows: 1 } } : s) }), [], source);
    assert.deepEqual(buildConferenceEvidence({ ...complete, sources: complete.sources.map((s) => s.source === source ? { ...s, completeness: { ...s.completeness!, packageSha256: "b".repeat(64) } } : s) }), [], source);
  }
});

test("CA-13: carga preserva a quitação conciliada sem confundir pagamento com último dia", () => {
  const base = fixture();
  const daily = {
    vei_id_veic: "1", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_travado: "S",
    vei_tipo_cobranca: "Diária", vei_inicio: null, vei_final: "2026-06-15",
    vei_quant_cobrada: "5.00", vei_valunit: "12.35", vei_valtotal: "61.75",
  };
  const title = {
    ct_docto: "1", ct_empresa: "1", ct_receber_pagar: "R", ct_apagado: "N", ct_canc: "N",
    ct_quitado: "S", ct_valorpago: "61.75",
  };
  const read = (items: Record<string, unknown>[] = [daily], titles: Record<string, unknown>[] = [title]) => {
    const sources = base.sources.map((source) => {
      const rows = source.source === "veiculos_itens" ? items : source.source === "contas" ? titles : [];
      return { ...source, rows, completeness: { ...source.completeness!, declaredRows: rows.length } };
    });
    return buildConferenceEvidence({
      sources,
      vehicles: [{ ...base.vehicles[0], ve_data_entrada: "2026-06-10", ve_data_pagto: "2026-06-15" }],
    })[0];
  };
  assert.deepEqual(Reflect.get(read()!, "batchReceipt"), {
    entryDay: "2026-06-10", billedThrough: "2026-06-14", dailyCount: 5, settledAmount: "61.75",
  });
  for (const item of [
    { ...daily, vei_valtotal: "61.74" },
    { ...daily, vei_quant_cobrada: "-5" },
    { ...daily, vei_inicio: "2026-06-10" },
    { ...daily, vei_final: "2026-06-16" },
    { ...daily, vei_travado: "N" },
  ]) assert.equal(Reflect.get(read([item])!, "batchReceipt"), undefined);
  assert.equal(Reflect.get(read([daily, daily])!, "batchReceipt"), undefined);
  for (const row of [
    { ...title, ct_valorpago: "61.74" },
    { ...title, ct_valorpago: "61.76" },
    { ...title, ct_canc: "S" },
    { ...title, ct_quitado: "N" },
  ]) assert.equal(Reflect.get(read([daily], [row])!, "batchReceipt"), undefined);
});

test("CA-13: nada cobrado exige prova de que os itens não foram fechados no sistema antigo", () => {
  const base = fixture();
  const openItem = {
    vei_id_veic: "1", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_travado: "N",
    vei_tipo_cobranca: "Por Valor", vei_descricao: "Taxa", vei_valunit: "23.00",
    vei_quant_cobrada: null, vei_valtotal: null, vei_final: null,
  };
  function prove(item: Record<string, unknown>) {
    const sources = base.sources.map((source) => source.source === "veiculos_itens"
      ? { ...source, rows: [item], completeness: { ...source.completeness!, declaredRows: 1 } } : source);
    return Reflect.get(buildConferenceEvidence({ ...base, sources })[0]!, "batchNothingBilled");
  }
  assert.equal(prove(openItem), true);
  for (const item of [
    { ...openItem, vei_quant_cobrada: "1" },
    { ...openItem, vei_valtotal: "23.00" },
    { ...openItem, vei_final: "2026-06-15" },
    { ...openItem, vei_quant_cobrada: undefined },
  ]) assert.equal(prove(item), undefined);
});

test("evidencia: Por Valor usa valor digitado e conserva sinais", () => {
  const base = fixture();
  const rows = {
    veiculos_itens: [{ vei_id_veic: "1", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_tipo_cobranca: "Por Valor", vei_travado: "N", vei_valunit: "164.00", vei_quant: "1", vei_descricao: "Remocao" }],
    contas: [{ ct_docto: "1", ct_empresa: "1", ct_receber_pagar: "R", ct_canc: "N", ct_apagado: "N", ct_quitado: "S" }],
    conta_corrente: [{ cc_docto: "1", cc_empresa: "1", cc_pago: "S", cc_status_nome: null }],
    documentos_fiscais: [{ df_id_veic: "1", df_empresa: "1", df_apagado: "N", df_status: "Confirmada" }],
  } as const;
  const input = { ...base, vehicles: [{ ...base.vehicles[0], ve_data_pagto: "2026-01-01" }], sources: base.sources.map((s) => ({ ...s, rows: rows[s.source], completeness: { ...s.completeness!, declaredRows: 1 } })) };
  const [result] = buildConferenceEvidence(input);
  assert.deepEqual(result?.signals, ["paid_date", "title_settled", "gateway_paid", "invoice"]);
  assert.equal(result?.items[0]?.unitAmount, "164.00");
  assert.equal(result?.items[0]?.amount, "164.00");
});

test("evidencia: tarifa do setor e franquia comprovadas, nunca preco aproximado", () => {
  const base = fixture();
  const entries = [{ vei_id_veic: "1", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_tipo_cobranca: "Por KM Rodado", vei_travado: "N", vei_id_planilha_setor: "30", vei_item: "40", vei_quant: "80", vei_descricao: "Distancia" }];
  const input = { ...base,
    sources: base.sources.map((s) => s.source === "veiculos_itens" ? { ...s, rows: entries, completeness: { ...s.completeness!, declaredRows: 1 } } : s),
    priceSources: [
      { source: "itens_planilha_setor", rows: [{ its_id: "30", its_item: "40", its_empresa: "1", its_apagado: "N", its_valor: "2.75" }], completeness: { source: "itens_planilha_setor", packageSha256: hash, fileSha256: hash, declaredRows: 1 } },
      { source: "itens_planilha", rows: [{ it_id: "40", it_empresa: "1", it_apagado: "N", it_franquia: "60", it_cobranca_max: "0" }], completeness: { source: "itens_planilha", packageSha256: hash, fileSha256: hash, declaredRows: 1 } },
    ],
  };
  const [item] = buildConferenceEvidence(input)[0]!.items;
  assert.equal(item?.quantity, "20");
  assert.equal(item?.unitAmount, "2.75");
  assert.equal(item?.amount, "55.00");
  for (const mark of ["", null, "?"]) {
    const uncertain = { ...input, sources: input.sources.map((s) => s.source === "veiculos_itens"
      ? { ...s, rows: s.rows.map((row) => ({ ...row, vei_travado: mark })) } : s) };
    const evidence = buildConferenceEvidence(uncertain)[0]!;
    assert.equal(evidence.items[0]?.amount, null, `trava ${mark}`);
    assert.equal(evidence.openCharge, true, `trava ${mark}`);
  }
  for (const source of ["itens_planilha", "itens_planilha_setor"]) {
    for (const mark of ["S", "", null]) {
      const changed = { ...input, priceSources: input.priceSources.map((s) => s.source === source
        ? { ...s, rows: s.rows.map((row) => ({ ...row, [source === "itens_planilha" ? "it_apagado" : "its_apagado"]: mark })) }
        : s) };
      assert.equal(buildConferenceEvidence(changed)[0]!.items[0]?.amount, null, `${source} com exclusao ${mark}`);
    }
  }
  for (const column of ["it_franquia", "it_cobranca_max"]) {
    const missing = { ...input, priceSources: input.priceSources.map((s) => s.source === "itens_planilha"
      ? { ...s, rows: s.rows.map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== column))) } : s) };
    assert.equal(buildConferenceEvidence(missing)[0]!.items[0]?.amount, null, `campo de precificacao ausente: ${column}`);
  }
  const incomplete = { ...input, priceSources: input.priceSources.slice(0, 1) };
  assert.equal(buildConferenceEvidence(incomplete)[0]!.items[0]?.amount, null);
  const otherPackage = { ...input, priceSources: input.priceSources.map((s) => ({ ...s, completeness: { ...s.completeness, packageSha256: "b".repeat(64) } })) };
  assert.equal(buildConferenceEvidence(otherPackage)[0]!.items[0]?.amount, null);
});

test("evidencia: projetor registra fonte incompleta e exige processo mapeado", async () => {
  const { projectConferenceEvidence } = await import("../src/modules/legacy-import/importers/m03-conference-evidence.import.js");
  const held: string[] = [];
  const written: string[] = [];
  const target = {
    resolveProcessId: async (key: string) => key === "1" ? "process-1" : null,
    hold: async (reason: string) => { held.push(reason); },
    archive: async (entry: { sourceKey: string }) => { written.push(entry.sourceKey); },
  };
  const input = fixture();
  await projectConferenceEvidence({ ...input, sources: input.sources.slice(1) }, target);
  assert.equal(held.length, 1);
  assert.deepEqual(written, []);
  await projectConferenceEvidence({ ...input, vehicles: [...input.vehicles, { ve_id: "4", ve_empresa: "1", ve_apagado: "N", ve_data_saida: null, ve_data_pagto: null }] }, target);
  assert.deepEqual(written, ["1"]);
  assert.equal(held.length, 1);
});

test("evidencia: linhas ambiguas nunca viram ausencia de cobranca", () => {
  const base = fixture();
  const cases: Array<[string, Record<string, unknown>]> = [
    ["veiculos_itens", { vei_id_veic: "1", vei_empresa: "1", vei_apagado: "?", vei_selecionado: "S", vei_travado: "N" }],
    ["veiculos_itens", { vei_id_veic: "1", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "?", vei_travado: "N" }],
    ["contas", { ct_docto: "1", ct_empresa: null, ct_receber_pagar: "R", ct_quitado: "N", ct_apagado: "N", ct_canc: "N" }],
    ["contas", { ct_docto: "1", ct_empresa: "1", ct_receber_pagar: "?", ct_quitado: "N", ct_apagado: "N", ct_canc: "N" }],
  ];
  for (const [name, row] of cases) {
    const sources = base.sources.map((s) => s.source === name ? { ...s, rows: [row], completeness: { ...s.completeness!, declaredRows: 1 } } : s);
    assert.equal(buildConferenceEvidence({ ...base, sources })[0]?.openCharge, true, name);
  }
});

test("evidencia: contagem nao supre coluna de sinal ausente", async () => {
  const base = fixture();
  const missingPaidDate = { ...base, vehicles: [{ ve_id: "1", ve_empresa: "1", ve_apagado: "N", ve_data_saida: null }] };
  assert.deepEqual(buildConferenceEvidence(missingPaidDate), [], "ausencia de coluna de data nao prova que nao recebeu");
  const title = { ct_docto: "1", ct_empresa: "1", ct_receber_pagar: "R", ct_apagado: "N", ct_canc: "N" };
  const missingPaidFlag = { ...base, sources: base.sources.map((s) => s.source === "contas" ? { ...s, rows: [title], completeness: { ...s.completeness!, declaredRows: 1 } } : s) };
  assert.deepEqual(buildConferenceEvidence(missingPaidFlag), [], "conta sem campo de quitacao invalida o resumo");
  const { projectConferenceEvidence } = await import("../src/modules/legacy-import/importers/m03-conference-evidence.import.js");
  const issues: string[] = [];
  await projectConferenceEvidence(missingPaidFlag, { resolveProcessId: async () => "p", archive: async () => { throw new Error("nao deve gravar"); }, hold: async (reason) => { issues.push(reason); } });
  assert.equal(issues.length, 1);
});

test("evidencia: descricao nao identifica tipo de cobranca", () => {
  const base = fixture();
  const entries = [{ vei_id_veic: "1", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_tipo_cobranca: "Por Valor", vei_travado: "N", vei_valunit: "164.00", vei_descricao: "Reboque" }];
  const input = { ...base, sources: base.sources.map((s) => s.source === "veiculos_itens" ? { ...s, rows: entries, completeness: { ...s.completeness!, declaredRows: 1 } } : s) };
  assert.equal(buildConferenceEvidence(input)[0]?.items[0]?.kind, "ADDITIONAL");
});
