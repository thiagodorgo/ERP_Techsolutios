import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/navigation/navigation_launcher.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:flutter/material.dart' hide NavigationDestination;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../support/mobile_access_test_support.dart';

// B-APP-GUINCHO-ENXUTO F4 — coleta feita e entrega sem resposta: a execução
// mostra "A caminho do pátio", o GPS leva ao DESTINO e "Cheguei no pátio" abre a
// vistoria de ENTREGA, com ou sem rede. Fora dessa perna, nada muda.

const _tenant = 'tenant-bsan314';
const _wo = 'wo-bsan314';
const _cl = 'cl-bsan314';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenant, displayName: 'Guincho'),
  enabledModules: [],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:status',
    'work_orders:update',
  }),
);

const _schema = MobileChecklistSchema(
  id: 'schema-bsan314',
  checklistId: _cl,
  version: 'v1',
  title: 'Vistoria do Veículo',
  fields: [],
);

WorkOrder _towOrder({
  WorkOrderServiceType type = WorkOrderServiceType.tow,
  bool comDestino = true,
}) => WorkOrder(
  localId: _wo,
  serverId: _wo,
  tenantId: _tenant,
  code: 'OS-2891',
  title: 'Reboque leve',
  customerName: 'Indústria Alfa',
  serviceAddress: 'Av. Afonso Pena, 2000',
  destinationAddress: comDestino ? 'Pátio Norte, 10' : null,
  destinationLatitude: comDestino ? -19.5 : null,
  destinationLongitude: comDestino ? -43.9 : null,
  latitude: -19.9,
  longitude: -43.1,
  attendedVehicleModel: 'Gol 1.6',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 11, 11),
  checklistId: _cl,
  serviceType: type,
);

class _FakeRemoteApi implements ChecklistRemoteApi {
  _FakeRemoteApi({this.offline = false});

  final List<RemoteChecklistRun> runs = const [];
  final bool offline;

  @override
  Future<List<RemoteChecklistRun>> fetchRunsForWorkOrder(
    String workOrderId, {
    String? checklistId,
  }) async {
    if (offline) throw const ApiNetworkError();
    return runs;
  }

  @override
  Future<MobileChecklistSchema> fetchChecklistRender(String checklistId) =>
      offline ? Future.error(const ApiNetworkError()) : Future.value(_schema);

  @override
  Future<List<MobileChecklistTemplate>> fetchAvailableChecklists({
    required String tenantId,
    String? workOrderId,
  }) async => const [];

