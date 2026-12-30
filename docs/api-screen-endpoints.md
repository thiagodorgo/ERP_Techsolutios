# API x Telas

> SUPERADO por `D-COBRANCA-ASSINATURA-FRANQUIA` (2026-10-30): preço passa a ser assinatura e franquia; o texto histórico de markup cloud abaixo fica preservado apenas para rastreabilidade.

Este documento mapeia telas Web/Mobile para endpoints do backend. O prefixo implementado nesta rodada e `/api/v1`.

## Autenticacao

### W01 · Login e selecao de contexto

Objetivo: autenticar usuario, criar sessao local tenant-scoped, renovar access token quando necessario e encerrar sessao.

Endpoints implementados:

```http
POST /auth/login
POST /auth/refresh
POST /auth/logout
```

Regras:

- `POST /auth/login` recebe `tenantId`, `email` e `password`, retorna access token, refresh token, expiracoes, usuario, tenant, roles e `sessionId`;
- refresh token e persistido somente como hash em `auth_sessions`;
- `POST /auth/refresh` recebe `refreshToken`, valida sessao ativa, rotaciona refresh token e retorna novo access token;
- `POST /auth/logout` revoga a sessao de refresh de forma idempotente;
- o frontend deve tentar refresh uma unica vez em `401` de rota protegida e nao deve tentar refresh nos endpoints `/auth/login`, `/auth/refresh` ou `/auth/logout`;
- logout deve limpar sessao local mesmo se a revogacao backend falhar ou a sessao ja estiver revogada.

## Navegacao

### Sidebar/AppShell dinamicos

Objetivo: renderizar menu por usuario autenticado, boundary, tenant, permissoes, modulos habilitados, status de tela, rotas frontend, icones e grupos.

Endpoint implementado:

```http
GET /navigation/menu
```

Filtros opcionais:

```http
GET /navigation/menu?scope=platform
GET /navigation/menu?scope=tenant
GET /navigation/menu?scope=operations
GET /navigation/menu?scope=logistics
GET /navigation/menu?scope=finance
```

Regras:

- Platform Admin recebe apenas itens Platform quando filtra `scope=platform`;
- tenant comum nao recebe itens Platform;
- itens tenant/operacionais exigem permissao RBAC e modulo habilitado quando definido;
- `relatedEndpoints` e `status` documentam rastreabilidade da tela;
- autorizacao real continua nos endpoints de dominio.
- frontend implementado consome esta rota via `useNavigationMenu`;
- fallback local permanece apenas para mock/transicao e falha segura da API.

## tenant_checklist

Feature configuravel por tenant. A plataforma fornece componentes permitidos; o tenant cria e publica checklists combinando esses componentes.

### W02A · Administrador — Checklists

Objetivo: listar, criar, editar, ativar/inativar, configurar componentes e publicar checklists do tenant.

Permissoes:

- `tenant_checklists:read`
- `tenant_checklists:create`
- `tenant_checklists:update`
- `tenant_checklists:publish`

Endpoints implementados:

```http
GET    /tenant/checklists
POST   /tenant/checklists
GET    /tenant/checklists/:checklistId
PATCH  /tenant/checklists/:checklistId
DELETE /tenant/checklists/:checklistId
GET    /tenant/checklist-components
GET    /tenant/checklists/templates
POST   /tenant/checklists/:checklistId/publish
```

Regras:

- `tenant_id` deve vir do contexto autenticado.
- O body nao deve ser fonte confiavel de `tenant_id`.
- Checklist deve ter tipo `towing_collection`, `towing_delivery`, `technical_evidence` ou `custom`.
- Componentes oficiais do handoff Figma: `vehicle_selector`, `damage_map`, `photo_upload`, `observation`, `comparison`, `acknowledgement` e `before_after`.
- O tenant configura obrigatoriedade de fotos, observacoes, marcadores e ciencia.
- Publicacao deve versionar o schema consumido por Web/Mobile.
- Estados de checklist: rascunho, publicado e inativo.

## Mobile Checklists

M10, M11 e M12 devem renderizar schema retornado pela API, evitando hardcode de campos no cliente.

