import type { ChecklistComponentType } from "./checklist.types.js";
import type { YardVehicleInspectionType } from "./yard-checklist.types.js";

type YardChecklistSource = { readonly table: string; readonly columns: readonly string[] };

const CURRENT_SOURCES: Readonly<Record<YardVehicleInspectionType, YardChecklistSource>> = {
  CAR: {
    table: "vistoriacarro",
    columns: `vi_id vi_id_veic tipo vi_placa vi_chave_ignicao vi_painel vi_tacografo vi_radio vi_auto_falante vi_banco_d vi_banco_t vi_retrovisor_d vi_retrovisor_e vi_farol_d vi_farol_t vi_lanterna_d vi_lanterna_e vi_paralama_d vi_paralama_t vi_parabrisa vi_limp_parabrisa vi_buzina vi_vidros_ld_let vi_vidros_td_tet vi_vidros_t vi_retrovisor_c vi_pneus_t_d vi_pneus_t_e vi_roda_liga vi_roda_aco vi_antena vi_estepe vi_triangulo vi_macaco vi_chave_rodas vi_obs vi_assinatura vi_data vi_hora vi_es vi_usuario vi_km vi_qntcombustivel vi_vidros_d vi_grav_vidros_d vi_grav_vidros_t vi_placa_tras vi_amplificador vi_caixa_selada vi_vidros_e vi_grav_vidros_e vi_banco_e vi_painel_dig vi_bateria vi_motor vi_assinatura_responsavel`.split(" "),
  },
  MOTORCYCLE: {
    table: "vistoriamoto",
    columns: `vi_id vi_id_veic tipo vi_km vi_qntcombustivel vi_painel vi_chave_ignicao vi_suporte_celular vi_espelho_retrovisor vi_retrovisor_esq vi_manete vi_manete_esq vi_antena vi_farol_d vi_seta_diant vi_seta_diant_esq vi_paralama_d vi_pneu_d vi_roda_liga vi_roda_ferro vi_buzina vi_motor_ld vi_transmissao vi_escapamento vi_banco vi_bau vi_pneu_t vi_farol_tras vi_seta_tras vi_seta_tras_esq vi_paralama_t vi_placa vi_obs vi_assinatura vi_assinatura_responsavel vi_data vi_hora vi_es vi_usuario`.split(" "),
  },
  TRUCK: {
    table: "vistoriacaminhao",
    columns: `vi_id vi_id_veic tipo vi_placa vi_chave_ignicao vi_painel vi_tacografo vi_radio vi_banco_d vi_banco_t vi_retrovisor_d vi_retrovisor_e vi_farol_d vi_farol_e vi_calotas vi_alerta_d vi_alerta_e vi_lanterna_d vi_lanterna_e vi_paralama_d vi_paralama_e vi_parabrisa vi_limp_parabrisa vi_buzina vi_vidros_ld_let vi_vidros_td_tet vi_retrovisor_c vi_vidros_t vi_pneus_t_d vi_pneus_t_e vi_roda_liga vi_roda_aco vi_antena vi_estepe vi_chave_rodas vi_triangulo vi_macaco vi_climatizador vi_modulo vi_extintor vi_obs vi_assinatura vi_data vi_hora vi_es vi_usuario vi_ass_cliente vi_km vi_qntcombustivel vi_vidros_d vi_vidros_e vi_grav_vidros_d vi_grav_vidros_e vi_grav_vidros_t vi_placa_tras vi_amplificador vi_caixa_selada vi_tanque vi_banco_e vi_bateria vi_motor vi_assinatura_responsavel`.split(" "),
  },
  TRAILER: {
    table: "vistoriareboque",
    columns: `vi_id vi_id_veic tipo vi_placa vi_lateral_d vi_lateral_e vi_alerta_d_e vi_alerta_t_e vi_lanterna_d vi_lanterna_e vi_pneus_l_e vi_pneus_l_d vi_pneus_t_d vi_pneus_t_e vi_cozinha vi_geladeira vi_caixaferramentas vi_gas vi_obs vi_assinatura vi_data vi_hora vi_es vi_usuario vi_estepe vi_assinatura_responsavel`.split(" "),
  },
};

