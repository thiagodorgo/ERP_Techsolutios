// B-APP-ABRIR-GPS — o botão "Abrir no GPS" na tela (T-04/T-05 de widget,
// T-07, T-09 e o CA-EM1 da emenda EM-SEM-MAPA-1720).
//
// O plugin nativo não existe no `flutter_test`: todo teste de tela injeta um
// fake pelo `navigationLauncherProvider`; nenhum `launchUrl` real roda aqui.
//
// CA-EM1: além de nenhum botão "Mapa" na barra do detalhe (A/B/C), a navegação
// inferior do técnico não mostra mais a aba "Mapa" — e o resto continua.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/appearance/app_appearance.dart';
import 'package:erp_techsolutions_mobile/core/appearance/app_appearance_providers.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/location/gps_service.dart';
import 'package:erp_techsolutions_mobile/core/navigation/navigation_launcher.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_conflict_resolution_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/abrir_no_gps_button.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_scaffold.dart';
import 'package:flutter/material.dart' hide NavigationDestination;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart'
    show GuinchoChecklistRepository, GuinchoRemote, GuinchoRemoteApi, fixarTela;

const _tenant = 'tenant-abrirgps';
const _user = 'user-abrirgps';
const _wo = 'wo-abrirgps';
const _org = 'Org Abrir GPS';

const _todas = [
  'work_orders:read',
  'work_orders:status',
  'work_orders:update',
  'work_orders:assign',
];

BootstrapSession _session(List<String> perms) => BootstrapSession(
  activeTenant: const TenantContext(tenantId: _tenant, displayName: _org),
  enabledModules: const [],
  permissions: PermissionSet(perms.toSet()),
  user: const AuthenticatedUser(
    userId: _user,
    email: 'guincheiro@abrirgps.demo',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

WorkOrder _order(
  WorkOrderStatus status, {
  String address = 'Av. Afonso Pena, 2000 — Centro, Belo Horizonte',
  double? lat,
  double? lng,
}) => WorkOrder(
  localId: _wo,
  serverId: 'srv-abrirgps',
  tenantId: _tenant,
  code: 'OS-2891',
  title: 'Reboque leve',
  customerName: 'Indústria Alfa',
  serviceAddress: address,
  status: status,
  priority: WorkOrderPriority.high,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 11, 17),
  assignedUserId: _user,
  serviceType: WorkOrderServiceType.tow,
  checkinMode: CheckinMode.plate,
  checkinPlateTail: '23',
  latitude: lat,
  longitude: lng,
);

/// O lançador fake da tela: conta chamadas, segura a resposta por um [gate]
/// (para o teste do duplo toque) e devolve [answer].
class _FakeNav implements NavigationLauncher {
  _FakeNav({this.answer = NavigationLaunchResult.opened, this.gate});

  final NavigationLaunchResult answer;
  final Completer<void>? gate;
  int calls = 0;

  @override
  Future<NavigationLaunchResult> open(NavigationDestination d) async {
    calls++;
    if (gate != null) await gate!.future;
    return answer;
  }
}

class _Offline extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

class _Mundo {
  _Mundo(this.wo, {this.offline = false})
    : queue = InMemorySyncQueueRepository(),
      store = InMemoryWorkOrderLocalStore([wo]) {
    final session = _session(_todas);
    repo = WorkOrderRepository(
      session: session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: store,
      seedWorkOrders: [wo],
      allowSeedOrders: false,
    );
  }

  final WorkOrder wo;
  final bool offline;
  final InMemorySyncQueueRepository queue;
  final InMemoryWorkOrderLocalStore store;
  late final WorkOrderRepository repo;

  Future<List<Map<String, Object?>>> acoes() async => [
    for (final a in await queue.actionsForTenant(_tenant))
      if (a.status != SyncStatus.conflict)
        {'type': a.type, ...Map.of(a.payload)..remove('occurred_at')},
  ];

  Widget app({
    NavigationLauncher? nav,
    AppAppearance detalhe = AppAppearance.a,
    AppAppearance execucao = AppAppearance.a,
    String? initial,
  }) {
    final router = GoRouter(
      initialLocation: initial ?? '/work-orders/$_wo',
      routes: [
        GoRoute(
          path: '/work-orders',
          builder: (_, _) => const Scaffold(body: Text('Lista')),
        ),
        GoRoute(
          path: '/work-orders/:id',
          builder: (_, s) =>
              WorkOrderDetailScreen(workOrderId: s.pathParameters['id']!),
        ),
        GoRoute(
          path: '/work-orders/:id/execute',
          builder: (_, s) =>
              WorkOrderExecuteScreen(workOrderId: s.pathParameters['id']!),
        ),
      ],
    );
    final checklists = GuinchoChecklistRepository(
      localStore: InMemoryChecklistLocalStore(),
      remoteApi: GuinchoRemoteApi(GuinchoRemote.ok),
    );
    return ProviderScope(
      overrides: [
        bootstrapSessionProvider.overrideWith(
          (_) => Future.value(_session(_todas)),
        ),
        workOrderLocalStoreProvider.overrideWithValue(store),
        syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore([])),
        workOrderRepositoryProvider.overrideWithValue(repo),
        workOrderConflictResolutionServiceProvider.overrideWithValue(
          WorkOrderConflictResolutionService(queue: queue, store: store),
        ),
        checklistRepositoryProvider.overrideWithValue(checklists),
        gpsAvailableProvider.overrideWith((_) async => true),
        if (nav != null) navigationLauncherProvider.overrideWithValue(nav),
        if (offline) networkStatusProvider.overrideWith(_Offline.new),
        screenAppearanceProvider(
          kDetalheOsAppearanceKey,
        ).overrideWithValue(AsyncValue.data(detalhe)),
        screenAppearanceProvider(
          kExecucaoGuinchoAppearanceKey,
        ).overrideWithValue(AsyncValue.data(execucao)),
      ],
      child: MaterialApp.router(
        debugShowCheckedModeBanner: false,
        theme: ErpMobileTheme.light(),
        routerConfig: router,
      ),
    );
  }
}

