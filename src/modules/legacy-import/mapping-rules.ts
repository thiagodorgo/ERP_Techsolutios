// B-LEG-M14-04 — censo compilado das 44 colunas classificadas como correspondência no inventário
// canônico do B-LEG-M14-01. A lista é deliberadamente exata: item extra também é erro de paridade.
export const LEGACY_RECORD_MAP_RULE_IDS = [
  "itens_planilha_setor_antiga.its_empresa",
  "webhook.wh_id",
  "webhook.wh_idtransaction",
  "webhook.wh_referencia",
  "log.lg_id",
  "log.lg_empresa",
  "log.lg_matriz",
  "log_navegacao.lg_id",
  "log_navegacao.lg_empresa",
  "log_navegacao.lg_matriz",
  "perfil.pe_id",
  "perfil.pe_empresa",
  "perfil.pe_cod",
  "duvidas.dv_id",
  "duvidas.dv_empresa",
  "mensagens.ms_id",
  "mensagens.ms_empresa",
  "ramos.rm_cod",
  "bloqueios.bl_id",
  "bloqueios.bl_descricao",
  "imobilizado_veiculos.iv_id",
  "origem_veiculos_uf.ovu_id",
  "origem_veiculos_uf.ovu_origem",
  "origem_veiculos_uf.ovu_uf",
  "situacoes.st_id",
  "situacoes.st_descricao",
  "status_notificacao.sn_id",
  "status_notificacao.sn_empresa",
  "status_notificacao.sn_descricao",
  "status_notificacao.sn_apagado",
  "status_veiculos.sv_id",
  "status_veiculos.sv_descricao",
  "status_veiculos.sv_empresa",
  "status_veiculos.sv_apagado",
  "tipo_veiculo_empresa.tve_id",
  "tipo_veiculo_empresa.tve_empresa",
  "tipo_veiculo_empresa.tve_tipo_app",
  "tipo_veiculo_empresa.tve_tipo_veiculo",
  "tipo_veiculo_empresa.tve_apagado",
  "tipo_veiculo_fipe.tp_id",
  "tipo_veiculo_fipe.tp_descricao",
  "fotos.ft_id",
  "fotos.ft_id_atendimento",
  "fotos.ft_empresa",
] as const;

export type LegacyRecordMapRuleId = (typeof LEGACY_RECORD_MAP_RULE_IDS)[number];

export type LegacyRecordMapRule = {
  readonly itemId: LegacyRecordMapRuleId;
  readonly sourceTable: string;
  readonly sourceColumn: string;
  readonly structureOnly: boolean;
};

export const LEGACY_RECORD_MAP_RULES: readonly LegacyRecordMapRule[] = Object.freeze(
  LEGACY_RECORD_MAP_RULE_IDS.map((itemId) => {
    const separator = itemId.indexOf(".");
    return Object.freeze({
      itemId,
      sourceTable: itemId.slice(0, separator),
      sourceColumn: itemId.slice(separator + 1),
      structureOnly: itemId.startsWith("log_navegacao."),
    });
  }),
);

export function compareLegacyRecordMapRuleIds(actual: readonly string[]): {
  readonly missing: readonly LegacyRecordMapRuleId[];
  readonly unknown: readonly string[];
} {
  const actualSet = new Set(actual);
  const expectedSet = new Set<string>(LEGACY_RECORD_MAP_RULE_IDS);
  return {
    missing: LEGACY_RECORD_MAP_RULE_IDS.filter((itemId) => !actualSet.has(itemId)),
    unknown: [...actualSet].filter((itemId) => !expectedSet.has(itemId)).sort(),
  };
}
