import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/checklists/data/checklist_repository.dart';
import '../../features/checklists/data/yard_entry_photo_upload.dart';
import '../../features/checklists/domain/checklist_models.dart';
import '../../features/expenses/data/expense_repository.dart';
import '../../features/repair_photos/data/repair_photos_repository.dart';
import '../../features/work_orders/data/work_order_repository.dart';
import '../../features/work_orders/domain/work_order_models.dart';
import '../auth/auth_notifier.dart';
import '../evidence/evidence_upload_gate.dart';
import '../network/api_contracts.dart';
import 'auto_sync_coordinator.dart';
import 'sync_models.dart';
import 'sync_providers.dart';
import 'sync_queue_repository.dart';
import 'sync_user_scope.dart';

/// Fotos antigas sem recibo ou sem dono identificado continuam na contagem.
bool countWorkOrderPhotoForUser(
  WorkOrderEvidence photo,
  Iterable<SyncAction> actions,
  String? userId,
) {
  final receipt = photoActionFor(photo, actions);
  return receipt == null ||
      (receipt.userId?.trim() ?? '').isEmpty ||
      isOwnedBy(receipt, userId);
}

/// A foto da vistoria é de quem a anexou (a ação registra); sem a ação, de quem
/// fez a vistoria, como no envio. Sem dono identificado, continua na contagem.
bool countChecklistPhotoForUser(
  MobileChecklistAttachmentMetadata photo,
  MobileChecklistRun run,
  Iterable<SyncAction> actions,
  String? userId,
) {
  String? author = run.executedByUserId;
  for (final action in actions) {
    if (action.type == ChecklistSyncActionTypes.attachmentAttach &&
        action.payload['local_att_id'] == photo.localId) {
      author = action.userId;
    }
  }
  final owner = author?.trim() ?? '';
  return owner.isEmpty || owner == userId?.trim();
}

final unsentRepairPhotosProvider = FutureProvider.autoDispose
    .family<int, String>((ref, tenantId) {
      ref.watch(autoSyncCoordinatorProvider);
      final repository = ref.watch(repairPhotosRepositoryProvider);
      final changes = repository.changes.listen((_) => ref.invalidateSelf());
      ref.onDispose(changes.cancel);
      return repository.pendingCount(tenantId);
    }, retry: (_, _) => null);

/// Tudo o que a pessoa da sessão ainda tem no aparelho para enviar na
/// organização [tenantId]: as ações da fila (OS, despesas, vistorias…) e as
/// fotos cujo arquivo ainda não subiu e que já não têm ação própria na fila.
/// [refs] são os ids locais que essas ações citam (para não contar duas vezes).
final unsentProvider =
    FutureProvider.family<({int count, Set<String> refs}), String>((
      ref,
      tenantId,
    ) async {
      // Quem mostra a conta a pede enquanto a tela está sendo montada, e ler a
      // pessoa ali avisaria outras telas no meio da montagem. Lê logo depois.
      await Future<void>.value();
      if (!ref.mounted) return (count: 0, refs: const <String>{});
      ref.watch(sessionKeyProvider);
      final userId = ref.watch(currentSyncUserIdProvider);
      final queue = ref.watch(syncQueueRepositoryProvider);
      if (queue case final ObservableSyncQueue observable) {
        final changes = observable.changes.listen((_) => ref.invalidateSelf());
        ref.onDispose(changes.cancel);
      }
      // O arquivo da foto sobe sem mexer na fila: relê ao fim de cada passada
      // e quando os dados do aparelho mudam.
      ref.watch(autoSyncCoordinatorProvider);
      ref.watch(workOrderRepositoryProvider);
      ref.watch(expenseRepositoryProvider);

      final all = await queue.actionsForTenant(tenantId);
      final open = all.where((a) => a.status != SyncStatus.synced).toList();
      final mine = partitionByUser(
        open,
        userId,
      ).mine.where((a) => a.status != SyncStatus.local).toList();
      final refs = <String>{
        for (final a in open) ...[
          a.clientActionId,
          for (final key in const ['local_id', 'local_att_id'])
            if (a.payload[key] case final String id) id,
        ],
      };

      var photos = 0;
      final evidence = await ref
          .read(workOrderLocalStoreProvider)
          .loadAllEvidence();
      for (final item in evidence) {
        if (item.tenantId == tenantId &&
            item.localBlobRef != null &&
            item.uploadStatus != SyncStatus.synced &&
            !refs.contains(item.localId) &&
            countWorkOrderPhotoForUser(item, all, userId)) {
          photos++;
        }
      }
      final checklists = ref.read(checklistLocalStoreProvider);
      for (final att in await checklists.loadAttachmentsPendingUpload()) {
        if (refs.contains(att.localId)) continue;
        final run = await checklists.loadRun(att.runId);
        if (run != null &&
            run.tenantId == tenantId &&
            countChecklistPhotoForUser(att, run, all, userId)) {
          photos++;
        }
      }
      // As fotos da entrada do pátio têm fila própria.
      final entryPhotos = ref.watch(yardEntryPhotoServiceProvider);
      final photoChanges = entryPhotos.changes.listen(
        (_) => ref.invalidateSelf(),
      );
      ref.onDispose(photoChanges.cancel);
      photos += await entryPhotos.pendingCount(tenantId);
      photos += await ref.watch(unsentRepairPhotosProvider(tenantId).future);
      return (count: mine.length + photos, refs: refs);
    }, retry: (_, _) => null);