Future<void> _tocar(WidgetTester t, Finder f) async {
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  await t.tap(f);
  await t.pumpAndSettle();
}

Future<void> _telaQuieto(WidgetTester t, Size size) async {
  fixarTela(t, size);
  await t.pumpAndSettle();
}

/// Na aparência C o destinto fica dentro da linha expansível "Endereço"
/// (`detalhe-os-linha-endereco`) — só o conteúdo, nunca o `meta` (A5 do plano).
/// A e B montam o cartão `DetalheOsLocalCard` já aberto; só a C precisa abrir.
Future<void> _abreDestinoNaC(WidgetTester t, AppAppearance ap) async {
  if (ap != AppAppearance.c) return;
  final linha = find.byKey(const Key('detalhe-os-linha-endereco'));
  await t.ensureVisible(linha);
  await t.pumpAndSettle();
  await t.tap(linha);
  await t.pumpAndSettle();
}

void main() {
  // -------------------------------------------------------------------------
  // T-04 · CA-04 (tela) — sem destino: botão desligado com o apoio exato
  // -------------------------------------------------------------------------
  group('T-04 · CA-04 sem destino na tela', () {
    for (final ap in AppAppearance.values) {
      testWidgets('${ap.letter}: o botão fica desligado com o apoio', (
        t,
      ) async {
        await _telaQuieto(t, const Size(390, 1800));
        final m = _Mundo(_order(WorkOrderStatus.dispatched, address: '   '));
        await t.pumpWidget(m.app(detalhe: ap));
        await t.pumpAndSettle();
        await _abreDestinoNaC(t, ap);
        final botao = find.byKey(const Key('abrir-gps-coleta'));
        expect(botao, findsOneWidget);
        expect(
          t
              .widget<OutlinedButton>(
                find.descendant(
                  of: botao,
                  matching: find.byType(OutlinedButton),
                ),
              )
              .onPressed,
          isNull,
        );
        expect(find.byKey(const Key('abrir-gps-sem-endereco')), findsOneWidget);
        expect(find.text('Sem endereço para abrir no GPS'), findsOneWidget);
      });
    }
  });

  // -------------------------------------------------------------------------
  // T-05 · CA-05 (tela) — SnackBar amigável e duplo toque
  // -------------------------------------------------------------------------
  group('T-05 · CA-05 na tela', () {
    testWidgets('todas as URLs falham → SnackBar com o texto exato', (t) async {
      await _telaQuieto(t, const Size(390, 1800));
      final m = _Mundo(
        _order(WorkOrderStatus.enRoute, lat: -23.561414, lng: -46.655881),
      );
      final fake = _FakeNav(answer: NavigationLaunchResult.noApp);
      await t.pumpWidget(m.app(detalhe: AppAppearance.a, nav: fake));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('abrir-gps-coleta')));
      expect(fake.calls, 1);
      expect(find.text(kAbrirGpsSemApp), findsOneWidget);
    });

    testWidgets('dois toques durante a abertura → uma abertura só', (t) async {
      await _telaQuieto(t, const Size(390, 1800));
      final m = _Mundo(
        _order(WorkOrderStatus.enRoute, lat: -23.561414, lng: -46.655881),
      );
      final gate = Completer<void>();
      final fake = _FakeNav(gate: gate);
      await t.pumpWidget(m.app(detalhe: AppAppearance.a, nav: fake));
      await t.pumpAndSettle();
      final botao = find.byKey(const Key('abrir-gps-coleta'));
      await t.ensureVisible(botao);
      await t.pumpAndSettle();
      await t.tap(botao);
      await t.pump();
      await t.tap(botao, warnIfMissed: false);
      await t.pump();
      expect(fake.calls, 1);
      gate.complete();
      await t.pumpAndSettle();
      expect(fake.calls, 1);
    });
  });

  // -------------------------------------------------------------------------
  // T-07 · CA-07 — o lugar certo (detalhe e check-in nas 3 aparências)
  // -------------------------------------------------------------------------
  group('T-07 · CA-07 lugar certo no detalhe', () {
    for (final ap in AppAppearance.values) {
      for (final status in const [
        WorkOrderStatus.scheduled,
        WorkOrderStatus.dispatched,
        WorkOrderStatus.enRoute,
      ]) {
        testWidgets('${ap.letter}: ${status.name} mostra o botão', (t) async {
          await _telaQuieto(t, const Size(390, 1800));
          final m = _Mundo(_order(status, lat: -23.561414, lng: -46.655881));
          await t.pumpWidget(m.app(detalhe: ap));
          await t.pumpAndSettle();
          await _abreDestinoNaC(t, ap);
          expect(find.byKey(const Key('abrir-gps-coleta')), findsOneWidget);
        });
      }
      for (final status in const [
        WorkOrderStatus.arrived,
        WorkOrderStatus.completed,
        WorkOrderStatus.cancelled,
      ]) {
        testWidgets('${ap.letter}: ${status.name} esconde o botão', (t) async {
          await _telaQuieto(t, const Size(390, 1800));
          final m = _Mundo(_order(status, lat: -23.561414, lng: -46.655881));
          await t.pumpWidget(m.app(detalhe: ap));
          await t.pumpAndSettle();
          await _abreDestinoNaC(t, ap);
          expect(find.byKey(const Key('abrir-gps-coleta')), findsNothing);
        });
      }
    }
  });

  group('T-07 · CA-07 lugar certo no check-in', () {
    for (final ap in AppAppearance.values) {
      testWidgets('${ap.letter}: Em rota mostra; No local esconde', (t) async {
        await _telaQuieto(t, const Size(390, 1800));
        final m = _Mundo(
          _order(WorkOrderStatus.enRoute, lat: -23.561414, lng: -46.655881),
        );
        await t.pumpWidget(
          m.app(initial: '/work-orders/$_wo/execute', execucao: ap),
        );
        await t.pumpAndSettle();
        expect(find.byKey(const Key('abrir-gps-checkin')), findsOneWidget);

        await t.pumpWidget(
          _Mundo(
            _order(WorkOrderStatus.arrived, lat: -23.561414, lng: -46.655881),
          ).app(initial: '/work-orders/$_wo/execute', execucao: ap),
        );
        await t.pumpAndSettle();
        expect(find.byKey(const Key('abrir-gps-checkin')), findsNothing);
      });
    }
  });

  group('T-07 · CA-07 offline e sem efeito', () {
    testWidgets('offline: o botão continua ligado', (t) async {
      await _telaQuieto(t, const Size(390, 1800));
      final m = _Mundo(
        _order(WorkOrderStatus.enRoute, lat: -23.561414, lng: -46.655881),
        offline: true,
      );
      await t.pumpWidget(m.app(detalhe: AppAppearance.a));
      await t.pumpAndSettle();
      final botao = find.byKey(const Key('abrir-gps-coleta'));
      expect(botao, findsOneWidget);
      expect(
        t
            .widget<OutlinedButton>(
              find.descendant(of: botao, matching: find.byType(OutlinedButton)),
            )
            .onPressed,
        isNotNull,
      );
    });

    testWidgets('tocar não muda o status nem enfileira ação', (t) async {
      await _telaQuieto(t, const Size(390, 1800));
      final m = _Mundo(
        _order(WorkOrderStatus.enRoute, lat: -23.561414, lng: -46.655881),
      );
      final fake = _FakeNav();
      await t.pumpWidget(m.app(detalhe: AppAppearance.a, nav: fake));
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('abrir-gps-coleta')));
      expect(fake.calls, 1);
      expect(m.repo.findById(_wo)!.status, WorkOrderStatus.enRoute);
      expect(await m.acoes(), isEmpty);

      // E o botão do check-in também não enfileira nada.
      final m2 = _Mundo(
        _order(WorkOrderStatus.enRoute, lat: -23.561414, lng: -46.655881),
      );
      await t.pumpWidget(
        m2.app(
          initial: '/work-orders/$_wo/execute',
          execucao: AppAppearance.a,
          nav: fake,
        ),
      );
      await t.pumpAndSettle();
      await _tocar(t, find.byKey(const Key('abrir-gps-checkin')));
      expect(fake.calls, 2);
      expect(await m2.acoes(), isEmpty);
    });
  });

  // -------------------------------------------------------------------------
  // T-09 · CA-09 — alvo ≥ 48 dp e rótulo semântico
  // -------------------------------------------------------------------------
  group('T-09 · CA-09 alvo e semântica', () {
    for (final ap in AppAppearance.values) {
      for (final largura in const [360, 390]) {
        testWidgets('${ap.letter}: alvo ≥ 48 dp em $largura de largura', (
          t,
        ) async {
          await _telaQuieto(t, Size(largura.toDouble(), 1800));
          final m = _Mundo(
            _order(
              WorkOrderStatus.dispatched,
              lat: -23.561414,
              lng: -46.655881,
            ),
          );
          await t.pumpWidget(m.app(detalhe: ap));
          await t.pumpAndSettle();
          await _abreDestinoNaC(t, ap);
          final botao = find.byKey(const Key('abrir-gps-coleta'));
          expect(botao, findsOneWidget);
          expect(t.getSize(botao).height, greaterThanOrEqualTo(48));
          expect(find.bySemanticsLabel('Abrir no GPS'), findsWidgets);
        });
      }
    }
  });

  // -------------------------------------------------------------------------
  // CA-EM1 — nenhuma entrada para /field-map no técnico
  // -------------------------------------------------------------------------
  group('CA-EM1 sem entrada para /field-map', () {
    for (final ap in AppAppearance.values) {
      testWidgets('${ap.letter}: sem botão "Mapa" na barra do detalhe', (
        t,
      ) async {
        await _telaQuieto(t, const Size(390, 1800));
        final m = _Mundo(
          _order(WorkOrderStatus.dispatched, lat: -23.561414, lng: -46.655881),
        );
        await t.pumpWidget(m.app(detalhe: ap));
        await t.pumpAndSettle();
        expect(find.byKey(const Key('work-order-map-action')), findsNothing);
        expect(
          find.descendant(
            of: find.byKey(const Key('detalhe-os-barra')),
            matching: find.text('Mapa'),
          ),
          findsNothing,
        );
      });
    }

    testWidgets('a navegação inferior não tem a aba "Mapa"', (t) async {
      await t.pumpWidget(
        MaterialApp.router(
          routerConfig: GoRouter(
            initialLocation: '/',
            routes: [
              GoRoute(
                path: '/',
                builder: (_, _) => const ErpScaffold(body: SizedBox.shrink()),
              ),
            ],
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Mapa'), findsNothing);
      expect(find.text('Início'), findsOneWidget);
      expect(find.text('OS'), findsOneWidget);
      expect(find.text('Finanças'), findsOneWidget);
      expect(find.text('Perfil'), findsOneWidget);
    });
  });
}
