# Manifesto de entrada do legado

## Situação atual

`NÃO EXECUTADO COM DADO REAL`. O banco original será recebido somente na virada. O bloco entrega o formato, os denominadores e a prova sintética do gerador.

| Denominador do estudo | Valor |
|---|---:|
| Tabelas | 88 |
| Linhas agregadas | 1.127.662 |
| Colunas do esquema completo do sistema velho | 1.674 |
| Itens de esquema do M14 | 330 |
| Colunas M14 sempre vazias | 59 |
| Tabelas M14 sem linhas | 4 |

Fontes versionadas e sem conteúdo de linha:

- `inventario-tabelas-estudo.csv`: nomes das 88 tabelas e contagens agregadas do estudo;
- `esquema-esperado.csv`: o esquema esperado COMPLETO do sistema velho, só metadado (`table;column;module`): as 88 tabelas, as 1.674 colunas e o módulo dono de cada coluna, sem nenhum valor;
- `inventario-esquema-m14.csv`: os 330 itens do M14, com classificação e uso (o mapa de destino das colunas do M14);
- `docs/migracao-legado/inventario-acervo-varejo.csv`: as 8 tabelas de vendas/produtos lidas pelos relatórios órfãos do M13, destinadas ao acervo privado e ainda aguardando recebimento;
- `scripts/legacy-import/manifest.mjs`: valida o recebimento e calcula os hashes.

O inventário suplementar de varejo não altera o denominador de 88 tabelas nem as 1.674 colunas do snapshot do estudo: essas oito tabelas estão ausentes do snapshot do estudo e, por isso, não podem receber contagem ou esquema inventado. Ele registra a obrigação de recebê-las e preservá-las no acervo privado. Quando os originais forem entregues, sua contagem e seu esquema serão medidos do pacote privado antes da incorporação ao manifesto da virada; até lá, o estado permanece `aguarda_recebimento` e o lote principal continua fail-closed.

## Entrada privada do gerador

O recibo é JSON e fica fora do repositório:

```json
{
  "snapshot": {
    "id": "snapshot-sintetico-ou-identificador-opaco",
    "captured_at": "2026-11-30T00:00:00Z",
    "encoding": "utf8mb4",
    "timezone": "UTC",
    "schema_sha256": "64-caracteres-hexadecimais"
  },
  "tables": [
    { "name": "nome_tecnico", "rows": 0, "file": "tables/nome_tecnico.ndjson" }
  ]
}
```

Somente essas chaves são aceitas. `file` é relativo à área privada e não pode escapar dela.

Os metadados de proveniência são validados antes de ler os arquivos de tabela:

- `captured_at`: instante RFC3339 com data de calendário válida, hora de 00 a 23, minutos e segundos de 00 a 59 e offset explícito (`Z` ou `±HH:MM`). Frações de segundo são aceitas; `-00:00` (offset desconhecido) é recusado.
- `timezone`: `UTC` ou identificador de fuso reconhecido pelo runtime (`Intl.DateTimeFormat`), como `America/Sao_Paulo`.
- `encoding`: `utf8mb4`, `utf8` ou `utf-8`, sem distinguir maiúsculas, compatível com o NDJSON UTF-8 documentado abaixo. Outros encodings exigem conversão privada antes do recebimento.

Chaves desconhecidas e nomes de tabela inválidos são recusados sem reproduzir esses valores no erro. O motivo e a posição estrutural continuam disponíveis, sem conteúdo do recibo privado.

### Seção opcional `transfers` (B-GRV-MIGRACAO-MIDIA)

Quando o dump do banco ou a mídia chegam pelo envio da virada (link temporário multipart), o recibo declara cada
arquivo enviado numa lista `transfers`:

```json
{
  "transfers": [
    { "kind": "database", "upload_id": "uuid-do-envio", "size_bytes": 4096, "sha256": "64-caracteres-hexadecimais" }
  ]
}
```

