import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:uuid/uuid.dart';

import '../../core/bootstrap/bootstrap_session.dart';
import '../../core/network/api_contracts.dart';
import '../../core/network/connectivity_bridge.dart';
import '../../core/network/connectivity_repository.dart';
import '../../core/network/work_order_api_codec.dart';
import '../../core/permissions/mobile_gates.dart';
import '../../features/checklists/data/checklist_remote_api.dart';
import '../../features/checklists/domain/checklist_models.dart';
import '../../features/checklists/ui/collection_instruments_card.dart';
import '../../features/work_orders/data/work_order_remote_api.dart';
import '../../features/work_orders/domain/field_dispatch_models.dart';
import '../../features/work_orders/domain/tow_intake_draft.dart';
import '../../features/work_orders/domain/work_order_models.dart';

class FieldTowWebError implements Exception {
  const FieldTowWebError(this.message);
  final String message;
  @override
  String toString() => message;
}

Map<String, dynamic> towWebMap(Object? value) =>
    value is Map ? Map<String, dynamic>.from(value) : {};

class FieldTowInspection {
  FieldTowInspection(this.run, this.schema, this.details);
  final RemoteChecklistRun run;
  final MobileChecklistSchema schema;
  final Map<String, dynamic> details;
  bool get pendingAcknowledgement =>
      (towWebMap(details['run'])['status'] ?? run.status) ==
      'pending_acknowledgement';
  bool get closed => const {
    'completed',
    'completed_with_divergence',
    'pending_acknowledgement',
  }.contains(towWebMap(details['run'])['status'] ?? run.status);
  Map<String, dynamic> get answers => {
    if (run.kind == MobileChecklistRunKind.collection &&
        towWebMap(details['collectionInstruments'])['odometerKm'] != null)
      'collection-odometer': towWebMap(
        details['collectionInstruments'],
      )['odometerKm'],
    if (run.kind == MobileChecklistRunKind.collection &&
        towWebMap(details['collectionInstruments'])['fuelLevel'] != null)
      'collection-fuel-level': towWebMap(
        details['collectionInstruments'],
      )['fuelLevel'],
    for (final raw in details['answers'] as List? ?? const [])
      if (raw is Map && raw['componentId'] is String)
        raw['componentId'] as String: raw['value'],
  };
}

/// Online only. No database, browser storage, queue or automatic replay.
/// The shell owns the authenticated client and the lifetime of this instance.
class FieldTowWebApi {
  FieldTowWebApi(this.client, this.connectivity, this.session);
  final Dio client;
  final ConnectivitySource connectivity;
  final BootstrapSession session;
  final _busy = <String>{};
  // Uncertain requests retain their original id until explicitly retried.
  final _requests = <String, Map<String, Object?>>{};

  bool get allowed =>
      session.screenAccess.allows(MobileScreen.workOrders) &&
      session.enabledModules.any((m) => m.id == 'work_orders') &&
      session.permissions.contains('work_orders:read');
  bool get canExecute =>
      allowed &&
      session.enabledModules.any((m) => m.id == 'work_orders') &&
      session.screenAccess.allows(MobileScreen.towExecution) &&
      session.permissions.contains('work_orders:status');
  bool get canReadInspection =>
      allowed &&
      session.screenAccess.allows(MobileScreen.towInspection) &&
      session.enabledModules.any((m) => m.id == 'tenant_checklist') &&
      session.permissions.contains('checklist_runs:read');
  bool get canInspect =>
      allowed &&
      session.screenAccess.allows(MobileScreen.towInspection) &&
      MobileGates.responderChecklist.permite(session);
  bool get canComplete => canExecute && MobileGates.towIntake.permite(session);
  bool get canAcknowledge =>
      canReadInspection &&
      session.permissions.contains('checklist_runs:acknowledge');
  bool get canDecide =>
      allowed &&
      session.enabledModules.any((m) => m.id == 'work_orders') &&
      session.permissions.contains('field_dispatch:update');
  bool get canReadDispatch =>
      allowed && session.permissions.contains('field_dispatch:read');

  void require(bool condition) {
    if (!condition) throw const FieldTowWebError('Sem acesso a esta operação.');
  }

