import { createHash } from "node:crypto";

type M04UnitMember = readonly [table: string, sourceKey: string];
export type LegacyM04Origin = {
  readonly sourceSystem: string;
  readonly members: readonly [M04UnitMember] | readonly [M04UnitMember, M04UnitMember];
};
export type LegacyM04Effect = "obligation" | "settlement";

export function legacyM04RowOrigin(table: string, sourceKey: string, sourceSystem: string): LegacyM04Origin {
  if (!Object.hasOwn(COUNTS, table) || !sourceKey.trim() || !sourceSystem.trim()) {
    throw new Error("legacy_m04_invalid_origin");
  }
  return { sourceSystem, members: [[table, sourceKey]] };
}

export function compareM04Origin(left: M04UnitMember, right: M04UnitMember): number {
  return Buffer.compare(Buffer.from(JSON.stringify(left)), Buffer.from(JSON.stringify(right)));
}

export function legacyM04PairOrigin(left: LegacyM04Origin, right: LegacyM04Origin): LegacyM04Origin {
  if (left.sourceSystem !== right.sourceSystem || left.members.length !== 1 || right.members.length !== 1) {
    throw new Error("legacy_m04_invalid_pair");
  }
  const first = left.members[0];
  const second = right.members[0];
  const order = compareM04Origin(first, second);
  if (order === 0) throw new Error("legacy_m04_invalid_pair");
  return { sourceSystem: left.sourceSystem, members: order < 0 ? [first, second] : [second, first] };
}

export function legacyM04OriginActionId(origin: LegacyM04Origin, effect: LegacyM04Effect): string {
  const identity = JSON.stringify([origin.sourceSystem, origin.members, effect]);
  return "m04:" + createHash("sha256").update(identity, "utf8").digest("hex");
}

import type { LegacyColumnInventoryRow, LegacyColumnPlan } from "../legacy-column-plan.js";
import type { LegacyImportIssueCode, LegacyImportIssueDraft, LegacyImportIssueSeverity } from "../legacy-import-issues.types.js";

export const LEGACY_M04_ENTRY_IDS = [
  "E-014", "E-017", "E-019", "E-025", "E-026", "E-071", "E-072", "E-075", "E-080", "E-085", "E-086", "E-087", "E-089", "E-091", "E-092", "E-093", "E-095", "E-097", "E-098", "E-099", "E-100", "E-152", "E-195",
] as const;

