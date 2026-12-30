import '../network/api_contracts.dart';
import 'sync_action_routing.dart';
import 'sync_models.dart';

const syncServerVersionKeptErrorCode = 'sync_server_version_kept';

/// Escolha manual do usuário para resolver um conflito de sincronização.
enum ConflictChoice {
  /// Mantém a versão local e reenfileira para reenvio.
  keepMine,

  /// Aceita a versão do servidor (do gestor) e marca como sincronizado.
  useServer,
}

/// Lista FECHADA dos tipos de ação de CRIAÇÃO cujo envio pode carregar algo que o servidor nunca
/// recebeu. Nesses tipos, "Versão do gestor" só existe quando o servidor DEVOLVEU a versão dele
/// (ver [_readServerVersion]); sem versão, a única saída é "Enviar de novo" — o mesmo
/// `client_action_id` impede o item em dobro. Família/constante NOVA não entra aqui por fora: tem de
/// ser adicionada de forma deliberada; o teste do bloco percorre esta lista fechada e quebra se um
/// tipo de criação — ou uma família inteira — nascer sem estar listado.
const Set<String> creationActionTypes = {
  // OS.
  WorkOrderSyncActionTypes.create,
  // Despesa (relatório, item, envio, comprovante).
  ExpenseSyncActionTypes.reportCreate,
  ExpenseSyncActionTypes.itemCreate,
  ExpenseSyncActionTypes.reportSubmit,
  ExpenseSyncActionTypes.receiptAttach,
  // Vistoria: início (yard_run_create) e registros.
  yardRunCreateActionType,
  ChecklistSyncActionTypes.runCreate,
  ChecklistSyncActionTypes.answerUpsert,
  ChecklistSyncActionTypes.runComplete,
  ChecklistSyncActionTypes.markerCreate,
  ChecklistSyncActionTypes.divergenceCreate,
  ChecklistSyncActionTypes.acknowledgementCreate,
  ChecklistSyncActionTypes.attachmentAttach,
  // Ajuste de material: só aceita a versão remota quando há recibo comprovado.
  InventorySyncActionTypes.materialCorrectQuantity,
  // Itens de cobrança da entrada.
  EntryChargeSyncActionTypes.compositionCreate,
  // Evidência.
  EvidenceSyncActionTypes.workOrderPhoto,
  EvidenceSyncActionTypes.workOrderSignature,
  EvidenceSyncActionTypes.workOrderObservation,
  EvidenceSyncActionTypes.fieldPhoto,
  EvidenceSyncActionTypes.fieldSignature,
  EvidenceSyncActionTypes.fieldObservation,
};

/// A versão que o servidor devolveu num conflito de criação, se houver. Cada família grava em chave
/// própria: a OS grava `result_ref` (o `server_id` do conflito); a vistoria grava
/// `conflict_server_id`. Em despesa, uma referência isolada pode pertencer a
/// outro lançamento ou relatório e não é prova da versão desta ação.
String? _readServerVersion(SyncAction action) {
  for (final key in const ['result_ref', 'conflict_server_id']) {
    final ref = action.payload[key];
    if (ref is! String) continue;
    final serverId = ref.trim();
    if (serverId.isEmpty) continue;
    if (serverId.toLowerCase().startsWith('wo-local-')) continue;
    return serverId;
  }
  return null;
}

/// A criação em conflito SEM versão no servidor. Não há "versão do gestor" para aceitar: marcá-la como
/// sincronizada encerraria o único envio, e a leitura seguinte tiraria o item do aparelho (ou, em
/// dinheiro, deixaria a cobrança/despesa como "sincronizada" sem nunca ter chegado). A saída é
/// reenviar; o mesmo `client_action_id` impede o item em dobro. Em colisões
/// de despesa, uma nova chave só pode ser usada após comprovação específica.
bool isCreationWithoutServerVersion(SyncAction action) {
  if (action.status != SyncStatus.conflict ||
      !creationActionTypes.contains(action.type)) {
    return false;
  }
  // A referência de um recibo de despesa pode pertencer a outra ação ou a
  // outro relatório. O contrato do lote não comprova a identidade do item.
  if (ExpenseSyncActionTypes.supported.contains(action.type)) return true;
  return _readServerVersion(action) == null;
}

/// Aplica a escolha manual a uma ação em conflito, retornando a ação
/// atualizada. Função pura (não persiste). Ações que não estão em conflito
/// são retornadas inalteradas. A criação sem versão no servidor RECUSA
/// "Versão do gestor": retorna a ação inalterada (segue em conflito).
SyncAction resolveConflictAction(
  SyncAction action,
  ConflictChoice choice, {
  DateTime? resolvedAt,
}) {
  if (action.status != SyncStatus.conflict) return action;
  if (choice == ConflictChoice.useServer &&
      isCreationWithoutServerVersion(action)) {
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
      lastErrorCode: syncServerVersionKeptErrorCode,
      clearLastSafeError: true,
    ),
  };
}
