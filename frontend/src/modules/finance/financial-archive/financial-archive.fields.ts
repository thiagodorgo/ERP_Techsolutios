import { formatLegacyCivilDate, isLegacyMarked, legacySourceLabel } from "../../legacy-archive/legacy-archive.labels";
import type { LegacyArchiveRecord } from "../../legacy-archive/legacy-archive.types";
import { formatBRL } from "../titles/financial-titles.adapter";

// B-LEG-M04-07 (07g) — o que o Financeiro mostra do sistema antigo. Lista FECHADA: fonte ou campo que não está aqui não
// aparece, mesmo que o servidor o devolva. Ficam de fora, de propósito: chave Pix, linha digitável, código de barras,
// endereço do boleto, corpo bruto da nota (`df_json`) e tudo o que o servidor já troca por "credencial removida".

/**
 * Como o valor está guardado no arquivo. `cents` = centavos inteiros em texto (as colunas de dinheiro que a importação
 * converteu); `hundredths` = a mesma conversão numa quantidade; `money` = reais com ponto, como veio do sistema antigo.
 * Valor fora do formato esperado sai como veio, nunca convertido no palpite.
 */
type FieldKind = "text" | "cents" | "money" | "hundredths" | "percent" | "date" | "flag";

type ArchiveField = { readonly key: string; readonly label: string; readonly kind?: FieldKind };

export type ArchiveSourceView = {
  readonly key: string;
  /** Campos que dão nome à linha, na ordem de preferência. */
  readonly title: readonly string[];
  readonly amount?: string;
  readonly fields: readonly ArchiveField[];
};

const DELETED = "Excluído no sistema antigo";

