# API

> SUPERADO por `D-COBRANCA-ASSINATURA-FRANQUIA` (2026-10-30): preço passa a ser assinatura e franquia; o texto histórico de markup cloud abaixo fica preservado apenas para rastreabilidade.

O backend atual usa o prefixo `/api/v1`. Os contratos abaixo documentam o boundary inicial do Console da Plataforma.

## Politica de KPIs duplos

KPIs de projeto vivem em `Kpis/`; KPIs especificos do Flutter vivem em
`mobile/flutter_app/Kpis/`. Quando uma entrega mexe em Flutter/mobile, atualizar
`mobile/flutter_app/Kpis/*` e refletir os percentuais mobile em `Kpis/*`.
Quando mexe fora do mobile, atualizar `Kpis/*`. Quando mexe nos dois, atualizar
ambos. Se existir `index.html`, atualizar tambem o HTML.

Pos-B-106, a raiz deve refletir os valores mobile: B-106 Adapter GPS nativo real + permissoes Android/iOS, Field Location, Flutter 633/633, Backend 15/15, contratos focados 47/47, MVP demo 90%, MVP vendavel 68% e 36 blocos.

## Mobile backend contract readiness

O contrato consolidado para o MVP mobile esta em `docs/mobile-backend-contract-readiness.md`.

`GET /api/v1/mobile/bootstrap` esta implementado como bootstrap expandido para o app Flutter: retorna o contrato minimo anterior e adiciona versao do contrato, versao minima/recomendada do app mobile, metadados de cache/TTL, `feature_flags`, `mobile_policy` e `catalogs` versionados. O endpoint ignora `tenantId` vindo de query/body e usa apenas o tenant do ator autenticado.

Blocos principais da resposta:

```json
{
  "data": {
    "contract": {
      "name": "mobile_bootstrap",
      "version": "2026-06-14.b098a",
      "schemaVersion": 2,
      "status": "expanded",
      "generatedAt": "2026-06-14T12:00:00.000Z"
    },
    "mobile_app": {
      "platform": "flutter",
      "min_supported_version": "0.1.0",
      "recommended_version": "0.1.0",
      "bootstrap_contract_version": "2026-06-14.b098a"
    },
    "cache": {
      "ttl_seconds": 300,
      "stale_while_revalidate_seconds": 900,
      "generated_at": "2026-06-14T12:00:00.000Z",
      "expires_at": "2026-06-14T12:05:00.000Z",
      "cache_key": "mobile-bootstrap:2026-06-14.b098a:tenant:tenant-id:user:user-id",
      "vary_by": ["tenant", "user", "roles", "permissions", "modules"]
    },
    "feature_flags": {
      "expense_sync": { "enabled": true, "status": "implemented" },
      "work_order_sync": { "enabled": true, "status": "implemented" }
    },
    "mobile_policy": {
      "auth": { "bearer_required": true, "tenant_source": "authenticated_actor" },
      "sync": { "actions_enabled": true, "implemented_domains": ["expenses", "work_orders"] }
    },
    "catalogs": {
      "version": "mobile-catalogs:v1",
      "modules": { "status": "implemented", "items": [] },
      "permissions": { "status": "implemented", "items": [] },
      "expense_categories": { "status": "implemented", "items": [] },
      "endpoints": { "status": "partial", "items": [] }
    }
  }
}
```

Valores de `status` em blocos versionados:

- `implemented`: contrato disponivel para consumo controlado;
- `planned`: contrato documentado, mas nao implementado nesta fase;
- `unavailable`: indisponivel para o ator atual por modulo/permissao/contexto;
- `partial`: familia de contratos com parte implementada e parte planejada.

`POST /api/v1/mobile/sync/work-order-actions` esta implementado no B-098B para sincronizacao controlada de acoes de OS vindas do Flutter. O endpoint usa o tenant do ator autenticado, ignora qualquer `tenant_id` enviado no body/payload, exige `client_action_id` por acao e separa resultados em `accepted`, `rejected`, `conflicts` e `already_applied`.
`POST /api/v1/mobile/sync/expense-actions` esta implementado no B-O6R-03b para despesas de verdade do app de campo: o `field_technician` tem `expense_sync:write`; `item.create` envia `report_id` (UUID de servidor), `category_key`, `spent_at` e `amount`, e o replay vai em lote de 1 acao por requisicao. 503 `sync_busy` nao consome tentativa. O comprovante sobe fora do lote, pela rota multipart `POST /api/v1/expense-reports/:reportId/items/:itemId/receipt` (B-RDV-COMPROVANTE): permissao `expense_receipt:attach`, idempotente por tenant + ator + `client_action_id`, 404 nunca revela relatorio alheio, e o blob local do app morre SO quando o servidor confirma (`uploaded`); o arquivo vive no storage da D-014 (`local|s3`; em producao so `s3` com o endpoint explicito da AWS, senao 503 `receipt_storage_unavailable`).

Request:

```json
{
  "client_batch_id": "batch-local-1",
  "actions": [
    {
      "client_action_id": "action-local-1",
      "type": "work_order.status_change",
      "local_created_at": "2026-06-14T12:00:00.000Z",
      "payload": {
        "work_order_id": "server-work-order-id",
        "status": "assigned",
        "message": "Aceito no app mobile."
      }
    }
  ]
}
```

Tipos implementados:

- `work_order.status_change`: altera status usando as transicoes reais de OS; exige `work_orders:status`.
- `work_order.assign`: atribui OS a operador/usuario; exige `work_orders:assign`.

Resposta:

```json
{
  "data": {
    "contract": {
      "name": "mobile_work_order_actions_sync",
      "version": "2026-06-14.b098b",
      "status": "implemented"
    },
    "client_batch_id": "batch-local-1",
    "tenant_id": "tenant-do-ator",
    "server_time": "2026-06-14T12:00:01.000Z",
    "summary": {
      "received": 1,
      "accepted": 1,
      "rejected": 0,
      "conflicts": 0,
      "already_applied": 0
    },
    "accepted": [
      {
        "client_action_id": "action-local-1",
        "type": "work_order.status_change",
        "status": "accepted",
        "work_order_id": "server-work-order-id",
        "server_state": {}
      }
    ],
    "rejected": [],
    "conflicts": [],
    "already_applied": []
  }
}
```

Idempotencia:

- chave logica: `tenant_id` resolvido do ator + `user_id` do ator + `client_action_id`;
- reenvio com o mesmo fingerprint de acao retorna em `already_applied`;
- reenvio com o mesmo `client_action_id` e payload diferente retorna conflito `idempotency_payload_mismatch`;
- `tenant_id` em body/payload nao entra no fingerprint e nao e fonte de decisao.

Conflitos:

- transicao de status invalida retorna item em `conflicts` com `conflict_type=invalid_status_transition`;
- conflito de idempotencia retorna `conflict_type=idempotency_payload_mismatch`;
- cada conflito inclui `client_action_id`, `work_order_id` quando existir, dados locais sanitizados e `next_action`.

`GET /api/v1/mobile/inventory/availability` saiu no B-O6R-04b (responde 404). Ele respondia uma disponibilidade fabricada, com itens semeados em memoria que sumiam no reinicio, e nenhum cliente o usava. O estoque real do ator no app e `GET /api/v1/mobile/technician/stock` (B-SAN3-15a), com a custodia escolhida pelo servidor e a permissao `inventory.read`.

