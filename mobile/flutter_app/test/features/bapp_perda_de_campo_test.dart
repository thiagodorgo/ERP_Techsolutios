import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_stalled_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_user_scope.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_test/flutter_test.dart';

const s = BootstrapSession(
  activeTenant: TenantContext(tenantId: 'org', displayName: 'Org'),
  user: AuthenticatedUser(
    userId: 'u',
    email: 'x@example.com',
    tenantRole: 'operator',
    tenantRoles: ['operator'],
    scope: 'tenant',
  ),
  enabledModules: [],
  permissions: PermissionSet({}),
);

WorkOrder _order({
  String localId = 'wo-local-1',
  String? serverId,
  SyncStatus syncStatus = SyncStatus.pending,
}) => WorkOrder(
  localId: localId,
  serverId: serverId,
  tenantId: 'org',
  code: 'OS-C',
  title: 't',
  customerName: 'c',
  serviceAddress: 'r',
  status: WorkOrderStatus.scheduled,
  priority: WorkOrderPriority.normal,
  syncStatus: syncStatus,
  createdAt: DateTime.utc(2026, 6, 11),
);

SyncAction _createAction({
  String clientActionId = 'create-1',
  String? userId = 'u',
  String localId = 'wo-local-1',
  SyncStatus status = SyncStatus.pending,
  int retryCount = 0,
  String? lastErrorCode,
}) => SyncAction(
  clientActionId: clientActionId,
  tenantId: 'org',
  userId: userId,
  type: WorkOrderSyncActionTypes.create,
  payload: {'local_id': localId, 'title': 't'},
  status: status,
  createdAt: DateTime.utc(2026, 6, 11),
  retryCount: retryCount,
  lastErrorCode: lastErrorCode,
  lastSafeError: lastErrorCode == null ? null : 'erro',
  processedAt: lastErrorCode == null ? null : DateTime.utc(2026, 6, 11),
);

