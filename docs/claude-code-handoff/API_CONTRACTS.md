# API_CONTRACTS.md — Contratos REST (`/api/v1`)

Contrato consumido pelos protótipos. **Legenda:** ● = já anotado no protótipo
(`data-endpoint`, prioridade de integração) · ○ = proposto. Convenções em `CLAUDE.md` §8.
Base: `https://api.techsolutions.com.br/api/v1` · JSON · datas ISO-8601 · moeda em centavos ·
header `Authorization: Bearer` + `X-Tenant-Id` · `Idempotency-Key` em POST.

---

## auth & sessão
| Método | Rota | Uso | Consumido por |
|---|---|---|---|
| POST | `/auth/login` | login e-mail/senha → JWT access+refresh | Login (web/mobile) |
| POST | `/auth/google` | OAuth Google | Login |
| POST | `/auth/refresh` | renova access token | interceptor |
| POST | `/auth/logout` | encerra sessão | perfil |
| POST | `/auth/active-tenant` | fixa organização ativa | Seleção de Organização |
| POST | `/auth/mfa/verify` | confirma TOTP/recuperação do passe efêmero e só então emite sessão | Login web/mobile |
| POST | `/auth/mfa/challenge/enroll` · `/auth/mfa/challenge/confirm` | cadastro obrigatório após a senha; sessão e 10 recuperações só na confirmação | Login web |
| GET | `/me` · `/me/tenants` | usuário + organizações | perfil, seleção |
| GET | `/mobile/bootstrap` | usuário+orgs+papel+módulos+flags | Splash/Home mobile |

`/auth/login` e `/auth/active-tenant` podem responder `401 MFA_REQUIRED` ou `401 MFA_ENROLLMENT_REQUIRED` com passe de uso único que vence em 5 min, sem access/refresh token. Cinco códigos errados bloqueiam por 15 min. O app confirma cadastro ativo; cadastro obrigatório é concluído pelo portal web.

## work-orders (OS)
| Método | Rota | Uso |
|---|---|---|
| GET ● | `/work-orders` · `/work-orders?priority=high` · `?status=open` · app: `?scope=assigned&openOnly=true&paginate=cursor&limit=100[&cursor=]` | listas web/mobile — contrato do B-SAN3-13 abaixo |
| GET ● | `/work-orders/:id` · `/work-orders/:id/timeline` | detalhe + histórico |
| POST | `/work-orders` | criar (drawer Nova OS) |
| PATCH ● | `/work-orders/:id/status` | mudança de status (B-SAN3-14: concluir com vistoria de entrega em andamento → 422 `delivery_checklist_pending`) |
| POST ● | `/work-orders/:id/assign` | atribuir técnico |
| PATCH | `/work-orders/:id` | editar |

**Lista de OS — escopo do técnico e paginação (B-SAN3-13, `D-SAN3-13-SCOPE-ASSIGNED`, Emenda E2, 2026-10-25):**
`GET /api/v1/work-orders` — filtros: `status`, `priority`, `assignedOperatorId`, `assignedUserId`, `from`, `to`, `search`, `scope=assigned` (forçado para papel de campo), `openOnly=true`. **Paginação em dois modos, excludentes:** (1) **offset** (padrão): `limit` (1..100, default 20), `offset` (≥0); ordem `created_at desc, code desc`; `pagination = {limit, offset, total, nextCursor: null}`. (2) **cursor**: `paginate=cursor` **obrigatório em toda página, inclusive a primeira**; ordem `id desc` (uuid, total e exata); `cursor=<uuid>` opcional = `id` do último item da página anterior (ausente na 1ª página) → página = `id < cursor`; `offset` ausente ou `0`; `pagination = {limit, offset: 0, total (sem a cláusula do cursor), nextCursor}` com `nextCursor` = `id` do último item se `items.length === limit`, senão `null`. Erros `400 WORK_ORDER_FILTER_INVALID` (`error.code`; o motivo vai em `error.reason`): `scope` presente e ≠ `assigned` → `invalid_scope`; `openOnly` presente e ≠ `true` → `invalid_open_only`; `paginate` ≠ `cursor` → `invalid_paginate`; `cursor` sem `paginate=cursor` → `invalid_cursor_mode`; `cursor` que não é UUID → `invalid_cursor`; `paginate=cursor` com `offset>0` → `invalid_cursor_offset`. `503 WORK_ORDER_SCOPE_UNAVAILABLE` quando o escopo do ator não pode ser resolvido (`error.reason`): referência estrita ausente → `scope_resolver_unavailable`; referência lançando → `scope_resolution_failed`.

