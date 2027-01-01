import 'sync_models.dart';

export 'sync_action_store_stub.dart'
    if (dart.library.io) 'sync_action_store_native.dart'
    show JsonFileSyncActionStore;

abstract class SyncActionStore {
  Future<List<SyncAction>> load();
  Future<void> save(List<SyncAction> actions);
}

/// B-SAN3-15b (P11) — o store que grava a fila numa transação do banco junto de outra gravação: `saveWithin` roda
/// `inTransaction` e depois a gravação da fila, tudo numa transação só (falha em qualquer ponto não deixa nada).
/// [sharesDatabaseWith] diz se a outra gravação usa o MESMO banco (sem isso, não há transação comum).
abstract class TransactionalSyncActionStore implements SyncActionStore {
  bool sharesDatabaseWith(Object database);

  Future<void> saveWithin(
    List<SyncAction> actions,
    Future<void> Function() inTransaction,
  );
}

class InMemorySyncActionStore implements SyncActionStore {
  InMemorySyncActionStore([List<SyncAction> seed = const <SyncAction>[]])
    : _actions = List<SyncAction>.from(seed);

  List<SyncAction> _actions;

  @override
  Future<List<SyncAction>> load() async => List.unmodifiable(_actions);

  @override
  Future<void> save(List<SyncAction> actions) async {
    _actions = List<SyncAction>.from(actions);
  }
}

class SyncActionCodec {
  const SyncActionCodec._();

  static Map<String, Object?> toJson(SyncAction action) {
    return {
      'client_action_id': action.clientActionId,
      'tenant_id': action.tenantId,
      'user_id': action.userId,
      'type': action.type,
      'payload': action.payload,
      'status': action.status.name,
      'created_at': action.createdAt.toIso8601String(),
      'retry_count': action.retryCount,
      'last_error_code': action.lastErrorCode,
      'last_safe_error': action.lastSafeError,
      'processed_at': action.processedAt?.toIso8601String(),
    };
  }

  static SyncAction fromJson(Map<String, dynamic> json) {
    return SyncAction(
      clientActionId: json['client_action_id'] as String,
      tenantId: json['tenant_id'] as String,
      userId: json['user_id'] as String?,
      type: json['type'] as String,
      payload: Map<String, Object?>.from(
        (json['payload'] as Map<dynamic, dynamic>?) ??
            const <String, Object?>{},
      ),
      status: SyncStatus.values.byName(json['status'] as String),
      createdAt: DateTime.parse(json['created_at'] as String),
      retryCount: (json['retry_count'] as num?)?.toInt() ?? 0,
      lastErrorCode: json['last_error_code'] as String?,
      lastSafeError: json['last_safe_error'] as String?,
      processedAt: json['processed_at'] == null
          ? null
          : DateTime.parse(json['processed_at'] as String),
    );
  }
}