  Future<T> online<T>(Future<T> Function() send) async {
    require(allowed);
    if (await connectivity.fetchCurrent() != NetworkStatus.online) {
      throw const FieldTowWebError('Sem internet. Nada foi enviado.');
    }
    try {
      return await send();
    } on DioException catch (e) {
      throw FieldTowWebError(switch (e.response?.statusCode) {
        401 => 'Sua sessão expirou. Entre novamente.',
        403 => 'Sem acesso a esta operação.',
        404 => 'Esta OS ou vistoria não está mais disponível.',
        409 || 422 => 'O servidor recusou. Atualize e confira os dados.',
        _ =>
          'Não foi possível confirmar. Atualize para conferir antes de tentar novamente.',
      });
    }
  }

  Future<T> exclusive<T>(String target, Future<T> Function() send) async {
    if (!_busy.add(target)) {
      throw const FieldTowWebError(
        'Envio em andamento. Aguarde a confirmação.',
      );
    }
    try {
      return await online(send);
    } finally {
      _busy.remove(target);
    }
  }

  Future<List<WorkOrder>> orders() => online(() async {
    final result = await DioWorkOrderRemoteApi(
      client,
    ).fetchAssignedOpenWorkOrders();
    if (!result.complete) {
      throw const FieldTowWebError(
        'Lista incompleta. Atualize para tentar novamente.',
      );
    }
    return result.orders
        .where((o) => o.serviceType == WorkOrderServiceType.tow)
        .toList();
  });

  Future<WorkOrder> order(String id) =>
      online(() => DioWorkOrderRemoteApi(client).fetchWorkOrder(id));

  Future<List<FieldDispatchSummary>> dispatches() {
    require(canReadDispatch);
    return online(() async {
      // The native dispatch adapter imports offline replay/Drift. Keep only its
      // paginated wire contract here; the domain parser remains shared.
      final items = <FieldDispatchSummary>[];
      const pageSize = 100;
      for (var page = 0; page < 10; page++) {
        final response = await client.get(
          FieldDispatchApiEndpoints.dispatches,
          queryParameters: {'limit': pageSize, 'offset': page * pageSize},
        );
        final body = towWebMap(response.data);
        final data = body['data'] is Map ? towWebMap(body['data']) : body;
        final rows = data['items'] as List? ?? const [];
        for (final row in rows) {
          final item = FieldDispatchSummary.fromJson(row);
          if (item == null) {
            throw const FieldTowWebError(
              'Lista de OS recebidas inválida. Atualize.',
            );
          }
          items.add(item);
        }
        final total = towWebMap(data['pagination'])['total'];
        if (rows.isEmpty || total is num && items.length >= total) return items;
        if (rows.length < pageSize) break;
      }
      throw const FieldTowWebError(
        'Lista de OS recebidas incompleta. Atualize.',
      );
    });
  }

  Future<void> decide(
    FieldDispatchSummary dispatch,
    bool accept,
    String reason,
  ) async {
    require(
      canDecide &&
          dispatch.awaitsDecision &&
          dispatch.operatorUserId == session.user.userId,
    );
    if (!accept &&
        (reason.trim().isEmpty ||
            reason.trim().length > fieldDispatchReasonMaxLength)) {
      throw const FieldTowWebError(
        'Informe o motivo da recusa (até 500 caracteres).',
      );
    }
    await exclusive(
      'os:${dispatch.workOrderId}',
      () => sync(FieldDispatchApiEndpoints.sync, 'field_dispatch_decision', {
        'dispatch_id': dispatch.id,
        'decision': accept ? 'accept' : 'decline',
        'expected_status': dispatch.status,
        if (!accept) 'reason_code': fieldDispatchDeclineReasonCode,
        if (!accept) 'reason_text': reason.trim(),
      }),
    );
  }

  Future<void> changeStatus(
    WorkOrder order,
    WorkOrderStatus next, {
    String? tail,
  }) async {
    require(canExecute && order.status.canTransitionTo(next));
    require(
      {
        WorkOrderStatus.enRoute,
        WorkOrderStatus.arrived,
        WorkOrderStatus.inService,
      }.contains(next),
    );
    if (next == WorkOrderStatus.arrived &&
        order.checkinMode != CheckinMode.exempt &&
        (order.checkinMode == CheckinMode.referenceMissing ||
            tail == null ||
            !RegExp(r'^[A-Za-z0-9]{2}$').hasMatch(tail))) {
      throw const FieldTowWebError(
        'Confirme os dois últimos caracteres da placa no local.',
      );
    }
    await exclusive(
      'os:${order.serverId}',
      () => sync(
        WorkOrderApiEndpoints.mobileWorkOrderSync,
        'work_order.status_change',
        {
          'work_order_id': order.serverId!,
          'status': workOrderStatusNameToApi(next.name),
          if (next == WorkOrderStatus.arrived && tail != null)
            'checkin_confirmation': {'last_digits': tail.toUpperCase()},
        },
      ),
    );
  }

