# Volta atrás por organização (M14-11 · F1)

## Solicitação e carimbos

`POST /api/v1/legacy-import/batches/:batchId/rollback/requests` recebe a fase
esperada em `expectedPhase`, o motivo e o `clientActionId`. A plataforma
recebe o identificador opaco da volta. Repetir o pedido devolve a mesma volta.

`POST /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/approvals`
recebe `kind` (`platform`, `group` ou `finance`), o motivo e a chave da ação.
A autoridade vem da sessão e da fonte vigente de carimbos. A prontidão antes
da abertura depende também da referência do ensaio confirmada pela fonte.

## Antes da abertura

1. `POST /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open`
   exige sessão com papel **plataforma** e permissão `platform:legacy-import:run`.
2. O servidor confere se o lote é o corrente e se está congelado antes da abertura.
   A execução só prossegue com a sequência de aprovações
   de aprovações completa (`REQUESTED → PLATFORM_APPROVED → GROUP_APPROVED
   [→ FINANCE_APPROVED se houver dinheiro/fiscal] → PREOPEN_READY`) e revalidação na
   mesma transação. Sem fonte de revalidação o servidor responde `409 legacy_rollback_not_approved`.
3. Na mesma transação e sob a trava exclusiva da virada (`legacy_cutover:<org>`):
   - registra a execução lógica em `PREOPEN_EXECUTED`;
   - marca o lote `rolled_back` (`LegacyImportBatch.state`);
   - mantém a política corrente em `FROZEN_FOR_ROLLBACK`, com a carga suspensa.
4. Os três atos seguintes usam pedidos POST separados sob
   `/api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/`:
   - `authorize-legacy-reopen` exige sessão do gestor e revalidação do vínculo
     vigente pela fonte de alçada. Registra `LEGACY_REOPEN_AUTHORIZED`.
   - `confirm-legacy-reopen` exige sessão de plataforma com permissão de executar
     a volta. O corpo contém a referência opaca `confirmationRef`, verificada
     na fonte do responsável técnico. Registra `LEGACY_REOPEN_CONFIRMED`.
   - `finalize-before-open` exige a mesma autoridade de plataforma e a
     confirmação técnica no ledger. Registra `FINALIZED`.

   Os três pedidos recebem `clientActionId`, `reasonCode` e `reasonNote`.
   Repetir a chave com o mesmo conteúdo devolve o estado daquele ato.
   Repetir com conteúdo diferente responde `409 idempotency_conflict`. Sem a fonte de alçada ou
   a confirmação verificável, o ato correspondente é recusado. As requisições
   registram os atos e preservam o congelamento do ERP.

### Comando do operador

`node scripts/legacy-import/rollback.mjs --tenant <organização> --batch <lote> --rollback <volta> --reason <motivo> --dry-run`
valida o alvo e devolve a prévia. Para executar, troque `--dry-run` por
`--execute --api <origem-do-ERP>` e forneça a sessão em `LEGACY_ROLLBACK_SESSION`.
A API confere se a organização solicitada corresponde à sessão e aplica as
mesmas checagens de papel, permissão, autorização e lote corrente.

## Depois da abertura

Os POSTs sob o mesmo prefixo exigem papel de plataforma e `platform:legacy-import:run`,
com `clientActionId`, `reasonCode` e `reasonNote` por ato.

1. `freeze-after-open` grava o congelamento e o evento na mesma transação.
2. `capture-after-open` exige dreno comprovado, inclui fatos no instante T0 e
   revalida a alçada financeira quando a captura encontra dinheiro ou fiscal.
3. `events/:eventId/confirm-reentry` recebe `destinationRef`. Confirma o
   destino verificado pela fonte, com a decisão já registrada no ledger.
4. `finalize-after-open` exige conciliação nova e verde da própria captura,
   todos os destinos confirmados e prova de reativação com contagem e digest iguais.
   A conciliação da carga é anterior à abertura e não serve. Com todos os destinos confirmados,
   `remeasureReconciliation` mede de novo e grava uma versão numerada (`<versão>#medicao-N`), sem alterar
   a da carga. Vale sempre a última medição.
   A medição compara cada tabela da carga com o acervo e as pendências do lote no banco e relê os fatos da captura e o
   total financeiro; nenhum número é digitado. Linha que falta reprova. Se a carga trouxe dinheiro, fiscal, mídia,
   paridade ou geografia no relatório, a remedição fica indisponível e a conferência precisa vir de fora.

Sem fontes operacionais de alçada, dreno, fatos, destino ou conciliação, a
composição de produção responde 503 para os quatro atos.

## Avisos que chegaram fechado

Ficam na caixa durável sem consumo; o destino se o ERP seguir fechado após a
volta é pergunta ao dono (emenda 29/12 §4). Até resposta: guardar, não encaminhar.