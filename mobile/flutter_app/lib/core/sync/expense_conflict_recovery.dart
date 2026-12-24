import 'package:dio/dio.dart';
import 'package:uuid/uuid.dart';

import '../network/api_contracts.dart';
import 'sync_models.dart';
import 'sync_queue_repository.dart';

/// Só a colisão de chave de item, com referência e relatório identificáveis,
/// pode ser resolvida por esta porta. As outras permanecem guardadas.
class ExpenseConflictRecovery {
  const ExpenseConflictRecovery({
    required this.queue,
    required this.client,
    required this.allowed,
    this.newId = _uuid,
  });

  final SyncQueueRepository queue;
  final Dio? client;
  final bool Function(SyncAction) allowed;
  final String Function() newId;

  static String _uuid() => const Uuid().v4();

  Future<bool> retry(SyncAction action) async {
    final report = _id(action.payload['report_id']);
    final ref = _id(action.payload['result_ref']);
    final atomic = queue;
    final dio = client;
    if (action.status != SyncStatus.conflict ||
        action.type != ExpenseSyncActionTypes.itemCreate ||
        action.lastErrorCode != 'payload_mismatch' ||
        report == null ||
        _id(action.payload['local_id']) == null ||
        _id(action.payload['report_local_id']) == null ||
        atomic is! AtomicConflictRekey ||
        dio == null ||
        !allowed(action)) {
      return false;
    }
    try {
      final proven =
          ref != null &&
          action.payload[expenseConflictRefActionKey] ==
              action.clientActionId &&
          action.payload[expenseConflictRefValueKey] ==
              action.payload['result_ref'];
      if (!proven) {
        // Registros antigos podem conter referência de conflito anterior. A
        // mesma chave reconsulta o recibo com segurança antes de girá-la.
        return await (atomic as AtomicConflictRekey).rekeyConflict(
          action,
          _pending(action, action.clientActionId),
          () => allowed(action),
        );
      }
      if (report == ref) return false;
      final response = await dio.get(
        ExpenseApiEndpoints.expenseReport(Uri.encodeComponent(report)),
      );
      final envelope = response.data;
      if (envelope is! Map || envelope['data'] is! Map) return false;
      final data = envelope['data'] as Map;
      if (_id(data['id']) != report || data['items'] is! List) return false;
      final items = data['items'] as List;
      for (final item in items) {
        if (item is! Map ||
            _id(item['id']) == null ||
            _id(item['reportId']) != report) {
          return false;
        }
        if (_id(item['id']) == ref) return false;
      }
      if (!allowed(action)) return false;
      final replacement = _pending(action, newId());
      return await (atomic as AtomicConflictRekey).rekeyConflict(
        action,
        replacement,
        () => allowed(action),
      );
    } catch (_) {
      // Falha de leitura ou gravação: nada se dá por confirmado.
      return false;
    }
  }

  static SyncAction _pending(SyncAction action, String id) {
    final payload = Map<String, Object?>.of(action.payload)
      ..remove('result_ref')
      ..remove(expenseConflictRefActionKey)
      ..remove(expenseConflictRefValueKey);
    return action.copyWith(
      clientActionId: id,
      payload: payload,
      status: SyncStatus.pending,
      retryCount: 0,
      clearLastErrorCode: true,
      clearLastSafeError: true,
      clearProcessedAt: true,
    );
  }

  static String? _id(Object? value) {
    if (value is! String || value.trim().isEmpty) return null;
    return value.trim().toLowerCase();
  }
}
