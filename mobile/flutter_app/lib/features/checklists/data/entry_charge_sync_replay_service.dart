import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/sync/sync_interrupted_reclaim.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../core/sync/sync_session_changed.dart';
import '../../../core/sync/sync_session_expired.dart';
import '../../../core/sync/sync_user_scope.dart';
import '../domain/entry_charge_models.dart';
import 'entry_charge_remote_api.dart';

const entryChargeBackendActionTypes = <String>{
  EntryChargeSyncActionTypes.compositionCreate,
};

class EntryChargeSyncReplayService {
  EntryChargeSyncReplayService({
    required SyncQueueRepository queue,
    required EntryChargeRemoteApi api,
    this.beginSession,
    this.recoveryQueue,
  }) : _queue = queue,
       _api = api;

  final SyncQueueRepository _queue;
  final EntryChargeRemoteApi _api;
  final bool Function() Function()? beginSession;
  final SyncQueueRepository? recoveryQueue;
  bool _running = false;

  // A fila com escopo já perdeu o dono depois de Sair.
  Future<EntryChargeReplayOutcome?> _interrupt(SyncAction action) async {
    final queue = recoveryQueue;
    if (queue == null) return null;
    final actions = await queue.actionsForTenant(action.tenantId);
    for (final current in actions) {
      if (current.clientActionId != action.clientActionId ||
          current.userId != action.userId ||
          current.type != action.type) {
        continue;
      }
      if (current.status == SyncStatus.syncing ||
          (current.status == SyncStatus.conflict &&
              current.lastErrorCode == syncInterruptedErrorCode)) {
        await queue.update(action.copyWith(status: SyncStatus.pending));
      }
      break;
    }

    return null;
  }

  Future<List<EntryChargeReplayOutcome>> replayTenant(String tenantId) async {
    if (_running || tenantId.trim().isEmpty) {
      return const <EntryChargeReplayOutcome>[];
    }
    _running = true;
    try {
      final alive = beginSession?.call() ?? () => true;
      if (!alive()) return const <EntryChargeReplayOutcome>[];
      final outcomes = <EntryChargeReplayOutcome>[];
      final pending = await _queue.pendingForTenant(tenantId);
      for (final action in pending.where(
        (value) =>
            entryChargeBackendActionTypes.contains(value.type) &&
            (value.status == SyncStatus.pending ||
                value.status == SyncStatus.failed),
      )) {
        try {
          if (!alive()) break;
          final outcome = await _replay(action, alive);
          if (outcome == null || !alive()) break;
          outcomes.add(outcome);
        } on SyncOwnershipError {
          if (alive()) rethrow;
          await _interrupt(action);
          break;
        } on ApiPersonalDataRestrictedError {
          break;
        }
      }
      return outcomes;
    } finally {
      _running = false;
    }
  }