`POST /api/v1/mobile/sync/inventory-actions` e, desde o B-O6R-04b, o envio do material da OS (contrato `2026-11.b-o6r-04b`, `implemented`). O lote `{ client_batch_id, actions[] }` exige `work_orders:update` (quem so tem `inventory.manage` recebe 403 `permission_required` no lote) e por acao `client_action_id`, `type`, `local_created_at` e `payload`.

Tipos aceitos: `work_order_material.add` e `work_order_material.remove` (B-MATERIAL-REENVIO), por acao, com escopo por objeto da OS, baixa duravel por origem na custodia de quem lanca e estorno na remocao (detalhes em `docs/mobile-sync-contracts.md`).

Os tipos antigos `inventory.reserve`, `inventory.consume` e `inventory.shortage_report` sairam com o estoque em memoria, e `inventory_entry.create`/`inventory_exit.create` nunca tiveram tipo no servidor: todos saem em `rejected` com `unsupported_action_type`, sem ler a carga e sem efeito.

`POST /api/v1/mobile/sync/evidence-actions` esta implementado no B-098E como contrato parcial para registrar manifestos de evidencias de OS e evidencias genericas de campo. O endpoint nao recebe binario/base64 nem caminho local: registra apenas metadados controlados para posterior upload e persistencia duravel.

Tipos aceitos:

- `evidence.work_order_photo`, `evidence.work_order_signature` e `evidence.work_order_observation`, com `work_order_id` obrigatorio e permissao `work_orders:update`;
- `evidence.field_photo`, `evidence.field_signature` e `evidence.field_observation`, com permissao `field_location:send`;
- foto/assinatura exigem `file_name`, `content_type`, `size_bytes` e `sha256`; assinatura tambem exige `signer_name`;
- observacao exige `note` ou `caption`; `gps` e opcional e validado quando enviado.

O request usa `{ client_batch_id, actions[] }`; cada acao exige `client_evidence_id`, `type`, `local_created_at` e `payload`. O tenant e sempre o tenant do ator autenticado. `tenant_id`/`tenantId` do body ou payload e ignorado e nao participa do fingerprint.

A resposta segue o envelope mobile com `summary`, `accepted`, `rejected`, `conflicts` e `already_applied`. A idempotencia usa tenant resolvido + usuario do ator + `client_evidence_id`; replay identico retorna `already_applied` e payload divergente retorna `idempotency_payload_mismatch`.

`POST /api/v1/mobile/evidence-uploads` esta implementado no B-108 como contrato parcial endurecido para upload binario multipart apos o manifesto de evidencia existir. O endpoint exige ator autenticado com `work_orders:update` ou `field_location:send`, resolve tenant sempre pelo ator autenticado e ignora `tenant_id` enviado no form.

Request multipart:

- campos obrigatorios: `evidence_id`, `client_evidence_id`, `sha256`, `size_bytes`;
- campos opcionais: `work_order_id`, `content_type`;
- arquivo obrigatorio: campo `file`;
- tipos aceitos: `image/jpeg` e `image/png`;
- limite: 10 MB.

O backend valida que `evidence_id` pertence ao tenant autenticado no formato emitido por `POST /api/v1/mobile/sync/evidence-actions` (`evidence:{tenant_id}:{client_evidence_id}`), calcula SHA-256 do arquivo recebido, compara com `sha256`, executa scanner testavel e grava pelo provedor da D-014, o mesmo dos anexos de OS (S3 em producao; B-EVIDENCIA-DURAVEL), na chave `<prefixo>/<org do ator>/mobile-evidence-wo-<OS do recibo>/<uuid>-u-<usuario>--<evidencia>.<ext>` (ou `mobile-evidence-field`), com nome gerado pelo servidor; so responde `stored` depois de o provedor confirmar. Com `NODE_ENV=production` sem armazenamento duravel, ou com falha do provedor, responde `503 evidence_storage_unavailable` (mensagem fixa) e o app mantem a foto. A resposta nao retorna/loga caminho fisico, bucket, storage key, URL publica, `local_path`, `path` ou binario/base64. A resposta usa envelope `{ data }`:

```json
{
  "data": {
    "contract": {
      "name": "mobile_evidence_file_upload",
      "version": "2026-06-18.b108",
      "status": "partial"
    },
    "evidence_id": "evidence:tenant-a:woevid-local-1",
    "file_id": "evfile_0123456789abcdef0123456789abcdef",
    "status": "stored",
    "size_bytes": 245000,
    "mime_type": "image/jpeg",
    "content_type": "image/jpeg",
    "checksum_sha256": "hash-real-sha256",
    "sha256": "hash-real-sha256",
    "uploaded_at": "2026-06-17T12:00:00.000Z"
  }
}
```

