# Field Operator Location Map

## Politica de KPIs duplos

Como B-106 mexeu em Flutter/mobile, permissoes nativas e documentacao/contratos, os dois conjuntos de KPIs devem ser atualizados: `mobile/flutter_app/Kpis/` e `Kpis/`. Os valores Flutter/mobile de 633/633, MVP demo 90%, MVP vendavel 68% e 36 blocos devem aparecer tambem na raiz, inclusive em `index.html` quando existir.

## Decisao desta rodada

Esta branch integra a UI inicial do Mapa Operacional em `/operations/map` com `work_orders` e `field_dispatch` sobre a fundacao backend de localizacao de operadores em campo. No B-105, o app Flutter passou a ter uma fundacao de GPS/mapa operacional conectada a OS para enviar eventos manuais ao backend; o frontend web consulta ultimas posicoes e, quando o usuario possui as permissoes correspondentes, correlaciona operadores com OS atribuidas, despachos operacionais e acoes diretas de despacho.

Fora de escopo mantido para o mapa mobile B-106: background tracking, stream continuo, timer de coleta, envio silencioso, provider externo de mapa, roteirizacao avancada, geofencing, despacho completo, novos endpoints backend, migrations, WebSocket/tempo real e piloto Android fisico validado.

Itens registrados:

- `operations.map` -> `/operations/map`, permissao `field_location:read`, modulo `field_operations`, UI inicial implementada com OS vinculada quando `work_orders:read` esta disponivel e despacho vinculado quando `field_dispatch:read` esta disponivel.
- `operations.fieldOperators` -> `/operations/field-operators`, permissao `field_operator:read`, modulo `field_operations`.
- `operations.dispatches` -> `/operations/dispatches`, permissao `field_dispatch:read`, modulo `field_operations`, status `implemented`.
- `logistics.map` -> `/logistics/map`, permissao `field_location:read`, modulos `logistics` ou `field_operations`.

## UI web

Rota implementada:

- `/operations/map`

Componentes da tela:

- cabecalho com fonte de dados e acao de refresh;
- KPIs de operadores localizados, disponiveis, em deslocamento, em atendimento, localizacoes antigas e offline/bloqueados;
- filtros por busca, status, equipe e localizacao antiga;
- mapa operacional em projecao proporcional por latitude/longitude, sem provider externo de mapa nesta etapa;
- marcadores selecionaveis, lista de operadores e painel de detalhe com coordenadas, precisao, bateria e timestamps;
- codigo/status da OS atual/atribuida no marcador, lista e painel de detalhe quando houver permissao `work_orders:read`;
- status do despacho no marcador, lista e painel de detalhe quando houver permissao `field_dispatch:read`;
- acao contextual para acompanhar despacho existente ou abrir `/operations/dispatches` com `workOrderId` e `operatorUserId` para criacao quando houver `field_dispatch:create`;
- acoes diretas no painel de detalhe quando houver despacho vinculado: alterar status com `field_dispatch:update`, cancelar com `field_dispatch:cancel` e motivo obrigatorio, e reatribuir com `field_dispatch:reassign`;
- hardening de UX das acoes: feedback local de sucesso/erro, loading apenas no formulario ativo, bloqueio contra clique duplo, mensagem para perfil sem permissao de acao e bloqueio visual para despachos em status terminal;
- link para `/work-orders/:workOrderId` a partir da lista ou detalhe do operador;
- estados de loading, erro, vazio e fallback/mock local.

Fallback:

- `VITE_USE_MOCKS=true` usa dados locais;
- falha da API ou resposta vazia ativa fallback seguro com dados mockados;
- registros com `capturedAt` acima de 15 minutos sao marcados como localizacao antiga;
- coordenadas nao sao registradas em `console.log` pelo frontend.

## App Flutter B-106

Implementado como contrato parcial avancado:

- `DeviceLocationProvider` abstrato/testavel preservado;
- `GeolocatorDeviceLocationProvider` real com `GeolocatorLocationPort` testavel;
- `LocationConsentStore` exige opt-in explicito antes do primeiro pedido de permissao nativa;
- Android usa somente `ACCESS_FINE_LOCATION` e `ACCESS_COARSE_LOCATION`;
- iOS usa somente `NSLocationWhenInUseUsageDescription`;
- `field_location_events` no Drift para eventos manuais de localizacao operacional;
- `DioFieldLocationApi` enviando `POST /api/v1/mobile/field-locations`;
- `AutoSyncCoordinator` executa sync de Field Location antes de Work Orders, Checklist, Evidence e RDV, sem capturar nova localizacao;
- card de localizacao operacional em detalhe/execucao da OS mostra consentimento, permissao, servico desligado, retry e configuracoes quando aplicavel;
- `/field-map?workOrderId=...` continua como mapa operacional simples conectado a OS, sem Google Maps, Mapbox ou SDK externo.

O payload mobile B-106 nao envia `tenant_id`, `tenantId`, token, `Authorization`, `base64`, `file_data`, `local_path` ou `path`. Coordenadas sao capturadas apenas por acao explicita do usuario em `Enviar localizacao agora`; nao ha background tracking, stream continuo, timer de coleta, envio silencioso, captura ao abrir tela nem captura automatica no AutoSyncCoordinator.

## Persistencia

Tabela criada:

- `field_operator_locations`

Campos principais:

- `tenant_id`
- `operator_user_id`
- `latitude`
- `longitude`
- `accuracy_meters`
- `heading_degrees`
- `speed_meters_per_second`
- `battery_level`
- `source`
- `recorded_at`
- `received_at`
- `metadata`

Regras:

- `tenant_id` vem do contexto autenticado, nunca do body.
- Mobile envia localizacao do proprio actor autenticado.
- Coordenadas, bateria, velocidade, heading e datas sao validados no backend.
- Metadata sensivel e sanitizada antes de persistir.
- API publica nao retorna metadata bruta.
- RLS aplicada com `app.current_tenant_id`.

## Endpoints implementados

```http
POST /api/v1/mobile/field-locations
POST /api/v1/mobile/location-consent
POST /api/v1/mobile/location-consent/revoke
GET  /api/v1/field-locations/latest
GET  /api/v1/field-locations/history
```

Consentimento de localização (B-SAN3-17, contrato `mobile_location_consent@2026-11.b-san3-17`, itens 18 e 52):

- no app de guincho, para quem tem `field_location:send`, o aviso vigente, a permissão durante o uso, a localização exata e a localização do aparelho ligada são condição para abrir qualquer rota protegida; sem a permissão, o portão não se aplica;

- a posição do app só é gravada para quem tem cadastro de Profissional com o consentimento registrado: sem cadastro (ou com id que não é UUID), `422 operator_profile_required`; sem consentimento, `422 tracking_consent_required`; a validação (`400`) vem antes; na recusa nada é gravado nem publicado;
- a rota móvel grava sempre a origem `mobile` e recusa `source` do cliente com `400 invalid_source`;
- o técnico registra e revoga o PRÓPRIO consentimento: `POST /mobile/location-consent` (`field_location:send`) e `POST /mobile/location-consent/revoke` (só o ator com papel; núcleo no gate de módulo). Corpo `{decided_at, client_action_id, text_version}`; `200 {granted, granted_at, client_action_id, status, profile_updated_at}`. A organização e o usuário vêm sempre do ator;
- ordem: a revogação sempre se aplica e não é recusada por data; um aceite com `decided_at` não posterior ao `updated_at` de um perfil sem consentimento é `superseded` (nada gravado). A idempotência é de ESTADO;
- leitores ao vivo (`/field-locations/latest` e o detalhe da OS): a posição enviada pelo app só aparece enquanto o dono dela consente; a viatura (`traccar`) segue a D6 e continua. O histórico (`/field-locations/history`) fica para quem tem `field_location:history`;
- o cadastro (o formulário de Profissionais) desliga o consentimento e nunca o liga, nem para o próprio titular: ligar é só pelo aceite do titular no app (`D-ORQ-568-CONSENTIMENTO-SO-PELO-APP`). Vale na criação e na edição: `POST` ou `PATCH` com `true` num perfil desligado dá `422` (`tracking_consent_holder_only` a quem não é o titular, `tracking_consent_app_only` ao titular) — na criação nada é gravado; sem `tracking_consent` (ou `false`), o cadastro nasce desligado e sem carimbo; num perfil ligado, o `PATCH` não escreve o campo;
- sob rajada do mesmo titular, a posição e a decisão de consentimento esperam na fila dele por até 3 s; passou disso, ou o banco não deu a trava a tempo, `503 field_location_busy`: nada é gravado, e o app repete. O banco ocupado na leitura do perfil, que vem antes da fila, também dá esse `503`;
- o app só zera o consentimento e apaga o não enviado com GPS numa recusa de DOMÍNIO da decisão, com o código e o motivo próprios: `400 FIELD_LOCATION_INVALID` (`invalid_date`, `invalid_client_action_id`, `invalid_text_version`), `403 FORBIDDEN` (`permission_required`, `role_required`, `tenant_required`) e `422 FIELD_LOCATION_PROFILE_REQUIRED`. O `400` genérico, os `5xx` e o tempo esgotado deixam a decisão pendente, e nada é apagado.

