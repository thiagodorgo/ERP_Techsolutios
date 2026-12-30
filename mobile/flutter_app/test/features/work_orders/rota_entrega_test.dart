// B-APP-PONTA-ROTA-ENTREGA (FP-3a · CA-3-1) — o botão do GPS do aparelho
// aparece nos estados da entrega do guincho com o PÁTIO como destino: no
// detalhe, na execução e no "GPS" do Início. Sem mapa dentro do app.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/location/gps_service.dart';
import 'package:erp_techsolutions_mobile/core/navigation/navigation_launcher.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_operational_map_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/material.dart' hide NavigationDestination;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart'
    show
        GuinchoRemote,
        GuinchoRemoteApi,
        fixarTela,
        capturaKey,
        capturar,
        capturasDir,
        loadMaterialIcons,
        loadRoboto,
        temaDe;
import '../../support/mobile_access_test_support.dart';

const _tenant = 'tenant-entrega';
const _wo = 'wo-entrega';
const _cl = 'cl-entrega';
const _patio = 'Pátio Norte, 10';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Guincho'),
  enabledModules: [],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:status',
    'work_orders:update',
    'field_location:send',
  }),
);

WorkOrder _os(
  WorkOrderStatus status, {
  WorkOrderServiceType type = WorkOrderServiceType.tow,
  String? checklistId = _cl,
  bool comDestino = true,
}) => WorkOrder(
  localId: _wo,
  serverId: _wo,
  tenantId: _tenant,
  code: 'OS-2891',
  title: 'Reboque leve',
  customerName: 'Indústria Alfa',
  serviceAddress: 'Av. Afonso Pena, 2000',
  latitude: -19.9,
  longitude: -43.1,
  destinationAddress: comDestino ? _patio : null,
  destinationLatitude: comDestino ? -19.5 : null,
  destinationLongitude: comDestino ? -43.9 : null,
  status: status,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 1),
  checklistId: checklistId,
  serviceType: type,
);

MobileChecklistRun _run(
  MobileChecklistRunKind kind, {
  required bool concluida,
}) => MobileChecklistRun(
  localId: 'run-${kind.name}',
  serverId: 'srv-${kind.name}',
  tenantId: _tenant,
  checklistId: _cl,
  workOrderId: _wo,
  schemaVersion: 'v1',
  status: concluida
      ? MobileChecklistRunStatus.completed
      : MobileChecklistRunStatus.inProgress,
  kind: kind,
  executedByUserId: _session.user.userId,
  startedAt: DateTime.utc(2026, 12, 1),
  answers: const {},
  syncStatus: SyncStatus.synced,
);

final _coletaFeita = [_run(MobileChecklistRunKind.collection, concluida: true)];
final _coletaAberta = [
  _run(MobileChecklistRunKind.collection, concluida: false),
];

class _Gps implements NavigationLauncher {
  final destinos = <NavigationDestination>[];

  @override
  Future<NavigationLaunchResult> open(NavigationDestination d) async {
    destinos.add(d);
    return NavigationLaunchResult.opened;
  }
}