B-108 adiciona o storage da evidencia (desde o B-EVIDENCIA-DURAVEL, o provedor da D-014; o provedor local protegido do B-108, que gravava no diretorio temporario do servidor, saiu do codigo), `EvidenceScanner` com registro unico e fake em testes, auditoria segura em memoria para `evidence.upload.accepted`, `evidence.upload.rejected`, `evidence.upload.scan_failed`, `evidence.upload.storage_failed` (B-EVIDENCIA-DURAVEL) e `evidence.upload.stored`. Falha de scanner retorna erro seguro `evidence_scan_failed`; arquivo rejeitado retorna `evidence_rejected`. Lacunas remanescentes: presigned URL/objeto externo, persistencia duravel DB/Redis do receipt, antivirus real, retencao definitiva e download protegido final. **B-O6R-07b (Omega6R-SEC-004) atualiza esta linha:** o default do scanner deixou de ser Noop-em-todo-lugar e passa a ser derivado do `NODE_ENV` pelo registro unico (`src/modules/evidence/evidence-scanner.factory.ts`) — `production` (staging incluso) resolve `unavailable` (todo upload responde 503, nada e gravado) e dev/test resolve `noop`; `EVIDENCE_SCANNER=noop` com `NODE_ENV=production` e RECUSADO no boot. Alem disso, o tipo do arquivo passa a sair dos BYTES (sniff de assinatura in-house) tanto no upload quanto no download, e o egresso serve `attachment` + `nosniff`. O antivirus real segue como lacuna, agora com dono nomeado: `P-O6R-B07B-SCANNER-AV-REAL`. **B-EVIDENCIA-INDICE atualiza esta linha:** o manifesto de evidencia deixou de viver so na memoria do processo e passa a ser gravado na tabela `mobile_evidences` (RLS `ENABLE`+`FORCE` por organizacao; migracao `20261127000000_add_mobile_evidences`), entao sobrevive a reinicio e a publicacao, e a evidencia passa a ser LEGIVEL POR OS. O repositorio e resolvido por `CORE_SAAS_PERSISTENCE`: `prisma` (producao) grava no banco com RLS forcado; sem isso, em memoria (`mobile-evidence-sync.ts:115-124`). Duas rotas novas, SEM permissao nova — as duas usam `work_orders:read`, a mesma que ja governa a lista e o download de anexo de OS, e o catalogo de permissoes nao muda: `GET /api/v1/work-orders/:workOrderId/evidences` (lista em allowlist positiva, corpo `{ data: { items: [...] } }`, sem paginacao) e `GET /api/v1/work-orders/:workOrderId/evidences/:evidenceId/download` (binario por stream no servidor via `sendVerifiedFile`, SEM URL assinada, tipo re-derivado dos BYTES, sempre `attachment` + `nosniff`). Escopo por objeto pela porta `getForRead`, a mesma das leituras do B-WO-LEITURA (marcadores `B-WO-LEITURA:evidencia-lista` e `B-WO-LEITURA:evidencia-download`): o tecnico de campo so le a evidencia da OS dele, e a OS alheia, a de outra organizacao e a inexistente respondem o MESMO `404 WORK_ORDER_NOT_FOUND / work_order_not_found` (nunca 403, nunca corpo diferente); quem perdeu a OS perde a leitura. Codigos do download: `404 evidence_not_found` (evidencia inexistente, de outra OS ou de outra organizacao), `404 evidence_file_not_found` (observacao, que nao tem arquivo, OU chave fora da organizacao da linha — resposta identica nos dois casos, para nao revelar que o objeto existe em outro lugar), `409 WORK_ORDER_EVIDENCE_NOT_READY / evidence_file_not_ready` (`awaiting_file`) e `503 evidence_storage_unavailable` (mensagem fixa). A chave guardada e conferida contra a organizacao DA LINHA antes de qualquer leitura (`assertStorageKeyWithinTenant`). O campo `position` so aparece para quem tem `field_location:read` e some, sem erro, para os demais. O DTO nunca expoe `storage_key`, `storage_provider`, `checksum_sha256`, `file_id`, `fingerprint_sha256`, `tenant_id`, o `evidence_id`, o `client_evidence_id`, o `metadata` cru, o nome de arquivo declarado pelo aparelho, bucket, caminho fisico ou URL (a regra de payload/auditoria do contrato, allowlist positiva); o nome do autor e resolvido no servidor (a UI mostra o nome, nunca o UUID). **Reasons novos na escrita.** No sync, por acao dentro do lote 200 `partial`: `400 metadata_too_large` (metadado acima de **16384 bytes**, o mesmo numero no servico e no `CHECK` `mobile_evidences_metadata_chk`), `400 metadata_not_storable` (o banco recusou o metadado por outro motivo de dado — por exemplo o caractere nulo U+0000, que o JSONB nao guarda), `400 invalid_client_evidence_id` (codigo com mais de **255** caracteres), `403 user_required` (o ator nao tem linha em `users` naquela organizacao) e, na requisicao inteira, `503 SERVICE_UNAVAILABLE / evidence_index_unavailable`. A lista de chaves de metadado recusadas com `400 unsafe_payload` cresceu (token, access/refresh token, authorization, bearer, password, secret, bucket, storage key, file url, absolute/local path, path, base64, file data — sem diferenciar maiusculas, em qualquer nivel) e e a MESMA expressao do `CHECK` do banco `mobile_evidences_metadata_keys_chk`, que e a garantia que vale para qualquer escritor de amanha; `tenant_id`/`tenantId` (agora tambem `tenant-id`/`tenantid`, sem diferenciar maiusculas) continuam sendo retirados em silencio e nao participam do fingerprint. Erro de DADO do banco nunca e 503 e nunca e `accepted`: o repositorio classifica pelo SQLSTATE e pelo nome da restricao, nunca pelo texto da mensagem. No upload: `409 MOBILE_EVIDENCE_CONFLICT / evidence_file_already_stored` (linha ja `stored` com SHA-256 diferente), `409 MOBILE_EVIDENCE_CONFLICT / evidence_file_not_expected` (observacao, que nao espera arquivo) e **201 `stored` com os dados da LINHA** no reenvio do arquivo ja guardado com o mesmo SHA-256 (zero objeto novo); o ramo do reenvio entra DEPOIS do portao e do antivirus e ANTES do `provider.save`, entao o antivirus roda em todo envio, inclusive no reenvio. A trilha em memoria ganha 3 eventos (`evidence.upload.index_failed`, `evidence.upload.replayed`, `evidence.upload.orphan_object`), nenhum com chave, bucket ou caminho. **Das lacunas remanescentes citadas acima, este bloco fecha a persistencia duravel em banco do indice da evidencia (metadado e vinculo do arquivo saem da memoria do processo) e o download protegido final (a rota de download por OS, com escopo por objeto e allowlist); continuam fora** presigned URL/objeto externo, antivirus real (`P-O6R-B07B-SCANNER-AV-REAL`) e retencao definitiva. O B-098E permanece responsavel pelo contrato do manifesto (tipos aceitos, idempotencia e validacao de metadados); a persistencia duravel dele agora e o B-EVIDENCIA-INDICE. A evidencia de escopo `field` (sem OS) e guardada e ainda nao tem rota de leitura (`P-EVIDENCIA-CAMPO-SEM-LEITOR`); nenhuma tela mostra a evidencia (`P-EVIDENCIA-SEM-TELA`). Detalhes: `API_CONTRACTS.md`, secao 3.5.3, e `docs/mobile-sync-contracts.md`.

## Autenticacao de rotas protegidas

Rotas protegidas devem usar `Authorization: Bearer <access_token>` como caminho principal de contexto autenticado. Um Bearer token valido alimenta `userId`, `tenantId`, roles e permissoes efetivas via RBAC do backend.

Headers legados (`x-tenant-id`, `x-user-id`, `x-actor-user-id`, `x-role`, `x-roles`, `x-permissions`) continuam aceitos apenas em desenvolvimento/teste para transicao. Em `NODE_ENV=production`, rotas sensiveis de plataforma, Core SaaS e Checklists rejeitam esse fallback. Bearer token invalido, malformado ou expirado retorna `401 INVALID_TOKEN` antes de qualquer fallback.

## Navegacao backend

```http
GET /api/v1/navigation/menu
```

Objetivo: retornar o menu oficial do ERP filtrado pelo backend para o usuario autenticado.

Query params opcionais:

- `scope=platform`
- `scope=tenant`
- `scope=operations`
- `scope=logistics`
- `scope=finance`

Resposta:

```json
{
  "data": [
    {
      "id": "tenant.dashboard",
      "label": "Dashboard",
      "description": "Indicadores operacionais do tenant ativo.",
      "path": "/dashboard",
      "icon": "LayoutDashboard",
      "group": "tenant",
      "order": 100,
      "status": "partial",
      "requiredPermissions": ["dashboard:read"],
      "tenantOnly": true
    }
  ],
  "metadata": {
    "generatedAt": "2026-06-09T12:00:00.000Z",
    "scope": "tenant",
    "groups": ["tenant"]
  }
}
```

Regras:

- exige autenticacao;
- nao retorna itens Platform para tenant comum;
- nao retorna itens sem permissao;
- considera modulos habilitados do tenant quando o item declara `requiredModules`;
- remove metadata sensivel;
- o menu e UX e nao substitui RBAC real dos endpoints.

## Login

```http
POST /api/v1/auth/login
```

Body:

```json
{
  "tenantId": "uuid-do-tenant",
  "email": "admin.demo@example.com",
  "password": "ChangeMe123!"
}
```

Resposta de sucesso:

```json
{
  "data": {
    "authenticated": true,
    "access_token": "jwt-assinado",
    "accessToken": "jwt-assinado",
    "token_type": "Bearer",
    "tokenType": "Bearer",
    "expires_in": 3600,
    "expiresIn": 3600,
    "refresh_token": "refresh-jwt-assinado",
    "refreshToken": "refresh-jwt-assinado",
    "refresh_expires_at": "2026-06-14T00:00:00.000Z",
    "refreshExpiresAt": "2026-06-14T00:00:00.000Z",
    "session_id": "uuid-da-sessao",
    "sessionId": "uuid-da-sessao",
    "user": {
      "id": "uuid-do-usuario",
      "tenant_id": "uuid-do-tenant",
      "email": "admin.demo@example.com",
      "name": "Admin Demo",
      "status": "active"
    },
    "tenant": {
      "id": "uuid-do-tenant",
      "name": "Tenant Demo"
    },
    "roles": [
      {
        "id": "uuid-da-role",
        "key": "tenant_admin",
        "name": "Tenant Admin"
      }
    ]
  }
}
```