Endpoints de OS consumidos opcionalmente pela UI:

```http
GET /api/v1/work-orders
GET /api/v1/work-orders/:workOrderId
GET /api/v1/work-orders/:workOrderId/timeline
```

Endpoints de despacho consumidos opcionalmente pela UI `/operations/map` e diretamente pela UI `/operations/dispatches`:

```http
GET   /api/v1/operations/dispatches
POST  /api/v1/operations/dispatches
GET   /api/v1/operations/dispatches/:dispatchId
PATCH /api/v1/operations/dispatches/:dispatchId/status
PATCH /api/v1/operations/dispatches/:dispatchId/reassign
```

Permissoes:

- `field_location:read`
- `field_location:send`
- `field_location:history`
- `field_operator:read`
- `field_operator:action`
- `field_dispatch:read`
- `field_dispatch:create`
- `field_dispatch:update`
- `field_dispatch:cancel`
- `field_dispatch:reassign`
- `work_orders:read` para mostrar OS atual/atribuida e abrir o detalhe da OS.
- `field_dispatch:read` para mostrar despacho vinculado e acompanhar em `/operations/dispatches`.
- `field_dispatch:create` para exibir acao contextual de criacao em `/operations/dispatches?workOrderId=...&operatorUserId=...`.
- `field_dispatch:update` para alterar status do despacho vinculado a partir do detalhe do operador.
- `field_dispatch:cancel` para cancelar despacho vinculado a partir do detalhe do operador, com motivo obrigatorio.
- `field_dispatch:reassign` para reatribuir despacho vinculado a partir do detalhe do operador.

Matriz aplicada:

- `POST /api/v1/mobile/field-locations`: `field_location:send` (e o consentimento do ator)
- `POST /api/v1/mobile/location-consent`: `field_location:send`
- `POST /api/v1/mobile/location-consent/revoke`: só o ator autenticado com papel na organização
- `GET /api/v1/field-locations/latest`: `field_location:read`
- `GET /api/v1/field-locations/history`: `field_location:history`
- `GET /api/v1/operations/dispatches`: `field_dispatch:read`
- `POST /api/v1/operations/dispatches`: `field_dispatch:create`
- `GET /api/v1/operations/dispatches/:dispatchId`: `field_dispatch:read`
- `PATCH /api/v1/operations/dispatches/:dispatchId/status`: `field_dispatch:update` ou `field_dispatch:cancel` para cancelamento
- `PATCH /api/v1/operations/dispatches/:dispatchId/reassign`: `field_dispatch:reassign`

## Auditoria

- envio mobile registra `field_location.recorded` em modo Prisma;
- o consentimento próprio registra `field_location.consent_granted`, `field_location.consent_revoked` ou `field_location.consent_superseded`, com metadata só `{userId, hasConsent, textVersion, decidedAt, status}` (nunca organização, coordenada nem `client_action_id`);
- consulta de historico registra `field_location.history_viewed` em modo Prisma;
- negacoes de permissao seguem o evento central `permission.denied`.

## Proximos passos

- filtro do mapa por OS especifica quando a rota receber contexto de origem;
- definir retencao e auditoria de coordenadas;
- avaliar provider externo de mapa, se aprovado;
- evoluir UX de acoes em lote ou despacho avancado, se aprovado;
- evoluir rotas e eventos de campo para roteirizacao assistida;
- validar piloto Android real em dispositivo fisico antes de qualquer ampliacao operacional;
- avaliar geofencing, roteirizacao e provider externo de mapa somente se aprovados;
- manter o aviso explícito, a captura somente em primeiro plano e os controles de privacidade antes de qualquer evolução de coleta.
