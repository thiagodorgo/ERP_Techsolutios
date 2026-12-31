# Gerador do manifesto do legado

O `manifest.mjs` confere o pacote privado do snapshot e gera um manifesto novo, sem conteúdo de linha. O contrato e o formato estão em `docs/migracao-legado/`.

Características:

- Node.js, sem dependência nova;
- SHA-256 por arquivo e por lote;
- paridade fail-closed contra 88 tabelas (recusa com o nome da tabela ausente ou não esperada) e 330 itens M14;
- esquema medido no pacote recebido: lê o cabeçalho `{"$columns": [...]}` de cada arquivo de tabela, confere cada registro contra ele, compara as colunas de TODA tabela com o esquema esperado completo (`docs/migracao-legado/esquema-esperado.csv`: 1.674 colunas com o módulo dono; coluna faltando ou sobrando é recusada com o nome, e coluna de outro módulo numa tabela compartilhada é aceita e atribuída ao dono) e calcula o `schema_sha256` sobre esse esquema, que tem de bater com o do esquema esperado (regra em `docs/migracao-legado/manifesto-entrada.md`);
- subcomando `esquema-esperado`: refaz o `esquema-esperado.csv` a partir das instruções `CREATE TABLE` do esquema do velho e do mapa de módulos do estudo, lendo só nomes de tabela e de coluna (nunca dado);
- contagem física de registros por arquivo, comparada com a contagem declarada no recibo;
- caminhos confinados à raiz privada, sem links simbólicos;
- entrada e saída por allowlist;
- escrita com `flag: wx`, sem sobrescrever evidência anterior.

O script não acessa banco, armazenamento remoto ou serviço externo. A extração e a cópia são atos separados e autorizados; o script apenas mede arquivos já recebidos na área privada.

`sql-to-ndjson.mjs` converte, em memória e sem escrita própria, o dump MySQL de uma tabela já recebida para o NDJSON consumido por `extract.mjs`. Ele reconhece introdutores de literal do MySQL (`_binary`, `_utf8mb4`, `_latin1` e `_utf8`), recusa hexadecimal e falha fechado quando a aridade da tupla diverge do `CREATE TABLE`.

## Ensaio dos portões da virada

Execute `bash scripts/legacy-import/cutover.sh --dry-run <solicitacao.json>` com a conexão do ensaio em `DATABASE_URL`. A solicitação privada contém `tenantId`, `stage` (`T-7`, `T0` ou `opening`) e `identity` com `batch_ref`, `snapshot_sha256`, `manifest_sha256`, `approved_head`, `contract_version` e `transformer_version`. A fase esperada é `BEFORE_OPEN`.

A saída é o relatório dos portões. `--origins <indice.json>` entrega as origens dos portões (formato em `docs/migracao-legado/roteiro-corte.md`, "Origens do ensaio seco"); sem ele, os portões saem bloqueados. A trava dos escritores é medida no commit aprovado, com a árvore limpa. Código 1 indica impedimentos ou falha de leitura. Código 2 indica modo, entrada ou configuração inválida. A abertura efetiva segue o rito autorizado da virada.

## Ensaio seco do financeiro (M03)

`node --import tsx scripts/legacy-import/m03-rehearsal.mjs --dry-run <recibo.json>` faz dois ensaios completos com dado fictício, em memória e sem conexão. Cada ensaio parte do vazio, interrompe a carga na segunda página, retoma, repete, confere chaves e centavos e volta à linha de base. Os dois precisam gerar o mesmo hash. Qualquer saída HTTP reprova o ensaio, e o recibo nunca é sobrescrito. As mesmas etapas rodam no PostgreSQL do CI em `tests/b-leg-m03-11d-rehearsal-db.test.ts`.

O ensaio com o pacote real continua dependendo de ordem expressa.

## Ensaio da migração

`bash scripts/legacy-import/rehearsal.sh --dry-run <solicitacao.json> <recibo.json>` mede as sete fases do ensaio na ordem: origem congelada, carga, reconciliação, restauração, volta antes da abertura, volta depois da abertura e ausência de efeito externo. A solicitação privada contém só `organization_ref`, `execution_ref` e `identity`.

