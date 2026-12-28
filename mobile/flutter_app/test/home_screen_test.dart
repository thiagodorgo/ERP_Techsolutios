import 'package:flutter/material.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

void main() {
  testWidgets('home shows enabled expense module with own read permission', (
    tester,
  ) async {
    await tester.pumpWidget(_homeWithPermissions({'expense_report:read_own'}));
    await tester.pumpAndSettle();

    await _scrollDown(tester);
    expect(find.text('Despesas'), findsOneWidget);
  });

  testWidgets('home shows enabled expense module with all permissions', (
    tester,
  ) async {
    await tester.pumpWidget(
      _homeWithPermissions({'expense_report:read', 'expense_report:create'}),
    );
    await tester.pumpAndSettle();

    await _scrollDown(tester);
    expect(find.text('Despesas'), findsOneWidget);
  });

  testWidgets('home hides expense module with create alone', (tester) async {
    await tester.pumpWidget(_homeWithPermissions({'expense_report:create'}));
    await tester.pumpAndSettle();

    await _scrollDown(tester);
    expect(find.text('Despesas'), findsNothing);
  });

  // F01 — o atalho "Vistoria de pátio" apontava para uma rota que só existe no
  // roteador de teste. O atalho saiu do Início e nenhuma rota nova nasceu.
  testWidgets('home não mostra o atalho Vistoria de pátio', (tester) async {
    await tester.pumpWidget(_homeWithPermissions({'expense_report:create'}));
    await tester.pumpAndSettle();

    await _scrollDown(tester);
    expect(find.text('Vistoria de pátio'), findsNothing);
  });
}

Future<void> _scrollDown(WidgetTester tester) async {
  final scrollable = find.byType(Scrollable).first;
  for (var i = 0; i < 12; i++) {
    await tester.drag(scrollable, const Offset(0, -400));
    await tester.pumpAndSettle();
  }
}

Widget _homeWithPermissions(Set<String> permissions) {
  final router = GoRouter(
    routes: [
      GoRoute(
        path: '/',
        builder: (context, state) => HomeScreen(
          session: BootstrapSession(
            activeTenant: const TenantContext(
              tenantId: 'tenant-a',
              displayName: 'Tenant A',
            ),
            enabledModules: const [
              EnabledModule(
                id: 'expense_management',
                title: 'Gestão de Despesas',
                route: '/expenses',
                requiredPermissions: ['expense_report:create'],
              ),
            ],
            permissions: PermissionSet(permissions),
          ),
        ),
      ),
    ],
  );

  return ProviderScope(
    overrides: [
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore()),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(),
      ),
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}
