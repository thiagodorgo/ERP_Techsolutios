import assert from "node:assert/strict";
import test from "node:test";

import { persistLegacyGeographicProjection } from "../src/modules/legacy-import/importers/geographic.import.js";
import { planLegacyGeography } from "../src/modules/legacy-import/importers/geographic.js";
import { summarizeLegacyBatchIssues } from "../src/modules/legacy-import/legacy-import-issues.service.js";

test("T-46 ordem: classes dos motivos de cada origem", async () => {
  const { LEGACY_ISSUE_POLICY, issueSeverity } = await import("../src/modules/legacy-import/contracts/legacy-issue-policy.js");
  const cases = [
    ["m08", "COMPRADOR_LEILAO_COM_SAIDA", "comprador_em_branco_leilao_com_saida_no_legado", "info"],
    ["m08", "NO_EXIT_DATE", "comprador_em_branco_leilao_sem_saida_no_legado", "review"],
    ["m08", "ORPHAN_PARENT", "ficha_adicional_sem_veiculo_no_legado", "review"],
    ["m08", "ORPHAN_PARENT", "sem_veiculo", "info"],
    ["m08", "PESSOA_SEM_NOME", "sem_proprietario_no_antigo", "review"],
    ["m08", "DOCUMENTO_INVALIDO", "documento_vazio_no_legado", "review"],
    ["m08", "DOCUMENTO_INVALIDO", "documento_invalido_no_legado", "review"],
    ["m08", "DOCUMENTO_COM_FORMATO_DE_OUTRO_CAMPO", "documento_com_formato_de_outro_campo", "review"],
    ["m08", "PESSOA_SEM_NOME", "pessoa_sem_nome_no_legado", "review"],
    ["m08", "UNKNOWN_CODE", "papel_pessoa_nao_classificado_no_legado", "review"],
    ["m08", "PROCURADOR_SEM_DADOS", "procurador_sem_dados_no_legado", "review"],
    ["m08", "PESSOA_SEM_NOME", "papel_em_branco_no_legado", "review"],
    ["m08", "CONTA_BANCARIA_A_CONFIRMAR", "conta_bancaria_legado_a_confirmar", "blocking"],
    ["m08", "MEDICAO_MISTURADA", "cidade_suspeita_no_legado", "review"],
    ["m08", "ORPHAN_PARENT", "organizacao_sem_depara_aprovado", "reject"],
    ["m08", "ORPHAN_PARENT", "organizacao_sem_depara_informado", "review"],
    ["m08", "ORPHAN_PARENT", "organizacao_codigo_zero", "review"],
    ["m08", "FONE_COM_TEXTO", "fone_com_texto_no_legado", "review"],
    ["m08", "EMAIL_INVALIDO", "email_invalido_no_legado", "review"],
    ["m08", "EMAIL_INVALIDO", "transportador_sem_email_no_legado", "review"],
    ["m08", "CONDUTOR_PAPEL_AMBIGUO", "condutor_papel_ambiguo_no_legado", "review"],
    ["m08", "DUPLICATE_PERSON", "mesmo_documento_nomes_diferentes", "review"],
    ["m08", "ORPHAN_PARENT", "veiculo_inexistente_no_legado", "review"],
    ["m08", "TABELA_SEM_USO_NO_CODIGO", "tabela_sem_uso_no_codigo", "info"],
    ["m01", "NO_EXIT_DATE", "sem_data_saida_fisica", "review"],
    ["m01", "NO_EXIT_DATE", "fora_da_lista_em_patio", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "leiloado_no_antigo_aguarda_ato_de_venda", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "saida_registrada_com_situacao_aberta", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "entrada_nao_confirmada", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "marca_exclusao_indefinida", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "excluido_com_dinheiro", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "placa_fora_do_formato", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "placa_repetida", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "possivel_saida", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "em_transito_antigo", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "situacao_antiga_7", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "situacao_antiga_9", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "situacao_antiga_12", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "situacao_antiga_15", "review"],
    ["m01", "AMBIGUOUS_OPEN_STATE", "situacao_antiga_16", "review"],
    ["m01", "ORPHAN_PARENT", "patio_nao_mapeado", "review"],
    ["m01", "ORPHAN_PARENT", "perfil_nao_mapeado", "review"],
    ["m01", "ORPHAN_PARENT", "origem_nao_mapeada", "review"],
    ["m01", "ORPHAN_PARENT", "filial_nao_mapeada", "review"],
    ["m01", "ORPHAN_PARENT", "perfil_regime_invalido", "review"],
    ["m01", "DATE_IMPOSSIBLE", "data_saida_invalida", "review"],
    ["m01", "TEST_ROW", "registro_de_teste", "info"],
    ["m02", "DATE_IMPOSSIBLE", "data_vistoria_invalida", "review"],
    ["m02", "DATE_IMPOSSIBLE", "hora_vistoria_invalida", "review"],
    ["m02", "ORPHAN_PARENT", "veiculo_inexistente", "review"],
    ["m02", "ORPHAN_PARENT", "veiculo_em_espera", "review"],
    ["m02", "ORPHAN_PARENT", "veiculo_ausente", "review"],
    ["m02", "UNKNOWN_CODE", "sentido_vistoria_invalido", "review"],
    ["m02", "UNKNOWN_CODE", "quilometragem_invalida", "review"],
    ["m02", "UNKNOWN_CODE", "item_vistoria_fora_do_vocabulario", "review"],
    ["m02-midia", "MISSING_MEDIA", "arquivo_ausente", "review"],
    ["m02-midia", "MISSING_MEDIA", "arquivo_indispensavel_ausente_na_virada", "blocking"],
    ["m02-midia", "MISSING_MEDIA", "contador_de_foto_invalido", "reject"],
    ["m05", "M05_E07", "Falta definir recebedor: regra de repasse do pátio não cadastrada.", "blocking"],
    ["m05", "M05_E06", "Percentual antigo inválido exige conferência.", "blocking"],
    ["m05", "M05_E06", "Perfil fiscal do pátio ausente, ambíguo ou divergente do legado.", "blocking"],
    ["m05", "M05_E01", "Percentual antigo zero ou vazio com pagamento exige conferência.", "blocking"],
    ["m05", "M05_E02", "Linha de teste preservada no acervo e fora dos totais financeiros.", "info"],
    ["m05", "M05_E02", "matricula_de_teste", "info"],
    ["m05", "M05_E04", "Correspondência de pátio ausente.", "review"],
    ["m05", "M05_E04", "Correspondência de pessoa ausente.", "review"],
    ["m05", "M05_E03", "Soma histórica do split diverge de 100%.", "review"],
    ["m05", "M05_E05", "Percentual de pessoa é apenas histórico.", "review"],
    ["m05", "M05_E06", "Percentual de split histórico inválido.", "blocking"],
    ["m10", "CREDENTIAL_REMOVED", "Credencial de pagamento antigo removida do acervo; o valor original não é preservado no arquivo.", "info"],
    ["comum", "TEST_ROW", "Linha de teste preservada e excluída dos totais.", "info"],
    ["comum", "DATE_IMPOSSIBLE", "Data inválida preservada para decisão humana.", "review"],
    ["comum", "AMBIGUOUS_OPEN_STATE", "Situação de abertura ambígua preservada para revisão.", "review"],
    ["cidades", "GEOGRAPHIC_EMPTY_CODE", "cid_cod vazio sem nome+UF exatos no catálogo IBGE; original preservado para decisão.", "review"],
    ["cidades", "GEOGRAPHIC_NAME_MISMATCH", "grafia divergente com código de origem; a sugestão nunca vira escrita.", "review"],
    ["uf_atendida", "GEOGRAPHIC_EXTRA_UF", "UF atendida sem canônica no catálogo IBGE.", "review"],
  ] as const;

  for (const [origin, code, reason, expected] of cases) {
    assert.equal(issueSeverity(origin, code, reason), expected, [origin, code, reason].join(" / "));
    if (expected === "reject") continue;
    const summary = code === "COMPRADOR_LEILAO_COM_SAIDA" ? summarizeLegacyBatchIssues([], 1)
      : summarizeLegacyBatchIssues([{
        issue_code: code, source_table: origin, reason, severity: expected, state: "open",
      }]);
    assert.deepEqual(summary.reasons, [{ code, reason, severity: expected, count: 1 }]);
    assert.equal(summary.openBlocking, expected === "blocking" ? 1 : 0);
  }
  const registered = Object.entries(LEGACY_ISSUE_POLICY).flatMap(([origin, reasons]) =>
    Object.entries(reasons).flatMap(([reason, codes]) =>
      Object.keys(codes).map((code) => JSON.stringify([origin, code, reason])),
    ),
  );
  assert.deepEqual(registered.sort(), cases.map(([origin, code, reason]) => JSON.stringify([origin, code, reason])).sort());
});

