import 'dart:async';

import 'package:erp_techsolutions_mobile/app/app.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_list_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_letra.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../support/location_gate_test_support.dart';
import '../../support/mobile_access_test_support.dart';

/// B-LEG-M10-07 · 07a (emenda R2: um layout, três temas) — T-07A-01..03.

const _themes = <AppThemeMode, String>{
  AppThemeMode.light: 'claro',
  AppThemeMode.dark: 'escuro',
  AppThemeMode.highContrast: 'alto contraste',
};

ThemeData _theme(AppThemeMode mode) => switch (mode) {
  AppThemeMode.light => ErpMobileTheme.light(),
  AppThemeMode.dark => ErpMobileTheme.dark(),
  AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
};

// ── Login ────────────────────────────────────────────────────────────────────

/// Começa sem sessão; "Entrar" devolve a sessão do guincheiro.
class _LoginAuth extends GateFakeAuth {
  _LoginAuth(super.world);

  String? email;

  @override
  Future<void> login({
    required String email,
    required String password,
    String? tenantId,
  }) async {
    this.email = email;
    setAuthState(gateAuthState());
  }
}

BootstrapSession _boot({required bool allowed}) {
  final s = gateSession();
  return BootstrapSession(
    activeTenant: s.activeTenant,
    enabledModules: s.enabledModules,
    permissions: s.permissions,
    user: s.user,
    mobileAppAllowed: allowed,
    screenAccess: allowed == true
        ? s.screenAccess
        : const MobileScreenAccess.closed(),
  );
}

/// Sem nada guardado: a pergunta "usa o app?" é respondida pelo bootstrap da
/// sessão (o do mundo), como no primeiro acesso.
class _NoCache implements MobileBootstrapRepository {
  _NoCache(this.server);

  final BootstrapSession server;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async => server;

  @override
  Future<BootstrapSession?> restoreCached() async => null;

  @override
  Future<void> cache(BootstrapSession session) async {}

  @override
  Future<void> clearCache() async {}
}

List<String> _texts(WidgetTester tester) => [
  for (final w in tester.widgetList<Text>(find.byType(Text)))
    w.data ?? w.textSpan?.toPlainText() ?? '',
];

// ── Lista ────────────────────────────────────────────────────────────────────

const _tenant = 'tenant-07a';

BootstrapSession _listSession({bool read = true}) => BootstrapSession(
  activeTenant: const TenantContext(tenantId: _tenant, displayName: 'Pátio'),
  enabledModules: const [],
  permissions: PermissionSet({if (read) 'work_orders:read'}),
);

WorkOrder _wo(
  String id, {
  WorkOrderStatus status = WorkOrderStatus.scheduled,
  SyncStatus sync = SyncStatus.synced,
}) => WorkOrder(
  localId: id,
  serverId: 'srv-$id',
  tenantId: _tenant,
  code: 'OS-07A-$id',
  title: 'OS $id',
  customerName: 'Cliente $id',
  serviceAddress: 'Rua Teste',
  status: status,
  priority: WorkOrderPriority.normal,
  syncStatus: sync,
  createdAt: DateTime.utc(2026, 12, 1),
);

/// O servidor da lista: o teste escolhe o que volta, se demora ou se falha.
class _Api extends PendingBackendWorkOrderRemoteApi
    implements WalkingWorkOrderRemoteApi {
  _Api({this.orders = const [], this.fail = false, this.hold, this.ok = true});

  final List<WorkOrder> orders;
  final bool fail;
  final bool ok;
  final Completer<void>? hold;

  @override
  Future<WorkOrderFetchResult> fetchAssignedOpenWorkOrders({
    String? tenantId,
  }) async {
    await hold?.future;
    if (fail) throw const ApiNetworkError();
    return WorkOrderFetchResult(orders: orders, complete: ok);
  }
}

class _Offline extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

class _Online extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}

