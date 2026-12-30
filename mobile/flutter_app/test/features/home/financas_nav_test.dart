import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_scaffold.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../support/mobile_access_test_support.dart';

void main() {
  testWidgets('sem ProviderScope nem sessão, Início e OS ficam ocultos', (
    tester,
  ) async {
    final router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => const ErpScaffold(body: SizedBox.shrink()),
        ),
      ],
    );
    addTearDown(router.dispose);
    await tester.pumpWidget(MaterialApp.router(routerConfig: router));
    await tester.pumpAndSettle();
    expect(find.text('Início'), findsNothing);
    expect(find.text('OS'), findsNothing);
    expect(find.text('Finanças'), findsNothing);
    expect(find.text('Perfil'), findsOneWidget);
  });

  for (final permission in [
    null,
    'work_orders:read',
    'expense_report:read',
    'expense_report:read_own',
  ]) {
    testWidgets('barra de navegação com permissão $permission', (tester) async {
      final session = BootstrapSession(
        activeTenant: const TenantContext(tenantId: 't', displayName: 'Teste'),
        enabledModules: const [],
        permissions: PermissionSet({?permission}),
      );
      final router = GoRouter(
        routes: [
          for (final path in ['/', '/work-orders', '/expenses', '/profile'])
            GoRoute(
              path: path,
              builder: (_, _) => ErpScaffold(body: Text('rota $path')),
            ),
        ],
      );
      addTearDown(router.dispose);
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            towMobileScreenOverride,
            bootstrapSessionProvider.overrideWith((ref) async => session),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();
      final seeOrders = permission == 'work_orders:read';
      final seeExpenses = permission?.startsWith('expense_report:') == true;
      expect(find.text('OS'), seeOrders ? findsOneWidget : findsNothing);
      expect(
        find.text('Finanças'),
        seeExpenses ? findsOneWidget : findsNothing,
      );
      final profile = find.text('Perfil');
      expect(profile, findsOneWidget);
      if (seeOrders) {
        await tester.tap(find.text('OS'));
        await tester.pumpAndSettle();
        expect(find.text('rota /work-orders'), findsOneWidget);
      }
      if (seeExpenses) {
        await tester.tap(find.text('Finanças'));
        await tester.pumpAndSettle();
        expect(find.text('rota /expenses'), findsOneWidget);
      }
      await tester.tap(profile);
      await tester.pumpAndSettle();
      expect(find.text('rota /profile'), findsOneWidget);
      final centers = [
        for (final label in [
          'Início',
          if (seeOrders) 'OS',
          if (seeExpenses) 'Finanças',
          'Perfil',
        ])
          tester.getCenter(find.text(label)).dx,
      ];
      final gaps = [
        for (var i = 1; i < centers.length; i++) centers[i] - centers[i - 1],
      ];
      for (final gap in gaps) {
        expect(gap, closeTo(gaps.first, 0.1));
      }
    });
  }
}