const COLUMN_IDS = new Set(["bancos.bc_id", "bancos.bc_codigo", "bancos.bc_empresa", "bancos.bc_matriz", "bancos.bc_cod_func", "bancos.bc_descricao", "bancos.bc_saldo", "bancos.bc_saldoanterior", "bancos.bc_situacao", "bancos.bc_data", "bancos.bc_cc", "bancos.bc_saldocontabil", "bancos.bc_saldoreal", "bancos.bc_caixa", "bancos.bc_codbanco", "bancos.bc_cobrregistrada", "bancos.bc_digconta", "bancos.bc_agencia", "bancos.bc_digagencia", "bancos.bc_carteira", "bancos.bc_nomebanco", "bancos.bc_codcedente", "bancos.bc_modalidade", "bancos.bc_path_impr", "bancos.bc_val_bl", "bancos.bc_hist_bl", "bancos.bc_ultcheque", "bancos.bc_tipo_cobr_bl", "bancos.bc_ult_fech", "bancos.bc_apagado", "centro_custo.cc_id", "centro_custo.cc_empresa", "centro_custo.cc_descricao", "centro_custo.cc_grupo", "centro_custo.cc_apagado", "conta_corrente.cc_nome_pessoa", "conta_corrente.cc_emissao", "conta_corrente.cc_vencto", "conta_corrente.cc_pagto", "conta_corrente.cc_pago", "conta_corrente.cc_valor", "conta_corrente.cc_impostos", "conta_corrente.cc_municipio", "conta_corrente.cc_tipo_docto", "conta_corrente.cc_status_cod", "conta_corrente.cc_bloq_bankname", "conta_corrente.cc_bloq_codebank", "conta_corrente.cc_bloq_carteira", "conta_corrente.cc_bloq_carteira_desc", "conta_corrente.cc_bloq_agencia", "conta_corrente.cc_bloq_conta", "conta_corrente.cc_bloq_agencia_dv", "conta_corrente.cc_bloq_conta_dv", "conta_corrente.cc_bloq_tipdocto", "conta_corrente.cc_canc", "conta_corrente.cc_cart_descricao", "conta_corrente.cc_cart_bandeira", "contas.ct_id", "contas.ct_empresa", "contas.ct_docto", "contas.ct_cliente_forn", "contas.ct_nome", "contas.ct_cpfcnpj", "contas.ct_emissao", "contas.ct_vencto", "contas.ct_valor", "contas.ct_parc", "contas.ct_canc", "contas.ct_tipdoc", "contas.ct_loccob", "contas.ct_pagto", "contas.ct_valorpago", "contas.ct_taxa", "contas.ct_obs", "contas.ct_receber_pagar", "contas.ct_quitado", "contas.ct_referencia", "contas.ct_status_cod", "contas.ct_status_nome", "contas.ct_bloq_bankname", "contas.ct_bloq_codebank", "contas.ct_bloq_carteira", "contas.ct_bloq_carteira_desc", "contas.ct_bloq_agencia", "contas.ct_bloq_conta", "contas.cl_bloq_agencia_dv", "contas.cl_bloq_conta_dv", "contas.cl_bloq_tipdocto", "contas.cl_bloq_aceite", "contas.ct_banco", "contas.ct_historico", "contas.ct_histcompl", "contas.ct_apagado", "contas.ct_centro_custo", "contas.ct_baixado_por", "contas.ct_origem", "contas.ct_json", "financeiras.fn_id", "financeiras.fn_nome", "historico.ht_id", "historico.ht_empresa", "historico.ht_matriz", "historico.ht_cod", "historico.ht_descricao", "historico.ht_grupo", "historico.ht_tipogrup", "historico.ht_dc", "historico.ht_ordem", "historico.ht_centro_custo", "historico.ht_desc_centrocusto", "historico.ht_custo_fixo", "historico.ht_apagado", "origem_conta.oc_id", "origem_conta.oc_empresa", "origem_conta.oc_descricao", "origem_conta.oc_apagado", "patio_split.ps_nome_pessoa", "veiculos_custo.vc_id", "veiculos_custo.vc_id_veic", "veiculos_custo.vc_id_plataforma", "veiculos_custo.vc_desc_servico", "veiculos_custo.vc_valor", "veiculos_custo.vc_apagado", "veiculos_custo.vc_consulta", "atendimento_seguradora.at_valor_cliente", "auto_socorro.as_id", "auto_socorro.as_empresa", "auto_socorro.as_razao", "auto_socorro.as_fantasia", "auto_socorro.as_endereco", "auto_socorro.as_end_num", "auto_socorro.as_end_comp", "auto_socorro.as_bairro", "auto_socorro.as_cidade", "auto_socorro.as_uf", "auto_socorro.as_cep", "auto_socorro.as_rgie", "auto_socorro.as_cpfcnpj", "auto_socorro.as_fone", "auto_socorro.as_email", "auto_socorro.as_cont", "auto_socorro.as_fonecont", "auto_socorro.as_celular", "auto_socorro.as_banco1", "auto_socorro.as_ag1", "auto_socorro.as_cc1", "auto_socorro.as_contbanco1", "auto_socorro.as_banco2", "auto_socorro.as_ag2", "auto_socorro.as_cc2", "auto_socorro.as_contbanco2", "auto_socorro.as_cadastro", "auto_socorro.as_setor", "auto_socorro.as_funcionario", "auto_socorro.as_observ", "auto_socorro.as_cod_cid", "auto_socorro.as_ativo", "auto_socorro.as_apagado", "auto_socorro.as_banco", "auto_socorro.as_percentual", "auto_socorro.as_perc_sistema", "patios.pa_caixa", "veiculos.ve_valor_pago", "veiculos.ve_data_lancto", "pessoas.pe_id", "pessoas.pe_empresa", "pessoas.pe_razao", "pessoas.pe_endereco", "pessoas.pe_cidade", "pessoas.pe_uf", "pessoas.pe_cep", "pessoas.pe_cpfcnpj", "pessoas.pe_fone", "pessoas.pe_email", "pessoas.pe_cont", "pessoas.pe_fonecont", "pessoas.pe_celular", "pessoas.pe_banco1", "pessoas.pe_ag1", "pessoas.pe_cc1", "pessoas.pe_contbanco1", "pessoas.pe_banco2", "pessoas.pe_ag2", "pessoas.pe_cc2", "pessoas.pe_contbanco2", "pessoas.pe_cadastro", "pessoas.pe_funcionario", "pessoas.pe_observ", "pessoas.pe_cod_cid", "pessoas.pe_ativo", "pessoas.pe_apagado"]);

