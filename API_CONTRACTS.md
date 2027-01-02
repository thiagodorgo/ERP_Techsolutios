# API_CONTRACTS.md — Contratos REST `/api/v1` (ERP Techsolutions)

## Troca administrada do e-mail de acesso

`POST /api/v1/users/:userId/email-change` exige `users.manage` e recebe `{ "email": "novo@example.test" }`. A organização vem do ator autenticado; a pessoa não pode solicitar a própria troca. Responde `202 { "data": { "delivery": "sent" | "not_sent" } }`; `not_sent` indica que o pedido foi gravado, mas o link não foi enviado. O pedido substitui o anterior. `DELETE /api/v1/users/:userId/email-change` cancela o pedido pendente e responde `204`.

`POST /api/v1/auth/email-change/confirm` é público e recebe `{ "token": "..." }` no corpo. Um link válido responde `200 { "data": { "email_changed": true } }`; link inválido, vencido, cancelado ou já usado responde `400`. A confirmação altera o e-mail e revoga as sessões do usuário na mesma transação. O limite por IP pode responder `429`. O token deve ser mantido fora de URLs enviadas ao servidor e de registros de auditoria.

## Pré-entrada simples da recepção (`impound_simple_preentry@2026-12-14.em-m1003-b`)

`POST /api/v1/impound-processes`, protegido por `impound:create`, aceita `entry_mode: "simple_preentry"`. Sem esse discriminador o contrato anterior é preservado. A organização é a do ator; `tenant_id` no corpo é ignorado. O pátio precisa estar no recorte, assim como a autoridade quando houver recorte de autoridade.

O corpo aceita `profile_id`, `origin_authority`, `vehicle_unidentified`, `yard_id`, `owner_name`, `vehicle_plate`, `vehicle_chassis`, `vehicle_renavam`, `unidentified_reason`, os campos mínimos `vehicle_brand`, `vehicle_model`, `vehicle_color`, `removal_document_number` e os opcionais de recepção listados na allowlist do servidor. Pátio omitido é derivado apenas se houver um único no recorte. `declared_entered_at` segue as regras de data declarada; não inicia a custódia. Campos financeiros, inclusive zero e listas vazias, retornam **novo** `422 simple_preentry_money_forbidden`; chaves desconhecidas, `400 unknown_field`. OS, status e datas efetivas não são aceitos. Pátio/perfil fora do recorte ou de outra organização: `404 not_found`. Proprietário (`owner_name`), placa, modelo e cor são obrigatórios: faltando qualquer um, `422 creation_requirement_missing`, com o primeiro em `field`. A placa precisa conter ao menos um caractere alfanumérico após normalização; chassi ou indicação de veículo não identificado não substituem a placa. Os demais campos mínimos preservam `400 required_field` por campo.

Sucesso `201 { data, replayed: false, warnings: [] }`: `data` é o DTO de recepção sem hash nem dados financeiros, com `preentrySource: "RECEPTION_WEB"`, `status: "IN_REMOVAL"`, `enteredAt: null` e `serviceOrderId: null`. Processo e evento mínimo de abertura são atômicos; não se criam encargos nem evento financeiro. A tela de vínculo não faz parte desta entrega.

## Vínculo posterior da ordem de serviço à custódia

`GET /api/v1/impound-processes/:processId/service-order-link/options`, protegido por `impound:update`, lista as OS elegíveis para o vínculo no mesmo recorte do processo e do PUT. Aceita `search` por código ou placa (até 160 caracteres), `limit` de 1 a 50 (padrão 50) e `offset` não negativo (padrão 0). Responde `200 { data: [{ id, code, vehicleLabel, completedAt }], pagination: { limit, offset, total } }`; `vehicleLabel` e `completedAt` podem ser nulos. A busca e a elegibilidade antecedem a paginação; o total conta todas as opções filtradas. Ordenação por conclusão mais recente e, no empate, id. Processo inexistente ou fora do recorte: `404 not_found`; processo já vinculado retorna lista vazia.

`PUT /api/v1/impound-processes/:processId/service-order-link`, protegido por `impound:update`, aceita somente `{ "service_order_id": "uuid" }`. O tenant vem da sessão. Processo e OS são travados e revalidados na mesma transação; o pátio e a organização não mudam. Pátio ausente em qualquer lado só é acessível com escopo da organização inteira. Pátios diferentes: `404 not_found` se o da OS estiver fora do alcance, `409 yard_mismatch` caso contrário. Processo ou OS inexistente, de outra organização ou fora do recorte: `404 not_found`.

Processo deve estar em `IN_REMOVAL` ou `RECEPTION` e OS concluída, configurada como remoção e com perfil compatível. Vínculo inicial responde `200 { data: { processId, serviceOrderId, linkedAt, linkedBy } }`, grava `service_order_id` e um evento `ADJUSTMENT` com `{kind: "service_order_linked", serviceOrderId}` atomicamente. Repetir a mesma ligação retorna `200` sem outro evento; outra OS no processo retorna `409 process_already_linked`, OS já usada `409 service_order_already_linked`, estado incompatível `409 process_state_disallows_service_order_link`. OS não concluída, sem perfil de custódia ou de perfil diferente retorna, respectivamente, `422 work_order_not_completed`, `422 work_order_not_removal` ou `422 custody_profile_mismatch`. Não existe desvinculação.

`GET /api/v1/impound-processes/:processId/service-order-link/options` exige `impound:update`. Aceita `search`, `limit` e `offset`. Lista as OS elegíveis para o vínculo no recorte do ator, com `data[]` contendo `id`, `code`, `vehicleLabel` e `completedAt`, e `pagination { limit, offset, total }`. Processo inexistente ou fora do alcance retorna 404.

`GET /api/v1/impound-processes` com `queue=awaiting_receipt` lista processos em `IN_REMOVAL` ou `RECEPTION` cuja OS vinculada foi concluída. O campo `delivery` é nulo sem entrega. Com entrega, informa `deliveredAt`, `deliveredBy` e `deliveredByName`, cada um anulável. A primeira conclusão registra o entregador em `completed_by` e fixa a hora da entrega. A diária começa em `enteredAt`.

## Migração M11 — contrato ainda não operacional

O bloco `B-LEG-M11-01` registra em `docs/migracao-legado/m11/contrato.md` o inventário de identidade, categorias, telas e permissões do sistema anterior. O registro é **não operacional**: não cria endpoint, payload, status HTTP nem permissão ativa. Os endpoints futuros entram neste arquivo somente no bloco funcional que os implementar; até lá, valem apenas as rotas existentes de usuários e papéis e suas guardas reais no backend.

> SUPERADO por `D-COBRANCA-ASSINATURA-FRANQUIA` (2026-10-30): preço passa a ser assinatura e franquia; o texto histórico de markup cloud abaixo fica preservado apenas para rastreabilidade.

> **O que é este arquivo.** Índice navegável dos contratos REST do backend (Node.js + TypeScript,
> Express, monólito modular multi-tenant). Referenciado pelo `CLAUDE.md` como "os contratos REST
> `/api/v1`". **Fundado no código real** das rotas em `src/modules/**/*.routes.ts` e na montagem em
> `src/app.ts` — não é uma especificação idealizada.
>
> **Este documento NÃO é a fonte canônica.** A fonte é o código. Em qualquer divergência, valem
> `src/modules/**/*.routes.ts`, `src/app.ts` e o `CLAUDE.md`. Endpoints marcados **(a mapear)** não
> foram inspecionados linha a linha; endpoints marcados **(+ CRUD padrão)** seguem o padrão da
> subseção sem estarem todos listados.

---

## 1. Convenções gerais

| Tópico | Regra |
|---|---|
| **Base** | Toda a API de produto vive sob **`/api/v1`** (montada em `src/app.ts`). Superfícies isoladas: §2. |
| **Autenticação** | **Cognito** em produção; **contract-compatible local** em dev (`POST /api/v1/auth/login` emite JWT). 100% **Bearer** (`Authorization: Bearer <token>`) — **sem cookie de sessão**. |
| **Middleware de autoridade** | Quase todos os routers são montados com **`attachAuthenticatedActor()`** (`src/app.ts`), que resolve o ator a partir do JWT. Os módulos aplicam ainda `tenantContextMiddleware` + `persistentRbacContextMiddleware`. |
| **Claims do JWT** | Contexto vem dos claims: `sub · tenant_id · tenant_role · tenant_roles · permissions · email · scope`. **`tenant_id` + `tenant_role` obrigatórios.** |
| **Multi-org (`X-Tenant-Id`)** | Só resolve **qual** organização está ativa em cenário multi-org. **Nunca** é fonte de autorização; o tenant efetivo vem sempre do **ator autenticado**. Troca de org ativa: `POST /api/v1/auth/active-tenant`. |
| **Organização da tela (`X-Screen-Organization`)** | Opcional; o cliente comum da web o manda com a organização que a tela mostra. **Só recusa, nunca concede nem escolhe**: a organização continua sendo a da sessão. Gravação (`POST`, `PUT`, `PATCH`, `DELETE`) com valor diferente do `tenant_id` da sessão → `409` `ORGANIZATION_CHANGED`, `reason` `screen_organization_mismatch`, antes de qualquer escrita. Leitura não é recusada. Sem o cabeçalho (aplicativo, portais, integrações) nada muda. |
| **Autoridade de autorização** | **O backend é a autoridade final.** RBAC verificado no servidor via `requirePermission(...)` / `requireAnyPermission([...])` / `requirePlatformPermission(...)`. A UI só molda/esconde — nunca decide acesso. |
| **Operação iniciada por tela (M11)** | Depois da permissão da operação (`403 permission_required`), quem tem perfil fixo da migração precisa de **ao menos uma** das telas ligadas à operação no catálogo versionado `screen-access.registry.ts`; sem nenhuma → `403 screen_permission_required`. O cabeçalho `X-Screen-Path` **não decide acesso**. Nome literal de rota não casa com parâmetro (`/x/resumo` ≠ `/x/:id`). Se o administrador desligou nominalmente uma das telas ligadas, só vale a tela restante que lista a ação. Papel que não é da migração, somado a um que é, conta com as telas derivadas da própria ação (as de Frota, só por concessão nominal). Exceção: `GET/POST /tariffs` e `GET/PATCH /tariffs/:tariffId` seguem fechadas para os perfis da migração até o recorte por filial das tarifas. Operações sem tela ligada seguem só pela permissão. |
| **RLS multi-tenant** | Isolamento por organização é garantido no backend (RLS / escopo por `tenant_id` do ator). IDs de outra organização retornam **404** (nunca vazam existência cross-tenant). |
| **§2.8 — Allowlist de payload/auditoria** | Respostas públicas e metadados de auditoria **nunca** expõem `token`, `refresh_token_hash`, `path`, `bucket`, `storage key`, `base64`, conteúdo binário nem `tenant_id` externo/PII. Ex.: a auditoria projeta só `{id, action, actor_user_id, tenant_id, timestamp}`. |
| **Formato de resposta** | Sucesso: `{ "data": ... }` (listas paginadas adicionam `nextOffset` quando há mais). Erro: `{ "error": { code, message[, reason] } }`. |
| **Convenção de permissão** | Domínios de tenant usam `recurso:acao` (ex.: `work_orders:read`, `financial_titles:create`). Núcleo SaaS usa ponto (`users.read`, `roles.manage`, `tenant.manage`, `audit.read`). Plataforma usa `platform:recurso:acao`. |

### Códigos de status padrão

| Código | Uso |
|---|---|
| **200** | OK (leitura / ação idempotente concluída). |
| **201** | Recurso criado. |
| **400** | Requisição malformada (corpo inválido, faltando campo). |
| **401** | Não autenticado / token ausente ou inválido / contexto de tenant ausente. |
| **403** | Autenticado, **sem permissão** (RBAC) / não pertence à organização pedida. |
| **404** | Não encontrado — inclui recurso de **outra organização** (não vaza existência). |
| **409** | Conflito de estado / concorrência (ex.: transição de FSM inválida, ocupação de vaga). |
| **422** | Entidade não-processável (ex.: filtro/param com formato inválido, UUID malformado). |
| **423** | Conta bloqueada (fluxo de login). |
| **500 / 503** | Erro interno / `503` em readiness quando dependência (Postgres/Redis) está down. |

### Erro de infraestrutura e de driver na resposta (B-SEC-LOG-SANITIZA)

Nas rotas que respondem pelo tratador comum de erro (`sendRouteError`), o erro que não é de domínio cai numa de três classes, por lista fechada: **infraestrutura caída** (banco, Redis, rede ou S3 que não respondeu, recusou a conexão ou foi desligado) responde **500** `INTERNAL_SERVER_ERROR` / `unknown_error` / `"Unexpected error."`; **outro erro de driver, de sistema ou de SDK** (dado malformado, duplicado ou faltando, arquivo ausente, acesso negado pelo S3) responde **400** `BAD_REQUEST` / `invalid_request` / `"Invalid request."`; e o erro **de regra de negócio** responde 400 com a mensagem dele, limpa de dado de conexão. As duas primeiras classes vão para o log do servidor, saneadas pela fábrica de log. O erro de domínio mantém o status e o código dele, e a mensagem troca por `"Unexpected error."` quando tem marca de texto de driver. Nos outros pontos do bloco, as mesmas três classes decidem a saída: no ramo genérico dos 4 syncs do app, a mensagem da ação `rejected` (fixa nas duas primeiras); no tratador final do Express, nas três classes, o 4xx do `body-parser` (400, 413 e 415) mantém o status, com `BAD_REQUEST` / `invalid_request` / `"Invalid request."`, e todo o resto responde **500** `INTERNAL_SERVER_ERROR` / `unknown_error` / `"Unexpected error."`; e no texto de erro dos custos de nuvem (rateio, importação AWS CUR e cobrança), a mensagem fixa do módulo nas duas primeiras, com o texto já gravado limpo na leitura. As rotas que montam a própria resposta de erro e o ramo de erro de rota da sincronização do app ainda devolvem a mensagem do erro como veio (pendência `P-SYNC-RAMO-DE-ROTA-PASSA-MENSAGEM`).

---

## 2. Superfícies isoladas (fora de `/api/v1`)

### 2.1 Owner-portal — consulta pública do proprietário (Ω5P)

**App Express SEPARADO** (`src/portal-app.ts` → `createPortalApp()`), servido em **porta própria** e
montado em **`/portal/v1/owner/*`** (`app.use("/portal/v1/owner", createOwnerPortalRouter())`).
**NÃO** usa `attachAuthenticatedActor` e **NÃO** vive em `/api/v1`.

- **Autenticação:** por **posse/sessão de portal** — desafio Proof-of-Work + 2 fatores
  (placa + CPF ou CNPJ do proprietário ativo) no `lookup`, que emite uma **JWE de sessão** (audiência `erp-owner-portal`); a
  **sessão é a autorização** dos endpoints seguintes. Sem RBAC de tenant, sem JWT do ERP.
- **Hardening:** anti-enumeração, rate-limit/CAPTCHA, `PortalAccessLog`, e **superfície minimizada
  §2.8** (DTOs próprios que omitem origem/agente/BO/PII; débitos itemizados só o necessário).

| Método | Caminho | Autorização | Descrição |
|---|---|---|---|
| POST | `/portal/v1/owner/challenge` | Pública (emite PoW) | Emite desafio Proof-of-Work (dificuldade progressiva por IP); registra acesso. |
| POST | `/portal/v1/owner/lookup` | PoW + rate-limit + 2 fatores | Consulta placa e CPF ou CNPJ do proprietário ativo. Corpo: `plate`, `ownerDocument`, `challengeId`, `solution`. Em caso de sucesso, retorna a projeção com `ownerNameMasked` (só iniciais) e a JWE de sessão. A negativa é uniforme: `200` com `data: { found: false, process: null, session: null }`. |
| GET | `/portal/v1/owner/dossier` | Sessão de portal (JWE) | Dossiê minimizado do processo (processId vem da sessão, não do cliente). |
| POST | `/portal/v1/owner/release-request` | Sessão de portal (JWE) | Registra a **intenção** de liberação (nota curta opcional; sem upload). |
| POST | `/portal/v1/owner/payer` | Sessão de portal (JWE) | Registra o pagador do processo da sessão. Recebe `payerName`, `payerDocument`, `phone`, `postalCode`, `street`, `number`, `neighborhood`, `city`, `state` e `complement` opcional. Sucesso ou repetição equivalente: `200` com `data: { received: true }`. Entrada inválida: `400`. Sessão inválida: `401`. Pagador vigente divergente: recusa genérica `409`, com vínculo preservado. Limite de tentativas: `429`. |

> Fonte: `src/portal-app.ts`, `src/modules/owner-portal/owner-portal.routes.ts` e
> `src/modules/owner-portal/owner-portal.service.ts`. Existe também um **authority-portal**
> (PWA credenciado) previsto na mesma família de superfícies isoladas — **(a mapear)** aqui.

#### Consulta de situação para órgãos e parceiros (B-LEG-M10-06e)

`POST /portal/v1/external/vehicle-status` recebe a credencial no cabeçalho `x-consulta-externa-chave`
e o JSON `{workOrderCode, plate}`. O código é o número exibido da OS, com prefixo e zeros. A placa deve
corresponder à passagem vinculada àquela OS. A credencial vale até ser cancelada e tem alcance na
organização configurada no portal. A consulta não recebe organização nem pátio no pedido.

- **200** `{found:true,situation,yardName,enteredAt}` para a passagem identificada. `enteredAt` é a data
  de entrada no fuso do negócio e `yardName` pode ser nulo.
- **200** `{found:false}` para placa ausente ou passagem que não corresponde à consulta.
- **400** `invalid_request` para pedido inválido, **401** `unauthorized` para credencial inválida,
  **429** `rate_limited` ao atingir a cota e **500** `internal_error` em falha interna.

As respostas usam `Cache-Control: no-store`. A consulta do proprietário e a leitura autenticada da
etiqueta do veículo têm rotas próprias.

A administração de credenciais usa `GET /api/v1/external-consultation-credentials`,
`POST /api/v1/external-consultation-credentials` com `{partnerName,partnerCnpj}` e
`POST /api/v1/external-consultation-credentials/:credentialId/revoke` com `{reason}`.
Exige sessão da organização, papel `tenant_admin`, permissão `authority_credentials:manage`
e alcance de toda a organização. A resposta 201 da emissão inclui a chave de acesso uma única
vez e usa `Cache-Control: no-store`. A listagem e o cancelamento devolvem apenas os dados de gestão.

#### Pagamento no portal do proprietário (B-LEG-M03-07, contrato de integração)

A publicação aguarda o aceite de B-O6R-10 no GitHub e a ordem do dono. As rotas compostas
sob `/portal/v1/owner` só são montadas com `OWNER_PORTAL_PAYMENT_ENABLED=true` no servidor.
Em produção, a partida também confere `OWNER_PORTAL_PAYMENT_PUBLICATION_ACCEPTANCE`.
O valor é um registro JSON com bloco `B-O6R-10`, situação `approved`, identificador decimal positivo
da execução em `githubRunId`, conclusão `success` em `githubConclusion` e o código da ordem do dono em
`ownerDecision` (prefixo `D-`). A configuração é a fonte desse registro. A partida confere os campos
localmente. Com aceite ausente ou inválido, o servidor registra somente o motivo e responde como rota
inexistente, antes de resolver banco ou provedor.

| Método e caminho | Entrada | Resposta |
|---|---|---|
| GET `/payment-projection` | Sessão de portal e data `asOf` em AAAA-MM-DD | Cotação vigente com `asOf`, `items`, `yardAmountLabel` e `methods`. Forma sem cotação tem valor `null`. `asOf` aceita hoje e amanhã (dia de São Paulo). Amanhã soma as diárias que o motor da cobrança projeta e usa as taxas vigentes no dia cotado, sem gravar. Outra data, ou conta que o motor não consegue projetar, recebe 422. |
| POST `/payment-intent` | Sessão de portal e somente `method` e `client_action_id` | Intenção pública. Repetição equivalente devolve a mesma intenção. A chave reutilizada com dados divergentes retorna 409. |
| GET `/payment-intent` | Sessão de portal | Intenção pública vigente, com situação, validade e forma de pagamento. |
| POST `/payment-intent/requery` | Sessão de portal e corpo vazio | Planejada. Aguarda a porta transacional de reconsulta e aplicação prevista em M25. |
| POST `/payment-intent/checkout-handoff` | Sessão de portal e corpo vazio | 204 com identificador opaco no cabeçalho `X-Owner-Checkout-Passage`, e cookie individual de 60 segundos, `HttpOnly`, `Secure`, `SameSite=Strict`, restrito ao caminho de checkout. A passagem fica vinculada à sessão e à intenção de cartão. |
| POST `/payment-intent/checkout` | Formulário da nova aba com `passage` e a mesma `session`, no corpo, e cookie da passagem | 303 de uso único e expiração do cookie. Sessão diferente ou passagem vencida ou usada recebe 404. |
| POST `/qr-session` | Somente `code` opaco válido | Sessão restrita à leitura ou ao encaminhamento da mesma intenção, organização, processo e forma. Reabrir o mesmo QR válido retoma o pagamento. |

A reconsulta pública exige a mesma unidade de aplicação e confirmação da cobrança. A rota só entrega confirmação após verificar a intenção aplicada no servidor.

O portal usa uma aba separada para o checkout. A aba da consulta preserva a sessão em memória e faz até doze leituras da intenção quando a pessoa volta a acompanhá-la.

A autorização da intenção usa o vínculo ativo do pagador no processo da sessão. A
projeção separa, para cada forma cotada, o valor devido ao pátio, a taxa da plataforma,
a tarifa daquela forma e o total fornecido pelo servidor. O portal exibe esses valores em
centavos convertidos para moeda de apresentação, com a tarifa identificada pela forma
selecionada. A confirmação depende de valor aplicado na intenção. `paidAmountLabel` e
`paidAt` são incluídos somente quando há confirmação e a informação consta na origem.
`paidAmountLabel` é o total pago pela pessoa, com a taxa e a tarifa. O valor do serviço continua
em `yardAmountLabel`.
A tarifa e a taxa seguem as fontes vigentes. Para cartão, o servidor precisa de
região e número de parcelas verificados. Sem essas dimensões ou sem cotação válida, o
portal apresenta a opção sem total disponível. A montagem padrão aguarda código Pix
público no adaptador Stripe do pátio para oferecer novas intenções Pix. O material Pix
recebido só aparece enquanto a intenção estiver apta para pagamento. O checkout retorna apenas sua
disponibilidade no JSON. O endereço de pagamento viaja no redirecionamento 303.


### 2.1-bis Ingestão do Traccar — rota de SERVIÇO, **não é API de cliente** (B-TRC-01)

**Contrato:** `traccar_position_ingest@2026-10-11.b-trc-01`. **App Express SEPARADO**
(`src/integrations/traccar/traccar-ingest.app.ts` → `createTraccarIngestApp()`), num **listener próprio**
(`TRACCAR_INGEST_PORT`, default 3200) ligado SÓ a `TRACCAR_INGEST_HOST` (endereço privado; default `127.0.0.1`) e
**desligado por padrão** (`TRACCAR_INGEST_ENABLED=false`). Nada disto existe em `src/app.ts` nem sob `/api/v1`; sem
CORS, sem `attachAuthenticatedActor` (não há usuário). Quem chama é só o forward JSON do Traccar 6.16.0, pela rede
privada (dev: `docker-compose.traccar.yml`; AWS: Security Group só a partir do Traccar).

| Método | Caminho | Autorização | Descrição |
|---|---|---|---|
| POST | `/ingest/traccar/v1/positions` | header `X-Traccar-Forward-Token` (segredo de 32 bytes; SHA-256 + `timingSafeEqual`; current e previous com prazo ≤ 72 h) | Recebe `{position, device}` do forward do Traccar; a organização vem SÓ do vínculo ativo do dispositivo, confirmado sob RLS com `FOR SHARE`, nunca do payload. Grava a posição em `field_operator_locations` (`source='traccar'`) para o técnico que aceitou o despacho da viatura antes do fix, e publica `field_location.updated` (sem coordenada). |

Ordem fixa: query string presente → `400 query_not_allowed`; header ausente/errado/repetido, ou qualquer
`Authorization` → `401 unauthorized`; `Content-Type` ≠ `application/json` → `415`; corpo > 64 KiB → `413`; JSON
inválido → `400 invalid_json`; taxa (20/s, rajada 100) ou concorrência (10) → `429 rate_limited`; schema fora da
allowlist, chave reservada (`tenantId`, `tenant_id`, `token`, `secret`, `authorization`, `path`, `bucket`,
`storageKey`) → `422 invalid_payload`. Desfechos do serviço: posição gravada ou reenvio idêntico → `204` (corpo
vazio); quarentena durável (dispositivo não mapeado, sem técnico no fix, histórico ambíguo, organização inativa,
fix inválido/futuro/anterior ao vínculo, teto de organizações) → `202` (corpo vazio); mesma chave com conteúdo
diferente, ou chave de outra organização → `409 traccar_idempotency_conflict`; falha antes do commit (banco, trava,
orçamento de 3 s) → `503 unavailable`. Respostas sem detalhe; o log da ingestão só conhece método, caminho sem query
e status.

`operator_history_ambiguous` cobre tanto despacho sem data confiável da atribuição do operador quanto OS sem
`vehicle_assigned_at`, ou OS com despacho ativo cuja viatura foi (re)atribuída depois do instante do fix (B-TRC-01
ciclo 3); linhas anteriores à migração ficam inelegíveis até o próximo `UPDATE`/atribuição da OS.

**Eventos do Traccar (B-TRC-02, contrato `traccar_event_ingest@2026-10-19.b-trc-02`):**

| Método | Rota | Auth | Descrição |
|---|---|---|---|
| POST | `/ingest/traccar/v1/events` | o MESMO header e o MESMO segredo do forward de posição | Recebe `{event, position?, device, geofence?, maintenance?}` do `event.forward` do Traccar 6.16.0. Mesma organização pelo vínculo ativo (`FOR SHARE`), nunca do payload; grava UMA linha em `vehicle_telemetry_events` (por viatura, ENABLE + FORCE RLS) pendurada num recibo `message_kind='event'`. Sem passo de operador (o evento é dado da viatura). Nada publicado, nenhuma leitura pública. |

Mesma ordem fixa e mesmos códigos de `/positions`, com estas diferenças declaradas:
- **Limitador próprio:** bucket e concorrência da rota de eventos são OUTROS (mesmos valores de
  `TRACCAR_INGEST_RATE_PER_SECOND/BURST/MAX_CONCURRENCY`): a rajada de posições não cala o evento, que o Traccar não
  reenvia. O pool do banco (`TRACCAR_DB_POOL_MAX`) é o teto real comum.
- **`204` também para `ignored`:** tipo fora do catálogo (`commandResult`, `geofence*`, `deviceFuel*`, … e qualquer outro) ou
  código de alarme fora dos 38 da tag → nada gravado; contado numa linha de log `{outcome:"ignored", reason}` sem o tipo cru.
- **Chave:** SHA-256 de `v1|instância|uniqueId|type|eventTime ms|alarme|lat7|lon7` (coordenada da posição anexada quando há;
  vazia nos eventos de status); nunca `event.id`/`positionId`. Digest diferente na mesma chave → `409`.
- **Quarentena (`202`):** os mesmos motivos da posição, lidos como "instante do evento"; o episódio é por (instância,
  dispositivo, motivo) **sem tipo de mensagem** — `delivery_count` soma posições e eventos, `last_event_key` pode ser de
  posição ou de evento (`P-TRC02-QUARENTENA-SEM-TIPO-DE-MENSAGEM`, dono B-TRC-03).

**Atributos veiculares da posição (B-TRC-02):** `/positions` passa a ler de `position.attributes` SÓ `ignition`, `motion`,
`odometer`, `totalDistance`, `hours` (ms → s), `power` (V → mV, 0..1000 V) e `batteryLevel` (arredonda e depois 0..100), num
domínio fechado igual ao CHECK do banco; forma/faixa errada descarta o atributo, nunca a posição. A amostra vira uma linha
`kind='sample'` na mesma transação, pendurada no recibo da posição, num savepoint: recusa de domínio do banco → a posição
segue (204) e o log diz `sample_discarded`; qualquer outra recusa (FK, RLS, contenção) → `503` e nada gravado. Chave e
digest da posição NÃO mudam.

**Posição em quarentena (qualquer motivo) não conserva amostra** (Q1 = NÃO, decisão do dono de 19/10): a amostra só nasce com a
posição ACEITA, pendurada no recibo dela; a quarentena guarda só o episódio, como no B-TRC-01.

> Fonte: `src/integrations/traccar/**`, plano `docs/revisoes/TRACCAR/PLANO_TRACCAR.md` §4 e §8.2; B-TRC-02:
> `docs/revisoes/TRACCAR/B-TRC-02-plano.md` + `B-TRC-02-emenda-v2.1.md`.

### 2.1-ter App da Autoridade — login único e sessão móvel revogável (B-APP-AUTORIDADE-a)

Router próprio montado no portal público em **`/portal/v1/authority-mobile`**, fora do app ERP. O login único permanece
em `POST /api/v1/auth/login`; os dois apps compartilham uma única instância do serviço no mesmo processo.
A credencial da Autoridade **não vira ator ERP**: sem RBAC de organização, sem JWT do ERP.

- `POST /portal/v1/authority-mobile/challenge` → 200 `{data:{challengeId,salt,difficulty}}` · 429.
- `POST /api/v1/auth/login` com corpo de Autoridade `{username,password,challengeId,solution}` (sem `email`) →
  200 `{data:{session,principal_kind:"authority",authorityName,locationNoticeRequired}}` · 400 `CHALLENGE_FAILED`
  (PoW forjado, reusado ou vencido) · 429 · 401 `AUTHENTICATION_FAILED` uniforme (inexistente ≡ senha errada ≡
  suspensa ≡ bloqueada). Corpo com `email` E `username` falha fechado em 401; corpo só com `email` segue o login ERP
  sem mudança.
- `POST /portal/v1/authority-mobile/bootstrap` (header `X-Authority-Session`) → 200
  `{data:{principal_kind:"authority",capabilities:["request_removal","my_requests","profile"],authorityName,unit,locationNoticeRequired,can_upload_photos}}`
  · 401 `SESSION_INVALID`.
- `POST /portal/v1/authority-mobile/removals` exige `X-Authority-Session` e `client_action_id` de até 100 caracteres. Aceita os dados opcionais do pedido, como `plate`, `reason`, `location`, `ownerName` e `vehicle`. Responde 200 com `data { received: true, result, joined, request, photo_target_ref }`. O resultado é `applied` ou `already_applied` no reenvio. A referência opaca `photo_target_ref` acompanha o recibo na união e no reenvio, inclusive quando `request` vem nulo por falha na consulta após a gravação.
- `POST /portal/v1/authority-mobile/removals/:photoTargetRef/photos` exige a mesma sessão e um pedido da própria credencial. Com `can_upload_photos: false`, responde 403 `FORBIDDEN` sem gravar foto. O envio do pedido continua disponível.
- `GET /portal/v1/authority-mobile/removals` usa a mesma sessão e aceita `limit` e `cursor`. Retorna 200 com `data { items, next_cursor }` da própria credencial. Cada pedido traz `client_action_id`, `photo_target_ref`, `plate`, `location_note`, `legal_basis`, `requested_at`, `situation` (`sent`, `received` ou `closed`) e `missing_fields`. O cursor é nulo no fim da lista. As duas rotas retornam 400 para entrada inválida, 401 para sessão inválida e 429 por limite de uso.
- `POST /portal/v1/authority-mobile/location/address` usa a mesma sessão e recebe só `{latitude, longitude}` (números na faixa). Responde 200 com `data { address }`; sem endereço, `address: null` e `reason` `disabled`, `daily_cap` ou `unavailable`. 400 para posição inválida, 401 para sessão inválida, 403 `LOCATION_NOTICE_REQUIRED` com o aviso de localização pendente. A posição não é gravada nem vai a log ou auditoria. A consulta é paga, nasce desligada (`AWS_LOCATION_REVERSE_GEOCODE_ENABLED=false`) e com os tetos diários em zero (`AWS_LOCATION_CAP_REVERSE_GEOCODE_PER_TENANT_DAY`, por pátio ativo, e `..._GLOBAL_DAY`).
- `POST /portal/v1/authority-mobile/logout` → 200 `{data:{revoked:true}}` (revoga o `jti` no servidor; idempotente) · 401.
- `POST /portal/v1/authority-mobile/{approve|reject|release}` → **403 `FORBIDDEN`** com ou sem sessão: o app nunca
  aprova nem libera. Qualquer outro caminho sob a base → 404 `NOT_FOUND`.
- **Sessão:** JWE própria (audiência `erp-authority-mobile`, distinta de `erp-authority-portal`), TTL 30 dias, viva
  só enquanto a linha do `jti` em `authority_mobile_sessions` não tem `revoked_at` (tabela tenant-first, RLS FORCE).
  Só no header `X-Authority-Session`; JWE móvel em `Authorization` → 401, e token ERP em `X-Authority-Session` → 401.
- **§2.8:** `jti`, `tenant_id` e `revoked_at` nunca saem em resposta; a sessão é opaca.

### 2.2 Health / readiness (infra)

`src/routes/health.routes.ts`, montado em `/api/v1` **sem** auth (probes de orquestrador).

| Método | Caminho | Autorização | Descrição |
|---|---|---|---|
| GET | `/api/v1/health` | Pública | Liveness — processo de pé (sem I/O de dependência). |
| GET | `/api/v1/health/ready` | Pública | Readiness — ping real em Postgres + Redis; `503` se algum down (só up/down + latência, sem host/credencial). Desde o B-O6R-05 o corpo traz também `checks.worker` (`status`/`ageSeconds`) — **reportado, nunca contado**: o veredito `200`/`503` continua sendo só Postgres ∧ Redis. |
| GET | `/api/v1/health/worker` | Pública | **`worker_health@2026-08-15.b-o6r-05`** — saúde do **laço** do worker de jobs, respondida a partir do estado **deste processo** (nunca do Redis). |

#### `GET /api/v1/health/worker` — contrato `worker_health@2026-08-15.b-o6r-05`

Nasce no **B-O6R-05** para fechar o `Ω6R-DIN-006` (o worker de jobs nunca subia: sem ele, diária de
pátio, reconciliação de custódia e notificação legal não eram materializadas — e nada no sistema
declarava isso).

**O que este endpoint prova:** o laço completou um tick recentemente, **incluindo a ida à fila**.
**O que ele NÃO prova:** que os jobs terminam, nem que um handler travou (`Ω6R-PERF-001` → B-O6R-08).

| `status` | Quando | HTTP |
|---|---|---|
| `up` | último tick resolvido há menos de 60s | `200` |
| `starting` | worker esperado, sem tick fresco, processo com menos de 90s de vida | `200` |
| `stale` | worker esperado, sem tick fresco, processo além da carência | `503` |
| `not_expected` | ninguém prometeu worker neste processo (`expected:"none"`) | `200` |

```json
200 { "status":"up", "expected":"local", "service":"erp-techsolutions-api",
      "ageSeconds":8, "measures":"worker_loop_tick", "timestamp":"2026-08-15T12:00:00.000Z" }
503 { "status":"stale", "expected":"local", "service":"erp-techsolutions-api", "ageSeconds":null,
      "measures":"worker_loop_tick", "timestamp":"2026-08-15T12:00:00.000Z" }
```

**Corpo mínimo por decisão (§2.8).** Sem `version`/`commit`, sem instante do último sinal, sem
identidade de instância, sem host, sem profundidade de fila, sem nome de job — a superfície é pública
e não autenticada. `measures` existe para o corpo **declarar o que está medindo**: se alguém trocar a
medida sem trocar o contrato, o campo denuncia.

**Armadilha para quem consome (vale para probe, smoke e monitor):** `starting` e `not_expected`
respondem **HTTP 200**. Ler só o status HTTP dá verde justamente no processo que subiu **sem** worker.
Quem valida deploy **lê o corpo** e só aceita `up` — é o que fazem `scripts/smoke-production.mjs`,
`scripts/smoke-staging.mjs`, `scripts/smoke-compose-persistence.mjs` e a probe opcional de
`scripts/uptime-check.mjs`.

---

## 3. Contratos por módulo/domínio

> Todos os caminhos abaixo, salvo indicação, são prefixados por **`/api/v1`** e exigem **Bearer JWT**.
> A coluna **Permissão RBAC** traz a string real verificada no backend (`requirePermission`).

### 3.1 Autenticação & Sessão

Fontes: `src/modules/auth/routes/auth.routes.ts`, `identity-links.routes.ts`, `me.routes.ts`,
`session-admin.routes.ts`. Contrato de identidade versionado: `auth_identity_links@2026-08-18.o6r-b01`.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| POST | `/auth/login` | Pública | Autentica credencial local; emite access+refresh token, sessão e permissões efetivas. **Com `tenantId`**: fluxo direcionado — mesmos códigos e mesma forma de resposta do contrato histórico (`423` se conta bloqueada; **B-O6R-07a: `429 RATE_LIMITED` também aqui, pelo balde por IP — ver a nota de rate-limit abaixo da tabela**); `403 FORBIDDEN` `user_inactive` quando a senha confere e o usuário está desativado (B-LEG-M10-01m, P-01 = A), enquanto senha errada segue `401`; com duas diferenças declaradas (R-ciclo1, B-8 — "byte-idêntico" não era verdade): o access token agora carrega o claim `identity_id`, e o primeiro login do par pós-migração pode gravar identidade+vínculo+evento (normalização preguiçosa). **Sem `tenantId`** (B-O6R-01): a CREDENCIAL decide — o e-mail só seleciona candidatos internos; `200` com exatamente 1 organização provada · `409 TENANT_SELECTION_REQUIRED` com **somente as organizações provadas** (`error.tenants[{id,name}]`) · `400 TENANT_ID_REQUIRED` quando o e-mail existe em mais de 3 organizações (zero verificações de senha) · `429 RATE_LIMITED` no balde por e-mail (10/15min) · `401` uniforme em todo o resto — **inclusive conta bloqueada** (o `423` não existe no caminho anônimo). Piso de latência constante em todos os desfechos. **B-USERS-ACESSO-SEG (conserto do #527, P-SESSAO-RESTRITA):** a resposta de sucesso traz sempre `must_change_password` (booleano); com `true` (senha provisória ainda não trocada), o access token sai RESTRITO (claim `scope: "password_change"`, `roles: []`) e o corpo traz `roles: []` e `permissions: []`. Vale nos dois caminhos (com e sem `tenantId`). Com ou sem `tenantId`, o login local grava `auth.login.success` uma vez quando a entrada é concluída. Se `POST /auth/login` exigir segundo fator, registra `auth.login.second_factor_required` e aguarda `POST /auth/mfa/verify` ou `POST /auth/mfa/challenge/confirm` concluir a verificação. O sucesso preserva os dados da tentativa inicial e a distinção `loginMode: without_org`. Se a auditoria de sucesso falhar, a resposta é 500 e a sessão da entrada não é aberta. |
| POST | `/auth/refresh` | Posse do refresh token | Renova o access token a partir do refresh token. Relê o vínculo do par e inclui o claim `identity_id` (dica; nunca fonte de autorização). **B-USERS-ACESSO-SEG (P-SESSAO-RESTRITA):** relê também a marca da senha provisória do par; marcada → access token restrito (`scope: "password_change"`, `roles: []`); par sem credencial local conta como não marcado. **B-APP-SESSAO-RENOVA:** o corpo aceita, opcionais, `renewalCommit` (1º envio: o SHA-256 de um segredo de 32 bytes do aparelho) e `renewalProof` (reenvios: o próprio segredo), ambos em base64url sem `=` (43 caracteres); outro formato é ignorado. A troca é condicional ao token vigente. O antecessor imediato, com o sucessor ainda sem uso, recebe o **mesmo** sucessor (idempotente nas duas ordens de chegada): em até **60 s** com a prova que abre o compromisso, em até **10 s** sem vínculo (a corrida entre abas e o app antigo). Fora disso, um token já trocado de uma sessão viva é **reuso**: `401` e a sessão inteira é revogada. Nada disso é guardado: o sucessor é refeito. |
| POST | `/auth/active-tenant` | Bearer válido | Troca a organização ativa. **Decide pelo VÍNCULO explícito de identidade, nunca pelo e-mail** (Ω6R-TEN-001): sem vínculo na organização pedida → `403` (fail-closed); usuário inativo/organização suspensa → `403`. **B-USERS-ACESSO-SEG (P-SEG-2):** sessão da senha provisória (ainda não trocada) → `403 password_change_required`. **P-SESSAO-RESTRITA:** a resposta traz `must_change_password` da organização de DESTINO; marcada → access token restrito e `roles`/`permissions` vazios. |
| POST | `/auth/logout` | Posse do refresh token | Revoga a sessão **inteira** com qualquer token assinado dela, inclusive um já trocado (idempotente). **B-APP-SESSAO-RENOVA:** `400 refresh_token_required` sem token; `503 logout_failed` na falha interna; `200 {revoked:true}` só quando o token não renova mais nenhuma sessão (revogado agora, já revogado, vencido ou inválido). |
| GET | `/auth/identity-links` | Bearer válido (JWT; header legado → 401) | Vínculos da própria identidade: `[{id, tenant{id,name,status}, attached_via, created_at}]` — **nunca** `identity_id`. |
| POST | `/auth/identity-links` | Bearer válido (JWT) | **Religação** (B-O6R-01 §5): prova a credencial de OUTRA organização (`{tenantId, email, password}`) e move **exatamente** o vínculo da organização provada para a identidade do ator. `201` movido · `200 already_linked` · `401` credencial (conta como tentativa direcionada) · `423` conta alvo bloqueada · `403` organização suspensa · `409 IDENTITY_LINK_CONFLICT` (pré-check E corrida 23505). **B-USERS-ACESSO-SEG (P-SEG-2):** `403 password_change_required` quando o ATOR ou a conta PROVADA está com a senha provisória; a religação trava o vínculo do par do ator (`FOR SHARE`) e só então lê a marca, e o reset por administrador trava o mesmo vínculo (`FOR UPDATE`): os dois não passam juntos. |
| DELETE | `/auth/identity-links/:id` | Bearer válido (JWT) + reautenticação por senha | **Desvínculo em autosserviço.** Reautentica com a senha de **qualquer organização vinculada que tenha credencial — jamais a da organização do vínculo removido** (`{password, reauthTenantId?}`; inelegível → `403 reauth_credential_unavailable`). `200 {status:"removed", revoked_sessions}` · `200 already_standalone` (único vínculo; sessões intactas) · `401` sem/errada reautenticação · `404` vínculo alheio/inexistente. ~~**Janela do I3, declarada:** a remoção revoga NA MESMA transação todas as sessões do par do vínculo removido — a renovação (refresh) e as rotas de identidade morrem na hora; o access token em voo sobrevive até `JWT_EXPIRES_IN` (15 min). A UI não pode prometer "acesso revogado" imediato.~~ **B-USERS-SEG-DESATIVADO (P-SESSAO-VIVA):** a remoção revoga NA MESMA transação todas as sessões do par do vínculo removido, e o access token dessas sessões é recusado na próxima requisição em toda rota (`401 session_inactive`; nota abaixo). |
| POST | `/auth/password` | Bearer válido (JWT; header legado → 401) | **Troca da PRÓPRIA senha** (B-USERS-ACESSO-SEG, S7). Corpo `{currentPassword, newPassword}`. Prova a senha atual do par do token (tentativa direcionada: errada incrementa e pode trancar); a nova segue a regra do cadastro e não pode ser igual à atual. `200 {data:{changed:true, revoked_sessions, unlinked}}` — apaga a marca da senha provisória, desvincula o par religado quando a identidade tem 2+ vínculos e revoga TODAS as sessões do par, inclusive a atual (B-USERS-SEG-DESATIVADO: o access token dessas sessões é recusado na próxima requisição, `401 session_inactive`) · `400 invalid_payload` (campo faltando) · `400 invalid_new_password` (regra do cadastro, ou igual à atual) · `401 invalid_credentials` (senha atual errada) · `401 jwt_required` · `403 user_inactive` · `403 credential_unavailable` (sem credencial local) · `423 account_locked`. É a ÚNICA ação da sessão aberta com a senha provisória. A senha nova também vale nos cadastros da família cuja credencial aceita a senha atual digitada. A troca revoga sessões e passes do 2º fator dos pares que receberam a senha. A resposta e a auditoria tratam do par do token. |
| POST | `/auth/users/:userId/reset-password` | `users.manage` (JWT + RBAC persistente) | **Reset de senha por administrador** (B-USERS-ACESSO-SEG, S1; contrato `UEM-R2-01`). Redefine a senha de um usuário da organização ATIVA do admin. Corpo vazio `{}`. `200 {data:{user_id, temporary_password, must_change_password:true, revoked_sessions}}` com `Cache-Control: no-store` — a senha provisória sai SÓ nesta resposta, uma vez; o banco guarda só o hash, com a marca "trocar no próximo acesso"; as sessões do alvo são revogadas; auditoria `user.password_reset` (ator, alvo e organização ativa; sem a provisória, sem hash, sem dado de outra organização) · `400 invalid_request` (`userId` que não é UUID, ou corpo com qualquer campo) · `401 jwt_required` · `403 FORBIDDEN` sem `users.manage` · `404 user_not_found` (inclusive usuário de outra organização: nunca 403 que revele existência) · `409 identity_linked_elsewhere` (**`D-USERS-1`:** a identidade do alvo tem vínculo em outra organização, inclusive suspensa — só o próprio usuário troca a senha; mensagem fixa, sem dizer qual organização) · `409 cannot_reset_self` (a própria senha é por `POST /auth/password`) · `409 user_inactive` (reativar antes) · `403 FORBIDDEN target_not_manageable` (**`D-RESET-AUTORIDADE-PLATAFORMA`**, ratificação do dono pendente: o alvo tem papel de plataforma; o reset por administrador da organização não o alcança; mensagem fixa; nada muda; **B-GRAVE-HIERARQUIA-ACESSO, Fatia A** — `D-DONO-0712-2FA-HIERARQUIA-A` (Q1 = A) e `D-DONO-0912-HIERARQUIA-3-SIM` item 2: vale aqui a MESMA régua de hierarquia do `reset-second-factor`, no mesmo código — ator sem `tenant_admin` e sem papel de plataforma só redefine a senha de alvo em degrau MENOR, medido pelo PODER do par (catálogo, `role_permissions` do pátio e concessão individual `allow` não revogada) e não só pelo nome do papel, DIRETO no pátio do ator e em CADA pátio da família do grupo vigente; `tenant_admin` é exceção no próprio pátio e compara como degrau 0 nos irmãos; um par que falha recusa o reset inteiro, a transação desfaz o que voltas anteriores gravaram e a recusa não revela provisória, id nem nome de outro pátio) · `503 reset_unavailable` (a verificação não terminou sobre estado firme: mudança em voo no vínculo além do tempo de espera, vínculo removido no meio ou transação expirada; mensagem fixa; nada muda). |
| POST | `/auth/users/:userId/invite` | `users.manage` (JWT + RBAC persistente) | Emite um convite opaco de uso único por 24 h. Convite anterior aberto é revogado sob trava por usuário. **B-EMAIL-SES:** o convite é entregue por e-mail (Amazon SES), com o link `/accept-invitation#t=<token>` (token só no fragmento). Entrega desligada (`EMAIL_DELIVERY_PROVIDER=disabled`, o padrão) → `503 delivery_unavailable` sem criar convite · limite por usuário (3/h) ou por organização (30/h) → `429 RATE_LIMITED` `delivery_rate_limited`, sem criar convite (o anterior continua valendo) · falha do envio → `503 delivery_unavailable`, com auditoria `auth.email.delivery_failed` `critical` (só `purpose`, `failureClass`, `provider`). **B-USUARIO-CONVITE-EMAIL (CA-06, CA-07, CA-08):** antes de qualquer gravação, o usuário-alvo passa pelo predicado único ator × alvo (`P-SEG-USUARIO-ALVO-ALCANCE`): inexistente, de outra organização ou fora do que o ator enxerga → `404 user_not_found` (uniforme); visível mas fora do escopo do ator (inclusive o próprio ator restrito) → `403 target_not_manageable`. Falha na consulta do alvo → `503 account_security_unavailable`; apenas inexistência dá `404`. Outro administrador que alcance o gestor vigente do grupo recebe `403 target_not_manageable` antes de consultar a senha ou trocar o convite. A tentativa fica em `user.invitation_resend_denied` e o convite anterior continua válido. O próprio gestor e a plataforma seguem as permissões e o alcance da rota. O reenvio só vale para quem ainda não criou a senha (sem credencial local, ou com a marca "trocar no próximo acesso"); quem já tem senha própria → `409 invitation_not_pending`, sem convite nem e-mail (o caminho é a redefinição de senha). Ordem: 404/403 → 409 `invitation_not_pending` → 503 → 409 `inactive_account` → 429 → 202. |
| POST | `/auth/invitations/accept` | Pública, posse do token | Define senha nova, consome o convite atomicamente e revoga todas as sessões do usuário. Token expirado, revogado, já usado, sem data de emissão ou de outra organização → `400 invalid_or_expired_token`, sem revelar a causa. Convites antigos sem data deixam de valer e precisam ser reenviados. Limite por IP: 20 tentativas em 15 minutos → `429 RATE_LIMITED` antes do cálculo de senha; o endereço usa os saltos confiáveis configurados. **B-SENHA-CONVITE (F2, CA-10):** falha do servidor (banco fora) → `503 account_security_unavailable`, o link continua valendo e a página pede tentar de novo. O aceite exige concordância entre a caixa autenticada, a caixa do convite e a caixa atual do cadastro. Divergência dá `400 invalid_or_expired_token` sem consumir o convite. A regra da senha definitiva e os efeitos da conclusão consideram os pares da caixa comprovada. |
| POST | `/auth/password-recovery/request` | Pública, limite por IP+organização+e-mail | Corpo `{email, tenantId?}`. **B-FECHA-M11-05R:** sem `tenantId` (ausente ou vazio) o servidor acha sozinho as organizações do e-mail pela entrada única da consulta por e-mail (a do login sem organização), usa no máximo as 3 primeiras e manda **um link por família de senha** (os pares da mesma pessoa), nunca um por pátio; falha da fonte de candidatos, mais de 3 organizações e falta de core-saas dão a mesma `202`. `tenantId` presente e não UUID, ou e-mail inválido → `400 invalid_request`. Responde sempre `202` para combinação válida, exista ou não conta elegível; conta/organização inativa não cria desafio. Link de uso único vence em 30 min (**B-EMAIL-SES:** e-mail pelo Amazon SES, link `/reset-password#t=<token>`; sem envio quando a entrega está desligada, quando o limite por usuário (3/h) ou por organização (100/h) estoura, ou quando o envio falha — a resposta é a mesma `202` em todos os casos). Estouro do balde → `429 RATE_LIMITED`. |
| POST | `/auth/password-recovery/complete` | Pública, posse do token | Corpo `{token,password}`. Consome o desafio atomicamente, troca a senha e revoga todas as sessões. **B-FECHA-M11-05R:** na mesma transação, a senha nova vale em os pares elegíveis da FAMÍLIA do par do token (vínculos não-religação da mesma identidade — um login e uma senha em todos os pátios), e as sessões ativas desses pares caem; par `religacao` e par de outra identidade com o mesmo e-mail não mudam. Expiração, replay e corrida perdedora → `400 invalid_or_expired_token`. **B-SENHA-CONVITE (F2, CA-10):** falha do servidor (banco fora) → `503 account_security_unavailable`, o link continua valendo e a página pede tentar de novo. O consumo exige que a caixa autenticada no token corresponda ao cadastro atual e ao destinatário gravado no desafio. Desafios legados sem destinatário usam a caixa autenticada no token e continuam sujeitos à comparação com o cadastro atual. Divergência resulta em `400 invalid_or_expired_token` sem consumir o desafio. Senha, sessões, passes e links da família são atualizados só nos pares da caixa comprovada. |
| POST | `/auth/mfa/enroll` | Bearer válido | Corpo `{currentPassword}` (obrigatório desde B-CONFIGURACOES-USUARIO F2): sem ela, 400 `current_password_required`; errada, 401 `invalid_credentials` e conta para o bloqueio; conta bloqueada, 423 `account_locked`. Cria enrollment TOTP pendente e devolve segredo/URI uma vez, com `Cache-Control: no-store`; segredo persistido cifrado com AES-256-GCM. |
| POST | `/auth/mfa/confirm` | Bearer válido | Confirma TOTP e ativa o segundo fator. `recovery_codes` vem vazio: os códigos de reserva só nascem quando a pessoa pede, em `POST /auth/mfa/recovery-codes`. |
| POST | `/auth/mfa/recovery-codes` | Bearer válido | Corpo `{currentPassword, code}`, com a senha atual e o código de seis dígitos do aplicativo. Apaga os códigos anteriores e devolve dez novos uma única vez em `data.recovery_codes`, com `Cache-Control: no-store`; o banco guarda só hashes e a auditoria, só a quantidade. Um código de reserva não autoriza a troca. `400 invalid_request` · `401 invalid_credentials` ou `invalid_mfa_code` · `423 second_factor_locked` · `503 account_security_unavailable`, sem alterar nada. |
| POST | `/auth/mfa/verify` | Passe efêmero do login | Corpo `{challengeToken,code}`. TOTP ou recuperação válidos consomem o passe e só então emitem a sessão marcada. Passe vence em 5 min e é de uso único. |
| POST | `/auth/mfa/challenge/enroll` | Passe efêmero `enroll` | Inicia/substitui o cadastro exigido e devolve segredo/URI com `Cache-Control: no-store`; nenhuma sessão é emitida. |
| POST | `/auth/mfa/challenge/confirm` | Passe efêmero `enroll` | Confirma o primeiro código, consome o passe e devolve a sessão. `recovery_codes` vem vazio. |

As duas rotas de cadastro retornam **Pátio Sul** como emissor e prefixo da conta na URI do aplicativo autenticador. A emissão de um passe remove, em lote limitado, passes que já venceram na mesma organização. Ao terminar o bloqueio do segundo fator, a primeira tentativa incorreta conta como a primeira de uma nova sequência de cinco.

`POST /auth/login` e `POST /auth/active-tenant` respondem `401 MFA_REQUIRED` para cadastro ativo ou `401 MFA_ENROLLMENT_REQUIRED` para pessoa obrigada sem cadastro, com `challenge_token` e `challenge_expires_in`; nunca incluem token de sessão nesse 401. O segundo fator é obrigatório para `platform_admin`/`super_admin`, `tenant_admin`, `manager`, `finance` e para concessões individuais `users.manage`, `charging:settle`, `charging:reverse_settlement`, `commissions:approve` ou `financial_period:close`. Cadastro ativo sempre exige confirmação. Cinco erros bloqueiam por 15 min (`423 ACCOUNT_LOCKED`, `reason=second_factor_locked`). O passe, código, segredo, URI e códigos de recuperação não entram em log ou auditoria.

> **Sessão da senha provisória (B-USERS-ACESSO-SEG, P-SEG-2; conserto do #527, P-SESSAO-RESTRITA).** A senha
> provisória (criação de usuário, `POST /users`, e reset por administrador) **dá login**, mas a sessão sai RESTRITA:
> o access token carrega `scope: "password_change"` e `roles: []` (login, refresh e troca de organização leem a marca
> do par para o qual assinam). O portão do access token (`attachAuthenticatedActor`) recusa token restrito em TODA rota
> com `403 {code:"FORBIDDEN", reason:"password_change_required"}`, salvo `POST /auth/password` — a única ação da
> sessão, que apaga a marca. Claim `scope` com qualquer outro valor → `401 INVALID_TOKEN`. As camadas no banco
> continuam (RBAC persistente vazio; troca de organização e religação recusam pela marca) para o token INTEIRO
> emitido ANTES da marca. Residuais declarados: ~~esse token anterior vale até expirar (≤ 15 min, `D-USERS-2`;
> pendência `P-USERS-SEG-TOKEN-ANTERIOR-A-TROCA`)~~ (B-USERS-SEG-DESATIVADO: o reset revoga a sessão, e o token
> anterior é recusado na próxima requisição; a pendência fecha); token emitido antes do deploy do conserto não tem o claim (até
> 15 min de comportamento antigo); o token restrito continua restrito até expirar, mesmo depois da troca (a troca
> revoga as sessões; o cliente entra de novo). Ordem de implantação: backend → web → app
> (`P-USERS-SEG-ORDEM-DE-IMPLANTACAO`).

> **Sessão viva em toda rota (B-USERS-SEG-DESATIVADO, P-SESSAO-VIVA; segue a P1 = (a) e a P2 = (a), respondidas pelo dono em 11/11
> (`D-DONO-TODAS-RECOMENDACOES-1111`); substitui a janela da `D-USERS-2`).** Todo access token aceito por qualquer rota pertence a uma
> sessão que, no instante da requisição, está viva (existe para o mesmo par organização e usuário, não foi revogada, não
> venceu) e cujo usuário está ativo naquela organização. O token carrega a sessão no claim `sid` (UUID; ausente vale só
> para o token emitido antes do deploy; outro formato → `401 INVALID_TOKEN`). O portão (`attachAuthenticatedActor`)
> confere a sessão UMA vez por requisição, antes do escopo restrito:
> - sessão revogada, vencida ou alheia, ou usuário desativado → `401 {code:"INVALID_TOKEN", reason:"session_inactive",
>   message:"Invalid or expired access token."}` em TODA rota que lê o token, salvo as 6 que não o leem (`/health`,
>   `/health/ready`, `/health/worker`, `POST /auth/login`, `/auth/refresh`, `/auth/logout`). Cobre desativar, desfazer o
>   vínculo, o reset por administrador, a troca da própria senha, a revogação pelo administrador
>   (`POST /sessions/:id/revoke`, só a sessão revogada), o logout (só a sessão do refresh) e, com a P2 = (a), a troca do
>   CONJUNTO de papéis (`PATCH /users/:userId`; renomear ou mandar os mesmos papéis não revoga). Os clientes já tratam o
>   401: tentam o refresh, que falha, e voltam ao login;
> - a conferência falhou (banco fora, tempo esgotado; orçamento de ~1,5 s) → `503 {code:"SERVICE_UNAVAILABLE",
>   reason:"session_check_unavailable"}`, NUNCA 401 (401 desloga, e banco instável não derruba a sessão de todo mundo);
> - o stream `GET /operations/field-events/stream` reconfere a sessão a cada keep-alive (25 s): sessão encerrada →
>   `event: session_inactive` e fim; duas falhas seguidas da conferência → `event: session_check_unavailable` e fim (o
>   mapa reconecta sozinho). O vencimento do token não encerra o stream (`P-SSE-SEGUE-APOS-VENCER-TOKEN`).
>
> Residuais declarados: (1) token sem `sid` (emitido antes do deploy): até 15 min, a sessão encerrada com o usuário
> ativo ainda passa; o desativado não (`P-SID-OBRIGATORIO`); (2) modo memória (dev e teste) não confere; produção não
> sobe nesse modo; (3) a requisição que já passou do portão termina normalmente; (4) o stream transmite até 25 s depois
> de encerrada a sessão (50 s com o banco falhando); (5) desativado em A e ativo em B não troca mais para B com o token de
> A (`POST /auth/active-tenant` → 401): entra direto em B; (6) organização suspensa não entra na conferência
> (`P-ORG-SUSPENSA-NAO-CORTA-ACESSO`).

> **Usuário desativado: a janela do access token (B-USERS-ACESSO-SEG, correção da C2CL-02) — SUPERADA pela nota
> acima (B-USERS-SEG-DESATIVADO), mantida como histórico.** Desativar um usuário
> revoga as sessões dele (refresh morto na hora) e o RBAC persistente passa a filtrar pelo status, mas, **na janela de
> até 15 min do access token já emitido, o desativado ainda age pelas rotas que autorizam pelos papéis do JWT**
> (`/api/v1/mobile/*` e `/api/v1/platform/*`), porque o portão não consulta o status por requisição (`D-USERS-2`). A
> declaração anterior, de que o desativado não executa nada que passe por `requirePermission`, não cobria essas
> rotas. Pendência `P-USERS-DESATIVADO-TOKEN-MOBILE` (fechada pelo B-USERS-SEG-DESATIVADO).

> **Rate-limit por IP nas DUAS rotas de login e lockout no caminho anônimo (B-O6R-07a — resíduos do
> `Ω6R-SEC-003`).** `POST /auth/login` passa a ter um balde **por IP** — `TokenBucket` reutilizado de
> `portal-shared`, chave HMAC derivada de `JWT_SECRET`, **in-process** — que vale para o fluxo COM organização e
> para o anônimo; estouro → **`429 RATE_LIMITED`**, o mesmo código que o balde por e-mail já emitia (o app
> Flutter e o adapter web já o mapeiam). Baldes independentes: IPs distintos não compartilham freio, e e-mails
> diferentes no mesmo IP **não** escapam dele. **Falha anônima passa a armar o lockout** (o MESMO `UPDATE`
> atômico do B-O6R-01, com rastro de auditoria) — e a resposta anônima **continua `401` uniforme**: o `423`
> jamais vaza por essa via, preservando o anti-enumeração. **Não coberto, declarado:** multi-réplica/Redis e
> política de `X-Forwarded-For` ficam em `P-O6R-B07-RATE-LIMIT-DISTRIBUIDO`; a enumeração pelo
> `400 TENANT_ID_REQUIRED` idem.
| GET | `/me` | Autenticado | Perfil do usuário + organização + papéis + permissões efetivas do ator. `onlyYard`: `{ id, name }` do pátio quando o ator alcança um único pátio ativo (mesmo recorte de `GET /yards`), `null` com nenhum ou vários; ausente se a leitura falhar. É o nome que o menu lateral mostra. |
| GET | `/me/tenants` | Autenticado (JWT) | Organizações **vinculadas à identidade** do ator (vínculo explícito; nunca correlação por e-mail). Normaliza preguiçosamente o par do token. |
| GET | `/sessions` | `sessions:read` | Sessões ativas da organização (filtrável por usuário). |
| GET | `/sessions/access-history` | `audit.read` | Histórico de acessos (último login por usuário). |
| POST | `/sessions/:id/revoke` | `sessions:revoke` | Revogação administrativa de sessão (idempotente). Sessão inexistente, de outra organização ou de usuário invisível → `404 session_not_found`. Alvo visível fora da alçada ou gestor vigente do grupo administrado por outra pessoa da organização → `403 target_not_manageable`. Neste último caso a sessão continua ativa e a tentativa fica em `user.session_revoke_denied`. O próprio gestor e a plataforma seguem as permissões e o alcance da rota. **B-USERS-SEG-DESATIVADO:** o access token da sessão revogada é recusado na próxima requisição (`401 session_inactive`); as outras sessões do mesmo usuário seguem. |

**Alcance por pessoa:** os resets administrativos e a revogação exigem alcance de gestão sobre o alvo; alvo invisível responde como inexistente e alvo visível fora da alçada recebe `403 target_not_manageable`. Sessões, histórico e eventos de auditoria omitem pessoas invisíveis antes da paginação; filtros por pessoa invisível têm o mesmo resultado que uma pessoa inexistente. A permissão da rota continua obrigatória.

`GET /health/ready` (superfície de infra, §2) ganhou o campo **`login_without_org: "active"|"inactive"`**
no topo do corpo, **fora de `checks`** — reportado, nunca contado no veredito 200/503; a causa de um
`inactive` vive só em log estruturado do servidor (runbook de ativação: `docs/deployment.md`).

### 3.2 Núcleo SaaS / Administração da organização

Fontes: `src/modules/core-saas/routes/{tenants,users,roles,audit}.routes.ts`,
`tenant-settings/`, `teams/`, `branches/`.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/tenants` | `tenant.manage` | Lista organizações visíveis ao ator. |
| GET | `/tenants/:tenantId` | `tenant.manage` | Detalhe de uma organização. |
| GET | `/users` | `users.read` | Lista usuários da organização, recortada por alcance (**B-USUARIOS-POR-PATIO**): só aparece quem cruza com o ator (pátio, filial ou empresa inteira); cada item ganha `manageable` e o envelope, `viewer: { wholeCompany }`. As contas do sistema antigo só aparecem ao restrito quando ligadas a pessoa que ele vê; fora do alcance some da lista (sem 404). Aceita `limit` (1 a 100, padrão 20), `offset` (padrão 0) e `search` (nome ou e-mail), com `pagination: { total, limit, offset }` contado depois do alcance e da busca; valor inválido: `400 invalid_limit`, `invalid_offset` ou `invalid_search`. Ordem: nome e identificador. |
| POST | `/users` | `users.manage` | Cria usuário (papéis/filiais; tenant vem do claim). **B-USERS-ACESSO-SEG (S2):** no modo Prisma, o usuário nasce com credencial local de senha PROVISÓRIA (só o hash; marca "trocar no próximo acesso") e o `201` traz `data.temporaryPassword` **uma vez** — nenhuma leitura (`GET /users`, `GET /users/:userId`), erro ou auditoria a devolve; sem canal de e-mail, a tela mostra ao admin. No modo memória não há credencial local nem o campo. **B-USUARIO-CONVITE-EMAIL (CA-01 a CA-05):** no modo Prisma o `201` traz também `data.invitation.status` ∈ {`sent`, `disabled`, `failed`, `rate_limited`, `not_sent_inactive`}. Com a entrega ligada (`EMAIL_DELIVERY_PROVIDER=ses`) o usuário recebe o convite por e-mail e o `201` **não** traz `temporaryPassword` (`sent`; `failed`/`rate_limited` quando o envio falha ou bate no limite, e o admin usa "Reenviar convite"; `not_sent_inactive` para usuário criado inativo, sem e-mail). Só com a entrega desligada (`disabled`, o padrão) a provisória volta como antes. O corpo nunca traz token, link nem validade do convite. `409 user_email_conflict` (e-mail já usado na organização, também na corrida de duas criações). `409 cpf_already_used` (CPF de outra pessoa da organização). `403 role_not_assignable` (**B-GRAVE-HIERARQUIA-ACESSO B1:** atribuir `tenant_admin` exige que o ator tenha `tenant_admin` ou papel de plataforma; senão nada é gravado). |
| GET | `/users/:userId` | `users.read` | Detalhe de usuário. **B-USUARIOS-POR-PATIO:** pessoa fora do que o ator vê responde `404 user_not_found`, igual ao inexistente (byte a byte). |
| PATCH | `/users/:userId` | `users.manage` | Atualiza usuário (nome/papéis/status). Quando envia `roles`, inclua `expected_roles` com o conjunto de perfis do cadastro lido. Uma leitura desatualizada retorna `409 user_roles_stale` e recusa todo o PATCH. Se faltar a leitura, uma substituição autorizada recebe `428 user_roles_snapshot_required`. Alterar só nome ou situação dispensa essa precondição. **B-USERS-ACESSO-SEG:** `409 cannot_deactivate_self` e `409 cannot_demote_self` (o admin não se desativa nem tira de si `tenant_admin`) · `409 last_tenant_admin` (a organização ficaria sem administrador ativo; serializado na linha da organização) · `403 role_not_assignable` (**B-GRAVE-HIERARQUIA-ACESSO B1:** atribuir `tenant_admin` exige que o ator tenha `tenant_admin` ou papel de plataforma; manter `tenant_admin` em quem já o tem não é atribuir; **B2 (vale também no `POST /users` e no `POST /users/access-grants`):** só `tenant_admin`, plataforma e gestor de unidade (`legacy_unit_manager`, `legacy_unit_authority_manager`) atribuem papel; o gestor de unidade, só papel de degrau menor que o seu e nunca papel que carrega gestão de acesso. Outro papel somado não tira isso do gestor. `users.manage` por concessão individual ou por `legacy_complement_manage_users` não atribui papel a ninguém. Na edição conta só o papel ACRESCENTADO; o que o alvo já tem não é retirado) · `403 target_not_manageable` (**B-HIER-SUPERIOR:** quem não é `tenant_admin` nem plataforma só desativa, reativa, renomeia ou tira papel de quem está em degrau menor que o seu, pela mesma régua do alvo da redefinição de senha; exceção: o gestor de unidade alcança, pelo cargo, quem cuida de acessos na unidade dele e não tem poder de acesso que ele não tenha; nada é gravado; reenviar os mesmos dados e trocar o próprio nome não contam). **B-USUARIOS-POR-PATIO:** a conferência de alcance vem antes de ler o corpo (corpo inválido não vira oráculo): pessoa fora da vista, `404` igual ao inexistente; visível e maior que o autor, `403`; a conta final é refeita sob a trava. |
| POST | `/users/access-grants` | `users.manage` | Dá acesso, nesta organização, a um login que já existe no grupo, com o papel fixo `field_technician`. `403 role_not_assignable` pela régua da B2 (linha acima), sem gravar nada. |
| GET | `/users/:userId/access-scope` | `users.manage` | Lê `data: { userId, scopes }` do alvo visível. Alvo fora do alcance ou inexistente recebe `404`. |
| PUT | `/users/:userId/access-scope` | `users.manage` | Substitui o escopo de acesso do usuário com `{ scopes, expected_scopes }`. `expected_scopes` recebe o conjunto lido no GET. Se o conjunto mudou, retorna `409 user_access_scope_stale` sem gravar. Se faltar a leitura, uma substituição autorizada recebe `428 user_access_scope_snapshot_required`. Entrada `TEAM` com equipe administrativa (departamento) → `422 team_scope_administrative`, escopo vigente mantido; equipe de outra organização responde como UUID inexistente. **B-USUARIOS-POR-PATIO:** reenviar o mesmo conjunto dá `200`; "manter não é dar" (equipe gravada não se perde ao trocar o pátio — só se confere o que a pessoa ainda não tem); mudar o alcance de quem tem cargo igual ou maior dá `403 target_not_manageable`, na mesma régua da edição. Esvaziar o alcance gravado de administrador ativo retorna `422 access_scope_required` e preserva as linhas. Reenviar vazio em conta antiga sem linhas continua 200 quando autorizado. |
| PUT | `/users/:userId/organization-view` | `users:grant_organization_view` | **B-USERS-CONCESSAO-PAINEL** (contrato `users_organization_view@2026-11.b-users-concessao-painel`). Concede SÓ a "Visão da organização" (papel adicional `organization_view`, sem nenhuma chave; só alarga a LEITURA das 18 leituras de OS de quem tem papel de campo, nunca a escrita) a um usuário da própria organização, inclusive a si. **Alcance do que a pessoa passa a ver:** as ordens de serviço e os despachos seguem os pátios gravados para ela, assim que a leitura da OS por pátio estiver ligada (`B-SEG-OS-PATIO`); sem pátio gravado, ela continua lendo só as OS dela. Aprovações, painel e vistorias de OS seguem os mesmos pátios. O corpo é IGNORADO por inteiro (nenhum papel, nome, status nem organização vem dele); a organização vem do claim. Acrescenta UM vínculo, sem tocar os outros, sob a trava da organização; auditoria `user.updated` na mesma transação (`metadata.before`/`after` com nome, status e papéis, e `change = organization_view.granted`; sem e-mail, `tenant_id` nem token). `200 {data: User}` com `organization_view` em `roles`; já tinha → `200`, nada grava, nada audita. **Não encerra sessão** (Q1 = (a) do dono, 20/11, `D-DONO-2011-RESPOSTAS`): vale no próximo pedido, porque o servidor relê os papéis a cada pedido. `403 FORBIDDEN:permission_required` sem a chave (inclusive para si) · `404 NOT_FOUND:user_not_found` para usuário inexistente **ou de outra organização** (iguais em status, `code` e `reason`) · **alcance:** pessoa fora do alcance de quem pede → o mesmo `404`; `403 scope_not_grantable` se quem pede não vê a empresa inteira (ninguém dá mais do que tem, nem a si); `403 target_not_manageable` se a pessoa alcança mais que quem pede · **hierarquia:** `403 target_not_manageable` quando quem pede não é administrador e a pessoa tem posição igual ou maior (quem cuida de acessos vale como administrador; a própria pessoa não conta) · `503 SERVICE_UNAVAILABLE:role_not_provisioned` (o papel não foi provisionado; nada grava). Não há 409: é idempotente. |
| DELETE | `/users/:userId/organization-view` | `users:grant_organization_view` | **B-USERS-CONCESSAO-PAINEL.** Retira SÓ a "Visão da organização" (apaga só aquele vínculo), com as mesmas regras do `PUT`: corpo ignorado, organização do claim, auditoria `change = organization_view.revoked`, **sem encerrar sessão**. `200 {data: User}` sem `organization_view`; não tinha → `200`, nada grava · `422 UNPROCESSABLE_ENTITY:user_role_required` se a visão é o ÚNICO papel (a pessoa ficaria sem perfil; o vínculo fica) · `403` e `404` como no `PUT`, menos `scope_not_grantable`: quem é restrito tira a visão de quem cabe inteiro no alcance dele. `PATCH /users/:userId` e `POST /users` não mudam: seguem `users.manage` (o gestor recebe `403` neles); acrescentar `organization_view` pela lista de perfis (`PATCH`, `POST`) → `403 role_not_assignable`, inclusive para o administrador, porque só esta rota confere o alcance; manter quem já tem segue valendo. |
| GET | `/roles` | `roles.manage` | Lista papéis (RBAC). |
| GET | `/roles/:role` | `roles.manage` | Definição de um papel. |
| GET | `/audit-events` | `audit.read` | Auditoria global da organização — filtros (action/actorId/from/to), paginação (limit 1–200, offset), projeção **§2.8**. Com `eventClass=financial_adjustment`, retorna somente exclusões e estornos financeiros previstos e cancelamentos de título com status `cancelled`; `data` contém apenas `id`, `kind`, `action`, `actorId`, `actorLabel`, `occurredAt`, `description`, com `total` e `nextOffset` quando houver próxima página. Organização vem da sessão. `processId` é opcional: só em evento de processo de custódia, para quem tem `impound:read` e alcança o pátio daquele processo; `metadata` continua fora. |
| GET | `/tenant-settings` | `tenant_settings:read` | Lê configurações da organização. |
| GET | `/tenant-settings/:key` | `tenant_settings:read` | Lê uma configuração por chave. |
| PUT | `/tenant-settings/:key` | `tenant_settings:update` | Grava/atualiza uma configuração. Chave de credencial ou de integração de pagamento (ex.: `payment.api_key`, `*.secret`, `*.token`) → 422 `integration_credential_not_supported`, nada gravado (B-GRV-PATIO-INTEGRACOES, CA-01). |
| GET · POST · GET/:id · PATCH/:id | `/teams` (+ `/teams/:teamId/members`, `DELETE /teams/:teamId/members/:userId`) | `teams:read` / `teams:create` / `teams:update` | Equipes e composição de membros (+ CRUD padrão). `PATCH` com `type: "administrative"` numa equipe que está em algum escopo de acesso `TEAM` → `409 team_in_access_scope`, nada gravado. **Equipes e liberações (B3b).** A lista de equipes aplica o escopo antes da paginação e do total. Lista, detalhe, criação e edição ocultam pessoas fora do alcance e contam somente os membros visíveis. Criar ou trocar o líder e incluir ou retirar membros exige alcance de gestão sobre o alvo. Pessoa invisível recebe `404 NOT_FOUND/user_not_found`, com a mesma resposta de um UUID inexistente. Pessoa visível fora da gestão recebe `403 FORBIDDEN/target_not_manageable`. `POST /api/v1/impound-late-entry-grants` exige alcance de gestão sobre o solicitante. Autoaprovação recebe `403 late_entry_self_approval`. |
| GET · POST · GET/:id · PATCH/:id | `/branches` | `branches:read` / `branches:create` / `branches:update` | Filiais da organização (+ CRUD padrão). **B-LEG-M12-11:** 17 campos cadastrais da empresa legada (fantasia, IE, telefone, endereço completo com CEP/ViaCEP, contato e contador). **B-LEG-M12-11b:** `cnpj` (aceita mascarado, grava 14 dígitos, dígitos verificadores validados NO SERVIDOR — inválido → 400 `invalid_field`; `search` da lista também casa CNPJ), `companyEmail` e `logoAttachmentId` (somente leitura no DTO; gerenciado pelas rotas de logo — o PATCH público o ignora). **B-SEG-FILIAL-ESCRITA:** a leitura respeita o alcance da sessão, incluindo a filial dos pátios concedidos; a escrita exige a permissão E o alcance: a empresa inteira, a filial dona (a própria, a do setor ou a do setor da unidade) ou o próprio registro; o administrador da organização (`tenant_admin`) sem alcance gravado vale como empresa inteira (passagem para conta antiga); com pátio ou filial gravados, é restrito como os demais. `platform_admin` e `super_admin` seguem o alcance gravado. Fora disso, 404 `not_found` igual ao da filial inexistente; ter só o pátio não basta. Filial nova (POST, ou PATCH que transforma em `FILIAL`) só com a empresa inteira: 403 `org_scope_forbidden`. Setor ou unidade em filial fora do alcance: o 422 do pai inexistente. Mudar de filial exige a de antes e a de depois. **B-LEG-M12-11R:** `POST`/`PATCH` aceitam `receitaLookupId` (UUID de consulta `FOUND` do mesmo CNPJ gravado e da organização autenticada; consulta não localizada → 404, resultado não aplicável → 422 `receita_lookup_mismatch`). Os campos cadastrais escolhidos vão no corpo normal da gravação; a situação da Receita é autoridade do servidor — `receitaStatus`/`receitaStatusDate`/`receitaCheckedAt` no body → 422 `field_not_accepted` (o cliente não fabrica dado da Receita). O DTO expõe `receitaStatus`, `receitaStatusDate` (data `YYYY-MM-DD`) e `receitaCheckedAt` (instante ISO 8601 com fuso). |
| POST | `/branches/receita-lookup` | `branches:update` | **B-LEG-M12-11R** (contrato `branch_receita_lookup@2026-12`). Consulta o CNPJ na Receita para a filial; NUNCA grava em `branches` (pesquisar não grava). Body: `{"cnpj":"11222333000181"}` (só dígitos). 200 `{data:{lookupId,cnpj,status:"FOUND",result:{legalName,tradeName,address{street,number,complement,district,city,state,postalCode,ibgeCode},primaryCnae{code,description},situation{status,statusDate}},checkedAt,cached,usage:{used,limit,remaining,nearLimit}}}`; `result` é a projeção allowlist (sem QSA/sócios/CPF/capital/payload bruto/credencial/o `tenant_id`/token). 404 `RECEITA_NOT_FOUND`/`not_found` (não afirma inexistência) · 422 `RECEITA_INVALID`/`invalid_cnpj` (DV) · 429 `RECEITA_MONTHLY_LIMIT`/`monthly_limit_reached` com `usage` (teto mensal global; o provedor NÃO é chamado) · 503 `RECEITA_UNAVAILABLE`/`provider_not_configured` (provedor desligado ou configuração incompleta no servidor) ou `provider_unavailable` (Serpro fora do ar/timeout; a falha não bilhetada devolve a cota) · 403 RBAC. **Contrato de data:** `checkedAt` sai como instante ISO 8601 (relógio do servidor); `result.situation.statusDate` e `receitaStatusDate` saem como data `YYYY-MM-DD`. Cache: segunda consulta do mesmo CNPJ/tenant dentro do TTL → `cached:true` com `usage` inalterado (não bilheta); `usage.nearLimit=true` quando `used/limit >= 0.8`. |
| POST · GET · DELETE | `/branches/:branchId/logo` | `branches:update` (POST/DELETE) · membro autenticado da organização (GET) | Logo da filial (B-LEG-M12-11b). POST: multipart com campo `file`, SOMENTE PNG/JPG ou SVG até 1 MB (413 `logo_too_large` · 415 `logo_unsupported_type` · 415 `logo_unsafe_svg`; bytes verificados pelo gate único Ω6R-SEC-004). SVG (decisão do dono 03/12): sem dependência nova nem rasterização, guardado como veio e recusado se tiver `<script`, atributo `on*`, `javascript:`, `<foreignObject`, `<!DOCTYPE`/`<!ENTITY` ou `href`/`xlink:href` que não comece com `#`; o binário vive no storage único de anexos (`entity_type=branch`) e a filial guarda só o id do anexo — nunca storage key/segredo no payload. A substituição faz soft-delete do anexo anterior. GET: stream autenticado para a prévia (egresso endurecido, sem presigned); o SVG sai como `image/svg+xml` com `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'` e `X-Content-Type-Options: nosniff`, e a tela o mostra só por `<img>`. DELETE: 200 com o DTO da filial já sem logo (`logoAttachmentId: null`) — o client compartilhado parseia JSON em toda resposta; 404 `logo_not_found` quando não há logo. Cross-tenant → 404. **B-SEG-FILIAL-ESCRITA:** POST e DELETE seguem o alcance da escrita da filial (404 fora dele, antes do armazenamento), também por `POST /attachments` e `DELETE /attachments/:attachmentId` com `entity_type` `branch` (404 `entity_not_found`). |
| GET | `/branches/logo-by-yard/:yardId` | Qualquer membro autenticado da organização | Binário do logo da filial vinculada ao pátio; 404 para pátio, filial ou logo ausente ou de outra organização; 400 `invalid_uuid`; 403 `role_required`. Não abre cadastro nem anexo genérico. |

### 3.3 Plataforma (`platform_admin`)

Fontes: `src/modules/platform/platform.routes.ts` (montado em `/api/v1/platform`) e os routers
`cloud-*` compostos dentro dele. Autorização por **`requirePlatformPermission(...)`**.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/platform/overview` | `platform:tenants:read` | Visão geral da plataforma (todas as organizações). |
| GET | `/platform/tenants` | `platform:tenants:read` | Lista organizações (cross-tenant, admin de plataforma). |
| POST | `/platform/tenants` | `platform:tenants:create` | Provisiona nova organização. `group: { id }` seleciona um grupo existente e `group: { name }` cria um grupo. Ambas as formas exigem `admin: { name, email }`. Omissão de `admin` retorna 422 `first_account_required` antes da escrita. Campos malformados retornam 400 `invalid_field`. Grupo novo exige também `platform:users:create_admin`. |
| GET | `/platform/tenants/:tenantId` | `platform:tenants:read` | Detalhe da organização. |
| GET | `/platform/tenants/:tenantId/detail` | `platform:tenants:read` | Detalhe da organização, incluindo `users[].id`, identificador da conta do usuário nessa organização (não o da identidade global). |
| PATCH | `/platform/tenants/:tenantId` | `platform:tenants:update` | Atualiza organização. |
| PATCH | `/platform/tenants/:tenantId/status` | `platform:tenants:suspend` | Suspende/reativa organização. |
| GET | `/platform/tenants/:tenantId/modules` | `platform:tenants:read` | Módulos da organização no catálogo (`status`, `availableInPlan`). Sem assinatura em vigor: ligada = `enabled`, desligada = `disabled`, tudo disponível. Com assinatura em vigor (`valid_to` nulo ou no futuro): o que não está ligado é `blocked_by_plan` (B-PLANOS-MODULOS). |
| PATCH | `/platform/tenants/:tenantId/modules` | `platform:modules:manage` | Corpo `{ "enabledModules": [...] }`, o estado FINAL. Só organização SEM assinatura em vigor: grava `tenants.modules` com trilha (`organization.modules_changed` e `tenant.modules_changed`); lista igual = 200 sem escrita. Com assinatura em vigor: 409 `module_change_requires_subscription`. Corpo fora da forma = 400 `invalid_field`; chave fora do catálogo, inclusive apelido = 422 `module_unknown`; organização da plataforma = 422 `platform_organization` (B-PLANOS-MODULOS). |
| POST | `/platform/tenants/:tenantId/admin-user` | `platform:users:create_admin` | Cria usuário administrador da organização. Corpo: `{ "name": "...", "email": "...", "accessScope": "ORGANIZATION" }`; a escolha explícita de empresa inteira é obrigatória nesta rota. Sem escolha, `422 access_scope_required` e nenhuma conta é criada; o primeiro administrador mantém o bootstrap na criação inicial da organização. **B-USUARIO-CONVITE-EMAIL (CA-04):** no modo Prisma, a resposta traz `invitation.status` (mesmos valores de `POST /users`) e o convite nasce na organização do administrador criado; `temporaryPassword` só com a entrega desligada. O mesmo vale para o administrador criado em `POST /platform/tenants` (campo `admin`), que traz ainda `adminUserId` quando há `invitation` (é a identidade usada no reenvio). |
| POST | `/platform/tenants/:tenantId/admin-user/:userId/invite` | `platform:users:create_admin` | Reenvia convite ao administrador pendente da organização indicada. Usuário inexistente, de outra organização ou sem papel `tenant_admin` → `404 user_not_found`; senha própria → `409 invitation_not_pending`; demais limites e erros seguem `POST /auth/users/:userId/invite`. Todas as respostas da rota, inclusive falhas e negação de permissão, incluem `Cache-Control: no-store`. Sucesso → `202 { "data": { "accepted": true } }`. O convite anterior é revogado pelo serviço comum; resposta e auditoria não expõem e-mail nem token. |
| GET/POST/PATCH | `/platform/cloud-charge-rules` (+ `/:ruleId`) | `platform:cloud-charge-rules:read` / `:write` | **Retiradas (B-ASS-01, 404).** Regras de cobrança de nuvem (+ CRUD padrão). |
| GET/POST | `/platform/cloud-charges/calculation-runs` (+ `/:runId`, `/:runId/tenant-charges`) | `platform:cloud-charges:read` / `:calculate` | **Retiradas (B-ASS-01, 404).** Execuções de cálculo de cobrança de nuvem. |
| GET | `/platform/cloud-charges/summary` | `platform:cloud-charges:read` | **Retirada (B-ASS-01, 404).** Resumo de cobranças de nuvem. |
| GET/POST | `/platform/cloud-cost-allocations/runs` (+ `/:runId`, `/:runId/tenant-allocations`) | `platform:cloud-cost-allocation:read` / `:run` | Rateio de custo de nuvem por organização. |
| GET | `/platform/cloud-cost-allocations/summary` | `platform:cloud-cost-allocation:read` | Resumo de rateio. |
| GET | `/platform/cloud-costs/imports` (+ `/:importId`) | `platform:cloud-costs:read` | Importações de custo (AWS CUR). |
| POST | `/platform/cloud-costs/imports/manual-csv` | `platform:cloud-costs:import` | Importa CSV manual de custo. |
| GET | `/platform/cloud-costs/line-items` · `/platform/cloud-costs/summary` | `platform:cloud-costs:read` | Itens de linha / resumo de custo. |
| GET | `/platform/cloud-usage/summary` | `platform:cloud-usage:read` | Uso agregado da plataforma. |
| GET | `/platform/cloud-usage/tenants/:tenantId/summary` · `/daily` | `platform:cloud-usage:read` | Uso por organização (resumo/diário). |
| GET | `/platform/billing/overview` | `platform:billing:read` | Visão de custo × assinatura do mês (`?period=AAAA-MM&groupBy=tenant\|group\|global`), contrato `platform_billing_overview@2026-11.b-ass-09` (B-ASS-09). |
| GET | `/platform/billing/fx-rates` | `platform:billing:read` | Taxas de câmbio por mês (`?from=AAAA-MM&to=AAAA-MM`, até 24 meses), com o histórico de versões (B-ASS-09). |
| PUT | `/platform/billing/fx-rates/:month` | `platform:billing:manage` | Acrescenta a versão seguinte da taxa do mês; nunca altera uma versão (B-ASS-09). |
| GET | `/platform/billing/economic-groups` | `platform:billing:read` | Grupos econômicos não excluídos, com a contagem de membros vigentes hoje (B-ASS-09). |
| POST | `/platform/billing/economic-groups` | `platform:billing:manage` e `platform:users:create_admin` | Cria grupo com `name`, `notes` opcional e `tenantIds`: lista não vazia de organizações. Exige ao menos uma organização; a primeira conta do grupo pela ordem de entrada efetiva e criação deve estar ativa e ser administradora de toda a organização, originando a marca inicial de gestor. |
| GET | `/platform/billing/economic-groups/:groupId` | `platform:billing:read` | O grupo, com os membros vigentes hoje e os agendados (`scheduled: true`) (B-ASS-09). |
| PATCH | `/platform/billing/economic-groups/:groupId` | `platform:billing:manage` | Renomeia ou anota o grupo (B-ASS-09). |
| DELETE | `/platform/billing/economic-groups/:groupId` | `platform:billing:manage` | Exclusão lógica; recusada com membro vigente ou agendado (B-ASS-09). |
| PUT | `/platform/billing/economic-groups/:groupId/members` | `platform:billing:manage` | Define o conjunto de organizações do grupo a partir de `validFrom` (B-ASS-09). |
| GET | `/platform/billing/economic-groups/:groupId/history` | `platform:billing:read` | Todas as linhas do grupo, inclusive as fechadas e as agendadas (B-ASS-09). |
| GET | `/platform/billing/economic-groups/:groupId/managers` | `platform:billing:read` | Lista as marcas ativas e as contas vigentes da pessoa nos pátios do grupo. |
| POST | `/platform/billing/economic-groups/:groupId/managers` | `platform:users:create_admin` | Concede gestão ao par `organizationId` + `userId` com `reason`; `userId` é o id local retornado no detalhe da organização. Par inelegível ou fora do grupo retorna 409 `group_manager_origin_invalid`. |
| DELETE | `/platform/billing/economic-groups/:groupId/managers/:managerId` | `platform:users:create_admin` | Revoga logicamente a marca e preserva o histórico. Exige usuário autenticado de plataforma. |

**Gestores do grupo — `platform_group_managers@2026-11.b-grupo-gestor`.** A marca pertence à identidade autenticável,
fica sob RLS FORCE na organização de sistema `platform` e não concede permissão de plataforma. A resposta pública da
lista contém somente `managerId`, `grantedAt` e `accounts[{organizationId,organizationName,userId,userName}]`.

- POST /platform/billing/economic-groups exige `platform:billing:manage` e `platform:users:create_admin`. Corpo `{ name, notes?, tenantIds }`, pelo menos uma organização. Grupo, vínculos, marca do par da primeira conta e trilhas em um commit. 422 first_organization_required | group_without_account | first_account_inactive | first_account_not_admin | platform_organization | tenant_in_another_group | too_many_members | name_invalid; 400 invalid_tenant_ids; 404 tenant_not_found; 409 group_name_exists | membership_conflict; 403 platform_permission_required.
- GET detalhe do grupo acrescenta `manager: { name, organizationName } | null`, somente conta ativa e vigente, sem e-mail nem identidade. GET histórico preserva vínculos fechados e agendados. GET gestores lista marcas vivas e contas ativas em membros vigentes.
- POST /platform/billing/economic-groups/:groupId/managers exige usuário autenticado de plataforma e `platform:users:create_admin`. Corpo ausente ou vazio nomeia a primeira conta, sem convite. Corpo de sucessão exato `{ organizationId, userId, reason }` registra ator, par de origem e motivo aparado. A nomeação e a sucessão recebem 201 `{ data, access }`. Corpo exato `{ resumePendingAccess: true }` retoma o acesso inicial e recebe 200 com o resultado por organização. 422 invalid_group_manager_body | group_without_account | first_account_inactive | first_account_not_admin; 409 already_group_manager | group_manager_origin_invalid | group_manager_origin_ambiguous; 404 group_not_found; 403 platform_permission_required | platform_actor_required.
- Em cada organização vigente, a concessão do gestor usa o par imutável de origem e cria ou confirma uma conta local com papel `tenant_admin` e alcance integral. A origem da concessão é persistida. Cada resultado por organização usa `done`, `manual_review`, `email_conflict` ou `failed`. O detalhe do grupo expõe `managerAccessPending` para a plataforma. Nomeação, sucessão, revogação e aplicação de acesso por organização deixam trilhas.
- A saída da organização verifica a cobertura administrativa e a vigência do vínculo. Se a saída deixaria a organização sem um administrador utilizável da empresa inteira, retorna 409 `member_without_own_admin`. Conta como cobertura a conta ativa que já definiu a própria senha e está sem bloqueio de senha ou de segundo fator. O histórico do convite não altera essa regra. A conta concedida pelo grupo deixa de autorizar sessão quando termina a vigência. Se o gestor vigente é da organização que sai, a saída pode retornar 409 `group_manager_leaving` até nomear um sucessor.
- DELETE gestores mantém 204 para revogação válida, 409 group_manager_required para a única marca viva e 409 group_manager_origin_invalid quando a origem de revogação não é comprovada. 404 manager_not_found | group_not_found. POST e DELETE preservam 503 platform_organization_missing se faltar a organização da plataforma.
- POST /platform/tenants exige `admin` para grupo existente ou novo. Grupo novo exige `platform:users:create_admin` além de `platform:tenants:create`. 422 first_account_required e 403 platform_permission_required sem escrita. Convite após a transação da nomeação. Erro no cadastro ou na nomeação não deixa grupo, membro, marca ou trilha de nomeação. Criar organização em grupo existente preserva a associação.

**Visão de custo × assinatura — `platform_billing_overview@2026-11.b-ass-09`.** As 10 rotas `/platform/billing/overview`,
`/fx-rates` e `/economic-groups` da tabela acima (B-ASS-09). Só a plataforma (`platform:billing:read` para ler,
`platform:billing:manage` para gravar); ator de organização → `403`. Todo valor em dinheiro é string decimal com 2 casas,
calculado em centavos inteiros (metade para longe do zero); o original do arquivo de custo vem com 6 casas.

- **`GET /overview?period=AAAA-MM&groupBy=tenant|group|global`** (padrão `tenant`) → `{ data }` com `period`, `groupBy`,
  `currency: "BRL"`, `generatedAt` e `cost` (`status`, `coverage`, `runId`, `importId`, `currencyOriginal`, `fxRate`,
  `fxRateVersion`, `warnings`, `sources`). Por `groupBy`:
  - `tenant`: `lines[]` com `tenantId`, `tenantName`, `groupId`, `groupName`, `subscriptionAmount`, `subscriptionBasis`,
    `statementTotal`, `creditsApplied`, `subscriptionSource`, `subscriptionSkipReason`, `estimate`, `allocatedCost`,
    `allocatedCostOriginal`, `margin`, `marginPct`, `alert`; e `totals` (`subscriptionAmount`, `allocatedCost`, `margin`,
    `marginPct`);
  - `group`: `lines[]` com `groupId` (`null` = "Sem grupo"), `groupName`, `memberCount`, `membersWithoutSubscription`,
    `subscriptionAmount`, `creditsApplied`, `allocatedCost`, `margin`, `marginPct`, `alert` (`null` na linha "Sem grupo"),
    `estimate`; e `totals`;
  - `global`: `global` com `subscriptionTotal`, `tenantsCost`, `platformOwnCost`, `unallocatedOther`,
    `unallocatedByReason[{ reason, cost }]`, `roundingResidualCost`, `conversionResidualCost`, `totalCost`, `margin`,
    `marginPct`, `alert` e `original` (`currency`, `tenantsCost`, `platformOwnCost`, `unallocatedOther`,
    `roundingResidualCost`, `totalImportedCost`). As 5 parcelas somam `totalCost`, exato.
- **Base da assinatura:** `subscriptionBasis: "before_credits"` — o total gravado do demonstrativo mais o crédito do retrato
  do fechamento. `statementTotal` é o total gravado (líquido); `creditsApplied` é o crédito que entrou no total no
  fechamento. Nunca o valor pago. `subscriptionSource`: `statement`, `statement_reopened`, `cancelled`, `projection`,
  `none`; `subscriptionSkipReason` (só com `none`): `no_subscription`, `plan_without_price`, `addon_without_price`,
  `platform_organization`. `alert`: `cost_missing`, `no_subscription`, `critical`, `warning`, `none` (o enum fica
  aberto para o B-ASS-12).
- **Campos que podem ser `null`.** Com `cost.status` em `no_run`, `no_import`, `fx_missing` ou `currency_unknown`, TODO campo
  de custo e margem em reais é `null`: `lines[*].allocatedCost`, `lines[*].margin`, `lines[*].marginPct`,
  `totals.allocatedCost`, `totals.margin`, `totals.marginPct`, `global.tenantsCost`, `global.platformOwnCost`,
  `global.unallocatedOther`, `global.unallocatedByReason[*].cost`, `global.roundingResidualCost`,
  `global.conversionResidualCost`, `global.totalCost`, `global.margin`, `global.marginPct`; os originais (`global.original`,
  `allocatedCostOriginal`) também, salvo em `fx_missing`. Taxa ausente nunca vira 1. Sem assinatura, `subscriptionAmount`,
  `statementTotal` e `creditsApplied` são `null` e o alerta é `no_subscription`. `marginPct` é `null` com assinatura zero.
- **Códigos (R1):** `400` `invalid_period`, `invalid_group_by`; `422` `period_in_future` (mês depois do corrente em São
  Paulo); `500` `statement_integrity_violation` (demonstrativo gravado sem retrato do fechamento, ou com retrato que não
  reproduz o total), `membership_integrity_violation` (organização em dois grupos no mesmo dia),
  `overview_integrity_violation` (entrada incoerente) — sem número parcial; a organização e o mês só no log do servidor.
- **Câmbio (R2, R3):** `GET /fx-rates?from&to` → `[{ month, currencyFrom, currencyTo, rate, version, createdAt, history[] }]`;
  `400` `invalid_month`; `422` `range_too_large` (mais de 24 meses). `PUT /fx-rates/:month` com
  `{ currencyFrom, currencyTo: "BRL", rate }` → `{ current, history[] }`; `400` `invalid_month`, `invalid_json`; `422`
  `rate_invalid` (decimal maior que zero e menor que 1000, até 6 casas), `currency_pair_unsupported`, `fx_month_in_future`.
- **Grupos (R4–R10):** `POST` → `201`; `409` `group_name_exists` (sem diferenciar maiúsculas, entre os não excluídos); `422`
  `name_invalid` (1 a 120 caracteres). `GET`/`PATCH`/`DELETE`/`history` de grupo inexistente ou excluído → `404`
  `group_not_found`. `DELETE` com membro vigente ou agendado → `422` `group_has_members`. `PUT …/members` com
  `{ tenantIds, validFrom? }` (padrão: hoje em São Paulo) → o grupo com os membros; `400` `invalid_tenant_ids`,
  `invalid_valid_from`; `404` `tenant_not_found`; `422` `tenant_in_another_group` (com `tenantIds`), `membership_retroactive`,
  `membership_range_invalid`, `platform_organization`, `too_many_members` (mais de 500); `409` `membership_conflict` (a
  exclusão do banco segurou uma corrida). Uma organização tem no máximo um vínculo de grupo em qualquer dia.
- **Trilha:** grupo e câmbio em `platform_audit_logs`; entrar e sair de grupo em `audit_logs` da organização, na mesma
  transação. Metadata só pela allowlist (ids, mês, moedas, taxa, versão, datas de vigência); nome de grupo e de organização
  nunca entram.

**Faturamento da vistoria — `checklist_run_billing@2026-09-06.b-o6r-06`.** `POST /checklists/:id/runs` (201),
`POST /checklists/runs/:id/complete` e `POST /api/v1/mobile/sync/checklists` (`checklist.run_create` /
`checklist.complete`): **forma inalterada**, nenhum campo novo no DTO — a unidade de medição não sai para o
cliente. O que o contrato passa a garantir, em linguagem de banco:

- `201` / `accepted` / `already_applied` implica que a unidade faturável correspondente **está commitada na
  mesma transação** da vistoria, em `cloud_usage_events`, com chave `checklist_run:{runId}:{metricKey}`
  (sufixo `:reopened` na conclusão da versão reaberta) e unicidade garantida pelo índice
  `(tenant_id, idempotency_key)`.
- **Falha na medição ⇒ 5xx e NENHUMA vistoria persistida.** É fail-closed por desenho: não existe estado em
  que a vistoria exista e a unidade não. Quem repara é o **retry do cliente** (fila offline / sync).
- **Replay** da mesma `client_run_key` / `local_run_id` ⇒ **1 vistoria, 1 unidade por métrica**.
- Vistoria **reaberta** é estado legítimo **sem** as chaves de criação (regra da junta PR-03), e a conclusão
  dela vale `quantity 0`.
- A trilha **divergência → ciência** (`POST /checklists/runs/:id/divergences`,
  `POST /checklists/runs/:id/acknowledgements` e os pares no sync) **não gera unidade de conclusão** — 0 antes
  e 0 depois deste bloco. Cobrá-la é decisão de produto (`P-O6R-B06-DIVERGENCIA-MOBILE-NAO-FATURADA`).

*Nota de precisão do termo:* a garantia acima é **atomicidade transacional + unicidade por chave natural**.
Não é um Transactional Outbox (não há segundo sistema nem relay), e a expressão "exactly-once" não é usada de
propósito — `PD-O6R-B06-OUTBOX-IN-DB`.

**Resumo de custo — `cloud_cost_summary@2026-09-06.b-o6r-06`.** `GET /api/v1/platform/cloud-costs/summary`.
Forma **inalterada + 3 campos aditivos**:

- `lineItemCount: integer` — quantas linhas foram **agregadas** no período/filtro. É o que permite cruzar o
  resumo com o detalhe paginado; antes o resumo somava no máximo 10.000 linhas e não tinha como avisar.
- `totalUnblendedCostExact: string` e `services[].unblendedCostExact: string` — o valor **decimal exato**, tal
  como o banco o somou, sem conversão. `totalUnblendedCost: number` e `services[].unblendedCost: number`
  **permanecem** e são **documentadamente lossy** acima de ~1e10 com 6 casas; para conferir fatura, use os
  campos exatos.

`totalUnblendedCost` e `services[].unblendedCost` passam a ser `SUM` **no banco, sem teto** (antes: soma em
processo das primeiras 10.000 linhas, em ponto flutuante). Período **vazio** devolve `200` com
`{ totalUnblendedCost: 0, totalUnblendedCostExact: "0", lineItemCount: 0, services: [], currencies: [] }` —
nunca `null`, nunca `NaN`. Códigos inalterados: `400` filtros inválidos, `403` sem `platform:cloud-costs:read`.
`GET /platform/cloud-costs/line-items` **inalterado** (paginado, `limit` ≤ 500).
*Diferença de default, documentada:* o **resumo** injeta período default de 30 dias; o **detalhe** não tem
default. Mudar o default do detalhe é contrato do painel, fora deste bloco.

**Rateio de custo — `cloud_cost_allocation_run@2026-09-06.b-o6r-06`.**
`POST /api/v1/platform/cloud-cost-allocations/runs`: `201` como hoje. Dois efeitos observáveis novos:

- a run pode terminar `status: "failed"` com `errorMessage` iniciado por `period_exceeds_line_item_cap`
  (com `{count, cap}`) quando o período tem mais de **100.000** linhas de custo — **antes** ela terminava
  `completed` com o valor **truncado em silêncio**;
- a **base de rateio** passa a ser somada na tabela durável de eventos de uso, **por organização e sob o
  contexto RLS dela** — o rateio deixa de depender da projeção diária (que nenhum job enfileira) e passa a
  funcionar sob papel de banco **sem `BYPASSRLS`**, o que antes falhava na escrita e lia zero na leitura.

`GET /api/v1/platform/cloud-cost-allocations/summary` trata o período como um par indivisível:

- exatamente uma de `periodStart`/`periodEnd` → `400`,
  `code: "CLOUD_COST_ALLOCATION_INVALID_PERIOD"`, `reason: "summary_period_incomplete"`;
- chave presente vazia, repetida, fora do formato literal `AAAA-MM-DD` ou com data de calendário impossível
  → `400`, mesmo `code`, `reason: "summary_period_invalid"`; a data é interpretada à meia-noite UTC e não
  aceita hora, fuso nem espaços;
- qualquer chave além de `periodStart` e `periodEnd`, inclusive variação de caixa ou sufixo `[]` → `400`,
  mesmo `code`, `reason: "summary_query_invalid"`;
- sem as duas chaves, mantém o resumo mais recente; com as duas válidas, exige o período exato.

Tags de organização ambíguas nunca são atribuídas: a linha inteira entra em `unallocated` com
`reason: "ambiguous_tenant_tag"`, antes da identificação da plataforma e nas duas estratégias. Na estratégia
`direct_tag_then_usage_weighted_v1`, tag não vazia que não casa com nenhuma organização entra em `unallocated`
com `reason: "unknown_tenant_tag"`; na estratégia `usage_weighted_v1`, a tag desconhecida continua ignorada por
definição. Os dois motivos aparecem em `unallocatedByReason` e compõem `totalUnallocatedCost`.

**Cobrança do operador e revisão da fila — `subscription_billing_channel@2026-11-14.b-ass-08c1b`.** Fonte:
`src/modules/subscription-billing/statements/statements.platform.routes.ts`, montado em `/api/v1/platform/billing`.
Toda rota recebe o `tenantId` da organização (na consulta, nas leituras; no corpo, nas escritas) e roda sob o contexto
dela; o demonstrativo é travado antes de qualquer linha da fila. **Nenhuma rota fala com o provedor**: quem cria e
cancela a cobrança no provedor é o despacho (`billing.dispatch-outbox`). Com o canal desligado, as escritas gravam a
fila e nada sai. As respostas trazem só a linha da fila numa lista fechada de campos (`id`, `statementId`, `kind`,
`provider`, `status`, `skipReason`, `attempts`, `lastError`, `externalId`, `occurredAt`, `nextAttemptAt`, `updatedAt`):
nunca o `payload`, o `tenantId`, segredo ou chave do cofre. Erro = `{ error: { reason } }`.

| Método | Caminho | Permissão | Corpo / consulta | Sucesso | Recusas (`reason`) |
|---|---|---|---|---|---|
| POST | `/platform/billing/statements/:statementId/charge` | `platform:billing:settle` | `{ tenantId, method?, dueDate? }` (`method`: `pix`, `boleto`, `credit_card`, `debit_card`; ausente = `pix`) | `201` `{ data: <linha> }` (`charge_create` `PENDING`; valor = o total do demonstrativo travado) | `400` `tenant_id_required`, `invalid_method`, `invalid_due_date` (fora de hoje a hoje + 60 dias, dia de São Paulo) · `404` `statement_not_found` · `409` `statement_busy`, `charge_intent_conflict` · `422` `payment_provider_disabled`, `statement_not_closed`, `charge_already_exists`, `statement_partially_paid`, `due_date_required` (o vencimento do demonstrativo passou ou é nulo, e não veio `dueDate`), `due_date_not_past` (veio `dueDate` com o do demonstrativo ainda valendo) |
| POST | `/platform/billing/statements/:statementId/charge/cancel` | `platform:billing:settle` | `{ tenantId, reason }` (10 caracteres ou mais) | `200` `{ data: { result, outbox } }`: `skipped` (a `charge_create` `PENDING` vira `SKIPPED`, sem rede) ou `cancel_enqueued` (nasce um `charge_cancel` para a cobrança `pending`) | `400` `tenant_id_required`, `reason_too_short` · `404` `statement_not_found` · `409` `charge_in_flight`, `charge_cancel_in_progress`, `statement_busy`, `charge_intent_conflict` · `422` `outbox_needs_review` (a saída é o `/resolve`), `no_live_charge` |
| POST | `/platform/billing/statements/:statementId/charge/cancel-unknown` | `platform:billing:settle` | `{ tenantId, chargeId, reason }` (`chargeId` = o id da cobrança no provedor, `^[A-Za-z0-9_-]{1,64}$`) | `200` `{ data: { result: "cancel_enqueued", outbox } }` | `400` `tenant_id_required`, `invalid_charge_id`, `reason_too_short` · `404` `statement_not_found` · `409` `charge_in_flight`, `charge_cancel_in_progress`, `statement_busy`, `charge_intent_conflict` · `422` `charge_is_known` (o caminho é o `charge/cancel`), `no_live_charge` (o demonstrativo nunca teve pedido de cobrança) |
| GET | `/platform/billing/statements/:statementId/charges?tenantId=` | `platform:billing:read` | — | `200` `{ data: { charges, notice } }`; cada cobrança: `id`, `provider`, `externalChargeId`, `status`, `payUrl`, `dueDate`, `createdAt`, `cancelledAt` | `400` `tenant_id_required` · `404` `statement_not_found` |
| GET | `/platform/billing/reconciliations` | `platform:billing:read` | Query opcional: `tenant_id` (UUID), `status` (`OPEN` ou `CLOSED`) | `200 {data: [<reconciliação>]}` com a interseção dos filtros. Sem filtros, fila global. Ordem por abertura decrescente e ID crescente em caso de empate. | `400 invalid_tenant_id` ou `400 invalid_status` para valor inválido ou repetido · `403` sem permissão |
| GET | `/platform/billing/reconciliations/:id` | `platform:billing:read` | — | `200 {data: <reconciliação>}` | `403` sem permissão · `404 reconciliation_not_found` |
| POST | `/platform/billing/reconciliations/:id/decision` | `platform:billing:settle` | `{note}` de 3 a 500 caracteres | `200 {data: <reconciliação>}` com parecer `CLOSED` | `403` sem permissão · `404 reconciliation_not_found` · `409 reconciliation_already_closed` · `422 invalid_decision_note` |
| GET | `/platform/billing/outbox?tenantId=&status=&provider=` | `platform:billing:read` | filtros opcionais | `200` `{ data: [<linha>] }`, só da organização pedida | `400` `tenant_id_required`, `invalid_status`, `invalid_provider` |
| POST | `/platform/billing/outbox/:id/resolve` | `platform:billing:settle` | `{ tenantId, reason }` | `200` `{ data: <linha> }`: `NEEDS_REVIEW` → `FAILED`, com o `lastError` mantido e a trilha `billing_outbox.resolved` | `400` `tenant_id_required`, `reason_too_short` · `404` `outbox_not_found` (inclusive id de outra organização, ou que não é UUID) · `409` `statement_busy` · `422` `outbox_not_in_review` |
| POST | `/platform/billing/outbox/:id/retry` | `platform:billing:settle` | `{ tenantId, dueDate? }` | `200` `{ data: { outbox, notice } }`: `FAILED` → `PENDING`; com `dueDate`, o vencimento do pedido é regravado na mesma transação | `400` `tenant_id_required`, `invalid_due_date` · `404` `outbox_not_found` · `409` `charge_cancel_in_progress`, `statement_busy` · `422` `outbox_not_failed`, `charge_already_exists`, `statement_partially_paid`, `due_date_past` (o vencimento gravado passou e não veio `dueDate`), `due_date_not_past`, `due_date_not_applicable` (`dueDate` numa linha que não é `charge_create`) |

- **Reconciliação Stripe do pátio.** O relatório global identifica `ledgerId`, `tenantId`, `yardId`, `intentId`, `settlementId`, `providerIntentId` e `providerChargeId`. A tarifa real, `differenceCents` (real menos prevista), `platformAdjustmentCents` (prevista menos real) e `platformPositionCents` (margem congelada mais ajuste) ficam nulos enquanto a tarifa composta estiver incompleta. O campo `feeLabel` exibe Tarifa real pendente nessa situação. O valor zero confirmado é numérico. `evidenceStatus` informa `legacy`, `linked` ou `review`. A confirmação posterior preserva o parecer. O consumidor 09b-2 relê sob trava a obrigação `stripe05b:v1:<tenantId>:<ledgerId>:<settlementId>` e resolve a situação da chave anterior antes de qualquer repasse. Um pagamento anterior exige compensação autorizada pelo M05.

- **`notice`:** no `GET …/charges` e na resposta da baixa manual (`POST …/statements/:statementId/payments`, que passa
  a trazer `notice` ao lado de `statement` e `payment`), `full_amount_charge_open` quando o demonstrativo fechado tem
  baixa parcial e uma cobrança `pending` do valor cheio no provedor; senão `null`. No `/retry`,
  `due_date_applies_only_if_created` quando a data nova foi gravada: ela só vale se o despacho criar a cobrança (a desta
  intenção que já existe no provedor é adotada como está).
- **A saída do vencimento passado:** o despacho manda a linha cujo `dueDate` já passou (dia de São Paulo) a
  `NEEDS_REVIEW` com `lastError = due_date_past`, sem chamar o provedor. O operador faz `/resolve` e depois `/retry` com
  um `dueDate` novo.
- **A saída da cobrança desconhecida** (a recobrança cuja resposta se perdeu, `lastError =
  charge_found_for_previous_intent`): `cancel-unknown` da cobrança que o operador vê no provedor; o despacho só a
  cancela se ela estiver na lista da referência deste demonstrativo (senão `unknown_charge_not_in_reference`, sem
  DELETE), e paga vai à conferência (`charge_already_paid`). Depois, `/resolve` + `/retry` da linha.
- **O `reopen` do demonstrativo** (`POST …/statements/:statementId/reopen`) recusa com `422` `outbox_needs_review`
  enquanto houver linha da fila em conferência para ele.

**O fechamento que enfileira, o refechamento, a marcação imediata e a visão do cliente — `subscription_billing_channel@2026-11-15.b-ass-08c1c`.**
Fontes: `statements/statement.service.ts`, `statements/statement-charge-lines.ts`, `outbox/outbox.prisma.ts`,
`outbox/outbox.dispatcher.ts`, `outbox/channel.jobs.ts`, `statements/subscription-view.ts`. **Nenhuma rota nova nem caminho
novo**; muda o efeito das rotas que já existem. **Tudo continua DESLIGADO por padrão** (`BILLING_PROVIDERS_ENABLED=false`).

| Rota (já existente) | O que muda | Recusas novas (`reason`) |
|---|---|---|
| `POST /platform/billing/statements/close` (`platform:billing:manage`) e o job `subscription.close-statements` | **Com o canal LIGADO** (env + cofre + provedor `enabled`, o mesmo predicado do `/charge`), o fechamento põe a cobrança na fila na MESMA transação: uma `charge_create` `PENDING` com o total recém-gravado, o vencimento do demonstrativo e o método do perfil de cobrança (sem método → `pix`). Fechar com o canal ligado É cobrar, e o job fecha sem ator. Com o canal desligado, nada é enfileirado (Q1 (a)): a conta antiga sai pelo `/charge`. Refechar um `reopened` tira a `charge_create` do fechamento desfeito do conjunto vivo (`PENDING`, ou `SENT` com a cobrança terminal → `SKIPPED` `statement_reopened`, mantendo o `externalId`) e enfileira a nova com `seq + 1`. Total zero (`paid`), `already_closed` e `skipped` não enfileiram. | `409` `charge_in_flight` (a `charge_create` está em voo) · `422` `outbox_needs_review` (há linha em conferência) · `422` `charge_already_exists` (`SENT` com cobrança que não é terminal) |
| `POST /platform/billing/statements/:statementId/reopen` | A cobrança passa a ser lida pela TABELA de cobranças (e não só pelo espelho do demonstrativo): `pending`/`confirmed` na tabela, ou `charge_create` `SENT` cuja cobrança não é terminal → recusa. A `charge_create` `PENDING` vira `SKIPPED` `statement_reopened` na transação do reopen. | `409` `charge_in_flight` · `422` `statement_charge_pending` (agora também pela tabela) |
| `POST /platform/billing/statements/:statementId/payments` (baixa manual) | A baixa que QUITA tira a conta do "a cobrar" na mesma transação: `charge_create` `PENDING` → `SKIPPED` `statement_paid`; `SENT` com cobrança `pending` → um `charge_cancel` (o despacho cancela no provedor). A baixa PARCIAL não mexe na cobrança (Q4 (a)). | — |
| `POST /platform/billing/statements/:statementId/cancel` | O mesmo efeito, com `statement_cancelled`. | — |
| `GET /billing/subscription` (cliente) | `payment` traz `payUrl`, `pixCopyPaste` e `boletoUrl`/`boletoLine` da cobrança `pending` do fechamento VIGENTE (a `charge_create` `SENT` dela nasceu depois da última reabertura, com o total atual) e sem `charge_cancel` vivo; senão, os nulos de antes. Com pagamento parcial e essa cobrança vigente, `payment.notice = "full_amount_charge_open"` (um código, sem valor). Nenhuma chave de dinheiro. | — |

`POST /api/v1/billing/subscription/additional-service-requests` exige `billing:read` e `tenant_settings:update` em sessão de cliente. A organização vem da sessão. A rota recusa atores de plataforma e substituição da organização por parâmetro. Recebe `{code, client_action_id}`. Responde 201 com `{data:{id,code,label,unitPrice,createdAt}}`, mantendo no pedido o preço do catálogo em vigor no ato. O replay devolve a mesma tarefa com 200. Usar a mesma chave para outro serviço retorna 409. Uma solicitação nova de serviço indisponível retorna 404. Uma falha de persistência retorna 500 com o código `INTERNAL_SERVER_ERROR` e o motivo `unknown_error`.

- **O despacho e o registro.** O claim manda à conferência (`NEEDS_REVIEW`, 0 rede) a `charge_create` `PENDING` parada há
  mais de 7 dias (`lastError = stale_on_reenable`; a reaberta pelo operador conta da decisão dele) e a de conta `closed` com
  pagamento parcial (`statement_partially_paid`); o que já não está em aberto é pulado antes. O registro da cobrança trava o
  demonstrativo e o relê: se ele deixou de ser o fechamento vigente (pago, cancelado, reaberto ou com outro total) e a
  cobrança está `pending`, nasce um `charge_cancel`; se o provedor já pagou antes do registro, a cobrança nasce `confirmed`.
- **A tabela de cobranças acompanha o provedor** na mesma transação do efeito no demonstrativo: pago → `confirmed`;
  estorno → `refunded`/`partially_refunded`; chargeback → `charged_back`; disputa → `chargeback_disputed`; disputa ganha →
  `confirmed`. O `poll-pending` reconsulta a cobrança `pending` da TABELA (não do espelho), e o índice de ids
  (`billing_statement_refs.created_at`) passa a datar a cobrança VIGENTE (a nova cobrança renova a data).
- **Recobrança depois de estorno total:** a cobrança velha `refunded` cujo pagamento foi todo estornado deixa de bloquear a
  criação da nova no despacho.
- **Cobrança em estado desconhecido na tabela (`needs_review`):** a baixa que quita, o `cancel()` e o `charge/cancel` pedem o
  cancelamento; o despacho lista primeiro e manda à conferência (`charge_state_unknown`, `charge_already_paid`) quando a lista
  não prova que a cobrança está aberta; o reopen e o refechamento continuam recusando. (Conserto da J-579: a regra de cada estado
  da cobrança vive numa tabela-verdade única, `charges/charge-rules.ts`.)

**A nota da baixa manual, a reemissão, a varredura, o estorno manual com nota, o `/invoice` e o backlog — `subscription_billing_channel@2026-11-17.b-ass-08c2`.**
Fontes: `statements/statement.service.ts`, `statements/statement-settlement.service.ts`, `statements/statements.platform.routes.ts`,
`statements/statement.prisma-runtime.ts`, `invoices/invoice-intent-rules.ts`, `outbox/invoice.dispatch.ts`, `outbox/outbox.dispatcher.ts`,
`outbox/channel.jobs.ts`, `outbox/invoice-sweep.ts`. **Tudo continua DESLIGADO por padrão** (`BILLING_PROVIDERS_ENABLED=false`): com o
canal desligado, as intenções de nota nascem `PENDING` com `skipReason = provider_disabled` e nada sai. **Nenhuma rota fala com o
provedor**; quem emite e cancela a nota é o despacho. Erro = `{ error: { reason } }`.

| Método | Caminho | Permissão | Corpo / consulta | Sucesso | Recusas (`reason`) |
|---|---|---|---|---|---|
| POST | `/platform/billing/statements/:statementId/invoice` | `platform:billing:settle` | `{ tenantId }` | `200` `{ data: { statementId, seq, providerDisabled } }`: nasce uma `invoice_issue` `PENDING` com o `seq` seguinte (a reemissão depois de uma nota rejeitada, ou a nota que a automática não criou), com a trilha `subscription_statement.invoice_requested` na mesma transação | `400` `tenant_id_required` · `404` `statement_not_found` (inclusive id de outra organização) · `409` `statement_busy` · `422` `statement_not_paid` (não pago, ou total zero), `invoice_already_live` (já há nota viva), `invoice_issue_pending` (há pedido de nota em voo ou em conferência; a saída é o `/resolve` da linha) |
| GET | `/platform/billing/invoices/backlog?tenantId=` | `platform:billing:read` | — | `200` `{ data: [ { statementId, period, status, category, invoiceStatus, lastLineStatus, lastLineError, totalAmount } ] }`, ordenado pela categoria e, dentro dela, pelo período. Categorias, a primeira que casar: `live_on_unpaid` (nota viva num demonstrativo que não está pago: o estorno de só uma parte, ou a recusa do cancelamento), `before_cutoff` (pago antes do corte, sem pedido de nota da época: para o contador decidir), `awaiting_provider` (pedido da época esperando o provedor ser ligado), `needs_review` (pedido da época em conferência ou falho, ou nota da época rejeitada ou cancelada sobre o pago: a reemissão é pelo `/invoice`), `no_intent` (pago desde o corte, sem pedido da época: a varredura o cria quando a nota for ligada). O que não casa (pedido em voo, nota autorizada sobre pago) não aparece. Nunca o id da nota no provedor, a referência externa, URL de documento nem a organização | `400` `tenant_id_required` |

- **A baixa manual que quita** (`POST …/statements/:statementId/payments`) grava, na mesma transação, uma `invoice_issue` com o
  `seq` seguinte (uma linha viva por época de pagamento) e o índice da organização, depois da marcação imediata da cobrança.
- **O estorno manual** (`POST …/statements/:statementId/payments/:paymentId/reverse`) aceita `confirmInvoiceCancel` (booleano;
  outro tipo → `400` `invalid_confirmation`). Estorno que devolve TODO o pago com nota viva: sem a confirmação → `422`
  `invoice_cancel_confirmation_required` e nada é gravado; com ela → a `invoice_cancel` na mesma transação. Estorno de só uma
  parte não cancela a nota (vira alerta no backlog, `live_on_unpaid`). A resposta passa a trazer `data.invoice`:
  `cancel_requested`, `cancel_in_progress`, `kept_partial_reversal` ou `none`.
- **Medição no fechamento mensal.** O fechamento confere a medição do mês na transação que grava o demonstrativo. Se a trava do período estiver ocupada ou se a medição mudar entre a leitura e a gravação, o fechamento responde `409 statement_busy` e a transação não grava o demonstrativo. Uma nova tentativa lê a medição atualizada.

- **O fechamento e os outros movimentos do demonstrativo** (`POST …/statements/close`, `…/reopen`, `…/payments`, `…/reverse`,
  `…/cancel`, `…/invoice`): **a falha de banco do movimento (a transação expirou ou a trava não veio) sai como `409`
  `statement_busy`, repetível**, e não mais como `400` `invalid_request`; o pool esgotado ao abrir a transação continua
  indisponibilidade. Nada é gravado pela metade: a transação desfaz.
- **A varredura de recuperação** roda no despacho, antes do claim, só com provedor de nota ligado: os demonstrativos pagos desde
  o corte do dono (`2026-11-11T09:43:45Z`) sem pedido de nota da época ganham um, sob a trava do demonstrativo. Se a varredura
  falhar numa organização, as emissões não órfãs da rodada são adiadas (`lastError = invoice_sweep_failed`), sem gastar
  tentativa.
- **A emissão no despacho:** o erro de validação do provedor (dado fiscal incompleto, validação) deixa a nota `rejected` com o
  CÓDIGO (nunca o texto do provedor) e a linha em `NEEDS_REVIEW`; a retentativa de uma nota já começada reconsulta pela
  referência antes de reenviar; a posse da linha é conferida logo antes do envio (`billing_outbox.lease_lost`, sem envio, se
  outro despacho a reclamou). O poll da nota pendente e o da que espera cancelamento leem as notas vivas por organização.

**Fechamento do canal, pronto e desligado — `subscription_billing_channel@2026-11-19.b-ass-08c3`.** Fontes:
`vault/vault.platform.routes.ts`, `providers/provider-config.service.ts`, `statements/statements.platform.routes.ts` e
`outbox/**`. O padrão continua desligado: `BILLING_PROVIDERS_ENABLED=false`; nenhuma rota abaixo liga o canal por seed,
migração ou job. As quatro rotas de provedor atuam em tabelas globais e exigem
`platform:billing-providers:manage`.

| Método | Caminho | Corpo | Sucesso | Recusas (`reason`) |
|---|---|---|---|---|
| POST | `/platform/billing/providers/:provider/test-connection` | — | `200 { data: { provider, environment, ok, code?, at } }` | `404 provider_not_found` · `422 channel_disabled`, `provider_adapter_unavailable` |
| POST | `/platform/billing/providers/:provider/register-webhook` | — | `200 { data: { provider, environment, registeredAt, alreadyRegistered? } }`; nunca URL, id externo ou segredo | `404 provider_not_found` · `422 channel_disabled`, `provider_adapter_unavailable`, `webhook_public_url_missing`, `webhook_secret_required`, `webhook_registration_manual` |
| POST | `/platform/billing/providers/:provider/enable` | `{ confirm: "<provider>:<environment>" }` | `200 { data: { provider, environment, enabledAt, enabledBy } }` | `404 provider_not_found` · `409 another_provider_enabled_for_kind` · `422 channel_disabled`, `provider_adapter_unavailable`, `confirm_mismatch`, `enable_preconditions_failed` com `details.failed[]` |
| POST | `/platform/billing/providers/:provider/disable` | — | `200 { data: { provider, environment, disabledAt } }` (o mesmo molde do `enable`, que devolve `enabledAt`); idempotente: desligar quem já está desligado responde 200 sem trilha nova | `404 provider_not_found` |
| POST | `/platform/billing/outbox/:id/confirm-cancelled` | `{ tenantId, chargeId, reason }` | `200 { data: <linha da fila> }`; sem rede, registra a conferência do operador | `400 tenant_id_required`, `invalid_charge_id`, `reason_too_short` · `404 outbox_not_found` · `409 statement_busy` · `422 cancel_confirmation_not_allowed`, `confirm_mismatch` |

**`R-PLAT-TENANT-CORPO`.** Uma rota que lê `tenantId` do corpo só pode fazê-lo depois de
`requirePlatformPermission(...)` como primeiro middleware. A autorização vem exclusivamente do ator autenticado de
plataforma; o `tenantId` é apenas a chave do GUC/RLS da organização-alvo e nunca concede acesso. Toda leitura e escrita
ocorre sob `withTenantRls*`; id de outra organização responde 404, a rota nunca descobre o tenant pela linha, a resposta
não devolve `tenantId` e a trilha fica na organização-alvo sem repetir o tenant na metadata. Rotas da organização usam as
claims e recusam override; as quatro rotas globais do provedor não recebem `tenantId`.

**Mudanças sem rota nova.** A falha de uma órfã fica isolada e nunca cria cobrança; a emissão nunca tentada pode ser
retargeteada ao provedor fiscal ligado; a trilha do despacho passa a ser persistida; o `cancel-unknown` relê a cobrança
antes do DELETE; o fechamento concorrente devolve um `closed` e os demais `alreadyClosed` sem expirar; e o estorno do
pagamento que gerou crédito já aplicado recompõe o total do demonstrativo-alvo.

**Estorno do provedor e a nota: Q1 (b), decisão do dono.** O estorno do provedor segue a regra do estorno manual: *"a
nota fica, com aviso para o contador, até todo o dinheiro ser devolvido"* (resposta do dono de 19/11, registrada em
`C-08C3-Q1-PADRAO-SEM-RESPOSTA`, `controle/decisoes.md`). O texto anterior desta seção dizia Q1(a), a regra do disparo,
que a resposta do dono substituiu. Na prática:

- a intenção `invoice_cancel` só nasce quando o estorno zera o pago do demonstrativo (`paidCents === 0`, `[EP-PARCIAL]`);
- enquanto sobra dinheiro pago (um pagamento manual, por exemplo), a nota fica como está e a trilha
  `subscription_statement.invoice_kept_partial_reversal` avisa o contador. A metadata é fechada: `statementId`,
  `kind` = `invoice_kept`, `code` (`partial_reversal` no estorno; `paid_after_cancel_intent` no cancelamento já na fila),
  `count` = o pago restante, em centavos, e `reason` = `q1_b_dono`;
- o cancelamento que já está na fila relê o demonstrativo sob a trava antes de chamar o provedor fiscal. Se ainda há
  dinheiro pago, a linha encerra `SKIPPED` `statement_paid`, sem chamada fiscal.

### 3.4 Navegação

Fonte: `src/modules/navigation/navigation.routes.ts` (montado em `/api/v1/navigation`).

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/navigation/menu` | Autenticado (deriva do ator) | Menu/rotas visíveis e `metadata.allowedScreenIds`, calculados com as permissões efetivas do ator. |
| GET | `/me/phone` | Sessão própria | `200 { data: { phone } }` ou `200 { data: {} }` se o perfil não tem telefone. `Cache-Control: no-store` no sucesso e 401 sem sessão. |

> **Ações do menu ⋮ do veículo (M10-01c):** `src/modules/navigation/row-actions.registry.ts` é o registro declarativo da
> tabela única "ação × perfil × estado" daquele menu. `YARD_VEHICLE_ROW_ACTIONS` lista cada ação (canal `web` ou `portal`;
> permissão do catálogo; estados `"any"` ou subconjunto de `IMPOUND_STATUSES`; rota relativa a `/api/v1` ou a
> `/portal/v1/authority`; dono de bloco quando ainda não há rota) e `resolveRowActions(channel, permissions, status)`
> filtra por permissão × estado. Não cria rota: as telas do M10-05 consomem o registro, e a recusa real de cada ação
> continua sendo a rota do servidor listada acima.

### 3.5 Ordens de Serviço (OS)

Fontes: `work-orders/work-order.routes.ts` (+ `work-order-financials/`, `work-order-comments/`,
`work-order-audit-logs/`, `work-order-timeseries/`). Sub-recursos em routers próprios para não
colidir com o router base.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/work-orders` | `work_orders:read` | Lista OS. **B-SAN3-26:** cada item traz `checkinMode` (`plate` · `exempt` · `reference_missing`, calculado pelo servidor) e `checkinPlateTail` (os 2 caracteres finais da placa do veículo atendido, ou `null`). Nunca a placa inteira nem `serviceDetails` (a senha do residencial fica só no detalhe). **B-SAN3-15b:** cada item traz `serviceKind` (`tow` · `provider` · `unknown`), o tipo de atendimento de campo decidido pelo servidor a partir do tipo do serviço no catálogo (`reboque` → `tow`; `socorro`, `residencial` e `outro` → `provider`; sem catálogo, catálogo sem tipo, tipo fora da lista ou catálogo que não resolve na organização do ator → `unknown`, fail-closed). Contrato `work_order_service_kind@2026-11.b-san3-15b`. **Vistoria na lista (aditivo):** cada item traz sempre `checklistId`: o id do modelo da vistoria principal **quando quem pede tem vistoria que termina no app**, senão `null` (o app instalado trava o "Concluir OS" enquanto há id e não há coleta concluída no aparelho). O id sai só se a pessoa tem `mobile:tow:access`, `screen:mobile.towInspection` e `checklist_runs:read`/`update`/`complete`, **e** a OS tem (a) coleta `in_progress` (fase `collection`, `generic` ou sem fase) do modelo vinculado, ou (b) sendo `serviceKind = tow`, entrega `in_progress`, seja de quem for a coleta. OS não despachada, modelo arquivado sem vistoria viva e vistorias já concluídas (no app, na web ou em outro aparelho) saem `null`. `null` aqui **não** quer dizer "sem modelo vinculado": o vínculo é lido no detalhe. `checklistSnapshot` e o conjunto `checklists[]` continuam só no detalhe. **B-GUI-D1:** cada item traz também, sempre presentes (valor ou `null`), `destinationAddress`, `destinationLatitude` e `destinationLongitude` (o destino da OS) e `attendedVehicle` (`{ plateMasked, model, color }` ou `null`, quando nenhum dos três existe). `attendedVehicle` sai de `serviceDetails` por lista FECHADA de 3 chaves (`plate`, `vehicle`, `color`); o resto de `serviceDetails` continua só no detalhe. `plateMasked` é a referência do check-in sem os 2 caracteres finais (`ABC1D**`, 7 caracteres, sem hífen) e existe se e só se `checkinMode = "plate"`; o fim fica só em `checkinPlateTail`. `model`/`color` só passam se forem texto e não trouxerem uma placa (a regra do check-in) nem a placa desta OS (comparação sem separadores); senão vêm `null`. Contrato `work_order_list_destination_vehicle@2026-11.b-gui-d1`. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): a lista usa o predicado de LEITURA (`actorReadsAssignedOnly`); quem acumula um papel que alarga a leitura (administrador, gestor, operador ou operação de campo) com o de campo vê a organização inteira; quem acumula suporte, estoque, financeiro, visualizador ou auditor (`nao_alarga`) vê só as OS dele (`D-DONO-1811-71-MESMA-REGRA`, `D-DONO-1811-71-VISAO-SO-COM-PERMISSAO`). |
| POST | `/work-orders` | `work_orders:create` | Cria OS. `requestSource` opcional aceita `whatsapp`, `telefone`, `presencial`, `portal_autoridade` ou `outro`; `requesterPhone` é obrigatório para `whatsapp` e `telefone`, e `requestSourceDescription` para `outro`. São campos distintos de `customerPhone` e retornam na resposta; WhatsApp é informado manualmente. Remoção exige proprietário (nome ou cliente vinculado), placa, modelo e cor, inclusive sem origem; serviço sem veículo continua aceito. |
| GET | `/work-orders/:workOrderId` | `work_orders:read` | Detalhe da OS. **B-SAN3-15b:** traz `serviceKind` pela mesma regra da lista. As outras respostas de OS (criação, mudança de situação, atribuição, o `server_state` do lote do app) **não** levam a chave. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): OS que não é dele → o 404 do inexistente (`WORK_ORDER_NOT_FOUND:not_found`). |
| PATCH | `/work-orders/:workOrderId` | `work_orders:update` | Atualiza OS. **B-O6R-07a (Ω6R-SEC-002):** ator que só alcança a OS por papel de CAMPO muta apenas a OS **atribuída a ele** (`assigned_operator_id` = perfil de operador do ator); OS de outro ou sem atribuição → **403 `not_assigned_to_actor`** — nunca 404, que segue reservado a cross-tenant. Papéis de gestão/despacho seguem tenant-wide. Cumpre `RBAC_MATRIX.md:45` (`field_technician = execute/update-assigned`), que o 200 anterior contrariava. **B-SAN3-26:** quem não é SÓ base (tem `field_technician`/`technician`, ou papel fora das duas listas do check-in) não muda a placa do veículo atendido: corpo cujo `service_details` resulta numa placa normalizada diferente da atual (trocar, omitir, `plate: null`, `plate: ""`, ou pôr placa onde não havia) → **403 `checkin_reference_not_editable`**. Mudança só de forma (`"abc-1d23"` no lugar de `"ABC1D23"`) passa. |
| PATCH | `/work-orders/:workOrderId/status` | `work_orders:status` | Transição de status. **Mesmo guard de escopo por objeto do `PATCH /work-orders/:id`** (403 `not_assigned_to_actor`). **B-SAN3-14:** `completed` com vistoria de ENTREGA em andamento (fase `delivery`, situação `in_progress`) → **422 `WORK_ORDER_UNPROCESSABLE` / `delivery_checklist_pending`**, "Conclua a vistoria de entrega antes de concluir a OS."; falha da leitura das vistorias também recusa (fail-closed). A entrega concluída, concluída com divergência (`pending_acknowledgement`) ou cancelada não segura; a OS sem vistoria de entrega conclui como antes. **B-SAN3-26 (item 53) — o destino `on_site` ("No local") exige o veredito de check-in** (§3.5.2). |
| PATCH | `/work-orders/:workOrderId/checklists` | `field_dispatch:create` | Ajusta o **conjunto de vistorias** da OS antes do envio ao técnico (§3.5.1). |
| PATCH | `/work-orders/:workOrderId/yard` | `work_orders:update` | Completa ou troca o pátio responsável (§3.5.0). |
| PATCH | `/work-orders/:workOrderId/mileage` | `work_orders:mileage_correct` | Correção de quilometragem. |
| POST | `/work-orders/:workOrderId/cancel` | `work_orders:cancel` | Cancela OS (integridade atômica/terminal-guard). |
| POST | `/work-orders/:workOrderId/duplicate` | `work_orders:create` | Duplica OS. |
| POST | `/work-orders/:workOrderId/assign` | `work_orders:assign` | Atribui técnico/equipe. |
| GET | `/work-orders/:workOrderId/timeline` | `work_orders:read` | Linha do tempo da OS. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): OS que não é dele → `404 WORK_ORDER_NOT_FOUND:not_found`, o do inexistente. |
| GET/POST | `/work-orders/:workOrderId/attachments` | `work_orders:read` / (`create`\|`update`) | Anexos da OS (+ download `/:attachmentId/download`, DELETE `/:attachmentId` → `work_orders:update`). **B-O6R-07c-a:** o POST e o DELETE (escrita) seguem o escopo por objeto do `PATCH /work-orders/:id` — ator só de campo escreve apenas na OS **atribuída a ele**; OS de outro ou sem atribuição → **403 `not_assigned_to_actor`**, verificado **antes** do multipart (o servidor não lê o upload de quem não pode gravar); 404 segue do cross-tenant. Listar e baixar: **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura") — OS que não é dele → `404 WORK_ORDER_NOT_FOUND:work_order_not_found`, o do inexistente. |
| GET | `/work-orders/:workOrderId/evidences` | `work_orders:read` | Lista a evidência do app registrada na OS (§3.5.3). **B-EVIDENCIA-INDICE:** SEM permissão nova — reusa a que já governa a lista e o download de anexo de OS. Escopo por objeto pela porta `getForRead` (marcador `B-WO-LEITURA:evidencia-lista`): o técnico de campo só lê a OS dele, e a OS alheia, a de outra organização e a inexistente respondem o MESMO `404 WORK_ORDER_NOT_FOUND / work_order_not_found`. Corpo `200 { data: { items: [...] } }` em allowlist positiva (§3.5.3); sem paginação, igual ao anexo. |
| GET | `/work-orders/:workOrderId/evidences/:evidenceId/download` | `work_orders:read` | Baixa o binário da evidência (§3.5.3). **B-EVIDENCIA-INDICE:** SEM permissão nova; mesma porta `getForRead` (marcador `B-WO-LEITURA:evidencia-download`). Egresso por stream no servidor (`sendVerifiedFile`), SEM URL assinada: o tipo é re-derivado dos BYTES no ato do download e o arquivo sai sempre como `attachment` + `nosniff`. A chave guardada é conferida contra a organização DA LINHA antes de qualquer leitura (`assertStorageKeyWithinTenant`). Códigos: `404 WORK_ORDER_EVIDENCE_NOT_FOUND / evidence_not_found` (evidência inexistente, de outra OS ou de outra organização) · `404 WORK_ORDER_EVIDENCE_NOT_FOUND / evidence_file_not_found` (observação, que não tem arquivo, OU chave fora da organização da linha — resposta idêntica nos dois casos, para não revelar que o objeto existe em outro lugar) · `409 WORK_ORDER_EVIDENCE_NOT_READY / evidence_file_not_ready` (`awaiting_file`) · `503 WORK_ORDER_EVIDENCE_STORAGE_UNAVAILABLE / evidence_storage_unavailable` (mensagem fixa). |
| POST | `/work-orders/:workOrderId/geocode` · `/geocode-destination` | `work_orders:update` | Geocodifica origem/destino com Amazon Location quando habilitada; aceita somente resultado do Brasil com score mínimo, limita chamadas por organização (teto por pátio ativo) e globalmente, persiste fonte `amazon-location` e não grava em erro, ausência de resultado ou limite atingido. Em erro ou limite responde 502 `geocoder_unavailable`; desabilitada ou sem correspondência responde 200 `geocoded:false`. **B-O6R-07c-a:** mesmo escopo por objeto (403 `not_assigned_to_actor` para ator só de campo em OS que não é dele), **antes** do 409 `already_geocoded` e do 422 de endereço. |
| GET | `/work-orders/:workOrderId/map-start-points` | `work_orders:read` | Pontos de partida para o mapa. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): OS que não é dele → `404 WORK_ORDER_NOT_FOUND:not_found`. |
| GET | `/work-orders/:workOrderId/route` | `work_orders:read` | `operations_map_routes@2026-12.b-mapa-aws`: rota escolhida, com `mode`, distância, geometria limitada, ETA apenas em `road` e pedágio quando fornecido. OS ausente ou fora do escopo → 404 uniforme; sem destino → 422 `destination_unavailable`; serviço/teto/erro externo → fallback `straight-line` com `reason`, sem erro bruto. |
| GET/POST/PATCH/DELETE | `/work-orders/:workOrderId/financial-items` (+ `/:itemId`) | `work_order_financials:read`/`create`/`update` | Itens financeiros da OS. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura") na leitura: OS que não é dele → `404 WORK_ORDER_NOT_FOUND:work_order_not_found`. |
| POST | `/work-orders/:workOrderId/invoice` | `financial_titles:create` (módulo `finance`) | Fatura a OS (gera título financeiro). **B-SAN3-25 (item 50):** a aba Financeiro da OS fatura por esta rota. **Corpo:** `{}` (vencimento padrão do servidor, hoje + 30 dias UTC) ou `{ "due_date": "AAAA-MM-DD" }`. **201:** `{ data: <título, sem tenant_id>, invoicedTotal, currency, invoicedItemCount }`; `data.parentTitleId` preenchido = título **complementar** (só os itens novos), `null` = original. **Desfechos:** 404 `work_order_not_found` (inclusive de outra organização); 409 `already_invoiced` (nada novo a faturar, também no reenvio) e `invoice_items_changed` (nada foi faturado); 422 `work_order_cancelled`, `nothing_to_invoice`, `period_closed`, `amount_overflow`; 400 `invalid_due_date` e `invalid_currency`; 403 do RBAC (`permission_required`, `role_required`) e do módulo (`module_not_enabled`); 503 `invoice_transient_conflict` e `tenant_modules_unavailable` (nada persistiu; repetir é seguro). |
| GET/POST/PATCH/DELETE | `/work-orders/:workOrderId/comments` (+ `/:commentId`, `/:commentId/tags/:tagId`) | `work_orders:read` / `work_orders:comment` | Comentários da OS e marcação por tag. **B-O6R-07c-a:** as cinco escritas (comentar, editar, apagar, marcar e desmarcar tag) seguem o escopo por objeto do `PATCH /work-orders/:id` — 403 `not_assigned_to_actor` para ator só de campo em OS que não é dele, **antes** do parse e da busca do comentário; dentro da OS que lhe cabe, a moderação (autor OU `work_orders:update`, D-Ω3F-5-COMMENT) segue igual. 404 do cross-tenant inalterado. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura") na leitura: OS que não é dele → `404 WORK_ORDER_COMMENT_NOT_FOUND:not_found`, o do inexistente. |
| GET | `/work-orders/:workOrderId/audit-logs` | `work_orders:read` | Auditoria filtrada pela OS. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): OS que não é dele → `404 WORK_ORDER_NOT_FOUND:not_found`. |
| GET | `/approvals/pending` · `/approvals/:approvalId` | `work_orders:read` | Aprovações pendentes / detalhe (alçadas). **Item 67 (`B-APROVACOES-DURAVEIS`):** as aprovações são gravadas no banco, isoladas por organização, e sobrevivem ao reinício; o `id` continua texto opaco. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): a aprovação é do técnico quando a OS dela é legível por ele (`D-WO-LEITURA-APROVACAO-PELA-OS`); a lista filtra no servidor (`?workOrderId=<alheia>` → 200 `[]`), e o detalhe de outra → `404 APPROVAL_NOT_FOUND:not_found`; sem a dependência de escopo na composição, 503 `APPROVAL_SCOPE_UNAVAILABLE`. |
| POST | `/approvals/:approvalId/approve` · `/reject` | **`work_orders:approve`** | Decide (aprova/rejeita) a alçada. **B-O6R-07a (Ω6R-SEC-002, P0):** a chave é DEDICADA — até este bloco as duas rotas exigiam `work_orders:update`, a mesma guarda do `PATCH /work-orders/:id`, que `technician` e `field_technician` têm. Quem NÃO decide recebe **403** (papéis de campo, `operator`, `auditor`, `support`; `finance`/`inventory` aguardam política de valor — `P-O6R-B07-APPROVAL-BY-POLICY`). **SoD:** o próprio solicitante decidindo → **403 `self_decision`** (rastro `approval.self_decision_denied`, `outcome: denied`). Preservados: `404` cross-tenant e `409 APPROVAL_ALREADY_DECIDED`. Ler não decide — `GET /approvals/*` seguem em `work_orders:read`. |
| GET | `/operations/work-orders-timeseries` | `work_orders:read` | Série temporal de OS por dia (zero-fill, fuso America/Sao_Paulo), só das OS que a lista mostra a quem pede. |

**Escopo de leitura do técnico de campo (B-WO-LEITURA-TECNICO, item 71 do portão; contrato `wo_read_scope@2026-11.b-wo-leitura`).** Vale para o ator que alcança a OS por papel de campo (`technician`, `field_technician`) sem nenhum papel que alargue a leitura (`actorReadsAssignedOnly`). A regra vale igual nas 18 leituras para quem acumula o papel de campo com suporte, estoque, financeiro, visualizador ou auditor: ele lê só as OS e os despachos dele (decisões do dono de 18/11, 'Mesma regra' e 'visão só com permissão', `D-DONO-1811-71-MESMA-REGRA` e `D-DONO-1811-71-VISAO-SO-COM-PERMISSAO`). A organização inteira só quando ele também tem um papel que alarga a leitura: administrador, gestor, operador, operação de campo ou a "Visão da organização" (`organization_view`, concedida por `PUT /users/:userId/organization-view`, `B-USERS-CONCESSAO-PAINEL`; alarga só a leitura, nunca a escrita). Para o despachante + técnico (`field_dispatcher` + `field_technician`/`technician`), as 4 leituras de vistoria (R10a, R10b, R11 e R12) ficam só nas OS dele (`B-USERS-CONCESSAO-PAINEL`, que fecha `P-WO-LEITURA-DESPACHANTE-VISTORIA`): o despachante sozinho não tem `checklist_runs:read`, e somado ao técnico não alarga a vistoria; com a "Visão da organização", a vistoria também vale na organização inteira. As outras 14 leituras seguem na organização inteira para essa união (o console do despachante). O módulo próprio de cada papel segue como é (a Auditoria, `GET /audit-events`, para auditor e suporte). Sozinhos, suporte, estoque, financeiro, visualizador e auditor seguem lendo o que leem hoje. **Ressalva fora das 18 leituras (`P-RBAC-TECNICO-LEITURAS-FORA-DE-OS`):** a série por dia (`GET /operations/work-orders-timeseries`) contava a organização inteira para o técnico; desde a fatia de números do `B-SEG-OS-PATIO` ela conta só as OS que a lista mostra a quem pede. Para o ator escopado:

- leitura por objeto de OS, vistoria, despacho ou aprovação que não é dele → **o mesmo status, `code` e `reason` que a rota dá a um id inexistente**;
- lista → filtrada no servidor (com o filtro de uma OS alheia, o mesmo 200 vazio do id inexistente);
- painel → só as OS dele;
- falha ao resolver o perfil dele → `503 WORK_ORDER_SCOPE_UNAVAILABLE:scope_resolution_failed`, igual para a OS alheia e para a inexistente.

"Dele" é o casamento duplo do 07a e da lista do B-SAN3-13: `assigned_operator_id` = o user id do ator ou o perfil de campo dele. O ex-técnico (a OS foi para outro) perde a leitura (`D-WO-LEITURA-EX-TECNICO`). Os papéis que alargam a leitura e a outra organização não mudam. A escrita continua **403 `not_assigned_to_actor`** (`D-WO-LEITURA-404-ESCRITA-403`; o oráculo 403×404 da escrita fica registrado em `C-WO-LEITURA-404-ESCRITA-403` e `P-WO-ORACULO-403-404-ESCRITA`).

**Leitura da OS por pátio (B-SEG-OS-PATIO; contrato `wo_read_yard_scope@2026-12.b-seg-os-patio`).** Quem não vê a empresa inteira lê só as OS dos pátios gravados para ele (a filial vale pelos pátios dela) e as atribuídas a ele. O pátio da OS é o pátio padrão da unidade do órgão ligada a ela; OS sem pátio só aparece para a empresa inteira e para o técnico dela. Vale na lista (`total`, busca e as duas paginações), no detalhe e no que se abre dele, nos despachos, no tempo real (`/operations/field-events/stream`) e nos números: painel (`/dashboard/summary`, menos as contagens de cadastro), série por dia, desempenho dos técnicos e aprovações com OS (lista, detalhe e decisão; a aprovação sem OS não muda); fora do alcance, a resposta é a do id inexistente. O aviso já gravado de uma OS fora do alcance continua no sino, sem os dados dela. **Escrita (F3):** editar, mudar a situação, cancelar, duplicar, atribuir, ajustar vistorias, quilometragem, geocodificar, anexos, comentários e etiquetas, criar, mudar e reatribuir despacho, e as ações do app sobre a OS (atribuir, situação, quilometragem, evidência e material) respondem, fora do alcance, o mesmo 404 da inexistente, antes de olhar o corpo ou gravar. O papel de campo segue no `403 not_assigned_to_actor`. **Vistoria da OS:** a lista por OS (`GET /mobile/checklist-runs?workOrderId=`) vem vazia fora do alcance, como a da inexistente; abrir a comparação, baixar o anexo, escrever, concluir, reabrir e criar respondem o 404 da inexistente. A vistoria de custódia e a avulsa não mudam. Alcance que não pôde ser lido → `503 WORK_ORDER_SCOPE_UNAVAILABLE` (`scope_resolver_unavailable` · `scope_resolution_failed`). Não mudam: o técnico de campo (parágrafo acima), a empresa inteira e o administrador da organização, com a empresa inteira ou sem acesso gravado (a filial antiga do cadastro não conta como acesso gravado). Nenhuma rota, permissão ou parâmetro novo: o pedido não escolhe pátio.

**Lista fechada do que a aba Financeiro da OS traduz no faturamento (B-SAN3-25).** A tela lê a recusa pela chave
(status, motivo) e mostra a frase abaixo; par fora da lista, rede, 5xx sem motivo e 401 sem motivo recebem a frase genérica
"Não foi possível confirmar o faturamento. Confira a lista abaixo antes de tentar de novo.", que não afirma que nada foi
faturado, e a lista é relida. A lista é `INVOICE_UI_REASONS` em `frontend/src/modules/work-orders/work-order-invoice.model.ts`;
o teste `tests/b-san3-25-motivos-do-faturamento.test.ts` (E2) confere que ela e este parágrafo têm os mesmos pares, e o E1
confere que todo par alcançável pelo faturamento está nela ou na lista do que fica fora, com o porquê.

- `409 already_invoiced` — "Esta OS já foi faturada e não há item novo para faturar." (relê a lista)
- `422 nothing_to_invoice` — "Não há item a faturar nesta OS." (relê a lista)
- `422 work_order_cancelled` — "Esta OS está cancelada e não pode ser faturada." (relê a lista)
- `422 period_closed` — "O mês atual está fechado no Financeiro. O faturamento volta depois da reabertura do período."
- `409 invoice_items_changed` — "Os itens mudaram enquanto você faturava, e nada foi faturado. Confira a lista e tente de novo." (relê a lista)
- `503 invoice_transient_conflict` — "Não deu para faturar agora, e nada foi faturado. Tente de novo." (o diálogo fica aberto e repete o mesmo corpo)
- `503 tenant_modules_unavailable` — "Não deu para faturar agora, e nada foi faturado. Tente de novo." (o diálogo fica aberto e repete o mesmo corpo)
- `400 invalid_due_date` — "Informe uma data de vencimento válida." (o diálogo fica aberto)
- `400 invalid_currency` — "Esta OS tem itens em moeda diferente do real, e o faturamento só aceita real."
- `422 amount_overflow` — "O valor desta OS passa do limite aceito para um título."
- `404 work_order_not_found` — "Esta OS não foi encontrada. Ela pode ter sido removida."
- `403 permission_required` — "Seu perfil não permite faturar."
- `403 role_required` — "Seu perfil não permite faturar."
- `403 module_not_enabled` — "O Financeiro não está habilitado nesta organização."
- `403 area_needs_whole_company` — "Esta área é de quem vê a empresa inteira, e nada foi faturado. Fale com o administrador." (trava por área, antes do router: quem é de um pátio, de uma filial ou sem pátio)
- `503 access_scope_unavailable` — "Não conseguimos conferir o seu acesso agora, e nada foi faturado. Tente de novo em instantes." (trava por área, falha ao ler o alcance; o diálogo fica aberto e repete o mesmo corpo)
- `401 session_inactive` — "Sua sessão terminou, e nada foi faturado. Entre de novo para faturar." (antes do router)
- `503 session_check_unavailable` — "Não deu para faturar agora, e nada foi faturado. Tente de novo." (antes do router; o diálogo fica aberto e repete o mesmo corpo)
- `403 password_change_required` — "Troque a sua senha antes de faturar. Nada foi faturado." (antes do router)
- `400 invalid_json` — "O pedido de faturamento chegou com defeito, e nada foi faturado. Recarregue a página e tente de novo." (antes do router)

#### 3.5.2 Chegada ao local: o "No local" confere a placa (B-SAN3-26, item 53)

Decisões do dono `D-PORTAO-9-RECOMENDACOES-1011` e `D-PORTAO-5-RECOMENDACOES-1111`. Vale para as duas portas que levam
a OS a `on_site`: `PATCH /work-orders/:id/status` e a ação `work_order.status_change` da fila do app. A chave é o
**destino**: `on_site → on_site` também é conferido.

- **Corpo:** `checkin_confirmation: { "last_digits": "<2 caracteres>" }`. Normalizado (NFKC, maiúsculas, só letras e
  dígitos), tem de ter exatamente 2 caracteres.
- **A referência é do servidor:** a placa brasileira (antiga ou Mercosul) em `service_details.plate`, achada como
  palavra e única no texto. Texto sem placa ("SEM PLACA", "ZERO KM"), com duas placas diferentes ou com placa
  estrangeira conta como **sem placa**.
  - **Forma aceita (C2-01, junta do PR #534):** um separador entre dois caracteres quaisquer da placa e até três entre
    as letras e os números. Valem espaço, ponto, sublinhado, hífen, os traços e travessões e o sinal de menos
    ("ABC - 1234", "ABC–1234", "A B C 1 D 2 3", "ABC_1D23").
  - **UF:** a UF colada no fim vale só se for uma das 27 ("ABC1D23SP"). O texto passa por NFKC, e a largura total vira
    ASCII.
  - **O que não vira placa:** o código da OS ("OS-000041") e outra letra colada no fim ("ABC1D23XY").
- **Aceita** quando: (a) os 2 caracteres batem com o fim da placa; (b) a OS não tem placa e o tipo do catálogo é
  `residencial` (a única isenção); (c) **a base**, só pela rota HTTP: ator com papel de `super_admin`, `platform_admin`,
  `tenant_admin`, `manager`, `operator` ou `field_dispatcher` e **nenhum** papel de campo (`field_technician`,
  `technician`). Pela fila, todo mundo confirma os dígitos.
- **Recusa:** HTTP **422 `WORK_ORDER_UNPROCESSABLE`** com `reason` ∈ {`checkin_confirmation_required`,
  `checkin_confirmation_mismatch`, `checkin_reference_missing`}; a mensagem não ecoa a placa nem os dígitos. Na fila, o
  mesmo motivo sai em **`conflicts[]`** (nunca `rejected`) com `conflict_type` = o motivo e
  `next_action: "redo_checkin"`; o app mostra "Confirmar a placa de novo".
- **Linha do tempo:** a mensagem do evento em `on_site` é do servidor ("Chegada ao local registrada pela base.",
  "Operador chegou ao local, com a placa conferida." ou "Operador chegou ao local (serviço sem placa)."), e o
  `metadata.checkin` diz o caso (`office` · `plate_confirmed` · `exempt_service_type`). O `message` do corpo é
  ignorado nesse destino. Os dígitos nunca vão para o evento, o domínio publicado, o log nem o `conflict.local` de
  nenhum conflito da fila.
- **A marca da base é do servidor (C1-A1, junta do PR #534):** nas outras transições (`PATCH …/status`, a fila,
  `POST /work-orders/:id/assign`, a ação `work_order.assign` e o motivo da reatribuição do despacho), a mensagem do
  cliente que contém "registrada pela base" ou "registrado pela base" é descartada, e o evento leva a mensagem padrão
  da transição. A comparação ignora caixa, acento, pontuação, espaços e caracteres invisíveis. A transição não é
  recusada por isso. A marca que vale é o `metadata.checkin = office`.
- **OS sem placa:** só anda pela base. Com o guincheiro sem dados, a OS fica "A caminho" no app até um pull trazer o
  `on_site` que a base registrou (exceção ao offline-first, declarada: `P-CHECKIN-SEM-PLACA-OFFLINE`).
- **Ordem de publicação:** app primeiro, servidor depois. O app antigo recebe a recusa como conflito (o cartão de
  conflito de antes), não como fila morta.

#### 3.5.0 Pátio responsável da OS (B-REQUISITOS-OS-PATIO; contrato `work_order_yard@2026-12-24.b-requisitos-os-patio`)

Toda OS nasce com um **pátio responsável**: o que atende e responde por ela, mesmo que o veículo nunca entre nele.

- **`yard_id`** (aceita `yardId`), UUID, opcional em `POST /work-orders`, `POST /work-orders/:workOrderId/duplicate`,
  e no `payload` de `work_order.create` (fila do app). Malformado → 400. Aprovar orçamento usa o pátio gravado no orçamento.
- **Quem alcança um pátio só** não precisa mandar: o servidor preenche. Com vários ou nenhum, sem `yard_id` →
  422 `yard_required` ("Escolha o pátio responsável por esta ordem de serviço."). O servidor nunca escolhe entre vários.
- **422 `yard_not_available`** ("Este pátio não está disponível para você."): fora do alcance, desativado, de outra
  organização ou inexistente, sempre igual. Os dois 422 saem com `code` `WORK_ORDER_UNPROCESSABLE` e não gravam nada.
- **503 `work_order_create_busy`:** outra pessoa está mudando o pátio ou o acesso; nada foi gravado, tente de novo.
  503 `scope_resolution_failed`: não foi possível ler os pátios da pessoa.
- **`GET /work-orders/options/yards`** → `{ "data": { "yards": [{ "id", "name" }] } }`, por nome, vazia para quem não tem
  pátio. É a mesma conta da criação: o que a lista mostra, a criação aceita. 403 só para quem não tem nenhuma das duas permissões.
- **Alcance:** o gravado para a pessoa (empresa inteira, filiais pelos pátios delas, pátios), conferido de novo na
  transação que grava. Administrador da organização sem acesso gravado vale como empresa inteira. Nenhum outro perfil abre atalho.
- **Leitura:** a lista e o detalhe trazem `yardId` e `yardName` (`null` = sem pátio). Nas respostas de escrita, `yardName`
  não vem: ausente não quer dizer "sem pátio". OS anterior a este contrato, sem pátio próprio, segue o pátio padrão da
  unidade do órgão.
- **Chamado do órgão** (contrato `authority_removal_triage@2026-12-25`, que substitui `authority_removal_yard@2026-12-23.j1154-g1`):
  `POST /portal/v1/authority/removals` nunca recusa por falta de dado. Placa, pátio ou serviço ausente ou inválido vira campo
  vazio, com o texto original guardado; os 422 `YARD_UNAVAILABLE` e `REMOVAL_UNAVAILABLE` deixaram de existir. O pedido leva o
  pátio informado, se for ativo e da organização, ou o padrão ativo da unidade; sem nenhum, entra sem pátio. A OS **não** nasce
  aqui: nasce no aceite, com o pedido completo ("Pedidos dos órgãos", abaixo). Novo pedido da mesma placa se junta ao que está
  em triagem ou com a OS em andamento, sem perder conteúdo; com a OS terminada, entra um pedido novo.
- **Pedidos dos órgãos** (`/api/v1`, módulo `patios`; toda rota recorta pelo alcance gravado da pessoa, e fora dele responde o
  mesmo 404 do pedido inexistente; pedido sem pátio é só de quem vê a empresa inteira):
  - `GET /authority-removals` (`authority_removals:read`) `?status&pending=true|false&receivedSince&limit&offset` →
    `{ data: [Item], pagination: { total, limit, offset } }`. Sem `status`, os juntados a outro ficam fora. Ordem: com informação
    nova; em aberto, do mais antigo; os demais, do mais recente.
    Com `alarm=true`, a resposta acrescenta `alarm: { newIds, cursor, hasMore }`. Sem `alarmCursor`, devolve
    `newIds: []` e estabelece a linha de base. Reenvie o cursor opaco em `alarmCursor` e consuma as páginas
    enquanto `hasMore` for verdadeiro, até 200 IDs por página. A janela cobre os chamados abertos no alcance
    do ator e os filtros ou a paginação da lista não limitam o alarme. Cursor inválido retorna 400 `alarm_cursor_invalid`.
  - `GET /authority-removals/:callId` (`read`) → `{ data: Detalhe }`. Aberto por quem aceita, tira a marca de informação nova.
  - `GET /authority-removals/:callId/handoff` (`read`) → `{ data: { call, workOrder, dispatch, timeline } }`;
    OS e despacho podem ser nulos. O evento leva tipo, situação anterior e posterior, autor e instante; não leva texto livre
    nem metadados. A leitura não altera o chamado e recusa outro pátio ou organização com 404.
  - `GET /authority-removals/:callId/options` (`receive`) → `{ data: { yards: [{ id, name }], services: [{ id, name }] } }`.
  - `PATCH /authority-removals/:callId/triage` (`receive`) com `expectedUpdatedAt` (obrigatório) e `ownerName`, `plate`,
    `vehicleModel`, `vehicleColor`, `address`, `city`, `state`, `latitude` + `longitude`, `yardId`, `serviceCatalogId`: ausente
    não mexe, `null` esvazia → `{ data: Detalhe }`.
  - `POST /authority-removals/:callId/receive` (`receive`) requer `{ expectedUpdatedAt }` e responde `{ data: Detalhe }`. Ao criar a OS, o aceite exige local por endereço, observação ou par de coordenadas. Se faltar, retorna 422 `triage_incomplete` com `location` em `pendingFields`. A OS nasce na mesma transação do aceite.
  - `POST /authority-removals/:callId/merge` (`receive`) requer `{ targetCallId, expectedUpdatedAt, targetExpectedUpdatedAt }` e responde `{ data: Detalhe }` do destino.
    - Envie em cada campo de versão obrigatório o `updatedAt` do detalhe correspondente, em ISO 8601. A comparação ocorre em milissegundos sob a trava. Revisão ausente ou inválida retorna 400. Versão divergente retorna 409 `request_changed` sem escrita nem criação de OS. O alcance continua retornando 404 antes da comparação. No aceite, pedido já recebido retorna 409 `call_already_received` antes da comparação.
  - `GET /authority-units/:unitId/yards` requer `authority_units:read` e alcance ORGANIZATION.
    Retorna `{ data: { unitId, defaultYardId, items: [{ id, name, active, selected }] } }`.
  - `PUT /authority-units/:unitId/yards` requer `authority_units:update` e alcance ORGANIZATION.
    Recebe `{ yardIds, defaultYardId? }` e retorna a mesma projeção. O padrão deve fazer parte da seleção ativa.
  - `GET /portal/v1/authority/yards` usa sessão da autoridade e aviso de localização vigente.
    Retorna `{ data: { items: [{ id, name }], defaultYardId } }` para a unidade da credencial ativa, ou 401 quando não há configuração válida.
    No POST de pedido de remoção, `yardId` seleciona um vínculo ativo. Uma seleção que perdeu validade segue para a triagem.
  - `GET /authority-removals/claims` (`work_orders:claim`) `?limit&offset` → `{ data: [{ id, workOrderId, plate, city, state,
    address, requestedAt }], pagination: { total, limit, offset } }`. Chamados com OS e sem despacho ativo, nos pátios do
    motorista vinculado à pessoa; sem vínculo ou sem pátio, lista vazia.
  - `POST /authority-removals/:callId/claim` (`work_orders:claim`) aceita `{ estimatedKm?, estimatedMinutes?,
    client_action_id? }` e responde `{ data: { callId, workOrderId, dispatchId, acceptedAt, kind } }`, com `kind`
    `accepted` ou `already_applied` (repetição de quem já tomou). Cria o despacho aceito e atribui a OS na mesma transação.
    Recusas: 400 `invalid_claim_input`; 403 `driver_not_found`; 404 fora do alcance; 409 `assignment_mode_assign`,
    `call_already_taken`, `call_cancelled`, `work_order_busy` ou `client_action_already_used`.
  - `GET` e `PUT /authority-removals/preferences` (`read`) `{ alarmSound }`.
  - **Item:** `id`, `plate`, `ownerName` (mascarado para quem não aceita nem tem `parties:read_personal`), `vehicleModel`,
    `vehicleColor`, `status`, `pendingFields` (`owner_name`, `plate`, `vehicle_model`, `vehicle_color`, `yard`, `service`, e
    `location`, que só avisa), `hasNewInfo`, `joinedCount`, `requestedAt`, `receivedAt`, `updatedAt`, `authorityUnitId`,
    `authorityUnitName`, `authorityName`, `towType`, `occurrenceType`, `city`, `state`, `address`, `vehicleQuantity`,
    `workOrderId`, `yardId`, `yardName`, `towKmToDelivery` (texto com uma casa, a distância gravada na OS do pedido; `null` sem OS ou sem valor; nada é calculado). **Detalhe** soma `latitude`, `longitude`, `locationNote`, `legalBasis`,
    `serviceCatalogId`, `serviceName`, `mergedIntoId`, `requester`, `original`, `joined` e `joinedHiddenCount`. Em `joined`, o
    pedido de outro órgão só aparece para quem alcança o pátio dele; os demais só contam em `joinedHiddenCount`.
  - **Erros:** 404 `authority_removal_not_found`, `yard_not_found`, `service_not_found`; 409 `request_changed` (com `current`),
    `call_already_received`, `call_has_work_order`, `open_request_same_plate` (com `openRequestId` só para quem o alcança);
    422 `triage_incomplete` (com `pendingFields`), `merge_same_call`, `merge_plate_mismatch`.
  - Quem pode aceitar e alcança o pátio recebe um aviso do pedido novo e da informação nova, com a placa e o endereço, nunca o
    proprietário. Acompanhamento do órgão: `status: "under_review"` ("Pedido recebido, em análise") até haver guincho.
- **Unidades da autoridade** (M09-02): `GET /authority-units` e `GET /authority-units/:unitId` exigem
  `authority_units:read`. `POST /authority-units` exige `authority_units:create` e retorna `201`.
  `PATCH /authority-units/:unitId` exige `authority_units:update` e também faz a desativação lógica com
  `is_active: false`. As duas escritas exigem alcance de organização inteira.
- **Pátio da unidade do órgão:** `PATCH /authority-units/:unitId` com `default_yard_id` nulo → 422 `authority_unit_yard_required`;
  pátio desativado ou de outra organização, na criação e na edição → 422 `yard_not_available`. `PATCH /yards/:yardId` que desativa
  pátio de unidade com credencial ativa → 409 `yard_serves_authority_units`. Reativar credencial exige unidade com pátio
  **ativo** → 400 `authority_unit_required` ou `authority_unit_yard_required`. A credencial do console traz
  `authorityUnitYard: { "name", "active" } | null`, que o portal nunca recebe.
- **Credencial da autoridade e link de criar senha** (contrato `authority_credential_access_link@2026-12-26.b-cred-autoridade-link`):
  `POST /authority-credentials` exige `authority_credentials:manage` e os cinco critérios: `authority_name` (órgão) e
  `authority_unit_name` (unidade), os dois em texto, `yard_id`, `agent_phone` e `agent_email`; `username`, matrícula, carteira,
  nome do agente e `can_upload_photos` seguem como eram. Faltou ou veio inválido → 400 `<campo>_required` ou `<campo>_invalid`.
  `password` no corpo → 400 `password_not_allowed`; `authority_unit_id` → 400 `authority_unit_id_not_allowed`. Toda recusa vem
  antes da primeira escrita.
  - **Pátio:** fora do alcance de quem cadastra, de outra organização ou inexistente → o mesmo 404 `yard_not_found`; desativado →
    422 `yard_not_available`.
  - **Unidade:** o servidor procura o texto (maiúscula e espaço repetido não diferenciam; acento diferencia) dentro do próprio órgão e
    cria o órgão e a unidade que faltarem, já com o pátio. Criar exige também `authority_units:create` → 403
    `authority_unit_create_forbidden`; completar o pátio de unidade antiga exige `authority_units:update` → 403
    `authority_unit_update_forbidden`; os dois pedem alcance da organização inteira. Dois órgãos ou duas unidades com o mesmo nome →
    409 `authority_agency_ambiguous` ou `authority_unit_ambiguous`; unidade que atende outro pátio → 409
    `authority_unit_yard_conflict`.
  - **Resposta (201, lista e ações):** ganha `agentPhone`, `agentEmail`, `accessStatus` (`AWAITING_SEND`, `LINK_SENT`,
    `PASSWORD_SET`) e `accessLinkExpiresAt`; `generatedPassword` deixou de existir. Token, link e hash nunca saem.
  - **Enviar de novo:** `POST /authority-credentials/:credentialId/access-link` (`authority_credentials:manage`), sem corpo: manda
    um link novo para o e-mail gravado e anula o anterior. Sem porta de e-mail ligada → 503 `delivery_unavailable`, sem mudar nada.
    Suspensa → 409 `credential_not_active`; revogada → 409 `revoked_is_terminal`; sem e-mail gravado → 409 `agent_email_missing`;
    inexistente ou de outra organização → 404. A senha em uso vale até a nova ser criada.
  - **`POST /authority-credentials/:credentialId/rotate-password`** responde sempre 409 `password_by_link_only` (404 quando não existe).
  - **Portal:** `POST /portal/v1/authority/access-link/redeem` com `{ token, password }`, sem sessão e com limite por origem → 204.
    O link vale 24 horas e uma vez. Vencido, usado, anulado, de credencial suspensa ou revogada e desconhecido → o mesmo 400
    `invalid_or_expired_link`; senha fora da regra ou igual ao usuário → 400 `invalid_password`, sem gastar o link; limite → 429.
    Credencial sem senha criada não entra no portal nem no aplicativo, com a resposta de sempre para usuário ou senha errados.
- **Fila do app (`work_order.create`):** falta de pátio e pátio indisponível saem em `conflicts[]`, com `conflict_type`
  `yard_required` ou `yard_not_available` e `next_action` `choose_work_order_yard`; os outros itens do lote seguem. A mesma
  ação volta com `payload.yard_id` e o mesmo `client_action_id`. O recibo é durável e gravado com a OS: reenvio igual →
  `already_applied` com a mesma OS, inclusive depois de reinício (sem `server_state` se a pessoa já não enxerga a OS);
  outro conteúdo → `idempotency_payload_mismatch`; chave de outra pessoa → `action_owned_by_other_actor`, sem dizer a OS.

- **Completar e trocar (F3):** `PATCH /work-orders/:workOrderId/yard`, corpo `{ "yard_id", "expected_yard_id", "reason" }`.
  `expected_yard_id` é o pátio que a pessoa via (`null` quando a resposta trouxe `yardPending`) e a falta dele é 400. Quem só tem papel de campo → 403
  `work_order_yard_office_only`. OS com pátio: a pessoa precisa alcançar o atual (senão o 404 da inexistente) e o novo (senão
  422 `yard_not_available`). OS sem pátio: só quem vê a empresa inteira; os demais, 404. Atual diferente do esperado → 409
  `yard_changed`, com `error.currentYard` (`{ id, name }` ou `null`). Completar existe só para as OS antigas, gravadas antes de o pátio ser obrigatório (toda OS nova nasce com pátio), e dispensa motivo;
  trocar exige `reason` (422 `yard_change_reason_required`, até 500 caracteres) e é recusado em OS concluída ou cancelada
  (409 `yard_change_closed_work_order`). Mesmo pátio → 200 sem evento. Grava na mesma transação a OS, o evento
  `work_order_yard_changed` (de, para, motivo, autor) e a auditoria `work_order.yard_changed` (só os ids, sem o texto do
  motivo). Os chamados do órgão em `OPEN` ou `RECEIVED` ligados à OS, na mesma organização, acompanham o novo pátio na mesma transação.
  A caixa de avisos usa o alcance atual do chamado. Os destinatários do destino recebem o aviso pelo sino na mesma transação,
  uma vez por chamado e destinatário. Chamados encerrados ou cancelados ficam no histórico e não geram aviso na troca.
  O evento e a auditoria registram o ID e os pátios de origem e destino de cada chamado. Chamados em `DISPATCHED` ou `CANCELLED`
  conservam o pátio histórico. Para um chamado ativo com pátio próprio, esse pátio governa o acesso na fila, no detalhe e nas ações
  do chamado, inclusive quando o processo de custódia continua em outro pátio.
  Falha ao gravar o chamado desfaz a operação inteira. 503 `work_order_yard_busy`: nada foi gravado. O veículo permanece no pátio em que está.
- **OS de um cliente (B-LEG-M04-07):** `GET /work-orders?customer_id=<uuid>` devolve só as OS ligadas a esse cadastro, dentro do que a pessoa já
  pode ver. Malformado → 400.
- **Lista das OS antigas sem pátio:** `GET /work-orders?yard=none` devolve só as OS antigas sem pátio gravado, com `total`; só quem vê a empresa
  inteira (403 `yard_filter_requires_whole_company`). Outro valor → 400. Nas OS sem pátio gravado, a lista e o detalhe trazem
  `yardPending: true` e, se a unidade do órgão tem pátio padrão, `suggestedYard` (`{ id, name }`), que só informa.
- **Concluídas sem faturar (B-LEG-M04-07 07e):** `GET /work-orders?billing_status=not_invoiced` devolve só as OS concluídas sem título a receber válido (título cancelado ou apagado não conta; parcialmente pago conta como faturada), no alcance do usuário, com `billingTotals: { count, byCurrency: [{ currency, amount }] }` do filtro inteiro, não só da página. Exige também `work_order_financials:read` (403 sem ela); outro valor → 400 `invalid_billing_status`. Com essa permissão, a lista e o detalhe trazem `billingStatus` (`invoiced` · `not_invoiced`); sem ela, a chave não aparece.
- **Unidade que troca o pátio padrão:** na mesma transação, as OS dela sem pátio gravado recebem o padrão anterior, com evento.
- **Rastreio do portal:** mostra o pátio gravado na OS; só sem ele, o padrão da unidade.

#### 3.5.1 Conjunto de vistorias da OS (CHECKLIST P1 PR-04c-A)

A OS deixou de carregar **uma** vistoria e passa a carregar um **conjunto** (`work_order_checklists`). A
identidade viva de cada linha é `(organização, ordem, modelo, **etapa**)`: o mesmo modelo pode servir a coleta
**e** a entrega da mesma ordem — é esse par que a tela de comparação do app confronta.

**Retrocompatibilidade (aditiva).** `checklistId` e `checklistSnapshot` continuam no payload, com o mesmo
significado, agora como **espelho da linha primária** (a vistoria de coleta viva de menor `orderIndex`; sem coleta, a de menor `orderIndex`; `null` quando o conjunto vivo é
vazio). Nenhum consumidor atual precisa mudar.

`GET /work-orders/:id` e o `PATCH /work-orders/:id/checklists` acrescentam a chave `checklists[]`:

```json
{ "checklists": [ { "checklistId": "…", "role": "collection", "source": "resolved", "ruleId": "…", "orderIndex": 0 } ] }
```

`role` ∈ `collection | delivery | generic` · `source` ∈ `resolved` (uma regra de aplicabilidade escolheu) |
`manual` (alguém escolheu à mão). §2.8: o DTO **não** expõe o snapshot por linha, nem `tenant_id`, nem autor.

**Criação (`POST /work-orders`) — tri-state, resolvido UMA vez e congelado (sticky):**

| Corpo | Efeito |
|---|---|
| sem `checklists` e sem `checklistId` | **resolve** pelas regras e congela o resultado |
| `"checklists": null` ou `[]` | ordem deliberadamente **sem** vistoria |
| `"checklists": [{ "checklistId": "…", "role": "delivery" }]` | override **manual** (modelo precisa estar publicado → 400) |
| `"checklistId": "…"` (campo antigo) | override manual de um elemento |
| `checklists` **e** `checklistId` juntos | **400** `checklist_set_conflict` |

**`PATCH /work-orders/:id`** — o conjunto tem **porta única**: a chave `checklists` (lista, `[]` ou `null`)
devolve **sempre 409** `checklist_set_requires_endpoint`, apontando o endpoint dedicado — o update genérico roda
sob `work_orders:update` (permissão que o técnico de campo tem) e aceitar o conjunto por aqui anularia o gate
`field_dispatch:create` do endpoint de vistorias. `checklists` ausente **não toca** o conjunto; trocar cliente ou
serviço **nunca** re-resolve. O campo antigo `checklistId` devolve **409** `checklist_set_requires_endpoint`
quando a ordem tem 2+ vistorias vivas (um id não expressa um conjunto, e sobrescrever apagaria a segunda em
silêncio); com ≤1 ele reescreve a primária, como sempre fez. Update **recusado** por validação (400/422) não
altera o conjunto nem gera evento — a escrita da junção só acontece depois de o corpo inteiro validar.

**`PATCH /work-orders/:id/checklists`** — `{ "add": [{ "checklistId", "role"? }], "remove": [{ "checklistId",
"role", "reason", "confirmCustomerScoped"? }] }`. Retirar exige **etapa** e **motivo**. Erros: 400
`checklist_not_published` · 409 `duplicate_checklist_phase` · 409 `collection_after_dispatch` (a OS já foi enviada; a coleta não entra depois do envio, com ou sem vistoria congelada) · 409 `checklist_already_dispatched` (vistoria já
enviada ao técnico — o caminho é a reabertura) · 409 `checklist_customer_scoped_confirmation_required` (a
vistoria veio de regra com cliente nomeado) · 409 `work_order_terminal` · 404 `checklist_link_not_found`.
Remoção é **soft** (guarda quem/quando/por quê) e vira evento na timeline da OS, visível ao técnico.

#### 3.5.3 O índice durável da evidência do app (B-EVIDENCIA-INDICE)

Fontes: `work-orders/work-order-evidence.{service,controller,dto}.ts`, `mobile/mobile-evidence.{types,repository}.ts`,
`mobile/mobile-evidence-prisma.repository.ts`, `mobile/mobile-evidence-sync.ts`, `mobile/mobile-evidence-upload.ts` e a
migração `prisma/migrations/20261127000000_add_mobile_evidences/migration.sql`.

O metadado da evidência do app deixou de viver só na memória do processo: agora é gravado na tabela `mobile_evidences`
(RLS `ENABLE`+`FORCE` por organização), sobrevive a reinício e a publicação, e é legível por OS pelas 2 rotas da tabela
acima. O binário já era durável desde o B-EVIDENCIA-DURAVEL; o que faltava era o índice que liga o arquivo à OS.

**Permissão: nenhuma nova.** As 2 rotas de leitura usam `work_orders:read` (`work-order.routes.ts:32`, aplicada em
`:257` e `:266`), a mesma que já governa a lista e o download de anexo de OS; o catálogo de permissões não muda
(`RBAC_MATRIX.md`). A posição da evidência é dado de localização de uma pessoa: o campo `position` só aparece para quem
tem `field_location:read` e SOME — sem erro, sem campo nulo — para os demais
(`work-order-evidence.controller.ts:17,36`; `work-order-evidence.dto.ts:57-71`).

**Corpo da lista — allowlist positiva** (`work-order-evidence.dto.ts:24-50`; só sai o que está escrito):

| Campo | Origem |
|---|---|
| `id` | `id` da linha |
| `workOrderId` | coluna `work_order_id` |
| `kind` | `photo` · `signature` · `observation` |
| `note` | `metadata.note` (só texto: o que não é string vira `null`, sem eco de estrutura) |
| `signerName` | `metadata.signer_name` (só texto) |
| `capturedAt` | `local_created_at` (a hora do aparelho) |
| `createdAt` | `created_at` (a hora do servidor) |
| `createdBy` · `createdByName` | `actor_user_id` e o nome resolvido no servidor (a UI mostra o NOME, nunca o UUID) |
| `file` | `null` na observação; senão `{ status, mimeType, sizeBytes, downloadPath }`, com `mimeType` e `sizeBytes` só quando `stored` |
| `position` | `{ lat, lng, accuracyM }`, só quando existe E o leitor tem `field_location:read` |

**NUNCA sai (§2.8):** `storage_key`, `storage_provider`, `checksum_sha256`, `file_id`, `fingerprint_sha256`,
`tenant_id`, o `evidence_id` (ele carrega a organização dentro), o `client_evidence_id`, o `metadata` cru, o nome de
arquivo declarado pelo aparelho, bucket, caminho físico ou URL. O `downloadPath` é o caminho da rota de download,
montado com os dois ids públicos (`work-order-evidence.dto.ts:46`).

**O que muda no contrato de ESCRITA** (`POST /mobile/sync/evidence-actions` e `POST /mobile/evidence-uploads`, §3.15):

| Rota | Situação | Resposta | `reason` |
|---|---|---|---|
| sync | chave de metadado recusada (lista abaixo), em qualquer nível | ação em `rejected`, 400 | `unsafe_payload` (já existia; a LISTA cresceu) |
| sync | metadado acima do teto de **16384 bytes** | ação em `rejected`, 400 | `metadata_too_large` (**novo**) |
| sync | `client_evidence_id` com mais de **255** caracteres | ação em `rejected`, 400 | `invalid_client_evidence_id` (**novo no sync**) |
| sync | o ator não tem linha em `users` naquela organização (por exemplo, papel de plataforma) | ação em `rejected`, 403 | `user_required` (o reason já existia para o ator sem usuário; novo é o caminho POR AÇÃO, sem 500) |
| sync | índice indisponível (a requisição inteira) | 503 | `evidence_index_unavailable` (**novo**) |
| sync | o banco recusa o metadado por tamanho (a faixa entre as duas medidas) | ação em `rejected`, 400 | `metadata_too_large` |
| sync | o banco recusa o metadado por outro motivo de dado (caractere nulo U+0000, outra restrição) | ação em `rejected`, 400 | `metadata_not_storable` (**novo**) |
| upload | arquivo já guardado, MESMO SHA-256 | **201** `stored`, com os dados da LINHA (zero objeto novo; evento `evidence.upload.replayed`) | — |
| upload | arquivo já guardado, SHA-256 DIFERENTE | 409 `MOBILE_EVIDENCE_CONFLICT` | `evidence_file_already_stored` (**novo**) |
| upload | evidência que não espera arquivo (observação) | 409 `MOBILE_EVIDENCE_CONFLICT` | `evidence_file_not_expected` (**novo**) |
| upload | o banco falhou ao ligar o arquivo à linha | 503 | `evidence_storage_unavailable` (B-EVIDENCIA-DURAVEL) |

Tudo o mais fica igual: os 403, o 404 da OS, os 409 de hoje, os 400, 413, 415, 422 e o 503 do antivírus. `mobile/**`
não muda — o app já trata 409 como conflito e 503 como falha que tenta de novo, e nenhuma recusa apaga o blob local
(`status != stored` preserva a evidência no aparelho). No upload, o ramo do reenvio entra DEPOIS do portão e do
antivírus e ANTES do `provider.save` (`mobile-evidence-upload.ts:302-326`): o antivírus roda em todo envio, inclusive
no reenvio.

**Erro de DADO nunca é 503 e nunca é `accepted`.** O repositório com banco classifica pelo SQLSTATE e pelo NOME da
restrição, nunca pelo texto da mensagem (`mobile-evidence-prisma.repository.ts:76-84`): `23514` na restrição de nome
exato `mobile_evidences_metadata_chk` → `metadata_too_large`; qualquer outro `23514`, ou SQLSTATE da classe `22` (por
exemplo `22P05`, o caractere nulo dentro de um texto, que o JSONB não guarda) → `metadata_not_storable`; só o que o
tempo resolve (conexão, timeout, serialização) e o erro não reconhecido relançam → 503
`evidence_index_unavailable` (`mobile-evidence-sync.ts:226-228`). As demais ações do lote seguem, e o lote responde 200
`partial`. A FK do ator (`user_required`, l.71-72) é a única FK mascarada: as de organização e de OS seguem para o 503.

**O teto: 16384 bytes, UM número nos dois lugares.** No serviço, bytes UTF-8 do `JSON.stringify` compacto
(`MOBILE_EVIDENCE_METADATA_MAX_BYTES = 16384`, `mobile-evidence.repository.ts:17`; conferido em
`mobile-evidence-sync.ts:402-403`). No banco, `octet_length("metadata"::text) <= 16384` na restrição
`mobile_evidences_metadata_chk` (migração, l.45-46). O serviço mede o JSON compacto e o banco mede o texto do JSONB,
que é igual ou maior: na FAIXA entre as duas medidas o serviço aceita e o banco recusa — daí o `metadata_too_large`
pela via do SQLSTATE, na tabela acima. O teto de 255 caracteres do código é `MAX_CLIENT_EVIDENCE_ID_LENGTH`
(`mobile-evidence-sync.ts:100,369-370`) e `CHECK (char_length("client_evidence_id") BETWEEN 1 AND 255)` (migração, l.35).

**A lista de nomes recusados.** O nome da chave, sem diferenciar maiúsculas e em QUALQUER nível (objeto dentro de
objeto, objeto dentro de array), que casa com a expressão abaixo é recusado com 400 `unsafe_payload`
(`mobile-evidence-sync.ts:96-97`, varredura recursiva em `:493-508`):

```text
^(token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data)$
```

As 23 formas provadas por execução no caso S6 (`tests/evidencia-indice-sync.test.ts:305-311`, no topo e aninhadas em
array): `token`, `access_token`, `accesstoken`, `refresh_token`, `refreshToken`, `authorization`, `Bearer`,
`password`, `secret`, `bucket`, `storage_key`, `storagekey`, `storage-key`, `file_url`, `fileUrl`, `absolute_path`,
`absolutePath`, `local_path`, `localpath`, `path`, `PATH`, `base64`, `file_data`.

O banco repete a MESMA expressão, acrescida do par da organização, na restrição `mobile_evidences_metadata_keys_chk`
(migração, l.48-50). É a garantia que vale para QUALQUER escritor de amanhã — outro módulo, SQL manual, o roteiro de
religar fotos guardadas sem linha — e não só para o filtro do serviço, que continua como primeira linha. A lista do
serviço é sempre igual ou maior que a do banco: nenhum nome recusado pelo banco chega a ele sem o serviço já o ter
recusado antes (o S6 afirma `rejected` `unsafe_payload` em cada um, nunca `metadata_not_storable` nem 503).

`tenant_id` e `tenantId` continuam sendo RETIRADOS em silêncio, em todos os níveis, e a retirada passou a não
diferenciar maiúsculas e a pegar `tenant-id` e `tenantid` (`^tenant[_-]?id$`, `mobile-evidence-sync.ts:99`). Sem isso
um `TENANT_ID` passaria pelo serviço e bateria no `CHECK` do banco. O par da organização não participa do fingerprint
de idempotência.

**Residual declarado:** o `CHECK` barra NOMES de chave exatos (com `_`, `-` ou nada entre as palavras). Não barra um
nome fora da lista (`x_token`, `senha`) nem segredo escrito dentro de um VALOR de texto. Para isso valem o filtro do
serviço e a regra de que o `metadata` cru nunca sai em resposta. Um nome novo proibido NO BANCO pede migração nova,
com nova autorização nominal; o serviço pode crescer a lista dele sem migração.

**Trilha de auditoria.** A união `EvidenceAuditAction` ganhou 3 eventos (`evidence-storage.ts:65-69`):
`evidence.upload.index_failed` (o banco falhou ao ligar o arquivo à linha), `evidence.upload.replayed` (o reenvio
atendido pela linha, sem objeto novo) e `evidence.upload.orphan_object` (o objeto que sobra quando a limpeza
"melhor esforço" falha). Nenhum carrega chave, bucket nem caminho. Os eventos continuam só em memória
(`P-EVIDENCIA-TRILHA-EM-MEMORIA`).

**Fora deste bloco:** a evidência de escopo `field` (sem OS) é guardada e ainda não tem rota de leitura
(`P-EVIDENCIA-CAMPO-SEM-LEITOR`); nenhuma tela mostra a evidência (`P-EVIDENCIA-SEM-TELA`); a lista por OS não pagina,
igual ao anexo (`P-EVIDENCIA-LISTA-SEM-PAGINACAO`); os bytes da evidência não entram na franquia de armazenamento
(`P-EVIDENCIA-FORA-DA-FRANQUIA`).

### 3.6 Operação de Campo / Despacho

Fontes: `field-dispatch/`, `field-location/`, `field-ops-realtime/`, `technician-performance/`,
`checklists/`.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET/POST | `/operations/dispatches` | `field_dispatch:read` / `:create` | Lista/cria despachos. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): para o papel de campo, a lista é imposta no servidor — só o despacho que o tem como ALVO e cuja OS ainda é dele (`D-WO-LEITURA-DESPACHO-ALVO`); pedir outro operador → página vazia (`total 0`). |
| GET | `/operations/dispatches/:dispatchId` · `/timeline` | `field_dispatch:read` | Detalhe / linha do tempo do despacho. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): legível pelo papel de campo só enquanto ele é o alvo E o técnico atual da OS; o despacho antigo responde o 404 do inexistente (`FIELD_DISPATCH_NOT_FOUND:not_found`) — o ex-técnico perde a leitura. **Exceção registrada (`P-DESPACHO-EX-TECNICO-MUTACAO`):** o `PATCH …/status` do ex-técnico no despacho antigo segue 200 pela regra do alvo (`D-07c-DESPACHO-ALVO`) e devolve o despacho inteiro; enquanto a pendência estiver aberta, é a única leitura que lhe resta do despacho antigo. |
| PATCH | `/operations/dispatches/:dispatchId/status` | (status guard interno) | Transição de status do despacho. **Exceção registrada (`P-DESPACHO-EX-TECNICO-MUTACAO`, B-WO-LEITURA):** o ex-técnico, depois do re-despacho, ainda transiciona o despacho antigo (200, regra do alvo `D-07c-DESPACHO-ALVO`), e a resposta devolve o despacho inteiro (`workOrderId`, `observation`), embora o `GET` dele dê 404; enquanto a pendência estiver aberta, é a única leitura que lhe resta do despacho antigo. |
| PATCH | `/operations/dispatches/:dispatchId/reassign` | `field_dispatch:reassign` | Reatribui despacho. |
| GET | `/operations/technician-performance` | `field_dispatch:create` | Índice de conclusão de OS por técnico (ranking de alocação), só das OS que a lista mostra a quem pede. O filtro é aplicado na consulta dentro do recorte da OS. Um alvo explícito invisível recebe linha zerada. |
| POST | `/operations/map/routes` | `field_location:read` **E** `work_orders:read` | `operations_map_routes@2026-12.b-mapa-aws`: lote de 1–50 pares `{workOrderId,fieldLocationUserId}` sem coordenadas do cliente. Itens alheios retornam `not_found`; origem/destino ausentes retornam `start_point_unavailable`/`destination_unavailable`; candidatos não pedem nem devolvem pedágio. A consulta de candidatos e a atualização periódica usam o parâmetro de URL includeTolls=false (inclusive para o técnico já alocado). Corpo com coordenada → 400 `client_coordinates_not_accepted`; lote maior → 400 `batch_too_large`. |
| POST | `/mobile/field-locations` | `field_location:send` | Ingestão de localização de campo (mobile). |
| GET | `/field-locations/latest` | `field_location:read` | Última posição conhecida por técnico, restrita aos operadores alcançáveis por quem pede (usuário-alvo): quem está fora do alcance não aparece nem ocupa vaga no limite; a filtragem entra dentro da consulta, antes do limite. |
| GET | `/field-locations/history` | `field_location:history` | Histórico de localização. Usuário-alvo: pessoa fora do alcance de quem pede recebe exatamente a resposta de um UUID aleatório nesta rota (lista vazia), sem leitura da posição. |

**Alcance do operador (B-SEG-USUARIO-ALVO B3a).** Criação, reatribuição, ativação e retorno ao despacho restante verificam o alcance de leitura do operador antes de atribuir; fora do alcance → `FIELD_OPERATOR_NOT_FOUND`. O replay não reatribui. `POST /work-orders/:id/assign` e `work_order.assign` (web/mobile) verificam o UUID de pessoa ou perfil e a pessoa informada à parte. Alvo fora do alcance → `404 WORK_ORDER_NOT_FOUND` na rota web; no lote mobile, a ação é rejeitada.
| GET | `/operations/field-events/health` · `/stream` | `field_location:read` | Saúde / stream (SSE) de eventos de campo em tempo real. **B-SEG-USUARIO-ALVO B0 (`field_ops_event_people_scope@2026-12.b-seg-usuario-alvo`):** o `field_ops_event` traz só `id`, `name`, `tenantId`, `correlationId`, `occurredAt` e `payload`; quem agiu (`actorId`) não sai mais. O `payload` traz só as chaves da lista do evento. Evento que cita pessoa (`operator_user_id`, `previous_operator_user_id`) só chega a quem alcança todas elas, pela regra de Usuários; se falta uma, o evento inteiro não chega. O alcance é lido a cada evento, e falha na leitura descarta aquele evento. A empresa inteira e o administrador sem alcance gravado recebem todos. |
| GET/POST | `/tenant/checklists` (+ `/templates`, `/:checklistId`, `/:checklistId/publish`) | `tenant_checklists:read`/`create`/`update`/`publish` | Modelos de checklist da organização. |
| GET/POST/PATCH | `/tenant/checklists/applicability` (+ `/:ruleId` no PATCH) | `tenant_checklists:read`/`create`/`update` | Qual vistoria vale para qual etapa, tipo de veículo e pátio (§3.6.2.1). |
| GET | `/tenant/checklist-components` | `tenant_checklists:read` | Componentes reutilizáveis de checklist. |
| GET | `/mobile/checklists/available` · `/:checklistId/render` | `checklist_runs:read`\|`create` | Checklists disponíveis / render para o app. |
| POST/PATCH | `/mobile/checklist-runs` (+ `/:runId`, `/:runId/complete`, `/attachments`, `/markers`, `/divergence`, `/acknowledgement`) | `checklist_runs:create`/`update`/`complete`/`acknowledge` | Execução de checklist no campo (+ evidências/marcadores/divergência). |
| GET | `/mobile/checklist-runs?workOrderId=…[&checklistId=…][&roleAware=1]` | `checklist_runs:read` | Execuções da OS para o app (pré-criadas pelo despacho). Contrato **`checklist_run_role@2026-11.b-san3-14`**: com `roleAware=1`, a lista inclui a vistoria de entrega e cada item traz `role` (`collection`/`delivery`/`generic`; `null` = vistoria anterior à fase); sem o parâmetro (ou com outro valor), a resposta é a de antes do bloco: sem a entrega e sem a chave `role` (o app antigo casa só por modelo). **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): a lista é das vistorias da OS DELE; para a OS alheia, inexistente ou malformada, a mesma lista vazia (200 `[]`, nunca 404: o app trata 404 como sem sinal); o 422 `work_order_id_required` vem antes, igual para todo papel. |
| GET | `/checklist-runs/overview` · `/checklist-runs/:runId/overview` | `checklist_runs:read` | Painel de vistorias: contadores, gráfico de 7 dias, tipos e lista com o mesmo filtro e o mesmo alcance; e a vistoria aberta na linha (§3.6.2.0). |
| GET | `/checklist-runs/:runId/print` | `checklist_runs:read` | Folha impressa da vistoria de OS ou avulsa, com o alcance do painel (§3.6.2.0). |
| GET | `/mobile/checklist-runs/:runId/comparison` · `/mobile/checklist-runs/:runId/attachments/:attachmentId/download` | `checklist_runs:read` | Comparação da vistoria (modelo, respostas, marcações, anexos) e download do anexo dela. **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): vistoria cuja OS não é dele, sumida ou sem OS → `404 CHECKLIST_RUN_NOT_FOUND:checklist_run_not_found`, o do inexistente. |
| POST | `/impound-processes/:processId/checklist-runs` | `impound:yard_checklist_create` | Cria a vistoria do pátio ligada automaticamente à custódia, sem conceder as portas genéricas de vistoria de recepção ou criação mobile/sync. Corpo `{ "phase": "entry" }`; o servidor deriva o modelo publicado do tipo cadastrado do veículo e grava a fase `custody_yard`. A saída nasce só em `/yard-exit-checklist`: `phase = "exit"` aqui → 422 `yard_exit_route_required`, para toda permissão. Processo sem tipo compatível ou sem regra publicada → 422 explícito; outra organização → 404; segunda execução ainda ativa da mesma fase/tipo → 409. Reenvio de execução concluída cria nova versão e preserva a original. Contrato `yard_checklist_run@2026-12-01.b-leg-m02-01`. |
| GET | `/impound-processes/:processId/yard-checklist-comparison` | `impound:read` **e** `checklist_runs:read` | Contrato `yard_exit_comparison@2026-12-21.b-leg-m02-04b-serv`. Compara as versões vigentes de entrada e saída por chave estável, ignora assinaturas e distingue ausência de zero. Allowlist 04a: `entryRunId`, `exitRunId`, situações, `state`, `differences[{componentKey,label,entryValue,exitValue}]` e `acknowledgementStatus`; a 04b-serv acrescenta EXATAMENTE `releaseId`, `recipientPartyId`, `recipientName`, `recipientVersion` e `exitProofStatus`; a 04c acrescenta `acknowledgement: {acknowledgedAt, acknowledgedBy (id opaco), acknowledgedByName (resolvido no servidor), message, observation} | null` (leitura da observação e do detalhe da ciência da saída vigente) — nunca documento do retirante, testemunhas, URL de anexo, assinatura, arquivo ou tenant. `missing_entry`, `missing_exit` e `incompatible_models` são estados explícitos; `exitProofStatus` vem da mesma função pura do portão do consume e do GET da liberação (`missing_exit`, `not_final`, `not_bound_to_release`, `recipient_signature_pending`, `signature_recipient_changed`, `acknowledgement_pending`, `recipient_mismatch`, `acknowledgement_recipient_changed`, `refusal_incomplete`, `observation_missing`, `satisfied`). Outra organização/filial/UOP → 404 uniforme. O requisito `YARD_EXIT_INSPECTION` é derivado: não aceita satisfação manual; a liberação revalida a prova na mesma transação do fechamento de diárias — saída ligada à liberação (`started_at ≥ created_at`) exige assinatura `responsible` (imagem na própria run/componente) ou recusa com motivo e duas testemunhas distintas, ciência do retirante atual sempre, e 409 `yard_exit_not_bound_to_release`/`yard_exit_recipient_signature_pending`/`yard_exit_signature_recipient_changed`/`yard_exit_acknowledgement_pending`/`yard_exit_acknowledgement_recipient_changed`/`yard_exit_refusal_incomplete` no consume. Recusa exige `metadata {recipientPartyId, refused:true, refusalReason, witnesses:[id1,id2]}` coerente com a assinatura colhida (422 `yard_exit_refusal_inconsistent`); carimbos `recipientPartyId`/`recipientVersion` são gravados pelo servidor a partir da liberação ativa — corpo vencido → 409 `yard_exit_recipient_changed`; ciência sem liberação ativa → 409 `yard_exit_no_active_release`. Trocar o retirante (inclusive só o nome) sobe `recipientVersion` (evento `RELEASE_RECIPIENT_CHANGED`, payload só `{releaseId}`) e invalida assinatura e ciência. |
| POST | `/impound-processes/:id/yard-exit-checklist` | `impound:yard_exit_checklist_execute` + `impound:read` + `checklist_runs:read` | M02-04 web. Cria exclusivamente a vistoria de saída do processo no pátio alcançável, com retirante identificado na liberação ativa. Sem corpo. Resposta 201 com `data.phase = "exit"`. Se já existe vistoria, responde 409 `yard_checklist_already_active` e a lista do processo informa qual está vigente. Fora do alcance responde 404 `process_not_found`. A chave também autoriza respostas, anexos, marcadores, conclusão e ciência na execução de saída do processo. |
| POST | `/mobile/checklist-runs/:runId/reopen` | `checklist_runs:reopen` | Reabre a vistoria CONCLUÍDA criando uma NOVA versão vinculada (`reopened_from_run_id`); a original nunca é editada. Corpo `{ "reason": 5–500, "client_action_id"?: 1–128 }`. Contrato **`checklist_run_reopen@2026-12-08.b-leg-m02-10a`** (§3.6.3): com `client_action_id` o ato é idempotente de forma DURÁVEL — `201` com a MESMA sucessora no replay; `409 checklist_run_reopen_action_conflict` quando a chave já foi consumida por outro pedido; sem a chave, segue `409 checklist_run_already_reopened`. Gestão e admins reabrem; o campo nunca (Q6=A). |

Na ficha do processo, a indicação de vistoria de saída obrigatória usa o item
`YARD_EXIT_INSPECTION` com `required: true` no retorno da liberação. A ficha apresenta
o veredito atual da prova e, no detalhe, a última ciência registrada com data, nome
resolvido, mensagem e observação.

**Consumo da saída no dossiê (B-LEG-M10-04c).** A lista de vistorias e a comparação exigem
`impound:read` e `checklist_runs:read`. Com `impound:yard_exit_checklist_execute`, a ficha abre a execução vigente,
ou inicia a saída pela rota exclusiva após confirmar o retirante da liberação. Se o início encontrar uma saída ativa,
o cliente relê a lista uma vez e só abre a versão vigente inequívoca. A conclusão usa a comparação vigente do servidor.
A reabertura permanece uma ação explícita.

#### 3.6.2.0 Painel de vistorias

Contrato `checklist_runs_overview@2026-12-29.painel-vistorias`.

- `GET /api/v1/checklist-runs/overview?range=today|7d&status=&date=&type=&yardId=&technicianId=&search=&cursor=&limit=` → `{ counters: { inProgress, pending, completedToday, withDivergence }, completedLast7Days: [{ date, total }], byType: [{ type, label, total }], items: [{ runId, workOrderId, workOrderCode, checklistName, type, technicianName, yardName, answered, total, status, startedAt, completedAt }], nextCursor, generatedAt }`. `range` ausente = `7d`; `limit` de 1 a 100 (padrão 20); `cursor` opaco. Parâmetro inválido → 400 `invalid_<campo>`.
- Situação do item: `in_progress` (em preenchimento), `pending` (aguarda ciência), `completed`, `divergent` (concluída com divergência). Vistoria cancelada e versão substituída por reabertura não aparecem nem contam. `status=completed` traz todas as concluídas, com divergência inclusive.
- `range` e `date` recortam as concluídas pelo dia da conclusão em São Paulo; as abertas aparecem sempre, menos com `date`. Contadores e gráfico ignoram `status` e `date`; `completedToday` e o gráfico também não dependem de `range`; `byType` ignora só `type`.
- Alcance: na vistoria de OS, o mesmo da lista de OS (pátios da pessoa e as atribuídas a ela; técnico de campo, só as próprias); na de custódia, o alcance de pátio, unidade e órgão; na avulsa, a organização inteira ou só quem a fez. O que está fora não aparece, não conta e responde 404 `checklist_run_not_found`, igual ao que não existe.
- `GET /api/v1/checklist-runs/:runId/overview` → `{ runId, vehicle: { plate, model, color }, answered, total, damages, signature: "done"|"missing"|"not_required", signatureRefused, photos: [{ id, label, stage, status: "available"|"missing", takenAt }], canOpen, workOrderId, processId }`. `processId` é o processo da vistoria de pátio e só vem para quem tem `impound:read`; o termo da vistoria de saída é impresso nele. A imagem vem de `GET /mobile/checklist-runs/:runId/attachments/:attachmentId/download`; a resposta não traz endereço, caminho nem nome de arquivo. Para `custody_exit`, `canOpen` é falso no painel geral. A execução abre pelo dossiê autorizado. `canPrint` diz se a vistoria sai pela folha impressa (falso na custódia, que tem os termos do dossiê).
- `GET /api/v1/checklist-runs/:runId/print` (contrato `checklist_run_print@2026-12-30`) → `{ runId, title, checklistName, typeLabel, statusLabel, workOrderCode, yardName, inspectorName, startedAt, completedAt, letterhead: { yardId, legalName, document, address, phone, email }, vehicle: { plate, model, color }, instruments: { odometerKm, fuelLevel }|null, items: [{ label, answer }], damages: [{ label, type, description }], photos, missingPhotos, observations: [{ label, text }], acknowledgements: [{ name, message, observation, at, signatureAttachmentId }], signatures: [{ label, name, status: "signed"|"refused"|"missing", attachmentId }] }`. Alcance, 404 e placa iguais aos do detalhe. Vistoria da custódia → 409 `custody_run_printed_in_dossier`. `acknowledgements[].signatureAttachmentId` vem de `metadata.signatureAttachmentId` da ciência e só sai quando é uma imagem guardada na própria vistoria; senão, `null`. A resposta não traz endereço, caminho nem nome de arquivo.
- Placa: na OS, só com `work_orders:read` e sem a restrição às próprias OS; na custódia, só com `impound:read`. Para os demais sai `null`, e a busca por placa não acha nada.

#### 3.6.2 Modelos de checklist — trava otimista, estrutura em uso e portas únicas

Contrato `checklist_template_patch@2026-10-25.b-san3-22`.

- `PATCH /api/v1/tenant/checklists/:checklistId`: exige `expectedUpdatedAt` ISO-8601 no corpo e `componentKey` em cada item de `components`. Com vistoria viva (`in_progress` ou `pending_acknowledgement`), só textos podem mudar; qualquer mudança de campo retorna 409 `CHECKLIST_TEMPLATE_IN_USE` / `template_has_active_runs`. `status: published` e `status: archived` retornam, respectivamente, `status_requires_publish_endpoint` e `status_requires_delete_endpoint`.
- `POST /api/v1/tenant/checklists/:checklistId/publish`: exige `{ "expectedUpdatedAt": "<ISO-8601>" }` e aceita `applicability` (§3.6.2.1). Modelo sem componente → 422 `components_required`; sem nenhuma regra ativa, própria ou declarada → 422 `applicability_incomplete`. Modelo e regras são gravados na mesma transação: na recusa, nada muda.
- `DELETE /api/v1/tenant/checklists/:checklistId?expectedUpdatedAt=<ISO-8601>`: token obrigatório; arquiva logicamente e mantém render, anexos e respostas das vistorias já vivas.
- Nas três portas, token defasado retorna 409 `CHECKLIST_TEMPLATE_STALE` / `template_changed_since_read`; recurso inexistente ou de outra organização retorna 404 sem revelar existência.
- GET de detalhe, PATCH e publish retornam `activeRuns`; a listagem não retorna esse campo.
- Mudança de campo em modelo publicado e sem vistoria viva incrementa `version`. Mudança apenas textual não incrementa.
- `createRun` e `reopenRun` carimbam a versão atual lida sob lock; modelo não publicado não recebe nova vistoria e modelo arquivado não é reaberto.
- Entrada inválida retorna 400 `BAD_REQUEST` / `invalid_request`: `expectedUpdatedAt` ausente ou fora do ISO-8601 nas três portas (corpo do PATCH e do publish, query do DELETE) e item de `components` sem `componentKey`.
- `status: "draft"` no PATCH com vistoria viva retorna 409 `CHECKLIST_TEMPLATE_IN_USE` / `template_has_active_runs` (com vistoria viva, o status só vai para `inactive`).
- Modelo arquivado responde 404 em todas as portas: GET de detalhe, PATCH, DELETE, publish, `createRun` e render sem vistoria viva. O render com vistoria viva segue 200 até a última vistoria viva terminar.
- O 404 de modelo é sempre 404 `CHECKLIST_NOT_FOUND` / `checklist_not_found`, seja o modelo inexistente, de outra organização ou arquivado.
- Ordem de avaliação do PATCH: 400 (entrada) → 409 de porta única (`status: published|archived` no corpo, avaliado antes de resolver o modelo; por isso responde 409 também para id inexistente ou de outra organização, sem revelar existência) → trava do modelo → 404 ou 409 stale → classificação da mudança → 409 in-use.

#### 3.6.2.1 Aplicabilidade da vistoria — em qual etapa, veículo e pátio o modelo vale

Contrato `checklist_applicability@2026-12-26.b-cadsem-f21`.

- Regra: `{ role, vehicleInspectionType?, yardId?, serviceType?, serviceCatalogId?, customerId? }`. `role` é `collection`, `delivery`, `generic`, `custody_yard` ou `custody_exit`; as duas de custódia exigem `vehicleInspectionType` (`CAR`, `MOTORCYCLE`, `TRUCK`, `TRAILER`). Falta → 422 `applicability_incomplete`. `yardId` ausente = todos os pátios; na custódia, a regra do pátio vence a de todos.
- `POST …/:checklistId/publish` recebe `applicability: [regra]` (até 100). A regra que o próprio modelo já tem é dispensada; a que outro modelo ocupa → 409 `applicability_bucket_conflict`.
- `GET …/applicability[?yardId=][&vehicleInspectionType=]`: as regras dos pátios de quem pede e as de todos os pátios.
- `POST …/applicability`: a regra e `templateId`. Modelo não publicado → 422 `template_not_published`.
- `PATCH …/applicability/:ruleId`: `role`, `vehicleInspectionType`, `yardId` (`null` = todos os pátios) e `isActive`; outra chave → 400. O modelo da regra não muda. Tirar a última regra ativa de um modelo publicado → 422 `applicability_incomplete`; reativar regra de modelo não publicado → 422 `template_not_published`.
- Alcance: quem não vê a organização inteira só declara e altera regra dos pátios dele. Regra de todos os pátios → 403 `applicability_organization_scope_required`; pátio alheio ou inexistente → 404 `yard_not_found`; regra de outro pátio, de outra organização ou inexistente → 404 `applicability_rule_not_found`.
- Resposta: `id`, `templateId`, `role`, `vehicleInspectionType`, `yardId`, `serviceType`, `serviceCatalogId`, `customerId`, `isActive`.
- `POST /mobile/checklist-runs` e a ação `checklist.run_create`: a OS informada existe e está no alcance de quem cria, também para quem vê a organização inteira (404 `WORK_ORDER_NOT_FOUND`; identificador malformado → 400). Alvo pela metade ou que não seja uma OS → 422 `checklist_run_target_invalid`; a vistoria de custódia nasce só por `POST /impound-processes/:processId/checklist-runs`. Sem alvo, segue a vistoria avulsa.

#### 3.6.3 Reabertura de vistoria — recibo durável do ato de reabrir

Contrato `checklist_run_reopen@2026-12-08.b-leg-m02-10a` (B-LEG-M02-10a). `POST /api/v1/mobile/checklist-runs/:runId/reopen`, gate `checklist_runs:reopen` — RBAC inalterado nesta fatia (P-2 respondida: gestão reabre, guincheiro recebe a tarefa e nunca reabre).

- **Corpo**: `{ "reason": string (5–500, obrigatório), "client_action_id": string (1–128, opcional) }`. `client_action_id` presente mas vazio ou só espaço é `400 BAD_REQUEST` / `invalid_request` — quem não tem chave omite o campo. O teto de 128 é o mesmo do `client_action_id` da vistoria de pátio (`checklist_yard_run_create@2026-12-05.b-leg-m02-03a`) e do CHECK `checklist_reopen_actions_action_chk`.
- **Sem `client_action_id`**: comportamento anterior, protegido pelo unique `(tenant_id, reopened_from_run_id)` de `checklist_runs`; a segunda reabertura da mesma vistoria é `409 CHECKLIST_RUN_ALREADY_REOPENED` / `checklist_run_already_reopened`.
- **Com `client_action_id`**: o servidor grava um recibo em `checklist_reopen_actions` na MESMA transação da sucessora — chave `(tenant_id, actor_id, client_action_id)` (unique `checklist_reopen_actions_actor_action_key`) mais `fingerprint`, o sha-256 canônico de `{ reason, sourceRunId }`. Tabela só-inserção (gatilho `checklist_reopen_actions_block_mutation`), FKs compostas tenant-first `RESTRICT` para as duas vistorias e RLS `ENABLE + FORCE`.
  - `201` **replay**: mesma chave com o mesmo fingerprint devolve a sucessora já gravada, com corpo idêntico (`data.run`, `data.previousRunId`) — é o que o app precisa para sair do retry depois de timeout ou de restart do servidor. O replay NÃO re-audita nem re-publica o evento: o ato foi registrado uma única vez.
  - `409 CHECKLIST_RUN_REOPEN_ACTION_CONFLICT` / `checklist_run_reopen_action_conflict`: mesma chave com fingerprint diferente (outro motivo, ou a mesma chave apontada para outra vistoria). Nada é mutado — a transação aborta e a sucessora já inserida não sobrevive.
  - **Concorrência**: duas chamadas simultâneas com a mesma chave convergem para UMA sucessora (trava `FOR UPDATE` na vistoria + unique do recibo).
- **Autoridade**: `tenant_id` vem da claim do ator autenticado; campo homônimo no corpo não tem autoridade. Vistoria de outra organização, de outra filial fora do alcance, ou inexistente → `404 CHECKLIST_RUN_NOT_FOUND` / `checklist_run_not_found` uniforme (não vaza existência).
- **Faturamento**: o ato publica `checklist_run.reopened`, NUNCA `checklist_run.created` — a correção de uma vistoria não fatura nova unidade de `checklist_runs_count`.
- **Allowlist**: resposta e auditoria carregam ids opacos, status, versão e motivo; nunca token, path, bucket, storage key, base64, bytes, assinatura ou `tenant_id` externo.
- **Dossiê**: o elo do processo continua apontando a vistoria ORIGINAL (a reabertura não move o elo); a versão vigente é resolvida pela cadeia `supersededByRunId`/`currentRunId` em `GET /api/v1/impound-processes/:processId/checklist-runs`, sem nenhuma ação manual de vínculo.

#### 3.6.4 Vistoria de recepção concluída — correção por versão, com motivo

Contrato `impound_intake_inspection_correction@2026-12-11.b-leg-m02-10b` (B-LEG-M02-10b). Fonte: `src/modules/impound/impound.routes.ts`. A vistoria concluída é prova: ela não é mais sobrescrita, e cada correção grava uma versão nova com motivo e autor.

- **`PUT /api/v1/impound-processes/:processId/inspection`** em vistoria já concluída → `409 IMPOUND_INSPECTION_COMPLETED` / `inspection_already_completed`, sem gravar nada (a guarda vale no serviço e, no banco, no `UPDATE … WHERE completed_at IS NULL`). Vistoria aberta segue como antes.
- **Rascunho com revisão** (contrato `impound_intake_inspection_draft@2026-12-22.b-fecha-recepcao-tela`): `GET …/inspection` devolve `draftRevision` (na raiz, ao lado de `inspection`) e o `PUT …/inspection` devolve `data.draftRevision`. É um valor opaco que muda a cada gravação: a tela o repete em `expected_draft_revision` no salvamento seguinte, e a revisão velha recebe `409 entry_draft_conflict` sem gravar nada. Sem o campo, o `PUT` segue sem essa conferência.
- **`POST /api/v1/impound-processes/:processId/inspection/complete`**, gate `impound:inspect` → `200 { data: vistoria }`. Concluir é uma vez só: repetir, na sequência ou ao mesmo tempo, devolve `200` com o mesmo registro (primeira data e primeiro autor), sem outro evento na cadeia de custódia e sem outra linha de auditoria. Os dados mínimos são conferidos de novo no ponto da gravação, com a vistoria travada; falta de dado ou de foto obrigatória → `409 reception_inspection_incomplete`, nada gravado. Outro pátio ou outra organização → `404 not_found`, também na leitura e no `PUT`.
- **`GET /api/v1/impound-processes/:processId/inspection/suggestion`**, gate `impound:read` e alcance do processo e da vistoria. Retorna `data.suggestion` nulo sem checklist atual de entrada concluído. Com conclusão, traz `pneus`, `equipamentosAusentes`, `lataria`, `hodometro`, `observacoes` e `origin { completedAt, responsibleName }`. Os campos ausentes vêm nulos. A leitura não grava a vistoria.
- **`GET /api/v1/impound-processes/:processId/reception-documents`** exige `impound:read` e alcance do processo. Retorna `{ data: { items, paper, missing, missingCount, version, checkedBy, checkedAt } }`. `items` traz `{ type, present }` para `crlv` e `trv`, com presença apurada pelos anexos e pela conferência em papel. `paper` lista os tipos marcados em papel. Antes da primeira conferência, `paper` é vazio, `version` é 0 e os campos de autoria são nulos.
- **`POST /api/v1/impound-processes/:processId/reception-documents/confirm`** exige `impound:transition`, alcance do processo e estado `RECEPTION`. Recebe `{ paper, version }` com os tipos `crlv` e `trv` presentes em papel e a versão lida. Retorna a mesma projeção, incluindo `paper` com os tipos confirmados em papel, com a nova versão e autoria. Repetir a confirmação imediatamente anterior com o mesmo ator e conteúdo devolve a conferência existente. Uma versão vencida em outro caso retorna 409 `reception_documents_changed`, e o estado incompatível retorna 409 `reception_required`.
- **`POST /api/v1/impound-processes/:processId/reception-pending`** exige `impound:transition`, alcance efetivo do pátio do processo e estado `RECEPTION`. Recebe `{ reason: string }` obrigatório, com até 500 caracteres após aparar espaços. Responde `204` sem corpo. O servidor registra motivo, ator autenticado e data em auditoria, na mesma transação que confere o estado. A pendência independe de vistoria e conferência e preserva o estado e a data de entrada. Sem permissão, `403`. Processo inexistente ou fora do alcance de pátio, `404 not_found`. Fora de `RECEPTION`, `409 reception_required`. Quem concluiu a entrega recebe `409 reception_deliverer_cannot_receive`. Motivo ausente ou inválido recebe `400 required_field` ou `400 field_too_long`.
- **`GET /api/v1/impound-processes/:processId`** inclui `data.canRegisterReceptionPending` apenas em `RECEPTION`. O booleano é verdadeiro quando o ator tem `impound:transition`, alcança o pátio do processo e é distinto do entregador registrado. A leitura pelo órgão pode retornar a ficha com o campo falso. A fila `queue=awaiting_receipt` projeta `receptionPending` como `null` ou `{ reason, actorName, recordedAt }` com a última pendência registrada.
- **`GET /api/v1/impound-processes/:processId/inspection/versions`**, gate `impound:read` → `200 { data: { currentVersion, items[] } }`. Sem correção: `currentVersion: 1` e `items: []` (a versão 1 só é gravada na primeira correção, a partir do laudo concluído; não há backfill). Processo sem vistoria → `404 inspection_not_found`.
- **`POST /api/v1/impound-processes/:processId/inspection/versions`**, gate `impound:inspect`: corrige quem tem essa permissão, ou seja, os perfis que vistoriam (gestão e admins e, nos perfis do legado, Operador de pátio, Liberação, Supervisor de pátio e os gestores de unidade), como no sistema velho, em que quem fazia a vistoria a corrigia (`D-DONO-1112-CORRIGE-VISTORIA-IGUAL-AO-VELHO`, 2026-12-11; o texto anterior dizia "gestão e admins"). A melhoria sobre o velho continua: versão nova, motivo obrigatório e autor, nada sobrescrito. O técnico de campo não tem `impound:inspect` e recebe `403` (Q6=A). Corpo: `{ "reason": string 5–500, "expected_version": inteiro ≥ 1, …campos do laudo a corrigir }` — os mesmos campos do `PUT` (`inspected_at`, `agent_name`, `bodywork_state`, `paint_state`, `tires_state`, `internal_objects`, `missing_equipment`, `odometer_km`, `door_count`, `manufacture_year`, `plate_condition`, `fuel_type`, `fuel_quantity`, `has_key`, `observations`, `signer_name`, `signature_status`, `signed_at`, em snake_case ou camelCase — os seis campos da Ficha de Avaliação `door_count`…`has_key` são opcionais e aditivos, B-LEG-M02-13a); `null` explícito limpa o campo, ausente mantém. A web envia `door_count` e `manufacture_year` como inteiros, `has_key` como booleano e `plate_condition`, `fuel_type` e `fuel_quantity` como strings.
  - `201 { data: { version, previous, inspection } }`: `version` é a versão nova (`state: "CORRECTION"`, `stateLabel: "Correção"`, `reason`, `authorId`, `previousVersionId`), `previous` é a versão corrigida e `inspection` é a projeção vigente já corrigida. Versão, projeção e o evento `INSPECTION` da cadeia de custódia (payload `{ inspectionId, versionId, version }`) são gravados na MESMA transação; a verificação da cadeia (`GET …/verify`) segue válida.
  - `400 IMPOUND_INVALID`: `inspection_correction_reason_required`, `inspection_correction_reason_invalid`, `inspection_correction_reason_too_short`, `inspection_correction_reason_too_long`, `inspection_expected_version_required`, `inspection_correction_empty` (nenhum campo do laudo), `inspection_correction_field_not_allowed` (placa ou placa confirmada não se corrigem por aqui), mais as validações de campo do `PUT`.
  - `409`: `inspection_not_completed` (vistoria aberta: use o `PUT`), `inspection_version_stale` (`expected_version` diferente da versão vigente — inclusive a perdedora de duas correções simultâneas, que se serializam pela trava `FOR UPDATE` do processo e pelo índice único `(tenant_id, process_id, version)`), `reception_inspection_incomplete` (a correção deixaria o laudo sem os dados mínimos).
  - `404`: processo inexistente ou de outra organização (uniforme), `inspection_not_found`.
- **Banco**: tabela só-inserção `impound_intake_inspection_versions` (gatilho `impound_intake_inspection_versions_block_mutation`), RLS `ENABLE + FORCE`, FKs compostas tenant-first `RESTRICT`; CHECK `impound_intake_inspection_versions_reason_chk` exige motivo de 5 a 500 em toda versão maior que 1.
- **Autoridade**: `tenant_id` vem do ator autenticado; campo homônimo no corpo não tem autoridade.
- **Allowlist**: o snapshot da versão traz o laudo e as fotos por `attachmentId`, `stage` e `position`; o laudo inclui os seis campos opcionais da Ficha de Avaliação (`doorCount`, `manufactureYear`, `plateCondition`, `fuelType`, `fuelQuantity` STRING, `hasKey` — B-LEG-M02-13a); nunca token, caminho, bucket, chave de storage, base64, bytes ou `tenant_id` externo. A auditoria `impound.inspection.corrected` leva só `{ version, versionId }` — nunca o texto do motivo.

#### 3.6.5 Vistoria de coleta e de entrega pela web — exceção com justificativa

Contrato `checklist_collection_web@2026-12-29.d15colsrv` (D-DONO-2912-VISTORIA-DE-COLETA-PELA-WEB e D-DONO-2912-VISTORIA-COLETA-WEB-TRES-REGRAS). A coleta e a entrega no destino são vistorias do guincheiro no app; pela web só o **Gestor de unidade para cima** as escreve, e sempre com justificativa obrigatória de por que não foi feita no local. **O servidor decide em TODA porta de escrita** (sync, multipart, assinatura, marcador, concluir, cancelar, reabrir). O trabalho do app e a fila offline antiga nunca são recusados nem perdidos.

- **Classificação da exceção** (predicado único `isCollectionExceptionRun`): as fases explícitas `collection` e `delivery` são exceção; `custody_yard` e `custody_exit` conservam as regras de custódia. Sem fase específica (`null` ou `generic`, inclusive o vínculo antigo da OS por `checklistId`), a exceção usa o tipo do modelo congelado na criação (`execution_template_type` = `towing_collection` ou `towing_delivery`). Sem evidência congelada, preserva-se o comportamento anterior. A classificação jamais consulta o modelo atual nem altera os registros existentes.
- **Permissão e perfil** A escrita de exceção exige simultaneamente papel elegível e a chave efetiva `checklist_runs:execute_collection_exception` (catálogo + migração 20270111040000 com grants): super_admin, platform_admin e tenant_admin herdam por construção; manager e Gestor de unidade (`legacy_unit_manager`) recebem explicitamente. **Não recebem**: Gestor de unidade — autoridade (`legacy_unit_authority_manager`), Supervisor de pátio (`legacy_yard_supervisor`, só consulta), e os papéis de campo (técnico/technician). Migração exige paridade de RBAC (catálogo em código E tabela `permissions`/`role_permissions`).
- **`POST /api/v1/mobile/checklist-runs/:runId/collection-justification`** — rota única de gravar o motivo. Porta: `checklist_runs:update` **ou** `checklist_runs:execute_collection_exception`. Corpo `{ "reason": string (5–500 após trim) }`; o servidor exige execução em fase de exceção, campo ainda gravável (não `pending_acknowledgement`) e o papel de exceção (`canExecuteCollectionException`). Repetição idêntica do mesmo autor devolve `200` com o registro existente (`recorded:false`); primeira gravação responde `201`. Texto/autor diferente depois de gravado → `409 COLLECTION_JUSTIFICATION_RECORDED` / `collection_justification_conflict` (primeiro registro vence; trio imutável no banco por CHECK+trigger). Vistoria não-exceção → `409 COLLECTION_JUSTIFICATION_NOT_APPLICABLE`; papel sem a chave de exceção numa fase de exceção → `403 COLLECTION_EXECUTION_PERMISSION_REQUIRED`.
- **Criação pela web**: a vistoria nasce vazia com a justificativa de 5 a 500 caracteres (após remover espaços das pontas). Sem motivo → `409 COLLECTION_JUSTIFICATION_REQUIRED`. O formulário envia `clientActionId` (UUID). Repetir a ação com os mesmos dados devolve a mesma vistoria sem repetir criação, auditoria ou medição. Usar a mesma ação com outro modelo, vínculo ou motivo → `409 collection_start_conflict`. A chave é própria da organização e do ator. O caminho externo de criação (`POST /mobile/checklist-runs`, `checklist.run_create`) só re-exige `checklist_runs:create` quando a criação é avulsa; a provisão interna do despacho (custódia etc.) não passa por essa chave.
- **Escritas subsequentes** (PATCH, complete, divergence, acknowledgement, markers, attachments, sync): não-exceção segue a chave por ação de hoje; exceção em fase de coleta/entrega exige `checklist_runs:execute_collection_exception` (papel de gestão) — o técnico de campo atribuído à OS continua passando pelo ramo de campo. Sem justificativa gravada (e sem `reopened_from_run_id`), a escrita posterior → `409 COLLECTION_JUSTIFICATION_REQUIRED`.
- **Projeção de detalhe** (`GET /api/v1/mobile/checklist-runs/:runId/comparison`): o `run` traz `role`, `isCollectionException`, `phaseUnidentified` (quando não há fase específica nem tipo congelado) e `collectionJustification: null | { reason, justifiedByName, justifiedAt }`. O nome funcional vem da mesma organização, ou é nulo se o autor não puder ser identificado. A lista enxuta (`toChecklistRunDto`) e o app antigo continuam sem essas chaves (mesmo tratato do `role` em B-SAN3-14).
- **Dossiê** (`GET /api/v1/impound-processes/:processId/checklist-runs`): cada versão da vistoria projeta `collectionJustification: null | { reason, justifiedByName, justifiedAt }` — a prova de que a versão foi feita pela web com motivo, sem novo salto de cadeia.
- **Autoridade e isolamento**: `tenant_id` vem da claim; corpo homônimo não tem autoridade. Vistoria de outra organização, fora do alcance de pátio/OS/custódia ou inexistente → `404 CHECKLIST_RUN_NOT_FOUND` uniforme. Auditoria nova `checklist_run.collection_justification_recorded` (quem escreveu o quê, na mesma transação).

### 3.7 Dashboard

Fonte: `src/modules/dashboard/dashboard.routes.ts`.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/dashboard/summary` | `dashboard:read` | Agregados operacionais do painel (computados no backend). **B-WO-LEITURA (item 71):** escopo de leitura do técnico de campo (§3.5, "Escopo de leitura"): para o papel de campo, as contagens de OS, a lista crítica e os eventos recentes são só das OS dele (`D-WO-LEITURA-PAINEL-ESCOPADO`); o cadastro (clientes, viaturas, equipes, serviços) não muda; sem a dependência de escopo, 503 `DASHBOARD_SCOPE_UNAVAILABLE`. Para quem tem papel de campo: só as OS dele (contagens, lista crítica, eventos), também quando acumula suporte, estoque, financeiro, visualizador ou auditor; a organização inteira só com um papel que alarga a leitura (administrador, gestor, operador ou operação de campo). |

| GET | `/api/v1/patios/dashboard/summary` | `impound:read` **e** `impound:read_dashboard` | Painel operacional dos pátios + estatísticas por período (`startDate`/`endDate`, opcional `indicator`, `type=situation`, `yardId` e `format=csv|xlsx`). Com período, os agregados respeitam o recorte canônico do ator (organização/filial/pátio/autoridade) e `yardId`: pátio inexistente, de outra organização ou fora do alcance responde 404 uniforme; UUID inválido, 400 `invalid_yard_id`; `yardId` sem as duas datas, 400 `period_required`; uma data só, 400 `period_incomplete`. `finance`/`inventory`/`support` não recebem e a tela exige as duas chaves. `activeProcesses` = `totalProcesses` menos a fase `CLOSED`. |

### 3.8 Cadastros & Comercial

Fontes: `customers/`, `vehicles/`, `suppliers/`, `service-catalog/`, `price-tables/`,
`service-quotes/` (+ `service-quote-items/`), `tags/`, `vehicle-types/`, `document-types/`, `pois/`, `operator-profiles/`.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET/POST/GET:id/PATCH:id | `/customers` | `customers:read`/`create`/`update` | Clientes (+ CRUD padrão). A lista recebe `search`, `is_active`, `id`, `city`, `state`, `without_document`, `without_phone`, `sort=name\|location\|status`, `direction=asc\|desc`, `limit` (1–100) e `offset`. Cidade ou UF vazia seleciona cadastros sem aquele campo. Linhas e `pagination.total` usam o mesmo recorte e os mesmos filtros antes de paginar. `summary=true` inclui `summary={active,inactive,noDocument,noPhone,locations:[{city,state,count}]}` sobre todo o resultado filtrado. |
| GET/POST/GET:id/PATCH:id | `/vehicles` | `vehicles:read`/`create`/`update` | Veículos (+ CRUD padrão). |
| GET/POST/GET:id/PATCH:id | `/suppliers` | `suppliers:read`/`create`/`update` | Fornecedores (+ CRUD padrão). Recorte por vínculo explícito (B-LEG-M09-03a-v): lista, total, detalhe e PATCH só alcançam o prestador visível ao ator; invisível = 404 indistinguível. Campo aditivo `accessScopes` (`[{type: BRANCH\|YARD\|AUTHORITY, resourceId}]`): omitido preserva, presente é o conjunto desejado do subconjunto que o ator gere por concessão explícita (fora do alcance é preservado); `[]` revoga logicamente. POST de quem não tem ORGANIZATION exige ≥ 1 vínculo (422 `access_scope_required`); alvo fora do alcance → 403 `access_scope_forbidden`; alvo inexistente ou de outra organização → 404 `access_scope_target_not_found`; formato inválido → 400 `invalid_access_scopes`. Motorista vinculado vê só o próprio prestador, não cria (403) nem envia `accessScopes` (403). Sem permissão nova. O GET da lista aceita também `financial_titles:create`; sem a leitura do cadastro, a resposta traz só identificador, nome e situação e a busca olha só o nome. |
| GET/POST/GET:id/PATCH:id | `/service-catalog` | `service_catalog:read`/`create`/`update` | Catálogo de serviços (+ CRUD padrão). `freeAllowance`/`free_allowance` e `quantityCap`/`quantity_cap` são quantidades opcionais não negativas, com até 6 casas; a resposta usa camelCase. Zero em `quantityCap` significa sem limite. Ao desativar um serviço referenciado como diária, o PATCH retorna 409 `SERVICE_CATALOG_CONFLICT`, razão `service_used_as_daily`, com `error.details.profiles: [{name, active}]`. A lista inclui perfis ativos e inativos. Troque o serviço de diária dos perfis antes de desativá-lo. |
| GET/POST/GET:id/PATCH:id | `/price-tables` | `price_tables:read`/`create`/`update` | Tabelas de preço (+ CRUD padrão). O POST exige `valid_from` ou `validFrom` e `scope` (`PUBLIC_AGREEMENT` ou `PRIVATE_CONTRACT`). `valid_to` pode ficar aberto. As datas fornecidas devem trazer dia civil válido `AAAA-MM-DD`. A omissão obrigatória retorna 400 `PRICE_TABLE_INVALID` / `required_field`; data inválida ou escopo inválido retornam `invalid_validFrom`, `invalid_validTo` ou `invalid_scope`, sem criar rascunho. |
| GET/POST/GET:id/PATCH:id | `/service-quotes` | `service_quotes:read`/`create`/`update` | Cria e completa com placa, modelo, cor, proprietário, pátio, origem e destino. |
| PATCH | `/service-quotes/:id/status` | `service_quotes:update` | Anula o orçamento com `status: "void"`. |
| POST | `/service-quotes/:id/approve` | `service_quotes:approve` | Aprova a versão indicada em `expected_version` e cria a OS com os dados gravados. |
| POST | `/service-quotes/:id/reject` | `service_quotes:approve` | Recusa a versão indicada em `expected_version`. Exige `reason` (até 500 caracteres). |
| GET | `/service-quotes/options/work-order-yard?work_order_id=<id>` | `service_quotes:create` ou `service_quotes:update` | Retorna os campos `yardId` e `yardName` do pátio efetivo. |
| POST | `/service-quotes/:id/share` | `service_quotes:update` | Compartilha orçamento. |
| GET/POST/PATCH/DELETE | `/service-quotes/:serviceQuoteId/items` (+ `/:itemId`) | `service_quotes:read`/`create`/`update` | Itens do orçamento. |
| GET/POST/GET:id/PATCH:id | `/tags` | `tags:read`/`create`/`update` | Tags (+ CRUD padrão). |
| GET/POST/GET:id/PATCH:id | `/vehicle-types` | `vehicle_types:read`/`manage` | Tipos de veículo (cadastro com categoria fixa MOTORCYCLE/CAR/TRUCK; name natural key → 409 duplicate_name; desativação lógica via is_active). |
| GET/POST/GET:id/PATCH:id | `/document-types` | `document_types:read`/`manage` | Formas de pagamento (cadastro com meio fixo cash/pix/boleto/card/transfer/check; short_name natural key [tenant_id, short_name] → 409 duplicate_short_name; desativação lógica via is_active). |
| GET/POST/GET:id/PATCH:id | `/pois` | `pois:read`/`create`/`update` | Pontos de interesse (mapa) (+ CRUD padrão). |
| GET/POST/GET:id/PATCH:id | `/operator-profiles` | `operator_profiles:read`/`create`/`update` | Perfis de operador de campo (CNH/consentimento) (+ CRUD padrão). Na criação, `user_id`, `full_name` e `phone` são obrigatórios. A leitura da lista aceita também `commissions:settle`; sem `operator_profiles:read` a resposta traz só `{id, userId, fullName, isActive}`, a busca olha só o nome e `has_consent` não tem efeito. Detalhe, criação e alteração não mudam. |

### 3.9 Frota

A lista de multas devolve também `summary={count,totalValor,dueSoonCount,byStatus,byAgency}` sobre o conjunto filtrado antes de `limit`/`offset`. `totalValor` e os valores por órgão são textos decimais de duas casas, somados no servidor. A tela envia busca, viatura e ativo/inativo para esse recorte; os controles locais da janela não recalculam o resumo. A leitura Prisma mantém itens e resumo na mesma visão transacional.

`GET /fines` aceita `search` também por placa da viatura, modelo, nome do condutor (`User`) e nome do profissional responsável. A organização do ator restringe cada relação e a consulta de nomes; o mesmo predicado é aplicado a itens e `pagination.total` antes de `limit`/`offset`. A busca da barra lateral usa esse contrato e mantém `q` no endereço ao abrir a linha. Nenhuma permissão nova.

Conferência de despesas antigas de frota (B-FROTA-INTERLIGADA).

| Rotas | Permissões comuns a GET e POST |
|---|---|
| `GET` e `POST /api/v1/fines/payable-review` | `fines:read` + `screen:fleet.fines` |
| `GET` e `POST /api/v1/fuel-logs/payable-review` | `fuel_logs:read` + `screen:fleet.fuel` |
| `GET` e `POST /api/v1/maintenance-orders/payable-review` | `maintenance_orders:read` + `screen:fleet.maintenance` |

As seis rotas exigem Financeiro habilitado e alcance de organização inteira. GET lista os custos pendentes com `limit` e `offset` e devolve `{data:{items,nextOffset}}`. POST também exige `financial_titles:create` e recebe `{items}` com 1 a 100 itens distintos, mantidos exatamente como na conferência. O retorno é `{data:[{id,titleId}]}`. Alteração do custo ou divergência do título já vinculado retorna 409.

`POST /api/v1/expense-reports/:reportId/manager-approval` exige `expense_report:read` e `expense_report:approve_manager`. Só aprova relatório enviado de outra pessoa que o gestor pode administrar. Repetição da aprovação devolve o mesmo relatório em `data`. Fora do alcance recebe 404, aprovação própria recebe 403 e outro estado recebe 409.

Avaliação do relatório pelo Financeiro (`expense-report-review@2026-12-30`). As três rotas exigem `expense_report:read`, valem no pátio da OS do relatório e devolvem o relatório em avaliação:

| Método e caminho | Permissão | Corpo | Efeito |
|---|---|---|---|
| `POST /api/v1/expense-reports/:reportId/return` | `expense_report:return` | `{reason}` | Enviado ou aprovado pelo gestor volta ao autor (`returned`). O gestor também devolve, no alcance dele sobre a pessoa. |
| `POST /api/v1/expense-reports/:reportId/rejection` | `expense_report:reject` | `{reason}` | Encerra o relatório (`rejected`). |
| `POST /api/v1/expense-reports/:reportId/finance-approval` | `expense_report:approve_finance` | `{dueDate}` | Depois da aprovação do gestor, grava `approved_finance` e uma conta a pagar (`source_type=expense_report`) no valor do reembolso. Repetir não cria outra. Sem reembolso, não há conta nem vencimento. |

`GET /api/v1/expense-reports/:reportId?view=review` acrescenta ao relatório `employeeName`, `lastDecision`, `reimbursement` e `actions` (o que quem consulta pode fazer agora). `GET /api/v1/expense-reports?view=field` aceita `category` (`fuel`, `maintenance`, `damage`, `other`) e `report_status` (`submitted`, `approved_manager`, `approved_finance`, `returned`, `rejected`) e devolve `summary` com a quantidade de gastos por situação. `GET /api/v1/expense-reports?view=own` devolve só os relatórios de quem consulta, mesmo para quem lê todos, com `id`, `status`, `submittedAt`, `updatedAt` e `lastDecision` (`decision`, `reason`, `decidedAt`, sem o nome de quem avaliou); aceita `report_ids` com até 50 identificadores separados por vírgula (400 `invalid_uuid` ou `too_many_report_ids`). Motivos: `reason_required`, `due_date_required`, `invalid_due_date` (422), `manager_approval_required`, `status_not_decidable` (409), `self_approval_forbidden`, `module_not_enabled` (403).

Retirada de gasto pelo autor (`expense-item-withdraw@2026-12-30`): ação `expense_item.withdraw` em `POST /api/v1/mobile/sync/expense-actions`, com `report_id`, `item_id` e `reason` (até 500 caracteres). Só o autor retira, e só de relatório `returned`. A linha, o comprovante e o motivo ficam; o gasto sai dos totais e passa de `items` para `withdrawnItems`, com `withdrawal: {reason, withdrawnAt}`. `withdrawnAmount` traz a soma dos retirados, feita no servidor (0 quando não há); ela não entra em `totalAmount`. Na mesma transação, o abastecimento, o dano ou a ordem que nasceu do gasto é inativado e a conta dele é cancelada. Repetir a mesma chave devolve o mesmo resultado com `replayed: true`. Recusas, sem mudar nada: 400 `reason_required`; 403 `author_only`; 404 `not_found`; 409 `status_not_withdrawable`, `item_already_withdrawn`, `fleet_effect_advanced` (a Frota ou o Financeiro já deu andamento) e `period_closed`. Relatório só com gastos retirados não é reenviado: 422 `empty_report`. O registro da Frota que nasceu do gasto retirado não volta a valer: `is_active: true` em `PATCH /fuel-logs/:id`, `/damages/:id` ou `/maintenance-orders/:id` responde 409 `expense_withdrawn`.


Fontes: `fuel-logs/`, `maintenance-orders/`, `fines/`, `insurance-policies/`, `damages/`.

Em `GET /financial-titles`, o filtro opcional `source_group=fleet` seleciona as origens `fuel_log`, `maintenance_order`, `fine` e `insurance_policy`. Combina-se com os outros filtros e com `view`, antes da paginação e dos totais. Um grupo textual desconhecido devolve recorte vazio.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET/POST/GET:id/PATCH:id | `/fuel-logs` | `fuel_logs:read`/`create`/`update` | Abastecimentos (+ CRUD padrão) **B-FROTA-INTERLIGADA F0a (contrato `fuel_log_replay@2026-12-23.b-frota-interligada-f0a`):** o POST aceita `client_action_id` (UUID, opcional; também `clientActionId`). Primeiro envio: `201 {data}`. Mesma chave, mesma pessoa e mesmos dados: `200 {data, replayed: true}` com o abastecimento já gravado, sem linha, baixa de estoque nem auditoria novas. Mesma chave com qualquer dado ou pessoa diferente: 409 `client_action_conflict`, sem dado do outro lançamento. A comparação é do pedido normalizado; a chave vale na organização inteira e não volta na resposta. Chave malformada: 400 `invalid_uuid`. Sem chave, cada envio é um abastecimento. Abastecimento e baixa (ou devolução) do estoque são um ato só: se um falha, nenhum fica. Reativar um abastecimento cujo combustível já voltou ao tanque: 409 `stock_baixa_reversed` (lance um novo abastecimento). Estoque ocupado: 503 `stock_busy`, nada gravado. Todo POST novo exige `operator_id` (ou `operatorId`) de pessoa ativa no alcance da organização. Omissão retorna `422 fuel_operator_required`. O reenvio idêntico de lançamento legado continua a devolver o lançamento gravado. |
| GET/POST/GET:id/PATCH:id | `/maintenance-orders` | `maintenance_orders:read`/`create`/`update` | Ordens de manutenção. Lista, detalhe, edição e itens seguem o pátio de base da viatura: cada pessoa vê as das viaturas do seu alcance, as das que ainda não têm base e as que ela mesma abriu; a de outro pátio responde o mesmo 404 da inexistente. O POST só aceita viatura do alcance ou ainda sem base; a de outro pátio responde o mesmo 400 `invalid_vehicle_reference` da inexistente. O POST exige uma oficina ou prestador, pelo nome em `supplier` ou pelo vínculo válido em `supplier_id`/`supplierId`. Ausência retorna 422 `creation_requirement_missing` com `field: "workshop"`. Informe também `cost` (reais, aceita zero) ou `budget_due_date`/`budgetDueDate` (data de calendário `YYYY-MM-DD` para orçamento). Ambos ausentes retornam 422 `maintenance_budget_required`. Ambos presentes retornam 422 `maintenance_budget_conflict`. O prazo é devolvido em `budgetDueDate`. |
| GET | `/maintenance-orders/odometer-suggestion` | `maintenance_orders:read` | Sugestão de odômetro. Viatura fora do alcance da pessoa responde o mesmo 400 `invalid_vehicle_reference` da inexistente. |
| GET/POST/PATCH/DELETE | `/maintenance-orders/:id/items` (+ `/:itemId`) | `maintenance_orders:read`/`create`/`update` | Itens da manutenção. No POST, `client_action_id` é um UUID opcional para reenvio. A primeira gravação retorna 201; repetir a mesma chave com a mesma pessoa e conteúdo retorna 200 com o mesmo item. Reutilizar a chave com outra pessoa ou conteúdo retorna 409 `client_action_conflict`. A chave não é incluída na resposta. Na persistência em banco, item e baixa de estoque são gravados na mesma transação; excluir o item e devolver a baixa também. |
| GET/POST/GET:id/PATCH:id | `/fines` | `fines:read`/`create`/`update` | Multas (efeito de domínio → desconto). Lista, total, detalhe, edição e `/payable` seguem o pátio de base da viatura: cada pessoa vê as das viaturas do seu alcance, as das que ainda não têm base e as que ela mesma lançou; a de outro pátio responde o mesmo 404 da inexistente. O POST com viatura fora do alcance responde 400 `invalid_vehicle_reference`. Na criação, informar condutor (`driverId`) ou perfil responsável (`responsibleOperatorProfileId`). |
| GET/POST/GET:id/PATCH:id | `/insurance-policies` | `insurance_policies:read`/`create`/`update` | Apólices de seguro. `PATCH` que cancela, desativa ou muda o valor de apólice com parcelas a pagar exige alcance ao pátio que a viatura tinha no início da vigência; fora dele, `404` igual ao de apólice inexistente e nada muda. |
| GET/POST/GET:id/PATCH:id | `/damages` | `damages:read`/`create`/`update` | Danos. `POST` exige declarar quem estava com a viatura — `responsible_operator_profile_id` OU `in_garage: true` (nenhum → 422 `driver_choice_required`; os dois → 422 `driver_choice_conflict`); `in_garage` com valor/parcelas/1º desconto → 422 `discount_requires_driver`. Salvar com motorista grava a PROPOSTA (`discount_status: pending`) e não lança no extrato. O POST também exige `work_order_id` (ou `workOrderId`) de uma OS da organização. Lista, total, detalhe, edição, decisão do desconto e anexos seguem o pátio de base da viatura, como as multas: a de outro pátio responde o mesmo 404 da inexistente. O POST com viatura fora do alcance responde 400 `invalid_vehicle_reference`, salvo quando a OS informada é visível à pessoa e usa essa mesma viatura (viatura emprestada). |
| POST | `/damages/:damageId/discount-decision` | `damages:approve_discount` + `screen:fleet.damages` + gestão do responsável | `{ client_action_id, decision: "charge"\|"waive", amount?, installment_total?, first_due_date?, reason? }` | `200 { data: <DamageDto>, statementDebit: <agregado \| null> }` (`charge` lança o débito parcelado na mesma transação da decisão e `waive` exige `reason` e dispensa o débito) | `400 client_action_id_required` · `400 invalid_discount_decision` · `400 invalid_responsible_amount` (não-número) · `400 invalid_responsible_installment_total` · `400 invalid_responsible_first_due_date` · `403 target_not_manageable` · `403 damage_discount_self_approval` · `403 damage_discount_own_debit` (além do 403 de permissão/rota) · `404 not_found` (inclusive dano de outra organização ou responsável fora da vista) · `409 damage_inactive` · `409 damage_discount_not_pending` · `409 client_action_conflict` · `422 discount_terms_required` · `422 damage_total_required` · `422 responsible_amount_exceeds_total` · `422 invalid_responsible_amount` (≤ 0) · `422 discount_reason_required` |
| GET/POST/GET/DELETE | `/damages/:damageId/attachments` (+ `/:attachmentId/download`, `/:attachmentId`) | `damages:read` / (`create`\|`update`) | Evidências do dano (termo de ciência). |

**Alcance do responsável (B-SEG-USUARIO-ALVO B2b).** Em `POST /fines`, `POST /damages`, `PATCH /fines/:fineId` e `PATCH /damages/:damageId`, responsável fora da vista ou ausente dá `400 invalid_operator_profile_reference`. Visível sem gestão dá `403 target_not_manageable` (`FINE_FORBIDDEN` ou `DAMAGE_FORBIDDEN`). Trocar ou remover exige gestão do atual. Dano proposto só gera débito após aprovação.

Na lista e no detalhe da Frota, `elapsedHours` é o intervalo em horas entre `fueledAt` e o abastecimento imediatamente anterior da mesma viatura, incluindo entradas do RDV. O histórico completo ancora o cálculo mesmo quando a lista está filtrada. O primeiro abastecimento retorna `null` e dois no mesmo instante retornam `0`. O intervalo continua disponível quando o odômetro impede calcular distância e consumo. Sem o módulo Frota, o item do RDV fica no relatório de despesa sem essas métricas.

**Abastecimentos do RDV no Financeiro.** `GET /expense-reports?view=fuel` exige `expense_report:read` e devolve `{items, pagination}`. Cada linha corresponde a um item de combustível do RDV e traz `id`, `reportId`, `spentAt`, `amount` na moeda indicada em `currency` e `yardId`. A consulta funciona com ou sem Frota. Ordena por data do gasto decrescente e ID crescente, com filtro e contagem antes da paginação. O filtro opcional `yard_id` usa o pátio gravado na OS do relatório, cruzado com o alcance financeiro da sessão. O leitor restrito vê apenas os seus pátios. A leitura de toda a organização inclui registros sem pátio, com `yardId: null`. As mesmas despesas continuam no RDV, e esta leitura não lança conta nem baixa.

**Resumo de abastecimentos.** `GET /fuel-logs/summary` exige `fuel_logs:read` e `screen:fleet.fuel`. Usa a organização da sessão e os filtros `vehicle_id`, `from` e `to` inclusivos, `is_active` e `search` em posto ou observações. Agrega todo o recorte antes da paginação. `data` traz `totalValueCents`, `liters`, `averagePricePerLiter`, `byMonth`, `byVehicle`, `byStation` e `byPaymentMode`. Cada grupo traz os mesmos totais e a chave de agrupamento. A média é nula quando o volume é zero.

**Abastecimento e conta — F1 (servidor).** `POST` e `PATCH /fuel-logs/:id` aceitam `payment_mode`/`paymentMode` (`on_account`, `paid_now`, `fleet_card`, `internal`) e `payment_due_date`/`paymentDueDate` (data civil `AAAA-MM-DD`); os DTOs expõem `paymentMode` e `paymentDueDate`. Sem forma, posto externo usa `on_account` e tanque próprio usa `internal`; a combinação incompatível retorna 422 `payment_mode_station_conflict`. `expense_report` e `not_informed` são reservados ao servidor (400 `invalid_payment_mode` no corpo); não é permitido mudar pela Frota a forma de um gasto originado no RDV (409 `fuel_payment_mode_reserved`). Sem vencimento, usa-se a data do abastecimento; `paid_now` vence no dia e não registra pagamento nesta fatia.

Com o módulo financeiro habilitado, um abastecimento externo ativo e com valor positivo gera uma conta a pagar na mesma unidade do gasto; abastecimento interno e originado do RDV não geram essa conta. Correções de valor, favorecido, data e vencimento acompanham a conta; desativar retira a conta e reativar gera outra. O lançamento registra o autor e usa descrição neutra, sem veículo ou motorista. Se houver pagamento, abatimento ou cheque pendente, uma alteração financeira retorna 409 `fleet_cost_already_paid`; mês antigo ou novo fechado retorna 422 `period_closed`, sem alteração. Ajustar apenas observação não cria conta ausente nem exige reabrir o mês. Reenvio com a mesma chave não cria outra conta; forma e vencimento participam da comparação.

**Cartão da frota, faturas e pátio da conta — F3 (contrato `fleet_cards@2026-12-30.b-frota-interligada-f3`).** A conta a pagar da Frota nasce com o pátio de base que a viatura tinha no dia do gasto (dia civil de São Paulo); viatura sem base naquele dia gera conta sem pátio, visível só a quem alcança a empresa inteira. Trocar a base depois não muda conta existente. `GET /fuel-logs`, `/fuel-logs/summary` e `/fuel-logs/:id` e o `PATCH` seguem o alcance da pessoa pelo pátio de base da viatura; fora dele, 404 uniforme. Quem lançou vê o próprio lançamento, e viatura sem base aparece para todos com a permissão.

| Rota | Permissão | Resposta |
|---|---|---|
| `GET /fleet-cards` | `screen:finance.payables` + (`financial_titles:read` ou `financial_payables:read`) | `{items, canManage}` |
| `POST /fleet-cards` · `PATCH /fleet-cards/:fleetCardId` | `financial_accounts:create` · `financial_accounts:update`, com alcance da empresa inteira (403 `organization_scope_required`) | `{data}` |
| `GET /fleet-cards/options?fueled_at&fleet_card_id` | `fuel_logs:read` + `screen:fleet.fuel` | `{items}` com `dueDate` da fatura em que a compra cai |
| `GET /fleet-cards/invoices?fleet_card_id&status&limit&offset` | como `GET /fleet-cards` | `{items, summary, pagination}`, valores em centavos; `status`: `open`, `overdue`, `paid` |
| `GET /fleet-cards/invoices/titles?fleet_card_id&due_date&yard_id&limit&offset` | como `GET /fleet-cards` | contas da fatura, no formato de `/financial-titles`; 404 `invoice_not_found` |

Corpo do cartão: `label`, `operator_name`, `last_digits` (até 4), `closing_day`, `due_day` (1 a 31; mês curto usa o último dia) e, no `PATCH`, `is_active`. Nunca há número de cartão: sequência que pareça um é recusada com 422 `card_number_forbidden`; apelido repetido, 409 `duplicate_fleet_card`. Em `POST` e `PATCH /fuel-logs`, `payment_mode: "fleet_card"` pede `fleet_card_id`/`fleetCardId` (422 `fleet_card_required`, `fleet_card_unavailable`, `fleet_card_mode_conflict`) e o vencimento é calculado pelo servidor: a compra do dia do fechamento ainda entra na fatura que fecha nele. Vencimento enviado diferente do calculado: 422 `fleet_card_due_date_mismatch`. Mudar a regra do cartão não altera conta já lançada; conta com pagamento não muda de cartão nem de data (409 `fleet_cost_already_paid`). Fatura = cartão + vencimento + pátio, e é paga por `POST /financial-title-settlement-batches`; conta sem pátio se paga uma a uma em Contas a pagar.

Na rota existente `POST /fuel-logs/:id/payable`, valor e favorecido vêm do abastecimento: valor divergente retorna 422 `payable_amount_mismatch`; conta ativa retorna 409 `source_already_launched`. A retirada de título gerido pela Frota retorna 409 `fleet_cost_linked`; edição financeira direta de valor, favorecido ou vencimento, cancelamento ou exclusão retorna 409 `title_owned_by_fleet`. Registros anteriores sem forma informada continuam legados. A autorização de Frota, Financeiro e organização continua a ser verificada no servidor.

**Desconto do dano — proposta × lançado (`D-DONO-1812-DANO-MOTORISTA-E-APROVACAO`).** O DTO do dano expõe `discountStatus` (`legacy`/`no_driver`/`pending`/`approved`/`rejected`), `discountProposedAmount`, `discountProposedInstallments`, `discountProposedFirstDueDate`, `discountDecidedBy`, `discountDecidedAt` e `discountDecisionReason`. `discountProposed*` é a PROPOSTA de quem registrou e não muda na aprovação; o valor, as parcelas e o 1º desconto DECIDIDOS (com ou sem ajuste) vivem só no extrato e saem em `statementDebit.totalAmount`, `statementDebit.installmentTotal` e `statementDebit.firstDueDate`. Nunca saem `discountDecisionActionId`, `tenant_id` nem `tenantId`. Cobrar e recusar exigem que o ator possa gerir o responsável, inclusive no reenvio. A verificação usa o alcance efetivo do bloco de responsáveis. Um responsável fora da vista retorna `404 not_found`, com a mesma resposta de dano inexistente. Um responsável visível que o ator não pode gerir retorna `403 target_not_manageable`. O servidor relê o alcance na transação antes de gravar. Reenviar a mesma decisão com o mesmo `client_action_id` devolve o estado atual sem criar outro débito.

### Recusas de cadastro e saída (motivos adicionais)

| Operação | Status e reason | Condição |
|---|---|---|
| `PATCH /users/:userId` e `PUT /users/:userId/access-scope` | `409 last_org_wide_admin` | Deve sobrar outro administrador com conta ativa, alcance de empresa inteira, senha própria e sem bloqueio de senha ou de segundo fator. Aplica-se à inativação, à retirada do perfil de administrador e à redução do alcance. |
| `PATCH /users/:userId` e `PUT /users/:userId/access-scope` | `503 user_edit_busy` | Contenção transitória no banco. A resposta inclui `Retry-After: 2` e orienta tentar de novo. |
| `POST /users` e `POST /users/access-grants` | `422 scope_type_not_allowed` | Alcance na criação diferente de empresa inteira, filial, pátio ou grupo de pátios (equipe e autoridade ficam para a edição). |
| `POST /users` e `POST /users/access-grants` | `422 scope_not_available` | Pátio ou filial indicada não disponível na organização. |
| `POST /users` e `POST /users/access-grants` | `422 cpf_required` / `422 cpf_invalid` | CPF ausente ou inválido. |
| `POST /users` e `POST /users/access-grants` | `409 cpf_already_used` | CPF de outra pessoa da mesma organização. Nada é gravado e a resposta não devolve o CPF. O mesmo CPF em outra organização é aceito. |
| `POST /suppliers` e cadastro rápido de fornecedor pelo título | `422 supplier_incomplete` | Falta documento ou contato (telefone ou e-mail). |
| `POST /suppliers`, `PATCH /suppliers/:supplierId` e cadastro rápido de fornecedor pelo título | `422 access_scope_requires_yard_or_branch` | Na criação, os vínculos informados não incluem pátio ou filial; na alteração, seria retirado o último vínculo. |
| `POST /impound-processes/:processId/judicial-exit` | `422 judicial_order_document_required` | Não há mandado guardado válido para esta passagem. |

### 3.9-bis Reboques — validade da autorização, renovação e retirada (B-FECHA-TRANSPORTE · F3a)

Fonte: `src/modules/provider-vehicles/`. Sem rota nova: as 4 rotas de hoje (`GET`/`POST /provider-vehicles`, `GET`/`PATCH /provider-vehicles/:vehicleId`, permissões `provider_vehicles:read`/`create`/`update`) ganham campos, filtro e regras.

**A validade é um DIA**, no fuso de negócio (São Paulo), e o último dia vale inteiro. **Sem data = não autorizado** (`NONE`): a situação `NONE` não é "sem vencimento" e não retira veículo.

| Método | Caminho | Permissão | Contrato |
|---|---|---|---|
| GET | `/provider-vehicles?authorization=valid\|expiring\|expired\|none` | `provider_vehicles:read` | Filtro por situação, no servidor e paginado (`limit`/`offset`, `pagination.total` da situação filtrada). Outro valor → `400` `PROVIDER_VEHICLE_FILTER_INVALID` reason `invalid_authorization_filter`. Cada item traz `authorizedUntil` e `authorizationStatus`. |
| GET | `/provider-vehicles/:vehicleId` | `provider_vehicles:read` | Traz `authorizedUntil` e `authorizationStatus`. |
| GET | `/provider-vehicles?authorization=CURRENT` | `provider_vehicles:read` | Seleciona veículos ativos com autorização vigente e vínculo com o transportador, no alcance de pátio e filial do ator. |
| POST | `/provider-vehicles` | `provider_vehicles:create` | Fornecedor, pátio e `authorizedUntil` são obrigatórios; ausência → `422 provider_vehicle_incomplete`. A data aceita `AAAA-MM-DD` ou o texto completo devolvido pelo DTO (`AAAA-MM-DDT23:59:59.999-03:00`), e representa o fim daquele dia em São Paulo. Data impossível, formato diferente ou valor não textual → `400 invalid_date`. |
| PATCH | `/provider-vehicles/:vehicleId` | `provider_vehicles:update` | Ver abaixo. Reboque de outra organização → `404` `PROVIDER_VEHICLE_NOT_FOUND`. **B-LIBERACAO-VERSAO (F2):** aceita `expected_authorized_until` (data ou `null`), comparado por DIA — ver bloco F1/F2 no §3.12. |

POST/PATCH de provider-vehicles, POST/PATCH de tow-drivers e POST de tow-drivers/from-user conferem a concessão efetiva de escrita dentro da transação. Uma retirada confirmada antes da releitura resulta em 403 branch_scope_forbidden para uma filial sem direito de escrita. Pátio atual ou de destino inativo ou inexistente retorna 404 yard_not_found, com o mesmo corpo aplicado ao pátio fora do alcance. A leitura mantém o recorte existente.

**B-LEG-M09-06, equipamento.** `POST` e `PATCH /provider-vehicles` aceitam `brand` e `model` (até 80) e `trailerPlate`/`trailer_plate` (a segunda placa, a do reboque; `plate` segue a do veículo que puxa), opcionais; a lista e o detalhe devolvem os três, `null` quando vazios. Ausente não mexe; vazio ou `null` limpa; placa fora do formato é `400 invalid_trailer_plate`. O proprietário é o vínculo `transporterPartyId`, já existente.

**B-LEG-M09-06, guincheiro.** `PATCH /tow-drivers/:driverId`: `usual_vehicle_id` nulo ou vazio retira o equipamento usual; equipamento de outro fornecedor é `422 supplier_mismatch` e desconhecido é `404 vehicle_not_found`, sem gravar nada. Mudar o fornecedor sem mandar equipamento solta o antigo na mesma gravação.

Na emissão versionada de autorização de transporte, a seleção do transportador sem autorização vigente e alcançável
retorna 422 `transporter_not_authorized`. Se a Party selecionada tiver mais de uma autorização elegível, a emissão
retorna 409 `transport_authorization_ambiguous`.

- **`authorizedUntil` na resposta:** o fim do dia da validade com o fuso explícito (`2026-12-28T23:59:59.999-03:00`) ou `null`; os 10 primeiros caracteres são o dia. Devolver ao `PATCH` esses 10 caracteres, ou o texto inteiro, não muda o dia.
- **`authorizationStatus`:** `NONE` sem data · `EXPIRED` se o dia da validade é anterior a hoje · `EXPIRING` de hoje até hoje + 2 · `VALID` no resto. Hoje = o dia de negócio (São Paulo) no relógio do servidor.
- **Transportador.** Lista e detalhe incluem `transporterPartyId` (UUID ou `null`). POST e PATCH aceitam `transporterPartyId` ou `transporter_party_id`; no PATCH, ausência preserva e `null` remove o vínculo. Os dois nomes escrevem a MESMA instrução: presentes os dois na mesma solicitação, só valores equivalentes depois do parser (o mesmo UUID, ou `null` em ambos) são aceitos; instrução divergente → `400` `PROVIDER_VEHICLE_INVALID` reason `transporter_conflicting_fields`, antes de persistir, e o vínculo atual permanece no cadastro. A pessoa deve pertencer à organização, não estar mesclada e ter o papel `AUTHORIZED_TRANSPORTER` vigente. Pessoa inexistente, de outra organização, mesclada, sem papel vigente ou removida durante a gravação resulta em `422 transporter_not_found`.
- **`PATCH` e a validade.** A data informada e a data esperada aceitam apenas `AAAA-MM-DD` ou o texto completo devolvido pelo DTO (`AAAA-MM-DDT23:59:59.999-03:00`), usando o dia de São Paulo. `authorizedUntil` (ou `authorized_until`) **ausente** não mexe nela · `null` ou texto vazio **tira a autorização** (o reboque passa a `NONE`) · data válida grava o fim daquele dia · data impossível, qualquer outro horário, número, objeto ou qualquer outro tipo → `400` `invalid_date` e a validade fica.
- **Renovar por 7 dias:** `renewAuthorization: true` grava o fim do dia de negócio de hoje + 7. Recusas, nesta ordem: junto com `authorizedUntil` (mesmo `null`) → `400` `renewal_conflicting_fields` · valor que não é booleano → `400` `invalid_boolean` · reboque inativo → `422` `renewal_vehicle_inactive` · sem validade gravada → `422` `renewal_without_authorization` (a primeira autorização exige informar a data) · dia da validade atual depois do dia novo (a renovação encurtaria; comparado por dia, nunca por instante) → `422` `renewal_not_due`.
- **Renovar sem atropelar:** a renovação só grava se a validade no banco ainda for a que ela leu (a comparação está no próprio `UPDATE`). Se outra pessoa mudou ou retirou a data nesse meio-tempo → `409` `PROVIDER_VEHICLE_CONFLICT` reason `renewal_stale`, mensagem em português, e nada é gravado. Renovar nunca encurta uma data maior.
- **Auditoria:** a renovação grava `provider_vehicle.authorization_renewed`, com metadados só `{ plate, kind }`. Os demais `PATCH` seguem `provider_vehicle.updated` / `provider_vehicle.deactivated`.
- **Subida:** esta fatia só vai para produção junto com o formulário novo da tela de Reboques (F5a), porque o formulário de hoje manda sempre todos os campos e, com a retirada pelo `null`, regravaria a data.

**Recusas de cadastro e alteração de reboque.** `422 provider_vehicle_incomplete`: cadastro sem fornecedor, pátio ou validade, ou tentativa de retirar fornecedor ou pátio já informados. `422 branch_yard_mismatch`: filial não corresponde ao pátio. `409 inactive_plate_duplicate`: já há reboque inativo com essa placa na organização, inclusive na troca de placa; reative-o. A placa é única na organização inteira, independentemente do fornecedor.

### 3.10 Estoque

Fonte: `inventory/inventory.routes.ts` (+ `cycle-count.routes.ts`).

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET/POST/GET:id/PATCH:id | `/inventory-items` | `inventory_items:read`/`create`/`update` | Itens de estoque (+ CRUD padrão). |
| POST | `/inventory-items/abc-recalculate` | `inventory_items:update` | Recalcula curva ABC. |
| GET | `/inventory-items/:itemId/custody-summary` | `inventory_items:read` | Resumo de custódia do item. |
| GET/POST | `/stock-movements` | `stock_movements:read` / `:create` | Movimentações de estoque. |
| POST | `/stock-movements/:movementId/reverse` | `stock_movements:create` | Estorna movimentação. |
| GET | `/stock-movements/:movementId` | `stock_movements:read` | Detalhe da movimentação. |
| GET/POST | `/cycle-counts` (+ `/:id`, `/:id/entries/:entryId`, `/:id/close`, `/:id/cancel`) | `cycle_counts:read` / `:create` | Contagens cíclicas de inventário. |
| GET | `/mobile/technician/stock` | `inventory.read` | B-SAN3-15a: o estoque sob a responsabilidade do **ator** (contrato abaixo). |

**Custo do estoque só para quem vê a empresa inteira (B-SEG-ORCAMENTO-ESTOQUE-PATIO, PR 1).** Quem é de um pátio ou de uma
filial entra em itens (lista, detalhe, criar, alterar), movimentos (lista, detalhe, entrada) e leitura da contagem, e vê as
quantidades. Para essa pessoa:

- `avgCost`, `purchasePrice`, `salePrice`, `unitCost` e `totalVarianceValue` vêm `null`, nunca zero, também nas respostas de
  gravação. `costsVisible` (no item e no topo da lista de itens) diz se os valores aparecem.
- Criar ou alterar item com preço ou custo no corpo, mesmo `null`: 403 `cost_fields_forbidden`, nada gravado.
- `POST /stock-movements` aceita só `entrada`; os outros tipos: 403 `organization_scope_required`.
- `consumption-ranking`, `custody-summary`, `abc-recalculate`, estorno e gravações da contagem: 403 `area_needs_whole_company`.
- Se o alcance não puder ser lido: 503 `access_scope_unavailable`, nada gravado.

**Critérios de criação.** `POST /purchase-orders` exige o pátio, com `purchase_orders:create` e `screen:fleet.purchase-orders`. `POST /yard-areas/:areaId/spots` exige classe de veículo explícita, inclusive quando o valor escolhido é `ANY`. Nos dois casos, critério ausente devolve HTTP 422 com `error.code` e `error.reason` iguais a `creation_requirement_missing` e `error.field` igual a `yard_id` ou `vehicle_class`.

**Saldo no recebimento de pedido de compra.** Em `POST /purchase-orders/:purchaseOrderId/receive`, ultrapassar o saldo de qualquer item devolve HTTP 422, `error.code: PURCHASE_ORDER_INVALID` e `error.reason: receipt_quantity_exceeded`. O pedido, os recebimentos, o estoque e os títulos ficam como estavam antes da tentativa.

`POST /yards/:yardId/areas` exige `yard:create` e o tipo explícito em `kind`. Tipo ausente, em branco ou inválido devolve HTTP 400 com `error.reason` igual a `invalid_kind` antes de criar a área.

**Pedido e cotação de compra: quem não vê o valor não muda o valor.** Em `PATCH /purchase-orders/:purchaseOrderId` e
`PATCH /purchase-quotes/:quoteId` com `items`, quando `costsVisible` é `false` para quem altera:

- `items[].id` identifica o item gravado. Sem `id`, o valor só pode ser herdado quando houver um item disponível com a
  mesma descrição normalizada e todos os itens gravados com essa descrição tiverem o mesmo valor. Se a associação for
  ambígua, a resposta é 409 `purchase_item_ambiguous`, sem gravar. Para mudar a descrição de um item, envie o `id`; sem ele,
  uma descrição nova cria outro item. Os ids mudam a cada `PATCH` com `items`: use os da última resposta.
- Item já gravado mantém o valor; quantidade e descrição podem mudar. `unit_value` ausente ou `null` é aceito; diferente do
  gravado: 403 `hidden_unit_value_forbidden`, nada gravado e sem o valor na mensagem.
- `id` que não está no rascunho, ou repetido: 409 `item_not_in_draft`, nada gravado.
- Item novo exige `unit_value`, como na criação (sem ele, 422 `money_must_be_string`). Item fora da lista é removido.
- Para quem vê a empresa inteira nada muda: `items[].id` é ignorado e `unit_value` é obrigatório.

**Estoque do técnico (`technician_stock@2026-11.b-san3-15a`, B-SAN3-15a, plano `plano-B-SAN3-15-v2.md` §2.1):**
- A custódia é escolhida pelo **servidor**, pelo ator autenticado (organização e usuário do token); query, corpo e cabeçalho de usuário são ignorados. Com token, o `X-Tenant-Id` não troca a organização. Ator com cadastro de profissional **ativo** → a custódia profissional dele (`kind: "professional"`, `label` = nome do profissional); ator **sem** cadastro ativo e com papel `tenant_wide` (o gerente; Pergunta 5 (a), resposta do dono de 11/11) → a BASE (`kind: "base"`, `label: "Base da organização"`); qualquer outro ator → `custody: null`, `items: []` (vazio honesto, 200).
- Resposta: `{ data: { custody: { kind, label } | null, items: [{ itemId, sku, name, unit, available }], generatedAt } }`. Só itens **ativos** com saldo **> 0** na custódia; `available` é número (decimal). Nunca leva `tenant_id`, id de perfil, ids de custódia nem custo (§2.8).
- `403` sem `inventory.read` (`finance`, `support`, `field_dispatcher`). Falha ao consultar o cadastro de profissional (que não seja "não há cadastro") → `503 STOCK_UNAVAILABLE custody_lookup_unavailable`, com texto neutro, nunca `custody: null`.
- Custódia de viatura não se resolve pelo ator (`P-SAN3-15-CUSTODIA-VIATURA`).

### 3.11 Financeiro

Fontes: `financial-accounts/`, `financial-titles/` (+ `payable-source.routes.ts`),
`financial-entries/`, `financial-period-closes/`, `cheques/`, `financial-summary/`,
`financial-yard-stamps/`, `commissions/`, `expense-management/`, `professional-statements/`.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET/POST/GET:id/PATCH:id/DELETE:id | `/financial-accounts` | `financial_accounts:read`/`create`/`update` | Contas financeiras (caixa/banco). Na criação com `kind=bank`, informar `bank`, `agency` e `number`. B-LEG-M04-04 (F2): no `PATCH /:id`, `opening_balance` e `currency` só mudam enquanto a conta nunca teve lançamento; qualquer lançamento já gravado (ativo, estornado, estorno ou apagado logicamente) → `422 FINANCIAL_ACCOUNT_UNPROCESSABLE` `reason: account_has_movements`, mensagem `Account has movements: correct the opening balance with an adjustment entry.`, nada gravado. Nome e dados cadastrais seguem editáveis; a correção do saldo é por lançamento avulso de ajuste (`POST /financial-entries`). Conta inexistente, de outra organização ou inativa → 404 antes do 422. `DELETE /:id` de conta ligada a pátio ativo → `409 ACCOUNT_IN_USE_BY_YARD` `reason: account_in_use_by_yard`, nada gravado. |
| PUT | `/financial-accounts/:financialAccountId/yards` | `financial_accounts:update` | **B-J4 (f4).** Substitui, de uma vez, os pátios ligados à conta. Corpo `{ yardIds: uuid[] }` (até 100; lista vazia desliga todos; repetir o mesmo conjunto não muda nada). Resposta com `id`, `yardIds` (só os pátios que o usuário alcança) e `hasMoreYards` (há outros fora do alcance dele). Quem é restrito só mexe nos pátios dele: os demais vínculos ficam intactos. Conta ou pátio inexistente, de outra organização ou fora do alcance → 404 (`account_not_found` · `yard_not_found`). `409` `yard_receiving_account_linked` ao tirar pátio cujo cadastro usa esta conta e `409` `cash_session_open` ao tirar pátio com caixa aberto nela; nada é gravado. `400` `required_field` · `invalid_yard_ids`. A lista e o detalhe da conta também trazem `yardIds` e `hasMoreYards`. |
| GET/POST/GET:id/PATCH:id/DELETE:id | `/financial-titles` | `financial_titles:read`/`create`/`update`/`delete` **ou** a chave do lado (`financial_receivables:*` / `financial_payables:*`) | Títulos (a receber/pagar). B-LEG-M04-02a: excluir tem chave própria e o lado do título é cobrado no serviço (contrato abaixo). Na lista comum, `search` aplica ao recorte antes da paginação uma busca por documento e, com `parties:read_personal`, também por nome da parte e descrição. A comparação ignora maiúsculas e acentos. |
| PATCH | `/financial-titles/:id/status` | `financial_titles:update` | Muda status por CAS do estado lido (B-SAN3-20, D8). Caso sequencial inalterado; sob corrida, o perdedor relê e recebe o erro do caso sequencial (ex.: liquidação em voo → `422 invalid_status_transition`); estado mudado duas vezes durante a chamada (a retentativa única falhou) → `409 title_status_conflict`. |
| GET/POST/DELETE | `/financial-titles/:id/payable` | `financial_titles:read`/`create`/`update` | Vínculo conta-a-pagar do título. |
| POST | `/financial-titles/:id/pay` | `financial_entries:create` | Liquida título → gera lançamento no caixa (chokepoint de competência); `payment_method=check` → `422 cheque_required`. B-SAN3-12a: título com cheque vinculado pendente → `422 title_has_pending_cheque` com `details` (contrato abaixo). B-LEG-M04-03b: a baixa aplica a regra de lado — 404 do título na organização primeiro, depois `403 direction_forbidden` quando o ator não pode ler aquele lado, e as regras de negócio (422) por último; o mesmo vale para `POST /cheques` com `title_id`, `PATCH /cheques/:id` que vincula e `POST /cheques/:id/clear` de cheque vinculado; cheque sem título não passa pela regra. |
| GET/POST/GET:id/PATCH:id/DELETE:id | `/financial-entries` | `financial_entries:read`/`create`/`update` | Lançamentos de caixa/extrato; criação avulsa com `payment_method=check` → `422 cheque_required`. **B-GRV-AVULSO-REENVIO:** criação avulsa com `client_action_id` (opcional; a tela manda sempre) → mesma chave, mesma pessoa e mesmos dados devolve `200 { data, replayed: true }` sem segunda linha nem segunda auditoria; mesma chave com outros dados ou outra pessoa → `409 client_action_conflict` sem `details` (contrato `financial_entry_avulso_replay@2026-12-22.b-grv-avulso-reenvio`). |
| POST | `/financial-title-settlement-batches` | `financial_entries:create` (+ `cheques:create` se houver parte em cheque; + leitura do lado do título) | B-J4: baixa agrupada, vários títulos e meios num ato só (contrato abaixo). |
| POST | `/financial-title-settlement-batches/preview` | `financial_entries:create` (+ `cheques:create` para parte em cheque e leitura do lado do título) | Mesmo corpo da baixa. Simula sem gravar e retorna pátio, moeda, total, subtotais por meio, parcelas com saldo restante e contas elegíveis. |
| GET | `/financial-title-settlement-batches` | `financial_entries:read` | Lista paginada dos lotes no alcance do ator. Aceita `yard_id`, `direction=in\|out` (ou `type`), `from`, `to`, `limit` e `offset`. Retorna `{data: {items, pagination: {limit, offset, total}}}`. |
| GET | `/financial-title-settlement-batches/:settlementBatchId` | `financial_entries:read` | Retorna `{data: lote}` com pátio, autor, instante, direção, moeda, total, situação e linhas. Lote fora do alcance ou inexistente retorna 404 `settlement_batch_not_found`. |
| GET | `/financial-cash-sessions/current` | `financial_entries:read` | B-J4: caixa aberto do pátio e da conta (`yard_id`, `account_id`), ou `null`. |
| POST | `/financial-cash-sessions/open` | `financial_entries:create` | B-J4: abre o caixa do pátio e da conta. |
| POST | `/financial-cash-sessions/:id/close` | `financial_entries:update` | B-J4: fecha com o valor contado; diferença exige justificativa. |
| GET | `/yard-cash-sessions` | `charging:settle` + `screen:impound_settlement` | B-FECHA-BALCAO-CAIXA C1a + B-PAGINA-DO-CAIXA F1: quadro do balcão — uma linha por pátio acessível, com problema (`yard_account_missing`/`yard_account_inactive`/`yard_disabled`), o caixa corrente (`current`: `id`, `openedAt`, `openedBy`, `received` e `expected`, em texto), o fechamento anterior (`previous`: `counted`, `closedAt`, `closedBy`) e os caixas ainda abertos em conta que não é a do pátio (`others`: lista de `id`, `openedAt`, `openedBy`, `accountName`); o caixa aberto permanece aberto na virada do dia (E2); pátio desativado aparece enquanto tiver caixa a fechar, com problema `yard_disabled`. |
| GET | `/yard-cash-sessions/:cashSessionId` | `charging:settle` + `screen:impound_settlement` | B-FECHA-BALCAO-CAIXA C1a: detalhe do caixa em linguagem de negócio — caixa fechado mostra os totais congelados do fechamento (E3) e estorno posterior aparece nos recibos marcado `postClosure` sem alterar os totais; recibos com valor em texto, nome de quem recebeu (`receivedBy: null` na outra saída) e origem (`settlement`/`other`/`other_out`); `differenceJustification` traz o motivo da diferença, ou `null` quando não houve; `limit`/`offset` paginam só os recibos, e `receiptTotal` traz a quantidade toda; `received` é o recebido de quitações, já sem os estornos, e `opening + received + otherInflow - otherOutflow = expected`. **B-PAGINA-DO-CAIXA F1:** o recorte passou a ser o pátio, não a conta — caixa aberto em conta anterior do mesmo pátio é visível e fechável. |
| GET | `/yard-cash-sessions/movements` | `charging:settle` + `screen:impound_settlement` | B-PAGINA-DO-CAIXA F1: movimento do dia do caixa. `day` (padrão hoje), `yard_id`, `method` (cinco formas), `search` (placa) e `limit`/`offset`. Resposta: `day`, `totals.received` e `totals.byMethod` (as cinco formas, sempre, contando o dia inteiro sem filtro nem página), `totals.drawer` (soma do esperado nas gavetas abertas do recorte, em texto; `null` para quem não pode ver valores), `total` do filtro e `items` (`id`, `kind` `settlement|reversal|other_in|other_out`, `at`, `yardId`, `method`, `amount`, `receivedBy` — `null` em `other_out` —, `inDrawer`, `paidOn` e, na quitação, `vehicle`/`processId`/`receiptId`). Fora do alcance, 404 `cash_session_not_found`. |
| GET | `/yard-cash-sessions/history` | `charging:settle` + `screen:impound_settlement` | B-PAGINA-DO-CAIXA F1: caixas fechados. `from`/`to` (até 366 dias), `yard_id`, `person_id`, `only=to_review`, `limit`/`offset`. Resposta: `total`, `people` (`id`/`name`), `toReview` (`count`, `short`, `over` dos últimos 30 dias) e `items` (abertura, esperado, contado, diferença, motivo, nomes, horários, recebido, outras entradas e saídas e `previousCounted`). Fora do alcance, 404 `cash_session_not_found`. |
| POST | `/yard-cash-sessions/open` | `charging:settle` + `screen:impound_settlement` | B-FECHA-BALCAO-CAIXA C1a: abre o caixa do pátio com `yard_id` e `opening_amount`; o balcão deriva a conta do pátio (422 `yard_account_missing`/`account_inactive`) e delega a abertura ao B-J4 (E4); caixa já aberto → 409 `cash_session_already_open`; pátio desativado → o mesmo 404 `cash_session_not_found` do inexistente (o caixa que já estava aberto nele segue podendo ser conferido e fechado). |
| POST | `/yard-cash-sessions/:cashSessionId/close` | `charging:settle` + `screen:impound_settlement` | B-FECHA-BALCAO-CAIXA C1a: fecha o caixa com `counted_amount`; diferença exige `difference_justification` (422 `cash_session_difference_justification_required`, regra M-28 do B-J4). Delega o fechamento ao B-J4 (E4). |
| POST | `/yard-cash-sessions/:cashSessionId/review` | `charging:settle` + `screen:impound_settlement` + `screen:patios.cash` + `charging:reverse_settlement` | B-PAGINA-DO-CAIXA: marca como conferida a diferença de um caixa fechado, com `note` de 3 a 500 caracteres (422 `cash_session_review_note_invalid`). Quem fechou não confere o próprio caixa (403 `cash_session_review_own_close`). Caixa aberto → 409 `cash_session_open`; sem diferença → 409 `cash_session_without_difference`; já conferido → 409 `cash_session_already_reviewed`; fora do alcance → 404 `cash_session_not_found`. |

O comprovante pode ser enviado pelas rotas genéricas de anexos usando `entityType=financial_cash_session` e o identificador da sessão: exige os dois portões do balcão, alcance ao pátio, sessão aberta e imagem; a leitura respeita o mesmo acesso inclusive após fechamento. O arquivo vinculado a uma saída não pode ser apagado. A conferência da posse do anexo e o vínculo da saída são transacionais.

**Saídas do caixa:** o router é montado na aplicação. O registro `POST /yard-cash-sessions/:cashSessionId/cash-outs` exige `charging:settle`, `screen:impound_settlement` e `charging:cash_out`; aceita `kind`, `amount`, `destination`, `client_action_id`, `description` para despesa, `responsible_name` para retirada e `receipt` (obrigatório para despesa). Devolve 201 para pago ou 202 para pendente, com `id`, `status` e identificador do lançamento em `entry.id` quando pago. Confere o pátio da sessão no servidor. Os atos `GET` e `PATCH /yard-cash-sessions/cash-out-limit` exigem também `charging:cash_out_approve`; recebem/devolvem `limit_cents` (100 a 1000000), com padrão 5000 quando ausente ou inválido. `POST /yard-cash-sessions/cash-outs/:cashOutId/approve` e `.../reject` exigem `charging:cash_out_approve`; a aprovação não aceita corpo com campos e a recusa exige `reason` de 3 a 500 caracteres. Motivo fora desse tamanho, na recusa ou no estorno, responde 422 `cash_out_reason_invalid`. O gestor é o usuário autenticado. `GET /yard-cash-sessions/cash-outs/pending` exige a mesma chave, aceita `yard_id`, `limit` e `offset` e lista só os pátios acessíveis, com 404 para filtro fora do alcance. O estorno de balcão `POST /yard-cash-sessions/cash-outs/:cashOutId/reverse` exige `charging:cash_out`, motivo de 3–500 caracteres e o mesmo caixa ainda aberto; quem registrou estorna a própria saída e quem tem `charging:cash_out_approve` pode estornar saída de outro usuário dentro do alcance. Produz uma contrapartida na mesma transação, cancela o pedido e devolve `counterEntryId`; repetição recebe 409. Após o fechamento, o Financeiro usa `POST /financial-entries/:financialEntryId/reverse` com motivo obrigatório, sem lançar no caixa subsequente. A saída errada de gaveta JÁ FECHADA é corrigida pela ação própria do Financeiro `POST /yard-cash-sessions/cash-outs/:cashOutId/finance-reverse` (D-DONO-2712-SAIDA-ERRADA-GAVETA-FECHADA): além de `financial_entries:reverse`, exige perfil do Financeiro (`finance` ou `legacy_finance`) — outro perfil, mesmo com a chave (caso de `tenant_admin`), recebe 403 `finance_profile_required`; motivo obrigatório de 3–500 caracteres sem campos extras (422 `cash_out_reason_invalid`); o contra-lançamento nasce fora da gaveta com o ator autenticado como autor, o pedido vira `cancelled` e o fechamento congelado não muda; gaveta ainda aberta responde 409 `cash_session_open` (o estorno do balcão segue no `/reverse`), saída não paga 409 `cash_out_not_paid`, já corrigida 409 `already_reversed` e fora do alcance de pátio 404 `cash_out_not_found`. Se o dia de negócio mudar durante a validação, a transação é refeita sem gravar; após duas mudanças, retorna 409 `cash_out_day_changed`.

**Leitura das saídas no caixa (ensaio de 02/01):** movimentos e `receipts` trazem `cashOutReceiptId`, `cashOutDescription`, `cashOutResponsible`, `cashOutApprovedBy`, `cashOutReversed` e `cashOutReversalOf{kind,destination,description}`. Os movimentos trazem `myCashOuts[]{id,yardId,kind,amount,destination,description,status,requestedAt,rejectReason}`: só os pedidos de quem consulta, no pátio consultado, fora de itens e totais. O 202 de `cash-outs` traz `limit_cents` e `used_today_cents` (soma do pátio no dia).

**Nome na conta a pagar:** o papel `finance` recebe `partyName` inteiro em conta a pagar. Nas contas a receber, e para os demais sem leitura de dado pessoal, seguem as iniciais. Nenhum documento sai.

**Entrada avulsa no caixa:** `POST /yard-cash-sessions/:cashSessionId/cash-ins` usa `charging:settle`, `screen:impound_settlement` e `charging:cash_out`. Exige `amount` positivo com até duas casas, `reason` (3–200), `brought_by` (3–120) e `client_action_id` (UUID). Campos extras recebem 400 `invalid_body_field`; valores inválidos recebem 422 `cash_in_invalid`. Devolve 201 `{ data: { id, status: "paid", entry: { id } } }`. O reenvio pelo mesmo ator na mesma sessão devolve o corpo original, inclusive após o fechamento. Código já usado na outra porta de movimentação recebe 409 `cash_action_reused`. Caixa inexistente ou fora do alcance recebe 404 `cash_session_not_found`; nova entrada em caixa fechado recebe 409 `cash_session_closed`. O lançamento soma na gaveta e no saldo financeiro e fica fora dos totais de recebimentos.

**Estorno de entrada avulsa:** `POST /yard-cash-sessions/cash-ins/:cashInId/reverse` usa as mesmas três permissões e exige `reason` (3–500). Quem registrou ou quem tem `charging:cash_out_approve` sem negação pode estornar. Devolve 200 `{ data: { id, status: "cancelled", entryId, counterEntryId } }`, com contrapartida na mesma gaveta. A rota responde 422 `cash_in_reason_invalid` para motivo inválido e 422 `entry_reconciled` para a entrada conciliada. Desfazer a conciliação usa o fluxo financeiro existente. Identificador de saída, inexistente ou fora do alcance recebe 404 `cash_in_not_found`. Ator sem autorização recebe 403 `cash_in_reverse_forbidden`. Caixa fechado, repetição e saldo insuficiente recebem 409 com `cash_session_closed`, `already_reversed` e `cash_drawer_insufficient`, respectivamente.

**Movimentos e detalhe do caixa:** as linhas da entrada avulsa e da contrapartida trazem `cashIn: { id, reason, broughtBy, registeredBy, reversed, reversal, canReverse }`. `registeredBy` identifica quem gravou a linha. `canReverse` é verdadeiro somente na original não estornada e não conciliada, quando o caixa está aberto e o ator pode estornar. A original conciliada traz também `reverseUnavailableReason` com a instrução para desfazer a conciliação. A busca por placa exclui essas linhas.
| POST | `/financial-entries/:id/reverse` | `financial_entries:reverse` | Estorna lançamento. Se houver `title_id`, conserva a autorização de lado do título; o 404 do lançamento precede o 403 `direction_forbidden`. |
| PATCH | `/financial-entries/:id/reconcile` | `financial_entries:update` (+ `financial_entries:unreconcile` ou a política da organização para `reconciled:false`) | Concilia/desconcilia lançamento. B-SAN3-12a: CAS OBRIGATÓRIO por estado lógico (`expected_reconciled` + `expected_reconciled_at`). |
| GET | `/financial-entries/reconciliation-policy` | `financial_entries:read` | B-SAN3-12a: `{ canUnreconcile, delegatedToFinance }` calculado para o ator. |
| GET | `/financial-entries/aggregate` | `financial_entries:read` | B-SAN3-12a: contagem e somas do extrato no servidor, buckets no fuso do negócio. |
| GET | `/financial-settlements` | `financial_entries:read` + lado do título (`canActOnTitle`) | B-LEG-M04-03a (`financial_lists@2026-12-09.b-leg-m04-03a`, abaixo): listas de liquidações `?view=received\|paid` (Recebidos/Pagos), uma linha por lançamento de título, `aggregate: { count, amountCents }` do recorte inteiro, período pela data do pagamento (R9). Só leitura; classe de módulo `{finance}`. |
| GET | `/financial-accounts/:id/posting-yards` | `financial_entries:create` | Opções para lançamento e baixa. Resposta `{ data: [{ id, name }] }` com pátios ativos vinculados à conta e no alcance do ator. Conta inexistente, inativa, de outra organização ou fora do alcance responde `404 account_not_found`. Sem permissão de lançar, `403`. |
| GET | `/financial-accounts/:id/balance` | `financial_entries:read` | Saldo/extrato da conta. |
| GET | `/financial-accounts/:id/statement` | `financial_entries:read` | B-LEG-M04-04 (F1): extrato da conta com saldo corrente por linha e totais do período (contrato abaixo). |
| GET | `/financial-periods` (+ `/:period`) | `financial_period:read` | Competências / fechamento de período. |
| POST | `/financial-periods/:period/close` · `/reopen` | `financial_period:close` / `:reopen` | Fecha/reabre competência (trava retroativa + snapshot). |
| GET | `/financial-yard-stamps/pending` | `financial_titles:update` **e** `financial_entries:update` | **B-SEG-FINANCEIRO-CARIMBO (F1):** pendência do carimbo de pátio do dinheiro legado — uma linha por origem (`title`, `entry`, `cheque`) com `{ origin, count, amountCents }` dos registros sem `yard_id` da organização. Só a organização inteira: restrito → `403 organization_scope_required` sem nenhum número. Com `view=records`, devolve `{ records: [{ type, recordId }], nextOffset }` com `offset` padrão 0 e `limit` padrão 50 (1–100). Itens aplicados ou mantidos saem da fila mesmo com pátio nulo. Desfazer a marcação devolve a pendência. As duas vistas aceitam `type` (`title`, `entry`, `cheque`), `from` e `to` (dias civis inclusivos), `party_id` e `account_id` (UUID). Os filtros se combinam antes da contagem ou paginação. Forma inválida retorna 400 com `invalid_pending_type`, `invalid_pending_from`, `invalid_pending_to`, `invalid_pending_period`, `invalid_pending_party_id` ou `invalid_pending_account_id`. Com `view=categories`, `data.categories` contém `{category, count, amountCents}` para `certain`, `to_decide` e `company`, nessa ordem, inclusive quando o total é zero. `category` seleciona um cartão. Em `view=records&category=…`, `data.records` acrescenta `category`, `amountCents` e `unlinkedAccountId` e conserva `nextOffset`. Categoria inválida ou repetida retorna 400 `invalid_pending_category`. Conta, tipo, período e pessoa limitam cartão e lista antes da página. |
| GET | `/financial-yard-stamps/batches` | `financial_titles:update` **e** `financial_entries:update` | Histórico paginado da organização inteira. `offset` começa em 0 e `limit` aceita 1–100 (padrão 50). `200 { data: { items, total } }` com lotes aplicados ou desfeitos, data e autor da aplicação e contagens por pátio. |
| POST | `/financial-yard-stamps/batches` | `financial_titles:update` **e** `financial_entries:update` | **B-SEG-FINANCEIRO-CARIMBO (F1):** cria o rascunho da marcação (as duas tabelas novas; título/lançamento/cheque intactos). `mode: "certain"` o servidor monta a simulação pela prova (família com um membro que já tem outro pátio não entra: fica para a pessoa); `mode: "manual"` a pessoa manda `records: [{ type, record_id, yard_id? }]`. `201 { data: { batchId, mode, families } }`; em `certain`, até 100 famílias completas (certas primeiro por ID e contas antigas nas vagas restantes); em `manual`, mais de 100 → `422 too_many_families`; à mão, registros com o mesmo `family_id` e pátios diferentes → `422 family_yard_mismatch` com `data.families[]` (só ids), sem criar o lote. Em `manual`, `manual_reason` é obrigatório (10–1000 caracteres, sem caracteres de controle), caso contrário 422 `manual_reason_required`. `client_action_id` permite devolver o rascunho já gravado do mesmo ator; com outro corpo, retorna 409 `idempotency_conflict`. As famílias e seus itens expõem `amountCents`. O resumo `amountsByType` traz `amountCents` e `unavailableCount` para `title`, `entry` e `cheque`. Quando o total em centavos excede o maior inteiro seguro em JavaScript, `amountCents` é uma string decimal inteira. |
| GET | `/financial-yard-stamps/batches/:batchId` | `financial_titles:update` **e** `financial_entries:update` | **B-SEG-FINANCEIRO-CARIMBO (F1):** detalhe do lote (`{ id, mode, status, appliedAt, items[] }` com identificadores, status e valores). Lote inexistente ou de outra organização → `404 batch_not_found`. Com `?format=xlsx`, retorna a mesma conferência como planilha, com `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` e `Content-Disposition: attachment; filename="carimbo-patio-<batchId>.xlsx"`. Uma linha por item, inclusive excluídos, na ordem do detalhe. Inclui identificadores, tipo, status, origem, pátio, processo, lançamentos, cheque e vínculos `cheque:título:pátio`. Campos ausentes ficam em branco. Os erros continuam em JSON. Os itens expõem `amountCents`. O resumo `amountsByType` traz `amountCents` e `unavailableCount` por tipo de registro, com deduplicação por tipo e ID e inclusão das linhas excluídas. `amountCents` segue o formato do rascunho, inclusive para totais que excedem o maior inteiro seguro. |
| POST | `/financial-yard-stamps/batches/:batchId/exclude` | `financial_titles:update` **e** `financial_entries:update` | **B-SEG-FINANCEIRO-CARIMBO (F1):** tira famílias da pendência. Corpo `{ family_ids: string[] }`; fora de rascunho → `409 batch_not_draft`. |
| POST | `/financial-yard-stamps/batches/:batchId/apply` | `financial_titles:update` **e** `financial_entries:update` | **B-SEG-FINANCEIRO-CARIMBO (F1):** aplica, numa transação, só o que a prova confirmar na hora: `200 { data: { batchId, applied[], changed[], kept[], replayed } }`. Se qualquer família mudou desde a simulação (registro a mais, a menos, com outro valor, com outro pátio, cheque ligado ao título no intervalo, mesmo que o cheque seja mais antigo, ou prova que caiu) → `409 batch_outdated` com `data.families[]` (só ids): nada do lote é gravado e a pessoa simula de novo. Repetir → `replayed: true` sem gravar duas vezes. Conta que hoje não recebe do pátio → `422 account_not_linked_to_yard` com `details.unlinked[]` (só ids); no modo certo, `confirm_former_account: true` + `justification` (10–1000) gravam sem criar vínculo. Família do rascunho com pátios diferentes → `422 family_yard_mismatch`. Dois lotes ao mesmo tempo sobre o mesmo registro: um grava, o outro recebe `409`. Já aplicado fora do rascunho → `409 batch_already_applied`; registro mudou no meio → `409 stamp_conflict` (nada persiste). |
| POST | `/financial-yard-stamps/batches/:batchId/undo` | `financial_titles:update` **e** `financial_entries:update` | **B-SEG-FINANCEIRO-CARIMBO (F1):** desfaz a marcação aplicada; família usada depois fica inteira e volta em `kept[]`, com o motivo em `keptReasons[]` (`{ familyId, reason }`: `linked_record_after` baixa, estorno, compensação ou devolução nova, ou cheque ligado depois, mesmo que o cheque seja mais antigo que o lote; `title_changed_after`; `reconciled_after`). Corpo `{ reason }` (10–1000 letras; sem → `400 undo_reason_required`). Fora de `applied` → `409 batch_not_draft`. |
| GET/POST/GET:id/PATCH:id/DELETE:id | `/cheques` | `cheques:read`/`create`/`update` | Cheques. Criação, edição do número e registro via baixa agrupada recusam número já usado na mesma conta, inclusive em cheque excluído, com `409 cheque_number_exists`. Enviar `is_sight: true` junto com `due_date` devolve `422 cheque_settlement_conflict`; valor não nulo e não booleano de `is_sight` devolve `422 cheque_settlement_invalid`. B-SAN3-20: `title_id` opcional no POST e no PATCH (só enquanto `registered`; `null` desvincula), `titleId` no DTO e filtro `?title_id=`. Recusas do vínculo: `400 invalid_title_reference` (inexistente, apagado ou de outra organização — um só corpo), `422 title_direction_mismatch` (`received`↔`receivable`, `issued`↔`payable`), `422 currency_mismatch`, `422 title_cancelled`/`title_already_paid`/`overpayment`. PATCH e DELETE são CAS de estado no banco (`… AND status = 'registered'`): quem perde a corrida com `/deposit` ou `/clear` recebe `422 cheque_not_editable` (o mesmo erro do caso sequencial); apagado no meio → `404 cheque_not_found`. Na listagem de cheques, `missing_settlement=true` seleciona os registros sem data de vencimento e sem indicação explícita de pagamento à vista. Inclui cheques antigos com `isSight` nulo. O alcance e os demais filtros continuam valendo. O filtro participa do total e é aplicado antes da paginação. Omissão ou `false` mantém a consulta padrão. |
| POST | `/cheques/:id/unlink-title` | `cheques:unlink_title` | B-SAN3-12a: troca a vinculação do cheque ao título (privilégio alto + justificativa; auditoria Crítica). |
| POST | `/cheques/:id/deposit` · `/clear` · `/bounce` · `/cancel` | `cheques:update` (+ `financial_entries:create` em `/clear`) | Ciclo do cheque. Cheque vinculado: o `/clear` posta UM lançamento (`check`/`cheque_clearing`) com `titleId` e liquida o título por CAS na mesma transação — título que não comporta → `404 title_not_found` / `422 title_cancelled` / `title_already_paid` / `overpayment`, com o cheque intacto em `deposited` e zero lançamento; o `/bounce` (cleared→bounced) posta o contra-lançamento (sem `titleId`) e restaura o título na mesma transação (`422 title_restore_conflict` fail-closed → nada persiste). **Cheque avulso (P-1200-CHEQUE).** A compensação e a devolução que move caixa conferem, sob trava na mesma transação, o pátio atual do cheque avulso. As rotas e os DTOs são os mesmos. |
| GET | `/financial-summary` | `financial_entries:read` | Agregado financeiro do dashboard calculado no servidor. A seção `fleet` informa `competencia`, `monthAmount`, `openAmount` e `bySource[]` com `sourceType`, `monthAmount` e `openAmount`. A mesma seção integra o resumo por organização do Painel de Grupo. `settledThisMonth`, `cashFlow` e `settledByPaymentMethod` não somam o lançamento estornado e o estorno do mesmo mês. |
| GET | `/group-panel/scope` | marca `Gestor do grupo`; permissões conferidas por organização | Alcance leve do painel: `{inGroup,overLimit,omittedCount,organizations[{id,name,finance,operations,staff}]}`; no máximo 30 organizações são avaliadas, não grava trilha e não aceita organização por parâmetro, corpo ou cabeçalho. |
| GET | `/group-panel/summary` | marca `Gestor do grupo`; `financial_entries:read`, `dashboard:read`, `users.read` e `work_orders:read` por organização | Consolidado e blocos por organização de financeiro, chamados/SLA e funcionários; cada leitura e trilha roda no contexto RLS da organização correspondente. |
| GET/POST | `/commissions/policies` · `/basis-events` · `/calculations` · `/statements` (+ `/summary`, `/mine`, `/my-summary`) · `/settlements` | `commissions:read`/`read_own`/`manage_policy`/`calculate`/`settle` | Políticas, base, cálculo, extratos e liquidação de comissões. **B-COMISSAO-MOTOR (Emendas 1 a 1.6.1):** espaço reservado (`scope = 'engine'`, `rule_type` `engine_*` → `422 reserved_scope` em `POST /commissions/policies`; `idempotency_key` `engine:*`, `source_event_name` `engine.*` → `422 reserved_key` em `POST /commissions/basis-events`). Regra C-CENTS: todo valor de dinheiro nas respostas sai em campo com sufixo `Cents` em texto de dígitos sem sinal (`^[0-9]+$`), preservando os campos numéricos existentes (`amount`, `total`, `settledTotal`). `POST /commissions/settlements` aceita `payeeId`, `from` e `to` (opcionais, com a mesma régua de data da lista): se alguma linha não for desse profissional ou desse período, `409 COMMISSION_SETTLEMENT_CONFLICT` com `reason` `settlement_selection_changed`, e nenhuma linha do pedido é paga. Sem esses campos, nada muda. |
| POST | `/commissions/policies` | `commissions:manage_policy` | Cria política com `name`, `scope` (`tenant` ou `yard`), `vertical` e `effectiveFrom`. Em `yard`, `yardId` é obrigatório e deve estar no alcance efetivo do ator. Em `tenant`, exige alcance de toda a organização. Recusas 404 `policy_yard_not_found` e `policy_scope_not_found`. Nome em uso por política não arquivada retorna 409 `policy_name_exists`. |
| PUT | `/commissions/rates/payees/:userId` | `commissions:manage_policy` | **B-COMISSAO-MOTOR:** define/troca a regra de comissão por pessoa (`rateType`: `percent`\|`fixed`, `rateValue`: texto decimal, `reason`: 5..300 caracteres, `expectedRuleId`: id vigente ou `null`). `200` com a regra vigente (`rateValue` e, quando fixo, `rateValueCents`); `403 self_rate_forbidden` quando o próprio ator não tem papel da exceção (`manager`, `tenant_admin`, `super_admin`, `platform_admin`); `404 payee_not_found` quando o alvo é invisível ou inexistente; `403 target_not_manageable` quando é visível e está fora do alcance de gestão; `409 rate_changed_meanwhile`; `422 invalid_rate_type` / `invalid_rate_value` / `reason_required`. |
| GET | `/commissions/rates` · `/commissions/rates/payees/:userId/history` · `/commissions/rates/mine` | `commissions:read` / `commissions:read_own` (`/mine`) | **B-COMISSAO-MOTOR:** regras vigentes dos favorecidos alcançáveis, histórico da pessoa (`selfChange`, justificativa, vigência; `404 payee_not_found` para alvo invisível ou inexistente) e regra vigente do próprio ator (`/rates/mine`, sem justificativa nem autor). |
| POST | `/commissions/reconcile` | `commissions:calculate` | **B-COMISSAO-MOTOR:** executa a varredura idempotente de comissões da organização do ator (`{ created, released, recalculated, skipped }`). |
| GET | `/commissions/overview` · `/commissions/payees` · `/commissions/payees/:userId/overview` · `/commissions/mine/overview` | `commissions:read` / `commissions:read_own` (`/mine/overview`) | **B-COMISSAO-MOTOR (C-CENTS):** agregados e visões por guincheiro e do próprio ator, com `toReceiveCents`, `forecastCents`, `paidInPeriodCents`, `paidThisMonthCents`, `byMonth[]` (`calculatedCents`, `paidCents`), `byServiceType[]` (`totalCents`, `count`), `topPayees[]` (`totalCents`), `changeCents` e `changeDirection` (`up`\|`down`\|`flat`). **Período (`commissions_period@2026-12-23.b-remun-periodo-fechado`):** em toda rota de comissões com `from`/`to` (esta, `/calculations`, `/calculations/mine`, `/statements/summary`, `/statements/my-summary`), data pura `AAAA-MM-DD` é o dia inteiro em São Paulo, com o último dia INCLUSO (00:00 de `from` até o fim de `to`); instante com hora e fuso vale como veio; dia inexistente → `400 invalid_date`. |
| GET/POST/PATCH | `/expense-reports` (+ `/:id`, `/:id/items`, `/:id/submit`) · `/expense-policies` · `/expense-categories` | `expense_report:read`/`create`/`update`/`submit`, `expense_policy:read` | Relatórios de despesa (RDV). |
| POST | `/mobile/sync/expense-actions` | `expense_sync:write` | Replay offline de ações de despesa (mobile) — atômico por ação, conflito por ação (contrato abaixo). |
| GET/POST/GET:id/PATCH:id/DELETE:id | `/professional-statements` | `professional_statements:read`/`create`/`update` | Remunerações/demonstrativos profissionais (liquidação em lote → crédito no extrato). O `GET` do extrato traz `manageable`: `false` quando quem consulta vê o extrato mas não pode lançar nem retirar. **B-GRV-EXTRATO-AJUSTE-REENVIO:** no `POST` (ajuste manual), `client_action_id` (opcional, até 120 caracteres; a tela manda sempre) identifica o pedido: primeiro envio → `201 { data }`; mesma chave, mesma pessoa e mesmos dados → `200 { data, replayed: true }` com o lançamento já gravado, sem nova auditoria; mesma chave com outros dados ou outra pessoa → `409 client_action_conflict`, sem detalhes; o lançamento que detinha a chave foi retirado durante a repetição → `409 statement_retry` (nada foi gravado; repetir o mesmo pedido). A chave vale por organização e volta a ficar livre quando o lançamento é retirado. |

GET /commissions/{basis-events,calculations,statements,statements/summary,overview,payees,rates}: listas, totais e somas em centavos usam apenas favorecidos alcançáveis pelo ator. Organização inteira mantém a vista anterior. GET /commissions/payees/:userId/overview e GET /commissions/rates/payees/:userId/history: alvo invisível recebe 404 payee_not_found. PUT /commissions/rates/payees/:userId: alvo invisível recebe o mesmo 404 payee_not_found da ausência; alvo visível sem alcance de gestão recebe 403 target_not_manageable, sem escrita.

**Extrato da conta (`GET /financial-accounts/:financialAccountId/statement`, B-LEG-M04-04 F1 — `financial_entries:read`).**

Endpoint read-only, aditivo (mesmos papéis de leitura do `balance`; NÃO cria permissão, NÃO tem migração). Conta inexistente ou de outro tenant → 404; conta INATIVA permanece legível (leitura, não mutação). Query: `from`/`to` — data civil `YYYY-MM-DD` (BUSINESS_TIMEZONE), inclusivos; `direction` (`in`/`out`); `reconciled` (bool); `divergence_type` (`value`/`date`); `payment_method`; `category`; `limit` (default `50`, teto `200`); `offset` (≥ 0); `ordering` (`asc` default | `desc`, só exibição — o saldo por linha é sempre calculado na ordem cronológica `occurred_at ASC, id ASC`); `ordering` fora de `asc`/`desc` → `400 invalid_ordering`.

Na navegação, `snapshot` identifica a versão do recorte. Repita o valor retornado em pedidos de outras páginas. Se o recorte ou os dados visíveis mudarem, o servidor responde `409` com `reason: statement_snapshot_changed`. Recomece pela primeira página para obter a nova versão.

`print=true` usa os mesmos filtros e devolve até 2.000 lançamentos sem paginação. Acima desse limite, responde `422 FINANCIAL_ENTRY_UNPROCESSABLE` com `reason: statement_print_limit` para que o usuário refine os filtros.

Corpo `200`:
```json
{
  "data": {
    "account": { "id": "...", "name": "...", "currency": "BRL", "isActive": true, "openingBalance": 0 },
    "openingBalanceCents": 0,
    "items": [
      { "entry": { "...": "FinancialEntryDto" }, "saldoCorrenteCents": 123456 }
    ],
    "totals": { "inflowCents": 0, "outflowCents": 0, "netCents": 0, "count": 0 },
    "closingBalanceCents": 123456,
    "accountBalanceCents": 123456,
    "limit": 50,
    "offset": 0,
    "total": 0
  }
}
```

Regras (servidor, nunca float — centavos por `(amount*100)::bigint` / `roundMoney`): `opening_balance_cents` = saldo de abertura da conta convertido; `saldo_corrente_cents` de cada linha = `opening_balance_cents + Σ entradas de entrada − Σ saídas` sobre **todas** as entradas ativas (`deleted_at IS NULL`, mesmo tenant/conta) com `(occurred_at, id) <=` a linha, na ordem `occurred_at ASC, id ASC`, calculado **antes** de qualquer filtro/paginação (A2) — `limit`/`offset` só decidem quais linhas voltam e o `offset` NÃO zera o saldo; `totals` (soma no período filtrado) com componentes arredondados antes de derivar `net_cents = inflow_cents − outflow_cents` (R2); `total` = nº de linhas do período filtrado (independe de `limit`/`offset`); `closing_balance_cents` = `saldo_corrente_cents` da **última linha exibida** (asc ou desc) ou, em página vazia, o saldo-limite (= abertura quando não há `from`); `account_balance_cents` = saldo **completo** da conta (≡ `balance`), campo separado calculado sobre todas as ativas (sem filtros) no mesmo snapshot RepeatableRead. Auditoria omite `tenant_id`/`deleted_at`/`client_action_id`. Cross-tenant → 404. **Sem caixa por turno (B-LEG-M04-04 F3, R14):** o sistema NÃO tem conceito de turno de caixa — o extrato é por conta e período civil (`from`/`to`), e nenhuma chave de turno/`caixa_aberto` existe neste contrato, no DTO ou no código (`grep -rniE 'turno|caixa[_-]?aberto' src/` = vazio; guardas T26/T26b de `tests/financial-reconcile-parity.test.ts`).

**Painel do grupo — `group_panel@2026-11.b-grupo-gestor-1a`.** As duas rotas são somente leitura e só abrem para a
identidade com marca ativa no grupo vigente da organização ativa. A marca não concede acesso aos dados: em cada
organização do alcance, o backend exige conta ativa, módulo ligado e a permissão do bloco. O `/scope` devolve `inGroup`,
`overLimit`, `omittedCount` e até 30 organizações. O `/summary` devolve `generatedAt`,
`coverage` (incluindo `withoutAccess[{id,name}]`), `consolidated` (nulo em teto, erro de leitura ou moedas diferentes) e `organizations`; `consolidated.operations.included` conta os pátios que entraram no bloco operacional, e `consolidated.finance.competencia` é sempre `YYYY-MM`. `receivedVariationPct` e `paidVariationPct` aparecem no financeiro por pátio e no consolidado. Cada
organização contém `finance`, `operations` e `staff`, cada qual com `status` e resumo allowlisted. A resposta nunca leva
identificador de grupo, identidade interna, e-mail, token, caminho ou valor de outra organização fora do alcance.
- `PATCH /financial-titles/:id`: `document`, `category` e `description` com `null` apagam o valor gravado; campo ausente não muda. `account_id: null` em título que tem conta → `422 creation_requirement_missing` (`field: account_id`).
- `POST`/`PATCH` `/financial-titles` com `due_date` ausente ou fora de data ISO → `400 FINANCIAL_TITLE_INVALID` `due_date_required` (`financial-title.validators.ts`, `parseDueDate`).

**Web financeiro — baixa, conta com extrato e conciliação (`financeiro_baixa_conta_conciliacao@2026-10-24.b-san3-12`, B-SAN3-12a, plano v3 §4):**

Decisões do dono que regem (literais): 24/10 *"server recusa, mas ja direciona para trocar a vinculacao do cheque por outro
meio de pagamento e isso requer privilegios altos, no geral o usuario pege autorizacao e o superior analisa"*; *"admin, mas
deve existir a opcao do financeiro receber esse privilegio"*; 25/10 *"Só cheque do valor exato (Recomendado)"*; *"Mesmo
privilégio da troca (Recomendado)"*; *"Autorizo (Recomendado)"* (migração de dados das 2 permissões).
Erros saem no envelope de sempre `{ error: { code, reason, message } }`; os que carregam o próximo passo levam também
`error.details`. Nenhum corpo leva `tenant_id`, token, path ou binário; tenant sempre do ator; outra organização → `404`.

- **Cheque vinculado só do valor EXATO.** `POST /cheques` com `title_id` e `PATCH /cheques/:id` que vincula: o valor do cheque
  tem de ser IGUAL ao saldo aberto do título (`amount − paidAmount`, 2 casas); senão `422 cheque_amount_mismatch` com
  `details: { chequeAmount, openBalance }`. Precedência: `400 invalid_title_reference` → `422 title_cancelled` /
  `title_already_paid` / `overpayment` → `422 title_direction_mismatch` → `422 currency_mismatch` → `422 cheque_amount_mismatch`.
  Vincular roda numa unidade que TRAVA a linha do título (`FOR UPDATE`) e revalida sob o lock.
- **Conjunto "cheque pendente do título"** = cheques ativos com `title_id = T` e `status ∈ {registered, deposited}`. Enquanto
  não está vazio, o saldo do título só muda pela compensação do cheque ou pelo desvínculo:
  - `POST /financial-titles/:id/pay` → `422 title_has_pending_cheque`, `details: { chequeIds, pendingAmount, nextStep:
    "unlink_cheque", requiredPermission: "cheques:unlink_title" }`. Precedência: … → `422 currency_mismatch` → `422
    cheque_required` → `422 title_has_pending_cheque` → `422 period_closed` → (na transação) `409 duplicate_payment`. O
    fast-fail não abre transação; dentro dela a baixa trava o título e relê o conjunto (fecha a corrida `pay × vincular`).
  - `PATCH /financial-titles/:id` que muda `amount` e `DELETE /financial-titles/:id` → `422 title_has_pending_cheque`. O
    fast-fail não abre transação; a escrita roda numa transação que trava o período (SHARED) e a linha do título e relê o
    conjunto pendente SOB o lock (re-check): um vínculo que commita entre o fast-fail e a escrita também recusa (ciclo 2, A29).
- **`POST /cheques/:id/unlink-title`** (`cheques:unlink_title`, Administrador da organização; `finance` não), corpo
  `{ justification }` (10–500 caracteres após o trim, e texto bem-formado: sem U+0000, sem surrogate isolado, sem controle
  C0 salvo TAB/LF/CR, sem DEL — senão `400 invalid_justification`; Unicode válido é gravado verbatim). `200 { data: <cheque com titleId null>, warning? }` — `warning:
  "cheque_still_depositable"` quando o cheque segue `deposited` (compensar depois posta caixa sem título). CAS de estado
  (`status IN (registered, deposited) AND title_id = <lido>`). Precedência: `403` (rota) → `400 invalid_justification` →
  `404 cheque_not_found` → `422 cheque_not_linked` → `422 cheque_not_unlinkable` (`cleared`/`bounced`/`cancelled`) → `409
  cheque_write_conflict`. Auditoria `cheque.title_unlinked`, severidade `critical`, metadados `{ chequeId, previousTitleId,
  justification }`.
- **Fecho do bypass (D1 da Emenda E1).** `PATCH /cheques/:id` com `title_id: null` ou com um `title_id` DIFERENTE do atual
  não tira nem troca o vínculo: sem `cheques:unlink_title` → `403 unlink_requires_privilege`; com ele → `422
  cheque_linked_unlink_first` (a única porta que tira o vínculo é `POST /cheques/:id/unlink-title`, com justificativa e
  auditoria Crítica; "trocar" = `unlink-title` e depois o 1º vínculo). O primeiro vínculo (título atual nulo) segue `cheques:update`.
- **CAS do título lido (A27, Emenda E1-bis).** Toda escrita de cheque cuja guarda lê o título leva o título LIDO no `WHERE`
  (`title_id IS NOT DISTINCT FROM <lido>`): o 1º vínculo pelo `PATCH`, o `POST /cheques/:id/cancel` e o `DELETE /cheques/:id`.
  Se o vínculo mudou entre a leitura e a escrita: `PATCH` e `DELETE` → `409 cheque_write_conflict`; `cancel` → `409
  transition_conflict`. O `deposit` e o `PATCH` que não mexe no título não têm esse CAS.
- **Cancelar/excluir vinculado é troca.** `POST /cheques/:id/cancel` e `DELETE /cheques/:id` de cheque com título →
  `422 cheque_linked_unlink_first` para TODO ator (inclusive o Administrador); depois do `unlink-title`, voltam a ser
  `cheques:update`. `POST /cheques/:id/bounce` de cheque vinculado ainda `deposited` exige `reason` (`400
  bounce_reason_required`) e é auditado com `severity: warning` e o `titleId`.
- **Desfazer conciliação.** `PATCH /financial-entries/:id/reconcile` com `reconciled: false` exige
  `financial_entries:unreconcile` OU (papel `finance` E a política `finance.unreconcile_delegated_to_finance = "true"` da
  organização, ligada por `PUT /tenant-settings/finance.unreconcile_delegated_to_finance` com `tenant_settings:update`; só
  `"true"`/`"false"` → senão `400 invalid_value`; ausente = `false`) → senão `403 unreconcile_forbidden`. Conciliar
  (`true`) não muda. Auditoria do desfazer: `financial_entry.unreconciled`, `severity: warning`, `metadata.delegated`.
  Consequência (não regra nova): estornar/excluir lançamento conciliado já é `422 entry_reconciled`; sem a política, o
  Financeiro depende do Administrador para desfazer.
- **CAS obrigatório da conciliação.** O corpo do `reconcile` exige `expected_reconciled` (boolean) e `expected_reconciled_at`
  (ISO ou `null`) — o estado que o cliente LEU (o DTO expõe `reconciled` e `reconciledAt` também na LISTA). Ausente/inválido
  → `400 expected_state_required`; o `UPDATE` casa `reconciled = $esperado AND reconciled_at IS NOT DISTINCT FROM
  $esperado`; 0 linhas → `409 reconciliation_stale` (ou `404` se sumiu). Precedência: `404` → `400 invalid_reconciled` →
  `400 expected_state_required` → `403 unreconcile_forbidden` → `400 invalid_divergence_type` → `409`.
- **Conciliação é METADADO e NÃO é bloqueada por período fechado (D-Ω4-5-RECONCILE-META).** O `reconcile` grava só o
  estado lógico (`reconciled`, `reconciled_at`, `reconciled_by`, `reconciliation_ref`, `divergence_type`) — não muda
  valor, direção nem `competencia` — e por isso PASSA em competência fechada; o chokepoint do período (`422
  period_closed`) vale para as escritas que movem dinheiro ou período: `POST`/`PATCH`/`DELETE` de lançamento. O
  `estorno` (reverse) NÃO herda a competência do lançamento original: a contrapartida cai na competência CORRENTE
  (derivada da hora do estorno) e recusa com `422 period_closed` se a competência corrente estiver fechada; estorno de
  lançamento conciliado segue `422 entry_reconciled` (desconciliar antes). O fechamento grava snapshot MATERIAL
  imutável no mesmo write; conciliar depois do fechamento não altera o snapshot (history é append-only).
- **`GET /financial-entries/reconciliation-policy`** → `{ data: { canUnreconcile, delegatedToFinance } }` para o ator.
- **`GET /financial-entries/aggregate?group_by=none|month|day&account_id&direction&reconciled&divergence_type&from&to`** →
  `{ data: { groupBy, currency, timezone: "America/Sao_Paulo", items: [{ bucket, count, inflow, outflow, net }] } }`. Quando há uma moeda no recorte, `currency` traz a moeda. Quando há várias, `currency` é nulo e cada linha traz a própria moeda em `items[].currency`. Os totais são calculados por moeda em cada período.
  `bucket`: `null` (none) · `"YYYY-MM"` (= a `competencia`, idêntica ao `cashFlow` do resumo) · `"YYYY-MM-DD"` (data civil
  de `occurred_at` no fuso do negócio). `from`/`to` são datas civis do negócio (inclusivas). Só lançamentos ativos; somas
  no servidor. Tetos: `day` ≤ 92 dias, `month` ≤ 24 meses → `400 aggregate_range_too_wide`; sem `from`, a janela é a do
  teto terminando em `to` (ou hoje). `group_by` inválido → `400 invalid_group_by`; data inválida → `400 invalid_from` /
  `invalid_to`.
- **Campos aditivos.** `GET /financial-entries` (lista) ganha `description`, `reconciliationRef`, `reconciledAt`,
  `reconciledBy`, `updatedAt`, `reversed` (há estorno ativo do lançamento); `GET /financial-titles` (lista) ganha `workOrderId`; `GET /financial-summary` ganha
  `cheques.linkedPendingCount` e `cheques.linkedPendingAmount` (pendentes COM título).
- **Lista fechada do que a tela traduz (41, derivada da lista):** existentes (18) — `404` (título/conta/lançamento/cheque,
  cross-tenant inclusive); `400 invalid_amount`, `invalid_payment_method`, `invalid_account_reference`, `invalid_reconciled`,
  `invalid_divergence_type`; `422 title_cancelled`, `title_already_paid`, `overpayment`, `period_closed`, `account_inactive`,
  `account_not_linked_to_yard`, `currency_mismatch`, `amount_overflow`, `cheque_required`; `409 duplicate_payment`, `duplicate_account`; `403`. Do fluxo de
  cheque (3) — `422 invalid_transition`, `cheque_not_editable`; `409 transition_conflict`. Novos (12) — `422
  title_has_pending_cheque`, `cheque_amount_mismatch`, `cheque_linked_unlink_first`, `cheque_not_linked`,
  `cheque_not_unlinkable`; `400 expected_state_required`, `invalid_justification`, `aggregate_range_too_wide`; `409
  reconciliation_stale`, `cheque_write_conflict`; `403 unreconcile_forbidden`, `unlink_requires_privilege`. Da quitação
  do pátio (1) — `422 yard_settlement_entry_immutable`. Do conflito de gravação (1) — `409 ledger_conflict_retry`. Do reenvio do avulso (1,
  B-GRV-AVULSO-REENVIO) — `409 client_action_conflict`.
  De desfazer em conta desativada (1) — `422 undo_reason_required`.
  De baixa, lançamento avulso e edição de título de quitação (2) — `422 settlement_date_in_future`, `422 yard_settlement_title_amount_immutable`.
  Do segundo estorno e do par de estorno (2) — `409 already_reversed`, `422 reversal_pair_immutable`.
  Novos FORA da lista da tela (o 12b não os alcança: a devolução é da tela de Cheques, B-SAN3-24; `group_by`/`from`/`to`
  são montados pela própria tela): `400 bounce_reason_required`, `invalid_group_by`, `invalid_from`, `invalid_to`.
- **Datas civis e valor quitado.** Nas listas de títulos e lançamentos, `from` e `to` no formato `AAAA-MM-DD` incluem o dia inteiro de São Paulo. Para títulos já gravados à meia-noite UTC, vale a data civil originalmente gravada. Limites com horário continuam sendo instantes. A baixa individual e o lançamento avulso recusam data de ocorrência futura com `422 settlement_date_in_future`. O `PATCH /financial-titles/:id` recusa mudança no valor do título da quitação do pátio com `422 yard_settlement_title_amount_immutable`.
- **Conflito de gravação no caixa (B-GRV-FIN-DEADLOCK-BAIXA-ESTORNO).** Toda porta que grava ou exclui lançamento — `POST
  /financial-entries`, `POST /financial-titles/:id/pay`, `POST /financial-entries/:id/reverse`, `DELETE /financial-entries/:id`,
  `POST /cheques/:id/clear`, `POST /cheques/:id/bounce` e `POST /impound-processes/:processId/charges/settle` — repete sozinha,
  até 3 tentativas, a transação que o banco desfez por conflito. Esgotadas: `409 FINANCIAL_ENTRY_CONFLICT`
  `ledger_conflict_retry`, mensagem "Outra pessoa movimentou este título ou esta conta ao mesmo tempo. Nada foi gravado; tente de novo.",
  nada gravado; repetir a mesma ação é seguro. Compensar cheque em conta inativada durante a ação → `422
  account_inactive`; com o cheque desvinculado durante a ação → `409 transition_conflict`; nos dois, nada gravado.
- **Desfazer em conta desativada (`financial_undo_inactive_account@2026-12-23.b-grv-fin-deadlock-f2`).** `POST
  /financial-entries/:id/reverse` e `DELETE /financial-entries/:id` aceitam no corpo, de forma aditiva, `reason` (até 500
  caracteres; só espaços conta como ausente; acima, `400 invalid_reason`). Em conta ATIVA ele é opcional. Em conta DESATIVADA
  o estorno, a exclusão e a devolução de cheque compensado (`POST /cheques/:id/bounce`, que já aceita `reason`) só acontecem
  com ele: sem motivo → `422 undo_reason_required`, nada gravado; é a última checagem, depois de `409 already_reversed` e (no estorno e na exclusão) de
  `422 period_closed`. O motivo fica na descrição do contra-lançamento ou do lançamento excluído, no `bounce_reason` do cheque
  e, no estorno e na exclusão, na auditoria (`justification`). Dinheiro novo na conta desativada (avulso, baixa, compensação,
  quitação) segue `422 account_inactive`.

- `POST`/`PATCH` `/financial-titles` com `costCenterId`/`financialCategoryId` referenciando centro de custo
  ou classificação financeira inexistente, de outra organização ou inativa → `400 FINANCIAL_TITLE_INVALID`
  `invalid_cost_center_reference` / `invalid_financial_category_reference` (lista fechada, B-LEG-M12-08; o
  `category` texto livre continua aceito como fallback/snapshot).

- **`GET /financial-accounts` (B-LEG-M04-01):** o filtro `search` acima de 160 caracteres → `400
  FINANCIAL_ACCOUNT_FILTER_INVALID` `invalid_search`.
- **Cliente nasce completo (F14, `POST`/`PATCH` `/customers` e cadastro rápido do título):** cliente novo exige
  `document` (CPF ou CNPJ) e um contato (`phone` ou `email`); sem eles → `422 CUSTOMER_INVALID`
  `customer_incomplete` ("Cliente incompleto. Informe: …"), nada gravado. CPF/CNPJ com dígito errado → `400
  CUSTOMER_INVALID` `invalid_document` (no atalho, `400 FINANCIAL_TITLE_INVALID`); o documento é gravado só com
  dígitos. Documento já cadastrado, com ou sem pontuação → `409 CUSTOMER_CONFLICT` `duplicate_document`; o
  atalho do título reaproveita o cliente achado. Em `PATCH`, campo ausente ou vazio não apaga o que está gravado,
  e o `document` enviado passa pela mesma conferência. Cadastro antigo incompleto não é alterado.
- **`POST`/`PATCH` `/financial-titles` com cadastro rápido de pessoa (campo `party`, B-LEG-M04-01):** `party`
  precisa ser um objeto com os campos do cadastro (senão `400 FINANCIAL_TITLE_INVALID` `invalid_party`);
  `party` e `party_id` juntos → `400 FINANCIAL_TITLE_INVALID` `party_conflict`; `party_id` que não existe na
  organização ou cujo tipo não casa com o declarado → `400 FINANCIAL_TITLE_INVALID` `invalid_party_reference`;
  mais de um fornecedor com o mesmo documento no reuso determinístico → `409 FINANCIAL_TITLE_CONFLICT`
  `ambiguous_party` (não funde; aguarda a mesclagem do módulo de pessoas).
  Em `PATCH /financial-titles/:id`, o título preserva o mesmo `id`, a resposta mantém `data` e acrescenta
  `party` no mesmo formato do POST; criação/reuso da pessoa e atualização do vínculo commitam na mesma UoW.
  O payload `party` é validado pelos parsers CANÔNICOS do módulo alvo (A-SEG-01): o que `POST /customers`
  ou `POST /suppliers` recusa, o atalho recusa igual, e a normalização é a mesma (e-mail de fornecedor em
  minúsculas; cliente preserva a caixa). O erro de validação da pessoa volta no envelope financeiro
  `400 FINANCIAL_TITLE_INVALID` com o `reason` do módulo alvo: `invalid_document`, `invalid_phone`,
  `invalid_email`, `invalid_address`, `invalid_city`, `invalid_state`, `invalid_zip_code`, `invalid_notes`,
  `invalid_category`. A validação roda ANTES do reuso por documento — documento já cadastrado não a dispensa.

**Histórico bancário na baixa e no lançamento avulso (inancial_entry_history@2026-12-13.b-leg-m12-08h):**
POST /financial-titles/:id/pay e POST /financial-entries aceitam inancial_category_id (UUID) opcional na API.
Quando presente, o servidor só grava categoria visível à organização (ou global), ativa e com kind=HISTORICO; qualquer
outro caso — inexistente, inativa, ORIGEM ou privada de outra organização — responde 400 FINANCIAL_ENTRY_INVALID
invalid_financial_category_reference, com o mesmo corpo para não revelar existência em outra organização. O
lançamento devolve inancialCategoryId em create/get/list e omite 	enant_id, client_action_id e deleted_at. A
baixa grava o lançamento e o abatimento/status do título na MESMA transação; falha em qualquer passo desfaz os dois. O
estorno copia o inancialCategoryId do original. A UI das duas telas exige a escolha; a coluna continua anulável para
o acervo e para portas internas fora das duas telas.
**Permissões de título (`financial_title_permissions@2026-12-04.b-leg-m04-02a`):**

**Baixa agrupada, caixa do dia e pátio do dinheiro (`financial_settlement_batch@2026-12-22.b-j4`):**

- **Pátio do lançamento.** Todo lançamento novo (`POST /financial-entries`, `/financial-titles/:id/pay` e o lote) carimba UM
  pátio em `yard_id`. Sem `yard_id` no pedido vale o pátio do título e, na falta dele, o único pátio da conta; conta de
  vários pátios → `400 yard_id_required`. Conta que não serve a pátio nenhum segue sem pátio e sem caixa para quem vê a
  organização inteira; para os demais, `400 yard_id_required`. Título sem pátio só se paga por quem vê a organização inteira. Pátio fora do alcance do usuário, de outra organização ou inexistente →
  `404 yard_not_found`, sempre igual. Pátio visível a que a conta não serve → `422 account_not_linked_to_yard`.
  `POST /financial-titles` e `POST /cheques` aceitam `yard_id` opcional, com a mesma conferência, e a lista e o detalhe do título trazem `yardId`; o cheque vinculado herda o
  pátio do título, e o dinheiro da compensação e da devolução herda o do cheque.
- **Reenvio do lançamento avulso.** Com a mesma `client_action_id`, `yard_id` diferente do gravado é outro pedido: `409
  client_action_conflict`. Sem `yard_id` no reenvio, vale o que o servidor carimbou. Quem não alcança mais o pátio do lançamento
  recebe a mesma recusa, sem detalhe. O lote também repete sozinho o conflito que o banco desfez (`409 ledger_conflict_retry`).
- **Quem vê o quê.** Lista, detalhe, agregado, edição, exclusão, conciliação e estorno de lançamento só alcançam os pátios
  do usuário; fora deles, o mesmo 404 do inexistente. Lançamento antigo sem pátio só aparece a quem vê a organização
  inteira. Em `GET /financial-accounts/:id/balance` e `/statement`, `consolidated: true` só quando o usuário vê todos os
  pátios da conta; quem vê parte recebe `consolidated: false`, as linhas dos pátios dele e `null` em abertura, saldos (também
  o de cada linha) e totais. O número parcial nunca sai com cara de saldo da conta.
- **Cheque e título por pátio (`financial_yard_scope@2026-12-23.b-seg-financeiro-patio`).** Quem não vê a organização inteira só
  vê, soma e altera cheque e título cujo pátio está entre os dele. Lista, `pagination.total` e `aggregate` já vêm recortados.
  Cheque ou título de outro pátio, sem pátio, de outra organização ou inexistente têm a MESMA resposta em todas as rotas de
  `/cheques/:id` e `/financial-titles/:id` (inclusive `pay` e `history`): `404 cheque_not_found` ou `404 title_not_found`, antes
  de qualquer `403` de lado.
  - Nascimento do título (`POST /financial-titles`, `/installments`, `/installments/preview` e `POST /:origem/:id/payable`): vale o
    `yard_id` pedido, depois o único pátio da conta, depois o único pátio do usuário. Sem nenhum, quem vê a organização grava sem
    pátio e os demais recebem `400 yard_id_required`. `yard_id: null` ESCRITO é despesa geral: só para quem vê a organização.
  - Nascimento do cheque: conta de vários pátios sem escolha → `400 yard_id_required`, para todos.
  - Conta fora do alcance do usuário, no título ou no cheque, responde como a inexistente: `400 invalid_account_reference`.
  - Repetição (`client_action_id`): a mesma chave com outro `yard_id` → `409 client_action_conflict`. Se o título gravado saiu do
    alcance, a repetição nunca o devolve: `404 yard_not_found` quando o pedido escreve o pátio perdido, `409
    client_action_conflict` quando não escreve pátio.
  - `POST /cheques/:id/clear` e `/bounce` aceitam `yard_id` só para o cheque antigo sem pátio: vale o pedido ou o único pátio da
    conta; conta de vários pátios sem escolha → `400 yard_id_required`. O pátio fica gravado no cheque e no lançamento. Se o
    cheque receber pátio enquanto a operação aguarda a trava do título, usa-se o pátio gravado, ignorando a escolha do pedido.
  - Cheque visível ligado a título que o usuário não vê: compensar e devolver o já compensado → `422 title_yard_pending`, e nada
    muda. A mensagem diz o que fazer: pedir a quem vê a empresa inteira para compensar ou devolver o cheque.
  - Conta por pátio. `GET /financial-accounts` e o detalhe só trazem a conta que serve a algum pátio do usuário; a de fora responde
    o mesmo 404 da conta inexistente. A conta que ele só vê em parte vem com o saldo de abertura `null`. Alterar ou inativar essa
    conta → `403 account_scope_forbidden`, e nada muda. Criar conta só para quem vê a organização inteira: `403
    organization_scope_required`.
  - Resumo (`GET /financial-summary`): o caixa soma só as contas que o usuário vê inteiras. Quando alguma fica de fora, `cash` traz
    `consolidated: false`; sem conta de fora, a chave não vem.
  - `GET /:origem/:id/payable` com título fora do alcance → `{ data: null }`; `DELETE` → `404 title_not_found`; `POST` segue `409
    source_already_launched`, porque a origem é visível.
- `GET /api/v1/reports/billing?view=services` inclui `data.totals.quantity` somente na visão Serviços.
  É um decimal assinado de duas casas, com `"0.00"` no conjunto vazio. No CSV/XLSX desta visão,
  Valor ocupa a coluna M e Quantidade, a N, com o total no resumo.
- `GET /api/v1/reports/billing?view=monthly_dailies` inclui `vehicleTypeName` no grupo por veículo, vindo do tipo vinculado ao processo. A folha percorre a paginação da lista e exibe os valores unitários congelados de `lines[].unitAmount` das linhas com `days: 1`. Com mais de um unitário, exibe os valores distintos. O rodapé usa os totais do servidor para o conjunto filtrado.

- **`POST /financial-title-settlement-batches`** — `{ yard_id, client_action_id, occurred_at, direction: "in"|"out", titles: [{
  financial_title_id, parts: [{ amount, payment_method, account_id, financial_category_id?, cheque?: { bank, cheque_number,
  due_date? } }] }] }`. Tudo ou nada: qualquer recusa não grava nada. As partes de cada título somam exatamente o saldo aberto
  (`422 settlement_amount_mismatch`). Resposta `201` com `{ id, yardId, status, clientActionId, occurredAt, titleIds, entryIds,
  chequeIds, replayed }`; `status` é `settled` ou `pending_cheque` (o cheque não paga o título antes de compensar). Repetir o
  mesmo pedido com a mesma chave devolve `200` e o mesmo lote; a mesma chave com outro pedido → `409 client_action_collision`.
  - Até 100 pagamentos por lote, somando as partes (`422 settlement_batch_too_large`), e até 10 por título.
  - Cheque cobre um título só (`422 check_shared_across_titles`) e sozinho (`422 check_must_cover_title_alone`). Registrar cheque
    no lote pede a mesma chave de `POST /cheques`: sem `cheques:create` → `403 cheque_create_forbidden`.
  - Valem as recusas da baixa: `404 title_not_found`, `403 direction_forbidden`, `400 invalid_financial_category_reference`, `422
    period_closed`, `account_inactive`, `currency_mismatch`, `title_cancelled`, `title_already_paid`, `title_has_pending_cheque`,
    mais `422 direction_mismatch` (título do outro lado) e `duplicate_title`.
  - Prazo estourado → `503 settlement_batch_timeout`: nada foi gravado, e a nova tentativa usa a mesma chave.
- **Caixa do dia.** RECEBER em dinheiro físico (`payment_method: "cash"`) com pátio — baixa a receber, entrada avulsa, quitação do
  pátio ou lote a receber — exige caixa aberto do pátio e da conta: `422 cash_session_required`. Saída (despesa, conta a pagar) e
  estorno não exigem; com caixa aberto entram nele, e sem ele gravam sem caixa. Pix, cartão, transferência, boleto e cheque não
  passam pelo caixa. O estorno entra no caixa aberto agora, não no do lançamento original. Um caixa aberto por pátio e conta (`409
  cash_session_already_open`). Fechar: esperado = abertura + entradas − saídas; contado diferente sem `difference_justification` →
  `422 cash_session_difference_justification_required`. O fechamento não cria lançamento. Caixa de outro pátio, fechado ou
  inexistente → `404 cash_session_not_found`.
- **Saldo da gaveta.** Saída financeira em dinheiro, estorno de entrada ou exclusão de entrada em caixa aberto que supere o saldo disponível responde `409 cash_drawer_insufficient`, sem gravar alterações. A saída pelo balcão mantém `422 cash_out_insufficient_drawer`. As conferências usam a trava da sessão de caixa.
- **Estorno de saída do caixa.** `POST /financial-entries/:id/reverse` de lançamento originado em saída de caixa responde `409 cash_out_reverse_use_cashier`; o estorno deve ser feito pelo próprio caixa. `DELETE /financial-entries/:id` para essa saída responde `409 cash_out_entry_immutable` com a mesma orientação.
- **Excluir dinheiro já contado.** `DELETE /financial-entries/:id` de lançamento de caixa fechado → `409 cash_session_closed`;
  corrige-se com estorno.

- Nove chaves novas: `financial_titles:delete` e `financial_receivables:read|create|update|delete` /
  `financial_payables:read|create|update|delete`. A chave `financial_titles:<ação>` continua GERAL (vale
  para os dois lados); a de lado vale só para o seu. Nada do que existia muda de dono.
- Portão da rota: `requireAnyPermission([geral, lado a receber, lado a pagar])` da ação. Sem nenhuma →
  `403 FORBIDDEN` com `reason: "permission_required"` (inalterado).
- Regra do lado (serviço, sempre): permite se o ator tem a chave do LADO, ou tem a GERAL e o lado não está
  negado. A negação individual vigente vence as duas. Recusa → `403` com
  `{ error: { code: "FINANCIAL_TITLE_FORBIDDEN", reason: "direction_forbidden", message } }`.
- Pesquisa por `party_name` exige `parties:read_personal`. Sem ela, `403 FINANCIAL_TITLE_FORBIDDEN` com
  `reason: "permission_denied"`; nas liquidações, `403 FINANCIAL_SETTLEMENT_FORBIDDEN` com o mesmo `reason`.
- Ordem dos desfechos: o `404 title_not_found` de outra organização vem SEMPRE antes do `403` de lado.
- `GET /financial-titles`: `?direction=` de lado não permitido → `403 direction_forbidden`; sem `direction`,
  quem só tem um lado recebe a lista só daquele lado, nos `items` **e** em `pagination.total`.
- `DELETE /financial-titles/:id` exige `financial_titles:delete` (ou a do lado). Quem só tem
  `financial_titles:update` recebe `403 permission_required`.
- Concessão: `financial_titles:delete` → super_admin, platform_admin, tenant_admin, finance, legacy_finance;
  as 8 chaves de lado → super_admin, platform_admin, tenant_admin. O complemento
  `legacy_complement_manage_financial_titles` lê, lança e edita, e NÃO exclui. Nenhum perfil pronto carrega
  um lado sozinho (composição do M11-07).
- Caminhos internos NÃO passam pela regra de lado e mantêm a guarda que já têm: faturamento de OS
  (`financial_titles:create`), contas a pagar por origem de frota (`financial_titles:read|create|update`,
  inclusive o "retirar", que usa `deleteUnchecked`) e liquidação (`financial-entries`).

**Conta prevista no título avulso.** `POST /api/v1/financial-titles` exige `account_id` (ou `accountId`) na criação. A ausência responde 422 `creation_requirement_missing` com campo `account_id`. Reenvio idêntico de título legado sem conta continua disponível.

**Lançamento em parcelas (`financial_title_installments@2026-12-04.b-leg-m04-02b`):**

- `POST /api/v1/financial-titles/installments` — permissão de CRIAR do lado declarado no corpo (regra por
  lado da 02a). Corpo: `{ direction, party_type, party_id? | party? (cadastro rápido), party_name?,
  document?, description?, category?, issue_date?, status? ("open"|"scheduled"), currency?, account_id?,
  cost_center_id?, financial_category_id?, origin_category_id?, document_type_id?, total_amount,
  installments, client_action_id }`. `client_action_id` é OBRIGATÓRIO: sem ele → `400 client_action_id_required`.
  `tenant_id` no corpo é ignorado (o tenant vem dos claims).
- `installments` aceita DUAS formas: grade GERADA `{ count, first_due_date, interval_months? }`
  (`count` inteiro de 1 a 99; `interval_months` inteiro de 1 a 12, padrão 1) ou grade INFORMADA
  `[{ due_date, amount }, …]` (cada parcela exige `due_date` em `AAAA-MM-DD`; não há regra de ordem).
  Quantidade fora do intervalo → `400 invalid_installments`; vencimento em outro formato →
  `400 invalid_due_date` (ou `400 due_date_required` na grade informada).
- **Regra do centavo (uma função só, `financial-title.installments.ts`).** `total_amount` e cada `amount`
  aceitam número ou texto que case `^\d{1,10}(\.\d{1,2})?$` DEPOIS de `String(valor)`; a regex é a primeira
  validação, então `-1`, `1e3`, `0.1 + 0.2` e terceira casa → `400 invalid_amount_precision` (nada é
  arredondado calado). Zero → `400 invalid_amount`. Acima do `numeric(12,2)` → a mesma regex recusa a parte
  inteira de 11 dígitos; o `422 amount_overflow` fica como rede de defesa. Grade gerada:
  `base = totalCentavos div count` nas parcelas 1…count−1 e **a última = `total − base × (count − 1)`**;
  `base = 0` → `422 installment_amount_too_small`. Grade informada: `Σ centavos == totalCentavos`, senão
  `422 installment_sum_mismatch` e **nada** é gravado. Vencimento da parcela *k* =
  `first_due_date + (k−1) × interval_months` meses de calendário, SEMPRE a partir do dia da PRIMEIRA
  parcela, com fim de mês fechado no último dia do mês alvo (31/01 → 28/02 → **31/03**).
- `201 { data: { launch: { id, direction, totalAmount, installmentsCount, document }, titles: [ <DTO do
  título>, … em ordem de parcela ] }, party?: <como no cadastro rápido>, replayed: false }`.
  `200 { …mesmo data…, replayed: true }` na repetição da mesma chave com o mesmo pedido — `party` NÃO
  volta (o vínculo está no `partyId` de cada título).
- **Chave contra duplicidade:** `UNIQUE (tenant_id, created_by, client_action_id)` em
  `financial_title_launches`. Mesma chave com pedido DIFERENTE → `409 FINANCIAL_TITLE_CONFLICT`
  `client_action_conflict`, e nada de novo é gravado. A impressão digital (`request_fingerprint`) é o
  sha-256 do JSON canônico do pedido NORMALIZADO (padrões resolvidos antes do hash; `issue_date` só entra se
  informado), então um reenvio semanticamente igual devolve o MESMO lançamento, nunca 409.
- **Ordem das operações:** (1) valida a entrada inteira e as referências sem escrever; (2) regra de lado;
  (3) leitura RÁPIDA da chave FORA de transação (repetição não toma trava nem depende do mês estar
  aberto); (4) pré-checagem de período; (5) unidade de trabalho na ordem de travas
  **período → lançamento → pessoa → títulos**, com `claim` = `INSERT … ON CONFLICT DO NOTHING RETURNING`
  (o perdedor espera o vencedor decidir e relê). Qualquer falha em (5) desfaz TUDO: 0 títulos, 0
  lançamento, 0 pessoa nova.
- `POST /financial-titles` **com** `client_action_id` passa pelo mesmo mecanismo: cria um lançamento de
  `installments_count = 1` na mesma unidade e liga o título como parcela `1/1`. Repetição com o mesmo
  pedido → `200` com o MESMO título e o corpo igual ao do `201` (sem campo novo); pedido diferente → `409`.
  **Sem** a chave, nada muda (o título nasce sem lançamento e sem parcela); faturamento de OS e origem de
  frota não passam por aqui. Janela legada: um título criado ANTES deste contrato com a mesma
  `client_action_id` na organização é devolvido como replay (nenhum título novo).
- `POST /api/v1/financial-titles/installments/preview` — mesma entrada sem `client_action_id`, permissão de
  CRIAR, **não escreve nada** e **não valida período**. `200 { data: { totalAmount, installments:
  [ { number, label, dueDate, amount } ] } }` pela MESMA função do lançamento: é a única fonte da grade
  para a tela (a tela não soma nem divide).
- `GET /api/v1/financial-titles/next-document?direction=receivable|payable` — permissão de CRIAR do lado.
  `200 { data: { suggestion: "1235" } }`: o maior `document` PURAMENTE NUMÉRICO (`^[0-9]{1,9}$`) entre os
  títulos NÃO EXCLUÍDOS da organização e da direção, mais 1; sem nenhum → `"1"`. É só sugestão: não reserva
  e não é único.
- **Origem e forma no título.** `origin_category_id` (aceito no `POST /financial-titles`, no `…/installments`
  e no `PATCH`) tem de ser categoria ATIVA, VISÍVEL à organização e de `kind = ORIGEM` → senão
  `400 invalid_origin_category_reference`. `document_type_id` (forma de pagamento PREVISTA; não muda o meio
  da baixa) tem de ser DocumentType ATIVO da organização → senão `400 invalid_document_type_reference`.
  `financial_category_id` NÃO muda de regra (histórico continua aceitando qualquer tipo); a origem
  automática do ERP (`source_type`/`source_id`) continua separada. No `PATCH`, ausente = não muda (não há
  "limpar").
- **DTO aditivo** (lista e detalhe): `originCategoryId`, `documentTypeId` e
  `installment: { launchId, number, total, label } | null` (o rótulo `NN/NN` é derivado no servidor). Nada
  sai, nada muda de nome, e `tenant_id` continua de fora. Filtros novos em `GET /financial-titles`:
  `launch_id`, `origin_category_id`, `document_type_id`.
- **Saldo em aberto da linha (B-LEG-M04-07).** Lista e detalhe trazem `openBalanceCents` (inteiro, em centavos):
  `amount − paidAmount − abatementAmount`, a MESMA conta do `balanceCents` do recorte. É a conta crua: em título com
  pago mais abatimento acima do nominal sai negativo, e a tela mostra zero. A tela não calcula saldo por conta própria.
- **Todos os títulos de uma pessoa (B-LEG-M04-07).** Sem `view`, `GET /financial-titles` também filtra por `party_id`
  (UUID; malformado → `400`), em qualquer situação do título e com o recorte de lado do ator.
- Erros herdados do `POST /financial-titles`: `invalid_direction`, `party_name_required`,
  `invalid_account_reference`, `invalid_cost_center_reference`, `invalid_financial_category_reference`,
  `invalid_party_reference`, `party_conflict`, `ambiguous_party`, `422 period_closed`.

**Histórico de alterações do título (`financial_title_history@2026-12-04.b-leg-m04-02c`):**

- `GET /api/v1/financial-titles/:financialTitleId/history?limit=` — permissão de LEITURA do lado do título
  (regra por lado da 02a). `200 { items: [ { id, kind, occurredAt, changes, actor: { userId, name } } ] }`,
  do mais novo para o mais antigo. `limit` inteiro de 1 a 100 (padrão 50); fora do intervalo, ou valor que
  não seja só dígitos → `400 FINANCIAL_TITLE_FILTER_INVALID` `invalid_limit`. Outra organização →
  `404 title_not_found`, que vem SEMPRE antes do `403 direction_forbidden`. Vale para título EXCLUÍDO: o
  excluído some da lista padrão e continua consultável aqui (e em `include_deleted=true`).
- `kind` é lista fechada (`CHECK` no banco): `launched` · `updated` · `status_changed` · `deleted`.
- `changes` por `kind` — lista FECHADA, nada além disto é gravado:
  - `launched` (título criado por `POST /financial-titles` ou por `…/installments`):
    `{ launchId?, installmentNumber?, installmentTotal?, amount, dueDate }`. O vínculo de parcela aparece só
    quando o título nasceu de um lançamento; lançamento em N parcelas grava N linhas, uma por parcela.
  - `updated` (`PATCH` que mudou algo): um par `{ from, to }` por campo QUE MUDOU entre `amount`, `dueDate`,
    `document`, `accountId`, `costCenterId`, `financialCategoryId`, `originCategoryId`, `documentTypeId`,
    `partyId`, `category` e `status` (quando o `PATCH` de valor recalcula a situação). Quando a Frota corrige
    a data do abastecimento vinculado, inclui também `issueDate` e `competencia` alterados; o PATCH financeiro
    não aceita esses campos. `partyName` e
    `description` entram SÓ como `{ changed: true }` — nome de pessoa e texto livre nunca vão para o
    histórico. `PATCH` que não muda nada não grava linha.
  - `status_changed` (`PATCH …/status` que mudou a situação): `{ status: { from, to } }`. Pedir a situação
    que já está → `200` e nenhuma linha.
  - `deleted` (`DELETE`, inclusive o "retirar" de frota, que reusa a exclusão): `{ status, amount }` do
    momento.
- **Mesma transação (A20).** A linha é gravada DENTRO da unidade de trabalho da alteração: se o histórico
  falhar, a alteração NÃO acontece (título, lançamento e pessoa nova voltam juntos). `PATCH …/status` passa
  a correr na unidade (período → linha do título travada → transição → CAS → histórico); o comportamento
  externo é o de antes, inclusive o `409 title_status_conflict` da retentativa única.
- Liquidação e estorno NÃO gravam aqui (têm o lançamento de caixa; M04-03). A auditoria de segurança
  (`audit_logs`, de melhor esforço) continua como está: são dois registros com fins diferentes, e o
  histórico não a substitui nem a duplica.
- `financial_title_changes` é só-inserção (gatilho recusa `UPDATE` e `DELETE`), com RLS ligado E forçado,
  `UNIQUE (tenant_id, id)`, índice `(tenant_id, title_id, occurred_at)` e FK composta
  `(tenant_id, title_id)` → `financial_titles(tenant_id, id)` `RESTRICT`: o histórico nunca cruza
  organização e um título com histórico não se apaga por baixo dele.

**Contrato da tela "Nova conta a pagar / a receber" (`financial_title_screen@2026-12-04.b-leg-m04-02c`; a tela é do M04-07 — aqui fica o que ela pode esperar do servidor):**

- **Tela-modelo e regras (para o plano do M04-07 citar):** `frontend/src/modules/finance/pages/FinanceiroPage.tsx`
  e `frontend/src/modules/finance/accounts/components/NovaContaModal.tsx` (formulário existente do
  Financeiro); skills `ts-frontend-full` e `ui-ux-pro-max`; **uma** aparência por tela e lote aprovado pelo
  dono (`EM-GLOBAL-padrao-telas-respostas-0412.md`, P2 e P9: modal curto, página longa, confirmação com
  motivo); cor só por token.
- **Campos e de onde vêm:** direção (aba); pessoa (`GET /customers` / `GET /suppliers`, ou cadastro no ato
  por `party`); documento (`next-document` preenche a sugestão, editável); emissão; total; parcelas
  (quantidade + primeiro vencimento + intervalo, ou grade editada); forma (`GET /document-types`);
  histórico e origem (`GET /financial-categories?kind=HISTORICO|ORIGEM`); centro de custo
  (`GET /cost-centers`); caixa (`GET /financial-accounts`); descrição.
- **Prévia:** a cada mudança de total, quantidade, primeiro vencimento ou linha da grade, a tela chama
  `…/installments/preview` e mostra `number`, `label`, `dueDate`, `amount` e o total; **a tela não soma nem
  divide**. Com grade editada, o erro `installment_sum_mismatch` é exibido na própria grade.
- **Salvar:** a tela gera um `client_action_id` (UUID) ao abrir o formulário e o reenvia em toda repetição;
  `201` e `200 replayed` são o mesmo sucesso.
- **Editar / cancelar / excluir** (no detalhe da linha, `frontend/src/modules/finance/entries/components/TitleDetail.tsx`):
  `PATCH`, `PATCH …/status` (`cancelled`), `DELETE` (só com a chave de excluir); histórico por `…/history`.
- **Estados obrigatórios (§7 do contrato):** carregando, vazio, erro, acesso não permitido (403
  `permission_required` e `direction_forbidden`), dado desatualizado.
- **Mensagens por código** (o texto é da tela; o código é este contrato): `period_closed`,
  `amount_below_paid`, `title_has_payments`, `title_has_pending_cheque`, `installment_sum_mismatch`,
  `installment_amount_too_small`, `invalid_amount_precision`, `client_action_conflict`,
  `direction_forbidden`.
**Listas do Financeiro — títulos em aberto e liquidações (`financial_lists@2026-12-09.b-leg-m04-03a`):**

- `GET /api/v1/financial-titles?view=receivable_open|payable_open` — permissão de LEITURA
  (`financial_titles:read` OU a chave do lado; regra por lado da 02a). A vista seleciona o predicado de
  ABERTO: `status ∈ {open, scheduled, partially_paid, in_dispute}` e `deleted_at IS NULL` (quitada e
  cancelada ficam fora; a parcial aparece em aberto ENQUANTO houver saldo e, ao mesmo tempo, nas
  liquidações). Filtros: `party_id`, `party_name` (busca normalizada — sem acento, sem maiúsculas),
  `document_type_id` (forma PREVISTA, do título), `financial_category_id`, `cost_center_id`,
  `origin_category_id`, `account_id`, `search` (nome OU documento, normalizado), `from`/`to` (período do
  VENCIMENTO, R9), `direction`, `status`, `overdue`, `limit` (1–100, padrão 20), `offset`.
- **Datas CIVIS (R9).** Com `view`, `from`/`to` são `YYYY-MM-DD` inclusivos interpretados no fuso do
  negócio; a data civil do vencimento ancorado em meia-noite UTC EXATA ("só data" do legado) é a data UTC,
  e a de qualquer outro instante é a data no fuso do negócio. Formato ou dia inválido → `400
  FINANCIAL_TITLE_FILTER_INVALID` (`invalid_from`/`invalid_to`). SEM `view`, a rota responde como
  antes (filtros lenientes, envelope sem `aggregate`), mais o filtro por `party_id` (B-LEG-M04-07).
- **Resposta com `view`:** o envelope de hoje (`items[]` com os campos atuais, `pagination: { limit,
  offset, total }`) ganha `aggregate: { count, amountCents, paidCents, balanceCents }` — os totais do
  RECORTE INTEIRO (R8), somados no servidor ANTES de `limit`/`offset` e em CENTAVOS (R1);
  `balanceCents = amountCents - paidCents` (o abatimento entra na fatia 03d). Ordem da vista: vencimento
  CIVIL asc, `id` desc. O recorte de lado do ator vale nas linhas E no `aggregate`.
- `GET /api/v1/financial-settlements?view=received|paid` — `view` OBRIGATÓRIA e estrita
  (`received` = baixas de títulos a receber, financeiro-008; `paid` = a pagar, financeiro-012). Portão:
  `financial_entries:read` + regra por lado do título da vista (sem o lado → `403
  FINANCIAL_SETTLEMENT_FORBIDDEN` `direction_forbidden`). Classe de módulo `{finance}`
  (organização sem Financeiro → `403 module_not_enabled`).
- **Liquidação** = UMA linha por LANÇAMENTO: lançamento com `title_id`, não apagado, que NÃO é
  contra-lançamento (`reversal_of` nulo) e NÃO tem estorno ativo (nenhum contra-lançamento vivo apontando
  para ele). Estornado e contra-lançamento ficam FORA das duas listas (o dinheiro voltou); lançamento
  avulso (sem título) não é liquidação. O mesmo título aparece nas duas listas enquanto houver saldo.
- Filtros: os mesmos do título (`party_id`, `party_name`, `search`, `cost_center_id`,
  `financial_category_id`, `origin_category_id`, `document_type_id` — do TÍTULO) MAIS `payment_method`
  (forma REALIZADA, do lançamento — campo DIFERENTE da forma prevista) e `account_id` (a conta onde o
  dinheiro ANDOU, do lançamento — não a conta prevista do título); `from`/`to` são datas civis (R9) pela
  DATA DO PAGAMENTO (`occurred_at`), nunca pelo vencimento. `limit`/`offset` como na lista de títulos.
- **Resposta:** `{ items: [ { entryId, titleId, occurredAt (ISO), amountCents, paymentMethod, accountId,
  partyName, document } ], aggregate: { count, amountCents }, limit, offset }`. `aggregate` é o total do
  recorte inteiro (R8) e soma SÓ o dinheiro dos lançamentos (R2 — o valor nominal do título nunca entra;
  o abatimento entra na fatia 03d). Ordem: `occurred_at` desc, `id` desc.
- Erros de parâmetro nas duas rotas: `view` fora da lista fechada (ou ausente em `settlements`) → `400
  invalid_view`; data inválida → `400 invalid_from`/`invalid_to`; `limit` fora de 1–100 → `400
  invalid_limit`; `offset` negativo → `400 invalid_offset`. Nenhuma resposta traz `tenant_id` (§2.8).
  Nenhuma escrita de dinheiro passa por estas rotas (a baixa segue em `POST /financial-titles/:id/pay`).
- **Totais indisponíveis (defesa fail-closed, R8):** com `view`, a lista de títulos só responde quando o
  repositório calcula o recorte inteiro; se não calcula, responde `500 FINANCIAL_TITLE_INVALID`
  `aggregate_unavailable` e NENHUMA linha sai — lista de dinheiro sem total é pior que erro. É defesa do
  contrato do servidor, não erro de parâmetro: nenhum valor de filtro o provoca, e os repositórios da casa
  (memória e Prisma, com e sem RLS) implementam a agregação. Na lista de liquidações o total é membro
  obrigatório do contrato do repositório, então o mesmo caso não nasce.

**Invariantes de mutação de título (`financial_title_mutation@2026-10-21.b-san3-20`, apenso a `@2026-08-20.b-o6r-02-f6`):**

- `PATCH /financial-titles/:id` é CAS tenant-scoped. Se `amount < paidAmount`, retorna `422`
  `FINANCIAL_TITLE_UNPROCESSABLE` com `reason: "amount_below_paid"`, sem persistir nenhum outro campo
  do PATCH composto. Se `paidAmount > 0`, o mesmo `UPDATE` deriva `status`: igualdade → `paid`;
  valor maior que o pago → `partially_paid`. Sem `amount`, preserva o status.
- `DELETE /financial-titles/:id` é soft-delete CAS tenant-scoped e só casa `paidAmount = 0`. Título
  com pagamento retorna `422 FINANCIAL_TITLE_UNPROCESSABLE`, `reason: "title_has_payments"`.
- Precedência pública: autenticação/RBAC → posse (`404 title_not_found`) → competência fechada
  (`422 period_closed`) → invariante financeira. Assim, outro tenant nunca descobre valor pago ou
  estado de fechamento. Nenhum erro inclui `tenant_id`, PII ou detalhe SQL.
- O banco mantém `0 <= paid_amount <= amount`; violação SQL direta falha com SQLSTATE `23514`.
- (B-SAN3-20, D8) `PATCH /financial-titles/:id/status` é CAS do estado lido: o `UPDATE` casa também
  `status = <lido>`. 0 linhas → relê: apagado → `404 title_not_found`; transição inválida a partir do estado
  fresco → `422 invalid_status_transition` (depois de uma liquidação não há transição manual válida); ainda
  válida → **uma** retentativa com o estado fresco; 0 linhas de novo → `409 title_status_conflict`. A liquidação
  só escreve `paid_amount` por CAS incremental (o caminho de sobrescrita absoluta saiu do repositório).

**Invariantes de desfazimento de lançamento (`financial_entry_undo@2026-12-22.b-grv-estorno-quitacao`, sucede `@2026-10-21.b-san3-20`: o lançamento da quitação do pátio ganha dono próprio, `yard_settlement`, nas duas rotas):**

**Permissão do estorno (`financial_entry_reverse_permission@2026-12-11.b-leg-m04-03b`):** a rota exige `financial_entries:reverse`. A validação mantém a ordem 400 de forma → 404 do lançamento na organização → 403 `direction_forbidden` quando o lançamento tem título e o ator não pode ler aquele lado → 422 das regras de negócio. Lançamento avulso não passa pela regra de lado. A MESMA regra de lado (404 do título antes, `403 direction_forbidden` depois, 422 por último) vale para a baixa (`POST /financial-titles/:id/pay`), para `POST /cheques` com `title_id`, para `PATCH /cheques/:id` que vincula e para `POST /cheques/:id/clear` de cheque vinculado; cheque sem título não passa pela regra. Resíduo (G2.2): ator com `cheques:create`/`cheques:update` ou `financial_entries:create` só por perfil próprio da organização ou concessão individual, sem nenhuma leitura de título, deixa de baixar, de vincular cheque a título, de compensar cheque vinculado e de estornar lançamento que liquida um título (`403 direction_forbidden`).

**Repetição estreita da baixa (`financial_title_pay_replay@2026-12-13.b-leg-m04-03c`):** o `409` da baixa em `POST /financial-titles/:id/pay` com `client_action_id` passa a distinguir DUAS respostas, decididas DEPOIS que a unidade de trabalho já desfez a colisão de chave — nunca durante a transação, e sem nunca repetir o `create` sem a chave.
- **Idempotência** = organização + ator + `client_action_id`, no título. A trava é o índice único parcial `financial_entries_title_client_action_active_key` sobre `(tenant_id, title_id, client_action_id) WHERE client_action_id IS NOT NULL AND deleted_at IS NULL` — **inalterado por esta fatia** (sem migração, sem índice novo); o P2002 segue abortando a unidade e virando `duplicate_payment`, e a classificação é posterior, fora da transação já desfeita.
- **Repetição verdadeira (mesmo ator, mesma ação)** → `409 FINANCIAL_ENTRY_CONFLICT` / `duplicate_payment` com `details: { replayed: true, reversed: <bool>, entry: <corpo 201 idêntico ao da primeira baixa> }`. "Mesma ação" compara ator, valor, conta e meio (e a data informada, quando veio); o `details.entry` é o lançamento ATIVO dono da chave, serializado pelo mesmo DTO do `201`.
- **Qualquer outra colisão** (ator ou corpo diferente, chave vazia/legada sem `created_by`, lançamento não encontrado ou falha ao reler o detentor) → `409 FINANCIAL_ENTRY_CONFLICT` / `client_action_conflict` **sem `details`** (fail-closed): não revela lançamento, ator, organização nem valores.
- **Outra chave, outro título ou outra organização nunca são afetados** (R6.6); uma tentativa que FALHA não queima a chave — a mesma chave grava em seguida pelo fluxo normal.
- **Depois do estorno** (R6.7), o lançamento original continua ativo e dono da chave: o replay ainda devolve `duplicate_payment` com `reversed: true` e NÃO paga de novo.

**Repetição do lançamento avulso (`financial_entry_avulso_replay@2026-12-22.b-grv-avulso-reenvio`):** `POST /financial-entries` sem `title_id` aceita `client_action_id` opcional (até 120 caracteres; a tela manda sempre, um por abertura do formulário). A trava é o índice único parcial `financial_entries_avulso_client_action_active_key` sobre `(tenant_id, client_action_id) WHERE title_id IS NULL AND client_action_id IS NOT NULL AND deleted_at IS NULL`; o índice da baixa (`financial_entries_title_client_action_active_key`) não muda e os dois convivem.
- Primeiro envio → `201 { data }`, como antes. Mesma chave, mesma pessoa e mesmos dados → `200 { data, replayed: true }` com o lançamento já gravado: sem segunda linha no caixa e sem segunda auditoria, mesmo que a conta tenha sido inativada, a competência fechada ou o lançamento estornado entre os dois envios (o replay não re-executa regra de criação; compara e devolve).
- "Mesmos dados" compara ator, conta, direção, valor, meio de pagamento, categoria, categoria financeira, descrição e a data informada — esta só quando veio no pedido; sem data, o servidor usa "agora" e a ausência não é comparada. Moeda informada e diferente da do lançamento → `422 currency_mismatch`, como na criação.
- Mesma chave com dados diferentes, de outra pessoa, ou contra chave legada sem ator (`created_by` nulo — fail-closed) → `409 FINANCIAL_ENTRY_CONFLICT` / `client_action_conflict` **sem `details`**: não revela lançamento, ator, organização nem valores.
- Sem `client_action_id`, nada de replay: cada envio é um lançamento novo (comportamento anterior). A exclusão (`DELETE /financial-entries/:id`) libera a chave: reenviar depois grava lançamento novo com outro id. O estorno não libera.
- Rede ou `5xx` no primeiro envio → nada foi confirmado para o cliente; repetir com a MESMA chave é seguro: ou devolve o `200 replayed` do vencedor, ou grava pela primeira vez.
- Conflito de gravação (`40P01`/`40001`) segue na retentativa interna da unidade (até 3 tentativas); esgotada → `409 ledger_conflict_retry`. Se o detentor da chave sumir entre a colisão (`duplicate_payment`) e a releitura → `409 ledger_conflict_retry` (nada gravado; repetir é seguro). Com `client_action_id`, falha sem resposta de negócio (inclusive ao ler o detentor) → `500`, nunca `400` nem `409`.
**Abatimento de título (`financial_title_abatement@2026-12-14.b-leg-m04-03d`):** `POST /financial-titles/:id/pay` aceita, de forma aditiva, `abatement_amount` e `abatement_reason`. Havendo abatimento, o motivo aparado (1–500) e `client_action_id` são obrigatórios, o valor tem no máximo duas casas e dinheiro + abatimento deve quitar exatamente o saldo. As recusas são `400 abatement_reason_required`, `400 invalid_abatement_reason`, `400 client_action_id_required`, `400 invalid_amount_precision` e `422 abatement_must_settle`. O lançamento e os totais de caixa registram somente dinheiro; o título expõe `abatementAmount`, os totais de títulos expõem `abatementCents` separado e cada liquidação expõe `abatementCents`, mantendo `aggregate.amountCents` somente em dinheiro. O estorno devolve dinheiro e abatimento na mesma unidade e registra uma reversão append-only; outro lançamento do título não pode ser estornado enquanto houver abatimento ativo (`422 title_has_active_abatement`). Alterar o valor do título com abatimento ativo recebe o mesmo reason. Replay compara também o valor do abatimento, nunca o motivo. A auditoria interna `financial_entry.title_settled` registra `abatement_amount` em reais e o `abatement_reason` aparado quando há abatimento, além da direção e da forma de pagamento. O motivo fica restrito à auditoria interna e ao registro de abatimento. Nenhuma resposta expõe `tenant_id` ou dados de armazenamento.

**Diferença do sistema antigo (`financial_title_abatement@2026-12-31.diferenca-sistema-antigo`):** a conta que o sistema anterior quitou por valor menor chega quitada pela carga, com a diferença registrada em origem própria. O título expõe `legacyDifferenceAmount` e mantém `abatementAmount: 0`; a liquidação expõe `legacyDifferenceCents` no lugar de `abatementCents` e `authorMissing: true` quando a baixa não tem autor. Os campos são aditivos e só aparecem quando existem. Nenhuma rota recebe a origem: campo enviado no corpo é ignorado. Estornar a baixa recebe `422 legacy_difference_immutable`, e alterar o valor do título recebe `422 title_has_active_abatement`.

A regra única das duas rotas: **lançamento vinculado a um agregado só se desfaz PELO FLUXO DO
AGREGADO.** `DELETE /financial-entries/:id` e `POST /financial-entries/:id/reverse` recusam com
`422 FINANCIAL_ENTRY_UNPROCESSABLE` e um `reason` que nomeia o dono do vínculo:

| `reason` | Quando | Rota de saída correta |
|---|---|---|
| `payout_counter_mismatch` | O lançamento avulso original não corresponde à conta, à moeda ou ao valor positivo do contra-lançamento de repasse, ou não é elegível como original. | Nenhuma: a validação recusa antes de gravar a contrapartida. |
| `reversal_pair_immutable` | O lançamento é contrapartida de estorno, ou (no `DELETE`) já foi estornado. | Nenhuma: o par é indivisível. |
| `settlement_entry_immutable` | O lançamento liquida um título (`title_id` preenchido) e a rota é `DELETE`. | `POST /:id/reverse` — devolve o pagamento ao título na MESMA unidade. |
| `cheque_entry_immutable` | O lançamento é ponta de um cheque ativo (`cleared_entry_id` ou `bounce_entry_id`), em qualquer das duas rotas. | `POST /cheques/:id/bounce` — a máquina de estados do cheque. |
| `yard_settlement_entry_immutable` | O lançamento nasceu da quitação de um veículo no pátio (`impound_manual_settlements.entry_id`), em qualquer das duas rotas e para qualquer papel. | Nenhuma ainda: o Financeiro desfaria só o dinheiro, e a custódia seguiria quitada. O estorno completo da quitação é do bloco M03-08. |

**Precedência pública, por rota** (a IDENTIDADE do lançamento decide antes da HISTÓRIA dele; um
tenant estranho recebe `404` antes de qualquer regra financeira):

- `DELETE`: `404 entry_not_found` → `422 entry_reconciled` → `422 reversal_pair_immutable` →
  `422 cheque_entry_immutable` → `422 yard_settlement_entry_immutable` → `422 settlement_entry_immutable` →
  `422 period_closed` → `422 undo_reason_required` (só na conta desativada, sem `reason`).
- `reverse`: `404 entry_not_found` → `422 entry_reconciled` → `422 reversal_pair_immutable` →
  `422 cheque_entry_immutable` → `422 yard_settlement_entry_immutable` → `409 already_reversed` →
  `422 period_closed` → `422 undo_reason_required` (só na conta desativada, sem `reason`).

`reverse` de uma liquidação é **permitido** — é o fluxo do agregado título, e devolve o pagamento na
mesma unidade da contrapartida. A exceção é a liquidação feita pela quitação do pátio (linha própria acima). Nenhum destes erros inclui `tenant_id`, PII nem detalhe SQL.

**Indivisibilidade SOB CONCORRÊNCIA (B-O6R-02 ciclos 4–5 · Ω6R-DIN-002 concorrente).** A recusa acima
não vale só na chamada sequencial: `DELETE` e `reverse` do MESMO par **nunca comprometem ambas** sob
concorrência — o efeito líquido no saldo é 0, ou uma delas recusa, SEMPRE. As duas portas serializam no
`SELECT … FOR UPDATE` do lançamento original dentro da unidade (`uow.run`), e o perdedor re-checa sob o
lock, recebendo os MESMOS erros da tabela acima (nunca um `softDelete` cego). No banco, DUAS camadas — e
o texto afirma exatamente o que cada uma sustenta por execução:

- a **metade órfã por SOFT-delete/estorno** (estorno vivo apontando original com `deleted_at`) é recusada
  pelo par de triggers da migration `add_reversal_pair_atomicity` — o `FOR SHARE` do trigger do estorno
  serializa os dois caminhos no row lock do original —, inclusive sob papel `NOBYPASSRLS` com a política
  RLS aplicada (caso `[C10/P14][db][RLS real]`);
- a **separação CRUA do par** — `DELETE` físico do original com estorno vivo e rename da PK do original —
  é recusada **por construção** pela FK composta `financial_entries_reversal_pair_fk`
  (`(tenant_id, reversal_of) → financial_entries(tenant_id, id)`, `ON DELETE/UPDATE RESTRICT`, migration
  `add_reversal_pair_fk`), com SQLSTATE `23503` (casos `[C9/P13]`, sondas (v)/(vii)).

**O limite que resta, nomeado:** triggers + FK amarram a EXISTÊNCIA e a indivisibilidade do par, não o
CONTEÚDO das linhas. Edições cruas fora da classe do par — `UPDATE amount`/`account_id` direto no banco,
`DELETE` físico da **contrapartida** — permanecem possíveis para escritor privilegiado com SQL cru e
**nenhum desenho de par as fecha** (medidas pelo ataque do ciclo 4); a defesa segue sendo autorização +
auditoria, não constraint. Órfãos de **legado** anteriores aos guards não são mutados por migração: o
censo da `add_reversal_pair_atomicity` os conta com WARNING nomeado (`P-O6R-B02-ORFAOS-LEGADOS`,
exercitado pelo caso permanente `[A6][db][censo]`) e o censo fail-closed da `add_reversal_pair_fk`
aborta a validação da FK se existirem referências penduradas. Se esta invariante regredir, as suítes
nomeadas aqui ficam vermelhas — o contrato não sobrevive sozinho: `tests/financial-entries.test.ts`
(corrida em memória e HTTP, as DUAS ordens de disparo) e `tests/financial-entry-delete-reverse-race-db.test.ts`
(barreira determinística + SQL cru contra os triggers, FK, `[RLS real]` e censo, sob Postgres).

**Contrato do sync de despesas (`mobile_expense_sync@2026-10-11.b-o6r-03a`):**

`POST /mobile/sync/expense-actions` recebe `{actions:[{clientActionId, type, payload}]}` (aliases já aceitos
permanecem; `tenantId`, `retryCount` e `createdAt` do envelope NÃO autenticam nada — organização e ator vêm só da
sessão). Tipos aceitos: `expense_report.create`, `expense_item.create`, `expense_report.submit`; qualquer outro
(inclusive `expense_receipt.attach`) → `400 EXPENSE_SYNC_INVALID unsupported_action`.

- **Uma transação por ação, não por lote.** Na mesma transação: o recibo da ação (primeira escrita), o efeito
  (relatório/item/total/status e os eventos de domínio), o resultado no recibo e o evento de prova. Falha em
  qualquer ponto → nada persiste. Erro na ação *k* deixa 1..*k*−1 confirmadas, como antes; o reenvio delas é
  reconhecido como replay.
- **Uma ação é uma só, por organização + `clientActionId`, e pertence a quem a enviou primeiro**
  (`D-03a-MESMA-CHAVE-OUTRO-ATOR = A`, 2026-10-11). Outro usuário que reenviar a mesma ação recebe conflito e
  nada é lançado. (Substitui, para este endpoint, o critério antigo "2 usuários com a mesma chave → 2 lançamentos".)
- **Validação antes de qualquer escrita.** Erro sintático sai `400` sem abrir transação.

Resposta `200 {data:{results:[...]}}`; cada item traz `clientActionId` (o id externo enviado, normalizado),
`type`, `status`, `resultRef`, `replayed` e **`errorCode`** (`null` no sucesso):

| Situação | `status` | `replayed` | `errorCode` | `resultRef` |
|---|---|---|---|---|
| Ação nova válida | `processed` | `false` | `null` | novo |
| Replay fiel, com prova do mesmo ator no agregado original | `processed` | `true` | `null` | original |
| Mesma ação com comando ou tipo diferente | `conflict` | `true` | `payload_mismatch` | original do próprio ator |
| Ação gravada pela versão anterior (sem prova do payload) | `conflict` | `true` | `legacy_payload_unverifiable` | original do próprio ator, ou `null` |
| Recibo ou prova incompletos/contraditórios | `conflict` | `true` | `receipt_unverifiable` | `null` |
| Recibo antigo e novo do mesmo ator para a mesma ação | `conflict` | `true` | `receipt_ambiguous` | `null` |
| A ação pertence a outro usuário | `conflict` | `true` | `action_owned_by_other_actor` | `null` |
| Abastecimento em viatura de outro pátio, sem a OS em que ela rodou | `conflict` | `false` | `invalid_vehicle_reference` | `null` |

Conflito não aborta o lote, não grava nada e não altera o recibo original — é a resposta da TENTATIVA. Em `invalid_vehicle_reference` a chave segue livre: a mesma ação reenviada entra quando a viatura passa a estar no alcance. Em `POST /expense-reports/:reportId/items`, a mesma recusa é o `404 not_found` de viatura inexistente. Ação
legada sem prova do payload exige resolução manual (B-O6R-03b), nunca troca de id para lançar de novo.

Erros do lote: `400 EXPENSE_SYNC_INVALID` (`invalid_actions`/`invalid_action`/`unsupported_action`) · `400
EXPENSE_INVALID` (sintaxe, inclusive `invalid_uuid`) · `403` de leitura sem permissão · `404 EXPENSE_NOT_FOUND`
(`not_found`; `work_order_not_found` para work order inexistente ou de outra organização, também no create/update
REST) · `409 EXPENSE_REPORT_LOCKED` · `422 EXPENSE_REPORT_INVALID` · **`503 EXPENSE_SYNC_UNAVAILABLE sync_busy`**
para falha transitória (contenção, prazo da transação, impasse): reenviar a MESMA ação é seguro.

**Publicação:** sem migração, mas com dado de protocolo novo (chave interna e prova v2). O binário anterior, com a
rota aberta, lança de novo uma ação já gravada pela versão nova — publicação e rollback só com o sync de despesas
fechado (na prática, API parada) ou fix-forward (`P-O6R-B03-PUBLICACAO-SEM-WRITER-ANTIGO`). Suítes que travam este
contrato: `tests/expense-sync-atomic-db.test.ts` (Postgres, papel sem BYPASSRLS), `tests/expense-management-routes.test.ts`
e `tests/expense-sync-fingerprint.test.ts`.

### 3.12 Custódia / Pátios de Recolhimento (SIGPRV — Ω5P)

Fontes: `yard/`, `jurisdiction/`, `tariffs/`, `impound/`, `charging/`, `release/`, `auction/`.
FSM com cadeia de eventos hash-encadeada (invariantes I1–I10). Transições retornam **409** quando
o estado atual não permite o salto.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET/POST/GET:id/PATCH:id | `/yards` (+ `/:id/occupancy`, `/:id/areas`) | `yard:read`/`create`/`update` | Pátios físicos, áreas hierárquicas e ocupação (I1). **Filial obrigatória (B-PATIO-FILIAL-OBRIGATORIA):** `POST` exige `branch_id` de filial da organização, do tipo `FILIAL` e `active`; `PATCH` não aceita `branch_id` nulo e, ao trocar, valida a filial nova (a atual segue aceita mesmo inativa). Erros 422: `branch_required` (`YARD_BRANCH_REQUIRED`), `invalid_branch_reference`, `branch_not_filial`, `branch_inactive` (`YARD_BRANCH_INVALID`); filial fora do recorte do ator restrito → 404 `YARD_NOT_FOUND`, igual a pátio inexistente. **Conta que recebe (B-GRV-PATIO-CONTA-ALHEIA):** `financial_account_id` só é conferida quando muda. Quem vê a organização inteira liga qualquer conta ativa e pode solicitar a retirada (`null`); o ator restrito só liga conta que já serve a um pátio do alcance dele. Recusas: 400 `invalid_financial_account_reference` (`YARD_INVALID`; o mesmo corpo para conta alheia, sem pátio, de outra organização e inexistente), 403 `account_link_forbidden` (`YARD_ACCOUNT_FORBIDDEN`; restrito retirando a conta), 422 `financial_account_inactive` (`YARD_ACCOUNT_INVALID`) e 409 `shared_account_confirmation_required` (`YARD_ACCOUNT_SHARED`) quando a conta já é de outro pátio: repetir com `confirm_shared_account: true`. O 409 traz `error.details` = `{ yardNames, hasYardsOutOfReach?, yardCount? }`: só nomes de pátios do alcance do ator; `hasYardsOutOfReach: true` avisa que há outro, sem nome nem quantidade; `yardCount` só para quem vê a organização inteira. Toda troca grava `yard.financial_account_changed` na mesma transação (id da conta anterior, da nova e se é dividida; sem agência nem número). O GET da lista aceita também `financial_titles:create`; sem a leitura do cadastro, a resposta traz só identificador, nome e situação e a busca olha só o nome. |
| GET/POST/GET/PATCH | `/yard-areas/:areaId` (+ `/spots`) · `/yard-spots/:spotId` | `yard:read`/`create`/`update` | Áreas e vagas do pátio. |
| GET | `/jurisdiction-defaults` | `jurisdiction:read` | Defaults federais (prazos legais/diária/teto/checklist). Com `jurisdiction:create` ou `jurisdiction:update`, `data.dailyServiceOptions` lista os serviços elegíveis como `[{id, name}]`. `data.suggestedDailyServiceId` traz o ID quando há exatamente uma opção e `null` nos demais casos. Esses campos são omitidos para quem só consulta. |
| GET/POST/GET:id/PATCH:id | `/jurisdiction-profiles` | `jurisdiction:read`/`create`/`update` | Perfis normativos (parametrização nacional). **B-LEG-M03-03a:** `dailyModel` aceita `DATE_BASED` (diária por data, rótulo `Por data`) e o perfil ganha `dailyDateMidnightRule`/`dailyDateOvernightRule` (aceitas também como `daily_date_midnight_rule`/`daily_date_overnight_rule` no corpo). As duas regras só podem ser ligadas com `DATE_BASED` e nunca juntas: `422 JURISDICTION_INVALID` com razão `daily_date_rules_require_date_model` ou `daily_date_rules_combination_not_supported`. O `PATCH` valida a combinação RESULTANTE (valor do corpo ?? valor atual), então trocar o modelo sem desligar a regra também é recusado. As regras e os termos de diária do serviço apontado pelo perfil (`free_allowance`/`quantity_cap`) são congelados no retrato do processo na abertura; processo aberto antes da migração fica com as regras em `false` e os termos em `null` e conta como antes. A resposta inclui `dailyServiceCatalogId`, `dailyServiceName` (nome quando carregado) e `dailyServiceMissing` (perfil sem vínculo). IDs e nomes ausentes são nulos. As leituras por quem pode criar ou atualizar perfil incluem `dailyCoverageGaps: [{branchId, branchName, vehicleCategory}]`. Filial e nome são nulos para pátio sem filial. Categoria nula identifica o cenário sem categoria. POST e PATCH aceitam `daily_service_catalog_id` ou `dailyServiceCatalogId`. A criação vincula o único serviço elegível quando o ID é omitido. Ausência de escolha obrigatória retorna 422 `daily_service_required`. Serviço informado inelegível retorna 422 `daily_service_invalid`. |
| GET/POST/GET:id/PATCH:id | `/tariffs` | `tariffs:read`/`create`/`update` | Tabelas de tarifa (remoção/diária/adicionais). `billingMode`/`billing_mode` é opcional e normalizado para `DAILY`, `UNIT`, `DISTANCE`, `HOURLY` ou `AMOUNT`. |
| GET/POST/GET:id/PATCH:id | `/impound-processes` | `impound:read`/`create`/`update` | Processo de custódia (núcleo). No PATCH, processo com tipo não aceita `vehicle_type_id` nulo ou vazio (422 `vehicle_type_required`, nada gravado); omitir mantém o tipo, inclusive em processo antigo sem tipo. Criação manual exige `vehicle_type_id` de um tipo cadastrado na organização: ausente, 422 `vehicle_type_required`; de outra organização, 404. B-LEG-M01-03: criação/detalhe/correção incluem tipo, documento de remoção, motorista, proprietário e endereço em partes; a lista aceita `vehicle_type_id` e a busca inclui o documento. Placa, chassi e RENAVAM usam chave canônica. Corrigir `entered_at` exige `impound:correct_entry_date`, motivo e, fora do dia atual, concessão diária válida. **B-CORRECAO-DEPOIS-DA-SAIDA:** com a passagem encerrada (`RELEASED`, `AUCTION_CLOSED`, `TRANSFERRED_OUT`, `RELEASED_BY_COURT`, `CLOSED`, `CANCELLED`) a correção muda só o registro: nada é cobrado nem devolvido, não se consulta tarifa nem nota fiscal, e o evento `ADJUSTMENT` leva `chargingEffect: "none"` e `previousEnteredAt`. A resposta do `PATCH` e as leituras do processo trazem `entryRecordOnly` (a data da cobrança está presa) e, só quando ela está presa, `billingEnteredAt` (a data usada na cobrança, ou nulo). O recibo de quitação pago depois da correção e o termo judicial reemitido levam `entryNotice`, o aviso curto de que a entrada mudou e o valor não; sem correção, a chave não vem. `PATCH` não altera o estado e grava `ADJUSTMENT` na cadeia na mesma transação. **B-LEG-M01-04a (aditivo):** o cadastro aceita `seal_number`/`sealNumber` opcional como lacre DECLARADO (201, `IN_REMOVAL`, `enteredAt` nulo e zero evento SEAL — contrato do #728, Emenda 1d-A); a linha da lista ganha `sealNumber` (coluna corrente) e `restrictionAlerts[{type,typeLabel,reason}]` (só restrições ATIVAS; vetor vazio quando não há — nunca texto "sem restrição"); a lista aceita o filtro `restriction_type` (enum de restrição ou `ANY` para qualquer restrição ativa, um processo por linha; inválido → 400; sem variante negativa) com paginação e `total` coerentemente recalculados; o dossiê (`GET :id`) devolve adicionalmente `legalRestrictions[]`, `operationalProfile` (`{removalKm, removalPlatformType, declaredVehicleValue, updatedAt}` ou `null`) e o retrato booleano `regimeEntryCompositionRequired`. Restrição é só ALERTA (P-D6=A): não muda status nem trava liberação; `JUDICIAL_HOLD` continua bloqueando pela sua guarda própria. **B-GRV-PROCESSO-ENTRADA-REENVIO (F1, criação):** `client_action_id` (UUID, opcional) é a chave do envio, única por organização. Mesmo envio, mesma pessoa e mesmos dados → `200 { data, replayed: true }` com o processo já aberto, sem evento, cobrança nem auditoria nova (vale também se a tarifa mudou ou a autorização do dia venceu). Mesma chave com outros dados → `409 IMPOUND_CONFLICT`/`client_action_conflict` com `details.processId`; de outra pessoa, ou com o processo fora do pátio dela, o mesmo 409 sem `details`. Se o processo daquele envio foi anulado depois → `409`/`open_process_voided`, nada gravado: para abrir outro, mande chave nova. `warn_open_process: true` pede o aviso: havendo processo aberto da mesma placa no mesmo pátio → `409`/`open_process_same_plate`, nada gravado, com `details.processes[{id,status,openedAt}]` (até 5, só os que a pessoa vê; nenhum visível → sem `details`); a mesma chave com `confirm_open_process: true` grava. Sem esses campos, tudo como antes. **Ensaio de 02/01:** o detalhe traz `yardName`, `vehicleTypeName` e `currentSpot` (`{id, code}`, ou `null` sem vaga), só do próprio processo e sob `impound:read`; não exigem `yard:read`. Cada item da lista traz `yardName`; `person_gap=missing_owner` = sem pessoa OWNER e sem `ownerName`. |
| GET | `/impound-processes?queue_totals=true` | `impound:read` e as permissões da fila solicitada | Liberações. Aplica os mesmos filtros e o mesmo alcance da lista comum (organização e concessões por pátio, filial ou autoridade). Acrescenta `queueTotals` à resposta da lista: um grupo por situação com `status`, `total`, `withRestriction`, `byYard[{yardId,count}]` e `byAuthority[{originAuthority,count}]`. Os totais contam toda a seleção antes de `limit` e `offset`, inclusive quando a página está vazia. `withRestriction` conta uma vez cada processo com restrição ativa. Sem o parâmetro, a lista mantém o formato anterior. |
| GET | `/impound-processes/spot-options` | `impound:allocate` | Recepção F0b. Retorna `{data:{yards:[{id,name}],spots:[{id,code,vehicleClass,covered}]}}`. O recorte de pátio do ator limita a lista a pátios ativos. Sem `yard_id`, `spots` vem vazio. Com `yard_id`, lista somente vagas livres do pátio escolhido. O seletor da ficha usa esta leitura, sob `impound:allocate`. Pátio inexistente, inativo ou fora do alcance retorna 404. |
| GET/POST/GET:id/PATCH:id | `/impound-processes` (quem fez a remoção) | `impound:read`/`create`/`update` | **B-LEG-M09-06.** `POST` e `PATCH` aceitam `supplier_id`, `tow_driver_id` e `authority_credential_id` (opcionais; no `PATCH`, ausente não mexe e vazio ou `null` retira); o detalhe devolve `supplierId`, `towDriverId` e `authorityCredentialId`. Cada um é conferido quando muda, na organização e no alcance de quem lança. `422 IMPOUND_INVALID`, com `field`: `supplier_inactive`, `tow_driver_inactive`, `tow_driver_supplier_mismatch` (o par final não confere, inclusive ao trocar só o prestador), `authority_credential_inactive`. De outra organização ou fora do alcance: `404 IMPOUND_REFERENCE_NOT_FOUND` (`supplier_not_found`, `tow_driver_not_found`, `authority_credential_not_found`), com a mesma resposta de um id desconhecido. Recusa não grava nada. A lista filtra por `supplier_id` e `tow_driver_id`; id malformado é `400`. |
| GET | `/reports/process-movements` e `/reports/process-movements/export` | `reports:read` (exportar: + `reports:export`) | **B-LEG-M09-06.** Filtros `supplier_id` e `tow_driver_id`, iguais aos da lista de processos e sempre dentro da organização e dos pátios do ator; id malformado é `400`. Na exportação, `layout=processes` devolve a planilha de Processos (14 colunas do sistema antigo e totais por tipo), com a mesma consulta e o mesmo recorte; exige também `impound:read` (`403 process_sheet_forbidden`), a coluna DF-e só vem com `fiscal_documents:read`, e outro valor é `400 layout_invalid`. |
| GET | `/impound-processes/entry-options` | `impound:create` | B-FECHA-RECEPCAO-TELA F0 — o que a tela "Novo processo" lê para abrir a entrada: `{data:{yards:[{id,name}],profiles:[{id,name}],vehicleTypes:[{id,name}]}}`, só cadastro ativo e só id e nome. `yards` traz apenas os pátios do recorte do usuário (recorte de autoridade não libera pátio); sem nenhum pátio, `profiles` também vem vazio. Não abre `/yards`, `/jurisdiction-profiles` nem `/vehicle-types`. |
| GET | `/impound-processes/entry-charge-suggestion` | `impound:create` | B-FECHA-RECEPCAO-TELA F0 — o item de remoção que o servidor sugere, sem quantia: `{data:{items:[{tariffId,serviceCatalogId,serviceCatalogName,kind:"REMOVAL",kindLabel,quantity}]}}`. Aceita os parâmetros de `entry-charge-preview` e faz a mesma conta; nunca devolve valor, moeda, diária nem aviso. Pátio fora do recorte do usuário, ou de outra organização → 404. A prévia com valores continua exigindo `charging:read`. **Criação (`POST /impound-processes`, `charge_items`):** com `charging:create`, como antes; sem ela, só UM item e só o sugerido (mesma tarifa e serviço, `REMOVAL`, quantidade 1, sem `description`), gravado com o preço do servidor; qualquer outro → 403 `charge_items_forbidden`, nada gravado. Quem não tem `charging:read` não manda `unit_amount` (vazio conta como não enviado): 403 `charge_items_forbidden`, igual para valor certo ou errado. Item repetido e segunda remoção param antes, com 422 `charge_item_duplicated`/`removal_duplicated`. |
| GET | `/impound-processes/:processId/issuing-letterhead` | `impound:read` | B-IMP-LOGO-PERMISSAO — após validar o recorte do processo, resolve a filial vinculada ao pátio e devolve somente `{data:{source:"BRANCH",displayName,cnpj,phone,companyEmail,address:{postalCode,street,number,district,city,state}}}`. Não exige `branches:read` nem `yard:read`; processo fora do recorte, vínculo ausente ou filial ausente respondem com 404 uniforme `IMPOUND_LETTERHEAD_NOT_FOUND`/`letterhead_not_found`. |
| POST | `/impound-processes/:processId/charges/removal` | `charging:create` **e** `screen:impound_charges` | B-LEG-M09-03b, fluxo `cobranca-pagamento-007`: corpo allowlisted `{client_action_id: UUID}`. Resolve um único catálogo de remoção e a tarifa publicada/vigente no servidor; grava uma REMOVAL por processo com quantidade fixa `1.00`, preço e `tariff_id` congelados, evento e auditoria na mesma transação. Idempotência por organização + `client_action_id`: replay no mesmo processo devolve a linha; reutilização em outro processo → `client_action_id_reused`; outra chave no mesmo processo → `removal_already_charged`. Falha fechada: `process_not_found`, `removal_service_catalog_unresolved` ou `tariff_not_found_for_service`. A via manual por valor recusa REMOVAL com `removal_manual_closed`; a via com item permanece compatível. Veículo que já saiu → 409 `process_left_custody`; entrada registrada com isenção → 409 `entry_exempted`. Contrato `m03_access@2026-12-10.b-leg-m09-03b`. |
| POST | `/impound-late-entry-grants` | `late_entry:grant` | Concede a outro usuário, nunca ao próprio aprovador, autorização `impound_entry` válida somente no dia de negócio atual; motivo obrigatório e isolamento por organização. |
| GET | `/geo/cep/:cep` | Uma das permissões das telas com endereço (`CEP_LOOKUP_PERMISSIONS`: processo, liberação, pessoas, filiais, pátios, clientes, fornecedores, pontos de interesse, orçamento, ordem de serviço, triagem do pedido, ou `geographic:read`). Quem é restrito a pátio ou filial também busca; quem não preenche endereço recebe 403 `permission_required`. No portal da autoridade a mesma busca é `GET /portal/v1/authority/cep/:cep`, com a sessão do portal. | Valida CEP de 8 dígitos, consulta ViaCEP com timeout de 3 s e cache. Retorna `{cep, logradouro, complemento, bairro, cidade, uf, ibge}`; 404 quando não existe e 503 orientando digitação manual quando o provedor falha. |
| GET | `/geo/address-suggestions` | `geographic:read` | Sugere até cinco endereços brasileiros sem gravar a escolha. |
| GET | `/impound-processes/:id/events` · `/verify` | `impound:read` | Eventos hash-chain / recomputa e verifica a cadeia (I2). |
| POST | `/impound-processes/:id/transitions` | `impound:transition` | Salto da máquina de estados (I1–I3). **B-LEG-M01-04a:** a chegada `IN_REMOVAL→RECEPTION` aceita `sealNumber` opcional e grava `STATUS_CHANGE`, `entered_at` e — só quando há lacre não vazio — o evento `SEAL {sealNumber}` com head/hash/cross-anchor e a coluna corrente, na MESMA transação e sob o mesmo lock; falha em qualquer append reverte tudo (nada de estado parcial com resposta de erro). Qualquer outra aresta recusa `sealNumber` (400); `impound:inspect` sozinho não autoriza a chegada (403). Superfícies alternativas não escrevem lacre: `seal_number`/`sealNumber` em `PATCH` de processo, vistoria ou perfil operacional → 400 `seal_not_writable_here`. |
| GET | `/impound-processes/:id/legal-restrictions` | `impound:read` | B-LEG-M01-04a — `{items:[…]}`; cada restrição traz `id`, `processId`, `type`/`typeLabel` (`RENAJUD`, `FINANCING`, `THEFT`, `BLOCK`, `JUDICIAL_CASE`), `reason` em texto, `origin`/`originLabel` (`MANUAL`, `OFFICIAL_DOCUMENT`, `EXTERNAL_LOOKUP`), `validFrom`, `validTo` (nulo enquanto ativa), `caseNumber`, `legacyBlockCode`, `closureReason`, autoria e datas. `caseNumber` aparece SÓ nesta superfície autenticada e no dossiê — nunca em lista de processos, log, auditoria, analytics ou erro (A9/E6). Processo de outra organização → 404. |
| POST | `/impound-processes/:id/legal-restrictions` | `impound:update` | B-LEG-M01-04a — 201 `data`. Corpo `{type, reason 1..1000, origin?, valid_from, case_number? 1..120}` (aceita snake/camel). `origin` default `MANUAL`; `EXTERNAL_LOOKUP` não é selecionável pelo cliente (400 `invalid_restriction_origin` — E4/A16; reservada ao adaptador interno do bloco 13). Não nasce encerrada: `valid_to`/`closure_reason` no create → 400; `legacy_block_code` não é escriturável pela API (400 — só carga interna, A3). `tenant_id` no corpo é ignorado: o tenant é sempre a claim do ator. Auditoria best-effort grava apenas id opaco, tipo e origem — nunca motivo livre nem número de processo. |
| PATCH | `/impound-processes/:id/legal-restrictions/:restrictionId` | `impound:update` | B-LEG-M01-04a — `data`; corrige `reason` e/ou registra baixa fundamentada: `valid_to` exige `closure_reason` 1..500 (400 sem ele; o CHECK `closure_reason_ck` no banco exige o par nos dois sentidos) e `valid_to` anterior a `valid_from` é recusado (400 + CHECK `validity_ck`). `type` e `origin` são imutáveis (400); sem campo útil → 400 `invalid_body`; sem delete físico — a linha encerrada some dos alertas da lista e permanece no dossiê. Restrição ou processo de outra organização → 404. |
| PATCH | `/impound-processes/:id/operational-profile` | `impound:update` | B-LEG-M01-04a — `data` `{removalKm, removalPlatformType, declaredVehicleValue, updatedAt}`; upsert do perfil operacional: km CALCULADO da remoção (≥ 0 — não substitui o odômetro do veículo, que mora na vistoria) e tipo de plataforma do guincho (1..120). `declared_vehicle_value`/`declaredVehicleValue` é somente leitura nesta superfície (400 `declared_value_readonly`; a coluna existe para a carga do M14). `seal_number` no corpo → 400 `seal_not_writable_here`. Não alimenta cobrança. Processo de outra organização → 404. **Campo vazio (B-OPERADOR-VE-DEBITOS-LIBERACAO):** aqui e no dossiê, `declaredVehicleValue` só sai para quem tem `charging:read` e uma de `charging:settle`, `charging:create` ou `audit:read`; sem isso a chave não vem. Em `/events` e `/documents`, a mesma regra vale para o dinheiro da venda em leilão (`soldAmount`, `hammer`, `ownerBalance`, `breakdown[].amount`), que vem nulo com a mesma forma; os valores de débito seguem só `charging:read`. |
| GET | `/impound-processes/:id/documents` | `impound:read` | Atos versionados do processo; para `ENTRY_INSPECTION_TERM`, `EXIT_INSPECTION_TERM` e `TRANSPORT_AUTHORIZATION`, a lista devolve `payload: null`. Na autorização de transporte, `withPersonalData` indica se a versão exige `parties:read_personal` para reimprimir. `null` indica retrato sem metadados suficientes para reimpressão. |
| POST | `/impound-processes/:id/documents` | `release:process` | Cria documento formal; o payload é DERIVADO do servidor (liberação COMPLETED / rodada SOLD efetiva), nunca do corpo do cliente. |
| GET | `/impound-processes/:id/documents/:documentId` | `impound:read` | Lê a versão vigente; Os termos de vistoria exigem também `screen:patios:termos:imprimir`, com `impound:inspect` para entrada e `release:process` para saída. |
| GET | `/impound-processes/:id/documents/:documentId/versions` | `impound:read` | Lista versões. Em termos de vistoria de entrada e saída, `payload: null` em cada item. Com `limit` (1–100, padrão 20) ou `before_version` (versão exclusiva), retorna metadados por versão em ordem decrescente e `nextBeforeVersion` para a próxima página, ou `null` no final. O conteúdo imprimível tem leitura individual. |
| GET | `/impound-processes/:id/documents/:documentId/versions/:version` | `impound:read` e as permissões do termo | Lê a versão exata. Em `ENTRY_INSPECTION_TERM`, a leitura binária opcional `imagem_entrada` exige também `impound:inspect` e `screen:patios:termos:imprimir`, com alcance do processo. Aceita `timbre`, `foto-0` a `foto-10`, `assinatura-0`, `assinatura-1` e `carteira`. A posição é resolvida apenas no retrato da versão pedida. Ausência dessa posição ou desse termo retorna 404. A resposta binária usa `Cache-Control: no-store` e a verificação de tipo dos anexos. Sem a query, o contrato JSON permanece o mesmo. |
| POST | `/impound-processes/:id/documents/:documentId/versions` | `release:process` | Nova versão com motivo obrigatório (correção — nunca reescreve a anterior). |
| POST | `/impound-processes/:id/documents/:documentType/issue-and-print` | `release:process` (termos de saída); `screen:patios:termos:imprimir` e `impound:inspect` (vistoria de entrada) | B-LEG-M02-12a — 201 `data` `{document, print}` em allowlist estrita (nunca `tenant_id`). Emissão FRESH: grava UMA versão imutável + UMA impressão ligada por `versionedDocumentId` na MESMA transação; o payload é DERIVADO do servidor no dia do ato (liberação COMPLETED / rodada SOLD efetiva / apresentação para reparo / saída judicial) — o corpo do cliente aceita `documentId` opcional para reimprimir e, junto dele, `version` (número inteiro positivo) para selecionar a versão exata. Sem `version`, a reimpressão seleciona a última versão do documento. Versão inválida ou sem `documentId` → 400 `invalid_document_version`. Versão inexistente → 404 `document_not_found` sem registrar impressão. Só para `REPAIR_PRESENTATION_TERM`, o corpo também aceita `presentation_id`: na emissão nova, exige a obrigação selecionada pelo servidor. Na reimpressão, exige que o retrato congelado tenha sido emitido para a obrigação informada em `payload.sourceAct` (`{kind, id, version}`). Uma correção de prazo preserva a reimpressão do termo anterior. A nova emissão cria outro documento e congela placa, veículo, cabeçalho e origem em printSnapshot. A coleção preserva o contrato de metadados da seleção. A obrigação pode ser anterior à mais recente do processo. Divergência retorna 409 `presentation_changed` sem gravar; valor que não é UUID, 400; outras chaves são ignoradas. `documentType` ∈ `RELEASE_RECEIPT`, `AUCTION_COMMITMENT_TERM`, `REPAIR_PRESENTATION_TERM`, `JUDICIAL_RELEASE_TERM`, `DRIVER_TERM`, `REPAIR_SHOP_TERM`, `ENTRY_INSPECTION_TERM`, `EXIT_INSPECTION_TERM` (fora do conjunto → 400 `invalid_document_type`); ato prévio ausente → 409. `RELEASE_RECEIPT` com pessoa destinatária grava log em `party_data_access_logs` na mesma transação; a vistoria pode conter dados da assinatura e só é entregue no acesso individual autorizado. QUALQUER falha (impressão, log de PII, banco) desfaz TUDO — erro HTTP → nada mudou. TS-1: os termos M08 de condutor e oficina não pedem a chave delegável de tela. Para a vistoria de entrada, a concessão explícita da chave de tela vem antes da permissão de domínio. Processo fora do alcance por pátio ou de outra organização → 404 uniforme. `DRIVER_TERM` e `REPAIR_SHOP_TERM` derivam do serviço M08-06 na transação: `payload` contém `schemaVersion`, `legacyTemplateId`, `issuedAt`, `issuerDisplayLabel`, `sourceAct {kind,id,version}` e `documentFields` do impresso; a fonte é o processo e sua sequência de custódia. Na emissão, documentFields.print.letterhead.logoAttachmentId guarda o ID do anexo de logo (ou null sem logo), e o anexo é retido na mesma transação. A reimpressão devolve esse ID do retrato para download autenticado. Retratos anteriores podem omitir o campo. Respeitam as guardas de entrada e estado do M08-06; saem sem pessoa, sem registro de acesso pessoal e com `party: null`, conforme decisão do dono. `ENTRY_INSPECTION_TERM` usa a versão concluída da vistoria de entrada: quando ainda não materializada, a versão original é gravada sob a trava do processo na mesma transação do termo e da impressão; reimpressão lê o retrato congelado. Sem vistoria concluída, 409. O retrato inclui `documentFields.print`, com o molde A4, cabeçalho, dados ordenados do veículo, itens, fotos e referências de assinatura para o imprimível autorizado. O corpo não define campos do impresso. Os quatro tipos só são criados por `issue-and-print`. `EXIT_INSPECTION_TERM` exige `release:process` e `screen:patios:termos:imprimir` para emissão, reimpressão e leitura individual. Usa o vínculo de saída do processo e a prova de conclusão da vistoria. Sem prova válida a emissão retorna 409 `exit_inspection_not_completed` sem gravar. O retrato guarda `sourceAct: {kind: "EXIT_CHECKLIST_RUN", id, version}`, com a posição da vistoria na cadeia de reaberturas. A reimpressão por `documentId` usa esse retrato mesmo após nova vistoria. Listagens e histórico ocultam seu payload. |
| — | `/impound-processes/:id/documents` · `/documents/:documentId/versions` · `/documents/:documentType/issue-and-print` (termos do leilão) | as mesmas permissões das linhas acima | B-LEG-M06-06 (06b) — `AUCTION_RELEASE_TERM` (termo de liberação do veículo leiloado) entra em `documentType`. A versão 1 nasce na transação que registra a retirada, com a trilha `impound.document.auction_release_term.created`; a impressão usa sempre a versão gravada. O retrato do dia fica em `payload.snapshot`. Recusas: criar pelo POST genérico → 400 `pickup_act_required`; imprimir sem retirada registrada → 409 `pickup_not_recorded`; retirada antiga sem retrato → 409 `pickup_term_snapshot_missing`; dado obrigatório ausente no dia → 409 `term_snapshot_incomplete`. No termo de compromisso (criar, nova versão e emitir com impressão), se a venda efetiva mudar durante a emissão → 409 `sale_changed`, e nada é gravado. |
| GET | `/impound-processes/:id/qr-label` | `impound:read` | Retorna `data: { code }` com o identificador interno assinado do processo. A emissão exige sessão e alcance sobre o processo. Processo fora do alcance recebe o mesmo 404 que um processo inexistente. |
| GET | `/impound-qr/:code` | `impound:read` | Retorna `data: { processId }` após validar o código e o alcance do ator na organização. Código inválido recebe 404 `qr_invalid`. Processo inexistente ou fora do alcance recebe 404 `qr_process_not_found`. |
| GET | `/impound-notifications/to-notify` | `impound:read` | B-LEG-M01-08 — fila "Veículos a Notificar" da organização do ator: cada marco do regime (notificação inicial, edital complementar) ainda não emitido nem dispensado, com o prazo (`dueAt`, `overdue`, `daysToDue`) e a notificação já devida quando houver (`notificationId`). Quando o marco materializado falhou, a mesma linha pode trazer `notificationReason` e `notificationChannel` por allowlist para explicar a falha sem depender da paginação da trilha. Filtros `window=overdue|due_soon|due_8_14|due_15_21|due_after_21` (`due_soon` = vence em ≤ 7 dias e não vencida; `due_8_14` = 8 a 14 dias; `due_15_21` = 15 a 21 dias; `due_after_21` = mais de 21 dias), `kind`, `plate` (sem hífen/caixa), `page`, `pageSize` (≤ 100). `kind`/`plate` filtram antes das contagens; `window` filtra antes da paginação. `counts` = `{overdue, dueSoon, due8To14, due15To21, dueAfter21, all}` (sobre o conjunto já filtrado por tipo/placa, sem a janela). A resposta ainda traz `lastAutomaticRefreshAt`/`nextAutomaticRefreshAt` (ISO 8601 da última varredura automática da organização e da próxima prevista = última + 1 h; `null` enquanto a varredura não rodou — estado em memória do processo, não persistido) e `preferredChannel` (`POSTAL|SNE|EDICT|IN_PERSON`, o canal mais emitido na trilha da organização, desempate por nome; `null` sem histórico de emissão). Sem dado de pessoa. |
| GET | `/impound-notifications` | `impound:read` | B-LEG-M01-08/B-LEG-M08-05 — trilha paginada da organização. Cada notificação inclui `issueNote` e o resumo `delivery`, sem AR, nome ou endereço. Filtros existentes mais `delivery=awaiting_return|returned_undelivered`, que se soma a `status`, `kind` e `plate` **antes** da paginação (o `total` já sai filtrado); valor fora da lista → `400 invalid_delivery_filter`. Definições: **último envio** = o envio não anulado de maior `sent_at` e, no empate, de maior `sequence`; `awaiting_return` = a notificação tem ao menos um envio não anulado e sem retorno; `returned_undelivered` = o último envio tem resultado preenchido e diferente de `DELIVERED`. As duas situações podem valer juntas na mesma notificação (envio em aberto para uma pessoa e devolvido para outra). A resposta inclui `deliveryCounts` = `{awaitingReturn, returnedUndelivered}`, que respeita `kind` e `plate` (como `counts`), ignora `status` e `delivery`, e cujas contagens podem se sobrepor. |
| GET | `/impound-processes/:id/notifications` | `impound:read` | `impound_notification_dispatch@2026-12-04.m08-05` — lista por processo com `issueNote` e `delivery`; nunca expõe AR ou dados pessoais. B-LEG-M05-06 F1 acrescenta a guarda de existência organizacional: processo inexistente ou de outra organização → `404 process_not_found` (não mais lista vazia 200); permanece ORGANIZACIONAL (sem recorte por pátio). |
| POST | `/impound-processes/:id/notifications/register-performed` | `impound:notify` | `register_performed_notification@2026-12-13.b-leg-m05-06` — B-LEG-M05-06 F1. Registra a notificação inicial ao proprietário (OWNER_INITIAL) EFETIVAMENTE realizada, inclusive ANTES do marco do perfil, SEM mudar `enteredAt`, o piso de 60 dias do leilão, editais, restrições nem prazos do órgão; `dueAt` continua o marco do perfil. O servidor fixa `kind=OWNER_INITIAL` e o tenant pelas claims; corpo com `kind` → `400 kind_not_allowed`, com `tenant_id` → `400 tenant_not_allowed`. Corpo (allowlist): `channel` (`POSTAL\|SNE\|EDICT\|IN_PERSON`, obrigatório), `issued_at` (a data do FATO — envio/ciência, obrigatória), `ar_number` (AR postal ou protocolo SNE), prova por referência `file_url`+`proof_type` (da categoria do canal), `recipient_role_id`/`recipient_contact_id`/`recipient_label`/`recipient_ref` (rótulo mascarado ≤120), `note`/`issue_note`, `client_action_id`. Matriz de prova (o canal sozinho não basta): POSTAL/SNE exigem `ar_number` OU comprovante; IN_PERSON/EDICT exigem comprovante da categoria; sem prova → `422 proof_required`. Coerência temporal `enteredAt ≤ issued_at ≤ agora(servidor)`, violação → `422 invalid_fact_date`; processo sem entrada → `422 entered_at_required`; perfil sem prazo OWNER_INITIAL válido → `422 missing_owner_deadline`; escopo privado → `422 private_scope_not_eligible`. Linha OWNER_INITIAL já existente (qualquer status) → `409 already_registered` (o caminho normal segue `DUE→issue`); o sweep posterior não duplica (índice único `(tenant,process,kind)`). Pátio fora do alcance do ator, outra organização ou inexistente → `404 process_not_found` uniforme, sem escrita, antes de qualquer leitura de negócio. Tudo numa única transação (notificação ISSUED + 1º envio POSTAL/SNE + comprovante + evento de custódia `issued`/`dispatched` + outbox `NOTIFICATION_ISSUED`); qualquer falha → rollback total. Resposta 201 `data` com o conjunto EXATO de chaves `id, processId, kind, status, dueAt, issuedAt, channel, createdAt, createdBy` — nunca `recipientRef`, `issueNote`, AR, nome, endereço, `tenant_id`, token, caminho/bucket/chave de storage, base64 ou binário; evento/auditoria pela mesma allowlist. Nenhuma chamada externa; registra o ato já ocorrido. |
| POST | `/impound-processes/:id/notifications/:notificationId/issue` | `impound:notify` | Emite a notificação e registra o primeiro envio. Aceita, de forma aditiva, destinatário, contato, AR, nota e `client_action_id`; nenhuma chamada externa é feita. |
| GET/POST | `/impound-processes/:id/notifications/:notificationId/dispatches` | `impound:read` / `impound:notify` | Lista ou registra envios físicos. A leitura mascara destinatário e, sem `impound:notify`, conserva só os quatro últimos caracteres do AR. Repetir `client_action_id` devolve a mesma linha. |
| POST | `/impound-processes/:id/notifications/:notificationId/dispatches/:dispatchId/return` | `impound:notify` | Registra retorno (`DELIVERED|REFUSED|ABSENT|WRONG_ADDRESS|OTHER`) sem alterar o estado `ISSUED`; `OTHER` exige nota. |
| POST | `/impound-processes/:id/notifications/:notificationId/dispatches/:dispatchId/void` | `impound:notify` | Anula um envio com motivo; a linha permanece na trilha. |
| POST | `/impound-processes/:id/notifications/:notificationId/letter` | `impound:notify` | `notification_letter@2026-12-05.m08-05-21a` — `Cache-Control: no-store`; corpo `dispatch_id` (envio registrado) ou `recipient_role_id` (+ `recipient_contact_id`, prévia). A carta segue o molde do sistema velho: `recipient` é SEMPRE a p.1, do proprietário (papel `OWNER` ativo), e `buyer` a p.2, do comprador (`BUYER` ativo), qualquer que seja o destinatário do envio (inclusive condutor, procurador ou pagador); o contato do envio só vale na página da própria destinatária, e na outra entra o endereço vigente da pessoa. Allowlist da resposta (`data`): `source`, `restricted`, `restrictedReason` (só no modo restrito), `recipient {roleLabel,label,hasAddress,name,address,documentType,documentNumber,phone}`, `buyer {roleLabel,name,address,documentType,documentNumber} \| null` (sem telefone), `issuer {organizationName,branchCity,branchAddress,branchPhone,branchEmail,footer {address,phone,email}}` e `marks {primaryLogoAvailable}`; nunca id de pessoa, papel ou contato, `tenant_id`, token, caminho, bucket, chave de storage, base64 ou binário. `issuer` vem da filial do pátio do processo; `issuer.footer` é a sede (pessoa jurídica da organização do ator), com `""` no campo que faltar e sem outra fonte. Com `parties:read_personal`: nome, endereço, CPF/CNPJ (só válido e confirmado) e telefone (só do proprietário), depois de gravar um acesso por pessoa aberta (classe `NOTIFICATION_LETTER_PERSONAL`, propósito `print_notification_letter`, sem valores); falha ao gravar → 503 `recipient_access_log_failed`, sem dado. Sem essa chave: 200 restrito com rótulo mascarado, `restrictedReason: personal_data_permission_required`, campos pessoais `null`, `buyer: null`, nenhuma pessoa aberta. Dois proprietários ou dois compradores ativos → 409 `letter_role_ambiguous`, sem dado. Existência é verificada antes do modo; outra organização recebe 404. Órgão, leiloeiro, assinaturas e brasão entram depois do B-LEG-M08-05C. |
| GET | `/impound-processes/:id/received-documents` | `impound:read` | B-LEG-M01-08 — ofícios recebidos pelo processo (`receivedOn`, `description`, `sender`, `responseDueOn`, `responseState` = `NONE|OPEN|DUE_TODAY|OVERDUE` no dia de São Paulo). Anulados só com `?includeVoided=true`. Processo de outra organização → 404. |
| POST | `/impound-processes/:id/received-documents` | `impound:notify` | B-LEG-M01-08 — registra ofício (201). `receivedOn` AAAA-MM-DD ≤ hoje (422 `received_on_in_future`), `description` 1..1000, `sender` ≤ 200, `responseDueOn` ≥ `receivedOn` (422 `response_before_received`). O arquivo entra por `POST /attachments` com `entityType=impound_received_document` (conteúdo verificado; ler `impound:read`, anexar/remover `impound:notify`). |
| POST | `/impound-processes/:id/received-documents/:documentId/void` | `impound:notify` | B-LEG-M01-08 — anula com `reason` obrigatório (422 `reason_required`); já anulado → 409. Nunca apaga: a linha fica com motivo, quem e quando. |
| GET/PUT | `/impound-processes/:id/inspection` (+ `/photos`, `/complete`) | `impound:read` / `impound:inspect` | Vistoria de recepção. **B-LEG-M02-06b:** a leitura devolve `stages[]` e `positions[]` (código, rótulo, orientação, recomendação e chave de comparação), e cada foto pode trazer `uploadedByName` e `duplicate`; checksum e chave de armazenamento nunca saem. O upload (`POST …/inspection/photos`) exige `screen:patios:processo:fotos` na rota e, no serviço, a permissão da etapa: `impound:inspect` envia em todas as etapas (Entrada e Saída só com ela); `impound:photos_upload_documents` envia só em Documentos e `impound:photos_upload_repairs` só em Reparos (decisão do dono M02-8: o agente de campo envia em Documentos e a operação e a autoridade em Reparos, além da gestão); sem a permissão da etapa → 403 `forbidden`. Salvar e concluir a vistoria (`PUT`, `/complete`) seguem com `impound:inspect`. Invalidar exige `screen:patios:processo:fotos:invalidar`, motivo e preserva o histórico. B-LEG-M02-08: foto multipart com `stage=REPAIRS` exige `presentation_id` de uma obrigação aberta do mesmo processo e organização; posições `PHOTO_01`…`PHOTO_18`. A resposta inclui `presentationId`, nunca chave/caminho de storage. |
| POST | `/portal/v1/authority/removals` | sessão JWE da autoridade | B-LEG-M09-04a (contrato E-204, fluxo 024) — `authority_removal_triage@2026-12-25`: nenhum campo é obrigatório, e valor fora do formato vira vazio com o original guardado; 400 só para corpo que não é objeto. `plate` (normalizada 5–10); `ownerName`; `vehicle.color`; `clientActionId` (o mesmo envio repetido tem um efeito só); `location` string OU `location.address` OU `freeText` (≤500; vira `location_note` **e** `address`); `location.lat`/`location.lng` (aliases aceitos: `location.latitude`/`location.longitude`) números finitos nas faixas lat ∈ [-90,90] e lng ∈ [-180,180] (viram `latitude`/`longitude` Decimal(10,7) — deixa de ser colapsado em texto); `legalBasis`/`reason` (≤240); `towType` (≤30 → `tow_type` e `work_orders.removal_tow_type`); `occurrenceType` (≤30 → `occurrence_type`); `city` (≤80 → `service_city`); `state` (2 letras maiúsculas `^[A-Z]{2}$` → `service_state`); `vehicle` `{kind≤40, make≤40, model≤30, note≤500}` (Json `vehicle_detail`); `quantity` inteiro 1..20 (CHECK > 0). `requestedAt`, `authorityUnitId` e `tenant_id` NÃO vêm do corpo: `requestedAt` é o relógio do servidor, `authorityUnitId` é lido da credencial da sessão (NULL fail-closed sem unidade) e `tenant_id` vem do binding do portal. A resposta é 200 `{ data: { received: true, joined } }`; `joined` só é `true` quando o pedido se soma a um anterior da mesma credencial. 5xx = não enviado. |
| GET | `/portal/v1/authority/removals` | sessão JWE da autoridade | `authority_removal_calls@2027-01-10.b-leg-m10-02a` — os chamados da unidade da credencial e das subordinadas; credencial sem unidade recebe lista vazia. Query: `limit` (1–100, padrão 20), `offset` e `situation` (`waiting`, `on_the_way`, `arrived` ou `closed`; outro valor → 400). `data {items,total,limit,offset,summary}`; `summary` conta as quatro situações sem o filtro e `total` conta com ele. Item: `callId` (referência opaca), `plate`, `requestedAt`, `callStatus`, `situation`, `dispatch {status,estimatedMinutes,estimatedArrivalAt,etaMinutes,updatedAt,arrivedAt,completedAt}` ou `null`, `timeline[{status,occurredAt}]` e `authorityArrival {confirmed,confirmedAt,canConfirm}`. A previsão é o aceite mais os minutos informados pelo motorista, no relógio do servidor, com piso zero. Nunca saem posição, endereço, telefone, pessoa, OS, unidade, credencial ou organização. 401 uniforme e 429. A consulta registra `REMOVAL_CALLS_LISTED` na trilha, sem identificar o processo. |
| GET | `/portal/v1/authority/removals/:id/tracking` | sessão JWE da autoridade | J5 F3. Pedido da própria credencial. Sem rastreamento contratado e vigente, `200 {data:{status,terminal}}`. Com rastreamento, `data` inclui `driverLabel`, `towVehicleLabel`, `position {latitude,longitude}`, `capturedAt`, `isStale`, `yardLabel` e `travel {distanceKm,durationMinutes,distanceLabel,durationLabel}`, conforme disponibilidade. Posição e estimativa aparecem somente a caminho, após o aceite, com ponto capturado a partir do aceite. Some ao chegar ao pátio ou encerrar o despacho. Pedido em análise retorna `status: under_review` e `statusLabel`. Sessão inválida retorna 401 e pedido inexistente ou fora da credencial retorna 404 uniforme. |
| POST | `/portal/v1/authority/removals/:callId/arrival-confirmation` | sessão JWE da autoridade | Mesmo contrato: o órgão confirma que o guincho chegou. Sem corpo; organização, credencial e horário vêm do servidor. `200 data {callId,alreadyConfirmed,authorityArrival}`: só a primeira confirmação grava autor e hora, e a repetição devolve a hora gravada com `alreadyConfirmed: true`. É separada do "No local" do motorista e não muda despacho nem OS. Chamado inexistente ou fora do escopo → 404 uniforme; sem guincho designado → 409 `call_not_dispatched`; encerrado → 409 `call_cancelled`. |
| GET/POST | `/impound-processes/:id/inspection/versions` | `impound:read` / `impound:inspect` | B-LEG-M02-10b — histórico e correção da vistoria de recepção CONCLUÍDA, contrato **`impound_intake_inspection_correction@2026-12-11.b-leg-m02-10b`** (§3.6.4). O `PUT …/inspection` em vistoria concluída passa a responder `409 inspection_already_completed` sem gravar nada; a correção é `POST …/inspection/versions` com `reason` (5–500) e `expected_version`, gravando versão nova sem sobrescrever a anterior. Corrige quem tem `impound:inspect` (os perfis que vistoriam, igual ao sistema velho); o campo nunca (Q6=A). |
| GET/POST | `/portal/v1/authority/presentations/:processId/:presentationId/repair-photos` | sessão JWE da autoridade | B-LEG-M02-08: lista ou envia foto de reparo somente quando a credencial da sessão originou o processo e a reapresentação pertence à mesma liberação. Upload multipart usa `position` + `file` e aceita `clientActionId` (UUID). Na reapresentação aberta, reenviar a mesma posição e o mesmo arquivo com o mesmo identificador devolve a referência já gravada. Escolher outro arquivo inicia novo envio. A lista devolve `{opaqueRef,position,capturedAt,status,rejectionReason}` por foto — `status` é `stored` ou `invalidated` (a foto aceita e depois recusada pelo pátio continua na lista com `status:"invalidated"`), e `rejectionReason` é o motivo da recusa (nulo em foto válida). A resposta também traz `invalidatedPhotos` com `invalidatedAt` e `reason` do histórico e `uploadAvailability` (`allowed`, `forbidden` ou `closed`) calculado pela concessão e pela situação da obrigação na leitura. Download de foto invalidada devolve 404. Sem vínculo → 404 uniforme; obrigação encerrada → 409. **B-LEG-M10-01p:** no `POST`, credencial da sessão com `can_upload_photos = false` responde **403** `{error:{code:"FORBIDDEN", reason:"photo_upload_not_allowed", message:"Acesso não permitido."}}`, fail-closed **antes** de ler o multipart e antes do 404 de vínculo (não revela se a reapresentação existe); credencial `SUSPENDED`/`REVOKED` segue 401 `SESSION_INVALID`; listar e baixar não mudam. |
| GET | `/portal/v1/authority/presentations/:processId/:presentationId/repair-photos/:opaqueRef` | sessão JWE da autoridade | Baixa a foto vinculada. O cliente nunca recebe `attachmentId`, URL, caminho ou chave de storage; a referência HMAC é recomposta contra o conjunto completo de fotos válidas da reapresentação. |
| GET | `/portal/v1/authority/presentations` | sessão JWE da autoridade | B-LEG-M05-08c. `data: {items,total,limit,offset}`. Sem filtro, lista pendências. `state=OPEN\|OVERDUE\|NOTIFIED\|PRESENTED\|VOIDED` filtra antes de contar e paginar. `OVERDUE` inclui a notificada ainda aberta cujo prazo já passou. Ordena por `dueAt` e `presentationId`. Cada item contém `presentationId, processId, vehiclePlate, dueAt, state, overdue`. Unidade ausente deixa a página vazia. A página traz `canUploadRepairPhotos` (boolean, lido da credencial a cada consulta): o portal só mostra a entrada das fotos do reparo e o envio quando é `true`; o `POST` segue conferindo a permissão. |
| GET | `/portal/v1/authority/presentations/:processId/:presentationId` | sessão JWE da autoridade | Retorna em `data` as mesmas chaves de um item da fila. |
| GET | `/portal/v1/authority/presentations/:processId/:presentationId/history` e `/portal/v1/authority/presentations/:processId/:presentationId/print` | sessão JWE da autoridade | Histórico e dados para impressão retornam o mesmo `data: {items}`. Cada item contém exatamente `type, occurredAt, state`. Tipos `CREATED, CORRECTED, NOTIFIED, PRESENTED, VOIDED, LEGACY_NOTIFIED, LEGACY_PRESENTED, LEGACY_VOIDED`. A evidência histórica vem dos vínculos de aviso e fechamento já persistidos na reapresentação. Data desconhecida é `null`. |

As leituras de apresentação conferem a credencial ativa a cada pedido (401 quando inválida) e a unidade da ordem de serviço do processo dentro da unidade da credencial e seus descendentes. Registro ausente e registro alheio retornam o mesmo 404 nas leituras individuais. A resposta não inclui organização, identificador de liberação, referência de arquivo ou dados pessoais.
| GET | `/portal/v1/authority/reports/notification-edicts` | sessão JWE da autoridade | B-LEG-M13-05a — edital mensal da autoridade (capacidade CONTRATUAL `reports:org:read`, sem claim ERP; o gate é o mesmo das filas: JWE + credencial ACTIVE + unidade, sem `requirePermission`). Filtros `month` (obrigatório `YYYY-MM`), `status` (opcional `DUE\|ISSUED\|WAIVED\|FAILED`), `limit` (1–100, padrão 20) e `offset`; o escopo vem da `authority_unit_id` da credencial (subárvore autorizada; sem unidade ⇒ conjunto vazio, fail-closed) — `branch_id`/`yard_id` NÃO são aceitos do cliente. As 11 colunas são as mesmas do console (§4.3). O mês civil das notificações atuais segue o fuso do pátio de entrada, com a janela da organização usada para as fichas históricas e como alternativa quando o fuso do pátio é desconhecido. B-GRV-TESTES-914 (`D-DONO-1812-EDITAL-HISTORICO-2`): o registro antigo com UOP do recolhimento (`ve_uop`) entra quando o de-para único aponta para uma unidade da subárvore autorizada. Para registro sem UOP, o de-para do pátio (`ve_patio`) deve identificar um único pátio e seus vínculos ativos (`authority_unit_yards`) devem apontar para uma única unidade, dentro da subárvore autorizada. A exclusividade considera todos os vínculos ativos do pátio na organização. Pátio compartilhado ou sem vínculo deixa o registro fora, assim como UOP preenchida com de-para ausente ou ambíguo. Se o registro já foi promovido a processo vivo, vale a unidade da OS desse processo. A resposta nunca traz `tenant_id`, `processId`, CPF/CNPJ, RENAVAM, endereço, chave de storage, token nem o `arm` interno. Cabeçalhos `Cache-Control: private, no-store` e `X-Content-Type-Options: nosniff`. |


No portal da autoridade, a lista, o envio e o download de foto de reparo, os documentos da custódia e as fotos do chamado (`/portal/v1/authority/removals/:photoTargetRef/photos[/:photoRef]`) conferem, a cada pedido, a unidade ATUAL da credencial e seus descendentes, além da origem na própria credencial. Quando a credencial muda de unidade ou fica sem unidade, a mídia fora do novo alcance responde o mesmo 404 da inexistente; se a unidade volta, o acesso volta. Credencial suspensa ou revogada recebe 401.
| GET | `/portal/v1/authority/reports/notification-edicts` | sessão JWE da autoridade | B-LEG-M13-05a — edital mensal da autoridade (capacidade CONTRATUAL `reports:org:read`, sem claim ERP; o gate é o mesmo das filas: JWE + credencial ACTIVE + unidade, sem `requirePermission`). Filtros `month` (obrigatório `YYYY-MM`), `status` (opcional `DUE\|ISSUED\|WAIVED\|FAILED`), `limit` (1–100, padrão 20) e `offset`; o escopo vem da `authority_unit_id` da credencial (subárvore autorizada; sem unidade ⇒ conjunto vazio, fail-closed) — `branch_id`/`yard_id` NÃO são aceitos do cliente. As 11 colunas são as mesmas do console (§4.3). O mês civil das notificações atuais segue o fuso do pátio de entrada, com a janela da organização usada para as fichas históricas e como alternativa quando o fuso do pátio é desconhecido. B-GRV-TESTES-914 (`D-DONO-1812-EDITAL-HISTORICO-2`): o registro antigo entra só pela unidade, quando a UOP do recolhimento (`ve_uop`) com de-para único aponta para uma unidade da subárvore autorizada; se o registro já foi promovido a processo vivo, vale a unidade da OS desse processo. Registro antigo sem unidade, com UOP ambígua ou sem de-para fica fora (fail-closed), mesmo num pátio usado por um só órgão: não há regra de pátio nem o pátio padrão da unidade. A resposta nunca traz `tenant_id`, `processId`, CPF/CNPJ, RENAVAM, endereço, chave de storage, token nem o `arm` interno. Cabeçalhos `Cache-Control: private, no-store` e `X-Content-Type-Options: nosniff`. |
| GET | `/portal/v1/authority/reports/notification-edicts/print` | sessão JWE da autoridade | Documento de impressão do edital (mesmo gate e janela da lista; `status` default `DUE`). HTML INERTE servido como anexo com `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` e `Content-Security-Policy: sandbox` (handler DEDICADO — nunca o `sendVerifiedFile`, que emitiria `sandbox allow-downloads`). |
**B-LEG-M10-01p — a credencial (rota de gestão `POST /api/v1/authority-credentials/:credentialId/photo-upload`):** a credencial do órgão ganha `can_upload_photos boolean` — toda credencial que já existe fica `true` (backfill `DEFAULT true` → `SET DEFAULT false` no mesmo `BEGIN`), toda nova nasce `false`. `POST /authority-credentials` aceita `can_upload_photos` (snake ou camel) booleano opcional — ausente grava `false`; não booleano → 400 `can_upload_photos_invalid`. A rota dedicada exige `authority_credentials:manage`, corpo exato `{ can_upload_photos: boolean }` (ausente/não booleano → 400 `can_upload_photos_invalid`), lê o valor antigo antes do UPDATE e grava auditoria `authority_credential.photo_upload_changed` allowlisted `{oldValue, newValue}` — nunca senha, hash nem `username`; inexistente ou de outra organização → 404 uniforme. O DTO de gestão (`toAuthorityCredentialDto`, só para o administrador do ERP) expõe `canUploadPhotos`; o login do portal **não** o expõe. |
| POST | `/portal/v1/authority/login` | PoW (`/challenge`) + rate-limit | **B-GRAVE-LOC-GATE-AUTORIDADE (aditivo ao Ω5P PR-18a).** Em `authenticated`, a resposta passa a ser EXATAMENTE `{session, authorityName, locationNoticeRequired}`: a JWE opaca, o nome do ÓRGÃO (não pessoal) e o booleano do aviso de localização (`true` enquanto a credencial não tiver o aceite vigente `authority_location_notice@2026-12-14.b-grave-loc-gate-autoridade.v1`). NUNCA `credentialId`, `tenant_id`, hash, contador, coordenada, token, path, bucket, storage key, base64 ou binário. |
| GET | `/portal/v1/authority/location-notice` | sessão JWE da autoridade | **B-GRAVE-LOC-GATE-AUTORIDADE.** `200 {data:{version,notice,accepted,locationNoticeRequired}}` — versão (`2026-12-14.v1`), texto e aceite vigente da credencial ATIVA da sessão. `accepted` só com versão igual à vigente E timestamp não-nulo; aceite antigo reabre o aviso. Credencial vem SEMPRE da JWE (nunca query/body). Sessão ausente/inválida ou credencial não-ACTIVE → `401` uniforme. |
| POST | `/portal/v1/authority/location-notice/accept` | sessão JWE da autoridade | **B-GRAVE-LOC-GATE-AUTORIDADE.** Corpo EXATO `{version}` (chave única, não-vazia após trim). `204` SEM corpo quando a versão é a vigente (idempotente; credencial + log append-only na mesma transação); `409 LOCATION_NOTICE_VERSION_MISMATCH` (versão divergente, sem escrita); `400` (corpo extra/malformado — independe da sessão, não é oráculo); `401` (sessão inválida/credencial não-ACTIVE). NUNCA coordenada, `tenant_id`, `credentialId`, token, path, bucket, storage key, base64 ou binário em resposta/log. |
| (portão) | `/portal/v1/authority/*` (16 rotas de negócio após o login) | sessão JWE da autoridade | **B-GRAVE-LOC-GATE-AUTORIDADE — CENSO 403.** `router.use` DEPOIS do login + das 2 rotas do aviso e ANTES de TODAS as 16 rotas de negócio (as 6 pré-login de custody-documents e repair-photos migraram PARA DEPOIS do gate; `/legacy-archive` segue 403 incondicional). `403 LOCATION_NOTICE_REQUIRED` SÓ quando JWE válida + credencial `ACTIVE` + aceite NÃO vigente; sessão ausente/inválida ou credencial ausente/não-ACTIVE ⇒ `next()` (a rota responde o próprio `401` uniforme); erro de leitura ⇒ `500` genérico fail-closed (nunca `next()`). |
| POST/DELETE | `/impound-processes/:id/spot` (+ `/spot/move`) | `impound:allocate` | Aloca/desaloca/move vaga. |
| GET/POST | `/impound-processes/:id/notifications` (+ `/:notificationId/issue`, `/waive`) | `impound:read` / `impound:notify` | Notificações legais do processo. |
| GET | `/impound-processes/:id/charges` (+ `/charges/statement`) | `charging:read` | Ledger de encargos / memória de cálculo (diária I4). **B-LEG-M03-03b (contrato `m03_access@2026-12-05.b-leg-m03-03b`, fluxo 012 ativo):** a memória (`/charges/statement`) traz `paidTotal` e `balance` prontos do servidor (R-8: pago = líquido das linhas exigíveis quitadas, com os ajustes que as apontam; `balance` é o MESMO número do resumo público) e, em cada `subtotals[]`, `paid` e `balance` (o subtotal de `ADJUSTMENT` traz 0/0: o ajuste já entrou no líquido da linha que aponta). Sempre `asOf` e `asOfSource` (`now`, `frozen` ou `requested`). Com `?asOf=YYYY-MM-DD` simula a retirada naquela data (R-9) e exige TAMBÉM `charging:project` (e `screen:impound_charges`); sem ela → 403 `permission_required`, inclusive com `asOf` vazio. A data é comparada com hoje NA DATA LOCAL DO PÁTIO: anterior → 422 `as_of_in_past`; formato inválido, vazio ou repetido → 400 `invalid_date`; processo congelado usa min(pedido, congelamento) com `asOfSource: "frozen"`. A resposta ganha `projection: { lines, total, balance, blocked? }`: as diárias ainda não lançadas até a data, sem id e com `projected: true`, ao valor da tarifa vigente na entrada; sem serviço de diária ou sem tarifa → `blocked: "no_current_tariff"` e nenhuma linha. A simulação não grava nada (nem encargo nem evento de custódia). Auditoria `charging.statement.projected` só com `{asOfDate}`. Na memória de cálculo (`GET /impound-processes/:id/charges/statement`), a linha de diária gratuita traz `paymentNotRequired: true`. Ela cobre o seu período e não precisa de quitação para liberar o veículo. A simulação aditiva traz `projectedSubtotals` com objetos `{kind, kindLabel, total}` do grupo de linhas simuladas. A soma desses subtotais é `projectedTotal`. Simulação válida sem novas linhas traz `[]`; sem simulação ou com projeção bloqueada, o campo é `null`. No ajuste manual, a linha traz `invoiceBasis` (`paid`, `unpaid` ou `none`): se o acréscimo já foi pago junto com o encargo corrigido e pode gerar nota. O `settled_at` do ajuste continua vazio. No encargo com desconto, a linha traz `invoiceAmount`: o valor da nota (encargo menos o desconto pago, nunca abaixo de zero; zero não gera nota). O `totalAmount` segue com o valor lançado. `dailyPending: {code, message, count}` só existe na memória quando há diária devida sem tarifa (`NO_CURRENT_TARIFF`) ou sem serviço de diária (`NO_DAILY_SERVICE`). |
| GET | `/impound-processes/:id/charges/settlement-preview` | `charging:settle` **e** `screen:impound_settlement` (as mesmas do ato) | **B-FECHA-BALCAO-QUITACAO-TELA (contrato `settlement_preview@2026-12-22.b-fecha-balcao-quitacao-a`)** — prévia da quitação: o valor que o ato aceita agora, pela mesma conta e sob a mesma trava. Só leitura: não grava nada, nem auditoria. `200 {data:{kind, amount, currency, chargeCount, reversedDailyCount, account, accountProblem, today, earliestPaidOn, cashSessionOpen, dailyPending}}`, exatamente essas 11 chaves. `dailyPending` é `null` ou `{code,message}` para diárias devidas ainda sem lançamento: `NO_DAILY_SERVICE` ou `NO_CURRENT_TARIFF` quando falta preço e `DAILY_POSTING_PENDING` quando a tarifa já existe; em `NO_CURRENT_TARIFF` a mensagem é `Falta tarifa para N diárias.`. O valor da prévia cobre as cobranças lançadas. `kind`: `payment` (há valor), `reconciliation` (devido zero, com diária a acertar) ou `nothing_due`; `amount` é decimal em string, enviado de volta sem alteração; `chargeCount` = número de cobranças pagáveis na prévia, sem as linhas de crédito do retrato; `reversedDailyCount` = diárias além do devido que o ato estorna; `account` = `{id,name}` da conta cadastrada no pátio, ou `null` com `accountProblem` em `yard_account_missing`, `yard_account_inactive` ou `account_currency_mismatch`; `today` e `earliestPaidOn` são `AAAA-MM-DD` no dia do Financeiro (São Paulo): a data do pagamento vai do dia do congelamento (sem congelamento, hoje) até hoje; `cashSessionOpen` diz se há caixa aberto deste pátio na conta de `account` (`true` ou `false`), e é `null` quando não há conta para receber. É só um aviso para a tela: quem decide é o ato, que trava o caixa. O `balance` de `…/charges/statement` não serve para quitar: ele soma as diárias além do congelamento. Um desconto histórico que deixou encargo em aberto com líquido negativo fica no extrato pelo valor assinado, sem compensar o saldo de outro encargo. A prévia e o ato manual respondem `422 charge_discount_exceeds_net` com o máximo e sem escrita. Recibos já emitidos conservam o conteúdo gravado. Recusas, sem valor no corpo: 400 `invalid_uuid`; 403 `permission_required`; 404 uniforme `process_not_found`; 409 `settle_after_auction_list` e `legacy_billed_period_unconfirmed`. |
| GET | `/impound-processes/:id/entry-charge-options` | `charging:entry_items` + `screen:impound_charges` | Opções de lançamento elegíveis para o processo, respeitando a organização e o recorte de pátio do ator. Resposta `{data:{items:[{serviceCatalogId,serviceCatalogName,billingMode,freeAllowance,quantityCap}]}}`; os dois termos são decimais em string ou `null`. Sem preço, total ou dados da organização. UUID inválido: 400; processo inexistente, de outra organização ou fora do recorte: 404 `process_not_found`. A leitura não reserva tarifa; o POST revalida na gravação. |
| GET/POST | `/impound-processes/:id/entry-charges` | GET: (`charging:read` ou `charging:entry_items`) + `screen:impound_charges`; POST: `charging:entry_items` + `screen:impound_charges`; isenção exige também `charging:create` (403 `entry_exemption_forbidden`); em tarifa de valor informado, `unitAmount` diferente da tarifa exige `charging:create` (403 `entry_amount_forbidden`) e, sem o campo, vale o preço da tarifa | **B-LEG-M03-03c · A-34 (contrato `entry_charge_composition@2026-12-12.b-leg-m03-03c`).** GET responde `{data:{registered,exempt,exemptionReason,itemCount,createdAt}}`. POST aceita exatamente uma das alternativas: `{clientActionId,items:[{serviceCatalogId,kind?:"REMOVAL"\|"ADDITIONAL",informedQuantity?,unitAmount?}]}` ou `{clientActionId,exemptionReason}`. Responde `201 {data:{charges,exempt,idempotentReplay:false}}`; replay idêntico responde `200` com o recibo original e `idempotentReplay:true`. A idempotência é `(organização, ator, clientActionId)` e compara processo + corpo canônico informado pelo cliente (itens, quantidades, valores e isenção), sem incorporar tarifa, modalidade ou termos resolvidos mutáveis; mesma chave com outro corpo/processo → 409 `idempotency_key_reused`. O servidor revalida catálogo, tarifa, tabela publicada e vigências sob a trava do processo e grava encargos, eventos e recibo numa transação; qualquer falha deixa zero efeito. **Remoção que faltou:** com a composição já registrada sem REMOVAL e o veículo ainda no pátio, a mesma rota e a mesma permissão aceitam `items` com exatamente uma REMOVAL, uma única vez; o recibo original não muda, `charges` traz só a remoção e o reenvio da mesma chave devolve a mesma linha com `200`, também depois da saída. Qualquer outro segundo pedido → 409 `entry_composition_already_registered`; entrada registrada com isenção → 409 `entry_exempted`. Recusas: 400 `invalid_items`, `invalid_kind`, `required_field`, `invalid_uuid`, `invalid_quantity` (formato), `invalid_amount`, `negative_amount` ou `field_too_long`; 404 `process_not_found`; 409 `entry_composition_already_registered`/`removal_already_charged`/`process_left_custody` (o veículo já saiu) e, com remoção em processo migrado, `legacy_billed_period_unconfirmed`/`legacy_removal_needs_check_correction`/`legacy_removal_settled_in_legacy`; 422 `no_charge_items`, `exemption_with_items`, `invalid_exemption_reason`, `no_current_tariff`, `billing_mode_unset`, `daily_item_is_engine_only`, `zero_quantity`, `quantity_below_allowance`, `invalid_unit_amount` ou `invalid_quantity`. Recusas 422 ligadas a um item devolvem `error.details.itemIndex` (inteiro base 0 na ordem original) e `error.details.serviceCatalogId` somente quando o UUID foi validado. A organização vem somente do ator autenticado; nunca da carga. |
| POST | `/impound-processes/:id/charges` | `charging:create` | Encargo manual (remoção/adicional/ajuste). **B-LEG-M03-03b:** com `serviceCatalogId` (item do catálogo), corpo `{ kind: "REMOVAL" | "ADDITIONAL", serviceCatalogId, informedQuantity?, unitAmount? (só na modalidade AMOUNT), description?, refDate? }`: o servidor resolve a tarifa vigente na ENTRADA do processo e aplica os termos do item — franquia (`free_allowance`) só em DAILY, DISTANCE e HOURLY, nunca recusa (dentro da franquia cobra 0); teto por item (`quantity_cap`) sobre o já lançado do mesmo item no processo, pago ou não, lido sob a trava do processo (linha totalmente estornada fora); total = quantidade × unitário, meio centavo para cima, em aritmética inteira. UNIT sem quantidade = 1; AMOUNT = 1 × o valor do corpo. REMOVAL com veículo que já saiu → 409 `process_left_custody`; entrada com isenção → 409 `entry_exempted`. O encargo no DTO ganha `serviceCatalogId`, `billingMode`, `informedQuantity`, `franchiseApplied`, `capApplied`, `capReached` (nulos no lançamento manual sem item). Recusas: 400 `invalid_kind` (ADJUSTMENT com item); 422 `no_current_tariff` (item sem termos ou sem tarifa vigente), `billing_mode_unset`, `daily_is_engine_only`, `unit_amount_not_allowed`; 409 `removal_already_charged`. Auditoria `charging.charge.created` só com `{kind, hasCatalogItem}`: nunca valor nem texto livre. **B-GRV-COBRANCA-MANUAL-REENVIO (contrato `manual_charge_replay@2026-12-22.b-grv-cobranca-manual-reenvio`):** `client_action_id` (UUID, opcional; também `clientActionId`), com ou sem item. Primeiro envio: `201 {data}`. Mesma chave com a mesma pessoa, o mesmo processo e os mesmos dados: `200 {data, replayed: true}` com a cobrança já gravada, sem linha, evento de custódia nem auditoria novos, mesmo que a tarifa tenha mudado, a cobrança esteja quitada, a liberação aberta ou a nota emitida. Mesma chave com qualquer dado, pessoa ou processo diferente: 409 `client_action_conflict`, sem detalhes. A comparação é do pedido normalizado (`"1"` = `"1.00"`). A chave vale na organização inteira e fica em coluna própria (`manual_action_id`), nunca em `client_action_id` da cobrança, que marca o reajuste de saída. Chave malformada: 400 `invalid_uuid`. Sem chave, como antes: cada envio é uma cobrança. O desconto se aplica apenas ao encargo vinculado. Desconto maior que seu líquido disponível responde `422 charge_discount_exceeds_net` com o máximo em português. Desconto em outra moeda responde `422 charge_discount_currency_mismatch`. No lançamento de ajuste manual (`POST /impound-processes/:id/charges`), a redução que zera uma diária exige descrição (`422 daily_waiver_description_required`). Acréscimo em diária estornada pelo sistema responde `409 daily_system_reversed`. Ambas as recusas preservam os lançamentos existentes. |
| GET | `/impound-processes/:id/charge-comments[?chargeId=uuid]` | `charging:read` + `screen:impound_charges` | Observações do processo, com filtro opcional por encargo. Resposta `{data:[{id,processId,chargeId,authorName,body,alert,createdAt}]}`; 400 `invalid_uuid`, 404 `process_not_found`. |
| POST | `/impound-processes/:id/charge-comments` | `charging:create` + `screen:impound_charges` | Cria observação imutável `{body,chargeId?,alert?}`; 201 com o mesmo DTO; 400 `required_field`/`field_too_long`/`invalid_alert` (limite de 2.000 caracteres Unicode no texto), 422 `comment_charge_mismatch`, 404 `process_not_found`. `tenant_id` do corpo é ignorado. Auditoria `charging.comment.created` contém somente `hasChargeId` e `alert`. O texto do comentário é mascarado antes da gravação e em toda leitura (lista e `charges.observation` do termo de liberação): em cada número de cartão (13 a 19 dígitos, prefixo e tamanho de bandeira, dígito verificador válido), os dígitos viram `*`, menos os quatro últimos, com qualquer separador entre os grupos. Separadores e o resto do texto não mudam: número de processo judicial, linha digitável, chave de nota fiscal, telefone com DDD, data, valor, CPF, CNPJ, chassi e Renavam saem como foram escritos, assim como a placa, o chassi, o Renavam, o número do motor e o número de processo do próprio processo, conhecidos pelo servidor. Comentário antigo não é regravado. A mesma máscara vale para a observação da quitação e o nome do pagador. O texto integral não integra logs nem auditoria. |
| POST | `/impound-processes/:id/charges/settle` | `charging:settle` + `screen:impound_settlement` | Quitação dos encargos. Corpo: `client_action_id` e `amount`; para receber dinheiro, `account_id` e `payment_method`; `occurred_at` e `note` são opcionais; seleção parcial por `charge_ids` somente em linhas inteiras. Use `payment_method: "counter_received"` para maquininha e Pix direto recebidos no balcão. O recibo e o lançamento mantêm esse meio. O valor é o serviço devido, sem margem, tarifa do Stripe, foto ou código do pagamento. Dinheiro em espécie usa `cash`. O servidor valida o valor devido. Resposta: `data` contém `settledTotal`, `settledCount`, `estornoCount`, `chargeIds`, `replayed` e `settlement`; com dinheiro, `settlement` contém `id`, `titleId`, `entryId`, `accountId`, `paymentMethod`, `amount`, `currency`, `paidAt`; na reconciliação sem dinheiro é `null`. O replay preserva as referências e não duplica o recebimento. Sem uma das duas portas: 403; processo fora do escopo: 404; valor divergente ou ação conflitante: 409. **B-LEG-M03-08a:** repetir o pedido de uma quitação já estornada responde 409 `settlement_reversed`. Se o pátio tem NFS-e em processamento há dois dias ou mais, a quitação é recusada com `422 CHARGE_FISCAL_NFSE_STUCK` (`reason` `fiscal_nfse_stuck`) e nada é gravado. Na baixa de balcão com recebimento, o recibo exige o nome do proprietário e a placa, o modelo e a cor do veículo. A falta de algum dado devolve 409 `receipt_identity_incomplete` sem título, lançamento, carimbo ou recibo. A correção passa pela edição autorizada da ficha. O retrato novo guarda `ownerName` separado dos dados do pagador. Recibos antigos continuam disponíveis com o retrato original. |
| POST | `/impound-processes/:processId/settlement-receipt/:id/reverse` | `charging:reverse_settlement` + `screen:impound_settlement` | **B-LEG-M03-08a/08b (fluxo 023).** Estorna a quitação de balcão lançada errada. Ver §3.17.4. |
| GET | `/impound-processes/:processId/settlement-receipt/:id/reverse/spots` | `charging:reverse_settlement` + `screen:impound_settlement` | Lista vagas livres no pátio atual do processo, em `{ data: [{ id, label }] }`. Confere o alcance do processo e o vínculo do recibo. |
| GET | `/impound-processes/:processId/settlement-receipt/:id` | `impound:read` + `screen:financial_receipt_detail` | Recibo da quitação (retrato gravado, nunca recalculado). Somente o retrato de uma quitação pela internet tem o campo de topo `origin: "online"`. Nos novos recibos, a parte cobrada fica na linha do item. O excedente negativo fica numa linha própria com o mesmo `chargeId`, `kind: "ADJUSTMENT"`, descrição `Ajuste a favor do cliente`, `quantity` e `unitAmount` nulos e `amount` decimal negativo em string. A soma de `lines[].amount` em centavos é `paidAmount` na emissão. **B-LEG-M03-08a:** ganha `reversal`, `null` ou `{ reversedAt, reversedByName, reason }`; o retrato não muda. |
| GET | `/impound-processes/:id/settlement-receipts` | `impound:read` + `screen:financial_receipt_detail` | B-LEG-M03-04d — lista dos recibos de quitação do processo, do mais novo para o mais antigo (`paidAt`, depois `id`). `200 {data:[{id,paidAt,amount,currency,paymentMethod,reversedAt}]}`, exatamente essas 6 chaves; `reversedAt` é `null` ou a data do estorno (B-LEG-M03-08a); `amount` é decimal em string. Processo sem ato: `data: []`. UUID inválido: 400 `invalid_uuid`; processo inexistente, de outra organização ou fora do recorte de pátio: 404 uniforme `process_not_found`; sem uma das permissões: 403 `permission_required`. O recibo inteiro segue em `GET …/settlement-receipt/:id`. Auditoria `charging.settlement_receipt.list` só com `count`. |
| GET/POST | `/impound-processes/:id/release` (+ `/start`, `/consume`, `/recipient`, `/checks`, `/approve`, `/for-repair/start`, `/for-repair/return`) | `impound:read`/`transition`, `release:process`/`approve` | Liberação do veículo (I5). O `GET` devolve a liberação em curso ou, depois da saída definitiva, a concluída (`status: "COMPLETED"`, com `releasedAt`), sem reabrir nenhuma escrita; saída revogada, veículo que voltou à custódia (quitação estornada com o veículo no pátio), reparo já devolvido ou nenhuma liberação: 404 `release_not_found`. O mesmo vale para `/release/term`. |
| GET | `/impound-processes/:id/release/legacy-billed-period` | `impound:read` | Conferência do período faturado no legado: `{ data: { applies, status, checkedAt, legacyBilledThrough } }`, com `status` em `not_applicable`, `pending`, `confirmed` ou `divergent`. Outra organização/pátio responde 404 uniforme. Falha de leitura responde 503 `legacy_billed_period_unavailable`. `start` e `consume` recusam origem legada não confirmada com 409 `legacy_billed_period_unconfirmed`, inclusive sob a trava transacional. |
| POST | `/impound-processes/:id/release/legacy-billed-period` | `charging:settle` **e** `release:process`, com alcance de pátio; `charging:create` e organização inteira somente para itens com valor digitado | **B-LEG-M03-CONFERENCIA-PERIODO (F2, contrato `legacy_billed_period_check@2026-12-22.f2`).** Registra ou corrige a conferência do que o sistema antigo já cobrou. Corpo (chave fora da lista → 422): `{ status: "confirmed"\|"divergent", legacy_billed_through: "AAAA-MM-DD"\|null, nothing_billed, prepaid, other_charges: { answer: "none"\|"posted", new_items: [{ kind: "REMOVAL"\|"ADDITIONAL", description, amount, distinct_from_catalog?, confirmed_catalog_services? } ou { service_catalog_id, quantity, seen_unit_price_cents }], existing_charge_ids }, note, expected_check_id }`. `legacy_billed_through` é o **último dia cobrado E recebido**, não a data do pagamento. `confirmed` exige a data **ou** `nothing_billed: true`, e sempre `other_charges`; data depois de hoje exige `prepaid: true` e `note`, até o fim do teto. `divergent` leva só `note`. Correção exige `note`. `expected_check_id` é obrigatório (`null` no primeiro registro). 201 `{ data: { id, status, legacyBilledThrough, checkedAt, effect: { reversedDailies, postedDailies, postingBlocked } } }`; `postingBlocked: true` = registro gravado e diária ainda não lançada (falta tarifa). 409: `legacy_billed_period_changed`, `legacy_billed_period_not_applicable`, `legacy_billed_period_promoted_undecided`, `legacy_billed_period_release_active`, `legacy_billed_period_entry_missing`, `legacy_other_charges_still_open`, `legacy_other_charge_already_posted`, `removal_already_charged` (reboque estornado: lance como adicional) e `legacy_billed_period_days_settled`, que traz `days` e `next_step: "manual_refund"`. Fora do recorte, de outra organização ou inexistente: 404 uniforme; item novo com valor digitado sem as duas condições: 403 `charge_permission_required` (na porta) ou `organization_scope_required` (sob a trava, se a organização inteira foi retirada no meio); identidade de plataforma: 403. O formato anterior com tipo, descrição e valor continua aceito quando o processo e o pedido não têm serviço de catálogo valendo; seu reboque fica no valor digitado. No formato novo, não são aceitos tipo, descrição ou valor digitado: o servidor busca serviço ativo e tarifa publicada na data de entrada, para a filial do pátio de entrada, escopo e categoria, e aplica franquia e teto na mesma transação da conferência. Quando há serviço de catálogo valendo no processo ou no mesmo pedido, o nome igual após normalização recusa com 422 `legacy_mixed_charge_repeated`, mesmo com confirmação. Cada item digitado confirmado envia `distinct_from_catalog: true` e `confirmed_catalog_services: [{id, name}]`, exatamente os serviços apresentados pelo 422. O booleano isolado não confirma. O erro `legacy_mixed_charge_needs_confirmation` traz `description`, `catalog_services[{id, name}]`, `catalog_names` e `typed_items[{kind, description, amount}]` com todos os itens digitados. A comparação ocorre na transação com trava SHARE nas linhas de `service_catalog` usadas pela conferência. A auditoria registra `mixedChargeConfirmations` com `chargeId`, `code: "distinct_from_catalog"` e `catalogServices`. O serviço ligado ao perfil é reboque; os demais são adicionais. `quantity` é decimal positivo com até duas casas (unitário exige 1); `seen_unit_price_cents` é inteiro. Modalidades `AMOUNT` e `DAILY` são recusadas com 422. Serviço inexistente ou de outra organização: 404 `service_not_found`; sem tarifa: 422 `no_current_tariff`; preço visto diferente: 409 `catalog_price_changed`, com `error.current_unit_price_cents` inteiro. Reenvio do mesmo serviço já lançado: 409 `legacy_catalog_charge_already_posted`, com `error.existing_charge` (`id`, `service_catalog_id`, `quantity`, `total_amount`); para mudar a quantidade, substitua o item, nunca some outro. Serviço repetido no mesmo envio: 409 `legacy_catalog_charge_repeated`. Quantidade ou total acima de `9999999999.99` (limite da coluna decimal) resulta em 422; o total é calculado com franquia e teto antes da verificação. |
| GET | `/impound-processes/:id/release/legacy-billed-period/review?through=&other_charges=` | `charging:settle` **e** `release:process`, com alcance de pátio | Só leitura, para decidir: `{ data: { status, blockedReason, current, history, entryDay, today, lastCapDay, legacy: { paidOn, paidOnIssue, items: null }, otherCharges, canPostNewItems, effect, currentPaidStop } }`. `canPostNewItems` diz se a pessoa pode lançar cobrança nova com valor digitado (`charging:create` + organização inteira). `effect` é calculado pelo motor de diárias para a data pedida (sem `through` = "nada cobrado"): `{ legacyBilledThrough, requiresPrepaid, firstErpDay, dailyCount, unitAmount, total, remainingCapDays, reversedDailies, settledDays, blocked: "no_current_tariff"\|null, paidStopDay, paidStopBlockedBy: "erp_charges_open"\|null, openAmount }`. **B-PAGOU-PARA-DIARIA F2 (contrato `legacy_billed_period_review@2026-12-25.pagou-para-diaria-f2`):** `other_charges=none\|posted` é opcional e leva a resposta em edição; ausente, o efeito sai sem parada; outro valor → 400 `invalid_other_charges`. Quem pagou tudo no sistema antigo (`none`, último dia cobrado, data de pagamento válida e nenhuma cobrança em aberto no ERP fora as diárias) tem `paidStopDay` (o maior entre o último dia cobrado e o pagamento), nenhuma diária e `total: "0.00"`. Se só falta quitar cobrança do ERP, `paidStopBlockedBy` é `erp_charges_open` e `openAmount` traz o valor. `paidOnIssue` é `invalid` (dia que não existe), `future` ou `null`, com `paidOn` nulo quando há problema. `currentPaidStop` traz os mesmos três campos da parada para o registro que vale hoje (`null` sem conferência válida); nele, `openAmount` soma também a diária já lançada e não paga. O valor recebido no leilão pelo sistema antigo nunca aparece. |
| GET | `/impound-processes/legacy-billed-periods/queue?status=&yard_id=&q=&limit=&offset=` | `charging:settle` **e** `release:process`, com alcance de pátio | Fila da conferência, só com veículo ainda no pátio e do alcance da pessoa: `{ data: [{ processId, plate, vehicle, yardId, yardName, enteredAt, status, legacyBilledThrough, checkedAt, legacyPaidOn }], meta: { total, limit, offset, counts: { pending, divergent, confirmed, promoted }, pendingByYard } }`. A fila, as contagens e o "por pátio" saem dos pátios da pessoa (a organização inteira, quem vê tudo); pedir o pátio de outro pelo filtro devolve lista vazia. Com `batch_access=1` ou `batch_candidates=1`, `meta.canReviewBatch` indica acesso à organização inteira e a `legacy_archive:read_financial`. Com `batch_candidates=1` e esse acesso, `meta.batchCandidates` traz `{ processId, evidenceHash, verdict, paidThrough, settledAmount }` para os candidatos elegíveis da página. `settledAmount` é o total antigo conciliado (decimal em BRL), ou `"0.00"` quando comprovadamente nada foi cobrado. `paidThrough` é o último dia cobrado e recebido, ou `null`. Quitações sem valor no resumo ficam para conferência individual. |

**Preços na conferência.** A conferência do legado relê os preços sob trava da organização. Publicação de tabelas e edição de valores da mesma organização usam a mesma trava.

**Candidatos à conferência em lote (F5).** Na fila, `batch_access=1` solicita `meta.canReviewBatch`, calculado com a permissão `legacy_archive:read_financial` e alcance de organização inteira, além das permissões da própria fila. `batch_candidates=1` solicita também `meta.batchCandidates: [{ processId, evidenceHash, verdict, paidThrough, settledAmount }]` para os veículos da página sem registro ou liberação abertos e que passam pelas regras do lote. Itens que exigem lançar cobrança digitada também precisam de `charging:create`. A leitura é livre de gravações. Ao confirmar, o POST reavalia cada veículo sob trava com o hash da lista. Uma quitação cujo resumo não comprova o valor recebido é recusada no lote e segue para conferência individual.

**Conferência em lote (F4).** `POST /impound-processes/legacy-billed-periods/batch` exige `charging:settle` e `release:process`. O pedido leva `{ items: [{ process_id, evidence_hash }], acknowledged_count }` com 1 a 100 processos distintos e a quantidade confirmada igual ao tamanho da lista. Cada processo grava na própria transação: o item com hash válido persiste e o desatualizado é recusado e listado no resultado. Cada registro verifica o resumo e o acesso à evidência financeira na transação do processo. Para aceitar nada cobrado, a carga precisa provar que os itens marcados estão sem quantidade cobrada, total, data final ou trava, e que não consta conta a receber ativa nem nota. O lote usa o tipo e o valor registrados para as cobranças em aberto. Cadastros com resumo anterior sem essa prova seguem para conferência individual até a recarga. Um item com valor zero comprovado não gera cobrança. Tipo indefinido, diária sem prova de quitação, valor inválido ou composição recusada pelo mesmo validador da conferência individual exigem conferência um a um. Para lançar valores digitados, requer também `charging:create` e alcance de organização inteira. Para registrar um recebimento, o resumo precisa provar a diária travada, a quantidade, o total em centavos e a quitação de um título ativo pelo mesmo total. O servidor compara a entrada e as diárias com o motor do pátio, antes de registrar o último dia realmente cobrado. Resumos sem essa prova e divergências seguem para conferência individual. A resposta contém `{ data: { results, acceptedCount, refusedCount, acknowledgedCount } }`. Cada resultado traz o processo e se foi aceito, com registro e efeito das diárias no aceite ou motivo e mensagem na recusa.

**Evidência da conferência (F7).** Na revisão, `evidence` é `null` ou `{ hash, signals, frozenUnpaid, openCharge, items }` e `suggestion` é `nothing_received` ou `person`. Sinais possíveis: `paid_date`, `title_settled`, `gateway_paid`, `invoice`. Um item traz `kind`, `kindReason`, `description`, `quantity`, `unitAmount` e `amount`; tipo sem fonte comprovada é `null` com `kindReason: "source_unspecified"`, e valores sem prova são nulos. Falta de resumo ou entrada, sinal, trava, cobrança aberta ou tipo sem fonte exige `person`; a revisão não registra conferência. O acesso à evidência financeira requer `legacy_archive:read_financial` e alcance de organização inteira, além do acesso à revisão; sem ambos, `evidence: null` e `suggestion: "person"`. A revisão continua disponível para quem libera no próprio pátio. No POST, `evidence_hash` é opcional, 64 caracteres hexadecimais minúsculos; enviá-lo requer o mesmo acesso financeiro. Resumo ausente ou diferente gera 409 `legacy_billed_period_evidence_changed`, sem registro; acesso financeiro ausente gera 403 `financial_permission_required`.

Quando uma recarga completa muda o valor conciliado ou deixa de comprovar um recebimento anterior, o resumo recebe outro hash. Um recibo conciliado em zero aparece como `evidence.settledAmount: "0.00"` e segue para conferência individual quando conserva sinais de quitação. A ausência de cobrança comprovada pela carga completa pode ser conferida como nada cobrado, salvo quando uma carga anterior comprovava pagamento. A passagem entre essa prova e um recibo conciliado em zero troca o hash mesmo com o mesmo valor. A carga parcial registra a pendência e preserva o resumo vigente. Caso já haja uma decisão a revisar, `evidenceReview.previousSettledAmount` guarda o valor comprovado antes da primeira mudança, inclusive zero. Para quem pode consultar a evidência financeira, a fila inclui `needsEvidenceReview: true` no veículo que precisa de revisão. A decisão continua valendo até haver outra registrada explicitamente. O POST individual com hash anterior retorna 409 e inclui `error.currentSettledAmount` quando o novo valor está comprovado. No lote, cada recusa por hash antigo inclui `statusCode: 409` e `currentSettledAmount` quando disponível. Se todos os itens foram recusados por esse motivo, o lote retorna HTTP 409 com `data` e `error`. Os lotes com outros resultados continuam respondendo por item.

**Prova de pagamento que não diminui (B-CONCILIACAO-MIGRADOR).** Toda troca do resumo guarda a versão anterior (conteúdo, hash e lote) em registro que só acrescenta; a recarga idêntica não cria versão. O último dia pago usado na diária e no extrato do leilão é o maior entre a decisão, o resumo vigente e as versões que a decisão atual ainda não considerou. Se a carga nova traz menos dias ou menos valor, a revisão devolve `evidenceReview.largerProof: { settledAmount, billedThrough }` (mesmo sem decisão anterior; `previousSettledAmount` passa a ser opcional), a sugestão vira `person`, a fila marca `needsEvidenceReview` e o lote recusa o item com `legacy_billed_period_larger_proof`. No registro individual, confirmar menos dias que a prova anterior exige `evidence_hash` atual e `note`; sem um deles, 409 `legacy_billed_period_larger_proof`. Essa decisão encerra a diferença. Quem não consulta a evidência financeira não recebe `evidenceReview`.

| GET | `/impound-processes/:id/release/term` | `impound:read` na rota; `release:process` e alçada do processo no serviço; perfil legado exige a tela Liberações | DTO em allowlist com emitente jurídico, timbre, veículo, destinatário, pátio e total quitado da liberação. Documento do proprietário e telefone de quem retira mascarados sem `parties:read_personal`; leitura em claro gera registro de acesso. Outra organização ou fora da alçada: 404 sem dados. Leitores ausentes: 503 `term_unavailable` antes da leitura. **B-LEG-IMPRESSOS-F2c-srv:** chave aditiva `charges` = `{ items: [{ name, billingModeLabel, quantity, maxQuantity, unitAmount, total, periodText }], showMaxQuantity, showPeriod, total, currency, observation }`, sem id nenhum; valores "0.00"; `billingModeLabel` no vocabulário do termo antigo (Diária, Unitária, Por KM Rodado, Por Hora, Por Valor); ordem de lançamento; `total` = soma de todas as linhas do livro e igual a Σ `items.total`. Todo perfil que lê o termo recebe `charges` (resposta do dono P-F2c-2 = A; as rotas de cobrança não mudam). Livro que não fecha: 409 `term_items_unbalanced` sem dados. |
| POST | `/impound-processes/:processId/release/transport` | `release:process` na rota; escopo de pátio do ator no serviço — processo de outra organização ou fora da alçada: 404 uniforme (anti-oráculo) | **B-LEG-M01-06a** — declara o transporte da liberação ativa e SOBRESCREVE a declaração anterior (o evento RELEASE e a cadeia não mudam). Corpo, em snake_case ou camelCase: `transport_mode` obrigatório ∈ `CONVENIADO`/`THIRD_PARTY` (rótulos no DTO: "Transporte conveniado"/"Transporte por terceiro"); `carrier_plate` (normalizada no servidor para `[A-Z0-9]{7}`), obrigatória em `THIRD_PARTY` → sem ela `422 RELEASE_INVALID` `carrier_plate_missing`. `200` com o DTO da liberação mais `carrierCheck` (a mesma forma do `carrier-check`; `null` fora de `THIRD_PARTY`): a situação é informativa, a trava é do consume e da saída para reparo. Erros: liberação inexistente → `404 RELEASE_NOT_FOUND` `release_not_found`; `COMPLETED` → `409 RELEASE_CONFLICT` `release_completed`; demais estados não ativos → `409 RELEASE_CONFLICT` `release_not_active`; modo ausente ou fora da lista → `400 RELEASE_INVALID` `invalid_transport_mode`; placa malformada → `400 RELEASE_INVALID` `invalid_carrier_plate`. Audit `release.transport_set` com metadados `{status}` apenas. Contrato `release_transport@2026-12-21.b-leg-m01-06a`. |
| GET | `/impound-processes/:processId/release/carrier-check` | `release:process` na rota; mesmo escopo de pátio do ator — 404 uniforme | **B-LEG-M01-06a** — consulta se a placa é de transportador autorizado do tenant (allowlist de `provider_vehicles`: `tenant_id` do ator autenticado + `is_active=true` + placa normalizada; entre linhas ativas vale a de DIA de validade mais distante; reboque sem data não está autorizado, e a linha com data ganha da linha sem data). Query `plate` (ausente ou malformada → `400 RELEASE_INVALID` `invalid_carrier_plate`; placa digitada com hífen, espaço ou minúscula acha o mesmo veículo após normalização). `200` com `{ registered, authorized, authorizedUntil (ISO ou null), reason }`; `reason` = `"not_registered"` (placa inexistente ou veículo inativo) \| `"authorization_missing"` (cadastrado sem data de autorização) \| `"authorization_expired"` (cadastrado, porém vencido) \| `null` (autorizado). A validade é um DIA e o último dia vale inteiro, até 23:59:59.999 no fuso do pátio do processo (sem pátio: `America/Sao_Paulo`); `authorizedUntil` sai sempre como o fim desse dia, `AAAA-MM-DDT23:59:59.999-03:00`. Não exige liberação ativa; nunca expõe `vehicleId` nem `tenant_id`; sem audit. Contrato `release_transport@2026-12-21.b-leg-m01-06a`. |
| GET/POST | `/impound-processes/:id/auction` (+ `/eligibility`, `/attempts`, `/edicts`, `/appraisal`, `/lot`, `/sale`, `/settlement`, …) | `impound:read`/`transition`, `auction:appraise` | Funil de leilão / elegibilidade (2-strikes, I8) e liquidação em cascata. |
| POST | `/impound-processes/:id/auction/deserted` | `auction:reclaim` | Registra leilão sem venda após o lote, fecha a suspensão de diárias e devolve o veículo à custódia ativa. |
| POST | `/impound-processes/:id/auction/pickup-authorization` | `auction:pickup` **e** `impound:transition` (conferidas na rota e no serviço) | **B-LEG-M06-05a (contrato `auction_pickup@2026-12-21.b-leg-m06-05a`).** Autoriza a retirada física pelo arrematante. Corpo: `winner_party_id`, `collector_party_id` (obrigatórios), `collector_relationship` e `authorization_document_reference` (obrigatórios quando o retirante não é o arrematante), `transport` `{modality: DRIVEN\|TOWED\|CARRIER, plate, carrier_name}`, `observation`. Campos de instante no corpo são ignorados: o servidor define a hora. Exige `AUCTION_CLOSED`, venda efetiva e congelamento gravado, rederivados sob `FOR UPDATE`. 201 nova, 200 reentrega idêntica; 409 `pickup_authorization_conflict`, `pickup_requires_auction_closed`, `pickup_sale_missing`, `pickup_payment_unconfirmed`, `pickup_winner_mismatch`, `pickup_party_inactive`; 422 `collector_relationship_required`, `authorization_document_required`, `collector_document_required`, `transport_invalid`, `transport_modality_invalid`; 404 `party_not_found`. **B-GRV-LEILAO-SEGREGACAO:** quem registrou o arremate vigente não autoriza a retirada: 403 `self_pickup_forbidden`, exceto gestor ativo do grupo autenticado por JWT com `same_person_reason` (ou `samePersonReason`) válido; motivo ausente ou inválido nessa exceção: 422 `same_person_reason_required`; arremate sem autor registrado, ou pedido sem usuário: 409 `sale_author_unknown`. Restrição comum vira alerta fotografado (só tipo e rótulo). `data` `{authorizationId, soldRound, authorizedAt, restrictionAlerts, created}`. |
| POST | `/impound-processes/:id/auction/pickup-authorizations/:authorizationId/replace` | `auction:pickup` **e** `impound:transition` **e** `auction:pickup_authorization_revoke` (concessão INDIVIDUAL vigente; papel nenhum a recebe) | **B-LEG-M06-05a.** Corrige a autorização ANTES da saída com uma sucessora imutável e uma revogação que liga as duas. Corpo: os campos da autorização + `reason` (obrigatório, sem só espaços). 201 nova, 200 reentrega idêntica; 403 `pickup_revoke_grant_required`, `self_revocation_forbidden` (o autor da versão substituída não corrige a própria); 409 `pickup_already_departed`, `pickup_authorization_superseded`; 422 `replacement_reason_required`. **B-GRV-LEILAO-SEGREGACAO:** quem registrou o arremate vigente só corrige autorização alheia se for gestor ativo do grupo autenticado por JWT e informar `same_person_reason` (ou `samePersonReason`) válido; esse campo não substitui o `reason` da correção. Sem marca: 403 `self_pickup_forbidden`; sem motivo válido: 422 `same_person_reason_required`. Sua própria autorização continua irrecorrivelmente vedada: 403 `self_revocation_forbidden`; arremate sem autor registrado, ou pedido sem usuário: 409 `sale_author_unknown`. Trilha `auction.pickup_authorization.replaced` na mesma transação, só com IDs. |
| POST | `/impound-processes/:id/auction/pickup` | `auction:pickup` **e** `impound:transition` | **B-LEG-M06-05a.** Registra a saída física pela versão vigente da autorização: grava `ProcessExit` (`AUCTION_PICKUP`/`AUCTION_WINNER`) e `auction_pickups`, aplica `AUCTION_CLOSED→TRANSFERRED_OUT` com evento `STATUS_CHANGE` (`reason: auction_pickup`) e libera a vaga, tudo numa transação, no mesmo instante do servidor; congelamento, diárias e venda ficam intactos. 201 nova, 200 reentrega (mesmo ID, também sob corrida); 409 `pickup_authorization_missing`, `pickup_role_inconsistent`, `pickup_judicial_order_active` (ordem ativa do rito M01, `impound_holds`), `pickup_already_recorded`; 422 `collector_document_required`. **B-GRV-LEILAO-SEGREGACAO:** quem registrou o arremate vigente não registra a saída: 403 `self_pickup_forbidden`, exceto gestor ativo do grupo autenticado por JWT com `same_person_reason` (ou `samePersonReason`) válido; motivo ausente ou inválido nessa exceção: 422 `same_person_reason_required`; arremate sem autor registrado, ou pedido sem usuário: 409 `sale_author_unknown`. A saída genérica de `AUCTION_CLOSED` passa a responder 409 `exit_requires_auction_pickup`. `data` `{pickupId, exitId, authorizationId, pickedUpAt, status, created}`. Processo fora do alcance do ator, de outra organização ou inexistente: o mesmo 404 `process_not_found` nas três rotas. O GET `/impound-processes/:id/auction` projeta `pickupAuthorization` (placa mascarada, sem documento) e `pickup`. |
| GET | `/auction-pickups?source=current` | `screen:patios.auctions` **e** `impound:read` (as duas na rota, reconferidas no serviço) | **B-LEG-M06-06 (fatia 06a, primeira leitura; contrato `auction_pickup_report@2026-12-27.b-leg-m06-06`).** Relação paginada das saídas físicas registradas em `auction_pickups` (`source=current`; acervo antigo disponível separadamente com `source=legacy`). Paginação de servidor `limit (1–100, padrão 50)&offset&sort (released_at\|entered_at\|plate)&order (asc\|desc, padrão desc)`; filtros `released_from`+`released_to_exclusive` (semiaberto, os dois obrigatórios juntos; 400 `incomplete_period`/`invalid_period`), `yard_id`/`branch_id` (UUID; 400 `invalid_*`), `plate` (normalizada), `dfe` (número), `status` (`all`\|`dfe_missing`; `documents_pending` não é oferecido nesta parte — 400 `invalid_status`, depende das cabeças de documento). O recorte do ator (organização, filial do Yard, pátio e perfil de jurisdição, com leitor obrigatório) é aplicado **antes** de ordenar, contar e paginar; sem dimensão aplicável ou só TEAM → zero linhas (fail-closed); `yard_id`/`branch_id` fora do recorte, de outra organização ou desconhecido → 404 `not_found` uniforme, indistinguível de inexistente. Linha em allowlist: `{id, source, process_id, auction_event_id, lot_number, seal, plate, vehicle_brand, vehicle_model, vehicle_color, vehicle_type, removal_document, vehicle_chassis, process_status, owner_name, uop_name, yard_id, yard_name, branch_id, branch_name, entered_at, released_at, dfe:{type,number,issued_at,status}\|null, transport:{modality}, sold_amount, currency}` — `owner_name` exige `parties:read_personal` e sai nulo sem essa alçada. A resposta omite `tenant_id`, documento de pessoa, placa do transporte, XML/chave/link de DF-e ou payload bruto. `released_at` é a data física do ato (`picked_up_at`); lote e transporte vêm da autorização **vinculada ao ato** (`authorization_id`), nunca da autorização mais recente; `sold_amount` = Decimal em texto da venda efetiva (rodada SOLD não superada por NO_PAYMENT), **só com** `reports:money:read` — sem a chave, `null` e `money_restricted: true` no topo. Resposta `{items, total, limit, offset, money_restricted, total_sold_amount}`. `total_sold_amount` soma os valores vigentes de venda em todo o recorte autorizado antes da paginação, como texto BRL com duas casas. Sem alçada monetária ou quando há retiradas e nenhuma tem valor, o total é nulo. Recorte vazio com alçada retorna `"0.00"`. Os valores ausentes não entram na soma e suas retiradas entram na contagem. Processo só com `AUCTION_CLOSED` (sem saída registrada) não entra na relação. A relação atual inclui `collector_name` a partir do retrato gravado da autorização vinculada à saída, sem expor o identificador da parte. Sem alçada de dados pessoais saem apenas iniciais. Quando o nome integral é servido, a trilha por pessoa é gravada antes da resposta. A relação antiga não infere retirante. O acervo usa as mesmas permissões, filtros e paginação, e adiciona `pending_review_count` no resultado e `buyer` (mascarado) e `amount_pending_review` por linha. Referências de processo e campos novos sem fonte histórica saem nulos. |
| GET | `/auction-pickups/export` | `screen:patios.auctions`, `impound:read` e `auction:pickup_report_export` com sessão autenticada | **B-LEG-M06-06 (06a).** Inicia exportação em segundo plano com os filtros da relação, `format=csv\|xlsx\|pdf` e `show_chassis=true\|false` (variante do PDF). `limit` e `offset` são ignorados. Responde 202 com `data: {status: "queued", export_job_id}`. Filtros explícitos de pátio e filial fora do alcance recebem 404. A autorização persistida é conferida antes de agendar e durante a execução. |
| GET | `/auction-pickups/exports/:exportJobId` | As mesmas chaves e sessão autenticada | O trabalho pertence ao solicitante e à organização. 202 `data: {status: "queued"}`, 200 `data: {status: "failed"}` em falha, ou 200 com arquivo após a trilha `auction_pickup_export`. 404 para trabalho indisponível, expirado ou fora do alcance atual. A trilha usa identificadores e indica se o arquivo contém dados pessoais. |
| POST | `/impound-processes/:id/auction/reclassify-scrap` e `/reclassify-unrecoverable` | `auction:manage` **e** `impound:transition` | **B-RECICLAGEM-DIRETA-DESLIGA (contrato `auction_recycling@2026-12-22.b-reciclagem-direta-desliga`).** A reciclagem direta nasce **desativada** (`AUCTION_INTERNAL_CONDUCT_ENABLED`, padrão desligado; ligar só com ordem do dono). Sem a permissão, 403; com ela, 409 `direct_recycling_disabled` ("A reciclagem direta está desativada. O veículo continua no pátio.") antes de qualquer leitura ou gravação, igual para veículo do próprio pátio, de outro pátio, de outra organização ou inexistente. |
| GET | `/impound-processes/:id/auction` (`data.directRecyclingEnabled`) | `impound:read` | **B-RECICLAGEM-DIRETA-DESLIGA.** Booleano igual para todos: a tela só oferece reciclar com `true`; ausente conta como desligado. As respostas das escritas do leilão trazem sempre `false`: vale o valor do `GET`. |
| GET | `/impound-processes/:processId/exit-documents/:documentType` | `release:process` | B-LEG-M08-06, revisto no **B-LEG-M08-06b** (decisão do dono de 12/12: termos sem pessoa, iguais ao velho). Documento de saída do veículo (paridade `patio-entrada-saida-040`), montado NO SERVIDOR: `transport-authorization` (Autorização de Transporte), `driver-term` (Termo do Condutor) e `repair-shop-term` (Termo da Oficina). **Nenhum dos três tem pessoa**: os campos de nome, documento e endereço da pessoa saem EM BRANCO no papel, como no velho, e nenhum dado pessoal é lido, registrado ou enviado. Segmento fora dessas três → **400** `DOCUMENT_VALIDATION_ERROR`. `party_id` (query ou corpo) é **opcional e ignorado**: presente, só se valida como UUID (malformado ou não-texto → **400** `DOCUMENT_VALIDATION_ERROR` `reason=party_id`) e nada é consultado com ele. **200** `{documentType, documentTypeLabel, issuedAt, personalData:false, process{id,status,statusLabel,veículo completo,originAuthority,authorityCaseNumber,incidentReportNumber,legalBasis,yardId,enteredAt}, party:null, release\|null, print}` — `release` só é não-nulo no Termo da Oficina com liberação `FOR_REPAIR` em curso (`kind`, `kindLabel`, `releasedAt`, `repairDeadline`). `print` é a ÚLTIMA chave, na ordem fechada `{issuer{legalName,document}, letterhead{branchId,hasLogo,address,phone,email}, yard{name,street,number,neighborhood,city,state,timezone}, vehicleTypeName\|null, issuedDateLong, ombudsman{phone,email}}`: emitente = a parte jurídica da organização; timbre = a filial do pátio (ou o próprio pátio sem filial); `issuedDateLong` = "D de Mês de AAAA" no fuso do pátio; `ombudsman` sai **vazio** até o cadastro de Ouvidoria (`B-EMPRESA-OUVIDORIA`); valor opcional ausente sai `""` e nada é inventado. Guardas: processo inexistente, de outra organização **ou fora do pátio/autoridade concedidos ao usuário** (`user_access_scopes`) → o MESMO **404** `PARTY_PROCESS_NOT_FOUND` (nunca 403); pátio do processo ausente, ou filial referida e ausente → **404**; entrada não confirmada → **409** `DOCUMENT_STATUS_NOT_ALLOWED` `reason=entry_not_confirmed`; estado fora do conjunto do tipo → **409** com `reason=status_<estado>`. Saíram no 06b: `422 PROCESS_PARTY_ROLE_MISSING`, `422 PARTY_ROLE_MISMATCH`, `422 TRANSPORTER_NOT_AUTHORIZED`, `422 REPAIR_SHOP_DOCUMENT_REQUIRED` e a trilha de acesso no GET. Nunca na resposta: `tenant_id`, token, path, bucket, storage key, base64 ou binário. Contrato `exit_documents@2026-12-12.b-leg-m08-06b`. |
| POST | `/impound-processes/:processId/exit-documents/:documentType/prints` | `release:process` | B-LEG-M08-06, revisto no **B-LEG-M08-06b** — para `driver-term` e `repair-shop-term`, o registro avulso responde **409** `DOCUMENT_VERSION_REQUIRED` (`reason=versioned_document_required`) e orienta a emissão via `POST /impound-processes/:processId/documents/:documentType/issue-and-print`, com `DRIVER_TERM` ou `REPAIR_SHOP_TERM`. Processo fora do alcance recebe **404**. Para `transport-authorization`, a emissão avulsa valida o processo e o estado aplicável, guarda o retrato em `impound_process_documents` e grava o registro de impressão ligado à versão na mesma transação. A reimpressão usa `{ "print_id": "<UUID do registro>" }` e guarda uma nova impressão ligada à versão original. A prévia da reimpressão usa `GET …/transport-authorization?print_id=<UUID do registro>` e exige o mesmo acesso. Registro sem retrato avulso devolve **404** `print_snapshot_not_found`. **201** `{ data: registro }`, com as 11 chaves da listagem. A tela usa o ID devolvido no **201** para ler e imprimir a folha guardada. O retrato mantém o formato do GET, com `party: null`, `personalData: false` e o identificador do logo guardado, quando disponível. `meta.snapshotPrintIds` da lista contém os IDs da página com retrato avulso disponível. Contrato `exit_documents@2026-12-12.b-leg-m08-06b`. |
| GET | `/impound-processes/:processId/exit-documents/prints` | `impound:read` | B-LEG-M08-06 — impressões registradas do processo, ordem estável `printed_at DESC, id DESC`; query `limit` (1–100, padrão 20) e `before` (cursor composto `<printed_at ISO-8601 UTC com até 6 decimais>Z_<id da impressão>`; keyset por `(printed_at, id)` com a precisão inteira do `timestamptz(6)` — impressões no mesmo instante não somem entre páginas, NG-2 da junta do PR #828; cursor inválido → **400** `reason=before`). **200** `{data:[<mesmo formato do 201>], meta:{limit, nextBefore\|null}}` — `nextBefore` é o cursor composto da última linha (ou null na última página). Para vias de saída ligadas a um termo versionado, `term: {documentId, version}` identifica a versão exata pelo seletor da reimpressão. Impressões sem vínculo omitem `term`. Traz só ids e rótulos de tipo/papel (desde o 06b, papel e pessoa `null` nas impressões novas) — não traz nome da pessoa nem nome do usuário que imprimiu (a tela mostra "registrado por você" quando `printedBy` é o ator). Processo inexistente, de outra organização ou fora do pátio/autoridade concedidos ao usuário → o mesmo **404** (B-LEG-M08-06b). Montada ANTES de `/:documentType` para o segmento literal não ser engolido pelo parâmetro. |
| POST | `/auction-events` | `screen:patios.auctions` (só perfil `legacy_*`) + `auction:manage` | **B-LEG-M06-01 (fatia 01a, contrato `auction_events@2026-12-06.b-leg-m06-01a`).** Cria o evento de leilão (certame) da organização: corpo `{client_action_id (UUID), name (1–50), auction_on (AAAA-MM-DD), edict_on (AAAA-MM-DD), branch_id (UUID), classification? (CONSERVED\|SCRAP\|UNRECOVERABLE), legacy_classification_label?}`. 201 cria (status `DRAFT`, `version` 1, 1 linha de trilha); replay da mesma chave pelo mesmo autor → 200 com o MESMO evento. Rótulo legado sem correspondência no mapa aprovado (hoje vazio) fica em espera: `classification: null`, rótulo preservado verbatim e `classification_pending: true`; nunca se presume classe. `tenant_id`, autoria, status e valores do corpo são ignorados. Filial de outra organização → 404 `branch_not_found`; inválido → 422. Falta de filial ou data do edital retorna 422 `branch_id_required` ou `edict_on_invalid`. DTO em allowlist: `{id, branch_id, name, auction_on, edict_on, classification, legacy_classification_label, classification_pending, status, version, published_at, cancelled_at, cancelled_reason, created_at, updated_at}`. Auditoria `auction.event.created` só com `{version}`. |
| GET | `/auction-events` (+ `/:eventId`) | `screen:patios.auctions` (só perfil `legacy_*`) + `impound:read` | Lista paginada no servidor `?page&limit (1–100)&sort (auction_on\|edict_on\|name\|classification\|status\|id)&order (asc\|desc)&search&includeCancelled=true`: `{items:[evento + lot_count], total}`; `lot_count` conta os lotes ativos no alcance do ator. Quem tem alcance por pátio lê os eventos das respectivas filiais e os eventos gerais. A lista e o total usam esse recorte antes de paginar. Busca: id exato, data exata do leilão ou do edital, ou trecho de nome/status/classe; vazios vão ao fim nas duas ordens; desempate por id. Cancelados saem da lista ativa. O detalhe traz `changes:[{id, version, actor_id (só UUID), reason, before, after, created_at}]` com antes/depois só de `{name, auctionOn, edictOn, classification, status}`. Evento fora do alcance, de outra organização ou inexistente: 404 `event_not_found` idêntico. |
| GET | `/auction-events` (filtros novos) | `screen:patios.auctions` (só perfil `legacy_*`) + `impound:read` | **B-LEG-M06-01c0 (contrato `auction_events@2026-12-11.b-leg-m06-01c0`).** A lista ganha `?situation` (`draft`,`published`,`passed`,`cancelled`; 422 `situation_invalid`), `window=next_30` (422 `window_invalid`; `auction_on` de hoje a hoje+30 inclusive), `classification` (`CONSERVED`,`SCRAP`,`UNRECOVERABLE`,`none`; 422 `classification_invalid`), `branch_id` (UUID; 400 `invalid_uuid`), `auction_on_from`,`auction_on_to`,`on_date` (AAAA-MM-DD; 422 `auction_on_from_invalid`/`auction_on_to_invalid`/`on_date_invalid`; `on_date` casa `auction_on` OU `edict_on`). "Hoje" = `deriveBusinessDate(now)` (fuso de São Paulo); PUBLICADO com `auction_on` passada vai a `passed`, nunca a `published`. O DTO ganha `branch_name` quando o evento tem filial, na lista e no detalhe. |
| GET | `/auction-events/summary` | `screen:patios.auctions` (só perfil `legacy_*`) + `impound:read` | **B-LEG-M06-01c0 (contrato `auction_events@2026-12-11.b-leg-m06-01c0`).** Montada ANTES de `/auction-events/:eventId`. `month` opcional AAAA-MM (default mês de hoje; 422 `month_invalid`). Resposta `{today, active, cancelled, draft, published, passed, next_30, next_7, no_classification, lots_upcoming, last_upcoming_month, created_last_30, published_last_7, by_month:[{month,events,lots}] (6 meses), by_classification:[{classification,events}] (sempre 4), branches:[{id,name,events}], calendar:{month,days:[{date,auctions,edicts}]}, next_event:{id,name,auction_on,edict_on,published_at,status,classification,lot_count,restriction_alert_count}|null}`. Cada contador é, por construção, o `total` da lista com o mesmo filtro; contagens sobre não cancelados, exceto `cancelled`. `lots_upcoming` = soma de lotes `PLANNED` de leilões com `auction_on >= hoje`. Eventos, totais de lotes e alertas seguem o mesmo alcance das listas. |
| GET | `/auction-events/:eventId/lots` (itens) | `screen:patios.auctions` (só perfil `legacy_*`) + `impound:read` | **B-LEG-M06-01c0 (contrato `auction_events@2026-12-11.b-leg-m06-01c0`).** Cada item ganha `process:{plate,vehicle_label,vehicle_type_name,entered_at,restriction_alerts:[{type,label}],status,frozen_at}|null` e `process_restricted`. `status` é o status FSM do processo (LOTTED/AUCTIONED/AUCTION_CLOSED/… — o "arrematado" é `AUCTIONED`/`AUCTION_CLOSED`); `frozen_at` (ISO ou `null`) é o instante em que as diárias pararam de correr no arremate (B-LEG-M06-04). Lotes fora do alcance são excluídos da consulta, da página e do total. `label` vem de `LEGAL_RESTRICTION_TYPE_LABELS`. Allowlist: nunca `tenant_id`, número de processo judicial, documento, nome de pessoa ou valor de avaliação. |
| POST | `/auction-events/:eventId/publish` | `screen:patios.auctions` (só perfil `legacy_*`) + `auction:manage` | **B-LEG-M06-01c0 (contrato `auction_events@2026-12-11.b-leg-m06-01c0`).** Corpo `{expectedVersion, edict_on}` (422 `expected_version_invalid`/`edict_on_invalid` antes de tudo). Sob trava `FOR UPDATE` do evento, nesta ordem: 404 `event_not_found`; 409 `event_cancelled`; 409 `already_published`; 409 `version_conflict`; 422 `publish_requires_classification`; 422 `publish_requires_lots`. Sucesso 200 `{status:PUBLISHED, edict_on, published_at=agora, version+1, updated_by, …}` com 1 linha de trilha (`reason` null) e auditoria `auction.event.published` só com `{version}`, registrada em melhor esforço após a transação (pode ser suprimida sem impedir a publicação). Não toca processo, edital de processo, FSM nem dinheiro. |
| GET | `/impound-processes` (fila nova) | `impound:read` | **B-LEG-M06-01c0.** `queue=auction` (os 6 estados do funil na ordem do rito); `without_auction_lot=true` (só processo sem lote `PLANNED`). Com `includeListColumns`, a linha ganha `vehicleTypeName` e `activeAuctionEvent:{id,name}|null` (o leilão do lote `PLANNED`), uma consulta por página, sem N+1. Recorte do ator inalterado. |
| GET | `/impound-processes/auction-funnel` | `impound:read` | **B-LEG-M06-01c0.** Montada ANTES de `/impound-processes/:processId`. Resposta `{stages:[{status,count}] (6 na ordem do rito), total, eligible_without_lot:{total, by_vehicle_type:[{vehicle_type_id,name,count}]}}` no MESMO recorte de `GET /impound-processes`. |
| POST/PATCH | `/parties` / `/parties/:partyId` | `parties:create` / `parties:update` | Aceita `client_action_id` opcional no JSON (1–128 letras ASCII, dígitos, hífen ou sublinhado). Mesma organização, autor, chave, operação, alvo e conteúdo devolvem o resultado original (201/200). Reuso da chave com operação, alvo ou conteúdo diferente responde 409 `client_action_collision`. Escrita, recibo e eventual abertura de dados pessoais são confirmados juntos. A resposta em claro exige `parties:read_personal` na tentativa original e no reenvio. |
| POST | `/impound-processes/:processId/parties` | `impound:update` | Aceita a mesma chave opcional e o mesmo contrato de reenvio (201). A rota reconfere o alcance do processo antes do recibo. Pessoa nova, papel, recibo e eventual trilha são confirmados numa transação. |
| POST | `/parties/registry/search` | `parties:read` | **B-LEG-M08-03b-b0.** Busca segura por nome ou documento somente no JSON `{search,page?,page_size?}`; `search.trim()` tem 3–120 caracteres, página padrão 1, tamanho padrão 25 e máximo 100. A organização vem exclusivamente dos claims; campos externos de organização/pátio são recusados com 400. Resposta paginada `{rows,total,page,pageSize}`, ordenada por `display_name,id`, sempre mascarada inclusive para quem possui `parties:read_personal`. Termo nunca vai para URL, auditoria ou log. |
| PATCH | `/auction-events/:eventId` | `screen:patios.auctions` (só perfil `legacy_*`) + `auction:manage` | Corrige nome, datas, filial e classe com `expectedVersion`; versão velha ou evento cancelado → 409 `version_conflict` (a versão vai no predicado do UPDATE: corrida = uma 200 e uma 409). Depois de publicado exige `reason` (422 `reason_required`) e grava a emenda na trilha append-only. Auditoria `auction.event.updated` só com `{version}`. |
| POST | `/auction-events/:eventId/cancel` | `screen:patios.auctions` (só perfil `legacy_*`) + `auction:manage` | Cancelamento motivado `{expectedVersion, reason}`: sob trava do evento e dos processos dos lotes, venda efetiva (SOLD sem inadimplência) → 409 `effective_sale` sem nenhuma escrita; senão status `CANCELLED`, lotes `CANCELLED` (histórico preservado) e trilha, na mesma transação. Auditoria `auction.event.cancelled` (warning) só com `{version}`. |
<!-- B-LEILAO-ENVIO-E-RETORNO · CA-5 e CA-6 -->
| Regra | Retorno manual de lotes enviados | Escopo aprovado para a tela | CA-5 e CA-6 são atendidos **exclusivamente pela tela** "Retorno do leilão" (`/patios/leiloes?retorno=<leilão>`), sem API de parceiro, colagem, planilha, PDF ou arquivo assinado. **O envio externo nasce desligado** (`providerAvailable: false`; `/send` e `/resend` devolvem **503** `lot_mail_provider_unavailable`): enquanto não houver envio aceito, a lista fica vazia. Uma pessoa lança e **outra** confere **antes** da gravação. Venda a partir de R$ 100,00 inclusive, sem limite superior nem alerta de valor alto. Sobrenome e grupo central do CPF saem mascarados na tela, na resposta e na trilha. |
| GET | `/auction-events/:eventId/return` | tela Leilões **e** `impound:read` | **B-LEG-M06-07 (contrato `auction_return@2026-12-30.b-leg-m06-07`).** Só os lotes ENVIADOS do leilão, no alcance de filial e pátio de quem lê. Consulta: `situation` (`awaiting`, `to_review`, `sold`, `out`), `page`, `limit` (até 100, padrão 25). Resposta: `event` `{id, name, auction_on, status}`, `items`, `total`, `page`, `limit`, `counts` por situação, `held` (o dia do leilão chegou), `can_launch`, `can_review`. Sem permissão de ver valores, `sale_amount` sai nulo. **404** `event_not_found` (inexistente, de outra organização ou fora do alcance); **422** `situation_invalid`, `page_invalid`. |
| POST | `/auction-events/:eventId/return/entries` | tela Leilões, `auction:record_return` **e** `impound:transition` | Lança o valor de um lote; nenhuma venda é gravada. Corpo fechado: `client_action_id`, `item_id`, `sale_amount` (texto, `"1500.00"`) e, os três juntos ou nenhum, `winner_name`, `winner_document_type` (`CPF`, `CNPJ`, `OUTRO`) e `winner_document_number`. Mesma chave com os mesmos dados repete a resposta sem gravar de novo; com outros dados, **409** `idempotency_conflict`. **400** `invalid_return_body`; **422** `invalid_sale_amount`, `winner_incomplete`, `winner_document_type_invalid`, `winner_document_invalid`; **409** `sale_below_min_bid`, `auction_not_held`, `event_cancelled`, `return_entry_pending`, `return_item_sold`, `return_item_unavailable`; **404** `return_item_not_found`. |
| POST | `/auction-events/:eventId/return/entries/:entryId/confirm` | as mesmas do lançamento, mais ver valores | Outra pessoa confere, corpo vazio. **Exceção (30/12):** quem lançou confere sozinho, com `sole_reason` (obrigatório, até 500 letras; **422** `sole_reason_required`), somente quando nenhuma outra pessoa ativa da organização tem `auction:record_return` e `impound:transition` e alcança o pátio; a condição é reconferida na transação da venda e, havendo outra, **403** `self_review_forbidden`. A lista marca o lançamento com `can_confirm_alone`. Trilha `auction.return.confirmed_alone`. A venda, o encerramento das diárias na data do leilão e a baixa do lançamento entram na **mesma transação**; a autoria da venda é de quem lançou. Repetição da mesma pessoa responde igual, sem segunda venda. **403** `self_review_forbidden`, `return_review_requires_money`; **409** `return_entry_already_decided`, `auction_round_already_sold`; **404** `return_entry_not_found`. |
| POST | `/auction-events/:eventId/return/entries/:entryId/send-back` | as mesmas do lançamento | Devolve com `reason` (obrigatório, até 500 letras) e o lote volta a esperar o valor. Quem lançou pode retirar o próprio lançamento; os demais precisam ver valores (**403** `return_review_requires_money`). **422** `reason_invalid`; **409** `return_entry_already_decided`; **404** `return_entry_not_found`. |
| GET | `/auction-events/:eventId/lots/:lotId/sent-outside` | tela Leilões, `impound:read` | Situação do envio por fora: `sent_on`, `reason`, `marked_by_name`, `sent_by_system`, `can_mark`. **404** `lot_not_found`. |
| POST | `/auction-events/:eventId/lots/:lotId/sent-outside` | tela Leilões, `auction:send_lot` | Marca o lote como entregue ao leiloeiro fora do sistema, com `sent_on` (AAAA-MM-DD, não futura) e `reason` (obrigatório, até 500 letras). **Nada é enviado.** Na mesma transação o veículo passa ao leiloeiro (diárias lançadas, lote apto ao retorno), e o lote aparece no retorno com o próprio identificador em `item_id`. Repetição igual responde **200** `repeated: true`; diferente, **409** `lot_already_marked_sent`. **409** `lot_already_sent`, `lot_withdrawn`, `event_cancelled`, `lot_not_ready_to_send`; **422** `sent_on_invalid`, `sent_on_future`, `reason_invalid`. Trilha `auction.lot.marked_sent_outside`. |
| POST/GET | `/auction-events/:eventId/lot-dispatches` | escrita: `screen:patios.auctions` + `auction:send_lot`; leitura: tela + `impound:read` | **B-GRV-LEILAO-ENVIO-SEGURO.** POST congela destinatário e lotes, responde **201** `{id}` e mantém um único lote vigente por organização e leilão. Se o lote vigente do mesmo leiloeiro está `SENT` ou `CONFIRMED` e contém veículo retirado, o POST o marca `SUPERSEDED`, revoga seus links válidos e prepara outro com os veículos restantes na mesma transação. O ZIP, os envios e a confirmação do anterior ficam no histórico. Lote vigente em dia, em `SENDING` ou de outro leiloeiro → **409** `lot_dispatch_already_exists`. Leiloeiro inativo → **422** `auctioneer_inactive`. O job prepara ZIP permanente e só marca `READY` após `put` + `head`. GET lista somente o recorte da organização/pátio. Sem leitor de escopo → **503** `scope_reader_unavailable`, objeto alheio → **404** uniforme. **L8b.** Cada item de GET inclui `lotsWithoutPhotos`, com os números dos lotes sem foto na ordem do pacote e zeros à esquerda preservados. `[]` significa que todos têm foto. `null` indica que o pacote ainda não tem esse registro. Quando disponível, `vehiclesWithoutPhotos` traz os mesmos lotes na ordem do pacote, com `{lotNumber, plate, model}` congelados na montagem. Placa e modelo podem ser nulos. Pacotes anteriores sem esse inventário continuam identificados pelos números em `lotsWithoutPhotos`. A linha do tempo usa `createdAt`, o `completedAt` da última tentativa `SENT`, `downloadedAt` e `confirmedAt`. `SUPERSEDED` é histórico. |
| POST | `/auction-events/:eventId/lot-dispatches/:dispatchId/send` e `/resend` | `screen:patios.auctions` + `auction:send_lot` | **B-GRV-LEILAO-ENVIO-SEGURO.** Responde **202** `{attempt_id, status: "queued"}`. Remetente, assunto e cópias são calculados no servidor. Cria tentativa, dois hashes de token e outbox numa transação. `SENT` só após aceite SMTP final. Falha definitiva antes da chamada ao provedor, após esgotar as tentativas → `FAILED`, links revogados e ZIP preservado. Se a chamada ao provedor terminar sem aceite confirmado, inclusive por falha, tempo esgotado ou recibo ausente, o envio exige conferência (`lot_send_requires_review`): a tentativa fica `PENDING`, o despacho fica `SENDING` e os links ficam válidos até seu vencimento ou revogação. A fila encerra o envio sem repetir a chamada. Enviar fora de `READY` → **409** `lot_dispatch_not_ready`. Reenviar fora de `SENT`, `CONFIRMED` ou `FAILED` → **409** `lot_dispatch_not_sent`. Pacote com veículo retirado → **409** `lot_dispatch_package_outdated` no reenvio. O reenvio revoga links anteriores e cria nova janela de **7 dias**. Provedor indisponível → **503** `lot_mail_provider_unavailable` sem escrita. |
| GET/POST | `/portal/v1/auctioneer/links/:envelope` (`POST .../download`, `POST .../confirm`) | posse do envelope JWE, sem sessão ERP | **B-GRV-LEILAO-ENVIO-SEGURO / B-LEG-M06-07.** GET abre a página e não registra download nem confirmação. As duas ações exigem POST. Envelope `dir`+`A256GCM`, audiência própria e validade de **7 dias**. O banco guarda somente SHA-256 do nonce. Inválido, expirado, adulterado ou revogado recebe **404** `link_unavailable`. Os três métodos compartilham um limite de 30 requisições por IP por instância, com reposição de 30 em 5 minutos. Excedeu a cota, recebe **429** `rate_limited` com `Retry-After`, antes da busca do lote. A confirmação é idempotente e congela data, hora e prefixo IPv4 `/24` ou IPv6 `/56`. Respostas usam `no-store`, `no-referrer` e `nosniff`. Os logs omitem o envelope. |
| GET/POST | `/portal/v1/auctioneer/acesso` (`POST /`, `POST /pacote`, `POST /confirmar`) | chave própria do leiloeiro, sem sessão ERP | **B-LEG-M06-07 (portal).** Nasce desligado (`AUCTIONEER_PORTAL_ENABLED=false`): toda porta responde **404** como rota inexistente. Páginas HTML sem cookie e sem script. `GET /` mostra a entrada; `POST /` recebe `chave` e devolve a lista com uma sessão JWE de **30 minutos** (audiência própria) em campo do formulário; `/pacote` e `/confirmar` recebem `sessao` e `envio`. A chave é relida no banco a cada ação: cancelada, vencida ou de leiloeiro inativo encerra a sessão na hora. Só aparecem os lotes `SENT` ou `CONFIRMED` do leiloeiro da chave, com pacote pronto e leilão não cancelado (até 100); lote de outro leiloeiro ou organização é indistinguível de inexistente. A lista traz leilão, data, número do lote, placa, modelo e retirada, nunca dado de proprietário. Chave inexistente, errada, vencida ou cancelada recebe a mesma resposta. Limites por IP e por instância: **10** entradas a cada 15 minutos e **30** usos a cada 5 minutos → **429** com `Retry-After`. Entrada, download e confirmação ficam na trilha, com a origem em hash. A confirmação é idempotente. **O retorno não entra por aqui:** segue pela tela, com conferência de outra pessoa. |
| GET/POST | `/letter-cadastros/auctioneers/:id/portal-access` e `POST .../portal-access/revoke` | `authority_credentials:manage`, papel `tenant_admin` e alcance da organização inteira | **B-LEG-M06-07 (portal).** GET devolve `enabled`, `entryUrl`, `auctioneer`, `key` (`status` `ACTIVE` ou `EXPIRED`, datas) e os 20 últimos `accesses`, nunca a chave nem o hash. POST aceita só `valid_days` (30, 90 ou 180) e mostra a chave **uma única vez** (`no-store`); a anterior é cancelada na mesma transação. `revoke` exige `reason`. **409** `auctioneer_portal_disabled`, `auctioneer_inactive` ou `auctioneer_portal_key_absent`; **404** `auctioneer_not_found`. Trilhas `auctioneer_portal_key.issued` e `auctioneer_portal_key.revoked`, sem a chave. |
| GET/POST | `/auction-events/:eventId/lots` | leitura: tela (só perfil `legacy_*`) + `impound:read`; vínculo: tela (só perfil `legacy_*`) + `auction:manage` | Vincula processo de custódia ao evento com `{process_id, classification, legacy_classification_label?}` ou `{process_ids, classification, legacy_classification_label?}`. Na massa, a classe informada vale para os novos lotes da seleção. A classe canônica é obrigatória para novos lotes. Sem ela, a resposta 422 traz `classification_required` nos motivos por novo processo, e o pedido inteiro deixa de gravar. O servidor atribui o próximo número sequencial do evento sob a trava do evento, com pelo menos três dígitos. 201 cria, 200 se todos os vínculos ativos solicitados já existem; processo com lote ativo em outro evento → 409 `process_already_lotted` (índice único parcial `auction_lots_one_active_process_key`); evento cancelado → 409 `event_cancelled`; evento fora do alcance → 404 `event_not_found`. O ator de pátio pode montar lotes no evento da filial do pátio ou no geral, com a permissão da rota. Avulso e lista `process_ids` conferem o alcance de cada processo na mesma transação da montagem, com os processos travados. Para alcance parcial, um processo fora do recorte, inexistente, sem pátio ou transferido durante a montagem devolve 404 `process_not_found` para o pedido inteiro. A montagem não muda a FSM do processo. O saldo segue o contrato B-LEG-M06-02 e a permissão `charging:project` para projeção. Na retirada (`POST /auction-events/:eventId/lots/:lotId/withdraw`), lote fora do alcance e lote inexistente devolvem o mesmo 404 `lot_not_found`. Auditoria `auction.event.lot_added` só com `{eventId}`. |
| POST/GET | `/auction-events/:eventId/lot-dispatches` | envio: `screen:patios.auctions` (só perfil `legacy_*`) + `auction:send_lot`; leitura: tela (só perfil `legacy_*`) + `impound:read` | **B-PERM-LEILAO-ENVIO-ADMIN.** `auction:send_lot` vale por papel para `tenant_admin`, `manager`, `legacy_unit_manager`, `legacy_unit_authority_manager` e `legacy_yard_supervisor`; ator com papel de plataforma só a obtém pelo papel da organização (concessão individual e linha do próprio papel de plataforma não contam); os demais papéis só por concessão individual; a negação individual vence. Sem a chave → 403 `permission_required`; evento de outra organização ou fora do recorte → 404 `event_not_found`. |
| GET/POST | `/auction-events/:eventId/lot-dispatches`, `/:dispatchId/send` e `/:dispatchId/resend` | mesmas guardas de leitura e envio acima | **B-LEG-M06-07 (envio).** A preparação aceita apenas `{auctioneer_id}`. Enviar e reenviar aceitam `{}` ou corpo ausente. Campos adicionais recebem 400 `invalid_lot_dispatch_body` antes de qualquer tentativa. Cada item do histórico traz `downloadedAt`, `confirmedAt` e `attempts`. Os lotes sem foto vêm em `lotsWithoutPhotos` e `vehiclesWithoutPhotos` (linha acima). |
| POST | `/impound-processes/:id/auction/edicts` (`event_id`, `classification`) | como o registro do edital | **B-LEG-M06-01:** o edital aceita `event_id` opcional (FK composta da organização) e `classification` canônica opcional no backend (`CONSERVED`, `SCRAP` ou `UNRECOVERABLE`); o modal web sempre envia a classificação explicitamente. Valor inválido → 422 `classification_invalid`. Edital publicado com `event_id` marca o evento `PUBLISHED` na MESMA transação (+1 versão e trilha); evento cancelado → 409 `event_cancelled`; de outra organização → 404 `event_not_found`. Edital sem evento segue como antes. |
| POST | `/impound-processes/:id/auction/close` | `auction:record_result` **e** `impound:transition` | **B-GRV-LEILAO-SEGREGACAO (contrato `auction_segregation@2026-12-22.b-grv-leilao-segregacao`).** Quem registrou o arremate vigente não confirma o pagamento: 403 `self_confirmation_forbidden`, exceto gestor ativo do grupo autenticado por JWT com `same_person_reason` (ou `samePersonReason`) válido; sem motivo válido a exceção responde 422 `same_person_reason_required`. O motivo exige ao menos três letras e até 500 caracteres; fica no registro imutável, nunca na resposta, no aviso, na auditoria ou na cadeia. Cada ato excepcional gera registro, auditoria e aviso aos administradores ativos da organização, exceto o ator, na mesma transação. Arremate sem autor registrado, ou pedido sem usuário: 409 `sale_author_unknown`. O autor vem do registro (arremate importado: quem importou); nenhum campo do pedido, nem a rodada, muda com quem se compara. A recusa não grava nada; a conferência que vale é a feita com o processo travado. `/auction/default` continua livre. |
| GET | `/impound-processes/:id/auction` (`data.closeBlockedReason`) | `impound:read` | **B-GRV-LEILAO-SEGREGACAO.** `"self_confirmation_forbidden"` quando o processo está arrematado e quem lê registrou o arremate vigente; `null` nos demais casos e nas respostas das ações. São os únicos dois valores: o campo não leva nome, dado pessoal nem identificador de quem registrou. É aviso para a tela; a recusa é do `/close`. `data.samePersonExceptionAvailable` é `true` apenas para o autor do arremate vigente com JWT e marca ativa de gestor do grupo, com o processo em `AUCTIONED` ou `AUCTION_CLOSED`; nos demais casos é `false`. |
| POST | `/auction-events/:eventId/results` e `/result-import` (linhas) | `screen:patios.auctions` + `auction:record_result` + `impound:transition` | **B-GRV-LEILAO-SEGREGACAO.** Só vale para processo em lote ativo (planejado e não retirado) DAQUELE evento, para venda, deserto e falta de pagamento. Erros da linha: `LOT_NOT_IN_EVENT` (sem lote ativo no evento; resposta idêntica para processo de outra organização e inexistente), `LOT_PROCESS_MISMATCH` (lote e processo não casam) e `LOT_NOT_FOUND` (linha só com lote, e ele não existe no evento). A linha recusada não grava nada; as demais seguem. Na venda, o lote é relido com o processo travado. A venda pela tela do processo (`/impound-processes/:id/auction/sale`) não exige lote. |
| GET | `/auction-events/:eventId/result-differences` | `screen:patios.auctions` + `impound:read` | **B-LEILAO-ENVIO-E-RETORNO V2 (contrato `auction_result_difference@2026-12-28.b-leilao-envio-e-retorno-v2`).** Lista as diferenças PENDENTES do evento, só as dos pátios da pessoa (alcance por `resolveActorAccessScope`/`canAccessScopedResource` com o pátio do veículo). Cada linha: `id`, `event_id`, `process_id`, `round_number`, `saved`/`proposed` (resultado e valor; arrematante e nota nunca — só os nomes de campo em `changed`), `changed`, `status`, `proposed_at`, `plate`, `vehicle`, `is_mine`. O valor sai `null` para quem não vê os valores do leilão (`canReadNonDebtMoney`). `can_correct` diz se a pessoa pode pedir e decidir. Evento fora do alcance: 404 igual ao inexistente. |
| POST | `/auction-events/:eventId/result-differences` | `screen:patios.auctions` + `auction:record_result` + `impound:transition` + ver os valores do leilão | **B-LEILAO-ENVIO-E-RETORNO V2.** A correção pedida na tela. Corpo fechado: `{process_id, outcome: "SOLD"\|"DESERTED", sold_amount}` (valor só na venda, com duas casas). Vale para a venda da rodada vinculada ao leilão. Só cria a diferença pendente da venda em pé; nada muda na venda até outra pessoa confirmar. 201 com `{id, repeated:false}`; o mesmo pedido da mesma pessoa repete 200. **409** `result_difference_pending` (já há outra), `vehicle_moved_on` (pagamento confirmado ou veículo entregue), `sale_below_min_bid` (piso de R$ 100,00 e, na venda interna, a reserva, sem dizer o valor dela); **422** `result_unchanged`, `invalid_sale_amount`, `outcome_invalid`; **403** `return_review_requires_money`; **404** fora do alcance. |
| POST | `/auction-events/:eventId/result-differences/decide` | `screen:patios.auctions` + `auction:record_result` + `impound:transition` | **B-LEILAO-ENVIO-E-RETORNO V2.** Exige também ver os valores do leilão (**403** `return_review_requires_money`). Confirmar repete o piso da venda (**409** `sale_below_min_bid`); recusar continua possível. Corpo: `{difference_ids: [uuid…], decision: "confirm"\|"reject", reason}` (motivo obrigatório, 1–500). Decide o CONJUNTO num ato só, com os processos travados em ordem de identificador: falhou uma, nenhuma muda (409 `result_difference_stale`, `vehicle_moved_on`, `result_difference_settled`, `result_difference_not_pending`). Quem propôs não decide: **409** `self_confirmation_forbidden` (exceção E2.5: gestor do grupo — organização inteira + permissão — COM motivo, gravado em `same_person_reason`; sem motivo, 422 `same_person_reason_required`). Diferença fora do alcance: **404** igual ao inexistente, o conjunto inteiro. Confirmada: a linha da venda é atualizada (liquidação, documento, saldo e telas leem dela), o valor antigo fica na tabela e na cadeia (`AUCTION_RESULT_CORRECTED`); vendido→sem lance desfaz a venda, solta o veículo (LOTTED, descongelado) e as diárias são relançadas uma vez; sem lance→vendido só com o veículo ainda no pátio, sem quitação/liberação aberta e fora de outro lote (senão 409 `vehicle_moved_on`). Com diferença pendente, `POST /impound-processes/:id/auction/close` devolve **409** `result_difference_pending`. Dinheiro já acertado (liquidação): a correção não se aplica, a diferença fica pendente e visível para o acerto (L17). Depois de correção confirmada, reenviar o arquivo antigo MOSTRA a diferença (linha `RESULT_DIFFERS`, arquivo `PARTIAL`, pendência criada) — nunca responde "completo" (CA-E19). Resposta: `{decided, status}`. |
| POST | `/impound-processes/:id/auction/sale`, `/auction-events/:eventId/results` e `/result-import` (resultado reenviado) | as mesmas de cada rota; nenhuma permissão muda | **B-LEILAO-ENVIO-E-RETORNO V1 (contrato `auction_result_resend@2026-12-22.b-leilao-envio-e-retorno-v1`).** Só é repetição o reenvio com o mesmo resultado, valor (em centavos), arrematante e nota, e com a venda ainda de pé. Qualquer diferença, campo em branco ou venda já marcada como não paga é recusada sem gravar nada. Venda: **409** `auction_result_differs`, com `error.changed`. Lista e importação: a linha volta com `code: RESULT_DIFFERS` e `changed`; na importação ela é `REJECTED` e o arquivo sai `PARTIAL`. `changed` lista só nomes de campo: `outcome`, `sold_amount`, `winner_ref`, `sale_note_reference`. A mensagem traz os dois valores e os dois resultados; de arrematante e nota, só o nome do campo, também no recibo e na auditoria (`auction.result_differs`; `differs_count` na lista e na importação). O mesmo arquivo enviado de novo é conferido com o que vale hoje: linha cuja venda não está mais de pé volta `RESULT_DIFFERS`, e o recibo guardado não muda. Na lista, repetição sai com `created: false`. A venda aceita `auction_on` (AAAA-MM-DD), ou usa a data do evento vinculado. Quando as datas diferem, `accept_auction_date: true` confirma a informada. A data é gravada na venda e encerra a cobrança no fim do dia, no fuso do pátio. Na mesma transação, o ERP lança as diárias faltantes, estorna as posteriores e grava o saldo. A venda devolve **422** `auction_date_required`, `auction_date_invalid` ou `auction_date_differs`; lista e arquivo devolvem o código da linha em maiúsculas. Diária posterior paga ou com nota fiscal que impede o estorno devolve **409** `auction_daily_reversal_blocked` e preserva as cobranças. |
| POST | `/impound-processes/:processId/auction/sale` | `auction:record_result` + `impound:transition` | **B-LEG-M06-04.** A resposta de sucesso inclui `data.frozen_at` em ISO 8601, com o corte de diárias gravado no arremate. O registro inicial responde 201; uma repetição válida responde 200 com o mesmo corte e `data.created: false`. A confirmação de pagamento reutiliza o corte gravado. |
| — | Rotas de leilão e de liquidação do processo; receita do leilão no resumo do painel de pátios | as mesmas de cada rota; nenhuma permissão muda | **B-GRV-LEILAO-VALOR-SEM-PERMISSAO.** Os valores do leilão (arremate, dívida congelada, custos, saldos, receita) só vão no corpo para quem pode ver dinheiro (`canReadNonDebtMoney`). Para os demais a chave **não existe** (nem zero, nem nulo) e o aviso de resultado diferente não diz os valores; quem executa a ação continua executando. O resultado em lote segue a allowlist do processo: sem organização, arrematante mascarado, avaliação só com a permissão dela. |
| POST | `/impound-processes/:processId/external-owner-lookup` | `parties:external_lookup` | B-LEG-M08-10 — consulta externa PAGA de proprietário pela placa do processo de custódia. Autorização de OBJETO além da permissão: o processo é reduzido ao `UserAccessScope` persistido do ator — fora do escopo → **403** `EXTERNAL_LOOKUP_SCOPE_FORBIDDEN`/`scope_forbidden` (RBAC_MATRIX.md:93), sem consumir cota nem chamar o provedor; processo de outra organização → **404**; `processId` não-UUID → **422**; processo sem placa válida → **422** `plate_required`. Cota diária por organização E usuário no dia de negócio `America/Sao_Paulo` (t1-08): sem teto configurado → **403** `daily_limit_not_configured` (fail-closed, exigido `PUT /parties/external-lookups/limits/:userId`); teto atingido → **429** `daily_limit_reached`. Falha do provedor → **503** `provider_unavailable`: a chamada fica registrada `FAILED` (append-only) e a reserva de cota é devolvida na mesma transação, de forma idempotente, no dia congelado da reserva (t1-10). Sucesso → **201** `{id, status: FOUND\|NOT_FOUND, source, occurredAt, partyId, partyCreated, contactsAdded, application, ownerSuggestion, remainingToday}` — allowlist estrita: nunca expõe `result_opaque`, custo, moeda, segredo ou `tenant_id`. B-LEG-M08-10C: `application` só vem em `FOUND` (`OWNER_CREATED`, `OWNER_LINKED`, `CONTACTS_MERGED`, `SUGGESTION_MISMATCH`, `SUGGESTION_UNCONFIRMED` ou `NOT_APPLIED`). Registro "não aplicado": `FOUND` sem nome válido depois da normalização → **201** com `application: NOT_APPLIED` e `partyId: null`. Sem pessoa existente para vincular, o cadastro novo exige documento válido e telefone ou e-mail. Se esses dados faltarem, registra a consulta como `NOT_APPLIED` sem criar pessoa ou vínculo. Se a gravação do resultado falhar, a chamada fica registrada `NOT_APPLIED` com a cota gasta (sem `FAILED`) e o erro original sobe. Nada muda em pessoa, contato ou papel. t1-14: havendo proprietário vinculado, o contato externo só é mesclado quando a identidade está confirmada (documento normalizado + tipo + país quando aplicável); divergente/indeterminado não altera pessoa, contatos ou papel e devolve `ownerSuggestion` mascarada `{partyId, reason: IDENTITY_MISMATCH\|IDENTITY_UNCONFIRMED, externalDocumentType, externalDocumentMasked, externalDisplayNameMasked}` — dado completo só via `parties:read_personal` com trilha. O adaptador compartilhado do B-LEG-M01-13 exige a flag ligada e configuração completa. Se indisponível antes da consulta, responde **503** `provider_unavailable`, sem reservar cota, gravar chamada ou acessar o provedor. Contrato preso por `tests/parties/external-lookup-contract.test.ts`. |
| POST | `/impound-processes/:processId/external-owner-lookup` (409) | `parties:external_lookup` | B-LEG-M08-10C — **409** `EXTERNAL_LOOKUP_RESERVATION_SETTLED`/`reservation_already_settled`: a reserva de cota da busca já foi liquidada (`CONSUMED` ou `RELEASED`) por outra escrita; nada é gravado (nem chamada, nem pessoa, nem contato, nem papel, nem cota). Aditivo: hoje não é alcançável pelo serviço, porque cada reserva pertence a uma só requisição. O corpo leva só `code`, `reason` e `message`. |
| GET | `/impound-processes/:processId/external-owner-lookups` | `parties:external_lookup` | B-LEG-M08-10C-L2 — histórico paginado de consultas externas do processo, mesma permissão da ação: `parties:external_lookup`. Autorização de OBJETO antes de ler: processo de outra organização → **404**; fora do escopo de pátio/autoridade do ator → **403** `EXTERNAL_LOOKUP_SCOPE_FORBIDDEN`/`scope_forbidden`; `processId` não-UUID → **422**. Paginação: `limit` (default 20, máx 100) e `cursor` opcional. Resposta: `{items:[{id, occurredAt, status, source, failureReason, application, contactsAdded, partyId, performedBy:{userId,name}}], nextCursor}` — allowlist estrita: nunca expõe custo, moeda, `result_opaque` nem dado de proprietário. |
| POST | `/impound-processes/:processId/external-vehicle-lookup` | `parties:external_lookup` | B-LEG-M01-13a1 — consulta manual e paga de veículo pela placa. Exige `client_action_id` UUID; 422 `invalid_processId`/`invalid_client_action_id`/`plate_required`; 404 `not_found`; 403 `scope_forbidden`/`daily_limit_not_configured`; 409 `process_not_confirmed`/`duplicate_client_action_id`; 429 `daily_limit_reached`; 503 `provider_unavailable`. Sucesso 201 `{id,lookupKind,status,source,occurredAt,vehicleApplication,filledFields,vehicle,restrictions,observedAt,remainingToday}`. Só preenche campos vazios da ficha; custo e resultado bruto não saem. B-LEG-M01-13r — cada restrição encontrada vira restrição legal de origem `EXTERNAL_LOOKUP` no processo, uma ativa por tipo, com motivo fixo e sem o texto do provedor; comunicação de venda não é restrição. Consulta seguinte que não traga a restrição não a encerra. |
| GET | `/impound-processes/:processId/external-vehicle-lookups` | `impound:read` | B-LEG-M01-13a1 — histórico paginado por `limit` (20 padrão, 100 máximo) e `cursor`; 422 `invalid_processId`/`invalid_limit`/`invalid_cursor`, 404 `not_found`, 403 `scope_forbidden`. Resposta 200 `{items:[{id,occurredAt,status,source,failureReason,vehicleApplication,filledFields,vehicle,restrictions,observedAt,performedBy:{userId,name}}],nextCursor}`; só chamadas `VEHICLE`, sem custo, moeda, credencial ou dado de pessoa. |
| PUT | `/parties/external-lookups/limits/:userId` | `tenant_settings:update` | B-LEG-M08-10 — define (`{"daily_limit": 1..10000}`) ou remove (`{"daily_limit": null}`) o teto diário de consulta externa do usuário da organização; sem teto a consulta falha fechada. `userId` não-UUID → **422**; valor inválido → **422** `invalid_daily_limit`; alvo invisível ou inexistente → **404** `USER_NOT_FOUND/not_found`; alvo visível fora do alcance de gestão → **403** `target_not_manageable`. Resposta `{userId, dailyLimit}`. |
| GET | `/parties/external-lookups/me` | `parties:external_lookup` | B-LEG-M08-10C — estado do próprio ator, sem reservar nem chamar o provedor: `{availability, dailyLimit, usedToday, unsettledToday, remainingToday, businessDate, resetsAt}`. `unsettledToday` conta reservas `RESERVED` do dia de negócio de São Paulo, inclusive consulta em andamento. |
| GET | `/parties/external-lookups/limits` | `tenant_settings:update` | B-LEG-M08-10C — lista paginada dos usuários com teto que o ator alcança: `{businessDate, resetsAt, items:[{userId,name,dailyLimit,usedToday,unsettledToday,remainingToday,updatedAt}],nextCursor}`. `unsettledToday` tem a mesma definição da leitura do próprio ator. |

GET /parties/external-lookups/limits: itens e cursor do conjunto alcançável. PUT /parties/external-lookups/limits/:userId: alvo invisível recebe 404 USER_NOT_FOUND/not_found, igual à ausência; alvo visível sem gestão recebe 403 target_not_manageable, sem escrita. Os formatos de sucesso são os existentes.

**RECF05B — aptos e lotes no alcance do ator.**

- GET /api/v1/auction-events/:eventId/eligible: evento invisível e inexistente retornam o mesmo 404 event_not_found. A consulta de candidatos considera somente pátios ou autoridades do alcance do ator. Contagem, página e saldo consideram esse recorte. Mantém-se a permissão charging:project para exibir saldo (`balance`, `balance_as_of` e `balance_snapshot`, a projeção na data do leilão). Veículo quitado fica fora do total de aptos. Quando a quitação é a única trava, aparece entre as pendências ou na consulta por `process_id` com `reasons: ["debts_settled"]`.
- POST /api/v1/auction-events/:eventId/lots: a escrita exige alcance de edição no evento. A pré-validação em massa devolve 422 `AUCTION_INVALID` com `error.reason = process_not_eligible` e `error.items = [{ process_id, reasons }]` (inclui o motivo `debts_settled` para veículo quitado) para os candidatos alcançáveis recusados, na ordem do pedido. Nesse caso, nenhum lote é gravado. Para process_id e process_ids, qualquer processo inacessível ou inexistente resulta no mesmo 404 process_not_found (Custody process was not found.), sem gravar lote. Antes da gravação, o alcance é relido na transação. Ausência do leitor de alcance resulta em 503 scope_reader_unavailable nas duas portas.
- POST /api/v1/auction-events/:eventId/lots/preview (tela Leilões + `impound:read`): prévia da escolha, sem gravar. Corpo `{ process_ids: uuid[] }` (1 a 500, sem repetição). Resposta `{ count, balance }`: `balance` é a soma dos saldos na data do leilão, ou `null` quando algum saldo não está disponível para o usuário. Só para evento em rascunho (422 `event_not_draft`; cancelado, 422 `event_cancelled`; data passada, 409). Processo fora do alcance ou inexistente → 404 `process_not_found`; inapto → 422 `process_not_eligible` com `items`, como na inclusão.
- A data do leilão é comparada com o dia no fuso do pátio de cada candidato. Se a data já passou em todos os pátios dos candidatos consultados ou selecionados, lista, prévia e inclusão retornam 409 `event_date_in_past`. Com fusos mistos, o candidato cujo dia já passou fica fora dos aptos e recebe esse motivo. Se ele estiver na seleção, a prévia ou inclusão da seleção mista recusa com 422 e a inclusão grava zero lotes. Sem fuso do pátio, aplica-se São Paulo.
- GET /api/v1/auction-events/:eventId/lots entrega `close_reason` e `closed_at` (instante ISO), ambos nulos quando não há encerramento individual. O resultado sem lance encerra o lote na mesma transação, com `status: "CANCELLED"` e `close_reason: "DESERTED"`. O vínculo continua visível no histórico do evento. O veículo pode entrar em outro evento se cumprir os requisitos de inclusão. A retirada continua registrada em `withdrawn_at` e `withdraw_reason`.

**B-LEG-M01-06a — corpo aditivo de quem retira:** `POST …/release/recipient` aceita também `release_date_informed` (`AAAA-MM-DD`; passada ou hoje no fuso do pátio; futura → `422 RELEASE_INVALID` `release_date_informed_future`; malformada → `422` `release_date_informed_invalid`; `released_at` continua o instante do servidor), `recipient_phone` (8 a 11 dígitos, com máscara, ou `+55` seguido deles; inválido → `422` `recipient_phone_invalid`), `recipient_postal_code`, `recipient_street`, `recipient_number`, `recipient_complement`, `recipient_neighborhood`, `recipient_city` e `recipient_state`. Com `recipient_party_id`, o retrato sai dos contatos correntes da pessoa e o corpo explícito vence campo a campo; trocar a pessoa apaga o contato que a nova não tem. Ao montar o dossiê, `POST …/release/for-repair/start` aceita os mesmos campos mais `transport_mode` e `carrier_plate`.

**B-LEG-M01-06a — reasons do transportador e do contato do destinatário (por rota e camada):**

Só as razões que este bloco criou; as demais razões das rotas seguem como antes, e as razões das 2 rotas novas (`POST …/release/transport` e `GET …/release/carrier-check` — estados, validação de corpo e de parâmetro) estão nas linhas delas na tabela de rotas acima. O gate do consume recebe 4 flags novas (transportador não cadastrado, sem data de autorização, autorização vencida, contato do destinatário ausente) e a saída para reparo recebe só as 3 de transportador (paridade com o consume, sem contato de destinatário); as duas camadas — guard puro e re-resolução/re-checagem sob a trava — recusam pelas mesmas razões.

| Rota | Camada | Resposta | Razão | Quando |
|---|---|---|---|---|
| `POST /impound-processes/:id/release/consume` | transição (`impound.transitions.ts`) | `409 IMPOUND_GUARD_FAILED` | `carrier_not_registered` | transporte por terceiro com placa não cadastrada, ou veículo inativo no tenant — "Transportador não autorizado" |
| `POST /impound-processes/:id/release/consume` | transição (`impound.transitions.ts`) | `409 IMPOUND_GUARD_FAILED` | `carrier_authorization_missing` | transporte por terceiro com reboque ativo sem data de autorização — "Reboque sem autorização cadastrada" |
| `POST /impound-processes/:id/release/consume` | transição (`impound.transitions.ts`) | `409 IMPOUND_GUARD_FAILED` | `carrier_authorization_expired` | o dia da validade já passou no fuso do pátio (o último dia vale inteiro) — "Autorização do transportador vencida" |
| `POST /impound-processes/:id/release/consume` | transição (`impound.transitions.ts`) | `409 IMPOUND_GUARD_FAILED` | `recipient_contact_missing` | `recipient_phone` ou `recipient_street` ausentes na liberação (para toda liberação, não só transporte por terceiro) |
| `POST /impound-processes/:id/release/consume` | sob a trava (`release.repository.ts`/`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `carrier_not_registered` | a re-resolução dentro da transação não acha veículo ativo do tenant (revogação entre a resolução do serviço e o efeito — TOCTOU); nada é gravado |
| `POST /impound-processes/:id/release/consume` | sob a trava (`release.repository.ts`/`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `carrier_authorization_missing` | a re-leitura sob a trava acha o reboque ativo sem data de autorização; nada é gravado |
| `POST /impound-processes/:id/release/consume` | sob a trava (`release.repository.ts`/`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `carrier_authorization_expired` | a re-leitura sob a trava acha o dia da validade já passado no fuso do pátio, relido na mesma transação; nada é gravado |
| `POST /impound-processes/:id/release/consume` | sob a trava (`release.repository.ts`/`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `recipient_contact_missing` | `recipient_phone`/`recipient_street` ausentes na linha re-lida sob a trava (re-checado para toda liberação); nada é gravado |
| `POST /impound-processes/:id/release/consume` | sob a mesma trava da reversão on-line | `409 RELEASE_GUARD_FAILED` | `online_reversal_pending` | Há devolução pendente ou disputa sem resultado em um recebimento do processo, inclusive duplicado. A recusa preserva a liberação, a custódia, a vaga e o livro de cobrança. |
| `POST /impound-processes/:id/release/for-repair/start` | transição (`impound.transitions.ts`) | `409 IMPOUND_GUARD_FAILED` | `carrier_not_registered` / `carrier_authorization_missing` / `carrier_authorization_expired` | a saída para reparo com transporte por terceiro exige o mesmo transportador autorizado do consume; não exige contato do destinatário |
| `POST /impound-processes/:id/release/for-repair/start` | sob a trava (`release.repository.ts`/`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `carrier_not_registered` / `carrier_authorization_missing` / `carrier_authorization_expired` | re-resolução do transportador dentro da transação de saída para reparo; nada é gravado |

Mensagens PT-BR exatas: `carrier_not_registered` → "Transportador não autorizado"; `carrier_authorization_missing` → "Reboque sem autorização cadastrada"; `carrier_authorization_expired` → "Autorização do transportador vencida"; `recipient_contact_missing` → "The recipient phone and street must be informed before release." O payload do evento RELEASE permanece byte-a-byte na lista atual de chaves; placa, telefone, endereço e `tenant_id` externo não entram em evento, audit, log ou resposta de erro (§2.8). O DTO da liberação (`toImpoundReleaseDto`) é aditivo em 13 campos autenticados — `transportMode`, `transportModeLabel`, `carrierPlate`, `carrierAuthorizedUntil` (fim do dia da validade, como no `carrier-check`, ou null), `releaseDateInformed` (yyyy-mm-dd ou null), `recipientPhone`, `recipientPostalCode`, `recipientStreet`, `recipientNumber`, `recipientComplement`, `recipientNeighborhood`, `recipientCity`, `recipientState` — com o mesmo tratamento de dado pessoal já documentado para os `recipient_*`: sem `parties:read_personal`, telefone e CEP saem mascarados, rua e cidade com a inicial, número/complemento/bairro nulos; jamais em cadeia, audit, log ou telemetria.

**B-PATIO-LIVRO-VAZIO — reasons de guard da liberação (por rota e camada):**

Só as razões que este bloco criou ou cuja causa mudou; as demais razões das duas rotas seguem como antes. A legalidade do estado (`409 IMPOUND_TRANSITION_INVALID` `invalid_transition` e `409 IMPOUND_TRANSITION_DEFERRED` `transition_not_enabled_yet`) é conferida antes do fechamento das diárias: uma chamada recusada pelo estado não lança diária.

| Rota | Camada | Resposta | Razão | Quando |
|---|---|---|---|---|
| `POST /impound-processes/:id/release/start` | serviço (`release.service.ts`) | `409 RELEASE_GUARD_FAILED` | `release_daily_charges_unpostable` | o motor não conseguiu lançar as diárias devidas (sem serviço de diária ou sem tarifa vigente); nada é congelado |
| `POST /impound-processes/:id/release/start` | serviço (`release.service.ts`) | `409 RELEASE_GUARD_FAILED` | `release_gate_unresolved` | o estado de cobrança do processo não pôde ser lido |
| `POST /impound-processes/:id/release/start` | sob a trava (`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `release_daily_charges_missing` | no início da liberação, faltam no livro diárias devidas até o congelamento (corrida); nada é congelado |
| `POST /impound-processes/:id/release/start` | sob a trava (`release-prisma.repository.ts`) | `409 RELEASE_CONFLICT` | `concurrent_custody_append` | o estado, a entrada ou o congelamento do processo mudaram entre a leitura e a trava; tente de novo |
| `POST /impound-processes/:id/release/consume` | serviço (`release.service.ts`) | `409 RELEASE_GUARD_FAILED` | `release_daily_charges_unpostable` | o motor não conseguiu lançar as diárias devidas até o congelamento (processo antigo sem serviço de diária ou sem tarifa) |
| `POST /impound-processes/:id/release/consume` | serviço (`release.service.ts`) | `409 RELEASE_GUARD_FAILED` | `release_gate_unresolved` | o estado de cobrança do processo não pôde ser lido |
| `POST /impound-processes/:id/release/consume` | transição (`impound.transitions.ts`) | `409 IMPOUND_GUARD_FAILED` | `release_daily_charges_missing` | o livro tem menos diárias que as devidas até o congelamento |
| `POST /impound-processes/:id/release/consume` | transição (`impound.transitions.ts`) | `409 IMPOUND_GUARD_FAILED` | `release_no_charges_posted` | não há nenhuma cobrança exigível lançada (a isenção registrada é de outro bloco) |
| `POST /impound-processes/:id/release/consume` | sob a trava (`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `release_daily_charges_missing` | a recontagem sob a trava acha menos diárias que as devidas |
| `POST /impound-processes/:id/release/consume` | sob a trava (`release-prisma.repository.ts`) | `409 RELEASE_GUARD_FAILED` | `release_no_charges_posted` | a recontagem sob a trava não acha cobrança exigível |
| `POST /impound-processes/:id/release/consume` | sob a trava (`release-prisma.repository.ts`) | `409 RELEASE_CONFLICT` | `concurrent_custody_append` | o processo não está congelado, ou o estado, a entrada ou o congelamento diferem da leitura; tente de novo |

**B-LIBERACAO-VERSAO (F1/F2) — ninguém desfaz em silêncio o que o outro gravou na liberação.** A liberação passa a ter versão de CONTEÚDO (não de ciclo): número que sobe a cada gravação de campos da liberação, e carimbos por campo. A tela manda de volta o que LEU (`expected_version`), e o servidor compara na MESMA transação em que grava, com a linha travada (`FOR UPDATE`). Fonte: `src/modules/release/release-version.ts` (função pura, usada por banco e memória) + colunas `impound_releases.content_version INTEGER NOT NULL DEFAULT 1` e `impound_releases.field_versions JSONB NOT NULL DEFAULT '{}'` (migração `20261225230001_release_content_version`). `field_versions` guarda `{v, by}` por campo (número da versão + autor), **nunca valor**; nada disso é exposto — o DTO da liberação só ganha `version` (`"<id da liberação>:<versão>"`), aditiva, no fim de `toImpoundReleaseDto`.

**VERSAOREPARO.** POST …/release/for-repair/start: se expected_version é enviado e não há liberação ativa, responder 409 RELEASE_CONFLICT/release_replaced antes de criar dossiê; sem expected_version, a montagem segue disponível. Se a liberação lida for encerrada antes da saída atômica, responder 409 release_replaced antes de verificar situação, aprovação ou retirante. Nenhum efeito da saída é gravado.

Rotas que passam a exigir `expected_version` na escrita de conteúdo: `POST …/release/recipient` (cartão do destinatário), `POST …/release/transport` (cartão do transporte) e `POST …/release/consume` (confere o conteúdo TODO). `POST …/release/for-repair/start` só aceita o campo opcional: na montagem não há versão (a ausência NÃO é erro de borda); presente porém malformada → 422. Cartões de conflito: `RECIPIENT_GROUP` = 14 campos (pessoa, nome, documento, vínculo, papel da nota, data informada, telefone, CEP, rua, número, complemento, bairro, cidade, estado); `TRANSPORT_GROUP` = `transportMode` e `carrierPlate`; o `consume` confere a união.

| Rota | Camada | Resposta | Razão | Quando |
|---|---|---|---|---|
| `POST …/release/recipient`, `…/release/transport`, `…/release/consume`, `…/release/for-repair/start` | borda (`release.controller.ts`) | `422 RELEASE_INVALID` | `release_version_required` | `expected_version` ausente, vazio ou fora do formato `<uuid>:<número>` — conferido ANTES de ler o processo, mesma resposta para qualquer processo, pátio ou organização |
| idem | `release-version.ts` (banco e memória) | `409 RELEASE_CONFLICT` | `release_replaced` | o id do token não é o da liberação vigente (a liberação foi encerrada e OUTRA foi aberta no mesmo processo; o número recomeça do 1) |
| idem | `release-version.ts` | `409 RELEASE_CONFLICT` | `release_version_stale` | um campo do cartão conferido foi gravado numa versão MAIOR que a do token; o erro carrega `details: { currentVersion: "<id>:<n>", changedFields: [<nomes de campo>] }` e NADA é gravado |

A repetição da PRÓPRIA gravação (resposta perdida reenviada) responde 200 sem gravar: só quando o campo está carimbado como dela, ninguém mais gravou desde a versão dela, ela pode comparar o que leu (quem não lê dado pessoal — `parties:read_personal` — recebe o 409 nos dois casos, certo ou errado) e nada mudaria. Nenhuma mensagem de erro, `field_versions` nem auditoria carrega valor de campo (§2.8).

F2 — validade do reboque comparada por DIA LIDO: `PATCH /provider-vehicles/:vehicleId` aceita `expected_authorized_until` (`AAAA-MM-DD`, o texto do DTO `AAAA-MM-DDT23:59:59.999-03:00` ou `null` = "sem data"; qualquer outro horário → `400 invalid_date`). A comparação é por DIA no fuso America/Sao_Paulo (o último dia vale inteiro): `dayKey(autorizado_atual) !== dayKey(esperado)` → `409 PROVIDER_VEHICLE_CONFLICT` `authorization_changed` (na conferência e, de novo, quando o UPDATE não casou — corrida entre a leitura e a gravação responde 409, nunca 404). `expected_authorized_until` junto de `renewAuthorization` → `400 PROVIDER_VEHICLE_INVALID` `renewal_conflicting_fields` (a renovação já tem a própria comparação no UPDATE).

#### Modelo do termo de liberação

`POST /branches`, `PATCH /branches/:id`, `POST /yards` e `PATCH /yards/:id` aceitam `termTemplate` ou `term_template`, com os valores `DEFAULT` (termo comum) e `PRF` (termo da Polícia Rodoviária Federal). A criação usa `DEFAULT` se o campo for omitido. Na edição, a omissão conserva o valor atual. Valores fora da lista retornam 422 `invalid_term_template`. A resposta usa `termTemplate` na lista e no detalhe das filiais, no detalhe dos pátios e nas respostas de criação e edição.

`GET /impound-processes/:id/release/term` devolve o modelo em `data.titleVariant` e o fuso do pátio em `data.yard.timeZone`; a folha mostra datas e horas nesse fuso. O termo judicial guarda o fuso em `timeZone` no retrato; retrato antigo não traz o campo. A filial do pátio determina o título. Em dados históricos de antes da filiação obrigatória, um pátio sem filial usa seu próprio modelo.

### 3.13 Telemetria

Fonte: `telemetry/telemetry.routes.ts`. Ingestão entra pela rota mobile (§3.15); o console é read-only.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/telemetry/km` | `telemetry:read` | Quilometragem (haversine on-read). |
| GET | `/telemetry/track` | `telemetry:read` | Rastreamento. |
| GET | `/telemetry/refusals` | `telemetry:read` | Recusas de corrida. |
| GET | `/telemetry/access` | `telemetry:read` | Acessos. |
| GET | `/telemetry/devices` | `telemetry:read` | Dispositivos. |

### 3.14 Notificações

Fonte: `notifications/notification.routes.ts`.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/notifications` · `/notifications/unread-count` | `notifications:read` | Central de notificações / contador de não-lidas. `metadata` traz só as chaves da lista do tipo do aviso, sem identidade de pessoa, inclusive nos avisos já gravados; tipo fora da lista sai com `{}` (B-SEG-USUARIO-ALVO B0). A lista aceita `limit` e `offset` (inteiro não negativo; senão `400 invalid_offset`), do mais novo para o mais antigo. |
| POST | `/notifications/:id/read` · `/notifications/read-all` · `/notifications/:id/archive` | `notifications:update` | Marca lida / lê todas / arquiva. |
| POST | `/notifications/fleet-alerts/run` | `notifications:update` | Dispara varredura de alertas de frota. |
| GET/POST/DELETE | `/notifications/scheduled` (+ `/central`, `/:id`) | `notifications:create` | Notificações agendadas (motor de notificação). |

A tela de avisos do app usa `GET /api/v1/notifications?limit=100`, `POST /api/v1/notifications/:id/read` e `POST /api/v1/notifications/read-all` com a sessão vigente.

### 3.15 Mobile / Offline-sync

**P01 · falhas passageiras e redespacho (01/01/2027).** Se a linha da OS estiver ocupada no aceite,
o REST responde `503 SERVICE_UNAVAILABLE / sync_busy`; a decisão móvel sai `retryable / temporarily_unavailable`,
sem conflito definitivo nem recibo, e pode ser reenviada com o mesmo `client_action_id`.
O aceite de um novo despacho para o mesmo técnico preserva a OS em `on_route`, `on_site` ou `in_progress`;
grava `accepted_at` e o evento do despacho, sem regredir a OS nem duplicar seu evento de aceite.
Perda da atribuição ou estado terminal continuam como conflito definitivo. Se a ponte da OS perder a escrita
condicional do despacho, o sync responde `503 sync_busy`, desfaz a unidade e permite reenviar a mesma ação.

- **`GET /api/v1/work-orders/options/services`** exige `service_catalog:read` e `work_orders:create`; não exige a tela do cadastro (`screen:billing_catalog`), que continua obrigatória em `/service-catalog`. Lista só os serviços ativos da organização do ator. Aceita `search`, `limit` (padrão e máximo 100) e `offset`. Retorna `{ items: [{ id, name, serviceType, requiresDestination, isVehicleService, opensCustody }], pagination: { limit, offset, total } }`. Nunca traz preço, franquia, teto nem o perfil de custódia; `opensCustody` só diz se o serviço abre custódia.
- **`GET /api/v1/work-orders/vehicle-options`** exige `work_orders:create`, `work_orders:assign` ou `field_dispatch:create`. Lista viaturas ativas da organização, recortadas pelos pátios do ator e incluindo as sem base. Aceita `search`, `limit` e `offset`. Retorna `{ items: [{ id, plate, model, type }], pagination: { limit, offset, total } }`, ordenado por placa.
- **`POST /api/v1/work-orders/field-vehicle/resolve-qr`** usa a sessão do ERP, papel `technician` ou `field_technician`, `work_orders:read` e `mobile:tow:access`. Recebe `{ code }`. Para OS atribuída ao ator, retorna `{ data: { attendedVehicle } }` com a projeção de placa mascarada, modelo e cor, ou projeção nula. A resposta tem `Cache-Control: no-store`. Código inválido, veículo inacessível ou OS sem atribuição retornam 404 `FIELD_VEHICLE_NOT_FOUND`.

Fonte: `mobile/mobile.routes.ts`. Montado sob `/api/v1` com `attachAuthenticatedActor` — o ator/tenant
vem do **JWT**. Escrita offline replica via `POST /mobile/sync/*`; **idempotência = tenant + usuário +
`client_action_id`**. Evidências preservam o blob local salvo `status != stored` (§B-108). As rotas de
sync não declaram `requirePermission` no router (autorização resolvida no serviço/mobile).

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/mobile/bootstrap` | Autenticado (ator do JWT) | Estado inicial do app (dados + flags de sync). **B-LEG-M10-01a:** ganha o bloco `access` (canal e telas do app do guincho, abaixo); a versão do contrato segue `2026-06-14.b098a`. |
| GET | `/mobile/yard-processes` | `impound:read` | **B-LEG-M02-03a + 03c-0 (contrato `mobile_yard_processes@2026-12-11.leg-m02-03c0`):** lista ESTREITA das custódias da organização para a vistoria de pátio no app. A OS não é obrigatória — o caminhão de terceiro sem OS aparece. Filtros: `status`, `branch_id`, `uop_id`, `yard_id`, `search` (placa, insensitive), `limit`/`offset` (paginação em `data.pagination`) e `entry_inspection_status` (03c-0: lista separada por vírgulas de `none` — sem run de pátio — e dos 5 status de run `in_progress`/`completed`/`completed_with_divergence`/`pending_acknowledgement`/`cancelled`; união aplicada ANTES da paginação, por E com os demais filtros, dentro da organização e do recorte do ator; o `total` conta os processos depois do filtro; valor fora da lista ou segmento vazio depois da vírgula dá 400 `invalid_entry_inspection_status`). O recorte do ator (concessões ORGANIZATION/BRANCH/YARD/AUTHORITY em `user_access_scopes`) estreita a lista; sem concessão, falha FECHADA. Item: `process_id`, `status`, `has_service_order`, `vehicle_inspection_type` (CAR/MOTORCYCLE/TRUCK/TRAILER derivado do tipo cadastrado — caminhão e carreta distinguem pelo NOME do tipo), `vehicle_plate`, `entered_at` e `branch_id`/`uop_id`/`yard_id` opacos. O item **não expõe `profile_id`** (a autoridade é usada apenas no recorte interno). Campos aditivos da 03c-0 (EMENDA 03c-M, contrato `2026-12-11.leg-m02-03c0`): `yard_name`/`branch_name`/`uop_name` — nomes do pátio, do setor e da UOP lidos por id DENTRO da organização do ator, `null` sem cadastro, nome de outra organização nunca aparece — e `entry_inspection_run_id`/`entry_inspection_status` — exatamente o `currentRun` que `GET /mobile/yard-checklists/:processId/available` devolve para o mesmo processo e ator (a run corrente da raiz de pátio, inclusive depois de reabrir), os dois `null` quando não há run de pátio. Allowlist §2.8: sem `tenant_id`, proprietário, motorista, chassi, RENAVAM, auto de infração ou documento. **Módulo contratado:** a rota é classificada `{patios}` em `src/modules/navigation/route-modules.ts` (opção A de Q-03a-modulos, `D-DONO-0512-Q03A-MODULOS-A`); organização sem Pátios recebe 403 `module_not_enabled` do portão B-SAN3-18, além da permissão `impound:read`. O POST `/mobile/sync/checklist-actions` permanece `{tenant_checklist}`, então com SÓ Pátios a organização LÊ a custódia mas NÃO sincroniza a vistoria (consequência aceita na mesma decisão). Grafia do contrato: a 03c-0 usa a grafia do CÓDIGO (`2026-12-11.leg-m02-03c0`); a linha anterior registrava `@2026-12-05.b-leg-m02-03a` enquanto o código usava `2026-12-05.leg-m02-03a` — divergência registrada na ERRATA 03c-M-a, corrigida aqui para a grafia do código. |
| GET | `/mobile/yard-checklists/:processId/available` | `impound:yard_checklist_create` OU `impound:read` | **B-LEG-M02-03a (contrato `mobile_yard_checklist_availability@2026-12-05.b-leg-m02-03a`):** o formulário de vistoria resolvido pelo SERVIDOR para uma custódia. `?phase=entry` (única nesta fatia; a saída é do B-LEG-M02-04). O modelo vem da regra de aplicabilidade PUBLICADA da organização (`checklist_applicability_rules`, `vehicle_inspection_type` do processo + role `custody_yard`) — o cliente NÃO escolhe modelo. Resposta: `contract.name = mobile_yard_checklist_availability`, `process_id`, `phase`, `role`, `vehicle_inspection_type`, `template` (id, versão, `status: "active"` — rótulo de negócio do modelo publicado, itens) e `state` (`not_started` ou a run corrente). Erros seguros: 404 `process_not_found` (uniforme para inexistente, de outra organização ou fora do recorte), 422 `yard_checklist_vehicle_type_required` (processo sem tipo cadastrado), 422 `yard_checklist_template_not_configured` (tipo sem modelo publicado), 422 `yard_checklist_phase_invalid`. Allowlist: sem placa, `tenant_id`, binário ou base64. **Módulo contratado:** `{patios}`, o mesmo da lista acima e pela mesma decisão do dono. |
| POST | `/mobile/sync/work-order-actions` | Autenticado (idempotente) | Replay de ações de OS. **B-SAN3-14:** a conclusão com vistoria de entrega em andamento sai `rejected` com `delivery_checklist_pending` (422, sem recibo de idempotência), e a MESMA ação é aceita depois que a entrega conclui. `work_order.status_change` (B-O6R-07a) e `work_order.mileage` (**B-O6R-07c-a**) seguem o escopo por objeto: ator só de campo em OS que não é dele recebe a ação `rejected` com `not_assigned_to_actor`, **por ação, dentro do lote 200**. O recibo de idempotência é consultado antes (reenvio no mesmo processo → `already_applied`); ele é em memória por processo, então depois de reinício ou noutra instância o reenvio de uma km já aplicada a uma OS redistribuída sai `rejected` (o valor já está gravado). **B-SAN3-26:** o `status_change` para `on_site` leva `checkin_confirmation: { last_digits }` e segue o §3.5.2; a recusa do check-in sai em `conflicts[]` com `next_action: "redo_checkin"`, e nenhum conflito do lote devolve `checkin_confirmation` no `conflict.local`. **B-SAN3-16 (item 5; contrato `2026-11-14.b-san3-16`):** dois tipos novos, só do técnico da OS (escopo por objeto antes de ler o corpo; ex-técnico → `conflicts[]` `assignment_changed_pending_review`; OS de outra organização → `rejected` `not_found`, igual à inexistente). `work_order.approval_request` (`work_order_id`, `reason` ≤ 500, `impact` ≤ 1000 opcional, `urgency` ∈ low/normal/high/critical, padrão normal) exige `work_orders:update`; `work_order.unable_to_start` (`work_order_id`, `reason` ≤ 200, `note` ≤ 1000 opcional) exige `work_orders:status`. Recusas por ação: `permission_required` (403); validação 400 (motivo ausente, `invalid_urgency`, texto acima do limite); `work_order_closed` (422, OS terminal); `approval_unavailable` e `notification_unavailable` (503, reenviáveis). Os dois gravam evento na linha do tempo da OS (`work_order_approval_requested`, `work_order_unable_to_start`, metadados por lista fechada) e não mudam o status. **Repetição durável pelo evento:** organização + usuário + `client_action_id`, na OS e no tipo — depois de reinício, o reenvio sai `accepted` sem gravar de novo (vale o primeiro conteúdo gravado); em outra OS ou no outro tipo, os dois gravam. O pedido de aprovação é uma aprovação própria na fila (`entity_type` `work_order`, `entity_id` opaco do pedido, `work_order_id` da OS), chamada antes do evento; a aprovação de conclusão da mesma OS é outra; o evento guarda o `approval_id`. A aprovação do pedido e o evento são gravados na mesma transação: ficam os dois, ou nenhum. O "não iniciou" avisa no sino quem atribuiu a OS por último (se não for o próprio técnico), com o motivo rotulado em PT-BR e chave de repetição durável. **B-APP-PONTA-A-PONTA (FP-3):** `work_order.yard_arrival` registra a chegada do guincheiro ao pátio na linha do tempo da OS (evento `work_order_yard_arrival`, com a hora do aparelho em `metadata.occurred_at` e a do servidor em `created_at`); a situação da OS não muda. Payload: `work_order_id` e `metadata {source, local_id, occurred_at}`. Exige `work_orders:status` e que o ator seja o técnico atribuído à OS, qualquer que seja o perfil: a gestão não registra por ele (`rejected` com `not_assigned_to_actor`; quem já foi o técnico da OS recebe `conflict`). Sem coleta concluída no servidor a ação sai `rejected` com `collection_checklist_pending` (422, sem recibo), e a MESMA ação é aceita depois que a coleta conclui. O reenvio do mesmo `client_action_id` não duplica o evento, nem depois de reinício do servidor. |
| POST | `/mobile/sync/checklist-actions` | Autenticado (idempotente) | Replay de ações de checklist. **B-LEG-M02-03a (contrato `checklist_yard_run_create@2026-12-05.b-leg-m02-03a`):** tipo novo `checklist.yard_run_create` — porta do guincheiro para registrar a vistoria de uma custódia sem OS. O B-LEG-M02-04 estende a mesma ação à saída, que exige também `impound:yard_exit_checklist_execute` para criar (sem ela, `rejected` 403 `permission_required`; replay e conflito de vistoria já gravada não mudam). Guarda POR AÇÃO: `impound:yard_checklist_create` (a criação genérica `checklist_runs:create` NÃO serve; sem nenhuma permissão de escrita o lote inteiro é 403). Payload aceita SOMENTE `processId` (ou `process_id`) e `phase`; chave extra (tenant, modelo, papel, entidade) → `rejected` 400 `yard_run_create_payload_not_allowed`; `phase` aceita `entry` e `exit`. Qualquer outro valor retorna `rejected` 422 `yard_checklist_phase_not_available`. O servidor resolve modelo publicado e vínculo, atribuindo `custody_yard` para `entry` e `custody_exit` para `exit`. Idempotência DURÁVEL `yard-sync:<userId>:<client_action_id>` em `checklist_runs.client_run_key` (unique por tenant), válida entre reinícios: replay do mesmo alvo → `already_applied` com o MESMO run id; mesma ação com custódia diferente → `conflicts[]` `idempotency_payload_mismatch` (`retriable: false`, nada mutado); outra ação com custódia+fase já em andamento → `yard_checklist_already_active` (`adopt_existing_run_and_continue`, `server_id` = run existente); run concluída → `checklist_run_locked` (`stop_retrying_and_request_run_reopen`) — o replay NUNCA reabre (reabertura é ato gerencial com motivo). Run + vínculo AUTO do dossiê commitam numa transação só: falha após a inserção reverte TUDO (zero run, zero vínculo). Custódia de outra organização → `rejected` `process_not_found`, sem vazar o tenant alheio. Recibo: `server_run_id` para o app remapear a fila local. O alias `checklist_yard_run.create` NÃO é aceito (`unsupported_action_type`). |
| POST | `/mobile/sync/dispatch-actions` | `field_dispatch:update` | **B-APP-ACEITE-DESPACHO (contrato `mobile_dispatch_actions_sync@2026-12-18.b-app-aceite-despacho`):** o técnico responde ao despacho dele, offline-first. Lote de até 50 ações `field_dispatch_decision` com `payload` fechado `{dispatch_id, decision: accept\|decline, expected_status: assigned\|reassigned, reason_code?, reason_text?}`; chave extra (inclusive `tenant_id`) sai `rejected` `invalid_payload`. `accept` leva o despacho e a OS de `assigned` a `accepted`, com as duas linhas do tempo e o recibo na mesma transação (não inicia o deslocamento); OS já aceita não gera outro evento de aceite; `decline` exige `reason_code = dispatch_declined_by_technician` e `reason_text` de 1 a 500 caracteres e leva a `failed`. Só o operador gravado no despacho decide (CAS em status + operador). Idempotência por organização + usuário + `client_action_id`: o reenvio igual sai `already_applied`; o mesmo id com outra carga sai em conflito `idempotency_payload_mismatch`. Quem já foi o técnico e perdeu o despacho recebe conflito `assignment_changed_pending_review` (`retriable: false`, nada aplicado); quem nunca foi recebe `rejected` `not_assigned_to_actor`; despacho de outra organização ou inexistente sai `rejected` `dispatch_not_found`. Resposta `{contract, client_batch_id, server_time, summary, results[]}`, sem `tenant_id`; a linha do tempo pública não expõe as chaves internas do recibo. |

**P01 · aceite e evolução da OS (01/01/2027).** A ação instalada `field_dispatch_decision` mantém seu contrato e suas permissões. O aceite acopla a OS na transação do despacho; só o técnico atribuído ao despacho e reconhecido pela atribuição da OS (seu usuário ou seu perfil de operador), na mesma organização, aceita, inclusive fora do seu pátio. Perfil de outra pessoa não autoriza o aceite. A porta de status do despacho aplica a mesma regra. Reenvio idêntico não duplica carimbos nem eventos. Recusar (`failed`) e cancelar o despacho não aceitam nem cancelam automaticamente a OS. Quando a OS já levou o despacho a `on_route`, `arrived` ou `in_service` sem aceite, o aceite posterior do técnico grava o carimbo do servidor e um único evento de aceite, preservando as etapas do despacho e da OS. Repetições com o mesmo identificador ou outro não trocam o carimbo nem duplicam o evento. Despacho em rascunho, encerrado, cancelado ou falho, OS cancelada, técnico trocado e outra organização continuam recusados. Avançar a OS pelo escritório não cria aceite; posições anteriores ao aceite continuam sem operador. Receber despacho com usuário ainda não identificado, ou com o mesmo técnico, preserva a etapa da OS e preenche a atribuição. Reatribuir a outro técnico identificado antes do atendimento devolve a OS a `assigned` e preserva o carimbo histórico do despacho. O aceite só vale para o técnico atual quando não é nulo e é igual ou posterior à atribuição dele; o aceite da pessoa anterior não libera o novo técnico, cujo aceite grava a nova hora. A trava a partir de “No local” permanece.

A ação instalada `work_order.status_change` mantém a máquina de etapas: `accepted → on_route → on_site → in_progress → completed`, com confirmação da placa em `on_site`. Cada escrita da OS atualiza, na mesma transação, o despacho ativo da mesma organização, OS e técnico: `on_route`, `arrived`, `in_service`, `completed`; nunca revive despacho terminal nem retrocede sua etapa. A conclusão com `work_order.tow_complete_with_intake` participa da mesma ponte. Para dados antigos `OS assigned + despacho accepted`, o próximo `on_route` do próprio técnico reconhece o aceite com evento e avanço na mesma transação, sem migração; despacho não aceito, recusado, cancelado ou atribuído a outra pessoa não autoriza essa recuperação. O campo na internet (`field_web`) usa as mesmas ações e recebe o conserto sem atualização do cliente.

| POST | `/mobile/sync/inventory-actions` | `work_orders:update` (no serviço) | Replay do material da OS. **B-O6R-04b (contrato `2026-11.b-o6r-04b`, `implemented`):** o lote aceita só `work_order_material.add` e `work_order_material.remove`, gravados no razão de estoque por origem (sobrevivem a reinício). A porta do lote exige `work_orders:update`: quem só tem `inventory.manage` recebe 403 `permission_required`. Todo outro tipo, inclusive os antigos `inventory.reserve`, `inventory.consume`, `inventory.shortage_report`, `inventory_entry.create` e `inventory_exit.create`, sai `rejected` com `unsupported_action_type`, sem ler a carga e sem efeito. O módulo não guarda estado em memória. A antiga `GET /mobile/inventory/availability` saiu (404); o estoque do técnico no app é `GET /mobile/technician/stock`. |
| POST | `/mobile/sync/evidence-actions` | Autenticado (idempotente) | Replay de ações de evidência. **B-EVIDENCIA-INDICE (§3.5.3):** o metadado passa a ser gravado na tabela `mobile_evidences` (RLS por organização), sobrevive a reinício e publicação, e é legível por OS em `GET /work-orders/:id/evidences`. Recusas novas POR AÇÃO, dentro do lote 200 `partial`: `400 metadata_too_large` (metadado acima de **16384 bytes**), `400 metadata_not_storable` (o banco recusou o metadado por outro motivo de dado — por exemplo o caractere nulo U+0000, que o JSONB não guarda), `400 invalid_client_evidence_id` (código com mais de **255** caracteres) e `403 user_required` (o ator não tem linha em `users` naquela organização). A requisição inteira responde `503 SERVICE_UNAVAILABLE / evidence_index_unavailable` quando o índice está indisponível. A lista de chaves de metadado recusadas com `400 unsafe_payload` cresceu e é a MESMA do `CHECK` do banco (§3.5.3). Erro de DADO nunca é 503 e nunca é `accepted`. |
| POST | `/mobile/evidence-uploads` | Autenticado | Upload de evidência (multipart); contrato `mobile_evidence_file_upload@2026-06-18.b108`. **B-EVIDENCIA-DURAVEL:** a foto grava pelo provedor da D-014 (o mesmo dos anexos de OS; S3 em produção), na chave da organização do ator, e `stored` só sai depois de o provedor confirmar. Produção sem armazenamento durável, ou falha do provedor, responde `503 SERVICE_UNAVAILABLE / evidence_storage_unavailable` (mensagem fixa), e o app preserva a foto. **B-EVIDENCIA-INDICE (§3.5.3):** o upload liga o arquivo à linha do índice; o ramo do reenvio entra DEPOIS do portão e do antivírus e ANTES do `provider.save` — linha já `stored` com o MESMO SHA-256 responde **201 `stored` com os dados da LINHA** (zero objeto novo; evento `evidence.upload.replayed`), SHA-256 diferente responde `409 MOBILE_EVIDENCE_CONFLICT / evidence_file_already_stored` e evidência que não espera arquivo (observação) responde `409 MOBILE_EVIDENCE_CONFLICT / evidence_file_not_expected`. Falha do banco ao ligar o arquivo à linha → `503 evidence_storage_unavailable` (mensagem fixa; evento `evidence.upload.index_failed`), e o app preserva a foto e reenvia. A evidência guardada é lida por OS em `GET /work-orders/:id/evidences` (+ `/download`). |
| POST | `/mobile/telemetry` | Autenticado (consent-gate LGPD) | Ingestão de heartbeat/km/recusas de telemetria. |


**B-LEG-M09-04d — etapa offline do despacho:** no envelope acima, o item
`field_dispatch.status_change` recebe `{ "dispatch_id": "<uuid>", "status": "arrived|in_service|completed", "mileage_start"?: number, "mileage_end"?: number }`.
Cada item exige `field_dispatch:update`; a organização e o alcance do despacho são verificados no servidor.
A máquina de estados existente decide as transições; outro técnico ou transição inválida retorna `conflicts[]`.
A etapa, seu evento (hora e autor) e o recibo durável são gravados juntos. Reenvio idêntico pela mesma pessoa
é `already_applied`, inclusive após reinício; uso da chave por outra pessoa ou com outro conteúdo retorna
`idempotency_payload_mismatch`, sem devolver dados alheios. A etapa de um chamado cancelado retorna conflito
`call_cancelled`; cancelar a OS cancela o chamado vinculado na mesma transação. Sem repositório durável, a ação
é recusada com `stage_sync_unavailable`.

`mileage_start` e `mileage_end` são aceitos apenas em `completed`; em outra etapa retornam
`stage_mileage_not_supported`. Na conclusão do despacho, valores utilizáveis são gravados com origem `app`
e evento da OS na mesma transação. Faixa inconsistente não é gravada e não impede a etapa. A derivação não
sobrescreve km de entrega existente, exige OS de remoção concluída e diferença não negativa. A etapa do despacho
não altera o status da OS; a conclusão da OS pela rota de status ou por `work_order.status_change` é separada.
A leitura `handoff` está descrita em **Pedidos dos órgãos**.


**B-LEG-M10-01a — canal e telas do app do guincho (`access.version = "2026-12-05.m10-01"`).** O caminho `/mobile`
passa pelo resolvedor de RBAC do banco (`createPersistentRbacContextMiddleware`), como os outros roteadores: o ajuste de
perfil da organização e a negação individual (`deny` vigente) valem no app como na web. O bootstrap devolve, logo depois
de `mobile_policy`, o bloco `access`, montado só das permissões efetivas do ator (allowlist; nada além destas chaves):

```json
{ "version": "2026-12-05.m10-01",
  "channel": { "tow_app": { "allowed": true, "reason": null }, "mobile_app": { "allowed": true, "reason": null } },
  "home": "mobile.workOrders",
  "screens": ["mobile.workOrders", "mobile.towExecution", "mobile.towInspection"] }
```

- `channel.tow_app.allowed` = o ator tem `mobile:tow:access`; senão `allowed: false` e `reason: "profile_without_tow_app"`
  (código estável; a tela traduz, nunca mostra o código).
- `screens` = as telas do registro (`screen:mobile.workOrders`, `screen:mobile.towExecution`, `screen:mobile.towInspection`),
  na ordem do registro, que o ator tem **e** só quando o canal está liberado (sem canal, `[]`).
- `home` = `mobile.workOrders` se estiver em `screens`, senão `null`.
- Nesta fatia o canal é **informativo**: perfil sem canal recebe **200** com o bloco fechado e nenhum dado novo. A recusa dura
  (`403 channel_not_allowed`) é do `B-LEG-M10-07` (`P-M10-01-CANAL-DURO`). Toda rota do app continua exigindo a própria
  permissão; o bloco não abre nada.
- **`channel.mobile_app` (o aplicativo é só do campo).** `allowed` = o ator tem `mobile:tow:access` **e** é técnico de
  campo (`field_technician`/`technician`) **ou** é administrador (`tenant_admin`, `platform_admin`, `super_admin`) com a
  entrada de administrador ligada; senão `allowed: false` e `reason: "web_only"`. A entrada de administrador vem da
  variável `MOBILE_APP_ADMIN_ENTRY` (`true`/`false`; sem valor, ligada só fora de produção). O bootstrap segue **200**.
  No app, `allowed: false` leva à tela "Seu perfil usa o sistema pela web", que ainda envia o que está pendente; campo
  ausente não recusa. A web não muda: as rotas `/mobile` de vistoria continuam abertas a quem tem a permissão delas.
- §2.8: o bloco não traz token, e-mail, permissão negada nem `tenant_id` de outra organização.

### 3.16 Anexos (transversal)

Fonte: `attachments/attachment.routes.ts`. Sem `requirePermission` no router — autorização e escopo
por organização resolvidos no controller/serviço; DTO respeita **§2.8** (sem storage key/path/base64).
Sem ator autenticado, as quatro rotas retornam 401 `authentication_required` com o corpo de erro.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET/POST | `/attachments` | Autenticado (controller) | Lista/cria anexos (metadados). |
| GET | `/attachments/:attachmentId/download` | Autenticado (controller) | Baixa o anexo; anexo inexistente ou fora do alcance: 404 `attachment_not_found`. Sem a permissão do tipo para anexo ao alcance: 403 `forbidden`. |
| DELETE | `/attachments/:attachmentId` | Autenticado (controller) | 204 aceita a exclusão e retira o anexo da lista e do download imediatamente. O arquivo é removido em segundo plano. Anexo inexistente, pendente ou fora do alcance: 404 `attachment_not_found`. Sem a permissão do tipo para anexo ao alcance: 403 `forbidden`. Em produção, sem varredor saudável: 503 `attachment_purge_unavailable` sem marcar a exclusão. Arquivos de nota fiscal manual continuam retidos (409 `attachment_retained_by_manual_document`). Um vínculo existente em outro registro também retém o arquivo (409 `attachment_retained_by_reference` ou motivo específico do vínculo). Se surgir um vínculo depois da marca e antes do início da remoção, o varredor cancela a pendência e restaura o download. Uma nova referência de banco sem regra de retenção bloqueia a marca (503 `attachment_reference_rule_missing`). |

#### Cadastros do leilão, signatários e selos

`/letter-cadastros/auctioneers`, `/signatories` e `/authority-seals` filtram por organização e filial na consulta. O alcance somente de pátio permite ler a filial. O leiloeiro geral pode ser lido pelos atores autorizados e gravado por quem tem alcance de organização inteira. O `PATCH` de leiloeiro aceita `branch_id` e exige alcance da origem e do destino. `PUT assignments/by-edict` exige leitura do leiloeiro e alcance do evento ou processo. Ausente ou inacessível devolve `404 not_found`. Sem leitor de escopo, a resposta é `503 scope_reader_unavailable`.

No GET de leiloeiros, `email` aparece para quem tem `impound:update` e pode escrever na filial da linha, ou em toda a organização para uma linha geral. Para as demais linhas legíveis, a propriedade é omitida.

Para anexos de selo oficial e assinatura de signatário, o download segue o alcance de leitura. Enviar e excluir exigem alcance de escrita sobre o cadastro vinculado. Fora desse alcance, a resposta é `404`.

### 3.17 Fiscal — NFS-e por encargo do pátio (B-LEG-M07-02a)

Fonte: `src/modules/fiscal/{fiscal.routes.ts,fiscal-document.controller.ts,fiscal-document.service.ts,fiscal-document.repository.ts,fiscal-document-prisma.repository.ts,fiscal-document.validators.ts,nfse-issuer.port.ts,nfse-dispatch.jobs.ts}`. Montado no router fiscal sob `/api/v1`, depois de `tenantContextMiddleware` e do RBAC persistente. Tabela nova `fiscal_documents` (migração `20261205173000_fiscal_documents_nfse`), aditiva, RLS `ENABLE`+`FORCE` por organização.

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| POST | `/impound-processes/:processId/charges/:chargeId/nfse` | `fiscal_documents:issue` + `screen:patios:processo:nfse` + escopo de pátio | Reserva a NFS-e do encargo. Body `{ recipientRole: OWNER\|ATTORNEY\|DRIVER, client_action_id, reissue? }`; **qualquer outro campo é ignorado** — o valor vem somente de `process_charges.total_amount` persistido. Responde `202` com a nota em `DRAFT` (a emissão real está fechada nesta entrega). Falta de uma das chaves no próprio escopo → `403`; processo/encargo de outra organização ou fora dos pátios autorizados → `404` uniforme. Não há teto fiscal de valor nesta fatia. **Reemissão (F5):** quando a última nota do serviço (a mais nova que não foi arquivada) está `CANCELLED`, o pedido só passa com `reissue: true`; sem ele → `409 reissue_required`, e nada é gravado. `reissue` ausente ou `false` é o pedido comum: a primeira nota e a reemissão da rejeitada não mudam. O lote da tela nunca manda `reissue`. |
| GET | `/impound-processes/:processId/charges/:chargeId/nfse/eligibility` | `fiscal_documents:issue` + `screen:patios:processo:nfse` + mesmo alcance do POST | Prévia por encargo. Sem tentativa, `200 { data: { status: "ready", canManageSelectedYard } }` quando existe vínculo válido. Com `clientActionId` e `recipientRole` (aliases `client_action_id` e `recipient_role`), aceita `reissue=true\|false` na query (omissão vale false). Se a ação já existe e confere, devolve `200 { data: { status: "reserved", document, canManageSelectedYard } }`. Se não existe, verifica a elegibilidade de nova reserva. |
| GET | `/impound-processes/:processId/charges/:chargeId/nfse` | `fiscal_documents:read` + escopo de pátio | Estado da nota do encargo. `200` com a allowlist `{ id, status, totalAmount, currency, recipientRole }`. |

**Provedor na reserva (B-PROVEDORES-POR-PATIO F4b).** A conexão de nota do pátio tem precedência sobre o padrão do grupo no ambiente da conexão, dentro do ambiente de execução. Sem as duas, a reserva nacional grava a DPS e deixa o vínculo privado vazio. Atribuição inativa, adaptador ausente, canal privado fechado ou credencial ilegível retornam 422 com o motivo em `error.reason`. Troca da resolução durante a reserva retorna 409 `provider_changed`. Na repetição válida da ação, volta a mesma nota com a identidade já gravada. Falta de evidência de origem em nota antiga retém o despacho para conferência.

**Status e reasons.** `400 invalid_enum` (papel de tomador fora de OWNER/ATTORNEY/DRIVER) · `400 client_action_id_required` (ausente ou fora de 8..128) · `400 reissue_invalid` (`reissue` que não é booleano) · `403 permission_required` · `403 screen_permission_required` (quando a operação tiver chave de tela classificada; a tela do modal entra com M11/02c) · `404 process_not_found` / `charge_not_found` / `document_not_found` — **404 uniforme**: outra organização, pátio fora do escopo e objeto inexistente respondem igual, sem confirmar existência · `409 idempotency_conflict` (mesmo `tenant + ator + client_action_id` com payload diferente) · `409 document_exists` (já existe NFSE para o encargo) · `409 reissue_required` (a última nota do encargo foi cancelada e o pedido não traz `reissue: true`) · `409 ambiguous_service_classification` / `ambiguous_tax_rule` · `422 process_not_released` · `422 charge_not_settled` · `422 non_positive_amount` · `422 yard_required` (só para quem tem a organização inteira; para o ator restrito, processo sem pátio responde o 404 uniforme) / `yard_municipality_required` · `422 recipient_missing` / `recipient_fields_missing` (nomeia os campos, **sem eco de PII**) · `422 foreign_recipient_fiscal_review` (P1 sem resposta: tomador estrangeiro para em revisão fiscal e não emite) · `422 fiscal_classification_missing` (sem classificação ACTIVE e vigente, a emissão recusa antes de reservar e responde “Classificação fiscal vigente não encontrada. Configurar agora.”) / `approved_rule_required` / `issuer_setting_not_active` (configuração DRAFT, não aprovada ou não vigente — nada é gravado) · `422 cte_document_not_supported` · `422 ledger_amount_invalid`.

**DPS do Emissor Nacional.** A série vem da configuração fiscal. A numeração é reservada na mesma transação do documento, por organização, documento do emitente, município e série. Trocar a configuração mantém o contador dessa combinação. A repetição de uma ação com a mesma identidade devolve a DPS já reservada e conserva o contador. Os bytes do XML e seu digest ficam internos. A migração `20270102103000_national_nfse_dps` acrescenta a tabela `fiscal_dps_sequences`, com RLS `ENABLE` e `FORCE` por organização.
**Vínculo e resposta de pendência.** A nova reserva e a prévia usam o vínculo do pátio, kind e ID canônico de serviço do encargo. Para item catalogado, a origem tarifária persistida comprova a aplicação no lançamento. A classificação precisa estar ACTIVE, dentro da vigência, vinculada ao município e à filial aplicáveis, com evidência oficial e código municipal. O POST revalida essas condições junto com as guardas do ledger, tomador, imposto e emissor. Vínculo ausente ou inelegível retorna `422`, com `error.reason: "fiscal_charge_service_required"` e `error.message: "Escolha o serviço fiscal desta cobrança antes de emitir."`. No POST, uma classificação vinculada fora da vigência ou sem estado ACTIVE conserva o reason `fiscal_classification_missing`, e CT-e conserva `cte_document_not_supported`. A prévia usa `fiscal_charge_service_required` e acrescenta `data: { status: "pending", canManageSelectedYard }`. O atalho da tela depende desse booleano, calculado pelo servidor pela chave `fiscal_config:manage` e alcance pessoal sobre o pátio visível. Nenhum número, documento ou envio é criado na recusa.

**Idempotência e recuperação.** A chave é `tenant_id + actor_id + client_action_id`. Depois de conferir o alcance atual e o pátio da reserva, o servidor compara processo, encargo, tipo, papel, ID do tomador e intenção booleana de reemissão. Divergência retorna `409 idempotency_conflict`, inclusive concorrência pela mesma chave. Replay devolve o documento gravado e seu snapshot sem repetir o despacho, mesmo se a configuração mudou. Para uma ação legada com DPS numerada, o POST devolve a nota quando conferem a cobrança, o tomador, o valor e os dados de serviço registrados para a cobrança. Sem DPS numerada, a tentativa legada com identidade conferida devolve `409 legacy_issue_intent_unknown` no POST e é recuperável pelo GET autenticado da mesma cobrança com a mesma chave e papel. A prévia legada dispensa a intenção e o vínculo atual. O POST e a prévia de recuperação deixam o despacho intacto. Uma nova chave representa um novo pedido.

**Códigos e despacho.** O documento da reserva e da prévia reservada inclui os campos públicos `serviceCode` (interno), `municipalServiceCode` (`null` para histórico sem o campo) e `provisionMunicipalityCode`. Os demais campos privados do snapshot continuam fora do DTO. A reserva grava documento e intenção de despacho na mesma transação. A chamada externa ocorre pela porta `NfseIssuerPort`, com lease, chave estável e consulta ao provedor antes de reenvio. Documento histórico sem código municipal pode ser lido e fica fora da seleção de novos despachos. A porta padrão permanece fechada. A implantação depende de aprovação tributária vigente, catálogo ACTIVE comprovado, emissor autorizado e ativado, marco B aceito e prova do adaptador autorizado serializando o par município/código municipal.

**Demais respostas.** Acesso fora do alcance atual ou do pátio original devolve `404 process_not_found`. O POST com chave nova e cobrança inexistente no processo autorizado devolve `404 charge_not_found`. Parâmetros da tentativa incompletos ou inválidos devolvem `400`. Também se aplicam as recusas vigentes de processo, pátio, liquidação, valor positivo, tomador, regra, emissor e exclusividade da nota viva.

**Auditoria.** `fiscal.document.issue_requested` e `fiscal.document.read`, `resourceType: fiscal_document`, `resourceId` opaco e metadados allowlisted (`status`, `replayed`). Nome, documento e endereço do tomador nunca entram em log, trilha de auditoria ou resposta.

#### Lista de documentos fiscais (B-NFSE-TELA)

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| GET | `/fiscal/documents` | `fiscal_documents:read` + tela fiscal (exceto painel do processo) + escopo de pátio do ator | `{ items, summary, filteredSummary, pagination, total_amount_cents }`. `pagination.totalItems`, `total_amount_cents` e `filteredSummary` usam todos os filtros da lista, antes da paginação e no mesmo snapshot. `filteredSummary = { byStatus, stuck }`, com `{ count, totalAmount }` por situação. `summary = { total, byStatus, stuck, totalAmount }` preserva o universo do escopo, sem situação, pátio explícito, busca ou datas. Valores `totalAmount` são strings decimais canônicas. `total_amount_cents` é inteiro seguro em centavos. `DRAFT` e `UNKNOWN` aparecem e contam como `PROCESSING`. Sem filtro de situação, entram todas as situações. Por padrão, somente notas não arquivadas. |
| GET | `/fiscal/documents/daily-summary` | `fiscal_documents:read` + tela fiscal + escopo de pátio do ator | Mesmos filtros da lista para notas com emissão, agregadas por dia civil em São Paulo. Sem datas, últimos 30 dias até hoje. Máximo de 92 dias (`422 daily_period_too_long`). `data = { from, to, total_items, total_amount_cents, days, previous }`; `days` tem `{ date, total_items, total_amount_cents }` para cada dia, inclusive dias sem emissão. `previous` traz datas e totais do período imediatamente anterior de mesma duração. `Cache-Control: private, no-store`. |
| GET | `/fiscal/documents/:documentId` | `fiscal_documents:read` + escopo de pátio do ator | Detalhe da nota visível. Com a chave efetiva `screen:finance.fiscalDocuments`, inclui `origin: { yardId, processId, serviceDescription }`. Sem a chave, responde 200 com o detalhe e omite `origin`. A descrição vem da classificação gravada no snapshot da emissão e vale `null` quando ausente. Documento inexistente ou fora do escopo retorna 404. |

`yard_id` e `page_size` aceitam os mesmos valores de `yardId` e `pageSize`; pares simultâneos são recusados. `branch_id` e `jurisdiction_profile_id` aceitam UUIDs e estreitam, respectivamente, pela filial e perfil do processo; eles também restringem o resumo, sem ampliar o escopo do ator. A lista usa 12 itens por página por padrão e ordena por emissão decrescente, com nulos por último e ID decrescente como desempate. A lista aceita `q` (até 100 caracteres, busca literal sem distinção de caixa no número do documento e, apenas com `parties:read_personal`, no nome do tomador) e `sort=<issued_at|number|amount_cents|status>:<asc|desc>` (nulos por último, desempate por ID decrescente). Esses filtros também são aplicados na consulta interna de relatório. Período completo usa `issued_from` e `issued_to` em UTC; período incompleto ou inválido é recusado. A busca por outros campos e a publicação do relatório permanecem fora deste corte.
| GET | `/fiscal/process-summaries?processIds=` | `fiscal_documents:read` + escopo de pátio | Resumo por processo para a lista de Processos: `[{ processId, documentTypes, canOpen }]`, 1..100 ids por pedido; pátio fora do escopo não aparece. A tela mostra "Nota disponível" (`canOpen`), "Nota pedida" (NFS-e sem PDF) ou "—". |

A tela canônica é `/finance/documentos-fiscais`; `/finance/invoices` redireciona para ela.

#### Ações por documento (B-LEG-M07-04a-2)

| Método | Caminho | Permissão RBAC | Descrição |
|---|---|---|---|
| POST | `/fiscal/documents/:documentId/refresh` | `fiscal_documents:refresh` + escopo pessoal do pátio | Consulta o emissor novamente e responde `200`. Para nota municipal em `CANCELLING`, a confirmação de emissão conserva o estado. Só a resposta explícita de cancelamento muda para `CANCELLED` e libera o encargo. |
| POST | `/fiscal/documents/:documentId/cancel` | `fiscal_documents:cancel` + escopo pessoal do pátio | Solicita cancelamento com `{ client_action_id, reason }`. NFS-e retorna `202`. CT-e confirmado exige motivo de 15 a 255 caracteres e retorna `200` quando cancelado, `202` durante confirmação, `422` por estado, motivo ou recusa do emissor, `409` por conflito de chave ou intenção em aberto e `503` quando o emissor está fechado. O DTO do CT-e inclui `cancelledAt`, `cancelPending` e `replayed`. |
| POST | `/fiscal/documents/:documentId/archive` | `fiscal_documents:archive_rejected` + escopo pessoal do pátio | Arquiva rejeitada com `{ client_action_id }`; `200`. |

As três chaves são concedidas somente por pessoa e não se implicam. A checagem da chave ocorre antes da busca; falta de chave → `403 permission_required`. Depois dela, documento inexistente, de outra organização ou fora da atribuição pessoal de pátio → mesmo `404 not_found`, antes de replay, porta ou escrita. `UserAccessScope` pessoal `ORGANIZATION` vale para qualquer pátio da organização; marca de gestor não substitui a atribuição. O GET por ID continua com `fiscal_documents:read` e publica `capabilities` como conjunção de estado compatível, chave individual e escopo pessoal. Sem `read`, a resposta da ação fica no recibo mínimo `{ id, status }`.

**Configuração fiscal.** Os POSTs `/api/v1/fiscal/service-classifications`, `/api/v1/fiscal/tax-rules` e `/api/v1/fiscal/issuer-settings` exigem `effectiveFrom` (AAAA-MM-DD, 422 `fiscal_vigency_required` quando ausente). Classificação exige `branchId` ou `allBranches: true` (422 `fiscal_scope_required`). O recorte F03 exige a organização inteira para gravação geral (403 `branch_scope_forbidden` para o ator restrito). A regra exige `source` (422 `fiscal_source_required`). Código duplicado entre DRAFT e ACTIVE retorna 409 `fiscal_service_code_exists` na organização ou `fiscal_tax_rule_ambiguous` no mesmo escopo fiscal. GET /api/v1/fiscal/configuration devolve `allBranches` em classificação, `needsCompletion` nos três cadastros e `ambiguous` em classificação e regra quando houver duplicidade não retirada nas linhas visíveis. A referência de credencial fica fora da resposta.

POST /fiscal/service-classifications relê a concessão do autor na transação de criação; concessão retirada resulta em 403 branch_scope_forbidden sem gravação. A classificação geral exige organização inteira.
### 3.17.0 Fiscal · Catálogo municipal e serviço fiscal por cobrança

Todas as quatro portas abaixo exigem `fiscal_config:manage`. O papel sem a chave recebe 403. O recurso inexistente ou fora do alcance retorna o mesmo 404, com `reason: not_found`. A configuração do vínculo exige alcance pessoal do pátio. Registrar fonte e publicar exigem organização inteira para classificação geral ou alcance direto da filial para classificação local. O pátio pessoal não concede escrita na classificação.

- `GET /api/v1/fiscal/configuration` inclui `municipalConfiguration` para quem tem a chave fiscal: `configurableYards` e `classifications` editáveis por filial ou organização, com `canRecordMunicipalEvidence` e `canActivate` por registro. Cada pátio informa `id`, `name`, `branchId`, `cityIbgeCode` e `active`. Use a lista para a seleção inicial. Acessos de leitura de documentos continuam usando o contrato fiscal existente.
- `GET /api/v1/fiscal/yards/:yardId/charge-service-links` responde `{data:{yard,configurableYards,entries}}`. Cada entrada contém `kind`, `serviceCatalogId`, `serviceCatalogName`, `classificationId`, `status`, `reason` e `options`. As opções trazem ID, descrição, código interno, código municipal, IBGE, fonte versionada e vigência. `linked` traz vínculo elegível, `unlinked` tem `classificationId: null`, e `invalidated` conserva o ID gravado para permitir limpar ou substituir a seleção. Classificações gerais valem sem filial; locais exigem a filial do pátio. A vigência inclui o início e exclui o fim, pelo dia de São Paulo.
- `PUT /api/v1/fiscal/yards/:yardId/charge-service-links` recebe, por exemplo, `{"kind":"DAILY","serviceCatalogId":"1e6555c1-131b-411d-bae4-ffdc34ae4767","classificationId":"b3e5d66f-5a2f-43bd-9475-ce311ed15cac"}`. Os dois IDs são campos explícitos. `serviceCatalogId: null` identifica a modalidade manual de `ADDITIONAL` ou `ADJUSTMENT`. `classificationId: null` limpa somente aquela chave. Catálogo usa `REMOVAL`, `DAILY` ou `ADDITIONAL` conforme a modalidade tarifária. Uma chave catalogada nunca usa o vínculo manual. A resposta retorna a chave salva, ID selecionado e estado.
- `PUT /api/v1/fiscal/service-classifications/:classificationId/municipal-evidence` recebe `{"serviceMunicipalityCode":"3550308","municipalServiceCode":"14.01","municipalSourceRef":"https://municipio.example/legislacao/2026-12/tabela-servicos.pdf#item-14.01"}`. O exemplo usa um endereço ilustrativo. O responsável fiscal registra o código tal como consta na fonte oficial pública e identifica a edição/publicação na referência. A API registra a declaração da fonte e não consulta o site. Em `DRAFT`, os três campos são gravados juntos. Em `ACTIVE` legado que ainda não tem evidência, só é possível comprovar o mesmo código municipal já cadastrado.
- `POST /api/v1/fiscal/service-classifications/:classificationId/activate` publica explicitamente a classificação `DRAFT` não CT-e, com comprovação municipal, vigência válida e código interno sem outro ocupante. A resposta retorna `ACTIVE` com `approvedBy` e `approvedAt`. Publicação, evidência e alteração de vínculo são auditadas. O código municipal pode repetir em municípios distintos, com códigos internos distintos.

Motivos de indisponibilidade em `entries[].reason` e nas recusas de domínio: `charge_item_not_billable`, `yard_municipality_required`, `classification_required`, `classification_outside_yard_branch` (vínculo gravado), `classification_cte`, `classification_not_active`, `classification_not_effective`, `classification_evidence_required` e `classification_municipality_mismatch`. A edição de evidência pode retornar `classification_evidence_not_editable` ou `legacy_municipal_code_mismatch`; a publicação pode retornar `classification_not_publishable` ou 409 `fiscal_service_code_exists`.

O cadastro é consumido na emissão a partir da fatia 3. O piloto exige fonte oficial validada e publicação pelo responsável fiscal, aprovação tributária vigente, emissor autorizado, prova do adaptador real e aceite do marco B.

### 3.17.1 Fiscal — abertura e impressão da NFS-e (B-LEG-M07-06a)

As três leituras abaixo exigem `fiscal_documents:read`, organização do ator autenticado e escopo do **pátio atual** do processo. Fora do pátio, sem pátio, de outra organização, processo desconhecido ou ID de caminho malformado recebem o mesmo `404 process_not_found` nas leituras por processo. O gestor de grupo com marca ativa e vínculo vigente pode alcançar os pátios da organização pelo autorizador fiscal existente; a permissão de leitura continua obrigatória.

| Método | Caminho | Resposta |
|---|---|---|
| GET | `/impound-processes/:processId/charges/:chargeId/nfse/pdf` | PDF oficial do emissor municipal com bytes idênticos, ou DANFSe nacional renderizado localmente a partir do XML privado com digest verificado. `Content-Type: application/pdf`, `Content-Disposition: attachment` com nome opaco, `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` e CSP. Para o emissor municipal, a porta de produção segue o controle de liberação da integração. |
| POST | `/fiscal/cte-sequences` | Exige `fiscal_config:manage` e alcance de organização inteira. Recebe `{profile_id,confirmed_last_number}` e responde 201 com o número inicial e o registro da confirmação. Repetição idêntica retorna 200 e a posição atual. Confirmação divergente retorna 409. Perfil fiscal inelegível retorna 422. |
| POST | `/impound-processes/:processId/cte` | Exige `fiscal_documents:issue`, `screen:patios:processo:cte` e alcance do pátio. Recebe `{confirmationVersion,origin,destination,recipientRole,stateRegistration?,client_action_id}`. Confere a versão vigente e o tomador cadastrado. Com o emissor fechado devolve 503 `cte_dispatch_closed`, sem reservar documento, ocupar cobrança ou consumir número. |
| GET | `/impound-processes/:processId/cte/transport-confirmation` | Exige `fiscal_documents:issue`, `screen:patios:processo:cte` e alcance pessoal do pátio do processo. Retorna `200 {data:null}` ou `200 {data:{version,origin,destination}}`. Cada extremo contém `city`, `uf` e `ibge`. |
| PUT | `/impound-processes/:processId/cte/transport-confirmation` | Mesmas permissões. Recebe `{expectedVersion,origin,destination}`, versão `0` para o primeiro ato. Retorna `200 {data:{version,origin,destination,documentType}}`. A repetição imediata da mesma confirmação pelo mesmo autor reaproveita a versão gravada. Uma edição baseada em versão anterior recebe 409. O ato grava o trajeto e não emite documento nem consome número. |
| GET | `/impound-processes/:processId/cte` | Exige `fiscal_documents:read` e alcance do pátio atual do processo. `200 {data:[{id,documentType:"CTE",number,status,issuedAt,canCancel,details:{totalAmount,currency,recipientName,origin,destination,accessKey,yardName}}]}`. Os campos de `details` são textos ou `null`. O valor é decimal com duas casas, o tomador vem do retrato do CT-e e o trajeto da confirmação vinculada ao documento. Um processo autorizado sem CT-e retorna lista vazia. `canCancel` exige CT-e confirmado, permissão efetiva `fiscal_documents:cancel` e alcance pessoal do pátio gravado no CT-e. Processo ausente ou fora do alcance retorna 404. |
| GET | `/impound-processes/:processId/fiscal-documents` | `200 {data:[{id,chargeId,documentType,status,canOpen,issuedAt}]}`; `[]` para processo autorizado sem nota. `canOpen` só para NFS-e `CONFIRMED`/`CANCELLED` com referência externa não vazia. CT-e aparece com `chargeId: null`, `number` e `canOpen: false`. |
| GET | `/fiscal/process-summaries?processIds=<UUID,...>` | `200 {data:[{processId,documentTypes,canOpen}]}`; omite processos de outro pátio, sem pátio, de outra organização, desconhecidos e sem nota. Aceita 1 a 100 entradas UUID, deduplica antes da consulta e recusa 101 mesmo repetidas. |

**Erros.** `403 permission_required`; `404 process_not_found` ou `document_not_found` em leitura por processo; `409 document_not_printable` para estado diferente de `CONFIRMED`/`CANCELLED`; `409 document_not_available` sem referência do emissor; `503 issuer_closed` quando a porta de produção está fechada; `503 issuer_unavailable` para falha do emissor, PDF inválido ou maior que 10 MiB; `400 process_ids_invalid` para resumo vazio, ID inválido ou mais de 100 entradas. Erro do PDF é JSON, sem cabeçalho nem byte de arquivo. A resposta pública e a auditoria não expõem emissor, credencial, snapshot privado, endereço, documento pessoal, URL ou chave de storage. `fiscal.document.print_requested` registra pedido atendido pelo serviço após validar os bytes; não atesta impressão física.

**Canal nacional v1.02 (B-NFSE-NACIONAL).** A NFS-e nacional usa as rotas fiscais existentes. A emissão e a consulta de recuperação dependem de um runtime nacional configurado. No boot com canal apto, as rotas fiscais recebem o mesmo serviço Prisma usado pelo worker. Nesse serviço, uma nova reserva nacional depende da disponibilidade do canal e da evidência municipal vigente. A consulta e o cancelamento revalidam a disponibilidade antes de acessar o emissor da nota. O worker exige persistência Prisma, worker habilitado, `NFSE_NATIONAL_ENABLED=true` e o canal correspondente disponível. A flag tem valor padrão `false`. A implantação do canal depende da homologação v1.02, de credencial autorizada e da aprovação de ativação. O GET de PDF nacional lê o XML privado íntegro da nota já confirmada ou cancelada e produz o DANFSe localmente.

### 3.17.2 Fiscal — rito antes de estorno, reabertura e ajuste manual (B-LEG-M07-04c)

Fonte: `src/modules/fiscal/fiscal-reversal.guard.ts`. Um documento fiscal **vivo** — `DRAFT`, `PROCESSING`, `UNKNOWN`, `CONFIRMED` ou `CANCELLING` — exige o rito fiscal concluído antes de estornar, reabrir ou ajustar o ledger do processo (D7, opção A do dono). A tentativa **falha fechada** com `422` (`code: FISCAL_RITO_REQUIRED`, `reason: fiscal_rito_required`) e **não grava nada** — zero estorno, zero ADJUSTMENT, zero evento, zero carimbo. `REJECTED` e `CANCELLED` são terminais e **não** bloqueiam. A consulta usa somente `tenant_id` do ator autenticado + `process_id` sob RLS/FORCE (papel `NOSUPERUSER NOBYPASSRLS`); nunca lê `tenant_id`/`yard_id` de body, header ou parâmetro.

**Onde a trava se aplica** (os escritores de estorno/reabertura):

| Operação | Condição da D7 |
|---|---|
| `POST /impound-processes/:processId/charges/settle` (quitação/reconciliação) | somente quando há estorno de **líquido ≠ 0** (`estornosLiquidos.length > 0`); quitação comum e reconciliação sem estorno não consultam a D7 |
| `POST /impound-processes/:processId/release/revert` | antes da primeira escrita de revogação |
| `POST /impound-processes/:processId/settlement-receipt/:id/reverse` | sempre, antes da primeira escrita |
| `POST /impound-processes/:processId/charges` com `kind: ADJUSTMENT` | `total_amount` **diferente de zero** (positivo ou negativo); zero, `REMOVAL` e `ADDITIONAL` não consultam |
| `PATCH /impound-processes/:processId` (correção da data de entrada) | somente com a passagem aberta e quando o recálculo gera estorno de líquido ≠ 0; encerrada, a correção não mexe em cobrança (B-CORRECAO-DEPOIS-DA-SAIDA) |

**Ordem e preservação.** Sem a(s) permissão(ões) da rota, `403` antes de qualquer consulta fiscal; processo fora do pátio, de outra organização ou ausente, `404` uniforme (sem oráculo); a validação do alvo do ADJUSTMENT (`422`) precede a D7; `409` de idempotência/estado da rota permanece. O corpo do `422` não revela id, status, tipo, pátio ou organização da nota — mensagem estável, sem eco de dado interno.

**Desconto no transporte (P-03-9).** No lançamento manual de um ajuste negativo ligado ao encargo de remoção, depois da validação do rito fiscal, o servidor recusa `422 transport_discount_exceeds_net` se o valor do encargo mais seus ajustes deixaria o líquido abaixo de zero. Para desconto em moeda diferente da cobrança, retorna `422 transport_discount_currency_mismatch`. A validação ocorre sob a trava do processo, antes de gravar cobrança ou evento. Zero é aceito.

### 3.17.3 Fiscal — nota lançada à mão

Caminhos sob `/api/v1`. O processo precisa pertencer à organização autenticada e o pátio atual deve estar no alcance do ator. O pátio registrado na nota é histórico. Um processo encerrado pode receber o lançamento.

| Método | Caminho | Permissão | Resposta |
|---|---|---|---|
| POST | `/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:issue + screen:patios:processo:nfse | 201 com a nota e replayed. |
| GET | `/impound-processes/:processId/manual-fiscal-documents` | fiscal_documents:read | 200 com a lista do processo, justificativa em `justification`, observação em `notes` e motivo da anulação em `voidReason`. Observação e motivo são nulos quando ausentes. O retorno também inclui notas anuladas. |
| POST | `/impound-processes/:processId/manual-fiscal-documents/:documentId/void` | fiscal_documents:issue + screen:patios:processo:nfse | 200 com a nota anulada e replayed. |
| POST | `/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:issue + screen:patios:processo:nfse | 201 com os dados públicos do arquivo. Envie um arquivo no campo `file` de um multipart. |
| GET | `/impound-processes/:processId/manual-fiscal-documents/:documentId/files` | fiscal_documents:read | 200 com a lista de arquivos, inclusive de nota anulada. |
| GET | `/impound-processes/:processId/manual-fiscal-documents/:documentId/files/:attachmentId` | fiscal_documents:read | 200 com o arquivo verificado para download. |

Os dados públicos de cada arquivo são `id`, `fileName`, `extension`, `contentType`, `sizeBytes`, `status` e `uploadedAt`. O envio devolve 400 quando a requisição não é multipart ou o campo de arquivo está ausente ou inválido, 413 para tamanho acima do limite, 415 para tipo ou conteúdo incompatível, 422 para arquivo infectado e 503 quando a verificação estiver indisponível. A permissão ausente devolve 403. A nota, o processo e o arquivo fora do alcance ou da associação da rota devolvem 404. O envio valida os bytes antes de armazenar e recusa o quinto arquivo com 409 `attachment_limit_reached` ou o envio para nota anulada com 409 `entity_voided`. O DELETE genérico de arquivo da nota devolve 409 `ATTACHMENT_RETAINED` depois da validação de posse e permissão. Para corrigir um arquivo, anule a nota e faça outro lançamento.

O lançamento recebe documentType (NFSE ou CTE), documentNumber, issueDate, accessKey ou documentUrl, notes opcional, justification e client_action_id. A anulação recebe reason e client_action_id. Envie a data em YYYY-MM-DD e o identificador de ação com 8 a 128 caracteres. O número fiscal mantém zeros à esquerda. A chave precisa ter 44 dígitos e dígito verificador válido. O link declarado precisa usar HTTPS em subdomínio de gov.br e estar livre de credenciais. O servidor ignora campos adicionais.

O envelope data contém id, processId, documentType, documentNumber, issueDate, documentUrl, origin, status, voidedAt, createdAt e updatedAt. A escrita acrescenta replayed. O lançamento repetido com o mesmo identificador de ação e corpo canônico devolve a mesma nota. A anulação repetida com o mesmo motivo devolve a nota já anulada. Cada alteração registra uma trilha na mesma transação, com a justificativa do lançamento ou o motivo da anulação. A anulação conserva o histórico e libera a chave e o número para novo lançamento.

| HTTP | Motivos |
|---|---|
| 400 | invalid_enum, client_action_id_required |
| 403 | permission_required, screen_permission_required |
| 404 | process_not_found no lançamento e na lista, document_not_found na anulação. Cada operação usa a mesma resposta para objeto inexistente, fora da organização, fora do alcance ou documento fora do processo indicado. |
| 409 | process_not_eligible para processo em remoção, idempotency_conflict para ação repetida com corpo diferente, duplicate_access_key para chave já em nota manual ativa ou emitida e não cancelada, duplicate_document_number para mesmo número, tipo e data ativos no processo, void_reason_conflict para motivo diferente em nota já anulada. |
| 422 | yard_required para processo sem pátio que o ator tem alcance de consultar, document_number_invalid, issue_date_invalid, issue_date_future, access_key_invalid, access_key_check_digit, url_not_allowed, credential_in_url, key_or_url_required, notes_too_long, justification_required, void_reason_required, justification_sensitive. |
| 500 / 503 | manual_document_write_failed para falha de gravação. |

Os erros de validação identificam o campo em error.field. A justificativa aceita 10 a 500 caracteres depois de aparar, e o motivo de anulação aceita 5 a 200. Ambos recusam sequências de 11 dígitos, inclusive com separadores, e indicadores de e-mail ou link.

### 3.17.4 Estorno da quitação de balcão (B-LEG-M03-08a, fluxo `023`)

`POST /impound-processes/:processId/settlement-receipt/:id/reverse` — corpo fechado com `client_action_id` (1 a 120 caracteres), `reason` (3 a 500), `vehicle_location` opcional (`OUTSIDE` ou `IN_YARD`) e `spot_id` UUID obrigatório com `IN_YARD`. Outra chave dá 400 `unknown_field`, motivo vazio 400 `required_field`. O estorno é sempre do ato inteiro; não há campo de valor.

Para processo `RELEASED`, `OUTSIDE` mantém a saída e reabre as cobranças; `IN_YARD` desfaz a saída na custódia, ocupa a vaga livre do mesmo pátio, libera o congelamento e a data de cobrança e reabre as cobranças. Para `AUCTIONED`, `AUCTION_CLOSED` ou `CLOSED`, somente o lançamento financeiro é estornado: cobranças, processo e lote permanecem como estavam. Em `LOTTED`, sem arremate, as cobranças são reabertas e o lote não muda. A localização e a vaga fazem parte do pedido idempotente.

Uma transação só: contra-lançamento de mesmo valor na mesma conta; o título da quitação vai a **cancelado** (aberto, cobraria a mesma dívida outra vez); salvo no acerto apenas financeiro, todas as cobranças que o ato marcou, e só elas, voltam a ficar em aberto e um evento `SETTLEMENT_REVERSAL` entra na trilha de custódia. O requisito de quitação da liberação em andamento volta a pendente, sem mexer na autorização; o recibo original não muda e ganha um registro de estorno com motivo, autor e hora.

Resposta 201 (200 na repetição do mesmo pedido, com `replayed: true`): `{ data: { id, settlementId, reversedAt, reversedByName, reason, amount, currency, reopenedChargeCount, replayed } }`. Sem organização, título, lançamento nem identificador do autor. Auditoria `charging.settlement_reversed`: só `{ reopenedCount, replayed }`.

| Situação | Resposta |
|---|---|
| Recibo inexistente, de outro processo, de outro pátio ou de outra organização | 404 `settlement_not_found`, o mesmo corpo |
| Quitação pela internet, após a conferência de alcance | 409 `online_settlement_refund_required`, sem estorno no balcão. A devolução passa pelo provedor. |
| Mesma chave com outro recibo, motivo, localização ou vaga | 409 `duplicate_action` |
| Recibo já estornado por outro pedido | 409 `settlement_already_reversed` |
| Situação não contemplada ou `RELEASED` sem localização | 409 `reversal_not_allowed` |
| Estorno `IN_YARD` com retorno em andamento, ligado à passagem de origem por reentrada ou revogação pós-saída | 409 `reversal_return_in_progress`. Retorno encerrado ou cancelado permite o estorno. |
| Vaga indisponível ou de outro pátio | 409 `spot_not_available` |
| Mês fechado (o de hoje ou o do recebimento) | 422 `period_closed` |
| Recebimento conciliado com o banco | 422 `entry_reconciled` |
| Nota fiscal viva | 422 `fiscal_rito_required` |
| Título alterado, ou recebimento já desfeito, no Financeiro | 409 `settlement_title_changed` |
| Cobranças ou título mudaram durante o ato | 409 `settlement_state_changed` |
| Há dia devido que não pôde ser lançado (sem serviço de diária ou sem tarifa vigente na entrada): dia que o sistema tinha estornado, ou qualquer dia quando a liberação está aberta | 409 `reversal_needs_daily_review` |

Nada é gravado em nenhuma recusa. Antes do dinheiro, na mesma transação, o ato lança os dias devidos que estão sem cobrança, com o motor e a tarifa da varredura (a vigente na entrada): o devido depois do estorno já traz os dias que correram e os que a quitação tinha retirado, sem repetir dia já lançado. Dia dispensado por pessoa continua dispensado. Se a quitação desfeita era a que tinha parado a diária (B-PAGOU-PARA-DIARIA), a conta volta a correr desde o dia do pagamento desfeito, no mesmo ato; estornar um recibo gravado depois da parada (uma taxa paga depois) não a religa. Veículo do sistema antigo em conferência não lança nem recusa por isso; quem lança é a conferência.

Efeitos declarados: relatórios de recebimentos por data deixam de listar o recebimento estornado, dentro de mês ainda aberto; com liberação em andamento, a contagem de diárias segue parada como em qualquer liberação não paga.

### 3.17.3 Reentrada no pátio e repetição segura do estorno (B-LEG-M01-05b)

`POST /impound-processes/:processId/reentry` exige simultaneamente `impound:create` e `impound:transition`. O corpo contém `reason` (`ERROR_CORRECTION`, `CUSTODY_EXTENSION` ou `NEW_REMOVAL`) e `client_action_id` UUID. Uma origem efetivamente encerrada (`RELEASED`, `TRANSFERRED_OUT` ou `RELEASED_BY_COURT`) gera uma nova passagem `IN_REMOVAL`, ligada por `originProcessId`, no mesmo pátio, com entrada declarada no início do próximo dia civil do fuso do pátio. Cobranças, pagamentos, notas, saída e release não são copiados. Replay do mesmo ator, ação e conteúdo devolve o mesmo ato; conteúdo divergente recebe `409 reentry_client_action_payload_mismatch`; uma segunda passagem da mesma origem recebe `409 reentry_origin_already_reentered`.

`POST /impound-processes/:processId/release/revert` passa a exigir também `client_action_id` UUID (`400 invalid_client_action_id` quando ausente ou inválido). O mesmo ator, ação e conteúdo normalizado devolve a mesma reversão mesmo depois de `REVOKED`, sem repetir evento ou suspensão; conteúdo divergente recebe `409 revert_client_action_payload_mismatch`. O processo da rota faz parte do conteúdo: o mesmo `client_action_id` em outro processo recebe o mesmo 409, sem dados da liberação anterior. A dupla porta existente da rota e a proibição de auto-revogação permanecem. Depois da saída (`RELEASED`), a mesma rota, com o mesmo corpo, revoga o ato sem desfazer a liberação: ela continua `COMPLETED`, e cobranças, pagamentos, notas e saída não mudam. No mesmo ato nasce um processo de retorno `IN_REMOVAL`, ligado por `originProcessId`, e a resposta traz `returnProcessId` ao lado de `data` (campo ausente nos demais casos). A entrada desse processo é a hora da recepção, nunca antes do início do dia civil seguinte à saída no fuso do pátio; os dias fora não geram diária. Nesse caso a rota pede também o pátio no alcance do usuário (senão `404 process_not_found`) e `impound:create` (senão `403 return_process_forbidden`). Recusas, sem escrita: `409 release_authority_self_revert`, `409 release_authority_missing`, `409 release_authority_decision_missing`, `409 release_already_revoked` e `409 reentry_origin_already_reentered`. A repetição de uma chave usada antes da saída devolve a visão antiga, sem criar processo.

---

### 3.N — Verificação de conteúdo de upload e egresso de arquivo (B-O6R-07b · Ω6R-SEC-004)

Fonte: `src/modules/evidence/{upload-gate,content-sniff,evidence-scanner.factory,serve-verified-file,storage-key-scope}.ts`.
Vale para as **5 vias de ingresso de bytes** e as **4 rotas de download de arquivo**. **Zero migration.**

**Regra:** os códigos que já existiam em cada via **não mudam**; o que o gate acrescenta usa a **família de
código da própria via**, com o mesmo `reason` em todas. Preservados: 404 cross-tenant, 409 de
idempotência/estado (`already_uploaded`, `evidence_metadata_required`, `work_order_mismatch`), 413/400 de
tamanho, 400 de campo, 403 de permissão — e a **ordem**: 409/403/404 da via precedem 415/422/503 do gate.

| Via | Rota | Sniff: bytes ≠ declarado / sem assinatura / assinatura fora da allowlist | Scanner `infected` | Scanner indisponível |
|---|---|---|---|---|
| V1 | `POST /api/v1/mobile/evidence-uploads` | **NOVO** `415 UNSUPPORTED_MEDIA_TYPE` · reason `content_type_mismatch` \| `content_unrecognized` \| `unsupported_media_type` (+ evento `evidence.upload.rejected` com o mesmo reason). O `400 unsupported_content_type` do MIME **declarado** permanece e roda antes | `422 UNPROCESSABLE_ENTITY / evidence_rejected` (vigente) | `503 SERVICE_UNAVAILABLE / evidence_scan_failed` (vigente). Armazenamento (B-EVIDENCIA-DURAVEL): `503 SERVICE_UNAVAILABLE / evidence_storage_unavailable` — produção sem armazenamento durável (antes do scanner) ou falha do provedor ao gravar (depois dele) |
| V2 | `POST /api/v1/attachments` | **NOVO** `415 ATTACHMENT_UNSUPPORTED_MEDIA_TYPE` · mesmos reasons (o `415 unsupported_media_type` do declarado permanece, no parser) | `422 ATTACHMENT_REJECTED / evidence_rejected` (vigente) | `503 ATTACHMENT_SCAN_UNAVAILABLE / scan_unavailable` (vigente) |
| V3 | `POST /api/v1/work-orders/:workOrderId/attachments` | **NOVO** `415 WORK_ORDER_ATTACHMENT_UNSUPPORTED_MEDIA_TYPE` · mesmos reasons | `422 WORK_ORDER_ATTACHMENT_REJECTED` (vigente) | `503 WORK_ORDER_ATTACHMENT_SCAN_UNAVAILABLE` (vigente) |
| V4 | `POST /api/v1/mobile/checklist-runs/:runId/attachments` (ramo multipart) | **NOVO** `415 CHECKLIST_ATTACHMENT_UNSUPPORTED_MEDIA_TYPE` · mesmos reasons (o `400 mime_type_not_allowed` do declarado permanece — inconsistência **pré-existente** e declarada, `P-O6R-B07B-CODIGOS-INCONSISTENTES`) | **NOVO** `422 CHECKLIST_ATTACHMENT_REJECTED / evidence_rejected` | **NOVO** `503 CHECKLIST_ATTACHMENT_SCAN_UNAVAILABLE / scan_unavailable` |
| V5 | `POST /api/v1/damages/:damageId/attachments` | **NOVO** `415 DAMAGE_ATTACHMENT_UNSUPPORTED_MEDIA_TYPE` · mesmos reasons | **NOVO** `422 DAMAGE_ATTACHMENT_REJECTED / evidence_rejected` | **NOVO** `503 DAMAGE_ATTACHMENT_SCAN_UNAVAILABLE / scan_unavailable` |

**B-AV-REAL — implementação do scanner real.** `EVIDENCE_SCANNER=clamav` resolve um cliente próprio
`node:net` do protocolo `INSTREAM`; as famílias HTTP acima permanecem inalteradas. Limite interno do clamd
com `AlertExceedsMax` é tratado como `infected` com `scanReason: "scan_limit_exceeded"` (422); pane,
timeout, protocolo inválido, base desconhecida/velha e `StreamMaxLength` incompatível continuam `failed`
(503). Identidade da organização/evidência, segredo, resposta bruta e bytes nunca entram no fio além dos
frames do arquivo nem no corpo público.

V4 e V5 **não tinham scanner nenhum** antes deste bloco (nem Noop): as famílias 422/503 delas nascem aqui,
espelhando nominalmente o módulo `attachments` (Ω4C PR-01) — mesmos `reason`, mesma mensagem, mesma posição
(nada persistido, nenhum órfão no storage).

**Ordem das três recusas de conteúdo (415):** (1) bytes irreconhecíveis → `content_unrecognized`; (2)
assinatura fora da allowlist **da via** → `unsupported_media_type`; (3) assinatura ≠ tipo declarado →
`content_type_mismatch`. A allowlist de V1 é `image/jpeg,image/png`; a das irmãs vem de
`CHECKLIST_STORAGE_ALLOWED_MIME_TYPES` (default `image/jpeg,image/png,image/webp,application/pdf`).

**Egresso — `GET .../download` das 4 rotas de anexo (E1–E4), delta:**

| Header | Antes | Agora |
|---|---|---|
| `Content-Type` | tipo da LINHA (isto é, o declarado pelo cliente no upload) | **tipo derivado dos BYTES no ato do download** (∈ jpeg/png/webp/pdf) ou `application/octet-stream` |
| `Content-Disposition` | `inline; filename="…"` | `attachment; filename="<ASCII saneado>"; filename*=UTF-8''<pct>` (RFC 6266/8187 — `filename` antes de `filename*`) |
| `X-Content-Type-Options` | só pelo helmet global | `nosniff`, também explícito na resposta |
| `Content-Security-Policy` | — | `default-src 'none'; sandbox allow-downloads` |
| `Cross-Origin-Resource-Policy` | só pelo helmet global | `same-origin`, também explícito |
| `Cache-Control` | — | `private, no-store` |
| `Content-Length` | quando conhecido | idem, com `strictContentLength` ligado |

Status e erros (200/404/409 `attachment_not_ready`) **inalterados**. `GET /portal/v1/owner/photos/:opaqueRef`
(E5) **inalterado** — já servia `image/jpeg` re-codificado por Jimp.

**Leitura por chave — guard de tenant (todas as 4 rotas + E5 por herança):** a `storage_key` da linha tem de
começar no `tenant_id` **da própria linha** (descontado o prefixo S3 vigente). Chave fora do tenant devolve o
**mesmo** `404 attachment_file_not_found` que "sem chave" — a recusa não revela que o objeto existe.

**Corpo 201 de V1 (`mobile_evidence_file_upload@2026-06-18.b108`) — INALTERADO em forma.** `status: "stored"`,
`mime_type`/`content_type` = tipo **verificado** (igual ao declarado sempre que aceito, porque divergência é
415), demais campos idem. **A versão do contrato não muda**: nenhum campo novo, nenhum status novo no corpo; o
que muda são códigos HTTP de recusa, que o app já trata genericamente (415 → `UPLOAD_FAILED`, 422 →
`UPLOAD_REJECTED`, 503 → `SCAN_FAILED` em V1 / `UPLOAD_FAILED` em V4 — divergência pré-existente entre os dois
arquivos Dart, registrada em `P-O6R-B07B-MOBILE-RETRY-PERMANENTE`). Em todos eles o blob local é
**preservado** (o `delete` do blob só ocorre dentro de `_isStoredStatus`).

**Env:** `EVIDENCE_SCANNER` (`noop` | `unavailable`), default por `NODE_ENV` — `production` (staging incluso)
→ `unavailable`; dev/test → `noop`. `noop` em produção é **recusado no boot**. Enquanto
`P-O6R-B07B-SCANNER-AV-REAL` não existir, produção e staging respondem **503 a todo upload**.

---

## 4. Catálogo fixo e ajuste individual de permissões (B-LEG-M11-03)

Todas as rotas exigem `users.manage`; a organização vem exclusivamente do ator autenticado. Respostas usam
allowlist e não expõem `tenant_id`, chaves de storage ou credenciais.

- `GET /api/v1/users/:userId/permission-grants` — lista concessões e negações do usuário na organização ativa.
- `GET /api/v1/users/:userId/screen-access` — diagnóstico de acesso a telas para `tenant_admin`. Respeita o alcance de leitura do usuário-alvo e devolve o mesmo `404 user_not_found` da consulta de ajustes. Em `data`, devolve `target.state`, `catalogVersion` e `screens`, com nome, módulo, padrão, ajuste vigente, resultado e bloqueio por ação.
- `POST /api/v1/users/:userId/permission-grants` — cria ou reativa o par `permission` + `effect` (`allow`/`deny`),
  com `reason` obrigatório. `allow` exige validade final, exceto `mobile:tow:intake`, `work_orders:create` e `auction:pickup_authorization_revoke`, que podem ser permanentes; `deny` pode não ter fim. Permissão fora do catálogo → 400.
- `DELETE /api/v1/users/:userId/permission-grants/:grantId` — revogação lógica; recurso de outra organização não
  é revelado. **B-USUARIOS-POR-PATIO (E-01):** só revoga a liberação DA pessoa da URL: a rota procura o `grantId`
  na lista daquela pessoa e o serviço confere de novo; liberação de outra responde `404 grant_not_found` (igual à
  inexistente), para todo autor. As três rotas de liberação também são recortadas por alcance: fora da vista, `404`;
  visível e maior, `403`.

O backend recompõe o acesso em toda requisição: categoria + complementos + `allow`, removendo todo `deny` vigente.
Negação vence todas as demais fontes. Alterar ou revogar grava auditoria e encerra todas as sessões ativas do
usuário-alvo na mesma transação da concessão; o usuário precisa entrar novamente para receber o conjunto novo.

## 5. Permissões e contratos de cobrança/pagamento (B-LEG-M03-01)

Versão canônica: `m03_access@2026-12-16.b-leg-m03-06a`, em
`src/modules/charging/m03-access.contract.ts`. Rotas internas aplicáveis exigem cumulativamente o módulo
contratado, a permissão do ato e a permissão `screen:*`; ausência de qualquer uma responde 403
`FORBIDDEN/permission_required`. A organização vem somente do ator autenticado.

- Encargos: `charging:read|create` + `screen:impound_charges`; quitação:
  `charging:settle` + `screen:impound_settlement`.
- Cobrança on-line: leitura exige `impound_payments:read`; criação exige `charging:online_payment`; ambas também
  exigem `screen:impound_online_payment`.
- `GET /api/v1/impound-payments/held?page=1&page_size=25` lista intenções com saldo retido, limitadas à organização
  e ao alcance do ator, inclusive na contagem. Exige `impound_payments:read` e `screen:impound_online_payment`.
  Resposta `{ data, pagination: { page, pageSize, total } }`; por intenção retorna processo, placa, saldo em centavos,
  motivo, instante do pagamento e fatos monetários. Os fatos apresentam saldo, motivo e pendência da cobrança e
  discriminam os movimentos com `occurred_at` e `posting_date` (`null` enquanto não houver lançamento).
  A mesma trilha de fatos acompanha `GET /api/v1/impound-processes/:processId/online-payments` mesmo se uma devolução
  esgotou o retido. A lista de retidos omite documento, link de pagamento e identificadores externos.
- `POST /api/v1/impound-processes/:processId/online-payment/reissue` exige as permissões da emissão e o mesmo corpo
  com `intentId` da cobrança anterior e `clientActionId` obrigatório. Retorna 202 com a intenção ou 409
  `cancellation_unconfirmed` se faltar confirmação do cancelamento Stripe, ou 409 `held_funds_pending` se houver retido.
  A reemissão exige escolher um meio, Pix ou crédito. O mesmo ator e a mesma chave devolvem a intenção já criada no processo.
  Após um 409 por resposta incerta do Stripe, a intenção anterior pode estar em `cancel_requested`. Repita o mesmo POST
  com a mesma chave para consultar o Checkout e concluir a substituição. Enquanto a baixa aguarda confirmação,
  nenhuma intenção substituta segue para despacho. A varredura pode concluir a baixa da intenção anterior e sua reserva.
  O runtime usa a sessão do Stripe Checkout vinculada à intenção. A disponibilidade segue os portões da emissão.
- `POST /api/v1/impound-processes/:id/online-payments/:intentId/apply-held` (E8) exige `charging:settle` e
  `screen:impound_settlement`. Corpo `{ client_action_id, note? }`, com chave obrigatória e nota de até 1000 caracteres.
  Retorna 200 com `{ data: { receipt } }`. O recibo do primeiro ato é devolvido também ao repetir a mesma chave com o
  mesmo corpo. Reutilizar a chave do ator para outro pedido responde 409 `client_action_id_reused`. Processo/intent fora
  de alcance ou inexistente responde 404 `process_not_found`. A precedência financeira é 409 `nothing_due`,
  409 `held_amount_short`, 409 `online_ingress_pending`, 422 `period_closed`. A E8 aloca ingressos efetivados na conta
  de origem, com a competência do ato resolvida a partir das fontes, e preserva duplicados para devolução.
- Catálogo de serviços e tarifas: poder CRUD correspondente + `screen:billing_catalog`.
  `GET /api/v1/tariffs/:tariffId?example_quantity=30` inclui `data.example` para comparar tarifas por quantidade.
  Exige também `service_catalog:read`. A quantidade é decimal positiva, com até duas casas, e inteira para `UNIT`.
  A prévia aplica franquia e teto do serviço, com consumo inicial zero. Retorna `informedQuantity`, `chargedQuantity`,
  `franchiseApplied`, `capApplied`, `capReached`, `unitAmount` e `totalAmount` (`capReached` é booleano e os
  demais são decimais em texto). Moeda e vigência ficam no detalhe da tarifa. O exemplo é nulo para tarifas sem
  serviço específico, sem modalidade ou `AMOUNT` (valor digitado no lançamento). Sem o parâmetro, o detalhe mantém
  seu formato. A prévia não grava cobranças nem confirma a aplicabilidade da tarifa a um veículo.
- O gestor de unidade ligado à autoridade pode ler, projetar e lançar encargos, mas não quitar, estornar,
  cancelar ou gerar cobrança on-line.
- Os fluxos legados `013`, `015`, `017`–`023`, `025` e `034` têm família de erro e escopo de idempotência
  congelados no contrato. `implementation: planned` não publica rota nem antecipa os blocos financeiros seguintes.
- **Ingresso de evento do provedor (fluxo `018`, B-LEG-M03-06a).** O fluxo `018` está `active` SOMENTE para o
  ingresso durável do evento do provedor da taxa de pátio: recebimento, recibo global idempotente
  `(provider, external_event_id)` e entrega na fila durável de reconciliação, com reconsulta server-side e
  consumidor fail-closed (zero efeito financeiro). A quitação financeira do pátio é da 05b e não faz parte deste
  fluxo; a ausência de tarifa ou valor na reconsulta mantém o evento retomável (`pending_reconciliation`), nunca
  baixa um valor zerado.
- **Conta do pátio no pagamento on-line.** `PATCH /yards/:yardId` devolve 422 `YARD_INCOMPLETE` (`yard_incomplete`) ao retirar a conta de um pátio que permaneceria ativo ou reativar um pátio sem conta. Pátios legados sem conta podem atualizar os demais campos. A retirada de conta de pátio inativo com intenção de pagamento viva ou valor retido devolve 409 `YARD_ACCOUNT_IN_USE` (`yard_account_in_use`).
- `POST /impound-processes/:processId/online-payment` exige que a conta financeira vinculada ao pátio do processo exista, esteja ativa e seja em BRL. Caso contrário, devolve 422 `ONLINE_PAYMENT_UNAVAILABLE` (`yard_account_missing`) com a mesma resposta para todos os casos, antes de gravar intenção, referência ou fila. A repetição idempotente que devolve uma intenção existente continua funcionando.
- **Reconsulta interna (B-LEG-M03-06c).** `POST /api/v1/impound-processes/:processId/online-payment/requery` exige
  `impound_payments:requery` e `screen:impound_online_payment`. Aceita chamada sem corpo ou com `{}`. Campos extras
  recebem 400 `invalid_body` após a conferência do alcance. Processo fora do alcance, inexistente ou sem cobrança
  a consultar recebe 404 `process_not_found`. A intenção e a referência ao provedor vêm do vínculo persistido.
  Com a consulta indisponível, retorna 503 `requery_unavailable`.
  - A resposta é `{ data: { status: "confirmed" | "pending_reconciliation" } }`. A confirmação descreve o fato do
    provedor. Para saber quanto foi aplicado ao débito, releia a cobrança e confira `appliedCents`. Sem evento
    autêntico associado à intenção e à conta ou sem prova monetária suficiente, a situação continua pendente.
  - Um evento original recuperado utiliza o recibo global e o reconciliador do webhook. Se o recibo já existe, a
    reconsulta e a entrega do webhook reutilizam o mesmo fato. A baixa não se duplica. Se a projeção falhar depois
    da baixa, a reconciliação permanece retomável.
- **Reembolso parcial.** O Stripe exige chave de idempotência para um valor parcial. O adaptador consulta o histórico da mesma intenção e reconhece a operação pela marca persistida no reembolso, inclusive depois de o provedor descartar a chave do cabeçalho. O cabeçalho continua protegendo as chamadas concorrentes durante a janela do provedor.
  O Asaas aceita a opção na assinatura. Seu POST de reembolso continua enviando o valor convertido para reais, ou corpo vazio no total, e traduzindo o estado do provedor. A opção não é enviada ao Asaas. A deduplicação de parciais no Asaas permanece sem garantia do adaptador e sem homologação nesta entrega.

- **Meios no Stripe.** A cobrança on-line do pátio aceita Pix, boleto e cartão de crédito. Uma solicitação
  com débito retorna 422 `ONLINE_PAYMENT_UNAVAILABLE` / `payment_methods_insufficient` antes de gravar a intenção.
  A resposta da intenção inclui `boletoLine` e `boletoUrl` sob as mesmas permissões de `payUrl`. Os campos
  valem `null` quando o provedor não os entrega e não entram na auditoria. Para boleto, o Stripe devolve o
  link do Checkout em `payUrl` enquanto a sessão está aberta. Ao recuperar
  uma sessão Stripe expirada durante o despacho, a fila registra a falha e encerra a intenção se aquela for a
  única cobrança e não houver valor pago registrado, liberando um novo pedido.
- O portal público não recebe papel ou token do ERP; permanece em BFF/sessão opaca e allowlist próprios.
- **Fronteiras de pagamento (B-LEG-M03-09a).** A quitação manual (`charges/settle`, fluxo `015`) e a cobrança
  on-line (`online-payment`, fluxo `017`) recusam, ANTES de qualquer normalização, leitura de valor ou escrita,
  dois corpos:
  - **baixa agrupada multimeio** — o formulário morto `financeiro-031` fica **só no histórico** (decisão Q11=B,
    `D-MIG-LOTE-DECISOES-NA-RECOMENDACAO`): propriedade `payments`, `parts`, `payment_methods`, `paymentMethods`,
    `allocations`, `tenders`, `split` ou `installments` → 422 `grouped_multimeans_historical_only`;
  - **dado bruto de cartão** — o ERP nunca recebe PAN/CVV/validade; o checkout é hospedado (a cobrança `cobranca-2-015`
    é substituída por checkout hospedado): propriedade `card_number`/`cardNumber`/`pan`/`cvv`/`cvc`/validade em
    snake/camel, ou o contêiner `card`, qualquer que seja o valor → 422 `hosted_checkout_required` (precede o agrupado).
  A recusa é por **presença** da propriedade (mesmo com valor vazio/`null`/`false`/`0`), e a resposta e a auditoria
  **nunca ecoam** o nome nem o valor do campo — só `code`, `reason` e mensagem neutra.
  - **Recusa por nome/estrutura em qualquer profundidade (EM-PR893-J893CX01-R3).** A varredura de cartão e de baixa
    agrupada é **recursiva** (objetos e arrays, teto de profundidade 6, sem ciclo) e **caixa-insensível**: nome de
    cartão aninhado (`creditCard:{number,cvv}`, `metadata:{cardNumber}`, `cards:[{pan}]`), em caixa/idioma diferente
    (`CVV`, `CardNumber`, `cartao`) ou por segmento também recusa com 422 `hosted_checkout_required`. O agrupado casa
    por **nome inteiro** normalizado, e por isso `methods` **não** é agrupado, mas `paymentMethods` é.
  - **Allowlist da quitação manual (EM-R3).** Depois da fronteira, chave de **topo** fora de
    `{client_action_id, amount, account_id, payment_method, occurred_at, note, settlement_note, charge_ids}` (snake e
    camel) → 400 `unknown_field`, sem escrita; a reconciliação `amount:"0.00"` (sem conta/meio) segue aceita.
  - **Data do pagamento na quitação manual (B-FECHA-BALCAO-QUITACAO-TELA).** `occurred_at` só com a data (`AAAA-MM-DD`, dia do
    Financeiro, São Paulo) vale agora se for hoje e o fim daquele dia se já passou; instante completo segue como veio.
    Recusas sem escrita: 422 `settlement_date_in_future` e 422 `settlement_date_before_freeze` (antes do dia do
    congelamento). Em dinheiro (`payment_method: "cash"`), só o dia de hoje: outra data, em qualquer forma, dá 422
    `settlement_cash_date_not_today`, porque o dinheiro entra no caixa aberto agora; sem caixa aberto, 422
    `cash_session_required`. A repetição do mesmo envio devolve o recibo antes dessas duas conferências. A quitação parcial (`charge_ids`) não estorna diária: o acerto fica para o ato que cobre tudo.
  - **Quitou tudo, a diária para (B-PAGOU-PARA-DIARIA).** O ato que cobre tudo o que está em aberto para a conta na data do
    registro (com a liberação aberta, na do congelamento): varredura, guia, prévia e portal deixam de contar diária dali em
    diante. Parcial não para; `occurred_at` com data para trás também não, enquanto sobrar dia devido até o registro; acerto
    de valor zero só para se já entrou dinheiro no processo; pagar antes de o veículo entrar não isenta a estadia. Dia que
    venceu antes do pagamento e ainda não estava lançado continua devido. Taxa nova é cobrada sozinha e não religa a diária.
    Nenhum campo novo na resposta.
  - **Correção da data de entrada com a liberação aberta (B-GRV-CORRECAO-ENTRADA-DIA-FINAL).** `PATCH /impound-processes/:id`
    lança as diárias que passam a ser devidas; sem serviço de diária ou tarifa vigente na nova data, 422
    `entry_correction_daily_unpostable`, e nada é gravado.
  - **PAN em texto livre é MASCARADO, não recusado (EM-R3; Q-893-PAN-TEXTO).** Número de cartão (13–19 dígitos
    Luhn-válidos, com separadores comuns — espaço, ponto, hífen, barra, dois-pontos, quebra de linha — e com texto ao
    redor, inclusive PAN seguido de validade) escrito em campo de observação livre (`note`/`settlement_note`/
    `settlementNote` no manual; `payerName` no on-line) tem seus dígitos trocados por `*`, **exceto os 4 últimos**, e o
    **pagamento é ACEITO**. O PAN completo nunca é persistido (nem no fingerprint, que usa o texto já mascarado) nem
    ecoado em resposta/log/auditoria. Um falso positivo (CNPJ/telefone Luhn-válido citado na observação) só mascara
    parte do texto — **nunca recusa**. Decisão do dono (21/12, Q-893-PAN-TEXTO): mascarar e aceitar.
  - **Repasse no MVP — conta Stripe única, sem split (B-LEG-M03-09b).** A cobrança on-line do pátio entra numa única conta Stripe da organização, sem Stripe Connect e sem divisão no provedor. O livro da cobrança sem divisão registra o valor do serviço e a tarifa do provedor, com margem zero. O rateio interno usa o valor do serviço. Receber no Stripe não confirma o repasse. Se uma guia pendente antiga contém margem, a fila comum bloqueia o envio e preserva o livro original. A nova emissão após vencimento usa a regra vigente na data da nova guia.
  - `methods` na cobrança on-line **é a lista de meios que o checkout hospedado pode oferecer** (Pix, crédito, débito),
    nunca parcelas nem alocações de uma baixa agrupada; segue válido e cria **uma única intenção bruta**.
  - **Livro na rota durável, um meio só (B-LEG-M03-05, fatia 05b-1-R2).** Com **um** meio em `methods`, a criação
    grava, na mesma transação da intenção, o retrato do livro (`impound_payment_ledgers`, as partes YARD, MANAGER e
    PLATFORM_MARGIN, com bruto = devido + margem + tarifa) e a linha da fila (`patio_charge_outbox`), e responde 202.
    Com **2 ou 3** meios, ou sem `methods`, a resposta segue 422 `channel_disabled` sem nenhuma linha gravada (a
    cobrança on-line exige a escolha de um meio antes da criação). Recusas do caminho de um meio, todas sem escrita:
    422 `ONLINE_PAYMENT_UNAVAILABLE` com `reason` na lista fechada `ledger_inputs_unset`, `ledger_yard_unset`,
    `provider_tariff_not_configured`, `provider_tariff_invalid`, `provider_tariff_overflow`,
    `provider_tariff_dimensions_unresolved`, `provider_not_found`, `ledger_amount_mismatch`,
    `recipient_resolution_failed`, `platform_margin_invalid`, `platform_margin_external_destination`, `split_amount_mismatch`, `split_destination_invalid`;
    409 `ONLINE_PAYMENT_CONFLICT` (`ledger_replay_conflict`); falha de banco → 500 `unknown_error`, sem o texto do
    erro nem nome de tabela no corpo. Sem a porta de entradas configurada, a composição de produção recusa com
    `ledger_inputs_unset`.
  - **Repetição, pátio e prazo na criação (B-GRV-PAGAMENTOS-PLATAFORMA).** Repetir a `client_action_id` com o mesmo
    pedido devolve a cobrança já criada; com outro pedido (processo, meio ou pagador), responde 409
    `client_action_id_payload_mismatch`, sem escrita. Cobrança anterior a esta regra não tem o resumo do pedido para
    comparar e também responde 409. Processo sem pátio responde 422
    `process_yard_missing`. Se o bruto calculado não fechar com o
    devido, a margem e a tarifa ao centavo, a criação responde 500 e nada é gravado. A página de pagamento vence junto
    com a cobrança, com teto de 24 horas; prazo menor que 30 minutos não abre página no provedor.
  - **Aviso do provedor (B-GRV-PAGAMENTOS-PLATAFORMA).** A rota do aviso só confere a assinatura do corpo cru (qualquer
    assinatura `v1` do cabeçalho, até 300 segundos de diferença para mais ou para menos), grava o recibo e enfileira:
    não consulta o provedor. A tarefa em segundo plano liga o aviso à cobrança relendo o provedor; aviso de ajuste que
    não é de cobrança do pátio termina sem efeito, e o que ainda não dá para ligar fica para nova tentativa. A baixa
    exige cobrança paga e a composição do serviço com o destino da tarifa e a forma de repasse declarados; sem isso o
    recibo fica pendente, sem lançamento.
  - `cadastros-1-005` não vira tela nova: taxa e prazo de pagamento pertencem ao M04. O vínculo fiscal pertence ao M07.
  - Ato singular com valor **acima ou abaixo** do devido continua `409 amount_mismatch`, sem escrita e **sem troco
    automático** (o troco da baixa agrupada pertence só ao acervo).
- Processo fora do recorte de pátio do usuário responde como processo de id desconhecido (404), em todas as rotas de
  cobrança. O recorte é decidido de novo dentro da transação de cada ato e de cada leitura de dinheiro: processo
  movido de pátio ou pátio revogado depois da primeira checagem dá o mesmo 404, sem nada gravado (B-LEG-M03-03r).

### Reconciliação do acervo M10 (05a)

`POST /api/v1/legacy-import/batches/:batchId/reconciliation/m10` exige `legacy_import:write` e
`legacy_import:read_reconciliation`. Envie sem corpo ou com `{}`. O servidor usa a organização
e o usuário autenticados. Um lote concluído retorna `201` com `data.reportVersion` igual a
`m10_parity@1`, `data.status` por dimensão (`map_integrity` e `field_parity`),
`data.overallStatus`, `data.integritySha256` e `data.generatedAt`. Cada dimensão e o estado geral podem ficar
`ok`, `blocked` ou `nothing_compared`. O último indica ausência de comparação e não autoriza a virada.
O resultado de cada dimensão informa `acervo`, `compared` e `held`: contagens de registros do acervo,
registros comparados e registros retidos, respectivamente. Um registro parcialmente retido pode aparecer
nas duas últimas contagens.

O relatório usa o acervo M14 e o estado do destino no instante da geração. A operação do ERP após
a virada pode produzir novas diferenças. Divergências da versão 1 ficam em espera, com contagens
e referências internas opacas. M08 e M02 entram pela integridade do mapa, incluindo o run de
vistoria no M02. M01, M06 e M13 permanecem fora da comparação desta fatia
(`P-M1005A-SEM-PROJECAO`).

A rota responde `400 invalid_batch_id` ou `400 unexpected_body`, `403` sem as permissões,
`404 legacy_import_batch_not_found` para lote indisponível e `409` com
`batch_not_done`, `legacy_import_load_in_progress` ou `reconciliation_concurrent`.

`GET /api/v1/legacy-import/batches/:batchId/reconciliation` mantém as permissões
`legacy_import:read` e `legacy_import:read_reconciliation`. O parâmetro `version` aceita
`legacy_reconciliation@1`, `legacy_reconciliation@2` e `m10_parity@1`. Com `version`, devolve apenas o relatório
selecionado. Sem parâmetro, verifica cada versão e, quando há mais de uma, inclui `data.reports` em ordem de versão.
O primeiro relatório fornece os campos principais, e o estado do lote reflete todas as versões.
Versão desconhecida retorna `400 invalid_report_version`. Versão com linhas incompletas ou hash inconsistente retorna
`409 reconciliation_integrity_mismatch`. Para M10, o relatório preserva `status` e `dimensionStatuses`.
Ao gravar, um hash divergente para a mesma organização, lote e versão é recusado. A prontidão confere a
partição de linhas de todas as versões; os totais públicos vêm da primeira versão.

Quando o lote tem um resumo de repasses válido no ponto de retomada, a resposta inclui
`data.m05PayoutSummary` com `version: 1`, `rowsRead`, `rowsArchived`, `draftsCreated` e
`issuesByCode` com os contadores de `M05_E01` a `M05_E06`. O resumo pertence ao lote, inclusive na consulta
por versão. Contagens de leitura e acervo diferentes deixam o relatório `blocked`. Um resumo presente
sem versão identificável ou com formato inválido na versão 1 fica fora da resposta e bloqueia as duas consultas.
Um lote antigo sem o campo preserva a prontidão calculada pelos demais controles.
Uma versão futura ou desconhecida deixa a conferência `blocked` e o resumo fica fora da resposta. O campo
`data.m05PayoutSummaryBlockReason` traz `"resumo de versão não reconhecida"` quando o resumo está presente sem
versão reconhecida, no GET padrão e no GET por versão.
A carga que solicita a projeção de repasses M05 só conclui com um resumo de versão 1 persistido,
válido e com contagens de leitura e acervo iguais.


## 5-bis. Acervo do sistema velho — resumo e filtros de pessoas (B-LEG-M11-08b-0)

Leitura só (GET). A organização vem só do ator autenticado; `tenant_id` em query, corpo ou cabeçalho não muda o
recorte. Identidade de plataforma → 403 `platform_identity_forbidden`. Fonte financeira só entra para quem tem
`legacy_archive:read_financial`, também na contagem por fonte. Respostas sem senha, chave, caminho, armazenamento,
base64 nem id de organização.

A fonte financeira `conferencia_evidencia@1`, na tela `yard`, entrega `signals`, `frozenUnpaid`, `openCharge` e `items` por veículo mapeado ainda no pátio. Os itens incluem descrição, quantidade e valores somente quando a regra de preço pode ser comprovada; valores desconhecidos são nulos. A projeção exige as quatro fontes completas do mesmo pacote; na falta da prova, registra ocorrência e não cria resumos. A leitura exige `legacy_archive:read_financial` além das permissões da tela.

- `GET /api/v1/legacy-archive/summary?screen=<yard|people|access_log|media>` — portões: `legacy_archive:read` + a
  chave da tela (`read_yard`, `read_people`, `read_access_log`, `read_media`); tela ausente ou inválida → 400
  `screen_invalid`. Resposta `{ data: { screen, sources: [{ key, total }], people? } }`: `sources` traz só as
  fontes que o ator pode ler, inclusive as de total 0, em ordem de total decrescente e nome crescente. `people`
  (só em `screen=people`): `users { total, test, bySituation { ativo, inativo, apagado, oculto }, lastImportedAt }`,
  `profiles { total }`, `byProfile [{ company, level, name, users }]` (nome do perfil pelo par empresa + nível;
  perfil repetido no par = `name: null`), `destination` e `accessByMonth` (abaixo).
- As fontes `vistoria`, `vistoria1`, `vistoriacarro`, `vistoriamoto`, `vistoriacaminhao` e `vistoriareboque` na tela de pátio usam o alcance de organização, filial concedida ou pátio vinculado ao registro. Listagem, contagem, cursor, detalhes, anexos e exportações aplicam o mesmo recorte. Os endpoints de anexos do registro também exigem `legacy_archive:read_media`. A indisponibilidade do leitor de alcance devolve 503.
- **Repasse do sistema antigo (`B-LEG-M05-04a`, só leitura).** `GET /api/v1/legacy-archive/payouts` e
  `GET /api/v1/legacy-archive/payouts/:groupId`. Exigem juntas `legacy_archive:read`, `legacy_archive:read_yard` e
  `legacy_archive:read_financial`; identidade de plataforma → 403 `platform_identity_forbidden`. Um item por cobrança
  antiga, com as linhas do pátio e do gestor em `parts`. Filtros da lista: `processId`, `from`, `to` (`AAAA-MM-DD`),
  `status`, `limit` (1–200, padrão 50) e `cursor`; campo desconhecido, inclusive organização, → 400 `filter_unknown`.
  Resposta `{ data: [{ id, processId, legacyChargeLabel, date, status, amountCents, taxCents, municipalTaxCents, parts,
  incomplete, warning }], meta: { nextCursor, total } }`; cada parte traz `{ role: yard|manager|unknown, status,
  amountCents, balanceCents, feeCents, taxCents, municipalTaxCents, issuedAt, dueAt, paidAt }`. Os valores saem como
  foram gravados, em centavos: nada é recalculado, valor ilegível é `null` e valor ou imposto que diverge entre as
  linhas é `null` no item. `incomplete: true` quando não há exatamente uma linha do pátio e uma do gestor com valor e
  saldo. O alcance do usuário (organização, filial ou pátio) recorta a lista, o total e o detalhe; registro sem pátio
  provado só aparece para quem vê a organização inteira, e o que está fora do alcance responde 404. Linhas de teste
  não entram.
- `GET /api/v1/legacy-archive/records` ganha `meta.total` (registros do mesmo filtro, sem o cursor) e, em
  `source_table=usuarios`, `legacyContext` em cada linha: `{ situation, profileName, lotation { yard, sector, uop,
  delegacia } }` (nomes pelo elo do importador dentro da organização; sem elo, mais de um elo ou outro modelo-alvo =
  `null`), mais `migration` e `lastAccessOn` (abaixo).
- `GET /api/v1/legacy-archive/records/:recordId?include_media_counters=true` pode acrescentar
  `data.media_counters`, com itens `{counter_column, declared, found, difference}`. Aplica a permissão de
  leitura de pátio e o alcance do detalhe. A chave aparece apenas com resultado elegível e não vazio.
  Com parâmetro ausente ou falso, o detalhe conserva a projeção padrão.
- **Inclusão no pátio.** Envie `screen: "yard"`, `mode: "include_in_yard"`, `motivo`, `entry_date` (data civil
  no fuso do pátio) e `target` com `yard_id`, `profile_id`, `origin_authority` e ao menos um de `vehicle_plate`,
  `vehicle_chassis` ou `vehicle_renavam`. As duas rotas exigem `legacy_archive:read`, `legacy_archive:read_yard`,
  `legacy_archive:promote` e `impound:create`, além do alcance do registro e do destino.
  `POST /api/v1/approvals/legacy-archive-promotions` recebe também `record_id` e devolve `201` com
  `data: { approval, historical_record_id }`. O fluxo de aprovações exige decisão em até 24 horas por outro
  administrador da organização, com a exceção do único administrador ativo e elegível para inclusão, com justificativa.
  `POST /api/v1/legacy-archive/records/:recordId/promotions` recebe o mesmo pedido e `approval_id`. Devolve `201`
  na inclusão ou `200` na repetição, com `data: { process_id, historical_record_id, effective_from, reused }`.
  O processo nasce em recepção. Se já houver processo aberto para a identidade, devolve `409`
  `open_process_same_identity`; `error.existing_process` (ID, pátio, situação e entrada) aparece apenas quando
  esse processo estiver ao alcance do ator. Sem fonte de carga aprovada e compatível, a inclusão fica indisponível (`503`).
- Filtros de pessoas na lista: `situation` (`ativo`, `inativo`, `apagado`, `oculto`, `inativo_ou_apagado`; 400
  `situation_invalid`), `profile_company` + `profile_level` juntos (400 `profile_invalid`), `q` de 2 a 80
  caracteres em nome, e-mail ou código (usuários) e descrição ou código (perfis) (400 `q_invalid`), `destination`
  e `access_month`. Situação, perfil, destino e mês só em `usuarios`. Na aba Pessoas, `q` vale em `usuarios`
  e `perfil`. Filtro de Pessoas em fonte sem suporte recebe 400 `people_filter_not_supported_for_source`.
- Nas demais abas do Acervo, `q` de 2 a 80 caracteres pesquisa os valores dos campos liberados na projeção:
  texto por trecho sem diferenciar maiúsculas de minúsculas e números pelo valor exato. O alcance do usuário
  e o termo valem para a página e para `meta.total`. O cursor muda só a página. O resumo conserva o recorte global.
- Situação no sistema velho: apagado (`us_apagado` marcado) > inativo (`us_status` não marcado) > oculto
  (`us_oculto` marcado) > ativo; "marcado" = `true`, `1` ou texto `s`/`sim`/`1`/`true` sem caixa e sem espaço nas
  pontas (o mesmo da reconciliação de usuários).
- Destino na migração (Q-08B-1 = A): `people.destination` (contagem por status da reconciliação + `without_decision`,
  soma = total), `legacyContext.migration` (`{ status, reason, nextAction }` ou `null`) e o filtro `destination`
  (lista separada por vírgula desses valores; 400 `destination_invalid`) só para quem tem `legacy_archive:read` +
  `legacy_archive:read_people` + `users.read` no conjunto efetivo (papel ou concessão individual). Sem isso, as
  chaves não aparecem e o filtro responde 403 `destination_permission_required`.
  Após aprovar o vínculo de organização, a reconciliação classifica a conta de autoridade ativa e sem comprovação recente como `authority_review` / `authority_without_recent_proof` / `review_authority_individually`, antes de avaliar o mapa de permissões. O ID vem de `us_autoridade`. Nulo, vazio, espaços e zero numérico ou textual seguem o fluxo de empresa, inclusive com `us_id_s2p` preenchido. Conta de autoridade apagada ou inativa fica em `blocked_historical`. A exibição segue as permissões existentes do acervo e reflete a decisão persistida.
- Acesso ao sistema velho (Q-08B-2 = A): só as linhas de entrada no sistema; o usuário é o registro cujo (empresa,
  código, nome normalizado) é igual ao da linha e é único na organização; acesso sem par único conta à parte.
  `people.accessByMonth` = 12 meses até o último mês com entrada registrada, `[{ month, users, unidentifiedAccesses }]`;
  `legacyContext.lastAccessOn` = data civil do último acesso identificado; filtro `access_month=AAAA-MM` (400
  `access_month_invalid`). Só com `legacy_archive:read_access_log`; sem ela, as chaves não aparecem e o filtro
  responde 403 `access_log_permission_required`.
- O total do resumo e o `meta.total` da lista usam o mesmo filtro: todo número da tela sai de uma resposta do servidor.

- `POST /api/v1/legacy-import/holds/:issueId/complete` completa um pátio em espera. Exige sessão da organização,
  alcance da organização inteira, autorização de executar importação e `legacy_import:hold_resolve`. Recebe
  `{ answers, confirmSharedAccount? }` e retorna `{ data: { yardId } }`. Aplica os critérios do cadastro de
  pátio. Uma pendência já decidida retorna 409 `issue_already_decided`.
- `POST /api/v1/legacy-import/run` executa ou ensaia a carga de um pátio. Exige sessão da plataforma com
  `platform:legacy-import:run` e organização de destino vinculada à sessão, ou papel de administrador da organização
  com `legacy_import:run`. Nos dois casos, exige alcance da organização inteira, conferido antes de ler a fonte. Recebe
  `{ targetYardLegacyId, dryRun, tables? }`, sem outras chaves; a organização vem só
  da sessão e a fonte vem só do servidor.
  - `dryRun: true` não grava e retorna `{ data: { dryRun: true, targetYardLegacyId, tables } }`.
    Em `patios`, cada item de `holds` traz `sourceTable`, `sourceKey`, `field` (primeiro campo faltante) e
    `fields` (todos os campos faltantes, na ordem da validação).
    Em `usuarios`, a prévia consulta vínculos, e-mails cadastrados e decisões de revisão na organização.
    Na retomada, também consulta o desfecho registrado para a origem no lote. A espera retorna uma
    referência opaca e o motivo, sem expor a ficha do usuário.
  - `dryRun: false` retorna `{ data: { dryRun: false, targetYardLegacyId, batchId, state, rowsRead, rowsWritten,
    rowsHeld, rowsSkippedStructureOnly, completionPath? } }`, com as contagens em texto. `completionPath` é o caminho
    da janela de completar cadastro na Área de espera; só vem quando a carga deixou pendência que o ator pode completar.
  - Recusas: 400 `legacy_import_run_body_invalid`, `legacy_import_yard_target_invalid`, `legacy_import_dry_run_invalid`
    ou `legacy_import_tables_invalid`; 403 `legacy_import_run_required` ou
    `area_needs_whole_company`; 404 `legacy_import_yard_target_not_found`;
    409 `legacy_import_destination_required` ou `legacy_import_source_mismatch`, entre outras; 503
    `legacy_import_source_unavailable` enquanto não houver fonte aprovada, ou `access_scope_unavailable` se o alcance
    não puder ser lido.

## 5-ter. Acervo do sistema velho — vistorias antigas do processo (B-LEG-M02-15c)

Leitura só (GET): a vistoria do sistema antigo é prova histórica e não se edita nem se reabre por esta rota.
A organização vem só do ator autenticado; o alcance de filial, pátio e órgão é o MESMO das consultas de
processo já publicadas (predicado canônico do módulo impound), resolvido antes de ler o mapa histórico.

- `GET /api/v1/legacy-archive/processes/:processId/inspections` — portões: `legacy_archive:read` +
  `legacy_archive:read_yard` + `impound:read`. Resposta `{ data: { inspections: [{ id, run_id, epoch,
  vehicle_kind, direction, role, completed_at, items: [{ label, value }] }] } }` em ordem estável (instante
  de conclusão, data de negócio, id); `items` na ordem do modelo histórico, com o rótulo do componente e o
  valor gravado (S/N/A ou texto). Época: `pre_2020`, `y2020`…`y2025` como no mapa; vistoria de 2026 em
  diante (mapa `undetermined` com data válida) tem a época derivada da data civil (`y2026`, …), sem
  reescrever o histórico (P-M02-15A-EPOCA-2026). Processo alcançável sem vistoria antiga → lista vazia.
  Processo inexistente, de outra organização, fora do recorte do ator ou id malformado → o MESMO `404
  LEGACY_ARCHIVE_NOT_FOUND` (`not_found`), sem revelar existência. Identidade de plataforma → `403
  platform_identity_forbidden`; chave ausente → 403; sem leitor de escopo ou do histórico → `503`
  (`scope_reader_unavailable` / `m02_reader_unavailable`), falha fechada, nunca organização inteira.
  Allowlist: nunca payload bruto, `manifest_ref`, `source_key`, hash, `storage_key`, provedor, caminho,
  URL antiga nem organização na resposta.

- `GET /api/v1/legacy-archive/processes/:processId/media` acrescenta `legacy_archive:read_media`
  aos portões das vistorias do processo. Retorna `{ data: { pieces, media_counters } }`.
  Cada peça tem `id`, `kind`, `source_column`, `stage`, `position`, `availability`
  e `size_bytes`. A disponibilidade é `disponivel` quando a peça está armazenada com
  integridade verificada e conteúdo aprovado, `ausente` quando a origem está marcada
  como faltante, e `indisponivel` nos demais casos. Peças pendentes de ingestão
  também trazem a mensagem de apresentação `safe_message`. Cada contador traz
  `counter_column`, `declared`, `found` e `difference`.
- `GET /api/v1/legacy-archive/processes/:processId/media/:attachmentId/file` aplica
  os mesmos portões e serve os bytes da peça vinculada ao processo com as duas
  verificações. A leitura confere novamente o tamanho e a integridade. Peça
  ausente, indisponível ou fora do alcance → `404 LEGACY_ARCHIVE_NOT_FOUND`.
- `GET /api/v1/legacy-archive/media-counters?sourceSystem=&sourceTable=&sourceKey=`
  exige `legacy_archive:read` e `legacy_archive:read_yard` e aplica o alcance do
  ator à origem exata. Retorna `{ data: [{ source_system, source_table, source_key,
  counter_column, declared, found, difference }] }`. A origem alcançável pode ter
  contadores com `found: 0`. Origem sem contadores ou fora do alcance → 404.

## 6. Nota de manutenção

### Documentos fiscais — catálogo de acesso (B-LEG-M07-07p)

A chave de tela `screen:finance.fiscalDocuments` identifica `/finance/documentos-fiscais` e depende de `fiscal_documents:read`. As operações ligadas à tela são `GET /api/v1/fiscal/documents`, `GET /api/v1/fiscal/documents/:id/print`, `GET /api/v1/fiscal/documents/report` e `GET /api/v1/fiscal/documents/daily-summary`. Quem teve a tela negada pelo administrador, ou tem perfil do sistema antigo sem a chave, recebe 403 `screen_permission_required` nessas operações; nos demais perfis a tela decorre de `fiscal_documents:read`, como no menu. A lista pedida com `processId` alimenta o painel do processo e responde também pelas telas Processos e Detalhe do processo. A organização é resolvida pelo ator autenticado.

### 4.0 Veículos a apresentar — portões das rotas (B-LEG-M05-08a)

As rotas de apresentações recortam processos pelo pátio ou pela autoridade concedida; listagem, total e resumo consideram somente o alcance. Processo inexistente ou fora do alcance responde 404 presentation_not_found. Sem leitor necessário, 503 scope_reader_unavailable. Varredura de vencidas isola falhas de regra e propaga falha transitória de banco.

O servidor obtém a organização e o autor da sessão e valida o alcance de pátio. As chaves de apresentação são bloqueadas para `super_admin` e `platform_admin`, inclusive com concessão individual. `tenant_admin` recebe as chaves por concessão explícita.

| Método | Caminho | Permissões | Observação |
|---|---|---|---|
| GET | `/api/v1/impound-presentations` | `presentation:read` | Lista paginada, filtrada pelo escopo de pátio antes da contagem; cada item inclui `version` e `overdue`, verdadeiro quando o prazo passou e a obrigação não foi apresentada nem anulada. O filtro opcional `overdue=true|false` aplica esse mesmo critério antes da contagem e da paginação e pode ser combinado com `notified=true|false`; valores inválidos retornam 400. |
| POST | `/api/v1/impound-processes/:processId/presentations` | `impound:transition` + `release:process` + `presentation:read` | Cria a obrigação a partir da liberação para reparo; o terceiro portão preserva exatamente quem cria hoje. |
| PATCH | `/api/v1/impound-processes/:processId/presentations/:presentationId` | `presentation:manage` | Corrige somente o prazo de obrigação aberta. Corpo `{due_at, reason, expected_version}`; motivo 5–500, versão positiva. Sucesso cria histórico append-only e incrementa `version`; versão antiga/obrigação fechada → 409; organização ou pátio fora do escopo → 404 uniforme; erro não deixa escrita parcial. |
| GET | `/api/v1/impound-processes/:processId/presentations/:presentationId` | `presentation:read` | Detalhe com versão atual, estado, aviso e atos. Dados pessoais do retrato exigem também `parties:read_personal`. |
| GET | `/api/v1/impound-processes/:processId/presentations/:presentationId/history` | `presentation:read` | Inclui o histórico ordenado de versões com o mesmo recorte de dados pessoais. Atos e versões incluem `authorName` quando há autor identificado na organização. |
| POST | `/api/v1/impound-processes/:processId/presentations/:presentationId/corrections` | `presentation:manage` | `{expectedVersion, reason, patch}`. A alteração de dados pessoais exige também `parties:read_personal`. |
| POST | `/api/v1/impound-processes/:processId/presentations/:presentationId/complete` | `presentation:manage` | `{occurredAt, reason, proofId, expected_version}`. Encerra a obrigação e preserva a custódia e as diárias. Versão lida desatualizada recebe 409 `presentation_version_conflict`; versão ausente ou inválida recebe 400. |
| POST | `/api/v1/impound-processes/:processId/presentations/:presentationId/void` | `presentation:void` | Anulação lógica com `{occurredAt, reason, proofId, expected_version}`. Versão lida desatualizada recebe 409 `presentation_version_conflict`; versão ausente ou inválida recebe 400. |
| POST | `/api/v1/impound-processes/:processId/presentations/:presentationId/notify` | `presentation:manage` | `{notificationId, occurredAt, channel, reason, proofId}`. Emite o aviso vinculado e mantém a obrigação aberta. |

A lista retorna `summary.overdueWithoutNotice` e `summary.monthly` com `{month, onTime, late}`, calculados sobre o conjunto autorizado. A lista e o detalhe expõem `NOTIFIED` quando há aviso emitido e a obrigação continua aberta. `overdue` responde ao prazo mesmo nesse estado.

Os atos exigem motivo de 1 a 500 caracteres e o identificador de um anexo armazenado do mesmo objeto e organização. A emissão pela rota de Notificações conserva o portão `impound:notify` e exige `reason` e `proofId` quando o aviso é `REPAIR_PRESENTATION_OVERDUE`. O anexo pode pertencer ao aviso ou à obrigação vinculada. O histórico retorna a referência opaca, sem campos de armazenamento.

### 4.1 Relatórios — base comum (B-LEG-M13-01)

Rotas tenant-scoped; a organização e o usuário vêm somente do ator autenticado.

| Método | Caminho | Permissões | Descrição |
|---|---|---|---|
| GET | `/api/v1/reports/scopes` | `reports:read` ou `reports:yard_removals` | Opções dos filtros já reduzidas ao escopo do usuário: filial, pátio, autoridade, `uops`, `vehicleTypes`, `origins` e `organizationWide`. Quem só tem `reports:yard_removals` recebe apenas `uops`, `vehicleTypes` e `origins` dos pátios dele. |
| GET | `/api/v1/reports/cash-flow-projection` | `reports:read` + `reports:money:read` | Série diária de fluxo de caixa previsto e realizado. |
| GET | `/api/v1/reports/cash-flow-projection/items` | `reports:read` + `reports:money:read` | Itens paginados (lançamentos e títulos) que explicam a série do mesmo período, moeda e alcance. |
| GET | `/api/v1/reports/financial-result` | `reports:read` + `reports:money:read` | Resultado financeiro do mês. Responde `503 financial_result_not_ready` enquanto a fonte não for aprovada. |
| GET | `/api/v1/reports/financial-titles` | `reports:read` + `reports:money:read` | Lista paginada e totais das quatro visões (a receber, recebidas, a pagar, pagas). |
| GET | `/api/v1/reports/financial-titles/export` | anteriores + `reports:export` | CSV/XLSX da mesma consulta; acima de 10 mil linhas responde 202 com job. |
| GET | `/api/v1/reports/exports/:exportJobId` | `reports:read` + `reports:money:read` + `reports:export` | Consulta/baixa do job pelo mesmo usuário e organização. |

Lista e exportação aceitam `view=receivable_open|receivable_paid|payable_open|payable_paid`, `from` e `to` juntos, e `date_type`. Vistas em aberto usam `due` por padrão e aceitam `issue`. Vistas quitadas usam `payment`. O período inclui o dia final.

Os filtros comuns são `branch_id`, `yard_id`, `uop_id`, `authority_id`, `party_id`, `document_type_id`, `history_category_id`, `cost_center_id`, `origin_category_id`, `account_id` e `search`. O servidor rejeita `tenant_id` fornecido na consulta. Se filial, pátio, unidade operacional ou delegacia estiverem fora do alcance da pessoa, responde 403 com `scope_forbidden`.

`limit` e `offset` paginam a lista. A contagem e os totais correspondem à seleção inteira. A exportação usa os mesmos filtros, recebe `format=csv|xlsx` e inclui a linha `TOTAL`. A auditoria registra apenas os campos definidos para a exportação e exclui `tenant_id`, nomes de pessoas, conteúdo de células e caminhos de armazenamento.

A resposta de `GET /api/v1/reports/financial-titles` inclui `data.totalsByCurrency` com `currency`, `totalAmount` e `totalPaidAmount` para cada moeda do recorte inteiro. Com uma moeda, o envelope também traz a moeda e os totais em `currency`, `totalAmount` e `totalPaidAmount`. Com várias, esses três campos são nulos. Com recorte vazio, a moeda é nula e os totais são `"0.00"`. CSV e XLSX separam os subtotais quando há mais de uma moeda.

A resposta inclui `data.pendingReviewCount`, a quantidade de títulos legados do mesmo recorte que aguardam conferência. Esses títulos ficam fora das linhas e dos totais. A exportação síncrona e a do job incluem uma linha com a quantidade pendente quando ela for maior que zero.

#### Resultado do mês (B-LEG-M13-07)

`GET /api/v1/reports/financial-result` recebe `competencia` obrigatória (`YYYY-MM`), `currency` (padrão `BRL`), `branch_id` e `yard_id` opcionais (UUID). Os nomes `competence`, `branchId` e `yardId` também valem; valores diferentes para o mesmo filtro, ou filtro desconhecido (inclusive `tenant_id`), respondem `400 REPORT_INVALID_REQUEST`. A organização e o alcance vêm do ator; filial ou pátio fora do alcance: `403 scope_forbidden`. A resposta sai com `Cache-Control: private, no-store`. A fonte está desligada: até a classificação dos custos ser aprovada, a rota responde `503 financial_result_not_ready`.

#### Projeção diária de fluxo de caixa (B-LEG-M04-06a)

`GET /api/v1/reports/cash-flow-projection` recebe `from` e `to` obrigatórios (`YYYY-MM-DD`, inclusivos, no máximo 366 dias), `branch_id` e `yard_id` opcionais (UUID) e `currency` opcional (padrão `BRL`). A organização vem do ator; `tenant_id` na query é ignorado. Filtro inválido: `400 REPORT_INVALID_REQUEST`; filtro fora do escopo: `403 scope_forbidden`; moedas incompatíveis: `409 REPORT_CURRENCY_MISMATCH`. A data-base é o dia atual no fuso de negócio `America/Sao_Paulo`; `from` anterior a ela retorna `422 projection_from_in_past`, sem inventar saldo histórico.

Resposta `data`: `period {from,to,timezone}`, `currency`, `consolidated`, `openingConfirmedBalance`, `totals {confirmedIn,confirmedOut,forecastIn,forecastOut}`, `overdueOpen {receivable,payable,count}` e `days[] {date,confirmedIn,confirmedOut,forecastIn,forecastOut,confirmedBalance,projectedBalance}`. Valores monetários são strings decimais de duas casas; saldos podem ser `null`. Totais cobrem só o intervalo exibido. Dias sem movimento aparecem com zero.

Confirmado usa lançamentos não excluídos de contas ativas por `occurred_at`; previsto usa o saldo aberto não negativo dos títulos não pagos/não cancelados por `due_date`. O saldo projetado começa no saldo atual das contas e acumula previsão de **hoje** até cada dia, inclusive os dias anteriores ao `from` futuro. Vencidos abertos ficam apenas em `overdueOpen` e não integram o saldo projetado. `confirmedBalance` só aparece na data-base. A consulta reduz organização e pátios no servidor, usando snapshot consistente; quando uma conta selecionada também atende pátio fora do recorte pedido (filtro de filial ou pátio) ou fora do alcance do usuário, nenhum saldo dessa conta entra na soma e o saldo do conjunto é `null`, `consolidated: false`; lançamentos e previsões dos pátios permitidos continuam no recorte. A rota de detalhe dos itens, abaixo, usa o mesmo predicado canônico.

#### Itens da projeção (B-LEG-M04-06)

`GET /api/v1/reports/cash-flow-projection/items` recebe os mesmos filtros da série mais `limit` (1–200, padrão 50) e `offset` (0–1.000.000, padrão 0), com os mesmos `400 REPORT_INVALID_REQUEST` (filtros ou paginação inválidos), `403 scope_forbidden`, `409 REPORT_CURRENCY_MISMATCH` e `422 projection_from_in_past`, e as duas permissões da série.

Resposta `data`: `items[] {source: entry|title, sourceId, date, direction: in|out, kind: confirmed|forecast, amount, currency, description, partyName}`, `total`, `totalAmount`, `limit`, `offset`. O detalhe segue o mesmo período, moeda e alcance da série, na mesma transação tenant/RLS com snapshot consistente: confirmados são os lançamentos não excluídos de contas ativas na data-base (`occurred_at` no dia civil de negócio); previstos são os títulos não pagos/não cancelados com saldo restante (`amount - paid_amount` > 0) no intervalo, por `due_date` civil; vencidos anteriores à data-base permanecem apenas no `overdueOpen` da série. Registro sem pátio segue a regra da série: visível só para quem alcança a organização inteira (fail-closed). Ordenação determinística: `date` ASC, `kind` ASC (confirmado antes de previsto), `sourceId` ASC. A paginação vem depois dos filtros: `total` e `totalAmount` (soma exata em centavos dos valores dos itens, sem sinal) cobrem o conjunto filtrado inteiro, inclusive em página vazia, e reconciliam com `totals` da série para o mesmo recorte. A allowlist não inclui conta, tenant, documento, token ou chave técnica; `partyName` é sempre `null` em lançamentos. Dado pessoal: sem `parties:read_personal`, `partyName` sai mascarado (iniciais) e `description` não traz o texto gravado, e sim um genérico pelo tipo do item: `Título`, `Recebimento` (lançamento de entrada) ou `Pagamento` (lançamento de saída), mesmo quando a descrição gravada é `null`. Com a chave, os dois campos saem como gravados.

#### Remoções e Guarda (B-LEG-M13-02)

| Método | Caminho | Permissões | Descrição |
|---|---|---|---|
| GET | `/api/v1/reports/removals` | `reports:read` ou `reports:yard_removals` | Relação de Remoção e Guarda no ERP web, com total de veículos e contagem por delegacia. |
| GET | `/api/v1/reports/removals/export` | `reports:read` + `reports:export` | Exporta o mesmo recorte em CSV ou XLSX (`format=csv` ou `format=xlsx`, padrão CSV). Acima de 10 mil linhas, responde 202 com o identificador do job. |
| GET | `/api/v1/reports/removals/exports/:exportJobId` | `reports:read` + `reports:export` | Consulta ou baixa a exportação pelo usuário que a solicitou na mesma organização. |
| GET | `/api/v1/reports/release-queue/export` | `impound:read` + `reports:read` + `reports:export` | Exporta a seleção autorizada de Liberações em CSV, XLSX ou HTML de impressão (`format=print`). Acima de 10 mil registros na seleção final, responde 202. A contagem considera também os filtros de autoridade exata, ausência de pátio e busca nos dados visíveis ao solicitante. |
| GET | `/api/v1/reports/release-queue/exports/:exportJobId` | `impound:read` + `reports:read` + `reports:export` | Consulta ou baixa o arquivo pelo solicitante na mesma organização, com o mesmo alcance e acesso a dados pessoais. |

A exportação de Liberações usa os estados `RELEASE_IN_PROGRESS` e `RELEASED_FOR_REPAIR`. `include_eligible=true` inclui também `ACTIVE_CUSTODY`. `status` seleciona um desses estados. Filtros opcionais incluem `yard_id` (`none` para Sem pátio), `authority` (vazio para Sem autoridade), `restriction_type` (`ANY` para qualquer restrição ativa) e `search`. A busca textual opera sobre os campos visíveis da fila, incluindo as iniciais quando a permissão pessoal não estiver presente. CSV é o formato padrão. A exportação exige o módulo Pátios.


A lista e a exportação aceitam período `from`/`to` (`YYYY-MM-DD`, inclusive), `date_type=auto|entry|exit|payment` (padrão `auto`), `profile_id` (delegacia), `uop_id`, `origin`, `vehicle_type_id` e `branch_id` ou `yard_id`. Para `date_type=exit`, o período é obrigatório. `status`, `group` e `plate` preenchidos retornam 400. O servidor restringe o resultado aos pátios que o ator pode consultar.

Na lista, `limit` vai de 1 a 200 (padrão 50), e `offset` vai de 0 a 1.000.000 (padrão 0). A resposta tem `data {items, pagination {limit,offset,total}, totalVehicles, byAuthority [{id,label,total}]}`. `totalVehicles` e `byAuthority` cobrem todo o conjunto filtrado, inclusive quando a página está vazia. Cada item traz `id`, `plate`, `brand`, `model`, `drv`, `ownerName`, `driverName`, `uopName`, `yardName`, `enteredAt` e `releasedAt`. Os nomes de proprietário e condutor/responsável usam máscara para quem não tem `parties:read_personal`.

### 4.2 Estoque em custódia (B-LEG-M13-03)

| Método | Caminho | Permissões | Descrição |
|---|---|---|---|
| GET | `/api/v1/reports/stock` | `reports:read` + `reports:money:read` | Veículos em custódia com dias (motor de diárias, `asOf = min(now, frozen_at)`) e saldos lado a lado: `integralDue` (o mesmo `balance` da guia de débitos) e `cappedDue` (diárias até o teto `reports.stock_valuation_daily_cap_days`, padrão 180). Totais do conjunto inteiro, independentes de `limit`/`offset`. |

Filtros: `recorte=estoque|fora_do_estoque` (padrão `estoque`), `vehicle_type_id` (UUID), `limit` (1–200, padrão 50), `offset` (0–1.000.000). `recorte=fora_do_estoque` lista os excluídos da valorização (restrição THEFT/RENAJUD ativa ou status de leilão) com `hasActiveExclusion=true` e `days`, sem saldos; `total`, `totalIntegral` e `totalCapped` são sempre do conjunto `estoque` (na visão `fora_do_estoque` vêm zerados). A organização vem só do ator autenticado (`tenant_id` na query é ignorado) e o escopo do ator (filiais/pátios concedidos) é aplicado no servidor; a resposta nunca traz `tenant_id`, tarifa, valor unitário, tipo da restrição ou caso judicial.

### 4.3 Edital mensal (B-LEG-M13-05a)

Leitura PURA (nenhuma escrita de estado, nenhum `reports:money:read`). O kind é FIXO `COMPLEMENTARY_EDICT` — o cliente não o escolhe. Dois braços fundidos sob a mesma janela/ordenação/paginação: o **vivo** (notificações `COMPLEMENTARY_EDICT` atuais, competência do mês) e o **histórico** (`HistoricalRecord` legado `veiculos`), excluindo do histórico os registros já promovidos a processo vivo (anti-duplicação via vínculo `promoted_to_work`). A janela é o MÊS CIVIL no fuso da organização (semiaberto `[início local, início do mês seguinte)` em UTC); credor vem `null` no braço histórico (limitação documentada).

| Método | Caminho | Permissões | Descrição |
|---|---|---|---|
| GET | `/api/v1/reports/notification-edicts` | `reports:read` + `impound:notice_edict` | Lista JSON `{data:{items,total,month,limit,offset}}` com as mesmas 11 colunas do documento. |
| GET | `/api/v1/reports/notification-edicts/print` | `reports:read` + `reports:export` + `impound:notice_edict` | Documento de impressão síncrono (não passa pela fila de exportação): HTML INERTE A4-paisagem, escapado, sem script/form/link/recurso externo; `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff` e `Content-Security-Policy: sandbox` (o CSP PELADO — não o `sandbox allow-downloads` do egresso de anexos). |

Filtros: `month` (obrigatório, `YYYY-MM`), `status` (opcional, fechado `DUE|ISSUED|WAIVED|FAILED`), `branch_id`/`branchId` OU `yard_id`/`yardId` (console ERP; mutuamente exclusivos — nunca os dois juntos), `limit` (1–200, padrão 50), `offset` (0–1.000.000, padrão 0). O **documento assume `status=DUE` quando o filtro não vem**; lista e documento compartilham as mesmas linhas e o mesmo `total` (contagem do conjunto fundido ANTES da paginação). Colunas (na ordem): `drv`, `ownerName`, `creditorName`, `plate`, `chassis`, `brand`, `model`, `color`, `dueAt` (data ISO), `status`/`statusLabel`, `channel`/`channelLabel` (`channel` nulo no vivo ainda não emitido; no histórico é sempre `EDICT`). A organização vem somente do ator autenticado e o escopo do ator (filiais/pátios concedidos) é aplicado no servidor; o filtro `branch_id`/`yard_id` (conferido contra esse escopo, 403 `scope_forbidden` fora dele) restringe os dois braços. No histórico (B-GRV-TESTES-914), o pátio do registro antigo é o destino único do de-para do `ve_patio`, a filial é a do registro, e o registro já promovido a processo vivo usa a filial e o pátio desse processo; registro antigo sem vínculo só aparece na consulta da organização inteira; a resposta nunca traz `tenant_id`, `processId`, CPF/CNPJ, RENAVAM, endereço, chave de storage, token nem o `arm` interno (vivo/histórico).

### Prestação mensal da autoridade (M13-05)

| Método | Rota | Acesso | Resposta |
|---|---|---|---|
| GET | `/api/v1/reports/monthly-authority-information` | `reports:read` e `reports:money:read` | Lista paginada do alcance do ator. |
| GET | `/api/v1/reports/monthly-authority-information/export` | Permissões da lista, mais `reports:export` e sessão ativa | XLSX ou 202 com job. |
| GET | `/api/v1/reports/monthly-authority-information/exports/:exportJobId` | Permissões de exportação | Consulta ou baixa do job do solicitante. |
| GET | `/portal/v1/authority/reports/monthly-information` | Sessão da autoridade e credencial ativa | Lista paginada do recorte da credencial. |
| GET | `/portal/v1/authority/reports/monthly-information/export` | Sessão da autoridade e credencial ativa | XLSX ou 202 com job. |
| GET | `/portal/v1/authority/reports/monthly-information/exports/:exportJobId` | Sessão da autoridade e credencial ativa | Consulta ou baixa do job da credencial. |

Lista e exportação recebem `month=YYYY-MM`, `dateMode=entry|exit|both` (padrão `both`), e filtros opcionais `yardId`, `authorityUnitId`, `vehicleTypeId` e `transferredFromPreviousAgreement=true|false`. O console aceita também `branchId` e `origin`. A sessão define o recorte de organização e unidades. Parâmetros `tenantId`, `tenant_id`, `unitIds` e `unit_ids` retornam 400.

A lista devolve `data` com `period`, `items`, `total`, `limit`, `offset`, `totals` e `coverage`. `items[].receiptsPartial: true` sinaliza comprovantes incompletos na ficha. Os valores confirmados permanecem nos totais e no XLSX. A exportação responde 200 até 10.000 linhas e 202 com `{data:{status:"queued",export_job_id}}` acima desse limite. A consulta retorna 202 enquanto o job estiver em fila e 200 com o XLSX pronto. Se o alcance mudar ou o job estiver fora do escopo do solicitante, retorna 404.

## 5. Nota de manutenção

### Reativação de contas legadas (M11-09b)

As cinco rotas exigem sessão de administrador da organização e as permissões `legacy_import:read` e `legacy_import:read_holds`. A organização vem da sessão.

| Método | Rota | Resposta |
|---|---|---|
| GET | `/api/v1/legacy-import/user-reactivations` | Lista paginada por `after`, quando informado. |
| GET | `/api/v1/legacy-import/user-reactivations/:reconciliationId` | Ficha da conta e versão da revisão. |
| POST | `/api/v1/legacy-import/user-reactivations/:reconciliationId/approve` | Exige também `legacy_import:hold_resolve`. Recebe `version`, `reason`, `yardIds` e `permissions`. Devolve `userId`, `approvalId`, `status` e `invitationStatus`. |
| POST | `/api/v1/legacy-import/user-reactivations/:reconciliationId/resend-invitation` | Exige também `legacy_import:hold_resolve`. Recebe `requestId` UUID e devolve `invitationStatus`. |
| GET | `/api/v1/legacy-import/user-reactivation-acceptance/:batchId` | Exige também `legacy_import:read_reconciliation`. Consulta o recibo de aceitação do lote. |

### Cadastros oficiais da carta (B-LEG-M08-05C)

Base: `/api/v1/letter-cadastros`. A organização vem exclusivamente do ator autenticado; recurso de outra organização responde 404 indistinguível.

- `GET|POST /auctioneers`, `PATCH|DELETE /auctioneers/:id` e `PUT /auctioneers/assignments/by-edict`: leitura exige `impound:read`; escrita exige `impound:update`.
- `GET|POST /signatories` e `PATCH|DELETE /signatories/:id`: exigem `authority_credentials:manage`.
- `GET|POST /authority-seals` e `PATCH|DELETE /authority-seals/:id`: leitura exige `impound:read`; escrita exige `impound:update`.
- Para signatários e selos, alteração e revogação por ID devolvem `404 not_found` se a ficha está ausente ou fora do alcance de leitura. Quem vê a ficha sem alcance de escrita recebe `403 branch_write_forbidden`, inclusive ao anexar ou excluir a imagem da ficha. A criação exige alcance de escrita na filial informada. Sem esse alcance, devolve `403 branch_write_forbidden`. Na criação de selo, uma filial inexistente ou alheia devolve `404 not_found` quando o ator tem alcance de organização inteira.

As respostas são allowlists: nunca incluem `tenant_id`, chave/caminho de storage, base64 ou binário. Nome completo e carteira funcional de signatário só aparecem sob `authority_credentials:manage`. Assinaturas e selos usam anexos vinculados ao cadastro; upload aceita apenas `image/png` e `image/jpeg` e download exige `impound:notify`.

`Branch.letterheadGeometry` aceita `letterhead_70x70_120x70` (default) ou `letterhead_270x99`.

### Recebimentos e repasses por destinatário (M13-05)

| Método | Rota | Acesso | Resposta |
|---|---|---|---|
| GET | `/api/v1/reports/payment-receipts` | `reports:read` e `reports:money:read` | Lista paginada com totais do conjunto filtrado. |
| GET | `/api/v1/reports/payment-receipts/export` | Permissões da lista, mais `reports:export` e sessão ativa | CSV ou XLSX, com a coluna Origem (Balcão ou On-line). |
| GET | `/api/v1/reports/payment-receipts/exports/:exportJobId` | Permissões de exportação | Consulta ou baixa do job do solicitante. |

A conta da plataforma recebe **403** `platform_identity_forbidden` nas três rotas, como nas de repasse.

`from` e `to` são obrigatórios (`AAAA-MM-DD`, inclusivos, até 366 dias) e valem, no fuso do pátio, para a **emissão da cobrança** on-line e para o **dia do recebimento ou do estorno** no balcão. Filtros opcionais: `yard_id`, `branch_id`, `recipient_id`, `method=pix|credit_card|debit_card|boleto|cash|card|transfer|check|unknown` e `status=TO_PAY|SENT|RECEIVED|RETAINED|RELEASED|REFUNDED|PLATFORM_MARGIN`. Parâmetro desconhecido, inclusive de organização, retorna 400. O alcance por pátio vem do ator; pátio fora dele devolve lista vazia. `search` aceita placa parcial (1 a 10 letras/dígitos, ignora espaços e hífen). `method=unknown` seleciona somente forma nula, sem inventar a forma dos pagamentos mistos. Placa e forma são aplicadas na fonte comum de lista, totais, valores não distribuídos e exportação.

Cada item traz `origin=counter|online`. O item `online` é uma parte gravada no livro de repasses, sem recalcular regra, imposto ou tarifa. O item `counter` é um ato do balcão: `partKind=COUNTER` na entrada, no dia do pagamento, e `partKind=COUNTER_REVERSAL`, com valor negativo, no dia do estorno. Os dois vêm com `RECEIVED`, sem destinatário, tarifa ou imposto, e o lançamento espelho do balcão não aparece como segunda linha. O filtro `recipient_id` deixa o balcão de fora. `RECEIVED` exige o crédito confirmado daquele destinatário. Valor retido é devido, nunca recebido. A margem da plataforma não tem confirmação individual no livro e por isso tem situação própria. Só pagamento quitado tem partes; cobrança on-line cancelada ou pagamento devolvido por inteiro não entra, e o valor pago em parte aparece só em `heldPayments`. Nos totais, `amount = received + toPay + retained + refunded + platformMargin`; `gross`, `gatewayFee`, `invoiceTax` e `municipalTax` somam uma vez por pagamento.

Sem `parties:read_personal`, o nome do sócio sai mascarado. Mais de uma moeda no recorte retorna 409 `mixed_currency`. Lista e exportação aceitam até 10.000 itens no período; acima disso respondem 422 `payment_receipts_too_large`, sem resultado parcial. Job de outro solicitante ou com alcance mudado retorna 404.

### Prestação mensal da autoridade (M13-05)

| Método | Rota | Acesso | Resposta |
|---|---|---|---|
| GET | `/api/v1/reports/monthly-authority-information` | `reports:read` e `reports:money:read` | Lista paginada do alcance do ator. |
| GET | `/api/v1/reports/monthly-authority-information/export` | Permissões da lista, mais `reports:export` e sessão ativa | XLSX ou 202 com job. |
| GET | `/api/v1/reports/monthly-authority-information/exports/:exportJobId` | Permissões de exportação | Consulta ou baixa do job do solicitante. |
| GET | `/portal/v1/authority/reports/monthly-information` | Sessão da autoridade e credencial ativa | Lista paginada do recorte da credencial. |
| GET | `/portal/v1/authority/reports/monthly-information/export` | Sessão da autoridade e credencial ativa | XLSX ou 202 com job. |
| GET | `/portal/v1/authority/reports/monthly-information/exports/:exportJobId` | Sessão da autoridade e credencial ativa | Consulta ou baixa do job da credencial. |

Lista e exportação recebem `month=YYYY-MM`, `dateMode=entry|exit|both` (padrão `both`), e filtros opcionais `yardId`, `authorityUnitId`, `vehicleTypeId` e `transferredFromPreviousAgreement=true|false`. O console aceita também `branchId` e `origin`. A sessão define o recorte de organização e unidades. Parâmetros `tenantId`, `tenant_id`, `unitIds` e `unit_ids` retornam 400.

A lista devolve `data` com `period`, `items`, `total`, `limit`, `offset`, `totals` e `coverage`. `items[].receiptsPartial: true` sinaliza comprovantes incompletos na ficha. Os valores confirmados permanecem nos totais e no XLSX. A exportação responde 200 até 10.000 linhas e 202 com `{data:{status:"queued",export_job_id}}` acima desse limite. A consulta retorna 202 enquanto o job estiver em fila e 200 com o XLSX pronto. Se o alcance mudar ou o job estiver fora do escopo do solicitante, retorna 404.

## 5. Nota de manutenção

Contratos versionados por **data/bloco** quando relevante
(ex.: `mobile_evidence_file_upload@2026-06-18.b108`). Em divergência, **vale o código** em
`src/modules/**/*.routes.ts` (e a montagem em `src/app.ts`) e o `CLAUDE.md`. **Este documento é um
índice navegável, não a fonte canônica — a fonte é o código.** Ao adicionar/alterar rotas, atualize
a subseção correspondente aqui; itens ainda não inspecionados linha a linha ficam marcados **(a
mapear)** e itens que seguem o padrão da subseção, **(+ CRUD padrão)**.
### PATCH `/api/v1/parties/:partyId`

Quando uma lista vazia tenta remover itens atuais, a resposta é `422 PARTY_VALIDATION_ERROR`, com reason `document_required` para `documents` ou `contact_required` para `contacts`. Nenhum outro campo é gravado. Campo ausente e lista vazia sem itens atuais seguem aceitos.

### Registro de acesso nas respostas de cadastro de pessoas

O `POST /api/v1/parties` exige `parties:create` e responde 201. O `PATCH /api/v1/parties/:partyId` exige `parties:update` e responde 200. O `POST /api/v1/impound-processes/:processId/parties` exige `impound:update`, aplica o alcance do processo e responde 201.

Com `parties:read_personal`, cada resposta bem-sucedida registra quem abriu os dados, a pessoa e a finalidade em `party_data_access_logs`, junto com a escrita na mesma transação. As finalidades são `party_create`, `party_update` e `process_party_register`, respectivamente. Se a trilha falhar, a chamada responde 500 `personal_access_not_recorded`, sem expor os dados, e a transação é desfeita. Sem essa permissão, a resposta é mascarada e a operação segue sem registrar uma abertura de dados completos.

### PATCH `/api/v1/parties/:partyId/address`

Exige `parties:update_address`. Aceita somente `street`, `number`, `complement`, `neighborhood`, `city`, `state`, `postal_code`, `ibge_code` e `source`; organização vem do ator autenticado. Responde apenas `partyId`, `contactId`, `unchanged`, `address` e `validFrom`. Pessoa ausente ou de outra organização retorna 404 `PARTY_NOT_FOUND`.

Leituras sem máscara de pessoas exigem `parties:read_personal` e registram a abertura antes de expor o dado. A listagem de registro permanece mascarada.
# Filas de saída de custódia — B-LEG-M01-01b2

- `GET /api/v1/impound-processes?queue=other_destinations|judicial` aceita `destination_type`, `kind`,
  `yard_days_min` e `yard_days_max` (snake_case ou camelCase). `destination_type` e `kind` usam as allowlists
  do domínio; dias são inteiros `>= 0`, inclusivos, e `min <= max`. Os filtros de saída sem uma dessas duas
  filas retornam `400 exit_queue_required`.
- Cada linha inclui `originProcessId: string|null` e `termIssued: boolean`. `termIssued` só é verdadeiro quando
  existe `JUDICIAL_RELEASE_TERM` emitido para o mesmo processo e organização. Nenhum payload do termo, tenant ou
  referência interna de armazenamento é exposto.
- `GET /api/v1/impound-processes/exit-aggregates?queue=other_destinations|judicial` aceita os mesmos filtros,
  `period_start`, `period_end` e `as_of`. Exige `impound:read` e a permissão exata da fila
  (`impound:read_other_destinations` ou `impound:read_judicial_removals`); a permissão da outra fila e a chave de
  tela não bastam.
- Resposta `200`: `{ total, monthlySeries, byDestination, byYardDays, byCourt, byYard, trend,
  periodStart, periodEnd }`. Os agregados usam o mesmo período, organização e escopo de pátio da lista; a série
  contém seis meses, as cinco faixas de permanência aparecem mesmo com zero, e `trend` compara o mês corrente até
  `as_of` com o mês anterior até o mesmo dia ordinal. O servidor calcula toda a resposta numa única consulta.
- Erros de validação: `400 invalid_exit_queue|invalid_destination_type|invalid_exit_kind|invalid_yard_days_min|
  invalid_yard_days_max|invalid_yard_days_range|invalid_period_range`; falta de permissão: `403`.

# Bloqueio e anulação lógica da custódia — B-LEG-M01-05a

- `POST /api/v1/impound-processes/:processId/hold` exige `impound:hold` e escopo YARD. Body `{ foundation }`; responde `201` com `{ id, status, originStatus, activatedAt }`. Em `AUCTION_CLOSED`, mantém venda e status e cria somente o bloqueio de saída.
- `POST /api/v1/impound-processes/:processId/hold/release` exige a mesma permissão e escopo. Body `{ reason, document_reference }`; responde `200` com `{ id, status, originStatus, releasedAt }`. O levantamento preserva o ato e retorna ao estado de origem quando aplicável.
- `POST /api/v1/impound-processes/:processId/void` exige `impound:void` e escopo YARD. Body `{ reason, client_action_id }`; responde `201` com `{ id, status: "CANCELLED", occurredAt }`. Replay semanticamente idêntico devolve o mesmo ato; reuso divergente da ação responde `409 void_client_action_payload_mismatch`.
- **Anular um repetido (`duplicate_of_process_id`, opcional) — B-GRV-PROCESSO-ENTRADA-REENVIO F2.** O mesmo `POST …/void`, com o id do processo que fica; a resposta ganha `duplicateOfProcessId`. As cobranças em aberto do repetido são zeradas com um ajuste negativo novo por cobrança (nenhuma linha antiga muda), a vaga passa para o que fica quando ele não tem uma, e o ato e o evento da cadeia guardam qual ficou. Se há cobrança a zerar, exige também `charging:create` **e** `screen:impound_charges` (`403 void_charge_permission_required`, sem valores). O que fica precisa estar aberto, no mesmo pátio, ter sido aberto antes e a no máximo 24 h, com placa ou chassi igual (sem nenhum dos dois, o mesmo documento de remoção), sem conflito e sem identificação corrigida depois da abertura: senão, `409 duplicate_not_same_fact`. O repetido precisa estar em remoção ou recepção e sem efeito: senão, `409 void_effect_exists` com o `code` dizendo qual (`VOID_EFFECT_STAGE`, `_PAYMENT`, `_FISCAL_DOCUMENT`, `_NOTIFICATION`, `_EXIT`, `_RELEASE`, `_HOLD`, `_RESTRICTION`, `_AUCTION`, `_EVIDENCE`, `_ADJUSTMENT`). Repetido com chegada registrada e o que fica sem ela: `409 survivor_not_arrived`, nada gravado. Vaga mudada no meio: `409 void_retry`, nada gravado. O processo que fica fora do alcance é `404`, igual ao inexistente.
- Toda anulação libera a vaga do anulado (`SPOT_MOVED` na cadeia); processo anulado não volta a ocupar vaga (`409 process_voided`).
- Tenant e pátio vêm do ator/processo, nunca do body. Fora da organização ou do pátio autorizado retorna `404` uniforme. Hold ativo bloqueia a saída com `409 impound_exit_held`; charge, notificação `ISSUED`, saída ou efeito final bloqueiam void com `409 void_effect_exists`. Respostas e auditoria não expõem `tenant_id`, motivo, documento, token, caminho, bucket ou binário.

# Envio da virada por link temporário — B-GRV-MIGRACAO-MIDIA

O dump do banco e a mídia do sistema velho sobem direto para o armazenamento privado, em partes, por link temporário.
O servidor guarda o andamento em `legacy_media_uploads` (RLS FORCE) e confere o SHA-256 do objeto montado antes de
dar o envio por pronto. Portões em toda rota: `legacy_import:media_upload` **e** papel `tenant_admin` (super_admin,
platform_admin e qualquer outro papel → 403, também com concessão individual). Organização sempre do ator; `tenant_id`
no corpo é recusado. Sem credencial a base responde 403 `tenant_required`; token inválido, 401. Respostas com
`Cache-Control: no-store`, sem bucket, chave de objeto, id do multipart, organização nem `client_action_id`.

- `POST /api/v1/legacy-import/media-uploads` — corpo com chaves exatas `{ upload_id, client_action_id, import_batch_id,
  expected_size_bytes (1 byte a 5 GiB), expected_sha256 (64 hex minúsculos), content_type }`. Reserva o envio e abre a
  sessão multipart. Repetir o mesmo corpo devolve a mesma sessão; corpo divergente para o mesmo `upload_id` → 409
  `upload_action_conflict`, sem escrita.
- `GET /api/v1/legacy-import/media-uploads/:uploadId` — estado e partes já recebidas (para retomar).
- `POST /api/v1/legacy-import/media-uploads/:uploadId/parts/:partNumber/presign` — corpo `{ checksum_sha256 }` (base64
  do SHA-256 da parte); devolve `url` do PUT da parte, válida por **1 hora** (`expiresAt`), presa ao checksum.
- `POST /api/v1/legacy-import/media-uploads/:uploadId/complete` — corpo `{ parts: [{ part_number, etag, checksum_sha256 }] }`
  em ordem crescente. O servidor conclui o multipart, lê o objeto e confere tamanho e SHA-256: igual → `ready`;
  divergente → `failed` e 409 `size_mismatch`/`sha256_mismatch` (o objeto fica guardado). Repetir em `ready` devolve o
  mesmo resultado.
- `POST /api/v1/legacy-import/media-uploads/:uploadId/abort` — descarta as partes de um envio não concluído
  (`aborted`); envio final → 409 `upload_final`; em conferência → 409 `upload_verifying`.
- Resposta: `{ data: { uploadId, status, expiresAt, completedParts[{ partNumber, etag, checksumSha256, sizeBytes }],
  expectedSizeBytes, completedAt } }` (+ `partNumber` e `url` no presign). Estados: `initiating`, `uploading`,
  `verifying`, `ready`, `failed`, `aborted`, `expired`.
- Envio parado por **7 dias** vira `expired` e as partes soltas são descartadas; nenhum caminho apaga objeto concluído
  nem a linha do envio. Sem armazenamento configurado, as rotas respondem 503 `upload_storage_unconfigured`.
- Portão do lote: o manifesto declara `transfers` (ver `docs/migracao-legado/manifesto-entrada.md`); o lote só segue se
  cada envio declarado é da mesma organização e do mesmo lote, está `ready` e bate em tamanho e SHA-256 (409
  `transfer_not_ready` / `transfer_mismatch`, sem escrita).

# Dados pessoais da própria pessoa — B-CADASTROS-COMPLETOS F11a

`PATCH /api/v1/users/me/personal-data` usa a pessoa e a organização do token; identificadores no corpo não escolhem o alvo. **Só vale para quem tem pendência do sistema antigo** (origem `legacy` e cadastro ainda não completo, a mesma condição do prazo); os demais, inclusive quem já completou, recebem 409 `personal_data_not_pending`, sem escrita. Recebe qualquer combinação não vazia de `cpf`, `phone`, `name` e `email`; o nome enviado confirma ou corrige. **O e-mail não muda por esta rota:** o campo só confirma o e-mail atual (maiúsculas e espaços das pontas não contam); e-mail diferente responde 422 `email_confirmation_mismatch` e nada do pedido é gravado. O cadastro só fica completo com CPF e telefone gravados e com nome e e-mail confirmados. CPF é normalizado e validado; duplicado na organização responde 409 `cpf_already_used`, inválido 422 `cpf_invalido`. Entrada inválida responde 422 `invalid_personal_data`. A resposta 200 traz `{ data: { completed, personalData: { falta, prazoEm, bloqueado }, session? } }`. Os campos faltantes podem ser enviados aos poucos. Quando todos estão completos, `session` contém `accessToken`, `access_token`, `expiresIn`, `roles`, `permissions` e `must_change_password`; use o novo token. A alteração e a preparação do token ocorrem na mesma transação. A auditoria registra o evento e a conclusão, sem valores pessoais.

`GET /api/v1/users/personal-data-status` exige `users.read`. Retorna `{ data: [{ userId, falta, prazoEm, bloqueado, editavelSemLogin }] }` para pendências legadas ainda abertas e pessoas que o ator pode ler. Uma pendência sem primeiro login ainda não tem prazo. `editavelSemLogin` só é verdadeiro com sessão JWT plena, `users.manage`, direito de gerir o alvo e ausência de credencial de login do alvo. Um prazo nulo, por si só, não autoriza a edição.

O gestor pode completar a pendência pelo `PATCH /api/v1/users/:userId/personal-data` com sessão JWT plena e `users.manage`. O servidor verifica o alcance e a gestão do alvo na organização autenticada. Alvo ausente ou fora da vista retorna 404 `user_not_found`; alvo visível sem direito de gestão retorna 403 `target_not_manageable`. Alvo com credencial de login retorna 409 `personal_data_login_already_configured`. A resposta 200 traz o estado da completação e usa `Cache-Control: no-store`.

Para origem `legacy`, o primeiro login inicia prazo de 48 horas. O login e `GET /api/v1/me` devolvem `personalData` com a lista, prazo e bloqueio; vencido e incompleto, o token só acessa o PATCH próprio. A renovação e o portão de autenticação conferem o prazo no servidor; se o portão não conseguir conferir, responde 503 `session_check_unavailable` e a rota não roda. A senha provisória mantém prioridade quando também houver essa exigência.

# Minha conta: preferências e apelido — B-CONFIGURACOES-USUARIO (F1)

Rotas da PRÓPRIA pessoa, sob `/api/v1`. **Nenhuma aceita id de pessoa ou de organização**: os dois vêm do token (o que vier no corpo, no endereço ou em cabeçalho é ignorado; corpo de `PATCH` com chave fora da lista é 422). Sem token (ou só com cabeçalho de desenvolvimento), 401. Não pedem permissão: cada pessoa só enxerga e muda o que é dela. Respostas com `Cache-Control: no-store`, sem organização, caminho, chave de armazenamento nem endereço de internet. Sem migração: as preferências ficam em `User.ui_preferences`, chave `account`.

- `GET /api/v1/me/account` — `{ data: { name, email, nickname, roles[], access: { organizationWide, yards[{ id, name }] }, hasPhoto } }`. `name` é sempre o nome verdadeiro do cadastro; `nickname` é `null` sem apelido. `GET /api/v1/me` não muda (o app de campo o usa).
- `GET /api/v1/me/preferences` — `{ data: { nickname?, colorScheme?, sidebarStart?, startPage?, pageSize?, language?, listDensity?, textSize?, defaultYard?, listColumns?, mutedNotifications? } }`; só as chaves que a pessoa gravou.
- `PATCH /api/v1/me/preferences` — grava só o que veio; `null` (ou apelido vazio) devolve a chave ao padrão. Lista fechada: `nickname` (2 a 24 letras, números, espaço, hífen e apóstrofo), `colorScheme` (`grafite`, `branca`, `preta`, `azul`, `escuro`, `contraste`), `sidebarStart` (`open`, `collapsed`), `startPage` (caminho interno, começa com uma só barra), `pageSize` (20, 50 ou 100) e `language` (`pt-BR`, `es`, `en`). Erros: 422 `invalid_preference` (chave ou valor fora da lista; nada muda) e 422 `nickname_not_allowed` (formato, palavra imprópria, função ou marca do sistema, ou igual ao nome ou ao apelido de outra pessoa ativa da organização — a mensagem é só "Escolha outro apelido", sem dizer de quem é).
- **Tela inicial na web:** o destino salvo só abre se estiver no menu efetivo do contexto da entrada. A entrada do console valida a escolha após autenticação comum, verificação do segundo fator e ativação do segundo fator. Sem escolha válida, abre Organizações quando permitida ou o primeiro destino disponível do menu.
- **F6 — `GET`/`PATCH /me/preferences`:** `listDensity` (`comfortable` ou `compact`, padrão `comfortable`), `textSize` (`default` ou `large`, padrão `default`), `defaultYard` (UUID de um pátio que a pessoa enxerga; fora do alcance → 422 `invalid_preference`; se o acesso for perdido depois, a leitura omite a chave), `listColumns` (`{ <lista>: <colunas>[] }`, listas e colunas em lista fechada, até 24 por lista. O PATCH ajusta só as listas enviadas. `null` restaura o padrão de todas as listas) e `mutedNotifications` (só `fine.due`, `insurance.renewal`, `maintenance.due`, `inventory.reorder_point`, `approval.approved`, `checklist_run.completed` e `checklist_run.acknowledgement_created`; qualquer outro assunto → 422).
- **F6 — `GET /api/v1/notifications?muted=exclude|only|include`:** `exclude` (padrão) tira da lista e da contagem os assuntos que a própria pessoa silenciou; `only` traz só os silenciados; `include` traz tudo. A central usa `include` por padrão e `only` no filtro “Silenciadas”. Aviso crítico nunca é silenciado. "Marcar todas como lidas" não mexe nos silenciados. Em Minhas configurações no ERP, a seção Notificações lista somente os assuntos que a pessoa pode consultar. Salvar nessa seção preserva as escolhas gravadas dos assuntos ocultos.
- A gravação é UM `UPDATE` que junta as chaves novas à chave `account` e tira as que voltam ao padrão, sem ler antes: duas gravações ao mesmo tempo não se apagam. As gravações do cadastro de pessoas (`partyRegistry`) e dos filtros de processo (`processFilters`) seguem o mesmo formato e tocam só a chave delas. Auditoria: `account.preferences_changed` com os NOMES das chaves que mudaram, nunca os valores nem o apelido.
- O apelido aparece só no cartão da sidebar e na própria tela de configurações; auditoria, recibo, termo, lista e documento usam o nome verdadeiro.

# Minha conta: foto, segundo fator e aparelhos — B-CONFIGURACOES-USUARIO (F2)

As mesmas regras da F1: rotas da PRÓPRIA pessoa, sem permissão, 401 sem token; a pessoa e a organização vêm do token e qualquer id mandado é ignorado. Nenhuma resposta traz caminho, chave de armazenamento, endereço de internet nem o identificador bruto do navegador. Sem migração.

- `GET /api/v1/me/photo` — a imagem (o tipo sai do conteúdo; `private, no-store`). 404 `photo_not_found` sem foto.
- `POST /api/v1/me/photo` — `multipart/form-data`, um arquivo no campo `file`. 201 `{ data: { hasPhoto: true } }`. JPG ou PNG de 512 × 512, até 1 MB. No JPG, além da imagem, só entra UM perfil de cor de até 4 KB (o Chrome e o Edge sempre gravam um); qualquer outro bloco (câmera, localização, texto, miniatura) ou bytes depois do fim são recusados. Erros: 400 `multipart_required`, `file_required` ou `invalid_file_field`; 413 `file_too_large`; 415 `unsupported_media_type` (o tipo é conferido pelo conteúdo); 422 `photo_metadata_present`, `photo_dimensions_invalid` ou `evidence_rejected`; 503 `scan_unavailable` (nada é guardado).
- `DELETE /api/v1/me/photo` — 204; tira todas as fotos de perfil ativas da pessoa, e repetir dá o mesmo resultado. Só alcança a foto de perfil. A foto deixa de aparecer; as versões que o armazenamento da nuvem guarda não são apagadas (`P-CONFIG-FOTO-VERSOES`).
- `GET /api/v1/me/security` — `{ data: { secondFactorActive, secondFactorRequired, recoveryCodesRemaining } }`. "Obrigatório" segue a mesma regra da entrada (perfis do token e permissões dadas direto à pessoa).
- `GET /api/v1/me/sessions` — `{ data: { devices: [{ id, deviceLabel, signedInAt, lastActivityAt, current }], recentAccesses: [{ deviceLabel, signedInAt, current }] } }`; aparelhos conectados nesta organização e os 10 últimos acessos. O rótulo de cliente nativo Dart é `Aplicativo móvel`. O cabeçalho recebido não faz parte da resposta.
- `POST /api/v1/me/sessions/revoke-others` — derruba as outras sessões da pessoa nesta organização e mantém a atual. 409 `current_session_unknown` quando o token não diz qual é a sessão.
- `POST /api/v1/me/sessions/:id/revoke` — derruba uma. 404 `session_not_found`, idêntico, para sessão de colega, de outra organização, inexistente ou já encerrada.
- A foto de perfil (`user_profile_photo`) não existe para as rotas gerais de anexo. Auditoria: `account.photo_changed`, `account.photo_removed`, `account.session_revoked` e `account.other_sessions_revoked` (com a quantidade).

# Autorização da saída com documento — B-SUPERVISOR-AUTORIZA-SAIDA

Nenhuma rota nova. **Quebra declarada:** autorizar sem `document_id` responde 422, para todos os perfis.

- `POST /api/v1/impound-processes/:processId/release/approve` (`release:approve`) — corpo `{ authority_reference, document_id,
  authority_note?, same_person_reason? }`. Vale para a liberação e para o preparo de reparo. Na ordem:
  - 404 `process_not_found` — inexistente, outra organização, pátio que a pessoa não alcança (o recorte por autoridade não basta);
  - 422 `authority_reference_required` — número do documento ausente ou sem letra ou algarismo;
  - 422 `release_document_required` — sem documento, ou documento que não serve: precisa ser do próprio processo, do tipo pedido
    (`mandado` quando a lista da liberação tem a autorização judicial; `oficio` nos demais), guardado, não apagado e que não
    sustente outra autorização de pé. A resposta não diz qual condição falhou;
  - 409 `release_second_person_required` — a pessoa registrou alguma conferência do sistema antigo neste processo e não escreveu
    `same_person_reason` (ao menos 3 letras, até 500 caracteres). Motivo de quem não precisa é ignorado.
  Repetir devolve a autorização que já existe, sem mudar nada.
- `POST /api/v1/impound-processes/:processId/release/approve/undo` (`release:approve` **ou** `release:revert`;
  B-AUTORIZACAO-INTERNA-DESFAZER) — desfaz a autorização dada por dentro; a liberação continua aberta, com quem retira, transporte e
  pagamento como estavam. Corpo `{ reason, approved_at, client_action_id }`: motivo (ao menos 3 letras, até 500 caracteres), a hora da
  autorização que a pessoa está vendo e um UUID por tentativa. Responde como a leitura da liberação. Na ordem, sob a trava do processo:
  - 400 `undo_reason_invalid`, `invalid_approved_at` ou `client_action_id` inválido;
  - 404 `process_not_found` — inexistente, outra organização, pátio que a pessoa não alcança (o recorte por autoridade não basta);
  - reenvio do mesmo pedido devolve a liberação como está agora, sem gravar nem avisar; com dados trocados, 409 `undo_client_action_payload_mismatch`;
  - 409 `release_not_active` — sem liberação em andamento, ou processo com bloqueio judicial ou anulado; 409 `vehicle_already_left` — já saiu;
  - 409 `release_authority_missing` — não há autorização de pé; 409 `release_approved_in_portal` — foi dada pela autoridade (`release/revert`);
  - 409 `release_approval_changed` — autorizaram de novo depois da hora vista;
  - 403 `release_undo_not_allowed` — não é o autor com `release:approve`, nem outra pessoa com `release:revert` e `impound:transition`.
  Aviso `release.approval_undone` a quem mais autoriza naquele pátio, só com placa e nome. O de mesma pessoa passa a sair uma vez por
  autorização, não por liberação.
- `GET /api/v1/impound-processes/:processId/release` — `data` ganha `approvedWithoutDocument` (autorizada por dentro antes desta
  regra) e `approvedBySamePerson`. Ao lado de `data` e `checks`, `approval`: `null` para quem não autoriza neste pátio; para quem
  autoriza, `{ documentType, documents: [{ id, documentType, uploadedAt, uploadedByName }], checkedLegacy, samePersonReason }`.
  O nome do arquivo nunca sai. Também ao lado, `approvalUndo`: `null` sem autorização ou com a do portal; `{ allowed }` quando a de pé foi
  dada por dentro.
- `GET /api/v1/impound-processes/:processId/events` — o evento `RELEASE_APPROVAL_UNDONE` traz `approvalUndo`: `{ approvedByName, approvedAt,
  authorityReference, documentType, documentUploadedAt, undoneByName, undoneAt, reason, samePersonReason }`. `reason` e `samePersonReason`
  só para quem tem `release:approve` ou `release:revert`; aos demais, `null`. O conteúdo encadeado leva só `{ releaseId, undoId }`.
- `DELETE /api/v1/attachments/:attachmentId` — 409 `attachment_supports_release` quando o documento sustenta uma autorização não revogada
  ou é citado pela história de uma autorização desfeita.
- `POST /api/v1/attachments` — o console passa a mandar `document_type` no documento de custódia, campo que o servidor já lia.
- Aviso `release.same_person_approval` a quem mais autoriza naquele pátio, com placa e nome; o motivo fica só na liberação.

# Saída para outro destino e troca de pátio — B-SAIDA-SEM-AUTORIZACAO, 1ª entrega

Nenhuma rota nova. **Quebra declarada:** a saída para outro destino passa a exigir quem autorize e documento guardado, e ninguém
muda o veículo de pátio pela vaga depois da chegada.

- `POST /api/v1/impound-processes/:processId/exits` (`impound:transition` **e** `release:approve`) — além de `destination_type`,
  `destination_ref?`, `exit_at` e `reason`, o corpo leva `{ document_id, document_kind, authority_reference, issuer_name?,
  issuer_body?, same_person_reason? }`:
  - `document_kind`: `RELEASE_DOCUMENT` (documento de liberação; só com tudo pago), `WRITTEN_ORDER` (ordem escrita; pode sair devendo;
    exige `issuer_name` e `issuer_body`, quem mandou e o órgão) ou `POLICE_REPORT` (boletim; só furto, e furto só com ele; exige
    `issuer_body`, a delegacia; pode sair devendo);
  - 403 `exit_authorization_required`; 404 `not_found`; 409 `repair_uses_release_flow` (reparo usa a liberação); outro pátio é a troca,
    na 2ª entrega; 422 `authority_reference_required`, `release_document_required`,
    `exit_document_kind_mismatch`, `order_issuer_required`, `police_report_station_required`;
  - conferidos na gravação, sob a trava: o alcance (404), as travas que já existiam, o documento (ofício ou mandado deste processo;
    para o boletim, ofício), 422 `police_report_is_seizure_number` (o número é o da apreensão da ficha), 409
    `release_second_person_required`, 409 `charges_missing` (não há como calcular a diária, nem com ordem), 409
    `exit_no_charges_posted` e 409 `exit_debts_unsettled`;
  - a dívida é a da liberação: diárias vencidas e diferença do guincho até a **hora do registro**; `exit_at` fica no ato como
    informação. Em `exit_debts_unsettled`, o que faltava lançar entra no extrato logo depois da recusa, uma vez só;
  - a resposta traz `authorizationDocumentKind`. Dívida, número e quem mandou ficam no ato e não saem;
  - 409 `concurrent_custody_append`: a vaga mudou durante o registro; repetir.
- `POST /api/v1/impound-processes/:processId/spot` e `/spot/move` (`impound:allocate`) — 409 `yard_transfer_unavailable` quando a vaga é
  de outro pátio e o veículo já chegou. Em remoção, primeira vaga e vaga do mesmo pátio não mudam. 409 `process_left_yard` em
  `/spot`: o veículo já saiu para outro destino.
- `DELETE /api/v1/attachments/:attachmentId` — 409 `attachment_supports_release` também para o documento de um ato de saída.

# Troca de pátio com recebimento no destino — B-SAIDA-SEM-AUTORIZACAO, 2ª entrega

Três rotas novas e nenhuma permissão nova. **Quebra declarada:** `destination_type: "SAME_TENANT_YARD"` deixa de ser recusado com
`yard_transfer_unavailable` e a resposta não é a de uma saída. A troca não encerra a passagem: é o mesmo processo, com a mesma
situação, entrada e cobranças.

- `POST /api/v1/impound-processes/:processId/exits` com `destination_type: "SAME_TENANT_YARD"` (`impound:transition` **e**
  `release:approve`, no pátio atual) — os mesmos campos da saída, mais `destination_yard_id` e `destination_spot_id`. Documento
  `RELEASE_DOCUMENT` ou `WRITTEN_ORDER`; a troca pode começar com débito, que não é quitado. Responde 201
  `{ data: { id, processId, status, fromYardId, toYardId, fromSpotId, toSpotId, reason, authorizationDocumentKind,
  startedAt, closedAt, divergenceNote, cancelReason, debtOpenAmount? } }` (`debtOpenAmount` só com `charging:read`). Libera a vaga
  de saída e reserva a de destino; fecha as diárias vencidas; não lança guincho. O pátio do processo só muda na chegada.
  - 404 `destination_yard_not_found` (inexistente, desativado ou de outra organização) e `destination_spot_not_found`; 400
    `destination_spot_yard_mismatch`; 422 `destination_yard_invalid` (é o pátio atual) e `exit_document_kind_mismatch` (boletim);
  - 409 `spot_not_free`, `yard_transfer_lot_active` (lote de leilão planejado), `exit_origin_not_allowed` (só em custódia ou com
    bloqueio judicial), `yard_transfer_in_transit` (já há uma em trajeto), além das recusas de documento, alcance e restrição da saída.
- `GET /api/v1/impound-processes/:processId/yard-transfer-options` (`impound:transition` **e** `release:approve`, no pátio atual; não
  pede `yard:read`) — para onde o veículo pode ir: `{ data: { yards: [{ id, name, spots: [{ id, code, vehicleClass, covered }] }] } }`,
  só pátios ativos da organização, diferentes do atual, e só vagas livres. Sem permissão, alcance ou origem, a recusa é a do registro
  da troca (403, 404, 409).
- `POST /api/v1/impound-processes/:processId/yard-transfers/:transferId/receive` (`impound:transition`, no pátio de **destino**) —
  corpo `{ plate_confirmed: true, divergence_note? }`. O processo passa ao pátio de destino e leva o chamado do órgão que ainda está
  aberto. 200 com a troca. 422 `plate_confirmation_required`; 404 `not_found` (inexistente, outra organização ou destino fora do
  alcance); 409 `yard_transfer_closed`; restrição registrada durante o trajeto segura a chegada, com o mesmo erro da saída.
- `POST /api/v1/impound-processes/:processId/yard-transfers/:transferId/cancel` (`release:approve`, no pátio de **saída**) — corpo
  `{ reason }`, de 5 a 500 caracteres. O processo continua no pátio de saída, sem vaga; a vaga reservada é liberada. 422
  `cancel_reason_required`; 404 e 409 como na chegada.
- `GET /api/v1/impound-processes/yard-transfers?status=in_transit` (`impound:read`) — as trocas em trajeto que saem de um pátio ao
  alcance da pessoa ou chegam a ele: `{ data: [{ id, processId, vehiclePlate, vehicleBrand, vehicleModel, fromYardId, fromYardName,
  toYardId, toYardName, toSpotId, toSpotCode, authorizedByName, startedAt }] }`. Sem valor de dívida.
- `GET /api/v1/impound-processes/:processId` — ganha `yardTransfer`, com esses campos, só enquanto há troca em trajeto.
- Em trajeto, 409 `yard_transfer_in_transit` em: saída para outro destino, judicial ou por liberação; nova troca; dar, tirar ou mudar
  a vaga; anular; iniciar a liberação; elegibilidade e lote de leilão. Pagamento e bloqueio judicial seguem permitidos.
- Diárias, guincho e dias do relatório e do recibo seguem o pátio de **entrada** (tabela e fuso), antes e depois da troca.
- Auditoria: `impound.yard_transfer.started`, `.received` e `.cancelled`, só com identificadores. Na trilha do processo,
  `YARD_TRANSFER`.

# Saída do veículo — débito conferido e documentos pela ficha

Nenhuma rota e nenhuma permissão nova.

- `POST …/exits` e `POST …/judicial-exit` aceitam `confirmed_debt_amount` (opcional; decimal com até duas casas): o valor que a
  pessoa conferiu na tela. Se o saldo lido sob a trava for outro, a API responde 409 `exit_debt_changed`.
  O veículo continua no pátio, com o mesmo congelamento de diárias e a vaga mantida, sem ato de saída nem termo judicial.
  - Na saída judicial, as diárias vencidas até a hora do registro são lançadas antes da conferência e permanecem no
    extrato mesmo com o 409. O saldo e o retrato da dívida são relidos sob a trava do processo.
  - Na saída para outro destino, após a recusa o servidor tenta lançar, em uma transação separada, as diárias vencidas
    até a hora do registro e a diferença positiva do reboque pela tarifa vigente. Se esse lançamento falhar, a resposta
    continua sendo 409.
  - Os lançamentos atualizam o extrato e a trilha de cobrança. Repetir a tentativa com as mesmas diárias devidas e a
    mesma tarifa de reboque preserva os encargos já lançados, sem duplicá-los.
  - Formato inválido é 400 `confirmed_debt_amount_invalid`.
- `GET /api/v1/impound-processes/:processId` (`impound:read`, mesmo recorte de pátio):
  - `exitDocuments[]` `{ id, documentType, fileName, uploadedAt, uploadedByName }`: ofícios e mandados guardados desta passagem.
    Só para quem registra a saída (`impound:transition` com `release:approve` ou `release:process`) e com o veículo no pátio.
    Campo ausente é falta de acesso, não lista vazia. Não dá acesso ao conteúdo do arquivo.
  - `exitAct`: o ato gravado, só para quem registra aquele tipo de saída (a judicial também para
    `impound:read_judicial_removals`), com `document`; `debtOpenAmount` só com `charging:read` (senão o campo não vem).

## Regras de repasse por pátio — B-LEG-M05-01 F2

Superfície tenant sob `/api/v1/payouts/yards/:yardId`. O módulo `patios` deve estar ativo; o servidor exige organização, papel e alcance efetivo do pátio. Pátio ou recurso inexistente, de outra organização ou fora do alcance: 404 `not_found`. Identidades de plataforma são recusadas nesta superfície com 403 `platform_identity_forbidden`, mesmo que tenham uma concessão individual. A configuração comercial da fatia da plataforma usa as rotas de plataforma documentadas abaixo. Campos extras nos corpos e na consulta de regras são recusados com 422 `invalid_request`.

- `GET /tax-profile` exige `payouts:read` e retorna 200 com `{ items }`. A leitura administrativa inclui o perfil municipal do pátio e as regras herdadas do grupo. A regra municipal local tem precedência para o mesmo código. As alíquotas usam texto decimal.
- `POST /tax-profile` exige `payouts:manage_rules`. Aceita `{ taxCode, ratePercent, regime, source, incidenceMunicipalityCode?, supersedesRuleId? }` e retorna 201 com a regra municipal de pátio em `DRAFT`, sem início de vigência. A revisão informa o ID do rascunho que substitui. O pátio vem da rota. Aprovação e vigência ficam no fluxo fiscal.

- `GET /recipients` — `payouts:read`; 200 `{ items: [recipient] }` para o pátio solicitado. Use `?duplicates=true` para recebedores não inativos com nome repetido no pátio, ou `?missingVigency=true` para recebedores sem data. Os filtros são mutuamente exclusivos.
- `POST /recipients` — `payouts:manage_rules`; corpo `{ displayName, effectiveFrom, paymentAccountRef }`; 201 `recipient` em estado `PENDING_ACCOUNT` até a confirmação da conta. `paymentAccountRef` é uma referência opaca com até 255 caracteres após remover espaços das extremidades. Referência omitida, nula ou em branco retorna 422 `payment_account_required` com `error.fields: ["paymentAccountRef"]`, sem gravar o recebedor nem sua auditoria. Vigência ausente ou inválida retorna 422 `payout_recipient_vigency_required`. Nome em uso no pátio por recebedor não inativo retorna 409 `payout_recipient_name_exists`.
- `POST /recipients/:recipientId/confirm-account` — `payouts:manage_rules`; corpo `{ paymentAccountRef?, effectiveFrom? }`; confirma conta já informada ou fornece a referência e devolve o `recipient` ativo. Omitir `paymentAccountRef` preserva a referência gravada. Recebedores históricos sem conta continuam listados como pendentes e inelegíveis a repasse até a confirmação. Se nenhuma referência estiver disponível na confirmação, a rota retorna 422 `payment_account_required`. Em recebedor antigo sem vigência, `effectiveFrom` deve ser preenchido na mesma confirmação. Uma data já gravada é preservada.
- `GET /rules?scope=YARD|YARD_ITEM` (parâmetros opcionais `yardPriceSheetId` e `priceSheetItemId`) — `payouts:read`; 200 `rule` ativa para o escopo ou `null` quando não há regra ativa. Para listar os rascunhos legados sem vigência do pátio, use `GET /rules?missingVigency=true` como filtro único. A resposta é `{ items: rule[] }`. Cada rascunho traz `pendingReason` (`awaiting_confirmation` ou `active_rule_exists`) e `confirmable`; com regra em vigor no mesmo escopo, `confirmable` é `false`.
- `GET /rules/history` — `payouts:read`; 200 `{ items: [version] }` com as versões que valeram ou valem no pátio e nos itens dele, da mais nova para a mais antiga. `version` é a regra lida acrescida de `{ effectiveTo, reason, confirmedAt, confirmedByName }`; o identificador de quem confirmou não sai. Qualquer parâmetro na consulta: 422 `invalid_request`.
- `POST /rules` — `payouts:manage_rules`; corpo `{ scope, recipientId, percentage, reason, effectiveFrom, yardPriceSheetId?, priceSheetItemId? }`; 201 `rule` em rascunho. `percentage` é texto decimal exato; o escopo por item exige os identificadores correspondentes. Vigência ausente ou inválida retorna 422 `payout_rule_vigency_required`.
- `POST /rules/:ruleId/activate` — `payouts:manage_rules`; corpo `{ reason, effectiveFrom?, expectedActiveRuleId? }`; 200 `rule` ativa, com nova versão e identificador diferente do rascunho. `expectedActiveRuleId` é a regra em vigor que a pessoa viu (`null` = nenhuma); se outra estiver em vigor na hora da troca, 409 `payout_active_rule_changed`, sem gravar nada. Omitido, vale o comportamento anterior, sem essa conferência. Reenvio da mesma ativação (mesma pessoa e mesmo motivo) devolve 200 com a regra que ela já criou, sem nova versão; se essa regra já tiver sido trocada, 409 `payout_rule_superseded` quando `expectedActiveRuleId` foi enviado e 404 quando não foi. O recebedor deve estar ativo e com conta confirmada; a versão anterior do mesmo escopo é arquivada na transação. Informe `effectiveFrom` na confirmação de um rascunho legado sem data. Rascunho do sistema antigo (com vínculo de origem ou sem vigência gravada) só vale como primeira regra do escopo: havendo regra em vigor, 409 `payout_rule_history_not_confirmable`, sem gravar nada e sem depender da ordem de chegada. Vigência futura retorna 422 `payout_rule_vigency_not_started`. A versão ativa começa no instante da troca, após a vigência declarada no rascunho.

**Leitura dos repasses da organização** (B-LEG-M05-10, F1), sob `/api/v1/payouts`. O módulo `patios` deve estar ativo; as rotas exigem `payouts:read` e `screen:finance.payouts`, só leem e recusam identidade de plataforma (403). A organização vem da sessão e quem é restrito a pátio só lista, soma e abre os seus. Só entra pagamento quitado; cobrança criada e ainda não paga, cancelada ou estornada fica fora. Todo valor é texto decimal com duas casas, somado no banco: a tela não soma.

- `GET /payouts?view=&yardId=&plate=&month=&page=&pageSize=` — `month` é `AAAA-MM`, no fuso do pátio; `view`: `to_pay`, `settled`, `retained`, `month_fees` ou `month_taxes`; `pageSize` até 100 (padrão 25). 200 `{ items, page, pageSize, total, totalAmount }`. A contagem e o valor decimal somam as partes de todas as páginas com o mesmo filtro. Cada item é a parte de um recebedor (`kind: "share"`) ou um valor retido (`kind: "hold"`): `{ id, payoutId, chargeId, intentId, kind, vehiclePlate, removalDocumentNumber, yardId, yardName, timezone, recipientName, paymentMethod, paidAt, paidAmount, gatewayFee, taxes, platformMargin, percentage, amount, status, holdReason }`. `status`: `TO_PAY`, `SENT`, `SETTLED`, `RETAINED`, `RELEASED`, `CANCELLED`; `holdReason`: `NO_RULE`, `PENDING_ACCOUNT`, `YARD_INACTIVE` ou `null`. Parâmetro desconhecido ou inválido retorna 422. O `chargeId` é a cobrança do repasse usada para pedir estorno.
- `GET /payouts/summary` — 200 `{ toPay, settled, retained, monthFees, monthTaxes, retainedByReason, months, yards }`; cada total é `{ amount, count }`. Tarifa e impostos do mês contam uma vez por pagamento, no mês do fuso do pátio. `months` traz até seis meses com pagamento: `{ month, yards, retained, organization, platformMargin, charges, gross }`, em que as cinco partes somam `gross`.
- `GET /payouts/:payoutId` — 200 com os dados do pagamento, incluindo `chargeId` (igual ao `id` do detalhe) e `intentId`, `calculation: { gross, platformMargin, serviceDue, gatewayFee, invoiceTax, municipalTax, distributableBase, yardPercentage, organizationNet }` e `parts: [{ id, kind, recipientName, percentage, ruleVersion, amount, originalAmount, status, holdReason }]`, como ficaram gravados quando a cobrança nasceu. `yardPercentage` é o percentual congelado do pátio, em texto decimal ou `null` quando a versão da regra não o registrava. O `percentage` de cada parte é o do recebedor. Inexistente, de outra organização ou de pátio fora do alcance retorna 404.
- Quando há livro da cobrança, `gross`, `platformMargin` e `gatewayFee` vêm dele. Sem livro, a API usa os valores gravados no repasse. A tarifa do pagador e a margem entram no resumo da cobrança. As partes do repasse e o líquido da organização continuam calculados sobre a base interna.
- `GET /payouts/reconciliation/:intentId` (B-LEG-M05-03, F3) — mesmos portões e o mesmo recorte de pátio; só lê o que está gravado, não consulta o provedor. 200 `{ intentId, payoutId, state, paidAt, expectedAmount, credits: { parts, settledParts, amount, creditedAmount, retainedAmount }, receipts: [{ ownPayment, channel, kind, expectedAmount, receivedAmount, confirmedAt, refundCase }], divergences }`. `state`: `not_settled`, `awaiting_confirmation` (quitado, sem recibo confirmado: quitação não prova repasse), `awaiting_credits`, `reconciled` ou `needs_review` (há divergência). `divergences`: `duplicate_payment`, `paid_above_expected`, `receipt_without_settled_payment` e `payout_dispatch_needs_review` (repasse ou devolução continua pendente de confirmação após o limite de tentativas e a reconsulta pode concluir a operação sem novo envio). `channel`: `NEW` ou `LEGACY`; `kind`: `PRIMARY` ou `DUPLICATE_HELD`; `refundCase`: `OPEN`, `RECOVERY_REQUIRED` ou `null`. `credits` não inclui a margem da plataforma. Referência de pagamento, de crédito, de conta e de evidência não saem na resposta. Sem cobrança de repasse, de outra organização ou de pátio fora do alcance retorna 404; parâmetro de consulta retorna 422.
- Na leitura da conferência, `expectedAmount` usa o total congelado do livro vinculado à cobrança recebida, incluindo sua tarifa. Sem livro, conserva o bruto do repasse; antes do envio, um único livro sem referência permite mostrar o total previsto. Livros com vínculo incompatível ou ambíguo retornam 409 (`code: "CONFLICT"`, `reason: "payout_book_unresolved"`), sem escolher outro meio de pagamento nem alterar dados.
- `POST /payouts/reconciliation/:intentId` exige `payouts:reconcile`. O corpo declara os fatos a conferir. O servidor obtém o valor da cobrança, identifica a conta e a confirmação já vinculadas e relê o pagamento no provedor gravado. Divergência entre as declarações e a fonte oficial retorna 422. Sem comprovação retorna 202 `{ intentId, recorded: false, state: "needs_review", reason }`. A confirmação idempotente retorna 200. Fora do alcance retorna 404.
- `POST /payouts/holds/:holdId/releases` exige `payouts:reconcile`, posição confirmada da cobrança antiga, regra ativa e conta do recebedor confirmada. Grava o pedido e o evento pendente juntos, mantendo o valor retido até a confirmação do crédito. Os valores da resposta são strings em centavos. O provedor declarado precisa corresponder ao do pagamento.
- `POST /payouts/charges/:chargeId/refunds` exige `payouts:reconcile` e recebe `{ refundRef, reason, amountCents }`. Envie centavos inteiros positivos e repita a referência somente para repetir o mesmo pedido. O servidor trava a cobrança e lê os saldos das partes, grava o pedido e suas partes na mesma transação e retorna 202 `{ refundId, amountCents, replay: false }`. `amountCents` na resposta é uma string decimal em centavos. Pedido idêntico retorna 200 com `replay: true`. Divergência de referência, saldo insuficiente, pagamento sem quitação, crédito sem comprovação ou partes que exigem conferência retornam 409. Fora do alcance retorna 404. A resposta da fila representa solicitação pendente de execução e confirmação. Se o estorno consumir todo o saldo de uma retenção com acerto pendente e sem tentativa de despacho, a mesma transação cancela o evento de acerto. Estorno parcial dessa retenção ou tentativa de despacho exige conferência. Duas consultas consecutivas em execuções distintas com todas as partes recusadas, valores e destinatários correspondentes e nenhuma recuperação encerram o estorno como FAILED. A transação libera as reservas das alocações e recompõe o saldo retido em DUE. O acerto cancelado permanece no histórico. Use nova referência para outro pedido. Resposta incompleta ou incerta exige nova conferência e não autoriza reenvio.

`recipient` contém somente `{ id, yardId, displayName, status, accountConfirmed, effectiveFrom }`; conta e sua referência nunca aparecem na resposta. `rule` contém `{ id, yardId, scope, recipientId, percentage, status, version, effectiveFrom, yardPriceSheetId?, priceSheetItemId?, profileId? }`. As leituras de regra acrescentam `shares: [{ recipientId, recipientName, percentage }]` (o recebedor único ou cada parte do perfil dividido, sem conta) e, na regra de item, `priceSheetItemName` e `vehicleCategory`. Criação, confirmação e ativação produzem auditoria transacional sem campo explícito de conta na metadata. Na criação e ativação da regra, o motivo permanece na regra; a metadata da auditoria contém somente `hasReason: true` e `entity_id` identifica a regra. `super_admin` e `platform_admin` não recebem `payouts:read` nem `payouts:manage_rules`.

### Sugestões de endereço

`GET /api/v1/geo/address-suggestions?q=...` exige `geographic:read`. A consulta tem entre 4 e 200 caracteres. Retorna `{ data: { suggestions: { suggestionId: string, label: string }[], reason?: 'disabled' | 'daily_cap' | 'unavailable' } }`; a escolha não é gravada.

# Pendências de importação — resumo da carga

- `GET /api/v1/legacy-import/issues` exige `legacy_import:read` e `legacy_import:read_holds`. `POST /api/v1/legacy-import/issues/:issueId/resolve` exige também `legacy_import:hold_resolve`. A organização e o alcance vêm do ator.
- Cada pendência informa `archiveRecordId`, identificador do registro histórico quando há correspondência única no lote (mesma organização, lote, tabela e resumo `sha256(sistema\ntabela\nchave)` da chave de origem), ou `null` quando não há correspondência inequívoca, inclusive item sem registro no arquivo. A chave de origem não é publicada. O registro histórico informa `deletedInSource: boolean`, verdadeiro para registro da tabela `veiculos` com marca de exclusão `S` na origem.
- Para ator com alcance restrito, a lista omite `summary`.
- Quem tem alcance restrito vê e resolve pendências com vínculo único ao seu pátio ou a registro só de filial que alcança diretamente ou por um pátio concedido. Pendências órfãs, ambíguas ou ligadas a processo mapeado sem pátio exigem alcance de organização inteira.
- `batch_id`, `issue_code` e `state` valem na lista e em `summary.total` e `summary.byCode`. A resposta é `{ data: [...], summary: { total, byCode: [{ issueCode, count }], unidentifiedVehicles, lastLoad } }`. `summary.lastLoad` traz `{ batchId, processes, waiting, excluded }` da última carga concluída da organização — a carga de `batch_id`, quando ele é informado; `processes` soma os processos projetados e os já carregados em retomada do mesmo lote — e vale `null` quando não há carga concluída (inclusive `batch_id` de lote não concluído). `summary.unidentifiedVehicles` conta processos distintos com veículo sem identificação nos pátios alcançados, vinculados por mapa à carga de `summary.lastLoad.batchId`, sem misturar lotes; sem carga concluída, conta zero. Os filtros de estado e código não se aplicam aos processos.
- Decidir `M05_E01`, `M05_E02`, `M05_E03`, `M05_E05`, `M05_E06` ou `M05_E07` também exige `payouts:reconcile`. A falta dessa permissão para uma pendência no alcance do ator retorna 403 `payouts_reconcile_required`. A decisão de `M05_E07` exige perfil de repasse ativo e válido no pátio correspondente. Quando o pátio é identificado e o perfil é inválido ou está ausente, retorna 409 `payout_profile_missing`.
- A decisão de `M05_E02` exige prova de um único registro original marcado como teste no acervo da organização. O fechamento registra a decisão na auditoria e preserva o original fora dos totais. Sem prova única, retorna 409 `test_recipient_archive_proof_required` e mantém a pendência aberta.
- Resolução fora do alcance devolve o mesmo 404 `issue_not_found` de um id inexistente. Leitor ausente devolve 503 `scope_reader_unavailable`. A lista e a resolução omitem a chave de origem e seu hash, inclusive o campo `sourceKeyRef`.

### Aviso de retirada de lote quitado

- Remetente inativo ou fora do alcance: o aviso é omitido, sem substituto. O log `auction.settled_notice.recipient_ineligible` identifica organização, lote, despacho e remetente para tratamento operacional.
- Falhas ao localizar ou criar o aviso ficam no log operacional. A entrega não é repetida automaticamente.

### Prévia mensal de edital de notificações

`GET /api/v1/reports/notification-edicts/monthly?month=YYYY-MM` exige `impound:notice_edict`. Retorna mês, itens, total, quantidade de linhas incompletas e total do mês anterior. As rotas anteriores (`/reports/notification-edicts` e `/print`) mantêm o contrato próprio e também exigem `impound:notice_edict`, porque mostram o nome do proprietário.

`GET /portal/v1/authority/notification-edicts?month=YYYY-MM` exige sessão de autoridade ativa e limita os itens à unidade e descendentes; não retorna o total do mês anterior.

`GET /api/v1/reports/notification-edicts/monthly/pdf?month=YYYY-MM&conference_mark=<marca>` (`impound:notice_edict`) e `GET /portal/v1/authority/notification-edicts/pdf?month=YYYY-MM&conference_mark=<marca>` (sessão de autoridade ativa) devolvem o PDF da relação conferida. `conference_mark` é o `conferenceMark` da prévia: SHA-256 (64 hexadecimais) do mês, do recorte de quem pede e das linhas impressas, na ordem do papel; não traz dado pessoal nem identificador. O servidor relê o mês e compara:

- sem marca ou com marca malformada: 400 (`conference_mark_required` no console; `BAD_REQUEST` no portal), sem ler a relação;
- relação, mês ou recorte diferente do conferido: 409 `NOTICE_EDICT_CHANGED`, motivo `changed_after_conference`, sem arquivo. O cliente recarrega a prévia e pede nova conferência;
- relação igual com dado faltando: 422 `NOTICE_EDICT_INCOMPLETE`, motivo `incomplete_rows`.

A impressão anterior (`/reports/notification-edicts/print`, no console e no portal) não usa a marca: é outro documento, com filtros próprios, e não parte desta prévia.

A resposta da prévia vem em `data`: `month`, `items`, `totalRecords`, `incompleteRows`, `hasIncompleteRequiredFields` e `conferenceMark`; somente no console vem `previousMonthTotal`. Cada item contém `occurrenceNumber` (número do DRV em `impound_processes.removal_document_number`), `owner`, `creditor`, `plate`, `chassis`, `brand`, `model`, `color` e `missingFields`, sem identificadores internos. A competência usa o vencimento no fuso de cada pátio e inclui notificações `COMPLEMENTARY_EDICT` nos estados `DUE` e `ISSUED`. As linhas incompletas permanecem na prévia.

### Conexões de provedores

A organização vem da sessão autenticada. O cadastro é da organização. As atribuições a pátios pertencem à F3.

- GET `/api/v1/provider-connections` exige `provider_connections:read` e retorna estado, ambiente, datas, padrão, `adapterAvailable` e os indicadores mascarados `credentials.api_token` e `credentials.webhook_secret`. Os campos `apiToken` e `webhookSecret` mantêm o mesmo indicador para clientes existentes.
- POST `/api/v1/provider-connections` exige `provider_connections:manage` e recebe `kind`, `provider`, `environment` e `label`. Retorna 201 com o rascunho.
- PUT `/api/v1/provider-connections/:connectionId/credentials` exige `provider_connections:manage` e recebe `kind` e `value`. Retorna 200 com configuração, sufixo e data. Erros incluem 403 por autoridade insuficiente, 404 por conexão ausente, 422 por confirmação pendente ou entrada inválida e 503 por cofre indisponível.
- POST `/api/v1/provider-connections/:connectionId/webhook-key` exige autoridade de gestão e conexão Stripe de pagamento. Sem corpo, retorna 201 com `webhookKey` e `confirmationId`, com `Cache-Control: no-store`. A nova chave fica inativa até a mesma pessoa confirmar a cópia enviando `{ confirmationId }` no corpo ao mesmo endereço, em até 10 minutos. O servidor ativa a nova chave e revoga a antiga na mesma transação, devolvendo 200 `{ confirmed: true }`. Repetir a confirmação da chave vigente devolve o mesmo recibo. Uma proposta vencida ou substituída devolve 409 `webhook_key_confirmation_expired`.
- POST `/api/v1/webhooks/providers/:webhookKey` valida o aviso Stripe no corpo cru de até 256 KB. A resposta é 404 para chave desconhecida ou revogada, 401 para assinatura inválida e 200 após gravar ou reconhecer repetição. O aviso não altera a cobrança.
- POST `/api/v1/provider-connections/:connectionId/activate` ativa um rascunho com `api_token` vigente e legível. Responde 422 `credential_missing` sem token vigente, 422 `invalid_transition` fora de rascunho ou 503 `vault_unavailable` se o token não puder ser aberto.
- POST `/api/v1/provider-connections/:connectionId/default` exige conexão ativa e troca o padrão do mesmo tipo e ambiente em uma transação. Responde 422 `connection_not_active` ou 409 `default_conflict` se outra operação ocupar o padrão ao mesmo tempo.
- POST `/api/v1/provider-connections/:connectionId/retire` recebe `{ reason }`, registra o motivo na trilha, mantém as credenciais e retira o padrão sem promover outra conexão. Responde 422 `invalid_reason` se faltar um motivo em texto ou 422 `invalid_transition` para uma conexão já aposentada.
- GET `/api/v1/provider-assignments` aceita autoridade de leitura ou gestão de provedores, inclusive a do gestor reconhecido do grupo. Exige os filtros `kind` (`payment` ou `invoice`) e `environment` (`sandbox` ou `production`). Retorna, por pátio, a conexão em uso. A leitura delegada retorna os pátios da concessão vigente, incluindo os pátios atuais dos grupos e das filiais concedidos. As operações em lote e os pedidos de mudança conferem esse mesmo alcance para todos os pátios.
- POST `/api/v1/provider-assignments` exige `provider_connections:manage` e recebe `kind`, `connectionId`, `yardIds` (1 a 200) e `reason`. Retorna `{ changed }`. Pátio fora do alcance ou inexistente é 404 `yard_not_found`; pátio inativo, conexão inativa ou de outro tipo é 422; troca simultânea é 409 `assignment_conflict`; pagamento em produção é 422 `second_confirmation_required`.
- POST `/api/v1/provider-assignments/end` exige `provider_connections:manage` e recebe `kind`, `environment`, `yardIds` e `reason`. Encerra a atribuição do pátio, com as mesmas recusas de alcance e concorrência.
- GET `/api/v1/platform/tenants/:tenantId/fleet-access` (plataforma, `platform:tenants:read`) lista as pessoas ativas da organização e as telas de Frota liberadas, negadas e sem acesso. `revocableScreens` lista as telas com liberação individual registrada e ainda revogável, inclusive quando o perfil ou uma negação impedem o acesso efetivo. Resposta `no-store`.
- PUT e DELETE `/api/v1/platform/tenants/:tenantId/fleet-access/:userId` (plataforma, `platform:modules:manage`) liberam e revogam telas de Frota com `{ screens, reason }`. Retornam 204; chave fora do catálogo de Frota é 422 `fleet_screen_unknown`.
- As três rotas POST de ciclo de vida exigem autoridade de gestão (`provider_connections:manage` ou gestor do grupo reconhecido), retornam 200 com `{ id, status, isDefault }` e usam 404 `connection_not_found` para identificador inválido, inexistente ou de outra organização. Ativação e padrão de pagamento em produção pela rota direta respondem 422 `second_confirmation_required`, inclusive para o gestor do grupo.
- O cadastro recusa rótulo que contenha credencial com 422 `invalid_label`. A aposentadoria recusa motivo que contenha credencial com 422 `invalid_reason`, sem gravar o motivo.

#### Designações de confirmadores

- GET `/api/v1/provider-change-confirmers` aceita a autoridade de leitura do módulo e o filtro `status` (`live` por padrão, `revoked` ou `all`). Retorna as designações da organização da sessão.
- Nas rotas de confirmadores, as recusas 403 e 409 trazem o motivo em `error.reason`. Escritas na organização sem gestor do grupo reconhecido, inclusive com autenticação legada, retornam 403 `group_manager_required`.
- POST `/api/v1/provider-change-confirmers` exige gestor do grupo reconhecido no servidor. Recebe `{ userId, reason }` e retorna 201. O motivo tem 10 a 500 caracteres. Usuário desconhecido ou fora da organização recebe 404 `user_not_found`. Usuário inativo recebe 422 `user_inactive`. Autodesignação ou designação repetida recebe 409 `self_designation` ou `already_designated`.
- POST `/api/v1/provider-change-confirmers/:confirmerId/revoke` exige a mesma autoridade e recebe `{ reason }`. Retorna 200. Designação desconhecida ou fora da organização recebe 404 `confirmer_not_found`. Designação revogada recebe 409 `confirmer_not_live`.
- A resposta de uma designação contém `id`, `userId`, `designatedBasis`, `designatedBy`, `designatedAt`, `reason`, `revokedAt`, `revokedBasis`, `revokedBy` e `revokeReason`. Todas as respostas usam `Cache-Control: no-store`. A trilha é gravada na transação da designação ou revogação. Durante esta fase, a confirmação de pedidos continua pela via do gestor.

- No console, GET e POST `/api/v1/platform/tenants/:tenantId/provider-change-confirmers` usam o mesmo contrato de lista e designação. POST no sufixo `/:confirmerId/revoke` revoga. A lista exige `platform:tenants:read`. Designar e revogar exigem `platform:users:create_admin`. Organização desconhecida é 404 `organization_not_found`. Em designação pela plataforma, `designatedBasis` é `platform` e `designatedBy` é nulo. A trilha da organização registra `actorType: "system"` e `origin: "platform"`. A identidade do operador do console fica na trilha da plataforma.

#### Pedido de mudança da conta de pagamento de produção

Ativar, tornar padrão, trocar a credencial de conexão ativa e trocar ou encerrar a atribuição de pátios, quando é pagamento em produção, passam por um pedido. As rotas diretas seguem respondendo 422 `second_confirmation_required`. O pedido vale 24 horas pelo relógio do banco. Toda resposta é `no-store`. O valor da credencial nunca volta em resposta, trilha ou aviso.

- GET `/api/v1/provider-connections` lista o catálogo mascarado da organização para quem tem autoridade de leitura no módulo. Com `?includeAuthority=1`, retorna `{ items, manageYardIds }`. `null` indica alcance de gestão na organização inteira. A lista de IDs indica o recorte de gestão por pátio e pode estar vazia. As rotas de escrita conferem a autoridade no momento da ação.
- GET `/api/v1/provider-change-requests` exige `provider_connections:read` e aceita `?status=` (`pending`, `applied`, `cancelled`, `expired` ou `stale`; outro valor é 422 `invalid_status`). Retorna até 200 pedidos, do mais novo para o mais antigo, com `{ id, operation, kind, environment, connectionId, yardIds, credentialKind, reason, status, approvalBasis, confirmedVia, proposedBy, proposedAt, expiresAt, decidedBy, decidedAt, decisionReason, stateHash, canConfirm }`. `canConfirm` expressa a capacidade de quem está lendo confirmar aquele pedido pendente segundo sua autoridade vigente. A rota confirma a autoridade no momento da decisão. `confirmedVia` é `designated`, `group_manager` ou nulo antes da aplicação. O pendente traz também `confirmationAvailability`, hoje sempre `no_confirmer`: não há designado que confirme e o gestor do grupo ainda pode confirmar. Quem tem recorte de pátios vê só os pedidos de pátios inteiramente dentro do recorte.
- POST `/api/v1/provider-change-requests` exige `provider_connections:manage` ou o gestor do grupo reconhecido. Recebe `{ operation, connectionId?, yardIds?, credentialKind?, value?, clientActionId, reason }`, com `operation` em `activate_connection`, `set_default`, `rotate_credential`, `assign_yards` ou `end_assignments` e `reason` de 10 a 500 caracteres. Retorna 201 com `{ id, status, expiresAt, stateHash }`, ou 200 com o mesmo pedido quando a ação se repete e o proponente ainda tem alcance sobre todos os alvos do pedido gravado. Se perdeu o alcance, recebe 404 `change_request_not_found`. Para o gestor do grupo o pedido já nasce `applied`. O gestor é reconhecido no banco; campo, papel ou cabeçalho enviado pelo cliente é ignorado.
  - 422: `client_action_id_required`, `invalid_operation`, `invalid_reason`, `invalid_yard_ids`, `invalid_yard_id`, `empty_yards`, `too_many_yards`, `invalid_credential`, `confirmation_not_required` (use a rota direta), `invalid_transition`, `connection_not_active`, `yard_inactive`, `credential_missing`, `credential_environment_mismatch`, `environment_unverifiable`.
  - 404: `connection_not_found`, `yard_not_found`. 409: `request_already_pending` (já há pedido pendente para o alvo), `idempotency_conflict` (mesma ação com outro conteúdo ou outro segredo).
- POST `/api/v1/provider-change-requests/:requestId/confirm` recebe `{ reason, stateHash }` e retorna 200 `{ id, status: "applied" }`. A mudança, a trilha, o aviso aos administradores e o encerramento do pedido entram na mesma transação. Só o gestor do grupo confirma, e nunca quem pediu (D-DONO-1812-RECOMENDACOES-TARDE, item 7). Autoridade, marca do gestor e alcance são relidos nessa transação. A designação de confirmador não autoriza mais; ela segue legível nos pedidos já confirmados por essa via, com `confirmedVia: "designated"` e `confirmerDesignationId`. A base permanece `second_user` na confirmação; a trilha dos atos e do pedido registra `confirmedVia`.
  - 403: `confirmer_not_independent` sem a marca do gestor do grupo, mesmo com designação viva; `permission_required` sem autoridade de gerir. A recusa não altera pedido, alvo, trilha ou avisos.
  - 409: `same_actor`, `hash_mismatch`, `request_not_pending`, `request_expired` (o pedido vira `expired`), `state_changed` (o alvo mudou depois do pedido, que vira `stale`; faça outro).
  - O pedido pendente não gera aviso pessoal: o gestor do grupo o encontra na lista de pedidos. A aplicação direta do gestor conserva os avisos de aplicação e não envia pedido de confirmação.
- POST `/api/v1/provider-change-requests/:requestId/cancel` recebe `{ reason }` e retorna 200 `{ id, status: "cancelled" }`. Pode cancelar quem pode gerir o alvo. Pedido já encerrado ou vencido é 409 `request_not_pending`.
- Nas quatro rotas: 403 `forbidden` sem autoridade; 404 `change_request_not_found` para pedido inexistente, de outra organização ou fora do recorte; 503 `vault_unavailable` quando o cofre não abre ou não cifra. Operações simultâneas sobre o mesmo alvo podem responder 409 `change_conflict`, `default_conflict` ou `assignment_conflict`; nada é gravado e a tentativa pode ser repetida.

### Credenciais de consulta externa

- GET /api/v1/external-consultation-credentials → 200 { data: [{ id, partnerName, partnerCnpj, status, createdAt, revokedAt, revokeReason }] }. CNPJ sem máscara. Situação Ativa ou Cancelada. Datas ISO, com revokedAt e revokeReason nulos enquanto ativa.
- POST /api/v1/external-consultation-credentials { partnerName, partnerCnpj } → 201 com o mesmo DTO em data e accessKey somente nesta resposta, com Cache-Control: no-store. CNPJ com ou sem máscara. Duplicidade ativa → 409 external_credential_already_active.
- POST /api/v1/external-consultation-credentials/:credentialId/revoke { reason } → 200 com o DTO atualizado. Já cancelada → 409 external_credential_already_revoked. Inexistente ou de outra organização → 404 external_credential_not_found.
- Corpos inválidos ou com campo desconhecido → 400. A sessão precisa ter papel tenant_admin, authority_credentials:manage, módulo patios e alcance efetivo da organização inteira. Alcance não integral → 403 org_wide_required. Falha da leitura → 503 scope_reader_unavailable.

## Contas, cheques e gestão de usuários

Cheque: POST aceita is_sight true sem due_date, ou due_date válida com is_sight false/omitido; ausência retorna 422 cheque_settlement_required; número ativo duplicado na mesma conta retorna 409 cheque_number_exists. Valores legados podem ter ambos nulos; edição preserva modalidade válida. Aplicável também ao cheque criado em lote.

Nas seis escritas em /users/:userId (PATCH, PUT access-scope, POST permission-grants, DELETE permission-grants/:grantId, PUT e DELETE organization-view): diante de alvo visível com marca vigente de gestor do grupo econômico ao qual a organização está atualmente vinculada, outro administrador recebe 403 FORBIDDEN target_not_manageable antes da escrita. O próprio alvo e a plataforma seguem sujeitos às guardas existentes. Alvo invisível conserva o 404. Alcance idêntico conserva as linhas. Marca revogada, grupo removido, vínculo encerrado ou marca de outro grupo não acionam esta proteção.

PATCH e DELETE de /financial-accounts/:id reavaliam o alcance dos pátios depois de travar a conta na transação de escrita. Se deixou de alcançar a conta, o ator recebe 404 account_not_found. Se passou a vê-la parcialmente, recebe 403 account_scope_forbidden. Para conta ainda integralmente acessível, a inativação mantém 409 account_in_use_by_yard quando há pátio ativo vinculado, e a edição mantém a guarda de saldo de abertura e moeda. As permissões da rota permanecem as mesmas.


### Consulta externa de veículo

No portal público, `POST /portal/v1/external/vehicle-status`. Um cabeçalho x-consulta-externa-chave no formato id.segredo. Corpo JSON de até 16 KiB exclusivamente com workOrderCode (string de 1 a 256 caracteres depois de aparar, preserva caixa, prefixo e zeros) e plate (string com sete alfanuméricos após normalização). Credencial válida até cancelamento, vinculada a PORTAL_TENANT_ID. A consulta seguinte ao cancelamento recebe 401.
- 200 {"found":false} se o par não comprovar uma passagem elegível ou faltar a placa no corpo. Positivo {"found":true,"situation":"…","yardName":"…","enteredAt":"AAAA-MM-DD"}; yardName pode ser null e enteredAt é a data no fuso de negócio.
- 400 {"error":{"code":"invalid_request"}} para corpo inválido de pedido autenticado dentro da cota.
- 401 {"error":{"code":"unauthorized"}} para credencial inválida ou tenant ausente.
- 429 {"error":{"code":"rate_limited"}} após 60 consultas por credencial autenticada ou 30 falhas de autenticação por endereço da conexão. São janelas de cinco minutos, por processo, independentes e iniciadas no primeiro pedido da respectiva chave. Nenhuma leitura de OS no 429.
- 500 {"error":{"code":"internal_error"}} para falha interna, inclusive na escrita de trilha obrigatória. Respostas POST com Cache-Control: no-store.

### Retirada do lote e devolução à custódia

- `POST /api/v1/auction-events/:eventId/lots/:lotId/withdraw` exige alcance sobre o evento e sobre o pátio do processo. Um lote inexistente ou com processo fora do alcance retorna `404 AUCTION_LOT_NOT_FOUND` com `reason: lot_not_found`, inclusive se já vendido ou retirado. A devolução de um processo LOTTED à custódia, quando autorizada por `auction:reclaim`, e a marcação do lote são confirmadas na mesma transação.
- `POST /api/v1/impound-processes/:processId/auction/reclaim` exige o pátio do processo e relê a concessão depois de travar o processo. Processo inexistente ou fora do alcance retorna `404 AUCTION_PROCESS_NOT_FOUND` com `reason: process_not_found`.
- Para as duas operações, sem leitor de alcance o servidor retorna `503 AUCTION_SCOPE_UNAVAILABLE` com `reason: scope_reader_unavailable` antes de consultar os recursos.

As rotas e chaves RBAC existentes são as mesmas. Sem alteração de instantâneo de rotas nesta fatia.

### Confirmação da vistoria do sistema antigo (LV)

`POST /api/v1/impound-processes/:processId/legacy-inspection-confirmation` exige
`impound:record_entry_inspection` e alcance sobre o pátio atual do processo.
Envie `{ "opened_photo_ids": ["<id da foto>"] }` com os IDs das fotos de entrada
que o operador abriu. O servidor confere a disponibilidade das fotos pela FA1 e
conta IDs distintos. Uma repetição na mesma passagem pelo pátio devolve a confirmação
existente com `200`.

A resposta `200` contém `data` com `id`, `yard_id`, `confirmed_by`,
`confirmed_by_name` (nome ou `null`), `confirmed_at` em ISO 8601,
`available_photo_count` e `opened_photo_count`. Outro pátio, outra organização
e processo inexistente devolvem o mesmo `404 not_found`. Sem foto de entrada
disponível, a resposta é `409 legacy_inspection_missing`. Com fotos disponíveis,
uma seleção vazia ou com IDs inválidos ou indisponíveis devolve
`422 legacy_inspection_opened_photos_invalid`.

A conferência do leilão aceita uma vistoria de recepção completa ou a confirmação
da vistoria antiga válida no pátio atual. Cada transferência física exige nova
confirmação da vistoria antiga, inclusive o retorno a um pátio anterior.

### Regularização de venda importada (B-LEG-M06-08 08g)

Dois atos sobre `/api/v1/impound-processes/:processId/legacy-sale-regularization`, ambos
exigem `impound:read`, alçada de `tenant_admin` e alcance do processo:

- `POST .../request` — PEDIR. Corpo `{ "action": "undo" | "close", "reason": "<texto>", "document_reference": "<texto|null>" }`.
  Grava o pedido num evento da custódia sob a trava do processo; a identidade de quem pede
  é a do ATOR autenticado (nunca vem do corpo). Campo desconhecido no corpo devolve
  `400 unknown_field` (inclui `requested_by_user_id`).
- `POST .../approve` — APROVAR, por OUTRO administrador. Corpo `{ "action": "undo" | "close" }`,
  que precisa coincidir com a ação do pedido aberto. O servidor lê do evento gravado quem
  pediu e devolve `409 self_approval_forbidden` se for a mesma pessoa. Recusas `404`:
  `no_open_request` (sem pedido aberto), `request_already_used` (pedido já usado),
  `request_action_mismatch` (pedido de outra ação) e `process_not_found`/`not_found`
  (processo de outra organização ou inexistente).

- `action: "undo"` devolve o processo vendido por importação (`origin=LEGACY_IMPORT`,
  `outcome=SOLD`) a `ACTIVE_CUSTODY` sem apagar a venda (o "não pago" é o evento de custódia
  `STATUS_CHANGE legacy_sale_undone`). Só vale para veículo ainda no pátio: com saída física
  registrada devolve `409 already_retired_requires_close`.
- `action: "close"` só vale para veículo JÁ retirado fisicamente (ProcessExit presente)
  e leva o processo a `CLOSED`, com data, motivo e documento na trilha. Sem saída física
  devolve `409 not_retired_requires_undo`.
- Nenhum lançamento financeiro é criado. Processo fora do estado leiloado devolve
  `409 not_legacy_sold_state`; sem venda importada, `409 legacy_sale_not_found`.

### Compartilhamento de cotação de compra

- `GET /api/v1/purchase-quotes/:quoteId` exige `purchase_quotes:read` e alcance da cotação. Com `purchase_quotes:share`, o detalhe inclui `data.shareLink`: `null` quando nunca houve emissão, ou `{status,expiresAt}` com vencimento em ISO 8601. A precedência é `used`, `revoked` (inclui anulação), `expired` e `active`. A leitura do estado não consome o link nem recupera o token. A lista e o detalhe sem a chave de compartilhamento omitem o campo.
- `POST /api/v1/purchase-quotes/:quoteId/share` exige `purchase_quotes:share` e alcance da cotação. Retorna 201 com `{data:{token,expiresAt}}`; o token é mostrado uma vez, expira em sete dias e uma nova emissão substitui a anterior. A resposta não deve ser armazenada em cache. Cotação anulada responde 404 também na reemissão e preserva os dados do link anterior.
- `POST /api/v1/purchase-quotes/:quoteId/share/revoke` exige a mesma permissão e alcance; retorna `{data:{revoked:true}}`.
- `GET /api/v1/purchase-quotes/shared/:token` é público, limitado por origem e não usa organização informada pelo cliente. A primeira leitura válida consome o link e retorna `{data:{supplier,title,total,items}}`, um retrato imutável da cotação. Link inexistente, vencido, usado, revogado ou de cotação anulada ou excluída recebe o mesmo 404. O estado da cotação é verificado na mesma transação que consome o link. Valores e quantidades são textos decimais. Nenhum identificador de organização ou pátio é exposto. Configure proxies e observabilidade para não registrar a URL desse endpoint; o servidor não a passa ao logger.

Emissão e reemissão registram `purchase_quote.share_issued` e revogação registra `purchase_quote.share_revoked` na auditoria da cotação, sem URL, token ou hash. A chave `purchase_quotes:share` nasce sem concessão a papéis.

### Ingressos e alocação de pagamentos on-line

O ingresso conserva a data efetiva do pagamento, a data contábil e a conta histórica. O ato de quitação aplica só a parcela atribuída ao processo, preserva o saldo do ingresso e informa as fontes no recibo. A repetição do mesmo ingresso não duplica o lançamento. As portas de baixa e retidos revalidam calendário, período, processo, pátio e intenção antes de usar a porta de ingresso. As saídas e a desconstituição pertencem à frente de estorno.

### Conta de abastecimento e alcance de pátio

Na edição financeira de abastecimento, a conta é conferida novamente na mesma unidade, depois de travar o abastecimento e antes de gravar. A operação recusa a edição se a conta deixar de estar ao alcance do ator.
### Classificação de título financeiro

`POST /api/v1/financial-titles/:financialTitleId/classification` exige permissão de atualização do lado do título. Recebe `cost_center_id`, `origin_category_id` (UUIDs obrigatórios) e `client_action_id` (identificador obrigatório de até 120 caracteres). `financial_category_id` não é aceito. Centro e origem devem estar ativos e visíveis à organização; a origem deve ter o tipo ORIGEM. Título de outra organização responde 404. Uma repetição da mesma chave pelo mesmo ator e com o mesmo pedido retorna o recibo original; usar a chave com outro pedido responde 409. O recibo contém `title_id`, `cost_center_id`, `origin_category_id` e `created_at`. A atualização, o histórico e o recibo são gravados juntos.
### Oficina de manutenção — `POST /api/v1/maintenance-orders/:maintenanceOrderId/workshop`

Exige `maintenance_orders:update`, `maintenance_orders:workshop` e `screen:fleet.maintenance`. A chave de oficina nasce sem concessão por papel. O corpo é `{ "status": "confirmed" | "in_service" | "done" | "canceled" }`; a ordem inicia `scheduled`, e segue `scheduled → confirmed → in_service → done`, com cancelamento antes do término. Confirmar exige uma pessoa diferente de quem criou a ordem, data agendada, fornecedor cadastrado como oficina e alcance do ator sobre a viatura e o fornecedor. A confirmação pelo próprio autor retorna 403 com `self_workshop_confirmation`; organização ou pátio inacessível retorna 404. A resposta é `{ data: ordem }`, com `workshopStatus`, `vehicleStoppedAt` e `vehicleRestoredAt`. A parada decorre da manutenção confirmada ou em execução, e a disponibilidade permanece bloqueada enquanto houver outra manutenção ativa. Transição inválida retorna 422; conflito de viatura ou estado concorrente retorna 409, sem mudança na ordem. O despacho não pode usar viatura parada. A interface de agendamento e a autorização da chave na guarda T13 não fazem parte desta entrega.

### Ficha fiscal do processo

Em cada linha de GET /api/v1/impound-processes/:processId/nfse, releasePending identifica um encargo sem documento fiscal na fila da restituição comum confirmada. A ficha usa o mesmo vínculo com o ato que a lista e o resumo. O campo situation também representa estados de documentos já gravados. As leituras não reservam série nem enviam nota. A emissão continua sendo uma ação explícita na rota do encargo. O acréscimo manual pago junto com o encargo corrigido entra como serviço a emitir, com a mesma regra do extrato (`invoiceBasis`); ajuste negativo não gera nota. Na lista de processos, `withNoteCount` conta só os serviços que têm nota. O `amount` do encargo com desconto é o valor da nota; o desconto já abatido aparece na sua linha e não entra de novo na soma.

### Relatório e impressão de documentos fiscais

A lista, o relatório e o resumo diário aceitam `status` (`DRAFT|PROCESSING|UNKNOWN|CONFIRMED|REJECTED|CANCELLING|CANCELLED`), `yardId`/`yard_id`, `processId`, `branch_id`, `jurisdiction_profile_id` (UUIDs), `archived=true`, `q` (até 100 caracteres, busca literal no número e, com `parties:read_personal`, no nome do tomador) e `issued_from` com `issued_to` (instantes UTC ISO, inclusivos). A lista usa `page` (≥ 1), `pageSize`/`page_size` (1 a 100, padrão 12) e `sort` (`issued_at|number|amount_cents|status` com `:asc` ou `:desc`; padrão `issued_at:desc`). Parâmetros repetidos, os dois nomes de um alias e filtros inválidos retornam 422 `list_query_invalid`. Com `archived=true`, só as arquivadas entram. Um processo fora do escopo produz lista e totais vazios. Sem `status`, a lista inclui as rejeitadas não arquivadas. Para lista, relatório e resumo por situação, `DRAFT` e `UNKNOWN` contam como `PROCESSING`, inclusive no filtro; o detalhe preserva o estado individual da nota.

`GET /api/v1/fiscal/documents/report` exige `fiscal_documents:read`, `screen:finance.fiscalDocuments`, `reports:read`, `reports:money:read` e `reports:export`. Aceita os filtros da listagem e devolve `data` com `filters`, `generated_at`, `items`, `total_items` e `total_amount_cents`; cada item tem `amount_cents`. O relatório usa os documentos no alcance do usuário, sem paginação, até 100 itens. Acima desse limite responde 422 `report_limit_exceeded`, sem truncamento silencioso.

A auditoria do relatório registra os filtros estruturados, a contagem, o formato e se houve busca por texto. O conteúdo de `q` pode conter dados pessoais e fica fora da auditoria.

Com `Accept: application/pdf`, a mesma operação entrega uma folha A4 com os filtros, o período, a data e a hora, as notas e o total fornecidos pela consulta do relatório. Quando disponível, a marca PNG ou JPEG da filial do primeiro pátio da lista compõe o cabeçalho. O JSON continua como formato padrão. A resposta inclui `Vary: Accept` e o mesmo recorte e permissões se aplicam aos dois formatos.

`GET /api/v1/fiscal/documents/:id/print` exige `fiscal_documents:read` e `screen:finance.fiscalDocuments`; devolve o PDF verificado de documento confirmado ou cancelado. Documento inexistente ou fora da organização ou pátio acessível responde 404; outros estados respondem 409. As respostas de relatório e impressão não são armazenadas em cache.

## Configuração comercial da fatia da plataforma

As cinco rotas em `/api/v1/platform/tenants/:tenantId/payout-share-rate` exigem a permissão
`platform:payout-share:manage` e o papel `platform_admin`. A organização vem do parâmetro UUID
`tenantId`. Os corpos rejeitam campos que não constam na tabela.

| Método e caminho relativo | Corpo | Sucesso |
|---|---|---|
| GET / | — | 200, versão vigente ou `{ "data": null }` |
| GET /versions | — | 200, versões em ordem decrescente de versão |
| POST /versions | `rate_percent` decimal em texto de 0 a 100, com até seis casas, `reason`, `client_action_id` | 201, versão DRAFT |
| POST /versions/:rateId/contract-approval | `approval_reference`, `reason`, `client_action_id` | 200, versão com aprovação registrada |
| POST /versions/:rateId/activate | `reason`, `client_action_id` | 200, versão ACTIVE. Zero desliga a cobrança adicional e pode ser ativado sem aprovação. |

`reason` tem de 1 a 500 caracteres, `client_action_id` de 1 a 128 e `approval_reference`
de 1 a 200. A versão pública traz `id`, `rate_percent`, `status`, `version`, `effective_from`,
`contract_approved_at`, `contract_approval_present` e `updated_at`, dentro de `data`.
O replay idêntico devolve o status e o corpo originais. A reutilização da chave para outro
conteúdo no mesmo tipo de operação devolve 409 `client_action_conflict`.

Todas as rotas retornam 403 quando a autorização falha, 400 `invalid_tenant_id` para UUID de organização inválido e 404 `org_not_found` para organização inexistente. As escritas também retornam 403 `platform_actor_required` sem identidade do ator, 400 `invalid_body_field` para corpo inválido e 409 `client_action_conflict` para reutilização divergente da chave.

- A criação retorna 422 `invalid_rate` para percentual inválido.
- A aprovação e a ativação retornam 404 `rate_not_found` para versão inexistente, com UUID inválido ou de outra organização, e 422 `not_draft` para versão fora de DRAFT.
- A ativação de percentual positivo sem aprovação retorna 422 `contract_approval_required`.

## Configuração da cobrança direta de veículos

`GET /api/v1/platform/tenants/:tenantId/vehicle-connect/:environment` exige
`platform:payout-share:manage` e papel `platform_admin`. O ambiente é `test` ou `live`.
A resposta `data` traz `active_rate`, `rate_versions`, `credential`, `binding` e `methods`.
A credencial aparece como máscara e data de instalação. O percentual usa as cinco rotas
da configuração comercial, inclusive quando a credencial está ausente.

`POST /api/v1/platform/tenants/:tenantId/vehicle-connect/:environment/test-connection`
usa a mesma autorização e verifica o vínculo no ambiente selecionado. Com a porta de
teste disponível, responde `{ "data": { "ok": true, "methods": ["pix"] } }` quando confirma
a conta e suas capacidades. O runtime padrão retorna 409 `vehicle_connect_held` e mantém
a emissão desligada.

## Relatório de recebimentos por fora do Stripe

`GET /api/v1/me/vehicle-margins` usa a organização e o alcance de pátios da sessão. Sem
`reports:money:read`, a resposta omite os valores e preserva as quantidades. A plataforma consulta
uma organização por vez com `GET /api/v1/platform/vehicle-margins?tenantId=<uuid>` e
`platform:billing:read`.

A resposta `data` agrupa as baixas de balcão e dinheiro por pátio e mês. A estimativa usa a taxa
publicada na data do recebimento, inclusive uma taxa já arquivada vigente naquele instante.
Quando falta taxa para algum recebimento de um grupo, sua estimativa vem como `null`. Todas as
linhas trazem `charged: false`. Quando disponível, `yardName` acompanha a identificação do pátio.
A leitura não cria cobrança nem dívida.

`data.scopeTotals` fornece os totais monetários prontos para os filtros da tela. Cada item tem
`month` (`YYYY-MM` ou `null` para todas as competências), `yardId` (ou `null` para todos os pátios
autorizados), `receivedCents` e `estimatedMarginCents`. A estimativa fica `null` se faltar taxa em
qualquer linha do recorte. O servidor recompõe os totais após aplicar o alcance de pátios e omite
`scopeTotals` quando a pessoa não tem `reports:money:read`. O cliente seleciona o item correspondente
ao filtro e não soma valores. Sem agregado recebido, mostra valor indisponível.

`data.emptyScopeTotal` contém os totais zero para uma combinação de filtros sem recebimentos
por fora. Ausência de percentual em um recorte com pagamentos continua sendo `null`.
`data.directScopeTotals` consolida separadamente os recibos Stripe pelo mesmo par `month`/`yardId`,
com `null` para todas as competências/pátios autorizados. Cada item tem `originalMarginCents`,
`netMarginCents` (original mais ajustes), `receivedMarginCents`, `pendingMarginCents` (em conciliação)
e `disputedMarginCents` (em contestação). O servidor recompõe esses totais após restringir os pátios.
Sem `reports:money:read`, ambos os campos são omitidos, assim como os demais valores.

Nos mesmos endpoints, `data.directRows` é a lista de cobranças diretas Stripe vinculadas a um
recibo aplicado, sujeita ao mesmo recorte por organização e pátio. Na rota `/me`, sem
`reports:money:read`, o campo é omitido. As linhas de `directRows` não entram nos totais do relatório
de recebimentos por fora.

| Campo | Tipo e significado |
|---|---|
| `receiptRef` | string. Referência canônica do recibo. |
| `month` | string `YYYY-MM`. Competência do primeiro lançamento do recibo. |
| `yardId`, `yardName` | strings. Identificação e nome do pátio. |
| `serviceCents` | inteiro. Serviço aplicado, em centavos. |
| `processingFeeCents` | inteiro ou `null`. Tarifa congelada da guia, disponível quando o serviço está integralmente aplicado. |
| `ratePercent` | string decimal. Percentual congelado na emissão. |
| `originalMarginCents` | inteiro. Margem original lançada, em centavos. |
| `adjustmentCents` | inteiro com sinal. Soma dos ajustes, em centavos. |
| `receivedMarginCents` | inteiro. Margem conciliada com o provedor, em centavos. Zero enquanto em conciliação ou em disputa. |
| `state` | `reconciling` (em conciliação), `received` (recebida) ou `disputed` (em contestação). |

### B-LEG-M06-04 — histórico das importações de resultados

| Método | Rota | Permissões | Contrato |
|---|---|---|---|
| GET | `/auction-events/:eventId/result-imports` | `screen:patios.auctions` + `auction:record_result` + `impound:transition` | Histórico paginado do evento, sem conteúdo privado do arquivo. |

`GET /api/v1/auction-events/:eventId/result-imports?limit=20&offset=0` exige `screen:patios.auctions`, `auction:record_result` e `impound:transition`, as mesmas chaves do envio do arquivo. Sem nova concessão. A leitura exige o alcance do evento e filtra organização e evento.

Resposta `200`: `{ data: { items: [{ id, row_count, applied_count, replayed_count, rejected_count, status, created_at }], has_more, limit, offset } }`. Ordem: `created_at DESC, id DESC`. Limite de 1 a 200 (padrão 20), deslocamento inteiro não negativo; parâmetro inválido dá `422 invalid_pagination`. Evento inexistente ou fora do alcance dá o mesmo `404 event_not_found`. Sem nome de arquivo, conteúdo CSV, hash, identidade do arrematante ou identificador da organização na resposta.

A prévia do arquivo não grava. A confirmação envia os bytes originais para o `POST /result-import` existente e mostra os recibos por linha do servidor. O reenvio mantém o contrato idempotente existente. Arquivo com resultado que depende do retorno à custódia não é enviado enquanto essa operação estiver pausada.

O registro manual em lote usa o `POST /auction-events/:eventId/results` já existente, com `client_action_id` por seleção e `results` em snake_case. A tela prepara até 20 arremates dos lotes carregados e autorizados, sem gravação até a confirmação. O recibo `207` mostra confirmados, repetições e recusas por linha. Uma falha de conexão não dispara reenvio automático; a mesma seleção conserva sua chave, e qualquer alteração da seleção gera chave nova. Resultados que envolvem retorno à custódia continuam fora desse formulário.

Na importação interrompida, HTTP 500 com `data.status=INTERRUPTED` e recibo íntegro conserva na tela os resultados já registrados e as linhas a conferir, com aviso explícito. A tela não reenvia automaticamente. Recibos incompletos, outros estados e recusas de acesso continuam sendo erros; o comportamento HTTP dos demais consumidores não muda.


### Histórico nominal de Serviços no faturamento
A visão por serviço inclui itens pré-virada somente com vínculo nominal único ao catálogo da organização, seleção comprovada, quantidade e valor congelados consistentes e data de pagamento válida anterior à virada. A lista, os totais anteriores à paginação, a série e a exportação usam a mesma leitura. Origem ambígua, incompleta ou promovida sem prova de parcela financeira distinta permanece fora da soma e aparece na contagem de conferência do recorte. Essa contagem também inclui origens sem UUID atribuível, sem imputá-las ao serviço escolhido. Outro UUID comprovado fica fora do recorte escolhido. Não se cria estorno histórico; estornos continuam vindos do livro vivo.

## NFS-e — seleção fiscal de provedor privado

O cadastro versionado do emitente fiscal aceita `providerCode` (`NATIONAL`, `FOCUSNFE`,
`NFEIO`, `PLUGNOTAS`), `providerEnvironment` (`sandbox`, `production`),
`providerEmitterId`, `providerContractVersion`, `providerRoute` (`municipal`, `national`)
e `providerFiscalProfile`. Os nomes com sublinhado também são aceitos na entrada.
Na ausência de seleção, o padrão é `NATIONAL`, contrato `1.02`, em `sandbox`.
As versões privadas reconhecidas são `focus-v2`, `nfeio-v1` e `2.4.2`, respectivamente.
A NFE.io exige o identificador não secreto da empresa no provedor.

A configuração nasce `DRAFT`. Trocar provedor, ambiente ou perfil fiscal exige uma nova
versão; documentos anteriores conservam a versão e o provedor da reserva. O perfil
aceita somente códigos fiscais e inscrição municipal, incluindo os códigos de ISS e
IBS/CBS aprovados pelo contador. Credenciais continuam sendo referências ao cofre e
não aparecem no DTO. O controle de acesso é o já existente de configuração fiscal;
nenhuma permissão ou concessão nova é criada.

O canal privado nasce desligado. Canal desligado, versão incompleta ou falta de evidência
de credencial disponível recusam antes da reserva de número. Um timeout não autoriza
reenviar: o worker consulta a referência original. Aceite assíncrono de cancelamento
mantém a nota em `CANCELLING`; somente a consulta posterior confirma `CANCELLED`.
O aviso de retorno autenticado provoca consulta ao provedor e não aplica o estado
informado no corpo. Valores são obtidos do snapshot fiscal em centavos e convertidos
apenas na borda da API do fornecedor.

Respostas 429 do provedor conservam a mesma reserva e respeitam o prazo de `Retry-After`.
Se o limite veio do envio, o documento aguarda na fila; se veio de consulta após envio
ambíguo, continua indeterminado até a consulta seguinte, sem autorizar reenvio.
O código nacional de tributação acompanha a classificação congelada do serviço e
não é substituído por um padrão do emitente.

## Campo UOP do processo de custódia (31/12)

O campo UOP usa o cadastro Órgãos e unidades. O contrato mantém os nomes: `uop_id` na abertura e nos filtros, `uopId` e
`uopName` na resposta. O processo novo aponta para a unidade; o processo antigo continua com a UOP do cadastro de Filiais.

- `GET /impound-processes/branch-options?yard_id=` (`impound:read`): `uops` traz `id` e `name` das unidades operacionais
  ativas ligadas ao pátio, mais as que não têm pátio nenhum. `defaultUopId` só vem quando há uma única unidade ligada ao
  pátio. `formerUops` traz as UOPs de filial do pátio e serve apenas ao filtro da lista.
- `POST /impound-processes`: `uop_id` de outra organização responde 404; de outro pátio, 400 `uop_yard_mismatch`; de outro
  tipo, 400 `invalid_unit_kind`; inativa, 422 `uop_inactive`. O id de uma UOP de filial ainda é aceito, com a regra antiga.
- Relatório de entradas e saídas: a unidade como filtro só estreita o alcance da pessoa. A UOP de filial sem concessão
  continua respondendo 403 `scope_forbidden`.

## Guia de débitos do processo: isenção registrada na entrada (01/01/2027)

A guia de débitos do processo ganha o campo opcional `exemption: { reason, authorName, registeredAt }`. Ele só aparece
quando a entrada foi registrada como isenta, e é lido do recibo da entrada, que não muda. O processo isento sem cobrança
em aberto é liberado com valor zero. Com cobrança em aberto, a saída continua recusada. Nenhuma rota, permissão ou
tabela nova.

## App de campo: navegação, pátio e frota (01/01/2027)

- `GET /mobile/bootstrap` ganha dois campos aditivos:
  - `navigation: { mode, map_style_url }`. `mode` é `off`, `open` ou `aws` e nasce `off`. Vale por grupo econômico.
  - `access.yard: { enabled, reason, yards }`. Só o pátio que a pessoa alcança aparece em `yards`.
- `POST /mobile/work-orders/:workOrderId/navigation-route` (`mobile:tow:access` e `work_orders:update`, OS atribuída à pessoa). Corpo: `leg`,
  `position` e `reason`. Resposta: `route_id`, `distance_meters`, `duration_seconds`, `geometry`, `steps` e `attribution`.
  Erros: 400 `invalid_navigation_request`, 404 para OS fora do alcance, 409 `navigation_disabled`, 429
  `navigation_limit_reached` (teto do dia, definitivo até a virada), 503 `navigation_retry_later` (pedido antes do intervalo
  mínimo, temporário) e 503 `navigation_unavailable` (fornecedor ou contador fora do ar). Sem reserva no contador, o
  fornecedor não é chamado. Posição e endereço não vão para log nem auditoria.
- O modo `aws` depende de `MOBILE_NAVIGATION_AWS_ENABLED` e `MOBILE_NAVIGATION_AWS_SERVER_KEY`, próprias da navegação do app,
  e a organização precisa estar em `MOBILE_NAVIGATION_AWS_TENANT_IDS`. Fora da lista, mesmo com o grupo ligado: `off`, sem
  endereço de mapa, e 409 `navigation_disabled` na rota.
  Ele não liga `POST /operations/map/routes` nem `GET /work-orders/:id/route`, que seguem em `AWS_LOCATION_ROUTES_ENABLED`.
- `GET /platform/mobile-navigation` e `PUT /platform/mobile-navigation/:groupId` (Admin Plataforma com
  `platform:modules:manage`). Erros: 400 `invalid_group_id` e `invalid_navigation_setting`, 404 `economic_group_not_found`,
  409 `navigation_version_conflict` e `navigation_not_configured`.
- `GET /mobile/yard-fleet?yard_id=` (`yard_id` opcional; só consulta). Resposta: `positions_available`, `positions_reason`
  (`module_off`, `ok` ou `tracking_off`), `yards`, `vehicles`, `generated_at` e `truncated` (acima de 500 viaturas). Cada
  viatura traz `id`, `plate`, `model`, `type`, `base_yard_id`, `status` (`in_operation`, `available` ou `unavailable`) e
  `position` (`latitude`, `longitude`, `recorded_at`, `stale`) ou `null`. Erros: 400 `invalid_yard_id`, 403 e 404
  `yard_not_found`.

## Carros no mapa sem a Frota (01/01/2027)

O rastreamento nasce desligado: sem `ERP_VEHICLE_TRACKING_ENABLED=true` e sem o serviço contratado, nada é gravado nem lido.
Os caminhos abaixo ficam sob `/api/v1`. O carro só aparece para quem alcança o pátio dele.

- `GET /operations/vehicle-positions` (`field_location:read`): último ponto de cada carro. Desligado, responde
  `{ enabled: false, items: [] }`.
- `GET /operations/vehicle-assignments` (`work_orders:create`, `work_orders:assign` ou `field_dispatch:create`). `PUT` e `DELETE
  /operations/vehicle-assignments/:vehicleId` e `GET /operations/vehicle-assignments/:vehicleId/history`
  (`field_dispatch:create`): técnico responsável pelo carro e o histórico.
- `PATCH /operations/dispatches/:dispatchId/vehicle` (`field_dispatch:create`): troca o carro do chamado; `towVehicleId` é
  obrigatório e aceita `null`. O despacho passa a trazer `towVehicle` e `fixedVehicleSkipped`.
- `GET /telemetry/vehicle-options` e `GET /telemetry/vehicle-track?vehicleId=&from=&to=` (`telemetry:read` e a tela
  Rastreamento): trajeto do carro.
- Motivos de erro: `vehicle_choice_required`, `vehicle_managed_by_dispatch`, `vehicle_assignment_conflict`,
  `vehicle_already_fixed`, `technician_not_found`, `vehicle_not_found`, `tow_vehicle_unavailable`, `tow_vehicle_required`,
  `dispatch_vehicle_unavailable` e `tracking_not_contracted`.
- Parâmetro novo: `field_operations.work_hours`. Evento novo: `field_dispatch.vehicle_changed`.


### Volta do leilão ao pátio: leitura e repetição

Na lista do evento (`POST /auction-events/:eventId/results`) e no arquivo, `NO_PAYMENT` e `DESERTED`
identificam a rodada (`round_number`) ou a leitura confirmada (`custody_seq`). A ausência
simultânea dos dois recusa a volta com `409 auction_reading_stale` e orienta atualizar a tela.
Na resposta `207` do evento, a recusa aparece na linha, com esse mesmo código e mensagem.
A sequência fornecida é preservada; a conferência ocorre também sob a trava da gravação.
Rodada ou leitura vencida não cria resultado nem altera a custódia. Rodada explícita continua
sendo aceita pelo arquivo; o servidor nunca escolhe uma nova rodada para um pedido sem leitura.
A repetição exata de um resultado aplicado devolve o resultado anterior, inclusive depois
de uma revenda, sem reabrir diárias nem desfazer a venda nova. A chave `client_action_id`
do item (ou do pedido do evento) integra a identificação da tentativa; a chave sozinha não
substitui rodada ou sequência. A lista de lotes expõe `process.custody_seq` para a tela enviá-la.
Na falta de pagamento, o lote antigo é encerrado como na volta sem lance; lote e resultados
permanecem no histórico. Um novo edital não pode nascer em rodada que já tem resultado.

O `GET /impound-processes/:id/auction` inclui `custodySeq`, `nextRoundNumber`
e `nextEdictRoundNumber`. `nextRoundNumber` é um acima do maior resultado gravado;
`nextEdictRoundNumber` também considera os editais existentes. As telas usam esses
campos como sugestão e enviam a leitura confirmada; a gravação relê o estado sob trava.
A volta por falta de pagamento transiciona `AUCTIONED` para `ACTIVE_CUSTODY`.

Nas portas do processo (`/auction/default` e `/auction/deserted`), `custody_seq`
continua obrigatório; uma rodada sozinha recebe `422 custody_seq_required`.
O arquivo recusado porque o veículo já retornou informa, por linha,
`auction_already_returned`, com orientação em português para atualizar a tela.
A repetição exata de um resultado aplicado mantém o recibo anterior.
