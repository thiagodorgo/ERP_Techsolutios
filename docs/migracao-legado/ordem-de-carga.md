# Ordem de carga do legado

Bloco: `B-LEG-M14-05`

Estado: executor preparado somente para snapshot sintético. A carga real continua proibida até a virada (`D-MIG-BANCO-SO-NA-VIRADA`).

## Ordem determinística

1. contexto autorizado da organização e versão aprovada do de-para empresa/filial;
2. dicionários: `status_veiculos`, `situacoes`, `bloqueios`, `status_notificacao`, `tipo_veiculo_empresa`, `tipo_veiculo_fipe`, `origem_veiculos_uf` e `ramos`;
3. identidade e perfis: `perfil`;
4. registros de processo e vínculos históricos: `log`, `log_navegacao`, `mensagens`, `duvidas`, `teste`, `notificacao` e `veiculos_renajud`;
5. posição financeira e transporte: `conta_corrente`, `itens_planilha`, `itens_planilha_setor_antiga` e `imobilizado_veiculos`;
6. arquivo técnico: `fotos`, `webhook`, `feriados_municipais`, `marcas_fipe`, `modelos_fipe`, `config` e `token`.

Dentro de cada tabela, a ordem é a do arquivo extraído e a chave de origem é explícita. O checkpoint avança somente na mesma transação que grava toda a tabela. Repetir o mesmo lote preserva cardinalidade e hashes.

## Travas antes da carga real

- `D-M14-03`: data impossível interrompe o item; o executor não corrige nem inventa data.
- `D-M14-05`: coluna de empresa/matriz exige a versão aprovada do de-para; ela nunca fornece `tenant_id`.
- M03/M05: os três valores monetários já são transportados como centavos exatos, mas só chegam ao model vivo depois de esses módulos definirem os campos de destino.
- Nenhum cliente de gateway, fiscal, notificação ou job integra o grafo do executor.
- Credencial vira `credencial removida`; base64 vira apenas metadado `pending_ingestion`, para o bloco de mídia concluir pelo caminho verificado.
