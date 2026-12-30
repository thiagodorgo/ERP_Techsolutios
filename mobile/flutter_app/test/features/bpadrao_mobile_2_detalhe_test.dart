import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/detalhe_os_view.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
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
        testWidgets('T-06 detalhe da OS ${theme.name} $size $scale', (t) async {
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
          await app.read(workOrderRepositoryProvider).refreshLocalState();

          fixarTela(t, size);
          t.platformDispatcher.textScaleFactorTestValue = scale;
          addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
          await gateGo(t, app, '/work-orders/$guinchoWo');

          expect(gateRoute(app), '/work-orders/$guinchoWo');
          final detalhe = find.byType(DetalheOsView);
          expect(detalhe, findsOneWidget);
          expect(
            MediaQuery.textScalerOf(t.element(detalhe)).scale(10),
            closeTo(scale * 10, 0.01),
          );
          expect(find.byKey(const Key('detalhe-os-lista')), findsOneWidget);
        });
      }
    }
  }
}
