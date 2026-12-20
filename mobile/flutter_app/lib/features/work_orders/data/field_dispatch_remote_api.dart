// B-APP-ACEITE-DESPACHO — a rede da resposta do técnico à OS recebida.
//
// Leitura: a lista e o detalhe da Operação de Campo (`GET /api/v1/operations/dispatches`), que o servidor restringe ao
// próprio técnico; o app não manda `operatorUserId` nem organização. Escrita: o lote
// `POST /api/v1/mobile/sync/dispatch-actions` (contrato `mobile_dispatch_actions_sync@2026-12-18.b-app-aceite-despacho`),
// com a carga fechada que o servidor aceita: nenhuma outra chave sai do aparelho.
import 'package:dio/dio.dart';

import '../../../core/network/api_contracts.dart';
import '../../../core/network/http_client.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_replay_service.dart';
import '../domain/field_dispatch_models.dart';

/// As chaves da carga que o servidor aceita. A ação guarda outras chaves só no aparelho (o recibo do servidor).
const fieldDispatchWirePayloadKeys = <String>[
  'dispatch_id',
  'decision',
  'expected_status',
  'reason_code',
  'reason_text',
];

abstract class FieldDispatchRemoteApi {
  /// Os despachos do técnico (o servidor impõe o alvo). `complete = false` quando a caminhada parou no teto.
  Future<({List<FieldDispatchSummary> items, bool complete})> fetchMine();

  /// O despacho pelo id; `null` quando o servidor responde 404 (não existe ou não é mais do técnico).
  Future<FieldDispatchSummary?> fetchOne(String dispatchId);
}

class DioFieldDispatchRemoteApi implements FieldDispatchRemoteApi {
  DioFieldDispatchRemoteApi(this._dio);

  final Dio _dio;

  static const pageSize = 100;
  static const maxPages = 10;

  @override
  Future<({List<FieldDispatchSummary> items, bool complete})>
  fetchMine() async {
    final items = <FieldDispatchSummary>[];
    try {
      for (var page = 0; page < maxPages; page++) {
        final resp = await _dio.get<Map<String, dynamic>>(
          FieldDispatchApiEndpoints.dispatches,
          queryParameters: <String, dynamic>{
            'limit': pageSize,
            'offset': page * pageSize,
          },
        );
        final data = _data(resp.data);
        final raw = data['items'];
        final list = raw is List ? raw : const <Object?>[];
        for (final entry in list) {
          final parsed = FieldDispatchSummary.fromJson(entry);
          if (parsed != null) items.add(parsed);
        }
        final pagination = data['pagination'];
        final total = pagination is Map ? pagination['total'] : null;
        if (list.length < pageSize || total is! num) {
          return (items: items, complete: total is num || list.isEmpty);
        }
        if (items.length >= total) return (items: items, complete: true);
      }
      return (items: items, complete: false);
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }

  @override
  Future<FieldDispatchSummary?> fetchOne(String dispatchId) async {
    try {
      final resp = await _dio.get<Map<String, dynamic>>(
        FieldDispatchApiEndpoints.dispatch(dispatchId),
      );
      return FieldDispatchSummary.fromJson(_data(resp.data));
    } on DioException catch (error) {
      if (error.response?.statusCode == 404) return null;
      throw mapDioError(error);
    }
  }

  Map<String, dynamic> _data(Object? body) {
    if (body is! Map) return const <String, dynamic>{};
    final outer = Map<String, dynamic>.from(body);
    final inner = outer['data'];
    return inner is Map ? Map<String, dynamic>.from(inner) : outer;
  }
}

// ── Lote de envio ────────────────────────────────────────────────────────────

abstract class FieldDispatchSyncBatchApi {
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions);
}

/// Sem sessão remota: nada sai, e a ação fica na fila.
class PendingBackendFieldDispatchSyncBatchApi
    implements FieldDispatchSyncBatchApi {
  const PendingBackendFieldDispatchSyncBatchApi();

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async =>
      const <SyncActionResult>[];
}

class CaptureFieldDispatchBatchApi implements FieldDispatchSyncBatchApi {
  CaptureFieldDispatchBatchApi(this._handler);

  final List<SyncActionResult> Function(List<SyncAction> batch) _handler;
  final List<List<SyncAction>> capturedBatches = <List<SyncAction>>[];

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    capturedBatches.add(List<SyncAction>.unmodifiable(actions));
    return _handler(actions);
  }
}

