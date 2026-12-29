import 'package:dio/dio.dart';

import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../domain/checklist_comparison.dart';
import '../domain/checklist_models.dart';
import '../domain/yard_entry_photo.dart';
import '../domain/yard_process_models.dart';

class YardChecklistAvailability {
  const YardChecklistAvailability({
    required this.processId,
    required this.template,
    required this.schema,
    this.stateRunId,
    this.stateStatus,
    this.photoRequirements,
  });

  /// B-FECHA-VISTORIA-FOTOS — as posições de foto da entrada, na ordem do
  /// servidor. Nulo: a resposta não trouxe a lista (o que está guardado fica).
  final List<YardPhotoRequirement>? photoRequirements;

  final String processId;
  final MobileChecklistTemplate template;
  final MobileChecklistSchema schema;

  /// B-LEG-M02-10c — `state.run_id` do contrato 03a
  /// (`mobile_yard_checklist_availability`): a run CORRENTE da fase, ou null
  /// quando o processo ainda não tem vistoria (`not_started`). Depois que a
  /// gestão reabre (Q6=A), é o id da sucessora que o campo deve adotar.
  final String? stateRunId;

  /// B-LEG-M02-10c — `state.status` do contrato 03a: `not_started` ou o status
  /// da run corrente (`in_progress`, `completed`, ...).
  final String? stateStatus;
}

/// B-LEG-M02-10c — recibo de criar/ADOTAR a run de pátio pelo replay durável
/// do contrato `checklist_yard_run_create@2026-12-05.b-leg-m02-03a`. O campo
/// nunca reabre vistoria (Q6=A): quando a gestão já reabriu, o servidor manda
/// `yard_checklist_already_active` + `adopt_existing_run_and_continue` com o
/// `server_id` da sucessora, e o recibo sai com [adopted] = true.
class YardRunCreateOutcome {
  const YardRunCreateOutcome({
    required this.serverRunId,
    this.adopted = false,
    this.reopenedFromRunId,
    this.reopenReason,
  });

  /// server_run_id da run criada, repetida (replay) ou adotada.
  final String serverRunId;

  /// true quando a run já existia no servidor (adoção da sucessora da gestão).
  final bool adopted;

  /// `reopenedFromRunId` do DTO da run (`server_state.run`), quando presente:
  /// a cadeia de versões da correção, sem rota nova.
  final String? reopenedFromRunId;

  /// `reopenReason` do DTO da run: o motivo declarado pela gestão ao reabrir.
  final String? reopenReason;
}

/// B-LEG-M02-10c — conflito TERMINAL ou reenviável do replay de criação, com a
/// orientação literal do contrato (`next_action`) para a resolução manual.
final class YardRunConflict implements Exception {
  const YardRunConflict({
    required this.conflictType,
    required this.nextAction,
    required this.retriable,
    this.serverRunId,
  });

  final String conflictType;
  final String nextAction;
  final bool retriable;
  final String? serverRunId;

  @override
  String toString() => 'YardRunConflict($conflictType)';
}

/// B-LEG-M02-10c — leitura/adoção da sucessora que os contratos 03a/10a já
/// devolvem. Interface SEPARADA de [YardChecklistRemoteApi] de propósito: os
/// fakes mergeados da 03b/03c implementam aquela e não podem quebrar.
abstract class YardCorrectionRemoteApi {
  Future<YardRunCreateOutcome> createOrAdoptYardRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());

  /// B-LEG-M02-04b — mesmo recibo de criar/ADOTAR, para a run de SAÍDA.
  Future<YardRunCreateOutcome> createOrAdoptYardExitRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());
}

/// Run pré-criada pelo despacho (D-CHK-DISPATCH-CREATE) baixada pelo guincheiro.
/// Só o essencial para vincular a run local ao server_run_id e desambiguar por
/// checklist vigente. NÃO expõe client_run_key (o backend não o devolve).
class RemoteChecklistRun {
  const RemoteChecklistRun({
    required this.id,
    required this.checklistId,
    this.status,
    this.relatedEntityType,
    this.relatedEntityId,
    this.kind = MobileChecklistRunKind.collection,
  });

