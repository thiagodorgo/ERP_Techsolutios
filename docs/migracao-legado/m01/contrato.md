# Contrato de carga do M01 — `m01_load@1` (B-LEG-M01-12a)

Este contrato diz, coluna a coluna, para onde vai cada uma das **217 colunas** das **18 tabelas** do pátio legado
(M01) quando o importador do M14 rodar. Ele não carrega nada: é o contrato que o M14 executa. A fatia 12a entrega o
contrato, o validador puro e a prova sintética; a fatia 12b (carga no banco de teste) está **PARADA** até as
dependências entrarem na `main`.

| Artefato | O que é |
|---|---|
| `colunas.csv` | 217 linhas, uma por `item_id` do inventário, com destino, transformação, regra de nulo, regra de sujo e evidência |
| `estados.csv` | 23 linhas, o de-para versionado `ve_status@1` da situação do veículo |
| `src/modules/legacy-import/contracts/m01-load-contract.ts` | validador e de-para puros (sem I/O, sem banco, sem rede) |
| `tests/legacy-m01-contract.test.ts`, `tests/legacy-m01-reconciliation.test.ts` | prova sintética (T-01 a T-05) |
| `tests/fixtures/legacy-m01/m01-sintetico.json` | fixture 100% fictícia |

## 1. Versões e proveniência

- Contrato: `m01_load@1`. Mapa de situação: `ve_status@1`. Toda linha dos dois CSVs carrega a versão.
- Base medida: `origin/main` em `f02b6c89` (schema, dicionários e motor de reconciliação do M14).
- Inventário de origem (gerador, não dependência de CI), com SHA-256 aferido na geração:
  - `PLANO/itens-por-modulo/M01.csv` — `25f2f1bb3dbafce43251af53f43002a4b74fc4181f1febb7eb40f18d4f5eef73`
  - `MOD/coluna-x-destino.csv` — `01d3ec8a915d692dc68c6887793c9a4875192375366adc79f35e5e443f302410`
- Domínio de situação: dump externo do domínio `status_veiculos` de 18/11, SHA-256
  `A84D3F2826FB0D39A3072CB8F8F8AEECC138904DFAA3AE8FFA93B58C22E82453`. Nenhum outro dado do dump entra neste repositório.
- A coluna `source_evidence` aponta a linha de cada fonte (`arquivo:linha`), separadas por `|`.

## 2. Colunas (`colunas.csv`)

Distribuição pela classe do estudo: **91 trabalho · 81 correspondência · 16 histórico · 29 sem destino** = 217.

| Classe | `destination_kind` | O que significa |
|---|---|---|
| trabalho | `work\|private_archive` | vira campo vivo do processo; o original vai ao acervo privado |
| correspondencia | `map\|private_archive` | vira chave de vínculo (`LegacyRecordMap`) ou código do domínio |
| historico | `history\|private_archive` | vira `HistoricalRecord` consultável |
| sem_destino | `private_archive` ou `structure_only\|private_archive` | só acervo privado (credencial, dado pessoal, ponteiro de anexo, estrutura vazia) |

Regras que o validador (`validateM01ColumnContract`) impõe, cada uma com nome de problema próprio:

1. Exatamente os 217 IDs, sem duplicata nem lacuna; 18 tabelas; contagem por classe igual à do inventário.
2. Nenhum destino vazio; todo destino vivo tem campo; todo campo de schema citado existe no `prisma/schema.prisma`.
3. **Nenhuma coluna é descartada**: toda linha leva `private_archive` (o original é preservado).
4. Coluna `sem_destino` nunca tem destino vivo; transformação privada (`credential_removed`,
   `pii_private_archive_only`, `structure_only_empty`, `attachment_pointer`) nunca vai a destino vivo.
5. Destino que depende de bloco ainda fora da `main` usa `pending:<bloco>:<Modelo.campo>` e materialização
   `destino_pendente:<bloco>` — a linha está declarada e a carga dela fica **bloqueada** até o bloco dono entrar.
   Hoje: 9 linhas para `M01-04` (restrição legal e perfil operacional) e 2 para `M01-06`.
6. Seis colunas podem mandar a linha inteira para a área de espera e levam `hold` no destino:
   `ve_status`, `ve_data_entrada`, `ve_data_saida`, `ve_patio`, `ve_empresa`, `ve_confirmado`
   (regra de sujo `linha_para_espera:<motivo>`).

`splitM01RowByDestination` separa uma linha de origem em: colunas vivas (com valor), colunas só do acervo privado
(**só os nomes**, nunca o valor) e colunas fora do M01. É o que impede coluna privada de chegar a uma projeção pública.

## 3. Situação do veículo (`estados.csv`, `ve_status@1`)

O domínio tem **23 códigos**; a contagem é cruzada com `LEGACY_DICTIONARY_EXPECTED_COUNTS.status_veiculos` pelo
`compileLegacyDictionary` do produto antes de qualquer regra própria.

Régua do modo A da tela antiga (decisão do dono §8-D1, opção C): **{1, 5, 7, 8, 9, 12, 13, 15, 16}** é trabalho,
com ou sem data de saída.

