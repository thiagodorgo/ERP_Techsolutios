# Indice de pendencias — GERADO, nao digitado

> Produzido por `agent-orchestration/controle/gerar-indice-pendencias.py`.
> **Se este arquivo divergir do `pendencias.md`, vale o `pendencias.md`** e o indice se regenera.

> **Este classificador ja foi REPROVADO por uma junta, e o que ele aprendeu esta escrito no
> cabecalho do script.** A primeira versao decidia "fechada" por substring no cabecalho, e isso
> confundia **vocabulario de dominio com vocabulario de status** (*"periodo **fechado**"* fechou
> uma pendencia) e **resolucao parcial com resolucao** (*"RESOLVIDO **PARCIAL**"* fechou uma
> entrada que lista quatro residuais abertos). Ambas eram a classe que esta rodada existe para
> exterminar, cometidas pelo bloco que existia para extermina-la.

## As regras, ditas por inteiro

1. **So conta status em contexto de status** — linha que comeca por `status:` ou `Estado:`.
   Texto corrido nao decide estado.
2. **Qualificador de parcialidade nunca fecha** (PARCIAL / PARCIALMENTE / RESIDUAL).
3. **A linha de status vence o cabecalho** — a linha e o campo canonico.
4. **Contradicao nao vira palpite.** Quando linha e cabecalho se opoem, o indice emite
   **`CONTRADITORIA`**. Decidir qual vence exige a **data** de cada afirmacao, que um regex nao
   tem — e chutar aqui foi exatamente o defeito anterior.
5. **Severidade material sinaliza o balde C.** Item CRITICA/ALTA/MEDIA marcado como diferido
   aparece **sinalizado**, para o dono ver que ha peso material sendo adiado.
6. **`DIFERIDO-LEVE` e agendamento, nao status** — diferida **continua ABERTA**.

## Placar

| | qtde |
|---|---:|
| Cabecalhos `## P-` | **1599** |
| IDs distintos | 1583 |
| **ABERTAS** | **1237** |
| — das quais **diferidas** (balde C) | 61 |
| — das quais **ativas nesta rodada** | **1176** |
| **CONTRADITORIAS** (exigem decisao) | **0** |
| FECHADAS | 358 |

> O placar conta **cabecalhos**, nao pendencias distintas: **1599 cabecalhos para 1583 IDs**, porque
> **11 IDs aparecem mais de uma vez** (emendas apensadas, §A2). Quem citar "N pendencias abertas"
> deve dizer qual das duas reguas esta usando.

## Diferidas com severidade MATERIAL — 12 (o dono deve olhar)

| ID | linha | severidade | titulo |
|---|--:|---|---|
| `P-019` | 228 | **MÉDIA** | P-019 - Ocorrencias residuais de persona demo "Marina Costa" fora do mapa (2026- |
| `P-026` | 332 | **MÉDIA** | P-026 - F11: front `UserRole` nao cobre os 9 papeis canonicos (menu visual aprox |
| `P-027` | 347 | **MÉDIA** | P-027 - F11: divergencias matriz x catalog + perms `purchase_orders:read`/`repor |
| `P-Ω3a` | 421 | **MÉDIA** | P-Ω3a (Ω3-a ServiceQuote) — pendências declaradas |
| `P-SAN-PROD-BOOTSTRAP` | 584 | **MÉDIA** | P-SAN-PROD-BOOTSTRAP - Bootstrap idempotente do 1o platform_admin real (Ω-INFRA- |
| `P-Ω4-FINANCE-READ-ORFA` | 1041 | **ALTA** | P-Ω4-FINANCE-READ-ORFA — /finance (dashboard) ainda gated pela órfã finance:read |
| `P-Ω4-3-INVOICE-ATOMIC` | 1094 | **MÉDIA** | P-Ω4-3-INVOICE-ATOMIC — Título↔carimbo não-atômico (BAIXA) |
| `P-Ω4-3-INVOICE-TOCTOU-DELETE` | 1117 | **MÉDIA** | P-Ω4-3-INVOICE-TOCTOU-DELETE — DELETE de item durante o faturamento infla o títu |
| `P-Ω4-8-DASHBOARD-FIDELITY` | 1435 | **MÉDIA** | P-Ω4-8-DASHBOARD-FIDELITY — Reduções de composição do dashboard vs financeiro.pn |
| `P-RBAC-GATING-MOCKSHELLS` | 1549 | **MÉDIA** | P-RBAC-GATING-MOCKSHELLS — gating RBAC das 3 telas-casca fica com a ligação a da |
| `P-PURCHASE-ORDERS-BACKEND-GATE` | 1741 | **MÉDIA** | P-PURCHASE-ORDERS-BACKEND-GATE - Gate server-side de Pedidos/Relatórios pendente |
| `P-CHK-SEED-DEMO-SUJO` | 2236 | **CRÍTICA** | P-CHK-SEED-DEMO-SUJO (2026-08-08) — dados de demonstração com nomes técnicos e l |

## SEM STATUS — nenhuma linha `status:`/`Estado:` (o indice NAO chuta) — 4

| ID | linha | severidade | dono | titulo |
|---|--:|---|---|---|
| `P-INFRA-RLS` | 502 | — | sim | P-INFRA-RLS (transversal — apontado pelo coordenador no Ω3-d) — RLS não enforçada em run |
| `P-O6R-B06-LEITURA-PLATAFORMA-SOB-FORCE-RLS` | 7635 | ALTA | sim | P-O6R-B06-LEITURA-PLATAFORMA-SOB-FORCE-RLS (2026-09-07) — leituras de plataforma sem ten |
| `P-O6R-07B-TESTE-DO-DEFAULT-CEGO-AO-EXPORT` | 10315 | MÉDIA | sim | P-O6R-07B-TESTE-DO-DEFAULT-CEGO-AO-EXPORT (2026-09-06) — teste reescreve a regra do defa |
| `P-B-SAN3-22-FRONT-TOKEN-E-3-APARENCIAS` | 11974 | — | **a atribuir** | P-B-SAN3-22-FRONT-TOKEN-E-3-APARENCIAS (2026-10-25) — consumidor web ainda não envia o t |

## CONTRADITORIAS — cabecalho e linha de status se opoem — 0

| ID | linha | severidade | dono | titulo |
|---|--:|---|---|---|

## ABERTAS · balde A — material — 483

| ID | linha | severidade | dono | titulo |
|---|--:|---|---|---|
| `P-Ω3F3B-UPDATE-VALIDA4` | 732 | MÉDIA | sim | P-Ω3F3B-UPDATE-VALIDA4 - Validação #4 depende da imutabilidade de customer/service no up |
| `P-Ω4-3-CURRENCY-BRL` | 1106 | MÉDIA | sim | P-Ω4-3-CURRENCY-BRL — Item da OS aceita moeda ≠ BRL, mas faturar exige BRL (MÉDIA-BAIXA) |
| `P-GOLIVE-VALIDATE-CONSTRAINT` | 1505 | MÉDIA | sim | P-GOLIVE-VALIDATE-CONSTRAINT — Operacionalizar VALIDATE CONSTRAINT do CHECK do cancelame |
| `P-AUDIT-FOLLOWUPS` | 1697 | MÉDIA | **a atribuir** | P-AUDIT-FOLLOWUPS - Melhorias de Auditoria (2026-07-20, PR-SCALE-3, todas BAIXA/MEDIA) |
| `P-CHK-PRISMA-CLIENT-TYPING` | 1863 | MÉDIA | sim | P-CHK-PRISMA-CLIENT-TYPING (2026-08-02) — repo prisma de checklist descarta os tipos ger |
| `P-MOBILE-BANNER-INTEGRACAO` | 2069 | MÉDIA | **a atribuir** | P-MOBILE-BANNER-INTEGRACAO (2026-08-06) — banner "Integração remota ainda não ativa" é E |
| `P-CHK-CHIPS-SEM-CONSUMIDOR` | 2177 | MÉDIA | **a atribuir** | P-CHK-CHIPS-SEM-CONSUMIDOR (2026-08-08) — inspector grava config que NINGUÉM lê (MÉDIA,  |
| `P-JUNTA-LIMPEZA-BASE-VIVA` | 2216 | MÉDIA | **a atribuir** | P-JUNTA-LIMPEZA-BASE-VIVA (2026-08-08) — 2º incidente de limpeza ad-hoc por subagente na |
| `P-O6R-B07` | 3157 | ALTA | sim | P-O6R-B07 (2026-08-14) — `fix/authorization-and-uploads` — Ω6R-SEC-002 (P0) + SEC-003, S |
| `P-O6R-B07-APPROVAL-BY-POLICY` | 3239 | MÉDIA | **a atribuir** | P-O6R-B07-APPROVAL-BY-POLICY (2026-09-02) — `finance`/`inventory` sem `work_orders:appro |
| `P-O6R-B01-RELIGACAO-SEM-REMEDIO` | 3949 | ALTA | sim | P-O6R-B01-RELIGACAO-SEM-REMEDIO (2026-08-19) — **ALTA** · assimetria sem via de saída |
| `P-O6R-B01-LOGERROR-MORTO` | 3973 | ALTA | sim | P-O6R-B01-LOGERROR-MORTO (2026-08-19) — **ALTA (observabilidade)** · a falha da fonte de |
| `P-ARNES-RLS-TEST-FORA-DO-SWEEP` | 4071 | MÉDIA | sim | P-ARNES-RLS-TEST-FORA-DO-SWEEP (2026-08-28 — B-O6R-ARNES, C-C) — MÉDIA · decisão CONSCIE |
| `P-GOV-MAIN-SEM-PROTECAO` | 5076 | MÉDIA | sim | P-GOV-MAIN-SEM-PROTECAO — ATUALIZAÇÃO (2026-08-25): ruleset INSTALADO |
| `P-SAN2-LEITURA-DAS-79` | 5109 | MÉDIA | sim | P-SAN2-LEITURA-DAS-79 (2026-08-29) — MÉDIA · **Dono:** bloco próprio, DEPOIS do ciclo 5  |
| `P-SAN2-2-INDICE-DONO-SEMPRE-SIM` | 5287 | MÉDIA | sim | P-SAN2-2-INDICE-DONO-SEMPRE-SIM (2026-08-30) — MÉDIA · a coluna "dono" do índice diz **s |
| `P-KPI-PAINEL-NAO-RENDERIZA-SUMMARY` | 5390 | MÉDIA | sim | P-KPI-PAINEL-NAO-RENDERIZA-SUMMARY (2026-08-30) — MÉDIA · o painel não renderiza `releas |
| `P-OBITUARIO-DERIVADO-DO-DIRETORIO` | 5491 | MÉDIA | sim | P-OBITUARIO-DERIVADO-DO-DIRETORIO (2026-08-31) — MÉDIA · o `OBITUARIO-IDENTIDADES.md` co |
| `P-ARNES-SWEEP-DEPENDE-DA-DISCIPLINA-DO-OPERADOR` | 5827 | MÉDIA | sim | P-ARNES-SWEEP-DEPENDE-DA-DISCIPLINA-DO-OPERADOR (2026-08-31) — MÉDIA · "as 68 órfãs da b |
| `P-O6R-B02-CRASH-NO-LOAD-SEM-SKIP` | 6324 | MÉDIA | sim | P-O6R-B02-CRASH-NO-LOAD-SEM-SKIP (2026-09-02 — carve-out do CP-3 do ciclo 5) — MÉDIA · e |
| `P-JUNTA-RECURSO-EFEMERO-POR-BLOCO` | 6409 | MÉDIA | sim | P-JUNTA-RECURSO-EFEMERO-POR-BLOCO (2026-09-04 — incidente de terreno entre sessões simul |
| `P-METODO-FERRAMENTA-SINTATICA-COMO-PROVA` | 6545 | ALTA | sim | P-METODO-FERRAMENTA-SINTATICA-COMO-PROVA (2026-09-04 — dado de método das rodadas Ω6R si |
| `P-O6R-B07-RATE-LIMIT-DISTRIBUIDO` | 6680 | MÉDIA | sim | P-O6R-B07-RATE-LIMIT-DISTRIBUIDO (2026-09-02) — freio de login por IP é IN-PROCESS — MÉD |
| `P-AUTH-KDF-ROTACAO-V2` | 6906 | MÉDIA | sim | P-AUTH-KDF-ROTACAO-V2 (registro 3/7, 2026-09-03) — rotação de KDF `v=2` é promessa sem m |
| `P-C3-DOIS-PRS-SEM-KPI` | 7014 | MÉDIA | sim | P-C3-DOIS-PRS-SEM-KPI (2026-09-05 — achado da sessão irmã, conferido por execução) — MÉD |
| `P-DERIVADO-ESQUECIDO` | 7046 | MÉDIA | sim | P-DERIVADO-ESQUECIDO (2026-09-05 — três instâncias em três PRs consecutivos meus) — MÉDI |
| `P-GOV-REGISTRO-PURO-QUORUM` | 7146 | MÉDIA | sim | P-GOV-REGISTRO-PURO-QUORUM (2026-09-05) — MÉDIA · PR de registro puro: junta de 3 ou uma |
| `P-O6R-B07B-SCANNER-AV-REAL` | 7241 | ALTA | sim | P-O6R-B07B-SCANNER-AV-REAL (2026-09-06) — produção e staging recusam TODO upload até hav |
| `P-AVREAL-RETRY-AFTER` | 7276 | MÉDIA | sim | P-AVREAL-RETRY-AFTER (2026-10-31) — 503 do scanner sem `Retry-After` — MÉDIA |
| `P-O6R-B07B-ATTACHMENT-STORED-DO-CLIENTE` | 7322 | ALTA | sim | P-O6R-B07B-ATTACHMENT-STORED-DO-CLIENTE (2026-09-06) — linha `attachment stored` com cha |
| `P-O6R-B07B-CHECKLIST-JSON-FILEURL` | 7363 | MÉDIA | sim | P-O6R-B07B-CHECKLIST-JSON-FILEURL (2026-09-06) — ramo JSON do anexo de checklist aceita  |
| `P-O6R-B07B-DATAURI-NO-VALUE` | 7377 | MÉDIA | sim | P-O6R-B07B-DATAURI-NO-VALUE (2026-09-06) — data-URI base64 persistido no `value` de resp |
| `P-O6R-B07B-MOBILE-RETRY-PERMANENTE` | 7392 | MÉDIA | sim | P-O6R-B07B-MOBILE-RETRY-PERMANENTE (2026-09-06) — o app re-tenta para sempre o que foi r |
| `P-O6R-B06-RECONCILE-BLOQUEADO` | 7502 | ALTA | sim | P-O6R-B06-RECONCILE-BLOQUEADO (2026-09-07) — o script de reparação NÃO foi entregue; a j |
| `P-O6R-B06-DIVERGENCIA-MOBILE-NAO-FATURADA` | 7554 | MÉDIA | sim | P-O6R-B06-DIVERGENCIA-MOBILE-NAO-FATURADA (2026-09-07) — a trilha de divergência do app  |
| `P-O6R-B06-AGGREGATE-DAILY-SEM-AGENDA` | 7662 | MÉDIA | sim | P-O6R-B06-AGGREGATE-DAILY-SEM-AGENDA (2026-09-07) — ninguém enfileira o job da projeção  |
| `P-O6R-B06-RATEIO-CURSOR-100K` | 7680 | ALTA | sim | P-O6R-B06-RATEIO-CURSOR-100K (2026-09-07) — o teto do rateio ficou ALTO, mas continua se |
| `P-GOV-AUDITOR-FORA-DA-CI` | 7909 | MÉDIA | sim | P-GOV-AUDITOR-FORA-DA-CI (2026-09-07) — o auditor de elenco e o `--check` das skills são |
| `P-GOV-VEREDITO-SEM-PARSER` | 7952 | ALTA | sim | P-GOV-VEREDITO-SEM-PARSER (2026-09-07) — veredito de junta é PROSA, e nenhum gate o lê — |
| `P-GOV-BASH-EM-QUEM-JULGA` | 7983 | ALTA | sim | P-GOV-BASH-EM-QUEM-JULGA (2026-09-07) — `Bash` dá poder de escrita a todo papel que julg |
| `P-GOV-ESPELHO-CONTRATO-SEM-GUARD` | 8032 | MÉDIA | sim | P-GOV-ESPELHO-CONTRATO-SEM-GUARD (2026-09-07) — `CLAUDE.md` e `AGENTS.md` podem divergir |
| `P-GOV-KPI-DISPLAY-SEM-GUARD` | 8090 | MÉDIA | sim | P-GOV-KPI-DISPLAY-SEM-GUARD (2026-09-08) — nenhum guard compara o CARD com o `value` do  |
| `P-GOV-C10-ENCERRADO` | 8118 | MÉDIA | sim | P-GOV-C10-ENCERRADO (2026-09-08) — a checagem C10 mede PESO e não sabe se o bloco encerr |
| `P-GOV-AUDITOR-SEM-CHECAGEM-DE-LINK` | 8146 | MÉDIA | sim | P-GOV-AUDITOR-SEM-CHECAGEM-DE-LINK (2026-09-08) — o auditor de elenco DEIXOU de conferir |
| `P-GOV-ESGOTADO-SEM-TESTE` | 8228 | MÉDIA | sim | P-GOV-ESGOTADO-SEM-TESTE (2026-09-08) — "modelo esgotado" é declarado, não provado — MÉD |
| `P-GOV-RECUSA-CANCELA-ACUSACAO` | 8249 | MÉDIA | sim | P-GOV-RECUSA-CANCELA-ACUSACAO (2026-09-08) — a chave excluída da recusa cancela acusação |
| `P-GOV-DEFAULT-DENY-POR-NOME-BASE` | 8264 | MÉDIA | sim | P-GOV-DEFAULT-DENY-POR-NOME-BASE (2026-09-08) — a allowlist de escrita é chaveada pelo A |
| `P-GOV-MODELO-FIXADO-SEM-MECANISMO` | 8278 | MÉDIA | sim | P-GOV-MODELO-FIXADO-SEM-MECANISMO (2026-09-08) — `MODELO_FIXADO` é lista de obrigação se |
| `P-GOV-CAMINHO-REPO-SESSAO` | 8308 | ALTA | sim | P-GOV-CAMINHO-REPO-SESSAO (2026-09-08) — FECHADA em 2026-09-08 por `D-MEDIR-NA-REF-ALVO` |
| `P-O6R-SUITES-DB-SEM-TEARDOWN` | 8375 | MÉDIA | sim | P-O6R-SUITES-DB-SEM-TEARDOWN (2026-09-09) — execuções consecutivas de `npm test` contra  |
| `P-SAN3-INDICE-SEVERIDADE-POR-MENCAO` | 8488 | CRÍTICA | sim | P-SAN3-INDICE-SEVERIDADE-POR-MENCAO (2026-09-11) — a coluna de severidade do índice é a  |
| `P-SAN3-INDICE-SO-PRIMEIRA-LINHA-DE-STATUS` | 8520 | MÉDIA | sim | P-SAN3-INDICE-SO-PRIMEIRA-LINHA-DE-STATUS (2026-09-11) — o índice lê só a primeira linha |
| `P-SAN3-FLIPS-DE-REGISTRO` | 8560 | MÉDIA | sim | P-SAN3-FLIPS-DE-REGISTRO (2026-09-11) — conserto feito fora da linha de status nunca fec |
| `P-DONO-CLOUD-BILLING-ESCOPO` | 8619 | MÉDIA | sim | P-DONO-CLOUD-BILLING-ESCOPO (2026-09-11) — Cobrança de nuvem calculada nunca vira fatura |
| `P-WEB-FIN-CHEQUE-FECHAMENTO-COMISSAO-SEM-TELA` | 8659 | MÉDIA | sim | P-WEB-FIN-CHEQUE-FECHAMENTO-COMISSAO-SEM-TELA (2026-09-11) — Cheques, fechamento de perí |
| `P-CHK-APLICABILIDADE-SEM-ROTA` | 8678 | MÉDIA | sim | P-CHK-APLICABILIDADE-SEM-ROTA (2026-09-11) — Motor de aplicabilidade de checklist existe |
| `P-WEB-CHK-EXECUCOES-INEXISTENTES` | 8695 | MÉDIA | sim | P-WEB-CHK-EXECUCOES-INEXISTENTES (2026-09-11) — "Ver execuções" leva à lista de modelos; |
| `P-WEB-ROTAS-SEM-PORTA` | 8748 | MÉDIA | sim | P-WEB-ROTAS-SEM-PORTA (2026-09-11) — Rotas vivas sem menu/link; provisionamento de módul |
| `P-WEB-GATE-MODULO-INCOMPLETO` | 8782 | ALTA | sim | P-WEB-GATE-MODULO-INCOMPLETO (2026-09-11) — 27 itens do menu fora do gate de módulo; bac |
| `P-MOBILE-CATALOGO-MODULOS-INERTE` | 8863 | MÉDIA | sim | P-MOBILE-CATALOGO-MODULOS-INERTE (2026-09-11) — Catálogo de módulos nunca renderiza; Est |
| `P-MOBILE-TESTE-ALCANCABILIDADE` | 9046 | MÉDIA | sim | P-MOBILE-TESTE-ALCANCABILIDADE (2026-09-11) — Nenhum teste prova que toda rota do app te |
| `P-MOBILE-DESPACHO-SEM-PUSH` | 9063 | MÉDIA | sim | P-MOBILE-DESPACHO-SEM-PUSH (2026-09-11) — Despacho só chega ao técnico se ele abrir e at |
| `P-NOTIF-SEM-CANAL-EXTERNO` | 9080 | MÉDIA | sim | P-NOTIF-SEM-CANAL-EXTERNO (2026-09-11) — Notificação só grava linha; não há canal de e-m |
| `P-FLEET-ALERTAS-SEM-AGENDADOR` | 9131 | MÉDIA | sim | P-FLEET-ALERTAS-SEM-AGENDADOR (2026-09-11) — Alertas de frota só disparam por botão; nen |
| `P-KPI-MVP-REGUA-CODIGO-ESCRITO` | 9225 | MÉDIA | sim | P-KPI-MVP-REGUA-CODIGO-ESCRITO (2026-09-11) — `mvp_demo 99`/`mvp_vendavel 88` medem códi |
| `P-DOC-GO-LIVE-READINESS-VENCIDO` | 9242 | MÉDIA | sim | P-DOC-GO-LIVE-READINESS-VENCIDO (2026-09-11) — Documento diz "nenhum código bloqueia o g |
| `P-GOV-C28-REGULARIZACAO-NAO-ESCRITA` | 9293 | MÉDIA | sim | P-GOV-C28-REGULARIZACAO-NAO-ESCRITA (2026-09-11) — §C2.8 trava todo bloco sem parecer e  |
| `P-GOV-DEVOPS-ESCREVE-E-VOTA` | 9327 | MÉDIA | sim | P-GOV-DEVOPS-ESCREVE-E-VOTA (2026-09-11) — `agente-devops-provisionador` pode escrever e |
| `P-GOV-INSPETOR-RECEITAS-1` | 9344 | MÉDIA | sim | P-GOV-INSPETOR-RECEITAS-1.1-E-3.3 (2026-09-11) — Receitas do inspetor: md5 cru, falso ve |
| `P-GOV-SKILL-BACKEND-REVIEW-MENTE-SOBRE-CI` | 9361 | MÉDIA | sim | P-GOV-SKILL-BACKEND-REVIEW-MENTE-SOBRE-CI (2026-09-11) — Skill afirma que teste `-db` se |
| `P-GOV-AUDITOR-RAIZ-POR-IMPORT-META` | 9378 | MÉDIA | sim | P-GOV-AUDITOR-RAIZ-POR-IMPORT-META (2026-09-11) — Auditor de elenco só audita a árvore o |
| `P-GOV-SYNC-AGENTS-ARGV-FROUXO` | 9395 | MÉDIA | sim | P-GOV-SYNC-AGENTS-ARGV-FROUXO (2026-09-11) — `sync-agent-agents.mjs` com argumento desco |
| `P-GOV-SEGUNDO-CONTRATO-NO-HANDOFF` | 9412 | MÉDIA | sim | P-GOV-SEGUNDO-CONTRATO-NO-HANDOFF (2026-09-11) — Segundo "contrato de execução" na ref,  |
| `P-SAN3-CHECKLIST-RUN-SEM-ESCOPO-POR-OBJETO` | 9528 | ALTA | sim | P-SAN3-CHECKLIST-RUN-SEM-ESCOPO-POR-OBJETO (2026-09-12) — técnico responde, conclui e dá |
| `P-NAV-MODULOS-NAO-RESOLVIDOS-LIBERA-MENU` | 9551 | MÉDIA | sim | P-NAV-MODULOS-NAO-RESOLVIDOS-LIBERA-MENU (2026-09-12) — lista de módulos não resolvida l |
| `P-SAN3-INDICE-ITEM-DO-GATE-SO-PELA-HOSPEDEIRA` | 9572 | MÉDIA | sim | P-SAN3-INDICE-ITEM-DO-GATE-SO-PELA-HOSPEDEIRA (2026-09-12) — dois itens do gate só apare |
| `P-SAN3-01-DESPACHO-FORMS-SEM-CATCH` | 9602 | MÉDIA | sim | P-SAN3-01-DESPACHO-FORMS-SEM-CATCH (2026-09-17) — formulários de despacho sem `catch`: r |
| `P-SAN3-01-ORCAMENTO-LINHAS-TOTAL-ZERO` | 9622 | MÉDIA | sim | P-SAN3-01-ORCAMENTO-LINHAS-TOTAL-ZERO (2026-09-17) — as linhas do orçamento falham e a a |
| `P-SAN3-01-DESPACHOS-ALERTA-DADOS-DEMONSTRATIVOS` | 9667 | MÉDIA | sim | P-SAN3-01-DESPACHOS-ALERTA-DADOS-DEMONSTRATIVOS (2026-09-17) — o alerta de erro da tela  |
| `P-SAN3-PAINEL-TRILHA-DO-GATE` | 9694 | MÉDIA | sim | P-SAN3-PAINEL-TRILHA-DO-GATE (2026-09-18) — o painel de KPI não acompanha o gate da vers |
| `P-SAN3-01-DASHBOARD-DESPACHOS-ERRO-COMO-VAZIO` | 9703 | MÉDIA | sim | P-SAN3-01-DASHBOARD-DESPACHOS-ERRO-COMO-VAZIO (2026-09-18) — o Dashboard mostra o selo t |
| `P-SAN3-01-LOGISTICS-FICCAO-ROTEADA` | 9712 | MÉDIA | sim | P-SAN3-01-LOGISTICS-FICCAO-ROTEADA (2026-09-18) — a rota viva `/logistics` serve OS e at |
| `P-WEB-FONTE-INTER-NAO-CARREGADA` | 9844 | MÉDIA | sim | P-WEB-FONTE-INTER-NAO-CARREGADA (2026-09-19) — a web inteira renderiza em Segoe UI, e o  |
| `P-SAN3-04A-CHECKLIST-ESCOPO-ESTOQUE` | 9862 | MÉDIA | sim | P-SAN3-04A-CHECKLIST-ESCOPO-ESTOQUE (2026-09-18) — o Estoque lê vistorias mas não respon |
| `P-SAN3-04A-MASTER-DATA-EDIT-SCOPED` | 9870 | MÉDIA | sim | P-SAN3-04A-MASTER-DATA-EDIT-SCOPED (2026-09-18) — Operador e Estoque não editam cadastro |
| `P-SAN3-04A-MATRIZ-L37-X-BULLETS` | 9878 | MÉDIA | sim | P-SAN3-04A-MATRIZ-L37-X-BULLETS (2026-09-18) — a matriz se contradiz sobre Financeiro e  |
| `P-SAN3-04A-SUPPORT-SEM-POLITICA` | 9887 | MÉDIA | sim | P-SAN3-04A-SUPPORT-SEM-POLITICA (2026-09-18) — o Suporte lê seis áreas sem a política de |
| `P-SAN3-04A-DASHBOARD-SCOPED` | 9897 | MÉDIA | sim | P-SAN3-04A-DASHBOARD-SCOPED (2026-09-18) — o painel do Técnico de Campo é da organização |
| `P-SAN3-04A-CHECKLIST-POR-ESCOPO-ESCRITORIO` | 9906 | MÉDIA | sim | P-SAN3-04A-CHECKLIST-POR-ESCOPO-ESCRITORIO (2026-09-18) — Gestor e Operador concluem vis |
| `P-SAN3-04A-AUDIT-SCOPED` | 9914 | MÉDIA | sim | P-SAN3-04A-AUDIT-SCOPED (2026-09-18) — o Gestor lê a auditoria da organização inteira, n |
| `P-SAN3-04A-PERMISSOES-ORFAS` | 9932 | MÉDIA | sim | P-SAN3-04A-PERMISSOES-ORFAS (2026-09-18) — 25 permissões do catálogo que nenhuma rota co |
| `P-SAN3-04A-MENU-RESIDUAL` | 9950 | MÉDIA | sim | P-SAN3-04A-MENU-RESIDUAL (2026-09-18) — três itens do menu levam a "acesso não permitido |
| `P-SAN3-04A-FRONT-PERMISSOES-POR-PAPEL-DEFASADAS` | 9975 | MÉDIA | sim | P-SAN3-04A-FRONT-PERMISSOES-POR-PAPEL-DEFASADAS (2026-09-18) — depois de trocar de organ |
| `P-SAN3-04A-NAVIGATION-MATRIX-DEFASADA` | 9984 | ALTA | sim | P-SAN3-04A-NAVIGATION-MATRIX-DEFASADA (2026-09-18) — `docs/navigation-matrix.md` diverge |
| `P-AUTH-CLAIMS-SEM-TENANT-ROLE` | 9995 | MÉDIA | sim | P-AUTH-CLAIMS-SEM-TENANT-ROLE (2026-09-18) — o JWT não carrega `tenant_role`/`tenant_rol |
| `P-SAN3-B1-FLUTTER-CI-X-MAQUINA-DO-DONO` | 10006 | MÉDIA | sim | P-SAN3-B1-FLUTTER-CI-X-MAQUINA-DO-DONO (2026-09-21) — o Flutter do CI (3.47.5) e o da má |
| `P-SAN3-00-RESIDUO-ELENCO-DEMO-INVESTIDOR` | 10016 | MÉDIA | sim | P-SAN3-00-RESIDUO-ELENCO-DEMO-INVESTIDOR (2026-09-21) — 33 identidades aposentadas e/ou  |
| `P-GOV-CICLOS-CORPOS-ORFAOS` | 10042 | MÉDIA | sim | P-GOV-CICLOS-CORPOS-ORFAOS (2026-09-28) — cinco regras vivas fora do contrato ainda fala |
| `P-GOV-AUDITORIA-MAQUINA-PECAS-ABERTAS` | 10057 | MÉDIA | sim | P-GOV-AUDITORIA-MAQUINA-PECAS-ABERTAS (2026-09-28) — o gatilho da auditoria do ciclo 3 o |
| `P-GOV-SEM-TETO-AJUSTES-DA-JUNTA` | 10072 | MÉDIA | sim | P-GOV-SEM-TETO-AJUSTES-DA-JUNTA (2026-09-28) — quatro ajustes da junta do B-GOV-SEM-TETO |
| `P-GOV-CORPOS-EM-VOO-COM-TETO-REVOGADO` | 10096 | MÉDIA | sim | P-GOV-CORPOS-EM-VOO-COM-TETO-REVOGADO (2026-09-28) — seis corpos de jurado dos PRs #388  |
| `P-GOV-INSPETOR-CICLO-DECLARADO-NAO-DERIVADO` | 10108 | MÉDIA | sim | P-GOV-INSPETOR-CICLO-DECLARADO-NAO-DERIVADO (2026-09-28) — a trava do ciclo 4 lê o númer |
| `P-SAN3-01B-FIACAO-DO-CREATE-TEXTUAL` | 10181 | MÉDIA | sim | P-SAN3-01B-FIACAO-DO-CREATE-TEXTUAL (2026-10-02) — a página de criar OS pode engolir a m |
| `P-SAN3-01B-MOCK-POR-CONVENCAO-DE-NOME` | 10212 | MÉDIA | sim | P-SAN3-01B-MOCK-POR-CONVENCAO-DE-NOME (2026-10-02) — o guard decide pelo NOME do arquivo |
| `P-SAN3-01B-DASHBOARD-NOVA-OS-SEM-GATE` | 10232 | MÉDIA | sim | P-SAN3-01B-DASHBOARD-NOVA-OS-SEM-GATE (2026-10-02) — outro botão "Nova OS" no Dashboard  |
| `P-SAN3-05-SUITE-DB-SOB-PAPEL-REAL` | 10265 | ALTA | sim | P-SAN3-05-SUITE-DB-SOB-PAPEL-REAL (2026-10-03) — suíte de banco ainda roda majoritariame |
| `P-SAN3-05-RUNNER-SEM-TIMEOUT` | 10274 | MÉDIA | sim | P-SAN3-05-RUNNER-SEM-TIMEOUT (2026-10-09) — runner e job backend sem teto por arquivo —  |
| `P-SAN3-05-LOCAL-AUTH-WORK-SEM-GUC` | 10281 | MÉDIA | sim | P-SAN3-05-LOCAL-AUTH-WORK-SEM-GUC (2026-10-09) — default de LocalAuthLoginService pode e |
| `P-SAN3-05-POSTURA-NO-HEALTH` | 10296 | MÉDIA | sim | P-SAN3-05-POSTURA-NO-HEALTH (2026-10-03) — postura do papel no readiness — MÉDIA |
| `P-SAN3-05-SECURITY-DEFINER-INVENTARIO` | 10302 | ALTA | sim | P-SAN3-05-SECURITY-DEFINER-INVENTARIO (2026-10-03) — funções de dono que escapa — ALTA |
| `P-SAN3-05-STAGING-CD-AMARRACAO` | 10309 | ALTA | sim | P-SAN3-05-STAGING-CD-AMARRACAO (2026-10-03) — CD de staging depende dos atos de provisão |
| `P-WO-LISTA-SO-20-MAIS-RECENTES` | 10408 | MÉDIA | sim | P-WO-LISTA-SO-20-MAIS-RECENTES (2026-10-08) — a lista de OS só carrega as 20 mais recent |
| `P-WO-PRIORIDADE-MEDIA-SEM-ACENTO` | 10431 | MÉDIA | sim | P-WO-PRIORIDADE-MEDIA-SEM-ACENTO (2026-10-08) — "Media" sem acento em rótulos de priorid |
| `P-SAN3-05-ATO2-CINCO-TAREFAS` | 10451 | ALTA | sim | P-SAN3-05-ATO2-CINCO-TAREFAS (2026-10-08) — medir as 5 tarefas automáticas sob o papel e |
| `P-INDICE-PENDENCIAS-CLASSIFICADOR` | 10490 | MÉDIA | sim | P-INDICE-PENDENCIAS-CLASSIFICADOR (2026-10-08) — o gerador do índice erra severidade e i |
| `P-SAN3-05-RATCHET-INST-SOME` | 10499 | MÉDIA | sim | P-SAN3-05-RATCHET-INST-SOME (2026-10-09) — uma instanciação reconhecida libera a classe  |
| `P-SAN3-05-IGUALDADE-CATALOGO-L0-SEM-TESTE` | 10506 | MÉDIA | sim | P-SAN3-05-IGUALDADE-CATALOGO-L0-SEM-TESTE (2026-10-09) — igualdade catálogo↔L0 não é uma |
| `P-SAN3-05-GUARDA-FILHOS-LISTA-FECHADA` | 10513 | MÉDIA | sim | P-SAN3-05-GUARDA-FILHOS-LISTA-FECHADA (2026-10-09) — T14c conta grafias em vez de fechar |
| `P-SAN3-05-CENARIO-JOB-CLOUD-CHARGES` | 10520 | MÉDIA | sim | P-SAN3-05-CENARIO-JOB-CLOUD-CHARGES (2026-10-09) — cenário lê efeito da rota, não do job |
| `P-SAN3-05-TIMEOUT-MATA-SO-O-BASH` | 10527 | MÉDIA | sim | P-SAN3-05-TIMEOUT-MATA-SO-O-BASH (2026-10-09) — timeout do helper não mata o grupo — MÉD |
| `P-SAN3-05-REGRA-EM-TABELA` | 10555 | ALTA | sim | P-SAN3-05-REGRA-EM-TABELA (2026-10-09) — regra INSTEAD/ALSO em tabela escapa da trava —  |
| `P-SAN3-06B-TENANTS-BACKEND-EM-MEMORIA` | 10597 | ALTA | sim | P-SAN3-06B-TENANTS-BACKEND-EM-MEMORIA (2026-10-09) — organizações da plataforma ainda nã |
| `P-SAN3-06B-AUDITORIA-GLOBAL-SEM-ENDPOINT` | 10618 | MÉDIA | sim | P-SAN3-06B-AUDITORIA-GLOBAL-SEM-ENDPOINT (2026-10-09) — trilha cross-org sem fonte — MÉD |
| `P-SAN3-06B-CONFIG-PLATAFORMA-SEM-BACKEND` | 10625 | MÉDIA | sim | P-SAN3-06B-CONFIG-PLATAFORMA-SEM-BACKEND (2026-10-09) — configuração global sem autorida |
| `P-SAN3-06B-APIS-CREDENCIAIS-SEM-BACKEND` | 10632 | MÉDIA | sim | P-SAN3-06B-APIS-CREDENCIAIS-SEM-BACKEND (2026-10-09) — credenciais administrativas sem c |
| `P-SAN3-06B-SHELL-PLATAFORMA-FANTASMA` | 10657 | MÉDIA | sim | P-SAN3-06B-SHELL-PLATAFORMA-FANTASMA (2026-10-09) — shell contém controles estáticos — M |
| `P-SAN3-06B-MENU-PLATAFORMA-TRES-FONTES` | 10664 | MÉDIA | sim | P-SAN3-06B-MENU-PLATAFORMA-TRES-FONTES (2026-10-09) — menu ainda possui três registros d |
| `P-CI-DOCKER-HUB-LIMITE` | 10685 | MÉDIA | sim | P-CI-DOCKER-HUB-LIMITE (2026-10-09) — o CI baixa Postgres e Redis do Docker Hub sem logi |
| `P-O6R-B04-CENSO-DUPLICATAS-STAGING-PROD` | 10722 | ALTA | sim | P-O6R-B04-CENSO-DUPLICATAS-STAGING-PROD (2026-09-18) — o censo de duplicatas do estoque  |
| `P-O6R-B04-CONSUMIDORES-503` | 10739 | MÉDIA | sim | P-O6R-B04-CONSUMIDORES-503 (2026-09-18) — o 503 de estoque e de contagem é contrato novo |
| `P-O6R-B04-UI-STATUS-FECHANDO` | 10750 | MÉDIA | sim | P-O6R-B04-UI-STATUS-FECHANDO (2026-09-18) — a web não conhece o status "fechando" nem os |
| `P-O6R-B04-OPEN-NO-TETO-DO-TIMEOUT` | 10759 | MÉDIA | **a atribuir** | P-O6R-B04-OPEN-NO-TETO-DO-TIMEOUT (2026-09-20) — a abertura de contagem cresce com N den |
| `P-DEPLOY-RUNBOOK-SEM-PRE-CONDICAO-DO-CENSO` | 10778 | MÉDIA | sim | P-DEPLOY-RUNBOOK-SEM-PRE-CONDICAO-DO-CENSO (2026-09-20) — o runbook de deploy não diz qu |
| `P-O6R-B04-GUARD-D1-ESCRITOR-POR-FORMA` | 10837 | MÉDIA | sim | P-O6R-B04-GUARD-D1-ESCRITOR-POR-FORMA (2026-10-10) — o D1 do T-D deriva o universo de es |
| `P-O6R-B04-GUARD-D2-INDIRECAO-AO-LEDGER` | 10845 | MÉDIA | sim | P-O6R-B04-GUARD-D2-INDIRECAO-AO-LEDGER (2026-10-10) — o universo W do D2 mede alcance a  |
| `P-O6R-B04-GUARD-D7-PORTA-COMO-PROPRIEDADE` | 10854 | MÉDIA | sim | P-O6R-B04-GUARD-D7-PORTA-COMO-PROPRIEDADE (2026-10-10) — o D7 enumera "toda porta públic |
| `P-O6R-B04-GUARD-D5-TRANSICAO-POR-SQL-CRU` | 10863 | MÉDIA | sim | P-O6R-B04-GUARD-D5-TRANSICAO-POR-SQL-CRU (2026-10-10) — o D5 trata a transição de status |
| `P-TRC-VINCULO-POSSE` | 10921 | ALTA | sim | P-TRC-VINCULO-POSSE (2026-10-10) — quem vincula rastreador e como prova que é dono — ALT |
| `P-TRC-LGPD` | 10934 | ALTA | sim | P-TRC-LGPD (2026-10-10) — posição da viatura como dado pessoal do técnico, guarda e aces |
| `P-TRC-TETO-ORGANIZACOES` | 10946 | MÉDIA | sim | P-TRC-TETO-ORGANIZACOES (2026-10-10) — teto de 500 organizações ativas na descoberta do  |
| `P-FIELD-DISPATCH-REASSIGN-NAO-ATOMICO` | 10956 | MÉDIA | sim | P-FIELD-DISPATCH-REASSIGN-NAO-ATOMICO (2026-10-10) — reatribuição e evento em transações |
| `P-PORTAL-LISTEN-SEM-TRATADOR` | 10968 | MÉDIA | sim | P-PORTAL-LISTEN-SEM-TRATADOR (2026-10-10) — falha do listen do portal derruba a API do E |
| `P-O6R-07C-DANO-DEBITA-EXTRATO-DE-COLEGA` | 10976 | ALTA | sim | P-O6R-07C-DANO-DEBITA-EXTRATO-DE-COLEGA (2026-10-10) — o técnico de campo, ao registrar  |
| `P-BLOCO-GOV-GUARDA-POR-PROPRIEDADE` | 10985 | MÉDIA | sim | P-BLOCO-GOV-GUARDA-POR-PROPRIEDADE (2026-10-10) — o bloco transversal que conserta os gu |
| `P-BLOCO-BAT-01` | 10992 | MÉDIA | sim | P-BLOCO-BAT-01 (2026-10-10) — o arnês transversal da bateria (`pg-barrier`/`createGate`, |
| `P-TRC-AWS-ESTUDO-MIGRACAO` | 11026 | MÉDIA | sim | P-TRC-AWS-ESTUDO-MIGRACAO (2026-10-11) — estudo de custo e de migração do ERP inteiro pa |
| `P-EXPENSE-REST-SEM-IDEMPOTENCIA` | 11059 | MÉDIA | sim | P-EXPENSE-REST-SEM-IDEMPOTENCIA (2026-10-11) — as rotas REST de despesa duplicam relatór |
| `P-O6R-07C-VINCULO-A-OS-ALHEIA-POR-REFERENCIA` | 11088 | MÉDIA | sim | P-O6R-07C-VINCULO-A-OS-ALHEIA-POR-REFERENCIA (2026-10-10) — 10 vias aceitam `work_order_ |
| `P-O6R-07C-FLEET-ALERTS-RUN-PELO-CAMPO` | 11095 | MÉDIA | sim | P-O6R-07C-FLEET-ALERTS-RUN-PELO-CAMPO (2026-10-10) — o técnico de campo dispara a varred |
| `P-O6R-07CA-SUBAPP-EM-ROUTER-INVISIVEL` | 11107 | MÉDIA | sim | P-O6R-07CA-SUBAPP-EM-ROUTER-INVISIVEL (2026-10-10) — sub-app `express()` montado dentro  |
| `P-GOV-GUARDA-POR-PROPRIEDADE` | 11113 | CRÍTICA | sim | P-GOV-GUARDA-POR-PROPRIEDADE (2026-10-11) — o vigia do censo de rotas do 07c-a reconhece |
| `P-LOGISTICS-MOCK` | 11127 | MÉDIA | sim | P-LOGISTICS-MOCK (2026-10-11) — a tela `/logistics` serve dado inventado sempre, mesmo f |
| `P-O6R-B03-PUBLICACAO-SEM-WRITER-ANTIGO` | 11211 | ALTA | sim | P-O6R-B03-PUBLICACAO-SEM-WRITER-ANTIGO (2026-10-11) — publicar o 03a exige tirar de cena |
| `P-APARENCIA-POR-USUARIO` | 11226 | MÉDIA | sim | P-APARENCIA-POR-USUARIO (2026-10-14; re-escopo 2026-11-09) — telas de Pátios ainda sem m |
| `P-TELAS-ACHADOS-MAQUETES-14-10` | 11238 | MÉDIA | sim | P-TELAS-ACHADOS-MAQUETES-14-10 (2026-10-14) — defeitos do sistema de hoje achados ao mon |
| `P-TECNICO-LE-SO-ATRIBUIDAS` | 11255 | ALTA | sim | P-TECNICO-LE-SO-ATRIBUIDAS (2026-10-14) — o técnico de campo ainda lê todas as OS da org |
| `P-USERS-DEFEITOS-14-10` | 11264 | ALTA | sim | P-USERS-DEFEITOS-14-10 (2026-10-14) — a tela de Usuários tem defeitos de acesso e de seg |
| `P-AUDIT-SEGURANCA-15-10` | 11276 | ALTA | sim | P-AUDIT-SEGURANCA-15-10 (2026-10-15) — a Auditoria esconde o que mais importa e não tem  |
| `P-REGISTRO-GATE-SEM-PLACAR-VIVO` | 11297 | MÉDIA | sim | P-REGISTRO-GATE-SEM-PLACAR-VIVO (2026-10-15) — o gate da versão vendável não tem placar  |
| `P-07CB-SUPERIOR-UNICO` | 11303 | MÉDIA | sim | P-07CB-SUPERIOR-UNICO (2026-10-15) — quem autoriza quando a empresa tem uma pessoa só co |
| `P-FINANCEIRO-DEFEITOS-16-10` | 11311 | CRÍTICA | sim | P-FINANCEIRO-DEFEITOS-16-10 (2026-10-16) — o Financeiro de hoje não faz a baixa e soma d |
| `P-ESTOQUE-DEFEITOS-16-10` | 11327 | MÉDIA | sim | P-ESTOQUE-DEFEITOS-16-10 (2026-10-16) — a tela de Estoque conta errado, esconde a custód |
| `P-DESP-TECNICO-VE-DESPACHO-ALHEIO` | 11347 | ALTA | sim | P-DESP-TECNICO-VE-DESPACHO-ALHEIO (2026-10-17) — o Técnico de Campo vê e muda a situação |
| `P-07CB1-ATRIBUICAO-WEB-COM-DESPACHO-ATIVO` | 11393 | MÉDIA | sim | P-07CB1-ATRIBUICAO-WEB-COM-DESPACHO-ATIVO (2026-10-17) — atribuir pela web uma OS que te |
| `P-TRC-VIATURA-PERIODOS` | 11414 | MÉDIA | sim | P-TRC-VIATURA-PERIODOS (2026-10-18) — histórico OS↔viatura por períodos — MÉDIA |
| `P-CI-LISTA-CURADA-6-PRE-EXISTENTES` | 11443 | MÉDIA | sim | P-CI-LISTA-CURADA-6-PRE-EXISTENTES (2026-10-18) — 6 suítes `-db` pré-existentes fora da  |
| `P-TRC-F1-DESPACHO-REACEITE` | 11483 | MÉDIA | sim | P-TRC-F1-DESPACHO-REACEITE (2026-10-18) — despacho re-aceito ou reatribuído depois do fi |
| `P-07CB1-CA6-CA7-SUPERIOR-AUTORIZA-TROCA` | 11523 | CRÍTICA | sim | P-07CB1-CA6-CA7-SUPERIOR-AUTORIZA-TROCA (2026-10-18) — a autorização do superior para a  |
| `P-JUNTA-MUTACAO-NEGADA-PELO-HARNESS` | 11630 | MÉDIA | sim | P-JUNTA-MUTACAO-NEGADA-PELO-HARNESS (2026-10-20) — o classificador de permissões do Clau |
| `P-SAN3-02-DEADLOCK-RESIDUAL` | 11655 | CRÍTICA | sim | P-SAN3-02-DEADLOCK-RESIDUAL (2026-10-19) — deadlock entre escritores de itens de OS sem  |
| `P-INDICE-PENDENCIAS-CRITICA-COMO-SEVERIDADE` | 11684 | CRÍTICA | sim | P-INDICE-PENDENCIAS-CRITICA-COMO-SEVERIDADE (2026-10-20) — o gerador do índice lê a pala |
| `P-TRC02-LIMITES-POR-ROTA-PROD` | 11706 | MÉDIA | sim | P-TRC02-LIMITES-POR-ROTA-PROD (2026-10-20) — os valores de produção dos dois baldes e da |
| `P-TRC02-QUARENTENA-SEM-TIPO-DE-MENSAGEM` | 11713 | MÉDIA | sim | P-TRC02-QUARENTENA-SEM-TIPO-DE-MENSAGEM (2026-10-20) — o episódio de quarentena mistura  |
| `P-TRC02-RECIBO-VINCULO-VIATURA-FK` | 11720 | MÉDIA | sim | P-TRC02-RECIBO-VINCULO-VIATURA-FK (2026-10-20) — `traccar_ingress_receipts(vehicle_id)`  |
| `P-TRC02-LGPD-TELEMETRIA-SEM-DESPACHO` | 11727 | ALTA | sim | P-TRC02-LGPD-TELEMETRIA-SEM-DESPACHO (2026-10-20) — o que o ERP exibe da telemetria de v |
| `P-TRC02-AMOSTRA-SO-COM-POSICAO-ACEITA` | 11756 | MÉDIA | sim | P-TRC02-AMOSTRA-SO-COM-POSICAO-ACEITA (2026-10-20) — odômetro e ignição de viatura sem d |
| `P-07C-CENSO-EXEC` | 11770 | MÉDIA | sim | P-07C-CENSO-EXEC (2026-10-20) — o detector de curinga do censo não vê `re.exec(t)` — MÉD |
| `P-TRC02-LOCK-INDICE-RECIBO-PROD` | 11792 | MÉDIA | sim | P-TRC02-LOCK-INDICE-RECIBO-PROD (2026-10-20) — o índice único novo do recibo trava escri |
| `P-SAN3-05-WRAPPERS-BUDGET` | 11799 | MÉDIA | sim | P-SAN3-05-WRAPPERS-BUDGET (2026-10-20) — `withTenantRlsBudget` e `findFirstTenantRls` nã |
| `P-SAN3-20-CHEQUE-FISICO-DUPLICADO` | 11851 | MÉDIA | sim | P-SAN3-20-CHEQUE-FISICO-DUPLICADO (2026-10-24) — duas linhas podem representar o mesmo c |
| `P-SAN3-20-DRIFT-MIGRACOES-X-SCHEMA` | 11863 | MÉDIA | sim | P-SAN3-20-DRIFT-MIGRACOES-X-SCHEMA (2026-10-24) — 76 sentenças de drift preexistente — M |
| `P-SAN3-20-CHECK-STATUS-X-PAID` | 11867 | MÉDIA | sim | P-SAN3-20-CHECK-STATUS-X-PAID (2026-10-24) — banco não amarra status a paid_amount — MÉD |
| `P-SAN3-12-CHEQUE-DESVINCULADO-CAIXA-SEM-TITULO` | 11918 | MÉDIA | sim | P-SAN3-12-CHEQUE-DESVINCULADO-CAIXA-SEM-TITULO (2026-10-25) — cheque desvinculado que co |
| `P-SAN3-12-BOUNCE-COMO-DESVIO` | 11922 | MÉDIA | sim | P-SAN3-12-BOUNCE-COMO-DESVIO (2026-10-25) — `bounce` sem privilégio tira o cheque do con |
| `P-SAN3-12-STATUS-CANCELLED-COM-CHEQUE-PENDENTE` | 11939 | CRÍTICA | sim | P-SAN3-12-STATUS-CANCELLED-COM-CHEQUE-PENDENTE (2026-10-25) — `changeStatus → cancelled` |
| `P-CHK-RUN-SNAPSHOT-IMUTAVEL` | 11955 | MÉDIA | sim | P-CHK-RUN-SNAPSHOT-IMUTAVEL (2026-10-25) — forma histórica da vistoria depende do modelo |
| `P-MOBILE-RUN-SO-NO-APARELHO` | 11962 | ALTA | sim | P-MOBILE-RUN-SO-NO-APARELHO (2026-10-25) — vistoria offline ainda desconhecida pelo serv |
| `P-B-SAN3-22-CI-DB-SUITE` | 11980 | MÉDIA | sim | P-B-SAN3-22-CI-DB-SUITE (2026-10-26) — suíte nova de lock fora da lista curada do job `b |
| `P-MOBILE-EVIDENCIA-CONFLITO-SEM-DESCARTE` | 12023 | MÉDIA | sim | P-MOBILE-EVIDENCIA-CONFLITO-SEM-DESCARTE (2026-10-25) — evidência em conflict com blob n |
| `P-MOBILE-SYNC-INTERROMPIDO-REENVIO-MANUAL` | 12050 | MÉDIA | sim | P-MOBILE-SYNC-INTERROMPIDO-REENVIO-MANUAL (2026-11-02) — ação de OS, vistoria ou evidênc |
| `P-O6R-B11-PENDENCIAS-DO-RAMO-388` | 12108 | MÉDIA | sim | P-O6R-B11-PENDENCIAS-DO-RAMO-388 (2026-11-02) — índice das 12 pendências do ramo `fix/mo |
| `P-MOBILE-FILA-RMW-STORE` | 12157 | MÉDIA | sim | P-MOBILE-FILA-RMW-STORE (2026-09-18) — a serialização do `B-O6R-11` protege UMA instânci |
| `P-AUDIT-CRITICA-NA-TRANSACAO` | 12299 | MÉDIA | sim | P-AUDIT-CRITICA-NA-TRANSACAO (2026-10-26) — evento de auditoria `critical` gravado DEPOI |
| `P-ARNES-WINDOWS-DRILLS-EBUSY-SETSID` | 12321 | MÉDIA | sim | P-ARNES-WINDOWS-DRILLS-EBUSY-SETSID (2026-10-26) — drills deixam EBUSY no `after` e o ho |
| `P-SAN3-12-CHEQUE-DUPLO-VALOR-CHEIO` | 12335 | MÉDIA | sim | P-SAN3-12-CHEQUE-DUPLO-VALOR-CHEIO (2026-10-26) — segundo cheque do valor cheio enquanto |
| `P-CHK-EDITOR-GRADE-ESTREITA` | 12345 | MÉDIA | sim | P-CHK-EDITOR-GRADE-ESTREITA (2026-10-26) — abaixo de 1180 px a grade do editor de checkl |
| `P-CHK-EDITOR-LEITURAS-B` | 12351 | MÉDIA | sim | P-CHK-EDITOR-LEITURAS-B (2026-10-26) — editor de checklist: as leituras que a aparência  |
| `P-FRONT-TESTE-DE-INTERACAO` | 12364 | MÉDIA | sim | P-FRONT-TESTE-DE-INTERACAO (2026-10-26) — o smoke do front é SSR e não exercita handlers |
| `P-REGISTRO-MERGE-CONFERE-TRES-VIAS` | 12424 | MÉDIA | sim | P-REGISTRO-MERGE-CONFERE-TRES-VIAS (2026-10-28) — o merge de registro confere cabeçalhos |
| `P-SAN3-10-VARREDURA-SEGURANCA-FINAL` | 12467 | ALTA | sim | P-SAN3-10-VARREDURA-SEGURANCA-FINAL (2026-10-30) — varredura de segurança antes do portã |
| `P-AVREAL-TETO-IDADE` | 12497 | MÉDIA | sim | P-AVREAL-TETO-IDADE (2026-10-31) — sem teto superior para `CLAMAV_MAX_DB_AGE_HOURS` em p |
| `P-AVREAL-B108-PROVA` | 12527 | MÉDIA | sim | P-AVREAL-B108-PROVA (2026-10-31) — `b108_evidence_storage_hardening_test.dart` não prova |
| `P-AVREAL-PANE-CI` | 12533 | MÉDIA | sim | P-AVREAL-PANE-CI (2026-10-31) — modos `unavailable`, recuperação e HTTP 503 com daemon f |
| `P-LEGAL-RECEBIMENTO-DE-TERCEIROS` | 12553 | ALTA | sim | P-LEGAL-RECEBIMENTO-DE-TERCEIROS (2026-10-31) — parecer de advogado e contador antes de  |
| `P-AUDITORIA-MEDIR-CRUZAMENTO` | 12564 | MÉDIA | sim | P-AUDITORIA-MEDIR-CRUZAMENTO (2026-10-31) — medir em 3 blocos se os falsos verdes caíram |
| `P-CONFLITO-RECEBIMENTO-PLATAFORMA-X-DOIS-MODOS` | 12659 | ALTA | sim | P-CONFLITO-RECEBIMENTO-PLATAFORMA-X-DOIS-MODOS (2026-11-02) — `D-PLATAFORMA-RECEBE-E-REP |
| `P-CONFLITO-ASSINATURA-FILIAL-X-ORGANIZACAO` | 12672 | CRÍTICA | sim | P-CONFLITO-ASSINATURA-FILIAL-X-ORGANIZACAO (2026-11-02) — filial é organização própria,  |
| `P-WEB-LOGIN-MENSAGEM-TENANT` | 12707 | MÉDIA | sim | P-WEB-LOGIN-MENSAGEM-TENANT (2026-11-03) — a tela de login mostra "Tenant, e-mail ou sen |
| `P-DESPACHOS-NOME-TECNICO-BACKEND` | 12770 | MÉDIA | sim | P-DESPACHOS-NOME-TECNICO-BACKEND (2026-11-03) — o nome do técnico precisa vir do backend |
| `P-PATIO-LISTPROCESSES-ERRO-VIRA-VAZIO` | 12788 | MÉDIA | sim | P-PATIO-LISTPROCESSES-ERRO-VIRA-VAZIO (2026-11-03) — `listProcessesByYard` transforma qu |
| `P-CLOUD-BILLING-3-APARENCIAS` | 12805 | MÉDIA | sim | P-CLOUD-BILLING-3-APARENCIAS (2026-11-03) — Cloud Billing da plataforma ainda não segue  |
| `P-ASS-ADAPTADORES-FORA-DO-PORTAO` | 12887 | MÉDIA | sim | P-ASS-ADAPTADORES-FORA-DO-PORTAO (2026-11-03) — adaptadores posteriores ao primeiro par  |
| `P-ASS-SANDBOX-REAL` | 12893 | MÉDIA | sim | P-ASS-SANDBOX-REAL (2026-11-03) — homologação real dos provedores escolhidos depende de  |
| `P-ASS-SECRETS-MANAGER` | 12900 | MÉDIA | sim | P-ASS-SECRETS-MANAGER (2026-11-03) — chave do cofre ainda sem integração ao gerenciador  |
| `P-ASS-VISAO-CLIENTE-PAGAMENTO-FIXO` | 12914 | MÉDIA | sim | P-ASS-VISAO-CLIENTE-PAGAMENTO-FIXO (2026-11-14) — os meios de pagamento da visão do clie |
| `P-TRAVA-MODULO-COBRANCA-FORA` | 12934 | MÉDIA | sim | P-TRAVA-MODULO-COBRANCA-FORA (2026-11-14) — a trava de risco não vê o módulo de cobrança |
| `P-MOBILE-VERSAO-SEM-INCREMENTO` | 12996 | MÉDIA | sim | P-MOBILE-VERSAO-SEM-INCREMENTO (2026-11-04) — a versão não distingue o app anterior à mu |
| `P-ENSAIO-PADROES-APONTAM-PARA-DEV` | 13005 | MÉDIA | sim | P-ENSAIO-PADROES-APONTAM-PARA-DEV (2026-11-04) — padrões de ferramentas podem alcançar o |
| `P-SAN3-10B-F4-SEED-ISOLADO` | 13029 | MÉDIA | sim | P-SAN3-10B-F4-SEED-ISOLADO (2026-11-04) — seed isolado não reproduz os quatro fluxos pri |
| `P-ASS00-RESIDUOS-CONFERENCIA` | 13045 | MÉDIA | sim | P-ASS00-RESIDUOS-CONFERENCIA (2026-11-04) — resíduos não graves da conferência do conser |
| `P-MOBILE-ROTAS-SEM-SERVIDOR` | 13056 | ALTA | sim | P-MOBILE-ROTAS-SEM-SERVIDOR (2026-11-04) — o app de campo chama rotas que o servidor não |
| `P-MOBILE-STATUS-NOMES` | 13075 | MÉDIA | sim | P-MOBILE-STATUS-NOMES (2026-11-04) — nomes de status da OS no app divergem dos do servid |
| `P-RBAC-FIELD-TECHNICIAN-DESPESA` | 13087 | MÉDIA | sim | P-RBAC-FIELD-TECHNICIAN-DESPESA (2026-11-04) — `field_technician` sem permissão de despe |
| `P-AUTH-TOKEN-LOCAL-CLAIMS` | 13099 | MÉDIA | sim | P-AUTH-TOKEN-LOCAL-CLAIMS (2026-11-04) — o token local não traz todos os claims do contr |
| `P-WEB-SHELL-CELULAR-ROLA-DE-LADO` | 13112 | MÉDIA | sim | P-WEB-SHELL-CELULAR-ROLA-DE-LADO (2026-11-04) — em 390 px a web rola de lado por causa d |
| `P-ASS03-RMED3-VACUUM-6B` | 13157 | MÉDIA | sim | P-ASS03-RMED3-VACUUM-6B (2026-11-06) — o "byte a byte" do R-MED-3 varia ±6 B depois de V |
| `P-JOBS-REENFILEIRA-MULTIPLICA` | 13189 | MÉDIA | sim | P-JOBS-REENFILEIRA-MULTIPLICA (2026-11-06) — re-enfileirar no `finally` multiplica as ca |
| `P-FILA-USUARIO-CONFLITO-DE-OUTRO-USUARIO` | 13219 | MÉDIA | sim | P-FILA-USUARIO-CONFLITO-DE-OUTRO-USUARIO (2026-11-08) — o painel de conflito no detalhe  |
| `P-ASS07-REGIME-VOCAB-FECHADO` | 13256 | MÉDIA | sim | P-ASS07-REGIME-VOCAB-FECHADO (2026-11-09) — classificação de regime fiscal é fail-open p |
| `P-O6R-03b-VERSAO-DO-GESTOR-SEM-RECIBO` | 13286 | MÉDIA | sim | P-O6R-03b-VERSAO-DO-GESTOR-SEM-RECIBO (2026-11-09) — "Versão do gestor" em conflito de d |
| `P-BACKEND-ENVELOPE-400-FALHA-DE-INFRA` | 13297 | MÉDIA | sim | P-BACKEND-ENVELOPE-400-FALHA-DE-INFRA (2026-11-09) — falha de infraestrutura no sync de  |
| `P-O6R-03b-ITEM30-SESSAO-SEM-GUARDA` | 13305 | MÉDIA | sim | P-O6R-03b-ITEM30-SESSAO-SEM-GUARDA (2026-11-09) — o "com sessão válida" do item 30 não t |
| `P-S3-FORCE-PATH-STYLE-NAO-DESLIGA` | 13328 | MÉDIA | sim | P-S3-FORCE-PATH-STYLE-NAO-DESLIGA (2026-11-10) — `CHECKLIST_STORAGE_S3_FORCE_PATH_STYLE= |
| `P-DESPESA-APROVACAO-SEM-TRAVA-E-SEM-STATUS-NO-APP` | 13334 | MÉDIA | sim | P-DESPESA-APROVACAO-SEM-TRAVA-E-SEM-STATUS-NO-APP (2026-11-10) — aprovação e devolução d |
| `P-SAN3-05-T11-ORDEM-INSTAVEL` | 13350 | MÉDIA | sim | P-SAN3-05-T11-ORDEM-INSTAVEL (2026-11-10) — o T11d/T11e de `san3-05-leituras-de-platafor |
| `P-ASS08-RECONSULTA-CONSISTENCIA` | 13417 | MÉDIA | sim | P-ASS08-RECONSULTA-CONSISTENCIA (2026-11-10) — a listagem `GET /v3/payments?externalRefe |
| `P-USERS-201-SEM-NO-STORE` | 13449 | MÉDIA | sim | P-USERS-201-SEM-NO-STORE (2026-11-10) — criação de usuário devolve senha provisória sem  |
| `P-GUARD3-SO-RECONHECE-SET-CONFIG` | 13463 | MÉDIA | sim | P-GUARD3-SO-RECONHECE-SET-CONFIG (2026-11-10) — guard 3 não reconhece `SET LOCAL` — MÉDI |
| `P-APARENCIA-APP-SELETOR` | 13475 | MÉDIA | sim | P-APARENCIA-APP-SELETOR (2026-11-10) — app ainda não tem seletor para as aparências B e  |
| `P-LOGIN-CONTRASTE-ERRO` | 13485 | MÉDIA | sim | P-LOGIN-CONTRASTE-ERRO (2026-11-10) — faixa de erro do login web não alcança o contraste |
| `P-INDICE-PENDENCIAS-NAO-LE-GRAVE` | 13520 | ALTA | sim | P-INDICE-PENDENCIAS-NAO-LE-GRAVE (2026-11-10) — o índice gerado não reconhece a gravidad |
| `P-SAN3-08-APROVAR-NA-OS-CRIA-OS-NOVA` | 13552 | MÉDIA | sim | P-SAN3-08-APROVAR-NA-OS-CRIA-OS-NOVA (2026-11-11) — aprovar um orçamento de dentro de um |
| `P-SAN3-08-RESOLVER-TIPO-FAIL-OPEN` | 13558 | MÉDIA | sim | P-SAN3-08-RESOLVER-TIPO-FAIL-OPEN (2026-11-11) — falha ao ler o tipo do serviço desliga  |
| `P-SAN3-08-ORCAMENTO-SEM-ALCADA` | 13564 | MÉDIA | sim | P-SAN3-08-ORCAMENTO-SEM-ALCADA (2026-11-11) — aprovar orçamento não confere alçada nem s |
| `P-DESPACHO-ARRIVED-SEM-CONFERENCIA` | 13585 | MÉDIA | sim | P-DESPACHO-ARRIVED-SEM-CONFERENCIA (2026-11-11) — o "No local" do DESPACHO não confere a |
| `P-CONSOLE-EDITA-PLACA-DA-OS` | 13597 | MÉDIA | sim | P-CONSOLE-EDITA-PLACA-DA-OS (2026-11-11) — o console não edita a placa de uma OS que já  |
| `P-CHECKIN-SEM-PLACA-OFFLINE` | 13603 | MÉDIA | sim | P-CHECKIN-SEM-PLACA-OFFLINE (2026-11-11) — OS sem placa e guincheiro sem dados: a OS fic |
| `P-APP-DETALHE-OS-LARGURA-INFINITA` | 13674 | ALTA | sim | P-APP-DETALHE-OS-LARGURA-INFINITA (2026-11-11) — no APK debug o detalhe da OS fica em br |
| `P-DESPACHO-DUPLICADO-MESMO-TECNICO` | 13693 | MÉDIA | sim | P-DESPACHO-DUPLICADO-MESMO-TECNICO (2026-11-11) — dois despachos ativos do mesmo técnico |
| `P-V533-P1-OS-TITULO-COM-UUID` | 13733 | MÉDIA | sim | P-V533-P1-OS-TITULO-COM-UUID (2026-11-11) — a OS criada pela aprovação nasce com o UUID  |
| `P-HTTP-ERRO-ECOA-MENSAGEM-CRUA` | 13801 | MÉDIA | sim | P-HTTP-ERRO-ECOA-MENSAGEM-CRUA (2026-11-11) — o tratador genérico de erro devolve a mens |
| `P-ORG-SUSPENSA-NAO-CORTA-ACESSO` | 13874 | MÉDIA | sim | P-ORG-SUSPENSA-NAO-CORTA-ACESSO (2026-11-11) — nem o login, nem o refresh, nem o RBAC pe |
| `P-ASS-DB-FORA-DA-LISTA-CURADA` | 13891 | MÉDIA | sim | P-ASS-DB-FORA-DA-LISTA-CURADA (2026-11-11) — nenhuma suíte `ass-0*-db` está na lista cur |
| `P-CHECKIN-CARTAO-CONGELADO-NO-PULL` | 13899 | MÉDIA | sim | P-CHECKIN-CARTAO-CONGELADO-NO-PULL (2026-11-11) — com o cartão de check-in aberto, o pul |
| `P-ASS09A-METODO-OUTRAS-REGRAS` | 13957 | CRÍTICA | sim | P-ASS09A-METODO-OUTRAS-REGRAS (2026-11-11) — fora do banco, regra com mais de uma base g |
| `P-ASS09A-MES-EM-VARIOS-ARQUIVOS` | 13973 | CRÍTICA | sim | P-ASS09A-MES-EM-VARIOS-ARQUIVOS (2026-11-11) — um mês dividido em vários arquivos vira v |
| `P-RBAC-PERSISTENTE-LEITURA-POR-MONTAGEM` | 14013 | MÉDIA | sim | P-RBAC-PERSISTENTE-LEITURA-POR-MONTAGEM (2026-11-11) — o RBAC persistente lê o status do |
| `P-O6R-B12-FUSO-DO-PATIO-VIVO` | 14076 | MÉDIA | sim | P-O6R-B12-FUSO-DO-PATIO-VIVO (2026-11-11) — transferência ou edição do fuso retempera di |
| `P-COMISSAO-GATE-SEM-TRAVA` | 14114 | CRÍTICA | sim | P-COMISSAO-GATE-SEM-TRAVA (2026-11-11) — o evento-base de comissão lê a OS sem trava e f |
| `P-COMISSAO-MOTOR-E-POLITICA` | 14137 | MÉDIA | sim | P-COMISSAO-MOTOR-E-POLITICA (2026-11-11) — a tela de política de comissão só vem depois  |
| `P-SAN3-24-AUDITORIA-BEST-EFFORT` | 14149 | MÉDIA | **a atribuir** | P-SAN3-24-AUDITORIA-BEST-EFFORT (2026-11-11) — a auditoria da casa é gravada fora da tra |
| `P-SAN3-24-CHEQUE-FILTRO-VINCULADO` | 14162 | CRÍTICA | **a atribuir** | P-SAN3-24-CHEQUE-FILTRO-VINCULADO (2026-11-11) — a lista de cheques não filtra "pendente |
| `P-SAN3-24-TITULO-PELA-URL` | 14173 | CRÍTICA | **a atribuir** | P-SAN3-24-TITULO-PELA-URL (2026-11-11) — o Financeiro não abre um título pela URL — BAIX |
| `P-SAN3-14-DOSSIE-SEM-FASE` | 14180 | CRÍTICA | sim | P-SAN3-14-DOSSIE-SEM-FASE (2026-11-11) — o dossiê de custódia não mostra a fase de cada  |
| `P-SAN3-14-EXECUCAO-ALTERADA-NO-SERVIDOR-NAO-CHEGA` | 14186 | MÉDIA | sim | P-SAN3-14-EXECUCAO-ALTERADA-NO-SERVIDOR-NAO-CHEGA (2026-11-11) — vistoria reaberta ou ca |
| `P-SAN3-14-CONCLUSAO-RECUSADA-SEM-CAMINHO-NO-APP` | 14200 | MÉDIA | sim | P-SAN3-14-CONCLUSAO-RECUSADA-SEM-CAMINHO-NO-APP (2026-11-11) — OS concluída sem a entreg |
| `P-WEB-CONTAGEM-ERRO-CRU` | 14248 | CRÍTICA | sim | P-WEB-CONTAGEM-ERRO-CRU (2026-11-11) — a contagem do web mostra o texto técnico cru das  |
| `P-SAN3-18-MENU-WEB-FALLBACK-ABERTO` | 14303 | CRÍTICA | sim | P-SAN3-18-MENU-WEB-FALLBACK-ABERTO (2026-11-11) — se o `GET /navigation/menu` falhar, a  |
| `P-SAN3-18-BOTAO-REVOGAR-DESPACHO-SEM-CAMPO` | 14321 | CRÍTICA | sim | P-SAN3-18-BOTAO-REVOGAR-DESPACHO-SEM-CAMPO (2026-11-11) — a lista de OS chama o despacho |
| `P-SAN3-18-APP-TELEMETRIA-SEM-CAPACIDADE` | 14333 | CRÍTICA | sim | P-SAN3-18-APP-TELEMETRIA-SEM-CAPACIDADE (2026-11-11) — o app envia telemetria sem olhar  |
| `P-SAN3-18-PLANOS-SEM-CHAVES-NOVAS` | 14341 | MÉDIA | sim | P-SAN3-18-PLANOS-SEM-CHAVES-NOVAS (2026-11-11) — versões de plano gravadas antes do bloc |
| `P-SAN3-18-EXTRATO-POR-EFEITO-SEM-FINANCEIRO` | 14347 | MÉDIA | sim | P-SAN3-18-EXTRATO-POR-EFEITO-SEM-FINANCEIRO (2026-11-11) — multa e dano lançam débito no |
| `P-WO-ASSIGN-OPERATOR-ID-TORTO` | 14367 | MÉDIA | sim | P-WO-ASSIGN-OPERATOR-ID-TORTO (2026-09-18) — a atribuição de OS grava o id do USUÁRIO em |
| `P-MOBILE-STATUS-ACCEPTED-LOSSY` | 14406 | MÉDIA | sim | P-MOBILE-STATUS-ACCEPTED-LOSSY (2026-09-18) — `accepted` (backend) vira `dispatched` no  |
| `P-MOBILE-STATUS-DESCONHECIDO-VIRA-AGENDADA` | 14428 | MÉDIA | sim | P-MOBILE-STATUS-DESCONHECIDO-VIRA-AGENDADA (2026-09-19) — status do backend fora do voca |
| `P-MOBILE-PRIORIDADE-URGENT-MEDIUM-VIRA-NORMAL` | 14457 | MÉDIA | sim | P-MOBILE-PRIORIDADE-URGENT-MEDIUM-VIRA-NORMAL (2026-09-19) — OS urgente aparece "Normal" |
| `P-O6R-11D-REGISTRY-ASSIGN-REABRE-STATUS` | 14504 | MÉDIA | sim | P-O6R-11D-REGISTRY-ASSIGN-REABRE-STATUS (2026-11-11) — a viatura/equipe pelo app não gra |
| `P-WO-ASSIGN-SEM-USERID-APAGA-USUARIO` | 14512 | MÉDIA | sim | P-WO-ASSIGN-SEM-USERID-APAGA-USUARIO (2026-11-11) — `assign` sem `userId` apaga o usuári |
| `P-B-O6R-09-OS-CRIACAO-EVENTO-FORA-DA-TX` | 14575 | MÉDIA | sim | P-B-O6R-09-OS-CRIACAO-EVENTO-FORA-DA-TX (2026-11-11) — a criação NORMAL de OS grava a OS |
| `P-B-O6R-09-MIGRACAO-IMPASSE-COM-MAE` | 14650 | MÉDIA | sim | P-B-O6R-09-MIGRACAO-IMPASSE-COM-MAE (2026-11-11) — com a atribuição dentro da mãe do des |
| `P-DB-FUSO-POOLER-MEDIR` | 14704 | MÉDIA | sim | P-DB-FUSO-POOLER-MEDIR (2026-11-13) — medir no staging da Fly se o pooler aceita `option |
| `P-CI-BACKEND-SEM-TETO` | 14756 | MÉDIA | sim | P-CI-BACKEND-SEM-TETO (2026-11-14) — os jobs do `ci.yml` não têm `timeout-minutes`, só o |
| `P-MOBILE-TEXTO-TECNICO-INTERPOLADO` | 14834 | CRÍTICA | sim | P-MOBILE-TEXTO-TECNICO-INTERPOLADO (2026-11-12) — mensagens de exceção com `$e` cru (int |
| `P-J539-C1-01` | 14856 | MÉDIA | sim | P-J539-C1-01 (2026-11-12) — a catraca do regime deixa passar uma condição viva no WHERE  |
| `P-J539-C1-02` | 14863 | MÉDIA | sim | P-J539-C1-02 (2026-11-12) — a catraca R1–R4 não pega a relação fluente `.profile()`, a p |
| `P-J539-C1-03` | 14869 | MÉDIA | sim | P-J539-C1-03 (2026-11-12) — escopo e prazos que o gate de leilão lê da cópia não têm tes |
| `P-AMBIENTE-SUITE-BACKEND-NAO-REPRODUZ-CI-NO-WINDOWS` | 14948 | MÉDIA | sim | P-AMBIENTE-SUITE-BACKEND-NAO-REPRODUZ-CI-NO-WINDOWS (2026-11-12) — a suíte backend intei |
| `P-ASS08C-COTA-ANTES-DA-AUTENTICACAO` | 15019 | CRÍTICA | sim | P-ASS08C-COTA-ANTES-DA-AUTENTICACAO (2026-11-13) — a cota global do webhook é gasta ante |
| `P-AUTH-IP-ATRAS-DO-PROXY` | 15029 | CRÍTICA | sim | P-AUTH-IP-ATRAS-DO-PROXY (2026-11-13) — o limitador do login usa o IP do socket, que na  |
| `P-547-TEMPO-MEDIO-FECHAR` | 15063 | MÉDIA | sim | P-547-TEMPO-MEDIO-FECHAR (2026-11-13) — a maquete pede o "Tempo médio para fechar", e a  |
| `P-APP-KIT-CONTRASTE-AA` | 15138 | MÉDIA | sim | P-APP-KIT-CONTRASTE-AA (2026-11-13) — chips, pílula, barra inferior e o "Concluir OS" do |
| `P-J559-N1-VENCIMENTO-PADRAO-UTC` | 15237 | MÉDIA | sim | P-J559-N1-VENCIMENTO-PADRAO-UTC (2026-11-14) — o vencimento padrão do faturamento é "ago |
| `P-J559-N-C2-1-CABECALHOS-LEGADOS-FORA-DE-PRODUCAO` | 15267 | ALTA | sim | P-J559-N-C2-1-CABECALHOS-LEGADOS-FORA-DE-PRODUCAO (2026-11-14) — fora do modo produção,  |
| `P-J559-C3-A5-CONTRASTE-11PX` | 15283 | MÉDIA | sim | P-J559-C3-A5-CONTRASTE-11PX (2026-11-14) — o texto de 11 px dos chips "Faturado" e "Canc |
| `P-J559-C3-A7-DIALOGO-TECLADO` | 15297 | MÉDIA | sim | P-J559-C3-A7-DIALOGO-TECLADO (2026-11-14) — no diálogo de faturamento pelo teclado, o fo |
| `P-ASS08C-U-POR-INTENCAO-CONTABILIZADA` | 15311 | MÉDIA | sim | P-ASS08C-U-POR-INTENCAO-CONTABILIZADA (2026-11-14) — depois de uma recobrança, a respost |
| `P-SYNC-RAMO-DE-ROTA-PASSA-MENSAGEM` | 15382 | MÉDIA | sim | P-SYNC-RAMO-DE-ROTA-PASSA-MENSAGEM (2026-11-14) — no sync do app, um erro com forma de r |
| `P-CHECKLIST-RESPOSTA-COMPONENTE-INEXISTENTE` | 15407 | MÉDIA | sim | P-CHECKLIST-RESPOSTA-COMPONENTE-INEXISTENTE (2026-11-14) — o servidor aceita `item_answe |
| `P-RBAC-MATRIZ-X-CATALOGO-ESTOQUE-CHECKLIST` | 15423 | MÉDIA | sim | P-RBAC-MATRIZ-X-CATALOGO-ESTOQUE-CHECKLIST (2026-11-14) — a matriz de papéis dá estoque  |
| `P-MOBILE-CHECKLIST-PELA-OS-SEM-GATE` | 15448 | MÉDIA | sim | P-MOBILE-CHECKLIST-PELA-OS-SEM-GATE (2026-11-14) — o cartão de checklist da OS abre o fo |
| `P-ASS12-ALERTA-SEM-ADICIONAL` | 15482 | MÉDIA | sim | P-ASS12-ALERTA-SEM-ADICIONAL (2026-11-14) — a plataforma não vê aviso de organização que |
| `P-ASS12-PUT-ASSINATURA-NAO-ATOMICO` | 15495 | MÉDIA | sim | P-ASS12-PUT-ASSINATURA-NAO-ATOMICO (2026-11-14) — o `PUT` da assinatura fecha, cria e gr |
| `P-ASS12-VINCULO-SEM-CADASTRO` | 15501 | ALTA | sim | P-ASS12-VINCULO-SEM-CADASTRO (2026-11-14) — nenhum caminho de produto cria vínculo rastr |
| `P-ASS12-O-QUE-O-ADICIONAL-LIBERA` | 15507 | MÉDIA | sim | P-ASS12-O-QUE-O-ADICIONAL-LIBERA (2026-11-14) — aplicar a P10 e a Q11 quando houver funç |
| `P-SYNC-OS-RECIBO-EM-MEMORIA` | 15589 | MÉDIA | sim | P-SYNC-OS-RECIBO-EM-MEMORIA (2026-11-14) — depois de reiniciar a API, o reenvio de uma a |
| `P-AUTH-LOGIN-SEM-TENANT-SOB-PAPEL-RUNTIME` | 15641 | MÉDIA | sim | P-AUTH-LOGIN-SEM-TENANT-SOB-PAPEL-RUNTIME (2026-11-14) — sob o papel de runtime, o login |
| `P-SEED-BASE-TRAVA-SO-NODE-ENV` | 15666 | MÉDIA | sim | P-SEED-BASE-TRAVA-SO-NODE-ENV (2026-11-14) — a trava do seed base só olha o `NODE_ENV`,  |
| `P-T15-5432-SUBSTRING-NA-HORA` | 15692 | MÉDIA | sim | P-T15-5432-SUBSTRING-NA-HORA (2026-11-14) — o T15 do `san3-05-runtime-role-guard-db` pro |
| `P-FUSO-BOOT-EXIGE-BANCO-EM-MEMORIA` | 15700 | MÉDIA | sim | P-FUSO-BOOT-EXIGE-BANCO-EM-MEMORIA (2026-11-14) — desde o #554, a API em modo memória nã |
| `P-GATE-CHAVE-ARNES-ACEITA-PORTA-NA-QUERY` | 15724 | MÉDIA | sim | P-GATE-CHAVE-ARNES-ACEITA-PORTA-NA-QUERY (2026-11-14) — a trava do arnês do `platform_ad |
| `P-15B-CONCLUSAO-CARTAO-GENERICO` | 15731 | MÉDIA | sim | P-15B-CONCLUSAO-CARTAO-GENERICO (2026-11-14) — na Conclusão do prestador, o cartão de "n |
| `P-15B-CONCLUSAO-PAUSADA-SEM-ACAO` | 15738 | MÉDIA | sim | P-15B-CONCLUSAO-PAUSADA-SEM-ACAO (2026-11-14) — a Conclusão da OS pausada manda retomar  |
| `P-SYNC-RECUSA-SEM-LOG-NO-SERVIDOR` | 15767 | MÉDIA | sim | P-SYNC-RECUSA-SEM-LOG-NO-SERVIDOR (2026-11-14) — o lote de sincronização responde 200, e |
| `P-ROTEIRO-OP10-ASSUMIR-DESCARTAR` | 15774 | MÉDIA | sim | P-ROTEIRO-OP10-ASSUMIR-DESCARTAR (2026-11-14) — o Op-10 do roteiro não cita "Assumir" ne |
| `P-APP-TELEMETRIA-422` | 15804 | MÉDIA | sim | P-APP-TELEMETRIA-422 (2026-11-14) — `POST /mobile/telemetry` responde 422 a cada sincron |
| `P-CENSO-07C-NAO-EXERCITA-TRATADOR-DE-ERRO` | 15843 | MÉDIA | sim | P-CENSO-07C-NAO-EXERCITA-TRATADOR-DE-ERRO (2026-11-14) — um tratador final falso, de mes |
| `P-REPO-CAMINHOS-LOCAIS-COM-USUARIO` | 15902 | ALTA | sim | P-REPO-CAMINHOS-LOCAIS-COM-USUARIO (2026-11-14) — 155 arquivos rastreados na `main` têm  |
| `P-SAN3-10-E2E-PERSONAS` | 15917 | ALTA | sim | P-SAN3-10-E2E-PERSONAS (2026-11-15) — os fluxos web por persona da parte (b) do `B-SAN3- |
| `P-WEB-PLATAFORMA-MENU-FIXO` | 15924 | CRÍTICA | sim | P-WEB-PLATAFORMA-MENU-FIXO (2026-11-15) — o console da plataforma não pede o menu ao ser |
| `P-CI-SEM-PROTECAO-DE-BRANCH` | 15957 | MÉDIA | sim | P-CI-SEM-PROTECAO-DE-BRANCH (2026-11-15) — a `main` não exige check nenhum — MÉDIA |
| `P-ASS10B-TROCA-DE-GRUPO-ATOMICA` | 15963 | MÉDIA | sim | P-ASS10B-TROCA-DE-GRUPO-ATOMICA (2026-11-14) — trocar uma organização de grupo pede duas |
| `P-ASS10B-COMPOSICAO-EM-REAIS` | 15977 | MÉDIA | sim | P-ASS10B-COMPOSICAO-EM-REAIS (2026-11-14) — a composição por serviço do custo da organiz |
| `P-ASS10B-IMPORTACAO-1MB` | 15984 | MÉDIA | sim | P-ASS10B-IMPORTACAO-1MB (2026-11-14) — a importação manual aceita até 1 MB, e o arquivo  |
| `P-LOCALIZACAO-TELEMETRIA-RESIDUO` | 16104 | MÉDIA | sim | P-LOCALIZACAO-TELEMETRIA-RESIDUO (2026-11-14) — o lote de telemetria em voo na revogação |
| `P-WEB-PROFISSIONAIS-CAIXA-DE-CONSENTIMENTO` | 16135 | MÉDIA | sim | P-WEB-PROFISSIONAIS-CAIXA-DE-CONSENTIMENTO (2026-11-14) — na tela Profissionais, a caixa |
| `P-LOCALIZACAO-ORDEM-DAS-DECISOES` | 16142 | ALTA | sim | P-LOCALIZACAO-ORDEM-DAS-DECISOES (2026-11-14) — sem a hora da decisão no servidor, a ord |
| `P-LOCALIZACAO-PROVA-CONSENTIMENTO-BEST-EFFORT` | 16149 | MÉDIA | sim | P-LOCALIZACAO-PROVA-CONSENTIMENTO-BEST-EFFORT (2026-11-14) — a versão do texto e a hora  |
| `P-LOCALIZACAO-SEM-LEITURA-DO-ESTADO` | 16156 | MÉDIA | sim | P-LOCALIZACAO-SEM-LEITURA-DO-ESTADO (2026-11-14) — o app não lê o consentimento que a or |
| `P-LOCALIZACAO-HISTORICO-GUARDA-E-APAGAMENTO` | 16177 | MÉDIA | sim | P-LOCALIZACAO-HISTORICO-GUARDA-E-APAGAMENTO (2026-11-14) — prazo de guarda do histórico  |
| `P-LOCALIZACAO-COLETA-SO-COM-OS-ATIVA` | 16183 | MÉDIA | sim | P-LOCALIZACAO-COLETA-SO-COM-OS-ATIVA (2026-11-14) — coletar a localização só com OS ativ |
| `P-569-TEXTO-DRIVER-NA-RESPOSTA` | 16278 | MÉDIA | sim | P-569-TEXTO-DRIVER-NA-RESPOSTA (2026-11-15) — com `tenantId` malformado, as 7 rotas da f |
| `P-569-MOTIVO-NO-METADADO` | 16286 | MÉDIA | sim | P-569-MOTIVO-NO-METADADO (2026-11-15) — o texto livre do operador vai inteiro para `audi |
| `P-PLATAFORMA-GUARDA-POR-ROTA` | 16294 | MÉDIA | sim | P-PLATAFORMA-GUARDA-POR-ROTA (2026-11-15) — não há guarda em bloco no roteador `/api/v1/ |
| `P-ROTA-FORA-DO-PREFIXO-SERVIDA-SEM-ATOR` | 16301 | MÉDIA | sim | P-ROTA-FORA-DO-PREFIXO-SERVIDA-SEM-ATOR (2026-11-15) — rota nova fora de todo prefixo é  |
| `P-567-TRAVA-DINHEIRO-TEMPLATE` | 16328 | MÉDIA | sim | P-567-TRAVA-DINHEIRO-TEMPLATE (2026-11-15) — a T-DIN-P não pega a desmarcação do dinheir |
| `P-TCTR1-LISTAS-TIPADAS-E-CAMPO-INLINE` | 16411 | CRÍTICA | sim | P-TCTR1-LISTAS-TIPADAS-E-CAMPO-INLINE (2026-11-15) — o T-CTR-1 não alcança listas tipada |
| `P-17-FILA-RESIDUAL` | 16461 | MÉDIA | sim | P-17-FILA-RESIDUAL (2026-11-15) — o residual da fila do titular do consentimento — MÉDIA |
| `P-17-POSICAO-RAJADA` | 16468 | MÉDIA | sim | P-17-POSICAO-RAJADA (2026-11-15) — rajada de posições do mesmo titular responde depois d |
| `P-SYNC-INFRA-VIRA-REJECTED` | 16508 | MÉDIA | sim | P-SYNC-INFRA-VIRA-REJECTED (2026-11-15) — nos syncs do app, o erro de infra vira `reject |
| `P-BOOT-FALHA-PROCESSO-NAO-SAI` | 16515 | MÉDIA | sim | P-BOOT-FALHA-PROCESSO-NAO-SAI (2026-11-15) — com o worker ligado e o Redis fora, o proce |
| `P-LOG-SEGREDOS-CONFIGURADOS` | 16541 | MÉDIA | sim | P-LOG-SEGREDOS-CONFIGURADOS (2026-11-15) — a R3 do saneador de log não cobre `*_SECRET`, |
| `P-SEC-LOG-ESCAPES` | 16548 | MÉDIA | sim | P-SEC-LOG-ESCAPES (2026-11-15) — as fugas declaradas do saneador de log (E-5, E-6, E-8,  |
| `P-REDIS-CLIENTE-SEM-AUTH` | 16555 | MÉDIA | sim | P-REDIS-CLIENTE-SEM-AUTH (2026-11-15) — o cliente próprio do Redis não envia `AUTH` nem  |
| `P-DB-POOL-SEM-TIMEOUT` | 16561 | MÉDIA | sim | P-DB-POOL-SEM-TIMEOUT (2026-11-15) — o pool do `pg` não tem `connectionTimeoutMillis`: c |
| `P-WEB-RENOVACAO-SEM-REENVIO-E-PROVA` | 16580 | MÉDIA | sim | P-WEB-RENOVACAO-SEM-REENVIO-E-PROVA (2026-11-15) — a web e o app antigo ficam com 10 s d |
| `P-579-MERGE-EDITOU-PENDENCIA` | 16708 | MÉDIA | sim | P-579-MERGE-EDITOU-PENDENCIA (2026-11-16) — o merge de absorção do #579 trouxe 9 linhas  |
| `P-APP-TELAS-SEM-3-OPCOES` | 16728 | MÉDIA | sim | P-APP-TELAS-SEM-3-OPCOES (2026-11-15) — as telas do app sem maquete de 3 opções — MÉDIA |
| `P-OS-PLACA-NO-TEXTO-LIVRE` | 16859 | MÉDIA | sim | P-OS-PLACA-NO-TEXTO-LIVRE (2026-11-17) — a placa digitada em texto livre chega à lista;  |
| `P-K11H-INTERMITENTE` | 16878 | MÉDIA | sim | P-K11H-INTERMITENTE (2026-11-16) — o `K11-db T-K11h` é intermitente — MÉDIA |
| `P-APP-CHECKLIST-MODELO-DEMO-NO-REAL` | 16892 | MÉDIA | sim | P-APP-CHECKLIST-MODELO-DEMO-NO-REAL (2026-11-16) — os modelos de vistoria de demonstraçã |
| `P-APP-TEXTOS-SEM-ACENTO` | 16899 | MÉDIA | sim | P-APP-TEXTOS-SEM-ACENTO (2026-11-16) — textos do app sem acento — MÉDIA |
| `P-APP-ORG-MAIS-DE-3` | 16930 | MÉDIA | sim | P-APP-ORG-MAIS-DE-3 (2026-11-20) — quem tem o e-mail em 4 ou mais organizações não entra |
| `P-APP-ORG-VINCULAR-PELO-APP` | 16937 | MÉDIA | sim | P-APP-ORG-VINCULAR-PELO-APP (2026-11-20) — a pessoa não consegue ligar, pelo app, o aces |
| `P-APP-CACHE-NEGOCIO-SO-POR-ORGANIZACAO` | 16958 | MÉDIA | sim | P-APP-CACHE-NEGOCIO-SO-POR-ORGANIZACAO (2026-11-20) — o cache de OS, despesas e vistoria |
| `P-GUI02-ORDEM-POR-ETAPA-NO-SERVIDOR` | 16988 | ALTA | sim | P-GUI02-ORDEM-POR-ETAPA-NO-SERVIDOR (2026-11-17) — a vistoria incluída vai ao fim da fil |
| `P-GUI02-DISPATCHER-LER-MODELOS` | 17026 | ALTA | sim | P-GUI02-DISPATCHER-LER-MODELOS (2026-11-17) — o `field_dispatcher` grava a vistoria da O |
| `P-GUI02-VISTORIA-ENVIADA-POR-LINHA` | 17033 | MÉDIA | sim | P-GUI02-VISTORIA-ENVIADA-POR-LINHA (2026-11-17) — o detalhe não diz qual linha de vistor |
| `P-RBAC-TECNICO-LEITURAS-FORA-DE-OS` | 17075 | CRÍTICA | sim | P-RBAC-TECNICO-LEITURAS-FORA-DE-OS (2026-11-17) — o catálogo dá ao técnico leitura da or |
| `P-DESPACHO-EX-TECNICO-MUTACAO` | 17090 | MÉDIA | sim | P-DESPACHO-EX-TECNICO-MUTACAO (2026-11-17) — o ex-técnico ainda transiciona o despacho a |
| `P-APP-SAIR-OFFLINE-REVOGA-SO-AO-REABRIR` | 17105 | MÉDIA | sim | P-APP-SAIR-OFFLINE-REVOGA-SO-AO-REABRIR (2026-11-17) — com o app aberto, a volta da rede |
| `P-OS-CONCLUSAO-EVENTO-DUPLO` | 17141 | MÉDIA | sim | P-OS-CONCLUSAO-EVENTO-DUPLO (2026-11-17) — duas conclusões simultâneas da mesma OS grava |
| `P-PLAT-PAPEL-SEM-RELEITURA` | 17187 | MÉDIA | sim | P-PLAT-PAPEL-SEM-RELEITURA (2026-11-17) — as rotas da plataforma não releem papel nem pe |
| `P-NODE-ENV-AUSENTE-E-DEV` | 17216 | CRÍTICA | sim | P-NODE-ENV-AUSENTE-E-DEV (2026-11-17) — `NODE_ENV` ausente conta como dev na porta do 72 |
| `P-AWS-MIGRADOR` | 17295 | ALTA | sim | P-AWS-MIGRADOR (2026-11-18) — a imagem de runtime não roda a migração como tarefa ECS —  |
| `P-AWS-BACKUP-PGDUMP` | 17302 | MÉDIA | sim | P-AWS-BACKUP-PGDUMP (2026-11-18) — o backup roda no runner do GitHub e não alcança o RDS |
| `P-FRONT-API-BASE-URL` | 17316 | MÉDIA | sim | P-FRONT-API-BASE-URL (2026-11-18) — 3 arquivos do frontend usam `/api/v1` relativo em ve |
| `P-AWS-SSE-TIMEOUT` | 17323 | MÉDIA | sim | P-AWS-SSE-TIMEOUT (2026-11-18) — o fluxo de eventos (SSE) pode ser cortado pelo ALB ou p |
| `P-AWS-PORTAL-TENANT` | 17330 | MÉDIA | sim | P-AWS-PORTAL-TENANT (2026-11-18) — o `PORTAL_TENANT_ID` segue provisório até o 1º tenant |
| `P-AWS-IP-FIXO` | 17337 | MÉDIA | sim | P-AWS-IP-FIXO (2026-11-18) — falta a decisão sobre IP fixo de saída e, se vier, o bloco  |
| `P-NOTIF-VISTORIA-CONCLUIDA-CAMPO` | 17372 | MÉDIA | sim | P-NOTIF-VISTORIA-CONCLUIDA-CAMPO (2026-11-17) — a notificação de vistoria concluída vai  |
| `P-USERS-TELA-SEM-PAPEIS-DE-CAMPO` | 17393 | MÉDIA | sim | P-USERS-TELA-SEM-PAPEIS-DE-CAMPO (2026-11-18) — a tela de usuários não oferece `field_te |
| `P-WO-LEITURA-DESPACHANTE-VISTORIA` | 17407 | MÉDIA | sim | P-WO-LEITURA-DESPACHANTE-VISTORIA (2026-11-18) — o despachante + técnico lê as vistorias |
| `P-AWS-CUSTO-VIRGINIA` | 17414 | MÉDIA | sim | P-AWS-CUSTO-VIRGINIA (2026-11-19) — totais de custo da AWS em `us-east-1` ainda não fech |
| `P-AWS-LGPD-TRANSFERENCIA` | 17421 | ALTA | sim | P-AWS-LGPD-TRANSFERENCIA (2026-11-19) — base legal da transferência internacional para ` |
| `P-ASS-OPERACAO-COBRANCA-TELA` | 17428 | MÉDIA | sim | P-ASS-OPERACAO-COBRANCA-TELA (2026-11-19) — falta a tela de operação da cobrança da plat |
| `P-08C3-TESTES-DB-DE-VERDADE` | 17442 | MÉDIA | sim | P-08C3-TESTES-DB-DE-VERDADE (2026-11-20) — parte dos testes `-db` do `B-ASS-08c3` ainda  |
| `P-T13-INJETADO-PONTO-CEGO` | 17450 | MÉDIA | sim | P-T13-INJETADO-PONTO-CEGO (2026-11-20) — o gerador do T13 não vê escritor cru novo em mé |
| `P-AWS-ROTEIRO-TRACCAR-DIVERGE` | 17501 | ALTA | sim | P-AWS-ROTEIRO-TRACCAR-DIVERGE (2026-11-20) — o roteiro da AWS para o Traccar (fases 3c e |
| `P-GRUPO-JANELA-GESTORES` | 17582 | ALTA | sim | P-GRUPO-JANELA-GESTORES (2026-11-22) — falta a janela Gestores do grupo, para a platafor |
| `P-GRUPO-PROVEDOR-COMPARTILHADO` | 17596 | ALTA | sim | P-GRUPO-PROVEDOR-COMPARTILHADO (2026-11-20) — a configuração de pagamento e de nota é gl |
| `P-PATIO-LIBERA-COM-LIVRO-VAZIO` | 17603 | ALTA | sim | P-PATIO-LIBERA-COM-LIVRO-VAZIO (2026-11-21) — com o livro de cobranças vazio, o servidor |
| `P-612-ACEITE-FORMA-REAL` | 17610 | ALTA | sim | P-612-ACEITE-FORMA-REAL (2026-11-21) — o aceite na forma real da tela de operação da cob |
| `P-ASS10C-RESUMO-ENTRE-ORGANIZACOES` | 17631 | MÉDIA | sim | P-ASS10C-RESUMO-ENTRE-ORGANIZACOES (2026-11-21) — a tela de operação da cobrança lê orga |
| `P-COMISSAO-LIQUIDACAO-CENTAVO` | 17659 | ALTA | sim | P-COMISSAO-LIQUIDACAO-CENTAVO (2026-11-21; apelido `P-COMISSAO-LIQUIDACAO-ARREDONDA-EM-D |
| `P-APP-T13-DADOS-INTERMITENTE` | 17680 | MÉDIA | sim | P-APP-T13-DADOS-INTERMITENTE (2026-11-21) — o `[T13-dados]` falha 1 vez em 5 por prazo d |
| `P-APP-SAIR-LIMPEZA-QUE-LANCA` | 17715 | MÉDIA | sim | P-APP-SAIR-LIMPEZA-QUE-LANCA (2026-11-21) — se o `repo.logout()` lançar no fim do Sair,  |
| `P-GRUPO-VOLTA-TODAS-AS-ORGS` | 17722 | MÉDIA | sim | P-GRUPO-VOLTA-TODAS-AS-ORGS (2026-11-21) — a procura dos pátios do grupo lê todas as org |
| `P-ENV-REDIS-PADRAO-LOCALHOST` | 17801 | ALTA | sim | P-ENV-REDIS-PADRAO-LOCALHOST (2026-11-22) — teste sem `REDIS_URL` escreve no Redis vivo  |
| `P-ARNES-APAGA-REDIS-URL` | 17807 | ALTA | sim | P-ARNES-APAGA-REDIS-URL (2026-11-22) — geradores removem `REDIS_URL` do terreno — ALTA |
| `P-S2P-GR6-CONCESSAO-ESPERA-REDEFINICAO` | 17819 | MÉDIA | sim | P-S2P-GR6-CONCESSAO-ESPERA-REDEFINICAO (2026-11-22) — concessão passa do orçamento ao es |
| `P-CRIACAO-ORCAMENTO-DEPENDE-DO-LOCALE` | 17825 | MÉDIA | sim | P-CRIACAO-ORCAMENTO-DEPENDE-DO-LOCALE (2026-11-22) — prazo esgotado depende do idioma do |
| `P-J622-C1-NOTAS` | 17837 | MÉDIA | **a atribuir** | P-J622-C1-NOTAS (2026-11-22) — oito notas da cadeira C1 — BAIXA/MÉDIA |
| `P-J622-C2-NOTAS` | 17843 | MÉDIA | sim | P-J622-C2-NOTAS (2026-11-22) — seis notas da cadeira C2 — BAIXA/MÉDIA |
| `P-J622-C3-NOTAS` | 17849 | MÉDIA | sim | P-J622-C3-NOTAS (2026-11-22) — nove notas da cadeira C3 — BAIXA/MÉDIA |
| `P-GRUPO-FKS-SEM-RELATION` | 17872 | ALTA | sim | P-GRUPO-FKS-SEM-RELATION (2026-11-22) — FKs novas não têm `@relation` — ALTA |
| `P-GRUPO-SUMMARY-ORCAMENTO-TEMPO` | 17877 | MÉDIA | sim | P-GRUPO-SUMMARY-ORCAMENTO-TEMPO (2026-11-22) — `/summary` sem orçamento para muitos páti |
| `P-GRUPO-SLA-CUSTO-POR-LINHA` | 17882 | MÉDIA | sim | P-GRUPO-SLA-CUSTO-POR-LINHA (2026-11-22) — conversão de data custa CPU por linha — MÉDIA |
| `P-GRUPO-EXCLUIR-GRUPO-SEM-TRAVA` | 17892 | ALTA | sim | P-GRUPO-EXCLUIR-GRUPO-SEM-TRAVA (2026-11-22) — exclusão corre com abertura de vínculo —  |
| `P-GRUPO-ESCALA-100` | 17902 | MÉDIA | sim | P-GRUPO-ESCALA-100 (2026-11-22) — painel com 100 pátios — MÉDIA |
| `P-6970-ABRIR-OUTRO-PATIO-2-TOQUES` | 17960 | MÉDIA | sim | P-6970-ABRIR-OUTRO-PATIO-2-TOQUES (2026-11-22) — chamado de outro pátio abre só no segun |
| `P-6970-COMISSAO-VALOR-PONTA-A-PONTA` | 17975 | MÉDIA | sim | P-6970-COMISSAO-VALOR-PONTA-A-PONTA (2026-11-22) — ensaio não teve comissão real calcula |
| `P-6970-WEB-NOVO-USUARIO-SEM-TECNICO` | 17980 | MÉDIA | sim | P-6970-WEB-NOVO-USUARIO-SEM-TECNICO (2026-11-22) — formulário não oferece Técnico de Cam |
| `P-PATIO-HELPERS-CADEIA-RASOS` | 17990 | MÉDIA | sim | P-PATIO-HELPERS-CADEIA-RASOS (2026-11-22) — helpers não provam toda a cadeia de custódia |
| `P-RELEASE-SETTLEDTOTAL-SOB-TRAVA` | 17995 | ALTA | sim | P-RELEASE-SETTLEDTOTAL-SOB-TRAVA (2026-11-22) — total quitado precisa ser lido sob trava |
| `P-PATIO-F3-SEM-CORRIDA` | 18000 | MÉDIA | sim | P-PATIO-F3-SEM-CORRIDA (2026-11-22) — F3 sem teste concorrente — MÉDIA |
| `P-PATIO-FUSO-NO-REGIME` | 18005 | MÉDIA | sim | P-PATIO-FUSO-NO-REGIME (2026-11-22) — regime de diária sem fuso explícito — MÉDIA |
| `P-LEILAO-VOLTA-COM-FROZEN` | 18010 | ALTA | sim | P-LEILAO-VOLTA-COM-FROZEN (2026-11-22) — resgate do lote preserva estado congelado — ALT |
| `P-LEILAO-FECHAMENTO-DIARIAS` | 18015 | ALTA | sim | P-LEILAO-FECHAMENTO-DIARIAS (2026-11-22) — leilão e reciclagem congelam antes de fechar  |
| `P-PATIO-LIBERACOES-ANTIGAS` | 18027 | ALTA | sim | P-PATIO-LIBERACOES-ANTIGAS (2026-11-22) — liberações antigas podem ter diária devida não |
| `P-PATIO-ISENCAO-REGISTRADA` | 18033 | ALTA | sim | P-PATIO-ISENCAO-REGISTRADA (2026-11-22) — isenção precisa ficar registrada no livro — AL |
| `P-LIBERACAO-CUSTODIA-JA-CONGELADA` | 18053 | ALTA | sim | P-LIBERACAO-CUSTODIA-JA-CONGELADA (2026-11-23) — liberação preserva congelamento legado  |
| `P-LEILAO-REVENDA-SEM-CAMINHO` | 18059 | ALTA | sim | P-LEILAO-REVENDA-SEM-CAMINHO (2026-11-23) — inadimplência sem caminho de revenda — ALTA |
| `P-LEILAO-VALORES-DO-INADIMPLENTE` | 18073 | ALTA | sim | P-LEILAO-VALORES-DO-INADIMPLENTE (2026-11-23) — valores retidos e nova participação sem  |
| `P-AWS-TOKEN-GHCR-TROCAR` | 18092 | MÉDIA | sim | P-AWS-TOKEN-GHCR-TROCAR (2026-11-23) — trocar o token do GitHub do cofre — MÉDIA |
| `P-LEILAO-LEGADO-EM-LOTE-SEM-PERIODO` | 18104 | ALTA | sim | P-LEILAO-LEGADO-EM-LOTE-SEM-PERIODO (2026-11-23) — legado em lote/arrematado sem período |
| `P-TETO-180-PAGAS-ACIMA` | 18110 | ALTA | sim | P-TETO-180-PAGAS-ACIMA (2026-11-23) — diárias acima de 180 já pagas — ALTA |
| `P-EXTRATO-MOSTRAR-PERIODO-LEILAO` | 18122 | MÉDIA | sim | P-EXTRATO-MOSTRAR-PERIODO-LEILAO (2026-11-23) — extrato e guia dizerem "em leilão, sem d |
| `P-FLAKY-K11H-TITULO-CAS` | 18146 | ALTA | sim | P-FLAKY-K11H-TITULO-CAS (2026-11-24) — barreira do teste de CAS deixa a corrida escapar  |
| `P-TETO-180-ATO-DE-DEVOLUCAO` | 18152 | ALTA | sim | P-TETO-180-ATO-DE-DEVOLUCAO (2026-11-24) — devolução de diária já paga acima do teto pre |
| `P-LEILAO-SUCATA-RODADAS-FIXAS` | 18165 | MÉDIA | sim | P-LEILAO-SUCATA-RODADAS-FIXAS (2026-11-24) — sucata depende das rodadas fixas 1 e 2 — MÉ |
| `P-LEILAO-DESERTO-ANTES-DO-LOTE` | 18171 | MÉDIA | sim | P-LEILAO-DESERTO-ANTES-DO-LOTE (2026-11-24) — rota antiga registra deserto antes do lote |
| `P-LEILAO-DATA-DO-LEILAO` | 18177 | ALTA | sim | P-LEILAO-DATA-DO-LEILAO (2026-11-24) — sistema não guarda a data do leilão — ALTA |
| `P-DNS-ZONA-EXPORT-CONFERIR` | 18207 | ALTA | sim | P-DNS-ZONA-EXPORT-CONFERIR (2026-11-24) — conferir a exportação da zona do provedor anti |
| `P-DNS-SPF-DUPLO` | 18213 | MÉDIA | sim | P-DNS-SPF-DUPLO (2026-11-24) — dois SPF no domínio do cliente — MÉDIA |
| `P-GRUPO-PUT-MEMBERS-DOIS-PUTS-SIMULTANEOS` | 18225 | MÉDIA | sim | P-GRUPO-PUT-MEMBERS-DOIS-PUTS-SIMULTANEOS (2026-11-24) — dois PUT /members simultâneos p |
| `P-PORTAL-UMA-FILIAL-POR-IMPLANTACAO` | 18231 | ALTA | sim | P-PORTAL-UMA-FILIAL-POR-IMPLANTACAO (2026-11-24) — portal do proprietário atende uma fil |
| `P-LEILAO-RAZOES-SEM-TEXTO` | 18237 | MÉDIA | sim | P-LEILAO-RAZOES-SEM-TEXTO (2026-11-24) — razões do relote sem tradução — MÉDIA |
| `P-PAINEL-LEILAO-ENVIO-COMPARTILHADO` | 18243 | MÉDIA | sim | P-PAINEL-LEILAO-ENVIO-COMPARTILHADO (2026-11-24) — envio compartilhado no painel do leil |
| `P-AUTH-HEALTH-LOGIN-SEM-ORG-INATIVO` | 18261 | MÉDIA | sim | P-AUTH-HEALTH-LOGIN-SEM-ORG-INATIVO (2026-11-25) — a saúde diz que o login sem organizaç |
| `P-WEB-CONSOLE-CELULAR` | 18268 | MÉDIA | sim | P-WEB-CONSOLE-CELULAR (2026-11-25) — o console web no celular abre no layout de computad |
| `P-MARCA-DESIGN-SYSTEM` | 18274 | MÉDIA | sim | P-MARCA-DESIGN-SYSTEM (2026-11-25) — a base de design ainda diz "azul industrial", contr |
| `P-COBRANCA-DEMONSTRATIVOS-POR-MES` | 18287 | MÉDIA | sim | P-COBRANCA-DEMONSTRATIVOS-POR-MES (2026-11-25) — o quadro "Demonstrativos por mês e situ |
| `P-PLANOS-MODULOS-LEILAO-REVENDA-TEARDOWN-TEXT` | 18314 | MÉDIA | sim | P-PLANOS-MODULOS-LEILAO-REVENDA-TEARDOWN-TEXT (2026-11-27) — o teardown de `tests/leilao |
| `P-PLAT-CONTADOR-COBRANCA-VENCIDA` | 18357 | MÉDIA | sim | P-PLAT-CONTADOR-COBRANCA-VENCIDA (2026-11-27) — o contador de cobranças vencidas no menu |
| `P-PLAT-AVISOS-SEM-FONTE` | 18363 | MÉDIA | sim | P-PLAT-AVISOS-SEM-FONTE (2026-11-27) — o sino do console da plataforma não tem serviço d |
| `P-CLAMAV-FRESHCLAM-SO-NO-BOOT` | 18387 | ALTA | sim | P-CLAMAV-FRESHCLAM-SO-NO-BOOT (2026-11-27) — a base do antivírus só é checada no boot do |
| `P-SESSAO-DIR-TROCA-SOZINHA` | 18412 | MÉDIA | sim | P-SESSAO-DIR-TROCA-SOZINHA (2026-11-27) — o resolvedor de pasta de sessão da orquestraçã |
| `P-CLAMAV-IDADE-PELA-PUBLICACAO` | 18421 | ALTA | sim | P-CLAMAV-IDADE-PELA-PUBLICACAO (2026-11-28) — o portão do antivírus mede a idade da base |
| `P-REPO-NOMES-DE-RECURSO-NA-MAIN` | 18439 | MÉDIA | sim | P-REPO-NOMES-DE-RECURSO-NA-MAIN (2026-11-28) — a `main` já tem nome de recurso de nuvem  |
| `P-EVIDENCIA-FORA-DA-FRANQUIA` | 18469 | MÉDIA | sim | P-EVIDENCIA-FORA-DA-FRANQUIA (2026-11-28) — os bytes do arquivo da evidência do app não  |
| `P-CLAMAV-VOLTA-72H` | 18524 | ALTA | sim | P-CLAMAV-VOLTA-72H (2026-11-28) — o limite de idade da base do antivírus está em 168 h d |
| `P-EVIDENCIA-SEM-TELA` | 18541 | MÉDIA | sim | P-EVIDENCIA-SEM-TELA (2026-11-28) — a evidência do app é legível por rota, mas nenhuma t |
| `P-PLAT-ORG-PLANO-SO-SE-AUSENTE-NO-SERVIDOR` | 18613 | ALTA | sim | P-PLAT-ORG-PLANO-SO-SE-AUSENTE-NO-SERVIDOR (2026-11-28) — o servidor aceita o PUT de ass |
| `P-PLAT-ORG-PERFIL-PUT-SEM-GUARDA-NO-SERVIDOR` | 18623 | ALTA | sim | P-PLAT-ORG-PERFIL-PUT-SEM-GUARDA-NO-SERVIDOR (2026-11-28) — o PUT dos dados da empresa g |
| `P-PLAT-TENANTS-CREATE-PASSOS-SEM-CHAVE` | 18706 | ALTA | sim | P-PLAT-TENANTS-CREATE-PASSOS-SEM-CHAVE (2026-11-28) — o POST de organizações executa pas |
| `P-PLAT-ORG-MODULOS-ERRO-SEM-RETRY` | 18713 | MÉDIA | sim | P-PLAT-ORG-MODULOS-ERRO-SEM-RETRY (2026-11-28) — 403 aparece como módulos não encontrado |
| `P-LOC-GATE-APP-AUTORIDADE` | 18753 | ALTA | sim | P-LOC-GATE-APP-AUTORIDADE (2026-12-04) — autoridade precisa aplicar a condição operacion |
| `P-LOC-CONTRATO-DO-PRESTADOR` | 18759 | MÉDIA | sim | P-LOC-CONTRATO-DO-PRESTADOR (2026-12-04) — formalizar a condição no vínculo de trabalho  |
| `P-LOC-TRILHA-ACEITE-MELHOR-ESFORCO` | 18765 | MÉDIA | sim | P-LOC-TRILHA-ACEITE-MELHOR-ESFORCO (2026-12-04) — aviso novo de perfil já ligado fica pr |
| `P-LOC-GATE-POSICAO-AVISO-ANTIGO` | 18771 | MÉDIA | sim | P-LOC-GATE-POSICAO-AVISO-ANTIGO (2026-12-04) — posição colhida sob o aviso antigo ainda  |
| `P-M10-01-CANAL-DURO` | 18783 | MÉDIA | sim | P-M10-01-CANAL-DURO (2026-12-05) — recusa dura de canal no bootstrap do app — MÉDIA |
| `P-M10-01-ESTADO-SEM-CONSTANTE` | 18789 | MÉDIA | sim | P-M10-01-ESTADO-SEM-CONSTANTE (2026-12-05) — ação de escrita cujo serviço não exporta a  |
| `P-M10-01-APP-CONTEXTO-PLATAFORMA` | 18796 | MÉDIA | sim | P-M10-01-APP-CONTEXTO-PLATAFORMA (2026-12-05) — ator com contexto de plataforma no app d |
| `P-M10-01-FILA-TROCA-DE-ORG` | 18802 | MÉDIA | sim | P-M10-01-FILA-TROCA-DE-ORG (2026-12-05) — troca de organização com fila pendente nos doi |
| `P-LEG-M11-06B-DICIONARIO-PERMISSOES` | 18808 | MÉDIA | sim | P-LEG-M11-06B-DICIONARIO-PERMISSOES (2026-12-05) — a tela Perfis de acesso não tem nome  |
| `P-LEG-M11-06B-CONTAGEM-POR-PERFIL` | 18815 | MÉDIA | sim | P-LEG-M11-06B-CONTAGEM-POR-PERFIL (2026-12-05) — o servidor não diz quantas pessoas têm  |
| `P-RBAC-PLATFORM-ADMIN-SEM-CONCESSAO-GLOBAL` | 18850 | MÉDIA | sim | P-RBAC-PLATFORM-ADMIN-SEM-CONCESSAO-GLOBAL (2026-12-05) — no banco semeado, o papel de p |
| `P-REL-TELA-LEGADO-ACAO-403` | 18878 | MÉDIA | sim | P-REL-TELA-LEGADO-ACAO-403 (2026-12-06) — ação de liberação e regra de tela do legado |
| `P-IMP-F2-JUDICIAL-LIGACAO-01B` | 18884 | MÉDIA | sim | P-IMP-F2-JUDICIAL-LIGACAO-01B (2026-12-06) — ligação do termo judicial à fonte 01b |
| `P-IMP-F2-REIMPRESSAO-APOS-SAIDA` | 18890 | MÉDIA | sim | P-IMP-F2-REIMPRESSAO-APOS-SAIDA (2026-12-06) — termo após conclusão da liberação |
| `P-IMP-F2C-ITENS-COBRADOS` | 18897 | MÉDIA | sim | P-IMP-F2C-ITENS-COBRADOS (2026-12-06) — itens cobrados e observação no termo de liberaçã |
| `P-IMP-F2C-ITENS-COBRADOS` | 18921 | MÉDIA | sim | P-IMP-F2C-ITENS-COBRADOS (2026-12-06) — itens cobrados no termo de liberação |
| `P-IMP-F2C-NAO-CABE-NO-MOLDE` | 18927 | MÉDIA | sim | P-IMP-F2C-NAO-CABE-NO-MOLDE (2026-12-06) — itens ou observação que não cabem no molde |
| `P-IMP-F2C-OPERADOR-DE-PATIO-ITENS` | 18933 | MÉDIA | sim | P-IMP-F2C-OPERADOR-DE-PATIO-ITENS (2026-12-06) — o operador de pátio vê os itens no term |
| `P-IMP-F2C-JUDICIAL-ITENS` | 18939 | MÉDIA | sim | P-IMP-F2C-JUDICIAL-ITENS (2026-12-06) — itens e saldo no termo judicial |
| `P-INSTAVEL-APROVDUR-T3-5S` | 18951 | MÉDIA | sim | P-INSTAVEL-APROVDUR-T3-5S (2026-12-07) — `tests/b-aprov-duraveis-atomic-db.test.ts` T3(i |
| `P-TERMO-MASCARADO-SEM-PAPEL-REAL` | 18991 | MÉDIA | sim | P-TERMO-MASCARADO-SEM-PAPEL-REAL (2026-12-07) — nenhum papel real do catálogo lê o termo |
| `P-M0818-T-D16` | 19032 | MÉDIA | sim | P-M0818-T-D16 (2026-12-11) — T-D16 intermitente no teste de despacho de notificações |
| `P-M0902-PORTAL-APARENCIA-UNICA` | 19050 | MÉDIA | sim | P-M0902-PORTAL-APARENCIA-UNICA (2026-12-11) — o portal externo saiu com uma aparência só |
| `P-FIN-TITULOS-TOTAL-NUMBER` | 19086 | CRÍTICA | sim | P-FIN-TITULOS-TOTAL-NUMBER (2026-12-11) — o total da lista de títulos convertido com `Nu |
| `P-M10-01M-APP-INATIVO` | 19133 | MÉDIA | sim | P-M10-01M-APP-INATIVO (2026-12-13) — o app ainda não traduz o 403 `user_inactive` |
| `P-M10-01P-TELA-FOTO` | 19145 | MÉDIA | sim | P-M10-01P-TELA-FOTO (2026-12-13) — falta o interruptor de permissão de foto da credencia |
| `P-08B-FINANCEIRO-APOS-F08` | 19168 | MÉDIA | sim | P-08B-FINANCEIRO-APOS-F08 (2026-12-12) — as fontes financeiras do acervo ficam fora da t |
| `P-OS-SEM-PATIO-CARGA-TROCA-PADRAO` | 19240 | MÉDIA | sim | P-OS-SEM-PATIO-CARGA-TROCA-PADRAO (2026-12-25) — a carga do sistema antigo troca o pátio |
| `P-OS-TROCA-PATIO-CHAMADO` | 19246 | MÉDIA | sim | P-OS-TROCA-PATIO-CHAMADO (2026-12-25) — o chamado do órgão mantém o pátio da abertura de |
| `P-CRED-LINK-SES-LIGACAO` | 19252 | ALTA | sim | P-CRED-LINK-SES-LIGACAO (2026-12-26) — o envio do link de criar senha da autoridade está |
| `P-CRED-TELAS-CONTRATO-NOVO` | 19258 | ALTA | sim | P-CRED-TELAS-CONTRATO-NOVO (2026-12-26) — a tela atual de credenciais usa o contrato ant |
| `P-CRED-4` | 19264 | MÉDIA | sim | P-CRED-4 (2026-12-26) — corrigir o e-mail do agente no reenvio do link — MEDIA |
| `P-CONFIG-USUARIO-CODIGOS-NOVOS` | 19270 | MÉDIA | sim | P-CONFIG-USUARIO-CODIGOS-NOVOS (2026-12-30) — gerar novos códigos de recuperação do segu |
| `P-CONFIG-USUARIO-PATIO-FINANCEIRO` | 19277 | MÉDIA | sim | P-CONFIG-USUARIO-PATIO-FINANCEIRO (2026-12-30) — pátio padrão em relatórios e listas fin |
| `P-CONFIG-USUARIO-ALERTA-PERFIS` | 19284 | MÉDIA | sim | P-CONFIG-USUARIO-ALERTA-PERFIS (2026-12-30) — alerta de combinação de perfis na mesma pe |
| `P-APP-MAPA-AWS-NAVEGADOR` | 19291 | MÉDIA | sim | P-APP-MAPA-AWS-NAVEGADOR (2027-01-01) — mapa da AWS fechado quando o app roda no navegad |
| `P-APP-ASSINATURA-DEFINITIVA` | 19297 | ALTA | sim | P-APP-ASSINATURA-DEFINITIVA (2027-01-01) — o instalador do app usa a assinatura de teste |

## ABERTAS · balde B — processo/registro — 693

| ID | linha | severidade | dono | titulo |
|---|--:|---|---|---|
| `P-006` | 73 | — | **a atribuir** | P-006 - RLS por-tenant e rate-limit por-tenant (proposta, nao implementar) |
| `P-007` | 80 | — | **a atribuir** | P-007 - Prisma forward-only: rollback via SQL manual (2026-07-07) |
| `P-SAN-KPI-BACKFILL` | 542 | — | **a atribuir** | P-SAN-KPI-BACKFILL - Backfill de merge_commit/approved_head nos KPIs pode persistir null |
| `P-Ω3F6-COMISSAO-REVERSAL` | 844 | — | **a atribuir** | P-Ω3F6-COMISSAO-REVERSAL - dual-gate na engine de cálculo + reversão de comissão de OS c |
| `P-Ω3F6-COMISSAO-PRISMA-COV` | 856 | — | **a atribuir** | P-Ω3F6-COMISSAO-PRISMA-COV - caminho Prisma do gate de supressão só coberto por tsc+revi |
| `P-Ω3F7B-MAPA-ETAPA` | 950 | — | **a atribuir** | P-Ω3F7B-MAPA-ETAPA - Mapa de posição por etapa: falta a FONTE DE DADOS (Ω3F-7b, 2026-07- |
| `P-Ω3F7-MOBILETAB-NITS` | 963 | — | **a atribuir** | P-Ω3F7-MOBILETAB-NITS - Nits da pós-análise da MobileTab (Ω3F-7, 2026-07-17) |
| `P-Ω4-2B-KPI-AGREGADO` | 1052 | BAIXA | sim | P-Ω4-2B-KPI-AGREGADO — KPIs/tabs somam só as linhas carregadas (MÉDIO, Ω4-8 Dashboard) |
| `P-Ω4-3-INVOICE-LEASTPRIV` | 1129 | BAIXA | sim | P-Ω4-3-INVOICE-LEASTPRIV — Rota invoice não exige work_order_financials:read (BAIXA) |
| `P-Ω4-4-EDGES` | 1151 | — | sim | P-Ω4-4-EDGES — Bordas do Ω4-4 (Caixa/Extrato + liquidação) — implementado, com decisões  |
| `P-Ω4-5-BATCH` | 1278 | — | sim | P-Ω4-5-BATCH — conciliação em LOTE (importar extrato CSV/OFX → casar N lançamentos) — AD |
| `P-Ω3F6` | 1449 | BAIXA | sim | P-Ω3F6 — cluster de cancelamento: STATUS-BYPASS/TERMINAL-GUARD/ZERO-ATOMICIDADE RESOLVID |
| `P-GOLIVE-GATES` | 1514 | — | sim | P-GOLIVE-GATES — Gates humanos de go-live (R1 provedor, R2 restore cronometrado, smoke a |
| `P-SCREEN-REFS-PATH` | 1757 | — | **a atribuir** | P-SCREEN-REFS-PATH — screen-refs/ na raiz × docs/claude-code-handoff/screen-refs/ (2026- |
| `P-ERP-MOBILE-DC-HTML` | 1764 | — | **a atribuir** | P-ERP-MOBILE-DC-HTML — protótipo `ERP Mobile.dc.html` ausente (2026-07-28) |
| `P-CLAUDE-COMPANIONS-DRAFTS` | 1771 | — | **a atribuir** | P-CLAUDE-COMPANIONS-DRAFTS — arquivos companheiros criados como drafts fundados (2026-07 |
| `P-KPI-PR18A-MVP-VENDAVEL` | 1798 | — | **a atribuir** | P-KPI-PR18A-MVP-VENDAVEL — latest 88% × history 92% (2026-07-29) |
| `P-IMPOUND-CHK-VISIBILITY` | 1827 | — | sim | P-IMPOUND-CHK-VISIBILITY (2026-08-01) — consequência de RBAC no endpoint de custódia (co |
| `P-CHK-AUTOLINK-FASE-REAL` | 2447 | — | **a atribuir** | P-CHK-AUTOLINK-FASE-REAL (2026-08-11 — junta `J-CHK-P1-PR04B-autolink`, nascida da decis |
| `P-IMPOUND-LINK-SEM-UNLINK` | 2464 | — | **a atribuir** | P-IMPOUND-LINK-SEM-UNLINK (2026-08-11 — junta `J-CHK-P1-PR04B-autolink`, fato comum aos  |
| `P-O6R-BACKLOG` | 2522 | — | **a atribuir** | P-O6R-BACKLOG (2026-08-14) — os 29 achados da auditoria Ω6R entram no controle operacion |
| `P-O6R-B12` | 3037 | — | sim | P-O6R-B12 (2026-08-18) — `fix/jurisdiction-profile-versioning` — Ω6R-DAT-004 (1 P1) — ** |
| `P-O6R-B08` | 3334 | — | **a atribuir** | P-O6R-B08 (2026-08-14) — `fix/durable-jobs-realtime` — Ω6R-ARQ-001..003 + PERF-001 (4 P1 |
| `P-O6R-B10` | 3406 | — | sim | P-O6R-B10 (2026-08-14) — `fix/client-load-shedding` — Ω6R-PERF-002, PERF-003 (2 P1) — ** |
| `P-TESTS-FORA-DO-TYPECHECK` | 3527 | — | **a atribuir** | P-TESTS-FORA-DO-TYPECHECK (2026-08-14 — ciclo 3 da revisão do CHK P1 PR-04c-A) |
| `P-CHK-DEFERRED-SEM-LEITURA` | 3545 | BAIXA | **a atribuir** | P-CHK-DEFERRED-SEM-LEITURA (2026-08-14 — ciclo 4 da revisão do CHK P1 PR-04c-A) |
| `P-O6R-B05-WORKER-EXTERNO-DIFERIDO` | 3653 | — | sim | P-O6R-B05-WORKER-EXTERNO-DIFERIDO (2026-08-15 — bloco B-O6R-05, decisão C4) |
| `P-O6R-B05-HEARTBEAT-NAO-DETECTA-HANDLER-TRAVADO` | 3677 | — | **a atribuir** | P-O6R-B05-HEARTBEAT-NAO-DETECTA-HANDLER-TRAVADO (2026-08-15 — bloco B-O6R-05) |
| `P-O6R-B05-README-ATIVACAO` | 3685 | — | sim | P-O6R-B05-README-ATIVACAO (2026-08-15 — bloco B-O6R-05) |
| `P-O6R-B05-DATABASE-URL-SEM-FORMA-NEM-HOST` | 3779 | — | sim | P-O6R-B05-DATABASE-URL-SEM-FORMA-NEM-HOST (2026-08-15 — junta do PR #353, ressalva do `a |
| `P-O6R-B01-ROLE-LITERAIS` | 3822 | — | **a atribuir** | P-O6R-B01-ROLE-LITERAIS (2026-08-18 — ciclo 2 do B-O6R-01, plano §9) |
| `P-O6R-B01-ROUTE-ERROR-LEAK` | 3840 | — | **a atribuir** | P-O6R-B01-ROUTE-ERROR-LEAK (2026-08-18 — ciclo 2 do B-O6R-01, plano §9; achado B-7 do R- |
| `P-O6R-ARNES-ISOLAMENTO` | 3851 | — | sim | P-O6R-ARNES-ISOLAMENTO (2026-08-18) — o arranjo do lote de testes contra Postgres, **ant |
| `P-O6R-B01-ROUTE-ERROR-LEAK` | 3990 | — | sim | P-O6R-B01-ROUTE-ERROR-LEAK — **EMENDA de escopo (2026-08-19)** |
| `P-O6R-ARNES-ISOLAMENTO` | 4000 | — | sim | P-O6R-ARNES-ISOLAMENTO — **EMENDAS medidas pela junta do ciclo 3** |
| `P-O6R-ARNES-ISOLAMENTO` | 4022 | — | sim | P-O6R-ARNES-ISOLAMENTO — **EMENDAS do bloco B-O6R-ARNES (2026-08-28)** — o bloco próprio |
| `P-ARNES-VAZAMENTO-LINEAR-IDENTIDADES` | 4150 | — | sim | P-ARNES-VAZAMENTO-LINEAR-IDENTIDADES — **ATRIBUÍDO POR EXECUÇÃO** (2026-08-28, B-O6R-ARN |
| `P-ARNES-CANONICA1-VERMELHO-AMBIENTAL` | 4181 | — | sim | P-ARNES-CANONICA1-VERMELHO-AMBIENTAL (2026-08-28 — B-O6R-ARNES) — pré-existente, NOMEADO |
| `P-O6R-ARNES-ISOLAMENTO` | 4628 | — | sim | P-O6R-ARNES-ISOLAMENTO — EMENDAS medidas pela junta do ciclo 4 (2026-08-28, cadeira do a |
| `P-O6R-ARNES-ISOLAMENTO` | 4647 | — | sim | P-O6R-ARNES-ISOLAMENTO — EMENDAS do bloco `SAN2-4b` (2026-08-31) — mecanismo da orfa e d |
| `P-ARNES-CONEXAO-SEM-ASSEVERACAO-DE-IDENTIDADE` | 4717 | BAIXA | sim | P-ARNES-CONEXAO-SEM-ASSEVERACAO-DE-IDENTIDADE (2026-08-28) — BAIXA · **Dono:** bloco de  |
| `P-REG-DIVERGENCIA-SEM-PLANEJADOR-MESTRE` | 4845 | — | sim | P-REG-DIVERGENCIA-SEM-PLANEJADOR-MESTRE (2026-08-28) — divergência de processo, registra |
| `P-ARNES-RATCHET-POR-CONTAGEM-CEGO-A-PROSA` | 5581 | — | sim | P-ARNES-RATCHET-POR-CONTAGEM-CEGO-A-PROSA (2026-08-31 — achado do `SAN2-4b`, correcoes C |
| `P-REG-BATERIA-NAO-TYPECHECA-TESTS` | 5652 | — | sim | P-REG-BATERIA-NAO-TYPECHECA-TESTS (2026-08-31 — achado do `SAN2-4b`, correcao C2) — `pre |
| `P-AUTHORITY-N-NAO-CANONICO-NO-STORED` | 5772 | BAIXA | sim | P-AUTHORITY-N-NAO-CANONICO-NO-STORED (2026-08-31) — BAIXA · os campos numéricos do `stor |
| `P-CLAUDE-ABERTURA-PRECEDENCIA-DESATUALIZADA` | 6026 | BAIXA | sim | P-CLAUDE-ABERTURA-PRECEDENCIA-DESATUALIZADA (2026-09-01 — medido pelo dev do `SAN2-6`, § |
| `P-ESPELHO-C7-3-MECANISMO-PESQUISADOR` | 6158 | BAIXA | sim | P-ESPELHO-C7-3-MECANISMO-PESQUISADOR (2026-09-02 — achado `C1-A3` da junta `J-SAN2-6`) — |
| `P-KPI-CARIMBO-MVP-DEFASADO-SAN2-5` | 6202 | BAIXA | sim | P-KPI-CARIMBO-MVP-DEFASADO-SAN2-5 (2026-09-02 — achado `C3-N1` da junta `J-SAN2-6`) — BA |
| `P-O6R-B02-INDISPUTE-RESTORE` | 6241 | — | sim | P-O6R-B02-INDISPUTE-RESTORE (2026-08-22) — estorno devolve `in_dispute` para `open` |
| `P-O6R-B02-CHEQUE-UNCLEAR` | 6257 | — | sim | P-O6R-B02-CHEQUE-UNCLEAR (2026-08-22) — não existe des-compensar um cheque compensado po |
| `P-O6R-ARNES-ISOLAMENTO` | 6302 | — | sim | P-O6R-ARNES-ISOLAMENTO — EMENDA do ciclo 5 do B-O6R-02 (2026-09-02) — o objeto disputado |
| `P-O6R-ARNES-ISOLAMENTO` | 6343 | — | sim | P-O6R-ARNES-ISOLAMENTO — EMENDA de PRECISÃO do ciclo 5 (2026-09-03) — o vazamento +5/+5  |
| `P-O6R-B02-RULINGS-SEM-DESTINO` | 6381 | BAIXA | sim | P-O6R-B02-RULINGS-SEM-DESTINO (2026-09-03 — ACHADO-1 do `critico-c5-adversarial`) — BAIX |
| `P-KPI-HISTORY-MD-BACKLOG` | 6924 | BAIXA | sim | P-KPI-HISTORY-MD-BACKLOG (registro 4/7, 2026-09-03) — espelho `Kpis/kpis-history.md` com |
| `P-STATUS-NEGRITO-INVISIVEL-AO-GERADOR` | 7109 | BAIXA | sim | P-STATUS-NEGRITO-INVISIVEL-AO-GERADOR (2026-09-05) — BAIXA · achado ao consertar a quart |
| `P-O6R-B07B-LEGADO-MIME` | 7415 | BAIXA | sim | P-O6R-B07B-LEGADO-MIME (2026-09-06) — linhas antigas com `mime_type` declarado pelo clie |
| `P-O6R-B07B-REJEICAO-SEM-AUDIT-LOG` | 7424 | BAIXA | sim | P-O6R-B07B-REJEICAO-SEM-AUDIT-LOG (2026-09-06) — recusa de upload em V2–V5 só em log est |
| `P-O6R-B07B-CODIGOS-INCONSISTENTES` | 7433 | BAIXA | sim | P-O6R-B07B-CODIGOS-INCONSISTENTES (2026-09-06) — V4 usa `400` onde as irmãs usam `415`/` |
| `P-O6R-B07B-RECEIPT-CONTENT-TYPE` | 7443 | BAIXA | sim | P-O6R-B07B-RECEIPT-CONTENT-TYPE (2026-09-06) — V1 não cruza o `content_type` do recibo c |
| `P-O6R-B07B-S3-PREFIXO-LEGADO` | 7453 | BAIXA | sim | P-O6R-B07B-S3-PREFIXO-LEGADO (2026-09-06) — chave S3 gravada com prefixo antigo passa a  |
| `P-O6R-B06-SEM-PODA-POR-IDADE` | 7699 | BAIXA | sim | P-O6R-B06-SEM-PODA-POR-IDADE (2026-09-07) — `cloud_usage_events` não pode ser podada por |
| `P-O6R-B06-DECIMAL-NA-BORDA` | 7715 | BAIXA | sim | P-O6R-B06-DECIMAL-NA-BORDA (2026-09-07) — `totalUnblendedCost: number` continua lossy no |
| `P-GOV-MAQUINAS-DE-DESFAZER-PROMOVER` | 7820 | BAIXA | sim | P-GOV-MAQUINAS-DE-DESFAZER-PROMOVER (2026-09-07) — competência reutilizável saiu na apos |
| `P-GOV-SKILLS-RELEVANCIA` | 7887 | BAIXA | sim | P-GOV-SKILLS-RELEVANCIA (2026-09-07) — 5 skills voltaram a carregar; 1 delas não tem rel |
| `P-GOV-AUDITOR-ARESTAS-MENORES` | 8290 | BAIXA | sim | P-GOV-AUDITOR-ARESTAS-MENORES (2026-09-08) — quatro arestas BAIXA do auditor enxuto — BA |
| `P-O6R-B06-DELTA-RESIDUAIS` | 8460 | BAIXA | sim | P-O6R-B06-DELTA-RESIDUAIS (2026-09-09) — dois residuais do conserto de isolamento, nomea |
| `P-WEB-EVENTBUS-MOCK` | 8765 | BAIXA | sim | P-WEB-EVENTBUS-MOCK (2026-09-11) — Provider de eventos cicla mocks a cada 9 s contra rot |
| `P-API-VERBOS-SEM-CONSUMIDOR` | 8812 | BAIXA | sim | P-API-VERBOS-SEM-CONSUMIDOR (2026-09-11) — Verbos de administração sem nenhuma tela (mer |
| `P-MOBILE-STUBS-MOCKS-MORTOS` | 8916 | BAIXA | sim | P-MOBILE-STUBS-MOCKS-MORTOS (2026-09-11) — Stubs `Pending*` mortos (token local nunca nu |
| `P-MOBILE-OCR-ANDAIME-INERTE` | 8968 | BAIXA | sim | P-MOBILE-OCR-ANDAIME-INERTE (2026-09-11) — OCR de recibo: estados, colunas e permissão s |
| `P-JOBS-HANDLERS-PLACEHOLDER` | 9097 | BAIXA | sim | P-JOBS-HANDLERS-PLACEHOLDER (2026-09-11) — Dois handlers vazios ("Placeholder") consomem |
| `P-IMPOUND-OUTBOX-SIVEC-SEM-CONSUMIDOR` | 9114 | BAIXA | sim | P-IMPOUND-OUTBOX-SIVEC-SEM-CONSUMIDOR (2026-09-11) — Outbox Sivec é escrito por 5 reposi |
| `P-CATALOGO-TELAS-PLANEJADAS-AUSENTES` | 9173 | BAIXA | sim | P-CATALOGO-TELAS-PLANEJADAS-AUSENTES (2026-09-11) — Telas do catálogo nunca feitas: rota |
| `P-DOC-CONTRATOS-PROMETEM-INEXISTENTE` | 9190 | BAIXA | sim | P-DOC-CONTRATOS-PROMETEM-INEXISTENTE (2026-09-11) — Contrato promete Cognito e `POST /mo |
| `P-GOV-MOLDE-SEM-CORPOS-DE-JURADO` | 9259 | BAIXA | sim | P-GOV-MOLDE-SEM-CORPOS-DE-JURADO (2026-09-11) — Molde de plano/briefing não prevê os cor |
| `P-O6R-B06-ATA-RESIDUOS-DE-REGISTRO` | 9276 | BAIXA | sim | P-O6R-B06-ATA-RESIDUOS-DE-REGISTRO (2026-09-11) — Ata e votos do B06 com resíduos: plano |
| `P-GOV-SKILL-384-SEM-DECISAO` | 9310 | BAIXA | sim | P-GOV-SKILL-384-SEM-DECISAO (2026-09-11) — Skill `backend-review-ts-prisma` (#384) entro |
| `P-GOV-DECISOES-1968-GATE-INEXISTENTE` | 9429 | BAIXA | sim | P-GOV-DECISOES-1968-GATE-INEXISTENTE (2026-09-11) — Decisão viva sustentada pelo parecer |
| `P-GOV-CONTRATO-HIGIENE-TEXTUAL` | 9446 | BAIXA | sim | P-GOV-CONTRATO-HIGIENE-TEXTUAL (2026-09-11) — Contrato com "assento" solto, `1-ter` ante |
| `P-GOV-MONOCULTURA-FABLE-NOS-GATES` | 9463 | BAIXA | sim | P-GOV-MONOCULTURA-FABLE-NOS-GATES (2026-09-11) — Os três gates fixados no mesmo modelo c |
| `P-GOV-ESPECIALISTAS-SEM-POLITICA-DE-VERSIONAMENTO` | 9480 | BAIXA | sim | P-GOV-ESPECIALISTAS-SEM-POLITICA-DE-VERSIONAMENTO (2026-09-11) — Não há regra se corpos  |
| `P-SAN3-01-ORCAMENTO-SELECTS-SEM-ERRO` | 9631 | BAIXA | sim | P-SAN3-01-ORCAMENTO-SELECTS-SEM-ERRO (2026-09-17) — erro em qualquer dos 3 services deix |
| `P-SAN3-01-JURISDICAO-DEFAULTS-LOCAIS` | 9640 | BAIXA | sim | P-SAN3-01-JURISDICAO-DEFAULTS-LOCAIS (2026-09-17) — `GET /jurisdiction-defaults` falha e |
| `P-SAN3-01-OS-LEGADO-MORTO` | 9649 | BAIXA | sim | P-SAN3-01-OS-LEGADO-MORTO (2026-09-17) — páginas, repositório e mocks legados de OS sem  |
| `P-SAN3-01-SHELL-BADGES-ZERO-NO-ERRO` | 9658 | BAIXA | sim | P-SAN3-01-SHELL-BADGES-ZERO-NO-ERRO (2026-09-17) — os contadores do shell viram "0" quan |
| `P-SAN3-01-CREATE-INVALID-DATE-MENSAGEM` | 9685 | BAIXA | sim | P-SAN3-01-CREATE-INVALID-DATE-MENSAGEM (2026-09-17) — data malformada no create de OS vi |
| `P-SAN3-01-NAV-MENU-DEMO-NO-ERRO` | 9740 | BAIXA | sim | P-SAN3-01-NAV-MENU-DEMO-NO-ERRO (2026-09-18) — quando o menu do backend falha, a navegaç |
| `P-SAN3-01-BATERIA-TSX-CWD` | 9781 | BAIXA | sim | P-SAN3-01-BATERIA-TSX-CWD (2026-09-18) — os testes `.tsx` do frontend só ficam verdes co |
| `P-SAN3-01-STALE-ICONE-COR` | 9790 | BAIXA | sim | P-SAN3-01-STALE-ICONE-COR (2026-09-18) — o ícone da faixa "dados desatualizados" diverge |
| `P-SAN3-01-C2-DIVERGENCIA-VAZIO-NO-CARD` | 9808 | BAIXA | sim | P-SAN3-01-C2-DIVERGENCIA-VAZIO-NO-CARD (2026-09-18) — divergência do plano do ciclo 2 (§ |
| `P-SAN3-04A-MATRIZ-BULLETS-101-103` | 9959 | BAIXA | sim | P-SAN3-04A-MATRIZ-BULLETS-101-103 (2026-09-18) — dois tópicos da matriz não citam o Fina |
| `P-SAN3-04A-TARIFAS-X-L41-FINANCE` | 9967 | BAIXA | sim | P-SAN3-04A-TARIFAS-X-L41-FINANCE (2026-09-18) — tópicos de tarifas e tabelas de valores  |
| `P-KPI-NOTAS-CARREGADAS-REGRESSAO-392` | 10086 | BAIXA | sim | P-KPI-NOTAS-CARREGADAS-REGRESSAO-392 (2026-09-28) — quatro métricas do KPI carregadas se |
| `P-GOV-PROJECT-MEMORY-TETO-VELHO` | 10118 | BAIXA | sim | P-GOV-PROJECT-MEMORY-TETO-VELHO (2026-09-28) — o PROJECT_MEMORY.md, de leitura obrigatór |
| `P-CHORE-CLEANUP-DESCE-EM-WORKTREES` | 10128 | BAIXA | sim | P-CHORE-CLEANUP-DESCE-EM-WORKTREES (2026-09-28) — a limpeza pós-merge apaga cache dentro |
| `P-GOV-OBITUARIO-SEMTETO` | 10138 | BAIXA | sim | P-GOV-OBITUARIO-SEMTETO (2026-10-01) — os três votantes do B-GOV-SEM-TETO não estão no O |
| `P-GOV-PAUSA-ESCADA-C76BIS` | 10148 | BAIXA | sim | P-GOV-PAUSA-ESCADA-C76BIS (2026-10-01) — a parada por Opus esgotado (§C7.6-bis) e a paus |
| `P-GOV-PAUSA-ELABORACOES-DO-TRANSCRITOR` | 10158 | BAIXA | sim | P-GOV-PAUSA-ELABORACOES-DO-TRANSCRITOR (2026-10-01) — 61 elaborações do texto do orquest |
| `P-GOV-PAUSA-CASO-SEM-FONTE` | 10168 | BAIXA | sim | P-GOV-PAUSA-CASO-SEM-FONTE (2026-10-01) — o caso do Dev-T4 que motivou a P7 é chamado de |
| `P-SAN3-01B-PAGINA-FIACAO-DE-INTERACAO` | 10190 | BAIXA | sim | P-SAN3-01B-PAGINA-FIACAO-DE-INTERACAO (2026-10-02) — 9 sítios de fiação de interação da  |
| `P-SAN3-01B-GUARD-DE-ROTA-COM-ATALHO-DE-PLATAFORMA` | 10199 | BAIXA | sim | P-SAN3-01B-GUARD-DE-ROTA-COM-ATALHO-DE-PLATAFORMA (2026-10-02) — o `PermissionGuard` de  |
| `P-SAN3-01B-PROVA-DO-GATE-EXTENSIONAL` | 10222 | BAIXA | sim | P-SAN3-01B-PROVA-DO-GATE-EXTENSIONAL (2026-10-02) — a prova de que o botão "Nova OS" usa |
| `P-SAN3-05-LEITURA-MORTA-PROJECAO-DIARIA` | 10252 | BAIXA | sim | P-SAN3-05-LEITURA-MORTA-PROJECAO-DIARIA (2026-10-03) — leitura da projeção diária sem ch |
| `P-SAN3-05-LOG-DO-SERVIDOR-FORA-DA-CI` | 10288 | BAIXA | sim | P-SAN3-05-LOG-DO-SERVIDOR-FORA-DA-CI (2026-10-09) — CI não lê o server.log do PostgreSQL |
| `P-SAN3-11-VIGENTE-NAO-VINCULADA` | 10320 | BAIXA | sim | P-SAN3-11-VIGENTE-NAO-VINCULADA (2026-10-01 — B-SAN3-11) |
| `P-SAN3-11-ORDEM-DO-REPOSITORIO-INDEFINIDA` | 10337 | BAIXA | sim | P-SAN3-11-ORDEM-DO-REPOSITORIO-INDEFINIDA (2026-10-01 — B-SAN3-11) |
| `P-SAN3-11-CENSO-CAST-RECORD` | 10350 | BAIXA | sim | P-SAN3-11-CENSO-CAST-RECORD (2026-10-05 — B-SAN3-11, revisão do ciclo 3) |
| `P-SAN3-11-TESTES-L3-DESCONHECIDO-E-REDE` | 10362 | BAIXA | sim | P-SAN3-11-TESTES-L3-DESCONHECIDO-E-REDE (2026-10-05 — B-SAN3-11, revisão do ciclo 3) |
| `P-WEB-TOPBAR-ROTULO-FALLBACK` | 10387 | BAIXA | sim | P-WEB-TOPBAR-ROTULO-FALLBACK (2026-10-08) — a barra do topo mostra "Operação" em /users  |
| `P-WEB-PADRAO-MICRODIFERENCAS` | 10397 | BAIXA | sim | P-WEB-PADRAO-MICRODIFERENCAS (2026-10-08) — três diferenças miúdas entre o app e o desig |
| `P-CSV-FORMULA-GLOBAL` | 10420 | BAIXA | sim | P-CSV-FORMULA-GLOBAL (2026-10-08) — os exportadores CSV não neutralizam fórmulas — BAIXA |
| `P-WO-FILTROS-LEGADO-MORTO` | 10442 | BAIXA | sim | P-WO-FILTROS-LEGADO-MORTO (2026-10-08) — componente de filtros antigo sem uso — BAIXA |
| `P-OS-EXPORTAR-PERMISSAO-PREMISSA` | 10463 | BAIXA | sim | P-OS-EXPORTAR-PERMISSAO-PREMISSA (2026-10-08) — exportar a lista de OS usa a permissão d |
| `P-OS-EX4-SO-COLUNA-CLIENTE` | 10473 | BAIXA | sim | P-OS-EX4-SO-COLUNA-CLIENTE (2026-10-08) — o teste de neutralização de fórmula só confere |
| `P-OS-ARIA-CONTROLS-FECHADO` | 10482 | BAIXA | sim | P-OS-ARIA-CONTROLS-FECHADO (2026-10-08) — nenhum teste confere o aria-controls com o pai |
| `P-SAN3-05-LIMPEZA-SEM-FINALLY-MIGRATOR` | 10534 | BAIXA | sim | P-SAN3-05-LIMPEZA-SEM-FINALLY-MIGRATOR (2026-10-09) — fixture pode deixar migrador com p |
| `P-SAN3-05-GUARDA-LOG-FORMA-TEXTUAL` | 10541 | BAIXA | sim | P-SAN3-05-GUARDA-LOG-FORMA-TEXTUAL (2026-10-09) — guarda de log aceita campo textual ind |
| `P-SAN3-05-T15-FALSO-VERMELHO-PORTA` | 10548 | BAIXA | sim | P-SAN3-05-T15-FALSO-VERMELHO-PORTA (2026-10-09) — pid ou tempo pode casar a porta — BAIX |
| `P-SAN3-05-VIEW-SOBRE-FUNCAO-INVOKER` | 10562 | BAIXA | sim | P-SAN3-05-VIEW-SOBRE-FUNCAO-INVOKER (2026-10-09) — view sobre função SQL invoker não é r |
| `P-SAN3-05-SUITE-SEM-FORMAS-F1-F3` | 10569 | BAIXA | sim | P-SAN3-05-SUITE-SEM-FORMAS-F1-F3 (2026-10-09) — a suíte não fixa as formas de view que o |
| `P-SAN3-05-MENSAGEM-DA-RECUSA` | 10590 | BAIXA | sim | P-SAN3-05-MENSAGEM-DA-RECUSA (2026-10-09) — o texto da recusa atribui a via ao papel e n |
| `P-SAN3-06B-HEALTH-FETCH-DIRETO` | 10678 | BAIXA | sim | P-SAN3-06B-HEALTH-FETCH-DIRETO (2026-10-09) — readiness exige resposta crua de 503 — BAI |
| `P-SAN3-06B-TESTES-RESIDUAIS` | 10692 | BAIXA | sim | P-SAN3-06B-TESTES-RESIDUAIS (2026-10-10) — lacunas de teste e um rótulo de Saúde deixado |
| `P-LINT-RAIZ-SEM-MJS` | 10708 | BAIXA | sim | P-LINT-RAIZ-SEM-MJS (2026-10-10) — o lint da raiz não cobre `scripts/*.mjs` — BAIXA |
| `P-KPI-MARCO-2026-10-09-NOTAS` | 10715 | BAIXA | sim | P-KPI-MARCO-2026-10-09-NOTAS (2026-10-10) — três notas do revisor do KPI por marco (#412 |
| `P-O6R-B04-REGISTRO-CICLO1-NAO-VERSIONADO` | 10825 | BAIXA | sim | P-O6R-B04-REGISTRO-CICLO1-NAO-VERSIONADO (2026-10-10) — os votos, o parecer do inspetor  |
| `P-O6R-B04-CENSO-DETECTOR-DE-LITERAIS` | 10872 | BAIXA | sim | P-O6R-B04-CENSO-DETECTOR-DE-LITERAIS (2026-10-10) — o detector somente-leitura do censo  |
| `P-REG-GERADOR-SEVERIDADE-POR-PALAVRA` | 10998 | BAIXA | sim | P-REG-GERADOR-SEVERIDADE-POR-PALAVRA (2026-10-10) — o gerador do índice toma a maior pal |
| `P-AGENTE-CHECK-SEM-GENERATE` | 11018 | BAIXA | sim | P-AGENTE-CHECK-SEM-GENERATE (2026-10-10) — npm run check no worktree descartável exige p |
| `P-AGENTE-API-ANINHAMENTO-PROFUNDO` | 11053 | BAIXA | sim | P-AGENTE-API-ANINHAMENTO-PROFUNDO (2026-10-10) — entrada de ferramenta aninhada além de  |
| `P-INDICE-SEVERIDADE-POR-SUBSTRING` | 11134 | BAIXA | sim | P-INDICE-SEVERIDADE-POR-SUBSTRING (2026-10-11) — o gerador do índice tira a severidade d |
| `P-O6R-B03-TRANSIENT-CODES-DUPLICADOS` | 11206 | BAIXA | sim | P-O6R-B03-TRANSIENT-CODES-DUPLICADOS (2026-10-11) — a lista de códigos transitórios do s |
| `P-O6R-03A-ENUM-SEM-DENUNCIA` | 11219 | BAIXA | sim | P-O6R-03A-ENUM-SEM-DENUNCIA (2026-10-14) — tipo novo no enum do sync de despesa não é de |
| `P-ARNES2-D3-HANDLES-DO-BOOT-RECUSADO` | 11364 | BAIXA | sim | P-ARNES2-D3-HANDLES-DO-BOOT-RECUSADO (2026-10-17) — o que mantinha vivo por ~10 s o proc |
| `P-INVENTORY-CYCLE-COUNT-B16-INTERMITENTE` | 11376 | BAIXA | sim | P-INVENTORY-CYCLE-COUNT-B16-INTERMITENTE (2026-10-17) — o B16 de `inventory-cycle-count- |
| `P-07CB1-CANCELAR-EM-NO-LOCAL` | 11399 | BAIXA | sim | P-07CB1-CANCELAR-EM-NO-LOCAL (2026-10-17) — cancelar ou falhar despacho em "No local" en |
| `P-TRC-CI-COMENTARIO-DENOMINADOR` | 11406 | BAIXA | sim | P-TRC-CI-COMENTARIO-DENOMINADOR (2026-10-18) — o comentário da lista curada do `ci.yml`  |
| `P-TRC-VIATURA-NULL-SEM-SINAL` | 11421 | BAIXA | sim | P-TRC-VIATURA-NULL-SEM-SINAL (2026-10-18) — a OS que perde a viatura para NULL por SQL n |
| `P-TRC-QUARENTENA-CONSERVADORA` | 11429 | BAIXA | sim | P-TRC-QUARENTENA-CONSERVADORA (2026-10-18) — troca de viatura depois do instante quarent |
| `P-TRC-AMBIGUIDADE-MESMO-OPERADOR` | 11436 | BAIXA | sim | P-TRC-AMBIGUIDADE-MESMO-OPERADOR (2026-10-18) — OS desconhecida do mesmo operador não pr |
| `P-TRC-OWN-ONCE-SEM-VIGIA` | 11450 | BAIXA | sim | P-TRC-OWN-ONCE-SEM-VIGIA (2026-10-18) — a propriedade OWN-ONCE (o evento sai uma vez) nã |
| `P-TRC-RELOGIOS-NODE-POSTGRES` | 11456 | BAIXA | sim | P-TRC-RELOGIOS-NODE-POSTGRES (2026-10-18) — hipótese: relógio do Node × relógio do Postg |
| `P-TRC-TETO-REDUNDANTE` | 11463 | BAIXA | sim | P-TRC-TETO-REDUNDANTE (2026-10-18) — redundância do teto de organizações na descoberta — |
| `P-TRC-M-B1-CONTROLE-TERMINATED` | 11469 | BAIXA | sim | P-TRC-M-B1-CONTROLE-TERMINATED (2026-10-18) — sob a mutação M-B1 o T-B1 cai no controle  |
| `P-TRC-AUTORIZACAO-EM-BLOCO` | 11476 | BAIXA | sim | P-TRC-AUTORIZACAO-EM-BLOCO (2026-10-18) — a `D-TRC01-VEHICLE-ASSIGNED-AT` foi aprovada p |
| `P-TRC01-CENSUS-GUARD-SEM-REEXECUCAO` | 11492 | BAIXA | sim | P-TRC01-CENSUS-GUARD-SEM-REEXECUCAO (2026-10-18) — o `o6r07c-census-guard` não roda inte |
| `P-TRC01-R-CICLO2-PERGUNTA-A` | 11500 | BAIXA | sim | P-TRC01-R-CICLO2-PERGUNTA-A (2026-10-18) — o `R-B-TRC-01-ciclo2.md` não responde por esc |
| `P-07CB1-K2-CONCLUSAO-APOS-REINICIO` | 11507 | BAIXA | sim | P-07CB1-K2-CONCLUSAO-APOS-REINICIO (2026-10-18) — a conclusão de vistoria já aplicada vo |
| `P-07CB1-RESIDUAL-BACKFILL` | 11515 | BAIXA | sim | P-07CB1-RESIDUAL-BACKFILL (2026-10-18) — ex-técnico só de despacho reatribuído antes do  |
| `P-07CB1-TECHNICIAN-SEM-FIELD-DISPATCH-UPDATE` | 11532 | BAIXA | sim | P-07CB1-TECHNICIAN-SEM-FIELD-DISPATCH-UPDATE (2026-10-18) — o `technician` despachado nã |
| `P-07CB1-UPLOAD-EVIDENCE-TENANT-MISMATCH-403` | 11540 | BAIXA | sim | P-07CB1-UPLOAD-EVIDENCE-TENANT-MISMATCH-403 (2026-10-18) — upload com `evidence_id` de o |
| `P-07CB1-USAR-DO-SERVIDOR-SEM-ESTADO` | 11548 | BAIXA | sim | P-07CB1-USAR-DO-SERVIDOR-SEM-ESTADO (2026-10-18) — "usar a do servidor" marca a ação loc |
| `P-07CB1-EVIDENCIA-FIELD-OS-ALHEIA-ECOADA` | 11556 | BAIXA | sim | P-07CB1-EVIDENCIA-FIELD-OS-ALHEIA-ECOADA (2026-10-18) — evidência `field_*` aceita `work |
| `P-07CB1-IDEMP-VISTORIA-SEM-ATOR` | 11565 | BAIXA | sim | P-07CB1-IDEMP-VISTORIA-SEM-ATOR (2026-10-18) — a idempotência durável da vistoria por `c |
| `P-07CB1-APP-SEM-MILEAGE-NA-FILA` | 11572 | BAIXA | sim | P-07CB1-APP-SEM-MILEAGE-NA-FILA (2026-10-18) — o app não emite `work_order.mileage` pela |
| `P-DASH-PERFIL-SUPER-ADMIN-ATALHO-UI` | 11597 | BAIXA | sim | P-DASH-PERFIL-SUPER-ADMIN-ATALHO-UI (2026-10-19) — o rótulo "Super Admin" (da sessão ou  |
| `P-FRONT-DOM-MINIMO-TRIPLICADO` | 11616 | BAIXA | sim | P-FRONT-DOM-MINIMO-TRIPLICADO (2026-10-19) — o DOM mínimo de teste do frontend existe em |
| `P-SAN3-02-DOWN-COM-COMPLEMENTAR` | 11662 | BAIXA | sim | P-SAN3-02-DOWN-COM-COMPLEMENTAR (2026-10-19) — o down da 20260878 para na ponta B se hou |
| `P-KPI-REGRA-PR-FERRAMENTA` | 11691 | BAIXA | sim | P-KPI-REGRA-PR-FERRAMENTA (2026-10-20) — não há regra escrita sobre PR de ferramenta con |
| `P-TRC02-COMMANDRESULT-IGNORADO` | 11735 | BAIXA | sim | P-TRC02-COMMANDRESULT-IGNORADO (2026-10-20) — `commandResult` e `queuedCommandSent` igno |
| `P-TRC02-STATUS-TIMEOUT-PROD` | 11742 | BAIXA | sim | P-TRC02-STATUS-TIMEOUT-PROD (2026-10-20) — `status.timeout` e `event.status.enable` de p |
| `P-TRC02-DEFICIT-2N` | 11749 | BAIXA | sim | P-TRC02-DEFICIT-2N (2026-10-20) — testes novos abaixo de 2N — BAIXA |
| `P-07C-CENSO-TITULO-T9` | 11763 | BAIXA | sim | P-07C-CENSO-TITULO-T9 (2026-10-20) — o título do T9 do censo congela "os 3 de hoje" em p |
| `P-SAN3-05-LITERAL-DML` | 11777 | BAIXA | sim | P-SAN3-05-LITERAL-DML (2026-10-20) — o inventário de DML do papel de runtime é um número |
| `P-TRC01-IDEMPOTENCIA-CONCORRENTE-503` | 11784 | BAIXA | sim | P-TRC01-IDEMPOTENCIA-CONCORRENTE-503 (2026-10-20) — duas entregas idênticas concorrentes |
| `P-TRC-BATERIA-RATCHET-T13` | 11806 | BAIXA | sim | P-TRC-BATERIA-RATCHET-T13 (2026-10-20) — a bateria dos blocos do Traccar não nomeia a gu |
| `P-TRC02-PORTAS-DE-LEITURA-SEM-CHAMADOR` | 11813 | BAIXA | sim | P-TRC02-PORTAS-DE-LEITURA-SEM-CHAMADOR (2026-10-20) — três portas de leitura da telemetr |
| `P-MIGRACOES-ANTERIORES-SEM-TRANSACAO-EXPLICITA` | 11820 | BAIXA | sim | P-MIGRACOES-ANTERIORES-SEM-TRANSACAO-EXPLICITA (2026-10-20) — migrações anteriores à 202 |
| `P-SAN3-20-DESVINCULAR-DEPOSITADO` | 11828 | BAIXA | sim | P-SAN3-20-DESVINCULAR-DEPOSITADO (2026-10-24) — cheque pago por outro meio não pode ser  |
| `P-SAN3-20-LEGADO-CHECK-SEM-CHEQUE` | 11847 | BAIXA | sim | P-SAN3-20-LEGADO-CHECK-SEM-CHEQUE (2026-10-24) — legado não permite reconciliar instrume |
| `P-SAN3-20-TELA-CHEQUES` | 11855 | — | sim | P-SAN3-20-TELA-CHEQUES (2026-10-24) — backend sem tela de cheque/pagamento — PRODUTO |
| `P-SAN3-20-ATALHO-PAY-CHEQUE-ID` | 11859 | BAIXA | sim | P-SAN3-20-ATALHO-PAY-CHEQUE-ID (2026-10-24) — não há atalho de vínculo e compensação — B |
| `P-SAN3-20-CHEQUE-LIST-TITLEID-SEM-TESTE` | 11871 | BAIXA | sim | P-SAN3-20-CHEQUE-LIST-TITLEID-SEM-TESTE (2026-10-24) — o `titleId` da lista de cheques n |
| `P-SAN3-12-FILA-PEDIDO-DESVINCULO` | 11893 | — | sim | P-SAN3-12-FILA-PEDIDO-DESVINCULO (2026-10-25) — pedido/aprovação do desvínculo não é per |
| `P-SAN3-12-PREFERENCIA-APARENCIA-NO-SERVIDOR` | 11897 | BAIXA | sim | P-SAN3-12-PREFERENCIA-APARENCIA-NO-SERVIDOR (2026-10-25) — a preferência de aparência vi |
| `P-SAN3-12-STATEPANEL-NA-BIBLIOTECA` | 11901 | BAIXA | sim | P-SAN3-12-STATEPANEL-NA-BIBLIOTECA (2026-10-25) — `StatePanel`/`StaleDataBanner` moram e |
| `P-SAN3-12-ESTORNO-DE-BAIXA-SEM-TELA` | 11904 | BAIXA | sim | P-SAN3-12-ESTORNO-DE-BAIXA-SEM-TELA (2026-10-25) — `/reverse` sem chamador na web — PROD |
| `P-SAN3-12-FILTRO-EXTRATO-POR-TITULO-E-MEIO` | 11907 | BAIXA | sim | P-SAN3-12-FILTRO-EXTRATO-POR-TITULO-E-MEIO (2026-10-25) — `GET /financial-entries` não f |
| `P-SAN3-12-PAGAMENTO-MISTO-CHEQUE` | 11914 | — | sim | P-SAN3-12-PAGAMENTO-MISTO-CHEQUE (2026-10-25) — cheque parcial + outro meio no mesmo tít |
| `P-SAN3-12-CAS-VERSION-COLUMN` | 11926 | BAIXA | sim | P-SAN3-12-CAS-VERSION-COLUMN (2026-10-25) — ABA residual do CAS por estado lógico — BAIX |
| `P-SAN3-12-RBAC-MATRIX-128-CONFLITO` | 11930 | BAIXA | sim | P-SAN3-12-RBAC-MATRIX-128-CONFLITO (2026-10-25) — a matriz dizia "sem permissão nova" pa |
| `P-SAN3-12-REASONS-SEM-CONTRATO` | 11934 | BAIXA | sim | P-SAN3-12-REASONS-SEM-CONTRATO (2026-10-25) — 26 `reason` financeiros pré-existentes sem |
| `P-SAN3-12-DRILL-PRISMA-SHIM-WINDOWS` | 11944 | BAIXA | sim | P-SAN3-12-DRILL-PRISMA-SHIM-WINDOWS (2026-10-25) — drills que chamam o shim bash de `nod |
| `P-DRILL-GENERICO-POR-PREFIXO` | 11949 | BAIXA | sim | P-DRILL-GENERICO-POR-PREFIXO (2026-10-25) — o guard de migração prova que o drill CITA a |
| `P-DB-TIMEZONE-UTC` | 11969 | BAIXA | sim | P-DB-TIMEZONE-UTC (2026-10-25) — exibição de updatedAt depende da TimeZone da sessão — B |
| `P-MOBILE-SYNC-SCREEN-RETRATO-VELHO` | 12067 | BAIXA | sim | P-MOBILE-SYNC-SCREEN-RETRATO-VELHO (2026-11-02) — "Minha versão"/"Versão do gestor" grav |
| `P-MOBILE-DISCARDED-FUTURES` | 12200 | BAIXA | sim | P-MOBILE-DISCARDED-FUTURES (2026-09-19) — 16 `Future`s descartadas em função síncrona ma |
| `P-MOBILE-LINHA-CONFLICT-NAO-LIMPA` | 12232 | BAIXA | sim | P-MOBILE-LINHA-CONFLICT-NAO-LIMPA (2026-10-25) — useServer muda só a ação; a linha fica  |
| `P-MOBILE-REPO-SESSAO-DEMO-DURANTE-RELOAD` | 12243 | BAIXA | sim | P-MOBILE-REPO-SESSAO-DEMO-DURANTE-RELOAD (2026-10-25) — o provider nasce com a sessão de |
| `P-MOBILE-FILA-LER-TUDO-GRAVAR-TUDO` | 12253 | BAIXA | sim | P-MOBILE-FILA-LER-TUDO-GRAVAR-TUDO (2026-10-25) — enqueue/update da fila sobrescrevem a  |
| `P-WO-STATUS-VOCABULARIO-APP-BACKEND` | 12261 | BAIXA | sim | P-WO-STATUS-VOCABULARIO-APP-BACKEND (2026-10-25) — approved só no app; rejected terminal |
| `P-WO-LIST-SCOPE-WEB-TECNICO` | 12272 | BAIXA | sim | P-WO-LIST-SCOPE-WEB-TECNICO (2026-10-25) — confirmar que nenhuma tela web com sessão de  |
| `P-MOBILE-ORFAOS-POS-PURGA` | 12286 | BAIXA | sim | P-MOBILE-ORFAOS-POS-PURGA (2026-10-25) — ação e material órfãos da OS que saiu do aparel |
| `P-TENANT-SETTING-AUDIT-SEM-VALOR` | 12305 | BAIXA | sim | P-TENANT-SETTING-AUDIT-SEM-VALOR (2026-10-26) — `tenant_setting.upserted` não diz o valo |
| `P-RBAC-MIGRATION-PARITY-ESTATICA` | 12311 | BAIXA | sim | P-RBAC-MIGRATION-PARITY-ESTATICA (2026-10-26) — a guarda estática não acusa migração que |
| `P-FINANCIAL-SUMMARY-SEM-SEGUNDA-ORGANIZACAO` | 12316 | BAIXA | sim | P-FINANCIAL-SUMMARY-SEM-SEGUNDA-ORGANIZACAO (2026-10-26) — nenhum teste do resumo financ |
| `P-GUARD-MIGRACAO-CONTROLES-SEM-CASO` | 12329 | BAIXA | sim | P-GUARD-MIGRACAO-CONTROLES-SEM-CASO (2026-10-26) — controles transacionais sem caso de r |
| `P-SAN3-12A-RUNBOOK-REAPLICAR-MIGRACAO` | 12340 | BAIXA | sim | P-SAN3-12A-RUNBOOK-REAPLICAR-MIGRACAO (2026-10-26) — falta reaplicação após rollback man |
| `P-CHK-COMPONENTES-EMPATE-ORDER-INDEX` | 12358 | BAIXA | sim | P-CHK-COMPONENTES-EMPATE-ORDER-INDEX (2026-10-26) — componentes de checklist com o mesmo |
| `P-FINANCE-FRONT-SOMA-DINHEIRO-PRE-EXISTENTE` | 12371 | BAIXA | **a atribuir** | P-FINANCE-FRONT-SOMA-DINHEIRO-PRE-EXISTENTE (2026-10-26) — 8 somas de dinheiro/contagem  |
| `P-SAN3-12B-MENU-ABAS-FORA-DO-GOVERNO` | 12379 | BAIXA | sim | P-SAN3-12B-MENU-ABAS-FORA-DO-GOVERNO (2026-10-26) — os itens Cobranças/Pagamentos do men |
| `P-WEB-GUARDA-ROTA-TEXTO-SEM-ACENTO` | 12389 | BAIXA | sim | P-WEB-GUARDA-ROTA-TEXTO-SEM-ACENTO (2026-10-27) — "Acesso nao autorizado" sem acento no  |
| `P-SAN3-12-CE4-BRACO1-NA-CI` | 12399 | BAIXA | sim | P-SAN3-12-CE4-BRACO1-NA-CI (2026-10-27) — o CE-4 `-db` do 12b roda na CI só no braço 2 ( |
| `P-SAN3-12C-CONTA-SEM-AGENCIA-NUMERO` | 12429 | BAIXA | sim | P-SAN3-12C-CONTA-SEM-AGENCIA-NUMERO (2026-10-28) — a referência mostra agência/número qu |
| `P-SAN3-12C-CHEQUE-FILTRO-INVERSO` | 12435 | BAIXA | sim | P-SAN3-12C-CHEQUE-FILTRO-INVERSO (2026-10-28) — a referência sugere títulos cobertos por |
| `P-SAN3-12C-KPI-MARCO-473` | 12441 | BAIXA | sim | P-SAN3-12C-KPI-MARCO-473 (2026-10-28) — o marco de KPI aguarda o merge e o porteiro do 1 |
| `P-SAN3-12C-RESSALVAS-UM-TIPO-POR-VEZ` | 12446 | BAIXA | sim | P-SAN3-12C-RESSALVAS-UM-TIPO-POR-VEZ (2026-10-30) — a referência mistura as duas ressalv |
| `P-SAN3-12C-CONFERENCIA-ROTULO-DO-FORM` | 12452 | BAIXA | sim | P-SAN3-12C-CONFERENCIA-ROTULO-DO-FORM (2026-10-30) — a referência diz "Conciliar e abrir |
| `P-SAN3-12C-CABECALHO-A-24PX` | 12458 | BAIXA | sim | P-SAN3-12C-CABECALHO-A-24PX (2026-10-30) — o cabeçalho da aparência A continua com 24 px |
| `P-C2R-01-ROLE-PERMS-NO-ROTEIRO` | 12462 | BAIXA | sim | P-C2R-01-ROLE-PERMS-NO-ROTEIRO (2026-10-29) — o roteiro da C2 não registra a geração de  |
| `P-AVREAL-PRAZO-SOMA` | 12503 | BAIXA | sim | P-AVREAL-PRAZO-SOMA (2026-10-31) — prazo de varredura não desconta a fase de conexão / ` |
| `P-AVREAL-VERSION-FUTURO` | 12509 | BAIXA | sim | P-AVREAL-VERSION-FUTURO (2026-10-31) — data de `VERSION` no futuro ou regressão de relóg |
| `P-AVREAL-SEGUNDA-RESPOSTA` | 12515 | BAIXA | sim | P-AVREAL-SEGUNDA-RESPOSTA (2026-10-31) — segunda resposta em pacote TCP separado após o  |
| `P-AVREAL-ROTAS-ROTULO` | 12521 | BAIXA | sim | P-AVREAL-ROTAS-ROTULO (2026-10-31) — `tests/avreal-routes.test.ts` chama `verifyUploadCo |
| `P-COBRANCA-P2-VALORES-DOS-PLANOS` | 12541 | — | sim | P-COBRANCA-P2-VALORES-DOS-PLANOS (2026-10-31) — valores dos 4 planos e dos 2 de rastream |
| `P-COBRANCA-P3-DADOS-FISCAIS-DO-EMISSOR` | 12547 | — | sim | P-COBRANCA-P3-DADOS-FISCAIS-DO-EMISSOR (2026-10-31) — regime, município, enquadramento e |
| `P-ARNES-DB-CATALOG-SWEEP-INTERMITENTE` | 12579 | BAIXA | sim | P-ARNES-DB-CATALOG-SWEEP-INTERMITENTE (2026-11-02) — sweep de órfã velha falhou 1 em 5 r |
| `P-ARNES-TRACCAR-TEMPO-SOB-CARGA` | 12585 | BAIXA | sim | P-ARNES-TRACCAR-TEMPO-SOB-CARGA (2026-11-02) — teste de ingestão divide 400 ms com a máq |
| `P-ORQUESTRACAO-TETO-DOCKER-RYZENCASA` | 12591 | BAIXA | sim | P-ORQUESTRACAO-TETO-DOCKER-RYZENCASA (2026-11-02) — três suítes Linux paralelas morreram |
| `P-MOBILE-BANNER-PROMETE-SINCRONIZAR` | 12597 | BAIXA | sim | P-MOBILE-BANNER-PROMETE-SINCRONIZAR (2026-11-02) — banner offline promete sincronizar "a |
| `P-SAN3-03-IMPORT-ID-EM-COLUNA` | 12609 | BAIXA | sim | P-SAN3-03-IMPORT-ID-EM-COLUNA (2026-11-02) — o import da run mora em `metadata.importId` |
| `P-TK11H-BARREIRA-FASE` | 12616 | BAIXA | sim | P-TK11H-BARREIRA-FASE (2026-11-03) — a barreira concorrente do T-K11h não identifica a f |
| `P-PATIOS-VAGAS-DOSSIE-3-APARENCIAS` | 12650 | — | sim | P-PATIOS-VAGAS-DOSSIE-3-APARENCIAS (2026-11-02) — vagas e dossiê ainda usam o visual ant |
| `P-SAN303-HOMOGLIFO-NOME` | 12681 | BAIXA | sim | P-SAN303-HOMOGLIFO-NOME (2026-11-03) — letra de outro alfabeto no nome da organização de |
| `P-SAN303-TESTE-TAG-INVISIVEL` | 12689 | BAIXA | sim | P-SAN303-TESTE-TAG-INVISIVEL (2026-11-03) — nenhum teste cobre tag com caractere invisív |
| `P-SAN3-21-PERFIL-LOGISTICO` | 12697 | BAIXA | sim | P-SAN3-21-PERFIL-LOGISTICO (2026-11-03) — o nome de perfil "Operador Logistico" segue se |
| `P-FRONT-SMOKE-ACOES-DESPACHO-VACUO` | 12716 | BAIXA | sim | P-FRONT-SMOKE-ACOES-DESPACHO-VACUO (2026-11-03) — a asserção `doesNotMatch(/Acoes do des |
| `P-MOBILE-TITULOS-SEM-ACENTO` | 12723 | BAIXA | sim | P-MOBILE-TITULOS-SEM-ACENTO (2026-11-03) — títulos do app sem acento (`Aprovacoes`, `Dia |
| `P-MOBILE-ROTULO-PAPEIS-FORA-DO-MAPA` | 12746 | BAIXA | sim | P-MOBILE-ROTULO-PAPEIS-FORA-DO-MAPA (2026-11-03) — `super_admin`, `technician` e `viewer |
| `P-MOBILE-IOS-CFBUNDLENAME-17` | 12752 | BAIXA | sim | P-MOBILE-IOS-CFBUNDLENAME-17 (2026-11-03) — `CFBundleName` "ERP Techsolutions" tem 17 ca |
| `P-DEMOFIX-TESTE-REQUISITO-TOGGLE` | 12758 | BAIXA | sim | P-DEMOFIX-TESTE-REQUISITO-TOGGLE (2026-11-03) — o toggle de requisito da liberação não t |
| `P-DESPACHOS-UUID-OPERADOR` | 12764 | BAIXA | sim | P-DESPACHOS-UUID-OPERADOR (2026-11-03) — a linha de Despachos mostra o UUID do operador  |
| `P-PATIO-MINIMAPA-SEM-CARREGANDO` | 12776 | BAIXA | sim | P-PATIO-MINIMAPA-SEM-CARREGANDO (2026-11-03) — minimapa tem skeleton `aria-hidden`, sem  |
| `P-PATIO-DOSSIE-SEM-VAGA-PISCA` | 12782 | BAIXA | sim | P-PATIO-DOSSIE-SEM-VAGA-PISCA (2026-11-03) — dossiê mostra "Sem vaga alocada" antes do p |
| `P-PATIO-REC01-TDOM28-DB-CONTRAPROVA` | 12812 | BAIXA | sim | P-PATIO-REC01-TDOM28-DB-CONTRAPROVA (2026-11-03) — vermelho DB do T-DOM-28 cai por `rele |
| `P-PATIO-REC01-CANARIO-SUPERUSUARIO` | 12818 | BAIXA | sim | P-PATIO-REC01-CANARIO-SUPERUSUARIO (2026-11-03) — canário usa executor falso, não linha  |
| `P-PATIO-BODY-PARSER-ANTES-DO-PORTAO` | 12824 | BAIXA | sim | P-PATIO-BODY-PARSER-ANTES-DO-PORTAO (2026-11-03) — parser global lê JSON malformado ante |
| `P-OS-VISTORIA-NO-DETALHE` | 12830 | BAIXA | sim | P-OS-VISTORIA-NO-DETALHE (2026-11-03) — vistoria no detalhe da OS não chegou à `main` —  |
| `P-OS-DESPACHO-NOME-E-LINHA-DO-TEMPO` | 12836 | BAIXA | sim | P-OS-DESPACHO-NOME-E-LINHA-DO-TEMPO (2026-11-03) — nome do técnico e horários do despach |
| `P-KPI-FRESCOR-BORDAS-ANCORA` | 12842 | BAIXA | sim | P-KPI-FRESCOR-BORDAS-ANCORA (2026-11-03) — bordas do guard de frescor ainda têm mutantes |
| `P-ASS-NOTA-PDF-CLIENTE` | 12921 | BAIXA | sim | P-ASS-NOTA-PDF-CLIENTE (2026-11-14) — não existe rota do PDF da nota fiscal para o clien |
| `P-ASS-E2E-COMENTARIO-PAYURL` | 12927 | BAIXA | sim | P-ASS-E2E-COMENTARIO-PAYURL (2026-11-14) — o comentário do e2e diz que a rota do cliente |
| `P-PALETA-SEM-MAPA-DE-PERMISSAO` | 12941 | BAIXA | sim | P-PALETA-SEM-MAPA-DE-PERMISSAO (2026-11-14) — a paleta de comandos não aplica os caminho |
| `P-NAV-TENANT-BILLING-STATUS` | 12949 | BAIXA | sim | P-NAV-TENANT-BILLING-STATUS (2026-11-14) — o item "Minha assinatura" do registro de nave |
| `P-PAGE-HEADING-ROW-GRADE` | 12956 | BAIXA | sim | P-PAGE-HEADING-ROW-GRADE (2026-11-15) — o cabeçalho `.page-heading--row` vira grade e as |
| `P-API-ENVELOPES-IRREGULARES` | 13105 | BAIXA | sim | P-API-ENVELOPES-IRREGULARES (2026-11-04) — listas sem `data` e `tenant_id` no topo da re |
| `P-SAN3-10B-BATERIA-B8-FORMATOS` | 13120 | BAIXA | sim | P-SAN3-10B-BATERIA-B8-FORMATOS (2026-11-04) — a bateria B8 não pega três formatos de lin |
| `P-SAN3-10B-OP8-PASSO6` | 13126 | BAIXA | sim | P-SAN3-10B-OP8-PASSO6 (2026-11-04) — o passo 6 da Op-8 não foi medido — BAIXA |
| `P-KPI-PAINEL-EXPLICA-DENOMINADOR` | 13132 | BAIXA | sim | P-KPI-PAINEL-EXPLICA-DENOMINADOR (2026-11-04) — o painel não explica que a vendável caiu |
| `P-ASS02-WRITER-MODULES-FORA-DO-REPOSITORIO` | 13145 | BAIXA | sim | P-ASS02-WRITER-MODULES-FORA-DO-REPOSITORIO (2026-11-05) — escrita de `tenants.modules` e |
| `P-SAN3-05-ETIQUETA-UNICA-POR-ROTA` | 13151 | BAIXA | sim | P-SAN3-05-ETIQUETA-UNICA-POR-ROTA (2026-11-05) — a taxonomia de etiquetas aceita uma só  |
| `P-ASS03-CANARIO-LIMIT1` | 13164 | BAIXA | sim | P-ASS03-CANARIO-LIMIT1 (2026-11-06) — o canário `LIMIT 1` só pega bypass por acaso — BAI |
| `P-ASS03-METODO-RATEIO-FALLBACK` | 13176 | BAIXA | sim | P-ASS03-METODO-RATEIO-FALLBACK (2026-11-06) — sem medição, o rateio do banco grava `stor |
| `P-ASS03-PD-SWEEP-CATALOGO` | 13183 | BAIXA | sim | P-ASS03-PD-SWEEP-CATALOGO (2026-11-06) — `(PD) sweep` vermelho só no head, por concorrên |
| `P-ASS-SPLIT-MARGEM-CONTRATO` | 13195 | — | sim | P-ASS-SPLIT-MARGEM-CONTRATO (2026-11-06) — redação do contrato e nota sobre a tarifa do  |
| `P-ASS04-CREDITO-EXCEDENTE` | 13201 | BAIXA | sim | P-ASS04-CREDITO-EXCEDENTE (2026-11-06) — crédito aplicado maior que o total do mês fica  |
| `P-ASS04-VERSAO-APOS-ASSINATURA-MUDADA` | 13207 | BAIXA | sim | P-ASS04-VERSAO-APOS-ASSINATURA-MUDADA (2026-11-06) — refechamento com a assinatura mudad |
| `P-ASS04-REFUND-CREDITO-OUTBOX` | 13213 | BAIXA | sim | P-ASS04-REFUND-CREDITO-OUTBOX (2026-11-06) — o reembolso de crédito ainda não existe: só |
| `P-ASS06-COBRANCA-CRIADA-SEM-ID` | 13237 | BAIXA | sim | P-ASS06-COBRANCA-CRIADA-SEM-ID (2026-11-08) — no PIX e no boleto, a cobrança pode ficar  |
| `P-CI-FLUTTER-LIBSQLITE3-FLAKY` | 13243 | BAIXA | sim | P-CI-FLUTTER-LIBSQLITE3-FLAKY (2026-11-09) — o job `flutter` do CI falha intermitente po |
| `P-CI-FINANCIAL-TITLE-CAS-FLAKY` | 13249 | BAIXA | sim | P-CI-FINANCIAL-TITLE-CAS-FLAKY (2026-11-09) — o `financial-title-status-cas-db` (barreir |
| `P-ASS07-FOCUS-GET-MUNICIPAL` | 13262 | BAIXA | sim | P-ASS07-FOCUS-GET-MUNICIPAL (2026-11-09) — `getInvoice`/`cancel` exercidos só na rota Na |
| `P-ASS07-ALREADY-ISSUED-REGEX` | 13268 | BAIXA | sim | P-ASS07-ALREADY-ISSUED-REGEX (2026-11-09) — `already_issued` depende de regex sobre a me |
| `P-ASS07-CERT-REDACAO` | 13274 | BAIXA | sim | P-ASS07-CERT-REDACAO (2026-11-09) — `sanitizedErrorMessage` redige o certificado como JS |
| `P-REFINO-INVENTARIO-SEM-GUARDA` | 13280 | BAIXA | sim | P-REFINO-INVENTARIO-SEM-GUARDA (2026-11-09) — o inventário de fluxos gerado não tem guar |
| `P-DESPESA-ITEM-CORRIDA-SUBMIT` | 13313 | — | sim | P-DESPESA-ITEM-CORRIDA-SUBMIT (2026-11-10) — um item pode entrar num relatório recém-sub |
| `P-MOBILE-RECIBO-409-POR-MOTIVO` | 13321 | BAIXA | sim | P-MOBILE-RECIBO-409-POR-MOTIVO (2026-11-10) — o app trata todo 409 do comprovante como ` |
| `P-PROCESSO-SONDAS-ANTES-DO-WORKTREE` | 13343 | BAIXA | sim | P-PROCESSO-SONDAS-ANTES-DO-WORKTREE (2026-11-10) — o mandato de cadeira não manda guarda |
| `P-ASS08-INDICE-UMA-VIVA` | 13433 | BAIXA | sim | P-ASS08-INDICE-UMA-VIVA (2026-11-10) — índice parcial "uma `charge_create` viva por demo |
| `P-J522-C3B-01-DOIS-HUNKS` | 13469 | BAIXA | sim | P-J522-C3B-01-DOIS-HUNKS (2026-11-10) — `C3B-01`: dois hunks onde o §5 do plano do segun |
| `P-LOGIN-WEB-TERMO-TENANT` | 13491 | BAIXA | sim | P-LOGIN-WEB-TERMO-TENANT (2026-11-10) — login web ainda expõe termo técnico de organizaç |
| `P-USERS-SEG-ORDEM-DE-IMPLANTACAO` | 13540 | BAIXA | sim | P-USERS-SEG-ORDEM-DE-IMPLANTACAO (2026-11-11) — o deploy que contém o #527 vai na ordem  |
| `P-SAN3-08-APPROVE-BACKEND-SO-CAMELCASE` | 13546 | BAIXA | sim | P-SAN3-08-APPROVE-BACKEND-SO-CAMELCASE (2026-11-11) — o approve do orçamento só lê camel |
| `P-SAN3-08-CATALOGO-PLATFORM-ADMIN-APROVA` | 13579 | BAIXA | sim | P-SAN3-08-CATALOGO-PLATFORM-ADMIN-APROVA (2026-11-11) — o `platform_admin` cria e aprova |
| `P-CHECKIN-NUMERO-DE-SERIE` | 13591 | BAIXA | sim | P-CHECKIN-NUMERO-DE-SERIE (2026-11-11) — OS de prestador sem referência de check-in (o a |
| `P-CHECKIN-PLACA-ESTRANGEIRA` | 13609 | BAIXA | sim | P-CHECKIN-PLACA-ESTRANGEIRA (2026-11-11) — placa estrangeira não serve de referência do  |
| `P-REV533-01-DIALOGO-APROVAR-LIGACAO-SEM-TESTE` | 13699 | BAIXA | sim | P-REV533-01-DIALOGO-APROVAR-LIGACAO-SEM-TESTE (2026-11-11) — os desfechos 403, 409 e 404 |
| `P-REV533-02-DIARIO-E-INDICE-FORA-DO-PERMITIDO` | 13706 | BAIXA | sim | P-REV533-02-DIARIO-E-INDICE-FORA-DO-PERMITIDO (2026-11-11) — o diário do dev e o índice  |
| `P-PORT533-04-DONOS-DAS-P-SAN3-08` | 13713 | BAIXA | sim | P-PORT533-04-DONOS-DAS-P-SAN3-08 (2026-11-11) — 5 das 6 pendências do #533 têm dono gené |
| `P-V533-01-409-TITULO-ACAO-CONCLUIDA` | 13719 | BAIXA | sim | P-V533-01-409-TITULO-ACAO-CONCLUIDA (2026-11-11) — o 409 "já aprovado" aparece com o tít |
| `P-V533-02-AVISO-FORA-DA-VISTA` | 13726 | BAIXA | sim | P-V533-02-AVISO-FORA-DA-VISTA (2026-11-11) — a mensagem do desfecho do "Aprovar orçament |
| `P-V533-P3-MODAL-TECLADO` | 13740 | BAIXA | sim | P-V533-P3-MODAL-TECLADO (2026-11-11) — o `Modal` da biblioteca tem quatro faltas de tecl |
| `P-V533-P4-NOVO-ORCAMENTO-ERRO-E-CORTE` | 13747 | BAIXA | sim | P-V533-P4-NOVO-ORCAMENTO-ERRO-E-CORTE (2026-11-11) — o "Novo orçamento" mostra o erro no |
| `P-V533-P5-ORCAMENTOS-RESIDUO-E-UUID` | 13754 | BAIXA | sim | P-V533-P5-ORCAMENTOS-RESIDUO-E-UUID (2026-11-11) — resíduo de teste e fragmento de UUID  |
| `P-V533-P6-QUOTETAB-TERMO-BACKEND` | 13761 | BAIXA | sim | P-V533-P6-QUOTETAB-TERMO-BACKEND (2026-11-11) — a aba Orçamento da OS diz "O total vem d |
| `P-CONF527B-N01-DIARIOS-DE-TELA-FORA-DO-PERMITIDO` | 13767 | BAIXA | sim | P-CONF527B-N01-DIARIOS-DE-TELA-FORA-DO-PERMITIDO (2026-11-11) — os diários dos devs de t |
| `P-CONF527B-N02-USUARIOS-DB-403-SOB-PRISMA` | 13774 | BAIXA | sim | P-CONF527B-N02-USUARIOS-DB-403-SOB-PRISMA (2026-11-11) — `users-acesso-seg-usuarios-db`  |
| `P-C527T-01-401-MOTIVO-DESCONHECIDO-WEB-X-APP` | 13781 | BAIXA | sim | P-C527T-01-401-MOTIVO-DESCONHECIDO-WEB-X-APP (2026-11-11) — web e app tratam de forma di |
| `P-USERS-SEG-TELA-EMAIL-NEGRITO` | 13788 | BAIXA | sim | P-USERS-SEG-TELA-EMAIL-NEGRITO (2026-11-11) — na troca de senha, o e-mail da sessão sai  |
| `P-P527-ARNES-PAPEL-GLOBAL` | 13794 | BAIXA | sim | P-P527-ARNES-PAPEL-GLOBAL (2026-11-11) — os testes `-db` do #527 criam e apagam papéis g |
| `P-SAN3-07-SENTINELA-SEM-GUARDA` | 13835 | BAIXA | sim | P-SAN3-07-SENTINELA-SEM-GUARDA (2026-11-11) — o P3 do `B-SAN3-07` passa em vazio se o se |
| `P-J535-C3-02-ITEM47-STATUS-X-RESIDUO` | 13843 | BAIXA | sim | P-J535-C3-02-ITEM47-STATUS-X-RESIDUO (2026-11-11) — a pendência do item 47 está FECHADA  |
| `P-SAN3-05-LISTA-SEM-ALLOCATION-RUNS` | 13850 | BAIXA | sim | P-SAN3-05-LISTA-SEM-ALLOCATION-RUNS (2026-11-11) — a lista fechada do `san3-05` não decl |
| `P-ALLOC-MANUAL-INICIO-INCLUSIVO` | 13858 | BAIXA | sim | P-ALLOC-MANUAL-INICIO-INCLUSIVO (2026-11-11) — no rateio manual, o lado do início contin |
| `P-AWS-CUR-DUBLE-SOBREPOSICAO` | 13866 | BAIXA | sim | P-AWS-CUR-DUBLE-SOBREPOSICAO (2026-11-11) — o dublê em memória do resumo de custo filtra |
| `P-CHECKIN-CAMPO-REESCREVE-PLACA-NAO-RECONHECIDA` | 13907 | BAIXA | sim | P-CHECKIN-CAMPO-REESCREVE-PLACA-NAO-RECONHECIDA (2026-11-11) — o técnico ainda apaga ou  |
| `P-CHECKIN-MARCA-DA-BASE-SO-NO-TEXTO` | 13914 | BAIXA | sim | P-CHECKIN-MARCA-DA-BASE-SO-NO-TEXTO (2026-11-11) — a marca "registrada pela base" vive n |
| `P-SAN3-07-SEED-USERS-LEGADO` | 13943 | BAIXA | sim | P-SAN3-07-SEED-USERS-LEGADO (2026-11-11) — o `seed-users.ts` ainda cria os 5 papéis lega |
| `P-SAN3-07-SEED-FORA-DO-TYPECHECK` | 13950 | BAIXA | sim | P-SAN3-07-SEED-FORA-DO-TYPECHECK (2026-11-11) — `npm run check` não compila `prisma/seed |
| `P-ASS09A-RUN-PRESA-EM-PROCESSING` | 13965 | BAIXA | sim | P-ASS09A-RUN-PRESA-EM-PROCESSING (2026-11-11) — a run automática reivindicada fica em `p |
| `P-ASS09A-BORDA-MICROSSEGUNDO` | 13981 | BAIXA | sim | P-ASS09A-BORDA-MICROSSEGUNDO (2026-11-11) — a base de ações da janela [início, fim − 1 m |
| `P-ASS09A-REDE-TRANSFERENCIA` | 13989 | BAIXA | sim | P-ASS09A-REDE-TRANSFERENCIA (2026-11-11) — "rede" na P8 alcança AWSDataTransfer e Amazon |
| `P-ASS09A-EMPATE-MESMO-MS` | 13997 | BAIXA | sim | P-ASS09A-EMPATE-MESMO-MS (2026-11-12) — duas CUR do mesmo mês concluídas no mesmo miliss |
| `P-ALLOC-RUN-STARTED-AT-NULO` | 14005 | BAIXA | sim | P-ALLOC-RUN-STARTED-AT-NULO (2026-11-11) — no Postgres, a run de rateio concluída fica c |
| `P-SESSOES-TEXTO-15MIN` | 14020 | BAIXA | sim | P-SESSOES-TEXTO-15MIN (2026-11-11) — a tela de Sessões ainda diz "em até ~15 minutos" —  |
| `P-SSE-SEGUE-APOS-VENCER-TOKEN` | 14026 | BAIXA | sim | P-SSE-SEGUE-APOS-VENCER-TOKEN (2026-11-11) — o stream do mapa ao vivo não fecha quando o |
| `P-SID-OBRIGATORIO` | 14032 | BAIXA | sim | P-SID-OBRIGATORIO (2026-11-11) — o token sem `sid` ainda é aceito pela via de status — B |
| `P-CI-LISTA-CURADA-USERS-SEG-DB` | 14039 | BAIXA | sim | P-CI-LISTA-CURADA-USERS-SEG-DB (2026-11-11) — as suítes `-db` de usuários e da sessão vi |
| `P-O6R-B12-PORTAL-MEMORIA` | 14087 | BAIXA | sim | P-O6R-B12-PORTAL-MEMORIA (2026-11-11) — processo legado em memória conserva fallback viv |
| `P-B-O6R-12-DRILL-RESIDUO-SEM-VARREDURA` | 14098 | BAIXA | sim | P-B-O6R-12-DRILL-RESIDUO-SEM-VARREDURA (2026-11-11) — o drill do B-O6R-12 deixa bases e  |
| `P-SAN3-23-A7-UMA-ORDEM-DE-COMMIT` | 14121 | BAIXA | sim | P-SAN3-23-A7-UMA-ORDEM-DE-COMMIT (2026-11-11) — a A7 (regressão sem barreira) só produz  |
| `P-SAN3-23-503-FORA-DO-CONTRATO` | 14132 | BAIXA | sim | P-SAN3-23-503-FORA-DO-CONTRATO (2026-11-11) — os 2 códigos 503 novos do B-SAN3-23 não es |
| `P-SAN3-14-COLETA-OFFLINE-SEM-EXECUCAO` | 14193 | BAIXA | sim | P-SAN3-14-COLETA-OFFLINE-SEM-EXECUCAO (2026-11-11) — a coleta aberta sem sinal numa OS s |
| `P-SAN3-14-COMPARACAO-MODELOS-DIFERENTES` | 14207 | BAIXA | sim | P-SAN3-14-COMPARACAO-MODELOS-DIFERENTES (2026-11-11) — a comparação coleta × entrega não |
| `P-SAN3-14-ENTREGA-ORFA-EM-OS-CANCELADA` | 14213 | BAIXA | sim | P-SAN3-14-ENTREGA-ORFA-EM-OS-CANCELADA (2026-11-11) — a vistoria de entrega de OS cancel |
| `P-SAN3-14-D2-CONCLUSAO-DO-PRESTADOR` | 14219 | BAIXA | sim | P-SAN3-14-D2-CONCLUSAO-DO-PRESTADOR (2026-11-11) — a tela de conclusão do prestador recu |
| `P-SAN3-15-QTD-FRACIONADA` | 14225 | BAIXA | sim | P-SAN3-15-QTD-FRACIONADA (2026-11-11) — a seleção de peça no app é em inteiros: "2,5 m"  |
| `P-SAN3-15-CUSTODIA-VIATURA` | 14232 | BAIXA | sim | P-SAN3-15-CUSTODIA-VIATURA (2026-11-11) — a custódia de viatura não se resolve pelo ator |
| `P-SAN3-15-INDICE-CUSTODIA-POR-PERFIL` | 14255 | BAIXA | sim | P-SAN3-15-INDICE-CUSTODIA-POR-PERFIL (2026-11-11) — o estoque do técnico percorre a fati |
| `P-APP-FORMAT-BSAN313` | 14261 | BAIXA | sim | P-APP-FORMAT-BSAN313 (2026-11-12) — teste do B-SAN3-13 diverge do `dart format` na main  |
| `P-SAN3-18-PORTAL-SEM-GATE` | 14285 | BAIXA | sim | P-SAN3-18-PORTAL-SEM-GATE (2026-11-11) — os portais do proprietário e da autoridade fica |
| `P-SAN3-18-TRACCAR-SEM-GATE` | 14291 | BAIXA | sim | P-SAN3-18-TRACCAR-SEM-GATE (2026-11-11) — a ingestão do Traccar fica fora do gate de mód |
| `P-SAN3-18-JOBS-SEM-GATE` | 14297 | BAIXA | sim | P-SAN3-18-JOBS-SEM-GATE (2026-11-11) — os jobs de fundo não olham os módulos da organiza |
| `P-SAN3-18-LOTE-EVIDENCIA-QUALQUER-DE` | 14309 | BAIXA | sim | P-SAN3-18-LOTE-EVIDENCIA-QUALQUER-DE (2026-11-11) — o lote de evidências aceita ação de  |
| `P-SAN3-18-BOTAO-ALERTAS-FROTA` | 14315 | BAIXA | sim | P-SAN3-18-BOTAO-ALERTAS-FROTA (2026-11-11) — a Central de Notificações chama o disparo d |
| `P-SAN3-18-ANEXO-GENERICO-SEM-MODULO` | 14327 | BAIXA | sim | P-SAN3-18-ANEXO-GENERICO-SEM-MODULO (2026-11-11) — `/attachments` é núcleo e serve entid |
| `P-SAN3-18-DB-FORA-DA-LISTA-CURADA` | 14354 | BAIXA | sim | P-SAN3-18-DB-FORA-DA-LISTA-CURADA (2026-11-11) — a suíte `san3-18-provision-modules-db`  |
| `P-MOBILE-APPROVAL-REQUEST-REST-404` | 14386 | BAIXA | sim | P-MOBILE-APPROVAL-REQUEST-REST-404 (2026-09-18) — `createApprovalRequest` REST do app po |
| `P-MOBILE-OS-UNICA-SEM-ORGANIZACAO` | 14520 | BAIXA | sim | P-MOBILE-OS-UNICA-SEM-ORGANIZACAO (2026-11-11) — os 3 métodos de OS única do app devolve |
| `P-MOBILE-REJECTED-DOIS-SENTIDOS` | 14527 | BAIXA | sim | P-MOBILE-REJECTED-DOIS-SENTIDOS (2026-11-11) — `rejected` quer dizer "aprovação negada"  |
| `P-11D-APP-VIATURA-EQUIPE-NAO-LIDAS` | 14534 | BAIXA | sim | P-11D-APP-VIATURA-EQUIPE-NAO-LIDAS (2026-11-11) — o app não lê viatura/equipe que o back |
| `P-AMBIENTE-DART-LOCAL-DIVERGE` | 14549 | BAIXA | sim | P-AMBIENTE-DART-LOCAL-DIVERGE (2026-11-11) — `dart format` local diverge só no `bsan313` |
| `P-B-O6R-09-ESCRITORES-FORA-DE-SRC` | 14569 | BAIXA | sim | P-B-O6R-09-ESCRITORES-FORA-DE-SRC (2026-11-11) — escritores de despacho fora de `src/` g |
| `P-B-O6R-09-NEXTCODE-CORRIDA` | 14581 | BAIXA | sim | P-B-O6R-09-NEXTCODE-CORRIDA (2026-11-11) — duas criações simultâneas na mesma organizaçã |
| `P-B-O6R-09-STATUS-APROVA-SEM-OS` | 14587 | BAIXA | sim | P-B-O6R-09-STATUS-APROVA-SEM-OS (2026-11-11) — o orçamento pela rota de status — BAIXA ( |
| `P-B-O6R-09-PAINEL-STATUS-SEM-ERRO` | 14593 | BAIXA | sim | P-B-O6R-09-PAINEL-STATUS-SEM-ERRO (2026-11-11) — o painel "Alterar status" não mostra er |
| `P-B-O6R-09-WEB-LE-WORKORDERID-DO-409` | 14599 | BAIXA | sim | P-B-O6R-09-WEB-LE-WORKORDERID-DO-409 (2026-11-11) — a web não lê o `details.workOrderId` |
| `P-B-O6R-09-REATRIBUICAO-MESMA-PESSOA-AUDITA` | 14618 | BAIXA | sim | P-B-O6R-09-REATRIBUICAO-MESMA-PESSOA-AUDITA (2026-11-11) — a reatribuição à mesma pessoa |
| `P-PG-BARRIER-EXIGE-BLOQUEADOR` | 14657 | BAIXA | sim | P-PG-BARRIER-EXIGE-BLOQUEADOR (2026-11-11) — a barreira de `tests/helpers/pg-barrier.ts` |
| `P-B-O6R-09-TEARDOWN-5S-SOB-CARGA` | 14663 | BAIXA | sim | P-B-O6R-09-TEARDOWN-5S-SOB-CARGA (2026-11-11) — a transação de limpeza das suítes `-db`  |
| `P-USERS-SEG-DEMO-TRACCAR-SEM-PROVA` | 14669 | BAIXA | sim | P-USERS-SEG-DEMO-TRACCAR-SEM-PROVA (2026-11-12) — o demo do Traccar pede token por login |
| `P-WEB-MAPA-STREAM-RECONECTA-TOKEN-MORTO` | 14675 | BAIXA | sim | P-WEB-MAPA-STREAM-RECONECTA-TOKEN-MORTO (2026-11-12) — com a sessão encerrada, o mapa we |
| `P-DB-FUSO-TESTES-DIRETOS` | 14691 | BAIXA | sim | P-DB-FUSO-TESTES-DIRETOS (2026-11-13) — os 156 arquivos de teste com `new PrismaPg(` dir |
| `P-DB-FUSO-SUITES` | 14698 | BAIXA | sim | P-DB-FUSO-SUITES (2026-11-13) — linha `SUITES=` no job `backend-postgres` para o teste ` |
| `P-DB-FUSO-SCRIPTS-SEM-TRAVA` | 14710 | BAIXA | sim | P-DB-FUSO-SCRIPTS-SEM-TRAVA (2026-11-13) — seeds e scripts de operação dependem só da fá |
| `P-554-TRES-DB-FORA-DA-LISTA-CURADA` | 14731 | BAIXA | sim | P-554-TRES-DB-FORA-DA-LISTA-CURADA (2026-11-13) — os 3 testes migrados na E3.1 rodam só  |
| `P-DRILL-F2-SEM-TESTE-PERMANENTE` | 14763 | BAIXA | sim | P-DRILL-F2-SEM-TESTE-PERMANENTE (2026-11-14) — a F2 do drill (cliente fechado quando a p |
| `P-REG-CONF542-01` | 14778 | BAIXA | sim | P-REG-CONF542-01 (2026-11-12) — o erro do parser de CUR diz "data row N" (a linha de dad |
| `P-534-SONDAS-C1-FORA-DO-REPO` | 14786 | BAIXA | sim | P-534-SONDAS-C1-FORA-DO-REPO (2026-11-12) — as sondas da C1 do #534 ficaram fora do repo |
| `P-534-JUNCAO-SO-EM-MEMORIA` | 14793 | BAIXA | sim | P-534-JUNCAO-SO-EM-MEMORIA (2026-11-12) — T-JUNCAO, -b e -c rodam só em memória — BAIXA |
| `P-534-ARNES-AS-NEVER` | 14800 | BAIXA | sim | P-534-ARNES-AS-NEVER (2026-11-12) — `as never` no arnês do `b-san3-23-cas-retentativa` — |
| `P-B-O6R-09-ARNES-XX000-GRANT` | 14807 | BAIXA | sim | P-B-O6R-09-ARNES-XX000-GRANT (2026-11-12) — 1 rodada em 44 deu XX000 "tuple concurrently |
| `P-MOBILE-BOTAO-DESABILITADO-PARECE-ATIVO` | 14813 | BAIXA | sim | P-MOBILE-BOTAO-DESABILITADO-PARECE-ATIVO (2026-11-12) — botão desabilitado parece ativo  |
| `P-MOBILE-T9-PRESENCA-DE-TEXTO` | 14820 | BAIXA | sim | P-MOBILE-T9-PRESENCA-DE-TEXTO (2026-11-12) — o T9 mede presença de texto, não o que a fr |
| `P-MOBILE-HOME-DEMO-EXEMPLO` | 14827 | BAIXA | sim | P-MOBILE-HOME-DEMO-EXEMPLO (2026-11-12) — "Exemplo" na home de demonstração do app — BAI |
| `P-MOBILE-IDENTIFICADOR-CRU-NA-TELA` | 14842 | BAIXA | sim | P-MOBILE-IDENTIFICADOR-CRU-NA-TELA (2026-11-12) — duas telas exibem identificador intern |
| `P-J539-C2-01` | 14876 | BAIXA | sim | P-J539-C2-01 (2026-11-12) — a premissa "a abertura NÃO espera o PATCH" é falsa quando o  |
| `P-J539-C2-03` | 14883 | BAIXA | sim | P-J539-C2-03 (2026-11-12) — a allowlist afirma "dentro de `withRoleCatalogLock`" e nenhu |
| `P-J539-CONF539-OBS-1` | 14890 | BAIXA | sim | P-J539-CONF539-OBS-1 (2026-11-12) — os testes versionados C2-02/C3-02 e C3-01 rodam como |
| `P-CI-537-COMENTARIO-7-SUITES` | 14897 | BAIXA | sim | P-CI-537-COMENTARIO-7-SUITES (2026-11-12) — o comentário do `ci.yml` diz "7 suítes / 45  |
| `P-FERR-INITDB-WINDOWS-FUSO-E-ENCODING` | 14904 | BAIXA | sim | P-FERR-INITDB-WINDOWS-FUSO-E-ENCODING (2026-11-12) — cluster criado com `initdb` no Wind |
| `P-AMBIENTE-SUITE-INTEIRA-NO-WINDOWS` | 14911 | BAIXA | sim | P-AMBIENTE-SUITE-INTEIRA-NO-WINDOWS (2026-11-12) — a baseline da suíte inteira não fecha |
| `P-C4-02-MENU-TECNICO-403` | 14918 | BAIXA | sim | P-C4-02-MENU-TECNICO-403 (2026-11-12) — o menu do técnico mostra Seguros e Estoque, que  |
| `P-C4-04-FEATURE-PROVISIONADA-SEM-ROTA` | 14925 | BAIXA | sim | P-C4-04-FEATURE-PROVISIONADA-SEM-ROTA (2026-11-12) — `logistics`, `users` e `audit` prov |
| `P-RBAC-MANAGER-MOVIMENTO-ESTOQUE-READ-X-CREATE` | 14956 | BAIXA | sim | P-RBAC-MANAGER-MOVIMENTO-ESTOQUE-READ-X-CREATE (2026-11-13) — a matriz dá `read` ao `man |
| `P-MATERIAL-RESOLVIDO-PERDE-HISTORICO-DE-ENVIO` | 14972 | BAIXA | sim | P-MATERIAL-RESOLVIDO-PERDE-HISTORICO-DE-ENVIO (2026-11-13) — adição de material que já f |
| `P-551-INMEMORY-TOCTOU-EXIT-SOURCE` | 14995 | BAIXA | sim | P-551-INMEMORY-TOCTOU-EXIT-SOURCE (2026-11-13) — em memória, dois lotes concorrentes com |
| `P-557-SALTOS-ACIMA-DO-REAL` | 15011 | BAIXA | sim | P-557-SALTOS-ACIMA-DO-REAL (2026-11-13) — saltos confiáveis configurados acima da borda  |
| `P-SAN3-24-GUARDA-ESCOPO-INERTE` | 15038 | BAIXA | sim | P-SAN3-24-GUARDA-ESCOPO-INERTE (2026-11-13) — a guarda de escopo do `B-SAN3-24` não mede |
| `P-SAN3-24-BLOCOS-CONTESTACAO-E-PENDENCIA` | 15047 | BAIXA | sim | P-SAN3-24-BLOCOS-CONTESTACAO-E-PENDENCIA (2026-11-13) — o Fechamento não tem os blocos " |
| `P-547-BANNER-INFO-GLOBAL` | 15055 | BAIXA | sim | P-547-BANNER-INFO-GLOBAL (2026-11-13) — o banner informativo sai sem estilo nas telas de |
| `P-547-MES-ANTIGO-NUNCA-FECHADO-SOME` | 15071 | BAIXA | sim | P-547-MES-ANTIGO-NUNCA-FECHADO-SOME (2026-11-13) — um mês antigo que terminou e nunca fo |
| `P-551-CI-COMENTARIO-K8` | 15079 | BAIXA | sim | P-551-CI-COMENTARIO-K8 (2026-11-13) — o comentário da linha `SUITES=` do material no `ci |
| `P-MAQ17-PREMISSA-RESPOSTAS-1A6` | 15087 | BAIXA | sim | P-MAQ17-PREMISSA-RESPOSTAS-1A6 (2026-11-13) — o quadro de notas da maquete 17 dava como  |
| `P-SAN305-NOME-PAPEL-CONTEM-PORTA` | 15096 | BAIXA | sim | P-SAN305-NOME-PAPEL-CONTEM-PORTA (2026-11-13) — o nome aleatório do papel no T5/T6/T9 do |
| `P-546-N1-AVISO-DURANTE-VERIFICANDO` | 15104 | BAIXA | sim | P-546-N1-AVISO-DURANTE-VERIFICANDO (2026-11-13) — durante "Verificando", o "Concluir OS" |
| `P-546-ACENTOS-FORA-DO-AUTORIZADO` | 15113 | BAIXA | sim | P-546-ACENTOS-FORA-DO-AUTORIZADO (2026-11-13) — textos do app sem acento fora do que o c |
| `P-546-N3-SUBTITULO-QUEBRA` | 15121 | BAIXA | sim | P-546-N3-SUBTITULO-QUEBRA (2026-11-13) — com nome longo de modelo, o subtítulo do cartão |
| `P-APP-TEMA-SUCESSO-TERTIARY` | 15129 | BAIXA | sim | P-APP-TEMA-SUCESSO-TERTIARY (2026-11-13) — o passo concluído do app usa o roxo `tertiary |
| `P-SAN3-15-CONCLUSAO-VEICULO-COM-CODIGO` | 15146 | BAIXA | sim | P-SAN3-15-CONCLUSAO-VEICULO-COM-CODIGO (2026-11-14) — a linha "Veiculo" da conclusão do  |
| `P-SAN3-15-TIPO-NULO-EM-FALHA-DO-CATALOGO` | 15153 | BAIXA | sim | P-SAN3-15-TIPO-NULO-EM-FALHA-DO-CATALOGO (2026-11-14) — falha passageira do catálogo faz |
| `P-MOBILE-UNIFICAR-CHIPS-DE-FILTRO` | 15160 | BAIXA | sim | P-MOBILE-UNIFICAR-CHIPS-DE-FILTRO (2026-11-14) — o app tem três formas de chip de filtro |
| `P-SAN3-15-ACHADOS-DA-MAQUETE-FORA-DO-BLOCO` | 15167 | BAIXA | sim | P-SAN3-15-ACHADOS-DA-MAQUETE-FORA-DO-BLOCO (2026-11-14) — achados da maquete do prestado |
| `P-SAN3-15-ASSINATURA-CLIENTE-PRESTADOR` | 15179 | BAIXA | sim | P-SAN3-15-ASSINATURA-CLIENTE-PRESTADOR (2026-11-14) — a tela "Resumo" e a assinatura do  |
| `P-MOBILE-CLEARALL-SEM-FILHAS` | 15186 | BAIXA | sim | P-MOBILE-CLEARALL-SEM-FILHAS (2026-11-14) — `DriftWorkOrderLocalStore.clearAll` não apag |
| `P-SAN3-25-BRACO-PROVISIONADO-FORA-DA-CI` | 15193 | BAIXA | sim | P-SAN3-25-BRACO-PROVISIONADO-FORA-DA-CI (2026-11-13) — o braço provisionado dos testes d |
| `P-SAN3-25-ADAPTADOR-DE-TITULO-DUPLICADO` | 15200 | BAIXA | sim | P-SAN3-25-ADAPTADOR-DE-TITULO-DUPLICADO (2026-11-13) — a aba Financeiro da OS tem um ada |
| `P-SAN3-25-TITULOS-POR-OS-SEM-FILTRO` | 15207 | BAIXA | sim | P-SAN3-25-TITULOS-POR-OS-SEM-FILTRO (2026-11-13) — o quadro "Títulos desta OS" faz uma l |
| `P-SAN3-25-PREVIA-DO-COMPLEMENTAR` | 15214 | BAIXA | sim | P-SAN3-25-PREVIA-DO-COMPLEMENTAR (2026-11-13) — no faturamento complementar, o diálogo n |
| `P-J559-C1-02-GUARDA-A3-FORMA` | 15229 | BAIXA | sim | P-J559-C1-02-GUARDA-A3-FORMA (2026-11-14) — a guarda A3 ("a tela não soma dinheiro") do  |
| `P-J559-C1-04-ABORTO-DURO-PAPEL-COM-LOGIN` | 15245 | BAIXA | sim | P-J559-C1-04-ABORTO-DURO-PAPEL-COM-LOGIN (2026-11-14) — a morte do processo no meio do t |
| `P-J559-C1-05-A5-LEITURA-DA-OS-COMO-SUPERUSUARIO` | 15252 | BAIXA | sim | P-J559-C1-05-A5-LEITURA-DA-OS-COMO-SUPERUSUARIO (2026-11-14) — no teste de concorrência  |
| `P-J559-N-C2-2-R-ENUM-FRONTEIRA-DE-IMPORTES` | 15260 | BAIXA | sim | P-J559-N-C2-2-R-ENUM-FRONTEIRA-DE-IMPORTES (2026-11-14) — a varredura dos motivos do fat |
| `P-J559-C3-A3-401-SEM-MENSAGEM` | 15275 | BAIXA | sim | P-J559-C3-A3-401-SEM-MENSAGEM (2026-11-14) — no 401 `session_inactive` com o refresh rec |
| `P-J559-C3-A6-BOTOES-SEM-HOVER` | 15290 | BAIXA | sim | P-J559-C3-A6-BOTOES-SEM-HOVER (2026-11-14) — os botões da aba Financeiro da OS e do diál |
| `P-J559-N2-TESTE-VIVO-FORMA-A-MAO` | 15304 | BAIXA | sim | P-J559-N2-TESTE-VIVO-FORMA-A-MAO (2026-11-14) — o teste vivo do faturamento escreve à mã |
| `P-GMONT-FORMA-METODO-RECONHECE-FORMA` | 15358 | BAIXA | sim | P-GMONT-FORMA-METODO-RECONHECE-FORMA (2026-11-14) — na forma «método», a G-MONT reconhec |
| `P-ASS09-INTEGRIDADE-POR-LINHA` | 15375 | BAIXA | sim | P-ASS09-INTEGRIDADE-POR-LINHA (2026-11-14) — um demonstrativo inconsistente derruba a vi |
| `P-SAN3-25-CANCELADA-SO-ESTA-OS-SEM-TESTE` | 15390 | BAIXA | sim | P-SAN3-25-CANCELADA-SO-ESTA-OS-SEM-TESTE (2026-11-14) — a regra "a OS marcada como cance |
| `P-INDICE-SEM-DONO-NUNCA-MARCA` | 15397 | BAIXA | sim | P-INDICE-SEM-DONO-NUNCA-MARCA (2026-11-14) — o gerador do índice de pendências conta com |
| `P-MOBILE-MODULE-RESOLVER-MORTO` | 15440 | BAIXA | sim | P-MOBILE-MODULE-RESOLVER-MORTO (2026-11-14) — o `ModuleResolver` e o `perms` do mapa de  |
| `P-J561-JWT-LOCAL-SEM-TENANT-ROLE` | 15475 | BAIXA | sim | P-J561-JWT-LOCAL-SEM-TENANT-ROLE (2026-11-14) — a prova com perfil real do item 66 roda  |
| `P-ASS12-UNIDADE-SO-NO-SNAPSHOT` | 15513 | BAIXA | sim | P-ASS12-UNIDADE-SO-NO-SNAPSHOT (2026-11-14) — a unidade e os veículos cobrados vivem só  |
| `P-ASS12-AVISO-PRECO-COMBINADO` | 15519 | BAIXA | sim | P-ASS12-AVISO-PRECO-COMBINADO (2026-11-14) — publicar mensalidade fixa não avisa as orga |
| `P-ASS12-MEMBRO-PLANO-SEM-PRECO` | 15525 | BAIXA | sim | P-ASS12-MEMBRO-PLANO-SEM-PRECO (2026-11-15) — no grupo aberto, o membro com plano sem pr |
| `P-ASS12-VISAO-NULL-ADDON-SEM-PRECO` | 15532 | BAIXA | sim | P-ASS12-VISAO-NULL-ADDON-SEM-PRECO (2026-11-15) — a organização com o mês pulado por `ad |
| `P-ASS12-PLANKIND-POR-EXCLUSAO` | 15539 | BAIXA | sim | P-ASS12-PLANKIND-POR-EXCLUSAO (2026-11-15) — o `resolveVersionPricing` trata "não é `bas |
| `P-ASS08C-COBRANCA-DO-SALDO` | 15564 | BAIXA | sim | P-ASS08C-COBRANCA-DO-SALDO (2026-11-14) — a conta com pagamento parcial não tem cobrança |
| `P-OS-MESMA-SITUACAO-GRAVA-EVENTO` | 15611 | BAIXA | sim | P-OS-MESMA-SITUACAO-GRAVA-EVENTO (2026-11-14) — a mudança para a mesma situação grava ev |
| `P-MOBILE-RELEASE-ANTIGO-SEM-INTERNET` | 15623 | BAIXA | sim | P-MOBILE-RELEASE-ANTIGO-SEM-INTERNET (2026-11-14) — todo APK de release anterior ao #499 |
| `P-SEED-BASE-NOMES-REAIS` | 15680 | BAIXA | sim | P-SEED-BASE-NOMES-REAIS (2026-11-14) — os seeds de `prisma/` trazem marcas e órgãos reai |
| `P-GATE-CHAVE-T4-VARREDURA-SEM-CANARIO` | 15717 | BAIXA | sim | P-GATE-CHAVE-T4-VARREDURA-SEM-CANARIO (2026-11-14) — a varredura de todo o `lib/` do app |
| `P-15B-CONCLUSAO-TELA-ABERTA-NAO-RELE-SITUACAO` | 15745 | BAIXA | sim | P-15B-CONCLUSAO-TELA-ABERTA-NAO-RELE-SITUACAO (2026-11-14) — com a Conclusão aberta, a m |
| `P-GATE-CHAVE-T2-MATRIZ-INSTAVEL` | 15752 | BAIXA | sim | P-GATE-CHAVE-T2-MATRIZ-INSTAVEL (2026-11-14) — o T2 do #561 (`tests/mobile-gate-chave-ma |
| `P-WO-REPO-ERROS-EM-INGLES` | 15759 | BAIXA | sim | P-WO-REPO-ERROS-EM-INGLES (2026-11-14) — o repositório de OS do app lança `StateError` c |
| `P-ROTEIRO-OP10-OS-PAUSADA` | 15781 | BAIXA | sim | P-ROTEIRO-OP10-OS-PAUSADA (2026-11-14) — o passo 4 do Op-10 não diz que a OS pausada pre |
| `P-ROTEIRO-OP10-SESSAO-APOS-ATUALIZAR` | 15788 | BAIXA | sim | P-ROTEIRO-OP10-SESSAO-APOS-ATUALIZAR (2026-11-14) — o roteiro não diz que a sessão do ap |
| `P-B10B-MIGRATE-P1001-NA-1A-SUBIDA` | 15820 | BAIXA | sim | P-B10B-MIGRATE-P1001-NA-1A-SUBIDA (2026-11-14) — na 1ª subida da pilha isolada, o health |
| `P-B10B-VIGIA-720-AMOSTRAS` | 15828 | BAIXA | sim | P-B10B-VIGIA-720-AMOSTRAS (2026-11-14) — o vigia passivo do ensaio para em 720 amostras  |
| `P-SECLOG-ACEITE-PORTA-OCUPADA-MENSAGEM` | 15835 | BAIXA | sim | P-SECLOG-ACEITE-PORTA-OCUPADA-MENSAGEM (2026-11-14) — o aceite de boot do SEC-LOG manda  |
| `P-ASS08-JSDOC-LIST-CHARGES-VELHO` | 15851 | BAIXA | sim | P-ASS08-JSDOC-LIST-CHARGES-VELHO (2026-11-14) — o comentário de `listChargesByExternalRe |
| `P-ASS08-CATALOGOS-MUTACAO-VELHOS` | 15867 | BAIXA | sim | P-ASS08-CATALOGOS-MUTACAO-VELHOS (2026-11-14) — dois catálogos de mutação de fora do rep |
| `P-REG-ATA-J555-FORA-DO-REPO` | 15874 | BAIXA | sim | P-REG-ATA-J555-FORA-DO-REPO (2026-11-14) — a ata da J-555 (#555, `B-ASS-08c1a`) ainda nã |
| `P-REG-ATA-J554-SEM-POS-JUNTA` | 15881 | BAIXA | sim | P-REG-ATA-J554-SEM-POS-JUNTA (2026-11-14) — a ata `J-554-b-db-fuso-utc.md` da `main` par |
| `P-WEB-ABA-OS-UMA-PENDENCIA-SO` | 15888 | BAIXA | sim | P-WEB-ABA-OS-UMA-PENDENCIA-SO (2026-11-14) — a aba da OS na web mostra só 1 pendência de |
| `P-SAN316-JANELA-OS-TERMINAL-ANTES-DO-REENVIO` | 15895 | BAIXA | sim | P-SAN316-JANELA-OS-TERMINAL-ANTES-DO-REENVIO (2026-11-14) — a 2ª janela residual do `B-S |
| `P-SEED-C11-CONTRADIZ-C2B` | 15910 | BAIXA | sim | P-SEED-C11-CONTRADIZ-C2B (2026-11-14) — na letra do plano do seed, a regra de e-mail do  |
| `P-E2E-OS-LISTA-VAZIA` | 15931 | BAIXA | sim | P-E2E-OS-LISTA-VAZIA (2026-11-15) — o estado "lista de OS vazia" saiu do e2e — BAIXA |
| `P-E2E-DESPACHOS-SEM-TECNICO` | 15937 | BAIXA | sim | P-E2E-DESPACHOS-SEM-TECNICO (2026-11-15) — a semente não tem técnico de campo, então a l |
| `P-E2E-RODA-COMO-SUPERUSUARIO` | 15945 | BAIXA | sim | P-E2E-RODA-COMO-SUPERUSUARIO (2026-11-15) — o e2e usa o superusuário do banco — BAIXA |
| `P-E2E-SEM-ARTEFATO-DE-FALHA` | 15951 | BAIXA | sim | P-E2E-SEM-ARTEFATO-DE-FALHA (2026-11-15) — na falha, o job `e2e` imprime o retrato da pá |
| `P-ASS10B-CANCELAR-AGENDADO` | 15970 | BAIXA | sim | P-ASS10B-CANCELAR-AGENDADO (2026-11-14) — o vínculo agendado não pode ser cancelado pela |
| `P-ASS10B-VARIACAO-MES-ANTERIOR` | 15991 | BAIXA | sim | P-ASS10B-VARIACAO-MES-ANTERIOR (2026-11-14) — a tela não mostra a variação do custo sobr |
| `P-ASS10B-CAMBIO-QUEM-CADASTROU` | 15998 | BAIXA | sim | P-ASS10B-CAMBIO-QUEM-CADASTROU (2026-11-14) — o histórico do dólar do mês não diz quem c |
| `P-ASS10B-CREDITO-GLOBAL` | 16005 | BAIXA | sim | P-ASS10B-CREDITO-GLOBAL (2026-11-14) — o crédito aplicado do mês não vem no global da vi |
| `P-ASS10B-LINHAS-POR-MOTIVO` | 16012 | BAIXA | sim | P-ASS10B-LINHAS-POR-MOTIVO (2026-11-14) — o não rateado por motivo não traz as linhas do |
| `P-ASS10B-SERIE-SEIS-MESES` | 16019 | BAIXA | sim | P-ASS10B-SERIE-SEIS-MESES (2026-11-14) — a série de 6 meses custa 10 leituras em segundo |
| `P-ASS10B-GRUPOS-AGENDADOS-NA-LISTA` | 16026 | BAIXA | sim | P-ASS10B-GRUPOS-AGENDADOS-NA-LISTA (2026-11-14) — a lista de grupos não traz os vínculos |
| `P-ASS10B-MENU-SERVIDOR-GUARDA` | 16033 | BAIXA | sim | P-ASS10B-MENU-SERVIDOR-GUARDA (2026-11-14) — o item do menu do servidor pede menos que a |
| `P-ASS10B-PONTE-UNICA` | 16040 | BAIXA | sim | P-ASS10B-PONTE-UNICA (2026-11-14) — duas pontes de degraus na biblioteca — BAIXA (opcion |
| `P-ASS11-AVISO-COBRANCA-CHEIA` | 16072 | BAIXA | sim | P-ASS11-AVISO-COBRANCA-CHEIA (2026-11-15) — a tela "Minha assinatura" não mostra o aviso |
| `P-RBAC-MATRIX-SEM-COBRANCA-DA-PLATAFORMA` | 16079 | BAIXA | sim | P-RBAC-MATRIX-SEM-COBRANCA-DA-PLATAFORMA (2026-11-15) — o `RBAC_MATRIX.md` não lista as  |
| `P-17-CONSENT-SUBJECT-MISMATCH` | 16089 | BAIXA | sim | P-17-CONSENT-SUBJECT-MISMATCH (2026-11-14) — a decisão de consentimento não leva o usuár |
| `P-17-CONSENT-SESSAO-NULA-MOSTRA-PERMITIR` | 16097 | BAIXA | sim | P-17-CONSENT-SESSAO-NULA-MOSTRA-PERMITIR (2026-11-14) — com a sessão nula (carregando ou |
| `P-17-CONSENT-SEM-DONO-NAO-SEGURA-LOTE` | 16111 | BAIXA | sim | P-17-CONSENT-SEM-DONO-NAO-SEGURA-LOTE (2026-11-14) — sem dono resolvível, uma decisão pe |
| `P-LOCALIZACAO-TEXTO-MODULO-DESLIGADO` | 16118 | BAIXA | sim | P-LOCALIZACAO-TEXTO-MODULO-DESLIGADO (2026-11-14) — o aviso "Acesso não permitido" fala  |
| `P-LOCALIZACAO-GESTOR-MARCA-CONSENTIMENTO` | 16125 | — | sim | P-LOCALIZACAO-GESTOR-MARCA-CONSENTIMENTO (2026-11-14) — o gestor ainda cria o cadastro d |
| `P-LOCALIZACAO-PERFIL-DEMO` | 16163 | BAIXA | sim | P-LOCALIZACAO-PERFIL-DEMO (2026-11-14) — a demonstração precisa do cadastro de Profissio |
| `P-TELEMETRIA-ATOR-SEM-UUID` | 16170 | BAIXA | sim | P-TELEMETRIA-ATOR-SEM-UUID (2026-11-14) — a telemetria devolve 400 de outro módulo para  |
| `P-LOCALIZACAO-TEXTO-PARA-O-ADVOGADO` | 16189 | BAIXA | sim | P-LOCALIZACAO-TEXTO-PARA-O-ADVOGADO (2026-11-14) — o texto da tela de consentimento e a  |
| `P-LOCALIZACAO-TITULO-PENDENTE-APOS-NAO` | 16196 | BAIXA | sim | P-LOCALIZACAO-TITULO-PENDENTE-APOS-NAO (2026-11-14) — "Consentimento pendente" aparece p |
| `P-DESPACHO-SEM-LOCALIZACAO-NEUTRO` | 16202 | BAIXA | sim | P-DESPACHO-SEM-LOCALIZACAO-NEUTRO (2026-11-14) — o despacho na web deve mostrar "sem loc |
| `P-MOBILE-LOCALIZACAO-ABA-INICIO-ACESA` | 16208 | BAIXA | sim | P-MOBILE-LOCALIZACAO-ABA-INICIO-ACESA (2026-11-14) — a tela de localização acende "Iníci |
| `P-MOBILE-CONTRASTE-ABAIXO-DO-AA` | 16214 | BAIXA | sim | P-MOBILE-CONTRASTE-ABAIXO-DO-AA (2026-11-14) — 3 pontos do app com contraste abaixo do A |
| `P-EVIDENCIA-EXIF-DAS-FOTOS` | 16220 | BAIXA | sim | P-EVIDENCIA-EXIF-DAS-FOTOS (2026-11-14) — a posição dentro do arquivo da foto (EXIF) não |
| `P-LOCALIZACAO-LATEST-PAGINA-CURTA` | 16226 | BAIXA | sim | P-LOCALIZACAO-LATEST-PAGINA-CURTA (2026-11-14) — a página do mapa ao vivo pode vir menor |
| `P-B-O6R-09-ARNES-DEADLOCK-67-INSTAVEL` | 16237 | BAIXA | sim | P-B-O6R-09-ARNES-DEADLOCK-67-INSTAVEL (2026-11-14) — o caso `[arnês · deadlock 40P01]` d |
| `P-B-O6R-09-Q1-DROP-SEQUENCE-CONCORRENTE` | 16250 | BAIXA | sim | P-B-O6R-09-Q1-DROP-SEQUENCE-CONCORRENTE (2026-11-14) — a limpeza do `[Q1 · corrida · rol |
| `P-566-CAMINHO-LOCAL-NO-DIARIO` | 16257 | BAIXA | sim | P-566-CAMINHO-LOCAL-NO-DIARIO (2026-11-14) — o #566 entrou com 6 linhas de caminho local |
| `P-A17BIS-CENSO-POR-SUBSTRING` | 16264 | BAIXA | sim | P-A17BIS-CENSO-POR-SUBSTRING (2026-11-14) — o A17-bis confere os `reason` por substring  |
| `P-DONO-16B-OPCAO` | 16271 | BAIXA | sim | P-DONO-16B-OPCAO (2026-11-15) — pergunta ao dono: onde mora o recibo durável da fila do  |
| `P-API-CONTRATOS-CURINGA-ASSINATURA` | 16308 | BAIXA | sim | P-API-CONTRATOS-CURINGA-ASSINATURA (2026-11-15) — `API_CONTRACTS.md:105` guarda o curing |
| `P-567-GUARDA-FRONT-NAO-ESTREITA` | 16315 | BAIXA | sim | P-567-GUARDA-FRONT-NAO-ESTREITA (2026-11-15) — os 2 `PermissionGuard` da tela de custos  |
| `P-PAT-OS-TAB-SEM-HOVER` | 16322 | BAIXA | sim | P-PAT-OS-TAB-SEM-HOVER (2026-11-15) — a aba inativa `.pat-os-tab` não muda no hover — BA |
| `P-567-DETALHE-A-SERVICO-CORTADO` | 16336 | BAIXA | sim | P-567-DETALHE-A-SERVICO-CORTADO (2026-11-15) — o detalhe da aparência A corta o nome do  |
| `P-567-SERIE-TRACO-SEM-TESTE` | 16342 | BAIXA | sim | P-567-SERIE-TRACO-SEM-TESTE (2026-11-15) — o teste do mês sem dado não confere o "—" — B |
| `P-567-BIBLIOTECA-MODOS-NAO-REGISTRADOS` | 16348 | BAIXA | sim | P-567-BIBLIOTECA-MODOS-NAO-REGISTRADOS (2026-11-15) — o `COMPONENT_LIBRARY.md` não regis |
| `P-567-DIARIO-MUTACAO-APARENCIAS` | 16354 | BAIXA | sim | P-567-DIARIO-MUTACAO-APARENCIAS (2026-11-15) — o diário do bloco não registra as mutaçõe |
| `P-DEMO-ISOLADO-PLACA-NORMALIZADA` | 16360 | BAIXA | sim | P-DEMO-ISOLADO-PLACA-NORMALIZADA (2026-11-15) — o motor da demonstração grava a placa se |
| `P-NOVA-OS-USERS-403-AUDITADO` | 16366 | BAIXA | sim | P-NOVA-OS-USERS-403-AUDITADO (2026-11-15) — a tela de Nova OS chama uma leitura de usuár |
| `P-APARENCIA-NOME-REPETIDO` | 16372 | BAIXA | sim | P-APARENCIA-NOME-REPETIDO (2026-11-15) — o nome da aparência aparece repetido na tela —  |
| `P-E2E-GUARDA-RELATORIO-POR-PROPRIEDADE` | 16378 | BAIXA | sim | P-E2E-GUARDA-RELATORIO-POR-PROPRIEDADE (2026-11-15) — 17 dos 33 ramos `reprovar(` do gua |
| `P-E2E-SESSAO-POR-RODADA` | 16386 | BAIXA | sim | P-E2E-SESSAO-POR-RODADA (2026-11-15) — 2 rodadas do e2e no mesmo worktree disputam o `te |
| `P-KPI-NOTA-VENDAVEL-62` | 16393 | BAIXA | sim | P-KPI-NOTA-VENDAVEL-62 (2026-11-15) — a nota do marco de KPI de 15/11 diz que falta regi |
| `P-SMOKE-STDERR-SEM-TESTE` | 16399 | BAIXA | sim | P-SMOKE-STDERR-SEM-TESTE (2026-11-15) — nenhum teste prova que o stderr do runner do smo |
| `P-SMOKE-RUNNER-AUTORREFERENCIA` | 16405 | BAIXA | sim | P-SMOKE-RUNNER-AUTORREFERENCIA (2026-11-15) — o teste do runner do smoke só roda pelo pr |
| `P-TCTR1-NAMESPACE-E-EXPORT-STAR` | 16418 | BAIXA | sim | P-TCTR1-NAMESPACE-E-EXPORT-STAR (2026-11-15) — o T-CTR-1 fica calado para `export namesp |
| `P-TCTR1-CAMPO-UNIAO-IMPORTADA` | 16424 | BAIXA | sim | P-TCTR1-CAMPO-UNIAO-IMPORTADA (2026-11-15) — o T-CTR-1 não segue um campo tipado por uni |
| `P-CUSTO-GRAFICO-UM-PONTO` | 16430 | BAIXA | sim | P-CUSTO-GRAFICO-UM-PONTO (2026-11-15) — o quadro "6 meses" da tela de custos fica vazio  |
| `P-CUSTO-MOTIVO-DESCONHECIDO-VIRA-FILIAL` | 16436 | BAIXA | sim | P-CUSTO-MOTIVO-DESCONHECIDO-VIRA-FILIAL (2026-11-15) — um motivo de pulo desconhecido vi |
| `P-TST-REGEX-DINHEIRO-EM-INGLES` | 16442 | BAIXA | sim | P-TST-REGEX-DINHEIRO-EM-INGLES (2026-11-15) — o regex de dinheiro dos testes reconhece o |
| `P-ASS09-GLOBAL-NULO-SEM-TESTE` | 16448 | BAIXA | sim | P-ASS09-GLOBAL-NULO-SEM-TESTE (2026-11-15) — nenhum teste guarda o nulo da visão global  |
| `P-ASS12-UNIDADE-CAST-ESCAPA-NEVER` | 16454 | BAIXA | sim | P-ASS12-UNIDADE-CAST-ESCAPA-NEVER (2026-11-15) — `case "per_hour" as PricingUnit` com ca |
| `P-568-ACEITE-RELOGIO-ADIANTADO` | 16475 | BAIXA | sim | P-568-ACEITE-RELOGIO-ADIANTADO (2026-11-15) — o aceite do consentimento depende do relóg |
| `P-RBAC-146-ID-INEXISTENTE` | 16487 | BAIXA | sim | P-RBAC-146-ID-INEXISTENTE (2026-11-15) — `RBAC_MATRIX.md:146` aponta uma pendência que n |
| `P-SECLOG-ACEITE-DIAGNOSTICO-TRAVA-FUSO` | 16494 | BAIXA | sim | P-SECLOG-ACEITE-DIAGNOSTICO-TRAVA-FUSO (2026-11-15) — com o banco fora, o aceite de boot |
| `P-SECLOG-G4E-TIPO-APAGADO` | 16501 | BAIXA | sim | P-SECLOG-G4E-TIPO-APAGADO (2026-11-15) — `(express as any)()` não é enumerado pela G4e — |
| `P-ERRO-GRAVADO-COM-TEXTO-CRU` | 16522 | BAIXA | sim | P-ERRO-GRAVADO-COM-TEXTO-CRU (2026-11-15) — o `lastError` de `job.queue.ts` é gravado no |
| `P-HTTP-ERRO-DE-SERVIDOR-COMO-400` | 16528 | BAIXA | sim | P-HTTP-ERRO-DE-SERVIDOR-COMO-400 (2026-11-15) — defeito do servidor que não é queda resp |
| `P-HTTP-400-COM-MENSAGEM-GENERICA` | 16535 | BAIXA | sim | P-HTTP-400-COM-MENSAGEM-GENERICA (2026-11-15) — os `throw new Error(…)` de `src/` saem c |
| `P-CLOUD-CHARGES-CODIGO-FORA-DO-PRODUTO` | 16568 | BAIXA | sim | P-CLOUD-CHARGES-CODIGO-FORA-DO-PRODUTO (2026-11-15) — o módulo `src/modules/cloud-charge |
| `P-RUNBOOK-PASSO6-SEM-SQL` | 16574 | BAIXA | sim | P-RUNBOOK-PASSO6-SEM-SQL (2026-11-15) — o passo 6 do `docs/deployment.md` é prosa sem SQ |
| `P-DEMO-CUSTO-SEM-DADO` | 16587 | BAIXA | sim | P-DEMO-CUSTO-SEM-DADO (2026-11-15) — o roteiro da demonstração descrevia a tela antiga d |
| `P-ORQ-FILTRO-SEGURANCA-PLANO-68` | 16594 | BAIXA | sim | P-ORQ-FILTRO-SEGURANCA-PLANO-68 (2026-11-15) — os agentes Claude que leem a evidência do |
| `P-YARDS-ERRO-ESCONDIDO` | 16601 | BAIXA | sim | P-YARDS-ERRO-ESCONDIDO (2026-11-15) — `yards.service.ts` esconde o erro da API, e o sele |
| `P-DESPACHO-SEM-AUDITORIA-ASSIGNED` | 16607 | BAIXA | sim | P-DESPACHO-SEM-AUDITORIA-ASSIGNED (2026-11-15) — a atribuição feita pelo despacho não ge |
| `P-ARNES-DB-POSTURA-SO-PELO-NOME` | 16613 | BAIXA | sim | P-ARNES-DB-POSTURA-SO-PELO-NOME (2026-11-15) — os `-db` conferem `NOSUPERUSER`/`NOBYPASS |
| `P-ARNES-DB-LIXO-NO-KILL` | 16619 | BAIXA | sim | P-ARNES-DB-LIXO-NO-KILL (2026-11-15) — suíte `-db` morta à força deixa 1 papel LOGIN e 1 |
| `P-A17BIS-NAO-ALCANCA-BILLING` | 16647 | BAIXA | sim | P-A17BIS-NAO-ALCANCA-BILLING (2026-11-15) — o A17-bis não alcança `subscription-billing` |
| `P-CI-INTERMITENTES-1511` | 16653 | BAIXA | sim | P-CI-INTERMITENTES-1511 (2026-11-15) — 3 intermitentes no CI do #568 resolvidos com `rer |
| `P-SEC-LOG-SENTINELA-EM-UUID` | 16667 | BAIXA | sim | P-SEC-LOG-SENTINELA-EM-UUID (2026-11-15) — o H4e do `sec-log-http` compara o sentinela p |
| `P-04B-ACTIONERROR-RAMO-MORTO` | 16673 | BAIXA | sim | P-04B-ACTIONERROR-RAMO-MORTO (2026-11-15) — um ramo do `ActionError` do sync de estoque  |
| `P-APP-CONSENTIMENTO-SO-NO-APARELHO` | 16680 | BAIXA | sim | P-APP-CONSENTIMENTO-SO-NO-APARELHO (2026-11-15) — o consentimento do app vale só no apar |
| `P-AUDIT-SEM-FILTRO-POR-ENTIDADE` | 16686 | BAIXA | sim | P-AUDIT-SEM-FILTRO-POR-ENTIDADE (2026-11-15) — a rota de auditoria não filtra por entida |
| `P-579-ACEITE-A-C1-02-E-A-RACE7` | 16715 | BAIXA | sim | P-579-ACEITE-A-C1-02-E-A-RACE7 (2026-11-16) — o comando literal da C1 para o A-C1-02 (a  |
| `P-USERS-ACESSO-SEG-DB-BASE-COMPARTILHADA` | 16722 | BAIXA | sim | P-USERS-ACESSO-SEG-DB-BASE-COMPARTILHADA (2026-11-16) — 6 testes de `tests/users-acesso- |
| `P-APP-PERFIL-LINHAS-46PX` | 16734 | BAIXA | sim | P-APP-PERFIL-LINHAS-46PX (2026-11-15) — as linhas de navegação do Perfil têm 46 px de al |
| `P-APP-GUINCHO-VEICULO-ATENDIDO` | 16740 | BAIXA | sim | P-APP-GUINCHO-VEICULO-ATENDIDO (2026-11-16) — o cartão da OS da opção B do guincho sai s |
| `P-SAN3-16-PEDIDO-DUPLO-CONCORRENTE` | 16746 | BAIXA | sim | P-SAN3-16-PEDIDO-DUPLO-CONCORRENTE (2026-11-15) — duas requisições simultâneas com o mes |
| `P-SAN3-16-PEDIDO-DECIDIDO-ANTES-DO-EVENTO` | 16753 | BAIXA | sim | P-SAN3-16-PEDIDO-DECIDIDO-ANTES-DO-EVENTO (2026-11-15) — a fila de Aprovações grava, o e |
| `P-WEB-LINHA-DO-TEMPO-TIPO-CRU` | 16760 | BAIXA | sim | P-WEB-LINHA-DO-TEMPO-TIPO-CRU (2026-11-15) — a linha do tempo da OS na web mostra o tipo |
| `P-WEB-APROVACAO-REGISTRO-DO-PEDIDO-DO-APP` | 16767 | BAIXA | sim | P-WEB-APROVACAO-REGISTRO-DO-PEDIDO-DO-APP (2026-11-15) — na web, o campo "Registro" do d |
| `P-SAN3-16-CARTAO-APROVACOES-DA-HOME` | 16774 | BAIXA | sim | P-SAN3-16-CARTAO-APROVACOES-DA-HOME (2026-11-15) — o cartão de Aprovações da tela inicia |
| `P-SAN3-16-DOC-SYNC-VERSAO-ANTIGA` | 16781 | BAIXA | sim | P-SAN3-16-DOC-SYNC-VERSAO-ANTIGA (2026-11-15) — `docs/mobile-sync-contracts.md` ainda ci |
| `P-AUTH-REFRESH-VINCULO-APARELHO` | 16802 | BAIXA | sim | P-AUTH-REFRESH-VINCULO-APARELHO (2026-11-16) — o token de renovação não é amarrado ao ap |
| `P-WEB-SAIR-SEM-NOVA-TENTATIVA` | 16809 | BAIXA | sim | P-WEB-SAIR-SEM-NOVA-TENTATIVA (2026-11-16) — o "Sair" da web ignora o 503 do servidor e  |
| `P-APP-LISTA-OS-ERRO-COM-200` | 16816 | BAIXA | sim | P-APP-LISTA-OS-ERRO-COM-200 (2026-11-16) — a lista de OS do app mostra "Não foi possível |
| `P-ASS08C-NOTA-COMPETENCIA-ANTERIOR` | 16825 | BAIXA | sim | P-ASS08C-NOTA-COMPETENCIA-ANTERIOR (2026-11-17) — a nota de competência anterior ao mês  |
| `P-ASS08C2-TELA-AVISO-ESTORNO-CANCELA-NOTA` | 16831 | BAIXA | sim | P-ASS08C2-TELA-AVISO-ESTORNO-CANCELA-NOTA (2026-11-17) — a tela do estorno manual ainda  |
| `P-MOBILE-MEU-ESTOQUE-SEM-PORTA` | 16837 | BAIXA | sim | P-MOBILE-MEU-ESTOQUE-SEM-PORTA (2026-11-17) — o estoque real do usuário do app só abre d |
| `P-OS-LISTA-SEM-CIDADE` | 16845 | BAIXA | sim | P-OS-LISTA-SEM-CIDADE (2026-11-17) — a lista de OS manda o endereço da coleta e da entre |
| `P-OS-REBOQUE-SEM-MODELO-E-COR` | 16852 | BAIXA | sim | P-OS-REBOQUE-SEM-MODELO-E-COR (2026-11-17) — a web só pede a placa no reboque; o veículo |
| `P-572-GUARDA-PULA-NUL` | 16885 | BAIXA | sim | P-572-GUARDA-PULA-NUL (2026-11-16) — o guarda de caminhos locais pula arquivo de texto c |
| `P-WEB-TROCA-NAO-REVOGA-ORIGEM` | 16944 | BAIXA | sim | P-WEB-TROCA-NAO-REVOGA-ORIGEM (2026-11-20) — a troca de organização no web deixa a sessã |
| `P-APP-ENTRAR-APARENCIA-ANTES-DO-LOGIN` | 16951 | BAIXA | sim | P-APP-ENTRAR-APARENCIA-ANTES-DO-LOGIN (2026-11-20) — a tela Entrar não sabe que aparênci |
| `P-APP-TELEMETRIA-SESSAO-EXPIRADA-GASTA-TENTATIVA` | 16965 | BAIXA | sim | P-APP-TELEMETRIA-SESSAO-EXPIRADA-GASTA-TENTATIVA (2026-11-20) — o envio de telemetria do |
| `P-GUI00-ERRO-ESCOLHE-A-DIRETO` | 16972 | BAIXA | sim | P-GUI00-ERRO-ESCOLHE-A-DIRETO (2026-11-17) — no caminho de erro, três telas do app escol |
| `P-SAN305-T15-PORTA-SUBSTRING` | 17019 | BAIXA | sim | P-SAN305-T15-PORTA-SUBSTRING (2026-11-17) — o T15 do `B-SAN3-05` compara a porta com `in |
| `P-GUI02-QUEM-ESCOLHEU` | 17040 | BAIXA | sim | P-GUI02-QUEM-ESCOLHEU (2026-11-17) — o detalhe não traz quem incluiu a vistoria — BAIXA |
| `P-GUI02-MEMORIA-AJUSTE-NAO-ATOMICO` | 17047 | BAIXA | sim | P-GUI02-MEMORIA-AJUSTE-NAO-ATOMICO (2026-11-17) — o repositório em memória não desfaz o  |
| `P-GUI02-ESPELHO-OS-EM-VOO` | 17054 | BAIXA | sim | P-GUI02-ESPELHO-OS-EM-VOO (2026-11-17) — a OS já congelada com a coleta atrás mantém o e |
| `P-GUI02-TELA-INCLUIR-COLETA-APOS-ENVIO` | 17061 | BAIXA | sim | P-GUI02-TELA-INCLUIR-COLETA-APOS-ENVIO (2026-11-17) — a tela oferece "Incluir coleta" nu |
| `P-WO-LEITURA-ID-EM-FROTA` | 17068 | BAIXA | sim | P-WO-LEITURA-ID-EM-FROTA (2026-11-17) — `damages`, `fuel-logs` e `service-quotes` expõem |
| `P-MOBILE-AVAILABILITY-TENANT-ID` | 17082 | BAIXA | sim | P-MOBILE-AVAILABILITY-TENANT-ID (2026-11-17) — `GET /mobile/inventory/availability` põe  |
| `P-NOTIF-DECISAO-EX-TECNICO` | 17097 | BAIXA | sim | P-NOTIF-DECISAO-EX-TECNICO (2026-11-17) — a exceção do ex-técnico no `API_CONTRACTS.md`  |
| `P-APP-INICIO-PENDENTES-FANTASMA` | 17112 | BAIXA | sim | P-APP-INICIO-PENDENTES-FANTASMA (2026-11-17) — a Início mostra "2 pendentes" com 0 pende |
| `P-APP-TESTE-OSCILA-MAQUINA-CARREGADA` | 17119 | BAIXA | sim | P-APP-TESTE-OSCILA-MAQUINA-CARREGADA (2026-11-17) — flakiness do teste de sessão sob con |
| `P-APP-LIGAR-SEM-DISCADOR` | 17127 | BAIXA | sim | P-APP-LIGAR-SEM-DISCADOR (2026-11-17) — o botão de ligar do detalhe do app exige um paco |
| `P-APROV-MEMORIA-SEM-CAS` | 17134 | BAIXA | sim | P-APROV-MEMORIA-SEM-CAS (2026-11-17) — o repositório em memória das aprovações não é CAS |
| `P-SAN305-T15-PORTA-SUBSTRING` | 17172 | BAIXA | sim | P-SAN305-T15-PORTA-SUBSTRING (2026-11-17) — o T15 compara a porta com `includes` no log  |
| `P-PLAT-PORTAO-SEM-ORG-PLATAFORMA` | 17194 | BAIXA | sim | P-PLAT-PORTAO-SEM-ORG-PLATAFORMA (2026-11-17) — o portão da plataforma não confere se o  |
| `P-FRONT-ATALHO-SUPER-ADMIN` | 17201 | BAIXA | sim | P-FRONT-ATALHO-SUPER-ADMIN (2026-11-17) — o front libera toda permissão para "Super Admi |
| `P-CLOUD-CHARGE-ROUTER-ORFAO` | 17209 | BAIXA | sim | P-CLOUD-CHARGE-ROUTER-ORFAO (2026-11-17) — `cloud-charge.routes.ts` está exportado e não |
| `P-PARSE-ROLES-SEM-TRIM` | 17223 | BAIXA | sim | P-PARSE-ROLES-SEM-TRIM (2026-11-17) — `parseRoles` devolve o papel sem trim, e `ROLE_PER |
| `P-VARREDURAS-SEM-USE-SEM-CAMINHO` | 17230 | BAIXA | sim | P-VARREDURAS-SEM-USE-SEM-CAMINHO (2026-11-17) — as 3 varreduras irmãs não enumeram camad |
| `P-ENV-EXAMPLE-RUNTIME-GUARD` | 17237 | BAIXA | sim | P-ENV-EXAMPLE-RUNTIME-GUARD (2026-11-17) — `DATABASE_RUNTIME_ROLE_GUARD` não está no `.e |
| `P-GUI02-DISPATCH-REF-FAILCLOSED-SEM-TESTE` | 17244 | BAIXA | sim | P-GUI02-DISPATCH-REF-FAILCLOSED-SEM-TESTE (2026-11-17) — o fail-closed de `hasDispatchFo |
| `P-MOBILE-INVENTORY-MANAGE-SEM-USO` | 17267 | BAIXA | sim | P-MOBILE-INVENTORY-MANAGE-SEM-USO (2026-11-18) — a união de tipos em `mobile-inventory-s |
| `P-AWS-IMAGEM-ARM64` | 17274 | BAIXA | sim | P-AWS-IMAGEM-ARM64 (2026-11-18) — o job `docker` da CI publica só `amd64`, e a API na AW |
| `P-AWS-VALKEY-TLS` | 17309 | BAIXA | sim | P-AWS-VALKEY-TLS (2026-11-18) — o Valkey ainda não tem criptografia em trânsito medida — |
| `P-AWS-CLAMAV-ARM64` | 17344 | BAIXA | sim | P-AWS-CLAMAV-ARM64 (2026-11-18) — a imagem fixada do ClamAV só tem `amd64` — BAIXA |
| `P-AWS-CLAMAV-IMAGEM` | 17351 | BAIXA | sim | P-AWS-CLAMAV-IMAGEM (2026-11-18) — o `clamd.conf` chega por variável e é gravado no iníc |
| `P-AWS-TRACCAR-ARM64` | 17358 | BAIXA | sim | P-AWS-TRACCAR-ARM64 (2026-11-18) — o Traccar roda em x86, e a imagem tem `arm64` — BAIXA |
| `P-WO-ORACULO-403-404-ESCRITA` | 17365 | BAIXA | sim | P-WO-ORACULO-403-404-ESCRITA (2026-11-17) — a escrita em OS alheia dá 403 e em inexisten |
| `P-ATTACHMENTS-WORK-ORDER-SEM-PORTA` | 17379 | BAIXA | sim | P-ATTACHMENTS-WORK-ORDER-SEM-PORTA (2026-11-17) — se a rota polimórfica `/attachments` r |
| `P-PAINEL-SUPORTE-SCOPED` | 17386 | BAIXA | sim | P-PAINEL-SUPORTE-SCOPED (2026-11-18) — o `support` sozinho vê o painel da organização in |
| `P-RBAC-MANAGER-ATRIBUICAO-LIMITED` | 17400 | BAIXA | sim | P-RBAC-MANAGER-ATRIBUICAO-LIMITED (2026-11-18) — a `RBAC_MATRIX.md:33` dá `limited` ao ` |
| `P-TESTE-PROMISIFY-EXECFILE-ONE-SHOT` | 17435 | BAIXA | sim | P-TESTE-PROMISIFY-EXECFILE-ONE-SHOT (2026-11-19) — o `promisify(execFile)` da migração o |
| `P-08C3-40P01-CRU` | 17457 | BAIXA | sim | P-08C3-40P01-CRU (2026-11-20) — o deadlock no estorno cruzado sobe como erro cru (`P2010 |
| `P-08C3-NOTA-DIVERGE-APOS-CREDITO-DESFEITO` | 17465 | BAIXA | sim | P-08C3-NOTA-DIVERGE-APOS-CREDITO-DESFEITO (2026-11-20) — o crédito desfeito muda o total |
| `P-08C3-FOCUS-404-NO-SANDBOX` | 17473 | BAIXA | sim | P-08C3-FOCUS-404-NO-SANDBOX (2026-11-20) — confirmar no sandbox que o Focus responde 404 |
| `P-08C3-EVENTOS-ASAAS-NO-SANDBOX` | 17480 | BAIXA | sim | P-08C3-EVENTOS-ASAAS-NO-SANDBOX (2026-11-20) — conferir no sandbox a lista `ASAAS_WEBHOO |
| `P-08C3-CLOSE-TIMEOUT-FRIO` | 17487 | BAIXA | sim | P-08C3-CLOSE-TIMEOUT-FRIO (2026-11-20) — o 1º fechamento de um processo frio, sob carga, |
| `P-08C3-NOTAS-JUNTA-C2` | 17494 | BAIXA | sim | P-08C3-NOTAS-JUNTA-C2 (2026-11-20) — duas notas não graves da C2 da junta do #608 (C2-N3 |
| `P-SYNC-SETSTATE-NO-BUILD` | 17516 | BAIXA | sim | P-SYNC-SETSTATE-NO-BUILD (2026-11-20) — a tela de Sincronização do app dispara "setState |
| `P-SYNC-LINHA-TRANSBORDA-390` | 17523 | BAIXA | sim | P-SYNC-LINHA-TRANSBORDA-390 (2026-11-20) — na tela de Sincronização, uma linha transbord |
| `P-APPORG-RESUMO-POR-ORGANIZACAO` | 17530 | BAIXA | sim | P-APPORG-RESUMO-POR-ORGANIZACAO (2026-11-20) — falta no backend o resumo por organização |
| `P-API-CLIENT-DETAILS-DESCARTADO` | 17537 | — | sim | P-API-CLIENT-DETAILS-DESCARTADO (2026-11-20) — o cliente de API da web descarta o `detai |
| `P-ASS10C-FORMA-DA-COBRANCA` | 17544 | — | sim | P-ASS10C-FORMA-DA-COBRANCA (2026-11-20) — a forma de cada cobrança não vem nas respostas |
| `P-USRCON-R11-R12-SEM-CASO-DB` | 17551 | BAIXA | sim | P-USRCON-R11-R12-SEM-CASO-DB (2026-11-20) — no banco, as leituras R11 e R12 do despachan |
| `P-GRUPO-PALETA` | 17589 | BAIXA | sim | P-GRUPO-PALETA (2026-11-22) — o Painel do grupo não aparece na paleta de comandos (Ctrl+ |
| `P-612-RAMO-ORIGINAL-ABSORCAO` | 17617 | BAIXA | sim | P-612-RAMO-ORIGINAL-ABSORCAO (2026-11-21) — o ramo original `feat/cobranca-operacao` fic |
| `P-612-COMENTARIO-MAQUETE` | 17624 | BAIXA | sim | P-612-COMENTARIO-MAQUETE (2026-11-21) — 3 comentários citam uma maquete que não existe — |
| `P-ASS10C-NOTA-NUMERO-PDF-PLATAFORMA` | 17638 | BAIXA | sim | P-ASS10C-NOTA-NUMERO-PDF-PLATAFORMA (2026-11-21) — o detalhe da cobrança na plataforma n |
| `P-ASS10C-MENU-SERVIDOR` | 17645 | BAIXA | sim | P-ASS10C-MENU-SERVIDOR (2026-11-21) — o item "Cobrança" não está no menu do servidor — B |
| `P-GINVOICE-COMENTARIO-POR-REGEX` | 17652 | BAIXA | sim | P-GINVOICE-COMENTARIO-POR-REGEX (2026-11-21) — o guarda G-INVOICE tira comentário por re |
| `P-COMISSAO-WEB-EM-NUMBER` | 17666 | BAIXA | sim | P-COMISSAO-WEB-EM-NUMBER (2026-11-21) — a web mostra o total da comissão em `number` — B |
| `P-COMISSAO-LEITOR-GENERICO` | 17673 | BAIXA | sim | P-COMISSAO-LEITOR-GENERICO (2026-11-21) — leitor de dinheiro montado por nome fora de `m |
| `P-APP-T9O-SOB-CARGA` | 17687 | BAIXA | sim | P-APP-T9O-SOB-CARGA (2026-11-21) — o T9o estoura o tempo sob carga — BAIXA |
| `P-APP-OSCARD-TRANSBORDA-390` | 17694 | BAIXA | sim | P-APP-OSCARD-TRANSBORDA-390 (2026-11-21) — o `MobileOsCard` transborda 23 px no aparelho |
| `P-APP-COMISSOES-SKELETON-DO-KIT` | 17701 | BAIXA | sim | P-APP-COMISSOES-SKELETON-DO-KIT (2026-11-21) — a aba Comissões usa um esqueleto próprio, |
| `P-APP-SERIAL-LOCK-UNICO` | 17708 | BAIXA | sim | P-APP-SERIAL-LOCK-UNICO (2026-11-21) — duas cópias da trava serial no app — BAIXA |
| `P-SC-TESTES-SAIDA-PELO-VALID-TO` | 17736 | BAIXA | sim | P-SC-TESTES-SAIDA-PELO-VALID-TO (2026-11-21) — os testes da saída do grupo simulam a saí |
| `P-AUDITORIA-EMAIL-NO-METADADO` | 17743 | BAIXA | sim | P-AUDITORIA-EMAIL-NO-METADADO (2026-11-21) — o e-mail vai no metadado de `user.access_gr |
| `P-CI-SMOKE-COMPOSE-LOGIN-INTERMITENTE` | 17750 | BAIXA | sim | P-CI-SMOKE-COMPOSE-LOGIN-INTERMITENTE (2026-11-21) — o smoke do compose falha às vezes n |
| `P-DIARIO-AZURE-POWERSHELL-ESCAPE` | 17757 | BAIXA | sim | P-DIARIO-AZURE-POWERSHELL-ESCAPE (2026-11-21) — o braço do Azure grava o diário por um c |
| `P-APP-OS-LISTA-ACENTO` | 17764 | BAIXA | sim | P-APP-OS-LISTA-ACENTO (2026-11-21) — "Ordens de Servico" sem acento na lista de OS do ap |
| `P-TESTE-STUB-APROVACOES-FRAGIL` | 17771 | BAIXA | sim | P-TESTE-STUB-APROVACOES-FRAGIL (2026-11-21) — o teste do consentimento usa uma página fa |
| `P-APP-ORG-SESSAO-DE-ESCUTA-ORFA` | 17778 | BAIXA | sim | P-APP-ORG-SESSAO-DE-ESCUTA-ORFA (2026-11-21) — app morto ou dados apagados deixam até 1  |
| `P-APP-ORG-COMISSAO-A-RECEBER` | 17785 | BAIXA | sim | P-APP-ORG-COMISSAO-A-RECEBER (2026-11-21) — a aba Comissões do app não mostra "a receber |
| `P-APP-COMISSOES-SEM-NUMERO-DO-CHAMADO` | 17792 | BAIXA | sim | P-APP-COMISSOES-SEM-NUMERO-DO-CHAMADO (2026-11-21) — a linha da comissão no app não most |
| `P-S2P-HC1B-OSCILA-NO-CI` | 17813 | BAIXA | sim | P-S2P-HC1B-OSCILA-NO-CI (2026-11-22) — HC1b ultrapassou 300 ms numa tentativa — BAIXA |
| `P-J622-CONTROLE-SERIAL-C5` | 17831 | BAIXA | sim | P-J622-CONTROLE-SERIAL-C5 (2026-11-22) — sonda espera 403 e o produto dá 401 — BAIXA |
| `P-J622-C4-NOTAS` | 17855 | BAIXA | sim | P-J622-C4-NOTAS (2026-11-22) — quatro notas da cadeira C4 — BAIXA |
| `P-J622-C5-NOTAS` | 17861 | BAIXA | sim | P-J622-C5-NOTAS (2026-11-22) — três notas da cadeira C5 — BAIXA |
| `P-GRUPO-TRILHA-COMPLETE-FINAL` | 17867 | BAIXA | sim | P-GRUPO-TRILHA-COMPLETE-FINAL (2026-11-22) — `complete` registra o estado anterior às gr |
| `P-GRUPO-REVOKE-400-INTERMITENTE` | 17887 | BAIXA | sim | P-GRUPO-REVOKE-400-INTERMITENTE (2026-11-22) — retirar gestor deu 400 uma vez — BAIXA |
| `P-GRUPO-TOTAL-DE-PATIOS` | 17897 | BAIXA | sim | P-GRUPO-TOTAL-DE-PATIOS (2026-11-22) — total do grupo pendente — BAIXA |
| `P-GRUPO-SLA-PRAZO` | 17907 | BAIXA | sim | P-GRUPO-SLA-PRAZO (2026-11-22) — prazo do SLA a definir — BAIXA |
| `P-GRUPO-FUNCIONARIOS-EM-CAMPO-POR-SINAL` | 17912 | BAIXA | sim | P-GRUPO-FUNCIONARIOS-EM-CAMPO-POR-SINAL (2026-11-22) — presença depende do sinal de camp |
| `P-GRUPO-TICKET-MEDIO` | 17917 | BAIXA | sim | P-GRUPO-TICKET-MEDIO (2026-11-22) — definição de ticket médio pendente — BAIXA |
| `P-GRUPO-HISTORICO-DE-POSICAO` | 17922 | BAIXA | sim | P-GRUPO-HISTORICO-DE-POSICAO (2026-11-22) — histórico de posição pendente — BAIXA |
| `P-SC-ME-TENANTS-MOSTRA-PATIO-CAIDO` | 17931 | BAIXA | sim | P-SC-ME-TENANTS-MOSTRA-PATIO-CAIDO (2026-11-22) — lista ainda mostra pátio cujo acesso c |
| `P-SC-ARNES-ENTRAR-SEM-GUARDA` | 17936 | BAIXA | sim | P-SC-ARNES-ENTRAR-SEM-GUARDA (2026-11-22) — arnês substitui o Entrar por leitura adminis |
| `P-SC-GR6-503-INTERMITENTE` | 17941 | BAIXA | sim | P-SC-GR6-503-INTERMITENTE (2026-11-22) — GR6 teve 503 isolado — BAIXA |
| `P-REG-CONFIRMA-CRIACAO-SEM-COUNT` | 17946 | BAIXA | sim | P-REG-CONFIRMA-CRIACAO-SEM-COUNT (2026-11-22) — confirmação não verifica linha alterada  |
| `P-SC-VINCULO-SEM-ORIGEM` | 17951 | BAIXA | sim | P-SC-VINCULO-SEM-ORIGEM (2026-11-22) — concessão sem origem falha fechado — BAIXA |
| `P-6970-DETALHE-SEM-PATIO` | 17965 | BAIXA | sim | P-6970-DETALHE-SEM-PATIO (2026-11-22) — detalhe da OS não mostra o pátio — BAIXA |
| `P-6970-INICIO-SO-PATIO-ATIVO` | 17970 | BAIXA | sim | P-6970-INICIO-SO-PATIO-ATIVO (2026-11-22) — Início não mostra outros pátios — BAIXA |
| `P-RELEASE-GATE-CONC-FORA-DO-GUARD` | 18021 | BAIXA | sim | P-RELEASE-GATE-CONC-FORA-DO-GUARD (2026-11-22) — teste concorrente fora da lista com gua |
| `P-S2P-REDEFINICAO-TRES-VIAS` | 18044 | BAIXA | sim | P-S2P-REDEFINICAO-TRES-VIAS (2026-11-21) — redefinição de senha cruzada com concessão e  |
| `P-KPI-EXTRATOR-ID-COM-TEXTO` | 18079 | BAIXA | sim | P-KPI-EXTRATOR-ID-COM-TEXTO (2026-11-23) — extrator perde ID acompanhado de texto — BAIX |
| `P-AWS-ROTEIRO-NAT-SWAP` | 18085 | BAIXA | sim | P-AWS-ROTEIRO-NAT-SWAP (2026-11-23) — user-data da NAT instala antes da swap — BAIXA |
| `P-PATIO-ROTULO-FALLBACK-TETO` | 18098 | BAIXA | sim | P-PATIO-ROTULO-FALLBACK-TETO (2026-11-23) — fallback local ainda diz "6 meses" e "Ilimit |
| `P-TETO-RENOMEAR-IDENTIFICADOR` | 18116 | BAIXA | sim | P-TETO-RENOMEAR-IDENTIFICADOR (2026-11-23) — renomear o identificador técnico do teto —  |
| `P-COMISSAO-A1-LITERAL` | 18189 | BAIXA | sim | P-COMISSAO-A1-LITERAL (2026-11-24) — meta do A1 da comissão não reproduz o número real — |
| `P-COMISSAO-M-2N` | 18195 | BAIXA | sim | P-COMISSAO-M-2N (2026-11-24) — meta `M >= 2N` da comissão não alcançada literalmente — B |
| `P-COMISSAO-M18-ANCORA` | 18201 | BAIXA | sim | P-COMISSAO-M18-ANCORA (2026-11-24) — âncora da M18 da comissão com múltiplas ocorrências |
| `P-DNS-TTL-300` | 18219 | BAIXA | sim | P-DNS-TTL-300 (2026-11-24) — os 17 registros copiados ficaram com TTL de 5 min — BAIXA |
| `P-UI-BUTTON-FOCO-VISIVEL` | 18249 | BAIXA | sim | P-UI-BUTTON-FOCO-VISIVEL (2026-11-24) — `.ui-button` sem foco visível próprio — BAIXA |
| `P-MARCA-LOGO-SEM-SITE` | 18281 | BAIXA | sim | P-MARCA-LOGO-SEM-SITE (2026-11-25) — falta a versão do logo horizontal sem a linha do si |
| `P-PLANOS-MODULOS-MEMORIA-DOIS-ARMAZENS` | 18293 | BAIXA | sim | P-PLANOS-MODULOS-MEMORIA-DOIS-ARMAZENS (2026-11-27) — em modo memória, a porta de módulo |
| `P-PLANOS-MODULOS-PORTA-COM-ASSINATURA` | 18300 | BAIXA | sim | P-PLANOS-MODULOS-PORTA-COM-ASSINATURA (2026-11-27) — com assinatura em vigor, só o plano |
| `P-PLANOS-MODULOS-ETIQUETAS-CONSOLE-SAN3-05` | 18307 | BAIXA | sim | P-PLANOS-MODULOS-ETIQUETAS-CONSOLE-SAN3-05 (2026-11-27) — 6 rotas do console de organiza |
| `P-STORAGE-FORCE-PATH-STYLE-COERCE` | 18338 | BAIXA | sim | P-STORAGE-FORCE-PATH-STYLE-COERCE (2026-11-27) — `CHECKLIST_STORAGE_S3_FORCE_PATH_STYLE= |
| `P-KPI-REFERENCIA-PROVEDOR-EVIDENCIA` | 18344 | BAIXA | sim | P-KPI-REFERENCIA-PROVEDOR-EVIDENCIA (2026-11-27) — o painel de KPI cita o provedor da ev |
| `P-EVIDENCIA-TRILHA-SANEADOR-CHAVES` | 18350 | BAIXA | sim | P-EVIDENCIA-TRILHA-SANEADOR-CHAVES (2026-11-27) — o saneador da trilha da evidência não  |
| `P-PLAT-BUSCA-SEM-FUNCAO` | 18369 | BAIXA | sim | P-PLAT-BUSCA-SEM-FUNCAO (2026-11-27) — a busca do console da plataforma é só um desenho, |
| `P-MARCA-SIDEBAR-BRANCA-PRETA` | 18375 | BAIXA | sim | P-MARCA-SIDEBAR-BRANCA-PRETA (2026-11-27) — a sidebar só tem desenho aprovado em grafite |
| `P-DOCS-NOME-CUSTO-DA-NUVEM` | 18381 | BAIXA | sim | P-DOCS-NOME-CUSTO-DA-NUVEM (2026-11-27) — documentos vigentes ainda dizem "Cloud Billing |
| `P-ITEM27-TRILHA-ORG-SEM-ATOR` | 18395 | BAIXA | sim | P-ITEM27-TRILHA-ORG-SEM-ATOR (2026-11-27) — a trilha `tenant.modules_changed` da organiz |
| `P-PLANO-SAN3-TABELA-41-SEM-MARCA` | 18403 | BAIXA | sim | P-PLANO-SAN3-TABELA-41-SEM-MARCA (2026-11-28) — a tabela do §4.1 do portão não sustenta, |
| `P-MARCA-MENU-APARENCIA-A11Y` | 18431 | BAIXA | sim | P-MARCA-MENU-APARENCIA-A11Y (2026-11-28) — a estrutura ARIA do painel de cores do sistem |
| `P-RATEIO-PERIODO-POR-TABELA-SEM-TESTE` | 18453 | BAIXA | sim | P-RATEIO-PERIODO-POR-TABELA-SEM-TESTE (2026-11-28) — o filtro de período do rateio do cu |
| `P-WO-LEITURA-DB-COMENTARIOS-DEFASADOS` | 18462 | BAIXA | sim | P-WO-LEITURA-DB-COMENTARIOS-DEFASADOS (2026-11-28) — os comentários do teste de leitura  |
| `P-SAN305-T11G-SEM-COMPLETUDE` | 18478 | BAIXA | sim | P-SAN305-T11G-SEM-COMPLETUDE (2026-11-28) — o censo T11g confere que a tabela declarada  |
| `P-KPI-VELOCIDADE-ROTULOS-SOBREPOSTOS` | 18486 | BAIXA | sim | P-KPI-VELOCIDADE-ROTULOS-SOBREPOSTOS (2026-11-28) — 11 dos 12 rótulos de data do gráfico |
| `P-KPI-PAINEL-ICONE-404` | 18494 | BAIXA | sim | P-KPI-PAINEL-ICONE-404 (2026-11-28) — o painel de KPI não declara ícone: toda abertura e |
| `P-KPI-CARTOES-LINGUAGEM-DE-DONO` | 18502 | BAIXA | sim | P-KPI-CARTOES-LINGUAGEM-DE-DONO (2026-11-28) — 4 BAIXO de linguagem e de forma nos cartõ |
| `P-PLAT-ORG-MODULOS-TELA-RESTOS` | 18514 | BAIXA | sim | P-PLAT-ORG-MODULOS-TELA-RESTOS (2026-11-27) — o que a cláusula de módulos da organização |
| `P-WEB-FAVICON-AUSENTE` | 18532 | BAIXA | sim | P-WEB-FAVICON-AUSENTE (2026-11-28) — o site publicado não tem ícone de aba: a conferênci |
| `P-EVIDENCIA-CAMPO-SEM-LEITOR` | 18549 | BAIXA | sim | P-EVIDENCIA-CAMPO-SEM-LEITOR (2026-11-28) — a evidência de escopo `field` (sem OS) é gua |
| `P-EVIDENCIA-TRILHA-EM-MEMORIA` | 18557 | BAIXA | sim | P-EVIDENCIA-TRILHA-EM-MEMORIA (2026-11-28) — os eventos `evidence.upload.*` continuam só |
| `P-EVIDENCIA-OBJETO-ORFAO` | 18565 | BAIXA | sim | P-EVIDENCIA-OBJETO-ORFAO (2026-11-28) — objeto no armazenamento sem linha na tabela: o q |
| `P-EVIDENCIA-LISTA-SEM-PAGINACAO` | 18573 | BAIXA | sim | P-EVIDENCIA-LISTA-SEM-PAGINACAO (2026-11-28) — a lista da evidência por OS não pagina, i |
| `P-EVIDENCIA-SHA-DECLARADO-NAO-CONFERIDO` | 18581 | BAIXA | sim | P-EVIDENCIA-SHA-DECLARADO-NAO-CONFERIDO (2026-11-28) — o SHA-256 declarado no manifesto  |
| `P-CHECKLIST-RECIBOS-EM-MEMORIA` | 18589 | BAIXA | sim | P-CHECKLIST-RECIBOS-EM-MEMORIA (2026-11-28) — o mapa de recibos do sync de checklist tem |
| `P-DOCS-UPLOAD-PROVEDOR-LOCAL-DEFASADO` | 18597 | BAIXA | sim | P-DOCS-UPLOAD-PROVEDOR-LOCAL-DEFASADO (2026-11-28) — `docs/mobile-sync-contracts.md` ain |
| `P-PLAT-ORG-ICONE-FUNDO-DA-MAQUETE` | 18605 | BAIXA | sim | P-PLAT-ORG-ICONE-FUNDO-DA-MAQUETE (2026-11-28) — o fundo colorido do ícone dos indicador |
| `P-PLAT-ORG-DIALOGO-SUSPENDER-DA-MAQUETE` | 18632 | BAIXA | sim | P-PLAT-ORG-DIALOGO-SUSPENDER-DA-MAQUETE (2026-11-28) — o diálogo de suspender da maquete |
| `P-PLAT-LAYOUT-RODAPE-PERFIL-FIXO` | 18639 | BAIXA | sim | P-PLAT-LAYOUT-RODAPE-PERFIL-FIXO (2026-11-28) — o rodapé da barra da plataforma diz "Sup |
| `P-WEB-PAGE-HEADING-ROW-NAO-MEDIDO` | 18646 | BAIXA | sim | P-WEB-PAGE-HEADING-ROW-NAO-MEDIDO (2026-11-28) — 42 arquivos do front usam o cabeçalho e |
| `P-PLAT-ORG-ESC-NO-PAINEL` | 18653 | BAIXA | sim | P-PLAT-ORG-ESC-NO-PAINEL (2026-11-28) — com o foco dentro do painel aberto da lista, o E |
| `P-PLAT-ORG-ROTA-MODULOS-SEM-LINK` | 18663 | BAIXA | sim | P-PLAT-ORG-ROTA-MODULOS-SEM-LINK (2026-11-28) — a página de módulos da organização não t |
| `P-PLAT-ORG-FUNDO-SELECAO-TOKEN` | 18684 | BAIXA | sim | P-PLAT-ORG-FUNDO-SELECAO-TOKEN (2026-11-28) — o fundo da linha selecionada exige token q |
| `P-PLAT-ORG-CONTRASTE-TEXTOS` | 18692 | BAIXA | sim | P-PLAT-ORG-CONTRASTE-TEXTOS (2026-11-28) — três textos da tela ficam abaixo de 4,5:1 — B |
| `P-PLAT-ORG-SENHA-PROVISORIA-TEXTO` | 18699 | BAIXA | sim | P-PLAT-ORG-SENHA-PROVISORIA-TEXTO (2026-11-28) — o aviso da senha provisória do administ |
| `P-PLAT-OVERVIEW-TOCOUNT-NAO-NUMERO` | 18720 | BAIXA | sim | P-PLAT-OVERVIEW-TOCOUNT-NAO-NUMERO (2026-11-28) — o adaptador da visão geral transforma  |
| `P-PLAT-ALVOS-TOQUE-MENORES-44` | 18727 | BAIXA | sim | P-PLAT-ALVOS-TOQUE-MENORES-44 (2026-11-28) — botões e campos da biblioteca ficam abaixo  |
| `P-TESTE-EN3B-CORRIDA-INTERMITENTE` | 18734 | BAIXA | sim | P-TESTE-EN3B-CORRIDA-INTERMITENTE (2026-11-28) — a corrida EN3b falhou uma vez na main e |
| `P-WEB-PROFISSIONAIS-ROTULO-ACEITE` | 18741 | BAIXA | sim | P-WEB-PROFISSIONAIS-ROTULO-ACEITE (2026-12-04) — tela web mantém o rótulo antigo — BAIXA |
| `P-LOC-NOMES-TECNICOS-CONSENT` | 18747 | BAIXA | sim | P-LOC-NOMES-TECNICOS-CONSENT (2026-12-04) — rota e coluna preservam nome técnico antigo  |
| `P-LEG-M11-06B-AJUSTE-INDIVIDUAL-E-LEGADO-SEM-PAR` | 18822 | BAIXA | sim | P-LEG-M11-06B-AJUSTE-INDIVIDUAL-E-LEGADO-SEM-PAR (2026-12-05) — dois indicadores da tela |
| `P-LEG-M11-06B-ROTULO-OPERADOR-DUPLICADO` | 18829 | BAIXA | sim | P-LEG-M11-06B-ROTULO-OPERADOR-DUPLICADO (2026-12-05) — dois perfis aparecem com o mesmo  |
| `P-LEG-M11-06B-INVENTARIO-DE-FLUXOS-DEFASADO` | 18836 | BAIXA | sim | P-LEG-M11-06B-INVENTARIO-DE-FLUXOS-DEFASADO (2026-12-05) — o inventário de fluxos não ci |
| `P-RBAC-GRAFIA-NAO-CANONICA-PASSA-INERTE` | 18843 | BAIXA | sim | P-RBAC-GRAFIA-NAO-CANONICA-PASSA-INERTE (2026-12-05) — chave gravada no banco em outra g |
| `P-RBAC-TELAS-PLATAFORMA-FORA-DO-CATALOGO` | 18857 | BAIXA | sim | P-RBAC-TELAS-PLATAFORMA-FORA-DO-CATALOGO (2026-12-05) — 12 telas de plataforma classific |
| `P-RBAC-CHAVE-FORA-DO-ASCII-NO-BANCO` | 18864 | BAIXA | sim | P-RBAC-CHAVE-FORA-DO-ASCII-NO-BANCO (2026-12-05) — contar em produção chaves de permissã |
| `P-RBAC-PAPEL-FORA-DO-ASCII` | 18871 | BAIXA | sim | P-RBAC-PAPEL-FORA-DO-ASCII (2026-12-05) — a chave de papel usa a mesma normalização e ac |
| `P-IMP-F2B-DATA-NO-FUSO-DO-PATIO` | 18903 | BAIXA | sim | P-IMP-F2B-DATA-NO-FUSO-DO-PATIO (2026-12-06) — data e hora do termo no fuso do pátio |
| `P-IMP-F2B-ENDERECO-DO-EMITENTE` | 18909 | BAIXA | sim | P-IMP-F2B-ENDERECO-DO-EMITENTE (2026-12-06) — separadores do endereço no timbre do termo |
| `P-IMP-F2C-EMENDA-RESPOSTA` | 18945 | BAIXA | sim | P-IMP-F2C-EMENDA-RESPOSTA (2026-12-06) — emenda de resposta às P-F2c-2 e P-F2c-3 não esc |
| `P-FERR-PROVA-INTEGRACAO-MAIN-ERRADA` | 18979 | BAIXA | sim | P-FERR-PROVA-INTEGRACAO-MAIN-ERRADA (2026-12-07) — a prova de integração (M4) decide con |
| `P-USERS-A4` | 19014 | BAIXA | sim | P-USERS-A4 (2026-12-11) — achado A4 da revisão do #819, não grave, ficou como pendência  |
| `P-USERS-VALID-MODULE-KEYS` | 19020 | BAIXA | sim | P-USERS-VALID-MODULE-KEYS (2026-12-11) — a lista de módulos válidos repete à mão os 12 m |
| `P-USERS-PR819-CONTAGEM` | 19026 | BAIXA | sim | P-USERS-PR819-CONTAGEM (2026-12-11) — o corpo do #819 diz 11 testes; no merge são 14 |
| `P-M1306-FAIXA-SEM-CARTAO` | 19038 | BAIXA | sim | P-M1306-FAIXA-SEM-CARTAO (2026-12-11) — painel de pátios: a faixa de indicadores aparece |
| `P-M0902-PORTAL-420PX` | 19044 | BAIXA | sim | P-M0902-PORTAL-420PX (2026-12-11) — portal da autoridade: colunas cortam a 420 px |
| `P-M0902-PORTAL-ALLOWLIST-ENDPOINTS` | 19056 | BAIXA | sim | P-M0902-PORTAL-ALLOWLIST-ENDPOINTS (2026-12-11) — cliente do portal com regex genérica e |
| `P-M1001C-MUTACOES-VACUAS` | 19068 | BAIXA | sim | P-M1001C-MUTACOES-VACUAS (2026-12-11) — mutações M-C3 e M-C5 do plano não mordem sobre o |
| `P-M1001C-14-ESTADOS` | 19074 | BAIXA | sim | P-M1001C-14-ESTADOS (2026-12-11) — plano e comentário dizem 14 estados; a lista tem 15 |
| `P-M1001C-PORTAL-PERMISSION-NULL` | 19080 | BAIXA | sim | P-M1001C-PORTAL-PERMISSION-NULL (2026-12-11) — canal portal com 4 ações de `permission:  |
| `P-MAIN-SUITE-MEMORIA` | 19099 | BAIXA | sim | P-MAIN-SUITE-MEMORIA (2026-12-11) — a suíte em memória (job `backend`) da `main` não con |
| `P-PRINCIPAL-COPIA-TESTE-10B` | 19110 | BAIXA | sim | P-PRINCIPAL-COPIA-TESTE-10B (2026-12-11) — cópia solta de um teste no diretório principa |
| `P-VISTORIA-CORRECOES-POR-SEMANA` | 19116 | BAIXA | sim | P-VISTORIA-CORRECOES-POR-SEMANA (2026-12-11) — a contagem de correções de vistoria por s |
| `P-DOC-PADRAO-TELAS-P2-UMA-APARENCIA` | 19127 | BAIXA | sim | P-DOC-PADRAO-TELAS-P2-UMA-APARENCIA (2026-12-11) — `docs/padrao-de-telas.md` (P2) diz qu |
| `P-M10-01-TELA-ORG-SUSPENSA` | 19139 | BAIXA | sim | P-M10-01-TELA-ORG-SUSPENSA (2026-12-13) — login não mostra mensagem própria de organizaç |
| `P-08B-ROTULOS-CAMPOS-OUTROS-RECORTES` | 19150 | BAIXA | sim | P-08B-ROTULOS-CAMPOS-OUTROS-RECORTES (2026-12-12) — o detalhe dos outros recortes do ace |
| `P-08B-AUTO-SOCORRO-NOME` | 19156 | BAIXA | sim | P-08B-AUTO-SOCORRO-NOME (2026-12-12) — o auto socorro do usuário antigo aparece como cód |
| `P-08B-MENU-CONCESSAO-INDIVIDUAL` | 19174 | BAIXA | sim | P-08B-MENU-CONCESSAO-INDIVIDUAL (2026-12-12) — o item do menu do acervo some para quem s |
| `P-917-GATES-WEB` | 19222 | BAIXA | sim | P-917-GATES-WEB (2026-12-16) — gates de menu/rota web do #917 ficam fora desta fatia — B |
| `P-917-TELA-ESTADOS` | 19228 | BAIXA | sim | P-917-TELA-ESTADOS (2026-12-16) — tela-modelo, shell e estados do #917 ficam para F2/F4  |
| `P-CONF3-912-CAPTURA-390X812` | 19234 | BAIXA | sim | P-CONF3-912-CAPTURA-390X812 (2026-12-16) — captura visual 390×812 do #912 não medida na  |

## ABERTAS · balde C — DIFERIDO-LEVE (lista nominal, vetavel) — 61

| ID | linha | severidade | dono | titulo |
|---|--:|---|---|---|
| `P-004` | 53 | — | **a atribuir** | P-004 - Codigo morto e sidebar dupla no frontend (2026-07-07) |
| `P-005` | 64 | — | **a atribuir** | P-005 - ui-ux-pro-max search.py ausente (2026-07-07) |
| `P-009` | 104 | — | **a atribuir** | P-009 - Contraste de texto muted (#94A3B8) abaixo de 4.5:1 no DS (2026-07-07) |
| `P-010` | 115 | — | **a atribuir** | P-010 - Codigo morto do adapter de dashboard (pre-C3) (2026-07-07) |
| `P-013` | 154 | — | **a atribuir** | P-013 - F2: guard de disponibilidade so na criacao de OS, nao no assign (2026-07-08) |
| `P-014` | 167 | — | **a atribuir** | P-014 - F3: cancelamento de multa gateado so por papel (sem permissao dedicada) (2026-07 |
| `P-015` | 179 | BAIXA | **a atribuir** | P-015 - F3: `driver_id` parser afrouxado (string) x coluna UUID (2026-07-08) |
| `P-016` | 192 | — | **a atribuir** | P-016 - F4 (R4.3): indicador "viatura sem apolice vigente" na tela Viaturas + Mapa adiad |
| `P-017` | 205 | — | **a atribuir** | P-017 - F4: barra de vigencia de apolice cancelada usa tom neutro/verde (2026-07-08) |
| `P-023` | 280 | — | **a atribuir** | P-023 - F9: "ultimo acesso" do usuario nao tem fonte de dado (2026-07-09) |
| `P-026` | 332 | MÉDIA | sim | P-026 - F11: front `UserRole` nao cobre os 9 papeis canonicos (menu visual aproxima) (20 |
| `P-027` | 347 | MÉDIA | sim | P-027 - F11: divergencias matriz x catalog + perms `purchase_orders:read`/`reports:read` |
| `P-030` | 380 | BAIXA | **a atribuir** | P-030 - Ω2-a.2: residuais BAIXA do gate (comentario 422 enganoso; mapeamento P2003 espec |
| `P-032` | 404 | — | sim | P-032 (Ω2-e) — item de menu Configurações ainda gateado por tenant.manage |
| `P-Ω3a` | 421 | MÉDIA | sim | P-Ω3a (Ω3-a ServiceQuote) — pendências declaradas |
| `P-037` | 478 | BAIXA | sim | P-037 (Ω3-c, BAIXA — validador) — assimetria memory×prisma em freezeChecklistSnapshot |
| `P-Ω3d` | 488 | — | sim | P-Ω3d (Ω3-d Anexos de OS) — coverage/cosmético (junta APROVOU; não-veto) |
| `P-SAN-PROD-WEBIMG` | 667 | — | **a atribuir** | P-SAN-PROD-WEBIMG - Rollback do frontend sem imagem GHCR (Ω-INFRA-3, 2026-07-14) |
| `P-SAN-INFRA1-NITS` | 677 | — | **a atribuir** | P-SAN-INFRA1-NITS - Nits não-bloqueantes do Ω-INFRA-1 (J-SAN-4, 2026-07-13) |
| `P-Ω3F4B-SHARE-TOKEN-UNIQUE` | 749 | BAIXA | **a atribuir** | P-Ω3F4B-SHARE-TOKEN-UNIQUE - share_token sem unicidade/índice; endpoint público adiado ( |
| `P-Ω3F4B-APPROVE-CRASH` | 761 | — | **a atribuir** | P-Ω3F4B-APPROVE-CRASH - Crash duro entre reserva e carimbo do approve (J-OMEGA3F-4B cicl |
| `P-Ω3F5-DOC-TYPE` | 790 | — | **a atribuir** | P-Ω3F5-DOC-TYPE - Categoria de documento no upload manual de anexo (Ω3F-5, 2026-07-15) |
| `P-Ω3F5A-TAG-TOCTOU` | 801 | — | **a atribuir** | P-Ω3F5A-TAG-TOCTOU - Comentário pode persistir com uma tag a menos sob delete concorrent |
| `P-Ω3F6B-MENUITEM-INLINE` | 899 | — | **a atribuir** | P-Ω3F6B-MENUITEM-INLINE - `.ui-menu-item` com background inline mata o hover (J-OMEGA3F- |
| `P-Ω3F6B-DS-NITS` | 913 | — | **a atribuir** | P-Ω3F6B-DS-NITS - Nits de DS/A11y apontados na J-OMEGA3F-6B (2026-07-17) |
| `P-Ω3F-9-SLA-FIELD` | 976 | — | sim | P-Ω3F-9-SLA-FIELD — Campo de prazo/SLA real na OS (aberta, Ω3F-9) |
| `P-Ω3F-9-DISPATCH-DTO` | 985 | — | sim | P-Ω3F-9-DISPATCH-DTO — Expor "envio ativo" no DTO da lista de OS (aberta, Ω3F-9) |
| `P-Ω4-2A-NITS` | 995 | BAIXA | sim | P-Ω4-2A-NITS — Observações da junta do Ω4-2a (2026-07-17) |
| `P-Ω4-ACCOUNT-ACTIVE` | 1024 | BAIXA | sim | P-Ω4-ACCOUNT-ACTIVE — Título pode referenciar conta financeira INATIVA (BAIXA — decidir  |
| `P-Ω4-2A-COBERTURA` | 1032 | BAIXA | sim | P-Ω4-2A-COBERTURA — Nits menores do Ω4-2a (BAIXA) |
| `P-Ω4-2B-A11Y` | 1062 | BAIXA | sim | P-Ω4-2B-A11Y — Menu ⋮ e modais sem dismiss por Escape/clique-fora + focus-trap (BAIXA) |
| `P-Ω4-3-TEST-HERMETIC` | 1085 | BAIXA | sim | P-Ω4-3-TEST-HERMETIC — createMemoryWorkOrderInvoicingService não é puramente memory (BAI |
| `P-Ω4-6-REOPEN-FOUR-EYES` | 1239 | BAIXA | sim | P-Ω4-6-REOPEN-FOUR-EYES — reopen sem segundo ator (risco residual conhecido, BAIXA) |
| `P-Ω4-5-CATEGORY-CASE` | 1305 | BAIXA | sim | P-Ω4-5-CATEGORY-CASE — Filtro ?category= é case-sensitive (BAIXA, pré-existente Ω4-4) |
| `P-Ω4-OVERDUE-TZ` | 1325 | BAIXA | sim | P-Ω4-OVERDUE-TZ — isTitleOverdue + parseDueDate no fuso de negócio (BAIXA, sintoma-irmão |
| `P-Ω4-6-FRONT-RESOLVE-NAME` | 1335 | BAIXA | sim | P-Ω4-6-FRONT-RESOLVE-NAME — /financial-periods expõe closedBy/reopenedBy UUID (BAIXA, pa |
| `P-Ω4-6-NITS` | 1343 | BAIXA | sim | P-Ω4-6-NITS — Nits da pós-análise do Ω4-6 (BAIXA) |
| `P-Ω4-8-SUMMARY-SCALE` | 1426 | BAIXA | sim | P-Ω4-8-SUMMARY-SCALE — /financial-summary faz full-scan das linhas (BAIXA) |
| `P-Ω4-8-DASHBOARD-FIDELITY` | 1435 | MÉDIA | sim | P-Ω4-8-DASHBOARD-FIDELITY — Reduções de composição do dashboard vs financeiro.png (BAIXA |
| `P-UI-REFRESH-LIVENESS` | 1524 | — | **a atribuir** | P-UI-REFRESH-LIVENESS — indicador sutil de auto-atualização nas telas (WS-UI-REFRESH, 20 |
| `P-UI-REFRESH-ERROR-COPY` | 1537 | — | **a atribuir** | P-UI-REFRESH-ERROR-COPY — cópia de erro referencia refresh manual que não existe mais (W |
| `P-RBAC-GATING-MOCKSHELLS` | 1549 | MÉDIA | sim | P-RBAC-GATING-MOCKSHELLS — gating RBAC das 3 telas-casca fica com a ligação a dados (WS- |
| `P-CHECKLIST-RUNS-STATUS-COPY` | 1588 | — | **a atribuir** | P-CHECKLIST-RUNS-STATUS-COPY — status técnico cru na cópia da tela de execuções (2026-07 |
| `P-FINANCE-HEADER-ACTIONS` | 1599 | BAIXA | **a atribuir** | P-FINANCE-HEADER-ACTIONS — page header do Financeiro sem ações à direita (§11 #4, pré-ex |
| `P-JMAPAS7-PERF-SCALE` | 1637 | — | **a atribuir** | P-JMAPAS7-PERF-SCALE — otimização de agregação (groupBy SQL vs full-scan) no technician- |
| `P-WOTS-SCALE` | 1648 | — | **a atribuir** | P-WOTS-SCALE — otimização de agregação (full-scan) no work-order-timeseries (2026-07-19) |
| `P-PLATFORM-HEALTH-OBSERVABILITY` | 1713 | — | **a atribuir** | P-PLATFORM-HEALTH-OBSERVABILITY - Saude da Plataforma = parada honesta ate observabilida |
| `P-PURCHASE-ORDERS-BACKEND-GATE` | 1741 | MÉDIA | sim | P-PURCHASE-ORDERS-BACKEND-GATE - Gate server-side de Pedidos/Relatórios pendente (2026-0 |
| `P-DS-TABS-ARIA` | 1887 | BAIXA | sim | P-DS-TABS-ARIA — Padrão WAI-ARIA de abas incompleto no `Tabs` do design system (BAIXA) |
| `P-PATIOS-HEX-TOKENS` | 1900 | BAIXA | sim | P-PATIOS-HEX-TOKENS — Hex inline no módulo pátios contra J-002 (BAIXA) |
| `P-CHK-RUN-DTO-NARROW` | 1912 | BAIXA | sim | P-CHK-RUN-DTO-NARROW — Estreitar o resumo de ChecklistRun removendo UUIDs não-usados (BA |
| `P-CHK-RUN-ASSIGNEE-SCOPE` | 1925 | BAIXA | sim | P-CHK-RUN-ASSIGNEE-SCOPE — `listChecklistRunsForProcess` não escopa por assignee (BAIXA, |
| `P-CHK-CATALOG-EXHAUSTIVE` | 1996 | BAIXA | sim | P-CHK-CATALOG-EXHAUSTIVE (2026-08-03) — Catálogo de componentes é array, não Record (tsc |
| `P-WO-LIST-TECH-NAME` | 2007 | BAIXA | sim | P-WO-LIST-TECH-NAME (2026-08-04) — DTO da lista de OS sem o nome do técnico atribuído (B |
| `P-USERS-LAST-ACCESS` | 2016 | BAIXA | sim | P-USERS-LAST-ACCESS (2026-08-04) — DTO de usuários sem "último acesso" (BAIXA, UX) |
| `P-AUD-ACTOR-NAME` | 2024 | BAIXA | sim | P-AUD-ACTOR-NAME (2026-08-04) — DTO de auditoria sem nome/perfil do ator (BAIXA, UX) |
| `P-CHK-PREVIEW-DOCK-LIMIAR` | 2283 | BAIXA | **a atribuir** | P-CHK-PREVIEW-DOCK-LIMIAR (2026-08-08) — limiar de 1600px é constante, não medição do co |
| `P-RBAC-PROVISION-DESCRICOES` | 2349 | BAIXA | **a atribuir** | P-RBAC-PROVISION-DESCRICOES (2026-08-08) — descrição curada das permissões duplicada no  |
| `P-CHK-CREATE-RAZAO-NAO-NORMALIZADA` | 3563 | — | **a atribuir** | P-CHK-CREATE-RAZAO-NAO-NORMALIZADA (2026-08-14 — ciclo 4 da revisão do CHK P1 PR-04c-A) |
| `P-O6R-B05-REDIS-HOST-DNS-DIFERIDO` | 3759 | — | **a atribuir** | P-O6R-B05-REDIS-HOST-DNS-DIFERIDO (2026-08-15 — bloco B-O6R-05) |
| `P-REDIS-DEV-LIXO-DE-FILA` | 3803 | — | **a atribuir** | P-REDIS-DEV-LIXO-DE-FILA (2026-08-15 — achado lateral da junta do PR #353) |

## FECHADAS — 358

| ID | linha | severidade | dono | titulo |
|---|--:|---|---|---|
| `P-001` | 26 | — | **a atribuir** | P-001 - Validacao de stack |
| `P-002` | 32 | — | **a atribuir** | P-002 - Push remoto |
| `P-003` | 38 | — | **a atribuir** | P-003 - 2 testes de backend vermelhos na baseline `main` (2026-07-07) |
| `P-008` | 87 | ALTA | sim | P-008 - Fallback mock-first do modulo work-orders permanece fabricado (2026-07-07) |
| `P-011` | 128 | — | **a atribuir** | P-011 - Badge de aprovacoes no sidebar e constante hardcoded (2026-07-07) |
| `P-012` | 139 | BAIXA | **a atribuir** | P-012 - F1: tile "km/L medio da frota" e agregado nao-clicavel (2026-07-08) |
| `P-018` | 217 | — | **a atribuir** | P-018 - Attachments: allowlist de mime confia no Content-Type declarado (sem sniffing) ( |
| `P-019` | 228 | MÉDIA | sim | P-019 - Ocorrencias residuais de persona demo "Marina Costa" fora do mapa (2026-07-08) |
| `P-020` | 247 | ALTA | sim | P-020 - F7a: check de saldo sem SELECT FOR UPDATE (corrida teorica de debito) (2026-07-0 |
| `P-021` | 260 | MÉDIA | **a atribuir** | P-021 - F7b: fechar contagem nao duplica ajustes em retry (RESOLVIDO no bloco) (2026-07- |
| `P-022` | 272 | BAIXA | **a atribuir** | P-022 - F7b: AuditLog na contagem do item (RESOLVIDO no bloco) (2026-07-09) |
| `P-024` | 293 | — | **a atribuir** | P-024 - F9/F11: vocabulario RBAC de usuarios (users:read x users.read) parcialmente reco |
| `P-025` | 303 | BAIXA | **a atribuir** | P-025 - NotificationList EmptyState com termo tecnico "tenant" + acentos (pre-existente) |
| `P-028` | 313 | — | sim | P-028 - Divida sistemica de acentuacao em strings de UI antigas (2026-07-09) |
| `P-029` | 366 | MÉDIA | **a atribuir** | P-029 - Ω2-a.2: modal de edicao de Tarifa mantem selects de referencia habilitados, mas  |
| `P-031` | 397 | — | **a atribuir** | P-031 - Higiene: diretorios untracked .claude/skills/* fora do escopo das PRs (2026-07-1 |
| `P-Ω3b` | 442 | MÉDIA | sim | P-Ω3b (Ω3-b Despacho endurecido + Comentário/Timeline da OS) — validador-mestre |
| `P-036` | 463 | ALTA | sim | P-036 (PRÉ-EXISTENTE — descoberto no smoke do Ω3-c) — create de checklist quebrado no li |
| `P-SAN-E2E` | 516 | — | sim | P-SAN-E2E - Playwright e2e fora do gate obrigatório (Ω-GATE, 2026-07-13) |
| `P-SAN-CORE-PRISMA-COV` | 532 | — | **a atribuir** | P-SAN-CORE-PRISMA-COV - Adapter prisma do Core SaaS não é exercido pelo gate (Ω-GATE, 20 |
| `P-SAN-KRYOS` | 553 | — | **a atribuir** | P-SAN-KRYOS - Descontaminação Kryos (Ω-DOCS, 2026-07-13) — RESOLVIDA |
| `P-SAN-CORS` | 561 | — | **a atribuir** | P-SAN-CORS - CORS bare (`app.use(cors())` = `*`) e CORS_ORIGIN é config morta (Ω-INFRA-1 |
| `P-SAN-SEED-GUARD` | 575 | MÉDIA | **a atribuir** | P-SAN-SEED-GUARD - Seed demo sem guarda de runtime contra produção (J-SAN-5, 2026-07-14) |
| `P-SAN-PROD-BOOTSTRAP` | 584 | MÉDIA | sim | P-SAN-PROD-BOOTSTRAP - Bootstrap idempotente do 1o platform_admin real (Ω-INFRA-3, 2026- |
| `P-Ω3F1-ENTITYTYPE` | 689 | — | **a atribuir** | P-Ω3F1-ENTITYTYPE - Enum técnico cru na linha "Entidade" da aprovação (J-OMEGA3F-1, 2026 |
| `P-Ω3F2B-ACENTOS` | 699 | — | sim | P-Ω3F2B-ACENTOS - Varredura de acentuação no WorkOrderForm + validador (J-OMEGA3F-2B, 20 |
| `P-Ω3F3A-MOEDA-AGREGADO` | 714 | MÉDIA | **a atribuir** | P-Ω3F3A-MOEDA-AGREGADO - Total agregado somava moedas heterogêneas (J-OMEGA3F-3A, 2026-0 |
| `P-Ω3F4C-ACTIVATION-PROMPT` | 774 | MÉDIA | sim | P-Ω3F4C-ACTIVATION-PROMPT - Aprovar dispara sem diálogo de modo de acionamento/origem-de |
| `P-Ω3F6-COMISSAO` | 814 | MÉDIA | **a atribuir** | P-Ω3F6-COMISSAO - `keep_unpaid` grava a decisão mas não suprime a comissão (Ω3F-6, 2026- |
| `P-Ω3F6-STATUS-BYPASS` | 865 | — | **a atribuir** | P-Ω3F6-STATUS-BYPASS - Cancelamento legado por PATCH /status não grava decisão financeir |
| `P-Ω3F6-TERMINAL-GUARD` | 890 | — | **a atribuir** | P-Ω3F6-TERMINAL-GUARD - Itens financeiros podem ser lançados em OS cancelada (J-OMEGA3F- |
| `P-Ω3F6-ZERO-ATOMICIDADE` | 928 | — | **a atribuir** | P-Ω3F6-ZERO-ATOMICIDADE - `zero` do cancel: N deletes sequenciais sem transação (+ N+1)  |
| `P-Ω3F6B-MENU-GATE-SEM-TESTE` | 940 | — | **a atribuir** | P-Ω3F6B-MENU-GATE-SEM-TESTE - Gate do menu ⋮ não é coberto (provado por mutação) (pós-an |
| `P-Ω4-COMPETENCIA-TZ` | 1009 | BAIXA | sim | P-Ω4-COMPETENCIA-TZ — RESOLVIDO (fix-omega4-competencia-tz, pré-Ω4-6) |
| `P-Ω4-FINANCE-READ-ORFA` | 1041 | ALTA | sim | P-Ω4-FINANCE-READ-ORFA — /finance (dashboard) ainda gated pela órfã finance:read (BAIXA, |
| `P-Ω4-3-REFATURAR-DELTA` | 1070 | MÉDIA | sim | P-Ω4-3-REFATURAR-DELTA — Faturar o delta de itens adicionados após o 1º faturamento (BAI |
| `P-Ω4-3-INVOICE-ATOMIC` | 1094 | MÉDIA | sim | P-Ω4-3-INVOICE-ATOMIC — Título↔carimbo não-atômico (BAIXA) |
| `P-Ω4-3-INVOICE-TOCTOU-DELETE` | 1117 | MÉDIA | sim | P-Ω4-3-INVOICE-TOCTOU-DELETE — DELETE de item durante o faturamento infla o título (BAIX |
| `P-Ω4-4-READINESS` | 1136 | — | sim | P-Ω4-4-READINESS — O que o Ω4-4 (Caixa/liquidação) precisa construir (GUIA, não bug) |
| `P-Ω4-4-LIQUID-ATOMIC` | 1172 | MÉDIA | sim | P-Ω4-4-LIQUID-ATOMIC — Liquidação lançamento↔título não-atômica (MÉDIA) |
| `P-Ω4-4-REVERSE-MUTABLE` | 1185 | — | sim | P-Ω4-4-REVERSE-MUTABLE — reverse() não chama assertMutable — ✅ RESOLVIDO no Ω4-5 |
| `P-Ω4-4-REVERSE-IDEM` | 1196 | MÉDIA | sim | P-Ω4-4-REVERSE-IDEM — Idempotência do estorno é app-level sem rede no banco (MÉDIA) |
| `P-Ω4-4-CHOKEPOINT-CLOSING` | 1206 | — | sim | P-Ω4-4-CHOKEPOINT-CLOSING — chokepoint só bloqueia 'closed', não 'closing' — ✅ RESOLVIDO |
| `P-Ω4-6-CLOSE-RACE` | 1219 | MÉDIA | sim | P-Ω4-6-CLOSE-RACE — read-skew entre a leitura do snapshot e o commit do 'closed' (MÉDIA, |
| `P-Ω4-5-DIVERGENCE` | 1248 | — | sim | P-Ω4-5-DIVERGENCE — Ω4-5 Conciliação (divergence_type + write-path de reconcile) — ✅ RES |
| `P-Ω4-6-READINESS` | 1288 | — | sim | P-Ω4-6-READINESS — O que o Ω4-6 (Fechamento) precisa construir + a exceção reconcile (GU |
| `P-Ω4-COMPETENCIA-TZ` | 1313 | ALTA | sim | P-Ω4-COMPETENCIA-TZ — STATUS: RESOLVIDO (2026-07-18) |
| `P-Ω4-8-READINESS` | 1353 | — | sim | P-Ω4-8-READINESS — Guia do Dashboard financeiro real (Ω4-8) |
| `P-Ω4-7-READINESS` | 1366 | — | sim | P-Ω4-7-READINESS — Guia do Cheque (Ω4-7) |
| `P-Ω4-7-CLEAR-ATOMIC` | 1376 | MÉDIA | sim | P-Ω4-7-CLEAR-ATOMIC — Resíduo de atomicidade do clear/bounce do cheque (BAIXA — espelha  |
| `P-Ω4-7-ENTRY-OWNERSHIP` | 1388 | BAIXA | sim | P-Ω4-7-ENTRY-OWNERSHIP — Lançamento de cheque manipulável direto por /financial-entries  |
| `P-Ω4-7-DUPLA-CONTAGEM` | 1400 | BAIXA | sim | P-Ω4-7-DUPLA-CONTAGEM — cheque-register vs payTitle p/ o mesmo dinheiro (BAIXA — risco d |
| `P-Ω4-7-CLEAR-RETRO` | 1412 | BAIXA | sim | P-Ω4-7-CLEAR-RETRO — Compensação retroativa a período fechado (BAIXA) |
| `P-GOLIVE-SECRET-ROTATE` | 1480 | CRÍTICA | sim | P-GOLIVE-SECRET-ROTATE — ~~Chave Google Maps: rotação humana obrigatória~~ — **FECHADA ( |
| `P-RBAC-CATALOG-MATRIZ` | 1566 | — | **a atribuir** | P-RBAC-CATALOG-MATRIZ — divergências pré-existentes catalog.ts × RBAC_MATRIX.md em check |
| `P-CHECKLIST-BUILDER-READONLY` | 1577 | — | **a atribuir** | P-CHECKLIST-BUILDER-READONLY — builder interativo no modo "Visualizar" para papel só-lei |
| `P-MAPA-GOOGLE-PADDING-RESIZE` | 1612 | — | **a atribuir** | P-MAPA-GOOGLE-PADDING-RESIZE — GoogleMapsCanvas não re-enquadra ao expandir rail (WS-MAP |
| `P-MAPA-TERM-OPERADORES` | 1624 | — | **a atribuir** | P-MAPA-TERM-OPERADORES — terminologia residual "operadores" no subtítulo/aria dos canvas |
| `P-WOTS-FRONT-ACCESS` | 1658 | — | **a atribuir** | P-WOTS-FRONT-ACCESS — gráfico temporal deve tratar 403 (papel sem work_orders:read) no D |
| `P-PLATFORM-MOCK-WIRING` | 1665 | — | **a atribuir** | P-PLATFORM-MOCK-WIRING - Telas de Plataforma 100% mock hardcoded (2026-07-20, WS-CARDS-C |
| `P-SCALE-RBAC-OWNER-APPROVAL` | 1680 | — | **a atribuir** | P-SCALE-RBAC-OWNER-APPROVAL - Expansao de RBAC (purchase_orders/reports) requer o dono N |
| `P-PLATFORM-TENANTDETAIL-REAL` | 1728 | — | **a atribuir** | P-PLATFORM-TENANTDETAIL-REAL - Detalhe da Organizacao (plataforma) ainda mock (2026-07-2 |
| `P-NAV-MENU-PLATFORM` | 1778 | — | **a atribuir** | P-NAV-MENU-PLATFORM — menu `scope=platform` falhava sob JWT/Prisma (2026-07-28) |
| `P-RBAC-CHECKLIST-DRIFT` | 1811 | — | sim | P-RBAC-CHECKLIST-DRIFT (2026-08-01) — reconciliação residual da matriz de checklist (fol |
| `P-CHK-TEMPLATE-PRISMA-V7` | 1849 | — | sim | P-CHK-TEMPLATE-PRISMA-V7 (2026-08-01) — createTemplate falha no runtime do Prisma v7 (bu |
| `P-DOSSIE-PAGE-TABS` | 1938 | BAIXA | sim | P-DOSSIE-PAGE-TABS — Página fallback /patios/processos/:id não reflete as abas Checklist |
| `P-CHK-RENDER-ENVELOPE` | 1960 | ALTA | sim | P-CHK-RENDER-ENVELOPE (2026-08-03) — O run screen mobile renderiza dos SEEDS, não do bac |
| `P-SUITE-ENV-PERSISTENCE` | 2034 | MÉDIA | **a atribuir** | P-SUITE-ENV-PERSISTENCE (2026-08-05) — suíte backend depende de `CORE_SAAS_PERSISTENCE=m |
| `P-MOBILE-OS-SEEDS` | 2083 | ALTA | sim | P-MOBILE-OS-SEEDS (2026-08-06) — lista de OS do app mostra SEEDS locais como se fossem d |
| `P-CHK-COMPONENT-TYPE-CHECK` | 2097 | ALTA | **a atribuir** | P-CHK-COMPONENT-TYPE-CHECK (2026-08-08) — CHECK do banco recusava os 3 tipos do PR-01 —  |
| `P-CHK-PATCH-SEM-TYPE` | 2128 | ALTA | **a atribuir** | P-CHK-PATCH-SEM-TYPE (2026-08-06) — o PATCH de modelo de checklist não carrega `type` (M |
| `P-CHK-PATCH-SEM-LOCK` | 2154 | MÉDIA | sim | P-CHK-PATCH-SEM-LOCK (2026-08-07) — PATCH de checklist é last-write-wins sem guarda de v |
| `P-CHK-INATIVAR-COM-RUN-ATIVA` | 2196 | MÉDIA | **a atribuir** | P-CHK-INATIVAR-COM-RUN-ATIVA (2026-08-08) — inativar um modelo derruba quem já está no c |
| `P-CHK-SEED-DEMO-SUJO` | 2236 | CRÍTICA | sim | P-CHK-SEED-DEMO-SUJO (2026-08-08) — dados de demonstração com nomes técnicos e lixo de t |
| `P-RBAC-CATALOGO-NAO-CHEGA-AO-BANCO` | 2295 | ALTA | **a atribuir** | P-RBAC-CATALOGO-NAO-CHEGA-AO-BANCO (2026-08-08) — permissão declarada em código nasce MO |
| `P-RBAC-PROVISIONAMENTO-CONVERGENTE` | 2327 | ALTA | **a atribuir** | P-RBAC-PROVISIONAMENTO-CONVERGENTE (2026-08-08) — migração de dados de RBAC era no-op SI |
| `P-CHK-DOSSIE-VERSAO-NA-UI` | 2364 | — | sim | P-CHK-DOSSIE-VERSAO-NA-UI (2026-08-10 — junta do CHK P1 PR-03, 2ª rodada) |
| `P-CHK-FLUTTER-KIND-COLAPSA` | 2387 | MÉDIA | sim | P-CHK-FLUTTER-KIND-COLAPSA (2026-08-10 — junta do CHK P1 PR-04, voto vencido do `coorden |
| `P-CHK-CUSTODIA-AUTOLINK-SEM-FILTRO` | 2419 | — | **a atribuir** | P-CHK-CUSTODIA-AUTOLINK-SEM-FILTRO (2026-08-10 — junta do CHK P1 PR-04, achado A3 do `cr |
| `P-WORKTREE-INTEROP-ORFAO` | 2478 | — | sim | P-WORKTREE-INTEROP-ORFAO (2026-08-12) — **RESOLVIDA no mesmo dia: DESCARTADA por decisão |
| `P-WORKTREE-INTEROP-ORFAO` | 2503 | — | **a atribuir** | P-WORKTREE-INTEROP-ORFAO — registro original (achado do `porteiro-pos-merge` no gate do  |
| `P-O6R-B01` | 2602 | — | **a atribuir** | P-O6R-B01 (2026-08-14) — `fix/identity-authority` — Ω6R-SEC-001 + Ω6R-TEN-001 (2 P0) — * |
| `P-O6R-B02` | 2788 | BAIXA | sim | P-O6R-B02 (2026-08-14) — `fix/financial-uow` — Ω6R-DIN-001..004, DIN-008 (5 P0) + QUA-00 |
| `P-O6R-B03` | 2930 | — | sim | P-O6R-B03 (2026-08-14) — `fix/expense-sync-atomic` — Ω6R-DIN-009 (P0) + QUA-001 (P1) — * |
| `P-O6R-B04` | 2970 | ALTA | sim | P-O6R-B04 (2026-08-14) — `fix/inventory-consistency` — Ω6R-DAT-002, DAT-003 (2 P0) + QUA |
| `P-O6R-B05` | 3074 | — | **a atribuir** | P-O6R-B05 (2026-08-14) — `fix/production-runtime-gates` — Ω6R-DAT-001 + Ω6R-DIN-006 (2 P |
| `P-O6R-B06` | 3114 | — | **a atribuir** | P-O6R-B06 (2026-08-14) — `fix/billing-durability` — Ω6R-DIN-005 + Ω6R-DIN-007 (2 P0) — * |
| `P-O6R-B07A-PROVISIONAMENTO-DA-CHAVE` | 3258 | ALTA | **a atribuir** | P-O6R-B07A-PROVISIONAMENTO-DA-CHAVE (2026-09-02) — `work_orders:approve` exige migração  |
| `P-O6R-B07A-STICKY-409-VIRA-403` | 3302 | ALTA | **a atribuir** | P-O6R-B07A-STICKY-409-VIRA-403 (2026-09-02) — o escopo por objeto muda o código de um te |
| `P-O6R-B09` | 3380 | — | sim | P-O6R-B09 (2026-08-14) — `fix/dispatch-atomic-timeline` — Ω6R-ARQ-004 (P1) — **BLOQUEIA  |
| `P-O6R-B11` | 3443 | ALTA | sim | P-O6R-B11 (2026-08-14) — `fix/mobile-work-order-contracts` — Ω6R-QUA-004, QUA-005 (2 P1) |
| `P-NPM-TEST-VERDE-VAZIO-NO-WINDOWS` | 3578 | — | **a atribuir** | P-NPM-TEST-VERDE-VAZIO-NO-WINDOWS (2026-08-15 — porteiro pós-merge do #352) |
| `P-O6R-B05-STAGING-SCALE-ZERO` | 3666 | — | **a atribuir** | P-O6R-B05-STAGING-SCALE-ZERO (2026-08-15 — bloco B-O6R-05, questão Q5) |
| `P-SUITE-NAO-SUPORTA-ENV-PRISMA` | 3696 | — | **a atribuir** | P-SUITE-NAO-SUPORTA-ENV-PRISMA (2026-08-15 — bloco B-O6R-05, revelado ao consertar o `np |
| `P-O6R-B01-ANONIMO-SEM-LOCKOUT` | 3920 | ALTA | sim | P-O6R-B01-ANONIMO-SEM-LOCKOUT (2026-08-19) — **ALTA** · o caminho anônimo não arma o loc |
| `P-ARNES-DIVERGENCIA-RUNNER-SUMICO-NAO-EXISTE-NA-MAIN` | 4212 | MÉDIA | sim | P-ARNES-DIVERGENCIA-RUNNER-SUMICO-NAO-EXISTE-NA-MAIN (2026-08-28) — divergência do plano |
| `P-ARNES-DIVERGENCIA-KPI-APP-JS-FORA-DA-` | 4245 | — | sim | P-ARNES-DIVERGENCIA-KPI-APP-JS-FORA-DA-§5 (2026-08-28) — divergência do plano, registrad |
| `P-ARNES-AUTO-DEFEITOS-DO-PROPRIO-BLOCO` | 4260 | — | sim | P-ARNES-AUTO-DEFEITOS-DO-PROPRIO-BLOCO (2026-08-28) — DOIS achados por execução CONTRA a |
| `P-O6R-B02` | 4301 | — | sim | P-O6R-B02 — CICLO 4 REPROVADO 4×1 (2026-08-28) — a classe que reprova é de ARNÊS, não de |
| `P-O6R-B02-OVERCLAIM-ORFA-SQL-CRU` | 4321 | MÉDIA | sim | P-O6R-B02-OVERCLAIM-ORFA-SQL-CRU (2026-08-28 — cadeira de ataque, ajuste A1) — MÉDIA |
| `P-O6R-B02-TESTE-RLS-SUPERUSER` | 4340 | MÉDIA | sim | P-O6R-B02-TESTE-RLS-SUPERUSER (2026-08-28 — cadeira de banco, ajuste A2) — MÉDIA |
| `P-O6R-B02-DIVERGENCIA-D27-D21` | 4355 | BAIXA | sim | P-O6R-B02-DIVERGENCIA-D27-D21 (2026-08-28 — cadeira de validação, ajuste A3) — BAIXA (re |
| `P-O6R-B02-BATERIA-CANONICAS-1-2` | 4366 | MÉDIA | sim | P-O6R-B02-BATERIA-CANONICAS-1-2 (2026-08-28 — validação, ajuste A4) — MÉDIA |
| `P-O6R-B02-SUITES-LIST-CI` | 4385 | MÉDIA | sim | P-O6R-B02-SUITES-LIST-CI (2026-08-28 — validação A5 + arnês #6) — MÉDIA |
| `P-O6R-B02-REGISTRO-STATUS-LOG` | 4512 | BAIXA | sim | P-O6R-B02-REGISTRO-STATUS-LOG (2026-08-28 — validação A5) — BAIXA |
| `P-O6R-B02-CENSO-CASO-PERMANENTE` | 4525 | BAIXA | sim | P-O6R-B02-CENSO-CASO-PERMANENTE (2026-08-28 — validação A6) — BAIXA |
| `P-O6R-B02-S0-ESPELHO-NO-HEAD` | 4539 | ALTA | sim | P-O6R-B02-S0-ESPELHO-NO-HEAD (2026-08-28 — validação A7) — **FECHADA POR NÃO-REPRODUÇÃO  |
| `P-O6R-B02-RUNNER-SUMICO-SEM-SKIP` | 4555 | MÉDIA | **a atribuir** | P-O6R-B02-RUNNER-SUMICO-SEM-SKIP (2026-08-28 — arnês #4 / D26b) — MÉDIA (mesma classe do |
| `P-ARNES-AUTHORITY-PORTAL-INTERMITENTE` | 4729 | MÉDIA | sim | P-ARNES-AUTHORITY-PORTAL-INTERMITENTE (2026-08-28) — MÉDIA · **Dono: a atribuir por exec |
| `P-ARNES-REGISTROS-DEFASADOS-NA-MAIN` | 4787 | BAIXA | sim | P-ARNES-REGISTROS-DEFASADOS-NA-MAIN (2026-08-28) — BAIXA · **FECHADA (2026-08-29, este P |
| `P-ARNES-BACKFILL-359` | 4812 | MÉDIA | **a atribuir** | P-ARNES-BACKFILL-359 (2026-08-28) — MÉDIA · **FECHADA (2026-08-28, este PR)** |
| `P-REG-S0-GUARD-FALSO-VERMELHO` | 4883 | MÉDIA | sim | P-REG-S0-GUARD-FALSO-VERMELHO (2026-08-29) — MÉDIA · **Dono:** próximo bloco que puder t |
| `P-REG-BATERIA-BARATA-DUAS-LISTAS` | 4955 | MÉDIA | sim | P-REG-BATERIA-BARATA-DUAS-LISTAS (2026-08-29) — MÉDIA · **Dono:** `B-O6R-02` ciclo 5 (é  |
| `P-GOV-MAIN-SEM-PROTECAO` | 5043 | ALTA | sim | P-GOV-MAIN-SEM-PROTECAO — a `main` não tem proteção nenhuma (2026-08-24) |
| `P-C7-BIS-TER-FORA-DA-MAIN` | 5133 | MÉDIA | sim | P-C7-BIS-TER-FORA-DA-MAIN (2026-08-30) — MÉDIA · **FECHADA no mesmo PR que a abriu** |
| `P-SAN2-2-PORTA-55432-RESERVADA` | 5210 | BAIXA | sim | P-SAN2-2-PORTA-55432-RESERVADA (2026-08-30) — armadilha de terreno, não defeito de produ |
| `P-KPI-RECENT-CONGELADO` | 5693 | MÉDIA | sim | P-KPI-RECENT-CONGELADO (2026-08-31) — MÉDIA · a seção "Últimas demandas" do painel está  |
| `P-SYNC-AGENTS-NAO-RECURSIVO` | 5896 | MÉDIA | sim | P-SYNC-AGENTS-NAO-RECURSIVO (2026-08-31 — medido pelo dev do `SAN2-5`, entrega E2d) — MÉ |
| `P-O6R-B07A-REGISTRO-A2-DIVIDA-368` | 6758 | — | **a atribuir** | P-O6R-B07A-REGISTRO-A2-DIVIDA-368 (2026-09-02) — reatribuição da dívida de backfill do # |
| `P-O6R-SUBRECURSO-OBJECT-SCOPE` | 6809 | ALTA | sim | P-O6R-SUBRECURSO-OBJECT-SCOPE (registro 2/7, 2026-09-03) — 10 vias mutantes sobre OS ALH |
| `P-GOV-D-DURABILIDADE-FORA-DA-MAIN` | 7202 | MÉDIA | sim | P-GOV-D-DURABILIDADE-FORA-DA-MAIN (2026-09-05) — MÉDIA · a decisão sobre durabilidade só |
| `P-O6R-B07B-STAGING-SEM-UPLOAD` | 7285 | ALTA | sim | P-O6R-B07B-STAGING-SEM-UPLOAD (2026-09-06) — staging para de aceitar foto no dia do depl |
| `P-GOV-FILA-P1-ANTES-DE-P0` | 7463 | MÉDIA | sim | P-GOV-FILA-P1-ANTES-DE-P0 (2026-09-06) — um P1 executado com 6 P0 abertos, e a agenda da |
| `P-O6R-B06-USAGE-BEST-EFFORT-RESIDUAL` | 7581 | ALTA | sim | P-O6R-B06-USAGE-BEST-EFFORT-RESIDUAL (2026-09-07) — as chaves de anexo e de job continua |
| `P-O6R-B06-BASE-SEM-PRODUTOR` | 7610 | ALTA | sim | P-O6R-B06-BASE-SEM-PRODUTOR (2026-09-07) — três categorias de custo caem sempre em `unal |
| `P-O6R-B06-DIVERGENCIA-ESCOPO-TESTES-DB` | 7733 | MÉDIA | sim | P-O6R-B06-DIVERGENCIA-ESCOPO-TESTES-DB (2026-09-07) — duas suítes fora da lista §6 tiver |
| `P-O6R-B06-PAPEL-DO-DRILL-VEM-DO-ARNES` | 7768 | BAIXA | sim | P-O6R-B06-PAPEL-DO-DRILL-VEM-DO-ARNES (2026-09-07) — o papel sem BYPASSRLS não se chama  |
| `P-GOV-WORKTREES-NAO-IGNORADAS` | 7841 | MÉDIA | sim | P-GOV-WORKTREES-NAO-IGNORADAS (2026-09-07) — FECHADA POR NÃO-REPRODUÇÃO em 2026-09-08 —  |
| `P-GOV-NOTA-KPI-CONGELADA` | 8046 | MÉDIA | **a atribuir** | P-GOV-NOTA-KPI-CONGELADA (2026-09-07) — nota de KPI medida num head antigo, apresentada  |
| `P-GOV-BAIXA-CICLO1-FECHADOS` | 8071 | BAIXA | **a atribuir** | P-GOV-BAIXA-CICLO1-FECHADOS (2026-09-08) — os três achados BAIXA do ciclo 1, fechados na |
| `P-GOV-INSPETOR-33-SEM-NORMA` | 8189 | ALTA | sim | P-GOV-INSPETOR-33-SEM-NORMA (2026-09-08) — o contrato do inspetor manda bloquear por nor |
| `P-O6R-LISTCOSTLINEITEMS-SEM-ESCOPO-IMPORT` | 8436 | BAIXA | sim | P-O6R-LISTCOSTLINEITEMS-SEM-ESCOPO-IMPORT (2026-09-09) — a leitura do rateio soma por ov |
| `P-WEB-CLOUD-BILLING-CARTAZ` | 8601 | MÉDIA | sim | P-WEB-CLOUD-BILLING-CARTAZ (2026-09-11) — Tela Cloud Billing é cartaz de literais com se |
| `P-WEB-FIN-BAIXA-E-CONTA-SEM-TELA` | 8641 | ALTA | sim | P-WEB-FIN-BAIXA-E-CONTA-SEM-TELA (2026-09-11) — Web emite título mas não liquida: sem te |
| `P-WEB-PLATAFORMA-TELAS-FICCAO` | 8712 | MÉDIA | sim | P-WEB-PLATAFORMA-TELAS-FICCAO (2026-09-11) — Planos e Módulos, Auditoria Global, APIs e  |
| `P-WEB-PLATAFORMA-SEGURANCA-FABRICADA` | 8730 | ALTA | sim | P-WEB-PLATAFORMA-SEGURANCA-FABRICADA (2026-09-11) — Configurações da Plataforma mostram  |
| `P-MOBILE-PRESTADOR-SEM-PORTA` | 8829 | ALTA | sim | P-MOBILE-PRESTADOR-SEM-PORTA (2026-09-11) — Fluxo Prestador (diagnóstico, execução, mate |
| `P-MOBILE-CONCLUSAO-SEM-PORTA` | 8846 | MÉDIA | sim | P-MOBILE-CONCLUSAO-SEM-PORTA (2026-09-11) — Tela de Conclusão, onde a comissão aparece,  |
| `P-MOBILE-LGPD-GPS-SEM-PORTA` | 8881 | ALTA | sim | P-MOBILE-LGPD-GPS-SEM-PORTA (2026-09-11) — Consentimento LGPD de GPS nunca pode ser dado |
| `P-MOBILE-GUINCHO-ENTREGA-INALCANCAVEL` | 8898 | ALTA | sim | P-MOBILE-GUINCHO-ENTREGA-INALCANCAVEL (2026-09-11) — Perna de entrega do guincho nunca a |
| `P-MOBILE-FILA-OS-NAO-DRENADA` | 8933 | ALTA | sim | P-MOBILE-FILA-OS-NAO-DRENADA (2026-09-11) — "Pedir aprovação" e "não consigo iniciar" en |
| `P-MOBILE-ESTOQUE-TECNICO-FABRICADO` | 8950 | ALTA | sim | P-MOBILE-ESTOQUE-TECNICO-FABRICADO (2026-09-11) — Estoque do técnico é catálogo semente  |
| `P-MOBILE-MINHAS-OS-SEM-FILTRO` | 8985 | ALTA | sim | P-MOBILE-MINHAS-OS-SEM-FILTRO (2026-09-11) — "Minhas OS" lista a organização inteira, se |
| `P-MOBILE-FAXINA-TERMOS-TECNICOS` | 9003 | CRÍTICA | sim | P-MOBILE-FAXINA-TERMOS-TECNICOS (2026-09-11) — App mostra papel cru, placeholder técnico |
| `P-MOBILE-CHECKIN-CONFERE-CODIGO-DA-OS` | 9148 | MÉDIA | sim | P-MOBILE-CHECKIN-CONFERE-CODIGO-DA-OS (2026-09-11) — Check-in pede dígitos da placa e co |
| `P-KPI-ROADMAP-CONGELADO` | 9207 | MÉDIA | sim | P-KPI-ROADMAP-CONGELADO (2026-09-11) — Roadmap do painel parado em 2026-08-19 marca bloc |
| `P-SAN3-ROTEIRO-DEMO-OPERACAO` | 9497 | MÉDIA | sim | P-SAN3-ROTEIRO-DEMO-OPERACAO (2026-09-11) — não existe roteiro de demonstração e operaçã |
| `P-WEB-FATURAR-OS-SEM-TELA` | 9515 | ALTA | sim | P-WEB-FATURAR-OS-SEM-TELA (2026-09-12) — a web não fatura OS: a rota existe e nenhuma te |
| `P-FIELD-LOCATION-SEM-CONSENTIMENTO-NO-BACKEND` | 9538 | ALTA | sim | P-FIELD-LOCATION-SEM-CONSENTIMENTO-NO-BACKEND (2026-09-12) — o backend grava a posição d |
| `P-RBAC-MATRIZ-X-CATALOGO-QUATRO-CELULAS` | 9562 | ALTA | sim | P-RBAC-MATRIZ-X-CATALOGO-QUATRO-CELULAS (2026-09-12) — quatro células de ação da matriz  |
| `P-WEB-CONCILIACAO-SEM-TELA` | 9584 | ALTA | sim | P-WEB-CONCILIACAO-SEM-TELA (2026-09-13) — a conciliação é prometida e a web não concilia |
| `P-SAN3-01-DESPACHO-DETALHE-FABRICADO` | 9593 | ALTA | sim | P-SAN3-01-DESPACHO-DETALHE-FABRICADO (2026-09-17) — o detalhe do despacho fabricava `dis |
| `P-SAN3-01-E2E-LOGIN-DEFASADO` | 9676 | ALTA | sim | P-SAN3-01-E2E-LOGIN-DEFASADO (2026-09-17) — os 13 casos do e2e rastreado morrem no login |
| `P-SAN3-01-INVENTARIO-FECHAMENTO-CONTAGEM-FABRICADO` | 9721 | MÉDIA | sim | P-SAN3-01-INVENTARIO-FECHAMENTO-CONTAGEM-FABRICADO (2026-09-18) — fechar contagem cíclic |
| `P-SAN3-01-MOCKMODE-TRES-AUTORIDADES` | 9730 | MÉDIA | sim | P-SAN3-01-MOCKMODE-TRES-AUTORIDADES (2026-09-18) — três interruptores de modo mock com p |
| `P-SAN3-01-NOVA-OS-SEM-GATE-NO-BOTAO` | 9749 | BAIXA | sim | P-SAN3-01-NOVA-OS-SEM-GATE-NO-BOTAO (2026-09-18) — o botão "Nova OS" do cabeçalho da lis |
| `P-SAN3-01-OS-VAZIO-SEM-ACAO` | 9799 | BAIXA | sim | P-SAN3-01-OS-VAZIO-SEM-ACAO (2026-09-18) — a lista de OS vazia não oferecia a ação de cr |
| `P-SAN3-01B-PAGINA-NAO-AMARRADA-AO-ESTADO` | 9817 | ALTA | sim | P-SAN3-01B-PAGINA-NAO-AMARRADA-AO-ESTADO (2026-09-19) — a decisão da página não está ama |
| `P-SAN3-01B-GUARD-ALCANCE-MENOR-QUE-AS-RAIZES` | 9826 | ALTA | sim | P-SAN3-01B-GUARD-ALCANCE-MENOR-QUE-AS-RAIZES (2026-09-19) — o guard do mock não pega o p |
| `P-SAN3-01B-VIGIA-TEXTUAL-DA-FIACAO` | 9835 | MÉDIA | sim | P-SAN3-01B-VIGIA-TEXTUAL-DA-FIACAO (2026-09-19) — os vigias da fiação dos hooks são text |
| `P-SAN3-04A-SEED-PAPEIS-LEGADOS` | 9922 | MÉDIA | sim | P-SAN3-04A-SEED-PAPEIS-LEGADOS (2026-09-18) — base preparada só com o seed não tem cinco |
| `P-SAN3-00-IGNORE-GLOBAL-POR-NOME-DENTRO-DOS-REINCLUIDOS` | 10029 | MÉDIA | **a atribuir** | P-SAN3-00-IGNORE-GLOBAL-POR-NOME-DENTRO-DOS-REINCLUIDOS (2026-09-21) — dentro dos diretó |
| `P-SAN3-01B-CABECALHO-OS-DIVERGE-DA-REFERENCIA` | 10242 | BAIXA | sim | P-SAN3-01B-CABECALHO-OS-DIVERGE-DA-REFERENCIA (2026-10-02) — o cabeçalho da lista de OS  |
| `P-SAN3-05-LACO-POR-TENANT-DUPLICADO` | 10258 | BAIXA | sim | P-SAN3-05-LACO-POR-TENANT-DUPLICADO (2026-10-03) — dois laços confiados pelo ratchet — B |
| `P-OS-FILTRAR-EXPORTAR` | 10373 | MÉDIA | sim | P-OS-FILTRAR-EXPORTAR (2026-10-08) — a lista de OS não tem Filtrar nem Exportar, que as  |
| `P-SAN3-05-T15-TETO-DE-RELOGIO` | 10576 | MÉDIA | sim | P-SAN3-05-T15-TETO-DE-RELOGIO (2026-10-09) — o T15 reprova por tempo de máquina sob carg |
| `P-SAN3-06B-MODULOS-DA-ORG-SEM-PORTA-E-SEM-PERSISTENCIA` | 10609 | MÉDIA | sim | P-SAN3-06B-MODULOS-DA-ORG-SEM-PORTA-E-SEM-PERSISTENCIA (2026-10-09) — módulos por organi |
| `P-SAN3-06B-PLANOS-SEM-ENDPOINT` | 10639 | MÉDIA | sim | P-SAN3-06B-PLANOS-SEM-ENDPOINT (2026-10-09) — catálogo comercial sem rota — MÉDIA |
| `P-SAN3-06B-CLOUD-BILLING-ESCRITA` | 10647 | ALTA | sim | P-SAN3-06B-CLOUD-BILLING-ESCRITA (2026-10-09) — escrita cloud aguarda definição de produ |
| `P-SAN3-06B-E2E-PLATAFORMA-DEFASADO` | 10671 | BAIXA | sim | P-SAN3-06B-E2E-PLATAFORMA-DEFASADO (2026-10-09) — cenário Playwright espera console anti |
| `P-CLOUD-BILLING-ORG-SISTEMA` | 10700 | MÉDIA | sim | P-CLOUD-BILLING-ORG-SISTEMA (2026-10-10) — o rateio do Cloud Billing pode cobrar a organ |
| `P-O6R-B04-DIVERGENCIA-ESCOPO-TESTE-ISOLAMENTO` | 10768 | BAIXA | sim | P-O6R-B04-DIVERGENCIA-ESCOPO-TESTE-ISOLAMENTO (2026-09-18) — um teste de rota fora da li |
| `P-TRC-FORMA-QUATRO-OU-SETE` | 10879 | ALTA | sim | P-TRC-FORMA-QUATRO-OU-SETE (2026-10-10) — conflito §A2 entre a forma do Traccar na decis |
| `P-TRC-AWS-FLY-PRAZO` | 10891 | ALTA | sim | P-TRC-AWS-FLY-PRAZO (2026-10-10) — escolha AWS × Fly, que o registro pôs antes do Dia 1  |
| `P-TRC-CONVIVENCIA-APP` | 10900 | ALTA | sim | P-TRC-CONVIVENCIA-APP (2026-10-10) — app e Traccar disputam o mesmo "último ponto" do té |
| `P-TRC-ATRIBUICAO-PRODUTO` | 10911 | MÉDIA | sim | P-TRC-ATRIBUICAO-PRODUTO (2026-10-10) — o que a atribuição por despacho mostra e esconde |
| `P-O6R06-A10-LIMPEZA-FK-INTERMITENTE` | 11004 | MÉDIA | sim | P-O6R06-A10-LIMPEZA-FK-INTERMITENTE (2026-10-10) — o A10 de `o6r06-usage-atomic-db` falh |
| `P-TRC-PLANO-V22` | 11034 | MÉDIA | sim | P-TRC-PLANO-V22 (2026-10-11) — o plano do Traccar precisa da v2.2 com as decisões do don |
| `P-OWNER-PORTAL-POW-TESTE-PROBABILISTICO` | 11041 | BAIXA | sim | P-OWNER-PORTAL-POW-TESTE-PROBABILISTICO (2026-10-10) — o teste de PoW falha 1 vez em 256 |
| `P-TRC-MODELOS-RASTREADOR` | 11066 | — | **a atribuir** | P-TRC-MODELOS-RASTREADOR (2026-10-11) — os modelos de rastreador da operação (F-9) — FEC |
| `P-TRC-PORTA-WEB-8080-8082` | 11076 | — | **a atribuir** | P-TRC-PORTA-WEB-8080-8082 (2026-10-11) — divergência de porta da web do Traccar no overl |
| `P-O6R-07C-APP-RECUSA-PERMANENTE-SEM-SAIDA` | 11081 | MÉDIA | sim | P-O6R-07C-APP-RECUSA-PERMANENTE-SEM-SAIDA (2026-10-10) — ação que o servidor recusa de f |
| `P-O6R-07CA-DB-FORA-DA-LISTA-CI` | 11101 | MÉDIA | sim | P-O6R-07CA-DB-FORA-DA-LISTA-CI (2026-10-10) — a suíte `tests/o6r07c-subresource-scope-db |
| `P-O6R-B03-UUID-PATTERN-INVALIDO` | 11143 | ALTA | sim | P-O6R-B03-UUID-PATTERN-INVALIDO (2026-10-11) — a regex de UUID do módulo de despesa recu |
| `P-O6R-B03-EVENTO-DE-ITEM-VIOLA-FK` | 11149 | ALTA | sim | P-O6R-B03-EVENTO-DE-ITEM-VIOLA-FK (2026-10-11) — o evento de sync do item apontava o ITE |
| `P-O6R-B03-COMPATIBILIDADE-LEGADA` | 11154 | CRÍTICA | sim | P-O6R-B03-COMPATIBILIDADE-LEGADA (2026-10-11) — recibo gravado pela versão anterior (cha |
| `P-O6R-B03-PROVA-DE-REPLAY-POR-ATOR` | 11160 | ALTA | sim | P-O6R-B03-PROVA-DE-REPLAY-POR-ATOR (2026-10-11) — a prova de replay de um ator não pode  |
| `P-O6R-B03-FILA-POR-USUARIO` | 11166 | CRÍTICA | sim | P-O6R-B03-FILA-POR-USUARIO (2026-10-11) — a fila do app é por aparelho e organização: a  |
| `P-O6R-B03-CONTRATO-CONFLITO-POR-ACAO` | 11179 | MÉDIA | sim | P-O6R-B03-CONTRATO-CONFLITO-POR-ACAO (2026-10-11) — o app precisa consumir o conflito po |
| `P-O6R-B03-APP-RECEIPT-ATTACH-NAO-SUPORTADO` | 11188 | CRÍTICA | sim | P-O6R-B03-APP-RECEIPT-ATTACH-NAO-SUPORTADO (2026-10-11) — o app enfileira `expense_recei |
| `P-RDV-COMPROVANTE-SEM-UPLOAD` | 11196 | MÉDIA | sim | P-RDV-COMPROVANTE-SEM-UPLOAD (2026-11-09) — o comprovante da despesa fica no aparelho at |
| `P-O6R-07CB-EMENDA-DECISOES` | 11289 | ALTA | sim | P-O6R-07CB-EMENDA-DECISOES (2026-10-15) — o plano do 07c-b precisa das três respostas do |
| `P-CONFLITO-INICIO-ATENDIMENTO` | 11354 | ALTA | sim | P-CONFLITO-INICIO-ATENDIMENTO (2026-10-17) — duas decisões do dono dizem onde começa o " |
| `P-TRC-DEMO-LOGIN-SEM-ORG-INERTE` | 11580 | BAIXA | sim | P-TRC-DEMO-LOGIN-SEM-ORG-INERTE (2026-10-18) — na demo do Traccar, o login sem organizaç |
| `P-CI-PSQL18-IMAGEM` | 11589 | ALTA | sim | P-CI-PSQL18-IMAGEM (2026-10-19) — `ubuntu-latest` virou ubuntu-26.04 com psql 18 e o job |
| `P-DASH-PERFIL-TROCA-CLIQUE-SEM-TESTE` | 11607 | BAIXA | sim | P-DASH-PERFIL-TROCA-CLIQUE-SEM-TESTE (2026-10-19) — a navegação depois da troca de organ |
| `P-DASH-PERFIL-STATUS-FORA-DO-LITERAL` | 11623 | BAIXA | sim | P-DASH-PERFIL-STATUS-FORA-DO-LITERAL (2026-10-20) — a linha de status da P-DASH-PERFIL-T |
| `P-SAN3-02-OS-NAO-TRAVADA` | 11638 | BAIXA | sim | P-SAN3-02-OS-NAO-TRAVADA (2026-10-19) — cancelar a OS durante um faturamento em voo cont |
| `P-SAN3-02-PAI-CANCELADO` | 11646 | CRÍTICA | sim | P-SAN3-02-PAI-CANCELADO (2026-10-19) — original cancelado por status continua sendo o pa |
| `P-SAN3-02-TELA-DELTA` | 11675 | MÉDIA | sim | P-SAN3-02-TELA-DELTA (2026-10-19) — a tela de faturar não mostra complementares nem repe |
| `P-TRC02-LIMITADOR-POR-ROTA` | 11698 | MÉDIA | sim | P-TRC02-LIMITADOR-POR-ROTA (2026-10-20) — evento e posição com limitador e concorrência  |
| `P-SAN3-20-DELETE-TITULO-COM-CHEQUE` | 11834 | BAIXA | sim | P-SAN3-20-DELETE-TITULO-COM-CHEQUE (2026-10-24) — título com cheque pendente pode ser ap |
| `P-SAN3-20-RESUMO-CHEQUE-VINCULADO` | 11841 | BAIXA | sim | P-SAN3-20-RESUMO-CHEQUE-VINCULADO (2026-10-24) — KPI pode somar título e cheque pendente |
| `P-SAN3-12A-PLANO-FALSIFICADO-ESCOPO` | 11879 | CRÍTICA | sim | P-SAN3-12A-PLANO-FALSIFICADO-ESCOPO (2026-10-25) — o PERMITIDO do 12a não cobre o que as |
| `P-SAN3-12-REFERENCIA-FINANCEIRO-3OPCOES-CHEQUE` | 11910 | BAIXA | sim | P-SAN3-12-REFERENCIA-FINANCEIRO-3OPCOES-CHEQUE (2026-10-25) — a referência de 16/10 list |
| `P-WO-LEITURAS-TENANT-WIDE-TECNICO` | 11986 | CRÍTICA | sim | P-WO-LEITURAS-TENANT-WIDE-TECNICO (2026-10-25) — o técnico ainda LÊ OS e despachos de co |
| `P-MOBILE-SYNC-FAILED-SEM-DESCARTE` | 12004 | MÉDIA | sim | P-MOBILE-SYNC-FAILED-SEM-DESCARTE (2026-10-25) — ação failed e tipos não replayados não  |
| `P-MOBILE-MATERIAL-SEM-REPLAY` | 12030 | CRÍTICA | sim | P-MOBILE-MATERIAL-SEM-REPLAY (2026-10-25) — work_order_material.add fica pending para se |
| `P-O6R11-TEXTOS-FORA-DE-D-T` | 12084 | CRÍTICA | sim | P-O6R11-TEXTOS-FORA-DE-D-T (2026-11-02) — textos de falha sem acento fora dos arquivos d |
| `P-MOBILE-MATERIAL-E-FILA-NAO-ATOMICOS` | 12133 | ALTA | sim | P-MOBILE-MATERIAL-E-FILA-NAO-ATOMICOS (2026-09-18) — `addSelection` grava N materiais e  |
| `P-MOBILE-TELEMETRIA-TESTE-16-INSTAVEL` | 12278 | BAIXA | sim | P-MOBILE-TELEMETRIA-TESTE-16-INSTAVEL (2026-10-25) — o teste 16 da telemetria falha por  |
| `P-SAN3-12B-BUSCA-TABELA-TITULOS` | 12384 | BAIXA | sim | P-SAN3-12B-BUSCA-TABELA-TITULOS (2026-10-27) — a busca da barra da tabela de títulos da  |
| `P-FINANCE-SUMMARY-ADAPTER-NUM-ZERO` | 12394 | BAIXA | sim | P-FINANCE-SUMMARY-ADAPTER-NUM-ZERO (2026-10-27) — o adaptador do resumo financeiro devol |
| `P-SAN3-12B-R4B-TRAVA-RODADA-SEM-TESTE` | 12404 | BAIXA | sim | P-SAN3-12B-R4B-TRAVA-RODADA-SEM-TESTE (2026-10-28) — a trava de rodada do `/aggregate` ( |
| `P-SAN3-12B-KPI-PRESSED-COM-CONTA` | 12409 | BAIXA | sim | P-SAN3-12B-KPI-PRESSED-COM-CONTA (2026-10-28) — o indicador "A conciliar" publica `aria- |
| `P-SAN3-12B-PERFIL-SEM-ENTRIES-READ-VAZIO` | 12414 | BAIXA | sim | P-SAN3-12B-PERFIL-SEM-ENTRIES-READ-VAZIO (2026-10-28) — perfil com `finance:read` e sem  |
| `P-SAN3-12B-PAGER-ROTULO-FILTRADO` | 12419 | BAIXA | sim | P-SAN3-12B-PAGER-ROTULO-FILTRADO (2026-10-28) — o rótulo do paginador mistura a contagem |
| `P-COBRANCA-PERGUNTAS-P1-P6` | 12472 | — | sim | P-COBRANCA-PERGUNTAS-P1-P6 (2026-10-31) — seis respostas do dono necessárias para a cobr |
| `P-COBRANCA-ADAPTADORES-1-MAIS-1` | 12485 | — | sim | P-COBRANCA-ADAPTADORES-1-MAIS-1 (2026-10-31) — quantidade de integrações no portão |
| `P-B-RDV-COMPROVANTE` | 12491 | — | sim | P-B-RDV-COMPROVANTE (2026-10-31) — envio do comprovante de despesa sem plano |
| `P-SAN303-TAG-DESCONHECIDA` | 12628 | — | sim | P-SAN303-TAG-DESCONHECIDA (2026-11-03) — destino de tag não reconhecida no rateio direto |
| `P-SAN3-19-PLACEHOLDER-CHAVE-CRUA` | 12794 | BAIXA | sim | P-SAN3-19-PLACEHOLDER-CHAVE-CRUA (2026-11-03) — placeholder do app mostra a chave crua d |
| `P-ASS-MEDICAO-FRANQUIA` | 12847 | ALTA | sim | P-ASS-MEDICAO-FRANQUIA (2026-11-03) — franquia sem medição diária por organização — ALTA |
| `P-ASS-DEMONSTRATIVO` | 12854 | ALTA | sim | P-ASS-DEMONSTRATIVO (2026-11-03) — demonstrativo mensal e baixa da assinatura inexistent |
| `P-ASS-CANAL-DESLIGADO` | 12861 | ALTA | sim | P-ASS-CANAL-DESLIGADO (2026-11-03) — canal de pagamento e nota, cofre e webhooks ainda n |
| `P-ASS-VISAO-DO-CLIENTE` | 12869 | ALTA | sim | P-ASS-VISAO-DO-CLIENTE (2026-11-03) — cliente sem rota e tela honestas da assinatura — A |
| `P-ASS-RASTREAMENTO-NAO-COBRADO` | 12879 | ALTA | sim | P-ASS-RASTREAMENTO-NAO-COBRADO (2026-11-04) — rastreamento aprovado como item próprio ai |
| `P-ASS-USAGE-HISTORY-X-P12` | 12906 | BAIXA | sim | P-ASS-USAGE-HISTORY-X-P12 (2026-11-14) — a rota de tendência entregava ao cliente o que  |
| `P-SMOKE-LINHA-NO-LIMITE-DO-WINDOWS` | 12964 | MÉDIA | sim | P-SMOKE-LINHA-NO-LIMITE-DO-WINDOWS (2026-11-15) — a linha do `test:smoke` está a 51 cara |
| `P-MOBILE-SYNC-ESTOQUE-TIPOS` | 13064 | ALTA | sim | P-MOBILE-SYNC-ESTOQUE-TIPOS (2026-11-04) — tipos de ação de estoque do app não batem com |
| `P-OS-TIPO-GUINCHO-PRESTADOR` | 13093 | BAIXA | sim | P-OS-TIPO-GUINCHO-PRESTADOR (2026-11-04) — a OS não tem tipo de serviço próprio — BAIXA  |
| `P-MOBILE-SEM-PERMISSAO-INTERNET-RELEASE` | 13138 | ALTA | sim | P-MOBILE-SEM-PERMISSAO-INTERNET-RELEASE (2026-11-04) — o APK de release não declarava ac |
| `P-ASS03-VEICULOS-SEM-DB` | 13170 | BAIXA | sim | P-ASS03-VEICULOS-SEM-DB (2026-11-06) — o SQL real de veículos não tem variante `-db` — B |
| `P-ASS02-TRILHA-PLATAFORMA-EM-MEMORIA` | 13229 | MÉDIA | sim | P-ASS02-TRILHA-PLATAFORMA-EM-MEMORIA (2026-11-08) — a trilha de plataforma do serviço de |
| `P-ASS08-OBX5-EAGER-E-CANCEL` | 13357 | MÉDIA | sim | P-ASS08-OBX5-EAGER-E-CANCEL (2026-11-09) — R-OBX-5 partes (i) e (iii): marcação eager na |
| `P-ASS08-MUTATE-SEM-GUARDA` | 13394 | ALTA | sim | P-ASS08-MUTATE-SEM-GUARDA (2026-11-10) — o `#mutate` da outbox atualiza por id sem confe |
| `P-ASS08-RECONSULTA-SEM-VALOR` | 13402 | MÉDIA | sim | P-ASS08-RECONSULTA-SEM-VALOR (2026-11-10) — a reconsulta por referência devolve só `{ ch |
| `P-ASS08-RECUPERADA-SEM-COBRANCA` | 13409 | MÉDIA | sim | P-ASS08-RECUPERADA-SEM-COBRANCA (2026-11-10) — o desfecho `recovered` não grava `subscri |
| `P-UPLOAD-ARMAZENAMENTO-EFEMERO` | 13439 | — | sim | P-UPLOAD-ARMAZENAMENTO-EFEMERO (2026-11-10) — a evidência móvel guardada pelo servidor f |
| `P-USERS-DESATIVADO-TOKEN-MOBILE` | 13455 | CRÍTICA | sim | P-USERS-DESATIVADO-TOKEN-MOBILE (2026-11-10) — token anterior à desativação ainda alcanç |
| `P-B-ASS-08c-OBRIGACOES-DA-08b` | 13497 | ALTA | sim | P-B-ASS-08c-OBRIGACOES-DA-08b (2026-11-10) — bloco futuro `B-ASS-08c`, com as formas e o |
| `P-CONTRATO-EMENDA-P5-P8C` | 13513 | ALTA | sim | P-CONTRATO-EMENDA-P5-P8C (2026-11-10) — a P5 e o P8(c) do §C7.7 precisam entrar no CLAUD |
| `P-USERS-SEG-TOKEN-ANTERIOR-A-TROCA` | 13533 | BAIXA | sim | P-USERS-SEG-TOKEN-ANTERIOR-A-TROCA (2026-11-11) — o access token INTEIRO emitido antes d |
| `P-SAN3-08-APPROVE-OS-NAO-ATOMICA` | 13571 | MÉDIA | sim | P-SAN3-08-APPROVE-OS-NAO-ATOMICA (2026-11-11) — falha no meio da aprovação gera OS em do |
| `P-ASS08C-TRUST-PROXY` | 13615 | CRÍTICA | sim | P-ASS08C-TRUST-PROXY (2026-11-11) — sem `trust proxy`, o bloqueio por IP do webhook vale |
| `P-ASS08C-COTA-IP-BLOQUEADO` | 13623 | MÉDIA | sim | P-ASS08C-COTA-IP-BLOQUEADO (2026-11-11) — IP já bloqueado ainda consome a cota global do |
| `P-ASS08C-NOTA-DA-BAIXA-MANUAL` | 13631 | ALTA | sim | P-ASS08C-NOTA-DA-BAIXA-MANUAL (2026-11-11) — baixa/estorno manuais sem intenção de nota, |
| `P-ASS08C-TROCA-DE-PROVEDOR-DE-NOTA` | 13640 | MÉDIA | sim | P-ASS08C-TROCA-DE-PROVEDOR-DE-NOTA (2026-11-11) — `invoice_issue` nunca tentada presa ao |
| `P-ASS08C-REEMISSAO-APOS-REPAGAMENTO` | 13646 | ALTA | sim | P-ASS08C-REEMISSAO-APOS-REPAGAMENTO (2026-11-11) — repagar depois de um estorno total nã |
| `P-ASS08C-NOTA-PRESA-EM-PROCESSAMENTO` | 13653 | MÉDIA | sim | P-ASS08C-NOTA-PRESA-EM-PROCESSAMENTO (2026-11-11) — `invoice_cancel` em `NEEDS_REVIEW in |
| `P-ASS08C-NOTA-PENDENTE-POR-ERRO-DE-VALIDACAO` | 13660 | BAIXA | sim | P-ASS08C-NOTA-PENDENTE-POR-ERRO-DE-VALIDACAO (2026-11-11) — nota `pending` que o provedo |
| `P-ASS08-ZUMBI-ORFA-NOTA` | 13667 | BAIXA | sim | P-ASS08-ZUMBI-ORFA-NOTA (2026-11-11) — trabalhador vivo além do tempo de órfã ainda pode |
| `P-APP-ANTIGO-INICIAR-ROTA-DE-AGENDADA` | 13683 | MÉDIA | sim | P-APP-ANTIGO-INICIAR-ROTA-DE-AGENDADA (2026-11-11) — o app antigo recusa "Iniciar rota"  |
| `P-CONF530-01-TESTE-DONO-LEITURA-NA-TRAVA` | 13808 | MÉDIA | sim | P-CONF530-01-TESTE-DONO-LEITURA-NA-TRAVA (2026-11-11) — a leitura do status na mesma ins |
| `P-CONF530-02` | 13816 | BAIXA | sim | P-CONF530-02 (2026-11-11) — comentário de `StatementInvoiceRepository.beginIssue` desatu |
| `P-CONF530-03` | 13824 | BAIXA | sim | P-CONF530-03 (2026-11-11) — 3 caminhos do conserto do #530 fora da letra do PERMITIDO —  |
| `P-ASS08C-DOC-E-COMENTARIO-NOTA-VIVA` | 13883 | BAIXA | sim | P-ASS08C-DOC-E-COMENTARIO-NOTA-VIVA (2026-11-11) — o documento e um comentário dizem "no |
| `P-SAN3-07-APP-NOME-TECNICO-OFFLINE` | 13922 | MÉDIA | sim | P-SAN3-07-APP-NOME-TECNICO-OFFLINE (2026-11-11) — o app de campo mostra "Tenant Demo" e  |
| `P-MOBILE-GATE-CHAVE-FORA-DO-CATALOGO` | 14045 | CRÍTICA | sim | P-MOBILE-GATE-CHAVE-FORA-DO-CATALOGO (2026-11-11) — 4 telas do app pedem permissão que o |
| `P-MOBILE-ESTOQUE-MODULO-SEMENTE` | 14239 | CRÍTICA | **a atribuir** | P-MOBILE-ESTOQUE-MODULO-SEMENTE (2026-11-11) — o módulo de estoque do app tem uma segund |
| `P-SAN3-18-PORTA-DE-MODULO-POR-ORG` | 14266 | MÉDIA | sim | P-SAN3-18-PORTA-DE-MODULO-POR-ORG (2026-11-11) — não existe porta real para ligar ou des |
| `P-SAN3-18-TELA-MODULOS-DA-ORG-ENGANA` | 14276 | CRÍTICA | sim | P-SAN3-18-TELA-MODULOS-DA-ORG-ENGANA (2026-11-11) — a tela de módulos da organização mos |
| `P-SAN3-18-NAV-PROVISIONING-LISTA-LITERAL` | 14360 | ALTA | sim | P-SAN3-18-NAV-PROVISIONING-LISTA-LITERAL (2026-11-11) — `tests/navigation-provisioning.t |
| `P-MOBILE-CODEC-FILA-STATUS-CRU` | 14483 | BAIXA | sim | P-MOBILE-CODEC-FILA-STATUS-CRU (2026-09-19) — a fila offline manda ao backend três statu |
| `P-AMBIENTE-VAULT-ROUTES-SOB-CARGA` | 14541 | BAIXA | sim | P-AMBIENTE-VAULT-ROUTES-SOB-CARGA (2026-11-11) — `npm test` local trava em `ass-05-vault |
| `P-B-O6R-09-ATRIBUICAO-FORA-DA-TX` | 14562 | MÉDIA | sim | P-B-O6R-09-ATRIBUICAO-FORA-DA-TX (2026-11-11) — a OS aceita a atribuição e a transação-m |
| `P-B-O6R-09-RATCHET-T13-NOVA-CHAVE` | 14605 | ALTA | sim | P-B-O6R-09-RATCHET-T13-NOVA-CHAVE (2026-11-11) — o desenho da fatia 6 cria 1 chave nova  |
| `P-B-O6R-09-TRAVA-PRISMA-REGISTRO` | 14612 | MÉDIA | sim | P-B-O6R-09-TRAVA-PRISMA-REGISTRO (2026-11-11) — a escolha (a) ou (b) da trava de `prisma |
| `P-B-O6R-09-ARNES-DDL-CICLO-ENTRE-SUITES` | 14624 | MÉDIA | sim | P-B-O6R-09-ARNES-DDL-CICLO-ENTRE-SUITES (2026-11-11) — gatilho temporário de suíte irmã  |
| `P-B-O6R-09-DDL-NA-IMPLANTACAO-ESPERA-20S` | 14643 | BAIXA | sim | P-B-O6R-09-DDL-NA-IMPLANTACAO-ESPERA-20S (2026-11-11) — migração com DDL em `work_orders |
| `P-DB-FUSO-DA-CONEXAO` | 14681 | ALTA | sim | P-DB-FUSO-DA-CONEXAO (2026-11-12) — toda data gravada pelo Prisma pode ficar deslocada p |
| `P-LOGIN-READINESS-VAZA-HOST-NO-ERRO` | 14717 | ALTA | sim | P-LOGIN-READINESS-VAZA-HOST-NO-ERRO (2026-11-13) — no erro de conexão real, a sonda de l |
| `P-554-BACKEND-POSTGRES-TRAVOU-1-DE-3` | 14738 | MÉDIA | sim | P-554-BACKEND-POSTGRES-TRAVOU-1-DE-3 (2026-11-13) — o job `backend-postgres` travou uma  |
| `P-CI-O6R12-DRILL-TMP-SOME-E-TRAVA` | 14746 | ALTA | sim | P-CI-O6R12-DRILL-TMP-SOME-E-TRAVA (2026-11-13) — o job `backend` trava no drill do B-O6R |
| `P-15A-F4UI-TELA-SEM-DONO` | 14770 | BAIXA | sim | P-15A-F4UI-TELA-SEM-DONO (2026-11-12) — a F4ui do estoque do técnico (tela contra a maqu |
| `P-SAN3-08-LIMPEZA-VARRE-TABELAS-ALHEIAS` | 14849 | — | **a atribuir** | P-SAN3-08-LIMPEZA-VARRE-TABELAS-ALHEIAS (2026-11-12) — a limpeza do `san3-08` varre tabe |
| `P-PORTAO-ITEM-GATE-CHAVE` | 14932 | — | sim | P-PORTAO-ITEM-GATE-CHAVE (2026-11-12) — acrescentar a P-MOBILE-GATE-CHAVE-FORA-DO-CATALO |
| `P-PAINEL-HORA-DA-MEDICAO` | 14941 | BAIXA | sim | P-PAINEL-HORA-DA-MEDICAO (2026-11-13) — a hora da medição da Codex ficava em branco e o  |
| `P-MATERIAL-LACO-G-SEM-RECEITA` | 14963 | ALTA | sim | P-MATERIAL-LACO-G-SEM-RECEITA (2026-11-13) — o laço G do `o6r07c-subresource-scope` não  |
| `P-MATERIAL-RC4B-SEM-FATIA` | 14979 | MÉDIA | sim | P-MATERIAL-RC4B-SEM-FATIA (2026-11-13) — o RC4b do plano (contrato Dart × TS do material |
| `P-SAN3-ITEM-63-DUPLICADO` | 14987 | BAIXA | sim | P-SAN3-ITEM-63-DUPLICADO (2026-11-13) — o número 63 do §4.1 do `PLANO_SAN3.md` foi dado  |
| `P-557-PRECONDICAO-CAMPOS-OPCIONAIS` | 15002 | MÉDIA | sim | P-557-PRECONDICAO-CAMPOS-OPCIONAIS (2026-11-13) — a precondição de enable aceita a ausên |
| `P-FRONT-TESTE-FORA-DO-SMOKE` | 15221 | BAIXA | sim | P-FRONT-TESTE-FORA-DO-SMOKE (2026-11-13) — nada impede que um teste do front fique fora  |
| `P-ASS08C-REVISAO-SEM-SAIDA-COBRANCA-DESCONHECIDA` | 15321 | MÉDIA | sim | P-ASS08C-REVISAO-SEM-SAIDA-COBRANCA-DESCONHECIDA (2026-11-14) — uma cobrança desconhecid |
| `P-ASS08C-RECOBRANCA-APOS-ESTORNO` | 15330 | MÉDIA | sim | P-ASS08C-RECOBRANCA-APOS-ESTORNO (2026-11-14) — depois de um estorno total e do refecham |
| `P-ASS08C-ORFA-RECONSULTA-ABORTA-RODADA` | 15340 | ALTA | sim | P-ASS08C-ORFA-RECONSULTA-ABORTA-RODADA (2026-11-14) — a falha da reconsulta da órfã abor |
| `P-ASS08C-POSSE-NAO-COBRE-O-POST` | 15349 | MÉDIA | sim | P-ASS08C-POSSE-NAO-COBRE-O-POST (2026-11-14) — a posse confirmada antes do POST não alca |
| `P-ASS08-REVERSAO-CREDITO-APLICADO` | 15366 | ALTA | sim | P-ASS08-REVERSAO-CREDITO-APLICADO (2026-11-14) — o estorno do pagamento que gerou um cré |
| `P-DONO-LINHA-DO-APP-48-OU-44` | 15416 | — | sim | P-DONO-LINHA-DO-APP-48-OU-44 (2026-11-14) — no app, a linha que abre o detalhe fica com  |
| `P-MOBILE-ESTOQUE-REPLAY-SEM-ROTA` | 15431 | ALTA | sim | P-MOBILE-ESTOQUE-REPLAY-SEM-ROTA (2026-11-14) — Nova Entrada e Nova Saída do app entram  |
| `P-MOBILE-ESTOQUE-SEM-ENTRADA-NA-NAVEGACAO` | 15456 | MÉDIA | sim | P-MOBILE-ESTOQUE-SEM-ENTRADA-NA-NAVEGACAO (2026-11-14) — a tela Estoque do app só abre p |
| `P-TESTE-VAULT-ROUTES-FILHO-ORFAO` | 15465 | BAIXA | sim | P-TESTE-VAULT-ROUTES-FILHO-ORFAO (2026-11-14) — o `ass-05-vault-routes` não mata o servi |
| `P-ASS12-PULO-SEM-AVISO` | 15488 | MÉDIA | **a atribuir** | P-ASS12-PULO-SEM-AVISO (2026-11-14) — organização pulada por `addon_without_price` não a |
| `P-ASS08C-CANCELADA-FORA-DA-LISTA` | 15546 | CRÍTICA | sim | P-ASS08C-CANCELADA-FORA-DA-LISTA (2026-11-14) — um cancelamento que cai em `charge_not_l |
| `P-ASS08-TRILHA-DO-DESPACHO-SEM-DESTINO` | 15556 | MÉDIA | sim | P-ASS08-TRILHA-DO-DESPACHO-SEM-DESTINO (2026-11-14) — as trilhas do despacho não chegam  |
| `P-APP-SEM-RENOVACAO-DE-TOKEN` | 15795 | ALTA | sim | P-APP-SEM-RENOVACAO-DE-TOKEN (2026-11-14) — o app mostra "Sessão expirada" 16 min depois |
| `P-APP-401-FICA-SINCRONIZANDO` | 15812 | BAIXA | sim | P-APP-401-FICA-SINCRONIZANDO (2026-11-14) — depois do 401 da rotação de sessão, a ação d |
| `P-ASS08C1B-CC6-MAPEAR-UNKNOWN` | 15859 | BAIXA | sim | P-ASS08C1B-CC6-MAPEAR-UNKNOWN (2026-11-14) — a tabela do cancelamento do `B-ASS-08c1b` p |
| `P-567-VER-DEMONSTRATIVO` | 16047 | BAIXA | sim | P-567-VER-DEMONSTRATIVO (2026-11-15) — o detalhe da organização na tela de custos não ab |
| `P-ASS08C-ESTORNO-MANUAL-SEM-COBRANCA` | 16055 | BAIXA | sim | P-ASS08C-ESTORNO-MANUAL-SEM-COBRANCA (2026-11-15) — depois de quitar à mão (a cobrança é |
| `P-ASS08C-COBRANCA-DESCONHECIDA-SEM-SAIDA` | 16063 | BAIXA | sim | P-ASS08C-COBRANCA-DESCONHECIDA-SEM-SAIDA (2026-11-15) — a cobrança em estado desconhecid |
| `P-567-POR-GRUPO-SEM-NOME-924` | 16244 | BAIXA | sim | P-567-POR-GRUPO-SEM-NOME-924 (2026-11-14) — na aparência C a 924×540, a lista "Por grupo |
| `P-568-BORDA-EMPATE-ACEITE` | 16481 | BAIXA | sim | P-568-BORDA-EMPATE-ACEITE (2026-11-15) — a borda `<=` do aceite do consentimento não tin |
| `P-08C1C-MAPA-SEM-M-CRIT-CV5` | 16626 | BAIXA | sim | P-08C1C-MAPA-SEM-M-CRIT-CV5 (2026-11-15) — a Emenda 1.1 do 08c1c criou a M-CRIT-CV5 sem  |
| `P-TESTE-VAULT-ROUTES-SERVIDOR-PRESO` | 16633 | CRÍTICA | sim | P-TESTE-VAULT-ROUTES-SERVIDOR-PRESO (2026-11-15) — sob carga, os servidores filhos do `a |
| `P-BILLING-P2028-COMO-400` | 16640 | BAIXA | sim | P-BILLING-P2028-COMO-400 (2026-11-15) — 10 fechamentos concorrentes expiram (P2028) e a  |
| `P-68-PERDEDOR-RELE-401` | 16660 | BAIXA | sim | P-68-PERDEDOR-RELE-401 (2026-11-15) — no app, o perdedor de uma corrida de renovação rel |
| `P-579-LINERULE-NAO-EXAUSTIVA` | 16692 | BAIXA | sim | P-579-LINERULE-NAO-EXAUSTIVA (2026-11-15) — a `LineRule` das linhas `charge_create` não  |
| `P-ASS08C-REQUISITOS-DAS-ABERTURAS` | 16699 | MÉDIA | sim | P-ASS08C-REQUISITOS-DAS-ABERTURAS (2026-11-15) — os requisitos que o #569 deixou "para a |
| `P-T17-FILA-B-CHECAGEM-SEM-PID` | 16788 | BAIXA | sim | P-T17-FILA-B-CHECAGEM-SEM-PID (2026-11-15) — a checagem "R depois de A" do [T-17-FILA-db |
| `P-ASS08C2-ESTORNO-PROVEDOR-PARCIAL-CANCELA-NOTA` | 16867 | MÉDIA | sim | P-ASS08C2-ESTORNO-PROVEDOR-PARCIAL-CANCELA-NOTA (2026-11-16) — o estorno pelo provedor c |
| `P-KPI-APPEND-FLUTTER-OUTRAS` | 16906 | BAIXA | sim | P-KPI-APPEND-FLUTTER-OUTRAS (2026-11-17) — o anexador de histórico de KPI não lê o fim d |
| `P-APP-LOGIN-MULTI-ORG-SEM-ESCOLHA` | 16914 | ALTA | **a atribuir** | P-APP-LOGIN-MULTI-ORG-SEM-ESCOLHA (2026-11-16) — o app não deixa escolher a organização  |
| `P-APP-TROCA-ORG-NAO-TROCA` | 16922 | ALTA | **a atribuir** | P-APP-TROCA-ORG-NAO-TROCA (2026-11-16) — a troca de organização no app não troca — ALTA |
| `P-08C2-CLOSE-POOL-PRESO` | 16979 | MÉDIA | sim | P-08C2-CLOSE-POOL-PRESO (2026-11-17) — 10 fechamentos concorrentes de um demonstrativo n |
| `P-08C2-VARREDURA-MEMORIA-SEM-TESTE` | 16995 | BAIXA | sim | P-08C2-VARREDURA-MEMORIA-SEM-TESTE (2026-11-17) — o corte da varredura na composição em  |
| `P-08C2-GSISO-ANTIGOS` | 17003 | BAIXA | sim | P-08C2-GSISO-ANTIGOS (2026-11-16) — o critério GS-ISO só vale para os arquivos de teste  |
| `P-08C2-LOOKUP-SEM-PROVIDER-ID` | 17011 | BAIXA | sim | P-08C2-LOOKUP-SEM-PROVIDER-ID (2026-11-17) — a reconsulta da nota não preenche o `provid |
| `P-08C2-VARREDURA-MEMORIA-SEM-TESTE` | 17148 | BAIXA | sim | P-08C2-VARREDURA-MEMORIA-SEM-TESTE (2026-11-17) — a composição em memória da varredura n |
| `P-08C2-GSISO-ANTIGOS` | 17156 | BAIXA | sim | P-08C2-GSISO-ANTIGOS (2026-11-17) — seis suítes antigas ainda criam o outbox sem `tenant |
| `P-08C2-LOOKUP-SEM-PROVIDER-ID` | 17164 | BAIXA | sim | P-08C2-LOOKUP-SEM-PROVIDER-ID (2026-11-17) — o `provider_invoice_id` continua nulo depoi |
| `P-TESTE-VAULT-ROUTES-TRAVA-NO-WINDOWS` | 17179 | MÉDIA | sim | P-TESTE-VAULT-ROUTES-TRAVA-NO-WINDOWS (2026-11-17) — o `npm test` local trava sem fim no |
| `P-SAN305-T10-VIRADA-DA-MEIA-NOITE` | 17251 | BAIXA | sim | P-SAN305-T10-VIRADA-DA-MEIA-NOITE (2026-11-18) — o T10–T12 calcula a data antes da meia- |
| `P-PLATAFORMA-PERMISSAO-IGNORADA` | 17259 | ALTA | sim | P-PLATAFORMA-PERMISSAO-IGNORADA (2026-11-17) — a checagem de permissão de plataforma fal |
| `P-APP-ORG-ESCOLHA-SAI` | 17558 | ALTA | sim | P-APP-ORG-ESCOLHA-SAI (2026-11-20) — a tela Seleção de organização e o "Trocar de organi |
| `P-GRUPO-GESTOR-PAINEL` | 17574 | ALTA | sim | P-GRUPO-GESTOR-PAINEL (2026-11-20) — falta o painel do gestor do grupo, com o financeiro |
| `P-GRUPO-EMAIL-MAIUSCULA` | 17729 | BAIXA | **a atribuir** | P-GRUPO-EMAIL-MAIUSCULA (2026-11-21) — a trava do e-mail único no grupo diferencia maiús |
| `P-GRUPO-COMENTARIO-SLA` | 17927 | BAIXA | sim | P-GRUPO-COMENTARIO-SLA (2026-11-22) — comentário dizia o oposto do código — FECHADA |
| `P-APP-ORG-SAIDA-DO-GRUPO-CONCESSOES` | 17956 | ALTA | **a atribuir** | P-APP-ORG-SAIDA-DO-GRUPO-CONCESSOES (2026-11-22) — acessos concedidos caem na saída — FE |
| `P-6970-PORTAO-CRITERIO-NOVO` | 17985 | ALTA | sim | P-6970-PORTAO-CRITERIO-NOVO (2026-11-22) — portão ainda trazia o critério antigo — FECHA |
| `P-PATIO-LIVRO-VAZIO-LIBERA` | 18039 | ALTA | sim | P-PATIO-LIVRO-VAZIO-LIBERA (2026-11-22) — livro vazio liberava sem pagamento — ALTA/GRAV |
| `P-LEILAO-DESERTO-DEPOIS-DO-LOTE` | 18066 | MÉDIA | sim | P-LEILAO-DESERTO-DEPOIS-DO-LOTE (2026-11-23) — rodada em lote não registra leilão desert |
| `P-CLAMAV-BASE-VELHA-NA-SUBIDA` | 18128 | ALTA | sim | P-CLAMAV-BASE-VELHA-NA-SUBIDA (2026-11-23) — antivírus subia com a base velha — FECHADA |
| `P-CLAMAV-IMAGEM-1-4-7` | 18134 | MÉDIA | sim | P-CLAMAV-IMAGEM-1-4-7 (2026-11-23) — subir a imagem 1.4.7 do antivírus — FECHADA |
| `P-FLAKY-L11A-TEARDOWN-TEXT-UUID` | 18140 | MÉDIA | sim | P-FLAKY-L11A-TEARDOWN-TEXT-UUID (2026-11-24) — limpeza de teste confundia `tenant_id` te |
| `P-LEILAO-LOTE-RODADA-COM-RESULTADO` | 18158 | ALTA | sim | P-LEILAO-LOTE-RODADA-COM-RESULTADO (2026-11-24) — preparação e lote aceitam rodada já co |
| `P-LEILAO-AVALIACAO-RODADA-COM-RESULTADO` | 18183 | ALTA | sim | P-LEILAO-AVALIACAO-RODADA-COM-RESULTADO (2026-11-24) — avaliação de rodada com resultado |
| `P-AWS-CLOUDFRONT-CONTA-VERIFICADA` | 18255 | ALTA | sim | P-AWS-CLOUDFRONT-CONTA-VERIFICADA (2026-11-24) — a conta precisava de verificação para c |
| `P-EVIDENCIA-METADADO-EM-MEMORIA` | 18323 | — | sim | P-EVIDENCIA-METADADO-EM-MEMORIA (2026-11-27) — o metadado aceito da evidência e a trilha |
| `P-TESTE-T40-NOME-23-ENDPOINTS` | 18670 | BAIXA | sim | P-TESTE-T40-NOME-23-ENDPOINTS (2026-11-28) — o nome do T40 dizia 23 endpoints, e a asser |
| `P-TESTE-FIXTURE-COM-NOME-DE-PESSOA` | 18677 | BAIXA | sim | P-TESTE-FIXTURE-COM-NOME-DE-PESSOA (2026-11-28) — a fixture do teste do detalhe da organ |
| `P-M10-01-CHAVE-TELA-MAIUSCULA` | 18777 | ALTA | sim | P-M10-01-CHAVE-TELA-MAIUSCULA (2026-12-05) — chave de permissão com maiúscula some do pe |
| `P-IMP-F2B-RODAPE-CORPO` | 18915 | BAIXA | sim | P-IMP-F2B-RODAPE-CORPO (2026-12-06) — corpo da nota de rodapé do termo: 10 pt no acervo, |
| `P-M14-LOTE2-PERGUNTAS-ABERTAS` | 18958 | MÉDIA | sim | P-M14-LOTE2-PERGUNTAS-ABERTAS (2026-12-07) — importador do legado: 14 das 26 perguntas d |
| `P-MAPA-1-4-RESPONDIDAS` | 18985 | — | sim | P-MAPA-1-4-RESPONDIDAS (2026-12-07) — perguntas P-MAPA-1..4 do pacote de mapa AWS respon |
| `P-M02-02-404-ENTRE-ORGS` | 19001 | — | sim | P-M02-02-404-ENTRE-ORGS (2026-12-08) — usuário de outra organização respondia 403 em vez |
| `P-GOV-827-CITACAO-TRUNCADA` | 19062 | BAIXA | sim | P-GOV-827-CITACAO-TRUNCADA (2026-12-11) — §C7 item 18 com a citação do dono incompleta |
| `P-M0210B-TEXTO-PERMISSAO` | 19092 | BAIXA | sim | P-M0210B-TEXTO-PERMISSAO (2026-12-11) — o contrato da correção da vistoria dizia "só ges |
| `P-REG-VOTOS-824` | 19105 | BAIXA | sim | P-REG-VOTOS-824 (2026-12-11) — a pré-revisão e os 2 votos do #824 no registro |
| `P-M01-01-BC-1` | 19122 | — | sim | P-M01-01-BC-1 (2026-12-11) — lacunas de servidor da maquete de Outros destinos e Ordens  |
| `P-08B-ROTA-SO-READ-YARD` | 19162 | BAIXA | sim | P-08B-ROTA-SO-READ-YARD (2026-12-12) — a rota do acervo só abria com a leitura do pátio |
| `P-913-M03-CONTRACT-VERSION` | 19180 | BAIXA | **a atribuir** | P-913-M03-CONTRACT-VERSION (2026-12-16) — a ativação da 06a não incrementou o literal `M |
| `P-917-M02-DTO` | 19186 | BAIXA | **a atribuir** | P-917-M02-DTO (2026-12-16) — a mutação M-02 (`Number.parseFloat` na fronteira DTO) sobre |
| `P-917-PAGINACAO-SQL` | 19192 | BAIXA | **a atribuir** | P-917-PAGINACAO-SQL (2026-12-16) — a listagem fiscal fazia `SELECT *` do universo e pagi |
| `P-CONF3-912-RIPPLE-FORA-PERMITIDO` | 19198 | BAIXA | **a atribuir** | P-CONF3-912-RIPPLE-FORA-PERMITIDO (2026-12-16) — o #912 alterou `tests/authority-credent |
| `P-CONF3-908-ESCOPO-TESTE-FUSO` | 19204 | BAIXA | **a atribuir** | P-CONF3-908-ESCOPO-TESTE-FUSO (2026-12-16) — o #908 alterou `tests/db-fuso-utc-pontos-de |
| `P-CONF3-912-RAMO-DESATUALIZADO` | 19210 | BAIXA | **a atribuir** | P-CONF3-912-RAMO-DESATUALIZADO (2026-12-16) — o ramo do #912 ficou desatualizado da main |
| `P-917-INTEGRAR-MAIN` | 19216 | BAIXA | **a atribuir** | P-917-INTEGRAR-MAIN (2026-12-16) — o #917 precisava integrar a main e revalidar o CI ant |
