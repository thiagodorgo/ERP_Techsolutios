# Telas Frontend

Este documento consolida os nomes atuais de telas e boundaries visuais do produto.

## Nomenclatura

- "Usuarios & RBAC" passa a ser exibido como "Usuarios".
- "Admin de Tenant" passa a ser exibido como "Administrador".
- "Console da Plataforma" e a area global do dono do SaaS/Super Admin.

Se algum nome tecnico interno antigo permanecer para evitar refatoracao destrutiva, a pendencia deve ser tratada em bloco proprio. Labels visiveis devem usar a nomenclatura atual.

## Console da Plataforma

Usa layout separado do tenant e deve ficar reservado ao escopo `platform`.

- P01 - Tenants
- P02 - Detalhe do Tenant
- P03 - Modulos do Tenant
- P04 - Cloud Billing

Rotas MVP:

- `/platform/tenants`
- `/platform/tenants/:tenantId`
- `/platform/tenants/:tenantId/modules`
- `/platform/cloud-billing`

Cloud Billing implementado nesta branch:

- rota `/platform/cloud-billing`;
- abas internas: Visao geral, Uso, Custos AWS, Rateio, Cobranca, Regras e Runs;
- consome `cloud_usage_metering`, `cloud_cost_import`, `cloud_cost_allocation` e `cloud_charge_markup_rules`;
- acoes previstas: importacao manual de CUR, run de rateio, calculo de cobranca e criacao/edicao de regras;
- custo alocado, valor cobravel e margem continuam restritos ao Console da Plataforma e nao aparecem em tela tenant.

## Autenticacao

Tela implementada:

- `W01 · Login`, rota `/login`.

Comportamento:

- em modo real (`VITE_USE_MOCKS=false`), envia `tenantId`, e-mail e senha para `POST /api/v1/auth/login`;
- armazena access token, refresh token, expiracoes e metadados da sessao em `localStorage`;
- o API client passa a enviar `Authorization: Bearer` automaticamente;
- em `401` de rota protegida, tenta refresh unico via `POST /api/v1/auth/refresh` e repete a chamada com o novo access token;
- se o refresh falhar, a sessao local e limpa e o usuario volta ao fluxo de login;
- logout limpa token, sessao local e contexto ativo e chama `POST /api/v1/auth/logout` em best effort;
- em modo mock (`VITE_USE_MOCKS=true`), preserva login/contextos simulados para desenvolvimento.

Cookie httpOnly, storage alternativo, MFA e OAuth/social login ficam fora desta rodada.

Smoke tests frontend:

- comando: `npm --prefix frontend run test:smoke`;
- cobertura inicial: login, auth storage/service, refresh-on-401, logout, API client Bearer, guards/sidebar RBAC, `/login`, W02A Checklists, W03 Configurações, Platform Console, Cloud Billing e anexos de checklist;
- estrategia: testes leves com `node:test`, `tsx` e renderizacao server-side React, sem Playwright/Cypress nesta rodada.

E2E real em navegador:

- comando: `npm run test:e2e`;
- stack: Playwright com Chromium, backend Prisma em `CORE_SAAS_PERSISTENCE=prisma` e frontend Vite em modo real (`VITE_USE_MOCKS=false`);
- pre-requisitos: Docker/PostgreSQL/Redis ativos, migrations aplicadas e Chromium instalado com `npx playwright install chromium`;
- o comando executa o seed demo idempotente antes dos testes, usando `admin.demo@example.com` e `DEMO_ADMIN_PASSWORD` local;
- cobertura inicial: login real, erro de login, guard de rota protegida, sessao com refresh token, logout, sidebar RBAC de tenant admin, W02A, runtime web de checklists, W03, bloqueio do Console da Plataforma para usuario tenant e acesso positivo do Platform Admin a `/platform/tenants` e `/platform/cloud-billing`;
- seed E2E: `platform.admin@erp.local` usa role global `super_admin` e senha local/dev `E2E_PLATFORM_PASSWORD` ou fallback `platform-admin-dev-password`.

## Administrador

Area do administrador do tenant/empresa cliente. Gerencia usuarios, permissoes e configuracoes apenas da propria empresa.

Tela implementada:

