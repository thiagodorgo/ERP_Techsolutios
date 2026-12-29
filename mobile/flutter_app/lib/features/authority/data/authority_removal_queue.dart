import 'dart:async';
import 'dart:typed_data';

import 'package:uuid/uuid.dart';

import '../../../core/evidence/evidence_blob_store_contract.dart';
import '../../../core/network/api_error.dart';
import '../../../core/sync/sync_models.dart';
import '../domain/authority_removal.dart';
import 'authority_photo_upload.dart';
import 'authority_removal_store.dart';

/// A fila da autoridade. Toda ação tem DONO (a credencial) e toda leitura ou
/// envio filtra por ele: o pedido de uma credencial nunca aparece nem sai por
/// outra. As gravações e os envios são em série: uma ação sai uma vez.
class AuthorityRemovalQueue {
  AuthorityRemovalQueue(
    this.store, {
    required EvidenceBlobStore blobStore,
    Uuid uuid = const Uuid(),
  }) : _blobStore = blobStore,
       _uuid = uuid;

  final AuthorityRemovalStore store;
  final EvidenceBlobStore _blobStore;
  final Uuid _uuid;

  Future<void> _writes = Future<void>.value();
  Future<void> _drains = Future<void>.value();

  Future<T> _serial<T>(Future<T> Function() body) {
    final result = _writes.then((_) => body());
    _writes = result.then((_) {}, onError: (Object _) {});
    return result;
  }

  /// Grava no aparelho ANTES de qualquer envio.
  Future<SyncAction> enqueue(
    String owner,
    AuthorityRemovalDraft draft, {
    List<AuthorityRemovalPhotoInput> photos = const [],
    void Function(int count)? onPhotosNotSaved,
  }) {
    if (owner.isEmpty) throw StateError('Pedido sem dono.');
    if (photos.length > 4) throw ArgumentError('O pedido aceita até 4 fotos.');
    // A tela pode reutilizar a lista de captura enquanto a fila grava em série.
    final captured = [
      for (final photo in photos)
        AuthorityRemovalPhotoInput(
          Uint8List.fromList(photo.bytes),
          photo.fileName,
          photo.contentType,
        ),
    ];
    return _serial(() async {
      final all = await store.loadQueue();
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
      final dependents = <SyncAction>[];
      for (final photo in captured) {
        final String blob;
        try {
          blob = await _blobStore.save(
            photo.bytes,
            contentType: photo.contentType,
          );
        } catch (_) {
          // Uma foto indisponível não impede o pedido nem as outras fotos.
          continue;
        }
        dependents.add(
          SyncAction(
            clientActionId: _uuid.v4(),
            tenantId: owner,
            userId: owner,
            type: kAuthorityRemovalPhotoActionType,
            payload: {
              'parent_action_id': id,
              'blob_ref': blob,
              'file_name': photo.fileName,
              'content_type': photo.contentType,
            },
            status: SyncStatus.pending,
            createdAt: action.createdAt,
          ),
        );
      }
      try {
        await store.saveQueue([...all, action, ...dependents]);
      } catch (_) {
        // The queue write is atomic. Only blobs staged by this attempt lack
        // an owner in the persisted queue.
        for (final dependent in dependents) {
          try {
            await _blobStore.delete(dependent.payload['blob_ref'] as String);
          } catch (_) {
            // Keep the original write failure and attempt the other blobs.
          }
        }
        rethrow;
      }
      onPhotosNotSaved?.call(captured.length - dependents.length);
      return action;
    });
  }

  Future<List<SyncAction>> actionsOf(String owner) =>
      _actionsOf(owner, kAuthorityRemovalActionType);

  /// Quantas fotos de cada pedido ainda não foram confirmadas pelo servidor.
  Future<Map<String, int>> pendingPhotosOf(String owner) async {
    final pending = <String, int>{};
    for (final action in await _actionsOf(
      owner,
      kAuthorityRemovalPhotoActionType,
    )) {
      final parent = action.payload['parent_action_id'];
      if (parent is! String || action.status == SyncStatus.synced) continue;
      pending[parent] = (pending[parent] ?? 0) + 1;
    }
    return pending;
  }

  Future<List<SyncAction>> _actionsOf(
    String owner,
    String type,
  ) => _serial(() async {
    final all = await store.loadQueue();
    return all
        .where(
          (action) =>
              owner.isNotEmpty && action.userId == owner && action.type == type,
        )
        .toList(growable: false);
  });

  bool _sameAction(SyncAction action, SyncAction other) =>
      action.userId == other.userId &&
      action.type == other.type &&
      action.clientActionId == other.clientActionId;

  Future<void> _replace(SyncAction next, {bool Function()? stillOwner}) =>
      _serial(() async {
        if (stillOwner?.call() == false) return;
        final all = await store.loadQueue();
        if (stillOwner?.call() == false) return;
        await store.saveQueue([
          for (final action in all) _sameAction(action, next) ? next : action,
        ]);
      });

