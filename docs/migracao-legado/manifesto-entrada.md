# Manifesto de entrada do legado

## Situação atual

`NÃO EXECUTADO COM DADO REAL`. O banco original será recebido somente na virada. O bloco entrega o formato, os denominadores e a prova sintética do gerador.

| Denominador do estudo | Valor |
|---|---:|
| Tabelas | 88 |
| Linhas agregadas | 1.127.662 |
| Itens de esquema do M14 | 330 |
| Colunas M14 sempre vazias | 59 |
| Tabelas M14 sem linhas | 4 |

Fontes versionadas e sem conteúdo de linha:

- `inventario-tabelas-estudo.csv`: nomes das 88 tabelas e contagens agregadas do estudo;
- `inventario-esquema-m14.csv`: os 330 itens do M14, com classificação e uso;
- `scripts/legacy-import/manifest.mjs`: valida o recebimento e calcula os hashes.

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

## Execução na virada ou em ensaio autorizado

```text
node scripts/legacy-import/manifest.mjs \
  --receipt <recibo-privado.json> \
  --table-inventory docs/migracao-legado/inventario-tabelas-estudo.csv \
  --schema-inventory docs/migracao-legado/inventario-esquema-m14.csv \
  --files-root <area-privada-do-snapshot> \
  --expected-table-count 88 \
  --expected-total-rows <total-exato-do-snapshot-aprovado> \
  --output <manifesto-privado-novo.json>
```

O total da virada é medido novamente. O valor 1.127.662 é usado apenas na prova do snapshot do estudo e nos testes sintéticos deste bloco.

## Forma da saída

O JSON gerado contém:

- versão do contrato e metadados técnicos allowlist do snapshot;
- resumo com quantidade de tabelas, soma de linhas, 330 itens, 59 vazios e hash do lote;
- uma linha por tabela com nome, contagem e SHA-256;
- uma linha por item de esquema M14, sem valor de negócio.

Ele não contém conteúdo de linha, caminho absoluto, endereço de armazenamento, credencial, nome de pessoa, documento, placa, e-mail ou valor financeiro.

## Falhas que interrompem o lote

- tabela ausente, inesperada ou duplicada;
- soma de linhas diferente do total aprovado;
- item ausente entre os 330 ou contagem de vazios diferente de 59;
- qualquer uma das quatro tabelas M14 sem linhas fora da contagem zero;
- hash ausente ou inválido;
- caminho absoluto, travessia de diretório ou link simbólico;
- campo não reconhecido ou indício de segredo.

Não existe modo tolerante. A divergência é registrada para apuração e o bruto continua preservado.