Quem monta o ambiente descartável entrega ao comando um executor por fase e a sonda de volume (`runRehearsalCommand`). Fase sem executor, reprovada ou com resposta diferente de `true` para o ensaio, sem recibo. O recibo público não substitui outro e não traz a referência da execução. O comando não tem modo de execução real, recusa ambiente de produção e nunca autoriza a abertura.

`rehearsal.sh --compare <ensaio-1.json> <ensaio-2.json>` compara os dois ensaios. Código 1 indica divergência.

## Ferramentas do ensaio, da conferência e do acompanhamento

Todas rodam com `node --import tsx scripts/legacy-import/<arquivo>`, só em banco desta máquina, e recusam `NODE_ENV=production`. O roteiro em português simples está em `docs/migracao-legado/roteiro-do-dono.md`. Pedidos, relatórios e recibos são privados: ficam fora do repositório, e um arquivo existente nunca é substituído.

| Arquivo | Uso | O que faz |
|---|---|---|
| `financial-evidence.ts` | `compose <entrada.json>`, `assemble <entrada.json>` ou `--record <passo> <entrada.json> <saida-nova.json>` | Monta a evidência do portão financeiro em dois passos, só com arquivos. `compose` recebe `snapshot`, `legacy` (`payments` e `stornos`) e `parityCompositions`, e diz de quais linhas do legado sai cada valor do extrato e dos complementos; o que não fecha o centavo fica em `missing`, com o motivo. Grupo que subtrai no relatório, como o custo no lucro, leva `negative: true` na composição; a diferença dele e o aceite seguem com o sinal do próprio grupo. Depois de conciliar esse retrato, `assemble` recebe `snapshot`, `report` (o relatório gravado) e `sections`, copia `counts.carried` e o selo, e recusa relatório de outro retrato. |
| `reconcile-snapshot.ts` | `<pedido.json>` ou `--record <pedido.json> <saida-nova.json>` | Passo do meio, entre `compose` e `assemble`: concilia o retrato composto. O pedido leva `tenantId`, `actorUserId` (operador da plataforma, conferido no banco) e `snapshot`. Sem `--record`, só lê e mostra o resultado. Com ele, grava pela mesma conciliação da carga, em linha nova: o mesmo selo repetido não duplica, e outro retrato na mesma versão é recusado (`evidence_other_report_recorded`). A saída leva `snapshot`, já com a comparação dos endereços, e `report`, como `assemble` pede. Só banco desta máquina; em produção, só com o dono. |
| `m03-archive-snapshot.ts` | `<pedido.json>` ou `--record <pedido.json> <saida-nova.json>` | Lê no acervo do lote os pagamentos, os estornos e as contas a pagar e a receber (`m04fin__contas`) e monta o retrato do M03. O pedido leva `tenantId`, `actorUserId` (operador da plataforma, conferido no banco), `base` (o retrato da carga), `source` (pagamentos e estornos da cópia do legado, com moeda, obrigação, liquidação e estado provados) e `bills` (cada conta da cópia em `row`, com as colunas do inventário do M04, e em `proof` a prova que a carga recebeu para ela). A conta aberta, paga ou em espera é decidida pela mesma regra da carga. Nunca grava no banco. A tela mostra só quantidades; `--record` guarda `snapshot` e `holds` num arquivo privado novo. Código 1 indica linha em espera. |
| `financial-conference.ts` | `<evidencia.json>` ou `--record <evidencia.json> <relatorio-novo.json>` | Recusa chave repetida, roda o portão financeiro e abre uma linha por diferença, com motivo. A tela mostra só o parecer e as quantidades. |
| `load-fingerprint.ts` | `--measure <pedido.json> <retrato-novo.json>` ou `--compare <antes.json> <depois.json>` | Conta linhas, soma centavos e resume o conteúdo de 21 tabelas da organização. Serve para provar que repetir a carga não muda nada. O pedido traz `tenantId`. |
| `registry-sheet.ts` | `<pedido.json> <ficha-nova.json>` ou `--check <pedido.json> <ficha-preenchida.json>` | Ficha de complemento da virada. O pedido leva o que a carga financeira recebe: `input`, `documentTypes`, `partyRoles` (`pe_id`, `pe_cliente`, `pe_fornecedor`) e `yards` (`pa_id`, `pa_descricao`, `pa_empresa`, `pa_apagado`), do mesmo retrato. Sem `--check`, grava a lista em branco das contas bancárias (tipo, banco, agência, número) e das pessoas (documento, contato, papel e, no fornecedor, os pátios) citadas pelas contas que entram ou esperam, com a chave antiga. Com ele, valida a preenchida como o cadastro normal faria. O pátio do fornecedor sai das contas dele quando a empresa antiga de todas elas tem um só pátio vivo; senão ele nasce ligado à filial, quando `input` traz o de-para de empresas aprovado (`sourceOrganizationMapVersion` e `sourceOrganizationMap`) e ele cobre todas as contas dele; senão a ficha pede os códigos, separados por vírgula, e a lista de pátios vai na própria ficha. Sem pátio nem filial ele não nasce, e as contas esperam. O documento do retrato que não se lê aparece em `snapshotDocument`, ao lado do campo `document`: para trocá-lo, `confirmDocumentChange` tem de ser "sim". O valor antigo fica guardado no de-para da carga. Documento legível diferente segue recusado. Nunca lê nem grava banco. A ficha tem dado pessoal: a tela mostra só quantidades e centavos por motivo. |
| `rehearsal-step.ts` | `<pedido.json>`, chamado pelo `--record-evidence` | Executa uma fase do ensaio integral e responde no formato do cronômetro. |
| `cutover-transition.ts` | `[--dry-run\|--apply] prepare\|freeze\|open <pedido.json>` | Prepara, congela ou abre. Sem `--apply`, faz tudo e desfaz antes de confirmar. |
| `post-cutover-followup.ts` | `<pedido.json>`, `--record <pedido.json> <recibo-novo.json>` ou `--review <lista.json>` | Mede o dia nas cinco áreas ou confere a seco se a semana pode ser encerrada. |