void main() {
  group('Fatia A — criação de OS nunca é descartada', () {
    test(
      'OS descartada e já purgada é restaurada do payload do dono, com a mesma chave',
      () async {
        final queue = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore();
        final original =
            _createAction(
              status: SyncStatus.synced,
              lastErrorCode: syncDiscardedErrorCode,
            ).copyWith(
              payload: const {
                'local_id': 'wo-local-1',
                'code': 'OS-local-9',
                'title': ' serviço ',
                'customer_name': 'cliente',
                'service_address': 'endereço',
                'priority': 'high',
                'created_at': '2026-06-11T00:00:45.000Z',
              },
            );
        await queue.enqueue(original);
        final repo = WorkOrderRepository(
          session: s,
          syncQueue: queue,
          actionFactory: SyncActionFactory(currentUserId: () => 'u'),
          localStore: store,
          allowSeedOrders: false,
        );
        await repo.load();
        final restored = (await store.loadWorkOrders()).single;
        expect(restored.localId, 'wo-local-1');
        expect(restored.title, ' serviço ');
        expect(restored.createdAt, DateTime.utc(2026, 6, 11, 0, 0, 45));
        expect(restored.customerName, 'cliente');
        expect(restored.serviceAddress, 'endereço');
        expect(restored.priority, WorkOrderPriority.high);
        expect(restored.syncStatus, SyncStatus.pending);
        final saved = (await queue.actionsForTenant('org')).single;
        expect(saved.clientActionId, original.clientActionId);
        expect(saved.status, SyncStatus.pending);
        expect(saved.userId, 'u');
        expect(saved.payload, original.payload);
      },
    );

    test('criação descartada de OUTRO dono não é ressuscitada', () async {
      final queue = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore();
      final other =
          _createAction(
            userId: 'outra-pessoa',
            status: SyncStatus.synced,
            lastErrorCode: syncDiscardedErrorCode,
          ).copyWith(
            payload: const {
              'local_id': 'wo-local-1',
              'code': 'OS-local-9',
              'title': 'serviço',
              'customer_name': 'cliente',
              'service_address': 'endereço',
              'priority': 'normal',
              'created_at': '2026-06-11T00:00:00.000Z',
            },
          );
      await queue.enqueue(other);
      final repo = WorkOrderRepository(
        session: s,
        syncQueue: queue,
        actionFactory: SyncActionFactory(currentUserId: () => 'u'),
        localStore: store,
        allowSeedOrders: false,
      );
      await repo.load();
      expect(await store.loadWorkOrders(), isEmpty);
      expect((await queue.actionsForTenant('org')).single, other);
    });

    test(
      'descarte sem dono volta à fila legada sem atribuir ou enviar',
      () async {
        final queue = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore();
        final legacy =
            _createAction(
              userId: null,
              status: SyncStatus.synced,
              lastErrorCode: syncDiscardedErrorCode,
            ).copyWith(
              payload: const {
                'local_id': 'wo-local-1',
                'code': 'OS-local-9',
                'title': 'serviço',
                'customer_name': 'cliente',
                'service_address': 'endereço',
                'priority': 'normal',
                'created_at': '2026-06-11T00:00:00.000Z',
              },
            );
        await queue.enqueue(legacy);
        final repo = WorkOrderRepository(
          session: s,
          syncQueue: queue,
          actionFactory: SyncActionFactory(currentUserId: () => 'u'),
          localStore: store,
          allowSeedOrders: false,
        );
        await repo.load();
        final saved = (await queue.actionsForTenant('org')).single;
        expect(saved.status, SyncStatus.pending);
        expect(saved.userId, isNull);
        expect(saved.payload, legacy.payload);
        expect((await store.loadWorkOrders()).single.localId, 'wo-local-1');
        final scoped = UserScopedSyncQueueRepository(
          queue: queue,
          currentUserId: () => 'u',
        );
        expect(await scoped.pendingForTenant('org'), isEmpty);
      },
    );

    test(
      'recuperação não inventa dados nem restaura OS de outro dono',
      () async {
        final queue = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore();
        await queue.enqueue(
          _createAction(
            status: SyncStatus.synced,
            lastErrorCode: syncDiscardedErrorCode,
          ),
        );
        await queue.enqueue(
          _createAction(
            clientActionId: 'outro',
            localId: 'wo-local-2',
            userId: 'outro',
            status: SyncStatus.synced,
            lastErrorCode: syncDiscardedErrorCode,
          ).copyWith(
            payload: const {
              'local_id': 'wo-local-2',
              'code': 'OS-local-2',
              'title': 't',
              'customer_name': 'c',
              'service_address': 'r',
              'priority': 'normal',
            },
          ),
        );
        final repo = WorkOrderRepository(
          session: s,
          syncQueue: queue,
          actionFactory: SyncActionFactory(currentUserId: () => 'u'),
          localStore: store,
          allowSeedOrders: false,
        );
        await repo.load();
        expect(await store.loadWorkOrders(), isEmpty);
        expect(
          (await queue.actionsForTenant(
            'org',
          )).every((a) => a.status == SyncStatus.synced),
          isTrue,
        );
      },
    );
    test(
      'A1 canDiscard recusa criação; despesa segue recusada; status_update segue descartável',
      () {
        expect(canDiscardSyncAction(WorkOrderSyncActionTypes.create), isFalse);
        expect(
          canDiscardSyncAction(ExpenseSyncActionTypes.reportCreate),
          isFalse,
        );
        expect(
          canDiscardSyncAction(WorkOrderSyncActionTypes.statusUpdate),
          isTrue,
        );
      },
    );

    test(
      'A2 resolveStalledAction(discard) e discardLegacyAction não mexem na criação',
      () {
        final stalled = _createAction(
          status: SyncStatus.failed,
          retryCount: kSyncMaxRetry,
          lastErrorCode: 'NETWORK_ERROR',
        );
        expect(
          resolveStalledAction(stalled, StalledChoice.discard),
          same(stalled),
        );
        expect(
          resolveStalledAction(stalled, StalledChoice.retry).status,
          SyncStatus.pending,
        );

        final legacy = _createAction(userId: null, status: SyncStatus.failed);
        expect(discardLegacyAction(legacy), same(legacy));
      },
    );

    test(
      'A3 criação descartada no passado volta à fila (mesma client_action_id)',
      () async {
        final fila = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore([
          _order(syncStatus: SyncStatus.pending),
        ]);
        await fila.enqueue(
          _createAction(
            status: SyncStatus.synced,
            retryCount: kSyncMaxRetry,
            lastErrorCode: syncDiscardedErrorCode,
          ),
        );
        final repo = WorkOrderRepository(
          session: s,
          syncQueue: fila,
          actionFactory: SyncActionFactory(currentUserId: () => 'u'),
          localStore: store,
          evidenceBlobStore: InMemoryEvidenceBlobStore(),
          allowSeedOrders: false,
        );
        await repo.load();

        final actions = await fila.actionsForTenant('org');
        expect(actions.single.clientActionId, 'create-1');
        expect(actions.single.status, SyncStatus.pending);
        expect(actions.single.lastErrorCode, isNull);
        expect(actions.single.lastSafeError, isNull);
        expect(actions.single.processedAt, isNull);
      },
    );
  });

  group('Fatia B — foto de OS sem internet sobe depois do aceite', () {
    test(
      'B1 foto nova carrega local_id e, após o aceite, usa o id do servidor',
      () async {
        final fila = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore();
        final repo = WorkOrderRepository(
          session: s,
          syncQueue: fila,
          actionFactory: SyncActionFactory(currentUserId: () => 'u'),
          localStore: store,
          evidenceBlobStore: InMemoryEvidenceBlobStore(),
          allowSeedOrders: false,
        );
        final os = (await repo.createWorkOrder(
          title: 't',
          customerName: 'c',
          serviceAddress: 'r',
          priority: WorkOrderPriority.normal,
        )).workOrder;
        await repo.attachEvidence(
          workOrderLocalId: os.localId,
          fileName: 'f.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 4,
          captureSource: 'camera',
          bytes: Uint8List(4),
        );

        final photo0 = (await fila.actionsForTenant(
          'org',
        )).singleWhere((a) => a.type == EvidenceSyncActionTypes.workOrderPhoto);
        expect(photo0.payload['local_id'], os.localId);
        expect(b104EvidenceActionReadyForBackend(photo0), isFalse);

        await WorkOrderSyncReplayService(
          queue: fila,
          api: CaptureWorkOrderBatchApi(
            (batch) => [
              for (final a in batch)
                SyncActionResult(
                  clientActionId: a.clientActionId,
                  status: 'processed',
                  resultRef: 'srv-1',
                ),
            ],
          ),
          entityUpdater: buildWorkOrderSyncEntityUpdater(store),
        ).replayTenant('org');

        final photo1 = (await fila.actionsForTenant(
          'org',
        )).singleWhere((a) => a.type == EvidenceSyncActionTypes.workOrderPhoto);
        expect(photo1.payload['work_order_id'], 'srv-1');
        expect(b104EvidenceActionReadyForBackend(photo1), isTrue);
      },
    );

    test(
      'B2 foto antiga (só local_evidence_id) também mapeia após o aceite',
      () async {
        final fila = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore([
          _order(localId: 'wo-local-9'),
        ]);
        await store.saveEvidence(
          WorkOrderEvidence(
            localId: 'woevid-local-9',
            workOrderLocalId: 'wo-local-9',
            tenantId: 'org',
            fileName: 'f.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: 4,
            captureSource: 'camera',
            syncStatus: SyncStatus.pending,
            uploadStatus: SyncStatus.pending,
            createdAt: DateTime.utc(2026, 6, 11),
          ),
        );
        await fila.enqueue(
          _createAction(localId: 'wo-local-9', status: SyncStatus.pending),
        );
        await fila.enqueue(
          SyncAction(
            clientActionId: 'woevid-local-9',
            tenantId: 'org',
            userId: 'u',
            type: EvidenceSyncActionTypes.workOrderPhoto,
            payload: const {
              'local_evidence_id': 'woevid-local-9',
              'kind': 'photo',
              'file_name': 'f.jpg',
              'content_type': 'image/jpeg',
              'size_bytes': 4,
            },
            status: SyncStatus.pending,
            createdAt: DateTime.utc(2026, 6, 11),
          ),
        );

        await WorkOrderSyncReplayService(
          queue: fila,
          api: CaptureWorkOrderBatchApi(
            (batch) => [
              for (final a in batch)
                SyncActionResult(
                  clientActionId: a.clientActionId,
                  status: 'processed',
                  resultRef: 'srv-9',
                ),
            ],
          ),
          entityUpdater: buildWorkOrderSyncEntityUpdater(store),
          evidenceLocalResolver: (localEvidenceId) async =>
              (await store.findEvidence(localEvidenceId))?.workOrderLocalId,
        ).replayTenant('org');

        final photo = (await fila.actionsForTenant(
          'org',
        )).singleWhere((a) => a.type == EvidenceSyncActionTypes.workOrderPhoto);
        expect(photo.payload['work_order_id'], 'srv-9');
        expect(b104EvidenceActionReadyForBackend(photo), isTrue);
      },
    );

    test('B3 blob só some quando o servidor confirma; nunca duplica', () async {
      final fila = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore();
      final blobStore = InMemoryEvidenceBlobStore();
      final bytes = Uint8List.fromList([1, 2, 3, 4]);
      final repo = WorkOrderRepository(
        session: s,
        syncQueue: fila,
        actionFactory: SyncActionFactory(currentUserId: () => 'u'),
        localStore: store,
        evidenceBlobStore: blobStore,
        allowSeedOrders: false,
      );
      final os = (await repo.createWorkOrder(
        title: 't',
        customerName: 'c',
        serviceAddress: 'r',
        priority: WorkOrderPriority.normal,
      )).workOrder;
      final ev = await repo.attachEvidence(
        workOrderLocalId: os.localId,
        fileName: 'f.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: bytes.length,
        captureSource: 'camera',
        bytes: bytes,
      );
      expect(ev.localBlobRef, isNotNull);

      // a criação é aceita e a foto ganha o id do servidor.
      await WorkOrderSyncReplayService(
        queue: fila,
        api: CaptureWorkOrderBatchApi(
          (batch) => [
            for (final a in batch)
              SyncActionResult(
                clientActionId: a.clientActionId,
                status: 'processed',
                resultRef: 'srv-1',
              ),
          ],
        ),
        entityUpdater: buildWorkOrderSyncEntityUpdater(store),
      ).replayTenant('org');

      // metadados aceitos: a evidência ganha serverId (evidence_id) e o upload fica pendente.
      await EvidenceSyncReplayService(
        queue: fila,
        api: const _AcceptedEvidenceApi(),
        entityUpdater: buildEvidenceSyncEntityUpdater(store),
      ).replayTenant('org');
      final withServer = await store.findEvidence(ev.localId);
      expect(withServer!.serverId, isNotNull);

      // servidor recusa guardar → blob continua no aparelho.
      final rejected = await EvidenceBinaryUploadService(
        canUpload: (_) async => true,
        store: store,
        blobStore: blobStore,
        api: const _RejectingUploadApi(),
      ).uploadTenant('org');
      expect(rejected.conflicts.length, 1);
      expect(await blobStore.load(ev.localBlobRef!), bytes);

      // a pessoa tenta de novo (o upload volta a ficar pendente).
      await store.saveEvidence(
        (await store.findEvidence(
          ev.localId,
        ))!.copyWith(uploadStatus: SyncStatus.pending),
      );

      // servidor confirma guardar → blob apaga; envio seguinte não repete (nunca duplica).
      final uploadApi = _CountingUploadApi();
      final done = await EvidenceBinaryUploadService(
        canUpload: (_) async => true,
        store: store,
        blobStore: blobStore,
        api: uploadApi,
      ).uploadTenant('org');
      expect(done.uploaded.length, 1);
      expect(uploadApi.count, 1);
      expect(await blobStore.load(ev.localBlobRef!), isNull);

      await EvidenceBinaryUploadService(
        canUpload: (_) async => true,
        store: store,
        blobStore: blobStore,
        api: uploadApi,
      ).uploadTenant('org');
      expect(
        uploadApi.count,
        1,
        reason: 'envio repetido não pode duplicar a foto',
      );
    });
  });
}

