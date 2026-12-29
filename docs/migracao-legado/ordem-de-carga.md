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

### B-LEG-M08-08 F1 — posição da carga de pessoas

Depois do de-para aprovado de organização/filial e do registro de processo que fornece a chave
para os papéis, o M08 percorre suas 19 tabelas em ordem determinística: `atendimento`,
`atendimento_seguradora`, `autoridades`, `conta_corrente`, `itens_planilha_setor_split`,
`motoristas`, `patio_split`, `patios`, `pessoas`, `plataforma_pessoa`, `veiculos`,
`veiculos_adicional`, `veiculos_apresentar`, `veiculos_autorizados`, `veiculos_documentos`,
`veiculos_emails`, `veiculos_enderecos`, `veiculos_fones` e `veiculos_pessoas`.
As 14 tabelas ainda sem dono de acervo são registradas por inteiro pelo M08; nas outras cinco,
o M08 apenas projeta suas colunas, pois o registro do acervo pertence ao módulo existente.
A carga real do banco antigo continua proibida até a virada (`D-MIG-BANCO-SO-NA-VIRADA`).

Dentro de cada tabela, a ordem é a do arquivo extraído e a chave de origem é explícita. O checkpoint avança somente na mesma transação que grava toda a tabela. Repetir o mesmo lote preserva cardinalidade e hashes.

### B-LEG-IMPRESSOS-F2d — modelo do termo de liberação

No executor, a projeção do modelo ocorre depois da projeção das filiais e antes da projeção dos pátios. Ela usa o de-para aprovado para aplicar `PRF` à filial que recebe exclusivamente a empresa de código `2`. A escrita só promove de `DEFAULT` para `PRF`, de forma idempotente.

Se a empresa de código `2` não tiver destino, o passo registra `term_template_company_unmapped`. Se ela compartilhar a filial com outra empresa, o passo registra `term_template_branch_shared` e a escolha do modelo fica a cargo do cadastro da filial. O fallback de pátio sem filial só se aplica a registros mapeados no prefixo anterior à filiação obrigatória.

## Travas antes da carga real

- **Diárias (`B-GRV-VARREDURA-DIARIA-500`, condição de operação):** a carga da virada NÃO roda com a tarefa de diárias ligada (`charging.accrue-daily`, sob `JOBS_WORKER_ENABLED=true`) antes de o filtro do `B-LEG-M03-CONFERENCIA-PERIODO` (F1) estar na `main` e no ar. A tarefa visita todos os veículos do pátio; sem o filtro ela lançaria diárias desde a entrada nos veículos do sistema antigo, inclusive de dias já pagos lá. O filtro entra em `accrualCandidateWhere` (`src/modules/charging/charge-prisma.repository.ts`), único lugar que decide quem a volta visita.
- `D-M14-03` (decidida pelo dono na recomendação B): data impossível NÃO interrompe a carga; a data de negócio fica nula, o valor original segue no payload, o registro vai com `period_state='undetermined'` e a linha conta como pendência (`rows_held`, fora de `rows_written`). O executor não corrige nem inventa data; a tabela de pendências (`LegacyImportIssue`) é do B-LEG-M14-06.
- `D-M14-05`: coluna de empresa/matriz exige a versão aprovada do de-para; ela nunca fornece `tenant_id`.
- Empresa antiga = filial (`D-M02-7`): todo destino do de-para tem de ser filial da própria organização do lote. O executor confere antes de criar o lote (`legacy_import_branch_outside_tenant`) e o banco recusa por FK composta `(tenant_id, branch_id) → branches(tenant_id, id)`.
- Colunas de correspondência (`record_map`, 41 do censo): cada valor vira uma linha de `LegacyRecordMap` (origem `<tabela>.<coluna>`, valor exato, alvo `HistoricalRecord`) na mesma transação da tabela; repetir o lote não duplica o mapa.
- M03/M05: os três valores monetários já são transportados como centavos exatos, mas só chegam ao model vivo depois de esses módulos definirem os campos de destino.
- Nenhum cliente de gateway, fiscal, notificação ou job integra o grafo do executor.
- Credencial vira `credencial removida`; base64 vira apenas metadado `pending_ingestion`, para o bloco de mídia concluir pelo caminho verificado.