  Future<EntryChargeReplayOutcome?> _replay(
    SyncAction action,
    bool Function() alive,
  ) async {
    final processId = _text(action.payload['process_id']);
    final items = _items(action.payload['items']);
    if (processId == null || items.isEmpty) {
      final failed = action.copyWith(
        status: SyncStatus.failed,
        retryCount: action.retryCount + 1,
        lastErrorCode: 'invalid_local_payload',
        lastSafeError:
            'Esta tentativa está incompleta. Revise os itens antes de reenviar.',
      );
      await _queue.update(failed);
      return EntryChargeReplayOutcome(action: failed);
    }

    final syncing = action.copyWith(
      status: SyncStatus.syncing,
      clearLastErrorCode: true,
      clearLastSafeError: true,
    );
    await _queue.update(syncing);
    try {
      if (!alive()) return await _interrupt(action);
      final replayIdentity = <String, Object?>{
        'client_action_id': action.clientActionId,
      };
      final result = await _api.register(
        processId: processId,
        clientActionId: replayIdentity['client_action_id']! as String,
        items: items,
      );
      if (!alive()) return await _interrupt(action);
      final synced = action.copyWith(
        status: SyncStatus.synced,
        processedAt: DateTime.now().toUtc(),
        clearLastErrorCode: true,
        clearLastSafeError: true,
      );
      await _queue.update(synced);
      return EntryChargeReplayOutcome(action: synced, receipt: result.receipt);
    } on ApiPersonalDataRestrictedError {
      if (!alive()) {
        await _interrupt(action);
        rethrow;
      }
      await _queue.update(action.copyWith(status: SyncStatus.pending));
      rethrow;
      // dart format off
    } on ApiSessionExpiredError { // sessão morta: itens de cobrança
      // dart format on
      final pending = backToPendingSessionExpired(action);
      if (!alive()) return await _interrupt(action);
      await _queue.update(pending);
      return EntryChargeReplayOutcome(action: pending);
      // dart format off
    } on ApiReplayDeferredError { // sessão trocou: itens de cobrança
      // dart format on
      final pending = backToPendingSessionChanged(action);
      if (!alive()) return await _interrupt(action);
      await _queue.update(pending);
      return EntryChargeReplayOutcome(action: pending);
    } on EntryChargeApiException catch (error) {
      if (!alive()) return await _interrupt(action);
      return _handleApiError(action, processId, error, alive);
    } on SyncOwnershipError {
      rethrow;
    } catch (_) {
      if (!alive()) return await _interrupt(action);
      final retry = action.copyWith(
        status: SyncStatus.pending,
        retryCount: action.retryCount + 1,
        lastErrorCode: 'network_error',
        lastSafeError:
            'Não foi possível enviar agora. A tentativa continua salva.',
      );
      await _queue.update(retry);
      return EntryChargeReplayOutcome(action: retry);
    }
  }

  Future<EntryChargeReplayOutcome?> _handleApiError(
    SyncAction action,
    String processId,
    EntryChargeApiException error,
    bool Function() alive,
  ) async {
    switch (error.reason) {
      case 'entry_composition_already_registered':
        final conflict = action.copyWith(
          status: SyncStatus.conflict,
          retryCount: action.retryCount + 1,
          lastErrorCode: error.reason,
          lastSafeError: error.safeMessage,
        );
        EntryChargeReceipt? receipt;
        try {
          receipt = await _api.fetchReceipt(processId);
        } catch (_) {
          // O GET é só leitura: falhar nunca transforma o 409 em sucesso.
        }
        if (!alive()) return await _interrupt(action);
        await _queue.update(conflict);
        return EntryChargeReplayOutcome(action: conflict, receipt: receipt);
      case 'idempotency_key_reused':
        final conflict = action.copyWith(
          status: SyncStatus.conflict,
          retryCount: action.retryCount + 1,
          lastErrorCode: error.reason,
          lastSafeError: error.safeMessage,
        );
        await _queue.update(conflict);
        return EntryChargeReplayOutcome(action: conflict);
      default:
        final status = switch (error.statusCode) {
          null => SyncStatus.pending,
          404 => SyncStatus.conflict,
          422 => SyncStatus.failed,
          401 || 403 => SyncStatus.failed,
          _ => SyncStatus.pending,
        };
        final next = action.copyWith(
          status: status,
          retryCount: action.retryCount + 1,
          lastErrorCode: error.reason,
          lastSafeError: error.safeMessage,
        );
        await _queue.update(next);
        return EntryChargeReplayOutcome(action: next);
    }
  }

  List<EntryChargeDraftItem> _items(Object? raw) {
    if (raw is! List) return const <EntryChargeDraftItem>[];
    final result = <EntryChargeDraftItem>[];
    for (final value in raw) {
      if (value is! Map) continue;
      final item = Map<String, Object?>.from(value);
      final id = _text(item['service_catalog_id']);
      if (id == null) continue;
      result.add(
        EntryChargeDraftItem(
          serviceCatalogId: id,
          billingMode: item['unit_amount'] == null
              ? EntryChargeBillingMode.unit
              : EntryChargeBillingMode.amount,
          informedQuantity: _text(item['informed_quantity']),
          unitAmount: _text(item['unit_amount']),
        ),
      );
    }
    return result;
  }

  String? _text(Object? value) {
    final text = value?.toString().trim();
    return text == null || text.isEmpty ? null : text;
  }
}