O frontend em modo real usa esse endpoint e envia `Authorization: Bearer` automaticamente nas chamadas seguintes. Headers legados ficam restritos a `VITE_USE_MOCKS=true`.

O refresh token e retornado ao cliente, mas no banco fica persistido apenas como hash em `auth_sessions.refresh_token_hash`. A resposta nunca inclui senha, `password_hash` ou segredo JWT.

## Refresh de sessao

```http
POST /api/v1/auth/refresh
```

Body:

```json
{
  "refreshToken": "refresh-jwt-assinado"
}
```

Resposta de sucesso:

```json
{
  "data": {
    "access_token": "novo-jwt-assinado",
    "accessToken": "novo-jwt-assinado",
    "token_type": "Bearer",
    "tokenType": "Bearer",
    "expires_in": 3600,
    "expiresIn": 3600,
    "refresh_token": "refresh-jwt-rotacionado",
    "refreshToken": "refresh-jwt-rotacionado",
    "refresh_expires_at": "2026-06-14T00:00:00.000Z",
    "refreshExpiresAt": "2026-06-14T00:00:00.000Z",
    "session_id": "uuid-da-sessao",
    "sessionId": "uuid-da-sessao"
  }
}
```

Regras:

- `refreshToken` ausente retorna `400 BAD_REQUEST`;
- refresh invalido, expirado, revogado ou reutilizado apos rotacao retorna `401 INVALID_REFRESH_TOKEN`;
- cada refresh bem-sucedido rotaciona o refresh token e substitui somente o hash persistido;
- o access token novo continua sendo usado via `Authorization: Bearer`.

## Logout

```http
POST /api/v1/auth/logout
```

Body:

```json
{
  "refreshToken": "refresh-jwt-assinado"
}
```

Resposta:

```json
{
  "data": {
    "revoked": true
  }
}
```

O logout e idempotente e revoga a sessao vinculada ao refresh token quando ela existir. Tokens ausentes, invalidos ou ja revogados nao expõem detalhes ao cliente.

## Console da Plataforma

Todas as rotas de plataforma devem exigir permissao `platform:*` correspondente e nao devem ser acessiveis por usuario comum de tenant.

O fallback por headers legados (`x-user-id`, `x-role`, `x-roles`, `x-permissions`) e temporario para desenvolvimento/teste/local. Em `NODE_ENV=production`, as rotas `/api/v1/platform/*` rejeitam esse fallback e devem usar actor autenticado.

### Listar tenants

```http
GET /api/v1/platform/tenants
```

Permissao: `platform:tenants:read`

Resposta:

```json
{
  "data": [
    {
      "id": "pten_demo",
      "name": "Techsolutions Industrial",
      "slug": "techsolutions-industrial",
      "plan": "professional",
      "status": "active",
      "activeUsers": 84,
      "enabledModules": ["dashboard", "users"],
      "createdAt": "2026-01-10T12:00:00.000Z"
    }
  ]
}
```

### Criar tenant

```http
POST /api/v1/platform/tenants
```

Permissao: `platform:tenants:create`

Body:

```json
{
  "name": "Cliente Demo",
  "slug": "cliente-demo",
  "plan": "starter",
  "adminName": "Admin Cliente",
  "adminEmail": "admin.cliente@example.com"
}
```

### Detalhar tenant

```http
GET /api/v1/platform/tenants/:tenantId
```

Permissao: `platform:tenants:read`

### Atualizar tenant

```http
PATCH /api/v1/platform/tenants/:tenantId
```

Permissao: `platform:tenants:update`

### Alterar status do tenant

```http
PATCH /api/v1/platform/tenants/:tenantId/status
```

Permissao: `platform:tenants:suspend`

Body:

```json
{
  "status": "suspended"
}
```

### Listar modulos do tenant

```http
GET /api/v1/platform/tenants/:tenantId/modules
```

Permissao: `platform:tenants:read`

### Atualizar modulos do tenant

```http
PATCH /api/v1/platform/tenants/:tenantId/modules
```

Permissao: `platform:modules:manage`

Body:

```json
{
  "enabledModules": ["dashboard", "users", "inventory"]
}
```

### Criar admin adicional do tenant

```http
POST /api/v1/platform/tenants/:tenantId/admin-user
```

Permissao: `platform:users:create_admin`

Body:

```json
{
  "name": "Admin Cliente",
  "email": "admin.cliente@example.com",
  "accessScope": "ORGANIZATION"
}
```

`accessScope` e obrigatorio: sem a escolha explicita de empresa inteira, a resposta e
`422 access_scope_required` e nenhuma conta e criada. O primeiro administrador nasce com o
alcance gravado no bootstrap da criacao inicial da organizacao (`POST /platform/tenants`).

### Cloud usage metering

```http
GET /api/v1/platform/cloud-usage/summary
GET /api/v1/platform/cloud-usage/tenants/:tenantId/summary
GET /api/v1/platform/cloud-usage/tenants/:tenantId/daily
```

Permissao: `platform:cloud-usage:read`

Filtros aceitos: `periodStart`, `periodEnd` e `metricKey`.

Resposta de resumo:

```json
{
  "data": {
    "tenantId": "uuid-do-tenant",
    "periodStart": "2026-06-08T00:00:00.000Z",
    "periodEnd": "2026-06-08T23:59:59.999Z",
    "metrics": [
      {
        "metricKey": "checklist_run.completed",
        "quantity": 3,
        "unit": "count",
        "sourceType": "checklist_run"
      }
    ],
    "generatedAt": "2026-06-08T12:00:00.000Z"
  }
}
```

Esta API expõe uso interno por tenant. Nao expõe custo monetario, preco, margem, fatura, pagamento, bucket, storage key, path privado, headers ou payloads sensiveis.

### Cloud costs AWS CUR

```http
GET  /api/v1/platform/cloud-costs/imports
GET  /api/v1/platform/cloud-costs/imports/:importId
GET  /api/v1/platform/cloud-costs/line-items
GET  /api/v1/platform/cloud-costs/summary
POST /api/v1/platform/cloud-costs/imports/manual-csv
```

Permissoes:

- leitura: `platform:cloud-costs:read`
- importacao manual: `platform:cloud-costs:import`

Filtros aceitos em `line-items` e `summary`: `periodStart`, `periodEnd`, `serviceCode`, `usageType`, `region`, `tenantTag`, `importId` e `limit`.

`POST /imports/manual-csv` aceita JSON com `csv`, `sourceUri` opcional e `metadata` segura. O limite atual e 1 MB para evitar upload pesado sem padrao dedicado. A rota nao exige AWS real e nao aceita credenciais.

Esta API expõe custo AWS bruto importado apenas para Platform Admin. Nao faz rateio por tenant, markup, fatura ou pagamento.

### Cloud cost allocation

```http
GET  /api/v1/platform/cloud-cost-allocations/runs
GET  /api/v1/platform/cloud-cost-allocations/runs/:runId
POST /api/v1/platform/cloud-cost-allocations/runs
GET  /api/v1/platform/cloud-cost-allocations/runs/:runId/tenant-allocations
GET  /api/v1/platform/cloud-cost-allocations/summary
```

