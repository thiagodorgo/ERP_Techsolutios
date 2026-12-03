# B-LEG-M12-13 — Triagem dos resíduos de varejo: não migrar com registro

- status: PARCIAL — decisão 7 do M12 RESPONDIDA (D-MIG-VAREJO-ACERVO); acervo (M14) pendente: PR #672 (B-LEG-M14-01) aberto, sem as tabelas de varejo no inventário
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

## Decisão 7 do M12 — RESPONDIDA (concluída)
A decisão 7 ("Resíduos de varejo: confirmar `não migrar` das 10 telas órfãs") foi respondida pelo dono em `D-MIG-VAREJO-ACERVO` (30/11 ~16:25 SP), registrada no estudo (`decisoes-dono.md:87-89`):

- As 10 telas que sobraram de um ERP de varejo no sistema velho (produtos, grades, grupos, subgrupos, adicionais e imagem do produto), fora do menu e sem uso no pátio, **não migram**.
- As tabelas delas ficam guardadas no **acervo privado**, com registro, para consulta. Nada é apagado.

Resposta = opção (a) do plano ("não migrar como tela — originais ao acervo, decisão registrada"). O critério de aceite "decisão do dono registrada para as 10 telas" está CONCLUÍDO.

## Regra "não migrar ≠ descartar"
"não migrar" não significa descartar: o acervo (M14) guarda as tabelas originais; se o dono quiser aproveitar algo, cabe em Tarifas (extras), Tags (grupos) ou Estoque (peças), sem tela nova. Fonte: bloco B-LEG-M12-13 do plano M12.

## Dependência do acervo (M14) — pendência com dono

A decisão 7 manda guardar as tabelas das 10 telas no acervo privado (`D-MIG-VAREJO-ACERVO`). O inventário do M14 ainda não lista essas tabelas: o PR do M14-01 (#672) está ABERTO (não mergeado) e o inventário do M14 (`itens-por-modulo/M14.csv` e `M14-rastreabilidade.csv`) cobre 330 colunas em 25 tabelas inteiras + 3 colunas, sem as tabelas de varejo.

**Tabelas de varejo que o acervo tem de receber** (origem medida em `ES/entradas-saidas.csv`, no estudo):

| tabela | origem (tela PHP que grava → service) | itens do estudo | campos no censo |
|---|---|---|---|
| `produtos` | CadProdutos.php (cadastros-2-004) → `services/SalvaProdutos.php:177` | E-047 | 82 |
| `produtos_excecoes` | CadAdicionaisExcecoes.php (cadastros-1-001) e CadProdutos.php (cadastros-2-004) → `services/srvcExcecoes.php:174` | E-008, E-048 | 5 |
| `grade_foods` | CadGrade.php (cadastros-1-012) → `services/grade.php:43` | E-027 | 2 |
| `grupo_prod` | CadGrupoProd.php (cadastros-1-013), CadProdutos.php (cadastros-2-004), CadSubGrupoProd.php (cadastros-2-007) → `services/grupoProduto.php:110` | E-030, E-045, E-058 | 6 |
| `subgrupo_prod` | CadSubGrupoProd.php (cadastros-2-007) → `services/subGrupoProduto.php:189` | E-060 | 14 |
| `cache` | CadGrupoProd.php (E-028), CadProdutos.php (E-043), CadSubGrupoProd.php (E-056) → `services/atualizaCache.php:43`; também gravada por CadEmpresas.php (E-022), ProdLancaEstoque.php (E-101) e inicio.php (E-130) | E-028, E-043, E-056 | 6–7 |
| `bairro_atendido` | regiaoTaxa.php (cadastros-2-017) → `services/bairros.php:107` | E-186 | 6 |
| `bairros` | regiaoTaxa.php (cadastros-2-017) → `services/bairros.php:42` | E-187 | 3 |

**Pendência com dono:** o acervo do M14 (manifesto/inventário entregue pelo B-LEG-M14-01 — PR #672 ainda aberto — e a trilha de destino do M14) tem de incluir essas 8 tabelas no inventário do acervo antes da virada, para fechar o critério de aceite "inventário do M14 lista as tabelas de varejo no acervo". Não se inventa aqui a estrutura do M14 (colunas, destinos ou blocos): a enumeração acima é só o que o estudo mediu em `ES/entradas-saidas.csv`; o desenho da casa (HistoricalRecord, acervo, manifesto) é do M14. Nada é apagado (`D-MIG-VAREJO-ACERVO`).

## Critérios de aceite do bloco × estado
| critério de aceite | estado |
|---|---|
| decisão do dono registrada para as 10 telas | SIM — concluída (D-MIG-VAREJO-ACERVO, decisão 7) |
| inventário do M14 lista as tabelas de varejo no acervo | NÃO — pendência com dono (M14; PR #672 aberto); as 8 tabelas estão enumeradas com origem neste registro |
| nenhum item fica sem destino | SIM — 10/10 com destino declarado neste registro |
