/** Fontes financeiras antigas; a lista não habilita a leitura ou a importação. */
export const M03_ARCHIVE_FINANCIAL_SOURCES = [
  "auto_socorro_planilha", "conta_corrente", "contas", "itens_planilha",
  "itens_planilha_setor", "patios_planilha", "plataforma", "plataforma_pessoa",
  "plataforma_valores", "tipo_veiculo", "veiculos", "veiculos_adicional",
  "veiculos_custo", "veiculos_itens",
] as const;

export type M03SourceTable = (typeof M03_ARCHIVE_FINANCIAL_SOURCES)[number];