Permissoes:

- leitura: `platform:cloud-cost-allocation:read`
- execucao: `platform:cloud-cost-allocation:run`

Filtros aceitos:

- `runs`: `periodStart`, `periodEnd` e `status`;
- `tenant-allocations`: `tenantId`, `serviceCode` e `costCategory`;
- `summary`: `periodStart`, `periodEnd` e `runId`.

Body de `POST /runs`:

```json
{
  "periodStart": "2026-06-01",
  "periodEnd": "2026-06-30",
  "strategy": "direct_tag_then_usage_weighted_v1"
}
```

Resposta resumida:

```json
{
  "data": {
    "periodStart": "2026-06-01T00:00:00.000Z",
    "periodEnd": "2026-06-30T00:00:00.000Z",
    "currency": "USD",
    "totalImportedCost": 1000,
    "totalAllocatedCost": 850,
    "totalUnallocatedCost": 150,
    "tenants": [
      {
        "tenantId": "uuid-do-tenant",
        "tenantName": "Cliente Demo",
        "allocatedCost": 120,
        "allocationRatio": 0.12
      }
    ],
    "services": [
      {
        "serviceCode": "AmazonS3",
        "allocatedCost": 300,
        "unallocatedCost": 20
      }
    ]
  }
}
```

Esta API calcula custo AWS alocado por tenant para Platform Admin. Nao aplica markup, nao gera fatura, nao cobra, nao cria provider externo e nao expõe custo em endpoint tenant.

### Cloud charge markup rules

```http
GET  /api/v1/platform/cloud-charge-rules
POST /api/v1/platform/cloud-charge-rules
GET  /api/v1/platform/cloud-charge-rules/:ruleId
PATCH /api/v1/platform/cloud-charge-rules/:ruleId
GET  /api/v1/platform/cloud-charges/calculation-runs
GET  /api/v1/platform/cloud-charges/calculation-runs/:runId
POST /api/v1/platform/cloud-charges/calculation-runs
GET  /api/v1/platform/cloud-charges/calculation-runs/:runId/tenant-charges
GET  /api/v1/platform/cloud-charges/summary
```

Permissoes:

- regras: `platform:cloud-charge-rules:read` e `platform:cloud-charge-rules:write`
- calculos: `platform:cloud-charges:read` e `platform:cloud-charges:calculate`

`POST /cloud-charge-rules` aceita regras com `markupType` `percentage`, `fixed_multiplier` ou `fixed_amount`; `roundingMode` `none`, `nearest_cent`, `nearest_10_cents`, `nearest_real` ou `ceil_real`.

`POST /cloud-charges/calculation-runs` consome `sourceAllocationRunId` de `cloud_cost_allocation_runs` e cria `tenant_cloud_charges` com status `draft`.

Esta API calcula valor cobrável com markup/margem apenas para Platform Admin. Nao gera fatura, nao integra pagamento, nao emite nota fiscal e nao expõe margem para usuario tenant comum.

### Platform Cloud Billing UI

A tela `/platform/cloud-billing` consome os endpoints de `cloud_usage_metering`, `cloud_cost_import`, `cloud_cost_allocation` e `cloud_charge_markup_rules` em uma rota unica do Console da Plataforma.

Abas implementadas:

- Visao geral;
- Uso;
- Custos AWS;
- Rateio;
- Cobranca;
- Regras;
- Runs.

Acoes frontend:

- atualizar dados consolidados;
- importar CUR manual via `POST /api/v1/platform/cloud-costs/imports/manual-csv`;
- rodar rateio via `POST /api/v1/platform/cloud-cost-allocations/runs`;
- calcular cobranca via `POST /api/v1/platform/cloud-charges/calculation-runs`, sempre com `sourceAllocationRunId`;
- criar e editar regras via `POST/PATCH /api/v1/platform/cloud-charge-rules`.

Esta UI permanece platform-scoped. Custo, preco, valor cobravel, margem e regras comerciais nao sao exibidos em telas tenant.

## Observacoes

- A implementacao inicial pode usar mock/service em memoria enquanto a persistencia de `tenant_modules` nao estiver versionada.
- Contratos devem permanecer versionados e separados do boundary de tenant.
- Operacoes criticas devem gerar auditoria quando a camada persistente estiver pronta.

## tenant_checklist

Modulo implementado: `tenant_checklist`.

Status atual: backend real com migration, models Prisma, modulo `src/modules/checklists`, rotas Express, RBAC, RLS, auditoria, testes de rota e upload local real para anexos de checklist. O mapeamento tela x endpoint tambem esta em `docs/api-screen-endpoints.md`.

Regras obrigatorias para todos os endpoints:

- usar `Authorization: Bearer` como fonte principal de contexto autenticado;
- aceitar headers legados apenas em desenvolvimento/teste;
- obter `tenant_id` do contexto autenticado/middleware, nunca confiar em `tenant_id` vindo do body;
- validar `tenant_id` junto com qualquer `id`, `templateId`, `fieldId` ou `runId`;
- exigir RBAC por acao;
- auditar criacao, edicao, publicacao, desativacao, execucao, resposta, conclusao e cancelamento;
- preservar `template_version` em execucoes para nao quebrar historico.

### Componentes disponiveis

```http
GET /tenant/checklist-components
```

Permissao: `tenant_checklists:read`

Retorna o catalogo de componentes permitidos pela plataforma. O tenant pode escolher e configurar estes componentes, mas nao cria novos tipos em codigo.

Componentes oficiais implementados:

- `vehicle_selector`
- `damage_map`
- `photo_upload`
- `observation`
- `comparison`
- `acknowledgement`
- `before_after`

### Templates

```http
GET    /tenant/checklists
POST   /tenant/checklists
GET    /tenant/checklists/:checklistId
PATCH  /tenant/checklists/:checklistId
DELETE /tenant/checklists/:checklistId
GET    /tenant/checklists/templates
POST   /tenant/checklists/:checklistId/publish
```

Permissoes:

- `GET /tenant/checklists`: `tenant_checklists:read`
- `POST /tenant/checklists`: `tenant_checklists:create`
- `GET /tenant/checklists/:checklistId`: `tenant_checklists:read`
- `PATCH /tenant/checklists/:checklistId`: `tenant_checklists:update`
- `DELETE /tenant/checklists/:checklistId`: `tenant_checklists:update`
- `GET /tenant/checklists/templates`: `tenant_checklists:read`
- `POST /tenant/checklists/:checklistId/publish`: `tenant_checklists:publish`

Status de template: `draft`, `published`, `archived`, `inactive`.

Estados oficiais de checklist no handoff Figma: checklist rascunho, checklist publicado e checklist inativo.

### Runtime operacional compartilhado web/mobile

Os endpoints abaixo nasceram com prefixo `/mobile`, mas nesta fase tambem sao consumidos pelo runtime web operacional em `/operations/checklists`. Eles devem ser tratados como runtime schema-driven compartilhado. O prefixo pode ser renomeado futuramente sem quebra, mantendo compatibilidade ou alias.

```http
GET    /mobile/checklists/available
GET    /mobile/checklists/:checklistId/render
POST   /mobile/checklist-runs
PATCH  /mobile/checklist-runs/:runId
POST   /mobile/checklist-runs/:runId/attachments
GET    /mobile/checklist-runs/:runId/attachments/:attachmentId/download
POST   /mobile/checklist-runs/:runId/markers
POST   /mobile/checklist-runs/:runId/complete
GET    /mobile/checklist-runs/:runId/comparison
POST   /mobile/checklist-runs/:runId/divergence
POST   /mobile/checklist-runs/:runId/acknowledgement
```

