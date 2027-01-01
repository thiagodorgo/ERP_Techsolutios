import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/sync/sync_action_store.dart';
import '../../../core/sync/sync_models.dart';
import '../domain/authority_removal.dart';
import 'authority_removal_store_stub.dart'
    if (dart.library.io) 'authority_removal_store_native.dart';

export 'authority_removal_store_stub.dart'
    if (dart.library.io) 'authority_removal_store_native.dart'
    show FileAuthorityRemovalStore;

/// O tipo da ação na fila própria da autoridade.
const String kAuthorityRemovalActionType = 'authority.removal.create';
const String kAuthorityRemovalPhotoActionType = 'authority.removal.photo';

/// O último "Meus pedidos" que o servidor devolveu a UMA credencial.
class AuthoritySnapshot {
  const AuthoritySnapshot({required this.updatedAt, required this.items});

  final DateTime updatedAt;
  final List<AuthorityRequestItem> items;
}

/// Guarda da autoridade no aparelho: a fila (nunca apagada por sair ou trocar
/// de credencial) e o retrato de leitura (apagado ao sair).
abstract interface class AuthorityRemovalStore {
  Future<List<SyncAction>> loadQueue();
  Future<void> saveQueue(List<SyncAction> actions);
  Future<AuthoritySnapshot?> readSnapshot(String owner);
  Future<void> writeSnapshot(String owner, AuthoritySnapshot snapshot);
  Future<void> clearSnapshot(String owner);
}

// A entrada web injeta seu store em memória. Este é o fallback vigente.
AuthorityRemovalStore createAuthorityRemovalStore(Ref ref) =>
    FileAuthorityRemovalStore();

class InMemoryAuthorityRemovalStore implements AuthorityRemovalStore {
  final InMemorySyncActionStore _queue = InMemorySyncActionStore();
  final Map<String, AuthoritySnapshot> _snapshots = {};

  @override
  Future<List<SyncAction>> loadQueue() => _queue.load();

  @override
  Future<void> saveQueue(List<SyncAction> actions) => _queue.save(actions);

  @override
  Future<AuthoritySnapshot?> readSnapshot(String owner) async =>
      _snapshots[owner];

  @override
  Future<void> writeSnapshot(String owner, AuthoritySnapshot snapshot) async =>
      _snapshots[owner] = snapshot;

  @override
  Future<void> clearSnapshot(String owner) async => _snapshots.remove(owner);
}