- `W03 · Administrador — Configurações`, rota `/administrator/settings`.
- Objetivo: centralizar preferências, acessos, módulos e padrões operacionais da empresa sem duplicar telas especializadas.
- Seções MVP: Geral, Aparência, Usuários e Acesso, Módulos e Checklists.
- Seções planejadas: Notificações, Integrações e Segurança/Auditoria.
- Checklists aponta para W02A em `/administrator/checklists`; W03 não duplica o builder.
- Aparência exibe os temas planejados `enterprise_blue`, `tech_dark` e `green_operations`, sem persistência real nesta rodada.
- RBAC frontend: usa `tenant:manage` enquanto a permissão dedicada `tenant_settings:read` não existir no catálogo backend.
- Decisão oficial: Dashboard/Resumo Financeiro não usa W03.

Tela implementada (B-ASS-11, item 62):

- `Minha assinatura`, rota `/administrator/subscription`, item no fim de ADMINISTRAÇÃO (admin, gestor, financeiro e suporte), sob `billing:read`; o servidor é a autoridade e recusa com 403 o papel sem a permissão e o ator de plataforma.
- Uma chamada: `GET /api/v1/billing/subscription` (a organização vem da sessão). Nunca a tendência nem rota de plataforma.
- Conteúdo pela P12, ao pé da letra do "só": o plano, o uso da franquia de usuários e de espaço em pizza cheia (`UsagePie`), a situação e, só com fatura em aberto, o "Como pagar" com os meios que o servidor mandar (sem nenhum, a orientação de pagar com a equipe e "Copiar dados da fatura"). Nenhum valor em dinheiro, módulo, veículo ou tendência; nenhum "Baixar nota fiscal" (vem no `B-ASS-11c`).
- 3 aparências por usuário (`minha-assinatura`): A Padrão fiel, B Analítica e C Situação primeiro, referência `screen-refs/minha-assinatura-3opcoes.reference.html`. Blocos clicáveis que abrem o detalhe logo abaixo, um por vez; a tela não tem lista.
- Estados: carregando, erro com "Tentar de novo", acesso não permitido, sem assinatura, dados desatualizados e medição de espaço antiga (2 dias civis ou mais atrás de hoje, em São Paulo).

## Usuarios

Area para listar, convidar, editar e gerenciar usuarios e permissoes do tenant atual.

## Checklists

Area tenant-scoped para configurar e executar checklists publicados pela feature `tenant_checklist`.

Telas implementadas:

- `W02A · Administrador — Checklists`, rota `/administrator/checklists`.
- Integracao atual: W02A usa a API real de `tenant_checklist` como fonte principal para listar templates, carregar componentes, criar, editar, publicar e ativar/inativar checklists. Mock local fica apenas como fallback explicito de desenvolvimento via `VITE_USE_MOCKS=true`.
- Evolucao `FIGMA-CHECKLIST-BUILDER-UX.1`: W02A funciona como builder visual MVP, com lista filtravel, busca por nome, palette de componentes, canvas com ordenacao por botoes, inspector de componente, preview de schema e `pending_changes` apenas como estado visual de UI.
- Integracao de anexos: frontend possui service/adapter/mock para upload multipart e download protegido de evidencias de checklist. W02A nao vira tela operacional; o preview de schema apenas indica que `photo_upload`, `before_after` e `damage_map` suportam evidencias via upload seguro.
- `Checklists Operacionais`, rota `/operations/checklists`.
- `Runtime operacional de checklist`, rota `/operations/checklists/:checklistId/run`.
- O runtime web lista checklists publicados, carrega schema via API, cria execucao, salva respostas, renderiza componentes oficiais, integra upload/lista/download de evidencias, registra marcadores MVP e conclui execucao.
- Os endpoints `/mobile/*` sao usados pelo web como runtime operacional compartilhado web/mobile; o nome pode ser renomeado futuramente com compatibilidade.
- Hardening atual do runtime web:
  - validacao client-side basica por schema bloqueia conclusao quando obrigatorios basicos estao incompletos;
  - progresso, status do run, resumo de preenchimento e mensagens de sucesso/falha ficam visiveis na execucao;
  - `comparison` consulta o endpoint de comparacao quando o schema traz o componente e permite registrar divergencia com observacao e evidencia ja anexada;
  - `acknowledgement` usa texto configuravel do schema e chama o endpoint de ciencia somente quando o backend deixa o run `pending_acknowledgement`;
  - `before_after` separa evidencias por metadata `stage=before` e `stage=after`;
  - `damage_map` envia markers estruturados com tipo/descricao e permite remocao local da lista; exclusao persistente depende de endpoint futuro.