const COUNTS: Readonly<Record<string, number>> = Object.freeze({
  atendimento_seguradora: 1, auto_socorro: 36, bancos: 30, centro_custo: 5,
  conta_corrente: 22, contas: 40, financeiras: 2, historico: 13,
  origem_conta: 4, patio_split: 1, patios: 1, pessoas: 27, veiculos: 2, veiculos_custo: 7,
});
export const LEGACY_M04_SOURCE_TABLES = Object.freeze(Object.keys(COUNTS));
const ORIGIN_COUNTS: Readonly<Record<string, number>> = Object.freeze({
  "F3v2/dinheiro": 124, "F3v2/veiculos": 40, "F3v2/vistoria-pessoas": 27,
});
const DESCRIPTIONS = new Set([
  "correspondencia → LegacyRecordMap", "historico → HistoricalRecord", "sem_destino → (sem destino)",
  ...["FinancialAccount", "CostCenter", "FinancialTitle", "FinancialEntry", "FinancialReconciliationLink", "Customer", "FinancialInstitution", "FinancialCategory", "Supplier"].map((name) => `trabalho → ${name}`),
]);
export type LegacyM04InventoryRow = LegacyColumnInventoryRow & { readonly origin: string };
export type LegacyM04ColumnPlan = LegacyColumnPlan & { readonly targetModel: string };

/** Compila o inventário, sem executar qualquer gravação ou integração externa. */
export function compileLegacyM04ColumnPlan(rows: readonly LegacyM04InventoryRow[]): readonly LegacyM04ColumnPlan[] {
  if (rows.length !== 191) throw new Error(`legacy_m04_column_count:${rows.length}`);
  const seen = new Set<string>();
  const counts = new Map<string, number>();
  const origins = new Map<string, number>();
  const plan = rows.map((row) => {
    const match = /^([a-z_]+)\.([a-z0-9_]+)$/.exec(row.itemId);
    if (!match || !Object.hasOwn(COUNTS, match[1]!) || seen.has(row.itemId)) throw new Error(`legacy_m04_column_invalid:${row.itemId}`);
    if (!Object.hasOwn(ORIGIN_COUNTS, row.origin)) throw new Error(`legacy_m04_origin_invalid:${row.origin}`);
    if (!DESCRIPTIONS.has(row.description)) throw new Error(`legacy_m04_destination_invalid:${row.itemId}`);
    if (!["ativo", "sempre_vazia", "sem_uso_no_codigo", "so_leitura"].includes(row.usage)) throw new Error(`legacy_m04_usage_invalid:${row.itemId}`);
    if (!COLUMN_IDS.has(row.itemId)) throw new Error(`legacy_m04_column_unknown:${row.itemId}`);
    seen.add(row.itemId);
    counts.set(match[1]!, (counts.get(match[1]!) ?? 0) + 1);
    origins.set(row.origin, (origins.get(row.origin) ?? 0) + 1);
    const destination = row.usage === "sempre_vazia" ? "structure_only" : row.description.startsWith("correspondencia") ? "record_map" : row.itemId === "contas.ct_valor" ? "money_transport" : "historical_record";
    const describedModel = row.description.split(" → ")[1];
    // O vínculo financeiro descrito pelo legado ainda não existe no esquema; preservar no acervo.
    const targetModel = row.usage === "sempre_vazia" || describedModel === "FinancialReconciliationLink" || describedModel === "(sem destino)"
      ? "HistoricalRecord" : describedModel!;
    return Object.freeze({ ...row, table: match[1]!, column: match[2]!, destination, targetModel } as LegacyM04ColumnPlan);
  });
  for (const [table, count] of Object.entries(COUNTS)) if (counts.get(table) !== count) throw new Error(`legacy_m04_table_count:${table}`);
  for (const [origin, count] of Object.entries(ORIGIN_COUNTS)) if (origins.get(origin) !== count) throw new Error(`legacy_m04_origin_count:${origin}`);
  return Object.freeze(plan);
}

