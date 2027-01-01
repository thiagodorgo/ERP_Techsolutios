import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_conflict_resolution_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_test/flutter_test.dart';

WorkOrder o() => WorkOrder(
  localId: 'L',
  serverId: 'S',
  tenantId: 'T',
  code: 'c',
  title: 't',
  customerName: 'n',
  serviceAddress: 'a',
  status: WorkOrderStatus.arrived,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.conflict,
  createdAt: DateTime.utc(2026),
);
SyncAction act(String id, String type, SyncStatus st) => SyncAction(
  clientActionId: id,
  tenantId: 'T',
  userId: 'U',
  type: type,
  payload: const {'local_id': 'L', 'server_id': 'S'},
  status: st,
  createdAt: DateTime.utc(2026),
);
Dio dio(int code) {
  final d = Dio(BaseOptions(baseUrl: 'http://x'));
  d.interceptors.add(
    InterceptorsWrapper(
      onRequest: (r, h) {
        final resp = Response<Map<String, dynamic>>(
          requestOptions: r,
          statusCode: code,
          data: {
            'data': {
              'id': 'S',
              'code': 'c',
              'title': 't',
              'status': 'assigned',
              'priority': 'medium',
              'createdAt': '2026-01-01T00:00:00Z',
            },
          },
        );
        if (code == 200) {
          h.resolve(resp);
        } else {
          h.reject(
            DioException(
              requestOptions: r,
              response: resp,
              type: DioExceptionType.badResponse,
            ),
          );
        }
      },
    ),
  );
  return d;
}

void main() {
  for (final mismatch in ['organization', 'order', 'session']) {
    test(
      'G3 M4 rejects mismatched $mismatch without changing queue or order',
      () async {
        final q = InMemorySyncQueueRepository();
        final action = act(
          'a',
          'work_order.status_update',
          SyncStatus.conflict,
        );
        await q.enqueue(action);
        final original = o();
        final store = InMemoryWorkOrderLocalStore([original]);
        final service = WorkOrderConflictResolutionService(
          queue: q,
          store: store,
          isCurrentTenant: (_) => mismatch != 'session',
          fetchServerOrder: (_) async => original.copyWith(
            tenantId: mismatch == 'organization' ? 'other' : '',
            serverId: mismatch == 'order' ? 'other-order' : 'S',
            status: WorkOrderStatus.dispatched,
          ),
        );
        await expectLater(
          service.resolve(
            tenantId: 'T',
            localId: 'L',
            resolution: WorkOrderConflictResolution.acceptServer,
          ),
          throwsStateError,
        );
        expect((await q.actionsForTenant('T')).single, action);
        expect((await store.loadWorkOrders()).single, original);
      },
    );
  }
  test(
    'G3 session changes during HTTP leaves conflict and local status intact',
    () async {
      var active = true;
      final q = InMemorySyncQueueRepository();
      await q.enqueue(
        act('a', 'work_order.status_update', SyncStatus.conflict),
      );
      final original = o();
      final store = InMemoryWorkOrderLocalStore([original]);
      final service = WorkOrderConflictResolutionService(
        queue: q,
        store: store,
        isCurrentTenant: (_) => active,
        fetchServerOrder: (_) async {
          active = false;
          return original.copyWith(tenantId: '');
        },
      );
      await expectLater(
        service.resolve(
          tenantId: 'T',
          localId: 'L',
          resolution: WorkOrderConflictResolution.acceptServer,
        ),
        throwsStateError,
      );
      expect(
        (await q.actionsForTenant('T')).single.status,
        SyncStatus.conflict,
      );
      expect((await store.loadWorkOrders()).single, original);
    },
  );
  test('N1 explicit choice preserves all other actions of same OS', () async {
    final q = InMemorySyncQueueRepository();
    final preserved = [
      act('other-status', 'work_order.status_update', SyncStatus.conflict),
      act('photo', 'work_order.evidence_attach', SyncStatus.conflict),
      act('intake', 'work_order.tow_intake_complete', SyncStatus.pending),
      act('pending', 'work_order.status_update', SyncStatus.pending),
    ];
    for (final action in preserved) {
      await q.enqueue(action);
    }
    await q.enqueue(
      act('selected', 'work_order.status_update', SyncStatus.conflict),
    );
    final store = InMemoryWorkOrderLocalStore([o()]);
    await WorkOrderConflictResolutionService(
      queue: q,
      store: store,
      fetchServerOrder: DioWorkOrderRemoteApi(dio(200)).fetchWorkOrder,
    ).resolve(
      tenantId: 'T',
      localId: 'L',
      clientActionId: 'selected',
      resolution: WorkOrderConflictResolution.acceptServer,
    );
    final actions = {
      for (final a in await q.actionsForTenant('T')) a.clientActionId: a,
    };
    for (final action in preserved) {
      expect(actions[action.clientActionId], action);
    }
    expect(actions['selected']!.lastErrorCode, 'sync_server_version_kept');
    expect(actions['selected']!.status, SyncStatus.synced);
  });

  for (final code in [200, 403, 404]) {
    test('C1 Da central com a API REAL, HTTP $code', () async {
      final q = InMemorySyncQueueRepository();
      await q.enqueue(
        act('a', 'work_order.status_update', SyncStatus.conflict),
      );
      final s = InMemoryWorkOrderLocalStore([o()]);
      final api = DioWorkOrderRemoteApi(dio(code));
      Object? err;
      try {
        await WorkOrderConflictResolutionService(
          queue: q,
          store: s,
          fetchServerOrder: api.fetchWorkOrder,
        ).resolve(
          tenantId: 'T',
          localId: 'L',
          resolution: WorkOrderConflictResolution.acceptServer,
        );
      } catch (e) {
        err = e;
      }
      if (code == 200) {
        expect(err, isNull);
        expect(
          (await q.actionsForTenant('T')).single.status,
          SyncStatus.synced,
        );
        expect(
          (await s.loadWorkOrders()).single.status,
          WorkOrderStatus.dispatched,
        );
      } else {
        expect(err, isNotNull);
        expect(
          (await q.actionsForTenant('T')).single.status,
          SyncStatus.conflict,
        );
        expect(
          (await s.loadWorkOrders()).single.status,
          WorkOrderStatus.arrived,
        );
      }
    });
  }
  test('C2 Da central num conflito leva os outros conflitos da OS', () async {
    final q = InMemorySyncQueueRepository();
    await q.enqueue(act('st', 'work_order.status_update', SyncStatus.conflict));
    await q.enqueue(
      act('foto', 'work_order.evidence_attach', SyncStatus.conflict),
    );
    await q.enqueue(
      act('inicio', 'work_order.status_update', SyncStatus.pending),
    );
    final s = InMemoryWorkOrderLocalStore([o()]);
    await WorkOrderConflictResolutionService(
      queue: q,
      store: s,
      fetchServerOrder: (_) async =>
          o().copyWith(status: WorkOrderStatus.dispatched),
    ).resolve(
      tenantId: 'T',
      localId: 'L',
      resolution: WorkOrderConflictResolution.acceptServer,
    );
    final actions = {
      for (final a in await q.actionsForTenant('T')) a.clientActionId: a,
    };
    expect(actions['st']!.status, SyncStatus.synced);
    expect(actions['st']!.lastErrorCode, 'sync_server_version_kept');
    expect(actions['foto']!.status, SyncStatus.conflict);
    expect(actions['inicio']!.status, SyncStatus.pending);
    expect((await s.loadWorkOrders()).single.syncStatus, SyncStatus.conflict);
  });
}
