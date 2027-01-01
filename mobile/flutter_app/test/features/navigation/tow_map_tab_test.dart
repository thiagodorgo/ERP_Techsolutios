import 'dart:async';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/features/navigation/application/nav_providers.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_settings.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/nav_map.dart';
import 'package:erp_techsolutions_mobile/features/navigation/ui/tow_map_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_operational_map_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_scaffold.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'nav_screen_test.dart' as fixtures;
import 'nav_test_doubles.dart';
import '../../capturas/captura_helper.dart'
    show capturaKey, capturar, loadRoboto, loadMaterialIcons;

class Orders extends Fake implements WorkOrderRepository {
  Orders(this.workOrders);
  @override
  final List<WorkOrder> workOrders;
  @override
  Future<void> load({bool seedIfEmpty = true}) async {}
  @override
  WorkOrder? findById(String id) =>
      workOrders.where((o) => o.localId == id).firstOrNull;
  @override
  void addListener(VoidCallback listener) {}
  @override
  void removeListener(VoidCallback listener) {}
}

BootstrapSession session({bool allowed = true}) {
  final base = fixtures.session();
  return BootstrapSession(
    activeTenant: base.activeTenant,
    enabledModules: const [],
    user: base.user,
    permissions: PermissionSet({
      'field_location:send',
      'work_orders:read',
      'expense_report:read_own',
      if (allowed) ...['mobile:tow:access', 'work_orders:update'],
    }),
    screenAccess: MobileScreenAccess.fromFields(
      towAllowed: allowed,
      home: 'mobile.workOrders',
      screens: ['mobile.workOrders', 'mobile.towExecution'],
    ),
  );
}