- chaves exatas `kind`, `upload_id`, `size_bytes` e `sha256`; qualquer outra chave é recusada;
- `kind` só `database` ou `media`;
- `upload_id` é o UUID do envio, em minúsculas, sem repetir na lista;
- `size_bytes` é inteiro maior que zero, até 5 GiB;
- `sha256` tem 64 caracteres hexadecimais minúsculos.

A seção é opcional: sem ela, o manifesto sai igual ao de antes. Com ela, a saída repete a lista validada em
`transfers`. O lote só segue quando o servidor confere que cada `upload_id` declarado é da mesma organização e do
mesmo lote, está concluído e tem o mesmo tamanho e o mesmo SHA-256 (`transfer_not_ready` ou `transfer_mismatch`,
sem escrita nenhuma). O recibo nunca traz endereço de armazenamento, chave de objeto nem link de envio.

## Formato de cada arquivo de tabela

Cada `file` é um NDJSON em UTF-8, com fim de linha LF ou CRLF:

```text
{"$columns": ["coluna_a", "coluna_b"]}
{"coluna_a": "...", "coluna_b": "..."}
{"coluna_a": "...", "coluna_b": "..."}
```

- A 1ª linha é o cabeçalho, com as colunas da tabela no pacote recebido. Ele existe também na tabela sem linhas, para que o esquema dela seja medido.
- Cada linha física depois do cabeçalho é um registro, e o registro tem exatamente as colunas do cabeçalho.
- `rows` do recibo é o número de registros, contado fisicamente no arquivo (o cabeçalho não conta). O valor declarado não substitui a contagem.

## Esquema esperado completo

O pacote é conferido contra o esquema COMPLETO do sistema velho, não só contra as colunas do M14. O dump real traz cada tabela inteira, e tabelas como `itens_planilha` e `conta_corrente` têm colunas de outros módulos ao lado das do M14.

- `esquema-esperado.csv` tem uma linha `tabela;coluna;módulo` por coluna, tabelas em ordem de unidade de código e colunas na ordem da declaração. É gerado das instruções `CREATE TABLE` do esquema do velho: o gerador lê só o nome da tabela e o nome de cada coluna e ignora o resto do arquivo (tipos, padrões e qualquer instrução de dado). O módulo dono de cada coluna vem do mapa `tabela.coluna` → módulo do estudo; coluna sem dono, dono sem coluna ou linha desconhecida dentro de um `CREATE TABLE` recusam a geração.
- As colunas que o esquema esperado atribui ao M14 são exatamente as 330 do `inventario-esquema-m14.csv`, e as tabelas dele são exatamente as 88 do `inventario-tabelas-estudo.csv`; divergência recusa o lote.
- Coluna de outro módulo numa tabela compartilhada é aceita e atribuída ao módulo dono: a saída conta as colunas por módulo em cada tabela e no resumo, e lista cada coluna recebida com o módulo dono. O inventário do M14 continua sendo o mapa de destino só das 330 colunas dele.

Para refazer o arquivo quando o esquema do velho mudar (os dois arquivos de entrada ficam fora do repositório):

```text
node scripts/legacy-import/manifest.mjs esquema-esperado --create-tables <esquema-do-velho.sql> \
  --column-modules <itens-do-estudo.csv> \
  --output docs/migracao-legado/esquema-esperado.csv
```

## Regra do `schema_sha256`

O esquema é medido no pacote recebido, nunca no CSV do repositório:

1. para cada tabela, as colunas vêm do cabeçalho do próprio arquivo;
2. para TODA tabela, as colunas recebidas são exatamente as do esquema esperado completo (`esquema-esperado.csv`), sem falta nem sobra; somadas, são as 1.674 colunas, entre elas os 330 itens do M14;
3. o texto canônico do esquema recebido tem uma linha `tabela.coluna` por coluna de todas as tabelas do pacote, terminada em LF, com tabelas e colunas em ordem de unidade de código;
4. `schema_sha256` é o SHA-256 desse texto em UTF-8, e tem de ser igual ao SHA-256 do mesmo texto calculado sobre o esquema esperado completo.

