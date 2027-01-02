// B-APP-ACEITE-DESPACHO — a resposta do técnico à OS recebida: a caixa de entrada, o estado da tela e o envio.
//
// Regras:
// - a resposta vai para a fila do aparelho (offline-first) e só vira "Aceita"/"Recusada" com o recibo do servidor;
// - uma resposta por atribuição do despacho: enquanto ela não foi enviada (ou ficou para a central revisar), não dá para trocá-la;
// - o conflito `assignment_changed_pending_review` fica guardado e o app não tenta de novo sozinho;
// - o motivo da recusa é obrigatório, de 1 a 500 caracteres.
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session_match.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/sync/sync_action_factory.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../core/sync/sync_replay_service.dart';
import '../../../core/sync/sync_session_changed.dart';
import '../../../core/sync/sync_session_expired.dart';
import '../../../core/sync/sync_stalled_resolver.dart';
import '../domain/field_dispatch_models.dart';
import '../domain/work_order_models.dart';
import 'field_dispatch_remote_api.dart';
import 'work_order_local_store.dart';
import 'work_order_repository.dart';

/// Os tipos que o replay da resposta à OS envia (o R1 do B-SAN3-16 cruza com a tabela de rotas).
const fieldDispatchBackendActionTypes = <String>{
  FieldDispatchSyncActionTypes.decision,
};

/// A chave local (nunca enviada) com o status que o servidor gravou.
const fieldDispatchServerStatusKey = 'server_status';

const fieldDispatchSessionForbiddenErrorCode = 'SESSION_FORBIDDEN';

/// O texto de cada conflito, para a fila do aparelho.
String fieldDispatchConflictText(String? code) => switch (code) {
  fieldDispatchAssignmentChangedCode =>
    'Esta OS passou para outra pessoa antes de a sua resposta chegar à central. '
        'A resposta fica guardada para a central revisar.',
  'not_assigned_to_actor' =>
    'Este envio não está disponível para você. Confira a OS na lista.',
  'dispatch_not_found' =>
    'A central não encontrou este envio. Confira a OS na lista.',
  fieldDispatchSessionForbiddenErrorCode =>
    'O servidor não aceitou a resposta. Entre de novo no app ou fale com o '
        'administrador da sua organização.',
  _ => 'A central não aplicou a sua resposta. Fale com a central.',
};

class FieldDispatchDecisionBlocked implements Exception {
  const FieldDispatchDecisionBlocked(this.message);

  final String message;

  @override
  String toString() => message;
}

/// Uma OS recebida, com a resposta que estiver guardada no aparelho.
class FieldDispatchInboxItem {
  const FieldDispatchInboxItem({
    required this.dispatch,
    required this.state,
    this.workOrder,
    this.action,
  });

  final FieldDispatchSummary dispatch;
  final FieldDispatchViewState state;
  final WorkOrder? workOrder;
  final SyncAction? action;
}

/// O que a tela de resposta mostra.
class FieldDispatchView {
  const FieldDispatchView({
    required this.dispatchId,
    required this.state,
    required this.stale,
    this.dispatch,
    this.workOrder,
    this.action,
    this.checkedAt,
  });

  final String dispatchId;
  final FieldDispatchViewState state;

  /// A leitura do servidor falhou e a tela mostra o que o aparelho sabia.
  final bool stale;
  final FieldDispatchSummary? dispatch;
  final WorkOrder? workOrder;
  final SyncAction? action;
  final DateTime? checkedAt;

  FieldDispatchDecision? get decision =>
      action == null ? null : decisionOf(action!);
}

