// B-APP-PONTA-ATALHOS (FP-1 · CA-1-1) — todo atalho visível do Início de cada
// perfil leva a uma rota que EXISTE no roteador de produção (ou abre o GPS do
// aparelho). Os toques são descobertos na árvore, não numa lista: atalho novo
// entra na conta sozinho.
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/navigation/navigation_launcher.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/material.dart' hide NavigationDestination;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

const _tenant = 'tenant-atalhos';

/// Todas as chaves que já ligaram algum atalho ou módulo no app.
const _campo = <String>{
  'work_orders:read',
  'work_orders:status',
  'work_orders:update',
  'expense_report:read',
  'expense_report:create',
  'impound:read',
  'notifications:read',
  'inventory.read',
  'checklist_runs:read',
};

BootstrapSession _session(Set<String> perms) => BootstrapSession(
  activeTenant: const TenantContext(tenantId: _tenant, displayName: 'Guincho'),
  enabledModules: const [
    EnabledModule(id: 'patios', title: 'Pátios', route: '/yard-processes'),
    EnabledModule(
      id: 'notifications',
      title: 'Notificações',
      route: '/notifications',
    ),
  ],
  permissions: PermissionSet(perms),
);

WorkOrder _os(String id, WorkOrderStatus status, WorkOrderServiceType type) =>
    WorkOrder(
      localId: id,
      serverId: id,
      tenantId: _tenant,
      code: 'OS-$id',
      title: 'Atendimento $id',
      customerName: 'Cliente',
      serviceAddress: 'Rua Um, 1',
      destinationAddress: 'Pátio, 2',
      status: status,
      priority: WorkOrderPriority.normal,
      syncStatus: SyncStatus.synced,
      createdAt: DateTime.utc(2026, 12, 1),
      serviceType: type,
    );

class _Gps implements NavigationLauncher {
  int chamadas = 0;

  @override
  Future<NavigationLaunchResult> open(NavigationDestination d) async {
    chamadas++;
    return NavigationLaunchResult.opened;
  }
}

class _Toque {
  _Toque(this.rotulo, this.destino, this.gps);

  /// O texto dentro do alvo (para a falha dizer qual atalho é).
  final String rotulo;

  /// A rota pedida ('/' quando o toque não saiu do Início).
  final String destino;
  final bool gps;
}

final _tocaveis = find.byWidgetPredicate(
  (w) =>
      (w is InkResponse && w.onTap != null) ||
      (w is GestureDetector && w.onTap != null),
);

/// Os toques do topo: o GestureDetector interno de um InkWell não conta duas
/// vezes.
List<Element> _atalhos() => [
  for (final e in _tocaveis.evaluate())
    if (e.widget is InkResponse || !_dentroDeInk(e)) e,
];

bool _dentroDeInk(Element e) {
  var dentro = false;
  e.visitAncestorElements((a) {
    dentro = a.widget is InkResponse;
    return !dentro;
  });
  return dentro;
}

