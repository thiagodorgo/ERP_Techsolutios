import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_user_scope.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_test/flutter_test.dart';

/// Regressão do F1 do PR #1165 — a injeção de `work_order_id` numa foto que NÃO
/// é do usuário da sessão (foto antiga sem dono, ou foto de outro dono) lançava
/// `SyncOwnershipError` e abortava o replay DEPOIS de a criação já ter sido
/// gravada `synced`: a foto ficava sem `work_order_id` para sempre e nunca subia.
///
/// Roda na FIAÇÃO DE PRODUÇÃO (`UserScopedSyncQueueRepository`, a fila do replay
/// em `replaySyncQueueRepositoryProvider`), e não num dublê `InMemory` sem a
/// guarda de dono — por isso o teste anterior não enxergava o defeito.
WorkOrder _order(String localId) => WorkOrder(
  localId: localId,
  serverId: null,
  tenantId: 'org',
  code: 'OS-C',
  title: 't',
  customerName: 'c',
  serviceAddress: 'r',
  status: WorkOrderStatus.scheduled,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 11),
);

SyncAction _create(String localId, {String? userId = 'u'}) => SyncAction(
  clientActionId: 'create-$localId',
  tenantId: 'org',
  userId: userId,
  type: WorkOrderSyncActionTypes.create,
  payload: {'local_id': localId, 'title': 't'},
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 11),
);

SyncAction _photo(String evId, {String? userId, String? localId}) => SyncAction(
  clientActionId: evId,
  tenantId: 'org',
  userId: userId,
  type: EvidenceSyncActionTypes.workOrderPhoto,
  payload: {
    'local_evidence_id': evId,
    'local_id': ?localId,
    'kind': 'photo',
    'file_name': 'f.jpg',
    'content_type': 'image/jpeg',
    'size_bytes': 4,
  },
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 11),
);

WorkOrderEvidence _evidence(String evId, String woLocalId) => WorkOrderEvidence(
  localId: evId,
  workOrderLocalId: woLocalId,
  tenantId: 'org',
  fileName: 'f.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 4,
  captureSource: 'camera',
  syncStatus: SyncStatus.pending,
  uploadStatus: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 11),
);

CaptureWorkOrderBatchApi _api(String resultRef) => CaptureWorkOrderBatchApi(
  (batch) => [
    for (final a in batch)
      SyncActionResult(
        clientActionId: a.clientActionId,
        status: 'processed',
        resultRef: resultRef,
      ),
  ],
);

WorkOrderSyncReplayService _replayService(
  SyncQueueRepository fila,
  InMemoryWorkOrderLocalStore store,
) => WorkOrderSyncReplayService(
  queue: fila,
  api: _api('srv-1'),
  entityUpdater: buildWorkOrderSyncEntityUpdater(store),
  evidenceLocalResolver: (localEvidenceId) async =>
      (await store.findEvidence(localEvidenceId))?.workOrderLocalId,
);

