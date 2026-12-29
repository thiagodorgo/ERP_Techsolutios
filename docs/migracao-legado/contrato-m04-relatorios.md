# Contrato M04-08 → M13-01

Versão do contrato de leitura: `m04-financial-report@1`. O produtor é `LegacyImportService.run` → `LegacyImportBatchRunner.run` → `PrismaLegacyImportRepository.projectM04Batch` com `financialMoney: true`. A prova com registros sintéticos atravessa essa entrada em `tests/legacy-import-m04-money-db.test.ts`.

## Identidade e confirmação

A unidade de origem é identificada por organização, sistema de origem, tabela privada e chave exata do extrator. `LegacyRecordMap` liga essa tupla ao `FinancialTitle.id` e, se houve baixa, ao `FinancialEntry.id`. Cada efeito tem o lote que gravou o seu mapa. A reconciliação operacional de contadores no runner antecede a marcação do lote como `done`, com `finished_at`, `checkpoint.complete = true`, cursor M04 e `dry_run = false`. A referência do título em `FinancialEntry.title_id` precisa coincidir com o destino do mapa nominal. O mapa da alteração M04 liga a chave física da revisão a `FinancialTitleChange.id`.

O mapa de evidência `HistoricalRecord` vincula a mesma origem à revisão privada. A coluna `payload_schema_version` fornece a versão para a leitura. Na v1, as famílias monetárias reconhecidas são `m04fin__contas` (`m04_fin_contas@1`) e `m04fin__conta_corrente` (`m04_fin_conta_corrente@1`). Em caso de versões conflitantes para a mesma origem sem vínculo mais específico, a ocorrência fica pendente. Um título possui uma única linha na consulta, inclusive quando duas origens apontam para o mesmo ID. Os mapas privados, a chave de origem e o conteúdo da revisão não integram a resposta de Relatórios.

## Vistas, datas e valores

| Vista | Direção e estado no razão | Data padrão | Valor do total da vista |
|---|---|---|---|
| Contas a Pagar | `payable`, exceto `paid` e `cancelled` | `FinancialTitle.due_date` | `FinancialTitle.amount` |
| Contas Pagas | `payable`, `paid` | `FinancialEntry.occurred_at` | `FinancialTitle.paid_amount` |
| Contas a Receber | `receivable`, exceto `paid` e `cancelled` | `FinancialTitle.due_date` | `FinancialTitle.amount` |
| Contas Recebidas | `receivable`, `paid` | `FinancialEntry.occurred_at` | `FinancialTitle.paid_amount` |

A 01a também permite consultar a data de emissão `FinancialTitle.issue_date`. A entrada monetária vem em reais do extrator e o gravador valida centavos inteiros antes de persistir valores em `Decimal(12,2)` (reais). Na leitura, `amountCents` e `paidCents` são a representação inteira exata dos campos correspondentes. Lista e exportação mantêm o formato decimal canônico de duas casas. Arquivo terminal sem título promovido e ocorrência retida sem efeito confirmado ficam fora dos totais.

O recorte segue o do título persistido. Organização é `FinancialTitle.tenant_id`, pátio é `FinancialTitle.yard_id` e filial é `FinancialTitle.yard.branch_id`. Vínculos de UOP e autoridade passam pela OS do título e seu processo. A carga de contas da fatia C não atribui pátio ou OS no título. Pátio da conta bancária e valores do payload não substituem esses vínculos. A ausência de vínculo mantém a ocorrência fora do correspondente recorte restrito.

`pendingReviewCount` conta títulos reconhecidos como M04 cuja confirmação falhou e que atendem aos filtros e ao escopo da mesma vista. Linhas retidas antes de gerar título, sem data e direção publicadas por um contrato de leitura, permanecem pendências na fila de importação. A paridade de saldos, campos e ensaios integra a reconciliação G, com aceite próprio.
