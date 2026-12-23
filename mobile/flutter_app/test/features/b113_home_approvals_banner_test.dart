import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

BootstrapSession _authorizedSession(String tenantId) => BootstrapSession(
  activeTenant: TenantContext(
    tenantId: tenantId,
    displayName: 'Organização $tenantId',
  ),
  enabledModules: const [
    EnabledModule(
      id: 'work_orders',
      title: 'Ordens de Serviço',
      route: '/work-orders',
    ),
    EnabledModule(id: 'approvals', title: 'Aprovações', route: '/approvals'),
  ],
  permissions: const PermissionSet({
    'work_orders:read',
    'work_orders:create',
    'work_orders:update',
    'work_orders:assign',
    'work_orders:status',
    'work_orders:cancel',
    'work_orders:approve',
    'expense_report:approve_manager',
  }),
);

Widget _wrap(BootstrapSession session) {
  final router = GoRouter(
    initialLocation: '/',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => HomeScreen(session: session),
      ),
    ],
  );

  return ProviderScope(
    overrides: [
      bootstrapSessionProvider.overrideWith((_) async => session),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore([]),
      ),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

void main() {
  testWidgets('APP-GRV-02 home autorizada também não mostra Aprovações', (
    tester,
  ) async {
    await tester.pumpWidget(_wrap(_authorizedSession('tenant-app-grv-a')));
    await tester.pumpAndSettle();

    expect(find.text('Aprovações'), findsNothing);
    expect(find.textContaining('aprovação'), findsNothing);
  });

  testWidgets(
    'APP-GRV-05 duas organizações autorizadas continuam sem entrada móvel',
    (tester) async {
      for (final tenantId in const ['tenant-app-grv-a', 'tenant-app-grv-b']) {
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpWidget(_wrap(_authorizedSession(tenantId)));
        await tester.pumpAndSettle();

        expect(find.text('Aprovações'), findsNothing, reason: tenantId);
        expect(
          find.textContaining('aprovação'),
          findsNothing,
          reason: tenantId,
        );
      }
    },
  );
}