void main() {
  test(
    'fila antiga: foto SEM dono e SEM local_id (anterior à separação por '
    'usuário) é mapeada no aceite da criação, sem abortar o replay',
    () async {
      final raw = InMemorySyncQueueRepository();
      final fila = UserScopedSyncQueueRepository(
        queue: raw,
        currentUserId: () => 'u',
      );
      final store = InMemoryWorkOrderLocalStore([_order('wo-local-1')]);
      await store.saveEvidence(_evidence('ev-1', 'wo-local-1'));
      await raw.enqueue(_create('wo-local-1'));
      await raw.enqueue(_photo('ev-1', userId: null));

      final result = await _replayService(fila, store).replayTenant('org');

      final actions = await raw.actionsForTenant('org');
      final photo = actions.singleWhere(
        (a) => a.type == EvidenceSyncActionTypes.workOrderPhoto,
      );
      final create = actions.singleWhere(
        (a) => a.type == WorkOrderSyncActionTypes.create,
      );
      expect(result.failed, isEmpty, reason: 'o replay não pode abortar');
      expect(create.status, SyncStatus.synced);
      expect(
        photo.payload['work_order_id'],
        'srv-1',
        reason: 'a foto antiga sai mapeada com o id devolvido pelo servidor',
      );
      final orders = await store.loadWorkOrders();
      expect(
        orders.singleWhere((o) => o.localId == 'wo-local-1').serverId,
        'srv-1',
        reason: 'a criação aceita atualiza a OS local (entityUpdater roda)',
      );
    },
  );

  test('troca de usuário: foto anexada por "a" e criação assumida por "u" — o '
      'aceite mapeia a foto sem abortar e o dono da foto não muda', () async {
    final raw = InMemorySyncQueueRepository();
    final fila = UserScopedSyncQueueRepository(
      queue: raw,
      currentUserId: () => 'u',
    );
    final store = InMemoryWorkOrderLocalStore([_order('wo-local-1')]);
    await store.saveEvidence(_evidence('ev-2', 'wo-local-1'));
    await raw.enqueue(_create('wo-local-1'));
    await raw.enqueue(_photo('ev-2', userId: 'a', localId: 'wo-local-1'));

    final result = await _replayService(fila, store).replayTenant('org');

    final photo = (await raw.actionsForTenant(
      'org',
    )).singleWhere((a) => a.type == EvidenceSyncActionTypes.workOrderPhoto);
    expect(result.failed, isEmpty);
    expect(photo.payload['work_order_id'], 'srv-1');
    expect(photo.userId, 'a', reason: 'o dono da foto não pode mudar');
  });

  test(
    'mesma sessão dona da criação e da foto: mapeia (regressão do caminho feliz)',
    () async {
      final raw = InMemorySyncQueueRepository();
      final fila = UserScopedSyncQueueRepository(
        queue: raw,
        currentUserId: () => 'u',
      );
      final store = InMemoryWorkOrderLocalStore([_order('wo-local-1')]);
      await store.saveEvidence(_evidence('ev-3', 'wo-local-1'));
      await raw.enqueue(_create('wo-local-1'));
      await raw.enqueue(_photo('ev-3', userId: 'u', localId: 'wo-local-1'));

      final result = await _replayService(fila, store).replayTenant('org');

      final photo = (await raw.actionsForTenant(
        'org',
      )).singleWhere((a) => a.type == EvidenceSyncActionTypes.workOrderPhoto);
      expect(result.failed, isEmpty);
      expect(photo.payload['work_order_id'], 'srv-1');
      expect(b104EvidenceActionReadyForBackend(photo), isTrue);
    },
  );

  test('a foto NÃO pode ser mapeada na OS errada', () async {
    final raw = InMemorySyncQueueRepository();
    final fila = UserScopedSyncQueueRepository(
      queue: raw,
      currentUserId: () => 'u',
    );
    final store = InMemoryWorkOrderLocalStore([
      _order('wo-local-1'),
      _order('wo-local-2'),
    ]);
    await store.saveEvidence(_evidence('ev-4', 'wo-local-2'));
    await store.saveEvidence(_evidence('ev-5', 'wo-local-2'));
    // só a criação da OS 1 será aceita (srv-1).
    await raw.enqueue(_create('wo-local-1'));
    // foto (dono u) da OS 2, e foto antiga (sem dono) da OS 2.
    await raw.enqueue(_photo('ev-4', userId: 'u', localId: 'wo-local-2'));
    await raw.enqueue(_photo('ev-5', userId: null));

    final result = await _replayService(fila, store).replayTenant('org');

    final actions = await raw.actionsForTenant('org');
    final p4 = actions.singleWhere((a) => a.clientActionId == 'ev-4');
    final p5 = actions.singleWhere((a) => a.clientActionId == 'ev-5');
    expect(result.failed, isEmpty, reason: 'foto de outra OS não pode abortar');
    expect(
      p4.payload['work_order_id'],
      isNull,
      reason: 'a foto da OS 2 não pode receber o id da OS 1',
    );
    expect(p5.payload['work_order_id'], isNull);
    expect(b104EvidenceActionReadyForBackend(p4), isFalse);
  });

  test(
    'app fechado e reaberto + uma vez só: a foto mapeada persiste e não duplica',
    () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([_order('wo-local-1')]);
      await store.saveEvidence(_evidence('ev-6', 'wo-local-1'));
      await raw.enqueue(_create('wo-local-1'));
      await raw.enqueue(_photo('ev-6', userId: null));

      // primeira sessão: aceite mapeia a foto.
      final primeira = UserScopedSyncQueueRepository(
        queue: raw,
        currentUserId: () => 'u',
      );
      final r1 = await _replayService(primeira, store).replayTenant('org');
      expect(r1.failed, isEmpty);

      // app fechado e reaberto: nova instância da fila escopada sobre a MESMA
      // fila crua (persistente) e novo replay — nada pode duplicar nem perder.
      final reaberta = UserScopedSyncQueueRepository(
        queue: raw,
        currentUserId: () => 'u',
      );
      final r2 = await _replayService(reaberta, store).replayTenant('org');
      expect(r2.failed, isEmpty);

      final actions = await raw.actionsForTenant('org');
      final creates = actions
          .where((a) => a.type == WorkOrderSyncActionTypes.create)
          .toList();
      final photos = actions
          .where((a) => a.type == EvidenceSyncActionTypes.workOrderPhoto)
          .toList();
      expect(creates.length, 1, reason: 'reabrir o app não duplica a criação');
      expect(photos.length, 1, reason: 'reabrir o app não duplica a foto');
      expect(
        photos.single.payload['work_order_id'],
        'srv-1',
        reason: 'a foto mapeada persiste na fila crua',
      );
      expect(creates.single.status, SyncStatus.synced);
    },
  );
}