class _AcceptedEvidenceApi implements EvidenceSyncBatchApi {
  const _AcceptedEvidenceApi();

  @override
  Future<EvidenceSyncBatchResponse> sendBatch(List<SyncAction> actions) async {
    return EvidenceSyncBatchResponse(
      clientBatchId: 'b',
      summary: EvidenceSyncSummary(
        received: actions.length,
        accepted: actions.length,
        rejected: 0,
        conflicts: 0,
        alreadyApplied: 0,
      ),
      accepted: [
        for (final a in actions)
          EvidenceSyncItemResult(
            clientEvidenceId: a.clientActionId,
            status: EvidenceSyncItemStatus.accepted,
            evidenceId: 'evidence:org:${a.clientActionId}',
          ),
      ],
      rejected: const [],
      conflicts: const [],
      alreadyApplied: const [],
    );
  }
}

class _RejectingUploadApi implements EvidenceUploadApi {
  const _RejectingUploadApi();

  @override
  Future<EvidenceUploadResponse> upload(EvidenceUploadRequest request) async {
    throw const ApiConflictError();
  }
}

class _CountingUploadApi implements EvidenceUploadApi {
  _CountingUploadApi();

  int count = 0;

  @override
  Future<EvidenceUploadResponse> upload(EvidenceUploadRequest request) async {
    count++;
    return EvidenceUploadResponse(
      evidenceId: request.evidenceId,
      fileId: 'file-1',
      status: 'stored',
      sizeBytes: request.sizeBytes,
      contentType: request.contentType,
      sha256: request.sha256,
      uploadedAt: DateTime.utc(2026, 6, 11, 13),
    );
  }
}
