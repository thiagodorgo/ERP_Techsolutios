import 'dart:async';
import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:flutter_test/flutter_test.dart';

class _TimeoutThenConfirm implements ChecklistSyncBatchApi {
  final batches = <List<String>>[];

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    batches.add([for (final action in actions) action.clientActionId]);
    if (batches.length == 1) throw TimeoutException('envio interrompido');
    return [
      for (final action in actions)
        SyncActionResult(
          clientActionId: action.clientActionId,
          status: 'processed',
        ),
    ];
  }
}

void main() {
  test(
    'T-07C-05: timeout após conclusão local preserva e retoma vistoria',
    () async {
      final tenant = devBootstrapSession.activeTenant.tenantId;
      final store = InMemoryChecklistLocalStore();
      final queue = InMemorySyncQueueRepository();
      final blobs = InMemoryEvidenceBlobStore();
      final repo = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        remoteApi: PendingBackendChecklistRemoteApi(),
        blobStore: blobs,
      );
      final draft = await repo.getOrStartRun(
        checklistId: 'vistoria',
        workOrderId: 'os-1',
        schemaVersion: '1',
        kind: MobileChecklistRunKind.delivery,
      );
      await store.saveRun(draft.copyWith(serverId: 'server-run-1'));
      await repo.saveAnswer(
        runId: draft.localId,
        answer: MobileChecklistAnswer(
          fieldId: 'km',
          numberValue: 12345,
          answeredAt: DateTime.utc(2026, 12, 27),
        ),
      );
      final attachment = await repo.addAttachment(
        runId: draft.localId,
        fieldId: 'foto',
        fileName: 'foto.jpg',
        mimeType: 'image/jpeg',
        bytes: Uint8List.fromList([0, 1, 127, 255]),
      );
      await repo.addMarker(
        runId: draft.localId,
        fieldId: 'danos',
        type: 'damage',
        positionLabel: 'dianteira esquerda',
      );
      await repo.completeRun(
        runId: draft.localId,
        schema: const MobileChecklistSchema(
          id: 'schema',
          checklistId: 'vistoria',
          version: '1',
          title: 'Vistoria',
          fields: [],
        ),
      );
      final before = await queue.actionsForTenant(tenant);
      expect(
        before.map((a) => a.type).toSet(),
        containsAll([
          ChecklistSyncActionTypes.answerUpsert,
          ChecklistSyncActionTypes.attachmentAttach,
          ChecklistSyncActionTypes.markerCreate,
          ChecklistSyncActionTypes.runComplete,
        ]),
      );
      final ids = before.map((a) => a.clientActionId).toSet();
      expect(ids.length, before.length);
      final api = _TimeoutThenConfirm();
      final replay = ChecklistSyncReplayService(queue: queue, api: api);
      final failed = await replay.replayTenant(tenant);
      expect(failed.synced, isEmpty);
      expect(failed.failed.map((a) => a.clientActionId).toSet(), ids);
      final after = await queue.actionsForTenant(tenant);
      expect(after.map((a) => a.clientActionId).toSet(), ids);
      for (final action in after) {
        final original = before.singleWhere(
          (a) => a.clientActionId == action.clientActionId,
        );
        expect(action.status, SyncStatus.failed);
        expect(action.retryCount, 1);
        expect(action.lastErrorCode, 'NETWORK_ERROR');
        expect(action.payload, original.payload);
      }
      final saved = (await store.loadRun(draft.localId))!;
      expect(saved.kind, MobileChecklistRunKind.delivery);
      expect(saved.status, MobileChecklistRunStatus.completed);
      expect(saved.answers['km']!.numberValue, 12345);
      expect(
        (await repo.getMarkers(draft.localId)).single.positionLabel,
        'dianteira esquerda',
      );
      expect(
        (await store.loadAttachments(
          draft.localId,
          'foto',
        )).single.localBlobRef,
        attachment.localBlobRef,
      );
      expect(
        await blobs.load(attachment.localBlobRef!),
        orderedEquals([0, 1, 127, 255]),
      );
      final confirmed = await replay.replayTenant(tenant);
      expect(confirmed.failed, isEmpty);
      expect(confirmed.synced.map((a) => a.clientActionId).toSet(), ids);
      expect(confirmed.synced.length, ids.length);
      expect(api.batches, hasLength(2));
      expect(api.batches[0], api.batches[1]);
      final finalActions = await queue.actionsForTenant(tenant);
      expect(finalActions.length, ids.length);
      expect(finalActions.every((a) => a.status == SyncStatus.synced), isTrue);
      expect(
        await blobs.load(attachment.localBlobRef!),
        orderedEquals([0, 1, 127, 255]),
      );
    },
  );
}