test("T-48 ordem: lista de pendencias fechada", async () => {
  const { issueSeverity } = await import("../src/modules/legacy-import/contracts/legacy-issue-policy.js");
  const error = { message: "legacy_issue_unclassified" };
  assert.throws(() => issueSeverity("m08", "CODIGO_INVENTADO", "conta_bancaria_legado_a_confirmar"), error);
  assert.throws(() => issueSeverity("m08", "CONTA_BANCARIA_A_CONFIRMAR", "motivo_inventado"), error);
  assert.throws(() => issueSeverity("origem_inventada", "CONTA_BANCARIA_A_CONFIRMAR", "conta_bancaria_legado_a_confirmar"), error);
  assert.throws(() => issueSeverity("m08", "constructor", "__proto__"), error);
});

test("geografia: confere as classes da projeção e preserva os motivos na gravação", async () => {
  const sourceSystem = "legado-sintetico";
  const projection = planLegacyGeography({
    sourceSystem,
    version: "test",
    cidades: [
      { cid_id: "1", cid_cod: "", cid_nome: "Cidade de Teste Alfa", cid_uf: "SP", cid_apagado: "N" },
      { cid_id: "2", cid_cod: "1234567", cid_nome: "Cidade de Teste Beta", cid_uf: "SP", cid_apagado: "N" },
    ],
    cidadesIbge: [],
    ufAtendida: [{ uf_id: "3", uf_sigla: "XX", uf_apagado: "N" }],
    unidFed: [],
    tabelaServicos: [],
  });
  assert.deepEqual(projection.issues.map(({ issueCode }) => issueCode), [
    "GEOGRAPHIC_EMPTY_CODE",
    "GEOGRAPHIC_NAME_MISMATCH",
    "GEOGRAPHIC_EXTRA_UF",
  ]);

  type Transaction = Parameters<typeof persistLegacyGeographicProjection>[0];
  type IssueWrite = Parameters<Transaction["legacyImportIssue"]["upsert"]>[0];
  const writes: IssueWrite[] = [];
  const tx = {
    historicalRecord: { findUnique: async () => null, create: async () => ({}) },
    legacyImportIssue: { upsert: async (data: IssueWrite) => { writes.push(data); } },
  } as unknown as Transaction;
  const input = { sourceSystem, importBatchId: "lote-sintetico", projection };

  await persistLegacyGeographicProjection(tx, "organizacao-sintetica", input);
  assert.deepEqual(writes.map(({ create }) => [create.issue_code, create.severity, create.reason]), [
    ["GEOGRAPHIC_EMPTY_CODE", "review", "cid_cod vazio sem nome+UF exatos no catálogo IBGE; original preservado para decisão."],
    ["GEOGRAPHIC_NAME_MISMATCH", "review", "grafia divergente com código de origem; a sugestão nunca vira escrita."],
    ["GEOGRAPHIC_EXTRA_UF", "review", 'UF atendida "XX" sem canônica no catálogo IBGE.'],
  ]);

  const [issue] = projection.issues;
  assert.ok(issue);
  for (const invalid of [
    { ...issue, reason: "motivo_inventado" },
    { ...issue, severity: "info" as const },
  ]) {
    await assert.rejects(
      persistLegacyGeographicProjection(tx, "organizacao-sintetica", {
        ...input,
        projection: { ...projection, issues: [invalid] },
      }),
      { message: invalid.severity === "info" ? "legacy_issue_severity_mismatch" : "legacy_issue_unclassified" },
    );
  }
  assert.equal(writes.length, 3);
});
