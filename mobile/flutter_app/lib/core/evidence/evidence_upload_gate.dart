import '../../features/work_orders/domain/work_order_models.dart';
import '../network/api_contracts.dart';
import '../sync/sync_conflict_resolver.dart';
import '../sync/sync_models.dart';
import '../sync/sync_stalled_resolver.dart';
import '../sync/sync_user_scope.dart';

/// Motivos gravados em `uploadErrorCode` quando o arquivo de uma foto de OS não é
/// enviado. A foto continua no aparelho; a Sincronização mostra o motivo.
const photoWaitingRecord = 'PHOTO_WAITING_RECORD';
const photoUnclaimed = 'PHOTO_UNCLAIMED';
const photoOtherUser = 'PHOTO_OTHER_USER';
const photoDiscarded = 'PHOTO_DISCARDED';
const photoCheckRecord = 'PHOTO_CHECK_RECORD';
const photoRecordMissing = 'PHOTO_RECORD_MISSING';
const photoUnreadable = 'PHOTO_UNREADABLE';

/// Restos de tentativa que a versão anterior deixava numa ação JÁ ACEITA (o
/// `copyWith(lastErrorCode: null)` não limpava). Lista fechada: recusa do
/// servidor e código desconhecido ficam barrados, com motivo e nova tentativa.
const _retryResidueCodes = <String>{
  'NETWORK_ERROR',
  'MISSING_RESULT',
  'SESSION_EXPIRED',
  'SESSION_CHANGED',
  'SYNC_INTERRUPTED',
  'SYNC_BUSY',
  'SERVICE_UNAVAILABLE',
  'evidence_index_unavailable',
};

/// A ação que registrou os dados desta foto, se existir.
SyncAction? photoActionFor(
  WorkOrderEvidence item,
  Iterable<SyncAction> actions,
) {
  for (final action in actions) {
    if (action.type == EvidenceSyncActionTypes.workOrderPhoto &&
        action.tenantId == item.tenantId &&
        action.clientActionId == item.localId) {
      return action;
    }
  }
  return null;
}

/// `null` = o arquivo pode subir na sessão de [owner]; senão, o motivo.
String? photoUploadBlockReason(
  WorkOrderEvidence item,
  Iterable<SyncAction> actions,
  String? owner,
) {
  final action = photoActionFor(item, actions);
  if (action == null) return photoRecordMissing;
  final code = action.lastErrorCode;
  if (code == syncDiscardedErrorCode || code == 'SUPERSEDED_BY_SERVER') {
    return photoDiscarded;
  }
  final synced = action.status == SyncStatus.synced;
  if ((action.userId?.trim() ?? '').isEmpty) {
    // Sem dono, nada no aparelho prova quem tirou a foto: a pessoa assume.
    return synced ? photoUnclaimed : photoWaitingRecord;
  }
  if (!isOwnedBy(action, owner)) return photoOtherUser;
  if (!synced) return photoWaitingRecord;
  // `evidence_id` só é gravado no aceite do servidor.
  // Versão do servidor mantida: a ação está aceita, o arquivo ainda sobe.
  if (action.payload['evidence_id'] != item.serverId ||
      (code != null &&
          code != syncServerVersionKeptErrorCode &&
          !_retryResidueCodes.contains(code))) {
    return photoCheckRecord;
  }
  return null;
}