  Future<void> _confirmRemoval(
    SyncAction parent,
    AuthorityRemovalReceipt receipt,
    bool Function() stillOwner,
  ) => _serial(() async {
    if (!stillOwner()) return;
    final all = await store.loadQueue();
    if (!stillOwner()) return;
    bool dependsOnParent(SyncAction action) =>
        action.userId == parent.userId &&
        action.type == kAuthorityRemovalPhotoActionType &&
        action.payload['parent_action_id'] == parent.clientActionId;

    final target = receipt.photoTargetRef;
    // O b legado confirma o pedido, mas não pode liberar seus dependentes.
    if (target == null && all.any(dependsOnParent)) return;
    await store.saveQueue([
      for (final action in all)
        if (_sameAction(action, parent))
          action.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
          )
        else if (dependsOnParent(action))
          action.copyWith(
            payload: {...action.payload, 'photo_target_ref': target},
          )
        else
          action,
    ]);
  });

  /// "Tentar de novo" de um "Não enviado": a MESMA chave e o mesmo corpo.
  Future<void> retry(
    String owner,
    String clientActionId, {
    bool Function()? stillOwner,
  }) async {
    for (final action in await actionsOf(owner)) {
      if (action.clientActionId == clientActionId &&
          action.status == SyncStatus.failed) {
        await _replace(
          action.copyWith(
            status: SyncStatus.pending,
            clearLastErrorCode: true,
            clearProcessedAt: true,
          ),
          stillOwner: stillOwner,
        );
      }
    }
  }

  // O logout enfileira a limpeza atrás de gravações já iniciadas.
  Future<void> writeSnapshot(
    String owner,
    AuthoritySnapshot snapshot, {
    required bool Function() stillOwner,
  }) => _serial(() async {
    if (stillOwner()) await store.writeSnapshot(owner, snapshot);
  });

  Future<void> clearSnapshot(String owner) =>
      _serial(() => store.clearSnapshot(owner));

  /// As já enviadas até [before] saem da fila: a lista do servidor as cobre.
  Future<void> pruneSent(
    String owner,
    DateTime before, {
    bool Function()? stillOwner,
  }) => _serial(() async {
    if (stillOwner?.call() == false) return;
    final all = await store.loadQueue();
    if (stillOwner?.call() == false) return;
    await store.saveQueue([
      for (final action in all)
        if (!(action.userId == owner &&
            action.type == kAuthorityRemovalActionType &&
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
    required Future<AuthorityRemovalReceipt> Function(Map<String, Object?> body)
    send,
    AuthorityPhotoSender? sendPhoto,
  }) {
    final result = _drains.then((_) async {
      if (!stillOwner()) return null;
      for (final action in await actionsOf(owner)) {
        if (action.status != SyncStatus.pending) continue;
        if (!stillOwner()) return null;
        final AuthorityRemovalReceipt receipt;
        try {
          receipt = await send(action.payload);
        } on ApiReplayDeferredError {
          return null;
        } on AuthoritySendError catch (error) {
          if (!stillOwner()) return null;
          if (error.failure == AuthoritySendFailure.sessionEnded) {
            return error.failure;
          }
          if (error.failure == AuthoritySendFailure.rejected) {
            await _replace(
              action.copyWith(
                status: SyncStatus.failed,
                lastErrorCode: error.failure.name,
              ),
              stillOwner: stillOwner,
            );
            continue;
          }
          await _replace(
            action.copyWith(retryCount: action.retryCount + 1),
            stillOwner: stillOwner,
          );
          return error.failure;
        }
        if (!stillOwner()) return null;
        await _confirmRemoval(action, receipt, stillOwner);
      }
      if (sendPhoto == null || !stillOwner()) return null;
      return _drainPhotos(owner, stillOwner, sendPhoto);
    });
    _drains = result.then((_) {}, onError: (Object _) {});
    return result;
  }

  Future<AuthoritySendFailure?> _drainPhotos(
    String owner,
    bool Function() stillOwner,
    AuthorityPhotoSender send,
  ) async {
    AuthoritySendFailure? failure;
    for (final action in await _actionsOf(
      owner,
      kAuthorityRemovalPhotoActionType,
    )) {
      if (!stillOwner()) return null;
      final target = action.payload['photo_target_ref'] as String?;
      if (target == null) continue;
      final blob = action.payload['blob_ref'] as String;
      if (action.status != SyncStatus.synced) {
        final bytes = await _blobStore.load(blob);
        if (!stillOwner()) return null;
        if (bytes == null) throw StateError('Foto pendente sem blob local.');
        final String status;
        try {
          status = await send(
            target,
            action.clientActionId,
            AuthorityRemovalPhotoInput(
              bytes,
              action.payload['file_name'] as String,
              action.payload['content_type'] as String,
            ),
          );
        } on ApiReplayDeferredError {
          return null;
        } on AuthoritySendError catch (error) {
          if (!stillOwner()) return null;
          if (error.failure != AuthoritySendFailure.rejected) {
            return error.failure;
          }
          failure = error.failure;
          continue;
        }
        if (!stillOwner()) return null;
        if (!authorityPhotoStored(status)) {
          failure ??= AuthoritySendFailure.transient;
          continue;
        }
        await _replace(
          action.copyWith(status: SyncStatus.synced),
          stillOwner: stillOwner,
        );
      }
      if (!stillOwner()) return null;
      // A confirmação persistida permite repetir só a limpeza após reiniciar.
      await _blobStore.delete(blob);
      await _serial(() async {
        if (!stillOwner()) return;
        final all = await store.loadQueue();
        if (!stillOwner()) return;
        await store.saveQueue([
          for (final current in all)
            if (!_sameAction(current, action)) current,
        ]);
      });
    }
    return failure;
  }
}
