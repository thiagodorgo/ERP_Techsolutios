import 'package:erp_techsolutions_mobile/features/location/ui/location_consent_view.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_list_screen.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/shared/ui/profile_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart';
import '../support/location_gate_test_support.dart';

void main() {
  setUpAll(loadRoboto);

  for (final theme in AppThemeMode.values) {
    for (final size in const [Size(360, 640), Size(390, 812), Size(390, 844)]) {
      for (final scale in const [1.0, 1.3, 2.0]) {
        testWidgets('T-06 · jornada MB2 em ${theme.name} $size $scale', (
          t,
        ) async {
          final world = GateWorld(
            accepted: true,
            cacheBootstrap: true,
            themeStore: InMemoryThemeModeStore({
              themeStorageKey(gateUser): theme.storageKey,
            }),
          )..signIn();
          final app = await pumpGateApp(t, world);
          app.read(networkStatusProvider.notifier).setOffline();
          await app
              .read(workOrderLocalStoreProvider)
              .saveWorkOrder(guinchoOrder().copyWith(tenantId: gateTenant));
          fixarTela(t, size);
          t.platformDispatcher.textScaleFactorTestValue = scale;
          addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);

          const routes = <String, Type>{
            '/work-orders': WorkOrderListScreen,
            '/location': LocationConsentView,
            '/sync': SyncScreen,
            '/profile': ProfileScreen,
          };
          for (final route in routes.entries) {
            await gateGo(t, app, route.key);
            final tela = find.byType(route.value);
            expect(tela, findsOneWidget, reason: route.key);
            expect(
              MediaQuery.textScalerOf(t.element(tela)).scale(10),
              closeTo(scale * 10, 0.01),
              reason: route.key,
            );
            if (route.value == ProfileScreen) {
              final selector = find.byType(ThemeSelector);
              await t.ensureVisible(selector);
              expect(selector, findsOneWidget);
            }
            expect(t.takeException(), isNull, reason: route.key);
          }

          await t.pumpWidget(
            await guinchoApp(
              GuinchoCenario(
                runs: [guinchoColeta(n: 2, done: false), guinchoEntrega()],
                offline: true,
                remote: GuinchoRemote.offline,
              ),
              theme: temaDe(theme),
            ),
          );
          await t.pumpAndSettle();
          expect(find.byType(WorkOrderExecuteScreen), findsOneWidget);
          expect(find.textContaining('OS-2891'), findsWidgets);
          expect(t.takeException(), isNull, reason: 'Execução da OS');
        });
      }
    }
  }
}