Permissoes:

- `GET /mobile/checklists/available`: `checklist_runs:read` ou `checklist_runs:create`
- `GET /mobile/checklists/:checklistId/render`: `checklist_runs:read` ou `checklist_runs:create`
- `POST /mobile/checklist-runs`: `checklist_runs:create`
- `PATCH /mobile/checklist-runs/:runId`: `checklist_runs:update`
- `POST /mobile/checklist-runs/:runId/attachments`: `checklist_runs:update`
- `GET /mobile/checklist-runs/:runId/attachments/:attachmentId/download`: `checklist_runs:read`
- `POST /mobile/checklist-runs/:runId/markers`: `checklist_runs:update`
- `POST /mobile/checklist-runs/:runId/complete`: `checklist_runs:complete`
- `GET /mobile/checklist-runs/:runId/comparison`: `checklist_runs:read`
- `POST /mobile/checklist-runs/:runId/divergence`: `checklist_runs:update`
- `POST /mobile/checklist-runs/:runId/acknowledgement`: `checklist_runs:acknowledge`

Status de execucao: `in_progress`, `completed`, `completed_with_divergence`, `pending_acknowledgement`, `cancelled`.

Estados oficiais de execucao no handoff Figma: execucao em andamento, execucao concluida, execucao com divergencia e execucao pendente de ciencia.

Execucoes devem poder ser associadas a entidades do ERP por `related_entity_type` e `related_entity_id`, como OS, recebimento, entrega, manutencao, auditoria, vistoria, estoque, compras ou vendas.

Runtime web:

- `GET /mobile/checklists/available`: lista checklists publicados para iniciar execucao em `/operations/checklists`.
- `GET /mobile/checklists/:checklistId/render`: carrega schema publicado para `/operations/checklists/:checklistId/run`.
- `POST /mobile/checklist-runs`: cria a execucao ao iniciar o runtime.
- `PATCH /mobile/checklist-runs/:runId`: salva rascunho/respostas.
- `POST /mobile/checklist-runs/:runId/complete`: conclui execucao sem divergencia no MVP web.
- componentes de evidencia reutilizam upload/download de anexos.
- hardening frontend atual: validacao client-side por schema bloqueia conclusao quando obrigatorios basicos estao incompletos, mas o backend continua autoridade final.
- `GET /mobile/checklist-runs/:runId/comparison` alimenta o componente `comparison` quando presente no schema.
- `POST /mobile/checklist-runs/:runId/divergence` e chamado com observacao obrigatoria e evidencia ja anexada.
- `POST /mobile/checklist-runs/:runId/acknowledgement` e chamado apenas quando a execucao esta `pending_acknowledgement`.
- `POST /mobile/checklist-runs/:runId/markers` recebe markers estruturados de `damage_map` com tipo e descricao.

### Anexos de checklist

`POST /mobile/checklist-runs/:runId/attachments` preserva o contrato JSON legado com `fileUrl`, mas tambem aceita upload real via `multipart/form-data`.

Formato multipart:

- campo `file`: arquivo obrigatorio;
- campo `componentId`: componente do template da execucao;
- campo `metadata`: JSON object opcional em string.

Storage configuravel em `.env`:

- `CHECKLIST_STORAGE_PROVIDER=local|s3`
- `CHECKLIST_STORAGE_LOCAL_DIR=storage/checklist-attachments`
- `CHECKLIST_STORAGE_MAX_FILE_SIZE_MB=10`
- `CHECKLIST_STORAGE_ALLOWED_MIME_TYPES=image/jpeg,image/png,image/webp,application/pdf`
- `CHECKLIST_STORAGE_S3_BUCKET`
- `CHECKLIST_STORAGE_S3_REGION`
- `CHECKLIST_STORAGE_S3_ENDPOINT`
- `CHECKLIST_STORAGE_S3_FORCE_PATH_STYLE=true`
- `CHECKLIST_STORAGE_S3_ACCESS_KEY_ID`
- `CHECKLIST_STORAGE_S3_SECRET_ACCESS_KEY`
- `CHECKLIST_STORAGE_S3_PREFIX=checklist-attachments`

As variaveis legadas `CHECKLIST_ATTACHMENT_*` continuam aceitas como aliases locais para preservar compatibilidade de ambiente.

Resposta: cria registro em `checklist_attachments` com nome sanitizado, MIME type, tamanho e `metadata.checksumSha256`. Para uploads gerenciados pelo backend, `fileUrl` publico passa a apontar para a rota protegida de download. `storageProvider`, `storageDriver`, `storageKey`, bucket, path privado e URLs internas (`local://` ou `s3://`) ficam restritos ao backend e nao devem aparecer na resposta da API.

`GET /mobile/checklist-runs/:runId/attachments/:attachmentId/download` retorna o arquivo somente quando `runId`, `attachmentId`, tenant, RBAC e RLS forem validos. Acesso cross-tenant deve retornar 404 seguro ou 403 quando faltar permissao.

O provider `local` continua sendo o padrao de desenvolvimento. O provider `s3` usa storage S3-compatible via SDK AWS v3 e pode apontar para AWS S3, MinIO, Cloudflare R2 ou outro endpoint compativel. Testes de S3 usam client mockado; nenhum bucket real ou segredo real deve ser exigido.

## Notificacoes internas

Modulo implementado: `notifications`.

Endpoints:

```http
GET  /notifications
GET  /notifications/unread-count
POST /notifications/:notificationId/read
POST /notifications/read-all
POST /notifications/:notificationId/archive
```

Permissoes:

- `GET /notifications`: `notifications:read`
- `GET /notifications/unread-count`: `notifications:read`
- `POST /notifications/:notificationId/read`: `notifications:update`
- `POST /notifications/read-all`: `notifications:update`
- `POST /notifications/:notificationId/archive`: `notifications:update`

`GET /notifications` retorna apenas notificacoes do usuario autenticado no tenant atual. Filtros aceitos: `status`, `severity`, `type`, `sourceType` e `limit`.

Eventos iniciais que alimentam notificacoes via Redis/job: `checklist_run.completed`, `checklist_run.divergence_reported` e `checklist_run.acknowledgement_created`. Nao ha e-mail, SMS, WhatsApp, push externo ou chat nesta rodada.

Frontend web:

- rota `/notifications`;
- service/adapter/mock em `frontend/src/modules/notifications`;
- contador de nao lidas no AppShell e na sidebar tenant;
- acoes: listar, marcar como lida, marcar todas como lidas, arquivar e abrir `actionUrl` interna;
- `actionUrl` externa nao deve ser navegada pelo cliente;
- metadata completa, storage keys, tokens e ids internos de destinatario nao devem ser exibidos.

## Field Operator Location

Modulo implementado: `field_operator_location` como fundacao backend para o Mapa Operacional. No B-105, o app Flutter passou a consumir esse contrato com store local e mapa simples. No B-106, o app conecta adapter GPS nativo real via geolocator, permissoes when-in-use e opt-in explicito, mantendo captura manual.

Endpoints:

```http
POST /api/v1/mobile/field-locations
GET  /api/v1/field-locations/latest
GET  /api/v1/field-locations/history
```

Permissoes:

- `POST /api/v1/mobile/field-locations`: `field_location:send`
- `GET /api/v1/field-locations/latest`: `field_location:read`
- `GET /api/v1/field-locations/history`: `field_location:history`

