<!-- GERADO — não edite à mão. Fonte: scripts/inventario-fluxos.mjs (node scripts/inventario-fluxos.mjs). -->
# Inventário de fluxos — quem manda e quem recebe

> **GERADO — não edite à mão.** Saída de `scripts/inventario-fluxos.mjs`, lida do código (frente 1 do refino, pedido do dono de 2026-10-15). Para atualizar, rode o script; o que ele não conseguiu ler está na seção **Cobertura**, para ninguém confundir "não vi" com "não existe".
>
> **Escopo:** console web (React, `frontend/`) e backend (`src/`). **O app de campo (Flutter, `mobile/flutter_app/`) fica FORA desta entrega** (decisão do dono: depois do web); rotas `/mobile/*` aparecem só como "consumidor: app de campo".

## Números

| Perfis | Telas (rotas web com componente) | Rotas web (inclui redirecionamento) | Rotas do backend | — das quais /api/v1 | — das quais mudam dado | Chamadas HTTP no front |
| --- | --- | --- | --- | --- | --- | --- |
| 9 | 120 | 127 | 1042 | 987 | 536 | 808 |

| Quebra | Tipo | Quantidade |
| --- | --- | --- |
| a | Tela no menu de um perfil que o guard ou o backend recusa | 68 |
| b | Ação na tela cuja rota do backend exige permissão que o perfil não tem | 373 |
| c | Rota do backend que muda dado e não grava evento de auditoria | 62 |
| d | Chamada do front para rota inexistente / rota do backend sem tela | 279 |
| e | Permissão da UI diferente da permissão do backend | 70 |
| f | Catálogo de permissões × RBAC_MATRIX.md | 66 |

## Como ler

- **Perfil** = um dos 9 papéis canônicos do `RBAC_MATRIX.md`. As permissões vêm de `ROLE_PERMISSIONS` do catálogo (executado). Na UI elas são acrescidas dos aliases de `frontendPermissionAliases` e de `dashboard:view`; o rótulo de UI vem de `mapBackendRole` e o tipo de menu, de `roleKindFor` (as duas executadas sobre o código).
- **Menu do perfil** = itens de `NAV_BY_ROLE[tipo]` ∩ `MVP_NAV_PATHS`, menos os caminhos `planned` do registro do backend e menos os caminhos governados pelo registro que o menu do backend não entrega ao papel (esconde-fino). Supõe todos os módulos provisionados para a organização.
- **Guard** = `PermissionGuard` da rota (`hasAny`, com o bypass de `isPlatformAdmin`). **Backend** = middleware de permissão da rota Express (`requirePermission`/`requireAnyPermission`/`requirePlatformPermission` e compostos).
- **Requisições da tela** = chamadas `apiRequest`/`apiData`/`apiBlobRequest`/`apiFormDataRequest`/`fetch(apiBaseUrl…)` alcançáveis a partir do componente da página pelo grafo de referências do compilador TypeScript (página → hooks → services/adapters). Uma requisição alcançável não é necessariamente disparada em toda visita (pode estar atrás de botão ou condição).
- **Efeitos (quem recebe)** = chamadas alcançáveis a partir do handler da rota, classificadas por padrão: gravação Prisma (`client|tx|prisma.<modelo>.<create|update|…>`), chamada de auditoria (texto com `audit`, ex. `recordRequestAuditBestEffort`, `auditLog.create`), notificação (`notif…` + `create|send|schedule…`), outbox, aprovação, publicação de evento. O padrão usado aparece em cada efeito. Os perfis que recebem são os que abrem a tela de destino da categoria (tabela abaixo).

### Destino de cada categoria de efeito (ponte declarada no script; perfis calculados)

| Categoria | Telas onde aparece | Perfis que abrem essas telas |
| --- | --- | --- |
| Auditoria (audit_logs; nos portais, portal_access_logs) | /audit, /controle/usuarios/logs | platform_admin, tenant_admin, manager, auditor, support |
| Notificação (inbox / agendada) | /notifications, /controle/notificacoes | platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support |
| Notificação legal do processo (pátio) | /patios/processos/:processId | platform_admin, tenant_admin, manager, operator, field_technician, auditor |
| Despacho (app do técnico + console de despacho) | /operations/dispatches, /dispatch/console | platform_admin, tenant_admin, manager, operator, field_technician, auditor |
| Linha do tempo da OS | /work-orders/:workOrderId | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor |
| Cadeia de custódia (dossiê do pátio) | /patios/processos/:processId | platform_admin, tenant_admin, manager, operator, field_technician, auditor |
| Financeiro / extrato | /finance, /finance/charges, /finance/payments, /fleet/statement, /finance/commissions | platform_admin, tenant_admin, manager, finance, auditor, operator, inventory, field_technician, support |
| Fila de aprovações | /approvals | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor |
| Estoque | /inventory | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor |
| Acesso de usuários (usuários, papéis, sessões) | /users, /controle/usuarios/sessoes | platform_admin, tenant_admin, manager, auditor, support |
| Telemetria / mapa | /telemetria/rastreamento, /operations/map | platform_admin, tenant_admin, manager, auditor, operator |
| Outbox (integração assíncrona) | — | — |
| Evento em tempo real (stream) | /operations/map, /dispatch/console | platform_admin, tenant_admin, manager, operator, auditor, field_technician |
| Gravação de dado (sem destinatário declarado) | — | — |

## QUEBRAS

Gravidade: 1 = quebra o uso (tela/ação inacessível ou rota inexistente); 2 = falha de controle (403 visível, mutação sem auditoria, concessão divergente); 3 = parcial ou a conferir; 4–5 = informativo.

### As 10 mais graves

1. **(a)** menu de field_technician mostra "Estoque" (/inventory), mas o PermissionGuard exige inventory_items:read → "acesso não permitido" — `frontend/src/App.tsx:920`
2. **(d)** GET /provider-assignments não existe no backend (usado por /administrator/settings/integrations) — `frontend/src/modules/settings/provider-connections.service.ts:61`
3. **(a)** menu de manager mostra "Sessões" (/controle/usuarios/sessoes), mas o PermissionGuard exige sessions:read → "acesso não permitido" — `frontend/src/App.tsx:981`
4. **(d)** GET /provider-change-requests não existe no backend (usado por /administrator/settings/integrations) — `frontend/src/modules/settings/provider-connections.service.ts:74`
5. **(d)** item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx — `frontend/src/layouts/appSidebarNav.ts:278`
6. **(d)** item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx — `frontend/src/layouts/appSidebarNav.ts:278`
7. **(d)** item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx — `frontend/src/layouts/appSidebarNav.ts:278`
8. **(d)** item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx — `frontend/src/layouts/appSidebarNav.ts:278`
9. **(d)** item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx — `frontend/src/layouts/appSidebarNav.ts:278`
10. **(d)** item de menu "Contas antigas" aponta para /legacy-import/holds?vista=contas, que não tem rota no App.tsx — `frontend/src/layouts/appSidebarNav.ts:278`

### (a) Tela no menu de um perfil que o guard ou o backend recusa — 68

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 1 | menu de field_technician mostra "Estoque" (/inventory), mas o PermissionGuard exige inventory_items:read → "acesso não permitido" | `frontend/src/App.tsx:920` |
| 1 | menu de manager mostra "Sessões" (/controle/usuarios/sessoes), mas o PermissionGuard exige sessions:read → "acesso não permitido" | `frontend/src/App.tsx:981` |
| 3 | menu de auditor mostra "Cheques" (/finance/cheques); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant] | `frontend/src/modules/finance/titles/financial-titles.service.ts:54` |
| 3 | menu de auditor mostra "Clientes" (/cadastros/clientes); o backend recusa 2 de 6 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de auditor mostra "Configurações" (/administrator/settings); o backend recusa 1 de 2 leituras (parte da tela fica vazia/erro): GET /parties/external-lookups/limits [tenant_settings:update] | `frontend/src/modules/registry/parties/external-lookup/external-lookup.service.ts:16` |
| 3 | menu de auditor mostra "Financeiro" (/finance); o backend recusa 13 de 45 leituras (parte da tela fica vazia/erro): GET /financial-yard-stamps/pending [financial_titles:update/financial_entries:update]; GET /financial-yard-stamps/batches [financial_titles:update/financial_entries:update]; GET /financial-titles/:financialTitleId [tenant]; GET /financial-yard-stamps/batches/:batchId [financial_titles:update/financial_entries:update] | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:72` |
| 3 | menu de auditor mostra "Fornecedores" (/cadastros/fornecedores); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de auditor mostra "Liberações" (/patios/liberacoes); o backend recusa 5 de 9 leituras (parte da tela fica vazia/erro): GET /impound-payments/held [impound_payments:read/screen:impound_online_payment]; GET /impound-processes/:processId/charges/settlement-preview [charging:settle/screen:impound_settlement]; GET /impound-processes/:processId/online-payments [impound_payments:read/screen:impound_online_payment]; GET /impound-processes/legacy-billed-periods/queue [charging:settle/release:process] | `frontend/src/modules/patios/payments/held-payments.service.ts:12` |
| 3 | menu de auditor mostra "Mapa Operacional" (/operations/map); o backend recusa 1 de 7 leituras (parte da tela fica vazia/erro): GET /operations/technician-performance [field_dispatch:create] | `frontend/src/modules/operations/map/technician-performance.service.ts:92` |
| 3 | menu de auditor mostra "Notificações" (/notifications); o backend recusa 1 de 3 leituras (parte da tela fica vazia/erro): GET /notifications/scheduled [notifications:create] | `frontend/src/modules/notifications/scheduled-notification.service.ts:45` |
| 3 | menu de auditor mostra "Orçamentos" (/operations/quotes); o backend recusa 2 de 10 leituras (parte da tela fica vazia/erro): GET /work-orders/options/yards [work_orders:create/service_quotes:approve/service_quotes:create/service_quotes:update]; GET /service-quotes/options/work-order-yard [service_quotes:create/service_quotes:update] | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| 3 | menu de auditor mostra "Ordens de Serviço" (/work-orders); o backend recusa 3 de 27 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /work-orders/options/yards [work_orders:create/service_quotes:approve/service_quotes:create/service_quotes:update]; GET /service-quotes/options/work-order-yard [service_quotes:create/service_quotes:update] | `frontend/src/modules/work-orders/financials.service.ts:132` |
| 3 | menu de auditor mostra "Pedidos das autoridades" (/patios/pedidos); o backend recusa 3 de 6 leituras (parte da tela fica vazia/erro): GET /authority-removals/:callId/options [authority_removals:receive]; GET /authority-removals/:callId/photos [authority_removals:receive]; GET /authority-removals/:callId/photos/:photoRef [authority_removals:receive] | `frontend/src/modules/patios/requests/requests.service.ts:25` |
| 3 | menu de auditor mostra "Processos" (/patios/processos); o backend recusa 2 de 20 leituras (parte da tela fica vazia/erro): GET /impound-processes/entry-options [impound:create]; GET /impound-processes/entry-charge-suggestion [impound:create] | `frontend/src/modules/patios/processes/entry-options.service.ts:37` |
| 3 | menu de auditor mostra "Remunerações" (/finance/commissions); o backend recusa 3 de 9 leituras (parte da tela fica vazia/erro): GET /commissions/statements/my-summary [commissions:read_own]; GET /commissions/calculations/mine [commissions:read_own] | `frontend/src/modules/finance/commissions/commissions.service.ts:51` |
| 3 | menu de auditor mostra "Usuários" (/users); o backend recusa 3 de 14 leituras (parte da tela fica vazia/erro): GET /roles [roles.manage]; GET /users/:userId/access-scope [users.manage]; GET /provider-vehicles [provider_vehicles:read] | `frontend/src/modules/users/users.service.ts:353` |
| 3 | menu de field_technician mostra "Clientes" (/cadastros/clientes); o backend recusa 3 de 6 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant]; GET /financial-settlements [financial_entries:read] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de field_technician mostra "Dashboard" (/dashboard); o backend recusa 2 de 11 leituras (parte da tela fica vazia/erro): GET /field-locations/latest [field_location:read]; GET /insurance-policies [insurance_policies:read/screen:fleet.insurance] | `frontend/src/modules/operations/map/operations-map.service.ts:47` |
| 3 | menu de field_technician mostra "Despachos" (/operations/dispatches); o backend recusa 4 de 8 leituras (parte da tela fica vazia/erro): GET /field-locations/latest [field_location:read]; GET /authority-removals [authority_removals:read]; GET /operations/field-events/stream [field_location:read] | `frontend/src/modules/operations/dispatches/components/DispatchTrackingPanel.tsx:74` |
| 3 | menu de field_technician mostra "Equipes" (/cadastros/equipes); o backend recusa 1 de 4 leituras (parte da tela fica vazia/erro): GET /users/options [users.read] | `frontend/src/modules/registry/teams/teams.service.ts:83` |
| 3 | menu de field_technician mostra "Liberações" (/patios/liberacoes); o backend recusa 5 de 9 leituras (parte da tela fica vazia/erro): GET /impound-payments/held [impound_payments:read/screen:impound_online_payment]; GET /impound-processes/:processId/charges/settlement-preview [charging:settle/screen:impound_settlement]; GET /impound-processes/:processId/online-payments [impound_payments:read/screen:impound_online_payment]; GET /impound-processes/legacy-billed-periods/queue [charging:settle/release:process] | `frontend/src/modules/patios/payments/held-payments.service.ts:12` |
| 3 | menu de field_technician mostra "Notificações" (/notifications); o backend recusa 2 de 3 leituras (parte da tela fica vazia/erro): GET /notifications/scheduled [notifications:create]; GET /users/options [users.read] | `frontend/src/modules/notifications/scheduled-notification.service.ts:45` |
| 3 | menu de field_technician mostra "Orçamentos" (/operations/quotes); o backend recusa 2 de 10 leituras (parte da tela fica vazia/erro): GET /work-orders/options/yards [work_orders:create/service_quotes:approve/service_quotes:create/service_quotes:update]; GET /service-quotes/options/work-order-yard [service_quotes:create/service_quotes:update] | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| 3 | menu de field_technician mostra "Ordens de Serviço" (/work-orders); o backend recusa 3 de 27 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /work-orders/options/yards [work_orders:create/service_quotes:approve/service_quotes:create/service_quotes:update]; GET /service-quotes/options/work-order-yard [service_quotes:create/service_quotes:update] | `frontend/src/modules/work-orders/financials.service.ts:132` |
| 3 | menu de field_technician mostra "Pátios" (/patios/patios); o backend recusa 1 de 12 leituras (parte da tela fica vazia/erro): GET /financial-accounts [financial_accounts:read] | `frontend/src/modules/patios/yards/useYardLinkOptions.ts:42` |
| 3 | menu de field_technician mostra "Processos" (/patios/processos); o backend recusa 7 de 20 leituras (parte da tela fica vazia/erro): GET /impound-processes/:processId/manual-fiscal-documents [fiscal_documents:read]; GET /impound-nfse/summary [fiscal_documents:read]; GET /fiscal/process-summaries [fiscal_documents:read]; GET /impound-processes/entry-options [impound:create] | `frontend/src/modules/patios/processes/components/NfseListPanel.tsx:158` |
| 3 | menu de finance mostra "Checklists" (/operations/checklists); o backend recusa 1 de 9 leituras (parte da tela fica vazia/erro): GET /yards [yard:read] | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| 3 | menu de finance mostra "Cheques" (/finance/cheques); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant] | `frontend/src/modules/finance/titles/financial-titles.service.ts:54` |
| 3 | menu de finance mostra "Clientes" (/cadastros/clientes); o backend recusa 2 de 6 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de finance mostra "Estoque em custódia" (/relatorios/estoque); o backend recusa 1 de 3 leituras (parte da tela fica vazia/erro): GET /vehicle-types [vehicle_types:read] | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:25` |
| 3 | menu de finance mostra "Estoque" (/inventory); o backend recusa 2 de 9 leituras (parte da tela fica vazia/erro): GET /vehicles [vehicles:read/screen:registry.vehicles]; GET /operator-profiles [operator_profiles:read] | `frontend/src/modules/registry/vehicles/vehicles.service.ts:22` |
| 3 | menu de finance mostra "Financeiro" (/finance); o backend recusa 9 de 45 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant]; GET /financial-titles/:financialTitleId/history [tenant]; GET /financial-titles/next-document [tenant] | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:299` |
| 3 | menu de finance mostra "Notificações" (/notifications); o backend recusa 2 de 3 leituras (parte da tela fica vazia/erro): GET /notifications/scheduled [notifications:create]; GET /users/options [users.read] | `frontend/src/modules/notifications/scheduled-notification.service.ts:45` |
| 3 | menu de finance mostra "Ordens de Serviço" (/work-orders); o backend recusa 5 de 27 leituras (parte da tela fica vazia/erro): GET /operations/dispatches [field_dispatch:read]; GET /financial-titles/:financialTitleId [tenant]; GET /tags [tags:read]; GET /pois [pois:read] | `frontend/src/modules/work-orders/active-dispatch.service.ts:19` |
| 3 | menu de finance mostra "Remunerações" (/finance/commissions); o backend recusa 6 de 9 leituras (parte da tela fica vazia/erro): GET /users/options [users.read]; GET /operator-profiles [operator_profiles:read]; GET /commissions/statements/my-summary [commissions:read_own]; GET /commissions/calculations/mine [commissions:read_own] | `frontend/src/modules/registry/teams/teams.service.ts:83` |
| 3 | menu de inventory mostra "Checklists" (/operations/checklists); o backend recusa 1 de 9 leituras (parte da tela fica vazia/erro): GET /yards [yard:read] | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| 3 | menu de inventory mostra "Estoque" (/inventory); o backend recusa 3 de 9 leituras (parte da tela fica vazia/erro): GET /work-orders [work_orders:read]; GET /vehicles [vehicles:read/screen:registry.vehicles]; GET /operator-profiles [operator_profiles:read] | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| 3 | menu de inventory mostra "Notificações" (/notifications); o backend recusa 2 de 3 leituras (parte da tela fica vazia/erro): GET /notifications/scheduled [notifications:create]; GET /users/options [users.read] | `frontend/src/modules/notifications/scheduled-notification.service.ts:45` |
| 3 | menu de manager mostra "Cheques" (/finance/cheques); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant] | `frontend/src/modules/finance/titles/financial-titles.service.ts:54` |
| 3 | menu de manager mostra "Clientes" (/cadastros/clientes); o backend recusa 2 de 6 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de manager mostra "Configurações" (/administrator/settings); o backend recusa 1 de 2 leituras (parte da tela fica vazia/erro): GET /parties/external-lookups/limits [tenant_settings:update] | `frontend/src/modules/registry/parties/external-lookup/external-lookup.service.ts:16` |
| 3 | menu de manager mostra "Financeiro" (/finance); o backend recusa 9 de 45 leituras (parte da tela fica vazia/erro): GET /financial-yard-stamps/pending [financial_titles:update/financial_entries:update]; GET /financial-yard-stamps/batches [financial_titles:update/financial_entries:update]; GET /financial-titles/:financialTitleId [tenant]; GET /financial-yard-stamps/batches/:batchId [financial_titles:update/financial_entries:update] | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:72` |
| 3 | menu de manager mostra "Fornecedores" (/cadastros/fornecedores); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de manager mostra "Ordens de Serviço" (/work-orders); o backend recusa 1 de 27 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant] | `frontend/src/modules/work-orders/financials.service.ts:132` |
| 3 | menu de manager mostra "Remunerações" (/finance/commissions); o backend recusa 3 de 9 leituras (parte da tela fica vazia/erro): GET /commissions/statements/my-summary [commissions:read_own]; GET /commissions/calculations/mine [commissions:read_own] | `frontend/src/modules/finance/commissions/commissions.service.ts:51` |
| 3 | menu de manager mostra "Usuários" (/users); o backend recusa 4 de 14 leituras (parte da tela fica vazia/erro): GET /sessions [sessions:read]; GET /roles [roles.manage]; GET /users/:userId/access-scope [users.manage]; GET /provider-vehicles [provider_vehicles:read] | `frontend/src/modules/sessions/sessions.service.ts:17` |
| 3 | menu de operator mostra "Central de Notificações" (/controle/notificacoes); o backend recusa 1 de 2 leituras (parte da tela fica vazia/erro): GET /users/options [users.read] | `frontend/src/modules/users/users.service.ts:141` |
| 3 | menu de operator mostra "Checklists" (/operations/checklists); o backend recusa 4 de 9 leituras (parte da tela fica vazia/erro): GET /tenant/checklists/:checklistId [tenant_checklists:read]; GET /tenant/checklist-components [tenant_checklists:read]; GET /tenant/checklists/applicability [tenant_checklists:read]; GET /tenant/checklists [tenant_checklists:read] | `frontend/src/modules/checklists/checklist.adapter.ts:30` |
| 3 | menu de operator mostra "Clientes" (/cadastros/clientes); o backend recusa 3 de 6 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant]; GET /financial-settlements [financial_entries:read] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de operator mostra "Equipes" (/cadastros/equipes); o backend recusa 1 de 4 leituras (parte da tela fica vazia/erro): GET /users/options [users.read] | `frontend/src/modules/registry/teams/teams.service.ts:83` |
| 3 | menu de operator mostra "Liberações" (/patios/liberacoes); o backend recusa 5 de 9 leituras (parte da tela fica vazia/erro): GET /impound-payments/held [impound_payments:read/screen:impound_online_payment]; GET /impound-processes/:processId/charges/settlement-preview [charging:settle/screen:impound_settlement]; GET /impound-processes/:processId/online-payments [impound_payments:read/screen:impound_online_payment]; GET /impound-processes/legacy-billed-periods/queue [charging:settle/release:process] | `frontend/src/modules/patios/payments/held-payments.service.ts:12` |
| 3 | menu de operator mostra "Notificações" (/notifications); o backend recusa 1 de 3 leituras (parte da tela fica vazia/erro): GET /users/options [users.read] | `frontend/src/modules/users/users.service.ts:141` |
| 3 | menu de operator mostra "Ordens de Serviço" (/work-orders); o backend recusa 2 de 27 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /tenant/checklists [tenant_checklists:read] | `frontend/src/modules/work-orders/financials.service.ts:132` |
| 3 | menu de operator mostra "Pátios" (/patios/patios); o backend recusa 1 de 12 leituras (parte da tela fica vazia/erro): GET /financial-accounts [financial_accounts:read] | `frontend/src/modules/patios/yards/useYardLinkOptions.ts:42` |
| 3 | menu de operator mostra "Processos" (/patios/processos); o backend recusa 7 de 20 leituras (parte da tela fica vazia/erro): GET /impound-processes/:processId/manual-fiscal-documents [fiscal_documents:read]; GET /impound-nfse/summary [fiscal_documents:read]; GET /fiscal/process-summaries [fiscal_documents:read]; GET /impound-processes/entry-options [impound:create] | `frontend/src/modules/patios/processes/components/NfseListPanel.tsx:158` |
| 3 | menu de platform_admin mostra "Cheques" (/finance/cheques); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant] | `frontend/src/modules/finance/titles/financial-titles.service.ts:54` |
| 3 | menu de platform_admin mostra "Clientes" (/cadastros/clientes); o backend recusa 2 de 6 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de platform_admin mostra "Despachos" (/operations/dispatches); o backend recusa 1 de 8 leituras (parte da tela fica vazia/erro): GET /authority-removals [authority_removals:read] | `frontend/src/modules/patios/requests/requests.service.ts:17` |
| 3 | menu de platform_admin mostra "Financeiro" (/finance); o backend recusa 5 de 45 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant]; GET /financial-titles/:financialTitleId/history [tenant]; GET /financial-titles/next-document [tenant] | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:299` |
| 3 | menu de platform_admin mostra "Fornecedores" (/cadastros/fornecedores); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de platform_admin mostra "Ordens de Serviço" (/work-orders); o backend recusa 1 de 27 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant] | `frontend/src/modules/work-orders/financials.service.ts:132` |
| 3 | menu de support mostra "Notificações" (/notifications); o backend recusa 1 de 3 leituras (parte da tela fica vazia/erro): GET /notifications/scheduled [notifications:create] | `frontend/src/modules/notifications/scheduled-notification.service.ts:45` |
| 3 | menu de support mostra "Usuários" (/users); o backend recusa 6 de 14 leituras (parte da tela fica vazia/erro): GET /sessions [sessions:read]; GET /roles [roles.manage]; GET /users/:userId/access-scope [users.manage]; GET /suppliers [suppliers:read] | `frontend/src/modules/sessions/sessions.service.ts:17` |
| 3 | menu de tenant_admin mostra "Cheques" (/finance/cheques); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant] | `frontend/src/modules/finance/titles/financial-titles.service.ts:54` |
| 3 | menu de tenant_admin mostra "Clientes" (/cadastros/clientes); o backend recusa 2 de 6 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de tenant_admin mostra "Financeiro" (/finance); o backend recusa 5 de 45 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant]; GET /financial-titles [tenant]; GET /financial-titles/:financialTitleId/history [tenant]; GET /financial-titles/next-document [tenant] | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:299` |
| 3 | menu de tenant_admin mostra "Fornecedores" (/cadastros/fornecedores); o backend recusa 2 de 8 leituras (parte da tela fica vazia/erro): GET /financial-titles [tenant] | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| 3 | menu de tenant_admin mostra "Ordens de Serviço" (/work-orders); o backend recusa 1 de 27 leituras (parte da tela fica vazia/erro): GET /financial-titles/:financialTitleId [tenant] | `frontend/src/modules/work-orders/financials.service.ts:132` |

### (b) Ação na tela cuja rota do backend exige permissão que o perfil não tem — 373

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 2 | tela /finance: DELETE /financial-titles/:param exige tenant; entram na tela sem ela: platform_admin, tenant_admin, manager, finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/titles/financial-titles.service.ts:141` |
| 2 | tela /finance: PATCH /financial-titles/:param exige tenant; entram na tela sem ela: platform_admin, tenant_admin, manager, finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/titles/financial-titles.service.ts:132` |
| 2 | tela /finance: PATCH /suppliers/:param exige suppliers:update; entram na tela sem ela: finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/registry/suppliers/suppliers.service.ts:53` |
| 2 | tela /finance: POST /financial-titles exige tenant; entram na tela sem ela: platform_admin, tenant_admin, manager, finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/titles/financial-titles.service.ts:67` |
| 2 | tela /finance: POST /financial-titles/:param/classification exige tenant; entram na tela sem ela: platform_admin, tenant_admin, manager, finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/titles/financial-titles.service.ts:95` |
| 2 | tela /finance: POST /financial-titles/installments exige tenant; entram na tela sem ela: platform_admin, tenant_admin, manager, finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/titles/financial-titles.service.ts:75` |
| 2 | tela /finance: POST /financial-titles/installments/preview exige tenant; entram na tela sem ela: platform_admin, tenant_admin, manager, finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/titles/financial-titles.service.ts:71` |
| 2 | tela /inventory/:id: POST /inventory-items exige inventory_items:create; entram na tela sem ela: operator, finance, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/inventory/inventory.service.ts:68` |
| 2 | tela /operations/checklists/vistoria/:runId: PATCH /mobile/checklist-runs/:param exige checklist_runs:update ou checklist_runs:execute_collection_exception; entram na tela sem ela: finance, inventory, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:137` |
| 2 | tela /operations/checklists/vistoria/:runId: POST /mobile/checklist-runs/:param/acknowledgement exige checklist_runs:acknowledge ou checklist_runs:execute_collection_exception; entram na tela sem ela: operator, finance, inventory, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:183` |
| 2 | tela /operations/checklists/vistoria/:runId: POST /mobile/checklist-runs/:param/attachments exige checklist_runs:update ou checklist_runs:execute_collection_exception; entram na tela sem ela: finance, inventory, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/checklists/checklist-attachments.adapter.ts:40` |
| 2 | tela /operations/checklists/vistoria/:runId: POST /mobile/checklist-runs/:param/collection-justification exige checklist_runs:update ou checklist_runs:execute_collection_exception; entram na tela sem ela: finance, inventory, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:125` |
| 2 | tela /operations/checklists/vistoria/:runId: POST /mobile/checklist-runs/:param/complete exige checklist_runs:complete ou checklist_runs:execute_collection_exception; entram na tela sem ela: finance, inventory, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:145` |
| 2 | tela /operations/checklists/vistoria/:runId: POST /mobile/checklist-runs/:param/divergence exige checklist_runs:update ou checklist_runs:execute_collection_exception; entram na tela sem ela: finance, inventory, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:171` |
| 2 | tela /operations/checklists/vistoria/:runId: POST /mobile/checklist-runs/:param/markers exige checklist_runs:update ou checklist_runs:execute_collection_exception; entram na tela sem ela: finance, inventory, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:159` |
| 2 | tela /patios/apresentacoes: POST /impound-processes/:param/notifications/:param/issue exige impound:notify; entram na tela sem ela: operator (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| 2 | tela /patios/apresentacoes: POST /impound-processes/:param/notifications/:param/waive exige impound:notify; entram na tela sem ela: operator (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| 2 | tela /patios/conferencia-vistorias: POST /impound-processes/:param/inspection/photos exige screen:patios:processo:fotos ou impound:record_entry_inspection; entram na tela sem ela: auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/processes/processes.service.ts:382` |
| 2 | tela /patios/notificacoes: POST /impound-processes/:param/presentations/:param/notify exige presentation:manage; entram na tela sem ela: platform_admin, operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| 2 | tela /patios/patios/:yardId: POST /impound-processes/:param/manual-fiscal-documents exige fiscal_documents:issue ou screen:patios:processo:nfse; entram na tela sem ela: operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:74` |
| 2 | tela /patios/patios/:yardId: POST /impound-processes/:param/manual-fiscal-documents/:param/files exige fiscal_documents:issue ou screen:patios:processo:nfse; entram na tela sem ela: operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:91` |
| 2 | tela /patios/patios/:yardId: POST /impound-processes/:param/manual-fiscal-documents/:param/void exige fiscal_documents:issue ou screen:patios:processo:nfse; entram na tela sem ela: operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:80` |
| 2 | tela /patios/patios/:yardId: POST /impound-processes/:param/presentations/:param/notify exige presentation:manage; entram na tela sem ela: platform_admin, operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| 2 | tela /patios/patios/:yardId: POST /impound-processes/:param/reception-documents/confirm exige impound:receive; entram na tela sem ela: field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/processes/processes.service.ts:318` |
| 2 | tela /patios/patios/:yardId: POST /impound-processes/:param/reception-pending exige impound:receive; entram na tela sem ela: field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/processes/processes.service.ts:326` |
| 2 | tela /patios/processos/:processId: POST /impound-processes/:param/charges/:param/nfse exige fiscal_documents:issue ou screen:patios:processo:nfse; entram na tela sem ela: operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:127` |
| 2 | tela /patios/processos/:processId: POST /impound-processes/:param/manual-fiscal-documents exige fiscal_documents:issue ou screen:patios:processo:nfse; entram na tela sem ela: operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:74` |
| 2 | tela /patios/processos/:processId: POST /impound-processes/:param/manual-fiscal-documents/:param/files exige fiscal_documents:issue ou screen:patios:processo:nfse; entram na tela sem ela: operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:91` |
| 2 | tela /patios/processos/:processId: POST /impound-processes/:param/manual-fiscal-documents/:param/void exige fiscal_documents:issue ou screen:patios:processo:nfse; entram na tela sem ela: operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:80` |
| 2 | tela /patios/processos/:processId: POST /impound-processes/:param/presentations/:param/notify exige presentation:manage; entram na tela sem ela: platform_admin, operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| 2 | tela /patios/processos/:processId: POST /impound-processes/:param/reception-documents/confirm exige impound:receive; entram na tela sem ela: field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/processes/processes.service.ts:318` |
| 2 | tela /patios/processos/:processId: POST /impound-processes/:param/reception-pending exige impound:receive; entram na tela sem ela: field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/patios/processes/processes.service.ts:326` |
| 2 | tela /users: POST /tow-drivers/from-user exige tow_drivers:create; entram na tela sem ela: manager, auditor, support (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:68` |
| 2 | tela /work-orders: POST /service-quotes exige service_quotes:create; entram na tela sem ela: field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| 2 | tela /work-orders: POST /work-orders/:param/invoice exige financial_titles:create; entram na tela sem ela: manager, operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/work-orders/financials.service.ts:117` |
| 2 | tela /work-orders/:workOrderId: PATCH /work-orders/:param/checklists exige field_dispatch:create; entram na tela sem ela: finance, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/work-orders/work-orders.service.ts:316` |
| 2 | tela /work-orders/:workOrderId: POST /service-quotes exige service_quotes:create; entram na tela sem ela: field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| 2 | tela /work-orders/:workOrderId: POST /work-orders/:param/invoice exige financial_titles:create; entram na tela sem ela: manager, operator, field_technician, auditor (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/work-orders/financials.service.ts:117` |
| 2 | tela /work-orders/new: PATCH /customers/:param exige customers:update; entram na tela sem ela: operator (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/registry/customers/customers.service.ts:49` |
| 2 | tela /work-orders/new: PATCH /service-catalog/:param exige screen:billing_catalog ou service_catalog:update; entram na tela sem ela: operator (a tela não consulta essa permissão — o botão tende a aparecer e dar 403) | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:93` |

<details><summary>333 informativa(s) (gravidade 4–5)</summary>

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 4 | tela /administrator/settings: PUT /parties/external-lookups/limits/:param exige tenant_settings:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/parties/external-lookup/external-lookup.service.ts:25` |
| 4 | tela /administrator/settings: PUT /tenant-settings/:param exige tenant_settings:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/settings/tenant-settings.service.ts:39` |
| 4 | tela /approvals: POST /approvals/:param/approve exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:69` |
| 4 | tela /approvals: POST /approvals/:param/reject exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:98` |
| 4 | tela /approvals/:approvalId: POST /approvals/:param/approve exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:69` |
| 4 | tela /approvals/:approvalId: POST /approvals/:param/reject exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:98` |
| 4 | tela /cadastros/cidades: PATCH /geographic-codes/:param exige geographic:manage; entram na tela sem ela: manager, operator, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/cities/cities.service.ts:47` |
| 4 | tela /cadastros/cidades: POST /geographic-codes exige geographic:manage; entram na tela sem ela: manager, operator, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/cities/cities.service.ts:38` |
| 4 | tela /cadastros/clientes: PATCH /customers/:param exige customers:update; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/customers/customers.service.ts:49` |
| 4 | tela /cadastros/clientes: POST /customers exige customers:create; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/customers/customers.service.ts:40` |
| 4 | tela /cadastros/equipes: DELETE /teams/:param/members/:param exige teams:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:70` |
| 4 | tela /cadastros/equipes: PATCH /teams/:param exige teams:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:53` |
| 4 | tela /cadastros/equipes: POST /teams exige teams:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:44` |
| 4 | tela /cadastros/equipes: POST /teams/:param/members exige teams:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:62` |
| 4 | tela /cadastros/filiais: DELETE /branches/:param/logo exige branches:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/branches/branches.service.ts:71` |
| 4 | tela /cadastros/filiais: PATCH /branches/:param exige branches:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/branches/branches.service.ts:51` |
| 4 | tela /cadastros/filiais: POST /branches exige branches:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/branches/branches.service.ts:42` |
| 4 | tela /cadastros/filiais: POST /branches/:param/logo exige branches:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/branches/branches.service.ts:65` |
| 4 | tela /cadastros/fornecedores: PATCH /suppliers/:param exige suppliers:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/suppliers/suppliers.service.ts:53` |
| 4 | tela /cadastros/fornecedores: POST /suppliers exige suppliers:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/suppliers/suppliers.service.ts:44` |
| 4 | tela /cadastros/pessoas: PATCH /parties/:param exige parties:update; entram na tela sem ela: manager (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/parties/parties.service.ts:8` |
| 4 | tela /cadastros/pessoas: POST /parties exige parties:create; entram na tela sem ela: manager (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/parties/parties.service.ts:6` |
| 4 | tela /cadastros/pontos-interesse: PATCH /pois/:param exige pois:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/pois/pois.service.ts:49` |
| 4 | tela /cadastros/pontos-interesse: POST /pois exige pois:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/pois/pois.service.ts:40` |
| 4 | tela /cadastros/profissionais: PATCH /operator-profiles/:param exige operator_profiles:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:59` |
| 4 | tela /cadastros/profissionais: POST /operator-profiles exige operator_profiles:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:46` |
| 4 | tela /cadastros/tabelas-valores: PATCH /price-tables/:param exige price_tables:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/price-tables/price-tables.service.ts:53` |
| 4 | tela /cadastros/tabelas-valores: POST /price-tables exige price_tables:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/price-tables/price-tables.service.ts:44` |
| 4 | tela /cadastros/tags: PATCH /tags/:param exige tags:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/tags/tags.service.ts:49` |
| 4 | tela /cadastros/tags: POST /tags exige tags:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/tags/tags.service.ts:40` |
| 4 | tela /cadastros/tipos-veiculo: PATCH /vehicle-types/:param exige vehicle_types:manage; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:61` |
| 4 | tela /cadastros/tipos-veiculo: POST /vehicle-types exige vehicle_types:manage; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:48` |
| 4 | tela /controle/usuarios/sessoes: POST /sessions/:param/revoke exige sessions:revoke; entram na tela sem ela: auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/sessions/sessions.service.ts:45` |
| 4 | tela /dispatch/console: PATCH /authority-removals/:param/triage exige authority_removals:receive; entram na tela sem ela: platform_admin, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/requests/requests.service.ts:29` |
| 4 | tela /dispatch/console: POST /authority-removals/:param/merge exige authority_removals:receive; entram na tela sem ela: platform_admin, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/requests/requests.service.ts:49` |
| 4 | tela /dispatch/console: POST /authority-removals/:param/receive exige authority_removals:receive; entram na tela sem ela: platform_admin, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/requests/requests.service.ts:35` |
| 4 | tela /dispatch/console: PUT /authority-removals/preferences exige authority_removals:read; entram na tela sem ela: platform_admin, field_technician (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/requests/requests.service.ts:72` |
| 4 | tela /finance: DELETE /financial-accounts/:param exige financial_accounts:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:80` |
| 4 | tela /finance: DELETE /financial-entries/:param exige financial_entries:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/entries/financial-entries.service.ts:178` |
| 4 | tela /finance: PATCH /financial-accounts/:param exige financial_accounts:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:73` |
| 4 | tela /finance: PATCH /financial-entries/:param/reconcile exige financial_entries:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/entries/financial-entries.service.ts:110` |
| 4 | tela /finance: POST /cheques/:param/cancel exige cheques:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/entries/financial-entries.service.ts:158` |
| 4 | tela /finance: POST /cheques/:param/unlink-title exige cheques:unlink_title; entram na tela sem ela: manager, finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/entries/financial-entries.service.ts:146` |
| 4 | tela /finance: POST /expense-reports exige expense_report:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:95` |
| 4 | tela /finance: POST /financial-accounts exige financial_accounts:create; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:49` |
| 4 | tela /finance: POST /financial-entries exige financial_entries:create; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/entries/financial-entries.service.ts:65` |
| 4 | tela /finance: POST /financial-entries/:param/reverse exige financial_entries:reverse; entram na tela sem ela: platform_admin, manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/entries/financial-entries.service.ts:167` |
| 4 | tela /finance: POST /financial-title-settlement-batches exige financial_entries:create; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/settlement-batch/settlement-batch.service.ts:49` |
| 4 | tela /finance: POST /financial-titles/:param/pay exige financial_entries:create; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/titles/financial-titles.service.ts:89` |
| 4 | tela /finance: POST /financial-yard-stamps/batches exige financial_titles:update ou financial_entries:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:149` |
| 4 | tela /finance: POST /financial-yard-stamps/batches/:param/apply exige financial_titles:update ou financial_entries:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:208` |
| 4 | tela /finance: POST /financial-yard-stamps/batches/:param/exclude exige financial_titles:update ou financial_entries:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:164` |
| 4 | tela /finance: POST /financial-yard-stamps/batches/:param/undo exige financial_titles:update ou financial_entries:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:213` |
| 4 | tela /finance: POST /suppliers exige suppliers:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/suppliers/suppliers.service.ts:44` |
| 4 | tela /finance/cheques: DELETE /cheques/:param exige cheques:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/cheques/cheques.service.ts:59` |
| 4 | tela /finance/cheques: PATCH /cheques/:param exige cheques:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/cheques/cheques.service.ts:54` |
| 4 | tela /finance/cheques: POST /cheques exige cheques:create; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/cheques/cheques.service.ts:49` |
| 4 | tela /finance/cheques: POST /cheques/:param/bounce exige cheques:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/cheques/cheques.service.ts:86` |
| 4 | tela /finance/cheques: POST /cheques/:param/cancel exige cheques:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/cheques/cheques.service.ts:69` |
| 4 | tela /finance/cheques: POST /cheques/:param/clear exige cheques:update ou financial_entries:create; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/cheques/cheques.service.ts:77` |
| 4 | tela /finance/cheques: POST /cheques/:param/deposit exige cheques:update; entram na tela sem ela: manager, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/cheques/cheques.service.ts:64` |
| 4 | tela /finance/commissions: POST /commissions/policies exige commissions:manage_policy; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/commissions/commissions.service.ts:161` |
| 4 | tela /finance/commissions: POST /commissions/settlements exige commissions:settle; entram na tela sem ela: manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/finance/commissions/commissions.service.ts:114` |
| 4 | tela /inventory: PATCH /cycle-counts/:param/entries/:param exige cycle_counts:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/cycle-counts.service.ts:68` |
| 4 | tela /inventory: PATCH /inventory-items/:param exige inventory_items:update; entram na tela sem ela: operator, finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:79` |
| 4 | tela /inventory: POST /cycle-counts exige cycle_counts:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/cycle-counts.service.ts:53` |
| 4 | tela /inventory: POST /cycle-counts/:param/cancel exige cycle_counts:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/cycle-counts.service.ts:88` |
| 4 | tela /inventory: POST /cycle-counts/:param/close exige cycle_counts:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/cycle-counts.service.ts:78` |
| 4 | tela /inventory: POST /inventory-items exige inventory_items:create; entram na tela sem ela: operator, finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:68` |
| 4 | tela /inventory: POST /inventory-items/abc-recalculate exige inventory_items:update; entram na tela sem ela: operator, finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:90` |
| 4 | tela /inventory: POST /stock-movements exige stock_movements:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:162` |
| 4 | tela /inventory: POST /stock-movements/:param/reverse exige stock_movements:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:237` |
| 4 | tela /inventory/:id: PATCH /inventory-items/:param exige inventory_items:update; entram na tela sem ela: operator, finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:79` |
| 4 | tela /inventory/:id: POST /stock-movements exige stock_movements:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:162` |
| 4 | tela /inventory/:id: POST /stock-movements/:param/reverse exige stock_movements:create; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/inventory/inventory.service.ts:237` |
| 4 | tela /notifications: DELETE /notifications/scheduled/:param exige notifications:create; entram na tela sem ela: finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/notifications/scheduled-notification.service.ts:103` |
| 4 | tela /notifications: POST /notifications/:param/archive exige notifications:update; entram na tela sem ela: auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/notifications/notification.adapter.ts:112` |
| 4 | tela /notifications: POST /notifications/:param/read exige notifications:update; entram na tela sem ela: auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/notifications/notification.adapter.ts:98` |
| 4 | tela /notifications: POST /notifications/fleet-alerts/run exige notifications:update; entram na tela sem ela: auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/notifications/notification.adapter.ts:120` |
| 4 | tela /notifications: POST /notifications/read-all exige notifications:update; entram na tela sem ela: auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/notifications/notification.adapter.ts:105` |
| 4 | tela /notifications: POST /notifications/scheduled exige notifications:create; entram na tela sem ela: finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/notifications/scheduled-notification.service.ts:31` |
| 4 | tela /operations/checklists: PATCH /tenant/checklists/:param exige tenant_checklists:update; entram na tela sem ela: manager, operator, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:52` |
| 4 | tela /operations/checklists: PATCH /tenant/checklists/applicability/:param exige tenant_checklists:update; entram na tela sem ela: manager, operator, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:96` |
| 4 | tela /operations/checklists: POST /tenant/checklists exige tenant_checklists:create; entram na tela sem ela: manager, operator, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:40` |
| 4 | tela /operations/checklists: POST /tenant/checklists/:param/publish exige tenant_checklists:publish; entram na tela sem ela: manager, operator, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:66` |
| 4 | tela /operations/checklists: POST /tenant/checklists/applicability exige tenant_checklists:create; entram na tela sem ela: manager, operator, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:84` |
| 4 | tela /operations/checklists/montagem/:checklistId: PATCH /tenant/checklists/:param exige tenant_checklists:update; entram na tela sem ela: manager, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:52` |
| 4 | tela /operations/checklists/montagem/:checklistId: PATCH /tenant/checklists/applicability/:param exige tenant_checklists:update; entram na tela sem ela: manager, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:96` |
| 4 | tela /operations/checklists/montagem/:checklistId: POST /tenant/checklists exige tenant_checklists:create; entram na tela sem ela: manager, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:40` |
| 4 | tela /operations/checklists/montagem/:checklistId: POST /tenant/checklists/:param/publish exige tenant_checklists:publish; entram na tela sem ela: manager, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:66` |
| 4 | tela /operations/checklists/montagem/:checklistId: POST /tenant/checklists/applicability exige tenant_checklists:create; entram na tela sem ela: manager, finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist.adapter.ts:84` |
| 4 | tela /operations/checklists/vistoria/:runId: POST /mobile/checklist-runs exige checklist_runs:create ou checklist_runs:execute_collection_exception; entram na tela sem ela: finance, inventory, field_technician, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:117` |
| 4 | tela /operations/dispatches: PATCH /operations/dispatches/:param/reassign exige field_dispatch:reassign; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/operations/dispatches/dispatches.service.ts:122` |
| 4 | tela /operations/dispatches: PATCH /operations/dispatches/:param/status exige field_dispatch:update ou field_dispatch:cancel; entram na tela sem ela: auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/operations/dispatches/dispatches.service.ts:111` |
| 4 | tela /operations/dispatches: POST /operations/dispatches exige field_dispatch:create; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/operations/dispatches/dispatches.service.ts:100` |
| 4 | tela /operations/map: POST /operations/dispatches exige field_dispatch:create; entram na tela sem ela: auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/operations/dispatches/dispatches.service.ts:100` |
| 4 | tela /operations/map: POST /work-orders/:param/geocode exige work_orders:update; entram na tela sem ela: auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:333` |
| 4 | tela /operations/quotes: PATCH /service-quotes/:param exige service_quotes:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:66` |
| 4 | tela /operations/quotes: PATCH /service-quotes/:param/status exige service_quotes:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:71` |
| 4 | tela /operations/quotes: POST /service-quotes exige service_quotes:create; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| 4 | tela /operations/quotes: POST /service-quotes/:param/approve exige service_quotes:approve; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:98` |
| 4 | tela /operations/quotes: POST /service-quotes/:param/reject exige service_quotes:approve; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:118` |
| 4 | tela /operations/quotes: POST /service-quotes/:param/share exige service_quotes:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:132` |
| 4 | tela /patios/apresentacoes: PATCH /impound-processes/:param/presentations/:param exige presentation:manage; entram na tela sem ela: platform_admin, operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/presentations/presentations.service.ts:25` |
| 4 | tela /patios/apresentacoes: POST /impound-processes/:param/presentations/:param/complete exige presentation:manage; entram na tela sem ela: platform_admin, operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/presentations/presentations.service.ts:15` |
| 4 | tela /patios/apresentacoes: POST /impound-processes/:param/presentations/:param/notify exige presentation:manage; entram na tela sem ela: platform_admin, operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| 4 | tela /patios/apresentacoes: POST /impound-processes/:param/presentations/:param/void exige presentation:void; entram na tela sem ela: platform_admin, operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/presentations/presentations.service.ts:38` |
| 4 | tela /patios/liberacoes: POST /impound-processes/:param/online-payments/:param/apply-held exige charging:settle ou screen:impound_settlement; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/payments/held-payments.service.ts:20` |
| 4 | tela /patios/liberacoes: POST /impound-processes/:param/release/legacy-billed-period exige charging:settle ou release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/legacy-billing/legacy-billing.service.ts:294` |
| 4 | tela /patios/notificacoes: PATCH /parties/:param/address exige parties:update_address; entram na tela sem ela: manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:194` |
| 4 | tela /patios/notificacoes: POST /impound-processes/:param/notifications/:param/dispatches exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:121` |
| 4 | tela /patios/notificacoes: POST /impound-processes/:param/notifications/:param/dispatches/:param/return exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:131` |
| 4 | tela /patios/notificacoes: POST /impound-processes/:param/notifications/:param/dispatches/:param/void exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:139` |
| 4 | tela /patios/notificacoes: POST /impound-processes/:param/notifications/:param/issue exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| 4 | tela /patios/notificacoes: POST /impound-processes/:param/notifications/:param/letter exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:155` |
| 4 | tela /patios/notificacoes: POST /impound-processes/:param/notifications/:param/waive exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| 4 | tela /patios/patios: PATCH /yard-groups/:param exige yard:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:95` |
| 4 | tela /patios/patios: PATCH /yards/:param exige yard:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:78` |
| 4 | tela /patios/patios: POST /yard-groups exige yard:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:90` |
| 4 | tela /patios/patios: POST /yards exige yard:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:73` |
| 4 | tela /patios/patios/:yardId: DELETE /impound-processes/:param/spot exige impound:allocate; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:571` |
| 4 | tela /patios/patios/:yardId: PATCH /parties/:param/address exige parties:update_address; entram na tela sem ela: manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:116` |
| 4 | tela /patios/patios/:yardId: PATCH /price-tables/yard-sheet-items/:param exige price_tables:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:206` |
| 4 | tela /patios/patios/:yardId: PATCH /yard-areas/:param exige yard:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:136` |
| 4 | tela /patios/patios/:yardId: PATCH /yard-spots/:param exige yard:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:154` |
| 4 | tela /patios/patios/:yardId: PATCH /yards/:param exige yard:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:78` |
| 4 | tela /patios/patios/:yardId: POST /auction-events/:param/lots/:param/withdraw exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:268` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/appraisal exige auction:appraise ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:133` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/attempts exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:121` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/close exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:196` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/default exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:210` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/deserted exige auction:record_result ou auction:reclaim ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:229` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/edicts exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:110` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/eligibility exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:89` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/lot exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:173` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/pickup exige auction:pickup ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:340` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/pickup-authorization exige auction:pickup ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:312` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/pickup-authorizations/:param/replace exige auction:pickup ou impound:transition ou auction:pickup_authorization_revoke; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:326` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/prep exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:163` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/reclaim exige auction:reclaim ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:219` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/reclassify-scrap exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:142` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/reclassify-unrecoverable exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:153` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/relot exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:243` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/sale exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:187` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/settlement exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/settlement/settlement.service.ts:51` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/settlement/claim-balance exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/settlement/settlement.service.ts:65` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/settlement/revert-funset exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/settlement/settlement.service.ts:77` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/auction/withdraw-settled exige auction:reclaim ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:257` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/charges exige charging:create ou screen:impound_charges; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/charges/charges.service.ts:60` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/external-owner-lookup exige parties:external_lookup; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:755` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/hold exige impound:hold; entram na tela sem ela: platform_admin, tenant_admin, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:1040` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/hold/release exige impound:hold; entram na tela sem ela: platform_admin, tenant_admin, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:1051` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/inspection/complete exige impound:inspect; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:356` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/inspection/photos exige screen:patios:processo:fotos ou impound:record_entry_inspection; entram na tela sem ela: auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:382` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/inspection/photos/:param/invalidate exige screen:patios:processo:fotos:invalidar; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:417` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/inspection/versions exige impound:inspect; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:534` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/notifications/:param/dispatches exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:121` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/notifications/:param/dispatches/:param/return exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:131` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/notifications/:param/dispatches/:param/void exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:139` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/notifications/:param/issue exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/notifications/:param/letter exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:155` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/notifications/:param/waive exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/parties exige impound:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:108` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/parties/:param/end exige impound:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:112` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/approve exige release:approve; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:205` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/approve/undo exige release:approve ou release:revert; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:227` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/checks exige release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:189` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/consume exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:265` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/for-repair/return exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:288` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/for-repair/start exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:278` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/recipient exige release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:147` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/revert exige release:revert ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:242` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/start exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:137` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/release/transport exige release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:173` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/spot exige impound:allocate; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:566` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/spot/move exige impound:allocate; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:577` |
| 4 | tela /patios/patios/:yardId: POST /impound-processes/:param/transitions exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/fsm.ts:132` |
| 4 | tela /patios/patios/:yardId: POST /mobile/checklist-runs/:param/reopen exige checklist_runs:reopen; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:216` |
| 4 | tela /patios/patios/:yardId: POST /parties/registry/search exige parties:read; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:122` |
| 4 | tela /patios/patios/:yardId: POST /payouts/yards/:param/recipients exige payouts:manage_rules; entram na tela sem ela: platform_admin, manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/payout-rules.service.ts:80` |
| 4 | tela /patios/patios/:yardId: POST /payouts/yards/:param/recipients/:param/confirm-account exige payouts:manage_rules; entram na tela sem ela: platform_admin, manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/payout-rules.service.ts:84` |
| 4 | tela /patios/patios/:yardId: POST /payouts/yards/:param/rules exige payouts:manage_rules; entram na tela sem ela: platform_admin, manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/payout-rules.service.ts:89` |
| 4 | tela /patios/patios/:yardId: POST /payouts/yards/:param/rules/:param/activate exige payouts:manage_rules; entram na tela sem ela: platform_admin, manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/payout-rules.service.ts:98` |
| 4 | tela /patios/patios/:yardId: POST /payouts/yards/:param/tax-profile exige payouts:manage_rules; entram na tela sem ela: platform_admin, manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yard-tax-profile.service.ts:60` |
| 4 | tela /patios/patios/:yardId: POST /price-tables/yard-sheets exige price_tables:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:186` |
| 4 | tela /patios/patios/:yardId: POST /price-tables/yard-sheets/:param/items exige price_tables:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:201` |
| 4 | tela /patios/patios/:yardId: POST /yard-areas/:param/spots exige yard:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:148` |
| 4 | tela /patios/patios/:yardId: POST /yards exige yard:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:73` |
| 4 | tela /patios/patios/:yardId: POST /yards/:param/areas exige yard:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/yards/yards.service.ts:131` |
| 4 | tela /patios/patios/:yardId: PUT /impound-processes/:param/inspection exige impound:inspect ou impound:record_entry_inspection; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:347` |
| 4 | tela /patios/pedidos: PATCH /authority-removals/:param/triage exige authority_removals:receive; entram na tela sem ela: platform_admin, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/requests/requests.service.ts:29` |
| 4 | tela /patios/pedidos: POST /authority-removals/:param/merge exige authority_removals:receive; entram na tela sem ela: platform_admin, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/requests/requests.service.ts:49` |
| 4 | tela /patios/pedidos: POST /authority-removals/:param/receive exige authority_removals:receive; entram na tela sem ela: platform_admin, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/requests/requests.service.ts:35` |
| 4 | tela /patios/perfis: PATCH /jurisdiction-profiles/:param exige jurisdiction:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/profiles/profiles.service.ts:89` |
| 4 | tela /patios/perfis: POST /jurisdiction-profiles exige jurisdiction:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/profiles/profiles.service.ts:84` |
| 4 | tela /patios/processos: POST /impound-processes exige impound:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:246` |
| 4 | tela /patios/processos: POST /impound-processes/:param/yard-transfers/:param/cancel exige release:approve; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| 4 | tela /patios/processos: POST /impound-processes/:param/yard-transfers/:param/receive exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| 4 | tela /patios/processos/:processId: DELETE /impound-processes/:param/spot exige impound:allocate; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:571` |
| 4 | tela /patios/processos/:processId: PATCH /financial-institutions/:param exige financial_institutions:manage; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/financial-institutions/financial-institutions.service.ts:17` |
| 4 | tela /patios/processos/:processId: PATCH /impound-processes/:param exige impound:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:272` |
| 4 | tela /patios/processos/:processId: PATCH /impound-processes/:param/legal-restrictions/:param exige impound:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:1029` |
| 4 | tela /patios/processos/:processId: PATCH /parties/:param/address exige parties:update_address; entram na tela sem ela: manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:116` |
| 4 | tela /patios/processos/:processId: PATCH /provider-vehicles/:param exige provider_vehicles:update; entram na tela sem ela: manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/fleet/reboques/reboques.service.ts:68` |
| 4 | tela /patios/processos/:processId: POST /auction-events/:param/lots/:param/withdraw exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:268` |
| 4 | tela /patios/processos/:processId: POST /financial-institutions exige financial_institutions:manage; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/financial-institutions/financial-institutions.service.ts:10` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/appraisal exige auction:appraise ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:133` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/attempts exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:121` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/close exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:196` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/default exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:210` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/deserted exige auction:record_result ou auction:reclaim ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:229` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/edicts exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:110` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/eligibility exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:89` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/lot exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:173` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/pickup exige auction:pickup ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:340` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/pickup-authorization exige auction:pickup ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:312` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/pickup-authorizations/:param/replace exige auction:pickup ou impound:transition ou auction:pickup_authorization_revoke; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:326` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/prep exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:163` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/reclaim exige auction:reclaim ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:219` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/reclassify-scrap exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:142` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/reclassify-unrecoverable exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:153` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/relot exige auction:manage ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:243` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/sale exige auction:record_result ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:187` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/settlement exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/settlement/settlement.service.ts:51` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/settlement/claim-balance exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/settlement/settlement.service.ts:65` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/settlement/revert-funset exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/settlement/settlement.service.ts:77` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/auction/withdraw-settled exige auction:reclaim ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/auction/auction.service.ts:257` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/charge-comments exige charging:create ou screen:impound_charges; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/charges/charges.service.ts:85` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/charges exige charging:create ou screen:impound_charges; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/charges/charges.service.ts:60` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/entry-charges exige charging:entry_items ou screen:impound_charges; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/charges/charges.service.ts:37` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/exits exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/yard-transfers.service.ts:42` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/external-owner-lookup exige parties:external_lookup; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:755` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/external-vehicle-lookup exige parties:external_lookup; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:739` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/hold exige impound:hold; entram na tela sem ela: platform_admin, tenant_admin, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:1040` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/hold/release exige impound:hold; entram na tela sem ela: platform_admin, tenant_admin, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:1051` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/inspection/complete exige impound:inspect; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:356` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/inspection/photos exige screen:patios:processo:fotos ou impound:record_entry_inspection; entram na tela sem ela: auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:382` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/inspection/photos/:param/invalidate exige screen:patios:processo:fotos:invalidar; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:417` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/inspection/versions exige impound:inspect; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:549` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/judicial-exit exige impound:transition ou release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:925` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/notifications/:param/dispatches exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:121` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/notifications/:param/dispatches/:param/return exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:131` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/notifications/:param/dispatches/:param/void exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:139` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/notifications/:param/issue exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/notifications/:param/letter exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:155` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/notifications/:param/waive exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/parties exige impound:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:108` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/parties/:param/end exige impound:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:112` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/received-documents exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:211` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/received-documents/:param/void exige impound:notify; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/notifications/notifications.service.ts:216` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/reentry exige impound:create ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:1078` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/approve exige release:approve; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:205` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/approve/undo exige release:approve ou release:revert; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:227` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/checks exige release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:189` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/consume exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:265` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/for-repair/return exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:288` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/for-repair/start exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:278` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/recipient exige release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:147` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/revert exige release:revert ou impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:242` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/start exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:137` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/release/transport exige release:process; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/release/release.service.ts:173` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/spot exige impound:allocate; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:566` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/spot/move exige impound:allocate; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:577` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/transitions exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/fsm.ts:132` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/void exige impound:void; entram na tela sem ela: platform_admin, tenant_admin, manager, operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:1066` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/yard-transfers/:param/cancel exige release:approve; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| 4 | tela /patios/processos/:processId: POST /impound-processes/:param/yard-transfers/:param/receive exige impound:transition; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| 4 | tela /patios/processos/:processId: POST /parties/registry/search exige parties:read; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:122` |
| 4 | tela /patios/processos/:processId: PUT /impound-processes/:param/inspection exige impound:inspect ou impound:record_entry_inspection; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/processes.service.ts:347` |
| 4 | tela /patios/processos/:processId: PUT /impound-processes/:param/service-order-link exige impound:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/patios/processes/service-order-link.service.ts:65` |
| 4 | tela /patios/tarifas: PATCH /price-tables/:param exige price_tables:update; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/price-tables/price-tables.service.ts:53` |
| 4 | tela /patios/tarifas: POST /price-tables exige price_tables:create; entram na tela sem ela: operator, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/price-tables/price-tables.service.ts:44` |
| 4 | tela /users: DELETE /users/:param/organization-view exige users:grant_organization_view; entram na tela sem ela: platform_admin, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:237` |
| 4 | tela /users: PATCH /users/:param exige users.manage; entram na tela sem ela: manager, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:227` |
| 4 | tela /users: POST /auth/users/:param/invite exige users.manage; entram na tela sem ela: manager, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:203` |
| 4 | tela /users: POST /auth/users/:param/reset-password exige users.manage; entram na tela sem ela: manager, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:192` |
| 4 | tela /users: POST /auth/users/:param/reset-second-factor exige users.manage; entram na tela sem ela: manager, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:210` |
| 4 | tela /users: POST /impound-late-entry-grants exige late_entry:grant; entram na tela sem ela: auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:109` |
| 4 | tela /users: POST /users exige users.manage; entram na tela sem ela: manager, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:152` |
| 4 | tela /users: POST /users/access-grants exige users.manage; entram na tela sem ela: manager, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:171` |
| 4 | tela /users: PUT /users/:param/access-scope exige users.manage; entram na tela sem ela: manager, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:264` |
| 4 | tela /users: PUT /users/:param/organization-view exige users:grant_organization_view; entram na tela sem ela: platform_admin, auditor, support (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/users/users.service.ts:237` |
| 4 | tela /work-orders: DELETE /work-orders/:param/attachments/:param exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/attachments.service.ts:84` |
| 4 | tela /work-orders: DELETE /work-orders/:param/comments/:param exige work_orders:comment; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/comments.service.ts:67` |
| 4 | tela /work-orders: DELETE /work-orders/:param/financial-items/:param exige work_order_financials:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/financials.service.ts:103` |
| 4 | tela /work-orders: PATCH /operations/dispatches/:param/status exige field_dispatch:update ou field_dispatch:cancel; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/operations/dispatches/dispatches.service.ts:111` |
| 4 | tela /work-orders: PATCH /service-quotes/:param exige service_quotes:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:66` |
| 4 | tela /work-orders: PATCH /work-orders/:param/checklists exige field_dispatch:create; entram na tela sem ela: finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:316` |
| 4 | tela /work-orders: PATCH /work-orders/:param/comments/:param exige work_orders:comment; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/comments.service.ts:54` |
| 4 | tela /work-orders: PATCH /work-orders/:param/financial-items/:param exige work_order_financials:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/financials.service.ts:90` |
| 4 | tela /work-orders: PATCH /work-orders/:param/mileage exige work_orders:mileage_correct; entram na tela sem ela: finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:298` |
| 4 | tela /work-orders: PATCH /work-orders/:param/status exige work_orders:status; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:195` |
| 4 | tela /work-orders: PATCH /work-orders/:param/yard exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:130` |
| 4 | tela /work-orders: POST /approvals/:param/approve exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:69` |
| 4 | tela /work-orders: POST /approvals/:param/reject exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:98` |
| 4 | tela /work-orders: POST /service-quotes/:param/approve exige service_quotes:approve; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:98` |
| 4 | tela /work-orders: POST /service-quotes/:param/reject exige service_quotes:approve; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:118` |
| 4 | tela /work-orders: POST /service-quotes/:param/share exige service_quotes:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:132` |
| 4 | tela /work-orders: POST /work-orders/:param/attachments exige work_orders:create ou work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/attachments.service.ts:44` |
| 4 | tela /work-orders: POST /work-orders/:param/cancel exige work_orders:cancel; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:233` |
| 4 | tela /work-orders: POST /work-orders/:param/comments exige work_orders:comment; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/comments.service.ts:37` |
| 4 | tela /work-orders: POST /work-orders/:param/duplicate exige work_orders:create; entram na tela sem ela: finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:256` |
| 4 | tela /work-orders: POST /work-orders/:param/financial-items exige work_order_financials:create; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/financials.service.ts:46` |
| 4 | tela /work-orders: POST /work-orders/:param/geocode exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:69` |
| 4 | tela /work-orders: POST /work-orders/:param/geocode-destination exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:84` |
| 4 | tela /work-orders/:workOrderId: DELETE /work-orders/:param/attachments/:param exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/attachments.service.ts:84` |
| 4 | tela /work-orders/:workOrderId: DELETE /work-orders/:param/comments/:param exige work_orders:comment; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/comments.service.ts:67` |
| 4 | tela /work-orders/:workOrderId: DELETE /work-orders/:param/financial-items/:param exige work_order_financials:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/financials.service.ts:103` |
| 4 | tela /work-orders/:workOrderId: PATCH /service-quotes/:param exige service_quotes:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:66` |
| 4 | tela /work-orders/:workOrderId: PATCH /work-orders/:param/comments/:param exige work_orders:comment; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/comments.service.ts:54` |
| 4 | tela /work-orders/:workOrderId: PATCH /work-orders/:param/financial-items/:param exige work_order_financials:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/financials.service.ts:90` |
| 4 | tela /work-orders/:workOrderId: PATCH /work-orders/:param/mileage exige work_orders:mileage_correct; entram na tela sem ela: finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:298` |
| 4 | tela /work-orders/:workOrderId: PATCH /work-orders/:param/yard exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:130` |
| 4 | tela /work-orders/:workOrderId: POST /approvals/:param/approve exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:69` |
| 4 | tela /work-orders/:workOrderId: POST /approvals/:param/reject exige work_orders:approve; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/approval.service.ts:98` |
| 4 | tela /work-orders/:workOrderId: POST /service-quotes/:param/approve exige service_quotes:approve; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:98` |
| 4 | tela /work-orders/:workOrderId: POST /service-quotes/:param/reject exige service_quotes:approve; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:118` |
| 4 | tela /work-orders/:workOrderId: POST /service-quotes/:param/share exige service_quotes:update; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:132` |
| 4 | tela /work-orders/:workOrderId: POST /work-orders/:param/attachments exige work_orders:create ou work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/attachments.service.ts:44` |
| 4 | tela /work-orders/:workOrderId: POST /work-orders/:param/cancel exige work_orders:cancel; entram na tela sem ela: operator, finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:233` |
| 4 | tela /work-orders/:workOrderId: POST /work-orders/:param/comments exige work_orders:comment; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/comments.service.ts:37` |
| 4 | tela /work-orders/:workOrderId: POST /work-orders/:param/duplicate exige work_orders:create; entram na tela sem ela: finance, field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/work-orders.service.ts:256` |
| 4 | tela /work-orders/:workOrderId: POST /work-orders/:param/financial-items exige work_order_financials:create; entram na tela sem ela: field_technician, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/financials.service.ts:46` |
| 4 | tela /work-orders/:workOrderId: POST /work-orders/:param/geocode exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:69` |
| 4 | tela /work-orders/:workOrderId: POST /work-orders/:param/geocode-destination exige work_orders:update; entram na tela sem ela: finance, auditor (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:84` |
| 4 | tela /work-orders/new: DELETE /teams/:param/members/:param exige teams:update; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:70` |
| 4 | tela /work-orders/new: PATCH /teams/:param exige teams:update; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:53` |
| 4 | tela /work-orders/new: PATCH /vehicles/:param exige vehicles:update ou screen:registry.vehicles; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/vehicles/vehicles.service.ts:49` |
| 4 | tela /work-orders/new: POST /customers exige customers:create; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/customers/customers.service.ts:40` |
| 4 | tela /work-orders/new: POST /service-catalog exige screen:billing_catalog ou service_catalog:create; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:84` |
| 4 | tela /work-orders/new: POST /teams exige teams:create; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:44` |
| 4 | tela /work-orders/new: POST /teams/:param/members exige teams:update; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/teams/teams.service.ts:62` |
| 4 | tela /work-orders/new: POST /vehicles exige vehicles:create ou screen:registry.vehicles; entram na tela sem ela: operator (a tela consulta essa permissão — esconde-fino provável) | `frontend/src/modules/registry/vehicles/vehicles.service.ts:40` |

</details>

### (c) Rota do backend que muda dado e não grava evento de auditoria — 62

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 2 | DELETE /api/v1/platform/billing/tenants/:tenantId/subscription muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:186` |
| 2 | DELETE /api/v1/platform/tenants/:tenantId/fleet-access/:userId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/platform/platform.routes.ts:338` |
| 2 | PATCH /api/v1/expense-reports/:reportId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/expense-management/expense-management.routes.ts:112` |
| 2 | PATCH /api/v1/parties/:partyId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | PATCH /api/v1/parties/:partyId/address muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party-address.routes.ts:15` |
| 2 | PATCH /api/v1/platform/billing/additional-services/:code muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:59` |
| 2 | PATCH /api/v1/platform/billing/plans/:planId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:126` |
| 2 | PATCH /api/v1/platform/tenants/:tenantId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/platform/platform.routes.ts:239` |
| 2 | PATCH /api/v1/tenant/checklists/applicability/:ruleId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/checklists/checklist.routes.ts:84` |
| 2 | PATCH /api/v1/yard-cash-sessions/cash-out-limit muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/financial-cash-sessions/cash-out.routes.ts:58` |
| 2 | PATCH /api/v1/yard-groups/:groupId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/yard/yard-group.routes.ts:39` |
| 2 | POST /api/v1/auth/mfa/challenge/enroll muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/auth/routes/auth.routes.ts:1083` |
| 2 | POST /api/v1/auth/mfa/enroll muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/auth/routes/auth.routes.ts:1143` |
| 2 | POST /api/v1/authority-credentials/:credentialId/rotate-password muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/authority/authority-credential.routes.ts:54` |
| 2 | POST /api/v1/authority-removals/:callId/claim muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/authority/authority-removal-queue.routes.ts:43` |
| 2 | POST /api/v1/billing/subscription/additional-service-requests muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/subscription-billing/subscription-billing.tenant.routes.ts:80` |
| 2 | POST /api/v1/expense-reports/:reportId/manager-approval muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/expense-management/expense-management.routes.ts:136` |
| 2 | POST /api/v1/financial-title-settlement-batches/preview muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/financial-entries/financial-settlement-batch.routes.ts:23` |
| 2 | POST /api/v1/financial-titles/:financialTitleId/classification muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/financial-titles/financial-title.routes.ts:96` |
| 2 | POST /api/v1/financial-titles/installments/preview muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/financial-titles/financial-title.routes.ts:60` |
| 2 | POST /api/v1/financial-yard-stamps/batches/:batchId/exclude muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:38` |
| 2 | POST /api/v1/fines/payable-review muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/fines/fine.routes.ts:63` |
| 2 | POST /api/v1/fuel-logs/payable-review muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/fuel-logs/fuel-log.routes.ts:76` |
| 2 | POST /api/v1/impound-processes/:processId/external-owner-lookup muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | POST /api/v1/impound-processes/:processId/parties/:roleId/end muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/process-party.routes.ts:27` |
| 2 | POST /api/v1/legacy-import/batches/:batchId/reconciliation/m10 muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/legacy-import/reconciliation.routes.ts:32` |
| 2 | POST /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/legacy-import/rollback.routes.ts:41` |
| 2 | POST /api/v1/legacy-import/media-uploads muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/legacy-import/legacy-media-upload.routes.ts:45` |
| 2 | POST /api/v1/maintenance-orders/payable-review muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/maintenance-orders/maintenance-order.routes.ts:76` |
| 2 | POST /api/v1/mobile/sync/evidence-actions muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/mobile/mobile.routes.ts:292` |
| 2 | POST /api/v1/mobile/sync/inventory-actions muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/mobile/mobile.routes.ts:257` |
| 2 | POST /api/v1/notifications/:notificationId/archive muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/notifications/notification.routes.ts:141` |
| 2 | POST /api/v1/notifications/:notificationId/read muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/notifications/notification.routes.ts:125` |
| 2 | POST /api/v1/notifications/read-all muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/notifications/notification.routes.ts:133` |
| 2 | POST /api/v1/operations/map/routes muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/geo-routing/geo-routing.routes.ts:20` |
| 2 | POST /api/v1/parties muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | POST /api/v1/parties/:partyId/bank-accounts muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | POST /api/v1/parties/authorized-transporters muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | POST /api/v1/parties/bank-accounts/:accountId/confirm muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | POST /api/v1/parties/registry/search muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | POST /api/v1/payouts/yards/:yardId/tax-profile muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/payouts/payout.routes.ts:44` |
| 2 | POST /api/v1/platform/billing/additional-services muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:50` |
| 2 | POST /api/v1/platform/billing/plans muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:116` |
| 2 | POST /api/v1/platform/billing/reconciliations/:id/decision muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.ts:37` |
| 2 | POST /api/v1/platform/cloud-cost-allocations/runs muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:41` |
| 2 | POST /api/v1/platform/cloud-costs/imports/manual-csv muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/cloud-costs/aws-cur.routes.ts:34` |
| 2 | POST /api/v1/purchase-orders/:purchaseOrderId/receive muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/purchase-orders/purchase-order.routes.ts:21` |
| 2 | POST /api/v1/tenant/checklists/applicability muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/checklists/checklist.routes.ts:76` |
| 2 | POST /api/v1/users/access-grants muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/core-saas/routes/users.routes.ts:288` |
| 2 | POST /api/v1/work-orders/field-vehicle/resolve-qr muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/work-orders/work-order.routes.ts:130` |
| 2 | POST /api/v1/yard-groups muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/yard/yard-group.routes.ts:29` |
| 2 | POST /portal/v1/authority-mobile/bootstrap muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/authority/authority-mobile.routes.ts:120` |
| 2 | POST /portal/v1/authority-mobile/location/address muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/authority/authority-mobile.routes.ts:139` |
| 2 | POST /portal/v1/authority-mobile/logout muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/authority/authority-mobile.routes.ts:131` |
| 2 | POST /portal/v1/authority-mobile/removals/:photoTargetRef/photos muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/authority/authority-mobile.routes.ts:202` |
| 2 | PUT /api/v1/authority-removals/preferences muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/authority/authority-removal-queue.routes.ts:33` |
| 2 | PUT /api/v1/parties/external-lookups/limits/:userId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | PUT /api/v1/parties/legal-entities/organization/:partyId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | PUT /api/v1/parties/process-filters/preferences muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | PUT /api/v1/parties/registry/preferences muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/parties/party.routes.ts:20` |
| 2 | PUT /api/v1/platform/tenants/:tenantId/fleet-access/:userId muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/platform/platform.routes.ts:331` |
| 2 | PUT /api/v1/users/:userId/access-scope muda dado e nenhum evento de auditoria foi achado no caminho do handler (cadeia lida inteira) | `src/modules/core-saas/routes/users.routes.ts:514` |

### (d) Chamada do front para rota inexistente / rota do backend sem tela — 279

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 1 | GET /provider-assignments não existe no backend (usado por /administrator/settings/integrations) | `frontend/src/modules/settings/provider-connections.service.ts:61` |
| 1 | GET /provider-change-requests não existe no backend (usado por /administrator/settings/integrations) | `frontend/src/modules/settings/provider-connections.service.ts:74` |
| 1 | item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Cobranças" aponta para /finance?aba=rec, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Contas antigas" aponta para /legacy-import/holds?vista=contas, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Contas antigas" aponta para /legacy-import/holds?vista=contas, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Contas antigas" aponta para /legacy-import/holds?vista=contas, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Contas antigas" aponta para /legacy-import/holds?vista=contas, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Pagamentos" aponta para /finance?aba=pag, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Pagamentos" aponta para /finance?aba=pag, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Pagamentos" aponta para /finance?aba=pag, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Pagamentos" aponta para /finance?aba=pag, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | item de menu "Pagamentos" aponta para /finance?aba=pag, que não tem rota no App.tsx | `frontend/src/layouts/appSidebarNav.ts:278` |
| 1 | PATCH /expense-policies não existe no backend (usado por /finance) | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:88` |
| 1 | PATCH /letter-cadastros/authority-seals não existe no backend (usado por /patios/notificacoes) | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:97` |
| 1 | POST /expense-policies/:param não existe no backend (usado por /finance) | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:88` |
| 1 | POST /letter-cadastros/authority-seals/:param não existe no backend (usado por /patios/notificacoes) | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:97` |
| 1 | POST /parties/:param/unmerge não existe no backend (usado por /cadastros/pessoas) | `frontend/src/modules/registry/parties/parties.service.ts:14` |
| 1 | POST /parties/merges não existe no backend (usado por /cadastros/pessoas) | `frontend/src/modules/registry/parties/parties.service.ts:13` |
| 1 | POST /parties/similar não existe no backend (usado por /cadastros/pessoas) | `frontend/src/modules/registry/parties/parties.service.ts:15` |
| 1 | POST /provider-assignments não existe no backend (usado por /administrator/settings/integrations) | `frontend/src/modules/settings/provider-connections.service.ts:65` |
| 1 | POST /provider-assignments/end não existe no backend (usado por /administrator/settings/integrations) | `frontend/src/modules/settings/provider-connections.service.ts:69` |
| 1 | POST /provider-change-requests não existe no backend (usado por /administrator/settings/integrations) | `frontend/src/modules/settings/provider-connections.service.ts:78` |
| 1 | POST /provider-change-requests/:param/cancel não existe no backend (usado por /administrator/settings/integrations) | `frontend/src/modules/settings/provider-connections.service.ts:88` |
| 1 | POST /provider-change-requests/:param/confirm não existe no backend (usado por /administrator/settings/integrations) | `frontend/src/modules/settings/provider-connections.service.ts:82` |

<details><summary>251 informativa(s) (gravidade 4–5)</summary>

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 4 | DELETE /api/v1/auth/identity-links/:id não é chamada por nenhuma tela web | `src/modules/auth/routes/identity-links.routes.ts:110` |
| 4 | DELETE /api/v1/letter-cadastros/auctioneers/:id não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:19` |
| 4 | DELETE /api/v1/letter-cadastros/authority-seals/:id não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:27` |
| 4 | DELETE /api/v1/letter-cadastros/signatories/:id não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:23` |
| 4 | DELETE /api/v1/platform/billing/economic-groups/:groupId/managers/:managerId não é chamada por nenhuma tela web | `src/modules/subscription-billing/economic-groups/economic-group-managers.routes.ts:41` |
| 4 | DELETE /api/v1/platform/billing/tenants/:tenantId/subscription não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:186` |
| 4 | DELETE /api/v1/service-quotes/:serviceQuoteId/items/:itemId não é chamada por nenhuma tela web | `src/modules/service-quote-items/service-quote-item.routes.ts:60` |
| 4 | DELETE /api/v1/users/:userId/email-change não é chamada por nenhuma tela web | `src/modules/core-saas/routes/users.routes.ts:327` |
| 4 | GET /api/v1/auth/identity-links não é chamada por nenhuma tela web | `src/modules/auth/routes/identity-links.routes.ts:42` |
| 4 | GET /api/v1/authority-removals/:callId/handoff não é chamada por nenhuma tela web | `src/modules/authority/authority-removal-queue.routes.ts:36` |
| 4 | GET /api/v1/authority-removals/claims não é chamada por nenhuma tela web | `src/modules/authority/authority-removal-queue.routes.ts:34` |
| 4 | GET /api/v1/authority-units/:unitId não é chamada por nenhuma tela web | `src/modules/authority/authority-unit.routes.ts:49` |
| 4 | GET /api/v1/commissions/basis-events não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:50` |
| 4 | GET /api/v1/commissions/mine/overview não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:177` |
| 4 | GET /api/v1/commissions/overview não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:161` |
| 4 | GET /api/v1/commissions/payees não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:169` |
| 4 | GET /api/v1/commissions/payees/:userId/overview não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:185` |
| 4 | GET /api/v1/commissions/policies não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:34` |
| 4 | GET /api/v1/commissions/rates não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:128` |
| 4 | GET /api/v1/commissions/rates/mine não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:120` |
| 4 | GET /api/v1/commissions/rates/payees/:userId/history não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:144` |
| 4 | GET /api/v1/commissions/statements não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:83` |
| 4 | GET /api/v1/cost-centers/:costCenterId não é chamada por nenhuma tela web | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:48` |
| 4 | GET /api/v1/creation-requirements não é chamada por nenhuma tela web | `src/modules/creation-requirements/creation-requirements.routes.ts:35` |
| 4 | GET /api/v1/document-types/:documentTypeId não é chamada por nenhuma tela web | `src/modules/document-types/document-types.routes.ts:48` |
| 4 | GET /api/v1/expense-reports/:reportId não é chamada por nenhuma tela web | `src/modules/expense-management/expense-management.routes.ts:101` |
| 4 | GET /api/v1/external-consultation-credentials não é chamada por nenhuma tela web | `src/modules/external-vehicle-status/external-credential.routes.ts:17` |
| 4 | GET /api/v1/faq/:faqId não é chamada por nenhuma tela web | `src/modules/support/faq/faq.routes.ts:40` |
| 4 | GET /api/v1/financial-cash-sessions/current não é chamada por nenhuma tela web | `src/modules/financial-cash-sessions/financial-cash-session.routes.ts:18` |
| 4 | GET /api/v1/financial-categories/:financialCategoryId não é chamada por nenhuma tela web | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:67` |
| 4 | GET /api/v1/financial-institutions/:financialInstitutionId não é chamada por nenhuma tela web | `src/modules/financial-institutions/financial-institution.routes.ts:49` |
| 4 | GET /api/v1/financial-title-settlement-batches não é chamada por nenhuma tela web | `src/modules/financial-entries/financial-settlement-batch.routes.ts:28` |
| 4 | GET /api/v1/financial-title-settlement-batches/:settlementBatchId não é chamada por nenhuma tela web | `src/modules/financial-entries/financial-settlement-batch.routes.ts:33` |
| 4 | GET /api/v1/fuel-logs/fleet-consumption não é chamada por nenhuma tela web | `src/modules/fuel-logs/fuel-log.routes.ts:67` |
| 4 | GET /api/v1/fuel-logs/summary não é chamada por nenhuma tela web | `src/modules/fuel-logs/fuel-log.routes.ts:49` |
| 4 | GET /api/v1/geographic-codes/:codeId não é chamada por nenhuma tela web | `src/modules/registry/geographic-codes/geographic-code.routes.ts:46` |
| 4 | GET /api/v1/health não é chamada por nenhuma tela web | `src/routes/health.routes.ts:19` |
| 4 | GET /api/v1/health/worker não é chamada por nenhuma tela web | `src/routes/health.routes.ts:79` |
| 4 | GET /api/v1/holidays não é chamada por nenhuma tela web | `src/modules/holidays/holidays.routes.ts:32` |
| 4 | GET /api/v1/holidays/:holidayId não é chamada por nenhuma tela web | `src/modules/holidays/holidays.routes.ts:48` |
| 4 | GET /api/v1/impound-processes/:processId/charges não é chamada por nenhuma tela web | `src/modules/charging/charge.routes.ts:99` |
| 4 | GET /api/v1/impound-processes/:processId/charges/:chargeId/nfse não é chamada por nenhuma tela web | `src/modules/fiscal/fiscal.routes.ts:68` |
| 4 | GET /api/v1/impound-processes/:processId/documents/:documentId/versions não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:845` |
| 4 | GET /api/v1/impound-processes/:processId/documents/:documentId/versions/:version não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:856` |
| 4 | GET /api/v1/impound-processes/:processId/fiscal-documents não é chamada por nenhuma tela web | `src/modules/fiscal/fiscal.routes.ts:160` |
| 4 | GET /api/v1/impound-processes/:processId/inspection/photos/:photoId/download não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:311` |
| 4 | GET /api/v1/impound-processes/:processId/legacy-inspection-confirmation não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:552` |
| 4 | GET /api/v1/impound-processes/:processId/legacy-photos/:photoId/file não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:90` |
| 4 | GET /api/v1/impound-processes/:processId/legal-restrictions não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:502` |
| 4 | GET /api/v1/impound-processes/:processId/presentations/:presentationId não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:199` |
| 4 | GET /api/v1/impound-processes/spot-options não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:283` |
| 4 | GET /api/v1/insurance-policies/payable-review não é chamada por nenhuma tela web | `src/modules/insurance-policies/insurance-policy.routes.ts:54` |
| 4 | GET /api/v1/legacy-archive/export não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:80` |
| 4 | GET /api/v1/legacy-archive/payouts/:groupId não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:69` |
| 4 | GET /api/v1/legacy-archive/processes/:processId/media/:attachmentId/file não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:78` |
| 4 | GET /api/v1/legacy-archive/records/:recordId/attachments não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:57` |
| 4 | GET /api/v1/legacy-archive/records/:recordId/attachments/:attachmentId/file não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:58` |
| 4 | GET /api/v1/legacy-import/batches/:batchId/reconciliation não é chamada por nenhuma tela web | `src/modules/legacy-import/reconciliation.routes.ts:26` |
| 4 | GET /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId não é chamada por nenhuma tela web | `src/modules/legacy-import/rollback.routes.ts:28` |
| 4 | GET /api/v1/legacy-import/user-reactivation-acceptance/:batchId não é chamada por nenhuma tela web | `src/modules/legacy-import/legacy-user-reactivation.routes.ts:80` |
| 4 | GET /api/v1/maintenance-orders/:maintenanceOrderId/items não é chamada por nenhuma tela web | `src/modules/maintenance-orders/maintenance-order.routes.ts:116` |
| 4 | GET /api/v1/me/vehicle-margins não é chamada por nenhuma tela web | `src/modules/auth/routes/me.routes.ts:134` |
| 4 | GET /api/v1/notifications/scheduled/:scheduledNotificationId não é chamada por nenhuma tela web | `src/modules/notifications/notification.routes.ts:82` |
| 4 | GET /api/v1/operations/dispatches/:dispatchId/timeline não é chamada por nenhuma tela web | `src/modules/field-dispatch/field-dispatch.routes.ts:61` |
| 4 | GET /api/v1/operations/field-events/health não é chamada por nenhuma tela web | `src/modules/field-ops-realtime/field-ops-realtime.routes.ts:24` |
| 4 | GET /api/v1/parties não é chamada por nenhuma tela web | `src/modules/parties/party.routes.ts:20` |
| 4 | GET /api/v1/parties/:partyId/bank-accounts não é chamada por nenhuma tela web | `src/modules/parties/party.routes.ts:20` |
| 4 | GET /api/v1/parties/bank-accounts/:accountId/events não é chamada por nenhuma tela web | `src/modules/parties/party.routes.ts:20` |
| 4 | GET /api/v1/parties/legal-entities/organization não é chamada por nenhuma tela web | `src/modules/parties/party.routes.ts:20` |
| 4 | GET /api/v1/payouts/reconciliation/:intentId não é chamada por nenhuma tela web | `src/modules/payouts/payout.routes.ts:57` |
| 4 | GET /api/v1/platform/billing/additional-services não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:41` |
| 4 | GET /api/v1/platform/billing/credits não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:497` |
| 4 | GET /api/v1/platform/billing/economic-groups/:groupId não é chamada por nenhuma tela web | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:45` |
| 4 | GET /api/v1/platform/billing/economic-groups/:groupId/history não é chamada por nenhuma tela web | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:91` |
| 4 | GET /api/v1/platform/billing/economic-groups/:groupId/managers não é chamada por nenhuma tela web | `src/modules/subscription-billing/economic-groups/economic-group-managers.routes.ts:14` |
| 4 | GET /api/v1/platform/billing/fx-rates não é chamada por nenhuma tela web | `src/modules/subscription-billing/fx-rates/fx-rates.routes.ts:19` |
| 4 | GET /api/v1/platform/billing/invoices/backlog não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:465` |
| 4 | GET /api/v1/platform/billing/outbox não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:583` |
| 4 | GET /api/v1/platform/billing/overview não é chamada por nenhuma tela web | `src/modules/subscription-billing/overview/overview.routes.ts:22` |
| 4 | GET /api/v1/platform/billing/plans/:planId não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:95` |
| 4 | GET /api/v1/platform/billing/plans/:planId/versions não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:106` |
| 4 | GET /api/v1/platform/billing/plans/summary não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:85` |
| 4 | GET /api/v1/platform/billing/providers não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:80` |
| 4 | GET /api/v1/platform/billing/providers/:provider não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:89` |
| 4 | GET /api/v1/platform/billing/providers/:provider/tariffs não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:267` |
| 4 | GET /api/v1/platform/billing/reconciliations/:id não é chamada por nenhuma tela web | `src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.ts:29` |
| 4 | GET /api/v1/platform/billing/statements não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:228` |
| 4 | GET /api/v1/platform/billing/statements/:statementId não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:259` |
| 4 | GET /api/v1/platform/billing/statements/:statementId/charges não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:339` |
| 4 | GET /api/v1/platform/billing/tenants/:tenantId/subscription/history não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:163` |
| 4 | GET /api/v1/platform/billing/tenants/:tenantId/usage não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:199` |
| 4 | GET /api/v1/platform/cloud-cost-allocations/runs não é chamada por nenhuma tela web | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:21` |
| 4 | GET /api/v1/platform/cloud-cost-allocations/runs/:runId não é chamada por nenhuma tela web | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:31` |
| 4 | GET /api/v1/platform/cloud-cost-allocations/runs/:runId/tenant-allocations não é chamada por nenhuma tela web | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:61` |
| 4 | GET /api/v1/platform/cloud-cost-allocations/summary não é chamada por nenhuma tela web | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:74` |
| 4 | GET /api/v1/platform/cloud-costs/imports não é chamada por nenhuma tela web | `src/modules/cloud-costs/aws-cur.routes.ts:12` |
| 4 | GET /api/v1/platform/cloud-costs/imports/:importId não é chamada por nenhuma tela web | `src/modules/cloud-costs/aws-cur.routes.ts:23` |
| 4 | GET /api/v1/platform/cloud-costs/line-items não é chamada por nenhuma tela web | `src/modules/cloud-costs/aws-cur.routes.ts:76` |
| 4 | GET /api/v1/platform/cloud-costs/summary não é chamada por nenhuma tela web | `src/modules/cloud-costs/aws-cur.routes.ts:87` |
| 4 | GET /api/v1/platform/cloud-usage/summary não é chamada por nenhuma tela web | `src/modules/cloud-usage/cloud-usage.routes.ts:12` |
| 4 | GET /api/v1/platform/cloud-usage/tenants/:tenantId/daily não é chamada por nenhuma tela web | `src/modules/cloud-usage/cloud-usage.routes.ts:35` |
| 4 | GET /api/v1/platform/tenants/:tenantId/payout-share-rate não é chamada por nenhuma tela web | `src/modules/platform/platform.routes.ts:430` |
| 4 | GET /api/v1/platform/vehicle-margins não é chamada por nenhuma tela web | `src/modules/platform/platform.routes.ts:486` |
| 4 | GET /api/v1/professional-statements/:groupId não é chamada por nenhuma tela web | `src/modules/professional-statements/professional-statement.routes.ts:58` |
| 4 | GET /api/v1/purchase-orders/:purchaseOrderId não é chamada por nenhuma tela web | `src/modules/purchase-orders/purchase-order.routes.ts:17` |
| 4 | GET /api/v1/purchase-quotes/shared/:token não é chamada por nenhuma tela web | `src/modules/purchase-quotes/purchase-quote.routes.ts:131` |
| 4 | GET /api/v1/reference-documents não é chamada por nenhuma tela web | `src/modules/support/documents/reference-document.routes.ts:26` |
| 4 | GET /api/v1/reference-documents/:documentId não é chamada por nenhuma tela web | `src/modules/support/documents/reference-document.routes.ts:34` |
| 4 | GET /api/v1/reports/billing/export não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:50` |
| 4 | GET /api/v1/reports/billing/exports/:exportJobId não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:53` |
| 4 | GET /api/v1/reports/notification-edicts não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:94` |
| 4 | GET /api/v1/reports/notification-edicts/print não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:98` |
| 4 | GET /api/v1/reports/process-movements/export não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:67` |
| 4 | GET /api/v1/reports/process-movements/exports/:exportJobId não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:68` |
| 4 | GET /api/v1/reports/release-queue/export não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:73` |
| 4 | GET /api/v1/reports/release-queue/exports/:exportJobId não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:76` |
| 4 | GET /api/v1/reports/removals/export não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:71` |
| 4 | GET /api/v1/reports/removals/exports/:exportJobId não é chamada por nenhuma tela web | `src/modules/reports/report.routes.ts:72` |
| 4 | GET /api/v1/roles/:role não é chamada por nenhuma tela web | `src/modules/core-saas/routes/roles.routes.ts:53` |
| 4 | GET /api/v1/stock-movements/:movementId não é chamada por nenhuma tela web | `src/modules/inventory/inventory.routes.ts:162` |
| 4 | GET /api/v1/tenant-settings/:key não é chamada por nenhuma tela web | `src/modules/tenant-settings/tenant-setting.routes.ts:38` |
| 4 | GET /api/v1/tenant/checklists/templates não é chamada por nenhuma tela web | `src/modules/checklists/checklist.routes.ts:59` |
| 4 | GET /api/v1/tenants não é chamada por nenhuma tela web | `src/modules/core-saas/routes/tenants.routes.ts:10` |
| 4 | GET /api/v1/tenants/:tenantId não é chamada por nenhuma tela web | `src/modules/core-saas/routes/tenants.routes.ts:23` |
| 4 | GET /api/v1/vehicle-identities não é chamada por nenhuma tela web | `src/modules/vehicle-identities/vehicle-identity.routes.ts:42` |
| 4 | GET /api/v1/vehicle-identities/:identityId não é chamada por nenhuma tela web | `src/modules/vehicle-identities/vehicle-identity.routes.ts:56` |
| 4 | GET /api/v1/work-orders/:workOrderId/authority-removal-photos não é chamada por nenhuma tela web | `src/modules/work-orders/work-order.routes.ts:168` |
| 4 | GET /api/v1/work-orders/:workOrderId/authority-removal-photos/:photoRef não é chamada por nenhuma tela web | `src/modules/work-orders/work-order.routes.ts:169` |
| 4 | GET /api/v1/work-orders/:workOrderId/evidences não é chamada por nenhuma tela web | `src/modules/work-orders/work-order.routes.ts:329` |
| 4 | GET /api/v1/work-orders/:workOrderId/evidences/:evidenceId/download não é chamada por nenhuma tela web | `src/modules/work-orders/work-order.routes.ts:338` |
| 4 | GET /api/v1/work-orders/:workOrderId/fleet-cost não é chamada por nenhuma tela web | `src/modules/work-orders/work-order.routes.ts:188` |
| 4 | GET /api/v1/yard-areas/:areaId não é chamada por nenhuma tela web | `src/modules/yard/yard.routes.ts:85` |
| 4 | GET /api/v1/yard-cash-sessions/history não é chamada por nenhuma tela web | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:37` |
| 4 | GET /api/v1/yard-spots/:spotId não é chamada por nenhuma tela web | `src/modules/yard/yard.routes.ts:115` |
| 4 | PATCH /api/v1/document-types/:documentTypeId não é chamada por nenhuma tela web | `src/modules/document-types/document-types.routes.ts:56` |
| 4 | PATCH /api/v1/expense-reports/:reportId não é chamada por nenhuma tela web | `src/modules/expense-management/expense-management.routes.ts:112` |
| 4 | PATCH /api/v1/faq/:faqId não é chamada por nenhuma tela web | `src/modules/support/faq/faq.routes.ts:48` |
| 4 | PATCH /api/v1/financial-entries/:financialEntryId não é chamada por nenhuma tela web | `src/modules/financial-entries/financial-entry.routes.ts:75` |
| 4 | PATCH /api/v1/financial-titles/:financialTitleId/status não é chamada por nenhuma tela web | `src/modules/financial-titles/financial-title.routes.ts:104` |
| 4 | PATCH /api/v1/holidays/:holidayId não é chamada por nenhuma tela web | `src/modules/holidays/holidays.routes.ts:56` |
| 4 | PATCH /api/v1/impound-processes/:processId/operational-profile não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:523` |
| 4 | PATCH /api/v1/letter-cadastros/auctioneers/:id não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:18` |
| 4 | PATCH /api/v1/letter-cadastros/signatories/:id não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:22` |
| 4 | PATCH /api/v1/platform/billing/additional-services/:code não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:59` |
| 4 | PATCH /api/v1/platform/billing/plans/:planId não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:126` |
| 4 | PATCH /api/v1/platform/billing/statements/:statementId/adjustment não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:279` |
| 4 | PATCH /api/v1/professional-statements/:groupId não é chamada por nenhuma tela web | `src/modules/professional-statements/professional-statement.routes.ts:68` |
| 4 | PATCH /api/v1/purchase-quotes/:quoteId não é chamada por nenhuma tela web | `src/modules/purchase-quotes/purchase-quote.routes.ts:62` |
| 4 | PATCH /api/v1/service-quotes/:serviceQuoteId/items/:itemId não é chamada por nenhuma tela web | `src/modules/service-quote-items/service-quote-item.routes.ts:52` |
| 4 | PATCH /api/v1/vehicle-identities/:identityId não é chamada por nenhuma tela web | `src/modules/vehicle-identities/vehicle-identity.routes.ts:63` |
| 4 | POST /api/v1/approvals/legacy-archive-exports não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:92` |
| 4 | POST /api/v1/approvals/legacy-archive-promotions não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:108` |
| 4 | POST /api/v1/auction-events/:eventId/lot-dispatches não é chamada por nenhuma tela web | `src/modules/auction/auction.routes.ts:140` |
| 4 | POST /api/v1/auction-events/:eventId/lot-dispatches/:dispatchId/resend não é chamada por nenhuma tela web | `src/modules/auction/auction.routes.ts:146` |
| 4 | POST /api/v1/auction-events/:eventId/lot-dispatches/:dispatchId/send não é chamada por nenhuma tela web | `src/modules/auction/auction.routes.ts:144` |
| 4 | POST /api/v1/auction-events/:eventId/result-import não é chamada por nenhuma tela web | `src/modules/auction/auction.routes.ts:160` |
| 4 | POST /api/v1/auth/email-change/confirm não é chamada por nenhuma tela web | `src/modules/auth/routes/auth.routes.ts:1008` |
| 4 | POST /api/v1/auth/identity-links não é chamada por nenhuma tela web | `src/modules/auth/routes/identity-links.routes.ts:66` |
| 4 | POST /api/v1/auth/invitations/accept não é chamada por nenhuma tela web | `src/modules/auth/routes/auth.routes.ts:1035` |
| 4 | POST /api/v1/auth/mfa/challenge/confirm não é chamada por nenhuma tela web | `src/modules/auth/routes/auth.routes.ts:1118` |
| 4 | POST /api/v1/auth/mfa/challenge/enroll não é chamada por nenhuma tela web | `src/modules/auth/routes/auth.routes.ts:1083` |
| 4 | POST /api/v1/auth/mfa/verify não é chamada por nenhuma tela web | `src/modules/auth/routes/auth.routes.ts:1055` |
| 4 | POST /api/v1/auth/password-recovery/complete não é chamada por nenhuma tela web | `src/modules/auth/routes/auth.routes.ts:988` |
| 4 | POST /api/v1/authority-credentials/:credentialId/reactivate não é chamada por nenhuma tela web | `src/modules/authority/authority-credential.routes.ts:69` |
| 4 | POST /api/v1/authority-credentials/:credentialId/revoke não é chamada por nenhuma tela web | `src/modules/authority/authority-credential.routes.ts:76` |
| 4 | POST /api/v1/authority-credentials/:credentialId/rotate-password não é chamada por nenhuma tela web | `src/modules/authority/authority-credential.routes.ts:54` |
| 4 | POST /api/v1/authority-credentials/:credentialId/suspend não é chamada por nenhuma tela web | `src/modules/authority/authority-credential.routes.ts:61` |
| 4 | POST /api/v1/authority-removals/:callId/claim não é chamada por nenhuma tela web | `src/modules/authority/authority-removal-queue.routes.ts:43` |
| 4 | POST /api/v1/billing/subscription/additional-service-requests não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.tenant.routes.ts:80` |
| 4 | POST /api/v1/branches/receita-lookup não é chamada por nenhuma tela web | `src/modules/branches/branch.routes.ts:45` |
| 4 | POST /api/v1/commissions/basis-events não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:58` |
| 4 | POST /api/v1/commissions/reconcile não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:152` |
| 4 | POST /api/v1/document-types não é chamada por nenhuma tela web | `src/modules/document-types/document-types.routes.ts:40` |
| 4 | POST /api/v1/expense-reports/:reportId/items não é chamada por nenhuma tela web | `src/modules/expense-management/expense-management.routes.ts:120` |
| 4 | POST /api/v1/expense-reports/:reportId/manager-approval não é chamada por nenhuma tela web | `src/modules/expense-management/expense-management.routes.ts:136` |
| 4 | POST /api/v1/expense-reports/:reportId/submit não é chamada por nenhuma tela web | `src/modules/expense-management/expense-management.routes.ts:128` |
| 4 | POST /api/v1/external-consultation-credentials não é chamada por nenhuma tela web | `src/modules/external-vehicle-status/external-credential.routes.ts:25` |
| 4 | POST /api/v1/external-consultation-credentials/:credentialId/revoke não é chamada por nenhuma tela web | `src/modules/external-vehicle-status/external-credential.routes.ts:34` |
| 4 | POST /api/v1/faq não é chamada por nenhuma tela web | `src/modules/support/faq/faq.routes.ts:32` |
| 4 | POST /api/v1/financial-cash-sessions/:cashSessionId/close não é chamada por nenhuma tela web | `src/modules/financial-cash-sessions/financial-cash-session.routes.ts:28` |
| 4 | POST /api/v1/financial-cash-sessions/open não é chamada por nenhuma tela web | `src/modules/financial-cash-sessions/financial-cash-session.routes.ts:23` |
| 4 | POST /api/v1/financial-title-settlement-batches/preview não é chamada por nenhuma tela web | `src/modules/financial-entries/financial-settlement-batch.routes.ts:23` |
| 4 | POST /api/v1/fiscal/issuer-settings não é chamada por nenhuma tela web | `src/modules/fiscal/fiscal.routes.ts:49` |
| 4 | POST /api/v1/fiscal/service-classifications não é chamada por nenhuma tela web | `src/modules/fiscal/fiscal.routes.ts:43` |
| 4 | POST /api/v1/fiscal/tax-rules não é chamada por nenhuma tela web | `src/modules/fiscal/fiscal.routes.ts:48` |
| 4 | POST /api/v1/holidays não é chamada por nenhuma tela web | `src/modules/holidays/holidays.routes.ts:40` |
| 4 | POST /api/v1/impound-processes/:processId/charges/removal não é chamada por nenhuma tela web | `src/modules/charging/charge.routes.ts:119` |
| 4 | POST /api/v1/impound-processes/:processId/documents não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:831` |
| 4 | POST /api/v1/impound-processes/:processId/documents/:documentId/versions não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:863` |
| 4 | POST /api/v1/impound-processes/:processId/legacy-inspection-confirmation não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:559` |
| 4 | POST /api/v1/impound-processes/:processId/legacy-sale-regularization/approve não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:577` |
| 4 | POST /api/v1/impound-processes/:processId/legacy-sale-regularization/request não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:569` |
| 4 | POST /api/v1/impound-processes/:processId/legal-restrictions não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:509` |
| 4 | POST /api/v1/impound-processes/:processId/link-checklist-run não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:770` |
| 4 | POST /api/v1/impound-processes/:processId/online-payment não é chamada por nenhuma tela web | `src/modules/impound-payments/impound-payment.routes.ts:52` |
| 4 | POST /api/v1/impound-processes/:processId/online-payment/reissue não é chamada por nenhuma tela web | `src/modules/impound-payments/impound-payment.routes.ts:60` |
| 4 | POST /api/v1/impound-processes/:processId/presentations não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:190` |
| 4 | POST /api/v1/impound-processes/:processId/presentations/:presentationId/corrections não é chamada por nenhuma tela web | `src/modules/impound/impound.routes.ts:213` |
| 4 | POST /api/v1/impound-processes/legacy-billed-periods/batch não é chamada por nenhuma tela web | `src/modules/release/release.routes.ts:64` |
| 4 | POST /api/v1/legacy-archive/records/:recordId/promotions não é chamada por nenhuma tela web | `src/modules/legacy-archive/legacy-archive.routes.ts:113` |
| 4 | POST /api/v1/legacy-import/batches/:batchId/reconciliation/m10 não é chamada por nenhuma tela web | `src/modules/legacy-import/reconciliation.routes.ts:32` |
| 4 | POST /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open não é chamada por nenhuma tela web | `src/modules/legacy-import/rollback.routes.ts:41` |
| 4 | POST /api/v1/legacy-import/holds/:issueId/complete não é chamada por nenhuma tela web | `src/modules/legacy-import/legacy-import-issues.routes.ts:33` |
| 4 | POST /api/v1/legacy-import/media-uploads não é chamada por nenhuma tela web | `src/modules/legacy-import/legacy-media-upload.routes.ts:45` |
| 4 | POST /api/v1/legacy-import/run não é chamada por nenhuma tela web | `src/modules/legacy-import/legacy-import-run.routes.ts:61` |
| 4 | POST /api/v1/letter-cadastros/auctioneers não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:16` |
| 4 | POST /api/v1/letter-cadastros/signatories não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:21` |
| 4 | POST /api/v1/parties/:partyId/bank-accounts não é chamada por nenhuma tela web | `src/modules/parties/party.routes.ts:20` |
| 4 | POST /api/v1/parties/bank-accounts/:accountId/confirm não é chamada por nenhuma tela web | `src/modules/parties/party.routes.ts:20` |
| 4 | POST /api/v1/platform/billing/additional-services não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:50` |
| 4 | POST /api/v1/platform/billing/credits/:creditId/apply não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:509` |
| 4 | POST /api/v1/platform/billing/credits/:creditId/write-off não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:527` |
| 4 | POST /api/v1/platform/billing/outbox/:id/confirm-cancelled não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:412` |
| 4 | POST /api/v1/platform/billing/outbox/:id/resolve não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:598` |
| 4 | POST /api/v1/platform/billing/outbox/:id/retry não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:614` |
| 4 | POST /api/v1/platform/billing/plans não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:116` |
| 4 | POST /api/v1/platform/billing/plans/:planId/versions não é chamada por nenhuma tela web | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:140` |
| 4 | POST /api/v1/platform/billing/providers/:provider/disable não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:235` |
| 4 | POST /api/v1/platform/billing/providers/:provider/enable não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:201` |
| 4 | POST /api/v1/platform/billing/providers/:provider/register-webhook não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:165` |
| 4 | POST /api/v1/platform/billing/providers/:provider/tariffs não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:277` |
| 4 | POST /api/v1/platform/billing/providers/:provider/test-connection não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:135` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/cancel não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:480` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/charge não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:356` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/charge/cancel não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:378` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/charge/cancel-unknown não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:396` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/invoice não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:451` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/payments não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:316` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/payments/:paymentId/reverse não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:429` |
| 4 | POST /api/v1/platform/billing/statements/:statementId/reopen não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:297` |
| 4 | POST /api/v1/platform/billing/statements/close não é chamada por nenhuma tela web | `src/modules/subscription-billing/statements/statements.platform.routes.ts:239` |
| 4 | POST /api/v1/platform/billing/vault/rotate não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:257` |
| 4 | POST /api/v1/provider-connections/:connectionId/webhook-key não é chamada por nenhuma tela web | `src/modules/provider-connections/provider.routes.ts:47` |
| 4 | POST /api/v1/purchase-orders não é chamada por nenhuma tela web | `src/modules/purchase-orders/purchase-order.routes.ts:16` |
| 4 | POST /api/v1/purchase-orders/:purchaseOrderId/receive não é chamada por nenhuma tela web | `src/modules/purchase-orders/purchase-order.routes.ts:21` |
| 4 | POST /api/v1/purchase-quotes não é chamada por nenhuma tela web | `src/modules/purchase-quotes/purchase-quote.routes.ts:46` |
| 4 | POST /api/v1/purchase-quotes/:quoteId/approve não é chamada por nenhuma tela web | `src/modules/purchase-quotes/purchase-quote.routes.ts:70` |
| 4 | POST /api/v1/purchase-quotes/:quoteId/reject não é chamada por nenhuma tela web | `src/modules/purchase-quotes/purchase-quote.routes.ts:78` |
| 4 | POST /api/v1/service-quotes/:serviceQuoteId/items não é chamada por nenhuma tela web | `src/modules/service-quote-items/service-quote-item.routes.ts:44` |
| 4 | POST /api/v1/users/:userId/email-change não é chamada por nenhuma tela web | `src/modules/core-saas/routes/users.routes.ts:312` |
| 4 | POST /api/v1/vehicle-identities não é chamada por nenhuma tela web | `src/modules/vehicle-identities/vehicle-identity.routes.ts:49` |
| 4 | POST /api/v1/vehicle-identities/:identityId/unmerge-admin não é chamada por nenhuma tela web | `src/modules/vehicle-identities/vehicle-identity.routes.ts:79` |
| 4 | POST /api/v1/vehicle-identities/:targetId/merge não é chamada por nenhuma tela web | `src/modules/vehicle-identities/vehicle-identity.routes.ts:71` |
| 4 | POST /api/v1/work-orders/field-vehicle/resolve-qr não é chamada por nenhuma tela web | `src/modules/work-orders/work-order.routes.ts:130` |
| 4 | POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/finance-reverse não é chamada por nenhuma tela web | `src/modules/financial-cash-sessions/cash-out.routes.ts:92` |
| 4 | PUT /api/v1/commissions/rates/payees/:userId não é chamada por nenhuma tela web | `src/modules/commissions/commission.routes.ts:136` |
| 4 | PUT /api/v1/financial-accounts/:financialAccountId/yards não é chamada por nenhuma tela web | `src/modules/financial-accounts/financial-account.routes.ts:67` |
| 4 | PUT /api/v1/letter-cadastros/auctioneers/assignments/by-edict não é chamada por nenhuma tela web | `src/modules/letter-cadastros/letter-cadastros.routes.ts:17` |
| 4 | PUT /api/v1/parties/legal-entities/organization/:partyId não é chamada por nenhuma tela web | `src/modules/parties/party.routes.ts:20` |
| 4 | PUT /api/v1/platform/billing/providers/:provider não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:98` |
| 4 | PUT /api/v1/platform/billing/providers/:provider/credentials não é chamada por nenhuma tela web | `src/modules/subscription-billing/vault/vault.platform.routes.ts:116` |

</details>

### (e) Permissão da UI diferente da permissão do backend — 70

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 3 | menu do backend (logistics.dashboard) libera /logistics por logistics:read; o guard da rota pede logistics:dispatch | `frontend/src/App.tsx:1302` |
| 3 | permissão "dashboard:view" usada em guard de tela não existe no catálogo do backend (nem em PLATFORM_PERMISSIONS) e nenhum alias a produz | `frontend/src/App.tsx:434` |
| 3 | tela /administrator/settings: o guard pede tenant_settings:read ou tenant.manage ou tenant:manage; GET /parties/external-lookups/limits exige tenant_settings:update — entram na tela e o backend recusa: manager, auditor | `frontend/src/modules/registry/parties/external-lookup/external-lookup.service.ts:16` |
| 3 | tela /finance: o código da tela consulta suppliers:create, suppliers:read, suppliers:workshop, mas PATCH /suppliers/:supplierId exige suppliers:update — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/registry/suppliers/suppliers.service.ts:53` |
| 3 | tela /finance: o guard pede financial_entries:read ou financial_accounts:read ou finance:read ou financial_titles:read ou financial_receivables:read ou financial_payables:read; GET /financial-yard-stamps/batches exige financial_titles:update ou financial_entries:update — entram na tela e o backend recusa: manager, auditor | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:223` |
| 3 | tela /finance: o guard pede financial_entries:read ou financial_accounts:read ou finance:read ou financial_titles:read ou financial_receivables:read ou financial_payables:read; GET /financial-yard-stamps/batches/:batchId exige financial_titles:update ou financial_entries:update — entram na tela e o backend recusa: manager, auditor | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:245` |
| 3 | tela /finance: o guard pede financial_entries:read ou financial_accounts:read ou finance:read ou financial_titles:read ou financial_receivables:read ou financial_payables:read; GET /financial-yard-stamps/pending exige financial_titles:update ou financial_entries:update — entram na tela e o backend recusa: manager, auditor | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:72` |
| 3 | tela /inventory/:id: o código da tela consulta inventory_items:update, mas POST /inventory-items exige inventory_items:create — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/inventory/inventory.service.ts:68` |
| 3 | tela /notifications: o guard pede notifications:read; GET /notifications/scheduled exige notifications:create — entram na tela e o backend recusa: finance, inventory, field_technician, auditor, support | `frontend/src/modules/notifications/scheduled-notification.service.ts:45` |
| 3 | tela /operations/checklists/vistoria/:runId: o código da tela consulta checklist_runs:create, mas PATCH /mobile/checklist-runs/:runId exige checklist_runs:update ou checklist_runs:execute_collection_exception — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:137` |
| 3 | tela /operations/checklists/vistoria/:runId: o código da tela consulta checklist_runs:create, mas POST /mobile/checklist-runs/:runId/acknowledgement exige checklist_runs:acknowledge ou checklist_runs:execute_collection_exception — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:183` |
| 3 | tela /operations/checklists/vistoria/:runId: o código da tela consulta checklist_runs:create, mas POST /mobile/checklist-runs/:runId/attachments exige checklist_runs:update ou checklist_runs:execute_collection_exception — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/checklists/checklist-attachments.adapter.ts:40` |
| 3 | tela /operations/checklists/vistoria/:runId: o código da tela consulta checklist_runs:create, mas POST /mobile/checklist-runs/:runId/collection-justification exige checklist_runs:update ou checklist_runs:execute_collection_exception — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:125` |
| 3 | tela /operations/checklists/vistoria/:runId: o código da tela consulta checklist_runs:create, mas POST /mobile/checklist-runs/:runId/complete exige checklist_runs:complete ou checklist_runs:execute_collection_exception — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:145` |
| 3 | tela /operations/checklists/vistoria/:runId: o código da tela consulta checklist_runs:create, mas POST /mobile/checklist-runs/:runId/divergence exige checklist_runs:update ou checklist_runs:execute_collection_exception — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:171` |
| 3 | tela /operations/checklists/vistoria/:runId: o código da tela consulta checklist_runs:create, mas POST /mobile/checklist-runs/:runId/markers exige checklist_runs:update ou checklist_runs:execute_collection_exception — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:159` |
| 3 | tela /operations/quotes: o guard pede service_quotes:read; GET /service-quotes/options/work-order-yard exige service_quotes:create ou service_quotes:update — entram na tela e o backend recusa: field_technician, auditor | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:51` |
| 3 | tela /operations/quotes: o guard pede service_quotes:read; GET /work-orders/options/yards exige work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update — entram na tela e o backend recusa: field_technician, auditor | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| 3 | tela /patios/apresentacoes: o código da tela consulta impound:read, mas POST /impound-processes/:processId/notifications/:notificationId/issue exige impound:notify — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| 3 | tela /patios/apresentacoes: o código da tela consulta impound:read, mas POST /impound-processes/:processId/notifications/:notificationId/waive exige impound:notify — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| 3 | tela /patios/conferencia-vistorias: o código da tela consulta impound:inspect, mas POST /impound-processes/:processId/inspection/photos exige screen:patios:processo:fotos ou impound:record_entry_inspection — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/patios/processes/processes.service.ts:382` |
| 3 | tela /patios/patios/:yardId: o código da tela consulta impound:allocate, impound:create, impound:hold, impound:inspect, impound:notify, impound:photos_upload_documents, impound:photos_upload_repairs, impound:read, impound:transition, impound:update, mas POST /impound-processes/:processId/reception-documents/confirm exige impound:receive — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/patios/processes/processes.service.ts:318` |
| 3 | tela /patios/patios/:yardId: o código da tela consulta impound:allocate, impound:create, impound:hold, impound:inspect, impound:notify, impound:photos_upload_documents, impound:photos_upload_repairs, impound:read, impound:transition, impound:update, mas POST /impound-processes/:processId/reception-pending exige impound:receive — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/patios/processes/processes.service.ts:326` |
| 3 | tela /patios/patios/:yardId: o código da tela consulta screen:patios:processo:fotos, mas POST /impound-processes/:processId/manual-fiscal-documents exige fiscal_documents:issue ou screen:patios:processo:nfse — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:74` |
| 3 | tela /patios/patios/:yardId: o código da tela consulta screen:patios:processo:fotos, mas POST /impound-processes/:processId/manual-fiscal-documents/:documentId/files exige fiscal_documents:issue ou screen:patios:processo:nfse — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:91` |
| 3 | tela /patios/patios/:yardId: o código da tela consulta screen:patios:processo:fotos, mas POST /impound-processes/:processId/manual-fiscal-documents/:documentId/void exige fiscal_documents:issue ou screen:patios:processo:nfse — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:80` |
| 3 | tela /patios/pedidos: o guard pede authority_removals:read; GET /authority-removals/:callId/options exige authority_removals:receive — entram na tela e o backend recusa: platform_admin, auditor | `frontend/src/modules/patios/requests/requests.service.ts:25` |
| 3 | tela /patios/pedidos: o guard pede authority_removals:read; GET /authority-removals/:callId/photos exige authority_removals:receive — entram na tela e o backend recusa: platform_admin, auditor | `frontend/src/modules/patios/requests/requests.service.ts:55` |
| 3 | tela /patios/pedidos: o guard pede authority_removals:read; GET /authority-removals/:callId/photos/:photoRef exige authority_removals:receive — entram na tela e o backend recusa: platform_admin, auditor | `frontend/src/modules/patios/requests/requests.service.ts:61` |
| 3 | tela /patios/processos: o guard pede impound:read; GET /impound-processes/entry-charge-suggestion exige impound:create — entram na tela e o backend recusa: operator, field_technician, auditor | `frontend/src/modules/patios/processes/entry-options.service.ts:50` |
| 3 | tela /patios/processos: o guard pede impound:read; GET /impound-processes/entry-options exige impound:create — entram na tela e o backend recusa: operator, field_technician, auditor | `frontend/src/modules/patios/processes/entry-options.service.ts:37` |
| 3 | tela /patios/processos/:processId: o código da tela consulta impound:allocate, impound:create, impound:hold, impound:inspect, impound:notify, impound:photos_upload_documents, impound:photos_upload_repairs, impound:read, impound:transition, impound:update, impound:void, mas POST /impound-processes/:processId/reception-documents/confirm exige impound:receive — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/patios/processes/processes.service.ts:318` |
| 3 | tela /patios/processos/:processId: o código da tela consulta impound:allocate, impound:create, impound:hold, impound:inspect, impound:notify, impound:photos_upload_documents, impound:photos_upload_repairs, impound:read, impound:transition, impound:update, impound:void, mas POST /impound-processes/:processId/reception-pending exige impound:receive — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/patios/processes/processes.service.ts:326` |
| 3 | tela /patios/processos/:processId: o código da tela consulta screen:patios:processo:fotos, mas POST /impound-processes/:processId/charges/:chargeId/nfse exige fiscal_documents:issue ou screen:patios:processo:nfse — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:127` |
| 3 | tela /patios/processos/:processId: o código da tela consulta screen:patios:processo:fotos, mas POST /impound-processes/:processId/manual-fiscal-documents exige fiscal_documents:issue ou screen:patios:processo:nfse — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:74` |
| 3 | tela /patios/processos/:processId: o código da tela consulta screen:patios:processo:fotos, mas POST /impound-processes/:processId/manual-fiscal-documents/:documentId/files exige fiscal_documents:issue ou screen:patios:processo:nfse — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:91` |
| 3 | tela /patios/processos/:processId: o código da tela consulta screen:patios:processo:fotos, mas POST /impound-processes/:processId/manual-fiscal-documents/:documentId/void exige fiscal_documents:issue ou screen:patios:processo:nfse — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:80` |
| 3 | tela /patios/processos/:processId: o guard pede impound:read; GET /impound-processes/:processId/service-order-link/options exige impound:update — entram na tela e o backend recusa: operator, field_technician, auditor | `frontend/src/modules/patios/processes/service-order-link.service.ts:53` |
| 3 | tela /patios/processos/:processId: o guard pede impound:read; GET /impound-processes/:processId/yard-transfer-options exige impound:transition — entram na tela e o backend recusa: operator, field_technician, auditor | `frontend/src/modules/patios/processes/yard-transfers.service.ts:26` |
| 3 | tela /patios/processos/:processId: o guard pede impound:read; GET /impound-processes/entry-options exige impound:create — entram na tela e o backend recusa: operator, field_technician, auditor | `frontend/src/modules/patios/processes/entry-options.service.ts:37` |
| 3 | tela /users: o código da tela consulta tow_drivers:read, mas POST /tow-drivers/from-user exige tow_drivers:create — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:68` |
| 3 | tela /users: o guard pede users.read ou users:read; GET /users/:userId/access-scope exige users.manage — entram na tela e o backend recusa: manager, auditor, support | `frontend/src/modules/users/users.service.ts:254` |
| 3 | tela /work-orders: o código da tela consulta financial_titles:read, mas POST /work-orders/:workOrderId/invoice exige financial_titles:create — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/work-orders/financials.service.ts:117` |
| 3 | tela /work-orders: o código da tela consulta service_quotes:approve, service_quotes:update, mas POST /service-quotes exige service_quotes:create — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| 3 | tela /work-orders: o guard pede work_orders:read; GET /work-orders/options/yards exige work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update — entram na tela e o backend recusa: field_technician, auditor | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| 3 | tela /work-orders/:workOrderId: o código da tela consulta financial_titles:read, mas POST /work-orders/:workOrderId/invoice exige financial_titles:create — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/work-orders/financials.service.ts:117` |
| 3 | tela /work-orders/:workOrderId: o código da tela consulta service_quotes:approve, service_quotes:update, mas POST /service-quotes exige service_quotes:create — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| 3 | tela /work-orders/:workOrderId: o guard pede work_orders:read; GET /work-orders/options/yards exige work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update — entram na tela e o backend recusa: field_technician, auditor | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| 3 | tela /work-orders/new: o código da tela consulta customers:create, mas PATCH /customers/:customerId exige customers:update — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/registry/customers/customers.service.ts:49` |
| 3 | tela /work-orders/new: o código da tela consulta service_catalog:create, mas PATCH /service-catalog/:serviceId exige screen:billing_catalog ou service_catalog:update — se a tela oferece esta ação, o esconde-fino usa outra permissão que a do backend (a conferir: a ação é alcançável no código, pode não ser oferecida aqui) | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:93` |

<details><summary>20 informativa(s) (gravidade 4–5)</summary>

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 5 | permissão "audit:view" usada em guard de tela não existe no catálogo do backend (nem em PLATFORM_PERMISSIONS) (é alias de UI; perfis que a recebem: platform_admin, tenant_admin, manager, auditor, support) | `frontend/src/App.tsx:955` |
| 5 | permissão "logistics:dispatch" usada em guard de tela não existe no catálogo do backend (nem em PLATFORM_PERMISSIONS) (é alias de UI; perfis que a recebem: platform_admin, tenant_admin, manager, operator) | `frontend/src/App.tsx:1302` |
| 5 | permissão "tenant:manage" usada em guard de tela não existe no catálogo do backend (nem em PLATFORM_PERMISSIONS) (é alias de UI; perfis que a recebem: platform_admin, tenant_admin) | `frontend/src/App.tsx:1208` |
| 5 | tela /cadastros/clientes: o guard pede customers:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /cadastros/filiais: o guard pede branches:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /cadastros/fornecedores: o guard pede suppliers:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /cadastros/pessoas: o guard pede parties:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /cadastros/pessoas: o guard pede parties:read; GET /parties/:partyId/personal-data exige parties:read_personal (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/parties/parties.service.ts:7` |
| 5 | tela /cadastros/pontos-interesse: o guard pede pois:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /legacy-archive/access-log: o guard pede legacy_archive:read_access_log; GET /legacy-archive/media-counters exige legacy_archive:read ou legacy_archive:read_yard (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:88` |
| 5 | tela /legacy-archive/media: o guard pede legacy_archive:read_media; GET /legacy-archive/media-counters exige legacy_archive:read ou legacy_archive:read_yard (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:88` |
| 5 | tela /operations/quotes: o guard pede service_quotes:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /patios/notificacoes: o guard pede impound:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /patios/patios: o guard pede yard:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /patios/patios/:yardId: o guard pede yard:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /patios/pedidos: o guard pede authority_removals:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /patios/processos: o guard pede impound:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /patios/processos/:processId: o guard pede impound:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /work-orders: o guard pede work_orders:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| 5 | tela /work-orders/:workOrderId: o guard pede work_orders:read; GET /geo/cep/:cep exige geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update (vocabulário diferente, mesmo efeito para os 9 perfis) | `frontend/src/modules/registry/geo/cep.service.ts:19` |

</details>

### (f) Catálogo de permissões × RBAC_MATRIX.md — 66

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 2 | financial_entries:unreconcile: a matriz concede a finance, o catálogo não | `RBAC_MATRIX.md:236` |
| 3 | "Audit logs" para finance: a matriz diz scoped, o catálogo não dá nenhuma permissão audit | `RBAC_MATRIX.md:57` |
| 3 | "Audit logs" para inventory: a matriz diz scoped, o catálogo não dá nenhuma permissão audit | `RBAC_MATRIX.md:57` |
| 3 | "Cloud charge markup rules" para auditor: a matriz diz read, o catálogo não dá nenhuma permissão platform:cloud-charge-rules/platform:cloud-charges | `RBAC_MATRIX.md:55` |
| 3 | "Cloud charge markup rules" para support: a matriz diz support-view, o catálogo não dá nenhuma permissão platform:cloud-charge-rules/platform:cloud-charges | `RBAC_MATRIX.md:55` |
| 3 | "Cloud cost allocation" para auditor: a matriz diz read, o catálogo não dá nenhuma permissão platform:cloud-cost-allocation | `RBAC_MATRIX.md:54` |
| 3 | "Cloud cost allocation" para support: a matriz diz support-view, o catálogo não dá nenhuma permissão platform:cloud-cost-allocation | `RBAC_MATRIX.md:54` |
| 3 | "Cloud cost import" para auditor: a matriz diz read, o catálogo não dá nenhuma permissão platform:cloud-costs | `RBAC_MATRIX.md:53` |
| 3 | "Cloud cost import" para support: a matriz diz support-view, o catálogo não dá nenhuma permissão platform:cloud-costs | `RBAC_MATRIX.md:53` |
| 3 | "Cloud usage metering" para auditor: a matriz diz read, o catálogo não dá nenhuma permissão platform:cloud-usage | `RBAC_MATRIX.md:52` |
| 3 | "Cloud usage metering" para support: a matriz diz support-view, o catálogo não dá nenhuma permissão platform:cloud-usage | `RBAC_MATRIX.md:52` |
| 3 | "Field operator location" para support: a matriz diz support-view, o catálogo não dá nenhuma permissão field_location | `RBAC_MATRIX.md:36` |
| 3 | "Work orders / service orders" para inventory: a matriz diz material-view, o catálogo não dá nenhuma permissão work_orders | `RBAC_MATRIX.md:45` |
| 3 | "Work orders / service orders" para support: a matriz diz support-view, o catálogo não dá nenhuma permissão work_orders | `RBAC_MATRIX.md:45` |
| 3 | auction:appraise: o catálogo concede a legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:272` |
| 3 | authority_removals:read: o catálogo concede a legacy_consultation, legacy_management_consultation, legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:277` |
| 3 | charging:create: o catálogo concede a legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:256` |
| 3 | charging:online_payment: o catálogo concede a legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:271` |
| 3 | charging:read: o catálogo concede a legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:256` |
| 3 | charging:settle: o catálogo concede a legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:261` |
| 3 | financial_accounts:create: o catálogo concede a legacy_unit_manager, legacy_unit_authority_manager, legacy_finance, que a nota da matriz não lista | `RBAC_MATRIX.md:223` |
| 3 | financial_accounts:read: o catálogo concede a legacy_unit_manager, legacy_unit_authority_manager, legacy_finance, que a nota da matriz não lista | `RBAC_MATRIX.md:223` |
| 3 | financial_accounts:update: o catálogo concede a legacy_unit_manager, legacy_unit_authority_manager, legacy_finance, que a nota da matriz não lista | `RBAC_MATRIX.md:223` |
| 3 | financial_entries:create: o catálogo concede a legacy_finance, que a nota da matriz não lista | `RBAC_MATRIX.md:232` |
| 3 | financial_entries:read: o catálogo concede a legacy_finance, que a nota da matriz não lista | `RBAC_MATRIX.md:232` |
| 3 | financial_entries:update: o catálogo concede a legacy_finance, que a nota da matriz não lista | `RBAC_MATRIX.md:232` |
| 3 | financial_titles:create: o catálogo concede a legacy_finance, legacy_complement_manage_financial_titles, que a nota da matriz não lista | `RBAC_MATRIX.md:224` |
| 3 | financial_titles:read: o catálogo concede a legacy_finance, legacy_complement_manage_financial_titles, que a nota da matriz não lista | `RBAC_MATRIX.md:224` |
| 3 | financial_titles:update: o catálogo concede a legacy_finance, legacy_complement_manage_financial_titles, que a nota da matriz não lista | `RBAC_MATRIX.md:224` |
| 3 | impound:allocate: o catálogo concede a legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:253` |
| 3 | impound:correct_entry_date: o catálogo concede a legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:255` |
| 3 | impound:create: o catálogo concede a legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:249` |
| 3 | impound:inspect: o catálogo concede a legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:253` |
| 3 | impound:notify: o catálogo concede a legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, legacy_complement_notify_presentations, que a nota da matriz não lista | `RBAC_MATRIX.md:260` |
| 3 | impound:read: o catálogo concede a legacy_consultation, legacy_management_consultation, legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:249` |
| 3 | impound:transition: o catálogo concede a legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:249` |
| 3 | impound:update: o catálogo concede a legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:249` |
| 3 | late_entry:grant: o catálogo concede a legacy_unit_manager, legacy_unit_authority_manager, legacy_complement_manage_users, que a nota da matriz não lista | `RBAC_MATRIX.md:255` |
| 3 | release:approve: o catálogo concede a legacy_yard_supervisor, legacy_unit_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:261` |
| 3 | release:process: o catálogo concede a legacy_yard_operator, legacy_release_operator, legacy_yard_supervisor, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:261` |
| 3 | yard:create: o catálogo concede a legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:247` |
| 3 | yard:read: o catálogo concede a legacy_management_consultation, legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:247` |
| 3 | yard:update: o catálogo concede a legacy_unit_manager, legacy_unit_authority_manager, que a nota da matriz não lista | `RBAC_MATRIX.md:247` |

<details><summary>23 informativa(s) (gravidade 4–5)</summary>

| Grav. | Descrição | Onde |
| --- | --- | --- |
| 5 | papel field_dispatcher existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_issue_fiscal_document existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_manage_financial_titles existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_manage_fiscal_documents existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_manage_users existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_management_reports existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_notify_presentations existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_read_fiscal_documents existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_revert_release existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_transport_authorizations existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_complement_void_impound existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_consultation existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_finance existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_management_consultation existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_release_operator existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_unit_authority_manager existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_unit_manager existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_yard_operator existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel legacy_yard_supervisor existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel organization_view existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel super_admin existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel technician existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |
| 5 | papel viewer existe no catálogo e não está entre os 9 do RBAC_MATRIX.md | `src/modules/core-saas/permissions/catalog.ts` |

</details>

## Por perfil

### platform_admin

- Rótulo de UI: **Super Admin** · tipo de menu: **gestor** · bypass de plataforma na UI: **sim** · no catálogo: **sim** · permissões no backend: **426**
- Itens do menu do tipo escondidos pelo menu do backend: `/finance/repasses`, `/patios/pedidos`, `/relatorios/edital-notificacao`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/platform/overview` | — (só por link) |
| `/platform/plans-modules` | — (só por link) |
| `/platform/audit` | — (só por link) |
| `/platform/health` | — (só por link) |
| `/platform/apis` | — (só por link) |
| `/platform/settings` | — (só por link) |
| `/platform/tenants` | — (só por link) |
| `/platform/tenants/:tenantId` | — (só por link) |
| `/platform/tenants/:tenantId/modules` | — (só por link) |
| `/platform/cloud-billing` | — (só por link) |
| `/platform/billing` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/dashboard` | VISÃO GERAL |
| `/approvals` | OPERAÇÃO |
| `/approvals/:approvalId` | — (só por link) |
| `/cadastros/pessoas` | GESTÃO |
| `/cadastros/clientes` | GESTÃO |
| `/cadastros/viaturas` | FROTA |
| `/cadastros/reboques` | FROTA |
| `/cadastros/guincheiros` | FROTA |
| `/cadastros/equipes` | GESTÃO |
| `/cadastros/servicos` | GESTÃO |
| `/cadastros/tabelas-valores` | GESTÃO |
| `/cadastros/tarifas` | GESTÃO |
| `/cadastros/filiais` | GESTÃO |
| `/cadastros/financeiras` | GESTÃO |
| `/cadastros/credenciais-autoridade` | ADMINISTRAÇÃO |
| `/cadastros/fornecedores` | GESTÃO |
| `/cadastros/tags` | GESTÃO |
| `/cadastros/classificacoes-financeiras` | GESTÃO |
| `/relatorios/entradas-saidas` | RELATÓRIOS |
| `/relatorios/remocoes` | RELATÓRIOS |
| `/relatorios/estoque` | RELATÓRIOS |
| `/relatorios/faturamento` | RELATÓRIOS |
| `/relatorios/financeiro` | RELATÓRIOS |
| `/relatorios/autoridade-mensal` | RELATÓRIOS |
| `/relatorios/edital-notificacao` | — (só por link) |
| `/cadastros/orgaos-unidades` | PÁTIOS |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/tipos-veiculo` | GESTÃO |
| `/cadastros/cidades` | GESTÃO |
| `/cadastros/pontos-interesse` | GESTÃO |
| `/cadastros/profissionais` | GESTÃO |
| `/patios/patios` | PÁTIOS |
| `/patios/patios/:yardId` | — (só por link) |
| `/patios/processos` | PÁTIOS |
| `/patios/conferencia-vistorias` | PÁTIOS |
| `/patios/processos/qr/:code` | — (só por link) |
| `/patios/processos/:processId` | — (só por link) |
| `/patios/liberacoes` | PÁTIOS |
| `/patios/caixa` | PÁTIOS |
| `/patios/outros-destinos` | PÁTIOS |
| `/patios/ordens-judiciais` | PÁTIOS |
| `/patios/pedidos` | — (só por link) |
| `/patios/notificacoes` | PÁTIOS |
| `/patios/apresentacoes` | — (só por link) |
| `/patios/leiloes` | PÁTIOS |
| `/patios/perfis` | PÁTIOS |
| `/patios/tarifas` | PÁTIOS |
| `/patios/painel` | PÁTIOS |
| `/fleet/fuel` | FROTA |
| `/fleet/maintenance` | FROTA |
| `/fleet/purchase-orders` | FROTA |
| `/fleet/fines` | FROTA |
| `/fleet/insurance` | FROTA |
| `/fleet/damages` | FROTA |
| `/fleet/statement` | FROTA |
| `/fleet/statement/:operatorProfileId` | — (só por link) |
| `/inventory` | GESTÃO |
| `/inventory/:id` | — (só por link) |
| `/users` | ADMINISTRAÇÃO |
| `/controle/usuarios/perfis` | ADMINISTRAÇÃO |
| `/audit` | ADMINISTRAÇÃO |
| `/controle/usuarios/logs` | — (só por link) |
| `/controle/usuarios/acessos` | ADMINISTRAÇÃO |
| `/controle/usuarios/sessoes` | ADMINISTRAÇÃO |
| `/telemetria/quilometragem` | TELEMETRIA |
| `/telemetria/acessos` | TELEMETRIA |
| `/telemetria/recusas` | TELEMETRIA |
| `/telemetria/dispositivos` | TELEMETRIA |
| `/telemetria/rastreamento` | TELEMETRIA |
| `/field-operators` | — (só por link) |
| `/dispatch/console` | — (só por link) |
| `/finance` | GESTÃO |
| `/group` | VISÃO GERAL |
| `/finance/documentos-fiscais` | — (só por link) |
| `/finance/cheques` | GESTÃO |
| `/finance/fechamento` | GESTÃO |
| `/finance/repasses` | — (só por link) |
| `/finance/commissions` | GESTÃO |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/operations/map` | OPERAÇÃO |
| `/operations/dispatches` | OPERAÇÃO |
| `/operations/quotes` | OPERAÇÃO |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/administrator/settings` | ADMINISTRAÇÃO |
| `/administrator/settings/finance/fiscal` | ADMINISTRAÇÃO |
| `/administrator/settings/integrations` | ADMINISTRAÇÃO |
| `/administrator/subscription` | ADMINISTRAÇÃO |
| `/legacy-archive` | ADMINISTRAÇÃO |
| `/legacy-archive/access-log` | — (só por link) |
| `/legacy-archive/media` | — (só por link) |
| `/legacy-import/holds` | — (só por link) |
| `/work-orders` | OPERAÇÃO |
| `/work-orders/new` | — (só por link) |
| `/work-orders/:workOrderId` | — (só por link) |
| `/logistics` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |
| `/controle/notificacoes` | ADMINISTRAÇÃO |
| `/finance?aba=rec` | GESTÃO — **no menu, mas o guard recusa** |
| `/finance?aba=pag` | GESTÃO — **no menu, mas o guard recusa** |
| `/legacy-import/holds?vista=contas` | ADMINISTRAÇÃO — **no menu, mas o guard recusa** |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 258

| Ação | Telas |
| --- | --- |
| `DELETE /attachments/:attachmentId` | /patios/processos/:processId |
| `DELETE /branches/:branchId/logo` | /cadastros/filiais |
| `DELETE /cheques/:chequeId` | /finance/cheques |
| `DELETE /financial-accounts/:financialAccountId` | /finance |
| `DELETE /financial-entries/:financialEntryId` | /finance |
| `DELETE /impound-processes/:processId/spot` | /patios/patios/:yardId, /patios/processos/:processId |
| `DELETE /notifications/scheduled/:scheduledNotificationId` | /notifications |
| `DELETE /notifications/scheduled/central/:scheduledNotificationId` | /controle/notificacoes |
| `DELETE /platform/tenants/:tenantId/fleet-access/:userId` | /platform/tenants/:tenantId |
| `DELETE /teams/:teamId/members/:userId` | /cadastros/equipes, /work-orders/new |
| `DELETE /users/:userId/permission-grants/:grantId` | /users |
| `DELETE /work-orders/:workOrderId/attachments/:attachmentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /authority-units/:unitId` | /cadastros/credenciais-autoridade |
| `PATCH /branches/:branchId` | /cadastros/filiais |
| `PATCH /cheques/:chequeId` | /finance/cheques |
| `PATCH /customers/:customerId` | /cadastros/clientes, /work-orders/new |
| `PATCH /cycle-counts/:cycleCountId/entries/:entryId` | /inventory |
| `PATCH /expense-policies/:policyId` | /finance |
| `PATCH /financial-accounts/:financialAccountId` | /finance |
| `PATCH /financial-entries/:financialEntryId/reconcile` | /finance |
| `PATCH /financial-institutions/:financialInstitutionId` | /patios/processos/:processId |
| `PATCH /geographic-codes/:codeId` | /cadastros/cidades |
| `PATCH /impound-processes/:processId` | /patios/processos/:processId |
| `PATCH /impound-processes/:processId/legal-restrictions/:restrictionId` | /patios/processos/:processId |
| `PATCH /inventory-items/:itemId` | /inventory, /inventory/:id |
| `PATCH /jurisdiction-profiles/:profileId` | /patios/perfis |
| `PATCH /letter-cadastros/authority-seals/:id` | /patios/notificacoes |
| `PATCH /mobile/checklist-runs/:runId` | /operations/checklists/vistoria/:runId |
| `PATCH /operations/dispatches/:dispatchId/reassign` | /operations/dispatches |
| `PATCH /operations/dispatches/:dispatchId/status` | /operations/dispatches, /work-orders |
| `PATCH /operator-profiles/:profileId` | /cadastros/profissionais |
| `PATCH /parties/:partyId` | /cadastros/pessoas |
| `PATCH /parties/:partyId/address` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `PATCH /platform/tenants/:tenantId` | /platform/tenants, /platform/tenants/:tenantId |
| `PATCH /platform/tenants/:tenantId/modules` | /platform/tenants/:tenantId/modules |
| `PATCH /platform/tenants/:tenantId/status` | /platform/tenants, /platform/tenants/:tenantId |
| `PATCH /pois/:poiId` | /cadastros/pontos-interesse |
| `PATCH /price-tables/:priceTableId` | /cadastros/tabelas-valores, /patios/tarifas |
| `PATCH /price-tables/yard-sheet-items/:itemId` | /patios/patios/:yardId |
| `PATCH /provider-vehicles/:vehicleId` | /patios/processos/:processId |
| `PATCH /service-catalog/:serviceId` | /work-orders/new |
| `PATCH /service-quotes/:serviceQuoteId` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `PATCH /service-quotes/:serviceQuoteId/status` | /operations/quotes |
| `PATCH /suppliers/:supplierId` | /cadastros/fornecedores, /finance |
| `PATCH /tags/:tagId` | /cadastros/tags |
| `PATCH /teams/:teamId` | /cadastros/equipes, /work-orders/new |
| `PATCH /tenant/checklists/:checklistId` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `PATCH /tenant/checklists/applicability/:ruleId` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `PATCH /tow-drivers/:driverId` | /cadastros/guincheiros |
| `PATCH /users/:userId` | /users |
| `PATCH /users/me/personal-data` | /users |
| `PATCH /vehicle-types/:vehicleTypeId` | /cadastros/tipos-veiculo |
| `PATCH /vehicles/:vehicleId` | /work-orders/new |
| `PATCH /work-orders/:workOrderId/checklists` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/mileage` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/status` | /work-orders |
| `PATCH /work-orders/:workOrderId/yard` | /work-orders, /work-orders/:workOrderId |
| `PATCH /yard-areas/:areaId` | /patios/patios/:yardId |
| `PATCH /yard-groups/:groupId` | /patios/patios |
| `PATCH /yard-spots/:spotId` | /patios/patios/:yardId |
| `PATCH /yards/:yardId` | /patios/patios, /patios/patios/:yardId |
| `POST /approvals/:approvalId/approve` | /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId |
| `POST /approvals/:approvalId/reject` | /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId |
| `POST /attachments` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auction-events/:eventId/lots/:lotId/withdraw` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auth/active-tenant` | /group, /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /administrator/settings, /administrator/settings/integrations, /administrator/subscription, /approvals, /approvals/:approvalId, /audit, /cadastros/cidades, /cadastros/clientes, /cadastros/credenciais-autoridade, /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/guincheiros, /cadastros/pessoas, /cadastros/pontos-interesse, /cadastros/profissionais, /cadastros/tabelas-valores, /cadastros/tags, /cadastros/tipos-veiculo, /change-password, /controle/notificacoes, /controle/usuarios/acessos, /controle/usuarios/logs, /controle/usuarios/perfis, /controle/usuarios/sessoes, /dashboard, /dispatch/console, /field-operators, /finance, /finance/cheques, /finance/commissions, /group, /inventory, /inventory/:id, /legacy-archive/access-log, /legacy-archive/media, /legacy-import/holds, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /operations/dispatches, /operations/map, /operations/quotes, /patios/apresentacoes, /patios/conferencia-vistorias, /patios/liberacoes, /patios/notificacoes, /patios/painel, /patios/patios, /patios/patios/:yardId, /patios/pedidos, /patios/perfis, /patios/processos, /patios/processos/qr/:code, /patios/tarifas, /platform/billing, /platform/overview, /platform/tenants, /platform/tenants/:tenantId, /platform/tenants/:tenantId/modules, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /telemetria/acessos, /telemetria/dispositivos, /telemetria/quilometragem, /telemetria/rastreamento, /telemetria/recusas, /users, /work-orders, /work-orders/:workOrderId, /work-orders/new |
| `POST /auth/users/:userId/invite` | /users |
| `POST /auth/users/:userId/reset-password` | /users |
| `POST /auth/users/:userId/reset-second-factor` | /users |
| `POST /authority-credentials` | /cadastros/credenciais-autoridade |
| `POST /authority-credentials/:credentialId/access-link` | /cadastros/credenciais-autoridade |
| `POST /authority-credentials/:credentialId/photo-upload` | /cadastros/credenciais-autoridade |
| `POST /branches` | /cadastros/filiais |
| `POST /branches/:branchId/logo` | /cadastros/filiais |
| `POST /cheques` | /finance/cheques |
| `POST /cheques/:chequeId/bounce` | /finance/cheques |
| `POST /cheques/:chequeId/cancel` | /finance, /finance/cheques |
| `POST /cheques/:chequeId/clear` | /finance/cheques |
| `POST /cheques/:chequeId/deposit` | /finance/cheques |
| `POST /cheques/:chequeId/unlink-title` | /finance |
| `POST /commissions/policies` | /finance/commissions |
| `POST /commissions/settlements` | /finance/commissions |
| `POST /customers` | /cadastros/clientes, /work-orders/new |
| `POST /cycle-counts` | /inventory |
| `POST /cycle-counts/:cycleCountId/cancel` | /inventory |
| `POST /cycle-counts/:cycleCountId/close` | /inventory |
| `POST /expense-policies` | /finance |
| `POST /expense-reports` | /finance |
| `POST /financial-accounts` | /finance |
| `POST /financial-entries` | /finance |
| `POST /financial-institutions` | /patios/processos/:processId |
| `POST /financial-title-settlement-batches` | /finance |
| `POST /financial-titles/:financialTitleId/pay` | /finance |
| `POST /financial-yard-stamps/batches` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/apply` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/exclude` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/undo` | /finance |
| `POST /geographic-codes` | /cadastros/cidades |
| `POST /impound-late-entry-grants` | /users |
| `POST /impound-processes` | /patios/processos |
| `POST /impound-processes/:id/online-payments/:intentId/apply-held` | /patios/liberacoes |
| `POST /impound-processes/:processId/auction/appraisal` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/attempts` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/close` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/default` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/deserted` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/edicts` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/eligibility` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/lot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup-authorization` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/prep` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclaim` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclassify-scrap` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclassify-unrecoverable` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/relot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/sale` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement/claim-balance` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement/revert-funset` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/withdraw-settled` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/charge-comments` | /patios/processos/:processId |
| `POST /impound-processes/:processId/charges` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/charges/:chargeId/nfse` | /patios/processos/:processId |
| `POST /impound-processes/:processId/documents/:documentType/issue-and-print` | /patios/apresentacoes |
| `POST /impound-processes/:processId/entry-charges` | /patios/processos/:processId |
| `POST /impound-processes/:processId/exits` | /patios/processos/:processId |
| `POST /impound-processes/:processId/external-owner-lookup` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/external-vehicle-lookup` | /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/complete` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/photos` | /patios/conferencia-vistorias, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/photos/:photoId/invalidate` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/versions` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/judicial-exit` | /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents/:documentId/files` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents/:documentId/void` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/issue` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/letter` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/waive` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/register-performed` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/parties` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/parties/:roleId/end` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/received-documents` | /patios/processos/:processId |
| `POST /impound-processes/:processId/received-documents/:documentId/void` | /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-documents/confirm` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-pending` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reentry` | /patios/processos/:processId |
| `POST /impound-processes/:processId/release/approve` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/approve/undo` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/checks` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/consume` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/for-repair/return` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/for-repair/start` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/legacy-billed-period` | /patios/liberacoes |
| `POST /impound-processes/:processId/release/recipient` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/revert` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/start` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/transport` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/spot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/spot/move` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/transitions` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/yard-transfers/:transferId/cancel` | /patios/processos, /patios/processos/:processId |
| `POST /impound-processes/:processId/yard-transfers/:transferId/receive` | /patios/processos, /patios/processos/:processId |
| `POST /inventory-items` | /inventory, /inventory/:id |
| `POST /inventory-items/abc-recalculate` | /inventory |
| `POST /jurisdiction-profiles` | /patios/perfis |
| `POST /legacy-import/issues/:issueId/resolve` | /legacy-import/holds |
| `POST /legacy-import/user-reactivations/:reconciliationId/approve` | /legacy-import/holds |
| `POST /legacy-import/user-reactivations/:reconciliationId/resend-invitation` | /legacy-import/holds |
| `POST /letter-cadastros/authority-seals` | /patios/notificacoes |
| `POST /mobile/checklist-runs` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/acknowledgement` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/attachments` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/collection-justification` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/complete` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/divergence` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/markers` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/reopen` | /patios/patios/:yardId |
| `POST /notifications/:notificationId/archive` | /notifications |
| `POST /notifications/:notificationId/read` | /notifications |
| `POST /notifications/fleet-alerts/run` | /notifications |
| `POST /notifications/read-all` | /notifications |
| `POST /notifications/scheduled` | /controle/notificacoes, /notifications |
| `POST /operations/dispatches` | /operations/dispatches, /operations/map |
| `POST /operations/map/routes` | /operations/map |
| `POST /operator-profiles` | /cadastros/profissionais |
| `POST /parties` | /cadastros/pessoas |
| `POST /parties/registry/search` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /platform/billing/reconciliations/:id/decision` | /platform/billing |
| `POST /platform/tenants` | /platform/tenants |
| `POST /platform/tenants/:tenantId/admin-user` | /platform/tenants, /platform/tenants/:tenantId |
| `POST /platform/tenants/:tenantId/admin-user/:userId/invite` | /platform/tenants, /platform/tenants/:tenantId |
| `POST /pois` | /cadastros/pontos-interesse |
| `POST /price-tables` | /cadastros/tabelas-valores, /patios/tarifas |
| `POST /price-tables/yard-sheets` | /patios/patios/:yardId |
| `POST /price-tables/yard-sheets/:sheetId/items` | /patios/patios/:yardId |
| `POST /provider-connections` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/activate` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/default` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/retire` | /administrator/settings/integrations |
| `POST /service-catalog` | /work-orders/new |
| `POST /service-quotes` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/approve` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/reject` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/share` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /sessions/:id/revoke` | /controle/usuarios/sessoes |
| `POST /stock-movements` | /inventory, /inventory/:id |
| `POST /stock-movements/:movementId/reverse` | /inventory, /inventory/:id |
| `POST /suppliers` | /cadastros/fornecedores, /finance |
| `POST /tags` | /cadastros/tags |
| `POST /teams` | /cadastros/equipes, /work-orders/new |
| `POST /teams/:teamId/members` | /cadastros/equipes, /work-orders/new |
| `POST /tenant/checklists` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `POST /tenant/checklists/:checklistId/publish` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `POST /tenant/checklists/applicability` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `POST /tow-drivers` | /cadastros/guincheiros |
| `POST /tow-drivers/from-user` | /users |
| `POST /users` | /users |
| `POST /users/:userId/permission-grants` | /users |
| `POST /users/access-grants` | /users |
| `POST /vehicle-types` | /cadastros/tipos-veiculo |
| `POST /vehicles` | /work-orders/new |
| `POST /work-orders` | /work-orders/new |
| `POST /work-orders/:workOrderId/attachments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/cancel` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/comments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/duplicate` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/financial-items` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode` | /operations/map, /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode-destination` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/invoice` | /work-orders, /work-orders/:workOrderId |
| `POST /yard-areas/:areaId/spots` | /patios/patios/:yardId |
| `POST /yard-groups` | /patios/patios |
| `POST /yards` | /patios/patios, /patios/patios/:yardId |
| `POST /yards/:yardId/areas` | /patios/patios/:yardId |
| `PUT /impound-processes/:processId/inspection` | /patios/patios/:yardId, /patios/processos/:processId |
| `PUT /impound-processes/:processId/service-order-link` | /patios/processos/:processId |
| `PUT /parties/external-lookups/limits/:userId` | /administrator/settings |
| `PUT /parties/process-filters/preferences` | /patios/processos |
| `PUT /parties/registry/preferences` | /cadastros/pessoas |
| `PUT /platform/billing/tenants/:tenantId/billing-profile` | /platform/tenants, /platform/tenants/:tenantId |
| `PUT /platform/billing/tenants/:tenantId/subscription` | /platform/tenants, /platform/tenants/:tenantId |
| `PUT /platform/tenants/:tenantId/fleet-access/:userId` | /platform/tenants/:tenantId |
| `PUT /provider-connections/:connectionId/credentials` | /administrator/settings/integrations |
| `PUT /tenant-settings/:key` | /administrator/settings |
| `PUT /users/:userId/access-scope` | /users |

### tenant_admin

- Rótulo de UI: **Administrador** · tipo de menu: **admin** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **427**

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/dashboard` | VISÃO GERAL |
| `/approvals` | OPERAÇÃO |
| `/approvals/:approvalId` | — (só por link) |
| `/cadastros/pessoas` | GESTÃO |
| `/cadastros/clientes` | GESTÃO |
| `/cadastros/viaturas` | FROTA |
| `/cadastros/reboques` | FROTA |
| `/cadastros/guincheiros` | FROTA |
| `/cadastros/equipes` | GESTÃO |
| `/cadastros/servicos` | GESTÃO |
| `/cadastros/tabelas-valores` | GESTÃO |
| `/cadastros/tarifas` | GESTÃO |
| `/cadastros/filiais` | GESTÃO |
| `/cadastros/financeiras` | GESTÃO |
| `/cadastros/credenciais-autoridade` | ADMINISTRAÇÃO |
| `/cadastros/fornecedores` | GESTÃO |
| `/cadastros/tags` | GESTÃO |
| `/cadastros/classificacoes-financeiras` | GESTÃO |
| `/relatorios/entradas-saidas` | RELATÓRIOS |
| `/relatorios/remocoes` | RELATÓRIOS |
| `/relatorios/estoque` | RELATÓRIOS |
| `/relatorios/faturamento` | RELATÓRIOS |
| `/relatorios/financeiro` | RELATÓRIOS |
| `/relatorios/autoridade-mensal` | RELATÓRIOS |
| `/relatorios/edital-notificacao` | RELATÓRIOS |
| `/cadastros/orgaos-unidades` | PÁTIOS |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/tipos-veiculo` | GESTÃO |
| `/cadastros/cidades` | GESTÃO |
| `/cadastros/pontos-interesse` | GESTÃO |
| `/cadastros/profissionais` | GESTÃO |
| `/patios/patios` | PÁTIOS |
| `/patios/patios/:yardId` | — (só por link) |
| `/patios/processos` | PÁTIOS |
| `/patios/conferencia-vistorias` | PÁTIOS |
| `/patios/processos/qr/:code` | — (só por link) |
| `/patios/processos/:processId` | — (só por link) |
| `/patios/liberacoes` | PÁTIOS |
| `/patios/caixa` | PÁTIOS |
| `/patios/outros-destinos` | PÁTIOS |
| `/patios/ordens-judiciais` | PÁTIOS |
| `/patios/pedidos` | PÁTIOS |
| `/patios/notificacoes` | PÁTIOS |
| `/patios/apresentacoes` | — (só por link) |
| `/patios/leiloes` | PÁTIOS |
| `/patios/perfis` | PÁTIOS |
| `/patios/tarifas` | PÁTIOS |
| `/patios/painel` | PÁTIOS |
| `/fleet/fuel` | FROTA |
| `/fleet/maintenance` | FROTA |
| `/fleet/purchase-orders` | FROTA |
| `/fleet/fines` | FROTA |
| `/fleet/insurance` | FROTA |
| `/fleet/damages` | FROTA |
| `/fleet/statement` | FROTA |
| `/fleet/statement/:operatorProfileId` | — (só por link) |
| `/inventory` | GESTÃO |
| `/inventory/:id` | — (só por link) |
| `/users` | ADMINISTRAÇÃO |
| `/controle/usuarios/perfis` | ADMINISTRAÇÃO |
| `/audit` | ADMINISTRAÇÃO |
| `/controle/usuarios/logs` | — (só por link) |
| `/controle/usuarios/acessos` | ADMINISTRAÇÃO |
| `/controle/usuarios/sessoes` | ADMINISTRAÇÃO |
| `/telemetria/quilometragem` | TELEMETRIA |
| `/telemetria/acessos` | TELEMETRIA |
| `/telemetria/recusas` | TELEMETRIA |
| `/telemetria/dispositivos` | TELEMETRIA |
| `/telemetria/rastreamento` | TELEMETRIA |
| `/field-operators` | — (só por link) |
| `/dispatch/console` | — (só por link) |
| `/finance` | GESTÃO |
| `/group` | VISÃO GERAL |
| `/finance/documentos-fiscais` | — (só por link) |
| `/finance/cheques` | GESTÃO |
| `/finance/fechamento` | GESTÃO |
| `/finance/repasses` | GESTÃO |
| `/finance/commissions` | GESTÃO |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/operations/map` | OPERAÇÃO |
| `/operations/dispatches` | OPERAÇÃO |
| `/operations/quotes` | OPERAÇÃO |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/administrator/settings` | ADMINISTRAÇÃO |
| `/administrator/settings/finance/fiscal` | ADMINISTRAÇÃO |
| `/administrator/settings/integrations` | ADMINISTRAÇÃO |
| `/administrator/subscription` | ADMINISTRAÇÃO |
| `/legacy-archive` | ADMINISTRAÇÃO |
| `/legacy-archive/access-log` | — (só por link) |
| `/legacy-archive/media` | — (só por link) |
| `/legacy-import/holds` | — (só por link) |
| `/work-orders` | OPERAÇÃO |
| `/work-orders/new` | — (só por link) |
| `/work-orders/:workOrderId` | — (só por link) |
| `/logistics` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |
| `/controle/notificacoes` | ADMINISTRAÇÃO |
| `/finance?aba=rec` | GESTÃO — **no menu, mas o guard recusa** |
| `/finance?aba=pag` | GESTÃO — **no menu, mas o guard recusa** |
| `/legacy-import/holds?vista=contas` | ADMINISTRAÇÃO — **no menu, mas o guard recusa** |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 263

| Ação | Telas |
| --- | --- |
| `DELETE /attachments/:attachmentId` | /patios/processos/:processId |
| `DELETE /branches/:branchId/logo` | /cadastros/filiais |
| `DELETE /cheques/:chequeId` | /finance/cheques |
| `DELETE /financial-accounts/:financialAccountId` | /finance |
| `DELETE /financial-entries/:financialEntryId` | /finance |
| `DELETE /impound-processes/:processId/spot` | /patios/patios/:yardId, /patios/processos/:processId |
| `DELETE /notifications/scheduled/:scheduledNotificationId` | /notifications |
| `DELETE /notifications/scheduled/central/:scheduledNotificationId` | /controle/notificacoes |
| `DELETE /teams/:teamId/members/:userId` | /cadastros/equipes, /work-orders/new |
| `DELETE /users/:userId/organization-view` | /users |
| `DELETE /users/:userId/permission-grants/:grantId` | /users |
| `DELETE /work-orders/:workOrderId/attachments/:attachmentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /authority-removals/:callId/triage` | /dispatch/console, /patios/pedidos |
| `PATCH /authority-units/:unitId` | /cadastros/credenciais-autoridade |
| `PATCH /branches/:branchId` | /cadastros/filiais |
| `PATCH /cheques/:chequeId` | /finance/cheques |
| `PATCH /customers/:customerId` | /cadastros/clientes, /work-orders/new |
| `PATCH /cycle-counts/:cycleCountId/entries/:entryId` | /inventory |
| `PATCH /expense-policies/:policyId` | /finance |
| `PATCH /financial-accounts/:financialAccountId` | /finance |
| `PATCH /financial-entries/:financialEntryId/reconcile` | /finance |
| `PATCH /financial-institutions/:financialInstitutionId` | /patios/processos/:processId |
| `PATCH /geographic-codes/:codeId` | /cadastros/cidades |
| `PATCH /impound-processes/:processId` | /patios/processos/:processId |
| `PATCH /impound-processes/:processId/legal-restrictions/:restrictionId` | /patios/processos/:processId |
| `PATCH /impound-processes/:processId/presentations/:presentationId` | /patios/apresentacoes |
| `PATCH /inventory-items/:itemId` | /inventory, /inventory/:id |
| `PATCH /jurisdiction-profiles/:profileId` | /patios/perfis |
| `PATCH /letter-cadastros/authority-seals/:id` | /patios/notificacoes |
| `PATCH /mobile/checklist-runs/:runId` | /operations/checklists/vistoria/:runId |
| `PATCH /operations/dispatches/:dispatchId/reassign` | /operations/dispatches |
| `PATCH /operations/dispatches/:dispatchId/status` | /operations/dispatches, /work-orders |
| `PATCH /operator-profiles/:profileId` | /cadastros/profissionais |
| `PATCH /parties/:partyId` | /cadastros/pessoas |
| `PATCH /parties/:partyId/address` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `PATCH /pois/:poiId` | /cadastros/pontos-interesse |
| `PATCH /price-tables/:priceTableId` | /cadastros/tabelas-valores, /patios/tarifas |
| `PATCH /price-tables/yard-sheet-items/:itemId` | /patios/patios/:yardId |
| `PATCH /provider-vehicles/:vehicleId` | /patios/processos/:processId |
| `PATCH /service-catalog/:serviceId` | /work-orders/new |
| `PATCH /service-quotes/:serviceQuoteId` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `PATCH /service-quotes/:serviceQuoteId/status` | /operations/quotes |
| `PATCH /suppliers/:supplierId` | /cadastros/fornecedores, /finance |
| `PATCH /tags/:tagId` | /cadastros/tags |
| `PATCH /teams/:teamId` | /cadastros/equipes, /work-orders/new |
| `PATCH /tenant/checklists/:checklistId` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `PATCH /tenant/checklists/applicability/:ruleId` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `PATCH /tow-drivers/:driverId` | /cadastros/guincheiros |
| `PATCH /users/:userId` | /users |
| `PATCH /users/me/personal-data` | /users |
| `PATCH /vehicle-types/:vehicleTypeId` | /cadastros/tipos-veiculo |
| `PATCH /vehicles/:vehicleId` | /work-orders/new |
| `PATCH /work-orders/:workOrderId/checklists` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/mileage` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/status` | /work-orders |
| `PATCH /work-orders/:workOrderId/yard` | /work-orders, /work-orders/:workOrderId |
| `PATCH /yard-areas/:areaId` | /patios/patios/:yardId |
| `PATCH /yard-groups/:groupId` | /patios/patios |
| `PATCH /yard-spots/:spotId` | /patios/patios/:yardId |
| `PATCH /yards/:yardId` | /patios/patios, /patios/patios/:yardId |
| `POST /approvals/:approvalId/approve` | /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId |
| `POST /approvals/:approvalId/reject` | /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId |
| `POST /attachments` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auction-events/:eventId/lots/:lotId/withdraw` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auth/active-tenant` | /group, /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /administrator/settings, /administrator/settings/integrations, /administrator/subscription, /approvals, /approvals/:approvalId, /audit, /cadastros/cidades, /cadastros/clientes, /cadastros/credenciais-autoridade, /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/guincheiros, /cadastros/pessoas, /cadastros/pontos-interesse, /cadastros/profissionais, /cadastros/tabelas-valores, /cadastros/tags, /cadastros/tipos-veiculo, /change-password, /controle/notificacoes, /controle/usuarios/acessos, /controle/usuarios/logs, /controle/usuarios/perfis, /controle/usuarios/sessoes, /dashboard, /dispatch/console, /field-operators, /finance, /finance/cheques, /finance/commissions, /group, /inventory, /inventory/:id, /legacy-archive/access-log, /legacy-archive/media, /legacy-import/holds, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /operations/dispatches, /operations/map, /operations/quotes, /patios/apresentacoes, /patios/conferencia-vistorias, /patios/liberacoes, /patios/notificacoes, /patios/painel, /patios/patios, /patios/patios/:yardId, /patios/pedidos, /patios/perfis, /patios/processos, /patios/processos/qr/:code, /patios/tarifas, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /telemetria/acessos, /telemetria/dispositivos, /telemetria/quilometragem, /telemetria/rastreamento, /telemetria/recusas, /users, /work-orders, /work-orders/:workOrderId, /work-orders/new |
| `POST /auth/users/:userId/invite` | /users |
| `POST /auth/users/:userId/reset-password` | /users |
| `POST /auth/users/:userId/reset-second-factor` | /users |
| `POST /authority-credentials` | /cadastros/credenciais-autoridade |
| `POST /authority-credentials/:credentialId/access-link` | /cadastros/credenciais-autoridade |
| `POST /authority-credentials/:credentialId/photo-upload` | /cadastros/credenciais-autoridade |
| `POST /authority-removals/:callId/merge` | /dispatch/console, /patios/pedidos |
| `POST /authority-removals/:callId/receive` | /dispatch/console, /patios/pedidos |
| `POST /branches` | /cadastros/filiais |
| `POST /branches/:branchId/logo` | /cadastros/filiais |
| `POST /cheques` | /finance/cheques |
| `POST /cheques/:chequeId/bounce` | /finance/cheques |
| `POST /cheques/:chequeId/cancel` | /finance, /finance/cheques |
| `POST /cheques/:chequeId/clear` | /finance/cheques |
| `POST /cheques/:chequeId/deposit` | /finance/cheques |
| `POST /cheques/:chequeId/unlink-title` | /finance |
| `POST /commissions/policies` | /finance/commissions |
| `POST /commissions/settlements` | /finance/commissions |
| `POST /customers` | /cadastros/clientes, /work-orders/new |
| `POST /cycle-counts` | /inventory |
| `POST /cycle-counts/:cycleCountId/cancel` | /inventory |
| `POST /cycle-counts/:cycleCountId/close` | /inventory |
| `POST /expense-policies` | /finance |
| `POST /expense-reports` | /finance |
| `POST /financial-accounts` | /finance |
| `POST /financial-entries` | /finance |
| `POST /financial-entries/:financialEntryId/reverse` | /finance |
| `POST /financial-institutions` | /patios/processos/:processId |
| `POST /financial-title-settlement-batches` | /finance |
| `POST /financial-titles/:financialTitleId/pay` | /finance |
| `POST /financial-yard-stamps/batches` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/apply` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/exclude` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/undo` | /finance |
| `POST /geographic-codes` | /cadastros/cidades |
| `POST /impound-late-entry-grants` | /users |
| `POST /impound-processes` | /patios/processos |
| `POST /impound-processes/:id/online-payments/:intentId/apply-held` | /patios/liberacoes |
| `POST /impound-processes/:processId/auction/appraisal` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/attempts` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/close` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/default` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/deserted` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/edicts` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/eligibility` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/lot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup-authorization` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/prep` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclaim` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclassify-scrap` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclassify-unrecoverable` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/relot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/sale` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement/claim-balance` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement/revert-funset` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/withdraw-settled` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/charge-comments` | /patios/processos/:processId |
| `POST /impound-processes/:processId/charges` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/charges/:chargeId/nfse` | /patios/processos/:processId |
| `POST /impound-processes/:processId/documents/:documentType/issue-and-print` | /patios/apresentacoes |
| `POST /impound-processes/:processId/entry-charges` | /patios/processos/:processId |
| `POST /impound-processes/:processId/exits` | /patios/processos/:processId |
| `POST /impound-processes/:processId/external-owner-lookup` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/external-vehicle-lookup` | /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/complete` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/photos` | /patios/conferencia-vistorias, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/photos/:photoId/invalidate` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/versions` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/judicial-exit` | /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents/:documentId/files` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents/:documentId/void` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/issue` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/letter` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/waive` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/register-performed` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/parties` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/parties/:roleId/end` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/presentations/:presentationId/complete` | /patios/apresentacoes |
| `POST /impound-processes/:processId/presentations/:presentationId/notify` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/presentations/:presentationId/void` | /patios/apresentacoes |
| `POST /impound-processes/:processId/received-documents` | /patios/processos/:processId |
| `POST /impound-processes/:processId/received-documents/:documentId/void` | /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-documents/confirm` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-pending` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reentry` | /patios/processos/:processId |
| `POST /impound-processes/:processId/release/approve` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/approve/undo` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/checks` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/consume` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/for-repair/return` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/for-repair/start` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/legacy-billed-period` | /patios/liberacoes |
| `POST /impound-processes/:processId/release/recipient` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/revert` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/start` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/transport` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/spot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/spot/move` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/transitions` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/yard-transfers/:transferId/cancel` | /patios/processos, /patios/processos/:processId |
| `POST /impound-processes/:processId/yard-transfers/:transferId/receive` | /patios/processos, /patios/processos/:processId |
| `POST /inventory-items` | /inventory, /inventory/:id |
| `POST /inventory-items/abc-recalculate` | /inventory |
| `POST /jurisdiction-profiles` | /patios/perfis |
| `POST /legacy-import/issues/:issueId/resolve` | /legacy-import/holds |
| `POST /legacy-import/user-reactivations/:reconciliationId/approve` | /legacy-import/holds |
| `POST /legacy-import/user-reactivations/:reconciliationId/resend-invitation` | /legacy-import/holds |
| `POST /letter-cadastros/authority-seals` | /patios/notificacoes |
| `POST /mobile/checklist-runs` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/acknowledgement` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/attachments` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/collection-justification` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/complete` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/divergence` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/markers` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/reopen` | /patios/patios/:yardId |
| `POST /notifications/:notificationId/archive` | /notifications |
| `POST /notifications/:notificationId/read` | /notifications |
| `POST /notifications/fleet-alerts/run` | /notifications |
| `POST /notifications/read-all` | /notifications |
| `POST /notifications/scheduled` | /controle/notificacoes, /notifications |
| `POST /operations/dispatches` | /operations/dispatches, /operations/map |
| `POST /operations/map/routes` | /operations/map |
| `POST /operator-profiles` | /cadastros/profissionais |
| `POST /parties` | /cadastros/pessoas |
| `POST /parties/registry/search` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /payouts/yards/:yardId/recipients` | /patios/patios/:yardId |
| `POST /payouts/yards/:yardId/recipients/:recipientId/confirm-account` | /patios/patios/:yardId |
| `POST /payouts/yards/:yardId/rules` | /patios/patios/:yardId |
| `POST /payouts/yards/:yardId/rules/:ruleId/activate` | /patios/patios/:yardId |
| `POST /payouts/yards/:yardId/tax-profile` | /patios/patios/:yardId |
| `POST /pois` | /cadastros/pontos-interesse |
| `POST /price-tables` | /cadastros/tabelas-valores, /patios/tarifas |
| `POST /price-tables/yard-sheets` | /patios/patios/:yardId |
| `POST /price-tables/yard-sheets/:sheetId/items` | /patios/patios/:yardId |
| `POST /provider-connections` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/activate` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/default` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/retire` | /administrator/settings/integrations |
| `POST /service-catalog` | /work-orders/new |
| `POST /service-quotes` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/approve` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/reject` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/share` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /sessions/:id/revoke` | /controle/usuarios/sessoes |
| `POST /stock-movements` | /inventory, /inventory/:id |
| `POST /stock-movements/:movementId/reverse` | /inventory, /inventory/:id |
| `POST /suppliers` | /cadastros/fornecedores, /finance |
| `POST /tags` | /cadastros/tags |
| `POST /teams` | /cadastros/equipes, /work-orders/new |
| `POST /teams/:teamId/members` | /cadastros/equipes, /work-orders/new |
| `POST /tenant/checklists` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `POST /tenant/checklists/:checklistId/publish` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `POST /tenant/checklists/applicability` | /operations/checklists, /operations/checklists/montagem/:checklistId |
| `POST /tow-drivers` | /cadastros/guincheiros |
| `POST /tow-drivers/from-user` | /users |
| `POST /users` | /users |
| `POST /users/:userId/permission-grants` | /users |
| `POST /users/access-grants` | /users |
| `POST /vehicle-types` | /cadastros/tipos-veiculo |
| `POST /vehicles` | /work-orders/new |
| `POST /work-orders` | /work-orders/new |
| `POST /work-orders/:workOrderId/attachments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/cancel` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/comments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/duplicate` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/financial-items` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode` | /operations/map, /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode-destination` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/invoice` | /work-orders, /work-orders/:workOrderId |
| `POST /yard-areas/:areaId/spots` | /patios/patios/:yardId |
| `POST /yard-groups` | /patios/patios |
| `POST /yards` | /patios/patios, /patios/patios/:yardId |
| `POST /yards/:yardId/areas` | /patios/patios/:yardId |
| `PUT /authority-removals/preferences` | /dispatch/console |
| `PUT /impound-processes/:processId/inspection` | /patios/patios/:yardId, /patios/processos/:processId |
| `PUT /impound-processes/:processId/service-order-link` | /patios/processos/:processId |
| `PUT /parties/external-lookups/limits/:userId` | /administrator/settings |
| `PUT /parties/process-filters/preferences` | /patios/processos |
| `PUT /parties/registry/preferences` | /cadastros/pessoas |
| `PUT /provider-connections/:connectionId/credentials` | /administrator/settings/integrations |
| `PUT /tenant-settings/:key` | /administrator/settings |
| `PUT /users/:userId/access-scope` | /users |
| `PUT /users/:userId/organization-view` | /users |

### manager

- Rótulo de UI: **Gestor Operacional** · tipo de menu: **gestor** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **230**
- Itens do menu do tipo escondidos pelo menu do backend: `/cadastros/reboques`, `/cadastros/guincheiros`, `/controle/usuarios/perfis`, `/cadastros/credenciais-autoridade`, `/administrator/settings/integrations`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/dashboard` | VISÃO GERAL |
| `/approvals` | OPERAÇÃO |
| `/approvals/:approvalId` | — (só por link) |
| `/cadastros/pessoas` | GESTÃO |
| `/cadastros/clientes` | GESTÃO |
| `/cadastros/viaturas` | FROTA |
| `/cadastros/equipes` | GESTÃO |
| `/cadastros/servicos` | GESTÃO |
| `/cadastros/tabelas-valores` | GESTÃO |
| `/cadastros/tarifas` | GESTÃO |
| `/cadastros/filiais` | GESTÃO |
| `/cadastros/financeiras` | GESTÃO |
| `/cadastros/fornecedores` | GESTÃO |
| `/cadastros/tags` | GESTÃO |
| `/cadastros/classificacoes-financeiras` | GESTÃO |
| `/relatorios/entradas-saidas` | RELATÓRIOS |
| `/relatorios/remocoes` | RELATÓRIOS |
| `/relatorios/estoque` | RELATÓRIOS |
| `/relatorios/faturamento` | RELATÓRIOS |
| `/relatorios/financeiro` | RELATÓRIOS |
| `/relatorios/autoridade-mensal` | RELATÓRIOS |
| `/relatorios/edital-notificacao` | RELATÓRIOS |
| `/cadastros/orgaos-unidades` | PÁTIOS |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/tipos-veiculo` | GESTÃO |
| `/cadastros/cidades` | GESTÃO |
| `/cadastros/pontos-interesse` | GESTÃO |
| `/cadastros/profissionais` | GESTÃO |
| `/patios/patios` | PÁTIOS |
| `/patios/patios/:yardId` | — (só por link) |
| `/patios/processos` | PÁTIOS |
| `/patios/conferencia-vistorias` | PÁTIOS |
| `/patios/processos/qr/:code` | — (só por link) |
| `/patios/processos/:processId` | — (só por link) |
| `/patios/liberacoes` | PÁTIOS |
| `/patios/caixa` | PÁTIOS |
| `/patios/outros-destinos` | PÁTIOS |
| `/patios/ordens-judiciais` | PÁTIOS |
| `/patios/pedidos` | PÁTIOS |
| `/patios/notificacoes` | PÁTIOS |
| `/patios/apresentacoes` | — (só por link) |
| `/patios/leiloes` | PÁTIOS |
| `/patios/perfis` | PÁTIOS |
| `/patios/tarifas` | PÁTIOS |
| `/patios/painel` | PÁTIOS |
| `/fleet/fuel` | FROTA |
| `/fleet/maintenance` | FROTA |
| `/fleet/purchase-orders` | FROTA |
| `/fleet/fines` | FROTA |
| `/fleet/insurance` | FROTA |
| `/fleet/damages` | FROTA |
| `/fleet/statement` | FROTA |
| `/fleet/statement/:operatorProfileId` | — (só por link) |
| `/inventory` | GESTÃO |
| `/inventory/:id` | — (só por link) |
| `/users` | ADMINISTRAÇÃO |
| `/audit` | ADMINISTRAÇÃO |
| `/controle/usuarios/logs` | — (só por link) |
| `/controle/usuarios/acessos` | ADMINISTRAÇÃO |
| `/telemetria/quilometragem` | TELEMETRIA |
| `/telemetria/acessos` | TELEMETRIA |
| `/telemetria/recusas` | TELEMETRIA |
| `/telemetria/dispositivos` | TELEMETRIA |
| `/telemetria/rastreamento` | TELEMETRIA |
| `/field-operators` | — (só por link) |
| `/dispatch/console` | — (só por link) |
| `/finance` | GESTÃO |
| `/group` | VISÃO GERAL |
| `/finance/documentos-fiscais` | — (só por link) |
| `/finance/cheques` | GESTÃO |
| `/finance/fechamento` | GESTÃO |
| `/finance/repasses` | GESTÃO |
| `/finance/commissions` | GESTÃO |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/operations/map` | OPERAÇÃO |
| `/operations/dispatches` | OPERAÇÃO |
| `/operations/quotes` | OPERAÇÃO |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/administrator/settings` | ADMINISTRAÇÃO |
| `/administrator/settings/finance/fiscal` | ADMINISTRAÇÃO |
| `/administrator/subscription` | ADMINISTRAÇÃO |
| `/legacy-archive` | ADMINISTRAÇÃO |
| `/legacy-archive/media` | — (só por link) |
| `/work-orders` | OPERAÇÃO |
| `/work-orders/new` | — (só por link) |
| `/work-orders/:workOrderId` | — (só por link) |
| `/logistics` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |
| `/controle/notificacoes` | ADMINISTRAÇÃO |
| `/finance?aba=rec` | GESTÃO — **no menu, mas o guard recusa** |
| `/finance?aba=pag` | GESTÃO — **no menu, mas o guard recusa** |
| `/controle/usuarios/sessoes` | ADMINISTRAÇÃO — **no menu, mas o guard recusa** |
| `/legacy-import/holds?vista=contas` | ADMINISTRAÇÃO — **no menu, mas o guard recusa** |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 201

| Ação | Telas |
| --- | --- |
| `DELETE /attachments/:attachmentId` | /patios/processos/:processId |
| `DELETE /branches/:branchId/logo` | /cadastros/filiais |
| `DELETE /impound-processes/:processId/spot` | /patios/patios/:yardId, /patios/processos/:processId |
| `DELETE /notifications/scheduled/:scheduledNotificationId` | /notifications |
| `DELETE /notifications/scheduled/central/:scheduledNotificationId` | /controle/notificacoes |
| `DELETE /teams/:teamId/members/:userId` | /cadastros/equipes, /work-orders/new |
| `DELETE /users/:userId/organization-view` | /users |
| `DELETE /users/:userId/permission-grants/:grantId` | /users |
| `DELETE /work-orders/:workOrderId/attachments/:attachmentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /authority-removals/:callId/triage` | /dispatch/console, /patios/pedidos |
| `PATCH /branches/:branchId` | /cadastros/filiais |
| `PATCH /customers/:customerId` | /cadastros/clientes, /work-orders/new |
| `PATCH /cycle-counts/:cycleCountId/entries/:entryId` | /inventory |
| `PATCH /expense-policies/:policyId` | /finance |
| `PATCH /financial-institutions/:financialInstitutionId` | /patios/processos/:processId |
| `PATCH /impound-processes/:processId` | /patios/processos/:processId |
| `PATCH /impound-processes/:processId/legal-restrictions/:restrictionId` | /patios/processos/:processId |
| `PATCH /impound-processes/:processId/presentations/:presentationId` | /patios/apresentacoes |
| `PATCH /inventory-items/:itemId` | /inventory, /inventory/:id |
| `PATCH /jurisdiction-profiles/:profileId` | /patios/perfis |
| `PATCH /letter-cadastros/authority-seals/:id` | /patios/notificacoes |
| `PATCH /mobile/checklist-runs/:runId` | /operations/checklists/vistoria/:runId |
| `PATCH /operations/dispatches/:dispatchId/reassign` | /operations/dispatches |
| `PATCH /operations/dispatches/:dispatchId/status` | /operations/dispatches, /work-orders |
| `PATCH /operator-profiles/:profileId` | /cadastros/profissionais |
| `PATCH /pois/:poiId` | /cadastros/pontos-interesse |
| `PATCH /price-tables/:priceTableId` | /cadastros/tabelas-valores, /patios/tarifas |
| `PATCH /price-tables/yard-sheet-items/:itemId` | /patios/patios/:yardId |
| `PATCH /service-catalog/:serviceId` | /work-orders/new |
| `PATCH /service-quotes/:serviceQuoteId` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `PATCH /service-quotes/:serviceQuoteId/status` | /operations/quotes |
| `PATCH /suppliers/:supplierId` | /cadastros/fornecedores, /finance |
| `PATCH /tags/:tagId` | /cadastros/tags |
| `PATCH /teams/:teamId` | /cadastros/equipes, /work-orders/new |
| `PATCH /users/me/personal-data` | /users |
| `PATCH /vehicle-types/:vehicleTypeId` | /cadastros/tipos-veiculo |
| `PATCH /vehicles/:vehicleId` | /work-orders/new |
| `PATCH /work-orders/:workOrderId/checklists` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/mileage` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/status` | /work-orders |
| `PATCH /work-orders/:workOrderId/yard` | /work-orders, /work-orders/:workOrderId |
| `PATCH /yard-areas/:areaId` | /patios/patios/:yardId |
| `PATCH /yard-groups/:groupId` | /patios/patios |
| `PATCH /yard-spots/:spotId` | /patios/patios/:yardId |
| `PATCH /yards/:yardId` | /patios/patios, /patios/patios/:yardId |
| `POST /approvals/:approvalId/approve` | /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId |
| `POST /approvals/:approvalId/reject` | /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId |
| `POST /attachments` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auction-events/:eventId/lots/:lotId/withdraw` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auth/active-tenant` | /group, /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /administrator/settings, /administrator/subscription, /approvals, /approvals/:approvalId, /audit, /cadastros/cidades, /cadastros/clientes, /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/pessoas, /cadastros/pontos-interesse, /cadastros/profissionais, /cadastros/tabelas-valores, /cadastros/tags, /cadastros/tipos-veiculo, /change-password, /controle/notificacoes, /controle/usuarios/acessos, /controle/usuarios/logs, /dashboard, /dispatch/console, /field-operators, /finance, /finance/cheques, /finance/commissions, /group, /inventory, /inventory/:id, /legacy-archive/media, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /operations/dispatches, /operations/map, /operations/quotes, /patios/apresentacoes, /patios/conferencia-vistorias, /patios/liberacoes, /patios/notificacoes, /patios/painel, /patios/patios, /patios/patios/:yardId, /patios/pedidos, /patios/perfis, /patios/processos, /patios/processos/qr/:code, /patios/tarifas, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /telemetria/acessos, /telemetria/dispositivos, /telemetria/quilometragem, /telemetria/rastreamento, /telemetria/recusas, /users, /work-orders, /work-orders/:workOrderId, /work-orders/new |
| `POST /authority-removals/:callId/merge` | /dispatch/console, /patios/pedidos |
| `POST /authority-removals/:callId/receive` | /dispatch/console, /patios/pedidos |
| `POST /branches` | /cadastros/filiais |
| `POST /branches/:branchId/logo` | /cadastros/filiais |
| `POST /commissions/policies` | /finance/commissions |
| `POST /customers` | /cadastros/clientes, /work-orders/new |
| `POST /cycle-counts` | /inventory |
| `POST /cycle-counts/:cycleCountId/cancel` | /inventory |
| `POST /cycle-counts/:cycleCountId/close` | /inventory |
| `POST /expense-policies` | /finance |
| `POST /expense-reports` | /finance |
| `POST /financial-institutions` | /patios/processos/:processId |
| `POST /impound-late-entry-grants` | /users |
| `POST /impound-processes` | /patios/processos |
| `POST /impound-processes/:id/online-payments/:intentId/apply-held` | /patios/liberacoes |
| `POST /impound-processes/:processId/auction/appraisal` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/attempts` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/close` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/default` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/deserted` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/edicts` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/eligibility` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/lot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup-authorization` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/prep` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclaim` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclassify-scrap` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/reclassify-unrecoverable` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/relot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/sale` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement/claim-balance` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/settlement/revert-funset` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/auction/withdraw-settled` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/charge-comments` | /patios/processos/:processId |
| `POST /impound-processes/:processId/charges` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/charges/:chargeId/nfse` | /patios/processos/:processId |
| `POST /impound-processes/:processId/documents/:documentType/issue-and-print` | /patios/apresentacoes |
| `POST /impound-processes/:processId/entry-charges` | /patios/processos/:processId |
| `POST /impound-processes/:processId/exits` | /patios/processos/:processId |
| `POST /impound-processes/:processId/external-owner-lookup` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/external-vehicle-lookup` | /patios/processos/:processId |
| `POST /impound-processes/:processId/hold` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/hold/release` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/complete` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/photos` | /patios/conferencia-vistorias, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/photos/:photoId/invalidate` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/versions` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/judicial-exit` | /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents/:documentId/files` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/manual-fiscal-documents/:documentId/void` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/issue` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/letter` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/:notificationId/waive` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/register-performed` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/parties` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/parties/:roleId/end` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/presentations/:presentationId/complete` | /patios/apresentacoes |
| `POST /impound-processes/:processId/presentations/:presentationId/notify` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/presentations/:presentationId/void` | /patios/apresentacoes |
| `POST /impound-processes/:processId/received-documents` | /patios/processos/:processId |
| `POST /impound-processes/:processId/received-documents/:documentId/void` | /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-documents/confirm` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-pending` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reentry` | /patios/processos/:processId |
| `POST /impound-processes/:processId/release/approve` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/approve/undo` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/checks` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/consume` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/for-repair/return` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/for-repair/start` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/legacy-billed-period` | /patios/liberacoes |
| `POST /impound-processes/:processId/release/recipient` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/revert` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/start` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/release/transport` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/spot` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/spot/move` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/transitions` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/yard-transfers/:transferId/cancel` | /patios/processos, /patios/processos/:processId |
| `POST /impound-processes/:processId/yard-transfers/:transferId/receive` | /patios/processos, /patios/processos/:processId |
| `POST /inventory-items` | /inventory, /inventory/:id |
| `POST /inventory-items/abc-recalculate` | /inventory |
| `POST /jurisdiction-profiles` | /patios/perfis |
| `POST /letter-cadastros/authority-seals` | /patios/notificacoes |
| `POST /mobile/checklist-runs` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/acknowledgement` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/attachments` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/collection-justification` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/complete` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/divergence` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/markers` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/reopen` | /patios/patios/:yardId |
| `POST /notifications/:notificationId/archive` | /notifications |
| `POST /notifications/:notificationId/read` | /notifications |
| `POST /notifications/fleet-alerts/run` | /notifications |
| `POST /notifications/read-all` | /notifications |
| `POST /notifications/scheduled` | /controle/notificacoes, /notifications |
| `POST /operations/dispatches` | /operations/dispatches, /operations/map |
| `POST /operations/map/routes` | /operations/map |
| `POST /operator-profiles` | /cadastros/profissionais |
| `POST /parties/registry/search` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /pois` | /cadastros/pontos-interesse |
| `POST /price-tables` | /cadastros/tabelas-valores, /patios/tarifas |
| `POST /price-tables/yard-sheets` | /patios/patios/:yardId |
| `POST /price-tables/yard-sheets/:sheetId/items` | /patios/patios/:yardId |
| `POST /service-catalog` | /work-orders/new |
| `POST /service-quotes` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/approve` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/reject` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/share` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /stock-movements` | /inventory, /inventory/:id |
| `POST /stock-movements/:movementId/reverse` | /inventory, /inventory/:id |
| `POST /suppliers` | /cadastros/fornecedores, /finance |
| `POST /tags` | /cadastros/tags |
| `POST /teams` | /cadastros/equipes, /work-orders/new |
| `POST /teams/:teamId/members` | /cadastros/equipes, /work-orders/new |
| `POST /users/:userId/permission-grants` | /users |
| `POST /vehicle-types` | /cadastros/tipos-veiculo |
| `POST /vehicles` | /work-orders/new |
| `POST /work-orders` | /work-orders/new |
| `POST /work-orders/:workOrderId/attachments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/cancel` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/comments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/duplicate` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/financial-items` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode` | /operations/map, /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode-destination` | /work-orders, /work-orders/:workOrderId |
| `POST /yard-areas/:areaId/spots` | /patios/patios/:yardId |
| `POST /yard-groups` | /patios/patios |
| `POST /yards` | /patios/patios, /patios/patios/:yardId |
| `POST /yards/:yardId/areas` | /patios/patios/:yardId |
| `PUT /authority-removals/preferences` | /dispatch/console |
| `PUT /impound-processes/:processId/inspection` | /patios/patios/:yardId, /patios/processos/:processId |
| `PUT /impound-processes/:processId/service-order-link` | /patios/processos/:processId |
| `PUT /parties/process-filters/preferences` | /patios/processos |
| `PUT /parties/registry/preferences` | /cadastros/pessoas |
| `PUT /users/:userId/organization-view` | /users |

### operator

- Rótulo de UI: **Operador Logistico** · tipo de menu: **dispatcher** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **94**
- Itens do menu do tipo escondidos pelo menu do backend: `/cadastros/reboques`, `/cadastros/guincheiros`, `/cadastros/pessoas`, `/patios/caixa`, `/relatorios/estoque`, `/relatorios/faturamento`, `/relatorios/financeiro`, `/relatorios/autoridade-mensal`, `/relatorios/edital-notificacao`, `/telemetria/quilometragem`, `/telemetria/acessos`, `/telemetria/recusas`, `/telemetria/dispositivos`, `/telemetria/rastreamento`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/dashboard` | VISÃO GERAL |
| `/approvals` | OPERAÇÃO |
| `/approvals/:approvalId` | — (só por link) |
| `/cadastros/clientes` | GESTÃO |
| `/cadastros/viaturas` | FROTA |
| `/cadastros/equipes` | GESTÃO |
| `/cadastros/servicos` | GESTÃO |
| `/cadastros/tabelas-valores` | GESTÃO |
| `/cadastros/tarifas` | GESTÃO |
| `/cadastros/filiais` | — (só por link) |
| `/cadastros/financeiras` | — (só por link) |
| `/cadastros/fornecedores` | — (só por link) |
| `/cadastros/tags` | — (só por link) |
| `/cadastros/classificacoes-financeiras` | — (só por link) |
| `/relatorios/entradas-saidas` | RELATÓRIOS |
| `/relatorios/remocoes` | RELATÓRIOS |
| `/relatorios/estoque` | — (só por link) |
| `/relatorios/faturamento` | — (só por link) |
| `/relatorios/financeiro` | — (só por link) |
| `/relatorios/autoridade-mensal` | — (só por link) |
| `/relatorios/edital-notificacao` | — (só por link) |
| `/cadastros/orgaos-unidades` | PÁTIOS |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/tipos-veiculo` | — (só por link) |
| `/cadastros/cidades` | — (só por link) |
| `/cadastros/pontos-interesse` | — (só por link) |
| `/cadastros/profissionais` | — (só por link) |
| `/patios/patios` | PÁTIOS |
| `/patios/patios/:yardId` | — (só por link) |
| `/patios/processos` | PÁTIOS |
| `/patios/conferencia-vistorias` | PÁTIOS |
| `/patios/processos/qr/:code` | — (só por link) |
| `/patios/processos/:processId` | — (só por link) |
| `/patios/liberacoes` | PÁTIOS |
| `/patios/outros-destinos` | PÁTIOS |
| `/patios/ordens-judiciais` | PÁTIOS |
| `/patios/pedidos` | PÁTIOS |
| `/patios/notificacoes` | PÁTIOS |
| `/patios/apresentacoes` | — (só por link) |
| `/patios/leiloes` | PÁTIOS |
| `/patios/perfis` | PÁTIOS |
| `/patios/tarifas` | PÁTIOS |
| `/patios/painel` | PÁTIOS |
| `/fleet/fuel` | FROTA |
| `/fleet/maintenance` | FROTA |
| `/fleet/purchase-orders` | FROTA |
| `/fleet/fines` | FROTA |
| `/fleet/insurance` | FROTA |
| `/fleet/damages` | FROTA |
| `/inventory` | GESTÃO |
| `/inventory/:id` | — (só por link) |
| `/field-operators` | — (só por link) |
| `/dispatch/console` | — (só por link) |
| `/finance/commissions` | — (só por link) |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/operations/map` | OPERAÇÃO |
| `/operations/dispatches` | OPERAÇÃO |
| `/operations/quotes` | OPERAÇÃO |
| `/legacy-archive` | ADMINISTRAÇÃO |
| `/legacy-archive/media` | — (só por link) |
| `/work-orders` | OPERAÇÃO |
| `/work-orders/new` | — (só por link) |
| `/work-orders/:workOrderId` | — (só por link) |
| `/logistics` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |
| `/controle/notificacoes` | ADMINISTRAÇÃO |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 67

| Ação | Telas |
| --- | --- |
| `DELETE /attachments/:attachmentId` | /patios/processos/:processId |
| `DELETE /notifications/scheduled/:scheduledNotificationId` | /notifications |
| `DELETE /notifications/scheduled/central/:scheduledNotificationId` | /controle/notificacoes |
| `DELETE /work-orders/:workOrderId/attachments/:attachmentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /authority-removals/:callId/triage` | /dispatch/console, /patios/pedidos |
| `PATCH /cycle-counts/:cycleCountId/entries/:entryId` | /inventory |
| `PATCH /financial-institutions/:financialInstitutionId` | /patios/processos/:processId |
| `PATCH /letter-cadastros/authority-seals/:id` | /patios/notificacoes |
| `PATCH /mobile/checklist-runs/:runId` | /operations/checklists/vistoria/:runId |
| `PATCH /operations/dispatches/:dispatchId/status` | /operations/dispatches, /work-orders |
| `PATCH /service-quotes/:serviceQuoteId` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `PATCH /service-quotes/:serviceQuoteId/status` | /operations/quotes |
| `PATCH /work-orders/:workOrderId/checklists` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/mileage` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/status` | /work-orders |
| `PATCH /work-orders/:workOrderId/yard` | /work-orders, /work-orders/:workOrderId |
| `POST /attachments` | /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auth/active-tenant` | /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /approvals, /approvals/:approvalId, /cadastros/cidades, /cadastros/clientes, /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/pontos-interesse, /cadastros/profissionais, /cadastros/tabelas-valores, /cadastros/tags, /cadastros/tipos-veiculo, /change-password, /controle/notificacoes, /dashboard, /dispatch/console, /field-operators, /finance/commissions, /inventory, /inventory/:id, /legacy-archive/media, /notifications, /operations/checklists, /operations/checklists/vistoria/:runId, /operations/dispatches, /operations/map, /operations/quotes, /patios/apresentacoes, /patios/conferencia-vistorias, /patios/liberacoes, /patios/notificacoes, /patios/painel, /patios/patios, /patios/patios/:yardId, /patios/pedidos, /patios/perfis, /patios/processos, /patios/processos/qr/:code, /patios/tarifas, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /work-orders, /work-orders/:workOrderId, /work-orders/new |
| `POST /authority-removals/:callId/merge` | /dispatch/console, /patios/pedidos |
| `POST /authority-removals/:callId/receive` | /dispatch/console, /patios/pedidos |
| `POST /cycle-counts` | /inventory |
| `POST /cycle-counts/:cycleCountId/cancel` | /inventory |
| `POST /cycle-counts/:cycleCountId/close` | /inventory |
| `POST /financial-institutions` | /patios/processos/:processId |
| `POST /impound-processes/:processId/documents/:documentType/issue-and-print` | /patios/apresentacoes |
| `POST /impound-processes/:processId/external-owner-lookup` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/external-vehicle-lookup` | /patios/processos/:processId |
| `POST /impound-processes/:processId/inspection/photos` | /patios/conferencia-vistorias, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/register-performed` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-documents/confirm` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/reception-pending` | /patios/patios/:yardId, /patios/processos/:processId |
| `POST /letter-cadastros/authority-seals` | /patios/notificacoes |
| `POST /mobile/checklist-runs` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/attachments` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/collection-justification` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/complete` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/divergence` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/markers` | /operations/checklists/vistoria/:runId |
| `POST /notifications/:notificationId/archive` | /notifications |
| `POST /notifications/:notificationId/read` | /notifications |
| `POST /notifications/fleet-alerts/run` | /notifications |
| `POST /notifications/read-all` | /notifications |
| `POST /notifications/scheduled` | /controle/notificacoes, /notifications |
| `POST /operations/dispatches` | /operations/dispatches, /operations/map |
| `POST /operations/map/routes` | /operations/map |
| `POST /service-quotes` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/approve` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/reject` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/share` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /stock-movements` | /inventory, /inventory/:id |
| `POST /stock-movements/:movementId/reverse` | /inventory, /inventory/:id |
| `POST /work-orders` | /work-orders/new |
| `POST /work-orders/:workOrderId/attachments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/comments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/duplicate` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/financial-items` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode` | /operations/map, /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode-destination` | /work-orders, /work-orders/:workOrderId |
| `PUT /authority-removals/preferences` | /dispatch/console |
| `PUT /parties/process-filters/preferences` | /patios/processos |

### finance

- Rótulo de UI: **Financeiro** · tipo de menu: **finance** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **107**
- Itens do menu do tipo escondidos pelo menu do backend: `/dashboard`, `/cadastros/pessoas`, `/administrator/settings/finance/fiscal`, `/administrator/settings/integrations`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/approvals` | OPERAÇÃO |
| `/approvals/:approvalId` | — (só por link) |
| `/cadastros/clientes` | GESTÃO |
| `/cadastros/servicos` | GESTÃO |
| `/cadastros/tarifas` | — (só por link) |
| `/cadastros/classificacoes-financeiras` | GESTÃO |
| `/relatorios/entradas-saidas` | — (só por link) |
| `/relatorios/remocoes` | — (só por link) |
| `/relatorios/estoque` | GESTÃO |
| `/relatorios/faturamento` | GESTÃO |
| `/relatorios/financeiro` | GESTÃO |
| `/relatorios/autoridade-mensal` | GESTÃO |
| `/relatorios/edital-notificacao` | — (só por link) |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/cidades` | — (só por link) |
| `/patios/outros-destinos` | — (só por link) |
| `/patios/ordens-judiciais` | — (só por link) |
| `/patios/leiloes` | — (só por link) |
| `/fleet/fuel` | FROTA |
| `/fleet/maintenance` | FROTA |
| `/fleet/purchase-orders` | FROTA |
| `/fleet/fines` | FROTA |
| `/fleet/insurance` | FROTA |
| `/fleet/damages` | FROTA |
| `/fleet/statement` | FROTA |
| `/fleet/statement/:operatorProfileId` | — (só por link) |
| `/inventory` | GESTÃO |
| `/inventory/:id` | — (só por link) |
| `/finance` | GESTÃO |
| `/group` | VISÃO GERAL |
| `/finance/documentos-fiscais` | — (só por link) |
| `/finance/cheques` | GESTÃO |
| `/finance/fechamento` | GESTÃO |
| `/finance/repasses` | GESTÃO |
| `/finance/commissions` | GESTÃO |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/operations/quotes` | OPERAÇÃO |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/administrator/subscription` | ADMINISTRAÇÃO |
| `/legacy-archive` | — (só por link) |
| `/legacy-archive/media` | — (só por link) |
| `/legacy-import/holds` | — (só por link) |
| `/work-orders` | OPERAÇÃO |
| `/work-orders/:workOrderId` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |
| `/finance?aba=rec` | GESTÃO — **no menu, mas o guard recusa** |
| `/finance?aba=pag` | GESTÃO — **no menu, mas o guard recusa** |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 44

| Ação | Telas |
| --- | --- |
| `DELETE /cheques/:chequeId` | /finance/cheques |
| `DELETE /financial-accounts/:financialAccountId` | /finance |
| `DELETE /financial-entries/:financialEntryId` | /finance |
| `DELETE /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /cheques/:chequeId` | /finance/cheques |
| `PATCH /expense-policies/:policyId` | /finance |
| `PATCH /financial-accounts/:financialAccountId` | /finance |
| `PATCH /financial-entries/:financialEntryId/reconcile` | /finance |
| `PATCH /service-quotes/:serviceQuoteId` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `PATCH /service-quotes/:serviceQuoteId/status` | /operations/quotes |
| `PATCH /work-orders/:workOrderId/financial-items/:itemId` | /work-orders, /work-orders/:workOrderId |
| `POST /auth/active-tenant` | /group, /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /administrator/subscription, /approvals, /approvals/:approvalId, /cadastros/cidades, /cadastros/clientes, /change-password, /finance, /finance/cheques, /finance/commissions, /group, /inventory, /inventory/:id, /legacy-archive/media, /legacy-import/holds, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /operations/quotes, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /work-orders, /work-orders/:workOrderId |
| `POST /cheques` | /finance/cheques |
| `POST /cheques/:chequeId/bounce` | /finance/cheques |
| `POST /cheques/:chequeId/cancel` | /finance, /finance/cheques |
| `POST /cheques/:chequeId/clear` | /finance/cheques |
| `POST /cheques/:chequeId/deposit` | /finance/cheques |
| `POST /commissions/settlements` | /finance/commissions |
| `POST /expense-policies` | /finance |
| `POST /financial-accounts` | /finance |
| `POST /financial-entries` | /finance |
| `POST /financial-entries/:financialEntryId/reverse` | /finance |
| `POST /financial-title-settlement-batches` | /finance |
| `POST /financial-titles/:financialTitleId/pay` | /finance |
| `POST /financial-yard-stamps/batches` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/apply` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/exclude` | /finance |
| `POST /financial-yard-stamps/batches/:batchId/undo` | /finance |
| `POST /legacy-import/issues/:issueId/resolve` | /legacy-import/holds |
| `POST /legacy-import/user-reactivations/:reconciliationId/approve` | /legacy-import/holds |
| `POST /legacy-import/user-reactivations/:reconciliationId/resend-invitation` | /legacy-import/holds |
| `POST /notifications/:notificationId/archive` | /notifications |
| `POST /notifications/:notificationId/read` | /notifications |
| `POST /notifications/fleet-alerts/run` | /notifications |
| `POST /notifications/read-all` | /notifications |
| `POST /service-quotes` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/approve` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/reject` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /service-quotes/:serviceQuoteId/share` | /operations/quotes, /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/financial-items` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/invoice` | /work-orders, /work-orders/:workOrderId |

### inventory

- Rótulo de UI: **Estoque** · tipo de menu: **inventory** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **22**
- Itens do menu do tipo escondidos pelo menu do backend: `/dashboard`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/cadastros/servicos` | — (só por link) |
| `/cadastros/tarifas` | — (só por link) |
| `/cadastros/classificacoes-financeiras` | — (só por link) |
| `/relatorios/entradas-saidas` | — (só por link) |
| `/relatorios/remocoes` | — (só por link) |
| `/relatorios/estoque` | — (só por link) |
| `/relatorios/faturamento` | — (só por link) |
| `/relatorios/financeiro` | — (só por link) |
| `/relatorios/autoridade-mensal` | — (só por link) |
| `/relatorios/edital-notificacao` | — (só por link) |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/cidades` | — (só por link) |
| `/patios/outros-destinos` | — (só por link) |
| `/patios/ordens-judiciais` | — (só por link) |
| `/patios/leiloes` | — (só por link) |
| `/fleet/purchase-orders` | — (só por link) |
| `/inventory` | GESTÃO |
| `/inventory/:id` | — (só por link) |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/legacy-archive` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 17

| Ação | Telas |
| --- | --- |
| `PATCH /cycle-counts/:cycleCountId/entries/:entryId` | /inventory |
| `PATCH /inventory-items/:itemId` | /inventory, /inventory/:id |
| `POST /auth/active-tenant` | /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /cadastros/cidades, /change-password, /inventory, /inventory/:id, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context |
| `POST /cycle-counts` | /inventory |
| `POST /cycle-counts/:cycleCountId/cancel` | /inventory |
| `POST /cycle-counts/:cycleCountId/close` | /inventory |
| `POST /inventory-items` | /inventory, /inventory/:id |
| `POST /inventory-items/abc-recalculate` | /inventory |
| `POST /notifications/:notificationId/archive` | /notifications |
| `POST /notifications/:notificationId/read` | /notifications |
| `POST /notifications/fleet-alerts/run` | /notifications |
| `POST /notifications/read-all` | /notifications |
| `POST /stock-movements` | /inventory, /inventory/:id |
| `POST /stock-movements/:movementId/reverse` | /inventory, /inventory/:id |

### field_technician

- Rótulo de UI: **Operador Logistico** · tipo de menu: **dispatcher** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **66**
- Itens do menu do tipo escondidos pelo menu do backend: `/operations/map`, `/cadastros/reboques`, `/cadastros/guincheiros`, `/fleet/purchase-orders`, `/fleet/insurance`, `/cadastros/pessoas`, `/patios/pedidos`, `/patios/caixa`, `/relatorios/estoque`, `/relatorios/faturamento`, `/relatorios/financeiro`, `/relatorios/autoridade-mensal`, `/relatorios/edital-notificacao`, `/telemetria/quilometragem`, `/telemetria/acessos`, `/telemetria/recusas`, `/telemetria/dispositivos`, `/telemetria/rastreamento`, `/controle/notificacoes`, `/legacy-archive`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/dashboard` | VISÃO GERAL |
| `/approvals` | OPERAÇÃO |
| `/approvals/:approvalId` | — (só por link) |
| `/cadastros/clientes` | GESTÃO |
| `/cadastros/viaturas` | FROTA |
| `/cadastros/equipes` | GESTÃO |
| `/cadastros/servicos` | GESTÃO |
| `/cadastros/tabelas-valores` | GESTÃO |
| `/cadastros/tarifas` | GESTÃO |
| `/cadastros/filiais` | — (só por link) |
| `/cadastros/financeiras` | — (só por link) |
| `/cadastros/fornecedores` | — (só por link) |
| `/cadastros/tags` | — (só por link) |
| `/cadastros/classificacoes-financeiras` | — (só por link) |
| `/relatorios/entradas-saidas` | RELATÓRIOS |
| `/relatorios/remocoes` | RELATÓRIOS |
| `/relatorios/estoque` | — (só por link) |
| `/relatorios/faturamento` | — (só por link) |
| `/relatorios/financeiro` | — (só por link) |
| `/relatorios/autoridade-mensal` | — (só por link) |
| `/relatorios/edital-notificacao` | — (só por link) |
| `/cadastros/orgaos-unidades` | PÁTIOS |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/tipos-veiculo` | — (só por link) |
| `/cadastros/cidades` | — (só por link) |
| `/cadastros/pontos-interesse` | — (só por link) |
| `/cadastros/profissionais` | — (só por link) |
| `/patios/patios` | PÁTIOS |
| `/patios/patios/:yardId` | — (só por link) |
| `/patios/processos` | PÁTIOS |
| `/patios/conferencia-vistorias` | PÁTIOS |
| `/patios/processos/qr/:code` | — (só por link) |
| `/patios/processos/:processId` | — (só por link) |
| `/patios/liberacoes` | PÁTIOS |
| `/patios/outros-destinos` | PÁTIOS |
| `/patios/ordens-judiciais` | PÁTIOS |
| `/patios/notificacoes` | PÁTIOS |
| `/patios/leiloes` | PÁTIOS |
| `/patios/perfis` | PÁTIOS |
| `/patios/tarifas` | PÁTIOS |
| `/patios/painel` | PÁTIOS |
| `/fleet/fuel` | FROTA |
| `/fleet/maintenance` | FROTA |
| `/fleet/fines` | FROTA |
| `/fleet/damages` | FROTA |
| `/field-operators` | — (só por link) |
| `/dispatch/console` | — (só por link) |
| `/finance/commissions` | — (só por link) |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/operations/dispatches` | OPERAÇÃO |
| `/operations/quotes` | OPERAÇÃO |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/legacy-archive` | — (só por link) |
| `/work-orders` | OPERAÇÃO |
| `/work-orders/:workOrderId` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |
| `/inventory` | GESTÃO — **no menu, mas o guard recusa** |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 32

| Ação | Telas |
| --- | --- |
| `DELETE /attachments/:attachmentId` | /patios/processos/:processId |
| `DELETE /work-orders/:workOrderId/attachments/:attachmentId` | /work-orders, /work-orders/:workOrderId |
| `DELETE /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /letter-cadastros/authority-seals/:id` | /patios/notificacoes |
| `PATCH /mobile/checklist-runs/:runId` | /operations/checklists/vistoria/:runId |
| `PATCH /operations/dispatches/:dispatchId/status` | /operations/dispatches, /work-orders |
| `PATCH /work-orders/:workOrderId/comments/:commentId` | /work-orders, /work-orders/:workOrderId |
| `PATCH /work-orders/:workOrderId/status` | /work-orders |
| `PATCH /work-orders/:workOrderId/yard` | /work-orders, /work-orders/:workOrderId |
| `POST /attachments` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auth/active-tenant` | /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /approvals, /approvals/:approvalId, /cadastros/cidades, /cadastros/clientes, /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/pontos-interesse, /cadastros/profissionais, /cadastros/tabelas-valores, /cadastros/tags, /cadastros/tipos-veiculo, /change-password, /dashboard, /dispatch/console, /field-operators, /finance/commissions, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /operations/dispatches, /operations/quotes, /patios/conferencia-vistorias, /patios/liberacoes, /patios/notificacoes, /patios/painel, /patios/patios, /patios/patios/:yardId, /patios/perfis, /patios/processos, /patios/processos/qr/:code, /patios/tarifas, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /work-orders, /work-orders/:workOrderId |
| `POST /impound-processes/:processId/inspection/photos` | /patios/conferencia-vistorias, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /impound-processes/:processId/notifications/register-performed` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /letter-cadastros/authority-seals` | /patios/notificacoes |
| `POST /mobile/checklist-runs/:runId/acknowledgement` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/attachments` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/collection-justification` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/complete` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/divergence` | /operations/checklists/vistoria/:runId |
| `POST /mobile/checklist-runs/:runId/markers` | /operations/checklists/vistoria/:runId |
| `POST /notifications/:notificationId/archive` | /notifications |
| `POST /notifications/:notificationId/read` | /notifications |
| `POST /notifications/fleet-alerts/run` | /notifications |
| `POST /notifications/read-all` | /notifications |
| `POST /work-orders/:workOrderId/attachments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/comments` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode` | /work-orders, /work-orders/:workOrderId |
| `POST /work-orders/:workOrderId/geocode-destination` | /work-orders, /work-orders/:workOrderId |
| `PUT /parties/process-filters/preferences` | /patios/processos |

### auditor

- Rótulo de UI: **Auditor** · tipo de menu: **gestor** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **89**
- Itens do menu do tipo escondidos pelo menu do backend: `/cadastros/reboques`, `/cadastros/guincheiros`, `/cadastros/pessoas`, `/cadastros/classificacoes-financeiras`, `/patios/caixa`, `/relatorios/edital-notificacao`, `/controle/usuarios/perfis`, `/cadastros/credenciais-autoridade`, `/controle/notificacoes`, `/administrator/settings/finance/fiscal`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/dashboard` | VISÃO GERAL |
| `/approvals` | OPERAÇÃO |
| `/approvals/:approvalId` | — (só por link) |
| `/cadastros/clientes` | GESTÃO |
| `/cadastros/viaturas` | FROTA |
| `/cadastros/equipes` | GESTÃO |
| `/cadastros/servicos` | GESTÃO |
| `/cadastros/tabelas-valores` | GESTÃO |
| `/cadastros/tarifas` | GESTÃO |
| `/cadastros/filiais` | GESTÃO |
| `/cadastros/financeiras` | GESTÃO |
| `/cadastros/fornecedores` | GESTÃO |
| `/cadastros/tags` | GESTÃO |
| `/cadastros/classificacoes-financeiras` | — (só por link) |
| `/relatorios/entradas-saidas` | RELATÓRIOS |
| `/relatorios/remocoes` | RELATÓRIOS |
| `/relatorios/estoque` | RELATÓRIOS |
| `/relatorios/faturamento` | RELATÓRIOS |
| `/relatorios/financeiro` | RELATÓRIOS |
| `/relatorios/autoridade-mensal` | RELATÓRIOS |
| `/relatorios/edital-notificacao` | — (só por link) |
| `/cadastros/orgaos-unidades` | PÁTIOS |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/tipos-veiculo` | GESTÃO |
| `/cadastros/cidades` | GESTÃO |
| `/cadastros/pontos-interesse` | GESTÃO |
| `/cadastros/profissionais` | GESTÃO |
| `/patios/patios` | PÁTIOS |
| `/patios/patios/:yardId` | — (só por link) |
| `/patios/processos` | PÁTIOS |
| `/patios/conferencia-vistorias` | PÁTIOS |
| `/patios/processos/qr/:code` | — (só por link) |
| `/patios/processos/:processId` | — (só por link) |
| `/patios/liberacoes` | PÁTIOS |
| `/patios/outros-destinos` | PÁTIOS |
| `/patios/ordens-judiciais` | PÁTIOS |
| `/patios/pedidos` | PÁTIOS |
| `/patios/notificacoes` | PÁTIOS |
| `/patios/leiloes` | PÁTIOS |
| `/patios/perfis` | PÁTIOS |
| `/patios/tarifas` | PÁTIOS |
| `/patios/painel` | PÁTIOS |
| `/fleet/fuel` | FROTA |
| `/fleet/maintenance` | FROTA |
| `/fleet/purchase-orders` | FROTA |
| `/fleet/fines` | FROTA |
| `/fleet/insurance` | FROTA |
| `/fleet/damages` | FROTA |
| `/fleet/statement` | FROTA |
| `/fleet/statement/:operatorProfileId` | — (só por link) |
| `/inventory` | GESTÃO |
| `/inventory/:id` | — (só por link) |
| `/users` | ADMINISTRAÇÃO |
| `/audit` | ADMINISTRAÇÃO |
| `/controle/usuarios/logs` | — (só por link) |
| `/controle/usuarios/acessos` | ADMINISTRAÇÃO |
| `/controle/usuarios/sessoes` | ADMINISTRAÇÃO |
| `/telemetria/quilometragem` | TELEMETRIA |
| `/telemetria/acessos` | TELEMETRIA |
| `/telemetria/recusas` | TELEMETRIA |
| `/telemetria/dispositivos` | TELEMETRIA |
| `/telemetria/rastreamento` | TELEMETRIA |
| `/field-operators` | — (só por link) |
| `/dispatch/console` | — (só por link) |
| `/finance` | GESTÃO |
| `/group` | VISÃO GERAL |
| `/finance/documentos-fiscais` | — (só por link) |
| `/finance/cheques` | GESTÃO |
| `/finance/fechamento` | GESTÃO |
| `/finance/repasses` | GESTÃO |
| `/finance/commissions` | GESTÃO |
| `/operations/checklists` | OPERAÇÃO |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/operations/map` | OPERAÇÃO |
| `/operations/dispatches` | OPERAÇÃO |
| `/operations/quotes` | OPERAÇÃO |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/administrator/settings` | ADMINISTRAÇÃO |
| `/administrator/settings/integrations` | ADMINISTRAÇÃO |
| `/administrator/subscription` | ADMINISTRAÇÃO |
| `/legacy-archive` | ADMINISTRAÇÃO |
| `/legacy-archive/access-log` | — (só por link) |
| `/legacy-archive/media` | — (só por link) |
| `/work-orders` | OPERAÇÃO |
| `/work-orders/:workOrderId` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |
| `/finance?aba=rec` | GESTÃO — **no menu, mas o guard recusa** |
| `/finance?aba=pag` | GESTÃO — **no menu, mas o guard recusa** |
| `/legacy-import/holds?vista=contas` | ADMINISTRAÇÃO — **no menu, mas o guard recusa** |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 22

| Ação | Telas |
| --- | --- |
| `DELETE /attachments/:attachmentId` | /patios/processos/:processId |
| `DELETE /users/:userId/permission-grants/:grantId` | /users |
| `PATCH /expense-policies/:policyId` | /finance |
| `PATCH /letter-cadastros/authority-seals/:id` | /patios/notificacoes |
| `PATCH /users/me/personal-data` | /users |
| `POST /attachments` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /auth/active-tenant` | /group, /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /administrator/settings, /administrator/settings/integrations, /administrator/subscription, /approvals, /approvals/:approvalId, /audit, /cadastros/cidades, /cadastros/clientes, /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/pontos-interesse, /cadastros/profissionais, /cadastros/tabelas-valores, /cadastros/tags, /cadastros/tipos-veiculo, /change-password, /controle/usuarios/acessos, /controle/usuarios/logs, /controle/usuarios/sessoes, /dashboard, /dispatch/console, /field-operators, /finance, /finance/cheques, /finance/commissions, /group, /inventory, /inventory/:id, /legacy-archive/access-log, /legacy-archive/media, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /operations/dispatches, /operations/map, /operations/quotes, /patios/conferencia-vistorias, /patios/liberacoes, /patios/notificacoes, /patios/painel, /patios/patios, /patios/patios/:yardId, /patios/pedidos, /patios/perfis, /patios/processos, /patios/processos/qr/:code, /patios/tarifas, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /telemetria/acessos, /telemetria/dispositivos, /telemetria/quilometragem, /telemetria/rastreamento, /telemetria/recusas, /users, /work-orders, /work-orders/:workOrderId |
| `POST /expense-policies` | /finance |
| `POST /impound-processes/:processId/notifications/register-performed` | /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId |
| `POST /letter-cadastros/authority-seals` | /patios/notificacoes |
| `POST /operations/map/routes` | /operations/map |
| `POST /provider-connections` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/activate` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/default` | /administrator/settings/integrations |
| `POST /provider-connections/:connectionId/retire` | /administrator/settings/integrations |
| `POST /users/:userId/permission-grants` | /users |
| `PUT /authority-removals/preferences` | /dispatch/console |
| `PUT /parties/process-filters/preferences` | /patios/processos |
| `PUT /provider-connections/:connectionId/credentials` | /administrator/settings/integrations |

### support

- Rótulo de UI: **Supervisor** · tipo de menu: **support** · bypass de plataforma na UI: **não** · no catálogo: **sim** · permissões no backend: **15**
- Itens do menu do tipo escondidos pelo menu do backend: `/controle/usuarios/perfis`

| Tela (rota) | No menu (grupo) |
| --- | --- |
| `/login` | — (só por link) |
| `/change-password` | — (só por link) |
| `/accept-invitation` | — (só por link) |
| `/reset-password` | — (só por link) |
| `/confirm-email-change` | — (só por link) |
| `/cotacao` | — (só por link) |
| `/select-context` | — (só por link) |
| `/platform/minhas-configuracoes` | — (só por link) |
| `/minhas-configuracoes` | — (só por link) |
| `/dashboard` | — (só por link) |
| `/cadastros/servicos` | — (só por link) |
| `/cadastros/tarifas` | — (só por link) |
| `/cadastros/classificacoes-financeiras` | — (só por link) |
| `/relatorios/entradas-saidas` | — (só por link) |
| `/relatorios/remocoes` | — (só por link) |
| `/relatorios/estoque` | — (só por link) |
| `/relatorios/faturamento` | — (só por link) |
| `/relatorios/financeiro` | — (só por link) |
| `/relatorios/autoridade-mensal` | — (só por link) |
| `/relatorios/edital-notificacao` | — (só por link) |
| `/patios/unidades-autoridade` | — (só por link) |
| `/cadastros/cidades` | — (só por link) |
| `/patios/outros-destinos` | — (só por link) |
| `/patios/ordens-judiciais` | — (só por link) |
| `/patios/leiloes` | — (só por link) |
| `/fleet/purchase-orders` | — (só por link) |
| `/users` | ADMINISTRAÇÃO |
| `/audit` | ADMINISTRAÇÃO |
| `/controle/usuarios/logs` | — (só por link) |
| `/controle/usuarios/acessos` | — (só por link) |
| `/operations/checklists` | — (só por link) |
| `/operations/checklists/montagem/:checklistId` | — (só por link) |
| `/operations/checklists/:checklistId/run` | — (só por link) |
| `/operations/checklists/vistoria/:runId` | — (só por link) |
| `/administrator/checklists/:checklistId` | — (só por link) |
| `/administrator/subscription` | ADMINISTRAÇÃO |
| `/legacy-archive` | — (só por link) |
| `/notifications` | ADMINISTRAÇÃO |

Ações (mutações que o backend aceita deste perfil, nas telas que ele abre): 7

| Ação | Telas |
| --- | --- |
| `DELETE /users/:userId/permission-grants/:grantId` | /users |
| `PATCH /users/me/personal-data` | /users |
| `POST /auth/active-tenant` | /select-context |
| `POST /auth/password` | /change-password |
| `POST /auth/password-recovery/request` | /login |
| `POST /auth/refresh` | /administrator/subscription, /audit, /cadastros/cidades, /change-password, /controle/usuarios/acessos, /controle/usuarios/logs, /dashboard, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /users |
| `POST /users/:userId/permission-grants` | /users |

## Por tela

### `/login`

- Componente: `LoginPage` (`frontend/src/pages/LoginPage.tsx`) · layout: — · rota em `frontend/src/App.tsx:329`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `platform:tenants:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /auth/password-recovery/request` | `/api/v1/auth/password-recovery/request` | nenhuma | — | gravação sem destinatário achado | auth.email.delivery_failed | `frontend/src/modules/auth/auth.adapter.ts:457` |

### `/change-password`

- Componente: `ChangePasswordPage` (`frontend/src/pages/ChangePasswordPage.tsx`) · layout: — · rota em `frontend/src/App.tsx:331`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /me/security` | `/api/v1/me/security` | nenhuma | — | — | — | `frontend/src/modules/account/account.service.ts:130` |
| `POST /auth/password` | `/api/v1/auth/password` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | auth.identity_link.removed, auth.login.failed, auth.login.success, auth.password.sessions_revoked | `frontend/src/modules/auth/auth.adapter.ts:336` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/accept-invitation`

- Componente: `AccountLinkPage` (`frontend/src/pages/AccountLinkPage.tsx`) · layout: — · rota em `frontend/src/App.tsx:333`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |

### `/reset-password`

- Componente: `AccountLinkPage` (`frontend/src/pages/AccountLinkPage.tsx`) · layout: — · rota em `frontend/src/App.tsx:334`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |

### `/confirm-email-change`

- Componente: `AccountLinkPage` (`frontend/src/pages/AccountLinkPage.tsx`) · layout: — · rota em `frontend/src/App.tsx:335`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |

### `/cotacao`

- Componente: `SharedQuotePage` (`frontend/src/pages/SharedQuotePage.tsx`) · layout: — · rota em `frontend/src/App.tsx:337`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |

### `/select-context`

- Componente: `ContextSelectionPage` (`frontend/src/pages/ContextSelectionPage.tsx`) · layout: — · rota em `frontend/src/App.tsx:338`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `checklist_runs:create`, `checklist_runs:read`, `cheques:read`, `cost_centers:read`, `dashboard:read`, `financial_categories:read`, `financial_entries:read`, `financial_period:read`, `financial_titles:read`, `fiscal_config:manage`, `fiscal_documents:read`, `impound:read`, `inventory_items:read`, `legacy_import:read`, `legacy_import:read_holds`, `logistics:dispatch`, `notifications:read`, `provider_connections:manage`, `provider_connections:read`, `screen:finance.period_closes`, `screen:patios.auctions`, `screen:registry.authorityUnits`, `screen:registry.financialClassifications`, `tenant:manage`, `tenant_checklists:read`, `tow_drivers:read`, `work_orders:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /me/tenants` | `/api/v1/me/tenants` | nenhuma | — | — | — | `frontend/src/modules/context/repository.ts:60` |
| `POST /auth/active-tenant` | `/api/v1/auth/active-tenant` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.login.second_factor_required, auth.session.created | `frontend/src/modules/context/repository.ts:84` |
| `GET /me/preferences` | `/api/v1/me/preferences` | nenhuma | — | — | — | `frontend/src/modules/account/account.service.ts:73` |
| `GET /navigation/menu` | `/api/v1/navigation/menu` | nenhuma | — | — | — | `frontend/src/modules/navigation/navigation.service.ts:12` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/platform/minhas-configuracoes`

- Componente: `PlatformAccountSettingsPage` (não resolvido) · layout: PlatformLayout · rota em `frontend/src/App.tsx:340`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/platform/overview`

- Componente: `PlatformOverviewPage` (`frontend/src/modules/platform/pages/PlatformOverviewPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:341`
- Permissão (guard): `platform:health:read`
- Perfis que entram: platform_admin

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /platform/overview` | `/api/v1/platform/overview` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform-overview.service.ts:18` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/platform/plans-modules`

- Componente: `PlatformPlansModulesPage` (`frontend/src/modules/platform/pages/PlatformPlansModulesPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:350`
- Permissão (guard): `platform:billing:read`
- Perfis que entram: platform_admin

Nenhuma requisição ao backend alcançada a partir do componente.

### `/platform/audit`

- Componente: `PlatformAuditPage` (`frontend/src/modules/platform/pages/PlatformAuditPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:354`
- Permissão (guard): `platform:audit:read`
- Perfis que entram: platform_admin

Nenhuma requisição ao backend alcançada a partir do componente.

### `/platform/health`

- Componente: `PlatformHealthPage` (`frontend/src/modules/platform/pages/PlatformHealthPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:362`
- Permissão (guard): `platform:health:read`
- Perfis que entram: platform_admin

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /health/ready` | `/api/v1/health/ready` | nenhuma | — | — | — | `frontend/src/modules/platform/platform-health.service.ts:11` |

### `/platform/apis`

- Componente: `PlatformApisPage` (`frontend/src/modules/platform/pages/PlatformApisPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:370`
- Permissão (guard): `platform:health:read`
- Perfis que entram: platform_admin

Nenhuma requisição ao backend alcançada a partir do componente.

### `/platform/settings`

- Componente: `PlatformSettingsPage` (`frontend/src/modules/platform/pages/PlatformSettingsPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:378`
- Permissão (guard): `platform:health:read`
- Perfis que entram: platform_admin

Nenhuma requisição ao backend alcançada a partir do componente.

### `/platform/tenants`

- Componente: `PlatformTenantsPage` (`frontend/src/modules/platform/pages/PlatformTenantsPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:386`
- Permissão (guard): `platform:tenants:read`
- Perfis que entram: platform_admin
- Permissões consultadas no código da tela: `platform:billing:manage`, `platform:billing:read`, `platform:tenants:create`, `platform:tenants:suspend`, `platform:tenants:update`, `platform:users:create_admin`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /platform/overview` | `/api/v1/platform/overview` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform-overview.service.ts:18` |
| `GET /platform/tenants` | `/api/v1/platform/tenants` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:17` |
| `GET /platform/tenants/:param/detail` | `/api/v1/platform/tenants/:tenantId/detail` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform-tenant-detail.service.ts:21` |
| `PATCH /platform/tenants/:param` | `/api/v1/platform/tenants/:tenantId` | platform:tenants:update | — | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/platform/platform.adapter.ts:25` |
| `PATCH /platform/tenants/:param/status` | `/api/v1/platform/tenants/:tenantId/status` | platform:tenants:suspend | — | Acesso de usuários (usuários, papéis, sessões) | (nome dinâmico) | `frontend/src/modules/platform/platform.adapter.ts:29` |
| `POST /platform/tenants/:param/admin-user` | `/api/v1/platform/tenants/:tenantId/admin-user` | platform:users:create_admin | — | gravação sem destinatário achado | auth.email.delivery_failed, auth.invitation.issued, economic_group.manager_granted, user.created | `frontend/src/modules/platform/platform.adapter.ts:34` |
| `GET /platform/billing/economic-groups` | `/api/v1/platform/billing/economic-groups` | platform:billing:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:36` |
| `GET /platform/billing/plans` | `/api/v1/platform/billing/plans` | platform:billing:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:37` |
| `POST /platform/tenants` | `/api/v1/platform/tenants` | platform:tenants:create | — | Acesso de usuários (usuários, papéis, sessões) | auth.email.delivery_failed, auth.invitation.issued, checklist_template.yard_defaults_provisioned, economic_group.manager_granted, tenant.created, user.access_ended_group_exit, user.created | `frontend/src/modules/platform/platform.adapter.ts:21` |
| `GET /platform/tenants/:param` | `/api/v1/platform/tenants/:tenantId` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:18` |
| `GET /platform/billing/tenants/:param/billing-profile` | `/api/v1/platform/billing/tenants/:tenantId/billing-profile` | platform:billing:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:48` |
| `GET /platform/billing/tenants/:param/subscription` | `/api/v1/platform/billing/tenants/:tenantId/subscription` | platform:billing:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:45` |
| `PUT /platform/billing/tenants/:param/billing-profile` | `/api/v1/platform/billing/tenants/:tenantId/billing-profile` | platform:billing:manage | — | gravação sem destinatário achado | subscription_billing_profile.updated | `frontend/src/modules/platform/platform.adapter.ts:49` |
| `PUT /platform/billing/tenants/:param/subscription` | `/api/v1/platform/billing/tenants/:tenantId/subscription` | platform:billing:manage | — | gravação sem destinatário achado | checklist_template.yard_defaults_provisioned | `frontend/src/modules/platform/platform.adapter.ts:47` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /platform/tenants/:param/admin-user/:param/invite` | `/api/v1/platform/tenants/:tenantId/admin-user/:userId/invite` | platform:users:create_admin | — | gravação sem destinatário achado | auth.email.delivery_failed, auth.invitation.issued | `frontend/src/modules/platform/platform.adapter.ts:35` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/platform/tenants/:tenantId`

- Componente: `PlatformTenantDetailPage` (`frontend/src/modules/platform/pages/PlatformTenantDetailPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:394`
- Permissão (guard): `platform:tenants:read`
- Perfis que entram: platform_admin
- Permissões consultadas no código da tela: `platform:billing:manage`, `platform:billing:read`, `platform:cloud-usage:read`, `platform:modules:manage`, `platform:tenants:read`, `platform:tenants:suspend`, `platform:tenants:update`, `platform:users:create_admin`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /platform/tenants/:param/detail` | `/api/v1/platform/tenants/:tenantId/detail` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform-tenant-detail.service.ts:21` |
| `GET /platform/tenants/:param/fleet-access` | `/api/v1/platform/tenants/:tenantId/fleet-access` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform-fleet-access.service.ts:78` |
| `PUT /platform/tenants/:param/fleet-access/:param` | `/api/v1/platform/tenants/:tenantId/fleet-access/:userId` | platform:modules:manage | — | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/platform/platform-fleet-access.service.ts:93` |
| `DELETE /platform/tenants/:param/fleet-access/:param` | `/api/v1/platform/tenants/:tenantId/fleet-access/:userId` | platform:modules:manage | — | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/platform/platform-fleet-access.service.ts:93` |
| `PATCH /platform/tenants/:param` | `/api/v1/platform/tenants/:tenantId` | platform:tenants:update | — | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/platform/platform.adapter.ts:25` |
| `PATCH /platform/tenants/:param/status` | `/api/v1/platform/tenants/:tenantId/status` | platform:tenants:suspend | — | Acesso de usuários (usuários, papéis, sessões) | (nome dinâmico) | `frontend/src/modules/platform/platform.adapter.ts:29` |
| `POST /platform/tenants/:param/admin-user` | `/api/v1/platform/tenants/:tenantId/admin-user` | platform:users:create_admin | — | gravação sem destinatário achado | auth.email.delivery_failed, auth.invitation.issued, economic_group.manager_granted, user.created | `frontend/src/modules/platform/platform.adapter.ts:34` |
| `GET /platform/tenants/:param` | `/api/v1/platform/tenants/:tenantId` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:18` |
| `GET /platform/billing/tenants/:param/billing-profile` | `/api/v1/platform/billing/tenants/:tenantId/billing-profile` | platform:billing:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:48` |
| `GET /platform/billing/tenants/:param/subscription` | `/api/v1/platform/billing/tenants/:tenantId/subscription` | platform:billing:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:45` |
| `GET /platform/billing/plans` | `/api/v1/platform/billing/plans` | platform:billing:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:37` |
| `PUT /platform/billing/tenants/:param/billing-profile` | `/api/v1/platform/billing/tenants/:tenantId/billing-profile` | platform:billing:manage | — | gravação sem destinatário achado | subscription_billing_profile.updated | `frontend/src/modules/platform/platform.adapter.ts:49` |
| `PUT /platform/billing/tenants/:param/subscription` | `/api/v1/platform/billing/tenants/:tenantId/subscription` | platform:billing:manage | — | gravação sem destinatário achado | checklist_template.yard_defaults_provisioned | `frontend/src/modules/platform/platform.adapter.ts:47` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `GET /platform/cloud-usage/tenants/:param/summary` | `/api/v1/platform/cloud-usage/tenants/:tenantId/summary` | platform:cloud-usage:read | — | — | — | `frontend/src/modules/platform/platform-tenant-usage.adapter.ts:36` |
| `POST /platform/tenants/:param/admin-user/:param/invite` | `/api/v1/platform/tenants/:tenantId/admin-user/:userId/invite` | platform:users:create_admin | — | gravação sem destinatário achado | auth.email.delivery_failed, auth.invitation.issued | `frontend/src/modules/platform/platform.adapter.ts:35` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/platform/tenants/:tenantId/modules`

- Componente: `PlatformTenantModulesPage` (`frontend/src/modules/platform/pages/PlatformTenantModulesPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:402`
- Permissão (guard): `platform:modules:manage`
- Perfis que entram: platform_admin
- Permissões consultadas no código da tela: `platform:modules:manage`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /platform/tenants/:param/detail` | `/api/v1/platform/tenants/:tenantId/detail` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform-tenant-detail.service.ts:21` |
| `GET /platform/tenants/:param` | `/api/v1/platform/tenants/:tenantId` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:18` |
| `GET /platform/tenants/:param/modules` | `/api/v1/platform/tenants/:tenantId/modules` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:32` |
| `PATCH /platform/tenants/:param/modules` | `/api/v1/platform/tenants/:tenantId/modules` | platform:modules:manage | — | gravação sem destinatário achado | checklist_template.yard_defaults_provisioned, tenant.modules_changed | `frontend/src/modules/platform/platform.adapter.ts:33` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/platform/cloud-billing`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:411`
- Permissão (guard): `platform:cloud-cost-allocation:read`
- Perfis que entram: platform_admin

Nenhuma requisição ao backend alcançada a partir do componente.

### `/platform/billing`

- Componente: `PlatformBillingOpsPage` (`frontend/src/modules/platform/billing-operations/pages/PlatformBillingOpsPage.tsx`) · layout: PlatformLayout · rota em `frontend/src/App.tsx:422`
- Permissão (guard): `platform:billing:read`
- Perfis que entram: platform_admin

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /platform/billing/reconciliations` | `/api/v1/platform/billing/reconciliations` | platform:billing:read | — | — | — | `frontend/src/modules/platform/billing-operations/reconciliations.ts:53` |
| `POST /platform/billing/reconciliations/:param/decision` | `/api/v1/platform/billing/reconciliations/:id/decision` | platform:billing:settle | — | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/platform/billing-operations/reconciliations.ts:58` |
| `GET /platform/tenants` | `/api/v1/platform/tenants` | platform:tenants:read | — | — | — | `frontend/src/modules/platform/platform.adapter.ts:17` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/minhas-configuracoes`

- Componente: `AccountSettingsPage` (não resolvido) · layout: AppShell · rota em `frontend/src/App.tsx:433`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/dashboard`

- Componente: `DashboardPage` (`frontend/src/pages/DashboardPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:434`
- Permissão (guard): `dashboard:read` ou `dashboard:view`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor, support
- Permissões consultadas no código da tela: `customers:read`, `field_dispatch:create`, `field_dispatch:read`, `field_location:read`, `insurance_policies:read`, `maintenance_orders:read`, `work_orders:create`, `work_orders:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | support | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `GET /work-orders/:param` | `/api/v1/work-orders/:workOrderId` | work_orders:read | support | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:148` |
| `GET /dashboard/summary` | `/api/v1/dashboard/summary` | dashboard:read | — | — | — | `frontend/src/modules/dashboard/useDashboardData.ts:83` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | support | — | — | `frontend/src/modules/operations/dispatches/dispatches.service.ts:50` |
| `GET /operations/work-orders-timeseries` | `/api/v1/operations/work-orders-timeseries` | work_orders:read | support | — | — | `frontend/src/modules/dashboard/work-order-timeseries.service.ts:38` |
| `GET /approvals/pending` | `/api/v1/approvals/pending` | work_orders:read | support | — | — | `frontend/src/modules/work-orders/approval.service.ts:30` |
| `GET /field-locations/latest` | `/api/v1/field-locations/latest` | field_location:read | field_technician, support | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:47` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | support | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:134` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | support | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:163` |
| `GET /maintenance-orders` | `/api/v1/maintenance-orders` | maintenance_orders:read ou screen:fleet.maintenance | support | — | — | `frontend/src/modules/fleet/maintenance/maintenance-orders.service.ts:36` |
| `GET /insurance-policies` | `/api/v1/insurance-policies` | insurance_policies:read ou screen:fleet.insurance | field_technician, support | — | — | `frontend/src/modules/fleet/insurance/insurance.service.ts:22` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/approvals`

- Componente: `ApprovalsPage` (`frontend/src/modules/work-orders/pages/ApprovalsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:442`
- Permissão (guard): `work_orders:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor
- Permissões consultadas no código da tela: `work_orders:approve`, `work_orders:cancel`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /approvals/pending` | `/api/v1/approvals/pending` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/approval.service.ts:30` |
| `POST /approvals/:param/approve` | `/api/v1/approvals/:approvalId/approve` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:69` |
| `POST /approvals/:param/reject` | `/api/v1/approvals/:approvalId/reject` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:98` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/approvals/:approvalId`

- Componente: `ApprovalDetailPage` (`frontend/src/modules/work-orders/pages/ApprovalDetailPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:450`
- Permissão (guard): `work_orders:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor
- Permissões consultadas no código da tela: `work_orders:approve`, `work_orders:cancel`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /approvals/:param` | `/api/v1/approvals/:approvalId` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/approval.service.ts:48` |
| `POST /approvals/:param/approve` | `/api/v1/approvals/:approvalId/approve` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:69` |
| `POST /approvals/:param/reject` | `/api/v1/approvals/:approvalId/reject` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:98` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/pessoas`

- Componente: `PessoasPage` (`frontend/src/modules/registry/parties/pages/PessoasPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:458`
- Permissão (guard): `parties:read`
- Perfis que entram: platform_admin, tenant_admin, manager
- Permissões consultadas no código da tela: `parties:create`, `parties:merge`, `parties:read`, `parties:read_personal`, `parties:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /parties/merges` | **não existe** | — | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:13` |
| `POST /parties/:param/unmerge` | **não existe** | — | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:14` |
| `GET /parties/duplicates` | `/api/v1/parties/:partyId` | parties:read | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:11` |
| `GET /parties/registry/preferences` | `/api/v1/parties/registry/preferences` | parties:read | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:9` |
| `PUT /parties/registry/preferences` | `/api/v1/parties/registry/preferences` | parties:read | — | Acesso de usuários (usuários, papéis, sessões) | **nenhum** | `frontend/src/modules/registry/parties/parties.service.ts:10` |
| `GET /parties/:param/personal-data` | `/api/v1/parties/:partyId/personal-data` | parties:read_personal | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:7` |
| `PATCH /parties/:param` | `/api/v1/parties/:partyId` | parties:update | manager | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/registry/parties/parties.service.ts:8` |
| `GET /parties/merges` | `/api/v1/parties/:partyId` | parties:read | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:12` |
| `GET /parties/registry` | `/api/v1/parties/registry` | parties:read | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:5` |
| `POST /parties/similar` | **não existe** | — | — | — | — | `frontend/src/modules/registry/parties/parties.service.ts:15` |
| `POST /parties` | `/api/v1/parties` | parties:create | manager | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/registry/parties/parties.service.ts:6` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/clientes`

- Componente: `ClientesPage` (`frontend/src/modules/registry/customers/pages/ClientesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:466`
- Permissão (guard): `customers:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor
- Permissões consultadas no código da tela: `customers:create`, `customers:read`, `customers:update`, `finance:read`, `financial_entries:read`, `financial_titles:read`, `work_orders:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `PATCH /customers/:param` | `/api/v1/customers/:customerId` | customers:update | operator, finance, field_technician, auditor | gravação sem destinatário achado | customer.deactivated, customer.updated | `frontend/src/modules/registry/customers/customers.service.ts:49` |
| `GET /customers` | `/api/v1/customers` | customers:read | — | — | — | `frontend/src/modules/registry/customers/customers.service.ts:22` |
| `GET /customers/:param` | `/api/v1/customers/:customerId` | customers:read | — | — | — | `frontend/src/modules/registry/customers/customers.service.ts:35` |
| `POST /customers` | `/api/v1/customers` | customers:create | operator, finance, field_technician, auditor | gravação sem destinatário achado | customer.created | `frontend/src/modules/registry/customers/customers.service.ts:40` |
| `GET /financial-titles` | `/api/v1/financial-titles` | tenant | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | — | — | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| `GET /financial-titles` | `/api/v1/financial-titles` | tenant | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | — | — | `frontend/src/modules/finance/linked-records/party-finance.service.ts:28` |
| `GET /financial-settlements` | `/api/v1/financial-settlements` | financial_entries:read | operator, field_technician | — | — | `frontend/src/modules/finance/settlements/settlements.service.ts:89` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/viaturas`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:474`
- Permissão (guard): `vehicles:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/cadastros/reboques`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:484`
- Permissão (guard): `provider_vehicles:read`
- Perfis que entram: platform_admin, tenant_admin

Nenhuma requisição ao backend alcançada a partir do componente.

### `/cadastros/guincheiros`

- Componente: `GuincheirosPage` (`frontend/src/modules/fleet/guincheiros/pages/GuincheirosPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:494`
- Permissão (guard): `tow_drivers:read`
- Perfis que entram: platform_admin, tenant_admin
- Permissões consultadas no código da tela: `provider_vehicles:read`, `tow_drivers:create`, `tow_drivers:read`, `tow_drivers:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /tow-drivers/:param` | `/api/v1/tow-drivers/:driverId` | tow_drivers:read | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:52` |
| `GET /tow-drivers` | `/api/v1/tow-drivers` | tow_drivers:read | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:23` |
| `GET /provider-vehicles` | `/api/v1/provider-vehicles` | provider_vehicles:read | — | — | — | `frontend/src/modules/fleet/reboques/reboques.service.ts:46` |
| `GET /me` | `/api/v1/me` | nenhuma | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:47` |
| `PATCH /tow-drivers/:param` | `/api/v1/tow-drivers/:driverId` | tow_drivers:update | — | gravação sem destinatário achado | tow_driver.deactivated, tow_driver.updated | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:77` |
| `POST /tow-drivers` | `/api/v1/tow-drivers` | tow_drivers:create | — | gravação sem destinatário achado | tow_driver.created | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:58` |
| `GET /suppliers` | `/api/v1/suppliers` | suppliers:read | — | — | — | `frontend/src/modules/registry/suppliers/suppliers.service.ts:34` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/equipes`

- Componente: `EquipesPage` (`frontend/src/modules/registry/teams/pages/EquipesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:502`
- Permissão (guard): `teams:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `teams:create`, `teams:read`, `teams:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /users/options` | `/api/v1/users/options` | users.read | operator, field_technician | — | — | `frontend/src/modules/registry/teams/teams.service.ts:83` |
| `PATCH /teams/:param` | `/api/v1/teams/:teamId` | teams:update | operator, field_technician, auditor | gravação sem destinatário achado | team.deactivated, team.updated | `frontend/src/modules/registry/teams/teams.service.ts:53` |
| `GET /teams/:param` | `/api/v1/teams/:teamId` | teams:read | — | — | — | `frontend/src/modules/registry/teams/teams.service.ts:39` |
| `GET /teams` | `/api/v1/teams` | teams:read | — | — | — | `frontend/src/modules/registry/teams/teams.service.ts:24` |
| `GET /branches` | `/api/v1/branches` | branches:read | — | — | — | `frontend/src/modules/registry/branches/branches.service.ts:22` |
| `POST /teams` | `/api/v1/teams` | teams:create | operator, field_technician, auditor | gravação sem destinatário achado | team.created | `frontend/src/modules/registry/teams/teams.service.ts:44` |
| `POST /teams/:param/members` | `/api/v1/teams/:teamId/members` | teams:update | operator, field_technician, auditor | gravação sem destinatário achado | team.member_added | `frontend/src/modules/registry/teams/teams.service.ts:62` |
| `DELETE /teams/:param/members/:param` | `/api/v1/teams/:teamId/members/:userId` | teams:update | operator, field_technician, auditor | gravação sem destinatário achado | team.member_removed | `frontend/src/modules/registry/teams/teams.service.ts:70` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/servicos`

- Componente: `GovernedMenuRouteGuard` (`frontend/src/guards/GovernedMenuRouteGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:510`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/cadastros/tabelas-valores`

- Componente: `TabelasValoresPage` (`frontend/src/modules/registry/price-tables/pages/TabelasValoresPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:518`
- Permissão (guard): `price_tables:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `price_tables:create`, `price_tables:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `PATCH /price-tables/:param` | `/api/v1/price-tables/:priceTableId` | price_tables:update | operator, field_technician, auditor | gravação sem destinatário achado | price_table.deactivated, price_table.updated | `frontend/src/modules/registry/price-tables/price-tables.service.ts:53` |
| `GET /price-tables` | `/api/v1/price-tables` | price_tables:read | — | — | — | `frontend/src/modules/registry/price-tables/price-tables.service.ts:25` |
| `POST /price-tables` | `/api/v1/price-tables` | price_tables:create | operator, field_technician, auditor | gravação sem destinatário achado | price_table.created | `frontend/src/modules/registry/price-tables/price-tables.service.ts:44` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/tarifas`

- Componente: `TariffsRouteGuard` (`frontend/src/guards/TariffsRouteGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:526`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/cadastros/filiais`

- Componente: `FiliaisPage` (`frontend/src/modules/registry/branches/pages/FiliaisPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:534`
- Permissão (guard): `branches:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `branches:create`, `branches:read`, `branches:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /me` | `/api/v1/me` | nenhuma | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:47` |
| `GET /branches/:param` | `/api/v1/branches/:branchId` | branches:read | — | — | — | `frontend/src/modules/registry/branches/branches.service.ts:37` |
| `GET /branches` | `/api/v1/branches` | branches:read | — | — | — | `frontend/src/modules/registry/branches/branches.service.ts:22` |
| `GET /branches/:param/logo` | `/api/v1/branches/:branchId/logo` | nenhuma | — | — | — | `frontend/src/modules/registry/branches/branches.service.ts:78` |
| `POST /branches/:param/logo` | `/api/v1/branches/:branchId/logo` | branches:update | operator, field_technician, auditor | Financeiro / extrato | branch.logo_uploaded, financial_cash_session.difference_reviewed | `frontend/src/modules/registry/branches/branches.service.ts:65` |
| `DELETE /branches/:param/logo` | `/api/v1/branches/:branchId/logo` | branches:update | operator, field_technician, auditor | Financeiro / extrato | branch.logo_removed, financial_cash_session.difference_reviewed | `frontend/src/modules/registry/branches/branches.service.ts:71` |
| `PATCH /branches/:param` | `/api/v1/branches/:branchId` | branches:update | operator, field_technician, auditor | gravação sem destinatário achado | branch.deactivated, branch.updated | `frontend/src/modules/registry/branches/branches.service.ts:51` |
| `POST /branches` | `/api/v1/branches` | branches:create | operator, field_technician, auditor | gravação sem destinatário achado | branch.created | `frontend/src/modules/registry/branches/branches.service.ts:42` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/financeiras`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:542`
- Permissão (guard): `financial_institutions:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/cadastros/centros-de-custo`

Redireciona para `/cadastros/classificacoes-financeiras` — `frontend/src/App.tsx:553`

### `/cadastros/credenciais-autoridade`

- Componente: `AuthorityCredentialsPage` (`frontend/src/modules/registry/authority-credentials/pages/AuthorityCredentialsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:554`
- Permissão (guard): `authority_credentials:manage`
- Perfis que entram: platform_admin, tenant_admin
- Permissões consultadas no código da tela: `authority_credentials:manage`, `authority_units:update`, `yard:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /authority-credentials/:param/photo-upload` | `/api/v1/authority-credentials/:credentialId/photo-upload` | authority_credentials:manage | — | gravação sem destinatário achado | authority_credential.photo_upload_changed | `frontend/src/modules/registry/authority-credentials/authority-credentials.service.ts:49` |
| `GET /authority-credentials` | `/api/v1/authority-credentials` | authority_credentials:manage | — | — | — | `frontend/src/modules/registry/authority-credentials/authority-credentials.service.ts:12` |
| `POST /authority-credentials/:param/:param` | `/api/v1/authority-credentials/:credentialId/access-link` | authority_credentials:manage | — | gravação sem destinatário achado | authority_credential.access_link_requested | `frontend/src/modules/registry/authority-credentials/authority-credentials.service.ts:38` |
| `POST /authority-credentials` | `/api/v1/authority-credentials` | authority_credentials:manage | — | gravação sem destinatário achado | authority_credential.created, authority_unit.created, authority_unit.default_yard_filled | `frontend/src/modules/registry/authority-credentials/authority-credentials.service.ts:16` |
| `PATCH /authority-units/:param` | `/api/v1/authority-units/:unitId` | authority_units:update | — | Linha do tempo da OS | authority_unit.updated | `frontend/src/modules/registry/authority-credentials/authority-credentials.service.ts:34` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/fornecedores`

- Componente: `FornecedoresPage` (`frontend/src/modules/registry/suppliers/pages/FornecedoresPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:562`
- Permissão (guard): `suppliers:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `finance:read`, `financial_entries:read`, `financial_titles:read`, `suppliers:create`, `suppliers:read`, `suppliers:update`, `suppliers:workshop`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /suppliers/:param` | `/api/v1/suppliers/:supplierId` | suppliers:read | — | — | — | `frontend/src/modules/registry/suppliers/suppliers.service.ts:39` |
| `PATCH /suppliers/:param` | `/api/v1/suppliers/:supplierId` | suppliers:update | operator, field_technician, auditor | gravação sem destinatário achado | supplier.access_scopes_reconciled, supplier.deactivated, supplier.updated | `frontend/src/modules/registry/suppliers/suppliers.service.ts:53` |
| `POST /suppliers` | `/api/v1/suppliers` | suppliers:create | operator, field_technician, auditor | gravação sem destinatário achado | supplier.access_scopes_reconciled, supplier.created | `frontend/src/modules/registry/suppliers/suppliers.service.ts:44` |
| `GET /suppliers` | `/api/v1/suppliers` | suppliers:read | — | — | — | `frontend/src/modules/registry/suppliers/suppliers.service.ts:34` |
| `GET /financial-titles` | `/api/v1/financial-titles` | tenant | platform_admin, tenant_admin, manager, operator, field_technician, auditor | — | — | `frontend/src/modules/finance/linked-records/party-finance.service.ts:17` |
| `GET /financial-titles` | `/api/v1/financial-titles` | tenant | platform_admin, tenant_admin, manager, operator, field_technician, auditor | — | — | `frontend/src/modules/finance/linked-records/party-finance.service.ts:28` |
| `GET /financial-settlements` | `/api/v1/financial-settlements` | financial_entries:read | operator, field_technician | — | — | `frontend/src/modules/finance/settlements/settlements.service.ts:89` |
| `GET /branches` | `/api/v1/branches` | branches:read | — | — | — | `frontend/src/modules/registry/branches/branches.service.ts:22` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/tags`

- Componente: `TagsPage` (`frontend/src/modules/registry/tags/pages/TagsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:570`
- Permissão (guard): `tags:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `tags:create`, `tags:read`, `tags:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /tags` | `/api/v1/tags` | tags:read | — | — | — | `frontend/src/modules/registry/tags/tags.service.ts:22` |
| `PATCH /tags/:param` | `/api/v1/tags/:tagId` | tags:update | operator, field_technician, auditor | gravação sem destinatário achado | tag.deactivated, tag.updated | `frontend/src/modules/registry/tags/tags.service.ts:49` |
| `POST /tags` | `/api/v1/tags` | tags:create | operator, field_technician, auditor | gravação sem destinatário achado | tag.created | `frontend/src/modules/registry/tags/tags.service.ts:40` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/classificacoes-financeiras`

- Componente: `FinancialSharedReadRoute` (`frontend/src/App.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:578`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `cost_centers:read`, `financial_categories:read`, `screen:registry.financialClassifications`

Nenhuma requisição ao backend alcançada a partir do componente.

### `/relatorios/entradas-saidas`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:582`
- Permissão (guard): `reports:read` ou `reports:yard_in_out`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/relatorios/remocoes`

- Componente: `GovernedMenuRouteGuard` (`frontend/src/guards/GovernedMenuRouteGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:592`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/relatorios/estoque`

- Componente: `StockCustodyPage` (`frontend/src/modules/stock-custody/pages/StockCustodyPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:600`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `impound:read`, `vehicle_types:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /reports/stock` | `/api/v1/reports/stock` | reports:read ou reports:money:read | — | — | — | `frontend/src/modules/stock-custody/stock-custody.service.ts:34` |
| `GET /vehicle-types` | `/api/v1/vehicle-types` | vehicle_types:read | finance, inventory, support | — | — | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:25` |
| `GET /reports/scopes` | `/api/v1/reports/scopes` | reports:read ou reports:yard_removals | — | — | — | `frontend/src/modules/process-reports/process-reports.service.ts:69` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/relatorios/faturamento`

- Componente: `BillingReportPage` (`frontend/src/modules/billing-report/BillingReportPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:604`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `impound:read`, `reports:export`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /reports/billing` | `/api/v1/reports/billing` | reports:read ou reports:money:read | — | — | — | `frontend/src/modules/billing-report/billing-report.service.ts:112` |
| `GET /reports/scopes` | `/api/v1/reports/scopes` | reports:read ou reports:yard_removals | — | — | — | `frontend/src/modules/process-reports/process-reports.service.ts:69` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/relatorios/financeiro`

- Componente: `GovernedMenuRouteGuard` (`frontend/src/guards/GovernedMenuRouteGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:608`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/relatorios/autoridade-mensal`

- Componente: `GovernedMenuRouteGuard` (`frontend/src/guards/GovernedMenuRouteGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:620`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/relatorios/edital-notificacao`

- Componente: `NotificationEdictPage` (`frontend/src/modules/notification-edict/pages/NotificationEdictPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:632`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `impound:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /reports/notification-edicts/monthly` | `/api/v1/reports/notification-edicts/monthly` | impound:notice_edict | platform_admin, operator, finance, inventory, field_technician, auditor, support | — | — | `frontend/src/modules/notification-edict/notificationEdict.service.ts:19` |
| `GET /reports/notification-edicts/monthly/pdf` | `/api/v1/reports/notification-edicts/monthly/pdf` | impound:notice_edict | platform_admin, operator, finance, inventory, field_technician, auditor, support | — | — | `frontend/src/modules/notification-edict/notificationEdict.service.ts:24` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/orgaos-unidades`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:636`
- Permissão (guard): `authority_units:read` ou `jurisdiction:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/patios/unidades-autoridade`

- Componente: `GovernedMenuRouteGuard` (`frontend/src/guards/GovernedMenuRouteGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:646`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/cadastros/tipos-veiculo`

- Componente: `VehicleTypesPage` (`frontend/src/modules/registry/vehicle-types/pages/VehicleTypesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:656`
- Permissão (guard): `vehicle_types:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `vehicle_types:manage`, `vehicle_types:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /vehicle-types` | `/api/v1/vehicle-types` | vehicle_types:read | — | — | — | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:25` |
| `PATCH /vehicle-types/:param` | `/api/v1/vehicle-types/:vehicleTypeId` | vehicle_types:manage | operator, field_technician, auditor | gravação sem destinatário achado | vehicle_type.updated | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:61` |
| `POST /vehicle-types` | `/api/v1/vehicle-types` | vehicle_types:manage | operator, field_technician, auditor | gravação sem destinatário achado | vehicle_type.created | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:48` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/cidades`

- Componente: `CitiesPage` (`frontend/src/modules/registry/cities/pages/CitiesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:664`
- Permissão (guard): `geographic:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `geographic:manage`, `geographic:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /geographic-codes` | `/api/v1/geographic-codes` | geographic:read | — | — | — | `frontend/src/modules/registry/cities/cities.service.ts:24` |
| `PATCH /geographic-codes/:param` | `/api/v1/geographic-codes/:codeId` | geographic:manage | manager, operator, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | geographic_code.updated | `frontend/src/modules/registry/cities/cities.service.ts:47` |
| `POST /geographic-codes` | `/api/v1/geographic-codes` | geographic:manage | manager, operator, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | geographic_code.created | `frontend/src/modules/registry/cities/cities.service.ts:38` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/pontos-interesse`

- Componente: `PontosInteressePage` (`frontend/src/modules/registry/pois/pages/PontosInteressePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:672`
- Permissão (guard): `pois:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `pois:create`, `pois:read`, `pois:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /pois` | `/api/v1/pois` | pois:read | — | — | — | `frontend/src/modules/registry/pois/pois.service.ts:22` |
| `PATCH /pois/:param` | `/api/v1/pois/:poiId` | pois:update | operator, field_technician, auditor | gravação sem destinatário achado | poi.deactivated, poi.updated | `frontend/src/modules/registry/pois/pois.service.ts:49` |
| `POST /pois` | `/api/v1/pois` | pois:create | operator, field_technician, auditor | gravação sem destinatário achado | poi.created | `frontend/src/modules/registry/pois/pois.service.ts:40` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/cadastros/profissionais`

- Componente: `ProfissionaisPage` (`frontend/src/modules/registry/operator-profiles/pages/ProfissionaisPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:680`
- Permissão (guard): `operator_profiles:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `operator_profiles:create`, `operator_profiles:read`, `operator_profiles:update`, `professional_statements:read`, `screen:fleet.statementDetail`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /operator-profiles/:param` | `/api/v1/operator-profiles/:profileId` | operator_profiles:read | — | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:38` |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | — | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `PATCH /operator-profiles/:param` | `/api/v1/operator-profiles/:profileId` | operator_profiles:update | operator, field_technician, auditor | gravação sem destinatário achado | operator_profile.deactivated, operator_profile.updated | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:59` |
| `POST /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:create | operator, field_technician, auditor | gravação sem destinatário achado | operator_profile.created | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:46` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios`

Redireciona para `/patios/patios` — `frontend/src/App.tsx:691`

### `/patios/patios`

- Componente: `PatiosPage` (`frontend/src/modules/patios/yards/pages/PatiosPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:692`
- Permissão (guard): `yard:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `impound:read`, `yard:create`, `yard:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /yards/:param` | `/api/v1/yards/:yardId` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:68` |
| `GET /patios/dashboard/summary` | `/api/v1/patios/dashboard/summary` | impound:read ou impound:read_dashboard | — | — | — | `frontend/src/modules/patios/dashboard/dashboard.service.ts:12` |
| `GET /yard-groups` | `/api/v1/yard-groups` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:85` |
| `GET /me` | `/api/v1/me` | nenhuma | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:47` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `PATCH /yards/:param` | `/api/v1/yards/:yardId` | yard:update | operator, field_technician, auditor | gravação sem destinatário achado | yard.deactivated, yard.financial_account_changed, yard.updated | `frontend/src/modules/patios/yards/yards.service.ts:78` |
| `POST /yards` | `/api/v1/yards` | yard:create | operator, field_technician, auditor | gravação sem destinatário achado | yard.created, yard.financial_account_changed | `frontend/src/modules/patios/yards/yards.service.ts:73` |
| `POST /yard-groups` | `/api/v1/yard-groups` | yard:create | operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/yards/yards.service.ts:90` |
| `PATCH /yard-groups/:param` | `/api/v1/yard-groups/:groupId` | yard:update | operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/yards/yards.service.ts:95` |
| `GET /pois` | `/api/v1/pois` | pois:read | — | — | — | `frontend/src/modules/registry/pois/pois.service.ts:22` |
| `GET /branches` | `/api/v1/branches` | branches:read | — | — | — | `frontend/src/modules/patios/yards/useYardLinkOptions.ts:54` |
| `GET /financial-accounts` | `/api/v1/financial-accounts` | financial_accounts:read | operator, field_technician | — | — | `frontend/src/modules/patios/yards/useYardLinkOptions.ts:42` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `GET /yards/:param/areas` | `/api/v1/yards/:yardId/areas` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:126` |
| `GET /yards/:param/occupancy` | `/api/v1/yards/:yardId/occupancy` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:161` |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:220` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/patios/:yardId`

- Componente: `PatioDetailPage` (`frontend/src/modules/patios/yards/pages/PatioDetailPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:700`
- Permissão (guard): `yard:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `auction:appraise`, `auction:manage`, `auction:pickup`, `auction:pickup_authorization_revoke`, `auction:reclaim`, `auction:record_result`, `charging:create`, `charging:online_payment`, `charging:project`, `charging:read`, `charging:reverse_settlement`, `charging:settle`, `checklist_runs:read`, `checklist_runs:reopen`, `finance:read`, `financial_accounts:read`, `financial_entries:read`, `financial_titles:read`, `impound:allocate`, `impound:create`, `impound:hold`, `impound:inspect`, `impound:notify`, `impound:photos_upload_documents`, `impound:photos_upload_repairs`, `impound:read`, `impound:transition`, `impound:update`, `impound_payments:read`, `impound_payments:requery`, `parties:external_lookup`, `parties:read`, `parties:read_personal`, `parties:update_address`, `payouts:manage_rules`, `payouts:read`, `price_tables:create`, `price_tables:read`, `price_tables:update`, `provider_vehicles:create`, `provider_vehicles:read`, `provider_vehicles:update`, `release:approve`, `release:process`, `release:revert`, `screen:financial_receipt_detail`, `screen:impound_charges`, `screen:impound_online_payment`, `screen:impound_settlement`, `screen:patios.auctions`, `screen:patios.yardPayoutRules`, `screen:patios:processo:fotos`, `screen:patios:processo:fotos:invalidar`, `yard:create`, `yard:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /yards/:param` | `/api/v1/yards/:yardId` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:68` |
| `GET /yards/:param/areas` | `/api/v1/yards/:yardId/areas` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:126` |
| `GET /yards/:param/occupancy` | `/api/v1/yards/:yardId/occupancy` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:161` |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:220` |
| `GET /yard-areas/:param/spots` | `/api/v1/yard-areas/:areaId/spots` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:143` |
| `GET /pois` | `/api/v1/pois` | pois:read | — | — | — | `frontend/src/modules/registry/pois/pois.service.ts:22` |
| `GET /branches` | `/api/v1/branches` | branches:read | — | — | — | `frontend/src/modules/patios/yards/useYardLinkOptions.ts:54` |
| `GET /financial-accounts` | `/api/v1/financial-accounts` | financial_accounts:read | operator, field_technician | — | — | `frontend/src/modules/patios/yards/useYardLinkOptions.ts:42` |
| `GET /payouts/yards/:param/tax-profile` | `/api/v1/payouts/yards/:yardId/tax-profile` | payouts:read | platform_admin, operator, field_technician | — | — | `frontend/src/modules/patios/yards/yard-tax-profile.service.ts:56` |
| `PATCH /yards/:param` | `/api/v1/yards/:yardId` | yard:update | operator, field_technician, auditor | gravação sem destinatário achado | yard.deactivated, yard.financial_account_changed, yard.updated | `frontend/src/modules/patios/yards/yards.service.ts:78` |
| `POST /yards` | `/api/v1/yards` | yard:create | operator, field_technician, auditor | gravação sem destinatário achado | yard.created, yard.financial_account_changed | `frontend/src/modules/patios/yards/yards.service.ts:73` |
| `PATCH /yard-areas/:param` | `/api/v1/yard-areas/:areaId` | yard:update | operator, field_technician, auditor | gravação sem destinatário achado | yard_area.updated | `frontend/src/modules/patios/yards/yards.service.ts:136` |
| `POST /yards/:param/areas` | `/api/v1/yards/:yardId/areas` | yard:create | operator, field_technician, auditor | gravação sem destinatário achado | yard_area.created | `frontend/src/modules/patios/yards/yards.service.ts:131` |
| `PATCH /yard-spots/:param` | `/api/v1/yard-spots/:spotId` | yard:update | operator, field_technician, auditor | gravação sem destinatário achado | yard_spot.updated | `frontend/src/modules/patios/yards/yards.service.ts:154` |
| `POST /yard-areas/:param/spots` | `/api/v1/yard-areas/:areaId/spots` | yard:create | operator, field_technician, auditor | gravação sem destinatário achado | yard_spot.created | `frontend/src/modules/patios/yards/yards.service.ts:148` |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:173` |
| `POST /impound-processes/:param/spot` | `/api/v1/impound-processes/:processId/spot` | impound:allocate | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.spot_assigned | `frontend/src/modules/patios/processes/processes.service.ts:566` |
| `POST /impound-processes/:param/spot/move` | `/api/v1/impound-processes/:processId/spot/move` | impound:allocate | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.spot_moved | `frontend/src/modules/patios/processes/processes.service.ts:577` |
| `DELETE /impound-processes/:param/spot` | `/api/v1/impound-processes/:processId/spot` | impound:allocate | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.spot_vacated | `frontend/src/modules/patios/processes/processes.service.ts:571` |
| `POST /impound-processes/:param/inspection/versions` | `/api/v1/impound-processes/:processId/inspection/versions` | impound:inspect | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.corrected | `frontend/src/modules/patios/processes/processes.service.ts:534` |
| `POST /payouts/yards/:param/tax-profile` | `/api/v1/payouts/yards/:yardId/tax-profile` | payouts:manage_rules | platform_admin, manager, operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/yards/yard-tax-profile.service.ts:60` |
| `GET /price-tables/yard-sheets` | `/api/v1/price-tables/yard-sheets` | price_tables:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:181` |
| `POST /price-tables/yard-sheets` | `/api/v1/price-tables/yard-sheets` | price_tables:create | operator, field_technician, auditor | gravação sem destinatário achado | yard_price_sheet.created | `frontend/src/modules/patios/yards/yards.service.ts:186` |
| `GET /payouts/yards/:param/recipients` | `/api/v1/payouts/yards/:yardId/recipients` | payouts:read | platform_admin, operator, field_technician | — | — | `frontend/src/modules/patios/yards/payout-rules.service.ts:24` |
| `GET /payouts/yards/:param/rules` | `/api/v1/payouts/yards/:yardId/rules` | payouts:read | platform_admin, operator, field_technician | — | — | `frontend/src/modules/patios/yards/payout-rules.service.ts:31` |
| `GET /payouts/yards/:param/rules` | `/api/v1/payouts/yards/:yardId/rules` | payouts:read | platform_admin, operator, field_technician | — | — | `frontend/src/modules/patios/yards/payout-rules.service.ts:40` |
| `GET /payouts/yards/:param/rules` | `/api/v1/payouts/yards/:yardId/rules` | payouts:read | platform_admin, operator, field_technician | — | — | `frontend/src/modules/patios/yards/payout-rules.service.ts:49` |
| `GET /payouts/yards/:param/rules/history` | `/api/v1/payouts/yards/:yardId/rules/history` | payouts:read | platform_admin, operator, field_technician | — | — | `frontend/src/modules/patios/yards/payout-rules.service.ts:56` |
| `POST /payouts/yards/:param/recipients` | `/api/v1/payouts/yards/:yardId/recipients` | payouts:manage_rules | platform_admin, manager, operator, field_technician, auditor | gravação sem destinatário achado | payout_recipient.create | `frontend/src/modules/patios/yards/payout-rules.service.ts:80` |
| `POST /payouts/yards/:param/recipients/:param/confirm-account` | `/api/v1/payouts/yards/:yardId/recipients/:recipientId/confirm-account` | payouts:manage_rules | platform_admin, manager, operator, field_technician, auditor | gravação sem destinatário achado | payout_recipient.account_confirm | `frontend/src/modules/patios/yards/payout-rules.service.ts:84` |
| `POST /payouts/yards/:param/rules` | `/api/v1/payouts/yards/:yardId/rules` | payouts:manage_rules | platform_admin, manager, operator, field_technician, auditor | gravação sem destinatário achado | payout_rule.create | `frontend/src/modules/patios/yards/payout-rules.service.ts:89` |
| `POST /payouts/yards/:param/rules/:param/activate` | `/api/v1/payouts/yards/:yardId/rules/:ruleId/activate` | payouts:manage_rules | platform_admin, manager, operator, field_technician, auditor | gravação sem destinatário achado | payout_rule.activate | `frontend/src/modules/patios/yards/payout-rules.service.ts:98` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /impound-processes/:param` | `/api/v1/impound-processes/:processId` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:232` |
| `GET /impound-processes/:param/events` | `/api/v1/impound-processes/:processId/events` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:283` |
| `GET /impound-processes/:param/verify` | `/api/v1/impound-processes/:processId/verify` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:290` |
| `GET /impound-processes/:param/inspection` | `/api/v1/impound-processes/:processId/inspection` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:298` |
| `GET /impound-processes/:param/charges/statement` | `/api/v1/impound-processes/:processId/charges/statement` | charging:read ou screen:impound_charges | — | — | — | `frontend/src/modules/patios/charges/charges.service.ts:50` |
| `GET /impound-processes/:param/checklist-runs` | `/api/v1/impound-processes/:processId/checklist-runs` | impound:read ou checklist_runs:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:444` |
| `GET /legacy-archive/processes/:param/inspections` | `/api/v1/legacy-archive/processes/:processId/inspections` | nenhuma | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:163` |
| `GET /impound-processes/:param/inspection/versions` | `/api/v1/impound-processes/:processId/inspection/versions` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:498` |
| `GET /impound-processes/:param/custody-history` | `/api/v1/impound-processes/:processId/custody-history` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:560` |
| `POST /mobile/checklist-runs/:param/reopen` | `/api/v1/mobile/checklist-runs/:runId/reopen` | checklist_runs:reopen | operator, field_technician, auditor | Evento em tempo real (stream) | (nome dinâmico) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:216` |
| `GET /vehicle-types` | `/api/v1/vehicle-types` | vehicle_types:read | — | — | — | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:25` |
| `GET /impound-processes/:param/notifications` | `/api/v1/impound-processes/:processId/notifications` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:159` |
| `GET /impound-notifications/to-notify` | `/api/v1/impound-notifications/to-notify` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:32` |
| `POST /parties/registry/search` | `/api/v1/parties/registry/search` | parties:read | operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:122` |
| `PATCH /parties/:param/address` | `/api/v1/parties/:partyId/address` | parties:update_address | manager, operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:116` |
| `POST /impound-processes/:param/charges` | `/api/v1/impound-processes/:processId/charges` | charging:create ou screen:impound_charges | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | charging.charge.created, charging.removal_tariff.tie_break, impound.custody_event.appended | `frontend/src/modules/patios/charges/charges.service.ts:60` |
| `GET /price-tables/yard-sheets/:param/items` | `/api/v1/price-tables/yard-sheets/:sheetId/items` | price_tables:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:196` |
| `POST /price-tables/yard-sheets/:param/items` | `/api/v1/price-tables/yard-sheets/:sheetId/items` | price_tables:create | operator, field_technician, auditor | gravação sem destinatário achado | yard_price_sheet_item.created | `frontend/src/modules/patios/yards/yards.service.ts:201` |
| `PATCH /price-tables/yard-sheet-items/:param` | `/api/v1/price-tables/yard-sheet-items/:itemId` | price_tables:update | operator, field_technician, auditor | gravação sem destinatário achado | yard_price_sheet_item.updated | `frontend/src/modules/patios/yards/yards.service.ts:206` |
| `GET /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:99` |
| `GET /impound-processes/:param/parties/insights` | `/api/v1/impound-processes/:processId/parties/insights` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:104` |
| `POST /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:update | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/processes/processes.service.ts:108` |
| `POST /impound-processes/:param/parties/:param/end` | `/api/v1/impound-processes/:processId/parties/:roleId/end` | impound:update | operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:112` |
| `GET /legacy-archive/payouts` | `/api/v1/legacy-archive/payouts` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-payout-history.service.ts:26` |
| `GET /impound-processes/:param/manual-fiscal-documents` | `/api/v1/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:69` |
| `POST /impound-processes/:param/manual-fiscal-documents/:param/files` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | Financeiro / extrato | financial_cash_session.difference_reviewed | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:91` |
| `POST /impound-processes/:param/manual-fiscal-documents` | `/api/v1/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:74` |
| `POST /impound-processes/:param/manual-fiscal-documents/:param/void` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/void` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:80` |
| `PUT /impound-processes/:param/inspection` | `/api/v1/impound-processes/:processId/inspection` | impound:inspect ou impound:record_entry_inspection | operator, field_technician, auditor | gravação sem destinatário achado | impound.inspection.saved | `frontend/src/modules/patios/processes/processes.service.ts:347` |
| `POST /impound-processes/:param/inspection/photos` | `/api/v1/impound-processes/:processId/inspection/photos` | screen:patios:processo:fotos ou impound:record_entry_inspection | auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.photo_added | `frontend/src/modules/patios/processes/processes.service.ts:382` |
| `POST /impound-processes/:param/inspection/complete` | `/api/v1/impound-processes/:processId/inspection/complete` | impound:inspect | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.completed | `frontend/src/modules/patios/processes/processes.service.ts:356` |
| `POST /impound-processes/:param/transitions` | `/api/v1/impound-processes/:processId/transitions` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.transitioned | `frontend/src/modules/patios/processes/fsm.ts:132` |
| `GET /impound-processes/:param/inspection/suggestion` | `/api/v1/impound-processes/:processId/inspection/suggestion` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:332` |
| `GET /impound-processes/:param/inspection/photos/history` | `/api/v1/impound-processes/:processId/inspection/photos/history` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:430` |
| `GET /impound-presentations` | `/api/v1/impound-presentations` | presentation:read | platform_admin, field_technician, auditor | — | — | `frontend/src/modules/patios/processes/processes.service.ts:401` |
| `POST /impound-processes/:param/inspection/photos/:param/invalidate` | `/api/v1/impound-processes/:processId/inspection/photos/:photoId/invalidate` | screen:patios:processo:fotos:invalidar | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.photo_invalidated | `frontend/src/modules/patios/processes/processes.service.ts:417` |
| `POST /impound-processes/:param/auction/eligibility` | `/api/v1/impound-processes/:processId/auction/eligibility` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.marked_eligible, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:89` |
| `POST /impound-processes/:param/auction/reclassify-unrecoverable` | `/api/v1/impound-processes/:processId/auction/reclassify-unrecoverable` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.reclassified_unrecoverable, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:153` |
| `POST /impound-processes/:param/auction/edicts` | `/api/v1/impound-processes/:processId/auction/edicts` | auction:manage ou impound:transition | operator, field_technician, auditor | Evento em tempo real (stream); Cadeia de custódia (dossiê do pátio) | auction.edict_registered, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:110` |
| `POST /impound-processes/:param/auction/appraisal` | `/api/v1/impound-processes/:processId/auction/appraisal` | auction:appraise ou impound:transition | operator, field_technician, auditor | gravação sem destinatário achado | auction.appraisal_registered | `frontend/src/modules/patios/auction/auction.service.ts:133` |
| `POST /impound-processes/:param/auction/attempts` | `/api/v1/impound-processes/:processId/auction/attempts` | auction:record_result ou impound:transition | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | auction.attempt_recorded, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:121` |
| `POST /impound-processes/:param/auction/deserted` | `/api/v1/impound-processes/:processId/auction/deserted` | auction:record_result ou auction:reclaim ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.attempt_deserted_after_lot, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:229` |
| `POST /impound-processes/:param/auction/reclassify-scrap` | `/api/v1/impound-processes/:processId/auction/reclassify-scrap` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.reclassified_scrap, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:142` |
| `POST /impound-processes/:param/auction/prep` | `/api/v1/impound-processes/:processId/auction/prep` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.prepared, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:163` |
| `POST /impound-processes/:param/auction/lot` | `/api/v1/impound-processes/:processId/auction/lot` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | auction.lotted, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:173` |
| `POST /impound-processes/:param/auction/sale` | `/api/v1/impound-processes/:processId/auction/sale` | auction:record_result ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | auction.result_differs, auction.sold, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:187` |
| `POST /impound-processes/:param/auction/close` | `/api/v1/impound-processes/:processId/auction/close` | auction:record_result ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | auction.closed, auction.same_person_exception, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:196` |
| `POST /impound-processes/:param/auction/default` | `/api/v1/impound-processes/:processId/auction/default` | auction:record_result ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.defaulted, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:210` |
| `POST /impound-processes/:param/auction/reclaim` | `/api/v1/impound-processes/:processId/auction/reclaim` | auction:reclaim ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.reclaimed, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:219` |
| `POST /impound-processes/:param/auction/relot` | `/api/v1/impound-processes/:processId/auction/relot` | auction:manage ou impound:transition | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | auction.relotted, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:243` |
| `POST /impound-processes/:param/auction/withdraw-settled` | `/api/v1/impound-processes/:processId/auction/withdraw-settled` | auction:reclaim ou impound:transition | operator, field_technician, auditor | Notificação (inbox / agendada); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.withdraw_settled, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:257` |
| `POST /impound-processes/:param/auction/settlement` | `/api/v1/impound-processes/:processId/auction/settlement` | impound:transition | operator, field_technician, auditor | Financeiro / extrato; Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.settlement_distributed, impound.custody_event.appended | `frontend/src/modules/patios/settlement/settlement.service.ts:51` |
| `POST /impound-processes/:param/auction/settlement/claim-balance` | `/api/v1/impound-processes/:processId/auction/settlement/claim-balance` | impound:transition | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | auction.settlement_balance_claimed, impound.custody_event.appended | `frontend/src/modules/patios/settlement/settlement.service.ts:65` |
| `POST /impound-processes/:param/auction/settlement/revert-funset` | `/api/v1/impound-processes/:processId/auction/settlement/revert-funset` | impound:transition | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | auction.settlement_balance_reverted_funset, impound.custody_event.appended | `frontend/src/modules/patios/settlement/settlement.service.ts:77` |
| `GET /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:163` |
| `POST /impound-processes/:param/notifications/:param/dispatches/:param/return` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.returned | `frontend/src/modules/patios/notifications/notifications.service.ts:131` |
| `POST /impound-processes/:param/notifications/:param/dispatches` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.dispatched | `frontend/src/modules/patios/notifications/notifications.service.ts:121` |
| `POST /impound-processes/:param/notifications/:param/dispatches/:param/void` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.dispatch_voided | `frontend/src/modules/patios/notifications/notifications.service.ts:139` |
| `POST /impound-processes/:param/notifications/register-performed` | `/api/v1/impound-processes/:processId/notifications/register-performed` | nenhuma | — | Notificação (inbox / agendada); Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.registered_performed, permission.denied | `frontend/src/modules/patios/notifications/notifications.service.ts:93` |
| `GET /impound-processes/:param/external-owner-lookups` | `/api/v1/impound-processes/:processId/external-owner-lookups` | parties:external_lookup | field_technician, auditor | — | — | `frontend/src/modules/patios/processes/processes.service.ts:751` |
| `GET /parties/external-lookups/me` | `/api/v1/parties/external-lookups/me` | parties:external_lookup | field_technician, auditor | — | — | `frontend/src/modules/patios/processes/processes.service.ts:729` |
| `POST /impound-processes/:param/external-owner-lookup` | `/api/v1/impound-processes/:processId/external-owner-lookup` | parties:external_lookup | field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:755` |
| `GET /impound-processes/:param/manual-fiscal-documents/:param/files` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:84` |
| `GET /impound-processes/:param/manual-fiscal-documents/:param/files/:param` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files/:attachmentId` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:95` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |
| `GET /impound-processes/:param/reception-documents` | `/api/v1/impound-processes/:processId/reception-documents` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:309` |
| `POST /impound-processes/:param/reception-documents/confirm` | `/api/v1/impound-processes/:processId/reception-documents/confirm` | impound:receive | field_technician, auditor | gravação sem destinatário achado | impound.reception_documents_confirmed | `frontend/src/modules/patios/processes/processes.service.ts:318` |
| `POST /impound-processes/:param/reception-pending` | `/api/v1/impound-processes/:processId/reception-pending` | impound:receive | field_technician, auditor | gravação sem destinatário achado | impound.reception_pending | `frontend/src/modules/patios/processes/processes.service.ts:326` |
| `POST /impound-processes/:param/inspection/versions` | `/api/v1/impound-processes/:processId/inspection/versions` | impound:inspect | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.corrected | `frontend/src/modules/patios/processes/processes.service.ts:549` |
| `GET /impound-processes/:param/release` | `/api/v1/impound-processes/:processId/release` | impound:read | — | — | — | `frontend/src/modules/patios/release/release.service.ts:109` |
| `GET /impound-processes/:param/legacy-photos` | `/api/v1/impound-processes/:processId/legacy-photos` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:151` |
| `POST /impound-processes/:param/release/recipient` | `/api/v1/impound-processes/:processId/release/recipient` | release:process | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.recipient_set | `frontend/src/modules/patios/release/release.service.ts:147` |
| `POST /impound-processes/:param/release/transport` | `/api/v1/impound-processes/:processId/release/transport` | release:process | operator, field_technician, auditor | gravação sem destinatário achado | release.transport_set | `frontend/src/modules/patios/release/release.service.ts:173` |
| `POST /impound-processes/:param/release/checks` | `/api/v1/impound-processes/:processId/release/checks` | release:process | operator, field_technician, auditor | gravação sem destinatário achado | release.requirement_checked | `frontend/src/modules/patios/release/release.service.ts:189` |
| `POST /impound-processes/:param/release/approve` | `/api/v1/impound-processes/:processId/release/approve` | release:approve | operator, field_technician, auditor | gravação sem destinatário achado | release.authority_approved | `frontend/src/modules/patios/release/release.service.ts:205` |
| `POST /impound-processes/:param/release/approve/undo` | `/api/v1/impound-processes/:processId/release/approve/undo` | release:approve ou release:revert | operator, field_technician, auditor | Fila de aprovações; Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.internal_approval_undone | `frontend/src/modules/patios/release/release.service.ts:227` |
| `POST /impound-processes/:param/release/consume` | `/api/v1/impound-processes/:processId/release/consume` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | charging.removal.exit_adjustment.created, impound.custody_event.appended, release.consumed | `frontend/src/modules/patios/release/release.service.ts:265` |
| `POST /impound-processes/:param/release/revert` | `/api/v1/impound-processes/:processId/release/revert` | release:revert ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | impound.custody_event.appended, release.authority_revoked | `frontend/src/modules/patios/release/release.service.ts:242` |
| `POST /impound-processes/:param/release/for-repair/start` | `/api/v1/impound-processes/:processId/release/for-repair/start` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.for_repair_setup, release.for_repair_started | `frontend/src/modules/patios/release/release.service.ts:278` |
| `POST /impound-processes/:param/release/for-repair/return` | `/api/v1/impound-processes/:processId/release/for-repair/return` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.for_repair_returned | `frontend/src/modules/patios/release/release.service.ts:288` |
| `POST /impound-processes/:param/release/start` | `/api/v1/impound-processes/:processId/release/start` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | charging.removal.exit_adjustment.created, impound.custody_event.appended, release.started | `frontend/src/modules/patios/release/release.service.ts:137` |
| `GET /impound-processes/:param/auction` | `/api/v1/impound-processes/:processId/auction` | impound:read | — | — | — | `frontend/src/modules/patios/auction/auction.service.ts:78` |
| `POST /impound-processes/:param/auction/pickup-authorizations/:param/replace` | `/api/v1/impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace` | auction:pickup ou impound:transition ou auction:pickup_authorization_revoke | operator, field_technician, auditor | Notificação (inbox / agendada) | auction.pickup_authorization.replaced, auction.pickup_authorization_replaced, auction.same_person_exception | `frontend/src/modules/patios/auction/auction.service.ts:326` |
| `POST /impound-processes/:param/auction/pickup-authorization` | `/api/v1/impound-processes/:processId/auction/pickup-authorization` | auction:pickup ou impound:transition | operator, field_technician, auditor | Notificação (inbox / agendada) | auction.pickup_authorized, auction.same_person_exception | `frontend/src/modules/patios/auction/auction.service.ts:312` |
| `POST /impound-processes/:param/auction/pickup` | `/api/v1/impound-processes/:processId/auction/pickup` | auction:pickup ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | auction.pickup, auction.same_person_exception, impound.custody_event.appended, impound.document.auction_release_term.created | `frontend/src/modules/patios/auction/auction.service.ts:340` |
| `POST /impound-processes/:param/auction/pickup` | `/api/v1/impound-processes/:processId/auction/pickup` | auction:pickup ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | auction.pickup, auction.same_person_exception, impound.custody_event.appended, impound.document.auction_release_term.created | `frontend/src/modules/patios/auction/auction.service.ts:341` |
| `POST /impound-processes/:param/hold` | `/api/v1/impound-processes/:processId/hold` | impound:hold | platform_admin, tenant_admin, operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.hold.created | `frontend/src/modules/patios/processes/processes.service.ts:1040` |
| `POST /impound-processes/:param/hold/release` | `/api/v1/impound-processes/:processId/hold/release` | impound:hold | platform_admin, tenant_admin, operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.hold.released | `frontend/src/modules/patios/processes/processes.service.ts:1051` |
| `GET /impound-processes/:param/auction/settlement` | `/api/v1/impound-processes/:processId/auction/settlement` | impound:read | — | — | — | `frontend/src/modules/patios/settlement/settlement.service.ts:38` |
| `POST /impound-processes/:param/presentations/:param/notify` | `/api/v1/impound-processes/:processId/presentations/:presentationId/notify` | presentation:manage | platform_admin, operator, field_technician, auditor | Notificação (inbox / agendada); Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| `POST /impound-processes/:param/notifications/:param/issue` | `/api/v1/impound-processes/:processId/notifications/:notificationId/issue` | impound:notify | operator, field_technician, auditor | Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Notificação (inbox / agendada) | impound.custody_event.appended, impound.notification.issued | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| `POST /impound-processes/:param/notifications/:param/waive` | `/api/v1/impound-processes/:processId/notifications/:notificationId/waive` | impound:notify | operator, field_technician, auditor | Notificação legal do processo (pátio); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.waived | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| `GET /impound-processes/:param/notifications/:param/dispatches` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:111` |
| `PATCH /parties/:param/address` | `/api/v1/parties/:partyId/address` | parties:update_address | manager, operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/notifications/notifications.service.ts:194` |
| `POST /impound-processes/:param/notifications/:param/letter` | `/api/v1/impound-processes/:processId/notifications/:notificationId/letter` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/notifications/notifications.service.ts:155` |
| `POST /impound-processes/:param/notifications/:param/letter` | `/api/v1/impound-processes/:processId/notifications/:notificationId/letter` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/notifications/notifications.service.ts:148` |
| `GET /impound-processes/:param/yard-checklist-comparison` | `/api/v1/impound-processes/:processId/yard-checklist-comparison` | impound:read ou checklist_runs:read | — | — | — | `frontend/src/modules/patios/processes/yard-exit-comparison.ts:96` |
| `GET /legacy-archive/processes/:param/media` | `/api/v1/legacy-archive/processes/:processId/media` | nenhuma | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:157` |
| `GET /impound-processes/:param/release/legacy-billed-period` | `/api/v1/impound-processes/:processId/release/legacy-billed-period` | impound:read | — | — | — | `frontend/src/modules/patios/legacy-billing/legacy-billing.service.ts:308` |
| `GET /impound-processes/:param/settlement-receipts` | `/api/v1/impound-processes/:processId/settlement-receipts` | impound:read ou screen:financial_receipt_detail | — | — | — | `frontend/src/modules/patios/release/release.service.ts:328` |
| `GET /impound-processes/:param/release/carrier-check` | `/api/v1/impound-processes/:processId/release/carrier-check` | release:process | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/release/release.service.ts:158` |
| `POST /auction-events/:param/lots/:param/withdraw` | `/api/v1/auction-events/:eventId/lots/:lotId/withdraw` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.lot.withdrawn, impound.custody_event.appended, permission.denied | `frontend/src/modules/patios/auction/auction.service.ts:268` |
| `POST /impound-processes/:param/release/revert` | `/api/v1/impound-processes/:processId/release/revert` | release:revert ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | impound.custody_event.appended, release.authority_revoked | `frontend/src/modules/patios/release/release.service.ts:253` |
| `GET /yard-cash-sessions` | `/api/v1/yard-cash-sessions` | nenhuma | — | — | — | `frontend/src/modules/patios/release/cash/yard-cash-session.service.ts:13` |
| `GET /impound-processes/:param/settlement-receipt/:param` | `/api/v1/impound-processes/:processId/settlement-receipt/:id` | impound:read ou screen:financial_receipt_detail | — | — | — | `frontend/src/modules/patios/release/release.service.ts:338` |
| `POST /attachments` | `/api/v1/attachments` | nenhuma | — | gravação sem destinatário achado | attachment.uploaded | `frontend/src/modules/attachments/attachments.service.ts:59` |

### `/patios/processos`

- Componente: `ProcessosPage` (`frontend/src/modules/patios/processes/pages/ProcessosPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:708`
- Permissão (guard): `impound:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `charging:read`, `financial_institutions:read`, `fiscal_documents:read`, `impound:allocate`, `impound:create`, `impound:read`, `impound:transition`, `impound:update`, `release:approve`, `screen:patios.processDetail`, `screen:patios.processes`, `yard:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /parties/process-filters/preferences` | `/api/v1/parties/process-filters/preferences` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:132` |
| `GET /vehicle-types` | `/api/v1/vehicle-types` | vehicle_types:read | — | — | — | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:25` |
| `GET /impound-processes/branch-options` | `/api/v1/impound-processes/branch-options` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:267` |
| `GET /impound-processes/:param/manual-fiscal-documents` | `/api/v1/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/patios/processes/components/NfseListPanel.tsx:158` |
| `PUT /parties/process-filters/preferences` | `/api/v1/parties/process-filters/preferences` | impound:read | — | Acesso de usuários (usuários, papéis, sessões) | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:137` |
| `GET /impound-nfse/summary` | `/api/v1/impound-nfse/summary` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/patios/processes/components/NfseListPanel.tsx:96` |
| `GET /navigation/menu` | `/api/v1/navigation/menu` | nenhuma | — | — | — | `frontend/src/modules/navigation/navigation.service.ts:12` |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:173` |
| `GET /financial-institutions` | `/api/v1/financial-institutions` | financial_institutions:read | — | — | — | `frontend/src/modules/registry/financial-institutions/financial-institutions.service.ts:6` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /fiscal/process-summaries` | `/api/v1/fiscal/process-summaries` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:155` |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:191` |
| `GET /impound-processes/entry-options` | `/api/v1/impound-processes/entry-options` | impound:create | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/processes/entry-options.service.ts:37` |
| `GET /impound-processes/entry-charge-preview` | `/api/v1/impound-processes/entry-charge-preview` | impound:read ou charging:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:258` |
| `GET /impound-processes/entry-charge-suggestion` | `/api/v1/impound-processes/entry-charge-suggestion` | impound:create | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/processes/entry-options.service.ts:50` |
| `POST /impound-processes` | `/api/v1/impound-processes` | impound:create | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | impound.created, impound.custody_event.appended, impound.preentry.created | `frontend/src/modules/patios/processes/processes.service.ts:246` |
| `POST /impound-processes` | `/api/v1/impound-processes` | impound:create | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | impound.created, impound.custody_event.appended, impound.preentry.created | `frontend/src/modules/patios/processes/service-order-link.service.ts:34` |
| `GET /fiscal/documents` | `/api/v1/fiscal/documents` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:64` |
| `GET /impound-processes/:param/charges/:param/nfse/pdf` | `/api/v1/impound-processes/:processId/charges/:chargeId/nfse/pdf` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:135` |
| `GET /impound-processes/yard-transfers` | `/api/v1/impound-processes/yard-transfers` | impound:read | — | — | — | `frontend/src/modules/patios/processes/yard-transfers.service.ts:14` |
| `GET /patios/dashboard/summary` | `/api/v1/patios/dashboard/summary` | impound:read ou impound:read_dashboard | — | — | — | `frontend/src/modules/patios/dashboard/dashboard.service.ts:12` |
| `GET /impound-processes/:param/qr-label` | `/api/v1/impound-processes/:processId/qr-label` | impound:read | — | — | — | `frontend/src/modules/patios/processes/qr-label/qr-label.adapter.ts:5` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /impound-processes/:param/yard-transfers/:param/receive` | `/api/v1/impound-processes/:processId/yard-transfers/:transferId/receive` | impound:transition | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| `POST /impound-processes/:param/yard-transfers/:param/cancel` | `/api/v1/impound-processes/:processId/yard-transfers/:transferId/cancel` | release:approve | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/conferencia-vistorias`

- Componente: `ConferenciaVistoriasPage` (`frontend/src/modules/patios/inspection-review/pages/ConferenciaVistoriasPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:716`
- Permissão (guard): `impound:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `impound:inspect`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /impound-inspection-review` | `/api/v1/impound-inspection-review` | impound:read | — | — | — | `frontend/src/modules/patios/inspection-review/inspection-review.service.ts:36` |
| `POST /impound-processes/:param/inspection/photos` | `/api/v1/impound-processes/:processId/inspection/photos` | screen:patios:processo:fotos ou impound:record_entry_inspection | auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.photo_added | `frontend/src/modules/patios/processes/processes.service.ts:382` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/processos/qr/:code`

- Componente: `QrLabelResolvePage` (`frontend/src/modules/patios/processes/qr-label/QrLabelResolvePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:724`
- Permissão (guard): `impound:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /impound-qr/:param` | `/api/v1/impound-qr/:code` | impound:read | — | — | — | `frontend/src/modules/patios/processes/qr-label/qr-label.adapter.ts:17` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/processos/:processId`

- Componente: `ProcessoDossiePage` (`frontend/src/modules/patios/processes/pages/ProcessoDossiePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:732`
- Permissão (guard): `impound:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `auction:appraise`, `auction:manage`, `auction:pickup`, `auction:pickup_authorization_revoke`, `auction:reclaim`, `auction:record_result`, `charging:create`, `charging:entry_items`, `charging:online_payment`, `charging:project`, `charging:read`, `charging:reverse_settlement`, `charging:settle`, `checklist_runs:read`, `finance:read`, `financial_accounts:read`, `financial_entries:read`, `financial_institutions:manage`, `financial_institutions:read`, `financial_titles:read`, `fiscal_config:manage`, `impound:allocate`, `impound:create`, `impound:hold`, `impound:inspect`, `impound:notify`, `impound:photos_upload_documents`, `impound:photos_upload_repairs`, `impound:read`, `impound:transition`, `impound:update`, `impound:void`, `impound_payments:read`, `impound_payments:requery`, `parties:external_lookup`, `parties:read`, `parties:read_personal`, `parties:update_address`, `platform:tenants:read`, `provider_vehicles:create`, `provider_vehicles:read`, `provider_vehicles:update`, `release:approve`, `release:process`, `release:revert`, `screen:financial_receipt_detail`, `screen:impound_charges`, `screen:impound_online_payment`, `screen:impound_settlement`, `screen:operations.map`, `screen:operations.workOrderDetail`, `screen:operations.workOrders`, `screen:patios.auctions`, `screen:patios.processDetail`, `screen:patios.processes`, `screen:patios:processo:fotos`, `screen:patios:processo:fotos:invalidar`, `screen:patios:termos:imprimir`, `work_orders:read`, `yard:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /navigation/menu` | `/api/v1/navigation/menu` | nenhuma | — | — | — | `frontend/src/modules/navigation/navigation.service.ts:12` |
| `GET /impound-processes/:param` | `/api/v1/impound-processes/:processId` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:232` |
| `GET /impound-processes/:param/events` | `/api/v1/impound-processes/:processId/events` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:283` |
| `GET /impound-processes/:param/verify` | `/api/v1/impound-processes/:processId/verify` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:290` |
| `GET /impound-processes/:param/inspection` | `/api/v1/impound-processes/:processId/inspection` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:298` |
| `GET /yards/:param/occupancy` | `/api/v1/yards/:yardId/occupancy` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:161` |
| `GET /impound-processes/entry-options` | `/api/v1/impound-processes/entry-options` | impound:create | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/processes/entry-options.service.ts:37` |
| `GET /impound-processes/:param/release` | `/api/v1/impound-processes/:processId/release` | impound:read | — | — | — | `frontend/src/modules/patios/release/release.service.ts:109` |
| `GET /impound-processes/:param/received-documents` | `/api/v1/impound-processes/:processId/received-documents` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:203` |
| `GET /vehicle-types` | `/api/v1/vehicle-types` | vehicle_types:read | — | — | — | `frontend/src/modules/registry/vehicle-types/vehicle-types.service.ts:25` |
| `GET /impound-processes/:param/charges/statement` | `/api/v1/impound-processes/:processId/charges/statement` | charging:read ou screen:impound_charges | — | — | — | `frontend/src/modules/patios/charges/charges.service.ts:50` |
| `GET /impound-processes/:param/charge-comments` | `/api/v1/impound-processes/:processId/charge-comments` | charging:read ou screen:impound_charges | — | — | — | `frontend/src/modules/patios/charges/charges.service.ts:70` |
| `POST /impound-processes/:param/charge-comments` | `/api/v1/impound-processes/:processId/charge-comments` | charging:create ou screen:impound_charges | operator, field_technician, auditor | Financeiro / extrato | charging.comment.created | `frontend/src/modules/patios/charges/charges.service.ts:85` |
| `GET /impound-processes/:param/entry-charges` | `/api/v1/impound-processes/:processId/entry-charges` | charging:read ou charging:entry_items ou screen:impound_charges | — | — | — | `frontend/src/modules/patios/charges/charges.service.ts:28` |
| `GET /impound-processes/:param/entry-charge-options` | `/api/v1/impound-processes/:processId/entry-charge-options` | charging:entry_items ou screen:impound_charges | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/charges/charges.service.ts:22` |
| `POST /impound-processes/:param/entry-charges` | `/api/v1/impound-processes/:processId/entry-charges` | charging:entry_items ou screen:impound_charges | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | charging.entry_composition.registered, charging.entry_exemption.registered, impound.custody_event.appended | `frontend/src/modules/patios/charges/charges.service.ts:37` |
| `GET /impound-processes/:param/checklist-runs` | `/api/v1/impound-processes/:processId/checklist-runs` | impound:read ou checklist_runs:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:444` |
| `GET /impound-processes/:param/custody-history` | `/api/v1/impound-processes/:processId/custody-history` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:560` |
| `PATCH /impound-processes/:param` | `/api/v1/impound-processes/:processId` | impound:update | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio); Financeiro / extrato | impound.custody_event.appended, impound.updated | `frontend/src/modules/patios/processes/processes.service.ts:272` |
| `POST /financial-institutions` | `/api/v1/financial-institutions` | financial_institutions:manage | field_technician, auditor | Financeiro / extrato | financial_institution.created | `frontend/src/modules/registry/financial-institutions/financial-institutions.service.ts:10` |
| `POST /parties/registry/search` | `/api/v1/parties/registry/search` | parties:read | operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:122` |
| `PATCH /parties/:param/address` | `/api/v1/parties/:partyId/address` | parties:update_address | manager, operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:116` |
| `GET /impound-processes/:param/inspection/photos/history` | `/api/v1/impound-processes/:processId/inspection/photos/history` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:430` |
| `GET /impound-presentations` | `/api/v1/impound-presentations` | presentation:read | platform_admin, field_technician, auditor | — | — | `frontend/src/modules/patios/processes/processes.service.ts:401` |
| `POST /impound-processes/:param/inspection/photos` | `/api/v1/impound-processes/:processId/inspection/photos` | screen:patios:processo:fotos ou impound:record_entry_inspection | auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.photo_added | `frontend/src/modules/patios/processes/processes.service.ts:382` |
| `POST /impound-processes/:param/inspection/photos/:param/invalidate` | `/api/v1/impound-processes/:processId/inspection/photos/:photoId/invalidate` | screen:patios:processo:fotos:invalidar | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.photo_invalidated | `frontend/src/modules/patios/processes/processes.service.ts:417` |
| `GET /impound-processes/:param/notifications` | `/api/v1/impound-processes/:processId/notifications` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:159` |
| `GET /impound-notifications/to-notify` | `/api/v1/impound-notifications/to-notify` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:32` |
| `POST /impound-processes/:param/transitions` | `/api/v1/impound-processes/:processId/transitions` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.transitioned | `frontend/src/modules/patios/processes/fsm.ts:132` |
| `POST /impound-processes/:param/hold` | `/api/v1/impound-processes/:processId/hold` | impound:hold | platform_admin, tenant_admin, operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.hold.created | `frontend/src/modules/patios/processes/processes.service.ts:1040` |
| `POST /impound-processes/:param/hold/release` | `/api/v1/impound-processes/:processId/hold/release` | impound:hold | platform_admin, tenant_admin, operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.hold.released | `frontend/src/modules/patios/processes/processes.service.ts:1051` |
| `POST /impound-processes/:param/void` | `/api/v1/impound-processes/:processId/void` | impound:void | platform_admin, tenant_admin, manager, operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.void.created | `frontend/src/modules/patios/processes/processes.service.ts:1066` |
| `POST /impound-processes/:param/reentry` | `/api/v1/impound-processes/:processId/reentry` | impound:create ou impound:transition | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.reentry.created | `frontend/src/modules/patios/processes/processes.service.ts:1078` |
| `GET /impound-processes/:param/nfse` | `/api/v1/impound-processes/:processId/nfse` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:161` |
| `GET /impound-processes/:param/charges/:param/nfse/eligibility` | `/api/v1/impound-processes/:processId/charges/:chargeId/nfse/eligibility` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | — | — | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:107` |
| `POST /impound-processes/:param/charges/:param/nfse` | `/api/v1/impound-processes/:processId/charges/:chargeId/nfse` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | gravação sem destinatário achado | fiscal.charge_service_link.saved, fiscal.document.issue_requested, fiscal.service_classification.activated, fiscal.service_classification.municipal_evidence_recorded | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:127` |
| `POST /impound-processes/:param/auction/eligibility` | `/api/v1/impound-processes/:processId/auction/eligibility` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.marked_eligible, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:89` |
| `POST /impound-processes/:param/auction/reclassify-unrecoverable` | `/api/v1/impound-processes/:processId/auction/reclassify-unrecoverable` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.reclassified_unrecoverable, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:153` |
| `POST /impound-processes/:param/auction/edicts` | `/api/v1/impound-processes/:processId/auction/edicts` | auction:manage ou impound:transition | operator, field_technician, auditor | Evento em tempo real (stream); Cadeia de custódia (dossiê do pátio) | auction.edict_registered, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:110` |
| `POST /impound-processes/:param/auction/appraisal` | `/api/v1/impound-processes/:processId/auction/appraisal` | auction:appraise ou impound:transition | operator, field_technician, auditor | gravação sem destinatário achado | auction.appraisal_registered | `frontend/src/modules/patios/auction/auction.service.ts:133` |
| `POST /impound-processes/:param/auction/attempts` | `/api/v1/impound-processes/:processId/auction/attempts` | auction:record_result ou impound:transition | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | auction.attempt_recorded, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:121` |
| `POST /impound-processes/:param/auction/deserted` | `/api/v1/impound-processes/:processId/auction/deserted` | auction:record_result ou auction:reclaim ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.attempt_deserted_after_lot, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:229` |
| `POST /impound-processes/:param/auction/reclassify-scrap` | `/api/v1/impound-processes/:processId/auction/reclassify-scrap` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.reclassified_scrap, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:142` |
| `POST /impound-processes/:param/auction/prep` | `/api/v1/impound-processes/:processId/auction/prep` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.prepared, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:163` |
| `POST /impound-processes/:param/auction/lot` | `/api/v1/impound-processes/:processId/auction/lot` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | auction.lotted, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:173` |
| `POST /impound-processes/:param/auction/sale` | `/api/v1/impound-processes/:processId/auction/sale` | auction:record_result ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | auction.result_differs, auction.sold, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:187` |
| `POST /impound-processes/:param/auction/close` | `/api/v1/impound-processes/:processId/auction/close` | auction:record_result ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | auction.closed, auction.same_person_exception, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:196` |
| `POST /impound-processes/:param/auction/default` | `/api/v1/impound-processes/:processId/auction/default` | auction:record_result ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.defaulted, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:210` |
| `POST /impound-processes/:param/auction/reclaim` | `/api/v1/impound-processes/:processId/auction/reclaim` | auction:reclaim ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.reclaimed, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:219` |
| `POST /impound-processes/:param/auction/relot` | `/api/v1/impound-processes/:processId/auction/relot` | auction:manage ou impound:transition | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | auction.relotted, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:243` |
| `POST /impound-processes/:param/auction/withdraw-settled` | `/api/v1/impound-processes/:processId/auction/withdraw-settled` | auction:reclaim ou impound:transition | operator, field_technician, auditor | Notificação (inbox / agendada); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.withdraw_settled, impound.custody_event.appended | `frontend/src/modules/patios/auction/auction.service.ts:257` |
| `POST /impound-processes/:param/auction/settlement` | `/api/v1/impound-processes/:processId/auction/settlement` | impound:transition | operator, field_technician, auditor | Financeiro / extrato; Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.settlement_distributed, impound.custody_event.appended | `frontend/src/modules/patios/settlement/settlement.service.ts:51` |
| `POST /impound-processes/:param/auction/settlement/claim-balance` | `/api/v1/impound-processes/:processId/auction/settlement/claim-balance` | impound:transition | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | auction.settlement_balance_claimed, impound.custody_event.appended | `frontend/src/modules/patios/settlement/settlement.service.ts:65` |
| `POST /impound-processes/:param/auction/settlement/revert-funset` | `/api/v1/impound-processes/:processId/auction/settlement/revert-funset` | impound:transition | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | auction.settlement_balance_reverted_funset, impound.custody_event.appended | `frontend/src/modules/patios/settlement/settlement.service.ts:77` |
| `PATCH /impound-processes/:param/legal-restrictions/:param` | `/api/v1/impound-processes/:processId/legal-restrictions/:restrictionId` | impound:update | operator, field_technician, auditor | gravação sem destinatário achado | impound.legal_restriction.closed, impound.legal_restriction.updated | `frontend/src/modules/patios/processes/processes.service.ts:1029` |
| `GET /impound-processes/:param/yard-transfer-options` | `/api/v1/impound-processes/:processId/yard-transfer-options` | impound:transition | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/processes/yard-transfers.service.ts:26` |
| `POST /attachments` | `/api/v1/attachments` | nenhuma | — | gravação sem destinatário achado | attachment.uploaded | `frontend/src/modules/attachments/attachments.service.ts:59` |
| `POST /impound-processes/:param/exits` | `/api/v1/impound-processes/:processId/exits` | impound:transition | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | charging.removal.exit_adjustment.created, impound.custody_event.appended, impound.exit_to_other_destination | `frontend/src/modules/patios/processes/yard-transfers.service.ts:42` |
| `POST /impound-processes/:param/exits` | `/api/v1/impound-processes/:processId/exits` | impound:transition | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | charging.removal.exit_adjustment.created, impound.custody_event.appended, impound.exit_to_other_destination | `frontend/src/modules/patios/processes/processes.service.ts:853` |
| `POST /impound-processes/:param/judicial-exit` | `/api/v1/impound-processes/:processId/judicial-exit` | impound:transition ou release:process | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.exit_by_court_order | `frontend/src/modules/patios/processes/processes.service.ts:925` |
| `POST /impound-processes/:param/charges` | `/api/v1/impound-processes/:processId/charges` | charging:create ou screen:impound_charges | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | charging.charge.created, charging.removal_tariff.tie_break, impound.custody_event.appended | `frontend/src/modules/patios/charges/charges.service.ts:60` |
| `GET /impound-processes/:param/service-order-link/options` | `/api/v1/impound-processes/:processId/service-order-link/options` | impound:update | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/processes/service-order-link.service.ts:53` |
| `PUT /impound-processes/:param/service-order-link` | `/api/v1/impound-processes/:processId/service-order-link` | impound:update | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/processes/service-order-link.service.ts:65` |
| `POST /impound-processes/:param/spot/move` | `/api/v1/impound-processes/:processId/spot/move` | impound:allocate | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.spot_moved | `frontend/src/modules/patios/processes/processes.service.ts:577` |
| `POST /impound-processes/:param/spot` | `/api/v1/impound-processes/:processId/spot` | impound:allocate | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.spot_assigned | `frontend/src/modules/patios/processes/processes.service.ts:566` |
| `DELETE /impound-processes/:param/spot` | `/api/v1/impound-processes/:processId/spot` | impound:allocate | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.spot_vacated | `frontend/src/modules/patios/processes/processes.service.ts:571` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /impound-processes/:param/qr-label` | `/api/v1/impound-processes/:processId/qr-label` | impound:read | — | — | — | `frontend/src/modules/patios/processes/qr-label/qr-label.adapter.ts:5` |
| `GET /impound-processes/:param/external-vehicle-lookups` | `/api/v1/impound-processes/:processId/external-vehicle-lookups` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:734` |
| `GET /parties/external-lookups/me` | `/api/v1/parties/external-lookups/me` | parties:external_lookup | field_technician, auditor | — | — | `frontend/src/modules/patios/processes/processes.service.ts:729` |
| `POST /impound-processes/:param/external-vehicle-lookup` | `/api/v1/impound-processes/:processId/external-vehicle-lookup` | parties:external_lookup | field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/processes/processes.service.ts:739` |
| `GET /financial-institutions` | `/api/v1/financial-institutions` | financial_institutions:read | — | — | — | `frontend/src/modules/registry/financial-institutions/financial-institutions.service.ts:6` |
| `PATCH /financial-institutions/:param` | `/api/v1/financial-institutions/:financialInstitutionId` | financial_institutions:manage | field_technician, auditor | Financeiro / extrato | financial_institution.deactivated, financial_institution.updated | `frontend/src/modules/registry/financial-institutions/financial-institutions.service.ts:17` |
| `GET /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:99` |
| `GET /impound-processes/:param/parties/insights` | `/api/v1/impound-processes/:processId/parties/insights` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:104` |
| `POST /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:update | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/processes/processes.service.ts:108` |
| `POST /impound-processes/:param/parties/:param/end` | `/api/v1/impound-processes/:processId/parties/:roleId/end` | impound:update | operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:112` |
| `GET /impound-processes/:param/reception-documents` | `/api/v1/impound-processes/:processId/reception-documents` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:309` |
| `POST /impound-processes/:param/reception-documents/confirm` | `/api/v1/impound-processes/:processId/reception-documents/confirm` | impound:receive | field_technician, auditor | gravação sem destinatário achado | impound.reception_documents_confirmed | `frontend/src/modules/patios/processes/processes.service.ts:318` |
| `POST /impound-processes/:param/reception-pending` | `/api/v1/impound-processes/:processId/reception-pending` | impound:receive | field_technician, auditor | gravação sem destinatário achado | impound.reception_pending | `frontend/src/modules/patios/processes/processes.service.ts:326` |
| `GET /impound-processes/:param/inspection/versions` | `/api/v1/impound-processes/:processId/inspection/versions` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:498` |
| `POST /impound-processes/:param/inspection/versions` | `/api/v1/impound-processes/:processId/inspection/versions` | impound:inspect | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.corrected | `frontend/src/modules/patios/processes/processes.service.ts:549` |
| `PUT /impound-processes/:param/inspection` | `/api/v1/impound-processes/:processId/inspection` | impound:inspect ou impound:record_entry_inspection | operator, field_technician, auditor | gravação sem destinatário achado | impound.inspection.saved | `frontend/src/modules/patios/processes/processes.service.ts:347` |
| `GET /impound-processes/:param/yard-checklist-comparison` | `/api/v1/impound-processes/:processId/yard-checklist-comparison` | impound:read ou checklist_runs:read | — | — | — | `frontend/src/modules/patios/processes/yard-exit-comparison.ts:96` |
| `GET /impound-processes/:param/legacy-photos` | `/api/v1/impound-processes/:processId/legacy-photos` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:151` |
| `POST /impound-processes/:param/received-documents/:param/void` | `/api/v1/impound-processes/:processId/received-documents/:documentId/void` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | impound.received_document.voided | `frontend/src/modules/patios/notifications/notifications.service.ts:216` |
| `POST /impound-processes/:param/received-documents` | `/api/v1/impound-processes/:processId/received-documents` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | impound.received_document.created | `frontend/src/modules/patios/notifications/notifications.service.ts:211` |
| `POST /impound-processes/:param/release/recipient` | `/api/v1/impound-processes/:processId/release/recipient` | release:process | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.recipient_set | `frontend/src/modules/patios/release/release.service.ts:147` |
| `POST /impound-processes/:param/release/transport` | `/api/v1/impound-processes/:processId/release/transport` | release:process | operator, field_technician, auditor | gravação sem destinatário achado | release.transport_set | `frontend/src/modules/patios/release/release.service.ts:173` |
| `POST /impound-processes/:param/release/checks` | `/api/v1/impound-processes/:processId/release/checks` | release:process | operator, field_technician, auditor | gravação sem destinatário achado | release.requirement_checked | `frontend/src/modules/patios/release/release.service.ts:189` |
| `POST /impound-processes/:param/release/approve` | `/api/v1/impound-processes/:processId/release/approve` | release:approve | operator, field_technician, auditor | gravação sem destinatário achado | release.authority_approved | `frontend/src/modules/patios/release/release.service.ts:205` |
| `POST /impound-processes/:param/release/approve/undo` | `/api/v1/impound-processes/:processId/release/approve/undo` | release:approve ou release:revert | operator, field_technician, auditor | Fila de aprovações; Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.internal_approval_undone | `frontend/src/modules/patios/release/release.service.ts:227` |
| `POST /impound-processes/:param/release/consume` | `/api/v1/impound-processes/:processId/release/consume` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | charging.removal.exit_adjustment.created, impound.custody_event.appended, release.consumed | `frontend/src/modules/patios/release/release.service.ts:265` |
| `POST /impound-processes/:param/release/revert` | `/api/v1/impound-processes/:processId/release/revert` | release:revert ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | impound.custody_event.appended, release.authority_revoked | `frontend/src/modules/patios/release/release.service.ts:242` |
| `POST /impound-processes/:param/release/for-repair/start` | `/api/v1/impound-processes/:processId/release/for-repair/start` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.for_repair_setup, release.for_repair_started | `frontend/src/modules/patios/release/release.service.ts:278` |
| `POST /impound-processes/:param/release/for-repair/return` | `/api/v1/impound-processes/:processId/release/for-repair/return` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, release.for_repair_returned | `frontend/src/modules/patios/release/release.service.ts:288` |
| `POST /impound-processes/:param/release/start` | `/api/v1/impound-processes/:processId/release/start` | impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | charging.removal.exit_adjustment.created, impound.custody_event.appended, release.started | `frontend/src/modules/patios/release/release.service.ts:137` |
| `GET /fiscal/documents` | `/api/v1/fiscal/documents` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:64` |
| `GET /impound-processes/:param/charges/:param/nfse/pdf` | `/api/v1/impound-processes/:processId/charges/:chargeId/nfse/pdf` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/fiscal-documents.service.ts:135` |
| `GET /impound-processes/:param/manual-fiscal-documents` | `/api/v1/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:69` |
| `POST /impound-processes/:param/manual-fiscal-documents/:param/files` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | Financeiro / extrato | financial_cash_session.difference_reviewed | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:91` |
| `POST /impound-processes/:param/manual-fiscal-documents` | `/api/v1/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:74` |
| `POST /impound-processes/:param/manual-fiscal-documents/:param/void` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/void` | fiscal_documents:issue ou screen:patios:processo:nfse | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:80` |
| `GET /impound-processes/:param/auction` | `/api/v1/impound-processes/:processId/auction` | impound:read | — | — | — | `frontend/src/modules/patios/auction/auction.service.ts:78` |
| `POST /impound-processes/:param/auction/pickup-authorizations/:param/replace` | `/api/v1/impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace` | auction:pickup ou impound:transition ou auction:pickup_authorization_revoke | operator, field_technician, auditor | Notificação (inbox / agendada) | auction.pickup_authorization.replaced, auction.pickup_authorization_replaced, auction.same_person_exception | `frontend/src/modules/patios/auction/auction.service.ts:326` |
| `POST /impound-processes/:param/auction/pickup-authorization` | `/api/v1/impound-processes/:processId/auction/pickup-authorization` | auction:pickup ou impound:transition | operator, field_technician, auditor | Notificação (inbox / agendada) | auction.pickup_authorized, auction.same_person_exception | `frontend/src/modules/patios/auction/auction.service.ts:312` |
| `POST /impound-processes/:param/auction/pickup` | `/api/v1/impound-processes/:processId/auction/pickup` | auction:pickup ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | auction.pickup, auction.same_person_exception, impound.custody_event.appended, impound.document.auction_release_term.created | `frontend/src/modules/patios/auction/auction.service.ts:340` |
| `POST /impound-processes/:param/auction/pickup` | `/api/v1/impound-processes/:processId/auction/pickup` | auction:pickup ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | auction.pickup, auction.same_person_exception, impound.custody_event.appended, impound.document.auction_release_term.created | `frontend/src/modules/patios/auction/auction.service.ts:341` |
| `GET /impound-processes/:param/auction/settlement` | `/api/v1/impound-processes/:processId/auction/settlement` | impound:read | — | — | — | `frontend/src/modules/patios/settlement/settlement.service.ts:38` |
| `POST /impound-processes/:param/inspection/complete` | `/api/v1/impound-processes/:processId/inspection/complete` | impound:inspect | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.inspection.completed | `frontend/src/modules/patios/processes/processes.service.ts:356` |
| `GET /impound-processes/:param/inspection/suggestion` | `/api/v1/impound-processes/:processId/inspection/suggestion` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:332` |
| `POST /impound-processes/:param/yard-transfers/:param/receive` | `/api/v1/impound-processes/:processId/yard-transfers/:transferId/receive` | impound:transition | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| `POST /impound-processes/:param/yard-transfers/:param/cancel` | `/api/v1/impound-processes/:processId/yard-transfers/:transferId/cancel` | release:approve | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/processes/yard-transfers.service.ts:56` |
| `GET /impound-processes/:param/external-owner-lookups` | `/api/v1/impound-processes/:processId/external-owner-lookups` | parties:external_lookup | field_technician, auditor | — | — | `frontend/src/modules/patios/processes/processes.service.ts:751` |
| `POST /impound-processes/:param/external-owner-lookup` | `/api/v1/impound-processes/:processId/external-owner-lookup` | parties:external_lookup | field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/processes/processes.service.ts:755` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `GET /checklist-runs/:param/overview` | `/api/v1/checklist-runs/:runId/overview` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-overview.ts:86` |
| `GET /mobile/checklist-runs/:param/attachments/:param/download` | `/api/v1/mobile/checklist-runs/:runId/attachments/:attachmentId/download` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-attachments.adapter.ts:62` |
| `GET /legacy-archive/processes/:param/inspections` | `/api/v1/legacy-archive/processes/:processId/inspections` | nenhuma | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:163` |
| `GET /legacy-archive/processes/:param/media` | `/api/v1/legacy-archive/processes/:processId/media` | nenhuma | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:157` |
| `GET /attachments/:param/download` | `/api/v1/attachments/:attachmentId/download` | nenhuma | — | — | — | `frontend/src/modules/attachments/attachments.service.ts:70` |
| `DELETE /attachments/:param` | `/api/v1/attachments/:attachmentId` | nenhuma | — | gravação sem destinatário achado | attachment.deleted | `frontend/src/modules/attachments/attachments.service.ts:82` |
| `GET /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:163` |
| `POST /impound-processes/:param/notifications/:param/dispatches/:param/return` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.returned | `frontend/src/modules/patios/notifications/notifications.service.ts:131` |
| `POST /impound-processes/:param/notifications/:param/dispatches` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.dispatched | `frontend/src/modules/patios/notifications/notifications.service.ts:121` |
| `POST /impound-processes/:param/notifications/:param/dispatches/:param/void` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.dispatch_voided | `frontend/src/modules/patios/notifications/notifications.service.ts:139` |
| `POST /impound-processes/:param/notifications/register-performed` | `/api/v1/impound-processes/:processId/notifications/register-performed` | nenhuma | — | Notificação (inbox / agendada); Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.registered_performed, permission.denied | `frontend/src/modules/patios/notifications/notifications.service.ts:93` |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:173` |
| `GET /impound-processes/:param/release/legacy-billed-period` | `/api/v1/impound-processes/:processId/release/legacy-billed-period` | impound:read | — | — | — | `frontend/src/modules/patios/legacy-billing/legacy-billing.service.ts:308` |
| `GET /impound-processes/:param/settlement-receipts` | `/api/v1/impound-processes/:processId/settlement-receipts` | impound:read ou screen:financial_receipt_detail | — | — | — | `frontend/src/modules/patios/release/release.service.ts:328` |
| `GET /impound-processes/:param/release/carrier-check` | `/api/v1/impound-processes/:processId/release/carrier-check` | release:process | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/release/release.service.ts:158` |
| `POST /auction-events/:param/lots/:param/withdraw` | `/api/v1/auction-events/:eventId/lots/:lotId/withdraw` | auction:manage ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | auction.lot.withdrawn, impound.custody_event.appended, permission.denied | `frontend/src/modules/patios/auction/auction.service.ts:268` |
| `POST /impound-processes/:param/release/revert` | `/api/v1/impound-processes/:processId/release/revert` | release:revert ou impound:transition | operator, field_technician, auditor | Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Financeiro / extrato | impound.custody_event.appended, release.authority_revoked | `frontend/src/modules/patios/release/release.service.ts:253` |
| `GET /yard-cash-sessions` | `/api/v1/yard-cash-sessions` | nenhuma | — | — | — | `frontend/src/modules/patios/release/cash/yard-cash-session.service.ts:13` |
| `GET /impound-processes/:param/settlement-receipt/:param` | `/api/v1/impound-processes/:processId/settlement-receipt/:id` | impound:read ou screen:financial_receipt_detail | — | — | — | `frontend/src/modules/patios/release/release.service.ts:338` |
| `GET /impound-processes/:param/manual-fiscal-documents/:param/files` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:84` |
| `GET /impound-processes/:param/manual-fiscal-documents/:param/files/:param` | `/api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files/:attachmentId` | fiscal_documents:read | operator, field_technician | — | — | `frontend/src/modules/finance/fiscal-documents/manual-notes.service.ts:95` |
| `GET /impound-processes/:param/exit-documents/prints` | `/api/v1/impound-processes/:processId/exit-documents/prints` | impound:read | — | — | — | `frontend/src/modules/patios/processes/exit-documents.service.ts:161` |
| `GET /impound-processes/:param/documents` | `/api/v1/impound-processes/:processId/documents` | impound:read | — | — | — | `frontend/src/modules/patios/processes/exit-documents.service.ts:175` |
| `GET /attachments` | `/api/v1/attachments` | nenhuma | — | — | — | `frontend/src/modules/attachments/attachments.service.ts:30` |
| `POST /impound-processes/:param/presentations/:param/notify` | `/api/v1/impound-processes/:processId/presentations/:presentationId/notify` | presentation:manage | platform_admin, operator, field_technician, auditor | Notificação (inbox / agendada); Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| `POST /impound-processes/:param/notifications/:param/issue` | `/api/v1/impound-processes/:processId/notifications/:notificationId/issue` | impound:notify | operator, field_technician, auditor | Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Notificação (inbox / agendada) | impound.custody_event.appended, impound.notification.issued | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| `POST /impound-processes/:param/notifications/:param/waive` | `/api/v1/impound-processes/:processId/notifications/:notificationId/waive` | impound:notify | operator, field_technician, auditor | Notificação legal do processo (pátio); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.waived | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| `GET /impound-processes/:param/notifications/:param/dispatches` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:111` |
| `PATCH /parties/:param/address` | `/api/v1/parties/:partyId/address` | parties:update_address | manager, operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/notifications/notifications.service.ts:194` |
| `POST /impound-processes/:param/notifications/:param/letter` | `/api/v1/impound-processes/:processId/notifications/:notificationId/letter` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/notifications/notifications.service.ts:155` |
| `POST /impound-processes/:param/notifications/:param/letter` | `/api/v1/impound-processes/:processId/notifications/:notificationId/letter` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/notifications/notifications.service.ts:148` |
| `PATCH /provider-vehicles/:param` | `/api/v1/provider-vehicles/:vehicleId` | provider_vehicles:update | manager, operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/fleet/reboques/reboques.service.ts:68` |

### `/patios/liberacoes`

- Componente: `LiberacoesPage` (`frontend/src/modules/patios/release/pages/LiberacoesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:740`
- Permissão (guard): `impound:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `charging:settle`, `impound:read`, `impound_payments:read`, `platform:tenants:read`, `release:process`, `screen:impound_online_payment`, `screen:impound_settlement`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/release/release-queue-totals.ts:45` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /me` | `/api/v1/me` | nenhuma | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:47` |
| `GET /impound-processes` | `/api/v1/impound-processes` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:173` |
| `GET /impound-payments/held` | `/api/v1/impound-payments/held` | impound_payments:read ou screen:impound_online_payment | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/payments/held-payments.service.ts:12` |
| `GET /impound-processes/:param/charges/settlement-preview` | `/api/v1/impound-processes/:processId/charges/settlement-preview` | charging:settle ou screen:impound_settlement | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/release/release.service.ts:299` |
| `POST /impound-processes/:param/online-payments/:param/apply-held` | `/api/v1/impound-processes/:id/online-payments/:intentId/apply-held` | charging:settle ou screen:impound_settlement | operator, field_technician, auditor | Cadeia de custódia (dossiê do pátio); Financeiro / extrato | impound.custody_event.appended | `frontend/src/modules/patios/payments/held-payments.service.ts:20` |
| `GET /impound-processes/:param/online-payments` | `/api/v1/impound-processes/:processId/online-payments` | impound_payments:read ou screen:impound_online_payment | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/payments/held-payments.service.ts:25` |
| `GET /impound-processes/legacy-billed-periods/queue` | `/api/v1/impound-processes/legacy-billed-periods/queue` | charging:settle ou release:process | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/legacy-billing/legacy-billing.service.ts:264` |
| `GET /impound-processes/:param/release/legacy-billed-period/review` | `/api/v1/impound-processes/:processId/release/legacy-billed-period/review` | charging:settle ou release:process | operator, field_technician, auditor | — | — | `frontend/src/modules/patios/legacy-billing/legacy-billing.service.ts:286` |
| `POST /impound-processes/:param/release/legacy-billed-period` | `/api/v1/impound-processes/:processId/release/legacy-billed-period` | charging:settle ou release:process | operator, field_technician, auditor | Financeiro / extrato; Cadeia de custódia (dossiê do pátio) | (nome dinâmico) | `frontend/src/modules/patios/legacy-billing/legacy-billing.service.ts:294` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/caixa`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:748`
- Permissão (guard): `charging:settle`
- Perfis que entram: platform_admin, tenant_admin, manager

Nenhuma requisição ao backend alcançada a partir do componente.

### `/patios/outros-destinos`

- Componente: `ExitQueueRouteGuard` (`frontend/src/App.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:760`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/patios/ordens-judiciais`

- Componente: `ExitQueueRouteGuard` (`frontend/src/App.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:771`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/patios/pedidos`

- Componente: `PedidosAutoridadePage` (`frontend/src/modules/patios/requests/pages/PedidosAutoridadePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:782`
- Permissão (guard): `authority_removals:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, auditor
- Permissões consultadas no código da tela: `authority_removals:receive`, `work_orders:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /authority-removals` | `/api/v1/authority-removals` | authority_removals:read | platform_admin | — | — | `frontend/src/modules/patios/requests/requests.service.ts:17` |
| `GET /authority-removals/:param` | `/api/v1/authority-removals/:callId` | authority_removals:read | platform_admin | — | — | `frontend/src/modules/patios/requests/requests.service.ts:21` |
| `GET /authority-removals/:param/options` | `/api/v1/authority-removals/:callId/options` | authority_removals:receive | platform_admin, auditor | — | — | `frontend/src/modules/patios/requests/requests.service.ts:25` |
| `PATCH /authority-removals/:param/triage` | `/api/v1/authority-removals/:callId/triage` | authority_removals:receive | platform_admin, auditor | Linha do tempo da OS | authority_removal.triaged | `frontend/src/modules/patios/requests/requests.service.ts:29` |
| `POST /authority-removals/:param/receive` | `/api/v1/authority-removals/:callId/receive` | authority_removals:receive | platform_admin, auditor | Linha do tempo da OS | authority_removal.received | `frontend/src/modules/patios/requests/requests.service.ts:35` |
| `GET /authority-removals/:param/photos` | `/api/v1/authority-removals/:callId/photos` | authority_removals:receive | platform_admin, auditor | — | — | `frontend/src/modules/patios/requests/requests.service.ts:55` |
| `GET /authority-removals/:param/photos/:param` | `/api/v1/authority-removals/:callId/photos/:photoRef` | authority_removals:receive | platform_admin, auditor | — | — | `frontend/src/modules/patios/requests/requests.service.ts:61` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /authority-removals/:param/merge` | `/api/v1/authority-removals/:callId/merge` | authority_removals:receive | platform_admin, auditor | Linha do tempo da OS | authority_removal.merged | `frontend/src/modules/patios/requests/requests.service.ts:49` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/notificacoes`

- Componente: `NotificacoesPage` (`frontend/src/modules/patios/notifications/pages/NotificacoesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:790`
- Permissão (guard): `impound:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `authority_credentials:manage`, `authority_units:read`, `branches:read`, `impound:notify`, `impound:read`, `impound:update`, `parties:update_address`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /letter-cadastros/authority-seals` | `/api/v1/letter-cadastros/authority-seals` | nenhuma | — | — | — | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:44` |
| `GET /letter-cadastros/signatories` | `/api/v1/letter-cadastros/signatories` | nenhuma | — | — | — | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:68` |
| `PATCH /letter-cadastros/authority-seals/:param` | `/api/v1/letter-cadastros/authority-seals/:id` | nenhuma | — | gravação sem destinatário achado | official_authority_seal.updated, permission.denied | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:97` |
| `PATCH /letter-cadastros/authority-seals` | **não existe** | — | — | — | — | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:97` |
| `POST /letter-cadastros/authority-seals/:param` | **não existe** | — | — | — | — | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:97` |
| `POST /letter-cadastros/authority-seals` | `/api/v1/letter-cadastros/authority-seals` | nenhuma | — | gravação sem destinatário achado | official_authority_seal.created, permission.denied | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:97` |
| `PATCH /letter-cadastros/authority-seals/:param` | `/api/v1/letter-cadastros/authority-seals/:id` | nenhuma | — | gravação sem destinatário achado | official_authority_seal.updated, permission.denied | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:110` |
| `GET /impound-notifications/to-notify` | `/api/v1/impound-notifications/to-notify` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:32` |
| `GET /impound-notifications` | `/api/v1/impound-notifications` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:36` |
| `GET /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:163` |
| `POST /impound-processes/:param/notifications/:param/dispatches/:param/return` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.returned | `frontend/src/modules/patios/notifications/notifications.service.ts:131` |
| `POST /impound-processes/:param/notifications/:param/dispatches` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.dispatched | `frontend/src/modules/patios/notifications/notifications.service.ts:121` |
| `POST /impound-processes/:param/notifications/:param/dispatches/:param/void` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void` | impound:notify | operator, field_technician, auditor | Notificação (inbox / agendada); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.dispatch_voided | `frontend/src/modules/patios/notifications/notifications.service.ts:139` |
| `POST /attachments` | `/api/v1/attachments` | nenhuma | — | gravação sem destinatário achado | attachment.uploaded | `frontend/src/modules/attachments/attachments.service.ts:59` |
| `POST /impound-processes/:param/presentations/:param/notify` | `/api/v1/impound-processes/:processId/presentations/:presentationId/notify` | presentation:manage | platform_admin, operator, field_technician, auditor | Notificação (inbox / agendada); Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| `POST /impound-processes/:param/notifications/:param/issue` | `/api/v1/impound-processes/:processId/notifications/:notificationId/issue` | impound:notify | operator, field_technician, auditor | Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Notificação (inbox / agendada) | impound.custody_event.appended, impound.notification.issued | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| `POST /impound-processes/:param/notifications/:param/waive` | `/api/v1/impound-processes/:processId/notifications/:notificationId/waive` | impound:notify | operator, field_technician, auditor | Notificação legal do processo (pátio); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.waived | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| `POST /impound-processes/:param/notifications/register-performed` | `/api/v1/impound-processes/:processId/notifications/register-performed` | nenhuma | — | Notificação (inbox / agendada); Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.registered_performed, permission.denied | `frontend/src/modules/patios/notifications/notifications.service.ts:93` |
| `GET /impound-processes/:param/notifications/:param/dispatches` | `/api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:111` |
| `PATCH /parties/:param/address` | `/api/v1/parties/:partyId/address` | parties:update_address | manager, operator, field_technician, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/notifications/notifications.service.ts:194` |
| `GET /impound-processes/:param` | `/api/v1/impound-processes/:processId` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:232` |
| `POST /impound-processes/:param/notifications/:param/letter` | `/api/v1/impound-processes/:processId/notifications/:notificationId/letter` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/notifications/notifications.service.ts:155` |
| `POST /impound-processes/:param/notifications/:param/letter` | `/api/v1/impound-processes/:processId/notifications/:notificationId/letter` | impound:notify | operator, field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/patios/notifications/notifications.service.ts:148` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/apresentacoes`

- Componente: `ApresentacoesPage` (`frontend/src/modules/patios/presentations/pages/ApresentacoesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:798`
- Permissão (guard): `presentation:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator
- Permissões consultadas no código da tela: `impound:read`, `presentation:manage`, `presentation:void`, `release:process`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /impound-presentations` | `/api/v1/impound-presentations` | presentation:read | platform_admin | — | — | `frontend/src/modules/patios/presentations/presentations.service.ts:7` |
| `POST /impound-processes/:param/presentations/:param/complete` | `/api/v1/impound-processes/:processId/presentations/:presentationId/complete` | presentation:manage | platform_admin, operator | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.presentation.completed | `frontend/src/modules/patios/presentations/presentations.service.ts:15` |
| `PATCH /impound-processes/:param/presentations/:param` | `/api/v1/impound-processes/:processId/presentations/:presentationId` | presentation:manage | platform_admin, operator | Notificação legal do processo (pátio); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.presentation.corrected | `frontend/src/modules/patios/presentations/presentations.service.ts:25` |
| `GET /impound-processes/:param/presentations/:param/history` | `/api/v1/impound-processes/:processId/presentations/:presentationId/history` | presentation:read | platform_admin | — | — | `frontend/src/modules/patios/presentations/presentations.service.ts:42` |
| `POST /impound-processes/:param/presentations/:param/void` | `/api/v1/impound-processes/:processId/presentations/:presentationId/void` | presentation:void | platform_admin, operator | Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.presentation.voided | `frontend/src/modules/patios/presentations/presentations.service.ts:38` |
| `GET /impound-processes/:param/documents` | `/api/v1/impound-processes/:processId/documents` | impound:read | — | — | — | `frontend/src/modules/patios/presentations/presentations.service.ts:60` |
| `POST /impound-processes/:param/documents/REPAIR_PRESENTATION_TERM/issue-and-print` | `/api/v1/impound-processes/:processId/documents/:documentType/issue-and-print` | nenhuma | — | Financeiro / extrato | financial_cash_session.difference_reviewed, impound.document.commitment_term.access, impound.document.printed, permission.denied | `frontend/src/modules/patios/presentations/presentations.service.ts:67` |
| `GET /impound-processes/:param/inspection/photos/history` | `/api/v1/impound-processes/:processId/inspection/photos/history` | impound:read | — | — | — | `frontend/src/modules/patios/presentations/presentations.service.ts:49` |
| `POST /attachments` | `/api/v1/attachments` | nenhuma | — | gravação sem destinatário achado | attachment.uploaded | `frontend/src/modules/attachments/attachments.service.ts:59` |
| `GET /impound-processes/:param/parties` | `/api/v1/impound-processes/:processId/parties` | impound:read | — | — | — | `frontend/src/modules/patios/notifications/notifications.service.ts:163` |
| `POST /impound-processes/:param/presentations/:param/notify` | `/api/v1/impound-processes/:processId/presentations/:presentationId/notify` | presentation:manage | platform_admin, operator | Notificação (inbox / agendada); Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended | `frontend/src/modules/patios/notifications/notifications.service.ts:83` |
| `POST /impound-processes/:param/notifications/:param/issue` | `/api/v1/impound-processes/:processId/notifications/:notificationId/issue` | impound:notify | operator | Notificação legal do processo (pátio); Outbox (integração assíncrona); Cadeia de custódia (dossiê do pátio); Notificação (inbox / agendada) | impound.custody_event.appended, impound.notification.issued | `frontend/src/modules/patios/notifications/notifications.service.ts:76` |
| `POST /impound-processes/:param/notifications/:param/waive` | `/api/v1/impound-processes/:processId/notifications/:notificationId/waive` | impound:notify | operator | Notificação legal do processo (pátio); Cadeia de custódia (dossiê do pátio) | impound.custody_event.appended, impound.notification.waived | `frontend/src/modules/patios/notifications/notifications.service.ts:198` |
| `GET /impound-processes/:param` | `/api/v1/impound-processes/:processId` | impound:read | — | — | — | `frontend/src/modules/patios/processes/processes.service.ts:232` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/leiloes`

- Componente: `LeiloesRouteGuard` (`frontend/src/App.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:806`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `impound:read`, `screen:patios.auctions`

Nenhuma requisição ao backend alcançada a partir do componente.

### `/patios/perfis`

- Componente: `PerfisPage` (`frontend/src/modules/patios/profiles/pages/PerfisPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:814`
- Permissão (guard): `jurisdiction:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `jurisdiction:create`, `jurisdiction:read`, `jurisdiction:update`, `screen:billing_catalog`, `service_catalog:create`, `service_catalog:read`, `tariffs:create`, `tariffs:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /jurisdiction-profiles/:param` | `/api/v1/jurisdiction-profiles/:profileId` | jurisdiction:read | — | — | — | `frontend/src/modules/patios/profiles/profiles.service.ts:79` |
| `GET /jurisdiction-profiles` | `/api/v1/jurisdiction-profiles` | jurisdiction:read | — | — | — | `frontend/src/modules/patios/profiles/profiles.service.ts:65` |
| `GET /me` | `/api/v1/me` | nenhuma | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:47` |
| `GET /jurisdiction-defaults` | `/api/v1/jurisdiction-defaults` | jurisdiction:read | — | — | — | `frontend/src/modules/patios/profiles/profiles.service.ts:98` |
| `PATCH /jurisdiction-profiles/:param` | `/api/v1/jurisdiction-profiles/:profileId` | jurisdiction:update | operator, field_technician, auditor | gravação sem destinatário achado | jurisdiction_profile.deactivated, jurisdiction_profile.updated | `frontend/src/modules/patios/profiles/profiles.service.ts:89` |
| `POST /jurisdiction-profiles` | `/api/v1/jurisdiction-profiles` | jurisdiction:create | operator, field_technician, auditor | gravação sem destinatário achado | jurisdiction_profile.created | `frontend/src/modules/patios/profiles/profiles.service.ts:84` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /jurisdiction-defaults` | `/api/v1/jurisdiction-defaults` | jurisdiction:read | — | — | — | `frontend/src/modules/patios/profiles/profiles.service.ts:108` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/tarifas`

- Componente: `TabelasValoresPage` (`frontend/src/modules/registry/price-tables/pages/TabelasValoresPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:822`
- Permissão (guard): `price_tables:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `price_tables:create`, `price_tables:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `PATCH /price-tables/:param` | `/api/v1/price-tables/:priceTableId` | price_tables:update | operator, field_technician, auditor | gravação sem destinatário achado | price_table.deactivated, price_table.updated | `frontend/src/modules/registry/price-tables/price-tables.service.ts:53` |
| `GET /price-tables` | `/api/v1/price-tables` | price_tables:read | — | — | — | `frontend/src/modules/registry/price-tables/price-tables.service.ts:25` |
| `POST /price-tables` | `/api/v1/price-tables` | price_tables:create | operator, field_technician, auditor | gravação sem destinatário achado | price_table.created | `frontend/src/modules/registry/price-tables/price-tables.service.ts:44` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/patios/painel`

- Componente: `PainelPatiosPage` (`frontend/src/modules/patios/dashboard/pages/PainelPatiosPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:832`
- Permissão (guard): `impound:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `impound:read`, `reports:export`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /patios/dashboard/summary` | `/api/v1/patios/dashboard/summary` | impound:read ou impound:read_dashboard | — | — | — | `frontend/src/modules/patios/dashboard/usePatiosStatistics.ts:307` |
| `GET /patios/dashboard/summary` | `/api/v1/patios/dashboard/summary` | impound:read ou impound:read_dashboard | — | — | — | `frontend/src/modules/patios/dashboard/dashboard.service.ts:12` |
| `GET /patios/dashboard/summary` | `/api/v1/patios/dashboard/summary` | impound:read ou impound:read_dashboard | — | — | — | `frontend/src/modules/patios/dashboard/usePatiosStatistics.ts:297` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/fleet/fuel`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:840`
- Permissão (guard): `fuel_logs:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/fleet/maintenance`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:850`
- Permissão (guard): `maintenance_orders:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/fleet/purchase-orders`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:860`
- Permissão (guard): `purchase_orders:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/fleet/fines`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:870`
- Permissão (guard): `fines:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/fleet/insurance`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:880`
- Permissão (guard): `insurance_policies:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/fleet/damages`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:890`
- Permissão (guard): `damages:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/fleet/statement`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:900`
- Permissão (guard): `professional_statements:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/fleet/statement/:operatorProfileId`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:910`
- Permissão (guard): `professional_statements:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/inventory`

- Componente: `EstoquePage` (`frontend/src/modules/inventory/pages/EstoquePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:920`
- Permissão (guard): `inventory_items:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, auditor
- Permissões consultadas no código da tela: `cycle_counts:create`, `cycle_counts:read`, `inventory_items:create`, `inventory_items:update`, `stock_movements:create`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /inventory-items/consumption-ranking` | `/api/v1/inventory-items/consumption-ranking` | inventory_items:read | — | — | — | `frontend/src/modules/inventory/inventory.service.ts:106` |
| `PATCH /inventory-items/:param` | `/api/v1/inventory-items/:itemId` | inventory_items:update | operator, finance, auditor | Estoque | inventory_item.deactivated, inventory_item.updated | `frontend/src/modules/inventory/inventory.service.ts:79` |
| `POST /inventory-items/abc-recalculate` | `/api/v1/inventory-items/abc-recalculate` | inventory_items:update | operator, finance, auditor | Estoque | inventory_item.abc_recalculated | `frontend/src/modules/inventory/inventory.service.ts:90` |
| `GET /inventory-items` | `/api/v1/inventory-items` | inventory_items:read | — | — | — | `frontend/src/modules/inventory/inventory.service.ts:46` |
| `GET /stock-movements` | `/api/v1/stock-movements` | stock_movements:read | — | — | — | `frontend/src/modules/inventory/inventory.service.ts:147` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | inventory | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `GET /vehicles` | `/api/v1/vehicles` | vehicles:read ou screen:registry.vehicles | finance, inventory | — | — | `frontend/src/modules/registry/vehicles/vehicles.service.ts:22` |
| `POST /inventory-items` | `/api/v1/inventory-items` | inventory_items:create | operator, finance, auditor | Estoque | inventory_item.created | `frontend/src/modules/inventory/inventory.service.ts:68` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:162` |
| `GET /cycle-counts` | `/api/v1/cycle-counts` | cycle_counts:read | — | — | — | `frontend/src/modules/inventory/cycle-counts.service.ts:31` |
| `POST /cycle-counts` | `/api/v1/cycle-counts` | cycle_counts:create | finance, auditor | Estoque | cycle_count.opened | `frontend/src/modules/inventory/cycle-counts.service.ts:53` |
| `GET /cycle-counts/:param` | `/api/v1/cycle-counts/:cycleCountId` | cycle_counts:read | — | — | — | `frontend/src/modules/inventory/cycle-counts.service.ts:47` |
| `PATCH /cycle-counts/:param/entries/:param` | `/api/v1/cycle-counts/:cycleCountId/entries/:entryId` | cycle_counts:create | finance, auditor | Estoque | cycle_count.entry_counted | `frontend/src/modules/inventory/cycle-counts.service.ts:68` |
| `POST /cycle-counts/:param/close` | `/api/v1/cycle-counts/:cycleCountId/close` | cycle_counts:create | finance, auditor | Estoque | cycle_count.closed | `frontend/src/modules/inventory/cycle-counts.service.ts:78` |
| `POST /cycle-counts/:param/cancel` | `/api/v1/cycle-counts/:cycleCountId/cancel` | cycle_counts:create | finance, auditor | Estoque | cycle_count.cancelled | `frontend/src/modules/inventory/cycle-counts.service.ts:88` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:178` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:194` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:212` |
| `POST /stock-movements/:param/reverse` | `/api/v1/stock-movements/:movementId/reverse` | stock_movements:create | finance, auditor | Estoque | stock_movement.reversed | `frontend/src/modules/inventory/inventory.service.ts:237` |
| `GET /inventory-items/:param/custody-summary` | `/api/v1/inventory-items/:itemId/custody-summary` | inventory_items:read | — | — | — | `frontend/src/modules/inventory/inventory.service.ts:172` |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | finance, inventory | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/inventory/:id`

- Componente: `EstoqueDetailPage` (`frontend/src/modules/inventory/pages/EstoqueDetailPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:929`
- Permissão (guard): `inventory_items:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, auditor
- Permissões consultadas no código da tela: `inventory_items:update`, `stock_movements:create`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /inventory-items/:param` | `/api/v1/inventory-items/:itemId` | inventory_items:read | — | — | — | `frontend/src/modules/inventory/inventory.service.ts:63` |
| `GET /stock-movements` | `/api/v1/stock-movements` | stock_movements:read | — | — | — | `frontend/src/modules/inventory/inventory.service.ts:147` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | inventory | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `GET /vehicles` | `/api/v1/vehicles` | vehicles:read ou screen:registry.vehicles | finance, inventory | — | — | `frontend/src/modules/registry/vehicles/vehicles.service.ts:22` |
| `PATCH /inventory-items/:param` | `/api/v1/inventory-items/:itemId` | inventory_items:update | operator, finance, auditor | Estoque | inventory_item.deactivated, inventory_item.updated | `frontend/src/modules/inventory/inventory.service.ts:79` |
| `POST /inventory-items` | `/api/v1/inventory-items` | inventory_items:create | operator, finance, auditor | Estoque | inventory_item.created | `frontend/src/modules/inventory/inventory.service.ts:68` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:162` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:178` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:194` |
| `POST /stock-movements` | `/api/v1/stock-movements` | stock_movements:create | finance, auditor | Estoque | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `frontend/src/modules/inventory/inventory.service.ts:212` |
| `POST /stock-movements/:param/reverse` | `/api/v1/stock-movements/:movementId/reverse` | stock_movements:create | finance, auditor | Estoque | stock_movement.reversed | `frontend/src/modules/inventory/inventory.service.ts:237` |
| `GET /inventory-items/:param/custody-summary` | `/api/v1/inventory-items/:itemId/custody-summary` | inventory_items:read | — | — | — | `frontend/src/modules/inventory/inventory.service.ts:172` |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | finance, inventory | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/users`

- Componente: `UsersPage` (`frontend/src/modules/users/pages/UsersPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:939`
- Permissão (guard): `users.read` ou `users:read`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor, support
- Permissões consultadas no código da tela: `audit.read`, `audit:read`, `late_entry:grant`, `roles.manage`, `sessions:read`, `tow_drivers:read`, `users.manage`, `users:grant_organization_view`, `work_orders:create`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /me` | `/api/v1/me` | nenhuma | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:47` |
| `GET /users/:param` | `/api/v1/users/:userId` | users.read | — | — | — | `frontend/src/modules/users/users.service.ts:221` |
| `PATCH /users/:param` | `/api/v1/users/:userId` | users.manage | manager, auditor, support | gravação sem destinatário achado | user.updated | `frontend/src/modules/users/users.service.ts:227` |
| `GET /users` | `/api/v1/users` | users.read | — | — | — | `frontend/src/modules/users/users.service.ts:121` |
| `GET /navigation/menu` | `/api/v1/navigation/menu` | nenhuma | — | — | — | `frontend/src/modules/navigation/navigation.service.ts:12` |
| `GET /sessions/access-history` | `/api/v1/sessions/access-history` | audit.read | — | — | — | `frontend/src/modules/sessions/sessions.service.ts:32` |
| `GET /sessions` | `/api/v1/sessions` | sessions:read | manager, support | — | — | `frontend/src/modules/sessions/sessions.service.ts:17` |
| `GET /roles` | `/api/v1/roles` | roles.manage | manager, auditor, support | — | — | `frontend/src/modules/users/users.service.ts:353` |
| `GET /users/personal-data-status` | `/api/v1/users/:userId` | users.read | — | — | — | `frontend/src/modules/users/users.service.ts:383` |
| `GET /users/:param/access-scope` | `/api/v1/users/:userId/access-scope` | users.manage | manager, auditor, support | — | — | `frontend/src/modules/users/users.service.ts:254` |
| `PUT /users/:param/access-scope` | `/api/v1/users/:userId/access-scope` | users.manage | manager, auditor, support | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/users/users.service.ts:264` |
| `POST /users` | `/api/v1/users` | users.manage | manager, auditor, support | gravação sem destinatário achado | auth.email.delivery_failed, auth.invitation.issued, user.created | `frontend/src/modules/users/users.service.ts:152` |
| `POST /users/access-grants` | `/api/v1/users/access-grants` | users.manage | manager, auditor, support | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/users/users.service.ts:171` |
| `POST /auth/users/:param/invite` | `/api/v1/auth/users/:userId/invite` | users.manage | manager, auditor, support | gravação sem destinatário achado | auth.email.delivery_failed, auth.invitation.issued | `frontend/src/modules/users/users.service.ts:203` |
| `PATCH /users/:param/personal-data` | `/api/v1/users/me/personal-data` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_duplicate_cpf, account.personal_data_updated | `frontend/src/modules/users/users.service.ts:387` |
| `GET /users/:param/screen-access` | `/api/v1/users/:userId/screen-access` | nenhuma | — | — | — | `frontend/src/modules/users/users.service.ts:90` |
| `DELETE /users/:param/permission-grants/:param` | `/api/v1/users/:userId/permission-grants/:grantId` | nenhuma | — | gravação sem destinatário achado | permission.denied | `frontend/src/modules/users/users.service.ts:101` |
| `POST /users/:param/permission-grants` | `/api/v1/users/:userId/permission-grants` | nenhuma | — | gravação sem destinatário achado | permission.denied, user_permission_grant.upserted | `frontend/src/modules/users/users.service.ts:95` |
| `POST /users/:param/permission-grants` | `/api/v1/users/:userId/permission-grants` | nenhuma | — | gravação sem destinatário achado | permission.denied, user_permission_grant.upserted | `frontend/src/modules/users/users.service.ts:61` |
| `DELETE /users/:param/permission-grants/:param` | `/api/v1/users/:userId/permission-grants/:grantId` | nenhuma | — | gravação sem destinatário achado | permission.denied | `frontend/src/modules/users/users.service.ts:70` |
| `POST /users/:param/permission-grants` | `/api/v1/users/:userId/permission-grants` | nenhuma | — | gravação sem destinatário achado | permission.denied, user_permission_grant.upserted | `frontend/src/modules/users/users.service.ts:81` |
| `DELETE /users/:param/permission-grants/:param` | `/api/v1/users/:userId/permission-grants/:grantId` | nenhuma | — | gravação sem destinatário achado | permission.denied | `frontend/src/modules/users/users.service.ts:83` |
| `POST /impound-late-entry-grants` | `/api/v1/impound-late-entry-grants` | late_entry:grant | auditor, support | gravação sem destinatário achado | impound.late_entry_granted | `frontend/src/modules/users/users.service.ts:109` |
| `POST /tow-drivers/from-user` | `/api/v1/tow-drivers/from-user` | tow_drivers:create | manager, auditor, support | gravação sem destinatário achado | tow_driver.linked_from_user | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:68` |
| `PUT /users/:param/organization-view` | `/api/v1/users/:userId/organization-view` | users:grant_organization_view | platform_admin, auditor, support | gravação sem destinatário achado | user.updated | `frontend/src/modules/users/users.service.ts:237` |
| `DELETE /users/:param/organization-view` | `/api/v1/users/:userId/organization-view` | users:grant_organization_view | platform_admin, auditor, support | gravação sem destinatário achado | user.updated | `frontend/src/modules/users/users.service.ts:237` |
| `GET /users/:param/permission-grants` | `/api/v1/users/:userId/permission-grants` | nenhuma | — | — | — | `frontend/src/modules/users/users.service.ts:34` |
| `GET /suppliers` | `/api/v1/suppliers` | suppliers:read | support | — | — | `frontend/src/modules/registry/suppliers/suppliers.service.ts:34` |
| `GET /yards` | `/api/v1/yards` | yard:read | support | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /provider-vehicles` | `/api/v1/provider-vehicles` | provider_vehicles:read | manager, auditor, support | — | — | `frontend/src/modules/fleet/reboques/reboques.service.ts:46` |
| `POST /auth/users/:param/reset-password` | `/api/v1/auth/users/:userId/reset-password` | users.manage | manager, auditor, support | Acesso de usuários (usuários, papéis, sessões) | user.password_reset, user.password_reset_by_group_patio | `frontend/src/modules/users/users.service.ts:192` |
| `POST /auth/users/:param/reset-second-factor` | `/api/v1/auth/users/:userId/reset-second-factor` | users.manage | manager, auditor, support | Acesso de usuários (usuários, papéis, sessões) | user.second_factor_reset, user.second_factor_reset_by_group_patio | `frontend/src/modules/users/users.service.ts:210` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/controle/usuarios/perfis`

- Componente: `AccessProfilesPage` (`frontend/src/modules/users/pages/AccessProfilesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:947`
- Permissão (guard): `roles.manage`
- Perfis que entram: platform_admin, tenant_admin
- Permissões consultadas no código da tela: `roles.manage`, `users.manage`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /roles` | `/api/v1/roles` | roles.manage | — | — | — | `frontend/src/modules/users/users.service.ts:353` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/audit`

- Componente: `AuditTenantPage` (`frontend/src/modules/audit/pages/AuditTenantPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:955`
- Permissão (guard): `audit:read` ou `audit.read` ou `audit:view`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor, support
- Permissões consultadas no código da tela: `audit.read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /audit-events` | `/api/v1/audit-events` | audit.read | — | — | — | `frontend/src/modules/audit/audit-events.service.ts:21` |
| `GET /audit-events` | `/api/v1/audit-events` | audit.read | — | — | — | `frontend/src/modules/audit/financial-adjustments.ts:67` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/controle/usuarios/logs`

- Componente: `AuditTenantPage` (`frontend/src/modules/audit/pages/AuditTenantPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:965`
- Permissão (guard): `audit:read` ou `audit.read` ou `audit:view`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor, support
- Permissões consultadas no código da tela: `audit.read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /audit-events` | `/api/v1/audit-events` | audit.read | — | — | — | `frontend/src/modules/audit/audit-events.service.ts:21` |
| `GET /audit-events` | `/api/v1/audit-events` | audit.read | — | — | — | `frontend/src/modules/audit/financial-adjustments.ts:67` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/controle/usuarios/acessos`

- Componente: `AcessosPage` (`frontend/src/modules/sessions/pages/AcessosPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:973`
- Permissão (guard): `audit:read` ou `audit.read` ou `audit:view`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor, support

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /sessions/access-history` | `/api/v1/sessions/access-history` | audit.read | — | — | — | `frontend/src/modules/sessions/sessions.service.ts:32` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/controle/usuarios/sessoes`

- Componente: `SessoesPage` (`frontend/src/modules/sessions/pages/SessoesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:981`
- Permissão (guard): `sessions:read`
- Perfis que entram: platform_admin, tenant_admin, auditor
- Permissões consultadas no código da tela: `sessions:revoke`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /sessions/:param/revoke` | `/api/v1/sessions/:id/revoke` | sessions:revoke | auditor | Acesso de usuários (usuários, papéis, sessões) | auth.session.revoked | `frontend/src/modules/sessions/sessions.service.ts:45` |
| `GET /sessions` | `/api/v1/sessions` | sessions:read | — | — | — | `frontend/src/modules/sessions/sessions.service.ts:17` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/telemetria/quilometragem`

- Componente: `QuilometragemPage` (`frontend/src/modules/telemetry/pages/QuilometragemPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:992`
- Permissão (guard): `telemetry:read`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | — | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `GET /telemetry/km` | `/api/v1/telemetry/km` | telemetry:read | — | — | — | `frontend/src/modules/telemetry/telemetry.service.ts:53` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/telemetria/acessos`

- Componente: `AcessosTelemetriaPage` (`frontend/src/modules/telemetry/pages/AcessosTelemetriaPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1000`
- Permissão (guard): `telemetry:read`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | — | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `GET /telemetry/access` | `/api/v1/telemetry/access` | telemetry:read | — | — | — | `frontend/src/modules/telemetry/telemetry.service.ts:64` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/telemetria/recusas`

- Componente: `RecusasPage` (`frontend/src/modules/telemetry/pages/RecusasPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1008`
- Permissão (guard): `telemetry:read`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | — | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `GET /telemetry/refusals` | `/api/v1/telemetry/refusals` | telemetry:read | — | — | — | `frontend/src/modules/telemetry/telemetry.service.ts:75` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/telemetria/dispositivos`

- Componente: `DispositivosPage` (`frontend/src/modules/telemetry/pages/DispositivosPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1016`
- Permissão (guard): `telemetry:read`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /telemetry/devices` | `/api/v1/telemetry/devices` | telemetry:read | — | — | — | `frontend/src/modules/telemetry/telemetry.service.ts:86` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/telemetria/rastreamento`

- Componente: `RastreamentoPage` (`frontend/src/modules/telemetry/pages/RastreamentoPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1027`
- Permissão (guard): `telemetry:read`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | — | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `GET /telemetry/track` | `/api/v1/telemetry/track` | telemetry:read | — | — | — | `frontend/src/modules/telemetry/telemetry.service.ts:101` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/field-operators`

- Componente: `FieldOperatorsPage` (`frontend/src/modules/dispatch/pages/FieldOperatorsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1035`
- Permissão (guard): `field_dispatch:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `field_dispatch:read`, `field_location:read`, `insurance_policies:read`, `maintenance_orders:read`, `work_orders:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /field-locations/latest` | `/api/v1/field-locations/latest` | field_location:read | field_technician | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:47` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:134` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | — | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:163` |
| `GET /maintenance-orders` | `/api/v1/maintenance-orders` | maintenance_orders:read ou screen:fleet.maintenance | — | — | — | `frontend/src/modules/fleet/maintenance/maintenance-orders.service.ts:36` |
| `GET /insurance-policies` | `/api/v1/insurance-policies` | insurance_policies:read ou screen:fleet.insurance | field_technician | — | — | `frontend/src/modules/fleet/insurance/insurance.service.ts:22` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/dispatch/console`

- Componente: `DispatchConsolePage` (`frontend/src/modules/dispatch/pages/DispatchConsolePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1043`
- Permissão (guard): `field_dispatch:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `authority_removals:read`, `authority_removals:receive`, `field_dispatch:create`, `work_orders:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /dashboard/summary` | `/api/v1/dashboard/summary` | dashboard:read | — | — | — | `frontend/src/modules/dispatch/dispatch-console.service.ts:80` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/dispatch/dispatch-console.service.ts:90` |
| `GET /field-locations/latest` | `/api/v1/field-locations/latest` | field_location:read | field_technician | — | — | `frontend/src/modules/dispatch/dispatch-console.service.ts:101` |
| `GET /authority-removals` | `/api/v1/authority-removals` | authority_removals:read | platform_admin, field_technician | — | — | `frontend/src/modules/patios/requests/requests.service.ts:17` |
| `GET /authority-removals/preferences` | `/api/v1/authority-removals/preferences` | authority_removals:read | platform_admin, field_technician | — | — | `frontend/src/modules/patios/requests/requests.service.ts:67` |
| `PUT /authority-removals/preferences` | `/api/v1/authority-removals/preferences` | authority_removals:read | platform_admin, field_technician | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/patios/requests/requests.service.ts:72` |
| `GET /authority-removals/:param` | `/api/v1/authority-removals/:callId` | authority_removals:read | platform_admin, field_technician | — | — | `frontend/src/modules/patios/requests/requests.service.ts:21` |
| `GET /authority-removals/:param/options` | `/api/v1/authority-removals/:callId/options` | authority_removals:receive | platform_admin, field_technician, auditor | — | — | `frontend/src/modules/patios/requests/requests.service.ts:25` |
| `PATCH /authority-removals/:param/triage` | `/api/v1/authority-removals/:callId/triage` | authority_removals:receive | platform_admin, field_technician, auditor | Linha do tempo da OS | authority_removal.triaged | `frontend/src/modules/patios/requests/requests.service.ts:29` |
| `POST /authority-removals/:param/receive` | `/api/v1/authority-removals/:callId/receive` | authority_removals:receive | platform_admin, field_technician, auditor | Linha do tempo da OS | authority_removal.received | `frontend/src/modules/patios/requests/requests.service.ts:35` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | — | — | — | `frontend/src/modules/operations/dispatches/dispatches.service.ts:50` |
| `GET /authority-removals/:param/photos` | `/api/v1/authority-removals/:callId/photos` | authority_removals:receive | platform_admin, field_technician, auditor | — | — | `frontend/src/modules/patios/requests/requests.service.ts:55` |
| `GET /authority-removals/:param/photos/:param` | `/api/v1/authority-removals/:callId/photos/:photoRef` | authority_removals:receive | platform_admin, field_technician, auditor | — | — | `frontend/src/modules/patios/requests/requests.service.ts:61` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /authority-removals/:param/merge` | `/api/v1/authority-removals/:callId/merge` | authority_removals:receive | platform_admin, field_technician, auditor | Linha do tempo da OS | authority_removal.merged | `frontend/src/modules/patios/requests/requests.service.ts:49` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/finance`

- Componente: `FinanceiroPage` (`frontend/src/modules/finance/pages/FinanceiroPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1051`
- Permissão (guard): `financial_entries:read` ou `financial_accounts:read` ou `finance:read` ou `financial_titles:read` ou `financial_receivables:read` ou `financial_payables:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor
- Permissões consultadas no código da tela: `cheques:create`, `cheques:read`, `cheques:unlink_title`, `cheques:update`, `customers:read`, `expense_policy:read`, `expense_report:approve_finance`, `expense_report:create`, `expense_report:read`, `expense_report:read_own`, `financial_accounts:create`, `financial_accounts:read`, `financial_accounts:update`, `financial_categories:read`, `financial_entries:create`, `financial_entries:read`, `financial_entries:reverse`, `financial_entries:update`, `financial_payables:create`, `financial_payables:read`, `financial_payables:update`, `financial_receivables:read`, `financial_receivables:update`, `financial_titles:create`, `financial_titles:delete`, `financial_titles:read`, `financial_titles:update`, `impound:read`, `reports:money:read`, `reports:read`, `screen:finance.dashboard`, `screen:finance.statement`, `suppliers:create`, `suppliers:read`, `suppliers:workshop`, `yard:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /financial-accounts/:param/balance` | `/api/v1/financial-accounts/:financialAccountId/balance` | financial_entries:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:42` |
| `GET /expense-policies` | `/api/v1/expense-policies` | expense_policy:read | — | — | — | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:43` |
| `GET /expense-reports` | `/api/v1/expense-reports` | expense_report:read ou expense_report:read_own | — | — | — | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:43` |
| `GET /expense-categories` | `/api/v1/expense-categories` | expense_policy:read ou expense_report:read ou expense_report:read_own ou expense_report:create | — | — | — | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:52` |
| `PATCH /expense-policies/:param` | `/api/v1/expense-policies/:policyId` | nenhuma | — | Financeiro / extrato | expense_policy.created, expense_policy.versioned | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:88` |
| `PATCH /expense-policies` | **não existe** | — | — | — | — | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:88` |
| `POST /expense-policies/:param` | **não existe** | — | — | — | — | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:88` |
| `POST /expense-policies` | `/api/v1/expense-policies` | nenhuma | — | Financeiro / extrato | expense_policy.created, expense_policy.versioned | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:88` |
| `POST /expense-reports` | `/api/v1/expense-reports` | expense_report:create | finance, auditor | Financeiro / extrato | expense_report.created | `frontend/src/modules/finance/expenses/ExpenseManagementModal.tsx:95` |
| `GET /financial-yard-stamps/pending` | `/api/v1/financial-yard-stamps/pending` | financial_titles:update ou financial_entries:update | manager, auditor | — | — | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:72` |
| `GET /financial-yard-stamps/pending` | `/api/v1/financial-yard-stamps/pending` | financial_titles:update ou financial_entries:update | manager, auditor | — | — | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:99` |
| `GET /financial-yard-stamps/batches` | `/api/v1/financial-yard-stamps/batches` | financial_titles:update ou financial_entries:update | manager, auditor | — | — | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:223` |
| `GET /financial-titles/:param` | `/api/v1/financial-titles/:financialTitleId` | tenant | platform_admin, tenant_admin, manager, finance, auditor | — | — | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:299` |
| `GET /financial-entries/:param` | `/api/v1/financial-entries/:financialEntryId` | financial_entries:read | — | — | — | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:299` |
| `GET /financial-yard-stamps/batches/:param` | `/api/v1/financial-yard-stamps/batches/:batchId` | financial_titles:update ou financial_entries:update | manager, auditor | — | — | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:245` |
| `POST /financial-yard-stamps/batches` | `/api/v1/financial-yard-stamps/batches` | financial_titles:update ou financial_entries:update | manager, auditor | Financeiro / extrato | financial_yard_stamp.draft_created | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:149` |
| `POST /financial-yard-stamps/batches/:param/exclude` | `/api/v1/financial-yard-stamps/batches/:batchId/exclude` | financial_titles:update ou financial_entries:update | manager, auditor | Financeiro / extrato | **nenhum** | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:164` |
| `POST /financial-yard-stamps/batches/:param/apply` | `/api/v1/financial-yard-stamps/batches/:batchId/apply` | financial_titles:update ou financial_entries:update | manager, auditor | Financeiro / extrato | financial_yard_stamp.applied | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:208` |
| `POST /financial-yard-stamps/batches/:param/undo` | `/api/v1/financial-yard-stamps/batches/:batchId/undo` | financial_titles:update ou financial_entries:update | manager, auditor | Financeiro / extrato | financial_yard_stamp.undone | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:213` |
| `POST /financial-yard-stamps/batches` | `/api/v1/financial-yard-stamps/batches` | financial_titles:update ou financial_entries:update | manager, auditor | Financeiro / extrato | financial_yard_stamp.draft_created | `frontend/src/modules/finance/yard-stamps/yard-stamps.service.ts:160` |
| `GET /financial-accounts` | `/api/v1/financial-accounts` | financial_accounts:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:22` |
| `GET /financial-accounts/:param` | `/api/v1/financial-accounts/:financialAccountId` | financial_accounts:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:31` |
| `GET /financial-settlements` | `/api/v1/financial-settlements` | financial_entries:read | — | — | — | `frontend/src/modules/finance/settlements/settlements.service.ts:89` |
| `GET /financial-accounts` | `/api/v1/financial-accounts` | financial_accounts:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:60` |
| `GET /financial-summary` | `/api/v1/financial-summary` | financial_entries:read | — | — | — | `frontend/src/modules/finance/dashboard/financial-summary.service.ts:15` |
| `POST /financial-accounts` | `/api/v1/financial-accounts` | financial_accounts:create | manager, auditor | Financeiro / extrato | financial_account.created | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:49` |
| `PATCH /financial-accounts/:param` | `/api/v1/financial-accounts/:financialAccountId` | financial_accounts:update | manager, auditor | Financeiro / extrato | financial_account.updated | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:73` |
| `GET /financial-accounts/:param/statement` | `/api/v1/financial-accounts/:financialAccountId/statement` | financial_entries:read | — | — | — | `frontend/src/modules/finance/accounts/account-statement.service.ts:73` |
| `GET /legacy-archive/records` | `/api/v1/legacy-archive/records` | nenhuma | — | — | — | `frontend/src/modules/finance/financial-archive/financial-archive.service.ts:33` |
| `GET /legacy-archive/summary` | `/api/v1/legacy-archive/summary` | nenhuma | — | — | — | `frontend/src/modules/finance/financial-archive/financial-archive.service.ts:17` |
| `GET /reports/cash-flow-projection` | `/api/v1/reports/cash-flow-projection` | reports:read ou reports:money:read | — | — | — | `frontend/src/modules/finance/projected-cash-flow/projected-cash-flow.service.ts:60` |
| `GET /reports/scopes` | `/api/v1/reports/scopes` | reports:read ou reports:yard_removals | — | — | — | `frontend/src/modules/finance/projected-cash-flow/projected-cash-flow.service.ts:98` |
| `GET /financial-titles` | `/api/v1/financial-titles` | tenant | platform_admin, tenant_admin, manager, finance, auditor | — | — | `frontend/src/modules/finance/titles/financial-titles.service.ts:35` |
| `GET /financial-titles/:param` | `/api/v1/financial-titles/:financialTitleId` | tenant | platform_admin, tenant_admin, manager, finance, auditor | — | — | `frontend/src/modules/finance/titles/financial-titles.service.ts:54` |
| `GET /financial-categories` | `/api/v1/financial-categories` | financial_categories:read | auditor | — | — | `frontend/src/modules/finance/classifications/financial-categories.service.ts:25` |
| `GET /financial-entries/reconciliation-policy` | `/api/v1/financial-entries/reconciliation-policy` | financial_entries:read | — | — | — | `frontend/src/modules/finance/entries/financial-entries.service.ts:120` |
| `GET /financial-entries/aggregate` | `/api/v1/financial-entries/aggregate` | financial_entries:read | — | — | — | `frontend/src/modules/finance/entries/financial-entries.service.ts:132` |
| `POST /financial-titles/:param/pay` | `/api/v1/financial-titles/:financialTitleId/pay` | financial_entries:create | manager, auditor | Financeiro / extrato | financial_entry.title_settled | `frontend/src/modules/finance/titles/financial-titles.service.ts:89` |
| `GET /cheques` | `/api/v1/cheques` | cheques:read | — | — | — | `frontend/src/modules/finance/entries/financial-entries.service.ts:140` |
| `POST /cheques/:param/unlink-title` | `/api/v1/cheques/:chequeId/unlink-title` | cheques:unlink_title | manager, finance, auditor | Financeiro / extrato | (nome dinâmico) | `frontend/src/modules/finance/entries/financial-entries.service.ts:146` |
| `POST /cheques/:param/cancel` | `/api/v1/cheques/:chequeId/cancel` | cheques:update | manager, auditor | Financeiro / extrato | cheque.cancelled | `frontend/src/modules/finance/entries/financial-entries.service.ts:158` |
| `PATCH /financial-entries/:param/reconcile` | `/api/v1/financial-entries/:financialEntryId/reconcile` | financial_entries:update | manager, auditor | Financeiro / extrato | (nome dinâmico) | `frontend/src/modules/finance/entries/financial-entries.service.ts:110` |
| `GET /financial-entries/:param` | `/api/v1/financial-entries/:financialEntryId` | financial_entries:read | — | — | — | `frontend/src/modules/finance/entries/financial-entries.service.ts:75` |
| `POST /financial-entries` | `/api/v1/financial-entries` | financial_entries:create | manager, auditor | Financeiro / extrato | financial_entry.created | `frontend/src/modules/finance/entries/financial-entries.service.ts:65` |
| `POST /financial-entries/:param/reverse` | `/api/v1/financial-entries/:financialEntryId/reverse` | financial_entries:reverse | platform_admin, manager, auditor | Financeiro / extrato | financial_entry.reversed | `frontend/src/modules/finance/entries/financial-entries.service.ts:167` |
| `DELETE /financial-entries/:param` | `/api/v1/financial-entries/:financialEntryId` | financial_entries:update | manager, auditor | Financeiro / extrato | financial_entry.deleted | `frontend/src/modules/finance/entries/financial-entries.service.ts:178` |
| `PATCH /financial-titles/:param` | `/api/v1/financial-titles/:financialTitleId` | tenant | platform_admin, tenant_admin, manager, finance, auditor | Financeiro / extrato | supplier.access_scopes_reconciled | `frontend/src/modules/finance/titles/financial-titles.service.ts:132` |
| `DELETE /financial-titles/:param` | `/api/v1/financial-titles/:financialTitleId` | tenant | platform_admin, tenant_admin, manager, finance, auditor | Financeiro / extrato | (nome dinâmico) | `frontend/src/modules/finance/titles/financial-titles.service.ts:141` |
| `GET /yard-cash-sessions` | `/api/v1/yard-cash-sessions` | nenhuma | — | — | — | `frontend/src/modules/patios/release/cash/yard-cash-session.service.ts:13` |
| `GET /financial-titles/:param/history` | `/api/v1/financial-titles/:financialTitleId/history` | tenant | platform_admin, tenant_admin, manager, finance, auditor | — | — | `frontend/src/modules/finance/titles/financial-titles.service.ts:61` |
| `GET /financial-categories/suggestion` | `/api/v1/financial-categories/suggestion` | financial_categories:read | auditor | — | — | `frontend/src/modules/finance/titles/financial-titles.service.ts:102` |
| `POST /financial-titles/:param/classification` | `/api/v1/financial-titles/:financialTitleId/classification` | tenant | platform_admin, tenant_admin, manager, finance, auditor | Financeiro / extrato | **nenhum** | `frontend/src/modules/finance/titles/financial-titles.service.ts:95` |
| `POST /financial-title-settlement-batches` | `/api/v1/financial-title-settlement-batches` | financial_entries:create | manager, auditor | Financeiro / extrato | financial_settlement_batch.created | `frontend/src/modules/finance/settlement-batch/settlement-batch.service.ts:49` |
| `GET /financial-titles/next-document` | `/api/v1/financial-titles/next-document` | tenant | platform_admin, tenant_admin, manager, finance, auditor | — | — | `frontend/src/modules/finance/titles/financial-titles.service.ts:81` |
| `POST /financial-titles` | `/api/v1/financial-titles` | tenant | platform_admin, tenant_admin, manager, finance, auditor | Financeiro / extrato | supplier.access_scopes_reconciled | `frontend/src/modules/finance/titles/financial-titles.service.ts:67` |
| `POST /financial-titles/installments` | `/api/v1/financial-titles/installments` | tenant | platform_admin, tenant_admin, manager, finance, auditor | Financeiro / extrato | supplier.access_scopes_reconciled | `frontend/src/modules/finance/titles/financial-titles.service.ts:75` |
| `POST /financial-titles/installments/preview` | `/api/v1/financial-titles/installments/preview` | tenant | platform_admin, tenant_admin, manager, finance, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/finance/titles/financial-titles.service.ts:71` |
| `GET /me` | `/api/v1/me` | nenhuma | — | — | — | `frontend/src/modules/fleet/guincheiros/guincheiros.service.ts:47` |
| `GET /cheques/:param` | `/api/v1/cheques/:chequeId` | cheques:read | — | — | — | `frontend/src/modules/finance/cheques/cheques.service.ts:44` |
| `GET /impound-processes/:param` | `/api/v1/impound-processes/:processId` | impound:read | finance | — | — | `frontend/src/modules/patios/processes/processes.service.ts:232` |
| `GET /financial-accounts/:param` | `/api/v1/financial-accounts/:financialAccountId` | financial_accounts:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:67` |
| `DELETE /financial-accounts/:param` | `/api/v1/financial-accounts/:financialAccountId` | financial_accounts:update | manager, auditor | Financeiro / extrato | financial_account.deleted | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:80` |
| `GET /reports/cash-flow-projection/items` | `/api/v1/reports/cash-flow-projection/items` | reports:read ou reports:money:read | — | — | — | `frontend/src/modules/finance/projected-cash-flow/projected-cash-flow.service.ts:80` |
| `GET /cost-centers` | `/api/v1/cost-centers` | cost_centers:read | auditor | — | — | `frontend/src/modules/registry/financial-classifications/financial-classifications.service.ts:30` |
| `GET /financial-categories` | `/api/v1/financial-categories` | financial_categories:read | auditor | — | — | `frontend/src/modules/registry/financial-classifications/financial-classifications.service.ts:30` |
| `GET /financial-entries` | `/api/v1/financial-entries` | financial_entries:read | — | — | — | `frontend/src/modules/finance/entries/financial-entries.service.ts:55` |
| `GET /yards` | `/api/v1/yards` | yard:read | finance | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `PATCH /suppliers/:param` | `/api/v1/suppliers/:supplierId` | suppliers:update | finance, auditor | gravação sem destinatário achado | supplier.access_scopes_reconciled, supplier.deactivated, supplier.updated | `frontend/src/modules/registry/suppliers/suppliers.service.ts:53` |
| `POST /suppliers` | `/api/v1/suppliers` | suppliers:create | finance, auditor | gravação sem destinatário achado | supplier.access_scopes_reconciled, supplier.created | `frontend/src/modules/registry/suppliers/suppliers.service.ts:44` |
| `GET /customers` | `/api/v1/customers` | customers:read | — | — | — | `frontend/src/modules/registry/customers/customers.service.ts:22` |
| `GET /cheques` | `/api/v1/cheques` | cheques:read | — | — | — | `frontend/src/modules/finance/cheques/cheques.service.ts:30` |
| `GET /branches` | `/api/v1/branches` | branches:read | finance | — | — | `frontend/src/modules/registry/branches/branches.service.ts:22` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `GET /suppliers` | `/api/v1/suppliers` | suppliers:read | finance | — | — | `frontend/src/modules/registry/suppliers/suppliers.service.ts:34` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/group`

- Componente: `GroupPanelPage` (`frontend/src/modules/group-panel/pages/GroupPanelPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1061`
- Permissão (guard): `financial_entries:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor
- Permissões consultadas no código da tela: `logistics:dispatch`, `notifications:read`, `tenant:manage`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /group-panel/summary` | `/api/v1/group-panel/summary` | nenhuma | — | — | — | `frontend/src/modules/group-panel/group-panel.service.ts:34` |
| `GET /group-panel/scope` | `/api/v1/group-panel/scope` | nenhuma | — | — | — | `frontend/src/modules/group-panel/group-panel.service.ts:19` |
| `POST /auth/active-tenant` | `/api/v1/auth/active-tenant` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.login.second_factor_required, auth.session.created | `frontend/src/modules/context/repository.ts:84` |
| `GET /me/tenants` | `/api/v1/me/tenants` | nenhuma | — | — | — | `frontend/src/modules/context/repository.ts:60` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/finance/charges`

Redireciona para `/finance?aba=rec` — `frontend/src/App.tsx:1071`

### `/finance/invoices`

Redireciona para `/finance/documentos-fiscais` — `frontend/src/App.tsx:1077`

### `/finance/documentos-fiscais`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1078`
- Permissão (guard): `fiscal_documents:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/finance/payments`

Redireciona para `/finance?aba=pag` — `frontend/src/App.tsx:1088`

### `/finance/cheques`

- Componente: `ChequesPage` (`frontend/src/modules/finance/cheques/ChequesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1094`
- Permissão (guard): `cheques:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor
- Permissões consultadas no código da tela: `cheques:create`, `cheques:read`, `cheques:update`, `financial_accounts:read`, `financial_entries:create`, `financial_titles:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /financial-titles/:param` | `/api/v1/financial-titles/:financialTitleId` | tenant | platform_admin, tenant_admin, manager, finance, auditor | — | — | `frontend/src/modules/finance/titles/financial-titles.service.ts:54` |
| `GET /cheques` | `/api/v1/cheques` | cheques:read | — | — | — | `frontend/src/modules/finance/cheques/cheques.service.ts:30` |
| `GET /financial-summary` | `/api/v1/financial-summary` | financial_entries:read | — | — | — | `frontend/src/modules/finance/dashboard/financial-summary.service.ts:15` |
| `GET /financial-accounts` | `/api/v1/financial-accounts` | financial_accounts:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:22` |
| `GET /financial-accounts/:param/balance` | `/api/v1/financial-accounts/:financialAccountId/balance` | financial_entries:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:42` |
| `GET /financial-accounts/:param` | `/api/v1/financial-accounts/:financialAccountId` | financial_accounts:read | — | — | — | `frontend/src/modules/finance/accounts/financial-accounts.service.ts:31` |
| `POST /cheques/:param/deposit` | `/api/v1/cheques/:chequeId/deposit` | cheques:update | manager, auditor | Financeiro / extrato | cheque.deposited | `frontend/src/modules/finance/cheques/cheques.service.ts:64` |
| `POST /cheques/:param/clear` | `/api/v1/cheques/:chequeId/clear` | cheques:update ou financial_entries:create | manager, auditor | Financeiro / extrato | cheque.cleared | `frontend/src/modules/finance/cheques/cheques.service.ts:77` |
| `POST /cheques/:param/bounce` | `/api/v1/cheques/:chequeId/bounce` | cheques:update | manager, auditor | Financeiro / extrato | cheque.bounced | `frontend/src/modules/finance/cheques/cheques.service.ts:86` |
| `POST /cheques/:param/cancel` | `/api/v1/cheques/:chequeId/cancel` | cheques:update | manager, auditor | Financeiro / extrato | cheque.cancelled | `frontend/src/modules/finance/cheques/cheques.service.ts:69` |
| `DELETE /cheques/:param` | `/api/v1/cheques/:chequeId` | cheques:update | manager, auditor | Financeiro / extrato | cheque.deleted | `frontend/src/modules/finance/cheques/cheques.service.ts:59` |
| `POST /cheques` | `/api/v1/cheques` | cheques:create | manager, auditor | Financeiro / extrato | cheque.registered | `frontend/src/modules/finance/cheques/cheques.service.ts:49` |
| `PATCH /cheques/:param` | `/api/v1/cheques/:chequeId` | cheques:update | manager, auditor | Financeiro / extrato | cheque.updated | `frontend/src/modules/finance/cheques/cheques.service.ts:54` |
| `GET /cheques/:param` | `/api/v1/cheques/:chequeId` | cheques:read | — | — | — | `frontend/src/modules/finance/cheques/cheques.service.ts:44` |
| `GET /financial-titles` | `/api/v1/financial-titles` | tenant | platform_admin, tenant_admin, manager, finance, auditor | — | — | `frontend/src/modules/finance/titles/financial-titles.service.ts:35` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/finance/fechamento`

- Componente: `FinancialPeriodRoute` (`frontend/src/App.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1103`
- Permissão (guard): `financial_period:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor
- Permissões consultadas no código da tela: `screen:finance.period_closes`

Nenhuma requisição ao backend alcançada a partir do componente.

### `/finance/repasses`

- Componente: `PermissionGuard` (`frontend/src/guards/PermissionGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1112`
- Permissão (guard): `payouts:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor

Nenhuma requisição ao backend alcançada a partir do componente.

### `/finance/commissions`

- Componente: `RemuneracoesPage` (`frontend/src/modules/finance/commissions/pages/RemuneracoesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1123`
- Permissão (guard): `commissions:read` ou `commissions:read_own`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor
- Permissões consultadas no código da tela: `commissions:manage_policy`, `commissions:read`, `commissions:read_own`, `commissions:settle`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /users/options` | `/api/v1/users/options` | users.read | operator, finance, field_technician | — | — | `frontend/src/modules/registry/teams/teams.service.ts:83` |
| `GET /operator-profiles` | `/api/v1/operator-profiles` | operator_profiles:read | finance | — | — | `frontend/src/modules/registry/operator-profiles/operator-profiles.service.ts:25` |
| `GET /commissions/statements/my-summary` | `/api/v1/commissions/statements/my-summary` | commissions:read_own | manager, finance, auditor | — | — | `frontend/src/modules/finance/commissions/commissions.service.ts:51` |
| `GET /commissions/statements/summary` | `/api/v1/commissions/statements/summary` | commissions:read | operator, field_technician | — | — | `frontend/src/modules/finance/commissions/commissions.service.ts:51` |
| `GET /commissions/calculations/mine` | `/api/v1/commissions/calculations/mine` | commissions:read_own | manager, finance, auditor | — | — | `frontend/src/modules/finance/commissions/commissions.service.ts:91` |
| `GET /commissions/calculations` | `/api/v1/commissions/calculations` | commissions:read | operator, field_technician | — | — | `frontend/src/modules/finance/commissions/commissions.service.ts:91` |
| `GET /commissions/calculations/mine` | `/api/v1/commissions/calculations/mine` | commissions:read_own | manager, finance, auditor | — | — | `frontend/src/modules/finance/commissions/commissions.service.ts:73` |
| `GET /commissions/calculations` | `/api/v1/commissions/calculations` | commissions:read | operator, field_technician | — | — | `frontend/src/modules/finance/commissions/commissions.service.ts:73` |
| `POST /commissions/settlements` | `/api/v1/commissions/settlements` | commissions:settle | manager, operator, field_technician, auditor | Financeiro / extrato | commission.settled | `frontend/src/modules/finance/commissions/commissions.service.ts:114` |
| `POST /commissions/policies` | `/api/v1/commissions/policies` | commissions:manage_policy | operator, finance, field_technician, auditor | Financeiro / extrato | commission.policy_created | `frontend/src/modules/finance/commissions/commissions.service.ts:161` |
| `GET /yards` | `/api/v1/yards` | yard:read | finance | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/operations/checklists`

- Componente: `ChecklistsPage` (`frontend/src/modules/checklists/pages/ChecklistsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1132`
- Permissão (guard): `checklist_runs:read` ou `checklist_runs:create` ou `tenant_checklists:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `checklist_runs:create`, `checklist_runs:read`, `tenant_checklists:create`, `tenant_checklists:publish`, `tenant_checklists:read`, `tenant_checklists:update`, `work_orders:read`, `yard:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /checklist-runs/:param/overview` | `/api/v1/checklist-runs/:runId/overview` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-overview.ts:86` |
| `GET /checklist-runs/overview` | `/api/v1/checklist-runs/overview` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-overview.ts:80` |
| `GET /tenant/checklists/:param` | `/api/v1/tenant/checklists/:checklistId` | tenant_checklists:read | operator | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:30` |
| `GET /tenant/checklist-components` | `/api/v1/tenant/checklist-components` | tenant_checklists:read | operator | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:22` |
| `PATCH /tenant/checklists/:param` | `/api/v1/tenant/checklists/:checklistId` | tenant_checklists:update | manager, operator, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist.adapter.ts:52` |
| `POST /tenant/checklists/:param/publish` | `/api/v1/tenant/checklists/:checklistId/publish` | tenant_checklists:publish | manager, operator, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist.adapter.ts:66` |
| `GET /tenant/checklists/applicability` | `/api/v1/tenant/checklists/applicability` | tenant_checklists:read | operator | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:74` |
| `GET /yards` | `/api/v1/yards` | yard:read | finance, inventory, support | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /tenant/checklists` | `/api/v1/tenant/checklists` | tenant_checklists:read | operator | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:18` |
| `POST /tenant/checklists` | `/api/v1/tenant/checklists` | tenant_checklists:create | manager, operator, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist.adapter.ts:40` |
| `POST /tenant/checklists/applicability` | `/api/v1/tenant/checklists/applicability` | tenant_checklists:create | manager, operator, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/checklists/checklist.adapter.ts:84` |
| `PATCH /tenant/checklists/applicability/:param` | `/api/v1/tenant/checklists/applicability/:ruleId` | tenant_checklists:update | manager, operator, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/checklists/checklist.adapter.ts:96` |
| `GET /mobile/checklists/available` | `/api/v1/mobile/checklists/available` | checklist_runs:read ou checklist_runs:create | — | — | — | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:101` |
| `GET /mobile/checklist-runs/:param/attachments/:param/download` | `/api/v1/mobile/checklist-runs/:runId/attachments/:attachmentId/download` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-attachments.adapter.ts:62` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/operations/checklists/montagem/:checklistId`

- Componente: `ChecklistsPage` (`frontend/src/modules/checklists/pages/ChecklistsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1140`
- Permissão (guard): `tenant_checklists:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `checklist_runs:create`, `checklist_runs:read`, `tenant_checklists:create`, `tenant_checklists:publish`, `tenant_checklists:read`, `tenant_checklists:update`, `work_orders:read`, `yard:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /checklist-runs/:param/overview` | `/api/v1/checklist-runs/:runId/overview` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-overview.ts:86` |
| `GET /checklist-runs/overview` | `/api/v1/checklist-runs/overview` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-overview.ts:80` |
| `GET /tenant/checklists/:param` | `/api/v1/tenant/checklists/:checklistId` | tenant_checklists:read | — | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:30` |
| `GET /tenant/checklist-components` | `/api/v1/tenant/checklist-components` | tenant_checklists:read | — | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:22` |
| `PATCH /tenant/checklists/:param` | `/api/v1/tenant/checklists/:checklistId` | tenant_checklists:update | manager, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist.adapter.ts:52` |
| `POST /tenant/checklists/:param/publish` | `/api/v1/tenant/checklists/:checklistId/publish` | tenant_checklists:publish | manager, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist.adapter.ts:66` |
| `GET /tenant/checklists/applicability` | `/api/v1/tenant/checklists/applicability` | tenant_checklists:read | — | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:74` |
| `GET /yards` | `/api/v1/yards` | yard:read | finance, inventory, support | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `GET /tenant/checklists` | `/api/v1/tenant/checklists` | tenant_checklists:read | — | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:18` |
| `POST /tenant/checklists` | `/api/v1/tenant/checklists` | tenant_checklists:create | manager, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist.adapter.ts:40` |
| `POST /tenant/checklists/applicability` | `/api/v1/tenant/checklists/applicability` | tenant_checklists:create | manager, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/checklists/checklist.adapter.ts:84` |
| `PATCH /tenant/checklists/applicability/:param` | `/api/v1/tenant/checklists/applicability/:ruleId` | tenant_checklists:update | manager, finance, inventory, field_technician, auditor, support | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/checklists/checklist.adapter.ts:96` |
| `GET /mobile/checklists/available` | `/api/v1/mobile/checklists/available` | checklist_runs:read ou checklist_runs:create | — | — | — | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:101` |
| `GET /mobile/checklist-runs/:param/attachments/:param/download` | `/api/v1/mobile/checklist-runs/:runId/attachments/:attachmentId/download` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-attachments.adapter.ts:62` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/operations/checklists/:checklistId/run`

- Componente: `GovernedMenuRouteGuard` (`frontend/src/guards/GovernedMenuRouteGuard.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1148`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/operations/checklists/vistoria/:runId`

- Componente: `ChecklistRuntimePage` (`frontend/src/modules/checklists/pages/ChecklistRuntimePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1159`
- Permissão (guard): `checklist_runs:create` ou `checklist_runs:execute_collection_exception` ou `checklist_runs:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `checklist_runs:create`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /mobile/checklist-runs/:param/comparison` | `/api/v1/mobile/checklist-runs/:runId/comparison` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:194` |
| `GET /mobile/checklists/:param/render` | `/api/v1/mobile/checklists/:checklistId/render` | checklist_runs:read ou checklist_runs:create | — | — | — | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:107` |
| `POST /mobile/checklist-runs` | `/api/v1/mobile/checklist-runs` | checklist_runs:create ou checklist_runs:execute_collection_exception | finance, inventory, field_technician, auditor, support | Evento em tempo real (stream) | checklist_run.collection_justification_recorded | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:117` |
| `PATCH /mobile/checklist-runs/:param` | `/api/v1/mobile/checklist-runs/:runId` | checklist_runs:update ou checklist_runs:execute_collection_exception | finance, inventory, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:137` |
| `POST /mobile/checklist-runs/:param/complete` | `/api/v1/mobile/checklist-runs/:runId/complete` | checklist_runs:complete ou checklist_runs:execute_collection_exception | finance, inventory, auditor, support | Evento em tempo real (stream) | (nome dinâmico) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:145` |
| `POST /mobile/checklist-runs/:param/markers` | `/api/v1/mobile/checklist-runs/:runId/markers` | checklist_runs:update ou checklist_runs:execute_collection_exception | finance, inventory, auditor, support | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:159` |
| `POST /mobile/checklist-runs/:param/divergence` | `/api/v1/mobile/checklist-runs/:runId/divergence` | checklist_runs:update ou checklist_runs:execute_collection_exception | finance, inventory, auditor, support | Evento em tempo real (stream) | (nome dinâmico) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:171` |
| `POST /mobile/checklist-runs/:param/acknowledgement` | `/api/v1/mobile/checklist-runs/:runId/acknowledgement` | checklist_runs:acknowledge ou checklist_runs:execute_collection_exception | operator, finance, inventory, auditor, support | Evento em tempo real (stream) | (nome dinâmico) | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:183` |
| `POST /mobile/checklist-runs/:param/collection-justification` | `/api/v1/mobile/checklist-runs/:runId/collection-justification` | checklist_runs:update ou checklist_runs:execute_collection_exception | finance, inventory, auditor, support | gravação sem destinatário achado | checklist_run.collection_justification_recorded | `frontend/src/modules/checklists/checklist-runtime.adapter.ts:125` |
| `GET /mobile/checklist-runs/:param/attachments/:param/download` | `/api/v1/mobile/checklist-runs/:runId/attachments/:attachmentId/download` | checklist_runs:read | — | — | — | `frontend/src/modules/checklists/checklist-attachments.adapter.ts:62` |
| `POST /mobile/checklist-runs/:param/attachments` | `/api/v1/mobile/checklist-runs/:runId/attachments` | checklist_runs:update ou checklist_runs:execute_collection_exception | finance, inventory, auditor, support | Evento em tempo real (stream) | (nome dinâmico) | `frontend/src/modules/checklists/checklist-attachments.adapter.ts:40` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/operations/map`

- Componente: `OperationsMapPage` (`frontend/src/modules/operations/map/pages/OperationsMapPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1167`
- Permissão (guard): `field_location:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, auditor
- Permissões consultadas no código da tela: `field_dispatch:create`, `field_dispatch:read`, `field_location:read`, `insurance_policies:read`, `maintenance_orders:read`, `work_orders:read`, `work_orders:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /work-orders/:param/geocode` | `/api/v1/work-orders/:workOrderId/geocode` | work_orders:update | auditor | gravação sem destinatário achado | work_order.geocoded | `frontend/src/modules/work-orders/work-orders.service.ts:333` |
| `POST /operations/map/routes` | `/api/v1/operations/map/routes` | field_location:read ou work_orders:read | — | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/operations/map/operations-map-routes.service.ts:48` |
| `GET /operations/technician-performance` | `/api/v1/operations/technician-performance` | field_dispatch:create | auditor | — | — | `frontend/src/modules/operations/map/technician-performance.service.ts:92` |
| `POST /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:create | auditor | Evento em tempo real (stream); Notificação (inbox / agendada); Despacho (app do técnico + console de despacho); Linha do tempo da OS | field_dispatch.created | `frontend/src/modules/operations/dispatches/dispatches.service.ts:100` |
| `GET /field-locations/latest` | `/api/v1/field-locations/latest` | field_location:read | — | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:47` |
| `GET /operations/field-events/stream` | `/api/v1/operations/field-events/stream` | field_location:read | — | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:225` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:134` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | — | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:163` |
| `GET /maintenance-orders` | `/api/v1/maintenance-orders` | maintenance_orders:read ou screen:fleet.maintenance | — | — | — | `frontend/src/modules/fleet/maintenance/maintenance-orders.service.ts:36` |
| `GET /insurance-policies` | `/api/v1/insurance-policies` | insurance_policies:read ou screen:fleet.insurance | — | — | — | `frontend/src/modules/fleet/insurance/insurance.service.ts:22` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/operations/dispatches`

- Componente: `OperationsDispatchesPage` (`frontend/src/modules/operations/dispatches/pages/OperationsDispatchesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1175`
- Permissão (guard): `field_dispatch:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, field_technician, auditor
- Permissões consultadas no código da tela: `authority_removals:read`, `field_dispatch:cancel`, `field_dispatch:create`, `field_dispatch:read`, `field_dispatch:reassign`, `field_dispatch:update`, `field_location:read`, `work_orders:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /operations/dispatches/:param` | `/api/v1/operations/dispatches/:dispatchId` | field_dispatch:read | — | — | — | `frontend/src/modules/operations/dispatches/dispatches.service.ts:83` |
| `POST /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:create | field_technician, auditor | Evento em tempo real (stream); Notificação (inbox / agendada); Despacho (app do técnico + console de despacho); Linha do tempo da OS | field_dispatch.created | `frontend/src/modules/operations/dispatches/dispatches.service.ts:100` |
| `GET /field-locations/latest` | `/api/v1/field-locations/latest` | field_location:read | field_technician | — | — | `frontend/src/modules/operations/dispatches/components/DispatchTrackingPanel.tsx:74` |
| `PATCH /operations/dispatches/:param/status` | `/api/v1/operations/dispatches/:dispatchId/status` | field_dispatch:update ou field_dispatch:cancel | auditor | Evento em tempo real (stream); Despacho (app do técnico + console de despacho); Linha do tempo da OS | field_dispatch.cancelled, field_dispatch.status_changed | `frontend/src/modules/operations/dispatches/dispatches.service.ts:111` |
| `PATCH /operations/dispatches/:param/reassign` | `/api/v1/operations/dispatches/:dispatchId/reassign` | field_dispatch:reassign | operator, field_technician, auditor | Evento em tempo real (stream); Despacho (app do técnico + console de despacho); Notificação (inbox / agendada); Linha do tempo da OS | field_dispatch.reassigned | `frontend/src/modules/operations/dispatches/dispatches.service.ts:122` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | — | — | — | `frontend/src/modules/operations/dispatches/dispatches.service.ts:50` |
| `GET /authority-removals` | `/api/v1/authority-removals` | authority_removals:read | platform_admin, field_technician | — | — | `frontend/src/modules/patios/requests/requests.service.ts:17` |
| `GET /work-orders/:param` | `/api/v1/work-orders/:workOrderId` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:148` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `GET /field-locations/latest` | `/api/v1/field-locations/latest` | field_location:read | field_technician | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:47` |
| `GET /operations/field-events/stream` | `/api/v1/operations/field-events/stream` | field_location:read | field_technician | — | — | `frontend/src/modules/operations/map/operations-map.service.ts:225` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/operations/quotes`

- Componente: `OrcamentosPage` (`frontend/src/modules/registry/service-quotes/pages/OrcamentosPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1183`
- Permissão (guard): `service_quotes:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor
- Permissões consultadas no código da tela: `service_quotes:approve`, `service_quotes:create`, `service_quotes:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `PATCH /service-quotes/:param/status` | `/api/v1/service-quotes/:serviceQuoteId/status` | service_quotes:update | field_technician, auditor | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:71` |
| `POST /service-quotes/:param/share` | `/api/v1/service-quotes/:serviceQuoteId/share` | service_quotes:update | field_technician, auditor | gravação sem destinatário achado | service_quote.shared | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:132` |
| `GET /service-quotes` | `/api/v1/service-quotes` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:28` |
| `GET /service-catalog` | `/api/v1/service-catalog` | screen:billing_catalog ou service_catalog:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:25` |
| `GET /customers` | `/api/v1/customers` | customers:read | — | — | — | `frontend/src/modules/registry/customers/customers.service.ts:22` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `GET /work-orders/:param` | `/api/v1/work-orders/:workOrderId` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:148` |
| `PATCH /service-quotes/:param` | `/api/v1/service-quotes/:serviceQuoteId` | service_quotes:update | field_technician, auditor | gravação sem destinatário achado | service_quote.updated | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:66` |
| `POST /service-quotes` | `/api/v1/service-quotes` | service_quotes:create | field_technician, auditor | gravação sem destinatário achado | service_quote.created | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| `GET /service-quotes/:param` | `/api/v1/service-quotes/:serviceQuoteId` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:43` |
| `POST /service-quotes/:param/approve` | `/api/v1/service-quotes/:serviceQuoteId/approve` | service_quotes:approve | field_technician, auditor | Linha do tempo da OS | service_quote.approved | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:98` |
| `POST /service-quotes/:param/reject` | `/api/v1/service-quotes/:serviceQuoteId/reject` | service_quotes:approve | field_technician, auditor | gravação sem destinatário achado | service_quote.rejected | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:118` |
| `GET /service-catalog/:param` | `/api/v1/service-catalog/:serviceId` | screen:billing_catalog ou service_catalog:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:40` |
| `GET /work-orders/options/yards` | `/api/v1/work-orders/options/yards` | work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update | field_technician, auditor | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| `GET /service-quotes/options/work-order-yard` | `/api/v1/service-quotes/options/work-order-yard` | service_quotes:create ou service_quotes:update | field_technician, auditor | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:51` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/administrator/checklists`

Redireciona para `/operations/checklists?aba=montagem` — `frontend/src/App.tsx:1192`

### `/administrator/checklists/:checklistId`

- Componente: `ChecklistEditorRedirect` (`frontend/src/modules/checklists/pages/ChecklistsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1200`
- Permissão (guard): `tenant_checklists:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, inventory, field_technician, auditor, support

Nenhuma requisição ao backend alcançada a partir do componente.

### `/administrator/settings`

- Componente: `TenantSettingsPage` (`frontend/src/modules/settings/pages/TenantSettingsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1208`
- Permissão (guard): `tenant_settings:read` ou `tenant.manage` ou `tenant:manage`
- Perfis que entram: platform_admin, tenant_admin, manager, auditor
- Permissões consultadas no código da tela: `tenant_settings:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /tenant-settings` | `/api/v1/tenant-settings` | tenant_settings:read | — | — | — | `frontend/src/modules/settings/tenant-settings.service.ts:19` |
| `PUT /tenant-settings/:param` | `/api/v1/tenant-settings/:key` | tenant_settings:update | manager, auditor | gravação sem destinatário achado | tenant_setting.upserted | `frontend/src/modules/settings/tenant-settings.service.ts:39` |
| `GET /parties/external-lookups/limits` | `/api/v1/parties/external-lookups/limits` | tenant_settings:update | manager, auditor | — | — | `frontend/src/modules/registry/parties/external-lookup/external-lookup.service.ts:16` |
| `PUT /parties/external-lookups/limits/:param` | `/api/v1/parties/external-lookups/limits/:userId` | tenant_settings:update | manager, auditor | gravação sem destinatário achado | **nenhum** | `frontend/src/modules/registry/parties/external-lookup/external-lookup.service.ts:25` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/administrator/settings/finance/fiscal`

- Componente: `FiscalConfigurationPage` (não resolvido) · layout: AppShell · rota em `frontend/src/App.tsx:1217`
- Permissão (guard): `fiscal_config:manage`
- Perfis que entram: platform_admin, tenant_admin, manager

Nenhuma requisição ao backend alcançada a partir do componente.

### `/administrator/settings/integrations`

- Componente: `IntegrationsPage` (`frontend/src/modules/settings/integrations/IntegrationsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1226`
- Permissão (guard): `provider_connections:read` ou `provider_connections:manage`
- Perfis que entram: platform_admin, tenant_admin, auditor
- Permissões consultadas no código da tela: `provider_connections:manage`, `provider_connections:read`, `yard:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /provider-connections` | `/api/v1/provider-connections` | nenhuma | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:28` |
| `GET /provider-assignments` | **não existe** | — | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:61` |
| `GET /provider-change-requests` | **não existe** | — | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:74` |
| `POST /provider-change-requests` | **não existe** | — | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:78` |
| `POST /provider-connections` | `/api/v1/provider-connections` | nenhuma | — | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/settings/provider-connections.service.ts:32` |
| `PUT /provider-connections/:param/credentials` | `/api/v1/provider-connections/:connectionId/credentials` | nenhuma | — | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/settings/provider-connections.service.ts:40` |
| `POST /provider-connections/:param/activate` | `/api/v1/provider-connections/:connectionId/activate` | nenhuma | — | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/settings/provider-connections.service.ts:46` |
| `POST /provider-connections/:param/default` | `/api/v1/provider-connections/:connectionId/default` | nenhuma | — | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/settings/provider-connections.service.ts:50` |
| `POST /provider-connections/:param/retire` | `/api/v1/provider-connections/:connectionId/retire` | nenhuma | — | gravação sem destinatário achado | (nome dinâmico) | `frontend/src/modules/settings/provider-connections.service.ts:54` |
| `POST /provider-assignments` | **não existe** | — | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:65` |
| `POST /provider-assignments/end` | **não existe** | — | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:69` |
| `POST /provider-change-requests/:param/confirm` | **não existe** | — | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:82` |
| `POST /provider-change-requests/:param/cancel` | **não existe** | — | — | — | — | `frontend/src/modules/settings/provider-connections.service.ts:88` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/administrator/subscription`

- Componente: `MySubscriptionPage` (`frontend/src/modules/settings/subscription/MySubscriptionPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1237`
- Permissão (guard): `billing:read`
- Perfis que entram: platform_admin, tenant_admin, manager, finance, auditor, support
- Permissões consultadas no código da tela: `billing:read`, `users.read`, `users:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /billing/subscription` | `/api/v1/billing/subscription` | billing:read | — | — | — | `frontend/src/modules/settings/subscription/my-subscription.service.ts:18` |
| `GET /billing/subscription/additional-services` | `/api/v1/billing/subscription/additional-services` | billing:read | — | — | — | `frontend/src/modules/settings/subscription/my-subscription.service.ts:36` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/legacy-archive`

- Componente: `LegacyArchiveRouteGuard` (`frontend/src/App.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1246`
- Permissão (guard): **sem guard**
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `legacy_archive:read`, `legacy_archive:read_people`, `users.read`

Nenhuma requisição ao backend alcançada a partir do componente.

### `/legacy-archive/access-log`

- Componente: `LegacyArchivePage` (`frontend/src/modules/legacy-archive/pages/LegacyArchivePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1254`
- Permissão (guard): `legacy_archive:read_access_log`
- Perfis que entram: platform_admin, tenant_admin, auditor
- Permissões consultadas no código da tela: `legacy_import:read_holds`, `users.read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /legacy-archive/records` | `/api/v1/legacy-archive/records` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:57` |
| `GET /legacy-archive/summary` | `/api/v1/legacy-archive/summary` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:100` |
| `GET /legacy-archive/media-counters` | `/api/v1/legacy-archive/media-counters` | legacy_archive:read ou legacy_archive:read_yard | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:88` |
| `GET /legacy-archive/records/:param` | `/api/v1/legacy-archive/records/:recordId` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:78` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/legacy-archive/media`

- Componente: `LegacyArchivePage` (`frontend/src/modules/legacy-archive/pages/LegacyArchivePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1262`
- Permissão (guard): `legacy_archive:read_media`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, auditor
- Permissões consultadas no código da tela: `legacy_import:read_holds`, `users.read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /legacy-archive/records` | `/api/v1/legacy-archive/records` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:57` |
| `GET /legacy-archive/summary` | `/api/v1/legacy-archive/summary` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:100` |
| `GET /legacy-archive/media-counters` | `/api/v1/legacy-archive/media-counters` | legacy_archive:read ou legacy_archive:read_yard | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:88` |
| `GET /legacy-archive/records/:param` | `/api/v1/legacy-archive/records/:recordId` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:78` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/legacy-import/holds`

- Componente: `LegacyHoldsRoute` (`frontend/src/App.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1270`
- Permissão (guard): `legacy_import:read_holds`
- Perfis que entram: platform_admin, tenant_admin, finance
- Permissões consultadas no código da tela: `audit.read`, `audit:read`, `legacy_archive:read`, `legacy_import:hold_resolve`, `legacy_import:read`, `legacy_import:read_holds`, `payouts:reconcile`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /legacy-archive/records/:param` | `/api/v1/legacy-archive/records/:recordId` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:145` |
| `POST /legacy-import/issues/:param/resolve` | `/api/v1/legacy-import/issues/:issueId/resolve` | legacy_import:read ou legacy_import:read_holds ou legacy_import:hold_resolve | — | gravação sem destinatário achado | legacy_import.issue.decided | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:160` |
| `GET /legacy-import/issues` | `/api/v1/legacy-import/issues` | legacy_import:read ou legacy_import:read_holds | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:117` |
| `GET /legacy-import/user-reactivations` | `/api/v1/legacy-import/user-reactivations` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/reactivations.ts:45` |
| `GET /users/:param/screen-access` | `/api/v1/users/:userId/screen-access` | nenhuma | — | — | — | `frontend/src/modules/users/users.service.ts:90` |
| `POST /legacy-import/user-reactivations/:param/resend-invitation` | `/api/v1/legacy-import/user-reactivations/:reconciliationId/resend-invitation` | nenhuma | — | gravação sem destinatário achado | legacy_import.user_reactivation_invitation, permission.denied | `frontend/src/modules/legacy-archive/reactivations.ts:77` |
| `GET /legacy-import/user-reactivations` | `/api/v1/legacy-import/user-reactivations` | nenhuma | — | — | — | `frontend/src/modules/legacy-reactivation/reactivation.service.ts:60` |
| `POST /legacy-import/user-reactivations/:param/resend-invitation` | `/api/v1/legacy-import/user-reactivations/:reconciliationId/resend-invitation` | nenhuma | — | gravação sem destinatário achado | legacy_import.user_reactivation_invitation, permission.denied | `frontend/src/modules/legacy-reactivation/reactivation.service.ts:80` |
| `GET /legacy-import/user-reactivations/:param` | `/api/v1/legacy-import/user-reactivations/:reconciliationId` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/reactivations.ts:58` |
| `POST /legacy-import/user-reactivations/:param/approve` | `/api/v1/legacy-import/user-reactivations/:reconciliationId/approve` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | legacy_import.user_reactivation_approved, legacy_import.user_reactivation_invitation, permission.denied | `frontend/src/modules/legacy-archive/reactivations.ts:72` |
| `GET /legacy-archive/records/:param` | `/api/v1/legacy-archive/records/:recordId` | nenhuma | — | — | — | `frontend/src/modules/legacy-archive/legacy-archive.service.ts:78` |
| `GET /legacy-import/user-reactivations/:param` | `/api/v1/legacy-import/user-reactivations/:reconciliationId` | nenhuma | — | — | — | `frontend/src/modules/legacy-reactivation/reactivation.service.ts:64` |
| `POST /legacy-import/user-reactivations/:param/approve` | `/api/v1/legacy-import/user-reactivations/:reconciliationId/approve` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | legacy_import.user_reactivation_approved, legacy_import.user_reactivation_invitation, permission.denied | `frontend/src/modules/legacy-reactivation/reactivation.service.ts:72` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/work-orders`

- Componente: `WorkOrdersPage` (`frontend/src/modules/work-orders/pages/WorkOrdersPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1278`
- Permissão (guard): `work_orders:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor
- Permissões consultadas no código da tela: `field_dispatch:cancel`, `field_dispatch:create`, `field_dispatch:read`, `finance:read`, `financial_entries:read`, `financial_titles:read`, `service_quotes:approve`, `service_quotes:update`, `work_order_financials:create`, `work_order_financials:read`, `work_order_financials:update`, `work_orders:approve`, `work_orders:cancel`, `work_orders:comment`, `work_orders:create`, `work_orders:mileage_correct`, `work_orders:read`, `work_orders:status`, `work_orders:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:96` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:112` |
| `PATCH /work-orders/:param/status` | `/api/v1/work-orders/:workOrderId/status` | work_orders:status | finance, auditor | Evento em tempo real (stream); Fila de aprovações; Linha do tempo da OS | approval.requested | `frontend/src/modules/work-orders/work-orders.service.ts:195` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | finance | — | — | `frontend/src/modules/work-orders/active-dispatch.service.ts:19` |
| `PATCH /operations/dispatches/:param/status` | `/api/v1/operations/dispatches/:dispatchId/status` | field_dispatch:update ou field_dispatch:cancel | finance, auditor | Evento em tempo real (stream); Despacho (app do técnico + console de despacho); Linha do tempo da OS | field_dispatch.cancelled, field_dispatch.status_changed | `frontend/src/modules/operations/dispatches/dispatches.service.ts:111` |
| `GET /work-orders/:param/financial-items` | `/api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:read | — | — | — | `frontend/src/modules/work-orders/financials.service.ts:37` |
| `GET /work-orders/:param` | `/api/v1/work-orders/:workOrderId` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:148` |
| `GET /work-orders/:param/timeline` | `/api/v1/work-orders/:workOrderId/timeline` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:347` |
| `PATCH /work-orders/:param/financial-items/:param` | `/api/v1/work-orders/:workOrderId/financial-items/:itemId` | work_order_financials:update | field_technician, auditor | Financeiro / extrato | work_order.financial_item_updated | `frontend/src/modules/work-orders/financials.service.ts:90` |
| `DELETE /work-orders/:param/financial-items/:param` | `/api/v1/work-orders/:workOrderId/financial-items/:itemId` | work_order_financials:update | field_technician, auditor | Financeiro / extrato | work_order.financial_item_deleted | `frontend/src/modules/work-orders/financials.service.ts:103` |
| `POST /work-orders/:param/financial-items` | `/api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:create | field_technician, auditor | Financeiro / extrato | work_order.financial_item_added | `frontend/src/modules/work-orders/financials.service.ts:46` |
| `GET /service-catalog` | `/api/v1/service-catalog` | screen:billing_catalog ou service_catalog:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:25` |
| `POST /work-orders/:param/financial-items` | `/api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:create | field_technician, auditor | Financeiro / extrato | work_order.financial_item_added | `frontend/src/modules/work-orders/financials.service.ts:65` |
| `GET /financial-titles/:param` | `/api/v1/financial-titles/:financialTitleId` | tenant | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | — | — | `frontend/src/modules/work-orders/financials.service.ts:132` |
| `GET /service-quotes` | `/api/v1/service-quotes` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:28` |
| `GET /service-quotes/:param/items` | `/api/v1/service-quotes/:serviceQuoteId/items` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:86` |
| `POST /service-quotes/:param/share` | `/api/v1/service-quotes/:serviceQuoteId/share` | service_quotes:update | field_technician, auditor | gravação sem destinatário achado | service_quote.shared | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:132` |
| `GET /work-orders/:param/comments` | `/api/v1/work-orders/:workOrderId/comments` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/comments.service.ts:27` |
| `GET /tags` | `/api/v1/tags` | tags:read | finance | — | — | `frontend/src/modules/registry/tags/tags.service.ts:22` |
| `POST /work-orders/:param/comments` | `/api/v1/work-orders/:workOrderId/comments` | work_orders:comment | finance, auditor | gravação sem destinatário achado | work_order.comment_added | `frontend/src/modules/work-orders/comments.service.ts:37` |
| `PATCH /work-orders/:param/comments/:param` | `/api/v1/work-orders/:workOrderId/comments/:commentId` | work_orders:comment | finance, auditor | gravação sem destinatário achado | work_order.comment_edited | `frontend/src/modules/work-orders/comments.service.ts:54` |
| `DELETE /work-orders/:param/comments/:param` | `/api/v1/work-orders/:workOrderId/comments/:commentId` | work_orders:comment | finance, auditor | gravação sem destinatário achado | work_order.comment_deleted | `frontend/src/modules/work-orders/comments.service.ts:67` |
| `GET /work-orders/:param/attachments` | `/api/v1/work-orders/:workOrderId/attachments` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/attachments.service.ts:30` |
| `POST /work-orders/:param/attachments` | `/api/v1/work-orders/:workOrderId/attachments` | work_orders:create ou work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.attachment_uploaded | `frontend/src/modules/work-orders/attachments.service.ts:44` |
| `GET /work-orders/:param/attachments/:param/download` | `/api/v1/work-orders/:workOrderId/attachments/:attachmentId/download` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/attachments.service.ts:60` |
| `DELETE /work-orders/:param/attachments/:param` | `/api/v1/work-orders/:workOrderId/attachments/:attachmentId` | work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.attachment_deleted | `frontend/src/modules/work-orders/attachments.service.ts:84` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | finance | — | — | `frontend/src/modules/operations/dispatches/dispatches.service.ts:50` |
| `PATCH /work-orders/:param/mileage` | `/api/v1/work-orders/:workOrderId/mileage` | work_orders:mileage_correct | finance, field_technician, auditor | Linha do tempo da OS | work_order.mileage_updated | `frontend/src/modules/work-orders/work-orders.service.ts:298` |
| `GET /work-orders/:param/audit-logs` | `/api/v1/work-orders/:workOrderId/audit-logs` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:359` |
| `PATCH /work-orders/:param/checklists` | `/api/v1/work-orders/:workOrderId/checklists` | field_dispatch:create | finance, field_technician, auditor | Linha do tempo da OS | work_order.checklists_adjusted | `frontend/src/modules/work-orders/work-orders.service.ts:316` |
| `GET /approvals/pending` | `/api/v1/approvals/pending` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/approval.service.ts:16` |
| `POST /work-orders/:param/duplicate` | `/api/v1/work-orders/:workOrderId/duplicate` | work_orders:create | finance, field_technician, auditor | Linha do tempo da OS | work_order.duplicated | `frontend/src/modules/work-orders/work-orders.service.ts:256` |
| `POST /work-orders/:param/cancel` | `/api/v1/work-orders/:workOrderId/cancel` | work_orders:cancel | operator, finance, field_technician, auditor | Evento em tempo real (stream); Fila de aprovações; Financeiro / extrato; Linha do tempo da OS | approval.requested, work_order.cancelled | `frontend/src/modules/work-orders/work-orders.service.ts:233` |
| `POST /work-orders/:param/invoice` | `/api/v1/work-orders/:workOrderId/invoice` | financial_titles:create | manager, operator, field_technician, auditor | Financeiro / extrato; Notificação (inbox / agendada); Estoque | work_order.invoiced | `frontend/src/modules/work-orders/financials.service.ts:117` |
| `GET /service-quotes/:param` | `/api/v1/service-quotes/:serviceQuoteId` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:43` |
| `POST /service-quotes/:param/approve` | `/api/v1/service-quotes/:serviceQuoteId/approve` | service_quotes:approve | field_technician, auditor | Linha do tempo da OS | service_quote.approved | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:98` |
| `POST /service-quotes/:param/reject` | `/api/v1/service-quotes/:serviceQuoteId/reject` | service_quotes:approve | field_technician, auditor | gravação sem destinatário achado | service_quote.rejected | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:118` |
| `PATCH /service-quotes/:param` | `/api/v1/service-quotes/:serviceQuoteId` | service_quotes:update | field_technician, auditor | gravação sem destinatário achado | service_quote.updated | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:66` |
| `POST /service-quotes` | `/api/v1/service-quotes` | service_quotes:create | field_technician, auditor | gravação sem destinatário achado | service_quote.created | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| `GET /work-orders/:param/map-start-points` | `/api/v1/work-orders/:workOrderId/map-start-points` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:55` |
| `GET /pois` | `/api/v1/pois` | pois:read | finance | — | — | `frontend/src/modules/registry/pois/pois.service.ts:22` |
| `GET /work-orders/:param/route` | `/api/v1/work-orders/:workOrderId/route` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/map/routeProvider.ts:80` |
| `POST /work-orders/:param/geocode` | `/api/v1/work-orders/:workOrderId/geocode` | work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.geocoded | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:69` |
| `POST /work-orders/:param/geocode-destination` | `/api/v1/work-orders/:workOrderId/geocode-destination` | work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.destination_geocoded | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:84` |
| `GET /tenant/checklists` | `/api/v1/tenant/checklists` | tenant_checklists:read | operator | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:18` |
| `POST /approvals/:param/approve` | `/api/v1/approvals/:approvalId/approve` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:69` |
| `POST /approvals/:param/reject` | `/api/v1/approvals/:approvalId/reject` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:98` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |
| `GET /work-orders/options/yards` | `/api/v1/work-orders/options/yards` | work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update | field_technician, auditor | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| `GET /service-catalog/:param` | `/api/v1/service-catalog/:serviceId` | screen:billing_catalog ou service_catalog:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:40` |
| `GET /service-quotes/options/work-order-yard` | `/api/v1/service-quotes/options/work-order-yard` | service_quotes:create ou service_quotes:update | field_technician, auditor | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:51` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `PATCH /work-orders/:param/yard` | `/api/v1/work-orders/:workOrderId/yard` | work_orders:update | finance, auditor | Notificação (inbox / agendada); Linha do tempo da OS | work_order.yard_changed | `frontend/src/modules/work-orders/work-orders.service.ts:130` |

### `/work-orders/new`

- Componente: `WorkOrderCreatePage` (`frontend/src/modules/work-orders/pages/WorkOrderCreatePage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1286`
- Permissão (guard): `work_orders:create`
- Perfis que entram: platform_admin, tenant_admin, manager, operator
- Permissões consultadas no código da tela: `customers:create`, `geographic:read`, `jurisdiction:read`, `screen:registry.vehicles`, `service_catalog:create`, `teams:create`, `teams:update`, `vehicles:create`, `vehicles:read`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `POST /work-orders` | `/api/v1/work-orders` | work_orders:create | — | Linha do tempo da OS | work_order.created | `frontend/src/modules/work-orders/work-orders.service.ts:81` |
| `GET /work-orders/vehicle-options` | `/api/v1/work-orders/vehicle-options` | work_orders:create ou work_orders:assign ou field_dispatch:create | — | — | — | `frontend/src/modules/work-orders/vehicle-options.service.ts:28` |
| `GET /customers` | `/api/v1/customers` | customers:read | — | — | — | `frontend/src/modules/registry/customers/customers.service.ts:22` |
| `GET /teams` | `/api/v1/teams` | teams:read | — | — | — | `frontend/src/modules/registry/teams/teams.service.ts:24` |
| `GET /service-catalog` | `/api/v1/service-catalog` | screen:billing_catalog ou service_catalog:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:25` |
| `GET /users/options` | `/api/v1/users/options` | users.read | operator | — | — | `frontend/src/modules/registry/teams/teams.service.ts:83` |
| `GET /work-orders/options/yards` | `/api/v1/work-orders/options/yards` | work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| `GET /geo/address-suggestions` | `/api/v1/geo/address-suggestions` | geographic:read | — | — | — | `frontend/src/components/patterns/AddressSuggestInput.tsx:35` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `PATCH /customers/:param` | `/api/v1/customers/:customerId` | customers:update | operator | gravação sem destinatário achado | customer.deactivated, customer.updated | `frontend/src/modules/registry/customers/customers.service.ts:49` |
| `POST /customers` | `/api/v1/customers` | customers:create | operator | gravação sem destinatário achado | customer.created | `frontend/src/modules/registry/customers/customers.service.ts:40` |
| `PATCH /vehicles/:param` | `/api/v1/vehicles/:vehicleId` | vehicles:update ou screen:registry.vehicles | operator | gravação sem destinatário achado | vehicle.deactivated, vehicle.updated | `frontend/src/modules/registry/vehicles/vehicles.service.ts:49` |
| `POST /vehicles` | `/api/v1/vehicles` | vehicles:create ou screen:registry.vehicles | operator | gravação sem destinatário achado | vehicle.created | `frontend/src/modules/registry/vehicles/vehicles.service.ts:40` |
| `GET /teams/:param` | `/api/v1/teams/:teamId` | teams:read | — | — | — | `frontend/src/modules/registry/teams/teams.service.ts:39` |
| `GET /branches` | `/api/v1/branches` | branches:read | — | — | — | `frontend/src/modules/registry/branches/branches.service.ts:22` |
| `PATCH /teams/:param` | `/api/v1/teams/:teamId` | teams:update | operator | gravação sem destinatário achado | team.deactivated, team.updated | `frontend/src/modules/registry/teams/teams.service.ts:53` |
| `POST /teams` | `/api/v1/teams` | teams:create | operator | gravação sem destinatário achado | team.created | `frontend/src/modules/registry/teams/teams.service.ts:44` |
| `POST /teams/:param/members` | `/api/v1/teams/:teamId/members` | teams:update | operator | gravação sem destinatário achado | team.member_added | `frontend/src/modules/registry/teams/teams.service.ts:62` |
| `DELETE /teams/:param/members/:param` | `/api/v1/teams/:teamId/members/:userId` | teams:update | operator | gravação sem destinatário achado | team.member_removed | `frontend/src/modules/registry/teams/teams.service.ts:70` |
| `GET /jurisdiction-profiles` | `/api/v1/jurisdiction-profiles` | jurisdiction:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:53` |
| `PATCH /service-catalog/:param` | `/api/v1/service-catalog/:serviceId` | screen:billing_catalog ou service_catalog:update | operator | gravação sem destinatário achado | service_catalog.deactivated, service_catalog.updated | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:93` |
| `POST /service-catalog` | `/api/v1/service-catalog` | screen:billing_catalog ou service_catalog:create | operator | gravação sem destinatário achado | service_catalog.created | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:84` |
| `GET /yards` | `/api/v1/yards` | yard:read | — | — | — | `frontend/src/modules/patios/yards/yards.service.ts:63` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/work-orders/:workOrderId`

- Componente: `WorkOrderDetailPage` (`frontend/src/modules/work-orders/pages/WorkOrderDetailPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1294`
- Permissão (guard): `work_orders:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor
- Permissões consultadas no código da tela: `finance:read`, `financial_entries:read`, `financial_titles:read`, `service_quotes:approve`, `service_quotes:update`, `work_order_financials:create`, `work_order_financials:update`, `work_orders:approve`, `work_orders:cancel`, `work_orders:comment`, `work_orders:create`, `work_orders:mileage_correct`, `work_orders:read`, `work_orders:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /work-orders/:param` | `/api/v1/work-orders/:workOrderId` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:148` |
| `GET /work-orders/:param/timeline` | `/api/v1/work-orders/:workOrderId/timeline` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:347` |
| `GET /work-orders/:param/financial-items` | `/api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:read | — | — | — | `frontend/src/modules/work-orders/financials.service.ts:37` |
| `PATCH /work-orders/:param/financial-items/:param` | `/api/v1/work-orders/:workOrderId/financial-items/:itemId` | work_order_financials:update | field_technician, auditor | Financeiro / extrato | work_order.financial_item_updated | `frontend/src/modules/work-orders/financials.service.ts:90` |
| `DELETE /work-orders/:param/financial-items/:param` | `/api/v1/work-orders/:workOrderId/financial-items/:itemId` | work_order_financials:update | field_technician, auditor | Financeiro / extrato | work_order.financial_item_deleted | `frontend/src/modules/work-orders/financials.service.ts:103` |
| `POST /work-orders/:param/financial-items` | `/api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:create | field_technician, auditor | Financeiro / extrato | work_order.financial_item_added | `frontend/src/modules/work-orders/financials.service.ts:46` |
| `GET /service-catalog` | `/api/v1/service-catalog` | screen:billing_catalog ou service_catalog:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:25` |
| `POST /work-orders/:param/financial-items` | `/api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:create | field_technician, auditor | Financeiro / extrato | work_order.financial_item_added | `frontend/src/modules/work-orders/financials.service.ts:65` |
| `GET /financial-titles/:param` | `/api/v1/financial-titles/:financialTitleId` | tenant | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | — | — | `frontend/src/modules/work-orders/financials.service.ts:132` |
| `GET /service-quotes` | `/api/v1/service-quotes` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:28` |
| `GET /service-quotes/:param/items` | `/api/v1/service-quotes/:serviceQuoteId/items` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:86` |
| `POST /service-quotes/:param/share` | `/api/v1/service-quotes/:serviceQuoteId/share` | service_quotes:update | field_technician, auditor | gravação sem destinatário achado | service_quote.shared | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:132` |
| `GET /work-orders/:param/comments` | `/api/v1/work-orders/:workOrderId/comments` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/comments.service.ts:27` |
| `GET /tags` | `/api/v1/tags` | tags:read | finance | — | — | `frontend/src/modules/registry/tags/tags.service.ts:22` |
| `POST /work-orders/:param/comments` | `/api/v1/work-orders/:workOrderId/comments` | work_orders:comment | finance, auditor | gravação sem destinatário achado | work_order.comment_added | `frontend/src/modules/work-orders/comments.service.ts:37` |
| `PATCH /work-orders/:param/comments/:param` | `/api/v1/work-orders/:workOrderId/comments/:commentId` | work_orders:comment | finance, auditor | gravação sem destinatário achado | work_order.comment_edited | `frontend/src/modules/work-orders/comments.service.ts:54` |
| `DELETE /work-orders/:param/comments/:param` | `/api/v1/work-orders/:workOrderId/comments/:commentId` | work_orders:comment | finance, auditor | gravação sem destinatário achado | work_order.comment_deleted | `frontend/src/modules/work-orders/comments.service.ts:67` |
| `GET /work-orders/:param/attachments` | `/api/v1/work-orders/:workOrderId/attachments` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/attachments.service.ts:30` |
| `POST /work-orders/:param/attachments` | `/api/v1/work-orders/:workOrderId/attachments` | work_orders:create ou work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.attachment_uploaded | `frontend/src/modules/work-orders/attachments.service.ts:44` |
| `GET /work-orders/:param/attachments/:param/download` | `/api/v1/work-orders/:workOrderId/attachments/:attachmentId/download` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/attachments.service.ts:60` |
| `DELETE /work-orders/:param/attachments/:param` | `/api/v1/work-orders/:workOrderId/attachments/:attachmentId` | work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.attachment_deleted | `frontend/src/modules/work-orders/attachments.service.ts:84` |
| `GET /operations/dispatches` | `/api/v1/operations/dispatches` | field_dispatch:read | finance | — | — | `frontend/src/modules/operations/dispatches/dispatches.service.ts:50` |
| `PATCH /work-orders/:param/mileage` | `/api/v1/work-orders/:workOrderId/mileage` | work_orders:mileage_correct | finance, field_technician, auditor | Linha do tempo da OS | work_order.mileage_updated | `frontend/src/modules/work-orders/work-orders.service.ts:298` |
| `GET /work-orders/:param/audit-logs` | `/api/v1/work-orders/:workOrderId/audit-logs` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:359` |
| `PATCH /work-orders/:param/checklists` | `/api/v1/work-orders/:workOrderId/checklists` | field_dispatch:create | finance, field_technician, auditor | Linha do tempo da OS | work_order.checklists_adjusted | `frontend/src/modules/work-orders/work-orders.service.ts:316` |
| `GET /approvals/pending` | `/api/v1/approvals/pending` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/approval.service.ts:16` |
| `POST /work-orders/:param/duplicate` | `/api/v1/work-orders/:workOrderId/duplicate` | work_orders:create | finance, field_technician, auditor | Linha do tempo da OS | work_order.duplicated | `frontend/src/modules/work-orders/work-orders.service.ts:256` |
| `POST /work-orders/:param/cancel` | `/api/v1/work-orders/:workOrderId/cancel` | work_orders:cancel | operator, finance, field_technician, auditor | Evento em tempo real (stream); Fila de aprovações; Financeiro / extrato; Linha do tempo da OS | approval.requested, work_order.cancelled | `frontend/src/modules/work-orders/work-orders.service.ts:233` |
| `POST /work-orders/:param/invoice` | `/api/v1/work-orders/:workOrderId/invoice` | financial_titles:create | manager, operator, field_technician, auditor | Financeiro / extrato; Notificação (inbox / agendada); Estoque | work_order.invoiced | `frontend/src/modules/work-orders/financials.service.ts:117` |
| `GET /service-quotes/:param` | `/api/v1/service-quotes/:serviceQuoteId` | service_quotes:read | — | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:43` |
| `POST /service-quotes/:param/approve` | `/api/v1/service-quotes/:serviceQuoteId/approve` | service_quotes:approve | field_technician, auditor | Linha do tempo da OS | service_quote.approved | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:98` |
| `POST /service-quotes/:param/reject` | `/api/v1/service-quotes/:serviceQuoteId/reject` | service_quotes:approve | field_technician, auditor | gravação sem destinatário achado | service_quote.rejected | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:118` |
| `PATCH /service-quotes/:param` | `/api/v1/service-quotes/:serviceQuoteId` | service_quotes:update | field_technician, auditor | gravação sem destinatário achado | service_quote.updated | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:66` |
| `POST /service-quotes` | `/api/v1/service-quotes` | service_quotes:create | field_technician, auditor | gravação sem destinatário achado | service_quote.created | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:58` |
| `GET /work-orders/:param/map-start-points` | `/api/v1/work-orders/:workOrderId/map-start-points` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:55` |
| `GET /pois` | `/api/v1/pois` | pois:read | finance | — | — | `frontend/src/modules/registry/pois/pois.service.ts:22` |
| `GET /work-orders/:param/route` | `/api/v1/work-orders/:workOrderId/route` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/map/routeProvider.ts:80` |
| `POST /work-orders/:param/geocode` | `/api/v1/work-orders/:workOrderId/geocode` | work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.geocoded | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:69` |
| `POST /work-orders/:param/geocode-destination` | `/api/v1/work-orders/:workOrderId/geocode-destination` | work_orders:update | finance, auditor | gravação sem destinatário achado | work_order.destination_geocoded | `frontend/src/modules/work-orders/map/mapStartPoints.service.ts:84` |
| `GET /tenant/checklists` | `/api/v1/tenant/checklists` | tenant_checklists:read | operator | — | — | `frontend/src/modules/checklists/checklist.adapter.ts:18` |
| `POST /approvals/:param/approve` | `/api/v1/approvals/:approvalId/approve` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:69` |
| `POST /approvals/:param/reject` | `/api/v1/approvals/:approvalId/reject` | work_orders:approve | operator, finance, field_technician, auditor | Notificação (inbox / agendada); Fila de aprovações; Estoque | approval.approved, approval.rejected, approval.self_decision_denied | `frontend/src/modules/work-orders/approval.service.ts:98` |
| `GET /work-orders/options/yards` | `/api/v1/work-orders/options/yards` | work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update | field_technician, auditor | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:139` |
| `GET /service-catalog/:param` | `/api/v1/service-catalog/:serviceId` | screen:billing_catalog ou service_catalog:read | — | — | — | `frontend/src/modules/registry/service-catalog/service-catalog.service.ts:40` |
| `GET /service-quotes/options/work-order-yard` | `/api/v1/service-quotes/options/work-order-yard` | service_quotes:create ou service_quotes:update | field_technician, auditor | — | — | `frontend/src/modules/registry/service-quotes/service-quotes.service.ts:51` |
| `GET /geo/cep/:param` | `/api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | — | — | — | `frontend/src/modules/registry/geo/cep.service.ts:19` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:52` |
| `GET /work-orders` | `/api/v1/work-orders` | work_orders:read | — | — | — | `frontend/src/modules/work-orders/work-orders.service.ts:96` |
| `PATCH /work-orders/:param/yard` | `/api/v1/work-orders/:workOrderId/yard` | work_orders:update | finance, auditor | Notificação (inbox / agendada); Linha do tempo da OS | work_order.yard_changed | `frontend/src/modules/work-orders/work-orders.service.ts:130` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/logistics`

- Componente: `LogisticsPage` (`frontend/src/pages/LogisticsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1302`
- Permissão (guard): `logistics:dispatch`
- Perfis que entram: platform_admin, tenant_admin, manager, operator

Nenhuma requisição ao backend alcançada a partir do componente.

### `/notifications`

- Componente: `NotificationsPage` (`frontend/src/modules/notifications/pages/NotificationsPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1310`
- Permissão (guard): `notifications:read`
- Perfis que entram: platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician, auditor, support
- Permissões consultadas no código da tela: `notifications:create`, `notifications:update`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /notifications/scheduled` | `/api/v1/notifications/scheduled` | notifications:create | finance, inventory, field_technician, auditor, support | — | — | `frontend/src/modules/notifications/scheduled-notification.service.ts:45` |
| `DELETE /notifications/scheduled/:param` | `/api/v1/notifications/scheduled/:scheduledNotificationId` | notifications:create | finance, inventory, field_technician, auditor, support | Notificação (inbox / agendada) | scheduled_notification.cancelled | `frontend/src/modules/notifications/scheduled-notification.service.ts:103` |
| `POST /notifications/:param/read` | `/api/v1/notifications/:notificationId/read` | notifications:update | auditor, support | Notificação (inbox / agendada) | **nenhum** | `frontend/src/modules/notifications/notification.adapter.ts:98` |
| `POST /notifications/read-all` | `/api/v1/notifications/read-all` | notifications:update | auditor, support | Notificação (inbox / agendada) | **nenhum** | `frontend/src/modules/notifications/notification.adapter.ts:105` |
| `POST /notifications/:param/archive` | `/api/v1/notifications/:notificationId/archive` | notifications:update | auditor, support | Notificação (inbox / agendada) | **nenhum** | `frontend/src/modules/notifications/notification.adapter.ts:112` |
| `POST /notifications/fleet-alerts/run` | `/api/v1/notifications/fleet-alerts/run` | notifications:update | auditor, support | Notificação (inbox / agendada); Estoque | notifications.fleet_alerts_ran | `frontend/src/modules/notifications/notification.adapter.ts:120` |
| `POST /notifications/scheduled` | `/api/v1/notifications/scheduled` | notifications:create | finance, inventory, field_technician, auditor, support | Notificação (inbox / agendada) | scheduled_notification.created | `frontend/src/modules/notifications/scheduled-notification.service.ts:31` |
| `GET /notifications` | `/api/v1/notifications` | notifications:read | — | — | — | `frontend/src/modules/notifications/notification.adapter.ts:83` |
| `GET /users/options` | `/api/v1/users/options` | users.read | operator, finance, inventory, field_technician | — | — | `frontend/src/modules/users/users.service.ts:141` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `/controle/notificacoes`

- Componente: `CentralNotificacoesPage` (`frontend/src/modules/notifications/pages/CentralNotificacoesPage.tsx`) · layout: AppShell · rota em `frontend/src/App.tsx:1321`
- Permissão (guard): `notifications:create`
- Perfis que entram: platform_admin, tenant_admin, manager, operator
- Permissões consultadas no código da tela: `notifications:create`

| Requisição | Rota do backend | Permissão do backend | Entram na tela e o backend recusa | Efeitos — quem recebe (só mutações) | Evento de auditoria | Chamada em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /notifications/scheduled/central` | `/api/v1/notifications/scheduled/central` | notifications:create | — | — | — | `frontend/src/modules/notifications/scheduled-notification.service.ts:74` |
| `DELETE /notifications/scheduled/central/:param` | `/api/v1/notifications/scheduled/central/:scheduledNotificationId` | notifications:create | — | Notificação (inbox / agendada) | scheduled_notification.cancelled | `frontend/src/modules/notifications/scheduled-notification.service.ts:90` |
| `POST /notifications/scheduled` | `/api/v1/notifications/scheduled` | notifications:create | — | Notificação (inbox / agendada) | scheduled_notification.created | `frontend/src/modules/notifications/scheduled-notification.service.ts:31` |
| `GET /users/options` | `/api/v1/users/options` | users.read | operator | — | — | `frontend/src/modules/users/users.service.ts:141` |
| `POST /auth/refresh` | `/api/v1/auth/refresh` | nenhuma | — | Acesso de usuários (usuários, papéis, sessões) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `frontend/src/modules/auth/auth.adapter.ts:195` |

### `*`

Redireciona para `/login` — `frontend/src/App.tsx:1330`

## Rotas do backend

Efeitos só nas rotas que mudam dado: `categoria(alvo)`; a lista completa, com o padrão e o local de cada efeito, está no JSON.

| Método e caminho | Permissão | Perfis | Consumidor | Efeitos — quem recebe | Auditoria | Definida em |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /api/v1/purchase-quotes/shared/:token` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/purchase-quotes/purchase-quote.routes.ts:131` |
| `GET /api/v1/health` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/routes/health.routes.ts:19` |
| `GET /api/v1/health/ready` | nenhuma | todos os 9 | tela web: /platform/health | — | — | `src/routes/health.routes.ts:31` |
| `GET /api/v1/health/worker` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/routes/health.routes.ts:79` |
| `GET /api/v1/auth/identity-links` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/auth/routes/identity-links.routes.ts:42` |
| `POST /api/v1/auth/identity-links` | nenhuma | todos os 9 | nenhum consumidor web achado | 4 gravação(ões) | auth.identity_link.attached, auth.identity_link.moved, auth.login.failed, auth.login.success | `src/modules/auth/routes/identity-links.routes.ts:66` |
| `DELETE /api/v1/auth/identity-links/:id` | nenhuma | todos os 9 | nenhum consumidor web achado | acesso(local_auth_credentials); acesso(localAuthCredential.updateMany); acesso(authSession.updateMany); 4 gravação(ões) | auth.identity_link.removed, auth.login.failed, auth.login.success | `src/modules/auth/routes/identity-links.routes.ts:110` |
| `POST /api/v1/auth/password` | nenhuma | todos os 9 | tela web: /change-password | acesso(authSession.updateMany); acesso(localAuthCredential.update); acesso(local_auth_credentials); 4 gravação(ões) | auth.identity_link.removed, auth.login.failed, auth.login.success, auth.password.sessions_revoked | `src/modules/auth/routes/identity-links.routes.ts:186` |
| `POST /api/v1/auth/login` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | acesso(user.updateMany); acesso(authSession.create); 3 gravação(ões) | account.personal_data_clock_started, account.personal_data_restricted, auth.login.failed, auth.login.second_factor_required, auth.login.success, auth.session.created | `src/modules/auth/routes/auth.routes.ts:341` |
| `POST /api/v1/auth/refresh` | nenhuma | todos os 9 | tela web: /administrator/settings, /administrator/settings/integrations, /administrator/subscription, /approvals, /approvals/:approvalId, /audit, /cadastros/cidades, /cadastros/clientes, /cadastros/credenciais-autoridade, /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/guincheiros, /cadastros/pessoas, /cadastros/pontos-interesse, /cadastros/profissionais, /cadastros/tabelas-valores, /cadastros/tags, /cadastros/tipos-veiculo, /change-password, /controle/notificacoes, /controle/usuarios/acessos, /controle/usuarios/logs, /controle/usuarios/perfis, /controle/usuarios/sessoes, /dashboard, /dispatch/console, /field-operators, /finance, /finance/cheques, /finance/commissions, /group, /inventory, /inventory/:id, /legacy-archive/access-log, /legacy-archive/media, /legacy-import/holds, /notifications, /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /operations/dispatches, /operations/map, /operations/quotes, /patios/apresentacoes, /patios/conferencia-vistorias, /patios/liberacoes, /patios/notificacoes, /patios/painel, /patios/patios, /patios/patios/:yardId, /patios/pedidos, /patios/perfis, /patios/processos, /patios/processos/qr/:code, /patios/tarifas, /platform/billing, /platform/overview, /platform/tenants, /platform/tenants/:tenantId, /platform/tenants/:tenantId/modules, /relatorios/edital-notificacao, /relatorios/estoque, /relatorios/faturamento, /select-context, /telemetria/acessos, /telemetria/dispositivos, /telemetria/quilometragem, /telemetria/rastreamento, /telemetria/recusas, /users, /work-orders, /work-orders/:workOrderId, /work-orders/new | acesso(authSession.updateMany); acesso(user.updateMany) | account.personal_data_clock_started, account.personal_data_restricted, auth.refresh.failed, auth.refresh.success, auth.session.revoked, user.access_ended_group_exit | `src/modules/auth/routes/auth.routes.ts:700` |
| `POST /api/v1/auth/active-tenant` | nenhuma | todos os 9 | tela web: /group, /select-context | acesso(user.updateMany); acesso(authSession.create); 2 gravação(ões) | account.personal_data_clock_started, account.personal_data_restricted, auth.login.second_factor_required, auth.session.created | `src/modules/auth/routes/auth.routes.ts:761` |
| `POST /api/v1/auth/password-recovery/request` | nenhuma | todos os 9 | tela web: /login | 3 gravação(ões) | auth.email.delivery_failed | `src/modules/auth/routes/auth.routes.ts:924` |
| `POST /api/v1/auth/password-recovery/complete` | nenhuma | todos os 9 | nenhum consumidor web achado | acesso(authSession.updateMany); acesso(localAuthCredential.upsert); 3 gravação(ões) | (nome dinâmico) | `src/modules/auth/routes/auth.routes.ts:988` |
| `POST /api/v1/auth/email-change/confirm` | nenhuma | todos os 9 | nenhum consumidor web achado | acesso(user.updateMany); acesso(localAuthCredential.updateMany); acesso(authSession.updateMany); 3 gravação(ões) | auth.email_change.confirmed | `src/modules/auth/routes/auth.routes.ts:1008` |
| `POST /api/v1/auth/invitations/accept` | nenhuma | todos os 9 | nenhum consumidor web achado | acesso(authSession.updateMany); acesso(localAuthCredential.upsert); 3 gravação(ões) | (nome dinâmico) | `src/modules/auth/routes/auth.routes.ts:1035` |
| `POST /api/v1/auth/mfa/verify` | nenhuma | todos os 9 | nenhum consumidor web achado | acesso(user.updateMany); acesso(authSession.updateMany); acesso(authSession.create); 3 gravação(ões) | account.personal_data_clock_started, account.personal_data_restricted, auth.login.success, auth.session.created, user.access_ended_group_exit | `src/modules/auth/routes/auth.routes.ts:1055` |
| `POST /api/v1/auth/mfa/challenge/enroll` | nenhuma | todos os 9 | nenhum consumidor web achado | acesso(local_auth_credentials); 2 gravação(ões) | **nenhum** | `src/modules/auth/routes/auth.routes.ts:1083` |
| `POST /api/v1/auth/mfa/challenge/confirm` | nenhuma | todos os 9 | nenhum consumidor web achado | acesso(user.updateMany); acesso(authSession.updateMany); acesso(authSession.create); 3 gravação(ões) | account.personal_data_clock_started, account.personal_data_restricted, auth.login.success, auth.mfa.activated, auth.session.created, user.access_ended_group_exit | `src/modules/auth/routes/auth.routes.ts:1118` |
| `POST /api/v1/auth/mfa/enroll` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | acesso(local_auth_credentials); 2 gravação(ões) | **nenhum** | `src/modules/auth/routes/auth.routes.ts:1143` |
| `POST /api/v1/auth/mfa/confirm` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | acesso(authSession.updateMany); 2 gravação(ões) | auth.mfa.activated | `src/modules/auth/routes/auth.routes.ts:1177` |
| `POST /api/v1/auth/users/:userId/invite` | users.manage | platform_admin, tenant_admin | tela web: /users | 3 gravação(ões) | auth.email.delivery_failed, auth.invitation.issued | `src/modules/auth/routes/auth.routes.ts:1200` |
| `POST /api/v1/auth/users/:userId/reset-password` | users.manage | platform_admin, tenant_admin | tela web: /users | acesso(authSession.updateMany); acesso(localAuthCredential.upsert); 4 gravação(ões) | user.password_reset, user.password_reset_by_group_patio | `src/modules/auth/routes/auth.routes.ts:1261` |
| `POST /api/v1/auth/users/:userId/reset-second-factor` | users.manage | platform_admin, tenant_admin | tela web: /users | acesso(authSession.updateMany); 6 gravação(ões) | user.second_factor_reset, user.second_factor_reset_by_group_patio | `src/modules/auth/routes/auth.routes.ts:1339` |
| `POST /api/v1/auth/logout` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | acesso(authSession.updateMany) | auth.logout, auth.session.revoked | `src/modules/auth/routes/auth.routes.ts:1411` |
| `GET /api/v1/platform/cloud-cost-allocations/runs` | platform:cloud-cost-allocation:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:21` |
| `GET /api/v1/platform/cloud-cost-allocations/runs/:runId` | platform:cloud-cost-allocation:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:31` |
| `POST /api/v1/platform/cloud-cost-allocations/runs` | platform:cloud-cost-allocation:run | platform_admin | front fora de tela (shell/sessão) | 4 gravação(ões) | **nenhum** | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:41` |
| `GET /api/v1/platform/cloud-cost-allocations/runs/:runId/tenant-allocations` | platform:cloud-cost-allocation:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:61` |
| `GET /api/v1/platform/cloud-cost-allocations/summary` | platform:cloud-cost-allocation:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-cost-allocation/cloud-cost-allocation.routes.ts:74` |
| `GET /api/v1/platform/cloud-costs/imports` | platform:cloud-costs:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-costs/aws-cur.routes.ts:12` |
| `GET /api/v1/platform/cloud-costs/imports/:importId` | platform:cloud-costs:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-costs/aws-cur.routes.ts:23` |
| `POST /api/v1/platform/cloud-costs/imports/manual-csv` | platform:cloud-costs:import | platform_admin | front fora de tela (shell/sessão) | 5 gravação(ões) | **nenhum** | `src/modules/cloud-costs/aws-cur.routes.ts:34` |
| `GET /api/v1/platform/cloud-costs/line-items` | platform:cloud-costs:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-costs/aws-cur.routes.ts:76` |
| `GET /api/v1/platform/cloud-costs/summary` | platform:cloud-costs:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-costs/aws-cur.routes.ts:87` |
| `GET /api/v1/platform/cloud-usage/summary` | platform:cloud-usage:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-usage/cloud-usage.routes.ts:12` |
| `GET /api/v1/platform/cloud-usage/tenants/:tenantId/summary` | platform:cloud-usage:read | platform_admin | tela web: /platform/tenants/:tenantId | — | — | `src/modules/cloud-usage/cloud-usage.routes.ts:23` |
| `GET /api/v1/platform/cloud-usage/tenants/:tenantId/daily` | platform:cloud-usage:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/cloud-usage/cloud-usage.routes.ts:35` |
| `GET /api/v1/platform/billing/additional-services` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:41` |
| `POST /api/v1/platform/billing/additional-services` | platform:billing:manage | platform_admin | nenhum consumidor web achado | 1 gravação(ões) | **nenhum** | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:50` |
| `PATCH /api/v1/platform/billing/additional-services/:code` | platform:billing:manage | platform_admin | nenhum consumidor web achado | 1 gravação(ões) | **nenhum** | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:59` |
| `GET /api/v1/platform/billing/plans` | platform:billing:read | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:69` |
| `GET /api/v1/platform/billing/plans/summary` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:85` |
| `GET /api/v1/platform/billing/plans/:planId` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:95` |
| `GET /api/v1/platform/billing/plans/:planId/versions` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:106` |
| `POST /api/v1/platform/billing/plans` | platform:billing:manage | platform_admin | nenhum consumidor web achado | 1 gravação(ões) | **nenhum** | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:116` |
| `PATCH /api/v1/platform/billing/plans/:planId` | platform:billing:manage | platform_admin | nenhum consumidor web achado | 1 gravação(ões) | **nenhum** | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:126` |
| `POST /api/v1/platform/billing/plans/:planId/versions` | platform:billing:manage | platform_admin | nenhum consumidor web achado | 5 gravação(ões) | checklist_template.yard_defaults_provisioned | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:140` |
| `GET /api/v1/platform/billing/tenants/:tenantId/subscription` | platform:billing:read | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:153` |
| `GET /api/v1/platform/billing/tenants/:tenantId/subscription/history` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:163` |
| `PUT /api/v1/platform/billing/tenants/:tenantId/subscription` | platform:billing:manage | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | 3 gravação(ões) | checklist_template.yard_defaults_provisioned | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:173` |
| `DELETE /api/v1/platform/billing/tenants/:tenantId/subscription` | platform:billing:manage | platform_admin | nenhum consumidor web achado | — | **nenhum** | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:186` |
| `GET /api/v1/platform/billing/tenants/:tenantId/usage` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/subscription-billing.platform.routes.ts:199` |
| `GET /api/v1/platform/billing/statements` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/statements/statements.platform.routes.ts:228` |
| `POST /api/v1/platform/billing/statements/close` | platform:billing:manage | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); 8 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/statements/statements.platform.routes.ts:239` |
| `GET /api/v1/platform/billing/statements/:statementId` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/statements/statements.platform.routes.ts:259` |
| `PATCH /api/v1/platform/billing/statements/:statementId/adjustment` | platform:billing:manage | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); 8 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/statements/statements.platform.routes.ts:279` |
| `POST /api/v1/platform/billing/statements/:statementId/reopen` | platform:billing:manage | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); 8 gravação(ões) | billing_outbox.charge_cancel_requested | `src/modules/subscription-billing/statements/statements.platform.routes.ts:297` |
| `POST /api/v1/platform/billing/statements/:statementId/payments` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(intent.enqueueOutbox); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate) (+10); 42 gravação(ões) | billing_outbox.charge_cancel_requested, billing_outbox.invoice_sweep_failed, impound.custody_event.appended | `src/modules/subscription-billing/statements/statements.platform.routes.ts:316` |
| `GET /api/v1/platform/billing/statements/:statementId/charges` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/statements/statements.platform.routes.ts:339` |
| `POST /api/v1/platform/billing/statements/:statementId/charge` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); outbox(this.channel!.outbox.enqueue); 1 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/statements/statements.platform.routes.ts:356` |
| `POST /api/v1/platform/billing/statements/:statementId/charge/cancel` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); outbox(this.channel!.outbox.enqueue); 1 gravação(ões) | billing_outbox.charge_cancel_requested | `src/modules/subscription-billing/statements/statements.platform.routes.ts:378` |
| `POST /api/v1/platform/billing/statements/:statementId/charge/cancel-unknown` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); outbox(this.channel!.outbox.enqueue); 1 gravação(ões) | billing_outbox.unknown_charge_cancel_requested | `src/modules/subscription-billing/statements/statements.platform.routes.ts:396` |
| `POST /api/v1/platform/billing/outbox/:id/confirm-cancelled` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.outbox.push); custodia(custodyEvent.create); financeiro(financialEntry.create); financeiro(financial_titles) (+5); 36 gravação(ões) | billing_outbox.cancel_confirmed_by_operator, billing_outbox.invoice_sweep_failed, impound.custody_event.appended | `src/modules/subscription-billing/statements/statements.platform.routes.ts:412` |
| `POST /api/v1/platform/billing/statements/:statementId/payments/:paymentId/reverse` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(intent.enqueueOutbox); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate) (+1); 8 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/statements/statements.platform.routes.ts:429` |
| `POST /api/v1/platform/billing/statements/:statementId/invoice` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(intent.enqueueOutbox); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate) (+1); 8 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/statements/statements.platform.routes.ts:451` |
| `GET /api/v1/platform/billing/invoices/backlog` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/statements/statements.platform.routes.ts:465` |
| `POST /api/v1/platform/billing/statements/:statementId/cancel` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); 8 gravação(ões) | billing_outbox.charge_cancel_requested | `src/modules/subscription-billing/statements/statements.platform.routes.ts:480` |
| `GET /api/v1/platform/billing/credits` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/statements/statements.platform.routes.ts:497` |
| `POST /api/v1/platform/billing/credits/:creditId/apply` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); 8 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/statements/statements.platform.routes.ts:509` |
| `POST /api/v1/platform/billing/credits/:creditId/write-off` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.channel!.outbox.enqueue); outbox(outbox.enqueue); outbox(outbox.skipPendingChargeCreate); outbox(outbox.skipChargeCreate); 8 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/statements/statements.platform.routes.ts:527` |
| `GET /api/v1/platform/billing/tenants/:tenantId/billing-profile` | platform:billing:read | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | — | — | `src/modules/subscription-billing/statements/statements.platform.routes.ts:544` |
| `PUT /api/v1/platform/billing/tenants/:tenantId/billing-profile` | platform:billing:manage | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | 2 gravação(ões) | subscription_billing_profile.updated | `src/modules/subscription-billing/statements/statements.platform.routes.ts:555` |
| `GET /api/v1/platform/billing/outbox` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/statements/statements.platform.routes.ts:583` |
| `POST /api/v1/platform/billing/outbox/:id/resolve` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.outbox.push); custodia(custodyEvent.create); financeiro(financialEntry.create); financeiro(financial_titles) (+5); 36 gravação(ões) | billing_outbox.invoice_sweep_failed, billing_outbox.resolved, impound.custody_event.appended | `src/modules/subscription-billing/statements/statements.platform.routes.ts:598` |
| `POST /api/v1/platform/billing/outbox/:id/retry` | platform:billing:settle | platform_admin | nenhum consumidor web achado | outbox(this.outbox.push); custodia(custodyEvent.create); financeiro(financialEntry.create); financeiro(financial_titles) (+5); 36 gravação(ões) | billing_outbox.invoice_sweep_failed, impound.custody_event.appended | `src/modules/subscription-billing/statements/statements.platform.routes.ts:614` |
| `GET /api/v1/platform/billing/providers` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/vault/vault.platform.routes.ts:80` |
| `GET /api/v1/platform/billing/providers/:provider` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/vault/vault.platform.routes.ts:89` |
| `PUT /api/v1/platform/billing/providers/:provider` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 2 gravação(ões) | billing_provider.settings_updated | `src/modules/subscription-billing/vault/vault.platform.routes.ts:98` |
| `PUT /api/v1/platform/billing/providers/:provider/credentials` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 3 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/vault/vault.platform.routes.ts:116` |
| `POST /api/v1/platform/billing/providers/:provider/test-connection` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 2 gravação(ões) | billing_provider.connection_tested | `src/modules/subscription-billing/vault/vault.platform.routes.ts:135` |
| `POST /api/v1/platform/billing/providers/:provider/register-webhook` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 2 gravação(ões) | billing_provider.webhook_register_failed, billing_provider.webhook_registered | `src/modules/subscription-billing/vault/vault.platform.routes.ts:165` |
| `POST /api/v1/platform/billing/providers/:provider/enable` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 2 gravação(ões) | billing_provider.enable_refused, billing_provider.enabled | `src/modules/subscription-billing/vault/vault.platform.routes.ts:201` |
| `POST /api/v1/platform/billing/providers/:provider/disable` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 2 gravação(ões) | billing_provider.disabled | `src/modules/subscription-billing/vault/vault.platform.routes.ts:235` |
| `POST /api/v1/platform/billing/vault/rotate` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 3 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/vault/vault.platform.routes.ts:257` |
| `GET /api/v1/platform/billing/providers/:provider/tariffs` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/vault/vault.platform.routes.ts:267` |
| `POST /api/v1/platform/billing/providers/:provider/tariffs` | platform:billing-providers:manage | platform_admin | nenhum consumidor web achado | 2 gravação(ões) | billing_provider.tariff_created | `src/modules/subscription-billing/vault/vault.platform.routes.ts:277` |
| `GET /api/v1/platform/billing/overview` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/overview/overview.routes.ts:22` |
| `GET /api/v1/platform/billing/fx-rates` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/fx-rates/fx-rates.routes.ts:19` |
| `PUT /api/v1/platform/billing/fx-rates/:month` | platform:billing:manage | platform_admin | front fora de tela (shell/sessão) | 2 gravação(ões) | platform_fx_rate.recorded | `src/modules/subscription-billing/fx-rates/fx-rates.routes.ts:25` |
| `GET /api/v1/platform/billing/economic-groups` | platform:billing:read | platform_admin | tela web: /platform/tenants | — | — | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:21` |
| `POST /api/v1/platform/billing/economic-groups` | platform:billing:manage ou platform:users:create_admin (condicional) | platform_admin | front fora de tela (shell/sessão) | 4 gravação(ões) | economic_group.manager_granted | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:26` |
| `GET /api/v1/platform/billing/economic-groups/:groupId` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:45` |
| `PATCH /api/v1/platform/billing/economic-groups/:groupId` | platform:billing:manage | platform_admin | front fora de tela (shell/sessão) | 2 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:50` |
| `DELETE /api/v1/platform/billing/economic-groups/:groupId` | platform:billing:manage | platform_admin | front fora de tela (shell/sessão) | 2 gravação(ões) | (nome dinâmico) | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:63` |
| `PUT /api/v1/platform/billing/economic-groups/:groupId/members` | platform:billing:manage | platform_admin | front fora de tela (shell/sessão) | acesso(user.updateMany); acesso(authSession.updateMany); 3 gravação(ões) | user.access_ended_group_exit | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:71` |
| `GET /api/v1/platform/billing/economic-groups/:groupId/history` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/economic-groups/economic-groups.routes.ts:91` |
| `GET /api/v1/platform/billing/economic-groups/:groupId/managers` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/economic-groups/economic-group-managers.routes.ts:14` |
| `POST /api/v1/platform/billing/economic-groups/:groupId/managers` | platform:users:create_admin | platform_admin | front fora de tela (shell/sessão) | 3 gravação(ões) | economic_group.manager_granted, economic_group.manager_revoked | `src/modules/subscription-billing/economic-groups/economic-group-managers.routes.ts:19` |
| `DELETE /api/v1/platform/billing/economic-groups/:groupId/managers/:managerId` | platform:users:create_admin | platform_admin | nenhum consumidor web achado | acesso(user.updateMany); acesso(authSession.updateMany); 2 gravação(ões) | economic_group.manager_revoked, user.access_ended_group_manager_revoked | `src/modules/subscription-billing/economic-groups/economic-group-managers.routes.ts:41` |
| `GET /api/v1/platform/billing/reconciliations` | platform:billing:read | platform_admin | tela web: /platform/billing | — | — | `src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.ts:14` |
| `GET /api/v1/platform/billing/reconciliations/:id` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.ts:29` |
| `POST /api/v1/platform/billing/reconciliations/:id/decision` | platform:billing:settle | platform_admin | tela web: /platform/billing | 2 gravação(ões) | **nenhum** | `src/modules/subscription-billing/providers/provider-reconciliation.platform.routes.ts:37` |
| `GET /api/v1/platform/overview` | platform:tenants:read | platform_admin | tela web: /platform/overview, /platform/tenants | — | — | `src/modules/platform/platform.routes.ts:146` |
| `GET /api/v1/platform/tenants/:tenantId/detail` | platform:tenants:read | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId, /platform/tenants/:tenantId/modules | — | — | `src/modules/platform/platform.routes.ts:161` |
| `GET /api/v1/platform/tenants` | platform:tenants:read | platform_admin | tela web: /platform/billing, /platform/tenants | — | — | `src/modules/platform/platform.routes.ts:185` |
| `POST /api/v1/platform/tenants` | platform:tenants:create | platform_admin | tela web: /platform/tenants | acesso(user.updateMany); acesso(authSession.updateMany); 14 gravação(ões) | auth.email.delivery_failed, auth.invitation.issued, checklist_template.yard_defaults_provisioned, economic_group.manager_granted, tenant.created, user.access_ended_group_exit, user.created | `src/modules/platform/platform.routes.ts:210` |
| `GET /api/v1/platform/tenants/:tenantId` | platform:tenants:read | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId, /platform/tenants/:tenantId/modules | — | — | `src/modules/platform/platform.routes.ts:228` |
| `PATCH /api/v1/platform/tenants/:tenantId` | platform:tenants:update | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | 2 gravação(ões) | **nenhum** | `src/modules/platform/platform.routes.ts:239` |
| `PATCH /api/v1/platform/tenants/:tenantId/status` | platform:tenants:suspend | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | acesso(authSession.updateMany); 2 gravação(ões) | (nome dinâmico) | `src/modules/platform/platform.routes.ts:256` |
| `GET /api/v1/platform/tenants/:tenantId/modules` | platform:tenants:read | platform_admin | tela web: /platform/tenants/:tenantId/modules | — | — | `src/modules/platform/platform.routes.ts:273` |
| `PATCH /api/v1/platform/tenants/:tenantId/modules` | platform:modules:manage | platform_admin | tela web: /platform/tenants/:tenantId/modules | 5 gravação(ões) | checklist_template.yard_defaults_provisioned, tenant.modules_changed | `src/modules/platform/platform.routes.ts:284` |
| `GET /api/v1/platform/tenants/:tenantId/fleet-access` | platform:tenants:read | platform_admin | tela web: /platform/tenants/:tenantId | — | — | `src/modules/platform/platform.routes.ts:302` |
| `PUT /api/v1/platform/tenants/:tenantId/fleet-access/:userId` | platform:modules:manage | platform_admin | tela web: /platform/tenants/:tenantId | — | **nenhum** | `src/modules/platform/platform.routes.ts:331` |
| `DELETE /api/v1/platform/tenants/:tenantId/fleet-access/:userId` | platform:modules:manage | platform_admin | tela web: /platform/tenants/:tenantId | — | **nenhum** | `src/modules/platform/platform.routes.ts:338` |
| `POST /api/v1/platform/tenants/:tenantId/admin-user` | platform:users:create_admin | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | 5 gravação(ões) | auth.email.delivery_failed, auth.invitation.issued, economic_group.manager_granted, user.created | `src/modules/platform/platform.routes.ts:345` |
| `POST /api/v1/platform/tenants/:tenantId/admin-user/:userId/invite` | platform:users:create_admin | platform_admin | tela web: /platform/tenants, /platform/tenants/:tenantId | 3 gravação(ões) | auth.email.delivery_failed, auth.invitation.issued | `src/modules/platform/platform.routes.ts:363` |
| `GET /api/v1/platform/tenants/:tenantId/payout-share-rate` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/platform/platform.routes.ts:430` |
| `GET /api/v1/platform/vehicle-margins` | platform:billing:read | platform_admin | nenhum consumidor web achado | — | — | `src/modules/platform/platform.routes.ts:486` |
| `GET /api/v1/me` | nenhuma | todos os 9 | tela web: /cadastros/filiais, /cadastros/guincheiros, /finance, /patios/liberacoes, /patios/patios, /patios/perfis, /users | — | — | `src/modules/auth/routes/me.routes.ts:38` |
| `GET /api/v1/me/tenants` | nenhuma | todos os 9 | tela web: /group, /select-context | — | — | `src/modules/auth/routes/me.routes.ts:100` |
| `GET /api/v1/me/vehicle-margins` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/auth/routes/me.routes.ts:134` |
| `PATCH /api/v1/users/me/personal-data` | nenhuma | todos os 9 | tela web: /users | acesso(user.update); acesso(users); 1 gravação(ões) | account.personal_data_duplicate_cpf, account.personal_data_updated | `src/modules/account/account.routes.ts:41` |
| `GET /api/v1/me/phone` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/account/account.routes.ts:52` |
| `GET /api/v1/me/account` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/account/account.routes.ts:62` |
| `GET /api/v1/me/preferences` | nenhuma | todos os 9 | tela web: /select-context | — | — | `src/modules/account/account.routes.ts:72` |
| `PATCH /api/v1/me/preferences` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | account.preferences_changed | `src/modules/account/account.routes.ts:82` |
| `GET /api/v1/me/photo` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/account/account.routes.ts:92` |
| `POST /api/v1/me/photo` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | account.photo_changed | `src/modules/account/account.routes.ts:102` |
| `DELETE /api/v1/me/photo` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | account.photo_removed | `src/modules/account/account.routes.ts:116` |
| `GET /api/v1/me/security` | nenhuma | todos os 9 | tela web: /change-password | — | — | `src/modules/account/account.routes.ts:125` |
| `GET /api/v1/me/sessions` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/account/account.routes.ts:135` |
| `POST /api/v1/me/sessions/revoke-others` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | acesso(authSession.updateMany) | account.other_sessions_revoked | `src/modules/account/account.routes.ts:145` |
| `POST /api/v1/me/sessions/:id/revoke` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | acesso(authSession.updateMany) | account.session_revoked | `src/modules/account/account.routes.ts:154` |
| `GET /api/v1/creation-requirements` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/creation-requirements/creation-requirements.routes.ts:35` |
| `GET /api/v1/sessions/access-history` | audit.read | platform_admin, tenant_admin, manager, auditor, support | tela web: /controle/usuarios/acessos, /users | — | — | `src/modules/auth/routes/session-admin.routes.ts:36` |
| `GET /api/v1/sessions` | sessions:read | platform_admin, tenant_admin, auditor | tela web: /controle/usuarios/sessoes, /users | — | — | `src/modules/auth/routes/session-admin.routes.ts:56` |
| `POST /api/v1/sessions/:id/revoke` | sessions:revoke | platform_admin, tenant_admin | tela web: /controle/usuarios/sessoes | acesso(authSession.updateMany) | auth.session.revoked | `src/modules/auth/routes/session-admin.routes.ts:75` |
| `GET /api/v1/mobile/bootstrap` | nenhuma | todos os 9 | app de campo (fora desta entrega) | — | — | `src/modules/mobile/mobile.routes.ts:100` |
| `POST /api/v1/mobile/sync/work-order-actions` | nenhuma | todos os 9 | app de campo (fora desta entrega) | aprovacao(openFieldApproval); notificacao(notifyDispatcher); tempo_real(publishDomainEvent); aprovacao(effects.openApproval) (+20); 16 gravação(ões) | approval.requested, checklist_run.collection_justification_recorded | `src/modules/mobile/mobile.routes.ts:203` |
| `GET /api/v1/mobile/yard-processes` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | app de campo (fora desta entrega) | — | — | `src/modules/mobile/mobile.routes.ts:216` |
| `GET /api/v1/mobile/yard-checklists/:processId/available` | impound:yard_checklist_create ou impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | app de campo (fora desta entrega) | — | — | `src/modules/mobile/mobile.routes.ts:227` |
| `POST /api/v1/mobile/sync/checklist-actions` | nenhuma | todos os 9 | app de campo (fora desta entrega) | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 11 gravação(ões) | checklist_run.collection_justification_recorded | `src/modules/mobile/mobile.routes.ts:235` |
| `POST /api/v1/mobile/sync/dispatch-actions` | field_dispatch:update | platform_admin, tenant_admin, manager, operator, field_technician | app de campo (fora desta entrega) | tempo_real(publishDomainEvent); despacho(fieldDispatch.updateManyAndReturn); tempo_real(publishFieldOpsRealtimeEvent); notificacao(notificationService.createNotification) (+12); 9 gravação(ões) | checklist_run.collection_justification_recorded | `src/modules/mobile/mobile.routes.ts:247` |
| `POST /api/v1/mobile/sync/inventory-actions` | nenhuma | todos os 9 | app de campo (fora desta entrega) | estoque(stockMovement.create); notificacao(scheduledNotification.create); notificacao(new PrismaScheduledNotificationRepository(tx).create); notificacao(this.notificationService.createManyNotifications) (+4); 3 gravação(ões) | **nenhum** | `src/modules/mobile/mobile.routes.ts:257` |
| `POST /api/v1/mobile/sync/evidence-actions` | nenhuma | todos os 9 | app de campo (fora desta entrega) | notificacao(scheduledNotification.create); notificacao(new PrismaScheduledNotificationRepository(tx).create); notificacao(this.notificationService.createManyNotifications); notificacao(scheduledNotification.updateMany) (+4); 4 gravação(ões) | **nenhum** | `src/modules/mobile/mobile.routes.ts:292` |
| `POST /api/v1/mobile/evidence-uploads` | nenhuma | todos os 9 | app de campo (fora desta entrega) | notificacao(scheduledNotification.create); notificacao(new PrismaScheduledNotificationRepository(tx).create); notificacao(this.notificationService.createManyNotifications); notificacao(scheduledNotification.updateMany) (+4); 4 gravação(ões) | evidence.upload.accepted, evidence.upload.index_failed, evidence.upload.orphan_object, evidence.upload.rejected, evidence.upload.replayed, evidence.upload.scan_failed, evidence.upload.storage_failed, evidence.upload.stored | `src/modules/mobile/mobile.routes.ts:301` |
| `POST /api/v1/mobile/telemetry` | nenhuma | todos os 9 | app de campo (fora desta entrega) | telemetria(telemetryEvent.createManyAndReturn) | telemetry.ingested | `src/modules/mobile/mobile.routes.ts:312` |
| `GET /api/v1/navigation/menu` | nenhuma | todos os 9 | tela web: /patios/processos, /patios/processos/:processId, /select-context, /users | — | — | `src/modules/navigation/navigation.routes.ts:34` |
| `POST /api/v1/notifications/scheduled` | notifications:create | platform_admin, tenant_admin, manager, operator | tela web: /controle/notificacoes, /notifications | notificacao(scheduledNotification.create); notificacao(new PrismaScheduledNotificationRepository(tx).create); notificacao(this.notificationService.createManyNotifications); notificacao(scheduledNotification.updateMany) (+3); 1 gravação(ões) | scheduled_notification.created | `src/modules/notifications/notification.routes.ts:46` |
| `GET /api/v1/notifications/scheduled` | notifications:create | platform_admin, tenant_admin, manager, operator | tela web: /notifications | — | — | `src/modules/notifications/notification.routes.ts:54` |
| `GET /api/v1/notifications/scheduled/central` | notifications:create | platform_admin, tenant_admin, manager, operator | tela web: /controle/notificacoes | — | — | `src/modules/notifications/notification.routes.ts:66` |
| `DELETE /api/v1/notifications/scheduled/central/:scheduledNotificationId` | notifications:create | platform_admin, tenant_admin, manager, operator | tela web: /controle/notificacoes | notificacao(scheduledNotificationNotFoundError); notificacao(scheduledNotification.updateManyAndReturn) | scheduled_notification.cancelled | `src/modules/notifications/notification.routes.ts:74` |
| `GET /api/v1/notifications/scheduled/:scheduledNotificationId` | notifications:create | platform_admin, tenant_admin, manager, operator | nenhum consumidor web achado | — | — | `src/modules/notifications/notification.routes.ts:82` |
| `DELETE /api/v1/notifications/scheduled/:scheduledNotificationId` | notifications:create | platform_admin, tenant_admin, manager, operator | tela web: /notifications | notificacao(scheduledNotificationNotFoundError); notificacao(scheduledNotification.updateManyAndReturn) | scheduled_notification.cancelled | `src/modules/notifications/notification.routes.ts:90` |
| `GET /api/v1/notifications` | notifications:read | todos os 9 | tela web: /notifications | — | — | `src/modules/notifications/notification.routes.ts:98` |
| `GET /api/v1/notifications/unread-count` | notifications:read | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/notifications/notification.routes.ts:106` |
| `POST /api/v1/notifications/fleet-alerts/run` | notifications:update | platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician | tela web: /notifications | notificacao(context.notificationService.createNotification); notificacao(notification.create); notificacao(new PrismaNotificationRepository(tx).create); notificacao(notification.createManyAndReturn) (+6); 3 gravação(ões) | notifications.fleet_alerts_ran | `src/modules/notifications/notification.routes.ts:117` |
| `POST /api/v1/notifications/:notificationId/read` | notifications:update | platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician | tela web: /notifications | notificacao(notification.updateManyAndReturn) | **nenhum** | `src/modules/notifications/notification.routes.ts:125` |
| `POST /api/v1/notifications/read-all` | notifications:update | platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician | tela web: /notifications | notificacao(notification.updateMany) | **nenhum** | `src/modules/notifications/notification.routes.ts:133` |
| `POST /api/v1/notifications/:notificationId/archive` | notifications:update | platform_admin, tenant_admin, manager, operator, finance, inventory, field_technician | tela web: /notifications | notificacao(notification.updateManyAndReturn) | **nenhum** | `src/modules/notifications/notification.routes.ts:141` |
| `GET /api/v1/tenant/checklist-components` | tenant_checklists:read | platform_admin, tenant_admin, manager, finance, inventory, field_technician, auditor, support | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | — | — | `src/modules/checklists/checklist.routes.ts:35` |
| `GET /api/v1/tenant/checklists` | tenant_checklists:read | platform_admin, tenant_admin, manager, finance, inventory, field_technician, auditor, support | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/checklists/checklist.routes.ts:43` |
| `POST /api/v1/tenant/checklists` | tenant_checklists:create | platform_admin, tenant_admin | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | 1 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:51` |
| `GET /api/v1/tenant/checklists/templates` | tenant_checklists:read | platform_admin, tenant_admin, manager, finance, inventory, field_technician, auditor, support | nenhum consumidor web achado | — | — | `src/modules/checklists/checklist.routes.ts:59` |
| `GET /api/v1/tenant/checklists/applicability` | tenant_checklists:read | platform_admin, tenant_admin, manager, finance, inventory, field_technician, auditor, support | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | — | — | `src/modules/checklists/checklist.routes.ts:68` |
| `POST /api/v1/tenant/checklists/applicability` | tenant_checklists:create | platform_admin, tenant_admin | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | 1 gravação(ões) | **nenhum** | `src/modules/checklists/checklist.routes.ts:76` |
| `PATCH /api/v1/tenant/checklists/applicability/:ruleId` | tenant_checklists:update | platform_admin, tenant_admin | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | 1 gravação(ões) | **nenhum** | `src/modules/checklists/checklist.routes.ts:84` |
| `GET /api/v1/tenant/checklists/:checklistId` | tenant_checklists:read | platform_admin, tenant_admin, manager, finance, inventory, field_technician, auditor, support | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | — | — | `src/modules/checklists/checklist.routes.ts:92` |
| `PATCH /api/v1/tenant/checklists/:checklistId` | tenant_checklists:update | platform_admin, tenant_admin | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | 3 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:100` |
| `DELETE /api/v1/tenant/checklists/:checklistId` | tenant_checklists:update | platform_admin, tenant_admin | front fora de tela (shell/sessão) | 1 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:108` |
| `POST /api/v1/tenant/checklists/:checklistId/publish` | tenant_checklists:publish | platform_admin, tenant_admin | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | 2 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:116` |
| `GET /api/v1/mobile/checklists/available` | checklist_runs:read ou checklist_runs:create | todos os 9 | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | — | — | `src/modules/checklists/checklist.routes.ts:124` |
| `GET /api/v1/mobile/checklists/:checklistId/render` | checklist_runs:read ou checklist_runs:create | todos os 9 | tela web: /operations/checklists/vistoria/:runId | — | — | `src/modules/checklists/checklist.routes.ts:132` |
| `GET /api/v1/checklist-runs/overview` | checklist_runs:read | todos os 9 | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId | — | — | `src/modules/checklists/checklist.routes.ts:141` |
| `GET /api/v1/checklist-runs/:runId/overview` | checklist_runs:read | todos os 9 | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId, /patios/processos/:processId | — | — | `src/modules/checklists/checklist.routes.ts:150` |
| `GET /api/v1/mobile/checklist-runs` | checklist_runs:read | todos os 9 | app de campo (fora desta entrega) | — | — | `src/modules/checklists/checklist.routes.ts:162` |
| `POST /api/v1/mobile/checklist-runs` | checklist_runs:create ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, operator | tela web: /operations/checklists/vistoria/:runId | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 4 gravação(ões) | checklist_run.collection_justification_recorded | `src/modules/checklists/checklist.routes.ts:170` |
| `PATCH /api/v1/mobile/checklist-runs/:runId` | checklist_runs:update ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/checklists/vistoria/:runId | 3 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:178` |
| `POST /api/v1/mobile/checklist-runs/:runId/attachments` | checklist_runs:update ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/checklists/vistoria/:runId | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 2 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:186` |
| `GET /api/v1/mobile/checklist-runs/:runId/attachments/:attachmentId/download` | checklist_runs:read | todos os 9 | tela web: /operations/checklists, /operations/checklists/montagem/:checklistId, /operations/checklists/vistoria/:runId, /patios/processos/:processId | — | — | `src/modules/checklists/checklist.routes.ts:194` |
| `POST /api/v1/mobile/checklist-runs/:runId/markers` | checklist_runs:update ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/checklists/vistoria/:runId | 1 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:202` |
| `POST /api/v1/mobile/checklist-runs/:runId/collection-justification` | checklist_runs:update ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/checklists/vistoria/:runId | — | checklist_run.collection_justification_recorded | `src/modules/checklists/checklist.routes.ts:211` |
| `POST /api/v1/mobile/checklist-runs/:runId/complete` | checklist_runs:complete ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/checklists/vistoria/:runId | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 3 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:219` |
| `POST /api/v1/mobile/checklist-runs/:runId/reopen` | checklist_runs:reopen | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 4 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:232` |
| `GET /api/v1/mobile/checklist-runs/:runId/comparison` | checklist_runs:read | todos os 9 | tela web: /operations/checklists/vistoria/:runId | — | — | `src/modules/checklists/checklist.routes.ts:240` |
| `POST /api/v1/mobile/checklist-runs/:runId/divergence` | checklist_runs:update ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/checklists/vistoria/:runId | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 4 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:248` |
| `POST /api/v1/mobile/checklist-runs/:runId/acknowledgement` | checklist_runs:acknowledge ou checklist_runs:execute_collection_exception | platform_admin, tenant_admin, manager, field_technician | tela web: /operations/checklists/vistoria/:runId | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 4 gravação(ões) | (nome dinâmico) | `src/modules/checklists/checklist.routes.ts:256` |
| `GET /api/v1/operations/field-events/health` | field_location:read | platform_admin, tenant_admin, manager, operator, auditor | nenhum consumidor web achado | — | — | `src/modules/field-ops-realtime/field-ops-realtime.routes.ts:24` |
| `GET /api/v1/operations/field-events/stream` | field_location:read | platform_admin, tenant_admin, manager, operator, auditor | tela web: /operations/dispatches, /operations/map | — | — | `src/modules/field-ops-realtime/field-ops-realtime.routes.ts:43` |
| `POST /api/v1/mobile/field-locations` | field_location:send | platform_admin, tenant_admin, operator, field_technician | app de campo (fora desta entrega) | telemetria(fieldOperatorLocation.create); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 1 gravação(ões) | field_location.recorded | `src/modules/field-location/field-location.routes.ts:37` |
| `POST /api/v1/mobile/location-consent` | field_location:send | platform_admin, tenant_admin, operator, field_technician | app de campo (fora desta entrega) | 1 gravação(ões) | (nome dinâmico) | `src/modules/field-location/field-location.routes.ts:45` |
| `POST /api/v1/mobile/location-consent/revoke` | nenhuma | todos os 9 | app de campo (fora desta entrega) | 1 gravação(ões) | permission.denied | `src/modules/field-location/field-location.routes.ts:53` |
| `GET /api/v1/field-locations/latest` | field_location:read | platform_admin, tenant_admin, manager, operator, auditor | tela web: /dashboard, /dispatch/console, /field-operators, /operations/dispatches, /operations/map | — | — | `src/modules/field-location/field-location.routes.ts:61` |
| `GET /api/v1/field-locations/history` | field_location:history | platform_admin, tenant_admin, manager, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/field-location/field-location.routes.ts:69` |
| `POST /api/v1/operations/map/routes` | field_location:read ou work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /operations/map | — | **nenhum** | `src/modules/geo-routing/geo-routing.routes.ts:20` |
| `GET /api/v1/work-orders/:workOrderId/route` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/geo-routing/geo-routing.routes.ts:27` |
| `GET /api/v1/work-orders/vehicle-options` | work_orders:create ou work_orders:assign ou field_dispatch:create | platform_admin, tenant_admin, manager, operator | tela web: /work-orders/new | — | — | `src/modules/vehicles/vehicle-options.routes.ts:13` |
| `GET /api/v1/approvals/pending` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /approvals, /dashboard, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-orders/work-order.routes.ts:81` |
| `GET /api/v1/approvals/:approvalId` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /approvals/:approvalId | — | — | `src/modules/work-orders/work-order.routes.ts:89` |
| `POST /api/v1/approvals/:approvalId/approve` | work_orders:approve | platform_admin, tenant_admin, manager | tela web: /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId | notificacao(this.notifyDecision); aprovacao(operationalApproval.updateManyAndReturn); notificacao(this.notifications.createNotification); notificacao(notification.create) (+8); 3 gravação(ões) | approval.approved, approval.rejected, approval.self_decision_denied | `src/modules/work-orders/work-order.routes.ts:98` |
| `POST /api/v1/approvals/:approvalId/reject` | work_orders:approve | platform_admin, tenant_admin, manager | tela web: /approvals, /approvals/:approvalId, /work-orders, /work-orders/:workOrderId | notificacao(this.notifyDecision); aprovacao(operationalApproval.updateManyAndReturn); notificacao(this.notifications.createNotification); notificacao(notification.create) (+8); 3 gravação(ões) | approval.approved, approval.rejected, approval.self_decision_denied | `src/modules/work-orders/work-order.routes.ts:106` |
| `GET /api/v1/work-orders` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /dashboard, /dispatch/console, /field-operators, /inventory, /inventory/:id, /operations/dispatches, /operations/map, /operations/quotes, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-orders/work-order.routes.ts:114` |
| `POST /api/v1/work-orders` | work_orders:create | platform_admin, tenant_admin, manager, operator | tela web: /work-orders/new | timeline_os(workOrderEvent.create); 1 gravação(ões) | work_order.created | `src/modules/work-orders/work-order.routes.ts:122` |
| `POST /api/v1/work-orders/field-vehicle/resolve-qr` | nenhuma | todos os 9 | nenhum consumidor web achado | — | **nenhum** | `src/modules/work-orders/work-order.routes.ts:130` |
| `GET /api/v1/work-orders/:workOrderId/authority-removal-photos` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/work-orders/work-order.routes.ts:168` |
| `GET /api/v1/work-orders/:workOrderId/authority-removal-photos/:photoRef` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/work-orders/work-order.routes.ts:169` |
| `GET /api/v1/work-orders/options/yards` | work_orders:create ou service_quotes:approve ou service_quotes:create ou service_quotes:update | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId, /work-orders/new | — | — | `src/modules/work-orders/work-order.routes.ts:172` |
| `GET /api/v1/work-orders/:workOrderId` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /dashboard, /operations/dispatches, /operations/quotes, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-orders/work-order.routes.ts:180` |
| `GET /api/v1/work-orders/:workOrderId/fleet-cost` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/work-orders/work-order.routes.ts:188` |
| `PATCH /api/v1/work-orders/:workOrderId` | work_orders:update | platform_admin, tenant_admin, manager, operator, field_technician | front fora de tela (shell/sessão) | timeline_os(workOrderEvent.create); 1 gravação(ões) | work_order.updated | `src/modules/work-orders/work-order.routes.ts:196` |
| `PATCH /api/v1/work-orders/:workOrderId/yard` | work_orders:update | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders, /work-orders/:workOrderId | notificacao(notifications.createManyIfAbsent); notificacao(notification.createManyAndReturn); timeline_os(workOrderEvent.create); 3 gravação(ões) | work_order.yard_changed | `src/modules/work-orders/work-order.routes.ts:205` |
| `PATCH /api/v1/work-orders/:workOrderId/status` | work_orders:status | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders | tempo_real(publishDomainEvent); aprovacao(this.approvals.request); timeline_os(workOrderEvent.create); tempo_real(publishFieldOpsRealtimeEvent) (+3); 3 gravação(ões) | approval.requested | `src/modules/work-orders/work-order.routes.ts:213` |
| `PATCH /api/v1/work-orders/:workOrderId/mileage` | work_orders:mileage_correct | platform_admin, tenant_admin, manager, operator | tela web: /work-orders, /work-orders/:workOrderId | timeline_os(workOrderEvent.create); 1 gravação(ões) | work_order.mileage_updated | `src/modules/work-orders/work-order.routes.ts:227` |
| `PATCH /api/v1/work-orders/:workOrderId/checklists` | field_dispatch:create | platform_admin, tenant_admin, manager, operator | tela web: /work-orders, /work-orders/:workOrderId | timeline_os(workOrderEvent.create); 1 gravação(ões) | work_order.checklists_adjusted | `src/modules/work-orders/work-order.routes.ts:240` |
| `POST /api/v1/work-orders/:workOrderId/cancel` | work_orders:cancel | platform_admin, tenant_admin, manager | tela web: /work-orders, /work-orders/:workOrderId | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); aprovacao(this.approvals.request); financeiro(workOrderFinancialItem.updateMany) (+4); 3 gravação(ões) | approval.requested, work_order.cancelled | `src/modules/work-orders/work-order.routes.ts:256` |
| `POST /api/v1/work-orders/:workOrderId/duplicate` | work_orders:create | platform_admin, tenant_admin, manager, operator | tela web: /work-orders, /work-orders/:workOrderId | timeline_os(workOrderEvent.create); 2 gravação(ões) | work_order.duplicated | `src/modules/work-orders/work-order.routes.ts:265` |
| `POST /api/v1/work-orders/:workOrderId/assign` | work_orders:assign | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | timeline_os(workOrderEvent.create); 2 gravação(ões) | work_order.assigned | `src/modules/work-orders/work-order.routes.ts:273` |
| `GET /api/v1/work-orders/:workOrderId/timeline` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-orders/work-order.routes.ts:281` |
| `GET /api/v1/work-orders/:workOrderId/attachments` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-orders/work-order.routes.ts:294` |
| `POST /api/v1/work-orders/:workOrderId/attachments` | work_orders:create ou work_orders:update | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | work_order.attachment_uploaded | `src/modules/work-orders/work-order.routes.ts:301` |
| `GET /api/v1/work-orders/:workOrderId/attachments/:attachmentId/download` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-orders/work-order.routes.ts:308` |
| `DELETE /api/v1/work-orders/:workOrderId/attachments/:attachmentId` | work_orders:update | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | work_order.attachment_deleted | `src/modules/work-orders/work-order.routes.ts:315` |
| `GET /api/v1/work-orders/:workOrderId/evidences` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/work-orders/work-order.routes.ts:329` |
| `GET /api/v1/work-orders/:workOrderId/evidences/:evidenceId/download` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/work-orders/work-order.routes.ts:338` |
| `POST /api/v1/work-orders/:workOrderId/geocode` | work_orders:update | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/map, /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | work_order.geocoded | `src/modules/work-orders/work-order.routes.ts:347` |
| `POST /api/v1/work-orders/:workOrderId/geocode-destination` | work_orders:update | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | work_order.destination_geocoded | `src/modules/work-orders/work-order.routes.ts:356` |
| `GET /api/v1/work-orders/:workOrderId/map-start-points` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-orders/work-order.routes.ts:366` |
| `GET /api/v1/legacy-archive/records` | nenhuma | todos os 9 | tela web: /finance, /legacy-archive/access-log, /legacy-archive/media | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:49` |
| `GET /api/v1/legacy-archive/summary` | nenhuma | todos os 9 | tela web: /finance, /legacy-archive/access-log, /legacy-archive/media | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:51` |
| `GET /api/v1/legacy-archive/media-counters` | legacy_archive:read ou legacy_archive:read_yard | platform_admin, tenant_admin, manager, operator, finance, auditor | tela web: /legacy-archive/access-log, /legacy-archive/media | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:53` |
| `GET /api/v1/legacy-archive/records/:recordId` | nenhuma | todos os 9 | tela web: /legacy-archive/access-log, /legacy-archive/media, /legacy-import/holds | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:55` |
| `GET /api/v1/legacy-archive/records/:recordId/attachments` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:57` |
| `GET /api/v1/legacy-archive/records/:recordId/attachments/:attachmentId/file` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:58` |
| `GET /api/v1/legacy-archive/payouts` | nenhuma | todos os 9 | tela web: /patios/patios/:yardId | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:68` |
| `GET /api/v1/legacy-archive/payouts/:groupId` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:69` |
| `GET /api/v1/legacy-archive/processes/:processId/inspections` | nenhuma | todos os 9 | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:73` |
| `GET /api/v1/legacy-archive/processes/:processId/media` | nenhuma | todos os 9 | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:76` |
| `GET /api/v1/legacy-archive/processes/:processId/media/:attachmentId/file` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:78` |
| `GET /api/v1/legacy-archive/export` | legacy_archive:read ou legacy_archive:export | platform_admin, tenant_admin, manager, operator, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:80` |
| `GET /api/v1/impound-processes/:processId/legacy-photos` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:89` |
| `GET /api/v1/impound-processes/:processId/legacy-photos/:photoId/file` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/legacy-archive/legacy-archive.routes.ts:90` |
| `POST /api/v1/approvals/legacy-archive-exports` | legacy_archive:read ou legacy_archive:export | platform_admin, tenant_admin, manager, operator, finance, auditor | nenhum consumidor web achado | aprovacao(controller.requestExportApproval); aprovacao(service.requestExportApproval); aprovacao((await this.resolveApprovalService()).request); aprovacao(operationalApproval.createManyAndReturn) (+9); 3 gravação(ões) | approval.requested, permission.denied | `src/modules/legacy-archive/legacy-archive.routes.ts:92` |
| `POST /api/v1/approvals/legacy-archive-promotions` | nenhuma | todos os 9 | nenhum consumidor web achado | aprovacao(promotionController.requestApproval); aprovacao(service.requestInclusionApproval); aprovacao(service.requestPromotionApproval); aprovacao((await this.resolveApprovalService()).request) (+10); 3 gravação(ões) | approval.requested | `src/modules/legacy-archive/legacy-archive.routes.ts:108` |
| `POST /api/v1/legacy-archive/records/:recordId/promotions` | nenhuma | todos os 9 | nenhum consumidor web achado | custodia(custodyEvent.create); financeiro(processCharge.create); 6 gravação(ões) | impound.custody_event.appended, legacy_archive.inclusion.completed, legacy_archive.promotion.completed | `src/modules/legacy-archive/legacy-archive.routes.ts:113` |
| `GET /api/v1/reports/monthly-authority-information` | reports:read ou reports:money:read | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:33` |
| `GET /api/v1/reports/monthly-authority-information/export` | reports:read ou reports:money:read ou reports:export | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:37` |
| `GET /api/v1/reports/monthly-authority-information/exports/:exportJobId` | reports:read ou reports:money:read ou reports:export | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:41` |
| `GET /api/v1/reports/billing` | reports:read ou reports:money:read | todos os 9 | tela web: /relatorios/faturamento | — | — | `src/modules/reports/report.routes.ts:46` |
| `GET /api/v1/reports/billing/export` | reports:read ou reports:money:read ou reports:export | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:50` |
| `GET /api/v1/reports/billing/exports/:exportJobId` | reports:read ou reports:money:read ou reports:export | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:53` |
| `GET /api/v1/reports/scopes` | reports:read ou reports:yard_removals | todos os 9 | tela web: /finance, /relatorios/estoque, /relatorios/faturamento | — | — | `src/modules/reports/report.routes.ts:55` |
| `GET /api/v1/reports/cash-flow-projection` | reports:read ou reports:money:read | todos os 9 | tela web: /finance | — | — | `src/modules/reports/report.routes.ts:56` |
| `GET /api/v1/reports/cash-flow-projection/items` | reports:read ou reports:money:read | todos os 9 | tela web: /finance | — | — | `src/modules/reports/report.routes.ts:58` |
| `GET /api/v1/reports/financial-titles` | reports:read ou reports:money:read | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:59` |
| `GET /api/v1/reports/stock` | reports:read ou reports:money:read | todos os 9 | tela web: /relatorios/estoque | — | — | `src/modules/reports/report.routes.ts:61` |
| `GET /api/v1/reports/financial-titles/export` | reports:read ou reports:money:read ou reports:export | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:62` |
| `GET /api/v1/reports/exports/:exportJobId` | reports:read ou reports:money:read ou reports:export | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:63` |
| `GET /api/v1/reports/process-movements` | reports:read ou reports:yard_in_out | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:66` |
| `GET /api/v1/reports/process-movements/export` | reports:read ou reports:export | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:67` |
| `GET /api/v1/reports/process-movements/exports/:exportJobId` | reports:read ou reports:export | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:68` |
| `GET /api/v1/reports/removals` | reports:read ou reports:yard_removals | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/reports/report.routes.ts:70` |
| `GET /api/v1/reports/removals/export` | reports:read ou reports:export | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:71` |
| `GET /api/v1/reports/removals/exports/:exportJobId` | reports:read ou reports:export | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:72` |
| `GET /api/v1/reports/release-queue/export` | reports:read ou reports:export ou impound:read | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:73` |
| `GET /api/v1/reports/release-queue/exports/:exportJobId` | reports:read ou reports:export ou impound:read | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:76` |
| `GET /api/v1/reports/notification-edicts/monthly` | impound:notice_edict | tenant_admin, manager | tela web: /relatorios/edital-notificacao | — | — | `src/modules/reports/report.routes.ts:81` |
| `GET /api/v1/reports/notification-edicts/monthly/pdf` | impound:notice_edict | tenant_admin, manager | tela web: /relatorios/edital-notificacao | — | — | `src/modules/reports/report.routes.ts:84` |
| `GET /api/v1/reports/notification-edicts` | reports:read ou impound:notice_edict | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:94` |
| `GET /api/v1/reports/notification-edicts/print` | reports:read ou reports:export ou impound:notice_edict | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/reports/report.routes.ts:98` |
| `GET /api/v1/legacy-import/user-reactivations` | nenhuma | todos os 9 | tela web: /legacy-import/holds | — | — | `src/modules/legacy-import/legacy-user-reactivation.routes.ts:45` |
| `GET /api/v1/legacy-import/user-reactivations/:reconciliationId` | nenhuma | todos os 9 | tela web: /legacy-import/holds | — | — | `src/modules/legacy-import/legacy-user-reactivation.routes.ts:50` |
| `POST /api/v1/legacy-import/user-reactivations/:reconciliationId/approve` | nenhuma | todos os 9 | tela web: /legacy-import/holds | acesso(userRoleAssignment.createMany); acesso(user.updateMany); acesso(user.create); 3 gravação(ões) | legacy_import.user_reactivation_approved, legacy_import.user_reactivation_invitation, permission.denied | `src/modules/legacy-import/legacy-user-reactivation.routes.ts:55` |
| `POST /api/v1/legacy-import/user-reactivations/:reconciliationId/resend-invitation` | nenhuma | todos os 9 | tela web: /legacy-import/holds | — | legacy_import.user_reactivation_invitation, permission.denied | `src/modules/legacy-import/legacy-user-reactivation.routes.ts:71` |
| `GET /api/v1/legacy-import/user-reactivation-acceptance/:batchId` | legacy_import:read_reconciliation | platform_admin, tenant_admin, finance | nenhum consumidor web achado | — | — | `src/modules/legacy-import/legacy-user-reactivation.routes.ts:80` |
| `POST /api/v1/legacy-import/holds/:issueId/complete` | legacy_import:hold_resolve | platform_admin, tenant_admin | nenhum consumidor web achado | 3 gravação(ões) | legacy_import.issue.complete_after_decision, legacy_import.issue.decided, permission.denied, yard.financial_account_changed | `src/modules/legacy-import/legacy-import-issues.routes.ts:33` |
| `GET /api/v1/legacy-import/issues` | legacy_import:read ou legacy_import:read_holds | platform_admin, tenant_admin, finance | tela web: /legacy-import/holds | — | — | `src/modules/legacy-import/legacy-import-issues.routes.ts:53` |
| `POST /api/v1/legacy-import/issues/:issueId/resolve` | legacy_import:read ou legacy_import:read_holds ou legacy_import:hold_resolve | platform_admin, tenant_admin, finance | tela web: /legacy-import/holds | 1 gravação(ões) | legacy_import.issue.decided | `src/modules/legacy-import/legacy-import-issues.routes.ts:59` |
| `POST /api/v1/legacy-import/run` | nenhuma | todos os 9 | nenhum consumidor web achado | — | permission.denied | `src/modules/legacy-import/legacy-import-run.routes.ts:61` |
| `POST /api/v1/legacy-import/media-uploads` | nenhuma | todos os 9 | nenhum consumidor web achado | 2 gravação(ões) | **nenhum** | `src/modules/legacy-import/legacy-media-upload.routes.ts:45` |
| `GET /api/v1/legacy-import/batches/:batchId/reconciliation` | legacy_import:read ou legacy_import:read_reconciliation | platform_admin, tenant_admin, finance | nenhum consumidor web achado | — | — | `src/modules/legacy-import/reconciliation.routes.ts:26` |
| `POST /api/v1/legacy-import/batches/:batchId/reconciliation/m10` | legacy_import:write ou legacy_import:read_reconciliation | platform_admin, tenant_admin, finance | nenhum consumidor web achado | 2 gravação(ões) | **nenhum** | `src/modules/legacy-import/reconciliation.routes.ts:32` |
| `GET /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId` | legacy_import:read | platform_admin, tenant_admin, finance | nenhum consumidor web achado | — | — | `src/modules/legacy-import/rollback.routes.ts:28` |
| `POST /api/v1/legacy-import/batches/:batchId/rollback/:rollbackId/execute-before-open` | platform:legacy-import:run | platform_admin | nenhum consumidor web achado | — | **nenhum** | `src/modules/legacy-import/rollback.routes.ts:41` |
| `GET /api/v1/dashboard/summary` | dashboard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor, support | tela web: /dashboard, /dispatch/console | — | — | `src/modules/dashboard/dashboard.routes.ts:29` |
| `GET /api/v1/customers` | customers:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /cadastros/clientes, /finance, /operations/quotes, /work-orders/new | — | — | `src/modules/customers/customer.routes.ts:29` |
| `POST /api/v1/customers` | customers:create | platform_admin, tenant_admin, manager | tela web: /cadastros/clientes, /work-orders/new | 1 gravação(ões) | customer.created | `src/modules/customers/customer.routes.ts:37` |
| `GET /api/v1/customers/:customerId` | customers:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /cadastros/clientes | — | — | `src/modules/customers/customer.routes.ts:45` |
| `PATCH /api/v1/customers/:customerId` | customers:update | platform_admin, tenant_admin, manager | tela web: /cadastros/clientes, /work-orders/new | 1 gravação(ões) | customer.deactivated, customer.updated | `src/modules/customers/customer.routes.ts:53` |
| `GET /api/v1/parties/authorized-transporters` | parties:screen_authorized_transporters | platform_admin, tenant_admin | front fora de tela (shell/sessão) | — | — | `src/modules/parties/party.routes.ts:20` |
| `POST /api/v1/parties/authorized-transporters` | parties:screen_authorized_transporters | platform_admin, tenant_admin | front fora de tela (shell/sessão) | 1 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/legal-entities/organization` | organization_legal:manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/parties/party.routes.ts:20` |
| `PUT /api/v1/parties/legal-entities/organization/:partyId` | organization_legal:manage | platform_admin, tenant_admin | nenhum consumidor web achado | 3 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/:partyId/bank-accounts` | parties:bank_account_manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/parties/party.routes.ts:20` |
| `POST /api/v1/parties/:partyId/bank-accounts` | parties:bank_account_manage | platform_admin, tenant_admin | nenhum consumidor web achado | 2 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `POST /api/v1/parties/bank-accounts/:accountId/confirm` | parties:bank_account_manage | platform_admin, tenant_admin | nenhum consumidor web achado | 3 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/bank-accounts/:accountId/events` | parties:bank_account_manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties` | parties:read | platform_admin, tenant_admin, manager | nenhum consumidor web achado | — | — | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/registry` | parties:read | platform_admin, tenant_admin, manager | tela web: /cadastros/pessoas | — | — | `src/modules/parties/party.routes.ts:20` |
| `POST /api/v1/parties/registry/search` | parties:read | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/registry/preferences` | parties:read | platform_admin, tenant_admin, manager | tela web: /cadastros/pessoas | — | — | `src/modules/parties/party.routes.ts:20` |
| `PUT /api/v1/parties/registry/preferences` | parties:read | platform_admin, tenant_admin, manager | tela web: /cadastros/pessoas | acesso(users) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/process-filters/preferences` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos | — | — | `src/modules/parties/party.routes.ts:20` |
| `PUT /api/v1/parties/process-filters/preferences` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos | acesso(users) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `POST /api/v1/parties` | parties:create | platform_admin, tenant_admin | tela web: /cadastros/pessoas | 1 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/external-lookups/me` | parties:external_lookup | platform_admin, tenant_admin, manager, operator | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/external-lookups/limits` | tenant_settings:update | platform_admin, tenant_admin | tela web: /administrator/settings | — | — | `src/modules/parties/party.routes.ts:20` |
| `PUT /api/v1/parties/external-lookups/limits/:userId` | tenant_settings:update | platform_admin, tenant_admin | tela web: /administrator/settings | 2 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `POST /api/v1/impound-processes/:processId/external-owner-lookup` | parties:external_lookup | platform_admin, tenant_admin, manager, operator | tela web: /patios/patios/:yardId, /patios/processos/:processId | 7 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/impound-processes/:processId/external-owner-lookups` | parties:external_lookup | platform_admin, tenant_admin, manager, operator | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/parties/party.routes.ts:20` |
| `POST /api/v1/impound-processes/:processId/external-vehicle-lookup` | parties:external_lookup | platform_admin, tenant_admin, manager, operator | tela web: /patios/processos/:processId | custodia(custodyEvent.create); 6 gravação(ões) | impound.custody_event.appended | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/impound-processes/:processId/external-vehicle-lookups` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos/:processId | — | — | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/:partyId/personal-data` | parties:read_personal | platform_admin, tenant_admin, manager | tela web: /cadastros/pessoas | — | — | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/parties/:partyId` | parties:read | platform_admin, tenant_admin, manager | tela web: /cadastros/pessoas | — | — | `src/modules/parties/party.routes.ts:20` |
| `PATCH /api/v1/parties/:partyId` | parties:update | platform_admin, tenant_admin | tela web: /cadastros/pessoas | 7 gravação(ões) | **nenhum** | `src/modules/parties/party.routes.ts:20` |
| `GET /api/v1/impound-processes/:processId/parties` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/parties/process-party.routes.ts:24` |
| `GET /api/v1/impound-processes/:processId/parties/insights` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/parties/process-party.routes.ts:25` |
| `POST /api/v1/impound-processes/:processId/parties` | impound:update | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | 2 gravação(ões) | (nome dinâmico) | `src/modules/parties/process-party.routes.ts:26` |
| `POST /api/v1/impound-processes/:processId/parties/:roleId/end` | impound:update | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | **nenhum** | `src/modules/parties/process-party.routes.ts:27` |
| `GET /api/v1/impound-processes/:processId/exit-documents/prints` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos/:processId | — | — | `src/modules/parties/process-document.routes.ts:30` |
| `GET /api/v1/impound-processes/:processId/exit-documents/:documentType` | release:process | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | — | — | `src/modules/parties/process-document.routes.ts:31` |
| `POST /api/v1/impound-processes/:processId/exit-documents/:documentType/prints` | release:process | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | 1 gravação(ões) | (nome dinâmico) | `src/modules/parties/process-document.routes.ts:33` |
| `PATCH /api/v1/parties/:partyId/address` | parties:update_address | platform_admin, tenant_admin | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | 7 gravação(ões) | **nenhum** | `src/modules/parties/party-address.routes.ts:15` |
| `GET /api/v1/billing/subscription` | billing:read | platform_admin, tenant_admin, manager, finance, auditor, support | tela web: /administrator/subscription | — | — | `src/modules/subscription-billing/subscription-billing.tenant.routes.ts:64` |
| `GET /api/v1/billing/subscription/additional-services` | billing:read | platform_admin, tenant_admin, manager, finance, auditor, support | tela web: /administrator/subscription | — | — | `src/modules/subscription-billing/subscription-billing.tenant.routes.ts:72` |
| `POST /api/v1/billing/subscription/additional-service-requests` | billing:read ou tenant_settings:update | platform_admin, tenant_admin, manager, finance, auditor, support | nenhum consumidor web achado | — | **nenhum** | `src/modules/subscription-billing/subscription-billing.tenant.routes.ts:80` |
| `GET /api/v1/vehicles` | vehicles:read ou screen:registry.vehicles | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /inventory, /inventory/:id | — | — | `src/modules/vehicles/vehicle.routes.ts:30` |
| `POST /api/v1/vehicles` | vehicles:create ou screen:registry.vehicles | platform_admin, tenant_admin, manager | tela web: /work-orders/new | 1 gravação(ões) | vehicle.created | `src/modules/vehicles/vehicle.routes.ts:39` |
| `GET /api/v1/vehicles/:vehicleId` | vehicles:read ou screen:registry.vehicles | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/vehicles/vehicle.routes.ts:48` |
| `PATCH /api/v1/vehicles/:vehicleId` | vehicles:update ou screen:registry.vehicles | platform_admin, tenant_admin, manager | tela web: /work-orders/new | 1 gravação(ões) | vehicle.deactivated, vehicle.updated | `src/modules/vehicles/vehicle.routes.ts:57` |
| `GET /api/v1/fuel-logs` | fuel_logs:read ou screen:fleet.fuel | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fuel-logs/fuel-log.routes.ts:31` |
| `POST /api/v1/fuel-logs` | fuel_logs:create ou screen:fleet.fuel | platform_admin, tenant_admin, manager, operator, field_technician | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create); financeiro(financialEntry.create) (+2); 1 gravação(ões) | fuel_log.created | `src/modules/fuel-logs/fuel-log.routes.ts:40` |
| `GET /api/v1/fuel-logs/summary` | fuel_logs:read ou screen:fleet.fuel | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/fuel-logs/fuel-log.routes.ts:49` |
| `GET /api/v1/fuel-logs/payable-review` | fuel_logs:read ou screen:fleet.fuel | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fuel-logs/fuel-log.routes.ts:58` |
| `GET /api/v1/fuel-logs/fleet-consumption` | fuel_logs:read ou screen:fleet.fuel | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/fuel-logs/fuel-log.routes.ts:67` |
| `POST /api/v1/fuel-logs/payable-review` | fuel_logs:read ou screen:fleet.fuel ou financial_titles:create | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create); estoque(stockMovement.create) | **nenhum** | `src/modules/fuel-logs/fuel-log.routes.ts:76` |
| `GET /api/v1/fuel-logs/:fuelLogId` | fuel_logs:read ou screen:fleet.fuel | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fuel-logs/fuel-log.routes.ts:86` |
| `PATCH /api/v1/fuel-logs/:fuelLogId` | fuel_logs:update ou screen:fleet.fuel | platform_admin, tenant_admin, manager, operator, field_technician | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create); estoque(stockMovement.create); 1 gravação(ões) | fuel_log.deactivated, fuel_log.updated | `src/modules/fuel-logs/fuel-log.routes.ts:95` |
| `POST /api/v1/fuel-logs/:id/payable` | financial_titles:create | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financialTitle.create) | financial_title.source_launched | `src/modules/financial-titles/payable-source.routes.ts:58` |
| `DELETE /api/v1/fuel-logs/:id/payable` | financial_titles:update | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create) | financial_title.source_retracted | `src/modules/financial-titles/payable-source.routes.ts:90` |
| `GET /api/v1/fuel-logs/:id/payable` | financial_titles:read ou financial_titles:update | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/financial-titles/payable-source.routes.ts:104` |
| `GET /api/v1/maintenance-orders` | maintenance_orders:read ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /dashboard, /field-operators, /operations/map | — | — | `src/modules/maintenance-orders/maintenance-order.routes.ts:38` |
| `POST /api/v1/maintenance-orders` | maintenance_orders:create ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator | front fora de tela (shell/sessão) | notificacao(this.emitNextDueNotification); 1 gravação(ões) | maintenance_order.created | `src/modules/maintenance-orders/maintenance-order.routes.ts:47` |
| `GET /api/v1/maintenance-orders/odometer-suggestion` | maintenance_orders:read ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/maintenance-orders/maintenance-order.routes.ts:58` |
| `GET /api/v1/maintenance-orders/payable-review` | maintenance_orders:read ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/maintenance-orders/maintenance-order.routes.ts:67` |
| `POST /api/v1/maintenance-orders/payable-review` | maintenance_orders:read ou screen:fleet.maintenance ou financial_titles:create | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create) | **nenhum** | `src/modules/maintenance-orders/maintenance-order.routes.ts:76` |
| `GET /api/v1/maintenance-orders/:maintenanceOrderId` | maintenance_orders:read ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/maintenance-orders/maintenance-order.routes.ts:86` |
| `PATCH /api/v1/maintenance-orders/:maintenanceOrderId` | maintenance_orders:update ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator | front fora de tela (shell/sessão) | notificacao(this.emitNextDueNotification); financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create); 1 gravação(ões) | maintenance_order.deactivated, maintenance_order.updated | `src/modules/maintenance-orders/maintenance-order.routes.ts:95` |
| `POST /api/v1/maintenance-orders/:maintenanceOrderId/workshop` | maintenance_orders:update ou maintenance_orders:workshop ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator | front fora de tela (shell/sessão) | — | maintenance_order.workshop_transition | `src/modules/maintenance-orders/maintenance-order.routes.ts:104` |
| `GET /api/v1/maintenance-orders/:maintenanceOrderId/items` | maintenance_orders:read ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/maintenance-orders/maintenance-order.routes.ts:116` |
| `POST /api/v1/maintenance-orders/:maintenanceOrderId/items` | maintenance_orders:create ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator | front fora de tela (shell/sessão) | estoque(stockMovement.create); 1 gravação(ões) | maintenance_order_item.created | `src/modules/maintenance-orders/maintenance-order.routes.ts:125` |
| `PATCH /api/v1/maintenance-orders/:maintenanceOrderId/items/:itemId` | maintenance_orders:update ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator | front fora de tela (shell/sessão) | estoque(stockMovement.create); 1 gravação(ões) | maintenance_order_item.updated | `src/modules/maintenance-orders/maintenance-order.routes.ts:134` |
| `DELETE /api/v1/maintenance-orders/:maintenanceOrderId/items/:itemId` | maintenance_orders:update ou screen:fleet.maintenance | platform_admin, tenant_admin, manager, operator | front fora de tela (shell/sessão) | estoque(stockMovement.create); 1 gravação(ões) | maintenance_order_item.deleted | `src/modules/maintenance-orders/maintenance-order.routes.ts:143` |
| `POST /api/v1/maintenance-orders/:id/payable` | financial_titles:create | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financialTitle.create) | financial_title.source_launched | `src/modules/financial-titles/payable-source.routes.ts:58` |
| `DELETE /api/v1/maintenance-orders/:id/payable` | financial_titles:update | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create) | financial_title.source_retracted | `src/modules/financial-titles/payable-source.routes.ts:90` |
| `GET /api/v1/maintenance-orders/:id/payable` | financial_titles:read ou financial_titles:update | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/financial-titles/payable-source.routes.ts:104` |
| `GET /api/v1/fines` | fines:read ou screen:fleet.fines | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fines/fine.routes.ts:36` |
| `POST /api/v1/fines` | fines:create ou screen:fleet.fines | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create); financeiro(professionalStatementEntry.updateManyAndReturn) (+1); 1 gravação(ões) | fine.created | `src/modules/fines/fine.routes.ts:45` |
| `GET /api/v1/fines/payable-review` | fines:read ou screen:fleet.fines | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fines/fine.routes.ts:54` |
| `POST /api/v1/fines/payable-review` | fines:read ou screen:fleet.fines ou financial_titles:create | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create); financeiro(professionalStatementEntry.updateManyAndReturn) (+1) | **nenhum** | `src/modules/fines/fine.routes.ts:63` |
| `GET /api/v1/fines/:fineId` | fines:read ou screen:fleet.fines | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fines/fine.routes.ts:73` |
| `PATCH /api/v1/fines/:fineId` | fines:update ou screen:fleet.fines | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create); financeiro(financialTitle.create); financeiro(professionalStatementEntry.updateManyAndReturn) (+1); 1 gravação(ões) | fine.deactivated, fine.updated | `src/modules/fines/fine.routes.ts:82` |
| `POST /api/v1/fines/:id/payable` | financial_titles:create | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financialTitle.create) | financial_title.source_launched | `src/modules/financial-titles/payable-source.routes.ts:58` |
| `DELETE /api/v1/fines/:id/payable` | financial_titles:update | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create) | financial_title.source_retracted | `src/modules/financial-titles/payable-source.routes.ts:90` |
| `GET /api/v1/fines/:id/payable` | financial_titles:read ou financial_titles:update | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/financial-titles/payable-source.routes.ts:104` |
| `GET /api/v1/insurance-policies` | insurance_policies:read ou screen:fleet.insurance | platform_admin, tenant_admin, manager, operator, finance, auditor | tela web: /dashboard, /field-operators, /operations/map | — | — | `src/modules/insurance-policies/insurance-policy.routes.ts:36` |
| `POST /api/v1/insurance-policies` | insurance_policies:create ou screen:fleet.insurance | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | notificacao(this.emitExpiryNotification); 1 gravação(ões) | insurance_policy.created, insurance_policy.expiry_scheduled | `src/modules/insurance-policies/insurance-policy.routes.ts:45` |
| `GET /api/v1/insurance-policies/payable-review` | insurance_policies:read ou screen:fleet.insurance ou financial_titles:create | platform_admin, tenant_admin, manager, operator, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/insurance-policies/insurance-policy.routes.ts:54` |
| `GET /api/v1/insurance-policies/:insurancePolicyId` | insurance_policies:read ou screen:fleet.insurance | platform_admin, tenant_admin, manager, operator, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/insurance-policies/insurance-policy.routes.ts:64` |
| `PATCH /api/v1/insurance-policies/:insurancePolicyId` | insurance_policies:update ou screen:fleet.insurance | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | notificacao(this.emitExpiryNotification); 1 gravação(ões) | insurance_policy.deactivated, insurance_policy.updated | `src/modules/insurance-policies/insurance-policy.routes.ts:73` |
| `POST /api/v1/insurance-policies/:id/payable` | financial_titles:create | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financialTitle.create) | financial_title.source_launched | `src/modules/financial-titles/payable-source.routes.ts:58` |
| `DELETE /api/v1/insurance-policies/:id/payable` | financial_titles:update | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financial_titles); financeiro(financialTitleChange.create) | financial_title.source_retracted | `src/modules/financial-titles/payable-source.routes.ts:90` |
| `GET /api/v1/insurance-policies/:id/payable` | financial_titles:read ou financial_titles:update | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/financial-titles/payable-source.routes.ts:104` |
| `GET /api/v1/damages` | damages:read ou screen:fleet.damages | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/damages/damage.routes.ts:45` |
| `POST /api/v1/damages` | damages:create ou screen:fleet.damages | platform_admin, tenant_admin, manager, operator, field_technician | front fora de tela (shell/sessão) | 1 gravação(ões) | damage.created | `src/modules/damages/damage.routes.ts:54` |
| `GET /api/v1/damages/:damageId` | damages:read ou screen:fleet.damages | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/damages/damage.routes.ts:63` |
| `PATCH /api/v1/damages/:damageId` | damages:update ou screen:fleet.damages | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | 1 gravação(ões) | damage.deactivated, damage.updated | `src/modules/damages/damage.routes.ts:72` |
| `POST /api/v1/damages/:damageId/discount-decision` | damages:approve_discount ou screen:fleet.damages | tenant_admin | front fora de tela (shell/sessão) | financeiro(professionalStatementEntry.createManyAndReturn); 1 gravação(ões) | (nome dinâmico) | `src/modules/damages/damage.routes.ts:83` |
| `GET /api/v1/damages/:damageId/attachments` | damages:read ou screen:fleet.damages | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/damages/damage.routes.ts:92` |
| `POST /api/v1/damages/:damageId/attachments` | damages:update ou screen:fleet.damages | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | 1 gravação(ões) | damage.attachment_uploaded | `src/modules/damages/damage.routes.ts:101` |
| `GET /api/v1/damages/:damageId/attachments/:attachmentId/download` | damages:read ou screen:fleet.damages | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/damages/damage.routes.ts:110` |
| `DELETE /api/v1/damages/:damageId/attachments/:attachmentId` | damages:update ou screen:fleet.damages | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | 1 gravação(ões) | damage.attachment_deleted | `src/modules/damages/damage.routes.ts:119` |
| `GET /api/v1/mobile/technician/stock` | inventory.read | platform_admin, tenant_admin, manager, operator, inventory, field_technician, auditor | app de campo (fora desta entrega) | — | — | `src/modules/inventory/inventory.routes.ts:48` |
| `GET /api/v1/inventory-items` | inventory_items:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | tela web: /inventory | — | — | `src/modules/inventory/inventory.routes.ts:56` |
| `POST /api/v1/inventory-items` | inventory_items:create | platform_admin, tenant_admin, manager, inventory | tela web: /inventory, /inventory/:id | estoque(inventoryItem.create) | inventory_item.created | `src/modules/inventory/inventory.routes.ts:64` |
| `POST /api/v1/inventory-items/abc-recalculate` | inventory_items:update | platform_admin, tenant_admin, manager, inventory | tela web: /inventory | estoque(inventoryItem.updateMany) | inventory_item.abc_recalculated | `src/modules/inventory/inventory.routes.ts:74` |
| `GET /api/v1/inventory-items/consumption-ranking` | inventory_items:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | tela web: /inventory | — | — | `src/modules/inventory/inventory.routes.ts:84` |
| `GET /api/v1/inventory-items/:itemId/custody-summary` | inventory_items:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | tela web: /inventory, /inventory/:id | — | — | `src/modules/inventory/inventory.routes.ts:94` |
| `GET /api/v1/inventory-items/:itemId` | inventory_items:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | tela web: /inventory/:id | — | — | `src/modules/inventory/inventory.routes.ts:102` |
| `PATCH /api/v1/inventory-items/:itemId` | inventory_items:update | platform_admin, tenant_admin, manager, inventory | tela web: /inventory, /inventory/:id | estoque(inventoryItem.updateManyAndReturn) | inventory_item.deactivated, inventory_item.updated | `src/modules/inventory/inventory.routes.ts:110` |
| `GET /api/v1/stock-movements` | stock_movements:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | tela web: /inventory, /inventory/:id | — | — | `src/modules/inventory/inventory.routes.ts:136` |
| `POST /api/v1/stock-movements` | stock_movements:create | platform_admin, tenant_admin, manager, operator, inventory | tela web: /inventory, /inventory/:id | estoque(inventoryItem.updateMany); estoque(stockMovement.create) | stock_movement.created, stock_movement.exited, stock_movement.linked, stock_movement.unlinked | `src/modules/inventory/inventory.routes.ts:144` |
| `POST /api/v1/stock-movements/:movementId/reverse` | stock_movements:create | platform_admin, tenant_admin, manager, operator, inventory | tela web: /inventory, /inventory/:id | estoque(stockMovement.create) | stock_movement.reversed | `src/modules/inventory/inventory.routes.ts:154` |
| `GET /api/v1/stock-movements/:movementId` | stock_movements:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | nenhum consumidor web achado | — | — | `src/modules/inventory/inventory.routes.ts:162` |
| `GET /api/v1/cycle-counts` | cycle_counts:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | tela web: /inventory | — | — | `src/modules/inventory/cycle-count.routes.ts:39` |
| `POST /api/v1/cycle-counts` | cycle_counts:create | platform_admin, tenant_admin, manager, operator, inventory | tela web: /inventory | estoque(cycleCount.create); estoque(cycleCountEntry.createMany) | cycle_count.opened | `src/modules/inventory/cycle-count.routes.ts:47` |
| `GET /api/v1/cycle-counts/:cycleCountId` | cycle_counts:read | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor | tela web: /inventory | — | — | `src/modules/inventory/cycle-count.routes.ts:55` |
| `PATCH /api/v1/cycle-counts/:cycleCountId/entries/:entryId` | cycle_counts:create | platform_admin, tenant_admin, manager, operator, inventory | tela web: /inventory | estoque(cycleCountEntry.updateManyAndReturn) | cycle_count.entry_counted | `src/modules/inventory/cycle-count.routes.ts:63` |
| `POST /api/v1/cycle-counts/:cycleCountId/close` | cycle_counts:create | platform_admin, tenant_admin, manager, operator, inventory | tela web: /inventory | estoque(cycleCount.updateMany); estoque(inventoryItem.updateMany); estoque(cycleCountEntry.updateMany); estoque(stockMovement.create) | cycle_count.closed | `src/modules/inventory/cycle-count.routes.ts:71` |
| `POST /api/v1/cycle-counts/:cycleCountId/cancel` | cycle_counts:create | platform_admin, tenant_admin, manager, operator, inventory | tela web: /inventory | estoque(cycleCount.updateManyAndReturn) | cycle_count.cancelled | `src/modules/inventory/cycle-count.routes.ts:79` |
| `GET /api/v1/service-catalog` | screen:billing_catalog ou service_catalog:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId, /work-orders/new | — | — | `src/modules/service-catalog/service-catalog.routes.ts:32` |
| `POST /api/v1/service-catalog` | screen:billing_catalog ou service_catalog:create | platform_admin, tenant_admin, manager, finance | tela web: /work-orders/new | 1 gravação(ões) | service_catalog.created | `src/modules/service-catalog/service-catalog.routes.ts:41` |
| `GET /api/v1/service-catalog/:serviceId` | screen:billing_catalog ou service_catalog:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/service-catalog/service-catalog.routes.ts:50` |
| `PATCH /api/v1/service-catalog/:serviceId` | screen:billing_catalog ou service_catalog:update | platform_admin, tenant_admin, manager, finance | tela web: /work-orders/new | 1 gravação(ões) | service_catalog.deactivated, service_catalog.updated | `src/modules/service-catalog/service-catalog.routes.ts:59` |
| `GET /api/v1/price-tables` | price_tables:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/tabelas-valores, /patios/tarifas | — | — | `src/modules/price-tables/price-table.routes.ts:35` |
| `POST /api/v1/price-tables` | price_tables:create | platform_admin, tenant_admin, manager | tela web: /cadastros/tabelas-valores, /patios/tarifas | 1 gravação(ões) | price_table.created | `src/modules/price-tables/price-table.routes.ts:43` |
| `GET /api/v1/price-tables/yard-sheets` | price_tables:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId | — | — | `src/modules/price-tables/price-table.routes.ts:52` |
| `POST /api/v1/price-tables/yard-sheets` | price_tables:create | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | 1 gravação(ões) | yard_price_sheet.created | `src/modules/price-tables/price-table.routes.ts:59` |
| `GET /api/v1/price-tables/yard-sheets/:sheetId` | price_tables:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/price-tables/price-table.routes.ts:66` |
| `GET /api/v1/price-tables/yard-sheets/:sheetId/items` | price_tables:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId | — | — | `src/modules/price-tables/price-table.routes.ts:73` |
| `POST /api/v1/price-tables/yard-sheets/:sheetId/items` | price_tables:create | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | 1 gravação(ões) | yard_price_sheet_item.created | `src/modules/price-tables/price-table.routes.ts:80` |
| `PATCH /api/v1/price-tables/yard-sheet-items/:itemId` | price_tables:update | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | 1 gravação(ões) | yard_price_sheet_item.updated | `src/modules/price-tables/price-table.routes.ts:87` |
| `GET /api/v1/price-tables/:priceTableId` | price_tables:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/price-tables/price-table.routes.ts:94` |
| `PATCH /api/v1/price-tables/:priceTableId` | price_tables:update | platform_admin, tenant_admin, manager | tela web: /cadastros/tabelas-valores, /patios/tarifas | 1 gravação(ões) | price_table.deactivated, price_table.updated | `src/modules/price-tables/price-table.routes.ts:102` |
| `GET /api/v1/tariffs` | screen:billing_catalog ou tariffs:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/tariffs/tariff.routes.ts:34` |
| `POST /api/v1/tariffs` | screen:billing_catalog ou tariffs:create | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | 1 gravação(ões) | tariff.created | `src/modules/tariffs/tariff.routes.ts:43` |
| `GET /api/v1/tariffs/:tariffId` | screen:billing_catalog ou tariffs:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/tariffs/tariff.routes.ts:52` |
| `PATCH /api/v1/tariffs/:tariffId` | screen:billing_catalog ou tariffs:update | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | 1 gravação(ões) | tariff.deactivated, tariff.updated | `src/modules/tariffs/tariff.routes.ts:65` |
| `GET /api/v1/yards` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /administrator/settings/integrations, /cadastros/credenciais-autoridade, /cadastros/fornecedores, /cadastros/guincheiros, /finance, /finance/commissions, /operations/checklists, /operations/checklists/montagem/:checklistId, /patios/liberacoes, /patios/patios, /patios/patios/:yardId, /patios/perfis, /patios/processos, /patios/processos/:processId, /users, /work-orders/new | — | — | `src/modules/yard/yard.routes.ts:33` |
| `POST /api/v1/yards` | yard:create | platform_admin, tenant_admin, manager | tela web: /patios/patios, /patios/patios/:yardId | 1 gravação(ões) | yard.created, yard.financial_account_changed | `src/modules/yard/yard.routes.ts:40` |
| `GET /api/v1/yards/:yardId` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios, /patios/patios/:yardId | — | — | `src/modules/yard/yard.routes.ts:47` |
| `PATCH /api/v1/yards/:yardId` | yard:update | platform_admin, tenant_admin, manager | tela web: /patios/patios, /patios/patios/:yardId | 1 gravação(ões) | yard.deactivated, yard.financial_account_changed, yard.updated | `src/modules/yard/yard.routes.ts:54` |
| `GET /api/v1/yards/:yardId/occupancy` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/yard/yard.routes.ts:62` |
| `GET /api/v1/yards/:yardId/areas` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios, /patios/patios/:yardId | — | — | `src/modules/yard/yard.routes.ts:71` |
| `POST /api/v1/yards/:yardId/areas` | yard:create | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | 1 gravação(ões) | yard_area.created | `src/modules/yard/yard.routes.ts:78` |
| `GET /api/v1/yard-areas/:areaId` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/yard/yard.routes.ts:85` |
| `PATCH /api/v1/yard-areas/:areaId` | yard:update | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | 1 gravação(ões) | yard_area.updated | `src/modules/yard/yard.routes.ts:92` |
| `GET /api/v1/yard-areas/:areaId/spots` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId | — | — | `src/modules/yard/yard.routes.ts:101` |
| `POST /api/v1/yard-areas/:areaId/spots` | yard:create | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | 1 gravação(ões) | yard_spot.created | `src/modules/yard/yard.routes.ts:108` |
| `GET /api/v1/yard-spots/:spotId` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/yard/yard.routes.ts:115` |
| `PATCH /api/v1/yard-spots/:spotId` | yard:update | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId | 1 gravação(ões) | yard_spot.updated | `src/modules/yard/yard.routes.ts:122` |
| `GET /api/v1/payouts/yards/:yardId/recipients` | payouts:read | tenant_admin, manager, finance, auditor | tela web: /patios/patios/:yardId | — | — | `src/modules/payouts/payout.routes.ts:38` |
| `POST /api/v1/payouts/yards/:yardId/recipients` | payouts:manage_rules | tenant_admin, finance | tela web: /patios/patios/:yardId | 1 gravação(ões) | payout_recipient.create | `src/modules/payouts/payout.routes.ts:39` |
| `POST /api/v1/payouts/yards/:yardId/recipients/:recipientId/confirm-account` | payouts:manage_rules | tenant_admin, finance | tela web: /patios/patios/:yardId | 1 gravação(ões) | payout_recipient.account_confirm | `src/modules/payouts/payout.routes.ts:40` |
| `GET /api/v1/payouts/yards/:yardId/rules` | payouts:read | tenant_admin, manager, finance, auditor | tela web: /patios/patios/:yardId | — | — | `src/modules/payouts/payout.routes.ts:41` |
| `GET /api/v1/payouts/yards/:yardId/rules/history` | payouts:read | tenant_admin, manager, finance, auditor | tela web: /patios/patios/:yardId | — | — | `src/modules/payouts/payout.routes.ts:42` |
| `GET /api/v1/payouts/yards/:yardId/tax-profile` | payouts:read | tenant_admin, manager, finance, auditor | tela web: /patios/patios/:yardId | — | — | `src/modules/payouts/payout.routes.ts:43` |
| `POST /api/v1/payouts/yards/:yardId/tax-profile` | payouts:manage_rules | tenant_admin, finance | tela web: /patios/patios/:yardId | 3 gravação(ões) | **nenhum** | `src/modules/payouts/payout.routes.ts:44` |
| `POST /api/v1/payouts/yards/:yardId/rules` | payouts:manage_rules | tenant_admin, finance | tela web: /patios/patios/:yardId | 1 gravação(ões) | payout_rule.create | `src/modules/payouts/payout.routes.ts:45` |
| `POST /api/v1/payouts/yards/:yardId/rules/:ruleId/activate` | payouts:manage_rules | tenant_admin, finance | tela web: /patios/patios/:yardId | 2 gravação(ões) | payout_rule.activate | `src/modules/payouts/payout.routes.ts:46` |
| `GET /api/v1/payouts` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/payouts/payout.routes.ts:55` |
| `GET /api/v1/payouts/summary` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/payouts/payout.routes.ts:56` |
| `GET /api/v1/payouts/reconciliation/:intentId` | nenhuma | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/payouts/payout.routes.ts:57` |
| `GET /api/v1/payouts/:payoutId` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/payouts/payout.routes.ts:58` |
| `GET /api/v1/yard-groups` | yard:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios | — | — | `src/modules/yard/yard-group.routes.ts:19` |
| `POST /api/v1/yard-groups` | yard:create | platform_admin, tenant_admin, manager | tela web: /patios/patios | 1 gravação(ões) | **nenhum** | `src/modules/yard/yard-group.routes.ts:29` |
| `PATCH /api/v1/yard-groups/:groupId` | yard:update | platform_admin, tenant_admin, manager | tela web: /patios/patios | 2 gravação(ões) | **nenhum** | `src/modules/yard/yard-group.routes.ts:39` |
| `GET /api/v1/jurisdiction-defaults` | jurisdiction:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/perfis | — | — | `src/modules/jurisdiction/jurisdiction.routes.ts:33` |
| `GET /api/v1/jurisdiction-profiles` | jurisdiction:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/perfis, /work-orders/new | — | — | `src/modules/jurisdiction/jurisdiction.routes.ts:42` |
| `POST /api/v1/jurisdiction-profiles` | jurisdiction:create | platform_admin, tenant_admin, manager | tela web: /patios/perfis | 3 gravação(ões) | jurisdiction_profile.created | `src/modules/jurisdiction/jurisdiction.routes.ts:49` |
| `GET /api/v1/jurisdiction-profiles/:profileId` | jurisdiction:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/perfis | — | — | `src/modules/jurisdiction/jurisdiction.routes.ts:56` |
| `PATCH /api/v1/jurisdiction-profiles/:profileId` | jurisdiction:update | platform_admin, tenant_admin, manager | tela web: /patios/perfis | 3 gravação(ões) | jurisdiction_profile.deactivated, jurisdiction_profile.updated | `src/modules/jurisdiction/jurisdiction.routes.ts:63` |
| `GET /api/v1/impound-processes` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/liberacoes, /patios/patios, /patios/patios/:yardId, /patios/processos, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:153` |
| `GET /api/v1/impound-processes/exit-aggregates` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/impound/impound.routes.ts:162` |
| `GET /api/v1/impound-inspection-review` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/conferencia-vistorias | — | — | `src/modules/impound/impound.routes.ts:173` |
| `GET /api/v1/impound-presentations` | presentation:read | tenant_admin, manager, operator | tela web: /patios/apresentacoes, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:183` |
| `POST /api/v1/impound-processes/:processId/presentations` | impound:transition ou release:process ou presentation:read | platform_admin, tenant_admin, manager, operator | nenhum consumidor web achado | 1 gravação(ões) | impound.presentation.created | `src/modules/impound/impound.routes.ts:190` |
| `GET /api/v1/impound-processes/:processId/presentations/:presentationId` | presentation:read | tenant_admin, manager, operator | nenhum consumidor web achado | — | — | `src/modules/impound/impound.routes.ts:199` |
| `GET /api/v1/impound-processes/:processId/presentations/:presentationId/history` | presentation:read | tenant_admin, manager, operator | tela web: /patios/apresentacoes | — | — | `src/modules/impound/impound.routes.ts:206` |
| `POST /api/v1/impound-processes/:processId/presentations/:presentationId/corrections` | presentation:manage | tenant_admin, manager | nenhum consumidor web achado | notificacao_legal(process_notifications); custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended, impound.presentation.corrected | `src/modules/impound/impound.routes.ts:213` |
| `POST /api/v1/impound-processes/:processId/presentations/:presentationId/complete` | presentation:manage | tenant_admin, manager | tela web: /patios/apresentacoes | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.presentation.completed | `src/modules/impound/impound.routes.ts:220` |
| `PATCH /api/v1/impound-processes/:processId/presentations/:presentationId` | presentation:manage | tenant_admin, manager | tela web: /patios/apresentacoes | notificacao_legal(process_notifications); custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended, impound.presentation.corrected | `src/modules/impound/impound.routes.ts:227` |
| `POST /api/v1/impound-processes/:processId/presentations/:presentationId/notify` | presentation:manage | tenant_admin, manager | tela web: /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | notificacao(presentationController.notify); notificacao(service.notify); notificacao_legal(processNotification.updateManyAndReturn); notificacao_legal(process_notifications) (+3); 3 gravação(ões) | impound.custody_event.appended | `src/modules/impound/impound.routes.ts:234` |
| `POST /api/v1/impound-processes/:processId/presentations/:presentationId/void` | presentation:void | tenant_admin, manager | tela web: /patios/apresentacoes | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.presentation.voided | `src/modules/impound/impound.routes.ts:241` |
| `GET /api/v1/impound-processes/branch-options` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos | — | — | `src/modules/impound/impound.routes.ts:250` |
| `GET /api/v1/impound-processes/auction-funnel` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/impound/impound.routes.ts:257` |
| `GET /api/v1/impound-processes/entry-charge-preview` | impound:read ou charging:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos | — | — | `src/modules/impound/impound.routes.ts:266` |
| `GET /api/v1/impound-processes/entry-options` | impound:create | platform_admin, tenant_admin, manager | tela web: /patios/processos, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:276` |
| `GET /api/v1/impound-processes/spot-options` | impound:allocate | platform_admin, tenant_admin, manager | nenhum consumidor web achado | — | — | `src/modules/impound/impound.routes.ts:283` |
| `GET /api/v1/impound-processes/entry-charge-suggestion` | impound:create | platform_admin, tenant_admin, manager | tela web: /patios/processos | — | — | `src/modules/impound/impound.routes.ts:290` |
| `POST /api/v1/impound-processes` | impound:create | platform_admin, tenant_admin, manager | tela web: /patios/processos | financeiro(processCharge.create); custodia(custodyEvent.create); 2 gravação(ões) | impound.created, impound.custody_event.appended, impound.preentry.created | `src/modules/impound/impound.routes.ts:297` |
| `POST /api/v1/impound-late-entry-grants` | late_entry:grant | platform_admin, tenant_admin, manager | tela web: /users | 1 gravação(ões) | impound.late_entry_granted | `src/modules/impound/impound.routes.ts:304` |
| `GET /api/v1/impound-processes/:processId/inspection/photos/:photoId/download` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/impound/impound.routes.ts:311` |
| `GET /api/v1/impound-processes/:processId/inspection/photos/history` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/apresentacoes, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:319` |
| `POST /api/v1/impound-processes/:processId/inspection/photos/:photoId/invalidate` | screen:patios:processo:fotos:invalidar | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.inspection.photo_invalidated | `src/modules/impound/impound.routes.ts:330` |
| `GET /api/v1/impound-processes/yard-transfers` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos | — | — | `src/modules/impound/impound.routes.ts:338` |
| `GET /api/v1/impound-processes/:processId/issuing-letterhead` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/impound/impound.routes.ts:345` |
| `GET /api/v1/impound-processes/:processId` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /finance, /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:352` |
| `GET /api/v1/impound-processes/:processId/reception-documents` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:359` |
| `POST /api/v1/impound-processes/:processId/reception-documents/confirm` | impound:receive | platform_admin, tenant_admin, manager, operator | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | impound.reception_documents_confirmed | `src/modules/impound/impound.routes.ts:366` |
| `POST /api/v1/impound-processes/:processId/reception-pending` | impound:receive | platform_admin, tenant_admin, manager, operator | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | impound.reception_pending | `src/modules/impound/impound.routes.ts:373` |
| `PATCH /api/v1/impound-processes/:processId` | impound:update | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | custodia(custodyEvent.create); financeiro(processCharge.create); 2 gravação(ões) | impound.custody_event.appended, impound.updated | `src/modules/impound/impound.routes.ts:381` |
| `GET /api/v1/impound-processes/:processId/service-order-link/options` | impound:update | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:389` |
| `PUT /api/v1/impound-processes/:processId/service-order-link` | impound:update | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended | `src/modules/impound/impound.routes.ts:396` |
| `GET /api/v1/impound-processes/:processId/events` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:404` |
| `GET /api/v1/impound-processes/:processId/verify` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:412` |
| `POST /api/v1/impound-processes/:processId/transitions` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.transitioned | `src/modules/impound/impound.routes.ts:420` |
| `POST /api/v1/impound-processes/:processId/exits` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | notificacao(this.notifySamePersonExit); notificacao(createExitSamePersonNotice({ readAudience: readYardApprover…); custodia(custodyEvent.create); financeiro(processCharge.create); 4 gravação(ões) | charging.removal.exit_adjustment.created, impound.custody_event.appended, impound.exit_to_other_destination | `src/modules/impound/impound.routes.ts:428` |
| `GET /api/v1/impound-processes/:processId/yard-transfer-options` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:435` |
| `POST /api/v1/impound-processes/:processId/yard-transfers/:transferId/receive` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/processos, /patios/processos/:processId | custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended | `src/modules/impound/impound.routes.ts:442` |
| `POST /api/v1/impound-processes/:processId/yard-transfers/:transferId/cancel` | release:approve | platform_admin, tenant_admin, manager | tela web: /patios/processos, /patios/processos/:processId | custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended | `src/modules/impound/impound.routes.ts:449` |
| `POST /api/v1/impound-processes/:processId/hold` | impound:hold | manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.hold.created | `src/modules/impound/impound.routes.ts:457` |
| `POST /api/v1/impound-processes/:processId/hold/release` | impound:hold | manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.hold.released | `src/modules/impound/impound.routes.ts:464` |
| `POST /api/v1/impound-processes/:processId/void` | impound:void | nenhum | tela web: /patios/processos/:processId | financeiro(processCharge.create); custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended, impound.void.created | `src/modules/impound/impound.routes.ts:471` |
| `POST /api/v1/impound-processes/:processId/reentry` | impound:create ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | financeiro(processCharge.create); custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended, impound.reentry.created | `src/modules/impound/impound.routes.ts:479` |
| `POST /api/v1/impound-processes/:processId/judicial-exit` | impound:transition ou release:process | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | custodia(custodyEvent.create); 4 gravação(ões) | impound.custody_event.appended, impound.exit_by_court_order | `src/modules/impound/impound.routes.ts:490` |
| `GET /api/v1/impound-processes/:processId/legal-restrictions` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/impound/impound.routes.ts:502` |
| `POST /api/v1/impound-processes/:processId/legal-restrictions` | impound:update | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 2 gravação(ões) | impound.legal_restriction.created | `src/modules/impound/impound.routes.ts:509` |
| `PATCH /api/v1/impound-processes/:processId/legal-restrictions/:restrictionId` | impound:update | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | 2 gravação(ões) | impound.legal_restriction.closed, impound.legal_restriction.updated | `src/modules/impound/impound.routes.ts:516` |
| `PATCH /api/v1/impound-processes/:processId/operational-profile` | impound:update | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 1 gravação(ões) | impound.operational_profile.updated | `src/modules/impound/impound.routes.ts:523` |
| `GET /api/v1/impound-processes/:processId/inspection` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:531` |
| `GET /api/v1/impound-processes/:processId/inspection/suggestion` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:538` |
| `PUT /api/v1/impound-processes/:processId/inspection` | impound:inspect ou impound:record_entry_inspection | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | 4 gravação(ões) | impound.inspection.saved | `src/modules/impound/impound.routes.ts:545` |
| `GET /api/v1/impound-processes/:processId/legacy-inspection-confirmation` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/impound/impound.routes.ts:552` |
| `POST /api/v1/impound-processes/:processId/legacy-inspection-confirmation` | impound:record_entry_inspection | nenhum | nenhum consumidor web achado | 1 gravação(ões) | impound.legacy_inspection_confirmed | `src/modules/impound/impound.routes.ts:559` |
| `POST /api/v1/impound-processes/:processId/legacy-sale-regularization/request` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | custodia(custodyEvent.create); 1 gravação(ões) | impound.custody_event.appended, impound.legacy_sale_regularization.requested, permission.denied | `src/modules/impound/impound.routes.ts:569` |
| `POST /api/v1/impound-processes/:processId/legacy-sale-regularization/approve` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | custodia(custodyEvent.create); 1 gravação(ões) | impound.custody_event.appended, impound.legacy_sale_regularization.approved, permission.denied | `src/modules/impound/impound.routes.ts:577` |
| `GET /api/v1/impound-processes/:processId/inspection/versions` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:586` |
| `POST /api/v1/impound-processes/:processId/inspection/versions` | impound:inspect | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended, impound.inspection.corrected | `src/modules/impound/impound.routes.ts:593` |
| `POST /api/v1/impound-processes/:processId/inspection/photos` | screen:patios:processo:fotos ou impound:record_entry_inspection | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /patios/conferencia-vistorias, /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.inspection.photo_added | `src/modules/impound/impound.routes.ts:600` |
| `POST /api/v1/impound-processes/:processId/inspection/complete` | impound:inspect | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.inspection.completed | `src/modules/impound/impound.routes.ts:607` |
| `POST /api/v1/impound-processes/:processId/spot` | impound:allocate | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.spot_assigned | `src/modules/impound/impound.routes.ts:616` |
| `DELETE /api/v1/impound-processes/:processId/spot` | impound:allocate | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.spot_vacated | `src/modules/impound/impound.routes.ts:623` |
| `POST /api/v1/impound-processes/:processId/spot/move` | impound:allocate | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, impound.spot_moved | `src/modules/impound/impound.routes.ts:630` |
| `GET /api/v1/impound-processes/:processId/notifications` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:642` |
| `POST /api/v1/impound-processes/:processId/notifications/register-performed` | nenhuma | todos os 9 | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | notificacao(processNotificationDispatch.create); notificacao_legal(processNotification.create); outbox(appendOutboxEventTx); custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended, impound.notification.registered_performed, permission.denied | `src/modules/impound/impound.routes.ts:652` |
| `POST /api/v1/impound-processes/:processId/notifications/:notificationId/issue` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | notificacao_legal(processNotification.updateManyAndReturn); notificacao_legal(process_notifications); outbox(appendOutboxEventTx); custodia(custodyEvent.create) (+1); 3 gravação(ões) | impound.custody_event.appended, impound.notification.issued | `src/modules/impound/impound.routes.ts:659` |
| `POST /api/v1/impound-processes/:processId/notifications/:notificationId/waive` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | notificacao_legal(processNotification.updateManyAndReturn); custodia(custodyEvent.create); 1 gravação(ões) | impound.custody_event.appended, impound.notification.waived | `src/modules/impound/impound.routes.ts:666` |
| `GET /api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:673` |
| `POST /api/v1/impound-processes/:processId/notifications/:notificationId/dispatches` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | notificacao(notificationController.createDispatch); notificacao(new PrismaNotificationDispatchRepository(tx).create); notificacao(processNotificationDispatch.create); custodia(custodyEvent.create); 1 gravação(ões) | impound.custody_event.appended, impound.notification.dispatched | `src/modules/impound/impound.routes.ts:683` |
| `POST /api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/return` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | notificacao(processNotificationDispatch.updateManyAndReturn); custodia(custodyEvent.create); 1 gravação(ões) | impound.custody_event.appended, impound.notification.returned | `src/modules/impound/impound.routes.ts:693` |
| `POST /api/v1/impound-processes/:processId/notifications/:notificationId/dispatches/:dispatchId/void` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | notificacao(processNotificationDispatch.updateManyAndReturn); custodia(custodyEvent.create); 1 gravação(ões) | impound.custody_event.appended, impound.notification.dispatch_voided | `src/modules/impound/impound.routes.ts:703` |
| `POST /api/v1/impound-processes/:processId/notifications/:notificationId/letter` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | — | (nome dinâmico) | `src/modules/impound/impound.routes.ts:710` |
| `GET /api/v1/impound-notifications/to-notify` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:723` |
| `GET /api/v1/impound-notifications` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/notificacoes | — | — | `src/modules/impound/impound.routes.ts:730` |
| `GET /api/v1/impound-processes/:processId/received-documents` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:740` |
| `POST /api/v1/impound-processes/:processId/received-documents` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | 1 gravação(ões) | impound.received_document.created | `src/modules/impound/impound.routes.ts:747` |
| `POST /api/v1/impound-processes/:processId/received-documents/:documentId/void` | impound:notify | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | 1 gravação(ões) | impound.received_document.voided | `src/modules/impound/impound.routes.ts:754` |
| `POST /api/v1/impound-processes/:processId/link-checklist-run` | impound:update | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 1 gravação(ões) | impound.checklist_run.linked | `src/modules/impound/impound.routes.ts:770` |
| `POST /api/v1/impound-processes/:processId/checklist-runs` | impound:yard_checklist_create | platform_admin, tenant_admin, field_technician | front fora de tela (shell/sessão) | tempo_real(publishDomainEvent); tempo_real(publishFieldOpsRealtimeEvent); tempo_real(fieldOpsRealtimeBroker.publish); 6 gravação(ões) | checklist_run.collection_justification_recorded, impound.yard_checklist_run.created | `src/modules/impound/impound.routes.ts:777` |
| `GET /api/v1/impound-processes/:processId/checklist-runs` | impound:read ou checklist_runs:read | todos os 9 | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:787` |
| `GET /api/v1/impound-processes/:processId/yard-checklist-comparison` | impound:read ou checklist_runs:read | todos os 9 | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:798` |
| `GET /api/v1/impound-processes/:processId/custody-history` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:810` |
| `GET /api/v1/impound-processes/:processId/documents` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/apresentacoes, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:824` |
| `POST /api/v1/impound-processes/:processId/documents` | release:process | platform_admin, tenant_admin, manager | nenhum consumidor web achado | financeiro(financialCashSession.create); financeiro(financialCashSession.update); 3 gravação(ões) | financial_cash_session.difference_reviewed, impound.document.commitment_term.access, impound.document.created | `src/modules/impound/impound.routes.ts:831` |
| `GET /api/v1/impound-processes/:processId/documents/:documentId` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/impound/impound.routes.ts:838` |
| `GET /api/v1/impound-processes/:processId/documents/:documentId/versions` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/impound/impound.routes.ts:845` |
| `GET /api/v1/impound-processes/:processId/documents/:documentId/versions/:version` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/impound/impound.routes.ts:856` |
| `POST /api/v1/impound-processes/:processId/documents/:documentId/versions` | release:process | platform_admin, tenant_admin, manager | nenhum consumidor web achado | financeiro(financialCashSession.create); financeiro(financialCashSession.update); 3 gravação(ões) | financial_cash_session.difference_reviewed, impound.document.commitment_term.access, impound.document.version_created | `src/modules/impound/impound.routes.ts:863` |
| `GET /api/v1/impound-processes/:processId/qr-label` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos, /patios/processos/:processId | — | — | `src/modules/impound/impound.routes.ts:873` |
| `GET /api/v1/impound-qr/:code` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos/qr/:code | — | — | `src/modules/impound/impound.routes.ts:880` |
| `POST /api/v1/impound-processes/:processId/documents/:documentType/issue-and-print` | nenhuma | todos os 9 | tela web: /patios/apresentacoes | financeiro(financialCashSession.create); financeiro(financialCashSession.update); 3 gravação(ões) | financial_cash_session.difference_reviewed, impound.document.commitment_term.access, impound.document.printed, permission.denied | `src/modules/impound/impound.routes.ts:889` |
| `GET /api/v1/impound-processes/:processId/entry-charges` | charging:read ou charging:entry_items ou screen:impound_charges | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos/:processId | — | — | `src/modules/charging/charge.routes.ts:54` |
| `POST /api/v1/impound-processes/:processId/entry-charges` | charging:entry_items ou screen:impound_charges | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | financeiro(processCharge.create); custodia(custodyEvent.create); 2 gravação(ões) | charging.entry_composition.registered, charging.entry_exemption.registered, impound.custody_event.appended | `src/modules/charging/charge.routes.ts:62` |
| `GET /api/v1/impound-processes/:processId/entry-charge-options` | charging:entry_items ou screen:impound_charges | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | — | — | `src/modules/charging/charge.routes.ts:71` |
| `GET /api/v1/impound-processes/:processId/charge-comments` | charging:read ou screen:impound_charges | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos/:processId | — | — | `src/modules/charging/charge.routes.ts:80` |
| `POST /api/v1/impound-processes/:processId/charge-comments` | charging:create ou screen:impound_charges | platform_admin, tenant_admin, manager | tela web: /patios/processos/:processId | financeiro(processChargeComment.create) | charging.comment.created | `src/modules/charging/charge.routes.ts:88` |
| `GET /api/v1/impound-processes/:processId/charges` | charging:read ou screen:impound_charges | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/charging/charge.routes.ts:99` |
| `GET /api/v1/impound-processes/:processId/charges/statement` | charging:read ou screen:impound_charges | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/charging/charge.routes.ts:110` |
| `POST /api/v1/impound-processes/:processId/charges/removal` | charging:create ou screen:impound_charges | platform_admin, tenant_admin, manager | nenhum consumidor web achado | financeiro(processCharge.create); custodia(custodyEvent.create); 1 gravação(ões) | charging.removal.created, charging.removal_tariff.tie_break, impound.custody_event.appended | `src/modules/charging/charge.routes.ts:119` |
| `POST /api/v1/impound-processes/:processId/charges` | charging:create ou screen:impound_charges | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | financeiro(processCharge.create); custodia(custodyEvent.create); 9 gravação(ões) | charging.charge.created, charging.removal_tariff.tie_break, impound.custody_event.appended | `src/modules/charging/charge.routes.ts:127` |
| `GET /api/v1/impound-processes/:processId/charges/settlement-preview` | charging:settle ou screen:impound_settlement | platform_admin, tenant_admin, manager | tela web: /patios/liberacoes | — | — | `src/modules/charging/charge.routes.ts:136` |
| `POST /api/v1/impound-processes/:processId/charges/settle` | charging:settle ou screen:impound_settlement | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | notificacao(this.notifySettledLots); financeiro(processCharge.create); notificacao(notifySettledAuctionLots); notificacao((await notifications()).createNotification) (+9); 11 gravação(ões) | charging.settled, impound.custody_event.appended | `src/modules/charging/charge.routes.ts:146` |
| `GET /api/v1/impound-processes/:processId/settlement-receipts` | impound:read ou screen:financial_receipt_detail | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/charging/charge.routes.ts:155` |
| `GET /api/v1/impound-processes/:processId/settlement-receipt/:id` | impound:read ou screen:financial_receipt_detail | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/charging/charge.routes.ts:163` |
| `POST /api/v1/impound-processes/:processId/settlement-receipt/:id/reverse` | charging:reverse_settlement ou screen:impound_settlement | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | custodia(custodyEvent.create); financeiro(financialTitle.updateManyAndReturn); financeiro(financialTitleChange.create); financeiro(financialEntry.create) (+2); 11 gravação(ões) | charging.removal_tariff.tie_break, charging.settlement_reversed, impound.custody_event.appended | `src/modules/charging/charge.routes.ts:172` |
| `GET /api/v1/impound-processes/:processId/settlement-receipt/:id/reverse/spots` | charging:reverse_settlement ou screen:impound_settlement | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | — | — | `src/modules/charging/charge.routes.ts:180` |
| `GET /api/v1/impound-processes/:processId/settlement-receipt/:id/logo` | impound:read ou screen:financial_receipt_detail | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/charging/charge.routes.ts:190` |
| `GET /api/v1/impound-processes/:processId/release/legacy-billed-period` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/release/release.routes.ts:45` |
| `GET /api/v1/impound-processes/legacy-billed-periods/queue` | charging:settle ou release:process | platform_admin, tenant_admin, manager | tela web: /patios/liberacoes | — | — | `src/modules/release/release.routes.ts:55` |
| `POST /api/v1/impound-processes/legacy-billed-periods/batch` | charging:settle ou release:process | platform_admin, tenant_admin, manager | nenhum consumidor web achado | financeiro(processCharge.create); financeiro(process_charges); custodia(custodyEvent.create); 2 gravação(ões) | (nome dinâmico) | `src/modules/release/release.routes.ts:64` |
| `GET /api/v1/impound-processes/:processId/release/legacy-billed-period/review` | charging:settle ou release:process | platform_admin, tenant_admin, manager | tela web: /patios/liberacoes | — | — | `src/modules/release/release.routes.ts:72` |
| `POST /api/v1/impound-processes/:processId/release/legacy-billed-period` | charging:settle ou release:process | platform_admin, tenant_admin, manager | tela web: /patios/liberacoes | financeiro(processCharge.create); financeiro(process_charges); custodia(custodyEvent.create); 2 gravação(ões) | (nome dinâmico) | `src/modules/release/release.routes.ts:80` |
| `GET /api/v1/impound-processes/:processId/release` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/release/release.routes.ts:88` |
| `GET /api/v1/impound-processes/:processId/release/term` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/release/release.routes.ts:95` |
| `POST /api/v1/impound-processes/:processId/release/start` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); financeiro(processCharge.createMany); financeiro(processCharge.create) (+1); 6 gravação(ões) | charging.removal.exit_adjustment.created, impound.custody_event.appended, release.started | `src/modules/release/release.routes.ts:103` |
| `POST /api/v1/impound-processes/:processId/release/recipient` | release:process | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 3 gravação(ões) | impound.custody_event.appended, release.recipient_set | `src/modules/release/release.routes.ts:111` |
| `POST /api/v1/impound-processes/:processId/release/checks` | release:process | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | release.requirement_checked | `src/modules/release/release.routes.ts:118` |
| `POST /api/v1/impound-processes/:processId/release/approve` | release:approve | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | release.authority_approved | `src/modules/release/release.routes.ts:126` |
| `POST /api/v1/impound-processes/:processId/release/approve/undo` | release:approve ou release:revert | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | aprovacao(releaseInternalApprovalUndo.create); custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended, release.internal_approval_undone | `src/modules/release/release.routes.ts:134` |
| `POST /api/v1/impound-processes/:processId/release/revert` | release:revert ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); financeiro(processCharge.create); 7 gravação(ões) | impound.custody_event.appended, release.authority_revoked | `src/modules/release/release.routes.ts:142` |
| `POST /api/v1/impound-processes/:processId/release/consume` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); financeiro(processCharge.createMany); financeiro(processCharge.create) (+1); 4 gravação(ões) | charging.removal.exit_adjustment.created, impound.custody_event.appended, release.consumed | `src/modules/release/release.routes.ts:151` |
| `POST /api/v1/impound-processes/:processId/release/for-repair/start` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 7 gravação(ões) | impound.custody_event.appended, release.for_repair_setup, release.for_repair_started | `src/modules/release/release.routes.ts:161` |
| `POST /api/v1/impound-processes/:processId/release/for-repair/return` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 4 gravação(ões) | impound.custody_event.appended, release.for_repair_returned | `src/modules/release/release.routes.ts:169` |
| `POST /api/v1/impound-processes/:processId/release/transport` | release:process | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | release.transport_set | `src/modules/release/release.routes.ts:179` |
| `GET /api/v1/impound-processes/:processId/release/carrier-check` | release:process | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/release/release.routes.ts:186` |
| `GET /api/v1/impound-processes/:processId/online-payment` | impound_payments:read ou screen:impound_online_payment | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | — | — | `src/modules/impound-payments/impound-payment.routes.ts:36` |
| `GET /api/v1/impound-processes/:processId/online-payments` | impound_payments:read ou screen:impound_online_payment | platform_admin, tenant_admin, manager | tela web: /patios/liberacoes | — | — | `src/modules/impound-payments/impound-payment.routes.ts:44` |
| `POST /api/v1/impound-processes/:processId/online-payment` | charging:online_payment ou screen:impound_online_payment | platform_admin, tenant_admin, manager | nenhum consumidor web achado | outbox(this.outbox.push); 15 gravação(ões) | impound_payment.created | `src/modules/impound-payments/impound-payment.routes.ts:52` |
| `POST /api/v1/impound-processes/:processId/online-payment/reissue` | charging:online_payment ou screen:impound_online_payment | platform_admin, tenant_admin, manager | nenhum consumidor web achado | outbox(this.outbox.push); 15 gravação(ões) | impound_payment.created | `src/modules/impound-payments/impound-payment.routes.ts:60` |
| `POST /api/v1/impound-processes/:processId/online-payment/requery` | impound_payments:requery ou screen:impound_online_payment | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | — | impound_payment.requeried | `src/modules/impound-payments/impound-payment.routes.ts:68` |
| `GET /api/v1/impound-payments/held` | impound_payments:read ou screen:impound_online_payment | platform_admin, tenant_admin, manager | tela web: /patios/liberacoes | — | — | `src/modules/impound-payments/impound-payment.routes.ts:77` |
| `POST /api/v1/impound-processes/:id/online-payments/:intentId/apply-held` | charging:settle ou screen:impound_settlement | platform_admin, tenant_admin, manager | tela web: /patios/liberacoes | custodia(custodyEvent.create); financeiro(financialTitle.create); financeiro(processCharge.create); financeiro(financial_titles) (+2); 15 gravação(ões) | impound.custody_event.appended | `src/modules/impound-payments/impound-payment.routes.ts:85` |
| `GET /api/v1/auction-pickups` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:93` |
| `GET /api/v1/auction-pickups/export` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:97` |
| `GET /api/v1/auction-pickups/exports/:exportJobId` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:101` |
| `POST /api/v1/auction-events` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | 1 gravação(ões) | auction.event.created, permission.denied | `src/modules/auction/auction.routes.ts:114` |
| `GET /api/v1/auction-events` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:116` |
| `GET /api/v1/auction-events/summary` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:118` |
| `GET /api/v1/auction-events/:eventId` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:120` |
| `PATCH /api/v1/auction-events/:eventId` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | 2 gravação(ões) | auction.event.updated, permission.denied | `src/modules/auction/auction.routes.ts:122` |
| `POST /api/v1/auction-events/:eventId/cancel` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | 3 gravação(ões) | auction.event.cancelled, permission.denied | `src/modules/auction/auction.routes.ts:124` |
| `POST /api/v1/auction-events/:eventId/lots` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | 1 gravação(ões) | auction.event.lot_added, permission.denied | `src/modules/auction/auction.routes.ts:128` |
| `GET /api/v1/auction-events/:eventId/lots` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:136` |
| `POST /api/v1/auction-events/:eventId/lot-dispatches` | nenhuma | todos os 9 | nenhum consumidor web achado | 5 gravação(ões) | permission.denied | `src/modules/auction/auction.routes.ts:140` |
| `GET /api/v1/auction-events/:eventId/lot-dispatches` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:142` |
| `POST /api/v1/auction-events/:eventId/lot-dispatches/:dispatchId/send` | nenhuma | todos os 9 | nenhum consumidor web achado | 4 gravação(ões) | permission.denied | `src/modules/auction/auction.routes.ts:144` |
| `POST /api/v1/auction-events/:eventId/lot-dispatches/:dispatchId/resend` | nenhuma | todos os 9 | nenhum consumidor web achado | 4 gravação(ões) | permission.denied | `src/modules/auction/auction.routes.ts:146` |
| `GET /api/v1/auction-events/:eventId/eligible` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/auction/auction.routes.ts:149` |
| `POST /api/v1/auction-events/:eventId/lots/preview` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | permission.denied | `src/modules/auction/auction.routes.ts:151` |
| `POST /api/v1/auction-events/:eventId/publish` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | tempo_real(eventController.publish); tempo_real(this.repository.publishByEvent); 2 gravação(ões) | auction.event.published, permission.denied | `src/modules/auction/auction.routes.ts:153` |
| `POST /api/v1/auction-events/:eventId/results` | auction:record_result ou impound:transition | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | outbox(appendOutboxEventTx); custodia(custodyEvent.create); financeiro(processCharge.createMany); financeiro(processCharge.create) (+1); 8 gravação(ões) | auction.result.recorded, impound.custody_event.appended, permission.denied | `src/modules/auction/auction.routes.ts:156` |
| `POST /api/v1/auction-events/:eventId/result-import` | auction:record_result ou impound:transition | platform_admin, tenant_admin, manager | nenhum consumidor web achado | outbox(appendOutboxEventTx); custodia(custodyEvent.create); financeiro(processCharge.createMany); financeiro(processCharge.create) (+1); 11 gravação(ões) | auction.result.imported, impound.custody_event.appended, permission.denied | `src/modules/auction/auction.routes.ts:160` |
| `POST /api/v1/auction-events/:eventId/lots/:lotId/withdraw` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 8 gravação(ões) | auction.lot.withdrawn, impound.custody_event.appended, permission.denied | `src/modules/auction/auction.routes.ts:164` |
| `GET /api/v1/impound-processes/:processId/auction` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/auction/auction.routes.ts:171` |
| `POST /api/v1/impound-processes/:processId/auction/eligibility` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 2 gravação(ões) | auction.marked_eligible, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:179` |
| `POST /api/v1/impound-processes/:processId/auction/attempts` | auction:record_result ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 2 gravação(ões) | auction.attempt_recorded, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:189` |
| `POST /api/v1/impound-processes/:processId/auction/edicts` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | tempo_real(this.eventRepository?.publish); custodia(custodyEvent.create); 4 gravação(ões) | auction.edict_registered, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:199` |
| `POST /api/v1/impound-processes/:processId/auction/reclassify-scrap` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 3 gravação(ões) | auction.reclassified_scrap, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:219` |
| `POST /api/v1/impound-processes/:processId/auction/reclassify-unrecoverable` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 3 gravação(ões) | auction.reclassified_unrecoverable, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:228` |
| `POST /api/v1/impound-processes/:processId/auction/appraisal` | auction:appraise ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | auction.appraisal_registered | `src/modules/auction/auction.routes.ts:238` |
| `POST /api/v1/impound-processes/:processId/auction/prep` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 2 gravação(ões) | auction.prepared, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:249` |
| `POST /api/v1/impound-processes/:processId/auction/lot` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); financeiro(processCharge.createMany); financeiro(processCharge.create) (+1); 4 gravação(ões) | auction.lotted, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:258` |
| `POST /api/v1/impound-processes/:processId/auction/sale` | auction:record_result ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); financeiro(processCharge.createMany); financeiro(processCharge.create) (+1); 7 gravação(ões) | auction.result_differs, auction.sold, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:267` |
| `POST /api/v1/impound-processes/:processId/auction/pickup-authorization` | auction:pickup ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | notificacao(deps.notify); notificacao(new NotificationService(new PrismaNotificationRepository(th…); notificacao(new PrismaNotificationRepository(tx).createMany); notificacao(notification.create) (+1); 4 gravação(ões) | auction.pickup_authorized, auction.same_person_exception | `src/modules/auction/auction.routes.ts:276` |
| `POST /api/v1/impound-processes/:processId/auction/pickup-authorizations/:authorizationId/replace` | auction:pickup ou impound:transition ou auction:pickup_authorization_revoke | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | notificacao(deps.notify); notificacao(new NotificationService(new PrismaNotificationRepository(th…); notificacao(new PrismaNotificationRepository(tx).createMany); notificacao(notification.create) (+1); 5 gravação(ões) | auction.pickup_authorization.replaced, auction.pickup_authorization_replaced, auction.same_person_exception | `src/modules/auction/auction.routes.ts:284` |
| `POST /api/v1/impound-processes/:processId/auction/pickup` | auction:pickup ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); notificacao(deps.notify); custodia(custodyEvent.create); notificacao(new NotificationService(new PrismaNotificationRepository(th…) (+3); 8 gravação(ões) | auction.pickup, auction.same_person_exception, impound.custody_event.appended, impound.document.auction_release_term.created | `src/modules/auction/auction.routes.ts:293` |
| `POST /api/v1/impound-processes/:processId/auction/close` | auction:record_result ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); notificacao(deps.notify); custodia(custodyEvent.create); notificacao(new NotificationService(new PrismaNotificationRepository(th…) (+3); 5 gravação(ões) | auction.closed, auction.same_person_exception, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:301` |
| `POST /api/v1/impound-processes/:processId/auction/default` | auction:record_result ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 4 gravação(ões) | auction.defaulted, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:310` |
| `POST /api/v1/impound-processes/:processId/auction/reclaim` | auction:reclaim ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 6 gravação(ões) | auction.reclaimed, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:318` |
| `POST /api/v1/impound-processes/:processId/auction/deserted` | auction:record_result ou auction:reclaim ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | outbox(appendOutboxEventTx); custodia(custodyEvent.create); 7 gravação(ões) | auction.attempt_deserted_after_lot, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:326` |
| `POST /api/v1/impound-processes/:processId/auction/relot` | auction:manage ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | custodia(custodyEvent.create); 4 gravação(ões) | auction.relotted, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:336` |
| `POST /api/v1/impound-processes/:processId/auction/withdraw-settled` | auction:reclaim ou impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | notificacao(this.notifySettledLots); outbox(appendOutboxEventTx); notificacao(notifySettledAuctionLots); notificacao((await notifications()).createNotification) (+5); 6 gravação(ões) | auction.withdraw_settled, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:345` |
| `GET /api/v1/impound-processes/:processId/auction/settlement` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/auction/auction.routes.ts:356` |
| `POST /api/v1/impound-processes/:processId/auction/settlement` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | financeiro(settlement.create); financeiro(settlementAllocation.createMany); outbox(appendOutboxEventTx); custodia(custodyEvent.create); 2 gravação(ões) | auction.settlement_distributed, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:363` |
| `POST /api/v1/impound-processes/:processId/auction/settlement/claim-balance` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | financeiro(settlement.update); custodia(custodyEvent.create); 1 gravação(ões) | auction.settlement_balance_claimed, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:372` |
| `POST /api/v1/impound-processes/:processId/auction/settlement/revert-funset` | impound:transition | platform_admin, tenant_admin, manager | tela web: /patios/patios/:yardId, /patios/processos/:processId | financeiro(settlement.update); custodia(custodyEvent.create); 1 gravação(ões) | auction.settlement_balance_reverted_funset, impound.custody_event.appended | `src/modules/auction/auction.routes.ts:379` |
| `GET /api/v1/patios/dashboard/summary` | impound:read ou impound:read_dashboard | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/painel, /patios/patios, /patios/processos | — | — | `src/modules/patios-dashboard/patios-dashboard.routes.ts:34` |
| `GET /api/v1/vehicle-identities` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/vehicle-identities/vehicle-identity.routes.ts:42` |
| `POST /api/v1/vehicle-identities` | impound:update | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 1 gravação(ões) | vehicle_identity.created | `src/modules/vehicle-identities/vehicle-identity.routes.ts:49` |
| `GET /api/v1/vehicle-identities/:identityId` | impound:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/vehicle-identities/vehicle-identity.routes.ts:56` |
| `PATCH /api/v1/vehicle-identities/:identityId` | impound:update | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 1 gravação(ões) | vehicle_identity.updated | `src/modules/vehicle-identities/vehicle-identity.routes.ts:63` |
| `POST /api/v1/vehicle-identities/:targetId/merge` | vehicle_identity:merge | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 3 gravação(ões) | vehicle_identity.merged | `src/modules/vehicle-identities/vehicle-identity.routes.ts:71` |
| `POST /api/v1/vehicle-identities/:identityId/unmerge-admin` | platform:vehicle-identity-unmerge:manage | platform_admin | nenhum consumidor web achado | 2 gravação(ões) | vehicle_identity.unmerged_admin | `src/modules/vehicle-identities/vehicle-identity.routes.ts:79` |
| `GET /api/v1/authority-credentials` | authority_credentials:manage | platform_admin, tenant_admin | tela web: /cadastros/credenciais-autoridade | — | — | `src/modules/authority/authority-credential.routes.ts:32` |
| `POST /api/v1/authority-credentials` | authority_credentials:manage | platform_admin, tenant_admin | tela web: /cadastros/credenciais-autoridade | 3 gravação(ões) | authority_credential.created, authority_unit.created, authority_unit.default_yard_filled | `src/modules/authority/authority-credential.routes.ts:39` |
| `POST /api/v1/authority-credentials/:credentialId/access-link` | authority_credentials:manage | platform_admin, tenant_admin | tela web: /cadastros/credenciais-autoridade | 1 gravação(ões) | authority_credential.access_link_requested | `src/modules/authority/authority-credential.routes.ts:46` |
| `POST /api/v1/authority-credentials/:credentialId/rotate-password` | authority_credentials:manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | **nenhum** | `src/modules/authority/authority-credential.routes.ts:54` |
| `POST /api/v1/authority-credentials/:credentialId/suspend` | authority_credentials:manage | platform_admin, tenant_admin | nenhum consumidor web achado | 1 gravação(ões) | authority_credential.suspended | `src/modules/authority/authority-credential.routes.ts:61` |
| `POST /api/v1/authority-credentials/:credentialId/reactivate` | authority_credentials:manage | platform_admin, tenant_admin | nenhum consumidor web achado | 1 gravação(ões) | authority_credential.reactivated | `src/modules/authority/authority-credential.routes.ts:69` |
| `POST /api/v1/authority-credentials/:credentialId/revoke` | authority_credentials:manage | platform_admin, tenant_admin | nenhum consumidor web achado | 1 gravação(ões) | authority_credential.revoked | `src/modules/authority/authority-credential.routes.ts:76` |
| `POST /api/v1/authority-credentials/:credentialId/photo-upload` | authority_credentials:manage | platform_admin, tenant_admin | tela web: /cadastros/credenciais-autoridade | — | authority_credential.photo_upload_changed | `src/modules/authority/authority-credential.routes.ts:85` |
| `GET /api/v1/external-consultation-credentials` | authority_credentials:manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/external-vehicle-status/external-credential.routes.ts:17` |
| `POST /api/v1/external-consultation-credentials` | authority_credentials:manage | platform_admin, tenant_admin | nenhum consumidor web achado | 1 gravação(ões) | external_consultation_credential.issued, permission.denied | `src/modules/external-vehicle-status/external-credential.routes.ts:25` |
| `POST /api/v1/external-consultation-credentials/:credentialId/revoke` | authority_credentials:manage | platform_admin, tenant_admin | nenhum consumidor web achado | 1 gravação(ões) | external_consultation_credential.revoked, permission.denied | `src/modules/external-vehicle-status/external-credential.routes.ts:34` |
| `GET /api/v1/authority-units` | authority_units:read | platform_admin, tenant_admin | front fora de tela (shell/sessão) | — | — | `src/modules/authority/authority-unit.routes.ts:35` |
| `POST /api/v1/authority-units` | authority_units:create | platform_admin, tenant_admin | front fora de tela (shell/sessão) | 1 gravação(ões) | authority_unit.created | `src/modules/authority/authority-unit.routes.ts:42` |
| `GET /api/v1/authority-units/:unitId` | authority_units:read | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/authority/authority-unit.routes.ts:49` |
| `GET /api/v1/authority-units/:unitId/yards` | authority_units:read | platform_admin, tenant_admin | front fora de tela (shell/sessão) | — | — | `src/modules/authority/authority-unit.routes.ts:56` |
| `PUT /api/v1/authority-units/:unitId/yards` | authority_units:update | platform_admin, tenant_admin | front fora de tela (shell/sessão) | timeline_os(workOrderEvent.createMany); 3 gravação(ões) | authority_unit.yards_replaced | `src/modules/authority/authority-unit.routes.ts:63` |
| `PATCH /api/v1/authority-units/:unitId` | authority_units:update | platform_admin, tenant_admin | tela web: /cadastros/credenciais-autoridade | timeline_os(workOrderEvent.createMany); 1 gravação(ões) | authority_unit.updated | `src/modules/authority/authority-unit.routes.ts:71` |
| `GET /api/v1/authority-removals` | authority_removals:read | tenant_admin, manager, operator, auditor | tela web: /dispatch/console, /operations/dispatches, /patios/pedidos | — | — | `src/modules/authority/authority-removal-queue.routes.ts:30` |
| `GET /api/v1/authority-removals/preferences` | authority_removals:read | tenant_admin, manager, operator, auditor | tela web: /dispatch/console | — | — | `src/modules/authority/authority-removal-queue.routes.ts:32` |
| `PUT /api/v1/authority-removals/preferences` | authority_removals:read | tenant_admin, manager, operator, auditor | tela web: /dispatch/console | — | **nenhum** | `src/modules/authority/authority-removal-queue.routes.ts:33` |
| `GET /api/v1/authority-removals/claims` | work_orders:claim | field_technician | nenhum consumidor web achado | — | — | `src/modules/authority/authority-removal-queue.routes.ts:34` |
| `GET /api/v1/authority-removals/:callId` | authority_removals:read | tenant_admin, manager, operator, auditor | tela web: /dispatch/console, /patios/pedidos | — | — | `src/modules/authority/authority-removal-queue.routes.ts:35` |
| `GET /api/v1/authority-removals/:callId/handoff` | authority_removals:read | tenant_admin, manager, operator, auditor | nenhum consumidor web achado | — | — | `src/modules/authority/authority-removal-queue.routes.ts:36` |
| `GET /api/v1/authority-removals/:callId/options` | authority_removals:receive | tenant_admin, manager, operator | tela web: /dispatch/console, /patios/pedidos | — | — | `src/modules/authority/authority-removal-queue.routes.ts:37` |
| `GET /api/v1/authority-removals/:callId/photos` | authority_removals:receive | tenant_admin, manager, operator | tela web: /dispatch/console, /patios/pedidos | — | — | `src/modules/authority/authority-removal-queue.routes.ts:39` |
| `GET /api/v1/authority-removals/:callId/photos/:photoRef` | authority_removals:receive | tenant_admin, manager, operator | tela web: /dispatch/console, /patios/pedidos | — | — | `src/modules/authority/authority-removal-queue.routes.ts:40` |
| `PATCH /api/v1/authority-removals/:callId/triage` | authority_removals:receive | tenant_admin, manager, operator | tela web: /dispatch/console, /patios/pedidos | timeline_os(workOrderEvent.create); 2 gravação(ões) | authority_removal.triaged | `src/modules/authority/authority-removal-queue.routes.ts:41` |
| `POST /api/v1/authority-removals/:callId/receive` | authority_removals:receive | tenant_admin, manager, operator | tela web: /dispatch/console, /patios/pedidos | timeline_os(workOrderEvent.create); 2 gravação(ões) | authority_removal.received | `src/modules/authority/authority-removal-queue.routes.ts:42` |
| `POST /api/v1/authority-removals/:callId/claim` | work_orders:claim | field_technician | nenhum consumidor web achado | — | **nenhum** | `src/modules/authority/authority-removal-queue.routes.ts:43` |
| `POST /api/v1/authority-removals/:callId/merge` | authority_removals:receive | tenant_admin, manager, operator | tela web: /dispatch/console, /patios/pedidos | timeline_os(workOrderEvent.create); 2 gravação(ões) | authority_removal.merged | `src/modules/authority/authority-removal-queue.routes.ts:44` |
| `GET /api/v1/letter-cadastros/auctioneers` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/letter-cadastros/letter-cadastros.routes.ts:15` |
| `POST /api/v1/letter-cadastros/auctioneers` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:16` |
| `PUT /api/v1/letter-cadastros/auctioneers/assignments/by-edict` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | official_auctioneer.assigned, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:17` |
| `PATCH /api/v1/letter-cadastros/auctioneers/:id` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | official_auctioneer.updated, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:18` |
| `DELETE /api/v1/letter-cadastros/auctioneers/:id` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | official_auctioneer.updated, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:19` |
| `GET /api/v1/letter-cadastros/signatories` | nenhuma | todos os 9 | tela web: /patios/notificacoes | — | — | `src/modules/letter-cadastros/letter-cadastros.routes.ts:20` |
| `POST /api/v1/letter-cadastros/signatories` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | official_signatory.created, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:21` |
| `PATCH /api/v1/letter-cadastros/signatories/:id` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | official_signatory.updated, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:22` |
| `DELETE /api/v1/letter-cadastros/signatories/:id` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | official_signatory.updated, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:23` |
| `GET /api/v1/letter-cadastros/authority-seals` | nenhuma | todos os 9 | tela web: /patios/notificacoes | — | — | `src/modules/letter-cadastros/letter-cadastros.routes.ts:24` |
| `POST /api/v1/letter-cadastros/authority-seals` | nenhuma | todos os 9 | tela web: /patios/notificacoes | 1 gravação(ões) | official_authority_seal.created, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:25` |
| `PATCH /api/v1/letter-cadastros/authority-seals/:id` | nenhuma | todos os 9 | tela web: /patios/notificacoes | 1 gravação(ões) | official_authority_seal.updated, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:26` |
| `DELETE /api/v1/letter-cadastros/authority-seals/:id` | nenhuma | todos os 9 | nenhum consumidor web achado | 1 gravação(ões) | official_authority_seal.updated, permission.denied | `src/modules/letter-cadastros/letter-cadastros.routes.ts:27` |
| `GET /api/v1/service-quotes` | service_quotes:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/service-quotes/service-quote.routes.ts:33` |
| `POST /api/v1/service-quotes` | service_quotes:create | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | service_quote.created | `src/modules/service-quotes/service-quote.routes.ts:41` |
| `GET /api/v1/service-quotes/options/work-order-yard` | service_quotes:create ou service_quotes:update | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/service-quotes/service-quote.routes.ts:47` |
| `GET /api/v1/service-quotes/:serviceQuoteId` | service_quotes:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/service-quotes/service-quote.routes.ts:53` |
| `PATCH /api/v1/service-quotes/:serviceQuoteId` | service_quotes:update | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | service_quote.updated | `src/modules/service-quotes/service-quote.routes.ts:61` |
| `PATCH /api/v1/service-quotes/:serviceQuoteId/status` | service_quotes:update | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes | 1 gravação(ões) | (nome dinâmico) | `src/modules/service-quotes/service-quote.routes.ts:67` |
| `POST /api/v1/service-quotes/:serviceQuoteId/approve` | service_quotes:approve | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | timeline_os(workOrderEvent.create); 2 gravação(ões) | service_quote.approved | `src/modules/service-quotes/service-quote.routes.ts:76` |
| `POST /api/v1/service-quotes/:serviceQuoteId/reject` | service_quotes:approve | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | service_quote.rejected | `src/modules/service-quotes/service-quote.routes.ts:82` |
| `POST /api/v1/service-quotes/:serviceQuoteId/share` | service_quotes:update | platform_admin, tenant_admin, manager, operator, finance | tela web: /operations/quotes, /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | service_quote.shared | `src/modules/service-quotes/service-quote.routes.ts:89` |
| `GET /api/v1/service-quotes/:serviceQuoteId/items` | service_quotes:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/service-quote-items/service-quote-item.routes.ts:36` |
| `POST /api/v1/service-quotes/:serviceQuoteId/items` | service_quotes:create | platform_admin, tenant_admin, manager, operator, finance | nenhum consumidor web achado | 1 gravação(ões) | service_quote.item_added | `src/modules/service-quote-items/service-quote-item.routes.ts:44` |
| `PATCH /api/v1/service-quotes/:serviceQuoteId/items/:itemId` | service_quotes:update | platform_admin, tenant_admin, manager, operator, finance | nenhum consumidor web achado | 1 gravação(ões) | service_quote.item_updated | `src/modules/service-quote-items/service-quote-item.routes.ts:52` |
| `DELETE /api/v1/service-quotes/:serviceQuoteId/items/:itemId` | service_quotes:update | platform_admin, tenant_admin, manager, operator, finance | nenhum consumidor web achado | 1 gravação(ões) | service_quote.item_deleted | `src/modules/service-quote-items/service-quote-item.routes.ts:60` |
| `GET /api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-order-financials/work-order-financial.routes.ts:44` |
| `POST /api/v1/work-orders/:workOrderId/financial-items` | work_order_financials:create | platform_admin, tenant_admin, manager, operator, finance | tela web: /work-orders, /work-orders/:workOrderId | financeiro(workOrderFinancialItem.create) | work_order.financial_item_added | `src/modules/work-order-financials/work-order-financial.routes.ts:52` |
| `PATCH /api/v1/work-orders/:workOrderId/financial-items/:itemId` | work_order_financials:update | platform_admin, tenant_admin, manager, operator, finance | tela web: /work-orders, /work-orders/:workOrderId | financeiro(workOrderFinancialItem.updateManyAndReturn) | work_order.financial_item_updated | `src/modules/work-order-financials/work-order-financial.routes.ts:60` |
| `DELETE /api/v1/work-orders/:workOrderId/financial-items/:itemId` | work_order_financials:update | platform_admin, tenant_admin, manager, operator, finance | tela web: /work-orders, /work-orders/:workOrderId | financeiro(workOrderFinancialItem.updateManyAndReturn) | work_order.financial_item_deleted | `src/modules/work-order-financials/work-order-financial.routes.ts:68` |
| `POST /api/v1/work-orders/:workOrderId/invoice` | financial_titles:create | platform_admin, tenant_admin, finance | tela web: /work-orders, /work-orders/:workOrderId | financeiro(workOrderFinancialItem.updateMany); financeiro(financialTitle.create); notificacao(scheduledNotification.create); notificacao(new PrismaScheduledNotificationRepository(tx).create) (+6); 3 gravação(ões) | work_order.invoiced | `src/modules/work-order-financials/work-order-financial.routes.ts:77` |
| `GET /api/v1/work-orders/:workOrderId/comments` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-order-comments/work-order-comment.routes.ts:37` |
| `POST /api/v1/work-orders/:workOrderId/comments` | work_orders:comment | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders, /work-orders/:workOrderId | 2 gravação(ões) | work_order.comment_added | `src/modules/work-order-comments/work-order-comment.routes.ts:45` |
| `PATCH /api/v1/work-orders/:workOrderId/comments/:commentId` | work_orders:comment | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | work_order.comment_edited | `src/modules/work-order-comments/work-order-comment.routes.ts:53` |
| `DELETE /api/v1/work-orders/:workOrderId/comments/:commentId` | work_orders:comment | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /work-orders, /work-orders/:workOrderId | 1 gravação(ões) | work_order.comment_deleted | `src/modules/work-order-comments/work-order-comment.routes.ts:61` |
| `POST /api/v1/work-orders/:workOrderId/comments/:commentId/tags/:tagId` | work_orders:comment | platform_admin, tenant_admin, manager, operator, field_technician | front fora de tela (shell/sessão) | 1 gravação(ões) | work_order.comment_tag_attached | `src/modules/work-order-comments/work-order-comment.routes.ts:70` |
| `DELETE /api/v1/work-orders/:workOrderId/comments/:commentId/tags/:tagId` | work_orders:comment | platform_admin, tenant_admin, manager, operator, field_technician | front fora de tela (shell/sessão) | 1 gravação(ões) | work_order.comment_tag_detached | `src/modules/work-order-comments/work-order-comment.routes.ts:78` |
| `GET /api/v1/work-orders/:workOrderId/audit-logs` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /work-orders, /work-orders/:workOrderId | — | — | `src/modules/work-order-audit-logs/work-order-audit-log.routes.ts:33` |
| `POST /api/v1/branches/receita-lookup` | branches:update | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 2 gravação(ões) | branch.receita_lookup | `src/modules/branches/branch.routes.ts:45` |
| `GET /api/v1/branches` | branches:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/equipes, /cadastros/filiais, /cadastros/fornecedores, /finance, /patios/patios, /patios/patios/:yardId, /work-orders/new | — | — | `src/modules/branches/branch.routes.ts:64` |
| `POST /api/v1/branches` | branches:create | platform_admin, tenant_admin, manager | tela web: /cadastros/filiais | 1 gravação(ões) | branch.created | `src/modules/branches/branch.routes.ts:72` |
| `GET /api/v1/branches/:branchId` | branches:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/filiais | — | — | `src/modules/branches/branch.routes.ts:80` |
| `PATCH /api/v1/branches/:branchId` | branches:update | platform_admin, tenant_admin, manager | tela web: /cadastros/filiais | 1 gravação(ões) | branch.deactivated, branch.updated | `src/modules/branches/branch.routes.ts:88` |
| `POST /api/v1/branches/:branchId/logo` | branches:update | platform_admin, tenant_admin, manager | tela web: /cadastros/filiais | financeiro(financialCashSession.create); financeiro(financialCashSession.update); 4 gravação(ões) | branch.logo_uploaded, financial_cash_session.difference_reviewed | `src/modules/branches/branch.routes.ts:99` |
| `GET /api/v1/branches/:branchId/logo` | nenhuma | todos os 9 | tela web: /cadastros/filiais | — | — | `src/modules/branches/branch.routes.ts:107` |
| `GET /api/v1/branches/logo-by-yard/:yardId` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/branches/branch.routes.ts:119` |
| `DELETE /api/v1/branches/:branchId/logo` | branches:update | platform_admin, tenant_admin, manager | tela web: /cadastros/filiais | financeiro(financialCashSession.create); financeiro(financialCashSession.update); 3 gravação(ões) | branch.logo_removed, financial_cash_session.difference_reviewed | `src/modules/branches/branch.routes.ts:129` |
| `GET /api/v1/suppliers` | suppliers:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/fornecedores, /cadastros/guincheiros, /finance, /users | — | — | `src/modules/suppliers/supplier.routes.ts:31` |
| `POST /api/v1/suppliers` | suppliers:create | platform_admin, tenant_admin, manager | tela web: /cadastros/fornecedores, /finance | 3 gravação(ões) | supplier.access_scopes_reconciled, supplier.created | `src/modules/suppliers/supplier.routes.ts:39` |
| `GET /api/v1/suppliers/:supplierId` | suppliers:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/fornecedores | — | — | `src/modules/suppliers/supplier.routes.ts:47` |
| `PATCH /api/v1/suppliers/:supplierId` | suppliers:update | platform_admin, tenant_admin, manager | tela web: /cadastros/fornecedores, /finance | 3 gravação(ões) | supplier.access_scopes_reconciled, supplier.deactivated, supplier.updated | `src/modules/suppliers/supplier.routes.ts:55` |
| `GET /api/v1/purchase-quotes` | purchase_quotes:read | nenhum | front fora de tela (shell/sessão) | — | — | `src/modules/purchase-quotes/purchase-quote.routes.ts:38` |
| `POST /api/v1/purchase-quotes` | purchase_quotes:create | nenhum | nenhum consumidor web achado | 2 gravação(ões) | purchase_quote.created | `src/modules/purchase-quotes/purchase-quote.routes.ts:46` |
| `GET /api/v1/purchase-quotes/:quoteId` | purchase_quotes:read | nenhum | front fora de tela (shell/sessão) | — | — | `src/modules/purchase-quotes/purchase-quote.routes.ts:54` |
| `PATCH /api/v1/purchase-quotes/:quoteId` | purchase_quotes:create | nenhum | nenhum consumidor web achado | aprovacao(store.requestApproval); aprovacao(this.approvals.request); aprovacao(new PrismaApprovalRepository(this.client).request); aprovacao(operationalApproval.createManyAndReturn); 4 gravação(ões) | approval.requested, purchase_quote.updated | `src/modules/purchase-quotes/purchase-quote.routes.ts:62` |
| `POST /api/v1/purchase-quotes/:quoteId/approve` | purchase_quotes:approve | nenhum | nenhum consumidor web achado | notificacao(this.notifyDecision); aprovacao(operationalApproval.updateManyAndReturn); notificacao(this.notifications.createNotification); notificacao(notification.create) (+2); 3 gravação(ões) | approval.approved, approval.rejected, approval.self_decision_denied, purchase_quote.approved | `src/modules/purchase-quotes/purchase-quote.routes.ts:70` |
| `POST /api/v1/purchase-quotes/:quoteId/reject` | purchase_quotes:approve | nenhum | nenhum consumidor web achado | notificacao(this.notifyDecision); aprovacao(operationalApproval.updateManyAndReturn); notificacao(this.notifications.createNotification); notificacao(notification.create) (+2); 3 gravação(ões) | approval.approved, approval.rejected, approval.self_decision_denied, purchase_quote.rejected | `src/modules/purchase-quotes/purchase-quote.routes.ts:78` |
| `POST /api/v1/purchase-quotes/:quoteId/share` | purchase_quotes:share | nenhum | front fora de tela (shell/sessão) | 1 gravação(ões) | (nome dinâmico) | `src/modules/purchase-quotes/purchase-quote.routes.ts:86` |
| `POST /api/v1/purchase-quotes/:quoteId/share/revoke` | purchase_quotes:share | nenhum | front fora de tela (shell/sessão) | 2 gravação(ões) | (nome dinâmico) | `src/modules/purchase-quotes/purchase-quote.routes.ts:95` |
| `GET /api/v1/purchase-orders` | purchase_orders:read ou screen:fleet.purchase-orders | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor, support | front fora de tela (shell/sessão) | — | — | `src/modules/purchase-orders/purchase-order.routes.ts:15` |
| `POST /api/v1/purchase-orders` | purchase_orders:create ou screen:fleet.purchase-orders | platform_admin, tenant_admin, manager, operator, inventory | nenhum consumidor web achado | 2 gravação(ões) | purchase_order.created | `src/modules/purchase-orders/purchase-order.routes.ts:16` |
| `GET /api/v1/purchase-orders/:purchaseOrderId` | purchase_orders:read ou screen:fleet.purchase-orders | platform_admin, tenant_admin, manager, operator, finance, inventory, auditor, support | nenhum consumidor web achado | — | — | `src/modules/purchase-orders/purchase-order.routes.ts:17` |
| `PATCH /api/v1/purchase-orders/:purchaseOrderId` | purchase_orders:update ou screen:fleet.purchase-orders | manager, operator | front fora de tela (shell/sessão) | aprovacao(store.requestApproval); aprovacao(this.approvals.request); aprovacao(new PrismaApprovalRepository(this.client).request); aprovacao(operationalApproval.createManyAndReturn); 3 gravação(ões) | approval.requested | `src/modules/purchase-orders/purchase-order.routes.ts:18` |
| `POST /api/v1/purchase-orders/:purchaseOrderId/approve` | purchase_orders:approve ou screen:fleet.purchase-orders | tenant_admin, finance | front fora de tela (shell/sessão) | notificacao(this.notifyDecision); aprovacao(operationalApproval.updateManyAndReturn); notificacao(this.notifications.createNotification); notificacao(notification.create) (+2); 2 gravação(ões) | approval.approved, approval.rejected, approval.self_decision_denied, purchase_order.approved | `src/modules/purchase-orders/purchase-order.routes.ts:19` |
| `POST /api/v1/purchase-orders/:purchaseOrderId/reject` | purchase_orders:approve ou screen:fleet.purchase-orders | tenant_admin, finance | front fora de tela (shell/sessão) | notificacao(this.notifyDecision); aprovacao(operationalApproval.updateManyAndReturn); notificacao(this.notifications.createNotification); notificacao(notification.create) (+2); 2 gravação(ões) | approval.approved, approval.rejected, approval.self_decision_denied, purchase_order.rejected | `src/modules/purchase-orders/purchase-order.routes.ts:20` |
| `POST /api/v1/purchase-orders/:purchaseOrderId/receive` | purchase_orders:receive ou screen:fleet.purchase-orders | manager, inventory | nenhum consumidor web achado | financeiro(financialTitle.create); estoque(inventoryItem.updateMany); estoque(stockMovement.create); 2 gravação(ões) | **nenhum** | `src/modules/purchase-orders/purchase-order.routes.ts:21` |
| `GET /api/v1/provider-vehicles` | provider_vehicles:read | platform_admin, tenant_admin | tela web: /cadastros/guincheiros, /users | — | — | `src/modules/provider-vehicles/provider-vehicle.routes.ts:31` |
| `POST /api/v1/provider-vehicles` | provider_vehicles:create | platform_admin, tenant_admin | front fora de tela (shell/sessão) | 1 gravação(ões) | provider_vehicle.created | `src/modules/provider-vehicles/provider-vehicle.routes.ts:39` |
| `GET /api/v1/provider-vehicles/:vehicleId` | provider_vehicles:read | platform_admin, tenant_admin | front fora de tela (shell/sessão) | — | — | `src/modules/provider-vehicles/provider-vehicle.routes.ts:47` |
| `PATCH /api/v1/provider-vehicles/:vehicleId` | provider_vehicles:update | platform_admin, tenant_admin | tela web: /patios/processos/:processId | 1 gravação(ões) | (nome dinâmico) | `src/modules/provider-vehicles/provider-vehicle.routes.ts:55` |
| `GET /api/v1/tow-drivers` | tow_drivers:read | platform_admin, tenant_admin | tela web: /cadastros/guincheiros | — | — | `src/modules/tow-drivers/tow-driver.routes.ts:31` |
| `POST /api/v1/tow-drivers` | tow_drivers:create | platform_admin, tenant_admin | tela web: /cadastros/guincheiros | 1 gravação(ões) | tow_driver.created | `src/modules/tow-drivers/tow-driver.routes.ts:39` |
| `POST /api/v1/tow-drivers/from-user` | tow_drivers:create | platform_admin, tenant_admin | tela web: /users | 1 gravação(ões) | tow_driver.linked_from_user | `src/modules/tow-drivers/tow-driver.routes.ts:47` |
| `GET /api/v1/tow-drivers/:driverId` | tow_drivers:read | platform_admin, tenant_admin | tela web: /cadastros/guincheiros | — | — | `src/modules/tow-drivers/tow-driver.routes.ts:55` |
| `PATCH /api/v1/tow-drivers/:driverId` | tow_drivers:update | platform_admin, tenant_admin | tela web: /cadastros/guincheiros | 1 gravação(ões) | tow_driver.deactivated, tow_driver.updated | `src/modules/tow-drivers/tow-driver.routes.ts:63` |
| `GET /api/v1/financial-accounts` | financial_accounts:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance, /finance/cheques, /patios/patios, /patios/patios/:yardId | — | — | `src/modules/financial-accounts/financial-account.routes.ts:31` |
| `POST /api/v1/financial-accounts` | financial_accounts:create | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialAccount.create) | financial_account.created | `src/modules/financial-accounts/financial-account.routes.ts:41` |
| `GET /api/v1/financial-accounts/:financialAccountId` | financial_accounts:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance, /finance/cheques | — | — | `src/modules/financial-accounts/financial-account.routes.ts:49` |
| `PATCH /api/v1/financial-accounts/:financialAccountId` | financial_accounts:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialAccount.updateManyAndReturn) | financial_account.updated | `src/modules/financial-accounts/financial-account.routes.ts:57` |
| `PUT /api/v1/financial-accounts/:financialAccountId/yards` | financial_accounts:update | platform_admin, tenant_admin, finance | nenhum consumidor web achado | financeiro(financialAccountYard.createMany); 1 gravação(ões) | financial_account.yards_replaced | `src/modules/financial-accounts/financial-account.routes.ts:67` |
| `DELETE /api/v1/financial-accounts/:financialAccountId` | financial_accounts:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialAccount.updateManyAndReturn) | financial_account.deleted | `src/modules/financial-accounts/financial-account.routes.ts:76` |
| `GET /api/v1/financial-titles` | tenant | nenhum | tela web: /cadastros/clientes, /cadastros/fornecedores, /finance, /finance/cheques | — | — | `src/modules/financial-titles/financial-title.routes.ts:33` |
| `POST /api/v1/financial-titles` | tenant | nenhum | tela web: /finance | financeiro(financialTitle.create); financeiro(financialTitleChange.create); 4 gravação(ões) | supplier.access_scopes_reconciled | `src/modules/financial-titles/financial-title.routes.ts:41` |
| `POST /api/v1/financial-titles/installments` | tenant | nenhum | tela web: /finance | financeiro(financialTitle.create); financeiro(financialTitleChange.create); 4 gravação(ões) | supplier.access_scopes_reconciled | `src/modules/financial-titles/financial-title.routes.ts:51` |
| `POST /api/v1/financial-titles/installments/preview` | tenant | nenhum | tela web: /finance | — | **nenhum** | `src/modules/financial-titles/financial-title.routes.ts:60` |
| `GET /api/v1/financial-titles/next-document` | tenant | nenhum | tela web: /finance | — | — | `src/modules/financial-titles/financial-title.routes.ts:70` |
| `GET /api/v1/financial-titles/:financialTitleId` | tenant | nenhum | tela web: /finance, /finance/cheques, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/financial-titles/financial-title.routes.ts:78` |
| `GET /api/v1/financial-titles/:financialTitleId/history` | tenant | nenhum | tela web: /finance | — | — | `src/modules/financial-titles/financial-title.routes.ts:88` |
| `POST /api/v1/financial-titles/:financialTitleId/classification` | tenant | nenhum | tela web: /finance | financeiro(financial_titles); financeiro(financialTitleChange.create) | **nenhum** | `src/modules/financial-titles/financial-title.routes.ts:96` |
| `PATCH /api/v1/financial-titles/:financialTitleId/status` | tenant | nenhum | nenhum consumidor web achado | financeiro(financialTitle.updateManyAndReturn); financeiro(financialTitleChange.create) | (nome dinâmico) | `src/modules/financial-titles/financial-title.routes.ts:104` |
| `PATCH /api/v1/financial-titles/:financialTitleId` | tenant | nenhum | tela web: /finance | financeiro(financial_titles); financeiro(financialTitleChange.create); 4 gravação(ões) | supplier.access_scopes_reconciled | `src/modules/financial-titles/financial-title.routes.ts:112` |
| `DELETE /api/v1/financial-titles/:financialTitleId` | tenant | nenhum | tela web: /finance | financeiro(financial_titles); financeiro(financialTitleChange.create) | (nome dinâmico) | `src/modules/financial-titles/financial-title.routes.ts:121` |
| `GET /api/v1/financial-entries` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance | — | — | `src/modules/financial-entries/financial-entry.routes.ts:32` |
| `GET /api/v1/financial-entries/reconciliation-policy` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance | — | — | `src/modules/financial-entries/financial-entry.routes.ts:42` |
| `GET /api/v1/financial-entries/aggregate` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance | — | — | `src/modules/financial-entries/financial-entry.routes.ts:51` |
| `POST /api/v1/financial-entries` | financial_entries:create | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialEntry.create) | financial_entry.created | `src/modules/financial-entries/financial-entry.routes.ts:59` |
| `GET /api/v1/financial-entries/:financialEntryId` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance | — | — | `src/modules/financial-entries/financial-entry.routes.ts:67` |
| `PATCH /api/v1/financial-entries/:financialEntryId` | financial_entries:update | platform_admin, tenant_admin, finance | nenhum consumidor web achado | financeiro(financialEntry.updateManyAndReturn) | financial_entry.updated | `src/modules/financial-entries/financial-entry.routes.ts:75` |
| `DELETE /api/v1/financial-entries/:financialEntryId` | financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialEntry.updateManyAndReturn) | financial_entry.deleted | `src/modules/financial-entries/financial-entry.routes.ts:84` |
| `POST /api/v1/financial-entries/:financialEntryId/reverse` | financial_entries:reverse | tenant_admin, finance | tela web: /finance | financeiro(financialEntry.create); financeiro(financial_titles); financeiro(financialTitleAbatement.create) | financial_entry.reversed | `src/modules/financial-entries/financial-entry.routes.ts:93` |
| `PATCH /api/v1/financial-entries/:financialEntryId/reconcile` | financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialEntry.updateManyAndReturn) | (nome dinâmico) | `src/modules/financial-entries/financial-entry.routes.ts:104` |
| `POST /api/v1/financial-titles/:financialTitleId/pay` | financial_entries:create | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialEntry.create); financeiro(financial_titles); financeiro(financialTitleAbatement.create) | financial_entry.title_settled | `src/modules/financial-entries/financial-entry.routes.ts:114` |
| `GET /api/v1/financial-accounts/:financialAccountId/balance` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance, /finance/cheques | — | — | `src/modules/financial-entries/financial-entry.routes.ts:124` |
| `GET /api/v1/financial-accounts/:financialAccountId/statement` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance | — | — | `src/modules/financial-entries/financial-entry.routes.ts:134` |
| `POST /api/v1/financial-title-settlement-batches` | financial_entries:create | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(cheque.create); financeiro(financialSettlementBatch.create); financeiro(financialEntry.create); financeiro(financial_titles) (+1) | financial_settlement_batch.created | `src/modules/financial-entries/financial-settlement-batch.routes.ts:18` |
| `POST /api/v1/financial-title-settlement-batches/preview` | financial_entries:create | platform_admin, tenant_admin, finance | nenhum consumidor web achado | financeiro(cheque.create); financeiro(financialSettlementBatch.create); financeiro(financialEntry.create); financeiro(financial_titles) (+1) | **nenhum** | `src/modules/financial-entries/financial-settlement-batch.routes.ts:23` |
| `GET /api/v1/financial-title-settlement-batches` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/financial-entries/financial-settlement-batch.routes.ts:28` |
| `GET /api/v1/financial-title-settlement-batches/:settlementBatchId` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/financial-entries/financial-settlement-batch.routes.ts:33` |
| `GET /api/v1/financial-yard-stamps/pending` | financial_titles:update ou financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | — | — | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:30` |
| `GET /api/v1/financial-yard-stamps/batches` | financial_titles:update ou financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | — | — | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:31` |
| `POST /api/v1/financial-yard-stamps/batches` | financial_titles:update ou financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialYardStampBatch.create); financeiro(financialYardStampItem.createMany) | financial_yard_stamp.draft_created | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:32` |
| `GET /api/v1/financial-yard-stamps/batches/:batchId` | financial_titles:update ou financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | — | — | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:33` |
| `POST /api/v1/financial-yard-stamps/batches/:batchId/exclude` | financial_titles:update ou financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialYardStampItem.updateMany) | **nenhum** | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:38` |
| `POST /api/v1/financial-yard-stamps/batches/:batchId/apply` | financial_titles:update ou financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financial_titles); financeiro(cheques); financeiro(financial_entries); financeiro(financialYardStampItem.updateMany) (+2) | financial_yard_stamp.applied | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:39` |
| `POST /api/v1/financial-yard-stamps/batches/:batchId/undo` | financial_titles:update ou financial_entries:update | platform_admin, tenant_admin, finance | tela web: /finance | financeiro(financialYardStampItem.updateMany); financeiro(financialYardStampBatch.updateMany); financeiro(financial_titles); financeiro(cheques) (+1) | financial_yard_stamp.undone | `src/modules/financial-yard-stamps/financial-yard-stamp.routes.ts:40` |
| `GET /api/v1/financial-cash-sessions/current` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/financial-cash-sessions/financial-cash-session.routes.ts:18` |
| `POST /api/v1/financial-cash-sessions/open` | financial_entries:create | platform_admin, tenant_admin, finance | nenhum consumidor web achado | financeiro(financialCashSession.create); financeiro(financialCashSession.update) | financial_cash_session.difference_reviewed, financial_cash_session.opened | `src/modules/financial-cash-sessions/financial-cash-session.routes.ts:23` |
| `POST /api/v1/financial-cash-sessions/:cashSessionId/close` | financial_entries:update | platform_admin, tenant_admin, finance | nenhum consumidor web achado | financeiro(financialCashSession.create); financeiro(financialCashSession.update) | financial_cash_session.closed, financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/financial-cash-session.routes.ts:28` |
| `GET /api/v1/yard-cash-sessions/cash-out-limit` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/financial-cash-sessions/cash-out.routes.ts:54` |
| `PATCH /api/v1/yard-cash-sessions/cash-out-limit` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | 1 gravação(ões) | **nenhum** | `src/modules/financial-cash-sessions/cash-out.routes.ts:58` |
| `GET /api/v1/yard-cash-sessions/cash-outs/pending` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/financial-cash-sessions/cash-out.routes.ts:62` |
| `POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/approve` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update); financeiro(financialEntry.create); financeiro(financial_titles) (+1); 2 gravação(ões) | financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/cash-out.routes.ts:66` |
| `POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/reject` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update); financeiro(financialEntry.create); financeiro(financial_titles) (+1); 2 gravação(ões) | financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/cash-out.routes.ts:74` |
| `POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/reverse` | charging:settle ou screen:impound_settlement ou charging:cash_out | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update); financeiro(financialEntry.create); financeiro(financial_titles) (+1); 2 gravação(ões) | cash_out.reversed, financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/cash-out.routes.ts:78` |
| `POST /api/v1/yard-cash-sessions/cash-outs/:cashOutId/finance-reverse` | financial_entries:reverse | tenant_admin, finance | nenhum consumidor web achado | financeiro(financialCashSession.create); financeiro(financialCashSession.update); financeiro(financialEntry.create); financeiro(financial_titles) (+1); 2 gravação(ões) | cash_out.finance_reversed, financial_cash_session.difference_reviewed, permission.denied | `src/modules/financial-cash-sessions/cash-out.routes.ts:92` |
| `POST /api/v1/yard-cash-sessions/:cashSessionId/cash-outs` | charging:settle ou screen:impound_settlement ou charging:cash_out | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update); financeiro(financialEntry.create); financeiro(financial_titles) (+1); 2 gravação(ões) | financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/cash-out.routes.ts:103` |
| `POST /api/v1/yard-cash-sessions/:cashSessionId/cash-ins` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update); financeiro(financialEntry.create); financeiro(financial_titles) (+1); 2 gravação(ões) | cash_in.registered, financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/cash-in.routes.ts:21` |
| `POST /api/v1/yard-cash-sessions/cash-ins/:cashInId/reverse` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update); financeiro(financialEntry.create); financeiro(financial_titles) (+1); 2 gravação(ões) | cash_in.reversed, financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/cash-in.routes.ts:33` |
| `GET /api/v1/yard-cash-sessions` | nenhuma | todos os 9 | tela web: /finance, /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:26` |
| `GET /api/v1/yard-cash-sessions/movements` | screen:patios.cash | tenant_admin, manager | front fora de tela (shell/sessão) | — | — | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:31` |
| `GET /api/v1/yard-cash-sessions/history` | screen:patios.cash | tenant_admin, manager | nenhum consumidor web achado | — | — | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:37` |
| `GET /api/v1/yard-cash-sessions/:cashSessionId` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:43` |
| `POST /api/v1/yard-cash-sessions/open` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update) | financial_cash_session.difference_reviewed, financial_cash_session.opened | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:48` |
| `POST /api/v1/yard-cash-sessions/:cashSessionId/close` | nenhuma | todos os 9 | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update) | financial_cash_session.closed, financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:53` |
| `POST /api/v1/yard-cash-sessions/:cashSessionId/review` | screen:patios.cash ou charging:reverse_settlement | tenant_admin, manager | front fora de tela (shell/sessão) | financeiro(financialCashSession.create); financeiro(financialCashSession.update) | financial_cash_session.difference_reviewed | `src/modules/financial-cash-sessions/yard-cash-session.routes.ts:58` |
| `GET /api/v1/financial-settlements` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /cadastros/clientes, /cadastros/fornecedores, /finance | — | — | `src/modules/financial-entries/financial-settlement.routes.ts:35` |
| `GET /api/v1/financial-periods` | financial_period:read | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/financial-period-closes/financial-period-close.routes.ts:32` |
| `GET /api/v1/financial-periods/:period` | financial_period:read | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/financial-period-closes/financial-period-close.routes.ts:38` |
| `POST /api/v1/financial-periods/:period/close` | financial_period:close | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(financialPeriodClose.upsert) | financial_period.closed | `src/modules/financial-period-closes/financial-period-close.routes.ts:45` |
| `POST /api/v1/financial-periods/:period/reopen` | financial_period:reopen | platform_admin, tenant_admin | front fora de tela (shell/sessão) | financeiro(financialPeriodClose.update) | financial_period.reopened | `src/modules/financial-period-closes/financial-period-close.routes.ts:52` |
| `GET /api/v1/cheques` | cheques:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance, /finance/cheques | — | — | `src/modules/cheques/cheque.routes.ts:34` |
| `POST /api/v1/cheques` | cheques:create | platform_admin, tenant_admin, finance | tela web: /finance/cheques | financeiro(cheque.create) | cheque.registered | `src/modules/cheques/cheque.routes.ts:42` |
| `GET /api/v1/cheques/:chequeId` | cheques:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance, /finance/cheques | — | — | `src/modules/cheques/cheque.routes.ts:50` |
| `PATCH /api/v1/cheques/:chequeId` | cheques:update | platform_admin, tenant_admin, finance | tela web: /finance/cheques | financeiro(cheque.updateManyAndReturn) | cheque.updated | `src/modules/cheques/cheque.routes.ts:58` |
| `DELETE /api/v1/cheques/:chequeId` | cheques:update | platform_admin, tenant_admin, finance | tela web: /finance/cheques | financeiro(cheque.updateManyAndReturn) | cheque.deleted | `src/modules/cheques/cheque.routes.ts:67` |
| `POST /api/v1/cheques/:chequeId/deposit` | cheques:update | platform_admin, tenant_admin, finance | tela web: /finance/cheques | financeiro(cheque.updateManyAndReturn) | cheque.deposited | `src/modules/cheques/cheque.routes.ts:76` |
| `POST /api/v1/cheques/:chequeId/cancel` | cheques:update | platform_admin, tenant_admin, finance | tela web: /finance, /finance/cheques | financeiro(cheque.updateManyAndReturn) | cheque.cancelled | `src/modules/cheques/cheque.routes.ts:84` |
| `POST /api/v1/cheques/:chequeId/clear` | cheques:update ou financial_entries:create | platform_admin, tenant_admin, finance | tela web: /finance/cheques | financeiro(cheque.updateManyAndReturn); financeiro(financialEntry.create); financeiro(financial_titles) | cheque.cleared | `src/modules/cheques/cheque.routes.ts:93` |
| `POST /api/v1/cheques/:chequeId/unlink-title` | cheques:unlink_title | platform_admin, tenant_admin | tela web: /finance | financeiro(cheque.updateManyAndReturn) | (nome dinâmico) | `src/modules/cheques/cheque.routes.ts:104` |
| `POST /api/v1/cheques/:chequeId/bounce` | cheques:update | platform_admin, tenant_admin, finance | tela web: /finance/cheques | financeiro(cheque.updateManyAndReturn); financeiro(financialEntry.create); financeiro(financial_titles) | cheque.bounced | `src/modules/cheques/cheque.routes.ts:114` |
| `GET /api/v1/financial-summary` | financial_entries:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance, /finance/cheques | — | — | `src/modules/financial-summary/financial-summary.routes.ts:26` |
| `GET /api/v1/group-panel/scope` | nenhuma | todos os 9 | tela web: /group | — | — | `src/modules/group-panel/group-panel.routes.ts:27` |
| `GET /api/v1/group-panel/summary` | nenhuma | todos os 9 | tela web: /group | — | — | `src/modules/group-panel/group-panel.routes.ts:34` |
| `GET /api/v1/fiscal/configuration` | fiscal_documents:read ou fiscal_config:manage | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fiscal/fiscal.routes.ts:42` |
| `POST /api/v1/fiscal/service-classifications` | fiscal_config:manage | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 1 gravação(ões) | fiscal.service_classification.created | `src/modules/fiscal/fiscal.routes.ts:43` |
| `GET /api/v1/fiscal/yards/:yardId/charge-service-links` | fiscal_config:manage | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | — | — | `src/modules/fiscal/fiscal.routes.ts:44` |
| `PUT /api/v1/fiscal/yards/:yardId/charge-service-links` | fiscal_config:manage | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | 3 gravação(ões) | fiscal.charge_service_link.saved, fiscal.service_classification.activated, fiscal.service_classification.municipal_evidence_recorded | `src/modules/fiscal/fiscal.routes.ts:45` |
| `PUT /api/v1/fiscal/service-classifications/:classificationId/municipal-evidence` | fiscal_config:manage | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | 1 gravação(ões) | fiscal.charge_service_link.saved, fiscal.service_classification.activated, fiscal.service_classification.municipal_evidence_recorded | `src/modules/fiscal/fiscal.routes.ts:46` |
| `POST /api/v1/fiscal/service-classifications/:classificationId/activate` | fiscal_config:manage | platform_admin, tenant_admin, manager | front fora de tela (shell/sessão) | 1 gravação(ões) | fiscal.charge_service_link.saved, fiscal.service_classification.activated, fiscal.service_classification.municipal_evidence_recorded | `src/modules/fiscal/fiscal.routes.ts:47` |
| `POST /api/v1/fiscal/tax-rules` | fiscal_config:manage | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 2 gravação(ões) | fiscal.tax_rule.created | `src/modules/fiscal/fiscal.routes.ts:48` |
| `POST /api/v1/fiscal/issuer-settings` | fiscal_config:manage | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 2 gravação(ões) | fiscal.issuer_setting.created | `src/modules/fiscal/fiscal.routes.ts:49` |
| `POST /api/v1/impound-processes/:processId/charges/:chargeId/nfse` | fiscal_documents:issue ou screen:patios:processo:nfse | platform_admin, tenant_admin, manager, finance | tela web: /patios/processos/:processId | 1 gravação(ões) | fiscal.charge_service_link.saved, fiscal.document.issue_requested, fiscal.service_classification.activated, fiscal.service_classification.municipal_evidence_recorded | `src/modules/fiscal/fiscal.routes.ts:53` |
| `GET /api/v1/impound-processes/:processId/charges/:chargeId/nfse/eligibility` | fiscal_documents:issue ou screen:patios:processo:nfse | platform_admin, tenant_admin, manager, finance | tela web: /patios/processos/:processId | — | — | `src/modules/fiscal/fiscal.routes.ts:59` |
| `GET /api/v1/impound-processes/:processId/charges/:chargeId/nfse` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/fiscal/fiscal.routes.ts:68` |
| `GET /api/v1/fiscal/documents` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/processos, /patios/processos/:processId | — | — | `src/modules/fiscal/fiscal.routes.ts:73` |
| `GET /api/v1/fiscal/documents/daily-summary` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fiscal/fiscal.routes.ts:80` |
| `GET /api/v1/fiscal/documents/report` | fiscal_documents:read ou reports:read ou reports:money:read ou reports:export | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/fiscal/fiscal.routes.ts:89` |
| `GET /api/v1/fiscal/documents/:id/print` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fiscal/fiscal.routes.ts:109` |
| `GET /api/v1/fiscal/documents/:documentId` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/fiscal/fiscal.routes.ts:118` |
| `POST /api/v1/fiscal/documents/:documentId/refresh` | fiscal_documents:refresh | nenhum | front fora de tela (shell/sessão) | 2 gravação(ões) | fiscal.document.refresh | `src/modules/fiscal/fiscal.routes.ts:127` |
| `POST /api/v1/fiscal/documents/:documentId/cancel` | fiscal_documents:cancel | nenhum | front fora de tela (shell/sessão) | 6 gravação(ões) | fiscal.cte.cancel_pending, fiscal.cte.cancel_refused, fiscal.cte.cancelled, fiscal.document.cancel_requested | `src/modules/fiscal/fiscal.routes.ts:132` |
| `POST /api/v1/fiscal/documents/:documentId/archive` | fiscal_documents:archive_rejected | nenhum | front fora de tela (shell/sessão) | 4 gravação(ões) | fiscal.document.archived | `src/modules/fiscal/fiscal.routes.ts:137` |
| `GET /api/v1/impound-processes/:processId/charges/:chargeId/nfse/pdf` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/processos, /patios/processos/:processId | — | — | `src/modules/fiscal/fiscal.routes.ts:142` |
| `GET /api/v1/impound-processes/:processId/nfse` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/processos/:processId | — | — | `src/modules/fiscal/fiscal.routes.ts:150` |
| `GET /api/v1/impound-nfse/summary` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/processos | — | — | `src/modules/fiscal/fiscal.routes.ts:155` |
| `GET /api/v1/impound-processes/:processId/fiscal-documents` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/fiscal/fiscal.routes.ts:160` |
| `GET /api/v1/fiscal/process-summaries` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/processos | — | — | `src/modules/fiscal/fiscal.routes.ts:165` |
| `POST /api/v1/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:issue ou screen:patios:processo:nfse | platform_admin, tenant_admin, manager, finance | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | (nome dinâmico) | `src/modules/fiscal/fiscal.routes.ts:170` |
| `GET /api/v1/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/patios/:yardId, /patios/processos, /patios/processos/:processId | — | — | `src/modules/fiscal/fiscal.routes.ts:176` |
| `POST /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/void` | fiscal_documents:issue ou screen:patios:processo:nfse | platform_admin, tenant_admin, manager, finance | tela web: /patios/patios/:yardId, /patios/processos/:processId | 1 gravação(ões) | (nome dinâmico) | `src/modules/fiscal/fiscal.routes.ts:181` |
| `POST /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:issue ou screen:patios:processo:nfse | platform_admin, tenant_admin, manager, finance | tela web: /patios/patios/:yardId, /patios/processos/:processId | financeiro(financialCashSession.create); financeiro(financialCashSession.update); 2 gravação(ões) | financial_cash_session.difference_reviewed | `src/modules/fiscal/fiscal.routes.ts:187` |
| `GET /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/fiscal/fiscal.routes.ts:193` |
| `GET /api/v1/impound-processes/:processId/manual-fiscal-documents/:documentId/files/:attachmentId` | fiscal_documents:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /patios/patios/:yardId, /patios/processos/:processId | — | — | `src/modules/fiscal/fiscal.routes.ts:198` |
| `GET /api/v1/tags` | tags:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/tags, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/tags/tag.routes.ts:31` |
| `POST /api/v1/tags` | tags:create | platform_admin, tenant_admin, manager | tela web: /cadastros/tags | 1 gravação(ões) | tag.created | `src/modules/tags/tag.routes.ts:39` |
| `GET /api/v1/tags/:tagId` | tags:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/tags/tag.routes.ts:47` |
| `PATCH /api/v1/tags/:tagId` | tags:update | platform_admin, tenant_admin, manager | tela web: /cadastros/tags | 1 gravação(ões) | tag.deactivated, tag.updated | `src/modules/tags/tag.routes.ts:55` |
| `GET /api/v1/geographic-codes` | geographic:read | todos os 9 | tela web: /cadastros/cidades | — | — | `src/modules/registry/geographic-codes/geographic-code.routes.ts:30` |
| `POST /api/v1/geographic-codes` | geographic:manage | platform_admin, tenant_admin | tela web: /cadastros/cidades | 1 gravação(ões) | geographic_code.created | `src/modules/registry/geographic-codes/geographic-code.routes.ts:38` |
| `GET /api/v1/geographic-codes/:codeId` | geographic:read | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/registry/geographic-codes/geographic-code.routes.ts:46` |
| `PATCH /api/v1/geographic-codes/:codeId` | geographic:manage | platform_admin, tenant_admin | tela web: /cadastros/cidades | 1 gravação(ões) | geographic_code.updated | `src/modules/registry/geographic-codes/geographic-code.routes.ts:54` |
| `GET /api/v1/geo/cep/:cep` | geographic:read ou impound:create ou impound:update ou impound:transition ou release:process ou authority_removals:receive ou parties:create ou parties:update ou parties:update_address ou branches:create ou branches:update ou yard:create ou yard:update ou customers:create ou customers:update ou suppliers:create ou suppliers:update ou pois:create ou pois:update ou service_quotes:approve ou service_quotes:create ou service_quotes:update ou work_orders:create ou work_orders:update | todos os 9 | tela web: /cadastros/clientes, /cadastros/filiais, /cadastros/fornecedores, /cadastros/pessoas, /cadastros/pontos-interesse, /dispatch/console, /finance, /operations/quotes, /patios/notificacoes, /patios/patios, /patios/patios/:yardId, /patios/pedidos, /patios/processos, /patios/processos/:processId, /platform/tenants, /platform/tenants/:tenantId, /work-orders, /work-orders/:workOrderId, /work-orders/new | — | — | `src/modules/registry/geo/cep.routes.ts:19` |
| `GET /api/v1/geo/address-suggestions` | geographic:read | todos os 9 | tela web: /work-orders/new | — | — | `src/modules/geo/geo.routes.ts:12` |
| `GET /api/v1/pois` | pois:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/pontos-interesse, /patios/patios, /patios/patios/:yardId, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/pois/poi.routes.ts:31` |
| `POST /api/v1/pois` | pois:create | platform_admin, tenant_admin, manager | tela web: /cadastros/pontos-interesse | 1 gravação(ões) | poi.created | `src/modules/pois/poi.routes.ts:39` |
| `GET /api/v1/pois/:poiId` | pois:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/pois/poi.routes.ts:47` |
| `PATCH /api/v1/pois/:poiId` | pois:update | platform_admin, tenant_admin, manager | tela web: /cadastros/pontos-interesse | 1 gravação(ões) | poi.deactivated, poi.updated | `src/modules/pois/poi.routes.ts:55` |
| `GET /api/v1/vehicle-types` | vehicle_types:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/tipos-veiculo, /patios/patios/:yardId, /patios/processos, /patios/processos/:processId, /relatorios/estoque | — | — | `src/modules/vehicle-types/vehicle-types.routes.ts:31` |
| `POST /api/v1/vehicle-types` | vehicle_types:manage | platform_admin, tenant_admin, manager | tela web: /cadastros/tipos-veiculo | 1 gravação(ões) | vehicle_type.created | `src/modules/vehicle-types/vehicle-types.routes.ts:39` |
| `GET /api/v1/vehicle-types/:vehicleTypeId` | vehicle_types:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/vehicle-types/vehicle-types.routes.ts:47` |
| `PATCH /api/v1/vehicle-types/:vehicleTypeId` | vehicle_types:manage | platform_admin, tenant_admin, manager | tela web: /cadastros/tipos-veiculo | 1 gravação(ões) | vehicle_type.updated | `src/modules/vehicle-types/vehicle-types.routes.ts:55` |
| `GET /api/v1/document-types` | document_types:read | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | — | — | `src/modules/document-types/document-types.routes.ts:32` |
| `POST /api/v1/document-types` | document_types:manage | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | 1 gravação(ões) | document_type.created | `src/modules/document-types/document-types.routes.ts:40` |
| `GET /api/v1/document-types/:documentTypeId` | document_types:read | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | — | — | `src/modules/document-types/document-types.routes.ts:48` |
| `PATCH /api/v1/document-types/:documentTypeId` | document_types:manage | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | 1 gravação(ões) | document_type.updated | `src/modules/document-types/document-types.routes.ts:56` |
| `GET /api/v1/holidays` | holidays:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/holidays/holidays.routes.ts:32` |
| `POST /api/v1/holidays` | holidays:manage | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | 1 gravação(ões) | holiday.created | `src/modules/holidays/holidays.routes.ts:40` |
| `GET /api/v1/holidays/:holidayId` | holidays:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/holidays/holidays.routes.ts:48` |
| `PATCH /api/v1/holidays/:holidayId` | holidays:manage | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | 1 gravação(ões) | holiday.updated | `src/modules/holidays/holidays.routes.ts:56` |
| `GET /api/v1/cost-centers` | cost_centers:read | platform_admin, tenant_admin, manager, finance | tela web: /finance | — | — | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:37` |
| `GET /api/v1/cost-centers/usage` | cost_centers:read | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | — | — | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:42` |
| `POST /api/v1/cost-centers` | cost_centers:create | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | 1 gravação(ões) | cost_center.created | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:45` |
| `GET /api/v1/cost-centers/:costCenterId` | cost_centers:read | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | — | — | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:48` |
| `PATCH /api/v1/cost-centers/:costCenterId` | cost_centers:update | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | 1 gravação(ões) | cost_center.updated | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:51` |
| `GET /api/v1/financial-categories` | financial_categories:read | platform_admin, tenant_admin, manager, finance | tela web: /finance | — | — | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:55` |
| `GET /api/v1/financial-categories/origin-usage` | financial_categories:read | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | — | — | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:58` |
| `GET /api/v1/financial-categories/suggestion` | financial_categories:read | platform_admin, tenant_admin, manager, finance | tela web: /finance | — | — | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:61` |
| `POST /api/v1/financial-categories` | financial_categories:create | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | financeiro(financialCategory.create) | financial_category.created | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:64` |
| `GET /api/v1/financial-categories/:financialCategoryId` | financial_categories:read | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | — | — | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:67` |
| `PATCH /api/v1/financial-categories/:financialCategoryId` | financial_categories:update | platform_admin, tenant_admin, manager, finance | front fora de tela (shell/sessão) | financeiro(financialCategory.updateManyAndReturn) | financial_category.updated | `src/modules/registry/financial-classifications/financial-classifications.routes.ts:70` |
| `GET /api/v1/operator-profiles` | operator_profiles:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/profissionais, /finance/commissions, /inventory, /inventory/:id, /telemetria/acessos, /telemetria/quilometragem, /telemetria/rastreamento, /telemetria/recusas | — | — | `src/modules/operator-profiles/operator-profile.routes.ts:31` |
| `POST /api/v1/operator-profiles` | operator_profiles:create | platform_admin, tenant_admin, manager | tela web: /cadastros/profissionais | 1 gravação(ões) | operator_profile.created | `src/modules/operator-profiles/operator-profile.routes.ts:39` |
| `GET /api/v1/operator-profiles/:profileId` | operator_profiles:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/profissionais | — | — | `src/modules/operator-profiles/operator-profile.routes.ts:47` |
| `PATCH /api/v1/operator-profiles/:profileId` | operator_profiles:update | platform_admin, tenant_admin, manager | tela web: /cadastros/profissionais | 1 gravação(ões) | operator_profile.deactivated, operator_profile.updated | `src/modules/operator-profiles/operator-profile.routes.ts:55` |
| `GET /api/v1/professional-statements` | professional_statements:read ou screen:fleet.statement | platform_admin, tenant_admin, manager, finance, auditor | front fora de tela (shell/sessão) | — | — | `src/modules/professional-statements/professional-statement.routes.ts:36` |
| `POST /api/v1/professional-statements` | professional_statements:create ou screen:fleet.statement | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(professionalStatementEntry.createManyAndReturn) | professional_statement.created | `src/modules/professional-statements/professional-statement.routes.ts:46` |
| `GET /api/v1/professional-statements/:groupId` | professional_statements:read ou screen:fleet.statementDetail | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/professional-statements/professional-statement.routes.ts:58` |
| `PATCH /api/v1/professional-statements/:groupId` | professional_statements:update ou screen:fleet.statementDetail | platform_admin, tenant_admin, finance | nenhum consumidor web achado | financeiro(professionalStatementEntry.updateManyAndReturn) | professional_statement.updated | `src/modules/professional-statements/professional-statement.routes.ts:68` |
| `DELETE /api/v1/professional-statements/:groupId` | professional_statements:update ou screen:fleet.statementDetail | platform_admin, tenant_admin, finance | front fora de tela (shell/sessão) | financeiro(professionalStatementEntry.updateManyAndReturn) | professional_statement.removed | `src/modules/professional-statements/professional-statement.routes.ts:78` |
| `GET /api/v1/telemetry/km` | telemetry:read | platform_admin, tenant_admin, manager, auditor | tela web: /telemetria/quilometragem | — | — | `src/modules/telemetry/telemetry.routes.ts:28` |
| `GET /api/v1/telemetry/track` | telemetry:read | platform_admin, tenant_admin, manager, auditor | tela web: /telemetria/rastreamento | — | — | `src/modules/telemetry/telemetry.routes.ts:36` |
| `GET /api/v1/telemetry/refusals` | telemetry:read | platform_admin, tenant_admin, manager, auditor | tela web: /telemetria/recusas | — | — | `src/modules/telemetry/telemetry.routes.ts:44` |
| `GET /api/v1/telemetry/access` | telemetry:read | platform_admin, tenant_admin, manager, auditor | tela web: /telemetria/acessos | — | — | `src/modules/telemetry/telemetry.routes.ts:52` |
| `GET /api/v1/telemetry/devices` | telemetry:read | platform_admin, tenant_admin, manager, auditor | tela web: /telemetria/dispositivos | — | — | `src/modules/telemetry/telemetry.routes.ts:60` |
| `GET /api/v1/attachments` | nenhuma | todos os 9 | tela web: /patios/processos/:processId | — | — | `src/modules/attachments/attachment.routes.ts:45` |
| `POST /api/v1/attachments` | nenhuma | todos os 9 | tela web: /patios/apresentacoes, /patios/notificacoes, /patios/patios/:yardId, /patios/processos/:processId | 2 gravação(ões) | attachment.uploaded | `src/modules/attachments/attachment.routes.ts:52` |
| `GET /api/v1/attachments/:attachmentId/download` | nenhuma | todos os 9 | tela web: /patios/processos/:processId | — | — | `src/modules/attachments/attachment.routes.ts:59` |
| `DELETE /api/v1/attachments/:attachmentId` | nenhuma | todos os 9 | tela web: /patios/processos/:processId | 2 gravação(ões) | attachment.deleted | `src/modules/attachments/attachment.routes.ts:66` |
| `GET /api/v1/tenant-settings` | tenant_settings:read | platform_admin, tenant_admin, manager, auditor | tela web: /administrator/settings | — | — | `src/modules/tenant-settings/tenant-setting.routes.ts:30` |
| `GET /api/v1/tenant-settings/:key` | tenant_settings:read | platform_admin, tenant_admin, manager, auditor | nenhum consumidor web achado | — | — | `src/modules/tenant-settings/tenant-setting.routes.ts:38` |
| `PUT /api/v1/tenant-settings/:key` | tenant_settings:update | platform_admin, tenant_admin | tela web: /administrator/settings | 1 gravação(ões) | tenant_setting.upserted | `src/modules/tenant-settings/tenant-setting.routes.ts:46` |
| `GET /api/v1/teams` | teams:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/equipes, /work-orders/new | — | — | `src/modules/teams/team.routes.ts:29` |
| `POST /api/v1/teams` | teams:create | platform_admin, tenant_admin, manager | tela web: /cadastros/equipes, /work-orders/new | 1 gravação(ões) | team.created | `src/modules/teams/team.routes.ts:37` |
| `GET /api/v1/teams/:teamId` | teams:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /cadastros/equipes, /work-orders/new | — | — | `src/modules/teams/team.routes.ts:45` |
| `PATCH /api/v1/teams/:teamId` | teams:update | platform_admin, tenant_admin, manager | tela web: /cadastros/equipes, /work-orders/new | 1 gravação(ões) | team.deactivated, team.updated | `src/modules/teams/team.routes.ts:53` |
| `POST /api/v1/teams/:teamId/members` | teams:update | platform_admin, tenant_admin, manager | tela web: /cadastros/equipes, /work-orders/new | 1 gravação(ões) | team.member_added | `src/modules/teams/team.routes.ts:61` |
| `DELETE /api/v1/teams/:teamId/members/:userId` | teams:update | platform_admin, tenant_admin, manager | tela web: /cadastros/equipes, /work-orders/new | 1 gravação(ões) | team.member_removed | `src/modules/teams/team.routes.ts:69` |
| `GET /api/v1/faq` | faq:read | todos os 9 | front fora de tela (shell/sessão) | — | — | `src/modules/support/faq/faq.routes.ts:24` |
| `POST /api/v1/faq` | faq:manage | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 1 gravação(ões) | faq.created | `src/modules/support/faq/faq.routes.ts:32` |
| `GET /api/v1/faq/:faqId` | faq:read | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/support/faq/faq.routes.ts:40` |
| `PATCH /api/v1/faq/:faqId` | faq:manage | platform_admin, tenant_admin, manager | nenhum consumidor web achado | 1 gravação(ões) | faq.deactivated, faq.updated | `src/modules/support/faq/faq.routes.ts:48` |
| `GET /api/v1/reference-documents` | faq:read | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/support/documents/reference-document.routes.ts:26` |
| `GET /api/v1/reference-documents/:documentId` | faq:read | todos os 9 | nenhum consumidor web achado | — | — | `src/modules/support/documents/reference-document.routes.ts:34` |
| `GET /api/v1/provider-connections` | nenhuma | todos os 9 | tela web: /administrator/settings/integrations | — | — | `src/modules/provider-connections/provider.routes.ts:37` |
| `POST /api/v1/provider-connections` | nenhuma | todos os 9 | tela web: /administrator/settings/integrations | 1 gravação(ões) | (nome dinâmico) | `src/modules/provider-connections/provider.routes.ts:40` |
| `PUT /api/v1/provider-connections/:connectionId/credentials` | nenhuma | todos os 9 | tela web: /administrator/settings/integrations | 1 gravação(ões) | (nome dinâmico) | `src/modules/provider-connections/provider.routes.ts:43` |
| `POST /api/v1/provider-connections/:connectionId/webhook-key` | nenhuma | todos os 9 | nenhum consumidor web achado | 2 gravação(ões) | (nome dinâmico) | `src/modules/provider-connections/provider.routes.ts:47` |
| `POST /api/v1/provider-connections/:connectionId/activate` | nenhuma | todos os 9 | tela web: /administrator/settings/integrations | 1 gravação(ões) | (nome dinâmico) | `src/modules/provider-connections/provider.routes.ts:50` |
| `POST /api/v1/provider-connections/:connectionId/default` | nenhuma | todos os 9 | tela web: /administrator/settings/integrations | 1 gravação(ões) | (nome dinâmico) | `src/modules/provider-connections/provider.routes.ts:53` |
| `POST /api/v1/provider-connections/:connectionId/retire` | nenhuma | todos os 9 | tela web: /administrator/settings/integrations | 1 gravação(ões) | (nome dinâmico) | `src/modules/provider-connections/provider.routes.ts:56` |
| `GET /api/v1/financial-institutions` | financial_institutions:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /patios/processos, /patios/processos/:processId | — | — | `src/modules/financial-institutions/financial-institution.routes.ts:33` |
| `POST /api/v1/financial-institutions` | financial_institutions:manage | platform_admin, tenant_admin, manager, operator | tela web: /patios/processos/:processId | financeiro(financialInstitution.create) | financial_institution.created | `src/modules/financial-institutions/financial-institution.routes.ts:41` |
| `GET /api/v1/financial-institutions/:financialInstitutionId` | financial_institutions:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/financial-institutions/financial-institution.routes.ts:49` |
| `PATCH /api/v1/financial-institutions/:financialInstitutionId` | financial_institutions:manage | platform_admin, tenant_admin, manager, operator | tela web: /patios/processos/:processId | financeiro(financialInstitution.updateManyAndReturn) | financial_institution.deactivated, financial_institution.updated | `src/modules/financial-institutions/financial-institution.routes.ts:57` |
| `GET /api/v1/operations/dispatches` | field_dispatch:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /dashboard, /dispatch/console, /field-operators, /operations/dispatches, /operations/map, /work-orders, /work-orders/:workOrderId | — | — | `src/modules/field-dispatch/field-dispatch.routes.ts:36` |
| `POST /api/v1/operations/dispatches` | field_dispatch:create | platform_admin, tenant_admin, manager, operator | tela web: /operations/dispatches, /operations/map | tempo_real(publishDomainEvent); notificacao(this.notifyChecklistRunFailure); tempo_real(publishFieldOpsRealtimeEvent); despacho(fieldDispatch.create) (+3); 5 gravação(ões) | field_dispatch.created | `src/modules/field-dispatch/field-dispatch.routes.ts:44` |
| `GET /api/v1/operations/dispatches/:dispatchId` | field_dispatch:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | tela web: /operations/dispatches | — | — | `src/modules/field-dispatch/field-dispatch.routes.ts:52` |
| `GET /api/v1/operations/dispatches/:dispatchId/timeline` | field_dispatch:read | platform_admin, tenant_admin, manager, operator, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/field-dispatch/field-dispatch.routes.ts:61` |
| `PATCH /api/v1/operations/dispatches/:dispatchId/status` | field_dispatch:update ou field_dispatch:cancel (condicional) | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /operations/dispatches, /work-orders | tempo_real(publishDomainEvent); despacho(fieldDispatch.updateManyAndReturn); tempo_real(publishFieldOpsRealtimeEvent); despacho(fieldDispatchEvent.create) (+2); 3 gravação(ões) | field_dispatch.cancelled, field_dispatch.status_changed | `src/modules/field-dispatch/field-dispatch.routes.ts:69` |
| `PATCH /api/v1/operations/dispatches/:dispatchId/reassign` | field_dispatch:reassign | platform_admin, tenant_admin, manager | tela web: /operations/dispatches | tempo_real(publishDomainEvent); despacho(fieldDispatch.updateManyAndReturn); tempo_real(publishFieldOpsRealtimeEvent); despacho(fieldDispatchEvent.create) (+3); 3 gravação(ões) | field_dispatch.reassigned | `src/modules/field-dispatch/field-dispatch.routes.ts:77` |
| `GET /api/v1/operations/technician-performance` | field_dispatch:create | platform_admin, tenant_admin, manager, operator | tela web: /operations/map | — | — | `src/modules/technician-performance/technician-performance.routes.ts:33` |
| `GET /api/v1/operations/work-orders-timeseries` | work_orders:read | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /dashboard | — | — | `src/modules/work-order-timeseries/work-order-timeseries.routes.ts:31` |
| `GET /api/v1/commissions/policies` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:34` |
| `POST /api/v1/commissions/policies` | commissions:manage_policy | platform_admin, tenant_admin, manager | tela web: /finance/commissions | financeiro(commissionPolicy.create); financeiro(commissionPolicyRule.createMany) | commission.policy_created | `src/modules/commissions/commission.routes.ts:42` |
| `GET /api/v1/commissions/basis-events` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:50` |
| `POST /api/v1/commissions/basis-events` | commissions:calculate | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | financeiro(commissionBasisEvent.create) | commission.basis_event_received | `src/modules/commissions/commission.routes.ts:58` |
| `GET /api/v1/commissions/calculations` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance/commissions | — | — | `src/modules/commissions/commission.routes.ts:66` |
| `GET /api/v1/commissions/calculations/mine` | commissions:read_own | platform_admin, tenant_admin, operator, field_technician | tela web: /finance/commissions | — | — | `src/modules/commissions/commission.routes.ts:75` |
| `GET /api/v1/commissions/statements` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:83` |
| `GET /api/v1/commissions/statements/summary` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance/commissions | — | — | `src/modules/commissions/commission.routes.ts:92` |
| `GET /api/v1/commissions/statements/my-summary` | commissions:read_own | platform_admin, tenant_admin, operator, field_technician | tela web: /finance/commissions | — | — | `src/modules/commissions/commission.routes.ts:101` |
| `POST /api/v1/commissions/settlements` | commissions:settle | platform_admin, tenant_admin, finance | tela web: /finance/commissions | financeiro(commissionCalculation.updateManyAndReturn); financeiro(professionalStatementEntry.createManyAndReturn) | commission.settled | `src/modules/commissions/commission.routes.ts:111` |
| `GET /api/v1/commissions/rates/mine` | commissions:read_own | platform_admin, tenant_admin, operator, field_technician | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:120` |
| `GET /api/v1/commissions/rates` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:128` |
| `PUT /api/v1/commissions/rates/payees/:userId` | commissions:manage_policy | platform_admin, tenant_admin, manager | nenhum consumidor web achado | financeiro(commission_policies); financeiro(commissionPolicyRule.updateMany); financeiro(commissionPolicyRule.create) | (nome dinâmico) | `src/modules/commissions/commission.routes.ts:136` |
| `GET /api/v1/commissions/rates/payees/:userId/history` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:144` |
| `POST /api/v1/commissions/reconcile` | commissions:calculate | platform_admin, tenant_admin, manager, finance | nenhum consumidor web achado | financeiro(commissionBasisEvent.updateMany); financeiro(commissionCalculation.updateMany) | commission.reconcile_requested | `src/modules/commissions/commission.routes.ts:152` |
| `GET /api/v1/commissions/overview` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:161` |
| `GET /api/v1/commissions/payees` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:169` |
| `GET /api/v1/commissions/mine/overview` | commissions:read_own | platform_admin, tenant_admin, operator, field_technician | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:177` |
| `GET /api/v1/commissions/payees/:userId/overview` | commissions:read | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | — | — | `src/modules/commissions/commission.routes.ts:185` |
| `GET /api/v1/expense-policies` | expense_policy:read | platform_admin, tenant_admin, manager, finance, auditor | tela web: /finance | — | — | `src/modules/expense-management/expense-management.routes.ts:42` |
| `POST /api/v1/expense-policies` | nenhuma | todos os 9 | tela web: /finance | financeiro(expensePolicy.updateMany); financeiro(expensePolicy.create); financeiro(expensePolicy.upsert) | expense_policy.created, expense_policy.versioned | `src/modules/expense-management/expense-management.routes.ts:54` |
| `PATCH /api/v1/expense-policies/:policyId` | nenhuma | todos os 9 | tela web: /finance | financeiro(expensePolicy.updateMany); financeiro(expensePolicy.create); financeiro(expensePolicy.upsert) | expense_policy.created, expense_policy.versioned | `src/modules/expense-management/expense-management.routes.ts:61` |
| `GET /api/v1/expense-categories` | expense_policy:read ou expense_report:read ou expense_report:read_own ou expense_report:create | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /finance | — | — | `src/modules/expense-management/expense-management.routes.ts:69` |
| `GET /api/v1/expense-reports` | expense_report:read ou expense_report:read_own | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | tela web: /finance | — | — | `src/modules/expense-management/expense-management.routes.ts:82` |
| `POST /api/v1/expense-reports` | expense_report:create | platform_admin, tenant_admin, manager, operator, field_technician | tela web: /finance | financeiro(expenseReport.create); financeiro(expenseEvent.create) | expense_report.created | `src/modules/expense-management/expense-management.routes.ts:93` |
| `GET /api/v1/expense-reports/:reportId` | expense_report:read ou expense_report:read_own | platform_admin, tenant_admin, manager, operator, finance, field_technician, auditor | nenhum consumidor web achado | — | — | `src/modules/expense-management/expense-management.routes.ts:101` |
| `PATCH /api/v1/expense-reports/:reportId` | expense_report:update | platform_admin, tenant_admin, manager, operator, field_technician | nenhum consumidor web achado | financeiro(expenseReport.update); financeiro(expenseEvent.create) | **nenhum** | `src/modules/expense-management/expense-management.routes.ts:112` |
| `POST /api/v1/expense-reports/:reportId/items` | expense_report:update | platform_admin, tenant_admin, manager, operator, field_technician | nenhum consumidor web achado | financeiro(expenseItem.create); financeiro(expenseItem.update); financeiro(expenseEvent.create); financeiro(expenseReport.update) (+6); 2 gravação(ões) | expense_item.created | `src/modules/expense-management/expense-management.routes.ts:120` |
| `POST /api/v1/expense-reports/:reportId/submit` | expense_report:submit | platform_admin, tenant_admin, manager, operator, field_technician | nenhum consumidor web achado | financeiro(expenseReport.update); financeiro(expenseEvent.create) | expense_report.submitted | `src/modules/expense-management/expense-management.routes.ts:128` |
| `POST /api/v1/expense-reports/:reportId/manager-approval` | expense_report:read ou expense_report:approve_manager | platform_admin, tenant_admin, manager, finance, auditor | nenhum consumidor web achado | financeiro(expenseReport.update); financeiro(expenseEvent.create) | **nenhum** | `src/modules/expense-management/expense-management.routes.ts:136` |
| `POST /api/v1/mobile/sync/expense-actions` | expense_sync:write | platform_admin, tenant_admin, manager, operator, field_technician | app de campo (fora desta entrega) | financeiro(expenseEvent.create); financeiro(expenseReport.create); financeiro(expenseItem.create); financeiro(expenseReport.update) (+7); 4 gravação(ões) | expense_item.created, expense_report.created, expense_report.submitted, expense_report.synced_from_mobile | `src/modules/expense-management/expense-management.routes.ts:145` |
| `GET /api/v1/tenants` | tenant.manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/core-saas/routes/tenants.routes.ts:10` |
| `GET /api/v1/tenants/:tenantId` | tenant.manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/core-saas/routes/tenants.routes.ts:23` |
| `GET /api/v1/users` | users.read | platform_admin, tenant_admin, manager, auditor, support | tela web: /users | — | — | `src/modules/core-saas/routes/users.routes.ts:166` |
| `POST /api/v1/users` | users.manage | platform_admin, tenant_admin | tela web: /users | 3 gravação(ões) | auth.email.delivery_failed, auth.invitation.issued, user.created | `src/modules/core-saas/routes/users.routes.ts:245` |
| `POST /api/v1/users/access-grants` | users.manage | platform_admin, tenant_admin | tela web: /users | — | **nenhum** | `src/modules/core-saas/routes/users.routes.ts:288` |
| `POST /api/v1/users/:userId/email-change` | users.manage | platform_admin, tenant_admin | nenhum consumidor web achado | 4 gravação(ões) | auth.email_change.requested | `src/modules/core-saas/routes/users.routes.ts:312` |
| `DELETE /api/v1/users/:userId/email-change` | users.manage | platform_admin, tenant_admin | nenhum consumidor web achado | 4 gravação(ões) | auth.email_change.cancelled | `src/modules/core-saas/routes/users.routes.ts:327` |
| `PATCH /api/v1/users/:userId` | users.manage | platform_admin, tenant_admin | tela web: /users | — | user.updated | `src/modules/core-saas/routes/users.routes.ts:340` |
| `PUT /api/v1/users/:userId/organization-view` | users:grant_organization_view | tenant_admin, manager | tela web: /users | — | user.updated | `src/modules/core-saas/routes/users.routes.ts:371` |
| `DELETE /api/v1/users/:userId/organization-view` | users:grant_organization_view | tenant_admin, manager | tela web: /users | — | user.updated | `src/modules/core-saas/routes/users.routes.ts:379` |
| `GET /api/v1/users/:userId/permission-grants` | nenhuma | todos os 9 | tela web: /users | — | — | `src/modules/core-saas/routes/users.routes.ts:388` |
| `GET /api/v1/users/:userId/screen-access` | nenhuma | todos os 9 | tela web: /legacy-import/holds, /users | — | — | `src/modules/core-saas/routes/users.routes.ts:402` |
| `POST /api/v1/users/:userId/permission-grants` | nenhuma | todos os 9 | tela web: /users | — | permission.denied, user_permission_grant.upserted | `src/modules/core-saas/routes/users.routes.ts:414` |
| `DELETE /api/v1/users/:userId/permission-grants/:grantId` | nenhuma | todos os 9 | tela web: /users | — | permission.denied | `src/modules/core-saas/routes/users.routes.ts:450` |
| `GET /api/v1/users/:userId/access-scope` | users.manage | platform_admin, tenant_admin | tela web: /users | — | — | `src/modules/core-saas/routes/users.routes.ts:496` |
| `PUT /api/v1/users/:userId/access-scope` | users.manage | platform_admin, tenant_admin | tela web: /users | 2 gravação(ões) | **nenhum** | `src/modules/core-saas/routes/users.routes.ts:514` |
| `GET /api/v1/users/options` | users.read | platform_admin, tenant_admin, manager, auditor, support | tela web: /cadastros/equipes, /controle/notificacoes, /finance/commissions, /notifications, /work-orders/new | — | — | `src/modules/core-saas/routes/users.routes.ts:550` |
| `GET /api/v1/users/:userId` | users.read | platform_admin, tenant_admin, manager, auditor, support | tela web: /users | — | — | `src/modules/core-saas/routes/users.routes.ts:569` |
| `GET /api/v1/roles` | roles.manage | platform_admin, tenant_admin | tela web: /controle/usuarios/perfis, /users | — | — | `src/modules/core-saas/routes/roles.routes.ts:12` |
| `GET /api/v1/roles/:role` | roles.manage | platform_admin, tenant_admin | nenhum consumidor web achado | — | — | `src/modules/core-saas/routes/roles.routes.ts:53` |
| `GET /api/v1/audit-events` | audit.read | platform_admin, tenant_admin, manager, auditor, support | tela web: /audit, /controle/usuarios/logs | — | — | `src/modules/core-saas/routes/audit.routes.ts:53` |
| `POST /portal/v1/external/vehicle-status` | nenhuma | todos os 9 | portal externo (fora do web) | — | EXTERNAL_STATUS_QUERIED | `src/modules/external-vehicle-status/external-status.routes.ts:17` |
| `POST /portal/v1/owner/challenge` | nenhuma | todos os 9 | portal externo (fora do web) | — | CHALLENGE_ISSUED | `src/modules/owner-portal/owner-portal.routes.ts:15` |
| `POST /portal/v1/owner/lookup` | nenhuma | todos os 9 | portal externo (fora do web) | — | LOOKUP | `src/modules/owner-portal/owner-portal.routes.ts:19` |
| `GET /portal/v1/owner/dossier` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/owner-portal/owner-portal.routes.ts:25` |
| `GET /portal/v1/owner/photos/:opaqueRef` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/owner-portal/owner-portal.routes.ts:32` |
| `POST /portal/v1/owner/release-request` | nenhuma | todos os 9 | portal externo (fora do web) | 1 gravação(ões) | (nome dinâmico) | `src/modules/owner-portal/owner-portal.routes.ts:36` |
| `GET /portal/v1/owner/payer/cep/:cep` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/owner-portal/owner-portal.routes.ts:41` |
| `POST /portal/v1/owner/payer` | nenhuma | todos os 9 | portal externo (fora do web) | 2 gravação(ões) | PAYER_RECORDED | `src/modules/owner-portal/owner-portal.routes.ts:46` |
| `POST /portal/v1/authority/challenge` | nenhuma | todos os 9 | portal externo (fora do web) | — | (nome dinâmico) | `src/modules/authority/authority-portal.routes.ts:79` |
| `POST /portal/v1/authority/login` | nenhuma | todos os 9 | portal externo (fora do web) | 1 gravação(ões) | (nome dinâmico) | `src/modules/authority/authority-portal.routes.ts:83` |
| `POST /portal/v1/authority/access-link/redeem` | nenhuma | todos os 9 | portal externo (fora do web) | 2 gravação(ões) | ACCESS_LINK_REDEEMED | `src/modules/authority/authority-portal.routes.ts:88` |
| `GET /portal/v1/authority/location-notice` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:96` |
| `POST /portal/v1/authority/location-notice/accept` | nenhuma | todos os 9 | portal externo (fora do web) | — | (nome dinâmico) | `src/modules/authority/authority-portal.routes.ts:100` |
| `GET /portal/v1/authority/custodies/:processId/documents` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:111` |
| `POST /portal/v1/authority/custodies/:processId/documents` | nenhuma | todos os 9 | portal externo (fora do web) | 2 gravação(ões) | (nome dinâmico) | `src/modules/authority/authority-portal.routes.ts:115` |
| `GET /portal/v1/authority/custodies/:processId/documents/:attachmentId/download` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:119` |
| `GET /portal/v1/authority/presentations/:processId/:presentationId/repair-photos` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:123` |
| `POST /portal/v1/authority/presentations/:processId/:presentationId/repair-photos` | nenhuma | todos os 9 | portal externo (fora do web) | custodia(custodyEvent.create); 2 gravação(ões) | impound.custody_event.appended | `src/modules/authority/authority-portal.routes.ts:127` |
| `GET /portal/v1/authority/presentations/:processId/:presentationId/repair-photos/:opaqueRef` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:131` |
| `GET /portal/v1/authority/cep/:cep` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:137` |
| `GET /portal/v1/authority/yards` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:141` |
| `POST /portal/v1/authority/removals` | nenhuma | todos os 9 | portal externo (fora do web) | timeline_os(workOrderEvent.create); 2 gravação(ões) | REMOVAL_REQUESTED, authority_removal.joined, authority_removal.requested | `src/modules/authority/authority-portal.routes.ts:145` |
| `GET /portal/v1/authority/removals` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:150` |
| `POST /portal/v1/authority/removals/:callId/arrival-confirmation` | nenhuma | todos os 9 | portal externo (fora do web) | — | QUEUE_LISTED, authority_removal.arrival_confirmed | `src/modules/authority/authority-portal.routes.ts:154` |
| `GET /portal/v1/authority/removals/:photoTargetRef/photos` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:169` |
| `GET /portal/v1/authority/removals/:photoTargetRef/photos/:photoRef` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:170` |
| `GET /portal/v1/authority/removals/:id/tracking` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:171` |
| `GET /portal/v1/authority/approvals` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:176` |
| `POST /portal/v1/authority/approvals/:processId/decide` | nenhuma | todos os 9 | portal externo (fora do web) | 2 gravação(ões) | RELEASE_DECIDED | `src/modules/authority/authority-portal.routes.ts:181` |
| `GET /portal/v1/authority/queues` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:188` |
| `GET /portal/v1/authority/impound-queue` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:192` |
| `GET /portal/v1/authority/released` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:196` |
| `GET /portal/v1/authority/other-destinations` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:200` |
| `GET /portal/v1/authority/official-justice` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:204` |
| `GET /portal/v1/authority/presentations` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:208` |
| `GET /portal/v1/authority/presentations/:processId/:presentationId` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:212` |
| `GET /portal/v1/authority/presentations/:processId/:presentationId/history` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:216` |
| `GET /portal/v1/authority/presentations/:processId/:presentationId/print` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:220` |
| `GET /portal/v1/authority/dashboard` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:224` |
| `GET /portal/v1/authority/notification-edicts` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:232` |
| `GET /portal/v1/authority/notification-edicts/pdf` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:236` |
| `GET /portal/v1/authority/reports/notification-edicts` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:240` |
| `GET /portal/v1/authority/reports/notification-edicts/print` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:249` |
| `GET /portal/v1/authority/reports/monthly-information` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:253` |
| `GET /portal/v1/authority/reports/monthly-information/export` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:254` |
| `GET /portal/v1/authority/reports/monthly-information/exports/:exportJobId` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-portal.routes.ts:255` |
| `POST /portal/v1/authority-mobile/challenge` | nenhuma | todos os 9 | portal externo (fora do web) | — | (nome dinâmico) | `src/modules/authority/authority-mobile.routes.ts:98` |
| `POST /portal/v1/authority-mobile/bootstrap` | nenhuma | todos os 9 | portal externo (fora do web) | — | **nenhum** | `src/modules/authority/authority-mobile.routes.ts:120` |
| `POST /portal/v1/authority-mobile/logout` | nenhuma | todos os 9 | portal externo (fora do web) | — | **nenhum** | `src/modules/authority/authority-mobile.routes.ts:131` |
| `POST /portal/v1/authority-mobile/location/address` | nenhuma | todos os 9 | portal externo (fora do web) | — | **nenhum** | `src/modules/authority/authority-mobile.routes.ts:139` |
| `POST /portal/v1/authority-mobile/removals` | nenhuma | todos os 9 | portal externo (fora do web) | notificacao(notifications.createManyNotifications); notificacao(new PrismaNotificationRepository(tx).createMany); notificacao(notification.create); timeline_os(workOrderEvent.create) (+6); 5 gravação(ões) | REMOVAL_REQUESTED, authority_removal.joined, authority_removal.requested | `src/modules/authority/authority-mobile.routes.ts:161` |
| `POST /portal/v1/authority-mobile/removals/:photoTargetRef/photos` | nenhuma | todos os 9 | portal externo (fora do web) | 2 gravação(ões) | **nenhum** | `src/modules/authority/authority-mobile.routes.ts:202` |
| `GET /portal/v1/authority-mobile/removals/:photoTargetRef/photos` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-mobile.routes.ts:266` |
| `GET /portal/v1/authority-mobile/removals/:photoTargetRef/photos/:photoRef` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-mobile.routes.ts:267` |
| `GET /portal/v1/authority-mobile/removals` | nenhuma | todos os 9 | portal externo (fora do web) | — | — | `src/modules/authority/authority-mobile.routes.ts:270` |

## Ponte declarada matriz-base → prefixo de permissão

Só estas linhas da matriz-base são comparadas com o catálogo (correspondência inequívoca). As demais linhas não são checadas por este script:

- Customer registry (Cadastros - Clientes) → `customers`
- Vehicle registry (Cadastros - Viaturas) → `vehicles`
- Team registry (Cadastros - Equipes) → `teams`
- Service catalog (Cadastros - Serviços) → `service_catalog`
- Price tables (Configurações - Tabela de Valores) → `price_tables`
- Configurable checklist templates → `tenant_checklists`
- Checklist executions and answers → `checklist_runs`
- Work orders / service orders → `work_orders`
- Field operator location → `field_location`
- Cloud usage metering → `platform:cloud-usage`
- Cloud cost import → `platform:cloud-costs`
- Cloud cost allocation → `platform:cloud-cost-allocation`
- Cloud charge markup rules → `platform:cloud-charge-rules`, `platform:cloud-charges`
- Audit logs → `audit`
- Dashboard and operational overview → `dashboard`

Fora da checagem: Platform configuration; Tenant administration; User and role assignment; Backend navigation menu; Master data; Workflow / approvals; Inventory movements; Purchasing; Finance; Fiscal configuration and tax rules; Billing; Reports and analytics; Cross-tenant support operations; Commissions engine (rates, reconcile, settlement, overviews); Payout rules (yard); Payout issue decision (M05_E07); Tela; Contas; Extrato; Conciliação; Arquivo financeiro.

Declarações "**verbo** → papéis" lidas das notas da matriz: 55.

## Cobertura do próprio script

| Camada | Reconhecido | Não lido / incompleto |
| --- | --- | --- |
| Rotas do backend | 1042 rotas; 837 com permissão resolvida; 192 sem middleware de permissão | 24 |
| Efeitos das rotas (grafo de chamadas) | 1042 rotas com cadeia lida inteira | 0 rotas com elo não resolvido; 205 com elo resolvido só por nome no módulo |
| Rotas web | 127 (117 com componente resolvido, 7 redirecionamentos) | 3 |
| Chamadas HTTP do front | 793 de 808 lidas (método + caminho); 613 alcançadas por alguma tela | 15 |

### Lista do que não foi lido

| Camada | Onde | Motivo |
| --- | --- | --- |
| backend: rota | `src/modules/platform/platform.routes.ts:440` | caminho não literal (`${payoutShareRate}/versions`) |
| backend: rota | `src/modules/platform/platform.routes.ts:450` | caminho não literal (`${payoutShareRate}/versions`) |
| backend: rota | `src/modules/platform/platform.routes.ts:462` | caminho não literal (`${payoutShareRate}/versions/:rateId/contract-app…) |
| backend: rota | `src/modules/platform/platform.routes.ts:474` | caminho não literal (`${payoutShareRate}/versions/:rateId/activate`) |
| backend: rota | `src/modules/legacy-import/legacy-media-upload.routes.ts:46` | caminho não literal (`${BASE}/:uploadId`) |
| backend: rota | `src/modules/legacy-import/legacy-media-upload.routes.ts:47` | caminho não literal (`${BASE}/:uploadId/parts/:partNumber/presign`) |
| backend: rota | `src/modules/legacy-import/legacy-media-upload.routes.ts:52` | caminho não literal (`${BASE}/:uploadId/complete`) |
| backend: rota | `src/modules/legacy-import/legacy-media-upload.routes.ts:53` | caminho não literal (`${BASE}/:uploadId/abort`) |
| backend: rota | `src/modules/parties/party.routes.ts:20` | caminho não literal (`/parties/legal-entities/${path}/:targetId`) |
| backend: rota | `src/modules/parties/party.routes.ts:20` | caminho não literal (`/parties/legal-entities/${path}/:targetId/:party…) |
| backend: rota | `src/modules/authority/authority-mobile.routes.ts:299` | caminho não literal (`/${action}`) |
| backend: permissão | `src/modules/financial-accounts/financial-account.routes.ts:31` | permissão não resolvida: { hasOrganizationReach: async (actor) => (await resolveService()).hasOrganizationReach(ac… |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:33` | permissão não resolvida: titleRoutePermissions("read"); { screenByTitleDirection: true } |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:41` | permissão não resolvida: titleRoutePermissions("create"); { screenByTitleDirection: true } |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:51` | permissão não resolvida: titleRoutePermissions("create") |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:60` | permissão não resolvida: titleRoutePermissions("create") |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:70` | permissão não resolvida: titleRoutePermissions("create"); { screenByTitleDirection: true } |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:78` | permissão não resolvida: titleRoutePermissions("read"); { screenByTitleDirection: true } |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:88` | permissão não resolvida: titleRoutePermissions("read") |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:96` | permissão não resolvida: titleRoutePermissions("update") |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:104` | permissão não resolvida: titleRoutePermissions("update") |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:112` | permissão não resolvida: titleRoutePermissions("update") |
| backend: permissão | `src/modules/financial-titles/financial-title.routes.ts:121` | permissão não resolvida: titleRoutePermissions("delete") |
| backend: permissão | `src/modules/financial-entries/financial-entry.routes.ts:114` | permissão não resolvida: { screenByTitleDirection: true } |
| front: rota | `frontend/src/App.tsx:340` | export null não achado em frontend/src/modules/account/pages/AccountSettingsPage.tsx |
| front: rota | `frontend/src/App.tsx:433` | export null não achado em frontend/src/modules/account/pages/AccountSettingsPage.tsx |
| front: rota | `frontend/src/App.tsx:1217` | export null não achado em frontend/src/modules/finance/fiscal-configuration/pages/FiscalConfigurationPage.tsx |
| front: alcance | `frontend/src/App.tsx:700` | grafo de referências truncado no limite |
| front: alcance | `frontend/src/App.tsx:732` | grafo de referências truncado no limite |
| front: chamada | `frontend/src/modules/auth/auth.adapter.ts:150` | requisição não lida: `${apiBaseUrl()}${path}` |
| front: chamada | `frontend/src/modules/auth/auth.adapter.ts:418` | requisição não lida: `${apiBaseUrl()}${path}` |
| front: chamada | `frontend/src/modules/users/users.service.ts:310` | requisição não lida: path + suffix |
| front: chamada | `frontend/src/pages/SharedQuotePage.tsx:25` | requisição não lida: `${readFrontendEnv("VITE_API_BASE_URL", "/api/v1")}/purchase-quotes/s… |
| front: chamada | `frontend/src/modules/process-reports/process-reports.service.ts:96` | requisição não lida: path |
| front: chamada | `frontend/src/modules/process-reports/process-reports.service.ts:96` | requisição não lida: jobPath(jobId) |
| front: chamada | `frontend/src/modules/patios/processes/processes.service.ts:144` | requisição não lida: downloadPath.slice("/api/v1".length) |
| front: chamada | `frontend/src/modules/patios/payments/impound-payments.service.ts:40` | requisição não lida: path |
| front: chamada | `frontend/src/modules/patios/cash/cash-page.service.ts:38` | requisição não lida: path |
| front: chamada | `frontend/src/modules/patios/letter-cadastros/components/SealFormModal.tsx:53` | requisição não lida: url |
| front: chamada | `frontend/src/modules/patios/auction/lot-dispatch.service.ts:25` | requisição não lida: path |
| front: chamada | `frontend/src/modules/finance/fiscal-configuration/fiscal-configuration.service.ts:35` | requisição não lida: RECORD_PATHS[kind] |
| front: chamada | `frontend/src/modules/platform/cloud-billing/cloud-billing.adapter.ts:43` | requisição não lida: path |
| front: chamada | `frontend/src/modules/platform/billing-operations/billing-ops.adapter.ts:44` | requisição não lida: path |
| front: chamada | `frontend/src/modules/platform/billing-operations/billing-ops.adapter.ts:48` | requisição não lida: path |
| matriz: nota | `RBAC_MATRIX.md:258` | nota com "**…** →" sem papel reconhecido |
| matriz: nota | `RBAC_MATRIX.md:262` | nota com "**…** →" sem papel reconhecido |
| matriz: nota | `RBAC_MATRIX.md:263` | nota com "**…** →" sem papel reconhecido |
| matriz: nota | `RBAC_MATRIX.md:264` | nota com "**…** →" sem papel reconhecido |
| matriz: nota | `RBAC_MATRIX.md:265` | nota com "**…** →" sem papel reconhecido |

### Limites conhecidos

- O catálogo é a fonte das permissões por papel; o RBAC persistido no banco (seed) não é lido.
- Supõe todos os módulos provisionados (o filtro de módulos do menu do backend não é simulado).
- Opções de requisição montadas por expressão (`{ ...ctx }` sem `method`) assumem o método padrão da função do cliente HTTP.
- Um alcance pelo grafo é um limite superior: código alcançável a partir da tela pode não rodar em toda visita.
- A auditoria de NEGAÇÃO (`recordPermissionDenied` no middleware) não conta como auditoria da ação.
- Efeitos são um limite superior: o grafo segue toda chamada alcançável (inclusive ramos condicionais) e, quando o alvo é uma interface, todas as classes que a implementam.
