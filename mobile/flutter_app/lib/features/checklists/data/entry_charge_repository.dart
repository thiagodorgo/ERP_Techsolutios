import '../../../core/network/api_contracts.dart';
import '../../../core/sync/sync_action_factory.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../core/sync/sync_stalled_resolver.dart';
import '../../../core/sync/sync_user_scope.dart';
import '../domain/entry_charge_models.dart';
import 'entry_charge_remote_api.dart';

class EntryChargeRepository {
  EntryChargeRepository({
    required EntryChargeRemoteApi api,
    required SyncQueueRepository queue,
    required SyncActionFactory actionFactory,
  }) : _api = api,
       _queue = queue,
       _actionFactory = actionFactory;

  final EntryChargeRemoteApi _api;
  final SyncQueueRepository _queue;
  final SyncActionFactory _actionFactory;

  Future<EntryChargeDraft> load(String processId) async {
    final id = _required(processId, 'processId');
    final receipt = await _api.fetchReceipt(id);
    if (receipt.registered) {
      return EntryChargeDraft(
        options: const <EntryChargeOption>[],
        receipt: receipt,
      );
    }
    return EntryChargeDraft(
      options: await _api.fetchOptions(id),
      receipt: receipt,
    );
  }

  Future<SyncAction> enqueueComposition({
    required String tenantId,
    required String sessionUserId,
    required String processId,
    required List<EntryChargeDraftItem> items,
  }) async {
    final tenant = _required(tenantId, 'tenantId');
    final user = _required(sessionUserId, 'sessionUserId');
    final process = _required(processId, 'processId');
    if (!canConfirmEntryComposition(items)) {
      throw ArgumentError.value(
        items,
        'items',
        'at least one item is required',
      );
    }
    final action = _actionFactory.create(
      tenantId: tenant,
      userId: sessionUserId,
      type: EntryChargeSyncActionTypes.compositionCreate,
      payload: <String, Object?>{
        'process_id': process,
        'items': [for (final item in items) item.toWire()],
      },
    );
    if (action.userId != user) {
      throw StateError('entry_charge_action_owner_missing');
    }
    await _queue.enqueue(action);
    return action;
  }

  Future<List<SyncAction>> actionsForProcess({
    required String tenantId,
    required String sessionUserId,
    required String processId,
  }) async {
    final actions = await _queue.actionsForTenant(tenantId);
    return actions
        .where(
          (action) =>
              action.type == EntryChargeSyncActionTypes.compositionCreate &&
              action.payload['process_id'] == processId &&
              isOwnedBy(action, sessionUserId),
        )
        .toList(growable: false);
  }

  Future<void> discardAttempt(SyncAction action, String sessionUserId) async {
    if (!isOwnedBy(action, sessionUserId) ||
        action.type != EntryChargeSyncActionTypes.compositionCreate) {
      throw SyncOwnershipError('A tentativa não pertence à sessão atual.');
    }
    await _queue.update(
      action.copyWith(
        status: SyncStatus.synced,
        lastErrorCode: syncDiscardedErrorCode,
        lastSafeError: syncDiscardedSafeError,
        processedAt: DateTime.now().toUtc(),
      ),
    );
  }

  String _required(String value, String name) {
    final normalized = value.trim();
    if (normalized.isEmpty) {
      throw ArgumentError.value(value, name, '$name is required');
    }
    return normalized;
  }
}
