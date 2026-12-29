# Inventário de colunas e mídia do legado M02

O inventário B-LEG-M02-15 cobre as 401 colunas classificadas como M02 no esquema esperado. As seis tabelas de vistoria contribuem com 341 colunas, a tabela de fotos contribui com 42 e os 18 satélites completam a conta. A projeção física das seis vistorias inclui outras sete colunas classificadas em M01.

| Origem | Colunas M02 | Colunas lidas pelo projetor de vistorias |
|---|---:|---:|
| `vistoria` | 89 | 95 |
| `vistoria1` | 69 | 70 |
| `vistoriacarro` | 56 | 56 |
| `vistoriamoto` | 39 | 39 |
| `vistoriacaminhao` | 62 | 62 |
| `vistoriareboque` | 26 | 26 |
| `veiculos_fotos` | 42 | — |
| Satélites das outras tabelas | 18 | — |
| **Total** | **401** | **348** |

## Colunas de vistoria

O projetor preserva todas as colunas de cada linha no registro histórico. Para assinaturas preenchidas, grava um marcador no registro e cria um anexo com ingestão pendente. Uma custódia aberta com vínculo inequívoco pode receber uma vistoria concluída de entrada ou saída. Uma coluna vazia não cria resposta. Data, hora, quilometragem e escolhas inválidas ou veículo sem vínculo inequívoco mantêm o original na área de espera. As referências apontam para o catálogo, o [planejamento das linhas](../../src/modules/legacy-import/importers/m02.ts#L273) e os [testes de preservação](../../tests/b-leg-m02-15a-inspections-db.test.ts#L76).

As tabelas abaixo indicam o destino de cada coluna do inventário. As regras de resposta aplicam-se às linhas que chegam à projeção da vistoria.

### `vistoria` (89)

| Coluna | Destino |
|---|---|
| `vev_id` | Origem do registro e do mapa histórico. |
| `vev_id_veiculo` | Resolução do processo pelo veículo; espera se o vínculo não resolve. |
| `vev_auto_socorro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_localidade` | Resposta de observação se preenchida. |
| `vev_quant_portas` | Resposta de observação se preenchida. |
| `vev_tipo_combustivel` | Resposta de observação se preenchida. |
| `vev_quant_combustivel` | Resposta de observação se preenchida. |
| `vev_km` | Quilometragem validada e resposta de observação. |
| `vev_chave` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_data_vistoria` | Data civil, época e data da execução. |
| `vev_estado_pneu` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_vd_blindado` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_direcao` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_motor_partida` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_triangulo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_vidro_frente` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_vidro_traseiro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_banco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_macaco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_prob_motor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_chave_roda` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_rodas` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_crlv` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_sensor_re` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_cambio` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_estepe` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_som` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_lataria` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_grade` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_chave_reserva` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_tapecaria` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_manual` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_airbag` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_abs` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_pmotor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_teto_solar` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_ar` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_delaminado` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_chassi_ox` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_capo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_parabrisa` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_limp_parabrisa` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_tem_chave` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_chassi_remarcado` | Resposta de observação se preenchida. |
| `vev_parachoque_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_farol_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_farol_milha_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_farol_milha_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_lanterna_dianteiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_farol_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_lanterna_dianteiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_paralama_dianteiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_retrovisor_direito` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_porta_dianteiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_porta_traseira_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_lateral_traseiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_vidro_lateral_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_roda_dianteira_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_roda_traseira_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_pneu_dianteiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_pneu_traseiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_lanterna_traseiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_lanterna_traseiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_capo_traseiro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_parachoque_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_lateral_traseiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_vidro_lateral_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_porta_traseira_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_porta_dianteira_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_retrovisor_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_paralama_dianteiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_pneu_dianteiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_pneu_traseiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_roda_dianteira_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_roda_traseira_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_teto` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_banco_dianteiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_banco_traseiro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_banco_dianteiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_painel_instrumentos` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_forracao_porta_d_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_forracao_porta_d_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_forracao_porta_t_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_forracao_porta_t_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_pintura` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_bateria` | Resposta Sim, Não ou Avariado se preenchida. |
| `vev_obs` | Resposta de observação se preenchida. |
| `vev_es` | Sentido no mapa e papel da vistoria (entrada ou saída). |
| `vev_frisos_laterais` | Resposta Sim, Não ou Avariado se preenchida. |

### `vistoria1` (69)

| Coluna | Destino |
|---|---|
| `vi_id` | Origem do registro e do mapa histórico. |
| `vi_id_veiculo` | Resolução do processo pelo veículo; espera se o vínculo não resolve. |
| `vi_es` | Sentido no mapa e papel da vistoria (entrada ou saída). |
| `vi_data` | Data civil, época e data da execução. |
| `vi_hora` | Hora local usada para compor o instante da execução. |
| `vi_pneus_dianteiros` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_traseiros` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_eletrico` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_comum` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_frisos_laterais` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_milha` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_neblina` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_rodas_liga` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_rodas_aco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_calotas` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_chaves` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_chave_codificada` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_bateria` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_radio` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_radio_cd_player` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_radio_transmissor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_caixa_selada` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_painel_digital` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_painel_analogico` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_geladeira` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_cozinha` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_acendedor_cigarro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_alto_falantes` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_amplificador` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_antena_eletrica` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_antena_comum` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_antena_interna` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_console` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_tapetes` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_tampao_traseiro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_buzina_ar_eletrica` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_dianteiro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_dianteiro_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_traseiro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_alarme` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_extintor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_estepe` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_triangulo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_macaco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_protecao_carter` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_suspensao` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_interclima` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_ar_condicionado` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_tacografo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_rodoar` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_localizador_gps` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_documentos` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_compart_motor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_etiq_batente_porta` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_etiq_assoalho` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_gravacao_vis_vidro_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_gravacao_vis_vidro_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_gravacao_vis_vidro_dd` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_gravacao_vis_vidro_de` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_gravacao_vis_vidro_td` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_gravacao_vis_vidro_te` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_placa_lacre` | Resposta de observação se preenchida. |
| `vi_motor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_cambio` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_chave_roda` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_km` | Quilometragem validada e resposta de observação. |
| `vi_nmotor` | Resposta de observação se preenchida. |
| `vi_quantcombustivel` | Resposta de observação se preenchida. |
| `vi_obs` | Resposta de observação se preenchida. |

### `vistoriacarro` (56)

| Coluna | Destino |
|---|---|
| `vi_id` | Origem do registro e do mapa histórico. |
| `vi_id_veic` | Resolução do processo pelo veículo; espera se o vínculo não resolve. |
| `tipo` | Preservada no acervo como campo técnico, sem resposta de componente. |
| `vi_placa` | Resposta de observação se preenchida. |
| `vi_chave_ignicao` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_painel` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_tacografo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_radio` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_auto_falante` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_lanterna_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_lanterna_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_paralama_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_paralama_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_parabrisa` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_limp_parabrisa` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_buzina` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_ld_let` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_td_tet` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_c` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_t_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_t_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_roda_liga` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_roda_aco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_antena` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_estepe` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_triangulo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_macaco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_chave_rodas` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_obs` | Resposta de observação se preenchida. |
| `vi_assinatura` | Marcador no acervo e anexo pendente se preenchida. |
| `vi_data` | Data civil, época e data da execução. |
| `vi_hora` | Hora local usada para compor o instante da execução. |
| `vi_es` | Sentido no mapa e papel da vistoria (entrada ou saída). |
| `vi_usuario` | Preservada no acervo como campo técnico, sem resposta de componente. |
| `vi_km` | Quilometragem validada e resposta de observação. |
| `vi_qntcombustivel` | Resposta de observação se preenchida. |
| `vi_vidros_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_grav_vidros_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_grav_vidros_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_placa_tras` | Resposta de observação se preenchida. |
| `vi_amplificador` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_caixa_selada` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_grav_vidros_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_painel_dig` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_bateria` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_motor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_assinatura_responsavel` | Marcador no acervo e anexo pendente se preenchida. |

### `vistoriamoto` (39)

| Coluna | Destino |
|---|---|
| `vi_id` | Origem do registro e do mapa histórico. |
| `vi_id_veic` | Resolução do processo pelo veículo; espera se o vínculo não resolve. |
| `tipo` | Preservada no acervo como campo técnico, sem resposta de componente. |
| `vi_km` | Quilometragem validada e resposta de observação. |
| `vi_qntcombustivel` | Resposta de observação se preenchida. |
| `vi_painel` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_chave_ignicao` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_suporte_celular` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_espelho_retrovisor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_esq` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_manete` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_manete_esq` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_antena` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_seta_diant` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_seta_diant_esq` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_paralama_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneu_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_roda_liga` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_roda_ferro` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_buzina` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_motor_ld` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_transmissao` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_escapamento` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_bau` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneu_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_tras` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_seta_tras` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_seta_tras_esq` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_paralama_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_placa` | Resposta de observação se preenchida. |
| `vi_obs` | Resposta de observação se preenchida. |
| `vi_assinatura` | Marcador no acervo e anexo pendente se preenchida. |
| `vi_assinatura_responsavel` | Marcador no acervo e anexo pendente se preenchida. |
| `vi_data` | Data civil, época e data da execução. |
| `vi_hora` | Hora local usada para compor o instante da execução. |
| `vi_es` | Sentido no mapa e papel da vistoria (entrada ou saída). |
| `vi_usuario` | Preservada no acervo como campo técnico, sem resposta de componente. |

### `vistoriacaminhao` (62)

| Coluna | Destino |
|---|---|
| `vi_id` | Origem do registro e do mapa histórico. |
| `vi_id_veic` | Resolução do processo pelo veículo; espera se o vínculo não resolve. |
| `tipo` | Preservada no acervo como campo técnico, sem resposta de componente. |
| `vi_placa` | Resposta de observação se preenchida. |
| `vi_chave_ignicao` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_painel` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_tacografo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_radio` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_farol_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_calotas` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_alerta_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_alerta_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_lanterna_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_lanterna_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_paralama_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_paralama_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_parabrisa` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_limp_parabrisa` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_buzina` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_ld_let` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_td_tet` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_retrovisor_c` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_t_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_t_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_roda_liga` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_roda_aco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_antena` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_estepe` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_chave_rodas` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_triangulo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_macaco` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_climatizador` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_modulo` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_extintor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_obs` | Resposta de observação se preenchida. |
| `vi_assinatura` | Marcador no acervo e anexo pendente se preenchida. |
| `vi_data` | Data civil, época e data da execução. |
| `vi_hora` | Hora local usada para compor o instante da execução. |
| `vi_es` | Sentido no mapa e papel da vistoria (entrada ou saída). |
| `vi_usuario` | Preservada no acervo como campo técnico, sem resposta de componente. |
| `vi_ass_cliente` | Marcador no acervo e anexo pendente se preenchida. |
| `vi_km` | Quilometragem validada e resposta de observação. |
| `vi_qntcombustivel` | Resposta de observação se preenchida. |
| `vi_vidros_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_vidros_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_grav_vidros_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_grav_vidros_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_grav_vidros_t` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_placa_tras` | Resposta de observação se preenchida. |
| `vi_amplificador` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_caixa_selada` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_tanque` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_banco_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_bateria` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_motor` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_assinatura_responsavel` | Marcador no acervo e anexo pendente se preenchida. |

### `vistoriareboque` (26)

| Coluna | Destino |
|---|---|
| `vi_id` | Origem do registro e do mapa histórico. |
| `vi_id_veic` | Resolução do processo pelo veículo; espera se o vínculo não resolve. |
| `tipo` | Preservada no acervo como campo técnico, sem resposta de componente. |
| `vi_placa` | Resposta de observação se preenchida. |
| `vi_lateral_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_lateral_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_alerta_d_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_alerta_t_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_lanterna_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_lanterna_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_l_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_l_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_t_d` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_pneus_t_e` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_cozinha` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_geladeira` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_caixaferramentas` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_gas` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_obs` | Resposta de observação se preenchida. |
| `vi_assinatura` | Marcador no acervo e anexo pendente se preenchida. |
| `vi_data` | Data civil, época e data da execução. |
| `vi_hora` | Hora local usada para compor o instante da execução. |
| `vi_es` | Sentido no mapa e papel da vistoria (entrada ou saída). |
| `vi_usuario` | Preservada no acervo como campo técnico, sem resposta de componente. |
| `vi_estepe` | Resposta Sim, Não ou Avariado se preenchida. |
| `vi_assinatura_responsavel` | Marcador no acervo e anexo pendente se preenchida. |

### Colunas M01 também lidas no formulário

As sete colunas seguintes seguem as mesmas regras de preservação e resposta da tabela de origem. Elas entram na validação do catálogo de 348 colunas e são contabilizadas no inventário M01.

`vistoria.vev_marca`, `vistoria.vev_modelo`, `vistoria.vev_ano_veiculo`, `vistoria.vev_placa_veiculo`, `vistoria.vev_cor_veiculo`, `vistoria.vev_valor_veiculo`, `vistoria1.vi_nchassi`.

## Fotos de veículos (42 colunas)

A entrega da mídia recebe peças e contadores já normalizados pela cópia privada. Os campos de origem abaixo indicam sua finalidade no de-para. O destino das peças importadas é o anexo histórico com etapa, posição e proveniência. Nome, endereço e quantidade declarada só identificam ou ajudam a reconciliar a origem; a disponibilidade exige bytes verificados. O teste de mídia usa entradas sintéticas e não mede a extração de cada coluna da tabela.

| Coluna de `veiculos_fotos` | Finalidade e destino |
|---|---|
| `vef_id` | Identificador da linha de origem para o manifesto; não reutilizar como ID do ERP. |
| `vef_id_veic` | Referência ao veículo e à custódia; a peça entregue ao executor já identifica seu destino. |
| `vef_url_foto` | Referência de origem para a cópia privada; a URL legada não é publicada nem comprova que a peça existe. |
| `vef_foto` | Bytes para ingestão privada, verificados antes de marcar o anexo como disponível. |
| `vef_empresa` | Referência de filial no mapa aprovado; a organização vem da execução da carga. |
| `vef_apagado` | Marca legada de exclusão; o contrato de carga direta da tabela registra a marca, com tratamento sem importador. O original permanece na fonte. |
| `vef_nome_foto_docto1` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto2` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto3` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto4` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto5` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto6` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto7` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto8` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto9` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto10` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto11` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto12` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto13` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto14` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto15` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto16` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto17` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_docto18` | Nome de foto de documento usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo1` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo2` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo3` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo4` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo5` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo6` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo7` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo8` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo9` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo10` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo11` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo12` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo13` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo14` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo15` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo16` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo17` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |
| `vef_nome_foto_reparo18` | Nome de foto de reparo usado na preparação do manifesto; peça sujeita à verificação. |

Provas do contrato: [marca de exclusão](../../src/modules/legacy-import/contracts/legacy-deletion-marks.ts#L94), [entrada por peça](../../src/modules/legacy-import/importers/m02-media.ts#L50), [peças e arquivo ausente](../../tests/b-leg-m02-15b-fix-origin-db.test.ts#L252) e [contador declarado e achado](../../tests/b-leg-m02-15b-fix-placement.test.ts#L20).

## Colunas satélite (18)

O destino de negócio segue o plano M02 §3.2; a persistência da mídia segue a revisão R5 do B-LEG-M02-15. Quando a referência comprova apenas o esquema de origem ou o contrato genérico de mídia, a extração e o vínculo específicos permanecem por conferir no pacote da virada.

| Coluna de origem | Destino previsto e limite da prova | Referência |
|---|---|---|
| `contas.ct_fotodocto` | Foto do documento da cobrança. Carga de anexos pelo M14; uso no M03. | [esquema](esquema-esperado.csv#L286) |
| `contas.ct_fotocomprovante` | Foto do comprovante da cobrança. Carga de anexos pelo M14; uso no M03. | [esquema](esquema-esperado.csv#L287) |
| `usuarios.us_normas` | Anexo de normas do usuário, destinado à biblioteca do M12. | [esquema](esquema-esperado.csv#L899) |
| `usuarios.us_assinatura` | Imagem privada de assinatura de usuário, destinada aos termos; sem atribuir validade eletrônica. | [esquema](esquema-esperado.csv#L913) |
| `veiculos.ve_veic_chave` | Item de chave na vistoria. O campo de veículo consta do acervo; o vínculo desta coluna com uma resposta histórica não está provado. | [esquema](esquema-esperado.csv#L940), [campo no acervo](../../src/modules/legacy-archive/legacy-archive.types.ts#L206) |
| `veiculos.ve_link_dfe` | Documento DF-e do veículo, via manifesto. A referência legada não é arquivo; o uso fiscal e de cobrança pertence a M03/M07. | [esquema](esquema-esperado.csv#L1007), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_link2_dfe` | Documento DF-e do veículo, via manifesto. A referência legada não é arquivo; o uso fiscal e de cobrança pertence a M03/M07. | [esquema](esquema-esperado.csv#L1008), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_link3_dfe` | Documento DF-e do veículo, via manifesto. A referência legada não é arquivo; o uso fiscal e de cobrança pertence a M03/M07. | [esquema](esquema-esperado.csv#L1009), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_link4_dfe` | Documento DF-e do veículo, via manifesto. A referência legada não é arquivo; o uso fiscal e de cobrança pertence a M03/M07. | [esquema](esquema-esperado.csv#L1010), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_doctoPDF1` | Documento PDF do processo, via cópia privada e manifesto de mídia. O primeiro campo tem prova sintética do executor. | [esquema](esquema-esperado.csv#L1041), [peça PDF](../../tests/b-leg-m02-15b-fix-origin-db.test.ts#L268) |
| `veiculos.ve_doctoPDF2` | Documento PDF do processo, via cópia privada e manifesto de mídia. Extração da coluna sem prova individual. | [esquema](esquema-esperado.csv#L1042), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_doctoPDF3` | Documento PDF do processo, via cópia privada e manifesto de mídia. Extração da coluna sem prova individual. | [esquema](esquema-esperado.csv#L1043), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_doctoPDF4` | Documento PDF do processo, via cópia privada e manifesto de mídia. Extração da coluna sem prova individual. | [esquema](esquema-esperado.csv#L1044), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_doctoPDF5` | Documento PDF do processo, via cópia privada e manifesto de mídia. Extração da coluna sem prova individual. | [esquema](esquema-esperado.csv#L1045), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos.ve_doctoPDF6` | Documento PDF do processo, via cópia privada e manifesto de mídia. Extração da coluna sem prova individual. | [esquema](esquema-esperado.csv#L1046), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |
| `veiculos_adicional.vea_consulta_inicial` | Documento de consulta inicial do processo. O campo consta do acervo; a ingestão da peça depende do manifesto. | [esquema](esquema-esperado.csv#L1102), [campo no acervo](../../src/modules/legacy-archive/legacy-archive.types.ts#L254) |
| `veiculos_apresentar.ve_reparo` | Mídia de reparo da reapresentação. O projetor M05 lê o campo de reparo; a ingestão da peça depende do manifesto. | [esquema](esquema-esperado.csv#L1128), [projeção M05](../../src/modules/legacy-import/importers/m05.presentations.ts#L203) |
| `veiculos_itens.vei_link_dfe` | Documento DF-e do veículo, via manifesto. A referência legada não é arquivo; o uso fiscal e de cobrança pertence a M03/M07. | [esquema](esquema-esperado.csv#L1294), [contrato da peça](../../src/modules/legacy-import/importers/m02-media.ts#L50) |

## Rastreabilidade

| Grupo | Critérios do plano B-LEG-M02-15 | Prova |
|---|---|---|
| Seis tabelas de vistoria | A1–A5, A11–A19 | [catálogo físico](../../tests/b-leg-m02-15a-inspections.test.ts#L54), [reconciliação em volume](../../tests/b-leg-m02-15a-inspections-db.test.ts#L442). |
| Fotos e satélites | A6–A8, A11, A20–A22 | [manifesto sintético](../../tests/b-leg-m02-15b-media.test.ts#L67), [persistência](../../tests/b-leg-m02-15b-fix-origin-db.test.ts#L252), [vocabulário de anexo](../../tests/b-leg-m02-15a-attachment-vocab-migration-drill-db.test.ts#L383). |
| Dossiê e acervo | A2, A6, A9–A10 | [DTO histórico](../../tests/b-leg-m02-15c-process-inspections.test.ts#L172), [entrega de mídia](../../tests/b-leg-m02-15c-process-media-db.test.ts#L290), [integração com a tela](../../frontend/tests/b-leg-m02-15c-history.test.tsx#L104). |

Na virada, as contagens por tabela e o cruzamento dos bytes físicos com o manifesto precisam ser medidos novamente. Uma referência sem bytes não comprova disponibilidade.