Permissoes:

- `checklist_runs:read`
- `checklist_runs:create`
- `checklist_runs:update`
- `checklist_runs:complete`
- `checklist_runs:acknowledge`

Endpoints implementados:

```http
GET    /mobile/checklists/available
GET    /mobile/checklists/:checklistId/render
POST   /mobile/checklist-runs
PATCH  /mobile/checklist-runs/:runId
POST   /mobile/checklist-runs/:runId/attachments
POST   /mobile/checklist-runs/:runId/markers
POST   /mobile/checklist-runs/:runId/complete
GET    /mobile/checklist-runs/:runId/comparison
POST   /mobile/checklist-runs/:runId/divergence
POST   /mobile/checklist-runs/:runId/acknowledgement
```

### M10 · Checklist de coleta

Tipo: `towing_collection`.

Uso: guincho/reboque, coleta, selecao de tipo de veiculo, imagem dinamica por tipo de veiculo, marcacao de avarias e fotos obrigatorias conforme template.

### M11 · Checklist de entrega

Tipo: `towing_delivery`.

Uso: guincho/reboque, entrega, nova vistoria e comparacao com a coleta.

Regra de divergencia:

- se a comparacao com M10 detectar divergencia, exigir foto e observacao obrigatoria;
- exigir ciencia de responsabilidade antes da conclusao quando configurado.
- estados possiveis: execucao em andamento, execucao concluida, execucao com divergencia e execucao pendente de ciencia.

### M12 · Evidencia tecnica antes/depois

Tipo: `technical_evidence`.

Uso: reparo, manutencao, construcao ou servico tecnico, com foto antes, foto depois e observacoes conforme template.

M12 nao pertence ao escopo de guincho/reboque e nao deve reutilizar a semantica de coleta/entrega.

## Operacao em Campo

### Work Orders UI

Objetivo: expor a UI web de Ordens de Servico para criar, listar, detalhar, atribuir operador, mudar status e consultar timeline.

Status desta branch: UI web implementada para `/work-orders`, `/work-orders/new` e `/work-orders/:workOrderId`; despacho avancado, roteirizacao, comissao, pagamento, app Flutter, Google Maps real, evidencias especificas de OS e estoque ficam fora do escopo.

Endpoints:

```http
GET   /work-orders
POST  /work-orders
GET   /work-orders/:workOrderId
PATCH /work-orders/:workOrderId
PATCH /work-orders/:workOrderId/status
POST  /work-orders/:workOrderId/assign
GET   /work-orders/:workOrderId/timeline
```

Permissoes:

- `GET /work-orders`: `work_orders:read`
- `POST /work-orders`: `work_orders:create`
- `PATCH /work-orders/:workOrderId`: `work_orders:update`
- `PATCH /work-orders/:workOrderId/status`: `work_orders:status`
- `POST /work-orders/:workOrderId/assign`: `work_orders:assign`
- `GET /work-orders/:workOrderId/timeline`: `work_orders:read`

Relações com o Mapa Operacional:

- `checklist_id` prepara vinculo com checklist operacional;
- coordenadas/endereco/operador alimentam o vinculo com Mapa Operacional;
- `/operations/map` pode correlacionar a OS atual/atribuida ao operador usando `GET /work-orders` quando o usuario tambem possui `work_orders:read`;
- `/operations/map` pode correlacionar despacho ativo usando `GET /operations/dispatches` quando o usuario tambem possui `field_dispatch:read` e navegar para `/operations/dispatches?workOrderId=...&operatorUserId=...`;
- assignments preparam despacho e comissoes futuras, sem calculo financeiro nesta branch.

### Despachos Operacionais

Objetivo: despachar uma OS para um operador de campo, manter status/timeline/auditoria inicial e expor a primeira UI web de acompanhamento.

Status desta branch: backend foundation existente e tela web inicial `/operations/dispatches` implementada. Google Maps real, roteirizacao, algoritmo de otimizacao, WebSocket e app Flutter ficam fora do escopo.

Endpoints implementados:

```http
GET   /operations/dispatches
POST  /operations/dispatches
GET   /operations/dispatches/:dispatchId
PATCH /operations/dispatches/:dispatchId/status
PATCH /operations/dispatches/:dispatchId/reassign
```

Permissoes:

- `GET /operations/dispatches`: `field_dispatch:read`
- `POST /operations/dispatches`: `field_dispatch:create`
- `GET /operations/dispatches/:dispatchId`: `field_dispatch:read`
- `PATCH /operations/dispatches/:dispatchId/status`: `field_dispatch:update`; cancelamento exige `field_dispatch:cancel`
- `PATCH /operations/dispatches/:dispatchId/reassign`: `field_dispatch:reassign`

Regras:

- `tenant_id` vem do contexto autenticado;
- `workOrderId` deve apontar para OS do mesmo tenant;
- `operatorUserId` deve apontar para usuario/operador do mesmo tenant;
- a lista aceita `limit` (1 a 100, padrão 20) e `offset` (padrão 0), e devolve os itens da página com `pagination.limit`, `pagination.offset` e `pagination.total`;
- na lista, `search`, `workOrderId`, `operatorUserId`, `status`, `group` e `priority` são aplicados antes de `limit` e `offset`. `search` consulta observação e motivo, aceita UUID completo e também consulta código e título da OS quando `work_orders:read` permite esses dados;
- os valores de `group` são `assigned`, `inRoute`, `inService`, `completed`, `cancelled` e `urgent`. `includeSummary=true` acrescenta `summary` com os totais por grupo da mesma consulta antes de aplicar `group`; `pagination.total` já inclui o grupo escolhido;
- lista e detalhe fornecem `operatorName` para quem pode consultar a pessoa pelo alcance de `users.read`. Quando o nome está indisponível, o campo é nulo;
- status suportados: `draft`, `assigned`, `accepted`, `on_route`, `arrived`, `in_service`, `completed`, `cancelled`, `reassigned` e `failed`;
- cancelamento exige `reason`;
- detalhe retorna `timeline` com eventos `field_dispatch_created`, `field_dispatch_status_changed`, `field_dispatch_reassigned` e `field_dispatch_cancelled`;
- a lista projeta código, título e prioridade da OS com `work_orders:read`. O filtro de operador usa as opções autorizadas de `GET /users/options` e aceita o código informado diretamente;
- endpoints sustentam a integracao contextual com `/operations/map`, sem implementar roteirizacao.

Fallback frontend de Work Orders:

- `VITE_USE_MOCKS=true`, API vazia, falha de API ou erro de autorizacao local usam dados demonstrativos seguros;
- o fallback deve ficar visivel como `Dados demonstrativos` ou `Fallback local`;
- o frontend nao cria endpoints de operadores e aceita atribuicao manual por UUID ate a etapa de despacho.

### Cadastro de Pessoas

`GET /parties/registry` aceita `month=AAAA-MM` para consultar as pessoas cadastradas no mês. O filtro cobre da meia-noite UTC do primeiro dia até o início do mês seguinte, sem incluir esse limite. A lista e o total aplicam o filtro antes da paginação, junto com os demais filtros. O gráfico mantém sua série mensal completa para permitir trocar o mês. Formato ou mês inválido retorna HTTP 400.

### Mapa Operacional

Objetivo: permitir que a tela `/operations/map` consulte a fundacao backend de localizacao de operadores em campo.

Status desta branch: UI inicial implementada no frontend web e integrada de forma opcional com Work Orders e Despachos Operacionais; Google Maps real, roteirizacao, WebSocket e novos endpoints ficam fora do escopo.

Endpoints implementados:

```http
POST /mobile/field-locations
GET  /field-locations/latest
GET  /field-locations/history
GET  /work-orders
GET  /work-orders/:workOrderId
GET  /work-orders/:workOrderId/timeline
GET  /operations/dispatches
PATCH /operations/dispatches/:dispatchId/status
PATCH /operations/dispatches/:dispatchId/reassign
```

Permissoes:

- `POST /mobile/field-locations`: `field_location:send`
- `GET /field-locations/latest`: `field_location:read`
- `GET /field-locations/history`: `field_location:history`
- `GET /work-orders`: `work_orders:read`
- `GET /work-orders/:workOrderId`: `work_orders:read`
- `GET /work-orders/:workOrderId/timeline`: `work_orders:read`
- `GET /operations/dispatches`: `field_dispatch:read`
- `PATCH /operations/dispatches/:dispatchId/status`: `field_dispatch:update`; quando `status=cancelled`, exige `field_dispatch:cancel`
- `PATCH /operations/dispatches/:dispatchId/reassign`: `field_dispatch:reassign`

Regras:

- envio mobile registra a localizacao do proprio actor autenticado;
- consulta web retorna somente dados do tenant atual;
- historico exige permissao separada para reduzir exposicao de dados sensiveis;
- `/operations/map` consome `GET /field-locations/latest` para dados atuais e pode usar `GET /field-locations/history` para historico por operador;
- se `work_orders:read` estiver presente, `/operations/map` tambem consome `GET /work-orders` para exibir codigo/status da OS atual/atribuida e link para `/work-orders/:workOrderId`;
- sem `work_orders:read`, `/operations/map` continua funcionando apenas com dados de localizacao, sem link/acao de OS;
- se `field_dispatch:read` estiver presente, `/operations/map` tambem consome `GET /operations/dispatches` para exibir despacho vinculado e link para `/operations/dispatches`;
- se `field_dispatch:create` estiver presente e houver OS atual, `/operations/map` exibe acao para abrir `/operations/dispatches?workOrderId=...&operatorUserId=...`;
- se `field_dispatch:update` estiver presente e houver despacho vinculado, `/operations/map` permite alterar status diretamente no painel do operador;
- se `field_dispatch:cancel` estiver presente e houver despacho vinculado, `/operations/map` permite cancelar com motivo obrigatorio usando o endpoint de status;
- se `field_dispatch:reassign` estiver presente e houver despacho vinculado, `/operations/map` permite reatribuir operador pelo endpoint de reatribuicao;
- sem `field_dispatch:read`, `/operations/map` continua funcionando sem dados ou acoes de despacho;
- a tela usa fallback/mock seguro quando a API falha, retorna vazia ou `VITE_USE_MOCKS=true`;
- localizacao com `capturedAt` acima de 15 minutos aparece como antiga.

## P04 · Platform Cloud Billing

Tela platform-scoped implementada em `/platform/cloud-billing`. Consolida uso, custo AWS, rateio, cobranca, regras e runs em uma rota unica com abas internas.

Permissoes:

- `platform:cloud-usage:read`
- `platform:cloud-costs:read`
- `platform:cloud-costs:import`
- `platform:cloud-cost-allocation:read`
- `platform:cloud-cost-allocation:run`
- `platform:cloud-charge-rules:read`
- `platform:cloud-charge-rules:write`
- `platform:cloud-charges:read`
- `platform:cloud-charges:calculate`

Endpoints consumidos pela UI:

```http
GET  /platform/cloud-usage/summary
GET  /platform/cloud-costs/imports
GET  /platform/cloud-costs/summary
POST /platform/cloud-costs/imports/manual-csv
GET  /platform/cloud-cost-allocations/runs
GET  /platform/cloud-cost-allocations/summary
POST /platform/cloud-cost-allocations/runs
GET  /platform/cloud-charges/calculation-runs
GET  /platform/cloud-charges/summary
POST /platform/cloud-charges/calculation-runs
GET  /platform/cloud-charge-rules
POST /platform/cloud-charge-rules
PATCH /platform/cloud-charge-rules/:ruleId
```

Regras:

- apenas Platform Admin acessa a rota e os endpoints;
- cada aba bloqueia conteudo quando falta permissao especifica;
- `POST /platform/cloud-charges/calculation-runs` precisa de `sourceAllocationRunId`;
- custo, preco, valor cobravel e margem nao sao expostos em rotas ou telas tenant;
- fatura, pagamento, checkout e emissao fiscal ficam fora desta rodada.

## Platform Cloud Cost Allocation

Feature platform-scoped consumida pela P04 Cloud Billing.