// As duas épocas antigas não distinguiam o formulário de forma confiável. O vocabulário integral é preservado
// no modelo de automóvel, que é o formulário geral mais amplo; a carga histórica continua sendo do M02-15/M14.
const OLD_CAR_SOURCES: readonly YardChecklistSource[] = [
  {
    table: "vistoria",
    columns: `vev_id vev_id_veiculo vev_auto_socorro vev_localidade vev_marca vev_modelo vev_quant_portas vev_ano_veiculo vev_placa_veiculo vev_cor_veiculo vev_tipo_combustivel vev_quant_combustivel vev_km vev_chave vev_data_vistoria vev_estado_pneu vev_vd_blindado vev_direcao vev_motor_partida vev_triangulo vev_vidro_frente vev_vidro_traseiro vev_banco vev_macaco vev_prob_motor vev_chave_roda vev_rodas vev_crlv vev_sensor_re vev_cambio vev_estepe vev_som vev_lataria vev_grade vev_chave_reserva vev_tapecaria vev_manual vev_airbag vev_abs vev_pmotor vev_teto_solar vev_ar vev_delaminado vev_chassi_ox vev_capo vev_parabrisa vev_limp_parabrisa vev_tem_chave vev_chassi_remarcado vev_parachoque_d vev_farol_e vev_farol_milha_e vev_farol_milha_d vev_lanterna_dianteiro_e vev_farol_d vev_lanterna_dianteiro_d vev_paralama_dianteiro_d vev_retrovisor_direito vev_porta_dianteiro_d vev_porta_traseira_d vev_lateral_traseiro_d vev_vidro_lateral_d vev_roda_dianteira_d vev_roda_traseira_d vev_pneu_dianteiro_d vev_pneu_traseiro_d vev_lanterna_traseiro_d vev_lanterna_traseiro_e vev_capo_traseiro vev_parachoque_t vev_lateral_traseiro_e vev_vidro_lateral_e vev_porta_traseira_e vev_porta_dianteira_e vev_retrovisor_e vev_paralama_dianteiro_e vev_pneu_dianteiro_e vev_pneu_traseiro_e vev_roda_dianteira_e vev_roda_traseira_e vev_teto vev_banco_dianteiro_d vev_banco_traseiro vev_banco_dianteiro_e vev_painel_instrumentos vev_forracao_porta_d_d vev_forracao_porta_d_e vev_forracao_porta_t_d vev_forracao_porta_t_e vev_pintura vev_bateria vev_valor_veiculo vev_obs vev_es vev_frisos_laterais`.split(" "),
  },
  {
    table: "vistoria1",
    columns: `vi_id vi_id_veiculo vi_es vi_data vi_hora vi_pneus_dianteiros vi_pneus_traseiros vi_retrovisor_eletrico vi_retrovisor_comum vi_frisos_laterais vi_farol_milha vi_farol_neblina vi_rodas_liga vi_rodas_aco vi_calotas vi_chaves vi_chave_codificada vi_bateria vi_radio vi_radio_cd_player vi_radio_transmissor vi_caixa_selada vi_painel_digital vi_painel_analogico vi_geladeira vi_cozinha vi_acendedor_cigarro vi_alto_falantes vi_amplificador vi_antena_eletrica vi_antena_comum vi_antena_interna vi_console vi_tapetes vi_tampao_traseiro vi_buzina_ar_eletrica vi_banco_dianteiro_d vi_banco_dianteiro_e vi_banco_traseiro vi_alarme vi_extintor vi_estepe vi_triangulo vi_macaco vi_protecao_carter vi_suspensao vi_interclima vi_ar_condicionado vi_tacografo vi_rodoar vi_localizador_gps vi_documentos vi_compart_motor vi_etiq_batente_porta vi_etiq_assoalho vi_gravacao_vis_vidro_d vi_gravacao_vis_vidro_t vi_gravacao_vis_vidro_dd vi_gravacao_vis_vidro_de vi_gravacao_vis_vidro_td vi_gravacao_vis_vidro_te vi_placa_lacre vi_motor vi_cambio vi_chave_roda vi_km vi_nchassi vi_nmotor vi_quantcombustivel vi_obs`.split(" "),
  },
];