  /// server_run_id — o id da run no servidor (alvo do multipart e do sync).
  final String id;

  /// templateId do backend = checklistId no app.
  final String checklistId;
  final String? status;
  final String? relatedEntityType;
  final String? relatedEntityId;

  /// B-SAN3-14 — a fase declarada pelo servidor (`role`, via
  /// [MobileChecklistRunKind.fromServerRole]). Servidor que não a manda
  /// (anterior ao bloco) deixa tudo como coleta legada.
  final MobileChecklistRunKind kind;
}

abstract class YardChecklistRemoteApi {
  Future<YardChecklistAvailability> fetchYardAvailability(String processId) =>
      Future.error(const ApiNetworkError());

  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());

  /// B-LEG-M02-04b — a disponibilidade da vistoria de SAÍDA
  /// (`?phase=exit`), mesmo contrato da entrada.
  Future<YardChecklistAvailability> fetchYardExitAvailability(
    String processId,
  ) => Future.error(const ApiNetworkError());

  /// B-LEG-M02-04b — comparação entrada × saída lida do servidor.
  Future<YardExitComparison> fetchYardExitComparison(String processId) =>
      Future.error(const ApiNetworkError());

  /// B-LEG-M02-04b — criação da run de SAÍDA (`phase=exit`).
  Future<String> createYardExitRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());

  /// B-LEG-M02-03c — a lista estreita de custódias do pátio (03c-0).
  Future<YardProcessPage> fetchYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) => Future.error(const ApiNetworkError());
}

abstract class ChecklistRemoteApi {
  Future<List<MobileChecklistTemplate>> fetchAvailableChecklists({
    required String tenantId,
    String? workOrderId,
  });

  /// Baixa a(s) run(s) pré-criada(s) de uma OS (despacho cria, guincheiro
  /// responde). Lista vazia PODE significar falha de provisão, não só ausência
  /// — o chamador trata os dois casos (estado "aguardando despacho").
  Future<List<RemoteChecklistRun>> fetchRunsForWorkOrder(
    String workOrderId, {
    String? checklistId,
  });
  Future<MobileChecklistSchema> fetchChecklistRender(String checklistId);
  Future<String> createRun({
    required String checklistId,
    required String workOrderId,
    required String tenantId,
    required String userId,
  });
  Future<void> patchRun({
    required String runId,
    required Map<String, Object?> answers,
  });
  Future<void> completeRun(String runId);
  Future<void> createMarker({
    required String runId,
    required String type,
    String? label,
    String? description,
    String? positionLabel,
  });
  Future<void> createDivergence({
    required String runId,
    required String description,
  });
  Future<void> acknowledge({
    required String runId,
    required String acknowledgedByName,
    required String acknowledgedByRole,
  });
  Future<void> attachMetadata({
    required String runId,
    required String fieldId,
    required String fileName,
    required String mimeType,
    required int sizeBytes,
    String? checksum,
  });
}

// Safe stub — used when backend is not yet connected.
// Never throws with sensitive info; always returns ApiNetworkError.
class PendingBackendChecklistRemoteApi implements ChecklistRemoteApi {
  const PendingBackendChecklistRemoteApi();