| Códigos | Com data de saída | Sem data de saída |
|---|---|---|
| 1, 5 | trabalho, `ACTIVE_CUSTODY` | trabalho, `ACTIVE_CUSTODY` |
| 13 | trabalho, `IN_REMOVAL` (a caminho) | idem |
| 15, 16 | trabalho, `ACTIVE_CUSTODY`, materialização bloqueada por `M01-04` | idem |
| 7, 8 | trabalho, sem estado; bloqueada por `M06` | idem |
| 9, 12 | trabalho, sem estado; bloqueada por `M01-01` | idem |
| 6, 10, 11, 17, 18, 20, 21, 23 (fora do A, com ocorrência) | histórico | espera `sem_data_saida_fisica` |
| 2, 3, 4, 14, 19, 22 (reserva do domínio, sem ocorrência no dump) | espera `codigo_sem_ocorrencia` | espera `codigo_sem_ocorrencia` |
| nulo, vazio, fora do domínio, texto | espera `status_desconhecido` | espera `status_desconhecido` |

As colunas de modo (`A|F`, `B`, `R`, `L`, `O`) registram em que filtros da tela antiga o código aparecia (RN-PP-002).

## 4. Decisão por veículo (`decideM01VehicleRow`)

Ordem fixa, primeira regra que casa vence:

1. Pátio de teste → espera `registro_de_teste` (classe de registro `test`), nunca processo vivo.
   Em seguida, a marca de exclusão (`ve_apagado`), comparada como está gravada: `S` → **excluído**, só arquivo, nunca
   processo; `N` segue; vazia, nula ou qualquer outro valor → espera `marca_exclusao_indefinida`. A tela antiga só
   mostrava `N`.
2. Situação desconhecida → espera `status_desconhecido`.
3. Fora do modo A: código de reserva → seu motivo; sem saída → `sem_data_saida_fisica`; saída inválida →
   `data_saida_invalida`; senão histórico.
4. No modo A: entrada não confirmada fora do trânsito → `entrada_nao_confirmada`; pátio sem mapa →
   `patio_nao_mapeado`; empresa sem filial → `filial_nao_mapeada`; entrada inválida → `data_entrada_invalida`;
   senão trabalho, com o estado do mapa e materialização `awaiting_m14_projection` (ou `blocked_dependency` quando o
   código tem dependência ou não tem estado).
5. A organização é **sempre a do ator autenticado** (`actorTenantId`); nada da linha de origem decide organização.

### Dados aprovados para carga e inclusão no pátio

A referência imutável da fonte aprovada vincula o retrato e o manifesto aos metadados `m01Projection`.
O produtor inclui as versões efetivas de `M01_LOAD_CONTRACT_VERSION` e `M01_STATUS_MAP_VERSION`, a data da
virada, os de-paras do M01 e o conjunto completo `testYardKeys` da régua E-061. Uma lista vazia aprovada é
representada por um conjunto vazio. A ausência da lista impede a inclusão.

Para uma chave de origem examinada e deixada em espera por falta de correspondência, o produtor declara a chave
em `unmappedYardKeys` ou `unmappedBranchKeys`. A inclusão exige essa declaração ou uma correspondência aprovada
para as chaves da ficha. O conjunto de pátios de teste também comprova que a chave de pátio foi examinada.

A inclusão consulta a aprovação da organização da ficha e compara o retrato e as versões com o lote associado
antes de recalcular a elegibilidade. O leitor consulta os metadados aprovados sem abrir as tabelas brutas da fonte.

### Motivos de espera e código controlado do M14

| Motivo | `LegacyImportIssueCode` |
|---|---|
| `status_desconhecido` | `UNKNOWN_CODE` |
| `codigo_sem_ocorrencia` | `AMBIGUOUS_OPEN_STATE` |
| `sem_data_saida_fisica` | `NO_EXIT_DATE` |
| `data_saida_invalida` | `DATE_IMPOSSIBLE` |
| `data_entrada_invalida` | `DATE_IMPOSSIBLE` |
| `entrada_nao_confirmada` | `AMBIGUOUS_OPEN_STATE` |
| `registro_de_teste` | `TEST_ROW` |
| `vinculo_ambiguo` | `ORPHAN_PARENT` |
| `patio_nao_mapeado` | `ORPHAN_PARENT` |
| `filial_nao_mapeada` | `ORPHAN_PARENT` |
| `marca_exclusao_indefinida` | `AMBIGUOUS_OPEN_STATE` |

A espera nunca descarta: a linha e o original vão para a área de espera do M14 com o motivo, para decisão humana.

### Excluído no sistema antigo

O excluído não ocupa vaga, não gera diária, não cria pessoa e não sai em edital. O registro inteiro continua no arquivo.
Quem tem dinheiro recebido, cobrança aberta ou item travado vai **também** para a lista de pendências
(`excluido_no_antigo;<sinais>`), para uma pessoa decidir; só foto ou vistoria conta no relatório e não vira pendência.
O levantamento desses sinais (`collectM01ExcludedSignals`) é obrigatório e tem uma entrada por excluído: sem ele a carga
recusa antes do lote (`legacy_m01_excluded_signals_missing`); pela metade, antes do primeiro processo
(`legacy_m01_excluded_signals_incomplete`).

