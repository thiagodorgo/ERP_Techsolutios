# B-LEG-M12-13 — Triagem dos resíduos de varejo: não migrar com registro

- status: PARCIAL — decisão 7 do M12 ABERTA; acervo (M14) ainda não entregue
- origem: bloco B-LEG-M12-13 do plano M12 da migração do sistema velho (estudo-2911)
- autor do registro: dev-leg-m12-13-dp (DeepSeek), no mandato do orquestrador
- ref do ERP medida: `main` `b378ce2cf77b1d21688af45a61be9eb6d083a13f`
- impacto: registro/texto — sem código, sem banco, sem permissão, sem tela
- revisão do bloco no plano: simples (registro/texto)

## Objetivo do bloco
Formalizar com o dono a recomendação "não migrar" das 10 telas órfãs de varejo e garantir que nada se perde (originais no acervo, decisão registrada). Fonte: bloco B-LEG-M12-13 do plano M12.

## As 10 telas órfãs e o destino de cada uma
| item | tela velha (arquivo PHP) | status no ERP | destino declarado |
|---|---|---|---|
| cadastros-1-001 | Adicionais/Exceções de produto (CadAdicionaisExcecoes.php) | falta | não migrar como tela; original no acervo (M14); se precisar de extra, modelar como item de cobrança em Tarifas |
| cadastros-1-012 | Grades de Produtos (CadGrade.php) | falta | não migrar como tela; original no acervo (M14) |
| cadastros-1-013 | Grupos de Produtos (CadGrupoProd.php) | falta | não migrar como tela; original no acervo (M14) |
| cadastros-2-004 | Produtos (CadProdutos.php) | parcial | não migrar como tela de varejo; peças de guincho no Estoque existente se o dono confirmar |
| cadastros-2-007 | Subgrupos de produto (CadSubGrupoProd.php) | falta | não migrar como tela; original no acervo (M14) |
| cadastros-2-008 | CadTeste (CadTeste.php) | falta | tela de teste: não migrar; conferir na migração pátios criados só com Descrição+Setor |
| cadastros-2-012 | Imagem do Produto, modal (Modal/ImagemProduto.php) | falta | não migrar como tela; original no acervo (M14) |
| cadastros-2-013 | Adicionais/Exceções, modal (Modal/ProdutosExcecoes.php) | falta | não migrar como tela; original no acervo (M14) |
| cadastros-2-015 | Transferência de Estoque entre empresas (ProdTransfEstoque.php) | parcial | não migrar como tela; transferência entre filiais só se o dono tiver estoque por filial |
| cadastros-2-017 | Região e Taxas por bairro (regiaoTaxa.php) | falta | não migrar como tela; taxa por região só como regra de tarifa se o dono cobrar por área |

Conferência documental do bloco ("rastreabilidade 10/10 com destino"): **10/10 itens com destino declarado; 0 item sem destino.**

## Decisão 7 do M12 — ABERTA (pendente do dono)
O bloco depende da decisão 7 ("Resíduos de varejo: confirmar `não migrar` das 10 telas órfãs"). Ela está na seção 8 do plano M12 como decisão pendente, e o registro de decisões do dono não contém resposta para ela.

Opções registradas na seção 8: (a) não migrar como tela — originais ao acervo, decisão registrada; (b) aproveitar partes em Tarifas/Tags/Estoque; (c) migrar algo como tela nova. Recomendação registrada no plano: (a).

Este registro não decide no lugar do dono: enquanto a decisão 7 não for respondida, "não migrar" vale como recomendação do plano, não como decisão aprovada.

## Regra "não migrar ≠ descartar"
"não migrar" não significa descartar: o acervo (M14) guarda as tabelas originais; se o dono quiser aproveitar algo, cabe em Tarifas (extras), Tags (grupos) ou Estoque (peças), sem tela nova. Fonte: bloco B-LEG-M12-13 do plano M12.

## Dependência do acervo (M14) e pendência medida
O bloco registra que as tabelas de varejo (grade_foods, produtos, excecoes, regiao etc.) vão INTEIRAS para o acervo e o HistoricalRecord. Medido na ref do estudo: o inventário do M14 (itens-por-modulo/M14.csv e M14-rastreabilidade.csv) cobre 330 colunas em 25 tabelas inteiras + 3 colunas, e NÃO inclui as tabelas gravadas pelas telas órfãs (medidas nas entradas/saídas do estudo: grade_foods, produtos, produtos_excecoes, grupo_prod, subgrupo_prod, cache, bairro_atendido, bairros). Pendência para o M14: incluir essas tabelas no inventário do acervo antes da virada, para fechar o critério de aceite "inventário do M14 lista as tabelas de varejo no acervo".

## Critérios de aceite do bloco × estado
| critério de aceite | estado |
|---|---|
| decisão do dono registrada para as 10 telas | NÃO — decisão 7 aberta |
| inventário do M14 lista as tabelas de varejo no acervo | NÃO — pendência do M14 |
| nenhum item fica sem destino | SIM — 10/10 com destino declarado neste registro |
