import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_comparison.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_signature_answer.dart';
import 'package:flutter_test/flutter_test.dart';

class _YardRemote extends PendingBackendChecklistRemoteApi
    implements YardChecklistRemoteApi {
  String? createdId;
  bool offline = false;
  final List<String> sentIds = [];

  @override
  Future<YardChecklistAvailability> fetchYardAvailability(
    String processId,
  ) async => YardChecklistAvailability(
    processId: processId,
    template: const MobileChecklistTemplate(
      id: 'truck-template',
      tenantId: '',
      title: 'Vistoria de caminhão',
      isRequired: false,
      schemaVersion: '2',
      status: 'active',
    ),
    schema: const MobileChecklistSchema(
      id: 'truck-template',
      checklistId: 'truck-template',
      version: '2',
      title: 'Vistoria de caminhão',
      fields: [],
    ),
  );

  @override
  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) async {
    sentIds.add(clientActionId);
    if (offline) throw const ApiTimeoutError();
    return createdId ?? 'server-yard-run';
  }

  @override
  Future<YardChecklistAvailability> fetchYardExitAvailability(
    String processId,
  ) => Future.error(const ApiNetworkError());

  @override
  Future<YardExitComparison> fetchYardExitComparison(String processId) =>
      Future.error(const ApiNetworkError());

  @override
  Future<String> createYardExitRun({
    required String processId,
    required String clientActionId,
  }) => Future.error(const ApiNetworkError());
}

class _UploadApi implements ChecklistAttachmentUploadApi {
  String status = 'pending_review';

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async => ChecklistAttachmentUploadResponse(
    attachmentId: 'attachment-1',
    status: status,
  );
}

void main() {
  test('T-07: criacao de patio envia somente processo e fase', () {
    final action = SyncAction(
      clientActionId: 'yard-action-1',
      tenantId: devBootstrapSession.activeTenant.tenantId,
      userId: devBootstrapSession.user.userId,
      type: 'checklist.yard_run_create',
      payload: const {
        'process_id': 'process-1',
        'phase': 'entry',
        'local_run_id': 'clrun-local-1',
      },
      status: SyncStatus.pending,
      createdAt: DateTime.utc(2026, 12, 7),
    );

    final encoded = const ChecklistSyncCodec().encodeRequest([action]);
    final item = (encoded['actions'] as List).single as Map;
    expect(item['type'], 'checklist.yard_run_create');
    expect(item['payload'], {'process_id': 'process-1', 'phase': 'entry'});
  });

  test('T-07: recibo de criacao remapeia o id local para o servidor', () {
    final results = const ChecklistSyncCodec().decodeResponse({
      'data': {
        'accepted': [
          {
            'client_action_id': 'yard-action-1',
            'server_run_id': 'server-run-1',
          },
        ],
      },
    });
    expect(results.single.resultRef, 'server-run-1');
  });

  test('T-07: papel de patio nao se confunde com coleta de OS', () {
    expect(
      MobileChecklistRunKind.fromServerRole('custody_yard').apiValue,
      'custody_yard',
    );
  });

  test(
    'T-07: sem rede conserva criacao e respostas e remapeia no retorno',
    () async {
      final tenant = devBootstrapSession.activeTenant.tenantId;
      final store = InMemoryChecklistLocalStore();
      final queue = InMemorySyncQueueRepository();
      final remote = _YardRemote();
      final repo = ChecklistRepository(
        session: devBootstrapSession,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: store,
        remoteApi: remote,
      );
      await repo.cacheYardAvailability('process-truck');
      final run = await repo.startYardRun('process-truck');
      await repo.saveAnswer(
        runId: run.localId,
        answer: MobileChecklistAnswer(
          fieldId: 'km',
          numberValue: 12345,
          answeredAt: DateTime.utc(2026, 12, 7),
        ),
      );
      expect(run.serverId, isNull);
      final before = await queue.pendingForTenant(tenant);
      expect(before.map((a) => a.type), [
        'checklist.yard_run_create',
        'checklist_answer.upsert',
      ]);
      remote.offline = true;
      await repo.downloadPendingRuns();
      expect((await store.loadRun(run.localId))!.serverId, isNull);
      expect((await queue.pendingForTenant(tenant)).length, 2);

      remote.offline = false;
      await repo.downloadPendingRuns();
      final saved = (await store.loadRun(run.localId))!;
      expect(saved.serverId, 'server-yard-run');
      expect(saved.answers['km']!.numberValue, 12345);
      final actions = await queue.actionsForTenant(tenant);
      expect(actions.first.status, SyncStatus.synced);
      expect(actions.last.payload['server_run_id'], 'server-yard-run');
      expect(remote.sentIds, [
        before.first.clientActionId,
        before.first.clientActionId,
      ]);
    },
  );

  test(
    'T-08: pending_review e rejeicoes preservam blob; stored limpa',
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
        remoteApi: _YardRemote(),
        blobStore: blobs,
      );
      await repo.cacheYardAvailability('process-truck');
      final run = await repo.startYardRun('process-truck');
      final att = await repo.addAttachment(
        runId: run.localId,
        fieldId: 'photo-1',
        fileName: 'foto.jpg',
        mimeType: 'image/jpeg',
        bytes: Uint8List.fromList([1, 2, 3]),
      );
      final ref = att.localBlobRef!;
      final api = _UploadApi();
      final uploader = ChecklistAttachmentUploadService(
        store: store,
        blobStore: blobs,
        api: api,
      );
      await repo.downloadPendingRuns();
      for (final status in ['pending_review', 'rejected', 'scan_failed']) {
        api.status = status;
        await uploader.uploadTenant(tenant);
        expect(await blobs.load(ref), isNotNull, reason: status);
        expect(
          (await store.loadAttachments(
            run.localId,
            'photo-1',
          )).single.localBlobRef,
          ref,
          reason: status,
        );
      }
      api.status = 'stored';
      await uploader.uploadTenant(tenant);
      expect(await blobs.load(ref), isNull);
      expect(
        (await store.loadAttachments(
          run.localId,
          'photo-1',
        )).single.localBlobRef,
        isNull,
      );
    },
  );

  test('M-12/03b: duas assinaturas e recusa mantem nome e papel', () {
    const inspector = MobileChecklistSignatureAnswer(
      status: 'signed',
      role: 'inspector',
      name: 'Assinante A',
      attachmentId: 'attachment-inspector',
    );
    const responsible = MobileChecklistSignatureAnswer(
      status: 'refused',
      role: 'responsible',
      name: 'Responsável B',
    );
    expect(
      MobileChecklistSignatureAnswer.tryDecode(inspector.encode())?.isSigned,
      isTrue,
    );
    final restored = MobileChecklistSignatureAnswer.tryDecode(
      responsible.encode(),
    );
    expect(restored?.isRefused, isTrue);
    expect(restored?.role, 'responsible');
    expect(restored?.name, 'Responsável B');
  });
}
