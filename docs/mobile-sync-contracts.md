# Contratos Mobile, Sync e Eventos

## Politica de KPIs duplos

Para entregas de sync/mobile, `mobile/flutter_app/Kpis/` e a fonte dos
percentuais Flutter/mobile e `Kpis/` deve refletir esses percentuais. A regra
permanente e: mexeu Flutter/mobile atualiza os KPIs mobile e reflete na raiz;
mexeu fora mobile atualiza a raiz; mexeu nos dois atualiza ambos; se houver
`index.html`, atualizar tambem o HTML.

B-106 deve aparecer nos dois conjuntos com Adapter GPS nativo real + permissoes Android/iOS, Field Location, Flutter 633/633, Backend 15/15, contratos focados 47/47, MVP demo 90%, MVP vendavel 68% e 36 blocos.

## Principios

- Todo contrato tenant-scoped usa o `tenant_id` resolvido do ator autenticado; `tenant_id` do body nao e fonte de verdade.
- Toda mutacao mobile offline usa `client_action_id` para idempotencia.
- Toda resposta de erro deve ser segura para log e nao conter token, recibo bruto, path privado ou segredo.
- Toda decisao de workflow gera auditoria e evento tenant-scoped.
- O comportamento offline do app deve ser explicito por endpoint.
- A fila offline do aparelho (`sync_actions`, Drift `schemaVersion 14`, `B-FILA-USUARIO`) e particionada por usuario (`user_id = AuthUser.sub` do token da sessao autenticada em vigor, nunca do cache de bootstrap): os servicos de replay enviam somente acoes cujo `user_id` coincide com a sessao ativa; acoes legadas sem `user_id` ficam retidas ate o usuario assumi-las explicitamente na tela de sincronizacao (`Assumir`, ou `Descartar` confirmado apenas para tipos descartaveis); a retencao local de ordens de servico e vistorias (`actionsForTenant`) continua considerando acoes pendentes de qualquer usuario do aparelho.

## Contratos HTTP

### GET /api/v1/mobile/bootstrap

- Permissao: usuario autenticado.
- Request: headers de autenticacao.
- Response: tenant ativo, tenants disponiveis, `enabled_modules`, `permissions`, `feature_flags`, `mobile_policy`, politicas e catalogos versionados.
- Erros: 401, 403, 409 para contexto invalido.
- Idempotencia: leitura.
- Offline: app usa cache local ate expirar ou sincronizar.
- Evento/auditoria: opcional `mobile.bootstrap.loaded`.
- Status B-098A: implementado como contrato expandido com tenant, usuario, roles, permissoes, modulos, categorias de despesas, `serverTime`, cursores nulos, `contract`, `mobile_app`, `cache`, `feature_flags`, `mobile_policy` e `catalogs`.

Blocos de controle do bootstrap:

- `contract`: `name=mobile_bootstrap`, `version=2026-06-14.b098a`, `schemaVersion=2`, `status=expanded`.
- `mobile_app`: plataforma `flutter`, versao minima suportada e versao recomendada.
- `cache`: TTL de 300 segundos, janela stale-while-revalidate de 900 segundos, `cache_key` por tenant/usuario e `vary_by`.
- `feature_flags`: capacidades implementadas, planejadas ou indisponiveis para o ator.
- `mobile_policy`: auth Bearer, tenant por ator autenticado, cache, sync de despesas/OS, limites de evidencia e diagnostico seguro.
- `catalogs`: modulos, permissoes, categorias de despesas e endpoints com status `implemented`, `planned`, `unavailable` ou `partial`.

### POST /api/v1/mobile/sync/expense-actions

- Permissao: varia por acao; todas exigem modulo `expense_management` habilitado.
- Request: lote `{ client_batch_id, actions[] }`, cada acao com `client_action_id`, `tenant_id`, tipo, payload versionado e timestamp local.
- Response: resultado por acao, `server_id`, status, conflitos e catalog versions.
- Erros: 400, 401, 403, 409, 422, 429.
- Idempotencia: obrigatoria por `tenant_id` + `client_action_id`.
- Offline: origem principal das acoes offline.
- Evento/auditoria: `expense_report.synced_from_mobile` e eventos especificos por acao aceita.
- Status B-098: implementado para o MVP de despesas com resposta em `data.results`.
- Bloco B-O6R-03b: o `field_technician` ganha `expense_sync:write`; o app reenvia só `expense_report.create`, `expense_item.create` e `expense_report.submit`. `item.create` sai com `report_id` (UUID do servidor), `category_key`, `spent_at` e `amount`; `submit` com `report_id`. Lote de despesa vai em 1 ação por requisição (`batchSize: 1`); 503 `sync_busy` mantém `pending` sem consumir tentativa; conflito por ação ganha texto PT-BR no app. `expense_receipt.attach` NÃO viaja neste lote (400 `unsupported_action`): desde o `B-RDV-COMPROVANTE` ele é enfileirado no app e sobe pela rota multipart própria (seção abaixo). A classe do status HTTP decide antes do `reason`: 5xx (inclusive o 503 `sync_busy`) nunca vira conflito; 401/403 vira conflito "sessão sem permissão" (`SESSION_FORBIDDEN`); só a recusa de domínio 4xx (400, 404, 409, 422) vira conflito com texto por código.

Manutenção no RDV usa `category_key: "maintenance"`, `maintenance_description` e os campos de data e valor de `expense_item.create`. Pode incluir `vehicle_id`, `odometer_km` (texto decimal de um inteiro não negativo), `vendor_name` e `notes`. O comprovante usa a ação multipart já existente e conserva sua chave na fila do aparelho.

Com o módulo `vehicles` e uma viatura escolhida, o gasto gera na mesma transação uma ordem corretiva já concluída com origem no relatório de despesas. O custo de Frota vem do item do RDV, inclusive enquanto o relatório aguarda aprovação. A revisão e a conta a pagar da ordem de Frota excluem essa origem.

O Financeiro consulta `GET /api/v1/expense-reports?view=field`, com `category=fuel|maintenance`, `yard_id`, `limit`, `offset` e `order=asc|desc` opcionais. O detalhe de manutenção pode consultar um gasto do mesmo alcance informando `maintenance_order_id`. Exige `expense_report:read`. A situação é a do relatório. O alcance por pátio segue o pátio da OS vinculada. Despesa sem OS fica restrita a quem alcança a organização inteira. O mesmo alcance rege downloads de comprovante por terceiros. O comprovante sai pela rota autenticada abaixo.