Permissoes:

- `platform:cloud-cost-allocation:read`
- `platform:cloud-cost-allocation:run`

Endpoints implementados:

```http
GET  /platform/cloud-cost-allocations/runs
GET  /platform/cloud-cost-allocations/runs/:runId
POST /platform/cloud-cost-allocations/runs
GET  /platform/cloud-cost-allocations/runs/:runId/tenant-allocations
GET  /platform/cloud-cost-allocations/summary
```

Regras:

- apenas Platform Admin acessa estes endpoints;
- usuario comum de tenant nao acessa custo bruto nem custo alocado nesta branch;
- `tenant_cloud_cost_allocations` e protegida por RLS no banco;
- markup, fatura, pagamento e UI completa ficam fora desta rodada.

## Platform Cloud Charge Markup Rules

Feature platform-scoped consumida pela P04 Cloud Billing para revisar regras comerciais, charges, margem e pendencias.

Permissões:

- `platform:cloud-charge-rules:read`
- `platform:cloud-charge-rules:write`
- `platform:cloud-charges:read`
- `platform:cloud-charges:calculate`

Endpoints implementados:

```http
GET  /platform/cloud-charge-rules
POST /platform/cloud-charge-rules
GET  /platform/cloud-charge-rules/:ruleId
PATCH /platform/cloud-charge-rules/:ruleId
GET  /platform/cloud-charges/calculation-runs
GET  /platform/cloud-charges/calculation-runs/:runId
POST /platform/cloud-charges/calculation-runs
GET  /platform/cloud-charges/calculation-runs/:runId/tenant-charges
GET  /platform/cloud-charges/summary
```

Regras:

- apenas Platform Admin acessa estes endpoints;
- usuario comum de tenant nao acessa custo, valor cobrável nem margem nesta branch;
- `tenant_cloud_charges` e protegida por RLS no banco;
- fatura, pagamento, checkout, emissão fiscal e UI completa ficam fora desta rodada.

---

## B-121 · Matriz MVP tela × endpoint × status (estado real verificado 2026-07-03)

Backend: **todos os endpoints do MVP existem** sob `/api/v1` (verificado em `src/`);
o único ausente é `POST /tenant/checklist-components` (o catálogo de componentes é
somente-leitura). Legenda de status: **integrated** (consome endpoint real) ·
**mock-flag** (real quando `VITE_USE_MOCKS=false`; mock por padrão + fallback) ·
**local-first** (escreve local + fila de sync, replay no backend) · **static**
(re-skin com dados fixos, sem camada de dados — pendente religar) · **planned**
(sem endpoint; documentado como futuro).

### Mobile (11)