## operations / dispatch
| Método | Rota | Uso |
|---|---|---|
| GET ● | `/operations/dispatches` · `/operations/dispatches/:id` | Despachos |
| GET | `/operations/dispatches/queue` | Console Dispatcher (fila viva) |
| GET | `/operations/technicians/availability` | disponibilidade |
| GET ● | `/field-locations/latest` | pins de mapa (web+mobile) |
| POST | `/operations/dispatches` | novo despacho |
| PATCH | `/operations/dispatches/:id/status` · `/reassign` | despachar/reatribuir |
| POST | `/routes/recalculate` | otimizar rotas |
| WS | `/ws/dispatch` | fila em tempo real |

## checklists
| Método | Rota | Uso |
|---|---|---|
| GET ● | `/mobile/checklists/:id/render` | schema-driven render |
| GET | `/mobile/checklists/available` | checklists da OS |
| GET | `/mobile/checklist-runs?workOrderId=…&roleAware=1` | execuções da OS com a fase (`role`); sem `roleAware=1`, sem a entrega e sem `role` (contrato `checklist_run_role@2026-11.b-san3-14`, B-SAN3-14) |
| POST | `/mobile/checklist-runs` | inicia run (coleta/entrega) |
| PATCH | `/mobile/checklist-runs/:runId` | salva progresso |
| POST | `/mobile/checklist-runs/:runId/markers` | mapa de avarias |
| POST ● | `/mobile/checklist-runs/:runId/attachments` | fotos |
| POST | `/mobile/checklist-runs/:runId/complete` | conclui |
| GET | `/mobile/checklist-runs/:runId/comparison` | coleta × entrega |
| POST | `/mobile/checklist-runs/:runId/divergence` · `/acknowledgement` | divergência / ciência |
| GET/POST/PUT | `/checklists/templates` · `/:id` · `/:id/publish` | builder (admin web) |

## evidências
| Método | Rota | Uso |
|---|---|---|
| POST | `/mobile/evidence-uploads` | upload de foto/anexo |
| POST | `/mobile/sync/evidence-actions` | replay offline |

## localização (LGPD — manual)
| Método | Rota | Uso |
|---|---|---|
| POST | `/mobile/field-locations` | enviar localização agora |
| POST | `/operator-profiles` | criação: `tracking_consent: true` → 422 `tracking_consent_holder_only` (não-titular) / `tracking_consent_app_only` (titular), nada gravado; sem/`false` → 201, `trackingConsent=false`, sem carimbo |
| POST | `/mobile/location-consent` · `/mobile/location-consent/revoke` | o técnico registra (`field_location:send`) e retira o PRÓPRIO aceite; o app usa `text_version=2026-12.b-loc-gate.v1` e, para quem tem a permissão, exige aviso vigente + permissão durante o uso + localização exata + localização do aparelho ligada antes de abrir rota protegida; corpo `{decided_at, client_action_id, text_version}`; `200 {granted, granted_at, client_action_id, status: applied\|superseded, profile_updated_at}`; `422 operator_profile_required`; sem aceite a posição dá `422 tracking_consent_required` e nada é gravado; `PATCH /operator-profiles/:id` nunca liga: num perfil desligado, `422 tracking_consent_holder_only` a quem não é o titular e `422 tracking_consent_app_only` ao titular (num perfil ligado, não escreve o campo); a posição e a decisão podem dar `503 field_location_busy` (fila do titular ou banco ocupados; nada gravado, repita) (`mobile_location_consent@2026-11.b-san3-17`, B-SAN3-17; portão B-LOC-GATE-APP) |

## sync (offline)
| Método | Rota | Uso |
|---|---|---|
| POST | `/mobile/sync/work-order-actions` | replay de ações de OS |
| POST | `/mobile/sync/checklist-actions` | replay de checklist |
| POST | `/mobile/sync/evidence-actions` | replay de evidências |
| POST | `/mobile/sync/batch` | (alternativa) lote único; `409` em conflito |