/// O estado da tela, decidido pela resposta guardada e, sem ela, pelo despacho no servidor.
FieldDispatchViewState resolveFieldDispatchState({
  required FieldDispatchSummary? dispatch,
  required SyncAction? action,
  required String userId,
}) {
  action = _actionForAssignment(dispatch, action);
  if (action != null) {
    switch (action.status) {
      case SyncStatus.local:
      case SyncStatus.pending:
      case SyncStatus.failed:
        return FieldDispatchViewState.queued;
      case SyncStatus.syncing:
        return FieldDispatchViewState.sending;
      case SyncStatus.synced:
        return decisionOf(action) == FieldDispatchDecision.decline
            ? FieldDispatchViewState.declined
            : FieldDispatchViewState.accepted;
      case SyncStatus.conflict:
        return action.lastErrorCode == fieldDispatchAssignmentChangedCode
            ? FieldDispatchViewState.assignmentChangedPendingReview
            : FieldDispatchViewState.notApplied;
    }
  }
  if (dispatch == null || dispatch.operatorUserId != userId) {
    return FieldDispatchViewState.gone;
  }
  if (dispatch.awaitsDecision) return FieldDispatchViewState.awaiting;
  if (const {
    'accepted',
    'on_route',
    'arrived',
    'in_service',
    'completed',
  }.contains(dispatch.status)) {
    return FieldDispatchViewState.accepted;
  }
  return FieldDispatchViewState.gone;
}

// A reatribuição pode reutilizar o id. O retrato local identifica a atribuição
// vista no aceite; esse campo nunca sai no payload do servidor.
SyncAction? _actionForAssignment(
  FieldDispatchSummary? dispatch,
  SyncAction? action,
) {
  if (dispatch == null || action == null || !dispatch.awaitsDecision) {
    return action;
  }
  if (action.payload['expected_status'] != dispatch.status) return null;
  final version = action.payload['dispatch_updated_at'];
  if (version is String &&
      version != dispatch.updatedAt.toUtc().toIso8601String()) {
    return null;
  }
  // Sem retrato da atribuição, o recibo legado não prova o novo aceite.
  // O relógio do aparelho pode estar adiantado em relação ao servidor.
  if (version == null && action.status == SyncStatus.synced) return null;
  return action;
}

/// O despacho que trava a OS; sem id, a OS foi recusada.
typedef FieldDispatchOrderBlock = ({String? awaitingId});

class FieldDispatchRepository {
  FieldDispatchRepository({
    required this.tenantId,
    required this.userId,
    required SyncQueueRepository queue,
    required SyncActionFactory actionFactory,
    required WorkOrderLocalStore workOrders,
    FieldDispatchRemoteApi? remote,
    DateTime Function()? clock,
  }) : _queue = queue,
       _factory = actionFactory,
       _workOrders = workOrders,
       _remote = remote,
       _clock = clock ?? (() => DateTime.now().toUtc());

  final String tenantId;
  final String userId;
  final SyncQueueRepository _queue;
  final SyncActionFactory _factory;
  final WorkOrderLocalStore _workOrders;
  final FieldDispatchRemoteApi? _remote;
  final DateTime Function() _clock;

  // O último despacho lido de cada id: sem rede, a tela mostra o que o aparelho sabia, marcado "desatualizado".
  static final Map<String, FieldDispatchSummary> _lastKnown = {};

  bool get hasRemote => _remote != null;