Future<_Gps> _pump(
  WidgetTester t,
  WorkOrder wo,
  String rota, {
  List<MobileChecklistRun> runs = const [],
  Size size = const Size(800, 4000),
  ThemeData? tema,
}) async {
  fixarTela(t, size);
  final gps = _Gps();
  final store = InMemoryChecklistLocalStore();
  for (final run in runs) {
    await store.saveRun(run);
  }
  final checklists = ChecklistRepository(
    session: _session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: store,
    remoteApi: GuinchoRemoteApi(GuinchoRemote.ok),
  );
  final ordens = InMemoryWorkOrderLocalStore([wo]);
  final repo = WorkOrderRepository(
    session: _session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: ordens,
    seedWorkOrders: [wo],
    allowSeedOrders: false,
  );
  final router = GoRouter(
    initialLocation: rota,
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => const HomeScreen(session: _session, modoDev: false),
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
      GoRoute(
        path: '/field-map',
        builder: (_, s) => WorkOrderOperationalMapScreen(
          workOrderId: s.uri.queryParameters['workOrderId'],
        ),
      ),
    ],
  );
  await t.pumpWidget(const SizedBox.shrink());
  await t.pumpWidget(
    ProviderScope(
      overrides: [
        towMobileScreenOverride,
        bootstrapSessionProvider.overrideWith((_) async => _session),
        expenseLocalStoreProvider.overrideWithValue(
          InMemoryExpenseLocalStore(),
        ),
        syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore()),
        workOrderLocalStoreProvider.overrideWithValue(ordens),
        workOrderRepositoryProvider.overrideWithValue(repo),
        checklistRepositoryProvider.overrideWithValue(checklists),
        gpsAvailableProvider.overrideWith((_) async => true),
        navigationLauncherProvider.overrideWithValue(gps),
      ],
      child: RepaintBoundary(
        key: capturaKey,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: tema,
          routerConfig: router,
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
  return gps;
}

final _entrega = find.byKey(const Key('abrir-gps-entrega'));

Future<void> _tocar(WidgetTester t, Finder f) async {
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  await t.tap(f);
  await t.pumpAndSettle();
}

void _noPatio(_Gps gps) {
  expect(gps.destinos.single.endereco, _patio);
  expect(gps.destinos.single.latitude, -19.5);
  expect(gps.destinos.single.longitude, -43.9);
}

const _detalhe = '/work-orders/$_wo';
const _execucao = '/work-orders/$_wo/execute';
const _estadosDaEntrega = [
  WorkOrderStatus.inService,
  WorkOrderStatus.paused,
  WorkOrderStatus.exception,
];

void main() {
  testWidgets('guincho: endereço antigo do mapa orienta a usar o GPS', (
    t,
  ) async {
    await _pump(
      t,
      _os(WorkOrderStatus.inService),
      '/field-map?workOrderId=$_wo',
    );
    expect(find.text('Use o GPS do aparelho'), findsOneWidget);
    expect(find.textContaining('Mapa operacional'), findsNothing);
  });

  if (capturasDir != null) {
    for (final tema in AppThemeMode.values) {
      testWidgets('GPS externo no tema ${tema.name}', (t) async {
        await t.runAsync(loadRoboto);
        await t.runAsync(loadMaterialIcons);
        for (final (rota, nome) in [
          ('/field-map?workOrderId=$_wo', 'gps'),
          (_detalhe, 'detalhe'),
        ]) {
          await _pump(
            t,
            _os(WorkOrderStatus.inService),
            rota,
            runs: _coletaFeita,
            tema: temaDe(tema),
            size: const Size(390, 812),
          );
          if (rota == _detalhe) {
            await t.ensureVisible(find.text('Localização operacional'));
            await t.pumpAndSettle();
          }
          expect(find.text('Abrir mapa'), findsNothing);
          await capturar(t, 'eacampo-2812-$nome-${tema.name}', pixelRatio: 1);
        }
      });
    }
  }

  for (final (tela, rota) in [('detalhe', _detalhe), ('execução', _execucao)]) {
    for (final status in _estadosDaEntrega) {
      testWidgets('$tela · ${status.name}: o GPS leva ao pátio', (t) async {
        final gps = await _pump(t, _os(status), rota, runs: _coletaFeita);
        expect(_entrega, findsOneWidget);
        expect(find.text('Abrir mapa'), findsNothing);
        expect(find.text(_patio), findsOneWidget);
        await _tocar(t, _entrega);
        _noPatio(gps);
      });
    }

    testWidgets('$tela · guincho sem vistoria em atendimento', (t) async {
      final gps = await _pump(
        t,
        _os(WorkOrderStatus.inService, checklistId: null),
        rota,
      );
      await _tocar(t, _entrega);
      _noPatio(gps);
    });

    testWidgets('$tela · coleta aberta, prestador e OS concluída: sem pátio', (
      t,
    ) async {
      await _pump(t, _os(WorkOrderStatus.inService), rota, runs: _coletaAberta);
      expect(_entrega, findsNothing, reason: 'coleta aberta');
      for (final wo in [
        _os(WorkOrderStatus.inService, type: WorkOrderServiceType.provider),
        _os(WorkOrderStatus.completed),
      ]) {
        await _pump(t, wo, rota, runs: _coletaFeita);
        expect(_entrega, findsNothing, reason: wo.status.name);
      }
    });
  }

  testWidgets('detalhe · antes do atendimento, só o botão da coleta', (
    t,
  ) async {
    for (final status in [
      WorkOrderStatus.scheduled,
      WorkOrderStatus.dispatched,
      WorkOrderStatus.enRoute,
      WorkOrderStatus.arrived,
    ]) {
      await _pump(t, _os(status), _detalhe, runs: _coletaFeita);
      expect(_entrega, findsNothing, reason: status.name);
    }
  });

  testWidgets('execução · vistoria de entrega respondida: GPS segue', (
    t,
  ) async {
    final gps = await _pump(
      t,
      _os(WorkOrderStatus.inService),
      _execucao,
      runs: [
        ..._coletaFeita,
        _run(MobileChecklistRunKind.delivery, concluida: true),
      ],
    );
    await _tocar(t, _entrega);
    _noPatio(gps);
  });

  testWidgets('execução · a caminho do pátio: um botão só (o do cartão)', (
    t,
  ) async {
    await _pump(
      t,
      _os(WorkOrderStatus.inService),
      _execucao,
      runs: [
        ..._coletaFeita,
        _run(MobileChecklistRunKind.delivery, concluida: false),
      ],
    );
    expect(find.text('Abrir no GPS'), findsOneWidget);
    expect(_entrega, findsNothing);
  });

  testWidgets('Início · "GPS" na entrega leva ao pátio', (t) async {
    final gps = await _pump(
      t,
      _os(WorkOrderStatus.inService),
      '/',
      runs: _coletaFeita,
    );
    await _tocar(t, find.text('GPS'));
    _noPatio(gps);
  });

  testWidgets('Início · "GPS" antes da coleta leva à coleta', (t) async {
    final gps = await _pump(
      t,
      _os(WorkOrderStatus.inService),
      '/',
      runs: _coletaAberta,
    );
    await _tocar(t, find.text('GPS'));
    expect(gps.destinos.single.endereco, 'Av. Afonso Pena, 2000');
  });

  testWidgets('Início · entrega sem endereço do pátio avisa', (t) async {
    final gps = await _pump(
      t,
      _os(WorkOrderStatus.inService, comDestino: false),
      '/',
      runs: _coletaFeita,
    );
    await _tocar(t, find.text('GPS'));
    expect(gps.destinos, isEmpty);
    expect(find.text('Sem endereço para abrir no GPS'), findsOneWidget);
  });
}