`POST /api/v1/mobile/field-locations` registra a localizacao do proprio actor autenticado. O backend ignora qualquer tentativa de definir `tenant_id` ou `operator_user_id` pelo body.

Body:

```json
{
  "latitude": -23.55052,
  "longitude": -46.633308,
  "accuracyMeters": 8.5,
  "headingDegrees": 120,
  "speedMetersPerSecond": 4.2,
  "batteryLevel": 76,
  "recordedAt": "2026-06-09T12:00:00.000Z",
  "metadata": {
    "event": "manual_ping",
    "work_order_id": "server-work-order-id",
    "work_order_local_id": "wo-local-1"
  }
}
```

`GET /api/v1/field-locations/latest` aceita `since` e `limit` e retorna a ultima posicao conhecida por operador no tenant atual.

`GET /api/v1/field-locations/history` aceita `operatorUserId`, `from`, `to` e `limit` e retorna historico do operador no tenant atual.

Regras:

- latitudes validas: `-90` a `90`;
- longitudes validas: `-180` a `180`;
- `batteryLevel` deve ser inteiro entre `0` e `100`;
- o app Flutter B-106 envia apenas metadata controlada de OS/evento; `work_order_id` so e enviado quando existe ID de servidor;
- o payload mobile nao envia `tenant_id`, `tenantId`, token, `Authorization`, `base64`, `file_data`, `local_path` ou `path`;
- o adapter nativo usa permissao when-in-use e so captura por acao explicita do usuario;
- nao ha background tracking, stream continuo, timer, envio silencioso, captura ao abrir tela ou captura no `AutoSyncCoordinator`;
- metadata sensivel e sanitizada e nao e retornada no DTO publico;
- RLS protege `field_operator_locations` por `tenant_id`;
- `field_location.recorded` e `field_location.history_viewed` sao auditados em modo Prisma.

Status B-106 Flutter: parcial avancado. O app inclui `DeviceLocationProvider` abstrato/testavel, `GeolocatorDeviceLocationProvider` real, `LocationConsentStore`, store Drift `field_location_events`, sync manual antes dos demais dominios no `AutoSyncCoordinator`, card de localizacao em OS e `/field-map` como mapa operacional simples conectado a OS.

Fora do escopo B-106: background tracking, stream continuo, timer de coleta, envio silencioso, geofencing, roteirizacao, provider externo de mapa, despacho completo e piloto Android fisico validado.

## Work Orders

Modulo implementado: `work_orders` como fundacao backend tenant-scoped para Ordens de Servico.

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
- `GET /work-orders/:workOrderId`: `work_orders:read`
- `PATCH /work-orders/:workOrderId`: `work_orders:update`
- `PATCH /work-orders/:workOrderId/status`: `work_orders:status`
- `POST /work-orders/:workOrderId/assign`: `work_orders:assign`
- `GET /work-orders/:workOrderId/timeline`: `work_orders:read`

Status permitidos: `open`, `assigned`, `accepted`, `on_route`, `on_site`, `in_progress`, `paused`, `completed`, `cancelled` e `rejected`.

Prioridades permitidas: `low`, `medium`, `high` e `urgent`.

Auditoria: criacao, atualizacao, atribuicao, mudanca de status, cancelamento e conclusao registram eventos best-effort.

Fora do escopo: despacho avancado, roteirizacao, comissao, pagamento de prestador, app Flutter, provider externo de mapa, fotos/assinaturas especificas de OS, estoque/pecas e integracao externa.

## Field Dispatch

Modulo implementado: `field_dispatch` como fundacao backend tenant-scoped para despacho operacional e UI web inicial em `/operations/dispatches`.

Endpoints:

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

- `tenant_id` vem do contexto autenticado e nunca do body;
- `workOrderId` deve pertencer ao tenant atual;
- `operatorUserId` deve pertencer ao tenant atual;
- status permitidos: `draft`, `assigned`, `accepted`, `on_route`, `arrived`, `in_service`, `completed`, `cancelled`, `reassigned` e `failed`;
- cancelamento exige `reason`;
- detalhe inclui timeline;
- tabelas `field_dispatches` e `field_dispatch_events` usam RLS por `app.current_tenant_id`.

Auditoria: criacao, mudanca de status, reatribuicao e cancelamento registram eventos best-effort `field_dispatch.created`, `field_dispatch.status_changed`, `field_dispatch.reassigned` e `field_dispatch.cancelled`.

Fora do escopo: despacho avancado, provider externo de mapa, algoritmo de roteirizacao/otimizacao, WebSocket/tempo real, app Flutter e despacho completo.

## Auditoria

Endpoint existente:

```http
GET /audit-events
```

Requer `audit.read` e retorna eventos do tenant do actor autenticado. O endpoint nao foi alterado de forma destrutiva nesta rodada.

A gravacao usa o contrato enterprise documentado em `docs/audit.md`. Campos complementares como `outcome`, `severity`, `correlationId`, `requestId`, IP, user-agent e `resourceType` ficam em `metadata` porque a tabela atual ja suporta JSON. Dados sensiveis sao sanitizados antes da persistencia.

Eventos principais cobertos: auth login/refresh/logout/sessao, `user.created`, `permission.denied`, publicacao e execucao de checklists, upload de anexo, divergencia e ciencia.

Frontend:

- `frontend/src/modules/checklists/checklist-attachments.service.ts` expõe upload multipart e download protegido.
- `frontend/src/modules/checklists/checklist-runtime.service.ts` expõe listagem, render, create/update/complete, marcadores, divergencia, acknowledgement e comparacao.
- `VITE_USE_MOCKS=true` mantém upload/download simulados para desenvolvimento local.
- A W02A administrativa não executa checklist operacional; ela apenas sinaliza no preview que componentes `photo_upload`, `before_after` e `damage_map` produzem evidências com upload seguro.
- M10, M11 e M12 devem consumir os mesmos services/componentes e o runtime schema-driven, sem telas hardcoded.

Regras especificas:

- M10 usa `towing_collection` para coleta de guincho/reboque, selecao de tipo de veiculo, imagem dinamica por tipo de veiculo, marcacao de avarias e fotos obrigatorias conforme template.
- M11 usa `towing_delivery` para entrega, nova vistoria e comparacao com M10.
- Se M11 detectar divergencia, exigir foto, observacao obrigatoria e ciencia de responsabilidade.
- M12 usa `technical_evidence` para foto antes, foto depois e observacoes em reparo, manutencao, construcao ou servico tecnico; nao pertence ao escopo de guincho/reboque.
- M10, M11 e M12 devem consumir schema de checklist vindo da API.

## B-107 - Criacao de OS pelo sync mobile

O endpoint existente `POST /api/v1/mobile/sync/work-order-actions` aceita
`work_order.create` para OS criadas offline. Nao foi criado endpoint publico
novo e `POST /api/v1/work-orders` continua sendo o contrato online.

Para `work_order.create`, o backend exige `work_orders:create`, resolve o tenant
pelo contexto autenticado e chama o mesmo `WorkOrderService` do contrato online.
A resposta aceita inclui `work_order_id` e `server_state`. Reenvio identico do
mesmo `client_action_id` retorna `already_applied` com o mesmo ID; payload
divergente retorna `idempotency_payload_mismatch`.

Somente campos operacionais permitidos sao encaminhados ao service. Tenant,
Authorization, tokens, path, base64, `file_data` e `local_path` externos sao
ignorados e sanitizados nos dados de conflito. Nao houve alteracao em Prisma ou
migrations.

