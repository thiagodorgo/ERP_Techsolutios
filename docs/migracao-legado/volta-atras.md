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
   A execução só prossegue com a sequência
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
   o próprio ato de concluir mede de novo e grava uma versão numerada (`<versão>#medicao-N`), sem alterar
   a da carga. Vale sempre a última medição.
   A medição compara cada tabela da carga com o acervo e as pendências do lote no banco e relê os fatos da captura e o
   dinheiro que a carga compôs, por grupo e em centavos; nenhum número é digitado. Linha que falta ou centavo diferente
   mantém a volta pendente. O que nasceu a partir da abertura não entra na linha de base: segue na captura e no saldo.
   O dinheiro e as notas do relatório da carga são refeitos a partir das linhas do acervo do lote, pelas contas do
   importador. Cada linha ainda precisa conferir com o selo gravado na carga, que acusa até um centavo trocado entre grupos.
   **Paridade:** o portão financeiro exige ao menos uma linha, e ela só é relida se o código disser onde está o valor:
   `<tabela>.<coluna>` para a coluna inteira ou `<tabela>.<coluna>.<chave>` para uma linha. As colunas aceitas são as de
   dinheiro de `m10_pagamentos` e `m10_estornos`, `conta_corrente.cc_saldo` e `plataforma_valores.pv_valor`.
   **O portão não abre** (`ROLLBACK_UNREADABLE`) com o que a volta não relê: paridade com outro código (inclusive a dos
   relatórios `m13-07`, que não guarda período nem recorte), dinheiro sem linhas de `m10_pagamentos` ou `m10_estornos` no
   acervo e nota sem linhas de `m10_notas_fiscais` ou `documentos_fiscais`. O portão e a volta consultam a mesma lista
   (`rollback-readability.ts`), e a conferência financeira traz uma linha `return` com o motivo e o formato aceito.
   **Abre, mas a volta fica pendente:** mídia, geografia, extrato M03 por grupo e linhas de teste, porque o retrato é
   obrigado a trazê-los. A conferência avisa, e a volta responde `legacy_rollback_remeasure_unavailable:<dimensão>`.

### Fontes usadas pelo ERP

- A alçada vem dos vínculos vigentes: Plataforma, Financeiro e gestor do grupo.
  Plataforma e gestor precisam ser pessoas diferentes, com identidade vinculada
  ao usuário. Usuário sem identidade vinculada não carimba. Cada carimbo é relido
  no banco a cada ato e perde o valor se a pessoa perder a alçada.
- A captura lê entradas, saídas, recebimentos, lançamentos e documentos fiscais
  criados a partir de T0. O que veio do legado e o que foi desfeito fica fora.
- O dreno exige `LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS` (60 a 86400) e nenhum
  envio reservado a provedor. Sem o valor definido, o dreno não se comprova.
- O destino `KEEP_ERP_CONFIRMED` se confirma pelo próprio registro. `REENTER_OLD`
  depende de prova do sistema antigo.

- A conciliação depois da captura é medida pelo ERP, no ato de concluir.
- A prontidão antes da abertura usa os tempos do ensaio de aceite, gravados no
  congelamento por `cutover-transition.ts`. Sem eles a volta não fica pronta.

Duas provas chegam por porta e ainda não têm fonte ligada: a confirmação do
responsável técnico e o relançamento no sistema antigo. Sem a prova, o ato é
recusado. No ensaio, a confirmação vem do registro privado daquela execução.

## Pela tela

A tela da volta mostra os próximos passos que o servidor liberou para a pessoa
conectada. O destino de cada registro se confirma no detalhe da linha pendente.
Sem volta em curso, quem tem alçada vê "Solicitar volta".

## Avisos que chegaram fechado

Ficam na caixa durável sem consumo; o destino se o ERP seguir fechado após a
volta é pergunta ao dono (emenda 29/12 §4). Até resposta: guardar, não encaminhar.