Future<List<_Toque>> _percorrer(
  WidgetTester t,
  Widget Function() tela, {
  bool? mostraDespesas,
  List<WorkOrder> ordens = const [],
}) async {
  t.view.physicalSize = const Size(800, 4000);
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  final toques = <_Toque>[];
  var total = 1;
  for (var i = 0; i < total; i++) {
    var destino = '/';
    final gps = _Gps();
    final router = GoRouter(
      routes: [GoRoute(path: '/', builder: (_, _) => tela())],
      errorBuilder: (_, state) {
        destino = state.uri.toString();
        return const SizedBox.shrink();
      },
    );
    await t.pumpWidget(const SizedBox.shrink());
    await t.pumpWidget(
      ProviderScope(
        overrides: [
          mobileScreenAccessProvider.overrideWithValue(
            MobileScreenAccess.fromFields(
              towAllowed: true,
              home: 'mobile.workOrders',
              screens: ['mobile.workOrders', 'mobile.towExecution'],
            ),
          ),
          expenseLocalStoreProvider.overrideWithValue(
            InMemoryExpenseLocalStore(),
          ),
          syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore()),
          workOrderRepositoryProvider.overrideWithValue(
            WorkOrderRepository(
              session: _session(_campo),
              syncQueue: InMemorySyncQueueRepository(),
              actionFactory: SyncActionFactory(),
              localStore: InMemoryWorkOrderLocalStore(ordens),
              seedWorkOrders: ordens,
              allowSeedOrders: false,
            ),
          ),
          workOrderLocalStoreProvider.overrideWithValue(
            InMemoryWorkOrderLocalStore(ordens),
          ),
          navigationLauncherProvider.overrideWithValue(gps),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await t.pumpAndSettle();
    final atalhos = _atalhos();
    if (i == 0 && mostraDespesas != null) {
      expect(
        find.byKey(const Key('home-despesas')),
        mostraDespesas ? findsOneWidget : findsNothing,
      );
    }
    total = atalhos.length;
    if (i >= total) break;
    final alvo = find.byElementPredicate((e) => e == atalhos[i]);
    final textos = t.widgetList<Text>(
      find.descendant(of: alvo, matching: find.byType(Text)),
    );
    final rotulo = textos.map((w) => w.data).join(' ');
    await t.tap(alvo);
    await t.pumpAndSettle();
    toques.add(_Toque(rotulo, destino, gps.chamadas > 0));
  }
  return toques;
}

/// A rota existe na tabela do roteador que o app usa de verdade.
void _existemEmProducao(Iterable<String> destinos) {
  final container = ProviderContainer();
  try {
    final config = container.read(appRouterProvider).configuration;
    for (final destino in destinos) {
      final match = config.findMatch(Uri.parse(destino));
      expect(
        match.isError || match.matches.isEmpty,
        isFalse,
        reason: 'atalho para rota que não existe em produção: $destino',
      );
    }
  } finally {
    // `appRouterProvider` assiste o `routerNotifierProvider`, que lê
    // `authStateProvider`/`authorityAuthStateProvider` (assíncronos). Num
    // `ProviderContainer` solto (sem `ProviderScope`/vsync do Flutter), o
    // `onData` desses provedores agenda um `Timer(Duration.zero)` no vsync
    // padrão. Descartar o contêiner ANTES do microtask pendente rodar marca o
    // scheduler como `_disposed` e impede esse relógio — senão o tearDown
    // (`!timersPending`) acusa "A Timer is still pending".
    container.dispose();
  }
}

void main() {
  final ordens = <String, List<WorkOrder>>{
    'guincheiro': [
      _os('1', WorkOrderStatus.inService, WorkOrderServiceType.tow),
      _os('2', WorkOrderStatus.scheduled, WorkOrderServiceType.tow),
    ],
    'prestador': [
      _os('3', WorkOrderStatus.dispatched, WorkOrderServiceType.provider),
      _os('4', WorkOrderStatus.scheduled, WorkOrderServiceType.provider),
    ],
  };

  for (final MapEntry(key: perfil, value: os) in ordens.entries) {
    for (final modoDev in [false, true]) {
      testWidgets('$perfil (dev=$modoDev): nenhum atalho sem destino', (
        t,
      ) async {
        final toques = await _percorrer(
          t,
          () => HomeScreen(session: _session(_campo), modoDev: modoDev),
          ordens: os,
        );
        // Sem toque morto: ou navega, ou abre o GPS, ou é a aba "Início".
        final parados = toques.where((q) => q.destino == '/' && !q.gps);
        expect(parados.map((q) => q.rotulo), [
          'Início',
        ], reason: 'só a aba Início fica no lugar');
        final destinos = {
          for (final q in toques)
            if (q.destino != '/') q.destino,
        };
        expect(
          destinos,
          containsAll([
            '/work-orders',
            '/work-orders?grupo=hoje',
            '/work-orders?grupo=em-campo',
            '/work-orders/${os.first.localId}/execute',
            '/work-orders/${os.last.localId}',
            '/expenses',
            '/profile',
          ]),
        );
        expect(destinos.contains('/diagnostics'), modoDev);
        // A recepção no pátio é do operador, na web: o app não leva até lá.
        expect(destinos.contains('/yard-processes'), isFalse);
        _existemEmProducao(destinos);
      });
    }
  }

  for (final leitura in [
    'expense_report:create',
    'expense_report:read',
    'expense_report:read_own',
    'work_orders:status',
    'work_orders:read',
  ]) {
    testWidgets('CA-1-1 atalhos com apenas $leitura', (t) async {
      final leDespesas =
          leitura == 'expense_report:read' ||
          leitura == 'expense_report:read_own';
      final toques = await _percorrer(
        t,
        () => HomeScreen(session: _session({leitura}), modoDev: false),
        mostraDespesas: leDespesas,
        ordens: ordens['guincheiro']!,
      );
      final destinos = toques.map((q) => q.destino);
      final leOs = leitura == 'work_orders:read';
      expect(
        destinos.where((d) => d.startsWith('/work-orders')),
        leOs
            ? containsAll([
                '/work-orders',
                '/work-orders?grupo=hoje',
                '/work-orders?grupo=em-campo',
                '/work-orders/1',
                '/work-orders/2',
              ])
            : isEmpty,
      );
      expect(destinos.contains('/expenses'), leDespesas);
      expect(destinos, contains('/profile'));
      expect(
        destinos,
        contains(leOs ? '/work-orders?grupo=a-enviar' : '/sync'),
      );
      expect(destinos, isNot(contains('/diagnostics')));
    });
  }

  testWidgets('sem leitura de OS, nem as OS locais geram atalhos', (t) async {
    final toques = await _percorrer(
      t,
      () =>
          HomeScreen(session: _session({'work_orders:status'}), modoDev: false),
      ordens: ordens['guincheiro']!,
    );
    expect(
      toques.map((q) => q.destino),
      isNot(contains(startsWith('/work-orders'))),
    );
    expect(toques.any((q) => q.gps), isFalse);
    expect(find.text('OS'), findsNothing);
    expect(find.text('OS hoje'), findsNothing);
    expect(find.text('Andamento'), findsNothing);
    expect(find.text('Ver todas'), findsNothing);
    expect(toques.map((q) => q.destino), contains('/sync'));
  });

  testWidgets('sem permissão: sem Despesas e sem rota morta', (t) async {
    final toques = await _percorrer(
      t,
      () => HomeScreen(session: _session(const {}), modoDev: false),
    );
    final destinos = {
      for (final q in toques)
        if (q.destino != '/') q.destino,
    };
    expect(destinos, isNot(contains(startsWith('/work-orders'))));
    expect(find.text('Despesas'), findsNothing);
    expect(find.text('Vistoria de pátio'), findsNothing);
    expect(find.text('Notificações'), findsNothing);
    _existemEmProducao(destinos);
  });

  testWidgets('autoridade: as três entradas existem em produção', (t) async {
    final toques = await _percorrer(
      t,
      () => const AuthorityHomeScreen(
        session: AuthoritySession(
          token: 't',
          authorityName: 'Autoridade',
          locationNoticeRequired: false,
          capabilities: {'request_removal', 'my_requests', 'profile'},
        ),
      ),
    );
    final destinos = {
      for (final q in toques)
        if (q.destino != '/') q.destino,
    };
    expect(
      destinos,
      containsAll([
        '/authority/request-removal',
        '/authority',
        '/authority/profile',
      ]),
    );
    _existemEmProducao(destinos);
  });
}