O aplicativo lê a situação dos próprios relatórios em `GET /api/v1/expense-reports?view=own&report_ids=...`, depois de cada envio da fila e ao abrir Despesas, com `expense_report:read_own`. O devolvido reabre com o motivo e é reenviado por um novo `expense_report.submit` no mesmo `report_id`. O `expense_item.create` recusado com `status_not_editable` e o comprovante recusado com `report_not_editable` voltam à fila com o mesmo `client_action_id`. Um reenvio que ainda não saiu do aparelho vence a situação lida. Sem sinal, a tela mostra a última situação e a hora dela.

No relatório devolvido, o autor corrige um gasto retirando-o, com motivo, e lançando de novo. A retirada é a ação `expense_item.withdraw` (`report_id`, `item_id`, `reason`), que funciona sem sinal e guarda a mesma chave até ter resposta. Ela sai antes e sozinha; o gasto novo espera a retirada ter resposta, e o reenvio espera a retirada ser aceita. Recusada, o gasto volta ao total no aparelho e o reenvio espera a pessoa escolher em Sincronização: `Versão do gestor` mantém o gasto, `Enviar de novo` tenta outra vez. O aparelho nunca apaga o gasto nem o comprovante. Só se retira gasto que já chegou ao servidor.

### POST /api/v1/expense-reports/:reportId/items/:itemId/receipt (B-RDV-COMPROVANTE)