  /// As OS recebidas que esperam resposta, mais as que têm resposta guardada e ainda não confirmada.
  Future<List<FieldDispatchInboxItem>> loadInbox() async {
    final remote = _remote;
    if (remote == null) return const [];

    final ({List<FieldDispatchSummary> items, bool complete}) result;
    try {
      result = await remote.fetchMine();
    } on ApiError catch (error) {
      final transient = switch (error) {
        ApiNetworkError() || ApiTimeoutError() => true,
        ApiServerError(:final statusCode) =>
          statusCode >= 500 && statusCode < 600,
        _ => false,
      };
      if (!transient) rethrow;

      final actions = await _myActions(requireOwner: true);
      final cached = <FieldDispatchSummary>[];
      for (final entry in actions.entries) {
        final action = entry.value;
        final state = resolveFieldDispatchState(
          dispatch: null,
          action: action,
          userId: userId,
        );
        if (!_isUnconfirmedInboxState(state)) continue;

        final dispatch = _lastKnown[_key(entry.key)];
        final workOrderId = _string(action.payload['work_order_id']);
        if (dispatch == null ||
            dispatch.operatorUserId != userId ||
            workOrderId?.toLowerCase() != dispatch.workOrderId.toLowerCase()) {
          rethrow;
        }
        cached.add(dispatch);
      }
      if (cached.isEmpty) rethrow;
      return _inboxItems(cached, actions);
    }

    final mine = <String, FieldDispatchSummary>{
      for (final dispatch in result.items)
        if (dispatch.operatorUserId == userId) _key(dispatch.id): dispatch,
    };
    if (result.complete) {
      // Só uma lista completa confirma a ausência de uma OS desta sessão.
      final sessionPrefix = _key('');
      _lastKnown.removeWhere(
        (key, _) => key.startsWith(sessionPrefix) && !mine.containsKey(key),
      );
    }
    _lastKnown.addAll(mine);
    return _inboxItems(result.items, await _myActions(requireOwner: true));
  }

  bool _isUnconfirmedInboxState(FieldDispatchViewState state) =>
      state == FieldDispatchViewState.queued ||
      state == FieldDispatchViewState.sending ||
      state == FieldDispatchViewState.assignmentChangedPendingReview;

  Future<List<FieldDispatchInboxItem>> _inboxItems(
    List<FieldDispatchSummary> dispatches,
    Map<String, SyncAction> actions,
  ) async {
    final orders = await _ordersByServerId();
    final items = <FieldDispatchInboxItem>[];
    for (final dispatch in dispatches) {
      if (dispatch.operatorUserId != userId) continue;
      final action = actions[dispatch.id.toLowerCase()];
      final state = resolveFieldDispatchState(
        dispatch: dispatch,
        action: action,
        userId: userId,
      );
      if (state != FieldDispatchViewState.awaiting &&
          !_isUnconfirmedInboxState(state)) {
        continue;
      }
      final order = orders[dispatch.workOrderId.toLowerCase()];
      items.add(
        FieldDispatchInboxItem(
          dispatch: dispatch,
          state: state,
          workOrder: order?.tenantId == tenantId ? order : null,
          action: action,
        ),
      );
    }
    items.sort((a, b) => b.dispatch.createdAt.compareTo(a.dispatch.createdAt));
    return items;
  }

  /// O que trava a OS: o despacho que espera resposta (com o id) ou a recusa,
  /// sem outro despacho ativo (sem id). `null` libera.
  Future<FieldDispatchOrderBlock?> blockForOrder(String serverId) async {
    var listed = true;
    try {
      await loadInbox();
    } on ApiError catch (error) {
      // Rede indisponível não invalida os dados guardados no aparelho.
      if (error is! ApiNetworkError &&
          error is! ApiTimeoutError &&
          !(error is ApiServerError &&
              error.statusCode >= 500 &&
              error.statusCode < 600)) {
        rethrow;
      }
      listed = false;
    }
    final known =
        _lastKnown.entries
            .where((e) => e.key.startsWith(_key('')))
            .map((e) => e.value)
            .where((d) => d.workOrderId.toLowerCase() == serverId.toLowerCase())
            .toList()
          ..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    final actions = await _myActions(requireOwner: true);
    if (!known.any((d) => d.awaitsDecision || _inProgress.contains(d.status))) {
      final declined = known.isEmpty
          ? _declinedOnDevice(serverId, actions.values, listed: listed)
          : known.first.status == 'failed';
      return declined ? (awaitingId: null) : null;
    }
    final dispatch = known.firstWhere(
      (d) =>
          d.awaitsDecision ||
          d.status == 'completed' ||
          _inProgress.contains(d.status),
    );
    if (!dispatch.awaitsDecision) return null;
    final action = _actionForAssignment(
      dispatch,
      actions[dispatch.id.toLowerCase()],
    );
    final locallyAccepted =
        action != null &&
        decisionOf(action) == FieldDispatchDecision.accept &&
        action.status != SyncStatus.conflict;
    return locallyAccepted ? null : (awaitingId: dispatch.id);
  }