class FieldDispatchSyncCodec {
  const FieldDispatchSyncCodec();

  Map<String, Object?> encodeRequest(List<SyncAction> actions) => {
    'client_batch_id':
        'dispatch-batch-${actions.first.createdAt.toUtc().millisecondsSinceEpoch}-${actions.first.clientActionId}',
    'actions': [
      for (final action in actions)
        {
          'client_action_id': action.clientActionId,
          'type': action.type,
          'payload': wirePayload(action.payload),
        },
    ],
  };

  /// Só as chaves do contrato saem do aparelho.
  static Map<String, Object?> wirePayload(Map<String, Object?> payload) => {
    for (final key in fieldDispatchWirePayloadKeys)
      if (payload[key] != null) key: payload[key],
  };

  /// `applied`/`already_applied` → `processed`/`ignored`; `conflict` e `rejected` → `conflict` (nunca reenviados
  /// sozinhos); `retryable` → `retryable` (volta à fila). O `resultRef` leva o status que o servidor gravou.
  List<SyncActionResult> decodeResponse(Object? rawBody) {
    final outer = _asMap(rawBody);
    final data = _asMap(outer['data'] ?? outer);
    final results = data['results'];
    if (results is! List) return const <SyncActionResult>[];
    return <SyncActionResult>[
      for (final raw in results.whereType<Map>())
        if (_string(raw['client_action_id']) != null)
          _decodeOne(Map<String, dynamic>.from(raw)),
    ];
  }

  SyncActionResult _decodeOne(Map<String, dynamic> item) {
    final id = _string(item['client_action_id'])!;
    final dispatch = _asMap(item['dispatch']);
    final error = _asMap(item['error']);
    final conflict = _asMap(item['conflict']);
    final dispatchStatus = _string(dispatch['status']);
    return switch (_string(item['status'])) {
      'applied' => SyncActionResult(
        clientActionId: id,
        status: 'processed',
        resultRef: dispatchStatus,
      ),
      'already_applied' => SyncActionResult(
        clientActionId: id,
        status: 'ignored',
        resultRef: dispatchStatus,
      ),
      'conflict' => SyncActionResult(
        clientActionId: id,
        status: 'conflict',
        errorCode:
            _string(conflict['conflict_type']) ?? _string(error['reason']),
        conflictNextAction: _string(conflict['next_action']),
        conflictRetriable: conflict['retriable'] == true,
      ),
      'rejected' => SyncActionResult(
        clientActionId: id,
        status: 'conflict',
        errorCode: _string(error['reason']) ?? 'rejected',
        conflictRetriable: false,
      ),
      'retryable' => SyncActionResult(
        clientActionId: id,
        status: 'retryable',
        errorCode: _string(error['reason']) ?? 'temporarily_unavailable',
      ),
      _ => SyncActionResult(
        clientActionId: id,
        status: 'error',
        errorCode: 'UNKNOWN_RESULT',
      ),
    };
  }

  String? _string(Object? value) =>
      value is String && value.trim().isNotEmpty ? value.trim() : null;

  Map<String, dynamic> _asMap(Object? value) {
    if (value is Map<String, dynamic>) return value;
    if (value is Map) return Map<String, dynamic>.from(value);
    return const <String, dynamic>{};
  }
}

class DioFieldDispatchSyncBatchApi implements FieldDispatchSyncBatchApi {
  DioFieldDispatchSyncBatchApi(this._client, {this.batchSize = 50})
    : assert(batchSize > 0 && batchSize <= 50);

  final Dio _client;
  final int batchSize;
  static const _codec = FieldDispatchSyncCodec();

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    final results = <SyncActionResult>[];
    for (var start = 0; start < actions.length; start += batchSize) {
      final end = (start + batchSize).clamp(0, actions.length);
      try {
        final response = await _client.post<Object?>(
          FieldDispatchApiEndpoints.sync,
          data: _codec.encodeRequest(actions.sublist(start, end)),
        );
        results.addAll(_codec.decodeResponse(response.data));
      } on DioException catch (error) {
        throw mapDioError(error);
      }
    }
    return results;
  }
}

/// Lê `FieldDispatchDecision` de uma ação da fila.
FieldDispatchDecision? decisionOf(SyncAction action) =>
    FieldDispatchDecisionWire.parse(action.payload['decision']);
