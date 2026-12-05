# Carga do arquivo fiscal antigo

Bloco: `B-LEG-M07-08`
Versão: `legacy_fiscal_archive@2026-12-04.b-leg-m07-08`

## O que este bloco entrega

As notas do sistema velho (`documentos_fiscais`, 31.618 linhas medidas no estudo de 29/11) entram como **histórico
consultável**, ligadas ao processo pela correspondência `LegacyRecordMap`. Decisão do dono: notas antigas vão para o
arquivo — **nenhuma é reemitida e nenhuma é descartada**. O caminho é só de arquivo: não alcança o módulo fiscal vivo,
o emissor, gateway, cobrança, notificação ou job (`tests/legacy-fiscal-archive-no-reissue.test.ts`).

Estado: executor preparado somente para snapshot sintético. A carga real continua proibida até a virada
(`D-MIG-BANCO-SO-NA-VIRADA`), como no restante do M14.

## Tabelas e destino

| Tabela velha | Linhas medidas | Destino |
|---|---|---|
| `documentos_fiscais` | 31.618 | `HistoricalRecord` (`documentos_fiscais@1`), com `df_json` sanitizado; correspondência em `LegacyRecordMap` |
| `tabela_servicos` | 0 | estrutura preservada (`tabela_servicos@1`, `structure_only`); não cria configuração fiscal ativa |
| `unid_fed` | 27 | `HistoricalRecord` (`unid_fed@1`); `uf_aliqinterna` fica no histórico, sem regra operacional |

Colunas de correspondência (viram `LegacyRecordMap`, alvo `HistoricalRecord`): `df_id` (1:1), `df_id_veic`, `df_empresa`,
`df_setor`, `df_patio`, `df_uop`, `df_nome` (1:N). As demais colunas ficam no payload do arquivo, com o valor original.

- `df_delegacia`: o inventário a rótula `sempre_vazia`, mas o valor medido é **0 em 100% das linhas** (`DIC/dic-L06.csv`).
  Por isso é histórico preservado, não `structure_only` (que recusaria o valor 0). Nenhuma tela usa o valor.
- `df_placa` (destino de trabalho `ImpoundProcess`) é do **M01**; `ts_cidade`, `uf_uf` e `uf_cod_ibge` (destino
  `GeographicCode`) são do **M12**. Aqui as colunas são preservadas no arquivo; a projeção de trabalho é daqueles blocos.
- `df_valor` é preservado como o texto original do velho (varchar). O total da lista e o relatório são do `B-LEG-M07-07`.
- As colunas DF-e de `veiculos` (`ve_tipo_dfe`, `ve_chave_dfe`, `ve_num_dfe`, `ve_data_dfe`, `ve_obs_dfe`) são do
  `B-LEG-M07-05` (`PLANO/M07-rastreabilidade.csv`); este bloco não as carrega.

## Situação da nota

Domínio medido de `df_status` (5 valores texto, 0% vazio): o mapa é fechado e fail-closed.

| Velho | Canônico |
|---|---|
| Em Processamento | `PROCESSING` |
| Confirmada | `CONFIRMED` |
| Rejeitado | `REJECTED` |
| Em Cancelamento | `CANCEL_REQUESTED` |
| Cancelada | `CANCELLED` |

Fora do mapa (inclusive vazio) → espera **`FIS_STATUS_UNKNOWN`** (`review`), com o texto original preservado no payload e
o grupo de reconciliação `NAO_MAPEADA`. O executor não inventa tradução.

`df_tipo` medido: `NFS-e`, `CT-e` e 2 linhas vazias. O grupo de reconciliação usa o próprio valor; vazio vira `SEM_TIPO` e
valor inesperado vira `OUTRO_TIPO`. O velho não tem coluna de série: o grupo usa a constante `SEM_SERIE`.

## Área de espera

| Código | Regra que o gera | Efeito |
|---|---|---|
| `FIS_STATUS_UNKNOWN` | `df_status` fora do mapa | nota preservada, sem tradução; decisão humana |
| `FIS_PROCESS_UNLINKED` | `df_id_veic` vazio **ou 0** (mínimo medido = 0, 5 vazios) | nota preservada, vínculo pendente |
| `DATE_IMPOSSIBLE` | `df_emissao` fora da escala civil (regra do M14) | data de negócio nula, original preservado |
| `CREDENTIAL_REMOVED` | credencial do emissor dentro de `df_json` | `info`: sanitização esperada, não é perda |

Os dois códigos `FIS_*` entram na trava de domínio do banco pela migração
`20261204140000_add_fiscal_archive_issue_codes`, que recria o CHECK na mesma transação **sem tirar nenhum dos 10 códigos
anteriores**. Drill por prefixo: `tests/legacy-fiscal-archive-issue-codes-migration-drill-db.test.ts`.

## Credencial e conteúdo sensível

`df_json` é o retorno do emissor antigo. Antes de gravar, o transformador remove as chaves de credencial
(`token`, `access_token`, `refresh_token`, `authorization`, `bearer`, `password`, `senha`, `secret`, `api_key`, `key`,
`credential`, `credencial`, e as chaves de caminho/bucket/base64 já proibidas na projeção do M14) e troca conteúdo binário
pelo marcador `conteudo binario preservado no acervo`. O original íntegro permanece no acervo bruto do M14. A chave de
acesso do CT-e (`df_id_nota`) **não** é credencial: é dado do documento e fica preservada no arquivo, cujo leitor exige a
chave financeira.

## Organização e filial

`df_empresa` é **filial dentro da organização do lote** (`D-M02-7`), nunca o contexto da organização. Sem versão aprovada
do de-para a carga recusa (`legacy_import_decision_required:D-M14-05`); de-para apontando para filial de outra organização
é recusado antes de qualquer escrita (`legacy_import_branch_outside_tenant`).

## Reconciliação e aceite

`toLegacyFiscalReconciliationSnapshot(result)` alimenta o motor do `B-LEG-M14-09`:

- contagens: `lidas = preservadas + em espera + estrutura`, por tabela, sem chave faltando nem sobrando;
- fiscal: por tipo/série/situação, `sourceCount` (velho) × `targetCount` (registro gravado no arquivo). Toda nota é
  preservada, inclusive a que está em espera — por isso a diferença é zero e o relatório fica `ready`.

Aceite do bloco: as 31.618 notas do velho fecham com arquivo + espera; nenhuma reemitida; nada descartado. A prova local
é a partição exata sobre o lote sintético (`tests/legacy-fiscal-archive-load.test.ts`); a contagem da virada é medida de
novo no snapshot real, como no contrato do M14.

## Permissões

- Leitura do arquivo fiscal: `legacy_archive:read` + `legacy_archive:read_financial` (as três fontes são financeiras).
- Execução da carga: `platform_admin`/`super_admin` com `platform:legacy-import:run`, como no M14.
- A tela (aba "Notas do sistema antigo" no detalhe do processo) fica para o bloco de telas, depois do servidor
  (decisão do dono de 01/12 ~23:42). Este bloco entrega o servidor e a leitura pela API do arquivo já existente.
