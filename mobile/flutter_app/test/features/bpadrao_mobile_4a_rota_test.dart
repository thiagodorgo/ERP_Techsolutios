import 'package:erp_techsolutions_mobile/app/app.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/shared/ui/campo_kit.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/diagnostico_app_tela.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../capturas/captura_helper.dart';
import '../support/location_gate_test_support.dart';

class _Bootstrap extends BootstrapNotifier {
  @override
  Future<BootstrapSession> build() async => gateSession();
}

void main() {
  setUpAll(() async {
    await loadRoboto();
    if (capturasDir != null) await loadMaterialIcons();
  });

  testWidgets('T-10 · o atalho do Início abre o diagnóstico aprovado', (
    t,
  ) async {
    final world = GateWorld(accepted: true, cacheBootstrap: true)..signIn();
    final app = await pumpGateApp(
      t,
      world,
      extraOverrides: [bootstrapNotifierProvider.overrideWith(_Bootstrap.new)],
    );
    expect(gateRoute(app), '/');

    final atalho = find.byKey(const Key('home-diagnostico'));
    await t.scrollUntilVisible(atalho, 160);
    expect(atalho, findsOneWidget);
    await t.tap(atalho);
    await settleGate(t);
    expect(gateRoute(app), '/diagnostics');
    expect(find.byType(DiagnosticoAppTela), findsOneWidget);

    await t.tap(find.byTooltip('Voltar para o perfil'));
    await settleGate(t);
    expect(gateRoute(app), '/profile');
  });

  for (final mode in AppThemeMode.values) {
    for (final size in const [Size(360, 640), Size(390, 812), Size(390, 844)]) {
      for (final scale in const [1.0, 1.3, 2.0]) {
        testWidgets('T-14 · diagnóstico ${mode.name} $size $scale sem rede', (
          t,
        ) async {
          final world = GateWorld(
            accepted: true,
            cacheBootstrap: true,
            themeStore: InMemoryThemeModeStore({
              themeStorageKey(gateUser): mode.storageKey,
            }),
          )..signIn();
          await world.queue.enqueue(
            SyncAction(
              clientActionId: 'os-demo',
              tenantId: gateTenant,
              type: 'work_order.status_update',
              payload: const {'local_id': 'os-demo'},
              status: SyncStatus.failed,
              createdAt: DateTime.utc(2026, 12, 29),
              lastSafeError: 'Não foi possível enviar a atualização.',
            ),
          );

          final app = await pumpGateApp(
            t,
            world,
            extraOverrides: [
              bootstrapNotifierProvider.overrideWith(_Bootstrap.new),
            ],
          );
          fixarTela(t, size);
          t.platformDispatcher.textScaleFactorTestValue = scale;
          addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
          await t.pumpWidget(
            UncontrolledProviderScope(
              container: app,
              child: const RepaintBoundary(
                key: capturaKey,
                child: ErpMobileApp(),
              ),
            ),
          );
          app.read(networkStatusProvider.notifier).setOffline();
          await gateGo(t, app, '/diagnostics');

          final tela = find.byType(DiagnosticoAppTela);
          expect(tela, findsOneWidget);
          final context = t.element(tela);
          expect(
            MediaQuery.textScalerOf(context).scale(10),
            closeTo(scale * 10, 0.01),
          );
          final cabecalho = find
              .descendant(
                of: find.byType(CampoCabecalho),
                matching: find.byType(Material),
              )
              .first;
          expect(
            t.widget<Material>(cabecalho).color,
            temaDe(mode).colorScheme.surface,
          );
          final voltar = find.byWidgetPredicate(
            (widget) =>
                widget is IconButton &&
                widget.tooltip == 'Voltar para o perfil',
          );
          expect(t.getSize(voltar).width, greaterThanOrEqualTo(48));
          expect(t.getSize(voltar).height, greaterThanOrEqualTo(48));
          expect(find.textContaining('Sem conexão.'), findsOneWidget);
          expect(find.text(gateOrganizationName), findsWidgets);

          if (size == const Size(390, 844) &&
              scale == 1 &&
              capturasDir != null) {
            await t.pumpAndSettle();
            await capturar(t, 'diagnostico-${mode.name}', pixelRatio: 1);
          }

          final lista = find
              .descendant(of: tela, matching: find.byType(Scrollable))
              .first;
          await t.scrollUntilVisible(
            find.text('Não foi possível enviar a atualização.'),
            140,
            scrollable: lista,
          );
          final fila = find.widgetWithText(OutlinedButton, 'Ver fila de envio');
          await t.scrollUntilVisible(fila, 140, scrollable: lista);
          await t.ensureVisible(fila);
          await t.pumpAndSettle();
          expect(t.getSize(fila).width, greaterThanOrEqualTo(48));
          expect(t.getSize(fila).height, greaterThanOrEqualTo(48));
          expect(t.takeException(), isNull);
          await t.tap(fila);
          await settleGate(t);
          expect(find.byType(SyncScreen), findsOneWidget);
        });
      }
    }
  }
}