  static const _inProgress = {'accepted', 'on_route', 'arrived', 'in_service'};

  /// Sem despacho conhecido, vale a última resposta guardada no aparelho. Com a
  /// lista da central na mão, só a recusa que ainda não chegou a ela.
  bool _declinedOnDevice(
    String serverId,
    Iterable<SyncAction> actions, {
    required bool listed,
  }) {
    SyncAction? last;
    for (final action in actions) {
      final id = _string(action.payload['work_order_id']);
      if (id?.toLowerCase() != serverId.toLowerCase()) continue;
      if (last == null || !action.createdAt.isBefore(last.createdAt)) {
        last = action;
      }
    }
    return last != null &&
        decisionOf(last) == FieldDispatchDecision.decline &&
        last.status != SyncStatus.conflict &&
        (!listed || last.status != SyncStatus.synced);
  }

  /// A tela de uma OS recebida.
  Future<FieldDispatchView> loadView(String dispatchId) async {
    final action = (await _myActions())[dispatchId.toLowerCase()];
    FieldDispatchSummary? dispatch;
    var stale = false;
    DateTime? checkedAt;
    final remote = _remote;
    if (remote != null) {
      try {
        dispatch = await remote.fetchOne(dispatchId);
        checkedAt = _clock();
        if (dispatch != null) {
          _lastKnown[_key(dispatchId)] = dispatch;
        } else {
          _lastKnown.remove(_key(dispatchId));
        }
      } on ApiUnauthorizedError {
        rethrow;
      } on ApiError {
        dispatch = _lastKnown[_key(dispatchId)];
        stale = true;
        if (dispatch == null && action == null) rethrow;
      }
    } else {
      dispatch = _lastKnown[_key(dispatchId)];
      stale = dispatch != null;
    }
    final orders = await _ordersByServerId();
    final workOrderId =
        dispatch?.workOrderId ?? _string(action?.payload['work_order_id']);
    return FieldDispatchView(
      dispatchId: dispatchId,
      state: resolveFieldDispatchState(
        dispatch: dispatch,
        action: action,
        userId: userId,
      ),
      stale: stale,
      dispatch: dispatch,
      workOrder: workOrderId == null ? null : orders[workOrderId.toLowerCase()],
      action: action,
      checkedAt: checkedAt,
    );
  }

  /// Guarda a resposta no aparelho. Não envia: o coordenador de sincronização envia quando houver conexão.
  Future<SyncAction> decide({
    required FieldDispatchSummary dispatch,
    required FieldDispatchDecision decision,
    String? reasonText,
  }) async {
    if (!dispatch.awaitsDecision || dispatch.operatorUserId != userId) {
      throw const FieldDispatchDecisionBlocked(
        'Esta OS não espera mais a sua resposta.',
      );
    }
    final existing = _actionForAssignment(
      dispatch,
      (await _myActions())[dispatch.id.toLowerCase()],
    );
    if (existing != null) {
      throw const FieldDispatchDecisionBlocked(
        'Enquanto a resposta não for enviada, não dá para trocá-la.',
      );
    }
    final payload = <String, Object?>{
      'dispatch_id': dispatch.id,
      'decision': decision.wire,
      'expected_status': dispatch.status,
      'dispatch_updated_at': dispatch.updatedAt.toUtc().toIso8601String(),
      // Só no aparelho (o codec não envia): liga a resposta à OS na tela.
      'work_order_id': dispatch.workOrderId,
    };
    if (decision == FieldDispatchDecision.decline) {
      final text = (reasonText ?? '').trim();
      if (text.isEmpty) {
        throw const FieldDispatchDecisionBlocked(
          'Escreva o motivo para recusar.',
        );
      }
      if (text.length > fieldDispatchReasonMaxLength) {
        throw const FieldDispatchDecisionBlocked(
          'O motivo aceita até $fieldDispatchReasonMaxLength caracteres.',
        );
      }
      payload['reason_code'] = fieldDispatchDeclineReasonCode;
      payload['reason_text'] = text;
    }
    final action = _factory.create(
      tenantId: tenantId,
      userId: userId,
      type: FieldDispatchSyncActionTypes.decision,
      payload: payload,
      createdAt: _clock(),
    );
    await _queue.enqueue(action);
    return action;
  }

