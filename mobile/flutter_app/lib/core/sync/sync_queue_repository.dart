import 'dart:async';

import '../network/api_contracts.dart';
import 'sync_models.dart';
import 'sync_interrupted_reclaim.dart';
import 'sync_action_store.dart';

abstract class SyncQueueRepository {
  Future<void> enqueue(SyncAction action);
  Future<List<SyncAction>> pendingForTenant(String tenantId);
  Future<List<SyncAction>> actionsForTenant(String tenantId);
  Future<void> update(SyncAction action);
}

// O replay só devolve a pendente a versão que marcou como syncing.
Future<void> restoreInterruptedReplay(
  SyncQueueRepository queue,
  SyncAction marked,
  SyncAction pending,
) async {
  final reclaimed = reclaimInterruptedSyncing([marked]).single;
  if (queue is PersistentSyncQueueRepository) {
    await queue.restoreInterrupted(marked, reclaimed, pending);
    return;
  }
  final actions = await queue.actionsForTenant(marked.tenantId);
  if (actions.contains(marked) || actions.contains(reclaimed)) {
    await queue.update(pending);
  }
}

const expenseConflictRefActionKey = '_expense_conflict_ref_action';
const expenseConflictRefValueKey = '_expense_conflict_ref_value';

/// Troca uma ação ainda em conflito por sua continuação numa única gravação.
/// A comparação impede duas confirmações concorrentes de gerarem dois envios.
abstract interface class AtomicConflictRekey {
  Future<bool> rekeyConflict(
    SyncAction expected,
    SyncAction replacement,
    bool Function() allowed,
  );
}

bool _validExpenseRekey(SyncAction expected, SyncAction replacement) {
  if (expected.type != ExpenseSyncActionTypes.itemCreate ||
      expected.lastErrorCode != 'payload_mismatch' ||
      replacement.clientActionId.trim().isEmpty) {
    return false;
  }
  if (replacement.clientActionId != expected.clientActionId &&
      (expected.payload[expenseConflictRefActionKey] !=
              expected.clientActionId ||
          expected.payload[expenseConflictRefValueKey] !=
              expected.payload['result_ref'] ||
          expected.payload['result_ref'] == null)) {
    return false;
  }
  final payload = Map<String, Object?>.of(expected.payload)
    ..remove('result_ref')
    ..remove(expenseConflictRefActionKey)
    ..remove(expenseConflictRefValueKey);
  return expected.copyWith(
        clientActionId: replacement.clientActionId,
        payload: payload,
        status: SyncStatus.pending,
        retryCount: 0,
        clearLastErrorCode: true,
        clearLastSafeError: true,
        clearProcessedAt: true,
      ) ==
      replacement;
}

/// B-SAN3-15b (P11) — a fila que grava um lote de ações na MESMA transação de outra gravação do banco, dentro da cauda
/// serializada da fila (nenhuma mutação concorrente se perde). Fora da interface [SyncQueueRepository]: os fakes de
/// fila dos testes não mudam.
abstract class TransactionalSyncQueue implements SyncQueueRepository {
  bool canCommitWith(Object database);

  Future<void> enqueueAllWithin(
    List<SyncAction> actions,
    Future<void> Function() inTransaction,
  );
}

/// B-APP-ORG (F70-2) — a fila que avisa quando muda (enfileirar, atualizar,
/// gravar em lote), para quem conta pendências recalcular. Fora da interface
/// [SyncQueueRepository]: os fakes de fila dos testes não mudam.
abstract class ObservableSyncQueue {
  /// Um evento depois de cada mutação da fila (com sucesso ou não).
  Stream<void> get changes;
}