  @override
  Future<List<MobileChecklistTemplate>> fetchAvailableChecklists({
    required String tenantId,
    String? workOrderId,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<List<RemoteChecklistRun>> fetchRunsForWorkOrder(
    String workOrderId, {
    String? checklistId,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<MobileChecklistSchema> fetchChecklistRender(String checklistId) =>
      Future.error(const ApiNetworkError());

  @override
  Future<String> createRun({
    required String checklistId,
    required String workOrderId,
    required String tenantId,
    required String userId,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> patchRun({
    required String runId,
    required Map<String, Object?> answers,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> completeRun(String runId) =>
      Future.error(const ApiNetworkError());

  @override
  Future<void> createMarker({
    required String runId,
    required String type,
    String? label,
    String? description,
    String? positionLabel,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> createDivergence({
    required String runId,
    required String description,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> acknowledge({
    required String runId,
    required String acknowledgedByName,
    required String acknowledgedByRole,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> attachMetadata({
    required String runId,
    required String fieldId,
    required String fileName,
    required String mimeType,
    required int sizeBytes,
    String? checksum,
  }) => Future.error(const ApiNetworkError());

  Future<YardProcessPage> fetchYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) => Future.error(const ApiNetworkError());
}

// Real Dio implementation — requires an authenticated Dio client.
class DioChecklistRemoteApi
    implements
        ChecklistRemoteApi,
        YardChecklistRemoteApi,
        YardCorrectionRemoteApi {
  DioChecklistRemoteApi(this._client);

  final Dio _client;

  @override
  Future<YardChecklistAvailability> fetchYardAvailability(String processId) =>
      _fetchYardAvailabilityForPhase(processId, 'entry');

  @override
  Future<YardChecklistAvailability> fetchYardExitAvailability(
    String processId,
  ) => _fetchYardAvailabilityForPhase(processId, 'exit');

  Future<YardChecklistAvailability> _fetchYardAvailabilityForPhase(
    String processId,
    String phase,
  ) async {
    try {
      final response = await _client.get(
        '/api/v1/mobile/yard-checklists/${Uri.encodeComponent(processId)}/available',
        queryParameters: {'phase': phase},
      );
      final body = response.data as Map<String, dynamic>;
      final data = (body['data'] as Map<String, dynamic>?) ?? body;
      final template = data['template'] as Map<String, dynamic>;
      final id = template['id'] as String;
      final version = '${template['version']}';
      final items = (template['items'] as List<dynamic>? ?? const [])
          .cast<Map<String, dynamic>>();
      // B-LEG-M02-10c — o `state` do contrato 03a: a run corrente da fase
      // (depois da reabertura pela gestão, é a sucessora a adotar).
      final state = _asSafeMap(data['state']);
      final stateRunId = (state['run_id'] as String?)?.trim();
      return YardChecklistAvailability(
        processId: data['process_id'] as String,
        template: MobileChecklistTemplate(
          id: id,
          tenantId: '',
          title: template['name'] as String? ?? '',
          isRequired: false,
          schemaVersion: version,
          status: template['status'] as String? ?? '',
        ),
        schema: MobileChecklistSchema(
          id: id,
          checklistId: id,
          version: version,
          title: template['name'] as String? ?? '',
          fields: items.map(_fieldFromJson).toList(growable: false),
        ),
        stateRunId: stateRunId == null || stateRunId.isEmpty
            ? null
            : stateRunId,
        stateStatus: state['status'] as String?,
        photoRequirements: data['photo_requirements'] is List
            ? YardPhotoRequirement.parseList(data['photo_requirements'])
            : null,
      );
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<YardExitComparison> fetchYardExitComparison(String processId) async {
    try {
      final response = await _client.get(
        '/api/v1/impound-processes/${Uri.encodeComponent(processId)}/yard-checklist-comparison',
      );
      final body = response.data as Map<String, dynamic>;
      final data = (body['data'] as Map<String, dynamic>?) ?? body;
      return YardExitComparison.fromJson(data, processId: processId);
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  Map<String, dynamic> _asSafeMap(Object? value) {
    if (value is Map<String, dynamic>) return value;
    if (value is Map) return Map<String, dynamic>.from(value);
    return const {};
  }

  @override
  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) async {
    // B-LEG-M02-10c — mesma chamada do rico `createOrAdoptYardRun`; o
    // conflito que não é adoção preserva o contrato antigo (ApiConflictError).
    try {
      final outcome = await createOrAdoptYardRun(
        processId: processId,
        clientActionId: clientActionId,
      );
      return outcome.serverRunId;
    } on YardRunConflict {
      throw const ApiConflictError();
    }
  }

  @override
  Future<String> createYardExitRun({
    required String processId,
    required String clientActionId,
  }) async {
    try {
      final outcome = await createOrAdoptYardExitRun(
        processId: processId,
        clientActionId: clientActionId,
      );
      return outcome.serverRunId;
    } on YardRunConflict {
      throw const ApiConflictError();
    }
  }

  @override
  Future<YardRunCreateOutcome> createOrAdoptYardRun({
    required String processId,
    required String clientActionId,
  }) => _createOrAdoptYardRunForPhase(processId, clientActionId, 'entry');

  @override
  Future<YardRunCreateOutcome> createOrAdoptYardExitRun({
    required String processId,
    required String clientActionId,
  }) => _createOrAdoptYardRunForPhase(processId, clientActionId, 'exit');

  Future<YardRunCreateOutcome> _createOrAdoptYardRunForPhase(
    String processId,
    String clientActionId,
    String phase,
  ) async {
    try {
      final response = await _client.post(
        '/api/v1/mobile/sync/checklist-actions',
        data: {
          'client_batch_id': 'yard-$clientActionId',
          'actions': [
            {
              'client_action_id': clientActionId,
              'type': 'checklist.yard_run_create',
              'local_created_at': DateTime.now().toUtc().toIso8601String(),
              'payload': {'process_id': processId, 'phase': phase},
            },
          ],
        },
      );
      final body = response.data as Map<String, dynamic>;
      final data = (body['data'] as Map<String, dynamic>?) ?? body;
      for (final key in ['accepted', 'already_applied']) {
        final entries = data[key] as List<dynamic>? ?? const [];
        if (entries.isEmpty) continue;
        final receipt = entries.first as Map<String, dynamic>;
        final id = receipt['server_run_id'];
        if (id is String && id.isNotEmpty) {
          // O recibo traz `server_state.run` (toChecklistRunDto): a cadeia da
          // correção e o motivo da gestão chegam aqui, sem rota nova.
          final runState = _asSafeMap(
            _asSafeMap(receipt['server_state'])['run'],
          );
          final reopenedFrom =
              (runState['reopenedFromRunId'] ??
                      runState['reopened_from_run_id'])
                  as String?;
          final reason =
              (runState['reopenReason'] ?? runState['reopen_reason'])
                  as String?;
          return YardRunCreateOutcome(
            serverRunId: id,
            reopenedFromRunId: reopenedFrom,
            reopenReason: reason,
          );
        }
      }
      final conflicts = (data['conflicts'] as List<dynamic>? ?? const [])
          .cast<Map<String, dynamic>>();
      if (conflicts.isNotEmpty) {
        final conflict = _asSafeMap(conflicts.first['conflict']);
        final conflictType = conflict['conflict_type'] as String? ?? '';
        final nextAction = conflict['next_action'] as String? ?? '';
        final serverId = (conflict['server_id'] as String?)?.trim();
        // Contrato 03a: `yard_checklist_already_active` +
        // `adopt_existing_run_and_continue` = o app ADOTA a run que existe.
        if (conflictType == 'yard_checklist_already_active' &&
            nextAction == 'adopt_existing_run_and_continue' &&
            serverId != null &&
            serverId.isNotEmpty) {
          return YardRunCreateOutcome(serverRunId: serverId, adopted: true);
        }
        throw YardRunConflict(
          conflictType: conflictType,
          nextAction: nextAction,
          retriable: conflict['retriable'] != false,
          serverRunId: serverId == null || serverId.isEmpty ? null : serverId,
        );
      }
      throw const ApiServerError(statusCode: 502);
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<YardProcessPage> fetchYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) async {
    try {
      final params = <String, dynamic>{'limit': limit, 'offset': offset};
      if (status != null) params['status'] = status;
      if (entryInspectionStatuses != null &&
          entryInspectionStatuses.isNotEmpty) {
        params['entry_inspection_status'] = entryInspectionStatuses.join(',');
      }
      if (search != null && search.trim().isNotEmpty) {
        params['search'] = search.trim();
      }
      final response = await _client.get(
        '/api/v1/mobile/yard-processes',
        queryParameters: params,
      );
      final body = response.data as Map<String, dynamic>;
      final data = (body['data'] as Map<String, dynamic>?) ?? body;
      final rawItems = (data['items'] as List<dynamic>? ?? const [])
          .cast<Map<String, dynamic>>();
      final pagination =
          (data['pagination'] as Map<String, dynamic>?) ?? const {};
      return YardProcessPage(
        items: rawItems.map(YardProcessItem.fromJson).toList(growable: false),
        total: (pagination['total'] as num?)?.toInt() ?? rawItems.length,
        limit: (pagination['limit'] as num?)?.toInt() ?? limit,
        offset: (pagination['offset'] as num?)?.toInt() ?? offset,
      );
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  // ── 5 priority endpoints ────────────────────────────────────────────────────

  @override
  Future<List<MobileChecklistTemplate>> fetchAvailableChecklists({
    required String tenantId,
    String? workOrderId,
  }) async {
    try {
      final params = <String, dynamic>{'tenantId': tenantId};
      if (workOrderId != null) params['workOrderId'] = workOrderId;
      final response = await _client.get(
        ChecklistApiEndpoints.available,
        queryParameters: params,
      );
      final body = response.data as Map<String, dynamic>? ?? const {};
      // Tolerant envelope: accept checklists / items / data wrappers.
      final raw =
          body['checklists'] ?? body['items'] ?? body['data'] ?? const [];
      final list = (raw as List<dynamic>).cast<Map<String, dynamic>>();
      return list
          .map((j) => _templateFromRemoteJson(j, fallbackTenantId: tenantId))
          .toList(growable: false);
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<List<RemoteChecklistRun>> fetchRunsForWorkOrder(
    String workOrderId, {
    String? checklistId,
  }) async {
    try {
      final params = <String, dynamic>{'workOrderId': workOrderId};
      if (checklistId != null && checklistId.isNotEmpty) {
        params['checklistId'] = checklistId;
      }
      // B-SAN3-14 (R-A1) — este app entende a fase: pede a lista com `role`
      // e com a vistoria de entrega. Sem o parâmetro, o servidor responde
      // como para o app antigo (sem entrega, sem `role`).
      params['roleAware'] = '1';
      final response = await _client.get(
        ChecklistApiEndpoints.runs(),
        queryParameters: params,
      );
      final body = response.data as Map<String, dynamic>? ?? const {};
      final raw = body['data'] ?? body['runs'] ?? body['items'] ?? const [];
      final list = (raw as List<dynamic>).cast<Map<String, dynamic>>();
      return list.map(_runFromRemoteJson).toList(growable: false);
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<MobileChecklistSchema> fetchChecklistRender(String checklistId) async {
    try {
      final response = await _client.get(
        ChecklistApiEndpoints.checklistRender(checklistId),
      );
      // P-CHK-RENDER-ENVELOPE (CHECKLIST P1) — o backend responde `{ data: {...} }`; sem o desembrulho o
      // _schemaFromJson estourava o cast e o app caía no fallback de SEEDS (nenhum checklist authorado na web
      // renderizava). Tolera também payload sem envelope (contrato antigo/teste).
      final body = response.data as Map<String, dynamic>;
      final payload = (body['data'] as Map<String, dynamic>?) ?? body;
      return _schemaFromJson(payload);
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  // Parser tolerante (camelCase do DTO backend + snake_case defensivo).
  RemoteChecklistRun _runFromRemoteJson(Map<String, dynamic> j) {
    String? strOpt(String camel, String snake) =>
        (j[camel] as String?) ?? (j[snake] as String?);
    return RemoteChecklistRun(
      id: (j['id'] as String?) ?? '',
      checklistId: strOpt('templateId', 'template_id') ?? '',
      status: strOpt('status', 'status'),
      relatedEntityType: strOpt('relatedEntityType', 'related_entity_type'),
      relatedEntityId: strOpt('relatedEntityId', 'related_entity_id'),
      kind: _kindFromRemoteRole(j['role']),
    );
  }

  // B-SAN3-14 — `role` ausente ou nulo é legado (coleta); valor que não é
  // texto é fase desconhecida, nunca palpite.
  MobileChecklistRunKind _kindFromRemoteRole(Object? raw) {
    if (raw == null) return MobileChecklistRunKind.fromServerRole(null);
    if (raw is! String) return MobileChecklistRunKind.unknown;
    return MobileChecklistRunKind.fromServerRole(raw);
  }

  @override
  Future<String> createRun({
    required String checklistId,
    required String workOrderId,
    required String tenantId,
    required String userId,
  }) async {
    try {
      final response = await _client.post(
        ChecklistApiEndpoints.runs(),
        data: {
          'checklistId': checklistId,
          'workOrderId': workOrderId,
          'tenantId': tenantId,
          'userId': userId,
        },
      );
      final body = response.data as Map<String, dynamic>;
      return body['runId'] as String;
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<void> patchRun({
    required String runId,
    required Map<String, Object?> answers,
  }) async {
    try {
      await _client.patch(
        ChecklistApiEndpoints.run(runId),
        data: {'answers': answers},
      );
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<void> completeRun(String runId) async {
    try {
      await _client.post(ChecklistApiEndpoints.completeRun(runId));
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  // ── Remaining endpoints ─────────────────────────────────────────────────────

  @override
  Future<void> createMarker({
    required String runId,
    required String type,
    String? label,
    String? description,
    String? positionLabel,
  }) async {
    try {
      final normalizedLabel = label?.trim();
      final normalizedDescription = description?.trim();
      final normalizedPositionLabel = positionLabel?.trim();
      await _client.post(
        ChecklistApiEndpoints.markers(runId),
        data: {
          'type': type,
          if (normalizedLabel != null && normalizedLabel.isNotEmpty)
            'label': normalizedLabel,
          if (normalizedDescription != null && normalizedDescription.isNotEmpty)
            'description': normalizedDescription,
          if (normalizedPositionLabel != null &&
              normalizedPositionLabel.isNotEmpty)
            'positionLabel': normalizedPositionLabel,
        },
      );
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<void> createDivergence({
    required String runId,
    required String description,
  }) async {
    try {
      await _client.post(
        ChecklistApiEndpoints.divergence(runId),
        data: {'description': description},
      );
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<void> acknowledge({
    required String runId,
    required String acknowledgedByName,
    required String acknowledgedByRole,
  }) async {
    try {
      await _client.post(
        ChecklistApiEndpoints.acknowledgement(runId),
        data: {
          'acknowledgedByName': acknowledgedByName,
          'acknowledgedByRole': acknowledgedByRole,
        },
      );
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  @override
  Future<void> attachMetadata({
    required String runId,
    required String fieldId,
    required String fileName,
    required String mimeType,
    required int sizeBytes,
    String? checksum,
  }) async {
    try {
      final normalizedChecksum = checksum?.trim();
      await _client.post(
        ChecklistApiEndpoints.attachments(runId),
        data: {
          'fieldId': fieldId,
          'fileName': fileName,
          'mimeType': mimeType,
          'sizeBytes': sizeBytes,
          if (normalizedChecksum != null && normalizedChecksum.isNotEmpty)
            'checksum': normalizedChecksum,
        },
      );
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }

  // ── JSON parsers ────────────────────────────────────────────────────────────

  // Tolerant parser: accepts camelCase (backend list DTO) and snake_case
  // (local cache format). Falls back to empty string / safe defaults so the
  // app never crashes on an unexpected field shape.
  MobileChecklistTemplate _templateFromRemoteJson(
    Map<String, dynamic> j, {
    required String fallbackTenantId,
  }) {
    String str(String camel, String snake) =>
        (j[camel] as String?) ?? (j[snake] as String?) ?? '';
    String? strOpt(String camel, String snake) =>
        (j[camel] as String?) ?? (j[snake] as String?);
    bool boolVal(String camel, String snake) =>
        (j[camel] as bool?) ?? (j[snake] as bool?) ?? false;
    return MobileChecklistTemplate(
      id: j['id'] as String,
      tenantId: strOpt('tenantId', 'tenant_id') ?? fallbackTenantId,
      title: str('title', 'title'),
      description: strOpt('description', 'description'),
      isRequired: boolVal('isRequired', 'is_required'),
      schemaVersion: str('schemaVersion', 'schema_version').isEmpty
          ? 'v1'
          : str('schemaVersion', 'schema_version'),
      status: str('status', 'status').isEmpty
          ? 'active'
          : str('status', 'status'),
      linkedWorkOrderType: strOpt(
        'linkedWorkOrderType',
        'linked_work_order_type',
      ),
    );
  }

  // P-CHK-RENDER-ENVELOPE (CHECKLIST P1) — parser alinhado ao shape REAL do GET /mobile/checklists/:id/render:
  // `{ id, name, description, type, version:NUMERO, schema, components }` (sem `checklistId`/`title`). O contrato
  // antigo (`checklistId`/`title`/`version` string) segue tolerado — nunca mais estourar cast e cair nos seeds.
  MobileChecklistSchema _schemaFromJson(Map<String, dynamic> j) =>
      MobileChecklistSchema(
        id: (j['id'] as String?) ?? '',
        checklistId:
            (j['checklistId'] as String?) ?? (j['id'] as String?) ?? '',
        version: '${j['version'] ?? j['schema_version'] ?? '1'}',
        title: (j['title'] as String?) ?? (j['name'] as String?) ?? '',
        instructions:
            (j['instructions'] as String?) ?? (j['description'] as String?),
        // Tolera os DOIS formatos do contrato: `fields` (render) e `components`
        // (builder/admin). Ver mapeamento em _fieldFromJson.
        fields: ((j['fields'] ?? j['components']) as List<dynamic>? ?? const [])
            .map((f) => _fieldFromJson(f as Map<String, dynamic>))
            .toList(growable: false),
      );

  // Aceita tanto o shape `field` quanto `component`:
  //   component.id         -> id
  //   component.type/componentKey -> type
  //   component.label      -> label
  //   component.required   -> required
  //   component.orderIndex -> order
  // Tipo desconhecido vira `unsupported` e o render mostra
  // "Componente não suportado nesta versão do app.".
  MobileChecklistField _fieldFromJson(Map<String, dynamic> j) =>
      MobileChecklistField(
        id: j['id'] as String,
        type: MobileChecklistFieldType.fromApiValue(
          (j['type'] ?? j['componentKey']) as String? ?? 'unsupported',
        ),
        label: (j['label'] as String?) ?? '',
        description: j['description'] as String?,
        required: j['required'] as bool? ?? false,
        order: (j['order'] ?? j['orderIndex']) as int? ?? 0,
        options: (j['options'] as List<dynamic>?)
            ?.map((o) => _optionFromJson(o as Map<String, dynamic>))
            .toList(),
        metadata: (j['metadata'] as Map<String, dynamic>?)?.map(
          (key, value) => MapEntry(key, '$value'),
        ),
      );

  MobileChecklistFieldOption _optionFromJson(Map<String, dynamic> j) =>
      MobileChecklistFieldOption(
        value: j['value'] as String,
        label: j['label'] as String,
        description: j['description'] as String?,
      );
}