- Permissao: `expense_receipt:attach` (o `field_technician` ganha SÓ aqui); o ator anexa apenas no PRÓPRIO relatório (dono diferente responde 404, nunca 403 — não revela existência).
- Request: multipart com `client_action_id`, `sha256`, `size_bytes`, `content_type` (opcional) e `file` (≤ 10 MB; `image/jpeg`, `image/png`, `image/webp`, `application/pdf` — sniff de assinatura + scanner do registro único da evidência).
- Response: `201 { data: { receiptId, uploadStatus: "uploaded" } }` (o domínio de `expense_receipts.upload_status` vem do CHECK da migration 20260619 — não existe `stored`). Replay do MESMO `client_action_id` com o MESMO conteúdo: `200` com o mesmo `receiptId`, também depois da submissão do relatório (o replay é consultado antes da editabilidade e do scanner; conserto c1 do #525).
- Erros: 400 (campos/sha/tamanho declarado: `invalid_*`, `missing_*`, `size_mismatch`, `sha256_mismatch`, `invalid_multipart`; o app trata o 400 com motivo como recusa, `RECEIPT_INVALID`), 401 `missing_actor`, 403 `permission_required`, 404 (relatório/item inexistente, de outra organização OU de outro empregado), 409 `payload_mismatch` (mesmo id, outro conteúdo), `action_owned_by_other_actor` e `receipt_unverifiable` (também no replay de linha sem prefixo de provedor), 413 (tamanho), 415 (tipo), 422 `report_not_editable` (submetido/aprovado) e `receipt_rejected` (scanner), 500 `unexpected_error` (mensagem fixa, nunca a do erro), 503 `receipt_scan_unavailable` (scanner indisponível), `receipt_storage_unavailable` (storage indisponível ou produção sem S3 durável; também no `GET …/file`) e `sync_busy` (banco ocupado, inclusive o teto de 2 s da trava do relatório). Nos três 503 o app preserva o blob e reenvia sem consumir tentativa.
- Idempotencia: claim em `mobile_action_receipts` por tenant + ator + `client_action_id` (K2t) com prova de payload por fingerprint v2 em `expense_events` — a mesma família do sync de despesa (B-O6R-03a).
- Offline: o app grava o blob local e enfileira `expense_receipt.attach`; o replay multipart (`expense_receipt_sync.dart`) envia 1 arquivo por requisição DEPOIS de o relatório e o item ganharem id de servidor no lote. O blob local morre SÓ quando o servidor confirma (`uploaded`); 400/401/403/409/413/415/422/503/erro de rede o preservam. O envio do relatório espera a vez do comprovante no mesmo passe; comprovante recusado não segura; 503 no passe solta o envio no 2º lote; comprovante esgotado ou sem desfecho conhecido segura até subir ou até o "Tentar de novo" (conserto c1 do #525).
- Leitura: `GET .../receipt` (permissão `expense_report:read` ou `read_own` do dono) devolve `{ receiptId, uploadStatus, mimeType, downloadUrl }`; `downloadUrl` é rota AUTENTICADA do próprio API (`.../receipt/file`, binário com `nosniff` + `attachment`) — nunca `bucket`, storage key ou caminho (allowlist §2.8; D-014 sem presigned). O arquivo vive no storage da D-014 (o provedor do checklist, `local|s3`; em produção só `s3`); linha legada sem prefixo de provedor responde 404 na leitura.

### POST /api/v1/mobile/sync/work-order-actions

- Permissao: varia por acao de OS; `work_order.status_change` exige `work_orders:status` e `work_order.assign` exige `work_orders:assign`.
- Status B-098B: implementado para sincronizacao controlada de acoes de OS, sem checklist, inventario ou evidencias genericas.
- Request: lote `{ client_batch_id, actions[] }`, cada acao com `client_action_id`, `type`, `payload` e `local_created_at` opcional.
- Response: envelope em `data` com `summary`, `accepted`, `rejected`, `conflicts` e `already_applied`.
- Erros de envelope/contexto: 400 ou 403 com envelope JSON seguro.
- Idempotencia: obrigatoria por tenant resolvido do ator + usuario do ator + `client_action_id`.
- Offline: contrato principal para replay local-first de status/atribuicao de OS.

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

- `work_order.status_change`: payload com `work_order_id`, `status`, `message?` e `cancellation_reason?`.
- `work_order.assign`: payload com `work_order_id`, `operator_id`, `user_id?`, `vehicle_id?`, `team_id?` e `message?`. `vehicle_id`/`team_id` sao opcionais (D1): quando presentes, o backend valida cada referencia tenant-scoped pelos resolvers do B1 e grava os FKs `vehicle_id`/`team_id` da OS; quando ausentes, o comportamento de atribuicao existente permanece inalterado.

Resposta:

```json
{
  "data": {
    "contract": {
      "name": "mobile_work_order_actions_sync",
      "version": "2026-07-07.d1",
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
    "accepted": [],
    "rejected": [],
    "conflicts": [],
    "already_applied": []
  }
}
```

Regras obrigatorias:

- `tenant_id` de body/payload nao e confiavel, nao entra no fingerprint e nao decide tenant.
- `client_action_id` vazio rejeita o envelope.
- lote maximo: 50 acoes.
- acao aceita retorna `server_state` da OS no shape do endpoint real de Work Orders.
- reenvio identico retorna `already_applied`.
- reenvio com mesmo `client_action_id` e payload diferente retorna conflito `idempotency_payload_mismatch`.
- transicao de status invalida retorna conflito `invalid_status_transition`.
- payload invalido, tipo nao suportado ou permissao por acao ausente retorna rejeicao/erro estruturado sem stack trace.

Conflitos (versao 2026-08-10.chk-p1-pr03 — CHK P1 PR-03, ciclo de vida da vistoria):

- todo conflito carrega `retriable` (boolean) e `next_action`:
  - `retriable: true` + `next_action: "refresh_checklist_run_and_retry"` — condicao transitoria (ex.:
    `checklist_not_published` de modelo inativado que pode ser reativado); a acao PODE voltar a fila.
  - `retriable: false` + `next_action: "stop_retrying_and_request_run_reopen"` — condicao PERMANENTE
    (`checklist_run_locked`: a vistoria foi concluida/assinada); a acao SAI da fila. Repetir devolveria o
    mesmo 409 para sempre — a correcao agora e reabrir a vistoria, permissao de GESTAO (o tecnico pede ao
    gestor; o app nao tenta de novo).
- conflito terminal carrega `rejected_content`: o descritor do que NAO entrou (tipo da acao, componente,
  texto ate 240 caracteres, nome/id local de arquivo) para o app MOSTRAR ao tecnico em vez de descartar em
  silencio. Assinatura/foto em data-URI NUNCA voltam (§2.8): o campo sai e a omissao e declarada
  (`value_omitted: "binary_content"`); o mesmo teto vale para os campos de texto do descritor e para o
  `local` do conflito.
- `checklist_attachment.attach` contra vistoria travada deixou de responder `accepted` com
  `upload_endpoint` (que o upload multipart posterior transformava em 409 tardio): responde conflito
  terminal imediato, sem prometer endpoint que nao sera honrado.

### POST /api/v1/mobile/sync/checklist-actions

- Permissao: varia por acao de checklist; `checklist.item_answer` e `checklist.item_note` exigem `checklist_runs:update`, `checklist.complete` exige `checklist_runs:complete`.
- Status B-098C: implementado parcial para replay minimo de respostas, notas e conclusao, sem anexos, marcadores, divergencia ou acknowledgement em lote.
- Request: lote `{ client_batch_id, actions[] }`, cada acao com `client_action_id`, `type`, `local_created_at` e `payload`.
- Response: envelope em `data` com `summary`, `accepted`, `rejected`, `conflicts` e `already_applied`.
- Erros de envelope/contexto: 400 ou 403 com envelope JSON seguro.
- Idempotencia: obrigatoria por tenant resolvido do ator + usuario do ator + `client_action_id`.
- Offline: contrato minimo para replay local-first de respostas/notas/conclusao de checklist.

Request:

```json
{
  "client_batch_id": "checklist-batch-local-1",
  "actions": [
    {
      "client_action_id": "checklist-action-local-1",
      "type": "checklist.item_answer",
      "local_created_at": "2026-06-14T12:00:00.000Z",
      "payload": {
        "run_id": "server-checklist-run-id",
        "component_id": "server-component-id",
        "value": "Veiculo conferido sem avarias.",
        "metadata": {
          "source": "offline_form"
        }
      }
    }
  ]
}
```

Tipos implementados:

- `checklist.item_answer`: payload com `run_id`, `component_id`, `value` e `metadata?`.
  - A fila pode enviar `expected_version` com a data retornada em `updatedAt` para aquela resposta, ou `null` se ela ainda não existir. Uma versão diferente da atual retorna `checklist_answer_conflict`.
  - Na coleta, o servidor guarda o resultado e a impressão da ação por organização, usuário e `client_action_id`. Repetir a ação devolve o resultado salvo sem escrever de novo. A mesma chave com conteúdo diferente gera conflito. Para KM e combustível, uma ação antiga sem recibo e sem versão que encontre uma leitura mais nova também gera conflito, com a leitura local e a atual para conferência.
  - Na coleta, campos de hodômetro ou nível de combustível presentes no modelo usam seu `component_id` habitual. Se estiverem ausentes, o app usa `collection-odometer` (inteiro em km) e `collection-fuel-level` (`empty`, `quarter`, `half`, `three_quarters` ou `full`). Valor `null` limpa a leitura. A fila usa o mesmo tipo de ação e o mesmo `client_action_id` ao reenviar. A recepção pode sugerir o km da coleta concluída se a vistoria de pátio não tiver km. O nível continua na vistoria em faixas.
- `checklist.item_note`: payload com `run_id`, `component_id`, `note`, `value?` e `metadata?`; a nota e gravada em `metadata.note` da resposta do componente, preservando o valor existente quando houver.
- `checklist.complete`: payload com `run_id`, `has_divergence?` e `observation?`.

Resposta:

```json
{
  "data": {
    "contract": {
      "name": "mobile_checklist_actions_sync",
      "version": "2026-08-10.chk-p1-pr03",
      "status": "partial"
    },
    "client_batch_id": "checklist-batch-local-1",
    "tenant_id": "tenant-do-ator",
    "server_time": "2026-06-14T12:00:01.000Z",
    "summary": {
      "received": 1,
      "accepted": 1,
      "rejected": 0,
      "conflicts": 0,
      "already_applied": 0
    },
    "accepted": [],
    "rejected": [],
    "conflicts": [],
    "already_applied": []
  }
}
```

Regras obrigatorias:

- `tenant_id` de body/payload nao e confiavel, nao entra no fingerprint e nao decide tenant.
- `client_action_id`, `type`, `local_created_at` e `payload` sao obrigatorios por acao.
- lote maximo: 50 acoes.
- acao aceita retorna `server_state.run` e `server_state.answers` no shape publico dos endpoints reais de checklist.
- reenvio identico retorna `already_applied`.
- reenvio com mesmo `client_action_id` e payload diferente retorna conflito `idempotency_payload_mismatch`.
- payload invalido, tipo nao suportado ou permissao por acao ausente retorna rejeicao/erro estruturado sem stack trace.
- lacunas B-098C: idempotencia duravel em banco/Redis, anexos/markers/divergencia/acknowledgement em lote e implementacao Flutter consumindo o endpoint.

### GET /api/v1/mobile/inventory/availability (removido no B-O6R-04b)

- Responde 404. Respondia uma disponibilidade fabricada, semeada em memoria, sem cliente no app nem na web.
- O estoque real do ator no app e `GET /api/v1/mobile/technician/stock` (B-SAN3-15a; `catalogs.endpoints.technician_stock` no bootstrap).

### POST /api/v1/mobile/sync/inventory-actions

- Permissao do lote (B-O6R-04b): `work_orders:update` (`MOBILE_INVENTORY_SYNC_PERMISSION`); sem ela, 403 `permission_required` no lote, inclusive para quem so tem `inventory.manage`.
- Permissao por acao: `work_order_material.add` e `work_order_material.remove` exigem `work_orders:update`.
- Status B-O6R-04b: o lote e so o material da OS, duravel (baixa por origem no razao de estoque). O estoque em memoria e os tipos `inventory.reserve`, `inventory.consume` e `inventory.shortage_report` sairam; todo tipo fora do material sai `rejected` com `unsupported_action_type`, sem efeito. `contract.version` = `2026-11.b-o6r-04b`; `contract.status` = `implemented`.
- Area contratada: a rota exige o modulo `inventory` (403 `module_not_enabled` no lote, antes do handler); o material tambem exige o modulo `work_orders`, por acao (`rejected module_not_enabled`).
- Request: lote `{ client_batch_id, actions[] }`, cada acao com `client_action_id`, `type`, `local_created_at` e `payload`.
- Response: envelope em `data` com `summary`, `accepted`, `rejected`, `conflicts` e `already_applied`.
- Erros de envelope/contexto: 400 ou 403 com envelope JSON seguro.
- Idempotencia: obrigatoria por tenant resolvido do ator + usuario do ator + `client_action_id`.
- Offline: o app reenvia o material da OS (`InventorySyncReplayService`). As acoes antigas `inventory_entry.create`/`inventory_exit.create` que ficaram na fila do aparelho viram "envio nao concluido", com "Descartar" (B-O6R-04b, `sync_action_routing.dart`).

Request:

```json
{
  "client_batch_id": "inventory-batch-local-1",
  "actions": [
    {
      "client_action_id": "inventory-action-local-1",
      "type": "work_order_material.add",
      "local_created_at": "2026-06-15T12:00:00.000Z",
      "payload": {
        "work_order_id": "7d1a3f40-0000-4000-8000-000000000001",
        "sku": "CABO-REBOQUE-5T",
        "quantity": 2
      }
    }
  ]
}
```

Tipos implementados:

- `work_order_material.add` (B-MATERIAL-REENVIO): `client_action_id` UUID; payload com `work_order_id` (UUID da OS no servidor, obrigatorio), `sku`, `quantity` (inteiro > 0), `work_order_local_id?` e `material_local_id?` (ecoados na resposta, nunca lidos).
- `work_order_material.remove` (B-MATERIAL-REENVIO): `client_action_id` UUID; payload com `source_client_action_id` (o `client_action_id` da adicao), `work_order_id`, `work_order_local_id?` e `material_local_id?`.

Material da OS (B-MATERIAL-REENVIO):

- **Escopo por objeto.** Papel de campo (`assigned_only`) passa por `getForMutation` da OS: nunca atribuido → `rejected not_assigned_to_actor`; ex-tecnico da OS → `conflict assignment_changed_pending_review` com `next_action` `await_supervisor_review`. Gestao (`tenant_wide`, inclusive o gerente) passa por `get`. OS de outra organizacao → `rejected not_found`. Toda recusa nasce antes de qualquer baixa.
- **Ordem do `add`:** validacao do payload → area `work_orders` → escopo por objeto → item por `sku` (igualdade exata) → baixa ja existente para a origem → custodia do ator → baixa → conferencia do movimento devolvido.
- **Custodia.** A peca sai da custodia profissional de quem lanca; o ator `tenant_wide` sem cadastro de profissional baixa da BASE; outro ator sem cadastro → `rejected operator_profile_required`. O saldo e o DESSA custodia: faltou nela → `conflict insufficient_balance`, mesmo que outra custodia tenha a peca. O estorno volta a custodia do movimento original. Combustivel e manutencao seguem na BASE (RN-BAIXA-04).
- **Durabilidade e idempotencia.** A baixa e um movimento `saida` com `source_type` `work_order_material`, `source_id` = `client_action_id`, `work_order_id` gravado e `reason` `baixa_material_os`; o indice unico por (organizacao, origem) garante um movimento so, apos reinicio e sob corrida. Mesmo ator, mesmo (item, quantidade, OS) → `already_applied`; outro ator → `conflict action_owned_by_other_actor`; mesmo ator com outro payload → `conflict idempotency_payload_mismatch`. O modulo nao guarda estado em memoria (B-O6R-04b).
- **Ordem do `remove` (N4):** acha a baixa pela origem (ausente → `already_applied`, inocuo) → escopo por objeto sobre a OS DA BAIXA → `work_order_id` do payload diferente da baixa → `rejected work_order_mismatch` → autor diferente → `conflict action_owned_by_other_actor` → estorno (`accepted`, `result_ref` = movimento de estorno). Reenvio do `add` depois do estorno → `conflict stock_baixa_reversed`.
- **503** (`stock_busy`, `custody_lookup_unavailable`) propaga: o lote inteiro responde 503 e o app volta a acao para a fila sem gastar tentativa.

| `reason` / `conflict_type` | Resultado | Texto no app |
|---|---|---|
| `inventory_item_not_found` | `rejected` | Peca nao cadastrada no estoque da organizacao (SKU X). |
| `insufficient_balance` | `conflict` | Sem saldo suficiente desta peca no estoque usado no lancamento. |
| `operator_profile_required` | `rejected` | Voce nao tem cadastro de profissional. |
| `not_assigned_to_actor` | `rejected` | Esta ordem de servico nao esta atribuida a voce. |
| `assignment_changed_pending_review` | `conflict` | Voce deixou de ser o tecnico desta OS; um supervisor vai decidir. |
| `action_owned_by_other_actor` | `conflict` | Esta peca ja foi lancada por outro usuario. |
| `idempotency_payload_mismatch` | `conflict` | Este lancamento ja foi recebido com outra quantidade. |
| `stock_baixa_reversed` | `conflict` | Esta baixa foi estornada no servidor. |
| `work_order_id_required`, `not_found` | `rejected` | A ordem de servico nao existe no servidor. |
| `work_order_mismatch` | `rejected` | O servidor recusou este material. |
| `module_not_enabled` | `rejected` (por acao) ou 403 no lote | O servidor recusou este material. / O servidor nao aceitou o envio de material. |
| `permission_required` | `rejected` (por acao) ou 403 no lote | Seu perfil nao pode lancar material. / O servidor nao aceitou o envio de material. |

No app, todo `rejected` do material vira `conflict` decidivel (nunca `failed` eterno): "Versao do gestor" tira a peca da OS; "Minha versao" reenvia.

Resposta:

```json
{
  "data": {
    "contract": {
      "name": "mobile_inventory_actions_sync",
      "version": "2026-11.b-material-reenvio",
      "status": "partial"
    },
    "client_batch_id": "inventory-batch-local-1",
    "tenant_id": "tenant-do-ator",
    "server_time": "2026-06-15T12:00:01.000Z",
    "summary": {
      "received": 1,
      "accepted": 1,
      "rejected": 0,
      "conflicts": 0,
      "already_applied": 0
    },
    "accepted": [],
    "rejected": [],
    "conflicts": [],
    "already_applied": []
  }
}
```

Regras obrigatorias:

- `tenant_id` de body/payload nao e confiavel, nao entra no fingerprint e nao decide tenant.
- `client_action_id`, `type`, `local_created_at` e `payload` sao obrigatorios por acao.
- lote maximo: 50 acoes.
- reenvio identico retorna `already_applied`.
- reenvio com mesmo `client_action_id` e payload diferente retorna conflito `idempotency_payload_mismatch`.
- quantidade indisponivel retorna conflito de estoque, nao aceite silencioso.
- payload invalido, tipo nao suportado ou permissao ausente retorna rejeicao/erro estruturado sem stack trace.
- lacunas B-098D: idempotencia duravel em banco/Redis, reserva transacional, vinculacao real com OS/armazem, anexos de evidencia e implementacao Flutter consumindo o endpoint. O material da OS (B-MATERIAL-REENVIO) fecha essas lacunas para `work_order_material.add|remove` (baixa duravel ligada a OS, consumida pelo app); os 3 tipos antigos seguem com elas ate o B-O6R-04b.

### POST /api/v1/mobile/sync/evidence-actions

- Permissoes: `work_orders:update` para evidencias de OS e `field_location:send` para evidencias genericas de campo.
- Status B-098E + B-EVIDENCIA-INDICE: o manifesto/metadados agora e DURAVEL — gravado na tabela `mobile_evidences` (RLS `ENABLE`+`FORCE` por organizacao; migracao `20261127000000_add_mobile_evidences`), entao sobrevive a reinicio e a publicacao. O upload binario segue em contrato separado (secao abaixo). O repositorio e resolvido por `CORE_SAAS_PERSISTENCE`: `prisma` (producao) grava no banco com RLS forcado; sem isso, em memoria (`src/modules/mobile/mobile-evidence-sync.ts:115-124`).
- Leitura: a evidencia gravada e legivel por OS em `GET /api/v1/work-orders/:workOrderId/evidences` (+ `/:evidenceId/download`), SEM permissao nova — as duas usam `work_orders:read`. Detalhes e codigos em `API_CONTRACTS.md` §3.5.3.
- Request: lote `{ client_batch_id, actions[] }`, cada acao com `client_evidence_id`, `type`, `local_created_at` e `payload`.
- Response: envelope em `data` com `summary`, `accepted`, `rejected`, `conflicts` e `already_applied`.
- Idempotencia: tenant resolvido do ator + usuario do ator + `client_evidence_id`.

Tipos implementados:

- `evidence.work_order_photo`
- `evidence.work_order_signature`
- `evidence.work_order_observation`
- `evidence.field_photo`
- `evidence.field_signature`
- `evidence.field_observation`

Request:

```json
{
  "client_batch_id": "batch-evidence-1",
  "actions": [
    {
      "client_evidence_id": "evidence-local-1",
      "type": "evidence.work_order_photo",
      "local_created_at": "2026-06-15T12:00:00.000Z",
      "payload": {
        "work_order_id": "server-work-order-id",
        "kind": "photo",
        "file_name": "panel-before.jpg",
        "content_type": "image/jpeg",
        "size_bytes": 245000,
        "sha256": "hash-or-placeholder",
        "caption": "Antes da manutencao",
        "gps": { "lat": -23.55052, "lng": -46.633308, "accuracy_m": 18 }
      }
    }
  ]
}
```

Regras obrigatorias:

- `tenant_id`/`tenantId` de body ou payload e RETIRADO em silencio, em todos os niveis, nao decide tenant e nao participa do fingerprint; desde o B-EVIDENCIA-INDICE a retirada nao diferencia maiusculas e pega tambem `tenant-id` e `tenantid` (`^tenant[_-]?id$`).
- lote maximo de 50 acoes.
- fotos e assinaturas aceitam apenas `image/jpeg` ou `image/png`, com limite declarado de 10 MB.
- chaves de metadado rejeitadas com `400 unsafe_payload` (lista MAIOR desde o B-EVIDENCIA-INDICE; sem diferenciar maiusculas e em QUALQUER nivel — objeto dentro de objeto, objeto dentro de array): o nome da chave que casa com `^(token|access[_-]?token|refresh[_-]?token|authorization|bearer|password|secret|bucket|storage[_-]?key|file[_-]?url|absolute[_-]?path|local[_-]?path|path|base64|file[_-]?data)$`. As 23 formas provadas por execucao: `token`, `access_token`, `accesstoken`, `refresh_token`, `refreshToken`, `authorization`, `Bearer`, `password`, `secret`, `bucket`, `storage_key`, `storagekey`, `storage-key`, `file_url`, `fileUrl`, `absolute_path`, `absolutePath`, `local_path`, `localpath`, `path`, `PATH`, `base64`, `file_data`. O banco repete a MESMA expressao, acrescida do par da organizacao, no `CHECK` `mobile_evidences_metadata_keys_chk` — a garantia vale para qualquer escritor de amanha (outro modulo, SQL manual, roteiro de religar fotos), nao so para o filtro do servico. Residual declarado: o `CHECK` barra NOMES de chave exatos; nao barra nome fora da lista (`x_token`, `senha`) nem segredo escrito dentro de um VALOR de texto. O contrato registra metadados, nao arquivo.
- tetos (B-EVIDENCIA-INDICE; o MESMO numero no servico e no banco): metadado de ate **16384 bytes** (16 KB) — no servico, bytes UTF-8 do `JSON.stringify` compacto (`MOBILE_EVIDENCE_METADATA_MAX_BYTES = 16384`); no banco, `octet_length("metadata"::text) <= 16384` no `CHECK` `mobile_evidences_metadata_chk`. O servico mede o JSON compacto e o banco o texto do JSONB, que e igual ou maior: na FAIXA entre as duas medidas o servico aceita e o banco recusa, e a recusa sai como `metadata_too_large` pela via do SQLSTATE. `client_evidence_id` de ate **255** caracteres (`CHECK (char_length("client_evidence_id") BETWEEN 1 AND 255)`).
- reenvio identico retorna `already_applied`; payload diferente com o mesmo ID retorna `idempotency_payload_mismatch`.
- reasons novos POR ACAO, dentro do lote 200 `partial` (B-EVIDENCIA-INDICE): `400 metadata_too_large` (metadado acima de 16384 bytes), `400 metadata_not_storable` (o banco recusou o metadado por outro motivo de dado — por exemplo o caractere nulo U+0000, que o JSONB nao guarda), `400 invalid_client_evidence_id` (codigo com mais de 255 caracteres) e `403 user_required` (o ator nao tem linha em `users` naquela organizacao; o reason ja existia para o ator sem usuario, novo e o caminho por acao, sem 500).
- erro de infraestrutura: a REQUISICAO INTEIRA responde `503 SERVICE_UNAVAILABLE / evidence_index_unavailable` quando o indice esta indisponivel; o app preserva o metadado na fila e reenvia.
- erro de DADO do banco nunca e 503 e nunca e `accepted`: o repositorio classifica pelo SQLSTATE e pelo NOME da restricao, nunca pelo texto da mensagem (`23514` em `mobile_evidences_metadata_chk` → `metadata_too_large`; qualquer outro `23514`, ou SQLSTATE da classe `22` como `22P05` → `metadata_not_storable`); so conexao, timeout, serializacao e erro nao reconhecido relancam para o 503. As demais acoes do lote seguem.
- lacunas que seguem: antivirus real (`P-O6R-B07B-SCANNER-AV-REAL`); trilha de auditoria duravel (os eventos `evidence.upload.*` continuam so em memoria — `P-EVIDENCIA-TRILHA-EM-MEMORIA`); leitura da evidencia de escopo `field`, sem OS (`P-EVIDENCIA-CAMPO-SEM-LEITOR`); tela (`P-EVIDENCIA-SEM-TELA`); lista por OS sem paginacao (`P-EVIDENCIA-LISTA-SEM-PAGINACAO`). A persistencia duravel do metadado, que era lacuna do B-098E, FECHA no B-EVIDENCIA-INDICE.

### POST /api/v1/mobile/evidence-uploads

- Permissoes: `work_orders:update` ou `field_location:send`.
- Status B-108: parcial endurecido; upload multipart local/dev apos metadata sync, com provider local protegido, scanner testavel e auditoria segura sem expor storage interno.
- Request: `multipart/form-data`.
- Campos obrigatorios: `evidence_id`, `client_evidence_id`, `sha256`, `size_bytes` e arquivo `file`.
- Campos opcionais: `work_order_id`, `content_type`.
- Response: envelope `{ data }` com `contract`, `evidence_id`, `file_id` opaco, `status`, `size_bytes`, `mime_type`, aliases legados `content_type`/`sha256`, `checksum_sha256` e `uploaded_at`.

Regras obrigatorias:

- tenant resolvido pelo ator autenticado; `tenant_id` do form e ignorado.
- `evidence_id` deve pertencer ao tenant autenticado e ao `client_evidence_id` (`evidence:{tenant_id}:{client_evidence_id}`).
- somente `image/jpeg` e `image/png`.
- limite de 10 MB.
- backend calcula SHA-256 do arquivo e rejeita `sha256_mismatch`.
- scanner default Noop permite desenvolvimento/teste; fakes cobrem limpo, infectado e falha.
- `status=stored` permite marcar upload como sincronizado; `rejected`, `scan_failed` e `pending_review` devem preservar evidencia local no app.
- erros seguros: `evidence_rejected` para arquivo recusado pelo scanner, `evidence_scan_failed` para scanner indisponivel e `evidence_storage_unavailable` para storage indisponivel, producao sem S3 duravel (B-EVIDENCIA-DURAVEL) ou falha do banco ao ligar o arquivo a linha (B-EVIDENCIA-INDICE); em todos o app preserva a foto e reenvia.
- reasons novos (B-EVIDENCIA-INDICE): `409 MOBILE_EVIDENCE_CONFLICT / evidence_file_already_stored` quando a linha ja esta `stored` com SHA-256 DIFERENTE do arquivo enviado, e `409 MOBILE_EVIDENCE_CONFLICT / evidence_file_not_expected` quando a evidencia nao espera arquivo (observacao). No reenvio do arquivo JA guardado com o MESMO SHA-256 a rota responde **201 `stored` com os dados da LINHA** — zero objeto novo, zero dobra. O ramo do reenvio entra DEPOIS do portao e do antivirus e ANTES do `provider.save`, entao o antivirus roda em todo envio, inclusive no reenvio.
- leitura: a evidencia guardada e lida por OS em `GET /api/v1/work-orders/:workOrderId/evidences` e `GET /api/v1/work-orders/:workOrderId/evidences/:evidenceId/download` (binario por stream no servidor, `attachment` + `nosniff`, SEM URL assinada), as duas sob `work_orders:read` — SEM permissao nova. Detalhes e codigos em `API_CONTRACTS.md` §3.5.3.
- resposta nunca retorna caminho fisico, `local_path`, `path`, bucket, storage key local, URL publica, token ou conteudo binario.
- auditoria B-108 registra `evidence.upload.accepted`, `evidence.upload.rejected`, `evidence.upload.scan_failed`, `evidence.upload.storage_failed` (B-EVIDENCIA-DURAVEL: o storage falhou ao gravar; a resposta e 503 `evidence_storage_unavailable`) e `evidence.upload.stored` com metadata sanitizada. O B-EVIDENCIA-INDICE acrescenta 3 eventos a uniao `EvidenceAuditAction`: `evidence.upload.index_failed` (o banco falhou ao ligar o arquivo a linha), `evidence.upload.replayed` (o reenvio atendido pela linha, sem objeto novo) e `evidence.upload.orphan_object` (o objeto que sobra quando a limpeza "melhor esforco" falha). Nenhum carrega chave, bucket nem caminho.
- lacunas que seguem: presigned URL/storage externo, antivirus real (`P-O6R-B07B-SCANNER-AV-REAL`) e retencao definitiva. A persistencia duravel em banco do indice da evidencia e o download protegido final, que eram lacunas do B-108, FECHAM no B-EVIDENCIA-INDICE.

### POST /api/v1/mobile/field-locations

- Permissao: `field_location:send`.
- Status B-106: parcial avancado; adapter GPS nativo real conectado ao `DeviceLocationProvider` com `geolocator`, permissao when-in-use e opt-in explicito.
- Request: evento unico, nao batch replay. Campos aceitos: `latitude`, `longitude`, `accuracyMeters`, `headingDegrees`, `speedMetersPerSecond`, `batteryLevel`, `recordedAt` e `metadata` controlada.
- Response: envelope `{ data }` do contrato backend de Field Location.
- Offline: Flutter armazena eventos em `field_location_events` e tenta reenviar antes de Work Orders, Checklists, Evidence e RDV.

Regras obrigatorias B-106:

- tenant resolvido pelo ator autenticado; app nao envia `tenant_id` ou `tenantId`.
- `work_order_id` so entra em `metadata` quando existe ID de servidor; `work_order_local_id` pode seguir como correlacao local.
- payload real nao inclui token, `Authorization`, `Bearer`, `accessToken`, `refreshToken`, `base64`, `file_data`, `local_path` ou `path`.
- antes de pedir permissao nativa, o app exige aceite explicito do texto de captura manual.
- a localizacao so e capturada quando o usuario toca em `Enviar localizacao agora`.
- o provider real chama apenas `getCurrentPosition` com timeout seguro.
- nao ha background tracking, stream continuo, timer de coleta, envio silencioso, captura ao abrir tela ou captura no `AutoSyncCoordinator`.
- lacunas B-106: geofencing, roteirizacao, provider externo de mapa se aprovado, approval real, conflitos manuais avancados, hardening final de evidencias/storage e piloto Android fisico.

### GET /api/v1/expense-policies

- Permissao: `expense_report:read` ou `expense_policy:manage`.
- Request: filtros opcionais por versao/status.
- Response: politicas versionadas, limites, categorias e regras.
- Erros: 401, 403.
- Idempotencia: leitura.
- Offline: app usa cache por `policy_version`.
- Evento/auditoria: nenhum por leitura comum.

### GET /api/v1/expense-categories

- Permissao: `expense_report:read`.
- Request: filtros opcionais por ativo.
- Response: categorias habilitadas, limites e exigencia de recibo.
- Erros: 401, 403.
- Idempotencia: leitura.
- Offline: cache local versionado.
- Evento/auditoria: nenhum por leitura comum.

### GET /api/v1/expense-reports

- Permissao: `expense_report:read` ou `expense_report:read_all`.
- Request: filtros por status, periodo, funcionario, OS, projeto e centro de custo.
- Response: lista paginada de Prestações de Contas permitidas.
- Erros: 401, 403.
- Idempotencia: leitura.
- Offline: app exibe cache local e marca frescor.
- Evento/auditoria: opcional para leitura sensivel.

### POST /api/v1/expense-reports

- Permissao: `expense_report:create`.
- Request: dados da Prestação de Contas, `policy_version`, origem operacional e `client_action_id` quando vindo do app.
- Response: Prestação de Contas criada com `id` e status.
- Erros: 400, 401, 403, 409, 422.
- Idempotencia: por `tenant_id` + `client_action_id`, quando enviado.
- Offline: criado localmente e enviado pela sync queue.
- Evento/auditoria: `expense_report.created`.

### GET /api/v1/expense-reports/:id

- Permissao: `expense_report:read` ou `expense_report:read_all`.
- Request: `id` na rota.
- Response: Prestação de Contas completa, itens, recibos permitidos, totais e timeline.
- Erros: 401, 403, 404.
- Idempotencia: leitura.
- Offline: app usa detalhe local.
- Evento/auditoria: opcional para leitura sensivel.

### PATCH /api/v1/expense-reports/:id

- Permissao: `expense_report:update`.
- Request: campos editaveis em `draft` ou `returned`.
- Response: Prestação de Contas atualizada e nova versao.
- Erros: 400, 401, 403, 404, 409, 422.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: entra na sync queue.
- Evento/auditoria: `expense_report.updated`.

### POST /api/v1/expense-reports/:id/items

- Permissao: `expense_report:update`.
- Request: categoria, data, valor, cidade, estabelecimento, observacao e metadados locais.
- Response: item criado.
- Erros: 400, 401, 403, 404, 409, 422.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: entra na sync queue.
- Evento/auditoria: `expense_item.created`.

### PATCH /api/v1/expense-items/:id

- Permissao: `expense_report:update`.
- Request: campos editaveis do item.
- Response: item atualizado e recalculo de totais.
- Erros: 400, 401, 403, 404, 409, 422.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: entra na sync queue.
- Evento/auditoria: `expense_item.updated`.

### DELETE /api/v1/expense-items/:id

- Permissao: `expense_report:update`.
- Request: `id` na rota.
- Response: confirmacao e totais recalculados.
- Erros: 401, 403, 404, 409.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: tombstone local na sync queue.
- Evento/auditoria: `expense_item.deleted`.

### POST /api/v1/expense-items/:id/receipts

- Permissao: `receipt:attach`.
- Request: metadados do recibo, hash, mime type, tamanho, OCR revisado e referencia de upload.
- Response: recibo registrado, status de upload e candidatos de duplicidade.
- Erros: 400, 401, 403, 404, 409, 413, 415, 422.
- Idempotencia: por hash + `client_action_id`.
- Offline: arquivo fica local, metadados entram na fila.
- Evento/auditoria: `expense_item.receipt_attached`.

### POST /api/v1/expense-reports/:id/submit

- Permissao: `expense_report:submit`.
- Request: confirmacao, justificativas de excecao e `client_action_id` quando mobile.
- Response: status `submitted` ou violacoes bloqueantes.
- Erros: 400, 401, 403, 404, 409, 422.
- Idempotencia: por `client_action_id`.
- Offline: pode ficar pendente, mas backend revalida antes de aceitar.
- Evento/auditoria: `expense_report.submitted`.

### POST /api/v1/expense-reports/:id/approve-manager

- Permissao: `expense_report:approve_operational`.
- Request: decisao, comentario e override limitado quando permitido.
- Response: status `approved_manager` ou proxima etapa.
- Erros: 401, 403, 404, 409, 422.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: normalmente exige online; se permitido, entra na fila e pode conflitar.
- Evento/auditoria: `expense_report.approved_manager`.

### POST /api/v1/expense-reports/:id/approve-finance

- Permissao: `expense_report:approve_finance`.
- Request: validacao financeira, glosas, comentario e resultado.
- Response: status `approved_finance`.
- Erros: 401, 403, 404, 409, 422.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: normalmente exige online.
- Evento/auditoria: `expense_report.approved_finance`.

### POST /api/v1/expense-reports/:id/return

- Permissao: `expense_report:return`.
- Request: motivo obrigatorio e campos solicitados para correcao.
- Response: status `returned`.
- Erros: 400, 401, 403, 404, 409.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: normalmente exige online.
- Evento/auditoria: `expense_report.returned`.

### POST /api/v1/expense-reports/:id/reject

- Permissao: `expense_report:reject`.
- Request: motivo obrigatorio.
- Response: status `rejected`.
- Erros: 400, 401, 403, 404, 409.
- Idempotencia: por `client_action_id` quando mobile.
- Offline: normalmente exige online.
- Evento/auditoria: `expense_report.rejected`.

### POST/PATCH /api/v1/expense-reports/:id/payment

- Permissao: `expense_report:pay`.
- Request: agendamento, valor, tipo de resultado e referencia financeira futura.
- Response: status `scheduled_for_payment` ou `paid`.
- Erros: 400, 401, 403, 404, 409, 422.
- Idempotencia: por `client_action_id` ou chave financeira.
- Offline: fora do fluxo offline principal.
- Evento/auditoria: `expense_report.payment_scheduled` ou `expense_report.paid`.

## Eventos assincronos

Todo evento deve conter `tenant_id`, `event_id`, `occurred_at`, `actor_id`, `aggregate_id`, `idempotency_key`, `source` e payload sanitizado.

| Evento | Origem | Consumidores futuros |
| --- | --- | --- |
| `expense_report.created` | API/sync mobile | audit, notifications, analytics |
| `expense_item.created` | API/sync mobile | audit, policy engine |
| `expense_item.receipt_attached` | receipt engine | audit, duplicate detector, receipt processor |
| `expense_report.policy_violation_detected` | policy engine | approvals, notifications |
| `expense_report.submitted` | workflow | approvals, notifications, audit |
| `expense_report.returned` | manager/finance | mobile sync, notifications |
| `expense_report.approved_manager` | manager | finance, notifications |
| `expense_report.approved_finance` | finance | payment/export, audit |
| `expense_report.rejected` | manager/finance | notifications, audit |
| `expense_report.payment_scheduled` | finance | finance, notifications |
| `expense_report.paid` | finance | audit, analytics, accounting future |
| `expense_policy.changed` | tenant admin | mobile bootstrap cache, audit |
| `expense_report.synced_from_mobile` | sync ingest | audit, conflict monitor |

Relacao futura com comissoes: eventos podem ser consumidos no futuro, mas o modulo de Gestao de Despesas nao chama nem bloqueia no motor de comissoes.

## Contrato de conflito

Um conflito deve retornar:

- `client_action_id`;
- `server_id` quando existir;
- `conflict_type`;
- valores locais e remotos relevantes;
- campos seguros para exibicao;
- proxima acao permitida.

O app deve gravar o conflito em fila propria e exigir decisao explicita quando houver risco de perda de dados.

## Erro de infraestrutura e de driver nos syncs (B-SEC-LOG-SANITIZA)

- No ramo genérico, erro de infraestrutura ou de driver sai com mensagem fixa (`Unexpected error.`) nos syncs de ordem de servico, vistoria, evidencia e estoque; a acao continua `rejected`, com `BAD_REQUEST` / `invalid_action`, e o erro de regra de negocio segue com a mensagem dele, limpa de dado de conexao.
- No ramo de erro com forma de rota, a mensagem é a do erro, sem mudança (pendência `P-SYNC-RAMO-DE-ROTA-PASSA-MENSAGEM`).

## Backend Foundation - GD-002

Na fundacao backend inicial, `POST /api/v1/mobile/sync/expense-actions` aceita lote idempotente com estes tipos de acao:

- `expense_report.create`;
- `expense_item.create`;
- `expense_report.submit`.

Cada acao deve conter `client_action_id`, `type` e `payload`. O backend usa o `tenant_id` e o ator do contexto autenticado, nunca o `tenant_id` enviado no payload, e grava recibo em `mobile_action_receipts`.

Resposta esperada:

```json
{
  "results": [
    {
      "clientActionId": "client-action-1",
      "status": "processed",
      "resultRef": "server-id"
    }
  ]
}
```

Quando a mesma acao for reenviada com o mesmo `client_action_id`, a resposta deve retornar o resultado ja processado sem duplicar Prestação de Contas, item ou submissao.

## B-107 - `work_order.create` no sync mobile

`POST /api/v1/mobile/sync/work-order-actions` passa a aceitar
`work_order.create` alem de `work_order.status_change` e `work_order.assign`.

Payload efetivo de criacao:

```json
{
  "client_id": "wo-local-id",
  "title": "Resumo da OS",
  "description": "Opcional",
  "customer_name": "Cliente",
  "service_address": "Endereco",
  "priority": "low|medium|high|urgent",
  "scheduled_at": "ISO opcional",
  "metadata": {
    "source": "mobile_local_create"
  }
}
```

O tenant vem do ator autenticado. Campos de tenant, token, Authorization,
Bearer, path, base64, `file_data` e `local_path` nao sao usados nem devolvidos
em conflito. A idempotencia usa tenant + usuario + `client_action_id`.
`accepted` e `already_applied` retornam `work_order_id`/`server_state.id`, que o
Flutter grava como `serverId`.

O replay ocorre em duas fases: primeiro `work_order.create`; depois as acoes de
status que receberam o `server_id`. Resposta de criacao sem referencia remota
vira `MISSING_RESULT_REF`, sem falso sucesso.

Conflitos permanecem fora do replay automatico ate decisao manual. Approval
real e `work_order.evidence_attach` continuam fora do escopo B-107.

## B-109 - Compatibilidade de estados de aprovacao

O B-109 nao adiciona envio de decisao ao replay mobile. A compatibilidade
adicionada e somente de leitura/estado:

- `pending_approval`
- `approved`
- `rejected`

O parser Flutter usa allowlist e mantem `safe_message` para rejeicao. Um payload
de decisao futuro pode conter apenas `note` na aprovacao ou `reason` na
reprovacao. Tenant e identidade continuam resolvidos pelo contexto autenticado,
sem `tenant_id`, token, Authorization, path, storage key, bucket, base64,
`file_data` ou `local_path`.

## D1 - Selecao de viatura/equipe na atribuicao de OS

A acao `work_order.assign` do
`POST /api/v1/mobile/sync/work-order-actions` passa a aceitar dois campos
opcionais no payload, alem dos ja existentes:

- `vehicle_id?`: referencia a viatura cadastrada (mesmo tenant).
- `team_id?`: referencia a equipe cadastrada (mesmo tenant).

Payload efetivo de atribuicao:

```json
{
  "work_order_id": "server-work-order-id",
  "operator_id": "operator-uuid",
  "user_id": "user-uuid-opcional",
  "vehicle_id": "vehicle-uuid-opcional",
  "team_id": "team-uuid-opcional",
  "message": "Atribuido no app mobile."
}
```

Regras D1 (aditivas, sem quebrar B-098B/B-107):

- `vehicle_id`/`team_id` sao opcionais. Quando ausentes, a atribuicao
  operador/usuario existente permanece exatamente igual.
- Quando presentes, o backend valida cada referencia com os mesmos resolvers
  tenant-scoped do B1 (`resolveVehicle`/`resolveTeam`). Uma id inexistente ou de
  outra organizacao resolve para "nao encontrado" e retorna
  `400 WORK_ORDER_INVALID` com `reason` `invalid_vehicle_reference` ou
  `invalid_team_reference`.
- Referencias validas gravam os FKs `vehicle_id`/`team_id` da OS (criados no B1),
  visiveis no detalhe da OS via `links.vehicle`/`links.team` (C2).
- Permissao inalterada: `work_orders:assign` (decisao D-009).
- Idempotencia, tenant resolvido pelo ator, limite de lote e regras de conflito
  permanecem as do contrato base. `tenant_id` de body/payload continua ignorado.
- A mesma leitura vale na rota REST `POST /api/v1/work-orders/:id/assign`, que
  aceita `vehicleId`/`teamId` (ou `vehicle_id`/`team_id`) no corpo.
- Versao do contrato de sync de OS: `2026-07-07.d1`.
