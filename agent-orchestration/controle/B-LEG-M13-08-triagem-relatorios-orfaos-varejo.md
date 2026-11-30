# B-LEG-M13-08 — Triagem dos relatórios órfãos de varejo e da Proposta Comercial

- status: PARCIAL — decisões 2 e 3 do M13 ABERTAS (sem resposta do dono); acervo (M14) pendente: PR #672 (B-LEG-M14-01) aberto e o inventário do M14 ainda não lista as tabelas de vendas/produtos
- origem: bloco B-LEG-M13-08 do plano M13 da migração do sistema velho (estudo-2911)
- autor do registro: dev-leg-m13-08-dp (DeepSeek), no mandato do orquestrador
- ref do ERP medida: `main` `07229368f` (base do ramo; o plano M13 foi medido na ref `b378ce2cf`)
- impacto: registro/texto — sem código, sem banco, sem permissão, sem tela
- revisão do bloco no plano: simples (registro/texto)

## Objetivo do bloco
Formalizar com o dono o "não migrar" das telas de outros produtos e o destino da Proposta Comercial; garantir acervo dos originais. Fonte: bloco B-LEG-M13-08 do plano M13.

## As 7 telas órfãs e o destino de cada uma
| item | tela velha (arquivo PHP) | status no ERP | destino declarado |
|---|---|---|---|
| relatorios-1-008 | Mensalidades Recebidas (mensalidade_recebidas_lista.php) | falta | não migrar como tela (academia, tela quebrada); a ideia do resumo por forma de pagamento vira bloco clicável no Financeiro |
| relatorios-1-009 | Proposta Comercial (proposta.php) | falta | decisão 3 ABERTA; recomendação: migrar só a ideia de catálogo de serviços adicionais em "Minha assinatura" |
| relatorios-1-011 | Relatório de Contagem de Estoque (relatorioContagem_estoque.php) | falta | não migrar como tela (folha de loja); impressão na contagem cíclica SÓ se o dono controlar peças |
| relatorios-2-007 | Posição Financeira de Estoque (relatorioPosicao_estoque.php) | falta | não migrar como tela (resíduo de produtos); KPIs de valor no Estoque existente |
| relatorios-2-008 | Posição de Vendas (relatorioPosicao_vendas.php) | falta | não migrar como tela (resíduo de vendas); pergunta ao dono sobre venda de balcão |
| relatorios-2-013 | Relação de Vendas (relatorioVendas.php) | falta | não migrar como tela (restaurante/balcão); originais no acervo (M14) |
| relatorios-2-014 | Ranking de Produtos (relatorio_ranking_produto.php) | falta | não migrar como tela (resíduo de produtos); ranking por consumo no Estoque via curva ABC existente |

## As 5 saídas (ES) e o destino de cada uma
| item | arquivo PHP que gera | destino declarado |
|---|---|---|
| S-001 | relatorio_ranking_produto.php | não migrar; alternativa por consumo no Estoque |
| S-002 | relatorioContagem_estoque.php | não migrar; folha impressa só se o dono usar peças |
| S-010 | relatorioPosicao_estoque.php | não migrar (resíduo de produtos) |
| S-011 | relatorioPosicao_vendas.php | não migrar (resíduo de vendas) |
| S-016 | relatorioVendas.php | não migrar (resíduo de vendas) |

Conferência documental do bloco ("rastreabilidade 12/12 com destino"): **12/12 itens com destino declarado; 0 item sem destino.** Os destinos das telas de varejo (decisão 2) e da Proposta Comercial (decisão 3) são RECOMENDAÇÕES do plano, marcadas ABERTAS — não decisão tomada no lugar do dono.

## Decisão 2 do M13 — ABERTA
A decisão 2 ("Relatórios órfãos de varejo: confirmar `não migrar`" — 7 telas + 5 saídas, nenhuma vista em vídeo, todas de outros produtos) segue ABERTA no plano (`M13.md` seção 8) e sem resposta no registro `decisoes-dono.md`.

- Opção (a): não migrar, originais ao acervo, ideias úteis viram blocos clicáveis nas telas existentes (resumo por forma no Financeiro, ranking por consumo no Estoque).
- Opção (b): migrar algum se o cliente vender algo no balcão (pergunta do insumo TEL relatorios-2-008).
- Recomendação do plano: (a), com a pergunta (b) feita explicitamente ao cliente; se houver venda de balcão, o escopo muda e vira emenda antes do código.