/** Texto decimal exato; vazio permanece ausente, sem arredondamento. */
export function legacyM04MoneyToCents(value: string | null | undefined): bigint | null {
  if (value == null || value.trim() === "") return null;
  const match = /^([+-]?)(\d+)(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) throw new Error("legacy_m04_money_invalid");
  const cents = BigInt(match[2]!) * 100n + BigInt((match[3] ?? "").padEnd(2, "0"));
  return match[1] === "-" ? -cents : cents;
}

/** Agrega somente valores presentes, sem arredondamento nem linhas de teste. */
export function sumLegacyM04ByTable(rows: readonly { readonly table: string; readonly amount: string | null; readonly isTest: boolean }[]): Readonly<Record<string, string>> {
  const totals = new Map<string, bigint>();
  for (const row of rows) {
    if (!Object.hasOwn(COUNTS, row.table)) throw new Error(`legacy_m04_table_invalid:${row.table}`);
    if (row.isTest) continue;
    const cents = legacyM04MoneyToCents(row.amount);
    if (cents !== null) totals.set(row.table, (totals.get(row.table) ?? 0n) + cents);
  }
  return Object.freeze(Object.fromEntries([...totals].map(([table, cents]) => [table, cents.toString()])));
}

const M04_HOLD_CODES = {
  destino_previo_sem_claim: ["MONEY_UNEXPLAINED", "blocking"], revisao_obsoleta: ["MONEY_UNEXPLAINED", "blocking"], predecessor_superado: ["MONEY_UNEXPLAINED", "blocking"], ajuste_sem_predecessor: ["MONEY_UNEXPLAINED", "blocking"], sobrepagamento: ["MONEY_UNEXPLAINED", "blocking"], quitada_a_menor: ["MONEY_UNEXPLAINED", "blocking"], periodo_fechado: ["MONEY_UNEXPLAINED", "blocking"], caixa_ja_efetivado: ["MONEY_UNEXPLAINED", "blocking"], valor_invalido: ["MONEY_UNEXPLAINED", "blocking"], estorno_ou_cancelamento_de_origem_promovida: ["MONEY_UNEXPLAINED", "blocking"],
  encerrado_reaparece_aberto: ["AMBIGUOUS_OPEN_STATE", "blocking"],
  par_disputado: ["ORPHAN_PARENT", "blocking"], par_incompleto: ["ORPHAN_PARENT", "blocking"], par_recombinado: ["ORPHAN_PARENT", "blocking"], referencia_de_outra_organizacao: ["ORPHAN_PARENT", "blocking"],
  forma_pagamento_a_confirmar: ["UNKNOWN_CODE", "blocking"], autor_baixa_ausente: ["UNKNOWN_CODE", "blocking"], autor_baixa_ambiguo: ["UNKNOWN_CODE", "blocking"], status_desconhecido: ["UNKNOWN_CODE", "blocking"], campo_desconhecido: ["UNKNOWN_CODE", "blocking"], chave_reservada: ["UNKNOWN_CODE", "blocking"], campo_estrutural_preenchido: ["UNKNOWN_CODE", "review"],
  documento_invalido: ["DOCUMENTO_INVALIDO", "review"], conta_bancaria_a_confirmar: ["CONTA_BANCARIA_A_CONFIRMAR", "review"], linha_de_teste: ["TEST_ROW", "info"], credencial_de_gateway: ["CREDENTIAL_REMOVED", "info"],
} as const satisfies Readonly<Record<string, readonly [LegacyImportIssueCode, LegacyImportIssueSeverity]>>;