  Future<Map<String, SyncAction>> _myActions({
    bool requireOwner = false,
  }) async {
    final byDispatch = <String, SyncAction>{};
    for (final action in await _queue.actionsForTenant(tenantId)) {
      if (action.type != FieldDispatchSyncActionTypes.decision) continue;
      if (action.userId != userId && (requireOwner || action.userId != null)) {
        continue;
      }
      final id = _string(action.payload['dispatch_id'])?.toLowerCase();
      if (id == null) continue;
      if (_actionForAssignment(_lastKnown[_key(id)], action) == null) continue;
      final current = byDispatch[id];
      if (current == null || !action.createdAt.isBefore(current.createdAt)) {
        byDispatch[id] = action;
      }
    }
    return byDispatch;
  }

  Future<Map<String, WorkOrder>> _ordersByServerId() async => {
    for (final order in await _workOrders.loadWorkOrders())
      if (order.serverId != null) order.serverId!.toLowerCase(): order,
  };

  String _key(String dispatchId) =>
      '$tenantId|$userId|${dispatchId.toLowerCase()}';

  static void clearCacheForTest() => _lastKnown.clear();
}

String? _string(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

// ── Replay ───────────────────────────────────────────────────────────────────

class FieldDispatchSyncReplayService {
  const FieldDispatchSyncReplayService({
    required SyncQueueRepository queue,
    required FieldDispatchSyncBatchApi api,
    this.maxRetry = kSyncMaxRetry,
  }) : _queue = queue,
       _api = api;

  final SyncQueueRepository _queue;
  final FieldDispatchSyncBatchApi _api;
  final int maxRetry;

  Future<SyncReplayResult> replayTenant(String tenantId) async {
    final synced = <SyncAction>[];
    final failed = <SyncAction>[];
    final conflicts = <SyncAction>[];
    SyncReplayResult done() =>
        SyncReplayResult(synced: synced, failed: failed, conflicts: conflicts);

    final eligible = [
      for (final action in await _queue.pendingForTenant(tenantId))
        if (fieldDispatchBackendActionTypes.contains(action.type) &&
            action.status != SyncStatus.conflict &&
            action.retryCount < maxRetry)
          action,
    ];
    if (eligible.isEmpty || _api is PendingBackendFieldDispatchSyncBatchApi) {
      return done();
    }

    final syncing = [
      for (final action in eligible)
        action.copyWith(status: SyncStatus.syncing),
    ];
    for (final action in syncing) {
      await _queue.update(action);
    }

    final List<SyncActionResult> results;
    try {
      results = await _api.sendBatch(syncing);
      // dart format off
    } on ApiSessionExpiredError { // sessão morta: resposta à OS
      // dart format on
      for (final action in syncing) {
        await _queue.update(backToPendingSessionExpired(action));
      }
      return done();
    } on ApiReplayDeferredError catch (error) {
      for (final action in syncing) {
        await _queue.update(backToPendingDeferred(action, error));
      }
      return done();
    } on ApiUnauthorizedError {
      for (final action in syncing) {
        final next = action.copyWith(
          status: SyncStatus.conflict,
          lastErrorCode: fieldDispatchSessionForbiddenErrorCode,
          lastSafeError: fieldDispatchConflictText(
            fieldDispatchSessionForbiddenErrorCode,
          ),
        );
        await _queue.update(next);
        conflicts.add(next);
      }
      return done();
    } catch (_) {
      for (final action in syncing) {
        final next = _failed(
          action,
          'NETWORK_ERROR',
          'Falha de conexão. A resposta segue guardada e vai quando a internet voltar.',
        );
        await _queue.update(next);
        failed.add(next);
      }
      return done();
    }

    final byId = {for (final r in results) r.clientActionId: r};
    for (final action in syncing) {
      final result = byId[action.clientActionId];
      if (result?.deferredByPersonalData == true) {
        await _queue.update(action.copyWith(status: SyncStatus.pending));
        continue;
      }
      final SyncAction next;
      if (result == null) {
        next = _failed(
          action,
          'MISSING_RESULT',
          'Resposta sem retorno do servidor.',
        );
        failed.add(next);
      } else if (result.status == 'processed' || result.status == 'ignored') {
        next = action.copyWith(
          status: SyncStatus.synced,
          processedAt: DateTime.now().toUtc(),
          clearLastErrorCode: true,
          clearLastSafeError: true,
          payload: <String, Object?>{
            ...action.payload,
            fieldDispatchServerStatusKey: ?result.resultRef,
          },
        );
        synced.add(next);
      } else if (result.status == 'conflict') {
        next = action.copyWith(
          status: SyncStatus.conflict,
          lastErrorCode: result.errorCode ?? 'CONFLICT',
          lastSafeError: fieldDispatchConflictText(result.errorCode),
        );
        conflicts.add(next);
      } else if (result.status == 'retryable') {
        next = action.copyWith(
          status: SyncStatus.pending,
          retryCount: action.retryCount + 1,
          lastErrorCode: result.errorCode ?? 'temporarily_unavailable',
          lastSafeError:
              'A central não respondeu agora. A resposta vai de novo.',
        );
        failed.add(next);
      } else {
        next = _failed(
          action,
          result.errorCode ?? 'SERVER_ERROR',
          'Erro ao enviar a resposta. Tente de novo.',
        );
        failed.add(next);
      }
      await _queue.update(next);
    }
    return done();
  }

  SyncAction _failed(SyncAction action, String code, String text) =>
      action.copyWith(
        status: SyncStatus.failed,
        retryCount: action.retryCount + 1,
        lastErrorCode: code,
        lastSafeError: text,
      );
}

// ── Providers ────────────────────────────────────────────────────────────────

final fieldDispatchRemoteApiProvider = Provider<FieldDispatchRemoteApi?>((ref) {
  if (!ref.watch(remoteAuthModeProvider)) return null;
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) return null;
  return DioFieldDispatchRemoteApi(sessionHttpClient(ref, config));
});

