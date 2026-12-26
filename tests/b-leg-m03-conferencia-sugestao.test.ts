import assert from "node:assert/strict";
import test from "node:test";
import { suggestConference } from "../src/modules/release/legacy-billed-period-evidence.js";

const clean = { signals: [], frozenUnpaid: false, openCharge: false, items: [] } as const;
test("sugestao: nada recebido so sem sinal nenhum", () => {
  assert.equal(suggestConference(null, true), "person");
  assert.equal(suggestConference(clean, false), "person");
  assert.equal(suggestConference(clean, true), "nothing_received");
  for (const signal of ["paid_date", "title_settled", "gateway_paid", "invoice"] as const) {
    assert.equal(suggestConference({ ...clean, signals: [signal] }, true), "person", signal);
  }
  assert.equal(suggestConference({ ...clean, frozenUnpaid: true }, true), "person");
  assert.equal(suggestConference({ ...clean, openCharge: true }, true), "person");
});

test("registro: aceita hash de evidencia opcional e rejeita formato invalido", async () => {
  const { parseLegacyCheckBody } = await import("../src/modules/release/legacy-billed-period-check.validators.js");
  const body = { status: "confirmed", nothing_billed: true, expected_check_id: null, other_charges: { answer: "none" } };
  assert.equal(parseLegacyCheckBody({ ...body, evidence_hash: "a".repeat(64) }).evidenceHash, "a".repeat(64));
  assert.throws(() => parseLegacyCheckBody({ ...body, evidence_hash: "bad" }));
});

test("revisao sem resumo informa sugestao manual", async () => {
  const { toLegacyCheckReviewDto } = await import("../src/modules/release/legacy-billed-period-check.dto.js");
  const dto = toLegacyCheckReviewDto({ status: "pending", block: null, history: [], legacy: { paidOn: null }, lines: [], context: undefined }, null, null, false, new Date("2026-06-20T12:00:00Z"));
  assert.equal(dto.evidence, null);
  assert.equal(dto.suggestion, "person");
});

test("projecao de evidencia conserva itens e rejeita item incompleto", async () => {
  const { projectReviewEvidence } = await import("../src/modules/release/legacy-billed-period-evidence.js");
  const item = { kind: null, description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" };
  const evidence = { signals: [], frozenUnpaid: false, openCharge: false, items: [item] };
  const result = projectReviewEvidence("a".repeat(64), evidence);
  assert.deepEqual(result?.items, [{ ...item, kindReason: "source_unspecified" }]);
  assert.equal(projectReviewEvidence("a".repeat(64), { ...evidence, items: [{ ...item, amount: undefined }] }), null);
});

test("sugestao: item sem tipo comprovado exige decisao manual", () => {
  const incomplete = { ...clean, items: [{ kind: null, description: "Reboque", quantity: "1", unitAmount: "164.00", amount: "164.00" }] };
  assert.equal(suggestConference(incomplete, true), "person");
});

test("revisao: evidencia financeira somente com chave e organizacao inteira", async () => {
  const { randomUUID } = await import("node:crypto");
  const { LegacyBilledPeriodCheckService } = await import("../src/modules/release/legacy-billed-period-check.service.js");
  const tenantId = randomUUID(), userId = randomUUID(), processId = randomUUID(), yardId = randomUUID();
  const evidence = { hash: "a".repeat(64), signals: ["paid_date"], frozenUnpaid: false, openCharge: false, items: [] };
  for (const [organizationWide, financial, allowed] of [[false, false, false], [false, true, false], [true, false, false], [true, true, true]] as const) {
    const service = new LegacyBilledPeriodCheckService({
      repository: { review: async () => ({ status: "pending", block: null, history: [], legacy: { paidOn: null }, lines: [], context: undefined, evidence }) } as never,
      getProcess: async () => undefined,
      accessScopes: { listByUserForTenant: async () => [organizationWide ? { scope_type: "ORGANIZATION" } : { scope_type: "YARD", yard_id: yardId }] },
      accrueProcess: async () => ({ examined: false, accrued: 0, errors: 0 }),
      resolveTariff: async () => undefined,
    });
    const actor = { tenantId, userId, roles: ["manager"], permissions: financial ? ["legacy_archive:read_financial"] : [] };
    const review = await service.review(actor, processId, undefined);
    assert.deepEqual(review.evidence, allowed ? evidence : null, `organizacao=${organizationWide}, financeiro=${financial}`);
    if (!allowed) assert.equal(review.suggestion, "person");
  }
});

test("sugestao: evidencia conserva reboque e quilometros exatos sem inventar tipo", async () => {
  const { buildConferenceEvidence } = await import("../src/modules/legacy-import/importers/m03-conference-evidence.js");
  const { projectReviewEvidence } = await import("../src/modules/release/legacy-billed-period-evidence.js");
  const packageSha256 = "a".repeat(64);
  const names = ["veiculos_itens", "contas", "conta_corrente", "documentos_fiscais"] as const;
  const common = { vei_id_veic: "1", vei_empresa: "1", vei_apagado: "N", vei_selecionado: "S", vei_travado: "N" };
  const entries = [
    { ...common, vei_descricao: "Reboque", vei_tipo_cobranca: "Por Valor", vei_valunit: "164.00", vei_quant: "1" },
    { ...common, vei_descricao: "Quilometros", vei_tipo_cobranca: "Por KM Rodado", vei_id_planilha_setor: "30", vei_item: "40", vei_quant: "80" },
    { ...common, vei_descricao: "Sem valor", vei_tipo_cobranca: "Por Valor", vei_valunit: null },
  ];
  const sources = names.map((source) => ({ source, rows: source === "veiculos_itens" ? entries : [],
    completeness: { source, packageSha256, fileSha256: packageSha256, declaredRows: source === "veiculos_itens" ? entries.length : 0 } }));
  const priceSources = [
    { source: "itens_planilha_setor" as const, rows: [{ its_id: "30", its_item: "40", its_empresa: "1", its_apagado: "N", its_valor: "2.75" }],
      completeness: { source: "itens_planilha_setor", packageSha256, fileSha256: packageSha256, declaredRows: 1 } },
    { source: "itens_planilha" as const, rows: [{ it_id: "40", it_empresa: "1", it_apagado: "N", it_franquia: "60", it_cobranca_max: "0" }],
      completeness: { source: "itens_planilha", packageSha256, fileSha256: packageSha256, declaredRows: 1 } },
  ];
  const [built] = buildConferenceEvidence({ vehicles: [{ ve_id: "1", ve_empresa: "1", ve_apagado: "N", ve_data_saida: null, ve_data_pagto: null }], sources, priceSources });
  const evidence = projectReviewEvidence(packageSha256, built);
  assert.ok(evidence);
  assert.deepEqual(evidence.items.map(({ kind, kindReason, quantity, unitAmount, amount }) => ({ kind, kindReason, quantity, unitAmount, amount })), [
    { kind: null, kindReason: "source_unspecified", quantity: "1", unitAmount: "164.00", amount: "164.00" },
    { kind: null, kindReason: "source_unspecified", quantity: "20", unitAmount: "2.75", amount: "55.00" },
    { kind: null, kindReason: "source_unspecified", quantity: "1", unitAmount: null, amount: null },
  ]);
  assert.equal(suggestConference(evidence, true), "person");
});
