# Reconciliação da migração legada

O bloco `B-LEG-M14-09` produz um relatório agregado por lote antes do corte. A fonte deve fechar com os destinos por conjunto de chaves: `lidas = preservadas + em espera + structure_only`. Dinheiro é calculado em centavos inteiros, separado em calculado, cobrado, pago, estornado, líquido e saldo. A chave opaca de cada baixa impede contagem duplicada; duas ocorrências da mesma chave com valores diferentes falham fechado.

O relatório também fecha documentos fiscais por tipo, série e situação, e mídia por referências e objetos. Linha marcada `record_class=test` permanece no arquivo, aparece na contagem de excluídas e não entra em total financeiro. Qualquer diferença financeira não explicada gera `MONEY_UNEXPLAINED` e deixa o relatório `blocked`; fiscal divergente e mídia indispensável ausente também bloqueiam.

Uma diferença financeira só deixa de bloquear quando vem acompanhada de explicação com o **valor original exato da diferença em centavos**, **justificativa** e **aceite** de um responsável (`moneyExplanations`). Não existe tolerância automática: valor divergente do original, justificativa vazia, aceite ausente, explicação repetida do mesmo campo ou explicação de campo sem diferença falham fechado (`invalid_reconciliation_input`). A explicação entra no relatório com o valor, a justificativa e a referência opaca de quem aceitou; o identificador de quem aceitou nunca aparece em claro. O total `unexplainedDifferenceCents` soma apenas as diferenças sem explicação válida.

`GET /api/v1/legacy-import/batches/:batchId/reconciliation` exige simultaneamente `legacy_import:read` e `legacy_import:read_reconciliation`. A resposta contém somente agregados, códigos controlados, referências opacas e o SHA-256 de integridade. Ela nunca contém chaves de origem, CPF, placa, e-mail, `tenant_id`, caminho, bucket, `storage_key`, base64 ou conteúdo binário.

## M08 — pessoas (B-LEG-M08-08)

Cada linha das 19 tabelas recebe um destino primário, nesta precedência: `estrutura`, `histórico`, `trabalho` ou `espera`. A soma é conferida por tabela e por código da empresa antiga, dentro da mesma transação que grava o checkpoint. Linha repetida, sem chave ou sem destino recusa a partição antes do commit. A chave de origem é única na tabela inteira, em qualquer empresa: a mesma chave em duas empresas da mesma tabela recusa a partição da segunda, e o lote não fecha.

O ensaio informa por empresa somente oito agregados: entradas, pessoas tocadas, pessoas criadas, pessoas reaproveitadas, fusões automáticas por documento válido, sugestões sem fusão, esperas e esperas por motivo. O código da empresa antiga é a chave do agregado; nome, documento, contato e demais dados pessoais não entram no relatório.

Enquanto a P-D3 não tiver decisão do dono, cada linha de `conta_corrente` sem outro destino fica no destino contábil `espera`, sem criar pendência, e é mostrada separadamente em `awaitingOwnerDecision`. Nenhum destino financeiro foi presumido.

A carga real continua proibida até a virada e até o fechamento das travas do leitor legado. Esta reconciliação usa somente fixtures sintéticas no ensaio.

## M01 — excluídos no sistema antigo (B-GRV-CARGA-EXCLUIDOS)

A conta da projeção de veículos fecha com o excluído à parte: `lidas = processos + espera + já carregados + excluídos`.
No total do lote, processo, já carregado e excluído somam como preservados (`rows_written`); só a espera soma em
`rows_held`. O checkpoint guarda `excluded`, `excludedByReason` (o primeiro sinal que casa: dinheiro recebido, cobrança
aberta, item travado, foto ou vistoria, nada preso) e `noticesByReason`, que são avisos fora da soma. Vistoria de veículo
excluído fica no arquivo, conta em `excluded` do M02 e não vira pendência.

Toda coluna de exclusão do sistema antigo está em `src/modules/legacy-import/contracts/legacy-deletion-marks.ts`, com o
tratamento de cada importador; `tests/b-grv-carga-marcas-guard.test.ts` cai com coluna nova ou importador novo sem dono.
Na carga de pessoas, a linha excluída (e a filha de veículo excluído) vai ao arquivo e não cria pessoa.
