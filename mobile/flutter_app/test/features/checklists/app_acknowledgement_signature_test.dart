import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:flutter_test/flutter_test.dart';

class _Upload implements ChecklistAttachmentUploadApi {
  bool online = false;
  final requests = <ChecklistAttachmentUploadRequest>[];

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async {
    requests.add(request);
    if (!online) throw StateError('offline');
    return const ChecklistAttachmentUploadResponse(
      attachmentId: 'signature-server',
      status: 'stored',
    );
  }
}

void main() {
  test(
    'ciência offline conserva desenho; só confirma após upload stored e mantém a chave',
    () async {
      final database = AppDatabase.openInMemory();
      addTearDown(database.close);
      final store = DriftChecklistLocalStore(database);
      final queue = PersistentSyncQueueRepository(
        DriftSyncActionStore(database),
      );
      final blobs = InMemoryEvidenceBlobStore();
      final session = devBootstrapSession;
      await store.saveSchema(
        const MobileChecklistSchema(
          id: 'schema',
          checklistId: 'checklist',
          version: '1',
          title: 'Vistoria',
          fields: [
            MobileChecklistField(
              id: 'field',
              type: MobileChecklistFieldType.text,
              label: 'Observação',
              required: false,
              order: 1,
            ),
          ],
        ),
      );
      await store.saveRun(
        MobileChecklistRun(
          localId: 'run-local',
          serverId: 'run-server',
          tenantId: session.activeTenant.tenantId,
          checklistId: 'checklist',
          workOrderId: 'order',
          schemaVersion: '1',
          status: MobileChecklistRunStatus.inProgress,
          executedByUserId: session.user.userId,
          startedAt: DateTime.utc(2026, 12, 30),
          syncStatus: SyncStatus.pending,
          answers: const {},
        ),
      );
      final repo = ChecklistRepository(
        session: session,
        remoteApi: const PendingBackendChecklistRemoteApi(),
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        blobStore: blobs,
        completionDatabase: database,
      );
      addTearDown(repo.dispose);
      final bytes = Uint8List.fromList([
        137,
        80,
        78,
        71,
        13,
        10,
        26,
        10,
        1,
        2,
        3,
      ]);
      await repo.acknowledge(
        runId: 'run-local',
        acknowledgedByName: 'Responsável',
        acknowledgedByRole: 'Cliente',
        signatureBytes: bytes,
      );
      final action = (await queue.pendingForTenant(
        session.activeTenant.tenantId,
      )).single;
      final restoredStore = DriftChecklistLocalStore(database);
      final attachment = (await restoredStore.loadAttachments(
        'run-local',
        'field',
      )).single;
      expect(await blobs.load(attachment.localBlobRef!), bytes);
      expect(
        await prepareAcknowledgementSignatureAction(action, restoredStore),
        isNull,
      );
      final api = _Upload();
      final upload = ChecklistAttachmentUploadService(
        store: restoredStore,
        blobStore: blobs,
        api: api,
      );
      await upload.uploadTenant(session.activeTenant.tenantId);
      expect(await blobs.load(attachment.localBlobRef!), bytes);
      expect(
        await prepareAcknowledgementSignatureAction(action, restoredStore),
        isNull,
      );
      api.online = true;
      await upload.uploadTenant(session.activeTenant.tenantId);
      expect(await blobs.load(attachment.localBlobRef!), isNull);
      expect(
        api.requests
            .map((request) => request.metadata['clientActionId'])
            .toSet(),
        {attachment.localId},
      );
      expect(
        api.requests.every((request) => request.acknowledgementSignature),
        isTrue,
      );
      expect(api.requests.last.metadata['signerRole'], 'Cliente');
      final prepared = (await prepareAcknowledgementSignatureAction(
        action,
        restoredStore,
      ))!;
      expect(prepared.clientActionId, action.clientActionId);
      final encoded = const ChecklistSyncCodec().encodeRequest([prepared]);
      final payload =
          ((encoded['actions'] as List).single as Map)['payload'] as Map;
      expect(
        (payload['metadata'] as Map)['signatureAttachmentId'],
        'signature-server',
      );
      expect(payload.toString(), isNot(contains(bytes.toString())));
    },
  );
}