Critério de aceite "decisão do dono registrada para as 7 telas + 5 saídas": **NÃO concluído** — sem resposta do dono, este registro não grava decisão que não foi tomada.

## Decisão 3 do M13 — ABERTA
A decisão 3 ("Proposta Comercial", relatorios-1-009, em uso no vídeo) segue ABERTA no plano (`M13.md` seção 8) e sem resposta no registro `decisoes-dono.md`.

- Opção (a): não migrar nada.
- Opção (b): migrar a ideia — bloco "Serviços adicionais" (consultas Renajud, gravame, comunicação de venda) em "Minha assinatura", com preço e pedido que vira tarefa interna.
- Opção (c): manter como estática de marketing.
- Recomendação do plano: (b) — é o único pedaço com valor de produto (catálogo de consultas pagas), sem reproduzir o botão "Contratar" quebrado; exige o dono dizer se essas consultas continuam sendo vendidas.

## Regra "não migrar ≠ descartar"
"não migrar" não significa descartar: o acervo (M14) guarda as tabelas originais; o que serve ao pátio vira bloco clicável em tela existente, sem tela nova (resumo por forma de pagamento no Financeiro, ranking por consumo no Estoque). Fonte: bloco B-LEG-M13-08 do plano M13.

## Dependência do acervo (M14) — pendência com dono
O critério "inventário do M14 lista as tabelas de vendas/produtos no acervo" depende do M14, ainda não entregue (só existe como plano; PR #672 do B-LEG-M14-01 aberto). Medido: o dicionário de dados (`DIC/dicionario.csv`, 88 tabelas) NÃO lista as tabelas de vendas/produtos lidas pelos relatórios órfãos.

**Tabelas de vendas/produtos que o acervo tem de receber** (origem medida em `F2/tela-codigo-banco.csv` — tabelas lidas pelas telas órfãs; `tipo_docto` e `pessoas` ficam de fora porque já estão no DIC como tabelas de pátio):

| tabela | lida por (arquivo PHP) | observação |
|---|---|---|
| `vendas` | relatorioVendas.php, relatorioPosicao_vendas.php | cabeçalho de venda (balcão/restaurante) |
| `venda_item` | relatorioVendas.php, relatorioPosicao_vendas.php, relatorio_ranking_produto.php | itens de venda |
| `estoque` | relatorioPosicao_estoque.php | estoque antigo de produtos (não é o estoque do ERP) |
| `condic_item` | relatorioVendas.php | item de condicional (balcão) |
| `condicional` | relatorioVendas.php | condicional (balcão) |
| `produtos` | relatorioPosicao_estoque.php, relatorioContagem_estoque.php | produto de varejo |
| `subgrupo_prod` | relatorioPosicao_estoque.php, relatorioContagem_estoque.php, relatorio_ranking_produto.php | subgrupo de produto |
| `grupo_prod` | relatorio_ranking_produto.php | grupo de produto |

As tabelas do lado do CADASTRO de varejo (`grade_foods`, `produtos_excecoes`, `cache`, `bairros`, `bairro_atendido`) já estão enumeradas no registro irmão `B-LEG-M12-13-triagem-residuos-varejo.md` (PR #664); juntas, as duas enumerações cobrem o lado "vendas/produtos" do abraço de mãe.

**Pendência com dono:** o acervo do M14 (manifesto/inventário entregue pelo B-LEG-M14-01 — PR #672 ainda aberto — e a trilha de destino do M14) tem de incluir essas tabelas no inventário do acervo antes da virada, para fechar o critério "inventário do M14 lista as tabelas de vendas/produtos no acervo". Não se inventa aqui a estrutura do M14 (colunas, destinos ou blocos): a enumeração acima é só o que o estudo mediu em `F2/tela-codigo-banco.csv`; o desenho da casa (HistoricalRecord, acervo, manifesto) é do M14. Nada é apagado (`D-MIG-ABRACO-DE-MAE`).

## Critérios de aceite do bloco × estado
| critério de aceite | estado |
|---|---|
| decisão do dono registrada para as 7 telas + 5 saídas | NÃO — decisões 2 e 3 do M13 ABERTAS; recomendações registradas como recomendação, sem decidir pelo dono |
| inventário do M14 lista as tabelas de vendas/produtos no acervo | NÃO — pendência com dono (M14; PR #672 aberto); as 8 tabelas de vendas/produtos estão enumeradas com origem neste registro |
| nenhum item sem destino | SIM — 12/12 com destino declarado neste registro (recomendações do plano, marcadas ABERTAS) |
