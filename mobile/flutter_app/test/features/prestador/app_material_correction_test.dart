import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/inventory_sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_interrupted_reclaim.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_repository.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/features/prestador/domain/prestador_models.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/materiais_usados_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

BootstrapSession _session(bool canMove) => BootstrapSession(
  activeTenant: const TenantContext(
    tenantId: 'tenant-local',
    displayName: 'Organização',
  ),
  enabledModules: const [
    EnabledModule(id: 'inventory', title: 'Estoque', route: '/inventory'),
    EnabledModule(
      id: 'work_orders',
      title: 'Ordens de serviço',
      route: '/work-orders',
    ),
  ],
  permissions: PermissionSet({
    'work_orders:update',
    if (canMove) 'stock_movements:create',
  }),
);

WorkOrder _order() => WorkOrder(
  localId: 'order-local',
  serverId: 'order-server',
  tenantId: 'tenant-local',
  code: 'OS-1',
  title: 'Serviço',
  customerName: 'Cliente',
  serviceAddress: 'Local do serviço',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 30),
);

Future<
  ({
    AppDatabase db,
    PersistentSyncQueueRepository queue,
    PrestadorRepository repo,
  })
>
_setup(bool canMove) async {
  final db = AppDatabase.openInMemory();
  final queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
  final store = DriftPrestadorLocalStore(db);
  final session = _session(canMove);
  await store.saveMaterial(
    const WorkOrderMaterial(
      localId: 'material',
      tenantId: 'tenant-local',
      workOrderLocalId: 'order-local',
      sku: 'P-1',
      name: 'Peça',
      quantity: 4,
      unit: 'un',
      syncStatus: SyncStatus.synced,
    ),
  );
  for (final id in ['source-a', 'source-b']) {
    await queue.enqueue(
      SyncAction(
        clientActionId: id,
        tenantId: 'tenant-local',
        userId: session.user.userId,
        type: InventorySyncActionTypes.materialAdd,
        payload: const {
          'work_order_local_id': 'order-local',
          'material_local_id': 'material',
          'quantity': 2,
        },
        status: SyncStatus.synced,
        createdAt: DateTime.utc(2026, 12, 30),
      ),
    );
  }
  return (
    db: db,
    queue: queue,
    repo: PrestadorRepository(
      session: session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: store,
    ),
  );
}

void main() {
  test(
    'correção conserva adições, motivo e chave; retomada não duplica o ajuste',
    () async {
      final ctx = await _setup(true);
      addTearDown(ctx.db.close);
      addTearDown(ctx.repo.dispose);
      await ctx.repo.correctMaterialQuantity(
        workOrderLocalId: 'order-local',
        materialLocalId: 'material',
        quantity: 3,
        reason: '  Conferência do uso  ',
      );
      final pending = (await ctx.queue.pendingForTenant('tenant-local')).single;
      expect(pending.type, InventorySyncActionTypes.materialCorrectQuantity);
      expect(pending.payload['reason'], 'Conferência do uso');
      expect(pending.payload['source_client_action_ids'], [
        'source-a',
        'source-b',
      ]);
      expect(
        (await DriftPrestadorLocalStore(
          ctx.db,
        ).loadMaterials('order-local')).single.quantity,
        3,
      );
      final additions = (await ctx.queue.actionsForTenant(
        'tenant-local',
      )).where((action) => action.type == InventorySyncActionTypes.materialAdd);
      expect(additions.map((action) => action.payload['quantity']), [2, 2]);
      final restored = reclaimInterruptedSyncing([
        pending.copyWith(status: SyncStatus.syncing),
      ]).single;
      expect(restored.clientActionId, pending.clientActionId);
      expect(restored.status, SyncStatus.pending);
      await ctx.queue.update(restored);
      final api = CaptureInventoryBatchApi(
        (batch) => [
          for (final action in batch)
            SyncActionResult(
              clientActionId: action.clientActionId,
              status: 'processed',
              resultRef: 'adjustment-server',
            ),
        ],
      );
      final replay = InventorySyncReplayService(
        queue: ctx.queue,
        api: api,
        workOrders: InMemoryWorkOrderLocalStore([_order()]),
      );
      await replay.replayTenant('tenant-local');
      await replay.replayTenant('tenant-local');
      expect(api.capturedBatches, hasLength(1));
      expect(
        api.capturedBatches.single.single.clientActionId,
        pending.clientActionId,
      );
      expect(
        api.capturedBatches.single.single.payload['work_order_id'],
        'order-server',
      );
    },
  );

  test('sem movimentar estoque a correção não grava nem enfileira', () async {
    final ctx = await _setup(false);
    addTearDown(ctx.db.close);
    addTearDown(ctx.repo.dispose);
    expect(ctx.repo.canCorrectMaterialQuantity, isFalse);
    await expectLater(
      ctx.repo.correctMaterialQuantity(
        workOrderLocalId: 'order-local',
        materialLocalId: 'material',
        quantity: 3,
        reason: 'Conferência',
      ),
      throwsStateError,
    );
    expect((await ctx.repo.loadMaterials('order-local')).single.quantity, 4);
    expect(await ctx.queue.pendingForTenant('tenant-local'), isEmpty);
  });

  for (final canMove in [false, true]) {
    testWidgets(
      'Editar ${canMove ? 'aparece com' : 'fica oculto sem'} permissão de movimentar',
      (tester) async {
        final queue = InMemorySyncQueueRepository();
        final repo = PrestadorRepository(
          session: _session(canMove),
          syncQueue: queue,
          actionFactory: SyncActionFactory(),
          localStore: InMemoryPrestadorLocalStore([
            const WorkOrderMaterial(
              localId: 'material',
              tenantId: 'tenant-local',
              workOrderLocalId: 'order-local',
              sku: 'P-1',
              name: 'Peça',
              quantity: 4,
              unit: 'un',
              syncStatus: SyncStatus.synced,
            ),
          ]),
        );
        addTearDown(repo.dispose);
        final orders = WorkOrderRepository(
          session: _session(canMove),
          syncQueue: queue,
          actionFactory: SyncActionFactory(),
          localStore: InMemoryWorkOrderLocalStore([_order()]),
        );
        addTearDown(orders.dispose);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              prestadorRepositoryProvider.overrideWithValue(repo),
              workOrderRepositoryProvider.overrideWithValue(orders),
            ],
            child: const MaterialApp(
              home: MateriaisUsadosScreen(workOrderId: 'order-local'),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Editar'), canMove ? findsOneWidget : findsNothing);
        expect(find.textContaining('Ler código'), findsNothing);
        if (canMove) {
          await tester.ensureVisible(find.text('Editar'));
          await tester.tap(find.text('Editar'));
          await tester.pumpAndSettle();
          expect(find.text('Corrigir quantidade'), findsOneWidget);
          await tester.tap(find.text('Cancelar'));
          await tester.pumpAndSettle();
          expect(tester.takeException(), isNull);
        }
      },
    );
  }
}