Future<void> _pumpList(
  WidgetTester tester, {
  required AppThemeMode theme,
  List<WorkOrder> local = const [],
  _Api? api,
  bool read = true,
  bool offline = false,
}) async {
  tester.view.physicalSize = const Size(390, 812);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final session = _listSession(read: read);
  final store = InMemoryWorkOrderLocalStore([...local]);
  final router = GoRouter(
    initialLocation: '/work-orders',
    routes: [
      GoRoute(
        path: '/work-orders',
        builder: (_, _) => const WorkOrderListScreen(),
      ),
    ],
  );
  final overrides = <Override>[
    towMobileScreenOverride,
    bootstrapSessionProvider.overrideWith((_) async => session),
    networkStatusProvider.overrideWith(offline ? _Offline.new : _Online.new),
    workOrderLocalStoreProvider.overrideWithValue(store),
    expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
    syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
    workOrderRepositoryProvider.overrideWith(
      (ref) => WorkOrderRepository(
        session: session,
        syncQueue: ref.watch(syncQueueRepositoryProvider),
        actionFactory: ref.watch(syncActionFactoryProvider),
        localStore: store,
        remoteApi: api,
        allowSeedOrders: false,
      ),
    ),
  ];
  // Chave nova: cada montagem é um app novo, sem reaproveitar o anterior.
  await tester.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: overrides,
      child: MaterialApp.router(theme: _theme(theme), routerConfig: router),
    ),
  );
  for (var i = 0; i < 8; i++) {
    await tester.pump(const Duration(milliseconds: 20));
  }
}

/// Os códigos das OS na tela, de cima para baixo.
List<String> _codes(WidgetTester tester) {
  final found = find.textContaining(RegExp(r'OS-07A-\w'));
  final rows = [
    for (var i = 0; i < found.evaluate().length; i++)
      (
        tester.getTopLeft(found.at(i)).dy,
        tester.widget<Text>(found.at(i)).data!,
      ),
  ]..sort((a, b) => a.$1.compareTo(b.$1));
  return [for (final row in rows) row.$2];
}