### Repetir a carga

- Mesmo lote, retomado depois de uma queda: quem ele já carregou conta como "já carregado", sem pendência e sem mudança.
- Lote novo com os mesmos veículos: para com `legacy_m01_source_empty` e nada é gravado. O arquivo guarda cada veículo no
  lote de origem. **A carga de produção é uma só**; repetir com retrato novo exige base limpa.
- Linha do antigo que mudou depois de arquivada: a carga de pessoas recusa com `source_record_changed`.
- Registro já promovido à mão: espera `ja_promovido_do_arquivo`, sem segundo processo.
- Excluído que já era processo de outra carga: o processo não é tocado; aviso `excluido_no_antigo_depois_da_carga`.

### Placa e identificação

Placa válida = três letras, um número, uma letra ou número, dois números. `AAA0000` (três letras iguais e quatro números
iguais), menos de 5 caracteres e "sem placa" ficam vazias. Fora do formato, com 5 caracteres ou mais, a placa é gravada
para a busca achar, com o aviso `placa_fora_do_formato`. Identifica: placa válida, chassi de 17 caracteres ou RENAVAM de
9 a 11 números. Placa válida repetida entre vivos não une veículos: todos ganham o aviso `placa_repetida_no_patio`.
Aviso não conta como espera.

## 5. Datas, horas e fuso

- `parseM01LegacyDate`: ausente (nulo/vazio), inválida (`malformed`, `impossible_calendar` como 30/02,
  `implausible` como 0000, 1434, 1899 ou 9930) ou válida. Faixa plausível: de `1990-01-01` até o teto, que é a data
  do original da virada (na fixture, 2026-11-18).
- A data do legado é civil de São Paulo; `composeM01SourceInstant` converte para UTC com o fuso
  `America/Sao_Paulo`, inclusive anos com horário de verão. Sem hora, vale o início do dia civil, marcado
  `date_only`.
- Reentrada (`resolveM01ReentryEntryDate`): data explícita válida prevalece; sem ela, o dia seguinte à saída da
  passagem anterior **só** quando a passagem está vinculada; vínculo só por placa com mais de um candidato vai à
  espera `vinculo_ambiguo`; primeira passagem, saída anterior desconhecida ou data explícita inválida não ganham
  default.

## 6. Reconciliação (`reconcileM01Load`)

- As chaves das 18 tabelas passam pelo motor do M14 (`reconcileLegacySnapshot`): chave ausente bloqueia com
  `COUNT_UNEXPLAINED`; chave em dois destinos é recusada (`key_in_multiple_destinations`).
- Contagens por situação, por pátio (referência opaca `sha256:<24 hex>`) e por destino: diferença bloqueia com
  `DIMENSION_UNEXPLAINED`.
- Valor declarado da vistoria (`vev_valor_veiculo`), em centavos inteiros (sem ponto flutuante), agrupado por
  situação, pátio e faixa (válido, ausente, inválido, em espera): **um centavo** ou uma linha de diferença bloqueia
  com `DECLARED_VALUE_UNEXPLAINED`, sem tolerância.
- O relatório é agregado: não leva chave de origem, pátio em claro, organização, placa, documento nem segredo.

## 7. Leituras do dev, declaradas (§A6)

Estas regras não estão escritas no plano nem nas decisões do dono; são leitura do dev `dev-leg-m01-12a-cl-419` e se
corrigem numa linha se o dono ou a revisão decidirem diferente:

1. `ve_confirmado = N` em código do modo A vai à espera `entrada_nao_confirmada`, exceto quando a presença é
   "a caminho" (código 13), em que a entrada ainda não aconteceu.
2. Saída inválida fora do modo A, pátio sem mapa e empresa sem filial vão à espera (e não a histórico ou trabalho).
3. Piso de data plausível em 1990-01-01 e teto na data do original da virada.
4. Data sem hora vira o início do dia civil de São Paulo, marcada `date_only`.
5. Os 6 códigos de reserva do domínio vão à espera `codigo_sem_ocorrencia`, com ou sem saída.
6. Os códigos 7, 8, 9 e 12 ficam sem estado do ERP e com dependência (`M06`, `M01-01`) até os blocos donos
   definirem a transição.
7. `vinculo_ambiguo` usa o código `ORPHAN_PARENT` do M14 (não há código mais específico na `main`).
8. `va_marca` e `va_modelo` (veículos autorizados) ficam pendentes de `M01-06`.

## 8. Fora deste contrato (12b, PARADA)

A carga no banco de teste (A-05, A-06, T-06, T-07, T-08 e M-05) depende da projeção do M01, dos modelos do `M01-04` e
das transições do `M01-01`, ainda fora da `main`. Nada aqui altera importador, schema, rota, permissão ou tela.
