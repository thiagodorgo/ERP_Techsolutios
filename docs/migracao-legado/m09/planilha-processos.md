# Planilha de Processos

O perfil `process_sheet` é dedicado à lista de Processos. A exportação de movimentações mantém suas nove colunas e suas regras próprias.

## Contrato

- Arquivo: `GET /reports/process-movements/export?profile=process_sheet&format=xlsx` (também aceita `csv`).
- Preparo em fila: `GET /reports/process-movements/exports/:exportJobId?profile=process_sheet`.
- Permissão no botão, na geração e no download: `impound:read` E `screen:reports.processMovements` E ((`reports:read` E `reports:export`) OU `reports:yard_in_out`). A alternativa `reports:yard_in_out` preserva os sete perfis principais do sistema antigo; nenhum papel moderno sem `reports:export` recebe essa chave no catálogo atual. Os filtros com concessões próprias continuam validados pelo mesmo serviço da lista. Os relatórios comuns conservam `reports:read` e `reports:export`.
- Filtros: os mesmos nomes e valores enviados a `/impound-processes`, incluindo pátio, setor, UOP, prestador, guincheiro, tipo, placa, busca, situação e período. `limit` e `offset` da tela não limitam o arquivo. Não há período de 30 dias acrescentado pelo perfil.
- Colunas, na ordem: Placa, Lacre, Fabricante, Modelo, Docto.Remoção, Tipo, Fotos Entrada, Fotos Saída, Pátio, Status, N.Chassi, Entrada, Saída, DF-e.
- O fim do arquivo contém o resumo por tipo e o total da mesma seleção. Contagens de fotos consideram somente os fatos armazenados já usados pela conferência de vistorias.

O arquivo é produzido no servidor por `ProcessSheetReport`, usando `ImpoundService.processSheetExportView`, que delega à mesma seleção e ao mesmo alcance da lista. Seleção cujo total mude durante a coleta, página repetida ou incompleta, mudança de alcance e falha da auditoria impedem a entrega do arquivo. O preparo e o download em fila ficam vinculados à organização, à pessoa, ao tipo de relatório e ao alcance vigente.

A coluna DF-e segue a concessão `fiscal_documents:read`. Sem ela, não se consulta a fonte histórica nem se devolvem números fiscais. Com ela, os números atuais são combinados com o número antigo preservado no acervo, sem perder zeros à esquerda. O leitor padrão `M09ProcessSheetRepository.readFiscalNumbers` recebe somente os IDs da página já selecionada pela lista. Uma instrução une `legacy_record_maps` e `historical_records` por organização, sistema, tabela e chave de origem, com `tenant_id` explícito nas duas tabelas, na transação RLS. Do payload é projetado apenas `ve_num_dfe`. Processo sem número mantém a célula vazia. Mais de uma origem para o mesmo processo recusa o arquivo, mesmo com números iguais. Fonte indisponível é erro de geração antes da auditoria de sucesso.

## Estado desta fatia

O perfil de produção está ligado ao leitor histórico. As duas chaves de leitura foram autorizadas em 30/12/2026 às 18:38 e registradas em `zz-gdfe-2812-t13.json`, pela delegação `D-DONO-2612-ACESSOS-BANCO-62-E-DELEGACAO`. Não há escrita nem outra leitura nova nesta ligação. Os testes curtos foram executados localmente. Os testes de banco estão preparados e roteados para o PostgreSQL do GitHub, sem execução local nesta fatia.

Os testes `leg-m09-07-process-sheet` cobrem as 14 colunas, todas as páginas, filtros de frota e pátio, resumo, máscara fiscal, recusa de resultado parcial, fila e auditoria. O arquivo `-db` está preparado para conferir seleção persistida, fonte padrão, cliente RLS e ambiguidade no PostgreSQL do GitHub. A tela existente recebe somente a ação Gerar Excel, oculta sem a concessão completa de exportação, e cancela o download se a organização, o filtro ou a concessão mudar.

A regressão também abre o XLSX gerado e confere o DF-e na coluna N como texto, preservando zeros à esquerda. Em 101 processos, o leitor recebe duas páginas de 100 e 1 IDs, sem consultar IDs fora do filtro. As mutações dos dois filtros de organização, do recorte de IDs e da recusa de ambiguidade são detectadas pelos testes do leitor.

Mapa de processo sem original histórico correspondente também recusa a geração. A consulta mantém o mapa por LEFT JOIN e verifica a presença da chave histórica antes de interpretar o número nulo. Isso distingue fonte ausente de original presente sem DF-e, sem outra tabela ou acesso T13.

A regra de exportação é conferida percorrendo todos os papéis de `ROLE_PERMISSIONS`: super_admin, tenant_admin, manager, platform_admin e os sete perfis principais legados. Os demais recebem 403 na geração e no download de job pronto, e não veem Gerar Excel. As chaves obrigatórias são revalidadas nas duas portas; a leitura da lista e a concessão fiscal do DF-e permanecem independentes.

O teste HTTP da fila usa o roteador, o controlador, o gerador e o armazenamento de jobs reais em memória, com execução controlada sem espera temporal. Confere 202 enquanto pendente, 200 com as 14 colunas após o preparo e 403 no download de um job existente para todos os papéis sem a concessão. A composição aceita uma instância de `ProcessSheetReport`, mantendo a instância padrão quando omitida.