class PersistentSyncQueueRepository
    implements
        TransactionalSyncQueue,
        ObservableSyncQueue,
        AtomicConflictRekey {
  PersistentSyncQueueRepository(this._store);

  final SyncActionStore _store;

  // Síncrono: quem conta já recalcula quando a mutação devolve o controle.
  final StreamController<void> _changes = StreamController<void>.broadcast(
    sync: true,
  );

  @override
  Stream<void> get changes => _changes.stream;

  // B-O6R-11 (Ω6R-QUA-005) — `enqueue` e `update` são read-modify-write da fila INTEIRA
  // (`load()` → altera → `save(tudo)`). A fila é UMA instância partilhada
  // (`syncQueueRepositoryProvider`) por replay, conflitos e repositórios de feature: duas
  // mutações concorrentes liam o MESMO retrato e a última `save` apagava a outra. Este
  // encadeamento executa as mutações uma de cada vez, na ordem de chegada. Leituras não passam
  // por ele. Protege esta instância; o conserto definitivo (append/upsert atômico no
  // `SyncActionStore`) é a pendência P-MOBILE-FILA-RMW-STORE.
  Future<void> _tail = Future<void>.value();

  Future<T> _serialized<T>(Future<T> Function() op) {
    // F70-2: toda mutação passa por aqui; ao terminar, a fila avisa.
    final run = _tail.then((_) => op()).whenComplete(() => _changes.add(null));
    // Erro de uma mutação não trava a fila: a próxima roda mesmo assim, e o erro continua
    // chegando a quem chamou, por `run`.
    _tail = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  @override
  Future<void> enqueue(SyncAction action) => _serialized(() async {
    if (action.tenantId.trim().isEmpty) {
      throw ArgumentError.value(
        action.tenantId,
        'tenantId',
        'tenantId is required',
      );
    }

    final actions = await _store.load();
    if (actions.any(
      (existing) => existing.clientActionId == action.clientActionId,
    )) {
      return;
    }

    await _store.save([...actions, action]);
  });

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async {
    final actions = await actionsForTenant(tenantId);
    return actions
        .where(
          (action) =>
              action.status == SyncStatus.pending ||
              action.status == SyncStatus.failed ||
              action.status == SyncStatus.conflict,
        )
        .toList(growable: false);
  }

  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) async {
    final actions = await _store.load();
    return actions
        .where((action) => action.tenantId == tenantId)
        .toList(growable: false);
  }

  @override
  Future<void> update(SyncAction action) => _serialized(() async {
    final actions = await _store.load();
    await _store.save([
      for (final existing in actions)
        if (existing.clientActionId == action.clientActionId)
          action
        else
          existing,
    ]);
  });

  Future<void> restoreInterrupted(
    SyncAction marked,
    SyncAction reclaimed,
    SyncAction pending,
  ) => _serialized(() async {
    final actions = await _store.load();
    final index = actions.indexWhere(
      (action) => action == marked || action == reclaimed,
    );
    if (index < 0) return;
    final next = List<SyncAction>.of(actions);
    next[index] = pending;
    await _store.save(next);
  });

  @override
  Future<bool> rekeyConflict(
    SyncAction expected,
    SyncAction replacement,
    bool Function() allowed,
  ) => _serialized(() async {
    final actions = await _store.load();
    final i = actions.indexWhere(
      (a) => a.clientActionId == expected.clientActionId,
    );
    if (!allowed() ||
        i < 0 ||
        actions[i] != expected ||
        expected.status != SyncStatus.conflict ||
        !_validExpenseRekey(expected, replacement) ||
        (replacement.clientActionId != expected.clientActionId &&
            actions.any(
              (a) => a.clientActionId == replacement.clientActionId,
            ))) {
      return false;
    }
    final next = List<SyncAction>.of(actions);
    next[i] = replacement;
    await _store.save(next);
    return true;
  });

  @override
  bool canCommitWith(Object database) {
    final store = _store;
    return store is TransactionalSyncActionStore &&
        store.sharesDatabaseWith(database);
  }

  // B-SAN3-15b (P11) — pela MESMA cauda do `enqueue` e do `update` (ordem de travas do §2.2: cauda do C → cauda da
  // fila → transação). `inTransaction` nunca chama a fila: reentrar na cauda travaria.
  @override
  Future<void> enqueueAllWithin(
    List<SyncAction> actions,
    Future<void> Function() inTransaction,
  ) {
    return _serialized(() => _commitWithin(actions, inTransaction));
  }

  Future<void> _commitWithin(
    List<SyncAction> actions,
    Future<void> Function() inTransaction,
  ) async {
    final store = _store;
    if (store is! TransactionalSyncActionStore) {
      throw StateError('material_unit_db_mismatch');
    }
    for (final action in actions) {
      if (action.tenantId.trim().isEmpty) {
        throw ArgumentError.value(
          action.tenantId,
          'tenantId',
          'tenantId is required',
        );
      }
    }
    final current = await store.load();
    final known = {for (final a in current) a.clientActionId};
    // Deduplica por `clientActionId`, como o `enqueue`.
    final fresh = [
      for (final action in actions)
        if (known.add(action.clientActionId)) action,
    ];
    await store.saveWithin([...current, ...fresh], inTransaction);
  }
}

class InMemorySyncQueueRepository
    implements SyncQueueRepository, ObservableSyncQueue, AtomicConflictRekey {
  final Map<String, SyncAction> _actionsById = <String, SyncAction>{};

  // Síncrono: quem conta já recalcula quando a mutação devolve o controle.
  final StreamController<void> _changes = StreamController<void>.broadcast(
    sync: true,
  );

  @override
  Stream<void> get changes => _changes.stream;

  @override
  Future<void> enqueue(SyncAction action) async {
    if (action.tenantId.trim().isEmpty) {
      throw ArgumentError.value(
        action.tenantId,
        'tenantId',
        'tenantId is required',
      );
    }

    _actionsById.putIfAbsent(action.clientActionId, () => action);
    _changes.add(null);
  }

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async {
    return _actionsById.values
        .where((action) => action.tenantId == tenantId)
        .where(
          (action) =>
              action.status == SyncStatus.pending ||
              action.status == SyncStatus.failed ||
              action.status == SyncStatus.conflict,
        )
        .toList(growable: false);
  }

  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) async {
    return _actionsById.values
        .where((action) => action.tenantId == tenantId)
        .toList(growable: false);
  }

  @override
  Future<bool> rekeyConflict(
    SyncAction expected,
    SyncAction replacement,
    bool Function() allowed,
  ) async {
    if (!allowed() ||
        _actionsById[expected.clientActionId] != expected ||
        expected.status != SyncStatus.conflict ||
        !_validExpenseRekey(expected, replacement) ||
        (replacement.clientActionId != expected.clientActionId &&
            _actionsById.containsKey(replacement.clientActionId))) {
      return false;
    }
    _actionsById.remove(expected.clientActionId);
    _actionsById[replacement.clientActionId] = replacement;
    _changes.add(null);
    return true;
  }

  @override
  Future<void> update(SyncAction action) async {
    _actionsById[action.clientActionId] = action;
    _changes.add(null);
  }
}
