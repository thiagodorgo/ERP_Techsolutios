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

## Encerramento pós-virada

`closeout.mjs` é um adaptador estreito: `closeLegacyImport(service, actor, input)` exige o serviço autenticado (papel de plataforma + `platform:legacy-import:run`) e nunca abre conexão, nunca lê segredo e nunca executa backup/restore/corte/rollback. Execução direta do arquivo é proibida. O fechamento grava só a auditoria append-only; retenção é indefinida. Roteiro em `docs/migracao-legado/pos-virada.md`.