## inventory (estoque)
| Método | Rota | Uso |
|---|---|---|
| GET | `/inventory/items` · `/items/:id` · `/movements` · `/critical` | estoque web |
| POST | `/inventory/movements` · `/entries` · `/exits` · `/notes` · `/reservations` · `/adjustments` | movimentações |
| PATCH | `/inventory/items/:id` | editar produto |
| GET/POST | `/mobile/inventory/items` · `/mobile/work-orders/:id/materials` | materiais em campo |
| GET | `/mobile/technician/stock` | estoque do técnico (prestador): a custódia do **ator** escolhida pelo servidor (profissional; BASE para o gerente sem cadastro; senão `custody: null`), contrato `technician_stock@2026-11.b-san3-15a` (B-SAN3-15a; detalhe em `API_CONTRACTS.md` §3.10) |

## approvals
| Método | Rota | Uso |
|---|---|---|
| GET | `/approvals` · `/approvals/:id` · `/mobile/approvals` | fila + detalhe |
| POST ● | `/approvals/:id/approve` · `/approvals/:id/reject` | decisão |
| POST | `/approvals/:id/request-revision` | solicitar revisão |

## finance / billing
| Método | Rota | Uso |
|---|---|---|
| GET | `/finance/summary` · `/cashflow` · `/titles` · `/invoices` · `/payments` | financeiro |
| GET | `/billing/charges` · `/billing/charges/:id` | cobranças |
| POST | `/billing/charges/:id/payment` · `/reminder` · `/dispute` · `/notes` | ações de cobrança |
| POST | `/finance/invoices` · `/finance/payments` | emitir NF-e / agendar |

Assinatura da organização (plataforma → cliente): `GET /billing/subscription*`. Ver `docs/subscription-billing.md`.

## expenses / RDV (mobile)
| Método | Rota | Uso |
|---|---|---|
| GET | `/mobile/expense-reports` · `/:reportId` · `/expense-entries/:id` | relatórios/lançamentos |
| POST | `/mobile/expense-reports` · `/:reportId/entries` · `/:reportId/submit` | criar/lançar/enviar |
| POST | `/mobile/ocr/scan` | OCR de recibo |
| GET | `/mobile/commissions` | minhas comissões |
| GET/PUT/POST | `/commissions/rates` · `/commissions/rates/mine` · `/commissions/rates/payees/:userId` · `/commissions/rates/payees/:userId/history` · `/commissions/reconcile` · `/commissions/overview` · `/commissions/payees` · `/commissions/payees/:userId/overview` · `/commissions/mine/overview` | motor de comissão (`B-COMISSAO-MOTOR`, C-CENTS: dinheiro em centavos inteiros `…Cents` sem sinal: `toReceiveCents`, `forecastCents`, `paidInPeriodCents`, `paidThisMonthCents`, `calculatedCents`, `paidCents`, `totalCents`, `baseCents`, `amountCents`, `settledTotalCents`, `netCents`, `rateValueCents`) |

## notifications / chat
| Método | Rota | Uso |
|---|---|---|
| GET ● | `/notifications` · `?workOrderId=:id` | notificações web |
| GET | `/mobile/notifications` · `/mobile/chats` · `/mobile/chats/:id/messages` | mobile |
| POST | `/mobile/chats/:id/messages` | enviar mensagem |
| PATCH | `/notifications/:id/read` | marcar lida |
| WS | `/ws/notifications` · `/ws/chat/:id` | push/chat |

## platform (Admin Plataforma)
| Método | Rota | Uso |
|---|---|---|
| GET | `/platform/dashboard/summary` · `/mrr-trend` · `/activity` · `/tenants/health` | visão geral |
| GET | `/platform/tenants` · `/tenants/:id` · `/plans` · `/modules` · `/cloud-billing/*` · `/api-keys` · `/audit-events` · `/health` · `/incidents` · `/settings` | listas/detalhes |
| POST | `/platform/tenants` · `/plans` · `/modules` · `/api-keys` · `/*/export` | criar/exportar |
| PATCH/PUT | `/platform/tenants/:id` · `/:id/status` · `/:id/modules` · `/plans/:id` · `/settings` | editar |
| DELETE | `/platform/api-keys/:id` | revogar chave |

## admin / organização
| Método | Rota | Uso |
|---|---|---|
| GET | `/users` · `/organization/settings` · `/audit-events` · `/reports/catalog` · `/purchase-orders` | admin |
| POST | `/users` · `/reports/generate` · `/reports/schedule` · `/purchase-orders` · `/audit-events/export` | ações |
| PATCH/PUT | `/users/:id` · `/users/:id/role` · `/organization/settings` | editar |