- Limite E2E atual: cobre lista operacional, tela de run e bloqueio de obrigatorios incompletos. Completar fluxo real com upload/ciência depende de seed estavel de evidencias.

Telas planejadas:

- Lista de templates de checklist.
- Builder/editor de checklist.
- Painel de componentes disponiveis.
- Configuracao de campo.
- Historico de execucoes.
- Detalhe de execucao com respostas/evidencias.

Componentes planejados:

- `ChecklistTemplateListPage.tsx`
- `ChecklistBuilderPage.tsx`
- `ChecklistExecutionPage.tsx`
- `ChecklistRunDetailPage.tsx`
- `ChecklistFieldRenderer.tsx`
- `ChecklistComponentPalette.tsx`
- `ChecklistFieldConfigPanel.tsx`
- `ChecklistAttachmentUploader.tsx`
- `ChecklistAttachmentList.tsx`
- `ChecklistEvidencePreview.tsx`
- `ChecklistRunsPage.tsx`
- `ChecklistRuntimePage.tsx`
- `ChecklistRuntimeRenderer.tsx`
- `ChecklistRuntimeField.tsx`
- `ChecklistRunStatusBadge.tsx`
- `ChecklistRunSummary.tsx`

Regras de UX:

- o tenant escolhe componentes permitidos pela plataforma, sem criar novos tipos;
- o tenant escolhe o tipo `towing_collection`, `towing_delivery`, `technical_evidence` ou `custom`;
- W02A deve listar checklists do tenant, criar checklist, editar checklist, ativar/inativar, selecionar componentes disponiveis, configurar obrigatoriedade de fotos, observacoes, marcadores e ciencia, e publicar checklist;
- componentes oficiais do handoff Figma: `vehicle_selector`, `damage_map`, `photo_upload`, `observation`, `comparison`, `acknowledgement` e `before_after`;
- campos obrigatorios devem ficar visiveis antes de publicar e antes de concluir execucao;
- builder deve preservar ordem dos campos e status da versao;
- `pending_changes` nao e status backend; ele apenas sinaliza na UI quando um checklist publicado recebeu alteracoes depois da publicacao;
- execucao mobile futura deve priorizar preenchimento rapido, captura de evidencia e sincronizacao offline;
- execucao web operacional deve consumir schema publicado, sem hardcode de M10/M11/M12;
- upload/download de evidencias deve usar os endpoints seguros de `checklist_runs` e preservar `VITE_USE_MOCKS=true` como fallback local;
- telas devem respeitar modulos habilitados e permissoes `tenant_checklists:*` e `checklist_runs:*`.

Estados oficiais:

- checklist rascunho;
- checklist publicado;
- checklist inativo;
- execucao em andamento;
- execucao concluida;
- execucao com divergencia;
- execucao pendente de ciencia.

## Checklists Mobile

M10, M11 e M12 nao devem ser tratados como telas hardcoded. Eles devem renderizar componentes a partir do schema retornado pela API.

- M10: checklist de guincho/reboque para coleta (`towing_collection`), selecao de tipo de veiculo, imagem dinamica por tipo de veiculo, marcacao de avarias e fotos obrigatorias conforme template.
- M11: checklist de guincho/reboque para entrega (`towing_delivery`), nova vistoria e comparacao com coleta.
- Divergencia em M11: exigir foto, observacao obrigatoria e ciencia de responsabilidade.
- M12: evidencia tecnica antes/depois (`technical_evidence`) para reparo, manutencao, construcao ou servico tecnico; exige foto antes, foto depois e observacoes conforme template; nao pertence ao escopo de guincho/reboque.

Tipos frontend previstos:

- `TenantChecklist`
- `TenantChecklistComponent`
- `ChecklistRun`
- `ChecklistMarker`
- `ChecklistAttachment`
- `ChecklistAcknowledgement`

## Mapa Operacional

Tela implementada:

- `Mapa Operacional`, rota `/operations/map`.

Status desta branch:

- UI inicial implementada no frontend web;
- integracao com Work Orders implementada sem endpoints novos: quando `work_orders:read` esta presente, marcador/lista/detalhe mostram OS atual ou atribuida e linkam para `/work-orders/:workOrderId`;
- integracao com Despachos implementada sem endpoints novos: quando `field_dispatch:read` esta presente, marcador/lista/detalhe mostram o despacho vinculado e linkam para `/operations/dispatches`; quando `field_dispatch:create` tambem esta presente e existe OS atual, a acao de criacao abre `/operations/dispatches?workOrderId=...&operatorUserId=...`;
- acoes diretas no detalhe do operador quando existe despacho vinculado: alterar status com `field_dispatch:update`, cancelar com `field_dispatch:cancel` e reatribuir com `field_dispatch:reassign`, usando os endpoints existentes e refresh do mapa apos sucesso;
- hardening das acoes diretas: mensagens locais de sucesso/erro, loading restrito ao painel de acao, protecao contra clique duplo, motivo obrigatorio no cancelamento, permissao parcial respeitada por botao e mensagem para perfil somente leitura;
- Google Maps real integrado via `VITE_GOOGLE_MAPS_API_KEY` com fallback automático para mapa placeholder quando a chave não está configurada ou o script falha.
- Roteirizacao avancada e rastreamento em tempo real permanecem fora do escopo.

Funcionalidades:

- cabecalho operacional com origem de dados, refresh e alerta de fallback;
- KPIs de localizacao dos operadores;
- filtros por operador/equipe, status e localizacao antiga;
- mapa placeholder com marcadores posicionados proporcionalmente por latitude/longitude;
- lista e painel de detalhe do operador selecionado;
- codigo/status da OS vinculada quando houver permissao `work_orders:read`;
- status e acoes contextuais de despacho quando houver `field_dispatch:read` combinado com `field_dispatch:create`, `field_dispatch:update`, `field_dispatch:cancel` ou `field_dispatch:reassign`;
- estados de loading, vazio, erro, mock e fallback seguro.

Endpoints backend consumidos:

- `GET /api/v1/field-locations/latest`: ultimas posicoes por operador no tenant atual;
- `GET /api/v1/field-locations/history`: historico por operador, com permissao dedicada.
- `GET /api/v1/work-orders`: lista OS para correlacao opcional com operador atribuido.
- `GET /api/v1/work-orders/:workOrderId`: destino do link de detalhe da OS.
- `GET /api/v1/operations/dispatches`: lista despachos para correlacao opcional com operador/OS no mapa.
- `PATCH /api/v1/operations/dispatches/:dispatchId/status`: altera status ou cancela despacho vinculado pelo detalhe do operador.
- `PATCH /api/v1/operations/dispatches/:dispatchId/reassign`: reatribui despacho vinculado pelo detalhe do operador.

Endpoint mobile disponivel:

- `POST /api/v1/mobile/field-locations`: app mobile futuro envia a localizacao do proprio actor autenticado.

RBAC:

- menu `/operations/map` exige `field_location:read`;
- historico exige `field_location:history`;
- envio mobile exige `field_location:send`.
- OS vinculada exige `work_orders:read`; sem essa permissao, o mapa continua funcionando sem link ou detalhe de OS.
- despacho vinculado exige `field_dispatch:read`; sem essa permissao, o mapa continua funcionando sem dados ou acoes de despacho.
- criar despacho a partir do mapa exige `field_dispatch:create` e OS atual vinculada.
- alterar status no mapa exige `field_dispatch:update`.
- cancelar no mapa exige `field_dispatch:cancel` e motivo obrigatorio.
- reatribuir no mapa exige `field_dispatch:reassign`.

## Despachos Operacionais

Tela implementada:

- `Despachos`, rota `/operations/dispatches`.
- Chamados aceitos sem guincho aparecem no painel com a permissão `authority_removals:read`. Abra uma linha para escolher o operador e atribuir o despacho. O aviso sonoro fica no Console.
- No portal da autoridade, em Meus chamados, o órgão acompanha a remoção e confirma a chegada do guincho. A confirmação do órgão e o registro do motorista são eventos independentes.

Status desta branch:

- backend foundation existente consumido pela UI web inicial;
- item `operations.dispatches` marcado como `implemented` no menu backend;
- a tela lista despachos, exibe KPIs, filtra por status/prioridade/operador/busca por OS, abre detalhe, cria despacho simples, altera status, cancela quando permitido e reatribui operador;
- fallback/mock seguro permanece visivel em ambiente local, API vazia ou erro de autorizacao;
- Google Maps real, roteirizacao, otimizacao, tempo real/WebSocket e Flutter permanecem fora do escopo.

Funcionalidades backend disponiveis:

- listar despachos do tenant;
- criar despacho vinculado a `workOrderId` e `operatorUserId` do mesmo tenant;
- consultar detalhe com timeline;
- atualizar status;
- cancelar com motivo obrigatorio;
- reatribuir operador.