### Ensaio integral

No pedido de `cutover.sh --record-evidence`, use `["node", "--import", "tsx", "scripts/legacy-import/rehearsal-step.ts", "<pedido.json>"]` em `source_frozen`, `load`, `reconciliation`, `restore`, `return_pre_open`, `return_post_open`, `external_effects` e `probe`. O pedido da fase tem `organization_ref`, `tenantId`, `snapshot_path`, `manifest_path`, `work_folder`, `api_url`, `yards`, `restore_request`, `return_people`, `technical_confirmation` e `financial_evidence`. A sessão da API vai em `ERP_REHEARSAL_TOKEN`, nunca no arquivo.

- `source_frozen` confere os hashes do retrato e do manifesto com a identidade aprovada e anota os envios já existentes. O bloqueio de escrita no sistema antigo é provado à parte, no registro `writeFreezeProbe`.
- `load` carrega os pátios na ordem, repete a carga inteira e compara os dois retratos. As diferenças ficam em `<execucao>-load-differences.json`.
- `reconciliation` exige cada lote concluído, com a conciliação gravada e pronta.
- `restore` usa o `measured_restore`, com as mesmas variáveis.
- `external_effects` exige que nenhuma fila tenha tentado envio desde o início, nem reenviado algo já tentado.
- `peak_disk_bytes` é o maior tamanho do banco medido depois da carga e no fim, somado aos arquivos guardados.

#### As duas voltas

Cada volta roda numa cópia própria, porque uma volta concluída nunca reabre. Crie antes dois bancos vazios nesta máquina, com estes nomes, e apague os dois no fim. Cada um ocupa o tamanho do banco do ensaio.

| Fase | Variável | Banco |
|---|---|---|
| `return_pre_open` | `ERP_RETURN_PRE_URL` | `erp_return_pre_drill` |
| `return_post_open` | `ERP_RETURN_POST_URL` | `erp_return_post_drill` |