export const FINANCIAL_ARCHIVE_SOURCES: readonly ArchiveSourceView[] = [
  {
    key: "conta_corrente",
    title: ["cc_docto", "cc_id"],
    amount: "cc_saldo",
    fields: [
      { key: "cc_docto", label: "Documento" },
      { key: "cc_status_nome", label: "Situação da cobrança" },
      { key: "cc_saldo", label: "Saldo", kind: "cents" },
      { key: "cc_plataforma", label: "Plataforma" },
      { key: "card_last4", label: "Cartão" },
      { key: "cc_cart_cod_autorizacao", label: "Código de autorização" },
      { key: "cc_idtransaction", label: "Número da transação" },
    ],
  },
  {
    key: "contas",
    title: ["ct_id"],
    fields: [
      { key: "ct_id", label: "Número da conta" },
      { key: "ct_plataforma", label: "Plataforma" },
      { key: "ct_idtransaction", label: "Número da transação" },
    ],
  },
  {
    key: "documentos_fiscais",
    title: ["df_nome", "df_numero"],
    amount: "df_valor",
    fields: [
      { key: "df_tipo", label: "Tipo" },
      { key: "df_numero", label: "Número" },
      { key: "df_emissao", label: "Emissão", kind: "date" },
      { key: "df_nome", label: "Tomador" },
      { key: "df_status", label: "Situação" },
      { key: "df_serv", label: "Serviço" },
      { key: "df_valor", label: "Valor", kind: "money" },
      { key: "df_placa", label: "Placa" },
      { key: "df_modelo", label: "Modelo" },
      { key: "df_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "itens_planilha_setor",
    title: ["its_descricao", "its_id"],
    amount: "its_valor",
    fields: [
      { key: "its_descricao", label: "Item" },
      { key: "its_tipo_cobranca", label: "Forma de cobrança" },
      { key: "its_valor", label: "Valor", kind: "cents" },
      { key: "its_valor_novo", label: "Valor novo", kind: "cents" },
      { key: "its_setor", label: "Código antigo do setor" },
      { key: "its_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "itens_planilha",
    title: ["it_descricao", "it_id"],
    fields: [
      { key: "it_descricao", label: "Item" },
      { key: "it_franquia", label: "Franquia", kind: "hundredths" },
      { key: "it_cobranca_max", label: "Quantidade máxima cobrada", kind: "hundredths" },
      { key: "it_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "patios_planilha",
    title: ["pap_descricao", "pap_id"],
    amount: "pap_valor",
    fields: [
      { key: "pap_descricao", label: "Item" },
      { key: "pap_tipo_cobranca", label: "Forma de cobrança" },
      { key: "pap_valor", label: "Valor", kind: "cents" },
      { key: "pap_patio", label: "Código antigo do pátio" },
      { key: "pap_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "auto_socorro_planilha",
    title: ["asp_descricao", "asp_id"],
    amount: "asp_valor",
    fields: [
      { key: "asp_descricao", label: "Item" },
      { key: "asp_tipo_cobranca", label: "Forma de cobrança" },
      { key: "asp_valor", label: "Valor", kind: "cents" },
      { key: "asp_auto_socorro", label: "Código antigo do guincho" },
      { key: "asp_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "itens_planilha_setor_antiga",
    title: ["its_descricao", "its_id"],
    amount: "its_valor",
    fields: [
      { key: "its_descricao", label: "Item" },
      { key: "its_tipo_cobranca", label: "Forma de cobrança" },
      { key: "its_valor", label: "Valor", kind: "money" },
      { key: "its_valor_novo", label: "Valor novo", kind: "money" },
      { key: "its_setor", label: "Código antigo do setor" },
      { key: "its_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "patio_split",
    title: ["ps_nome_pessoa", "ps_id"],
    fields: [
      { key: "ps_nome_pessoa", label: "Quem recebe" },
      { key: "ps_perc", label: "Parte", kind: "percent" },
      { key: "ps_patio", label: "Código antigo do pátio" },
      { key: "ps_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "itens_planilha_setor_split",
    title: ["ips_id"],
    fields: [
      { key: "ips_id", label: "Número do registro" },
      { key: "ips_perc", label: "Parte", kind: "percent" },
      { key: "ips_patio", label: "Código antigo do pátio" },
      { key: "ips_apagado", label: DELETED, kind: "flag" },
    ],
  },
  {
    key: "plataforma",
    title: ["pl_nome", "pl_id"],
    fields: [
      { key: "pl_nome", label: "Plataforma" },
      { key: "pl_tx_pix", label: "Taxa do Pix" },
      { key: "pl_tx_cart_cred", label: "Taxa do cartão de crédito" },
      { key: "pl_tx_boleto", label: "Taxa do boleto" },
    ],
  },
  {
    key: "plataforma_valores",
    title: ["pv_desc_servico", "pv_cod_servico", "pv_id"],
    amount: "pv_valor",
    fields: [
      { key: "pv_desc_servico", label: "Serviço" },
      { key: "pv_cod_servico", label: "Código do serviço" },
      { key: "pv_valor", label: "Valor", kind: "cents" },
    ],
  },
  {
    key: "tabela_servicos",
    title: ["ts_descricao", "ts_id"],
    fields: [
      { key: "ts_descricao", label: "Serviço" },
      { key: "ts_cod_nac", label: "Código nacional" },
      { key: "ts_cod_munic", label: "Código municipal" },
      { key: "ts_cnae", label: "Atividade econômica (CNAE)" },
      { key: "ts_apagado", label: DELETED, kind: "flag" },
    ],
  },
];

const decimal = (value: number) => value.toLocaleString("pt-BR", { maximumFractionDigits: 2 });

export function archiveValueText(value: unknown, kind: FieldKind = "text"): string | null {
  if (value === null || value === undefined || typeof value === "object") return null;
  const raw = String(value).trim();
  if (raw === "") return null;
  if (kind === "flag") return isLegacyMarked(value) ? "Sim" : "Não";
  if (kind === "date") return formatLegacyCivilDate(raw);
  const integer = /^-?\d{1,15}$/.test(raw);
  const number = /^-?\d{1,13}(?:\.\d{1,4})?$/.test(raw);
  if (kind === "cents") return integer ? formatBRL(Number(raw) / 100) : raw;
  if (kind === "hundredths") return integer ? decimal(Number(raw) / 100) : raw;
  if (kind === "money") return number ? formatBRL(Number(raw)) : raw;
  if (kind === "percent") return number ? `${decimal(Number(raw))}%` : raw;
  return raw;
}

export type ArchiveLine = {
  readonly id: string;
  readonly date: string | null;
  readonly periodState: string;
  readonly recordClass: string;
  readonly importedAt: string;
  readonly title: string;
  readonly amount: string | null;
  readonly fields: readonly { readonly label: string; readonly value: string }[];
};

/** Só o que a lista fechada nomeia sai do registro; o resto do conteúdo não chega à tela. */
export function archiveLine(source: ArchiveSourceView, record: LegacyArchiveRecord): ArchiveLine {
  const text = (key: string) => {
    const field = source.fields.find((item) => item.key === key);
    return Object.hasOwn(record.payload, key) ? archiveValueText(record.payload[key], field?.kind) : null;
  };
  const named = source.title.map((key) => ({ key, value: text(key) })).find((item) => item.value !== null);
  return {
    id: record.id,
    date: record.businessDate,
    periodState: record.periodState,
    recordClass: record.recordClass,
    importedAt: record.importedAt,
    title: named ? (named.key.endsWith("_id") ? `Registro nº ${named.value}` : named.value!) : legacySourceLabel(source.key),
    amount: source.amount ? text(source.amount) : null,
    fields: source.fields.flatMap((field) => {
      const value = text(field.key);
      return value === null ? [] : [{ label: field.label, value }];
    }),
  };
}