Endpoints:

- `GET /api/v1/operations/dispatches`;
- `POST /api/v1/operations/dispatches`;
- `GET /api/v1/operations/dispatches/:dispatchId`;
- `PATCH /api/v1/operations/dispatches/:dispatchId/status`;
- `PATCH /api/v1/operations/dispatches/:dispatchId/reassign`.

RBAC frontend:

- `/operations/dispatches`: `field_dispatch:read`;
- criar: `field_dispatch:create`;
- mudar status: `field_dispatch:update`;
- cancelar: `field_dispatch:cancel`;
- reatribuir: `field_dispatch:reassign`.

## Ordens de Servico

Telas implementadas:

- `Ordens de Servico`, rota `/work-orders`.
- `Nova OS`, rota `/work-orders/new`.
- `Detalhe da OS`, rota `/work-orders/:workOrderId`.

Funcionalidades implementadas:

- lista com KPIs, busca, filtros por status/prioridade/operador/periodo e tabela responsiva;
- formulario de criacao consumindo `POST /api/v1/work-orders`;
- detalhe consumindo `GET /api/v1/work-orders/:workOrderId` e timeline por `GET /api/v1/work-orders/:workOrderId/timeline`;
- alteracao de status via `PATCH /api/v1/work-orders/:workOrderId/status`;
- atribuicao simples por UUID via `POST /api/v1/work-orders/:workOrderId/assign`;
- badges de status/prioridade, estados loading/empty/error e fallback/mock seguro;
- link para `/operations/map` quando a OS possui coordenadas.
- a OS atribuida ao operador aparece em `/operations/map` quando o usuario tambem possui `work_orders:read`.

RBAC frontend:

- `/work-orders`: `work_orders:read`;
- `/work-orders/new`: `work_orders:create`;
- `/work-orders/:workOrderId`: `work_orders:read`;
- status: `work_orders:status`;
- atribuicao: `work_orders:assign`.

Vinculos futuros previstos:

- checklist operacional por `checklistId`;
- Mapa Operacional por endereco/coordenadas e operador atribuido, ja com correlacao visual basica;
- evidencias/anexos especificos de OS;
- despacho avancado, roteirizacao e comissoes em etapas futuras.

## Notificacoes

Tela implementada:

- `Notificacoes`, rota `/notifications`.

Objetivo:

- exibir a inbox interna do usuario autenticado no tenant ativo;
- mostrar contador de notificacoes nao lidas no AppShell/sidebar;
- listar titulo, mensagem, severidade, status, data e origem operacional;
- filtrar por todas, nao lidas, lidas e arquivadas;
- permitir marcar uma notificacao como lida, marcar todas como lidas e arquivar;
- permitir abrir `actionUrl` apenas quando for rota interna segura iniciada por `/`.

RBAC e visibilidade:

- rota protegida por `notifications:read`;
- acoes de leitura usam `notifications:read`;
- acoes de marcar lida/read-all/arquivar usam `notifications:update`;
- item de menu aparece apenas com modulo `notifications` habilitado e permissao `notifications:read`;
- Platform Admin fora do shell tenant continua no Console da Plataforma, sem item de tenant.

Limites:

- nao ha e-mail, SMS, WhatsApp, push externo, chat ou provider externo nesta rodada;
- nao ha polling agressivo; o contador e atualizado ao montar layout/pagina e apos acoes locais;
- metadata sensivel ou completa nao e renderizada;
- o E2E real valida render/empty state sem depender de seed com notificacoes.

## Sidebar dinamica

A sidebar completa representada no Figma e referencia para Admin/Tenant Owner, nao para usuario comum. A sidebar real deve ser filtrada por:

- tenant ativo;
- plano contratado;
- modulos habilitados;
- papel do usuario;
- permissoes RBAC.

Padrao oficial:

- usuario sem permissao nao ve o link;
- nao renderizar links desabilitados, grupos vazios, placeholders ou icones recolhidos sem permissao;
- sidebar recolhida e expandida usam a mesma lista filtrada;
- Platform Admin ve Console da Plataforma e pode alternar para contexto tenant/admin/operacao autorizado;
- Tenant Admin ve apenas administracao do proprio tenant/empresa cliente, incluindo W02A quando possuir `tenant_checklists:read`;
- Tenant Admin ve W03 Configurações quando possuir permissao administrativa compatível, atualmente `tenant:manage`;
- Supervisor ve operacao, equipe, tarefas, checklists operacionais, aprovacoes e relatorios permitidos no proprio tenant;
- Operador ve apenas operacao propria, tarefas, OS/atendimentos, checklists operacionais permitidos e notificacoes;
- W02A nao e checklist operacional: operador nao deve ver `/administrator/checklists`.
- W03 nao e tela operacional: operador e supervisor sem permissao administrativa nao devem ver `/administrator/settings`.