void main() {
  testWidgets('T-07A-01 login do guincheiro mantém um layout e segue o destino '
      'do servidor nos três temas', (tester) async {
    List<String>? firstLayout;
    for (final theme in _themes.keys) {
      for (final allowed in [true, false]) {
        final world = GateWorld(
          accepted: true,
          themeStore: InMemoryThemeModeStore({
            themeStorageKey(gateUser): theme.name,
          }),
        );
        world.auth.complete(
          const AuthState(status: AuthStatus.unauthenticated),
        );
        world.bootstrap.complete(_boot(allowed: allowed));
        late _LoginAuth auth;
        final container = ProviderContainer(
          overrides: [
            ...world.overrides
              ..[0] = authStateProvider.overrideWith(
                () => auth = _LoginAuth(world),
              ),
            mobileBootstrapRepositoryProvider.overrideWithValue(
              _NoCache(_boot(allowed: allowed)),
            ),
          ],
        );
        addTearDown(container.dispose);
        tester.view.physicalSize = const Size(390, 812);
        tester.view.devicePixelRatio = 1;
        addTearDown(tester.view.reset);
        await tester.pumpWidget(
          UncontrolledProviderScope(
            key: UniqueKey(),
            container: container,
            child: const ErpMobileApp(),
          ),
        );
        for (var i = 0; i < 24; i++) {
          await tester.pump(const Duration(milliseconds: 100));
        }
        await settleGate(tester);
        expect(gateRoute(container), '/login');
        final apoio = tester.widget<Text>(
          find.text('Plataforma de operação em campo'),
        );
        expect(apoio.style?.fontSize, PsLetra.rotulo);

        // Um layout: o login mostra o mesmo, seja qual for o tema guardado.
        final layout = _texts(tester);
        firstLayout ??= layout;
        expect(layout, firstLayout, reason: _themes[theme]);

        await tester.enterText(
          find.byType(TextField).at(0),
          'guincheiro.portao@exemplo.com',
        );
        await tester.enterText(find.byType(TextField).at(1), 'senha-de-teste');
        await tester.ensureVisible(find.byKey(const Key('login-entrar')));
        await tester.tap(find.byKey(const Key('login-entrar')));
        await settleGate(tester, frames: 30);

        expect(auth.email, 'guincheiro.portao@exemplo.com');
        expect(
          gateRoute(container),
          allowed ? '/' : '/web-only',
          reason: '${_themes[theme]}, liberado=$allowed',
        );
        expect(
          Theme.of(tester.element(find.byType(Scaffold).first)).brightness,
          _theme(theme).brightness,
          reason: 'depois de entrar vale o tema pessoal',
        );
        await tester.pumpWidget(const SizedBox());
      }
    }
  });

  testWidgets('T-07A-02 lista mantém ids ordem filtros e um layout nos três '
      'temas', (tester) async {
    final orders = [
      _wo('a'),
      _wo('b', status: WorkOrderStatus.enRoute),
      _wo('c'),
    ];
    List<String>? firstAll;
    List<String>? firstLayout;
    for (final theme in _themes.keys) {
      await _pumpList(tester, theme: theme, local: orders);
      final all = _codes(tester);
      firstAll ??= all;
      firstLayout ??= _texts(tester);
      expect(all, hasLength(3), reason: _themes[theme]);
      expect(all, firstAll, reason: _themes[theme]);
      expect(_texts(tester), firstLayout, reason: _themes[theme]);

      await tester.ensureVisible(find.text('Em campo').first);
      await tester.pump();
      await tester.tap(find.text('Em campo').first);
      await tester.pump();
      expect(_codes(tester), ['OS-07A-b'], reason: _themes[theme]);
    }
  });

  for (final entry in _themes.entries) {
    final theme = entry.key;
    testWidgets('T-07A-03 lista mantém loading vazio erro acesso offline '
        'conflito e desatualizado no tema ${entry.value}', (tester) async {
      // carregando: a primeira busca ainda não voltou e não há nada guardado
      final hold = Completer<void>();
      await _pumpList(
        tester,
        theme: theme,
        api: _Api(hold: hold),
      );
      expect(find.byType(MobileSkeletonList), findsOneWidget);
      expect(find.text('Nenhuma OS encontrada'), findsNothing);
      hold.complete();
      await tester.pump();
      await tester.pump();

      // vazio
      expect(find.byType(MobileSkeletonList), findsNothing);
      expect(find.text('Nenhuma OS encontrada'), findsOneWidget);

      // erro
      await _pumpList(tester, theme: theme, api: _Api(fail: true));
      expect(find.text('Não foi possível carregar ordens'), findsOneWidget);
      expect(find.text('Tentar novamente'), findsWidgets);

      // acesso não permitido
      await _pumpList(tester, theme: theme, read: false);
      expect(find.text('Acesso não permitido'), findsOneWidget);

      // sem conexão: o que está no aparelho continua à vista, e a tela diz
      await _pumpList(tester, theme: theme, local: [_wo('a')], offline: true);
      expect(find.byKey(const Key('lista-sem-conexao')), findsOneWidget);
      expect(_codes(tester), ['OS-07A-a']);

      // conflito
      await _pumpList(
        tester,
        theme: theme,
        local: [_wo('a', sync: SyncStatus.conflict)],
      );
      expect(find.text('Conflito'), findsOneWidget);
      expect(find.byKey(const Key('lista-sem-conexao')), findsNothing);

      // desatualizado: a busca não chegou ao fim
      await _pumpList(
        tester,
        theme: theme,
        api: _Api(orders: [_wo('a')], ok: false),
      );
      expect(find.textContaining('desatualizados'), findsOneWidget);
    });
  }
}