## B-109 - Aprovacao operacional

Endpoints tenant-scoped:

- `GET /api/v1/approvals/pending`
- `GET /api/v1/approvals/:approvalId`
- `POST /api/v1/approvals/:approvalId/approve`
- `POST /api/v1/approvals/:approvalId/reject`

Entidades suportadas: `work_order`, `checklist_run` e `evidence`. Concluir uma
OS pelo endpoint de status cria uma pendencia idempotente de aprovacao para a
propria OS. Checklist e evidencia usam o mesmo boundary
`ApprovalService.request`, pronto para integracao pelos fluxos de conclusao e
armazenamento.

Enquanto `approval:read` e `approval:decide` nao existem no catalogo RBAC, o
contrato usa `work_orders:read` para consulta e `work_orders:update` para
decisao. Rejeicao exige `reason`; aprovacao aceita `note` opcional. Segunda
decisao retorna conflito seguro `approval_already_decided`.

A resposta usa allowlist com ID, entidade, status, solicitante, datas, motivo
operacional e mensagem segura. Tenant, token, Authorization, path, storage key,
bucket, base64, `file_data` e `local_path` nao fazem parte do payload publico.

Persistencia B-109: repositório em memoria com interface substituivel. Nao houve
Prisma ou migration. Auditoria em memoria sanitizada e auditoria persistente
best-effort sao acionadas na decisao. Uma notificacao segura e criada para o
solicitante, com `actionUrl` para `/work-orders/:id` quando existe vinculo de OS.

## Frota

### Abastecimento com combustível do estoque

`GET /api/v1/inventory-items?is_active=true` fornece as opções ao perfil com
`inventory_items:read`. O seletor do posto interno usa os itens ativos com
`isFuel=true` e percorre as páginas antes de apresentar as opções.

`POST /api/v1/fuel-logs` aceita `stockItemId` quando `stationType` é `internal`.
O identificador pertence a um item de combustível da organização. O vínculo é
opcional para preservar o uso existente de posto interno sem baixa. Com item
informado, lançamento e baixa de estoque são gravados na mesma transação. A
repetição com o mesmo `clientActionId` e conteúdo devolve o lançamento existente.
Trocar o item informando a mesma chave retorna conflito.

Para `paymentMode=paid_now` com módulo Financeiro ativo e
`financial_entries:create`, o formulário envia `financialAccountId` e
`paymentMethod` no mesmo POST que registra o gasto. A baixa ocorre na mesma
transação. Sem a chave de lançamento financeiro, o gasto segue para
confirmação do Financeiro.

### Consumo da Frota e custo de uma ordem de serviço

`GET /api/v1/fuel-logs/fleet-consumption` recebe `from` e `through` no formato
`AAAA-MM-DD`. Sem datas, consulta do primeiro dia do mês até hoje. A chave
`fuel_logs:read` e a tela `screen:fleet.fuel` são necessárias. A consulta limita
as ocorrências ao alcance de pátios da sessão.
Abastecimento e o relatório financeiro usam essa leitura no resumo **Custos da frota**.
Os filtros de documento, parte e situação das listas não recortam o resumo da Frota.

O resumo retorna `costCents`, `recoveredCents`, `netCents`,
`unpricedFuelCount` e `unpricedFuelIds`. `groups` traz os totais por competência
(`month`), viatura (`vehicleId`) e pátio do lançamento (`yardId`, que pode ser
`null`). `byVehicle` e `byYard` trazem os totais da dimensão com `id` e
`label`, e `byType` traz `id`, `label` e `costCents` por origem efetiva.
Valores monetários são centavos inteiros. O pátio vem do título gravado com o
gasto. O alcance restrito exclui origens sem esse pátio. O prêmio do seguro
entra no início da vigência e a multa na data da infração. O pedágio exige uma
despesa de viagem aprovada com viatura vinculada.

`GET /api/v1/work-orders/:workOrderId/fleet-cost` exige leitura da OS. A
composição (`byType` e `lines`) segue o alcance da sessão. Com leitura de
Abastecimento e acesso à sua tela, ou leitura financeira, a resposta inclui
`costCents`, `unpricedFuelCount` e os valores da composição. Os demais
recebem tipos e referências dos lançamentos, com as chaves monetárias omitidas.
O pátio da OS vale para um item vinculado sem pátio próprio. O link do RDV
exige acesso ao relatório. A aba **Informações gerais** consome essa projeção.

### Recebimento de pedido de compra

`GET /api/v1/purchase-orders/:purchaseOrderId` devolve `items[].remainingQuantity`
como texto com três casas decimais nos pedidos aprovados, feitos ou recebidos,
quando a sessão possui `purchase_orders:receive`. O saldo usa os recebimentos
gravados. Com a mesma permissão, a lista inclui esse saldo para os pedidos
recebidos, permitindo distinguir **Recebido em parte** de **Recebido**. A situação
armazenada continua `received` nos dois casos.
O detalhe inclui os nomes do pátio, de quem pediu e de quem aprovou quando
disponíveis, a unidade de estoque vinculada ao item e as notas dos recebimentos.
Cada nota tem o vencimento quando o título ativo está no pátio do pedido.
A visibilidade dos valores segue a propriedade `costsVisible`.

`POST /api/v1/purchase-orders/:purchaseOrderId/receive` exige as chaves
`screen:fleet.purchase-orders` e `purchase_orders:receive`. O corpo inclui
`clientActionId`, `nf_number`, `nf_series` (opcional), `received_at`, `due_date`
e `items`, com `orderItemId` e `quantity` decimal em texto. As datas são
informadas no formato `AAAA-MM-DD`. Cada envio contém só o que chegou naquela
entrega. Pedido cancelado após aprovação não aceita novo recebimento.

O servidor calcula o valor a pagar, grava a entrada de estoque e retorna os
identificadores do recebimento e do título. Ao repetir o `clientActionId`, a
resposta traz os efeitos já gravados. `titleAmount` é `null` para quem não pode
ver custos.

### Rascunhos e decisões de compra

`POST /api/v1/purchase-orders` e `POST /api/v1/purchase-quotes` recebem título,
fornecedor e itens. Pedidos também exigem pátio. `quantity` e `unitValue` são
textos decimais, com até três e duas casas, respectivamente. A edição por
`PATCH` envia somente os campos alterados. Quando uma edição altera os itens,
envia a lista atual do rascunho. Valor de item ocultado pelo servidor fica
ausente na edição.

Para enviar a cotação à aprovação, `PATCH /api/v1/purchase-quotes/:quoteId`
recebe apenas `{ "status": "submitted" }`. O detalhe autenticado devolve
`canDecide` à sessão com `purchase_quotes:approve`, após conferir a pendência,
quem criou e quem enviou. `POST .../approve` e `POST .../reject` confirmam
novamente essas condições. A rejeição recebe `reason`.

O detalhe do pedido também apresenta `canDecide` a quem tem
`purchase_orders:approve`. A decisão cabe a outro integrante do Financeiro ou
administrador da organização, conforme a pendência. O motivo da rejeição é
enviado em `reason`.

`PATCH /api/v1/purchase-orders/:purchaseOrderId` com `{ "status": "canceled" }`
cancela pedido em rascunho, aprovado, feito ou rejeitado. A anulação de cotação
usa `PATCH /api/v1/purchase-quotes/:quoteId` com `{ "status": "void" }` nos
estados rascunho, aprovado ou rejeitado. Cada solicitação envia só a mudança de
estado.
