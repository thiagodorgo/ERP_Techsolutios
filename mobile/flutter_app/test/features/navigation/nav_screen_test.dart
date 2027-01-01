import 'dart:io';
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/navigation/application/nav_providers.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_route_source.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_settings.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/nav_map.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/nav_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/abrir_no_gps_button.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import 'nav_test_doubles.dart';
import '../../capturas/captura_helper.dart'
    show capturaKey, capturar, loadRoboto, temaDe, loadMaterialIcons;

WorkOrder order() => WorkOrder(
  localId: 'order-test',
  serverId: 'work-test',
  tenantId: 'org-test',
  assignedUserId: 'user-test',
  code: 'OS teste',
  title: 'Coleta',
  customerName: 'Cliente de teste',
  serviceAddress: 'Endereço de teste',
  status: WorkOrderStatus.enRoute,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2027),
  serviceType: WorkOrderServiceType.tow,
);

BootstrapSession session({
  NavSettings settings = const NavSettings(mode: NavMode.open),
  bool statusPermission = true,
  bool updatePermission = true,
  bool towPermission = true,
  bool screen = true,
}) => BootstrapSession(
  activeTenant: const TenantContext(
    tenantId: 'org-test',
    displayName: 'Organização teste',
  ),
  enabledModules: const [],
  permissions: PermissionSet({
    if (statusPermission) 'work_orders:status',
    if (updatePermission) 'work_orders:update',
    if (towPermission) 'mobile:tow:access',
  }),
  user: const AuthenticatedUser(
    userId: 'user-test',
    email: 'test@example.invalid',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
  screenAccess: MobileScreenAccess.fromFields(
    towAllowed: true,
    home: 'mobile.workOrders',
    screens: [if (screen) 'mobile.towExecution'],
  ),
  navigation: settings,
);

void main() {
  late NavRig rig;
  late List<NavMapSpec> maps;
  setUp(() {
    rig = NavRig();
    maps = [];
  });
  tearDown(() {
    rig.controller.dispose();
    unawaited(rig.fixes.stream.close());
  });

  Future<void> unmount(WidgetTester tester) async {
    await tester.pumpWidget(const SizedBox());
    // dispose libera os plugins em Future; drena a microtarefa de cleanup.
    await tester.pump();
  }

  Future<ProviderContainer> mount(
    WidgetTester tester, {
    NavSettings settings = const NavSettings(mode: NavMode.open),
    Size size = const Size(390, 812),
    ThemeData? theme,
    bool statusPermission = true,
  }) async {
    tester.view.physicalSize = size;
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);
    final router = GoRouter(
      initialLocation: '/navigate',
      routes: [
        GoRoute(
          path: '/navigate',
          builder: (_, _) => NavJourneyView(
            order: order(),
            leg: NavLeg.pickup,
            settings: settings,
            controller: rig.controller,
          ),
        ),
        GoRoute(
          path: '/work-orders/order-test/execute',
          builder: (_, _) =>
              const Scaffold(body: Text('Atendimento existente')),
        ),
        GoRoute(
          path: '/work-orders/order-test',
          builder: (_, _) => const Scaffold(body: Text('Detalhe existente')),
        ),
      ],
    );
    addTearDown(router.dispose);
    final container = ProviderContainer(
      overrides: [
        bootstrapSessionProvider.overrideWith(
          (ref) async => session(statusPermission: statusPermission),
        ),
        navMapBuilderProvider.overrideWithValue((spec) {
          maps.add(spec);
          return const ColoredBox(color: Colors.grey, key: Key('map-double'));
        }),
      ],
    );
    addTearDown(container.dispose);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: RepaintBoundary(
          key: capturaKey,
          child: MaterialApp.router(
            theme: theme ?? ErpMobileTheme.light(),
            routerConfig: router,
          ),
        ),
      ),
    );
    await tester.pump();
    return container;
  }

  for (final theme in AppThemeMode.values) {
    for (final scale in [1.0, 1.5]) {
      testWidgets('captura L2 navegação ${theme.name} $scale', (tester) async {
        await tester.runAsync(loadRoboto);
        await tester.runAsync(loadMaterialIcons);
        tester.platformDispatcher.textScaleFactorTestValue = scale;
        addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
        await mount(tester, theme: temaDe(theme));
        rig.fixes.stream.add(fix());
        await tester.pumpAndSettle();
        expect(tester.takeException(), isNull);
        await capturar(
          tester,
          '${Platform.environment['L2_CAPTURE_PHASE'] ?? 'depois'}-navegacao-${theme.name}-$scale',
          pixelRatio: 1,
        );
        await unmount(tester);
      });
    }
  }

  for (final enabled in [true, false]) {
    testWidgets('captura L2 GPS 360 navegar $enabled', (tester) async {
      await tester.runAsync(loadRoboto);
      await tester.runAsync(loadMaterialIcons);
      tester.view.physicalSize = const Size(360, 812);
      tester.view.devicePixelRatio = 1;
      tester.platformDispatcher.textScaleFactorTestValue = 1.5;
      addTearDown(tester.view.reset);
      addTearDown(tester.platformDispatcher.clearTextScaleFactorTestValue);
      final settings = enabled
          ? const NavSettings(mode: NavMode.open)
          : const NavSettings.off();
      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            navAndroidProvider.overrideWithValue(true),
            navSettingsProvider.overrideWithValue(settings),
            bootstrapSessionProvider.overrideWith(
              (_) async => session(settings: settings),
            ),
          ],
          child: RepaintBoundary(
            key: capturaKey,
            child: MaterialApp(
              theme: ErpMobileTheme.light(),
              home: Scaffold(
                body: Padding(
                  padding: const EdgeInsets.all(16),
                  child: AbrirNoGpsBotao(wo: order()),
                ),
              ),
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(find.text('Navegar'), enabled ? findsOneWidget : findsNothing);
      expect(find.text('Abrir no GPS'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await capturar(
        tester,
        '${Platform.environment['L2_CAPTURE_PHASE'] ?? 'depois'}-gps-360-navegar-$enabled',
        pixelRatio: 1,
      );
      await unmount(tester);
    });
  }

  testWidgets('L2-22 aviso recolhe em movimento e volta no recálculo', (
    tester,
  ) async {
    await mount(tester);
    rig.fixes.stream.add(fix());
    await tester.pumpAndSettle();
    expect(find.text(navCarWarning), findsOneWidget);
    rig.fixes.stream.add(
      NavFix(
        point: const NavPoint(-23.001, -46.001),
        accuracyMeters: 5,
        speedMps: 10,
        headingDegrees: 90,
        at: fix(1).at,
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text(navCarWarning), findsNothing);
    expect(find.byTooltip(navCarWarning), findsOneWidget);
    await tester.tap(find.byTooltip(navCarWarning));
    await tester.pumpAndSettle();
    expect(find.text(navCarWarning), findsOneWidget);
    await tester.tap(find.text('Fechar'));
    await tester.pumpAndSettle();
    rig.engine.status = NavStatus.offRoute;
    rig.routes.pending = Completer<NavRoute>();
    rig.fixes.stream.add(fix(2));
    await tester.pump();
    expect(find.text(navCarWarning), findsOneWidget);
    rig.routes.pending!.complete(route);
    await tester.pumpAndSettle();
    await unmount(tester);
  });

  testWidgets('T-16 aguarda posição e carrega rota; erro não expõe exceção', (
    tester,
  ) async {
    await mount(tester);
    expect(find.text('Aguardando sua posição…'), findsOneWidget);
    rig.routes.pending = Completer<NavRoute>();
    rig.fixes.stream.add(fix());
    await tester.pump();
    expect(find.text('Carregando rota…'), findsOneWidget);
    rig.routes.pending!.completeError(
      const NavRouteFailure(NavFailure.unavailable),
    );
    await tester.pump();
    expect(find.text('Nenhuma rota carregada.'), findsOneWidget);
    expect(find.text('Tentar novamente'), findsOneWidget);
    expect(find.text('Abrir no GPS'), findsOneWidget);
    expect(find.byKey(const Key('map-double')), findsNothing);
    await unmount(tester);
  });

  for (final size in [const Size(390, 812), const Size(812, 390)]) {
    for (final mode in [NavMode.open, NavMode.aws]) {
      testWidgets(
        'T-17 mapa ${mode.name} ${size.width} com instrução, atribuição, voz e recentralizar',
        (tester) async {
          final settings = NavSettings(
            mode: mode,
            mapStyleUrl: mode == NavMode.aws
                ? 'https://maps.example/style'
                : null,
          );
          final container = await mount(tester, settings: settings, size: size);
          rig.fixes.stream.add(fix());
          await tester.pump();
          await tester.pump();
          expect(find.text('Siga à direita'), findsOneWidget);
          expect(find.text('100 m'), findsOneWidget);
          expect(find.textContaining(' · chega '), findsOneWidget);
          expect(find.textContaining('Fornecedor de teste'), findsOneWidget);
          expect(find.text(navCarWarning), findsOneWidget);
          expect(
            maps.last.style,
            mode == NavMode.aws
                ? settings.mapStyleUrl
                : contains('openfreemap'),
          );
          expect(maps.last.heading, 90);
          await tester.tap(find.byTooltip('Recentralizar'));
          await tester.pump();
          expect(maps.last.recenter, 1);
          await tester.tap(find.byTooltip('Silenciar voz'));
          await tester.pump();
          expect(rig.voice.muted, isTrue);
          container.read(networkStatusProvider.notifier).setOffline();
          await tester.pump();
          expect(
            find.text('Sem internet · seguindo a rota já carregada'),
            findsOneWidget,
          );
          expect(find.byKey(const Key('map-double')), findsOneWidget);
          expect(tester.takeException(), isNull);
          await unmount(tester);
        },
      );
    }
  }

  testWidgets(
    'T-18 sinal fraco, mapa indisponível e chegada com confirmação manual',
    (tester) async {
      await mount(tester);
      rig.engine.status = NavStatus.weakSignal;
      rig.fixes.stream.add(fix());
      await tester.pump();
      expect(find.text('Sinal de GPS fraco'), findsOneWidget);
      maps.last.onFailed();
      await tester.pump();
      expect(
        find.text('Mapa não carregou · siga as orientações'),
        findsOneWidget,
      );
      rig.engine.status = NavStatus.arrived;
      rig.fixes.stream.add(fix(1));
      await tester.pump();
      expect(find.text('Você chegou ao destino'), findsOneWidget);
      expect(find.text('Cheguei ao local'), findsOneWidget);
      expect(find.text('Atendimento existente'), findsNothing);
      await tester.tap(find.text('Cheguei ao local'));
      await tester.pumpAndSettle();
      expect(find.text('Atendimento existente'), findsOneWidget);
      expect(rig.awake.enabled, isFalse);
      await unmount(tester);
    },
  );

  testWidgets('T-19 sem acesso da rota retorna erro e mantém GPS reserva', (
    tester,
  ) async {
    rig.routes.failure = const NavRouteFailure(NavFailure.forbidden);
    await mount(tester);
    rig.fixes.stream.add(fix());
    await tester.pump();
    expect(find.text('Sem acesso a esta navegação.'), findsOneWidget);
    expect(find.text('Tentar novamente'), findsNothing);
    expect(find.text('Abrir no GPS'), findsOneWidget);
    await unmount(tester);
  });

  testWidgets('T-20 sair cancela posição, voz e tela acesa', (tester) async {
    await mount(tester);
    rig.fixes.stream.add(fix());
    await tester.pump();
    await tester.tap(find.byTooltip('Sair da navegação'));
    await tester.pumpAndSettle();
    expect(find.text('Detalhe existente'), findsOneWidget);
    expect(rig.fixes.stream.hasListener, isFalse);
    expect(rig.awake.enabled, isFalse);
    await unmount(tester);
  });

  testWidgets(
    'T-33 chegada oculta confirmação sem permissão de alterar status',
    (tester) async {
      await mount(tester, statusPermission: false);
      rig.fixes.stream.add(fix());
      await tester.pump();
      rig.engine.status = NavStatus.arrived;
      rig.fixes.stream.add(fix(1));
      await tester.pump();
      expect(find.text('Você chegou ao destino'), findsOneWidget);
      expect(find.text('Cheguei ao local'), findsNothing);
      expect(find.text('Voltar ao atendimento'), findsOneWidget);
      await unmount(tester);
    },
  );

  testWidgets(
    'T-25 recálculo e limite exibidos sem retirar o mapa; ciclo de vida mantém GPS',
    (tester) async {
      await mount(tester);
      rig.fixes.stream.add(fix());
      await tester.pump();
      rig.routes.pending = Completer<NavRoute>();
      rig.engine.status = NavStatus.offRoute;
      rig.fixes.stream.add(fix(1));
      await tester.pump();
      expect(find.text('Recalculando rota…'), findsOneWidget);
      expect(find.byKey(const Key('map-double')), findsOneWidget);
      rig.routes.pending!.completeError(
        const NavRouteFailure(NavFailure.limit),
      );
      await tester.pumpAndSettle();
      expect(
        find.textContaining('Limite de navegação'),
        findsOneWidget,
        reason: rig.controller.message,
      );
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
      await tester.pump();
      expect(rig.awake.enabled, isFalse);
      expect(rig.fixes.stream.hasListener, isTrue);
      tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await tester.pump();
      expect(rig.awake.enabled, isTrue);
      await unmount(tester);
    },
  );

  for (final theme in {
    'escuro': ErpMobileTheme.dark(),
    'alto contraste': ErpMobileTheme.highContrast(),
  }.entries) {
    testWidgets(
      'T-26 usa tema ${theme.key} sem esconder orientação ou controles',
      (tester) async {
        await mount(tester, theme: theme.value);
        rig.fixes.stream.add(fix());
        await tester.pump();
        expect(find.text('Siga à direita'), findsOneWidget);
        expect(
          tester.getSize(find.byTooltip('Recentralizar')).shortestSide,
          greaterThanOrEqualTo(48),
        );
        expect(
          tester.getSize(find.byTooltip('Silenciar voz')).shortestSide,
          greaterThanOrEqualTo(48),
        );
        expect(tester.takeException(), isNull);
        await unmount(tester);
      },
    );
  }

  test(
    'T-21 porta exige Android, modo ativo, atribuição, organização e permissão da execução',
    () {
      expect(canNavigate(order(), session(), android: true), isTrue);
      expect(canNavigate(order(), session(), android: false), isFalse);
      expect(
        canNavigate(
          order(),
          session(settings: const NavSettings.off()),
          android: true,
        ),
        isFalse,
      );
      expect(
        canNavigate(order(), session(updatePermission: false), android: true),
        isFalse,
      );
      expect(
        canNavigate(order(), session(screen: false), android: true),
        isFalse,
      );
      expect(
        canNavigate(
          order().copyWith(assignedUserId: 'other'),
          session(),
          android: true,
        ),
        isFalse,
      );
      expect(
        canNavigate(
          order().copyWith(tenantId: 'other'),
          session(),
          android: true,
        ),
        isFalse,
      );
    },
  );

  test(
    'T-30 porta oculta navegação sem as duas permissões reais do endpoint',
    () {
      expect(
        canNavigate(order(), session(updatePermission: false), android: true),
        isFalse,
      );
      expect(
        canNavigate(order(), session(towPermission: false), android: true),
        isFalse,
      );
    },
  );

  test(
    'T-31 status não substitui nem acrescenta permissão à rota de navegação',
    () {
      expect(
        canNavigate(order(), session(statusPermission: false), android: true),
        isTrue,
      );
    },
  );

  for (final enabled in [true, false]) {
    testWidgets(
      'T-22 botão Navegar ${enabled ? 'visível' : 'oculto'} ao lado de Abrir no GPS',
      (tester) async {
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              navAndroidProvider.overrideWithValue(true),
              navSettingsProvider.overrideWithValue(
                enabled
                    ? const NavSettings(mode: NavMode.open)
                    : const NavSettings.off(),
              ),
              bootstrapSessionProvider.overrideWith(
                (ref) async => session(
                  settings: enabled
                      ? const NavSettings(mode: NavMode.open)
                      : const NavSettings.off(),
                ),
              ),
            ],
            child: MaterialApp(
              theme: ErpMobileTheme.light(),
              home: Scaffold(body: AbrirNoGpsBotao(wo: order())),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Abrir no GPS'), findsOneWidget);
        expect(find.text('Navegar'), enabled ? findsOneWidget : findsNothing);
        await unmount(tester);
      },
    );
  }

  for (final denied in ['update', 'tow', 'screen']) {
    testWidgets(
      'T-32 botão oculto sem a permissão $denied mesmo com mapa ativo',
      (tester) async {
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              navAndroidProvider.overrideWithValue(true),
              navSettingsProvider.overrideWithValue(
                const NavSettings(mode: NavMode.open),
              ),
              bootstrapSessionProvider.overrideWith(
                (ref) async => session(
                  updatePermission: denied != 'update',
                  towPermission: denied != 'tow',
                  screen: denied != 'screen',
                ),
              ),
            ],
            child: MaterialApp(
              theme: ErpMobileTheme.light(),
              home: Scaffold(body: AbrirNoGpsBotao(wo: order())),
            ),
          ),
        );
        await tester.pumpAndSettle();
        expect(find.text('Abrir no GPS'), findsOneWidget);
        expect(find.text('Navegar'), findsNothing);
        await unmount(tester);
      },
    );
  }
  testWidgets('T-C01-UI aviso curto e chegada sem explicação redundante', (
    tester,
  ) async {
    await mount(tester);
    rig.fixes.stream.add(fix());
    await tester.pump();
    expect(
      find.text('Rota para carro. Confira altura, largura e peso.'),
      findsOneWidget,
    );
    rig.engine.status = NavStatus.arrived;
    rig.fixes.stream.add(fix(1));
    await tester.pump();
    expect(find.text('Cheguei ao local'), findsOneWidget);
    expect(
      find.text('Nada foi marcado automaticamente. Continue no atendimento.'),
      findsNothing,
    );
    await unmount(tester);
  });
}
