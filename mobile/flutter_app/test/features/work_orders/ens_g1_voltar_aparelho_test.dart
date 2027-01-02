// D-26 — o voltar do aparelho vai para a tela da seta; não fecha o app.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../support/mobile_access_test_support.dart';

const _id = 'wo-voltar';

GoRouter _router(String start) => GoRouter(
  initialLocation: start,
  routes: [
    GoRoute(
      path: '/work-orders',
      builder: (_, _) => const Scaffold(body: Text('lista')),
    ),
    GoRoute(
      path: '/work-orders/:id',
      builder: (_, s) =>
          WorkOrderDetailScreen(workOrderId: s.pathParameters['id']!),
    ),
    GoRoute(
      path: '/work-orders/:id/execute',
      builder: (_, s) =>
          WorkOrderExecuteScreen(workOrderId: s.pathParameters['id']!),
    ),
  ],
);

Future<void> _pump(WidgetTester t, GoRouter router) async {
  t.view.physicalSize = const Size(800, 4000);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  await t.pumpWidget(
    ProviderScope(
      overrides: [
        towMobileScreenOverride,
        bootstrapSessionProvider.overrideWith((_) async => devBootstrapSession),
        syncQueueRepositoryProvider.overrideWithValue(
          InMemorySyncQueueRepository(),
        ),
        checklistLocalStoreProvider.overrideWithValue(
          InMemoryChecklistLocalStore(),
        ),
        workOrderRepositoryProvider.overrideWithValue(
          WorkOrderRepository(
            session: devBootstrapSession,
            syncQueue: InMemorySyncQueueRepository(),
            actionFactory: SyncActionFactory(),
            localStore: InMemoryWorkOrderLocalStore([
              WorkOrder(
                localId: _id,
                tenantId: devBootstrapSession.activeTenant.tenantId,
                code: 'OS-7',
                title: 'Remoção',
                customerName: 'Cliente',
                serviceAddress: 'Rua A, 1',
                status: WorkOrderStatus.inService,
                priority: WorkOrderPriority.normal,
                syncStatus: SyncStatus.synced,
                createdAt: DateTime.utc(2027),
              ),
            ]),
          ),
        ),
      ],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await t.pumpAndSettle();
}

String _route(GoRouter r) => r.routerDelegate.currentConfiguration.uri.path;

void main() {
  testWidgets('do atendimento ao detalhe, e do detalhe à lista', (t) async {
    final router = _router('/work-orders/$_id/execute');
    await _pump(t, router);

    expect(await t.binding.handlePopRoute(), isTrue);
    await t.pumpAndSettle();
    expect(_route(router), '/work-orders/$_id');

    expect(await t.binding.handlePopRoute(), isTrue);
    await t.pumpAndSettle();
    expect(_route(router), '/work-orders');
  });

  testWidgets('o detalhe aberto por cima da lista volta à mesma lista', (
    t,
  ) async {
    final router = _router('/work-orders');
    await _pump(t, router);
    final list = t.element(find.text('lista'));
    router.push('/work-orders/$_id').ignore();
    await t.pumpAndSettle();
    expect(find.text('lista'), findsNothing);

    expect(await t.binding.handlePopRoute(), isTrue);
    await t.pumpAndSettle();
    expect(t.element(find.text('lista')), same(list));
  });
}