final fieldDispatchSyncBatchApiProvider = Provider<FieldDispatchSyncBatchApi>((
  ref,
) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingBackendFieldDispatchSyncBatchApi();
  }
  return DioFieldDispatchSyncBatchApi(sessionHttpClient(ref, config));
});

final fieldDispatchSyncReplayServiceProvider =
    Provider<FieldDispatchSyncReplayService>(
      (ref) => FieldDispatchSyncReplayService(
        queue: ref.watch(replaySyncQueueRepositoryProvider),
        api: ref.watch(fieldDispatchSyncBatchApiProvider),
      ),
    );

/// `null` sem sessão: a tela mostra o carregamento ou o acesso.
final fieldDispatchRepositoryProvider = Provider<FieldDispatchRepository?>((
  ref,
) {
  final session = ref
      .watch(bootstrapSessionProvider)
      .maybeWhen(data: (v) => v, orElse: () => null);
  if (session == null) return null;
  return FieldDispatchRepository(
    tenantId: session.activeTenant.tenantId,
    userId: session.user.userId,
    queue: ref.watch(syncQueueRepositoryProvider),
    actionFactory: ref.watch(syncActionFactoryProvider),
    workOrders: ref.watch(workOrderLocalStoreProvider),
    remote:
        bootstrapMatchesLiveSession(
          session,
          ref.read(authStateProvider).asData?.value,
        )
        ? ref.watch(fieldDispatchRemoteApiProvider)
        : null,
  );
});
