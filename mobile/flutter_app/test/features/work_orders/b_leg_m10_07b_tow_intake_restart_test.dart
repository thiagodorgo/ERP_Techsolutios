import 'dart:io';

import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/tow_intake_draft.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'T-07B-05: pré-entrada com OS persiste e retoma com o mesmo ID',
    () async {
      final dir = await Directory.systemTemp.createTemp('tow_intake_restart_');
      final file = File('${dir.path}/queue.db');
      final draftStore = InMemoryTowIntakeDraftStore();
      final session = BootstrapSession(
        activeTenant: const TenantContext(
          tenantId: 'tenant',
          displayName: 'Tenant',
        ),
        enabledModules: const [
          EnabledModule(id: 'work_orders', title: 'OS', route: '/work-orders'),
        ],
        permissions: PermissionSet(const {
          'work_orders:read',
          'work_orders:status',
          'work_orders:update',
          'mobile:tow:access',
          'mobile:tow:intake',
        }),
        user: const AuthenticatedUser(
          userId: 'user',
          email: 'user@example.test',
          tenantRole: 'tow_operator',
          tenantRoles: ['tow_operator'],
          scope: 'tenant',
        ),
      );
      final order = WorkOrder(
        localId: 'local',
        tenantId: 'tenant',
        code: 'OS',
        title: 'Guincho',
        customerName: 'Cliente',
        serviceAddress: 'Rua',
        status: WorkOrderStatus.inService,
        priority: WorkOrderPriority.normal,
        syncStatus: SyncStatus.synced,
        createdAt: DateTime.utc(2026),
        serverId: 'server',
        serviceType: WorkOrderServiceType.tow,
      );
      const draft = TowIntakeDraft(
        drvNumber: 'DRV-1',
        vehicle: TowIntakeVehicle(
          plate: 'ABC1D23',
          brand: 'VW',
          model: 'Gol',
          color: 'Prata',
        ),
        driver: TowIntakePerson(name: 'Motorista'),
        owner: TowIntakePerson(name: 'Proprietário'),
      );

      final db = AppDatabase(NativeDatabase(file));
      final first = ProviderContainer(
        overrides: [appDatabaseProvider.overrideWithValue(db)],
      );
      final queue = first.read(syncQueueRepositoryProvider);
      final repository = WorkOrderRepository(
        session: session,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: InMemoryWorkOrderLocalStore([order]),
        seedWorkOrders: [order],
        towIntakeDraftStore: draftStore,
      );
      await repository.load();
      final action = (await repository.completeTowWorkOrderWithIntake(
        'local',
        draft,
      )).action;
      repository.dispose();
      first.dispose();
      await db.close();

      final reopenedDb = AppDatabase(NativeDatabase(file));
      final reopened = ProviderContainer(
        overrides: [appDatabaseProvider.overrideWithValue(reopenedDb)],
      );
      final restoredQueue = reopened.read(syncQueueRepositoryProvider);
      try {
        final restored = (await restoredQueue.actionsForTenant(
          'tenant',
        )).single;
        expect(restored.clientActionId, action.clientActionId);
        expect(restored.type, 'work_order.tow_complete_with_intake');
        expect(restored.payload, action.payload);
        expect(restored.payload, {
          'work_order_id': 'server',
          'drv_number': 'DRV-1',
          'vehicle': {
            'plate': 'ABC1D23',
            'brand': 'VW',
            'model': 'Gol',
            'color': 'Prata',
          },
          'driver': {'name': 'Motorista'},
          'owner': {'name': 'Proprietário'},
          'local_id': 'local',
          'version': 'tow_intake_v1',
        });
        final failed = WorkOrderSyncReplayService(
          queue: restoredQueue,
          api: MockWorkOrderSyncBatchApi(shouldThrow: true),
          towIntakeDraftStore: draftStore,
        );
        expect(
          (await failed.replayTenant('tenant')).failed.single.clientActionId,
          action.clientActionId,
        );
        expect(
          (await restoredQueue.pendingForTenant('tenant')).single.lastErrorCode,
          'NETWORK_ERROR',
        );
        final accepted = WorkOrderSyncReplayService(
          queue: restoredQueue,
          api: MockWorkOrderSyncBatchApi(
            results: [
              SyncActionResult(
                clientActionId: action.clientActionId,
                status: 'processed',
              ),
            ],
          ),
          towIntakeDraftStore: draftStore,
        );
        expect(
          (await accepted.replayTenant('tenant')).synced.single.clientActionId,
          action.clientActionId,
        );
        expect(await restoredQueue.pendingForTenant('tenant'), isEmpty);
        expect(
          (await restoredQueue.actionsForTenant('tenant')).single.status,
          SyncStatus.synced,
        );
        expect((await accepted.replayTenant('tenant')).synced, isEmpty);
      } finally {
        reopened.dispose();
        await reopenedDb.close();
      }
    },
  );
}