/** Agrupa motivos antes da persistência pela chave única do código da pendência. */
export function m04HoldDraft(sourceTable: string, sourceKeyRef: string, motives: readonly string[]): readonly LegacyImportIssueDraft[] {
  if (!Object.hasOwn(COUNTS, sourceTable)) throw new Error(`legacy_m04_table_invalid:${sourceTable}`);
  const groups = new Map<LegacyImportIssueCode, { severity: LegacyImportIssueSeverity; reasons: Set<string> }>();
  for (const motive of motives) {
    const spec = motive === "conflito_de_cadastro"
      ? ([sourceTable === "pessoas" || sourceTable === "auto_socorro" ? "DUPLICATE_PERSON" : "UNKNOWN_CODE", "review"] as const)
      : M04_HOLD_CODES[motive as keyof typeof M04_HOLD_CODES];
    if (!spec) throw new Error(`legacy_m04_hold_motive_invalid:${motive}`);
    const [code, severity] = spec;
    const group = groups.get(code) ?? { severity, reasons: new Set<string>() };
    if (severity === "blocking") group.severity = "blocking";
    group.reasons.add(motive);
    groups.set(code, group);
  }
  return [...groups].map(([issueCode, group]) => ({ sourceTable, sourceKeyRef, issueCode, severity: group.severity, reason: `m04_${[...group.reasons].sort().join("+")}` }));
}

export type LegacyM04ReadResult =
  | { readonly kind: "ready"; readonly values: Readonly<Record<string, string | null>> }
  | { readonly kind: "hold"; readonly reason: "unknown_table" | "unknown_column" | "invalid_value" | "unexpected_structural_value" };

/** Lê apenas o inventário selecionado; não grava, converte nem preenche ausências. */
export function readLegacyM04Columns(
  plan: readonly LegacyColumnPlan[], table: string, input: Readonly<Record<string, unknown>>,
): LegacyM04ReadResult {
  const columns = new Map(plan.filter((item) => item.table === table).map((item) => [item.column, item]));
  if (columns.size === 0) return { kind: "hold", reason: "unknown_table" };
  const values: Record<string, string | null> = Object.create(null) as Record<string, string | null>;
  for (const [column, value] of Object.entries(input)) {
    const spec = columns.get(column);
    if (!spec) return { kind: "hold", reason: "unknown_column" };
    if (value !== null && typeof value !== "string") return { kind: "hold", reason: "invalid_value" };
    if (spec.destination === "structure_only" && value !== null && value.trim() !== "") return { kind: "hold", reason: "unexpected_structural_value" };
    values[column] = value;
  }
  return { kind: "ready", values: Object.freeze(values) };
}

/** Classificação conservadora: somente contas explicitamente abertas são candidatas a trabalho. */
export function classifyLegacyM04Row(input: { readonly table: string; readonly state: string; readonly isTest: boolean }): "work" | "history" | "hold" {
  if (input.isTest || (input.table !== "contas" && input.table !== "conta_corrente")) return "hold";
  if (input.state === "open") return "work";
  if (input.state === "closed" || input.state === "cancelled" || input.state === "deleted") return "history";
  return "hold";
}

/** Valida o conjunto completo antes de produzir qualquer relatório financeiro. */
export function validateLegacyM04Entries(ids: readonly string[]): readonly string[] {
  const expected = new Set<string>(LEGACY_M04_ENTRY_IDS);
  const seen = new Set<string>();
  if (ids.length !== expected.size) throw new Error("legacy_m04_entry_count");
  for (const id of ids) {
    if (!expected.has(id) || seen.has(id)) throw new Error(`legacy_m04_entry_invalid:${id}`);
    seen.add(id);
  }
  return Object.freeze([...ids]);
}

export type LegacyM04AccountAmountProjection =
  | { readonly kind: "ready"; readonly original: string; readonly cents: bigint }
  | { readonly kind: "empty"; readonly original: string | null | undefined }
  | { readonly kind: "hold"; readonly reason: "invalid_money"; readonly original: string };

/** Projeção pura: não promove o valor nem altera o registro de origem. */
export function projectLegacyM04AccountAmount(value: string | null | undefined): LegacyM04AccountAmountProjection {
  try {
    const cents = legacyM04MoneyToCents(value);
    if (cents === null) return { kind: "empty", original: value };
    return { kind: "ready", original: value!, cents };
  } catch {
    return { kind: "hold", reason: "invalid_money", original: value! };
  }
}

