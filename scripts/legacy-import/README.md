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
| `financial-conference.ts` | `<evidencia.json>` ou `--record <evidencia.json> <relatorio-novo.json>` | Recusa chave repetida, roda o portão financeiro e abre uma linha por diferença, com motivo. A tela mostra só o parecer e as quantidades. |
| `load-fingerprint.ts` | `--measure <pedido.json> <retrato-novo.json>` ou `--compare <antes.json> <depois.json>` | Conta linhas, soma centavos e resume o conteúdo de 21 tabelas da organização. Serve para provar que repetir a carga não muda nada. O pedido traz `tenantId`. |
| `rehearsal-step.ts` | `<pedido.json>`, chamado pelo `--record-evidence` | Executa uma fase do ensaio integral e responde no formato do cronômetro. |
| `cutover-transition.ts` | `[--dry-run\|--apply] prepare\|freeze\|open <pedido.json>` | Prepara, congela ou abre. Sem `--apply`, faz tudo e desfaz antes de confirmar. |
| `post-cutover-followup.ts` | `<pedido.json>`, `--record <pedido.json> <recibo-novo.json>` ou `--review <lista.json>` | Mede o dia nas cinco áreas ou confere a seco se a semana pode ser encerrada. |

### Ensaio integral

No pedido de `cutover.sh --record-evidence`, use `["node", "--import", "tsx", "scripts/legacy-import/rehearsal-step.ts", "<pedido.json>"]` em `source_frozen`, `load`, `reconciliation`, `restore`, `external_effects` e `probe`. O pedido da fase tem `organization_ref`, `tenantId`, `snapshot_path`, `manifest_path`, `work_folder`, `api_url`, `yards` e `restore_request`. A sessão da API vai em `ERP_REHEARSAL_TOKEN`, nunca no arquivo.

- `source_frozen` confere os hashes do retrato e do manifesto com a identidade aprovada e anota os envios já existentes. O bloqueio de escrita no sistema antigo é provado à parte, no registro `writeFreezeProbe`.
- `load` carrega os pátios na ordem, repete a carga inteira e compara os dois retratos. As diferenças ficam em `<execucao>-load-differences.json`.
- `reconciliation` exige cada lote concluído, com a conciliação gravada e pronta.
- `restore` usa o `measured_restore`, com as mesmas variáveis.
- `external_effects` exige que nenhuma fila tenha tentado envio desde o início, nem reenviado algo já tentado.
- `peak_disk_bytes` é o maior tamanho do banco medido depois da carga e no fim, somado aos arquivos guardados.

`return_pre_open` e `return_post_open` não têm executor aqui: `rehearsal-step.ts` recusa as duas, e o pedido precisa apontar para a ferramenta da volta atrás. Sem isso o ensaio para e nenhum recibo nasce.

### Preparar, congelar e abrir

O pedido tem `tenantId`, `batchId`, `identity` (com `batch_ref` igual ao lote) e `actorUserId`. Congelar e abrir pedem também `t0`. Abrir pede ainda os caminhos `financial_evidence`, `package`, `approval` e `authorization`.

Papel e permissão de quem conduz são lidos do banco no ato. A cobertura dos escritores é medida no commit aprovado, com a árvore limpa. O tempo máximo de um trabalho em andamento vem de `LEGACY_M14_ROLLBACK_MAX_WORK_SECONDS`; sem ele, o congelamento é recusado. Tarefas em processamento fora do PostgreSQL não são contadas: pare o executor de filas antes de congelar. A abertura exige pacote pronto, autorização no prazo, junta unânime, ordem do dono e portão financeiro aprovado.

### Semana seguinte

O pedido tem `tenantId`, `approvedHead`, `cutoverReceiptSha256`, `openedAt`, `businessDayUtc` e `accepted`. Cada item de `accepted` traz `code`, `count`, `responsibleRef` e `deadlineUtc`. Meça sobre a cópia do dia restaurada nesta máquina. O recibo só nasce quando toda pendência tem responsável. `--review` recebe a lista do encerramento e diz o que falta; quem encerra é o serviço autenticado.

## Encerramento pós-virada

`closeout.mjs` é um adaptador estreito: `closeLegacyImport(service, actor, input)` exige o serviço autenticado (papel de plataforma + `platform:legacy-import:run`) e nunca abre conexão, nunca lê segredo e nunca executa backup/restore/corte/rollback. Execução direta do arquivo é proibida. O fechamento grava só a auditoria append-only; retenção é indefinida. Roteiro em `docs/migracao-legado/pos-virada.md`.
