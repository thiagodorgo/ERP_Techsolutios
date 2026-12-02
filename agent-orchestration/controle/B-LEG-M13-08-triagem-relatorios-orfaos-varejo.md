# B-LEG-M13-08 — Triagem dos relatórios órfãos de varejo e da Proposta Comercial

- status: concluído — decisões 2 e 3 do M13 respondidas pelo dono (`D-MIG-M13-RECOMENDACAO`); acervo destravado (B-LEG-M14-01 mergeado, PR #672; originais de varejo ao acervo privado com registro)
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
| relatorios-1-009 | Proposta Comercial (proposta.php) | falta | decisão 3 DECIDIDA (b): migrar a ideia — bloco "Serviços adicionais" em "Minha assinatura" |
| relatorios-1-011 | Relatório de Contagem de Estoque (relatorioContagem_estoque.php) | falta | não migrar como tela (folha de loja); impressão na contagem cíclica SÓ se o dono controlar peças |
| relatorios-2-007 | Posição Financeira de Estoque (relatorioPosicao_estoque.php) | falta | não migrar como tela (resíduo de produtos); KPIs de valor no Estoque existente |
| relatorios-2-008 | Posição de Vendas (relatorioPosicao_vendas.php) | falta | não migrar como tela (resíduo de vendas); venda de balcão, se provada, vira emenda (decisão 2) |
| relatorios-2-013 | Relação de Vendas (relatorioVendas.php) | falta | não migrar como tela (restaurante/balcão); originais no acervo privado (decisão 2) |
| relatorios-2-014 | Ranking de Produtos (relatorio_ranking_produto.php) | falta | não migrar como tela (resíduo de produtos); ranking por consumo no Estoque via curva ABC existente |

## As 5 saídas (ES) e o destino de cada uma
| item | arquivo PHP que gera | destino declarado |
|---|---|---|
| S-001 | relatorio_ranking_produto.php | não migrar; alternativa por consumo no Estoque |
| S-002 | relatorioContagem_estoque.php | não migrar; folha impressa só se o dono usar peças |
| S-010 | relatorioPosicao_estoque.php | não migrar (resíduo de produtos) |
| S-011 | relatorioPosicao_vendas.php | não migrar (resíduo de vendas) |
| S-016 | relatorioVendas.php | não migrar (resíduo de vendas) |

Conferência documental do bloco ("rastreabilidade 12/12 com destino"): **12/12 itens com destino declarado; 0 item sem destino.** As decisões 2 e 3 do M13 foram respondidas pelo dono em `D-MIG-M13-RECOMENDACAO` (`decisoes-dono.md`): decisão 2 = (a) não migrar, originais ao acervo privado com registro, ideias úteis viram blocos clicáveis nas telas existentes; decisão 3 = (b) migrar a ideia (bloco "Serviços adicionais" em "Minha assinatura"). Nenhuma decisão foi tomada no lugar do dono.

## Decisão 2 do M13 — DECIDIDA
A decisão 2 ("Relatórios órfãos de varejo: confirmar `não migrar`" — 7 telas + 5 saídas, nenhuma vista em vídeo, todas de outros produtos) foi respondida pelo dono em `D-MIG-M13-RECOMENDACAO` (`decisoes-dono.md`): **opção (a)** — não migrar; os originais vão ao acervo privado, com registro; as ideias úteis viram blocos clicáveis nas telas existentes (resumo por forma no Financeiro, ranking por consumo no Estoque). Se o cliente provar venda de balcão, o escopo muda por emenda antes do código.

## Decisão 3 do M13 — DECIDIDA
A decisão 3 ("Proposta Comercial", relatorios-1-009, em uso no vídeo) foi respondida pelo dono em `D-MIG-M13-RECOMENDACAO` (`decisoes-dono.md`): **opção (b)** — migrar a ideia, não a tela: bloco "Serviços adicionais" em "Minha assinatura", com as consultas pagas (Renajud, gravame, comunicação de venda), preço e pedido que vira tarefa interna; sem reproduzir o botão "Contratar" quebrado. Leitura do orquestrador, declarada: quais consultas e preços entram vêm da configuração da plataforma, não de valor cravado no código.

## Regra "não migrar ≠ descartar"
"não migrar" não significa descartar: os originais vão ao acervo privado, com registro (decisão 2 do M13, `D-MIG-M13-RECOMENDACAO`); o que serve ao pátio vira bloco clicável em tela existente, sem tela nova (resumo por forma de pagamento no Financeiro, ranking por consumo no Estoque). Fonte: bloco B-LEG-M13-08 do plano M13 e decisão 2.

## Dependência do acervo (M14) — resolvida
O critério "inventário do M14 lista as tabelas de vendas/produtos no acervo" foi destravado: o B-LEG-M14-01 (PR #672) foi mergeado na `main` e entregou o manifesto de entrada do legado em `docs/migracao-legado/`. As 8 tabelas de vendas/produtos estão agora no inventário suplementar `docs/migracao-legado/inventario-acervo-varejo.csv`, com destino `acervo_privado` e estado `aguarda_recebimento`. Elas não aparecem entre as 88 tabelas do snapshot do estudo; por isso, o inventário suplementar registra a obrigação sem inventar contagem ou esquema e sem alterar o denominador do lote principal.

**Tabelas de vendas/produtos que o acervo privado recebe** (origem medida em `F2/tela-codigo-banco.csv` — tabelas lidas pelas telas órfãs; `tipo_docto` e `pessoas` ficam de fora porque já estão no DIC como tabelas de pátio):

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

As tabelas do lado do CADASTRO de varejo (`grade_foods`, `produtos_excecoes`, `cache`, `bairros`, `bairro_atendido`) já estão enumeradas no registro irmão `B-LEG-M12-13-triagem-residuos-varejo.md` (PR #664); juntas, as duas enumerações cobrem o lado "vendas/produtos" do abraço de mãe. Nada é apagado (`D-MIG-ABRACO-DE-MAE`).

## Critérios de aceite do bloco × estado
| critério de aceite | estado |
|---|---|
| decisão do dono registrada para as 7 telas + 5 saídas | SIM — decisões 2 e 3 respondidas em `D-MIG-M13-RECOMENDACAO` e registradas acima (decisão 2 = (a); decisão 3 = (b)) |
| inventário do M14 lista as tabelas de vendas/produtos no acervo | SIM — `docs/migracao-legado/inventario-acervo-varejo.csv` lista exatamente as 8 tabelas, todas com destino `acervo_privado` e estado `aguarda_recebimento`; o manifesto explica por que elas não alteram o denominador do snapshot do estudo |
| nenhum item sem destino | SIM — 12/12 com destino declarado neste registro |