| Tela/fluxo | Endpoint real | Status | Observação |
|---|---|---|---|
| Login | POST /auth/login·/refresh·/logout | integrated (remote) | modo local-dev fabrica sessão |
| Seleção de tenant | GET /mobile/bootstrap (+?tenantId) | integrated (remote) | multi-tenant só em modo remoto |
| Home operacional | agrega bootstrap + repo de OS | local-first | sem `/mobile/home` (não usado) |
| Lista de OS | GET /work-orders | integrated + cache | modo local: seed |
| Detalhe/Check-in | GET /work-orders/:id/timeline + PATCH /status (fila) | integrated (timeline) + fila | timeline real com fallback local seguro (B-121) |
| Execução da OS | PATCH /status (fila) | local-first + fila | conclusão gated por checklist local |
| Checklists da OS | GET /mobile/checklists/available | integrated + cache | não filtra por workOrderId (gap) |
| Execução de checklist | GET /mobile/checklists/:id/render + fila | integrated (render) + fila | adapter tolera `fields`+`components` (B-121); run/marker/etc via fila |
| Evidências | POST /mobile/sync/evidence-actions + /mobile/evidence-uploads | integrated (B-108, allowlist) | anexo de checklist só metadata (gap bytes) |
| Enviar localização | POST /mobile/field-locations | integrated | ping manual; sem tracking |
| Sync/fila offline | /mobile/sync/* + /evidence-uploads + /field-locations | integrated | auto-sync montado no app root (B-121); ordem segura preservada |

### Web (16)

| Tela/fluxo | Endpoint real | Status | Observação |
|---|---|---|---|
| Login | POST /auth/login·/refresh·/logout | mock-flag | |
| Seleção de contexto | GET /me/tenants, POST /auth/active-tenant | mock-flag | |
| Shell/nav | GET /navigation/menu + /notifications/unread-count (sino) | integrated (B-121) | nav MVP-only (allowlist); menu oculta itens `planned`; fidelidade preservada |
| Dashboard | GET /work-orders + /operations/dispatches + /field-locations/latest + /notifications/unread-count (+ /approvals/pending) | **enriched/integrated (B-124)** | 8 KPIs derivados, fila crítica combinada (SLA vencido → prioridade → sem sinal → aprovação → sem operador), despachos ativos, status de campo real (stale = regra de 15 min do operations-map.adapter), alertas acionáveis e eventos derivados das listas (sem timeline por OS); fallback por fonte com "Dados demonstrativos"/"Fallback local" |
| **Lista de OS** | GET /work-orders | **integrated (B-121)** | mock-flag + fallback local |
| Nova OS | POST /work-orders | mock-flag | |
| Detalhe da OS | GET /work-orders/:id·/timeline | integrated (B-121) | mock-flag; timeline + aprovação inclusas |
| Despachos | GET/POST/PATCH /operations/dispatches | mock-flag | |
| Mapa operacional | GET /field-locations/latest·/history, /work-orders, /operations/dispatches | mock-flag | |
| Checklists operacionais | GET /mobile/checklists/available | mock-flag | |
| Execução de checklist | POST /mobile/checklist-runs (+/:id,/complete,/markers,/divergence,/comparison) | mock-flag | |
| Evidências (checklist) | POST /mobile/checklist-runs/:runId/attachments; GET /download | mock-flag | UI nunca expõe path/bucket/URL |
| Aprovação operacional | GET /approvals/pending e /approvals/:approvalId; POST /approvals/:approvalId/approve ou /reject | integrated (B-121) | fila, detalhe e aba Informações gerais da OS |
| Notificações | GET /notifications e /notifications/unread-count; POST /notifications/read-all, /notifications/:notificationId/read e /notifications/:notificationId/archive | integrated | leitura com notifications:read, ações com notifications:update |
| Central de Notificações | GET /notifications/scheduled/central; DELETE /notifications/scheduled/central/:scheduledNotificationId; POST /notifications/scheduled | integrated | gestão com notifications:create |
| Admin de checklists | GET/POST /tenant/checklists, GET /tenant/checklist-components, PATCH/DELETE, POST /publish | mock-flag | |
| Settings mínimo | — | planned | sem backend de settings; lacuna documentada |

O servidor exige `work_orders:read` para consultar a fila ou o detalhe e `work_orders:approve` para decidir. A reprovação exige motivo. O mesmo DTO devolve `requested_by_name` e `decided_by_name` quando a pessoa pode consultar o cadastro, e `record_number` quando o número da ordem de serviço está disponível pelo recorte de leitura da ordem. Os campos podem vir nulos. A interface omite a propriedade nesses casos.

### Lacunas priorizadas (próximos PRs do B-121)
1. ✅ **Dashboard enriquecido (B-124)**: `/operations/dispatches` + `/field-locations/latest` integrados ao Dashboard (KPIs, fila crítica combinada, despachos ativos, status de campo, alertas, eventos). Dashboard, Detalhe da OS e Aprovação já haviam sido religados no B-121.
2. Web: **Settings** (`/administrator/settings`) segue mock-only — sem backend de settings dedicado (lacuna; não criar backend nesta fase). ✅ **Nav** já MVP-only via `/navigation/menu` (B-121).
3. ✅ **Mobile (B-121)**: timeline real no detalhe/check-in, auto-sync no app root, adapter de checklist tolerando `components`+`fields` e base URL por `--dart-define` — **concluídos**. Base URL configurável: `--dart-define=API_BASE_URL=https://.../api/v1` (default: localhost do emulador).
