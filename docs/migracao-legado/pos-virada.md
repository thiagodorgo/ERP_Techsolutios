# Acompanhamento pós-virada e encerramento do acervo

Roteiro público e sanitizado do acompanhamento da primeira semana útil depois da abertura e do encerramento do lote (B-LEG-M14-13). Nenhum conteúdo de cliente, caminho privado, chave, token, bucket, e-mail ou `tenant_id` é escrito aqui.

## O que este roteiro faz

Não limpa o legado. Acompanha os contratos e registra o fechamento auditado e idempotente do lote. Nenhuma exclusão é executada: a retenção é indefinida (§25 das decisões M14).

O fechamento é um registro `append-only` na auditoria existente (`action=legacy_import.closeout_completed`, `entity=LegacyImportBatch`). Nada de schema, migração, rota ou tela nova.

## Evidências exigidas antes de fechar

1. Cinco recibos diários úteis, distintos e ordenados, cada um cobrindo `receipts`, `transfers`, `fiscal`, `photos` e `queues`, todos no mesmo `approvedHead` e `cutoverReceiptSha256`. O serviço recusa datas inválidas ou futuras.
2. Confirmações finais escritas e datadas de `group_admin`, `operations_lead` e `finance_lead`, ligadas ao mesmo digest.
3. Provas `passed` de `backup`, `restore`, `rollback_pre_open` e `rollback_post_open`.
4. Sonda de acesso real: histórico autorizado `passed` e acesso sem permissão `denied`.
5. Credenciais transitórias `revoked` e contagens zero de processos/banco de ensaio/jobs órfãos.
6. `activeFlowCount` igual a 89, com recibo.
7. Incidentes: grave só atravessa como `resolved` ou `accepted_pending` com responsável e prazo.

## Medida diária e conferência da semana

`post-cutover-followup.ts <pedido.json>` mede as cinco áreas do dia na cópia restaurada nesta máquina e mostra cada pendência com quantidade e motivo. Com `--record`, grava o recibo diário quando toda pendência tem responsável e prazo. `--review <lista.json>` confere a lista do encerramento sem encerrar nada.

## Porta estreita

`scripts/legacy-import/closeout.mjs` expõe `closeLegacyImport(service, actor, input)`. O adaptador não abre conexão, não lê segredo e não executa backup/restore/corte/rollback. Execução direta do arquivo é proibida — exige o serviço autenticado.

O serviço valida primeiro a autorização (papel de plataforma + `platform:legacy-import:run`), depois avalia o checklist em memória e, só então, grava a auditoria numa única transação tenant-scoped com lock do lote.

## Idempotência

O digest `evidenceSha256` é o critério de repetição. Mesmo digest devolve o recibo anterior (`idempotentReplay=true`); digest divergente responde `409 closeout_idempotency_conflict`. Falha na gravação não deixa recibo e a repetição segura fecha uma única vez.

## Registro público depois do encerramento real

O mecanismo pronto não encerra o acervo por si só. O operador autorizado acompanha os cinco dias úteis, reúne as confirmações e provas acima e chama o serviço autenticado. Enquanto não existir o recibo auditado `closed`, o resultado público do encerramento permanece pendente.

Depois desse evento:

1. Conserve em local privado a fonte auditada com os campos `receipt` (recibo devolvido pelo serviço) e `evidence` (checklist usado no fechamento). Essa fonte não entra no repositório.
2. Gere a projeção sanitizada com `node --import tsx scripts/legacy-import/closeout-public.ts --generate <fonte-auditada.json>`. O comando escreve o JSON público na saída padrão, sem executar o fechamento nem alterar o banco.
3. Salve somente essa projeção em `docs/migracao-legado/closeout-result.public.json` e confira-a com `node --import tsx scripts/legacy-import/closeout-public.ts --verify <fonte-auditada.json> docs/migracao-legado/closeout-result.public.json`. O resultado esperado é `closeout_public_verified`, com código de saída zero. Divergência impede a publicação.
4. Leve o registro público para revisão e CI, mantendo a fonte integral privada. A publicação depende do evento real; não substitui a autorização operacional.

A fixture `tests/fixtures/legacy-closeout-public-receipt.json` serve apenas aos testes. Não a use como fonte de encerramento real nem publique suas datas, recibo ou aprovações como se tivessem ocorrido.

## Retenção

`retentionMode` é sempre `retain_indefinitely`. Não há comando de exclusão e nenhum ato irreversível; o que existir de eliminação futura exige ordem expressa do dono, prova de restauração e junta unânime anterior, em bloco próprio.