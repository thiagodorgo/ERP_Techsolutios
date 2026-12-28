import 'dart:async';

import 'package:uuid/uuid.dart';

import '../../../core/network/api_error.dart';
import '../../../core/sync/sync_models.dart';
import '../domain/authority_removal.dart';
import 'authority_removal_store.dart';

/// A fila da autoridade. Toda ação tem DONO (a credencial) e toda leitura ou
/// envio filtra por ele: o pedido de uma credencial nunca aparece nem sai por
/// outra. As gravações e os envios são em série: uma ação sai uma vez.
class AuthorityRemovalQueue {
  AuthorityRemovalQueue(this.store, {Uuid uuid = const Uuid()}) : _uuid = uuid;

  final AuthorityRemovalStore store;
  final Uuid _uuid;

  Future<void> _writes = Future<void>.value();
  Future<void> _drains = Future<void>.value();

  Future<T> _serial<T>(Future<T> Function() body) {
    final result = _writes.then((_) => body());
    _writes = result.then((_) {}, onError: (Object _) {});
    return result;
  }

  /// Grava no aparelho ANTES de qualquer envio.
  Future<SyncAction> enqueue(String owner, AuthorityRemovalDraft draft) {
    if (owner.isEmpty) throw StateError('Pedido sem dono.');
    return _serial(() async {
      final id = _uuid.v4();
      final action = SyncAction(
        clientActionId: id,
        tenantId: owner,
        userId: owner,
        type: kAuthorityRemovalActionType,
        payload: {...draft.toPayload(), 'client_action_id': id},
        status: SyncStatus.pending,
        createdAt: DateTime.now().toUtc(),
      );
      await store.saveQueue([...await store.loadQueue(), action]);
      return action;
    });
  }

  Future<List<SyncAction>> actionsOf(String owner) => _serial(() async {
    final all = await store.loadQueue();
    return all
        .where((action) => owner.isNotEmpty && action.userId == owner)
        .toList(growable: false);
  });

  Future<void> _replace(SyncAction next) => _serial(() async {
    final all = await store.loadQueue();
    await store.saveQueue([
      for (final action in all)
        action.clientActionId == next.clientActionId ? next : action,
    ]);
  });

  /// "Tentar de novo" de um "Não enviado": a MESMA chave e o mesmo corpo.
  Future<void> retry(String owner, String clientActionId) async {
    for (final action in await actionsOf(owner)) {
      if (action.clientActionId == clientActionId &&
          action.status == SyncStatus.failed) {
        await _replace(
          action.copyWith(
            status: SyncStatus.pending,
            clearLastErrorCode: true,
            clearProcessedAt: true,
          ),
        );
      }
    }
  }

  /// As já enviadas até [before] saem da fila: a lista do servidor as cobre.
  Future<void> pruneSent(String owner, DateTime before) => _serial(() async {
    final all = await store.loadQueue();
    await store.saveQueue([
      for (final action in all)
        if (!(action.userId == owner &&
            action.status == SyncStatus.synced &&
            (action.processedAt?.isBefore(before) ?? false)))
          action,
    ]);
  });

  /// Envia as pendentes de [owner] enquanto [stillOwner] confirma a sessão.
  /// Devolve o motivo da falha, ou `null` se concluir ou a sessão mudar.
  Future<AuthoritySendFailure?> drain(
    String owner, {
    required bool Function() stillOwner,
    required Future<void> Function(Map<String, Object?> body) send,
  }) {
    final result = _drains.then((_) async {
      for (final action in await actionsOf(owner)) {
        if (action.status != SyncStatus.pending) continue;
        if (!stillOwner()) return null;
        try {
          await send(action.payload);
        } on ApiReplayDeferredError {
          return null;
        } on AuthoritySendError catch (error) {
          if (!stillOwner()) return null;
          if (error.failure == AuthoritySendFailure.rejected) {
            await _replace(
              action.copyWith(
                status: SyncStatus.failed,
                lastErrorCode: error.failure.name,
              ),
            );
            continue;
          }
          await _replace(action.copyWith(retryCount: action.retryCount + 1));
          return error.failure;
        }
        await _replace(
          action.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
          ),
        );
      }
      return null;
    });
    _drains = result.then((_) {}, onError: (Object _) {});
    return result;
  }
}