- A fase recusa banco com tabelas, copia a origem com `pg_dump` e `pg_restore` (os dois no PATH, com usuário que enxergue todas as organizações) e confere se o retrato da cópia é igual ao da origem. A origem só é lida.
- A organização precisa estar congelada para a carga, no mesmo corte do ensaio.
- `return_people` traz `platform`, `group` e `finance`: três usuários diferentes da organização. O papel de cada um é lido do banco em cada ato.
- `technical_confirmation` aponta o registro privado do responsável técnico: `organization_ref`, `execution_ref` e `confirmation_ref`. Registro de outra execução é recusado.
- `LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS` (60 a 86400) é obrigatório. A volta depois da abertura espera esse tempo inteiro, e ele entra na medida.
- A volta depois da abertura abre só a cópia, pela mesma composição da virada: o portão financeiro lê `financial_evidence` e reprova sem ele. Depois grava três lançamentos de um centavo: antes de T0, em T0 e depois. A captura precisa trazer só os dois últimos. Isso mede a volta e não prova que a abertura real está pronta.
- A conciliação usa a medição do próprio ERP, com o dinheiro por grupo em centavos. O dinheiro, a paridade e as notas do relatório da carga são refeitos a partir do acervo do lote. Paridade fora do formato `<tabela>.<coluna>` ou `<tabela>.<coluna>.<chave>` nem chega à volta: o portão recusa a abertura com `ROLLBACK_UNREADABLE`, e a conferência financeira diz o que é aceito. Mídia, geografia e linhas de teste são relidas pelo resumo que a carga grava em `counts.carried` (copie-o do relatório para `snapshot.carried` na evidência), e o extrato M03 por grupo, pelas células informadas em `cells`. Relatório sem esses dados abre, mas a volta reprova a fase com `legacy_rollback_reconciliation_pending`, e `detail` traz o nome da parte. Os códigos aceitos estão em `docs/migracao-legado/volta-atras.md`.
- O motivo da reprovação e as diferenças ficam em `<execucao>-return_pre_open.json` e `<execucao>-return_post_open.json`, na pasta de trabalho.
- Cada volta confere de novo os hashes do retrato e do manifesto, e compara todas as outras organizações da cópia antes e depois, uma por vez. Mudança em qualquer uma reprova com `return_changed_other_organization`. O recibo diz quantas foram comparadas: zero quer dizer que o ensaio tinha uma organização só.
- Com as duas aprovadas, nasce `<execucao>-rollback-receipts.json`, já no formato da origem `rollbackReceipts`. Aponte o índice de origens para ele; ninguém digita a prova.
- A prova usa lançamento financeiro. Entrada de veículo, documento fiscal e envio confirmado são provados nas suítes de banco da volta.

### Preparar, congelar e abrir

O pedido tem `tenantId`, `batchId`, `identity` (com `batch_ref` igual ao lote) e `actorUserId`. Congelar e abrir pedem também `t0`, o instante marcado para a abertura, depois do fim previsto da carga. Abrir antes dele é recusado, porque a volta só captura o que foi gravado a partir de T0. Se a carga passar de T0, os lançamentos dela aparecem na captura como se fossem operação. Congelar aceita ainda `rehearsal_origins`, um índice com `acceptanceReceipt` e `rehearsalWindow` do mesmo corte: os tempos ficam gravados, e sem eles a volta antes da abertura não fica pronta. Abrir pede ainda os caminhos `financial_evidence`, `package`, `approval` e `authorization`.

Papel e permissão de quem conduz são lidos do banco no ato. A cobertura dos escritores é medida no commit aprovado, com a árvore limpa. O tempo máximo de um trabalho em andamento vem de `LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS`; sem ele, o congelamento é recusado. Tarefas em processamento fora do PostgreSQL não são contadas: pare o executor de filas antes de congelar. A abertura exige pacote pronto, autorização no prazo, junta unânime, ordem do dono e portão financeiro aprovado.

### Semana seguinte

O pedido tem `tenantId`, `approvedHead`, `cutoverReceiptSha256`, `openedAt`, `businessDayUtc` e `accepted`. Cada item de `accepted` traz `code`, `count`, `responsibleRef` e `deadlineUtc`. Meça sobre a cópia do dia restaurada nesta máquina. O recibo só nasce quando toda pendência tem responsável. `--review` recebe a lista do encerramento e diz o que falta; quem encerra é o serviço autenticado.

## Encerramento pós-virada

`closeout.mjs` é um adaptador estreito: `closeLegacyImport(service, actor, input)` exige o serviço autenticado (papel de plataforma + `platform:legacy-import:run`) e nunca abre conexão, nunca lê segredo e nunca executa backup/restore/corte/rollback. Execução direta do arquivo é proibida. O fechamento grava só a auditoria append-only; retenção é indefinida. Roteiro em `docs/migracao-legado/pos-virada.md`.
