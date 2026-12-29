# Roteiro de ensaio do app

O ensaio técnico e o de aceite usam bancos descartáveis independentes, horários em UTC e a mesma origem congelada. Registre duas referências opacas distintas. Antes da janela de virada, use somente dados sintéticos. Execute o procedimento de migração e restauração do M14 e registre as evidências completas em área privada.

| Ordem | Marco | Ação e evidência |
|---|---|---|
| 1 | `freeze` | Congele a fonte segundo o M14-10. Registre snapshot, manifesto, versões e confirmação de congelamento antes de carregar. |
| 2 | `load` | Carregue com `loadLegacySnapshot` e a instância autenticada de `LegacyImportService`. Em falha, preserve o lote e o checkpoint anterior para retomada. |
| 3 | `reconcile` | Recalcule o relatório do M14 e o contrato do app em cada banco. Confira contagem, valores em centavos, fiscal, mídia, registro 96/96 e a comparação ordenada dos seis impressos. Reproduza a cadeia até custódia, a perda de recibo, o replay, a retomada dos blobs, a troca de organização e o upgrade da sessão. |
| 4 | `rollback-drill` | Execute a prova de retorno por organização do M14-11. Verifique preservação do lote falho, dos eventos desde T0 e da organização fora do alvo. Guarde os recibos do exercício. |
| 5 | `go-no-go` | Compare contagens, totais, rejeições e hash do conteúdo reconciliado dos dois ensaios. Correlacione o conteúdo com os dois artefatos privados, que têm referências e horários próprios. Aplique o [checklist do app](go-no-go-app.md). |

O M14 define a restauração operacional. O ensaio do app registra o resultado e o vínculo com o lote, snapshot e versões aprovados. Consulte também o [roteiro de ensaio do M14](../roteiro-ensaio.md).

A entrada `buildM10CutoverArtifact(services, measurements)` espera que o executor componha `services.load` com `loadLegacySnapshot` e uma instância autenticada de `LegacyImportService`. A porta `services.reconcile` recebe o lote concluído e usa `LegacyReconciliationService.generate` com o snapshot conciliado desse lote. O adaptador devolve somente `m10_cutover@1`. O chamador guarda o artefato no registro privado de ensaio e compõe o go/no-go do M14.

Em `measurements.printPairs`, forneça um par por modelo, com `code` e as projeções `legacy.orderedFields` e `erp.orderedFields`. Cada campo tem `field`, `label` e `normalizedValue`. Use a referência legada anonimizada e aprovada e a saída normalizada do serviço ERP. O adaptador compara os vetores na ordem recebida e publica apenas os hashes e o resultado da comparação. A falta de um par bloqueia a prontidão.

Para a comparação automatizada, chame `compareM10CutoverRehearsals(primeiro, segundo)` com `{ services, measurements }` de cada banco descartável. Cada composição carrega e reconcilia seu lote uma vez. Guarde `first` e `second` como os artefatos privados do ensaio e `contentSha256` como os hashes do conteúdo comparável. `equivalent` exige dois artefatos prontos de lotes e execuções distintos, com o mesmo `source_snapshot` retornado pela carga e o mesmo conteúdo. A origem do lote fica no adaptador. A decisão de abertura continua no procedimento M14.
