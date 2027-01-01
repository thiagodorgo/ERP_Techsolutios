# Volta atrás por organização (M14-11 · F1 e F2)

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
   dinheiro de `m10_pagamentos` e `m10_estornos`, `conta_corrente.cc_saldo`, `plataforma_valores.pv_valor` e
   `m04fin__contas.ct_valor` e `m04fin__contas.ct_valorpago` (contas a pagar e a receber no acervo do M04). Célula com `negative` subtrai.
   Os complementos do M13-07 usam `m13_07.result.<AAAA-MM>.<recorte>.<linha>` e
   `m13_07.cash_flow.<de>_<até>.<recorte>.<dia ou total>.<linha>`, e trazem em `cells` as células do acervo que formam o valor.
   O recorte é `org` (organização inteira) ou oito caracteres que resumem a filial e os pátios.
   **O portão não abre** (`ROLLBACK_UNREADABLE`) com o que a volta não relê: paridade com outro código (inclusive o
   antigo `m13-07`, sem período nem recorte), complemento do M13-07 sem as células, dinheiro sem linhas de `m10_pagamentos` ou `m10_estornos` no
   acervo e nota sem linhas de `m10_notas_fiscais` ou `documentos_fiscais`. O portão e a volta consultam a mesma lista
   (`rollback-readability.ts`), e a conferência financeira traz uma linha `return` com o motivo e o formato aceito.
   **Mídia, endereços e linhas de teste:** a carga grava em `counts.carried` as quantidades e um resumo (SHA-256) do que
   ficou no banco. A volta lê o banco de novo e compara; nenhum arquivo é baixado. Peça criada ou recebida a partir da
   abertura é operação e não vira diferença. A evidência do portão copia `counts.carried` do relatório gravado para
   `snapshot.carried`; sem essa cópia o selo não confere.
   **Extrato M03 por grupo:** cada fato do lado do ERP traz em `cells` as células do acervo de cada valor. A volta soma
   as células por grupo e campo, em centavos. Um fato sem `cells` deixa o extrato inteiro sem releitura.
   **Pagamentos e estornos:** `buildM03ReconciliationSnapshot` (`importers/m03.reconciliation.ts`) monta os seis valores
   dos dois lados. Moeda, obrigação, liquidação e estado vêm de quem leu a origem, com a prova; o que faltar fica em
   espera e bloqueia. `m03-archive-snapshot.ts`
   lê o lado do acervo, só leitura, e guarda o retrato com `--record`. O legado conhecido não tem as tabelas
   `m10_pagamentos` e `m10_estornos`: ali a obrigação e o pagamento estão em `contas`, com a chave `ct_id`.
   **Contas a pagar e a receber:** a mesma regra da carga (`prepareM04Money`, `importers/m04.import.ts`) diz se a conta
   está aberta, paga ou em espera, com o mesmo motivo e a mesma prova nos dois lados. A moeda é o real. A obrigação entra
   no mês da emissão e o pagamento, no mês dele. Conta encerrada, cancelada ou apagada fica no histórico e só bloqueia se
   o acervo mudou. O retrato precisa citar as contas em `tables`: por `m04fin__contas`, a volta relê os valores; só por
   `contas`, a volta fica pendente. O extrato (`conta_corrente`) segue no acervo e não vira segundo pagamento.
   **Destino de cada conta** (decisão do dono de 30/12, `D-DONO-3012-CARGA-FINANCEIRA-ESPERA`), nesta ordem:
   1. a marca de cancelada ou apagada é a prova, e a conta fica só no histórico;
   2. sem banco, a quitada e a aberta de "Pagamento Pendente de teste" ficam só no histórico, sem mexer em saldo. A
      aberta que sobra vai para a lista de conferência;
   3. valor inválido, banco a confirmar, pagamento acima do valor e os demais motivos vão para a mesma lista;
   4. a paga sem autor entra paga, com o autor "não registrado". Autor escrito e não comprovado vai para a lista.

   Cada conta tem um destino só: obrigação, histórico ou lista. `reconcileM04AccountDestinations` soma os três e compara
   com a origem, em quantidade e em centavos; valor vazio ou ilegível é contado à parte (`withoutValue`). Se não fechar, a
   carga para antes de gravar com `legacy_m04_account_destination_unbalanced`. Depois de gravar, a soma é refeita com o que
   o banco guardou e sai no relatório da carga (`money.accounts`), com a lista `review`: chave da conta, valor e motivo,
   sem dado de pessoa. Enquanto a lista tiver conta com motivo que bloqueia, o lote termina como `failed`, com o resto já
   gravado.
   **Quem preenche:** `financial-evidence.ts compose` preenche `cells` antes da conciliação, `reconcile-snapshot.ts`
   concilia esse retrato (seco por padrão; grava só com `--record`, em linha nova) e `financial-evidence.ts assemble`
   copia o resumo e o selo do relatório gravado. Preencher `cells` depois de conciliar muda o selo e o portão não abre.
   **Abre, mas a volta fica pendente:** relatório da carga sem esses dados, como os gerados antes de eles existirem.
   A conferência avisa, e a volta responde `legacy_rollback_remeasure_unavailable:<dimensão>`. Repetir a
   conciliação do mesmo lote devolve o relatório antigo: só uma carga feita desde o começo com esta versão grava os dados.

### Pacote auditado para reentrada

Depois da captura, a consulta
`GET /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId`
entrega `data.reentryPackage`. Antes da captura, o campo é `null`.
A consulta usa a sessão e a permissão de leitura já exigidas pela rota.

O pacote `legacy_rollback_reentry@1` contém lote, volta, referência e digest da
captura, digest do último evento do ledger, quantidade de fatos, quantidade de
destinos confirmados e o total em centavos registrado na captura. Cada fato traz
sua referência opaca, decisão, instrução e referência de destino, quando confirmada.
Não contém payload original, dados de pessoa ou credenciais. `integritySha256`
resume o pacote inteiro, sem o próprio campo, pela serialização canônica
`stableRollbackEvent`. Uma nova confirmação gera um novo pacote; a captura permanece
a mesma. Consultar ou exportar não grava evento nem muda o estado da volta.

O operador pode obter o JSON com a sessão em `LEGACY_ROLLBACK_SESSION`:

```sh
node scripts/legacy-import/rollback.mjs --tenant <organização> --batch <lote> --rollback <volta> --package --api <origem-do-ERP>
```

`--package --dry-run` só confere o alvo; `--package` não pode ser combinado com
`--execute`. Sem captura, o comando termina com erro e não imprime um pacote vazio.

- `REENTER_OLD`: o responsável técnico faz a reentrada no sistema antigo e apresenta
  a referência da prova; o servidor precisa verificá-la antes de confirmar o destino.
- `KEEP_ERP_CONFIRMED`: preservar o efeito confirmado no ERP, sem repetir pagamento,
  documento fiscal ou envio. O destino é a própria referência opaca do fato.
- `FIX_FORWARD_ERP`: tratar a correção no ERP pelo fluxo autorizado do domínio; o
  pacote não executa a correção nem reapresenta o efeito ao sistema antigo.

O JSON orienta e documenta a reentrada. Não substitui as confirmações verificadas,
os carimbos vigentes ou a conciliação exigida para finalizar.

### Fontes operacionais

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