Fonte backend oficial:

- `GET /api/v1/navigation/menu` retorna o menu por usuario autenticado;
- o frontend deve resolver os icones por nome (`LayoutDashboard`, `Building2`, `Receipt`, `ClipboardCheck`, `Bell`, `Map`, `Truck`, etc.);
- `group` organiza a navegacao em `platform`, `tenant`, `operations`, `logistics` e `finance`;
- `status` informa maturidade da tela (`implemented`, `partial`, `mock`, `planned`, `backend-ready`, `frontend-ready`, `future`);
- `relatedEndpoints` documenta rastreabilidade com APIs de dominio;
- menus locais continuam apenas como fallback/mock de transicao.
- implementação atual: `AppShell` consome `useNavigationMenu`; `PlatformLayout` ainda usa o literal local `PLATFORM_NAV`, com apenas Visão Geral, Organizações, Cloud Billing e Saúde do Sistema.

## Performance — Route Splitting

`App.tsx` aplica `React.lazy` + `Suspense` nas rotas operacionais pesadas para reduzir o chunk JS principal:

- Rotas com lazy loading: `/operations/map`, `/operations/dispatches`, `/work-orders`, `/work-orders/new`, `/work-orders/:workOrderId`, `/platform/cloud-billing`, `/platform/tenants`, `/platform/tenants/:tenantId`, `/platform/tenants/:tenantId/modules`.
- Rotas eager (critical path): `/login`, `/select-context`, `/dashboard`, `/operations/checklists`, `/administrator/checklists`, `/administrator/settings`, `/notifications`, `/logistics`.
- Fallback visual: componente `PageLoader` inline com texto "Carregando...".
- Impacto no build Vite: chunk principal reduziu de 512 kB para 389 kB (−122 kB, −24%); warning de chunk acima de 500 kB eliminado.
- Guards e permissões preservados em todas as rotas.

## Google Maps no Mapa Operacional

`OperationsMapCanvas` usa `VITE_GOOGLE_MAPS_API_KEY` para selecionar o provider de mapa:

- Sem chave configurada → renderiza mapa placeholder com marcadores proporcionais por lat/lng.
- Com chave → carrega o Google Maps JS API via script dinâmico (singleton) e renderiza marcadores reais.
- Falha no carregamento do script → fallback automático para o mapa placeholder com chip de aviso.
- Módulo `useGoogleMapsLoader` gerencia o ciclo de vida do script como singleton de módulo (carregado apenas uma vez por ciclo de página).
- `GoogleMapsCanvas` renderiza marcadores coloridos: azul (selecionado), âmbar (stale), verde (disponível).
- Clique no marcador → seleciona operador e abre painel lateral; `panTo` centraliza o mapa.
- Painel lateral, OS vinculada, despacho vinculado e ações de despacho preservados com e sem Google Maps.
- Tipos mínimos declarados em `frontend/src/types/google-maps.d.ts`; sem dependência runtime nova.
- Roteirização avançada e rastreamento em tempo real permanecem fora do escopo.

## Performance — Manual Vendor Chunks

`vite.config.ts` define `build.rollupOptions.output.manualChunks` para separar vendors estáveis do chunk de aplicação e melhorar cache de longo prazo:

- `vendor-react` (232 kB, gzip: 74 kB): `react`, `react-dom`, `react-router-dom`, `scheduler` — atualizados apenas em novas versões do framework.
- `vendor-icons` (38 kB, gzip: 8 kB): `lucide-react` — atualizado apenas em nova versão da biblioteca de ícones.
- Chunk principal de aplicação: 389 kB → 125 kB (−67%); apenas código de app, sem runtime de framework.
- Nenhum warning Vite (todos os chunks abaixo de 500 kB).
- Cache de longo prazo: em deploys comuns, apenas o chunk de app (~125 kB) muda; vendors ficam em cache do browser.
- Route splitting da PR #61 (React.lazy + Suspense) preservado integralmente.