export type LegacyM04AccountRowProjection =
  | { readonly kind: "ready"; readonly values: Readonly<Record<string, string | null>>; readonly amount?: Exclude<LegacyM04AccountAmountProjection, { kind: "hold" }> }
  | { readonly kind: "hold"; readonly reason: string; readonly original: Readonly<Record<string, unknown>> };

/** Compõe leitura e conversão sem efeitos externos nem gravação de dinheiro. */
const M04_ROW_AMOUNT_COLUMNS: Readonly<Record<string, string>> = Object.freeze({
  contas: "ct_valor",
  conta_corrente: "cc_valor",
});

/** Compõe leitura e conversão sem efeitos externos nem gravação de dinheiro. `table` padrão = porta C. */
export function projectLegacyM04AccountRow(
  plan: readonly LegacyColumnPlan[], input: Readonly<Record<string, unknown>>,
  table: "contas" | "conta_corrente" = "contas",
): LegacyM04AccountRowProjection {
  const read = readLegacyM04Columns(plan, table, input);
  if (read.kind === "hold") return { ...read, original: input };
  const amountColumn = M04_ROW_AMOUNT_COLUMNS[table]!;
  if (!Object.hasOwn(read.values, amountColumn)) return { kind: "ready", values: read.values };
  const amount = projectLegacyM04AccountAmount(read.values[amountColumn]);
  if (amount.kind === "hold") return { kind: "hold", reason: amount.reason, original: input };
  return { kind: "ready", values: read.values, amount };
}

const M04_ENTRY_DESCRIPTIONS: Readonly<Record<string, string>> = Object.freeze({"E-014": "CadBancos.php grava bancos", "E-017": "CadClientes.php grava pessoas", "E-019": "CadColaboradores.php grava pessoas", "E-025": "CadFornecedores.php grava log", "E-026": "CadFornecedores.php grava pessoas", "E-071": "CaixaAbrir.php grava bancos", "E-072": "CaixaAbrir.php grava log", "E-075": "FatNotaEntrada.php grava caixa_aberto", "E-080": "FatOrdemServico.php grava caixa_aberto", "E-085": "FinLancaDespesa.php grava bancos", "E-086": "FinLancaDespesa.php grava caixa_aberto", "E-087": "FinLancaDespesa.php grava contas", "E-089": "FinLancaDespesa.php grava log", "E-091": "FinLancaDespesa2.php grava bancos", "E-092": "FinLancaDespesa2.php grava caixa_aberto", "E-093": "FinLancaDespesa2.php grava contas", "E-095": "FinLancaDespesa2.php grava log", "E-097": "FinMovCaixa.php grava bancos", "E-098": "FinMovCaixa.php grava log", "E-099": "Modal/CaixaAbrir.php grava bancos", "E-100": "Modal/CaixaAbrir.php grava log", "E-152": "logs.php grava bancos", "E-195": "veicNotificar.php grava bancos"});

/** Compila o inventário descritivo; não executa os destinos das entradas. */
export function compileLegacyM04EntryPlan(entries: readonly { readonly id: string; readonly description: string }[]): readonly { readonly id: string; readonly description: string }[] {
  validateLegacyM04Entries(entries.map((entry) => entry.id));
  return Object.freeze(entries.map((entry) => {
    if (M04_ENTRY_DESCRIPTIONS[entry.id] !== entry.description) throw new Error(`legacy_m04_entry_destination:${entry.id}`);
    return Object.freeze({ ...entry });
  }));
}

export function legacyM04EntryInventory() {
  return LEGACY_M04_ENTRY_IDS.map((id) => ({ id, description: M04_ENTRY_DESCRIPTIONS[id]! }));
}

export function m04RetentionReasons(reason: string): string[] {
  return reason.split(";").filter((part) => part.startsWith("m04_"))
    .flatMap((part) => part.slice(4).split("+"))
    .filter((motive) => motive === "conflito_de_cadastro" || Object.hasOwn(M04_HOLD_CODES, motive));
}
