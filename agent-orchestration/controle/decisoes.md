# Decisoes

## D-001 - Estrutura documental v1 incorporada

- status: aplicada
- origem: documentacao enviada pelo usuario em 2026-05-07
- impacto: produto, requisitos, backlog e organizacao do repositorio

## D-002 - Repositorio organizado pelo estado real do GitHub

- status: aplicada
- origem: leitura do README e do `package.json` do repositorio oficial
- impacto: documentacao, esqueleto tecnico e organizacao local
- observacao: conflito historico (backend em C) foi preservado em registro, mas baseline vigente foi consolidada como Node.js + TypeScript

## D-003 - Baseline oficial de backend consolidada no repositorio

- status: aplicada
- origem: alinhamento documental e operacional desta execucao
- impacto: README, PRODUCT_CONTEXT, docs de frontend e trilha operacional
- observacao: C permanece apenas como historico, sem efeito na stack atual


## D-004 - Rodada Fase 2 com auto-merge e merge unico (2026-07-02) [Claude Code]

- status: aplicada nesta rodada
- origem: instrucao do usuario
- impacto: nesta rodada o Claude Code executa o ciclo ate o merge (gate = testes verdes),
  com merge UNICO ao final do B-120 e KPIs publicados no mesmo PR. Fora desta rodada,
  vale o gate humano padrao do contrato de blocos.

## D-005 - Rodada BLOCO-AUTO A-D com auto-merge por PR (2026-07-07) [Claude Code]

- status: aplicada nesta rodada
- origem: instrucao do usuario (prompt BLOCO-AUTO v3)
- impacto: execucao automatica A1..D2, 1 item = 1 branch = 1 PR na `main`, merge automatico
  SOMENTE com todos os criterios do plano-mestre §9 verdes (CI incluido). `main` sem branch
  protection; squash + delete branch. Plano em `agent-orchestration/execucao-blocos-A-D/`.
- observacao: KPIs NAO publicados nesta rodada (so apos avaliacao humana, padrao C3 do CLAUDE.md).

## D-006 - Normalizacao do layout de skills do projeto (2026-07-07) [Claude Code]

- status: aplicada em A0
- origem: recon — skills em `.claude/skills/<outer>/<inner>/SKILL.md` (double-nested) nao carregam;
  alvo do prompt e `.claude/skills/<nome>/SKILL.md`.
- impacto: mover para caminho single-level (nome do frontmatter), corrigindo
  `skillflutter-ai-architect`->`flutter-ai-architect`. Versionadas apenas as skills desta iniciativa
  (saas-multi-tenant, ts-frontend-full, ui-ux-pro-max, flutter-expert, flutter-ai-architect,
  erp-techsolutions-code-auditor) + agent `frontend-pixel-master`. Skills genericas nao referenciadas
  ficam untracked.

## D-007 - Reconciliacao "servico completo sem mock" x repo mock-first (2026-07-07) [Claude Code]

- status: aplicada (conflito registrado, sem consolidacao silenciosa — CLAUDE.md A2)
- origem: prompt exige "sem mock/placeholder/constante local"; repo web e mock-first
  (isMockMode + fallback com dados fabricados) em todos os modulos.
- impacto: endpoint real e o caminho primario e unico de dados das telas novas. Estados
  obrigatorios offline/erro usam estado VAZIO + banner de erro, SEM linhas demonstrativas
  fabricadas. Nada novo em `frontend/src/mocks/`. Mantem a forma service->adapter->hook do repo.
- observacao: se o usuario preferir manter o fallback com dados de exemplo (padrao do repo),
  reabrir esta decisao.

## D-008 - C3: Dashboard com agregados reais + simplificacao de paineis (2026-07-07) [Claude Code]

- status: aplicada (registrada para confirmacao humana no gate — CLAUDE.md A2)
- origem: a premissa da tarefa C3 descrevia o dashboard PRE-B-124; o dashboard vigente (B-124)
  derivava KPIs client-side de uma pagina de OS + fan-out de 5 endpoints.
- impacto: C3 substitui a linha de KPIs (antes client-side/fraca) pelo agregado REAL por tenant
  (`GET /api/v1/dashboard/summary`: OS por status, contagens de cadastros, OS criticas, eventos,
  alertas). Paineis Despachos + Status de campo (B-124) preservados dos seus proprios endpoints
  reais. O painel de "aprovacoes pendentes" e o card de "nao lidas" foram removidos do dashboard.
- nao ha perda de feature: notificacoes nao-lidas seguem no shell (badge do topbar/sidebar);
  aprovacoes seguem acessiveis via pagina `/approvals` + item de menu (com badge).
- observacao: se o usuario quiser o painel de aprovacoes de volta NO dashboard, reabrir (restaurar
  o fetch `/approvals/pending` + painel) ou incluir a contagem de aprovacoes no summary.

## D-009 - D1: selecao de viatura/equipe reutiliza o fluxo de assign da OS (2026-07-07) [Claude Code]

- status: aplicada (default consistente com o plano-mestre; sinalizada para confirmacao humana no gate)
- origem: D1 "Mobile: selecao viatura/equipe" precisa de acao/permissao. `work_order.assign` ja existe
  e exige `work_orders:assign`; hoje SO `manager`/`field_dispatcher` (e super/tenant_admin) o possuem —
  `field_technician`/`technician` NAO. O plano-mestre ja apontava reutilizar a rota de assign.
- impacto: a selecao de viatura/equipe estende ADITIVAMENTE o payload de `work_order.assign` (mobile-sync)
  com `vehicle_id`/`team_id` opcionais; backend valida as refs (resolvers B1) e seta as FKs da OS.
  Permissao = `work_orders:assign` -> quem seleciona no mobile e o DESPACHANTE/gestor (nao o tecnico).
- ambiguidade sinalizada: se a regra de negocio for que o TECNICO de campo selecione a propria viatura/
  equipe (papel sem `work_orders:assign`), sera necessaria decisao RBAC nova (permissao/ acao de campo
  dedicada). Como o campo esta coberto pelo default do plano, NAO parei — registro para confirmacao.
- contrato: `docs/mobile-sync-contracts.md` `work_order.assign` ganha `vehicle_id?`/`team_id?` (aditivo) + bump de versao.

## D-010 - F1: km/L derivado no servidor + odometro monotonico + namespace /fleet (2026-07-08) [Claude Code]

- status: aplicada (implementa o plano-mestre F1 e `docs/pd-controle.md` §F1)
- origem: F1 Abastecimento (`FuelLog`) precisa definir onde vive a eficiencia (km/L) e como impedir
  odometro retroativo, sem inventar convencao.
- decisao 1 (R1.1): **km/L NUNCA e armazenado**. E derivado em tempo de leitura a partir da historia
  ordenada do odometro da viatura (`fueled_at -> created_at -> id`): `distanceKm = odometro - anterior`,
  `kmPerLiter = round(distance/liters, 2)`; primeiro registro da viatura -> `null`/"—" (baseline).
  O predecessor considera registros inativos tambem (ancoram a distancia). Exposto so no DTO de leitura.
- decisao 2 (R1.2): **odometro monotonico por viatura** -> criar/editar com `odometro < max(viatura)`
  retorna **422** `FUEL_LOG_INVALID` reason `odometer_regressive` (mensagem PT-BR sob o campo na UI).
- decisao 3: rotas de controle de frota nascem sob **`/fleet/*`** no front (`/fleet/fuel`) e
  `/api/v1/fuel-logs` no back; permissoes novas `fuel_logs:read|create|update` espelham os grants de
  `vehicles:*` (escrita: super/tenant_admin/manager + operator/field_technician; leitura: operacionais +
  auditor + finance; `support` nenhuma) — conforme `navigation-matrix.md`.
- impacto: dinheiro `Decimal(20,6)`, datas `timestamptz`, FK composta `(tenant_id, vehicle_id)` ->
  `vehicles`, RLS ENABLE+FORCE + policy `app.current_tenant_id` inline na migration. Aditivo; sem breaking.
- observacao: se o negocio exigir eficiencia "tanque cheio a tanque cheio" (flag de enchimento total),
  reabrir para adicionar `full_tank boolean` e recalcular so entre enchimentos completos.

## D-011 - F2: maquina de estados de manutencao + disponibilidade da viatura (2026-07-08) [Claude Code]

- status: aplicada (implementa plano-mestre F2 e `docs/pd-controle.md` §F2)
- origem: F2 Manutencao (`MaintenanceOrder`) precisa de maquina de estados, regra de conclusao e de
  como a manutencao torna a viatura indisponivel, sem tocar field-dispatch.
- decisao 1 (R2.1): transicoes restritas (tabela `MAINTENANCE_STATUS_TRANSITIONS` espelhando
  `field-dispatch.validators`): `agendada→{em_execucao,cancelada}`, `em_execucao→{concluida,cancelada}`,
  `concluida`/`cancelada` finais; transicao invalida = **422** `invalid_status_transition`. **Concluir exige
  `cost` + `completed_at`** senao **422** `completion_requires_cost_and_date`.
- decisao 2 (R1.2 cross-entity): `odometer` opcional; quando informado, deve ser >= max odometro da viatura
  entre `maintenance_orders` E `fuel_logs` (reusa leitura read-only da F1) -> **422** `odometer_regressive`.
- decisao 3 (R2.3 disponibilidade): viatura com MO ativa em `em_execucao` = INDISPONIVEL. Guard read-only
  `hasActiveMaintenance` + `assertVehicleAvailable` **apenas em `work-order.service.create()`** (OS nova);
  vincular viatura indisponivel -> **409** `vehicle_in_maintenance`. **field-dispatch/assign intocados**
  (regressao 8/8 verde). O guard "fail-open" em erro do resolver (nao bloqueia OS por falha de leitura).
  - **fronteira de escopo sinalizada:** o fluxo de `work_order.assign` (D1/mobile) NAO passa por esse guard
    (spec dizia "OS nova" + "nao mexer no field-dispatch"). Se o negocio exigir bloquear tambem no assign,
    abrir bloco dedicado (P-013). NAO parei — default consistente com o plano.
- decisao 4 (R2.2): `runMaintenanceDueNotifications` gera `Notification` idempotente (key
  `maintenance_due:<id>`) para preventivas `agendada` vencendo em <=7d; rodar 2x = 1 aviso.
- impacto: dinheiro `Decimal(20,6)`, `timestamptz`, FK composta -> vehicles, RLS inline; aditivo.
  Rotas `/api/v1/maintenance-orders`; perms `maintenance_orders:read|create|update`. Tela `/fleet/maintenance`
  (abas Preventivas/Corretivas/Historico). Pecas consumidas ficam para F7 (sem link morto agora).

## D-012 - F3: maquina de estados de multa + cancelamento admin-only + unicidade do auto (2026-07-08) [Claude Code]

- status: aplicada (implementa plano-mestre F3 e `docs/pd-controle.md` §F3)
- origem: F3 Multas (`Fine`) — maquina de estados, cancelamento restrito, unicidade do numero do auto
  e vinculo opcional de condutor.
- decisao 1 (R3.1): tabela `FINE_STATUS_TRANSITIONS`: `recebida→{em_recurso,paga,cancelada}`,
  `em_recurso→{deferida,indeferida,cancelada}`, `indeferida→{paga,cancelada}`, `deferida→{cancelada}`,
  `paga`/`cancelada` finais; transicao invalida = **422** `invalid_status_transition`.
- decisao 2: **cancelar (`→cancelada`) exige `tenant_admin`/`super_admin`** (checagem de papel do ator no
  service) senao **403** `cancel_requires_admin`. UI esconde "Cancelar" de nao-admin; backend e autoridade.
- decisao 3 (R3.3): `@@unique([tenant_id, numero_auto])` — duplicar no mesmo tenant = **409**
  `duplicate_numero_auto`; mesmo numero em outro tenant = **201** (P6).
- decisao 4 (condutor): `driver_id` opcional, SEM FK dura; validado no service via
  `coreService.getUserForTenant` (usuario do tenant) senao **400** `invalid_driver_reference`. Ids de
  usuario sao `usr_`-prefixados em memoria -> `driver_id` aceito como string limitada (resolver e a
  autoridade de existencia). Viatura obrigatoria (FK composta; 400 se cross-tenant).
- decisao 5 (R3.2): `runFineDueNotifications` idempotente (key `fine_due:<id>`) para multas nao-finais com
  `prazo_recurso`/`prazo_pagamento` em <=7d; rodar 2x = 1 aviso. Prazos coloridos na UI (<=7d ambar,
  vencido vermelho). Pontuacao (`pontos`) informativa, sem calculo de CNH.
- impacto: `Decimal(20,6)` (valor), `timestamptz`, RLS inline; rotas `/api/v1/fines`; perms
  `fines:read|create|update` (operator so leitura; finance escreve). Tela `/fleet/fines`. Aditivo.

## D-013 - F4: status `vencida` derivado + alertas 30/15/7 + unicidade da apolice (2026-07-08) [Claude Code]

- status: aplicada (implementa plano-mestre F4 e `docs/pd-controle.md` §F4)
- origem: F4 Seguros (`InsurancePolicy`) — onde vive `vencida`, como alertar renovacao, unicidade da apolice.
- decisao 1 (R4.1): coluna `status` armazena SO `vigente|cancelada` (default `vigente`); **`vencida` NUNCA e
  armazenada** — e derivada no read por `deriveInsuranceStatus(stored, vigencia_fim, now)` (cancelada se
  cancelada; senao vencida se `vigencia_fim < now`; senao vigente). Transicoes editaveis = `vigente↔cancelada`;
  PATCH/create com `status="vencida"` = **422** `cannot_set_derived_status`. Filtro de lista traduz o status
  derivado (`status=vencida` -> stored vigente + `fim<now`).
- decisao 2 (R4.2): `runInsuranceRenewalNotifications` idempotente por JANELA — chaves
  `insurance:<id>:30d|15d|7d`; uma `Notification` por janela cruzada; rodar 2x = sem duplicatas.
- decisao 3: `@@unique([tenant_id, numero_apolice])` — duplicar mesmo tenant = **409**
  `duplicate_numero_apolice`; outro tenant = **201** (P6). `vigencia_fim > inicio` senao 400. Viatura
  obrigatoria (FK composta).
- decisao 4 (R4.3 ADIADO): indicador "viatura sem apolice vigente" na tela Viaturas + Mapa NAO entra no F4
  (fora do escopo do plano; evita regressao no registry; Mapa e F6). Helper `hasActivePolicy` exportado
  read-only para reuso futuro. Registrado em **P-016**.
- impacto: `Decimal(20,6)` (valor), `timestamptz`, RLS inline; rotas `/api/v1/insurance-policies`; perms
  `insurance_policies:read|create|update` (operator/auditor so leitura; finance escreve). Tela
  `/fleet/insurance` (barra de vigencia). Aditivo.

## D-014 - F5: fotos de dano reusam o STORAGE PROVIDER do checklist, nao a tabela ChecklistAttachment (2026-07-08) [Claude Code]

- status: aplicada (default consistente com a intencao do pd-controle §F5; sinalizada p/ confirmacao humana — A2)
- origem: pd-controle §F5 diz "fotos reusam `ChecklistAttachment` (multipart file+componentId)" e o endpoint
  `POST /mobile/checklist-runs/:runId/attachments`. Mas o modelo `ChecklistAttachment` e HARD-COUPLED a
  `run_id` + `component_id` (FKs compostas obrigatorias p/ ChecklistRun e ChecklistTemplateComponent) — um
  `Damage` NAO tem checklist run. Reusar a tabela/endpoint literalmente exigiria run sintetico por dano
  (acoplamento fragil) ou afrouxar NOT NULLs de uma tabela muito usada (risco de regressao no checklist).
- **conflito (A2):** premissa do pd-controle (reusar a TABELA/endpoint de checklist) x schema real
  (tabela acoplada a run). Registrado, nao resolvido em silencio.
- decisao: F5 reusa o **STORAGE PROVIDER** do checklist (`getDefaultChecklistStorageProvider` +
  `readChecklistStorageConfig` + `parseMultipart...` Busboy, local/s3, checksum SHA-256, allowlist de
  mime/tamanho) — MESMO backend de storage, **SEM storage novo, SEM presigned** (honra recon §1) — atraves
  de uma tabela **`DamageAttachment`** (espelha `ChecklistAttachment`, particionada por `damage_id`) e
  endpoints `POST/GET/GET download` sob `/api/v1/damages/:id/attachments`. Marcador (x,y) opcional guardado
  em coluna dedicada `marker JSONB` no `DamageAttachment` (a figura interativa fica p/ cera/futuro).

## D-015 - F6: mapa real mata o mock (D-007) + grant de seguro ao despachante (2026-07-08) [Claude Code]

- status: aplicada (implementa plano-mestre F6 e `docs/pd-controle.md` §F6)
- origem: o mapa ja consumia as 3 fontes REAIS (`/field-locations/latest`, `/work-orders`,
  `/operations/dispatches` + SSE + polling 30s com cleanup) — a ofensa era o FALLBACK fabricado
  (`operations-map.mock.ts` com pins "Marina Costa"/"Roberto Lima" em modo mock/erro/vazio).
- decisao 1: **matar `operations-map.mock.ts`** e todos os imports; D-007 no mapa: mock -> vazio;
  erro de API -> vazio + razao (retry); resposta vazia legitima = estado vazio orientado
  ("Nenhum operador em campo"), nunca fallback. Fallbacks de enriquecimento (WOs/despachos mock)
  tambem removidos. Condicao do plano satisfeita: as 3 fontes reais JA estavam ligadas.
- decisao 2 (R6.4 + RBAC): o badge "sem seguro" no pin e da LEI (`screen-element-map` §Mapa:
  despachante, gestor), mas F4 nao concedeu `insurance_policies:read` a `field_dispatcher`.
  **Grant aditivo em F6** no `catalog.ts` (so leitura; escrita continua manager/finance/admin).
  Badges gated por permissao no front (sem permissao -> sem badge, sem fetch).
- decisao 3 (R6.1/R6.2): painel lateral por pin (operador -> OS ativa -> `/work-orders/:id`;
  despacho -> `/operations/dispatches`); stale por threshold nomeado (~10min) com alerta
  "ultimo visto ha X"; badges "Em manutencao" (F2, set de `em_execucao`) e "Sem seguro" (F4,
  complemento do set `vigente`), 1 fetch por refresh cada, deep-link para as telas de frota.
- decisao 4 (gap de DTO): `toWorkOrderListDto` nao emitia `vehicleId` na lista `GET /work-orders` —
  sem ele os badges nunca renderizariam em producao (elemento morto = veto da LEI). **Adicao aditiva**
  de `vehicleId` ao DTO de lista (1 linha; regressoes WO 42/42 verdes). O front ja lia defensivamente.
- impacto: frontend + 1 grant no catalogo + 1 campo aditivo no DTO de lista de OS. Aditivo, reversivel.

## D-016 - F7a: estoque core — saldo em transacao, movimento imutavel, rota por id (2026-07-08) [Claude Code]

- status: aplicada (implementa plano-mestre F7/pd-controle §F7; F7 dividido em 2 sub-PRs conforme previsto
  no plano: F7a itens+movimentacoes; F7b ABC+ponto de pedido+contagem)
- decisao 1 (R7.1): **saldo NUNCA e coluna** — `Σ quantidade_sinalizada` calculado em `$transaction`
  (aggregate _sum -> checa -> insere); saida/consumo alem do saldo = **409** `insufficient_balance`.
  DTO de item expoe `saldo` + `belowMin` computados (groupBy por pagina, sem N+1).
- decisao 2: **movimentos IMUTAVEIS** (sem PATCH/DELETE); correcao = movimento de `ajuste` com `reason`
  obrigatorio. Consumo exige `work_order_id` validado no tenant (R7.2); entrada exige `unit_cost`;
  **custo medio movel (R7.3)** recalculado na entrada DENTRO da mesma transacao
  (`novo_avg=(saldo×avg+qtd×custo)/(saldo+qtd)`; saldo<=0 -> avg=custo).
- decisao 3 (UX do ajuste): quantidade sempre positiva no formulario + select "Direcao do ajuste"
  (entrada+/saida−) — evita erro de sinal com decimais pt-BR; sinal derivado no payload (testado).
- decisao 4 (rota do detalhe): a shell estatica usava `/inventory/:sku`; a API real busca por id ->
  rota alterada para **`/inventory/:id`** (aditivo; navegacoes internas ajustadas). Guards das rotas de
  estoque atualizados de `inventory:read` (vocabulario mock) para **`inventory_items:read`** (matriz F7;
  o restante do vocabulario e reconciliado na F11).
- decisao 5: shells estaticas de Estoque (linhas fabricadas "Industria Alfa"/"NF-e 4471") MORTAS (D-007);
  identidade visual preservada. Shells fabricadas de OUTROS blocos (Dispatch/Charges/Financeiro/Invoices/
  Approvals) ficam para seus proprios blocos/F11 — fora do escopo F7a.
- impacto: perms novas `inventory_items:read|create|update` + `stock_movements:read|create`; tabelas
  `inventory_items` + `stock_movements` com RLS; `abc_class`/`cycle_count_id` ja no schema (populados na
  F7b). Aditivo.
- seguranca (allowlist §2.8): DTO NUNCA expoe `file_url`/`storage_key`/bucket/path/base64 — so `id`,
  `file_name`, `mime_type`, `size_bytes`, `created_at` e uma URL de download autenticada. Tenant do ator.
- impacto: aditivo; nova tabela `damages` + `damage_attachments` com RLS; rotas `/api/v1/damages`; perms
  `damages:read|create|update`; tela `/fleet/damages` (lista + modal + detalhe com galeria). Reversivel.
- ambiguidade sinalizada: se o negocio exigir literalmente a mesma tabela/endpoint de checklist, reabrir
  (exigiria refactor do modelo de attachment p/ desacoplar de run) — decisao de arquitetura maior. Nao parei.

## D-017 - F7b: ABC (Pareto 12m) + ponto de pedido derivado + contagem ciclica (2026-07-09) [Claude Code]

- status: aplicada (2o sub-PR do F7; implementa pd-controle §F7 R7.4/R7.5/R7.6). Estende o modulo
  `src/modules/inventory/` (F7a) — sem modulo paralelo.
- decisao 1 (R7.4 ABC): rota `POST /api/v1/inventory-items/abc-recalculate` (exige `inventory_items:update`)
  classifica por **valor de consumo 12m** (`Σ |qtd|×custo` de consumo/saida em 365d); `classifyAbc` puro
  acumula % do valor: **A ate ~80%, B ate ~95%, C resto** (zero-consumo -> C; empate por id). Escreve
  `abc_class` atomicamente; retorna resumo A/B/C.
- decisao 2 (R7.5 ponto de pedido): DERIVADO read-only — `reorder_point = (consumo90d/90)×lead_time +
  safety_stock` (null se lead_time null); `needsReorder = saldo <= reorder_point`. Filtro `needs_reorder`.
  `runReorderPointNotifications` idempotente (key `reorder_point:<id>:<yyyy-mm-dd>`; rodar 2x/dia = 1);
  sugere reposicao com link `/purchase-orders` — **sem comprar**.
- decisao 3 (R7.6 contagem ciclica): `CycleCount` + `CycleCountEntry`; abrir = snapshot do saldo dos itens
  ativos (por classe ABC ou todos); registrar `counted`; **fechar gera ajuste real** via o fluxo
  transacional de movimento do F7a (variancia = contado−sistema, `reason`/`cycle_count_id` ligados) +
  relatorio de variancia; concluida/cancelada = terminal (422 em mutacao posterior).
- decisao 4 (FK diferida): a coluna `stock_movements.cycle_count_id` (criada solta no F7a) ganha FK
  `(tenant_id, cycle_count_id) -> cycle_counts` na migration do F7b (MATCH SIMPLE -> linhas NULL nao
  travam; regressao F7a 25/25 verde). Aba **Contagem** agora e legitima (deixa de ser aba morta).
- decisao 5 (UI): sessao de contagem via **Drawer** (nao rota) — autocontida na aba, reusa overlay do DS,
  sem rota/guard novos. Recalcular ABC com confirmacao (reescreve todas as classes).
- impacto: perms novas `cycle_counts:read|create`; tabelas `cycle_counts` + `cycle_count_entries` com RLS;
  `screen-element-map` §F7 atualizado. Aditivo, reversivel.

## D-018 - F8: extrato de comissao detalha por ORIGEM (basis event), OS quando aplicavel (2026-07-09) [Claude Code]

- status: aplicada (in-module sobre `commissions`; implementa pd-controle §F8)
- origem: R8.1/R8.2 pedem rota agregada + `read_own`; a LEI (`screen-element-map` §F8) pede "linha ->
  detalhamento por OS". Mas `CommissionCalculation` **nao tem `work_order_id`** — liga a um
  `CommissionBasisEvent` generico (`source_type` string livre + `source_id`). NAO existe produtor no repo
  que emita basis event com `source_type="work_order"` (fontes atuais: job/auth_session/checklist_run/etc.).
- conflito (A2): "detalhamento por OS" (LEI) x modelo real (comissao liga a basis event generico, sem FK de
  OS nem convencao de source_type=work_order). Registrado, nao resolvido em silencio, e SEM inventar produtor.
- decisao 1 (R8.1): `GET /commissions/statements/summary?from&to&payee_id?` (`commissions:read`) agrega
  `CommissionCalculation` por `payee_id` na janela (SUM amount, count) via `groupBy`; range em `created_at`
  (nao existe `calculated_at`). `RlsPrismaCommissionRepository` + `decimalToNumber`.
- decisao 2 (R8.2): `GET /commissions/statements/my-summary?from&to` (`commissions:read_own`) FIXA
  `payee_id = actor.userId` no servidor (payee_id forjado ignorado); operator ve so o proprio (teste).
  RBAC exact-match: operator->summary(all)=403; finance->my-summary=403.
- decisao 3 (detalhamento): o drill-down (`/commissions/calculations`) expoe a ORIGEM real da comissao —
  `sourceType` + `sourceId` do basis event. A UI mostra "Origem": **link `/work-orders/:id` SO quando
  `sourceType==="work_order"`**; senao rotulo humanizado da origem (sem link morto). Assim a LEI e cumprida
  de forma honesta (OS quando a comissao vem de OS), sem fabricar convencao.
- correcao de bug latente (pre-existente): `uuidPattern` do modulo estava malformado (rejeitava todo UUID
  hifenizado) — corrigido; sem isso o filtro `payee_id` daria 400 em producao.
- impacto: read-only, sem migration, sem tabela nova; perms `commissions:read`/`read_own` ja existiam.
  Tela nova `/finance/commissions` (adaptativa por permissao). Aditivo.
- ambiguidade sinalizada: se o negocio exigir OS direta em toda comissao, criar um produtor de basis event
  com `source_type="work_order"`+`source_id=<os>` (bloco de integracao) — nao inventei um agora.

## D-019 - F9: Usuarios reais (matar shell) + PATCH de usuario + fix do guard (2026-07-09) [Claude Code]

- status: aplicada (enriquece a capacidade de usuarios do core-saas, in-module; tela `/users` real)
- decisao 1: **matar a shell estatica** de `/users` (linhas fabricadas "Rafael Souza"/KPIs "138"); tela
  real sobre `GET /users` (D-007). KPI "Convidados" (sempre 0 — enum real e `active|inactive`, sem
  `invited`) trocado por **"Total"** (metrica real); mapping de `invited` mantido no adapter por robustez.
- decisao 2 (backend): adiciona `updateUser` ao `ICoreSaasService` (+ `PATCH /users/:userId` gated
  `users.manage`) p/ editar papeis e ativar/desativar (logico, reversivel). Validacao: papeis ⊆ canonicos
  (400 `invalid_role`), status ∈ {active,inactive}, corpo vazio 400, cross-tenant **404**. Auditoria
  `user.updated` espelhando `user.created`. Paridade no 2o implementor (`PrismaCoreSaasService` +
  `AsyncCoreSaasStore.updateUser`) p/ compilar em modo prisma (compile-verified; runtime prisma nao roda no
  ambiente de teste).
- decisao 3 (guard): a rota `/users` guardava `users:read` (mock, sem grant -> tela inacessivel a TODOS);
  corrigido p/ **`users.read`** (vocabulario real do backend). Reconciliacao do restante do vocabulario
  (sidebar) fica p/ F11 (P-024). "ultimo acesso" nao tem fonte -> exibe "Criado em" (P-023).
- impacto: sem migration, sem tabela nova; `core-saas.test.ts` 15->26 (roda no CI). Trilha de auditoria
  visivel via link "Auditoria" -> `/audit` (para quem tem audit.read). Aditivo.

## D-020 - F10: ligar os 4 produtores de alerta + badge do sino real (mata P-011 do sino) (2026-07-09) [Claude Code]

- status: aplicada (Central de Notificacoes; liga os produtores idempotentes F2/F3/F4/F7)
- origem: os 4 produtores `run*Notifications` (manutencao/multas/seguros/estoque) existiam mas NUNCA eram
  executados -> a central nunca recebia alertas reais; e o badge do item "Notificacoes" na sidebar era
  `badge: 4` hardcoded (P-011).
- decisao 1 (ligar produtores): novo orquestrador `src/modules/notifications/fleet-alerts.runner.ts`
  `runFleetAlerts({tenantId, recipientUserIds, now?})` roda os 4 produtores com o `NotificationService` +
  os repos default de cada dominio (adicionei `createDefault*Repository` a cada service, espelhando
  `createDefault*Service`); rota `POST /api/v1/notifications/fleet-alerts/run` gated `notifications:update`.
  Destinatarios = usuarios ativos com papel `tenant_admin`/`manager`/`super_admin` (`FLEET_ALERT_RECIPIENT_ROLES`).
  Idempotente ponta-a-ponta (chaves estaveis intactas; rodar 2x = 0 duplicatas). Sem permissao nova.
- decisao 2 (badge real): a central ja era real (`listNotifications`); F10 adiciona filtros por CATEGORIA
  (Manutencao/Multas/Seguros/Estoque/Outros, derivada de `type`/`sourceType`) + acao "Gerar alertas"
  (gated `notifications:update`). O item de sidebar "Notificacoes" troca `badge: 4` hardcoded pela contagem
  real `unread` (`getUnreadNotificationCount`) -> **mata a parte do sino do P-011**. (O badge "Aprovacoes: 3"
  e a reestruturacao do NAV_BY_ROLE ficam para F11.)
- impacto: sem migration, sem tabela nova, sem permissao nova; toca 4 services (add repo factory, aditivo)
  + modulo de notificacoes + AppShell (so o badge de notificacoes). `screen-element-map` §F10 atualizado.

## D-021 - F11: IA da sidebar (5 grupos) + reconciliacao de vocabulario RBAC + badges reais (2026-07-09) [Claude Code]

- status: aplicada (aplica `docs/sidebar-ia.md` sobre `NAV_BY_ROLE`+`MVP_NAV_PATHS`; frontend-only)
- decisao 1 (IA): `NAV_BY_ROLE` reestruturado nos 5 grupos **VISAO GERAL/OPERACAO/FROTA/GESTAO/
  ADMINISTRACAO** (config pura extraida p/ `frontend/src/layouts/appSidebarNav.ts`); `MVP_NAV_PATHS`
  expandido com `/fleet/*`, `/inventory`, `/purchase-orders`, `/reports`, `/finance`, `/finance/commissions`,
  `/users`, `/audit` -> as telas F1-F8 finalmente aparecem no menu. **Grupo `finance` RESTAURADO** (via
  RoleKind); novo RoleKind `support` (so ADMINISTRACAO). `roleKindFor` corrige Supervisor/Operacao de Campo.
- decisao 2 (vocab): reconciliacao para o vocabulario do **backend** (`catalog.ts`) mantendo alias legado
  (guards usam `hasAny`/OR -> aditivo, retrocompativel; nao quebra a sessao mock). Ex.: `dashboard:view`+
  `dashboard:read`, `users:read`+`users.read`, `audit:view`+`audit:read/.read`, `tenant:manage`+`tenant.manage`.
  Novo escopo `fleet`->label "Frota".
- decisao 3 (badges reais): **mata o resto do P-011** — badge de **Aprovacoes** = contagem real de pendentes
  (`getPendingApprovals`/`GET /approvals/pending`, padrao do sino); zero badge numerico literal no AppShell.
  Badges de dominio (vencendo/a vencer/reposicao) OMITIDOS (sem numero fabricado) -> enhancement futuro.
- decisao 4 (teste): `sidebar-nav.test.tsx` (9 papeis canonicos x matriz — camada RBAC por permissao +
  camada visual por kind); estilo/colapso/tokens (navy/ativo/236<->74/lucide) CONGELADOS e intactos.
- sinalizado (nao bloqueia): P-026 (`UserRole` do front nao cobre `inventory` -> menu visual aproxima;
  acesso e por permissao), P-027 (divergencias matriz x catalog + `purchase_orders:read`/`reports:read`
  ausentes no catalogo -> **bloco backend de reconciliacao de permissoes**). P-024 (vocab de usuarios) RESOLVIDO.
- impacto: frontend-only; sem backend/migration/permissao nova. Aditivo.

## D-022 - F12: cera — Ctrl+K por papel + pente-fino de copy + cabecalho fixo (2026-07-09) [Claude Code]

- status: aplicada (ultimo bloco da Rodada F; polish, tokens congelados)
- decisao 1 (Ctrl+K): novo `frontend/src/components/command-palette/` — palette aberta por **Ctrl+K/⌘K**,
  lista os destinos navegaveis **filtrados pela permissao do papel** (reusa `buildSidebarNav` ∩ permissoes
  reais via `tenantNavigation`), Enter navega, setas movem, Esc/scrim fecham; a11y (`role=dialog/combobox/
  listbox`, foco preso, `aria-activedescendant`); microinteracao 180ms + `prefers-reduced-motion`. Nao
  fabrica destino; nao altera destino de tela (nota do screen-element-map §F12). Dica "Ctrl K" na topbar.
- decisao 2 (copy, P-025): corrigidas strings de UI com termo tecnico cru/§3: NotificationList
  ("tenant"/"inbox" -> "organizacao"/"central"), ChecklistRuntime/WorkOrdersList/components-erp/
  PlatformTenantModules ("tenant" -> "organizacao"/"multiempresa"). **P-025 RESOLVIDO.**
- decisao 3 (polish): cabecalho fixo (`position: sticky` no `.page-heading--row` das telas densas, padrao
  ja existente); tabulares verificados (todas as 5 telas de frota + Viaturas ja tinham). Tokens CONGELADOS
  (zero hex novo; so `var(--*)`).
- sinalizado: divida sistemica de acentuacao no app (Situacao/usuario/Operacao etc. em varias telas antigas)
  -> bloco dedicado de copy (nao e reescrita ampla deste bloco) — P-028.
- validador achou 1 BAIXA (§11.2): a paleta mostrava o PATH cru da rota como subtitulo -> **corrigido no
  bloco** (mostra o GRUPO/secao PT-BR do item: OPERACAO/FROTA/GESTAO...); 244/244 verde.
- impacto: frontend-only; sem backend/migration/dep nova. Aditivo. **Encerra a Rodada F (F1-F12).**

## D-ACESSO (Ω-ACESSO) — operator ganha field_location:read (opera o Mapa)
- Conflito: diretriz #1 (operator opera o Mapa → precisa ler posições) × RBAC_MATRIX (operator = send-own).
- Decisão: A1 (usuário vence); reconciliado em RBAC_MATRIX.md (send-own → send-own/read-tenant),
  navigation-matrix.md (operator R→E) e catalog.ts. Tenant-scoped (RLS), sem vazamento cross-tenant.
- Detalhe: agent-orchestration/controle/D-ACESSO-operator-field-location-read.md. Validado por login real.

## D-SAN-AUTONOMIA — pré-autorização de decisão de infra por junta (2026-07-13) [rodada saneamento, gravada no Ω-GATE por requisito do critico J-SAN-0]
- Decisão do dono (Thiago, via prompt-rodada-saneamento-infra.md): nesta rodada, **contratar/configurar
  provedor de deploy, serviço de logs/uptime, GHCR e as dependências mínimas de infra** deixam de ser "parada
  estrutural" do plano-mestre Ω — passam a exigir **junta de 5 unânime + PD** e seguem, sem consulta humana por PR.
- ESCOPO EXATO: a pré-autorização cobre a **DECISÃO** (qual provedor, qual serviço) e o **gasto**. NÃO fabrica
  credencial. Permanece como **PARADA IRREDUTÍVEL** (fronteira externa, ratificada em J-SAN-0): falta de conta no
  provedor, método de pagamento/cartão, domínio registrado+DNS, ou secrets iniciais para os GitHub Environments.
  Logo: PRs 5-7 (staging/produção/backup) entregam TODA a config-as-code + pipelines + scripts + runbooks em
  junta-de-código; a **ativação viva** (criar conta, pagar, apontar domínio, injetar secrets, smoke/restore reais)
  = **um único dossiê de hand-off** ao humano, entre PR4 e PR5.
- Paradas imediatas irredutíveis desta rodada = { migration destrutiva, exposição de segredo, ação irreversível
  em produção sem junta unânime prévia, **falta de credencial/pagamento/domínio externo** }.
- D-KPI-PER-PR (revogação da política de KPI pós-avaliação-humana) fica para o PR2 (Ω-GOV), como no plano.

## D-KPI-PER-PR — KPI atualizado em todo PR (revoga a política pós-avaliação humana) (2026-07-13) [Ω-GOV]
- Decisão do dono (Thiago, prompt-rodada-saneamento-infra.md, PR2/Ω-GOV): a política "KPI só após avaliação
  humana em bloco `…K`" está **REVOGADA**. Vigente: **todo PR que altere código/teste/escopo atualiza
  `Kpis/kpis-latest.json`, `Kpis/kpis-history.*` (append) e `Kpis/index.html` no mesmo PR** (política dupla p/
  mobile mantida). Contagens vêm de **execução real no PR** (nunca copiadas). `mvp_demo`/`mvp_vendavel` só mudam
  ao mover escopo (1 linha de justificativa no history). Blocos `…K`/`…F` viram resumo de marco (opcionais);
  `status: "published_per_pr"`. **A validação dos números é da junta do PR**; o humano audita pelo history.
- Reescrito em: `/CLAUDE.md` (§C1 tabela, §C2, §C3, §C7 nova, DoD), `Kpis/README.md`,
  `mobile/flutter_app/Kpis/README.md`, `agent-orchestration/omega/plano-mestre.md`. Handoff-package
  (`docs/claude-code-handoff/*`) e logs históricos recebem banner "revogada", não reescrita.

## D-DOCS-KRYOS — descontaminação do conteúdo do projeto Kryos (2026-07-13) [Ω-DOCS]
- Contexto: conteúdo do projeto **Kryos** (outro SaaS do dono — supervisão de refrigeração/SCADA, Carel/Modbus)
  vazou para este repo e chegou a ser citado como "fonte canônica de UI" em blocos do Ω2.
- Decisão: **removido** `docs/research/estudo-doutoral-interfaces-10-saas.md` (100% Kryos; o dono mantém cópia no
  projeto Kryos) e a pasta `docs/research/` (ficou vazia). Reescritas as 4 linhas contaminadas de
  `docs/09-mapa-telas-frontend.md` (SCADA → "workspace operacional denso"; "DeviceDetail/Kryos" → "Detalhe de
  Entidade", 3 ocorrências). Retificadas (não apagadas) as 6 citações históricas ao estudo (juntas J-OMEGA2A-1/
  J-OMEGA2A2 + task-histories T-OMEGA2A-1/2B/2C/2D).
- **Fontes canônicas de UI do ERP Techsolutions:** `DESIGN_SYSTEM.md`, `COMPONENT_LIBRARY.md` e as docs próprias
  (`docs/09-mapa-telas-frontend.md`, `screen-refs/`). NÃO o estudo Kryos.
- Falso positivo declarado (não mexer): `frontend/src/pages/WorkOrderDetailPage.tsx` "fluido refrigerante"
  (item de estoque automotivo — arrefecimento de veículo), sem relação com refrigeração/SCADA.

## D-INFRA-PROVIDER — Fly.io (gru/São Paulo) 1º · AWS 2º (2026-07-13) [Ω-INFRA-1, junta J-SAN-4 5/5]
> **SUBSTITUÍDA em 2026-10-13 por `D-INFRA-PROVIDER-AWS`** (decisão do dono: *"o provedor é o aws"*), registrada no
> "Registro de 13/10/2026 (madrugada)" deste arquivo. O texto abaixo fica como histórico.
- Decisão (junta de 5 UNÂNIME, pré-autorizada por D-SAN-AUTONOMIA; PD-INFRA-1 em docs/omega-pd.md): provedor de
  deploy = **Fly.io, região gru (São Paulo)**; fallback pré-aprovado = **AWS (Lightsail→RDS/ECS, sa-east-1)**.
  Racional: única dupla com região BR real; Fly vence por menor lock-in (imagem OCI + fly.toml; sair = pg_dump +
  push da mesma imagem) e menor superfície de hand-off; AWS vence em PITR (padrão-ouro) e fica como switch.
- **R1 (critico — premissa a RATIFICAR pelo humano no dossiê de hand-off):** a decisão pondera "dados no Brasil"
  como requisito forte de produto/venda (LGPD art. 33 NÃO obriga). Se o dono disser que dado-no-país NÃO é
  requisito, o 1º correto passa a ser **Render** (PITR forte + mais barato + baixo lock-in). A premissa não pode
  ser carimbada em silêncio — vai explícita no dossiê de ativação.
- **R2 (critico + dba-guardiao — gate BLOQUEANTE de go-live):** drill de restore CRONOMETRADO no Fly MPG
  (dump real → banco vazio → app apontado → login OK + 1 rota autenticada), com **alvo de RPO escrito** no runbook
  do PR 7; pg_dump diário → S3 (retenção 30d) independente do MPG. Se o RPO exigido for mais apertado do que o
  MPG entrega, escalar para AWS (RDS PITR ~5min) — o fallback existe para isso.
- Config-as-code do PR 5+ (fly.toml, CD, smoke) será escrita para o Fly.io; a reversibilidade (OCI) mantém a
  troca barata.

## D-JUNTA-MAPAS — criação da Junta de Mapas (3 agentes) (2026-07-13) [autor humano: Thiago]
- Contexto: substitui a ideia inicial de um **agente único** de Google Maps por uma **junta de 3 papéis**,
  no molde da casa (`.claude/agents/*.md`, frontmatter + corpo denso PT-BR), acionada em TODA tarefa que
  toque mapa/geo — web ou Flutter.
- Decisão: criar `planejador-mapas` → `dev-mapas` → `avaliador-mapas`. **Fluxo fixo:** gatilho (qualquer
  tarefa de mapa/geo) → **planejador-mapas** (plano + dossiê geo) → **dev-mapas** (implementa o plano
  aprovado) → **avaliador-mapas** (aprova ou VETA). Cada agente encerra declarando o próximo; o fio
  principal da sessão conduz a sequência. Registro por tema em `agent-orchestration/omega/juntas/J-MAPAS-<n>-<tema>.md`.
- **Regra de ouro (arquitetura):** **MapLibre GL + OpenFreeMap permanecem** como base de exibição web (custo
  zero, decisão de junta Ω1 — ver `agent-orchestration/omega/juntas/J-002-provedor-de-mapa.md`). Google Maps Platform entra **onde agrega**
  (geocoding de produção, Places Autocomplete, Routes/ETA/matriz, mapa mobile). **Ativar SKU pago do Google
  OU trocar provedor geo = serviço externo:** exige **PD-xxx (≥3 fontes)** + **junta de 5 unânime** antes de
  configurar billing. A Junta de Mapas prepara o dossiê técnico/custo; **não** ativa nada por conta própria
  (coerente com D-SAN-AUTONOMIA §1 e a lista de decisões críticas).
- **Relação com o `planejador-mestre`:** o plano do `planejador-mapas` usa o **MESMO template** do
  planejador-mestre (objetivo; ator; fluxo; contrato 404/422/409; modelagem aditiva tenant-scoped; arquivos
  com regra do espelho; baseline N + meta ≥2N; riscos+rollback), ACRESCIDO do dossiê geo (API/provedor +
  alternativa aberta; custo por SKU no piloto com fonte datada; ToS de cache place_id vs lat/lng; chave por
  plataforma; LGPD). Assim satisfaz a regra permanente "sem plano = veto automático".
- **Protocolo de dificuldade:** veto do avaliador abre `R-MAPAS-<n>` e segue o protocolo da casa (D-SAN-AUTONOMIA
  §4): ciclos 1–2 = `agente-fabrica` cria especialista de apoio ANTES de qualquer parada; ciclo 3 reabre a
  premissa com pesquisa ≥5 fontes.
- **Conhecimento volátil** (preços, cotas, ToS, versões) vive em `docs/maps/kb-mapas.md`, datado e mantido
  pela junta — fora do corpo (enxuto) dos agentes.
- **Escopo desta rodada (1 PR):** cria a junta + KB + registro; **nenhuma chave, billing ou SKU ativado**.
  Aprovação: junta J-JUNTA-MAPAS (agente-fabrica, planejador-mestre, critico-adversarial, inspetor-de-rotas —
  maioria). KPIs atualizados no próprio PR (política KPI-por-PR, D-KPI-PER-PR).

## D-Ω3F-2-DESTINATION-UPDATE (2026-07-14, junta J-OMEGA3F-2 — furo #2/#2b do critico)
No UPDATE de OS, a regra "tipo exige destino" (422 destination_required) só se aplica quando o corpo
**toca** algum campo de destino. Quando toca, o destino efetivo é o **merge por-campo** (campo tocado =
corpo; não-tocado = persistido), então limpar só o endereço de uma OS com destino por coordenada não
apaga o pin nem dispara 422. OS legada/sem-destino num catálogo que passou a exigir destino NÃO fica
congelada (edições que não tocam destino passam). `hasDestination` = endereço OU coordenada válida
(não-sentinela 0/0, mesmo predicado do mapa) — cidade/estado/CEP soltos não bastam. O CREATE continua
exigindo destino real para tipos que o requerem.

## D-Ω3F-KPI-RELATORIO (2026-07-14 — formalização pedida pelo master-teste em J-OMEGA3F-2B)
Na RODADA Ω3F, os PRs de feature **não tocam** os arquivos de KPI (`Kpis/*`): as contagens reais de cada
bloco ficam na ata da junta (J-OMEGA3F-<n>) e a **reconciliação de KPI é publicada no RELATÓRIO FINAL da
rodada** (`fidelidade/relatorio-omega3f.md`), em um único PR de fechamento. Fonte: regra de governança da
rodada ratificada UNÂNIME 5/5 na junta J-Ω3F-0 (`lista-execucao-omega3f.md` §0.1: "KPI por PR: feature não
toca arquivos KPI; KPIs vão só no relatório final") — exceção de rodada à D-KPI-PER-PR, registrada aqui
para rastreabilidade (aplicada em #184, #185 e seguintes). O rail permanece: contagens de teste reais em
toda ata/PR-body; nenhum KPI fabricado.

## D-Ω3F-4B — Aprovar orçamento → cria OS + compartilhar (2026-07-15)

Decisões de arquitetura do bloco Ω3F-4b (backend approve+share), tomadas pelo orquestrador e levadas à junta:

- **D-Ω3F-4B-APPROVE-SKIP-TARIFF (tensão com a validação #4 do Ω3F-3b):** o `approve→cria OS` passa
  `customer_id` + `service_catalog_id` ao `WorkOrderService.create`, MAS com opção INTERNA
  `skipApplicableTariffCheck: true`. Motivo: a validação #4 existe para garantir que uma OS NOVA seja
  precificável por tarifa vigente; uma OS derivada de orçamento já é precificada pelo orçamento
  (preço CONGELADO — anti-refaturamento). Re-exigir tarifa viva no approve contradiria o congelamento e
  bloquearia orçamentos MANUAIS (sem tarifa) ou de tarifa arquivada depois. A opção é interna (composta no
  código, NUNCA aceita no corpo REST).
- **D-Ω3F-4B-IDEMPOTENCY:** idempotência ancorada em `service_quotes.created_work_order_id` (um orçamento
  gera no MÁX. uma OS). `approve` com `created_work_order_id` já preenchido → **409 quote_already_approved**
  (replay). Orçamento não-`draft` → **409 quote_not_approvable**. `valid_until` < agora → **422 quote_expired**.
  `frozen_total` ≤ 0 → **422 quote_empty**. Cross-tenant → **404**. (Não usa client_action_id: o próprio
  orçamento é a chave de idempotência.)
- **D-Ω3F-4B-ACTIVATION-MODE (GAP 2 — "modo de acionamento" não existe no WorkOrder):** gravado em
  `WorkOrder.service_details` (JSON já existente) como `activation_mode`, SEM nova coluna/migration.
- **D-Ω3F-4B-SHARE:** `share` gera `share_token` (crypto aleatório), carimba no orçamento e retorna o link ao
  dono AUTENTICADO. O token NUNCA entra em metadado de auditoria (§2.8) nem no DTO normal do orçamento (só o
  endpoint /share o devolve). O endpoint público de leitura-por-token fica ADIADO (superfície não-autenticada
  → precisa de fatia com revisão secops) — o -4b só gera+devolve o link ao dono.

## D-Ω3F-5 — Comentários (agregado próprio) + TagAssignment polimórfico (2026-07-15)

Decisões do bloco Ω3F-5, com base no dossiê do fid-analista (blast radius rastreado); junta valida.

- **D-Ω3F-5-TAGASSIGN (D2, já ratificado 5/5 em J-Ω3F-0):** modelo `TagAssignment` **polimórfico**
  (`tenant_id, tag_id, entity_type, entity_id, created_at, created_by?`), `@@unique([tenant_id, entity_type,
  entity_id, tag_id])` → **409** em duplicata, índices `(tenant_id,entity_type,entity_id)` e `(tenant_id,tag_id)`.
  `entity_type="work_order_comment"` agora; `work_order`/outros depois sem retrabalho. SEM FK nativa ao alvo
  polimórfico → **integridade app-level**: attach valida que `tag_id` existe+ativo tenant-scoped (**422
  tag_not_found**) e que o alvo existe (**404**). **Detach = HARD-delete** da associação (remover tag do
  comentário é ação corriqueira, não evidência auditável; o audit-log da request cobre). RLS ENABLE+FORCE+policy.
  Resolve a pendência **P-Ω2d (TagAssignment)**.
- **D-Ω3F-5-COMMENT:** o comentário do usuário passa a ser um AGREGADO PRÓPRIO mutável **`WorkOrderComment`**
  (`tenant_id, work_order_id, author_user_id, message, edited_at?, deleted_at?, timestamps`), deixando
  `WorkOrderEvent` como **audit trail append-only intacto**. `addComment` deixa de emitir o evento
  `work_order_comment` e passa a gravar `WorkOrderComment`. **Editar** = PATCH message (carimba edited_at);
  **excluir** = delete LÓGICO (deleted_at). Reusa `parseComment` (≤4000→422 comment_too_long, vazio→400
  comment_required). Comentário SAI da timeline/Histórico → aba própria. **SEM backfill** dos eventos legados
  neste PR (eventos `work_order_comment` históricos permanecem em work_order_events, inertes; o filtro P-034 do
  dashboard PERMANECE). Os 17 testes de comentário (Ω3-b) são reescritos para a nova fonte. Blast radius: só
  work-orders + os 2 repos de dashboard (já filtram); **dispatch NÃO afetado** (FieldDispatchEvent é timeline
  separada).
- **D-Ω3F-5-UPLOAD-TYPE:** a aba Arquivos (upload manual multipart, campo `file`) usa `description` como
  rótulo livre ("tipo/nome") — o back de anexos (Ω3-d) NÃO é tocado. Categoria selecionável de documento
  (`metadata.documentType` + DTO) fica ADIADA (P-Ω3F5-DOC-TYPE) para não invadir o módulo de anexos.

## D-Ω3F-7B-MAPA — Mapa de posição por etapa diferido (2026-07-17)
- O "mapa da posição por etapa" da aba Mobile (spec Ω3F-7) fica DIFERIDO para a Junta de Mapas (Ω3F-8). Razão
  técnica (não preguiça): NÃO existe fonte de dados — FieldOperatorLocation é localização AO VIVO, não snapshot
  por etapa de despacho; o mapa exigiria agregação/captura backend nova (P-Ω3F7B-MAPA-ETAPA). A MobileTab entrega
  timeline de etapas + preview do checklist, SEM andaime "em breve" (§11.2 — a seção do mapa nem existe até haver
  dado). O canvas OperationsMapLibreCanvas (já aprovado pela Junta de Mapas no Ω1) será reusado read-only quando
  a fonte existir.

## D-Ω3F-6 — Cancelar (decisão financeira) + Duplicar + Imprimir (2026-07-17)

Decisões do bloco Ω3F-6; junta valida.

- **D-Ω3F-6-CANCEL:** nova rota `POST /work-orders/:id/cancel` com `financial_decision` ∈
  `keep|keep_unpaid|zero` + `reason` (obrigatório). Finalmente USA a permissão `work_orders:cancel` (já
  existia no catálogo sem nenhuma rota consumindo). Grava `financial_cancellation_decision` +
  `cancellation_reason` + status `cancelled` + `cancelled_at`. **422** decisão inválida / transição inválida
  (ex.: já cancelada); **400** motivo ausente; **404** cross-tenant.
  - **`zero`** → **soft-delete** dos itens financeiros ATIVOS da OS: o total agregado vira 0 e as linhas
    persistem com `deleted_at` (auditoria). Reusa o mecanismo de delete lógico já testado do Ω3F-3a — não
    inventa "zerar valores" (que deixaria linhas 0,00 poluindo a aba).
  - **`keep`/`keep_unpaid`** → itens INTACTOS. A decisão gravada na OS é a FONTE DE VERDADE para o módulo de
    comissões honrar depois; este bloco **NÃO** mexe em comissões (ver P-Ω3F6-COMISSAO).
  - **Ciclo de import:** work-order-financials importa work-orders → o cancel usa **dynamic import** do
    financial service (mesmo padrão do approve→OS em D-Ω3F-4B).
- **D-Ω3F-6-DUPLICATE:** `POST /work-orders/:id/duplicate` (perm `work_orders:create`) com opções
  (`copy_comments`, `copy_checklist`) → **201** nova OS (novo código, data/hora atual). **NÃO copia orçamento
  nem itens financeiros congelados** (invariante Ω3-e: duplicar não herda preço congelado). **404** cross-tenant.
  - **Idempotência:** exige `work_orders.client_action_id` (não existia — o create de OS não tinha idempotência,
    GAP-1 do dossiê Ω3F-4). Migration adiciona a coluna + **unique PARCIAL** `(tenant_id, client_action_id)
    WHERE client_action_id IS NOT NULL` → replay do duplicate = **409**. `create` normal segue sem carimbar
    (null fica fora do índice parcial); wire no create é evolução futura.
- **D-Ω3F-6-DUPLICATE-TAGS (condição fid J-Ω3F-6A):** o `copy_comments` copia MENSAGEM + AUTOR ORIGINAL, **sem as tags**.
  Motivo: a associação de tag classifica AQUELE comentário naquele contexto; replicá-la infla o uso da tag numa OS
  ainda não triada. A assimetria decide: reclassificar é 1 clique; desfazer tag fantasma em massa não é. O autor
  vai pelo REPOSITÓRIO (não pelo `addComment`, que carimbaria quem duplicou como autor do que a equipe escreveu).
- **D-Ω3F-6-PRINT:** imprimir é **client-side** (seleção de seções sobre o GET da OS) — sem rota nova.
- **Migration** `20260806000000` aditiva: `work_orders.financial_cancellation_decision String?` +
  `work_orders.client_action_id String?` + índice único parcial. up/down/re-up.

## D-Ω3F-9 — Ações de linha na lista de OS (2026-07-17, FECHA A FASE 1)
Bloco 100% front (sem migration, sem backend novo), reusando endpoints existentes. 3 sub-decisões:
- **D-Ω3F-9-ANDAMENTO:** "dar andamento" pela linha = avanço de status **forward-only** reusando `PATCH
  /work-orders/:id/status` (perm `work_orders:status`). Mapa de próximo passo único: `assigned→accepted ·
  accepted→on_route · on_route→on_site · on_site→in_progress · paused→in_progress`. EXCLUÍDOS do 1-clique:
  `cancelled` (JAMAIS — não reabre a porta dos fundos do Ω3F-6b, ver P-Ω3F6-STATUS-BYPASS), terminais, `open`
  (precisa de operador via assign) e `in_progress` (bifurca completed[dinheiro]|paused — fica no hub). Backend é
  a autoridade (409 em transição inválida → erro por-linha). `advanceWorkOrderStatus` NÃO engole o erro.
- **D-Ω3F-9-REVOGAR:** "revogar envio" = **cancelar o despacho ATIVO da OS**, reusando o cancelamento de campo
  já pronto (`field_dispatch:cancel`, `PATCH /operations/dispatches/:id/status {status:cancelled, reason}`).
  Zero endpoint novo, zero migration. Descoberta LAZY do despacho no clique (`findActiveDispatch` via
  `GET /operations/dispatches?workOrderId=X`) — sem GET por linha no render. Motivo OBRIGATÓRIO (prompt +
  backend 400). Rejeitadas: revogar share do orçamento (endpoint novo, share é per-ServiceQuote e não aparece
  na lista de OS) e des-atribuir (não há transição `assigned→open`).
- **D-Ω3F-9-BADGE:** "badge de atraso" = **derivado** no front (`scheduled_for < agora` E status ∉
  {completed,cancelled,rejected}) → selo "Atrasada" (âmbar; vermelho se vencida >24h). Reintroduz o sinal de
  SLA que o React perdeu ao dropar a coluna do protótipo. NÃO reproduz "Xh restantes" (exige campo de prazo
  real — ver P-Ω3F-9-SLA-FIELD).

## D-Ω3F-CLOSE — Fechamento da RODADA Ω3F / Fase 1 (2026-07-17)
Ω3F-1..9 + pós-análises mergeados (#184–#204, 21 PRs, todos CI verde). Relatório final em
`agent-orchestration/omega/RELATORIO-FINAL-OMEGA3F.md` (matriz bloco→PR→junta, suíte 799→989 back / 378→486
smoke, 4 reprovações). Reconciliação KPI D-Ω3F-KPI-RELATORIO aplicada a `Kpis/*` (blocks 49→58, MVP 98/83).
**Agentes fid-analista/fid-planejador/fid-avaliador DESCOMISSIONADOS** (criados no Ω3F-0 para o fluxo de
fidelidade da Fase 1; a fase encerrou). A Junta de Mapas (planejador/dev/avaliador-mapas) PERMANECE (norma
permanente: nenhum código de mapa sem plano). Próximo: Ω4 Financeiro (×1,5).

## D-Ω4 — Financeiro do tenant (×1,5): plano mestre ratificado + ataque adversarial (2026-07-17)
Plano do planejador-mestre, 10 decisões ratificadas pelo orquestrador, atacado pelo critico-adversarial (1 rodada, sobreviveu com ajustes). Módulo financeiro do tenant é GREENFIELD (pricing já existe: price-tables/tariffs/service-quotes/work-order-financials).

**Fatiamento (ordem por dependência/risco):** Ω4-1 Conta financeira → Ω4-2 Título (a pagar/receber) → Ω4-3 Faturamento OS→Título → Ω4-4 Caixa/Extrato → Ω4-5 Conciliação → Ω4-6 Fechamento (trava retroativa) → Ω4-7 Cheque (Baixa) → Ω4-8 Dashboard real. Cada fatia = 1 PR vertical. NF-e/Faturas FORA do v1 (D-Ω4-NFE).

**Decisões ratificadas:**
- **D-Ω4-PR1:** Conta-first (base, menor risco, espelho de suppliers).
- **D-Ω4-GANCHO:** título a receber nasce por AÇÃO `POST /work-orders/:id/invoice` (não automático), lê agregado CONGELADO de work_order_financial_items (Σ frozen total_amount, nunca relê tarifa). Agregado ≤0 → 422.
- **D-Ω4-C2 (correção do critico):** idempotência do faturamento = unique parcial `(tenant_id, work_order_id, direction) WHERE deleted_at IS NULL` — **SEM competencia na chave** (senão duplo-faturamento entre meses). `competencia` = ATRIBUTO do título (mês do faturamento, derivado do server now, nunca do corpo).
- **D-Ω4-C1 (correção do critico — anti-refaturamento inter-fatia):** ao faturar, carimbar invoiced_at/title_id nos work_order_financial_items incluídos; o módulo work-order-financials passa a REJEITAR mutação/delete de item faturado (422 item_invoiced). Acoplamento inter-módulo reconhecido: a fatia Ω4-3 TOCA work-order-financials (não é vertical isolada) + migration aditiva (colunas invoiced_at/title_id).
- **D-Ω4-A3 (correção do critico — chokepoint):** ponto ÚNICO de escrita financeira `assertPeriodOpen(tenantId, competencia)` estabelecido já na fatia Ω4-2 (Título); toda escrita de título/lançamento/cheque atravessa; Fechamento (Ω4-6) só POVOA FinancialPeriodClose. Cada fatia nova traz teste de regressão "escrita em período fechado → 422".
- **D-Ω4-PERMS:** permissões dedicadas `financial_accounts:read|create|update` (e depois financial_titles:*, financial_entries:*, financial_period:close|reopen). Órfãs (invoices/payments/billing:read) intocadas. finance=full; tenant_admin/super/platform=full; manager/auditor/viewer=read.
- **D-Ω4-FECHAMENTO:** guard dinâmico por competência (write em período fechado → 422 period_closed); fechar transacional (snapshot pendências + flip atômico); reabertura exige permissão + motivo + auditoria (RN-FIN-009/RN-AUD-005).
- **D-Ω4-POS-FECHAMENTO:** liquidação de título de período fechado entra na competência ABERTA corrente (título fechado imutável no seu período).
- **D-Ω4-ESTORNO:** contra-lançamento (FinancialEntry reverso + auditoria); sem UPDATE destrutivo de valor pago.
- **D-Ω4-MOEDA:** single-currency por conta/título; agregados só somam mesma moeda (rejeita mistura); sem FX no v1. **allowlist {BRL}** no v1 (currency validado, não aceita 3-letras qualquer — correção M3 do critico).
- **D-Ω4-BRANCH:** filial adiada (branches sem @@unique([tenant_id,id]); FK composta exigiria ALTER prévio).

**Ajustes do PR1 (Ω4-1) exigidos pelo critico (blockers + médios incorporados):**
- **A1:** unique de `name` PARCIAL `WHERE is_active = true` (precedente service_quotes migration) — permite recriar conta após soft-delete.
- **A2:** `opening_balance >= 0` (saldo devedor é lançamento, não saldo de abertura) — reusa assertMoneyInRange (rejeita negativo com 400).
- **M1:** catalog.ts + tests/core-saas.test.ts NO ESCOPO do PR1 (finance NÃO herda suppliers — mapear perms por papel explicitamente).
- **M2:** auditoria das mutações via `recordRequestAuditBestEffort` na AuditLog GENÉRICA já existente (financial_account.created/updated/deleted) — não precisa mecanismo novo, reusa (correção da premissa falsa "financeiro precisa trilha própria").
- **M3:** códigos coerentes: campo inválido/moeda fora da allowlist/negativo = 400; estouro de faixa Decimal = 422; duplicate = 409.
- **B1:** DELETE lógico zera is_active=false E status='inactive'; lista filtra por is_active (não por status).

## D-Ω4-KPI-RELATORIO — KPI por relatório final do Ω4 (2026-07-17)
Espelha D-Ω3F-KPI-RELATORIO (ratificada 5/5): os PRs das 8 fatias Ω4 NÃO tocam `Kpis/*`; a reconciliação de
KPI é feita uma vez no relatório final do Ω4 (evita churn dos 5 arquivos de KPI a cada fatia pequena). A junta
de cada PR valida as contagens de execução real no corpo do PR. Sujeita a ratificação pela junta do Ω4-1.

## D-Ω4-5 — Conciliação bancária (2026-07-18, ratificado pós-junta)
Bloco Ω4-5 orquestrado por workflow multiagente (spec→ataque→implementa→drill+junta 3/3). 2 decisões de design
tomadas no ataque/implementação e RATIFICADAS pelo orquestrador:
- **D-Ω4-5-RECONCILE-META:** o write-path de conciliação (`PATCH /financial-entries/:id/reconcile`) é EXENTO do
  chokepoint assertPeriodOpen — ATRAVESSA período fechado. Fundamento: conciliação é META-DADO (não altera
  amount/direction/deleted → não muda a soma da competência; validador confirmou estruturalmente); o extrato
  bancário chega DEPOIS do fechamento (caso de uso nº1); gate-ar travaria permanentemente o estado de conciliação
  no instante do fechamento. Coerente com D-Ω4-POS-FECHAMENTO (operar contra objeto de período fechado é permitido
  quando o ato é evento da competência CORRENTE — reconciled_at = now). **IMPORTANTE p/ Ω4-6:** o guard de
  fechamento (incl. o estado 'closing', P-Ω4-4-CHOKEPOINT-CLOSING) NÃO deve bloquear reconcile — é a exceção
  documentada. Os demais movimentos (create/update/delete/reverse/pay) SEGUEM pelo chokepoint.
- **D-Ω4-5-DIVERGENCE-NARROW:** divergence_type ∈ {value, date} (não {value,date,missing,duplicate}). missing/
  duplicate são razões de NÃO-conciliação (reconciled=false), inalcançáveis num write-path que só grava divergence
  com reconciled=true → 400 invalid_divergence_type. {value,date} = "conciliado com ressalva".
- **Fix P-Ω4-4-REVERSE-MUTABLE:** reverse passa a chamar assertMutable(original) → estornar lançamento CONCILIADO
  → 422 entry_reconciled (desconcilie antes); espelha delete(); NÃO regride A1/B1 (reversal_pair_immutable).
- **P-Ω4-5-BATCH** aberta: conciliação em LOTE (CSV/OFX) adiada.

## D-Ω4-6 — Fechamento de período / trava retroativa (2026-07-18, ratificado pós-junta workflow)
Bloco central do financeiro, orquestrado por workflow (spec→ataque→implementa→drill+junta 3/3 APROVADO). Módulo novo
`src/modules/financial-period-closes/` (orquestra título+lançamento p/ o snapshot; evita ciclo financial-titles↔entries).
Decisões ratificadas:
- **Guard M2:** isPeriodClosed passa a bloquear status ∈ {closing, closed} (era só closed); {open, reopened} liberam.
  O guard é o chokepoint único → reconcile (que NUNCA chama assertPeriodOpen) fica EXENTO automaticamente (honra D-Ω4-5-RECONCILE-META).
- **Snapshot MATERIAL (M1):** computado SÓ sobre colunas financeiramente materiais (amount/direction/deleted_at/competencia +
  paid_amount/status do título) e EXCLUI reconciled/divergence_type/reconciliation_ref/reconciled_at/reconciled_by +
  updated_at/updated_by — reconcile pós-fechamento é legítimo e NÃO altera o snapshot congelado. computeSnapshot é função PURA (paridade).
- **Fechar ATÔMICO:** snapshot + flip status no MESMO write, sob pg_advisory_xact_lock(tenant:period) (serializa close-vs-close).
  Fechar 2× → 409 period_already_closed; 'closing' em curso → 409. Pendências bloqueantes (RN-FIN-008) → 422 pending_items_block_close.
- **force flag:** `{force:true}` sob a MESMA financial_period:close ignora só o gate bloqueante; snapshot grava forced:true + a lista
  sobreposta; auditoria carrega forced:true (semântica "reconhecer e prosseguir").
- **Reabrir:** POST /financial-periods/:period/reopen (perm financial_period:reopen — SÓ admins, finance EXCLUÍDO = separação de
  funções, RN-FIN-009); reason OBRIGATÓRIO (400 reason_required) + auditoria (RN-AUD-005); closed→reopened (escrivível); não-fechado→422.
  snapshot.history append-only preserva a trilha.
- **Perms novas:** financial_period:read (amplo) | close (finance+admins) | reopen (só admins).
- Residuais rastreados: P-Ω4-6-CLOSE-RACE (close-vs-writer read-skew — o mesmo lock deve ir ao guard-read do write-path Ω4-2..4,
  fase de endurecimento; controle detetivo por re-derivação existe), P-Ω4-6-REOPEN-FOUR-EYES (sem segundo ator, MVP aceita).

## D-Ω4-7 — Cheque (instrumento de pagamento com ciclo próprio) (2026-07-18, desenho pós-ataque adversarial 3-lentes)
Módulo `src/modules/cheques/` (registered→deposited→cleared/bounced; registered→cancelled). direction ∈ {received,issued}.
O desenho foi submetido a um workflow de ATAQUE adversarial em 3 lentes (dinheiro/conservação · período/competência/
chokepoint · máquina-de-estados/reversão) ANTES de codar; 3 ALTA convergentes + vários MÉDIA endereçados no código:

- **D-Ω4-7-CLEAR-MUTEX:** a transição de status é o MUTEX contra dupla-postagem. Compensar/devolver-após-compensar
  usam FLIP CONDICIONAL atômico (`WHERE status=fromStatus`; InMemory check-and-set síncrono; Prisma updateMany
  rowcount). Ordem: **reservar (deposited→cleared) → postar 1 lançamento via entryService.create → vincular
  cleared_entry_id**; falha do post (period_closed/account_inactive/currency/overflow) → **ROLLBACK cleared→deposited**.
  Perdedor da corrida → 409 transition_conflict. Invariante: cada cheque contribui com ≤1 lançamento líquido de caixa.
- **D-Ω4-7-COMPETENCIA-CLEAR:** a compensação SEMPRE posta na competência CORRENTE (server-now — a compensação é HOJE).
  A due_date "bom para"/pré-datado é MEMO puro e NUNCA entra na competência. O clear/bounce IGNORAM occurred_at do
  cliente (mata o foot-gun de datar no mês futuro). O chokepoint do create() bloqueia se o mês corrente estiver fechado.
- **D-Ω4-7-BOUNCE-NEW-ENTRY:** devolver-após-compensar (cleared→bounced) posta um CONTRA-lançamento NOVO (direção
  invertida, category='cheque_bounce', server-now) — NÃO reverse() do original. Assim NÃO é travado se o lançamento
  compensado já foi CONCILIADO (Ω4-5) e preserva a conciliação dele. Consistente com D-Ω4-5-RECONCILE-META (estorno de
  devolução é FATO bancário, não edição do original).
- **D-Ω4-7-MONEY-GATE:** as transições que MOVEM caixa (/clear, /bounce) exigem `cheques:update` E `financial_entries:create`
  (cadeia de dois requirePermission na rota + assertCanMoveMoney no serviço). Fecha a escalada de privilégio (a chamada
  service→service a entryService.create não reatravessa a rota de lançamentos). Registrado em RBAC_MATRIX.md.
- **D-Ω4-7-COMPENSAVEL:** amount Decimal(12,2) (mesma faixa do lançamento) validado no REGISTRO (>0 + assertMoneyInRange)
  → todo cheque registrado é compensável (nunca fica preso em 'deposited' por amount_overflow no clear).
- **D-Ω4-7-NO-TITLE:** o registro de cheque é INDEPENDENTE de título (title_id FORA de escopo). Liquidar título com
  cheque é o caminho payTitle(payment_method='check'). Sem dupla contagem NO módulo (ver P-Ω4-7-DUPLA-CONTAGEM p/ o
  risco de PROCESSO — fora do escopo do backend deste bloco).
KPI: PR NÃO toca Kpis/* (D-Ω4-KPI-RELATORIO). Migration aditiva 20260815000000_add_cheques (drill BEGIN/ROLLBACK: RLS
enabled+forced, policy tenant_isolation, 2 FKs compostas RESTRICT, financial_accounts intocada).

## D-Ω4-8a — Agregado financeiro backend (GET /financial-summary) (2026-07-18)
Módulo read-only src/modules/financial-summary/ que RESOLVE P-Ω4-2B-KPI-AGREGADO: os KPIs do dashboard eram somados
só sobre a página carregada (limit 100) no front; agora o BACKEND varre TODAS as linhas do tenant (título/lançamento/
conta/cheque) e devolve somas/contagens já agregadas. Lógica de dinheiro PURA compartilhada (financial-summary.compute.ts)
entre InMemory (lê os singletons) e Prisma (carrega projeções na RLS) → paridade. Money rules herdadas do Ω4-6:
aberto = status ∉ {paid,cancelled} (openAmount = Σ amount−paidAmount); vencido = aberto E due_date<now; saldo de caixa =
Σ(abertura + Σin − Σout) das contas ATIVAS; cheque pendente = registered+deposited; settledThisMonth/cashFlow por
competência (fuso de negócio). Permissão: reusa financial_entries:read (mesmo conjunto de papéis dos demais reads
financeiros; sem permissão nova). SEM migration (nenhuma tabela nova). Consumido pelo dashboard no Ω4-8b.

## D-Ω4-8b — Dashboard financeiro real (front consome /financial-summary) (2026-07-18)
Reescreve frontend/src/modules/finance/pages/FinanceiroPage.tsx (era 100% mock: FIN_KPIS/FIN_ROWS/FIN_BARS) para
consumir GET /financial-summary via o módulo novo frontend/src/modules/finance/dashboard/ (types/adapter defensivo
snake+camel/service com fallback D-007/hook), espelhando o padrão de finance/titles/. KPIs (A receber/A pagar/Saldo em
caixa/Inadimplência%), gráfico de fluxo de caixa (6 meses, alturas relativas ao máximo) e tabela de títulos recentes
agora são DADOS REAIS somados no backend (o front nunca soma). Estados: loading (placeholders), fallback (banner
honesto), vazio (mensagens). Reusa formatBRL/formatCompactBRL/formatDueDate/getTitleStatusLabel/Tone/getDirectionLabel
do adapter de títulos. Rota/permissão/sidebar já existiam (/finance, finance:read) — só troca do conteúdo.
P-Ω4-6-FRONT-RESOLVE-NAME NÃO se aplica aqui: o dashboard mostra party_name (campo de negócio modelado), não UUID de
usuário — a pendência de UUID→nome segue para a futura tela de FECHAMENTO de período (closedBy/reopenedBy). KPI: sem
Kpis/* (D-Ω4-KPI-RELATORIO).

## D-FINANCE-GATE-ALIGN — Alinhar o gate da tela /finance ao permission real do backend (2026-07-18)
Achado ao auditar a RBAC a pedido do dono: a rota /finance (dashboard) e o item de nav "Financeiro" eram gateados por
`finance:read` — uma permissão SÓ de UI que o catálogo NÃO concede a não-admins (papéis não-admin recebem `finance.read`
COM PONTO, e admins recebem tudo). O bridge `frontendPermissionAliases` não liga `finance.read`→`finance:read`, então
em PRODUÇÃO manager/finance/viewer/auditor ficavam TRANCADOS fora do dashboard (a rota exigia `finance:read` que só
admins tinham). O modo demo mascarava (o contexto mock injeta `finance:read`, com comentário chamando-a de "órfã"). O
dado do dashboard (GET /financial-summary) já é protegido de verdade por `financial_entries:read`.
FIX (frontend-only, aditivo/não-quebra): o gate de /finance passa a aceitar `financial_entries:read` (o MESMO permission
real do /financial-summary) além do legado `finance:read` (via hasAny); /finance/invoices passa a aceitar
`financial_titles:read` (como Cobranças/Pagamentos) + legado; o item de nav tenant-finance idem. Agora reach==data:
quem lê os lançamentos financeiros (o dado do dashboard) alcança a tela. `finance:read`/`finance.read` ficam como
fallback de compat inócuo (seus únicos donos reais — admins — também têm financial_entries:read); limpeza futura pode
removê-los do catálogo. Verificado: frontend check + test:smoke 514/514, backend navigation-menu/core-saas 35/35.

## D-CANCEL-INTEGRITY — Integridade atômica do cancelamento de OS (2026-07-18, ataque de desenho 3-lentes + drill vivo)
Fecha o cluster P-Ω3F6-STATUS-BYPASS + TERMINAL-GUARD + ZERO-ATOMICIDADE (pré-requisito para ligar comissões/financeiro).
- **BYPASS FECHADO:** `PATCH /work-orders/:id/status` com `status=cancelled` → 422 `cancel_via_status_forbidden` para
  TODOS (removido o ramo por-permissão que deixava manager/admin cancelar sem decisão). Cancelar é SÓ pelo `POST /cancel`
  (exige reason + decisão financeira). A fila offline do mobile chama o mesmo método → técnico de campo deixa de cancelar.
- **TERMINAL-GUARD:** create/update/delete de item financeiro E `invoice` recusam OS `cancelled` (422 work_order_cancelled).
- **ZERO ATÔMICO:** `softDeleteAllByWorkOrder` (UM updateMany, exclui faturados `invoiced_at IS NULL`) substitui o loop de
  N deletes sem transação. `cancel(zero)` com item FATURADO → 422 `has_invoiced_items` (não destrói o lastro do Título, D-Ω4-C1).
- **DB CHECK (NOT VALID):** `status <> 'cancelled' OR (decision IS NOT NULL AND decision IN {keep,keep_unpaid,zero})`.
  SEM backfill (não fabricar decisão): legadas canceladas pelo bypass ficam NULL = "sem decisão" (comissões seguram).
  **Drill vivo pegou a lógica de 3 valores do SQL** — sem o `IS NOT NULL` explícito, `false OR NULL = NULL` faria o CHECK
  PASSAR em cancelled+NULL. Corrigido e re-drilado (rejeita cancelled+NULL, aceita cancelled+keep).
- **MOBILE:** `cancelled` removido de todos os 5 conjuntos de allowedTransitions (não é transição iniciável no campo).
- **Paridade InMemory:** assertion `cancelled ⇒ decisão` no repo (espelha o CHECK). Resíduo de concorrência: P-Ω3F6-CANCEL-RACE.

## D-CHART-SERIE-TOKENS (2026-07-19, WS-UI-CARDS+CHARTS, junta cognicao-visual ALTA)
- Contexto: o `<TrendChart>` SVG (PD-004) inicialmente pintou o fluxo de caixa com os tokens de STATUS
  (`--color-status-success`/`--color-status-danger`). A junta (cognicao) vetou (ALTA): `danger #DC2626` é a cor de
  AÇÃO DESTRUTIVA (promovida em J-002/Ω3F-6b), então a barra de "saída" passava a "ler como erro"; além disso a cor
  exata do protótipo (`#10B981` entradas / `#F87171` saídas em ERP Web.dc.html) não foi preservada.
- Decisão (per J-002 "o PROTÓTIPO vence" + regra "nunca hex solto"): data-viz NÃO reusa tokens de status. Promovidos
  TOKENS DEDICADOS de série em `tokens.css`: `--color-chart-inflow: #10b981`, `--color-chart-outflow: #f87171`,
  `--color-chart-neutral: #94a3b8`. O `<TrendChart>` consome via a prop `color` da série (escape-hatch de fidelidade).
- Efeito: preserva a cor do protótipo E mantém tokens (nem hex solto no componente, nem alarme destrutivo em data-viz).
  Resolve o achado ALTA sem consolidação silenciosa (A2).

## D-SCALE-RBAC-PURCHASING (2026-07-21, PR-SCALE-1) — mapeamento "request" → purchase_orders:create

- **Contexto:** o dono autorizou "adicionar purchase_orders/reports ao catálogo e conceder CONFORME A MATRIZ". O RBAC_MATRIX.md
  linha 48 "Purchasing" dá: manager=request/approve-policy · operator=**request** · finance=budget-check · inventory=stock-driven-request ·
  field_technician=**none** · auditor=**read** · support=**support-view**.
- **Conflito resolvido (não em silêncio — §A2):** o plano inicial espelhou `inventory_items:*` (create só manager/inventory), o que
  SUB-concedia vs a matriz. A junta (validador-mestre ALTA) pegou. Como o dono disse "conforme a matriz", a MATRIZ vence o espelho.
- **Decisão:** o catálogo tem só `purchase_orders:read` e `:create` (sem perm dedicada de requisição×aprovação). Mapeamento fiel:
  - **create** → manager, operator, inventory (todos com capacidade "request"/submeter) + admins automáticos. ("request" = criar/submeter
    a requisição de compra, coerente com o mesmo "request" de Inventory movements/Workflow na matriz.)
  - **read** → manager, operator, finance(budget-check), inventory, auditor(read), support(support-view), viewer(read-only) + admins.
  - **none** → field_technician, field_dispatcher, technician (Purchasing=none p/ campo/despacho).
- **Evolução futura:** quando o domínio separar REQUISIÇÃO (operator submete) de PEDIDO/APROVAÇÃO (manager aprova), criar perms
  dedicadas (`purchase_orders:request` × `:approve`) e refinar; até lá, "request"→create é a leitura fiel do v1.

## D-INTEROP-CLAUDE-CODEX (2026-07-28) — CLAUDE.md canônico, AGENTS.md espelho-Codex, skills nos dois ambientes

- **Contexto:** o dono usa **Claude Code e Codex** alternadamente e quer o mesmo nível alto nos dois. O `CLAUDE.md` (contrato completo, 384→405 linhas) estava bem estruturado; o `AGENTS.md` era um guia curto (48 linhas) e desatualizado (Postgres/Redis "planejado"; divergência backend-C "em aberto").
- **Decisão do dono:** `CLAUDE.md` é a **FONTE DA VERDADE** do contrato de execução; `AGENTS.md` é o seu **espelho adaptado ao Codex** — mesmas regras, diferindo **apenas** onde o mecanismo é específico da ferramenta. **Alterou um, altera o outro no mesmo trabalho** (regras comuns). Em divergência, **prevalece o `CLAUDE.md`**. Isto **atualiza** a linha antiga do CLAUDE.md que dizia "valem o AGENTS.md e as fontes de verdade": as *fontes de verdade* (§A1) seguem soberanas; entre os dois **contratos espelhados**, o canônico é o CLAUDE.md.
- **Restrição respeitada:** o `CLAUDE.md` recebeu **somente inserção** (seção "Regra de espelhamento e interoperabilidade Claude Code ↔ Codex"; 21 linhas adicionadas, 0 removidas — `git diff --numstat` = `21 0`). Nenhum caractere existente apagado.
- **AGENTS.md reescrito** como espelho-Codex completo (453 linhas): porta Partes A/B/C, KPI-por-PR (§C3), autonomia por juntas (§C7), GitHub Flow (§8), baterias (§9), DoD (§10), fidelidade visual (§11). Traduções Claude→Codex: `.claude/skills/`→`.agents/skills/`; `/skill`→`$skill`/ativação automática; subagentes do Claude Code→subagentes do Codex (mesma função planejador/dev/avaliador/juntas); §A4 na perspectiva Codex. Corrigido o que o guia velho errava (Postgres/Redis = **ativos**; divergência backend-C = **resolvida** Node.js+TS).
- **Skills nos dois ambientes:** as **11 skills** de `.claude/skills/` espelhadas em `.agents/skills/` (formato portátil `SKILL.md`, 28 arquivos). Sincronizador `scripts/sync-agent-skills.mjs` (modo cópia + `--check`, sem symlink — problemático no Windows; sem gate de CI). O Claude Code descobre em `.claude/skills/`; o Codex em `.agents/skills/`.
- **Arquivos companheiros do CLAUDE.md que faltavam foram CRIADOS** (docs completos, fundados no repo real): `PROJECT_MEMORY.md`, `EXECUTION_MODEL.md`, `comando-template.md`, `API_CONTRACTS.md`, `BUILD_ORDER.md`, `screen-refs/README.md`. Valem para os dois ambientes.
- **Governança/tooling (não é bloco de feature):** KPIs de teste carregam o último valor oficial; `blocks_completed` inalterado (precedente Ω-GOV/Ω-DOCS/JUNTA-MAPAS). Decisão explícita do dono = maior fonte de verdade (§A1.1); não exigiu junta de agentes.

### D-INTEROP-CLAUDE-CODEX — continuação (2026-07-28): os 24 agentes de junta portados para o Codex

- **Contexto:** o dono perguntou se o Codex trabalharia no mesmo nível. Resposta honesta: contrato (AGENTS.md) e skills (.agents/skills) já iam; o gap real era a **junta de agentes** (§C7) — os 24 especializados viviam só em `.claude/agents/` (Claude Code). O dono escolheu **portá-los** (opção 1).
- **Feito:** espelho dos 24 em `.agents/agents/*.md` via `scripts/sync-agent-agents.mjs` — **corpo VERBATIM** de cada papel (instruções e poderes de VETO/adversarial NÃO sofrem drift), frontmatter portátil (name/description; `tools:`/`model:` do Claude removidos), + preâmbulo de orientação Codex no topo. `.agents/agents/README.md` = índice dos 24 por função + **protocolo de emulação da junta** (se o Codex não criar subagentes isolados, EMULA adotando um papel por vez: planejador→crítico→dev→cada revisor de veto num passe adversarial independente; registra votos em `docs/juntas/`; ciclos de reprovação §C7.4) + composição típica por tipo de PR.
- **Contratos:** AGENTS.md aponta os papéis + o protocolo; CLAUDE.md recebeu **+4 linhas por SÓ-INSERÇÃO** (bullet paralelo ao de skills; 0 removido). Sincronizado por `scripts/sync-agent-agents.mjs` (`--check` preserva o README).
- **Limite honesto que permanece:** a orquestração de subagentes do Codex é mais fraca/diferente da do Claude Code; a paridade de PROCESSO está garantida (papéis + regras + protocolo de emulação), mas a execução paralela isolada out-of-the-box é do Claude Code. O modelo por baixo também difere (OpenAI × Claude): processo igual ≠ saída idêntica.
- **Governança/tooling:** KPIs carregam o último valor; blocks inalterado (110).

### D-INTEROP-CLAUDE-CODEX — continuação (2026-07-28): adapters OpenAI para as 11 skills

- **Decisão do dono:** completar a metadata portátil das 8 skills que ainda possuíam apenas `SKILL.md`, usando como molde os adapters já existentes em `erp-techsolutions-code-auditor`, `flutter-ai-architect` e `ts-frontend-full`.
- **Adapters criados:** `blockchain-developer`, `cloud-architect`, `cloud-devops`, `flutter-expert`, `payment-integration`, `saas-multi-tenant`, `skill-creator` e `ui-ux-pro-max` agora possuem `agents/openai.yaml` com `display_name`, `short_description` e `default_prompt` derivados da própria skill.
- **Conflito registrado (§A2):** `origin/main` continha somente 6 diretórios de skill, embora a decisão anterior registrasse 11/28 arquivos. As outras 5 estavam presentes como arquivos não rastreados e idênticos nos dois ambientes do checkout principal. A origem `.claude/skills/` foi incorporada à branch isolada sem alterar/apagar os originais; o espelho `.agents/skills/` foi reconstruído pelo sincronizador.
- **Compatibilidade preservando metadata:** nas 5 skills comunitárias, `risk`, `source`, `date_added` e `category` eram chaves de topo rejeitadas pelo validador Codex; foram movidas sem perda para a chave permitida `metadata`. As 11 skills passam em `quick_validate.py`.
- **Prova de paridade:** `node scripts/sync-agent-skills.mjs --check` retorna `OK — 11 skills, 36 arquivos, espelho idêntico`.
- **Governança/tooling:** sem código/teste de produto; backend 1871/1877, smoke 937/937, Flutter 807/807 e `blocks_completed=110` carregados sem alteração (precedente Ω-GOV/JUNTA-MAPAS).

## D-NAV-MENU-PLATFORM-JWT (2026-07-28) — pseudo-tenant do plano de controle não entra no RBAC tenant-scoped

- **Contexto:** `GET /api/v1/navigation/menu?scope=platform` respondia `500
  AUTHORIZATION_CONTEXT_ERROR` para JWT de `platform_admin`/`super_admin` quando
  `CORE_SAAS_PERSISTENCE=prisma`. Os mesmos papéis por headers legados funcionavam.
- **Causa raiz comprovada:** o JWT usa `tenant_id="platform"` para identificar o plano de
  controle. Esse valor não representa uma linha de `Tenant` e não é UUID. Como
  os routers de `/me` e `/sessions` são montados no prefixo amplo `/api/v1`, seus
  middlewares globais interceptavam `/navigation/menu` antes do router dono e enviavam `platform` a
  `UserRoleRepository.listByUserForTenant`; o PostgreSQL recusava o cast UUID. O próprio
  router de Navegação teria a mesma incompatibilidade ao alcançar o resolvedor. O `[0]`
  observado no segundo teste era efeito posterior: `body.data` não existia depois do 500.
- **Decisão:** o `tenantContextMiddleware` continua sendo a fonte canônica comum de
  papéis/permissões para JWT e headers legados. Os middlewares dos routers `/me` e
  `/sessions` ficam restritos aos próprios prefixos, sem interceptar rotas irmãs.
  Somente o router de navegação ativa o
  opt-in `allowPlatformControlPlaneContext`: nesse caller, o pseudo-tenant `platform`
  preserva o contexto derivado do JWT assinado e não abre transação tenant-scoped.
  O padrão do middleware continua fail-closed para seus outros 53 consumidores. Para
  qualquer tenant real, o RBAC persistente continua obrigatório e substitui claims por
  assignments/grants armazenados. No menu, `platform` equivale a ausência de tenant
  ativo e nunca satisfaz itens `tenantOnly`.
- **Limites de segurança:** nenhum item de menu foi hardcoded. `operator` e `viewer` com
  `scope=platform` recebem `200 data:[]`; tenant comum também continua vazio nesse escopo;
  JWT de tenant real continua obtendo o menu pelas permissões persistidas. JWT de
  plataforma sem scope recebe somente grupos Platform e `scope=tenant` fica vazio.
- **Provas:** teste protegido `tests/navigation-menu-routes.test.ts` intocado e **7/7**
  no Prisma real (baseline 5/7); 3 cenários adversariais novos; suíte backend completa
  **1900 pass / 0 fail / 6 skip (1906 total)** após rebase em Ω5P PR-18a.
  Correção, não feature: `blocks_completed` permanece **111**.

## D-Ω-VID-01 (2026-07-30) — Identidade de veículo de terceiro como entidade de 1ª classe: ESTENDE, NÃO REVOGA D-Ω5P-09/D-Ω5P-RECON-A

- **Contexto:** requisito do dono do produto — dossiê unificado por veículo, agregando o
  checklist de coleta do guincho (mobile) + o histórico de custódia no pátio (Ω5P) +
  desfecho (resgate pelo proprietário ou leilão), navegável por um modal grande com abas
  a partir do clique numa vaga ocupada no mapa de ocupação.
- **Decisão anterior, preservada:** `D-Ω5P-09`/`D-Ω5P-RECON-A` (`docs/rodadas/omega5p/FASE0_RECON.md:121,128`,
  `docs/juntas/J-OMEGA5P.md:479`) — `ImpoundProcess` **não** tem FK para `Vehicle` (frota
  própria do tenant, `plate NOT NULL @unique`), porque o bem em custódia é de TERCEIRO e
  pode ter placa adulterada/ausente. Essa decisão **continua válida e intocada** — o
  `Vehicle` da frota segue sem relação com o módulo de pátios.
- **O que muda:** cria-se uma entidade NOVA e DEDICADA, `ThirdPartyVehicleIdentity`
  (`src/modules/vehicle-identities/`), distinta de `Vehicle`, para ser o ponto de
  agregação de UM veículo de terceiro ao longo de MÚLTIPLOS `ImpoundProcess` no tempo.
  Ela herda o mesmo espírito de D-Ω5P-09 (placa/chassi/Renavam nullable, flag
  `unidentified`+justificativa, mesmo CHECK de identidade replicado) — não reabre a porta
  que D-Ω5P-09 fechou, só formaliza o que antes vivia solto em campos de `ImpoundProcess`.
  `ImpoundProcess.identity_id` é uma FK nova, opcional, para essa entidade — nunca para
  `Vehicle`.
- **Reconciliação de identidade:** nunca automática/silenciosa. Correção de placa que
  colide com outra identidade retorna 409 sugerindo merge; merge exige `POST
  .../merge` com `reason` obrigatório e permissão dedicada `vehicle_identity:merge`
  (não coberta por `impound:update` — mesmo padrão de `release:approve`/`auction:appraise`,
  ato sensível ganha permissão própria, restrita a `tenant_admin`/`manager`/`super_admin`/
  `platform_admin`). Duplicata detectada (mesma `plate_key`, ambas ainda não mescladas)
  gera aviso ativo na UI, nunca fica silenciosa. Existe rota administrativa de estorno
  (`unmerge-admin`, só `platform_admin`, auditada) — nenhuma correção via SQL manual de
  suporte é aceitável neste domínio (mesmo padrão de rigor de auditoria do hash-chain de
  custódia).
- **Checklist do guincho passa a ser visível dentro do dossiê de custódia** — a rota nova
  exige **`impound:read` E `checklist_runs:read`** juntas (não só `impound:read`), porque
  hoje `field_technician` tem a primeira sem a segunda — reusar só `impound:read` seria
  uma escalada de privilégio real (achado da junta de revisão, `coordenador-de-acessos`).
- **Bloqueio formal:** aprovado por junta de arquitetura antes de qualquer código
  (`critico-adversarial` + `agente-dba-guardiao` + `coordenador-de-acessos`, 2026-07-30 —
  achados incorporados: FK dura em `checklist_run_id` em vez de vínculo solto; identidade
  resolvida na criação do processo em vez de só backfill assíncrono para evitar corrida
  com o sweep de reconciliação; CHECKs de enum para `confidence`/`link_source`; deep-link
  via query string `?dossie=` preservado ao trocar navegação de página cheia por modal).
- **Registro obrigatório:** este D-record cita e não sobrescreve `D-Ω5P-09`/
  `D-Ω5P-RECON-A` em silêncio, conforme §A2 do CLAUDE.md.

## D-CHK-DISPATCH-CREATE (2026-08-01) — Checklist do campo: despacho cria a run, guincheiro só responde

- **Decisão do dono (produto):** no fluxo de campo, **o despacho/operador CRIA a execução (run) do checklist**;
  o **guincheiro (`field_technician`) NÃO cria** — ele apenas RESPONDE/CONCLUI/ASSINA uma run já criada. Isso
  ratifica o desenho já expresso em `RBAC_MATRIX.md:44` (`operator` = create/answer/complete-by-scope;
  `field_technician` = answer-assigned) contra o app mobile de hoje, que erroneamente fazia o guincheiro criar
  a run offline (`getOrStartRun`) — o app será corrigido (P0b/Flutter).
- **Contexto:** a recon do gap de sync de checklist revelou perda silenciosa de dado (foto/avaria/assinatura/
  respostas nunca persistiam no servidor). O conserto exigiu resolver "quem cria a run no campo". Ver o plano
  completo do fluxo em `docs/juntas/` (a fatia PR-A/PR-B) e a recon em `mobile-checklist-sync.ts`.
- **Mecanismo (padrão efeito-de-domínio NÃO-amplificador, mesmo do Ω4C):** a criação da run é um **efeito de
  domínio de `field_dispatch:create`** (espelha o freeze do snapshot de checklist que o despacho JÁ faz em
  `FieldDispatchService.create`) — NÃO re-checa `checklist_runs:create` do despachante, então NÃO amplifica
  permissão. `checklist_runs:create` continua governando só os caminhos diretos/manuais (REST
  `POST /mobile/checklist-runs` e o `run.create` do sync) = persona **operator + admins**. A run nasce
  ligada à OS (`relatedEntityType='work_order'`, `relatedEntityId=<workOrderId>` — já suportado desde o fix
  do elo, PR-01 Ω-VID). Idempotência durável por chave determinística `client_run_key="dispatch:<workOrderId>:
  <checklistId>"` (coluna nova, migração aditiva `20260857000000`) — re-despacho não duplica.
- **"Answer-assigned" (interpretação ratificada):** para o `field_technician` inclui `checklist_runs:read`
  (baixar a run atribuída) + `:update` (responder) + `:complete` (concluir) + `:acknowledge` (assinar). O
  `catalog.ts` hoje NÃO concede NENHUMA dessas ao `field_technician` (drift vs. a matriz) — corrigido no PR-A.
  `checklist_runs:create` fica FORA do `field_technician` e também é removido do `technician` (paridade de
  campo) e do `manager` (create só operator+admins, conforme a matriz).
- **Como o guincheiro obtém o `server_run_id`:** endpoint novo `GET /api/v1/mobile/checklist-runs?workOrderId=`
  (gated `checklist_runs:read`, tenant-scoped) devolve a(s) run(s) pré-criada(s) da OS atribuída. Sem isso o
  guincheiro não teria a run à qual anexar respostas.
- **Consequência aceita (fronteira da decisão):** o guincheiro **offline sem run pré-criada** (OS não despachada
  com checklist) NÃO consegue preencher o checklist. É esperado — o preenchimento pressupõe despacho prévio (que
  ocorre online, no escritório, antes do campo). Documentado no estado de UI do app (P0b).
- **Decisões de execução delegadas à junta do PR** (recomendações do planejador): criação no despacho +
  fail-open (falha ao criar run não bloqueia o despacho); endpoint cross-tenant → 200-lista-vazia (não 404).

## D-Ω-VID-05-SEED (2026-08-01) — Resolução de identidade na criação do processo de custódia (sweep)

- **Contexto:** Ω-VID PR-05. O sweep de reconciliação abre um `ImpoundProcess` a partir de uma OS de reboque
  concluída (SISTEMA). Para fechar a corrida "backfill 1× vs. sweep contínuo" (achado #1 da junta de arquitetura),
  a identidade do veículo (`ThirdPartyVehicleIdentity`) passa a ser resolvida/criada NA MESMA transação da
  abertura do processo (não só por backfill), e os `ChecklistRun` da OS são AUTO-linkados ao processo.
- **Decisão (híbrido "semeia quando confiante"):** se a placa que o operador digitou na OS
  (`WorkOrder.service_details.plate`) passar um guard mínimo de forma (7 alfanuméricos após `normalizePlateKey`),
  o sweep RESOLVE-OU-CRIA uma identidade `confidence=PROVISIONAL, unidentified=false, plate_key=<chave>` reusando
  EXATAMENTE o mesmo lookup do backfill (`plate_key`, `confidence≠'MERGED'`, `orderBy created_at asc`) — para
  agregar com identidades pré-existentes da mesma placa (dossiê por veículo ao longo do tempo). Caso contrário,
  cria identidade `PROVISIONAL, unidentified=true, reason` neutro. O PROCESSO em si continua
  `vehicle_unidentified=true` (D-Ω5P-REC-10: a identidade do processo é confirmada pela vistoria de recepção; a
  identidade AGREGADORA é semeada pelo hint da OS, marcada PROVISIONAL = não confirmada).
- **Risco R1 (typo-collision) — mitigação:** placa digitada errada pode agregar veículos distintos. **Há DUAS
  classes** e elas têm caminhos de correção DIFERENTES:
  - **Colisão que produz ≥2 identidades ATIVAS da mesma placa** (ex.: fragmentação sob sweeps concorrentes):
    mitigada por `confidence=PROVISIONAL`, **banner `duplicateCandidates`** (PR-04) e **merge manual** (PR-04).
  - **Colisão-POR-REUSO** (placa da OS digitada errada casa EXATAMENTE o `plate_key` de UMA identidade existente
    de OUTRO veículo → o processo do 2º veículo é agregado sob a identidade do 1º; **UMA** identidade passa a
    conter processos de **DOIS** veículos): **`duplicateCandidates` e merge/unmerge NÃO a corrigem** — o banner só
    dispara com ≥2 identidades ativas (aqui há UMA), e merge/unmerge NÃO fazem SPLIT. O **único** caminho de
    correção é a **VISTORIA de recepção re-apontando `identity_id`** (ver correção FIX-JUNTA abaixo).
  - Comuns às duas: `confidence=PROVISIONAL` (nunca confirmada por hint) e o **guard de forma de placa** (não
    semeia de lixo/vazio). Alternativa "sempre provisional-unidentified" foi rejeitada como default (anula o
    objetivo do produto — dossiê por veículo só agregaria após merge manual).
- **CORREÇÃO FIX-JUNTA (2026-08-01, ratificada pela junta do PR-05 — crítico-adversarial achou 1 MÉDIA: a
  colisão-POR-REUSO não tinha caminho de correção):** a **vistoria de recepção agora RECONCILIA `identity_id`** e é
  o **caminho de correção PRIMÁRIO** da colisão-por-reuso (a vistoria é a fonte de verdade da identidade,
  D-Ω5P-REC-10). Quando o operador CONFIRMA a placa na vistoria (`saveInspection`/`upsertInspection`,
  `impound.service.ts`), o serviço calcula `plateKey = normalizePlateKey(placaConfirmada)` e o repositório, **na
  MESMA tx RLS** da vistoria, faz **resolve-ou-cria por `plateKey` confirmado** (REUSA o helper
  `resolveOrCreateByPlateKey` do PR-05) e **RE-APONTA `ImpoundProcess.identity_id`** para essa identidade — o que
  **SPLITA** a agregação errada (o processo de Y sai da identidade de X e vai para a de Y). A identidade confirmada
  **sobe `PROVISIONAL`→`CONFIRMED`** (coerente com `identity_chk`/`canonical_biconditional_chk`); a identidade
  antiga (semeada errada) fica como estava (`PROVISIONAL`), órfã de processos = linha válida/reconciliável.
  Idempotente (re-vistoriar com a mesma placa = no-op). **NÃO toca** a FSM/hash-chain (`identity_id` é metadado do
  agregado, fora da cadeia) nem `mergeIdentities`/`unmergeIdentity`. **A vistoria é a garantia de convergência
  eventual, INDEPENDENTE do guard de seed-time** — o guard estrito do sweep (`/^[A-Z0-9]{7}$/`) vs. o truthy do
  backfill deixa de importar para a convergência: a vistoria corrige qualquer que tenha sido o ramo semeado.
- **Limitações ACEITAS por desenho (documentadas):** (a) **fragmentação sob sweeps concorrentes** de OSes
  diferentes da mesma placa (READ COMMITTED → 2 identidades `PROVISIONAL` coexistindo) é aceita (D-Ω-VID-01 permite
  coexistência) — vistoria + merge reconciliam; (b) o **AUTO-link fail-closed** acopla a abertura de custódia
  (legal) a um elo navegacional (o link reverte junto se a abertura falhar) — trade-off INTENCIONAL por
  atomicidade/zero-órfão (quase-infalível por construção + re-tick de 60s auto-cura); comentado no código.
- **Fail-closed por construção (não fail-open):** identidade + link ficam na MESMA tx da abertura (diferente do
  checklist PR-A, que era fail-open por ser módulo separado). É infalível-por-construção: identity-create SEM
  unique (sem P2002/typo de corrida), FKs satisfeitas na própria tx, link por `upsert ON CONFLICT` idempotente
  (fecha a classe de bug `25P02` do PR-A). O `try/catch` por-candidato do sweep + reexecução idempotente de 60s
  = "abertura eventualmente consistente", observável, nunca perda silenciosa.
- **Ratificação:** delegada à junta do PR-05 (crítico-adversarial ataca o typo-collision e a concorrência do sweep
  contra Postgres real). §A2/§C7.3 — registrada aqui antes do código, não decidida em silêncio. **Desfecho
  (2026-08-01): APROVADO_CONDICIONADO** — o crítico-adversarial provou por PoC 1 MÉDIA real (a colisão-POR-REUSO
  não tinha caminho de correção; `duplicateCandidates`/merge/unmerge não splitam). **Condição cumprida** pela
  correção FIX-JUNTA acima: a vistoria de recepção passa a reconciliar/re-apontar `identity_id` (SPLIT provado
  vivo). Escopo do FIX-JUNTA: `impound.service.ts` (parse da placa confirmada), `impound-prisma.repository.ts`
  (`reconcileIdentityFromConfirmedPlate` na MESMA tx da vistoria), `impound.intake.types.ts`/`impound.repository.ts`
  (campo `confirmedPlateKey`, InMemory ignora — prova DB-gated) + 3 test() DB-gated novos. FSM/hash-chain/merge
  INTOCADOS; sem migração.

## D-CHK-RUN-STATUS-TONE (2026-08-01) — Tom do chip de estado da ChecklistRun na aba "Checklist do Guincho" (Ω-VID PR-08)

**Contexto:** a junta (cognição-visual) levantou §A2 que o chip de `pending_acknowledgement` ("Aguardando ciência")
usa o tom `pending` (ROXO, `.ui-tone-pending`), não âmbar. NÃO há protótipo desta view web nova (o dossiê em abas é
inédito), então não é divergência-contra-protótipo (que teria tolerância-zero).

**Decisão (ratificada, mantém a implementação):** o mapa de tons é
`in_progress→info (azul)`, `completed→success (verde)`, `completed_with_divergence→warning (âmbar)`,
`pending_acknowledgement→pending (roxo)`, `cancelled→default (neutro)`. São significados DISTINTOS —
"concluído com avarias" é um ALERTA (âmbar) e "aguardando ciência" é uma ESPERA (roxo/pending, idiomático no repo
para estados de espera). Agrupar ambos em âmbar perderia a distinção. O tom `pending` é o idioma do design system
para pendência/espera. Registrado para não reabrir por memória (§A2). Se a junta de custódia/produto quiser alinhar
a um protótipo futuro, revisitar aqui.

## D-Ω-VID-PR08-TEMPLATE-NAME (2026-08-01) — `templateName` no resumo estreito de ChecklistRun é §allowlist-safe

**Contexto:** a MÉDIA da cognição-visual apontou que a linha da aba "Checklist do Guincho" era pobre (toda run
repetia o rótulo genérico). Para dar identidade real, o resumo estreito `ChecklistRunSummary` ganhou `templateName`
(NOME do formulário), via `select: { name: true }` no `include` do template (nenhum outro campo do template vaza).

**Decisão:** o NOME do template é um RÓTULO PÚBLICO que o guincheiro já vê no app ao preencher o checklist — NÃO é
PII/hash-chain/tenant/token/path/bucket/storage-key/binário. Expô-lo sob o MESMO gate duplo (`impound:read` +
`checklist_runs:read`) é §allowlist-safe (§2.8) — é classe de dado que o próprio ator já lê. Reconciliação §A2 da
auditoria do coordenador-de-acessos (que aprovou o gate ANTES desta extensão). O DTO segue sem `tenant_id`
(teste de DTO novo prova). Ver ata `docs/juntas/J-OMEGA-VID.md` (PR-08).

## D-CHK-P1-RUN-LIFECYCLE (2026-08-02) — Ciclo de vida da execução de checklist ("responder a qualquer momento")

**Decisão do dono** (via seleção, encerrando o requisito que estava INDEFINIDO desde a arquitetura do CHECKLIST P1):
**"responder a qualquer momento" = TRAVA AO CONCLUIR/ASSINAR.**

- O guincheiro **inicia / pausa / retoma** o preenchimento da run **a qualquer momento enquanto a OS/custódia está
  ativa** (não é bloqueante num gate específico).
- Ao **CONCLUIR** (com assinatura), a run fica **IMUTÁVEL** — é a prova jurídica do estado do veículo.
- **Reabrir** um checklist concluído = **nova versão** da run (append-only), com **trilha de auditoria** de cada
  versão; nunca edição destrutiva do concluído.

**Implicação de arquitetura para o CHECKLIST P1:** a FSM da `ChecklistRun` distingue `in_progress` (editável) de
`completed`/`completed_with_divergence` (imutável); a edição pós-conclusão cria uma nova run vinculada (versão), não
altera a existente. Espelha a disciplina append-only já usada na custódia (hash-chain) e no extrato financeiro.
Registrado ANTES de codar o P1 (§A5 — decisão material vai para arquivo, não fica só no chat).

## D-CHK-P1-REOPEN-RBAC (2026-08-08) — Quem reabre uma vistoria concluída (CHECKLIST P1 PR-03)

**Decisão de implementação** de `D-CHK-P1-RUN-LIFECYCLE` (a decisão do dono, acima, não nomeava o papel).

**Permissão NOVA `checklist_runs:reopen`** — deliberadamente NÃO reusa `checklist_runs:update`. O campo
(`field_technician`, `technician`) tem `update` para RESPONDER a vistoria; se a reabertura pendurasse em
`update`, quem assinou destravaria a própria assinatura, esvaziando a imutabilidade que a decisão do dono
criou. Distribuição: `super_admin`/`platform_admin` (catálogo integral), `tenant_admin` (herança, filtro
não-`platform:`) e **`manager`** (gestão da operação). NÃO: operator, field_dispatcher, technician,
field_technician, finance, inventory, auditor, viewer, support. Precedente direto no repo:
`financial_period:reopen` — reabrir o que já foi fechado é sempre permissão à parte da de operar.

**Consequências gravadas junto (mesma fatia):**
- A reabertura NUNCA edita a run concluída: nasce uma nova run com `reopened_from_run_id` + `reopen_reason`
  (migração aditiva `20260860000000`, com CHECK biconditional, anti-auto-referência, FK composta tenant-first
  RESTRICT e unique `(tenant_id, reopened_from_run_id)` = anti-dupla-reabertura). Motivo é OBRIGATÓRIO.
- Evento de domínio **`checklist_run.reopened`** (novo), NUNCA `checklist_run.created`: este último alimenta a
  métrica FATURADA `checklist_runs_count`, e cobrar de novo pela correção seria cobrar duas vezes o mesmo
  trabalho de campo.
- `PATCH /mobile/checklist-runs/:runId` deixou de aceitar `status: completed*` (409
  `run_completion_requires_complete`): concluir carrega assinatura, `completed_at/by`, auditoria e evento —
  não pode acontecer pela edição de rascunho. O PATCH continua podendo `cancelled`.
- **OPS (auto-FK RESTRICT):** `checklist_runs` passou a referenciar a si mesma. Remoções em massa por
  organização precisam apagar as VERSÕES REABERTAS antes das originais — o RESTRICT é verificado linha a
  linha, não no fim do comando.

## D-CHK-P1-APPLICABILITY (2026-08-03) — Modelo de aplicabilidade de checklist (CHECKLIST P1, PR-04)

**Decisões do dono** (ratificadas após ataque adversarial do `critico-adversarial`, que ancorou o desenho no
precedente já existente de **Tarifas** — `service_catalog_id? + customer_id?` + resolução determinística
`pickApplicableTariff` + guarda anti-sobreposição). O dono cravou 4 pontos:

1. **Eixo de serviço = AMBOS** (serviço concreto do catálogo **+** tipo-de-serviço soft-enum). Precedência
   **serviço concreto > tipo > any(NULL)**. `CHECK (num_nonnulls(service_catalog_id, service_type) <= 1)` na regra.
2. **Cardinalidade = N:N** (um OU vários checklists por OS) — "vai depender do tipo do serviço ou exigência do
   cliente, o operador poderá definir isso no envio do checklist". ⇒ tabela de **junção `work_order_checklist`**
   (não o `WorkOrder.checklist_id` single, que sobrevive só como retrocompat); a resolução devolve um **conjunto**;
   e há um passo de **ajuste do operador no ENVIO/despacho** (adicionar/remover checklists antes de enviar ao
   guincheiro). O crítico já exigia a coluna de **fase** (`role`: coleta/entrega/genérico) — reforçada aqui (o enum
   já separa `towing_collection`/`towing_delivery`).
3. **Custódia = DENTRO do escopo.** A aplicabilidade também resolve o checklist da custódia de pátio — precisa
   **discriminar contexto** (checklist de campo vs. vistoria de entrada no pátio); provável extensão do eixo `role`
   (ex. `custody_field`/`custody_yard`) ou um discriminador de contexto. Reconciliar com o AUTO-link do dossiê por
   perfil de jurisdição (não duplicar caminho).
4. **Momento do binding = STICKY NA CRIAÇÃO da OS.** Resolve e grava o conjunto aplicável quando a OS é criada
   (não lazy no despacho); trocar cliente/serviço depois NÃO troca o checklist embaixo do operador. Marcador
   **`checklist_source` (`resolved`|`manual`)** para o override manual continuar vencendo e ser auditável; API com
   **tri-state** (ausente=resolver / null=limpar / valor=override). SEM backfill de OSs existentes.

**Determinismo (bloqueante do crítico, incorporado):** `partial-unique WHERE is_active AND deleted_at IS NULL` por
bucket (`serviço×tipo×cliente×role`) = "um checklist ativo por bucket" + **ordem total** na leitura (específico→geral;
tiebreak `created_at desc, id asc`) — espelha o Tariff. `priority` NÃO é desempate primário. Resolução ignora template
não-publicado/soft-deleted (mesma regra do freeze do despacho). Migração **aditiva** (tabela nova + junção + coluna
`checklist_source`), RLS ENABLE+FORCE+policy, partial-unique/CHECK em SQL bruto (Prisma não expressa).

**Consequência de escopo:** por N:N + custódia + ajuste-no-envio, a "PR-04" vira uma **sub-sequência** (modelo+resolução
→ junção WO↔checklist + sticky-no-create → ajuste do operador no envio → custódia → `available` mobile real). Detalhada
no comando de cada sub-PR. Ver ata `docs/juntas/J-CHECKLIST-P1.md`.

**FORA de escopo confirmado:** re-resolução/backfill de OSs já criadas; `priority` como eixo primário.

**NOTA DE SUPERSEDER (2026-08-12, junta `J-CHK-P1-PR04C-identidade-da-juncao`, 3×0 unânime).** Esta decisão
**não** trata do eixo de deduplicação do resultado da resolução. O #345 implementou dedup por **modelo**
(`templateId`) como "proteção anti-duplicata" — escolha de implementação **sem decisão por trás**, que
tornava impossível "o mesmo formulário na coleta E na entrega". Esse par é o caso de uso central do app: a
tela de comparação carrega UM schema e confronta as duas execuções, e o resumo de divergências é prova
jurídica. A junta corrigiu o eixo para **FASE**: a mesma vistoria nunca é pedida duas vezes no mesmo momento
(o que a proteção queria), mas coleta+entrega do mesmo modelo passam a ser possíveis. A identidade da junção
(PR-04c) é `(tenant_id, work_order_id, checklist_id, role)`. Nada mais desta decisão muda.

---

## D-KPI-INDEX-PAINEL (2026-08-04) — o `Kpis/index.html` é o ARTEFATO PRINCIPAL de acompanhamento, não os JSON

**Decisão do dono (verbatim):** *"ajuste a documentação para nao atualizar somente o kpi.json, o principal
arquivo é o index.html onde vc vai reorganizar colocar graficos para uma melhor visualização."*

**Contexto.** A §C3 (D-KPI-PER-PR) já obrigava atualizar `kpis-latest.json` + `kpis-history.*` + `index.html`
por PR, e o `app.js` já hidratava os **cards** e o **histórico** em runtime a partir dos JSON (correção da era
Ω4, em que o HTML hardcoded congelou por 15 PRs). O que faltava: o painel entregava **texto**, não **leitura**.
122 snapshots de 15/06 a 04/08 viviam só como lista cronológica — ninguém enxerga tendência numa lista.

**O que fica decidido.**
1. O painel é a **entrega**; os JSON são a **fonte de dados**. A §C3 ganha o item **0** (espelhado em
   `CLAUDE.md` e `AGENTS.md`, regra de espelhamento D-INTEROP-CLAUDE-CODEX).
2. **Visão gráfica obrigatória** (`#charts-section`), em **SVG inline e zero dependência** (PD-004 — a decisão
   de gráficos já vigente no frontend vale aqui também): cobertura de testes por entrega (3 séries), blocos
   entregues, entregas por rodada, ritmo de entrega (testes adicionados por PR).
3. **Honestidade (D-007):** toda série sai do `kpis-history.json`. Sem servidor (`file://`) o fetch falha, a
   seção **fica escondida** e o painel não inventa curva. Número cravado no `app.js` divergente do JSON é
   proibido — o embutido é só fallback do último merge, rotulado como tal.
4. PR que **inaugure uma dimensão nova** (métrica, rodada, trilha) entrega **no mesmo PR** a visualização
   correspondente. Número novo sem lugar no painel = entrega incompleta.
5. **Guard permanente** `tests/kpi-dashboard-charts.test.ts`: executa o `app.js` de verdade com DOM/fetch
   stubados e falha se (a) um contêiner de gráfico sumir do `index.html`, (b) a legenda defasar do último
   snapshot do history, (c) a seção aparecer sem dado real. Mesmo espírito do guard de CSS do padrão `pat-*`:
   `tsc` não tipa HTML/CSS e os smokes não fazem layout — sem guard, defasa em silêncio.

**Cronograma.** No mesmo trabalho nasce `docs/CRONOGRAMA.md` (onde estamos / para onde vamos), também pedido
pelo dono, com a fila priorizada e a faixa **bloqueada por decisão humana** (go-live pago, rotação da chave do
Google Maps, nomeação de RBAC) explicitamente separada do que sigo sozinho.

## D-MAPA-PIXEL (2026-08-06) — Mapa Operacional recriado "pixel a pixel" do protótipo do dono; supersede parcial de J-MAPAS-4/6/7

**Pedido do dono (verbatim):** recriar o Mapa Operacional **"pixel a pixel"** a partir do protótipo
desenhado por ele no Claude Design (`Mapa Operacional.html`, raiz do repo) — **"focar no mapa, a
sidebar deixe de fora desta correção"**. Prioridade máxima. Plano da Junta de Mapas (J-MAPAS-10):
`agent-orchestration/omega/planos/PLANO-MAPA-PIXEL.md` · dossiê geo datado: `docs/maps/kb-mapas.md §(j)`.

**Registro A2 (sem consolidação silenciosa) — o que o protótipo do dono SUPERSEDE:**
1. **Focus-city (J-MAPAS-4)** — a câmera "focar na cidade com mais técnicos" (clustering) é
   substituída pela **memória da visão do operador** (localStorage `techsol.mapaOp.view.<tenantId>`,
   default Brasil z4, savenote) — comportamento desenhado pelo dono no protótipo (artefato mais novo
   prevalece). Helpers/testes de focus-city saem no PR-2 (espelho Google).
2. **Popups D/E de alocação (J-MAPAS-7)** — substituídos pelos gestos do protótipo: seleção de OS →
   "Alocar" por linha com km/min honestos · popup do marker com 3 técnicos mais próximos · drag-and-drop
   nativo HTML5. O índice de conclusão NÃO morre (vira opção de ordenação, mesmo gate field_dispatch:create).
   Mesmo endpoint real: POST /api/v1/operations/dispatches (404/409/422 preservados).
3. **Chrome da página (J-MAPAS-6/Ω1)** — page-heading, SummaryCards, barra de filtros e params de URL
   `status|team|stale|q` saem (legenda-filtro de 8 itens + filtros do painel do protótipo assumem);
   deep-link `?workOrderId` permanece. Ações de gestão de despacho saem do mapa (ficam na tela Despachos).
4. **Cores/agrupamento** — status e prioridades adotam as cores do protótipo; paused/blocked/offline
   agrupados como "Fora de serviço" NO MAPA (rótulo real preservado no detalhe); 2 faixas de "antiga"
   (3/10 min) viram item único (limiar 15 min existente).
5. **Exceções de honestidade (D-007 vence copy verbatim, registradas):** toast de alocação e ETA/km
   mantêm rótulos honestos ("~X km (linha reta)", "~Y min (estimado, sem trânsito)") — nunca "chegada
   estimada" cravada; countdown de SLA só com prazo real (M-7 preservado).

**Custo/provedor:** US$ 0; MapLibre + OpenFreeMap mantidos com estilo CLARO próprio "voyager-like".
**CARTO Voyager raster (do protótipo) REJEITADO como fonte de tiles:** uso comercial exige Enterprise
license (carto.com/basemaps, verificado 2026-08-06) — adotá-lo seria serviço pago novo (junta-5 + PD).
Nenhuma dependência nova (Leaflet rejeitado). Junta-5 + PD **não disparam**; junta normal (≥3).
Execução: PR-1 (MapLibre default completo) → PR-2 (espelho Google + faxina). Próximo: dev-mapas.

---

## D-CHK-P1-APPLICABILITY-SEMANTICA (2026-08-10) — as duas semânticas da aplicabilidade, e a PR-04 fatiada em 04a/04b/04c

**Complementa (não substitui) a `D-CHK-P1-APPLICABILITY`.** Aquela decisão é do dono e cravou 4 pontos;
esta registra o que ela **não fechava sem ambiguidade** e que foi a **voto de junta** (§C7.1, 3 agentes:
`planejador-mestre` · `critico-adversarial` · `coordenador-de-acessos`), mais a mudança de sequência
acertada com o dono durante a execução. Ata completa, com o voto vencido e os argumentos:
`agent-orchestration/omega/juntas/J-CHK-P1-PR04-aplicabilidade.md`.

**Por que foi a voto antes do código:** o vínculo é **STICKY na criação da ordem de serviço** e **sem
backfill** (a própria decisão do dono põe re-resolução fora de escopo). Errar congela a vistoria errada
naquela ordem **para sempre** — ela é preenchida em campo, assinada e vira prova jurídica (PR-03).

1. **`generic` é FALLBACK, não parcela que soma (2×1).** Só entra se NENHUMA fase concreta
   (coleta/entrega) casou para aquela ordem. Votos: `planejador-mestre` e `critico-adversarial`
   FALLBACK; `coordenador-de-acessos` IRMÃO (vencido). Razões: cada vistoria a mais é **trabalho real do
   guincheiro em campo**; vistorias sobrepostas pedindo as mesmas fotos produzem "tudo OK" em série e
   **degradam o valor probatório de todas**; e a assimetria do arrependimento — FALLBACK→soma é aditivo
   depois, soma→FALLBACK seria **retroativo** sobre ordens com vistoria já assinada e imutável.
   **Custo aceito (do voto vencido, registrado §A2):** ação à distância no tempo — o genérico para de se
   aplicar porque alguém criou uma regra de fase semanas depois, sem ninguém editar a regra genérica.
   **Mitigação que entrou por causa desse voto:** a resolução devolve `shadowed` (toda regra que casava e
   perdeu, o genérico preterido inclusive) — sem esse rastro, "o operador ajusta no envio" seria ficção.
2. **CLIENTE vence SERVIÇO na precedência (3×0, unânime).** Ordem total: **(cliente nomeado > cliente
   qualquer) → (serviço concreto > tipo > qualquer) → `createdAt` desc → `id` asc.** Razões: o primeiro
   critério de desempate de `pickApplicableTariff` (`src/modules/tariffs/tariff.repository.ts:158`) — o
   precedente que a decisão do dono manda ancorar — **já é o cliente**, e o plano original citava o
   precedente para contrariá-lo; a frase do dono *"serviço concreto > tipo > any(NULL)"* é ordem **dentro
   do eixo de serviço**, não ranking entre eixos, e **sobrevive intacta como segunda chave** (nenhuma
   palavra dele é descartada); e a assimetria do erro — cliente-domina coleta prova A MAIS, serviço-domina
   deixa **o cliente que pagou pela exigência sem a prova contratada**, irrecuperável (não se re-vistoria
   veículo já entregue).
3. **A PR-04 vira três fatias** (acertado com o dono): **04a** fundação **INERTE, sem superfície HTTP**
   (banco + domínio + resolução) → **04b** fecha os 2 bloqueadores → **04c** CRUD + vínculo N:N + sticky +
   ajuste do operador **tudo junto**, o recurso ligando inteiro. Motivo: publicar tela de regra antes do
   consumidor é **configurar e nada acontecer** — a doença já registrada em `P-CHK-CHIPS-SEM-CONSUMIDOR`.
   Por isso a 04a não tem serviço, controller, rota nem permissão nova, e nada em `src/` importa o módulo.
4. **`custody_yard` NÃO foi reservado no CHECK** (fases aceitas: `collection`/`delivery`/`generic`). O
   ponto 3 da decisão do dono deixa em aberto se a custódia de pátio é valor do eixo `role` ou um
   discriminador próprio; reservar agora congelaria a escolha do eixo antes da decisão. Estender é aditivo.
5. **Pré-requisitos de merge da PR-04b** (não são backlog): `P-CHK-FLUTTER-KIND-COLAPSA` (o enum do app
   colapsa fase desconhecida em `collection` e pode fazer a tela de comparação produzir **divergência
   falsa**) e `P-CHK-CUSTODIA-AUTOLINK-SEM-FILTRO` (o AUTO-link do dossiê varre todas as vistorias da
   ordem, sem filtro, para dentro de prova jurídica — a aplicabilidade multiplica vistorias por ordem).
6. **`API_CONTRACTS.md` não foi alterado, de propósito:** a fatia não cria, altera nem remove endpoint —
   a superfície REST fica byte-idêntica e o índice de contratos continua exato. Documentar ali uma
   capacidade sem endpoint plantaria no documento o mesmo engano ("parece que existe") que esta fatia foi
   desenhada para evitar. Entra na 04c, com rota de verdade.

**Provas da 04a (execução real medida em 2026-08-10, com as frentes ainda rodando em paralelo):** resolução
pura **14/14**; repositório em memória **20/20**; estrutura contra o PostgreSQL real **11/11** (cada caso em
transação com ROLLBACK); repositório Prisma contra o PostgreSQL real **11/11**; `npm run check` verde. A
guarda de bucket foi provada por **MUTAÇÃO reexecutada de primeira mão**: com `NULLS NOT DISTINCT` a 2ª
regra curinga do mesmo bucket colide; trocando o índice pelo **padrão do PostgreSQL**, ela **não** colide e
**duas regras curinga passam a conviver no mesmo bucket** (a ambiguidade que o índice existe para impedir) —
mutação feita dentro de transação com ROLLBACK, com o índice real reconferido depois. A suíte de **estrutura**
entrou no job `backend-postgres`; a do **repositório Prisma** ainda **não** entrou (registrado como item em
aberto na ata — sem isso ela vira pulo em CI e o Postgres não é exercido para o repositório).

---

## D-PLANEJADOR-MODELO-FABLE (2026-08-11) — o `planejador-mestre` roda em Fable, obrigatório na revalidação

**Decisão do dono (verbatim):** *"o planejador deve usar o fable por default, quando ha correção de codigo e o
fluxo volta para o planejador, na validação desse codigo o fable é o modelo obrigatorio"*.

**O que fica valendo.** O papel `planejador-mestre` executa em **Fable por padrão**, independente do modelo da
sessão. E quando a junta reprova, o código é corrigido e o fluxo **volta para ele** — o replanejamento do
protocolo de dificuldade (§C7.4) e a **validação do código corrigido** — o Fable é **obrigatório**, não
preferência.

**Por que o ponto de revalidação é o crítico.** É onde um plano fraco reintroduz o defeito que a junta acabou
de pegar, e este bloco já viu isso: no PR-04a o plano propôs "serviço domina cliente" **citando o precedente
do Tariff para contrariá-lo** — o primeiro critério de `pickApplicableTariff` é justamente o cliente. Só a
junta pegou; o plano teria congelado a vistoria errada em toda ordem de serviço, sticky e sem backfill.

**Onde a regra vive (para não depender de quem invoca lembrar):**
- `.claude/agents/planejador-mestre.md` — frontmatter `model: fable` + nota no corpo. Vale para toda chamada
  de `Agent`/`Workflow` que use `subagent_type: planejador-mestre`.
- `.agents/agents/planejador-mestre.md` — espelho Codex (§D-INTEROP-CLAUDE-CODEX).
- `CLAUDE.md` §C7.6 e `AGENTS.md` §C7.6 — a regra comum, espelhada no mesmo commit.

**Correção de raiz junto:** `scripts/sync-agent-agents.mjs` **apagava** a linha `model:` ao espelhar (ela era
tratada como "linha Claude-específica", junto de `tools:`). Isso foi observado na primeira aplicação desta
decisão: o espelho nasceu sem a regra. `tools:` continua saindo (é mecanismo sem equivalente no Codex), mas
`model:` **é regra de execução do papel** e agora sobrevive à sincronização — senão o contrato se perderia em
silêncio a cada `sync`.

**Exceção única:** indisponibilidade do modelo. Nesse caso a junta segue com o modelo disponível e o desvio
vira **nota explícita na ata** — nunca silêncio.
---

## D-KPI-DUPLA-REVOGADA (2026-08-12) — o painel de KPI é UM só; o do Flutter foi descontinuado

**Decisão do dono (verbatim):** *"apaguei, nao é mais necessario o kpis flutter"*.

**O que muda.** `mobile/flutter_app/Kpis/` deixa de existir. A **política dupla** de KPI (§C3.2 na redação
anterior: "PR que toque Flutter/mobile atualiza também `mobile/flutter_app/Kpis/*`") está **REVOGADA**. O
painel é **`Kpis/`**, único, e a métrica `flutter_tests` vive nele como qualquer outra.

**Por que faz sentido.** Dois painéis exigiam paridade manual de `version`/`block` a cada PR que tocasse
mobile — trabalho dobrado cujo único produto era a chance de divergirem. A trilha Flutter nunca precisou de
painel próprio: ela é uma linha do painel do projeto.

**O que foi ajustado no mesmo trabalho** (regra de espelhamento — `CLAUDE.md` e `AGENTS.md` juntos):
- §C3.2 — a política dupla vira a revogação, com o porquê.
- §C3.6 — sai o "mexeu nos dois → atualizar ambos".
- §C4 — o escopo obrigatório de KPI deixa de citar o caminho mobile.
- §9 (bateria) — sai o `node --check mobile/flutter_app/Kpis/app.js`, que agora apontaria para nada.
- `Kpis/kpis-latest.json` → `policy.dual_kpis = false` e as regras reescritas.

**Registro honesto de um erro meu no meio disto.** Vi os 7 arquivos apagados na árvore, presumi acidente da
limpeza de disco e **restaurei com `git checkout --`** — desfazendo a decisão do dono sem perguntar. O dono
corrigiu. A guarda que eu tinha acabado de escrever no `scripts/post-merge-cleanup.sh` também contava essa
história errada (afirmava acidente como fato) e foi reescrita: ela agora **avisa** sobre remoção de arquivo
rastreado e diz explicitamente para **não reverter por reflexo** — pode ser decisão de quem apagou.

**Histórico preservado (§A5):** os comandos `B-1xx`, atas e snapshots antigos que citam o painel mobile
**não** foram reescritos — são registro do que era verdade na época.

---

## D-PORTEIRO-POS-MERGE (2026-08-12) — nenhum bloco novo começa sem parecer independente do merge anterior

**Decisão do dono (verbatim):** *"no merge de um pr, antes de começar outra demanda, crie um agente com fable
que vai verificar o que foi entregue, verificar os testes, com tudo certo vai dá start na proxima demanda, o
angente vai nascer na conclusao de um merger, vai revalidar e entao dá start na proxima demanda e vai dormir
ate o proximo merge"*.

**O buraco que ele fecha.** Até aqui, **quem entrega é quem atesta a própria entrega** e emenda direto no
bloco seguinte. Esse auto-atestado já deixou passar, nesta mesma rodada: número de KPI que ninguém
reexecutou, promessa no corpo do PR que o código não cumpria (reprovação de plano por isso **duas vezes**),
pendência bloqueante esquecida, limpeza pós-merge não feita, e arquivo rastreado sumindo em silêncio.

**Como funciona.** O agente `porteiro-pos-merge` **nasce na conclusão de cada merge**, roda em **Fable**
(frontmatter `model:`, vale sem quem invoca lembrar), audita os 8 pontos do seu papel — merge íntegro ·
promessa × diff · contagens **reexecutadas** · KPI fechado (§C3.5) · ata da junta (§C7.1) · pendências ·
limpeza (§C5) · pré-requisitos do próximo alvo — e termina com **uma** linha: `LIBERADO` /
`LIBERADO COM RESSALVA` / `BLOQUEADO`. Depois disso, morre até o próximo merge.

**Poder real:** se uma pendência marcada como **BLOQUEIA** o próximo PR-alvo continua aberta, o start é
**negado**. É o que diferencia pendência *registrada* de pendência *respeitada*.

**Ele não conserta nada.** Audita e decide o start; consertar é de quem entrega. E não aceita relato de
terceiro: sem comando executado não há parecer — se algo não pôde ser rodado, isso entra escrito, em vez de
virar presunção de que passou.

Ciclo de vida atualizado em `CLAUDE.md`/`AGENTS.md` §C2.8 (regra de espelhamento, mesmo commit).

---

## D-O6R-REGISTRO-NO-BACKLOG (2026-08-14) — os 29 achados da auditoria Ω6R passam a existir no controle operacional

**O que foi decidido.** Os **29 achados** da auditoria total **Ω6R** (15 P0 + 14 P1), até então existentes
apenas em `docs/revisoes/O6R/`, foram registrados em `agent-orchestration/controle/pendencias.md` como
pendências operacionais — agrupados nos **11 blocos de correção** do `PLANO_O6R.md`
(`P-O6R-B01`..`P-O6R-B11`), com o índice em `P-O6R-BACKLOG` e **cada achado com sub-entrada própria pelo ID
original** (`### Ω6R-XXX-NNN`), localizável por `grep`.

**O problema que isso resolve.** A auditoria mergeou na `main` pelo PR **#347** (`e80430a`), com veredito de
junta **J-6R: REPROVADO PARA PRODUÇÃO, 5×0**. Medido antes deste registro: `grep O6R` em `pendencias.md` e
`decisoes.md` na `main` devolvia **0 ocorrências nos dois arquivos**. Ou seja: o planejador que abrisse o
controle operacional para escolher o próximo bloco **não veria** escalada de privilégio de organização para
plataforma (`Ω6R-SEC-001`), tomada de conta por e-mail homônimo (`Ω6R-TEN-001`), o compose de produção com
persistência em memória (`Ω6R-DAT-001`) nem o worker que nunca sobe em produção (`Ω6R-DIN-006`). O documento
de revisão é **relatório**; o que dirige a execução do próximo bloco é o `controle/`.

**Fundamento no contrato.** §A5 — "tudo materialmente relevante … vai para arquivo/estrutura operacional, não
fica só no chat nem só no corpo do PR"; um veredito de reprovação para produção com 15 P0 é o caso extremo de
"materialmente relevante". §A6 — "registrar decisões e pendências em `controle/`" e "não esconder conflitos".
A diferença prática é entre pendência **registrada** e pendência **respeitada**: só a segunda chega ao
porteiro pós-merge (§C2.8), que precisa responder "alguma pendência que BLOQUEIA o próximo alvo continua
aberta?" — pergunta impossível de responder olhando um diretório de revisão que o `controle/` não referencia.

**O bloqueio ficou explícito, achado a achado.** A deliberação da J-6R (`docs/revisoes/O6R/ATA_J6R.md:47`)
bloqueia *"deploy produtivo e features nos módulos atingidos até concluir os blocos P0 do `PLANO_O6R.md`; P1
vem antes de nova feature no módulo correspondente"*. Cada entrada carrega o campo **Bloqueia**, com destaque
para as trilhas que têm trabalho em fila **hoje**, verificado e não presumido:
- `Ω6R-DIN-005` (checklists/cloud-usage) — a trilha **CHECKLIST P1 está em execução agora** (árvore de
  trabalho na branch `feat/chk-p1-pr04c-a-aplicabilidade-ligada`, pendências `P-CHK-*` abertas mirando
  PR-04c/PR-05). Agravante registrado: a aplicabilidade é multiplicador de vistorias por ordem, e é
  exatamente a unidade faturável que o achado deixa cair em silêncio.
- `Ω6R-SEC-002` (work-orders/approvals/RBAC) — aprovar/rejeitar usam a mesma permissão de editar OS, que o
  técnico tem; a própria trilha de checklist grava no caminho de criação de OS (vínculo sticky).
- `Ω6R-ARQ-004` (field-dispatch) — `P-Ω3F7B-MAPA-ETAPA` (ABERTA) põe em fila justamente o snapshot por etapa
  **do despacho**, o agregado que pode nascer sem evento de linha do tempo.
- `Ω6R-QUA-001/002/004/005` (mobile) — `P-MOBILE-OS-SEEDS` e `P-MOBILE-BANNER-INTEGRACAO` (ambas ABERTAS)
  já apontam para o **PR-08 (reconciliação mobile)**.

**O que esta decisão NÃO faz (§A2).** Não resolve, não fecha, não reprioriza e não contesta nenhum achado;
não altera `docs/revisoes/O6R/**` (escopo de outra frente); não altera código, teste nem KPI. Severidade e
bloco vieram transcritos do `achados.jsonl`/`PLANO_O6R.md`, inclusive a **divergência preservada** em
`Ω6R-DIN-007` (P0 por 3×2; A3 e A4 defenderam P1).

**Verificação de primeira mão, e seus limites (§A6 — fato × hipótese).** As **29 âncoras arquivo:linha** foram
abertas e lidas na `main` (`e80430a`) antes de serem transcritas, e o código encontrado confirma a descrição do
achado no ponto citado — os 15 P0 e os 14 P1. Isso é fato registrado como fato. Três coisas **não** foram
verificadas e estão escritas como não-verificadas nas próprias entradas: (a) se a correção proposta por cada
bloco é a correta; (b) o esforço estimado; (c) o alcance de cada achado além da linha citada. Um ponto isolado
ficou explicitamente marcado como não reconferido: no `Ω6R-QUA-004`, se o backend lê o campo `user_id` que o
app envia no *assign*.

**Defasagem registrada junto:** `Ω6R-QUA-004` nasce no backlog **já parcialmente superado** — o componente
"timeline" foi corrigido pelo PR **#351** (`7e60b90`), conferido diretamente em
`mobile/flutter_app/lib/features/work_orders/data/work_order_remote_api.dart:122-138` na `main`. Os outros dois
componentes seguem ativos. O registro em `docs/revisoes/O6R/` ainda marca o achado como `ativo` e superados = 0;
corrigir **aquele** registro é de outra frente, e esta entrada não o toca — apenas não repete o erro.

---

## D-O6R-RASCUNHOS-DEFERIDOS-AO-HUMANO (2026-08-14) — os rascunhos D-001..D-004 do Ω6R são PAUTA ABERTA, não decisão vigente

**Registro de fronteira, para que ninguém confunda proposta com norma.**

A ata da J-6R encerra com (`docs/revisoes/O6R/ATA_J6R.md:47`, verbatim): *"O humano delibera os rascunhos
arquiteturais D-001..D-004."* Ou seja: os quatro documentos abaixo **não foram decididos por junta, não foram
aprovados pelo dono e não valem como norma**. Eles são **pauta aberta** aguardando deliberação humana — e
mudam fundações do sistema, o que é precisamente o motivo de a junta os ter deferido em vez de votá-los.

| Arquivo (em `docs/revisoes/O6R/`) | Tema proposto | Motivado por | Estado |
|---|---|---|---|
| `D-001-identidade-global-tenancy.md` | subject global do IdP separado de `User`/membership tenant-scoped; e-mail deixa de ser chave de autorização; papel global só por operação de plataforma com SoD | Ω6R-SEC-001, TEN-001 | **PROPOSTA — não deliberada** |
| `D-002-uow-outbox.md` | Unit of Work tenant-scoped (uma `$transaction` por comando multi-write) + Outbox/Inbox por event ID/fingerprint | Ω6R-DIN-001/003/005/008/009, ARQ-004 | **PROPOSTA — não deliberada** |
| `D-003-jobs-duraveis.md` | Redis com claim atômico/Streams, lease, reclaim, DLQ, schedule singleton e worker em processo separado | Ω6R-ARQ-001/002, PERF-001 | **PROPOSTA — não deliberada** |
| `D-004-contratos-clientes.md` | fixture versionada de envelope por endpoint mobile crítico; teste contra o cliente Dio concreto; sync só confirma após persistência + confirmação remota | Ω6R-QUA-001/002/004/005 | **PROPOSTA — não deliberada** |

Os quatro trazem `Status: proposta` no próprio cabeçalho (verificado na `main`, `e80430a`).

**AVISO DE COLISÃO DE NOMES — leia antes de citar "D-001".** Este arquivo (`controle/decisoes.md`) **já tem**
decisões suas chamadas `D-001`, `D-002`, `D-003` e `D-004`, do começo do projeto (estrutura documental v1;
repositório organizado pelo estado real do GitHub; baseline de backend consolidada; rodada Fase 2 com
auto-merge) — essas **são decisões aplicadas** e **não têm relação nenhuma** com os rascunhos do Ω6R. São
séries homônimas de universos diferentes. Regra para daqui em diante: os rascunhos da auditoria **só podem ser
citados com o prefixo da rodada e o caminho** — `Ω6R D-002 (docs/revisoes/O6R/D-002-uow-outbox.md)` — nunca
como "D-002" solto. Um `D-00N` sem qualificação neste arquivo é a decisão histórica do projeto.

**Consequência operacional.** Enquanto o dono não deliberar, nenhum bloco pode invocar `Ω6R D-001..D-004` como
autoridade para reestruturar identidade, transação, jobs ou contratos de cliente. Os blocos
`B-O6R-01`..`B-O6R-11` do `PLANO_O6R.md` (registrados em `pendencias.md` como `P-O6R-B01`..`P-O6R-B11`) são o
**caminho de correção aprovado pela junta**; os rascunhos são a **discussão arquitetural de fundo** que o
humano ainda vai abrir. Quem confundir os dois estará reestruturando fundação com base num documento que diz
"proposta" na primeira linha.

**Fronteira desta entrada (§A2):** ela **registra o deferimento**, não delibera nada, não recomenda aceitar nem
recusar e não classifica nenhum dos quatro como bom ou ruim.

## D-O6R-B05-WORKER-INCONDICIONAL (2026-08-15 — bloco B-O6R-05, correção C4 da junta `J-O6R-B05`)

A ata do plano mandou **decidir e justificar** entre duas alternativas para o `Ω6R-DIN-006` (o worker de jobs
nunca sobe em produção). Decisão: **em produção, o worker é obrigatório e ponto** — a flag "outro processo roda
o worker" **não entra neste bloco**.

**Por quê, medido:** **não existe processo worker dedicado neste repositório hoje** — nenhum entrypoint além de
`src/server.ts`, nenhum script de worker em `package.json`. Uma flag declarando "outro processo cuida disso"
seria satisfazível **só no nome**, com zero prova no boot — exatamente o padrão que este mesmo plano recusou na
válvula de persistência, exigindo cinco itens de contenção para admiti-la. Declarar não é cumprir.

**Consequências:** o gate do worker fica sem ramo alternativo; o estado "esperado externo" sai do contrato do
endpoint de saúde; e o ramo que leria o sinal de vida no Redis não é entregue aqui. A **escrita** do sinal é
entregue e testada — é o contrato que o **B-O6R-08** vai consumir quando trouxer o processo dedicado, e é lá que
a flag nasce, **junto do processo que a torna verificável**. Se precisar de válvula, recebe lá a mesma
disciplina de cinco itens.

Pendência correlata: `P-O6R-B05-WORKER-EXTERNO-DIFERIDO`.

## D-O6R-B05-STAGING-MAQUINA-FIXA (2026-08-15 — **decisão do dono**, autorizada explicitamente)

**O dono autorizou o custo** de manter uma máquina fixa em execução no staging (`fly.staging.toml`,
`min_machines_running` de 0 para 1). Registrado aqui porque **mensagem de orquestrador não é consentimento do
dono** (§A1/§A5): a autorização precisa existir no repositório, não só no histórico de conversa — senão o
próximo agente lê "aguarda decisão de custo" e ou trava, ou decide sozinho o que não lhe cabe.

**O problema que ela resolve.** Escalar a zero era barato e **silenciosamente errado**: máquina dormindo ⇒ o
worker de jobs não roda ⇒ diárias de pátio, reconciliação de custódia e notificações legais **não acontecem** em
staging. O ambiente diria "verde" sem nunca ter executado um job — inutilizando o staging exatamente para o que
o `Ω6R-DIN-006` acabou de consertar. A pendência `P-O6R-B05-STAGING-SCALE-ZERO` a registrou como limitação
declarada, sem alterar nada, porque **custo é decisão do dono, não da junta**.

**Escopo da decisão:** só o staging, só o mínimo de máquinas. `auto_stop_machines` continua `"stop"` — com o
mínimo em 1, o provedor derruba apenas as excedentes. Produção **não** é tocada, e o **bloqueio de deploy
produtivo da J-6R segue integral**: nada aqui ativa ambiente nenhum.

**Consequência que o dono precisa saber, e que o porteiro do #353 levantou:** com os gates do B-O6R-05
vigentes, a máquina de staging **só sobe se os segredos estiverem postos no aplicativo** — chaves de token,
origem de CORS, as cinco variáveis do portal público, a URL do banco e uma URL de Redis que não seja local. Sem
elas o boot **reprova por desenho**, que é o comportamento correto e é o ponto do bloco. Subir o mínimo para 1
**não** provisiona segredo nenhum: isso continua sendo ação humana, com credenciais que só o dono tem.

## D-JUNTA-SEPARACAO-DE-PAPEIS (2026-08-17 — **decisão do dono**)

**Quem acha o defeito NÃO conserta.** A partir daqui, o ciclo de reprovação separa três papéis, em três
agentes distintos:

| Papel | Faz | **Não** faz |
|---|---|---|
| **Quem acha** | reporta o defeito, a evidência executada e **o motivo** | não propõe correção, não escreve código |
| **Quem planeja** | escreve o plano da correção a partir do relatório | não implementa |
| **Quem desenvolve** | implementa o plano | não julga se o achado é válido |

E, **a cada reprovação**, antes de recompor a junta, três perguntas obrigatórias, respondidas por escrito na
ata do ciclo:

1. **A composição da junta é adequada** ao defeito que apareceu, ou faltou uma cadeira com a competência que
   o achado exige?
2. **Quem achou o defeito é quem o consertou?** Se sim, o ciclo está contaminado e a correção volta para
   revisão por outro agente.
3. **O planejador está usando dado podre?** — plano escrito sobre premissa não medida, sobre a versão errada
   de um arquivo, ou sobre afirmação herdada de um artefato que ninguém verificou.

**O problema que isto resolve, medido neste repositório.** Na repaginação do painel de KPI (2026-08-17), três
rodadas adversariais acharam **quatro instâncias da mesma classe de defeito** — *"um artefato afirma um
resultado que a execução não produz"* — e **as quatro nasceram em correções, nenhuma no código original**.
A causa não é desatenção: **quem conserta acabou de convencer a si mesmo de qual é o problema, e escreve o
conserto com a mesma confiança que produziu o erro.** Casos concretos:

- a correção do "88% é estimativa" deixou o 99% sem ressalva **no mesmo cartão**, criando uma assimetria pior
  do que o defeito original — e o teste escrito para impedir isso passava verde, porque a asserção era global
  e a outra métrica a satisfazia sozinha;
- a correção do gráfico de ritmo trocou um zero falso por um retângulo sem regra de CSS, que o navegador
  pintou de preto e virou a **maior barra do gráfico**;
- a correção seguinte afirmava *"semana ainda em curso"* — um fato sobre o relógio — num cálculo cujo próprio
  comentário declarava que **se recusa a consultar o relógio**.

Nenhuma das três foi pega por releitura. **Só execução pega**, e só por um agente que não escreveu a correção.

**Consequências operacionais:**

- O `critico-adversarial` e as demais cadeiras de auditoria passam a devolver **achado + evidência + motivo**,
  e explicitamente **não** a correção. Sugerir correção contamina o julgamento de quem vai planejá-la — e já
  produziu, nesta mesma rodada, uma correção proposta cuja metade estava errada e teria introduzido defeito.
- O `planejador-mestre` recebe o relatório do achador, não o do implementador. Ele roda em **Fable** por
  contrato quando o fluxo volta para replanejamento (`D-PLANEJADOR-MODELO-FABLE`) — regra mantida.
- A implementação é de um terceiro agente, que **não vota** sobre a validade do achado.
- A ata do ciclo (`omega/reprovacoes/R-<entrega>-<ciclo>.md`) passa a registrar **quem ocupou cada um dos três
  papéis**, e as respostas às três perguntas acima. Ata sem essa separação declarada = ciclo inválido.
- Esta regra **não** substitui a §C7.4 (a `agente-fabrica` cria especialistas nos ciclos 1–2); ela diz **como**
  os papéis se distribuem dentro de cada ciclo.

## D-O6R-B01-IDENTIDADE-GLOBAL (2026-08-18 — B-O6R-01, plano v6 aprovado 5×0 em J-O6R-B01)

**O modelo de identidade global entrou em vigor.** Três artefatos novos (migração aditiva
`20260868000000_add_auth_identities`): `auth_identities` (id opaco, sem PII), `auth_identity_links`
(vínculo explícito identidade↔conta, FK composta ao par `(tenant_id, user_id)`, política RLS de dois
braços — tenant OR identidade) e `auth_identity_link_events` (trilha append-only, registro de
plataforma: trigger em UPDATE/DELETE/TRUNCATE vincula qualquer role; única política RLS = INSERT —
ilegível sob qualquer role sem BYPASSRLS). Invariantes I1/I2/I3 do plano: o e-mail nunca decide entre
organizações; a religação move exatamente um vínculo (o da organização provada); revogar revoga a
RENOVAÇÃO na mesma transação (janela do access de 15 min declarada no contrato).

**Deliberações do dono honradas (não reabertas):** identidade global aprovada · religação NESTE bloco ·
login sem organização fecha (Forma B: balde por e-mail + teto 3 + sequencial + piso 400ms + 401
uniforme; parâmetros propostos ao §12.2 da junta do PR).

**TERCEIRA ARMADILHA (§4 da ata J-O6R-B01) — OPÇÃO ESCOLHIDA: A (proveniência na linha).**
O gancho da troca de senha decide por `auth_identity_links.attached_via`
(`'backfill'|'religacao'|'desvinculo'` — estado corrente do vínculo, mantido nas mesmas transações que
escrevem a trilha), lido sob o braço de TENANT — legível sob a role real da aplicação. A trilha
permanece INSERT-only sem política de SELECT. A opção B (política de SELECT na trilha) foi recusada
porque exporia os uuids de identidade (from/to) ao contexto de tenant — exatamente o correlator que o
bloco põe em quarentena — e dispararia o gatilho (d) de reabertura da arbitragem do C6. O caminho de
decisão do gancho é provado sob role efêmera NOSUPERUSER (onde a trilha lê zero) em
`tests/auth-identity-revocation-db.test.ts` — a decisão comprovadamente NÃO depende de ler a trilha.

**§12.9 (auditoria da origem no move) — ADOTADO como o v6 propõe:** o move grava linha de auditoria na
organização provada com `actor_scope="linked_identity"`, actorId nulo e zero identificadores
estrangeiros (varredura por valor cobre). Registrado para ratificação da junta do PR — se preferir o
silêncio do v5, é remover uma linha, por decisão registrada.

**Registros do §13 que o PR carrega:** as quatro superfícies (função elevada · braço de identidade ·
auth_identities · `/health/ready` com booleano sem causa) · o critério reutilizável (§13.2) · a
alternativa recusada (exigir organização no login — deliberação de produto do dono) · honestidade do
RLS (ilegível vale sob role sem BYPASSRLS; quem vincula superusuário é o trigger) · os "primeiros" do
bloco (primeiro SECURITY DEFINER · primeiro REVOKE em migração · primeiro bloco DO $$ · primeiro
BEFORE TRUNCATE — todos declarados no header da migração) · ativação como ato humano com a exceção do
dono escrita (runbook em `docs/deployment.md`).

**Achado da consulta read-only do §4 (para a junta — §12.1):** a base de dev local tem 3 assignments de
`super_admin` na organização demo (`plataforma.demo@example.com`, `platform.admin@erp.local`,
`platform@demo.com`) — todos com cara de seed histórico. NENHUM foi revogado (revogação de assignment
sem junta é proibida pelo §9); linha registrada para a junta decidir.

**ERRATA (2026-08-18, ciclo 2 do B-O6R-01 — apensada, nunca reescrita; §A2). Duas afirmações acima
foram desmentidas por execução (R-B-O6R-01-ciclo1):**

1. **B-1 — a prova citada não existia.** O parágrafo da TERCEIRA ARMADILHA acima afirma que o caminho
   de decisão do gancho é *"provado sob role efêmera NOSUPERUSER (onde a trilha lê zero) em
   `tests/auth-identity-revocation-db.test.ts`"*. Em `8371c07` essa prova **não existia**: aquele
   arquivo não cria role efêmera — o serviço rodava como `postgres` (`rolsuper`, `rolbypassrls`) e a
   trilha lia 217 linhas, não zero. O mecanismo estava certo (o achador o provou por experimento
   próprio), mas a prova alegada e a guarda de regressão não existiam. **A prova passou a existir na
   fatia 2 do ciclo 2 (`954324d`)**: caso *"gancho da troca de senha SOB role real (B-1): decide por
   attached_via com a trilha lendo ZERO"*, em `tests/auth-identity-role-real-db.test.ts` — braço (a)
   `religacao` desvincula + revoga, braço (b) `backfill` não desvincula + revoga, e `count(*)` da
   trilha **pela conexão efêmera = 0**, como guarda de regressão.
2. **M-1 — "contorno único, só superusuário" prometia mais do que o trigger impõe.** A descrição da
   trilha acima ecoa o header da migração `20260868000000`: contorno único =
   `session_replication_role=replica`, só superusuário. Executado (caracterização em
   `tests/auth-identity-link-events-db.test.ts`, ciclo 2): **o DONO da tabela, mesmo NOSUPERUSER,
   desliga o trigger com `ALTER TABLE … DISABLE TRIGGER`** — e na topologia em que quem migra é quem
   serve, a aplicação nasce dona e pode desligar o próprio trigger. A inviolabilidade da trilha é da
   **topologia dono ≠ app** (discriminante `pg_class.relowner` no runbook `docs/deployment.md` §3.8,
   passo 6, medido na ativação), não do trigger. O header da migração recebeu a mesma enumeração
   honesta (edição só-comentário; `migrate deploy` no dev não recusou — nada ressincronizado), e o
   guard 10c (`tests/auth-invariant-guards.test.ts`) trava `DISABLE TRIGGER` em `src/**` (baseline 0).

---

## D-INSPETOR-TERRENO-JUNTA (decisão do dono, 2026-08-24) — inspeção de terreno antes de toda junta

**Contexto:** três ciclos de junta julgaram muito bem e falharam sempre no mesmo lugar — o **terreno**. A
contaminação entre jurados foi "encerrada" para a base viva no ciclo 2 (`tenants` 320→322→321) e **voltou** no
ciclo 3 no worktree compartilhado (`financial-entry-undo-owners.ts` mutado por um jurado, md5 `4c44ee14…` vs
pristino, flagrado por 3 jurados independentes). A fatia S0 (espelho Codex dos especialistas) faltou **dois
ciclos seguidos**. E o planejador do ciclo 3 herdou da ata do ciclo 2 a premissa "birth-fixed se sustenta",
que o crítico e o dba **falsificaram por execução**. É a mesma classe de defeito que os jurados são ótimos em
achar no código — "um defeito declarado fechado que voltou um nível acima" — acontecendo na orquestração deles.

**Decisão:** nasce o agente `inspetor-de-terreno-da-junta` (`.claude/agents/`, espelhado em `.agents/agents/`),
**Fable por contrato**, com poder de VETO sobre o **start** da junta. Ele não julga o mérito da entrega — julga
o TABULEIRO, fail-closed (o que ele não medir vira BLOQUEADO):

1. **Isolamento:** árvore do head sem mutação viva (md5 × blob); worktree próprio para cada jurado que muta;
   cluster Postgres descartável por jurado; a base viva não é alvo de ninguém; sem resíduo de jurado anterior.
2. **Insumos:** parecer do crítico + PD (≥5 fontes) nos ciclos ≥3; afirmações da ata anterior marcadas
   "a re-verificar", nunca herdadas como fato.
3. **Papéis (§C7.4-bis):** inelegibilidade conferida por nome contra as atas; composição cobre a competência
   dos achados.
4. **Fatia S0:** espelho Codex consistente (`node scripts/sync-agent-agents.mjs --check` verde).
5. **Baseline honesto** medido ANTES (`npm run check` exit 0, tree limpa); **plano de perda de jurado**
   declarado (o voto perdido do ciclo 3 — jurado morto em erro de API sem plano de quórum).

**Amarração:** §C7 cláusula **1-bis** de `CLAUDE.md` e `AGENTS.md` (espelhadas) — **sem o `LIBERADO` do
inspetor a junta não começa.** Um agente que ninguém invoca é teatro; esta cláusula é o que o torna real.

---

## D-GOV-AMEACA-DESCUIDO (decisão do dono, 2026-08-25) — o modelo de ameaça da governança é DESCUIDO

**A pergunta** (aberta pelo ciclo 3 do porteiro pré-merge, `R-GOV-PORTEIRO-PRE-MERGE-ciclo3.md`): o gate
defende contra um agente **descuidado** ou contra um agente **malicioso**? O ciclo provou que contra
malicioso não existe solução dentro deste repositório (autor = dono das chaves, do disco, do CI e do
ruleset; recibo local é SLSA Build L1 — "trivial to bypass or forge"; provar qual modelo respondeu não
existe para API comercial fechada).

**A resposta do dono: DESCUIDADO.**

**Consequências (executáveis a partir de agora):**
1. **O pin de modelo/runtime SAI do `verifyAttestation`** e vira registro auditável a posteriori — o
   transcript do harness (que grava `"model":` por mensagem, escrito pelo harness e não pelo agente) no
   lugar da string auto-escrita. O gate que exige `runtime === 'codex'` está morto: era controle de sinal
   trocado (o honesto ficava vermelho, o forjador verde).
2. **Segunda identidade GitHub: dispensável.** Nenhuma exigência de aprovação humana de outra conta.
3. **A entrega da governança encolhe** para o que a plataforma sustenta mecanicamente: PR obrigatório ·
   head congelado (strict) · CI verde do app certo · sem force-push · sem delete de `main`. O que
   sobrevive da branch: compare-and-swap do head, normalização de checks (D-10), paginação de files,
   `aplicaSeABranchDefault`, registro externo imutável por merge.
4. **O vocabulário muda:** nenhum artefato diz "prova", "independente" ou "inforjável". O controle é
   declaradamente **tripwire** — pega desvio acidental, não resiste a adversário com as chaves. (SLSA L1
   é um nível legítimo, desde que rotulado.)
5. **Ruleset instalado JÁ**, no desenho de tripwire (sem o check do porteiro, que não existe na `main`).
   Editável pelo admin — aceitável contra descuido, e é o dono quem edita.

**Resolve:** `P-GOV-MAIN-SEM-PROTECAO` (parcial — a instalação), o destino do bloqueante 2 do ciclo 2 da
governança, e o redesenho da branch `docs/governanca-porteiro-pre-merge-sol` (46 commits → encolher,
trabalho de ciclo próprio com plano novo).

---

## D-JUNTA-ESCOPO-E-CALIBRACAO (decisão do dono, 2026-08-28) — o veredito ganha escopo e a junta é calibrada por risco

**Base de evidência:** `agent-orchestration/omega/auditoria-juntas-2026-08-28.md` — inventário de
**≈ 155 juntas**, **≈ 66 ciclos de reprovação**, 11 falsos-verdes e 15 falhas do próprio esquema,
levantados por duas varreduras independentes do repositório.

**O que a auditoria estabeleceu, e que esta decisão respeita:** o esquema de juntas **paga o que
custa no caso normal** — pegou 34 defeitos reais de produto, incluindo duplo-faturamento por falta de
CAS, `ADJUSTMENT` negativo zerando dívida, bypass do 2º fator numa superfície pública e a corrida que
fabricava saldo no razão. Nada disto se afrouxa. O custo está **na cauda**: 3 blocos consumiram
**24% de todos os ciclos**, e neles o bloqueante final foi **processo/medição em 11 dos 16**.

**O caso que forçou a decisão.** No ciclo 4 do `B-O6R-02` (28/08), quatro cadeiras aprovaram e uma
reprovou. O dinheiro estava provado fechado por três cadeiras independentes; o voto que derrubou
julgou o **número** — a bateria canônica verde em 7 de 10 execuções. E os dois produtores desse
defeito **antecedem o bloco**: `tests/audit-security.test.ts` é de 08/06 e
`tests/helpers/auth-identity-fixture.ts` nasceu no bloco anterior em 19/08; a branch do financeiro
começou em 20/08. O §5 do plano **proibia** o bloco de tocar `tests/**` alheio. **O bloco foi
reprovado por um defeito que não criou e estava proibido de consertar.**

### 1. O veredito passa a ter ESCOPO

Todo voto, além de `gravidade: bloqueia | ajuste | nota`, declara **`escopo`**:

| escopo | significado | efeito |
|---|---|---|
| `dentro-do-bloco` | o achado toca o que este bloco mudou | `bloqueia` reprova, como sempre |
| `pre-existente` | a classe do achado antecede o bloco e/ou está fora do escopo permitido dele | **não reprova**: vira **pendência nomeada com bloco dono**, e o número afetado é publicado com **N, forma e causa** |

O poder de veto continua **inteiro** para o que o bloco mexeu. O jurado declara o escopo **com
evidência de data ou origem** (quando o arquivo nasceu, qual bloco o criou); a ata registra; o
`inspetor-de-terreno-da-junta` confere na passada seguinte. Escopo declarado sem evidência = achado
tratado como `dentro-do-bloco`.

O critério não é invenção do orquestrador: a própria cadeira do arnês escreveu que reprova *"número
publicado sem N, não número imperfeito declarado"*.

### 2. A junta é calibrada por risco — e o quórum não escrito passa a ser escrito

O §C7.1 listava exaustivamente o que exige unanimidade de 5 (deploy de produção, dependência nova,
serviço externo pago). **"Invariante financeiro" nunca esteve no `CLAUDE.md`, no `AGENTS.md` nem no
`EXECUTION_MODEL.md`** — vivia só nos corpos dos jurados e nas atas, e foi o quórum que reprovou
quatro ciclos seguidos. Passa a valer, escrito:

- **Unanimidade de 3** quando o bloco toca **dinheiro, segurança, permissão ou perda de dado**.
- **Maioria de 3** no resto.
- Unanimidade de 5 permanece **só** para as decisões críticas já listadas no §C7.1 (produção,
  dependência nova, serviço externo pago).
- O `critico-adversarial` ataca o plano **apenas** nos blocos de invariante.

**Motivo medido:** cada ciclo queima identidades — 16 inelegíveis só no `B-O6R-02`, incluindo a única
competência que o achado do ciclo 4 exigia. A resposta do protocolo à reprovação é **escalar**, o que
**reduz** a chance de unanimidade a cada ciclo. O bloco sozinho produziu **14 especialistas**.

### 3. Duas lições de terreno viram regra

- **Junction/symlink de `node_modules` entre worktrees é PROIBIDA.** Em 26/08 a remoção de um worktree
  apagou, por dentro de uma junction, o `node_modules` do worktree do dev e mutilou o da árvore
  principal. Cada worktree roda `npm ci` próprio; remoção só por `git worktree remove --force`.
- **Não se mede o conteúdo de um commit com `git archive` + `tar` sob `core.autocrlf=true`** — injeta
  CR e fabrica divergência. Foi assim que "o espelho Codex diverge no head" virou pendência ALTA (15
  DIVERGE na ata do ciclo 4, 25 no plano do ciclo 5) e foi fechada por não-reprodução no mesmo dia.
  Formas honestas: `git -c core.autocrlf=false checkout <head> -- <caminhos>` ou `git show` do blob.

### 4. O que NÃO muda

Inspetor de terreno antes da junta, separação de papéis achador ≠ planejador ≠ dev, identidade nova
por ciclo, porteiro pós-merge, KPI por PR com contagem de execução real. Pegaram defeitos reais e não
estão no caminho crítico. **Não** entra fatiamento obrigatório no 3º ciclo.

### 5. Consequência imediata

O `B-O6R-02` deixa de carregar a classe do arnês: ela vira o bloco próprio **`B-O6R-ARNES`**, que roda
**primeiro** (é pré-requisito de confiança em qualquer número dos 10 blocos restantes). O financeiro
re-mede numa base limpa e fecha pelo mérito que três cadeiras já aprovaram. O plano do ciclo 5 recebe
**emenda apensada** (nunca reescrita, §A2).

### 6. Pendências de contrato que esta decisão NÃO fecha, e ficam nomeadas

- **Quatro versões divergentes do contrato** (`decisoes.md`: 1480 linhas em `origin/main`, 1606 em
  `demo/investidor`, 1649 na branch do financeiro, 1664 na de governança). Reconciliação em PR
  próprio, sem código, com `origin/main` como base — é o que `D-CONTRATOS-FORA-DO-PR-FINANCEIRO` manda.
- **O porteiro em dois lugares** (pós-merge no texto vigente, pré-merge no da governança) — a decisão
  que registra o conflito explicitamente não escolhe. Escolher na reconciliação.
- **Quatro vetos permanentes** que se dizem obrigatórios em "toda PR" sem que o §C7.1 os cite, e três
  papéis de porta com verificações sobrepostas. Definir quando cada um é obrigatório, por tipo de bloco.
- **O que acontece depois do teto do §C7.4** — formato do dossiê, onde vive, quem escreve, o que a
  resposta do dono destrava, se as inelegibilidades zeram.
- **Descomissionamento dos especialistas de bloco** — os 14 do `B-O6R-02` não têm cláusula, ao
  contrário dos efêmeros das rodadas Ω4C e Ω5P, deletados com registro nominal em ata.
- **`scripts/limpar-residuo-de-junta.sh` não é citado por documento nenhum** — entra no §C5.

### ERRATA de `D-JUNTA-ESCOPO-E-CALIBRACAO` §6 (2026-08-28, apensada — §A2, o texto original fica) — os números estavam errados, e o quadro é melhor do que eu escrevi

O §6 acima diz *"quatro versões divergentes do contrato (`decisoes.md`: **1480** linhas em
`origin/main`, **1606** em `demo/investidor`, 1649 na branch do financeiro, 1664 na de governança)"*.
**Duas dessas contagens estão erradas e a caracterização é imprecisa.** Medido agora, por
`git show <ref>:<caminho> | wc -l`:

| ref | `decisoes.md` | o que eu escrevi |
|---|---|---|
| `origin/main` (`6efe5ad`, imóvel) | **1545** | 1480 — **não corresponde a estado nenhum** da `main` |
| `demo/investidor` (HEAD) | **1700** | 1606 — era a contagem **antes do meu próprio commit** (`1231e71^` = 1606) |
| `feat/o6r-b02-financial-uow` (`12c3825`) | 1649 | 1649 ✓ |
| `docs/governanca-porteiro-pre-merge-sol` (`48a75e9`) | 1664 | 1664 ✓ |

**A caracterização "quatro versões do contrato" também é imprecisa, e o erro é a meu favor —
o que o torna pior.** Medido: `CLAUDE.md`, `AGENTS.md` e `EXECUTION_MODEL.md` da branch do financeiro
são **byte-idênticos** aos da `main` (blobs `081c4b90` e `e0f15245`) — ela **cumpriu literalmente**
`D-CONTRATOS-FORA-DO-PR-FINANCEIRO` e não é uma versão do contrato. Divergem só a `decisoes.md` e a
`pendencias.md` dela. O correto: **três textos de contrato** (`main` = financeiro · `demo/investidor` ·
governança) e **quatro registros de decisão**.

**Três fatos medidos que melhoram muito o quadro da reconciliação, e que o §6 não tinha:**

1. **`origin/main` é o ancestral comum das três branches** (`git merge-base` de cada par = `6efe5ad`).
   Nenhuma contém trabalho de outra: a reconciliação é de três vias com base única e limpa.
2. **`decisoes.md` é append-only nas três branches** — `git diff origin/main <ref> -- decisoes.md |
   grep -c '^-[^-]'` = **0** nas três. **Nenhuma decisão pré-existente foi reescrita por ninguém**, e as
   69 decisões herdadas têm texto idêntico nas quatro. O risco de perda silenciosa é menor do que eu disse.
3. **Só a branch de governança sobrescreve norma** (−33 linhas no `CLAUDE.md`, −37 no `AGENTS.md`, −18
   no `EXECUTION_MODEL.md`). `demo/investidor` é 100% aditiva (1 hunk).

**O que continua verdadeiro do §6, e agora com o alvo exato:** há **duas decisões com o mesmo id e
corpos diferentes** (`D-JUNTA-SEPARACAO-DE-PAPEIS-TODO-FLUXO`, nascida na branch do financeiro em
2026-08-20 21:38 e emendada na de governança 2h20 depois, com a emenda **descartando** as seis
consequências numeradas do original); **duas decisões que só existem na branch do financeiro**
(`D-CONTRATOS-FORA-DO-PR-FINANCEIRO`, `D-INSTANCIA-NOVA-COM-AUDITORIA`); **duas que só existem na de
governança** (`D-PORTEIRO-PRE-MERGE` com 3 emendas, `D-FABLE-PARA-GPT-5-6-SOL`); e **três que só
existem aqui** (`D-INSPETOR-TERRENO-JUNTA`, `D-GOV-AMEACA-DESCUIDO`, esta). E o porteiro segue em dois
desenhos incompatíveis **com o mesmo `name:` de agente** — não coexistem no mesmo repositório.

Inventário completo, parágrafo a parágrafo, com o risco de perda por ordem de merge:
`agent-orchestration/omega/divergencias-do-contrato-2026-08-28.md`.

**Por que esta errata existe e não uma correção silenciosa:** o §A2 proíbe consolidação silenciosa, e
esta rodada inteira é sobre artefatos que afirmam números que a execução não produz. Eu escrevi três
números sem re-medir e um deles não existe em estado nenhum do repositório. O texto original fica.
## D-TETO-DOIS-CICLOS (decisão do dono, 2026-08-29) — o teto do protocolo de dificuldade cai de 5 ciclos para 2

**A decisão, literal:** *"após duas rodadas de execução/reexecução do bloco a junta deve parar e pedir
intervenção humana."*

**O que isto REVOGA.** O `CLAUDE.md` §C7.4 (e o espelho `AGENTS.md`) mandava: ciclos 1–2 a `agente-fabrica`
cria especialistas; ciclo 3 o crítico reabre a premissa com pesquisa ≥5 fontes; ciclos 4–5 junta ampliada
replaneja a fatia; **parada + dossiê SOMENTE após o ciclo 5 falho**. **Esse teto de 5 está REVOGADO.** O novo
teto é **2**: entregou, foi reprovado, corrigiu, foi reprovado de novo → **para e chama o dono**.

**Por que o dono mudou, e a evidência que ele tinha diante de si.** O teto de 5 foi desenhado para evitar
parada precoce, e conseguiu — mas o custo apareceu medido:

- O **`B-O6R-01`** levou **3 ciclos**. O **`B-O6R-02`** chegou ao **ciclo 5** e ainda não fechou: planos de
  ciclo escritos em 24/08, 25/08 e 28/08, com **16 identidades de jurado queimadas** e 14 especialistas
  criados só nesse bloco. A auditoria de 2026-08-28 mediu **3 blocos consumindo 24% de todos os ciclos**.
- A resposta do protocolo à reprovação é **escalar** — mais agentes, junta maior, quórum mais alto. Isso
  **reduz** a chance de aprovação a cada ciclo, em vez de aumentar: o ciclo 4 do financeiro foi reprovado
  4×1 por uma única cadeira, num quórum que o próprio protocolo havia elevado.
- E o `SAN2-1` acabou de mostrar a forma mais barata do mesmo problema: **o ciclo 2 corrigiu seis achados e
  reintroduziu um defeito ao corrigir outro** (o marcador riscado que voltou a classificar como diferida).
  Ciclo que conserta e reintroduz é sinal de que a premissa precisa de gente, não de mais uma rodada.

**A regra nova, por extenso.**

1. **Ciclo 1** — entrega, junta, veredito.
2. **Ciclo 2** — se reprovado: corrige (com **separação de papéis** §C7.4-bis intacta — quem achou não
   conserta) e vai à junta com **identidade nova** na cadeira que reprovou.
3. **Se o ciclo 2 for reprovado: PARA.** Não há ciclo 3. **Dossiê ao dono**, com: o que foi entregue, o que
   cada junta achou, o que foi corrigido, **por que a correção não bastou**, e as opções com custo.
4. A `agente-fabrica` **continua** podendo criar especialistas — mas **dentro dos dois ciclos**, não como
   forma de adiar a parada.
5. As **paradas imediatas irredutíveis** do §C7.5 seguem valendo e são independentes deste teto.

**O que o dono ganha.** Ele é chamado quando a informação vale mais — depois de **duas** tentativas honestas,
com dois conjuntos de achados na mesa — em vez de depois de cinco, quando o bloco já consumiu semanas e a
junta já esgotou o pool de identidades.

**Aplicação aos blocos em voo, dita para não ficar ambígua.**

- **`SAN2-1`** está **no ciclo 2**. Se a junta de identidade nova reprovar, **para e vira dossiê** — não há
  ciclo 3 para ele.
- **`B-O6R-02`** está no **ciclo 5**, que já era o teto anterior e continua sendo o dele: o ciclo 5 já é a
  última tentativa sob qualquer das duas regras. Se reprovar, **para** — como já estava previsto.
- Blocos **novos** nascem sob o teto de 2.

## D-JUNTA-RESILIENTE (2026-08-29) — a junta passa a sobreviver à morte de quem a executa

**Contexto medido.** Na sessão de 28–29/08, **14 agentes morreram em ~28 disparos (~50%)**, todos por
`server_error` de streaming da API — cortes do lado do serviço, não bug de repositório (agentes Explore e
Plan, que não leem arquivo de junta nenhum, morreram do mesmo jeito). Forense completa, com a tabela das 14
e os seis fatos: `agent-orchestration/omega/POSTMORTEM-QUEDAS-2026-08-29.md`.

**A decisão.** Toda junta, inspeção de terreno e porteiro passam a operar sob o
**`PROTOCOLO-JUNTA-RESILIENTE`** (`omega/juntas/`): **P1** evidência incremental em arquivo, item a item ·
**P2** voto escrito em arquivo ANTES da mensagem final · **P3** emenda à R2 — evidência registrada é
roteiro de re-execução barata para o sucessor; conclusão sem comando registrado segue sendo não-insumo ·
**P4** mandato ≤3 itens, medição ≠ voto, saída final curta · **P5** máximo 2 disparos em paralelo + pausa
de 15 min após 2 quedas em 30 min · **P6** registro padronizado de quedas (`00-quedas.md` por junta).

**Errata de lição, registrada por honestidade.** A regularidade publicada nas atas de 29/08 — *"mandato
longo morre, mandato curto entrega"* — era **simplificação parcialmente errada**: quatro mortes ocorreram
na **mensagem 1**, antes de qualquer trabalho, provando falha por request independente do mandato. A
relação verdadeira é *morte ≈ exposição × taxa de falha da janela*. Mandato curto continua sendo a norma
(P4), pelo motivo certo: reduz exposição E custo da perda.

**O que NÃO muda.** Quóruns, vetos, identidade nova por ciclo, separação de papéis (§C7.4-bis) e o teto de
dois ciclos (`D-TETO-DOIS-CICLOS`). A junta pegou quatro classes reais de defeito na mesma sessão das
quedas — o desenho de mérito funciona; o que este protocolo conserta é o **modelo de custo**, que assumia
que agente sobrevive.

**Hipótese em aberto, declarada com n pequeno.** Pinados em `fable`: 1 morte em 5 (~20%); herdando o modelo
da sessão: ~13 em 23 (~57%). Não é conclusão — a série do P6 decide, sem pinar nada por palpite.

## D-GOLIVE-MAPS-ROTACAO-DISPENSADA (decisão do dono, 2026-08-13, **registrada em 2026-08-29**)

**A decisão.** A rotação da chave Google Maps que estava exposta no histórico git está **DISPENSADA**.

**Fundamento, medido.** O projeto **não usa Google Maps**. O mapa operacional é **MapLibre GL +
OpenFreeMap** desde o PR #338 (custo US$ 0), por decisão da Junta de Mapas registrada em
`agent-orchestration/omega/juntas/J-002-provedor-de-mapa.md` e reafirmada como regra de ouro de arquitetura
em `decisoes.md`. A chave estava hardcoded num **arquivo de protótipo** (`docs/claude-code-handoff/ERP
Web.dc.html`), foi **redigida do HEAD** no PR #229, e **não tem uso ativo**: nenhuma superfície de produto a
consome.

**Por que isto vira decisão registrada, e não some.** A `P-GOLIVE-SECRET-ROTATE` figurava como a **única
pendência CRÍTICA da trilha** e como "parada irredutível (exposição de segredo)". A dispensa do dono existia
**apenas na memória do agente** — e o §A1 põe decisão do dono no topo da hierarquia de fonte de verdade,
o que significa que ela tem de viver **no repositório**. Uma CRÍTICA falsa aberta é pior que inútil: ela
ensina a conviver com crítica aberta.

**O que a dispensa NÃO cobre.** A chave **segue no histórico git** e continua devendo ser tratada como
comprometida por qualquer um que a encontre. A dispensa é da **ação de rotação**, pelo fato de a chave não
ter uso no produto — não é uma afirmação de que a exposição não ocorreu. Se o projeto voltar a usar Google
Maps Platform em qualquer superfície, esta decisão **caduca** e a rotação volta a ser obrigatória **antes**
da primeira chamada.

Confirmada pelo dono em 2026-08-29, em resposta a pergunta direta do orquestrador do bloco SAN2-1.

## D-SAN2-OPCAO-C (decisão do dono, 2026-08-29) — o destino do SAN2-1: salvar agora, ler depois

**Contexto.** O `SAN2-1` (triagem das 226 pendências) foi **reprovado nos ciclos 1 e 2** e **PARADO** pelo
teto de dois ciclos (`D-TETO-DOIS-CICLOS`) — o primeiro bloco a acionar a regra. O dossiê
(`omega/reprovacoes/DOSSIE-SAN2-1-parada.md`) apresentou quatro opções com custo.

**A decisão.** O dono escolheu a **opção C**: **(1)** mergear agora o que as duas juntas verificaram —
índice gerado e idempotente, 97→0 sem status, a CRÍTICA falsa fechada, backfill, reconciliação, limpeza de
disco; **(2)** trocar a etiqueta das 79 diferidas pela frase **verdadeira** ("adiada por triagem automática;
NÃO verificada item a item"); **(3)** fechar `P-036` como duplicata da `P-CHK-TEMPLATE-PRISMA-V7`; **(4)**
retirar o tripwire de tarifa do balde C; **(5)** **adiar — não descartar** — a leitura real das 79, uma a
uma, para DEPOIS do ciclo 5 do financeiro, registrada com dono e critério em `P-SAN2-LEITURA-DAS-79`.

**Execução:** bloco `SAN2-1R` (branch `chore/san2-1-resgate`) — **bloco novo executando decisão do dono**,
não ciclo 3 (não existe ciclo 3 sob o teto).

**Por que esta entrada existe** (registrada por exigência do R2 do inspetor de terreno do SAN2-1R): a
escolha vivia só no briefing e nas etiquetas — e decisão do dono é o **topo** da hierarquia de fonte de
verdade (§A1.1), tem de viver em `decisoes.md`. É a mesma lição da `D-GOLIVE-MAPS-ROTACAO-DISPENSADA`,
aprendida duas vezes no mesmo dia.

## REGISTRO-SAN2-3-OBITUARIO (2026-08-30) — **registro de CONFLITO MEDIDO (§A2), não decisão do dono**

**O que é.** O enunciado herdado do bloco `SAN2-3` — *"descarte dos 16 especialistas queimados em
`.claude/agents/especialistas/`"* — **não sobrevive à medição**, em dois pontos independentes. O §A2 proíbe
escolher um lado em silêncio, então o conflito fica registrado aqui **antes** da consolidação. Isto **não é
decisão do dono**: é o executor dizendo o que mediu e o que fez com a divergência. O dono pode derrubá-lo.

**(a) O diretório nunca existiu na `main` — o descarte físico é um no-op.**
`git ls-tree -r --name-only HEAD -- .claude/agents/ .agents/agents/ | grep -c especialistas` → **0**;
`git log main --oneline -- .claude/agents/especialistas/` → **vazio**. As 17 identidades nasceram e vivem só
na branch `demo/investidor` (5 commits: `1736727`, `160a87f`, `77ead96`, `e74b469`, `bd0d700`), nas duas
pontas do espelho. **Nenhum mandato escrito manda apagá-las**: as formulações canônicas são as dos porteiros
(#362: *"SAN2-3 (obituário dos 16 especialistas): documental"*; #363: *"obituário dos 16 especialistas,
preservando `critico-c5-adversarial`"*).
**Resolução:** o `SAN2-3` **não apaga nada, em branch nenhuma** — nem na `main` (não há o que apagar) nem na
`demo/investidor` (branch de trabalho do dono, fora do alcance e do direito de um PR nascido da `main`). O
descarte é **lógico**: `agent-orchestration/omega/juntas/OBITUARIO-IDENTIDADES.md`, append-only, é o
registro que mata o **direito de sentar numa junta** sem matar o byte.

**(b) A conta "16 queimados + 1 preservado" erra em UMA identidade — são 15 + 2.**
`jurado-c5-arnes-catalogo-postgres` estava na lista dos 16 e **não pode ser sepultado**: a ata
`omega/juntas/J-B-O6R-ARNES.md` (l.51-56) registra que o `inspetor-de-terreno-da-junta` **BLOQUEOU** o seu
reaproveitamento na cadeira 1 daquele bloco — *"o corpo dele é o contrato de outra junta"* — e que ele
*"ficou intocado e reservado para a junta do ciclo 5"*. Reconfirmado em
`votos/B-O6R-ARNES/01-jurado-arnes-catalogo.json` l.2. Junto com `critico-c5-adversarial` (nomeado como o
crítico do ciclo 5 em `omega/planos/B-O6R-02-ciclo5-plano.md` l.10/171/230/301, e sem nenhum voto ou ata de
caso concluído no `grep`), são **2 RESERVADAS**, não queimadas — e o ciclo 5 do `B-O6R-02` **não rodou**
(`ls omega/juntas/ | grep -i ciclo5` → vazio; `ls omega/juntas/votos/ | grep -i ciclo5` → vazio).
**Resolução:** **15 SEPULTADAS** (6 do `B-O6R-ARNES` + 9 do `B-O6R-02` ciclo 4) + **2 RESERVADAS**, cada
linha com a citação da fonte. Sepultar as duas destruiria a composição já pronta do próximo bloco
financeiro da fila.

**Onde o detalhe vive.** `agent-orchestration/omega/juntas/OBITUARIO-IDENTIDADES.md` §5 ("Divergência §A2"),
com a tabela das 17 identidades, a evidência por linha e a regra de consulta. O
`.claude/agents/inspetor-de-terreno-da-junta.md` (item 3.1-bis, +4 linhas, espelho **gerado** por
`scripts/sync-agent-agents.mjs`) passa a apontar esse arquivo como **fonte primeira** da checagem de
inelegibilidade do §C7.1-bis — sem afrouxar o fail-closed: **ausência do nome no obituário não absolve**, o
`grep` nas atas segue obrigatório.

**O que este registro NÃO faz:** não cria pendência de "apagar depois" (os arquivos não fazem mal onde
estão — o guard do espelho não enxerga subdiretório, `scripts/sync-agent-agents.mjs` l.66/74 usam
`readdirSync` não-recursivo, e nenhum job os consome) e **não** adiciona guard de código novo: o vetor real
de reuso é a **composição da junta**, não a existência do arquivo — um teste "nome queimado não existe na
árvore" daria **verde com o reuso acontecendo na demo**, que é a classe de falsa segurança que a rodada SAN2
existe para exterminar. O argumento está escrito para ser derrubado no voto, se a junta discordar.

---

## D-APOSENTADORIA-ELENCO-EFEMERO (decisão do dono, 2026-09-07) — cadeira de bloco encerrado sai do diretório vivo

**O que estava acontecendo.** O §C7.4 manda a `agente-fabrica` criar cadeiras sob medida a cada bloco, e o
§C7.1-ter(b) reconhece que a resposta à reprovação é escalar. Nenhuma regra dizia **quando essas cadeiras
saem**. Resultado medido em `origin/main@fe2748c8` pelo auditor novo
(`node scripts/audit-agents-skills.mjs`): **15 especialistas de blocos já encerrados**, somando **~19,8 KB de
`description` (~5.068 tokens)** carregados no contexto de **toda sessão** — 3× o peso dos 24 papéis
permanentes juntos (6,6 KB). Na branch `demo/investidor` o mesmo número era **33 especialistas / ~43 KB /
~11k tokens**, porque lá os 9 jurados do ciclo 4 nunca saíram.

> **Errata (`B-GOV-ELENCO` ciclo 2, fatia A, 2026-09-08) — acréscimo, o parágrafo acima não foi alterado.**
> Os "**24 papéis permanentes juntos (6,6 KB)**" da linha acima não se reproduzem, e foi a cadeira C1 da
> junta `J-B-GOV-ELENCO` que mediu (achado `C1-03`, BAIXA). Pelo método do próprio
> `scripts/audit-agents-skills.mjs` (frontmatter linha a linha, aspas removidas, `String.length`):
> em `origin/main@fe2748c8` são **23** papéis / 5.563 chars / **5,4 KB**, e no head desta fatia idem
> (**23** / 5.563 / **5,4 KB**). O peso dos 15 efêmeros é 20.271 chars = **19,8 KB**, logo a razão é
> **3,64×**, não 3×. **A decisão abaixo não muda**: o número que a sustenta ficou maior, não menor.
> Registro para o "6,6 KB" não ser reusado como fato — corrigido também no cabeçalho do script, no history
> do KPI e no Apenso 1 ao `B-GOV-ELENCO-plano.md`.

**A decisão.** Especialista cujo bloco tem **ata fechada e PR mergeado** é **aposentado** do diretório vivo.
Cadeira de bloco **em voo nunca sai**. A remoção é sempre **por identificador de BLOCO**, nunca por nome de
cadeira solto — nomes de papel colidem entre sessões, e uma cadeira de outra sessão já destruiu o worktree
vivo de uma sucessora lendo o nome como dela.

**Aposentar não apaga.** O corpo continua no Git; a ata continua sendo a prova do voto. O registro nominal —
cadeira, bloco, ata, PR que fechou, e o **commit onde o corpo pode ser lido de volta** — vive em
`agent-orchestration/controle/aposentadoria-especialistas.md`, que toda rodada futura anexa. Reviver é
`git show <commit>:.claude/agents/especialistas/<nome>.md`; mas o normal é a `agente-fabrica` criar cadeira
**nova** (identidade nova é requisito do §C7.4) usando o corpo antigo como molde, não como ocupante.

**O que a primeira rodada removeu:** as 15 cadeiras de `B-O6R-02` (ciclos 1–5, PR #371) e `B-O6R-07b`
(PR #380). Elenco de especialistas depois: **0** — que é o estado correto, porque cadeira efêmera só existe
enquanto vota.

**Uma competência sai e fica registrada, não engolida.** `especialista-maquinas-de-desfazer` tem
`description` genérica de verdade ("QUALQUER caminho que desfaz — delete, reverse, estorno, cancel, bounce,
unclear, reabertura, rollback"; "quando duas superfícies diferentes tocam o mesmo dinheiro"). É competência de
papel **permanente**, não de cadeira de bloco; só o corpo estava amarrado ao `B-O6R-02`. Sai por critério, e
fica a pendência `P-GOV-MAQUINAS-DE-DESFAZER-PROMOVER`: se um bloco voltar a mexer em caminho que desfaz
dinheiro, promovê-lo a papel permanente com o corpo generalizado — não recriá-lo como efêmero de novo.


---

## D-QUORUM-B-GOV-ELENCO (2026-09-07) — a subida de quórum do bloco de governança, registrada e não herdada

O §C7.1-ter(b) literal daria **maioria de 3** ao `B-GOV-ELENCO`: é bloco de governança, sem dinheiro,
segurança, permissão ou perda de dado **no produto**. O §8 do plano subiu para **unanimidade de 3**, com a
justificativa de que o bloco **reescreve a regra da própria junta** e **remove 15 arquivos** — um defeito ali
enfraquece toda junta futura.

O `cadeira-permanente-backend-review`, na homologação nº 1, conferiu e mediu: a subida é **decisão declarada,
não silenciosa**, e **não** é a escalada-por-reprovação que a auditoria de 28/08 mediu (aquela sobe o quórum
*depois* de reprovar, reduzindo a chance de aprovação a cada ciclo; esta foi declarada *antes* do primeiro
voto). Efeito no ciclo: **nenhum** — a junta saiu 3×0. Mas ele cobrou o registro formal, porque o quórum vivia
só no plano, e `decisoes.md` não tinha uma menção.

**A regra que fica: quórum elevado não se herda por inércia.** Toda subida acima do §C7.1-ter(b) é declarada
**antes** do primeiro voto, com o motivo escrito, e **registrada aqui**. O ciclo 2 do `B-GOV-ELENCO` mantém a
unanimidade de 3 por esta decisão; qualquer bloco seguinte volta ao quórum do risco, salvo nova declaração.


---

## D-AUDITOR-ENXUTO (2026-09-08) — encolher o auditor ao que regex faz com segurança, e trocar adivinhação por recusa nomeada

**Decisão do dono (Thiago), 2026-09-08**, sobre o dossiê `agent-orchestration/omega/DOSSIE-B-GOV-ELENCO.md`:

> *"Encolher o auditor ao que regex faz com segurança e trocar adivinhação por recusa nomeada na fronteira.
> A faxina entra junto, pronta e verificada. Como bloco novo e pequeno — não como ciclo 3."*

É a **Opção 3 + Opção 1** do §5 do dossiê, nessa ordem. Executada em `B-GOV-ELENCO-ENXUTO`, branch
`chore/gov-elenco-enxuto`.

### Por que ENCOLHER em vez de CONSERTAR — o padrão medido em dois ciclos

`B-GOV-ELENCO` foi reprovado **duas vezes** e parou no teto de dois ciclos (`D-TETO-DOIS-CICLOS`). Ciclo 1:
**3×0**. Ciclo 2, fatia A: **2×1**. As duas juntas acharam **a mesma família de defeito**, e é isso que
decide a questão: **o instrumento erra na fronteira da gramática que ele próprio define.**

| Ciclo | Gramática que o auditor definiu | Onde ela errou |
|---|---|---|
| 1 | nomes de papel (regex de **prefixo**) | cega a `agente-*` — **13 de 24** papéis; a cadeira que o pegou era invisível a ele |
| 1 | ferramentas de escrita (**3 nomes literais**) | `MultiEdit` passava limpo |
| 2 | **subconjunto YAML** do frontmatter | comentário no fim da linha `tools:` → acusação `C4` com **nome de ferramenta fabricado** (`A-C2-02`) |
| 2 | **destinos de link** | `<destino>` do CommonMark, query string, cerca de til recuada → arquivo **existente** acusado (`A-C2-03`, `A-C2-04`); e destino com **espaço** nunca conferido (`A-C2-05`) |

**Cada conserto fechou a classe apontada e abriu a vizinha.** Não é azar: é a consequência de **parsear YAML
e Markdown com regex**. Um terceiro ciclo fecharia estas duas classes e, pelo padrão medido, abriria a
próxima. A decisão corta a **superfície**, não a instância.

**Duas propriedades do padrão que sustentam a escolha.** (i) Todas as falhas medidas eram **fail-closed** —
vermelho falso, nunca verde falso — **exceto uma**: `A-C2-05`, que era o único **fail-OPEN** de toda a
auditoria, e vivia justamente dentro do `C8`. Cortar o `C8` mata a única classe que absolvia por engano.
(ii) A **prevalência** de achado `C8` na árvore de trabalho, em `origin/main` e em `fe2748c8`, medida no dia
do corte, é **0 nos três** — saiu superfície de erro, não saiu medição.

### O que a decisão determina

1. **`C8` (link relativo quebrado) é CORTADO**, com o regex `LINK`, `semCercas`, `semCodeSpans`,
   `semComentariosHtml` e `embranquecer`. **Corte, não conserto.** A perda é real e vai **publicada** no
   cabeçalho do script e na pendência `P-GOV-AUDITOR-SEM-CHECAGEM-DE-LINK` — link quebrado de verdade deixa
   de ser pego (provado por mutação de controle: `1 BLOQUEIA · ec=1` antes, `0 · ec=0` depois).
2. **Recusa nomeada na fronteira.** Entrada fora do subconjunto YAML **declarado** não produz diagnóstico:
   produz `C1 recusa de medição` / `C6 recusa de medição`, **com arquivo, linha e motivo**, e **nenhuma
   outra checagem daquele arquivo é emitida** — para o auditor nunca acusar a partir de leitura que ele
   mesmo declarou não confiável. **A recusa REPROVA (`ec=1`): não medir é vermelho, nunca verde.**
3. **A recusa cobre as chaves cujo VALOR vira acusação** — `name` (→`C2`), `model` (→`C3`), `tools`
   (→`C4`/`C5`) — e **não** `description`, da qual o auditor mede só presença e comprimento. Isso **não é
   arbitrário e foi medido**: `origin/main` e `fe2748c8` têm **5 arquivos** cuja `description` contém ` #`
   (o texto `PR #363`), e a forma larga da recusa teria inventado a **quinta classe de falso-positivo** —
   a mesma patologia que esta decisão existe para cortar.
4. **O cabeçalho do script tem de dizer o que ele NÃO faz, e por quê.** Gate que promete mais do que mede é
   pior que gate ausente: a ausência é visível, a promessa quebrada não.
5. **O que FICA, porque é determinístico e já provou valor:** `C0` (alvo vazio não é limpo) · `C1`/`C2`/`C3`
   · `C4`/`C5` **default-deny** — mecanismo **intocado**, a cadeira `A-C2` provou em **16 mutações** que
   fecha · `C6`/`C7` (**puro sistema de arquivos** — foi o que achou as **5 skills que nunca carregaram**) ·
   `C9` (paridade de espelho, nos dois sentidos) · `C10` (peso do elenco efêmero) · o parser estrito de
   argumentos com `ec=2` · o modo `--ref` lendo **BLOB**.

### O que fica de lição, além deste arquivo

**Antes de escrever uma regra de recusa, meça a prevalência da construção que ela passará a recusar.** A
primeira forma redigida neste bloco (recusar ` #` em **qualquer** escalar plano) teria acusado 5 arquivos
reais e **suprimido** as demais checagens neles. Foi a medição — não a releitura — que pegou.

**Volume da decisão:** `scripts/audit-agents-skills.mjs` 664 → 668 linhas; ~99 linhas de gramática de link
removidas, ~103 de fronteira declarada e recusa acrescentadas. **Zero dependência nova.**


---

## D-FALLBACK-MODELO-FABLE-OPUS (decisão do dono, 2026-09-07, **ampliada em 2026-09-08**) — esgotado o Fable cai para o Opus; esgotado o Opus, **para**

**Status:** aplicada · **Origem:** ordem do dono (Thiago), em duas datas · **Impacto:** em que modelo **todo
gate de junta** roda — `inspetor-de-terreno-da-junta`, `porteiro-pos-merge`, o assento permanente e o
`planejador-mestre` — e uma **parada de rodada** nova.

### As duas ordens que a originaram

> **2026-09-07 —** *"documente: quando o Fable esgotar, cai para o Opus."*
>
> **2026-09-08 (ampliação) —** *"quando o Opus acabar, **para**."*

A primeira criou o degrau; a segunda fechou a escada. O texto normativo vive no **§C7.6-bis** do `CLAUDE.md`
e no espelho do `AGENTS.md` (48 linhas, **idênticas** nos dois — conferido por `diff` linha a linha). Esta
entrada é a **autoridade escrita** dessas 48 linhas, e é ela que faltava.

### Por que esta entrada existe — o defeito que a criou

A norma foi para o corpo do contrato e **nunca** para o registro operacional. Medido na junta do
`B-GOV-ELENCO-ENXUTO` pela cadeira **C1** (`validador-mestre`), achado `C1-E-02` (MÉDIA, `dentro-do-bloco`):
`grep -c D-FALLBACK-MODELO-FABLE-OPUS agent-orchestration/controle/decisoes.md` → **0**, contra **21**
arquivos `.md` da árvore que a citavam no head julgado `9c0e6ac9` — entre eles os corpos de
`inspetor-de-terreno-da-junta`, `planejador-mestre` e `porteiro-pos-merge` **nos dois espelhos**. Remedido
por mim (`dev-rail-enxuto`) no head `7af524ba`: **23** arquivos, e os dois a mais são exatamente a ata
`J-B-GOV-ELENCO-ENXUTO.md` e a própria evidência da C1 — nascidos depois do voto dela.

**A autoridade da norma era circular:** a única coisa escrita que sustentava a regra era o texto que a
citava. O mecanismo que o `inspetor-de-terreno-da-junta` usou **nesta mesma junta** para validar a subida de
quórum — ir a `decisoes.md` e achar `D-QUORUM-B-GOV-ELENCO` — não funcionava para esta. §A5, §A6 e §C6:
decisão materialmente relevante vai para a **estrutura operacional**, não só para o corpo do contrato. E
**não foi falta de oportunidade**: o mesmo diff acrescentou `D-APOSENTADORIA-ELENCO-EFEMERO`,
`D-QUORUM-B-GOV-ELENCO` e `D-AUDITOR-ENXUTO` a este arquivo.

### A escada — dois degraus, e o terceiro é uma parada

| Estado | O que fazer |
|---|---|
| Fable disponível | roda em **Fable** (o `model:` do frontmatter) |
| Fable esgotado | roda em **Opus** — **único** substituto autorizado — **e DECLARA** |
| Opus esgotado | **PARA.** Não se desce mais um degrau |

**Nunca** Sonnet, **nunca** Haiku, **nunca** "o modelo da sessão".

### Por que a PROIBIÇÃO importa mais do que a permissão

O que esta decisão realmente institui **não** é a permissão de usar Opus — é a **proibição de tudo abaixo
dele**. E a razão é assimétrica:

**Gate degradado é pior que gate ausente.** A ausência de um gate é **visível**: alguém abre a ata e não acha
o parecer. A degradação **não é**: um parecer de porteiro, de inspetor ou do assento permanente sai com
**exatamente a mesma cara de autoridade** — mesmo cabeçalho, mesmo veredito, mesma linguagem de medição —
independentemente do modelo que o produziu. Quem lê a ata seis semanas depois não tem como distinguir um
`LIBERADO` medido de um `LIBERADO` que só pareceu medido. É a mesma família da lição que o
`D-AUDITOR-ENXUTO` registra sobre instrumentos: *gate que promete mais do que mede é pior que gate ausente*.

Daí as duas consequências de desenho: (i) o fallback é para **um** modelo **nomeado**, não para "o melhor
disponível" — uma escada aberta vira, na prática, "o modelo da sessão"; e (ii) ela **termina numa parada**,
em vez de continuar descendo. **Não se improvisa modelo, não se pula o gate, não se declara verde por falta
de quem meça.**

**A parada é da família do §C7.5** (paradas imediatas irredutíveis): o trabalho em voo é **registrado onde
está** — evidência P1, votos parciais, head medido — e o dono é avisado.

**A substituição é DECLARADA, nunca silenciosa.** Quem invoca registra, no artefato daquele papel **e na
ata**: **qual papel · qual modelo rodou · por que o Fable faltou**. Isto **estende** a cláusula de
indisponibilidade do item 6 do §C7 (`D-PLANEJADOR-MODELO-FABLE`), dando à nota **conteúdo obrigatório** e
**destino nomeado**.

### O `model: fable` PERMANECE no frontmatter

O fallback é do **invocador**, não do arquivo. Trocar o `model:` de
`.claude/agents/{planejador-mestre,inspetor-de-terreno-da-junta,porteiro-pos-merge}.md` (e dos espelhos em
`.agents/agents/`) para `opus` tornaria a degradação **permanente e invisível** para a próxima sessão —
que é precisamente o que o `D-PLANEJADOR-MODELO-FABLE` existe para impedir: o frontmatter existe para valer
**independente do modelo da sessão**, para que quem invoca não precise lembrar. **Quem caiu para Opus volta
ao Fable quando o limite renovar** — e volta sozinho, porque o arquivo nunca mudou.

### O motivo MEDIDO da parada

Em **2026-09-08** a rodada do `B-GOV-ELENCO` bateu **no limite do Fable e no do Opus na mesma sessão**. A
política tinha **um degrau só**, e a saída silenciosa naquele momento teria sido exatamente a que ela proíbe:
descer para o modelo da sessão e emitir um parecer com cara de autoridade. A ampliação de 08/09 nasceu desse
fato, não de zelo abstrato.

### Espelho Codex — o mapeamento, e o que nele é DECLARADO × DERIVADO

O roster da conta OpenAI é **GPT-6 Astra · GPT-5.6 Sol · GPT-5.6 Terra · GPT-5.6 Luna · GPT-5.5**, em ordem
decrescente de capacidade.

| Papel de contrato | Claude Code | Codex |
|---|---|---|
| Modelo fixado dos gates e do planejador | **Fable** | **GPT-6 Astra** — *equivalência **declarada pelo dono*** |
| Degrau único de fallback | **Opus** | **GPT-5.6 Sol** — ***derivado** da ordem do roster, não declarado nominalmente* |
| Abaixo disso | **PARA** | **PARA** |

**A distinção tem de estar escrita, e é por isto:** a linha do **Astra** é **fato dito pelo dono**; a do
**Sol** é **derivação minha/da casa**, de ele ser o degrau imediatamente abaixo no roster. Um contrato de
execução **não pode apresentar derivação como declaração** (§A6: separar fato de hipótese) — e a
consequência prática é assimétrica: a linha declarada só muda se o dono mudar de ideia; a derivada
**se corrige numa linha** se estiver errada, e quem a lê precisa saber que ela é corrigível.

**`Terra`, `Luna` e `GPT-5.5` não são fallback de gate em hipótese alguma.** Para eles vale a parada.

### O que fica de regra

1. Gate de junta e `planejador-mestre` rodam em **Fable**; **Opus** é o único substituto, e **declarado**.
2. Esgotado o Opus (ou o Sol, no Codex), **para** — com registro do trabalho em voo e aviso ao dono.
3. O `model:` do frontmatter **não se toca** para acomodar esgotamento.
4. Toda substituição vai para a **ata** com papel · modelo · motivo.
5. Chamada de `Agent`/`Workflow` que passe um modelo **fora desta escada** para esses papéis **contraria o
   contrato**.

**Fecha o achado `C1-E-02`** da junta `J-B-GOV-ELENCO-ENXUTO` (registro escrito por `dev-rail-enxuto`, agente
distinto de quem achou e de quem escreveu o defeito — §C7.4-bis). **Não abre pendência:** o que faltava era o
registro, e ele passa a existir aqui.


---

## D-MEDIR-NA-REF-ALVO (decisão do dono, 2026-09-08) — mede-se na ref alvo, e a sessão sai de um worktree na `main`

**O problema, medido em uma única sessão.** Os subagentes são carregados do `.claude/agents/` do
**diretório da sessão**, e esse diretório estava numa branch **24 commits atrás da `main`**, com 58 caminhos
sujos de outra sessão. Três contaminações saíram daí:

1. O `inspetor-de-terreno-da-junta` recebeu um item **3.3** mandando **BLOQUEAR** por `§C7.1-quater` —
   cláusula que **não existia em ref nenhuma** (nem `main`, nem o `HEAD` da branch, nem a branch do assento).
   Era edição **não commitada** do orquestrador. Ele mediu antes de aplicar e **não aplicou**.
2. O `porteiro-pos-merge` recebeu um **corpo pré-merge**, byte a byte o da branch da sessão, e a mesma
   cláusula inexistente pelo prompt. Mediu a origem e reportou.
3. O orquestrador leu o `.gitignore` daquela árvore e abriu `P-GOV-WORKTREES-NAO-IGNORADAS` — **falsa**: a
   regra estava no `.gitignore:52` desde `74430cc1`, de **29/08**. Fechada por não-reprodução no mesmo dia.

**O padrão:** os dois **gates** se salvaram porque o contrato deles manda medir antes de aplicar. **Quem
orquestra não tem gate** — e foi exatamente ele quem publicou a afirmação falsa.

**A decisão, em duas partes.**

**(a) Prevenção — a sessão sai de um worktree que acompanha a `main`.** É o que remove a classe inteira em
vez de detectá-la caso a caso. A árvore principal fica onde está, com o resíduo de outras sessões intocado —
**resíduo alheio se reporta, não se varre**.

**(b) Detecção — duas travas escritas.** O `§A7` (espelhado em `AGENTS.md`) fixa que **toda afirmação sobre
contrato, elenco, skills ou configuração é medida na ref alvo** (`git show <ref>:<caminho>`), nunca no disco
da sessão, e que **quem afirma diz em qual ref mediu**. E o item **3.3** do `inspetor-de-terreno-da-junta`
passa a conferir **corpo carregado × corpo julgado** por identidade votante, de forma **EOL-neutra** —
`md5sum` cru dos dois lados **fabrica divergência** sob `core.autocrlf=true` (§C7.1-ter(c)). Divergência em
corpo com **VETO** = `BLOQUEADO`.

**Regra que fecha o caso do §C7.1-quater:** **norma citada que não existe na ref julgada NÃO se aplica.**
Bloquear por cláusula que não está escrita é reprovação por construção — a patologia que a auditoria de
2026-08-28 mediu em **11 de 16** bloqueantes.

**O que esta decisão NÃO faz:** não move a árvore principal para a `main` (isso esbarraria em edições não
commitadas de outra sessão, em arquivos que a `main` apagou) e não apaga resíduo alheio. As duas coisas ficam
para quem for dono daquele trabalho.

---

## D-TRACCAR-HTTP-PRIVADO-AWS (decisão do dono, 2026-09-11) — o Traccar alimenta os módulos que já existem, por HTTP privado dentro da AWS

**A decisão, nas palavras do dono (verbatim):**

> O Traccar será utilizado para alimentar os módulos que já existem no ERP. A comunicação Traccar ↔ ERP será
> feita por HTTP privado dentro da AWS, sem exposição externa da API do Traccar nem dos endpoints de ingestão
> do ERP.

> Essa decisão tem precedência sobre hipóteses anteriores de infraestrutura.

**Quando entra: DEPOIS do gate da versão vendável.** O dono fixou dois prazos consecutivos: primeiro concluir
todas as correções do plano de saneamento e fechar a versão vendável (`docs/revisoes/SAN3/PLANO_SAN3.md`);
**só então** a integração com o Traccar, em 4 dias. Nenhuma linha de código de integração nasce antes desse
gate. Registrada pelo PR do plano SAN3, antes de qualquer implementação, como o dono mandou.

### O que a decisão manda, e o que ela proíbe

- **Não existe domínio de negócio "Traccar".** Existe uma **camada de integração** (anti-corrupção):
  `Traccar DTO → validação/allowlist → DTO interno → serviço de domínio existente`. Os módulos alimentados são
  os que já existem: `field-location`, `field-ops-realtime`, `telemetry`, `vehicles`, despacho, mapa
  operacional e — só onde já houver contrato — notificações. **Proibido:** segunda tabela de localização sem
  necessidade comprovada, segundo mapa, segundo fluxo de despacho, cadastro duplicado de veículo, tela
  administrativa do Traccar sem requisito, DTO do Traccar vazando para frontend ou domínio.
- **Fluxo-alvo:** `Dispositivo → Traccar → encaminhamento HTTP JSON privado → adaptador ERP → módulos
  existentes`. Primário: *position forwarding* e *event forwarding* em JSON (`forward.type=json`,
  `forward.url` privado, `forward.header` para autenticação interna, retries parametrizados;
  `event.forward.*` idem). A **REST API** do Traccar serve a cadastro/sincronização de dispositivo,
  reconciliação, recuperação de lacuna, backfill controlado e health check — **nunca** polling agressivo como
  caminho principal. **Sem WebSocket** neste requisito.
- **Rede:** Traccar em subnet privada, sem IP público, sem API pública, sem ALB/NLB internet-facing; DNS
  privado ou service discovery (ECS Service Connect, Cloud Map ou LB interno, conforme a infra existente);
  Security Groups origem→destino com porta específica; o endpoint de ingestão do ERP só é alcançável pelo
  serviço Traccar; a REST API do Traccar só pelo backend/worker autorizado; **nenhuma chamada do navegador ou
  do Flutter ao Traccar**; credenciais no AWS Secrets Manager (ou o mecanismo já adotado); VPC endpoints se
  não houver NAT. "Sem acesso externo" vale para a integração e para as APIs administrativas — **os
  receptores TCP/UDP/HTTP que os rastreadores físicos precisarem alcançar são fronteira SEPARADA**: nenhuma
  porta pública abre sem decisão, threat model e junta.
- **Multi-tenant — o Traccar NÃO é autoridade de tenant.** `tenant_id` do payload nunca é contexto
  confiável; o vínculo é resolvido internamente (`instância Traccar + deviceId/uniqueId → organização →
  veículo/técnico`), único e auditável; dispositivo sem vínculo vai para **quarentena**, nunca para tenant
  padrão; vínculo ambíguo **falha fechado**; associação cross-tenant é impossível por construção; toda
  persistência por `withTenantRls` e contratos tenant-first; testes de isolamento obrigatórios.
- **Idempotência e ordem:** chave estável por `traccar_instance + deviceId + positionId` (posição) e
  `traccar_instance + deviceId + eventId` (evento); se a versão adotada não garantir o ID, chave determinística
  documentada, **nunca só timestamp**. Tratar duplicidade, reentrega, fora de ordem, atraso, `fixTime` ×
  `deviceTime` × `serverTime`, coordenada inválida, `valid=false`, precisão ruim, relógio errado e replay.
  **O histórico aceita evento atrasado; a "última posição" não regride em silêncio.**
- **Segurança do endpoint privado — duas camadas:** restrição de rede **e** autenticação de serviço. **Não
  inventar suporte a HMAC/SigV4**: investigar se a versão adotada produz assinatura dinâmica; se só fizer
  header estático — segredo de alta entropia no Secrets Manager, rotação, comparação em tempo constante,
  nunca logado, limite de payload e timeout, content type estrito. **Allowlist de campos** (o objeto
  `attributes` não é armazenado inteiro sem análise). Nunca expor token, segredo, IP interno, tenant externo,
  payload bruto, headers de autenticação ou dados de rede do dispositivo (§2.8). Nenhum token em código, log,
  query string, frontend ou payload público.
- **Confiabilidade — semântica de resposta:** `2xx` = aceito de forma **durável** ou já processado
  idempotentemente (nunca antes da validação mínima e da persistência); `4xx` = payload/autenticação
  inválidos; `5xx` = falha transitória, para permitir retry. Mais: backoff exponencial, teto conhecido de
  tentativas, dedupe, timeout, circuit breaker, métrica de última mensagem, atraso `fixTime`→ingestão, taxa de
  duplicidade, dispositivo sem atualização, falha de autenticação, dispositivo sem vínculo, rejeições,
  reconciliação periódica pela REST API e alerta de encaminhamento degradado.
- **Pesquisa antes de código (§C7.3):** versão implantável do Traccar, OpenAPI relevante, formatos reais de
  position/event forwarding, comportamento de headers, limites de retry, campos de `Device`/`Position`/`Event`
  — em PD registrada em `docs/omega-pd.md`, com fixtures sanitizadas. Fontes prioritárias:
  `traccar.org/traccar-api/`, `traccar.org/api-reference/`, `traccar.org/forward/`,
  `traccar.org/configuration-file` e documentação oficial da AWS. **Servidor público de demonstração nunca
  em produção.**

### Plano de 4 dias (depois do gate)

Dia 1 — contrato e infraestrutura (PD, versão, rede privada, segredo, threat model, junta); Dia 2 — ingestão
e reconciliação (adaptador, idempotência, quarentena, semântica 2xx/4xx/5xx); Dia 3 — alimentação dos módulos
existentes; Dia 4 — endurecimento e demonstração. Cada dia é bloco com junta, CI, KPI e porteiro.

### Quórum que isto vai exigir (§C7.1)

Implantar o Traccar é **serviço/dependência nova** e a integração **toca permissão, isolamento e dado
pessoal (posição de técnico)**: a PD e a decisão de implantação vão a **junta unânime de 5**; os blocos de
código, a **unanimidade de 3** (§C7.1-ter(b)).

### Contexto anterior do dono sobre o Traccar (2026-09-08, registrado agora — estava só no chat)

- "o Traccar vai ficar como **rastreador de posição padrão**, nosso sistema vai ser alimentado pela API dele";
- o eixo é **técnico + veículo**, e **um veículo pode ter rotatividade de técnico** — o vínculo
  pessoa↔veículo tem de ser por **janela de tempo** (pela OS/despacho), nunca mapa estático, ou o trajeto de
  um técnico é atribuído a outro (erro de dado **e** exposição de dado pessoal);
- "vai existir **planos para localização de veículos**, o **técnico fica free** no plano" — rastreamento de
  veículo é **feature de plano pago** (liga o Traccar ao gate de módulo contratado e ao faturamento);
- **convivência com o rastreamento atual pelo app** (`geolocator` → `POST /mobile/telemetry`): **em aberto
  por decisão do dono**, que pediu o custo dos dois caminhos antes de decidir.

### Conflito com decisão anterior, registrado e não consolidado em silêncio (§A2)

(**substituída em 2026-10-13 por `D-INFRA-PROVIDER-AWS`: o provedor é a AWS**) `D-INFRA-PROVIDER` (2026-07-13, Ω-INFRA-1, **junta J-SAN-4 unânime 5/5**) escolheu **Fly.io (gru/São Paulo)
como provedor primário** e AWS como segundo; o repositório tem `fly.staging.toml` e `fly.production.toml` e
nenhum IaC de AWS (medido em `15ef3fbe`: `git ls-files` só acha o importador de custo AWS CUR, que é dado,
não infraestrutura). Uma decisão de junta 5/5 é revista aqui por **decisão do dono**, que está acima dela na
ordem do §A1. "HTTP privado **dentro da AWS**" entre Traccar e ERP pressupõe o ERP alcançável por rede
privada AWS. **O dono declarou precedência desta decisão sobre hipóteses anteriores de infraestrutura.** O
que ainda precisa ser decidido **por escrito, antes do Dia 1 do Traccar**: (a) o ERP inteiro migra para AWS;
ou (b) só o Traccar vive na AWS e a ponte com o ERP em Fly.io usa um mecanismo privado entre provedores (o que
não é "dentro da AWS" ao pé da letra). Até lá, **nenhum IaC de Fly.io é apagado** e nenhuma migração de
provedor começa. A PD do antivírus (`PD-O6R-B07B-CLAMD-INSTREAM`) já traz os dois desenhos (Fly 6PN e
Fargate privado) para que o `B-AV-REAL` não fique preso a esta escolha.

---

## REGISTRO-SAN3-CONFLITOS (2026-09-11) — duas pendências de dinheiro cujo conserto colide com decisões registradas (§A2)

**Não é decisão.** É o registro, antes de qualquer consolidação, de dois conflitos que o `critico-adversarial` do
PR #386 mediu (rodada 2, CR2-01) e que o plano SAN3 (`docs/revisoes/SAN3/PLANO_SAN3.md`) leva ao gate da versão
vendável pelo critério 4 do dono ("fluxos financeiros preservam dinheiro exato").

1. **`P-Ω4-3-REFATURAR-DELTA` × `D-Ω4-C2` (idempotência do faturamento).** Item lançado depois do 1º faturamento
   de uma OS nunca é faturado: o índice único parcial `financial_titles_wo_direction_active_key`
   (`prisma/migrations/20260811000000_add_invoicing/migration.sql:25-27`) — o mecanismo da `D-Ω4-C2`
   (`(tenant_id, work_order_id, direction)`, sem competência na chave) — admite **um** título ativo por OS e
   direção, mesmo com o primeiro já pago. O carimbo dos itens incluídos (`D-Ω4-C1`) **não** impede faturar os
   itens ainda não carimbados — quem impede é o índice da `D-Ω4-C2`. Faturar o delta exige mudar esse índice, ou
   o desenho do título, **sem perder** o anti-refaturamento do que já foi faturado. *Corrigido em 2026-09-12 pela
   junta do PR #386 (C3-01): a versão anterior atribuía o conflito à `D-Ω4-C1`.*
2. **`P-Ω4-7-DUPLA-CONTAGEM` × `D-Ω4-7-NO-TITLE`.** A decisão tirou `title_id` do cheque ("o registro de cheque é
   INDEPENDENTE de título") e declarou a dupla contagem "risco de PROCESSO, fora do escopo do backend deste
   bloco". Travar a dupla porta — baixa do título por `payTitle(payment_method='check')` × compensação do cheque do
   mesmo dinheiro — exige um vínculo cheque ↔ título que a decisão excluiu.
   *Revisto por `D-SAN3-20-CHEQUE-SO-PELA-COMPENSACAO` (decisão do dono, 2026-10-21; bloco `B-SAN3-20`, PR #456 —
   vale no merge, depois da junta de dinheiro). Linha apensa em 2026-10-24; o texto acima não foi alterado.*

**Quem resolve e como:** a junta de cada bloco (unanimidade de 3 + crítico) revê a decisão com o desenho medido
pelo planejador — a do `B-SAN3-02` revê a `D-Ω4-C2`, a do `B-SAN3-20` revê a `D-Ω4-7-NO-TITLE`; a política de
produto por trás (faturar o delta; vincular cheque a
título) está no §10 do plano como pergunta ao dono, com default **sim** — o default não reduz escopo. **Até a
revisão, as duas decisões seguem valendo** e nenhum código as contraria.

## D-SAN3-PLANO-OPCAO-B (decisão do dono, 2026-09-13) — plano SAN3 aprovado com condições de entrada; o Financeiro lê OS e monta orçamento

**Contexto.** O PR #386 (plano SAN3 até a versão vendável) parou no teto (`D-TETO-DOIS-CICLOS`): ciclo 1 REPROVADO
0 × 3, ciclo 2 REPROVADO 1 × 2 (`J-SAN3-plano-ciclo2.md`). O dossiê
(`agent-orchestration/omega/reprovacoes/DOSSIE-SAN3-plano-parada.md`) pôs ao dono um caminho (A/B/C/D) e duas
perguntas de produto. **Respostas do dono, literais (2026-09-13):** caminho — *"B — aprovo com condições"*; P1 — *"Sim,
lê OS"*; P2 — *"Sim — Financeiro monta orçamento"*.

**O que a decisão faz.**

1. **O plano v5 fica aprovado pelo dono (fonte §A1.1), com os 5 bloqueios do ciclo 2 escritos como condição de
   entrada dos blocos afetados** (`B-SAN3-18`, `B-O6R-07c`, `B-SAN3-25`, `B-SAN3-12`, `B-SAN3-08`/`B-SAN3-04a`), mais
   as condições gerais que fecham as duas classes de defeito em todo o plano, os ajustes do ciclo 2 e a correção dos
   ponteiros do registro. Aplicação: o orquestrador planeja, um agente distinto aplica (§C7.4-bis), **uma cadeira de
   registro confere a aplicação — não é ciclo de mérito**. O merge do #386 é autorizado por esta decisão, com a
   conferência verde e o CI verde; o `porteiro-pos-merge` vem depois, como sempre.
2. **P1 — o papel `finance` passa a ter `work_orders:read`.** O catálogo converge à `RBAC_MATRIX.md`, que já dá
   `read` em OS ao Financeiro (l.45). Quem concede: o `B-SAN3-04a`. O faturamento continua na aba da OS (`B-SAN3-25`).
3. **P2 — o Financeiro monta orçamento.** Recebe `customers:read` e `service_catalog:read` (criar, editar e aprovar
   orçamento ele já tem). **A `RBAC_MATRIX.md` — arquivo-base, fonte §A1.2 — é atualizada no mesmo bloco que concede**
   (`B-SAN3-04a`): Clientes (l.38) e Serviços (l.41), `finance` de `none` para `read`. Divergência §A2 registrada aqui:
   a matriz dizia `none`; vale a decisão do dono, e o arquivo-base muda **no bloco**, não neste PR.

**O que a decisão NÃO muda.** A `D-TETO-DOIS-CICLOS` segue valendo — esta é a intervenção humana que ela prescreve. Cada
bloco continua com planejador em Fable, crítico nos blocos de invariante, inspetor de terreno e junta com o quórum do
risco dele, antes de qualquer código. O PR do plano não toca código.
## D-SAN3-01-MERGE-COM-BLOCO-DE-GUARDA (decisão do dono, 2026-09-19) — o #387 mergeia, e as guardas viram bloco no gate

**O que aconteceu.** A junta do `B-SAN3-01` reprovou os dois ciclos que o `D-TETO-DOIS-CICLOS` permite: o ciclo 1 por 2 × 2
(fidelidade dos estados e fail-closed) e o ciclo 2 pela cadeira C4, com dois bloqueios dentro do bloco — a decisão da página não
amarrada ao estado e o alcance do guard menor que as próprias raízes. Dossiê:
`agent-orchestration/omega/reprovacoes/DOSSIE-B-SAN3-01-parada.md`; ata: `omega/juntas/J-B-SAN3-01.md`.

**A decisão, literal (opção B do dossiê):** *mergear a correção e abrir um bloco no gate só para as duas propriedades que
faltaram.*

**Por quê.** O defeito que motivou o bloco — a web fabricar dado quando o backend recusa, com perda do que o operador digitou —
está fechado e provado por execução no objeto `8adaaa31`. As duas provas da C4 são MUTAÇÕES: o código de hoje não fabrica; o que
falta é a garantia de que a próxima linha não reintroduza a fabricação sem nada ficar vermelho. Isso é trabalho de propriedade e
ganha bloco próprio, em vez de um terceiro ciclo sobre o mesmo objeto — a própria decisão que criou o teto mediu que escalar
reduz a chance de aprovação a cada rodada.

**O que a decisão obriga.**
1. O `B-SAN3-01b` (`fix/web-guarda-por-alcance-e-estado-da-pagina`) nasce **no gate**, bloqueante, com as duas propriedades como
   critério: (i) a decisão da página amarrada ao estado que o reducer produziu, por teste que renderiza a página REAL; (ii) o guard
   do mock por alcance em profundidade arbitrária de import (barrel de N níveis) e a entidade fabricada inline dentro das raízes.
   O ajuste A-03 (vigias textuais da fiação dos hooks) entra no mesmo bloco.
2. As três pendências nascem com esse dono e **BLOQUEIAM** o gate; o `B-SAN3-10` reconta o gate com este bloco e com o
   `B-SAN3-06c`.
3. O texto de fechamento dos cabeçalhos dos services do `B-SAN3-01` passa a dizer o que o guard prova hoje (as duas raízes
   declaradas, import direto e barrel de um nível), não mais "o único caminho" — a correção do texto vai no `B-SAN3-01b`.


## D-SAN3-04A-FAIL-CLOSED-POR-ESCOPO (B-SAN3-04a, 2026-09-18) — o catálogo converge à matriz sem conceder "por escopo" que o backend não aplica; revogação só por lista nomeada

**Contexto.** Itens 13, 14, 15, 38 e 56 do gate SAN3 (dono `B-SAN3-04a`) e as condições de entrada CE-3, CE-5, CE-6,
CE-G1 e CE-G2 (`D-SAN3-PLANO-OPCAO-B`). Plano do bloco: `agent-orchestration/omega/planos/B-SAN3-04a-plano.md`
(`planejador-mestre`, Fable), com as decisões (a)–(f) do orquestrador no comando
`agent-orchestration/codex/comandos/B-SAN3-04a-rbac-catalogo-banco-matriz.md`. A `RBAC_MATRIX.md` é fonte §A1.2: o
catálogo é que se ajusta.

**O que decide.**

1. **Concede nove permissões**, cada uma com a linha da matriz no comentário do `catalog.ts`: `finance` +
   `work_orders:read` (l.45 — P1, CE-3), `customers:read` (l.38 — P2, CE-5), `service_catalog:read` (l.41 — P2, CE-5),
   `tenant_checklists:read` (l.43) e `checklist_runs:read` (l.44); `inventory` + `tenant_checklists:read` (l.43) e
   `checklist_runs:read` (l.44, só a parte incondicional); `field_technician` + `tenant_checklists:read` (l.43);
   `operator` + `work_orders:create` (l.45 "create/edit"; `docs/03-atores-papeis.md:268`). A `RBAC_MATRIX.md` muda só nas
   l.38 e l.41, coluna `finance`, de `none` para `read` (P2).
2. **Revoga duas, por lista NOMEADA:** `manager` × `checklist_runs:update` e `checklist_runs:acknowledge`, excedentes à
   l.44 ("read/complete-by-scope") — item 15. O `scripts/provision-rbac.ts` continua aditivo e nunca revoga às cegas; a
   única remoção é a lista `DELIBERATE_REVOCATIONS` (`src/modules/core-saas/permissions/catalog.ts`), código versionado
   com a decisão, aplicada ao papel global no passo 3-bis, idempotente (a 2ª execução remove 0), relatada ("revogações
   deliberadas: N removida(s) — papel → permissão (decisão)") e só relatada em `--dry-run`. O `satisfies` do TypeScript
   recusa revogação de papel ou permissão fora do catálogo. **Chega à produção só no próximo deploy do dono**
   (`deploy-production.yml` roda o provisionamento) — emenda (b); o `coordenador-de-acessos` vota nela nominalmente.
3. **Não concede — fail-closed (CE-6)** onde a matriz diz "por escopo" ou "por política" e o backend não aplica:
   A5 (`inventory` × l.44 "answer-by-scope" → `P-SAN3-04A-CHECKLIST-ESCOPO-ESTOQUE`, dono `B-O6R-07c`); K2
   (`operator`/`inventory` × l.37 "edit-scoped" → `P-SAN3-04A-MASTER-DATA-EDIT-SCOPED`); X2 (`inventory` × l.46
   "approval-by-policy", sem alçada por valor → `P-O6R-B07-APPROVAL-BY-POLICY`, já aberta); K1 (conflito interno da
   matriz na l.37 → `P-SAN3-04A-MATRIZ-L37-X-BULLETS`, dona a decisão do dono — emenda (c)).
4. **Mantém, com pendência e dono,** as concessões atuais sem escopo que a matriz nomeia (B5–B7: `manager` `complete`;
   `operator` `update`/`complete`; `field_technician` `update`/`complete`/`acknowledge`) — revogá-las é decisão de
   produto que o item 15 não pediu (emenda (d)).
5. **Guard da propriedade (CE-G1):** `tests/san3-04a-matriz-x-catalogo-guard.test.ts` lê a tabela real da matriz e o
   catálogo importado; célula fora do dicionário ou linha sem mapeamento lança; célula qualificada concedida fora da
   allowlist, conflito não registrado e excedente de checklist não registrado reprovam; entrada morta também reprova.

**Divergência §A2 medida pelo dev — registrada, não consolidada em silêncio.** A edição da l.41 (`finance` = `read`,
P2) se propaga pelos tópicos "mirror of `service_catalog:*`": l.104 (tabelas de valores — a tabela, l.42, diz `none`),
l.105 (tarifas — sem linha própria) e l.131/141-144 (cadastros mestres — a tabela, l.37, já dava `read` ao `finance`).
Nada disso foi concedido: o guard registra um 3º conflito (`finance` × `tariffs:read` →
`P-SAN3-04A-TARIFAS-X-L41-FINANCE`) e mantém a l.37 × `finance` como conflito registrado (a
`P-SAN3-04A-MATRIZ-L37-X-BULLETS` foi ampliada com a medição). O fluxo que a P2 abre (o Financeiro monta orçamento)
lê só clientes, serviços e OS (`frontend/src/modules/registry/service-quotes/useServiceQuoteReferences.ts:6-8`) — não
depende de nenhuma das leituras não concedidas.

**Rollback.** `git revert` do squash — nenhuma migração; o banco só recebe concessões aditivas e as duas revogações,
que o provisionamento da versão anterior re-concede.

## §A2 — `RBAC_MATRIX.md` × `docs/navigation-matrix.md`: as 7 divergências que o `B-SAN3-04a` criou (2026-09-18, registrada no pré-merge em 2026-09-20)

**Achado `C2-02` da junta do `B-SAN3-04a`** (`coordenador-de-acessos`, `ajuste`/`dentro-do-bloco`; ata
`agent-orchestration/omega/juntas/J-B-SAN3-04a.md`, emenda 3 (z) do comando). A regra §A2 manda registrar o conflito
entre fontes **antes** de consolidar, e o registro (`agent-orchestration/**`) estava dentro do escopo do bloco; o bloco
consolidou e não registrou. Isto é o registro.

**O conflito.** `RBAC_MATRIX.md` é fonte **§A1.2** (arquivo-base da raiz). `docs/navigation-matrix.md` é fonte
**§A1.3** (documentação em `docs/`) e se declara "base do teste por papel". Ao fazer o catálogo convergir à matriz, o
`B-SAN3-04a` moveu 7 células *papel × tela* para longe do que o documento diz. **Vale a `RBAC_MATRIX.md`** (§A1.2 acima
de §A1.3) somada às decisões do dono P1 ("Sim, o Financeiro lê OS") e P2 ("o Financeiro monta orçamento"), que são
fonte **§A1.1**. O documento é que ficou velho — `git log -1 -- docs/navigation-matrix.md` = `aff48fbb`, **2026-08-08**.

**As 7 células novas** (medidas por login real com as permissões do banco, objeto `fbda96b0` na base `i2_prov`;
harness e saída em `votos/B-SAN3-04a/C2-coordenador-de-acessos-evidencia.md` §E5 e `c2h/i2-diff-navmatrix.out`):

| # | Papel | Tela | `navigation-matrix.md` diz | Efetivo no objeto | Linha da `RBAC_MATRIX.md` que manda |
|---|---|---|---|---|---|
| 1 | `finance` | `/operations/checklists` | — | acessa | l.41 (`checklist_runs:read` ao Financeiro) |
| 2 | `inventory` | `/operations/checklists` | — | acessa | l.41 (`checklist_runs:read` ao Estoque) |
| 3 | `finance` | `/cadastros/clientes` | — | acessa | l.37/l.38 (`customers:read`) + P2 do dono |
| 4 | `finance` | `/cadastros/servicos` | — | acessa | l.38 (`service_catalog:read`) + P2 do dono |
| 5 | `finance` | `/administrator/checklists` | — | acessa | l.41 (`tenant_checklists:read`) |
| 6 | `inventory` | `/administrator/checklists` | — | acessa | l.41 (`tenant_checklists:read`) |
| 7 | `field_technician` | `/administrator/checklists` | — | **sem item no menu**; por URL o guard abre e `GET /tenant/checklists` = 200 | l.43 (`tenant_checklists:read` ao Técnico de Campo) |

A célula 7 não tem item no sidebar (o `kind` `dispatcher` não traz "Modelos de Checklist") — a divergência é de **rota
acessível**, não de menu; o Técnico lê modelos para dar baixa no app, e o item web não é exigido (achado `C2-11`).

**O que este registro NÃO faz.** Não corrige `docs/navigation-matrix.md`: `docs/**` está **fora** do escopo permitido
do comando do `B-SAN3-04a`, e mexer nele aqui seria exatamente o que o §C4 proíbe. A correção do documento inteiro —
**40** células, as 7 acima + 33 que já divergiam no head-base — é a pendência
`P-SAN3-04A-NAVIGATION-MATRIX-DEFASADA` (ALTA, dono `B-SAN3-06a`). O bloco também **resolveu 29** células que o
documento já descrevia certo e a base contrariava; no head-base o mesmo harness media **62** divergentes, contra 40 no
objeto — o bloco aproximou o sistema do documento em 22 células líquidas enquanto criava estas 7.

**Consequência para quem lê o documento hoje:** ele não serve como base de teste por papel até ser reconciliado. A
matriz efetiva confiável é a medida por login real; a fonte normativa é a `RBAC_MATRIX.md`.


## REGISTRO-SAN3-00-CORPOS-DE-JURADO (2026-09-21) — **registro de PREMISSA FALSIFICADA (§A2), não decisão do dono**

**O que estava prescrito.** O mandato do `B-SAN3-00` mandava **versionar 41 corpos de jurado "fora do tree"** —
o remédio para o achado **A1** do porteiro pós-merge do **#387** (o corpo que reprovou o ciclo 2 do `B-SAN3-01`
votou sem estar em commit nenhum). O diagnóstico está certo; **a prescrição não sobreviveu à medição**, e o §A2
proíbe consolidar um lado em silêncio. Este registro existe para que a decisão fique escrita antes de qualquer
consolidação — e para que a emenda do orquestrador tenha a medição embaixo dela, não a memória de um agente.

**Como foi medido** (worktree `san300` em `aadaa6d5`; a árvore principal foi **só lida**, nunca tocada):
`git rev-list --objects --all` (varredura **exaustiva** de todo objeto alcançável de **toda** ref, não só dos
138 *ref tips*) → **314 blobs distintos** sob `.claude/agents/**` e `.agents/agents/**`; `git hash-object` de
cada corpo no disco da árvore principal (que está em `demo/investidor`) contra esse conjunto.

**As três medições que derrubam a prescrição.**

1. **NENHUM corpo existe só em disco — zero perda de durabilidade.** Dos **129** corpos no disco da árvore
   principal, **80** estão em caminhos que a `origin/main` não rastreia (**41** cadeiras no espelho `.claude/`,
   **39** no `.agents/`). Desses 80, **80 têm blob alcançável em alguma ref** e **0 está perdido**. O "fora do
   tree" do mandato só é verdadeiro com a palavra **`main`** no lugar de **`tree`**.

2. **33 dos 41 já foram SEPULTADOS e/ou APOSENTADOS por três rodadas escritas** — versioná-los na `main`
   **desfaria** essas decisões. Classificação dos 41, um a um, contra
   `omega/juntas/OBITUARIO-IDENTIDADES.md` (sepultura = perde o direito de voto) e
   `controle/aposentadoria-especialistas.md` (aposentadoria = sai do diretório vivo):

   | Classe | N |
   |---|---|
   | sepultada **e** aposentada | 10 |
   | só sepultada | 13 |
   | só aposentada | 10 |
   | **subtotal — decisão escrita já tomada** | **33** |
   | nem uma nem outra | 8 |

   Os **8** restantes não são resíduo: são **exatamente** as cadeiras dos dois blocos **EM VOO** — `jurado-o6r04a-c2-*`
   (4, PR **#389**, objeto `738ff531`) e `jurado-o6r11-*` (4, PR **#388**, objeto `43557a17`). Conferidos **por
   hash, um a um**: os corpos do disco são **byte-idênticos** ao blob rastreado na branch que a junta julga
   (14 comparações, 14 iguais). Versioná-los na `main` **duplicaria** o que os PRs deles já trazem, e daria
   conflito no merge.

3. **O custo de contexto é o que as rodadas 1–3 mediram e removeram.** Versionar os 33 devolveria ao `description`
   de **toda sessão** o peso que a `D-APOSENTADORIA-ELENCO-EFEMERO` tirou de propósito. E **duas** dos 41
   (`jurado-san3-01c2-*`, que já estão na `main`) são justamente as que a **dívida 2** do porteiro do #390 manda
   **REMOVER** — versionar contradiria a dívida no mesmo PR que a paga.

**O que se conserta, então: o MECANISMO — e ele está consertado neste bloco.** O `~/.config/git/ignore` do
usuário ignora `.claude/` (l.2) e `.agents/` (l.27) **inteiros**, logo corpo **novo** nunca aparece como `??` e
só entra no tree se alguém lembrar de `git add -f`. Essa é a causa do A1, e ela reincide a cada junta. O
`.gitignore` **do repositório** (que tem precedência sobre o global) passa a reincluir os dois diretórios de
agentes e os dois de skill, excluindo o resto do conteúdo. Provado por execução, por *exit code*: corpo novo e
`SKILL.md` novo aparecem como `??` nos dois espelhos; `.claude/worktrees/**`, `.claude/settings.local.json`,
`.agents/*` e `node_modules/**/SKILL.md` seguem ignorados; e **0 arquivo rastreado hoje passa a ser ignorado**.

**A FORMA da última prova foi trocada no pré-merge (achado C1-A1 da junta), e a conclusão não mudou.** A autoria
publicava `git ls-files -z | git check-ignore -z --stdin` → vazio. Sem `--no-index`, `git check-ignore` consulta o
**índice** e **nunca** reporta caminho rastreado como ignorado: o `N=0` sai **por construção**, e um `.gitignore`
que de fato escondesse rastreado passaria nesse teste em verde. Medido: a forma antiga devolve `N=0` **com o
`.gitignore` do objeto e também com o da base** — o mesmo número para os dois. **Forma que passa a valer, e que
todo bloco futuro deve copiar:** `git check-ignore -z --no-index --stdin` sobre **todos** os caminhos rastreados,
**nas duas pontas**, universo único, com prova de substituição do `.gitignore` **antes** de ler o resultado e prova
de restauração depois. Resultado no pré-merge, universo de **3501** rastreados: base **128** ignorados, objeto
**3** (`AGENTS.md`, `CLAUDE.md`, `docs/claude-code-handoff/CLAUDE.md` — os três pelo ignore **global**, que este
bloco não toca, e os três já ignorados na base); `comm -23` = **0 passaram a ser ignorados**, `comm -13` = **125
deixaram**. As duas cadeiras da junta chegaram ao mesmo por caminhos independentes (**128** sobre o universo do
objeto, **132** sobre o da base; a diferença de **4** são os corpos que a dívida 2 remove).

**Lição de método, que é por que isto virou decisão e não só conserto de texto:** prova cuja forma **não pode
falhar** não é prova. Antes de publicar um número, pergunte qual mutação o deixaria vermelho — aqui, o
contra-exemplo é `CLAUDE.md`, rastreado e casando o ignore global: `git check-ignore -q` diz **não ignorado**
(ec=1) e `git check-ignore -q --no-index` diz **ignorado** (ec=0).

**O que este registro NÃO decide.** Não decide o destino dos **33** corpos aposentados/sepultados que continuam
no diretório vivo da árvore de `demo/investidor`. O dev **não** os versionou e **não** os apagou — apagar
diretório vivo de outra árvore é resíduo alheio, que se **reporta**, não se varre
(`feedback-remocao-por-identificador-de-bloco`). Fica como pendência nomeada
`P-SAN3-00-RESIDUO-ELENCO-DEMO-INVESTIDOR`, com a proposta e a justificativa do dev, para a junta decidir.

**Divergência de contagem registrada (não herdada em silêncio).** A 1ª instância deste bloco publicou "43 corpos
/ 146 ref tips"; a re-medição desta instância dá **41 / 138**. Os 2 de diferença são o par `jurado-san3-01c2-*`,
que **está** na `main` e por isso não pertence ao conjunto "fora da `main`"; a diferença de tips é de momento de
medição. **O conjunto dos 33 e o veredito (0 perdido) são os mesmos nas duas medições.**

**Achado lateral, medido de passagem (não bloqueia):** o espelho `.agents/` do disco da árvore principal tem
**39** corpos contra **41** do `.claude/` — faltam as cópias de `jurado-o6r11-contrato-mobile-fila` e da sua
suplente. **Não é perda:** a branch `43557a17` (#388) tem **os dois espelhos completos**, conferido por
`git ls-tree`. É lacuna do **disco** de `demo/investidor`, não do tree — mais uma instância de
`P-GOV-CAMINHO-REPO-SESSAO`, e some quando o #388 mergear.


## REGISTRO-SAN3-00-APPROVED-HEAD (2026-09-21) — **a régua do `approved_head`, e de onde veio o valor errado (§A2)**

- status: **aplicada no pré-merge do #392**; origem do defeito **nomeada**, não consolidada em silêncio.
- achado que a produziu: **C1-A2** da junta do `B-SAN3-00` (`validador-mestre`, gravidade `bloqueia`), confirmado
  pelo achado **A3** do `porteiro-pos-merge` do #391.

**A régua, escrita para parar de divergir.** `merge_commit` = o commit de **merge na `main`**
(`gh pr view <n> --json mergeCommit`). `approved_head` = **o objeto que a ATA da junta nomeia** — nunca
`gh pr view <n> --json headRefOid`. **Onde houver pré-merge, os dois divergem POR CONSTRUÇÃO**, porque o pré-merge
acrescenta commits (rebase, recontagem, dívidas, ata) *depois* de a junta ter votado; publicar o head do merge no
lugar do objeto julgado **apaga a informação de o que foi julgado**.

**Precedentes medidos, que já viviam na `main` e que a régua apenas nomeia:**

| PR | head do PR no merge (`headRefOid`) | `approved_head` publicado | ata que nomeia o objeto |
|---|---|---|---|
| #387 | `f999adb2…` | `8adaaa31…` | `J-B-SAN3-01.md:18` |
| #390 | `a62d04e2…` | `fbda96b0…` | `J-B-SAN3-04a.md:5` |
| #391 | `09dc4345…` | `3a0ea095…` | `J-B-SAN3-B1.md:3` |

**De onde veio o valor errado — e a origem é o orquestrador, não o dev.** O parecer do `porteiro-pos-merge` do #390
prescreveu `approved_head a62d04e2…`; o orquestrador **transcreveu esse valor para o seu arquivo de dívidas** sem
conferir contra a definição do §C3.5, e o dev do bloco **executou instrução escrita**. A `main` já publicava
`fbda96b0…` (o #391 backfillou pela ata), então os dois lados **conflitavam no mesmo campo escalar** — e união não
resolve escalar em conflito. O **parecer do porteiro é documento histórico e não se edita**: a correção vive aqui, no
`Kpis/kpis-history.json`, no `Kpis/kpis-history.md`, no `status-geral.md`, no `log-execucao.md` e no comando do bloco.

**Divergência declarada no backfill do #391, em vez de escolhida em silêncio (§A2 + §C7.4-bis).** O mandato do
pré-merge e a dívida **D5** do porteiro do #391 prescreviam `approved_head 09dc4345951a35cb88daa4457226f64192dba87c`.
Medi (`gh pr view 391 --json headRefOid`) que esse é o **head do PR no merge**, **um commit acima** do objeto julgado —
`09dc4345` é *"docs(junta): ata do B-SAN3-B1, votos das 3 cadeiras e a emenda com os 2 ajustes"*, escrito **depois** de
a junta votar. Publicá-lo repetiria, **no mesmo PR que o conserta**, exatamente o defeito C1-A2. O porteiro do #391
deixou a escolha **aberta** e pediu a régua declarada; a régua está declarada e é esta. O head mergeado `09dc4345…`
**fica registrado** na nota da entrada do #391, para que nenhuma das duas informações se perca.

**Lição de método (a mesma classe que este PR existe para atacar).** A frase *"medidos por `gh pr view 390`"*, que
mergeou em três arquivos com o #391, credita a uma medição um valor que **a medição contradiz**. Número certo,
citação errada — e a citação aponta para o instrumento que devolveria o número **errado**. Antes de publicar
procedência, execute o comando citado e confira que ele devolve o número escrito.

---

## `REGISTRO-SAN3-00-APPROVED-HEAD-DUAS-VEZES` — o orquestrador errou a mesma régua duas vezes, e a segunda foi no PR que a conserta (§A2, 2026-09-21)

**O fato.** O `approved_head` é, por definição do §C3.5 e por precedente medido (#387), **o head que a JUNTA
aprovou** — não o head do PR no merge. Onde há pré-merge, os dois **divergem por construção**, e publicar o
segundo apaga a informação de *o que foi julgado*.

**A primeira vez.** Para o #390, o orquestrador transcreveu `a62d04e2` (head do PR no merge) do parecer do
porteiro para o arquivo de dívidas, sem conferir contra a definição. O valor correto é `fbda96b0`, que a ata
`J-B-SAN3-04a.md:5` nomeia. Achado **C1-A2** da junta deste bloco.

**A segunda vez, no mandato do pré-merge DESTE PR.** Ao escrever o backfill do #391, o orquestrador passou
`09dc4345` — de novo o **head do PR no merge**, um commit acima do objeto `3a0ea095` que a ata
`J-B-SAN3-B1.md:3` nomeia. **O desenvolvedor recusou o valor e declarou a divergência** em vez de obedecer;
publicou `3a0ea095` com a régua escrita, e registrou o head mergeado na nota. Se tivesse obedecido, o PR que
conserta o defeito o teria cometido de novo.

**Por que isto fica escrito.** Não é a régua que faltava — ela estava na definição e no precedente. O que
faltou foi **conferir o valor contra a régua** antes de mandá-lo adiante, duas vezes, sendo que a segunda
aconteceu **depois** de a primeira ter sido diagnosticada. Instrução que fica: **`approved_head` se lê da ata
do bloco**, nunca de `gh pr view` nem do head do ramo — e quem recebe um SHA num mandato **confere contra a
ata** antes de publicá-lo.

---

## `D-SEM-TETO-AUDITORIA-NO-3` — o teto de ciclos cai; no ciclo 3 audita-se a MÁQUINA (decisão do dono, 2026-09-27)

**O que o dono decidiu, nas palavras dele:** *"vamos remover a trava de dois ciclos; se rodar três ciclos e
encontrar mais erro, faremos uma auditoria na orquestração e na junta para garantir que está tudo normal e
continuaremos. Se está encontrando erro está tudo certo."* Fonte §A1.1.

**REVOGA `D-TETO-DOIS-CICLOS`** (2026-08-29), que revogara o teto de 5. Não há mais teto por contagem.

**O que muda.** Reprovação de junta deixa de parar o bloco. No lugar do teto entra um gatilho de natureza
diferente: **no ciclo 3 com achado `bloqueia`, audita-se a orquestração e a junta antes do ciclo 4** — a
máquina, não o bloco. Texto operante no §C7.4 item 4 do `CLAUDE.md` e no espelho do `AGENTS.md`.

**Por que a troca é uma melhora de desenho, e não um afrouxamento.** O teto por contagem pergunta *"o bloco
gastou o orçamento?"*. A pergunta útil é *"a máquina está achando defeito de verdade?"*. Foi o próprio
`B-GOV-MANDATO` que mostrou a diferença: nos dois ciclos, as juntas acharam defeitos **reais e medidos por
mutação** — a trava que só via bullets, o guard que testava uma réplica em vez do artefato, e o conserto do
`approved_head` que não tinha teste nenhum e cuja remoção fazia a ferramenta **voltar a inventar o valor**
com o guard verde. Parar ali por contagem descartaria uma máquina que estava funcionando.

**Contexto medido que o dono tinha na mão ao decidir.** `B-GOV-MANDATO` ciclo 1 REPROVADO 2×1, ciclo 2
REPROVADO 2×1. O ciclo 2 **fechou** o defeito central do ciclo 1 (0 de 51 casos sobrevivem ao artefato
apagado, contra 4 de 6), fechou a pendência do basename **duas vezes com amostras independentes**, e publicou
a primeira medição de cobertura que este artefato já teve: **87%**, sobre 195 pontos enumerados da fonte.
Os bloqueantes novos são de uma classe nomeada: **o remédio nasceu com a doença** — a checagem 7, escrita no
ciclo 2 para fechar o ciclo 1, é literalmente *"bullet rejeita, tabela passa"*.

**O que NÃO muda.** §C7.4-bis (quem acha ≠ quem planeja ≠ quem desenvolve) · identidade nova nas cadeiras que
votaram · inspetor de terreno fail-closed antes de cada junta · quórum por risco (§C7.1-ter(b)) · junta com
ata registrada · CI verde · KPI por PR com execução real · limpeza §C5 · porteiro pós-merge · e as **paradas
imediatas irredutíveis** do §C7.5 (migração destrutiva, exposição de segredo, ação irreversível em produção).

**Risco assumido e sua mitigação, declarados.** Sem teto por contagem, um bloco que não converge pode consumir
indefinidamente — e a resposta do §C7.4 à reprovação é **escalar**, o que torna cada ciclo mais caro. A
mitigação não é um teto disfarçado: é o orquestrador **relatar, a cada ciclo, se a classe de defeito se
repetiu sem informação nova**. Classe repetida sem informação nova é o sinal de não-convergência, e é isso
que a auditoria do ciclo 3 existe para examinar.

**Blocos em voo.** O `B-GOV-MANDATO`, que havia parado no teto revogado, **retoma no ciclo 3** sob esta
decisão. Como o ciclo 3 é exatamente o do gatilho, se ele produzir achado `bloqueia` a auditoria da máquina é
obrigatória antes do ciclo 4.

**Emenda de 2026-09-28 — o que entrou além do texto de 27/09, e por quê (§A2: nada em silêncio).** Quem
escreve: `dev-semteto-emenda`, desenvolvedor da emenda do #394, identidade nova. O orquestrador escreveu o texto
de 27/09 e **não emenda o próprio texto** (§C7.4-bis); o `planejador-mestre` do bloco mediu que ele estava
incompleto (`docs/revisoes/SAN3/B-GOV-SEM-TETO-plano.md` §3–§5 e §7), e esta emenda implementa aquele plano.
**Nada abaixo muda o que o dono decidiu.** O que remove regra é consistência; o que acrescenta está numerado
na sequência das T-01…T-20 do plano (§2), para a cadeira C1 julgar uma a uma contra as palavras do dono.

*Regras vivas que contradiziam a decisão — classe (a) do plano §3.3, nos dois contratos quando é contrato:*
- **V-01** §C7.7: saiu *"e o teto de dois ciclos"* da lista do que o protocolo resiliente não muda. Só deleção.
- **V-02** cauda do item 4 (*"Por quê, medido … com dois conjuntos de achados na mesa, não cinco"*): saiu
  inteira. Era a justificativa da decisão **revogada**; cada fato dela já está nesta casa, na entrada
  `D-TETO-DOIS-CICLOS` acima (B-O6R-01 em 3 ciclos, B-O6R-02 no ciclo 5 com 16 identidades, 24% dos ciclos,
  escalar reduz a chance de aprovar, o SAN2-1 que reintroduziu defeito, *"dois conjuntos de achados, não
  cinco"*). Só deleção; nada se perde.
- **V-03** §C7.1-bis: o insumo *"parecer do crítico + PD nos ciclos ≥3"* era do protocolo do teto de 5, que a
  regra nova reativaria sem prescrever. Virou *"do ciclo 4 em diante, o parecer da auditoria da máquina do §C7.4
  e, se ela achou a máquina defeituosa, o registro do conserto"* — é a T-21 abaixo.
- **V-04** `inspetor-de-terreno-da-junta`, **só o item 2.2** (+ espelho `.agents/`, regenerado por
  `sync-agent-agents.mjs`): a mesma troca, por **exceção escrita** do plano §3.3(a) — era o único remanescente
  que bloquearia **por construção** a junta 3 do #393. Diff de 1 hunk; os demais itens do corpo intactos.
- **V-05** `.agents/agents/README.md` passo 5 e l.122/126: o lado Codex repete o item 4 (sem teto; auditoria no
  ciclo 3; a fábrica cria especialistas a cada ciclo). **V-06** `PROTOCOLO-JUNTA-RESILIENTE.md` l.6: só deleção,
  a mesma de V-01.

*Elaborações NOVAS desta emenda — continuam a numeração do plano; nenhuma é palavra do dono:*
- **T-21** `[acrésc]` **A trava e a convocação** — adotada a opção §4.2(ii) do plano, declarada aqui como
  **mecanismo do transcritor**: o inspetor, no item 2.2 e no §C7.1-bis, não libera junta de ciclo 4 ou seguinte
  sem o parecer da auditoria; *"O orquestrador a convoca"*. Mede-se contra W3 (*"faremos uma auditoria"*) e o
  *"OBRIGATÓRIA"* da T-06. **Efeito, dito para não ser descoberto:** o gate é o último ponto em que a ausência é
  detectável por máquina — ele trava a **junta** do ciclo 4, não o planejamento dele; a regra continua sendo
  *"antes de abrir o ciclo 4"*. Fecha M-01 e M-08.
- **T-22** `[acrésc]` **O registro e a forma do veredito** — o parecer vai para
  `omega/reprovacoes/R-<entrega>-ciclo3-auditoria.md` (o registro `R-*` que já existe), com o comando executado
  em cada pergunta e o veredito **máquina sã** ou **máquina defeituosa** (as duas palavras que o texto de 27/09
  já usava). Quem decide o veredito é quem conduz; quórum de uma identidade, como o texto já dizia. Fecha M-03.
- **T-23** `[interp]` **A pergunta (d) reescrita** — *"passou no pré-voo?"* virou *"foi conferido antes do
  voto?"*. O "pré-voo" só existe no #393 (`scripts/mandato-preflight.sh`, ausente da `main`); a propriedade não
  depende da ferramenta, e quando o pré-voo por máquina estiver na `main` ele passa a ser a forma de conferir
  sem reescrever o contrato (plano §4.1). A T-09 continua sendo julgada como elaboração. Fecha M-07.
- **T-24** `[interp]` **O disparo, sem ambiguidade** — *"Conta o `bloqueia` que reprova o ciclo 3 — o
  `pre-existente` não reprova (§C7.1-ter(a)) nem abre ciclo 4 —, e a auditoria é a do ciclo 3: o parecer dela
  serve aos ciclos seguintes."* Não é regra nova: é o que *"no ciclo 3 … antes de abrir o ciclo 4"* já implicava
  somado ao §C7.1-ter(a), dito por extenso. Mede-se contra W2 (*"se rodar três ciclos e encontrar mais erro"*).
  **Efeito:** reprovação sem achado `bloqueia` (ex.: *"não consigo medir"*) abre o ciclo 4 e, pelo gate, também
  exige a auditoria. Se o dono quer nova auditoria mais adiante, isso **não** está decidido aqui — é M-05, aberta.
  Fecha M-10.
- **T-25** `[acrésc]` **O conserto da máquina** — *"Quem auditou não conserta (§C7.4-bis); o conserto fica
  registrado no mesmo arquivo do parecer, e sem esse registro o inspetor também não libera o ciclo 4."* Dá
  executor e lugar ao *"conserta-se a máquina primeiro"* da T-11, com maquinaria que já existe. **Não** diz quem
  atesta que o conserto consertou nem quanto a espera pode durar — isso fica em M-04, aberta. Fecha M-04 em parte.

*As dez peças do plano §4:* **M-01** T-21 · **M-02** aberta · **M-03** T-22 · **M-04** parte T-25, resto aberto ·
**M-05** aberta (pergunta ao dono) · **M-06** aberta · **M-07** T-23 · **M-08** V-03/V-04 · **M-09** aberta ·
**M-10** T-24. As abertas estão **nomeadas com dono** em `pendencias.md` →
`P-GOV-AUDITORIA-MAQUINA-PECAS-ABERTAS`.

*Fora deste bloco, com dono — classe (b) do plano §3.3:* V-07 `validador-mestre:100`, V-08
`critico-adversarial:3,6`, V-09 `avaliador-mapas:17`, V-10 `agente-fabrica:8` e V-11 `EXECUTION_MODEL.md:273–278`,
pré-existentes por data (2026-07-08 a 2026-08-15), sem cadeira na junta 3 do #393 →
`P-GOV-CICLOS-CORPOS-ORFAOS`.

*KPI (§C3):* `blocks_completed` 167 → 168, recontado da `origin/main` (`fc3363e3`); métricas de teste carregadas
com nota (§C3.3); `mvp_*` intocados; e o backfill §C3.5 do #392 pago (`merge_commit fc3363e3…`, `approved_head
7822deaf…` lido da ata `J-B-SAN3-00.md:3`, não de `gh pr view`).

## D-DURABILIDADE-BRANCHES-LOCAIS (decisão do dono, 2026-08-29) — o que só existe num disco não conta como entregue

**Contexto.** A sessão de 28–29/08 começou porque a máquina foi **desligada sem aviso** no meio de uma
rodada. O levantamento pós-desligamento mediu, e o `porteiro-pos-merge` do #360 confirmou por execução
(`git rev-list --count`, `git ls-remote`), que **82 commits viviam em três branches locais sem upstream** e
que uma edição de três dias atrás nunca fora commitada:

| O que | Tamanho | Estado antes |
|---|---|---|
| `feat/o6r-b02-financial-uow` | **35 commits** | sem upstream, 0 refs no origin — **é o insumo do ciclo 5 do financeiro** |
| `docs/governanca-porteiro-pre-merge-sol` | **46 commits** | idem |
| `chore/ressalvas-porteiro-357` | 1 commit | idem |
| `scripts/porteiro-pre-merge.mjs` no worktree `gov-descuido` | +26/−6 | **não commitado**, vivo só no disco desde 26/08 |

**Decisão.** O dono ordenou **pushar as três branches** e **commitar a edição na própria branch**. As três
ganharam upstream; a edição virou `497d360` em `docs/governanca-porteiro-pre-merge-sol`. Medição pós-ordem:
`git rev-list --count origin/<b>..<b>` = **0 nas quatro branches** — nada mais existe apenas neste disco.

**O que isto NÃO é.** Não abre PR, não move a `main`, não muda uma linha de produto. É **durabilidade da
prova e do insumo**, exatamente como o porteiro do #359 fez com a `demo/investidor` em 28/08 e pelo mesmo
motivo. Reversível por `git push --delete`.

**Por que virou decisão, e não rotina silenciosa.** O `porteiro-pos-merge` do #360 elevou isto a **primeiro
ato do ciclo 5** (achado B do parecer), com um argumento que o registro deve preservar: *"obter a ordem de
push — ou o registro da recusa — **antes** de gastar a junta ampliada sobre um insumo que um disco pode
apagar"*. O ciclo 5 é o **teto do §C7.4**: se aquela junta reprovar, não há ciclo 6. Montar a junta mais cara
do protocolo sobre 35 commits que existiam em cópia única seria apostar o teto num disco.

**Regra que fica.** Branch de bloco em curso **ganha upstream assim que tiver commit que doa perder** — não
se espera o PR. O push é barato e reversível; a perda não é.

> **Portada para a `main` em 2026-09-30, por decisão do dono** ("regra viva: portar para a main"). O texto
> abaixo é o **verbatim** da definição que vivia só no ramo `demo/investidor` (`d1fab3bc`, 2026-08-29) — nenhuma
> palavra alterada. Fecha a `P-GOV-D-DURABILIDADE-FORA-DA-MAIN`. A comparação arquivo a arquivo dos 49 commits
> do ramo (30/09) mediu que esta é a **única** regra viva dele ausente da `main`
> (`agent-orchestration/docs/conhecimento-de-terreno.md` §4).


## D-DEMO-UX-NUVEM (decisão do dono, 2026-09-30) — o produto de demo/UX do `demo/investidor` vai para a nuvem, e o que toca trabalho fica em pasta separada

**Palavras do dono:** "o Produto (demo + UX) por padrao manda tudo pra nuvem arquivos que pode que tocar em
trabalho fica na nuvem tambem mas em pasta separada com seu comportamento e previsão no papel".

**Contexto medido (30/09).** O ramo `demo/investidor` tem 49 commits fora da `main` (23–29/08). Arquivo a arquivo,
**275 arquivos de produto** (demo para investidor e acabamento de UX: seeds da demo, vídeos de fluxo, painel de
pátios, tabela de preços, clique-na-linha, consistência visual, dossiê do veículo, fidelidade do app de campo)
não estão na `main`. Cruzados por script com os PRs em voo (#388, #389, #393) e com os caminhos que cada bloco do
`PLANO_SAN3` §5 declara: **156 não tocam nada em curso nem planejado; 119 tocam**.

**Decisão.**
1. **Por padrão, tudo vai para a nuvem** (sessões em claude.ai/code): plano, crítico e desenvolvimento, **por
   tema**, cada tema como bloco com plano, crítico, junta e porteiro — nunca merge direto do `demo/investidor`.
2. **O que toca trabalho em curso ou planejado também vai para a nuvem, mas em pasta separada**
   (`docs/revisoes/DEMO-UX/trilha-em-espera/`), com o **comportamento** de cada tema e a **previsão** de entrada
   escritos — o bloco que o destrava e a ordem. Não mergeia antes do bloco que o destrava.
3. A trilha livre fica em `docs/revisoes/DEMO-UX/trilha-livre/`. O manifesto arquivo a arquivo
   (`docs/revisoes/DEMO-UX/manifesto.tsv`) é gerado por script (`gerar-manifesto.py`, na mesma pasta), nunca
   escrito à mão.
4. O merge continua **só pela sessão local** do orquestrador, depois de junta e CI (um orquestrador só).

**O que isto NÃO autoriza.** Não traz nenhum arquivo do `demo/investidor` para a `main` por si; não passa por
cima da ordem do dono (perda de dado → multi-tenant → segurança → dinheiro → confiabilidade → contratos →
fluxos de venda → acabamento → documentação); não permite à nuvem mergear.

## D-MANDATO-FORMA (decisão do dono, 2026-09-30) — o mandato que lança um agente é um documento de campos declarados

**Palavras do dono:** `"1=a"` — resposta à pergunta da §8.8 de `agent-orchestration/omega/reprovacoes/R-B-GOV-MANDATO-ciclo3-auditoria.md`,
transcrita pelo orquestrador.

**Decisão.** O mandato de lançamento de um agente (cadeira, dev, gate, planejador, auditor) é um **documento de campos
declarados** — a forma **(A)** da §8.8: duas seções, `## MEDIDO` (toda afirmação com `medido por: <comando>` e a saída em
cerca) e `## HIPOTESE` (toda afirmação com o comando que a derruba); a instrução ("julgue X") vira hipótese com o comando
que a derrubaria; a prosa narrativa que não é afirmação nem hipótese **sai** do mandato. O pré-voo do `B-GOV-MANDATO`
(`scripts/mandato-preflight.sh`) é o instrumento inteiro — nenhuma ferramenta nova.

**O que isto fixa (do conserto da máquina, §8.3, válido nas duas respostas e agora na forma A):** o mandato existe como
**arquivo versionado antes do lançamento** (`omega/juntas/votos/<bloco>-ciclo<N>/00-mandatos/<papel>.md`), passa pelo
instrumento **no head do lançamento** com o veredito gravado (`ec`, head, blob, UTC), o agente declara `mandato_md5`, e o
inspetor **re-executa** o instrumento no head do objeto — veredito gravado é insumo, não fato.

**Consequência imediata:** os mandatos do ciclo 4 do `B-GOV-MANDATO` deixam de ser "forma provisória" e saem na forma A em
definitivo; o passo 5 da §8.6 fica como está. Fecha `P-GOV-MANDATO-FORMA`.

**O que NÃO decide:** não muda o contrato (`CLAUDE.md`) por si — o corpo do inspetor (item 2.4) e a frase na ata (§C7.1) são
peças do `B-GOV-CICLOS-RESIDUAIS`/`B-GOV-MAQUINA-PRE-JUNTA` (`P-GOV-MAQUINA-393-D-M2-MANDATO-ARTEFATO`).

## D-PAUSA-GRAVA-E-PARA (decisão do dono, 2026-10-01) — sob ordem de pausa, o agente grava o estado e para sozinho

**Palavras do dono (verbatim):** `"documente, quando eu mandar uma ordem de pausa, o agente grava o estado e para sozinho.
publique nos documentos e deixe isso como padrão"`. A ordem que a motivou, minutos antes: `"pause tudo, o limite esta perto
do teto, nao use mais tokens ate os limites serem resetados, assim eu planejo nao perde contexto e retorno rapido quando a
seção estiver ok"`.

**Decisão.** Ordem de pausa do dono é **corte limpo, não morte**. Todo agente vivo, ao recebê-la (repassada pelo
orquestrador em 1 linha, `PAUSA`), termina o comando em curso, grava `## PAUSA <hora UTC>` no seu arquivo de evidência
(head medido · feito, com comando e saída · falta · próximo comando exato · arquivos meio-escritos nomeados) e **para
sozinho**, com mensagem final de 1 linha apontando o arquivo. Não inicia item novo. O orquestrador dá o tempo de gravar,
só então para quem não respondeu, para os vigias, declara quais jobs locais sem modelo ficam vivos (rodada de mutação, CI)
e registra o roteiro de retomada antes de encerrar o turno. A retomada é pela **mesma identidade, do mesmo mandato**, com
a seção `## PAUSA` como roteiro (P3), medindo o que ficou meio-escrito antes de confiar.

**Onde vive.** Norma **P7** do protocolo de junta resiliente — `CLAUDE.md` §C7.7, espelhada byte a byte em `AGENTS.md`
(regra de espelhamento), fonte longa em `agent-orchestration/omega/juntas/PROTOCOLO-JUNTA-RESILIENTE.md`; o modelo de
mandato colado no disparo de cada agente ganha a linha `[P7]`; lição em `agent-orchestration/docs/conhecimento-de-terreno.md`
§2.2.

**Por quê (medido).** Em 01/10/2026 06:4x, sob a ordem de pausa, o orquestrador **matou** o Dev-T4 do ciclo 4 do
`B-GOV-MANDATO` (`TaskStop`) no meio de uma conversão LF→CRLF de `tests/mandato-preflight.test.ts`: parcial possivelmente
inconsistente, ~20–40 min de redo. A pausa estava certa (as fases caras — E4 de 5–6 h e a junta — ainda viriam); o corte
é que foi sujo. A ordem de pausa **autoriza o gasto mínimo de gravar** — um comando — porque é mais barato que o redo.

**O que NÃO decide.** Não altera P1–P6 (quando a pausa não chega — 429, queda, suspensão do PC — é a evidência incremental
que salva); não para job local sem modelo; não dispensa a junta do PR que publica esta decisão (§C7.1).

**Emenda de 2026-10-01 — o que entrou além do texto do orquestrador, e por quê (§A2: nada em silêncio).** Quem
escreve: `dev-pausa-emenda`, desenvolvedor da emenda do #397, identidade nova (Opus 5.5). O orquestrador escreveu o
texto acima e **não emenda o próprio texto** (§C7.4-bis); o `planejador-mestre` do bloco mediu sete achados dentro do
bloco (`docs/revisoes/SAN3/B-GOV-PAUSA-plano.md` §5: S-01, S-02, S-03, S-04, S-05, S-07, S-11), e esta emenda
implementa a **propriedade** de cada um, sem julgar se o achado procede. **Toda frase abaixo é elaboração do
desenvolvedor da emenda, não palavra do dono** — as palavras do dono continuam sendo só as duas citações verbatim do
início desta entrada. A numeração continua a das elaborações T-01…T-17 do plano (§3), para a cadeira C1 julgar uma
a uma.

- **T-18** (S-01) `[consist]` A abertura do item 7 do §C7 dizia *"P1–P6, inline"* e *"as seis normas abaixo"* — com
  a P7 são sete. Passa a dizer *"P1–P7"* e *"as sete normas"*, e o cabeçalho do item cita as duas decisões
  (`D-JUNTA-RESILIENTE`, `D-PAUSA-GRAVA-E-PARA`). `CLAUDE.md` e `AGENTS.md`, mesmo commit, hunks idênticos.
- **T-19** (S-02) `[consist]` O escopo declarado do protocolo — item 7 nos dois contratos e cabeçalho do
  `PROTOCOLO-JUNTA-RESILIENTE.md` — dizia *"toda junta, inspeção de terreno e porteiro"* e que o protocolo muda
  *"como o trabalho sobrevive à morte de quem o fez"*; a P7 alcança *"cada agente vivo"* e diz *"não é morte"*.
  Passa a dizer que a P7 alcança, além deles, **todo agente vivo — dev, planejador, fábrica — e o orquestrador**, que
  a origem medida das 14 quedas é a de **P1–P6**, e que o protocolo cobre a morte (P1–P6) **e a pausa ordenada pelo
  dono** (P7, que não é morte).
- **T-20** (S-03) `[espelho]` O lado Codex (`.agents/agents/README.md`, bloco *"Resiliência de junta"*) passa a
  *"P1–P7"* e descreve o mesmo comportamento da P7, inclusive o destino de quem não tem arquivo de evidência e a
  frase *"Pausa não é morte nem parada"*.
- **T-21** (S-04) `[acrésc]` **Destino da seção `## PAUSA` para cada sujeito.** O texto dizia *"no seu arquivo de
  evidência"*, que dev, planejador e fábrica não têm. Passa a dizer: o `<cadeira>-evidencia.md` do P1 (jurado,
  inspetor e porteiro, que já o têm por P1); quem não tem um usa **o arquivo de saída que o seu mandato nomeia** (o
  plano, o relatório — os mandatos versionados em `votos/<BLOCO>/00-mandatos/` já o fazem: o do planejador do #397
  diz "no plano", o deste dev diz "no relatório"); e, se o mandato não nomear nenhum, **o orquestrador nomeia um no
  disparo**. Mínimo: nenhum artefato novo; o modelo de mandato (linha `[P7]`, escrita para cadeira) fica intacto.
- **T-22** (S-05) `[acrésc]` **Destino do roteiro de retomada.** O texto mandava registrá-lo *"no custo/trilha"* (e
  *"no arquivo de custo/trilha"* na fonte), artefato que não existe na ref (`git grep -i 'custo/trilha'` só achava
  os cinco arquivos deste PR). Passa a ser **uma seção `## PAUSA <hora UTC>` de
  `agent-orchestration/docs/status-geral.md`** — arquivo que existe e que o §A4 item 1 manda ler **antes de cada
  bloco**, logo o lugar onde a sessão que retoma o encontra sem regra nova de leitura. O conteúdo do roteiro não foi
  desenhado aqui.
- **T-23** (S-07) `[consist]` A lista de jobs locais sem modelo passa a ser a da fonte (`rodada de mutação, CI,
  cluster descartável`, `PROTOCOLO-JUNTA-RESILIENTE.md`, que *"em divergência, vale"*) nos dois contratos (diziam
  `rodada de mutação, CI`) e no `conhecimento-de-terreno.md` (dizia `E4, CI` — `E4` é nome de fase do #393, não
  categoria).
- **T-24** (S-11) `[consist]`+`[acrésc]` *"pare"* sai dos exemplos de ordem de pausa (contratos e fonte): não está
  em nenhuma das duas ordens do dono e é o verbo de **parada** no §C7.5 e no §C7.6-bis (*"PARA."*). Uma frase nova
  separa os dois: *"Também não é parada (§C7.5, §C7.6-bis), que nasce de regra e devolve a decisão ao dono: a pausa
  nasce da ordem do dono e se retoma."* O *"para sozinho"* do texto e o *"pare sozinho"* da linha `[P7]` ficam: são
  o verbo do dono (W3).

**O parágrafo *Decisão.* acima fica como o orquestrador o transcreveu** — é registro, e §A2 não apaga em silêncio.
Onde ele difere do texto vivo (*"no seu arquivo de evidência"* sem destino para quem não tem um; a lista
`(rodada de mutação, CI)`), **vale o texto vivo**: `CLAUDE.md` §C7.7, o espelho `AGENTS.md` e a fonte
`PROTOCOLO-JUNTA-RESILIENTE.md`.

**KPI.** O commit `3b00cae9` dizia *"`Kpis/*` intocados: registro sem bloco, precedente #396"*. O plano (§6) mediu
o precedente de mesma natureza — o #394 mudou o contrato, tem ID de bloco e junta, e contou bloco; o #396 não tem
nenhuma das três. Esta emenda segue o plano: o bloco atualiza `Kpis/*` no próprio PR (§C3.1), com as trilhas de
teste carregadas (§C3.3) e `blocks_completed` recontado contra a `origin/main` no instante do commit.

**Pendências nomeadas pelo plano (§7 E2c), abertas por esta emenda com dono:** `P-GOV-OBITUARIO-SEMTETO`
(pré-existente) e `P-GOV-PAUSA-ESCADA-C76BIS` (nota S-10) — em `controle/pendencias.md`, índice pelo gerador.

## Decisões do dono de 2026-10-03 e 2026-10-04 — modelos, Codex e nuvem (transcritas pelo orquestrador)

Fonte §A1.1 (decisão do dono), registradas aqui pelo orquestrador; a citação é literal, o resto é transcrição.

- **D-FABLE-SO-DINHEIRO (2026-10-03, manhã)** — *"Fable agora só em blocos que toque em dinheiro até segunda ordem"*.
  **Substituída** pela D-FABLE-ASTRA-SUSPENSOS abaixo.
- **D-NUVEM-ENCERRADA (2026-10-03 ~15:02Z)** — o restante do dev do B-SAN3-05 saiu da nuvem e foi feito na máquina local,
  sobre o mesmo plano v3, sem corte (o classificador de segurança da nuvem bloqueou três vezes a escrita da suíte
  `tests/san3-05-runtime-role-guard-db.test.ts`). Registro na seção "ENCERRAMENTO DA NUVEM" do `DEV-relatorio.md` do bloco
  (`6edf21ee`). Nenhuma sessão de nuvem com trabalho pendente.
- **D-CODEX-HABILITADO (2026-10-03 ~16:25Z)** — *"vamos usar o codex pra ajudar, ele está habilitado para ajudar nesse
  projeto"*; depois *"pode rodar o codex"* e *"quero ver o codex sendo executado"*. O orquestrador (Claude Code) roda o
  Codex por `codex exec` em janela visível, um papel por sessão, com os corpos do espelho `.agents/agents/`.
- **D-CODEX-PADRAO-SOL (2026-10-03 ~17:25Z)** — *"o padrão é o 'sol' — restrinja o astra a demandas com dinheiro como o
  claude"*; *"o sol é o 5.6"*. Modelo padrão do Codex: `gpt-5.6-sol`.
- **D-FABLE-ASTRA-SUSPENSOS (2026-10-03 ~22:25Z)** — *"uso de fable e astra suspenso até o reset semanal"*; *"trabalhos
  pesados com codex"*; *"restrinja o uso do astra com bloqueios igual ao fable"*. Até o reset semanal, nenhum papel roda em
  Fable nem em GPT-6 Astra; os lançadores do Codex do orquestrador recusam esses modelos. **Conflito registrado (§A2):** o
  §C7.6 manda o `planejador-mestre` rodar em Fable no retorno ao planejador depois de correção; a decisão do dono, fonte
  §A1.1, prevalece enquanto vigorar, e cada planejador declara a substituição.
- **D-CLAUDE-OPUS-UMA-POR-VEZ (2026-10-04 ~09:15Z)** — *"usar mais o Claude, com Opus, nas janelas em que o Codex está
  parado, com cautela, não usar tarefas paralelas, fazer uma a uma para evitar que o limite acabe e nós fiquemos ociosos"*.
  Com o Codex no limite de uso, um subagente Claude (Opus) por vez; com o Codex de volta, o pesado volta para ele (no
  máximo 2 sessões).
- **Pendente do dono (não é decisão):** `D-MANDATO-FORMA-2` — seguir consertando o linter de prosa (1) ou trocar o mandato
  por campos tipados (2), posta pela §16.5 do plano do B-GOV-MANDATO depois de 4 ciclos com a mesma classe de defeito; e a
  referência do cabeçalho da lista de OS (`P-SAN3-01B-CABECALHO-OS-DIVERGE-DA-REFERENCIA`), mostrada ao dono em 2026-10-04
  com o PNG de `screen-refs/`, sem resposta até este registro.

## D-GOV-PROPORCIONAL (2026-10-04) — junta proporcional, teto de 2 ciclos, menos burocracia, Traccar depois de sanar o que está em andamento e KPI congelado

**Decisão do dono (fonte §A1.1), literal:** *"me diz como saio desse buraco onde estou a mais de um mes, rodo uma junta
para fazer um bloco e passo uma semana rodando uma, duas, tres e varias vezes. preciso sair desse loop e continuar
fazendo meu sistema, quero implantar o traccar"*; sobre a proposta do orquestrador (quatro decisões), *"aprovo 1, 2, 3 e
4 kpi congelado tambem"*.

**Transcrição** (texto normativo no §C7 item 8 do `CLAUDE.md`, espelhado no `AGENTS.md`): (1) junta completa só para
dinheiro, segurança, permissão ou perda de dado; o resto mergeia com um revisor independente e CI verde; (2) teto de 2
ciclos — do ciclo 3 em diante só defeito de produto grave bloqueia, o resto vira pendência com dono; (3) mandato forma A
só para inspetor e cadeiras, registro semanal, porteiro só depois de merge de produto, `B-GOV-MANDATO` (#393) congelado;
(4) trilha do Traccar aberta depois de sanar o que está em andamento (ajuste do dono: *"sanar tudo antes de começar o
traccar"*; perguntado o alcance, *"o que está em andamento"* — os PRs em voo resolvidos, o registro em dia e o disco limpo,
sem esperar os demais bloqueantes do gate), com junta de segurança em todo bloco de ingestão e o `B-SAN3-05` como
pré-requisito de produção; (5) KPI congelado até segunda ordem.

**O que esta decisão revoga ou suspende, por nome:** `D-SEM-TETO-AUDITORIA-NO-3` (o teto volta, com o freio da regra 2; a
auditoria do ciclo 3 deixa de ser obrigatória); `D-KPI-PER-PR` (suspensa enquanto o KPI estiver congelado); a parte de
`D-MANDATO-FORMA` que exigia forma A para todo papel; a regra "o Traccar não começa antes do gate" do `PLANO_SAN3` (§11);
e a exigência de porteiro para PR de registro.

## Decisões do dono de 2026-10-08 — cabeçalho da lista de OS, #393, modelos e Codex (transcritas pelo orquestrador)

- **D-OS-CABECALHO-PADRONIZADO (2026-10-08)** — o dono viu, lado a lado, o PNG de `screen-refs/web/ordens-servico.png`,
  o protótipo antigo (`ERP Web.dc.html`, `sc_workOrders`), o design padronizado (`ERP Web - Telas Padronizadas.dc.html`,
  `sc_os`) e o app, com a análise do agente de frontend (opções A: voltar ao PNG; B: manter o padronizado; C: B mais
  Filtrar e Exportar funcionando de verdade). Decisão literal: *"faça o C"*. Consequências:
  (1) para as 5 telas padronizadas (Dashboard, Ordens de Serviço, Usuários, Auditoria, Pátios) a referência visual é o
  design padronizado (`docs/juntas/J-TELAS-PADRONIZADAS.md`), não os PNGs `dashboard-operacional.png`,
  `ordens-servico.png`, `usuarios.png` e `auditoria-organizacao.png` (não há PNG de Pátios); a divergência entre eles não
  é mais achado de fidelidade (§11); fecha `P-SAN3-01B-CABECALHO-OS-DIVERGE-DA-REFERENCIA`;
  (2) abre o bloco `B-OS-FILTRAR-EXPORTAR`: Filtrar (Prioridade e Período; Técnico quando `P-WO-LIST-TECH-NAME` fechar)
  e Exportar (CSV da lista que a pessoa vê, com os filtros aplicados, reaproveitando `frontend/src/lib/csv.ts`) no
  cabeçalho da lista de OS — nunca botão morto. Pela `D-GOV-PROPORCIONAL` regra (1): tela sem regra de negócio nova →
  um revisor independente e CI verde.
  **Premissa do orquestrador, a confirmar pelo dono (não é decisão dele):** a exportação usa a permissão de leitura que
  já abre a lista (`work_orders:read`) e leva só o que a tela mostra (§2.8: sem ids internos nem dado de organização);
  o `RBAC_MATRIX.md` não tem permissão de exportação. Se o dono preferir uma permissão própria, o bloco passa a mexer em
  permissão e vira junta completa.
  Também literal: *"anotar no índice das referências visuais que esses PNGs antigos foram substituídos pelo design
  padronizado"* — feito em `docs/claude-code-handoff/screen-refs/README.md` e no §11 do `CLAUDE.md`/`AGENTS.md`.
- **D-393-ESTACIONADO (2026-10-08)** — *"1-estacionar"*: o `B-GOV-MANDATO` (PR #393) fica em rascunho, sem novos ciclos de
  junta (`D-GOV-PROPORCIONAL` regra 3). As ferramentas do ramo (pré-voo, `mandato-refs`) continuam usáveis localmente.
  `D-MANDATO-FORMA-2` (linter de prosa × campos tipados) perde o objeto enquanto o bloco estiver estacionado.
- **D-FABLE-ASTRA-SO-DINHEIRO (2026-10-08)** — depois do reset semanal, *"3- so em dinheiro"*: o Fable (Claude) e o
  GPT-6 Astra (Codex) voltam, mas só em papel de bloco que toca dinheiro; todo o resto roda em Opus (Claude) ou
  `gpt-5.6-sol` (Codex), com a substituição declarada (§C7.6-bis). Substitui `D-FABLE-ASTRA-SUSPENSOS`. Os lançadores
  do Codex só aceitam Astra com a chave explícita de bloco de dinheiro.
- **D-CODEX-DISPONIVEL (2026-10-08)** — *"o codex esta disponivel, use-o quando achares necessário"*; e *"quero que vc
  comece orquestrando o codex, depois vc vai no bonde tambem. quero uma janela para cada execução do codex mostrando o
  desenvolvimento e checklists ao terminar cada bloco detalhando o que foi solicitado, o que foi feito e a analise dos
  proximos passos"*. Consequência: cada execução do Codex roda numa janela visível própria e termina com o checklist
  Solicitado · Feito · Não feito · Validação · Próximos passos, gravado no relatório da execução; o orquestrador
  relata o mesmo checklist ao dono ao fim de cada bloco. Continua o ritmo (uma sessão pesada do Codex por vez, no máximo
  duas; Claude uma tarefa por vez).

## Decisões do dono de 2026-10-08 (tarde) — rumo ao Traccar, papel do banco, #388/#389 e ritmo (transcritas pelo orquestrador)

- **D-ATO2-OPCAO-B (2026-10-08)** — perguntado quando trocar a conexão do app para o papel `erp_runtime` em produção (Ato 2
  do `B-SAN3-05`), com as opções A (esperar a suíte `-db` inteira sob o papel, `B-ARNES-2`), B (medir só as 5 tarefas
  automáticas que usam banco) e C (ligar logo, com vigia de 48 h), o dono decidiu: *"vamos de B · Testar só o que importa,
  tenho pressa, estou a dias dando volta, preciso fazer alguma entrega. a entrega que vejo é o traccar integrado e rodando,
  telas sem place holde, funcional. e so posso fazer isso quando esse bloco acabar"*. Consequência: antes do Ato 2 em
  produção, um bloco pequeno só de teste roda `notification-dispatch`, `notifications.scan-due`,
  `impound.reconcile-removals`, `impound.notify-due` e `charging.accrue-daily` sob o papel novo e sob o atual, mesmo seed,
  e exige o mesmo resultado; as outras 4 tarefas (`checklist-attachment-postprocess` e `audit-log-fanout` vazias,
  `field-ops-event-fanout` sem banco, `aws-cur.import-cost-file` em tabelas sem RLS) ficam dispensadas pela leitura do
  código. O bloco vem depois do merge do #405 e não bloqueia o Traccar (pendência `P-SAN3-05-ATO2-CINCO-TAREFAS`).
- **D-388-389-ESTACIONADOS (2026-10-08)** — escolha literal *"Estacionar os dois (Recomendado)"*: o #388 (`B-O6R-11`) e o
  #389 (`B-O6R-04a`) ficam em rascunho, sem novos ciclos, como o #393 (comentado nos dois PRs). Com isso a regra 4 da
  `D-GOV-PROPORCIONAL` (Traccar depois de sanar o que está em andamento) passa a depender só do #405 entre os PRs em voo.
- **D-TRACCAR-PLANO-APOS-405 (2026-10-08)** — escolha literal *"Não, esperar o #405"*: o plano da trilha do Traccar só
  começa depois do merge do #405.
- **D-CLAUDE-RITMO-08-10 (2026-10-08)** — *"manter um por enquanto, hoje a noite o limite volta ao normal ai vc pode dar de
  cacete pra terminar isso"* (um agente Claude por vez até o reset da noite; depois, mais de um) e *"rode o codex, uma
  janela por vez"*.
- **D-405-D4-NOME-DE-PAPEL (2026-10-08)** — na PARADA-D4-2 do dev do ciclo 2 do #405, escolha literal *"Nome de papel pode
  aparecer (Recomendado)"*: o nome de papel do banco é identidade, não credencial, e pode aparecer no log como valor de
  `session_user`, `current_user`, `escapes[].rolname` e na recusa `via:rolname`; host, porta, senha, banco e URL continuam
  proibidos. Ratifica a errata 1 do orquestrador; texto normativo nas erratas do D4 em `docs/revisoes/SAN3/B-SAN3-05-plano.md`.
  (Uma primeira tentativa do orquestrador de escrever a errata 2 sozinho foi barrada pelo classificador de permissões como
  afrouxamento de critério de segurança — por isso a decisão foi levada ao dono.)
- **D-MERGE-O-QUE-ESTA-FEITO (2026-10-08)** — *"pode mergear o que esta feito"*: mergeados o #400 (`026ff7b8`) e o #409
  (`fea93281`), cada um com o seu porteiro (`PORTEIRO-400.md`, `PORTEIRO-409.md`). A premissa de que exportar a lista de
  OS usa `work_orders:read` segue como premissa do orquestrador, sem veto do dono até este registro
  (`P-OS-EXPORTAR-PERMISSAO-PREMISSA`).
## Decisões de 2026-10-09 — plano do dia e a leitura da junta 3 do B-SAN3-05 (transcritas pelo orquestrador)

- **D-PLANO-DIA-2026-10-09** — o dono pediu o plano do dia em Fable (*"use o fable para fazer o plano de hoje"*, exceção
  explícita à `D-FABLE-ASTRA-SO-DINHEIRO`) e aprovou as nove decisões dele: *"aprovo os 9, comece agora"* (plano em
  `~/erp-pausa-2026-10-03/PLANO-DIA-2026-10-09.md`): ciclo 3 do #405 só com A2 (grave) + A3; C2-A1 e
  C3-c2-05 num PR só de testes depois do merge (revisor + CI); C3-c2-01 pendência; dev no Codex Sol; porteiro no Claude
  se o gasto semanal ficar ≤ 25 %; veredito do B-SAN3-06b na 2ª janela do Codex; plano do Traccar amanhã; limpeza
  profunda abaixo de 10 GB sem volumes alheios; cota acabou → pausar, nunca descer de Opus. Também: *"ok, deixa quieto
  o uso da api neste pc"* (créditos de API não usados neste PC).
- **Conflito registrado (§A2) e a leitura adotada na junta 3 do B-SAN3-05 — ressalvas R3 e R4 do inspetor:**
  - **R3, mutação cega:** o plano do ciclo 3 (C3.4) trata "mutação que nenhum teste pega" como "A2 aberto"; o contrato
    (CLAUDE.md §C7 item 8(2)) diz que do ciclo 3 em diante só defeito GRAVE de produto bloqueia. **Vale o contrato
    (§A1):** se a TRAVA REAL ou o MODO 6 deixam passar um escape medido (o papel lê/grava dado de outra organização
    sem a trava acusar), é A2 aberto → grave → bloqueia; se o produto recusa o escape mas um teste não acusa a
    mutação, é forma de teste → não grave → pendência com dono.
  - **R4, "não consigo medir = REPROVADO":** regra dos corpos das cadeiras, sem cláusula no contrato. **Leitura
    adotada:** um item não medido que possa esconder defeito grave (A2, B1, B2, B4, D1–D4) conta como reprovação
    (grave não descartado); um item não medido de matéria não grave vira pendência, não reprova.

- **D-405-PROIBIR-VIEWS (2026-10-09)** — a C1 da junta 3 do B-SAN3-05 reprovou com dois achados GRAVES novos na mesma via
  (`GRANT SELECT/UPDATE/INSERT (colunas)` numa view cuja cadeia tem dono que escapa: o papel de runtime lê e altera dados
  de outra organização sem a trava nem o MODO 6 acusarem) — a terceira forma da via `view`. Perguntado entre proibir
  qualquer view, mais uma rodada de precisão, ou completar a junta 3 antes, o dono escolheu literalmente *"Proibir
  qualquer view (Recomendado)"*: a trava recusa o boot (e o script recusa no MODO 6) se existir QUALQUER view ou
  matview cuja árvore alcance uma tabela com FORCE ROW LEVEL SECURITY, sem analisar dono nem privilégio. Hoje há 0
  views; nenhuma funcionalidade quebra. Ciclo 4 curto, só desse ponto; C2 e C3 da junta 3 não votam (a junta 3 fecha
  REPROVADA pela C1).

## Registro de 08–10/10/2026 — decisões do dono e fatos de orquestração (PR de registro de 10/10)

- **D-LINUX-CONGELADO (2026-10-08)** — o dono desistiu de mover a execução para o PC Ubuntu da sala (i5 7ª geração, 16 GB,
  SSD): *"vamos congelar o linux, é muito trabalho para pouco ganho"*. Reaberto em 10/10 só para a esteira da API, que foi
  congelada no mesmo dia (`D-API-ESTEIRA-CONGELADA`, abaixo).
- **D-API-FORA-DESTE-PC (2026-10-09)** — *"ok, deixa quieto o uso da api neste pc. vou usar no linuxmais tarde."* Causa
  medida antes da decisão: o `claude` lançado de dentro da sessão herdava as variáveis `CLAUDE_CODE_*` da sessão-mãe e
  usava a credencial dela — o `apiKeySource` do evento de início do stream veio `"none"` com a chave presente; com as
  `CLAUDE_CODE_*` removidas, veio `ANTHROPIC_API_KEY`. Não foi o login vencendo a chave. Enquanto isso não era sabido,
  trabalhadores que se julgavam na API consumiram a cota semanal da assinatura.
- **D-CLAUDE-2-PROCESSOS (2026-10-09)** — *"a partir de agora, o claude pode ter ate 2 procesos simutaneo consumindo
  tokens"*. O Codex segue com 1 sessão pesada por vez. Efeito declarado (ressalva do porteiro do #405): na junta 4 do
  B-SAN3-05, a C2 e a C3 rodaram em paralelo, contra o R2 do inspetor (uma por vez, por disco), com o disco medido antes
  (14 GB livres) e cada cadeira em worktree, cluster e rede próprios; a C2 mediu efeito nulo (nota C2c4-N5).
- **D-KPI-MARCO-2026-10-09** — *"atualize kpis"*: a consolidação por marco que a `D-GOV-PROPORCIONAL` (5) prevê, feita no
  PR #412 (revisor independente APROVADO, 3 notas). O KPI segue congelado para os PRs de bloco.
- **D-LIMPEZA-2026-10-09** — *"autorizo a limpeza, os "Precisa de decisão sua (não apago sem você)" pode apagar"*. Feito: 7 worktrees, 10
  ramos locais (9 preservados no GitHub; `chore/ci-probe` apagado de vez), 53 corpos de jurado soltos (todos versionados),
  o stash de 8 semanas, os caches de gradle e npm, o cache de build do Docker, 115 ramos remotos (109 mergeados + 6
  provados contidos na `main` por `git merge-tree`; a lista com os SHAs fica fora do repositório, em
  `erp-pausa-2026-10-03/RAMOS-REMOTOS-PARA-APAGAR.txt`) e `git gc --prune=now` (o stash e o `ci-probe` não têm mais volta).
  O classificador de segurança do Claude Code barrou a remoção de 2 containers e 18 volumes Docker (um par é do projeto
  pastrack) e a compactação do disco do Docker exige administrador: os comandos ficaram com o dono.
- **D-API-ESTEIRA-CONGELADA (2026-10-10)** — o dono propôs a API num *"papel pequeno que seja verificavel e retornavel,
  com um plano em fable"* e aprovou (*"vai"*); o classificador barrou a peça que roda o Claude sozinho com terminal livre
  ("criar agente inseguro"), e o dono congelou: *"ok, congele isso, rodo o agente em um script python pq os creditos que
  tenho nao eh pra claude"*. O kit nunca foi commitado; está arquivado fora do repositório
  (`erp-pausa-2026-10-03/esteira-api-CONGELADA-2026-10-10/`), com o plano parcial do PKT-001 (B-SAN3-05T) para um dev normal.
- **D-ORDEM-NOITE-2026-10-10** — antes de dormir, o dono aprovou (*"vai"*) a ordem: (1) fechar o #411; (2) fechar o #412;
  (3) registro em dia; (4) plano do Traccar no Codex, a crítica e os blocos de ingestão com junta completa de segurança;
  (5) destravar a produção — retomar o #389, depois `B-O6R-07c` e `B-O6R-03a`, e uma junta J-6R nova; (6) telas sem
  placeholder (`B-SAN3-06a`, `B-SAN3-12/24/25`); (7) Ato 2. O nome `B-SAN3-05-ATO2` para o bloco do Ato 2 é do
  orquestrador (dado às 03:43Z, depois do "vai"), não do dono.
- **Errata A-1 do revisor do #410** — em `D-ATO2-OPCAO-B` e em `P-SAN3-05-ATO2-CINCO-TAREFAS`, *"não bloqueia o Traccar"*
  é leitura do orquestrador, não fala do dono. Medida do porteiro do #405: depois de `a9fbe283`, o boot de produção recusa
  papel que escapa do RLS (`enforce` por padrão em produção), logo o Ato 2 bloqueia QUALQUER deploy de produção —
  inclusive a ingestão do Traccar —, e não bloqueia o plano (o porteiro liberou o plano). Que o desenvolvimento em dev
  também não dependa do Ato 2 é leitura do orquestrador: a trava só recusa o boot com `NODE_ENV=production`. O texto de
  08/10 fica como estava
  (append-only); a pendência foi atualizada com esta referência.

---

## `D-GUARDA-POR-PROPRIEDADE-BLOCO-TRANSVERSAL` — a classe se resolve uma vez (decisão do dono, 2026-09-20)

**Contexto.** Em 2026-09-20 **dois** blocos bateram no teto da `D-TETO-DOIS-CICLOS` **pela mesma causa**:
`B-O6R-11` (#388, app de campo) e `B-O6R-04a` (#389, estoque). Em ambos, o ciclo 2 fechou as instâncias que os
jurados do ciclo 1 nomearam, e em ambos a defesa continuou sendo **reconhecimento de forma** — lista de nomes,
catálogo de tipos de nó, regex sobre texto, piso de censo que é igualdade disfarçada — em vez de **propriedade
enunciada a partir do código**. No estoque, 10 de 26 mutações ficaram verdes com a mutação viva e três gravaram dado
errado (saldo 0 → −15; e o defeito de concorrência do ciclo 1 voltou inteiro, saldo −9 em 3 de 3 corridas, só por a
via ser escrita como propriedade em vez de método).

**Decisão do dono: bloco transversal + conserto imediato da bateria.** Recusada a repetição de um ciclo por bloco.

**O que a decisão faz.**

1. **A bateria não-determinista do `B-O6R-04a` é consertada já**, porque não é risco futuro: é defeito real e a
   classe **não antecede o bloco**. `npm test` deu 3057 · 3057 · 3058 em N=3, e as suítes de banco 52 · 51 · 52 — três
   falhas distintas em seis execuções, todas por relógio. Os três arquivos pré-existentes de dinheiro que usam a mesma
   espera têm **zero** `sleep` fixo (encontro de duas pontas, refém solto explicitamente); os dois deste bloco têm
   **12** e **7**. O CI roda os mesmos 288 arquivos, **sem retry e em runner mais fraco**, e **nunca rodou** neste head.
2. **A força do guarda sai dos blocos e vira UM bloco transversal:** a **norma escrita** de como se escreve um guarda
   neste repositório (propriedade gerada do código — AST do TypeScript, AST do Dart, catálogo do banco — e não lista,
   regex ou nome), mais o **mecanismo único** que a implementa, que o estoque e o app de campo **adotam**. A classe
   se fecha uma vez.
3. **O ciclo 3 do `B-O6R-11`** (`D-O6R-11-CICLO-3-POR-EXCECAO`) **continua**, e é onde o desenho está sendo forjado:
   lista de **permitidos** sobre um token de escrita único, em vez de lista de proibidos. O que sair dele, depois de
   sobreviver ao crítico, é a matéria-prima da norma.
4. **Nada do #389 entra na `main`** até a bateria estar determinista. O que a cadeira de banco provou continua de pé
   e não se reabre: o censo que respondia `0` com duplicatas agora aborta com o número e diz "censo cego" sob o papel
   da aplicação; as 6 vias travam antes da primeira leitura que decide; a contagem retoma sem aplicar unidade duas
   vezes, mesmo com a conexão morta no meio.

**O que a decisão NÃO muda.** O teto de dois ciclos segue valendo; esta é a segunda intervenção humana que ele
prescreve no mesmo dia, e ela trocou "mais um ciclo por bloco" por "fechar a classe". As cinco dívidas que o porteiro
do #390 nomeou continuam com o primeiro PR que mergear.

## Registro de 10/10/2026 (tarde) — modelos, formato do estado e as perguntas abertas

- **D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO (2026-10-10)** — o dono fixou o modelo de cada papel em quatro passos:
  - 13:31Z, perguntado sobre os papéis de topo em bloco de dinheiro: *"so o plano no topo, no fim do segundo fluxo entra a
    inteligencia mais alta pra auditar e ver se esta tudo certo."*
  - 13:35Z, explicando "fluxo": *"roda o fluxo 1 e nao ficou pronto, vai para o fluxo 2, se nao ficar pronto a
    inteligencia maior(fable/astra) entra no fluxo antes de começar o terceiro fluxo, audita e ver se esta tudo certo,
    planeja o plano para fechar o fluxo e entrega para fazer o fluxo 3, a terceira passada. isso é para evitar ficar em
    loop"*.
  - 13:44Z, generalizando: *"vamos refatorar o fluxo geral, numa reprovação de junta, EM TODA REPOVAÇÃO, o falbe/astra
    entra audita, faz o plano com detalhes para resolver a reprovação e o resto segue o fluxo, isso é pra dificultar o
    segundo loop em diante"*.
  - 15:41Z, como padrão: *"o modelo (\"topo só no plano e em toda reprovação de junta; resto no nível menor\") fica padrao
    para nosso projeto, pra agregados e nossos agentes internos"*.

  **A regra vigente:**
  - **Modelo de topo** (Fable no Claude, GPT-6 Astra no Codex): (1) o plano inicial do bloco; (2) EM TODA reprovação de
    junta, a auditoria (os achados são defeitos reais do produto ou artefato do processo?) e o plano detalhado de
    resolução, com identidade nova — quem achou não planeja (§C7.4-bis).
  - **Nível menor** (Opus no Claude, GPT-5.6 Sol no Codex), sempre DECLARADO no artefato: dev, crítico, inspetor,
    cadeiras da junta, fábrica e porteiro.
  - Devolução de CRÍTICO não aciona o topo; só reprovação de JUNTA aciona.

  Esta decisão **substitui** a `D-FABLE-ASTRA-SO-DINHEIRO` (2026-10-08) e, enquanto o texto do contrato não muda, o
  §C7.6/6-bis nos papéis de gate. A mudança do texto do CLAUDE.md e do AGENTS.md (§C7.4, §C7.6) e do `model:` fixado nos
  corpos do inspetor e do porteiro vai num PR de governança próprio. Primeira aplicação: a reprovação do ciclo 2 do #389
  foi auditada e replanejada em Fable, e a junta do ciclo 3 votou em Sol e Opus. O inspetor dessa junta rodou em Astra
  porque foi lançado antes da decisão.
- **D-FORMATO-DO-ESTADO (2026-10-10)** — *"quando eu pedir o estado vc me retorna onde estamos, o que estamos fazendo, como
  estamos indo, onde nos estamos no cronograma, previsao do bloco atual e global tudo com checklists para eu acompanhar o
  progresso, documente isso"*. O formato está em `agent-orchestration/docs/formato-do-estado.md`.
- **Perguntas abertas ao dono** — não são decisões. O texto abaixo é LITERAL do plano do `B-O6R-07c` v3 (`5b16932e`,
  §R.2); as recomendações que seguem são do ORQUESTRADOR, não do plano nem do dono:

  > - D1-07c (pergunta ao dono, 2026-10-10): quem é o técnico da OS para escrever QUALQUER coisa nela — editar os campos da OS, mudar o status, comentar, anexar, geocodificar, lançar km, fazer a vistoria e mandar evidência? (A resposta entra numa porta só, assertMutationObjectScope, e vale para tudo isso de uma vez.)
  >   (a) só quem foi atribuído na OS — o técnico mandado pelo mapa sem atribuição não faz nada disso, nem a vistoria e as fotos que hoje faz;
  >   (b) atribuído OU alvo de despacho ativo da OS — o fluxo do mapa segue; o despachado passa a editar a OS, comentar, anexar, geocodificar, mudar status, lançar km, fazer a vistoria e mandar evidência, inclusive pelo console web;
  >   (c) o despacho passa a gravar a atribuição — um critério só; o efeito é o de (b); muda o fluxo de despacho.
  >   E: membros da equipe da OS (teamId) contam? Bloqueia o B-O6R-07c-b. Plano: docs/revisoes/SAN3/B-O6R-07c-plano.md (07c-b.2).
  > - D2-07c (pergunta ao dono, 2026-10-10): trabalho feito offline por quem ERA o técnico — vistoria, evidência, status e km —, sincronizado depois de a OS ir para outro:
  >   (a) recusar — o app tenta 5 vezes e o trabalho fica preso no aparelho, sem saída, até o app ganhar uma (B-SAN3-16);
  >   (b) aceitar se ele era o técnico na hora da coleta — pelo relógio do aparelho, que pode estar errado ou forjado;
  >   (c) aceitar de quem já foi técnico da OS alguma vez — escopo frouxo;
  >   (d) recusar como conflito — o app já mostra conflito com "manter a minha" e "usar a do servidor"; para valer também para status e km, o 07c-b passa a mexer no lote de OS.
  >   Bloqueia o B-O6R-07c-b. Plano: 07c-b.3.
  > - D3-07c (pergunta ao dono, 2026-10-10): o técnico de campo pode, ao registrar um dano, lançar débito no extrato de um colega e escolher o valor? Hoje pode (medido: -900). Fora do 07c; dono da pendência P-O6R-07C-DANO-DEBITA-EXTRATO-DE-COLEGA.

  **Recomendações do orquestrador** (2026-10-10): D1 → (b), sabendo que o despachado passa a poder TUDO na OS listado
  em (b), inclusive pelo console web; D2 → (d), sabendo que para valer também para status e km o 07c-b mexe no lote de
  OS; D3 → não (o débito no extrato de terceiro vira correção). Traccar 1–6: as pendências `P-TRC-*` em `pendencias.md`
  e a seção "Decisões do dono antes do B-TRC-01" do `docs/revisoes/TRACCAR/PLANO_TRACCAR.md` (ramo `docs/plano-traccar`).
- **REGISTRO-07CA-TENSAO-COORDENADOR (§A2, 2026-10-10)** — o `PLANO_SAN3.md:254` pede *unanimidade +
  coordenador-de-acessos* na junta do `B-O6R-07c`, mas essa identidade achou o `C2-09`
  (`votos/SAN3-plano/C2-coordenador-de-acessos-voto.json:54`) e é inelegível. A competência entra pela C1 com identidade
  nova (`jurado-07ca-c1-escopo-por-objeto`), como o plano v3 do 07c-a manda (seção 07c-a.7).

## Registro de 10/10/2026 (noite) — agente Python sobre a API do Claude (B-AGENTE-API)

- **D-AGENTE-CLAUDE-API (2026-10-10)** — o dono pediu um agente em Python sobre a API do Claude, com cerca e
  autonomia limitada, versionado no repositório. Falas literais: *"vamos criar um agente, um script em python que
  consiga usar a api do claude e nos ajudar aqui?"* e *"coloque guard rails, faça uma cerca e de mais autonomia a
  esse agente, não muita, mas que ele consiga ajudar mais sem probabilidades altas de dar merda, pode fazer o
  agente, coloque ele numa pasta para que possamos usar no repo e no git"*. Antes, o orquestrador condicionou:
  chave só por variável de ambiente; nada de execução autônoma com escrita; provar qual conta paga.
  **O que decide:** (1) nasce `scripts/agente-claude-api/` (pacote `agente_claude`, SDK `anthropic==1.13.0` num
  venv local ignorado), com duas tarefas só-leitura — `revisar-pr <N>` e `investigar "<pergunta>"` — num laço
  manual de ferramentas, em worktree descartável criado e removido pelo próprio script; (2) **autonomia nível 1**:
  o agente decide o que ler e o que verificar (lista fechada: `git diff --check`, `sync-agent-agents --check`
  e `node --test` de arquivo sem `-db`; o `npm run check` saiu na implementação, porque o `prisma generate` exige
  `DATABASE_URL` — `P-AGENTE-CHECK-SEM-GENERATE`), e **não** conserta, commita, faz push, mergeia nem comenta;
  (3) a **cerca** é do código, não do modelo: raiz confinada por `realpath` (junction, symlink, 8.3, UNC, `\\?\`,
  ADS, dispositivos, `.env*`/`*.pem`/`*.key`/`id_*`/`.git`/`node_modules` negados), ferramentas nomeadas com argv
  montado pelo script e `shell=False`, allowlist de flags, ambiente limpo por allowlist, orçamento (turnos,
  ferramentas, tokens com cache, US$), redação de segredos em tudo o que sai, auditoria JSONL por execução,
  `STOP`/Ctrl+C gravando parcial, parecer por ferramenta de schema estrito; (4) **conta e modelo**: a chave vem de
  `ERP_AGENTE_ANTHROPIC_KEY` (processo ou `HKCU\Environment`), **nunca** de `ANTHROPIC_API_KEY` (com esse nome o
  próprio Claude Code cobraria os créditos da API no lugar do plano Max); chave de usuário (`sk-ant-usr…`, medida
  em 2026-10-10: 400 "not scoped to a workspace") exige `ERP_AGENTE_ANTHROPIC_WORKSPACE` e o cabeçalho
  `anthropic-workspace-id`; sem isso o script para antes de qualquer chamada; modelo `claude-opus-5-5` com esforço
  explícito (nível menor, `D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO`); `request-id`, rate limit e o modelo que
  respondeu vão ao parecer como prova de cobrança na conta da API.
  **O que reabre:** reabre **parcialmente** a `D-API-ESTEIRA-CONGELADA` (2026-10-10) — só para este agente, com
  esta cerca; o executor autônomo com terminal livre que o classificador barrou ("criar agente inseguro") **não
  volta**. Se o classificador barrar a construção deste bloco, para-se e o orquestrador relata ao dono; nada de
  contornar.
  **Governança:** §C7 item 8(1) — ferramenta de processo: plano em Fable (`docs/revisoes/GOV/B-AGENTE-API-plano.md`),
  dev em Opus, um revisor independente com olhar de segurança (`agente-secops`, Opus) + CI verde, sem junta; KPI
  congelado. **Primeiro uso real:** só depois do merge, com a chave do dono, como revisor do PR #416 — o dono gravou
  `ERP_AGENTE_ANTHROPIC_WORKSPACE` (workspace "erp") em 2026-10-10 ~19:00Z, e `GET /v1/models` respondeu 200 (gratuito).
- **Aplicação da `D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO` no contrato (2026-10-10)** — o PR de governança que a decisão
  prescreve (`chore/gov-modelos-topo`): `CLAUDE.md` e `AGENTS.md` (hunks idênticos) ganham a regra no §C7.4 (topo audita e
  replaneja em toda reprovação de junta), no §C7.6 (tabela topo × nível menor) e no §C7.6-bis (só o planejador fica em
  `fable`; os gates descem para Opus, e para eles Opus esgotado → PARA); o §C2.8 e o §C7.1-bis deixam de dizer "Fable por
  contrato". O `model:` do `inspetor-de-terreno-da-junta` e do `porteiro-pos-merge` passa a `opus` (com o espelho
  `.agents/agents/` regenerado) e o `MODELO_FIXADO` de `scripts/audit-agents-skills.mjs` acompanha. As 12 cadeiras de juntas
  já encerradas que trazem `model: fable` ficam como registro histórico: cadeira nasce com identidade nova a cada junta.

## Registro de 11/10/2026 — Traccar (as 6 decisões), o Claude só orquestra e o agente da API em uso

- **D-TRC-DECISOES-DO-DONO-2026-10-11** — as seis decisões do plano do Traccar v2.1
  (`docs/revisoes/TRACCAR/PLANO_TRACCAR.md`, seção "Decisões do dono antes do B-TRC-01", ramo `docs/plano-traccar`).
  Falas literais do dono:
  - *"Decisões traccar em D1=c. D2=a. D3=os dois, mas só o carro aparece default e celular do técnico é com a opção
    mostra guincheiro com o botão direito do mouse no mapa e no menu de visualização que devemos ter no mapa. D4=a viatura
    aparece com o nome do técnico que aquela viatura foi definida, temos que bolar uma configuração inicial para amarrar
    a viatura no técnico. D5=a. D6=base legal, contrato de trabalho e legítimo interesse com aviso ao técnico. Guarda de
    90 dias com recibo e quarentena resolvida 30 dias. Quem vê será o despacho e gestão com trilha de consulta."*
  - *"Achados críticos. Achado 1, 2, 3, 4 e 5 preciso que vc analise e me retorne com opções, prós e contras. Preciso que
    rode aqui e me responda sobre os achados só então as minhas decisões devem ser tratadas"*. O orquestrador analisou os
    5 achados do material das decisões (`erp-pausa-2026-10-03/TRACCAR-DECISOES-para-o-dono.md`, preparado pelo agente da
    API) e deu opções, prós e contras.
  - *"pode seguir com as recomendações"*. As recomendações do ORQUESTRADOR que o dono aceitou estão marcadas [rec].

  **Resultado:**
  1. **D1 = C**, sete blocos (G-TRC-PD + B-TRC-01 a 07). Prazo de referência: **26–46 dias úteis** (§10.2). O "25–45" da
     §7.2 é o número da v1 e sai na v2.2 do plano [rec, achado 1].
  2. **D2 = a**, o ERP inteiro na AWS, como DIREÇÃO. Um estudo de custo e de migração vira tarefa nomeada com prazo
     ANTES do B-TRC-06 (`P-TRC-AWS-ESTUDO-MIGRACAO`); do B-TRC-01 ao 05 tudo roda em dev. Contratar ou configurar serviço
     pago segue como decisão crítica (§C7 item 1) [rec, achado 2].
  3. **D3 = dois pinos (a opção c do plano), com camada:** por padrão só a viatura aparece. O celular do técnico (o
     "guincheiro") aparece pela opção do botão direito no mapa e pelo menu de visualização do mapa, que precisa existir.
     O "N minutos" da opção b deixa de existir. Custo no plano: bloco próprio de 4–7 dias, mais o menu de visualização.
  4. **D4 = b** [rec, achado 3]: vínculo FIXO viatura→técnico como padrão (a configuração inicial que amarra a viatura no
     técnico); durante um despacho ACEITO, aparece o técnico que aceitou. Viatura SEM técnico configurado e sem despacho
     aparece como frota, sem nome de pessoa, sob o legítimo interesse da D6 [rec, derivado de D4 = b e D6]. Isso concilia a frase do dono com a regra de
     2026-10-10, "o vínculo pessoa↔viatura é pela janela do despacho" (`decisoes.md:2290-2292`), que segue valendo
     durante o serviço. O conflito foi registrado e resolvido aqui, pela regra §A2.
  5. **D5 = a**: só a plataforma (Admin Plataforma) vincula rastreador, a pedido da organização, com o rastreador
     registrado na compra ou na instalação.
  6. **D6** [rec, achado 4]: **base legal por finalidade** — execução do contrato de trabalho para o rastreio em serviço;
     legítimo interesse, com teste de balanceamento escrito, para a frota sem técnico. Aviso ao técnico no app e no
     contrato. **Fora do expediente, a viatura aparece SEM o nome do técnico.** Guarda: posição e recibo 90 dias;
     quarentena resolvida 30 dias; depois, apagar ou anonimizar. Quem vê: despacho e gestão da organização, com trilha de
     consulta. Validar com advogado antes da produção.
  7. **G-TRC-PD** [rec, achado 5 = b]: no lugar da junta de 5 (quórum registrado em `decisoes.md:2283-2285`, "a PD e a decisão
     de implantação vão a junta unânime de 5", que este item REVÊ para a PD; a decisão de implantação, B-TRC-06/07, segue 5/5), a PD do Traccar (versão, digest da imagem, licença, CVEs
     e semântica do forward conferida no código-fonte da tag) é PESQUISADA e o DONO a aprova por escrito. Decisão do
     dono, que está acima da junta (§A1.1). Pesquisa em `docs/revisoes/TRACCAR/G-TRC-PD-pesquisa.md` (ramo
     `docs/plano-traccar`).
  8. O gate do B-TRC-01 (plano §8.0) passa a exigir na linha 4 a aprovação escrita do dono à PD, não a junta 5/5. O plano
     ganha a v2.2 com as decisões acima (`P-TRC-PLANO-V22`).

- **D-CLAUDE-SO-ORQUESTRA (2026-10-11)** — o dono: *"vc eu quero na orquestração e tarefas pequenas, quando o codex cair vc
  cobre ele e a api temos que forçar o uso dela"*; *"o negocio aqui é usar vc de forma que o limite nao seja atingido e
  o negocio nao pare..."*; *"vc tem que colocar vigias para lhe informar que a execução parou, desse modo vc ja passa o
  novo comando"*. Na prática:
  - o Claude só orquestra e faz tarefas pequenas; a execução vai para o Codex; leitura, revisão, crítica sem banco e
    texto vão para o agente da API, com pacote de contexto;
  - agente Claude só com o Codex fora E tarefa no caminho crítico, 1 por vez, Opus;
  - todo lançamento tem vigia;
  - teto da API: <valor omitido: repositório público>/dia por padrão — sugestão do orquestrador no plano de 11/10, aceita pelo dono com *"siga"* — e
    US$ 25 só em 11/10 (*"pode usar ate 25 usd na api hoje"*);
  - em 11/10, planos em modelo abaixo do Astra (*"pode usar o modelo mais baixo que o astra hoje para planos"*).
  Bloco que dá braço de trabalho à API: `B-AGENTE-API-2` (#419).

## Registro de 11/10/2026 (tarde) — Traccar: a PD aprovada e a arquitetura do dono

- **D-TRC-PD-APROVADA-2026-10-11** — o dono aprova por escrito a PD do Traccar, como pede o item 7 da
  `D-TRC-DECISOES-DO-DONO-2026-10-11` (G-TRC-PD pela aprovação do dono, no lugar da junta de 5). Fala literal:
  - *"Traccar: seguir recomendações.
    Aprovo a PD do Traccar 6.16.0 (sha256:03ebb7ed2b219d4f25c326873bd022f5062f80bcae622a9d9422846b51951eda),
    com os protocolos OsmAnd e GT06, sem SMTP, sem OIDC, sem porta pública além das de protocolo e só com a conta de
    serviço do ERP."* (A frase e o digest ficam numa linha só, para a conferência da linha 4 do §8.0, v2.2 A-2.)

  **Condições aprovadas** (a pesquisa está em `docs/revisoes/TRACCAR/G-TRC-PD-pesquisa.md`; o registro da PD está em
  `docs/omega-pd.md`, `PD-TRC-616`):
  1. **Versão e imagem:** Traccar **6.16.0**, só por digest: `traccar/traccar:6.16.0@sha256:03ebb7ed2b219d4f25c326873bd022f5062f80bcae622a9d9422846b51951eda`. Tag sem
     digest não vale, porque as tags do repositório são mutáveis. Versão abaixo da 6.16.0 é proibida, porque só ela restringe o
     `forward.header` à URL global (commit `acd55bd0`, premissa P-04 do plano).
  2. **Protocolos:** só **OsmAnd** e **GT06** (`protocols.enable` com esses dois). Isso emenda a condição
     `protocols.enable=osmand` da pesquisa e a linha 1295 da v2.1, conforme o achado A-6 da emenda v2.3 (F-6). O
     decodificador GT06 é superfície de DoS e entra no threat model. **O B-TRC-01 continua só com OsmAnd** (v2.3, A-7).
     O GT06 entra no B-TRC-03a.
  3. **Sem SMTP, sem OIDC, sem usuário além da conta de serviço do ERP.** Essas três condições, junto com a de portas abaixo, neutralizam as duas CVEs médias
     abertas na 6.16.0 (CVE-2026-108737 e CVE-2026-108738). A PD é revista quando sair a 6.16.1.
  4. **Porta pública só a de protocolo.** O painel e a API web do Traccar nunca ficam públicos. O dono fixou o TETO.
     **[leitura do orquestrador]** A aprovação não abre as portas de protocolo: o NLB só nasce no gate `G-TRC-NLB`, com
     decisão escrita, threat model e junta 5/5 (v2.3, A-2), como mandam as regras do dono para o Traccar (§C7 item 8(4)).
  5. **Configuração confirmada no código da tag e obrigatória em todo ambiente:**
     - `forward.type=json` (o padrão é `url`);
     - `geocoder.enable=false` (o padrão chama a LocationIQ);
     - `database.registerUnknown=false` fora de dev;
     - o segredo do forward entra por variável de ambiente (`CONFIG_USE_ENVIRONMENT_VARIABLES=true`), nunca no
       `traccar.xml`;
     - o forward espera 5 s de conexão e 5 s de leitura (é o padrão da tag, `Keys.java:1064-1076`). A ingestão do ERP
       responde dentro disso.

  O gate §8.0 do plano exige na linha 4 a aprovação escrita do dono à PD. **Esta entrada é essa aprovação.**

- **D-TRC-ARQUITETURA-2026-10-11** — a arquitetura do Traccar, definida pelo dono, e as respostas às perguntas das
  emendas v2.2 (Q1–Q11) e v2.3 (F-1 a F-9). Falas literais do dono:
  - *"Claude, eu, eu até aceito suas recomendações sobre o, a notícia de prazo e 11 perguntas do, do Tracar, mas eu
    quero discutir com você como é que o Tracar vai funcionar. Minha ideia é ele funcionar como um, a gente só
    consumir a API dele, ele ficar... Ele fica numa sub-rede sem acesso à, à internet no, na AWS e fica alimentando
    uma API. Essa API eu vou alimentar meu sistema."*
  - *"como o rastreador chega no Traccar: Entrada só nas portas dos rastreadores. Empurrar para o tempo real; puxar
    para reconciliar o que se perdeu. e a frequencia de aquisição e de uso do bd vai ser variavel, quando estiver
    com a tela aberta naquele dispositivo esse dispositivo responde mais rapido. um carro parado fica com o tempo
    maior de resposta ate ele começar a se mover onde fica na media de respostas, mas quando o operador abre uma
    tela que ele esta presente ele fica mais rapido na resposta, (vizualização tem dois niveis, o de visualizar o
    mapa um pouco mais lento que o nivel de rastreamento que no mapa o caminho onde ele passar fica com uma linha )"*
  - *"nivel 1= de 1 a 2 minutos. nivel 2= de 3 a 5 minutos. nivel 3 15 minutos. O "acelerar o rastreador quando abre a
    tela" entra já (só modelos compatíveis, gasta dados) ou depois da camada 2? na hora de configuração do pgs no
    sistema, o gps/sistema ja fica com a configuração, nos gps gt06 o sistema ja memoriza que deve enviar os comando
    e quais comandos usar. nos que nao tem o protocolo gt06 o sistema ja guia o usuario de como configura-lo"*
  - e, para as perguntas F da v2.3, a mesma fala da entrada anterior: *"Traccar: seguir recomendações."*

  As recomendações do ORQUESTRADOR que o dono aceitou estão marcadas [rec]. O texto das emendas está em
  `docs/revisoes/TRACCAR/PLANO_TRACCAR-EMENDA-v2.2.md` (`17f11f2f`) e `…-v2.3.md` (`f6f41e15`), no ramo `docs/plano-traccar`.

  **Arquitetura:**
  1. **Rede.** O Traccar fica numa sub-rede privada **sem saída para a internet**: sem NAT e sem rota `0.0.0.0/0`. A
     imagem é espelhada num ECR privado com o mesmo digest; o B-TRC-06 prova que a cópia preserva o digest (hoje é
     hipótese). O ERP fica na mesma VPC (F-1 [rec], coerente com a D2 = a). Uma ponte para o Fly furaria o "sem
     saída".
  2. **Entrada.** A internet só alcança as portas dos protocolos dos rastreadores, por um NLB. A web e a REST do
     Traccar só aceitam o grupo de segurança do worker do ERP. A ingestão (porta 3200) só aceita o grupo do Traccar.
  3. **Empurrar + puxar.**
     - Empurrar: o forward JSON do Traccar vai, pela rede privada, à API de ingestão do ERP, a camada
       anticorrupção. É o tempo real.
     - Puxar: o worker do ERP chama a REST do Traccar para reconciliar o que se perdeu.
     - O ERP **não recebe** a credencial do banco do Traccar. O trajeto vem **pela REST, nunca por SQL** (F-2 [rec]).
  4. **Frequência adaptativa em 3 níveis** (F-4, confirmado nos números do dono):
     - nível 1: de 1 a 2 min;
     - nível 2: de 3 a 5 min, em movimento;
     - nível 3: 15 min, parado.

     O **nível 1 vale só na tela de rastreamento de UMA viatura e no detalhe dela** (F-3 [rec]). O mapa geral fica nos
     níveis 2 e 3, porque nível 1 no mapa inteiro mandaria comando a todas as viaturas visíveis. A presença na tela
     vai no Redis, com TTL de cerca de 90 s.
  5. **Teto e histerese** (F-5 [rec]), com os valores iniciais do achado A-4 da v2.3:
     - no mínimo 5 min entre comandos;
     - até 2 subidas de nível por hora;
     - até 6 comandos por dia por rastreador;
     - cerca de 10 min de histerese para voltar ao nível base.

     Ao bater o teto, o rastreador fica no nível base, com aviso na tela e métrica. **[leitura do orquestrador]** Os
     valores são calibrados com o aparelho real no B-TRC-03a.
  6. **Comandos por modelo, no cadastro do rastreador.**
     - **GT06:** o sistema memoriza quais comandos enviar em cada nível.
     - **Outros protocolos:** o sistema guia o usuário na configuração.
     - O catálogo de perfis é global e só a plataforma o escreve (D5).
     - **Exceção ao §9.2 da v2.1** (F-7 [rec]): o texto passa a dizer "comando remoto, exceto os comandos de
       intervalo da allowlist aprovada pela plataforma". Nunca corte de motor, nem outro comando.
     - O comportamento dos comandos GT06 na 6.16.0 é **HIPÓTESE** até o B-TRC-03a ler o encoder na tag, com
       arquivo e linha, e provar com o aparelho real.
     - **Quando entra:** a aceleração ao abrir a tela entra no B-TRC-03a/03b. O B-TRC-01 não muda.
  7. **Dois níveis de visualização.**
     - **Mapa:** níveis 2/3 e o polling de 30 s que já existe.
     - **Rastreamento de uma viatura:** nível 1 e a linha do trajeto, puxada da REST do Traccar sob demanda. O
       navegador nunca chama o Traccar: a chamada passa pelo ERP, que recorta pelas janelas de vínculo da organização
       e pelas regras D4/D6.
     - **O que o ERP guarda:** o último ponto, o trajeto resumido e os recibos, por 90 dias.
     - **O que o Traccar guarda:** todos os pontos, por 90 dias.
  8. **Backup do banco do Traccar: 14 dias** (F-8 [rec]). Depois do expurgo de 90 dias, o dado some de vez em no
     máximo 90 + 14 dias.
  9. **Blocos e prazo.**
     - O B-TRC-03 se divide em **03a** (vínculo pela plataforma, vínculo fixo, expediente, perfil por modelo, comandos
       por nível, código GT06 conferido, aparelho real) e **03b** (reconciliação pela REST, reconciliador de nível,
       presença, teto, log de comandos, último ponto e trajeto resumido).
     - Nasce o gate documental `G-TRC-NLB`.
     - Estimativa: **~45–76 dias úteis**, ainda hipótese (Q1 e v2.3, A-7).
     - **A primeira posição no mapa continua no B-TRC-01**, só OsmAnd, em dev.
  10. **Os modelos de rastreador** (F-9) seguem em aberto. O dono não os informou. Viram a pendência
      `P-TRC-MODELOS-RASTREADOR`, que bloqueia o B-TRC-03a e o `G-TRC-NLB`, mas não o B-TRC-01.

  **Respostas da v2.2** (todas [rec]; a fala do dono é *"eu até aceito suas recomendações sobre o, a notícia de prazo e
  11 perguntas"*):
  - **Q1:** a estimativa passa a ~39–67 dias úteis, sem corte, com o B-TRC-03 dividido em dois. A v2.3 a refez para
    ~45–76.
  - **Q2:** D4 = b é o vínculo fixo, com o despacho aceito por cima.
  - **Q3:** no B-TRC-01, só em dev, vale o ponto mais recente (provisório). Os dois pinos vêm no B-TRC-04.
  - **Q4:** o técnico só com o app, sem viatura, aparece por padrão.
  - **Q5:** quem configura o vínculo fixo é a gestão, com a permissão de editar viatura.
  - **Q6:** despacho reatribuído sem aceite, ou ambíguo, aparece como frota sem nome.
  - **Q7:** o expediente é da organização: um horário padrão que o admin ou a gestão configura. Por técnico, mais
    tarde.
  - **Q8:** num despacho aceito fora do expediente, o nome aparece.
  - **Q9:** a guarda de 90 dias vale para o Traccar e para a posição do app. A parte do app é um bloco pequeno à parte.
  - **Q10:** a trilha de consulta registra quem viu, quando, de quem (técnico ou viatura), em que tela e de que
    período.
  - **Q11:** ver a frota sem técnico é recurso pago, no plano pago de rastreamento de frota. É decisão comercial do dono,
    tomada pela aceitação da recomendação.

  **Isto não muda:** as regras do dono para o Traccar no §C7 item 8(4), e a pré-condição de ingestão em produção
  (`B-SAN3-05` mergeado).

## Registro do `B-O6R-07c-a` (PR #414), 2026-10-10

- **D-07C-TRAVAS-REORDENADAS (2026-10-10, decisão do orquestrador; texto do plano do `B-O6R-07c` v3, §R.4/B6)** — "Com a
  divisão do `B-O6R-07c` (2026-10-10): (1) a trava de `src/modules/work-orders/work-order.service.ts`,
  `SAN3-13 → 07c → SAN3-23` (`PLANO_SAN3.md:356`), passa a `07c-a → SAN3-13 → SAN3-23`; o 07c-b só toca esse arquivo se a
  D1-07c for (b) ou (c), e aí entra na fila depois do `SAN3-13`. (2) A trava de `src/modules/mobile/mobile-work-order-sync.ts`,
  `07c → SAN3-16` (`PLANO_SAN3.md:357`), é satisfeita pelo **07c-a** (que não toca o arquivo) quando a D2-07c for (a), (b) ou
  (c), e passa a `07c-b → SAN3-16` quando for (d), porque aí o 07c-b toca o arquivo. Com (a), a ordem é
  `07c-a → SAN3-16 → 07c-b`: o `SAN3-16` constrói a saída do app que o 07c-b exige antes de mergear."

## Registro de 11/10/2026 (fim da tarde) — 03a, 07c-a, telas, celular do técnico e rastreadores

Fala literal do dono, a mesma para as cinco entradas abaixo:
*"03a: A. 07c-a: D. Telas: recomendação, /logistics ligar depois e escrever na memoria a pedencia. F9: ja tenho rastreadores da cantrack, modelos g500ls e j16-g900l um de cada. o Celular do técnico: pelo nosso app"*

- **D-03a-MESMA-CHAVE-OUTRO-ATOR = A (2026-10-11).**
  - **A regra:** a mesma ação de sincronização (o mesmo `client_action_id` gerado no celular) é **uma ação só** e pertence
    a quem a enviou primeiro. Se outro usuário reenviar a mesma ação, o servidor responde **conflito** e não lança nada.
  - **Por quê:** fecha o pagamento em dobro no celular compartilhado (achado A-04 da crítica r2 do `B-O6R-03a`). O conserto
    fica só no servidor, sem migração e sem mexer no app.
  - **O que muda:** o critério de `docs/revisoes/SAN3/PLANO_SAN3.md:243` ("2 usuários com a mesma chave local → 2
    lançamentos") deixa de valer para o 03a, como propõe `B-O6R-03a-EMENDA-v3.md` (ramo `fix/expense-sync-atomic`,
    `62c95170`).
  - **Próximo passo:** o dev do 03a, com o plano v2 e a emenda v3. O 03a mexe em dinheiro: depois do dev vem a junta
    completa (unanimidade de 3).

- **D-07CA-OPCAO-D (2026-10-11).** O PR #414 (`B-O6R-07c-a`: técnico não atribuído não mexe em subrecurso de OS alheia)
  **mergeia por decisão do dono**, acima da junta (§A1.1).
  - **O que a junta decidiu:** reprovou o ciclo 1 por 2 × 1 (`omega/juntas/J-B-O6R-07c-a-ciclo1.md`). A C1 e a C3
    aprovaram. A C2 reprovou com 3 `bloqueia`, todos sobre o **teste-vigia** do censo
    (`tests/o6r07c-census-guard.test.ts`, que reconhece a FORMA da rota e não a propriedade). A própria ata diz:
    "classe não grave: nenhum é defeito do produto hoje".
  - **O que entra no merge:** o conserto do produto.
  - **O que vira pendência:** o vigia por propriedade vira `P-GOV-GUARDA-POR-PROPRIEDADE`, com bloco dono
    `B-GOV-GUARDA-POR-PROPRIEDADE`. O plano do ciclo 2 (`bd504cc4`) e a pré-crítica da API (`6a4ab8b9`) passam a ser
    insumo desse bloco. O relatório parcial do dev do ciclo 2 é versionado como registro: ele não escreveu código.
  - **Risco aceito pelo dono:** até o vigia novo existir, uma rota NOVA escrita de certo jeito pode passar sem o teste
    avisar. As rotas que existem hoje estão cobertas pelo conserto e pelos testes do bloco.
  - **Depois do merge:** o porteiro (merge de produto, §C7 item 8(3)).

- **D-TELAS-SAN3-06a (2026-10-11)**, as recomendações aceitas para as telas com dado inventado (levantamento do
  agente da API, item 39 do `PLANO_SAN3.md`, bloco `B-SAN3-06a`):
  - **Relatórios** (`/reports`) e **Pedidos de compra** (`/purchase-orders`) saem do menu e da rota. São 100% literais,
    sem servidor e sem tabela. Construí-los volta como bloco próprio, se o dono pedir.
  - O **Console Dispatcher** (`/dispatch/console`) é ligado aos dados reais. O servidor já tem os despachos, o resumo, as
    localizações e as OS.
  - O **`/logistics`** fica para "ligar depois", na fala do dono, e vira `P-LOGISTICS-MOCK`. Ele não está no menu
    lateral, mas a entrada "Painel Logistico" ainda existe no registro `frontend/src/navigation/tenantNavigation.ts`.
  - A ordem dos blocos que mexem no menu segue o `PLANO_SAN3.md` (l.351-352).

- **D-TRC-CELULAR-PELO-APP (2026-10-11).**
  - **Como funciona:** a posição do celular do técnico chega pelo **nosso app Flutter, direto ao ERP**, com o login do
    técnico e a fila offline que já existem (`mobile/flutter_app/lib/core/location/`). O celular **nunca passa pelo
    Traccar**.
  - **O que o Traccar recebe:** só os rastreadores das viaturas.
  - **Origem:** confirma o texto do plano v2.1 (§6.2, l.903; §3.2, l.486) e a opção (a) que o orquestrador apresentou ao
    dono.
  - **[rec] Consequência:** em produção não é preciso abrir a porta OsmAnd. O OsmAnd fica para o simulador de dev, e a
    porta pública de cada protocolo se decide no `G-TRC-NLB`.

- **D-TRC-MODELOS-CANTRACK (2026-10-11)**, a resposta à F-9. O dono complementou a fala acima com:
  *"os gps sao todos gt06, g500ls é um modelo odb"*.
  - **Aparelhos:** rastreadores **Cantrack**, um **G500LS** e um **J16-G900L**. O G500LS é **OBD**: liga na porta OBD do
    veículo.
  - **Protocolo:** **os dois falam GT06**, pela palavra do dono. Cabem na PD aprovada (OsmAnd e GT06) **sem emenda**.
  - **J16:** o fórum do Traccar (fonte EXTERNA, sem cópia no repositório) confirma GT06 na porta 5023 do Traccar. Ver
    `traccar.org/forums/topic/problem-with-j16-using-the-wrong-protocol/` e
    `traccar.org/forums/reply/108278`. O comando relatado é `SZCS#SERVIP=…#SERVPORT=5023#PTL_SEL=2#GT06SEL=1#`.
    Ressalvas relatadas no fórum: há variantes GT06 V3/V4 e o consumo de dados é alto.
  - **G500LS sendo OBD [leitura do orquestrador, HIPÓTESE a medir no B-TRC-03a]:**
    - é alimentado pela porta OBD, sem instalação elétrica;
    - o motorista pode desconectá-lo. Se o aparelho mandar o evento de corte de energia, isso vira alarme;
    - os dados do OBD (ignição, odômetro) dependem do firmware e do decodificador GT06 do Traccar.
  - **O que o B-TRC-03a confere com os aparelhos reais:** a variante GT06, a porta, o intervalo duplo nativo (parado e em
    movimento) e os comandos de intervalo.

## Registro de 11/10/2026 (noite) — telas novas seguem o padrão do sistema

- **D-TELAS-SEGUEM-O-PADRAO (2026-10-11)** — o dono: *"a construção de novas telas tem que acompanhar o padrao do sistema, importante usar as skills de frontend e deixar clarificado que o padrao que ja ha no sistema deve ser seguido, nada de fazer novas telas do inicio. documente e espalhe esse requesito"*.
  Regra escrita no `CLAUDE.md` §4 (Web) e no item do DoD (§10), com espelho no `AGENTS.md`.

  **Onde mais foi espalhada:**
  - nas skills de frontend `ts-frontend-full` e `ui-ux-pro-max` (`.claude/skills/` e `.agents/skills/`);
  - no `frontend-pixel-master` (restrição) e no `cognicao-visual` (veto 6, "tela feita do zero"), em `.claude/agents/`
    e `.agents/agents/`;
  - no `CLAUDE.md` §5 (mobile): a tela-modelo é a feature mais próxima em `lib/features/`;
  - fora do repositório: na memória do orquestrador e nos prompts dos blocos de tela, a começar pelo `B-SAN3-06a`.

  **Correção que veio junto:** as duas skills apontavam como modelo de lista a `WorkOrdersListPage.tsx`, que é legado
  SEM rota (P-004; `P-SAN3-01-OS-LEGADO-MORTO`). A primeira versão desta regra herdou o erro, e a revisão do #422 o
  pegou. O modelo passa a ser `frontend/src/modules/work-orders/pages/WorkOrdersPage.tsx`, a lista padronizada no ar.

  **Pergunta ao dono, que AINDA NÃO é regra:** onde a referência renderizada do §11 divergir do padrão do sistema em
  ESTRUTURA (shell, cabeçalho, componentes), vale o padrão do sistema? A referência continuaria valendo para o conteúdo
  e a composição. Hoje vale o §11 ("PNG vence para layout/intenção"). O precedente `D-OS-CABECALHO-PADRONIZADO` trocou
  a referência de 5 telas; ele não pôs o código acima dela.

## Registro de 11/10/2026 (noite) — porteiro do #414 e um desvio do orquestrador

- **Porteiro do #414:** `LIBERADO COM RESSALVA` (`omega/juntas/votos/B-O6R-07c/PORTEIRO-414.md`).
  - **Quem rodou:** `porteiro-414-claude`, Claude Opus 5.5, nível menor. Ele substituiu o `porteiro-414-codex`, que parou
    às 18:21Z no limite de uso do Codex. Ele reexecutou os comandos do caído e mediu a cauda (P3).
  - **Contagens reexecutadas:** guard 31/31, vias 24/24, 07a 8/8, rotas de anexo 12/12, `-db` 6/6.
  - **`npm test`:** 3288 testes; 6 falhas de ambiente do Windows, em 2 arquivos fora do bloco, que passam no CI. A conta fecha com
    os 3298 do CI.
  - **Ressalvas tratadas neste registro:** a ata e a reprovação apontam para `D-07CA-OPCAO-D`; a nota sobre o
    `G-TRC-NLB` em `P-TRC-MODELOS-RASTREADOR`; a data do fechamento parcial do 07c-a; o índice de severidade
    (`P-INDICE-SEVERIDADE-POR-SUBSTRING`); a limpeza do `w-pvpr`.
  - **Ressalva que fica:** o disco tem 14 GB livres, então rodar o `DEEP_CLEAN` num dos próximos merges.
  - **Gate:** com este parecer na `main`, a linha 6 do gate §8.0 do B-TRC-01 fica verde.
- **Desvio do orquestrador, contra o §C2.8 (registrado, não escondido).** Às 18:15Z, o orquestrador lançou os devs do
  `B-O6R-03a` e do `B-SAN3-06a-telas` junto com o porteiro do #414, antes do parecer.
  - **Efeito:** nenhum. Os dois ramos só ganharam o relatório parcial do dev; nenhum código foi escrito antes de o Codex
    parar.
  - **Regra daqui em diante:** dev de bloco só depois do parecer do porteiro do último merge de produto, inclusive para
    bloco que já estava no plano.

## Registro de 11/10/2026 (noite) — B-O6R-03a: passo 0 da emenda v3 (conflitos de fonte, §A2)

Este registro é do orquestrador, e a emenda v3 (`docs/revisoes/SAN3/B-O6R-03a-EMENDA-v3.md`, l.80) o exige antes do merge.
A decisão do dono que o fundamenta é a `D-03a-MESMA-CHAVE-OUTRO-ATOR = A`, registrada acima.

1. **`PLANO_SAN3.md:243` × a decisão do dono.** O critério "2 usuários com a mesma chave local → 2 lançamentos" é
   SUBSTITUÍDO, no 03a, por "a mesma ação vale uma vez e pertence a quem a enviou primeiro; outro ator recebe conflito".
   Vale a decisão do dono (§A1.1). O §6 do `CLAUDE.md` continua compatível: idempotência por organização + usuário +
   `client_action_id`, com resolução manual dos conflitos.
2. **Runbook A × o 03a.** O Runbook A (`docs/deployment.md:243-253`) define o rollback como redeploy simétrico da
   imagem anterior, e a trava (c) do CD (`.github/workflows/deploy-production.yml:34-38,109-121`) segue a mesma lógica.
   **Isso não vale através da fronteira do 03a.** O binário anterior, diante de um recibo com a chave nova, lança de
   novo: o drill 3a do dev mediu a ida de 1 para 2 relatórios.
   - **Até o `docs/deployment.md` ser emendado:** voltar para uma imagem anterior ao 03a só com a API parada, ou por
     fix-forward. Publicar o 03a exige drenar e substituir todas as réplicas antes de reabrir o sync de despesas.
   - **Dono:** `P-O6R-B03-PUBLICACAO-SEM-WRITER-ANTIGO`, que bloqueia a ativação em produção e não o desenvolvimento.
3. **Quem implementou:** o dev do 03a rodou no Claude Opus 5.5 (`dev-03a-claude`), cobrindo o Codex, que estava no
   limite. Ele retomou o relatório do dev do Codex (P3). O relatório registra um incidente do próprio dev: uma rodada de
   mutação em paralelo contaminou dois arquivos. O incidente foi desfeito e conferido por sha256 (13/13; seção R11a do
   relatório). A junta deve saber disso.

## Registro de 12/10/2026 (noite) — padrão de painel com lista, executores e teto da API

- **`D-PADRAO-BLOCOS-CLICAVEIS` (decisão do dono, 2026-10-12).** Nas palavras do dono: *"a ultima tela do biling foi
  aprovada e fica como base do sistema os boxs clicaveis as linhas abrindo propriedades, gostei"*.
  - **Onde ficou escrito:** CLAUDE.md e AGENTS.md, §4 item 6; a referência é
    `docs/claude-code-handoff/screen-refs/financeiro-ab.reference.html`, indexada no `screen-refs/README.md` no lugar
    de `financeiro.png`.
  - **O padrão:** indicador e bloco de resumo clicáveis, que levam à lista já filtrada, com o filtro visível e
    removível; linha de uma linha só (até 44 px), sem botão de ação; o clique na linha abre o detalhe embaixo dela,
    com as propriedades e as ações, um por vez.
  - **Como a tela nasceu:** a especificação veio da API (`spec-financeiro`, US$ 1,77). O Gemini 3.8 Flash montou três
    opções: A por abas, B pelo resultado do mês, C por OS. O dono pediu *"uma junção de a com b, com blocos clicaveis e
    linhas menores com tamanho de 1 linha sendo essas linhas clicaveis abrindo os detalhes de cada linha"*. Um
    verificador automático conferiu, no navegador:
    - cada bloco abre a aba certa, com o filtro;
    - as linhas têm até 44 px, sem ação dentro;
    - o detalhe abre, fica um aberto por vez e o Enter fecha;
    - não há rolagem lateral a 1440 nem a 1280 px.
  - **Pergunta ao dono, aberta (§A2):** as telas padronizadas de `D-OS-CABECALHO-PADRONIZADO` (Dashboard, Ordens de
    Serviço, Usuários, Auditoria, Pátios), cujas linhas levam a uma página de detalhe, migram para o padrão novo? Até a
    resposta, ficam como estão.
- **Executores (decisão do dono, 12/10 ~23:45Z):** *"o gemini pro foi gasto o seu limite, cancele a busca. vamos usar
  agora, api claude, antgravity com gemini flash higt, codex sol 5.6"*.
  - **Divisão de papéis em uso, proposta pelo orquestrador e ainda não confirmada pelo dono:**
    - Codex GPT-5.6 Sol: cadeiras, inspetor, porteiro e dev de bloco de risco;
    - Gemini 3.8 Flash: dev fora de gate e maquete, nunca jurado;
    - API: plano, crítica e revisão. O agente tem o Opus 5.5 fixo no código, então o plano sai em Opus, com a
      substituição do Fable declarada no próprio plano.
  - **Medido em 12/10:**
    - o limite semanal do Codex é da conta: às 23:3xZ o `gpt-6.1-sol` e o `gpt-6-sol` deram o mesmo "usage limit";
    - à 00:0xZ de 13/10, o `gpt-5.6-sol` voltou a responder;
    - o catálogo do Codex agora tem o `gpt-6.1-sol`; trocar o padrão para ele é pergunta ao dono.
- **Teto da API (dono, 13/10 ~01:30Z):** *"a api claude hoje, nas proximas 1:30 hora tera um limite de 15 uss"*. O
  agente não tem teto diário no código: o teto é a soma dos `-MaxUsd` das execuções lançadas na janela.

## Registro de 13/10/2026 (madrugada) — provedor AWS e 3 opções por tela

- **`D-INFRA-PROVIDER-AWS` (decisão do dono, 2026-10-13).** Nas palavras do dono: *"o provedor é o aws, documente , memorize e difunda"*.
  - **Substitui** a `D-INFRA-PROVIDER` (2026-07-13, junta J-SAN-4 5/5: Fly.io 1º, AWS 2º). Confirma como definitiva a direção que a `D-TRC-DECISOES-DO-DONO-2026-10-11` (D2 = a, ERP inteiro na AWS) já tinha dado.
  - **Difundida em:** `PROJECT_MEMORY.md`, `docs/demo-credentials.md`, `PLANO_SAN3.md` §4.2 (linha "Provedor") e na nota da `P-TRC-AWS-ESTUDO-MIGRACAO`. Essa pendência passa de "se" para "como": custo, etapas e o destino dos `fly.*.toml`.
  - **O que NÃO muda:** os `fly.*.toml` e o resto da config da Fly ficam inertes, e não são apagados antes de o equivalente na AWS existir. A contratação e o deploy de produção seguem exigindo a junta de 5 unânime (§C7.1). O `B-AV-REAL` usa o desenho AWS da PD do antivírus (`PD-O6R-B07B-CLAMD-INSTREAM`), e não o `fly.clamav.toml`.
- **`D-TELAS-TRES-OPCOES` (decisão do dono, 2026-10-13).** Nas palavras do dono: *"as cinco telas padronizada quero 3 opççoes para cada. documente, memorize e difunda para todos em toda tela que sair pronta eu quero tres opções para aprovar"*.
  - **Onde ficou escrita:** CLAUDE.md e AGENTS.md, §4 item 7, e um item novo na DoD do §10; nas skills `ts-frontend-full` e `ui-ux-pro-max` (`.claude/` e `.agents/`); e no `screen-refs/README.md`.
  - **A regra:** toda tela nova ou refeita passa por uma maquete com 3 opções (A, B, C), no padrão do sistema, com um quadro de notas fora da tela. O dono escolhe, ou pede a mistura, e a escolhida vira a referência em `screen-refs/`.
  - **Leitura do orquestrador, declarada (§A6):** as opções vêm ANTES do dev, e a tela pronta é conferida contra a escolhida. Se o dono quiser as opções também depois da tela pronta, isto se corrige numa linha.
  - **Agora:** as 5 telas padronizadas (Dashboard, Ordens de Serviço, Usuários, Auditoria, Pátios) ganham 3 opções cada, montadas pelo Gemini 3.8 Flash (maquete, fora de gate) e conferidas por verificador automático.
- **Revisão do #428 (API, `aprovado_com_ressalvas`):**
  - o §11 ganhou a exceção do Financeiro;
  - o `README` do screen-refs diz que a referência usa fontes do Google;
  - o paginador da maquete diz "1–12 de 12" desde a abertura;
  - o merge espera o CI verde.

## Registro de 13/10/2026 (manhã) — decisões da madrugada

- **`D-API-V3-CONGELADA` (decisão do dono, 2026-10-13 ~04:07Z):** *"vamos congelar a v3"* e *"pare tudo na v3, congelar onde esta"*.
  - **O que foi parado:** a C3 do 03a na API v3 (Opus 5.5 num container cercado). Ela não atendeu a tempo à pausa por arquivo (P7) e foi parada às 04:08Z com `docker stop`. A evidência dela passou ao Codex como roteiro de sucessão (P3).
  - **O que fica guardado:** imagens, rede, lançador e provas (`erp-pausa-2026-10-03/PLANO-API-V3.md` e `PROVAS-API-V3.md`).
  - **O que falta:** a E3, o ataque às cercas, não foi feita; a trava de segurança do Claude Code interrompeu duas vezes, e não se contorna.
  - **Gasto da v3:** ~US$ 4,75.
  - **Antes de congelar,** o dono tinha autorizado *"Create Unsafe Agents"* com cercas e ambiente isolado, e pedido *"coloque a api claude para cobrir o codex"*.
- **`D-GEMINI-PRO-NIVEL-CODEX` (declaração do dono, 2026-10-13):** *"tome cuidado que so o gemini pro esta no mesmo nivel do codex, deixe o google pro configurado do mesmo modo do codex quando ele voltar"*.
  - O Gemini 3.1 Pro fica no nível menor do §C7.6, igual ao GPT-5.6 Sol. **Leitura do orquestrador, declarada como tal (§A6):** o Gemini Flash fica abaixo, e por isso não ocupa cadeira, inspetor, porteiro nem dev de bloco de risco. Essa lista é derivação, não fala do dono, e se corrige numa linha.
  - **Sem faturamento novo** (dono: *"nao posso ligar o faturamento, ja uso 3 ia paga aqui"*): o Pro só entra pela assinatura, no Antigravity. A chave gratuita da API do Gemini (`ERP_AGENTE_GEMINI_KEY`) serve só para o Flash.
  - A linha do Gemini na tabela do §C7.6 (CLAUDE.md e AGENTS.md) entra no PRÓXIMO PR de governança, qualquer que seja, e não depende da v3. Até lá, vale esta entrada.
- **Pedido do dono (2026-10-13):** a simulação navegável do app de campo, *"para assim quando partimos para o mobile eu ja ter um norte"*. Ficou pronta fora do repositório (`erp-pausa-2026-10-03/app-campo/`), com verificador e gabarito gerados do código.
  - **Ressalva do orquestrador:** 3 itens do gabarito (`/approvals`, `/checklists`, `/inventory`) são rotas de tela, não endpoints.

## Registro de 14/10/2026 — telas: 3 aparências por usuário

- **`D-APARENCIA-POR-USUARIO` (decisão do dono, 2026-10-14).** Nas palavras do dono: *"eu aprovo as telas, todas as tres de toda tela, vamos usar um modo em configuração para mudar o aspecto do sistema de caracter pessoal de cada usuario, as que ja foram feitas as tres versoes, otimo, as demais telas, todas tem que passarem por esse ajuste. por enquanto so documente."*
  - **A regra:** as 3 opções aprovadas de cada tela ficam TODAS. Cada usuário escolhe a aparência num modo em Configurações; a preferência é pessoal, não da organização. Atualiza o "a escolhida vai para `screen-refs/`" da `D-TELAS-TRES-OPCOES`.
  - **Já aprovadas com as 3:** Pátios, Dashboard e Ordens de Serviço, nas maquetes do Claude (`screen-refs/{patios,dashboard,ordens-de-servico}-3opcoes.reference.html`). Em Pátios o dono aprovou antes a B (Analítica) "com ressalva", atendida: Mover · Liberar · Editar numa linha no cartão da vaga.
  - **As demais telas** passam pelo mesmo ajuste (3 opções, todas aprovadas como aparências).
  - **Só documentado por ora** (*"por enquanto so documente"*). A implementação é a `P-APARENCIA-POR-USUARIO`.
  - **Onde ficou escrita:** CLAUDE.md e AGENTS.md §4 item 7 e DoD §10; skills `ts-frontend-full` e `ui-ux-pro-max` nos dois espelhos; README do `screen-refs`.
- **`D-DESIGN-SO-CLAUDE` (decisão do dono, 2026-10-13).** *"nao use o gemini free para essas coisas, eu so confio no claude desing"*. Maquete, opção visual e trabalho de tela são feitos pelo Claude, nunca pelo Gemini. No mesmo pedido o dono mandou voltar à Pátios v1 (a do Gemini) para comparar, e depois pediu as versões do Claude, que foram as aprovadas.
- **`D-TECNICO-LE-SO-ATRIBUIDAS` (decisão do dono, 2026-10-14).** *"o técnico de campo só deve ler as OS atribuídas a ele"*. Muda o comportamento deliberado do B-O6R-07a (`work_orders:read` da organização inteira). É mudança de permissão: bloco próprio com junta completa (`P-TECNICO-LE-SO-ATRIBUIDAS`).
- **Ordem do Codex aprovada pelo dono (2026-10-14):** (1) junta do Traccar; (2) porteiro do 03a; (3) correções do Dashboard por perfil (Financeiro e Estoque sem tela inicial, "Nova OS" para quem não cria, fila crítica com OS finalizada); (4) B-SAN3-12a, a tela financeira; (5) próximos blocos do Traccar; (6) aparência por usuário, depois de planejada.
- **`D-TELAS-SAEM-COM-TRES` (decisão do dono, 2026-10-14).** *"As telas aparti de agora saem com três opções documente e difunda"*. A tela implementada entrega as 3 aparências aprovadas, não só a preferida. Resolve a contradição que a revisão do #431 achou entre a DoD (as 3) e o §4 (só a preferida até o seletor): vale "as 3". O seletor (`P-APARENCIA-POR-USUARIO`) é pré-requisito da primeira tela que sair assim. Onde ficou escrita: CLAUDE.md e AGENTS.md §4 item 7 e DoD §10, as skills de frontend nos dois espelhos e o README do `screen-refs`.
- **`D-GEMINI-SEGUNDO-REVISOR` (decisão do dono, 2026-10-14).** *"Gemini segundo revisor"*. Teste medido: o Gemini 3.8 Flash High revisou o #430 e o #431, e a API Claude avaliou o trabalho (US$ 1,32; `scripts/agente-claude-api/saidas/20261014-160603Z-avalia-gemini/`, não versionada). Notas 4/10 e 5/10: declarou conferidas coisas falsas (CI "100% verde" com o backend vermelho; linhas do compose), aprovou o #431 com conflito e não achou nenhum dos 3 erros do gabarito do #430; acertou 2 achados que ninguém tinha visto. **A regra:** o Gemini nunca é o revisor independente ÚNICO da §C7 item 8(1); ele entra só como segundo revisor, e o achado dele é conferido antes de valer.
- **Codex pausado até o limite semanal renovar (ordem do dono, 2026-10-14):** *"Códex retorno após o limite semanal"*. A fila `fila-juntas-codex.ps1` (cadeiras a, b, c do Traccar, porteiro do 03a em esforço baixo, B-ARNES-2) volta quando o limite semanal renovar.
- **Revisão do #431 (API Claude, `aprovado_com_ressalvas`), ajustes feitos no próprio PR:** a linha do Gemini no §C7.6 que a `D-GEMINI-PRO-NIVEL-CODEX` prometia ao próximo PR de governança entrou aqui, com a `D-GEMINI-SEGUNDO-REVISOR` no §C7 item 8(1); o item "A escolha" do §4 item 7 ficou marcado como superado; o checklist das skills passou a citar as 3 opções.
- **`D-TECNICO-SO-VALORES-PROPRIOS` (decisão do dono, 2026-10-14, "vamos analisar").** *"o tecnico ver somente a prestação de contas, e sua comissao, vamos analisar. valores financeiro fora do das permissoes dele ele nao ver, por exemplo ele ver as peças aplicadas e os servicos da OS mas nao ver valores. os valores que ele pode ver sua prestação de contas e as comissoes."* O técnico de campo vê **valores** só da própria prestação de contas e das próprias comissões. Na OS, vê as peças aplicadas e os serviços, **sem valores** (hoje vê Financeiro e Orçamento da OS, só leitura). É restrição de PERMISSÃO no backend (a UI esconder não basta, `CLAUDE.md` §2.4) e entra na análise do bloco da `P-TECNICO-LE-SO-ATRIBUIDAS`, com junta completa.

## Registro de 15/10/2026 — Usuários, Auditoria e os planos dos próximos blocos

- **Usuários e Auditoria aprovadas com as 3 opções** (regra geral do dono, `D-APARENCIA-POR-USUARIO`): referências em `screen-refs/usuarios-3opcoes.reference.html` e `auditoria-3opcoes.reference.html`. As 5 telas padronizadas têm agora as 3 opções feitas pelo Claude. Pedido do dono para Usuários: *"tenha em mente que eu amo bi e analitics nas telas"* — BI nas três opções de toda tela.
- **`D-AUDIT-RECORTE-POR-PERFIL` (decisão do dono, 2026-10-15).** *"sim, cada perfil tem as telas e suas trilhas"*. Cada perfil vê a trilha de auditoria das telas que usa (hoje o Gestor e o Suporte veem tudo e o Financeiro e o Estoque não veem nada; o recorte "scoped" do `RBAC_MATRIX.md:56` não existe no catálogo).
- **`D-AUDIT-FORA-DO-HORARIO` (dono, 2026-10-15):** "fora do horário" = das 22h às 5h (*"o fora do horario esta ok"*).
- **`D-AUDIT-ORIGEM` (dono, 2026-10-15, *"SIGO COM SUAS RECOMENDAÇÃO"*):** a Auditoria mostra a origem de cada evento (endereço de rede e navegador/aparelho), que hoje é gravada e não sai, só para o Administrador da organização e o Auditor. O dono registrou *"NÃO É dado pessoal"*. **Nota do orquestrador (§A6):** a LGPD costuma tratar o endereço de rede como dado pessoal; a finalidade de segurança sustenta mostrá-lo a quem investiga, e a restrição aos dois perfis vale de qualquer modo. Não muda a decisão.
- **`D-AUDIT-EXPORTACAO` (dono, 2026-10-15, mesma frase):** exportar a trilha passa a ter permissão própria (separada de ver) e cada exportação vira um evento na própria trilha.
- **`D-AUDIT-REGRAS-CRITICO` (dono, 2026-10-15):** *"as regras do critico é de suma importancia para segurança e deve entrar"*. Crítico = (1) exclusão ou cancelamento de algo financeiro; (2) evento sensível ou recusado entre 22h e 5h; (3) usuário desativado com sessão em uso; (4) alguém mudar o próprio perfil; (5) acessos negados seguidos do mesmo usuário; (6) alteração de valor em OS já fechada. Atenção = evento sensível em horário normal, ação recusada ou com erro, qualquer ação fora do horário. Rotina = o resto. **Leitura do orquestrador (§A6):** as regras 4 a 6 foram sugeridas pelo orquestrador e entram pelo "sigo com suas recomendações"; o limiar de "seguidos" na regra 5 fica para o plano propor e o dono aprovar. Tudo isso é regra de SEGURANÇA e roda no backend (a tela só mostra).
- **Codex:** limite SEMANAL esgotado às 00:57Z de 15/10 ("try again at Oct 20th, 2026 3:22 AM", BRT = 20/10 06:22Z). Antes de parar, ele escreveu o plano do `B-DASH-PERFIL`; os de `B-USERS-ACESSO`, `B-TECNICO-ESCOPO` e `B-APARENCIA-USUARIO` foram feitos pela API Claude (US$ 4,10), por ordem do dono. Os 4 estão em `docs/revisoes/TELAS/`.

## Registro de 15/10/2026 — as três perguntas do 07c respondidas, e o último P0

- **Medição dos P0 (API Claude, 15/10, `origin/main` 9c7784b4, saída não versionada `scripts/agente-claude-api/saidas/20261015-020723Z-medir-p0/`):** 17 P0 (15 da auditoria + DIN-010 e DIN-011 achados pela junta do B-O6R-02), **16 fechados por PR mergeado, 0 abertos, 1 fechado em parte** (`Ω6R-SEC-002`: o 07c-a fechou as 10 vias conhecidas; 23 vias ficaram com o `B-O6R-07c-b`). P1: 15 (2 fechados, 2 em parte, 11 abertos). Gate do `PLANO_SAN3`: 9 blocos mergeados cobrem 18 dos 56 itens; 38 itens sem bloco mergeado; dos 6 atos do dono, 1 feito (o provedor). O `achados.jsonl` dava DIN-009, DAT-002 e DAT-003 como ativos; a correção vai no PR do KPI do marco de 14/10, junto com o painel, porque `tests/kpi-achados-paridade.test.ts` exige que os dois mudem juntos.
- **`D1-07c` = (c) (decisão do dono, 2026-10-15).** *"quem pode alterar uma OS: c."* O despacho passa a gravar a atribuição: despachou, virou o técnico da OS. Um critério só para escrever na OS (editar, status, comentar, anexar, geocodificar, km, vistoria, evidência), coerente com `D-TECNICO-LE-SO-ATRIBUIDAS` (o técnico só lê as OS atribuídas a ele). Muda o fluxo de despacho. A pergunta sobre os membros da equipe da OS (`teamId`) segue aberta para o plano do 07c-b propor.
- **`D2-07c` = (d), com a regra do dono (decisão do dono, 2026-10-15).** *"tratar como conflito: a alteração de um tecnico cujo o atendimento ja começou é uma coisa anomala, em geral não pode acontecer, alguem superior ao operacional que alocou tem que autorizar e validar o conflito."* O trabalho feito offline por quem ERA o técnico e sincronizado depois da troca vira CONFLITO, e quem resolve não é o operacional que alocou: é alguém acima dele, que autoriza e valida. **Leitura do orquestrador, declarada (§A6):** a frase também diz que trocar o técnico de uma OS com atendimento já iniciado é anomalia; o plano do 07c-b propõe se essa troca passa a exigir a mesma autorização superior (e qual perfil é "superior ao operacional": a matriz tem Gestor e Administrador da organização acima de Operador), e o dono confirma.
- **`D3-07c` = não (decisão do dono, 2026-10-15).** *"D3-07c: não"*. O técnico de campo NÃO lança débito no extrato de um colega nem escolhe o valor ao registrar um dano. A `P-O6R-07C-DANO-DEBITA-EXTRATO-DE-COLEGA` vira correção (dinheiro: junta completa).
- **Efeito:** o `B-O6R-07c-b` (as 23 vias do último P0) fica DESBLOQUEADO; o plano dele (`docs/revisoes/SAN3/B-O6R-07c-plano.md`, 07c-b.2 e 07c-b.3) precisa de emenda com as três respostas antes do dev.
- **`D-07CB-EMENDA-RECOMENDACOES` (decisão do dono, 2026-10-15).** *"sigo as recomendações"*, sobre as perguntas P1–P8 da emenda do 07c-b (`docs/revisoes/SAN3/B-O6R-07c-b-emenda-2026-10-15.md`):
  - **P1:** o "superior" é quem tem `work_orders:approve` (Gestor, Administrador da organização) e NÃO foi quem alocou, nem o técnico antigo, nem o novo; se o único Gestor alocou, decide o Administrador. A sub-pergunta "e se a empresa tiver uma pessoa só nessas funções?" segue ABERTA (`P-07CB-SUPERIOR-UNICO`).
  - **P2:** trocar o técnico com atendimento iniciado exige essa autorização, em dois passos (pedido e aprovação), inclusive quando quem pede é o Gestor.
  - **P3:** atendimento iniciado = a partir de `on_route` ("saiu para o atendimento"), no despacho ou na OS.
  - **P4:** membros da equipe (`teamId`) NÃO escrevem no 07c-b; o ajudante entra por despacho próprio ou bloco futuro.
  - **P5:** autorização NOMINAL de `prisma/**` e `migrations/**` para o `B-O6R-07c-b2` (fila durável de aprovações e conflitos). O 07c-b se divide em **b1** (o despacho grava a atribuição, as 23 vias com escopo, o servidor responde com conflito: fecha o `Ω6R-SEC-002`) e **b2** (a fila de conflito durável, a decisão do superior, a troca com autorização).
  - **P6:** a migração de dados que preenche a atribuição dos despachos ativos de antes do 07c-b, idempotente, contando antes os casos em que o atribuído e o alvo divergem (autorização nominal de `migrations/**` para isso).
  - **P7:** a D3-07c vira bloco à parte, `B-DANO-ALCADA` (dinheiro: junta completa), dono da pendência que já existia, `P-O6R-07C-DANO-DEBITA-EXTRATO-DE-COLEGA`.
  - **P8:** a emenda não tinha recomendação; **leitura do orquestrador (§A6):** ela segue para o crítico como está, e só volta ao modelo de topo se o crítico a derrubar (o mesmo gatilho de "topo em toda reprovação", `D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO`). O dono pode mandar refazer em Fable quando quiser.


## Registro de 15/10/2026 — ferramentas do loop de KPI

- **`D-KPI-LOOP-FERRAMENTAS` (decisão do dono, 2026-10-15).** Depois do 1º teste do loop de KPI com o Gemini (PR #435), o dono mandou: *"faça Um script que acrescenta a entrada no histórico, para o Gemini não precisar ler os 496 KB"* e *"Eu confiro toda referência (commit, rodada de CI) com um comando antes do merge … passa a ser etapa fixa"*.
  - `scripts/kpi-history-append.mjs`: acrescenta UMA entrada no `Kpis/kpis-history.json` e a linha na tabela do `Kpis/kpis-history.md`. Tudo o que é fato vem de comando (`gh pr view`: PR, merge, data em Brasília, head; o título: o bloco; o log da rodada `ci` de push do merge commit: os números; a última entrada + 1: os blocos). Quem chama só escreve a descrição. Recusa PR repetido, rodada vermelha e log sem contagem.
  - `scripts/kpi-check-refs.mjs`: **etapa FIXA antes do merge de todo PR de KPI.** Confere cada commit, rodada de CI e PR das linhas acrescentadas (git local, e o GitHub para heads de ramo apagado). No #435 ele pegou, além das referências inventadas já corrigidas, um `approved_head` inexistente no #411 (`5cf7e2d5`; o real é `6e5351e3`).
  - Testes: `tests/kpi-loop-ferramentas.test.ts` (9 casos: data em Brasília, bloco do título, contagens do log, recusa de rodada vermelha, JSON sem reformatar com CRLF, linha na última tabela, extração de referências sem confundir palavra com hash).
  - **O loop de KPI com o Gemini vira regra diária (`D-KPI-LOOP-GEMINI`) só quando o dono aprovar** o resultado; até lá, é usado quando o dono pedir.
- **`D-KPI-LOOP-GEMINI` (decisão do dono, 2026-10-15).** *"siga esse loop e me apresente os kpis, suba o server"* — depois de ver o resultado do 1º teste (#435) e as ferramentas (#436). O loop de KPI vira regra: **uma vez por dia ou quando o dono pedir**, o Gemini propõe só as descrições, o orquestrador grava os fatos por `scripts/kpi-history-append.mjs`, confere toda referência por `scripts/kpi-check-refs.mjs` (etapa fixa antes do merge), e o PR de marco passa por um revisor independente e CI verde. O Gemini não edita o painel. Escrito no §C7 item 8(5) do CLAUDE.md e do AGENTS.md. O painel é servido por `node scripts/kpi-serve.mjs 8899` (http://localhost:8899).

## Registro de 16/10/2026 — decisões do dono da noite

O dono pediu *"detalhe as minhas decisoes com recomendação e porque"*; o orquestrador listou oito decisões com recomendação e motivo, e o dono respondeu: ***"todas as decisões nas suas recomendações"***. Cada linha abaixo é a recomendação aprovada, inclusive os prazos e as consequências que ela já trazia ("o servidor vem junto com a AWS", "A nas demais até o dono escolher", "vários depósitos depois da versão vendável", "o próprio usuário troca a senha"). Os horários do Argon (limite às 12:59Z, volta ~23/10) foram medidos no log do `agy` (`RESOURCE_EXHAUSTED … Resets in 166h53m`).

- **`D-TRC01-VEHICLE-ASSIGNED-AT` (autorização NOMINAL de migração).** Autorizada, no ciclo 2 do B-TRC-01 (PR #426), a migração aditiva `20260876000000_work_orders_vehicle_assigned_at`: coluna `work_orders.vehicle_assigned_at timestamptz NULL` + função/gatilho `SECURITY INVOKER`, rollback comentado, gravada só pelo banco, para que a posição vá ao técnico pela viatura que a OS tinha no instante do fix. **Opção (i):** linhas antigas ficam nulas e inelegíveis até a próxima atribuição/UPDATE da OS (falha fechada, igual ao `operator_assigned_at`). O histórico por períodos fica para o B-TRC-03. Origem do pedido: §2.4.6 do plano do ciclo 2 (auditoria e plano do modelo de topo).
- **`D-07CB1-DEV-OPUS`.** O Gemini 4 Argon bateu o limite semanal às 12:59Z de 16/10 (volta ~23/10) com o dev do `B-O6R-07c-b1` pela metade e sem nenhum teste executado. O dev continua com um agente Claude Opus de identidade nova (nível menor, declarado), que mede o código herdado antes de confiar nele. **Medido depois, às ~23:55Z de 16/10:** o Argon (low, medium e high) respondeu a uma tarefa curta real (ler `CLAUDE.md` e contar as linhas) — o "Resets in 166h53m" do log não se confirmou. O 07c-b1 segue com o agente Opus (já em curso); o Argon volta a ser um braço disponível, uma tarefa paga por vez. Ressalva: tarefa curta que passa não prova tarefa longa (lição de 15/10).
- **`D-CODEX-ORDEM-16-10`.** Ordem do Codex: T15 (`B-ARNES-2`) → ciclo 2 do Traccar → `B-DASH-PERFIL`.
- **`D-USERS-ACESSO-RESPOSTAS` (P1–P6 do `B-USERS-ACESSO`):** P1 — autorizada a coluna aditiva `must_change_password` em `local_auth_credentials` (autorização nominal); P2 — senha provisória mostrada uma vez na tela, não link por e-mail; P3 — aceita a janela de até 15 min do token de acesso após desativar (as sessões são revogadas na hora); P4 — dois blocos (segurança com junta completa; tela com um revisor + CI); P5 — Técnico de Campo e Estoque entram no formulário; `viewer` só se for papel canônico da `RBAC_MATRIX.md` (conferir no código; se não for, fica fora); P6 ("a refação com 3 aparências espera o seletor?") — resposta recomendada e aprovada: *"Não. Os defeitos de acesso e segurança não dependem da aparência. A troca visual vem junto com o seletor."* **Conciliação declarada (§A2):** o "não" vale para os consertos de acesso e segurança; a troca visual da tela de Usuários chega junto com o seletor, o que é coerente com o "bloqueia" da `P-APARENCIA-POR-USUARIO`. **Reset por administrador de identidade com vínculo em 2 ou mais organizações: RECUSADO**, e o próprio usuário troca a senha (falha fechada contra tomada de conta entre organizações).
- **`D-ASS08-MIGRACAO-M5` (autorização NOMINAL de migração — dono, 2026-11-09 ~18:00 SP: "autorizo a migração").** Autorizada a migração aditiva **M5** do `B-ASS-08`, com as **6 tabelas**: `billing_outbox`, `billing_webhook_events`, `billing_statement_refs`, `subscription_statement_invoices`, `subscription_statement_charges`, `billing_invoice_sequences` (todas aditivas, sem perda de dado). `BEGIN;`/`COMMIT;` no `migration.sql` (mais de uma sentença, `D-MIGRACAO-COM-TRANSACAO-EXPLICITA`); guard `node scripts/migration-transaction-guard.mjs`. O dev do B-ASS-08 está liberado para F10–F14 e o PR. Canal de pagamento/nota segue DESLIGADO (ligar em produção = ato do dono + junta de 5).
- **`D-USERS-ACESSO-REPLANO-RESPOSTAS` (D-USERS-1/2/3 do replano v2 do `B-USERS-ACESSO`, decisão do dono, 2026-11-09 12:57 SP — "Mantém"):** **D-USERS-1** — MANTIDA a recusa do reset por admin para identidade com vínculo em 2+ organizações; o próprio dono da conta troca a senha (falha fechada contra tomada de conta entre organizações), coerente com `D-USERS-ACESSO-RESPOSTAS`. **D-USERS-2** — ACEITA a janela de até 15 min do token de acesso após desativar (sessões revogadas na hora; sem consulta de status por requisição), como em `RBAC_MATRIX.md:126`. **D-USERS-3** — o item 2 (RBAC persistente no escopo) vai à **MESMA junta completa** de segurança do B-USERS, não a bloco próprio. Com isso o dev do B-USERS está destravado (começa quando o dono priorizar o bloco; não está na fila das 15:33).
- **`D-ASS08B-INDICE-G14` (autorização NOMINAL de migração — dono, 2026-11-09 ~22:20 SP: "aprovo as recomendações").** Autorizado o **índice único parcial do G14** na migração do `B-ASS-08b`: um provedor LIGADO por `kind` em `billing_provider_configs` (`CREATE UNIQUE INDEX ... ON billing_provider_configs (kind) WHERE enabled = true`). DDL aditiva de 1 sentença (não exige `BEGIN;`/`COMMIT;` pelo `D-MIGRACAO-COM-TRANSACAO-EXPLICITA`); guard `migration-transaction-guard` roda normal. O gate G14 em código (fail-closed) permanece — defesa em código E banco.
- **`D-DESPESA-VERSAO-GESTOR-ESCONDER` (dono, 2026-11-09 ~22:20 SP, aprovando a recomendação).** Em conflito de despesa **sem recibo do servidor** (ação sem `result_ref`/nunca processada), a opção **"Versão do gestor" fica ESCONDIDA** — sem recibo não existe versão do gestor, e oferecer a escolha é um descarte disfarçado (a classe de `D-DESPESA-SEM-DESCARTAR`). Entra no plano do `B-RDV-COMPROVANTE` (dono da `P-O6R-03b-VERSAO-DO-GESTOR-SEM-RECIBO`), cobrindo também o caso X4 da conferência do #520 (recusa de domínio no 1º item arrastando o 2º nunca enviado).
- **`D-NOTA-CANCEL-CODIGO-PROVEDOR` (dono, 2026-11-09 ~22:20 SP, aprovando a recomendação).** Código de cancelamento da NFS-e no `invoice_cancel` automático (R-D): **o que o adaptador do provedor aceitar; se exigir escolha, 9 ("outros") + o motivo em texto** — o código 2 ("serviço não prestado") nem sempre é verdadeiro (chargeback: o serviço foi prestado). **O contador do dono confirma antes de qualquer emissão real** (canal segue desligado).
- **`D-API-CLAUDE-LANCADOR-SEGURO` (dono, 2026-11-09 ~22:20 SP, aprovando a recomendação).** O lançador do braço Claude-API sai na **variante segura**: lista FECHADA de ferramentas (ler/editar arquivos, npm/flutter/git nomeados) + teto em US$ por tarefa + trava de cobrança fail-closed (morre se `apiKeySource ≠ ANTHROPIC_API_KEY` ou se aparecer `rate_limit_event`), **sem** `bypassPermissions` e sem afrouxar a permissão global do `Workflow`. Prioridade BAIXA (fila de folga); 20x + DeepSeek + Codex seguem como frota principal.
- **`D-USERS-SEG-ABRIR-1011` (dono, 2026-11-10 00:40 SP):** *"pode abrir B-USERS-ACESSO-SEG"* — resposta à pergunta do orquestrador; o bloco estava destravado desde `D-USERS-ACESSO-REPLANO-RESPOSTAS` (09/11 12:57), mas o registro dizia que começava "quando o dono priorizar". A coluna `local_auth_credentials.must_change_password` já tinha autorização nominal (P1 de `D-USERS-ACESSO-RESPOSTAS`). **Leitura do orquestrador, declarada (§A6):** o dev é Claude (subagente `dev-users-seg`, Opus 5.5, nível menor) porque as 3 contas Codex estavam na junta do #525 (`D-IAS-EXTERNAS-PRIMEIRO`: *"se todas ias estao ocupada e falta uma tarefa fazer num bloco, vc faz"*); a pré-revisão e a junta são de outro modelo (`D-UM-FAZ-OUTRO-VERIFICA`).
- **`D-ORQ-AGENTES-ATE-O-PC-AGUENTAR-0911` (falas do dono, 2026-11-09):** *"vc pode usar agentes ate o quanto a maquina suportar"*, *"vc pode soltar agente paralelo ate onde o pc aguentar"* e *"faça varias coisas em paralelo, ate onde o pc aguentar"*. **Conflito §A2 registrado, não consolidado no contrato:** o §C7 item 7, P8(c), diz "no máximo 3 subagentes Claude ao mesmo tempo". **Leitura do orquestrador, declarada (§A6):** as falas autorizam passar do teto de 3 subagentes enquanto valerem o piso de memória de commit livre ≥ 4 GB antes de cada lançamento e o teto de 2 trabalhos Docker; a máquina nova tem 32 GB. Se o dono discordar, volta o teto de 3 numa linha. A mudança do texto do contrato, se o dono quiser, é PR de governança próprio.
- **`D-APARENCIA-RESPOSTAS` ((a)–(d) do `B-APARENCIA-USUARIO`):** (a) v1 guarda no navegador, por organização e usuário; o servidor vem depois, junto da AWS; (b) padrão B em Pátios, A nas demais até o dono escolher; (c) a escolha fica no menu do usuário, não em Configurações; (d) Pátios estreia junto com o seletor.
- **`D-ESTOQUE-RESPOSTAS` (perguntas de `P-ESTOQUE-DEFEITOS-16-10`):** o Operador digita o custo unitário na entrada e não vê totais em dinheiro; o Gestor só lê o Estoque, como a `RBAC_MATRIX.md` (o catálogo que dá tudo é o defeito); o Técnico vê só o que está sob a guarda dele; vários depósitos ficam para depois da versão vendável.
- **`D-07CB-SUPERIOR-UNICO` (responde `P-07CB-SUPERIOR-UNICO`):** na organização com uma pessoa só acima do operacional, a mesma pessoa autoriza, com justificativa obrigatória, e a ação fica marcada como Crítica na auditoria (`D-AUDIT-REGRAS-CRITICO`). Implementa o `B-O6R-07c-b2`.
- **`D-CAMINHO-CRITICO-16-10`.** Ordem confirmada: Traccar → `B-O6R-07c-b1` → app de campo (#388, 03b, 04b) → teste de campo. O refino das telas segue em paralelo; a AWS vem depois do refino (decisão de 15/10).

**Do mesmo dia, antes:**
- **`D-GEMINI-ARGON-USO` (16/10, manhã).** O orquestrador relatou que o Gemini 4 Argon estava disponível no Antigravity e perguntou se o usava; o dono respondeu *"sim, use o argon"*. Ele foi usado como **dev** do `B-O6R-07c-b1`. **Leitura do orquestrador, declarada (§A6, §C7.6-bis):** o Argon foi tratado no nível menor do contrato, por analogia com a `D-GEMINI-PRO-NIVEL-CODEX`; o dono não declarou essa equivalência com estas palavras. Os limites da `D-GEMINI-SEGUNDO-REVISOR` (Gemini só como segundo revisor, nunca revisor único, e nunca no design) continuam valendo.
- **`D-API-CLAUDE-SUSPENSA` (16/10, noite).** *"o uso da api claude esta suspenso, vc cobre a api claude no mesmo nivel, codex e argon so rodam uma tarefa paga por vez"*. Enquanto vigorar: nada roda com a chave da API; planos não-topo, críticas e revisões passam a agentes Claude da sessão em Opus (declarado). Sobre o Codex e o Argon, a regra é a frase do dono: *"so rodam uma tarefa paga por vez"*. **Leitura do orquestrador, declarada:** uma tarefa paga por vez em cada um deles, e os dois podem rodar ao mesmo tempo. Se o dono quis dizer uma tarefa por vez somando os dois, corrige-se nesta linha.

## Registro de 17/10/2026 — Despachos: as 5 perguntas da maquete

A maquete de Despachos com 3 opções (`despachos-claude.html`, design Claude Opus, verificador `checar-3opcoes.cjs`: PASSOU) trouxe cinco perguntas. O orquestrador deu recomendação e motivo para cada uma, e o dono respondeu: ***"as 5 perguntas eu vou na sua recomendação"***. Cada linha abaixo é a recomendação aprovada, inclusive as consequências e os porquês que ela já trazia (ex.: "até lá, atrasado segue sendo o prazo da OS"; "na web, a tela é da Operação de Campo e dos perfis acima").

- **`D-DESP-INICIO-ATENDIMENTO`.** O "atendimento iniciado" da `D2-07c` começa em **No local** (o técnico já está no cliente; trocar a partir daí já afeta quem está sendo atendido). Dali em diante a troca de técnico é pedido que exige autorização.
- **`D-DESP-ETAPA-ATRIBUIDO`.** A etapa **Atribuído** fica separada de "A caminho": é onde o despacho espera o técnico aceitar, e juntá-las esconde quem ainda não saiu.
- **`D-DESP-QUEM-AUTORIZA-GESTOR`.** Quando quem pede a troca já é Gestor e existe outra pessoa acima da operação, **a outra pessoa (o Administrador) autoriza**: quem pede não autoriza. A exceção da organização com uma pessoa só segue a `D-07CB-SUPERIOR-UNICO`.
- **`D-DESP-LIMITE-POR-ETAPA`.** Limite de tempo por etapa: **sim, configurável, depois da versão vendável**. Até lá, "atrasado" segue sendo o prazo da OS.
- **`D-DESP-TECNICO-SEM-TELA-WEB`.** O Técnico de Campo **não** usa a tela de Despachos na web: ele usa o app. Na web, a tela é da Operação de Campo e dos perfis acima.

## Registro de 17/10/2026 — as três perguntas do dev do `B-O6R-07c-b1` (PR #440)

O dev sucessor (`dev-b-o6r-07c-b1-opus`) deixou três perguntas no relatório; o orquestrador deu recomendação e motivo, e o dono respondeu: ***"decisões do 07c-b1 vou nas recomendações"***. Cada linha é a recomendação aprovada; o que vai além do texto recomendado está marcado como leitura do orquestrador.

- **`D-07CB1-TRAVA-ATE-B2`.** Até o `B-O6R-07c-b2` existir (a fila de conflitos e a autorização do superior), a troca de técnico de um despacho **a partir de "No local"** (o início do atendimento, `D-DESP-INICIO-ATENDIMENTO`) é **recusada** com a mensagem de que precisa de autorização. **Leitura do orquestrador, declarada:** antes de "No local", a reatribuição vale na hora (é o complemento da trava; o dono não o disse com estas palavras). O b1 implementa a trava; o b2 troca a recusa pelo pedido de autorização.
- **`D-07CB1-DESPACHO-OS-ENCERRADA`.** Despachar OS encerrada passa a responder **409** (o porquê da recomendação aprovada: antes era aceito sem efeito na OS — erro silencioso). Aceito.
- **`D-07CB1-TECNICO-SEM-ATIVAR-RASCUNHO`.** O técnico de campo **não ativa** o próprio rascunho. Aceito.

## Registro de 16–17/10/2026 (noite) — os braços de trabalho e os tetos

- **`D-GEMINI-PRO-API-TETO`.** A chave `ERP_AGENTE_GEMINI_KEY` passou a responder aos modelos Pro e Argon (medido às ~01:40Z de 17/10; antes dava 429). O dono: *"com o custo de 5 uss, use o gemini pro em Dev do B-DASH agora"* e, depois, *"pode usar o Gemini 3.1 Pro em 1 das 3 cadeiras, com mais US$ 5 de teto"*. Teto por tarefa: **US$ 5 no dev do `B-DASH-PERFIL`** e **US$ 5 numa cadeira da junta do `B-O6R-07c-b1`**. O lançador (`run-gemini-visivel.ps1`, fora do repo) roda em etapas de 20 turnos, soma o custo de cada uma e não abre a seguinte se ela passaria do teto. Preço usado é estimativa do orquestrador (entrada US$ 2/M, cache US$ 0,20/M, saída US$ 12/M); a fatura é a fonte. O login pessoal do Gemini não é usado (home isolado com `selectedType=gemini-api-key`). Os limites da `D-GEMINI-SEGUNDO-REVISOR` (nunca revisor único, nunca design) continuam.
- **`D-BRACOS-E-DOCKER-17-10`.** O dono: *"rode vc, gemini cli pro, antigravity argon no maximo 3 trabalhos por vez no docker"* e *"gemini 3.1 pro, antigravity argon e vc, entendido?"*. **Leitura do orquestrador, declarada:** o dono falou com o Codex no limite (volta ~04:15Z de 17/10); a lista de braços vale para esse período, e o Codex volta à rotação quando a cota renovar. Os braços nomeados são o Claude da sessão, o Gemini 3.1 Pro (CLI) e o Argon (Antigravity); **no máximo 3 trabalhos com container Docker ao mesmo tempo na máquina** (medido em 16/10: com 4, o Docker caiu duas vezes e levou a base viva junto). O Argon rodou mais de uma tarefa ao mesmo tempo **por autorização caso a caso do dono**: *"pode executar duas operaçoes nessa solicitação"* (o Traccar e o plano da apresentação) e, perguntado se uma terceira cadeira do Argon na apresentação daria certo, *"me passe a previsao com o estado, pode lançar"*. **Conflito registrado (§A2):** a `D-API-CLAUDE-SUSPENSA` diz "codex e argon so rodam uma tarefa paga por vez"; as autorizações acima são posteriores e específicas, e valem só para as tarefas nomeadas — fora delas, segue uma tarefa por vez.
- **`D-APRESENTACAO-SO-PLANO`.** *"a apresentação fica so no plano, nao mexer em codigo"*: o plano da apresentação e o arquivo da apresentação (fora do repositório) não alteram o código do sistema.

- **`D-INICIO-ATENDIMENTO-CONFIRMADO` (decisão do dono, 2026-10-17, ~02:45Z).** Perguntado sobre o conflito `P-CONFLITO-INICIO-ATENDIMENTO` (15/10 dizia `on_route`; 17/10, "No local"), o dono respondeu: ***"no local..."***. O "atendimento iniciado" começa em **No local** e **substitui a P3 de `D-07CB-EMENDA-RECOMENDACOES`** nesse ponto. A trava do #440 (`D-07CB1-TRAVA-ATE-B2`) já implementa isto; o `B-O6R-07c-b2` também segue "No local".

- **`D-KPI-LOOP-NAO-ESQUECER` (decisão do dono, 2026-10-17).** *"rode o loop do gemini para os kpis, nao esquecer... documente e difunda"*. O loop de KPI (`D-KPI-LOOP-GEMINI`) não rodou em 15 e 16/10. O dono pediu que o loop não seja esquecido e que isso fique documentado e difundido. **O mecanismo é leitura do orquestrador, declarada:** toda sessão do orquestrador começa conferindo a data do último marco (`release.block` de `Kpis/kpis-latest.json` na `origin/main`); se passou um dia sem marco, o loop é a primeira tarefa da sessão. Também roda no fim do dia e logo depois de merge que mova P0 ou escopo (isto AMPLIA o "uma vez por dia ou quando o dono pedir" da `D-KPI-LOOP-GEMINI`; o dono pode desfazer), e a data do último marco entra no "estado" que o dono recebe. Escrito no §C7 item 8(5) do CLAUDE.md e do AGENTS.md (mesmo texto).

- **Conflito registrado e resolvido (§A2), 17/10:** o §C7.6 do CLAUDE.md/AGENTS.md dizia que o Gemini Pro "só entra pela assinatura, sem faturamento novo" (de `D-GEMINI-PRO-NIVEL-CODEX`, 13/10). A `D-GEMINI-PRO-API-TETO` (17/10) é decisão posterior e explícita do dono com custo nomeado (*"com o custo de 5 uss"*; *"com mais US$ 5 de teto"*), fonte §A1.1. O texto dos dois contratos passa a dizer "pela assinatura ou pela API paga com teto em dólar por tarefa autorizado pelo dono". Achado pelo redator de mandatos da junta do 07c-b1.

## Registro de 17/10/2026 (manhã) — as três perguntas do plano do ciclo 2 do `B-O6R-07c-b1`

A auditoria e o plano do ciclo 2 (modelo de topo, `planejador-07cb1-ciclo2`, `~/erp-pausa-2026-10-03/planos/B-O6R-07c-b1-ciclo2-auditoria-e-plano.md` §2.8) deixaram três perguntas com recomendação; o dono respondeu: ***"as 3 perguntas sigo suas recomendações"***.
- **`D-07CB1-CANCELAR-NO-LOCAL-SEM-AUTORIZACAO`.** Cancelar ou falhar um despacho que está em "No local", sem trocar o técnico, **não** exige autorização do superior no b1: encerramento não é troca; é ato explícito e auditado do despachante (ou do próprio técnico, no `failed`); **o b2 decide se o cancelamento em No local entra na mesma fila de autorização** (`P-07CB1-CANCELAR-EM-NO-LOCAL`, dono b2). No ciclo 2, a OS não muda de técnico por causa dele.
- **`D-07CB1-ATRIBUICAO-WEB-REATRIBUI-NO-B2`.** A atribuição pela web/lote de uma OS que tem despacho ativo em OUTRO técnico (antes de "No local") passará a **reatribuir o despacho junto**, no `B-O6R-07c-b2` (ou no `B-TECNICO-ESCOPO-a`); no b1, a via web passa pela trava única do ciclo 2. Pendência `P-07CB1-ATRIBUICAO-WEB-COM-DESPACHO-ATIVO` (dono: b2).
- **`D-07CB1-EVIDENCIA-EXIGE-OS`.** `evidence.work_order_*` passa a exigir OS existente nesta organização para TODOS os papéis (inexistente ou alheia → `rejected not_found`) — o "um critério só" da `D1-07c`.

## Registro de 17/10/2026 (dia e noite) — Traccar com o Gemini, a máquina e a forma de trabalhar

- **`D-GEMINI-TRACCAR-TETO` (decisão do dono, 17/10).** *"use o gemini pro para o Traccar ciclo 2 (#426), teto 5uss"*. O teto de US$ 5 cobre o trabalho do Gemini 3.1 Pro (API) no B-TRC-01 ciclo 2. Medido até agora: o dev gastou US$ 1,65. **Leitura do orquestrador, declarada:** a cadeira (b′) da junta do ciclo 2 usa o restante, até US$ 3, somando US$ 4,65.
- **`D-ATAQUE-AS-TRAVAS-17-10` (decisão do dono, 17/10).** O orquestrador apresentou o plano para atacar o que trava o desenvolvimento e 3 decisões com recomendação; o dono respondeu: ***"decisoes pendentes: nas recomendações"***.
  - **Base viva com reinício automático:** `erp-postgres` e `erp-redis` com `restart=unless-stopped`. Aplicado e conferido por `docker inspect`. Motivo: o daemon do Docker reiniciou ~6 vezes em 24 h, e a base caía junto.
  - **No máximo 2 trabalhos com container Docker ao mesmo tempo** na máquina, em vez dos 3 da `D-BRACOS-E-DOCKER-17-10` (que fica SUBSTITUÍDA neste ponto). A base viva não conta como trabalho. Motivo: com 3, o Docker ainda caiu 2 vezes.
  - **Decisão nova no meio do bloco vira emenda do plano antes do código:** `D-EMENDA-ANTES-DO-CODIGO`, escrita no §C2 do CLAUDE.md e do AGENTS.md.
- **`D-IAS-EXTERNAS-PRIMEIRO` (decisão do dono, 17/10).** As IAs externas com limite (Codex, Gemini Pro pela API, Argon) são a primeira opção para toda tarefa; o Claude da sessão cobre limite esgotado, acelera o caminho crítico ou faz quando todas estão ocupadas. Texto literal do dono e regra no §C7.6 do CLAUDE.md e do AGENTS.md. Na junta do Traccar ciclo 2, o dono pôs o Claude numa cadeira, sob condição: *"aqui vc entra … ou faz a cadeira A ou C se o codex ou gemini nao começar a fazer"*. O Claude ficou com a (c′), e a (a′) tem o Claude como reserva se o Codex não começar.
  - **Conflito registrado (§A2):** esta decisão AFROUXA a `D-CLAUDE-SO-ORQUESTRA` (11/10: agente Claude só com o Codex fora E tarefa no caminho crítico, 1 por vez) e muda a `D-API-CLAUDE-SUSPENSA` (16/10: revisões e críticas para agentes Claude em Opus). Ela é posterior e explícita, então VALE sobre as duas: revisão e crítica também vão primeiro para uma IA externa com limite, respeitada a `D-GEMINI-SEGUNDO-REVISOR` (Gemini nunca revisor único).
- **Compactação do disco do Docker (17/10, ~21:55 BRT; nível 3 de `docs/limpeza-de-disco.md`).** O dono mandou *"ajeite isso"*, depois *"pode fazer a compactação do docker"*, e aprovou a elevação de administrador. Resultado: `docker_data.vhdx` de 24,04 GB para 5,04 GB; disco C: de 7,35 GB para 26,51 GB livres. A base voltou sozinha.
- **Nota para a próxima rodada da apresentação (não é decisão):** o dono avaliou a apresentação de 17/10 como *"muito fraca, o ator principal era o traccar e ele nao apareceu"* e mandou *"nao fazer agora a apresentação"*. Quando ela voltar, o Traccar é o protagonista: rastreador e celular, ingestão privada, quarentena, viatura no tempo e mapa ao vivo.

## Registro de 18/10/2026 — o ciclo 3 do Traccar, o teto do Gemini e o marco de KPI antes da demonstração

- **`D-TRC01-C3-SO-A-C` (decisão do dono, 2026-10-18).** ***"ataque so a c"***. O ciclo 3 do `B-TRC-01` (PR #426) consertou só o (c′)-P1 do ciclo 2. As notas da (a′) e da (b′) viraram pendências com dono (§4 de `docs/revisoes/TRACCAR/B-TRC-01-ciclo3-plano.md`), gravadas em `controle/pendencias.md` pelo PR de registro de 18/10. A ordem está citada na ata `agent-orchestration/omega/juntas/J-B-TRC-01-ciclo3.md:5` e no `R-B-TRC-01-ciclo2.md`. Fecha a ressalva R-5 do inspetor do ciclo 3 ("ataque só a c" fora de `decisoes.md`). O ciclo 3 foi APROVADO 3×0 e o #426 mergeou em `c1485c94`.
- **`D-GEMINI-TETO-MENSAL-MAIS-10` (decisão do dono, 2026-10-18).** O dono pediu ***"pode subir o teto do gemini pra 10uss"*** e confirmou ***"limite alterado"***.
  - Ele subiu em US$ 10 o teto MENSAL de gasto da API Gemini, na conta Google dele, fora do repositório.
  - O teto POR TAREFA continua US$ 5 (`D-GEMINI-TRACCAR-TETO`).
  - **Fato do mesmo dia, medido pelo orquestrador:** às 23:24Z o teto mensal esgotou de novo (*"exceeded its monthly spending cap"*), depois de três tarefas (US$ 0,52 + 0,31 + 0,39). Não há arquivo no repositório com essa medição; a fonte é o relato do orquestrador ao registro.
  - Os limites da `D-GEMINI-SEGUNDO-REVISOR` continuam: nunca revisor único, nunca o design.
- **`D-KPI-ANTES-DA-DEMO` (decisão do dono, 2026-10-18).** ***"o 'Marco de KPI pelo loop' vem antes de 'Demonstracao…' os kpis nao refletem o estado do sistema a bastante tempo"***. E sobre o `mvp_vendavel`: ***"a uns dois meses a produção esta parada e em 88%, quero essa medição bem realista"***.
  - **A regra:** o marco de KPI pelo loop (`D-KPI-LOOP-GEMINI`, `D-KPI-LOOP-NAO-ESQUECER`) vem antes de demonstração, de apresentação e de bloco novo.
  - **DERIVADO, não é fala do dono (§A6):** a palavra do dono põe o marco antes da "Demonstração". Estender a regra a "apresentação" e a "bloco novo" é leitura do orquestrador, e corrige-se nesta linha se o dono quis só a demonstração.
  - **O método do recálculo** é recomendação do orquestrador, seguida pelo dono por omissão. Ele não a aprovou com palavras próprias:
    - `mvp_vendavel = floor(100 × fechados / 62)`;
    - o denominador 62 são os 56 bloqueantes do `docs/revisoes/SAN3/PLANO_SAN3.md` §4.1 (l.105) mais os 6 atos do dono do §4.2 (l.186);
    - item parcial conta como aberto;
    - o `mvp_demo` fica "não medido" até existir o roteiro de demonstração.
  - **DERIVADO:** a fórmula, o denominador, a regra do parcial e o "não medido". O dono não disse nenhum deles. O que é dele: o marco antes da demonstração e o "bem realista". O 88% atual vem de 2026-07-18 (`Kpis/kpis-latest.json`, nota `D-Ω4-KPI-RELATORIO`: "mvp_vendavel 83→88 movidos por escopo") e é anterior ao inventário SAN3 (nota da l.127 do mesmo arquivo).
  - **Estado:** a medição realista do gate está em andamento (registro de 18/10 em `agent-orchestration/docs/status-geral.md`).

## Registro de 19/10/2026 — o faturamento do delta, o teto do Gemini, os vigias e a madrugada

- **`D-SAN3-02-TITULO-COMPLEMENTAR` (decisão do dono, 2026-10-19).** ***"sim para tudo"***, em resposta às três perguntas do plano do `B-SAN3-02` (`~/erp-pausa-2026-10-03/planos/B-SAN3-02-plano.md` §2, apresentadas com recomendação "sim" em cada uma). Revê o MECANISMO da `D-Ω4-C2` (um título ativo por OS e direção); o MOTIVO dela (nunca faturar o mesmo item duas vezes) segue inteiro. A `D-Ω4-C1` (carimbo do item) não muda.
  - **Q1 = sim:** os itens lançados depois do 1º faturamento da OS são faturados em **títulos complementares**, só com itens ainda sem carimbo; o título original e os itens já faturados ficam imutáveis. Replay sem delta segue 409 `already_invoiced`.
  - **Q2 = sim:** coluna aditiva e anulável `financial_titles.parent_title_id` (FK composta `(tenant_id, parent_title_id) → financial_titles(tenant_id, id)` RESTRICT), e o índice `financial_titles_wo_direction_active_key` passa a valer só para títulos originais (`parent_title_id IS NULL`). Autoriza `prisma/schema.prisma` e uma migração aditiva para isso, com o `agente-dba-guardiao`.
  - **Q3 = sim:** a fronteira do bloco amplia para `src/modules/financial-uow/{financial-uow.ts,financial-uow-prisma.ts,index.ts}`, só para pôr o repositório de itens de OS no contexto da unidade financeira (e o mapa de classificação e o journal de memória).
  - **Estado:** o plano está em v2 depois da rodada 1 de dois críticos (Gemini: APROVA COM AJUSTES; Opus: VOLTA AO PLANO, 2 `bloqueia`). As respostas valem para a v2.
  - **Q4 = sim (decisão do dono, 2026-10-19):** ***"Q4, sim"***. A pergunta veio da emenda v2.1 do plano (ajuste B5 da crítica r2, que separou o que o dono aprovou do que era desenho do planejador): no lugar da FK de 2 colunas da Q2, a FK de 4 colunas `(tenant_id, work_order_id, direction, parent_title_id)`, o índice único auxiliar `(tenant_id, work_order_id, direction, id)` e o CHECK `parent_title_id IS NULL OR (work_order_id IS NOT NULL AND parent_title_id <> id)`, três objetos aditivos em `financial_titles`. Fecham no banco que o título pai é da mesma OS e direção, que complementar só existe com OS e que um título não é pai de si mesmo.
  - **DERIVADO (§A6):** a FK de 4 colunas, o índice auxiliar e o CHECK são desenho do planejador; o que é do dono é o "sim" à pergunta como formulada.
- **`D-GEMINI-TETO-150-BRL` (decisão do dono, 2026-10-18 ~23:20 BRT).** ***"eu aumentei o limite do gemini de novo, saiu de 100 para 150 reais, use-o junto com o codex, agilize o desenvolvimento"***. O teto MENSAL de gasto da API Gemini passou a R$ 150, na conta Google do dono, fora do repositório. O teto POR TAREFA segue US$ 5 (`D-GEMINI-TRACCAR-TETO`), e os limites da `D-GEMINI-SEGUNDO-REVISOR` (nunca revisor único, nunca o design) seguem.
  - **Fato medido no mesmo dia:** além do teto de gasto, o Gemini 3.1 Pro tem **cota diária por modelo** no Google ("You have exhausted your daily quota on this model"), que esgotou duas vezes na madrugada de 19/10 e renova por volta de 04:00 (Brasília). Os modelos Flash da mesma chave (`gemini-3.6-flash`, `gemini-3.5-flash`) seguiram respondendo.
- **`D-VIGIA-INTELIGENTE` (decisão do dono, 2026-10-19).** Três falas:
  - ***"use o gemini free para ser um vigia inteligente lhe acordar e vc ver/decidir o que fazer"***;
  - ***"monte mais um vigia inteligente (gemini pro) para o painel, ele vai ver o que é verdade, se esta com mefição certa e lhe informar para ajustes"***;
  - ***"o gemini vigia deve ver se um modelo parou especialmente se vc parou por uso, e lhe acordar quando tiver limite"***.
  - **Como ficou (DERIVADO, é o desenho do orquestrador, §A6):** duas ferramentas fora do repositório, em `~/erp-pausa-2026-10-03/ferramentas/`:
    - `vigia-inteligente.sh`: a cada 10 min monta o retrato dos agentes e pergunta ao **Gemini 3.8 Flash grátis** (Antigravity, login do dono) se o orquestrador deve acordar (terminou, caiu, travou, parou por limite). Regras duras sem IA: processo sumido ou tarefa terminada acordam do mesmo jeito. **Limites:** se o Claude parou por limite de uso (o registro da sessão grava `quotaLimits.status = rejected` com `resetsAt`), os avisos ficam segurados e o vigia acorda quando o limite renovar; se o Codex ("try again at") ou o Gemini (cota diária) parou por limite, acorda quando o limite dele renovar, para o orquestrador relançar o braço.
    - `auditor-painel.mjs`: a cada 20 min o **Gemini 3.8 Flash grátis** (Antigravity) compara o que o painel de acompanhamento afirma com os fatos medidos (processos, status, PRs, CI, containers) e acorda o orquestrador com a lista de ajustes. O 1º teste apontou 5 divergências: 2 reais e 3 erros de coleta ou de fuso, corrigidos na ferramenta.
  - Os dois só leem: nunca matam, lançam nem editam nada.
  - **Correção do dono no mesmo dia:** ***"o gemini pro é pago e nao deve ser vigia"*** e ***"vigia so gemini free"***. O auditor nasceu no Gemini 3.1 Pro (API paga) e passou ao Gemini 3.8 Flash grátis do Antigravity, sem chave nem API paga. **Regra:** vigia e auditor usam só modelo grátis; o Gemini 3.1 Pro fica para trabalho (dev, cadeira, crítica).
- **`D-TRC02-RESPOSTAS` (decisão do dono, 2026-10-19).** ***"Q1 sim, Q2 sim e Q3 sim"***, às perguntas do plano do `B-TRC-02` (eventos e telemetria veicular do Traccar).
  - **Q1 = sim, contra a recomendação do planejador (que era "não neste bloco"):** quando a posição vai à quarentena porque ninguém tinha a viatura em despacho, ou o histórico é ambíguo, o ERP conserva mesmo assim a ignição e o odômetro para a viatura, sem pessoa. O desenho muda (recibo próprio para a amostra e 2º índice global): o plano ganha emenda antes do código (`D-EMENDA-ANTES-DO-CODIGO`).
  - **Q2 = sim:** a demonstração do Traccar concede, como `postgres`, `EXECUTE` em `public.auth_login_candidates(text)` ao papel de runtime, só na demo, como passo nomeado; produção não muda. Resolve `P-TRC-DEMO-LOGIN-SEM-ORG-INERTE`.
  - **Q3 = sim:** o ERP conserva os 38 códigos de alarme do Traccar; o que vira notificação fica para o `B-TRC-05`.
- **Plano da madrugada de 19/10 (aprovação do dono, não é regra):** ***"plano aprovado para madruga, boa noite"***, sobre `~/erp-pausa-2026-10-03/PLANO-MADRUGADA-2026-10-19.md` (Codex, Gemini 3.1 Pro e Claude; metas: B-DASH mergeado, B-SAN3-02 em dev, plano do B-TRC-02 criticado, este registro).

- **`D-JUNTA-SO-CADEIRA-VERMELHA` (decisão do dono, 2026-10-20).**
  - **Proposta, nas palavras do dono:** ***"vamos fazer um upgrade na orquestração, quando uma junta votar e por exemplo duas cadeiras verdes e uma vermelha, somente a vermelha vai ser trabalhada, nao precisa fazer de novo o que ja esta certo, se de uma junta de tres, duas reprovarem, essas duas serao refeita e por ai em diante. o que achas?"***
  - **Aprovação:** ***"sim"***, dada à proposta do orquestrador com a trava.
  - **A trava (DERIVADA, desenho do orquestrador, §A6):**
    - a cadeira verde carrega o voto só quando o diff do conserto não toca o escopo dela, e o inspetor confere por comando;
    - se tocar, uma identidade nova re-executa os comandos registrados dela;
    - as vermelhas são refeitas;
    - a unanimidade é do conjunto, no objeto final.
  - **Onde está escrito:** `CLAUDE.md`/`AGENTS.md`, §C7 item 9; corpo do `inspetor-de-terreno-da-junta`, item 6.
  - **Precedência:** no que divergir do §C7.4 ("identidade nova nas cadeiras que votaram"), vale o item 9, só para as cadeiras verdes.

- **`D-ORQ-QUEDA-DA-SESSAO` (decisão do dono, 2026-10-20).** Palavras do dono: ***"Claude, você bugou. Eu tive que reiniciar VS Code. Faça o seguinte, verifique o que ficou de pe, start novamente o que caiu, documente e implemente o conserto na orquestração e espalhe a noticia"***.
  - **Fato medido:** o Windows registrou "memória virtual insuficiente" às 21:14, 21:48, 21:55 e 22:00 de 19/10 e às **01:16 de 20/10** (ID 2004). Os maiores consumidores eram a VM do Docker/WSL (7,4–8,9 GB) e o `Code.exe` (~2,2 GB), com até 6 agentes em paralelo. O VS Code travou e foi reiniciado pelo dono. O arquivo de paginação é fixo em 8 GB (não gerenciado), e o teto de commit é 31,7 GB.
  - **O conserto (DERIVADO, desenho do orquestrador, §A6):** norma **P8** do §C7.7 (`CLAUDE.md` + `AGENTS.md` + `PROTOCOLO-JUNTA-RESILIENTE.md`):
    - (a) registro de agentes vivos com id;
    - (b) retomada mecânica por `retomada.sh`, com vigias da sessão anterior tratados como órfãos;
    - (c) orçamento de memória: lançar só com ≥ 4 GB de commit livre e no máximo 3 subagentes Claude ao mesmo tempo; o guarda solta o cache da VM abaixo de 1,5 GB.
  - **Fora do repositório:** as ferramentas (`agentes-vivos.tsv`, `retomada.sh`, o guarda) ficam junto das demais ferramentas do orquestrador.
  - **Pendente do dono:** aumentar o arquivo de paginação do Windows (configuração do sistema, exige reinício).

- **Complemento da `D-SAN3-02-TITULO-COMPLEMENTAR` escrito pelo dev do bloco (2026-10-19; mesmo conteúdo decidido, com o detalhe da Q4 e a divergência da l.122 do `RBAC_MATRIX.md`)** — texto original:
  - (decisão do dono, 2026-10-19 — revê o MECANISMO da `D-Ω4-C2`; o motivo e a `D-Ω4-C1` não mudam).** Entra pelo `B-SAN3-02` (faturamento atômico e título complementar), ramo `fix/faturamento-atomico-e-delta`. Fonte: `~/erp-pausa-2026-10-03/planos/B-SAN3-02-respostas-do-dono.md`. Registro anexado pelo dev do bloco (`dev-san3-02-opus`); o orquestrador consolida.
  - **(A) Palavras do dono.** Às Q1, Q2 e Q3 do plano: ***"sim para tudo"***. À Q4 da emenda v2.1: ***"Q4, sim"***.
    - **Q1 = SIM:** os itens lançados depois do 1º faturamento da OS são faturados em títulos COMPLEMENTARES, só os itens ainda sem carimbo; o título original e os itens já faturados ficam imutáveis.
    - **Q2 = SIM:** a coluna aditiva e anulável `financial_titles.parent_title_id` (FK composta RESTRICT), além da troca do índice `financial_titles_wo_direction_active_key` por um só para originais.
    - **Q3 = SIM:** a fronteira do bloco inclui `src/modules/financial-uow/{financial-uow.ts,financial-uow-prisma.ts,index.ts}`, só para pôr o repositório de itens de OS no contexto da unidade.
    - **Q4 = SIM:** no lugar da FK de 2 colunas da Q2, a FK de 4 colunas `(tenant_id, work_order_id, direction, parent_title_id)`, o índice único auxiliar `(tenant_id, work_order_id, direction, id)` e o CHECK `parent_title_id IS NULL OR (work_order_id IS NOT NULL AND parent_title_id <> id)`.
  - **(B) Derivação do planejador, submetida ao dono como Q4 e por ele aprovada.** Os três objetos da Q4 nasceram da crítica A6 da rodada 1, não da fala do dono: amarrar no banco que o pai é da mesma organização, OS e direção, e que complementar só existe com OS. A palavra do dono é "Q4, sim"; o desenho e o motivo são do planejador (`planejador-san3-02-fable`, emenda v2.1, B5).
  - **O mecanismo da `D-Ω4-C2`, revisto.** O motivo (não faturar o mesmo item duas vezes, em meses diferentes ou não; competência fora da chave) segue inteiro. Passa a ter duas âncoras: cada item é faturado uma vez (carimbo `invoiced_at`/`title_id`, lido sob `FOR UPDATE` e gravado na mesma transação do título) e no máximo um título ORIGINAL ativo por (tenant, OS, direção) — o índice `financial_titles_wo_direction_original_active_key`. Replay sem delta continua 409 `already_invoiced`.
  - **Divergência registrada (§A2).** `RBAC_MATRIX.md` l.122 descrevia o índice velho. A frase antiga era *"idempotente por OS (índice PARCIAL `(tenant_id,work_order_id,direction) WHERE deleted_at IS NULL` → replay 409 already_invoiced)"*. No mesmo ramo ela passou a descrever o anti-refaturamento por item, o índice de originais e o título complementar, com esta decisão como fonte nº 1. Nenhuma outra linha da matriz mudou.

## Registro de 20/10/2026 — B-TRC-02 (eventos e telemetria veicular do Traccar): a Q1 revista e o escopo do bloco

> Gravado pelo `registrador-trc02-opus` (Claude Opus, nível menor declarado, §C7.6), a quem o orquestrador delegou o registro do bloco (plano v2 §12). Ramo `feat/traccar-b-trc-02`, head de partida `0313353b`. O texto da `D-TRC02-RESPOSTAS` (registro de 19/10, acima) **não foi reescrito**: esta seção a revisa por acréscimo.

- **`D-TRC02-Q1-NAO` (decisão do dono, 2026-10-19, ~22:15 BRT; revisa a Q1 da `D-TRC02-RESPOSTAS`).** ***"TRC-02 Q1 = Não"***. O dono perguntou "o que é TRC-02 Q1?"; o orquestrador explicou a pergunta e repetiu a recomendação do planejador e a dele: NÃO, por LGPD (decisão 4 do `PLANO_TRACCAR.md` §4, "privacidade vem antes de cobertura", e `P-TRC-LGPD` ABERTA). A fonte é `~/erp-pausa-2026-10-03/planos/B-TRC-02-respostas-do-dono.md`, seção "Revisão da Q1 pelo dono", com cópia no repositório em `docs/revisoes/TRACCAR/B-TRC-02-respostas-do-dono.md`.
  - **Q1 = NÃO.** Quando a posição vai à quarentena porque ninguém tinha a viatura em despacho, ou porque o histórico é ambíguo, o ERP **não** conserva amostra veicular (ignição, odômetro) nem recibo para a viatura. A amostra só nasce da posição aceita.
  - **Q2 = SIM e Q3 = SIM continuam** como na `D-TRC02-RESPOSTAS`. A revisão do dono tocou só a Q1.
  - **Quando foi:** antes do merge. Por isso vale a lista de remoção do §Q1.7 do plano v2 (`docs/revisoes/TRACCAR/B-TRC-02-plano.md`), conforme a R2-5 da emenda v2.1. O caminho de reversão depois do merge (R2-2 a R2-4, `D-TRC02-Q1-NAO-POS-MERGE`) **não se aplica**. A `D-TRC02-Q1-AMOSTRA-SEM-OPERADOR` (texto do §Q1.6) e as duas frases que a emenda v2.1 lhe acrescentava (§1.8 e §2.5) **não são gravadas**, porque só valiam com Q1 = SIM.
  - **Efeito no código** (medido pelo dev em `docs/revisoes/TRACCAR/B-TRC-02-dev.md`, seção "Variante Q1 = NÃO"; código a partir do commit `498c4e26`):
    - saíram a coluna `fix_key`, o CHECK `vehicle_telemetry_events_fix_key_check`, o índice `vehicle_telemetry_events_sample_fix_key` e o literal `'position_sample'` do CHECK do recibo, que ficou `('position','event')`;
    - saíram `SAMPLE_ON_QUARANTINE_REASONS`, a costura `sampleOnQuarantineReasons`, `sampleWithoutOperator`, a suíte `tests/traccar-event-sample-quarantine-db.test.ts` e as mutações M-Q1-*;
    - entrou a M-E16′: a F3 exige 0 recibo e 0 amostra na posição em quarentena;
    - contagens finais: 27 critérios, 97 testes novos e 434 no `backend-postgres`.
  - **Pergunta do §Q1.6 sem registro.** O §Q1.6 do plano pedia que o orquestrador perguntasse ao dono, no mesmo ato, se o **evento** de viatura sem despacho (C-10) segue a mesma regra. Não encontrei essa pergunta nem resposta em `B-TRC-02-respostas-do-dono.md`, no relatório do dev nem em `~/erp-pausa-2026-10-03/` (busca por `C-10`). O código guarda o evento sem despacho, como manda o plano. Se o dono responder "também não", C-10 e E8 se invertem (evento sem despacho → 202 `no_operator_at_fix_time`) por **outra emenda**. O que se **exibe** desse evento continua sob `P-TRC02-LGPD-TELEMETRIA-SEM-DESPACHO`.
  - **Pendência que volta pelo §Q1.7:** `P-TRC02-AMOSTRA-SO-COM-POSICAO-ACEITA` (dono `B-TRC-03`). A `P-TRC02-FIX-CONTESTADO-ENTRE-KINDS` (emenda v2.1 §1.8) não nasce, porque não existe recibo `position_sample`.
- **`D-TRC02-ESCOPO` (escopo do bloco, 2026-10-19/20; DERIVADO, §A6).** O desenho é dos planejadores (plano v2 §7.3, emenda v2.1 R3-4, emenda v2.2 §5.2) e a aprovação das emendas é do orquestrador. O dono não falou de caminhos. O `B-TRC-02` alarga o PERMITIDO do §7 do `PLANO_TRACCAR.md` (`:1022-1028`) nos caminhos abaixo. A cadeira (b) mede `git diff --name-only c1485c94..<objeto>` contra a união do §7 com esta lista, e não contra o §7.1 do plano (seria circular).
  1. `docker-compose.traccar.yml`: `event.forward.url`/`header`, `EVENT_STATUS_ENABLE` e `STATUS_TIMEOUT` só existem por ambiente (S-E4/S-E15). Sem eles o Traccar não encaminha evento, e é o mínimo para o evento existir. Nenhum `ports` novo.
  2. `infra/traccar/dev/traccar.xml`, só se a H-12 caísse. Ela não caiu (o dev a fechou no passo 3), e o arquivo está **intocado** no head `0313353b`.
  3. `infra/traccar/fixtures/6.16.0/event-*.json`: o §7 exige fixtures reais de evento 6.16.0, e o caminho é o do 01. São 4 fixtures capturadas e 1 sintética rotulada (`event-device-offline.json`).
  4. `scripts/traccar-capture-fixture.mjs` (a captura é como a fixture nasce) e `scripts/traccar-dev-demo.mjs` (o smoke, mais o passo do `GRANT` da Q2).
  5. `tests/traccar-position-contract.test.ts` (o caso do §9.4) e os 5 arnês `-db` do 01, pela régua R3-1 da emenda v2.1 (5 linhas `+`, 3 `−`), por causa do teardown.
  6. `.github/workflows/ci.yml`, só o bloco `SUITES=`: toda suíte `-db` nova entra na lista curada.
  7. A 2ª migração (só `VALIDATE`) e o índice novo em `traccar_ingress_receipts` (N2-06, A-12; plano §6.1).
  8. **Emenda v2.1, R3-4 (mudança de alvo #14):** `tests/db-catalog-write-guard.test.ts`, com **uma** entrada na `FROZEN_ALLOWLIST`: `traccar-event-topology.test.ts`, `count: 3`, motivo "fala SOBRE o GRANT do demo (H7) — não escreve catálogo". O guard varre `tests/**` e o arquivo do H7 carrega o token `GRANT`. Esconder o token (montar a agulha por partes) é **proibido**, porque é fugir de ratchet.
  9. **Emenda v2.2, R-S1:** `tests/helpers/o6r07c-census.ts`, **uma** linha nova em `CURINGAS_ACEITOS`, para `EVENT_TYPE_PATTERN.test(type)`. Isso é validação de FORMATO do `event.type` (A10 → 422), não despacho; o despacho é o mapa literal enumerável (T8). Norma: `docs/revisoes/TRACCAR/B-TRC-02-emenda-v2.2-escopo.md` §5.1 e §5.2.
  10. **Emenda v2.2, R-S2:** `tests/san3-05-runtime-role-guard-db.test.ts:1016`, literal `118` → `119`. É o número de tabelas de `public` com DML do papel de runtime; a única `CREATE TABLE` do bloco é `vehicle_telemetry_events`. Precedente: `c1485c94`, de 115 para 118.
  - **Renumeração das migrações (decisão do orquestrador, EO-1 no relatório do dev).** O carimbo `20260878000000` previsto no plano foi tomado pelo `B-SAN3-02` (`20260878000000_invoice_complementary_title`, hoje na `main` pelo #448, `079332a5`). Pela linha 3 do gate do §8 do plano ("senão renumerar e anotar"), conferida no passo 0, linha 3, do relatório do dev, as migrações do bloco são A = `20260879000000_vehicle_telemetry_events` e B = `20260880000000_validate_receipt_message_kind_check`. Toda referência do plano (rollback, `_prisma_migrations`, testes G, mutações, item (ii) do inspetor) passa a usar os nomes novos.
  - **O que a emenda v2.2 PROÍBE** (soma ao §7.4): editar `tests/o6r07c-census-guard.test.ts` e `scripts/db-runtime-role.sh`; qualquer forma que esconda a validação do detector (`.exec(type)`, `RegExp` montada por partes, alias); mudar `EVENT_TYPE_PATTERN`; ajustar o 119 para outro valor.
- **`D-TRC02-CHAVE-DE-EVENTO` (desenho do planejador, plano v2 §6.5; DERIVADO, §A6; o §12 do plano manda registrar).**
  - **A chave:** `external_event_key` = SHA-256 hex de `"v1|<instance_key>|<device.uniqueId>|<event.type>|<eventTime ms UTC>|<alarm ou vazio>|<lat7 ou vazio>|<lon7 ou vazio>"`, com a coordenada da posição quando existe e está em faixa.
  - **Fica de fora** da chave e do digest: `event.id`, `positionId`, `position.id` e `receivedAt`.
  - **Por que a coordenada entra:** o `eventTime` dos eventos derivados de posição é o `deviceTime`. Um relógio travado no aparelho com duas transições de ignição dá dois `ignitionOn` no mesmo milissegundo. Com a coordenada na chave, só colidem eventos de conteúdo idêntico, que são a mesma entrega (`duplicate`).
  - **Consequência para o `B-TRC-03`:** ele reusa `computeTraccarEventKey` e precisa da posição por `positionId` para os eventos derivados de posição (H-11).
- **`D-TRC02-Q2-GRANT-SO-NO-DEMO` (Q2 = SIM da `D-TRC02-RESPOSTAS`; o confinamento é desenho do planejador, plano v2 §5.5; o §12 manda registrar).**
  - **O que entra:** `GRANT EXECUTE ON FUNCTION public.auth_login_candidates(text) TO erp_runtime` existe **só** em `scripts/traccar-dev-demo.mjs`, dentro de `if (WITH_WEB)`, como passo nomeado executado como `postgres`.
  - **Produção não muda:** o passo 5 do runbook (`docs/deployment.md`) continua sendo ato do dono.
  - **Por que o confinamento é testado:** a função é `SECURITY DEFINER` e lê usuários, organizações e credenciais de todas as organizações. O plano registra que o dono recebeu esse contexto depois de responder, e a revisão de 19/10 mudou só a Q1.
  - **As travas:** a H7 (a agulha em exatamente um arquivo; `tests/**` varrido; o próprio arquivo excluído), o guard 8 e as mutações M-E34, M-E35 e M-E50.
  - **Pendência:** resolve a `P-TRC-DEMO-LOGIN-SEM-ORG-INERTE`.

- **Complemento da `D-TRC02-ESCOPO` — emendas v2.3 e v2.4 (2026-10-20, orquestrador).**
  - **v2.3** (resposta ao parecer DESFAVORÁVEL do DBA, achado D1): a migração `20260879000000_vehicle_telemetry_events` passa a ser uma transação explícita (`BEGIN;`/`COMMIT;`). O rodapé de rollback tem a guarda em primeiro lugar e roda com `psql -v ON_ERROR_STOP=1 --single-transaction`. Entra o drill `tests/traccar-event-migration-drill-db.test.ts` (k = 1..17, pelo CLI real do Prisma). O DBA re-mediu e deu FAVORÁVEL em `46dd99d1`.
  - **v2.4** (CI vermelha na guarda de acessos do B-SAN3-05):
    - `tests/san3-05-acessos-de-plataforma-guard.test.ts` entra no PERMITIDO só para o mapa `NOVAS` (7 chaves do B-TRC-02, uma delas o `×1→×2` do B-TRC-01) e para o literal L0 (`111→112`).
    - Edição em `traccar-ingestion.service.ts`: sai a instanciação morta de `PrismaFieldLocationRepository(tx)` no evento.
    - Entra 1 caso -db para `listByVehicle`.
    - O gerador, os `WRAPPERS` e o `src/database/rls.ts` ficam intocados (0 bytes de diff).
  - Planos em `docs/revisoes/TRACCAR/B-TRC-02-emenda-v2.3.md` e `-v2.4-acessos.md`.

- **`D-TRC02-MIGRACAO-TRANSACAO-EXPLICITA` (2026-10-20, emenda v2.3 do `B-TRC-02`, desenho do planejador aceito pelo orquestrador; §A6).** a migração `20260879000000_vehicle_telemetry_events` do B-TRC-02 passa a transação explícita (`BEGIN;`/`COMMIT;` no próprio arquivo), pelo mesmo mecanismo medido no B-SAN3-02 (C2-01): o `prisma migrate deploy` 7.8 executa sentença a sentença em autocommit. O down é manual, transação única, com a guarda antes de qualquer DROP. A propriedade é presa por drill com o CLI real, falha injetada após cada sentença (k = 1..17). Recomendação de regra geral, a decidir pelo dono: migração nova com mais de uma sentença e só DDL transacional leva `BEGIN`/`COMMIT` e drill por prefixo; migração com `CONCURRENTLY` fica sozinha no arquivo e declara a não-atomicidade.

- **`D-TRC02-C10-EVENTO-SEM-DESPACHO-GUARDA` (decisão do dono, 2026-10-21).** Palavras do dono: ***"1=a"***, em resposta à pergunta do orquestrador sobre o C-10, feita junto com o NÃO da Q1, como manda o §Q1.6 do plano.
  - **A pergunta:** o evento da viatura (alarme, SOS, ignição, cerca virtual) que chega com a viatura vinculada e SEM despacho segue a regra da Q1?
  - **A decisão:** opção A, **guardar**.
  - **Efeito:** o evento fica gravado para a viatura, sem pessoa. Nenhuma tela o exibe; exibir fica para o `B-TRC-04`, sob `P-TRC02-LGPD-TELEMETRIA-SEM-DESPACHO`. O código já se comporta assim (C-10/E8 do plano v2), e nada muda.
- **`D-MIGRACAO-COM-TRANSACAO-EXPLICITA` (decisão do dono, 2026-10-21).** Palavras do dono: ***"3=aprovo"***, à regra geral recomendada pelo planejador do `B-TRC-02` (emenda v2.3) depois de a mesma classe de defeito aparecer em dois blocos seguidos (`B-SAN3-02` C2-01 e `B-TRC-02` D1).
  - **A regra:** toda migração nova com mais de uma sentença, e só de DDL transacional, leva `BEGIN;`/`COMMIT;` no próprio arquivo e um drill por prefixo (falha injetada após cada sentença, pelo `prisma migrate deploy` real).
  - **Exceção:** migração com `CONCURRENTLY` fica sozinha no arquivo e declara a não-atomicidade.
  - **Guard de CI:** um guard reprova migração nova que viole a regra. Ele é implementado por um bloco de ferramenta (regra (1) de `D-GOV-PROPORCIONAL`), dono a nomear; até lá, vale como regra do planejador e do DBA. As migrações antigas seguem pela `P-MIGRACOES-ANTERIORES-SEM-TRANSACAO-EXPLICITA`.
  - **Guard entregue (2026-10-25, `B-GUARD-MIGRACAO`, PR #458, ramo `chore/guard-migracao-transacao`; dono do bloco nomeado pelo orquestrador, dev Claude Opus por *"vc cobre o codex nessa rodada"*):** `scripts/migration-transaction-guard.mjs`, lido pelo `npm test` via `tests/migration-transaction-guard.test.ts`. Regras G0–G7; fronteira `20260878000000`; lista congelada `ANTERIORES` de 112 nomes, que só encolhe; a única exceção é a estrutural (DDL não transacional sozinha, sem `BEGIN`/`COMMIT`, com `-- NAO-ATOMICA: <motivo ≥ 20 caracteres>`) — sem marcador genérico (Q1); o drill é exigido pela existência nomeada (G6, Q2); o drill genérico por prefixo fica para o `B-DRILL-GENERICO-POR-PREFIXO` (Q3, `P-DRILL-GENERICO-POR-PREFIXO`). Respostas do dono às Q1–Q5: *"Aceito as recomendações"* (24/10).

## D-SAN3-04B-PAINEL-PROPRIO (decisão do dono, 2026-10-21) — Financeiro e Estoque usam o próprio painel; a matriz segue o código

- **Pergunta do orquestrador (§A2, conflito matriz × catálogo):** *"Financeiro e Estoque: a RBAC_MATRIX promete a eles um painel geral com
  recorte, mas hoje cada um abre direto o próprio painel (/finance e /inventory). O que vale?"* Opções: "Ajustar a matriz (Recomendado)" —
  só registro, o item 12 fecha; ou "Fazer o painel com recorte" — `dashboard:read` aos dois + painel recortado, bloco de permissão com junta.
- **Resposta literal do dono:** ***"Ajustar a matriz (Recomendado)"***.
- **Fatos medidos em `origin/main` `539b078e`:**
  - `RBAC_MATRIX.md:34` dava `scoped` a `finance` e `inventory` no "Dashboard and operational overview";
  - `src/modules/core-saas/permissions/catalog.ts`: os blocos `finance` e `inventory` não têm `dashboard:read`;
  - `tests/dashboard-profile-permissions.test.ts`: 4/4 verdes — a rota inicial de cada perfil é a primeira permitida pelo catálogo
    (Financeiro → `/finance`, Estoque → `/inventory`), entregue pelo `B-DASH-PERFIL` (PR #446);
  - `tests/dashboard-summary.test.ts`: o caso "[permissao] … sem dashboard:read retornam 403" usa o papel `finance` (403 no painel geral é o esperado).
- **Consequência:**
  - `RBAC_MATRIX.md:34`: `finance` e `inventory` passam de `scoped` para `none`, com nota na seção Notes;
  - o **item 12 do portão** (`PLANO_SAN3.md`) fecha: a home não abre mais em 403, e o painel geral deixa de ser promessa para esses dois papéis;
  - a `P-027` continua ABERTA, com o mesmo dono `B-SAN3-04b`, só no que sobra: chaves órfãs do catálogo e o apelido `os.read` no front
    (emenda C2-04), e o texto do `docs/navigation-matrix.md`, que ainda concede o Dashboard a `finance`/`inventory`;
  - a `P-SAN3-04A-DASHBOARD-SCOPED` deixa de contar com "+2" (Financeiro e Estoque); segue com N = 1 (`field_technician`).
- **Derivado pelo orquestrador (§A6), não dito pelo dono:** o valor `none` na célula (a capacidade "painel geral" não existe para esses papéis)
  e a redação das emendas acima. Corrige-se numa linha se o dono preferir outra palavra.
## Registro de 24/10/2026 — o topo é do Claude

- **`D-TOPO-E-O-CLAUDE` (decisão do dono, 2026-10-24).** O dono determinou: *"vc faz 1.1 Auditar a reprovação e planejar o conserto, sempre trocar o astra por vc. esgota o codex rapido e vc tambem cobre que cair por limite. retorne o plano antes de começar para aprovação"*. Ao receber o plano, aprovou: *"1- 60 uss. 2- nao. 3-sim. aprovado, pode começar, meu filho!"*
  - **Consequência derivada, declarada (§A6):** o papel de topo do §C7.6 — plano inicial do bloco e, em toda reprovação de junta, auditoria mais plano de resolução — passa a ser do Claude (`planejador-mestre`), nunca do Codex Astra. Braço que cair por limite é coberto pelo Claude, com a substituição declarada no artefato e na ata.


## D-SAN3-20-CHEQUE-SO-PELA-COMPENSACAO (decisão do dono, 2026-10-21; aplicada em 2026-10-24)

- **Resposta literal do dono:** ***"A: só pela compensação (Recomendado)"***.
- A opção A fecha as duas portas paralelas: `/financial-titles/:id/pay` e `POST /financial-entries` recusam
  `payment_method=check` com `422 cheque_required`. Um cheque que liquida título é registrado com `title_id` e
  somente a compensação (`/cheques/:id/clear`) baixa título e caixa na mesma unidade; o bounce restaura ambos.
- Esta decisão revê em `D-Ω4-7-NO-TITLE` apenas a frase que mandava liquidar cheque por `payTitle(check)`.
  Preserva `D-Ω4-7-COMPETENCIA-CLEAR`, `D-Ω4-7-BOUNCE-NEW-ENTRY`, o money gate e a regra de valor compensável.
- **Limite explícito:** a garantia é por linha de cheque. Duplicidade do mesmo instrumento físico permanece em
  `P-SAN3-20-CHEQUE-FISICO-DUPLICADO` e exige decisão/migração próprias.
- **Mecanismos fixados:** toda escrita em `cheques` é condicionada ao estado que a autoriza; toda escrita na linha
  do título é CAS do estado lido — nenhuma leitura prévia decide sozinha. A ordem de travas é período → cheque →
  lançamento → título; nenhum caminho toma título antes de cheque.
- A migração `20260881000000_cheque_title_link` aplica `D-MIGRACAO-COM-TRANSACAO-EXPLICITA` com `BEGIN`/`COMMIT` e o
  drill por prefixo (`tests/cheque-title-link-migration-drill-db.test.ts`, k = 1..3). **Nota (§A7):** em 2026-10-24 essa
  decisão ainda **não está na `main`** (`git grep` em `origin/main@7ab2fe71` → vazio); ela existe, aprovada pelo dono,
  no ramo do PR #454 (`38504427`, `decisoes.md` l.3875-3878). O bloco a segue por ser a regra aprovada, citando a ref.
- **Evidência das duas regras de mecanismo:** a enumeração dos writers do §2.5 do plano
  (`docs/revisoes/SAN3/B-SAN3-20-plano.md`, E1–E8: linha de título e linha de cheque, com o predicado antes/depois) e
  as barreiras T-K10a/b/c e T-K11a/b/h (`docs/revisoes/SAN3/B-SAN3-20-dev.md`).
- **Conflito registrado:** a frase antiga do `REGISTRO-SAN3-CONFLITOS` sobre `D-Ω4-7-NO-TITLE` fica resolvida por
  esta decisão; não foi apagada nem reordenada.


## B-SAN3-12 — web financeiro: baixa, conta com extrato e conciliação (decisões do dono, 24/10 e 25/10/2026; registradas no PR do 12a)

Plano v3 (final) do `planejador-mestre` (Fable): `docs/revisoes/SAN3/B-SAN3-12-plano.md`; críticas `-critica-r1.md` e `-critica-r2.md`.

- **`D-SAN3-12-TRES-OPCOES` (24/10, ~17:10).** Resposta literal: ***"Aprovo as 3"*** — as 3 aparências da maquete
  `B-SAN3-12-financeiro-baixa-conta-conciliacao-3opcoes.html` são entregues todas (12b e 12c).
- **`D-SAN3-12-SERVIDOR-RECUSA-E-DIRECIONA` (24/10).** Literal: ***"server recusa, mas ja direciona para trocar a vinculacao do
  cheque por outro meio de pagamento e isso requer privilegios altos, no geral o usuario pege autorizacao e o superior analisa"***.
  Consequência: `/pay` de título com cheque vinculado pendente → `422 title_has_pending_cheque` com o próximo passo no corpo;
  `POST /cheques/:id/unlink-title` com `cheques:unlink_title` (Administrador) + justificativa + auditoria Crítica.
- **`D-SAN3-12-DESFAZER-CONCILIACAO` (24/10).** Literal: ***"admin, mas deve existir a opcao do financeiro receber esse
  privilegio"***. Consequência: `financial_entries:unreconcile` (Administrador) e a política da organização
  `finance.unreconcile_delegated_to_finance` que o Administrador liga.
- **`D-SAN3-12-QUATRO-PERGUNTAS` (24/10, ~20:00).** Literal: ***"Aceito as 4 (Recomendado)"*** — 3 PRs (12a → 12b → 12c); troca da
  vinculação na v1 = admin com justificativa + auditoria crítica, sem fila; desfazer delegável por política, com emenda na
  `RBAC_MATRIX.md` e no `APPROVAL_LIMITS.md`; `ChargesPage`/`PaymentsPage` saem no `B-SAN3-24`.
- **`D-SAN3-12-CHEQUE-VALOR-EXATO` (25/10, ~00:55).** Literal: ***"Só cheque do valor exato (Recomendado)"*** — o cheque só se vincula
  ao título se o valor for igual ao saldo aberto; pagamento misto fica para bloco seguinte (`P-SAN3-12-PAGAMENTO-MISTO-CHEQUE`).
- **`D-SAN3-12-CANCELAR-VINCULADO-E-TROCA` (25/10).** Literal: ***"Mesmo privilégio da troca (Recomendado)"*** — cancelar/excluir cheque
  vinculado só depois do desvínculo (`422 cheque_linked_unlink_first` para todo ator).
- **`D-SAN3-12-MIGRACAO-DE-DADOS-PERMISSOES` (25/10).** Literal: ***"Autorizo (Recomendado)"*** — o 12a toca `prisma/migrations` só para a
  migração de DADOS `20260882000000_grant_finance_unreconcile_and_cheque_unlink_permissions` (aditiva, `BEGIN`/`COMMIT`, drill).
- **Conflito registrado ANTES de consolidar (§A2, `P-SAN3-12-RBAC-MATRIX-128-CONFLITO`).** A linha da `RBAC_MATRIX.md` sobre a
  conciliação dizia *"reusa a perm — sem permissão nova"*, e a do cheque *"vincula/desvincula `title_id` SÓ enquanto
  'registered'"*. As decisões acima as superam (desfazer exige `financial_entries:unreconcile` ou a política; desvínculo só pelo
  `unlink-title`; vínculo só do valor exato; cancelar/excluir vinculado → `cheque_linked_unlink_first`). O texto antigo não foi
  apagado em silêncio: a emenda do 12a reescreve as duas frases citando esta entrada.
- **Declarado pelo dev do 12a (§A6), não dito pelo dono:** o `details` dos 422 sai pelo controller do próprio módulo (o envelope
  comum `core-saas/routes/http.ts` não muda); o `400 bounce_reason_required` (R-res-2, "requisito v3") e os `400 invalid_group_by`
  / `invalid_from` / `invalid_to` do agregado ficam FORA da lista de 32 do que a tela traduz; o vínculo não toma a trava de
  período (a ordem é título → cheque, sem ciclo com o `clear`, medido no `-db`).

### B-SAN3-12a — Emendas E1 e E1-bis (2026-10-25): leituras do planejador dentro de respostas já dadas pelo dono (não são decisões novas)
- **D1** (E1.F1): o `PATCH /cheques/:id` que tira ou troca o título responde 403 sem `cheques:unlink_title` e **422 `cheque_linked_unlink_first`** com
  ele — a única porta que tira o vínculo é o `unlink-title`. Dentro da Q2 aceita (*"Aceito as 4 (Recomendado)"*: o Administrador desvincula com
  justificativa obrigatória e auditoria Crítica) e de *"Mesmo privilégio da troca (Recomendado)"*.
- **A26** (E1.F9): o `bounce` de cheque vinculado exige motivo (`400 bounce_reason_required`), fora da lista de 32 da tela.
- **A27** (E1-bis): toda escrita de cheque cuja guarda lê o título leva o título LIDO no `WHERE` (1º vínculo, `cancel`, `delete`; 409 se mudou).
  Faz a regra do dono valer também sob concorrência; não concede nem tira privilégio de ninguém.
- **F5** (E1.F5): `super_admin` e `platform_admin` recebem as 2 permissões por construção (mesma referência do catálogo) — o snapshot passa a dizê-lo.
- **A30** (ciclo 2, plano de resolução do `planejador-san312a-c2-fable`, E2.2; implementado por `dev-san312a-c2-opus`): a justificativa do
  desvínculo só aceita texto bem-formado — sem U+0000, sem surrogate isolado, sem controle C0 salvo TAB/LF/CR, sem DEL → `400 invalid_justification`.
  Leitura do planejador (§A6), não decisão do dono: integridade do rastro do ato privilegiado; não muda dinheiro nem permissão. Se o dono
  preferir só U+0000 + surrogates (o que o jsonb recusa), a classe C0 encolhe numa linha (`JUSTIFICATION_FORBIDDEN_CONTROL`, `cheque.service.ts`).

## D-SAN3-13-SCOPE-ASSIGNED (decisões do dono, 2026-10-24; Emenda E2 do planejador, 2026-10-25) — "Minhas OS" só com as OS abertas do técnico, imposto no backend

- **Respostas literais do dono:** às 5 perguntas do §13 do plano (24/10, ~19:40 BRT) — ***"Aceito as 5 (Recomendado)"***; à
  Q6 (quanto tempo uma OS concluída fica no aparelho; 24/10, ~22:45 BRT) — ***"Só as abertas"*** (Emenda E1). Dev do bloco:
  ***"vc cobre o codex nessa rodada"*** (Claude Opus, nível menor, declarado).
- **O que as 5 aceitam:** (1) a lista do técnico é imposta no backend (default do §10.7 do `PLANO_SAN3.md`); (2) o
  detalhe da OS e os sub-recursos continuam legíveis pelo técnico neste bloco, com pendência
  (`P-WO-LEITURAS-TENANT-WIDE-TECNICO`); (3) OS reatribuída com trabalho pendente fica visível com selo até drenar; (4)
  usuário de escritório no app vê só as OS dele (`scope=assigned`); (5) OS semente só existem no app de demonstração local.
- **Contrato (plano v3 §3 + E2):** `GET /api/v1/work-orders` — para o ator `actorMutatesAssignedOnly` o escopo é FORÇADO e é
  o predicado do guard de mutação (`assigned_operator_id` = user id OU = perfil de campo), sem o ramo `assigned_user_id`
  (lista = mutáveis); `scope=assigned` oferece o mesmo recorte a qualquer papel; os demais filtros intersectam.
  `openOnly=true` (E1) devolve só status fora de `WORK_ORDER_TERMINAL_STATUSES` (`completed`, `cancelled`, `rejected`,
  derivada de `WORK_ORDER_STATUS_TRANSITIONS`). Perfil por resolver ESTRITO: erro/ausência → `503
  WORK_ORDER_SCOPE_UNAVAILABLE`, nunca 200 encolhido; `sub` não-UUID → só o ramo user id.
- **Emenda E2 (planejador, 25/10 — resposta à falsificação F-1 do dev):** paginação em dois modos, excludentes, e o modo é
  DECLARADO: `paginate=cursor` em TODA página da caminhada (inclusive a 1ª), ordem `id desc`, `cursor` = `id` da última OS
  da página anterior (ausente na 1ª), `nextCursor` só no modo cursor. O modo offset (padrão, web) fica `created_at desc,
  code desc`, `nextCursor: null`. 400: `invalid_paginate`, `invalid_cursor_mode`, `invalid_cursor`,
  `invalid_cursor_offset`. Por quê: com o modo inferido da presença de `cursor`, a 1ª página saía em `created_at desc` e as
  seguintes em `id < cursor` — o B14-db mediu `FALTARAM=[2 ids]`, caminhada "completa", purga de OS ainda do técnico.
- **Precisão aceita na E2:** `OR: []` não é falso no Prisma 7 (medido no B17-db: devolvia a organização inteira) — sem id
  com forma de UUID no escopo, o repositório responde vazio sem consultar; nunca mandar `OR: []`.
- **App (plano v3 §4):** "Minhas OS" pede `scope=assigned&openOnly=true&paginate=cursor&limit=100` e caminha até
  `nextCursor == null`; só caminhada completa autoriza tirar do aparelho o que não veio, sob trava estática e relendo o
  store, retendo toda linha com trabalho pendente (ação na fila por 5 chaves, linha `pending`, blob de evidência,
  vistoria, material do prestador). Home: "Concluídas" → "A sincronizar" (nota 2 do §13, rótulo do planejador — o dono
  corrige numa linha). Nota 1 do §13: a OS atribuída "torta" (usuário X, perfil de Y — `Ω6R-QUA-004`) aparece para Y.
- **Fontes:** `docs/revisoes/SAN3/B-SAN3-13-plano.md` (v3 + E1 + E2), `B-SAN3-13-critica-r1.md`, `-r2.md`,
  `B-SAN3-13-medicao.md`, relatório do dev `B-SAN3-13-dev.md`.

## D-REGISTRO-DONO-2026-10-26-A-27 (2026-10-27) — demo, ferramentas de IA e registro externo do Kryos

- **Natureza:** decisões do dono de 26 e 27/10 registradas pelo orquestrador; onde não há fonte literal nesta tarefa, a formulação abaixo é **registro do orquestrador**, não citação atribuída ao dono.
- **Demo ao sócio nesta semana:** registro do orquestrador — a demonstração ao sócio ocorre nesta semana e será completa, ao vivo.
- **Divisão de ferramentas:** registro do orquestrador — o Codex fica no desenvolvimento; o Antigravity fica na demo.
- **Revendedor de IA:** decisão literal do dono: *"desisto, nao vale o risco"*. Consequência registrada: não usar revendedor de IA.
- **Kryos:** registro do orquestrador — o Kryos será todo em TypeScript e o MVP terá somente Carel. Este item é apenas registro: o Kryos pertence a outro repositório e não amplia o escopo do ERP Techsolutions.

## D-REGISTRO-PORTEIRO-PR-464 (2026-10-27) — ressalvas documentais e contagem das pendências

- **Ref medida:** diff `c9a2d036..f7922ab7`, PR #464, em `agent-orchestration/controle/pendencias.md`.
- **Corpo × diff:** o corpo do PR citou 1 pendência nova (`P-CHK-EDITOR-GRADE-ESTREITA`); o diff abriu **9** cabeçalhos:
  1. `P-CHK-RUN-SNAPSHOT-IMUTAVEL`;
  2. `P-MOBILE-RUN-SO-NO-APARELHO`;
  3. `P-DB-TIMEZONE-UTC`;
  4. `P-B-SAN3-22-FRONT-TOKEN-E-3-APARENCIAS`;
  5. `P-B-SAN3-22-CI-DB-SUITE`;
  6. `P-CHK-EDITOR-GRADE-ESTREITA`;
  7. `P-CHK-EDITOR-LEITURAS-B`;
  8. `P-CHK-COMPONENTES-EMPATE-ORDER-INDEX`;
  9. `P-FRONT-TESTE-DE-INTERACAO`.
- A contagem descreve cabeçalhos abertos pelo diff; `P-B-SAN3-22-FRONT-TOKEN-E-3-APARENCIAS` já nasceu marcada como resolvida no próprio PR.
- A suíte `checklist-template-lock-db` foi medida no job `backend` 121975457986 (`ok 576` a `ok 586`), não no `backend-postgres`; a ata e o briefing do bloco foram corrigidos sem fechar `P-B-SAN3-22-CI-DB-SUITE`.
- **Ressalva 4 do porteiro do #464:** executar `DEEP_CLEAN=1` somente quando nenhuma junta estiver rodando, porque `image prune -af` apaga as imagens `postgres:16` e `redis:7` usadas pelas cadeiras.

## D-REGISTRO-RODADA-2026-10-24-A-26 (2026-10-26) — conciliações factuais dos porteiros, gate e ordem do B-SAN3-22

- **Natureza:** registro de fatos já decididos/medidos; não cria regra de produto nem atribui fala nova ao dono.
- **Divergência §A2 — início do B-SAN3-22:** o porteiro do #460 escreveu que o bloco só começaria depois do #461 (`~/erp-pausa-2026-10-03/revisoes/porteiro-460-parecer.md:154-165`). Prevalece a resposta do dono à Q4 (b): seletor antes, com válvula; o bloco do seletor corre em paralelo ao **backend** do 22, que não depende dele (`~/erp-pausa-2026-10-03/planos/B-SAN3-22-plano.md:432-433`). Resolvido: o backend segue em paralelo; a tela consome o seletor do #461, ou usa a válvula do plano (só o hook `useScreenAppearance("checklist-editor")`, padrão A, sem menu) se o seletor não estiver na `main` quando o 22 chegar à junta. Fato posterior: o #461 entrou na `main` em `b2f8e6cf` (`git log origin/main`), e a válvula deixou de ser necessária.
- **Régua do gate:** a tabela numerada do `PLANO_SAN3.md` tem 56 linhas; o painel usa 62 porque soma os **56 bloqueantes de código** (§4.1) aos **6 atos do dono** (§4.2), que estão dentro do gate. Medição: `Select-String '^\|\s*(\d+)\s*\|' docs/revisoes/SAN3/PLANO_SAN3.md | Measure-Object` → `Count: 56`; `Kpis/kpis-latest.json:59` declara `56 + 6 = 62`; `PLANO_SAN3.md:27,37,92,186` declara a mesma composição. Não há seis linhas faltantes e `Kpis/*` permanece intocado neste PR.
- **Contagem do #460:** o corpo dizia 10 pendências novas; o diff registrou 11 cabeçalhos. É ressalva documental, sem perda de rastreabilidade (`~/erp-pausa-2026-10-03/revisoes/porteiro-460-parecer.md:108,170-175`).
- **Fechamentos do #459 — 2 e não 3:** o porteiro do #459 pediu apensar o fechamento de três pendências (`porteiro-459-parecer.md:145,197`); a ata `J-B-SAN3-12a.md:39-41` autoriza o porteiro a fechar só duas, com o critério medido pela junta (`P-SAN3-12A-PLANO-FALSIFICADO-ESCOPO`, C3 item 3; `P-SAN3-20-DELETE-TITULO-COM-CHEQUE`, C4b item 1). Prevalece a ata: a `P-SAN3-20-DESVINCULAR-DEPOSITADO` segue ABERTA, porque o critério dela (fluxo seguro para `deposited` com título já pago) não foi medido.
- **Cadeira (a) do TRC-02 ciclo 2:** o `a-opus` de `00-quedas.md` não existiu (nenhum arquivo em `votos/B-TRC-02-ciclo2/`; `PLANO-RODADA-2026-10-24.md:81`); a cadeia corrigida está na ata `J-B-TRC-02-ciclo2.md`.
- **Corpo do #454 defasado:** ficou com “DBA re-medindo”, `462/462` e sem citar a emenda v2.4 no escopo; o código/merge entregue foi revalidado, portanto a divergência é documental e BAIXA (`~/erp-pausa-2026-10-03/revisoes/porteiro-456-454-parecer.md:12,71-72,103`).

## D-SAN3-12C-ABERTURA-E5 (2026-10-28) — B/C usam dados reais; KPI fica no marco #473

- **Natureza:** versionamento da Emenda E5 planejada por `planejador-san312c-abertura-astra`; este DEV apenas registra e executa, sem criar decisão de produto.
- **Ref medida:** `origin/main` = `3c27f1bf3177d2778bdcfb0dfafd57186780efbc`; ramo `feat/web-financeiro-aparencias-b-c`, worktree isolado `~/w-san312c`.
- **Interpretação §A2 declarada:** a maquete governa intenção/layout, mas valores ilustrativos, agência/número inexistentes e lista inversa de cheques não autorizam cálculo local, placeholder, UUID, mock ou N+1. A implementação usa somente contratos reais e estados honestos; as duas lacunas de dado têm pendências nomeadas.
- **KPI:** `Kpis/**` permanece fora do PR funcional. O PR #473 fica em rascunho e recebe o 12c somente após merge + porteiro, pelo loop de marco vigente, com SHA/CI/contagens obtidos por comando.
- **Régua:** apresentação e testes → um revisor independente + `cognicao-visual` + CI verde. Se surgir alteração de autorização, payload de escrita, CAS, idempotência, cálculo ou integridade, suspender, emendar/revisar o plano e reclassificar para junta completa.

## D-SAN3-12C-VISUAL-CICLO2 (2026-10-30) — leituras do DEV na correção visual de B e C

- **Natureza:** interpretação do DEV (`dev-san312c-visual-opus`, Claude Opus, nível menor declarado), declarada como tal; não é decisão de produto. A ordem de refazer o visual é do dono: *"o visual vai ser refeito amanha com vc quando seu limite voltar, o codex nao tem a manha para fazer o visual."*
- **Ref medida:** referência `financeiro-baixa-conta-conciliacao-3opcoes.reference.html` (E5.0), renderizada e medida em 1280, 1366 e 1440 px.
- **Hover das abas na biblioteca:** `.pat-os-tab:hover` vale para toda tela que usa as abas. A E5.3 pede seletores escopados em `app.css`; o mandato desta correção manda o estilo nascer na biblioteca. Valeu o mandato, porque o acréscimo não muda o repouso nem o ativo. Se o revisor preferir o escopo, são duas linhas.
- **Marcas "falta no backend" da maquete:** não entram no produto. Meses por conta e dias vêm de `GET /financial-entries/aggregate` (`B-SAN3-12a`), que nasceu depois da maquete.
- **Mês ou dia sem bucket:** a coluna aparece, sem barra e com "—". O agregado devolve só o que existe no período pedido; a tela não publica R$ 0,00 para o que o servidor não devolveu.
- **`ColumnBars` dentro de `DayBars.tsx`:** a lista fechada da E5.3 não autoriza arquivo novo em `components/charts/`. O componente fica no arquivo permitido e é registrado na biblioteca.
- **Conta desativada no trilho:** o hook de contas só busca o saldo das ativas e não está na lista da E5.3. O `FinanceiroPage` consulta o `/balance` das desativadas, só na B; mesma rota e mesma permissão de leitura, nenhuma escrita.
- **Gatilho de reclassificação (E5.1):** não ocorreu. Autorização, payload de escrita, CAS, idempotência e cálculo de saldo ou agregado ficaram intactos; o `ConciliarForm` é o mesmo, só muda o lugar onde é mostrado. O `onDone` passou a não fechar o formulário de outra linha (R-C).
## D-CODEX-DUAS-CONTAS (decisão do dono, 2026-10-28) — duas contas do Codex em paralelo

- **Fala literal do dono:** *"usar as duas contas do codex"*.
- **Leitura do orquestrador, declarada (§A6):** a conta 1 e a conta 2 (`CODEX_HOME=~/codex-conta2`) podem executar uma tarefa cada, em paralelo; o lançador distingue `-Conta 1|2`.

## D-ANTIVIRUS-CLAMAV (decisão do dono, 2026-10-28) — ClamAV em container para a varredura de evidência

- **Fala literal do dono:** *"autorizo usar o ClamAV num container"*.
- **Consequência:** o item 27 do portão usa ClamAV em container para varrer evidências; GuardDuty fica descartado por agora.
- **Aplicação no B-AV-REAL (2026-10-30, plano v2):** o PR de código toca segurança e abre conexão TCP de saída, portanto segue junta completa com inspetor + 3 cadeiras unânimes no fluxo `D-JUNTA-FLUXO-RAPIDO`. A autorização do dono resolve a escolha do ClamAV em container; não autoriza provisionamento AWS, ativação em ambiente alvo nem deploy de produção, que continuam sujeitos ao ato do dono e aos gates de custo/produção. Medido na base `origin/main@264c3760` (merge do #475).

## D-KPI-2810-ADIADO (decisão do dono, 2026-10-28) — marco de KPI de 28/10 adiado

- **Fala literal do dono:** *"vamos adiar o kpi de 28/10, no proximo bloco fazemos"*.
- **Estado medido em 29/10:** o PR #473 (`chore/kpi-marco-2026-10-28`, Codex conta 2) permanece em rascunho; a fonte de registro o associa ao `B-SAN3-12c`.

## D-TOPO-CODEX-12C (decisão do dono, 2026-10-28) — exceção de modelo para plano e desenvolvimento do 12c

- **Falas literais do dono:** *"coloque o codex no topo para escrever o plano do bloco 12c"* e *"o dev do 12c pode fazer com o codex"*.
- **Aplicação registrada:** plano E5 no Codex GPT-6 Astra (`-Topo`, conta 1) e desenvolvimento no Codex GPT-5.6 Sol, em razão do limite do Claude. Esta foi uma exceção específica ao `D-TOPO-E-O-CLAUDE` de 24/10.
- **Estado medido em 29/10:** o PR #474 está aberto no head `33bde2ee`; o visual ainda será refeito pelo Claude, conforme a decisão posterior abaixo.

## D-FUSO-SAO-PAULO (pedido do dono, 2026-10-29) — horas apresentadas no fuso de São Paulo

- **Fonte:** seção de 29/10 de `REGISTRO-PENDENTE.md`; ela registra o pedido, mas não traz uma fala literal para transcrição.
- **Preferência de comunicação:** toda hora mostrada ao dono em mensagens, painéis e avisos usa o fuso de São Paulo (UTC−3), com o fuso identificado quando houver risco de ambiguidade.
- **Leitura do orquestrador, declarada (§A6):** a preferência muda a apresentação ao dono, não timestamps canônicos persistidos nem evidências técnicas que precisem permanecer em UTC.

## D-KRYOS-MWAPI-ESQUECIDOS (decisão do dono, 2026-10-28) — Kryos e mwapi saem das decisões pendentes

- **Fala literal do dono:** *"esqueça kryos, mwapi"*.
- **Consequência:** Kryos e mwapi não seguem como alternativas ou decisões pendentes; o registro histórico da descontaminação Kryos permanece preservado.

## D-JUNTA-FLUXO-RAPIDO (decisão do dono, 2026-10-30) — três níveis, uma votação, um conserto, sem loop

- **Falas literais do dono:** *"eu nao quero ficar vulneravel, tambem nao quero ficar atrasado por causa de juntas desnecessarias, quero aceleração no desenvolvimento, refatore o plano"*; *"nao quero refazer cadeiras, quero encontrar e resolver o problema sem ficar num loop, se for necessario se refaz uma cadeira, quero seguir um fluxo rapido"*; e, sobre o plano refatorado, os três níveis e o fluxo rápido, *"aprovo e siga"*.
- **Contrato aprovado:** junta completa para dinheiro, vazamento entre organizações, permissão, perda irreversível de dado ou superfície externa; revisão reforçada para backend/migração simples/tela que apenas mostra dinheiro; revisão simples para telas, textos, registro e ajustes pequenos. A trava automática sobe o risco em modo fail-closed.
- **Fluxo:** pré-revisão; uma junta com lista completa e comandos; triagem; um único conserto por agente distinto; conferência independente; merge e porteiro. Só se refaz a cadeira afetada quando o conserto amplia regra de dinheiro/permissão/isolamento ou um defeito grave persiste. Auditoria do topo fica reservada a defeito grave ou decisão de desenho.
- **Risco assumido e mitigação:** um conserto pode criar defeito novo não visto pelas cadeiras; CI inteiro, verificador, trava automática e varredura final mitigam o risco.

## D-CODEX-PRIMEIRO-TELAS-E-PLANOS-NO-CLAUDE (decisão do dono, 2026-10-30) — Codex primeiro; telas e planos no Claude

- **Falas literais do dono:** *"o visual vai ser refeito amanha com vc quando seu limite voltar, o codex nao tem a manha para fazer o visual."*; *"o 	Plano do B-SAN3-24 tambem nao confio no codex, fica para vc amanha"*; e *"quero que vc priorize o uso dos codex(as duas contas), somente as tarefas que requeiram claude vc pode fazer. tarefa principal é orquestração. mas por exemplo as telas devem ser feitas no claude desing."*.
- **Aplicação:** priorizar as duas contas do Codex nas tarefas que não requeiram Claude; telas ficam no Claude. O refazimento visual do `B-SAN3-12c` e o plano do `B-SAN3-24` ficam no Claude, conforme as falas específicas de 29/10.
- **Leitura do orquestrador, declarada (§A6):** planos de bloco e auditorias também ficam no Claude, porque o dono não confiou ao Codex o plano do `B-SAN3-24` e o plano do `B-AV-REAL` feito no Astra voltou na revisão. O dono pode corrigir esta extensão em uma linha.
- **Conciliação declarada (§A2):** o plano E5 e o desenvolvimento do `B-SAN3-12c` já feitos pelo Codex permanecem como fato histórico; a decisão posterior rege a distribuição seguinte.

## D-COBRANCA-ASSINATURA-FRANQUIA (decisão do dono, 2026-10-30) — assinatura com franquia, excedentes e visão de custo

- **Falas literais do dono:** *"1=nao, 2 -cubra, 3=sigo a recomendação, 4= a plataforma paga a nuvem o preço pago por cada cliente é a assinatura com um limite de usuarios e espaço do db utilizado(tem uma franquia, mas se passar paga), mas o biling da plataforma mostra o gasto total de cada cliente, de rupo ou globais para permitir açoes certas da plataforma."*; *"vamos alinhar a cobrança, nada de deixar pedencias"*; *"vamos cobrar planos(3), e rastreamentos de veiculos com dois planos. 1=recomendação, 2 = recomendação, 3=recomendação, 5 recomendação+o cliente ver um grafico de pizza com o limite contratado e gasto, 5 recomendação mas ja deixar o canal do gateway e nota pronto, esperando a api externa,6=recomendação, 7=so o plano e uso da franquia de espaço, usuarios e se esta em dia"*; e *"Quantidade de planos: docs/02-mapa-modulos.md vale o que esta la."*.
- **Contexto das sete recomendações registrado na fonte:** (1) retirar da tela e das rotas a cobrança por custo mais markup, manter as tabelas sem uso novo e usar margem por cliente com alerta; (2) planos cadastrados pela plataforma, com limites de usuários e espaço, preço mensal, excedente por usuário e por GB e ajuste por organização; (3) contar todo usuário ativo, inclusive técnico, pelo maior número do mês, sem bloquear ao exceder; (4) medir banco e arquivos por estimativa diária e mostrar o gráfico de pizza de contratado × gasto; (5) demonstrativo mensal com baixa manual, deixando gateway e nota prontos sem chamada externa; (6) grupo econômico; (7) o cliente vê somente plano, uso da franquia e situação de pagamento.
- **Correção registrada:** valem os 4 planos de `docs/02-mapa-modulos.md`: Starter, Professional, Business e Enterprise; rastreamento conserva dois planos.
- **Leitura do orquestrador, declarada (§A6):** o primeiro "5" da resposta às sete perguntas corresponde à pergunta 4.
- **Conflito registrado (§A2):** o conflito com `src/modules/cloud-charges`, `docs/architecture.md:65`, `docs/cloud-cost-allocation.md` e `docs/modules.md:111`, que descrevem markup, está em detalhamento na emenda do `B-SAN3-03`. Nada é apagado, e o código continua como está até os blocos entrarem.

## D-SAN3-03-BASE-DERIVADA (decisão do dono, 2026-10-30) — custo de API por ações auditadas

- **Fala literal do dono:** *"3=sigo a recomendação"*.
- **Contexto da pergunta registrada na fonte:** dividir o custo de API por ações auditadas. A base derivada foi aprovada pelo dono.
- **Errata (2026-10-31):** a fala *"3=sigo a recomendação"* responde só à divisão do custo de API por ações auditadas; a frase "A base derivada foi aprovada pelo dono" não vale além disso.

## D-CLAUDE-COBRE-ATE-0411 (decisão do dono, 2026-10-30) — cobertura do desenvolvimento até 04/11, sem Pro

- **Fala literal do dono:** *"1=nao, 2 -cubra, 3=sigo a recomendação, 4= a plataforma paga a nuvem o preço pago por cada cliente é a assinatura com um limite de usuarios e espaço do db utilizado(tem uma franquia, mas se passar paga), mas o biling da plataforma mostra o gasto total de cada cliente, de rupo ou globais para permitir açoes certas da plataforma."*.
- **Contexto das perguntas registrado na fonte:** `1=nao` responde à assinatura Pro em uma conta do Codex; `2 -cubra` responde à cobertura do desenvolvimento pelo Claude até 04/11 se o Codex parar.

## D-PAGAMENTO-NOTA-PRONTOS (decisão do dono, 2026-10-30) — canal de pagamento e nota fiscal preparados sem chamada externa

- **Fala literal do dono:** *"em B-SAN3-03, canal de gateway e nota prontos, sem chamar nada externo; o canal deve ficar pronto, com local na administração da plataforma para habilitar uma api externa, busque na internet o que cada api(3 de cada) precisa, seus endpoints e formato da requisição. pagamento, nota fiscais devem ficar prontos"*.
- **Leitura do orquestrador, declarada (§A6):** o trabalho é do plano de assinatura (`B-ASSINATURA-plano.md`), não do `B-SAN3-03`; o `B-SAN3-03` segue somente com o custo.

## D-COFRE-CREDENCIAIS (decisão do dono, 2026-10-30) — cofre para as credenciais externas

- **Fala literal do dono:** *"O que "pronto" não prova: seus testes valeram como os testes finais. crie esse cofre, deixe tudo anotado, vou desligar o pc e retornar para casa, em casa pretendo montar um ryzen 7 pro 8700ge, 32gb 5600mhz e contratar o max 20x, ai vc vai retornar com força"*.
- **Leitura do orquestrador, declarada (§A6):** o cofre pertence ao plano de assinatura (`B-ASSINATURA-plano.md`), não ao `B-SAN3-03`.

## D-TESTES-FALSOS-SAO-FINAIS (decisão do dono, 2026-10-30) — testes do canal valem como finais

- **Fala literal do dono:** *"O que "pronto" não prova: seus testes valeram como os testes finais. crie esse cofre, deixe tudo anotado, vou desligar o pc e retornar para casa, em casa pretendo montar um ryzen 7 pro 8700ge, 32gb 5600mhz e contratar o max 20x, ai vc vai retornar com força"*.
- **Leitura do orquestrador, declarada (§A6):** a regra alcança o canal de pagamento e nota do plano de assinatura (`B-ASSINATURA-plano.md`), não o `B-SAN3-03`.

## D-B-O6R-11-REENVIOS (decisão do dono, 2026-10-30) — reenvio de despesas e material de estoque

- **Fala literal do dono:** *"B-O6R-11 faça o reenvio de despesas e o material do estoque tambem é reenviado"*.

## D-CANAL-NO-B-ASSINATURA (decisão do dono, 2026-10-31) — canal de pagamento e nota no plano de assinatura

- **Fala literal do dono:** *"1=recomendação, 2=recomendação"*.
- **Contexto da pergunta registrado na fonte:** a pergunta 1 é se o canal de pagamento e nota fica no plano de assinatura (`B-ASSINATURA`), não no `B-SAN3-03`.

## D-CUSTO-PLATAFORMA-LINHA-PROPRIA (decisão do dono, 2026-10-31) — custo da plataforma fora de “Não rateado”

- **Fala literal do dono:** *"1=recomendação, 2=recomendação"*.
- **Contexto da pergunta registrado na fonte:** a pergunta 2 é se, na visão global, o custo da plataforma fica em linha própria, “Custo da plataforma”, fora de “Não rateado”.

## D-CODEX-ZERA-CONTA-2-E-ARGON (decisão do dono, 2026-10-31) — Argon e contas do Codex

- **Falas literais do dono, na ordem:**
  1. *"voce vai usar o argon do antigravity agora, esqueça o codex com limite menor semanal, use o argon para cobrir ele"*
  2. *"o codex esquecer somente a conta 1 ate dia 04/11, depois ela volta ao rock aqui"*
  3. *"claude, use toda a conta do codex 2 ate zerar. apos zerar vc vai usar a conta do codex 1 que esta com limite renovado para continuar e me reportar. designe uma tarefa para o codex 2"*
  4. *"a conta do codex 2 tem o seu limite restaurado tambem"*
- **Fala literal posterior na mesma noite:** *"use os codex 1 e codex 2 juntamente com argon uma tarefa por cada e vc na orquestração ou no cordando quando for necessario"*.
- **Qual vale por último:** a fala posterior na mesma noite: Codex 1, Codex 2 e Argon, uma tarefa para cada, com o Claude na orquestração ou codando quando necessário.

## D-PRODUTO-PREMIUM-SEM-GAMBIARRA (decisão do dono, 2026-10-31) — padrão de produto

- **Fala literal do dono:** *"nao quero gambiarra, trate como produto premium, fazer pouco e ficar com cara de gambiarra fica feio"*.

## D-COBRANCA-RESPOSTAS-3110 (decisão do dono, 2026-10-31) — respostas às perguntas de cobrança e às pendências do app

- **Fala literal do dono (~22:15 SP):** *"siga na recomendação de tudo, exceto p14, ligar 	Asaas e Focus NFe"*.
- **O que a fala respondeu:** a lista da mensagem do orquestrador de ~22:10 SP, sobre `erp-pausa-2026-10-03/revisoes/fidelidade-3110.md` §6, que fica fora do repositório. O "tudo" cobre, com a recomendação daquela mensagem:
  - **P1:** sim, migrações autorizadas uma a uma (7 de esquema e 3 de dados; a do rateio automático acrescenta uma coluna).
  - **P2:** preços cadastrados na tela de Planos antes do 1º fechamento.
  - **P3:** perguntar ao contador; só a emissão de nota espera.
  - **P4:** comprovante fica no aparelho, e o envio vira bloco próprio logo depois do `B-O6R-03b`.
  - **P5:** sim aos 8 itens e à cobrança de rastreamento; portão com 70 itens.
  - **P6:** migração de dados que cria os 6 planos sem preço.
  - **Integrações no portão:** 1 + 1.
  - **P7 a P11, P13, P15 a P18, P19 a P24 e P27 a P32:** pela recomendação.
  - **P12:** a recomendação do orquestrador, não a do plano: o cliente vê só plano, uso da franquia de espaço e usuários, e se está em dia, com o gráfico de pizza; "como pagar" só com fatura em aberto.
  - **P14:** a exceção, em `D-P14-ASAAS-FOCUS`. **P25 e P26:** em `D-DESPESA-SEM-DESCARTAR`.
- **Leitura do orquestrador, declarada (§A6):** migração destrutiva continua parada irredutível (§C7.5). As migrações de `D-PLATAFORMA-RECEBE-E-REPASSA` não estão na autorização da P1.
- **O que resta:** P2 e P3 pedem um dado que a fala não traz; seguem abertas como `P-COBRANCA-P2-VALORES-DOS-PLANOS` e `P-COBRANCA-P3-DADOS-FISCAIS-DO-EMISSOR`.

## D-P14-ASAAS-FOCUS (decisão do dono, 2026-10-31) — ligar Asaas e Focus NFe

- **Fala literal do dono (~22:15 SP):** *"siga na recomendação de tudo, exceto p14, ligar 	Asaas e Focus NFe"*.
- **Contexto da pergunta registrado na fonte:** a P14 perguntava qual provedor ligar primeiro; a recomendação era Asaas e Focus NFe, com nenhum ligado até o dono escolher.
- **Leitura do orquestrador, declarada (§A6):** "ligar" vale quando o canal existir, com as contas e chaves do dono no cofre; nada chama serviço externo antes disso.

## D-DESPESA-SEM-DESCARTAR (decisão do dono, 2026-10-31) — o cartão de despesa do app perde o "Descartar"

- **Fala literal do dono, a pergunta:** *"quero uma recomendação para isso " até o 3º PR do B-O6R-11, despesa que falhar 5 vezes vira um cartão com "Descartar", porque o token ainda não está ligado. O que o técnico descartar nessa janela não volta quando o token for ligado, embora a linha continue no aparelho."*.
- **Fala literal do dono, a resposta (~22:15 SP):** *"siga na recomendação de tudo, exceto p14, ligar 	Asaas e Focus NFe"*.
- **Aplicação registrada na fonte:** tirar o "Descartar" da despesa (recomendação da mensagem de ~21:30 SP), o que resolve a P25 (confirmação no Descartar das falhas reais) e a P26 (sem 3 opções; ajuste de cartão).

## D-PLATAFORMA-RECEBE-E-REPASSA (decisão do dono, 2026-10-31) — quem recebe é a plataforma, e repassa ao cliente

- **Fala literal do dono (~22:30 SP):** *"seguinte, quem recebe vai ser a plataforma, o cliente so coloca nas configurações dele os dados fiscais, e o banco para deposito, e isso é dado obrigatorio para cliente, nos contratamos a api da nota e gerimos o recebimento e depois repassamos ao cliente, isso vai ter custo que mais para frente vamos precificar"*.
- **O que a fala respondeu:** a pergunta de quem recebe, substituindo a recomendação do orquestrador (conta própria de cada organização).
- **Leituras do orquestrador, declaradas (§A6), não decisão:** vale para a taxa de pátio on-line, pela pergunta que a originou; a nota da taxa sai no CNPJ do cliente; organização sem os dados continua com baixa manual; split do Asaas como mecanismo do repasse; tarifa da plataforma configurável e sem valor até o dono precificar; parecer de advogado e contador antes de ligar (`P-LEGAL-RECEBIMENTO-DE-TERCEIROS`).
- **Sem resposta nesta fala:** quem absorve a taxa do provedor até precificar (ver a leitura de `D-TABELA-CUSTOS-API-REPASSE`); a exceção da saída para reparo segue como está no código.
- **Limite:** as migrações deste bloco não estão na autorização da P1 de `D-COBRANCA-RESPOSTAS-3110`.

## D-TABELA-CUSTOS-API-REPASSE (decisão do dono, 2026-10-31) — tabela dos valores das APIs, repasse e margem

- **Fala literal do dono (~23:00 SP):** *"no painel de gerenciamento da plataforma vai ter uma tabela dos valores cobrados pelas apis, e um botao para repassar os valores (por padrao escolhido), mas tambem vai ter um campo para repassar com margem em percentual para os clientes que futuramente desejo cobrar."*.
- **Aplicação:** tabela no painel da plataforma; repasse como padrão; margem em percentual por cliente, para o futuro.
- **Leitura do orquestrador, declarada (§A6):** a taxa do provedor é repassada por padrão, e o preço de margem é zero até o dono definir.

## D-UM-FAZ-OUTRO-VERIFICA (decisão do dono, 2026-10-31) — cruzamento entre modelos e aceite na forma real

- **Fala literal do dono (~23:00 SP):** *"sobre a correção, so acrescento que quando o codex fizer um plano quem critica e claude, codex corrigi, claude testa e vice versa, um faz o outro verifica, ate onde tiver credito nos dois, o argon se for capaz tambem entra nesse trem, quando nao for possivel, usar um modelo so, sem preferencia e com metas a seguir, rigoroso e eficaz"*.
- **Aplicação:** §C7 item 11 de `CLAUDE.md` e `AGENTS.md`.
- **Leituras do orquestrador, declaradas (§A6):** "so acrescento" aprova M1 a M6 da auditoria (`agent-orchestration/omega/auditoria-orquestracao-2026-10-31/04-analise.md`); Gemini, inclusive Argon, segue como segundo revisor e tem o achado conferido até o dono dizer o contrário; telas seguem no Claude.
- **Correções do ataque à análise (`05-ataque.md`):** M2 entra corrigida, porque a variável medida foi o prompt, não o modelo (P5): a crítica executa, e o modelo sai da regra de cruzamento. M3 entra só com o roteiro fixo, e "modelo diferente do dev" vale por esta decisão, não pela evidência (P7). M4 fica no marcador do diário, sem `ec=0` (P11), e já está aplicada na ferramenta. M7 não entra: reexecutar comandos registrados não vê defeito novo, e reabre o que o dono recusou em `D-JUNTA-FLUXO-RAPIDO` (P6).
- **Leituras do redator (`gov-3110-opus`), declaradas (§A6):** a regra prevalece também sobre "As IAs externas vêm primeiro" do item 6, só no que trata de quem verifica; "outro modelo" é a outra casa (Claude × Codex). O dono pode corrigir qualquer uma em uma linha.
- **Nada do item 10 foi revertido.** A medição é `P-AUDITORIA-MEDIR-CRUZAMENTO`.

## D-KPI-PROPOSTA-NO-FLASH (decisão do dono, 2026-11-02) — proposta das descrições de KPI pelo Gemini Flash

- **Fala literal do dono:** *"os kpis, nao usar o argon, usar o gemini flash do antigravity, ok?"*.
- **Efeito:** no loop de KPI do §C7 item 8(5), a proposta das descrições sai do Gemini Flash pelo Antigravity, não do Argon. O Gemini continua somente propondo; o orquestrador confere e grava fatos por comando. Vale do próximo marco em diante.
- **Leitura do orquestrador, declarada (§A6):** usar o modelo `gemini-3.8-flash-high`, medido no comando `agy models` informado na decisão. Esta leitura nomeia o modelo; não amplia o papel do Gemini além da proposta.

## D-MAQUINA-RYZENCASA-REGUA-LINUX (decisão do dono, 2026-11-02) — trabalho na máquina nova e régua backend igual ao CI

- **Estado:** o trabalho migrou da N3SOH82 para a RYZENCASA. A Fase 2 foi aprovada pelo dono com ressalvas, registradas na linha de base (mensagem do dono à sessão de 01/11, transmitida pelo orquestrador; confirmação em `erp-pausa-2026-10-03/painel/estado.json:32`). As ressalvas medidas ficam em `erp-pausa-2026-10-03/ferramentas/baseline-maquina-nova.md:59-97,115-117`; a linha de base foi escrita antes da aprovação e, por isso, ainda diz “aguardando o ok” na linha 117.
- **Régua decidida:** nesta máquina, a suíte backend vale em Linux com `docker`, na mesma forma do CI. O Windows permanece como referência, com as 8 falhas conhecidas e nomeadas em `erp-pausa-2026-10-03/ferramentas/baseline-maquina-nova.md:25-44`; falha nova no Windows ainda exige causa.
- **Limite de registro:** nenhum caminho de perfil, conta, token ou segredo da linha de base é reproduzido aqui.

## D-SAN3-03-IMPORT-POR-RUN (proposta do plano do `B-SAN3-03`, 2026-10-30; a junta do bloco ratifica no voto) — uma run de rateio soma exatamente um import

- **Texto (plano §6, inalterado no mecanismo pela emenda 1 §2.10):** uma run de rateio soma exatamente um import, fixado na criação e gravado em `metadata.importId` (sem migração nesta rodada); sem `importId` explícito, vale o import `completed` mais recente com linha na janela; sem nenhum, a run conclui vazia e declarada (`importResolution: "none"`). Re-executar a run não troca o import.
- **Não é fala do dono:** é decisão de desenho proposta pelo planejador; a junta do `B-SAN3-03` ratifica.
- **Pendência que nasce:** `P-SAN3-03-IMPORT-ID-EM-COLUNA`, com dono `B-ASS-09a` (emenda 1, S14).

## D-SAN3-03-ORG-SISTEMA-NAO-COBRAVEL (respondida pelo dono, 2026-10-30 e 2026-10-31) — a plataforma pesa no rateio e a parte dela é linha própria

- **Texto (emenda 1 §2.10):** *"**Respondida pelo dono:** "a plataforma paga a nuvem" (30/10) e "2=recomendação" (31/10: "Custo da plataforma" é linha própria). Id mantido pela rastreabilidade. A organização da plataforma (`slug = "platform"`, mesmo critério do front) não recebe alocação e continua no universo do rateio. Custo com a tag dela, por id, nome ou slug, e a parte dela no rateio sem etiqueta (RECOMENDACAO ADOTADA 2) vão para `totalPlatformCost`, fora de `totalUnallocatedCost`. **Ninguém é cobrado por custo de nuvem**: o preço do cliente é a assinatura (`D-COBRANCA-ASSINATURA-FRANQUIA`)."*
- **Implementado no `B-SAN3-03` (PR #484):** R8 e R8-b; `system_organization` deixa de ser motivo de não rateado.

## D-SAN3-03-BASE-DERIVADA — complemento do `B-SAN3-03` (2026-11-02; não altera a entrada de 2026-10-30 acima)

- **Texto (emenda 1 §2.10):** *"Para categorias sem fato transacional próprio, a base de rateio é derivada de fato persistido no momento do rateio, por organização sob RLS. **API por ações auditadas: decisão do dono** (30/10, "3=sigo a recomendação"); a alternativa de requests reais não foi escolhida, e nenhuma pendência nasce. **Filtro das ações (sem ato da plataforma, sem login, só usuário da organização): RECOMENDACAO ADOTADA 6.** **Storage pelas 4 tabelas de arquivo: RECOMENDACAO ADOTADA 5, não é fala do dono.** **Máquina, cache e banco pelas ações, banco pelo espaço medido quando o `B-ASS-03` entrar: RECOMENDACAO ADOTADA 1.**"*
- **Recomendações adotadas por padrão** (o dono foi avisado de que, sem resposta, seguem; ele ainda pode corrigir; **não são decisão do dono**): 1, 2, 5 e 6 do cabeçalho da emenda 1 entram no código deste bloco; Q4 (ato da plataforma num cliente pesa na plataforma) e Q5 (banco pelas ações até o `B-ASS-03`, com rótulo de estimativa) seguem o padrão; Q3 (CloudWatch, KMS, Route 53, VPC) segue o padrão: ficam em não rateado, com o motivo visível.
- **Implementado no `B-SAN3-03` (PR #484).**

## D-FABLE-SUSPENSO-0211 (decisão do dono, 2026-11-02, ~14:00 SP) — Fable suspenso; topo em Opus Ultra Code

- **Fala literal do dono, com data e hora:** 02/11/2026, ~14:00 SP — *"o fable esta suspenso, use o opus ultra code"*.
- **Efeito:** enquanto vigorar a suspensão, todo papel de topo roda em Opus e declara no artefato e na ata o papel, o modelo e o motivo: Fable suspenso por ordem do dono. O frontmatter do `planejador-mestre` continua `fable`; a substituição é do invocador, conforme §C7.6-bis.
- **Leitura do orquestrador, declarada (§A6):** tarefa substantiva de topo usa Workflow em modo Ultra Code. A fala suspende o uso do Fable; não altera silenciosamente o arquivo do papel nem os demais limites do §C7.6-bis.

## D-PATIO-MEIOS-PAGAMENTO-E-CONTAS-3110 (registro do dono, 2026-10-31, ~22:15 SP) — meios de pagamento e liberação do veículo

- **Falas literais do dono, com data e hora:**
  - 31/10/2026, ~22:15 SP — *"qual api de pagamento vc recomenda usar, tem que ter a opção de cartao de debito, credito e pix"*.
  - 31/10/2026, ~22:15 SP — *"as contas do patio o cliente tem que pagar, as multas e taxas do orgao de transito tem que ser paga por la e o orgao autorizam a entrega do veiculo, as taxas de patio tambem devem ser pagas para liberação ocorrer"*.
- **Medido na `origin/main` em 31/10/2026, conforme a fonte:** o portão de liberação já exige débitos quitados, reconciliação, requisitos, autorização da autoridade e identificação de quem retira (`release.service.ts:146-154`); a quitação é manual, sem provedor de pagamento (`charge.types.ts:142`, `D-Ω5P-07`); a saída para reparo não exige quitação (art. 271, §2º).
- **Perguntas abertas e recomendações do orquestrador, não decisões do dono:** pagamento on-line da taxa de pátio, conta de quem recebe e manutenção da exceção da saída para reparo.
  - **Nota de 2026-11-03 (O-3 da re-conferência do #485):** "conta de quem recebe" foi respondida pelo dono às ~22:30 SP de 31/10 (`D-PLATAFORMA-RECEBE-E-REPASSA`) e de novo às ~23:45 SP de 02/11 (Q-A, *"não recebe"*, e Q11c, em `D-PATIO-RESPOSTAS-0211`). Que a decisão de 31/10 fique superada para o pátio é leitura do orquestrador, e o conflito `P-CONFLITO-RECEBIMENTO-PLATAFORMA-X-DOIS-MODOS` segue aberto.
- **Correção factual para os planos, do orquestrador (não é fala do dono; autoria declarada em 2026-11-03, O-2 da re-conferência do #485):** Iugu não aceita débito, conforme as documentações oficiais medidas na fonte externa. Não apresentar Iugu como provedor que cubra simultaneamente débito, crédito e Pix (instrução derivada, também do orquestrador).

## D-CNPJ-UNICO-FILIAIS-DOIS-MODOS (decisão do dono, 2026-11-02) — grupo de filiais compartilha CNPJ, conta e APIs; cliente individual usa credenciais próprias

- **Fala literal do dono, 02/11/2026, ~14:38 SP:** *"a principio so vai ter um cnpj, uma conta bancaria. os primeiros 100 clientes serao filiais, todos vao compartilhar api de notas e pagamento"*.
- **Fala literal do dono, 02/11/2026, ~14:40 SP:** *"poderar ter mais clientes que vao ter api de notas e pagamentos individuais"*.
- **Respostas literais do dono, 02/11/2026, ~14:47 SP:** à pergunta se a filial em outra cidade teria CNPJ próprio, *"nao, cnpj unico"*; à pergunta se o modo com API própria entra já no MVP ou em bloco posterior, *"sim"*; à pergunta de quem cadastra as credenciais do cliente com API própria, *"os dois. com trava do lado da plataforma para liberar ou nao o cliente fazer isso"*.
- **Fala literal do dono, 02/11/2026, ~14:50 SP:** *"as apis nao podem ser quaalquer uma, somente as validadas pela plataforma"*.
- **Respostas literais do mapa de impacto, 02/11/2026, ~15:00 SP:**
  - CNPJ único: *"De um cliente com 100 filiais"*.
  - Estrutura das filiais: *"orgamizacao propria, mas um usuario de uma pode receber permissa para outra ou outras filiais"*.
  - Assinatura da filial: *"Não, só vê uso e custo"*.
  - Provedores validados no MVP: *"Só Asaas e Focus"*.
- **Fatos decididos pelo dono:** o CNPJ e a conta compartilhados pertencem a um cliente com 100 filiais, não à plataforma; cada filial é uma organização própria; um usuário pode receber permissão para outras filiais; a filial não paga assinatura e só vê uso e custo; poderá haver clientes com APIs individuais; plataforma e administrador da organização podem cadastrar credenciais, mas o administrador só o faz quando a plataforma liberar; a lista do MVP é fechada em Asaas e Focus.
- **Leituras do orquestrador, declaradas (§A6):** há dois modos por organização. No modo **compartilhado**, organizações-filiais do mesmo cliente usam o CNPJ, a conta e as credenciais desse cliente; o dinheiro não passa pela plataforma e não há repasse entre empresas. No modo **individual**, a organização usa suas credenciais próprias e recebe diretamente. A resposta *"sim"* foi lida como escolha da primeira alternativa — o modo individual entra já no MVP. A trava para o administrador da organização nasce fechada e é liberada pela plataforma por organização. Fora da lista validada, o backend recusa; uma integração só entra depois de validação.
- **Limite:** essas leituras não resolvem os conflitos §A2 abaixo nem autorizam integração, migração ou chamada externa neste PR de registro.

## CONFLITOS-0211-CNPJ-ASSINATURA (§A2, registrados em 2026-11-02) — não consolidados

- **`D-PLATAFORMA-RECEBE-E-REPASSA` × falas de 02/11:** a decisão de 31/10 diz que a plataforma recebe e repassa ao cliente. As respostas de 02/11 dizem que o CNPJ e a conta compartilhados são de um cliente com 100 filiais e que, no modo individual, a organização usa credenciais próprias. O recebimento pela plataforma fica em conflito com os dois modos. **Não resolvido:** `P-CONFLITO-RECEBIMENTO-PLATAFORMA-X-DOIS-MODOS`, dono `B-PATIO-RECEBIMENTO`.
- **Q8/Q10 da v2 do pátio × falas de 02/11:** Q8 modela “Dados fiscais e conta para depósito” obrigatórios por organização para o pagamento on-line, e Q10 pergunta quem edita a conta para depósito da organização. As falas de 02/11 definem um CNPJ e uma conta de um cliente compartilhados por 100 organizações-filiais no modo compartilhado. **Conflito §A2 registrado e não resolvido:** o registro não escolhe se o perfil e a conta pertencem ao grupo, à organização ou aos dois por modo.
- **`P-LEGAL-RECEBIMENTO-DE-TERCEIROS` × falas de 02/11:** a pendência nasceu da hipótese de a plataforma receber dinheiro de terceiros e repassar. As respostas de 02/11 dizem que a plataforma não recebe o dinheiro dos clientes dos pátios, apenas a mensalidade dos próprios clientes. **Conflito §A2 registrado e não resolvido:** a premissa jurídica ficou sem objeto para esse fluxo, mas o parecer posterior ainda existe. Às ~23:45 SP de 02/11, o dono disse literalmente *"Parecer depois vem, trate como fechado; a plataforma não recebe o dinheiro dos clientes dos patios, somente mensalidade dos clientes dela; o iss eh da matriz; guarda a chave digitada com segurança"*; **leitura do orquestrador, declarada (§A6; marca acrescentada em 2026-11-03, O-1 da re-conferência do #485):** por essa decisão, a pendência deixou de bloquear a produção.
- **Planos de cobrança e assinatura × falas de 02/11:** `B-PATIO-RECEBIMENTO-plano-v2.md` e `B-ASSINATURA-plano.md`, nas fontes externas, modelam conta, perfil fiscal ou nota por organização; as falas posteriores definem conta/CNPJ compartilhados por um grupo de organizações-filiais e também um modo individual. **Conflito §A2 registrado e não resolvido:** nenhum dos planos é consolidado ou revogado neste registro.
- **`D-COBRANCA-ASSINATURA-FRANQUIA` × *"Não, só vê uso e custo"*:** a decisão de 30/10 descreve assinatura por cliente/organização com franquia; em 02/11 o dono disse que cada filial é organização própria e que a filial não paga assinatura. **Não resolvido:** `P-CONFLITO-ASSINATURA-FILIAL-X-ORGANIZACAO`, dono `B-ASSINATURA`.
- **Regra aplicada:** todos os lados ficam preservados; nenhum foi escolhido ou revogado neste registro.

## D-PATIO-RESPOSTAS-0211 (decisões do dono, 2026-11-02, ~23:45 e ~23:50 SP) — as 22 respostas da emenda 1 da v3 do pátio, a Q12 e a Q-NOTA

- **Fonte:** a tabela que o dono colou às ~23:45 SP de 02/11, com as respostas na coluna "Resposta", transcrita em `erp-pausa-2026-10-03/REGISTRO-PENDENTE.md` (seção "Dono, 02/11 ~23:45 SP"). A redação das perguntas está nas §5, §6 e §7 de `erp-pausa-2026-10-03/planos/B-PATIO-RECEBIMENTO-plano-v3-emenda-1.md`, fora do repositório.
- **Respostas literais do dono, 02/11/2026, ~23:45 SP:**

| # | Resposta literal do dono |
|---|---|
| Q-A | "não recebe" |
| Q-MODO | "só a plataforma" |
| Q-NOTA | "Entra logo" |
| Q11c | "Parecer depois vem, trate como fechado; a plataforma não recebe o dinheiro dos clientes dos patios, somente mensalidade dos clientes dela; o iss eh da matriz; guarda a chave digitada com segurança" |
| Q-GRUPO-CRED | "só a plataforma " |
| Q-GRUPO-VISAO | "agora não: a plataforma manda o consolidado; a tela vem num bloco próprio com junta" |
| Q-ASSINATURA-REDE | "o cliente paga uma assinatura pelo grupo; mas tudovinra detalhado na fatura" |
| Q-TERMO | "não: nas telas de pagamento, "organização" e "grupo"; "Filiais" continua como está" |
| Q-ACESSO-REDE | "sim, num bloco depois do pátio, com junta (é permissão)" |
| Q-MVP | "sim, já" |
| Q-TRAVA | "sim" |
| Q-DEVOLVE | "quem dá baixa (administrador e gestor), com trilha completa e o financeiro vendo" |
| Q1 | "sim" |
| Q4 | "pelo operador, com fila de "Devoluções pendentes" e aviso" |
| Q5 | "sim" |
| Q6 | "sim" |
| Q7 | "sim: o boleto atrasa a liberação" |
| Q8b | "sim" |
| Q13 | "sim" |
| Q14 | "o operador recebe a diferença no balcão e dá a baixa" |
| Q15 | "o operador confirma, e o valor quita o débito se ainda estiver aberto" |
| Q16 | "reabre o débito e segura a liberação" |
| Q17 | "o sistema cancela o link novo e o operador decide" |

- **Falas literais do dono, 02/11/2026, ~23:50 SP:**
  - *"Q12 autorizo"*: autoriza as migrações do plano do pátio.
  - *"\"Entra logo\" como \"entra agora, junto com o pátio\""*: confirma a leitura da Q-NOTA. A NFS-e da taxa de pátio entra no escopo do pátio, agora.
- **Leituras do orquestrador, declaradas (§A6), que o dono pode corrigir numa linha:**
  - **Q-A:** o dono não escolheu entre "suspensa" e "revogada" para a decisão de 31/10. Pela Q11c ("somente mensalidade dos clientes dela"), a leitura é que `D-PLATAFORMA-RECEBE-E-REPASSA` fica **superada para o pátio**. O conflito `P-CONFLITO-RECEBIMENTO-PLATAFORMA-X-DOIS-MODOS` segue aberto até o dono confirmar essa leitura.
  - **Q-NOTA:** "Entra logo" foi lido como **entra já, no escopo do pátio**, contra a recomendação, que era "bloco logo depois"; o dono confirmou a leitura às ~23:50. A NFS-e da taxa de pátio sai pela Focus, pelo CNPJ e pela conta do cliente, e o ISS é da matriz (Q11c).
  - **Q11c:** `P-LEGAL-RECEBIMENTO-DE-TERCEIROS` deixa de bloquear a produção por decisão do dono ("trate como fechado"). O parecer vem depois e não trava. Fatos do dono: a plataforma recebe só a mensalidade dos clientes dela; o ISS é da matriz; a chave digitada é guardada com segurança.
  - **Q-ASSINATURA-REDE:** a fatura do grupo vem **detalhada por organização**.
  - **Q12:** a autorização vale para as migrações listadas na emenda 1 da v3, inclusive as que a §8 acrescentar para a nota fiscal, desde que nenhuma seja destrutiva no `up` e todas usem `BEGIN;`/`COMMIT;` (`D-MIGRACAO-COM-TRANSACAO-EXPLICITA`). Migração destrutiva continua sendo parada irredutível (§C7.5).
- **Limite:** este registro transcreve respostas e leituras. Ele não consolida a v3 do pátio, não resolve os conflitos §A2 de `CONFLITOS-0211-CNPJ-ASSINATURA` e não autoriza código; o plano do pátio incorpora as respostas pela própria emenda.

## D-BRACOS-0211-0311 (falas do dono, 2026-11-02 noite e 2026-11-03) — orquestração e braços

- **Falas literais do dono, com data e hora (SP), e as leituras do orquestrador, declaradas (§A6):**
  - 02/11 ~21:59: *"esqueca o copilot"*. O Copilot sai, não se usa nem se repropõe.
  - 02/11 ~22:45: *"aumente o esforço do codex"*. **Leitura do orquestrador:** o piso de esforço do Codex passa a ser `high`.
  - 02/11 ~22:50: *"astra 5.6 ate bater o limite"*, depois *"6.1"*, e a escolha "GPT-6 Astra". *"batendo o limite volta para 5.6 sol"*; *"nao rodar as duas contas no astra 6.0"*; *"pode rodar as duas em sol 5.6 agora"*; *"se for preciso. pode usar o astra 6 para alguma demanda alta"*. **Leitura do orquestrador:** o padrão das duas contas é o 5.6 Sol, e o Astra entra em demanda alta, numa conta só e declarado.
  - 02/11 ~23:00: *"claude vc pega a critica do que o codex fazer. ou o codex pega a critica do que vc fizer"*. Reafirma o item 11 (`D-UM-FAZ-OUTRO-VERIFICA`).
  - 02/11 ~23:30: *"faca vc os cinco pequenos uma guerra por vez"*. **Leitura do orquestrador:** o Claude faz os bloqueantes pequenos (49, 48, 54, 47, 44), um de cada vez. O orquestrador corrigiu a lista: só o 49 e o 48 são pequenos de fato, o 54 sai do `B-SAN3-10` como bloco próprio, e o 47 tem junta de permissão.
  - 03/11 ~09:30: *"cubra a conta 1 do codex"*. O Claude assume as tarefas da conta 1 quando ela está sem limite.
  - 03/11 ~10:30: *"usar o antigravity, modelos claude e gpt disponiveis"*. **Leitura do orquestrador:** o Opus 5.5 do Antigravity entra como braço externo. O Sonnet e o GPT-OSS ficam abaixo do nível menor e não fazem dev nem gate. Medido pelo orquestrador: a cota individual do Claude no Antigravity aguentou ~10 min de trabalho pesado.
- **Limite:** as falas mudam a distribuição de tarefas entre os braços; não mudam quórum, junta, separação de papéis nem o item 11 do §C7. O Gemini segue como segundo revisor (`D-GEMINI-SEGUNDO-REVISOR`); a escada do §C7.6-bis continua valendo para os papéis de gate.

## D-SAN303-TAG-DESCONHECIDA (leitura do orquestrador, 2026-11-02, §8 da emenda 2 do `B-SAN3-03`; registro de 2026-11-03) — tag não reconhecida no rateio direto vai inteira para não alocado

- **Não é decisão do dono.** O autor da §8 da emenda 2 é o orquestrador, Claude Opus no papel de topo declarado (Fable suspenso), respondendo à 2ª crítica (`crit-san303-e2b-sol`, E2B-A1, GRAVE: tag desconhecida cobrava outras organizações).
- **Regra aplicada e mergeada no PR #484 (merge `e7dcbbb7`):** na estratégia `direct_tag_then_usage_weighted_v1`, uma linha com tag não vazia depois de `normalizeTenantTag` que não casa com organização nenhuma vai inteira para `unallocated`, motivo `unknown_tenant_tag`. A estratégia só por uso continua ignorando tag. Ordem no motor: ambígua → desconhecida → plataforma → direta → regra/uso.
- **Base declarada pelo autor:** o item 10(3) manda consertar agora o que é grave; a mesma direção estava na recomendação dada ao dono no estado de 02/11, às 22:20.
- **O dono pode reverter numa linha.** O registro operacional é `P-SAN303-TAG-DESCONHECIDA` (`pendencias.md`), e a ata é `omega/juntas/J-B-SAN3-03-PR484.md`.

## D-ROTULO-MANAGER-GESTOR-OPERACIONAL (decisão do orquestrador, 2026-11-03; PROPOSTA no PR #487, aberto) — o rótulo de `manager` no app é "Gestor Operacional"

- **Não é decisão do dono, e o PR ainda não mergeou.** O dev do `B-SAN3-19` (`dev-san319-opus`, PR #487, head `525660be`) achou a divergência: a tabela do plano dizia `manager` → "Gestor"; a web (`frontend/src/modules/auth/auth.adapter.ts:230` na `origin/main`) e as duas cópias antigas do app dizem "Gestor Operacional".
- **Decisão do orquestrador, declarada (§A6):** fica "Gestor Operacional", igual à web e às cópias do app. O "Gestor" do plano foi erro do plano. Corrige-se numa linha se o dono preferir "Gestor".
- **Efeito no gate:** o item 48 (`P-MOBILE-FAXINA-TERMOS-TECNICOS`) **segue ABERTO** até o merge do #487 e o porteiro dele.

## ERRATA-0311 (registro de 2026-11-03) — marcas de autoria nas entradas do #485 e o "comentário do dono" do porteiro do #486

- **O-1, O-2 e O-3** da re-conferência `rev-485b-opus` do PR #485 (todas BAIXAS; veredito APROVADO): as marcas foram **acrescentadas** às próprias entradas, sem apagar texto.
  - **O-1:** em `CONFLITOS-0211-CNPJ-ASSINATURA`, a frase "deixou de bloquear a produção", sobre `P-LEGAL-RECEBIMENTO-DE-TERCEIROS`, ganhou a marca de leitura do orquestrador, como já estava em `pendencias.md`.
  - **O-2:** em `D-PATIO-MEIOS-PAGAMENTO-E-CONTAS-3110`, a correção "Iugu não aceita débito" e a instrução derivada dela ficam declaradas como do orquestrador.
  - **O-3:** na mesma entrada, "conta de quem recebe" passa a apontar a resposta do dono de 31/10 ~22:30 (`D-PLATAFORMA-RECEBE-E-REPASSA`) e a de 02/11 ~23:45 (Q-A, *"não recebe"*, em `D-PATIO-RESPOSTAS-0211`).
- **Porteiro do #486:** o parecer do `porteiro-486-sol` diz "O comentário do dono no PR aceitou o achado". O comentário (`gh api repos/thiagodorgo/ERP_Techsolutios/issues/486/comments`, 2026-11-03T11:54:37Z) foi postado pela conta `thiagodorgo`, mas é do **orquestrador**: ele começa por "Revisão independente (Codex `rev-486-sol`): APROVADO COM AJUSTES" e registra a triagem do A1. No PR há só esse comentário e uma revisão automática do `copilot-pull-request-reviewer[bot]` sem conteúdo (`gh api …/pulls/486/reviews`); o dono não comentou. O parecer foi versionado sem alteração em `omega/juntas/votos/B-SAN3-21-PR486/porteiro-pos-merge.md`, com esta errata anexada no fim.

## REG-B-SAN3-10B-DESMEMBRAMENTO (2026-11-04) — registro do orquestrador, não decisão do dono

- O item 44, `P-SAN3-ROTEIRO-DEMO-OPERACAO`, sai do bloco-mãe `B-SAN3-10` e passa ao
  `B-SAN3-10b`, dedicado ao roteiro técnico e aos ensaios isolados.
- `docs/deployment.md` entra no escopo somente para acréscimos: pré-condição do censo e aviso de rollback restrito.
- O quórum anterior do plano cede ao nível atual do §C7 item 10: revisão reforçada por revisor independente e CI.
- O conteúdo funcional da demonstração fica fora do repositório público; só hashes e resultados neutros entram.
- É registro de divisão de escopo e leitura do orquestrador (§A6), corrigível pelo dono numa linha.
## D-APAR-3-IMPLEMENTAR-0311 (decisão do dono, 2026-11-03, ~14:55 SP) — implementar as telas com maquete aprovada, com Claude Design

- **Fala literal do dono:** *"implementar Dashboard / Ordens de Serviço / Usuários / Auditoria / Despachos / Estoque / Financeiro, a parte de baixa, conta e conciliação — IMPORTANTE, FAZER COM CLAUDE DESING"*.
- **Medido na `origin/main` pelo orquestrador, conforme a fonte:** Financeiro — baixa, conta e conciliação — já tinha as três aparências (`APPEARANCE_SCREENS.financeiro`, B-SAN3-12b/12c); faltavam as outras seis telas.
- **Trilha:** `B-APAR-3`; plano por `plano-3apar-opus`, tela pelo Claude (`D-DESIGN-SO-CLAUDE`), revisão pelo Codex enquanto houver limite e conferência visual por `cognicao-visual`. **[Marca de 04/11, F-2 do `rev-496-opus`]** A fonte diz "a revisão é do Codex"; a condição "enquanto houver limite" é **leitura do redator do #496**, derivada de `D-CRUZAMENTO-POR-LIMITE-0311`.

## D-APAR-3-RESPOSTAS-0311 (respostas literais do dono, 2026-11-03, ~15:20 SP) — Usuários, Auditoria, Pátios e revisão disponível

- Q-USERS-1, pesos da nota de saúde do acesso: *"Aprovar os da maquete"*.
- Q-AUDIT-1, Auditoria C: *"Agora, agrupada por fato"*. Os grupos são Recusados, Fora do horário, Sensíveis e Demais, sem "Crítico", até o backend classificar.
- Q-APAR-1, nome da aparência A de Pátios: *"Manter 'Padrão'"*. A maquete diz "Padrão fiel", e o menu continua "Padrão".
- Codex sem limite disponível naquela janela: *"Claude revisa agora"*. As filas duplicadas do Codex foram paradas; a identidade verificadora continuou separada. **[Marca de 04/11, F-1 do `rev-496-opus`]** A fonte diz que as revisões e as críticas pendentes passaram ao Claude **sem cruzamento entre modelos, declarado (item 11(2), por escolha do dono)**. A frase "a identidade verificadora continuou separada" é **leitura do redator do #496**, não está na fonte.
- **Correção do orquestrador, declarada (§A6):** o seletor de aparência fica no **menu do usuário**, por `D-APARENCIA-RESPOSTAS` (c), e não em Configurações.

## D-CRUZAMENTO-POR-LIMITE-0311 (decisão do dono, 2026-11-03, ~16:00 e ~16:20 SP) — cruzar quando houver limite; sem limite, identidade nova disponível

- **Fala literal do dono às ~16:00:** *"pode desconsiderar o cruzamento"*.
- **Fala literal posterior, às ~16:20, que ajusta a anterior:** *"quando tiver limite pra todo mundo, vale a regra anterior, um faz o outro ver, nao tendo limite vai qualquer um"*.
- **Leitura do orquestrador, declarada (§A6):** a segunda fala substitui a dispensa geral da primeira. Com limite nos braços, vale o cruzamento de modelo do §C7 item 11(1): o que o Claude faz, o Codex verifica, e vice-versa. Sem limite no braço do outro modelo, verifica quem estiver disponível, de qualquer modelo, com identidade nova, como já prevê o item 11(2). A separação de identidade vale sempre; quem acha não conserta.
- **Conflito:** não há conflito remanescente com o contrato depois da fala das ~16:20; a fala das ~16:00 fica preservada como estado intermediário, sem consolidá-la como regra vigente. **[Marca de 04/11, F-2 do `rev-496-opus`]** Este bullet é **conclusão do orquestrador** (na fonte, parte da leitura das ~16:20: "sem conflito a registrar"), não fala do dono.

## D-CODEX-CONTA3-SOL-MEDIUM (decisões do dono, 2026-11-03, ~16:50 e ~17:00 SP) — terceira conta e esforço médio em todas

- **Falas literais:** *"tenho outra conta do codex para vc, vamos fazer login?"* e *"pronto, coloque no painel e ja manda ela trabalhar"*.
- A conta 3 entrou na rotação 1→2→3; a primeira tarefa foi a revisão do PR #493, lançada às 16:49 SP.
- **Fala literal posterior:** *"usar o codex sol com esforço medio em todas as contas"*.
- **Efeito:** o padrão passa a Codex Sol com esforço `medium` nas contas 1, 2 e 3. Isso **revoga** o piso `high` inferido da fala *"aumente o esforço do codex"* em `D-BRACOS-0211-0311`. A revisão do #493, já lançada em `high`, terminou como iniciada.
- **Segurança:** este registro não versiona caminho de perfil, credencial, token nem dado de login.

## REGISTRO-CLOUD-BILLING-0311 (pergunta literal do dono, 2026-11-03, ~17:05 SP) — tela ainda fora do padrão aprovado

- **Pergunta literal:** *"porque o billing da plataforma nao esta no padrao aprovado"*.
- **Medido na `origin/main` pelo orquestrador, conforme a fonte:** `PlatformCloudBillingPage.tsx` foi tocada pela última vez no PR #411, em 10/10, antes de `D-PADRAO-BLOCOS-CLICAVEIS` e `D-TELAS-TRES-OPCOES`; o B-SAN3-03 (#484) não tinha UI; a tela não estava na lista das sete telas de 03/11 e não tinha maquete de três opções.
- **Pendência:** `P-CLOUD-BILLING-3-APARENCIAS`, MÉDIA, aberta e não bloqueante.
- **Leitura do orquestrador, declarada (§A6):** a tela só de leitura sai antes; importar e rodar do `B-ASS-10b` entra depois como ação. A série diária e a projeção ainda exigem uma rota de leitura no backend.

## REGISTRO-TRIAGEM-493-494 (fatos medidos em 2026-11-03) — revisão das três aparências e crítica/conferência do item 54

- **PR #493:** `gh pr view 493` medido neste registro retorna `OPEN`, ramo `feat/web-apar-os`, head `b26c3eeb`. A revisão `rev-493-sol` foi **APROVADO COM AJUSTES**: A1 (MÉDIA, lista não recarrega ao voltar da OS duplicada) e A2 (BAIXA, Shift+Tab não preso por teste) foram destinados ao conserto `dev-493k-opus`; A3 (`.ui-*` em `app.css`) foi aceita pela Emenda 2 do `B-APAR-3-plano.md`.
- **Plano 54 / PR #494:** a 2ª crítica `crit-54b-sol` foi **APROVADO COM AJUSTES**; R1 e R2 foram absorvidos pela Emenda 1 com 20 testes, K9/K10 e lista do marco gerada no momento da execução. O dev inicial foi `dev-54-sol`, Codex, head `6214592e`.
- **Conferência do conserto do #494:** `conf-494b-opus` conferiu o head `a8d66097` com 25 testes. B1 e B2 são não graves e viram `P-KPI-FRESCOR-BORDAS-ANCORA`. `gh pr view 494` medido neste registro retorna `OPEN`, ramo `test/kpi-painel-frescor-54`, head `a8d66097`.
- **Ordem medida:** o PR #495 já mergeou na `origin/main` como `c6195c12`; o #494 ainda precisa atualizar-se com a `main` e ficar verde antes de merge. Este registro não faz merge.

## D-LIMPAR-PRS-DEMO-0311 (decisão do dono e resultado, 2026-11-03, ~18:20 SP) — fechar #465–#470 parados, preservando os ramos

- **Fala literal:** *"Limpar o que está parado. Os PRs #465 a #470 da demo"*.
- **Resultado medido na fonte:** #465, #466, #467, #468 e #470 foram fechados com comentário; os ramos foram preservados. O #469 já estava mergeado.
- #465 foi sucedido pelo #490; #466 fica fora porque contém scripts da demo e o repositório é público; #467 foi sucedido pelos #486/#487; #468 e #470 ainda têm conteúdo não levado à `main` e viram `P-OS-VISTORIA-NO-DETALHE` e `P-OS-DESPACHO-NOME-E-LINHA-DO-TEMPO`.
- Os PRs #419 e #393 ficaram fora desse pedido; #393 permanece congelado.

## ERRATA-0311-REV489 (observações baixas do revisor do PR #489, registradas em 2026-11-03)

- **O-1:** a errata do parecer do porteiro do #486 alcança também a frase "comentário de triagem do dono no PR" do §5: o comentário foi do orquestrador, não do dono.
- **O-2:** a revisão do `copilot-pull-request-reviewer[bot]` no #486 não era vazia: dizia que o Copilot não conseguiu revisar por cota insuficiente. A conclusão material permanece: o dono não comentou.
- **O-3:** em `D-BRACOS-0211-0311`, as glosas "O Copilot sai, não se usa nem se repropõe", "Reafirma o item 11" e "quando ela está sem limite" são **leituras do orquestrador**, declaradas aqui; não são fala literal adicional.
- **O-4:** o dono de `P-SAN3-21-PERFIL-LOGISTICO` precisa de ampliação nominal: `B-SAN3-06a` só pode assumir a correção se o plano incluir também a fonte única de rótulos e `frontend/src/modules/auth/types.ts`; o apenso da revisão do #487 amplia a pendência para paridade web × app.
- **O-5:** o literal invisível citado em `P-SAN303-TESTE-TAG-INVISIVEL` contém U+200B real; a fidelidade é intencional, embora o caractere não apareça visualmente.
- **O-6:** o verificador real do #489 foi `rev-489-opus`, Claude Opus, sem cruzamento, por *"Claude revisa agora"*. A previsão de Codex no corpo/log daquele PR ficou superada pelo fato executado.
## D-ASS-PLANOS-FRANQUIA-E-CANAL (decisão do dono, 2026-10-30/31; registro B-ASS-00 em 2026-11-03) — trilha da assinatura e do canal externo

- **Falas literais do dono:** *"vamos alinhar a cobrança, nada de deixar pedencias"*; *"Quantidade de planos: docs/02-mapa-modulos.md vale o que esta la."*; *"pagamento, nota fiscais devem ficar prontos"*; *"seus testes valeram como os testes finais. crie esse cofre"*; e, em 31/10, *"siga na recomendação de tudo, exceto p14, ligar Asaas e Focus NFe"*.
- **Regra fixada:** a cobrança recorrente nasce de planos versionados e de franquias de uso; exceder a franquia gera cobrança e não bloqueio. Todo usuário ativo entra na medição, inclusive técnico de campo; o uso de armazenamento considera banco e arquivos; o fechamento é mensal e mantém trilha auditável. Os números comerciais não são publicados neste repositório: **(valores fora do repositório público)**.
- **Canal e cofre:** pagamento e nota fiscal ficam preparados com servidor falso local, cofre de credenciais e habilitação fail-closed. Nenhuma chamada externa ocorre antes da configuração e do ato de habilitar. Os primeiros adaptadores aprovados pelo dono são Asaas e Focus NFe; os demais ficam em bloco posterior.
- **Dono dos blocos:** `B-ASS-01` a `B-ASS-12`, conforme os itens 57–62 e 65 do portão e a Frente 5 do `PLANO_SAN3.md`; `B-ASS-15` é dono dos adaptadores posteriores; `B-INFRA-AWS-01` é dono da integração futura do cofre com o gerenciador de segredos.
- **LEITURA do orquestrador, declarada (§A6):** “ligar” significa habilitar somente quando o canal existir, com credenciais válidas guardadas no cofre; não autoriza chamada externa durante os blocos documentais nem muda a parada para ação externa paga. O desenho técnico detalhado continua sujeito à junta do bloco correspondente.
- **Conflitos, sem consolidação silenciosa:** `docs/revisoes/TRACCAR/PLANO_TRACCAR.md:104` registra o plano pago de rastreamento como add-on e `API_CONTRACTS.md:96-102` mantém contratos planejados que agora ganham os donos desta trilha. Continua ABERTO `P-CONFLITO-ASSINATURA-FILIAL-X-ORGANIZACAO`: esta decisão não escolhe se filial assina, se a matriz agrega a assinatura ou se outra entidade paga. **[Errata de 04/11, N3 de `P-ASS00-RESIDUOS-CONFERENCIA`]** As linhas 96-102 do `API_CONTRACTS.md` da raiz são do Traccar, não da cobrança; o bloco de billing é `docs/claude-code-handoff/API_CONTRACTS.md:96-102` (`## finance / billing`) e, pelo plano corrigido, não muda de dono. Ver `ERRATA-0411-ASS00`.
- **Pergunta ao dono (PADRÃO ainda sem fala):** `src/modules/cloud-charges/**` deve permanecer congelado, sem bloco de remoção, ou deve ser retirado em bloco próprio depois da substituição pelo modelo de assinatura?
- **Conciliação com registros anteriores:** esta entrada consolida sem substituir `D-COBRANCA-ASSINATURA-FRANQUIA`, `D-PAGAMENTO-NOTA-PRONTOS`, `D-COFRE-CREDENCIAIS`, `D-TESTES-FALSOS-SAO-FINAIS`, `D-CANAL-NO-B-ASSINATURA`, `D-CUSTO-PLATAFORMA-LINHA-PROPRIA`, `D-COBRANCA-RESPOSTAS-3110` e `D-P14-ASAAS-FOCUS`.

## REGISTRO-FILA-ORFA-0311 (incidente medido, 2026-11-03, 18:47–18:52 SP; registro de 2026-11-04) — fila de sessão anterior relançou a pré-revisão do #488 e sobrescreveu o parecer

- **Não é decisão do dono.** É registro de incidente de terreno, com a lição.
- **O que aconteceu:** às 18:47 SP, quando a conta 2 do Codex voltou a ter limite, a fila `fila-prerev488.sh`, deixada viva por uma sessão anterior (02/11), relançou a pré-revisão do #488, que já estava mergeado (merge `36ad6aa7`). O orquestrador matou a fila e o processo às 18:52, liberou a conta 2 e removeu o worktree `w-prerev488`.
- **Estrago:** o parecer original da pré-revisão (`prerev-488-sol`, sobre `ea6d4aef`) foi sobrescrito às 18:49. Sobraram a mensagem final do original (APROVADO, sem achados; 22 mutações; 9/9; RBAC 2/2) e o parcial da fila órfã (`prerev-488-parecer.orfa-1849.md`, fora do repositório, gravado às 18:49). **O texto integral do original não foi recuperado**: o log da sessão anterior não traz o arquivo inteiro. O resumo reconstruído às 19:24 é o que está em `omega/juntas/votos/B-PATIO-REC-01-PR488/prerev-488-parecer.md`, e a ata `J-B-PATIO-REC-01-PR488` já o declara.
- **Causa:** a P8 (`D-ORQ-QUEDA-DA-SESSAO`) só retoma o que está no registro de agentes vivos; a fila não estava nele, e nada a procurava.
- **Lição, leitura do orquestrador declarada (§A6):** no início de cada sessão, listar as filas `fila-*.sh` vivas e matar as que não estão no registro de agentes vivos, antes de lançar qualquer coisa. Fila é agente: entra no registro no mesmo passo em que nasce. Mesma família de `D-ORQ-QUEDA-DA-SESSAO` (b), "vigia, auditor e guarda de uma sessão anterior são órfãos".
- **Porteiro do #488** (`porteiro-488-sol`, Codex, 03/11 19:20 SP): LIBERADO COM RESSALVA para o `B-ASS-00`. As ressalvas (ata, R1–R3, `P-PATIO-BODY-PARSER-ANTES-DO-PORTAO`, parecer de pré-revisão reconciliado, `w-prerev488` removido) foram pagas pelo #496 e por esta limpeza.

## D-ANTIGRAVITY-CLAUDE-GPT-0311 (fala do dono, 2026-11-03, ~19:45 SP) — Antigravity com Claude e GPT

- **Fala literal:** *"usar o antigravity com claude/gpt, veja o que esta disponivel"*.
- **Medido pelo orquestrador às 19:31 SP (`/usage`):** Claude e GPT com a janela de 5 h em 100% e 48% do semanal (renova em 10/11 13:19 SP); Gemini em 100%. O catálogo tinha `claude-opus-5-5` (low/medium/high), `claude-sonnet-5-5` e `gpt-oss-120b`; o único GPT disponível era o `gpt-oss-120b`.
- **Distribuição, leitura do orquestrador declarada (§A6):** o dev do `B-APAR-DASH` (Dashboard com três aparências) foi para o `claude-opus-5-5-high`, porque tela é do Claude (`D-DESIGN-SO-CLAUDE`). Antes do código entrou a Emenda 4 do `B-APAR-3-plano.md` (achado A3).
- **Limite:** o Sonnet e o GPT-OSS seguem abaixo do nível menor (`D-BRACOS-0211-0311`).

## D-CONFERENCIA-APARENCIAS-PELO-ORQUESTRADOR (decisão do dono, 2026-11-03, ~20:05 SP) — a conferência do dev das três aparências é do orquestrador

- **Fala literal:** *"a conferencia do dev das tres aparencias é sua, nao confio em ninguem ao nao ser vc para isso"*.
- **Regra:** nas telas das três aparências, quem confere o dev é o orquestrador, na sessão. Não conferem o Codex, o Gemini, o Antigravity nem um subagente.
- **Leitura do orquestrador, declarada (§A6):** conferir não é escrever no objeto (§C7 item 11(6)); o achado volta para o dev. A Emenda 4 do `B-APAR-3-plano.md`, que passava a conferência da emenda ao revisor Codex, passa a ser conferida pelo orquestrador.
- **#493:** mergeado (`18e54804`, `gh pr view 493`) por volta das 20:00 SP, com a conferência do Codex, momentos antes desta fala. O orquestrador o conferiu depois, na `main` (`REGISTRO-CONF-493-0311`, abaixo).
- **Conflito §A2, registrado e não consolidado no contrato:** `CLAUDE.md` §C7 item 11(1) (e o espelho `AGENTS.md`) manda o verificador ser do outro modelo e não dá ao orquestrador o papel de conferente. A fala do dono vale acima (fonte 1, §A1) para estas telas. O contrato (§4 e §C7 item 11, nos dois espelhos) precisa receber a regra num PR de governança; até lá, vale esta entrada.

## REGISTRO-CONF-493-0311 (conferência do orquestrador, 2026-11-03, ~20:30 SP) — CONFERIDO

- Parecer fora do repositório (`revisoes/conf-493-orquestrador.md`): as três aparências da tela de Ordens de Serviço batem com a maquete, os testes passam 1636/1636 e a mutação própria em `canRevokeDispatch` ficou vermelha.
- Achado pre-existente, não bloqueante: em 390 px a web rola de lado por causa do shell. Vira `P-WEB-SHELL-CELULAR-ROLA-DE-LADO`.

## D-BRACOS-POR-API-0411 (falas do dono, 2026-11-04, madrugada) — braços por API, com nome próprio

- **Falas literais** (a fonte não registra a hora de cada uma; todas são anteriores às 02:45 SP, e os arquivos de validação dos modelos são de 02:16 e 02:25 SP):
  - *"meu querido, vamos adicionar umas apis e alguns modelos para nos ajudar tipo o que acontece com o codex, podemos?"*
  - *"pode usar essa chave mesmo, nao vou revogar"*
  - *"quero que liste e valide os modelos (...) quero cada agente com seu nome. por exemplo 'Nemotron Nvidia'"*
- **Feito, fora do repositório:** registro de braços com nome próprio por braço; perfis do Codex por provedor (NVIDIA, Groq e OpenRouter); um validador de modelos; os resultados da validação no painel do orquestrador. As chaves ficam só em variáveis de ambiente do usuário. **Nenhuma chave, prefixo de chave ou caminho de credencial entra neste repositório.**
- **Leitura do orquestrador, declarada (§A6):** braço novo começa como segundo revisor e em tarefa simples, até passar numa tarefa-teste com gabarito. O contrato (`CLAUDE.md` §C7.6 e o espelho `AGENTS.md`) precisa ganhar esses braços num PR de governança; até lá, eles não ocupam cadeira, inspetor, porteiro nem dev de bloco de risco, e a escada do §C7.6-bis continua valendo para os papéis de gate.

## D-NEMOTRON-0411 (falas do dono, 2026-11-04, madrugada) — Nemotron como alvo, com teste contra o Claude

- **Falas literais:** *"mire em Nemotron 3 Ultra"*; *"aprovo e pode dar mais moral para ele, compare ele com uma tarefa sua"*.
- **Leitura do orquestrador, declarada (§A6):** a comparação é a tarefa-teste com gabarito: revisar o PR #497 e comparar com o parecer `rev-497-opus`.
- **Medido neste registro:** o parecer da tarefa-teste (`revisoes/bench-497-nemotron-parecer.md`, fora do repositório, gravado às 02:39 SP) tem texto corrompido a partir das primeiras linhas de achados. **Não conta como aprovação na tarefa-teste**; o Nemotron segue na regra de braço novo de `D-BRACOS-POR-API-0411`.

## D-OPENROUTER-EXCECAO-0411 (decisão do dono, 2026-11-04, madrugada) — a OpenRouter é exceção

- **Fala literal:** *"a openrouter e uma excesao... vamos usar estes modelos dela"*. Os modelos são Nemotron Ultra, Super, Lightning e Nano, e North Code, todos na faixa `:free`.
- **Leitura do orquestrador, declarada (§A6):** é exceção à decisão de não usar revendedor de IA (`D-REGISTRO-DONO-2026-10-26-A-27`, *"desisto, nao vale o risco"*), só para a OpenRouter e só para esses modelos. A recusa de 27/10 continua valendo para os demais.

## D-SEM-GPT-OSS-GROQ-0411 (decisão do dono, 2026-11-04, ~02:45 SP) — GPT-OSS pela Groq fora

- **Fala literal:** *"nao vamos usar GPT-OSS Groq"*.
- **Efeito:** o GPT-OSS da Groq saiu do registro de braços. O Qwen da Groq fica parado, porque a Groq não aceita o pedido do Codex.

## D-BRACOS-SEM-SANDBOX-0411 (decisão do dono, 2026-11-04, madrugada) — braços sem sandbox

- **Fala literal:** *"Eu quero que os bracos rodem sem sandbox, faca uma autorizacao permanente em /permissions"*.
- **Fato:** o filtro do Claude Code impediu o orquestrador de editar as próprias permissões; o dono recebeu o bloco pronto para colar. A fonte não registra se ele foi aplicado.
- **Leitura do orquestrador, declarada (§A6):** a autorização vale para os braços como executores; não muda escopo de bloco, paradas irredutíveis (§C7.5) nem a proibição de segredo no repositório.

## REGISTRO-PROMPT-APP-CAMPO-0411 (pedido do dono, 2026-11-04, ~03:30 SP) — prompt externo do app de campo

- **Fala literal:** *"quero um prompt para o emergent criar uma versao do app de campo, coloque tudo que vai precisar, endpoints a resposta, imagine tudo"*.
- O prompt existe **fora do repositório** (autor `prompt-emergent-opus`, medido em `origin/main@b10e539a`; varredura de segredo = 0). O conteúdo dele não é versionado.
- O levantamento revelou sete achados de produto, registrados como pendências com dono a atribuir pelo orquestrador: `P-MOBILE-ROTAS-SEM-SERVIDOR`, `P-MOBILE-SYNC-ESTOQUE-TIPOS`, `P-MOBILE-STATUS-NOMES`, `P-RBAC-FIELD-TECHNICIAN-DESPESA`, `P-OS-TIPO-GUINCHO-PRESTADOR`, `P-AUTH-TOKEN-LOCAL-CLAIMS` e `P-API-ENVELOPES-IRREGULARES`.

## REGISTRO-0411-ITEM44-499-500-501 (fatos medidos, 2026-11-04) — release sem internet, ensaio parcial e marco de KPI

- **Defeito de produto achado pelo ensaio do item 44 (~08:30 SP):** o manifest principal do Android não declarava `android.permission.INTERNET`. Fechado pelo PR #499 (merge `8d7a99ff`); pendência `P-MOBILE-SEM-PERMISSAO-INTERNET-RELEASE`, FECHADA.
- **Defeito da ferramenta do orquestrador:** a fila do dev do item 44 marcou "PRONTO PARA REVISÃO" porque o relatório trazia a frase "não foi escrito `PRONTO PARA REVISÃO`". A checagem passou a exigir a marca no começo da linha (`^PRONTO`).
- **PR #500** (`B-SAN3-10b`, item 44, PARCIAL; merge `9bb0074b`): conferência `conf-500-opus` (04/11 ~11:30 SP), CONFERIDO COM RESSALVA no head `c41c482e`, sem nada grave. O que sobra vira `P-SAN3-10B-BATERIA-B8-FORMATOS` e `P-SAN3-10B-OP8-PASSO6`. O item 44 segue PARCIAL: faltam F3, Op-10 e Op-8 mobile, que já podem rodar depois do #499, e a F4 (`P-SAN3-10B-F4-SEED-ISOLADO`).
- **PR #501** (marco de KPI de 04/11, autor `kpi-0411-opus`; merge `0c3c7826`): vendável em 43% (30/69). A queda de 48% para 43% veio do denominador (o #497 levou o portão a 63 itens mais 6 atos), não de regressão. O item 54 ficou fora da conta porque as duas pendências do painel seguiam ABERTAS; este registro as fecha. Revisão `rev-kpi-0411-opus`: APROVADO, com a nota que vira `P-KPI-PAINEL-EXPLICA-DENOMINADOR`.
- **Item 54 FECHADO** neste registro: `P-KPI-ROADMAP-CONGELADO` e `P-KPI-RECENT-CONGELADO` com a evidência do #494 (merge `4f260796`, `tests/kpi-painel-frescor.test.ts`, 25 testes, R0 `ok` no CI do merge `41739911616`) e do #501, o primeiro marco escrito com o guard na `main` (25 `ok`, 0 `not ok` de `frescor:` no CI do head `f1b9ef3c`, run `41849732792`).

## ERRATA-0411-REV496 (achados BAIXA do revisor do PR #496, registrados em 2026-11-04)

- Revisão `rev-496-opus` do #496: APROVADO COM AJUSTES, cinco achados BAIXA. Pelo §C7 item 10(3), achado não grave de registro não segurou o merge.
- **F-1:** em `D-APAR-3-RESPOSTAS-0311`, a declaração da fonte ("sem cruzamento entre modelos, declarado, item 11(2), por escolha do dono") foi restaurada, e a frase acrescentada pelo redator ficou marcada como leitura. Marca anexada à própria entrada, sem apagar texto.
- **F-2:** em `D-APAR-3-IMPLEMENTAR-0311`, "enquanto houver limite" ficou marcado como leitura do redator; em `D-CRUZAMENTO-POR-LIMITE-0311`, o bullet "Conflito" ficou marcado como conclusão do orquestrador. Marcas anexadas, sem apagar texto.
- **C-1:** os vereditos que ficaram fora:
  - **porteiro dos consertos da demo** (`porteiro-demofix-opus`, 03/11 ~13:00 SP): LIBERADO COM RESSALVA para o `B-ASS-00`; merges #490 `00f93b5e`, #491 `0f2853cf` e #492 `f59994ad`, com o código idêntico ao verificado pelo Codex em 02/11 (diff vazio contra `a90fb81b`). **Leitura do orquestrador sobre o item 3 do porteiro, declarada:** as "duas pendências abertas" (filial × organização na assinatura, e quem recebe) já tinham resposta do dono de 02/11 ~23:45 (`D-PATIO-RESPOSTAS-0211`); o `B-ASS-00` devia conferir na `main` que o #489 entrou antes de consolidar, e entrou: #489 `a655fca9` antes do #497 `b10e539a` (`git log origin/main`);
  - **porteiro do #487** (`porteiro-487-opus`, 03/11): LIBERADO COM RESSALVA para o `B-SAN3-10c`, com o placeholder do item 48 em `P-SAN3-19-PLACEHOLDER-CHAVE-CRUA`;
  - **ramo remoto `demo/investidor`** (`d1fab3bc`, 29/08), ainda no `origin` (`git ls-remote --heads origin 'demo/*'`, medido em 04/11). A fonte diz "Decidir: aposentar." **Ninguém decidiu ainda**; fica como pergunta ao dono, sem apagar o ramo.
- **C-2:** a ata `J-B-PATIO-REC-01-PR488` ganhou a seção "Quedas (P6)": nenhuma queda registrada.
- **H-1:** a mesma ata passou a dizer seis linhas redigidas em quatro arquivos, em vez de "quatro referências".

## ERRATA-0411-ASS00 (resíduos da conferência do conserto do PR #497, registrados em 2026-11-04)

- **N3:** em `D-ASS-PLANOS-FRANQUIA-E-CANAL`, `API_CONTRACTS.md:96-102` aponta, na raiz, para o contrato do Traccar (`operator_history_ambiguous` e o cabeçalho dos eventos do B-TRC-02). O bloco de billing é `docs/claude-code-handoff/API_CONTRACTS.md:96-102` (`## finance / billing`) e, pelo plano corrigido, não muda de dono. Errata anexada à entrada.
- **N2:** o item 62 do portão cita `RBAC_MATRIX.md:49` (Finance); a linha do Billing é a 50.
- **Fora do escopo deste registro:** as linhas 139 (item 59) e 142 (item 62) do `docs/revisoes/SAN3/PLANO_SAN3.md` repetem as duas citações; este registro só pode tocar a linha do item 54. Ficam em `P-ASS00-RESIDUOS-CONFERENCIA`, com o `B-ASS-04` como dono.
- **N4 e N5:** feitos em `pendencias.md` (ver `P-ASS00-RESIDUOS-CONFERENCIA`).

## D-CLAUDE-SO-ORQUESTRACAO-0411 (decisão do dono, 2026-11-04, ~22:50 SP) — o Claude só orquestra por 24 horas

- **Fala literal:** *"claude so orquestração nas proximas 24 horas"*.
- **Efeito:** até ~05/11 22:50 SP, o Claude não executa nada: nem dev, nem revisão, nem conferência, nem registro. O dev do Dashboard (tela, que é só Claude) recebeu PAUSA e retoma depois da janela.

## D-LISTA-API-DEEPSEEK-0411 (decisão do dono, 2026-11-04, ~23:20 SP) — a API oficial da DeepSeek entra no catálogo

- **Fala literal:** *"atualize a lista de api (...) tome o devido cuidado pois minhas keys estao ae e nao vou revogar, vou dar essa moral pra vc"*.
- **Novo provedor:** a API oficial da DeepSeek (paga). A chave fica só na variável de usuário `ERP_AGENTE_DEEPSEEK_KEY`; **nenhuma chave, prefixo de chave ou caminho de credencial entra neste repositório.**
  - O catálogo atual tem `deepseek-v4-pro` e `deepseek-flash`; os nomes antigos `deepseek-chat` e `deepseek-reasoner` ainda respondem. Os dois aceitam o formato do Codex.
  - Braços `DP` (DeepSeek Pro) e `DF` (DeepSeek Flash), no perfil `codex-deepseek`.
  - Teste pelo lançador OK: 23 scripts, o 1º é `up`, em 7 a 10 s.
- As outras entradas da lista (Groq Llama 3.3 e Qwen 2.5 Coder, Nemotron 70B, DeepSeek R1 free) continuam fora do catálogo dos provedores.
- **Leitura do orquestrador, declarada (§A6):** é serviço pago. Antes de usar como braço de trabalho, vale um teto em dólar por tarefa, como o do Gemini (`D-GEMINI-PRO-API-TETO`); ao dono cabe dizer o teto.
- **Nota de data, declarada (§A6):** a fonte rotula esta decisão como "05/11 ~23:20 SP"; pela ordem cronológica (depois de 22:50 de 04/11 e antes de 00:00 de 05/11), é 04/11 ~23:20 SP (em UTC já é 05/11).

## D-DEEPSEEK-PRO-PLANO-0511 (decisão do dono, 2026-11-05, ~00:00 SP) — o plano do DeepSeek Pro e o braço via OpenRouter

- **Falas literais:** *"então dê de cacete no deepseek pro, bote pra foder. passe o plano para minha aprovação pro deepseek pro"* e *"seguinte, o openrouter tem creditos, use o deepseek pro por la tambem"*.
- **Plano do DeepSeek Pro:** apresentado ao dono com papéis, orçamento com teto por tarefa, primeira rodada e regras. O dono respondeu acrescentando os créditos da OpenRouter.
- **Braço novo `OD` (DeepSeek Pro OpenRouter):** `deepseek/deepseek-v4-pro` pelos créditos da OpenRouter. A conta deixou de ser gratuita. Chat e responses OK. **(Sem valor comercial nem saldo neste registro — repositório público.)**
- **Leitura do orquestrador, declarada (§A6):** a autorização do dono vale para usar o DeepSeek Pro pelo saldo oficial e pelo crédito da OpenRouter, com teto por tarefa e conferência.

## D-DEEPSEEK-HORARIO-PICO-0511 (decisão do dono, 2026-11-05, ~01:45-02:00 SP) — o DeepSeek oficial só fora do horário de pico

- **Falas literais:**
  - *"pare os codex, eles so entram em horario de pico do deepseek junto com openroutes/deepseek que nao tem horario de pico. use e abuse do deepseek oficial agora, pode rodar quantos trabalhos o sistema aguentar, ate o limite acabar"*
  - *"o deepseek oficial so usamos fora do horario de pico"*
- **Fato técnico (página oficial `https://api-docs.deepseek.com/quick_start/pricing`, lida em 05/11):** fora do pico custa a metade. O pico vai das 01h às 04h e das 06h às 10h UTC, de segunda a sexta (22h–01h e 03h–07h em SP). Fora do pico: o resto, os fins de semana e os feriados chineses.
- **Aplicado na ferramenta (fora do repositório), `ferramentas/fila-lib.sh`:**
  - Fora do pico: só o DeepSeek oficial, sem a trava de uma tarefa por braço, enquanto houver saldo e memória (≥ 4 GB, P8).
  - No pico: os Codex (uma tarefa por conta) e o DeepSeek pela OpenRouter (uma por vez).
  - Sem saldo fora do pico, a fila espera o pico.
- **Leitura do orquestrador, declarada (§A6):** o dono disse *"pode rodar quantos trabalhos o sistema aguentar"* — isso substitui, só para o DeepSeek oficial, a regra "UMA tarefa por vez em CADA braço" de 27/10. O feriado chinês é tratado como pico, para pender ao custo menor; nos Codex isso só consome cota.

## REGISTRO-BRACOS-TESTES-0511 (fatos medidos, 2026-11-04/05) — resultado das tarefas-teste dos braços

- **DeepSeek Pro (`DP`, API oficial):** na revisão do #497, achou **8 de 8** achados do gabarito (`rev-497-opus`), com o mesmo veredito (APROVADO COM AJUSTES). O orquestrador conferiu 2 afirmações no commit e não achou nada inventado.
- **DeepSeek Pro via OpenRouter (`OD`), teste de código do item 54:** resultado BOM — o plano tem escopo exato e cita as fontes; o guard tem 4 regras dentro dos JSON, sem git e sem relógio; 4 testes verdes nos dois fusos, mais os guards existentes com 17 de 17; 3 mutantes mortos, com a saída real. **Faltou:** testes com dados fictícios (só usou dado real) e falha fechada para campo malformado. **Leitura do orquestrador, declarada:** liberado para dev de baixo risco, sempre com conferência.
- **Nemotron (2º teste, regras de prova):** reprovado — achou 2 de 8 (o item 65 e a PD sem URL). Errou a gravidade (item 65 como GRAVE) e chamou a PD sem fontes de "por design" sem prova. Uma medição enganou, porque contou linhas de contexto do diff (FILIAL-X-ORGANIZACAO) e concluiu que não havia achado. Não gravou a evidência incremental. O parecer saiu íntegro. **Leitura do orquestrador, declarada:** melhorou em relação ao 1º teste, mas não serve como revisor.
- **Grátis da OpenRouter (revisão por chat do #497):** Nemotron 3.5 Super acertou 4 de 8; Dots 3 Note, 1,5 de 8; North Mini Code devolveu a resposta vazia; Gemma 4 e Xing deram erro 429. **Nenhum grátis serve como revisor único.**
- **Nota:** sem custo em dinheiro nem saldo neste registro (repositório público).

## D-ASS02-M1D-AUTORIZADA (decisão do dono, 2026-11-05, ~02:00 SP) — a migração de dados M1-d do B-ASS-02 está autorizada

- **Contexto:** depois de explicar a M1-d e recomendar *"autorizar"*, o orquestrador fez a pergunta *"Autoriza a M1-d?"*. A M1-d é a migração de dados que cria os 6 planos (Starter, Professional, Business, Enterprise, Rastreamento Básico e Rastreamento Plus) sem preço, idempotente, numa transação única, e cuja reversão nunca apaga plano com versão.
- **Fala literal:** *"manda o deepsek fazer"*.
- **Leitura do orquestrador, declarada (§A6):** isto autoriza a M1-d (`<carimbo>_ass02_seed_subscription_plans`), a 4ª migração de dados, que estava fora da lista da P1 de 31/10. A execução fica com o DeepSeek Pro: o oficial fora do pico e, no pico, o mesmo modelo pela OpenRouter. A pendência `P-ASS02-M1D-AUTORIZACAO` não nasce aberta: este registro grava a decisão `D-ASS02-M1D-AUTORIZADA`.

## D-CODEX3-FORA-DO-PICO-0511 (decisão do dono, 2026-11-05, ~08:30 SP) — o Codex 3 também trabalha fora do pico da DeepSeek

- **Fala literal:** *"o codex 3 pode trabalhar fora do pico"*.
- **Aplicado na ferramenta (fora do repositório), `ferramentas/fila-lib.sh`.**
- **Leitura do orquestrador, declarada (§A6):** fora do pico da DeepSeek, o Codex 3 vem primeiro, porque é assinatura e não gasta saldo; sem limite nele, entra o DeepSeek oficial; os Codex 1 e 2 seguem só no pico.
- **Fato do mesmo período (não é decisão; lição registrada):** às 05/11 ~08:23 o orquestrador leu UTC como hora de SP no Git Bash, deduziu uma suspensão inexistente e parou à toa o dev do B-ASS-02, que estava saudável; a fila o retomou às 08:24 e o parcial foi medido.

## D-B-ASS-03-SEM-JUNTA-0511 (decisão do dono, 2026-11-05 noite e 06/11 ~00:30 SP) — a rodada do B-ASS-03 sem junta, com revisor sênior

- **Falas literais (05/11 noite):**
  - *"vamos testar nesse bloco cortar a junta, sera assim, revisor senior, depois do merge outro revisor(porteiro). o que achas? na pior das hipoteses voltamos a este pr e fazemos com junta"*
  - *"as 01:00 am vc dispara o deepseek. as 03:00 am vc entra no jogo, cordando e orquestrando, quero uma tarefa por vez para todo mundo nesta rodada, esforço medio (vc opus medio), o esforço alto esta bloqueado nessa rodada, exceto o revisor que vai ficar no lugar da junta"*
  - *"agende o deepseek e vc para esta noite"*
- **Leitura do orquestrador, declarada (§A6):** é exceção PONTUAL ao `D-JUNTA-FLUXO-RAPIDO`, só para o B-ASS-03, e não regra nova. Travas: o revisor sênior trabalha em esforço alto, executando mutações e a prova `-db` de isolamento; o conserto vem antes do merge; o porteiro revisor é outra identidade e trabalha em esforço médio; se o porteiro achar algo GRAVE, o PR é revertido e o bloco refeito com junta; registra-se o que cada etapa achou.
- **Fala literal (06/11 ~00:45 SP):** *"nao reverta Se o porteiro achar algo grave, corrija e termine o bloco. as 7 da manha quando fizer o estado faça tambem sua analise sobre a troca da junta"*. Isto substitui a trava "reverter o PR" da leitura acima: achado GRAVE do porteiro leva a conserto por um dev que não achou, conferência por quem não consertou, e o bloco termina. Às 07:00, o estado da madrugada vai junto com a análise da troca da junta.
- **Fala literal (06/11 ~00:50 SP):** *"03h00: eu entro para orquestrar. e codificar tambem"*. A partir das 03:00, o Claude assume o dev do B-ASS-03 como identidade declarada `dev-ass03-opus` (Opus, esforço médio; §C7 item 11(6)), sempre uma tarefa por vez. O revisor sênior é de outro modelo (Codex 3 ou DeepSeek).
- **Agendado:** `ferramentas/agenda-0611.sh` dispara à 01:00 o dev do B-ASS-03 no DeepSeek oficial, em esforço médio; o orquestrador entra às 03:00 por `CronCreate`; `painel/uma-por-vez.txt` liga a trava de uma tarefa no DP.

## D-SPLIT-NO-PROVEDOR-0611 (decisão do dono, 2026-11-06, ~01:30 SP) — a margem das operações de pagamento é separada por split no provedor

- **Fala literal:** *"split no provedor. A plataforma recebe dinheiro de terceiros?	não, no pagamento a api retira as nossas margens e ja separa la, vamos deixar isso claro no contrato"*.
- **Decisão técnica:** a margem por operação é feita por **split no provedor**. O provedor de pagamento separa a parte da plataforma no ato do pagamento; o restante vai direto para a conta do cliente; a plataforma não recebe nem repassa o dinheiro do cliente. O contrato deixa isso explícito. Resolve a parte do repasse no conflito com 02/11.
- **Leitura do orquestrador, declarada (§A6):** a parte que cai na conta da plataforma é a tarifa dela pelo serviço. Fica para o parecer jurídico e contábil: a redação do contrato, a emissão da nota sobre a tarifa e se o split do provedor atende ao modelo. Pendência a nascer: `P-ASS-SPLIT-MARGEM-CONTRATO`, dono do produto mais o bloco de pagamento (`B-ASS-06`/`B-ASS-08`).

## D-REVISOR-SENIOR-505-0611 (decisão do dono, 2026-11-06, ~04:15 SP) — quem revisa e fecha o B-ASS-03 sem junta

- **Fala literal:** *"vc pode fazer, seja o revisor e feche isso, apos o merge retornar o estado"*.
- **Leitura do orquestrador, declarada (§A6):** o revisor sênior do #505 é um subagente Claude com identidade nova e sem o contexto da sessão (`rev-ass03-senior-opus`, esforço alto), porque a sessão foi o dev das F5–F7 e quem fez não verifica. O porteiro, depois do merge, é outra identidade nova, em esforço médio.

## D-SEGUNDO-REVISOR-CALCULO-0611 (decisão do dono, 2026-11-06, ~08:00 SP) — B-ASS-04 com Claude e DeepSeek, e um segundo revisor só do cálculo

- **Fala literal:** *"pode fazer o segundo revisor só para o cálculo. comece o registro e o B-ASS-04 agora, vc vai dividir com o deepseek essa tarefa, não so orquestrar, ajudar na codificação tambem, vc e o deepseek sao os desenvolvedores de plantão hoje, se colocar so o deepseek nao tem credito se ajudar dá certo. pode começar claude"*.
- **Leitura do orquestrador, declarada (§A6):** o DeepSeek faz o registro (texto, barato); o Claude programa o B-ASS-04 (`dev-ass04-opus`, esforço médio); a revisão vai para o DeepSeek, que é outro modelo: revisor sênior em esforço alto mais um **segundo revisor só do cálculo**; depois vêm a conferência e o porteiro.
- **Resultado medido (registro de 06/11 tarde; não é decisão nova):** o B-ASS-04 entrou na `main` pelo PR #507 (merge `e4e181f2`, 06/11 ~13:23 SP). O revisor do cálculo achou o único grave do bloco (A-01, versão do add-on não fixada no refechamento), que o revisor sênior não achou. O DeepSeek também escreveu as corridas do F3 (`dev-ass04-corridas`). Ata: `omega/juntas/R-507-revisores-ass04.md`. A triagem é a Emenda 1 ao §4.4 do plano da rodada, fora do repositório.


## D-ASSINATURA-PAUSA-E-MANTER-0811 (decisão do dono, 2026-11-06 ~15:25 SP e 2026-11-08 ~08:00 SP) — a trilha da assinatura parou para a conversa com os sócios e segue

- **Fala literal (06/11 ~15:25 SP):** *"Estamos mexendo com assinatura, para não deixar coisa atravessada vou me reunir com os sócios e decidimos isso"*.
- **Leitura do orquestrador, declarada (§A6), aplicada de 06/11 a 08/11:** a trilha `B-ASS` ficou parada: o PR #510 (`B-ASS-05`, cofre) ficou aberto sem junta e sem merge, e nenhum `B-ASS-06+` começou. O PR #509 (marco de KPI, só números do que já estava na `main`) foi concluído.
- **Fala literal (08/11 ~08:00 SP):** *"as assinaturas estao ok, vamos manter"*.
- **Efeito:** a trilha `B-ASS` segue como está no plano, e o `B-ASS-06` vem depois do merge do #510.
- **Fato medido (não é decisão):** a junta completa do #510 rodou em 08/11 entre ~08:10 e ~10:33 SP e aprovou por 3 a 0, sem achado; a ata é `agent-orchestration/omega/juntas/J-510-cofre.md`.

## D-TRES-BRACOS-UMA-TAREFA-0811 (decisão do dono, 2026-11-08 ~08:00 SP) — Claude, Argon e DeepSeek, uma tarefa por vez cada um

- **Falas literais:** *"tem o deepseek, o plano e vc o argon e o deepseek"*; *"vc entra no desenvolvimento tambem junto com o deepseek e argon, a oequestracao e sua tambem"*; *"o deepseek faz uma tarefa por vez, o argon e vc tambem"*; *"disparem vc cobre quem cair"*.
- **Decisão:** nesta rodada os braços são o Claude (orquestração e desenvolvimento), o Argon (Antigravity) e o DeepSeek oficial (fora do pico). Cada um faz uma tarefa por vez. Para o DeepSeek, isto vale acima de "vários ao mesmo tempo fora do pico" (05/11), e liga `painel/uma-por-vez.txt`. Quando um braço cai, o Claude cobre.
- **Leitura do orquestrador, declarada (§A6):** continua valendo o cruzamento de `D-UM-FAZ-OUTRO-VERIFICA`: o que o Claude desenvolve é conferido pelo DeepSeek ou pelo Argon; o que o Argon ou o DeepSeek desenvolvem é conferido pelo Claude. O Gemini (inclusive o Argon) segue só como segundo revisor e nunca como revisor único (`D-GEMINI-SEGUNDO-REVISOR`); como dev, ele é conferido pelo Claude. Tela segue só no Claude (`D-DESIGN-SO-CLAUDE`).

## D-CI-GITHUB-COBRANCA-0911 (decisão do dono, 2026-11-09) — tirar e religar a exigência de CI do GitHub conforme a cobrança

- **Fato (08/11 ~23:37 → 09/11 ~03:15):** o GitHub Actions parou por cobrança (jobs não iniciavam); o dono tirou e depois religou a exigência dos 7 checks na regra da `main` pela UI; backup em `ci-local/ruleset-21453239-restaurar.json`. A cobrança foi regularizada ~03:15 e tudo voltou ao normal.
- **Leitura do orquestrador, declarada (§A6):** com o Actions de volta, o CI local (`ferramentas/ci-github.sh`, montado e provado 2×) vira reserva; a exigência dos 7 checks segue ativa na regra da `main`.

## D-CHECKUP-CONCLUSAO (decisão do dono, 2026-11-09) — cada tarefa limpa só o que criou, com Docker e gradle por coordenação

- **Decisão:** cada braço/tarefa roda um checkup de conclusão ao terminar; remove só o que esta tarefa criou (containers e worktrees próprios) e nunca toca container, worktree, processo ou Docker de outro agente vivo; o Docker desliga só se esta tarefa o ligou e ninguém mais o usa; o cache do Gradle/Android só se esta tarefa o regenerou e não há bloco mobile nos próximos 7 dias. Reporta em 1 linha.
- **Aplicado na ferramenta (fora do repositório), `ferramentas/checkup-conclusao.sh`.**

## D-PLANO-BRACOS-V3-0911 (decisão do dono, 2026-11-09, ~07:56 SP) — plano v3 dos braços: DeepSeek teto US$ 2, Claude coordena e cobre, Codex volta 15:32

- **Fala literal:** *"pode ir (plano v3)"*.
- **Decisão:** DeepSeek oficial = registro da noite + item 47 (teto US$ 2); Antigravity Opus 4.6 = dev do B-ASS-07; Claude = coordena e cobre; Codex volta 15:32 (junta do B-ASS-07 + B-O6R-03b).
- **Atualização (~08:01):** o Antigravity caiu (quota ~15/11) no dev do B-ASS-07, sem parcial; B-ASS-07 reatribuído ao Codex 1 às 15:33 e B-O6R-03b ao Codex 3; Claude assume o replano do B-USERS.

## D-USERS-SEG-PSEG-RESPOSTAS (decisão do dono, 2026-11-10 03:42 SP) — respostas P-SEG-1/2/3 do B-USERS-ACESSO-SEG

- **Fala literal:** *"aprovo recomendação"*.
- **Decisão:**
  - **P-SEG-1:** verifica somente a existência de vínculo nas outras organizações, dentro da transação do reset, sem dado de outra organização na resposta nem na auditoria além do que a recusa da `D-USERS-1` já revela.
  - **P-SEG-2:** a senha provisória dá sessão somente para trocar a senha; enquanto `must_change_password = true`, não há troca de organização, religação de conta nem permissão, e reset × religação simultânea ficam serializados. O residual do token de acesso antigo na janela já aceita pela `D-USERS-2` vira pendência com dono.
  - **P-SEG-3:** ficam ratificados os arquivos do store e os tipos no PERMITIDO, a rota do reset em `auth.routes.ts`, a classe `N` no censo, os endurecimentos da S7 e a documentação da rota nova e dos 409 em `API_CONTRACTS.md`.

## D-REINICIO-SOMENTE-1011 (decisão do dono, 2026-11-10 13:30 SP) — autorização pontual para reiniciar a máquina

- **Fala literal:** *"Reiniciar somente"*.
- **Decisão:** autorização válida apenas para o reinício daquela ocorrência; não autoriza desativar nem alterar o adaptador de vídeo.

## D-J527-CLAUDE-MEDE-ITENS-C1 (decisão do dono, 2026-11-10 19:01 SP) — sucessor mede os itens interrompidos da C1

- **Fala literal:** *"Claude mede os 2 itens (Recomendado)"*.
- **Decisão:** após o filtro interromper a cadeira C1 do PR #527, um sucessor Claude mede os itens 1 e 3 no terreno herdado, respeitando P3 e sem contornar os filtros.

## D-USERS-TROCA-SENHA-TELA-JUNTO (decisão do dono, 2026-11-10 20:11 SP) — mantém a trava e entrega a tela no conserto

- **Fala literal:** *"Mantém a trava e faz a tela junto"*.
- **Decisão:** o conserto do PR #527 mantém a sessão provisória restrita e entrega junto a tela mínima de troca de senha na web e no app de campo, após maquete com três opções.

## D-TROCA-SENHA-TRES-APROVADAS (decisão do dono, 2026-11-10 21:11 SP) — três aparências aprovadas

- **Fala literal:** *"Aprovo as 3 (Recomendado)"*.
- **Decisão:** as opções A, B e C da troca de senha ficam aprovadas na web e no app.

## D-TROCA-SENHA-APP-A-AGORA (decisão do dono, 2026-11-10 21:11 SP) — app entrega A agora

- **Fala literal:** *"Só a A agora; B e C depois (Recomendado)"*.
- **Decisão:** o app entrega a aparência A agora; B e C aguardam o seletor de aparência do app.

## D-TROCA-SENHA-WEB-SEMPRE-A (decisão do dono, 2026-11-10 21:11 SP) — sessão restrita web abre na A

- **Fala literal:** *"Sim, sempre na A (Recomendado)"*.
- **Decisão:** na web, a sessão restrita abre sempre na aparência A; as três aparências permanecem registradas.

## D-TROCA-SENHA-MOSTRA-EMAIL (decisão do dono, 2026-11-10 21:11 SP) — mostra o e-mail da própria sessão

- **Fala literal:** *"Sim, mostrar (Recomendado)"*.
- **Decisão:** a tela mostra “Entrando como <e-mail>”, usando somente o e-mail da própria sessão.

## D-API-CLAUDE-PRIORITARIA-E-TETO (decisões do dono, 2026-11-10 20:59 e 21:18 SP) — API Claude prioritária com teto de gasto

- **Fala literal (20:59 SP), com o valor tirado:** *"use a api da anthropic como modelo prioritario ate restar"* [o saldo residual definido pelo dono]. O trecho entre colchetes substitui o valor que o dono falou, porque o repositório é público; o resto é literal.
- **Falas de 21:18 SP:** o dono informou o saldo de partida e, depois, fixou o teto total de gasto da API. As duas falas são só valores e não são reproduzidas aqui (repositório público).
- **Decisão:** as tarefas vão primeiro ao braço pago da API Claude, pelo lançador na variante segura (`D-API-CLAUDE-LANCADOR-SEGURO`), até restar o saldo residual definido pelo dono, que é a parada. Continuam valendo o cruzamento (um faz, outro modelo verifica) e o design só no Claude. O teto total de gasto da API, definido pelo dono, conta a partir do dia UTC 2026-11-11, com um teto diário; o lançador recusa a tarefa cujo teto, somado ao gasto, passe disso. Números, saldo e preço ficam fora do repositório.
- **Junta de 5:** a autorização do dono substitui, para este uso, a junta de 5 que o §C7 item 1 pede para serviço externo pago.
- **Medida do gasto:** a chave de usuário não lê saldo nem custo (exige chave de administrador); o orquestrador soma o gasto pelo `usage` de cada chamada, com o preço por token da tabela da API, a partir do saldo de partida dado pelo dono.

## D-API-CLAUDE-MODELO-DIFERENTE (decisão do dono, 2026-11-10 21:00 SP) — API e sessão contam como modelos diferentes

- **Fala literal:** *"trate a api como modelo diferente de vc"*.
- **Decisão:** para o cruzamento de “um faz, o outro verifica”, o Claude da API conta como modelo diferente do Claude da sessão.

## D-CARGA-POR-CAPACIDADE-1011 (decisão do dono, 2026-11-10 21:24 SP) — carga segue a capacidade medida

- **Contexto (fonte):** a fala responde a "porque limite de 2 trabalhos?" e à proposta de 4.
- **Fala literal:** *"a regra agora é enquanto o sistema suportar pode incluir mais trabalho"*.
- **Decisão:** no P8(c), caem o teto fixo de 2 trabalhos no Docker e o de 3 subagentes Claude; entra a capacidade medida. A alteração do P8(c) nos contratos espelhados fica para um PR próprio (`P-CONTRATO-EMENDA-P5-P8C`).
- **Leitura do orquestrador, declarada (§A6):**
  - entra trabalho novo (agente, container ou braço) enquanto o semáforo `api-status/recursos.status` estiver VERDE e o commit livre for de pelo menos 8 GB;
  - no AMARELO, nada novo entra;
  - no VERMELHO, o mais novo pausa (P7);
  - o piso de 4 GB para lançar (P8(c)) fica, como mínimo absoluto;
  - o vazamento de processos zumbis segue ativo (a Radeon está ligada) e é medido pelo `conta-zumbis.ps1`.

## LEITURA-ORQ-1011-BASTAO-MEMORIA — piso do bastão

- **Leitura do orquestrador, declarada (§A6):** diante da memória presa, um trabalho pesado por vez recebeu o bastão; depois da medição do arquivo de paginação, o piso do detentor caiu de 3.072 para 2.048 MB, sem revogar o piso contratual para lançar agente novo.

## LEITURA-ORQ-1011-EMENDA-15 — conflito do plano do #522 com o guard 3

- **Leitura do orquestrador, declarada (§A6):** a Emenda 15 substituiu `set_config` por `SET LOCAL` com literal fixo, manteve o guard 3 intocado e acrescentou a mutação correspondente antes de o dev retomar.

## LEITURA-ORQ-1011-B-ASS-08C — opção A da 08b

- **Leitura do orquestrador, declarada (§A6):** as formas do §11 que não existem na 08b e exigem caminhos fora do PERMITIDO, junto das obrigações (1), (2), (3), (5)b2 e (5)b3 da `P-ASS08-OBX5-EAGER-E-CANCEL`, passam ao bloco futuro `B-ASS-08c`, com plano próprio (`P-B-ASS-08c-OBRIGACOES-DA-08b`). A 08b mantém somente o recorte que consegue provar por execução e vacuidade: as obrigações (1)-(3) ficam satisfeitas por vacuidade na 08b, com a prova do `git grep` no diário dela. O porteiro do #522 escreveu "o merge da 08b só sai com as obrigações (1)-(5)"; esta leitura não o contradiz, e a junta da 08b confere a divisão e a vacuidade.

## D-PORTAO-9-RECOMENDACOES-1011 (decisão do dono, 2026-11-10 22:29 SP) — as 9 recomendações dos planos B-O6R-12, B-SAN3-14 e B-SAN3-26

- **Pergunta:** se aceitava as 9 recomendações dos planos B-O6R-12 (4), B-SAN3-14 (2) e B-SAN3-26 (3).
- **Fala literal:** *"Sim, todas as 9 (Recomendado)"*.
- **Decisão:**
  - **B-O6R-12:** Q1, a regra estende-se a prazos legais, leilão e liberação no mesmo bloco (F6, alarga a fronteira do §5 por emenda); Q2, fica autorizada a mudança do bloco `SUITES=` de `.github/workflows/ci.yml` só para os 2 testes de banco do bloco; Q3, o regime é gravado na abertura do processo; Q4, "confirmar que não há pátio real com perfil editado depois de abrir processos; se houver, aceitar o valor de hoje".
  - **B-SAN3-14:** a vistoria de entrega nasce no despacho (A); a seção nova da tela de execução passa pelas 3 opções.
  - **B-SAN3-26:** só `residencial` fica isento sem placa; a base (papel de escritório) marca "No local" pelo console sem os dígitos, marcado "registrado pela base"; sem exceção para OS já abertas sem placa.

## D-RETORNO-1011-APROVADO (decisão do dono, 2026-11-10 23:03 SP) — plano de retorno depois do driver de vídeo novo

- **Fala literal:** *"Aprovo..."* (assim registrada na fonte).
- **Decisão:** aprova o plano de retorno das 22:57 SP e as recomendações 2 e 3: o teto de gasto diário da API sobe para o valor definido pelo dono, com o teto total mantido, e o limite de subagentes Claude sobe.
- **Leitura do orquestrador, declarada (§A6):** o "Aprovo..." cobre as recomendações que vieram junto no mesmo pedido.

## D-JUNTA-PARALELA-1011 (decisão do dono, 2026-11-10 23:03 SP) — cadeiras da junta em paralelo

- **Fala literal:** *"a junta pode fazer ao mesmo tempo, salvo se uma for dependente da outra"*.
- **Decisão:** as cadeiras rodam todas em paralelo, e o limite de 2 em paralelo da P5 (§C7.7) deixa de valer, salvo quando uma cadeira depende da outra. Entra no contrato pela `P-CONTRATO-EMENDA-P5-P8C`.

## D-AGENTES-ATE-O-LIMITE-1011 (decisão do dono, 2026-11-10 23:03 SP) — agentes até o limite da máquina

- **Fala literal:** *"agentes ate o limite da maquina, pode arrocrar, se o pc aguentar 50 processos simutaneos, pode rodar. monitore a saude do sistema."*
- **Decisão:** o teto de 3 subagentes Claude da P8(c) deixa de valer. O limite passa a ser a saúde da máquina, vigiada pelo semáforo, pelo guarda do Docker e pela contagem de zumbis. Entra no contrato pela `P-CONTRATO-EMENDA-P5-P8C`.

## D-528-METODO-VENDAVEL (decisão do dono, 2026-11-10 23:03 SP) — método do "vendável" no marco do #528

- **Contexto:** o conflito §A2 de 10/11 07:38 SP (o método do "vendável" contava reclassificação, não fechamento); o PR #528 (marco de 10/11) ficou aberto até o dono decidir.
- **Fala literal:** *"#528=ok"*.
- **Decisão:** o marco usa o método de itens fechados ÷ 64, medido em 34/64 = 53% no levantamento `portao-real-1011`.

## D-API-TETO-DIARIO-1011 (decisão do dono, 2026-11-10 23:03 SP) — teto de gasto diário da API

- **Fala literal, com o valor tirado:** *"limite de"* [teto de gasto diário da API definido pelo dono] *"na api"*. O trecho entre colchetes substitui o número que o dono falou, porque o repositório é público; o resto é literal.
- **Decisão:** o dono confirmou o teto de gasto diário da API definido por ele; o teto total continua.

## D-RESET-AUTORIDADE-PLATAFORMA (2026-11-11) — o administrador da organização não redefine a senha de quem tem papel de plataforma — RATIFICAÇÃO DO DONO PENDENTE

- **Natureza:** leitura do planejador `topo-527-opus` (§A6), no plano do conserto do #527 (Correção pós-crítica, R1-A06). **RATIFICAÇÃO DO DONO PENDENTE** — o orquestrador leva ao dono.
- **Origem:** junta J-527, achado C1-Q1, e a evidência E8 do topo: o reset por administrador alcançava alvo com papel de PLATAFORMA. Com a senha provisória em mãos, o administrador da organização troca ele mesmo a senha por `POST /auth/password` (que só pede a senha atual) e entra como `super_admin` com sessão inteira — escalada de organização para plataforma. Medido de novo pelo dev do conserto no head anterior à regra: a cadeia reset → login com a provisória → troca → login com a senha nova → `GET /platform/tenants` chega ao 200 (`tests/users-acesso-seg-portao-db.test.ts`, A8b).
- **Invariante:** `ROLE_AUTHORITY` (fonte única, `catalog.ts`) — fluxo de organização não exerce autoridade de plataforma; é a mesma regra que já vale para ATRIBUIR papel (`assertAssignableRole`, `403 role_not_assignable`) e a mesma da `D-USERS-1` contra a tomada de conta: quem não pode dar o papel de plataforma não pode tomar a conta de quem o tem.
- **Regra (como implementada no conserto, F3):** `POST /auth/users/:userId/reset-password` lê os papéis do alvo na organização ativa e, se algum for de plataforma (`isPlatformRole`, o mesmo conjunto que o portão de plataforma reconhece), recusa com `403 FORBIDDEN target_not_manageable`, mensagem fixa; nada muda (hash, marca, sessões, auditoria de sucesso).
- **Se o dono recusar:** a escalada da E8 volta e precisa de outra regra antes do merge do #527.

## D-SAN3-08-DIALOGO-SEM-TRES-OPCOES (aplicação de `D-PORTAO-7-RECOMENDACOES-1011`, decisão do dono de 2026-11-10 23:19 SP) — o diálogo de aprovação do orçamento

- **Fonte:** `REGISTRO-PENDENTE.md` do orquestrador, 10/11 23:19 SP. Perguntado se aceitava as 7 recomendações dos planos `B-O6R-09` (1), `B-SAN3-08` (3) e `B-SAN3-24` (3), o dono respondeu *"Sim, todas (Recomendado)"*. Esta entrada registra só a parte do `B-SAN3-08`; o ID `D-PORTAO-7-RECOMENDACOES-1011` fica para o registro do orquestrador.
- **Decisão, na parte do `B-SAN3-08`:** (1) o diálogo de aprovação herda a aparência da tela que o abre, **sem 3 opções agora**: a DoD "3 opções aprovadas" (§10, `D-TELAS-TRES-OPCOES`, `D-TELAS-SAEM-COM-TRES`) fica **dispensada para este diálogo por decisão do dono**; as 3 opções entram quando Orçamentos for refeita no ajuste geral (`P-APARENCIA-POR-USUARIO`). (2) "Modo de acionamento" é texto livre opcional. (3) Aprovar dentro da OS cria uma OS nova, com aviso no diálogo, e o vínculo à OS-mãe vira a `P-SAN3-08-APROVAR-NA-OS-CRIA-OS-NOVA`.
- **Aplicação no código (B-SAN3-08, F1):** `ServiceQuoteApproveDialog.tsx` usa o `Modal` da biblioteca, sem seletor de aparência; "Modo de acionamento (opcional)" com `maxLength={120}` e nunca gera erro; "Será criada uma nova ordem de serviço." em toda abertura.

## D-SAN3-08-PORTAO-Q1-Q2 (aplicação de `D-PORTAO-3-RECOMENDACOES-1111`, decisão do dono de 2026-11-11 01:50 SP) — perguntas da emenda 1 do `B-SAN3-08`

- **Fonte:** `REGISTRO-PENDENTE.md` do orquestrador, 11/11 01:50 SP. Fala literal: *"Sim, todas as 3 (Recomendado)"*. Esta entrada registra só as duas respostas do `B-SAN3-08`; o ID `D-PORTAO-3-RECOMENDACOES-1111` (que também responde a Pergunta 1 do `B-O6R-09`) fica para o registro do orquestrador.
- **Q1 (c):** a OS em dobro ou órfã por falha no meio da aprovação (`P-SAN3-08-APPROVE-OS-NAO-ATOMICA`) entra no portão, fundida ao `B-O6R-09` (item 7). **Fora do `B-SAN3-08`.**
- **Q2 (c):** o operador aprova orçamento só até um limite por organização quando a alçada existir; até lá vale a `RBAC_MATRIX.md`, e ele aprova. Isto decide o conflito §A2 `RBAC_MATRIX.md:117` × `APPROVAL_LIMITS.md:45-48` registrado na `P-SAN3-08-ORCAMENTO-SEM-ALCADA`. **O `B-SAN3-08` não muda permissão.**

## D-SAN3-08-P1-CORPO-CAMELCASE (decisão de desenho do plano do `B-SAN3-08`, 2026-11-11) — a paridade do corpo do approve mora na web

- **Fonte:** plano v1 do `B-SAN3-08` (`plano-B-SAN3-08-api`), §2.2, com a emenda 1 (R-A4).
- **Decisão:** o corpo do `POST /service-quotes/:id/approve` é montado pelo modelo puro `frontend/src/modules/registry/service-quotes/service-quote-approve.model.ts` (`buildServiceQuoteApproveBody`), em camelCase, com as quatro coordenadas, porque o approve do servidor lê só camelCase (`service-quote.service.ts:281-296`) e o §5 do `PLANO_SAN3.md` dá ao bloco só a fronteira do frontend. O servidor fica intocado; aceitar as duas grafias no servidor vira a `P-SAN3-08-APPROVE-BACKEND-SO-CAMELCASE`.
- **Prova:** vermelho-controle da F0 (o builder copiado do snake_case de antes recebe `422 destination_required`) e o passo (iv) do `tests/san3-08-financeiro-cria-orcamento-db.test.ts` por HTTP real (diário `docs/revisoes/SAN3/B-SAN3-08-dev.md`).

## D-SAN3-08-NIVEL-DE-REVISAO (divergência registrada, §A2, 2026-11-11) — revisão reforçada, não junta completa

- **Divergência:** o §5 do `PLANO_SAN3.md` (l.283) escrevia, para o `B-SAN3-08`, "unanimidade + `cognicao-visual`". Ele foi escrito antes do `D-JUNTA-FLUXO-RAPIDO` (§C7 item 10, 2026-10-30), que prevalece onde diverge das juntas da época.
- **Leitura do plano, pelo item 10(1):** o bloco não toca nenhum dos cinco gatilhos de junta completa: não calcula nem escreve dinheiro (a tela não calcula; o approve do servidor não muda), não abre consulta sem escopo, não muda permissão (nenhum grant, gate de rota nem `can()`), não perde dado sem volta (a recusa devolve o orçamento a rascunho; a falha no meio é anterior ao bloco e foi para o `B-O6R-09`) e não abre superfície externa. Nível: **revisão reforçada** (1 revisor que executa testes e mutações + CI) **mais a conferência visual do diálogo**.
- **Não escolhida em silêncio:** a trava automática do item 10(2) roda sobre o diff do PR (`src/**`, `prisma/**`, `.github/**`, `catalog.ts`, `RBAC_MATRIX.md`, `frontend/src/modules/auth/**`, `frontend/src/providers/**`, e linhas com `permissions.includes(`, `can(` ou `requirePermission(`); se acusar, o bloco sobe para junta completa. Se o dono preferir a junta, o plano não muda; muda só o fim do ciclo.

## C-B-SAN3-26-P3-PREMISSA (registro de CONFLITO, §A2, 2026-11-11) — a P3 do B-SAN3-26 foi aceita sobre premissa falsa

- **O conflito:** a decisão `D-PORTAO-9-RECOMENDACOES-1011`, item B-SAN3-26 (3) ("sem exceção para OS já abertas sem placa"), foi aceita sobre a recomendação do plano v1, que dizia que "a base completa a placa da OS (é um campo, leva segundos)". Na `main` `d5ec1696`, o console não tem edição de OS (`frontend/src/modules/work-orders/work-orders.service.ts:105`, sem chamador), e a placa só existe na criação de `socorro` (`WorkOrderForm.tsx:283-286`).
- **Quem achou:** a crítica `crit-26-cl` (C26-01), confirmada pelo `replano-B-SAN3-26-api` (plano v2, apêndice A).
- **Como se resolveu:** a decisão não foi revogada nem aplicada em silêncio. A P3 voltou ao dono reescrita (plano v2, §9), e ele escolheu a alternativa B em `D-PORTAO-5-RECOMENDACOES-1111` (11/11 01:34 SP): sem tela nova agora; o guincheiro de OS sem placa vê "peça à base para cadastrar a placa ou registrar a chegada"; a base registra pelo console; a criação ganha o campo de placa; a edição da placa vai para um bloco próprio, com as 3 opções. As decisões (1) e (2) de 10/11 não dependiam da premissa e seguem valendo.
- **Registrado por:** `dev-san326-cl`, na F0 do bloco, antes de qualquer fatia de código (o §6 do plano trava o código neste registro).

## C-B-SAN3-26-DESPACHANTE-NA-BASE (registro de CONFLITO, §A2, 2026-11-11) — `field_dispatcher` na base do check-in × `RBAC_MATRIX.md:118`

- **O conflito:** a única lista "base/escritório" escrita na matriz, a da correção de km (`RBAC_MATRIX.md:118`), exclui o `field_dispatcher` ("NÃO: field_technician, field_dispatcher, technician"). O B-SAN3-26 o põe na lista de base do check-in (`CHECKIN_OFFICE_ROLES`), apoiado na P2 do dono ("a base (gestor, despachante, operador)") e no catálogo (o `field_dispatcher` não tem `field_location:send` e tem `field_dispatch:create/cancel/reassign`). A mesma lista põe `platform_admin`/`super_admin` na base pelo "full" de OS (`RBAC_MATRIX.md:45`), embora a l.57 diga que o `platform_admin` "is not the default approver of tenant business flows".
- **Quem achou:** a crítica `crit-26-r2-cl` (C26R2-07, baixa).
- **Como fica:** as duas leituras ficam declaradas no código (comentário de `CHECKIN_OFFICE_ROLES` em `src/modules/work-orders/work-order.checkin.ts`, citando as l.45, 57 e 118) e aqui, sem consolidar a matriz. O dono desfaz cada uma em uma linha (tirar o papel da lista). O teste A9d obriga todo papel com `work_orders:status` a estar em exatamente uma das duas listas.
- **Registrado por:** `dev-san326-cl`.

## D-J530-G14-BRIEFING-X-CONTRATO (2026-11-11) — o BRIEFING da J-530 pedia BEGIN/COMMIT numa migração de UMA sentença; o contrato a isenta

- **fato:** o §C4 (`D-MIGRACAO-COM-TRANSACAO-EXPLICITA`) exige `BEGIN;`/`COMMIT;` só com mais de uma sentença; `scripts/migration-transaction-guard.mjs` isenta a migração nova de uma sentença ("Nova de UMA sentença transacional → isenta de G2 e G6"); a G14 (`prisma/migrations/20260901000000_ass08b_provider_one_enabled_per_kind/migration.sql`) tem 1 sentença e declara isso na própria linha 3.
- **custo medido de editar** (`crit-530-cl`, F3.2): o `migrate deploy` passa; o `prisma migrate dev` passa a exigir reset do schema em toda base de desenvolvimento que já aplicou o ramo.
- **decisão** (`topo-530-v2-api`, plano `B-ASS-08b-conserto-530-v2.md` §7, aprovada pela crítica r2 — CRIT530-07 fechado): vale o contrato; a migração NÃO muda; o C3-02 da J-530 fecha como "conforme o contrato". Briefing de junta não cria exigência acima do contrato: a divergência se registra (§A2), não se resolve em silêncio.
- **não reabre a C3** (§C7 10(4)): achado BAIXO, sem dinheiro, permissão nem isolamento.
- **registro:** gravado pelo dev do conserto da J-530 (`dev-08b`, Claude Opus 5.5), no PR #530, antes do merge.

## D-PORTAO-7-RECOMENDACOES-1011 (decisão do dono, 2026-11-10 23:19 SP) — as 7 recomendações dos planos B-O6R-09, B-SAN3-08 e B-SAN3-24

- **Fonte:** `REGISTRO-PENDENTE.md` do orquestrador, 10/11 23:19 SP (fora do repositório).
- **Pergunta:** se aceitava as 7 recomendações dos planos `B-O6R-09` (1), `B-SAN3-08` (3) e `B-SAN3-24` (3).
- **Fala literal:** *"Sim, todas (Recomendado)"*.
- **Decisão:**
  - **B-O6R-09:** não permitir dois despachos ativos do mesmo técnico na mesma OS. A regra vai para um bloco próprio, depois do censo (`P-DESPACHO-DUPLICADO-MESMO-TECNICO`).
  - **B-SAN3-08:** o diálogo de aprovação herda a aparência da tela, sem 3 opções agora. "Modo de acionamento" é texto livre opcional. Aprovar dentro da OS cria uma OS nova, com aviso no diálogo, e o vínculo à OS-mãe vira pendência (`P-SAN3-08-APROVAR-NA-OS-CRIA-OS-NOVA`). A aplicação no código está em `D-SAN3-08-DIALOGO-SEM-TRES-OPCOES`, gravada pelo #533.
  - **B-SAN3-24:** a política de comissão sai do bloco e do item 29 até o motor existir (pendência "motor de comissão"). A Q2 não se aplica. "Fechar mesmo assim" com título em disputa fica permitido, em 2 passos, com motivo obrigatório e auditoria.
- **Registro:** fecha a `REV529R2-01` da revisão r2 do #529 (esta decisão e a `D-KPI-FLASH-PELA-API-1011` não tinham entrado). A pendência "motor de comissão" é gravada pela fatia a0 do `B-SAN3-24`, que o plano v2 dele chama de `P-COMISSAO-MOTOR-E-POLITICA` (plano fora do repositório, `plano-B-SAN3-24-v2.md:277`); este registro não a duplica.

## D-KPI-FLASH-PELA-API-1011 (decisão do dono, 2026-11-10 23:19 SP) — no marco do #528, o Gemini Flash propõe pela API

- **Fala literal:** *"Sim, Flash pela API (Recomendado)"*.
- **Decisão:** para o marco do #528, o Gemini Flash propõe as descrições pela API, porque o Antigravity não está instalado nesta máquina. O resto do loop de KPI (§C7 item 8(5)) não muda: o Gemini só propõe, e o orquestrador confere e grava os fatos por comando.
- **Relação:** muda, para esse marco, só o meio de `D-KPI-PROPOSTA-NO-FLASH` (02/11, "gemini flash do antigravity"); o papel do Gemini continua o mesmo.

## D-PORTAO-5-RECOMENDACOES-1111 (decisão do dono, 2026-11-11 01:34 SP) — as 5 recomendações dos planos v2

- **Pergunta:** se aceitava as 5 recomendações dos planos v2.
- **Fala literal:** *"Sim, todas as 5 (Recomendado)"*.
- **Decisão:**
  - **B-SAN3-26, P3 reaberta, alternativa B:** sem tela nova agora; o guincheiro vê "peça à base para cadastrar a placa ou registrar a chegada"; a base registra pelo console; a criação ganha o campo de placa para reboque e outro; a edição da placa (3 opções) vai para um bloco próprio.
  - **B-SAN3-23, Q1, alternativa A:** a sobrescrita do cancelamento entra neste bloco (F2b).
  - **B-O6R-12, QA, alternativa a:** o portal do proprietário mostra o regime da abertura.
  - **B-O6R-12, QB, alternativa a:** mantém as 2 linhas no `SUITES=` da CI, já autorizadas.
  - **B-SAN3-24, Q1, alternativa b:** o motivo entra na auditoria do "fechar mesmo assim", e a gravação garantida vira `P-SAN3-24-AUDITORIA-BEST-EFFORT` (gravada pela fatia a0 do `B-SAN3-24`, pelo plano v2 dele, `plano-B-SAN3-24-v2.md:278`; este registro não a duplica).
- **Conflito registrado antes da escolha (§A2), `C-B-SAN3-26-P3-PREMISSA`:** a decisão de 10/11 (`D-PORTAO-9-RECOMENDACOES-1011`, B-SAN3-26 (3), "sem exceção para OS já abertas sem placa") tinha sido aceita sobre a premissa falsa de que "a base completa a placa, é um campo". Na `main` `d5ec1696`, o console não edita a placa. O dono, informado da premissa corrigida, escolheu a B. O texto do registro do conflito está no ramo do #534 (`fix/checkin-confere-placa`, `controle/decisoes.md`) e entra na `main` com ele; este registro não o duplica.

## D-PORTAO-3-RECOMENDACOES-1111 (decisão do dono, 2026-11-11 01:50 SP) — as 3 recomendações dos planos B-SAN3-08 e B-O6R-09

- **Fala literal:** *"Sim, todas as 3 (Recomendado)"*.
- **Decisão:**
  - **B-SAN3-08, Q1 (c):** a OS em dobro ou órfã por falha no meio da aprovação (`P-SAN3-08-APPROVE-OS-NAO-ATOMICA`) entra no portão, fundida ao `B-O6R-09` (item 7).
  - **B-SAN3-08, Q2 (c):** o operador aprova orçamento só até um limite por organização quando a alçada existir; até lá vale a `RBAC_MATRIX.md`, e ele aprova.
  - **B-O6R-09, Pergunta 1 (A):** o bloco se alarga para a web, que passa a mandar a chave de repetição, e para a lista da CI, de modo que o item 7 fecha de verdade.
- **Aplicação já na `main`:** as duas respostas do `B-SAN3-08` estão em `D-SAN3-08-PORTAO-Q1-Q2` (gravada pelo #533), que deixou este ID para o registro do orquestrador.

## D-ORQ-DESATIVADO-TOKEN-BLOCO-PROPRIO-1111 (decisão do orquestrador, 2026-11-11 05:13 SP) — o token do desativado vai para um bloco próprio, não para o #534

- **Natureza:** leitura do orquestrador, declarada (§A6). Não é fala do dono.
- **Origem:** a pré-revisão do #534 (`B-SAN3-26`; APROVADO, sem cruzamento) apontou o PR534-04: pelo texto do dono da `P-USERS-DESATIVADO-TOKEN-MOBILE` (GRAVE, anterior ao bloco), "o próximo bloco que tocar `src/modules/mobile/**`", ela passaria ao `B-SAN3-26`. O porteiro do #527 (R8) pediu que isso ficasse escrito antes do merge do `B-SAN3-26`.
- **Decisão:** ela NÃO entra no #534, porque mudaria o portão de autenticação do app sem plano nem crítica, e o assunto do bloco é a conferência da placa. O novo dono é o bloco próprio `B-USERS-SEG-DESATIVADO`, com plano de topo, crítica e junta completa. O #534 segue. Os 5 não graves da pré-revisão (PR534-01 a 03, 05 e 06) foram ao dev pelo fluxo rápido.
- **Estado às 06:36 SP:** o plano (planejador-mestre, Opus declarado) traz 2 perguntas ao dono (P1: cortar o acesso na hora, no lugar da `D-USERS-2`; P2: desconectar quem teve o perfil trocado). O censo, re-executado pela crítica byte a byte: 66 rotas aceitam o token de quem foi desativado e 437 aceitam o token depois de a sessão ser encerrada; o stream do mapa ao vivo continua para o desativado e vaza metadados, não posições (correção da crítica). A crítica deu APROVADO COM AJUSTES (13 achados; A1 a A5 obrigatórios antes da F0); a A8 virou `P-ORG-SUSPENSA-NAO-CORTA-ACESSO` (MÉDIA, pela Emenda 1 do plano, das 07:16 SP).

## D-COBRANCA-RESPOSTAS-3110 — anexo CE-P8 (transcrição, 2026-11-11): o texto da P8 e a recomendação dela

- **Anexo de:** `D-COBRANCA-RESPOSTAS-3110` (acima). Só acrescenta; a entrada original não muda.
- **Por que existe:** a condição CE-P8 do plano v2 do `B-ASS-09a` e o requisito R2-06 da crítica r2 do plano (`crit-09a-r2-cl`; `revisoes/crit-09a-r2-plano.json`, transcrito na Emenda 1, item 6, de `planos/plano-B-ASS-09a-v2.md`, os dois fora do repositório) exigem que o texto da P8 e o conflito com `decisoes.md:4257` estejam na `main`, por PR de registro, antes da F6 do `B-ASS-09a`. O orquestrador não escreve no ramo do bloco (§C7 item 11(6)), e a norma tem de existir na ref antes de valer (§A7).
- **Onde se leu (§A7):** `fidelidade-3110.md` não está na `origin/main` (`git ls-tree -r --name-only origin/main | grep fidelidade-3110` não devolve nada). Foi lido de `erp-pausa-2026-10-03/revisoes/fidelidade-3110.md`, fora do repositório, linha 153, na seção "## 6. Perguntas ao dono (lista única)", sob "**Com padrão, seguem se não responder:**".
- **Texto literal da linha 153 (a P8 e a recomendação dela):**
  > - **P8. Monitoramento, chaves, DNS e rede entram no rateio?** (SAN Q3). Recomendação: sim, pelas ações. O padrão escrito é ficarem em "Não rateado".
- **Como a fala do dono a respondeu:** em 31/10, ~22:15 SP, o dono respondeu à lista do §6 com a fala literal registrada em `decisoes.md:4181`. A linha 4190 da mesma entrada registra "P7 a P11 ... pela recomendação". Logo vale a recomendação da P8: **monitoramento, chaves, DNS e rede entram no rateio, pelas ações.**
- **Conferência do redator:** o texto acima contém, palavra por palavra, o que a CE-P8 exige ("Monitoramento, chaves, DNS e rede entram no rateio? ... Recomendação: sim, pelas ações").
- **Conflito (§A2), com a data certa:** `decisoes.md:4257` diz que "Q3 (CloudWatch, KMS, Route 53, VPC) segue o padrão: ficam em não rateado, com o motivo visível", como "recomendações adotadas por padrão ... **não são decisão do dono**". A linha está na seção `D-SAN3-03-BASE-DERIVADA — complemento do B-SAN3-03 (2026-11-02; ...)` (`decisoes.md:4254`), escrita em **02/11**, depois da fala do dono de **31/10**. O plano v2 do `B-ASS-09a` a datava em 30/10; o R2-06(a) da crítica r2 corrigiu a data. A Q3 da emenda 1 do `B-SAN3-03` e a P8 são a mesma pergunta: a P8 cita "(SAN Q3)".
- **Resolução:** pelo §A1-1, a decisão aprovada explicitamente pelo dono vence a recomendação adotada por padrão. Vale a P8 pela recomendação. Na linha 4257, só a parte da Q3 fica superada por este anexo. A Q4 e a Q5 da mesma linha batem com as recomendações da P7 e da P9 e não mudam.
- **O que não é deste anexo:** o mapa dos códigos de serviço (CloudWatch, KMS, Route 53, VPC e, por leitura declarada do plano, Secrets Manager) é desenho do plano v2 do `B-ASS-09a`, não fala do dono.
- **Registro:** `reg-1111-cl` (Claude Opus 5.5, subagente da sessão, redator de registro).

## LEITURA-ORQ-1111-API-NO-LIMITE (2026-11-10 23:59 e 2026-11-11 03:23 SP) — o teto diário da API e quem revisa sem ela

- **Leitura do orquestrador, declarada (§A6), às 23:59 SP:** para caber no teto diário da API definido pelo dono (`D-API-TETO-DIARIO-1011`), a junta do #530 ficou com a C1 (dinheiro) e a C2 (superfície) pela API, e a C3 (regressão e escopo) foi para o Codex 1 depois das 01:15, mantendo o cruzamento. Nenhuma tarefa nova de plano entrou pela API até a junta do #530 estar coberta; críticas e conferências foram para o Claude e o Codex. O gasto medido e o ritmo ficam fora do repositório público.
- **Fato às 03:23 SP:** o lançador recusou o `rev-533` porque o gasto do dia, somado ao teto da tarefa, passaria do teto diário (valores fora do repositório público). A API só volta às 21:00 SP, na virada do dia UTC.
- **Fato às 02:18 SP:** o Codex 1 está sem limite semanal até 16/11 15:41 SP (`try again at` medido no log da `crit-530`).
- **Leitura do orquestrador, declarada (§A6), a partir das 03:23 SP:** revisões e conferências vão para o Codex 2, quando livre, ou para o Claude com identidade nova, sem cruzamento, declarado pelo §C7 item 11(2).

## LEITURA-ORQ-1111-B-SAN3-07-EMENDA-2 (2026-11-11 04:02 SP) — o P3 só em base semeada

- **Fato:** o dev do `B-SAN3-07` parou pela `D-EMENDA-ANTES-DO-CODIGO`: o P3 quebrava 3 drills sem seed.
- **Leitura do orquestrador, declarada (§A6):** a Emenda 2 condiciona o P3 a uma sentinela do seed (`seed.initialized`), sem perder a proteção e sem mexer no PERMITIDO. O dev foi retomado. A junta J-535 achou depois a C2-01, que virou `P-SAN3-07-SENTINELA-SEM-GUARDA`.

## LEITURA-ORQ-1111-B-SAN3-23-EMENDA-1 (2026-11-11 04:47 e 05:28 SP) — o CAS do cancelamento relê e regrava uma vez

- **Fato:** o dev do `B-SAN3-23` parou pela `D-EMENDA-ANTES-DO-CODIGO`: o CAS recusava o despacho concorrente legítimo.
- **Leitura do orquestrador, declarada (§A6):** a Emenda 1 segue o precedente `FinancialTitleService.changeStatus` (relê, revalida e regrava uma vez). Como o bloco é de dinheiro, uma crítica curta da emenda veio antes do código: `crit-23-em1-cl` (sem cruzamento) deu APROVADO COM AJUSTES, e a Emenda 1.1 transcreve EM1-01 a 06. No EM1-04, o orquestrador decidiu aplicar a regra também à memória, com teste. O dev foi retomado.

## LEITURA-ORQ-1111-B-O6R-09-EMENDA-2 (2026-11-11 05:13 e 05:33 SP; corrigida às 06:57 SP) — a chave nova no T13 e a trava de `prisma/`

- **Fato:** o dev do `B-O6R-09` (#537) parou no ratchet T13 (D-W2).
- **Leitura do orquestrador, declarada (§A6), às 05:13 SP:** a Emenda 2 acrescenta a chave com motivo, pelo precedente do `B-TRC-01`, registra a decisão e torna o R2-09 obrigatório. O dev foi retomado.
- **Às 05:33 SP:** o orquestrador confirmou a opção (a) da trava de `prisma/`, que o dev registrou como leitura declarada (`D-B-O6R-09-TRAVA-PRISMA-OPCAO-A`), e escreveu que ela "segue a ordem do §6 do PLANO_SAN3 (o 12 antes do 09)", com o carimbo da migração do 09 reconferido no merge.
- **Corrigido às 06:57 SP pelo próprio orquestrador** (achado R6 do inspetor da junta do #537): a frase "segue a ordem do §6 do PLANO_SAN3 (o 12 antes do 09)" contradiz a opção (a). **O que vale:** a opção (a), em que a primeira migração com PR verde pega a trava; o #537 (`B-O6R-09`) está à frente; a Emenda R6 do plano do `B-O6R-12` (fora do repositório) torna a regra simétrica, e a outra migração rebaseia e recarimba a sua para depois da que entrou. O carimbo continua reconferido no merge. O texto da `D-B-O6R-09-TRAVA-PRISMA-OPCAO-A` está no ramo do #537 (`fix/dispatch-atomic-timeline`, `controle/decisoes.md`) e entra na `main` com ele; este registro não o duplica.
- **Revisão da ordem do §6 do `PLANO_SAN3.md`** (registrada aqui pela correção das 06:57 SP): na trava de `prisma/schema.prisma` + `prisma/migrations/**`, o par `B-O6R-12` → `B-O6R-09` (`PLANO_SAN3.md:380` e `:614`) deixa de ser ordem fixa; entre os dois vale a opção (a). O resto da cadeia da trava não muda. A edição do texto do §6 fica com o orquestrador; este PR não toca o `PLANO_SAN3.md`.

## LEITURA-ORQ-1111-TRIAGEM-J535 (2026-11-11 06:34 SP) — triagem da junta do #535 (B-SAN3-07)

- **Fato:** junta completa do #535, 3/3 APROVADO, 0 grave. O inspetor deu LIBERADO COM RESSALVA (R-1: falta o `coordenador-de-acessos` que o `PLANO_SAN3.md:282` exige; R-2: arquivo de teste fora do PERMITIDO, sem emenda; R-3: o CLAUDE.md da sessão estava atrás da `main`, sem efeito no quórum; R-4: sem plano de perda de cadeira).
- **Triagem do orquestrador (§C7 10(3)3), leitura declarada (§A6):** nenhum grave.
  - C2-01 vira `P-SAN3-07-SENTINELA-SEM-GUARDA`, com dono `B-SAN3-19b` (dono do resíduo do item 47), porque escolher o sinal de "base semeada" é desenho.
  - C3-01 vira a Emenda 3 do plano, que ratifica o arquivo depois do fato, declarada como desvio da `D-EMENDA-ANTES-DO-CODIGO`.
  - C3-02, anterior ao bloco, vai para este registro: `P-J535-C3-02-ITEM47-STATUS-X-RESIDUO`.
  - R-1: antes do merge, foi lançada a cadeira C4 (`j535-c4-ca`, corpo do `coordenador-de-acessos`, identidade nova), com login real, menu → rota → backend e matriz efetiva por HTTP. Ela entra na unanimidade do conjunto.

## LEITURA-ORQ-1111-REGISTRO-ANTES-DO-PORTEIRO (2026-11-11 06:49 SP) — este PR de registro começa antes do parecer do porteiro do #530

- **Fato:** os devs do `B-SAN3-19b` e do `B-ASS-09a` estão prontos e esperam o parecer do porteiro do #530 (§C2 item 8).
- **Leitura do orquestrador, declarada (§A6):** o PR de registro não é demanda de produto e começa já (`reg-1111-cl`).

## REGISTRO-SAN3-CONFLITOS — adendo do B-SAN3-24 (2026-11-11) — quatro conflitos do plano v2 (§A2)

**Não é decisão.** É o registro, antes do código, dos conflitos C-24-1..4 do plano v2 do `B-SAN3-24` (§1.5), feito pelo
dev `dev-24-cl` (Claude Opus 5.5, identidade de dev declarada) na fatia a0, como o plano manda.

1. **C-24-1 (encerrado pela decisão):** a edição de política de comissão não existe no servidor. Com a política fora do
   bloco (`D-PORTAO-7-RECOMENDACOES-1011`), o conflito vira nota na pendência nova `P-COMISSAO-MOTOR-E-POLITICA`.
2. **C-24-2 (resolvido pelo dono):** o item 29 tratava a política como "backend pronto", mas o motor de comissão não
   existe (`docs/commissions.md:9`, `:33`). A política sai do bloco e do item 29 (`D-PORTAO-7-RECOMENDACOES-1011`); o
   item 29 e a linha do `B-SAN3-24` no §5 do `PLANO_SAN3.md` foram reescritos neste PR.
3. **C-24-3:** a estimativa G (13 h) do `PLANO_SAN3.md` é anterior a `D-TELAS-SAEM-COM-TRES`; o plano v2 estima
   ≈ 26,7 h de dev (§6).
4. **C-24-4:** a decisão do dono pede "auditoria" no fechamento forçado, e o servidor gravava essa auditoria sem o
   motivo, em modo best-effort. **Resolvido pela Q1 = (b)** (`D-DONO-TODAS-RECOMENDACOES-1111`, 11/11: "Sim, todas
   (Recomendado)"): o motivo entra na metadata de `financial_period.closed` (1 linha no controller, provada pelo B7(iii)).
   A gravação garantida da auditoria da casa inteira fica como `P-SAN3-24-AUDITORIA-BEST-EFFORT`.

**Resíduo declarado (N-07 da crítica r2):** a expressão "política de comissão" também aparece na linha 29 do
`PLANO_SAN3.md` (resumo) e a linha 536 promete "cheques/fechamento/comissão pela web (29)". As duas estão fora do
PERMITIDO da a0 (só `:157` e `:278`). O dev não as editou: fica a pergunta ao orquestrador, para emenda ou para o PR de
registro.
## REGISTRO-B-SAN3-14 (2026-11-11) — conflitos do plano, respostas do dono e decisões do dev do B-SAN3-14 (item 34)

- **Fonte:** `plano-B-SAN3-14-v2.md` §1.3 e §9 e `plano-B-SAN3-14-emenda1.md` §9 (fora do repositório, na pasta do orquestrador); respostas do dono em `D-DONO-TODAS-RECOMENDACOES-1111` (11/11 10:31 SP, "Sim, todas (Recomendado)"), que entra na `main` pelo PR de registro.
- **Conflitos registrados (§A2), todos resolvidos pelas respostas do dono:**
  - **C1:** a fronteira do §5 do `PLANO_SAN3.md` listava 3 arquivos Flutter, e o teste de encerramento exige servidor. Resolvido pela emenda da linha do `B-SAN3-14` no próprio `PLANO_SAN3.md` (fronteira app + servidor, junta completa).
  - **C2:** a escolha (b) do §7.3 da junta do PR-04c ("só a primária vira execução") é revista para a ENTREGA: a premissa dela (o app não alcança a entrega) cai neste bloco. As outras secundárias seguem diferidas.
  - **C3:** a decisão A do dono (`D-PORTAO-9-RECOMENDACOES-1011`, a vistoria de entrega nasce no despacho) foi tomada sobre um custo incompleto: o custo real era a entrega vazia no dossiê de custódia de toda OS concluída sem ela. Reaberta como Pergunta 1, com a premissa corrigida; o dono respondeu **(a)**, a trava da conclusão no servidor.
  - **C4:** sob a (a), a trava de arquivo de `src/modules/work-orders/work-order.service.ts` passa a `SAN3-13 → 07c → SAN3-23 → SAN3-14` (emenda no `PLANO_SAN3.md`). A fatia da trava começou depois do merge do #536 (`c95ad4fd`), com o ramo atualizado.
  - **C5:** só valeria sob a Pergunta 1 = (b) (filtrar o dossiê); não se aplica.
- **Respostas:** P1 = (a); P2 = (a), as OS em campo no dia da entrada seguem só com a coleta; P3 = (a), o app sai só com a opção A da maquete aprovada (as 3 em `docs/claude-code-handoff/screen-refs/execucao-guincho-3opcoes.reference.html`); a B e a C esperam `P-APARENCIA-APP-SELETOR`. **P4 = (a), leitura do dev, declarada (§A6):** o mandato manda valer a recomendação de cada pergunta do §9, e a emenda 1 traz a P4 com recomendação (a): a entrega concluída com divergência (`pending_acknowledgement`) não segura a conclusão da OS.
- **Decisões do dev dentro do PERMITIDO, declaradas (§A6):**
  - a recusa da trava é **422** (`WORK_ORDER_UNPROCESSABLE` / `delivery_checklist_pending`), como manda a emenda 1 (R-R2-01); a porta `listChecklistRunPhases` é opcional no tipo (composição parcial de teste = sem trava) e, montada, falha fechada;
  - o `checklistRepositoryProvider` do app tolera só a falta de sobrescrita do banco local (`UnimplementedError` dentro de `ProviderException`) e aí monta o repositório sem a fonte das OS, para não quebrar testes antigos que montam o provedor sem banco; qualquer outra falha atravessa. O app de produção sempre monta o banco.
- **HIPÓTESE do caminho infeliz do R-R2-01, medida por leitura do código (fatia 2): NEGADA.** "Descartar" a conclusão recusada na tela de sincronização marca só a ação (`sync_stalled_resolver.dart`, `sync_resolution_side_effects.dart` não toca a OS), a OS local fica `completed` com `syncStatus: pending`, e a carga da lista preserva toda OS `pending` (`work_order_repository.dart`, `_upsertRemoteOrders`). Logo a OS não volta a "Em atendimento" e o técnico não chega à entrega pelo app. Registrado `P-SAN3-14-CONCLUSAO-RECUSADA-SEM-CAMINHO-NO-APP`; sem conserto improvisado. Não há perda de dado: a OS do servidor fica aberta e a entrega continua respondível.

## REGISTRO-SAN3-CONFLITOS — B-SAN3-15 (2026-11-11) — os conflitos C1 a C7 do plano, registrados antes do código (§A2), e as respostas do §9

**Não é decisão nova.** Registro, no PR do `B-SAN3-15a` (`dev-15a-cl`, Claude Opus 5.5, dev declarado), dos 7 conflitos
que o plano `plano-B-SAN3-15-v2.md` §1.7 manda registrar antes do código, e das respostas do dono às 5 perguntas do §9.
Fonte do plano e das emendas: fora do repositório (`erp-pausa-2026-10-03/planos/`); o diário do bloco cita as linhas.

- **C1, fronteira.** A linha do `B-SAN3-15` no `PLANO_SAN3.md` (§5) não cobre arquivos que o critério exige. O bloco se
  divide em **15a** (estoque real do técnico e a contagem do web) e **15b** (portas, diagnóstico, conclusão e peça), e a
  fronteira por arquivo de cada um é o §4 do plano v2, incluindo `frontend/src/modules/inventory/**`, o fim do `test:smoke`
  em `frontend/package.json`, a linha do `SUITES=` em `.github/workflows/ci.yml` e o banco local do app. A linha do
  `PLANO_SAN3.md` foi atualizada neste PR.
- **C2, custódia da baixa.** O plano do reenvio de material (C) baixa a peça da BASE (ADOTADA (3)); o 15b troca pela
  custódia que `resolveActorStockCustody` escolhe, pelo mesmo seam, como o próprio plano C previu. Nada muda no 15a.
- **C3, `router.dart`.** Nem o 14 nem o 15 tocam o `router.dart`; as rotas já existem. A trava do arquivo fica com o 17.
- **C4, tipo da OS.** O 14 decide "guincho" por `serviceType == tow`, que nunca vem do servidor. Resolvido pela
  Pergunta 1 (a) no 15b (F3), se o 14 não o trouxer antes.
- **C5, esforço.** O bloco passa de G (13 h) para cerca de 28 h de dev em 2 PRs (plano §6).
- **C6, P21 × custódia profissional.** A P21 do plano de reenvios ("o gerente, `tenant_wide`, também baixa pelo app")
  e o critério "material do estoque real da custódia" colidiam para o ator sem cadastro de profissional. Resolvido pela
  **Pergunta 5 (a)**: o gerente sem cadastro usa a BASE, na leitura (15a) e na baixa (15b), por uma regra só
  (`src/modules/inventory/inventory.actor-custody.ts`).
- **C7, série 15b → 16.** O plano do 16 tira `work_order_repository.dart` da fronteira dele; o `PLANO_SAN3.md` dizia que
  o 16 depende do 15. A série fica com o orquestrador.

**Respostas do dono (11/11, "Sim, todas (Recomendado)", `D-DONO-TODAS-RECOMENDACOES-1111`):** vale a recomendação de
cada pergunta do §9 do plano v2 — 1 (a) o servidor decide o tipo do atendimento pelo tipo do catálogo; 2 (a) o 15b só
entra depois do reenvio de material (C); 3 (a) a conclusão sai sem número de comissão, com o texto do plano; 4 (a)
maquete com 3 opções, o dono aprova as 3 e o app sai com a A; 5 (a) o gerente sem cadastro de profissional lança a peça
do estoque da base. **Só para informar (sem pergunta):** a suíte `tests/bsan315-technician-stock-db.test.ts` entra na
lista curada do job `backend-postgres`, medida 3× antes.

- **Registro:** `dev-15a-cl` (Claude Opus 5.5, subagente da sessão, dev do `B-SAN3-15a`), no PR do bloco.

## D-B-O6R-09-REPLAY-ORCAMENTO-409 (2026-11-11) — a repetição da aprovação de orçamento continua 409 e passa a levar o id da OS

- **Natureza:** registro da emenda 1.1 do plano do `B-O6R-09` (planejador `emenda11-B-O6R-09-api`, EM1-02 e EM1-03 da crítica `crit-09-em1-cl`), gravado pelo dev `dev-o6r09-cl` na fatia 6, como a emenda manda. Não é decisão nova do dono: segue a `RBAC_MATRIX.md` (linha "replay → 409 `quote_already_approved`"), que o dono mandou seguir na aprovação de orçamento (`D-PORTAO-3-RECOMENDACOES-1111`, Q2 (c)).
- **Regra:** aprovar de novo um orçamento que já tem `created_work_order_id` responde **409 `SERVICE_QUOTE_CONFLICT` / `quote_already_approved`**, com `error.details.workOrderId` = o id da OS já ligada. Vale para a repetição direta e para o perdedor de uma corrida, que antes espera o vencedor. Corpo diferente na repetição dá o mesmo 409, e a OS existente nunca muda. Não há 2xx de repetição.
- **Relação com as decisões anteriores:** mantém a linha de repetição da `D-Ω3F-4B-IDEMPOTENCY` e acrescenta só o `details.workOrderId` (§2.8: id da organização do ator). O `D-B-O6R-09-REPLAY-ORCAMENTO-200` da emenda 1 **não** foi gravado: a emenda 1.1 o retirou.
- **Onde mora:** `ServiceQuoteError` ganhou `details` opcional; a rota `POST /service-quotes/:serviceQuoteId/approve` tem um wrapper local que serializa `details` (molde: `financial-period-close.routes.ts`). `src/modules/core-saas/**` não mudou.

## D-B-O6R-09-TRAVA-PRISMA-OPCAO-A (2026-11-11 05:14 SP) — a trava de `prisma/` entre o B-O6R-09 e o B-O6R-12: opção (a), a primeira migração com PR verde pega a trava

- **Natureza:** o registro R2-09 (crítica r2 do `B-O6R-09`, `crit-09-r2-cl`) da escolha do plano v2 §4.3, feito pelo dev `dev-o6r09-cl` por ordem do orquestrador (mensagem de 11/11 05:13 SP, junto da Emenda 2). **Leitura do dev, declarada (§A6), a confirmar pelo orquestrador:** a ordem não nomeou a opção. A (a) é a única que cabe no que foi ordenado e medido: o orquestrador mandou fazer as fatias 0 a 5, inclusive a 3 (a migração), sem esperar o merge do 12, e a (b) proibia exatamente isso.
- **Estado medido às 05:14 SP:** a última migração da `origin/main` é `20260900000000_ass08_billing_outbox`. O `B-O6R-09` tem a sua (`20260901090000_field_dispatch_idempotency_key`) no PR #537. O `B-O6R-12` (`fix/jurisdiction-profile-versioning`) não tem ramo remoto nem PR aberto (`git ls-remote --heads origin`, `gh pr list`).
- **Regra (v2 §4.3 (a)):** as migrações tocam modelos diferentes (`FieldDispatch` × `ImpoundProcess`/`ServiceCatalog`), e o conflito real é só a ordem dos carimbos. A primeira migração a ter o PR verde pega a trava; a outra rebaseia e recarimba a sua para depois da que entrou. Isto revisa, só para este par, a ordem `… B-O6R-12 → B-O6R-09` do §6 do `PLANO_SAN3.md`.
- **O que fica com o orquestrador:** a emenda simétrica do R6 do plano do `B-O6R-12` (fora do repositório), que o v2 §4.3 (a) pede junto deste registro. No merge, o porteiro confere o carimbo contra a última migração da `main` daquele momento.

## D-B-O6R-09-ATRIBUICAO-NA-MAE (2026-11-11 11:40 SP) — a atribuição da OS passa para dentro da transação-mãe do despacho, e a fronteira de `src/modules/work-orders/**` se alarga só para isso

- **Natureza:** decisão do orquestrador nº 1 da Emenda 4 do plano do `B-O6R-09` (§E4.9; autor da emenda: `topo-537-opus`, Opus por fallback declarado), com a Emenda 4.1 (`crit-09-em4-api`). Transcrita pelo dev `dev-o6r09-cl` antes do commit da fatia 7 (§A2), por ordem do orquestrador de 11/11 ~10:20 SP. Não é decisão do dono: o plano registra "Perguntas ao dono: nenhuma".
- **Regra:** nos três caminhos que atribuem a OS (criar fora de rascunho, ativar rascunho, reatribuir), o despacho, o seu evento e a atribuição da OS (o UPDATE de `work_orders`, a linha de `work_order_assignments` e o `work_order_assigned`) são gravados na MESMA transação Postgres (P5), sem 2ª conexão enquanto a mãe está aberta (P6). A trava decide igual a antes (P7). Um DDL na fila espera só o resto da mãe (P8).
- **Fronteira:** em `src/modules/work-orders/**`, o PERMITIDO é só:
  - em `work-order.service.ts`, o import de tipo (C4E-06), o método novo `resolveDispatchOperatorId` e `assignFromDispatch`. O `assertTechnicianChangeAllowed` está autorizado e não foi tocado: o resolvedor da transação chega pelas referências do serviço preso (ver o diário, merge do #536);
  - em `work-order-scope.ts`, o acréscimo de `WorkOrderAssignRepository` e `workOrderAssignRepositoryForTx`.
- **O que supera:** o "não põe a atribuição na mesma transação" do v2 §2.2 e o "não fecha o R1" da Emenda 1 §1.6. Fecha a `P-B-O6R-09-ATRIBUICAO-FORA-DA-TX` (o R1) e a `P-B-O6R-09-DDL-NA-IMPLANTACAO-ESPERA-20S`.
- **Convivência com o #536 (B-SAN3-23), declarada pelo dev (§A6):** o CAS do despacho do #536 (releitura, revalidação e regravação UMA vez) fica com o corpo intacto e passa a rodar, inteiro, pelo repositório e pelo resolvedor da transação da mãe. As propriedades não se contradizem. As medições estão no diário.

## D-B-O6R-09-ARNES-SEM-PG-DIRETO (2026-11-11 11:40 SP) — o DDL do arnês pela forma por Prisma, com a premissa errada corrigida (C4E-02)

- **Natureza:** decisão do orquestrador nº 2 da Emenda 4 (§E4.9), REVISTA pela Emenda 4.1 (C4E-02, `crit-09-em4-api`). Transcrita pelo dev `dev-o6r09-cl` antes do commit da fatia 7.
- **A premissa errada, registrada:** a Emenda 4 dizia que nenhum arquivo de `tests/` ou de `src/` importa `pg`, e que usá-lo seria dependência nova. É FALSO. Em `75b49051`, 12 arquivos de `tests/` já fazem `await import("pg")` e usam `pg.Client`, inclusive os 3 do R-ARN-2, cada um com o seu `pgClient(nome)`. O grep do topo só casava `from "pg"`/`require("pg")`. Usar `pg.Client` no arnês NÃO é dependência nova.
- **Regra:** o dev escolhe a forma que melhor cumpre as 4 condições da C09-04. Escolha do dev: a forma por Prisma (`runHarnessDdl(admin, sql)` em `tests/helpers/pg-barrier.ts`), porque ela mantém literais as mutações M-ARN e M-ARN2 do plano. A equivalência foi medida pelo `tests/b-o6r-09-harness-ddl-db.test.ts`, com M-ARN e M-ARN2 vermelhas:
  - cada tentativa abre uma transação NOVA (a conexão física pode ser a mesma), sem 25P02;
  - `SET LOCAL lock_timeout`, que não vaza para o pool;
  - só se repete o 55P03, lido de `P2010 → meta.driverAdapterError.cause.originalCode`;
  - o esgotamento lança, e o arnês para quando não cabe mais uma tentativa no teto (C4E-04).

  O `pg.Client` próprio fica como alternativa sem dependência nova.

## D-B-O6R-12-ACEITE-E-EMENDA-E1 (2026-11-11) — regime da abertura e ajustes da crítica v2

- O aceite provisório do item 24 fica ratificado pelas decisões do dono
  `D-PORTAO-9-RECOMENDACOES-1011` e `D-PORTAO-5-RECOMENDACOES-1111`: o retrato nasce na abertura,
  alcança cobrança, prazos, leilão, liberação, painel e portal; o backfill usa o valor atual.
- A crítica de rodada 2 (`crit-12-r2-plano.json`) aprovou o plano v2 com 4 ajustes médios e 6
  baixos. Todos entram como requisito antes do código na Emenda E1 de
  `agent-orchestration/codex/comandos/B-O6R-12-jurisdiction-profile-versioning.md`.
- O ponteiro nulo do serviço diário preserva o catch-up vivo; uma cópia não nula vence.
- Correção excepcional de retrato errado exige migração aditiva própria, censo e revisão; não
  nasce bypass de runtime neste bloco.
- **Emenda E1′ do dev sucessor (`dev-o6r12-cl`, 2026-11-11, antes do código; leitura do dev,
  declarada, §A6):** E1.2′ — `SET search_path = pg_catalog, public, pg_temp` nas 2 funções, porque
  sem `pg_temp` no fim a sombra temporária vence para tabelas (sonda medida); E1.8′ — a trava do
  PATCH é `FOR NO KEY UPDATE`, e a abertura não espera o PATCH; E1.9′ e E1.10′ — onde moram os testes;
  E1.11′ — o drill entra na catraca `db-catalog-write-guard` com contagem e motivo. Texto inteiro no
  comando do bloco.
- **Carimbo da migração:** `20260901100000_impound_process_regime_snapshot`, depois da
  `20260901090000` do #537, pela trava de `prisma/**` (`D-B-O6R-09-TRAVA-PRISMA-OPCAO-A`) e por
  ordem do orquestrador; a ordem vale nos dois sentidos de merge.

## D-B-SAN3-18-RESPOSTAS-DO-DONO (2026-11-11 10:31 SP) — as três perguntas do plano v2 do `B-SAN3-18`, pela recomendação

- **Fato (decisão do dono):** *"Sim, todas (Recomendado)"* (`D-DONO-TODAS-RECOMENDACOES-1111`, registrado pelo orquestrador fora do repositório, `REGISTRO-PENDENTE.md` 11/11 10:31 SP). Para o `B-SAN3-18` vale a recomendação de cada pergunta do §9 do plano v2:
  - **P1(a):** no dia em que a recusa ligar, toda organização que já existe recebe TODAS as áreas, só acrescentando — `scripts/san3-18-provisionar-modulos.ts`, aditivo, transação única, simulação por padrão, contagem antes e depois;
  - **P2(a):** o núcleo, que nunca se desliga por plano, é login e sessão, Usuários e perfis (com Acessos e Sessões), Configurações, Minha assinatura e o Painel (`NUCLEO_MENU_PATHS` e `NUCLEO_API`);
  - **P3(a):** a LEITURA (GET) dos cadastros que a OS usa fica liberada para toda organização; criar e editar exige a área (`READ_CORE_PREFIXES`).
- **Leituras do dev, declaradas (§A6), sobre os requisitos da Emenda 1 que pediam escolha:**
  - **R2-02:** `approvals/**` = `{approvals, work_orders}` (qualquer-de), a recomendação da crítica r2 — a pergunta P3 que foi ao dono não tinha o caso das aprovações da OS;
  - **R2-03:** opção (a), sem front: `P-SAN3-18-TELA-MODULOS-DA-ORG-ENGANA` (dono `B-SAN3-18b`);
  - **R2-08:** pela pendência, não pela classe qualquer-de: `POST /mobile/telemetry` fica `{telemetry}`, e `P-SAN3-18-APP-TELEMETRIA-SEM-CAPACIDADE` (dono `B-SAN3-18b`);
  - **rota nova sem classe no plano:** `POST /api/v1/webhooks/billing/:provider` (B-ASS-08b, posterior ao plano) entra em `NUCLEO_API` (infra sem módulo, a mesma leitura da classe N do censo do 07c);
  - **as 27 entradas novas do registro** levam `requiredPermissions: []` (governadas só pelo módulo): com a permissão do `PermissionGuard`, o guard `tests/san3-04a-menu-front-x-catalogo.test.ts` (fora do PERMITIDO) ficava vermelho, porque o resíduo `P-SAN3-04A-MENU-RESIDUAL` (dono `B-SAN3-06a`) deixava de existir por este bloco. A permissão de cada página está em `docs/revisoes/SAN3/B-SAN3-18-medicao.md`, F0(d).
- **Pedido de emenda ao orquestrador (dev, D-EMENDA-ANTES-DO-CODIGO):** `tests/navigation-provisioning.test.ts` (fora do PERMITIDO) codifica o comportamento antigo e fica vermelho (`P-SAN3-18-NAV-PROVISIONING-LISTA-LITERAL`); e o efeito de multa e dano no extrato do profissional sem o Financeiro (`P-SAN3-18-EXTRATO-POR-EFEITO-SEM-FINANCEIRO`, R2-01(2)) precisa de dono.

## D-B-SAN3-18-PORTA-DE-MODULO (2026-11-11) — a porta de módulo por organização fica com o `B-SAN3-18`, estreitada, e o resto vai para o `B-SAN3-18b`

- **Fato:** `P-SAN3-06B-MODULOS-DA-ORG-SEM-PORTA-E-SEM-PERSISTENCIA` tem dono `B-SAN3-18`. O console de organizações da plataforma inteiro é em memória (`P-SAN3-06B-TENANTS-BACKEND-EM-MEMORIA`), e a porta `PATCH /platform/tenants/:id/modules` respondia "habilitado" sem gravar em `tenants.modules`.
- **Decisão (plano v2, R-A7, §4; registrada aqui para a troca de dono não ser silenciosa, §A2):** o `B-SAN3-18` ESTREITA a pendência — a porta passa a recusar com 409 `module_change_requires_subscription` —, e a porta real por organização vira `P-SAN3-18-PORTA-DE-MODULO-POR-ORG`, dono `B-SAN3-18b`. **Motivo:** uma porta real exige o console de organizações persistido, que é outro bloco. Até lá, módulos só mudam pela assinatura (versão do plano mais adicionais) ou pelo script de provisionamento.
- **Ficam com o `B-SAN3-18b`, sem bloquear:** `P-SAN3-06B-TENANTS-BACKEND-EM-MEMORIA` (resto), `P-SAN3-06B-SHELL-PLATAFORMA-FANTASMA`, `P-SAN3-06B-MENU-PLATAFORMA-TRES-FONTES` e as `P-SAN3-18-*` novas.

## D-DONO-TODAS-RECOMENDACOES-1111 (2026-11-11 10:31 SP) — o dono aceita as recomendações de cada plano e PR em aberto

- **Fato (decisão do dono, por AskUserQuestion):** *"Sim, todas (Recomendado)"*. Transcrição do orquestrador, declarada (§A6), a partir do registro fora do repositório (`REGISTRO-PENDENTE.md`, 11/11 10:31 SP).
- **O que vale:** a recomendação de cada pergunta, nos planos e PRs abaixo.
  - **As 11 perguntas do estado das 07:00:**
    - as maquetes de Cheques, Fechamento e Entrega do guincho ficam aprovadas, com as 3 opções;
    - B-SAN3-14: P1(a), P2(a) e P3(a);
    - B-O6R-11d: Q1 = A;
    - B-SAN3-19b: A e (a);
    - B-SAN3-07: o item 47 fecha;
    - B-SAN3-18: P1(a), P2(a) e P3(a);
    - B-ASS-09a: 1(a), 2(a) e 3(a);
    - #530: as duas perguntas;
    - B-USERS-SEG-DESATIVADO (o token do usuário desativado): P1(a) e P2(a), e o PR sai do rascunho quando estiver pronto;
    - `D-RESET-AUTORIDADE-PLATAFORMA` fica ratificada;
    - #534: a E-04 e "AB 123 CD" ficam ratificadas.
  - **B-ASS-09a, P4:** reimportar um mês publicado troca o número publicado.
  - **B-SAN3-15:** 1(a) a 4(a) e 5(a). O gerente lança peça do estoque da base.
  - **B-SAN3-16:**
    - a fila de Aprovações vai para bloco próprio (A);
    - o "não consegui iniciar" fica gravado na OS e avisa quem despachou (B);
    - os botões levam ao pedido (A).
  - **B-SAN3-25:** as 4 recomendações do plano.
  - **O conflito da nota retroativa:** vale a recomendação do #530, a nota para todo demonstrativo pago desde o merge da 08b. A crítica `crit-08c-cl` (A4) mediu que ela é coerente com o código mergeado.
- **Onde já é citada:** `API_CONTRACTS.md` (as notas do B-USERS-SEG-DESATIVADO), `RBAC_MATRIX.md:128`, a entrada `D-B-SAN3-18-RESPOSTAS-DO-DONO` e o comando do B-O6R-11d. Esta entrada é a que essas citações apontam (achado C3-01 da J-543).

## LEITURA-ORQ-1211-INITDB-UTC-UTF8 (2026-11-12) — regra de terreno do `initdb` no Windows

- **Fato:** o porteiro do #543 (`dp-543.md`, "Incidentes de terreno") mediu que todo cluster criado no Windows com `initdb` nasce WIN1252 e em `America/Sao_Paulo`: a migração `20260717000000_add_inventory_core` falhou por encoding (E22P05), e o T8 (sessão vencida → 401) deu 200 com o banco fora de UTC até gravar `timezone='UTC'` e recarregar.
- **Leitura do orquestrador, declarada (§A6):** daqui em diante, todo mandato com `initdb` grava `timezone='UTC'` no `postgresql.conf` antes do `pg_ctl start`; `--encoding=UTF8 --locale=C`.

## LEITURA-ORQ-1211-TESTE-DINHEIRO-20-VEZES (2026-11-12) — lição do #542

- **Fato:** a J-542b e a `conf-542` rodaram o T-E4-1 uma vez; a CI do `72866b87` ficou vermelha no T-E4-1 (`100 !== 130`, a propriedade do C1-A1 — artefato do teste, empate triplo de milissegundo no desempate da run, que virou a `P-ASS09A-EMPATE-MESMO-MS`) e no B16, intermitente conhecido (ocorrência nova da `P-INVENTORY-CYCLE-COUNT-B16-INTERMITENTE`, run `43175128180`, 12/11).
- **Leitura do orquestrador, declarada (§A6):** teste novo de dinheiro roda 20 vezes, na forma do arquivo inteiro, antes da junta.

## D-DONO-1211-NOITE (2026-11-12 21:44 SP) — três respostas do dono: a linha `SUITES=` do B-MATERIAL-REENVIO, o bloco do fuso e a entrada da GATE-CHAVE no portão

- **Fato (decisão do dono):** *"1-autorizo / 2-<valor omitido: repositório público> de teto na api claude e no deepseek. / 3-ok"*. Transcrição do orquestrador, declarada (§A6), a partir do registro fora do repositório (`REGISTRO-PENDENTE.md`, 12/11 21:44 SP). Sem valor transcrito.
- **O que vale:**
  - **1 — a linha `SUITES=` do `.github/workflows/ci.yml`** (job `backend-postgres`) fica autorizada para `tests/b-material-sync-db.test.ts`, no `B-MATERIAL-REENVIO` (o R-C21-01 da Emenda C2.1). O dev do C pode fazer a C-F6b.
  - **2 — o bloco `B-DB-FUSO-UTC` fica aberto, com o plano escrito** (9 fatias, 6 h 20 min de dev, 1 pergunta Q1 aberta ao dono). Leitura do orquestrador, declarada (§A6): a pergunta 2 era o bloco do fuso da conexão, cujo plano pedia mais teto na API; o teto dado é o sim ao bloco.
  - **3 — o item novo do portão para a GATE-CHAVE entra** (a `P-MOBILE-GATE-CHAVE-FORA-DO-CATALOGO` vira item 63 do §4.1, com bloco próprio de permissão do app), e o denominador do vendável passa de 64 para 65 (`P-PORTAO-ITEM-GATE-CHAVE` FECHADA).

## REGISTRO-SAN3-CONFLITOS — adendo do conserto único da J-547 (B-SAN3-24, 2026-11-13) — dois conflitos (§A2)

**Não é decisão.** É o registro, antes de consolidar, de dois conflitos que o conserto único da J-547 achou, feito pelo dev
`fix-547-cl` (Claude Opus 5.5, subagente, nível menor, declarado). Quem decide é o orquestrador (e o dono, se quiser).
Diário: `erp-pausa-2026-10-03/revisoes/j547/fix-547-cl.md`.

1. **C-J547-1 — "Tempo médio para fechar" × trava F8 (achado C3-01).** A maquete aprovada
   (`fechamento-periodo-3opcoes.reference.html`, opção A) pede a MÉDIA do tempo para fechar, e a média pede acumular dias
   no navegador. A trava F8 (`frontend/tests/finance-no-money-reduce.guard.test.ts`) reprova toda forma de acumulação em
   `frontend/src/modules/finance/**`, e o plano v2 (A8) congela o inventário dela no B-SAN3-24. Medido: com a média
   (`total = total + value`), a F8 ficou vermelha (`period-closes/period-rows.ts::total=total+value`). **Saída provisória,
   declarada:** o indicador é a MEDIANA, com o rótulo "Tempo típico para fechar" e a dica "mediana · N meses acima de 5
   dias" (ordena e pega o meio, sem acumular). Para ter a média: emenda que acrescente essa entrada (dias, não dinheiro)
   ao inventário da F8.
2. **C-J547-2 — o banner informativo pede arquivo fora do PERMITIDO (achado C3-06, não consertado).** O token
   `.pat-banner--info` da biblioteca só existe dentro de `:is(.financeiro-b, .financeiro-c)`
   (`frontend/src/styles/app.css:8232`); para valer nas telas de Cheques e de Fechamento, a regra tem de ir para o bloco
   global dos banners (`app.css:3315-3335`). `app.css` está fora do PERMITIDO do plano v2 (§4) e do `PERMITTED` do D2
   (`tests/b-san3-24-escopo.test.ts`). Usar outro tom faria dois azuis de aviso no sistema (§4 item 3). **O conserto
   pronto, se houver emenda:** trocar a regra escopada por `.pat-banner--info { background: #eff6ff; border: 1px solid
   #bfdbfe; color: #1e40af; }` (o Financeiro B/C não muda de cor) e acrescentar `frontend/src/styles/app.css` ao
   `PERMITTED` do D2.

## D-CLAUDE-CODA-40 (2026-11-13) — o Claude da sessão faz cerca de 40% do código e cobre os braços

- **Falas literais do dono:** *"vc deve codar tbm. 40 - 50% das tarefas, deve ser feita por vc, refaca o plano"*; depois, *"usar a api claude e deepseek, corda e cobri(vc), entendido?"*; e, fixando a proporção, *"coloque os codex no plano, seus limites de uso agora eh 40% do codigo vc tem que fazer. o resto seus bracos"*.
- **O que vale:** o Claude da sessão faz cerca de 40% das tarefas de código lançadas no dia (dev e conserto), por subagente ou por conta própria, e cobre na hora o braço que cair, travar ou ficar sem saldo. Os outros 60% vão para as contas Codex, o DeepSeek e a API Claude, uma tarefa por conta de cada vez.
- **Continua valendo:** design só Claude; Gemini nunca como revisor único; topo no plano e em toda reprovação; cruzamento do item 11; vigia em todo braço externo; teto de cada braço definido pelo dono e não publicado neste repositório.

## A2-1311-RN-BAIXA-04-E-MATERIAL-DA-OS (2026-11-13) — RN-BAIXA-04 (BASE fixa) × 5(a) do dono no material da OS: não há conflito

- **Registro §A2 (Emenda C2 do `B-MATERIAL-REENVIO`, E0 item 8 e E4 §C9):** a RN-BAIXA-04 ("custódia FIXADA em BASE", `docs/juntas/J-OMEGA4C.md:1962`) continua para combustível e manutenção; a nova origem `work_order_material` segue a regra 5(a) do dono (`D-DONO-TODAS-RECOMENDACOES-1111`): a peça sai da custódia profissional de quem lança, e o gerente (`tenant_wide`) sem cadastro baixa da base. A P12 do plano do `B-SAN3-15` foi implementada no `B-MATERIAL-REENVIO` (PR #551), e a F2 do `B-SAN3-15b` sai.
- **Prova:** RC1 (7)-(8) e RC8 em memória; RC3 (6)-(8) em PostgreSQL; `tests/inventory-stock-decrement.test.ts` (BASE fixa dos consumidores do Ω4C) sem asserção mudada.

## D-DONO-1311-RECOMENDACOES, parte do B-SAN3-15b (2026-11-13) — as cinco respostas do atendimento do prestador, os achados A1 e A2 e a declaração do §C7 11(2)

- **Fala literal do dono (13/11, ~23:12 SP):** *"minhas decisoes vao todas nas recomendacoes"* (`plano-CLAUDE-SOLO-1311.md`, ordem do dono; o ID `D-DONO-1311-RECOMENDACOES` cobre todas as recomendações daquele plano, e esta entrada registra só as do `B-SAN3-15b`). Fonte das recomendações: `plano-CLAUDE-SOLO-1311.md` §1.1 e `revisoes/fable-recs/perguntas-pendentes.md` §1.
- **As decisões, como requisito do bloco** (Emenda 5, abertura, do `plano-B-SAN3-15-v2.md`, §2):
  - **1.0** — aprovadas as 3 opções do atendimento do prestador (`docs/claude-code-handoff/screen-refs/prestador-atendimento-3opcoes.reference.html`); a **A** entra no app agora (o app não tem seletor de aparência, `P-APARENCIA-APP-SELETOR`);
  - **1.A** — "Diagnóstico e peças" só para quem pode mudar a situação da OS (`work_orders:status`), na OS de prestador em atendimento ou pausada;
  - **1.B** — "Última unidade" = saldo de 1 ou menos (`available.floor() <= 1`), conta no aparelho sobre a lista que veio;
  - **1.C** — o aviso do checklist obrigatório aparece na conclusão **antes** do toque, com "Concluir atendimento" desabilitado; com o checklist concluído, a OS conclui pela tela;
  - **1.D** — a linha "Equipamento" sai da conclusão do prestador até existir o dado.
- **Achado A1 (medido na `d2737339`):** o tipo da OS só chega à resposta pelo controlador (`work-order.controller.ts`, `list` e `get`), que o PERMITIDO do v1 não listava; entra no PERMITIDO do 15b, só nesses dois métodos.
- **Achado A2 (medido na `d2737339`):** o app só consome a LISTA de OS do servidor, e o parser não lê o tipo; toda OS que vem do servidor fica com o tipo nulo. A Emenda 5.1 (§1) mediu os escritores da sincronização: o atualizador do replay e o serviço de conflito preservam o tipo (S-K(a), 14 de 14 verdes na F0b), e o pull regrava o tipo a partir da lista (S-K(b), 3 de 3). Depois da F3 a única fonte do tipo é a lista; servidor antigo, `unknown` ou falha do catálogo → tipo nulo → porta fechada (fail-closed).
- **Declaração do §C7 11(2), para todo artefato do bloco:** sem cruzamento entre casas; as outras IAs dormem por ordem do dono de 13/11 (ID proposto `D-CLAUDE-SOLO-1311`); o verificador é identidade nova Claude; as regras (3) a (7) do item 11 valem iguais.
- **Registrado por:** `dev-15b-cl` (Claude Opus 5.5, dev declarado), na F0b, como a Emenda 5 §6 pede.

## D-SAN3-25-RESPOSTAS-DO-DONO (2026-11-11 10:31 SP; aplicada em 2026-11-13) — as 4 perguntas do plano do `B-SAN3-25`, pela recomendação

- **Fato (decisão do dono):** *"B-SAN3-25: as 4 recomendações do plano"*, dentro de `D-DONO-TODAS-RECOMENDACOES-1111` (11/11 10:31 SP). Para o `B-SAN3-25` vale a recomendação de cada pergunta do v1, aplicada no §0.4 do plano v2 (fora do repositório, na pasta do orquestrador):
  - **Q1 = A:** o botão "Faturar OS" aparece em toda OS não cancelada, como o servidor (a guarda de cancelada do `invoice()`), só para quem tem `financial_titles:create` e só com item pendente;
  - **Q2 = A:** campo opcional "Vencimento". Vazio mostra "em 30 dias (padrão)" e manda `{}`; com data, manda `{ "due_date": "AAAA-MM-DD" }`;
  - **Q3 = A:** a ação herda a aparência da aba, sem maquete de 3 opções (como no `D-SAN3-08-DIALOGO-SEM-TRES-OPCOES`). O item "3 opções" da DoD (§10 do contrato) não se aplica a este bloco, por decisão do dono;
  - **Q4 = A:** o título original cancelado continua sendo o pai do delta. `P-SAN3-02-PAI-CANCELADO` fecha com a regra escrita e o `[T-C10]` (`tests/work-order-invoicing.test.ts:652`) como teste dela; o quadro "Títulos desta OS" mostra o cancelado como "Cancelado".
- **Onde vale:** o PR #559 e o comando `agent-orchestration/codex/comandos/B-SAN3-25-faturar-os.md`.

## D-SAN3-25-ORDEM (2026-11-13) — os portões do `B-SAN3-25` e o nível de revisão

- **Fato (plano v2 §5.1, com a Emenda 1):** três portões, cada um medido por comando:
  - **0:** a crítica r2 aprova o plano, ou o orquestrador grava a emenda que ela pedir. Abriu com a Emenda 1 (crítica r2 APROVADO COM AJUSTES, achado R2-1), gravada em 13/11 às 18:46 SP;
  - **B:** o #547 mergeado e o parecer do `porteiro-pos-merge` dele `LIBERADO` ou `LIBERADO COM RESSALVA`, sem pendência que bloqueie o 25. Já estava satisfeito quando a Emenda 1 foi gravada (#547 `MERGED` em `3309ba7d`, 15:49 SP), e as fases A e B correram em sequência a partir da `origin/main`;
  - **C:** o PR do 24d mergeado. Só então se tocam `frontend/src/modules/finance/pages/InvoicesPage.tsx` (a linha `:53`), o caso `[A9]` e a linha `test:smoke` de `frontend/package.json`. Abriu com o #558 (`d29b3bef`), e o porteiro dele deu `LIBERADO COM RESSALVA`; a ressalva (1) virou a Emenda 3 (a guarda D3 do 24d entra no `test:smoke` na fatia C1).
- **Leitura do planejador, declarada (§A6):** o portão C existe porque a trava `frontend/src/modules/finance/**` do `PLANO_SAN3.md` vai do 24 ao 25 e o 24d editava essa pasta. A inversão (o 25 mergear antes do 24d) era segura por medição e ficou com o orquestrador; não foi usada.
- **Prova da ordem:** o `T-ORDEM` do §7.2 do plano em cada portão: vazio antes do B e antes do C; depois da C1, lista só `frontend/src/modules/finance/pages/InvoicesPage.tsx` e `frontend/package.json`, o PERMITIDO da fase C.
- **Nível de revisão:** junta completa (inspetor + 3 cadeiras, unanimidade; §C7 item 10(1)), porque a tela dispara escrita de dinheiro (cria título e carimba itens) e tem gate de permissão. Fluxo do item 10(3): pré-revisão cruzada, junta uma vez, triagem, um conserto, conferência, merge e porteiro.

## REGISTRO-ASS09-CONFLITOS — B-ASS-09 (2026-11-13) — as divergências D-1 a D-11 do plano, registradas antes do código (§A2)

**Não é decisão nova do dono.** Registro, no ramo do `B-ASS-09` (`dev-ass09-cl`, Claude Opus 5.5, dev declarado, na F0),
das 11 divergências que o plano `plano-B-ASS-09-v2.md` §2 manda colar antes do código que depende delas. Plano, emenda 1 e
evidências: fora do repositório (`erp-pausa-2026-10-03/planos/`). Números de linha re-medidos em `origin/main` `d29b3bef`
(o diário `docs/revisoes/ASSINATURA/B-ASS-09-dev.md` traz a tabela de âncoras com os comandos); a edição de cada arquivo se
ancora por conteúdo, nunca por número.

- **D-1, "markup vivo" × código morto.** O parecer do porteiro do #542 leu "o código existe" como "o cálculo está vivo".
  Medido: o `B-ASS-01` (#498, `0f2bfb73`) tirou as 9 rotas (404) e o job; `calculateGrossCharge`
  (`src/modules/cloud-charges/cloud-charge.engine.ts:80`) só tem chamador de teste. O critério do item 61 ("0 rota e 0
  chamada de markup") está cumprido. `src/modules/cloud-charges/**` fica congelado, sem bloco de remoção. O bloco entrega o
  guard `tests/ass-09-markup-inalcancavel.test.ts` e troca a evidência do item 61 no `PLANO_SAN3.md` (linha do item 61, hoje
  l.144).
- **D-2, a linha do bloco diz `backend` × o bloco precisa de `prisma` (M6).** A linha do `B-ASS-09` no `PLANO_SAN3.md`
  (hoje l.326) passa a `backend + prisma (M6)`, como o `B-ASS-09a` fez com a dele. A M6 está coberta pela P1 de 31/10
  (`D-COBRANCA-RESPOSTAS-3110`).
- **D-3, caminho velho da tela.** O item 61 do `PLANO_SAN3.md` cita `PlatformCloudBillingPage.tsx:122-124,139` num caminho
  que não existe; a página está em `frontend/src/modules/platform/cloud-billing/pages/PlatformCloudBillingPage.tsx` (140
  linhas, sem markup). Corrige-se a citação neste bloco e no plano do `B-ASS-10b`.
- **D-4, o motor de rateio é PROIBIDO ao B-ASS-09 × 8 pendências que nasceram com dono `B-ASS-09`.** Triagem do plano:
  `P-REG-CONF542-01` e `P-SAN3-05-LISTA-SEM-ALLOCATION-RUNS` fecham neste bloco; `P-ASS09A-EMPATE-MESMO-MS` fecha por
  decisão de desenho (o empate só nasce de duas importações paralelas do mesmo mês, e esse caso passa a aparecer como
  `multiple_imports_in_month` na visão); `P-ASS09A-MES-EM-VARIOS-ARQUIVOS` em parte aqui (o aviso na visão, nunca soma) e o
  resto ao `B-ASS-13`; `P-ALLOC-MANUAL-INICIO-INCLUSIVO`, `P-ASS09A-BORDA-MICROSSEGUNDO`, `P-ASS09A-METODO-OUTRAS-REGRAS` e
  `P-ALLOC-RUN-STARTED-AT-NULO` vão ao bloco novo do motor (`B-ASS-09m`, nome do plano, trocável pelo orquestrador);
  `P-ASS09A-REDE-TRANSFERENCIA` vira pergunta ao dono (Q4) e a regra vai ao `B-ASS-09m`. Os fechamentos e as transferências
  entram em `pendencias.md` na fatia de registro do bloco.
- **D-5, dois grupos de organizações à vista.** O plano do pátio (fora da `main`) prevê um grupo de pagamento próprio que
  "espelha" o grupo deste bloco. Nenhum dos dois existe ainda. Pergunta Q1 ao dono; padrão sem resposta: um conceito só,
  "grupo", criado por este bloco. O `B-ASS-09` não espera.
- **D-6, a filial não paga assinatura × margem por organização.** A organização sem assinatura no mês sai com
  `subscriptionSource: "none"`, `margin: null` e `alert: "no_subscription"` (nunca "crítico"); a margem que vale para o
  cliente é a do grupo. Pergunta Q2 ao dono para o resto do conflito (`P-CONFLITO-ASSINATURA-FILIAL-X-ORGANIZACAO`). O
  `B-ASS-09` não espera.
- **D-7, linhas citadas no mandato antigo.** As linhas do `B-ASS-09` e do `B-ASS-10b` no `PLANO_SAN3.md` são hoje 326-327.
  Sem efeito além da citação.
- **D-8, vigência do membro em data de negócio (SP).** `valid_from`/`valid_to` em `date` (`@db.Date`), `valid_to`
  exclusivo, como o vencimento do demonstrativo. Desenho do plano, não decisão do dono; desfaz-se numa linha.
- **D-9, base da receita: total do demonstrativo (líquido do crédito) × bruto.** O v1 do plano somava o crédito de volta sem
  registro (violava o §A2). Vale até a resposta do dono o **total do demonstrativo**, que já desconta o crédito aplicado, e a
  resposta da visão traz `subscriptionBasis: "statement_total"`, `statementTotal` e `creditsApplied` em campos separados.
  Pergunta **Q5** ao dono (qual valor conta como "o que ele pagou no mês"); padrão sem resposta: o total do demonstrativo.
  Trocar a base exige emenda escrita antes do código (`D-EMENDA-ANTES-DO-CODIGO`).
- **D-10, o `API_CONTRACTS.md` ainda lista as rotas de markup retiradas.** As 3 linhas de §3.3 de
  `/platform/cloud-charge-rules`, `/platform/cloud-charges/calculation-runs` e `/platform/cloud-charges/summary` passam a
  "retiradas (B-ASS-01, 404)", sem apagar.
- **D-11, defeitos do v1 do plano, só para rastro.** O v1 deixava uma organização em dois grupos no mesmo dia (vigência
  futura passava pelo índice parcial) e fechava vínculo no dia do início com erro 500. Corrigidos no v2: trava por intervalo
  no banco (`btree_gist` + `EXCLUDE`), checagem por intervalo no serviço, motor que falha fechado, e `validFrom` estritamente
  maior que o início da linha que fecha (o igual vira 422 `membership_retroactive`).

**Pergunta Q6 ao dono (aberta):** acrescentar as 4 suítes `-db` do bloco à lista curada do job `backend-postgres` em
`.github/workflows/ci.yml`. Padrão sem resposta: não mexer no `ci.yml`; as 4 suítes rodam no job `backend`, a conferência
lê o log por suíte (0 pulo) e fica a pendência `P-ASS09-SUITES-DB-NO-CURADO`. O `B-ASS-09` não espera.

- **Registro:** `dev-ass09-cl` (Claude Opus 5.5, subagente da sessão, dev declarado do `B-ASS-09`, F0 cobrindo o braço).

## D-CLAUDE-SOLO-1311 (2026-11-13 ~23:12 SP; início autorizado às ~23:20 SP) — só o Claude, cadeiras em paralelo, Fable liberado e agentes até o limite da máquina

- **Fato (decisão do dono):** *"claude, agora eh so vc. faca um plano para vc atacar tudo sozinho, deixe as ias dormindo, vc vai pegar tudo, nas juntas cadeiras em paralelo, quero dar o maior gas agora, minhas decisoes vao todas nas recomendacoes. esta liberado usar fable se assim o julgar necessario. pode empurar agentes ate o sistema/pc aguentar. faca o plano e me retorne com a previsao para eu atorizar o inicio"*. Às ~23:20 SP, com o plano e a previsão em mãos, o dono autorizou o início: *"pode comecar"*. Transcrição do orquestrador, declarada (§A6), a partir do registro fora do repositório (`REGISTRO-PENDENTE.md`, 13/11 23:19 e 23:23 SP). Redator: `reg-1411-cl` (Claude Opus 5.5, nível menor, declarado).
- **O que vale, enquanto a ordem vigorar:**
  - **só o Claude trabalha:** as IAs externas dormem, e o Claude pega todas as tarefas;
  - **nas juntas, as cadeiras em paralelo;**
  - **Fable liberado,** a critério do orquestrador, onde ele o julgar necessário;
  - **agentes até o limite da máquina,** com o piso de memória do P8(c) (§C7 item 7): só se lança agente novo com memória de commit livre ≥ 4 GB;
  - **o cruzamento entre casas (§C7 item 11(1)) fica `false`, declarado,** pela regra 11(2): *"usar um modelo so, sem preferencia e com metas a seguir, rigoroso e eficaz"*. O verificador é uma identidade nova, e o artefato declara que não houve cruzamento e por quê.
- **O que não muda:** a ordem não revoga regra nenhuma além do cruzamento, enquanto vigorar. Continuam valendo, entre outras, as paradas irredutíveis (§C7.5), a separação de papéis (§C7.4-bis), P1–P8, o fluxo rápido de junta (§C7 item 10), o "design só Claude" e a escada de modelo do §C7 item 6-bis.
- **Medido na `origin/main` (`729718fe`, §A7):** as cadeiras em paralelo e os agentes até o limite já são a regra escrita do P5 e do P8(c) desde 10/11 (`D-JUNTA-PARALELA-1011` e `D-AGENTES-ATE-O-LIMITE-1011`, o P5 começa em `CLAUDE.md:699` e o P8(c) em `:750`); a ordem os reafirma. A pausa de janela instável do P5 (2 quedas em menos de 30 min) e o piso de 4 GB continuam.
- **A parte "minhas decisoes vao todas nas recomendacoes"** é a `D-DONO-1311-RECOMENDACOES`, logo abaixo.

## D-DONO-1311-RECOMENDACOES (2026-11-13 ~23:12 SP) — as perguntas ao dono abertas naquela hora valem pela recomendação

- **Fato (decisão do dono):** o trecho *"minhas decisoes vao todas nas recomendacoes"* da fala da `D-CLAUDE-SOLO-1311`, logo acima. Transcrição do orquestrador, declarada (§A6), a partir do registro fora do repositório (`REGISTRO-PENDENTE.md`, 13/11 23:23 SP, onde o ID nasceu como proposta).
- **O que vale:** toda pergunta ao dono aberta naquela hora é respondida pela recomendação escrita no artefato que a fez. As fontes são as recomendações de 13/11 fora do repositório (`recomendacoes.md` e `recomendacoes-2.md`, na pasta do orquestrador) e o painel.
- **Leitura do orquestrador, declarada (§A6):** vale também para pergunta nascida depois, enquanto a ordem vigorar. É o mesmo padrão da `D-DONO-1211-NOITE` item 1 e da Q6 do `B-ASS-09`. O dono pode desfazer qualquer uma.
- **Aplicações que mexem em registro do repositório:**
  - **(a) A A1 do `B-SAN3-17`** (abertura, §2.3, "autorização nascida da medição"): a suíte `-db` do bloco (`tests/bsan317-consentimento-localizacao-db.test.ts`, pelo plano) entra no `SUITES=` do job `backend-postgres` de `.github/workflows/ci.yml`, com o comentário de praxe. Só acréscimo, de 2 a 4 linhas; nada mais muda no arquivo. Com isso, a pendência alternativa da abertura (`P-SAN317-DB-FORA-DO-CI`) não nasce.
  - **(b) A P1 do `B-SAN3-16` = opção (A):** o bloco `B-APROVACOES-DURAVEIS` entra no portão como **item 67** do §4.1 de `docs/revisoes/SAN3/PLANO_SAN3.md` (tabela nova com migração só aditiva, isolamento por organização no banco, e todas as aprovações passam a ser gravadas). A escolha (A) já constava, para a fila de Aprovações, na `D-DONO-TODAS-RECOMENDACOES-1111` (11/11: "a fila de Aprovações vai para bloco próprio (A)"). O que esta aplicação acrescenta é a linha do portão, que entra neste PR, e o denominador, que passa de 66 para 67.
  - **(c) A linha do app que abre o detalhe tem 48 de altura,** no `B-SAN3-15b` e no `B-SAN3-17` (a constante única `MobileExpandableRow.rowHeight`). Origem: a pergunta da Emenda 5.2 do 15b, §8.1. O conflito fica registrado (§A2), sem escolha silenciosa:
    - a maquete aprovada do estoque do prestador (`prestador-atendimento-3opcoes.reference.html`, `:177-178`, ainda fora da `main`) desenha a linha com 44;
    - a diretriz do Android pede 48, e os botões, os chips e a busca do app já têm 48;
    - o contrato pede alvo de toque "≥ 44" no app (§10, A11y), que 48 cumpre; o "até 44 px" da linha está na regra Web (§4 item 6).
    - **Resolução:** vale 48, pela recomendação. A pergunta ganha o ID `P-DONO-LINHA-DO-APP-48-OU-44`, que nasce já respondido ("48, pela recomendação"; ver `pendencias.md`). Na conferência visual, a linha de 48 contra a maquete de 44 não é desvio a reprovar.
  - **(d) A Q5 e a Q6 do `B-ASS-09`** (as perguntas do plano `plano-B-ASS-09-v2.md`, fora do repositório). Registradas pelo
    `dev-ass09-cl` (Claude Opus 5.5, dev declarado) na F9 e trazidas para cá pela Emenda 2.3 §2, porque o ID não se repete (§A2):
    - **Q5 (qual valor conta como "o que ele pagou no mês"?):** a assinatura do mês **antes** do crédito — o total gravado mais o
      crédito do retrato do fechamento (`subscriptionBasis: "before_credits"`, com `statementTotal` e `creditsApplied` separados;
      Emenda 2.1 §2). Troca o padrão do D-9 (`REGISTRO-ASS09-CONFLITOS`).
    - **Q6 (mexer na lista curada do CI?):** sim, só as 4 linhas `SUITES="$SUITES tests/ass-09-…-db.test.ts"` no job `backend-postgres`.
      A pendência `P-ASS09-SUITES-DB-NO-CURADO` não nasce.
- **Revogada em parte:** a recomendação 6.4 (a) do `B-SAN3-17`, que a abertura do 17 aplicou por esta regra, caiu pela `D-DONO-1411-ACESSO-PESSOAL`, logo abaixo.

## D-DONO-1411-ACESSO-PESSOAL (2026-11-14 ~01:19 SP) — não existe celular compartilhado: o acesso é pessoal e intransferível

- **Fato (decisão do dono):** *"posição sem dono em celular compartilhado, NAO EXISTE CELULAR COMPARTILHADO, O ACESSO EH PESSOAL E INTRANFERIVEL"*. Transcrição do orquestrador, declarada (§A6), a partir do registro fora do repositório (`REGISTRO-PENDENTE.md`, 14/11 01:22 SP).
- **O que revoga:** a 6.4 (a) da `D-DONO-1311-RECOMENDACOES` que a abertura do `B-SAN3-17` aplicou (o item novo do portão para a posição sem dono no celular compartilhado). Não há caso de aparelho compartilhado a tratar.
- **O que vale:**
  - **nenhum item do portão nasce desta decisão.** O único item novo é o 67, o `B-APROVACOES-DURAVEIS` (`D-DONO-1311-RECOMENDACOES` (b));
  - **o S9 do `B-SAN3-17`** fica com o enunciado "o consentimento não passa de um usuário para outro no mesmo aparelho", sem ser requisito de aparelho compartilhado.
- **Registro §A2 (conflito resolvido, sem consolidação silenciosa):** a abertura do `B-SAN3-17` (fora do repositório, `plano-B-SAN3-17-abertura.md`, §2.1) dava o número **67** ao item `P-FIELD-LOCATION-PONTO-SEM-USUARIO`, com o bloco proposto `B-LOC-PONTO-COM-DONO`, e deixava o 68 para o item que nasceria do bloco 16. Com esta decisão, aquele item não nasce, o bloco proposto sai, não há item 68, e o **67 é o `B-APROVACOES-DURAVEIS`**. A F7 do 17 não grava a linha do 67 nem a do bloco proposto: a linha do 67 entra por este PR de registro.

## REGISTRO-SAN3-CONFLITOS — B-ASS-08c1b (2026-11-14) — as 3 contradições entre a Emenda 1 da abertura e a triagem final da J-555 (§A2)

**Não é decisão nova.** É o registro, pela regra §A2, de três divergências que a Emenda 2 da abertura do `B-ASS-08c1b` (fora do repositório: `plano-B-ASS-08c1b-abertura-emenda2.md`, §6.3; autor `plano-08c1b-e2-fable`, Fable 5.2, topo) achou e resolveu por escrito. A Emenda 1 fechou às 01:14 SP de 14/11, antes da triagem final da J-555 (`aud-555-fable` §2, 01:20 SP). O `reg-1411-cl` copiou os dois quadros sem mudar o conteúdo.

| # | A Emenda 1 dizia | A triagem diz | Resolução (vale esta) |
|---|---|---|---|
| 1 | C1-02: "nunca volta ao 08c1b"; no §5.3, o 08c1b "deixa de fechar" o C1-02 | pendência `P-ASS08C-POSSE-NAO-COBRE-O-POST`, dono `B-ASS-08c1b`, encerramento pelo F2R | **Vale a triagem.** O 08c1b **fecha** essa pendência com o **F2R** e a **M-RS1** (os dois já estão na F9 e na F5), mais o LF3 como guarda de tempo. No §5.3 da Emenda 1, o C1-02 sai de "deixa de fechar" e vai para "fecha". O C1-01 e o C1-03 continuam fora |
| 2 | se o C2-04 virar pendência, "o dono é o da triagem" | "se o orquestrador não quiser a crítica, o C2-04 volta a ser pendência com dono `B-ASS-08c1b`" | **O caso não se aplica.** A crítica curta veio (`crit-c204-cl`, APROVADO COM AJUSTES, 01:50), e o C2-04 está sendo consertado no #555 pela Emenda 2.6 §4. **Se** o conserto fosse abandonado, o dono **não poderia** ser o 08c1b: `providers/**` é PROIBIDO nele. O dono seria um bloco próprio antes do 08c3, e o G7 do gate sairia por emenda curta |
| 3 | H5 = "o Asaas recusa o DELETE de cobrança recebida?" | H5 = "o Asaas preenche `estimatedCreditDate` em cobrança não paga?" (já escrita na `P-ASS08-RECONSULTA-CONSISTENCIA` pelo conserto do #555, que mergeia primeiro) | **O #555 fica com H1 a H5. As do 08c1b passam a H6, H7 e H8** |

**A numeração única na `P-ASS08-RECONSULTA-CONSISTENCIA`:**

| Nova | Era, na Emenda 1 e na crítica r2 | A pergunta para o ambiente de teste do Asaas |
|---|---|---|
| H1 a H5 | — | as do 08c1a, como o #555 as gravou (a H5 é a do `estimatedCreditDate`) |
| **H6** | H5 | o Asaas recusa o DELETE de cobrança recebida ou confirmada? Com que código? |
| **H7** | H6 | a cobrança removida aparece em `GET /payments?externalReference=`, com `deleted: true`? (detalha a H2 na perna do cancelamento) |
| **H8** | H7 | o GET e o DELETE de uma cobrança removida respondem 200 com `deleted: true`, ou 404? |

- Onde a Emenda 1 e a crítica r2 escrevem H5, H6 e H7 **do 08c1b**, leia-se H6, H7 e H8. O dev grava a pendência já com a numeração nova.
- **Estado medido na `origin/main` (`729718fe`, na madrugada de 14/11):** a `P-ASS08C-POSSE-NAO-COBRE-O-POST` ainda não existe na `main` (`git grep -c` = 0). Ela nasce com o conserto do #555, que está aberto (head `78a7c8ab`).

## REGISTRO-SAN3-CONFLITOS — B-ASS-08c2 (2026-11-16) — o conflito da nota retroativa, já resolvido (§A2)

> **`C-08C-Q2-X-530` (aberto em 2026-11-11, RESOLVIDO em 2026-11-11 10:31 SP)** — conflito de recomendação sobre a nota retroativa: o #530 (§12, pergunta 2) recomendava "desde o merge da 08b"; o plano 08c v1 (§9 Q2(a)) recomendava "a partir do dia de ligar". Registrado pela regra §A2. Resolvido pelo dono em `D-DONO-TODAS-RECOMENDACOES-1111` ("vale a recomendação do #530"). No `B-ASS-08c2`: corte = `paid_at >= 2026-11-11T09:43:45.000Z` (o instante do merge de `a0979f51`, #530), constante literal no código; os pagos antes ficam no backlog, sem nota automática; competência = o mês do serviço (`competenceDateOf`).

- **Gravado por:** `dev-08c2-cl` (Claude Opus 5.5, dev do bloco), no 1º commit do ramo, antes de qualquer commit de `src/` (§4.0 do plano de abertura do `B-ASS-08c2`; F0 da Emenda 1).

## D-DONO-1311-RECOMENDACOES · parte do app (2.1, 2.2 e 2.3) — as 3 respostas que ligam o B-MOBILE-GATE-CHAVE (item 66)

- **Fala literal do dono (13/11, por volta de 23:12 SP):** *"claude, agora eh so vc. faca um plano para vc atacar tudo sozinho, deixe as ias dormindo, vc vai pegar tudo, nas juntas cadeiras em paralelo, quero dar o maior gas agora, minhas decisoes vao todas nas recomendacoes."*; e, autorizando, por volta de 23:20 SP: *"pode comecar"*.
- **Leitura do orquestrador, declarada (§A6):** "minhas decisões vão todas nas recomendações" responde às perguntas em aberto pela recomendação de cada uma (`D-DONO-1311-RECOMENDACOES`, proposta de ID). Este registro grava, por acréscimo, só a parte do app, as 3 perguntas do plano do `B-MOBILE-GATE-CHAVE` (§9 do v1; §3 da abertura). As outras partes da mesma decisão entram pelo registro de cada bloco.
  1. **2.1 — Quem vê "Aprovações" no app: (a), só quem pode aprovar.** O gate G4 = módulo `approvals` **ou** `work_orders` e a chave `work_orders:approve`. Passam o admin da plataforma, o admin da organização e o gestor. O banner de Aprovações da tela inicial usa o mesmo gate.
  2. **2.2 — Diagnóstico fora do ambiente de desenvolvimento: (a), escondido na versão do cliente.** As duas entradas da tela inicial (o ícone do cabeçalho e o atalho) só aparecem no modo de desenvolvimento; a rota `/diagnostics`, fora dele, fica sem permissão inventada e mostra "Esta área não está disponível nesta versão do aplicativo.", sem "acesso não permitido" e sem "fale com o administrador". O texto do administrador vale em 3 telas e no botão, não em 4.
  3. **2.3 — Checklists para quem só consulta: (a), a lista e o estado, sem o botão.** O gate G1 (a tela) passa os 9 perfis com o módulo; o botão "Iniciar/Continuar" (G1b) = módulo `tenant_checklist` e `checklist_runs:update`, a régua da ação de responder no servidor. Veem o botão o admin da plataforma, o admin da organização, o operador e o técnico de campo; o gestor, que conclui mas não responde, não vê.
- **Também decidido pela mesma regra (recomendação da abertura, §2 A5):** o guard nas telas Nova Entrada e Nova Saída entra agora; o texto delas segue a recomendação da revisão `rev-66-abre-cl` (REV66-02): "Ação não permitida".
- **Cruzamento:** por ordem do dono, sem cruzamento entre casas (§C7 11(2)), declarado; todo verificador é identidade Claude nova.
- **Gravado por:** `dev-66-cl` (Claude Opus 5.5, dev do bloco), por ordem do orquestrador, em 14/11/2026.

## D-ASS12-ALERTA-EM-BLOCO-MENOR (2026-11-14) — o alerta "rastreamento sem adicional" sai do B-ASS-12

- **Origem:** leitura do orquestrador, declarada (§A6), adotada na F0 do `B-ASS-12`. A decisão já existia fora do
  repositório (`plano-CLAUDE-SOLO-1311.md:178`); este registro a traz para o repo.
- **O que vale:** o alerta na visão da plataforma ("rastreia veículo sem o adicional") sai do `B-ASS-12` para um bloco
  menor depois do `B-ASS-09` (`B-ASS-12b`), porque o lugar do alerta (`overview`) nasce no `B-ASS-09`. O `B-ASS-12` só
  mede (`tracked_vehicles`), cobra 0 sem adicional e não bloqueia ingestão nem leitura; o dado de que o alerta precisa
  já fica gravado no demonstrativo (`tracked_vehicles > 0` com `addon_plan_version_id` nulo).
- **Pendências abertas por ela:** `P-ASS12-ALERTA-SEM-ADICIONAL` e `P-ASS12-PULO-SEM-AVISO` (dono `B-ASS-12b`).

## D-ASS12-Q1-P10 (2026-11-14) — a diferença Básico × Plus é a da P10; hoje o adicional só cobra

- **Conflito §A2 registrado (`CONFLITO-ASS12-P10-X-RECOMENDACAO-1311`, sem consolidação silenciosa):** o plano original listava a Q1 ("o que cada adicional
  libera?") como pergunta em aberto. A Emenda 1 mediu que a P10 (`fidelidade-3110.md:155`, resposta do dono de 31/10)
  já fixou a unidade e a diferença: Básico = posição ao vivo + histórico; Plus = Básico + eventos, alarmes e telemetria.
- **Leitura do planejador, declarada (§A6), desfazível numa linha:** hoje não há função de rastreamento veicular para
  ligar; o `B-ASS-12` não cria chave de módulo nem de permissão. A diferença entra com o `B-TRC-04`, por cadastro de
  módulos na versão do adicional.
- **O conflito da entidade de cobrança da assinatura × organização continua ABERTO**: o `B-ASS-12` não
  infere a resolução; o demonstrativo continua por organização e período.

## D-ASS12-PERGUNTAS-1311 (2026-11-14) — as perguntas do §E11 da Emenda 1, respondidas pela recomendação

- **Fato:** "Respondida pela recomendação" segue a `D-DONO-1311-RECOMENDACOES` e vale também para pergunta nascida depois, enquanto a ordem vigorar; o dono desfaz qualquer uma numa linha. Nenhuma pergunta contraria decisão registrada.
- **Q2 — adicional cancelado no meio do mês cobra?** Sim: por veículo, cobra os veículos com vínculo nos dias em que o adicional valeu; mensalidade fixa, cobra os dias em que valeu.
- **Q3 — veículo que deixou de ser rastreado antes de o adicional ser contratado cobra?** Não.
- **Q4 — trocou de adicional, ou o preço mudou, no meio do mês.** Por veículo: um preço só no mês, o do último dia nesse regime. Mensalidade fixa: já respondida pelo dono (P17, 31/10).
- **Q5 — mensalidade fixa e nenhum veículo rastreado cobra?** Não; e cada trecho só cobra se teve veículo rastreado naquele trecho.
- **Q6 — adicional contratado sem preço em algum dia do mês.** Não fecha o mês da organização e mostra o motivo (`addon_without_price`), para qualquer dia com adicional.
- **Q7 — organização que rastreia veículo sem ter o adicional.** Mede, não cobra e não bloqueia; o aviso sai num bloco menor.
- **Q9 — preço combinado ou cortesia e a plataforma muda o adicional para mensalidade fixa.** Continua pagando o que foi combinado (a cortesia continua zero) até a plataforma trocar a contratação daquela organização.
- **Q10 — no mesmo mês, um adicional por veículo e outro de mensalidade fixa.** Soma os dois: os veículos por veículo, inteiros, mais a mensalidade fixa proporcional aos dias.
- **Saiu:** Q1 (já decidida na P10) e Q8 (fora do bloco). Continua aberta, fora do bloco, a do conflito de quem assina a assinatura, dono `B-ASSINATURA`.

## D-ASS12-MOTIVO-NA-VISAO (2026-11-15) — o motivo `addon_without_price` na visão de custo e na tela de custo e margem

- **Origem:** Emendas 1.2, 1.2.1, 1.3 e 1.3.1 do `B-ASS-12` (planejador `plano-573-e12-op`, Claude Opus 5.5, declarado; regra `D-EMENDA-ANTES-DO-CODIGO`). A absorção da `main` com o #566 deu o TS2345 de `subscription-amount.ts:127`: o `SubscriptionSkipReason` do #566 era fechado em 3 motivos, e o fechamento deste bloco pula com um 4º. Tudo abaixo é **leitura do planejador, declarada (§A6)**, desfazível numa linha.
- **O que vale:**
  - **o motivo na visão, pela regra do `plan_without_price`:** o `SubscriptionSkipReason` sai da lista `SUBSCRIPTION_SKIP_REASONS` (`as const`) e ganha `addon_without_price`; a organização com o mês pulado por ele é linha `none` com o motivo, assinatura nula e nunca 0,00, fica fora das somas e conta em `membersWithoutSubscription`; o alerta não ganha valor novo;
  - **o rótulo:** "Rastreamento sem preço"; o curto, "Sem preço";
  - **o T-CTR-1 derivado:** os enums do contrato saem do servidor — as listas `as const` e todo símbolo que o módulo de tipos exporta, lido pelo VERIFICADOR (Emenda 1.3.1: `export type X`, `export type { X }`, re-exportação, `enum` e alias genérico; o não resolvido é vermelho; uma fixture com uma forma por linha prova a derivação dentro da suíte). O item 2(a) da Emenda 1.2.1 ("o #573 não reescreve a F6") está **revogado pela Emenda 1.3**, porque a premissa dele (o T-CTR-1 da `main` fica verde depois da F1–F5) foi medida falsa;
  - **o texto do conjunto econômico e a nota:** o `addon_without_price` segue a regra que o J-567 (C3-05) deu ao `plan_without_price` — "rastreamento sem preço cadastrado" e "O rastreamento desta organização não tem preço cadastrado; sem assinatura, não há margem do mês."; a tela não diz que outra organização assina por esta.
- **Fecha:** `P-ASS12-PULO-SEM-AVISO`, no merge do #573 (o "aviso" é o selo neutro com o detalhe, não um alerta novo).
- **Abre:** `P-ASS12-MEMBRO-PLANO-SEM-PRECO` (o membro com `plan_without_price` no detalhe do conjunto econômico, `pre-existente`, dono `B-ASS-10b`).
- **Fora, declarado:** as listas tipadas, as `as const satisfies` e o literal de campo inline não entram no T-CTR-1 (CRIT-E13-2; `P-TCTR1-LISTAS-TIPADAS-E-CAMPO-INLINE`, dono `B-ASS-10b`, pela triagem do orquestrador).
- **Gravado por:** `dev-573-cl` (Claude Opus 5.5, dev declarado do bloco, cobrindo o `dev-65-dp`), em 15/11/2026.

## D-ASS12-AUTORIDADE-UNICA-PRECO-ADDON (2026-11-15) — o preço de um dia de add-on é decidido por uma função só

- **Origem:** a J-573 (os achados C1-01, C1-02, C2-01 e C2-02) e a Emenda 1.4 do `B-ASS-12` (planejador de topo `plano-573-j573-topo`, Claude Opus 5.5, declarado; o Fable está suspenso). **Leitura do planejador de topo, declarada (§A6);** o dono a desfaz numa linha.
- **O que vale:** o preço de um dia de add-on é decidido só pela `resolveAddonPricing` (`plans/addon-pricing.ts`, `switch` exaustivo com `never` sobre a unidade), e a trava do `addVersion`, a do `PUT` da assinatura e o montador do fechamento só perguntam a ela. A forma antiga e ambígua inteira (`flat` com preço por veículo, ou `flat` sem mensalidade positiva) e a unidade fora da lista falham fechado: pulo `addon_without_price` no fechamento e 422 na escrita, nunca um valor escolhido (Emenda 1.1 §1). O preço por veículo 0 explícito e a sobrescrita da contratação continuam preço utilizável; a sobrescrita não vale para a unidade fora da lista.
- **Prova:** a grade T-FORMA-1 (54 formas × `addVersion`, `PUT` pela lista, `PUT` pela migração e montador) tinha 6 divergências e 23 formas fora do oráculo no `45f40f31`, e tem 0 e 0 depois do conserto; as 19 mutações da Emenda 1.4 morrem.
- **Abre:** `P-ASS12-PLANKIND-POR-EXCLUSAO` (BAIXA, dono `B-ASS-10`).
- **Gravado por:** `dev-573-cl` (Claude Opus 5.5, dev declarado do conserto), em 15/11/2026.

## D-SEED-10B-RESPOSTAS-1311 (2026-11-13 ~23:20 SP) — as cinco perguntas do plano v2 do `B-SAN3-10b-F4-SEED-ISOLADO`, pela recomendação

- **Fato (decisão do dono):** *"minhas decisoes vao todas nas recomendacoes"* (ordem de 13/11, ~23:12 SP) e *"pode comecar"* (~23:20 SP). Transcrição do redator `reg-10bseed-cl` (Claude Opus 5.5, declarado, §A6), a partir do registro do orquestrador fora do repositório (`REGISTRO-PENDENTE.md`, 13/11 23:19 e 23:23), que lista para o seed: *"P1 versionar; P2 roteiro com errata; P3 datas não recuam; P4 organização pelo script; P5 OS em dobro como pendência média"*. O ID geral que o orquestrador propôs para a ordem inteira (`D-DONO-1311-RECOMENDACOES`) e o da ordem "só Claude" (`D-CLAUDE-SOLO-1311`) ainda não estão neste arquivo e entram no PR de registro do dia; esta entrada cobre só o seed.
- **O que vale, pergunta a pergunta (§11 do plano v2, fora do repositório):**
  - **P1 — versionar:** a demonstração genérica entra no repositório (`scripts/demo-isolado/` e 4 testes `tests/demo-isolado-*`), com nomes genéricos, e qualquer pessoa a sobe do zero numa pilha isolada. A trava e a fundação ganham CI, e o censo é testado contra um Postgres real. O overlay que reproduz o roteiro privado fica fora do repositório.
  - **P2 — o roteiro de 02/11 roda como está,** com uma errata de ambiente escrita antes da execução, por outra identidade. A errata só relaxa número automático, histórico de dias, ruído de organizações de teste e rótulo cosmético; nunca o resultado essencial de um passo.
  - **P3 — nenhuma data do sistema recua.** O gráfico de volume de OS dos últimos dias mostra só o dia em que a base foi semeada. Data de negócio (vencimento, data de lançamento) pode ficar no passado.
  - **P4 — a organização de demonstração nasce pelo script da fundação,** só na pilha isolada, pelo mesmo serviço do produto que cria organização e usuário, sem SQL e sem mexer no schema. Hoje o console da plataforma responde "criada" sem gravar (medido no plano v2), e o console real é do `B-SAN3-18b`.
  - **P5 — a OS em dobro do app ao reiniciar o servidor vira pendência MÉDIA, com dono, sem segurar este bloco:** `P-SYNC-OS-RECIBO-EM-MEMORIA` (dono `B-SAN3-16`). O orquestrador decide a data no próximo replanejamento do portão.
- **Emenda do encerramento de `P-SAN3-10B-F4-SEED-ISOLADO` (o conflito §A2 que o plano v1 registrou, agora resolvido pelo dono):** o encerramento de 04/11, escrito pelo orquestrador na Emenda 3(c) do 10b e não pelo dono, dizia "seed fictício próprio dos ensaios, fora do repositório". Com P1 = versionar e P4 = script, a forma passa a ser **fundação pelo serviço do produto, motor e verificador versionados, overlay privado**. O apenso está em `pendencias.md` (14/11).
- **Leituras do planejador, declaradas no plano v2 (§11, "decidido aqui, sem perguntar"), não decisão do dono:** o nome genérico da organização é "Organização Exemplo", com o slug que o produto gera (`organizacao-exemplo-<sufixo>`); a organização nasce com os 17 módulos que o servidor exige (`ALL_MODULE_CLASSES`), não com os 19 do seed base. Cada uma se corrige numa linha da fixture.
- **Comando do bloco:** `agent-orchestration/codex/comandos/B-SAN3-10b-F4-SEED-ISOLADO.md`.

## D-SEED-10B-Q-E11-1-RUNBOOK-INTEIRO (2026-11-14 02:11 SP) — na pilha descartável, o ensaio executa o runbook inteiro de ativação do login sem organização

- **Fato (decisão do dono, pela recomendação):** a pergunta Q-E11-1 da Emenda 1.1 do plano (como a web e o app entram na pilha isolada da demonstração) fica na opção (1), a recomendada, pela ordem de 13/11 *"minhas decisoes vao todas nas recomendacoes"*. Transcrição do redator `reg-10bseed-cl` (declarado, §A6), a partir do registro do orquestrador fora do repositório (`REGISTRO-PENDENTE.md`, 14/11 02:11) e da Emenda 1.2 do plano (A1).
- **O que vale (Emenda 1.2, A1):**
  - **O runbook certo:** `docs/deployment.md:741-784`, "Runbook de ativação do login sem organização", passos 0 a 7. O passo 7 (l.780) é o smoke do login sem `tenantId`; logo depois vem a proibição do `GRANT <role_dona> TO <role_da_app>` (l.782-784), que continua valendo.
  - **O passo, em toda pilha descartável nova** (o `down -v` desfaz a ativação): (1) `dc exec -T postgres psql` com os passos 2 a 5 do runbook; (2) `dc restart api`; (3) os passos 6 e 7.
  - **A prova:** o par **inactive/401 → active/200** gravado no `ensaio.log`: o campo `login_without_org` de `GET /api/v1/health/ready` e o login sem `tenantId`, antes e depois do passo.
  - **O que a conferência `rev-seed-e11-cl` mediu, num banco descartável:** os passos 2 a 5 com rc 0; a trava de boot `enforce` aceitou (`runtime database role verified`); o ready passou a `active` e o login sem `tenantId` deu 200.
- **Exceção escrita às 3 proibições da Emenda 1.1** (§2, "sem conceder `EXECUTE` neste bloco"; §9.6, o PROIBIDO "conceder `EXECUTE` em `auth_login_candidates` neste bloco"; §13, a PARADA por "necessidade de conceder `EXECUTE`"): **este passo, e só ele,** é o ato que o runbook prevê, executado na pilha DESCARTÁVEL do ensaio. **Leitura do redator, declarada (§A6):** a exceção não alcança o repositório (nenhum `GRANT` em migração, no script do papel, em teste, na fundação ou no motor) nem pilha que não seja descartável; o motor continua mandando `tenantId` em todo login (Emenda 1.1, §2).
- **Efeito nas fatias:** a F9 e o 44-B3, que esperavam esta resposta, passam a depender do passo executado com o par medido. Na F10, o passo entra no `docs/ROTEIRO-DEMO-E-OPERACAO.md` (hoje com 0 menções), o que fecha a lacuna da `P-AUTH-LOGIN-SEM-TENANT-SOB-PAPEL-RUNTIME`.
- **Inelegibilidade (Emenda 1.2, "Registro"):** o revisor da 44-B2b se chama `rev-seed-e11-cl` (a Emenda 1.1 o chamou de `prerev-seed-e11-cl`) e entra na lista de inelegíveis para cadeira, inspetor e conferência; a lista completa está no comando do bloco.

## D-DONO-1411-T5-TRES-OPCOES (2026-11-14 04:00 SP) — aprovadas as 3 opções da tela de custos e margem (T5 do `B-ASS-10b`, item 61)

- **Fato (decisão do dono):** *"aprovo as telas de custos"*. Hora medida pelo redator na transcrição da sessão (07:00Z). Transcrição do orquestrador, declarada (§A6), a partir do registro fora do repositório (`REGISTRO-PENDENTE.md`, 14/11 04:01 SP, onde o ID nasceu como proposta). Redator: `reg-1411b-cl` (Claude Opus 5.5, nível menor, declarado).
- **O que vale:**
  - as 3 opções da maquete da T5 (fora do repositório: `maquetes/t5-custos-3opcoes.reference.html`, autor `maq-t5-cl`, `checar-3opcoes` 17/17 no Edge) são as 3 aparências da tela, pela `D-TELAS-TRES-OPCOES`. No PR #567 (`feat/web-custos-t5`), a mesma maquete entra como `docs/claude-code-handoff/screen-refs/platform-cloud-billing-3opcoes.reference.html`: o redator mediu md5 igual nos dois arquivos (`89c140bf…`);
  - **as 2 escolhas pequenas** (a tela abre no último mês com o rateio; o "Uso medido" fica no detalhe da organização) valem pela recomendação escrita na maquete, pela `D-DONO-1311-RECOMENDACOES`. **Leitura do orquestrador, declarada (§A6).**
- **Conferência das 3 aparências (orquestrador, 14/11 12:36 SP, no #567):** CONFERIDA COM 1 RESSALVA. Na opção C, o botão "+ Novo grupo" quebra em 2 linhas a 1440 px; não é grave e vai ao dev na leva da pré-revisão.

## D-DONO-1411-REFORCO-DP-API (2026-11-14 07:40–07:55 SP) — DeepSeek, API Claude e as 3 contas Codex reforçam o Claude da sessão; o cruzamento volta

- **Fato (decisão do dono), em quatro falas, com a hora medida pelo redator na transcrição da sessão:**
  - **07:40, o pedido:** *"pode colocar o deepseek e api claude para ajudar, faca o plano, vc continuar com o mesmo nivel de empenho e as api clade e o deepseek reforcam o desenvolvimento, retorne o plano pra aprovacao, metas e perspectiva"*;
  - **07:54, a aprovação do plano, com os tetos:** *"api claude, teto 10 uss. deepseek, teto 9 uss, pode comecar, com forca total e sua ajuda tem que ser a mais alta possivel, quem cair vc cobre, o limite eh o que o pc aguentar"*;
  - **07:54:** *"vc nao pode parar, contonue no mesmo ritmo"*;
  - **07:55, as contas Codex:** *"adcione as contas codex tambem, todo mudo trabalhando"*.
- **Fonte:** o plano fora do repositório `plano-REFORCO-DP-API-1411.md` (07:45 SP) e o registro `REGISTRO-PENDENTE.md` (14/11 07:54 SP, onde o ID nasceu como proposta). O briefing da J-565 registra as contas Codex às 08:01 SP; a hora da fala, medida na transcrição, é 07:55.
- **O que vale:**
  - **tetos do dia:** US$ 10 para a API Claude e US$ 9 para o DeepSeek, aplicados no orçamento do lançador (fora do repositório). O teto da API acabou às ~09:10 SP, com os 3 planos de topo (65, 31 e 67), e o Fable da sessão cobriu o resto, declarado;
  - **as 3 contas Codex voltam ao trabalho,** uma tarefa por conta;
  - **quem cair, o Claude cobre na hora,** com a evidência do caído como roteiro (P3). No dia, isso valeu para a revisão do plano 65 (Codex 2 no limite de 5 h às 11:20) e para a C-SEG da J-565 (Codex 3 no limite às 13:13);
  - **o limite é o que a máquina aguenta,** com o piso de memória do P8(c) (§C7 item 7);
  - **o cruzamento entre casas volta** (§C7 item 11(1)): o que o Claude faz, outra casa verifica, e vice-versa, enquanto houver braço de outra casa livre. Sem braço livre, vale o §C7 item 11(2), com identidade nova e o artefato declarando que não houve cruzamento e por quê (as atas e os pareceres do dia declaram cada caso).
- **O que muda na `D-CLAUDE-SOLO-1311`** (leitura do redator, declarada (§A6), a partir do §3 do plano do reforço e do briefing da J-565): o trecho "deixe as ias dormindo" e o cruzamento `false` deixam de valer. As cadeiras em paralelo, o Fable a critério do orquestrador e os agentes até o limite da máquina seguem. A `D-DONO-1311-RECOMENDACOES` não muda.
- **Avisos ao dono registrados no dia:** a conta Codex 1 está em 99% do limite semanal (09:10 SP); o OpenRouter ficou sem crédito (resposta 402 às 10:49 SP).

## D-DONO-1411-PAUSA-TATICA (2026-11-14 10:16 SP) — pausa de tudo e reinício tático da máquina, depois da queda do Docker

- **Fato (decisão do dono):** *"vamos fazer uma reinicializacao tatica? pause tudo"*. Hora medida pelo redator na transcrição da sessão (13:16Z). A seção de PAUSA do orquestrador foi gravada às 10:22 SP (13:22Z), com uma cópia fora do repositório (`pausa-1411-secao.md`).
- **Por que pausar:** o Docker Desktop caiu às 10:10 SP (o processo sumiu, e a distro `docker-desktop` ficou parada). A queda derrubou as pilhas das 3 cadeiras da J-565 e a base viva. O orquestrador religou o Docker às 10:12, e ele respondeu às 10:22. Os logs do Windows não mostram a causa.
- **O que se aplicou:**
  - **P7 (`D-PAUSA-GRAVA-E-PARA`):** cada agente vivo recebeu a PAUSA, gravou a sua seção `## PAUSA` (onde parou e o próximo passo) e parou;
  - **a C-SEG (Codex 3) e a C-DADO (DeepSeek) da J-565** foram paradas pelo orquestrador às 10:19, porque as pilhas tinham morrido, e se relançaram do mesmo mandato na retomada;
  - **o reinício da máquina foi ato do dono** (a máquina reiniciou às 10:36 SP).
- **Incidente (P6), declarado:** a conferência `ver-561-cl` rodou em 2 cópias depois da PAUSA. Um `SendMessage` a um agente de dentro de um workflow abriu uma 2ª continuação, e a original seguiu viva dentro do workflow, que não foi parado. A cópia fez login (200) e mutações do C3-01 sem evidência própria; o worktree ficou limpo, e o verificador original detectou e tratou o caso. **Lição:** para pausar um agente de workflow, para-se o workflow, não se manda mensagem ao agente. O caso está na ata `J-561-b-mobile-gate-chave.md` (pós-junta).

## D-DONO-1411-RETOMADA (2026-11-14 10:38 SP) — a retomada no mesmo padrão das pausas anteriores

- **Fato (decisão do dono):** *"plano e retomada no mesmo padrao, tenho pressa e eh urgente"*. Hora medida pelo redator na transcrição da sessão (13:38Z), já na sessão nova, depois do reinício.
- **O que vale:** a retomada segue o roteiro gravado na PAUSA (P8, `D-ORQ-QUEDA-DA-SESSAO`), sem plano novo a aprovar:
  1. o `retomada.sh` (fora do repositório);
  2. o Docker e a base viva de pé;
  3. os 3 vigias religados;
  4. cada subagente da PAUSA retomado pelo seu id, medindo o parcial antes de seguir (P3);
  5. a C-SEG e a C-DADO da J-565 relançadas do mesmo mandato;
  6. o Fable do SEC-LOG retomado pelo id (o workflow não se re-roda);
  7. as emendas P-4 e P-5 do `B-ASS-08c1b` (Emenda 2.2, abaixo);
  8. a junta do #566;
  9. as revisões cruzadas dos 6 planos (65, 31, 67, 42, 5 e 62);
  10. o loop de KPI do dia.
- **Medido na retomada (registro das 10:44 SP):** o Docker respondeu; o #561 foi mergeado às 10:40 SP (`e6f3c425`, item 66); os agentes da PAUSA foram relançados, cada um pela sua seção; os vigias foram religados.

## REGISTRO-EMENDAS-ORQ-1411 (2026-11-14) — as emendas do orquestrador que a fonte deste registro cita, uma linha por emenda

**Não é decisão nova do dono.** São as emendas do orquestrador (Claude Opus 5.5, `D-EMENDA-ANTES-DO-CODIGO`; a emenda do orquestrador mede antes) que o registro fora do repositório (`REGISTRO-PENDENTE.md`) cita entre 14/11 06:12 e 14:03 SP, o trecho deste PR. **Não são todas as do dia.** Ficam fora, por estarem antes do trecho ou sem linha nele, pelo menos estas 6, que a revisão `rev-570-cl` mediu (o cabeçalho de cada arquivo diz "Orquestrador"): seed 1.5 (06:41) e 1.6 (07:49), a Emenda 1 do v2 da T5 do `B-ASS-10b` (07:08), a 1.3 do `B-SAN3-17` (07:29), a 2.3 do `B-ASS-09` (07:44) e a 2.1 do `B-ASS-08c1b` (07:48). Elas vão no registro de cada bloco ou no próximo PR de registro. Todas ficam fora do repositório, na pasta `planos/` do orquestrador; a hora é a da gravação do arquivo. Cada uma diz o que não muda: o resto do plano e das emendas anteriores.

- **`B-SAN3-10b-F4-SEED-ISOLADO`, Emenda 1.7** (decidida às 08:13, escrita às 09:07): o G1 do fuso ganha a exceção nominal de `scripts/demo-isolado/alvo.mjs` só na lista do módulo (o arquivo resolve o parser do driver sem conectar); a lista do construtor e o G3 não mudam; sem a exceção, o G1 fica vermelho — `plano-B-SAN3-10b-F4-SEED-ISOLADO-v2-emenda1.7.md`.
- **`B-SAN3-10b-F4-SEED-ISOLADO`, Emenda 1.8** (09:09): o aceite do Op-10 do 44-B3 se lê por três provas juntas (a fila do aparelho com o código, o `git grep` que mostra que só o servidor o produz, e a OS não cancelada antes do gestor); o ensaio não se refaz; nascem 9 pendências (em `pendencias.md`); conferida pelo `ver-e18-seed-dp` (DeepSeek, cruzamento) às 09:20, com 0 achados — `plano-B-SAN3-10b-F4-SEED-ISOLADO-v2-emenda1.8.md`.
- **`B-ASS-08c1b`, Emenda 2.2** (10:45): P-4, o `dueDate` dos payloads que os testes despacham passa a `DUE_FUTURA` (a data de negócio de hoje em SP mais 30 dias), com vermelho-controle em hoje menos 1; P-5, `tests/san3-05-leituras-de-plataforma-db.test.ts` só por acréscimo (6 entradas e 6 cenários), com 2 mutações de controle — `plano-B-ASS-08c1b-abertura-emenda2.2.md`.
- **`B-ASS-08c1b`, Emenda 2.2.1** (10:55): os ajustes E22-01 (as 5 linhas SQL do vencimento do demonstrativo ficam intactas, provado por `diff`) e E22-02 (o inventário de tabelas com `arquivo:linha` e o "só acréscimo" medido por `--numstat`, com a mutação de controle 3) da conferência do Codex 2 (CONFERIDO COM AJUSTES) — `plano-B-ASS-08c1b-abertura-emenda2.2.1.md`.
- **`B-ASS-08c1b`, Emenda 2.3** (13:20): PARADA P-6, opção A; o `due_date_required` do financeiro passa a ser documentado no §3.11 do `API_CONTRACTS.md` (1 linha) e sai da lista congelada do censo A17-bis (24 → 23), com mutação de controle — `plano-B-ASS-08c1b-abertura-emenda2.3.md`.
- **`B-SAN3-17`, Emenda 1.4** (medida às 13:20): o W11 lê a Roboto de `mobile/flutter_app/test/assets/fonts/roboto/` (3 TTF e a licença Apache 2.0, byte a byte do SDK), e não do `FLUTTER_ROOT`, que não tem as fontes no runner da CI; medido `+4`, e o controle sem uma fonte fica vermelho — `plano-B-SAN3-17-abertura-emenda1.4.md`. **Errata (13:32):** o arquivo de teste é LF, e não CRLF, como a emenda dizia; o dev manteve o LF. No PR #568 (head `310d724a`), o job `flutter` ficou verde (`+1499`).
- **`B-SEC-LOG-SANITIZA`, Emenda 1.2.2** (12:35): o ajuste E121-01 da revisão r2; a pré-revisão lê e registra os 3 textos (o corpo do PR, as linhas acrescentadas aos 2 textos de contrato e os títulos dos commits); nasce a `P-SECLOG-ACEITE-PORTA-OCUPADA-MENSAGEM` — `plano-B-SEC-LOG-SANITIZA-v2-emenda1.2.2.md`.
- **`B-SAN3-16` (item 5), Emenda 1.1.1** (13:01): os 5 ajustes BAIXA da conferência `ver-emendas-5-62-cl` (VER5-01 a 05); nascem a `P-WEB-ABA-OS-UMA-PENDENCIA-SO` e a `P-SAN316-JANELA-OS-TERMINAL-ANTES-DO-REENVIO`; o plano vai ao dev (19 fatias) — `plano-B-SAN3-16-abertura-emenda1.1.1.md`.
- **`B-ASS-11` (item 62), Emenda 1.1.1** (13:02): os 2 ajustes BAIXA da mesma conferência (VER62-01, onde está a maquete v3 enviada ao dono para a PA-1; VER62-02, "aprovação de tela não se responde pela recomendação" passa a ser leitura declarada (§A6) do orquestrador, que o dono pode desfazer); a Parte R pode seguir, e a Parte T espera a PA-1 — `plano-B-ASS-11-emenda1.1.1.md`.
- **Testes de navegador no CI (item 42), Emenda 2.1 do plano v2** (13:38): os 5 ajustes da revisão r2, a última (APROVADO COM AJUSTES, sem cruzamento, declarado). R2-A1 (MÉDIA), a desestruturação de `skip`/`configure` passa a ser recusada pelos guardas (S1, a G11 nova e a G8), com 2 vermelhos-controle novos; R2-A2 a R2-A3, o canário por igualdade e a asserção vazia declarada para a revisão; R2-A4, opção (a): o teste 13 afirma o logout no servidor; R2-A5, o `outputDir` numa subpasta. A P2 (o `docker` esperar o `e2e`, em `.github/**`) segue com o dono; o plano fica pronto para o dev — `plano-B-SAN3-10-E2E-CI-v2-emenda2.1.md`.
- **`B-SEC-LOG-SANITIZA`, Emenda 1.4** (13:52): responde à PARADA do dev da F3. (1) O censo do `B-SAN3-25` ganha exatamente 1 entrada de 4 linhas para o sítio novo do H1 (o arquivo dá 9/9), com vermelho-controle nas duas direções; (2) o comando do bloco commitado no ramo (ainda fora da `main`) tinha caminhos locais com o nome de usuário da máquina e "por construção" no título: os dois saem, com varredura de caminho local em todo o diff do bloco (o repositório é público); (3) o aceite B1–B4 da CI passa a ser lido pelo prefixo próprio do bloco — `plano-B-SEC-LOG-SANITIZA-v2-emenda1.4.md`.

## D-DONO-1411-CAMINHOS-LOCAIS (2026-11-14 14:01 SP) — tirar do repositório público os caminhos locais com o nome de usuário da máquina, agora

- **Fato (decisão do dono):** o dono citou a frase do orquestrador e respondeu: *"\"A varredura encontrou 155 arquivos na main com caminhos locais contendo o nome de usuário da máquina, sobretudo atas e diários; como o repositório é público,\" quero resolver isso agora"*. Hora medida pelo redator na transcrição da sessão (17:01Z); o registro fora do repositório (`REGISTRO-PENDENTE.md`) a anota às 14:03.
- **Origem:** o achado das 13:53 (a `P-REPO-CAMINHOS-LOCAIS-COM-USUARIO`, ALTA de privacidade, em `pendencias.md`), com a recomendação do orquestrador: (1) um PR de varredura que troque os caminhos por um marcador neutro; (2) um guarda que recuse caminho local novo.
- **O que vale:** a varredura para frente, lançada às 14:03 (`sweep-caminhos-cl`): troca os caminhos por `~/` e põe o guarda `tests/repo-sem-caminho-local.test.ts` no `npm test`. O histórico antigo só sai reescrevendo a `main` com `push --force`, que é proibido; isso ficou como pergunta ao dono, com a recomendação.
- **Corte deste registro:** a resposta do dono à pergunta do histórico e a pausa para a demonstração vieram às 14:24, depois do trecho deste PR, e vão ao próximo registro.

## D-ASS11-TENDENCIA-SAI (2026-11-14) — a consulta de tendência sai do cliente (8.2) e o item 62 só fecha com ela fora e com a tela

- **Fato (decisão do dono):** a 8.2 de 13/11, *"a tendência sai"*, pela `D-DONO-1311-RECOMENDACOES` (transcrição do orquestrador no registro fora do repositório, `REGISTRO-PENDENTE.md`, 13/11: "Minha assinatura: 8.1 aprovar as 3, pedindo o estado 'em atraso sem pagamento automático'; 8.2 a tendência sai"). Ela resolve a contradição do plano-mestre da assinatura, que previa a rota (l.259 e l.606) e a proibia na P12 (l.130: "fora da tela **e do payload do cliente** […] veículos rastreados e tendência de 6 meses").
- **O que vale:**
  - **a rota sai:** `GET /api/v1/billing/subscription/usage-history` deixa de existir para o cliente, pelo `B-ASS-11b` (Parte R do item 62, ramo `fix/ass-cliente-sem-tendencia`; vale no merge). O caminho antigo cai no 404 padrão de `/api/v1`; a rota `GET /billing/subscription` não muda. Fecha a `P-ASS-USAGE-HISTORY-X-P12`;
  - **a regra de fechamento do item 62** (Emenda 1.1 do plano do `B-ASS-11`, §1.3, fail-closed): o PR que marcar o item 62 como concluído cola, no corpo, a saída de três comandos rodados no próprio head, já com rebase na `origin/main`: `git grep -n "usage-history" HEAD -- src/ tests/fixtures/` vazio; `git grep -c 'path="[/]administrator[/]subscription"' HEAD -- frontend/src/App.tsx` igual a 1; e a referência `docs/claude-code-handoff/screen-refs/minha-assinatura-3opcoes.reference.html` presente. O padrão usa `[/]` porque o Git Bash converte em caminho do Windows o padrão que começa por `"/`;
  - **a ordem de merge:** `#566` → Parte R (`B-ASS-11b`) → Parte T (`B-ASS-11`). A Parte R não fica refém do #566: se ela ficar pronta com o #566 aberto, entra primeiro, e quem faz rebase e regenera as 2 fixtures de censo é o #566.
- **Leitura do planejador, declarada (§A6):** a recomendação 4 da Emenda 1 ("o item 62 fecha com a tela, sem esperar a retirada") foi retirada pela Emenda 1.1 (§1.2), porque fecharia o item da P12 com a P12 violada no servidor. Ela nunca foi registrada no repositório, então não há registro a desfazer. O dono pode dizer o contrário a qualquer hora.
- **Fica para o PR da Parte T:** a fala do dono na PA-1 (a maquete das 3 aparências, ID proposto `D-ASS11-MAQUETE-APROVADA`) e as respostas 5 e 6 da Emenda 1, com a marca de leitura.
- **Comando do bloco:** `agent-orchestration/codex/comandos/B-ASS-11b-cliente-sem-tendencia.md`.

## D-CI-DOCKER-ESPERA-E2E (2026-11-14 ~21:09 SP) — o job `docker` espera o `e2e`; e as leituras do `B-SAN3-10-E2E-CI` (item 42)

- **Fato (decisão do dono):** a P2 do plano v2 do item 42 ("o job `docker`, que publica a imagem na `main`, passa a esperar também o `e2e`?") ficou ABERTA no plano por escolha do planejador. O dono respondeu *"aprovo suas recomendacoes"* (14/11, por volta das 21:09 SP), e a recomendação era **sim**. Transcrição do mandato do dev, fora do repositório (`cx3-dev-42.md` e `cx1-dev-42-r2.md`).
- **O que vale:** o `docker` tem `needs: [backend, backend-postgres, frontend, e2e]`. A imagem só sai com o e2e verde. A autorização cobre essa linha e o job `e2e`, e nada mais em `.github/**`. A pendência condicional `P-CI-DOCKER-SEM-E2E` não nasce.
- **As outras perguntas do §10 do plano (P1, P3 a P8) valem pela recomendação** (`D-DONO-1311-RECOMENDACOES`):
  - **P1 = sim (LEITURA do planejador, registrada aqui, §A2):** a frase "job e2e em `.github/workflows/ci.yml` (autorizado só para ele)" da linha do `B-SAN3-10` no `PLANO_SAN3.md` (nasceu em `a27d1c70`; aprovada em 13/09, `D-SAN3-PLANO-OPCAO-B`) vale para este bloco e cobre um job novo de e2e, e só ele;
  - P3 = sim: o item 42 fecha com o job verde e o vermelho provado; a parte (b), os fluxos por persona, vira o `B-SAN3-10-E2E-PERSONAS` e segue no portão pela `P-SAN3-10-E2E-PERSONAS`;
  - P4 = sim (o bloco rodou sem esperar outros); P5 = sim (teste que passa só na 2ª tentativa deixa o job vermelho, pelo `--fail-on-flaky-tests` e pelo guarda); P6 = sim, depois de 5 rodadas verdes seguidas do `e2e` na `main` (configuração do dono; `P-CI-SEM-PROTECAO-DE-BRANCH`); P8 = o menu fixo do console da plataforma fica como está neste bloco (`P-WEB-PLATAFORMA-MENU-FIXO`).
  - **P7 = sim, a regra de nova tentativa (§3.7 do plano):** (1) o check `e2e` vale na tentativa 1 (o inspetor e o porteiro leem `gh run view <run> --json attempt`); (2) quem re-roda cola no PR o teste que falhou e a 1ª linha do erro e abre ou atualiza a pendência ALTA `P-E2E-INTERMITENTE-<teste>`, com o orquestrador de dono; (3) segunda queda do mesmo teste em 7 dias: os merges esperam o conserto, sem `retries` maior e sem pular o teste.
- **Alargamento da fronteira do `B-SAN3-10` (LEITURA do planejador, A7 do plano, registrada aqui):** a linha do `PLANO_SAN3.md` fixa `tests/e2e/**`, `playwright.config.ts` e o job e2e. O bloco também cria `scripts/e2e-guard-regras.mjs`, `scripts/e2e-report-guard.mjs`, `tests/e2e-gate-guard.test.ts` (TD2) e `tests/e2e-report-guard.test.ts` (TD3), e liga os 2 pares rótulo/campo de `frontend/src/pages/LoginPage.tsx` (`htmlFor`/`id`, sem mudança visual). Motivo: sem o guarda, o job aceitaria verde falso; sem os rótulos ligados, o teste acharia o campo por um atalho que quem usa leitor de tela não tem. Há precedente de alargamento registrado neste arquivo.
- **LEITURA do dev (`dev-42-cl`), declarada:** o "relator próprio" do G11 (Emenda 2.1, R2-A1) vive em `tests/e2e/apoio/relator-passos.mjs`, que o §6 do plano não lista; a crítica r2 o pôs "dentro do PERMITIDO (`tests/e2e/**` e `playwright.config.ts`)".
- **Nome do ramo:** `feat/e2e-ci-42`, e não `test/e2e-no-ci-e-roteiro`, como a linha do `PLANO_SAN3.md` nomeia: o gatilho `push` do `ci.yml` só cobre `fix/**`, `feat/**`, `chore/**` e `docs/**`.
- **Regra para os blocos seguintes (§9 do plano):** a partir do merge, bloco que muda texto, rótulo ou rota de tela olhada pelo e2e atualiza o e2e no mesmo PR, e quem acrescenta teste sobe o número em `tests/e2e/contagem-esperada.json` no mesmo PR.

## D-DONO-1411-T5-TRES-OPCOES · complemento do B-ASS-10b (2026-11-14) — o texto do §16 do plano v2 da T5

Complementa a entrada de mesmo ID acima (gravada pelo registro de 14/11, `reg-1411b-cl`), que vale como o registro da decisão; este é o texto que o plano v2 do `B-ASS-10b` deixou pronto, gravado pela F12 do bloco, mantido na união com a `main` (Emenda 1.1).

O dono aprovou as 3 opções da tela de custo e margem da plataforma: *"aprovo as telas de custos"*. As três (A · Fiel à referência, B · Analítica, C · Fechamento e grupos) entram como aparências que cada usuário escolhe (`D-APARENCIA-POR-USUARIO`, `D-TELAS-SAEM-COM-TRES`); a referência é `screen-refs/platform-cloud-billing-3opcoes.reference.html`. **Seguem a recomendação, pela `D-DONO-1311-RECOMENDACOES` (não são fala própria):** a tela abre no último mês com rateio concluído; o "Uso medido" passa para o detalhe da organização. **Leituras do planejador, declaradas (§A6):** L1 a L11 do plano `plano-B-ASS-10b-T5-v2.md`; entre elas, "Mudar de grupo" restrito a uma escrita (a troca direta entre grupos espera o servidor) e o bloco em junta completa. O bloco é só a T5; a T4 fica no `B-ASS-10c`. Registrada pela F12 do `B-ASS-10b` (`dev-10b-a-cl`), com o texto pronto do §16 do plano v2.

## D-ASS11-MAQUETE-APROVADA (2026-11-14 21:08 SP) — as 3 aparências da tela "Minha assinatura" (PA-1 do item 62), aprovadas sem ajuste

- **Fato (decisão do dono):** às 14/11 21:08 SP, depois de ver a página "Decisões pendentes do dono" com as 4 recomendações e as capturas das 3 aparências, o dono respondeu: *"aprovo suas recomendacoes"* (transcrição do orquestrador no registro fora do repositório, `REGISTRO-PENDENTE.md`, 14/11 21:08). Para a PA-1 (Emenda 1.1 do plano do `B-ASS-11`, §2.6) a recomendação era aprovar as 3, e por isso a aprovação é a fala do dono sobre a tela que ele viu, não a regra geral das recomendações.
- **O que vale:**
  - as 3 aparências da maquete v3 (15 situações) estão **aprovadas, sem ajuste**: A · Padrão fiel, B · Analítica e C · Situação primeiro. A maquete entrou byte a byte como referência em `docs/claude-code-handoff/screen-refs/minha-assinatura-3opcoes.reference.html` (Fm-b, 1º commit do PR da Parte T);
  - a PA-1 absorve as perguntas 1, 2 e 3 da Emenda 1: a maquete, nenhum contato nominal (o texto manda falar com a equipe que atende a organização) e a ação "Copiar dados da fatura" (nome da organização e vencimento, sem valor);
  - a Parte T do `B-ASS-11` fica destravada, na ordem `#566` → Parte R (`B-ASS-11b`, #574) → Parte T.
- **Respostas 5 e 6 da Emenda 1, pela recomendação — leitura declarada (§A6):** a `D-DONO-1311-RECOMENDACOES` cobre pergunta nascida depois (`decisoes.md`, entrada de 13/11). (5) Os meios de pagamento vindos da cobrança ficam para o `B-ASS-11c`, obrigatório antes de ligar a cobrança automática (`P-ASS-VISAO-CLIENTE-PAGAMENTO-FIXO`); (6) "Baixar nota fiscal" fica fora da tela até existir a rota do PDF (`P-ASS-NOTA-PDF-CLIENTE`); a ausência do botão estava no painel da maquete que o dono viu. O dono pode desfazer as duas numa linha.
- **Comando do bloco:** `agent-orchestration/codex/comandos/B-ASS-11-minha-assinatura.md`.

## REGISTRO-B-SAN3-17-CONFLITOS (2026-11-14) — os conflitos C1 a C3 do plano v2, já com a resposta do dono, e dois da F0 (§A2)

**Registro da F0 do `B-SAN3-17` (itens 18 e 52), feito pelo dev `dev-17-cl` (Claude Opus 5.5, nível menor, declarado; Claude, sem cruzamento, §C7 11(2), ordem do dono de 13/11).** Não cria decisão: transcreve as respostas que o dono já deu e registra o que a F0 achou. Lei do bloco: plano v2 (`planos/plano-B-SAN3-17-v2.md`, fora do repositório) + a abertura + a Emenda 1 da abertura + a Emenda 1.1, que prevalece. Diário: `erp-pausa-2026-10-03/revisoes/b-san3-17/dev-17-cl.md`.

**Fonte das respostas:** `D-DONO-1311-RECOMENDACOES` (13/11, 23:12 e 23:20 SP: *"minhas decisões vão todas nas recomendações"*; *"pode começar"*) e `D-DONO-1411-ACESSO-PESSOAL` (14/11, ~01:19 SP: *"posição sem dono em celular compartilhado, NAO EXISTE CELULAR COMPARTILHADO, O ACESSO EH PESSOAL E INTRANFERIVEL"*, que revoga a 6.4 (a)). As duas estão neste arquivo desde o #562; este registro só as cita.

1. **C1, a base legal da localização do celular.** Os itens 18 e 52, a telemetria e a tela usam **consentimento**; a D6 do Traccar usa base por finalidade (contrato, legítimo interesse) com aviso. **Resposta 6.1 = (a):** consentimento para o celular; a viatura (o rastreador, `source = traccar`) segue a D6. **Efeito:** os dois leitores ao vivo (o mapa do despacho e o detalhe da OS) deixam de mostrar posição enviada pelo app de quem não consente e continuam mostrando a viatura (Emenda 1 da abertura, 2.1 e 2.2).
2. **C2, o protótipo × o produto.** O protótipo prometia "só com OS ativa", "90 dias" e chaves por finalidade; o produto não faz nenhum dos três. **Resposta 6.3 = (a):** o texto da tela diz a verdade (a maquete retocada em 14/11, md5 `f221c6da88cc7316ee624dbf91431716`). A (b), coletar só com OS ativa, vira a pendência `P-LOCALIZACAO-COLETA-SO-COM-OS-ATIVA` (F7).
3. **C3, a ordem das decisões sem migração.** O servidor não guarda a hora da revogação. **Resposta 6.6 = (a):** o "não" vale sempre; um aceite cujo `decided_at` não é posterior ao `updated_at` de um perfil sem consentimento é `superseded`; os resíduos ficam escritos no contrato. Com a Emenda 1 (2.6) e a 1.1 (CR17R2E-01), o "não" do titular também vence o gestor: só o titular liga, o gestor desliga, e o não-titular nunca grava `true`. A (b), a coluna com a hora da decisão, vira o bloco proposto `B-LOC-DECISAO-COM-HORA` (F7).
4. **6.4 revogada (14/11):** não existe celular compartilhado. O item novo do portão que a abertura propunha (a posição sem dono no celular) e o bloco dele saem; nenhuma pendência é aberta, e nenhuma linha do portão nasce para a posição sem dono. O 67 de hoje é outro: o `B-APROVACOES-DURAVEIS`, pela `D-DONO-1311-RECOMENDACOES` (b), no #562. As tabelas locais `field_location_events` e `telemetry_events` só têm `tenant_id` (`app_database.dart:492` e `:529`); com o acesso pessoal e intransferível, isso é aceito e não vira pendência. O consentimento continua preso ao usuário, como defesa.
5. **C4 (F0), a catraca do #554 × o molde do `-db`.** O molde mais novo da lista curada do CI escreve o construtor do adaptador do Prisma no arquivo de teste; a abertura (E2.9) manda o `-db` deste bloco não escrever, para não crescer a catraca do #554 (aberto), que conta essa construção fora de `tests/helpers/`. **Saída da F0, declarada:** o cliente privilegiado mora em `tests/helpers/bsan317-db.ts`, e passa a usar a fábrica UTC do #554 quando ele entrar.
6. **C5 (F0), a linha citada pela Emenda 1.1.** A emenda manda trocar "a linha `:47` de `operator-profile.service.ts`"; em `d2737339` a chamada `resolveConsentTransition(current, nextConsent)` é a `:85`. O requisito é aplicado pelo conteúdo, na mesma chamada (resposta do orquestrador, 14/11: a 1.1 citou a linha de outro head).
7. **CR17R2-05 (2), o 409 `consent_subject_mismatch`: NÃO adotado** (orquestrador, 14/11), pela `D-DONO-1411-ACESSO-PESSOAL` e pela CR17R2E-01. O resíduo fica declarado em `P-17-CONSENT-SUBJECT-MISMATCH` (BAIXA). A CR17R2-05 (1), a ordem sem `await` no app, foi cumprida.
8. **`.github/workflows/ci.yml`**, PROIBIDO no mandato do dev, foi aberto pelo orquestrador (14/11) só para a linha comentada da suíte `-db` do bloco no `SUITES=` (a A1 da abertura, sob a `D-DONO-1311-RECOMENDACOES`): 4 linhas, só acréscimo.
9. **`B-LOC-DECISAO-COM-HORA` registrado como bloco proposto** (Emenda 1.1, CR17R2E-02), dono único das pendências da ordem das decisões, da prova do consentimento, da leitura do estado, do cadastro já marcado e da caixa da tela Profissionais. Não é item do portão; não tem plano ainda.

## D-DONO-1411-SO-PRA-FRENTE-E-DEMO (2026-11-14 14:24 SP) — a varredura dos caminhos locais fica só para frente, e o desenvolvimento pausa para a demonstração

- **Fato (decisão do dono):** às 14:24 SP de 14/11, respondendo à pergunta sobre o histórico da `D-DONO-1411-CAMINHOS-LOCAIS`, o dono disse: *"so pra frente agora, preciso que suba o sistema, preciso mostrar. pause o desenvolvimento"* (transcrição do orquestrador no registro fora do repositório, `REGISTRO-PENDENTE.md`, 14/11 14:24).
- **O que vale:**
  - a varredura dos caminhos locais fica **só para frente** (o `chore/repo-sem-caminho-local`, PR #572, mais o guarda `tests/repo-sem-caminho-local.test.ts`); o histórico da `main` **não** é reescrito;
  - o desenvolvimento pausou (P7) para a demonstração: os agentes Claude gravaram a `## PAUSA`, e o Codex 2 e o DeepSeek foram parados pelo orquestrador. A demonstração subiu às 14:32 SP (web, API e portal do dono, com `health` e `ready` em 200), a partir da `main` `eeac48a3`.
- **Corte:** o registro de 14/11 tarde (#570) parou às 14:03 e deixou esta resposta "para o próximo registro"; ela entra aqui. **Leitura do redator (`reg-1611-cl`), declarada (§A6):** o mandato deste registro começa às 14/11 21:08; as linhas de 14:24 a 20:43 da fonte, que nenhum PR levou, entram para não ficar buraco.

## D-PORTAO-ITEM-68-SESSAO-APP (2026-11-14 21:08 SP) — a sessão do app que não renova entra no portão como item 68

- **Fato (decisão do dono):** às 21:08 SP de 14/11, depois de ver a página "Decisões pendentes do dono" com 4 recomendações, o dono respondeu: *"aprovo suas recomendacoes"* (transcrição do orquestrador no registro fora do repositório, `REGISTRO-PENDENTE.md`, 14/11 21:08). Para o item 68 a recomendação era SIM. As outras três respostas da mesma fala já estão neste arquivo: `D-ASS11-MAQUETE-APROVADA` (PA-1) e `D-CI-DOCKER-ESPERA-E2E` (P2 do plano 42); a 4ª é a entrada seguinte.
- **O que vale:**
  - a `P-APP-SEM-RENOVACAO-DE-TOKEN` (ALTA) entra no portão como **item 68**, e o portão passa de 67 para 68 itens. O número estava livre desde que o antigo 68 (a posição sem dono em celular compartilhado) saiu pela `D-DONO-1411-ACESSO-PESSOAL`;
  - a causa, medida em 14/11 às 20:4x SP: os clientes de OS (`work_order_remote_api.dart:90`), do estoque do técnico, das opções de cadastro e do bootstrap (2 chamadas) usam `createExpenseHttpClient`, sem o `AuthRefreshInterceptor`;
  - o bloco é o `B-APP-SESSAO-RENOVA`, que também olha a `P-APP-401-FICA-SINCRONIZANDO` e a `P-APP-TELEMETRIA-422`.
- **Linha do portão:** `docs/revisoes/SAN3/PLANO_SAN3.md`, §4.1, item 68 (registro de 16/11).

## D-O6R-04B-RETIRADA (2026-11-14, confirmada pelo dono às 21:08 SP; registrada na F0 do B-O6R-04b em 2026-11-15; confirmação do dono registrada em 2026-11-16, #585) — o estoque fabricado sai do app e do servidor (item 31, `Ω6R-QUA-002`); "Nova Entrada", "Nova Saída" e a lista inventada saem do app

**Registro da F0 do `B-O6R-04b` (2026-11-15):**

- **Decisão do dono:** à P1 do plano do `B-O6R-04b`, a resposta (a): "Nova Entrada", "Nova Saída" e a lista inventada saem do app. Em 14/11 às 21:08 SP, depois de ver a página de decisões pendentes, o dono respondeu *"aprovo suas recomendacoes"*. Assim a (a) deixa de valer só pela regra das recomendações e passa a ter a confirmação explícita dele. As P2 (os três tipos em memória e a disponibilidade fabricada saem do servidor), a P3 (a porta "Meu estoque" vai para bloco próprio, com 3 opções de tela) e a P4 (quem só tem `inventory.manage` recebe 403 no lote do app) seguem pela recomendação (a), conforme a `D-DONO-1311-RECOMENDACOES`.
- **Por quê (fatos do plano):** nenhum cliente usa os três tipos nem a disponibilidade (app 0, web 0), e eles respondem com 3 itens inventados que somem no restart. As telas do app nunca enviaram nada: o replay só envia material. Elas também não estão no protótipo, e a matriz não dá esse movimento ao técnico.
- **Parte A — três textos do repositório pedem o caminho contrário (§A2, registrado antes do código):**
  1. a nota de `docs/revisoes/SAN3/PLANO_SAN3.md` (linha do item 31, `B-O6R-04b`): "troca o `Map` pelo Prisma só para `reserve`/`consume`/`shortage_report`";
  2. o critério da `P-MOBILE-ESTOQUE-REPLAY-SEM-ROTA`: "a ação do app tem tipo no servidor, o replay a envia, e o G3 do app aponta para a permissão dela";
  3. o critério da `P-MOBILE-ESTOQUE-SEM-ENTRADA-NA-NAVEGACAO`: "a tela Estoque tem entrada na navegação do app para quem passa no G2".
  Os três cedem a esta decisão. O critério da 2 passa a ser: "nenhuma tela do app enfileira ação de estoque sem rota; ação antiga aparece com saída; não há G3". A 3 fecha por remoção, porque a tela deixa de existir.
- **Parte B — quatro pendências em que o bloco muda o dono ou o critério escritos:**
  - `P-MOBILE-ESTOQUE-MODULO-SEMENTE`: **fecha por remoção**. O dono passa a ser o `B-O6R-04b`. O critério passa a ser: o módulo não existe, e o T-A8 (ii) roda sem a linha `inventory_repository.dart: 8`. É consequência direta da P1 (a).
  - `P-O6R-B04-CONSUMIDORES-503`: **não fecha; ganha um APPEND**. A parte do app, no envio de material, está feita. Faltam a web, a contagem e o registro dos dois códigos no contrato. O dono do que falta é designado pelo orquestrador (sugestão: `B-INV-CONTAGEM`); sem designação, o dono fica "a designar (inalterado)".
  - `P-MOBILE-SYNC-ESTOQUE-TIPOS`: **fecha no `B-O6R-04b`**, se o orquestrador designar o bloco como dono (recomendado pela Emenda 1), com o caso de contrato S6. O conjunto único passa a ser o material (`work_order_material.add` e `.remove`).
    Designação do orquestrador (17/11/2026, na pré-revisão do #582): o bloco dono é o B-O6R-04b; fechada por este PR (S6 verde; MS6 e MA3 vermelhas).
  - `P-MOBILE-CATALOGO-MODULOS-INERTE`: **não fecha; ganha um APPEND**. Depois do 04b, `/inventory` passa a ser a 3ª rota apontada pelo mapa que não existe (`bootstrap_repository.dart`). A parte "Estoque sem porta" vira a `P-MOBILE-MEU-ESTOQUE-SEM-PORTA`. A dependência do `Ω6R-QUA-002` está cumprida.
- **Parte C — duas pendências que só mudam de contagem** (APPEND na F5): a `P-MOBILE-DISCARDED-FUTURES` (4 das 16 linhas estão nas duas telas que saem) e a `P-ESTOQUE-DEFEITOS-16-10`, item 9 (resolvido pelo D1).
- **Re-varredura da F0 (R14, 15/11):** os padrões do M05 da Emenda 1, sobre a `origin/main` `80f5b4d9`, dão os mesmos 18 cabeçalhos de pendência. Nenhuma pendência nova cita o que o bloco remove.
- **Se o dono mudar a P1 para (b)** ("construir as telas de verdade"): a Parte A e as duas primeiras linhas da Parte B deixam de valer, e o bloco é replanejado.
- **Comando do bloco:** `agent-orchestration/codex/comandos/B-O6R-04b-mobile-inventory-sync.md`. Plano: `plano-B-O6R-04b.md` e as Emendas 1, 1.1 e 1.2, fora do repositório.

**Registro de 2026-11-16 (#585) — confirmação do dono (2026-11-14 21:08 SP):**

- **Fato (decisão do dono):** a mesma fala de 21:08 (*"aprovo suas recomendacoes"*) respondeu a P1 do plano do item 31 (`B-O6R-04b`) com a recomendação (a): "Nova Entrada", "Nova Saída" e a lista inventada saem do app. A resposta deixa de valer só pela `D-DONO-1311-RECOMENDACOES` e passa a ter a confirmação explícita do dono, que viu a recomendação na página.
- **O que vale:** a retirada (a); as P2, P3 e P4 do plano 31 seguem pela recomendação (a). A Emenda 1 do plano (14/11 13:34) estendeu a retirada à `P-MOBILE-SYNC-ESTOQUE-TIPOS` e à `P-MOBILE-CATALOGO-MODULOS-INERTE`.
- **Nota do redator:** o ID `D-O6R-04B-RETIRADA` é citado pelo plano 31 e pelas emendas, fora do repositório; na `main` de 16/11 ele não aparecia em `agent-orchestration` nem em `docs` (`git grep` = 0). Esta é a 1ª entrada com ele.

- **Acréscimo de 17/11:** os dois registros convivem; o do bloco detalha a retirada.

## D-DONO-1311-RECOMENDACOES · complemento: o "4.item60" e o "3.extra" (2026-11-13 ~23:12 SP)

Complementa a entrada de mesmo ID acima, com duas respostas da lista que a transcrição do orquestrador guardou e que o porteiro do #569 (R-1) e o do #567 (R-4) pediram no registro.

- **Fato:** na lista de 13/11 (transcrição do orquestrador no registro fora do repositório, `REGISTRO-PENDENTE.md`, 13/11 23:23): "**Cobrança:** […] 4.item60 fecha pronta e DESLIGADA, e ligar é ato do dono" e "**Custo e margem:** […] 3.extra separar as telas".
- **O que vale:**
  - **4.item60:** o item 60 do portão fecha com o canal pronto e DESLIGADO; ligar a cobrança é ato do dono. O item segue PARCIAL até o merge e a porteira do `B-ASS-08c3`; o #569 (`B-ASS-08c1b`) e o #579 (`B-ASS-08c1c`) não o fecham (`porteiro-569`, 15/11 02:57);
  - **3.extra:** a tela de custo e margem (`B-ASS-10b`, T5, #567) e a de Provedores ficam separadas; a de Provedores vai para o `B-ASS-10c`.

## D-ORQ-16B-RECIBO (2026-11-14 22:41 SP) — o recibo da fila do app em memória passa ao B-SAN3-16b

- **Fato (decisão do orquestrador, declarada §A6):** a `P-SYNC-OS-RECIBO-EM-MEMORIA` e a outra pendência que o #570 deu ao "`B-SAN3-16` pela Emenda 2" passam ao **`B-SAN3-16b`**. A Emenda 2 do 16 nunca foi escrita, e a pendência já previa o 16b.
- **O que vale:** o `B-SAN3-16` mantém o escopo (14 de 19 fatias feitas às 22:41; o PR #580 entregou as 19 em 15/11 21:23). O 16b é o recibo durável da fila do app: o reenvio depois de reiniciar a API não cria OS em dobro. O plano dele (Emenda 1.1, 40 testes e 25 mutações) está pronto e espera o 16 entrar.
- **Pergunta ao dono, aberta e que não bloqueia:** `P-DONO-16B-OPCAO` (em `pendencias.md`).

## D-ORQ-568-CONSENTIMENTO-SO-PELO-APP (2026-11-15 05:57 SP) — o consentimento para localização só se liga no app, pelo titular

- **Fato (decisão do orquestrador, declarada §A6; o dono pode reverter):** na crítica da Emenda 1.7 do #568, o E17-01 mostrou que o titular com `operator_profiles:update` desfazia a própria revogação pelo formulário web. O orquestrador decidiu: o consentimento para localização é dado pessoal; ele só se liga por ato explícito do titular, no app; o formulário web pode desligar, nunca ligar.
- **O que vale:** a Emenda 1.8 do `B-SAN3-17` (#568, na `main` em `80f5b4d9`); a regra está escrita em `docs/field-operator-location-map.md:112`. A J-568 (C3-05) pediu este registro.
- **Desdobramento, também do orquestrador (15/11 07:00):** a CRIAÇÃO de perfil com consentimento também passa a "só pelo app", num bloco próprio, o `B-SAN3-17-W`, porque muda a semeadura de 10 criações em 4 arquivos de teste de outros blocos. A pendência foi consolidada na `P-LOCALIZACAO-GESTOR-MARCA-CONSENTIMENTO` (J-568, C3-02).

## D-ORQ-568-E111 e D-ORQ-568-E111-PISO (2026-11-15 16:28 e 17:08 SP) — o prazo da trava do consentimento

- **D-ORQ-568-E111 (decisão do orquestrador, declarada §A6):** depois da leva A da J-568, o CI do `backend` ficou vermelho no guard 3 (`set_config` fora de `rls.ts`). O prazo da trava do consentimento passa a usar o `withTenantRlsBudget` (a saída (i) do dev), e entra 1 chave nova no `NOVAS` do T13, no molde da Emenda 1.10. Medido antes: 46/46 nos guardas, a mutação da entrada vermelha e o `-db` 24/24 três vezes. A emenda foi à crítica `crit-17-e111-cl`.
- **D-ORQ-568-E111-PISO:** a crítica deu APROVADO COM AJUSTES (E111-01, a âncora; E111-02, o prazo sem piso, com 2 mutações vivas; E111-03, o §3 sem medição). O E111-02 foi consertado na mesma leva, com um piso de 2,5 s no teste que nasceu nela, em vez de virar pendência.
- **Lição, para o molde do plano:** toda bateria de conserto roda o `npm test` INTEIRO; a do dev pulou o guard 3.

## D-ORQ-573-N2-UMA-CADEIRA-FORA (2026-11-15 09:00 SP) — a J-573 pede ao menos 1 cadeira fora do Claude, e não 2

- **Fato (decisão do orquestrador, declarada §A6):** a N2 da Emenda 1.1 §3 do `B-ASS-12`, escrita pelo orquestrador, pedia ≥ 2 cadeiras fora do Claude; passou a ≥ 1, porque o Codex 2 e o 3 estavam com a semana esgotada, o Argon sem cota e o DeepSeek sem saldo. Vale a regra do dono de 03/11, "cruzamento só com limite".
- **O que aconteceu:** a cadeira fora seria a C1 (o dinheiro), no Codex 1, depois da F9; ele ficou sem janela, e a C1 foi ao Claude pela regra "Cobrir NA HORA" (09/11). A J-573 rodou sem cadeira fora do Claude, e a ata declara (`J-573-b-ass-12`).

## D-ORQ-579-C2-01-LATENTE, D-ORQ-579-REFAZ-C2 e D-ORQ-579-PEND-BAIXA (2026-11-15 18:35 e 20:57 SP) — a triagem do grave da J-579

- **D-ORQ-579-C2-01-LATENTE (decisão do orquestrador, declarada §A6, sobre a auditoria de topo `topo-579-op`):** o C2-01 fica "não grave no objeto, defeito latente de desenho, conserto obrigatório nesta leva". A auditoria mediu que nenhum caminho alcançável grava `needs_review`, `failed` ou `none` na tabela (a adoção filtra o `unknown`); a premissa "a cobrança adotada com `unknown`" foi herdada do plano sem ser medida. A causa (C2-03, a regra "cobrança viva" em 7 literais) é real e vira alcançável no 08c1u e no 08c3. O desenho aceito é o (b): uma tabela-verdade única e exaustiva.
- **D-ORQ-579-REFAZ-C2:** só a C2 se refaz, com o mandato estreito do §3.5 do plano, porque o conserto muda a regra de dinheiro em 3 caminhos fora do achado (o 1º caso do §C7 10(4)). A C2 refeita (`j579-c2r-fechamento-cl`) APROVOU.
- **D-ORQ-579-PEND-BAIXA (20:57):** a `P-ASS08C-COBRANCA-DESCONHECIDA-SEM-SAIDA` vai a BAIXA, pela leitura do topo, aceita pelo orquestrador. O `pendencias.md` do #579 já cita este ID; a conferência `conf-579-cl` (CONF-01) pediu o registro aqui.
- **Lição, para o molde do plano:** premissa sobre "qual estado existe na tabela" se mede pelo censo de escritores antes de virar requisito.

## D-DONO-1511-COBRIR-CODEX (2026-11-15 20:14 SP) — não esperar o Codex voltar: o Claude cobre

- **Fato (decisão do dono):** às 20:14 SP de 15/11, o dono disse: *"não espere o codex retornar o limite. Avance, cubra o codex"* (transcrição do orquestrador no registro fora do repositório, `REGISTRO-PENDENTE.md`, 15/11 20:14).
- **O que vale:** o que esperava braço externo sem limite passa ao Claude na hora, com identidade nova e o cruzamento declarado como ausente (§C7 11(2)). Em 15/11: a F9 v12 do item 44 (`demo-exec-10b-cl`, que não escreveu o roteiro nem as emendas), o dev do `B-SAN3-16`, a verificação da Emenda 1 do 04b (item 31) e a atualização do #572. O despertador das 23:17 foi cancelado.
- **Relação com o que já existe:** reforça a regra "Cobrir NA HORA" de 09/11 (memória do orquestrador) e a `D-IAS-EXTERNAS-PRIMEIRO` (§C7 6); não muda o cruzamento quando há limite.

## D-ORQ-44-MOTOR-ACOMPANHA-PRODUTO (2026-11-15 20:24 SP) — o motor da demonstração cria o perfil e o consentimento pelas rotas do produto

- **Fato (decisão do orquestrador, declarada §A6):** a F9 v12 parou na semeadura (ET6: 422 `operator_profile_required`), porque o #568 passou a exigir o perfil de operador e o consentimento antes de gravar a posição, e o motor `scripts/demo-isolado/semear.mjs` não cria nenhum dos dois. A F9 NÃO se fixa numa ref antiga: o motor passa a criar o perfil e o consentimento pelas rotas do produto (o consentimento pelo app, `POST /mobile/location-consent`, como a técnica).
- **Bloco:** `B-SAN3-10b-SEED-CONSENT` (PR #581). A Emenda 1 do plano troca a régua da retomada pela TRILHA do perfil, fail-closed: só retoma com `operator_profile.created` e nada mais, para o motor nunca religar contra a decisão da técnica nem a do gestor.
- **Lição:** o bloco que muda uma pré-condição de escrita roda o motor da demonstração na bateria (a semente não está no CI).

## D-ORQ-APARAPP-LEITURAS e D-DONO-1511-TROCA-SENHA-SEGUE-ESCOLHA (2026-11-15 20:39 e 20:45 SP) — as aparências do app

- **Contexto, medido na `origin/main` `80f5b4d9`:** o app NÃO tem o seletor de aparência por usuário; o Perfil só tem o tema (Sistema, Claro, Escuro, Contraste). As 4 telas do app com 3 opções aprovadas (troca de senha, consentimento, atendimento do prestador, entrega do guincho) saíram só com a A (`P-APARENCIA-APP-SELETOR`). O plano do `B-APP-APARENCIA` tem 4 fatias em série: F1 (o seletor no Perfil e a localização), F2 (a entrega do guincho), F3 (o atendimento do prestador) e F4 (a troca de senha); F1 a F3 em revisão simples, a F4 em junta completa (autenticação).
- **D-ORQ-APARAPP-LEITURAS (decisão do orquestrador, declarada §A6):** as 6 leituras do planejador ficam aceitas.
- **D-DONO-1511-TROCA-SENHA-SEGUE-ESCOLHA (decisão do dono):** resposta do dono à P1 do plano, a opção (a): a troca de senha do app abre na aparência que a pessoa escolheu no Perfil daquele aparelho; sem escolha, abre na A. O diário registra a opção escolhida, não a frase literal. **Fato a declarar ao dono (crítica do plano, A3, 21:00):** a maquete (l.377) diz que, na web, a sessão restrita abre sempre na A, e a resposta (a) foi dada com a opção (b) rotulada "Igual ao web: sempre na A"; a resposta fica mantida, e o fato vai para a emenda e para o dono.

## D-DONO-1511-68-NAO-DESLOGAR (2026-11-15 21:21 SP; confirmada às 23:36) — o técnico não é deslogado quando a rede entrega fora de ordem

- **Fato (decisão do dono):** resposta do dono à P3 do plano do item 68 (`B-APP-SESSAO-RENOVA`): fica o comportamento da v3.3, e o técnico não é deslogado quando a rede entrega fora de ordem. O diário registra a escolha, não a frase literal.
- **O resíduo aceito, em linguagem de dono:** quem já intercepta o 1º envio dentro do tráfego criptografado recebe um token válido até a próxima renovação legítima. A v3.4 escreve esse resíduo e o prende com teste (VER68V33CL-01) e torna a emenda reproduzível na letra (VER68V33CL-02).
- **Correção, declarada (23:36):** a v3.4 mediu que a renovação legítima NÃO derruba a cópia na hora; o acesso dela dura até 15 min. O orquestrador tinha dito ao dono o contrário; corrigiu, perguntou de novo com o resíduo medido, e **o dono manteve a v3.3**. Lição: antes de pôr um risco na pergunta ao dono, medir o desfecho.

## REGISTRO-DECISOES-ORQ-1411-1511 (2026-11-14 21:08 a 2026-11-15 23:43 SP) — as decisões do orquestrador sem ID próprio, uma linha cada

Decisões declaradas pelo orquestrador (§A6) no diário fora do repositório; o dono pode reverter qualquer uma. Cada linha aponta onde o efeito ficou.

- **15/11 01:02 — `P-ASS12-PULO-SEM-AVISO`:** fecha com o teste novo da tela (o selo "Sem preço" com o detalhe), sem alerta próprio.
- **15/11 02:07 — dono da `P-PALETA-SEM-MAPA-DE-PERMISSAO`:** o B-ASS-11 Parte T; às 03:59 (REV576-02) passou a um bloco próprio de paleta e permissão, a abrir, porque o conserto fica em `command-palette/**`, fora do §7.1 da Parte T.
- **15/11 02:52 — passo 4.7 da F9 (E-AMB-4):** a leitura da tela de Saúde ("Sistema pronto") é decidida pelo orquestrador junto com a porteira, sobre as 2 leituras que o executor registra.
- **15/11 03:27 — `P-E2E-DESPACHOS-SEM-TECNICO`:** a cobertura do teste 5 do e2e, que só vê a lista vazia porque a semente não tem técnico, fica ratificada como pendência.
- **15/11 03:49 — VER567-1 do #567:** o não grave que sobra depois da conferência vira pendência com dono, e o bloco segue (§C7 10(4)).
- **15/11 05:35 — `B-SMOKE-LISTA`:** abre antes de qualquer bloco que acrescente teste ao smoke, porque a linha do `test:smoke` tinha 14 caracteres de margem no `cmd.exe` (PR #577, na `main` em `3601fa2f`).
- **15/11 06:53 — corpo do #571:** a seção "Números medidos" é atualizada no conserto ou no merge e não segura a junta.
- **15/11 07:00 — ordem de merge #575 → #577:** o #575 entra primeiro, porque é o item 42; o #577 absorve a `main` por união e mergeia sem nova revisão, só com a conferência do delta.
- **15/11 07:10 — CONF-575-1:** é artefato do mandato do orquestrador, não defeito.
- **15/11 08:34 — J-571, a G4 nova:** se acusar o `traccar-ingest.app.ts`, o dev PARA; às 08:47 (Emenda 1.7) a trava ganhou a lista FECHADA de exceções, e a aceitação genérica de "qualquer tratador de 4 argumentos" foi recusada por reconhecer a forma.
- **15/11 09:27 — #568:** NÃO há 5ª rodada de crítica (o corpo do `critico-adversarial` prevê no máximo 2; foram 4, cada uma com informação nova); o dev aplica as Emendas 1.6 a 1.9 e a conferência por execução re-roda as sondas das 3 críticas.
- **15/11 10:09 — plano 68, v3.3:** sem 3ª tentativa Claude depois de 2 identidades cortadas pelo filtro de segurança; a v3.3 foi ao Codex 1 (o plano com o Codex, a crítica com o Claude, §C7 11(1)). Problema registrado: `P-ORQ-FILTRO-SEGURANCA-PLANO-68`.
- **15/11 15:22 — J-568:** a `P-17-FILA-RESIDUAL` fica ACEITA como risco residual, com a junta (a Emenda 1.7 §3 dava a decisão à junta do 17).
## REGISTRO-B-SAN3-16 (2026-11-14) — K1 a K3 fechados, as respostas do dono aplicadas, a 12.1 respondida e a VER5-02 medida (§A2)

**Registro da F0 do `B-SAN3-16` (item 5 do portão), feito pelo dev `dev-16-cl` (Claude Opus 5.5, identidade nova e declarada, §C7 11(6)).** Não cria decisão: transcreve as respostas que o dono já deu e registra o que a F0 mediu. Lei do bloco, fora do repositório (`erp-pausa-2026-10-03/planos/`): `plano-B-SAN3-16.md` (com a Emenda 1 da crítica r1) → `plano-B-SAN3-16-abertura-emenda1.md` → `-emenda1.1.md` → `-emenda1.1.1.md`, a mais nova prevalece. Diário: `erp-pausa-2026-10-03/revisoes/b-san3-16/dev-16-cl.md`. Ref medida: `origin/main` `eeac48a3` (#564).

1. **K1, a fronteira do `PLANO_SAN3`.** A linha do bloco listava `work_order_repository.dart` (não é preciso: os produtores dos 2 tipos já gravam o que o servidor lê, e quem filtra é o codec) e não listava `work-order.service.ts`, `work-order.types.ts`, o censo do 07c, o coordenador, o arquivo novo das rotas, `sync_screen.dart`, a tela de atendimento, a suíte `-db` nem a linha do CI. **Fecha:** a fronteira passa a ser a lista de permitidos da Emenda 1.1 (§5, trava T1 a T4), gravada na linha do bloco (`PLANO_SAN3.md`, tabela da frente 4).
2. **K2, a dependência `SAN3-15`.** Era ordem da frente, não arquivo nem dado. **Fecha:** a dependência passa a ser por arquivo, medida por `git diff --name-only origin/main...<ramo>` em 14/11: o #564 (15b) já está na `main` (`eeac48a3`); o `B-SAN3-17` (ramo `feat/mobile-consentimento-gps-17`, `fff3990a`, sem PR) mexe em `auto_sync_coordinator.dart`, `work-order.service.ts`, `tests/fixtures/o6r07c-classificacao-vias.json`, `.github/workflows/ci.yml`, `bsan319b_acesso_nao_permitido_test.dart`, `decisoes.md` e `PLANO_SAN3.md`. **Ordem de merge:** 17 → **16** → 67 → 04b. A fatia do coordenador (F4b) espera o 17; o censo é regerado depois do último rebase.
3. **K3, "a aprovação existe no backend".** Existe, mas só na memória do servidor (`approval.service.ts`, `InMemoryApprovalRepository`). **Fecha pela P1 (A)** (`D-DONO-TODAS-RECOMENDACOES-1111` e `D-DONO-1311-RECOMENDACOES` (b)): o item 5 se cumpre com o pedido gravado de forma durável na linha do tempo da OS (`work_order_events`); a fila de Aprovações durável é o item 67 (`B-APROVACOES-DURAVEIS`).
4. **As 3 respostas do dono** (`D-DONO-TODAS-RECOMENDACOES-1111`, 11/11, "Sim, todas (Recomendado)"), aplicadas no plano:
   - **P1 = (A):** bloco próprio, item 67. `prisma/**`, `migrations/**` e `src/modules/work-orders/approval.*.ts` ficam proibidos no 16;
   - **P2 = (B):** o "não consegui iniciar" fica gravado na OS e avisa no sino quem atribuiu a OS por último (que não seja o próprio técnico); sem esse evento, fica só o registro;
   - **P3 = (A):** na tela de atendimento, "Solicitar aprovação" abre o pedido de aprovação (só para quem tem `work_orders:update`), e "Ag. aprovação" e "Exceção" saem dos botões de status. Fecha a `P-MOBILE-CODEC-FILA-STATUS-CRU` neste bloco.
5. **A 12.1 da Emenda 1 (a suíte `-db` do bloco na lista do CI) = (A),** como nova aplicação da `D-DONO-1311-RECOMENDACOES`, no molde da (a) do `B-SAN3-17`: a suíte `tests/bsan316-fila-os-db.test.ts` entra no `SUITES=` do job `backend-postgres` de `.github/workflows/ci.yml`, com o comentário de praxe ("Medida a lista inteira 3× nesta forma antes de entrar …"). Só acréscimo; nada mais muda no arquivo. A pendência alternativa (`P-SAN316-DB-FORA-DO-CI`) não nasce. As Q2 a Q7 do §12.2 da Emenda 1 valem pela recomendação.
6. **VER5-02 (Emenda 1.1.1, item 2), medida antes do código.** `src/modules/work-orders/approval.controller.ts` grava a auditoria da decisão (`approval.approved`/`approval.rejected`) com `resourceId: approval.entityId` (`:56-60` em `eeac48a3`); a recusa por segregação (`approval.self_decision_denied`) é gravada em `approval.service.ts` com `entityId: current.entityId`. Os dois arquivos estão no PROIBIDO do 16 (`src/modules/work-orders/approval.*.ts`, Emenda 1 §6) e fora da lista de permitidos (Emenda 1.1 §5). **Vale o 2º caso:** a correção (com OS, a decisão e a recusa também gravam `resourceId = work_order_id`, com a chave opaca nos metadados) vai para a seção 3 do plano do 67, como **item 11**. O orquestrador a repassa.
- **Cruzamento:** o dev é Claude; a pré-revisão é da outra casa quando houver crédito (§C7 11(1)), ou identidade Claude nova, com "sem cruzamento" declarado.
- **Gravado por:** `dev-16-cl` (Claude Opus 5.5, dev do bloco), em 14/11/2026.

## C-GUI-PLACA-NA-LISTA (registro de CONFLITO, §A2, 2026-11-17) — "nunca a placa inteira" (#534) × o prefixo da placa no desenho aprovado

- **Cabeçalho unificado (decisão do orquestrador, 17/11, depois da união do merge da `main` no ramo do B-GUI-D1):** os dois registros abaixo tinham o mesmo ID; ficam sob um cabeçalho só, em ordem cronológica.

### 2026-11-16 — o registro do plano do app guincho

- **Os dois lados:** o `B-SAN3-26` deixou a placa fora da lista de propósito, e o desenho aprovado pede a placa (com o fim escondido) no detalhe.
- **Estado:** o `B-GUI-D1` leva isso à junta completa.
- **Fonte:** Emenda 1 do plano do app guincho (`plano-APP-GUINCHO-emenda1.md`, fora do repositório), §8.

### 2026-11-17 — o registro do B-GUI-D1 (texto do §5 da emenda 1.1)

- **Lados:** o corpo do PR #534 (B-SAN3-26, merge `68a208ad`): "a lista leva só o modo do check-in e os 2 caracteres finais da placa; nunca a placa inteira nem `serviceDetails`"; × o desenho aprovado do detalhe (`os-detalhe.png`), que mostra `ABC-1D**`, levado à lista pelo B-GUI-D1 como `attendedVehicle.plateMasked`.
- **Fato medido:** com o B-GUI-D1, o item da lista traz o prefixo (`ABC1D**`) e o fim (`checkinPlateTail`), e a placa fica remontável no item. Nenhum campo a traz inteira. O fim nunca chega à tela (D3, D3c, D7).
- **Leitura do planejador (`plano-guid1-e1-cl`), declarada (§A6):** a minimização do #534 não protegia um segredo (o risco 3 do plano dele diz que o controle prova atenção, não sigilo). Os mesmos atores já leem a placa inteira no detalhe. A conferência é do servidor.
- **Crítica (`crit-guid1-e1-cl`):** aceita, com as condições "o fim nunca na tela" e este registro. Mandar só `ABC****` não compra segurança, só minimização.
- **Quem decide:** a junta completa do B-GUI-D1. A saída alternativa custa uma linha no auxiliar (o prefixo só com as 3 letras).
- **Registrado por:** `dev-guid1-cl`, no PR do B-GUI-D1 (texto do §5 da emenda 1.1, só acrescentado).

## D-DONO-1611-DEEPSEEK-FAZ-TUDO (2026-11-16 ~13:5x SP) — o DeepSeek faz tudo; só o visual fica com o Claude

- **Fato (decisão do dono):** resposta à pergunta sobre a regra de 13/11 ("DeepSeek fora de dinheiro e permissão"). Fala literal: *"Deepseek faz tudo, só o visual que só confio em ti que ele não faz"* (transcrição no registro fora do repositório, `REGISTRO-PENDENTE.md`, 16/11).
- **O que vale:** o DeepSeek pode ocupar qualquer papel, inclusive em bloco de dinheiro e de permissão: dev, crítica, cadeira, inspetor, revisão, conferência e porteiro. Revoga a recomendação 7.1 de 13/11. A conferência visual e as telas seguem só com o Claude (`D-DESIGN-SO-CLAUDE`). Continuam valendo o horário fora do pico e o cruzamento.
- **Relação:** o conflito `C-08C2-DEEPSEEK-DINHEIRO` (§7 do plano do 08c2) fica resolvido por esta decisão.

## D-DONO-1611-DECISAO-EM-ARTEFATO (2026-11-16 15:0x SP) — toda decisão pedida ao dono vai num artefato

- **Fato (decisão do dono):** fala literal: *"A partir de agora para minhas decisoes vc tem que montar um artefato, com imagens, geficos e tudo mais para melhorar meu entendimento como analise e recomendacao de cada ponto. documente e espalhe a noficia."* Veio junto de *"eu nao entendi a ultima saida"*.
- **A regra:** toda decisão pedida ao dono vem antes num artefato publicado, com um cartão por ponto: o que é, em linguagem de dono; um gráfico ou desenho; as opções, com prós e contras; o risco; a recomendação do orquestrador; e o que acontece se o dono não responder. Nenhuma sigla nem número de PR vai sem explicação.
- **No chat:** poucas linhas e o link.
- **Perguntas de planejadores e auditores:** chegam ao dono pelo artefato do orquestrador.
- **Regra no contrato:** este PR de registro leva a regra para o `CLAUDE.md` e para o `AGENTS.md` (espelho, `D-INTEROP-CLAUDE-CODEX`), como item novo da Parte A (`A8`), com o mesmo texto nos dois.

## D-DONO-1611-SUITES-REGRA-FIXA (2026-11-16 15:2x SP) — suíte `-db` nova entra no `SUITES=` sem pedir

- **Fato (decisão do dono):** resposta ao artefato "Decisões do Dono" (decisões A, B e C). Fala literal: *"pode ir nas recomendacoes, pode usar o deepseek do jeito que quiser, se quiser testatr antes, teste, valide, eu te dei ele para ser um braco, valide ele e use, ele ja esta com uma bela avaliacao sua, se quiser vade mais, se estiver suave, agilize... tenho pressa"*.
- **A, SIM:** as 6 linhas `SUITES=` do item 67 e a 1 do item 68 no job `backend-postgres` de `.github/workflows/ci.yml`.
- **B, SIM, como regra fixa:** toda suíte `-db` nova de um bloco entra no `SUITES=` sem pedir. Vale só para acréscimo no fim da lista, com o comentário de praxe e a medição 3×. Qualquer outra mudança em `.github/**` continua pedindo autorização. O revisor de cada PR confere que só entrou linha na lista.
- **C, mantida:** a tabela `operational_approvals` entra no `censored-tables.ts` pelo gerador (`E-67-CENSO`).
- **DeepSeek, uso livre:** o dono reforça a `D-DONO-1611-DEEPSEEK-FAZ-TUDO` e pede pressa.

## D-DONO-1611-APP-SO-GUINCHO (2026-11-16 18:46 SP) — o app de campo passa a ser só de guincho

- **Fato (decisão do dono, ditada por voz):** *"o app de campo está destonado da finalidade agora. Falha minha, esqueci de te informar. O app de campo vai ser voltado exclusivamente para guincho. Lá nos modelos aprovados, tem várias telas que eu aprovei para o modelo de guincho. Vamos focar, faça o seguinte, me mostre aqui as telas que você vai consegue achar lá nas telas aprovadas [...] Me mostra aqui que eu vou dizer a você quais são as telas."*
- **Efeito imediato (leitura do orquestrador, declarada):** a F3 do `B-APP-APARENCIA` (prestador) fica SUSPENSA e não começa; o que é só de prestador (atendimento, diagnóstico e peças, estoque do técnico, conclusão do prestador) entra em revisão de escopo; nada é apagado até o dono escolher as telas.
- **Próximo passo:** o artefato "Telas do App Guincho", com as 39 telas aprovadas do app (`screen-refs/mobile/`) e as referências de 3 aparências, para o dono escolher pelo número.

## D-DONO-1611-APP-GUINCHO-ESCOPO (2026-11-16 19:27 SP) — as telas do guincho e o estudo do GPS

- **Fato (decisão do dono, ditada por voz):** *"notícia boa. É o seguinte, a gente estava implementando as telas que eu queria mesmo no app de campo. O que acontece é que tem uma parte lá de checklist na web que o operador monta o checklist. Esse checklist vai chegar para o app de campo e, por exemplo, a vistoria de coleta só vai estar disponível se ele enviar. Aí vai estar disponível no app de campo. Evidências e foto, mesma coisa. A gente tem que preparar a tela para quando o servidor pedir esses dados, a gente ter esses dados. O resto vamos implementar todo o resto. E só lembrando que pode tirar os placeholders que não tem nada a ver com o app de campo para guincho. E outra coisa, me deu faça uma análise de como a gente implementa a navegação via GPS dentro do app. Eu quero fazer um estudo sobre isso. Pode estudar em Fable. Eu quero estudar sobre isso porque se não haver viabilidade, a gente vai excluir essa opção no app de campo."*
- **Leituras do orquestrador, declaradas (§A6):** as vistorias de coleta e de entrega e as evidências e fotos aparecem só quando o servidor as pede, conforme o checklist montado pelo operador na web; "todo o resto" são as telas aprovadas do guincho e as comuns que ainda não existem no app, menos o fluxo do prestador; saem os placeholders sem relação com o guincho, e o planejador lista cada um para o artefato; a F3 do `B-APP-APARENCIA` (prestador) fica CANCELADA, e a F4 (troca de senha) continua.
- **Estudo do GPS:** autorizado em Fable, com o resultado em artefato e a recomendação viável ou não viável.
- **Plano do app guincho:** `planejador-mestre` (topo).

## D-DONO-1611-PRESTADOR-E-GUINCHEIRO (2026-11-16 19:30 SP) — o prestador pode ser guincheiro sem contrato CLT

- **Fato (decisão do dono):** *"Calma, Claude. O prestador pode ser um guincheiro que não tem contrato CLT com o pátio."*
- **O que vale:** o prestador admite o guincheiro avulso, sem contrato CLT com o pátio; corrige o sentido de "prestador" da `D-DONO-1611-APP-SO-GUINCHO`.
- **Efeitos (leitura do orquestrador, declarada):** o app atende o guincheiro CLT e o guincheiro prestador; a F3 do `B-APP-APARENCIA` volta de CANCELADA para SUSPENSA, até o plano do app guincho dizer se ela fica (depois, a `D-DONO-1611-GUINCHO-P1-P8` a pôs de volta em ativa).

## D-DONO-1611-GPS-G1-G5 (2026-11-16 19:47 SP) — a navegação no app responde G1 a G5

- **Fato (decisão do dono, resposta ao artefato "Navegação GPS no App"):** *"G1, vou com você. Sigo sua recomendação. G2, sigo sua recomendação. G3, também, sigo sua recomendação. G4, sigo a recomendação. G5, também. Só quero que você me diga uma coisa, o Amazon Location é possível a gente implementar navegação com ele?"*
- **G1, SIM:** o botão "Ir para a coleta / Ir para a entrega" abre o app de mapa do celular pelo link genérico do Android; entra como bloco do app guincho, depois das telas aprovadas. Se surgir pacote novo, para e volta ao dono.
- **G2:** o aviso automático de chegada fica para depois do MVP; a chegada continua pelo "Cheguei ao local".
- **G3:** a rota de caminhão NÃO é obrigatória no MVP; é reavaliada na 2ª etapa.
- **G4, SIM às consultas sem contratar:** ao Google (veículo grande), à HERE (cotação Navigate) e o teste do motor de rota da Amazon; os textos vão ao dono ANTES de qualquer envio a empresa de fora.
- **G5:** as premissas de atendimentos por dia e de dias por mês ficam até o dono trazer o número real.
- **Pergunta nova:** dá para fazer navegação com o Amazon Location? A pesquisa foi lançada (`pesq-amazon-location`).

## D-DONO-1611-GUINCHO-P1-P8 (2026-11-16 20:05 SP) — as respostas P1 a P8 do plano do app guincho

- **Fato (decisão do dono, ditada por voz):** *"P1, o Hugo encher o só reboca ou também faz socorro no local? Reboque e socorro. P2, vai na recomendação. P3, na recomendação. P4, na recomendação. P5, na recomendação. Você acertou. P6, também na recomendação. A leitura da placa não estava nem previsto. Era para pegar isso aí, era para um prestador de serviço de outro tipo de serviço. Era para pegar número de série dos equipamentos e tal, mas isso aí fica fora entra depois. Isso aí fica fora. Isso não está nem previsto. P8, editar perfil, vai na recomendação."* Na transcrição por voz, "Hugo encher" é "o guincheiro".
- **P1 (b), reboque E socorro:** as 4 telas de socorro (diagnóstico, execução, peças do técnico e resumo) FICAM e ganham as aparências B e C; a F3 do `B-APP-APARENCIA` volta de suspensa para ativa.
- **P2 (a):** nada muda no app entre o guincheiro CLT e o prestador; a diferença fica no financeiro da web, e o campo de vínculo entra quando houver regra de dinheiro diferente.
- **P3 (a):** o operador escolhe a vistoria à mão, em cada OS.
- **P4 (a):** só as fotos pedidas.
- **P5 (a):** a tela Aprovações SAI do app; o gestor aprova na web.
- **P6 (a):** o chat fica para depois da 1ª onda, com plano próprio.
- **P7, FORA (não estava previsto):** a leitura por câmera era pensada para outro tipo de serviço (o número de série de equipamentos); sai do escopo e entra depois, como item futuro; a tela 3 (`ocr-placa`) sai do inventário do guincho.
- **P8 (a):** no "Editar perfil", só o telefone.
- **A seguir:** a Emenda 1 do plano do app guincho, com as respostas e a crítica do DeepSeek.

## D-DONO-1611-H-APROVADO-E-PADRAO (2026-11-16 20:20 SP) — o desenho aprovado vira a opção padrão de cada tela do app

- **Fato (decisão do dono):** *"siga"* (resposta ao artefato "App Contra o Aprovado").
- **A decisão H fica SIM:** o desenho aprovado do protótipo vira a opção padrão de cada tela do app, as outras 2 nascem em cima dele, e a fidelidade vem junto da 1ª onda. Ordem: detalhe da OS e check-in, depois sincronização e finanças, e por último o Início.

## D-DONO-1611-DS-TERMINA-NO-PICO (2026-11-16 20:28 SP) — a tarefa DeepSeek em voo termina mesmo no pico

- **Fato (decisão do dono):** *"para não deixar trabalho no meio, o DeepSeek que está fazendo o trabalho mais custoso, ele termina mesmo que passe do horário de pico. E você manda o relatório para mim, beleza?"*
- **O que vale:** a tarefa DeepSeek que já está em voo às 22h TERMINA, mesmo dentro do pico; a guarda `guarda-pico-tarefas.sh` foi parada nesta sessão. Lançamento NOVO de DeepSeek continua só fora do pico (`feedback-deepseek-fora-do-pico`). O relatório vai ao dono quando a tarefa acabar. Leitura declarada: para a tarefa terminar, o PC precisa ficar ligado até ela acabar.

## D-DONO-1711-RETOMADA-APROVA-TUDO (2026-11-17 09:2x SP) — o plano de retomada de 17/11 aprovado

- **Fato (decisão do dono):** *"aprovo tudo, siga, ligue o painel e vamos..."*
- **Efeito, ponto a ponto do artefato "Plano de Retomada 17/11":**
  1. o reinício pelo plano está autorizado;
  2. a recarga do DeepSeek é ato do dono, que aprovou; até o saldo subir, o orquestrador segue e declara a falta de cruzamento se ele acabar;
  3. as 3 maquetes do app guincho estão APROVADAS, as 3 opções de cada (detalhe da OS e check-in no app; vistorias da OS na web); pela `D-APARENCIA-POR-USUARIO`, as 3 viram aparências e vão para `screen-refs/` no bloco que as implementar;
  4. as perguntas P9 a P12, E e F seguem a recomendação: P9 o mínimo de fotos vale no app; P10 sem serviço de endereço para mapa agora; P11 a aba Mapa com aviso honesto; P12 tipo de veículo e janela fora agora; E só alertar; F (a): os 2 achados de organização (`P-APP-LOGIN-MULTI-ORG-SEM-ESCOLHA` e `P-APP-TROCA-ORG-NAO-TROCA`) entram no portão como itens 69 e 70 (de 68 para 70 itens), e os outros 2 achados do retrato do app viram pendência;
  5. a etapa 1 da AWS segue sendo ato do dono, até 18/11.

## C-GUI-PADRAO-DO-SELETOR (registro de CONFLITO, §A2, 2026-11-16) — o padrão do seletor de aparência do app

- **Os dois lados:** a decisão `D-APARENCIA-RESPOSTAS` (b) ("o padrão é a A") contra a decisão H (`D-DONO-1611-H-APROVADO-E-PADRAO`, "o padrão é o desenho aprovado"). Hoje o seletor abre toda tela na A (`core/appearance/app_appearance.dart:97-98`), e na Localização a A é "Cartões de hoje" e a B é "Como o protótipo"; com a H, o padrão da Localização passa a ser a B.
- **Estado:** RESOLVIDO pela H. O dono a confirmou em 16/11 às 20:20 (`D-DONO-1611-H-APROVADO-E-PADRAO`, *"siga"*), e o bloco `B-GUI-00` anda (PR #594).
- **Fonte:** Emenda 1 do plano do app guincho (`plano-APP-GUINCHO-emenda1.md`, fora do repositório), §3 e §8.

## C-GUI-G1-DEPOIS-DAS-TELAS (registro de CONFLITO, §A2, 2026-11-16) — o botão de rota do G1

- **Os dois lados:** o G1 pede o botão "depois das telas aprovadas", e os desenhos aprovados do detalhe e do check-in já trazem o botão de rota.
- **Estado:** resolvido na Emenda 1 do plano do app guincho — o lugar é desenhado na M-H, e o botão só aparece quando o `B-GUI-15` entrar.
- **Fonte:** Emenda 1 do plano do app guincho (`plano-APP-GUINCHO-emenda1.md`, fora do repositório), §8.

## D-GUI02-PRIMARIA-POR-ETAPA (registro de CONFLITO, §A2, 2026-11-17) — a primária é a coleta pela etapa, e o comentário da migração diz "a de menor `order_index`"

- **Os dois lados:** o comentário da migração `20260865000000` (l.67-71) diz "a de menor `order_index` é a PRIMÁRIA"; o código do `B-GUI-02` (Emenda 2, §1.2: `checklistRoleRank` no comparador, no espelho da criação e no `sort` do despacho) faz da coleta viva a primária, e o `API_CONTRACTS.md` (l.625) foi corrigido.
- **Estado:** vale o código novo e o `API_CONTRACTS.md`. A migração aplicada não se edita.
- **Fonte:** Emenda 2 do `B-GUI-02` (§1.2 e §5), `plano-B-GUI-02-emenda2.md`, fora do repositório; registrado no PR #596 pela Emenda 2.2 §4 (conserto da J-596, achado C3-01).
- **Gravado por:** `fix-596-cl` (Claude Opus 5.5, dev do conserto), em 17/11/2026.

## D-GUI02-CODIGOS-REAIS (registro de CONFLITO, §A2, 2026-11-17) — os códigos do ajuste de vistorias são os do código, não os do plano

- **Os dois lados:** o §4.2 do plano do app guincho previa 422 para "modelo não publicado" e "OS encerrada"; o código real é 400 `checklist_not_published` e 409 `work_order_terminal`.
- **Estado:** vale o código. O contrato da tela segue o mapa de recusas da Emenda 1 §2 (o W3 e o W4c do `B-GUI-02` os provam pelo servidor).
- **Fonte:** Emenda 1 do `B-GUI-02` (§2 e §8), `plano-B-GUI-02-emenda1.md`, fora do repositório; registrado no PR #596 pela Emenda 2.2 §4 (C3-01).
- **Gravado por:** `fix-596-cl` (Claude Opus 5.5, dev do conserto), em 17/11/2026.

## D-GUI02-SEM-SELO-ENVIADA (registro de CONFLITO, §A2, 2026-11-17) — o selo "enviada" por vistoria da maquete fica de fora

- **Os dois lados:** a maquete aprovada desenha o selo "enviada" por vistoria; o servidor não diz qual linha já virou execução.
- **Estado:** o selo fica de fora até a `P-GUI02-VISTORIA-ENVIADA-POR-LINHA`. A tela mostra só, no nível da OS, a faixa "já foi enviada".
- **Fonte:** Emenda 1 do `B-GUI-02` (§4 e §8), `plano-B-GUI-02-emenda1.md`, fora do repositório; registrado no PR #596 pela Emenda 2.2 §4 (C3-01).
- **Gravado por:** `fix-596-cl` (Claude Opus 5.5, dev do conserto), em 17/11/2026.

## D-DONO-1711-COBRIR-CODEX (2026-11-17 12:4x SP) — o Claude cobre o Codex nas verificações, sem cruzamento de casa

- **Fato (decisão do dono):** *"pode cobrir o codex"*.
- **Efeito:** com o Codex 1 sem limite até as 15:23, o Claude assumiu a crítica da Emenda 1 do B-GUI-D1 (`crit-guid1-e1-cl`, corpo `critico-adversarial`) e a pré-revisão da 4ª leva do 08c2 (`prerev-08c2-l4-cl`). Nas duas não há cruzamento de casa, e isso está declarado (§C7 11(2)): sem limite, qualquer modelo verifica.

## D-DONO-1711-CANAL-ARTEFATO (2026-11-17 15:2x SP) — o canal do artefato responde as perguntas do orquestrador

- **Fato (decisão do dono):** *"claude, consegue colocar um seletor nas perguntas e receber os comandos por la das respostas minhas?"* e depois *"publicar e documentar esse canal de comunicacao, ja respondido. recebeu?"*
- **O canal:** o artefato "ERP Estado Previsão" (versão 79) ganha a seção "4b · Responda aqui", com um seletor por decisão (a recomendação vem primeiro, com nota opcional) e um campo de comando livre.
- **Onde fica:** as respostas ficam no banco do próprio artefato, nas coleções `respostas` (o id do documento é o id da decisão) e `comandos`. Só o dono escreve; quem abre pelo link apenas vê.
- **Como o orquestrador usa:** lê as duas coleções em todo turno ativo, confirma cada resposta no chat e marca o comando executado como lido.
- **O que entra no contrato:** é o complemento da `D-DONO-1611-DECISAO-EM-ARTEFATO` (a decisão vai no artefato e a resposta volta por ele). A regra entra em `CLAUDE.md` e `AGENTS.md` pelo próximo PR de registro, com o mesmo texto nos dois.

## D-DONO-1711-ITEM-71 (2026-11-17 15:19 SP) — o técnico que lê OS alheias entra no portão como item 71

- **Fato (decisão do dono, resposta por seletor):** escolha "sim".
- **Efeito:** o técnico que lê OS alheias entra no portão como **item 71**. O dono do item é o bloco `B-WO-LEITURA-TECNICO`.

## D-DONO-1711-WO-LEITURA-5 (2026-11-17 15:19 SP) — valem as 5 recomendações do plano do B-WO-LEITURA-TECNICO

- **Fato (decisão do dono, resposta por seletor):** escolha "reco".
- **Efeito:** valem as 5 recomendações do plano: o 403 continua na escrita (o conflito `C-WO-LEITURA-404-ESCRITA-403` fica registrado); o ex-técnico perde a leitura; o despacho conta pelo alvo; a aprovação segue a OS; o painel mostra só as OS dele.

## D-DONO-1711-ITEM-72 (2026-11-17 15:20 SP) — o administrador da plataforma que mexe em dinheiro sem a permissão entra no portão como item 72

- **Fato (decisão do dono, resposta por seletor):** escolha "sim".
- **Efeito (premissa depois corrigida — ver `D-DONO-1711-ITEM-72-REVISTO`):** o administrador da plataforma que mexe em dinheiro sem a permissão entra no portão como **item 72** (`P-PLATAFORMA-PERMISSAO-IGNORADA`). O portão passa a ter 72 itens.
- **Nota §A2 (registrada, não consolidada em silêncio), do plano `plano-B-PLAT-PERMISSAO.md` §0:** a premissa levada ao dono, "a migração do B-ASS-04 concede `platform:billing:settle` SÓ ao `super_admin`, e o `platform_admin` executa as rotas `settle` sem a permissão", estava pela metade. O defeito do portão é real; mas o "só super_admin" das migrações é **falta de linha** do `platform_admin` em `roles` (pseudo-papel, fora do seed e do provisionamento), e não regra: o catálogo (`catalog.ts`, `super_admin: PERMISSION_CATALOG` e `platform_admin: PERMISSION_CATALOG`) e o `RBAC_MATRIX.md` (Billing `full` para o `platform_admin`) dão o catálogo inteiro aos dois papéis de plataforma. Por isso a decisão voltou ao dono, revista (abaixo).

## D-DONO-1711-AWS-ETAPA1 (2026-11-17 15:20 SP) — a etapa 1 da AWS é ato do dono até 18/11

- **Fato (decisão do dono, resposta por seletor):** escolha "ate18".
- **Efeito:** o dono faz a etapa 1 da AWS até 18/11.

## D-DONO-1711-RECARGA-DEEPSEEK (2026-11-17 15:20 SP) — sem recarga do DeepSeek agora

- **Fato (decisão do dono, resposta por seletor):** escolha "nao".
- **Efeito:** sem recarga agora. Se o saldo acabar, o Claude e o Codex cobrem, com a falta de cruzamento declarada.

## D-DONO-1711-ITEM-72-REVISTO (2026-11-17 16:50 SP) — o item 72 fica no portão mesmo com a premissa corrigida

- **Fato (decisão do dono, resposta por seletor):** escolha "manter".
- **Efeito:** mesmo com a premissa corrigida (não há escalada hoje; o defeito é a checagem que falha aberta e as chaves fora do catálogo), **o 72 fica no portão**. O portão vai a 72 itens. *(Mais tarde, em 22:00, o dono decide tirar o 72 do portão — ver `D-DONO-1711-72-FORA-DO-PORTAO`.)*
- **Identificador no canal do artefato:** `d72-rev` (resposta "manter"), o nome da pergunta que o dono respondeu no seletor; é o nome que o comando do bloco cita (fonte: a Emenda 2 §0 do plano do `B-PLAT-PERMISSAO`, fora do repositório).

## D-DONO-1711-72-P1 (2026-11-17 16:50 SP) — autorizada a migração das 6 chaves de permissão da plataforma

- **Fato (decisão do dono, resposta por seletor):** escolha "sim".
- **Efeito:** fica **autorizada a migração em `prisma/`** que cria as 6 chaves de permissão da plataforma, só para o `super_admin` (o bloco `B-PLAT-PERMISSAO`).
- **Identificador no canal do artefato:** `d72-p1` (resposta "sim"), o nome da pergunta que o dono respondeu no seletor; é o nome que o comando do bloco cita (fonte: a Emenda 2 §0 do plano do `B-PLAT-PERMISSAO`, fora do repositório).

## D-DONO-1711-72-P2 (2026-11-17 16:50 SP) — o settle não é segregado

- **Fato (decisão do dono, resposta por seletor):** escolha "nao".
- **Efeito:** o `settle` não é segregado; o catálogo e a matriz seguem como estão.
- **Identificador no canal do artefato:** `d72-p2` (resposta "nao"), o nome da pergunta que o dono respondeu no seletor; é o nome que o comando do bloco cita (fonte: a Emenda 2 §0 do plano do `B-PLAT-PERMISSAO`, fora do repositório).
- **Nota do registro (cruzamento; fonte: a Emenda 1 §11 e a Emenda 2 §9 do plano do `B-PLAT-PERMISSAO`, fora do repositório):** a crítica r1 do plano (`crit-plat-perm-cl`, Claude Opus) e a Emenda 1 (Claude Fable) saíram **sem cruzamento de casa**, porque o Codex estava sem limite e o dono mandou cobrir (*"pode cobrir o codex"*, 17/11), §C7 item 11(2). A crítica r2 (`crit-plat-perm-e1-cl`, Claude Opus) e a Emenda 2 (`plano-plat-perm-e2-fable`, Claude Fable, que voltou em 17/11 às 18h) também saíram **sem cruzamento**: o Codex estava sem cota nas 3 contas, e o filtro da OpenAI barrou essa classe de tema.

## D-DONO-1711-FABLE-VOLTA (2026-11-17 18:1x SP) — o topo volta a Fable

- **Fato (decisão do dono):** o dono trocou a sessão para Fable 5.1 e disse *"acelere com fable"*.
- **Efeito:** o topo (planos, emendas, auditorias de reprovação) volta a Fable (a sessão); o nível menor fica em Opus, com `model: opus` nos disparos, declarado.

## D-DONO-1711-AWS-ROTEIRO-CLOUDSHELL (2026-11-17 18:54 SP) — o roteiro da AWS, por linha de comando CloudShell, com DNS próprio

- **Fato (decisão do dono):** *"ja crie os passos para configuracao da aws, atencao com o dns que pretendo inserir o endereco proprio, ter o meu endereco de ip com o nome do meu site/sistema. elabore detalhado com explicacao e dividido por fase, criar o .md e um artefato"*; *"tudo tem que ser por linha de comando cloudshel e ser validado antes de ser escrito"*; *"se nao tiver aws cli, instale"*.
- **Feito:** a AWS CLI v1 foi instalada por `pip --user` (o MSI da v2 exige administrador e o UAC foi cancelado); o redator escreve `docs/infra/roteiro-aws-cloudshell.md` em PR próprio (#598), com cada comando validado por `help`, esqueleto e documentação oficial, sem chamada autenticada a conta nenhuma. O artefato é do orquestrador, a partir do `resumo.json`.

## D-DONO-1711-FABLE-SUSPENSO (2026-11-17 20:50 SP) — o uso do Fable fica suspenso

- **Fato (decisão do dono):** *"uso do fable suspenso"* (logo depois de trocar a sessão para Opus 5.5, `/model opus`).
- **Efeito:** a partir de agora nenhum agente roda em Fable; o topo (planos, emendas, auditorias de reprovação) roda em **Opus, declarado** como fallback do Fable (§C7.6-bis), com `model: "opus"` explícito em toda invocação (inclusive do `planejador-mestre`, cujo frontmatter diz `fable`; a substituição é do invocador e vai declarada no artefato).

## D-DONO-1711-AWS-TRACCAR-CLAMAV-JA (2026-11-17 21:39 SP) — o Traccar e o antivírus já entram

- **Fato (decisão do dono):** *"o traccar e antivirus ja entram"*.
- **Efeito (leitura do orquestrador, declarada):** no roteiro AWS (#598), o ClamAV (`B-AV-REAL`, código já na `main` pelo #477; item 27 fecha com o serviço respondendo no ambiente) e o Traccar (`B-TRC-01/02` já na `main`; `B-TRC-06` = implantação) deixam de ser "para depois" e entram como **Fase 3b (ClamAV)** e **Fase 3c (Traccar, RDS dedicado, ingestão privada)**. Continua valendo a regra do dono para o Traccar: nenhuma porta pública sem decisão, threat model e junta 5/5 (gate `G-TRC-NLB`). Se o dono quis dizer outra coisa, corrige-se numa linha.

## D-DONO-1711-TRACCAR-BANCO-E-PORTA (2026-11-17 21:44 SP) — banco próprio do Traccar e a porta aberta com os devidos cuidados

- **Fato (decisão do dono):** *"banco proprio traccar e porta aberta com os devidos cuidados"*.
- **D-AWS-12 = RDS dedicado** para o Traccar. **D-AWS-11 = abrir a porta de protocolo dos rastreadores (GT06/OsmAnd), com os devidos cuidados.**
- **Efeito (leitura do orquestrador, declarada):** "os devidos cuidados" são a regra do próprio dono para o Traccar e o gate `G-TRC-NLB` — a abertura entra no roteiro como subfase 3d com comandos completos e validados, mas com a trava escrita: só se executa depois do threat model do `G-TRC-NLB` e da junta de 5 (unanimidade), por ser porta pública em produção (§C7 item 1). Cuidados descritos: só as 2 portas de protocolo, nada da 8082 nem da ingestão; quarentena de dispositivo não mapeado; limite onde possível; VPC Flow Logs; alarme de pico; prova por comando de que só essas portas abrem.

## D-DONO-1711-72-FORA-DO-PORTAO (2026-11-17 22:00 SP) — o item 72 sai do portão e vira pendência ALTA

- **Fato (decisão do dono):** o dono colou a recomendação da correção do item 72 e escreveu *"fazer isso"*.
- **Efeito:** o item 72 sai do portão e vira **pendência ALTA depois dos bloqueantes** (`P-PLATAFORMA-PERMISSAO-IGNORADA`, dono `B-PLAT-PERMISSAO`); o plano + Emendas 1 e 2 ficam prontos, e a migração das 6 chaves continua autorizada para quando o bloco voltar. Substitui a resposta `d72-rev=manter` do canal do artefato. O portão passa de 62/72 para **62/71**.

## D-DONO-1711-PAINEL-COM-PERMISSAO-DO-SUPERIOR (2026-11-17 22:09 SP) — o painel da organização inteira só com a permissão dada por um superior

- **Fato (decisão do dono):** *"pode ate ver, com a permissao dada por algum superior. espero que a tela de usuario de suporte a isso"*.
- **Efeito (leitura do orquestrador, declarada):** por padrão NÃO (o painel só com as OS dele); a organização inteira só com permissão explícita concedida por um superior, e a tela de usuários tem de permitir conceder/retirar. Substitui a recomendação "por ator" da Emenda 2 §6 só para o painel. Medido às 22:1x: não existe permissão por usuário (só `Permission`/`RolePermission`/`UserRoleAssignment`) → a Emenda 3 decide o mecanismo.

## D-DONO-1711-PAINEL-Q1-Q3 (2026-11-17 22:58 SP) — as respostas Q1 a Q3 do painel por permissão do superior

- **Fato (decisão do dono):** *"1 e2 recomendacao, 3 o administrador da organização, e o gestor(por padrao, nao. mas ele poderar se dar o acesso)"*.
- **Q1 = papel adicional "Painel da organização"** concedido pela tela de usuários (sem tabela por pessoa). **Q2 = sim:** financeiro + técnico também fica escopado sem a concessão (visualizador e operação de campo seguem largos). **Q3 = o administrador da organização concede; o gestor, por padrão, NÃO — mas pode passar a conceder se lhe for dado esse acesso.**
- **Leitura do orquestrador, declarada (§A6):** "se dar o acesso" = se o administrador der ao gestor a capacidade de conceder (não o gestor dar a si mesmo); isso pede uma capacidade de "conceder o painel" separada de `users.manage`, do bloco de tela/usuários `B-USERS-CONCESSAO-PAINEL`. Se a leitura estiver errada, corrige-se numa linha.

## D-DONO-1711-GESTOR-CONCEDE (2026-11-17 23:00 SP) — o gestor também concede, inclusive a si

- **Fato (decisão do dono, que corrige a leitura do Q3 acima):** *"o gestor eh o dono, imagino que ele pode conceder ou tirar o acesso a qualquer pessoa da sua organizacao, inclusive a si proprio"*.
- **Efeito:** o gestor (`manager`) também concede e retira o "Painel da organização" a qualquer pessoa da organização dele, **inclusive a si mesmo**, como o administrador (`tenant_admin`); sempre só dentro da própria organização. Fica para o bloco de tela/usuários `B-USERS-CONCESSAO-PAINEL` (hoje só o `tenant_admin` tem `users.manage`: o bloco mede como dar ao gestor a capacidade de conceder SÓ esse papel, sem dar a gestão inteira de usuários — e se isso pedir chave nova de catálogo/migração, a pergunta vai ao dono). O servidor do 71 não muda por isto. Nota: o gestor já vê o painel inteiro pelo papel dele; conceder a si mesmo é inócuo, mas fica permitido.

## D-DONO-1811-71-MESMA-REGRA (2026-11-18 10:27 SP) — a "mesma regra" vale em todas as leituras, não só no painel

- **Fato (decisão do dono, resposta por seletor à pergunta D-WO-LEITURA-UNIAO-DE-PAPEIS):** **"Mesma regra"** — sem a permissão do superior, o técnico que também tem papel de suporte/estoque/financeiro vê só as OS e despachos dele em TUDO (lista, detalhe, painel).
- **Efeito:** fecha também o furo dos "Despachos ativos" (A1). Substitui o "por ator" da Emenda 2 para as uniões de papéis com técnico.

## D-DONO-1811-MIGRACAO-CONCEDE-PAINEL (2026-11-18 10:27 SP) — autorizada a migração da permissão nova de conceder o painel

- **Fato (decisão do dono):** o dono **autorizou** a migração de dados (`prisma/migrations`, só inclui a chave; nada apagado) da permissão nova "conceder a visão da organização", dada ao administrador e ao gestor, no bloco `B-USERS-CONCESSAO-PAINEL` (não no 71).

## D-DONO-1811-APP-ORG-Q1-Q4 (2026-11-18 10:29 SP) — as respostas Q1 a Q4 do plano B-APP-ORG (itens 69 e 70)

- **Fato (decisão do dono, respostas por seletor):** Q1 **avisa e deixa trocar** com ações pendentes (ficam na organização certa e saem quando ele volta); Q2 **dados já enviados ficam, separados** por organização e pessoa; Q3 **lista completa** de organizações no login, sem busca; Q4 **"Entrar em outra organização"** para a não vinculada (nada religado sozinho).
- **Efeito:** todas as recomendações do plano `B-APP-ORG` (itens 69 e 70) foram aceitas. *(A Q3 foi refeita em 18/11 10:46: com mais de 3 organizações, o servidor responde sem lista, de propósito, contra enumeração; a pergunta "Manter a segurança" — até 3 organizações o app mostra a lista e, com mais, pede o código — volta ao dono.)* *(Superada em 20/11 pela `D-DONO-2011-APP-ORG-ATIVA-NA-WEB`: o guincheiro não escolhe a organização no app. Ver `C-APP-ORG-69-70-SENTIDO-MUDOU`.)*

## D-DONO-1811-CLAUDE-UMA-TAREFA (2026-11-18 10:29 SP) — o Claude faz a orquestração e uma tarefa de cada vez até sexta

- **Fato (decisão do dono):** *"hoje vc so pode fazer uma tarefa e orquestracao, use o deepseek pro. suas demandas mais pesadas vao para sexta quando o limite eh renovado"*.
- **Efeito:** hoje (18/11) e até o limite do Claude renovar na sexta (20/11), o Claude faz a orquestração + UMA tarefa de cada vez (fica o `fix-587-r-cl`, o conserto da cobrança, o mais perto do merge); o resto vai para o **DeepSeek Pro** (uma tarefa por vez no braço; o Flash também pode, pela leitura do orquestrador, uma por vez); as demandas pesadas do Claude (Emenda 3.1 do 71, maquetes A/B/C das telas do 69/70, planos do topo, dev do 71) ficam para **sexta**. A PAUSA (P7) foi repassada à Emenda 3.1 (`plano-wo-leitura-e31-op`) e à crítica do 69/70 (`crit-app-org-cl`, que passa ao DeepSeek Pro).

## D-DONO-1811-AGY-LIBERADO (2026-11-18 10:42 SP) — o Antigravity liberado, Argon e Opus; o Gemini CLI disponível

- **Fato (decisão do dono):** *"o antigravity esta liberado, argon e oppus. o gemini cli esta disponivel tbm"*.
- **Efeito:** capacidade nova hoje: **Opus pelo Antigravity** (cota própria, fora do limite do Claude da sessão), **Argon** (pelo agy e pelo Gemini CLI com a chave paga; nível menor pela `D-GEMINI-ARGON-NIVEL-CODEX`, mas como revisor de PR só 2º revisor — `D-GEMINI-SEGUNDO-REVISOR`). **Leitura do orquestrador, declarada:** o Opus do agy é modelo Claude, então pode fazer o trabalho de topo (planos/emendas) e de dev; a conferência das 3 aparências continua só com o orquestrador.

## D-DONO-1811-PAINEL-OBRIGATORIO-60S (2026-11-18 10:46 SP) — o painel do ERP é obrigatório e a aquisição de limites é a cada 60 s

- **Fato (decisão do dono):** *"o painel do erp eh obrigatorio e aquisicao de limites sera 60 segundos, documente e espalhe a noticia"*.
- **Efeito:** o painel do ERP (`painel/painel-noite.ps1`) é obrigatório — fica sempre aberto enquanto houver trabalho — e a aquisição dos limites das IAs é a cada 60 s (antes: Codex 5 min, Antigravity 5 min, saldos 5 min, painel 2 min). Feito às 10:4x: `codex-uso-loop.sh`, `agy-uso-loop.ps1`, `saldos-loop.py` e `painel-noite.ps1` com o rodapé "obrigatório"; os 4 religados; `retomada.sh` passa a conferir os 3 medidores e o painel antes de tudo. **Risco declarado:** o `/usage` do Antigravity chama a CLI a cada minuto; se consumir cota do Flash, o orquestrador avisa. **Espalhar:** a memória foi feita; o contrato (`CLAUDE.md`/`AGENTS.md`, §C7 item 7 P8) fica para um PR curto de governança depois deste registro (o mandato deste registro já tinha saído, e ele não muda o contrato).

## Emenda 2.2 do B-GUI-02 (decisão do orquestrador, 2026-11-17 20:15) — a guarda de coleta vale para toda OS já enviada

- **O que decide:** escrita pelo orquestrador (Fable, topo) a partir do C1-01 da J-596 — a guarda `collection_after_dispatch` vale para toda OS já enviada, via a referência opcional nova `hasDispatchForWorkOrder` (irmã de `hasProvisionedChecklistRun`, fail-closed); T10/T10-db/T11, MX-G1, MP2; contrato l.658; a tela não muda. O PR passa a carregar as 8 pendências/decisões que a Emenda 1 §7.2 tirava dele (C3-01). Fonte (fora do repositório): `plano-B-GUI-02-emenda2.2.md`.

## Emenda 1.2 do B-GUI-D1 (decisão do orquestrador, 2026-11-17 20:18) — o D7a/D7b segue o percurso do FID1

- **O que decide:** medida na `main` `60c0704a` depois do conflito de sentido #595 × #597 — D7a com `checkin_confirm_dialog.dart`; D7b pelo percurso do FID1 (`checkin-start-route` → `checkin-arrived` → `plate-masked-hint`), nas 3 aparências; MD6 ancora em `_maskedHint()`; nada em `lib/`. Fonte (fora do repositório): `plano-B-GUI-D1-emenda1.2.md`.

## Emenda 7 do B-ASS-08c2 (decisão do orquestrador, 2026-11-17 22:54) — a triagem da J-587

- **O que decide:** C2-01 conserta agora (`backlogCategory`: nota `cancelled` sobre pago → `needs_review`, a categoria que já existe; a varredura não muda; o `/invoice` manual já reemite); C1-NG1 e o registro agora; C2-02 corrige o texto da pendência; C1-NG2/NM-X → N+1 em `P-08C2-CLOSE-POOL-PRESO` (dona 08c3), sem afrouxar asserção de dinheiro. Fonte (fora do repositório): `plano-B-ASS-08c2-emenda7.md`.

## E-67-CENSO (registro, §A2, 2026-11-17) — a linha a mais no censo de tabelas censuradas

- **O que é:** a `E-67-CENSO` (+1 linha em `src/modules/subscription-billing/metering/censored-tables.ts`) não é emenda do plano em arquivo; só existe no prompt e no diário do dev. Vai ao registro, como manda o porteiro-586 (R3). Fonte (fora do repositório): o prompt do dev do 67 e o diário do dev.

## D-WO-LEITURA-404-ESCRITA-403 (2026-11-17) — a leitura de OS alheia dá 404; a escrita segue 403

- **Fato (decisão do dono):** o plano `B-WO-LEITURA-TECNICO` §3.4 e as Emendas 1 e 2 (`erp-pausa-2026-10-03/planos/`, fora do repositório); a escolha do dono pelo canal do artefato (`D-DONO-1711-WO-LEITURA-5`, "reco", 17/11 15:19–15:20): valem as 5 recomendações.
- **O que vale:** para o papel de campo, a leitura por objeto de OS, vistoria, despacho ou aprovação que não é dele responde o MESMO status, `code` e `reason` do id inexistente; a escrita continua **403 `not_assigned_to_actor`**, porque o app depende dele, com a marca de ex-técnico, para virar um conflito que um superior decide (07c-b1, `isPreviouslyAssignedRefusal`).
- **Redação da Emenda 1 §5.1:** o oráculo de existência 403×404 da escrita **existe e foi medido** e não fecha neste bloco; os ids de OS alheia ainda saem por frota, orçamento, despesa, estoque e pela notificação de vistoria concluída. O que o bloco fecha são os canais de CONTEÚDO (18 rotas) e o canal de id da lista de despachos. Conflito: `C-WO-LEITURA-404-ESCRITA-403`; pendências `P-WO-ORACULO-403-404-ESCRITA`, `P-WO-LEITURA-ID-EM-FROTA`, `P-NOTIF-VISTORIA-CONCLUIDA-CAMPO`.

## D-WO-LEITURA-EX-TECNICO (2026-11-17) — o técnico que perdeu a OS perde a leitura dela

- **Fato (decisão do dono):** o plano `B-WO-LEITURA-TECNICO` §3.4 e as Emendas 1 e 2 (`erp-pausa-2026-10-03/planos/`, fora do repositório); a escolha do dono pelo canal do artefato (`D-DONO-1711-WO-LEITURA-5`, "reco", 17/11 15:19–15:20): valem as 5 recomendações.
- **O que vale:** depois do re-despacho, o ex-técnico recebe o 404 do inexistente na OS, na vistoria, no despacho antigo e na aprovação, e a OS sai das listas e do painel dele. O app trata a OS retida sem ler o servidor; a fila resolve pelo conflito do 07c-b1. **Exceção registrada:** o `PATCH …/status` do despacho antigo segue 200 pela regra do alvo e devolve o despacho inteiro (`P-DESPACHO-EX-TECNICO-MUTACAO`, `API_CONTRACTS.md` §3.6).

## D-WO-LEITURA-DESPACHO-ALVO (2026-11-17) — o despacho "dele" é o que o tem como alvo E cuja OS ainda é dele

- **Fato (decisão do dono):** o plano `B-WO-LEITURA-TECNICO` §3.4 e as Emendas 1 e 2 (`erp-pausa-2026-10-03/planos/`, fora do repositório); a escolha do dono pelo canal do artefato (`D-DONO-1711-WO-LEITURA-5`, "reco", 17/11 15:19–15:20): valem as 5 recomendações. A redação "alvo E OS atual" é da Emenda 1 §3.2.
- **O que vale:** para o papel de campo, o despacho é legível quando, e só quando, ele é o alvo (`operatorUserId === actor.userId`, a regra do 07c) E a OS do despacho ainda é dele (`getForRead` responde 2xx); senão, o 404 do inexistente (`FIELD_DISPATCH_NOT_FOUND:not_found`). Na lista, o filtro é imposto no servidor pela relação `work_order` (sem migração). A mutação do despacho não muda (`D-07c-DESPACHO-ALVO`).

## D-WO-LEITURA-APROVACAO-PELA-OS (2026-11-17) — a aprovação "dele" é a da OS que ele lê

- **Fato (decisão do dono):** o plano `B-WO-LEITURA-TECNICO` §3.4 e as Emendas 1 e 2 (`erp-pausa-2026-10-03/planos/`, fora do repositório); a escolha do dono pelo canal do artefato (`D-DONO-1711-WO-LEITURA-5`, "reco", 17/11 15:19–15:20): valem as 5 recomendações.
- **O que vale:** para o papel de campo, a aprovação é legível quando a OS dela passa pela porta de leitura; aprovação sem OS sai. A lista filtra no servidor (não pagina, então filtrar depois de ler não vaza contagem); sem a dependência de escopo na composição, 503 fail-closed.

## D-WO-LEITURA-PAINEL-ESCOPADO (2026-11-17) — o painel do técnico conta só as OS dele

- **Fato (decisão do dono):** o plano `B-WO-LEITURA-TECNICO` §3.4 e as Emendas 1 e 2 (`erp-pausa-2026-10-03/planos/`, fora do repositório); a escolha do dono pelo canal do artefato (`D-DONO-1711-WO-LEITURA-5`, "reco", 17/11 15:19–15:20): valem as 5 recomendações.
- **O que vale:** para o papel de campo (`RBAC_MATRIX.md:34`, Dashboard "scoped"), as contagens de OS, a lista crítica e os eventos recentes são só das OS dele, em memória e no Prisma; o cadastro (clientes, viaturas, equipes, serviços) fica igual.

## D-WO-LEITURA-UNIAO-DE-PAPEIS (2026-11-17, respondida pelo dono em 17/11 e 18/11) — união de papéis com o técnico de campo

- **Histórico da pergunta (Emendas 1 §8.3 e 2 §6.2):** inicialmente propunha escopo "por ator" para todas as uniões com `viewer`, `finance`, `inventory`, `auditor` e `support`.
- **Respondida pelo dono em 17/11 (painel, `D-DONO-1711-PAINEL-COM-PERMISSAO-DO-SUPERIOR`, `D-DONO-1711-PAINEL-Q1-Q3`, `D-DONO-1711-GESTOR-CONCEDE`) e em 18/11 ("Mesma regra" em toda leitura, `D-DONO-1811-71-MESMA-REGRA`, e "visão só com permissão", `D-DONO-1811-71-VISAO-SO-COM-PERMISSAO`):** suporte, estoque, financeiro, visualizador e auditor **não alargam** o técnico em nenhuma das 18 leituras (`nao_alarga` no `WORK_ORDER_READ_SCOPE`, Emendas 3.1 e 3.2); os papéis que alargam (`tenant_admin`, `manager`, `operator`, `field_dispatcher` e os de plataforma; amanhã também a "Visão da organização" do `B-USERS-CONCESSAO-PAINEL`) seguem "por ator". O mapa próprio do painel (`D-WO-LEITURA-PAINEL-CONCESSAO` da Emenda 3) foi substituído pela `D-WO-LEITURA-MESMA-REGRA`: ele não nasceu, e o painel segue o mesmo mapa e predicado de leitura de OS.

## D-WO-LEITURA-MESMA-REGRA (2026-11-18) — formalização da "Mesma regra" (Emenda 3.1 §1.2, ampliada pela Emenda 3.2 §1.2)

- **Falares do dono (verbatim):** 17/11 22:09 (`D-DONO-1711-PAINEL-COM-PERMISSAO-DO-SUPERIOR`): *"pode ate ver, com a permissao dada por algum superior. espero que a tela de usuario de suporte a isso"*; 17/11 22:58 (`D-DONO-1711-PAINEL-Q1-Q3`): *"1 e2 recomendacao, 3 o administrador da organização, e o gestor(por padrao, nao. mas ele poderar se dar o acesso)"*; 17/11 23:00 (`D-DONO-1711-GESTOR-CONCEDE`): *"o gestor eh o dono, imagino que ele pode conceder ou tirar o acesso a qualquer pessoa da sua organizacao, inclusive a si proprio"*; 18/11 10:27 (`D-DONO-1811-71-MESMA-REGRA`): **"Mesma regra"**; 18/11 10:27 (`D-DONO-1811-MIGRACAO-CONCEDE-PAINEL`): migração de dados autorizada no `B-USERS-CONCESSAO-PAINEL`.
- **Regra formalizada (Emenda 3.1 §1.2, itens 1–6):** (1) por padrão, quem tem papel de campo (`field_technician` ou `technician`) e acumula papel `nao_alarga` lê só as OS atribuídas a ele e os despachos dele nas 18 leituras do bloco (R1–R18); a OS alheia responde o mesmo que um id inexistente; (2) a organização inteira só com um papel `tenant_wide` (hoje: `tenant_admin`, `manager`, `operator`, `field_dispatcher`, `super_admin`, `platform_admin`; amanhã: "Visão da organização" do `B-USERS-CONCESSAO-PAINEL`); (3) o superior é o `tenant_admin` e o `manager`, inclusive a si próprio, só na própria organização (a concessão estreita do gestor entra no `B-USERS-CONCESSAO-PAINEL`, com os requisitos da Emenda 3.1 §4 e da Emenda 3.2 §8.4); (4) sozinhos, sem papel de campo, os papéis `nao_alarga` seguem lendo o que leem hoje (`L-SOZINHO`); (5) a escrita não muda (403); (6) fora de R1–R18, 0 vazamento de conteúdo de OS alheia nas chaves medidas; a série por dia (`GET /operations/work-orders-timeseries`) segue pré-existente em `P-RBAC-TECNICO-LEITURAS-FORA-DE-OS`.
- **Ampliada pela Emenda 3.2:** visualizador (`viewer`) e auditor (`auditor`) somados ao técnico também não alargam (`nao_alarga`); o despachante (`field_dispatcher`) segue `tenant_wide`, porque o módulo dele (Console Dispatcher) lê lista e detalhe de OS (R1, R2), painel (R18) e despachos (R13) da organização; a Auditoria (`GET /audit-events`) não passa pelo mapa e segue com o alcance do papel (`L-MODULO-PROPRIO`, `D-MODULO-PROPRIO`).

## D-DONO-1811-71-VISAO-SO-COM-PERMISSAO (2026-11-18 ~11:50 e 12:49 SP) — visualizador e auditor somados ao técnico deixam de alargar; módulos padrão da função (Emenda 3.2)

- **Fato (decisão do dono, resposta à Q-A da Emenda 3.1, verbatim):** *"continua podendo ver tudo, desde que seja dada a permissao para isso, nao havendo a permissa so ver os modulos padrao para funcao"*.
- **Fato (decisão do dono, resposta à Q-B da Emenda 3.2 por seletor, 18/11 12:49 SP):** **"Pendência para depois"** — a fronteira da vistoria (R10a–R12) para `field_dispatcher` + técnico vira a pendência `P-WO-LEITURA-DESPACHANTE-VISTORIA` (MÉDIA, dona `B-USERS-CONCESSAO-PAINEL`, logo depois do 71).
- **Leitura formalizada (Emenda 3.2 §1.2, itens 1–7):** (1) "ver tudo" nas 18 leituras só com a concessão (`tenant_wide`); `viewer` e `auditor` deixam de valer como concessão e passam a `nao_alarga`; (2) sem a concessão, cada papel vê os módulos padrão da função: técnico vê só as OS e despachos dele nas 18; `viewer` não tem módulo próprio nas 18; `auditor` mantém o módulo próprio de Auditoria (`GET /api/v1/audit-events`, `L-MODULO-PROPRIO`); `field_dispatcher` mantém `tenant_wide` porque o Console Dispatcher lê R1, R2, R13 e R18 da organização; (3) desvio declarado da leitura inicial do orquestrador (que restringia o despachante+técnico a R13–R15 e quebraria o Console Dispatcher em R1/R2/R18); (4) sozinhos, `viewer` e `auditor` seguem lendo a organização (`L-SOZINHO`); (5) escrita inalterada; (6) consequência declarada: até o `B-USERS-CONCESSAO-PAINEL`, não há concessão só de leitura (hoje todo papel `tenant_wide` também escreve); (7) leitura alternativa declarada e não adotada (dar o próprio papel `viewer`/`auditor` como se fosse a concessão).

## C-WO-LEITURA-404-ESCRITA-403 (registro de CONFLITO, §A2, 2026-11-17) — leitura 404 × escrita 403

- **Os dois lados:** o comentário do 07a (`work-order.service.ts`, "403, NÃO 404 … ele pode LÊ-LA") justificava o 403 da escrita com a leitura da organização inteira; o `B-WO-LEITURA-TECNICO` tira essa leitura do papel de campo (404 do inexistente). O oráculo de existência 403×404 da escrita existe e foi medido (Emenda 1 §5.1): `PATCH` na alheia = 403, no aleatório = 404.
- **Estado:** RESOLVIDO pela decisão do dono `D-WO-LEITURA-404-ESCRITA-403` (manter o 403 na escrita); o comentário foi reescrito só no texto; o oráculo fica em `P-WO-ORACULO-403-404-ESCRITA`.
- **Fonte:** o plano §3.4 e a Emenda 1 §5.1 (fora do repositório).

## D-DONO-1811-AZURE-TETO-180 (2026-11-18 21:20 SP) — braço do Azure com teto de gasto e contenção

- **Fato (decisão do dono, verbatim):** *"Vamos limitar em US$ 180. Pode arrochar."*
- **Efeito:** o recurso do Azure fica com teto operacional de US$ 180 no dia a dia da orquestração, com trava fail-closed antes de lançar tarefa quando o gasto acumulado + margem atingir o limite; o registro usa só "o recurso do Azure", "a conta 4" e "o crédito da conta" em artefato público.

## D-DONO-1811-CONTA-4-CODEX (2026-11-18 22:50 SP) — habilitar a conta 4 do Codex

- **Fato (decisão do dono, verbatim):** *"vamos habilitar a conta 04 do codex"*.
- **Efeito:** a conta 4 passa a existir como braço operacional separado (nível Sol), com medição própria no painel de braços e uso desacoplado das contas já saturadas.

## D-DONO-1811-TESTE-GEMINI-CLI (2026-11-18 22:06 SP) — validar o Gemini CLI para uso do dia

- **Fato (decisão do dono, verbatim):** *"teste o gemini cli"*.
- **Efeito:** o Gemini CLI fica validado para uso operacional do dia (incluindo Argon) e entra como braço auxiliar de revisão/cruzamento conforme as regras já vigentes.

## D-DONO-1911-MANHA-AZC-SOL-ARGON (2026-11-19 07:50 SP) — contenção do dia com AZC no Sol e apoio do Argon

- **Fato (decisão do dono, verbatim):** *"não precisa nem usar o GPT 5.4 mini [...] Use só o GPT 5.3 Codex, no nível Sol"*; *"Você vai usar a conta nova do Codex. Essa conta da Azure vai ficar na orquestração. Vamos na contenção hoje"*; *"não esquecer de usar o argon. Vamos usar a conta do Gemini CLI"*.
- **Efeito:** a orquestração do dia usa a conta nova AZC com GPT 5.3 Codex no nível Sol; o mini fica fora da rota do dia; Argon via Gemini CLI permanece obrigatório como braço de apoio no cruzamento.

## D-DONO-1911-AWS-AGENT-TOOLKIT (2026-11-19) — regras da AWS no contrato por PR

- **Fala do dono (verbatim):** "Configure o Agent Toolkit for AWS seguindo as instruções".
- **Escolhas do seletor (registradas):**
  - "Instalar sem restrição".
  - "No contrato, por PR".
  - Credencial AWS local no PC com perfil `erp-toolkit`, região `us-east-1`, sessão de 12 h renovável por 90 dias, acessível a agentes com acesso à máquina.
- **Efeito:** instalação e operação do Agent Toolkit for AWS ficam institucionalizadas; `CLAUDE.md` e `AGENTS.md` passam a carregar, em seção espelhada, as regras oficiais da AWS com precedência subordinada ao contrato canônico, e a execução segue o roteiro `docs/infra/roteiro-aws-cloudshell.md` quando houver divergência de método.
- **Risco declarado:** ampliar o acesso local à credencial reduz o isolamento operacional, aumenta superfície de uso indevido e exige disciplina estrita de trilha de auditoria, princípio do menor privilégio e controles de atos irreversíveis/com custo (incluindo junta em produção, §C7.1).

## D-DONO-1911-AWS-VIRGINIA (2026-11-19 08:30 SP) — AWS na Virgínia (`us-east-1`)

- **Fato (decisão do dono, verbatim):** *"a conta AWS aberta, cartão cadastrado e MFA ligada na conta raiz. Isso aí eu já tenho. Usuário por conta de administrador. A região de São Paulo não vai ser usada. A gente vai usar Virgínia."*
- **Efeito:** a operação da AWS fica ancorada em `us-east-1`; o roteiro troca `sa-east-1` por `us-east-1`, o custo da rodada passa a ser recalculado para a Virgínia e a trilha jurídica de transferência internacional (LGPD) fica obrigatória antes do 1º cliente real.

## D-DONO-1911-AWS-PERGUNTAS-PARA-COLEGA (2026-11-19 08:30 SP) — as perguntas da AWS viram artefato para encaminhamento

- **Fato (decisão do dono, verbatim parcial):** *"As perguntas que você está me fazendo [...] faça essas perguntas como se eu estivesse fazendo, para ele"*.
- **Efeito:** o artefato "ERP na AWS" v4 passa a carregar uma seção de perguntas prontas para encaminhamento a um colega, com 12 perguntas e sugestão de resposta por item; o registro público mantém só o fato, sem nome de pessoa.

## D-DONO-1911-AWS-RESPOSTAS-14 (2026-11-19) — as 14 respostas do seletor "ERP na AWS"

- **Fato:** as 14 respostas do seletor foram registradas de uma vez (12:06–12:13Z), com complemento da resposta 04 no chat.
- **Resposta do dono (14 itens):** 01 NAT por instância; 02 teto US$ 350; 03 sem IP fixo; 04 domínio nu fica com o site atual e o sistema em `app.`/`api.`; 05 Valkey sem TLS agora; 06 `PORTAL_TENANT_ID` provisório; 07 login sem organização ativado no go-live; 08 x86 agora; 09 domínio no registrador atual; 10 banco em 2 zonas (Multi-AZ) desde o início; 11 porta de rastreadores só com os devidos cuidados e gate; 12 banco próprio do Traccar; 13 `B-PLAT-PERMISSAO` antes da Fase 6; 14 Fase 6.9 com app de campo em celular real.
- **Efeito:** o roteiro da AWS consolida `us-east-1`, RDS Multi-AZ desde a fase de banco, passo de redirecionamento do site para o app novo no go-live, ativação do runbook de login sem organização, pré-requisito do `B-PLAT-PERMISSAO` antes da Fase 6 e ensaio obrigatório com aparelho real; a resposta 10 fica registrada como escolha diferente da recomendação original.

## D-DONO-1911-COBRANCA-POS-PORTAO (2026-11-19 11:15 SP) — cobrança real com prioridade após o portão

- **Fato (decisão do dono, verbatim):** *"isoso vem apos o portao, com prioridade, junto com o 72 se nao me engano, correto?"* e depois *"junto com o 72. a tarde vou configurar a aws"*.
- **Efeito:** o pacote prioritário pós-portão fica ordenado como: (1) `B-PLAT-PERMISSAO` (72) primeiro; (2) tela de operação da cobrança (restante do `B-ASS-10b`); (3) teste em sandbox dos provedores (`P-ASS-SANDBOX-REAL`), antes do ato de ligar no ambiente real.

## D-DONO-1911-08C3-ACELERACAO (2026-11-19 10:35 SP) — acelerar o 08c3 com split de dev e teto diário ajustado

- **Fato (decisão do dono, verbatim):** *"coloquei mais creditos no deepseek, quero que ele seja o dev do 08c3 [...] quero acelerar os trabalhos, na medida do possivel.. sua analise+minha autorizacao antes de seguir"*.
- **Efeito:** o 08c3 acelera com split de execução (DeepSeek Pro como dev da mão A, Azure na mão B), o teto do dia no Azure sobe para US$ 40 e a revisão principal do PR #605 fica com DeepSeek Flash (Argon como segundo revisor).

## C-08C3-Q1-PADRAO-SEM-RESPOSTA (registro de CONFLITO, §A2, 2026-11-19) — Q1 sem resposta no disparo do B-ASS-08c3

- **Os dois lados:** o plano do `B-ASS-08c3` pergunta ao dono se o estorno parcial do provedor ativa o `[EP-PARCIAL]` no fechamento (`Q1`); no disparo do dev, às 10:35 de 19/11, não havia resposta registrada no `REGISTRO-PENDENTE.md` para `08c3-q`.
- **Estado:** RESOLVIDO por padrão operacional do próprio plano/base do disparo: **Q1 = (a)** (não ativa o `[EP-PARCIAL]` neste ciclo). O bloco segue com o `EP0` obrigatório e a mutação `M-EP0`.
- **Rastreio do mesmo disparo:** no mesmo corte de 10:35, valem também os padrões **Q2 = (a)** e **Q3 = (a)** até decisão explícita do dono.
- **Atualização (2026-11-20, `fix-608b-cl`, conserto único do #608): RESOLVIDO (b) pelo dono.** A resposta já existia quando o dev do ramo B começou: artefato "ERP Estado Previsão", coleção `respostas`, documento `d08c3-q1`, `escolha: "b"`, gravado em 2026-11-19 15:18 SP — *"Seguir a regra do estorno manual: a nota fica, com aviso para o contador, até todo o dinheiro ser devolvido (recomendado)"*. Ela não chegou ao mandato do dev B (falha de orquestração, declarada na Emenda 2 do plano). Vale a (b), pelas Emendas 2, 2.1 e 2.2 do plano: a condição do `[INTX-03]` exige também `savedStatement.paidCents === 0` (`[EP-PARCIAL]`); enquanto sobra dinheiro pago, a nota fica e a trilha `subscription_statement.invoice_kept_partial_reversal` avisa o contador (allowlist fechada da §4.6, E2.2-3: `statementId`, `kind` = `invoice_kept`, `code`, `count` = o pago restante, `reason` = `q1_b_dono`); e o `InvoiceOutboxHandler.cancel` relê o demonstrativo sob a trava, no topo, antes de ir ao provedor fiscal, e encerra SKIPPED `statement_paid` (E2.1-1, E2.2-1, E2.2-2). O `EP0` e a `M-EP0` saem; entram EP1, EP2 e EP3 (`tests/ass-08c3-estorno-provedor-parcial-db.test.ts`, `-db` real) e M-EP1 a M-EP5. Q2 sem resposta: segue (a). Q3: respondida (a) em 19/11 15:19 SP; o código já a segue. O texto de "Estado" acima é o registro do disparo de 19/11 e fica como histórico.

## C-PLAT-TENANT-CORPO (2026-11-19, resolvido por leitura declarada)

- Contexto: no `B-ASS-08c3`, a rota de plataforma `POST /api/v1/platform/billing/outbox/:id/confirm-cancelled` recebe `tenantId` no corpo.
- Regra adotada: não há conflito com o §2.8. A autorização continua vindo do ator autenticado de plataforma (`requirePlatformPermission`). O `tenantId` do corpo é somente a chave de RLS (`withTenantRls*`) da organização-alvo.
- Guardas: ator de organização recebe `403 platform_permission_required`; linha fora do tenant informado responde `404 outbox_not_found`; a rota nunca resolve tenant por varredura global de linha.
- Fonte: emenda 1 do plano `B-ASS-08c3` (`R-PLAT-TENANT-CORPO`) e crítica `A-08C3-TENANT-CORPO-EXCECAO`.

## D-AWS-13 (2026-11-19) — o B-PLAT-PERMISSAO fica pronto antes da Fase 6 da AWS

- **Fato (decisão do dono):** o dono confirmou em 19/11 que "o 72 fica pronto antes da Fase 6 da AWS" (a fase que cria o 1º administrador da plataforma).
- **Efeito:** o `B-PLAT-PERMISSAO` deixa de ser item do portão (`D-DONO-1711-72-FORA-DO-PORTAO`), segue como pendência ALTA (`P-PLATAFORMA-PERMISSAO-IGNORADA`) e vira **pré-requisito obrigatório** da Fase 6 da AWS.
- **Trilha afetada:** `PLANO_SAN3.md` permanece com 71 itens; o gate do portão não muda; muda a ordem de execução na trilha AWS (Fase 6 só começa após o fechamento da pendência).

## D-DONO-2011-RITMO (2026-11-20 09:55 e 10:28 SP) — até 4 tarefas do Claude ao mesmo tempo, nenhum braço parado, e cobrir quem cai com nível alto

- **Fato (palavras do dono):** *"claude, vc eh minha maior ajuda. fazer ate 4 tarefas ao mesmo tempo e nao deixe seus bracos sem tarefa"*; *"vamos aproveitar seus limites renovados"*; *"como sempre, vc cobre quem cair"*; e, às 10:28, *"pode cobrir quem falha com nivel alto e ensine aos seus bracos a trabalhar corretamente"*.
- **Leitura do orquestrador, declarada (§A6):** são até 4 subagentes Claude, além da orquestração, e cada braço livre recebe tarefa. Antes de todo mandato, os lançadores entregam um caderno de lições dos braços, fora do repositório, com cada regra ligada ao erro real que a criou.
- **Também no dia:** às 16:10 SP, a ordem *"tenho pressa vamos focar no 60"* e *"forca total ate onde o pc aguentar"*. Efeito: a triagem da J-608 foi antecipada (ata `J-608-b-ass-08c3`).

## D-DONO-2011-ACESSO-POR-MODULO (2026-11-20 15:15 e 15:20 SP) — o mesmo mecanismo da Visão da organização, módulo por módulo

- **Pedido do dono (15:15):** *"eu queria esse mesmo mecanismo por modulo [...] qualquer papel vai ter as opcoes padrao para aquele papel ativadas, as outras todas desativadas"*.
- **Respostas do dono às 4 perguntas (15:20, no chat):** *"1 ja conserta; 2 ok; 2 ok ma o gestor do cliente ver tudu(ele eh o dono ou gerente do cliente), pode ate fazer as tarefas do financeiro numa eventualidade e com justificativa na hora da ativacao mas o financeiro nas atribuicoes dele eh o padrao; 4 ok"*.
- **Leitura do orquestrador, declarada (§A6):**
  - Q1: os acessos extras por módulo nascem já com os 2 níveis (ver e alterar).
  - Q2: o padrão do perfil não se desliga individualmente.
  - Q3: concedem o administrador e o gestor, e o gestor só o que ele tem. O gestor (dono ou gerente da organização) vê tudo por padrão e pode ativar o módulo financeiro (alterar) numa eventualidade, com justificativa obrigatória na ativação, registrada na auditoria. Leitura: ele pode ativar para si mesmo; a confirmar no plano. O financeiro continua sendo o padrão do perfil Financeiro.
  - Q4: o bloco atual (`B-USERS-CONCESSAO-PAINEL`) segue, e o bloco novo `B-USERS-ACESSO-POR-MODULO` generaliza o interruptor para todos os módulos.
- **Modelo do plano:** Fable, no topo. O dono: *"o fable esta disponivel pra demandas indicadas a ele, use-o com moderacao"*.

## D-DONO-2011-RESPOSTAS (2026-11-20 15:45 SP) — as 3 maquetes do dia aprovadas e as perguntas menores pela recomendação

- **Fato (palavras do dono, no chat):** *"1 esta ox, mas desde que so apareca a tela com varias organizacoes se tiver mais de uma cadastrada e com acesso, se tiver somente uma pula essa tela. 2 a visao ja pedi conserto e ja esta no padrao. 3 completo. 4 vou contigo. siga"*.
- **Leitura do orquestrador, declarada (§A6), casando a lista das 3 maquetes com o item 4:**
  1. As 3 opções das telas Entrar e Seleção de organização (`B-APP-ORG`) estão APROVADAS, com uma condição: a Seleção só aparece se a pessoa tem MAIS DE UMA organização cadastrada e com acesso. Com uma só, a tela é pulada. *(Superada em 20/11 pela `D-DONO-2011-APP-ORG-ATIVA-NA-WEB`; ver `C-APP-ORG-69-70-SENTIDO-MUDOU`.)*
  2. As 3 opções da Visão da organização estão APROVADAS. O mecanismo por módulo segue no `B-USERS-ACESSO-POR-MODULO`.
  3. As 3 opções da tela de operação da cobrança estão APROVADAS.
  4. Todas as perguntas menores seguem a recomendação:
     - Q3-bis = O1 (o código da organização);
     - `dusers-q1` = (a): não precisa entrar de novo;
     - `dusers-q2` = (a): a matriz diz que o Suporte vê o painel;
     - `dusers-q3` = (a): as 3 aparências da tela inteira num bloco próprio;
     - `dmod-q1` = (a): ver primeiro; *(substituída em 20/11 ~22:55 por (b), ver e alterar de uma vez, confirmada pela `D-DONO-2111-RESPOSTAS-13` item 3)*
     - `dmod-q2` = (a): o gestor liga para si com motivo, e tudo fica registrado. Soma-se a pendência do bloco que avisa ou impede a mesma pessoa nas duas etapas;
     - `dmod-q3` = (a): fica ligado até desligar;
     - `dmod-q4` = (a): a migração da chave "conceder acesso por módulo" está AUTORIZADA.
- A AWS segue com o dono.

## C-APP-ORG-Q3-REFEITA (registro de CONFLITO, §A2, 2026-11-20) — a Q3 do B-APP-ORG: "lista completa" × "refeita ao dono"

- **Os dois lados:** o mandato da Emenda 1 do plano `B-APP-ORG` dizia que a Q3 era "lista completa no login, sem busca" (`D-DONO-1811-APP-ORG-Q1-Q4`). O registro do orquestrador dizia que, às 10:46 de 18/11, ela foi refeita ao dono como "Manter a segurança" (até 3 organizações, a lista; com mais, pede o código).
- **O que a emenda fez:** não escolheu lado. Aplicou o padrão "sem resposta" do plano: um texto que diz a verdade, sem mudar o servidor. Levou ao dono o fato medido (o servidor não lista acima de 3) como Q3-bis.
- **Estado:** RESOLVIDO pela `D-DONO-2011-RESPOSTAS`, item 4: Q3-bis = O1, o código da organização, num bloco próprio depois do `B-APP-ORG`, com junta completa (autenticação). Ligar o item 4 à Q3-bis é leitura do orquestrador, declarada.

## D-08C3-EMENDA3 (2026-11-20 ~16:24 SP) — os 3 arquivos fora do PERMITIDO do B-ASS-08c3 ficam autorizados

- **Fato:** a Emenda 3 do plano do `B-ASS-08c3`, escrita pelo orquestrador na triagem antecipada da J-608, autoriza os 3 arquivos que a C3 achou fora do PERMITIDO (C3-608-01 a 03). Triagem do §C7 item 10(3): não grave e simples, resolvido por emenda, sem reverter código necessário.
  - `statements/statement.prisma-runtime.ts`: o `saveCredit` grava `amount` (+2 linhas, do conserto do B2-1). Sem a linha, o `CR-PARCIAL-db` falha.
  - `providers/provider-config.enable-state.typecheck.ts` (novo): é o teste de tipo do EN6t, que só vive em `src/`.
  - `tests/ass-08-outbox.test.ts` (+72 −1): regressão extra. A única linha removida é um `import` trocado; nenhuma asserção sai.
- **Efeito:** o PERMITIDO do plano (§8) passa a incluir os 3 caminhos.
- **Limite declarado:** a autorização veio depois do código (a C3 anotou isso como nota). Ata `J-608-b-ass-08c3`.

## D-USERS-CONCESSAO-EMENDA3 (2026-11-20 ~21:05 SP) — o guarda da matriz entra no PERMITIDO do B-USERS-CONCESSAO-PAINEL

- **Fato:** a verificação `verif-usrcon-fim-cx` (Codex 2, Sol) deu NÃO CONFERIDO só por escopo: `tests/san3-04a-matriz-x-catalogo-guard.test.ts` (+4 −3), sem achado de comportamento e com CI verde.
- **Por quê:** a Q2 = (a) do dono (`D-DONO-2011-RESPOSTAS`) muda a célula l.34 × support da matriz de qualificada para `read`, e o próprio guarda manda remover a entrada morta. A Emenda 3 do plano autoriza o arquivo como efeito mecânico necessário da Q2. Triagem: não grave e simples. Nada foi afrouxado, e o vermelho-controle (a matriz antiga com o guarda novo) dá `not ok 4 - [B]`.
- **Efeito no registro:** a `P-SAN3-04A-SUPPORT-SEM-POLITICA` segue aberta, sem a célula l.34, que sai no merge do PR #614.
- **Divergência registrada (§A2) no apenso da pendência:** a emenda diz que ficam "as outras 2 (l.33 e l.43)", mas o guarda do ramo mantém 6 entradas com essa pendência.

## D-DONO-2011-COMISSAO-FABLE (2026-11-20 ~20:10 SP) — o plano do motor de comissão abre no Fable

- **Fato (palavras do dono):** perguntado se o plano do cálculo de comissão podia abrir no Fable, respondeu *"pode ir de fable"*. É o motor que nunca existiu, da pendência `P-COMISSAO-MOTOR-E-POLITICA`.
- **Efeito:** o plano `B-COMISSAO-MOTOR` foi escrito por `plan-comissao-fable` (planejador-mestre, Fable, topo), fora do repositório. É bloco de dinheiro, com junta completa. As perguntas de regra vão ao dono com recomendação.

## D-DONO-2011-COMISSAO-TELAS (2026-11-20 ~20:15 SP) — o guincheiro vê a própria comissão no app; a web tem uma página de comissões com BI

- **Fato (palavras do dono):** *"a comissão do guincheiro, ele vai poder ver a dele próprio no app de campo. E ... na web, os operador, o administrador, quem tiver acesso, vai ver as comissões dele numa página própria de comissões, naquele mesmo estilo. Uma lista com todos uns gráficos para ficar bonito. Você sabe que eu gosto de BI no negócio. Clicando na linha lá correspondente ao guincheiro, abre lá uns detalhezinhos, as comissões dele, o que é que tem para receber, quanto foi pago no mês e tal, e tem um botão lá para ver o histórico mais completo."*
- **Leitura do orquestrador, declarada (§A6):** o app mostra só as comissões da própria pessoa. A web ganha uma página de comissões no padrão `D-PADRAO-BLOCOS-CLICAVEIS`, com gráficos de BI: blocos clicáveis e linha que abre o detalhe do guincheiro (comissões, a receber, pago no mês e o botão "histórico completo"). Quem vê sai da `RBAC_MATRIX.md`. A página tem 3 opções (`D-TELAS-TRES-OPCOES`).

## D-DONO-2011-COMISSAO-A-E-B (2026-11-20 ~20:20 SP) — a comissão do guincheiro se define no cadastro do usuário e no módulo de Comissões

- **Fato (palavras do dono):** *"Na hora de cadastrar o usuário como guicheiro, vai se poder definir o valor da comissão dele. Ou, na aba, no módulo lá de comissões,"* e, em seguida, *"a comissão do guicheiro vai poder ser definida no cenário A e no cenário B."*
- O cenário A é o cadastro do usuário (perfil de guincheiro ou técnico de campo); o B é o módulo de Comissões.
- **Leitura do orquestrador, declarada (§A6):** é um dado só, a regra individual, editável pelas duas telas com a mesma permissão, a mesma validação, auditoria com justificativa e histórico. Mudar a regra não reescreve o que já foi calculado.

## D-DONO-2011-COMISSAO-PADRAO-ZERO (2026-11-20 ~20:22 SP) — a comissão nasce zero, em percentual ou valor fixo

- **Fato (palavras do dono):** *"Com relação ao percentual ou valor fixo, isso a priori vai ser definido como zero, mas vai ter como se alterar ou no cadastro de novos usuários ou no módulo de comissões."*
- **Leitura do orquestrador, declarada (§A6):** a regra nasce zero para todo guincheiro. O sistema aceita percentual e valor fixo, escolhidos por pessoa, editáveis no cadastro e no módulo de Comissões (`D-DONO-2011-COMISSAO-A-E-B`).

## D-DONO-2011-COMISSAO-P1-P4 (2026-11-20 ~20:40 SP) — as respostas às 4 perguntas do plano B-COMISSAO-MOTOR

- **Fato (palavras do dono):** *"1 ok; 2 antes de pagar, o sistema recalcula sozinho. Depois de paga, vira saldo a ser resarcido no proximo pagamento ou na falta de pagamento o financeiro decide.; 3 manter as permissões de hoje e acrescentar que ninguém define a própria comissão. exceto o gestor que mexe em tudo; 4 o valor total da OS (bruto a receber)"*.
- **Como entram** (registro do orquestrador e §E1.1 da Emenda 1 do plano):
  - P1 = (b): a comissão vira "a receber" quando a OS concluída é validada.
  - P2: antes de pagar, o sistema recalcula sozinho. Depois de paga, a diferença vira saldo compensado no próximo pagamento; sem próximo pagamento, o financeiro decide. Muda o desenho, pela Emenda 1.
  - P3: ficam as permissões de hoje, e ninguém define a própria comissão, exceto o gestor, que mexe em tudo. Muda a trava, pela Emenda 1.
  - P4: a base é o valor total da OS (bruto a receber).
- **Leituras do planejador, declaradas (§A6, Emenda 1 §E1.1 e §E1.6):**
  - A diferença para mais também vai como crédito no próximo pagamento.
  - "Próximo pagamento" é a próxima liquidação que tenha comissão daquele guincheiro.
  - "O financeiro decide" são três atos com justificativa: cobrar ou quitar agora, ou baixar.
  - A exceção da trava vale para `manager` e também para `tenant_admin`, `super_admin` e `platform_admin` ("quem pode o mais pode o menos"). Se o dono quiser só o gestor, é uma linha.

## D-DONO-2011-COMISSAO-SALDO-NEGATIVO (2026-11-20 ~21:12 SP) — o saldo do guincheiro pode ficar negativo; o pagamento nunca é negativo

- **Fato (palavras do dono):** *"Eu penso o seguinte: se o guicheiro ficou devendo, o saldo dele na conta é zero, pode ficar negativo sim. Ele vai ficar devendo a casa."*
- **Leitura do orquestrador, declarada (§A6):** o pagamento do mês não sai negativo, ou seja, não se tira dinheiro do guincheiro no pagamento. O que não cabe fica como saldo negativo visível na conta dele (ele deve à casa), e a próxima comissão abate esse saldo. Sem próximo pagamento, o financeiro decide.
- **Como entra:** Emenda 1.1 do plano `B-COMISSAO-MOTOR`.
  - O saldo negativo não tem piso nem prazo, e é abatido do mais antigo ao mais novo.
  - A dívida não abatida aparece no módulo de Comissões e no app, não no extrato do profissional. A Emenda 1.1 previa abrir `P-COMISSAO-SALDO-NO-EXTRATO` (BAIXA) para levá-la ao extrato. A Emenda 1.3 dispensa essa pendência, pela `D-DONO-2011-COMISSAO-DIVIDA-NO-EXTRATO`, e ela não abre.

## D-DONO-2011-COMISSAO-SALDO-SO-SINAL (2026-11-20 ~21:30 SP) — o saldo negativo aparece só com o sinal, sem "deve à casa"

- **Fato (palavras do dono):** *"nao precisa mostrar "o app mostra "Saldo: −R$ X · deve à casa" o deve a cesa, so o sinal de negativo."*
- **Efeito:** o saldo negativo aparece só com o sinal (por exemplo, "Saldo: −R$ 50,00"), sem o texto "deve à casa", no app e na web. Vale para a Emenda 1.1 do `B-COMISSAO-MOTOR`, para o `B-COMISSAO-WEB` e para o `B-GUI-07`. Na liquidação, o texto fica "A pagar agora: R$ 0,00 · saldo −R$ X".
- **Como entra:** Emenda 1.2 do plano, escrita pelo orquestrador. Ela muda só o texto das telas; servidor, contas e testes de dinheiro não mudam. O `state` técnico que o servidor devolve (ex.: `owes`) nunca aparece na tela (§3).
- **Leitura do orquestrador, declarada (§A6):** o indicador web "Devem à casa" também perde o texto e passa a algo como "Saldo negativo" (quantos guincheiros e a soma). O rótulo final se confirma na maquete das 3 opções.

## D-DONO-2011-COMISSAO-DIVIDA-NO-EXTRATO (2026-11-20 ~21:35 SP) — a dívida só vai ao extrato quando é consolidada, já como desconto; a exceção é a baixa da dívida perdida

- **Fato (palavras do dono):** *"Sobre a dívida que ainda não abatida, aparece no modo de comissões e no app. Mas não no extrato profissional. Vamos partir da premissa que o módulo comissões, que alimenta o extrato do profissional, e essa dívida, essa pendência, não está consolidada ainda no módulo comissões. Quando tiver consolidada, vai para o extrato profissional, mas já reduzindo o valor que ele teria que receber corretamente. Salvo quando o administrativo validar essa dívida e falar que o guicheiro deixou de trabalhar no pátio e não se tem mais contato com ele."*
- **Efeito (Emenda 1.3 do plano `B-COMISSAO-MOTOR`):**
  - O desenho da Emenda 1.1 fica confirmado. A dívida em aberto vive no módulo de Comissões e aparece no app; vai ao extrato do profissional só quando é consolidada num pagamento, já como desconto no valor a receber.
  - A `P-COMISSAO-SALDO-NO-EXTRATO` **não abre**.
  - A exceção é a baixa da dívida perdida (o guincheiro saiu e não há contato). É a ação "baixar" da rota com `commissions:adjust` da Emenda 1, com justificativa obrigatória e auditoria; o saldo vai a zero sem lançamento no extrato. O motivo "o guincheiro saiu, sem contato" entra como opção da justificativa.
  - Testes: entra uma mutação nova, em que a baixa sem justificativa tem de ser recusada.
- **Leitura do orquestrador, declarada (§A6):** "o administrativo" é quem já tem a permissão de ajuste, ou seja, o administrador e o financeiro, a confirmar com o dono. Se ele quiser outro papel, a mudança é uma linha do catálogo e da matriz.
- **Emendas do texto das telas e da dívida:** a 1.2 (`D-DONO-2011-COMISSAO-SALDO-SO-SINAL`) e a 1.3 (esta).

## D-DONO-2011-COMISSAO-MIGRACAO-INDICES (2026-11-20 ~21:12 SP) — autorizada a migração dos 4 índices únicos parciais do motor de comissão

- **Fato (palavras do dono):** *"pode fazer a migração pequena, que só cria 4 índices no banco."*
- **Efeito:** está AUTORIZADA a migração aditiva `<data>_commission_engine_uniques` (§E1.9 da Emenda 1 do `B-COMISSAO-MOTOR`). São só os 4 índices únicos parciais, com `BEGIN;`/`COMMIT;`, sem `CONCURRENTLY`; nada em `schema.prisma`, nada apagado. O rollback é o `DROP INDEX` dos quatro.
- **Como entra:** Emenda 1.1 do plano. A migração vai no PR1, e a `P-COMISSAO-REGRA-SEM-INDICE` não abre.

## CRIT-COMISSAO-CX3 (2026-11-20 20:54 SP) — a 1ª crítica do plano B-COMISSAO-MOTOR: VOLTA, e a decisão por defeito

- **Crítica:** `crit-comissao-cx3` (critico-adversarial, GPT-5.6 Sol, nível menor, outra casa que o autor Fable). Foi por execução em worktree próprio, sobre a `origin/main` `769f29d6`.
- **Veredito:** **VOLTA**, com 13 defeitos:
  - 7 graves incondicionais: D-COM-01 a 06 e D-COM-08;
  - 3 altos: D-COM-09 a 11;
  - 3 condicionais às alternativas que o dono não escolheu: D-COM-07, 12 e 13.
- **Decisão por defeito** (Emenda 1 do plano, §E1.2; cada achado re-medido na `origin/main` antes de aceitar): **10 aceitos** (um em parte), **0 recusados**, **3 caem** pelas respostas do dono.
  - D-COM-01 aceito: uma comissão viva por OS, com trava exclusiva da linha da OS e índices únicos parciais (agora autorizados).
  - D-COM-02 aceito: espaço reservado do motor, que a rota antiga recusa.
  - D-COM-03 aceito: a liquidação relê a base sob a trava da OS.
  - D-COM-04 aceito: a liquidação de cada guincheiro vira uma transação.
  - D-COM-05 aceito: predicado explícito de organização em toda consulta, com teste sob conexão que ignora o isolamento e mutação.
  - D-COM-06 aceito: a rota antiga não é segunda porta, e a trava da própria comissão fica num ponto só.
  - D-COM-07 cai: o dono respondeu "manter as permissões de hoje".
  - D-COM-08 aceito em parte: abre `src/modules/professional-statements/**` no mínimo; `work-order-financials/**` continua proibido.
  - D-COM-09 aceito: `tests/job-worker-bootstrap.test.ts` entra no PERMITIDO.
  - D-COM-10 aceito: a suíte inteira roda no fim de cada fatia, e o bloco é partido em dois PRs.
  - D-COM-11 aceito: a F0 ganha as medições que faltavam e roda antes de qualquer código.
  - D-COM-12 cai: P1 = (b).
  - D-COM-13 cai: P4 = o valor total da OS.
- **Próximo passo:** a Emenda 1 vai a uma segunda crítica em outra casa.

## D-DONO-2011-UMA-TELA-POR-LOTE (2026-11-20 ~22:00 SP) — telas novas por lote, com saída de uma tela

- **Falas do dono (verbatim):** *"as telas que faltam você vai passar um lote para mim, por exemplo, lote do estoque, aí eu beleza, aí a gente vai tela por tela definindo quais itens e o que mostrar nessas telas, para você só ter que fazer uma tela ao invés de três"*; e *"[as] que tem as três aparências aprovadas, vamos manter. Isso vai servir só para as novas. Vale também para o app. Claro, tem que deixar na ordem. A ordem dos lotes tanto faz."*.
- **Regra (4 linhas):**
  - Para telas sem 3 aparências aprovadas (web e app), o orquestrador apresenta ao dono um lote por módulo em artefato com estado atual, desenho aprovado e recomendação de itens por tela (mostrar, indicadores, filtros e abertura ao clique), com resposta tela a tela no seletor.
  - Cada tela nova sai UMA, no padrão do sistema (§4 itens 1 a 6); não há maquete de 3 opções nem entrega de 3 aparências para essas telas.
  - Telas que já têm 3 aparências aprovadas ficam como estão, com seletor de aparência por usuário.
  - "Tem que deixar na ordem" é leitura declarada do orquestrador para manter a tela arrumada no padrão do sistema; a ordem dos lotes é do orquestrador; lote e tela seguem `D-DESIGN-SO-CLAUDE`.
- **Atualização de decisões:** atualiza `D-TELAS-TRES-OPCOES`, `D-APARENCIA-POR-USUARIO` e `D-TELAS-SAEM-COM-TRES` só para as telas novas.

## Registro de 20/11 (fim da noite) e 21/11 — redator `reg-2111-cl` (Claude Opus, nível menor, declarado)

As entradas abaixo vêm do registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`), das emendas do `B-APP-ORG` e do `B-GRUPO-GESTOR` (`~/erp-pausa-2026-10-03/planos/`) e das verificações em `~/erp-pausa-2026-10-03/revisoes/`. As horas são de São Paulo. Onde o redator deu um ID que o registro não trazia, ele diz isso na entrada.

## D-APP-ORG-A8A (2026-11-20 ~21:55 SP) — o B-APP-ORG entrega a opção padrão de Entrar e de Seleção de organização

- **Fato:** a Emenda 1 §A8 do plano `B-APP-ORG` mandava gravar esta linha em `decisoes.md` antes do merge: *"B-APP-ORG entrega a opção padrão de Entrar e Seleção de organização; a B e a C vão para o AP-5 (Emenda 1 §4.2)"*. A Emenda 1.6.1 (orquestrador) mudou o caminho: a linha entra pelo PR de registro, e não pelo ramo do bloco, para não conflitar com o #615, que estava aberto.
- **Efeito:** a linha fica registrada aqui. A falta dela no head do #613 não bloqueou a junta J-613 (C3.F3 da Emenda 1.6.1).
- **Nota do redator:** a tela Seleção de organização sai do app no `B-APP-ORG-2` (ver `C-APP-ORG-69-70-SENTIDO-MUDOU`, abaixo). O AP-5 só vale para o que restar dela.

## D-DONO-2011-TRACCAR-MVP-DEZ (2026-11-20 ~22:05 SP) — o Traccar de ponta a ponta com prioridade alta, no início de dezembro

- **Fato (palavras do dono):** *"Claude também cria um artefato para o tracar, para a gente terminar a configuração do tracar de ponta a ponta e isso tem uma alta prioridade. Esse sistema tem que ficar pronto no início de dezembro. O MVP tem que estar pronto no início de dezembro. Isso tem uma importância alta."*
- **Efeito:** o plano comprimido `plano-TRACCAR-MVP-DEZ` (Fable, fora do repositório) foi escrito às 22:35, com 6 perguntas ao dono no seletor. Ele depende de a conta AWS sair da verificação.
- **Depois:** a `D-DONO-2111-RESPOSTAS-13` (itens 11 e 12) respondeu duas dessas perguntas, e a `D-DONO-2111-RECORTE-MVP` tirou o Traccar do MVP mínimo: ele vem logo depois.

## D-DONO-2011-ROTAS-NO-MAPA (2026-11-20 ~22:40 SP) — distância e tempo do técnico até o chamado no mapa operacional

- **ID dado pelo redator:** o registro traz o pedido sem ID.
- **Fato (palavras do dono):** *"um artefato com sua análise para fazer a distância e o tempo de deslocamento do técnico até o chamado na página do mapa operacional. Colocar algum API paga ou um modelo open source que funcione com um padrão bem elevado ... Usar serviço da AWS, pegar um SDK privado para tentar fazer acontecer esse negócio."*
- **Efeito:** a pesquisa (agente-pesquisador-web) recomendou o Amazon Location Routes, que exige o mapa base da AWS e não se mistura com dado ODbL. As 4 perguntas foram ao seletor. Por ser serviço pago, ele precisa de PD e de junta unânime de 5 antes de ligar (§C7.1).
- **Depois:** a Q7 do recorte do MVP (`D-DONO-2111-RECORTE-MVP-RESPOSTAS`) pôs a rota de rua no MVP.

## C-APP-ORG-69-70-SENTIDO-MUDOU (registro de CONFLITO, §A2, 2026-11-20 ~22:55 SP; no chat, `C-APP-ORG-SEM-ESCOLHA`) — o guincheiro não escolhe a organização no app

- **Os dois lados:**
  - a decisão F (a) de 17/11, a `D-DONO-1811-APP-ORG-Q1-Q4` e a `D-DONO-2011-RESPOSTAS` (item 1: *"1 esta ox, mas desde que so apareca a tela com varias organizacoes se tiver mais de uma cadastrada e com acesso"*) pediam que o guincheiro escolhesse e trocasse de organização no app. É o que o #613 entregou;
  - às 22:55 de 20/11 o dono disse: *"o guicheiro, ele, quando for fazer login no app de campo, ele não vai escolher a organização. A organização quem vai escolher é o operador da web, quem deu acesso para ele. Isso vem do back-end. Isso ele não escolhe."*
- **Como foi tratado:** o orquestrador registrou o conflito sem consolidar, segurou o merge do #613 e perguntou ao dono. A resposta está na `D-DONO-2011-APP-ORG-ATIVA-NA-WEB`.
- **Resolução:** vale a mais nova, porque é decisão explícita do dono (§A1). As anteriores ficam no registro, marcadas como superadas, sem apagar (Emenda 1.7 §6). O código do #613 fica como base, e os itens 69 e 70 mudam de critério e não fecham com ele.

## D-DONO-2011-APP-ORG-ATIVA-NA-WEB (2026-11-20 ~22:58 e ~23:01 SP) — o app entra direto nas organizações que a web ativou

- **Fato (palavras do dono):** às 22:58, *"A"* (uma organização ativa por vez, escolhida na web). Às 23:01: *"Só um detalhe, o operador da web pode selecionar mais de uma organização para o guincheiro, para ele receber o chamado de mais de uma organização. Chamados e comissões, né?"*
- **Efeito:** o guincheiro pode estar ativo em várias organizações ao mesmo tempo, escolhidas na web, e recebe os chamados e as comissões de todas. O app não escolhe: entra direto. Resolve o `C-APP-ORG-69-70-SENTIDO-MUDOU`.
- **Leitura do orquestrador, declarada (§A6):** a forma das 23:01 é a opção C (todas juntas), não a A pura. Ela vale com esta forma.
- **Como entra:** Emenda 1.7 do plano `B-APP-ORG` (Fable): o #613 mergeia como base, e o `B-APP-ORG-2` (app) e o `B-APP-ORG-2S` (servidor) entregam os itens 69 e 70 com o critério novo. A tela Seleção de organização sai do app (`P-APP-ORG-ESCOLHA-SAI`).
- **Acesso por módulo:** na mesma conversa, a resposta `dmod-q1 = b` (ver e alterar de uma vez) substituiu a leitura anterior ("ver" primeiro). A `D-DONO-2111-RESPOSTAS-13` (item 3) a confirmou.

## D-DONO-2011-GESTOR-DO-GRUPO (2026-11-20 ~23:10 a ~23:35 SP) — o gestor dos pátios de um grupo, com um painel próprio e prioridade altíssima

- **Fato (palavras do dono, 23:10; íntegra em `~/erp-pausa-2026-10-03/planos/req-B-GRUPO-GESTOR.md`):** *"o gestor da organização é um gestor global de todos os pátios. Ele é um sócio majoritário de todos os pátios ... pode dar permissão a quem for, é tipo o usuário master ... Cada organização tem suas contas. E isso vai no caixa de cada organização. E o gestor vê os dados financeiros só daquela organização e vê de todas ... Vamos ter que criar uma tela para o gestor, para ele ver todas as organizações ... e pode selecionar uma e ver essas coisas só de uma. Documento que vamos precisar dessa tela para o gestor dos pátios. Não tem nada a ver com o gestor da plataforma, no caso eu, o dono."*
- **Prioridade (`D-DONO-2011-GESTOR-GRUPO-PRIORIDADE`, 23:14):** *"E as telas que eu falei do gestor, da plataforma, que ele pode ver os dados financeiros do grupo e individualmente de cada pátio, elas têm a prioridade altíssima. Tem que sair antes de tudo."* **Leitura do orquestrador, declarada (§A6):** "do gestor" é o gestor do grupo das 23:10, e a 1ª entrega é o painel só de leitura com o financeiro.
- **APIs do grupo (23:16):** *"Mais uma coisa, a API de pagamento e a API de nota fiscal do grupo é uma só. E vai ser compartilhada com todos os pátios daquele grupo."* Confirma a `D-CNPJ-UNICO-FILIAIS-DOIS-MODOS` (02/11). Hoje a configuração do provedor é global da plataforma, o que vira a `P-GRUPO-PROVEDOR-COMPARTILHADO`.
- **Resposta `dgrp-q4` (23:35):** *"o gestor do grupo ele vai gerir os patos. O gestor da plataforma, o Cloud billing, vai gerir a plataforma"*. **Leitura do orquestrador, declarada (§A6):** são dois papéis separados; o gestor do grupo não vê a cobrança da plataforma. A `D-DONO-2111-RESPOSTAS-13` (item 7) confirmou que o grupo é o mesmo cadastro (`EconomicGroup`).
- **Como entra:** plano `B-GRUPO-GESTOR` (Fable) com as Emendas 1, 2, 3 e 3.1, fora do repositório. É junta completa e não cria papel novo no catálogo. Pendência `P-GRUPO-GESTOR-PAINEL`.
- **Depois:** a `D-DONO-2111-BLOQUEANTES-PRIMEIRO` pôs os itens 69 e 70 na frente do painel.

## D-DONO-2011-GUINCHEIRO-UM-LOGIN (2026-11-20 ~23:35 SP) — o guincheiro tem um login só

- **Fato (palavras do dono, resposta `dapp17-q2`):** *"nao vai ser possivel um guincheiro com varios logins juntar todos, ele vai ter que escolher um e a operacao lhe dar acesso aos chamados dos patios por esse login"*.
- **Efeito:** a operação de cada pátio dá a esse mesmo login o acesso aos chamados do pátio. Não existe juntar contas no app. Substitui a recomendação "Adicionar organização" da Emenda 1.7 (Q2).

## D-DONO-2011-EMAIL-UNICO-NO-GRUPO (2026-11-20 ~23:38 SP) — dentro de um grupo, um e-mail é um usuário só

- **Fato (palavras do dono):** *"No mesmo grupo não vai ser possível criar mais de um usuário com o mesmo e-mail. Tipo assim, eu vou criar login para e técnico de campo. Eu crio o login se ele tiver o login com o mesmo e-mail em outro pátio do mesmo grupo, não vai ser possível criar esse login."*
- **Efeito:** a criação é recusada quando o e-mail já tem login noutro pátio do mesmo grupo; o caminho é dar acesso ao login que existe.
- **Leitura do orquestrador, declarada (§A6):** fora do grupo, a regra de hoje continua. A recusa não revela dado do outro pátio além de "este e-mail já tem acesso no grupo".
- **Depois:** a `D-DONO-2111-TRAVA-EMAIL-ANTES` pôs a trava antes dos itens 69 e 70.

## D-DONO-2011-CRIACAO-CANCELA-O-MAIS-NOVO (2026-11-20 ~23:42 e ~23:46 SP) — na corrida de criação com o mesmo e-mail, a mais nova é cancelada

- **Fato (palavras do dono):** às 23:42, *"Na hora da criação de um usuário, vai gerar um log. Esse log vai gerar um ID. Esse ID é único. Mediante esse ID, quem tiver o ID mais moderno ele é cancelado. Entendeu minha ideia?"* O orquestrador propôs uma trava por chave no banco; às 23:46 o dono escolheu: *"Cancela o mais novo."*
- **Efeito:** as duas criações ficam registradas com ID único e ordenado, e a mais nova é cancelada. O desenho tem de fechar a janela em que os dois logins existem: o login recém-criado só fica utilizável depois da conferência, e a senha do cancelado nunca é entregue. Substitui a proposta da trava do orquestrador.
- **Como entra:** a tabela do registro de criações (Emenda 1.7.2), autorizada pela `D-DONO-2111-RESPOSTAS-13` (item 1).

## D-DONO-2011-LOGIN-DO-GRUPO (2026-11-20 ~23:52 SP; corrigida em 21/11 ~00:05; SUBSTITUÍDA em 21/11 ~11:05) — quem decide desativar o técnico de mais de um pátio

- **Fato (palavras do dono, 23:52):** *"A senha figa com o gestor, o patio vai pedir para desativar o tecnico, como ele esta em mais de um patio a decisao vai para o gestor. se so tiver em um patio, o patio que decide. isso gera mais alguns componentes na pagina do gestor"*.
- **Correção (21/11 ~00:05):** *"Eu não estou gostando desse texto com a senha com o gestor do grupo, que na verdade não é a senha, o poder de decisão fica com o gestor do grupo, né? Ele que decide se faz ou se não faz a desvinculação do técnico."* A senha e o login continuam do técnico; o que ficava com o gestor do grupo era o poder de decisão sobre a desvinculação.
- **Substituída** pela `D-DONO-2111-PATIO-COMANDA-O-SEU` (D1): cada pátio ativa e desativa só para si. As pendências do #613 que citam esta decisão (`pendencias.md`, apensos de 20/11) leem-se com a D1.

## D-DONO-2111-RESPOSTAS-13 (2026-11-21 ~00:30 SP) — as 13 perguntas da noite

- **Fato (palavras do dono):** *"1ok; 2 ok; 3 b; 4 b; 5a; 6b; 7a; 8a, 9a; 10a; 11b; 12a; 13 ainda esperando"*.
- **Efeito, item a item:**
  1. autorizada a migração do `B-APP-ORG-2S`: o modo de vínculo "concessão" e a tabela do registro de criações (Emenda 1.7.2);
  2. autorizada a migração da 2ª entrega do `B-GRUPO-GESTOR`: as tabelas do gestor do grupo e dos pedidos de desativação. Os pátios de cada grupo continuam cadastrados pela plataforma;
  3. acesso por módulo: (b) ver e alterar de uma vez. O que "alterar" quer dizer em Cadastros e Pátios é pergunta ao dono antes do dev;
  4. Painel do Grupo: (b) só com o papel "Gestor do grupo", e a 1ª entrega passa a incluir o papel (Emenda 2);
  5. (a) quem marca o "Gestor do grupo" é a plataforma;
  6. (b) tudo já, inclusive o SLA e os funcionários;
  7. (a) o grupo do painel é o mesmo cadastro (`EconomicGroup`), com papéis e telas separados da plataforma;
  8. (a) o lote do Painel do Grupo aprovado (8 itens, ajustados ao que o servidor tem);
  9. (a) guincheiro em várias organizações: dentro do grupo no MVP; fora do grupo, depois;
  10. (a) "ativo no pátio" é o usuário ativo de hoje;
  11. Traccar P2: (b) a porta abre antes, só com os 2 aparelhos cadastrados à mão;
  12. Traccar P3: (a) a frota sempre visível vem como 2ª entrega, logo depois do MVP;
  13. AWS: ainda em verificação.

## D-DONO-2111-RECORTE-MVP (2026-11-21 ~00:21 e ~00:45 SP) — o mínimo do MVP

- **Fato (palavras do dono):** *"vamos terminar os bloqueantes configurar a AWS aí você vai priorizar o que eu pedi primeiro, o painel do gestor ... e a gente vai fazer um recorte do sistema para o MVP ... Mas o app de campo, o mapa de chamado, e o pátio tem que estar 100%, tem que estar funcionando. Esse é o mínimo do MVP"* e *"[o Traccar] não vai estar no MVP mínimo, mas o painel de alocação de chamado, o mapa operacional, vai ter que estar conversando com o celular e com as rotas tracejadas, tudo no padrão. A rota tracejada somente na parte web. O app de campo eu estou pensando como é que nós vamos fazer, que tem que aprontar ele e ele está 100% com a estrada que nós temos hoje."* E às 00:21: *"Documenta essa conversa. Amanhã de manhã, a primeira coisa que vamos fazer é planejar isso, beleza?"*
- **Leitura do orquestrador, declarada (§A6):** a ordem é os bloqueantes do portão, a AWS, o Painel do gestor do grupo e o recorte. O MVP mínimo é: (1) o app de campo funcionando 100% com a estrutura de hoje; (2) o mapa operacional e o painel de alocação conversando com o celular do guincheiro, com a rota tracejada e o tempo, só na web; (3) o pátio 100%. O Traccar sai do MVP mínimo. Até a conta AWS, a linha reta tracejada de hoje é o plano B das rotas.
- **Depois:** as respostas das 12:31 (`D-DONO-2111-RECORTE-MVP-RESPOSTAS`).

## D-DONO-2111-BLOQUEANTES-PRIMEIRO (2026-11-21 ~10:00 SP) — os itens 69 e 70 antes de tudo

- **Fato (palavras do dono):** *"e os bloqueantes que a gente vinha matando? O número 60, já foi feito. Tá faltando só o os 69 e o 70. Como é que tá? Eu quero concluir os bloqueantes primeiro. Vamos nessa."* E às ~11:07: *"vamos fechar os bloqueantes do portao, ALTA PRIORIDADE"*.
- **Leitura do orquestrador, declarada (§A6):** os braços vão primeiro para o 69 e o 70 (`B-APP-ORG-2` e `B-APP-ORG-2S`). O Painel do gestor do grupo segue com a capacidade que sobrar, e o recorte do MVP vale depois dos bloqueantes.

## D-DONO-2111-COMISSAO-NO-70 (2026-11-21 ~10:55 SP; pergunta D7) — a comissão entra no item 70

- **Fato (palavras do dono):** *"a comissão saiu do critério do 70. Sem eu decidir, pode [botar] ela. Comissão entra no 70. A aba comissões no app com um bloco por pátio. Sobre rotas que já existem."*
- **Efeito:** o critério do 70 mantém "cada chamado, envio e comissão aparece com a organização dele" (Emenda 1.7 §6). A aba Comissões entra no `B-APP-ORG-2`, com um bloco por pátio, sobre as rotas que já existem (`GET /commissions/calculations/mine` e `/statements/my-summary`). Fecha o achado CA18-01 da crítica da Emenda 1.8.

## D-DONO-2111-TRAVA-EMAIL-ANTES (2026-11-21 ~10:56 SP; pergunta D5) — a trava do e-mail único entra antes, já valendo

- **Fato (palavras do dono):** *"No CA18-02, a trava entra antes. Tem que entrar já valendo essa trava."*
- **Efeito:** o registro de criações e o e-mail único no grupo (Emenda 1.7.2, desenho do dono de 20/11) entram antes do 69 e do 70, já valendo no merge. Os achados CA17-03 e CA17-04 voltam ao caminho crítico. A Emenda 1.8.1 (Fable) foi escrita com a D5 e a D7.

## D-DONO-2111-DECISAO-E-LIMITE (2026-11-21 ~10:57 SP) — a decisão do dono é LIMITE do plano

- **Fato (palavras do dono):** *"O que é que está acontecendo que eu falo uma coisa e você decide por outro caminho? Como aconteceu aí no CA18."*
- **Causa, declarada pelo orquestrador:** a Emenda 1.8 (Fable) cortou a comissão do critério do 70 e adiou a trava do e-mail único, duas regras do dono, com "sem resposta, vale a recomendação". O orquestrador repassou e recomendou adiar. Minutos depois repetiu o padrão no pedido da Emenda 1.8.1 ("valem as recomendações"): esse trabalho foi parado antes de escrever qualquer coisa e relançado com a regra no prompt.
- **Regra:** a decisão do dono é LIMITE do plano. Nenhum plano corta, adia ou relaxa uma decisão dele para caber em data. Se a regra custa caro, pergunta-se ANTES, com o custo, e até a resposta vale a regra dele. Recomendação nunca vira padrão sobre decisão do dono. Pergunta aberta fica parada, e o código que depende dela espera.
- **Como entra:** no contrato, §A2 do `CLAUDE.md` e o espelho no `AGENTS.md`, neste PR de registro. Fora do repositório, na memória do orquestrador e nas lições injetadas nos lançadores dos braços.

## D-DONO-2111-PATIO-COMANDA-O-SEU (2026-11-21 ~11:05 SP; perguntas D1, D3-1, D3-2 e D6) — cada pátio ativa e desativa só para si

- **Fato (palavras do dono):** *"d1 = Vamos fazer o seguinte, cada pátio pode ativar ou desativar aquele usuário. Só vai ser possível fazer login no pátio que for ativado. Se o usuário tiver mais de um pátio, cada pátio só comanda as ações dele. Por exemplo, se o pátio norte desativar o técnico, Ele ainda fica habilitado no pátio centro. d3-1 a; d3-2 a; d6 a"*.
- **Efeito:**
  - **D1** substitui a `D-DONO-2011-LOGIN-DO-GRUPO` (e a correção das 00:05). Desativar no pátio que criou o login não derruba os outros, então o login tem de sobreviver à desativação do pátio de origem. Entra no 69 e no 70, e o dono foi avisado do custo;
  - **D3-1 = a:** os e-mails do pátio que sai do grupo param de contar na hora;
  - **D3-2 = a:** os acessos entre o pátio que sai e os que ficaram caem na hora (vira a fatia `B-APP-ORG-2S-c`);
  - **D6 = a:** o e-mail do desativado não fica livre; reativa-se o login.
- **Como entra:** Emenda 1.8.1 (Fable). A D1 sai pela cópia da credencial na concessão, sem migração além das duas autorizadas, medida em Postgres. O orquestrador conferiu contra o registro que nenhuma regra do dono foi cortada.

## D-DONO-2111-P1-P2-P3-SENHA (2026-11-21 ~12:31 e ~12:33 SP) — a senha do técnico de mais de um pátio

- **ID do conjunto dado pelo redator;** os três IDs abaixo são do registro.
- **Fato (palavras do dono, 12:31):** *"p3 sim; p2 [v]ale nos dois, mas tem que ter os criterios para senha provisoria como tempo de validade e etc; ; p1 a"*. E às 12:33, sobre os critérios propostos: *"1 ok; 2 ok o resto ok"*.
- **`D-DONO-2111-P3-UMA-SENHA`:** um login e uma senha em todos os pátios. O pátio que desativou continua mandando, e o técnico, ao voltar, entra com a senha atual.
- **`D-DONO-2111-P2-PROVISORIA-VALE-NOS-DOIS`:** dar acesso a um login com senha provisória é permitido, e ela vale nos dois pátios, com critérios. Os critérios aprovados às 12:33: validade de 24 h; serve só para trocar a senha; invalida quando o técnico troca; gerada pelo sistema e mostrada uma vez; 5 tentativas; auditoria sem o valor.
- **`D-DONO-2111-P1-QUALQUER-PATIO-REDEFINE`:** qualquer pátio em que o técnico está ativo redefine a senha, e a provisória vale em todos. O dono foi avisado de que isso desfaz a `D-USERS-1` para esse técnico (a proteção contra tomada de conta entre organizações). A mitigação são os critérios da P2 e a auditoria.
- **Como entra:** Emenda 1.8.3 (Fable), sem migração nova (as 24 h saem do `password_updated_at`). As 4 leituras que o planejador levou ao dono estão nas `D-DONO-2111-P2-LEITURA1` a `LEITURA4`.

## D-DONO-2111-RECORTE-MVP-RESPOSTAS (2026-11-21 ~12:31 a ~12:35 SP) — as respostas Q1 a Q8 do recorte do MVP e o SLA

- **ID dado pelo redator;** `D-DONO-2111-Q5-PATIO-LIBERA` é do registro.
- **Fato (palavras do dono, 12:31):** *"sla ok. Recorte do MVP na recomendacao, q3 ja entra; q4 ja [n]o mvp; q5 o gestor pode ate fazer alguma coisa, dando o acesso a ele ou a outro ususario, mas no padrao ele nao entra em operacao.; q6 web; q7 rota de rua"*. E às 12:35: *"o pátio libera o veículo. Lembrando que o gestor tem controle total da plataforma, ele pode dar acesso a quem ele quiser ou a ele mesmo para liberar um veículo."* (a transcrição chegou como "ou pato libera"; leitura do orquestrador, declarada: "o pátio").
- **Efeito:**
  - **SLA do Painel do Grupo:** tempo de chegada, da abertura ao "No local", com a média do mês. Fecha a pergunta do `B-GRUPO-GESTOR`;
  - **Q1 e Q8:** já respondidas pelo 69 e pelo 70;
  - **Q2:** devolve ao despacho (a recomendação);
  - **Q3:** o push entra já no MVP;
  - **Q4:** o pagamento on-line pelo gateway entra já no MVP. É serviço externo pago: PD e junta unânime de 5 (§C7.1);
  - **Q5 (`D-DONO-2111-Q5-PATIO-LIBERA`):** liberar o veículo é ação do pátio. No padrão, quem tem é o operador. O gestor tem controle total e pode dar a permissão de liberar a qualquer usuário, inclusive a si; no padrão, ele não entra na operação. A permissão de liberar é atribuível pelo gestor, e não fixa num papel. A divisão recomendada vale: o operador recebe, faz a vistoria e a vaga; o financeiro dá a baixa;
  - **Q6:** pela web;
  - **Q7:** rota de rua (Amazon Location; depende da AWS; serviço pago, PD e junta de 5).
- **"o resto ok" (12:33):** a PD e a junta de 5 para o gateway (Q4) e para o Amazon Location (Q7), e o MVP mínimo para cerca da metade de dezembro, a replanejar depois dos bloqueantes.

## D-DONO-2111-BRACOS-DO-DIA (2026-11-21 ~12:38 a ~18:24 SP) — os braços liberados em 21/11

- **Fato (palavras do dono):** às 12:38, *"Hoje você está liberado para usar o Azure, o Codex Conta4 você pode usar até às 22h10. O DeepSeek pode usar, eu vou colocar mais saldo. O Argon, vamos deixar desligado hoje. E Claude, você mesmo, eu vou colocar crédito agora no DeepSeek."* Às 12:39: *"O codex eu pedi para usar a conta 4 para deixar mais ou menos do mesmo limite das outras contas até a conta 1 voltar. Não use as outras contas nem com moderação. Use somente a conta 4 do codex."* Às 12:42: *"O DeepSeek tem mais limite hoje. Pode usar ele com tarefas mais pesadas e tal."*
- **Mudanças ao longo do dia:**
  - 13:32: *"aumenta o ritmo. Eu quero que você entre na jogada programando orquestrando, cobrindo quem cair. Eu quero 69 e o 70 o mais rápido possível."* O Claude entrou no dev em ramos próprios;
  - 13:33: *"aumentar o ritmo ate onde pc aguentar, pode usar o braco que tiver limite e botar pra moer"*. **Leitura do orquestrador, declarada (§A6):** isto libera também as contas 2 e 3 do Codex, o que muda a regra das 12:39; o dono foi avisado e pode desfazer;
  - 14:29: *"usar antigravity argon"*, o que desfaz o "Argon desligado hoje". Pela `D-GEMINI-SEGUNDO-REVISOR`, o Argon entra só como segundo revisor, com o achado conferido antes de valer;
  - 16:11: o Azure liberado sem freio, com o teto em dólar e a trava no lançador mantidos (`D-DONO-1811-AZURE-TETO-180`);
  - 18:24: o DeepSeek recarregado.
- **Vale só para 21/11.**
- **Fato medido no dia, não decisão:** o modelo `gpt-5.3-codex` não roda nas contas ChatGPT do Codex; só pela API (o braço do Azure).

## D-DONO-2111-RITMO-69-70 (2026-11-21 ~14:08 SP) — mais ritmo e mais segurança no 69 e no 70

- **ID dado pelo redator.**
- **Fato (palavras do dono):** *"não estou sentindo firmeza … Bote para moer. Pode usar tudo … quantos agentes o computador permitir … O que é que pode ser adiantado? Os prazos … não estão legais. Quero mais proatividade, rapidez, e segurança em tudo que foi entregue."*
- **Efeito (leitura do orquestrador, declarada, §A6):** as fatias que não dependiam umas das outras abriram em paralelo. A meta passou a ser todo o dev até domingo 22/11 à noite, as juntas na segunda 23, o conserto na terça 24, e os merges e as provas E-69 e E-70 na quarta 25: o 69 e o 70 em 25 e 26/11 (antes, 29/11). Com a CPU em 100%, os devs rodam só os testes da fatia, e a suíte inteira no fim.

## D-DONO-2111-TELA-COMISSOES (2026-11-21 ~14:06 SP) — a aba Comissões do app, pela recomendação

- **Fato (palavras do dono):** *"Claude, as perguntas que fizeste sobre o app do guincheiro, eu estou de acordo com tudo que você recomendou."*
- **Efeito (as 4 recomendações da proposta da tela):**
  1. a aba fica em Finanças, com a troca Despesas | Comissões;
  2. "A receber" e "Pago no mês" ficam fora agora, com o lugar reservado;
  3. o total do mês NÃO conta comissão recusada nem estornada;
  4. 3 últimos lançamentos e "Ver todos", com o filtro pelo indicador e pela barra.
- **Como entra:** Emenda 1.8.3.5 (orquestrador, medida em `commission-prisma.repository.ts:381-387` e `commission.types.ts:11-18`): o resumo exclui `rejected` e `reversed`. **Leitura declarada:** vale também para o resumo da web, porque é a mesma função. A tela segue `D-DONO-2011-UMA-TELA-POR-LOTE` (uma tela, no padrão; tela-modelo `expense_list_screen.dart`).

## D-DONO-2111-E1 (2026-11-21 ~18:41 SP) — como criar os 2 pátios da prova E-69/E-70

- **Fato:** resposta do dono no chat: **(a)**.
- **Efeito:** para a prova E-69/E-70, um script do ensaio cria SÓ os 2 pátios, num banco descartável. Todo o resto (o grupo, os usuários, o acesso dado pela web, os chamados e as comissões) vai pela API e pelas telas de verdade.
- **Por quê a pergunta:** não há caminho de produto para criar 2 organizações no mesmo banco. `POST /api/v1/platform/tenants` grava num repositório em memória, e o único caminho que grava no banco recusa base que não esteja virgem (medido pelos ensaios do dia). O defeito antigo vira um bloco próprio, depois (apenso de 21/11 em `P-SAN3-06B-TENANTS-BACKEND-EM-MEMORIA`).

## D-DONO-2111-P2-LEITURA1 a LEITURA4 (2026-11-21 ~18:42 a ~18:45 SP) — as 4 leituras da Emenda 1.8.3 §2.4, confirmadas

- **Fato:** respostas do dono no chat, uma por vez: **(a), (a), (a), (a)**.
- **`D-DONO-2111-P2-LEITURA1` (18:42):** 5 tentativas erradas bloqueiam por 15 min, o bloqueio que já existe (`LOGIN_LOCKOUT_MINUTES`).
- **`D-DONO-2111-P2-LEITURA2` (18:43):** os critérios da provisória (24 h, só para trocar, gerada pelo sistema, 5 tentativas) valem para TODA provisória, na criação e na redefinição.
- **`D-DONO-2111-P2-LEITURA3` (18:45):** a P1 (a), qualquer pátio redefine, vale só dentro do grupo. A conta `religacao` de outra empresa fica de fora e mantém a própria senha.
- **`D-DONO-2111-P2-LEITURA4` (18:45):** nos outros pátios, a auditoria da redefinição mostra o NOME DO PÁTIO que redefiniu, não a pessoa. O registro completo, com o ator, fica no pátio que redefiniu.
- **Leitura do orquestrador, declarada (Emenda 1.8.3.2):** as 5 tentativas contam por pessoa, somando todos os pátios.

## D-DONO-2111-1813-LEITURAS (2026-11-21 ~19:20 SP) — as 2 leituras da Emenda 1.8.3.13 §8, confirmadas

- **Fato:** resposta do dono no chat: **(a)**.
- **Efeito:**
  1. a provisória vencida grava `temporary_credential_pending: true`, e a concessão leva a marca;
  2. o vínculo `desvinculo` conta como nascimento do login, para a origem.

## D-DONO-2111-BOTAO-38 (2026-11-21 ~19:22 SP) — o "Redefinir senha" do diálogo da web tem 38 px

- **Fato:** resposta do dono no chat: **(a)**.
- **Efeito:** o botão "Redefinir senha" do diálogo "Editar usuário" (web, tela Usuários) usa 38 px, a altura do `.ui-button` dos outros botões do diálogo, pela `D-TELAS-SEGUEM-O-PADRAO`. Os 44 px ficam para o alvo de toque do app. O estilo do botão perde o `minHeight: 44`, e o teste W-BTN passa a afirmar 38. Entra na integração do servidor (`B-APP-ORG-2S`).
- **De onde veio:** a verificação da fatia S3 pôs o botão em 44 px e deixou a ressalva (os outros botões do modal têm 38 px).

## C-612-MAQUETE-Q1B (registro de CONFLITO, §A2, 2026-11-20 ~22:50 SP; resolvido) — a frase da maquete da cobrança × a Q1 (b) do item 60

- **ID dado pelo redator;** o conflito está na Emenda 2 item 6 do plano `B-ASS-10c-OPERACAO` (fora do repositório) e na nota C3-03 da junta J-612.
- **Os dois lados:** a maquete aprovada da tela de operação da cobrança dizia que a nota emitida sem pagamento *"precisa ser cancelada"*, frase da época da Q1 (a). O item 60 vale com a Q1 (b): a nota fica e o contador é avisado.
- **Resolução:** vale a Q1 (b), que é a regra do dono, sobre o texto da maquete (§A1: regra de negócio vence o protótipo). A tela segue a Q1 (b) (testes T-R5-1 e T-R5-2), e o conserto da junta (`80b883cd`) alinhou a frase da referência versionada `platform-cobranca-3opcoes.reference.html`. Ata: `omega/juntas/J-612-b-ass-10c-operacao.md`.

## D-DONO-2211-J2S-CADEIRAS-CLAUDE (2026-11-22 01:13 SP) — todas as cadeiras de junta ficam no Claude

- **Fato (palavras do dono):** *"nao, faca vc as cadeiras da junta do servidor (J-2S)"*; em seguida, *"todas"*.
- **Efeito:** inspetor e cadeiras da J-2S e das juntas seguintes ficam no Claude, com identidades novas e sem cruzamento, declarado por ordem do dono. Pré-revisão e conferência continuam em outra casa quando houver crédito.

## D-DONO-2211-REDIS-LIMPAR (2026-11-22 09:53 SP) — limpar a fila de teste do Redis local

- **Fato (palavras do dono):** *"pode sim, coloque pra rodar no ci do github"*.
- **Efeito executado:** antes da limpeza houve `BGSAVE`; foram removidas as chaves de teste antigas e a fila pendente foi reconstruída somente com ids ainda existentes. O Redis vivo não volta a ser terreno de teste.

## D-DONO-2211-TESTES-NO-CI (2026-11-22 09:53 SP) — suíte inteira no CI

- **Fato (palavras do dono):** *"pode sim, coloque pra rodar no ci do github"*.
- **Leitura do orquestrador, declarada (§A6):** suíte inteira no CI do GitHub; localmente, somente o teste pontual do achado, com Postgres e Redis próprios.

## D-DONO-2211-CI-NO-GITHUB-PRIMEIRO (2026-11-22 14:41 SP) — GitHub é a primeira opção para todo CI

- **Fato (palavras do dono):** *"todo ci rodar no github como primeira opcao"*; antes, *"ci faz pelo github"*.
- **Efeito:** suíte, regressões e confirmação final rodam primeiro no GitHub. O roteiro local de CI inteiro só entra se o GitHub estiver indisponível, e a exceção fica registrada.

## D-DONO-2211-GEMINI-TETO-20 (2026-11-22 11:20 SP) — Gemini CLI como segundo revisor, com teto total

- **Fato (palavras do dono):** *"use o gemini cli com uns modelos para lhe ajudar, teto 20 reias"*.
- **Efeito:** Gemini permanece segundo revisor, somente leitura, e todo achado precisa de conferência por outro modelo. O teto é total para a tarefa, não por chamada.

## D-DONO-2211-PATIO-LIVRO-A (2026-11-22 10:44 SP) — livro calcula o devido antes da liberação

- **Fato (resposta do dono no artefato):** *"opção (a)"*.
- **Efeito:** o sistema calcula o devido, lança as diárias faltantes e só libera o veículo com tudo pago; isenção exige registro de gestor.

## D-DONO-2211-PATIO-P2-RECUSA (2026-11-22 11:03 SP) — livro vazio recusa a liberação

- **Fato (resposta do dono no artefato):** *"P2 = recusa"*.
- **Efeito:** sem cobrança lançada, o veículo não sai até registro do gestor.

## D-DONO-2211-PATIO-P3-I (2026-11-22 11:03 SP) — isenção fica no próprio livro

- **Fato (resposta do dono no artefato):** *"P3 = (i)"*.
- **Efeito:** isenção grava diárias a 0,00 no próprio livro, com motivo e autor, sem migração.

## D-DONO-2211-PATIO-P4-II (2026-11-22 14:36 SP) — leilão e reciclagem em bloco próprio

- **Fato (resposta do dono no artefato):** *"P4 = (ii)"*.
- **Efeito:** `B-PATIO-LEILAO-DIARIAS` fecha as diárias devidas antes de congelar arremate ou reciclagem, para que a cascata credite o devido.

## D-DONO-2211-LEILAO-P5 (2026-11-22 15:54 SP) — custódia completa antes do leilão

- **Fato (palavras do dono):** *"o veiculo sem diaria, sem documentos de custodia nao vai para leilao, para acontecer o leilao todos os passos da custodia do veiculo tem que estarem descritos em sua documentação, casos omissos o adm do patio trata"*.
- **Efeito:** sem tarifa de diária, ou sem a custódia completa documentada, arremate e reciclagem são recusados. O administrador completa a falta; não há dispensa automática.

## D-DONO-2211-LEILAO-P6-P7 (2026-11-22 17:20 SP) — remoção não é creditada duas vezes; diária segue até o pagamento

- **Fato (respostas do dono no artefato):** *"P6 = (i)"* e *"P7 = (ii)"*. Nota: *"se o dono do veiculo pagou o veiculo nem vai para ieilao, o paramento tem que ser quitado ate 24 horas do inicio do leilao"*.
- **Efeito:** remoção já paga não volta a ser creditada na cascata; diária só para quando o pagamento do arremate é confirmado. O corte temporal foi substituído pela decisão P10 abaixo.

## D-DONO-2211-LEILAO-P10 (2026-11-22 18:09 SP) — emissão da lista é o corte da quitação

- **Fato (palavras do dono):** *"apos a lista do leilao de veiculos ser emitida, nao sera mais possivel a quitacao do debito, foi para leilao..."*.
- **Efeito:** antes da emissão da lista, quitar retira o veículo; depois, não há mais quitação e o veículo segue ao leilão. Substitui o corte de 24 horas mencionado na P6.

## D-DONO-2211-LEILAO-P8-P9-P11 (2026-11-22 18:17 SP) — documentação mínima, sem dispensa, e resgate administrativo

- **Fato (respostas do dono na janela):** *"P8 = (ii)"*, *"P9 = (i)"* e *"P11 = (i)"*.
- **Efeito:** documentado significa diárias lançadas, vistoria de recepção com fotos, pátio atribuído e remoção lançada; o administrador completa o que falta, sem dispensar; o resgate `LOTTED → ACTIVE_CUSTODY` continua e exige alçada administrativa.

## D-DONO-2211-LEILAO-P11-GESTOR (2026-11-22 18:39 SP) — o gestor também pode resgatar em último caso

- **Fato (palavras do dono):** *"o gestor tbm faz, em ultimo caso"*.
- **Efeito:** o resgate depois do lote vale para Administrador e Gestor, como exceção registrada com motivo; os perfis de plataforma mantêm a alçada prevista.

## D-DONO-2211-GRUPO-JANELA-A (2026-11-22 18:15 SP) — opção A para Gestores do grupo

- **Fato (palavras do dono):** *"escolho a"*.
- **Efeito:** o menu do Painel entra no PR de integração; a janela Gestores do grupo fica em PR próprio (`B-GRUPO-GESTOR-1c`), com servidor S1/S2 e junta completa. O esboço A foi aprovado sem nota de mudança.

## D-DONO-2211-ARGON-ANTIGRAVITY (2026-11-22 19:06 SP) — usar o Argon pelo Antigravity

- **Fato (palavras do dono):** *"usar o argon pelo antigravity"*.
- **Efeito:** o Argon usa a cota da assinatura pelo Antigravity, separado do teto da API. Continua valendo `D-GEMINI-SEGUNDO-REVISOR`: entra somente como segundo revisor e todo achado precisa ser conferido por outro modelo.

## D-DONO-2211-AVISAR-ARTEFATO-REGISTRO (2026-11-22 19:26 SP) — evento relevante é avisado e publicado no mesmo passo

- **Fato (palavras do dono):** *"avise e ja ponha no artefato, documente e publicite isso"*.
- **Leitura do orquestrador, declarada (§A6):** todo evento relevante — merge, veredito de porteiro, conferência ou resposta do dono — entra no mesmo passo em um aviso curto no chat, no artefato de estado republicado, no painel inteiro e no registro pendente que alimenta o PR de registro.

## C-1B-PERMISSAO-JANELA (registro de CONFLITO, §A2, 2026-11-22) — quem pode abrir a janela Gestores do grupo

- **Os dois lados:** o mandato da Emenda 1b dizia *"quem pode abrir: a permissão das rotas, `platform:users:create_admin`"*. A `main` lista com `platform:billing:read` e marca e desmarca com `platform:users:create_admin` (`RBAC_MATRIX.md` l.160-163, arquivo-base, fonte 2 do §A1), e a Emenda 3 §1 já decidira que a janela abre em modo de leitura com `platform:billing:read`.
- **Como foi tratado:** o planejador seguiu a `main` e a Emenda 3 (Emenda 1b §3.2) e registrou a divergência sem consolidar. A janela ficou para o `B-GRUPO-GESTOR-1c` (`D-DONO-2211-GRUPO-JANELA-A`); o 1b não a entrega.
- **status:** ABERTO, a resolver no plano do `B-GRUPO-GESTOR-1c` · **gravidade:** registro (§A2), sem efeito no produto enquanto a janela não existe.
- **critério de encerramento:** o plano do `B-GRUPO-GESTOR-1c` declara quem abre a janela (leitura com `platform:billing:read`, ou só com `platform:users:create_admin`), e a escolha fica registrada aqui como resolução.
- **Dono:** o orquestrador, no plano do `B-GRUPO-GESTOR-1c`. Fechar a janela só para quem tem `create_admin` é uma linha no front e não fere o servidor, que segue como autoridade. Origem do registro: achado A1 do `porteiro-627`; registrado por `dev-628-fix2-cl` (Claude Opus).

## D-DONO-2211-COMISSAO-NO-MVP (2026-11-22 21:45 SP) — motor de comissões no MVP

- **Fato (palavras do dono):** *"claude o motor de comissoes nao pode ficar fora do mvp, como os guincheiros vao trabalhar?"*.
- **Efeito:** `B-COMISSAO-MOTOR`, `B-COMISSAO-SALDO` e a página web de Comissões entram no MVP mínimo. Às 21:46, o dono disse *"calma"*; o desenvolvimento foi interrompido antes de criar ramo ou código, sem revogar a entrada no MVP.

## D-DONO-2211-LEILAO-RAPIDO (2026-11-22 21:49 SP) — leilão entra rápido

- **Fato (palavras do dono):** *"o leilao, tem que entrar rapido"*.
- **Efeito:** o leilão vem antes dos blocos de comissão, sem pular testes, pré-revisão, junta completa nem os demais gates de dinheiro.

## D-DONO-2311-COMISSAO-DEPOIS-DO-LEILAO (2026-11-23 00:08 SP) — comissão começa depois do leilão

- **Fato (palavras do dono):** *"quando a comissão começa (recomendo logo depois do leilão);sim"*.
- **Efeito:** `B-COMISSAO-MOTOR` começa quando o leilão estiver na `main`, sem retirar braço do conserto do leilão.

## D-DONO-2311-REVENDA-NO-MVP (2026-11-23 00:08 SP) — revenda do leilão no MVP

- **Fato (palavras do dono):** *"se a revenda no leilão entra no MVP (recomendo que sim).sim"*.
- **Efeito:** o caminho de revenda após inadimplência entra no MVP em bloco próprio, `B-LEILAO-REVENDA`, depois que o leilão estiver na `main`.

## D-DONO-2311-CLAUDE-SO-ORQUESTRA (2026-11-23 08:09 SP) — Claude somente na orquestração

- **Fato (palavras do dono):** *"vc hoje so na orquestracao e tarefas selecionadas por mim"*.
- **Efeito:** durante o dia 23/11/2026, Claude e seus subagentes somente orquestram ou executam tarefas escolhidas pelo dono; os demais trabalhos seguem para braços externos ou aguardam escolha expressa.

## D-DONO-2311-CLAUDE-LIMITE-REDUZIDO (2026-11-23 10:43 SP) — Claude com limite reduzido

- **Fato (palavras do dono):** *"claude esta com limite reduzidoa priori so orquestracao e verificacao com cautela para nao estourar o limite, sendo coisa de mais passa pra outra ia"*.
- **Efeito:** durante o dia 23/11/2026, Claude e seus subagentes fazem só orquestração e verificação leve; o trabalho pesado vai para outra IA. A junta do leilão, com banco e corrida, fica na DeepSeek.

## D-DONO-2311-DIARIA-AUDIO (2026-11-23 11:46 SP) — o áudio vale como padrão da diária

- **Fato (palavras do dono):** *"O áudio vale como padrão. Pode seguir na sua recomendação. O sistema tem um teto de 6 meses e o áudio fala em 180. O que está valendo é o áudio. Também não sei a carência de 60 dias já instalado. Também eu não sei. Procure. E você pode fazer até uma tarefa. Uso de DeepSeek e o Azure para regularizar isso o mais rápido possível."*
- **Efeito:** a regra do áudio vira padrão: (R1) no período em leilão não se cobra diária; (R2) se o veículo volta ao pátio sem venda, a diária volta; (R3) o teto é de 180 diárias, regra geral para qualquer edital ou pátio, valendo o áudio e não os 6 meses do sistema; (R4) a elegibilidade começa em 60 dias. A R4 já existia na `main` desde 27/07 (#294).
- **Respostas P12 a P15 (12:06 e 12:09):** P12 = o período sem diária começa na preparação, no envio ao leiloeiro do lote (transição `AUCTION_ELIGIBLE` → `AUCTION_PREP`); P13 = o teto de 180 vale para tudo, inclusive o contrato particular; P14 = sim, tira-se a diária lançada desde o início do período de leilão; P15 = o administrador decide um a um pela lista, sem devolução automática.

## D-DONO-2311-AWS-PASSO-A-PASSO (2026-11-23 12:17 SP) — AWS só com autorização, passo a passo

- **Fato (palavras do dono):** *"na aws vc so mexe com autorizacao minha, vamos fazer passo a passo"*.
- **Efeito:** todo comando que cria, altera ou apaga algo na AWS espera a autorização do dono, um passo por vez. A leitura sem custo, para medir, continua livre. Nenhum agente roda comando na AWS por conta própria.

## D-DONO-2311-AWS-SEM-JUNTA (2026-11-23 12:24 SP) — PD e junta dispensadas, excepcionalmente, para a AWS

- **Fato (palavras do dono):** *"Claude, seguinte, excepcionalmente nessa pesquisa não preciso usar a junta, a pesquisa do custo da AWS, não preciso usar a junta. É porque não vai ter concorrência, a gente vai usar esse e pronto, tá entendendo?"*
- **Efeito:** a PD e a junta de 5 da contratação da AWS ficam dispensadas, como exceção e só para a AWS. No lugar delas valem a autorização do dono a cada passo e o custo do roteiro, mostrado antes de cada passo. A pesquisa de custo também fica dispensada, por não haver alternativa a comparar.

## D-DONO-2311-DEV-LEILAO-DEEPSEEK (2026-11-23 12:27 SP) — dev do leilão na DeepSeek

- **Fato (palavras do dono):** *"no leilao de acordo"*.
- **Efeito:** o dev da Emenda 11/11.1 vai para a DeepSeek; a conferência vai para o Azure; a junta completa do leilão fica na DeepSeek, com identidades novas e sem cruzamento. Continua valendo a regra de 03/11: sem limite nas outras casas, qualquer um verifica.

## D-DONO-2311-AWS-DESLIGAR-DIARIO (2026-11-23 12:45 SP) — a infra da AWS é desligada todo dia

- **Fato (palavras do dono):** *"Claude, lembrando que essa infraestrutura que a gente vai fazer, a gente no final do desenvolvimento vai desligar ela todos os dias, viu?"*
- **Efeito:** durante o desenvolvimento, a infra é desligada no fim de cada dia para economizar. Desligam: a API, o antivírus, o rastreador, os bancos e a NAT. Não desligam: o balanceador, o cache, os IPs, os segredos e os logs. O roteiro de desligar e ligar fica como pendência do orquestrador.

## D-DONO-2311-AZURE-TETO-ZERADO (2026-11-23 14:38 SP) — contagem do Azure zerada e teto redefinido

- **Fato (pedido do dono, sem o valor por regra de repositório público):** o dono mandou zerar toda a contagem do Azure e redefinir o teto dele.
- **Efeito executado:** o histórico de gastos do Azure foi preservado em arquivo próprio; o teto do Azure (AZ e AZC) foi redefinido para o novo valor pedido, e a contagem foi zerada.

## D-DONO-2311-AZURE-CONTAGEM-REGRESSIVA (2026-11-23 14:39 SP) — o teto do Azure conta de forma regressiva, sem margem

- **Fato (pedido do dono, sem o valor por regra de repositório público):** o dono pediu que o teto do Azure contasse de forma regressiva até acabar o uso, zerando tudo.
- **Efeito executado:** a margem foi zerada no AZ e no AZC, e o teto passou a contar de forma regressiva. A trava só barra lançamento novo; uma execução em curso pode passar do teto pelo custo dela mesma, então os lançamentos do Azure vão com mandato curto.

## D-DONO-2311-LEGADO-SO-ANALISE (2026-11-23 15:00 SP) — banco legado só em análise

- **Fato (palavras do dono):** *"o banco que eu pedi para você analisar, que você está analisando com o codex, é o banco do sistema legado que nós vamos substituir e não é para mexer nesse banco nem jogar para cima do ERP ainda, viu?"*
- **Efeito:** o banco legado fica só em análise, fora do repositório. Nenhuma carga em banco nenhum até o dono mandar. Os dumps originais seguem intocados.

## D-DONO-2311-EMENDA2-REVENDA-OPUS (2026-11-23 19:10 SP) — Emenda 2 da revenda no Opus

- **Fato (palavras do dono):** *"Não rodar emenda 2 da revenda no Fable. Usar o Opus.utra Code."*
- **Efeito:** a Emenda 2 do `B-LEILAO-REVENDA` foi atribuída a uma identidade nova no Opus, por ordem explícita do dono, em vez do modelo de topo previsto no contrato.

## D-DONO-2411-REVENDA-ESPERA-SEM-DIARIA (2026-11-24 09:58 SP) — espera da revenda continua sem diária

- **Fato (palavras do dono):** *"enquanto esta em leilao fica sem diaria sendo cobrada. nao havendo venda no leilao o carro volta para o patio e sera cobrada o valor das diarias, limitando a 180 dias totais que podem serem cobradas diarias no patio"*.
- **Efeito:** a espera da revenda após inadimplência ainda é tempo de leilão e não cobra diária. Sem venda, o veículo volta ao pátio, a diária volta a correr e o total cobrável continua limitado a 180 dias.

## D-DONO-2411-AWS-LIGADA-HOJE (2026-11-24 10:12 SP) — AWS ligada durante o dia

- **Fato (palavras do dono):** *"deixar ligada hoje"* e *"desligar à noite"*.
- **Efeito:** a AWS fica ligada durante o desenvolvimento de 24/11 e é desligada à noite pelo roteiro autorizado. A continuação da implantação espera a troca dos servidores de nome e a validação do DNS.

## D-DONO-2411-DESERTO-NO-MVP (2026-11-24 10:45 SP) — leilão sem venda entra no MVP

- **Fato (palavras do dono):** *"sim, num bloco curto do leilão logo depois da revenda (o sistema registra o leilão sem venda e devolve o veículo ao pátio, com a diária voltando até 180)"*.
- **Efeito:** nasce o bloco curto `B-LEILAO-DESERTO`, depois da revenda, para registrar o leilão sem venda, devolver o veículo ao pátio e retomar a diária dentro do teto total.

## D-DONO-2411-LEGADO-ESPERA-AWS (2026-11-24 10:45 SP) — legado espera a AWS

- **Fato (palavras do dono):** *"esperar a AWS terminar, como estava"*.
- **Efeito:** a migração do sistema legado permanece parada até a conclusão da AWS. Nenhuma análise, resposta ou mapeamento do banco do cliente entra no repositório.

## D-DONO-2411-REVENDA-COMISSAO-PARALELO (2026-11-24 10:45 SP) — revenda e comissão em paralelo

- **Fato (palavras do dono):** *"as duas em paralelo, cada uma num braço ... com junta própria cada uma"*.
- **Efeito:** `B-LEILAO-REVENDA` e `B-COMISSAO-MOTOR` seguem em paralelo, em braços separados, e cada bloco conserva sua própria revisão e junta.

## D-DONO-2411-AZURE-20 (2026-11-24 11:26 SP) — novo teto do Azure

- **Fato (palavras do dono, sem o valor por regra do repositório público):** *"apague toda regra de limite do azure"* e *"a cada uso, retire do saldo e mostre o valor"*.
- **Efeito:** a contagem anterior foi arquivada e a contagem vigente recomeçou zerada; a trava passa a respeitar o novo teto, sem margem, e o saldo é mostrado ao dono a cada uso.

## D-DONO-2411-AZURE-COBRE-CLAUDE (2026-11-24 12:44 SP) — Azure cobre o Claude

- **Fato (palavras do dono):** *"coloque o azure lhe cobrindo agora, onde for possivel, vc fica so na orquestracao. o azure esta num loop aparentemente, verificar"*.
- **Efeito:** o estado aparente de tarefa viva do Azure foi conferido e corrigido. Onde for possível, o Azure cobre a execução e o Claude fica somente na orquestração; os trabalhos em curso obedecem às regras de passagem de estado e de verificação independente.

## D-DONO-2411-REVENDA-K3-JUNTO (2026-11-24 16:28 SP) — o defeito antigo da avaliação entra no conserto da revenda

- **Fato (palavras do dono):** *"O defeito antigo da avaliação entra no conserto da revenda?  sim."*
- **Efeito:** vale a variante (a) da E2.4.1-K3: a avaliação, em qualquer estado, é recusada no edital de uma rodada que já tem resultado, pela mesma `isRoundNotNew`. Depois do conserto, só a C1 (dinheiro e diária) se refaz, com os 3 itens da K3.2. A `P-LEILAO-AVALIACAO-RODADA-COM-RESULTADO` fecha neste conserto, e não num bloco próprio.

## D-DONO-2411-DESERTO-TRAVA-MESMO-BLOCO (2026-11-24 16:28 SP) — a trava do leilão sem venda fica no mesmo bloco

- **Fato (palavras do dono):** *"O leilão sem venda: a trava fica no mesmo bloco ou num bloco seguinte? No mesmo bloco."*
- **Efeito:** a recusa de preparar ou lotear uma rodada que já tem resultado fica no bloco `B-LEILAO-DESERTO`, e não num bloco seguinte. O D3 da crítica do plano do leilão sem venda fica resolvido pelo dono.

## D-DONO-2411-REVENDA-K5-A1 (2026-11-24 17:13 SP) — avaliação da rodada fica fechada depois do resultado

- **Fato (palavras do dono):** *"Revenda (K5): depois do resultado, a avaliação da rodada fica fechada? sim"*.
- **Efeito:** vale a E2.4.2-K5.2, a (a1). A rodada com resultado fica fechada para avaliação, e a tela explica por quê; antes do resultado, a correção segue como hoje. Sai a (a2), com a tabela nova, a permissão nova e a emenda própria.

## D-DONO-2411-DESERTO-D7-A (2026-11-24 17:13 SP) — recusar o registro tardio do resultado de rodada mais antiga

- **Fato (palavras do dono):** *"Leilão sem venda (D7): recusar o registro tardio do resultado de uma rodada mais antiga? sim"*.
- **Efeito:** vale a F3b da Emenda 2 do plano do leilão sem venda: resultado só em rodada nova, com 4 recusas, LD14, LD15 e 4 mutações. Custo aceito: um veículo com rodadas registradas fora de ordem perde o caminho da sucata.

## D-DONO-2411-DNS-NA-AWS (2026-11-24 17:19 SP) — todo registro de DNS na AWS; o provedor antigo não muda

- **Fato (regra do responsável do cliente, relida pelo dono; sem nome de provedor nem de domínio):** a partir de 24/11, todo registro de DNS se faz na AWS, e nada muda no provedor antigo, que permanece como está.
- **Efeito:** a zona do provedor antigo fica intocada; registros novos e ajustes de DNS do domínio do cliente passam a ser feitos na AWS.

## D-DONO-2411-ORG-REAL-COM-TELA (2026-11-24 18:26 SP) — bloco da organização real, com tela da plataforma

- **Fato (palavras do dono):** *"(A) Fazer o bloco que grava as organizações no banco (o B-SAN3-18)... com tela para a plataforma criar, ja com as lacunas vistas no banco do sistema antigo superadas"*.
- **Correção do dono (18:28):** *"opa, se ligue que ha o grupo, o qual eh a matriz das filiais(organizacoes. estou correto?"*.
- **Efeito:** nasce o `B-PLAT-ORG-REAL` (criar, editar e suspender organização, mais o 1º administrador, com tela da plataforma), cobrindo as lacunas do banco antigo. O grupo é a matriz das filiais: cada filial é uma organização, e dentro dela ficam os pátios físicos. O banco antigo continua intocado.

## D-DONO-2411-AZURE-COBRE-RODADA (2026-11-24 18:32 SP) — o Azure cobre quem cair nesta rodada

- **Fato (palavras do dono):** *"azure cobre quem cair nessa rodada"*.
- **Efeito:** nesta rodada, um agente que cair por limite, saldo ou parada é retomado na hora no Azure, em identidade nova de sucessor. O saldo do Azure respeita o teto, e o custo é mostrado ao dono; a cadeira coberta pelo Azure fica sem cruzamento com o dev, por ordem do dono.

## D-DONO-2411-GEMINI-CLI-TETO-10 (2026-11-24 18:33 SP) — Gemini CLI entra com teto para cobrir ou fazer trabalho

- **Fato (palavras do dono, sem o valor por regra do repositório público):** *"use o gemini cli"*, com um teto em dólar para cobrir alguém ou fazer trabalhos.
- **Efeito:** o Gemini CLI entra como braço com um teto global em dólar a partir de agora, para cobrir queda e fazer trabalho; o custo e o saldo são mostrados ao dono a cada uso. Continuam valendo os limites do contrato: o Gemini é só segundo revisor e não faz design.

## D-DONO-2411-ORG-P1-P7 (2026-11-24 18:53 SP) — respostas do plano da organização real

- **Fato (palavras do dono):** *"p1=a. p2=a; p3=a, p4=ja autorizo, p5=tudo, p7= pode ate existir com autorizacao do gestor do grupo"*.
- **Efeito:** P1 = cada pátio físico vira uma filial (organização) dentro do grupo; P2 = cada filial tem a própria assinatura; P3 = só nome e grupo são obrigatórios na criação; P4 = dados da matriz no cadastro do grupo, autorizada; P5 = a suspensão corta tudo; P7 = a mesma pessoa pode administrar várias filiais, com autorização do gestor do grupo.

## D-DONO-2411-ORG-PM1-PM3 (2026-11-24 19:20 SP) — respostas finais da organização real

- **Fato (palavras do dono):** *"A, A, SIM, sim"*, respondendo à PM1, à PM2, à PM3 e à confirmação do gestor, nessa ordem.
- **Efeito:** PM1 = a diária durante a suspensão continua devida e é lançada na reativação; PM2 = a mensalidade e o aviso de pagamento continuam na filial suspensa; PM3 = autorizada a migração aditiva da tabela de pedidos do `B-GRUPO-ADMIN-FILIAIS`; gestor = pode autorizar a si mesmo para administrar várias filiais.

## D-DONO-2411-ORG-LOTE-E-QM4 (2026-11-24 19:50 SP) — o lote da tela da organização real aprovado e a QM4 respondida

- **Fato (palavras do dono):** *"sim"* (19:50, ao lote da tela) e, para a QM4, a nota literal: *"o fluxo eh criar grupo, depois organizacao. uma organizacao so nasce se tiver um grupo"* (19:53).
- **Efeito:** a maquete do lote da tela vai para `screen-refs/` no PR-b. Para a QM4, vale criar o grupo antes da organização: uma organização só nasce se tiver um grupo; o item `group` não entra em `setup.missing[]`, e o C12 se escreve assim.

## D-DONO-2411-ORG-QM1-QM3 (2026-11-24 19:54 SP) — respostas QM1, QM2 e QM3 da organização real

- **Fato (respostas do dono, pelo seletor do Estado):** QM1 = (b); QM2 = (b); QM3 = não.
- **Efeito:** QM1 = a linha abre o detalhe logo abaixo, no padrão de `D-PADRAO-BLOCOS-CLICAVEIS` (muda o §5.2 do plano; +3 a 4 h no PR-b). QM2 = o nome é único só dentro do grupo (a trava de nome é grupo + nome normalizado; o C10 prova os dois lados). QM3 = os planos mantêm os nomes do cadastro (o PR-b alinha a tela de módulos ao cadastro, sem tradução própria). O PR-a não tem mais trava.

## D-DONO-2411-ORG-E13-ARGON (2026-11-24 ~21:00 SP) — o Argon escreve a Emenda 1.3, e a crítica fica com outra casa

- **Fato (palavras do dono, no chat):** *"(d) O Argon escreve a emenda, e a crítica fica com outra casa"*.
- **Efeito:** a Emenda 1.3 do plano do `B-PLAT-ORG-REAL` (só a barreira do teste de corrida C10) foi escrita pelo Argon, e a crítica ficou com outra casa. Exceção declarada à leitura de que plano é escrito pelo Claude: o Claude estava com limite baixo e a cota de terceiros do Antigravity tinha acabado. A emenda foi provada por execução num banco próprio antes de gravada, e a hipótese sobre a barreira se confirmou.

## D-DONO-2511-APP-WEB-CLOUDFRONT (2026-11-25 ~10:45 SP) — o app web é servido pelo CloudFront

- **Fato (palavras do dono, sobre o app web):** *"Eu quero usar o Claude Front mesmo"* (o CloudFront, como o dono se referiu).
- **Efeito:** a Fase 4 do roteiro da AWS segue pelo CloudFront, que é a escolha do roteiro (bucket privado como origem, HTTPS próprio e cópia perto do usuário), e não pela alternativa de servir o app pelo balanceador que já existe. O dono pediu o texto do que foi feito e do erro que tinha bloqueado o passo, para repassar ao responsável do cliente; foi entregue no chat, sem identificador.

## D-DONO-2511-CLAUDE-SO-ORQUESTRA-REFORCO (2026-11-25 11:23 SP) — reforço: o Claude só orquestra, sem subagente

- **Fato (palavras do dono):** *"pare. vc so pode orquestrar"*.
- **Reforço anterior, sem id próprio (2026-11-24 ~19:57 SP):** *"vc so na orquestracao ou comandos meus. limite baixo"* (reforço da `D-DONO-2411-AZURE-COBRE-CLAUDE`).
- **Efeito:** reforça a `D-DONO-2311-CLAUDE-SO-ORQUESTRA`: o Claude fica somente na orquestração e não sobe subagente sem o "pode" do dono. Na prática, o revisor de telas da J-641 (subagente) foi parado no meio, os processos dele foram mortos, o registro do worktree removido e o parecer parcial marcado SEM PARECER, para a cadeira C3 não esperá-lo nem usá-lo como veredito; a C3 mediu o painel pelo próprio item 3. Lição registrada: nenhum subagente do Claude sem autorização do dono.

## D-DONO-2511-JUNTA-641-CODEX6 (2026-11-25 ~14:20 SP) — as cadeiras da J-641 vão para os Codex, com identidade nova

- **Fato (palavras do dono):** *"Códex 6 com identidade nova"*.
- **Efeito:** com a DeepSeek indisponível, as 3 cadeiras da J-641 tinham caído (o inspetor já tinha dado LIBERADO e o parcial estava gravado). Elas passam aos Codex como sucessoras pelo P3 — cada sucessor re-executa a evidência do caído —, com identidade nova. A conta 6 foi a do dev do bloco, e o dono a autorizou a votar; o cruzamento é declarado na ata e em cada voto. Leitura do orquestrador, declarada como tal: a cadeira C2 foi para a conta 7, sem relação com o bloco, para não enfileirar as 3 numa conta só.

## D-DONO-2511-JUNTA-642-DEEPSEEK (2026-11-25 ~16:15 SP) — as cadeiras da J-642 na DeepSeek

> **Id dado pelo redator do registro:** o REGISTRO gravou a decisão sem id. Ela entra aqui porque muda a composição de uma junta e ajusta a `D-DONO-2211-J2S-CADEIRAS-CLAUDE` para este caso (§A2, sem consolidação silenciosa).

- **Fato (palavras do dono):** *"Claude, DeepSeek no grau. Vamos a ele?"* (a DeepSeek tinha sido recarregada).
- **Efeito:** o inspetor e as 3 cadeiras da J-642 rodam na DeepSeek, no lugar do Claude Opus que o §12 do plano previa pela regra de 22/11. Ajusta a `D-DONO-2211-J2S-CADEIRAS-CLAUDE` para esta junta, declarado na base da J-642. Cruzamento declarado: o plano é do Claude e as Emendas 1.3 a 1.3.2 são do Argon; o código é do Codex (contas 6 e 7) e do Argon; a DeepSeek não escreveu nada.

## D-DONO-2511-QWEN-BRACO-2-3 (2026-11-25 ~18:30 SP) — o Qwen entra como braço, com 2 a 3 tarefas em paralelo

- **Fato (palavras do dono):** *"instale a extensao oficial"* (a extensão do Qwen no editor), *"os dados do Qwen"* (o Qwen no painel) e *"Claude, seu limite com o qwen é 2 a 3 tarefas."*.
- **Efeito:** o Qwen entra como braço de trabalho, por assinatura (modelo de topo da casa, nível menor declarado), com perfil próprio e a chave fora do repositório, só em variável de usuário. Exceção à regra de uma tarefa por braço: até 2 a 3 tarefas em paralelo, só para o Qwen. O painel do orquestrador passa a mostrar o Qwen no padrão das outras IAs (nome, limite da assinatura, o que faz e a meta), dentro da assinatura. Estreou na auditoria do achado grave da J-642 e nas críticas do plano do `B-AUTH-LOGIN-PLATAFORMA` e da Emenda 1.2.

## D-DONO-2511-USUARIO-COM-PAPEL (2026-11-25 ~19:04 SP) — cadastro de usuário só com papel definido

- **Fato (palavras do dono):** *"pode ler o banco de produção pelo túnel e a pergunta do [Qwen] é não fazer nada, mas os usuários quando forem cadastrados tem que ter os papéis definidos, critério para cadastro"*.
- **Efeito:** o cadastro de usuário só acontece com o papel definido, na mesma transação; sem papel, o ato é recusado e nada é gravado. Vira critério de aceite do cadastro, para a Emenda 1.4 do `B-PLAT-ORG-REAL` e para o bloco `B-AUTH-LOGIN-PLATAFORMA`. A pergunta opcional da auditoria do #642 (responder um 503 próprio quando os papéis globais não estão provisionados) não entra, pela resposta do dono. A leitura do banco de produção pelo túnel foi autorizada e feita só em leitura, com a transação desfeita no fim: os papéis globais existem em produção, e o risco de a 1ª organização real falhar por falta de papel não existe.

## D-DONO-2511-COBRANCA-AGENDADA (2026-11-25 ~20:00 SP) — a Cobrança da plataforma: o canal e os 2 quadros, agendados sem data

> **Nota de rastreabilidade:** a fonte gravou esta decisão com o texto "vai no próximo registro"; o #643 fechou antes dela, e ela entra neste registro.

- **Fato (palavras do dono, sobre a tela da Cobrança da plataforma):** *"agenda isso aí, deixa documentado, depois nós vamos fazer"*.
- **Efeito:** ficam agendados, sem data: (1) **ligar o canal de cobrança** — o provedor de pagamento e nota, conta e credenciais no cofre de segredos e webhooks; serviço externo pago continua pedindo decisão do dono antes (`P-ASS-CANAL-DESLIGADO`); (2) **os 2 quadros "ainda não vem do servidor"** da Cobrança: "Cobranças por forma" (`P-ASS10C-FORMA-DA-COBRANCA`) e "Demonstrativos por mês e situação" (a série mensal no servidor; pendência nova `P-COBRANCA-DEMONSTRATIVOS-POR-MES`, dono: um bloco de backend pequeno). O aviso das 2 organizações fictícias sai com o PR #642.

## D-DONO-2511-MARCA-PATIOSUL (2026-11-25 ~20:05 SP) — o nome do sistema é Pátio Sul ERP e as cores seguem os logos

- **Fato (palavras do dono):** *"O nome do sistema vai ser Pátio Sul agora, Pátio Sul ERP"*; *"o sistema vai ter que ser mudado as cores para ficar com os logos"*; *"É interessante nós termos três modelos de cores do sistema. Num seletor, que vai ser possível trocar as aparências."*
- **Efeito:** o nome do sistema passa a ser **Pátio Sul ERP**. As cores do sistema mudam para acompanhar os logos da marca, e o sistema passa a ter 3 modelos de cor num seletor — encaixa no `D-APARENCIA-POR-USUARIO` (aparência pessoal em Configurações) e no `D-TELAS-SAEM-COM-TRES`. Medido: a marca hoje está concentrada em `frontend/src/brand/` (18 arquivos no web, 5 no app, 7 no backend). Os arquivos-base de design ainda descrevem a paleta antiga ("azul industrial") contra esta decisão — conflito §A2 registrado, não consolidado, e pendência `P-MARCA-DESIGN-SYSTEM`.

## D-DONO-2511-QWEN-MAQUETE-LOGIN (2026-11-25 20:10 SP) — exceção do dono: o Qwen monta as maquetes do login

- **Fato (palavras do dono, ordem direta):** *"Você vai pedir para que o qwen montar a tela de login seguindo as cores dos logos das imagens. Pode tirar o botão Google, que não estamos usando. Peça para o qwen montar a tela de login do app web e a tela de login do app mobile. Fazer essas duas maquetes. Seja bem detalhista nos prompts."*
- **Efeito:** exceção do dono à regra "design só no Claude" (`D-DESIGN-SO-CLAUDE`): as maquetes do login do app web e do app mobile são montadas pelo Qwen, como HTML estático fora do repositório, com o nome Pátio Sul ERP, as cores dos logos, sem o botão "Entrar com Google", os 3 modelos de cor com seletor, os estados obrigatórios (inclusive a escolha da organização e a troca de senha), cada logo só sobre fundo da mesma cor (os PNG não têm transparência), contraste AA e o quadro de fora da tela. Em 25/11 20:12 o dono passou o contexto da página pública de login do sistema que o cliente usa hoje (*"pega o contexto"*; baixada só a página e as imagens, sem login e sem banco), e as duas maquetes foram relançadas com essa referência: preferir o logo transparente sobre fundo escuro ou colorido, uma das 3 paletas conversando com a identidade atual e o português corrigido.

## D-DONO-2511-AUTH-E1-RESPOSTA-A (2026-11-25 20:39 SP) — a leitura do catálogo de produção autorizada, só leitura

> **Id dado pelo redator do registro:** a resposta chegou pelo artefato de perguntas (`auth-e1-p1` = A), sem id próprio na fonte.

- **Fato:** o dono respondeu **A** à pergunta do plano do `B-AUTH-LOGIN-PLATAFORMA`: autoriza ler o catálogo de produção agora, só as 2 consultas do pré-voo, somente leitura; qualquer escrita pede um novo "pode".
- **Efeito:** a leitura foi feita em 25/11 21:51 pelo túnel, só leitura (`BEGIN READ ONLY … ROLLBACK`; túnel fechado no fim e porta conferida fechada): a conexão do próprio app tem o contexto de organização vazio; as tabelas `users`, `local_auth_credentials`, `auth_identities`, `auth_identity_links` e `auth_identity_link_events` estão com segurança de linha ligada **e forçada**, com dono administrativo, e o papel de runtime não é dono nem membro do dono; `tenants` sem segurança de linha, como o modelo prevê. **Conclusão medida:** a produção ESTÁ com a trava de isolamento das migrações, e a hipótese "tabelas sem a trava forçada" (a que explicaria o 200 com a saúde "inativo") NÃO vale para a produção; a causa da saúde "inativo" continua em apuração (`P-AUTH-HEALTH-LOGIN-SEM-ORG-INATIVO`). Os passos seguintes do pré-voo (definição, dono e configuração da função, políticas, papéis e privilégios no esquema), também só leitura, esperam um novo "pode" do dono.

## D-DONO-2511-MARCA-BOTAO-ENTRAR (2026-11-25 20:56 SP) — o botão do login diz "Entrar"

- **Fato (palavras do dono, respondendo à pergunta 1 das maquetes):** *"1 entrar"*.
- **Efeito:** o botão de confirmação do login diz "Entrar", no web e no celular.

## D-DONO-2511-MARCA-APARENCIA-PADRAO-C (2026-11-25 20:56 SP) — a aparência de fábrica é a C (Grafite)

- **Fato (palavras do dono, respondendo à pergunta 2 das maquetes):** *"2 c"*.
- **Efeito:** a aparência de fábrica é a C, Grafite; cada usuário troca a sua em Configurações quando o seletor existir (`P-APARENCIA-POR-USUARIO`). As 2 maquetes do login, que abriam na A, foram ajustadas para abrir na C.

## D-DONO-2511-MARCA-LOGO-SEM-SITE (2026-11-25 20:56 SP) — pedir o logo horizontal sem a linha do site

- **Fato (palavras do dono, respondendo à pergunta 3 das maquetes):** *"3 pedir a versão sem o site e, até ela chegar, usar o logo como está"*.
- **Efeito:** pedir à marca uma versão do logo horizontal sem a linha do site e, até ela chegar, usar o logo como está. Pendência nova `P-MARCA-LOGO-SEM-SITE` (dono: o dono, que pede à marca).

## D-DONO-2511-MARCA-ABERTURA-ICONE (2026-11-25 20:56 SP) — a abertura do app usa o ícone

- **Fato (palavras do dono, respondendo à pergunta 4 das maquetes):** *"4 icone"*.
- **Efeito:** a abertura do app usa o ícone do caminhão num quadrado escuro, nas 3 aparências.

## D-DONO-2511-MARCA-CORES-NO-SISTEMA-TODO (2026-11-25 21:46 SP) — as 3 aparências de cor valem para o sistema todo

- **Fato:** o dono respondeu **sistema** à pergunta `marca-w4` no artefato.
- **Efeito:** as 3 aparências de cor valem para o sistema todo, como preferência pessoal de cada usuário em Configurações (`D-APARENCIA-POR-USUARIO`, `D-TELAS-SAEM-COM-TRES`).

## D-DONO-2511-MARCA-TELAS-AZUIS-PELOS-TOKENS (2026-11-25 21:46 SP) — as telas azuis passam para a marca nova pelos tokens

- **Fato:** o dono respondeu **tokens** à pergunta `marca-w5` no artefato.
- **Efeito:** as telas que já têm as 3 aparências em azul passam para a marca nova pela base de cores (tokens), sem refazer o desenho. Depois, a emenda do `DESIGN_SYSTEM.md`, da biblioteca de componentes e da skill de UI/UX — `P-MARCA-DESIGN-SYSTEM`.

## D-DONO-2511-CONTA-BLOQUEADA-DEPOIS-DA-ORG (2026-11-25 21:46 SP) — "Conta bloqueada" só depois da escolha da organização

- **Fato:** o dono respondeu **sim** à pergunta `marca-w6` no artefato.
- **Efeito:** o estado "Conta bloqueada" do login aparece só depois da escolha da organização, nunca antes.

## D-DONO-2511-MARCA-C-CARTAO-GRAFITE (2026-11-25 21:46 SP) — na aparência C, o cartão do formulário é grafite

- **Fato:** o dono respondeu **grafite** à pergunta `marca-w7` no artefato.
- **Efeito:** na aparência C, o cartão do formulário é grafite na web e no celular (na web estava branco; a divergência foi achada na conferência das maquetes e ajustada).

## D-DONO-2511-LOGIN-ORG-PELO-SERVIDOR (2026-11-25 21:46 SP) — no login, o servidor resolve a organização

- **Fato (palavras do dono, sobre a pergunta `marca-w3`):** *"Foi decidido que quem faz login não escolhe a organização. o servidor que concedia o acesso, o guincheiro nao ver organizacao, so recebe os chamados. os outros perfis que tem usuario habilitados em mais de uma organizacao sao os que esta regra poderia ser aplicada"*.
- **Efeito:** no login, o servidor resolve a organização. O guincheiro nunca vê escolha de organização (no app, a tela de escolha sai); a escolha só pode existir para os outros perfis com usuário habilitado em mais de uma organização — para esses, fica aberto se a lista é simples ou rica. A maquete do celular perdeu o estado "Escolha da organização"; a web manteve a escolha só para perfis habilitados em mais de uma organização, com nota.

## D-DONO-2711-PLANO-RETOMADA-APROVADO (2026-11-27 12:10 SP) — o plano de retomada aprovado

> **Id dado pelo redator do registro:** a aprovação veio no chat, sem id próprio na fonte.

- **Fato (palavras do dono):** em 27/11 09:43, *"Você caiu por limite, passou um dia dormindo, agora eu quero retornar. […] Faça um plano e me retorne. Não comece nada sem minha [autorização]."*; em 09:58, *"pomece a fase 0"*; em 12:10, *"aprovo"* (o plano de retomada, fases 1 a 4).
- **Efeito:** a retomada acontece em fases. A fase 0 (só medição e limpeza) foi feita às 10:04: a conferência do ajuste das maquetes do login, a limpeza da rodada (bancos descartáveis e worktrees mortos), o checklist do roteiro e o artefato de estado atualizados. As fases 1 a 4 do plano de retomada foram aprovadas às 12:10; nada foi lançado antes da autorização do dono.

## D-PLANOS-MODULOS-PORTA-REAL (2026-11-27 17:45 SP) — a plataforma liga e desliga área de organização SEM assinatura, com trilha; com assinatura, quem manda é o plano

- **Fato (decisão do dono):** em 27/11/2026, às 17:45 (São Paulo), na página de decisões, a pergunta `modulos-p1` do plano do `B-PLANOS-MODULOS` — a P1: como ligar só Ordens de Serviço na primeira organização real, sem assinatura — foi respondida **A**. Transcrição do orquestrador no mandato do dev, declarada (§A6): a porta `PATCH /platform/tenants/:id/modules` grava de verdade só para organização SEM assinatura, com trilha; com assinatura segue 409.
- **O que a opção A diz (plano do bloco, §1):** a plataforma liga e desliga área de organização sem assinatura, com trilha; com assinatura em vigor, quem manda é o plano; o pacote completo vem com a assinatura, que substitui a lista inteira quando chega; nenhum mapa de código trava Ordens de Serviço ou Pátios em plano nenhum; sem banco novo. As opções B (campo "plano" na organização, fora da assinatura), C (pôr a organização numa assinatura, que é cobrança) e D (o script de provisionamento de 11/11, que liga tudo em todas) ficaram fora.
- **Substitui a `D-B-SAN3-18-PORTA-DE-MODULO` no ponto do 409:** o 409 `module_change_requires_subscription` fica só para organização com assinatura em vigor (`valid_to` nulo ou no futuro). O motivo da recusa de 11/11 — "uma porta real exige o console de organizações persistido" — caiu no #642, que pôs o console no banco.
- **Efeito no código (`B-PLANOS-MODULOS`):** o mapa de código `modulesByPlan` sai (ele tratava toda organização como do plano inicial e mostrava "bloqueado pelo plano" sem plano nenhum); a leitura de módulos diz `disabled` sem assinatura e `blocked_by_plan` só com assinatura; o validador recusa corpo fora da forma (400) e chave fora do catálogo, inclusive apelido (422), e nunca transforma corpo inválido em lista vazia; a escrita é uma transação só, com a trilha em `platform_audit_logs` (`organization.modules_changed`) e em `audit_logs` da organização (`tenant.modules_changed`). Nenhuma rota, permissão, tabela ou migração nova; a permissão segue `platform:modules:manage`.
- **Leituras do plano, declaradas (§A6) e mantidas:** L1 — a lista ligada à mão é substituída quando a assinatura é atribuída (provado no D7 de `tests/planos-modulos-porta-db.test.ts`); L3 — em modo memória o console e o gate usam armazéns diferentes (`P-PLANOS-MODULOS-MEMORIA-DOIS-ARMAZENS`).
- **Para o item 27:** depois da publicação, a primeira organização real, sem assinatura, recebe só Ordens de Serviço por esta porta, pelo roteiro do plano (§9). O roteiro é ato do orquestrador, fora deste PR.
- **Ajustes de terreno medidos pelos devs, registrados aqui para não serem silenciosos (§A2):**
  - Emenda 1 do plano (medida pelo `dev-planos-modulos-qw`): a 1ª instrução da transação é o contexto de RLS da organização e o `FOR UPDATE` vem logo depois — o ratchet `tests/san3-05-acessos-de-plataforma-guard.test.ts` só absolve o `tx` com o setter primeiro. O invariante (a assinatura é lida depois do contexto, na mesma transação) não muda.
  - Achado do `dev-planos-cl`, que **pede emenda**: o plano limita `tests/san3-05-leituras-de-plataforma-db.test.ts` às 2 etiquetas (l.149-150), mas etiqueta FORCE sem cenário deixa o T11e vermelho ("FORCE enumerado != diferenciais executados") e etiqueta `SEM-FORCE` com tabela FORCE deixa o T11g vermelho. As 2 rotas de módulos ganharam etiqueta `FORCE-POR-TENANT` E um cenário próprio no laço do T11 (super × papel sem bypass): a organização com assinatura recusa 409 e a sem assinatura grava, com a trilha. Se a emenda não vier, a volta é tirar o cenário e as 2 etiquetas.
  - Nota do orquestrador ao plano (27/11 19:26): pela `D-DONO-1611-SUITES-REGRA-FIXA` (regra do dono, acima do PROIBIDO do plano), a suíte `-db` nova `tests/planos-modulos-porta-db.test.ts` entra no fim da lista `SUITES=` do job `backend-postgres` de `.github/workflows/ci.yml`, só essa linha e o comentário de praxe; o resto de `.github/**` segue PROIBIDO.
## D-EVIDENCIA-DURAVEL (2026-11-27 17:45 SP) — a foto do app vai para o armazenamento durável, e produção não sobe sem ele

> **Id dado pelo plano do bloco** `B-EVIDENCIA-DURAVEL` (Fable, com a Emenda 1 e a nota do orquestrador sobre o `reset`, fora do repositório). Registro escrito pelo dev do bloco (`dev-evidencia-cl`, Claude Opus 5.5, declarado).

- **Fato:** o dono mandou abrir o bloco em 27/11 17:45 (o plano registra a palavra: "abrir"), na recomendação que ele já tinha aprovado, nas palavras do plano: "o mesmo armazenamento dos anexos, com trava de boot que recusa produção sem ele". Fecha a `P-UPLOAD-ARMAZENAMENTO-EFEMERO` (GRAVE): a foto ia para o diretório temporário do servidor e sumia no reinício, depois de a rota responder `stored` e o app apagar a cópia dele.
- **Desenho:** a foto grava pelo provedor da D-014 (o mesmo dos anexos de OS; S3 em produção), com a organização do ATOR no primeiro segmento da chave, a OS só do recibo do servidor (e só quando o recibo é da OS), e o usuário e o código da evidência no nome do objeto, para o bloco do índice religar. A rota só responde `stored` depois de o provedor confirmar; falha do provedor, ou produção sem armazenamento durável, responde 503 `evidence_storage_unavailable`, e o app mantém a foto. Antivírus antes da gravação, como já era. A trava de boot `G-STORAGE-DURAVEL` (sem válvula) recusa produção sem o S3 durável, para os 6 tipos de envio; a regra é uma só (`src/config/storage-durability.ts`), a mesma do portão do comprovante (#525). Sem tabela nova, sem variável nova na AWS (o P0 do orquestrador, só leitura, conferiu a definição de tarefa em 27/11 18:38).
- **Leituras do planejador, declaradas (§A6), que o dono pode desfazer numa linha:** (1) a trava vale para os 6 tipos de envio, não só para a evidência; (2) o compose de validação local aponta para o S3 com bucket marcador e deixa de gravar anexo em disco (a alternativa seria uma chave que desliga a trava, que é o defeito com outro nome); (3) a versão do contrato do upload não muda; (4) o metadado em memória (`P-EVIDENCIA-METADADO-EM-MEMORIA`) não segura o item 27.
- **Leitura do orquestrador, declarada (§A6), a partir da medição do dev (P-DEV-1):** o `reset` dos testes apaga a raiz em texto configurada, zera a trilha e o scanner e MANTÉM a costura, porque os 4 arnês antigos configuram e logo depois chamam o `reset`, antes do envio. O "depois limpa a costura" do plano fica superado neste ponto.
- **Pendências novas:** `P-EVIDENCIA-METADADO-EM-MEMORIA` (GRAVE, dono `B-EVIDENCIA-INDICE`), `P-STORAGE-FORCE-PATH-STYLE-COERCE` (BAIXA) e `P-KPI-REFERENCIA-PROVEDOR-EVIDENCIA` (BAIXA); apenso na `P-SYNC-OS-RECIBO-EM-MEMORIA`.

## D-DONO-2711-LOGIN-APROVADO-GRAFITE-CARTAO-BRANCO (2026-11-27 13:1x SP) — o login aprovado: a Grafite com o cartão branco

> **Id dado no registro de fora do repositório (pelo orquestrador) e adotado pelo redator desta entrada (`dev-marca-cl`), declarado:** a aprovação veio no chat, com duas imagens, sem id.

- **Fato (palavras do dono, com as duas imagens da tela de login: a web no computador e a web a 390 px):** *"essas telas foram aprovadas, temos que bolar mais duas na mesma vibe, as aprovadas + uma branca + uma preta, nada com o icone preto destonando no meio do fundo branco"*.
- **Efeito:** a tela de login aprovada é a aparência C (Grafite) da maquete `login-web-patiosul.antes-ajuste.html` (fora do repositório): fundo `#3A3E3E`, o painel da marca em degradê grafite com a brasa e o filete, e o cartão BRANCO (`#FFFFFF`). Ficam aceitos os detalhes da maquete aprovada: o rótulo "E-mail", o recado ao administrador no "Esqueci minha senha" e a lista simples de organizações. **Supera** a `D-DONO-2511-MARCA-C-CARTAO-GRAFITE` (25/11, cartão grafite), porque a imagem aprovada tem o cartão branco (conflito C5 da `C-MARCA-LOGIN-SIDEBAR`, abaixo). A referência versionada é `docs/claude-code-handoff/screen-refs/login-patiosul.reference.html`, com o logo sem a linha do site (conflito C4).

## D-DONO-2711-LOGIN-MAIS-BRANCA-E-PRETA (2026-11-27 13:1x SP; aprovadas às 16:46:54) — mais duas cores no login: a Branca e a Preta

> **Id dado no registro de fora do repositório (pelo orquestrador) e adotado pelo redator desta entrada (`dev-marca-cl`), declarado.**

- **Fato (palavras do dono, a mesma mensagem):** *"temos que bolar mais duas na mesma vibe, as aprovadas + uma branca + uma preta, nada com o icone preto destonando no meio do fundo branco"*. As duas foram montadas na maquete `login-v2-patiosul.html` (fora do repositório; aparências 2 e 3) e aprovadas pelo dono na página de decisões, resposta `login-v2-aprova` = "as-duas" (16:46:54).
- **Efeito:** o login sai com as 3 cores do sistema: Grafite (de fábrica, `D-DONO-2511-MARCA-APARENCIA-PADRAO-C`), Branca e Preta. O cartão é branco nas três; mudam o fundo, o painel da marca e o logo. Na Branca, o logo de letras pretas entra sem moldura, misturado ao fundo claro (resposta `login-v2-q2`). As 3 são cores do SISTEMA, não 3 desenhos de tela (reconciliação com a `D-DONO-2011-UMA-TELA-POR-LOTE`: conflito C14, abaixo). Os valores de cada cor estão no `DESIGN_SYSTEM.md`, seção "Marca Pátio Sul ERP".

## D-DONO-2711-SIDEBAR-MODELO-VIDEO (2026-11-27 14:2x SP) — a sidebar desta fase é a do vídeo aprovado

> **Id dado no registro de fora do repositório (pelo orquestrador) e adotado pelo redator desta entrada (`dev-marca-cl`), declarado.**

- **Fato (palavras do dono; o caminho da pasta vai abreviado):** *"em ~\Downloads\erp existe modelo.sidebar.mp4 com o modelo da sibebar aprovada para essa fase, verifique as telas de login aprovadas, estude o esquema de cores do sistema antigo, e faca uma maquete das telas da plataforma com esses novos engedientes, faca do login ate as telas da plataforma, quero ver como fica, analise a sidebar e suas divisoes, seus grupos de acoes, quero participar das decisoes de divisao destes botoes"*.
- **Efeito:** o vídeo `modelo.sidebar.mp4` (7,7 s, 288 × 624; fora do repositório) é o modelo aprovado da sidebar nesta fase: painel de vidro escuro, solto da borda; em cima, o nome, o sino com contador e o botão de recolher; quem entrou e a busca; grupos com rótulo pequeno; a tela atual numa faixa de cor cheia; contadores vermelhos; o Sair no fim, no grupo geral; recolhida, um trilho de ícones. Os quadros do vídeo NÃO entram no repositório (produto de terceiro, com foto de pessoa). A maquete das telas da plataforma nesse modelo foi montada por um Claude (`D-DESIGN-SO-CLAUDE`), fora do repositório. O contrato foi emendado nos dois espelhos (§4 e §11 item 7): conflitos C1 e C2, abaixo.

## D-DONO-2711-DIVISAO-DOS-BOTOES-COM-O-DONO (2026-11-27 14:2x SP) — a divisão dos botões da sidebar se decide com o dono

> **Id dado no registro de fora do repositório (pelo orquestrador) e adotado pelo redator desta entrada (`dev-marca-cl`), declarado.**

- **Fato (palavras do dono, a mesma mensagem):** *"analise a sidebar e suas divisoes, seus grupos de acoes, quero participar das decisoes de divisao destes botoes"*.
- **Efeito:** os grupos e os botões da sidebar não são decididos pelo orquestrador nem pelo planejador: vão ao dono como pergunta. Foram as 9 perguntas `sb-01` a `sb-09`, respondidas em 27/11 entre 16:11 e 16:14 (`D-DONO-2711-MARCA-RESPOSTAS`, abaixo).

## D-DONO-2711-LEGADO-ADIADO (2026-11-27, até 16:24 SP) — o banco legado fica para depois; o login novo e a sidebar vão para o que está em produção

> **Id dado no registro de fora do repositório (pelo orquestrador) e adotado pelo redator desta entrada (`dev-marca-cl`), declarado:** a decisão veio no chat, sem id. Naquele registro, a segunda frase tem também o id `D-DONO-2711-LOGIN-E-SIDEBAR-EM-PRODUCAO`; aqui as duas frases ficam numa entrada só, porque são uma mensagem só.

- **Fato (palavras do dono; o vocativo do início foi omitido):** *"o legado vamos adiar. Vamos fazer o login novo e a sidebar no que nós já temos em produção."*; e, às 16:50, *"respondi às perguntas lá no artefato. Vamos deixar o banco legado por fora. Vamos tratar esses assuntos primeiro."*
- **Efeito:** o plano de adequação ao banco legado fica adiado: as 9 perguntas dele e a crítica independente saíram da fila de decisões, e nenhum bloco do legado começa até a ordem do dono. O login novo (as 3 cores) e a sidebar do vídeo vão para o sistema que já está em produção. **Leitura do orquestrador, declarada (§A6):** "em produção" é o web; o app de campo (Flutter) fica como próximo passo. Daí nasce o bloco `B-MARCA-LOGIN-SIDEBAR`.

## D-DONO-2711-MARCA-RESPOSTAS (2026-11-27 16:10 a 16:47 SP) — as 13 respostas do login e da sidebar

> **Id dado pelo redator desta entrada (`dev-marca-cl`), declarado:** as respostas vieram pela página de decisões do dono (fora do repositório; só o dono grava), cada uma com o id da pergunta e a hora; a fonte não deu id ao conjunto.

- **Fonte:** a página de decisões do dono, transcrita pelo orquestrador no registro de fora do repositório e no plano do `B-MARCA-LOGIN-SIDEBAR` (Emenda 1). Às 16:50 o dono avisou: *"respondi às perguntas lá no artefato."*
- **As respostas, com a hora de São Paulo:**

| Pergunta | O que decide | Resposta do dono | Hora |
|---|---|---|---|
| `login-v2-aprova` | a Branca e a Preta | "as-duas": aprovadas a Branca e a Preta | 16:46:54 (versão 2 da resposta) |
| `login-v2-q1` | o "(aprovada)" no seletor | "sem": os rótulos ficam "Grafite", "Branca" e "Preta" | 16:46:58 (versão 2) |
| `login-v2-q2` | o logo na Branca | "pretas": o logo de letras pretas, sem moldura, até vir o logo certo | 16:10:34 |
| `login-v2-q3` | o logo na abertura do app | "inteiro": o logo inteiro na abertura do app de campo | 16:10:43 |
| `sb-01` | os grupos do menu da plataforma | "A", por assunto | 16:11:06 |
| `sb-02` | as 4 telas sem dado | "esconder" (ver a nota abaixo) | 16:12:39 |
| `sb-03` | a cor do item ativo | "amarelo" | 16:12:49 |
| `sb-04` | a busca e o sino | "sidebar" | 16:13:11 |
| `sb-05` | o nome e o Sair | "topo": o nome em cima e o Sair no fim | 16:13:37 |
| `sb-06` | quais botões têm contador | os 4: "org, cob, saude e sino" | 16:13:55 |
| `sb-07` | a sidebar solta ou colada | "flutua": solta da borda | 16:14:06 |
| `sb-08` | o nome "Cloud Billing" | "custo": o rótulo na tela passa a "Custo da nuvem" | 16:14:14 |
| `sb-09` | as cores do banco antigo | "print": o dono manda um print do sistema antigo | 16:14:31 |

- **A `sb-02`:** a resposta é "esconder", com a nota literal do dono *"mostrar um seletor para a e b"*. A pergunta de confirmação da nota está aberta no cartão `sb-02-seletor` da página de decisões, sem resposta (conflito C15, abaixo).
- **O que as outras respostas mudam (plano do bloco, Emenda 1):** `login-v2-q3` é do bloco do app de campo e não muda o web. `sb-01`: o menu do console da plataforma por assunto (Início, Clientes, Dinheiro, Sistema; o Sair à parte, no grupo Geral); no shell da organização, os grupos de hoje ficam. `sb-03`: o item ativo em amarelo `#FDC300`, com texto `#1A1A1A`. `sb-04`: a barra de cima sai, e a busca e o sino vão para a sidebar. `sb-06`: só entra contador com número real (regra C11): o das organizações aguardando ativação e o ponto da saúde entram; a cobrança vencida e o sino do console viram `P-PLAT-CONTADOR-COBRANCA-VENCIDA` e `P-PLAT-AVISOS-SEM-FONTE`. `sb-07`: a sidebar solta, de vidro, com o conteúdo num cartão claro. `sb-08`: a troca do rótulo vai num PR próprio e pequeno; a rota, as chaves técnicas e o nome dos arquivos não mudam. `sb-09`: nenhum código agora; se o print mostrar cor diferente, entra uma emenda só de valores de token.

## C-MARCA-LOGIN-SIDEBAR (registro de CONFLITO, §A2, 2026-11-27) — os 17 conflitos do plano do `B-MARCA-LOGIN-SIDEBAR`

> **Id dado pelo redator desta entrada (`dev-marca-cl`), declarado.** No registro de fora do repositório, os conflitos C1 e C2 apareciam como `C-SIDEBAR-MODELO-2711`. Fonte: o plano do bloco (fora do repositório; seção 3, conflitos C1 a C11, e Emenda 2, conflitos C12 a C17) e a nota do orquestrador de 27/11 18:07.

- **Regra aplicada (§A2):** todos os lados ficam registrados antes de consolidar; onde a decisão do dono resolve, vale a decisão do dono (§A1); o que está aberto fica aberto.

| # | De um lado | Do outro | Como fica |
|---|---|---|---|
| C1 | `CLAUDE.md` e `AGENTS.md`, §4: "sidebar 236px (navy) + topbar 60px" | `D-DONO-2711-SIDEBAR-MODELO-VIDEO` (vidro grafite, solto da borda) e a resposta `sb-04` = "sidebar" (sem barra de cima) | Vale a decisão do dono. **Emendado neste registro**, nos dois espelhos, com o mesmo texto |
| C2 | `CLAUDE.md` e `AGENTS.md`, §11 item 7: "grupos e ordem exatos (PRINCIPAL / PLATAFORMA…), item ativo azul sólido, ícone e texto brancos" | o modelo aprovado e as respostas `sb-01` (grupos por assunto) e `sb-03` (ativo amarelo) | **Emendado neste registro**: grupos conforme a referência aprovada; ativo em faixa amarela cheia, com texto escuro |
| C3 | o contrato: os contadores permanecem com a sidebar recolhida | o código de hoje esconde o contador na recolhida (`frontend/src/layouts/AppShell.tsx`) | Desvio que já existia; o modelo novo mostra o contador no trilho. Conserta a fatia S1 do bloco |
| C4 | `D-DONO-2511-MARCA-LOGO-SEM-SITE`: "até ela chegar, usar o logo como está" | o repositório é público, e o logo traz o endereço do site do cliente | Entra o logo **recortado**, sem a linha do site; só nisso difere da imagem aprovada. Relato do orquestrador (não é citação do dono): o dono leu o aviso às ~16:28 e não se opôs. Fecha com `P-MARCA-LOGO-SEM-SITE` |
| C5 | `D-DONO-2511-MARCA-C-CARTAO-GRAFITE` (25/11): cartão grafite | `D-DONO-2711-LOGIN-APROVADO-GRAFITE-CARTAO-BRANCO` (27/11): cartão branco | Vale a mais nova; a de 25/11 está **superada** |
| C6 | `docs/claude-code-handoff/screen-refs/README.md`: o único login das referências é o `login.png` | a imagem aprovada em 27/11 | Exceção no índice das referências e no §11, **neste registro**: o login web tem como referência `login-patiosul.reference.html` |
| C7 | `DESIGN_SYSTEM.md` ("deep industrial blue") e a skill `ui-ux-pro-max` ("Paleta fixa: azul industrial profundo") | a marca nova | É a `P-MARCA-DESIGN-SYSTEM`. **Neste registro**: a base e a skill, nos dois espelhos de skills. A pendência continua aberta para o resto |
| C8 | §4 item 7: toda tela sai com 3 aparências (A, B e C) por usuário | no login, as 3 são cores do SISTEMA (Grafite, Branca e Preta), e antes do login não há usuário | **Leitura do planejador, declarada (§A6):** no login, as 3 aparências são as 3 cores de `D-DONO-2511-MARCA-PATIOSUL`. A escolha fica no navegador (uma guarda do aparelho e uma pessoal); guardar no servidor é bloco posterior |
| C9 | a maquete da sidebar: item de 40 px, botões de 32 e 24 px | o alvo de toque de 44 px | Produção usa 44 px de área de clique; diferença pequena, declarada |
| C10 | a maquete monta os itens do menu como botões | em produção são links, e o e2e os procura como link | Ficam links; a aparência é a mesma |
| C11 | a maquete mostra números de exemplo nos contadores | a regra do sistema: contador só com dado real; zero não aparece | Só número real. Sem fonte, sem contador |
| C12 | o plano: editar o guarda `san3-06b` sobe para junta, em qualquer fatia | a Emenda 1 do plano editava o guarda numa fatia de revisão reforçada | Erro da Emenda 1, corrigido na Emenda 2: a mudança grande do guarda só existe na fatia do seletor (S2b), em **junta completa**, e só se a resposta do cartão `sb-02-seletor` pedir o seletor |
| C13 | `CLAUDE.md`, regras da AWS: ato irreversível ou com custo na AWS segue o roteiro e, em produção, a junta de 5 (§C7.1) | o plano dispensava a junta de 5 na publicação, por leitura do planejador | **Ninguém escolhe um lado.** A pergunta foi ao dono no cartão `c13-publicacao` (27/11). O primeiro passo da publicação que toca a AWS espera a resposta |
| C14 | `D-DONO-2011-UMA-TELA-POR-LOTE` (20/11): tela nova sai UMA, sem as 3 aparências | as 3 cores do login | **Reconciliação:** as 3 cores do login se sustentam na aprovação direta do dono em 27/11 (`D-DONO-2711-LOGIN-MAIS-BRANCA-E-PRETA`) e na `D-DONO-2511-MARCA-PATIOSUL` ("três modelos de cores do sistema"): são cores do SISTEMA, não 3 desenhos de tela. A regra de 20/11 continua valendo para as telas novas: a sidebar sai UMA (o modelo do vídeo), sem 3 opções |
| C15 | a resposta `sb-02` ("esconder"), com a nota "mostrar um seletor para a e b" | a leitura "a = esconder, b = Em breve, por usuário", que não tem evidência literal (as opções da pergunta eram esconder, breve e normal) | **Dúvida aberta, não decisão.** Espera o cartão `sb-02-seletor`. Antes da resposta, nenhuma decisão do seletor e nenhuma exceção ao §11 item 2 entram no registro |
| C16 | o plano: o web de produção vai por S3 e CloudFront (roteiro da AWS, passo 4.7) | um segundo caminho versionado: `frontend/fly.production.toml` ("INERTE até ativação") e o passo "Deploy Web (Fly production)" do workflow de produção | Não medido qual está no ar. O primeiro passo da publicação confere, sem tocar a AWS, antes de qualquer envio |
| C17 | o plano: editar o guarda `san3-06b` sobe para junta | a resposta `sb-01` = "A" muda o nome do primeiro grupo do menu da plataforma, e uma linha do guarda crava o nome antigo (`PRINCIPAL`) | **Decidido pelo orquestrador em 27/11 18:07 (leitura declarada, §C7 item 10(2)):** a fatia S2 fica em revisão reforçada só se o diff do guarda for um único trecho, de 1 linha, que troca só esse nome, e se a trava automática não acusar banco, permissão, autenticação, isolamento nem escrita financeira; se uma das duas falhar, sobe para junta completa. A 2ª rodada da crítica do plano validou a leitura |

- **status:** C1, C2, C5, C6 e C7 (na parte da base e da skill) resolvidos neste registro; C3, C9, C10 e C11 se resolvem nas fatias de tela do bloco; C4 aberto até o logo sem o site; C8 e C14 reconciliados por leitura declarada; C12 e C17 decididos; **C13 e C15 ABERTOS, com o dono**; C16 conferido no primeiro passo da publicação.

## D-DONO-2711-PLANO-LEGADO (2026-11-27 13:2x SP) — o dono pede o plano de adequação do projeto ao banco de dados legado

> **Entrada criada no conserto do #654 (`reg-2711b-fix-qw`) para resolver a referência pendurada — achados F18 e H6 da revisão `rev-654-cl`.** O ID já era citado pela `D-DONO-2711-LEGADO-ADIADO`, mas não tinha entrada em ref nenhuma: `git grep` dá **0** na base `f657162be`, **0** no head dos PRs abertos da noite e **1** no head `41abc1320` (a própria citação). **A fala do dono é de 13:2x, ANTES da l.5960, onde começa a janela do mandato do redator original** — por isso a entrada não nasceu na 1ª redação, e o ID ficou prometendo o que não existia. Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.5957, e l.6017 para a publicação).

- **Fato (palavras do dono):** *"lembra do banco de dados que eu pedi para fazer um estudo e deixar fora do repo? Eu quero que você volte lá e faça um plano para adequar o nosso projeto àquele banco de dados. Faça um artefato me mostrando com imagens, com gráfico, com análise do que vai ser impactado como vai ser feito, quais são os planos, quais são as opções e me retorna o cronograma"*.
- **O que muda:** nasce o plano de adequação do projeto ao banco de dados legado, com um artefato para o dono: a cobertura por área, o uso de cada campo nas telas antigas, o impacto em linguagem de dono, as 3 opções com faixa de horas e risco, os **18 blocos** num diagrama de dependências, o cronograma bloco a bloco de **30/11/2026 a 19/03/2027** e as perguntas. O trabalho vai todo **fora do repositório**: só a estrutura e as contagens, NUNCA dumps com valores, e nenhuma carga no banco legado.
- **Entrega:** o artefato foi publicado às **15:03**, com as somas travadas pelo script de montagem (226 de 1.616 campos, 33 de 80 tabelas e 1.002.928 linhas; 472 a 760 h; 125 telas). Faltava a crítica independente do plano antes do 1º bloco `B-LEG`.
- **Estado:** **ADIADO** pela `D-DONO-2711-LEGADO-ADIADO` (16:24). As 9 perguntas `leg-p01` a `leg-p09` e a crítica independente (`critica-legado`) saem da fila de decisões e voltam quando o dono retomar. **Nenhum bloco `B-LEG` começa sem ordem dele.**

## D-DONO-2711-QWEN-LE-CODIGO (2026-11-27 13:51 SP) — a leitura de código vai primeiro para o Qwen

- **Fato (palavras do dono):** *"o qwen eh especialista em ler codigo! so um lembrete para os proximos acionamentos"*.
- **O que muda:** nos próximos acionamentos, a tarefa de LEITURA de código vai primeiro para o braço Qwen. O mapa do legado que já estava lançado seguiu na DeepSeek (o lembrete é para os próximos, não para o que estava em voo). Gravado na memória de trabalho como `feedback-qwen-le-codigo`.

## D-DONO-2711-SIDEBAR-MODELO-VIDEO (2026-11-27 14:2x SP) — o vídeo `modelo.sidebar.mp4` é o modelo aprovado da sidebar nesta fase

- **Fato (palavras do dono, com o caminho abreviado para `~` como ele enviou):** *"em ~\Downloads\erp existe modelo.sidebar.mp4 com o modelo da sibebar aprovada para essa fase, verifique as telas de login aprovadas, estude o esquema de cores do sistema antigo, e faca uma maquete das telas da plataforma com esses novos engedientes, faca do login ate as telas da plataforma, quero ver como fica, analise a sidebar e suas divisoes, seus grupos de acoes, quero participar das decisoes de divisao destes botoes"*.
- **O que muda:** o vídeo (7,7 s, 288×624) passa a ser o modelo aprovado da sidebar nesta fase. O que o vídeo mostra, medido quadro a quadro: painel de vidro escuro, solto da borda; no topo, o nome, o sino com contador e o botão de recolher; a foto e o nome de quem entrou, e a busca; 3 grupos com rótulo pequeno (MENU 6, DISCOVERY 2, GENERAL 2); a tela atual numa faixa de cor cheia; contadores vermelhos; o Sair no fim, no grupo geral; recolhida, um trilho de ícones. A maquete das telas da plataforma foi montada a partir dele, das telas de login aprovadas e das cores do sistema antigo (contadas no código do sistema em PHP: `#279B2D` salvar, `#BF0000` cancelar, `#DE0000` alerta, `#0034CF`, `#FEC200` marca, `#FAE3C3` campo obrigatório).
- **Conflito §A2 REGISTRADO, NÃO CONSOLIDADO — `C-SIDEBAR-MODELO-2711`:** o `CLAUDE.md` manda sidebar azul-marinho (§4) e botão ativo azul sólido (§11, item 7), e o modelo aprovado troca as duas cores. Nenhum lado foi escolhido em silêncio: a emenda do contrato (nos dois espelhos, `CLAUDE.md` e `AGENTS.md`) e do `DESIGN_SYSTEM.md` vai pela `P-MARCA-DESIGN-SYSTEM`, depois das respostas do dono às 9 perguntas da sidebar (`sb-01` a `sb-09`). **Atualização de 28/11 (conserto do #654):** as 9 respostas vieram de 16:11 a 16:14 de 27/11, e a emenda do contrato nos dois espelhos e os tokens `--ps-*` no `DESIGN_SYSTEM.md` entraram na `main` pelo #647 (squash `599cdd6548d`, merge às 00:18:52 de 28/11), com o "pode tudo" do dono das 23:28 (`D-DONO-2711-PODE-TUDO`): o conflito foi consolidado por esse ato, e não segue aberto. **Retirada no conserto do #654 (achado F14 da revisão `rev-654-cl`):** o fecho anterior desta entrada ("enquanto isso, valem o modelo aprovado para a maquete e o contrato para o que já está no ar") era regra SEM fonte e sem rótulo de leitura declarada; sai do registro.
- **Nota de higiene (repositório público):** o tema do sistema antigo mudava por ramo, em 6 campos do banco legado (`background_color`, `nav_bar`, `side_bar`, `cor_texto_bar`, `cor_titulo_tela`, `background_img`). Esses campos NÃO foram lidos (regra do banco legado) e viraram a pergunta `sb-09`.

## D-DONO-2711-DIVISAO-DOS-BOTOES-COM-O-DONO (2026-11-27 14:2x SP) — a divisão dos botões e dos grupos da sidebar se decide com o dono

- **Fato (palavras do dono):** *"quero participar das decisoes de divisao destes botoes"* (na mesma fala do modelo de vídeo, acima).
- **O que muda:** a divisão dos botões e a composição dos grupos da sidebar não são decisão do orquestrador nem do planejador: saem como pergunta ao dono (as 9 perguntas `sb-01` a `sb-09` da página de decisões), com recomendação declarada em cada uma, e só entram no código depois da resposta.

## D-DONO-2711-LEGADO-ADIADO (2026-11-27 16:24 SP) — o plano do banco legado fica adiado

- **Fato (palavras do dono, com o vocativo elidido por higiene de repositório público):** *"[…], o legado vamos adiar. Vamos fazer o login novo e a sidebar no que nós já temos em produção."* (medido às 16:24:42).
- **O que muda:** o plano de adequação do banco legado (pedido às 13:2x, `D-DONO-2711-PLANO-LEGADO`; artefato publicado às 15:03, com 18 blocos, cronograma de 30/11/2026 a 19/03/2027 e as somas travadas pelo script de montagem) fica ADIADO. As 9 perguntas `leg-p01` a `leg-p09` e a crítica independente do plano (`critica-legado`, negada **UMA** vez pelo modo automático, no lançamento das 15:08-15:11 — as **duas** negações registradas no dia são do cartão `kpi-636`, às 15:11-15:13 e às 16:50; achado F07 da revisão `rev-654-cl`) saem da fila de decisões e voltam quando o dono retomar. **Nenhum bloco `B-LEG` começa.** A migração do legado só anda por ordem dele (ver `D-DONO-2711-CONCLUIR-E-AVISAR-ANTES-DE-EMENDAR`).

## D-DONO-2711-LOGIN-E-SIDEBAR-EM-PRODUCAO (2026-11-27 16:24 SP) — o login novo e a sidebar do vídeo vão para o sistema que já está em produção

- **Fato (palavras do dono):** *"Vamos fazer o login novo e a sidebar no que nós já temos em produção."* (na mesma fala do adiamento do legado).
- **O que muda:** o login novo (as aparências Grafite, Branca e Preta — a Branca e a Preta **aprovadas** às 16:46, cartão `login-v2-aprova` = **as-duas**) e a sidebar do modelo de vídeo entram no sistema que já está no ar, pelo bloco `B-MARCA-LOGIN-SIDEBAR` (fatias G, L, S e P). **Leitura do orquestrador, declarada como tal (§A6):** "em produção" é o web (S3 e CloudFront, publicado por build da `main`, como no passo 4.7 de 25/11); o app de campo (Flutter) fica como próximo passo. A fatia G é a emenda do contrato e do `DESIGN_SYSTEM.md`, com o conflito `C-SIDEBAR-MODELO-2711` registrado.

## D-DONO-2711-LEITURA-PRODUCAO-LIBERADA (2026-11-27 17:46 SP) — leitura no banco de produção está liberada; só informar

- **Fato (resposta do dono na página de decisões, cartão `auth-e1-p2` = **a**, 17:46:27, com a nota literal):** *"leitura no banco em producao esta liberado, so informe"*.
- **O que muda:** consulta de SÓ LEITURA no banco do ERP em produção não pede mais o "pode" do dono: faz e informa depois. **Escrita e AWS seguem com o "pode" do dono** (a exceção é só leitura). Substitui, neste ponto, a `D-DONO-2511-AUTH-E1-RESPOSTA-A` (que autorizava apenas as 2 consultas do pré-voo). Gravada na memória de trabalho como `feedback-leitura-producao-liberada`. **Atualização de 00:29 de 28/11, dentro do corte deste registro (conserto do #654):** o dono estendeu a liberação para **verificar na AWS** — *"Você precisar de autorização para verificar alguma coisa na AWS, você tem."* Describe, list, get, logs, S3 só list/head, saúde e túnel para ler não pedem mais o "pode": faz e informa depois. **Mudança na AWS continua com o "pode" do dono.** A mesma memória de trabalho foi atualizada.

## D-DONO-2711-CARTOES-ITEM27 (2026-11-27 16:53 a 18:21 SP) — as respostas dos cartões que destravaram o item 27

- **Fato (respostas do dono na página de decisões, com a hora medida de cada uma):**
  - `item-27` = **api** (a resposta do dono veio até **16:50**; **16:53:55** é a hora em que a execução começou, e não a da resposta — achado F13 da revisão `rev-654-cl`; reconfirmado às 17:45): o envio real em produção é executado pela API pelo orquestrador, e não pelo dono no app. O roteiro está fora do repositório (`revisoes/san3/item27-2711.txt` e, à noite, `revisoes/san3/roteiro-item27-noite/`).
  - `modulos-apucarana` = **so-os** (17:19:34; reconfirmado às 17:45): a 1ª organização real fica com SÓ Ordens de Serviço ligada agora; o pacote completo vem com a assinatura. Palavras do dono no chat: *"foi respondido no artefato. Dane o aço."*
  - `qwen-modelo` = **qwen4** (18:21:23): as próximas tarefas do braço Qwen passariam ao qwen4-max. **SUPERADA** pela `D-DONO-2711-QWEN-38-PADRAO` (~22:45); o dono releu o cartão sem mudança às 22:08:34.
  - `qwen-deepseek-pico` = **sim** (18:21:28): no pico, a DeepSeek entra pelo plano do Qwen (braço `QD`, deepseek-v4-pro), uma tarefa por vez, somando no teto do Qwen e antes da fila externa.
  - `evidencia-indice` = **abrir** (18:21:08): aberto o bloco `B-EVIDENCIA-INDICE` (o índice e a tela da evidência; o metadado hoje vive só na memória do servidor, `P-EVIDENCIA-METADADO-EM-MEMORIA`, GRAVE). O plano nasce depois da crítica do `B-EVIDENCIA-DURAVEL`, porque o índice usa a chave de objeto que esse bloco define.
- **Já estavam na `main` (conferido por `git grep`, não duplicadas aqui):** `modulos-p1` = **A** (17:45:20), registrada como `D-PLANOS-MODULOS-PORTA-REAL`; e `evidencia-duravel` = **abrir** (17:45:41), registrada como `D-EVIDENCIA-DURAVEL`.
- **O que muda:** o item 27 do portão pôde ser executado em produção na noite de 27/11 (22:47–23:10) e foi FECHADO — ver a linha do item 27 em `docs/revisoes/SAN3/PLANO_SAN3.md` e as divergências em `D-ITEM27-DIVERGENCIAS-2711`.
- **Nota de higiene (repositório público):** o id do cartão dos módulos mantém o nome da cidade dado pelo dono à 1ª filial de teste; o nome completo da organização, o slug, o id e o e-mail do administrador ficam FORA do repositório. **Achado H2 da revisão `rev-654-cl`, declarado (§A6):** a revisão apontou que este id leva ao repositório público parte do nome da organização de teste do 1º cliente, propôs uma forma neutra e registrou que **quem decide manter é o dono**. **O id fica como está, por decisão do dono** comunicada no mandato de conserto do #654. Não é credencial nem dado pessoal, e a escolha é declarada, não escondida.

## D-DONO-2711-CONCLUIR-E-AVISAR-ANTES-DE-EMENDAR (2026-11-27 18:2x SP) — concluir o que está em voo, dizer que concluiu, e esperar a ordem

- **Fato (palavras do dono, com o vocativo elidido por higiene de repositório público):** *"[…], eu quero que você conclua essas tarefas para nós fazer o plano de migração do banco e sair ajustando tela por tela. Esse sistema vai estar pronto daqui a 15 dias. Vamos matar as 700 horas que você falou, mais o resto do sistema, até dia 15. Em 15 dias nós vamos fazer isso. Para isso, vamos usar o DeepSeek e Qwen para nos ajudar."* E, logo depois: *"Não, […], você não vai seguir para o banco em migração agora. Você vai concluir, dizer que concluiu. Aí eu vou ordenar o que você vai fazer."* (registro gravado às 18:25:48).
- **O que muda:** o orquestrador NÃO emenda a migração do banco legado por conta própria. Ele termina o que está em voo (o item 27 com os módulos, a foto durável e o índice dela; o #644; o PR-b; o login e a sidebar; o KPI quando houver o comando do dono), **avisa "concluído" e espera a ordem seguinte**. O prazo de 15 dias e o uso da DeepSeek e do Qwen ficam registrados como INTENÇÃO do dono para o que ele ordenar depois — não como autorização para começar. Reforça a `D-DONO-2711-LEGADO-ADIADO` e a `D-EMENDA-ANTES-DO-CODIGO` (decisão nova no meio do bloco vira emenda escrita e revisada antes do código).

## D-DONO-2711-QWEN-TETO-5 (2026-11-27 18:2x SP) — o Qwen pode fazer de 4 a 5 tarefas

- **Fato (palavras do dono):** *"O qwen pode fazer de 4 a 5 tarefas agora."* (registro gravado às 18:27:08).
- **O que muda:** o teto de tarefas vivas do plano do Qwen passa de 2–3 para **5**, somando os braços `QW` (Qwen) e `QD` (DeepSeek pelo plano do Qwen). Substitui, neste número, a `D-DONO-2511-QWEN-BRACO-2-3`. O cruzamento de casas (§C7 item 11) continua acima do teto: quem escreveu não julga.

## D-DONO-2711-PROPORCAO-QWEN-DEEPSEEK (2026-11-27 18:3x SP) — puxar mais Qwen do que DeepSeek; ~70/30

- **Fato (palavras do dono, com o vocativo elidido):** *"[…]. Puxe mais um Qwen do que o deepseek. 60-40"* e, logo depois, *"pode ate aumentar mas um pouco a ia do alibaba"* (medido às 18:33; gravado na memória às 18:34:38 e 18:35:2x).
- **O que muda:** na distribuição das tarefas vivas dos braços externos, mirar **60% no Qwen e 40% na DeepSeek** pela primeira fala; pela segunda, **a leitura do orquestrador, declarada como tal (§A6), é ~70% Qwen e ~30% DeepSeek**, sempre dentro do teto de 5 tarefas do Qwen (`D-DONO-2711-QWEN-TETO-5`). **O cruzamento de casas vem ANTES da proporção**: se a tarefa é julgar trabalho de uma casa, ela vai para outra, ainda que isso desequilibre o percentual.

## D-DONO-2711-CARTOES-NOITE (2026-11-27 22:06 a 22:08 SP) — migração do índice autorizada, tela depois e confirmação na lista vazia

> **Achado de processo, declarado:** o orquestrador só leu estas respostas às 23:21, porque não releu a página de decisões durante a publicação da noite. Regra que fica: **a página de decisões se relê a cada turno ativo.**

- **Fato (respostas do dono na página de decisões):**
  - `indice-migracao` = **autorizo** (22:06:35), com as palavras: *"Autorizo a migração, com (1) e (2) como recomendado"*. É a **autorização NOMINAL** para a tabela `mobile_evidences`, no texto da §E1.7 do plano do `B-EVIDENCIA-INDICE`: o endereço interno do objeto fica numa coluna que nenhuma resposta mostra, e apagar uma OS com evidência passa a ser **RECUSADO**. Destrava a F1 (a migração) e a F2b.
  - `indice-tela` = **servidor-agora** (22:07:17): o servidor do índice vai agora; a TELA da evidência entra no lote de telas de Ordens de Serviço, definida com o dono (não nasce avulsa).
  - `modulos-lista-vazia` = **confirmar** (22:08:26): antes de salvar a lista vazia, a tela de módulos pede confirmação ("Desligar todos os módulos desta organização?"). **O servidor não muda**; o ajuste vai para o conserto do #646, que é o PR da mesma página.
  - **Releituras sem mudança:** `kpi-636` = **a** (o comando de re-rodar a rodada antiga continua sendo do dono — ver a lição dos braços de 27/11), `qwen-deepseek-pico` = **sim** e `qwen-modelo` = **qwen4** (22:08:34, já superado pela diretriz das ~22:45).
- **O que muda:** a migração do índice da evidência está autorizada por nome; a tela fica para o lote de telas de OS; a tela de módulos ganha a confirmação antes de desligar tudo.

- **apenso (2026-11-28, Emenda 1.7 do `B-PLAT-ORG-REAL`, PR #646, C28, item 5) — o cartão `modulos-lista-vazia`, nas palavras dele (sem as marcas de negrito e com as aspas internas simples):** o título era *"Módulos da organização: salvar sem nenhum módulo desliga tudo. Pedir confirmação antes?"*, e o texto, *"Com o #648 na main (21:08), a plataforma liga e desliga os módulos de uma organização sem assinatura. Na tela de módulos do console da plataforma, se alguém desmarcar todos e salvar, o servidor aceita a lista vazia e desliga todos os módulos daquela organização, sem pedir confirmação. Não é erro de código: é uma decisão de produto que ainda não foi tomada."* Às 22:08:26 de 27/11 o dono escolheu `confirmar`, *"Pedir confirmação antes de salvar a lista vazia"* (a favor: *"evita o desligamento por engano; o servidor não muda"*; contra: *"um clique a mais quando for de propósito"*), que era a recomendada, porque *"é o mais barato e não mexe no servidor: a tela só pergunta 'Desligar todos os módulos desta organização?' antes de enviar."* As outras opções eram `recusar` (*"Recusar a lista vazia: toda organização fica com pelo menos 1 módulo"*), `deixar` (*"Deixar como está"*) e `outra`. **Como a Emenda 1.7 a aplica (E1.7.5):** a pergunta aparece sempre que a lista a salvar está vazia, mesmo que o servidor já não tenha módulo ligado (leitura literal da decisão, declarada pelo planejador); o texto é exatamente *"Desligar todos os módulos desta organização?"*, com os botões "Cancelar" e "Desligar todos"; o servidor não muda; e isso resolve o item 3 da `P-PLAT-ORG-MODULOS-TELA-RESTOS`.
## D-DONO-2711-QWEN-38-PADRAO (2026-11-27 22:4x SP) — qwen3.8-max é o padrão; o 4 max só para tarefa extrema

- **Fato (palavras do dono):** *"uma diretriz para o uso do qwen, o 4 max so para tarefas extremas, usar o 3.8 max no geral"*.
- **O que muda:** **substitui a resposta `qwen-modelo` = qwen4** (18:21). No cadastro de braços, o `QW` volta ao qwen3.8-max e nasce o braço `Q4` (qwen4-max), que só é acionado para tarefa extrema. **Leitura do orquestrador, declarada como tal (§A6):** "extrema" é a crítica ou a cadeira de junta de um bloco de dinheiro, segurança, permissão ou perda de dado; a 2ª tentativa depois de o 3.8 falhar; ou o plano de topo coberto pelo Qwen. **O motivo vai no registro a cada uso do Q4.** A F3 do índice da evidência, lançada às 22:13 no 4 Max (antes da diretriz), terminou nele. Gravada na memória de trabalho como `feedback-qwen-38-padrao-4max-extremo`.

## D-ITEM27-DIVERGENCIAS-2711 (2026-11-27 23:10 SP) — as 4 divergências declaradas do fechamento do item 27 (§A2)

> Registro obrigatório do §A2: nenhuma divergência foi consolidada em silêncio. O item 27 fecha com as 5 partes do critério escrito provadas por comando (C6 do roteiro da noite); as 4 divergências abaixo são entre o que um documento de referência esperava e o que o produto medido fez, e ficam declaradas com a evidência de cada uma. Diário fora do repositório: `revisoes/san3/roteiro-item27-noite/diario.md` (D57 a D88), `conferencias.md` (C0 a C6) e `evidencia-item27.txt`.

- **(a) 422 × 415 no EICAR pela API.** O roteiro de publicação na nuvem (§3b.6) espera que o arquivo de teste de vírus volte **422 `scanner_infected`**; o produto devolve **415** (duas vezes pela OS no passo o4: `unsupported_media_type` e `content_unrecognized`; e uma vez pelo app no passo m3), porque **o filtro de tipo vem ANTES do antivírus** — o antivírus nunca vê o EICAR pela API. Os dois planos de bloco (`B-PLANOS-MODULOS` §9.4 e `B-EVIDENCIA-DURAVEL` §11.2) valem e esperam 415. **Evidência:** a detecção do antivírus em si foi provada **direto no clamd** (C0: EICAR volta `Eicar-Test-Signature FOUND` e o limpo volta `OK`) e segue provada nos testes do adaptador e no job `antivirus` do CI (8 casos). **Continua SEM prova em produção:** a recusa 422 do antivírus num arquivo que passe pelo filtro de tipo.
- **(b) a data da base do antivírus.** O critério diz "base de hoje ou de ontem". A base em produção é a **28194**, que é **a mais nova publicada** (medido no registro DNS de `current.cvd.clamav.net` às 23:09), mas foi **publicada em 25/11** — não é "de hoje". **Retirada no conserto do #654 (achado F14 da revisão `rev-654-cl`):** o fecho anterior desta divergência ("vale o substantivo do critério — a base mais nova que existe —, não a data") era regra SEM fonte e sem rótulo de leitura declarada, escolhia um lado de uma divergência que este registro declara sem consolidar (§A2) e contraria o código de produção, que mede a idade da base e **recusa pela data** (ver `P-CLAMAV-FRESHCLAM-SO-NO-BOOT`).
- **(c) o `freshclam` só no boot.** Depois do boot do contêiner do antivírus (12:30), **não houve checagem nova do `freshclam` no log**: uma versão nova da base só chegaria com o reinício do contêiner. Vira a pendência **`P-CLAMAV-FRESHCLAM-SO-NO-BOOT`** (**ALTA** — gravidade revista pelo achado F03 da revisão `rev-654-cl`; era MÉDIA na 1ª redação), sem segurar o item 27. **A consequência tem prazo:** o código mede a idade da base a cada envio (`src/modules/evidence/clamav-scanner.ts:153-180`, com cache de 60 s) e devolve `signatures_stale` quando ela passa de `CLAMAV_MAX_DB_AGE_HOURS`, cujo padrão em produção é **72 h** (`src/config/env.ts:909-910`); o portão do upload traduz a falha em `scanner_unavailable`, que vira **503**. Com a base 28194 de **25/11 06:26:59 UTC**, o upload em produção volta a falhar fechado por volta das **03:27 de 28/11 (São Paulo)**, se a base não mudar.
- **(d) a trilha da organização sem ator.** A trilha `tenant.modules_changed`, gravada na organização, sai **sem ator**, enquanto a trilha equivalente da plataforma (`organization.modules_changed`) tem o ator. Vira a pendência **`P-ITEM27-TRILHA-ORG-SEM-ATOR`** (BAIXA, **a verificar** — o achado é de leitura do banco em produção na C5, não de execução de teste).
- **Correção dita ao dono (honestidade da entrega):** o orquestrador tinha dito ao dono que o passo m3 provaria a recusa pelo antivírus. **Isso não procede** — o m3 prova o filtro de tipo (415). A correção foi dita ao dono e fica registrada aqui.

## D-DONO-2711-PODE-TUDO (2026-11-27 23:28 SP) — o "pode tudo" responde 3 cartões e autoriza as emendas do contrato e os merges da noite

> **Entrada criada no conserto do #654 (`reg-2711b-fix-qw`) pelo achado F10 da revisão `rev-654-cl`:** esta decisão estava fora da 1ª redação porque o redator leu a fonte com 6539 linhas, e o fato está na l.6541. Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.6541 a l.6549).

- **Fato (palavras do dono, às 23:28, logo depois da lista do que dependia dele):** *"pode tudo"*.
- **Leitura do orquestrador, declarada ao dono no chat e reproduzida aqui como está na fonte:**
  - (1) o "pode" para as **4 emendas do contrato** no #647 (`CLAUDE.md` e `AGENTS.md` espelhados: o shell sem barra de cima, com a pele do vídeo; o item ativo em faixa amarela; o "Custo da nuvem"; a referência nova do login) e para os **merges do #647, do #650 e do #651**;
  - (2) o cartão **`c13-publicacao`**, respondido pelo "pode" do dono, **sem junta de 5**: o "pode" a cada passo da publicação do login novo já está dado — o orquestrador mostra e confere cada passo e para em qualquer desvio;
  - (3) o cartão **`sb-02-seletor`**, na recomendação: cada usuário escolhe entre esconder e "Em breve";
  - (4) o **comando do KPI** (re-rodar a rodada `45450098084`): o orquestrador tenta **UMA vez**, com a `main` parada. Se o modo automático barrar de novo, ele **não contorna e devolve ao dono**.
- **NÃO incluído:** desligar a AWS. A API nova está no ar, e o desligamento só acontece com uma ordem explícita.
- **O que muda:** os cartões `c13-publicacao` e `sb-02-seletor` e o comando do KPI **saem da fila do que espera o dono**. Com esta autorização o #647 entrou na `main` às 00:18:52 de 28/11 (as 4 emendas do contrato nos dois espelhos e os tokens `--ps-*` no `DESIGN_SYSTEM.md`). Às 23:39 o dono se despediu e a noite seguiu autônoma, com este "pode tudo".

## D-ORQUESTRADOR-DESVIOS-2711 (2026-11-27 21:20 e 21:39 SP) — os 2 desvios do orquestrador (só o desvio 2 tem lição gravada na fonte)

> Registro próprio, como pede o §A6 (não esconder conflito) e a regra de rastreabilidade. Nenhum dos dois desvios foi consolidado em silêncio: os dois foram medidos e remediados. **Só o desvio 2 tem lição gravada na fonte** (achado F08 da revisão `rev-654-cl`): o desvio 1 tem o achado e o remédio, sem lição, e a lição que a 1ª redação atribuía a ele foi retirada por não ter fonte.

- **(1) O dev do #646 foi lançado ANTES da crítica da emenda (21:03).** A Emenda 1.6 do plano do PR-b exige crítica antes do código (aceite E1.6.5; §C7 item 11(4); `D-EMENDA-ANTES-DO-CODIGO`), e em bloco de junta completa essa crítica usa o corpo do `critico-adversarial`, com worktree próprio e execução. As 2 verificações do fluxo que estavam no ar executaram comandos, mas **os prompts delas não citam o `critico-adversarial`** (`grep -c` no script do fluxo dá 0) e, pelo aceite da própria E1.6.5, **não contam como essa crítica**. **Remédio:** a crítica `crit-e16-qw` foi lançada às 21:21:07 (corpo do `critico-adversarial`, worktree próprio no head `32a1be403`, por execução; aceite do prompt medido: `grep -c critico-adversarial` = 2 e `grep -ci worktree` = 4) e deu **SEGUE** às 21:44:28 (0 ALTO, 2 MEDIO, 4 BAIXO, nenhum mudando código). O dev seguiu porque o código já existia (3 commits locais entre 21:14 e 21:19); como a crítica não pediu mudança de código, **o desvio de ordem fecha sem retrabalho**. **Lição:** a fonte NÃO registra lição para este desvio — só o achado e o remédio. A 1ª redação deste registro trouxe aqui uma lição inventada e atribuída ao orquestrador como gravada, mais a regra "dev só lança depois da crítica do papel certo"; as duas foram retiradas no conserto do #654 (achado F08 da revisão `rev-654-cl`). Registrar a lição que este desvio sugere é ato do orquestrador, e não do redator.
- **(2) O ramo remoto do #648 que o merge não apagou (21:08 → 21:39).** O `gh pr merge --delete-branch` **falhou ao apagar o ramo local** (ele estava num worktree) e **não apagou o remoto**. Às 21:08 o orquestrador mediu `git ls-remote … | wc -l` = **1** e **leu errado**, como se o ramo tivesse sumido. Quem apontou foi o porteiro pós-merge (`porteiro-648-qd`, LIBERADO COM RESSALVA). **Conserto às 21:39:29:** o head remoto foi conferido (`c53d70d6f`, o mesmo do PR mergeado), o ramo foi apagado com `git push origin --delete`, e o `ls-remote` passou a dar **0**. **Lição (gravada e aplicada no mesmo dia):** remover o worktree do ramo **ANTES** do `gh pr merge --delete-branch`; depois do merge, o `ls-remote` tem de dar **0** — 1 quer dizer que o ramo existe. Aplicada no #649: o worktree saiu antes do merge, o ramo local foi apagado e o remoto caiu no merge (`ls-remote` = 0).

## D-DONO-2811-KPI-CONCLUIR-O-MARCO (2026-11-28 00:3x SP) — o dono autoriza concluir o marco de KPI: "Claude pode matar os KPI"

> **Registro depois do corte do PR #654.** O PR de registro anterior cobriu a fonte até a l.6591; esta fala está na l.6592 e é a primeira entrada depois do corte. Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.6592 a l.6599).

- **Fato (palavras do dono, no chat, às 00:3x de 28/11):** *"Claude pode matar os KPI."* Na fala dele, **"matar" é concluir** — o mesmo verbo de "matar o item 27".
- **Leitura declarada do orquestrador (§A6), reproduzida como está na fonte:** concluir o **marco de KPI de 24 a 27/11**, parado desde a tarde, com **autorização expressa no chat para re-rodar o CI do merge do #636**. O modo automático tinha barrado o comando quando a escolha vinha só do cartão `kpi-636`; com a fala no chat, aceitou.
- **O estado medido às 00:34, na hora da leitura:** o ramo `chore/kpi-marco-2026-11-27` (head `30f57f34b`) tinha o parcial da tarde — 280 blocos contados e as descrições do #634 ao #642 conferidas. A rodada `45450098084` (o merge do #636) estava na tentativa 5, `cancelled` às 17:12 pela concorrência.
- **A concorrência que obriga a `main` parada:** o CI da `main` usa o grupo `ci-<workflow>-<evento>-<ref>` com `cancel-in-progress`. A re-execução de uma rodada antiga e um merge novo **se cancelam um ao outro** — foi o que cancelou a tentativa 5 em 27/11.
- **O plano de 4 passos que a fala destravou:** (1) esperar o CI do #647 na `main` terminar e re-executar a rodada do #636 com a `main` parada, sem merge até ela acabar — um vigia foi lançado às 00:35 para isso; (2) a proposta das entregas novas (#645, #648, #649 e #644) ficou com um braço lançado às 00:35:34; (3) depois do #654 na `main` (o item 27 marcado), um redator de outra casa terminaria o marco pelos scripts `kpi-history-append.mjs`, `kpi-check-refs.mjs` e os `tests/kpi-*`; (4) a revisão e o merge.
- **Relação com o congelamento (`D-GOV-PROPORIONAL`, §C7 item 8(5)):** o congelamento segue valendo para PR de código — PR nenhum atualiza `Kpis/*`. O **marco** é o instrumento próprio, separado, e foi ele que o dono autorizou concluir.
- **O que mudou (medido neste PR):** a re-execução do #636 arrancou às **00:47:13** (tentativa 6) com a `main` parada e fechou **VERDE** à 01:1x. O marco foi concluído pelo redator no **PR #658** e entrou na `main` às **06:35:40** de 28/11 (squash `201c50389`), com **285 blocos** e o vendável em **100% (71 de 71)**. O loop de KPI (`D-KPI-LOOP-NAO-ESQUECER`) está em dia: o último marco é o de 28/11.

## D-ORQUESTRADOR-2811-RERUN-655-UMA-VEZ (2026-11-28 03:54 SP) — re-executar UMA vez o job que falhou da rodada do merge do #655, com a `main` parada

> **Decisão do orquestrador, com leitura declarada (§A6).** Registra-se aqui porque ela excepciona, de forma limitada e medida, a lição dos braços de 27/11 sobre re-executar rodada antiga — lição que é para os BRAÇOS, e que deixa a decisão com quem orquestra. Fonte: registro do orquestrador fora do repositório (l.6827 a l.6830, l.6868, l.6897).

- **O que a decidiu:** às 03:51:10 o redator do marco de KPI parou com a parada certa do mandato — o `kpi-history-append` não achou rodada `ci` verde de push para o merge `cbd08e3e` do #655: a única tentativa (`46109434399`) tinha caído no **H4g** de `tests/sec-log-http.test.ts`, teste instável que já existia, na mesma árvore do head verde. Ele não forçou, não editou o script e não re-executou CI. Sem rodada verde, o marco não passava do #655.
- **A decisão (03:54):** re-executar **UMA vez só** o job que falhou da rodada `46109434399` — `gh run rerun 46109434399 --failed` —, **com a `main` parada**. Fundamento declarado: o "pode matar os KPI" do dono (`D-DONO-2811-KPI-CONCLUIR-O-MARCO`) cobre fechar o marco, e a lição de 27/11 deixa a decisão de re-executar com o orquestrador, nunca com o braço.
- **As travas que a decisão levou junto:** (1) até a re-execução terminar, **nada entra na `main`** — o merge do #657 esperou, porque um push novo cancelaria a re-execução (é a concorrência do `cancel-in-progress`); (2) se o modo automático barrasse o comando, ele **ficaria com o dono**, sem contorno; (3) UMA vez, sem segunda tentativa.
- **Execução e resultado (medidos):** o comando rodou às **04:11:32**, com a `main` parada — 0 rodada em curso e 0 na fila, e a rodada do merge do #654 (`46117611782`) tinha fechado `success` às 04:11:13. Re-executaram só o job `backend`, que tinha caído no H4g, e o `docker`, que depende dele. A **tentativa 2 fechou `success` às 04:44:11**; a flutuação não se repetiu. O merge do #655 passou a ter rodada `ci` verde de push e o redator continuou do #655.
- **Por que isto não reabre a lição de 27/11:** naquela data a re-execução de uma rodada antiga foi cancelada por merges seguintes e derrubou o CI de dois PRs. Aqui a causa foi eliminada na origem — a `main` ficou parada durante toda a re-execução — e o comando foi único, com hora de início e de fim medidas. Depois do merge do #657 (`549d5803d`, 05:14:37), que é justamente o conserto do H4g, a rodada da `main` não tem mais essa flutuação.

## D-ORQUESTRADOR-LEITURAS-2811 (2026-11-28 02:43 a 05:20 SP) — as 5 leituras declaradas da madrugada, cada uma com o que ela autorizou

> **Todas são LEITURAS do orquestrador, declaradas como tal (§A6) — não são decisão do dono.** Cada uma está registrada no momento em que foi feita; este bloco as reúne para que fiquem auditáveis. Itens 16 a 21 da §2c da conferência de completude da madrugada de 28/11. Fonte: registro do orquestrador fora do repositório (l.6690, l.6767, l.6851, l.6892 a l.6894, l.6956).

- **(1) 02:43 — o ultracode ligado é a opção do dono por orquestração com vários agentes.** Ao lançar o fluxo de pesquisa sobre a base do antivírus parada (pela regra da dúvida, §C7.3), o orquestrador declarou: com o ultracode ligado na sessão, vale a opção do dono por orquestração com vários agentes; **sem ele, valeria a regra de 25/11** de não lançar subagente sem o "pode" do dono. Foi o que autorizou os 5 agentes da pesquisa (3 pesquisadores web, 1 síntese e 1 verificação adversarial, concluída às 03:36). **O que ela NÃO autoriza:** mudar infraestrutura na nuvem, que segue pedindo o "pode" do dono (ver `D-ORQUESTRADOR-2811-CARTOES-ABERTOS`, cartão `antivirus-idade`).
- **(2) 03:18 — o marco de KPI cobre até a hora da gravação, não só até 27/11.** Ao lançar a proposta do KPI das entregas de 28/11, o orquestrador declarou que o marco cobre **tudo o que entrou na `main` desde o #635 até a hora da gravação**. Motivo: assim o painel não fica com buraco — os blocos e o vendável 71/71 batem com a `main`, e a evidência do item 27 entra pelo #654. **Resultado medido:** o marco que entrou no #658 é o de **24 a 28/11**, com 285 blocos.
- **(3) 04:00 — o Claude não assume o código do #646, porque o dono escolheu o Codex.** O dev do conserto do #646 caiu pelo limite às 03:58:32, com 9 arquivos sem commit. **Onde essa queda ficou gravada — leitura do orquestrador, declarada como tal (§A6), no lugar da promessa de série:** a fonte diz "P6: a queda vai para a série" (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md` l.6847). A série do P6 é a das JUNTAS — os 36 arquivos `agent-orchestration/omega/juntas/votos/<JUNTA>/00-quedas.md` da `main` —, e esta é a queda de um DEV que bateu no limite de uso da conta, não a de uma junta; ela não entra naquela série. Está gravada FORA do repositório, em 3 lugares: **(i)** o registro de agentes do orquestrador, `~/erp-pausa-2026-10-03/ferramentas/agentes-vivos.tsv` l.2514 (a linha de 28/11 do dev caído: "CAIU às 03:58 no limite de uso da conta 1", com a J0 `5e077d227` feita e a F1 parcial sem commit); **(ii)** a crônica, `~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md` l.6846-6847 (o que ficou sem commit nem registro — 9 arquivos e 1 teste novo — e que a gravação de PARADA não saiu porque o limite cortou antes); **(iii)** o diário do sucessor, `~/erp-pausa-2026-10-03/revisoes/plat-org/dev-plat-org-b-e17-cx5.md` l.1 e l.10, que mediu e guardou o parcial do caído (`parcial-cx1.diff`, 44.357 bytes, mais os 2 testes não rastreados), também fora do repositório. Ao lançar o sucessor às 04:00:07, o orquestrador declarou que **não passaria o código para outra casa**: o cartão `plat-org-quem` foi respondido pelo dono com **codex**, e a escolha do dono é limite, não sugestão. O sucessor foi lançado na conta 5 do Codex, e a conta 2 (que voltava cheia às 04:49) ficaria de reserva se a 5 acabasse — foi o que aconteceu às 04:21:53.
- **(4) 04:33 — os 2 MEDIO da 2ª crítica da Emenda E2 viraram requisito SEM nova rodada.** A 2ª e última rodada da crítica da E2 deu SEGUE às 04:31:46 com 0 ALTO, 2 MEDIO e 0 BAIXO, e as 2 rodadas que o corpo do crítico permite estavam esgotadas. Em vez de reabrir rodada, o orquestrador transformou os 2 MEDIO em requisito: a **nota E2.8**, acrescentada ao fim do plano (cópia da versão anterior guardada fora do repositório), pôs no caso `T-STO-db-8` uma semente com a hora do aparelho em outro mês e uma mutação que o dev mede e a conferência confere; e a **versão 18 da página de decisões** (04:34) corrigiu a frase do mês no cartão `indice-rateio`, que afirmava mais do que se mediu. **Os 2 requisitos:** travar por aceite que a hora do aparelho (`local_created_at`) não entra no rateio, e dizer no cartão só o que foi medido.
- **(5) 05:20 — a Emenda E3 não é decisão do dono (precedente §A1.3).** O dev da F4 do índice parou antes de mexer fora do PERMITIDO, como manda a lição nova, e registrou 3 saídas sem escolher. A Emenda E3 escolheu a saída (a) — pôr só a l.252 de `tests/wo-leitura-scope-db.test.ts` no PERMITIDO, com a contagem 19 → 21 — e o orquestrador declarou que **isso não vai ao dono**: nenhuma regra de produto, permissão ou dinheiro muda, e há o precedente do §A1.3. A emenda proibiu de forma explícita derivar a contagem ou tirar as rotas R19/R20, que seria afrouxar a guarda. A conferência de outra casa deu SEGUE às 05:34:29 sem achado, e a E3 foi aplicada às 06:34:16 (head `54a364bae`).

## D-ORQUESTRADOR-2811-CARTOES-ABERTOS (2026-11-28, madrugada) — as 5 perguntas que seguem abertas ao dono, o que cada uma segura e o que vale até a resposta

> **Nenhuma das 5 está respondida.** Todas foram abertas na madrugada de 28/11 na página de decisões, fora do repositório (`~/erp-pausa-2026-10-03/decisoes-2711/decisoes.src.html`): `antivirus-idade` (versão 14, 03:38, corrigida na 16 às 03:56), `indice-rateio` (versão 12, 02:30; texto mínimo na 15, antes das 03:45; texto literal da Revisão 2 na 17, 04:21; a frase do mês corrigida na 18, 04:34), `plano-troca-tela` e `admin-quando` (ambos citados no registro às 02:13) e `esc-dialogos` (versão 13, 02:31). Item 23 da §2c da conferência de completude: os 5 ids têm **0 ocorrência** em `agent-orchestration/controle/` e no `status-geral.md` da `main`.
>
> **O que está em cada cartão abaixo é a RECOMENDAÇÃO de quem planejou, rotulada como recomendação — NÃO é decisão.** Pela regra das lições dos braços de 21/11, decisão do dono é limite e nunca sugestão: pergunta aberta fica parada, e o trecho de código que depende dela espera. Nenhum destes cartões foi respondido por leitura declarada do orquestrador.

- **(1) `antivirus-idade` — URGENTE. Subir o limite de idade da base do antivírus?**
  - **O que segura:** pela conta (cálculo, não medição — medir pediria um envio de teste em produção, que é escrita), desde **~03:27 de 28/11** todo envio de arquivo em produção é recusado, pelo app e pelo portal, com falha fechada. A causa é externa: o fornecedor parou de publicar a base diária depois da versão **28194**, de 25/11 — medido às 02:40 em 3 fontes públicas dele e confirmado por pesquisa com 47 fatos, dos quais 44 confirmados, 2 derrubados e 1 sem acesso (`PD-ANTIVIRUS-BASE-PARADA-2026-11-28`, em `docs/omega-pd.md`). Reiniciar o contêiner não resolve.
  - **Não há perda de dado (LIDO no código, não medido em produção):** o portão responde 503; o app preserva a foto no aparelho e reenvia depois (B-108); no portal o usuário continua com o arquivo. Nas duas opções não há perda — na que deixa fechado, o trabalho espera.
  - **Opções:** (A) subir o limite para **168 h**, provisório e com a volta escrita para 72 h assim que o serviço carregar uma base acima da 28194, com conferência diária de que a versão carregada é a anunciada pelo fornecedor; (B) deixar fechado até o fornecedor publicar.
  - **RECOMENDAÇÃO (não é decisão):** **A**. 168 h é a régua do próprio fornecedor (o aviso de base com 7 dias) e teria passado pelas paradas medidas (~48 h em 03 a 05/11/2026 e ~85 h em 14 a 17/11/2025). Não existe base mais nova que a nossa: fechar não protege mais, só para o trabalho. Contra: um arquivo com ameaça que só a base seguinte pegaria entraria agora — risco pequeno, porque as últimas bases do mês quase não trouxeram assinatura nova.
  - **Até a resposta:** o portão segue fechado. **A opção A pede duas coisas do dono:** o `aws login` (a sessão expirou às 00:46) e o "pode" para mudar a infraestrutura — o limite é configuração do serviço, mas a troca leva uma receita nova do serviço na nuvem, e mudança na nuvem segue pedindo o "pode" (`D-DONO-2711-PODE-TUDO` não a cobria, porque o problema surgiu depois). O pedido foi dito no chat às 00:48 e por aviso no celular às 01:45.
  - **Liga-se a:** `P-CLAMAV-IDADE-PELA-PUBLICACAO` (o conserto do critério, que é desenho) e `P-CLAMAV-FRESHCLAM-SO-NO-BOOT`.
- **(2) `indice-rateio` — o espaço das fotos do app entra no rateio do custo da nuvem?**
  - **O que segura:** **só o merge do PR #653**, que segue em rascunho até a `D-INDICE-RATEIO`. O resto do bloco anda (a F4, a E3 e as rotas de leitura já foram entregues).
  - **Como nasceu:** para fechar uma guarda de censo (todo modelo com tamanho de arquivo precisa estar no inventário de armazenamento), o dev pôs a tabela nova das evidências no inventário do rateio. São 3 arquivos fora do PERMITIDO do plano, e o efeito é de **dinheiro**: a cobrança de nuvem da organização é gerada a partir do rateio. O dev declarou e pediu emenda, mas o mandato mandava PARAR; o orquestrador tratou como desvio de escopo às 02:28, abriu o cartão e a Emenda E2 escreveu as duas saídas, com aceite e mutações, antes de o código ser aceito (`D-EMENDA-ANTES-DO-CODIGO`).
  - **O que vale nas DUAS escolhas:** a linha inteira de cada evidência no banco (códigos, datas, situação e até 16 KB do que o app manda junto) conta no espaço de banco da organização, como toda tabela — pesa na parte de banco do rateio e no espaço do fechamento da assinatura. A escolha (a) ou (b) é **só sobre o tamanho das FOTOS** na parte de armazenamento do rateio. A parte de arquivos da franquia não muda (ver `P-EVIDENCIA-FORA-DA-FRANQUIA`).
  - **Opções:** (a) **sim**, as fotos entram no rateio — na (a), a foto conta pelo mês em que a evidência foi registrada no servidor, como os outros anexos, e pesa em todo rateio desse mês que rodar depois de o arquivo chegar (quando o rateio roda em produção **ainda não foi medido**; outra regra vira emenda antes do código); (b) **não por agora**, ficam fora com a exceção declarada na guarda e entram junto com a franquia, no bloco de assinatura que tocar o medidor.
  - **RECOMENDAÇÃO (não é decisão):** **(a)** — o rateio divide o custo real da nuvem, e o espaço que a foto ocupa é custo real. Contra: muda a parte de cada organização nos rateios seguintes (os já gravados não mudam).
  - **Até a resposta:** o #653 não entra na `main`; o resto do bloco anda.
- **(3) `plano-troca-tela` — onde se troca o plano de quem JÁ tem plano?**
  - **O que segura:** **não segura o conserto do #646.** Até a resposta, nada troca plano por tela (falha fechada).
  - **Como nasceu:** a revisão do #646 achou defeito grave — na tela de cadastro, um clique trocava o plano cobrado e **apagava o contrato negociado** (o preço próprio, o vencimento e a nota). A Emenda 1.7 faz essa tela só ligar plano em quem **não tem**. Com isso, nenhuma tela do sistema troca plano de quem já tem, e isso é decisão de produto.
  - **Opções:** (a) uma tela própria de contrato, em bloco próprio, com junta completa; (b) a troca entra na página de detalhe da organização, num bloco seguinte; (c) fica só com a operação técnica, sem tela, por enquanto.
  - **RECOMENDAÇÃO (não é decisão):** **(a)** — mexer em contrato é dinheiro: merece tela própria, mostrando o plano atual, o preço negociado, o vencimento e a nota, com confirmação, e passa por junta completa.
  - **Até a resposta:** a troca de plano fica com a operação técnica, sem tela.
- **(4) `admin-quando` — o botão "Criar administrador" some quando a organização já tem um?**
  - **O que segura:** **não segura o conserto do #646.** Se a resposta for esconder, entra por uma emenda de uma linha.
  - **Como nasceu:** a maquete aprovada mostra o botão em toda organização que não é de sistema; o plano antigo o restringia a quem está sem administrador, e **isso nunca foi perguntado ao dono**. O conserto do #646 segue a maquete: o botão aparece sempre, desligado na organização que não está ativa.
  - **Opções:** (a) fica como na maquete — o botão aparece sempre, desligado se a organização não estiver ativa; (b) o botão some quando já há administrador ativo, e o segundo se cria pela tela de usuários da organização.
  - **RECOMENDAÇÃO (não é decisão):** **(b)** — o primeiro administrador nasce aqui; os seguintes, na tela de usuários, onde se gerencia a equipe. Contra: muda a maquete aprovada.
  - **Até a resposta:** vale a maquete — o botão aparece sempre.
- **(5) `esc-dialogos` — o Esc deve fechar o diálogo, como na maquete aprovada?**
  - **O que segura:** **não segura o #646.** Até a resposta, o sistema fica como está.
  - **Como nasceu:** lendo o código, o plano do conserto do #646 achou que a peça de diálogo da biblioteca **não trata tecla nenhuma** — então o Esc não fecha nenhum diálogo que a usa, inclusive os 5 da tela de organizações, enquanto a maquete aprovada fecha. É assim desde 26/05, anterior ao bloco. **O comportamento foi LIDO no código e ainda não foi conferido no navegador** (declarado no cartão).
  - **Opções:** (a) um bloco próprio da biblioteca dá o Esc a todos os diálogos de uma vez; (b) entra no próximo PR da tela de organizações (PR-c), junto da pendência do Esc no painel; (c) fica como está.
  - **RECOMENDAÇÃO (não é decisão):** **(a)** — o defeito é da peça, não da tela: consertando a peça, todos os diálogos ganham o Esc e nenhuma tela precisa repetir o conserto. Fechar com Esc é o que o teclado e os leitores de tela esperam de um diálogo. Contra: é um bloco a mais, pequeno.
  - **Até a resposta:** o Esc continua sem fechar os diálogos, como hoje.
- **Outras esperas citadas na madrugada, que NÃO são destes 5 cartões:** o `aws login` também segura a publicação do login novo, do passo P3 ao P6 (os passos P0a, P0b, P0c, P1 e P2 estão feitos — ver a seção de 28/11 no `status-geral.md`); o banco legado e o plano de 15 dias seguem adiados, à espera da ordem do dono (`D-DONO-2711-LEGADO-ADIADO`); e **desligar a infraestrutura na nuvem só com ordem explícita**, porque o "pode tudo" das 23:28 de 27/11 não inclui isso.

- **apenso (2026-11-28, Emenda 1.7 do `B-PLAT-ORG-REAL`, PR #646, C28, item 7) — o cartão (4), `admin-quando`, nasce de um conflito, registrado aqui (§A2):** a maquete que o dono aprovou em 24/11 mostra "Criar administrador" em toda organização que não é de sistema, desligado na suspensa, com o título "Reative a organização para criar administrador"; o plano do bloco o restringia a quem está sem administrador ativo (uma linha escrita na E1.2, depois da aprovação do lote, e repetida no contrato da tela), e essa restrição nunca foi levada ao dono. **Vale a maquete** (C05 da Emenda 1.7): o botão existe em toda organização que não é de sistema, para quem tem `platform:users:create_admin`, e fica desligado na que não está ativa. A restrição do plano fica parada até a resposta do cartão. A primeira versão da Emenda 1.7 tinha aplicado a restrição, que é a opção (b) do cartão; a Revisão 1 desfez isso, porque recomendação não vira padrão. Pela leitura do código da `main` (não executada nesta parte), a criação só é recusada em organização que não está ativa (`inactive_tenant`), e não por já haver administrador: a crítica mediu o 400 na suspensa, e o 2º administrador numa organização ativa fica para o roteiro de navegador da conferência (passo 11-bis do G2).
- **apenso (2026-11-28, Emenda 1.7 do `B-PLAT-ORG-REAL`, PR #646, C28, item 9) — quando e por onde as perguntas da E1.7.10 foram ao dono:** os cartões (3) `plano-troca-tela`, (4) `admin-quando` e (5) `esc-dialogos` são as perguntas 1, 2 e 3 da E1.7.10 da Emenda 1.7. As perguntas 1 e 2 entraram na página de decisões na **versão 11, à 01:18 de 28/11**; a pergunta 3, na **versão 13, às 02:31**, logo depois de a Revisão 2.1 achar que o Esc não fecha os diálogos (registro do orquestrador fora do repositório, `~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.6617 e l.6670). As três seguem abertas, sem padrão provisório, e nenhuma segura o conserto do #646. **Divergências declaradas (§A2):** (a) a abertura desta entrada diz que `plano-troca-tela` e `admin-quando` foram "citados no registro às 02:13"; a fonte dá 01:18, na versão 11. Vale a fonte, e a linha de cima não é editada. (b) A E1.7.10 mandava levar as perguntas "no artefato Estado, pelo seletor, antes do passo 0"; o meio registrado é a página de decisões, com o seletor de cada cartão, e a versão 11 (01:18) saiu logo depois do lançamento da crítica do passo 0 (01:17:52, l.6618). Nenhuma das duas diferenças muda o que as perguntas seguram.
- **apenso (2026-11-28, Emenda 1.7 do `B-PLAT-ORG-REAL`, PR #646, C28, item 10) — o cartão (5), `esc-dialogos`, nasce de um conflito, registrado aqui (§A2):** a maquete aprovada fecha o diálogo com Esc; a peça de diálogo da biblioteca (o `Modal` de `frontend/src/components/ui/index.tsx`) não trata tecla nenhuma, e por isso nenhum dos 5 diálogos da tela de organizações fecha com Esc (fato N7 da Emenda 1.7; leitura de código, ainda não medida no navegador). Medido pelo planejador no `139cdfdda` e na `599cdd654`, e pelo redator na `80e9fc4ba`: `git grep -c -i -E "escape|keydown"` em `frontend/src/components/ui` e `frontend/src/layouts` não acha nada; o `Modal` sem tecla vem do commit `fb0ea65ba` (26/05/2026), e o PR não toca o arquivo. **Nada muda no PR-b:** o conserto mora na biblioteca, que o PR-b é proibido de tocar e que serve a todo diálogo do sistema; pôr um ouvinte de tecla em cada diálogo seria criar fora da biblioteca o que é dela (§4, item 3 do contrato). O Esc saiu da promessa da E1.7.5 e não ganhou teste, porque um teste dele nasceria verde e nenhuma mutação o mataria. A pergunta 3 fica aberta com o dono, e o fato entra como linha nova na `P-PLAT-ORG-ESC-NO-PAINEL`.

### Apenso de 2026-11-28 — respostas do dono aos cartões `plano-troca-tela`, `admin-quando` e `esc-dialogos`

As três respostas abaixo completam no repositório o registro que faltava à C3-04 da junta do #646. O texto entre aspas é o texto literal do cartão escolhido pelo dono; quem registra não escolhe nem reescreve a decisão.

- **15:14:46 — `plano-troca-tela` = (a):** *"Uma tela própria de contrato, em bloco próprio, com junta completa"*. O #646 continua sem trocar plano, falhando fechado; a tela e o seu bloco são trabalho próprio.
- **15:15:12 — `admin-quando` = (b):** *"O botão some quando já há administrador ativo; o segundo se cria pela tela de usuários da organização"*. Esta resposta supera o apenso do item 7 do C28, que dizia **"Vale a maquete"**, e o trecho **"Até a resposta"** do cartão (4), que dizia que o botão aparecia sempre. O #646 implementa a opção (b) desde o commit `d3b71c430`, pela Emenda 1.10.
- **15:15:34 — `esc-dialogos` = (a):** *"Um bloco próprio da biblioteca dá o Esc a todos os diálogos de uma vez"*. **Leitura do orquestrador, declarada (§A6):** o foco dos diálogos — A-13 da Emenda 1.9 — vai para o mesmo bloco próprio da biblioteca, junto do Esc.
- **Superação explícita:** a frase **"Nenhuma das 5 está respondida"** ficou superada para estes três cartões. Os outros dois também têm registro posterior próprio nesta mesma página: `antivirus-idade` em `D-DONO-2811-ANTIVIRUS-168H-PROVISORIO` e `indice-rateio` em `D-INDICE-RATEIO`; este apenso não altera nenhuma dessas duas decisões.

## D-ORQUESTRADOR-DESVIOS-2811 (2026-11-27 23:52 a 2026-11-28 06:1x SP) — os 10 itens que restam da §5 da fonte: 9 erros (7 com a lição, 2 sem lição escrita na fonte) e 1 fato sem rótulo de erro

> **Registro próprio, como pedem o §A6 (não esconder conflito) e a regra de rastreabilidade.** A fonte é a §5 da conferência de completude da madrugada de 28/11, que lista 12 itens (11 erros e 1 fato, o 12º, sem rótulo de erro). **Os 2 primeiros NÃO se repetem aqui, porque já estão na `main`:** o das respostas do dono lidas com 1h15 de atraso (22:06–22:08, lidas às 23:21) está no achado de processo declarado de `D-DONO-2711-CARTOES-NOITE`, e o do m3 dito ao dono como prova da recusa do antivírus (23:10) está na divergência (a) de `D-ITEM27-DIVERGENCIAS-2711`. Os 2 desvios de 21:03 e de 21:08, anteriores à janela, estão em `D-ORQUESTRADOR-DESVIOS-2711`. Restam os 10 abaixo.
>
> **Onde a fonte NÃO escreve lição, isto está dito em cada item** — pelo precedente do achado F08 da revisão `rev-654-cl`: registrar como gravada uma lição que a fonte não gravou é fato falso.

- **(3) 23:52, ferramenta — o resolvedor de pasta de sessão trocou de pasta sozinho.** O vigia que lê o status dos braços ficaria cego para 3 deles. **Lição e conserto (gravados na fonte):** fixar a variável de ambiente da pasta de sessão no início da sessão, antes de lançar braço ou vigia. Virou a pendência **`P-SESSAO-DIR-TROCA-SOZINHA`**, registrada neste PR — o erro está DENTRO do corte do #654, mas não entrou nele. Nenhum id de pasta vai para o repositório (higiene do repositório público).
- **(4) 00:18, achado às 01:15 — o merge do #647 com `--delete-branch` apagou a base do #650 e do #651, e o GitHub fechou os dois PRs.** Os dois eram empilhados sobre o ramo do #647; o GitHub fecha o PR cuja base some. **Conserto (medido):** às 01:16 foram abertos o **#655** (no lugar do #650) e o **#656** (no lugar do #651), contra a `main`, com o mesmo título e corpo e uma nota do motivo; os PRs fechados ganharam comentário apontando o substituto; os ramos ficaram intactos e a junção foi verificada (0 linha perdida). **Lição (gravada):** antes de `gh pr merge --delete-branch`, rodar `gh pr list --base <ramo>` e, havendo PR dependente, redirecioná-lo com `gh pr edit <N> --base main` **ANTES** do merge. Aplicada no mesmo dia: os merges do #655, do #656, do #657 e do #658 conferiram os dependentes antes.
- **(5) 00:42, lido às 01:15 — o fim de um braço de junção foi visto 33 minutos depois**, porque o vigia demorou a avisar durante um turno longo. **Lição (gravada):** conferir o status dos braços **direto**, entre um passo e outro, sem depender só do vigia.
- **(6) 01:44, achado às 02:28 e às 02:45 — o mandato de um dev do índice mandou "atualizar o inventário pelo procedimento do teste" SEM emenda, e 5 arquivos saíram do PERMITIDO**, entre eles 2 do rateio do custo da nuvem (dinheiro) e 3 censos que a tabela nova força. O dev seguiu o mandato; o plano mandava PARAR e pedir emenda. **Conserto:** a **Emenda E2** do plano, escrita antes de a junta aceitar o código (`D-EMENDA-ANTES-DO-CODIGO`), com as duas saídas do rateio, os 3 censos com limite e mutação, e o erro declarado; o cartão `indice-rateio` foi ao dono. **Lição (gravada e dada aos braços):** conserto que pede mexer fora do PERMITIDO **para antes do código**, e a emenda vem antes.
- **(7) antes das 03:45 — o rótulo de hora de uma versão da página de decisões foi digitado sem medir.** A versão 15 saiu rotulada "03:47" antes dessa hora. **Lição:** a fonte **NÃO escreve uma**; registra que a regra que já existe vale — **hora se mede**, não se digita.
- **(8) 04:45 — o worktree e o ramo local do #657 foram removidos ANTES de o merge passar, e o merge foi recusado porque o PR estava `BEHIND`.** Sem perda: o remoto ficou intacto. **Conserto (medido):** `gh pr update-branch 657` às 04:45:38 gerou o head novo `2d7771715`, conferido como igual nos 4 arquivos do PR; o merge saiu às 05:14:37 **pela ordem certa** — comando próprio, sem `--delete-branch`, `MERGED` conferido, e só então o apagamento do remoto. **Lição (gravada):** conferir o `mergeStateStatus` (diferente de `BEHIND`) antes de remover worktree e ramo, **ou** limpar só depois de o `gh pr merge` confirmar.
- **(9) 04:54 — a F2 do #646 foi lançada com a pré-condição velha** (o mandato, escrito às 04:24, mandava parar se o CI da F1 estivesse vermelho; às 04:46 o vermelho já tinha sido classificado como o RV17 do arnês, alheio ao bloco). O dev **parou certo**, pelo mandato, e nenhum arquivo foi tocado. Custo: cerca de 4 minutos e uma consulta; relançado às 05:00:37 com a pré-condição atualizada. **Lição:** **já existia** — a premissa do mandato se mede no disparo, não na hora em que ele é escrito.
- **(10) 05:20, achado às 06:12 — 2 vigias "parados" com TaskStop continuaram vivos como processos** e consumiram os avisos de 05:26 (o fim da F3 do #646) e de 05:37 (o fim da conferência da E3), escrevendo numa saída que ninguém lia. Custo: cerca de **45 minutos parados** nesses 2 eventos. **Lição (gravada):** **nunca rodar vigia em dobro** e **nunca parar vigia com TaskStop**, porque o processo filho sobrevive e rouba o aviso — deixar o vigia sair sozinho no próximo fim; e conferir entre um passo e outro pelo arquivo de status de cada braço.
- **(11) ~06:1x, ferramenta — a 1ª espera de conta disponível saiu cedo**, porque o verificador aceitava 95% de uso como disponível; foi corrigido. **Lição:** a fonte **NÃO escreve uma**.
- **(12) 00:23 a 02:22 — o artefato de estado e o painel ficaram parados por cerca de 2 horas.** A fonte registra isto como **FATO, sem rótulo de erro e sem lição**: o estado v300 só saiu às 02:22. Repete-se aqui como fato, não como erro classificado.

## D-DONO-2811-ANTIVIRUS-168H-PROVISORIO (2026-11-28 ~07:26 SP) — o dono autoriza o provisório do antivírus: o limite de idade da base sobe de 72 h para 168 h, com volta

> Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7034 a l.7041 e l.7105 a l.7109). É a **opção A do cartão `antivirus-idade`**, aberto na madrugada em `D-ORQUESTRADOR-2811-CARTOES-ABERTOS`; o cartão saiu da fila às 07:56–07:59 como "respondido no chat", com aviso no topo (l.7079). **Nenhum nome de recurso de nuvem entra neste registro** (repositório PÚBLICO — Parte B §2 item 8 e `P-REPO-NOMES-DE-RECURSO-NA-MAIN`): dizem-se **"a receita da API"** e **"o serviço da API"**, sem nome nem número.

- **A fala do dono (literal, ~07:26 de 28/11):** *"podde fazer a provisorio"* — isto é, **a opção A do antivírus**: o limite de idade da base do antivírus sobe de **72 h para 168 h**, de forma **provisória e com volta**. A grafia é a do dono, **sem correção editorial**: a fonte foi consertada às **12:15 de 28/11**, porque a 1ª versão daquela linha trazia a fala corrigida (*"pode fazer o provisório"*), por erro do orquestrador.
- **O que foi lido antes de escrever (07:26:59 e 07:27:12):** há **1 cluster e 2 serviços** — o do antivírus na **revisão 3** e o da API na **revisão 5**; o da API estável (**1/1, `COMPLETED`**). A revisão 5 tem **`CLAMAV_MAX_DB_AGE_HOURS = 72`** declarado, com **18 variáveis e 9 segredos** (os valores não foram mostrados) e `NODE_ENV=production`.
- **O que foi aplicado, e quando (07:27 a 07:30):**
  - **07:27:27 — a revisão 6 da receita da API foi registrada.** A comparação por máquina deu **exatamente 1 diferença** em relação à revisão 5: **a variável em 168**.
  - **07:27:40 — o serviço da API passou à revisão 6.** **07:30:20 — estável:** 1 implantação, `COMPLETED`; a tarefa nova, `RUNNING` e `HEALTHY`, desde **07:28:31**. **A API respondeu 200 às 07:29 e às 07:30.**
  - Os JSON da receita, com os valores de ambiente, **foram apagados depois do uso**.
- **A medida dos logs (leitura liberada): desde 03:00, 0 eventos** de `signatures_stale`, `evidence_scan_failed`, `scanner_unavailable`, `evidence/upload` e `attachments` — **ninguém tentou enviar arquivo enquanto o portão esteve fechado**. Conferido de novo às **08:16–08:19**: nos logs da API **desde 07:28, 0** de cada um dos mesmos 5 eventos; as **~1741 linhas** com "scan" são **"Job completed."** (nível 30, informativo), amostradas em 400.
- **A base do fornecedor NÃO mudou:** às 08:16–08:19 o DNS do fornecedor tinha sido atualizado às **08:00**, mas a daily **segue em 28194** — ainda não há base nova, e a volta para 72 h continua esperando.
- **A VOLTA — pendência `P-CLAMAV-VOLTA-72H`, registrada neste PR:** quando o DNS `current.cvd.clamav.net` mostrar uma daily **acima da 28194** e o antivírus a carregar, **o serviço da API volta à revisão 5**, com o **"pode" do dono**. O comando: `aws ecs update-service --task-definition <família>:5`. Enquanto os 168 h valerem, **o orquestrador confere a versão no DNS a cada sessão**.
- **Armadilha medida (fica para quem repetir a leitura):** no Git Bash o nome do grupo de log começa com `/` e o MSYS o converte em caminho do Windows, o que dá `InvalidParameterException`; é preciso **`MSYS_NO_PATHCONV=1`**.
- **O que esta decisão NÃO é:** não fecha **`P-CLAMAV-IDADE-PELA-PUBLICACAO`** (ALTA) — o critério de idade medido pela data de PUBLICAÇÃO segue como está; os 168 h são **provisórios** e só afastam o fechamento do portão enquanto o fornecedor não publica base nova. Também não toca `P-CLAMAV-FRESHCLAM-SO-NO-BOOT`.

## D-DONO-2811-TOPO-QWEN4 (2026-11-28 ~08:07 SP) — o topo sai do Fable e vai para o Qwen 4 Max, pelo braço externo; o Fable fica guardado

> Fonte: `~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7096 a l.7103 (e l.7146 e l.7153 a l.7164, pela cota). Entra no contrato — **`CLAUDE.md` e `AGENTS.md`, §C7 item 6 — neste mesmo PR**, espelhado; até aqui o contrato dizia Fable.

- **A fala do dono (literal, ~08:07 de 28/11):** *"economizar fable, trocar  por qwen4"*.
- **O que muda:** o **papel de topo do §C7.6 sai do Fable e vai para o Qwen 4 Max** (braço `Q4`), pelo **braço externo**. Isso cobre **o plano de bloco novo, a emenda com decisão de desenho e a auditoria do topo depois de junta (§C7 item 10(5))**. **O Fable fica guardado.**
- **As 4 leituras do orquestrador, declaradas como tal (§A6), que o dono pode desfazer:**
  1. **o cruzamento continua:** o plano do Q4 é criticado por **outra casa** (Claude Opus ou Codex), **nunca** pelo Qwen 3.8 nem pelo 4 Max;
  2. **tela continua só no Claude**, em Opus (`D-DESIGN-SO-CLAUDE`);
  3. **se o Qwen 4 faltar, o topo cai para o Opus, declarado;**
  4. **o subagente `planejador-mestre` não é invocado**, porque o frontmatter dele fixa o Fable. **O corpo dele serve de base ao mandato do Q4.**
- **Em curso, como a fonte registra:** nada roda em Fable agora (a referência de tela é Opus). As memórias de trabalho foram atualizadas: `project-fable-suspenso-0211` e `feedback-qwen-38-padrao-4max-extremo`.
- **A decisão não rodou na manhã de 28/11 (fato, não revogação):** às **09:37** a cota do mês do plano do Qwen esgotou e **o Qwen 4 ficou sem cota** — valeu a **leitura 3**, declarada às 08:08: **o topo caiu para o Opus, declarado**. Com a cota nova que o dono comprou (~11:08), **o topo continua no Qwen 4**, como ele decidiu às 08:07 (`D-DONO-2811-QWEN-COTA-NOVA`).
- **Nada foi apagado:** a **escada de fallback do §C7 item 6-bis** e o **frontmatter `model: fable`** do `planejador-mestre` continuam escritos como estavam; a leitura 4 é justamente a de que esse subagente **não é invocado**, e quem invoca passa a montar o mandato do Q4 a partir do corpo dele. A linha da tabela de níveis conserva o Fable, com a data em que valia.

## D-DONO-2811-QWEN-COTA-NOVA (2026-11-28 09:37 e ~11:08 SP) — a cota do mês do plano do Qwen esgotou e o dono escolheu "Comprar mais cota"

> Fonte: `~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7137 a l.7146 e l.7153 a l.7164. **Higiene (repositório PÚBLICO):** a chave nova fica **FORA do repositório, na máquina do orquestrador**. Este registro **não** traz a chave, nem parte dela, nem prefixo, nem nome de variável de ambiente, nem caminho de arquivo de configuração.

- **09:37 — A COTA DO MÊS DO PLANO DO QWEN ESGOTOU.** Medido por chamada mínima ao serviço: **HTTP 429 `Throttling.AllocationQuota`**, *"Your token-plan 1-month quota has been exhausted. The quota will reset at 12-26 16:00:00 UTC"* — ou seja, **voltaria em 26/12 às 13:00 SP**. O serviço responde (o `/models` dá **200 em ~1 s**), mas **recusa todo modelo do plano**: Qwen 3.8, Qwen 4 e o DeepSeek pelo plano.
- **Os 5 braços do plano pararam por volta das 08:52** (o log de todos parado em `ERROR: Reconnecting... 1/5`), e o orquestrador só viu às **09:32**, 40 minutos depois — erro e lição em `D-ORQUESTRADOR-DESVIOS-2811-MANHA`, item 1.
- **09:36 — os 5 foram encerrados pelo orquestrador**, depois de medir o parcial de cada um:
  - `dev-indice-f5-qw` (**#653**): a **F5 empurrada, `3a38dbba6`**. O CI dela tem o **push verde** e o **pull_request vermelho só no RV16** (o 42883 do `teardown`, o modo conhecido que o #659 conserta), com **1535 testes e 1 falha**;
  - `dev-teardown-sp-qw` (**#659**): **o ajuste empurrado, `5c3a82271`**, com o **CI verde nas 2 rodadas** (46140088544 push e 46140091852 pull_request). **Faltou o passo 10, o corpo do PR, que não cita o savepoint**;
  - `rerev-660-qd`: **nada medido**;
  - `conf-ref-646-qw`: **só o esqueleto do parecer**;
  - `emenda3-marca-s1-q4`: **nada escrito**, e o plano da marca **não foi tocado** (não há `.antes-emenda3`).
- **~11:08 — o dono respondeu às 2 perguntas** (o seletor ficou aberto das **~09:38 às ~11:08**):
  - na **"Cobertura"** escolheu **"Comprar mais cota"**;
  - no **"Topo"** mandou, no campo livre, **uma chave nova do plano**.
- **Leitura do orquestrador, declarada (§A6):** a cota nova **devolve o Qwen**, e **o topo continua no Qwen 4**, como o dono decidiu às 08:07 (`D-DONO-2811-TOPO-QWEN4`).
- **11:08–11:10 — a instalação, sem o valor aparecer:** a chave nova foi instalada **na máquina do orquestrador, FORA do repositório**, e **o valor nunca foi impresso nem gravado em arquivo**; o teste mínimo deu **HTTP 200 no qwen3.8-max e no qwen4-max**. A pedido do dono (literal: *"faca tambem login na extencao aqui"*), às **11:10** a extensão de código do editor recebeu a mesma chave, e a cópia anterior foi guardada ao lado; a extensão só a usa numa sessão nova dela, e o editor **não foi recarregado**, para não derrubar a sessão em curso.
- **11:11 — os 4 sucessores do Qwen foram lançados, cada um com identidade nova:** `rerev-660-qd2`, `conf-ref-646-qw2`, `emenda3-marca-s1-q4b` e `dev-teardown-sp2-qw`. **Às 11:16 os 4 escreviam no log, sem erro.** No mesmo minuto, a **F4 do #646 seguiu no Codex 2** (`dev-plat-org-b-e17-f4c-cx2`), conta que estava livre desde 09:52 e ociosa pela espera da pergunta.
- **Os outros braços na mesma hora (fato de cobertura, como a fonte o escreve):** Codex sem cota até 09:49 (conta 2), 11:53 (3), 12:51 (5), 13:14 (1) e 14:41 (4, na semana); o Azure com US$ 1,40; a DeepSeek direta com US$ 0,96; o OpenRouter e a Kimi zerados; o Antigravity com Claude e GPT em 0% até 01/12 e o Gemini livre, só como 2º revisor.

## D-ORQUESTRADOR-2811-PLANO-QWEN-TERMOS (2026-11-28, ~11:1x SP) — o horário e os termos do plano do Qwen, como fato medido nas páginas oficiais

> **Registro de FATO, não decisão do dono (§A1).** O **id é do redator deste registro** (leitura declarada, §A6): a fonte não nomeia este item. Fonte: `~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7165 a l.7169. O dono pediu o melhor horário (literal: *"acesse https://modelstudio.console.alibabacloud.com/... e vaja o melhor horario"*); **a página exige login** e a sessão não tem nenhum navegador conectado (nem o navegador embutido, nem o computer-use). Vale aqui o que **as páginas públicas oficiais do fornecedor, atualizadas em novembro de 2026**, dizem. **As 4 fontes oficiais, com o link de cada uma** (entraram na fonte às **12:31 de 28/11**, porque a 1ª versão daquela linha não as trazia — é o achado **R661-04** da revisão `rev-661-cx2`, consertado neste PR): [Token Plan usage and quota](https://www.alibabacloud.com/help/en/model-studio/token-plan-usage-quota), [Token Plan Personal overview](https://www.alibabacloud.com/help/en/model-studio/token-plan-personal-overview), [Token Plan FAQ](https://help.aliyun.com/en/model-studio/token-plan-personal-faq) e [o blog do Token Plan for Individual](https://modelstudio.alibabacloud.com/intl/blog/model-studio-token-plan-individual/). Citação literal e verificável, como pede a lição dos braços de 28/11; a 1ª versão deste registro publicou os fatos sem os links e a pergunta ficou gravada no diário do redator (P1) — ela foi respondida pelo orquestrador, que pôs os links na fonte.

- **Fora de pico: das 22:00 às 08:00 UTC+8 = 11:00 às 21:00 SP**, com o **qwen3.8-max a 60% de desconto** e o **`deepseek-v4-pro-0813` a 50%**.
- **O qwen4-max não tem desconto** — o modelo do topo (`D-DONO-2811-TOPO-QWEN4`) fica fora da janela de preço.
- **A cota é mensal e volta no dia da assinatura** — **sem janela de 5 horas nem semanal**. É a cota que esgotou às 09:37 e que o dono recomprou (~11:08): `D-DONO-2811-QWEN-COTA-NOVA`.
- **Termos de uso, com a citação literal:** o plano é **só para uso interativo**, e é **proibido** em *"automation scripts, custom application backends, or any non-interactive batch call scenarios"*, **sob pena de suspensão ou de banimento da chave**.
- **O risco foi dito ao dono** (fato que a fonte registra). **Nada aqui decide nem relaxa:** o enquadramento do uso dos braços nestes termos é do dono, e enquanto ele não disser outra coisa o plano segue como está, com o risco declarado.

## D-ORQUESTRADOR-DESVIOS-2811-MANHA (2026-11-28 07:40 a 12:31 SP) — os 6 erros do orquestrador da manhã, cada um com a lição como a fonte a escreve

> Registro próprio, como pedem o §A6 (não esconder conflito) e a regra de rastreabilidade; continua `D-ORQUESTRADOR-DESVIOS-2811` (os 10 itens da madrugada). **O id é do redator deste registro** (leitura declarada, §A6): a fonte não nomeia este conjunto. Fontes: `~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7059 a l.7233, e `~/erp-pausa-2026-10-03/prompts/LICOES-DOS-BRACOS.md`, l.19 e l.87. **Onde a fonte NÃO escreve lição, isto está dito em cada item** — pelo precedente do achado F08 da revisão `rev-654-cl`: registrar como gravada uma lição que a fonte não gravou é fato falso.

- **(1) 08:52 → 09:32 — 40 minutos sem ver os 5 braços travados.** Os 5 braços do plano do Qwen pararam por volta das **08:52** (o log de todos parado em `ERROR: Reconnecting... 1/5`), e o orquestrador **só viu às 09:32, 40 minutos depois, porque o vigia só acorda com `fim`**. **Lição (gravada na fonte, l.7138):** *"braço parado em reconexão não escreve `fim`; a idade do log tem de ser medida a cada volta, e não só quando o vigia acorda."* **Conserto (medido, l.7170):** o vigia ganhou o **alarme de braço travado** (`~/erp-pausa-2026-10-03/ferramentas/vigia-bracos.sh`, com backup `.bak-2811`): **acorda quando um braço ainda em `inicio` fica 25 min ou mais sem mexer no log**.
- **(2) a hora do merge do #657 foi escrita antes de medir, e corrigida em seguida.** O PR de registro **#660** escreveu o merge do #657 às **05:14:45**; a revisão independente `rev-660-cx5` mediu **05:14:37** (achado **R660-03**, BAIXO, 08:01). **Conserto (medido às 08:42, `reg-2811-fix-qw`, head `9f9cb4c63`, ENTREGA-CONCLUIDA):** a hora errada estava em **3 arquivos, não em 1**. **Lição:** a fonte da manhã **NÃO escreve uma** para este item; a lição gravada está nas lições dos braços (`~/erp-pausa-2026-10-03/prompts/LICOES-DOS-BRACOS.md` l.87, de 28/11, PR #660): *"Hora também se copia do comando (`gh pr view <n> --json mergedAt`), nunca de memória: o #657 saiu 8 segundos adiantado."*
- **(3) 07:40–07:50 — o roteiro de retomada não servia mais, e foi consertado.** Classificação declarada: a fonte registra isto como **conserto de ferramenta do orquestrador**, sem rótulo de erro. O roteiro (`~/erp-pausa-2026-10-03/ferramentas/retomada.sh`, fora do repositório) tinha **3 defeitos**: **(a)** lia o estado na **7ª coluna**, mas **1868 das linhas** têm o estado na **2ª**; **(b)** o laço lia a **entrada padrão**, e a lista parava no meio — agora ele lê pelo **descritor 3**; **(c)** percorria as **2540 linhas**, com **232 entradas antigas** sem "concluido", estourava os **5 minutos** e não chegava às vivas — agora olha **só hoje e ontem** e conta as ignoradas. **Depois do conserto, roda em 41 s e mostra só o que vive.** 11 entradas de 27 e 28/11 foram fechadas no registro de agentes como concluídas ou substituídas, e o backup ficou em `agentes-vivos.tsv.bak-2811-0750`. **Lição:** a fonte **NÃO escreve uma** — registra os defeitos, o conserto e a medida.
- **(4) 11:24 — o verificador de junção foi usado num squash.** No merge do **#660**, o `verifica-juncao.sh` **não serve para squash, porque espera 2 pais, e deu falso alarme**. **O que valeu, medido:** a **comparação de árvores** — a árvore do squash `80e9fc4ba` é **idêntica** à do head conferido (`0454f2efa471`, com o pai igual à base do PR), em **5 arquivos**. **Lição:** a fonte **NÃO escreve uma**; ela registra a regra que vale no lugar da ferramenta — **em squash, vale a comparação de árvores**.
- **(5) 12:15 — a fala do dono sobre o antivírus foi gravada CORRIGIDA na fonte, em vez de literal.** Às **07:32** a crônica trazia a fala do dono **corrigida** (*"pode fazer o provisório"*), e não o que ele escreveu. **Conserto (medido):** às **12:15** a fonte foi consertada para a **literal**, *"podde fazer a provisorio"*, **com uma nota na própria linha**; é a literal que está agora neste registro, nos **3 lugares** em que a fala aparece (`controle/decisoes.md`, `controle/pendencias.md` e `docs/status-geral.md`). Achado **R661-01** (MEDIO) da revisão `rev-661-cx2` do **#661**. **Lição:** a fonte **NÃO escreve uma**; vale a que já está gravada em `~/erp-pausa-2026-10-03/prompts/LICOES-DOS-BRACOS.md` **l.19** — *"Citação é literal e verificável: só ponha entre aspas o que um `grep -n` acha no arquivo citado, com o caminho e a linha."*
- **(6) 12:31 — os fatos dos termos do plano do Qwen foram gravados SEM a evidência (os links oficiais).** A 1ª versão da linha da fonte dizia só *"As páginas públicas oficiais da Alibaba (atualizadas em novembro de 2026)"*, **sem o link de cada página**; o registro publicou o horário, os descontos, a cota e os termos **sem a evidência verificável**. A revisão registrou ainda, sobre o redator, que ele **declarou a ausência no diário (P1) em vez de parar e gravar a pergunta**, como mandava o mandato dele. **Conserto (medido):** às **12:31** os **4 links oficiais entraram na fonte**, e é com eles que a entrada `D-ORQUESTRADOR-2811-PLANO-QWEN-TERMOS` está agora. Achado **R661-04** (MEDIO) da mesma revisão. **Lição:** a fonte **NÃO escreve uma**; vale a mesma de (5) — `~/erp-pausa-2026-10-03/prompts/LICOES-DOS-BRACOS.md` **l.19** (citação literal **e verificável**).

## D-DONO-2811-MAPA-SEM-TITULO (2026-11-28, entre 12:28 e 12:30 SP) — o Mapa Operacional fica SEM título visível, como no desenho de agosto; resolve o conflito `D-MAPA-PIXEL` × `sb-04`

> Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7226). **O id é o que a fonte dá.** A pergunta foi feita ao dono **com o desenho de cada opção**, e o **conflito abaixo foi registrado ANTES da pergunta** (§A2 — sem consolidação silenciosa). O conflito nasceu na **Emenda 3 da fatia S1 da marca**, que quis tornar visível o `h1` de `/operations/map`, e na **crítica de outra casa** a essa emenda (**VOLTA** às 12:22: 1 ALTO, 5 MEDIO e alguns BAIXO).

- **A fala do dono (literal, entre 12:28 e 12:30 de 28/11):** *"Sem título, como o seu desenho"* — **é a opção que ele escolheu** entre as opções que a pergunta levou, cada uma com o seu desenho.
- **O que decide:** o **Mapa Operacional fica SEM título visível**, como no desenho de agosto. **O item amarelo na sidebar mostra onde a pessoa está**, e o **`h1` para leitor de tela continua** — a acessibilidade não sai junto com o título visível.
- **O conflito registrado antes da pergunta (§A2): `D-MAPA-PIXEL` × `sb-04`.**
  - **De um lado, `D-MAPA-PIXEL`** (2026-08-06, `controle/decisoes.md` **l.1111**), **item 3 — "Chrome da página (J-MAPAS-6/Ω1)"** (l.1127): *page-heading*, SummaryCards, barra de filtros e params de URL `status|team|stale|q` **saem** do Mapa Operacional. É o lado do **desenho que o próprio dono fez** e que aquela decisão manda recriar **"pixel a pixel"**. A crítica registrou que **a Emenda 3 não citou esta decisão**.
  - **Do outro, a resposta `sb-04`** do dono (`controle/decisoes.md` **l.6914**, 27/11 às **16:13:11**): "a busca e o sino" → **"sidebar"**, isto é, o shell **sem barra de cima** — é o mesmo lado que o **C1** de `C-MARCA-LOGIN-SIDEBAR` registra (`sb-04` = "sidebar", sem barra de cima). Sem topbar, o lugar do título da página deixou de ser óbvio, e a Emenda 3 propôs o `h1` compacto visível no mapa.
  - **Como fica:** **vale a decisão do dono** (§A1) — **sem título visível**. **Leitura deste redator, declarada (§A6):** a resposta confirma o lado `D-MAPA-PIXEL` — o "desenho de agosto" é o protótipo que aquela decisão manda recriar; e a `sb-04` **continua valendo** para a busca e o sino na sidebar, nada nela muda.
- **O que esta decisão resolve:** o achado **ALTO** da crítica de outra casa à Emenda 3 (12:22) — com a linha literal, o título do mapa ficava **sem recuo** (x **236** e y **60**, contra **24/24** nas Aprovações) e, no shell da S1, **caía no canto do cartão e sob a área do botão "Recolher menu"**. Sem título visível, **o achado perde o objeto**. **A revisão 1 da Emenda 3** (`emenda3r1-marca-s1-q4`, o **topo** — `D-DONO-2811-TOPO-QWEN4`), lançada às **12:33**, carrega esta decisão e **cada achado da crítica decidido**.
- **O que esta decisão NÃO é (leitura deste redator, declarada, §A6):** a fonte dá a decisão **só para o Mapa Operacional**. Ela **não alcança** a outra rota da Emenda 3 (`/approvals`, onde o `div` vira `h1`), **não muda** as Telas Padronizadas de `D-OS-CABECALHO-PADRONIZADO` — que seguem com o cabeçalho delas — e **não revoga** a `sb-04`.

## D-DONO-2811-QWEN-MESMO-NIVEL (2026-11-28, recebida antes das 15:01:39 SP) — o Qwen fica no mesmo nível do Claude e do Codex

> Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7373 a l.7381) e a memória de trabalho `feedback-qwen-mesmo-nivel-claude-codex-2811`. **A fala é transcrita LITERAL, com os erros de digitação** — a lição de 28/11 é que a fonte não escreve uma fala corrigida (`D-ORQUESTRADOR-DESVIOS-2811-MANHA`, item 5).

- **A fala do dono (literal, recebida ANTES das 15:01:39 de 28/11, hora medida):** *"o Qwen fica no mesmo nivel do claude e codex"*.
- **O contexto (fato):** ela respondia ao estado do estudo Qwen × DeepSeek, em que a pergunta "quem verifica quando o Claude não pode" tinha na mesa o Codex, o Azure ou o DeepSeek. O estudo tratava o Qwen como braço **abaixo** do Claude e do Codex na hora de verificar; o dono o pôs **no mesmo nível**.
- **Leituras do orquestrador, declaradas como tal (§A6), que o dono pode desfazer:**
  1. **o Qwen é uma casa inteira, par do Claude e do Codex.** No cruzamento "um faz, o outro verifica" (§C7 item 11, `D-UM-FAZ-OUTRO-VERIFICA`), o Qwen **verifica** o Claude e o Codex e **é verificado** por eles, em **todo papel** que os dois ocupam: plano, crítica, dev, pré-revisão, conferência, cadeira, inspetor e porteiro;
  2. **nos níveis do §C7 item 6, o Qwen 4 Max é o TOPO** (`D-DONO-2811-TOPO-QWEN4`, 28/11 08:07) **e o Qwen 3.8 Max é o nível menor**, como o Opus e o Sol;
  3. **continuam valendo:** o 4 Max só em tarefa extrema e no topo; o horário barato e os termos do plano (`D-ORQUESTRADOR-2811-PLANO-QWEN-TERMOS`); o design só no Claude (`D-DESIGN-SO-CLAUDE`); o Gemini nunca revisor único (`D-GEMINI-SEGUNDO-REVISOR`);
  4. **a regra de 22/11 (as cadeiras da junta no Claude, `D-DONO-2211-J2S-CADEIRAS-CLAUDE`) NÃO muda por esta frase** — ela é do dono, e as cadeiras continuam no Claude até ele dizer outra coisa.
- **O que esta decisão muda no contrato:** o §C7 item 6 do `CLAUDE.md` e do `AGENTS.md` ganha um **parágrafo datado** com esta decisão e com a `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO`, com a frase de prevalência escrita. **Nada foi apagado** (§A2): a prevalência **se escreve**, não se apaga.
- **Nada conflita com o repositório (§A2):** o Qwen não aparece na tabela de níveis do §C7 item 6 como casa própria — a tabela tem as colunas "Claude Code" e "Codex", e o Qwen entra pelo **braço externo** (é assim que a `D-DONO-2811-TOPO-QWEN4` já o trata). Esta decisão registra o Qwen como **par** dessas duas casas, sem reescrever a tabela.

## D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO (2026-11-28, entre 15:06:52 e 15:13:24 SP) — os modelos de TOPO só em problema pontual de alta gravidade, e o esforço de todo braço ajustado para baixo

> Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7404 a l.7418) e a memória de trabalho `feedback-topo-e-esforco-so-alta-gravidade-2811`. **As duas falas são transcritas LITERAIS, com os erros de digitação e sem pontuação que o dono não escreveu.**

- **As falas do dono (literais, em DUAS mensagens):**
  - recebida **entre 15:06:52 e 15:12:46** (medidos): *"E ajuste o uso o esforço dos modelos, inclusive o seu, o framework, os modelos de topo, é só para problemas pontuais de alta gravidade."*
  - recebida **entre 15:12:46 e 15:13:24**: *"onde eu disse framework, entenda Fable."*
- **A segunda mensagem corrige o alcance da primeira (fato):** onde a primeira diz "o framework", leia-se **Fable**. O Fable é, portanto, **nomeado como modelo de topo** por esta decisão, junto com o Qwen 4 Max e o GPT-6 Astra.
- **O contexto (fato):** o estudo Qwen × DeepSeek mediu os braços **quase sempre em esforço alto** (Qwen 3.8: 34 de 49; Qwen 4: 25 de 25; DeepSeek pelo plano: 4 de 4; **nenhum em baixo**), inclusive no registro, contra a regra de 14/10. E o topo (o Qwen 4 desde as 08:07, antes o Fable) estava indo para **toda emenda e todo plano**. O dono quer gastar **menos cota e menos modelo caro**.
- **Leituras do orquestrador, declaradas como tal (§A6), que o dono pode desfazer:**
  1. **os modelos de TOPO — o Fable, o Qwen 4 Max e o GPT-6 Astra — só entram em problema pontual de ALTA GRAVIDADE.** Conta como tal o defeito que **perde dado**, **vaza entre organizações**, **quebra permissão** ou **erra dinheiro**, ou a **decisão de desenho que trava um conserto desses**. Não entra em plano de rotina, emenda de rotina, nem em toda reprovação de junta. **Plano e emenda de rotina vão ao nível menor** (o Qwen 3.8 Max, o Codex Sol ou o Opus), com crítica de outra casa;
  2. **o esforço padrão de TODO braço é o médio**, que é o piso do lançador (decisão de 02/11); **o alto só entra em problema grave, declarado** no lançamento e no registro; o baixo, onde o lançador deixar; **nunca se passa esforço alto por hábito**;
  3. **"inclusive o seu": os subagentes e os fluxos do Claude rodam em esforço médio e com menos agentes**, e fluxo com várias lentes só quando o risco pede. O esforço da conversa principal do Claude é escolhido pelo dono na ferramenta dele; o orquestrador não o muda por dentro.
- **O que esta decisão muda (PREVALÊNCIA ESCRITA, nada apagado — §A2):**
  - **a `D-TOPO-NO-PLANO-E-EM-TODA-REPROVACAO`** (2026-10-10, §C7 item 6): o topo **deixa de ser obrigatório no plano inicial de todo bloco e em TODA reprovação de junta**; passa a entrar **só no problema pontual de alta gravidade**;
  - **o alcance da decisão das 08:07 de 28/11 (`D-DONO-2811-TOPO-QWEN4`)**: o topo **continua sendo o Qwen 4 Max** — o que muda é **QUANDO** ele entra, nunca **quem** é. O parágrafo "PREVALÊNCIA DESTA DECISÃO SOBRE O TEXTO ANTIGO" daquela decisão continua valendo para o Fable guardado;
  - **a "auditoria do topo" do §C7 item 10(5)** e o replanejamento do protocolo de dificuldade (§C7.4) passam a ser chamados **só quando o problema é pontual e de alta gravidade**.
- **Aplicado na hora (fato):** às **15:13** o fluxo do estudo foi **parado** — os 4 verificadores rodavam no **esforço máximo herdado** — e as evidências parciais foram guardadas. O fluxo foi **retomado do mesmo run**, com os verificadores e o 2º conserto em **esforço médio**. O braço lançado em esforço **alto às 14:28**, antes da decisão, **terminou como estava**, declarado. A Emenda 1.9, lançada às **15:15:57**, já saiu em **Qwen 3.8, nível menor, esforço médio**.
- **O que esta decisão NÃO é (leitura deste redator, declarada, §A6):** ela **não revoga** o cruzamento "um faz, o outro verifica" (§C7 item 11), **não revoga** o design só no Claude, **não abre** o topo a modelo fora da tabela do §C7 item 6 e **não muda** a escada de fallback do item 6-bis.
- **Destinos:** o §C7 item 6 do `CLAUDE.md` e do `AGENTS.md` (parágrafo datado, com as duas falas literais e a prevalência) e as memórias de trabalho do orquestrador.

## D-DONO-2811-JUNTA-TRES-CADEIRAS-SEM-PORTEIRO (2026-11-28, entre 16:02:38 e 16:07:10 SP) — junta sempre com 3 cadeiras, uma votação só, conserto apenas dos achados das vermelhas, sem conferência antes e sem porteiro depois

> Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7434 a l.7450), a memória de trabalho `feedback-junta-tres-cadeiras-sem-porteiro-2811` e o mandato `~/erp-pausa-2026-10-03/prompts/gov-2811-juntas-qw.md`. **As falas são transcritas LITERAIS, com os erros de digitação** ("megeou", "tira-las").

- **A fala do dono (literal, recebida DEPOIS das 16:02:38):** *"Claude, vamos simplificar a arquitetura dessas juntas. É o seguinte, junta é com três cadeiras somente, independente se é dinheiro ou não. Por exemplo, as cadeiras estão voltando duas cadeiras aprovaram, a terceira achou problemas, a correção vai em cima dos achados da terceira cadeira, corrigiu, testou, segue o fluxo. Não volta mais para o começo, tá entendendo? E por nós estar usando CI/CD, aqui vamos excluir o porteiro. Não é necessário o porteiro. Fez os testes ali na junta, megeou, segue o fluxo. Consegue me entender? Sim ou não? Me faça uma proposta sem mexer nos arquivos ainda."*
- **As respostas dele à proposta do orquestrador (literais):**
  - recebida **antes das 16:06:53**: *"O inspetor, que confere o terreno antes da junta: vira um checklist meu, por comando. As conferências antes da junta tira-las. A crítica do plano, manter só nos blocos de dinheiro e de permissão"*;
  - recebida **entre 16:06:53 e 16:07:10**: *"pode fazer"*.
- **O contexto (fato):** o **#646** acumulou plano, **2 críticas**, **2 conferências**, emendas e uma **junta de 5 cadeiras** com inspetor e porteiro. O dono quer **velocidade**, com o **CI e a junta como prova**. Ele pediu a proposta **antes de mexer nos arquivos**, e a aprovou.
- **A proposta que o dono aprovou.** Ela é o **texto do orquestrador** — **leitura do orquestrador, declarada (§A6)**, e o dono pode desfazê-la — transcrita aqui **item por item**, no sentido:
  1. **Quando há junta:** continua como hoje. A **trava** manda para junta o bloco que mexe com **dinheiro, vazamento entre organizações, permissão, perda de dado ou porta externa**. **O resto tem 1 revisor mais o CI.**
  2. **A junta tem SEMPRE 3 cadeiras**, cada uma com uma competência. **Acaba a divisão em 4 ou 5.** Se o bloco tem muito a medir, **cada cadeira leva mais itens**, e a evidência continua sendo gravada aos poucos (**P1**).
  3. **Uma votação só:**
     - **as 3 verdes: merge**;
     - **alguma vermelha:** um **dev que não achou** conserta **SÓ os achados das cadeiras vermelhas**, com **teste que fica vermelho sem o conserto**. Um **verificador de outro modelo** roda os comandos de cada achado, confere o **CI inteiro** e confere que o conserto **ficou dentro dos achados**. Se o conserto passou disso, **volta ao dev para encolher, e a junta não volta**. Com isso verde, vem o merge;
     - **as cadeiras verdes não são refeitas, e a junta não volta ao começo.**
  4. **O inspetor de terreno vira um CHECKLIST DO ORQUESTRADOR, por comando, antes da junta:** o **CI do objeto concluído**, **um worktree e um banco descartável por cadeira que mede**, **nenhuma afirmação de ata anterior herdada como fato**, e a **inelegibilidade por nome**. **Não há mais agente inspetor.**
  5. **Saem as conferências antes da junta.** A própria junta **é** a conferência. A **pré-revisão de roteiro fixo antes da junta também sai** — **leitura do orquestrador, declarada**, porque ela é uma conferência antes da junta.
  6. **A crítica do plano fica SÓ nos blocos de dinheiro e de permissão.**
  7. **O porteiro sai.** No lugar, um **checklist do orquestrador, por comando, logo depois do merge**: a **árvore do merge igual à do objeto testado**, o **CI da `main`**, a **limpeza** (§C5) e o **registro**.
  8. **O que continua:** quem acha não conserta (§C7.4-bis); o verificador de outro modelo (§C7 item 11); **P1 a P8**; as paradas irredutíveis (§C7.5); e a **trava automática do nível** (§C7 item 10(2)).
- **O que esta decisão muda, por extenso (PREVALÊNCIA ESCRITA, nada apagado — §A2):**
  - **§C2 item 8 (`D-PORTEIRO-POS-MERGE`, 2026-08-12):** o agente `porteiro-pos-merge` **deixa de nascer e de ser chamado**; o **corpo do agente fica onde está** (`.claude/agents/` e o espelho `.agents/agents/`). No lugar do parecer dele, o **checklist pós-merge do orquestrador**. A etapa 8 do ciclo de vida passa a ser o checklist;
  - **§C7 item 1 (quórum "≥3", "unânime com 5 agentes") e item 1-ter(b) (quórum por risco):** a junta passa a ter **sempre 3 cadeiras**, inclusive nos blocos de dinheiro, segurança, permissão e perda de dado. **A unanimidade de 5 para as decisões críticas do item 1 não é alcançada por esta decisão** — o dono falou de **junta de bloco**, e a decisão crítica (produção, dependência nova, serviço externo pago) segue como está até ele dizer outra coisa. **Leitura deste redator, declarada (§A6):** nada aqui presume a resposta do dono — se ele quiser que a unanimidade de 5 das decisões críticas também caia, é preciso que ele diga;
  - **§C7 item 1-bis (`D-INSPETOR-TERRENO-JUNTA`, 2026-08-24):** o agente `inspetor-de-terreno-da-junta` **deixa de ser chamado**; os itens que ele conferia **viram checklist do orquestrador, por comando**. **Nenhum dos critérios dele foi descartado** — o que muda é **quem** os mede e **como** (checklist, não agente);
  - **§C7 item 4 (protocolo de dificuldade, auditoria da máquina no ciclo 3) e item 9 (`D-JUNTA-SO-CADEIRA-VERMELHA`):** **não há mais ciclo seguinte por reprovação de cadeira**. O fluxo é **uma votação, um conserto, uma verificação, merge**. O item 9 continua valendo **dentro** desse fluxo único (só a cadeira vermelha é refeita, e só nos dois casos que ele lista — agora lidos como **volta ao dev**, não como re-junta);
  - **§C7 item 8 (`D-GOV-PROPORCIONAL`) e item 10 (`D-JUNTA-FLUXO-RAPIDO`):** a **trava** e os **três níveis** continuam; **saem** a **pré-revisão** do fluxo (10(3), passo 1), o **"merge, depois porteiro"** (10(3), passo 6) e as **conferências antes da junta**; a **auditoria do topo** (10(5)) só no problema pontual de alta gravidade, pela `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO`;
  - **§C7 item 11 (`D-UM-FAZ-OUTRO-VERIFICA`):** a **pré-revisão com roteiro fixo** (11(5)) **não roda antes da junta**. O cruzamento (11(1)) e o **verificador de outro modelo** (11(2)) **continuam inteiros**;
  - **§10 (Definition of Done):** o passo da limpeza **deixa de esperar o porteiro** — a limpeza pós-merge (§C5) e o checklist do orquestrador fecham o bloco.
- **O que NÃO muda (fato, medido no texto do contrato):** quem acha não conserta (§C7.4-bis); P1 a P8; as paradas irredutíveis (§C7.5); a trava automática do nível (10(2)); a varredura de segurança no fim (10(6)); o "aceite na forma real" (11(3)); a regra das cadeiras no Claude (`D-DONO-2211-J2S-CADEIRAS-CLAUDE`), que o dono não tocou nesta fala; e a proporcionalidade de KPI/registro do item 8(3) a 8(5).
- **Risco assumido, declarado (é o risco que o dono aceitou ao pedir velocidade):** sem o porteiro, **quem entrega o merge confere o próprio merge**, por checklist e por comando; e sem as conferências antes da junta, **o primeiro olhar independente sobre o objeto é a cadeira**. A mitigação que sobra é o **CI inteiro**, o **checklist do terreno**, o **verificador de outro modelo** e o **checklist pós-merge**.
- **Aplicado aos blocos em andamento (leitura do orquestrador, declarada):** no **#646**, depois dos consertos da leva 1 e da Emenda 1.9 **não há reconferência** — vai direto à junta de 3 cadeiras, com o checklist do terreno, e sem porteiro depois; a crítica da Emenda 1.8 **segue**, porque o bloco é de **dinheiro e de permissão** (item 6 da proposta). No **#653**, depois da fatia de código vai direto à junta de 3 cadeiras, a pré-revisão fica sem uso e as C1 a C4 do plano viram 3 cadeiras.
- **Noticiado (ordem do dono, literal: *"documente e noticie a todos os envolvidos"*):** as memórias de trabalho do orquestrador, o arquivo de lições injetado em todo mandato de braço (`~/erp-pausa-2026-10-03/prompts/LICOES-DOS-BRACOS.md`), o artefato de estado, o painel e este registro.
- **Destino no contrato:** §C7 **item 12** novo do `CLAUDE.md` e do `AGENTS.md`, com as falas literais, a proposta aprovada e a frase de prevalência. **O texto antigo FICA inteiro** (§A2): a prevalência se escreve, não se apaga.

## D-DONO-2811-ESCADA-MODELOS-ESFORCO (2026-11-28, recebida depois das 16:21:12 SP) — a escada de modelos e de esforço: 3.8 médio, 3.8 máximo, Qwen 4 médio, Qwen 4 máximo — com o Codex e o Claude no mesmo desenho

> Fonte: registro do orquestrador fora do repositório (`~/erp-pausa-2026-10-03/REGISTRO-PENDENTE.md`, l.7462 a l.7469) e a memória de trabalho `feedback-topo-e-esforco-so-alta-gravidade-2811` (seção "A escada de escalonamento"). **A fala é transcrita LITERAL, com os erros de digitação** ("eh", "demanda pontuais", "fucionar").

- **A fala do dono (literal, recebida DEPOIS das 16:21:12, no chat):** *"Você só vai usar o Qwen4 max em demanda pontuais e de extrema gravidade semelhante e na mesma categoria do fable, o uso normal eh o 3.8 medium, com um pouco mais de demanda usa o 3.8 max, ainda mais demanda aciona o 4 medium e depois o 4 max. documente isso, o codex e o claude vao fucionar assim tambem"*.
- **A ESCADA.** **Leitura do orquestrador, declarada como tal (§A6), que o dono pode desfazer — não faz parte da fala literal do dono:** sobe-se um degrau **só quando o de baixo não basta**, e a subida **se declara** no lançamento e no registro. Quem roda num degrau **não sobe sozinho**: se a tarefa pedir mais, **grava e para** (a mesma leitura está repetida, como leitura, no item 4 da lista abaixo).

  | Degrau | Qwen | Codex | Claude |
  |---|---|---|---|
  | **1. uso normal** | Qwen 3.8, esforço médio | Sol, esforço médio | Opus, esforço médio |
  | **2. um pouco mais de demanda** | Qwen 3.8, esforço máximo | Sol, esforço máximo | Opus, esforço máximo |
  | **3. ainda mais demanda** | Qwen 4, esforço médio | Astra, esforço médio | Fable, esforço médio |
  | **4. extrema gravidade, pontual** | Qwen 4, esforço máximo | Astra, esforço máximo | Fable, esforço máximo |

- **O contexto (fato):** esta fala é a **resposta do dono ao conflito do cartão `qwen-modelo`**, que o orquestrador registrou pelo §A2 em vez de resolver em silêncio. Às **15:15:42** o dono clicou **`qwen-modelo` = "qwen4"** de novo (a mesma escolha de 27/11 18:21:23, já superada pela `D-DONO-2711-QWEN-38-PADRAO` das ~22:45 e relida sem mudança às 22:08:34). Aquela resposta **conflitava** com a `D-DONO-2711-QWEN-38-PADRAO` (*"o 4 max so para tarefas extremas, usar o 3.8 max no geral"*) e com a `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO` (15:10). **A pergunta foi ao dono; esta fala é a resposta.**
- **Ela REFINA a `D-DONO-2811-TOPO-SO-ALTA-GRAVIDADE-E-ESFORCO`, e não a revoga:** aquela decisão dizia **quem** é o topo e **quando** ele entra; esta dá a **ordem de subida** entre os dois — o **nível menor em esforço médio é o degrau 1**, e os **"modelos de topo" são os degraus 3 e 4**, com o **degrau 4 restrito à extrema gravidade pontual** (perda de dado, vazamento entre organizações, permissão quebrada, dinheiro errado). Todo o resto daquela decisão continua valendo inteiro.
- **Ela RESOLVE o cartão `qwen-modelo`:** o **"qwen4" clicado às 15:15:42 NÃO é o padrão.** O padrão é o **degrau 1** (Qwen 3.8, esforço médio), e o Qwen 4 entra **só pelos degraus 3 e 4, na ordem**. Fica assim confirmado, com a ordem escrita, o que a `D-DONO-2711-QWEN-38-PADRAO` já dizia.
- **Leituras do orquestrador, declaradas como tal (§A6), que o dono pode desfazer:**
  1. **"max" é o ESFORÇO, não o modelo** — os dois Qwen se chamam Max, e a fala alterna modelo e esforço (medium e max em cada um dos dois). É o maior nível que o modelo e o lançador aceitam. **Hoje o lançador aceita até `high`**, e o Qwen 3.8 documenta `xhigh` como o máximo dele: **aceitar o `xhigh` é um ajuste técnico do lançador, a fazer**;
  2. **as colunas do Codex e do Claude são o mapeamento que o dono mandou** (*"o codex e o claude vao fucionar assim tambem"*), com o **Astra** no lugar do Qwen 4 e o **Fable** no topo do Claude;
  3. **os degraus 3 e 4 são os "modelos de topo"** da decisão das 15:10, e o **degrau 4 é a "extrema gravidade"** dela;
  4. **quem roda num degrau não sobe sozinho** — se a tarefa pedir mais, **grava e para**; a subida é declarada por quem lança.
- **O que NÃO muda (fato):** a **escada de FALLBACK do §C7 item 6-bis** (esgotado o topo, cai para o substituto autorizado e DECLARA) é **outra coisa** e continua inteira — esta é a escada de **subida por demanda**; o cruzamento "um faz, o outro verifica" (§C7 item 11); o Qwen como casa par do Claude e do Codex (`D-DONO-2811-QWEN-MESMO-NIVEL`); o design só no Claude (`D-DESIGN-SO-CLAUDE`); o Gemini nunca revisor único (`D-GEMINI-SEGUNDO-REVISOR`); a junta de 3 cadeiras sem porteiro (`D-DONO-2811-JUNTA-TRES-CADEIRAS-SEM-PORTEIRO`); e a regra das cadeiras no Claude (`D-DONO-2211-J2S-CADEIRAS-CLAUDE`). **Nenhum texto antigo foi apagado** (§A2).
- **Aplicado na hora (fato):** o que já estava rodando continua como foi lançado, declarado. No registro do orquestrador, o lançamento seguinte — o dev da S1 do lote de telas, Claude Opus em esforço médio — já sai marcado como **"degrau 1"**.
- **Destinos:** o §C7 item 6 do `CLAUDE.md` e do `AGENTS.md` (acrescentado ao parágrafo datado de 28/11 à tarde, com a fala literal e a tabela), o item 8 do arquivo de lições dos braços (`~/erp-pausa-2026-10-03/prompts/LICOES-DOS-BRACOS.md`), as memórias de trabalho do orquestrador e este registro. **Ajuste técnico pendente:** o lançador aceitar `xhigh`.

## D-PLAT-ORG-B-E16-SUBTITULO-DA-MAQUETE (2026-11-27 SP) — no subtítulo da lista de organizações vale a maquete aprovada

- **Conflito §A2 registrado (Emenda 1.6 do `B-PLAT-ORG-REAL`, PR #646):** a referência `docs/claude-code-handoff/screen-refs/platform-nova-organizacao.reference.html` divergia da maquete do lote aprovada pelo dono em 24/11 no subtítulo da lista (`Cadastros, grupos e situação das organizações clientes.` contra `Cadastros e situação das organizações clientes, filiais de cada grupo`); vale a maquete aprovada, e a página, a referência e o fluxo e2e passam a usar o texto dela.

## Registro da Emenda 1.7 do `B-PLAT-ORG-REAL` (PR #646, 2026-11-28) — redator `reg-e17-red-cl` (Claude Opus, nível menor, declarado)

As entradas abaixo são as do C28 da Emenda 1.7 do plano do `B-PLAT-ORG-REAL` (fora do repositório, `~/erp-pausa-2026-10-03/planos/emenda-1.7-plat-org-b.md`). O texto é do ofício do orquestrador, e o dev o gravou sem mudar uma palavra. Os itens 5, 7, 9 e 10 do C28 não estão aqui: o que eles registram já estava na `main`, e eles entraram como linha nova no fim de `D-DONO-2711-CARTOES-NOITE` (item 5) e de `D-ORQUESTRADOR-2811-CARTOES-ABERTOS` (itens 7, 9 e 10). As horas são de São Paulo.

## D-PLAT-ORG-B-E17-MARCA-E-APARENCIAS (2026-11-28 SP) — a tela de organizações sai com uma composição só, nas três aparências de cor do sistema; as bases de cor são da marca

- **Reconciliação registrada (§A2), que a E1.5.1 do plano do `B-PLAT-ORG-REAL` manda registrar no PR-b (#646):** de um lado, `D-DONO-2011-UMA-TELA-POR-LOTE` (tela nova sai UMA, sem maquete de 3 opções nem entrega de 3 aparências); do outro, as três aparências de cor do sistema, pessoais de cada usuário (`D-DONO-2511-MARCA-CORES-NO-SISTEMA-TODO`). A E1.2 do plano prometia entregar uma aparência só; a E1.5.1 (27/11) resolveu pela decisão superior do mandato: **uma composição aprovada** (a maquete do lote, que o dono aprovou em 24/11), compatível com as **três aparências de cor do sistema**, sem desenhar layouts B e C e sem escolher paleta.
- **De quem é cada parte:** a troca de marca, as cores do logo e o mecanismo comum que aplica as três bases são da `P-MARCA-DESIGN-SYSTEM`. O PR-b usa só tokens que já existem, não muda o valor deles, não cria seletor local e não grava preferência de organização.
- **Dependência de aceite visual (donos: a `P-MARCA-DESIGN-SYSTEM` e o orquestrador):** com as três bases aprovadas e a preferência pessoal no ar, confere-se a mesma tela nas três, sem recarregar os dados nem perder filtro. Até lá, **o PR-b não declara entregues as três aparências pessoais nem o tema escuro** (Emenda 1.7, E1.7.1 e lacuna 11 da E1.7.6), e o corpo do PR diz isso (C29). Isto não revoga nem adia a decisão do dono: é a dependência do bloco de marca que ele já nomeou.

## D-PLAT-ORG-B-E17-DESVIO-REFERENCIA-DE-TELA (2026-11-28 SP) — a referência de tela do PR-b nasceu de um dev do Codex, contra a `D-DESIGN-SO-CLAUDE`; o conserto é do Claude

- **Desvio registrado (Nota 1 do orquestrador à Emenda 1.6 do plano do `B-PLAT-ORG-REAL`, item 6, 27/11 21:03):** a referência `docs/claude-code-handoff/screen-refs/platform-nova-organizacao.reference.html` nasceu no commit `3bd9050ed` (fatia B5, 27/11 17:38), do dev das fatias B1 a B5, `dev-plat-org-b-cx` (Codex GPT-5.6 Sol). A E1.5.5 do plano dizia que o Claude adapta a maquete aprovada e deposita a referência, e tela é só do Claude (`D-DESIGN-SO-CLAUDE`). **Dono do desvio: o orquestrador.** O desvio não segurou o PR.
- **O conserto (C24 da Emenda 1.7):** a pré-revisão do #646 mediu 3 defeitos na referência (P646-24): o diálogo abre cobrindo a tela; o `<script>` da página não roda (`SyntaxError`), e nada abre nem fecha; em 390 px a página rola de lado. Quem refaz é uma identidade de tela do Claude, `ref-646-cl` (Claude Opus), em worktree próprio, sem commit nem push: o arquivo foi entregue fora do repositório às 08:43 de 28/11 (hash `286f01903ae19c5c6a040dec7e009107f63d972c`). A conferência por comando, antes do commit, é de outra casa (`conf-ref-646-qw`, Qwen; a primeira parou sem parecer, e a sucessora `conf-ref-646-qw2`, lançada às 11:11, deu SEGUE às 11:49, sem achado e com o hash conferido; o dev gravou o arquivo no commit `0926b0f3a`, só com a referência, e o blob é o mesmo `286f0190…`). O dev grava o arquivo conferido sem mudar um byte, num commit só dele; a conferência visual contra a maquete é do orquestrador, e a junta julga (Emenda 1.7, E1.7.9, passos 8 a 8c).
- **Cruzamento, declarado na Emenda 1.7 (E1.7.8):** no C24, o autor e o conferente visual são do Claude, porque tela é só do Claude; o cruzamento que existe é o da conferência por comando.

## D-PLAT-ORG-B-E17-INDICADORES-DA-MAQUETE (2026-11-28 SP) — nos indicadores da lista de organizações vale a maquete: quatro, com "Usuários totais"

- **Conflito §A2 registrado (Emenda 1.7 do `B-PLAT-ORG-REAL`, PR #646, C12):** a E1.5.3 do plano e a T3 falam em "três indicadores clicáveis"; a maquete do lote, aprovada pelo dono em 24/11, tem quatro e a nota de receita, e o quadro dela diz: "'Usuários totais' vira o indicador que ordena a lista". A base também tinha o cartão, e o PR o tinha tirado (P646-12 da pré-revisão do #646). **Vale a maquete**, porque é a decisão do dono; a E1.5 fica emendada neste ponto.
- **Efeito:** volta o quarto indicador, "Usuários totais", depois de "Cadastro incompleto". O valor é a soma das contagens de usuários das organizações clientes do recorte de busca e grupo; se alguma contagem do recorte for desconhecida, o valor é "—", porque soma parcial não se apresenta como total. O clique liga e desliga a ordem por usuários, do maior para o menor (`ordem=usuarios` no endereço), e o chip "Ordenado por: usuários" a desfaz.

## D-PLAT-ORG-B-E17-ICONE-FUNDO-VALE-A-E155 (2026-11-28 SP) — no fundo do ícone dos indicadores vale a E1.5.5 até a marca: só token que existe, sem cor literal

- **Conflito §A2 registrado (Emenda 1.7 do `B-PLAT-ORG-REAL`, PR #646, E1.7.1 e C21, subitem 2):** a maquete aprovada pinta o fundo do ícone de cada indicador com `var(--success-soft)`, `var(--danger-soft)`, `var(--warning-soft)`, `var(--primary-soft)` e `var(--violet-soft)`; a E1.5.5 do plano só admite token "já existente e medido" e proíbe, neste PR, cor literal e paleta derivada do logo. Nenhum dos cinco tokens existe no front: 0 ocorrência em `frontend/src` na `main` `80e9fc4ba` e no ramo `b52b9ed83` (medido pelo redator deste registro).
- **Como fica:** vale a E1.5.5 até a marca. O PR-b dá a cada indicador a dica própria da maquete e **não** o fundo colorido do ícone, que fica para a `P-PLAT-ORG-ICONE-FUNDO-DA-MAQUETE`.
- **Terreno que andou, declarado:** a Emenda 1.7 media 0 `--ps-` em `frontend/src/styles` (na `599cdd654`). Na `80e9fc4ba` são 86, desde o #655, e o `:root` de `frontend/src/styles/tokens/tokens.css` ganhou quatro tokens de fundo: `--ps-grafite-fundo`, `--ps-ok-fundo`, `--ps-perigo-fundo` e `--ps-aviso-fundo`. O comentário do arquivo diz que eles são "SÓ ACRÉSCIMO: nenhum token acima muda (repintar o sistema inteiro é o bloco das telas azuis pelos tokens)". **Leitura do redator, declarada (§A6):** usar a paleta da marca no fundo do ícone seria a "paleta derivada do logo" que a E1.5.5 proíbe neste PR, e o conflito segue como está.

## D-PLAT-ORG-B-E17-EMENDA (2026-11-28 00:03 a 03:06 SP) — a Emenda 1.7 do plano do `B-PLAT-ORG-REAL`: o conserto único do PR-b (#646) depois da pré-revisão

- **Por quê:** a pré-revisão do #646 deu VOLTA no head `139cdfdda`, com 15 ALTO, 10 MEDIO e 6 BAIXO dentro do bloco, todos os ALTO e MEDIO reproduzidos por identidade independente. Pelo §C7 item 10(3), é triagem e um conserto só.
- **Quem e como (declarado na emenda):** autor `plan-646-e17` (planejador-mestre, Claude Fable 5.2, o modelo de topo, sem fallback). Verificação de outra casa, pelo corpo do `critico-adversarial`, em worktree próprio e por execução: a 1ª rodada, `crit-e17-q4` (Qwen 4 Max), deu **VOLTA** às 01:42 (1 ALTO, 2 MEDIO e 3 BAIXO); a 2ª e última, `crit2-e17-q4`, deu **SEGUE** às 02:52, sem ALTO. Houve quatro revisões no mesmo arquivo, e onde uma mais nova diverge de um trecho anterior, vale a mais nova: a Revisão 1 (as 24 lacunas da conferência de cobertura `cob-646-e17`), a 2 (os 6 achados da 1ª crítica), a 2.1 (os 5 pontos da `cob2-646-e17`) e a 2.2 (os 2 da 2ª crítica). A versão que vale tem md5 `c2b858daad49cc745099216f4b18735e` (1759 linhas, gravada às 03:06), fora do repositório, em `~/erp-pausa-2026-10-03/planos/emenda-1.7-plat-org-b.md`, com as quatro versões anteriores guardadas ao lado.
- **A triagem (E1.7.1):** consertam agora os 4 graves: P646-01 (perde dado: depois de uma leitura que falhou ou atrasou, um PUT com campos nulos apagava os dados da empresa), P646-02 (erra dinheiro: um clique trocava o plano cobrado e apagava o contrato negociado), P646-03 (erra dinheiro: a vigência nascia na data UTC, um dia à frente das 21:00 às 23:59 de São Paulo) e P646-04 (quebra permissão, latente: a tela oferecia ação de escrita a quem só lê). Os outros 27 achados de dentro do bloco, não graves e simples, entram na mesma leva, e a tabela em tela estreita também (C33). **Regra do planejador, declarada (§A6):** nenhum achado do tipo "a tela diverge da maquete aprovada" vai para pendência por tamanho, porque a maquete é decisão do dono; só vira pendência o que depende de outro bloco já nomeado ou é anterior ao bloco e mora em arquivo PROIBIDO.
- **O que entra além dos consertos:** a decisão do dono sobre a lista vazia de módulos (E1.7.5; `D-DONO-2711-CARTOES-NOITE`). O servidor não muda: `src/**` segue PROIBIDO no PR-b.
- **O que a emenda registra (C28):** 6 pendências novas, 2 apensos em pendências que já existem, 2 INFO, 2 pendências que saem de carona e nascem fechadas, e 3 perguntas ao dono, sem padrão provisório (E1.7.10; os cartões `plano-troca-tela`, `admin-quando` e `esc-dialogos`). **Nenhuma recomendação virou padrão:** o C02 falha fechado pela regra que já existia no plano, e o C05 segue a maquete aprovada.
- **Estimativa, não medição:** de 49 a 64 h de trabalho de agente.

## D-PLAT-ORG-B-E17-SUSPENDER-E-O-PR-D (2026-11-28 SP) — o diálogo de suspender fica com o texto de hoje; a composição da maquete vem com o PR-d

- **Conflito §A2 registrado (Emenda 1.7 do `B-PLAT-ORG-REAL`, PR #646, C06, Revisão 1):** de um lado, o diálogo de suspender da maquete aprovada: a lista "Suspender corta tudo desta filial, agora" (a equipe, o portal do proprietário, o portal da autoridade, os rastreadores, os avisos e as rotinas automáticas), em que 5 dos 6 itens levam a marca "vem no PR-d"; o aviso de que os veículos no pátio não poderão ser liberados; e o botão "Suspender e cortar tudo". Do outro, o T8 do plano, que pede um aviso de que a suspensão impede o acesso e encerra as sessões daquela organização, e o fato de que o corte dos portais, dos rastreadores, dos avisos e das rotinas só chega no PR-d.
- **Como fica no PR-b:** ao suspender, o texto do diálogo **não muda** (a frase de hoje cumpre o T8), e o botão passa de "Confirmar" a "Suspender", na variante de perigo da biblioteca; ao reativar, entra o texto literal da maquete, sem o trecho que ela mesma marca como do PR-d. Escrever agora o diálogo da maquete seria afirmar o que o servidor ainda não faz. A composição dele vai com o PR-d: `P-PLAT-ORG-DIALOGO-SUSPENDER-DA-MAQUETE`.
- **O aviso dos veículos:** ele não leva a marca "PR-d", mas fala do proprietário e da autoridade, cujos portais só param no PR-d; por leitura do planejador, declarada na emenda, não entra agora. Entra por emenda escrita se alguém medir na `main` que a liberação de veículo de organização suspensa já é recusada nos três caminhos (equipe, proprietário e autoridade); até este registro, ninguém mediu.
- A primeira versão da Emenda 1.7 atribuía à maquete um texto que não era dela; a Revisão 1 corrigiu.
## D-EVIDENCIA-INDICE (2026-11-27 18:21:08 SP; migração autorizada 22:06:35) — o índice durável da evidência do app: o metadado sai da memória, vai para tabela com RLS e fica legível por OS

> **Id dado pelo plano do bloco** `B-EVIDENCIA-INDICE` (planejador-mestre, com o Ajuste 1 e as Emendas E1, E2 e E3, fora do repositório). Registro escrito pelo dev da fatia F6 (`dev-indice-f6-qw`, Qwen 3.8 Max, nível menor, declarado), que mediu cada afirmação no código do ramo `feat/evidencia-indice`.

- **Fato (a fala do dono, com a hora medida):** o cartão `evidencia-indice` foi respondido com **abrir** às **18:21:08** de 27/11 — registrado em `D-DONO-2711-CARTOES-ITEM27`: aberto o bloco `B-EVIDENCIA-INDICE` (o índice e a tela da evidência), porque o metadado vivia só na memória do servidor (`P-EVIDENCIA-METADADO-EM-MEMORIA`, GRAVE). O plano nasce depois da crítica do `B-EVIDENCIA-DURAVEL`, porque o índice usa a chave de objeto que esse bloco define.
- **Autorização NOMINAL da migração (já registrada, não duplicada aqui):** cartão `indice-migracao` = **autorizo** às **22:06:35** de 27/11, com as palavras do dono *"Autorizo a migração, com (1) e (2) como recomendado"* — está em `D-DONO-2711-CARTOES-NOITE`. É a autorização da tabela `mobile_evidences` no texto exato da §E1.7 do plano: **(1a)** o endereço interno do objeto fica em coluna que nenhuma resposta, trilha ou log mostra; **(1b)** apagar uma OS que tem evidência é **RECUSADO** pelo banco. Conferido no ramo: `prisma/migrations/20261127000000_add_mobile_evidences/migration.sql` (`BEGIN;` l.9 · `COMMIT;` l.107 · `ENABLE ROW LEVEL SECURITY` l.100 · `FORCE ROW LEVEL SECURITY` l.101 · política `mobile_evidences_tenant_isolation` l.102-105) e o modelo `MobileEvidence` em `prisma/schema.prisma:3127`.
- **A tela (cartão `indice-tela` = `servidor-agora`, 22:07:17):** o servidor do índice vai agora; a TELA da evidência entra no lote de telas de Ordens de Serviço, definida com o dono — não nasce avulsa. Fica como `P-EVIDENCIA-SEM-TELA`.
- **Desenho (medido no ramo, com a fonte de cada afirmação):**
  - **A tabela:** `mobile_evidences`, RLS `ENABLE`+`FORCE` por organização, `BEGIN`/`COMMIT` no próprio arquivo, tudo-ou-nada. As cercas de dado ficam NO BANCO: teto de **16384 bytes** do metadado (`mobile_evidences_metadata_chk`, l.45-46), nomes de chave proibidos em qualquer nível e sem diferenciar maiúsculas (`mobile_evidences_metadata_keys_chk`, l.48-50), código de 1 a 255 caracteres (l.35), chave de armazenamento dentro da organização da linha (l.71) e arquivo de até 10 MB (l.73).
  - **A escrita:** o sync grava pelo repositório (`src/modules/mobile/mobile-evidence-sync.ts`), e o repositório é resolvido por `CORE_SAAS_PERSISTENCE` — `prisma` (produção) com RLS forçado, senão em memória (`:115-124`). O upload liga o arquivo à linha (`src/modules/mobile/mobile-evidence-upload.ts`), com o ramo do reenvio DEPOIS do portão e do antivírus e ANTES do `provider.save` (`:302-326`): o antivírus roda em todo envio, inclusive no reenvio.
  - **A leitura:** 2 rotas em `src/modules/work-orders/work-order.routes.ts` (`:255-261` a lista, `:264-270` o download), serviço `work-order-evidence.service.ts`, DTO em allowlist positiva `work-order-evidence.dto.ts:24-50`. Egresso por stream no servidor (`sendVerifiedFile`, `:303-311`), SEM URL assinada, tipo re-derivado dos bytes, sempre `attachment` + `nosniff`, e a chave conferida contra a organização DA LINHA antes de qualquer leitura (`assertStorageKeyWithinTenant`, `work-order-evidence.service.ts:98-101`).
  - **Permissão: NENHUMA nova.** As 2 rotas usam `work_orders:read`, a mesma que já governa a lista e o download de anexo de OS; o catálogo de permissões não muda. O escopo por objeto é a porta `getForRead`, a mesma das leituras do `B-WO-LEITURA` (marcadores `B-WO-LEITURA:evidencia-lista` e `B-WO-LEITURA:evidencia-download`): OS alheia, de outra organização ou inexistente respondem o MESMO 404. Uma linha nova no `RBAC_MATRIX.md`.
  - **Contratos publicados:** `API_CONTRACTS.md` §3.5.3 (as 2 rotas, a allowlist, os reasons novos, o teto, a expressão e as 23 formas recusadas, o residual declarado) e as duas seções da evidência em `docs/mobile-sync-contracts.md`; o parágrafo do B-108 em `docs/api.md`.
- **Leituras declaradas (§A6), que o dono pode desfazer numa linha:** (1) a posição da evidência só aparece para quem tem `field_location:read` e some, sem erro, para os demais (`work-order-evidence.dto.ts:57-71`; `work-order-evidence.controller.ts:17,36`) — a posição é dado de localização de uma pessoa e o sistema já tem a permissão que governa ler posição; (2) a evidência de escopo `field` (sem OS) é guardada e ainda não tem rota de leitura — vira `P-EVIDENCIA-CAMPO-SEM-LEITOR`; (3) o servidor recusa mais nomes de campo perigosos do que recusava, e a lista do serviço é sempre igual ou maior que a do banco. **O teto de 16384 bytes NÃO está nesta lista:** ele está TAMBÉM na migração, e mudar o número depois pede migração nova com nova autorização nominal.
- **Conflito RESOLVIDO (§A2, sem consolidação silenciosa) — `C-EVIDENCIA-INDICE-CHAVE-NA-TABELA`:** o mandato original deste plano punha a "storage key" entre o que NUNCA entraria na tabela, e a migração cria a coluna `storage_key`. **Esclarecimento do orquestrador, autor do mandato (27/11/2026, entre 19:10 e 19:19; leitura declarada por ele, §A6), na §E1.2 do plano:** o §2.8 do contrato proíbe **expor** essas coisas em resposta pública ou em metadado de auditoria; **não** proíbe a coluna interna. As tabelas de anexo do sistema guardam `storage_key`, e o provedor não sabe listar. **Fica valendo a escolha do plano:** `storage_provider` e `storage_key` em colunas internas, nunca expostos em DTO, trilha ou log. O que protege a coluna: o DTO em allowlist positiva (caso L6, U8, mutação MU9) e a allowlist da trilha. A escolha 1a continua À VISTA do dono como fato — depois de aplicada, só muda com migração nova.
- **O que segue ABERTO e segura o merge — `D-INDICE-RATEIO` (cartão `indice-rateio`):** se os bytes das fotos do app entram no rateio do custo da nuvem. Está registrado em `D-ORQUESTRADOR-2811-CARTOES-ABERTOS`, item (2), com as opções (a) e (b), a recomendação rotulada como recomendação, e o que vale nas DUAS saídas. **Pergunta aberta: nenhuma saída foi escolhida, e este registro NÃO escolhe** (decisão do dono é limite, nunca sugestão). **O que vale nas duas saídas, medido:** a linha inteira de cada evidência no banco (códigos, datas, situação e até 16 KB do que o app manda junto) conta no espaço de banco da organização, como toda tabela; e a trava `git diff --quiet 399edae54 HEAD` sobre os 4 caminhos do rateio segue saindo **0** — `src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.ts`, `src/modules/cloud-cost-allocation/cloud-cost-allocation.repository.ts`, `tests/san3-05-leituras-de-plataforma-db.test.ts` e `tests/san3-03-basis-census.test.ts`.
- **Pendências:** FECHA `P-EVIDENCIA-METADADO-EM-MEMORIA` (GRAVE) no merge deste bloco. Abrem: `P-EVIDENCIA-SEM-TELA` (MÉDIA), `P-EVIDENCIA-CAMPO-SEM-LEITOR`, `P-EVIDENCIA-TRILHA-EM-MEMORIA`, `P-EVIDENCIA-OBJETO-ORFAO`, `P-EVIDENCIA-LISTA-SEM-PAGINACAO`, `P-EVIDENCIA-SHA-DECLARADO-NAO-CONFERIDO`, `P-CHECKLIST-RECIBOS-EM-MEMORIA` e `P-DOCS-UPLOAD-PROVEDOR-LOCAL-DEFASADO` — as duas últimas carregam os itens (4) e (5) da pendência fechada, para nada se perder em silêncio (§A2). **Já estavam na `main`, conferido por `grep`, não duplicadas aqui:** `P-EVIDENCIA-FORA-DA-FRANQUIA`, `P-SAN305-T11G-SEM-COMPLETUDE` e `P-RATEIO-PERIODO-POR-TABELA-SEM-TESTE`.
- **Erro de processo da §E2.1, as DUAS partes — já registrado na `main`, não duplicado aqui:** (i) o mandato do orquestrador que mandou atualizar o inventário SEM emenda escrita, e (ii) o braço que aplicou em vez de parar. Estão em `D-ORQUESTRADOR-2811-CARTOES-ABERTOS`, item (2), bloco "Como nasceu", e em `D-ORQUESTRADOR-DESVIOS-2811`, item (6). A lição está gravada fora do repositório, em `prompts/LICOES-DOS-BRACOS.md`, entrada de 28/11 (#653).
- **KPI:** não tocado — congelado por `D-GOV-PROPORCIONAL` (§C3, item 8(5)).

## D-INDICE-RATEIO (2026-11-28 13:19 a 13:40 SP) — as fotos e assinaturas do app ENTRAM no rateio do custo de nuvem: saída (a) do cartão `indice-rateio`

> **Decisão do DONO, registrada como manda o item 4 do bloco "Até o dono responder" da §E2.3 do plano do `B-EVIDENCIA-INDICE`** (Emenda E2, com as revisões [E2.r1] e [E2.r2]). Registro escrito pelo dev desta fatia, `dev-indice-rateio-qw` (Qwen 3.8 Max, nível menor, declarado), que mediu cada comando deste registro no ramo `feat/evidencia-indice`, head `b24a69cb0`. Quem registra não escolhe nada: a escolha é do dono e está entre aspas; o resto é medição, com o comando e a saída.

- **A escolha, literal: "(a) Sim, entram (Recomendado)".** Vale, por extenso, a **saída (a)** da §E2.3: os bytes dos arquivos das evidências do app (foto e assinatura) ENTRAM na base `storage_bytes_current` do rateio do custo da nuvem, pela MESMA regra dos outros anexos — `"mobile_evidences"` no fim de `STORAGE_INVENTORY_MODELS` e a 5ª consulta `tx.mobileEvidence.groupBy` no fim do `Promise.all`, com `by: ["tenant_id"]`, `where: { ...storageWhere, deleted_at: null }` e `_sum: { size_bytes: true }`. **Meio e hora:** o dono respondeu no chat da sessão, entre **13:19 e 13:40 de 28/11** (horário de São Paulo), à pergunta que lhe foi feita com o texto do cartão `indice-rateio`. É a resposta que faltava ao item (2) de `D-ORQUESTRADOR-2811-CARTOES-ABERTOS` e ao último item de `D-EVIDENCIA-INDICE`.
- **O que o dono viu antes de escolher (1 de 2) — o 2º canal, na redação da Revisão 2 [E2.r2], que diz "a linha inteira" e não "TEXTO", literal:** *"Nas duas escolhas, a linha inteira de cada evidência no banco (não a foto) conta no espaço de banco da organização, como toda tabela: pesa na parte de banco do rateio do custo de nuvem e no espaço do fechamento da assinatura. A linha inteira são todos os campos do registro: códigos, datas, situação e os dados que o app manda junto (até 16 KB por evidência), e não só o texto digitado. A escolha (a) ou (b) é só sobre o tamanho das FOTOS na parte de armazenamento do rateio."*
- **O que o dono viu antes de escolher (2 de 2) — a frase do mês em que a foto pesa, que o cartão traz junto da saída (a) [E2.r2], literal:** *"Na escolha (a), a foto pesa a partir do mês em que a evidência foi registrada no servidor, mesmo que o arquivo tenha chegado depois: uma evidência registrada em 31 de janeiro, com o arquivo chegando em 1º de fevereiro, já pesa no rateio de janeiro. É a mesma regra dos outros anexos do sistema. Se você quiser outra regra (contar pelo mês em que o arquivo chegou), diga na resposta: isso vira emenda do plano antes do código."*
- **O critério de período, por extenso (fato de desenho da §E2.3, travado por aceite):** a evidência pesa pelo **`created_at`** — a hora em que o REGISTRO da evidência chegou ao servidor —, e não pelo `stored_at` (a hora em que o ARQUIVO chegou). É o mesmo objeto `storageWhere` das 4 tabelas de anexo (`src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.ts:471`): `created_at` até o fim do período. Na prática é o que a frase do mês acima diz ao dono: uma evidência registrada em 31 de janeiro, com o arquivo chegando em 1º de fevereiro, pesa no rateio de janeiro. **Contar pelo `stored_at` seria resposta fora de (a) e (b) e viraria emenda do plano antes do código (`D-EMENDA-ANTES-DO-CODIGO`); não foi pedida.** O critério fica preso pelo caso `T-STO-db-8` e pelas mutações E2-A6, E2-A7 e E2-A8.
- **O que a escolha NÃO muda (medido, e vale nas duas saídas):** o total do custo da nuvem não muda — muda a FATIA de cada organização (quem manda mais foto pelo app paga parte maior do armazenamento, e as outras, menor). Só linha `stored` pesa: o `CHECK` da migração `20261127000000_add_mobile_evidences` garante `size_bytes` nulo fora de `stored`. A parte de ARQUIVOS da franquia de armazenamento não muda — `METERING_ATTACHMENT_MODELS` segue com as 4 tabelas de anexo (`P-EVIDENCIA-FORA-DA-FRANQUIA`). E o 2º canal (a linha inteira da evidência contando no espaço de BANCO da organização) vale nas duas saídas: esta escolha não o liga nem o desliga.
- **Efeito imediato:** cai a espera do item 1 de "Até o dono responder" — o PR #653 não está mais preso À PERGUNTA. Ele segue em rascunho até o aceite da saída (a) estar verde por inteiro; tirar do rascunho e mergear é do orquestrador, não deste registro.
- **Aceite da saída (a) — os comandos do §E2.3 e do DoD da §E2.4, medidos neste head (`b24a69cb0`), com as saídas literais:**

```text
# (A) numstat de tres pontos dos 2 arquivos de dinheiro e do censo 3 — espera do plano: EXATAMENTE 3 linhas (10 2 no -prisma.repository.ts, 5 0 no repository.ts, 3 1 no censo 3)
$ git diff --numstat origin/main...HEAD -- src/modules/cloud-cost-allocation/ tests/san3-05-leituras-de-plataforma-db.test.ts
10	2	src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.ts
5	0	src/modules/cloud-cost-allocation/cloud-cost-allocation.repository.ts
3	1	tests/san3-05-leituras-de-plataforma-db.test.ts
EXIT=0
# => VERDE: 3 linhas, iguais às esperadas

# (B) numstat dos censos da §E2.2 — espera do plano: 7 1 e 3 1
$ git diff --numstat origin/main...HEAD -- tests/san3-05-acessos-de-plataforma-guard.test.ts tests/san3-05-runtime-role-guard-db.test.ts
7	1	tests/san3-05-acessos-de-plataforma-guard.test.ts
3	1	tests/san3-05-runtime-role-guard-db.test.ts
EXIT=0
# => VERDE: 7 1 e 3 1

# (C) numstat contra o 399edae54 — espera do plano: EXATAMENTE 1 linha, 1 1 cloud-cost-allocation.repository.ts (a troca do comentario)
$ git diff --numstat 399edae54 HEAD -- src/modules/cloud-cost-allocation/
(saida vazia)
EXIT=0
# => VERMELHO: saida vazia. A troca do comentario da saida (a) nao esta no ramo neste head — ver o estado do codigo e a contradicao, abaixo

# (D) quiet contra o 399edae54 no repositorio prisma e no censo 3 — espera do plano: sai 0
$ git diff --quiet 399edae54 HEAD -- src/modules/cloud-cost-allocation/cloud-cost-allocation-prisma.repository.ts tests/san3-05-leituras-de-plataforma-db.test.ts
(saida vazia)
EXIT=0
# => VERDE: sai 0

# (E) a trava dos 4 caminhos (item 2 de Ate o dono responder) — espera do plano: sai 0
$ git diff --quiet 399edae54 HEAD -- src/modules/cloud-cost-allocation/ tests/san3-05-leituras-de-plataforma-db.test.ts tests/san3-03-basis-census.test.ts
(saida vazia)
EXIT=0
# => VERDE: sai 0 — os 2 arquivos do rateio, o censo 3 e a guarda C-6 seguem byte a byte como no 399edae54

# (F) stat do subscription-billing — espera do plano: so metering/censored-tables.ts, 1 linha
$ git diff --stat origin/main...HEAD -- src/modules/subscription-billing/
 src/modules/subscription-billing/metering/censored-tables.ts | 1 +
 1 file changed, 1 insertion(+)
EXIT=0
# => VERDE: so o censored-tables.ts, 1 insertion

# (G) quiet do cloud-charges (PROIBIDO inteiro) — espera do plano: sai 0
$ git diff --quiet origin/main...HEAD -- src/modules/cloud-charges/
(saida vazia)
EXIT=0
# => VERDE: sai 0

# (H) o grep do comentario da saida (a) — espera do plano: 1
$ grep -cF "e a parte de ARQUIVOS da franquia não muda neste bloco." src/modules/cloud-cost-allocation/cloud-cost-allocation.repository.ts
0
EXIT=1
$ grep -n "franquia de armazenamento não muda neste bloco" src/modules/cloud-cost-allocation/cloud-cost-allocation.repository.ts
85:  // METERING_ATTACHMENT_MODELS declara medir, e a franquia de armazenamento não muda neste bloco.
# => VERMELHO: o comentario novo da 0 (a ancora antiga segue na l.85, com 1 ocorrencia). Mesma causa do (C)
# (I) os 3 comandos do inspetor sobre ESTE registro — forma do plano: git show <head>:agent-orchestration/controle/decisoes.md | grep ...
#     medidos aqui no arquivo de trabalho JA com a entrada dentro; o commit leva para a ref o mesmo byte, e o dev repetiu os 3 na ref depois do commit (diario, item 2)
$ git show <head>:agent-orchestration/controle/decisoes.md | grep -c "D-INDICE-RATEIO"                    (espera: 1 ou mais)
6
$ git show <head>:agent-orchestration/controle/decisoes.md | grep -A15 "D-INDICE-RATEIO" | grep -cE "saída \((a|b)\)"     (espera: 1 ou mais)
8
$ git show <head>:agent-orchestration/controle/decisoes.md | grep -A15 "D-INDICE-RATEIO" | grep -c "created_at"     (espera: 1 ou mais)
3
# => VERDES: 6 / 8 / 3
```

- **Estado do código neste head, declarado como FATO (2 dos comandos acima estão vermelhos, e os 2 têm a mesma causa):** a saída (a) pede UMA edição de código nos 2 arquivos de dinheiro — a troca da linha de comentário do `cloud-cost-allocation.repository.ts`, de "e a franquia de armazenamento não muda neste bloco" para "e a parte de ARQUIVOS da franquia não muda neste bloco" — e pede os casos que são o teste-dono da mudança de dinheiro: `C-7` em `tests/san3-03-basis-census.test.ts` e `T-STO-db-6`, `T-STO-db-7` e `T-STO-db-8` em `tests/san3-03-derived-basis-db.test.ts`, com o ajudante da semente recebendo `created_at` e `stored_at` e a limpeza com `mobileEvidence.deleteMany` antes das FKs `RESTRICT`. Nada disso está no ramo neste head: o numstat contra o `399edae54` vem vazio, o `grep` do comentário novo dá 0 (a âncora antiga segue na l.85, 1 ocorrência) e a busca por `C-7`, `T-STO-db-6`, `T-STO-db-7`, `T-STO-db-8` e `storedEvidence` nos 2 arquivos de teste não acha nenhuma ocorrência. **Este registro não os aplica**, e o motivo é a contradição do item seguinte.
- **Contradição medida entre duas ordens desta fatia, registrada sem escolher nenhuma (§A2, §A6):** o aceite da saída (a) só fica verde com a troca do comentário aplicada (numstat `1 1` contra o `399edae54` e `grep` = 1); a trava do item 2 de "Até o dono responder" — `git diff --quiet 399edae54 HEAD` sobre os 4 caminhos, que o mandato desta fatia manda conferir que continua saindo 0 — só sai 0 com os 2 arquivos do rateio, o censo 3 e a guarda `C-6` byte a byte como no `399edae54`. As duas não podem ficar verdes ao mesmo tempo no mesmo head. Pela lição dos braços de 21/11 (entre duas ordens que se contradizem, vale a que manda PARAR) e pela regra de que decisão de dinheiro não se toma por leitura declarada, **nenhum arquivo de dinheiro foi tocado aqui**: a trava segue saindo 0 (comando E, acima). **O que fecha o aceite é a fatia de código da saída (a)** — a troca do comentário, o `C-7`, o `T-STO-db-6`, o `T-STO-db-7`, o `T-STO-db-8` e as 36 mutações do DoD —, tudo dentro do PERMITIDO da §E2.3; a partir dela, a trava dos 4 caminhos passa a sair 1 POR DESENHO e o que vale é o numstat `1 1`.
- **Pendências da saída (a) que o DoD da §E2.4 lista — conferidas por `git grep` na `origin/main` (`80e9fc4ba`) e neste head, as três JÁ registradas em `controle/pendencias.md`, nenhuma duplicada aqui:** **(1)** `P-SAN305-T11G-SEM-COMPLETUDE` (BAIXA; o censo T11g não confere completude da lista contra o que a rota lê) — 1 ocorrência nos dois lados; **(2)** `P-RATEIO-PERIODO-POR-TABELA-SEM-TESTE` (BAIXA; o filtro PRÓPRIO de cada uma das outras 3 consultas de anexo segue sem teste) — 1 ocorrência nos dois lados; **(3)** o item do comentário defasado DENTRO da `P-EVIDENCIA-FORA-DA-FRANQUIA` (MÉDIA), que a entrada traz como "acrescentado pela Emenda E2 (só se o dono escolher a saída (a) do cartão `indice-rateio`): o comentário de `src/modules/subscription-billing/metering/metering.types.ts:9` passa a estar defasado — o inventário do rateio teria 5 tabelas e o medidor de arquivos, 4". **Com esta decisão a condição está satisfeita e o item passa a valer**, sem mudar o dono (o bloco de assinatura que tocar o medidor, único que pode editar o arquivo, PROIBIDO para este bloco). A `P-EVIDENCIA-FORA-DO-RATEIO`, que é da saída (b), **NÃO é criada**: segue citada apenas como irmã na entrada da franquia.
- **Índice de pendências:** `controle/pendencias-indice.md` é GERADO por `agent-orchestration/controle/gerar-indice-pendencias.py` e não é digitado. Como esta fatia não alterou nenhuma entrada de `controle/pendencias.md`, rodar o gerador de novo não deixa diff (medido, item 3 do diário do dev).
- **KPI:** não tocado — congelado por `D-GOV-PROPORCIONAL` (§C3, item 8(5)).

# D-DONO-0412-LOCALIZACAO-PRE-REQUISITO (2026-12-04) — localização é condição para entrar no app de guincho

- **decisão do dono:** a localização é pré-requisito de uso para a pessoa alcançada por `field_location:send`; atualiza o item 1 (C1) de `REGISTRO-B-SAN3-17-CONFLITOS` para o celular em serviço.
- **respostas P1–P6 (TRANSCRIÇÃO ERRADA de 04/12 — não vale; o texto fica como estava, e a correção de 05/12 está logo abaixo):** todas na alternativa (a): a fila de trabalho continua guardada; a chave geral desligada abre as configurações de localização; quem não tem a permissão não passa pelo portão; localização aproximada bloqueia; nenhum envio em segundo plano; uma aparência com tokens Pátio Sul.
- **execução:** bloco `B-LOC-GATE-APP`; aviso versionado `2026-12.b-loc-gate.v1`; somente quatro rotas ficam fora do portão: `/splash`, `/login`, `/change-password`, `/location-gate`.

### Correção de 2026-12-05 — `P-742-DECISOES-TRANSCRICAO` (achado C2-02 da junta do #742, médio, registro)

> Redator `reg-0512-cl-215` (Claude Opus 5.5, nível normal, declarado), no PR de registro `B-REG-0412`. O que estava escrito
> fica na linha marcada acima, sem apagar. **Por que mudou:** a junta do #742 (cadeira C2) comparou a linha "respostas P1–P6"
> com a fonte, a emenda global da localização (fora do repositório, linhas 27–44), e achou P1, P5 e P6 com outro sentido; nesta
> correção, conferindo P2, P3 e P4 contra a mesma fonte, a P3 e a P2 também estavam imprecisas. Comando da junta:
> `git diff origin/main...e07dd40cd -- agent-orchestration/controle/decisoes.md | grep '^+'`.

- **Palavras do dono (04/12 ~11:21 SP):** *"O consentimento de localização, tanto para o app de guincho quanto para o app de polícia, eles devem ser pré-requisito para iniciar o sistema. Sem a autorização de localização, beleza, a gente tem que pedir autorização ao usuário, mas sem autorização ele não entra no sistema. A gente tem que pedir por causa da LGPD, não é isso??"*
- **Resposta do dono às 11:22, sobre a base legal:** *"Contrato / função pública (Recomendado)"*. App de guincho: execução do contrato com o prestador (LGPD art. 7 V); app da autoridade: execução de política pública / competência legal (art. 7 III e art. 23); aviso em destaque de que a localização é condição de uso (art. 9 §3). Atualiza a resposta 6.1 = (a) de 13–14/11 (`REGISTRO-B-SAN3-17-CONFLITOS`, C1) para o celular em serviço; o registro do aceite do aviso continua, mas o texto deixa de chamar de "consentimento livre".
- **Respostas P1–P8 do plano do `B-LOC-GATE-APP` (04/12 ~12:10 SP), todas na recomendação — a transcrição certa:**
  - **P1 = (a):** o trabalho já guardado no celular **continua sendo ENVIADO** com o app bloqueado; só não se captura localização nova. **Conflito §A2 registrado e resolvido pelo dono:** a emenda dizia que a fila "sincroniza quando a localização voltar"; vale a resposta P1 — o trabalho sobe, e é a localização nova que espera.
  - **P2 = (a):** a chave geral de localização do aparelho desligada **também bloqueia** (tela com "Ligar a localização").
  - **P3 = (a):** o portão **barra só os perfis de campo que enviam localização** (hoje, todo guincheiro).
  - **P4 = (a):** exige localização **exata**; a aproximada não entra.
  - **P5 = (a):** na revogação, as localizações capturadas e não enviadas são apagadas, como hoje; **trabalho nunca é apagado**.
  - **P6 = (a):** quem aceitou o aviso antigo **aceita uma vez o novo** ("condição de uso"), por nova versão do texto.
  - **P7 = (a)** (recomendado) e **P8** (conferir o contrato do prestador antes de ligar em produção) não bloqueiam o código.
- **Fecha** a `P-742-DECISOES-TRANSCRICAO` (pendência da migração, fora do repositório) no merge deste PR.

## Registro de 05/12 — B-REG-0412: as decisões do dono de 03 a 05/12 (redator `reg-0512-cl-215`, Claude Opus 5.5, nível normal, declarado)

> Fonte das palavras do dono: o registro de decisões do estudo da migração e as emendas globais, fora do repositório
> (`~/erp-pausa-2026-10-03/legado-patio/estudo-2911/decisoes-dono.md` e `.../EXEC/emendas/EM-GLOBAL-*.md`). As palavras vão
> literais, entre aspas, com os erros de digitação e de ditado por voz. O que é leitura do orquestrador está marcado como
> "leitura declarada" (§A6). As que entram no contrato estão no item 13 do §C7 (`CLAUDE.md` e o espelho `AGENTS.md`), no
> mesmo PR. Nada foi apagado: as versões superadas ficam escritas, marcadas como tal.
> **Repositório público:** ficam fora daqui chaves, caminhos com nome de usuário, e-mails (inclusive o endereço do
> remetente do sistema), valores de conta, percentuais de uso e nomes de pessoa.

## D-DONO-0312-TOPO-ESTUDA-TODA-REPROVACAO (2026-12-03 ~08:35 SP; ampliada ~10:50) — SUPERADA em 04/12 pela D-DONO-0412-NORMAL-PRIMEIRO-TOPO-NA-VOLTA e pela D-DONO-0412-ALI-NO-ESTUDO-DA-FALHA

- **Palavras do dono:** *"Quando um bloco não for aprovado, coloca o modelo de topo investigando sua falha. O que aconteceu? Como é que se deve consertar aquela falha e tal. Uma análise preliminar com modelo de topo. Um estudo."* E, às ~10:50: *"Não existe de um PR voltar 210 vezes... Voltou a segunda vez, já é para fazer um estudo com modelo de topo e ver o que está acontecendo. E montar um plano para que ela volte corrigida de verdade."*
- **O que valeu de 03/12 a 04/12 22:50:** todo PR em VOLTA passava primeiro por um estudo da falha no topo (GPT-6 Astra), com 6 partes (o que aconteceu, causa raiz, gravidade, conserto com teste vermelho, como evitar, bateria); o conserto, por outro agente, seguia o estudo; quem estuda não conserta.
- **Por que está superada:** desde 04/12 22:50–22:53 o estudo da falha é de **2 modelos normais**, independentes e de casas diferentes; o topo entra na VOLTA só no **plano e no dev do conserto** (ver as duas decisões abaixo e o item 13(c) do §C7). Nunca tinha chegado ao repositório; entra aqui só como histórico.

## D-DONO-0312-TESTE-INSTAVEL-MORRE (2026-12-03 16:20 SP) — teste instável não vira pendência: morre no bloco de arnês aberto no mesmo dia

- **Palavras do dono:** *"os testes instáveis do 708 tem que morrer. Não pode sobrar pendência para frente. É igual às telas. Não vamos deixar lixo para trás. Vamos limpar tudo, deixar tudo redondinho."*
- **Regra:** todo mandato que acha teste que falha sem diff registra a prova (teste, arquivo:linha, job, log) no diário e marca uma linha `INSTAVEL:`; o orquestrador o põe no bloco de arnês aberto **no mesmo dia**.
- Rerun pode destravar o PR em curso, mas **nunca encerra o assunto**: o teste instável é consertado, não esquecido.
- **Conserto proibido:** `sleep`, timeout maior, retry, skip ou asserção removida. **Leitura declarada:** o conserto é barreira determinística (rendezvous), como o contrato já pede para arnês concorrente.
- **No contrato:** item 13(f) do §C7. **Exceção nominal:** a `D-DONO-0512-HC1B-TEMPO-LIMITE-POR-EMENDA`, abaixo.

## D-DONO-0312-CLAUDE-APROVA-LOTES-DE-TELA (2026-12-03 ~12:20 e ~12:27 SP) — o Claude aprova os lotes de tela, num artefato com o porquê; o dono revisa na correção

- **Palavras do dono (~12:20):** *"Claude, só um detalhe dessas telas. A sidebar, aprovada, já está em produção, é outro estilo, viu? E tudo que você aprovar pode seguir, não precisa de eu estar falando não. A gente já vai para correção quando tudo estiver pronto. Eu quero que você deixe no mais alto padrão, num padrão que a gente vinha trabalhando. [...] Não se esquecer da sidebar que entrou no sistema todinho. O padrão está aprovado e está em produção. Pode olhar lá. No AWS."*
- **Palavras do dono (~12:27):** *"Agora é importante você criar uns artefatos igual esse que você me mostrou para aprovação. [...] E nos artefatos você dizer por que você aprova ou não aprova aquilo ali. [...] Eu quero ver. Eu não quero que você faça no escuro. Mas também eu não quero que você fique me perguntando direto. Fez, me mostra. Fez, me mostra. Não precisa da minha aprovação, eu quero ver."*
- **O que muda:** o Claude aprova cada **lote de tela** e o libera para o dev, sem esperar o dono. Cada aprovação sai num artefato com a decisão item a item (APROVADO, APROVADO COM RESSALVA ou NÃO APROVADO) e 1 ou 2 linhas de porquê; o link vai ao dono, sem pergunta ("fez, mostra"). O dono revisa na fase de correção, com tudo pronto.
- **Shell das telas:** o que está em produção (a sidebar da marca, PR #663). Nenhuma maquete ou tela usa outra sidebar.
- **O que fica:** a maquete continua só no Claude (`D-DESIGN-SO-CLAUDE`); decisão de negócio nova, dinheiro, permissão e serviço externo pago continuam com o dono e a junta. **Leitura declarada:** a delegação vale para o que a tela mostra.
- **No contrato:** item 13(g) do §C7, que prevalece sobre o §4 item 7 ("A escolha") só para os lotes de tela.

## D-DONO-0412-TRIAGEM-RIGIDA (2026-12-04 ~09:40 SP) — só achado GRAVE volta o PR

- **Como o dono decidiu:** perguntado como aumentar o ritmo, escolheu, entre 4 opções, **só a "Triagem rígida"** (as outras três ficaram como estavam). Não há fala literal além da escolha; a regra é o texto da opção.
- **Regra:** vale para toda conferência, verificação e triagem de PR, e aplica à risca o item 10(3) do §C7.
  1. **Só achado GRAVE volta o PR.** Grave é o que erra dinheiro, quebra permissão, vaza dado entre organizações ou perde dado, sempre com o comando que o reproduz.
  2. **Médio e simples:** o conserto entra na mesma leva; o verificador não faz nova rodada inteira — roda o comando de cada achado, confere o teste que fica vermelho sem o conserto e confere o CI.
  3. **Todo o resto** (médio grande, leve, forma, registro, texto) vira **pendência com bloco dono**, e o PR **entra**.
  4. **Vereditos:** `APROVA`, `APROVA-COM-PENDENCIAS` (com a lista e o bloco dono de cada uma) ou `VOLTA` (só com achado grave).
  5. O orquestrador faz a triagem final de toda VOLTA: VOLTA sem achado grave vira `APROVA-COM-PENDENCIAS`, e o PR segue para o merge com CI verde.
- **No contrato:** item 13(e) do §C7.

## D-DONO-0412-MFA-EMAIL-SES (2026-12-04 ~11:32 SP) — SUPERADA na resposta 1 pela D-DONO-0512-MFA-SO-POR-APP

- **O que dizia a resposta 1 (escolhida no seletor, na opção recomendada pelo orquestrador):** nos perfis com 2FA obrigatório, o 2º fator seguia o app autenticador; para quem não era obrigado, ela abria também um código enviado por e-mail como 2º fator. **Esta parte não vale mais: não existe 2º fator por e-mail.**
- **A resposta 2 continua:** preparar a contratação do Amazon SES, só de envio, sem caixa de resposta. Serviço pago: pesquisa (PD, ≥ 3 fontes) e junta unânime de 5 antes de ligar, e nada criado na AWS nem no DNS sem o "pode" final do dono. O endereço do remetente não se escreve neste repositório.

## D-DONO-0512-MFA-SO-POR-APP (2026-12-05 ~00:15 SP) — o 2º fator é SÓ por app; o e-mail é só para a senha (VIGENTE)

- **Palavras do dono:** *"MFA por e-mail; nós tínhamos definido que Receber e-mail era só receber a senha, resetada ou trocar a senha. Colocar a senha nova. O MFA ficou definido que seria por app. Lembra? Para quando, se o usuário tiver um e-mail invadido, ele não ter acesso ao MFA."*
- **Regra:** o 2FA é **sempre** pelo app autenticador (TOTP), com os códigos de recuperação, para todos — obrigatórios e opcionais. **Não existe código de 2FA por e-mail.** Motivo do dono: quem invade o e-mail não pode ganhar o 2º fator.
- **O e-mail (Amazon SES) serve só para a senha:** recuperação, troca, convite para criar a senha e senha provisória do 1º login. **Leitura declarada:** os avisos de segurança e a validação de e-mail da carência de 48 h do 2FA por app continuam, porque não entregam 2º fator.
- **Supera** a resposta 1 da `D-DONO-0412-MFA-EMAIL-SES`, que fica escrita acima como histórico. A palavra do dono vale sobre a opção que o seletor tinha recomendado.
- **Bloco:** `B-MFA-EMAIL-SES` passa a ser **`B-EMAIL-SENHA-SES`** (convite, recuperação, troca e senha provisória pelo SES, mais a carência de 48 h do 2FA por app); toca autenticação → junta completa.
- **Conferido em 05/12:** o #705 (na `main`) já faz o 2FA só por TOTP e usa o e-mail só para convite e recuperação; nada no código precisa ser desfeito. O desvio existiu só no registro de 04/12 11:32.

## D-DONO-0412-ANTIGRAVITY-2REV (2026-12-04 15:35 SP) — o Antigravity como segundo revisor dos PRs da migração

- **Palavras do dono:** *"Vou usar o Gmail como segundo revisor aí"* / *"gemini..."* / *"vamos usar o antigravity como segundo revisor"* (ditado por voz: "Gmail" é o Gemini).
- **Leitura declarada:** o Antigravity (Gemini) entra como **segundo** revisor de cada PR da migração, em paralelo com o 1º verificador de outra casa. Não substitui o 1º, e o achado dele é conferido antes de valer (`D-GEMINI-SEGUNDO-REVISOR`).

## D-DONO-0412-ALI-API-4-E-RITMO (2026-12-04 15:55 SP) — uma chave nova do Alibaba ("Ali API 4") e trava de ritmo semanal

- **Palavras do dono:** *"pegue essa key do Alibaba [...], chame ela de \"Ali API 4\" e coloque ela qwen/deepseek com ate 6 tarefas paralelas, retire das do codex e uma sua do limite que estipulamos"* / *"Suavize o codex e você. Retire 2 tarefas do codex e uma sua."* / *"Você vai poder lançar até 6 no Alibaba novo."* / *"[...] Temos que ter uma estratégia para você nem o Codex acabarem tudo de uma hora só."* (a frase sobre o consumo da semana fica fora, por ser uso de conta).
- **Regra:** a chave nova vive só numa variável de ambiente do usuário, fora do repositório; até 6 tarefas somadas nos braços dela; nessa hora o Codex Plus perde 2 tarefas e o Claude perde 1 subagente (ajustados depois pela `D-DONO-0412-MAIS-CADEIRAS`). **Leitura declarada:** "retire 2 tarefas do codex" = o Plus, a única conta com mais de uma tarefa.
- **Trava de ritmo semanal** no lançador (ferramenta fora do repositório): cada conta Codex só lança abaixo de uma linha de consumo proporcional ao tempo até a renovação; desligá-la é só por ordem do dono.

## D-DONO-0412-CADEIRAS-FIXAS (2026-12-04 15:59 SP) e D-DONO-0412-MAIS-CADEIRAS (16:48 SP) — capacidade do Claude e do Codex Plus

- **Palavras do dono (15:59):** *"Claude, eu quero duas cadeiras suas ajudando permanente no desenvolvimento e você faz as outras tarefas que você acabou de descrever."* / *"2 Permanente do Codex Plus. E a cobertura das contas codecs que porventura estiverem caídas. No máximo, 3 a 4 coberturas."*
- **Palavras do dono (16:48):** *"Acrescente nos limites mais uma cadeira para você e outra cadeira para o Codex para ajudar no desenvolvimento. Precisamos andar."* e *"O codex 3 tem limite. Use-o."*
- **Vigente:** Claude com até **5 subagentes**, 3 deles cadeiras fixas de dev; o orquestrador faz o resto (orquestração, telas, planos, emergência). Codex Plus com **3 tarefas fixas + até 4 coberturas** de conta Codex caída. As contas Codex 1 a 6 seguem com uma demanda cada; a conta 3 fica isenta da trava de ritmo. **Leitura declarada:** "3 a 4 coberturas" → teto 4; a cadeira nova do Codex foi para o Plus.

## D-DONO-0412-CODEX-GPT6-SOL (2026-12-04 ~22:29 SP) — o nível normal do Codex passa a ser o GPT-6 Sol

- **Palavras do dono:** *"Vamos aumentar o nível de todos os codecs tanto as contas quanto o plus, para 6.0 Sol."*
- **Aplicado às 22:32:** o modelo padrão de todas as contas Codex passou de GPT-5.6 Sol para **GPT-6 Sol**. O topo segue **GPT-6 Astra**. Tarefas já em voo terminaram no modelo com que nasceram.
- **No contrato:** item 13(a) do §C7, que atualiza a linha "Menor" da tabela do §C7.6 e o mapa do espelho Codex do §C7.6-bis ("GPT-5.6 Sol" → "GPT-6 Sol"). Ali a linha do Sol era "derivada da ordem do roster"; agora é **declarada pelo dono**.

## D-DONO-0412-JUNTA-VIRA-TOPO-UNICO (2026-12-04 ~22:36 SP) — SUPERADA às 22:40 e às 22:45

- **Palavras do dono:** *"Vamos alterar a orquestração a junta agora vai ser substituída por um único modelo de topo."*
- **Respostas no seletor:** (1) o topo da OUTRA casa do dev; (2) as juntas em andamento (#741 e #742) terminam como estão; (3) vale só para a junta completa; (4) sem cota de topo, cai para o normal, declarado. Os itens 2 e 3 continuam valendo nas versões seguintes.

## D-DONO-0412-JUNTA-VIRA-DOIS-TOPOS (2026-12-04 ~22:40 SP) — SUPERADA às 22:45

- **Palavras do dono:** *"o modelo de topo da junta, na verdade, não é um. Vamos fazer com 2. E pode ser da mesma casa que fez codificou o programa. Pode ser da mesma casa do dev, com identidade nova. Dois modelos de topo no lugar das juntas."*
- **O que fica dela na vigente:** 2 julgadores, identidades novas, a mesma casa do dev permitida, cada um com a lista COMPLETA de itens e sem ver o voto do outro; VOLTA se um achar GRAVE com comando; aprova só se os dois aprovam.

## D-DONO-0412-JUNTA-DOIS-JULGADORES-OPUS-SOL (2026-12-04 ~22:45 SP) — a junta completa é de 2 julgadores NORMAIS (VIGENTE)

- **Palavras do dono:** *"Em vez do fable, vamos usar o Opus 5.5 Ultracode. E em vez do Astra 6.2 no codex, vamos usar o 6.0 sol. nao eh mais topo"*.
- **Regra:** a junta completa tem **2 julgadores**, com identidades novas: **Claude Opus 5.5 em ultracode** e **Codex GPT-6 Sol**. A mesma casa do dev é permitida. Cada um recebe a lista COMPLETA de itens (inclusive as regras do desenho, uma a uma) e julga sem ver o voto do outro. O PR **volta** se UM dos dois achar GRAVE dentro do bloco, com o comando que o reproduz; **aprova só se os dois aprovarem**. Os julgadores não usam a cota de topo.
- **Leitura declarada:** o lado Claude roda como um fluxo de vários agentes Opus, com achadores por dimensão e verificação adversarial de cada achado antes do voto.
- **Alcance:** só a junta completa; a trava automática que decide quem vai à junta (item 10(2) do §C7) não muda; as revisões reforçada e simples seguem com um revisor. As juntas em voo naquela hora (#741 e #742) terminaram no formato antigo.
- **Confirmação do dono às ~22:47:** *"Vamos usar também o modelo de topo para planejar"* — o plano de bloco ficava no topo. **Superada às 22:53** pela `D-DONO-0412-NORMAL-PRIMEIRO-TOPO-NA-VOLTA` (o plano da 1ª passada é normal).
- **No contrato:** item 13(b) do §C7, que prevalece sobre o item 10(1) e o item 12(2) ("3 cadeiras") só na composição da junta completa.

## D-DONO-0412-DEV-NO-TOPO (2026-12-04 ~22:50 SP) — SUPERADA às 22:53 na 1ª passada; vale na VOLTA

- **Palavras do dono:** *"No estudo da falha em toda volta, vamos botar 2 modelos normais, o Opus 5.5 em ultracode ou o GPT 6 Sol. Já o dev, vai ser o modelo de topo, somente o dev. O desenvolvedor, o resto fica nos modelos normais. Beleza?"*
- **Respostas no seletor:** o plano segue no topo; sem cota de topo, o dev cai para o normal (Opus 5.5 ou GPT-6 Sol), com a troca declarada no diário; os devs já em voo terminam como estão.
- **O que fica:** é a "arquitetura da VOLTA" a que a decisão seguinte se refere.

## D-DONO-0412-NORMAL-PRIMEIRO-TOPO-NA-VOLTA (2026-12-04 ~22:53 SP) — 1ª passada toda no normal; o topo só quando o PR VOLTA (VIGENTE)

- **Palavras do dono:** *"o plano que a gente tinha falado há pouco fica todos no modelo normal. Quando voltar por erro, aí entra essa arquitetura que a gente acabou de fazer com os modelos de topo. [...] A primeira vez entra tudo com o modelo normal. Se voltar, aí já volta com o modelo de topo na mesma arquitetura que a gente tinha feito."*
- **1ª passada (todo bloco novo):** plano, crítica, dev, integração, verificação e julgamento nos modelos **normais**.
- **Na VOLTA:** estudo da falha por **2 normais**; **plano e dev do conserto no TOPO**; conferência por normais. Sem cota de topo, cai para o normal, declarado no diário. A cada nova VOLTA do mesmo PR, o topo continua no plano e no dev do conserto. Devs em voo terminaram como estavam.
- **No contrato:** item 13(c) do §C7.

## D-DONO-0412-ALI-TOPO-NORMAL (2026-12-04 ~23:00 SP) — o Alibaba também tem normal e topo

- **Palavras do dono:** *"o Alibaba tem os modelos de topo e os modelos normais. Não é um DeepSeek só não, tem os modelos de DeepSeek. E o Queen também."* (ditado por voz: "Queen" é o Qwen). No seletor: DeepSeek normal = `deepseek-v4-pro`, e "Confirmo" para o mapeamento abaixo.
- **NORMAL:** Qwen 3.8 Max e DeepSeek V4 Pro. **TOPO (só na VOLTA, plano e dev do conserto):** Qwen 4 Max e DeepSeek V4 Pro 0813. Os quatro dividem a mesma chave e o mesmo teto de tarefas.
- **No contrato:** item 13(a) do §C7.

## D-DONO-0412-ALI-NO-ESTUDO-DA-FALHA (2026-12-04 ~23:58 SP) — o Alibaba entra no estudo da falha

- **Palavras do dono:** *"Pode colocar o Alibaba para fazer o estudo da falha. Só tem o Opus e o GPT-Sol. O Alibaba também entra com os modelos correspondentes."*
- **Regra:** o estudo da falha em toda VOLTA é de **2 modelos normais, independentes e de casas diferentes**, escolhidos entre Opus 5.5 em ultracode, GPT-6 Sol, Qwen 3.8 Max e DeepSeek V4 Pro. **Leitura declarada:** "modelos correspondentes" = os normais do Alibaba, porque o estudo é etapa normal. Confirmado ao dono: o topo só entra quando o PR volta.
- **No contrato:** item 13(c) do §C7.

## D-DONO-0512-MESMA-CASA-SEM-LIMITE (2026-12-05 ~00:00 SP) — sem segunda casa com limite, a mesma casa se repete, com contextos separados

- **Palavras do dono:** *"E se faltar limite de uma casa, só pode ser repetida. Com memórias diferentes. Com contextos diferentes para cada agente."*
- **Regra:** sem segunda casa com limite, os 2 agentes do estudo da falha podem ser da **mesma casa**. Cada um nasce com identidade nova, mandato, diário e worktree próprios; nenhum lê a saída, o diário ou a conversa do outro antes de entregar a sua; o diário de cada um declara qual limite faltou.
- **Leitura declarada:** é a lógica do cruzamento do item 11(2) do §C7, e vale também para a conferência.
- **No contrato:** item 13(c) do §C7.

## D-DONO-0512-HC1B-TEMPO-LIMITE-POR-EMENDA (2026-12-05 10:08 SP) — EXCEÇÃO nominal à D-DONO-0312-TESTE-INSTAVEL-MORRE, só no HC1b (PR #747)

- **Palavras do dono:** *"Pode subir o tempo limite do checklist por emenda e pode começar."* (resposta à pergunta do §6 do diário do dev do HC1b, depois de 3 das 25 rodadas do aceite 4 caírem por tempo de parede do arnês).
- **Leitura declarada:** "checklist" = o arnês do teste do HC1b (a pergunta que estava na mesa). A saída escolhida é a (a): uma **emenda ao plano** do `B-ARNES-HC1B-CARGA` (a Emenda 2), escrita antes do código, que sobe os tempos-limite da PAREDE do arnês em três pontos, e só neles:
  1. a transação do **teardown** em `tests/helpers/users-seg-desativado-sessao.ts`;
  2. a transação da **montagem** que estourou o tempo para começar (no mesmo helper ou em `tests/bapporg2s_familia-helper.ts`; fora deles, o dev para e pede nova emenda);
  3. o `timeout` do **teste** HC1b em `tests/bapporg2s_latencia-db.test.ts`.
- **O que NÃO muda:** o **teto de 300 ms** do veredito (a asserção do bloco), as amostras, os aquecimentos, as contagens e a mediana do residual. Continuam proibidos `sleep`, retry, skip, `only` e asserção afrouxada.
- **Conflito registrado (§A2), sem apagar a regra geral:** a `D-DONO-0312-TESTE-INSTAVEL-MORRE` proíbe "timeout maior" como conserto de teste instável. Esta decisão é do dono (fonte 1, §A1) e abre **uma exceção nominal**, restrita aos 3 pontos da Emenda 2 do HC1b. A regra geral continua inteira para todo o resto: a exceção não se estende por analogia a outro teste nem a outro número; outro caso precisa de nova decisão do dono. **Leitura declarada:** a exceção é compatível com o espírito da regra porque o que sobe é o tempo de limpeza e de montagem do arnês, não o que o teste mede.
- **Fluxo:** emenda escrita antes do código → crítica de outra casa → dev → verificação de outra casa → merge. **Prova exigida pela emenda:** controle de fiação (o tempo novo trocado por 1 deixa o gancho vermelho, restaurado volta verde) e o aceite 4 refeito com 25/25 verdes; vermelho que sobrar é registrado e PARA.

## D-LEG-M10-01a-DIVERGENCIAS (2026-12-05) — divergências §A2 da fatia 01a do B-LEG-M10-01, registradas pelo dev (D-1…D-6)

Fonte: `PLANO/M10.md`, `PLANO/M10-rastreabilidade.csv` e o plano `plano-B-LEG-M10-01.md` (§14.3) com a Emenda 1. Nenhuma foi consolidada em silêncio; D-6 **não tem saída escolhida** e depende de emenda.

- **D-1** — `PLANO/M10.md` §6 põe o item 023 no M10-01; `PLANO/M10-rastreabilidade.csv` põe o 023 (fluxo e tela) no M10-05. Seguido o CSV para o conteúdo (portal com paridade é M10-05); o M10-01 entrega só a garantia de identidade (T-A4).
- **D-2** — no CSV, os ids de TELA do M10-01 (025, 026, 027, 041, 046) são outras telas (Leilões, Manuais, Consulta pública, Consulta de placa, Vistoria) que não os fluxos de mesmo número. O M10-01 entrega para elas só a classificação de canal e tela; o conteúdo fica com os blocos donos.
- **D-3** — o §4.2 do M10.md escreveu as chaves de tela como `screen:mobile:work_orders`; a main usa `screen:<id>` com ponto e camelCase (`tests/b-leg-m11-03-screen-access.test.ts` asserta `permission === "screen:" + id`). O plano fez valer o formato da main: `screen:mobile.workOrders`, `screen:mobile.towExecution`, `screen:mobile.towInspection`. **Ver D-6: essa escolha é exatamente o que quebra no modo banco.**
- **D-4** — o §4.2 do M10.md lista outras chaves novas (`mobile:tow:intake`, `mobile:tow:inspection`, `authority_portal:track_removal`, `vehicle_restrictions:query`, `vehicle_qr:print`, `external_vehicle_status:read` e telas do portal, do pátio, públicas e de relatório). Nenhuma é exigida pelos itens do M10-01; cada uma nasce no bloco que a usa (02 a 06), com a rota que a confere — criar chave sem rota a tornaria órfã (`san3-04a` [órfãs]).
- **D-5** — "Arquivos prováveis" do M10.md cita `mobile/.../auth/**`; este bloco não toca código Flutter (o app é do M10-07); só regenera a fixture que o teste Flutter lê.
- **D-6 (NOVA, medida pelo dev da 01a em 2026-12-05) — chave de permissão com letra maiúscula é INVISÍVEL ao resolvedor de RBAC persistente.** `catalog.ts` guarda `const permissionCatalog = new Set<string>(PERMISSION_CATALOG)` (grafia original, case-sensitive) e `isValidPermission` consulta `permissionCatalog.has(normalizePermission(permission))`, com `normalizePermission = permission.trim().toLowerCase()`. Toda chave do catálogo que não seja toda minúscula é, portanto, "inválida" e é descartada pelo `.filter(isValidPermission)` de `persistent-authorization.service.ts`. Medido: `isValidPermission("mobile:tow:access") = true`; `isValidPermission("screen:mobile.workOrders") = false`; `isValidPermission("screen:billing_catalog") = true` (minúscula e existente). Alcance medido no catálogo: **403 chaves, 32 não-minúsculas**; nos grants, **2999, 334 invisíveis**, atingindo `super_admin`/`platform_admin`/`tenant_admin` (32 cada), os 8 perfis `legacy_*` de consulta (29 cada) e `technician`/`field_technician` (3 cada, as deste bloco). Consequência para a 01a: no modo banco — que é o modo de produção e o ponto da fatia (L-3) — `access.screens` seria sempre vazio e `access.home` sempre nulo, e o critério **A6 (T-A6a–d) não é atingível** com a grafia camelCase escolhida pela D-3. Prova por execução: guincheiro real com as 4 chaves concedidas no papel do banco recebe `permissions` efetivas `["mobile:tow:access"]` e `access = { allowed: true, home: null, screens: [] }`. **Saídas possíveis, sem nenhuma escolhida (D-EMENDA-ANTES-DO-CODIGO):** (1) grafia minúscula nas 3 chaves do app — cabe inteiro no PERMITIDO da 01a, mas contradiz o §4.1(1) literal e a D-3, e convive com as camelCase da web; (2) normalizar o conjunto do catálogo (`new Set(PERMISSION_CATALOG.map(normalizePermission))`) — conserta também as 29 chaves de tela da web, mas ultrapassa a edição autorizada em `catalog.ts` ("4 chaves + grants") e muda `actor.permissions` de 13 papéis, com efeito em menu, paridade `san3-04a` braço 1, censos e contratos RBAC; (3) trocar a entrada de `buildMobileAccess` para ler as chaves de tela sem o filtro — contradiz o §4.1(4) e o L-3. **Leitura declarada do dev (§A6):** a saída 1 é a única que fecha a 01a sem tocar em nada além do PERMITIDO; a 2 é a que conserta a causa raiz também para a web e merece bloco próprio. Quem decide é o dono.

## D-DONO-0512-CHAVE-CAIXA-A (2026-12-05 ~21:26 SP) — chave de permissão com maiúscula passa a valer no modo banco, para TODAS as chaves (B-RBAC-CHAVE-CAIXA)

- **Palavras do dono:** *"Confirmo que as perguntas foram dos fornecedores. E estou de acordo com as suas recomendações dessas perguntas agora."* (sobre as 4 perguntas listadas às ~18:21 com recomendação A; a pergunta P-CHAVE-CAIXA tinha recomendação A).
- **O que a resposta A diz:** um bloco próprio corrige a comparação das chaves de permissão com maiúscula (`isValidPermission`: conjunto do catálogo na grafia original × consulta em minúsculas) **para TODAS as chaves**; é bloco de permissão, logo junta completa. O critério A6 do `B-LEG-M10-01a` espera este bloco.
- **Leitura do planejador, declarada (§A6):** o desenho é o do §2.1 do plano do `B-RBAC-CHAVE-CAIXA` com a Emenda 1. O conjunto do catálogo vira um índice (chave normalizada → grafia do catálogo), com falha na carga do módulo se duas chaves colidirem depois de normalizar; `canonicalizePermission` devolve a grafia do catálogo e é a única porta de comparação (`isValidPermission` e `validatePermission` a chamam; o cabeçalho de desenvolvimento `x-permissions` também). **Só entrada toda ASCII é comparada com o catálogo:** `toLowerCase` dobra o sinal Kelvin (U+212A) em "k" e `trim` remove 19 espaços fora do ASCII, e a variante não pode passar a valer como a chave do catálogo. Isso deixa o bloco **mais estrito que a base** para entrada com ponto fora do ASCII nas chaves minúsculas (que a base aceitava); nenhuma chave do catálogo usa caractere fora do ASCII. O resolvedor do banco (`persistent-authorization.service.ts`) não muda: entrega a chave como está gravada, e as portas comparam por igualdade exata, então nenhuma permissão nasce por normalização.
- **Efeito visível, declarado:** no modo banco, os perfis `legacy_*` deixam de receber 403 `screen_permission_required` nas telas cuja chave tem maiúscula, e `super_admin`, `platform_admin` e `tenant_admin` passam a ver "Instituições financeiras" no menu. É o que o catálogo aprovado já concede (o modo memória já se comportava assim).
- **Pendências abertas pelo bloco:** `P-RBAC-GRAFIA-NAO-CANONICA-PASSA-INERTE`, `P-RBAC-PLATFORM-ADMIN-SEM-CONCESSAO-GLOBAL`, `P-RBAC-TELAS-PLATAFORMA-FORA-DO-CATALOGO`, `P-RBAC-CHAVE-FORA-DO-ASCII-NO-BANCO`, `P-RBAC-PAPEL-FORA-DO-ASCII` (em `pendencias.md`).

## D-DONO-0512-TOPO-NO-PLANO-E-NA-CRITICA (2026-12-05 ~23:28 SP) — plano e crítica do plano no topo já na 1ª passada; dev e verificação no normal

- **Fato (palavras do dono, ditadas por voz):** *"Vamos mudar agora, já documente tudo, já faça PR disso com mais alta prioridade. Agora, o plano do bloco, na primeira passada quem faz é o modelo de topo. A crítica do plano é o modelo de topo também. Aí vem o dev normal, a conferência de verificação normal. Beleza?"*
- **Efeito:** na 1ª passada, o plano do bloco e a crítica do plano rodam no TOPO (Fable, GPT-6 Astra, Qwen 4 Max ou DeepSeek V4 Pro 0813); o dev, a integração e a conferência/verificação seguem no NORMAL (Opus 5.5, GPT-6 Sol, Qwen 3.8 Max ou DeepSeek V4 Pro). Atualiza, só no plano e na crítica, a `D-DONO-0412-NORMAL-PRIMEIRO-TOPO-NA-VOLTA` (item 13(c) do §C7). A VOLTA, a junta de 2 julgadores normais e a triagem rígida não mudam. Texto no contrato: §C7 item 14 do `CLAUDE.md`, espelhado no `AGENTS.md`.
- **Por quê, medido pelo orquestrador em 05/12** (fora do repositório): 22 das 27 voltas do dia foram na crítica ou revisão de emenda do plano, e o topo entrou 24 vezes, quase sempre para refazer plano; as voltas depois do código caíram para 0,08 por tarefa de dev, mas a vazão caiu para 18 PRs e +149 h do plano.
- **Leituras do orquestrador, declaradas (§A6):** a revisão de emenda de plano é crítica de plano (topo); a crítica é de outra casa que a do plano (item 11); sem cota de topo, cai para o normal declarado; vale para planos e críticas lançados a partir desta decisão, sem refazer o que já foi criticado.

- **Complemento (2026-12-05 ~23:45 SP), palavras do dono:** *"O modelo de topo que vai fazer o plano, ele tem que passar a lista de testes necessários e o checklist para aprovação do que o deve fazer. [...] Ele deve instruir bem o dev para fazer o código de acordo com o que ele está pedindo, fazer os testes, certificar que está fazendo isso, aquilo, deixar o código bem redondinho para a tarefa do dev ser considerada concluída."* Efeito: todo plano do topo traz (a) a lista de testes necessários, com vermelho-controle e mutações literais; (b) o checklist de aprovação da tarefa do dev, que só conta como concluída com ele inteiro marcado, com comando e saída; (c) instruções ao dev. Leitura do orquestrador, declarada: a crítica confere a lista e o checklist, e a verificação usa o checklist como roteiro; plano sem eles volta na crítica. Texto no §C7 item 14.

- **Complemento (2026-12-05 ~23:50 SP):** o dono escolheu o **Fable 5.2** como topo da casa Claude. Ele pediu "Fable 5.0"; o orquestrador informou que a versão disponível no Claude Code é a 5.2 e o dono escolheu a 5.2.

## D-B-LEG-IMPRESSOS-F2A-LEITURA-TERMO (2026-12-06) — leitura declarada da F2a

- **Leitura do bloco, declarada (§A6):** quem pode processar a liberação, dentro da alçada do processo, lê no termo os dados cadastrais que o documento imprime; quem só consulta o processo não lê o termo. A rota exige `impound:read`; o serviço exige também `release:process` e a alçada de pátio ou autoridade. A resposta é uma allowlist e mascara os dados pessoais sem `parties:read_personal`.
- **Decisão do dono aplicada:** todo membro autenticado da organização pode ler somente o binário do logotipo da própria organização, por filial ou pátio, mesmo sem `branches:read` e fora da alçada operacional. Cadastro, anexo genérico e escrita do logo mantêm os portões anteriores. A organização vem do ator autenticado.
- **Fonte e alcance:** plano B-LEG-IMPRESSOS-F2, §3.2, §3.3-bis, §3.5 e Emenda 5. F2a implementa apenas servidor e provas; as folhas visuais pertencem às fatias seguintes.

## D-B-LEG-IMPRESSOS-F2B-LEITURAS (2026-12-06) — leituras declaradas da F2b (folha do termo de liberação)

- **Leitura do dev, declarada (§A6):** o "dublê de fetch ganha a resposta do termo" do smoke da liberação foi feito chamando o leitor real do termo contra um `fetch` dublado, e a resposta passa por propriedade ao SSR, porque o smoke usa `renderToString` e não tem dublê de rede.
- **Leitura do dev, declarada (§A6):** o logo da folha é a `<image>` do timbre da F1 dentro do SVG (mesma caixa de 70 × 70 pt), e não uma `<img>`, porque o plano manda reusar o timbre da F1; o rótulo acessível é `Logo de <razão social>`.
- **Leitura do dev, declarada (§A6):** valor recebido vazio conta como `0,00` e como total zero (data da saída, sem rodapé de recibo), como o `number_format('')` do acervo.
- **Fonte e alcance:** plano B-LEG-IMPRESSOS-F2, §6, §14.3, §14.6, §14.7, E4.1, E4.7 e E5.3. A F2b entra depois do #772 (F2a). As divergências que pedem decisão ficaram como pendência: `P-IMP-F2B-DATA-NO-FUSO-DO-PATIO`, `P-IMP-F2B-ENDERECO-DO-EMITENTE`, `P-IMP-F2B-RODAPE-CORPO` e `P-IMP-F2C-ITENS-COBRADOS`.

## D-B-LEG-IMPRESSOS-F2C-SRV-ITENS (2026-12-06) — itens cobrados no termo: respostas do dono e leituras do dev

- **Respostas do dono aplicadas** (rodada de 06/12, ~15:40 SP; palavras do dono: *"o operador de pátio vê os itens cobrados no termo que eu imprimo? Sim, só o termo. Terceira pergunta. Outra recomendação."*):
  - **P-F2c-2 = A:** todo perfil que lê o termo (os 9 com `impound:read` e `release:process`) recebe `charges`, inclusive o operador de pátio; nenhuma guarda `charging:read` no termo; as rotas de cobrança (`…/charges`, `…/charges/statement`, `…/charge-comments`) seguem fechadas para ele. `charges` nunca é `null`.
  - **P-F2c-3 = A:** `showMaxQuantity` segue a sequência executada pelo termo antigo: a quantidade já reduzida pelo teto e só depois a comparação teto < quantidade, nas partes inteiras. No ERP a quantidade gravada no livro já é a reduzida (com o já lançado do mesmo item absorvido em `capBaseFor`), então a coluna quase nunca aparece, como no antigo. Nada de cobrança, total, franquia ou teto muda.
- **Leituras do dev, declaradas (§A6):**
  - O plano (E4.2/E4.3) pedia uma emenda de resposta antes do código para as opções A; ela não foi escrita. O dev aplicou a opção A como o plano a descreve (E3.8 e E4.3) e registrou a pendência `P-IMP-F2C-EMENDA-RESPOSTA`. A mutação M-F2c-06 (guarda do cenário B) e a M-F2c-10 (sem literal) não têm âncora sob A; no lugar delas o PR executa duas mutações extras declaradas, que deixam T-F2c-09 e T-F2c-14 vermelhos.
  - `getTermLedger` devolve `{ lines, dailyItemCap }`; o `dailyCapCut` do plano só servia à opção B e não foi criado.
  - O leitor de itens roda em `getTerm` depois dos três portões e das leituras da F2a e antes do registro de acesso a dado pessoal: o 409 `term_items_unbalanced` não registra acesso.
  - Consequência para a F2c-web: sob A o servidor nunca manda `charges: null`; a fixture de itens retidos fica só defensiva.
- **Fonte e alcance:** plano B-LEG-IMPRESSOS-F2, Emenda 3 (E3.2, E3.5, E3.6), E4.2/E4.3, E5.1/E5.2/E5.4. Só servidor; a folha é da F2c-web.

## D-LEG-M10-01a-D6-RESOLVIDA (2026-12-06) — o D-6 da 01a (chave com maiúscula) foi resolvido fora da fatia; dois "D-6" no mesmo plano

- **Fato:** o D-6 de `D-LEG-M10-01a-DIVERGENCIAS` (chave de permissão com maiúscula invisível ao resolvedor do banco) teve a saída escolhida pelo dono em `D-DONO-0512-CHAVE-CAIXA-A` (bloco próprio para todas as chaves) e o conserto entrou na main pelo #767 (`B-RBAC-CHAVE-CAIXA`). A fatia 01a segue o plano como está escrito (chaves `screen:mobile.*` em camelCase, D-3); nenhuma emenda da 01a foi necessária. A pendência `P-M10-01-CHAVE-TELA-MAIUSCULA` fecha no PR da 01a.
- **Colisão de nome, registrada (§A2):** a Emenda P-01-P-02-A do plano do `B-LEG-M10-01` também tem um "D-6" (a mensagem de organização suspensa na tela) e um "D-7" (o 403 de foto do portal). São outros itens; quem citar um deles diz de qual lista é (`D-LEG-M10-01a-DIVERGENCIAS` ou PA-3 da Emenda P-01-P-02-A). Os da PA-3 são gravados pelos PRs das fatias 01m e 01p.
- **Migração da 01a renomeada:** `20261206130100_m10_01a_mobile_tow_access` (a main já tinha o prefixo `20261205120000`); regra do §5.1 do plano.

## Registro de 06/12 — B-REG-0612: as decisões do dono de 05/12 à noite e de 06/12 (redator `reg-0612-cl-714`, Claude Opus 5.5, nível normal, declarado)

> Fonte das palavras do dono: o registro de decisões do estudo da migração, fora do repositório
> (`~/erp-pausa-2026-10-03/legado-patio/estudo-2911/decisoes-dono.md`), e o texto da esteira com pré-voo
> (`.../EXEC/ESTEIRA-PREVOO.md`). As palavras vão literais, entre aspas, com os erros de digitação e de ditado por voz. O que
> é leitura do orquestrador está marcado como "leitura declarada" (§A6). As de orquestração entram no contrato pelo item 15
> do §C7 (`CLAUDE.md` e o espelho `AGENTS.md`), no mesmo PR. Nada foi apagado: as versões superadas ficam escritas, marcadas
> como tal. Este é o PR de registro diário da M3 da `D-DONO-0612-ESTEIRA-PREVOO`.
> **Sobre os IDs das quatro primeiras:** `D-DONO-0612-TERMO-RAZAO-CNPJ-MATRIZ`, `D-DONO-0612-PATIO-SEM-FILIAL-A-E-FILIAL-OBRIGATORIA`,
> `D-DONO-0612-PATIO-PODE-SER-FILIAL` e `D-DONO-0612-POR-ENQUANTO-UMA-API` levam "0612" por erro de relógio do orquestrador
> (o relógio sem fuso deu UTC); a data real é **05/12, entre 22:04 e 22:08 SP**. Os IDs ficam como estão porque já foram
> citados. **Repositório público:** ficam fora daqui chaves, caminhos com nome de usuário, e-mails, valores de conta,
> percentuais de uso e nomes de pessoa.

## D-DONO-0612-TERMO-RAZAO-CNPJ-MATRIZ (2026-12-05 ~22:04 SP) — o termo imprime a razão social e o CNPJ da MATRIZ, como o sistema velho

- **Palavras do dono:** *"se no sistema velho imprimia o termo com a razão social em empresa, CNPJ da matriz, o novo vai fazer do mesmo jeito, ok?"*
- **Regra:** confirma e afina a resposta 18 dos impressos (`D-DONO-0512-IMPRESSOS-18-19-A`): o termo imprime a razão social da empresa e o **CNPJ da matriz**, como o velho (`cabecalho.php:55-65`, campos `em_razao` e `em_cnpj_matriz`). **Nunca** o CNPJ da filial (`Branch.cnpj`), mesmo em filial de outra cidade.
- **Como se aplica:** o plano da F2 dos impressos escolhe, entre os cadastros que já existem, o que guarda a razão social e o CNPJ da matriz da organização, e documenta o critério. Se nenhum cadastro existente for equivalente à matriz, o plano para e pergunta ao dono, com recomendação.

## D-DONO-0612-PATIO-SEM-FILIAL-A-E-FILIAL-OBRIGATORIA (2026-12-05 ~22:05 SP) — resposta A vigente; a "regra nova" foi SUPERADA às ~22:07

- **Palavras do dono:** *"Tabela de preço quando o pátio não tem filial (vem do #762, cadastro de entrada no pátio). Vou na recomendação. Só um adendo. Nenhum pátio vai ser cadastrado sem filial, não. Todo pátio tem que haver uma filial."* E, às ~22:06: *"Anota essa pendência para logo após terminar a migração aqui."*
- **VIGENTE — `P-M12-12C-FILIAL` = A:** pátio sem filial com setor de tabela própria cobra a tabela do pátio/geral, como o motor já faz (é o que o #762 aplicou). As opções B e C foram descartadas; o motor não muda.
- **SUPERADA às ~22:07 pela `D-DONO-0612-PATIO-PODE-SER-FILIAL`:** a "regra nova" de que todo pátio tem filial (pátio criado só com filial, filial não removível) e o bloco `B-PATIO-FILIAL-OBRIGATORIA` que a aplicaria. Fato medido na hora (`origin/main` `f27d10a73`): `Yard.branch_id` é opcional no schema e o repositório cria e edita pátio sem filial; isso **continua** assim.

## D-DONO-0612-PATIO-PODE-SER-FILIAL (2026-12-05 ~22:07 SP) — ÚLTIMA FORMA da série: o pátio pode não ter filial e fazer o papel dela (em espera pela decisão das 22:08)

- **Palavras do dono:** *"Não, Claude. Última forma. É o seguinte, um pátio pode não ter uma filial. O pátio pode ser a filial também. Aí ele entra no sistema só como pátio e configura lá as coisas dele como filial. Por exemplo, a API de pagamento, as API de nota fiscal, tudo lá do lado dele. Aí não, detalhe que esse pátio não vê as outras filiais, não vê os outros pátios, não vê nada, só o que for dele mesmo, o que ele for autorizado a ver."*
- **Regra:** pátio **sem** filial continua permitido, como está na `main`; `P-M12-12C-FILIAL` = A continua. O pátio sem filial faz o papel de filial (configura do lado dele as integrações que a filial configuraria: pagamento, nota fiscal e as demais) e o usuário dele vê só o que é do próprio pátio e o que for autorizado.
- **Revoga** a "regra nova" da entrada acima; o bloco `B-PATIO-FILIAL-OBRIGATORIA` deixa de existir e dá lugar ao `B-PATIO-COMO-FILIAL`.
- **Fato medido na hora** (`origin/main` `f27d10a73`, não plano): o escopo de acesso por pátio já existe (`UserAccessScope.yard_id`); a configuração de provedor de pagamento é da plataforma (sem organização, filial nem pátio); a regra fiscal tem pátio e a classificação de serviço tem filial; a configuração fiscal da organização tem `scope_type`.
- **Conflito a conferir no plano do bloco (§A2), sem decidir aqui:** o termo com o CNPJ da matriz (`D-DONO-0612-TERMO-RAZAO-CNPJ-MATRIZ`) e o CNPJ único de 02/11 × um pátio que configura a própria nota fiscal. O plano pergunta ao dono, com recomendação, se houver conflito.
- **Em espera:** um minuto depois, a `D-DONO-0612-POR-ENQUANTO-UMA-API` pôs o `B-PATIO-COMO-FILIAL` como ideia futura, sem plano agora.

## D-DONO-0612-POR-ENQUANTO-UMA-API (2026-12-05 ~22:08 SP) — por enquanto nada muda: uma API de pagamento para todos os pátios (VIGENTE)

- **Palavras do dono:** *"Por enquanto, vamos deixar assim mesmo, do jeito que está. Só uma API de pagamento para todos os pátios. Por enquanto, vamos ter só um cliente, só uma filial e vários pátios. E vamos terminar a migração, pelo amor de Deus."*
- **Agora:** nada muda no sistema; uma API de pagamento para todos os pátios; o cenário real é um cliente, uma filial e vários pátios.
- **Depois:** o `B-PATIO-COMO-FILIAL` fica como ideia futura, depois da migração, **sem plano agora**. Foco total em terminar a migração.

## D-DONO-0612-ESTEIRA (2026-12-06 ~07:10 SP) — a esteira do dia: qualquer casa faz qualquer papel, com teto de vagas

- **Palavras do dono:** *"o Alibaba também serve de modelo de topo e também pode fazer o plano e a crítica. o Dev pode ser um Claude ou o GPT. Junta dois modelos normais, o dev também modelos normais. A meta aqui é usar no máximo 2 tarefas suas, 2 tarefas A3 do Alibaba e uma do Codex [...] O Codex fica só fazendo uma cadeira por vez."* Aprovada com *"Pode seguir"*.
- **Regra:** qualquer casa faz qualquer papel. Plano e crítica no topo, de casas diferentes; dev e conferência no normal, de casas diferentes; junta de 2 normais. Uma prateleira de planos prontos alimenta os devs.
- **Capacidade do dia:** no máximo 2 tarefas Claude, 2 do Alibaba e 1 do Codex (uma cadeira por vez). **Leitura declarada:** é teto de vagas, que muda com o limite de cada casa; por isso fica fora do contrato, como as capacidades de 04/12.
- **Atualizada às ~15h** pela `D-DONO-0612-TOPO-SO-COM-RISCO`, no que dizia que plano e crítica são sempre de topo.

## D-DONO-0612-TOPO-SO-COM-RISCO (2026-12-06 ~15h SP) — o topo só entra com dinheiro, permissão ou "além do normal"; com o gatilho, só no plano e na crítica

- **Palavras do dono:** *"Modelos de topo só se mexer com dinheiro, com permissão, com coisas além do normal. Normalmente vamos usar os modelos normais."* Aprovou o plano do orquestrador com *"Q1 A e Q2 A"*.
- **Padrão:** modelo normal em todo papel (Opus 5.5, GPT-6 Sol, Qwen 3.8 Max, DeepSeek V4 Pro).
- **Gatilho do topo (Q1 = A):** (a) dinheiro; (b) permissão, autenticação ou isolamento entre organizações; (c) "além do normal" = perda de dado no banco, integração ou porta externa nova, ou decisão de desenho nova.
- **Com o gatilho (Q2 = A):** o topo faz **só o plano e a crítica**. Dev, verificação e junta ficam no normal.
- **Quem decide o gatilho:** o orquestrador, com 1 linha de motivo no mandato e no diário. A trava por caminho, fail-closed, sobe a fatia sozinha quando o PERMITIDO do plano toca `prisma/**`, autenticação, RBAC/permissões ou os módulos financeiros (financeiro, cobrança, faturamento, caixa). Na dúvida, sobe.
- **Leitura declarada, sobre a VOLTA:** o plano do conserto vai ao topo só se o defeito grave cair no gatilho; o dev do conserto fica no normal (a Q2 = A aplicada também ao conserto). O estudo da falha continua com 2 normais. Como a triagem rígida só devolve PR por defeito grave, na prática quase todo plano de conserto continua no topo.
- **Atualiza:** a `D-DONO-0512-TOPO-NO-PLANO-E-NA-CRITICA` (item 14 do §C7: topo em todo plano e toda crítica) e a parte "plano e dev do conserto no topo" da `D-DONO-0412-NORMAL-PRIMEIRO-TOPO-NA-VOLTA` (item 13(c)). O plano do topo continua trazendo a lista de testes, o checklist do dev e as instruções (item 14), e o plano normal também.
- **Por quê, medido pelo orquestrador** (fora do repositório): em 06/12 saíram 7 PRs até as 15h, cerca da metade dos outros dias.
- **No contrato:** item 15(a) do §C7.

## D-DONO-0612-RESPOSTAS-TARDE (2026-12-06 ~15:40 SP) — seis respostas do lote da tarde e o login na AWS

- **Palavras do dono:** *"Primeira pergunta, a recomendação. Segunda pergunta, o operador de pátio vê os itens cobrados no termo que eu imprimo? Sim, só o termo. Terceira pergunta. Outra recomendação. Na quarta, né, recomendação também. Quinta, recomendação. Sexta também na recomendação. E vamos fazer um login na AWS. Aceita tudo aí."*
- **P-F2c-1 = B:** igual ao velho enquanto cabe; quando não cabe, o resto da folha desce (2ª folha se preciso), todos os itens saem e a observação quebra em linhas.
- **P-F2c-2 = A:** o operador de pátio vê os itens cobrados e a observação **só no termo**; telas e consultas de encargos continuam fechadas para ele.
- **P-F2c-3 = A:** "Quant.Max." segue a sequência do PHP (compara depois da redução; na prática quase nunca aparece). A aplicação de P-F2c-2 e P-F2c-3 no servidor está na `D-B-LEG-IMPRESSOS-F2C-SRV-ITENS`, acima.
- **Q-15A-1 = A:** toda organização recebe os 4 modelos de vistoria de pátio ao ser criada ou ao ligar o módulo de pátio, por bloco próprio de provisionamento, repetível. Afinada às 20:59 pela `Q-PROV-1` (`D-DONO-0612-LOTE-21H`): só organização com o módulo de pátio.
- **P-07B-D4 = A:** "Todos" inclui as rejeitadas não arquivadas; as arquivadas só no filtro explícito (ajuste escrito da A4 / do contrato da 07a antes do código).
- **Q-CI-HEAP = sim:** autorizado mexer em `.github/workflows/ci.yml` só para dar mais memória ao Node no passo de build do backend (`NODE_OPTIONS=--max-old-space-size=4096`), por PR com revisão simples. **Leitura declarada (06/12 18:57 SP):** o estouro de memória medido acontece no passo "TypeScript check" (`npm run check`, que compila o backend sem emitir), e "passo de build do backend" foi lido como esse passo; o #777 põe a variável só nele. O dono pode desfazer numa linha.
- **Login na AWS:** o dono faz o login no perfil de ferramentas para a leitura em produção da `P-FISCAL-GRUPO-FUSO-DADO` (só leitura).

## D-DONO-0612-M13-06 (2026-12-06 19:24 SP) — o indicador de pendências financeiras do M13-06

- **Palavras do dono:** *"Q-M13-06-2: são financiamento/gravame ou débitos em aberto; Q-M13-06-1: recomendacao"*.
- **Q-M13-06-1 = recomendação:** a restrição conta se estava **ativa no fim do período**, e o processo compõe o denominador se **entrou** no período.
- **Q-M13-06-2:** "Pendências Financeiras" = financiamento/gravame **ou** débitos em aberto. **Leitura declarada:** o indicador conta o processo que tem restrição de financiamento/gravame (`FINANCING`) ou débito em aberto (união, sem contar o processo duas vezes). Se o dono quis outra coisa, corrige-se numa linha.

## D-DONO-0612-CRONOGRAMA-EXTRAS (2026-12-06 19:28 SP) — impressos e PROV entram no cronograma da migração

- **Pergunta:** os impressos e o PROV estavam fora dos 164 blocos do cronograma; como contam? **Resposta do dono:** *"Incluir os dois (Recomendado)"*.
- **Efeito:** entram 3 blocos: `B-LEG-IMP-F2` (F2a, F2b, F2c-srv, F2c-web; 61–100 h), `B-LEG-IMP-CONF` (F1, F3 a F9; 48–80 h) e `B-LEG-PRV-01` (9–11 h). Total: 167 blocos, 4.905 h.
- **Leitura declarada:** as horas de F2a, F2b e da CONF são estimativa do orquestrador (os planos não as trazem); F2c (37–60 h) e PROV (9–11 h) vêm dos planos. Fatia mergeada conta peso cheio; fatia com PR aberto, metade. O cronograma vive fora do repositório.

## D-DONO-0612-ESTEIRA-PREVOO (2026-12-06 19:53 SP) — a esteira com pré-voo (M1 a M8), em produção desde ~20:10

- **Palavras do dono:** *"Sim, aprovo. Eu quero que você pause o que está fazendo e coloque isso em prática agora. Faça todas as modificações e retome o desenvolvimento."* Aprovou as quatro perguntas da proposta de orquestração de 06/12: **Q-ORQ-1** (as 8 mudanças M1 a M8), **Q-ORQ-2** (prova de integração por script verde = voto da junta vale no head integrado), **Q-ORQ-3** (registro fora do PR de produto, em 1 PR de registro diário) e **Q-ORQ-4** (lote de perguntas às 10h, 14h, 18h e 21h).
- **As regras** (texto completo no item 15(b) do §C7):
  - **M1 pré-voo do plano:** nenhum dev é lançado sem o pré-voo do plano VERDE contra a `origin/main` do momento; o mandato cita a linha do pré-voo (hora e veredito); falta que cabe na M2 vira emenda mecânica; o dev continua obrigado a parar na divergência que o pré-voo não pegar.
  - **M2 emenda mecânica, sem ciclo de crítica,** só na lista fechada: (a) aplica regra já escrita no contrato ou guarda do repositório; (b) corrige número, caminho, nome de job ou de arquivo; (c) acrescenta ao PERMITIDO um arquivo que uma guarda do repositório exige. Regra de negócio, contrato, permissão ou dinheiro vão ao ciclo normal; na dúvida, ciclo normal.
  - **M3 registro fora do PR de produto:** o PR de bloco não toca `agent-orchestration/controle/**`, `agent-orchestration/docs/status-geral.md` nem `docs/revisoes/**`; fica no PR o censo gerado que o bloco muda e o `API_CONTRACTS.md` quando o bloco muda contrato. O registro do dia vai em 1 PR de registro diário, aberto antes da parada, com revisão simples (este PR é o de 06/12).
  - **M4 prova de integração:** quando um PR já julgado recebe a `main`, a ferramenta de prova de integração roda; VERDE e CI verde no head novo = os votos da junta valem para o head novo, inclusive voto `**` (Q-ORQ-2); VERMELHO = conferente de outra casa e revalidação, como antes. A ferramenta só vale depois dos casos-controle registrados no cabeçalho dela.
  - **M5 radar de merge e CI** (a cada 15 min): PRONTO = CI verde e mergeável, e o orquestrador confere votos e ata e faz o merge; CI velho = o radar fecha e reabre o PR uma vez por head; o radar não faz merge nem escreve em ramo.
  - **M6 proporção e prateleira:** pelo menos metade das vagas vivas em dev; prateleira de 6 planos com pré-voo VERDE.
  - **M7 mapa de capacidade:** vagas, crédito e substituto por casa e por papel; na queda de uma casa, relança do mesmo mandato no substituto (retomada P3) em até 15 min.
  - **M8 perguntas ao dono em lote,** às 10h, 14h, 18h e 21h SP, ou quando o dono pedir; cada pergunta leva a recomendação, o bloco que ela segura e o que segue sem ela; pergunta aberta continua parada.
- **Leitura declarada:** "pause" = parar os lançamentos novos enquanto se implanta; os agentes vivos seguiram, para não perder trabalho em voo. As ferramentas (pré-voo, prova de integração, radar, mapa de capacidade, lote de perguntas) vivem fora do repositório.
- **Placar, a julgar 2 dias depois:** horas do plano por dia ≥ 250; merges por dia ≥ 20; devs parados por plano velho ≤ 1; dev entre as conclusões ≥ 40%; tarefas de agente por merge ~3; voltas pós-código por dev ≤ 0,15 (se estourar, desfaz M2 e M4 e fica com as ferramentas).
- **No contrato:** item 15(b) do §C7. Até o merge deste PR valeu a decisão do dono (fonte 1, §A1).

## D-DONO-0612-LOTE-21H (2026-12-06 20:59 SP) — o lote de perguntas das 21h (M8), respondido pelo seletor

- **Q-PROV-1 = A:** só organização com o módulo de pátio recebe os 4 modelos de vistoria de pátio, ao nascer com o módulo ou quando ele é ligado. É o que o #778 entrega. Afina a `Q-15A-1` da `D-DONO-0612-RESPOSTAS-TARDE`.
- **P-07A-STATUS-RASCUNHO = A:** `DRAFT` e `UNKNOWN` aparecem em Documentos/Todos e contam como "Em Processamento" na lista, no indicador e no filtro. O T-04f e o rótulo da 07a/07b seguem essa resposta.

## D-DONO-0612-ESPERA-CI (2026-12-06 ~22:05 SP) — quem empurra commit só encerra com o CI concluído e o TAP lido

- **Pergunta do orquestrador** (depois da medição da esteira): o dev passa a só encerrar depois de ler o CI? **Resposta do dono:** *"aplicar a correção do mandato"*.
- **Regra:** quem empurra commit só grava a conclusão depois que **todos os jobs do CI do último push concluírem** e o **TAP de cada um for lido**. PARCIAL só por limite, PAUSA, divergência do plano ou pergunta do dono; **nunca** por "CI em andamento".
- **Onde se aplica:** no gerador de mandatos de dev e nas lições de todo braço externo (fora do repositório); mandato escrito à mão repete a regra.
- **Por quê, medido pelo orquestrador:** 6 de 14 conclusões PARCIAL entre 20:00 e 22:00 de 06/12, quase todas "CI pendente".
- **No contrato:** item 15(c) do §C7.

## D-DONO-0612-M14-LOTE1 (2026-12-06 ~22:31 SP) — importador do legado: 12 das 26 perguntas, todas na recomendação

- **Pedido do dono:** *"Faça minhas perguntas do importador. Monta o lote com as 12 perguntas."* Perguntadas pelo seletor; as 12 respondidas, todas na recomendação. O texto das opções vive no lote de decisões do M14, fora do repositório.
- **§1 veículo aberto na virada = C:** união; os concordantes ficam abertos e os divergentes vão para a área de espera, para o gestor.
- **§2 linhas de teste em produção (2 + 1.796) = B:** preservadas como teste, visíveis no arquivo, fora de todos os totais.
- **§3 datas impossíveis e 118 abertos sem entrada = B:** data de negócio vazia, original preservado, pendência.
- **§4 16.651 encerrados sem saída = B:** seguem encerrados, com a saída desconhecida marcada e pendência.
- **§5 82.095 acessos = B:** ficam no arquivo, na aba "Acessos do sistema antigo"; não viram auditoria do ERP.
- **§6 dicionários = A:** a versão faz parte da identidade da tradução.
- **§7 código inativo = A:** traduz histórico, nunca é escolhível em trabalho novo.
- **§8 identidade do lote = A:** organização + hash do retrato + escopo + versões de transformadores e dicionários.
- **§9 chaves antigas = A:** exata como veio + auxiliar normalizada só para busca.
- **§10 mídia faltando na virada = B:** segue com referência "indisponível", pedido formal e prazo; só bloqueia o indispensável. A data-limite antes do ensaio 2 continua aberta.
- **§11 chave de nuvem exposta = A:** o responsável técnico do sistema velho troca ou desativa a chave antes do ensaio 1, com confirmação escrita.
- **§14 pendências que impedem a virada = B:** bloqueiam dinheiro não explicado, fiscal e mídia indispensável; o resto segue com aceite escrito, responsável e prazo.
- **Continuam ABERTAS** (lote 2): §12, §13 e §15 a §26 — 14 perguntas, na `P-M14-LOTE2-PERGUNTAS-ABERTAS` (`pendencias.md`).

## D-MAPA-100-AWS (2026-12-03/04) — caminho operacional de mapa 100% AWS (Amazon Location, sa-east-1); regra de ouro da KB superada

- **Decisão do dono A–D (03/12/2026, ~14:20 SP — palavras do dono:** *"O plano do mapa. Sim. B. Ok. C. Estou de acordo. E D. Começa amanhã."***):** **A** = junta de **3 unânime** para o plano do mapa (no lugar da de 5 do contrato §C7.1, por decisão do dono); **B** = teste real na AWS com teto de gasto, **apagando tudo no fim**; **C** = pesquisa no pesquisador Claude, cadeiras Codex/Claude/DeepSeek, plano do bloco no topo depois da junta; **D** = começa já (04/12), com força total, antes das tarefas novas da migração.
- **Decisão do dono P1–P10 (04/12/2026, ~06:25 SP — respostas ao §7 do estudo `estudo-mapa-aws-0312`, fora do repo):** **P1** região São Paulo (`sa-east-1`); **P2** recolorir o estilo da AWS nas cores Pátio Sul JÁ (uma aparência só; 1º passo = conferir nos termos se recolorir é permitido — se NÃO for, PARA e volta ao dono); **P3** guincho roteia **como carro**, rótulo "tempo estimado para carro, com trânsito" (revisar se a AWS ligar caminhão no Brasil); **P4** Nominatim: **remover**; **P5** ViaCEP e o botão "Ir para a coleta" **ficam por agora** (exceções declaradas; o teste mede o CEP pela AWS); **P6** chave do servidor agora, **sem pacote novo**; papel IAM quando o servidor estiver na AWS (com junta de dependência); **P7** privacidade **aceita**, aviso atualizado citando a AWS e fornecedores; **P8** tetos aprovados — teste com teto e limite de chamadas; produção com teto mensal por pátio médio, alarmes em 50% e 80%, corte automático para "linha reta" no teto diário (**valores numéricos só fora do repo**, no cofre); **P9** **TUDO JUNTO** no primeiro pacote (mapa base, rota de rua, tempo com trânsito, geocodificação, pedágio e autocomplete; se a estimativa com pedágio passar do teto, avisar o dono antes de ligar); **P10** junta de **3 unânime em todos os blocos do mapa**; dependência nova, se houver, segue 5.
- **Registro de conflito §A2 (sem consolidação silenciosa):** a regra de ouro de `docs/maps/kb-mapas.md` ("MapLibre GL + OpenFreeMap como base de exibição web; Google Maps Platform entra onde agrega; trocar de provedor geo exige PD + junta de 5 unânime") **contradiz** a decisão do dono de 03/12–04/12 ("tudo pela AWS"). **Vale o dono** (fonte 1, §A1): a regra de ouro foi reescrita no bloco B-MAPA-AWS-00, as seções Google da KB foram marcadas "histórico — fora de uso" (preservadas, não apagadas) e a decisão registrada em PD-008 (`docs/omega-pd.md`). A junta de 5 para trocar de provedor, prevista na regra antiga, foi substituída pela de 3 unânime por decisão explícita do dono (P10) — 5 segue valendo para dependência/pacote novo.
- **Registro público:** PD-008 em `docs/omega-pd.md` (fontes oficiais AWS datadas de 2026-12-04; sem preço — repo público). **Guarda:** G-SEM-PRECO em `tests/b-mapa-aws-terceiros-guard.test.ts`. **Plano:** `plano-B-MAPA-AWS.md` (fatias F1–F8 + Fatia 0 fora do repo). Preços, tetos e estimativas vivem só fora do repositório (estudo + cofre).

## D-DONO-0712-GRAVES-E-MAPA — parte mapa (2026-12-07, ~19:10 SP) — respostas do dono às perguntas P-MAPA-1..4 do plano do mapa (todas = A)

- **P-MAPA-1 = A:** pedágio **só na rota escolhida** — a do guincho já alocado (Mapa Operacional) e a da aba Mapa da OS; os 3 candidatos e os recálculos de 5 min seguem sem pedágio.
- **P-MAPA-2 = A:** o aviso novo (posição enviada à AWS, possível processamento fora do Brasil) **exige novo aceite** do guincheiro — a versão do aceite sobe e o app pede o toque uma vez.
- **P-MAPA-3 = A:** teto **por organização**, com valor = teto por pátio × número de pátios ativos (o orquestrador ajusta no cofre quando um pátio entra ou sai).
- **P-MAPA-4 = A:** o navegador recebe uma chave **SÓ de mapa** (só desenhar o mapa), restrita ao domínio do ERP, com validade e alarme; a chave que gasta (rota, pedágio, endereço, autocomplete) fica **só no servidor**.
- **Efeito:** os trechos `ESPERA P-MAPA-n` do plano `plano-B-MAPA-AWS.md` estão **liberados**. Decisão respondida é limite: não reabrir pergunta respondida nem tratar trecho liberado como em espera. Registrado também em `pendencias.md` (fechamento das 4).

## Registro de 07/12 — B-REG-0712: as decisões do dono de 07/12 e três de 05/12 que faltavam (redator: o orquestrador, Claude Opus 5.5, nível normal, declarado)

> Fonte das palavras do dono: o registro de decisões do estudo da migração, fora do repositório (`decisoes-dono.md`, pasta do estudo). As palavras vão literais, entre aspas, com os erros de ditado por voz. O que é leitura do orquestrador está marcado como "leitura declarada" (§A6). Este PR NÃO mexe no contrato (`CLAUDE.md`/`AGENTS.md`): as regras de orquestração de 07/12 entram no §C7 num bloco de governança seguinte, e até lá valem por estas entradas. **Repositório público:** ficam fora daqui chaves e nomes de variável de chave, valores em dinheiro de conta, endereços de página e nomes de pessoa.

## D-DONO-0512-F2-PERGUNTAS-NA-RECOMENDACAO (2026-12-05 ~22:43 SP) — as 3 perguntas do plano da F2 dos impressos, na recomendação

- **Palavras do dono:** *"nais recomendações."* (= "nas recomendações").
- **P-F2-1 = A:** o título "…APREENDIDO PELA POLÍCIA RODOVIÁRIA FEDERAL" vem de um campo "modelo do termo" no cadastro da filial (e do pátio sem filial), preenchido na migração a partir da empresa do velho; bloco próprio com migração aditiva.
- **P-F2-2:** substituída dois minutos depois pela entrada abaixo.
- Registrada agora porque a revisão do #782 (A1-01) achou as três decisões de 05/12 à noite sem registro no repositório.

## D-DONO-0512-LOGO-TODOS-VEEM (2026-12-05 ~22:45 SP) — o logotipo, todo mundo da organização vê

- **Palavras do dono:** *"Logotipo para quem não vê filiais: Claude, deixa de arrudeio, é só um cliente e vários patos do mesmo cliente, o logotipo todo mundo vai poder ver"*.
- **Efeito:** sem bloco próprio de permissão para o logo; todo usuário da organização vê o logotipo nos impressos, mesmo sem ler filiais. O recorte por organização continua (já citada em `frontend/src/modules/registry/branches/useIssuingBranch.ts:13`).

## D-DONO-0512-ESTUDO-752-POR-2-NORMAIS (2026-12-05 ~23:27 SP) — o estudo da falha do #752 revisto por 2 normais de casas diferentes antes do conserto

- **Palavras do dono:** *"Sim, pode fazer."* (sobre a proposta do orquestrador).
- **Efeito:** na retomada, antes do dev do conserto do #752, dois revisores de nível normal, de casas diferentes, revisam o estudo e a tabela de achados da Emenda 2 do plano B-LEG-M02-15; o plano do conserto segue do topo. O #752 foi mergeado em 07/12.

## D-DONO-0712-M14-LOTE2 (2026-12-07 ~10:50 SP) — importador do legado: as 14 perguntas restantes do M14

- **Pedido do dono:** *"Pode mandar as perguntas do seletor, da migração, do importador."* Respondidas pelo seletor.
- §12 registro antigo volta a trabalho = **B** (outro administrador da organização aprova, sem autoaprovação; processo novo ligado ao histórico; efeitos na data aprovada, sem retroativo automático) · §13 retenção = **B** (prazo por classe, com fonte legal ou contratual, ordem registrada e manifesto de eliminação) · §15 portal público = **A** (não mostrar o arquivo antigo na virada) · §16 ensaio 1 = **B** (roda com cenários provisórios; ensaio 2 só com tudo decidido) · §17 go/no-go = **B** (um responsável por área; o administrador do grupo consolida; aceite escrito, datado e auditado) · §18 bloqueio de escrita no velho = **A** · §19 ambiente dos ensaios = **A** (descartável dedicado; capacidade do piloto + 50% acima do pico) · §20 autorização da abertura = **A** (o PR valida o mecanismo; a junta de virada decide abrir) · §21 alçada do rollback = **A** · §22 rollback pós-abertura sem ensaio = **B** (não abrir até o ensaio pós-abertura passar) · §23 reabrir o velho = **A** · §24 credencial antiga do gateway = **A** · §26 primeira semana = **A**.
- §25 área temporária pós-migração = **B — guardar indefinidamente** (o dono NÃO seguiu a recomendação A). **Leitura declarada:** as cópias de preparação e de mídia não são eliminadas; o bloco que tratava a eliminação (M14-12/13) passa a guardar e proteger.
- Com isto as 26 perguntas do M14 estão respondidas; fecha a `P-M14-LOTE2-PERGUNTAS-ABERTAS`.

## D-DONO-0712-M14-MIDIA-PRAZO (2026-12-07 ~11:00 SP) — data-limite da mídia antiga

- **Palavras do dono:** *"A data limite para a mídia antiga chegar vai ser daqui a 15 dias."*
- **Data-limite: 22/12/2026.** **Leitura declarada:** dias corridos; a mídia que não chegar segue o §10 = B (referência preservada como "indisponível", com pedido formal); o ensaio 2 não começa antes dessa data.

## D-DONO-0712-TOKEN-PLAN-6-FABLE-ULTIMO-CASO (2026-12-07 ~15:10 SP) — mais 6 tarefas simultâneas na segunda chave do provedor de IA; o orquestrador só orquestra; topo da casa Claude só em último caso

- **Palavras do dono:** *"Mais 6 tarefas simultâneas com essa chave. Você fica só na orquestração e no máximo fazer um plano com o Fable quando a demanda que a gente ficar fazendo, ficar indo e voltando, aí você já entra, já faz um plano e já manda todo mundo trabalhar, beleza? [...] O plano é em último caso, é porque eu não quero que os planos sejam derrubados."*
- **Efeito:** a segunda chave ganha 6 vagas (Qwen 3.8 Max, DeepSeek V4 Pro 0813 e Qwen 4 Max só no extremo); o Claude fica só na orquestração; o Fable entra só para o plano de bloco que vai e volta de correção.

## D-DONO-0712-ALI6-8-CADEIRAS (2026-12-07 ~16:58 SP) — a segunda chave sobe para 8 vagas

- **Palavras do dono:** *"Pode aumentar mais 2 cadeiras no ali API 6. Ficar com 8 cadeiras trabalhando igual o ali API 5. Aumenta."*

## D-DONO-0712-CLAUDE-2-CADEIRAS-1H (2026-12-07 ~17:28 SP) — até 2 agentes Claude por uma hora

- **Palavras do dono:** *"Coloque até 2 cadeiras na próxima hora suas. Claude, rodando exclusivamente no Opus .5.5 alto."*
- **Uso, leitura declarada:** maquetes (design só no Claude) que travavam devs: a do estoque em custódia (M13-03 F2) saiu às ~17:10 SP; e o plano do mapa na AWS.

## D-DONO-0712-CHECKLIST-DO-DEV (2026-12-07 ~17:30 SP) — todo plano traz o checklist do dev; sem checklist feito, a entrega não está concluída

- **Palavras do dono:** *"está sendo feito um checklist do planejador para o dev com tudo que deve conter, umas dicas de como fazer função, a tabela de testes obrigatório, o trabalho só está concluído com o checklist feito"*; *"No plano original já tem que constar o checklist. E o checklist também tem dicas de função, o que deve ser feito, como deve ser feito e como o planejador pensou em fazer isso ou aquilo. Tem que ser bem detalhado para fazer com que o dev não fuja do script."*; *"Pode fazer o que você propôs."*
- **Regra:** o plano original traz a seção "Checklist do dev" com C1 premissas, C2 arquivo-modelo e funções a reusar, C3 como o planejador pensou (o quê, como, por quê, armadilhas), C4 tabela de testes obrigatórios (ID, nome, arquivo, o que prova, vermelho-controle, job), C5 mutações, C6 censos, C7 bateria e leitura do CI, C8 tabela de entrega, C9 quando parar. Plano antigo que volta a andar ganha o checklist por emenda antes do dev.
- **Travas do orquestrador (fora do repositório):** o pré-voo do plano recusa plano sem a seção; a trava de conclusão confere a tabela de entrega do dev contra C4/C5 e o CI do PR; sem trava verde a entrega é PARCIAL e não vai a conferência nem a junta.

## D-DONO-0712-GRAVES-E-MAPA (2026-12-07 ~19:10 SP) — as pendências GRAVES logo depois de fechar os PRs; as 4 perguntas do mapa

- **Graves:** *"Já, após fechar os PRs"* — cada braço livre pega uma das pendências graves da lista pós-migração, com plano no molde novo; médias e leves ficam para depois da migração.
- **Mapa, P-MAPA-1 a 4 = A:** pedágio só na rota escolhida (candidatos e recálculos sem pedágio); novo aceite (o app mostra o aviso uma vez); teto por organização = teto por pátio × pátios ativos; o navegador recebe chave só de mapa, restrita ao domínio, com validade e alarme, e a chave que gasta fica só no servidor.

## D-DONO-0712-LOTE-18H (2026-12-07 ~19:55 SP) — 13 perguntas na recomendação (A)

- **Pedido do dono:** *"Faça todas as perguntas para mim agora, as perguntas de 18 horas e o plano da AWS agora para me responder"*. Respostas pelo seletor, todas A:
- P-EM749 (M06-02): saldo projetado só para quem pode projetar encargos; para os demais o campo some, sem travar lista nem inclusão · P-C747-01 (M13-03): estoque com saldo só para administrador, gestor, financeiro e auditor · Q-M13-02-1 a 5: filtro "Transferido de Convênio Anterior" depois, com o importador; máscara de dado pessoal na tela e no arquivo; sem valor; conjunto da fila "Em pátio"; o financeiro não recebe as chaves de tela · P-06-1/2: trava do transportador terceiro também na saída para reparo; data informada passada e hoje, recusa futura · Q-M09-04-01 a 03: o despachante atribui nos dois modos; 1 a 20 veículos, uma OS e um reboque; só o pátio/console cancela.

## D-DONO-0712-PODE-TESTE-AWS-MAPA (2026-12-07 ~20:25 SP) — teste do mapa na conta AWS

- **Palavras do dono:** *"Pode testar na AWS."*
- **Efeito:** autoriza só a Fatia 0 do B-MAPA-AWS (teste com orçamento e alarmes, chaves de validade curta, teto duro de chamadas, limpeza no fim e conferência de custo no dia seguinte). Produção continua dependendo de junta de 3, unânime.

## D-DONO-0712-TOPO-NO-1o-RETORNO (2026-12-07 ~20:26 SP) — retornou, o topo estuda já no primeiro retorno

- **Palavras do dono:** *"pode adotar a regra de topo para entrar no segundo retorno. No segundo retorno não. Retornou, já entra o topo para fazer um plano e ver o que aconteceu. Beleza? A gente não pode deixar isso ficar acontecendo não."*
- **Regra:** todo PR que retorna (VOLTA de junta, verificação ou conferência; dev PARCIAL; CI vermelho depois de "pronto") passa, antes do conserto, por estudo e plano do topo de outra casa: o que aconteceu, causa, gravidade, conserto com teste vermelho, como evitar. Quem estuda não conserta. Conflito com a main por a main ter andado não é retorno.

## D-DONO-0712-FORCA-TOTAL-1H (2026-12-07 ~22:20 SP) — uma hora de força total nas duas chaves

- **Palavras do dono:** *"Claude, força total na API agora, nas duas. 1 hora de força total. Enquanto tiver espaço no computador, pode lançar agente com demandas."*
- **Leitura declarada:** até ~23:20 SP o teto de 8 por chave cedeu ao limite da máquina; depois voltou a 8, com recarga só abaixo de 8.

## D-DONO-0712-PADRAO00-Q123-A (2026-12-07 ~23:27 SP) — B-PADRAO-00 na recomendação

- **Palavras do dono:** *"Claude pode ir na recomendação das 3 perguntas do dev."*
- Q1 = A (os tokens antigos de layout ficam; remoção em bloco próprio de tokens e shell) · Q2 = A (login, troca de senha, seleção de contexto e dashboard ficam na lista congelada, com as exceções documentadas) · Q3 = A (agora só o documento do padrão e a catraca; a citação no contrato e nas skills vai num bloco de governança seguinte).

## D-DONO-0712-2FA-HIERARQUIA-A (2026-12-07 ~23:30 SP) — régua de hierarquia na redefinição do 2º fator

- **Palavras do dono:** *"Recomendação também."*
- **Regra (B-GRAVE-M11-2FA-RESET, Q1 = A):** quem tem `users.manage` por concessão individual só redefine o 2º fator de alvo com papel MENOR que o seu (403 `target_not_manageable` quando o papel mais alto do alvo é maior ou igual ao do ator); exceção: `tenant_admin` e papel de plataforma.

## D-DONO-0812-FECHA-3-E-DESLIGA (2026-12-08 ~00:07 SP) — pausa de fim de dia

- **Palavras do dono:** *"vamos pausar todos os braços exceto o que os que estão mexendo nos PRs 790, 787, 778. Vamos colocar mais alta prioridade para fechar eles. Fechando eles, proceder o desligamento do computador, salvando tudo, fazendo seu checklist e desligando o computador, ok?"*
- **Efeito:** os demais braços pausados com nota no diário; o computador desliga, com a autorização do dono, depois que os 3 PRs fecharem e o checklist da parada estiver feito.

## D-DONO-0812-PLANO-E-CRITICA-SEMPRE-NO-TOPO (2026-12-08 ~02:20 SP) — plano e crítica sempre no topo

- **Palavras do dono:** *"Plano e crítica, modelo de topo com checklists e recomendações de função e tudo mais para ajudar o dev, beleza?"*
- **Regra:** vale da retomada de 08/12. Todo plano de bloco e toda crítica de plano rodam no topo, com ou sem gatilho (supera o item 15(a) só nisso). O plano traz o `## Checklist do dev` (C1 a C9) e `## Recomendações ao dev`. Dev, verificação e junta seguem no nível normal. Contrato: §C7 item 16(a).

## D-DONO-0812-KIMI-VERIFICA-PLANO (2026-12-08 ~15:10 e ~16:25 SP) — verificação do plano pelo Kimi, antes do dev

- **Palavras do dono (15:10):** *"usar esses dois modelos para fazer uma verificação depois do plano, antes de entrar o dev. Somente o melhor em codificação. Se os dois forem bons, os dois entram."*
- **Resultado da tarefa-teste #497:** Kimi K3.1 (Bedrock) achou 6 dos 8 problemas do gabarito, sem afirmação falsa, e foi aprovado. Devstral 2 achou 0 de 8, com afirmações falsas, e foi reprovado.
- **Palavras do dono (16:25), depois do resultado:** *"Então vamos usar só o kimi para verificar o plano antes do dev, ele pode dar dicas ao planejador e sugerir melhorias"*
- **Regra:** só o Kimi verifica o plano, e só lendo. O parecer tem achados (com comando e saída, reexecutados pelo orquestrador antes de valer) e sugestões ao planejador (não seguram o bloco). Achado GRAVE conferido devolve o plano; MÉDIA e BAIXA viram ajuste ou pendência. Verificador sem parecer em 40 min: segue-se sem ele e registra-se (P6). Contrato: §C7 item 16(c).

## D-DONO-0812-FLUXO-DO-PLANO (2026-12-08 ~16:30 SP) — a ordem do plano até o dev

- **Palavras do dono:** *"Vamos fazer assim, o planejador planeja, passa para o Kimi, ele avalia, volta de novo para o planejador faz o planejamento novamente e passa pelo crítico e depois passa pelo Kimi, beleza?"* E, em seguida, *"Quero que já entre em produção essa jogada aí."*
- **Regra:** plano no topo → Kimi (1ª passada) → o mesmo planejador refaz, aceitando ou recusando cada achado e sugestão com motivo → crítica de topo de outra casa → Kimi (2ª passada, sobre a versão final) → dev. Crítica que devolve volta ao planejador e o fluxo retoma na crítica. Contrato: §C7 item 16(b), espelhado no `AGENTS.md`.
