// vfd-005, pagInicial_Patio.php (gerarpdfVist): primeira página, em pontos A4.
// Coluna original, rótulo impresso, x do rótulo, x da resposta, y.
export const ENTRY_LEGACY_INSPECTION_SLOTS = [
  ["vi_pneus_dianteiros", "Pneus Dianteiros:", 30, 110, 260],
  ["vi_pneus_traseiros", "Pneus Traseiros:", 130, 220, 260],
  ["vi_retrovisor_eletrico", "Retrovisor Elétrico:", 250, 350, 260],
  ["vi_retrovisor_comum", "Retrovisor Comum:", 370, 455, 260],
  ["vi_frisos_laterais", "Frisos Laterais:", 475, 555, 260],
  ["vi_farol_milha", "Farol de Milha:", 30, 110, 270],
  ["vi_farol_neblina", "Farol de Neblina:", 130, 220, 270],
  ["vi_rodas_liga", "Rodas de Liga:", 250, 350, 270],
  ["vi_rodas_aco", "Rodas de Aço:", 370, 455, 270],
  ["vi_calotas", "Calotas:", 475, 555, 270],
  ["vi_chaves", "Chaves de Ignição:", 30, 110, 280],
  ["vi_chave_codificada", "Chave Codificada:", 130, 220, 280],
  ["vi_bateria", "Bateria:", 250, 350, 280],
  ["vi_radio", "Rádio:", 370, 455, 280],
  ["vi_radio_cd_player", "Rádio CD Player:", 475, 555, 280],
  ["vi_radio_transmissor", "Rádio Transmissor:", 30, 110, 290],
  ["vi_caixa_selada", "Caixa Selada:", 130, 220, 290],
  ["vi_painel_digital", "Painel Digital:", 250, 350, 290],
  ["vi_painel_analogico", "Painel Analógico:", 370, 455, 290],
  ["vi_geladeira", "Geladeira:", 475, 555, 290],
  ["vi_cozinha", "Cozinha:", 30, 110, 300],
  ["vi_acendedor_cigarro", "Acendedor de Cigarro:", 130, 220, 300],
  ["vi_alto_falantes", "Alto-Falantes:", 250, 350, 300],
  ["vi_amplificador", "Amplificador:", 370, 455, 300],
  ["vi_antena_eletrica", "Antena Elétrica:", 475, 555, 300],
  ["vi_antena_comum", "Antena Comum:", 30, 110, 310],
  ["vi_antena_interna", "Antena Interna:", 130, 220, 310],
  ["vi_console", "Console:", 250, 350, 310],
  ["vi_tapetes", "Tapetes:", 370, 455, 310],
  ["vi_tampao_traseiro", "Tampão Traseiro:", 475, 555, 310],
  ["vi_buzina_ar_eletrica", "Buzina Ar/Elétrica:", 30, 110, 320],
  ["vi_banco_dianteiro_d", "Banco Dianteiro Direito:", 130, 220, 320],
  ["vi_banco_dianteiro_e", "Banco Dianteiro Esquerdo:", 250, 350, 320],
  ["vi_banco_traseiro", "Banco Traseiro:", 370, 455, 320],
  ["vi_alarme", "Alarme:", 475, 555, 320],
  ["vi_extintor", "Extintor:", 30, 110, 330],
  ["vi_estepe", "Estepe:", 130, 220, 330],
  ["vi_triangulo", "Triângulo:", 250, 350, 330],
  ["vi_macaco", "Macaco:", 370, 455, 330],
  ["vi_protecao_carter", "Protetor de Cárter:", 475, 555, 330],
  ["vi_suspensao", "Suspensão:", 30, 110, 340],
  ["vi_interclima", "Interclima:", 130, 220, 340],
  ["vi_ar_condicionado", "Ar Condicionado:", 250, 350, 340],
  ["vi_tacografo", "Tacógrafo:", 370, 455, 340],
  ["vi_rodoar", "Rodoar:", 475, 555, 340],
  ["vi_localizador_gps", "Localizador/GPS:", 30, 110, 350],
  ["vi_documentos", "Documentos:", 130, 220, 350],
  ["vi_compart_motor", "Compartimento do Motor:", 250, 350, 350],
  ["vi_etiq_batente_porta", "Etiqueta Batente Porta:", 370, 455, 350],
  ["vi_etiq_assoalho", "Etiqueta Assoalho:", 475, 555, 350],
  ["vi_gravacao_vis_vidro_d", "Gravação Vidro D.:", 30, 110, 360],
  ["vi_gravacao_vis_vidro_t", "Gravação Vidro T.:", 130, 220, 360],
  ["vi_gravacao_vis_vidro_dd", "Gravação Vidro D. D.:", 250, 350, 360],
  ["vi_gravacao_vis_vidro_de", "Gravação Vidro D. E.:", 370, 455, 360],
  ["vi_gravacao_vis_vidro_td", "Gravação Vidro T. D.:", 475, 555, 360],
  ["vi_gravacao_vis_vidro_te", "Gravação Vidro T. E.:", 30, 110, 370],
  ["vi_placa_lacre", "Lacre Placa:", 130, 220, 370],
  ["vi_motor", "Motor:", 250, 350, 370],
  ["vi_cambio", "Cambio:", 370, 455, 370],
  ["vi_chave_roda", "Chave de Roda:", 475, 555, 370],
  ["vi_quantcombustivel", "Quant. Combustível:", 30, 110, 380],
  ["vi_nmotor", "Numero do Motor:", 250, 350, 380],
] as const;

export const ENTRY_LEGACY_VEHICLE_SLOTS = [
  [30, 75, 150], // Origem:
  [160, 200, 150], // Motorista:
  [310, 350, 150], // Data:
  [440, 470, 150], // Hora:
  [30, 75, 160], // Plataforma:
  [160, 200, 160], // Condutor:
  [310, 350, 160], // Tipo:
  [30, 75, 170], // Contato:
  [160, 200, 170], // Ano:
  [310, 350, 170], // Cor:
  [440, 470, 170], // Marca:
  [30, 75, 180], // Modelo:
  [310, 350, 180], // Chassi:
  [440, 470, 180], // Km:
  [30, 75, 190], // DRV:
  [160, 200, 190], // Placa:
  [310, 350, 190], // Renavam:
  [440, 470, 190], // Destino:
  [30, 75, 200], // Motivo:
] as const;