  Future<void> yardArrival(WorkOrder order) async {
    require(canExecute);
    await exclusive(
      'os:${order.serverId}',
      () => sync(
        WorkOrderApiEndpoints.mobileWorkOrderSync,
        WorkOrderSyncActionTypes.yardArrival,
        {'work_order_id': order.serverId!},
      ),
    );
  }

  Future<void> complete(WorkOrder order, TowIntakeDraft draft) async {
    require(
      canComplete && order.status.canTransitionTo(WorkOrderStatus.completed),
    );
    if (!draft.isValid) {
      throw const FieldTowWebError(
        'Preencha todos os campos obrigatórios da pré-entrada.',
      );
    }
    await exclusive(
      'os:${order.serverId}',
      () => sync(
        WorkOrderApiEndpoints.mobileWorkOrderSync,
        WorkOrderSyncActionTypes.towIntake,
        {
          ...draft.toEnqueuePayload(order.serverId!),
          'version': TowIntakeContract.version,
        },
      ),
    );
  }

  Future<List<RemoteChecklistRun>> runs(String id) {
    require(canReadInspection);
    return online(
      () => DioChecklistRemoteApi(client).fetchRunsForWorkOrder(id),
    );
  }

  Future<FieldTowInspection> inspection(RemoteChecklistRun run) {
    require(canReadInspection);
    return online(() async {
      final schema = await DioChecklistRemoteApi(
        client,
      ).fetchChecklistRender(run.checklistId);
      final response = await client.get(
        ChecklistApiEndpoints.comparison(run.id),
      );
      return FieldTowInspection(
        run,
        schema,
        towWebMap(towWebMap(response.data)['data']),
      );
    });
  }

  Future<Map<String, dynamic>> saveAnswer(
    FieldTowInspection inspection,
    MobileChecklistField field,
    Object? value,
  ) async {
    require(canInspect && !inspection.closed);
    return exclusive(
      'run:${inspection.run.id}',
      () => sync(
        ChecklistApiEndpoints.mobileChecklistSync,
        'checklist.item_answer',
        {
          'run_id': inspection.run.id,
          'component_id': field.id,
          'value': value,
          'expected_version': _answerVersion(inspection, field.id),
        },
      ),
    );
  }

  String? _answerVersion(FieldTowInspection inspection, String fieldId) {
    for (final raw in inspection.details['answers'] as List? ?? const []) {
      if (raw is Map &&
          raw['componentId'] == fieldId &&
          raw['updatedAt'] is String) {
        return raw['updatedAt'] as String;
      }
    }
    return null;
  }

  Future<void> completeInspection(
    FieldTowInspection inspection, {
    bool hasDivergence = false,
    String? observation,
  }) async {
    require(
      canInspect &&
          !inspection.closed &&
          session.permissions.contains('checklist_runs:complete'),
    );
    final schema = inspection.run.kind == MobileChecklistRunKind.collection
        ? optionalCollectionInstruments(inspection.schema)
        : inspection.schema;
    final missing = schema.requiredFields.where((field) {
      final value = inspection.answers[field.id];
      if (field.type == MobileChecklistFieldType.damageMap) return false;
      if (field.type == MobileChecklistFieldType.acknowledgement) return false;
      return value == null ||
          value is String && value.trim().isEmpty ||
          value is List && value.isEmpty;
    });
    if (missing.isNotEmpty) {
      throw const FieldTowWebError(
        'Preencha e envie os campos obrigatórios antes de concluir.',
      );
    }
    final divergence =
        hasDivergence ||
        towWebMap(inspection.details['comparison'])['divergence'] == true;
    if (divergence && (observation == null || observation.trim().isEmpty)) {
      throw const FieldTowWebError(
        'Descreva as divergências antes de concluir.',
      );
    }
    await exclusive(
      'run:${inspection.run.id}',
      () => sync(
        ChecklistApiEndpoints.mobileChecklistSync,
        'checklist.complete',
        {
          'run_id': inspection.run.id,
          'has_divergence': divergence,
          if (observation != null) 'observation': observation.trim(),
        },
      ),
    );
  }