O fim de linha do pacote (LF ou CRLF) e a ordem das colunas no arquivo não mudam o valor. O gerador calcula o hash e recusa o lote se ele diferir do `schema_sha256` do recibo ou do hash do esquema esperado completo. A mensagem de erro traz só o código do erro e o campo estrutural, nunca o valor do hash (formatador único, emenda E-M14-01).

## Execução na virada ou em ensaio autorizado

```text
node scripts/legacy-import/manifest.mjs \
  --receipt <recibo-privado.json> \
  --table-inventory docs/migracao-legado/inventario-tabelas-estudo.csv \
  --schema-inventory docs/migracao-legado/inventario-esquema-m14.csv \
  --expected-schema docs/migracao-legado/esquema-esperado.csv \
  --files-root <area-privada-do-snapshot> \
  --expected-table-count 88 \
  --expected-total-rows <total-exato-do-snapshot-aprovado> \
  --output <manifesto-privado-novo.json>
```

O total da virada é medido novamente. O valor 1.127.662 é usado apenas na prova do snapshot do estudo e nos testes sintéticos deste bloco.

## Forma da saída

O JSON gerado contém:

- versão do contrato e metadados técnicos allowlist do snapshot;
- resumo com quantidade de tabelas, soma de linhas, 330 itens, 59 vazios, 1.674 colunas do esquema completo, hash do esquema esperado, colunas por módulo dono e hash do lote;
- uma linha por tabela com nome, contagem, SHA-256, quantidade de colunas e colunas por módulo dono;
- uma linha por item de esquema M14, sem valor de negócio;
- uma linha por coluna recebida (`tabela.coluna`) com o módulo dono.

Ele não contém conteúdo de linha, caminho absoluto, endereço de armazenamento, credencial, nome de pessoa, documento, placa, e-mail ou valor financeiro.

Erros de leitura do recibo e de JSON inválido são informados sem reproduzir caminhos ou conteúdo privado.
Outras falhas operacionais (leitura, escrita e permissões de arquivos) retornam uma mensagem genérica;
o operador confere os arquivos na área privada. O CLI não imprime a mensagem nativa nem a pilha desses erros.
As recusas de validação abaixo continuam trazendo o motivo técnico, por um código de erro estável. A mensagem traz só o código do erro, o número da linha e o campo estrutural — nunca valor, caminho, hash, nome de arquivo ou conteúdo (formatador único, emenda E-M14-01).

## Falhas que interrompem o lote

Nenhuma destas recusas ecoa nome, valor, caminho ou hash: a mensagem traz só o código do erro, o número da linha e o campo estrutural.

- tabela esperada ausente ou tabela não esperada; tabela duplicada;
- soma de linhas diferente do total aprovado;
- item ausente entre os 330 ou contagem de vazios diferente de 59;
- linhas físicas de um arquivo de tabela em número diferente da contagem declarada no recibo;
- `schema_sha256` diferente do calculado sobre o esquema recebido no pacote;
- `schema_sha256` diferente do hash do esquema esperado completo;
- arquivo de tabela sem cabeçalho, linha que não é JSON, linha sem colunas (`{}`) ou registro com coluna a mais ou a menos que o cabeçalho;
- coluna faltando ou sobrando em relação ao esquema esperado completo, em qualquer tabela (coluna de outro módulo numa tabela compartilhada não é sobra: é aceita e atribuída ao dono);
- esquema esperado que diverge das 88 tabelas do inventário ou que não atribui ao M14 exatamente os 330 itens do inventário M14;
- qualquer uma das quatro tabelas M14 sem linhas fora da contagem zero;
- hash ausente ou inválido;
- caminho absoluto, travessia de diretório ou link simbólico;
- campo não reconhecido ou indício de segredo;
- nome de tabela inválido (sem ecoar o valor recebido);
- `captured_at`, `timezone` ou `encoding` fora do formato de proveniência acima.
- `transfers` que não é lista, com chave fora das quatro, `kind` fora de `database`/`media`, `upload_id` que não é UUID ou repetido, `size_bytes` fora de 1 byte a 5 GiB ou `sha256` inválido.

Não existe modo tolerante. A divergência é registrada para apuração e o bruto continua preservado.
