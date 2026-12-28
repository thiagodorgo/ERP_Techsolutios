// B-GRV-CARGA-EXCLUIDOS (F2) — toda coluna de exclusão do sistema antigo, e o que cada importador faz com ela.
//
// O antigo não apagava linha: marcava `*_apagado = 'S'` e escondia. Importador que ignora a marca traz de volta o que
// a organização excluiu. `tests/b-grv-carga-marcas-guard.test.ts` compara esta lista com o esquema antigo nos dois
// sentidos, prova cada tratamento pelo planejador de verdade e cai se um importador passar a ler tabela sem dono.
//
// `alive` = valores da linha válida, contados no banco de 18/11. A marca nula NÃO quer dizer a mesma coisa em toda
// tabela: em `contas` é linha antiga e válida; em `veiculos` a tela escondia, então só `N` é vivo.

export type LegacyDeletionTreatment =
  /** A linha excluída não cria registro vivo; o original vai ao arquivo. */
  | "fora_do_vivo"
  /** Cria o registro inativo, revogado ou bloqueado. */
  | "inativo"
  /** A tabela só vai ao arquivo histórico, com a marca junto. */
  | "so_arquivo"
  /** Nenhum importador lê a tabela ainda: quem passar a ler tem de tratar a marca e trocar a entrada. */
  | "sem_importador";

export type LegacyDeletionMark = {
  readonly table: string;
  readonly column: string;
  readonly alive: readonly (string | null)[];
  readonly treatment: LegacyDeletionTreatment;
  /** Quem lê a tabela; obrigatório em `fora_do_vivo` e `inativo`. */
  readonly importer?: string;
};

export const M03_CATALOG_DELETION_MARK = {
  table: "itens_planilha", column: "it_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m03",
} as const satisfies LegacyDeletionMark;

export const LEGACY_DELETION_MARKS: readonly LegacyDeletionMark[] = [
  { table: "atendimento_seguradora", column: "at_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "auto_socorro", column: "as_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "auto_socorro_planilha", column: "asp_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "autoridades", column: "au_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "autoridades", column: "au_apagado", alive: ["N"], treatment: "inativo", importer: "m09" },
  { table: "bancos", column: "bc_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "centro_custo", column: "cc_apagado", alive: ["N"], treatment: "so_arquivo" },
  // `cidades` tem duas colunas; o importador lê `cid_apagado`. `cid_apagao` (grafia do antigo) só vai ao arquivo.
  { table: "cidades", column: "cid_apagao", alive: ["N"], treatment: "so_arquivo" },
  { table: "cidades", column: "cid_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "geographic" },
  { table: "contas", column: "ct_apagado", alive: ["N", null], treatment: "so_arquivo" },
  { table: "delegacias", column: "de_apagado", alive: ["N"], treatment: "inativo", importer: "m09" },
  { table: "departamentos", column: "dt_apagado", alive: ["N"], treatment: "inativo", importer: "departments" },
  { table: "documentos_fiscais", column: "df_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "duvidas", column: "dv_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "fotos", column: "ft_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "historico", column: "ht_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "imobilizado_veiculos", column: "iv_apagado", alive: ["N"], treatment: "so_arquivo" },
  // O acervo do M03 (B-LEG-M03-11a) guarda estas planilhas com a marca junto; nenhuma linha vira registro vivo.
  M03_CATALOG_DELETION_MARK,
  { table: "itens_planilha_setor", column: "its_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m03" },
  { table: "itens_planilha_setor_antiga", column: "its_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "itens_planilha_setor_split", column: "ips_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "leilao_classificacao", column: "lc_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "leilao_nome", column: "le_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m06" },
  { table: "leilao_veiculos", column: "lv_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "mensagens", column: "ms_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "motoristas", column: "mt_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "motoristas", column: "mt_apagado", alive: ["N"], treatment: "inativo", importer: "m09" },
  { table: "notificacao", column: "nt_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "notificacao_recebida", column: "nr_apagado", alive: ["N"], treatment: "sem_importador" },
  { table: "origem_conta", column: "oc_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "origem_veiculos", column: "ov_apagado", alive: ["N"], treatment: "sem_importador" },
  { table: "patio_split", column: "ps_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "patios", column: "pa_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m05" },
  { table: "patios", column: "pa_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "patios_planilha", column: "pap_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "perfil", column: "pe_apagado", alive: ["N", null], treatment: "so_arquivo" },
  { table: "pessoas", column: "pe_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "reboques", column: "rb_apagado", alive: ["N"], treatment: "inativo", importer: "m09" },
  { table: "setores", column: "st_apagado", alive: ["N"], treatment: "inativo", importer: "branches" },
  { table: "setores", column: "st_apagado", alive: ["N"], treatment: "inativo", importer: "m09" },
  { table: "status_notificacao", column: "sn_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "status_veiculos", column: "sv_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "tabela_servicos", column: "ts_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "tipo_docto", column: "dc_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "document-types" },
  { table: "tipo_veiculo", column: "tv_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "vehicle-types" },
  { table: "tipo_veiculo_empresa", column: "tve_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "uf_atendida", column: "uf_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "geographic" },
  { table: "uop", column: "uop_apagado", alive: ["N"], treatment: "inativo", importer: "branches" },
  { table: "uop", column: "uop_apagado", alive: ["N"], treatment: "inativo", importer: "m09" },
  { table: "usuarios", column: "us_apagado", alive: ["N", null], treatment: "inativo", importer: "users" },
  { table: "veiculos", column: "ve_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m01" },
  { table: "veiculos", column: "ve_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "veiculos", column: "ve_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "edital" },
  { table: "veiculos_apresentar", column: "ve_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "veiculos_autorizados", column: "va_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "veiculos_autorizados", column: "va_apagado", alive: ["N"], treatment: "inativo", importer: "m09" },
  { table: "veiculos_custo", column: "vc_apagado", alive: ["N"], treatment: "so_arquivo" },
  { table: "veiculos_documentos", column: "vd_apagado", alive: ["N"], treatment: "fora_do_vivo", importer: "m08" },
  { table: "veiculos_fotos", column: "vef_apagado", alive: ["N"], treatment: "sem_importador" },
  { table: "veiculos_itens", column: "vei_apagado", alive: ["N"], treatment: "so_arquivo" },
];

const M08_MARK_COLUMN: ReadonlyMap<string, string> = new Map(
  LEGACY_DELETION_MARKS.filter((mark) => mark.importer === "m08").map((mark) => [mark.table, mark.column]),
);

/**
 * A carga de pessoas (M08) trata a linha como excluída? Mesma régua do M09: `S`, sem caixa nem espaço. Marca vazia ou
 * nula não é exclusão; no `veiculos` ela já segura o processo na carga do M01.
 */
export function isLegacyRowDeleted(table: string, row: Readonly<Record<string, unknown>>): boolean {
  const column = M08_MARK_COLUMN.get(table);
  if (column === undefined) return false;
  const value = row[column];
  return typeof value === "string" && value.trim().toUpperCase() === "S";
}
