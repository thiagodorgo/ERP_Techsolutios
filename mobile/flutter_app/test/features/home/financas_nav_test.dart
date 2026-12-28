import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_scaffold.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

void main() {
  for (final permission in [
    null,
    'expense_report:read',
    'expense_report:read_own',
  ]) {
    testWidgets('barra de navegação com permissão $permission', (tester) async {
      final session = BootstrapSession(
        activeTenant: const TenantContext(tenantId: 't', displayName: 'Teste'),
        enabledModules: const [],
        permissions: PermissionSet({if (permission != null) permission}),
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
            bootstrapSessionProvider.overrideWith((ref) async => session),
          ],
          child: MaterialApp.router(routerConfig: router),
        ),
      );
      await tester.pumpAndSettle();
      expect(
        find.text('Finanças'),
        permission == null ? findsNothing : findsOneWidget,
      );
      final profile = find.text('Perfil');
      expect(profile, findsOneWidget);
      if (permission != null) {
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
          'OS',
          if (permission != null) 'Finanças',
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
