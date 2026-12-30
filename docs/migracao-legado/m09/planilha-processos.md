# Planilha de Processos

O perfil `process_sheet` é dedicado à lista de Processos. A exportação de movimentações mantém suas nove colunas e suas regras próprias.

## Contrato

- Arquivo: `GET /reports/process-movements/export?profile=process_sheet&format=xlsx` (também aceita `csv`).
- Preparo em fila: `GET /reports/process-movements/exports/:exportJobId?profile=process_sheet`.
- Permissões: `reports:read`, `reports:export`, `impound:read` e a concessão `screen:reports.processMovements`, exigidas explicitamente na geração e no download, como no botão.
- Filtros: os mesmos nomes e valores enviados a `/impound-processes`, incluindo pátio, setor, UOP, prestador, guincheiro, tipo, placa, busca, situação e período. `limit` e `offset` da tela não limitam o arquivo. Não há período de 30 dias acrescentado pelo perfil.
- Colunas, na ordem: Placa, Lacre, Fabricante, Modelo, Docto.Remoção, Tipo, Fotos Entrada, Fotos Saída, Pátio, Status, N.Chassi, Entrada, Saída, DF-e.
- O fim do arquivo contém o resumo por tipo e o total da mesma seleção. Contagens de fotos consideram somente os fatos armazenados já usados pela conferência de vistorias.

O arquivo é produzido no servidor por `ProcessSheetReport`, usando `ImpoundService.processSheetExportView`, que delega à mesma seleção e ao mesmo alcance da lista. Seleção cujo total mude durante a coleta, página repetida ou incompleta, mudança de alcance e falha da auditoria impedem a entrega do arquivo. O preparo e o download em fila ficam vinculados à organização, à pessoa, ao tipo de relatório e ao alcance vigente.

A coluna DF-e segue a concessão `fiscal_documents:read`. Sem ela, não se consulta a fonte histórica nem se devolvem números fiscais. Com ela, os números atuais são combinados com o número antigo preservado no acervo, sem perder zeros à esquerda. A fonte histórica entra por `ReadProcessSheetHistoricalNumbers`; ausência dessa fonte é erro de geração, nunca prova de que não existia documento.

## Estado desta fatia

O perfil, a seleção, a fila, a auditoria, o botão e os testes estão implementados. A ligação do leitor histórico à composição da rota está pendente da autorização específica de acesso ao acervo. Enquanto essa ligação faltar, a geração para quem lê a coluna fiscal é recusada. Esta fatia não declara a planilha integralmente concluída.

Os testes `leg-m09-07-process-sheet` cobrem as 14 colunas, todas as páginas, filtros de frota e pátio, resumo, máscara fiscal, recusa de resultado parcial, fila e auditoria. O arquivo `-db` confere a seleção persistida no PostgreSQL do GitHub. A tela existente recebe somente a ação Gerar Excel, oculta sem as permissões, e cancela o download se a organização, o filtro ou a concessão mudar.