// B-LEG-M02-15a (E2.3-D1) — lista somente leitura das fontes legadas: tabela, tipo de veículo e colunas.
// Exportação do que já existe acima; nenhum componente, chave ou rótulo muda. O projetor M02 e os
// testes da 15a leem as fontes daqui — nunca de lista própria.
export type YardChecklistSourceTable = {
  readonly table: string;
  readonly vehicleInspectionType: YardVehicleInspectionType;
  readonly columns: readonly string[];
};

export const YARD_CHECKLIST_SOURCE_TABLES: readonly YardChecklistSourceTable[] = [
  ...OLD_CAR_SOURCES.map((source) => ({
    table: source.table,
    vehicleInspectionType: "CAR" as const,
    columns: source.columns,
  })),
  { table: CURRENT_SOURCES.CAR.table, vehicleInspectionType: "CAR", columns: CURRENT_SOURCES.CAR.columns },
  { table: CURRENT_SOURCES.MOTORCYCLE.table, vehicleInspectionType: "MOTORCYCLE", columns: CURRENT_SOURCES.MOTORCYCLE.columns },
  { table: CURRENT_SOURCES.TRUCK.table, vehicleInspectionType: "TRUCK", columns: CURRENT_SOURCES.TRUCK.columns },
  { table: CURRENT_SOURCES.TRAILER.table, vehicleInspectionType: "TRAILER", columns: CURRENT_SOURCES.TRAILER.columns },
];

const TECHNICAL_COLUMNS = new Set([
  "vi_id", "vi_id_veic", "vi_id_veiculo", "vev_id", "vev_id_veiculo", "tipo", "vi_data", "vi_hora",
  "vi_es", "vi_usuario", "vev_data_vistoria", "vev_es",
]);

export type YardChecklistCatalogComponent = {
  readonly key: string;
  readonly label: string;
  readonly type: ChecklistComponentType;
  readonly config: Readonly<Record<string, unknown>>;
  readonly sourceTable: string;
  readonly sourceColumn: string;
};

export type YardChecklistTemplateDefinition = {
  readonly vehicleInspectionType: YardVehicleInspectionType;
  readonly name: string;
  readonly components: readonly YardChecklistCatalogComponent[];
};

function componentFromSource(source: YardChecklistSource, column: string): YardChecklistCatalogComponent {
  const signature = column.includes("assinatura") || column === "vi_ass_cliente";
  const observation = /(km|combust|obs|nchassi|nmotor|localidade|marca|modelo|portas|ano_|placa|cor_|valor_)/.test(column);
  const type: ChecklistComponentType = signature ? "signature" : observation ? "observation" : "single_choice";
  return {
    key: `${source.table}.${column}`,
    label: column.replace(/^(vi|vev)_/, "").replaceAll("_", " ").replace(/^./, (value) => value.toUpperCase()),
    type,
    config:
      type === "single_choice"
        ? { options: ["S", "N", "A"], labels: { S: "Sim", N: "Não", A: "Avariado" } }
        : type === "signature"
          ? {
              requireName: true,
              signatureRole:
                column === "vi_assinatura" ? "inspector" : "responsible",
            }
          : { multiline: column.includes("obs"), maxLength: 1000 },
    sourceTable: source.table,
    sourceColumn: column,
  };
}

function componentsFor(type: YardVehicleInspectionType): readonly YardChecklistCatalogComponent[] {
  const sources = type === "CAR" ? [CURRENT_SOURCES.CAR, ...OLD_CAR_SOURCES] : [CURRENT_SOURCES[type]];
  return sources.flatMap((source) =>
    source.columns.filter((column) => !TECHNICAL_COLUMNS.has(column)).map((column) => componentFromSource(source, column)),
  );
}

export const YARD_CHECKLIST_TEMPLATE_DEFINITIONS: readonly YardChecklistTemplateDefinition[] = [
  { vehicleInspectionType: "CAR", name: "Vistoria de pátio — Automóvel", components: componentsFor("CAR") },
  { vehicleInspectionType: "MOTORCYCLE", name: "Vistoria de pátio — Motocicleta", components: componentsFor("MOTORCYCLE") },
  { vehicleInspectionType: "TRUCK", name: "Vistoria de pátio — Caminhão", components: componentsFor("TRUCK") },
  { vehicleInspectionType: "TRAILER", name: "Vistoria de pátio — Reboque", components: componentsFor("TRAILER") },
];
