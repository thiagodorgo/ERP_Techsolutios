import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_acknowledgement_screen.dart';
import 'package:drift/native.dart';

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

class _ChecklistSync implements ChecklistSyncBatchApi {
  final batches = <List<SyncAction>>[];
  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    batches.add(actions);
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
      final syncApi = _ChecklistSync();
      final replay = ChecklistSyncReplayService(
        queue: queue,
        api: syncApi,
        prepareAction: (action) =>
            prepareAcknowledgementSignatureAction(action, restoredStore),
      );
      await replay.replayTenant(session.activeTenant.tenantId);
      expect(syncApi.batches, isEmpty);
      expect(
        (await queue.pendingForTenant(
          session.activeTenant.tenantId,
        )).single.retryCount,
        0,
      );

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
      await replay.replayTenant(session.activeTenant.tenantId);
      await replay.replayTenant(session.activeTenant.tenantId);
      expect(syncApi.batches, hasLength(1));
      expect(
        syncApi.batches.single.single.clientActionId,
        action.clientActionId,
      );
      expect(
        syncApi.batches.single.single.payload['signature_attachment_id'],
        'signature-server',
      );
    },
  );
  test(
    'migração 32 para 33 conserva anexo pendente e acrescenta a origem',
    () async {
      final database = AppDatabase(
        NativeDatabase.memory(
          setup: (raw) {
            raw.execute(
              "CREATE TABLE checklist_attachments (local_id TEXT PRIMARY KEY, run_id TEXT, field_id TEXT, file_name TEXT, mime_type TEXT, size_bytes INTEGER, checksum TEXT, sync_status TEXT, local_blob_ref TEXT, upload_status TEXT, attachment_server_id TEXT, uploaded_at INTEGER, upload_error_code TEXT)",
            );
            raw.execute(
              "INSERT INTO checklist_attachments VALUES ('old','run','field','foto.png','image/png',3,NULL,'pending','blob-old','pending',NULL,NULL,NULL)",
            );
            raw.execute('PRAGMA user_version = 32');
          },
        ),
      );
      addTearDown(database.close);
      final store = DriftChecklistLocalStore(database);
      final before = (await store.loadAttachments('run', 'field')).single;
      expect(before.localBlobRef, 'blob-old');
      expect(before.uploadStatus, SyncStatus.pending);
      expect(before.captureSource, isNull);
      await store.saveAttachment(
        MobileChecklistAttachmentMetadata(
          localId: before.localId,
          runId: before.runId,
          fieldId: before.fieldId,
          fileName: before.fileName,
          mimeType: before.mimeType,
          sizeBytes: before.sizeBytes,
          syncStatus: before.syncStatus,
          localBlobRef: before.localBlobRef,
          captureSource: 'acknowledgement_signature',
        ),
      );
      final restored = (await store.loadAttachments('run', 'field')).single;
      expect(restored.captureSource, 'acknowledgement_signature');
      expect(restored.localBlobRef, 'blob-old');
      expect(
        (await database.customSelect('PRAGMA user_version').getSingle())
            .read<int>('user_version'),
        33,
      );
    },
  );
  for (final allowed in [false, true]) {
    testWidgets(
      'ciência ${allowed ? 'mostra' : 'oculta'} confirmação pela permissão do login',
      (tester) async {
        final session = BootstrapSession(
          activeTenant: devBootstrapSession.activeTenant,
          enabledModules: const [],
          permissions: PermissionSet({
            if (allowed)
              'checklist_runs:acknowledge'
            else
              'impound:yard_exit_checklist_execute',
          }),
        );
        final router = GoRouter(
          routes: [
            GoRoute(
              path: '/',
              builder: (_, _) => const ChecklistAcknowledgementScreen(
                checklistId: 'checklist',
                runId: 'run',
              ),
            ),
          ],
        );
        addTearDown(router.dispose);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              bootstrapSessionProvider.overrideWith((_) async => session),
            ],
            child: MaterialApp.router(routerConfig: router),
          ),
        );
        await tester.pumpAndSettle();
        expect(
          find.text('Confirmar ciência'),
          allowed ? findsOneWidget : findsNothing,
        );
        if (allowed) {
          expect(
            tester
                .widget<ButtonStyleButton>(
                  find
                      .ancestor(
                        of: find.text('Confirmar ciência'),
                        matching: find.byWidgetPredicate(
                          (widget) => widget is ButtonStyleButton,
                        ),
                      )
                      .first,
                )
                .onPressed,
            isNull,
          );
        }
      },
    );
  }
}