void main() {
  late TestFixes fixes;
  late TestRoutes routes;
  late List<NavMapSpec> maps;
  setUp(() {
    fixes = TestFixes();
    routes = TestRoutes();
    maps = [];
  });
  tearDown(() {
    unawaited(fixes.stream.close());
  });
  Future<ProviderContainer> mount(
    WidgetTester t, {
    bool allowed = true,
    bool home = false,
    List<WorkOrder>? orders,
    NavSettings settings = const NavSettings(
      mode: NavMode.aws,
      mapStyleUrl: 'https://maps.example/style',
    ),
    double width = 360,
    ThemeData? theme,
  }) async {
    t.view.physicalSize = Size(width, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    final s = session(allowed: allowed);
    final router = GoRouter(
      initialLocation: home ? '/' : '/field-map',
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => const ErpScaffold(body: SizedBox()),
        ),
        GoRoute(
          path: '/field-map',
          builder: (_, _) => const WorkOrderOperationalMapScreen(),
        ),
        GoRoute(
          path: '/work-orders/:id/navigate',
          builder: (_, _) => const Scaffold(body: Text('Viagem aberta')),
        ),
      ],
    );
    addTearDown(router.dispose);
    final container = ProviderContainer(
      overrides: [
        bootstrapSessionProvider.overrideWith((ref) async => s),
        mobileScreenAccessProvider.overrideWithValue(s.screenAccess),
        navAndroidProvider.overrideWithValue(true),
        navSettingsProvider.overrideWithValue(settings),
        navFixSourceProvider.overrideWithValue(fixes),
        navRouteSourceProvider.overrideWithValue(routes),
        workOrderRepositoryProvider.overrideWithValue(
          Orders(orders ?? [fixtures.order()]),
        ),
        navMapBuilderProvider.overrideWithValue((spec) {
          maps.add(spec);
          return ColoredBox(
            color:
                (theme ?? ErpMobileTheme.light()).colorScheme.surfaceContainer,
            child: const Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.my_location, size: 36),
                  Text('Mapa · componente simulado no teste'),
                ],
              ),
            ),
          );
        }),
      ],
    );
    addTearDown(container.dispose);
    await t.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: RepaintBoundary(
          key: capturaKey,
          child: MaterialApp.router(
            debugShowCheckedModeBanner: false,
            theme: theme ?? ErpMobileTheme.light(),
            routerConfig: router,
            builder: (context, child) => MediaQuery(
              data: MediaQuery.of(
                context,
              ).copyWith(textScaler: const TextScaler.linear(1.3)),
              child: child!,
            ),
          ),
        ),
      ),
    );
    await t.pump();
    await t.pump();
    fixes.stream.add(
      NavFix(
        point: const NavPoint(-23, -46),
        accuracyMeters: 5,
        speedMps: 0,
        headingDegrees: 45,
        at: DateTime.utc(2027),
      ),
    );
    await t.pumpAndSettle();
    return container;
  }

  testWidgets('T-MAPA-01 perfil de navegação vê Mapa na barra e abre a aba', (
    t,
  ) async {
    await mount(t, home: true);
    expect(find.text('Mapa'), findsOneWidget);
    await t.tap(find.text('Mapa'));
    await t.pumpAndSettle();
    expect(find.text('OS teste'), findsOneWidget);
  });
  testWidgets(
    'T-MAPA-02 abre mapa existente com posição sem pedir rota; Navegar abre viagem',
    (t) async {
      await mount(t);
      expect(maps, isNotEmpty);
      expect(maps.last.position.latitude, -23);
      expect(maps.last.route, isNull);
      expect(maps.last.style, 'https://maps.example/style');
      expect(routes.reasons, isEmpty);
      expect(find.text('Navegar'), findsOneWidget);
      await t.tap(find.text('Navegar'));
      await t.pumpAndSettle();
      expect(find.text('Viagem aberta'), findsOneWidget);
    },
  );
  testWidgets('T-MAPA-03 perfil sem direito não vê aba nem acessa o mapa', (
    t,
  ) async {
    await mount(t, allowed: false, home: true);
    expect(find.text('Mapa'), findsNothing);
    expect(maps, isEmpty);
  });
  testWidgets('T-MAPA-04 plataforma desligada mantém GPS externo', (t) async {
    await mount(t, settings: const NavSettings.off());
    expect(find.text('Navegação desligada pela plataforma.'), findsOneWidget);
    expect(find.text('Abrir no GPS'), findsOneWidget);
    expect(find.text('Navegar'), findsNothing);
    expect(maps, isEmpty);
    expect(routes.reasons, isEmpty);
  });
  testWidgets('T-MAPA-05 sem rede e sem localização mostra estado honesto', (
    t,
  ) async {
    final c = await mount(t);
    c.read(networkStatusProvider.notifier).setOffline();
    await t.pumpAndSettle();
    expect(find.text('Sem internet.'), findsOneWidget);
    expect(find.text('Abrir no GPS'), findsOneWidget);
    c.read(networkStatusProvider.notifier).setOnline();
    await t.pumpAndSettle();
    fixes.stream.addError(StateError('gps'));
    await t.pumpAndSettle();
    expect(find.text('Localização indisponível.'), findsOneWidget);
    expect(find.text('Navegar'), findsNothing);
    expect(routes.reasons, isEmpty);
  });
  testWidgets('T-MAPA-06 próxima OS sem OS em andamento e vazio sem OS', (
    t,
  ) async {
    final next = fixtures.order().copyWith(status: WorkOrderStatus.scheduled);
    await mount(t, orders: [next]);
    expect(find.text('Próxima OS'), findsOneWidget);
    expect(find.text('OS teste'), findsOneWidget);
    expect(maps, isNotEmpty);
    expect(routes.reasons, isEmpty);
    await t.pumpWidget(const SizedBox());
    await t.pumpAndSettle();
    await mount(t, orders: []);
    expect(find.text('Nenhuma OS pendente.'), findsOneWidget);
    expect(find.text('Navegar'), findsNothing);
  });
  testWidgets('T-MAPA-08 sem chave e falha do mapa preservam GPS', (t) async {
    await mount(t, settings: NavSettings.fromJson({'mode': 'aws'}));
    expect(find.text('Mapa sem configuração.'), findsOneWidget);
    expect(find.text('Abrir no GPS'), findsOneWidget);
    expect(maps, isEmpty);
    await t.pumpWidget(const SizedBox());
    await t.pumpAndSettle();
    await mount(t);
    maps.last.onFailed();
    await t.pumpAndSettle();
    expect(find.text('Mapa indisponível.'), findsOneWidget);
    expect(find.text('Abrir no GPS'), findsOneWidget);
    expect(find.text('Navegar'), findsNothing);
    expect(routes.reasons, isEmpty);
  });
  test('T-MAPA-09 em andamento precede agendada; próxima respeita data', () {
    final active = fixtures.order();
    final next = active.copyWith(
      localId: 'next',
      code: 'Próxima',
      status: WorkOrderStatus.scheduled,
      scheduledAt: DateTime.utc(2027, 1, 2),
    );
    final later = next.copyWith(
      localId: 'later',
      scheduledAt: DateTime.utc(2027, 1, 3),
    );
    expect(towMapOrder([next, active], session()), active);
    expect(towMapOrder([later, next], session()), next);
    expect(
      towMapOrder([
        active.copyWith(status: WorkOrderStatus.completed),
      ], session()),
      isNull,
    );
  });
  test('T-MAPA-10 cada direito exigido pela barra e pela tela', () {
    final s = session();
    expect(canOpenTowMap(s, s.screenAccess, android: true), isTrue);
    expect(canOpenTowMap(s, s.screenAccess, android: false), isFalse);
    expect(
      canOpenTowMap(s, const MobileScreenAccess.closed(), android: true),
      isFalse,
    );
    for (final key in [
      'mobile:tow:access',
      'work_orders:update',
      'work_orders:read',
    ]) {
      final permissions = {...s.permissions.permissions}..remove(key);
      final denied = BootstrapSession(
        activeTenant: s.activeTenant,
        user: s.user,
        enabledModules: const [],
        screenAccess: s.screenAccess,
        permissions: PermissionSet(permissions),
      );
      expect(
        canOpenTowMap(denied, s.screenAccess, android: true),
        isFalse,
        reason: key,
      );
    }
  });

  testWidgets(
    'T-MAPA-11 marca destino apenas da OS em andamento, sem traçado',
    (t) async {
      final active = fixtures.order().copyWith(
        latitude: -23.01,
        longitude: -46.01,
      );
      await mount(t, orders: [active]);
      expect(maps.last.destination?.latitude, -23.01);
      expect(maps.last.route, isNull);
      await t.pumpWidget(const SizedBox());
      await t.pumpAndSettle();
      await mount(
        t,
        orders: [active.copyWith(status: WorkOrderStatus.scheduled)],
      );
      expect(maps.last.destination, isNull);
      expect(maps.last.route, isNull);
      expect(routes.reasons, isEmpty);
    },
  );

  for (final entry in {
    'claro': ErpMobileTheme.light,
    'escuro': ErpMobileTheme.dark,
    'contraste': ErpMobileTheme.highContrast,
  }.entries) {
    for (final width in [360.0, 390.0]) {
      testWidgets('T-MAPA-07 ${entry.key} $width letra 1,3 e captura', (
        t,
      ) async {
        await t.runAsync(() async {
          await loadRoboto();
          await loadMaterialIcons();
        });
        await mount(t, width: width, theme: entry.value());
        final bar = find.byType(MobileBottomNav);
        final labels = t
            .widgetList<Text>(
              find.descendant(of: bar, matching: find.byType(Text)),
            )
            .map((text) => text.data)
            .toList();
        expect(labels, ['Início', 'OS', 'Mapa', 'Finanças', 'Perfil']);
        for (final label in labels) {
          final rect = t.getRect(
            find.descendant(of: bar, matching: find.text(label!)),
          );
          expect(rect.left, greaterThanOrEqualTo(0));
          expect(rect.right, lessThanOrEqualTo(width));
        }
        expect(t.takeException(), isNull);
        await capturar(t, 'mapa-${entry.key}-${width.toInt()}', pixelRatio: 1);
      });
    }
  }
}
