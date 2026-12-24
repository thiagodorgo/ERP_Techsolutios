import '../network/api_contracts.dart';
import 'sync_models.dart';

/// Escolha manual do usuário para resolver um conflito de sincronização.
enum ConflictChoice {
  /// Mantém a versão local e reenfileira para reenvio.
  keepMine,

  /// Aceita a versão do servidor (do gestor) e marca como sincronizado.
  useServer,
}

/// A criação de OS em conflito sem OS correspondente no servidor. Não há "versão do gestor" para aceitar: marcá-la como
/// sincronizada encerraria o único envio, e a leitura seguinte tiraria a OS do aparelho. A saída é reenviar; o mesmo
/// `client_action_id` impede a OS em dobro.
bool isWorkOrderCreationWithoutServerVersion(SyncAction action) {
  if (action.status != SyncStatus.conflict ||
      action.type != WorkOrderSyncActionTypes.create) {
    return false;
  }
  final ref = action.payload['result_ref'];
  if (ref is! String) return true;
  final serverId = ref.trim();
  return serverId.isEmpty || serverId.toLowerCase().startsWith('wo-local-');
}

/// Aplica a escolha manual a uma ação em conflito, retornando a ação
/// atualizada. Função pura (não persiste). Ações que não estão em conflito
/// são retornadas inalteradas.
SyncAction resolveConflictAction(
  SyncAction action,
  ConflictChoice choice, {
  DateTime? resolvedAt,
}) {
  if (action.status != SyncStatus.conflict) return action;
  if (choice == ConflictChoice.useServer &&
      isWorkOrderCreationWithoutServerVersion(action)) {
    return action;
  }
  return switch (choice) {
    ConflictChoice.keepMine => action.copyWith(
      status: SyncStatus.pending,
      retryCount: 0,
      clearLastErrorCode: true,
      clearLastSafeError: true,
      clearProcessedAt: true,
    ),
    ConflictChoice.useServer => action.copyWith(
      status: SyncStatus.synced,
      processedAt: resolvedAt ?? action.processedAt,
      clearLastErrorCode: true,
      clearLastSafeError: true,
    ),
  };
}