  @override
  Future<String> createRun({
    required String checklistId,
    required String workOrderId,
    required String tenantId,
    required String userId,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> patchRun({
    required String runId,
    required Map<String, Object?> answers,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> completeRun(String runId) =>
      Future.error(const ApiNetworkError());

  @override
  Future<void> createMarker({
    required String runId,
    required String type,
    String? label,
    String? description,
    String? positionLabel,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> createDivergence({
    required String runId,
    required String description,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> acknowledge({
    required String runId,
    required String acknowledgedByName,
    required String acknowledgedByRole,
  }) => Future.error(const ApiNetworkError());

  @override
  Future<void> attachMetadata({
    required String runId,
    required String fieldId,
    required String fileName,
    required String mimeType,
    required int sizeBytes,
    String? checksum,
  }) => Future.error(const ApiNetworkError());
}

final _answer = MobileChecklistAnswer(
  fieldId: 'f-retrovisor',
  textValue: 'Trincado',
  answeredAt: DateTime.utc(2026, 11, 11, 11),
);

MobileChecklistRun _local(
  String localId,
  MobileChecklistRunKind kind, {
  String? serverId,
  String checklistId = _cl,
  MobileChecklistRunStatus status = MobileChecklistRunStatus.inProgress,
  bool answered = false,
}) => MobileChecklistRun(
  localId: localId,
  serverId: serverId,
  tenantId: _tenant,
  checklistId: checklistId,
  workOrderId: _wo,
  schemaVersion: 'v1',
  status: status,
  kind: kind,
  executedByUserId: _session.user.userId,
  startedAt: DateTime.utc(2026, 11, 11),
  syncStatus: SyncStatus.synced,
  answers: answered ? {_answer.fieldId: _answer} : const {},
);

MobileChecklistRun _collectionDone() => _local(
  'clrun-c_1',
  MobileChecklistRunKind.collection,
  serverId: 'srv-c',
  status: MobileChecklistRunStatus.completed,
  answered: true,
);

ChecklistRepository _checklists(
  InMemoryChecklistLocalStore store,
  ChecklistRemoteApi remote,
) => ChecklistRepository(
  session: _session,
  syncQueue: InMemorySyncQueueRepository(),
  actionFactory: SyncActionFactory(),
  localStore: store,
  remoteApi: remote,
);

Future<InMemoryChecklistLocalStore> _storeWith(
  List<MobileChecklistRun> runs,
) async {
  final store = InMemoryChecklistLocalStore(schemas: [_schema]);
  for (final run in runs) {
    await store.saveRun(run);
  }
  return store;
}

Widget _app(WorkOrder wo, ChecklistRepository clRepo, _Lancador gps) {
  final woRepo = WorkOrderRepository(
    session: _session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryWorkOrderLocalStore([wo]),
  );
  return ProviderScope(
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((ref) async => _session),
      workOrderRepositoryProvider.overrideWithValue(woRepo),
      checklistRepositoryProvider.overrideWithValue(clRepo),
      navigationLauncherProvider.overrideWithValue(gps),
    ],
    child: MaterialApp.router(
      routerConfig: GoRouter(
        initialLocation: '/work-orders/${wo.localId}/execute',
        routes: [
          GoRoute(
            path: '/work-orders/:id/execute',
            builder: (context, state) => WorkOrderExecuteScreen(
              workOrderId: state.pathParameters['id']!,
            ),
          ),
          GoRoute(
            path: '/work-orders/:id',
            builder: (context, state) =>
                const Scaffold(body: Center(child: Text('Detalhe'))),
          ),
          GoRoute(
            path: '/checklists/:checklistId/run',
            builder: (context, state) =>
                Scaffold(body: Text('Vistoria ${state.uri}')),
          ),
          GoRoute(
            path: '/checklists/:checklistId/comparison',
            builder: (context, state) =>
                Scaffold(body: Text('Comparação ${state.uri}')),
          ),
        ],
      ),
    ),
  );
}

class _Lancador implements NavigationLauncher {
  final destinos = <NavigationDestination>[];

  @override
  Future<NavigationLaunchResult> open(NavigationDestination d) async {
    destinos.add(d);
    return NavigationLaunchResult.opened;
  }
}

Future<_Lancador> _pump(
  WidgetTester t,
  WorkOrder wo,
  List<MobileChecklistRun> runs, {
  bool offline = false,
  InMemoryChecklistLocalStore? store,
}) async {
  t.view.physicalSize = const Size(800, 4000);
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  final gps = _Lancador();
  final repo = _checklists(
    store ?? await _storeWith(runs),
    _FakeRemoteApi(offline: offline),
  );
  await t.pumpWidget(_app(wo, repo, gps));
  await t.pumpAndSettle();
  return gps;
}

MobileChecklistRun _entrega({bool answered = false}) => _local(
  'clrun-e_1',
  MobileChecklistRunKind.delivery,
  serverId: 'srv-e',
  answered: answered,
);

final _cartao = find.byKey(const ValueKey('rota-patio'));

void main() {
  testWidgets('T4-1 — "Abrir no GPS" do cartão leva ao pátio, não à coleta', (
    t,
  ) async {
    final gps = await _pump(t, _towOrder(), [_collectionDone(), _entrega()]);

    expect(_cartao, findsOneWidget);
    expect(find.text('A caminho do pátio'), findsOneWidget);
    expect(find.text('Pátio Norte, 10'), findsWidgets);
    expect(find.text('Veículo: Gol 1.6'), findsOneWidget);
    expect(find.text('Nenhuma avaria marcada na coleta'), findsOneWidget);

    await t.tap(
      find.descendant(of: _cartao, matching: find.text('Abrir no GPS')),
    );
    await t.pumpAndSettle();

    expect(gps.destinos.single.latitude, -19.5);
    expect(gps.destinos.single.longitude, -43.9);
    expect(gps.destinos.single.endereco, 'Pátio Norte, 10');
    expect(gps.destinos.single.rotulo, 'Local da entrega');
  });

  testWidgets('T4-1b — sem destino só o aviso, sem o botão do GPS', (t) async {
    await _pump(t, _towOrder(comDestino: false), [
      _collectionDone(),
      _entrega(),
    ]);

    expect(find.text('Pátio sem endereço informado'), findsOneWidget);
    expect(
      find.descendant(
        of: _cartao,
        matching: find.text('Sem endereço para abrir no GPS'),
      ),
      findsNothing,
    );
    expect(
      find.descendant(of: _cartao, matching: find.text('Abrir no GPS')),
      findsNothing,
    );
  });

  for (final entrega in [false, true]) {
    final fase = entrega ? 'entrega' : 'coleta';
    testWidgets('D-57 — concluir a $fase e voltar já mostra o passo seguinte', (
      t,
    ) async {
      final store = await _storeWith([
        if (entrega)
          _collectionDone()
        else
          _local(
            'clrun-c_1',
            MobileChecklistRunKind.collection,
            serverId: 'srv-c',
          ),
        _entrega(),
      ]);
      await _pump(t, _towOrder(), const [], store: store);
      expect(_cartao, entrega ? findsOneWidget : findsNothing);

      await t.tap(
        entrega
            ? find.text('Cheguei no pátio')
            : find
                  .descendant(
                    of: find.byKey(const ValueKey('bsan314-fase-coleta')),
                    matching: find.byWidgetPredicate(
                      (w) => w is ButtonStyleButton,
                    ),
                  )
                  .first,
      );
      await t.pumpAndSettle();
      expect(find.textContaining('Vistoria /checklists'), findsOneWidget);
      await store.saveRun(
        entrega
            ? _local(
                'clrun-e_1',
                MobileChecklistRunKind.delivery,
                serverId: 'srv-e',
                status: MobileChecklistRunStatus.completed,
                answered: true,
              )
            : _collectionDone(),
      );
      GoRouter.of(t.element(find.textContaining('Vistoria /checklists'))).pop();
      await t.pumpAndSettle();

      if (entrega) {
        expect(find.text('Concluir OS'), findsOneWidget);
        final concluir = t.widget<FilledButton>(
          find.widgetWithText(FilledButton, 'Concluir OS'),
        );
        expect(concluir.onPressed, isNotNull);
      } else {
        expect(_cartao, findsOneWidget);
        expect(find.text('Cheguei no pátio'), findsOneWidget);
      }
    });
  }

  testWidgets('T4-2 — "Cheguei no pátio" abre a vistoria de entrega sem rede', (
    t,
  ) async {
    await _pump(t, _towOrder(), [_collectionDone(), _entrega()], offline: true);

    await t.tap(find.text('Cheguei no pátio'));
    await t.pumpAndSettle();

    expect(
      find.text('Vistoria /checklists/$_cl/run?workOrderId=$_wo&kind=delivery'),
      findsOneWidget,
    );
  });

  testWidgets(
    'T4-3 — outra perna do guincho e prestador não mostram o cartão',
    (t) async {
      final casos = <String, (WorkOrder, List<MobileChecklistRun>)>{
        'sem entrega confirmada': (_towOrder(), [_collectionDone()]),
        'coleta aberta': (
          _towOrder(),
          [
            _local(
              'clrun-c_1',
              MobileChecklistRunKind.collection,
              serverId: 'srv-c',
            ),
            _entrega(),
          ],
        ),
        'entrega já respondida': (
          _towOrder(),
          [_collectionDone(), _entrega(answered: true)],
        ),
        'prestador': (
          _towOrder(type: WorkOrderServiceType.provider),
          [_collectionDone(), _entrega()],
        ),
      };
      for (final MapEntry(:key, :value) in casos.entries) {
        await t.pumpWidget(const SizedBox.shrink());
        await _pump(t, value.$1, value.$2);
        expect(_cartao, findsNothing, reason: key);
        expect(find.text('Cheguei no pátio'), findsNothing, reason: key);
      }
    },
  );
}