  Future<String> upload(
    FieldTowInspection inspection,
    String fieldId,
    Uint8List bytes,
    String mime, {
    Map<String, String> metadata = const {},
    bool acknowledgementSignature = false,
  }) async {
    require(
      acknowledgementSignature
          ? canAcknowledge && inspection.pendingAcknowledgement
          : canInspect && !inspection.closed,
    );
    if (bytes.isEmpty || bytes.length > 10 * 1024 * 1024) {
      throw const FieldTowWebError('Escolha uma imagem de até 10 MB.');
    }
    return exclusive('run:${inspection.run.id}', () async {
      final response = await client.post(
        acknowledgementSignature
            ? '${ChecklistApiEndpoints.run(inspection.run.id)}/acknowledgement-signature'
            : ChecklistApiEndpoints.attachments(inspection.run.id),
        data: FormData.fromMap({
          'componentId': fieldId,
          if (metadata.isNotEmpty) 'metadata': jsonEncode(metadata),
          'file': MultipartFile.fromBytes(
            bytes,
            filename: mime == 'image/png' ? 'imagem.png' : 'foto.jpg',
            contentType: DioMediaType.parse(mime),
          ),
        }),
        options: Options(contentType: 'multipart/form-data'),
      );
      final data = towWebMap(towWebMap(response.data)['data']);
      final id = data['id'];
      final confirmed =
          data['status'] == 'stored' ||
          (response.statusCode == 201 &&
              !data.containsKey('status') &&
              data['runId'] == inspection.run.id &&
              data['componentId'] == fieldId);
      if (id is! String || id.isEmpty || !confirmed) {
        throw const FieldTowWebError(
          'A imagem ainda não foi confirmada pelo servidor.',
        );
      }
      return id;
    });
  }

  Future<void> acknowledge(
    FieldTowInspection inspection,
    String name,
    String role,
    String attachmentId,
  ) async {
    require(canAcknowledge && inspection.pendingAcknowledgement);
    if (name.trim().isEmpty || role.trim().isEmpty || attachmentId.isEmpty) {
      throw const FieldTowWebError(
        'Informe nome, papel e assinatura para registrar a ciência.',
      );
    }
    await exclusive(
      'run:${inspection.run.id}',
      () => sync(
        ChecklistApiEndpoints.mobileChecklistSync,
        'checklist.acknowledgement_create',
        {
          'run_id': inspection.run.id,
          'message': 'Ciência de ${name.trim()} (${role.trim()}).',
          'metadata': {
            'signatureAttachmentId': attachmentId,
            'acknowledged_by_name': name.trim(),
            'acknowledged_by_role': role.trim(),
          },
        },
      ),
    );
  }

  /// HTTP 200 alone is not a receipt: correlate id AND positive item status.
  Future<Map<String, dynamic>> sync(
    String path,
    String type,
    Map<String, Object?> payload,
  ) async {
    final key = jsonEncode([path, type, payload]);
    final action = _requests.putIfAbsent(
      key,
      () => {
        'client_action_id': const Uuid().v4(),
        'type': type,
        'local_created_at': DateTime.now().toUtc().toIso8601String(),
        'payload': payload,
      },
    );
    final response = await client.post(
      path,
      data: {
        'client_batch_id': action['client_action_id'],
        'actions': [action],
      },
    );
    final body = towWebMap(response.data);
    final data = body['data'] is Map ? towWebMap(body['data']) : body;
    for (final bucket in ['accepted', 'already_applied', 'results']) {
      for (final raw in data[bucket] as List? ?? const []) {
        final item = towWebMap(raw);
        if (item['client_action_id'] == action['client_action_id'] &&
            const {
              'accepted',
              'applied',
              'already_applied',
            }.contains(item['status'])) {
          _requests.remove(key);
          return item;
        }
      }
    }
    throw const FieldTowWebError(
      'O servidor não confirmou o envio. Atualize e confira antes de tentar novamente.',
    );
  }
}
