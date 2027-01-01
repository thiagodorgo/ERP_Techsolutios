import 'dart:convert';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

// B-APP-PONTA-A-PONTA FP-3 (CA-3-2) — "Cheguei no pátio" registra a chegada, com ou
// sem internet: entra na fila do aparelho, o cartão mostra a hora e o aviso de
// envio pendente, e a volta da rede envia. O segundo toque não registra outra.

const _tenant = 'tenant-chegada';
const _wo = 'wo-chegada';
const _cl = 'cl-chegada';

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
  id: 'schema-chegada',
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

/// O servidor do lote de OS, no formato da resposta real (o pacote passa pelo
/// codec do app, na ida e na volta). `recusas` = quantos envios ele devolve
/// porque a coleta ainda não chegou.
class _Servidor implements WorkOrderSyncBatchApi {
  _Servidor({this.recusas = 0});

  int recusas;
  final acoes = <Map<String, dynamic>>[];

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    const codec = WorkOrderSyncCodec();
    final lote = jsonDecode(jsonEncode(codec.encodeRequest(actions))) as Map;
    final aceitas = <Object?>[];
    final recusadas = <Object?>[];
    for (final raw in (lote['actions'] as List).cast<Map>()) {
      acoes.add(Map<String, dynamic>.from(raw));
      final base = {
        'client_action_id': raw['client_action_id'],
        'type': raw['type'],
        'work_order_id': _wo,
      };
      if (recusas > 0) {
        recusas--;
        recusadas.add({
          ...base,
          'status': 'rejected',
          'error': {
            'code': 'UNPROCESSABLE_ENTITY',
            'reason': 'collection_checklist_pending',
            'message': 'Conclua a vistoria de coleta antes da chegada.',
          },
        });
      } else {
        aceitas.add({...base, 'status': 'accepted'});
      }
    }
    return codec.decodeResponse({
      'data': {
        'accepted': aceitas,
        'rejected': recusadas,
        'conflicts': const <Object?>[],
        'already_applied': const <Object?>[],
      },
    });
  }
}

Future<void> _enviar(SyncQueueRepository fila, _Servidor servidor) =>
    WorkOrderSyncReplayService(
      queue: fila,
      api: servidor,
    ).replayTenant(_tenant);

BootstrapSession _sessaoDe(String userId) => BootstrapSession(
  user: AuthenticatedUser(
    userId: userId,
    email: '$userId@tenant.demo',
    tenantRole: 'field_technician',
    tenantRoles: const ['field_technician'],
    scope: 'tenant',
  ),
  activeTenant: _session.activeTenant,
  enabledModules: const [],
  permissions: _session.permissions,
);

WorkOrderRepository _os(
  SyncQueueRepository fila,
  WorkOrderLocalStore aparelho, {
  BootstrapSession session = _session,
}) => WorkOrderRepository(
  session: session,
  syncQueue: fila,
  actionFactory: SyncActionFactory(),
  localStore: aparelho,
);

/// O aparelho que não consegue gravar a anotação da OS na primeira vez.
class _NotaFalhaMemoria extends InMemoryWorkOrderLocalStore {
  _NotaFalhaMemoria() : super([_towOrder()]);

  bool falhar = true;

  @override
  Future<void> saveTimelineEvent(WorkOrderTimelineEvent event) async {
    if (falhar) {
      falhar = false;
      throw StateError('disco cheio');
    }
    await super.saveTimelineEvent(event);
  }
}

class _NotaFalhaDrift extends DriftWorkOrderLocalStore {
  _NotaFalhaDrift(super.db);

  bool falhar = false;

  @override
  Future<void> saveTimelineEvent(WorkOrderTimelineEvent event) async {
    if (falhar) {
      falhar = false;
      throw StateError('disco cheio');
    }
    await super.saveTimelineEvent(event);
  }
}

Future<List<SyncAction>> _chegadas(SyncQueueRepository fila) async => [
  for (final a in await fila.actionsForTenant(_tenant))
    if (a.type == 'work_order.yard_arrival') a,
];

/// Abre a execução da OS num app novo, com a fila e o aparelho dados.
Future<GoRouter> _abrir(
  WidgetTester t,
  WorkOrderRepository woRepo, {
  bool semRede = true,
}) async {
  t.view.physicalSize = const Size(800, 4000);
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
  final clRepo = _checklists(
    await _storeWith([_collectionDone(), _entrega()]),
    _FakeRemoteApi(offline: semRede),
  );
  final router = GoRouter(
    initialLocation: '/work-orders/$_wo/execute',
    routes: [
      GoRoute(
        path: '/work-orders/:id/execute',
        builder: (context, state) =>
            WorkOrderExecuteScreen(workOrderId: state.pathParameters['id']!),
      ),
      GoRoute(
        path: '/checklists/:checklistId/run',
        builder: (context, state) => const Scaffold(body: Text('Vistoria')),
      ),
    ],
  );
  await t.pumpWidget(const SizedBox.shrink());
  await t.pumpWidget(
    ProviderScope(
      overrides: [
        bootstrapSessionProvider.overrideWith((ref) async => _session),
        workOrderRepositoryProvider.overrideWithValue(woRepo),
        checklistRepositoryProvider.overrideWithValue(clRepo),
      ],
      child: MaterialApp.router(routerConfig: router),
    ),
  );
  await t.pumpAndSettle();
  return router;
}

/// Toca o botão, confere que a vistoria de entrega abriu e volta ao cartão.
Future<void> _tocarEVoltar(WidgetTester t, GoRouter router) async {
  await t.tap(find.text('Cheguei no pátio'));
  await t.pumpAndSettle();
  expect(find.text('Vistoria'), findsOneWidget);
  router.pop();
  await t.pumpAndSettle();
}

String _hora(SyncAction a) {
  final d = DateTime.parse(a.payload['occurred_at']! as String).toLocal();
  String dois(int n) => n.toString().padLeft(2, '0');
  return 'Chegada registrada às ${dois(d.hour)}:${dois(d.minute)}';
}

MobileChecklistRun _entrega() =>
    _local('clrun-e_1', MobileChecklistRunKind.delivery, serverId: 'srv-e');

final _aviso = find.text('Enviando o que falta');

void main() {
  testWidgets(
    'CH1 — sem rede, a chegada entra na fila e o cartão mostra a hora '
    'e o envio pendente; a volta da rede envia e o aviso some',
    (t) async {
      final fila = PersistentSyncQueueRepository(InMemorySyncActionStore());
      final aparelho = InMemoryWorkOrderLocalStore([_towOrder()]);
      final router = await _abrir(t, _os(fila, aparelho));
      expect(find.textContaining('Chegada registrada'), findsNothing);
      expect(_aviso, findsNothing);

      await _tocarEVoltar(t, router);

      final chegada = (await _chegadas(fila)).single;
      expect(chegada.status, SyncStatus.pending);
      expect(find.text(_hora(chegada)), findsOneWidget);
      expect(_aviso, findsNothing);
      expect(
        find.text('Sem conexão · fica guardado no aparelho'),
        findsOneWidget,
      );
      expect(find.text('Envio: há itens na fila'), findsNothing);
      expect((await _chegadas(fila)).single.status, SyncStatus.pending);

      final servidor = _Servidor();
      await _enviar(fila, servidor);
      await t.pumpAndSettle();

      final enviada = servidor.acoes.single;
      expect(enviada['type'], WorkOrderSyncActionTypes.yardArrival);
      expect(enviada['client_action_id'], chegada.clientActionId);
      expect(enviada['payload'], {
        'work_order_id': _wo,
        'metadata': {
          'source': 'mobile_offline',
          'local_id': _wo,
          'occurred_at': chegada.payload['occurred_at'],
        },
      });
      expect((await _chegadas(fila)).single.status, SyncStatus.synced);
      expect(find.text(_hora(chegada)), findsOneWidget);
      expect(_aviso, findsNothing);
      expect(find.text('Envio: nada na fila'), findsNothing);
      expect((await _chegadas(fila)).single.status, SyncStatus.synced);
    },
  );

  testWidgets('CH2 — o segundo toque não registra outra chegada, na fila ou já '
      'enviada, e segue abrindo a vistoria', (t) async {
    final fila = PersistentSyncQueueRepository(InMemorySyncActionStore());
    final router = await _abrir(
      t,
      _os(fila, InMemoryWorkOrderLocalStore([_towOrder()])),
    );
    await _tocarEVoltar(t, router);
    final primeira = (await _chegadas(fila)).single;

    await _tocarEVoltar(t, router);
    await _enviar(fila, _Servidor());
    await t.pumpAndSettle();
    await _tocarEVoltar(t, router);

    expect(
      (await _chegadas(fila)).single.clientActionId,
      primeira.clientActionId,
    );
  });

  test('CH3 — dois toques ao mesmo tempo guardam uma chegada só', () async {
    final fila = PersistentSyncQueueRepository(InMemorySyncActionStore());
    final repo = _os(fila, InMemoryWorkOrderLocalStore([_towOrder()]));
    await repo.load();

    final duas = await Future.wait([
      repo.registerYardArrival(_wo),
      repo.registerYardArrival(_wo),
    ]);

    expect(duas.first.clientActionId, duas.last.clientActionId);
    expect(await _chegadas(fila), hasLength(1));
  });

  testWidgets('CH4 — fechar e abrir o app mantém a chegada registrada e '
      'pendente, e ela ainda é enviada', (t) async {
    final disco = InMemorySyncActionStore();
    final aparelho = InMemoryWorkOrderLocalStore([_towOrder()]);
    final antes = PersistentSyncQueueRepository(disco);
    await _tocarEVoltar(t, await _abrir(t, _os(antes, aparelho)));
    final chegada = (await _chegadas(antes)).single;

    final depois = PersistentSyncQueueRepository(disco);
    await _abrir(t, _os(depois, aparelho));

    expect(find.text(_hora(chegada)), findsOneWidget);
    expect(_aviso, findsNothing);
    expect(
      find.text('Sem conexão · fica guardado no aparelho'),
      findsOneWidget,
    );
    final servidor = _Servidor();
    await _enviar(depois, servidor);
    expect(servidor.acoes.single['client_action_id'], chegada.clientActionId);
  });

  test('CH5 — troca de usuário: a chegada pendente continua na fila, e não '
      'aparece como sendo de quem entrou', () async {
    final fila = PersistentSyncQueueRepository(InMemorySyncActionStore());
    final aparelho = InMemoryWorkOrderLocalStore([_towOrder()]);
    final a = _os(fila, aparelho, session: _sessaoDe('tecnico-a'));
    await a.load();
    final chegada = await a.registerYardArrival(_wo);

    final b = _os(fila, aparelho, session: _sessaoDe('tecnico-b'));
    await b.load();

    expect(await b.yardArrival(_wo), isNull);
    expect((await a.yardArrival(_wo))?.clientActionId, chegada.clientActionId);
    expect((await _chegadas(fila)).single.status, SyncStatus.pending);
  });

  test('CH6 — a chegada que passa na frente da coleta é devolvida e a MESMA '
      'ação entra no passe seguinte', () async {
    final fila = PersistentSyncQueueRepository(InMemorySyncActionStore());
    final repo = _os(fila, InMemoryWorkOrderLocalStore([_towOrder()]));
    await repo.load();
    await repo.registerYardArrival(_wo);
    final servidor = _Servidor(recusas: 1);

    await _enviar(fila, servidor);
    expect((await _chegadas(fila)).single.status, SyncStatus.failed);
    await _enviar(fila, servidor);

    expect((await _chegadas(fila)).single.status, SyncStatus.synced);
    expect(servidor.acoes.map((a) => a['client_action_id']).toSet(), {
      (await _chegadas(fila)).single.clientActionId,
    });
  });

  test('CH7 — se a anotação não grava, a pessoa vê a falha e nada fica para '
      'enviar; o novo toque registra uma chegada só', () async {
    final fila = PersistentSyncQueueRepository(InMemorySyncActionStore());
    final repo = _os(fila, _NotaFalhaMemoria());
    await repo.load();

    await expectLater(repo.registerYardArrival(_wo), throwsStateError);
    expect(await _chegadas(fila), isEmpty);
    expect(await repo.yardArrival(_wo), isNull);

    await repo.registerYardArrival(_wo);
    expect(await _chegadas(fila), hasLength(1));
  });

  test('CH8 — no banco do aparelho, anotação e chegada entram juntas ou '
      'nenhuma das duas', () async {
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    final fila = PersistentSyncQueueRepository(DriftSyncActionStore(db));
    final aparelho = _NotaFalhaDrift(db);
    await aparelho.saveWorkOrder(_towOrder());
    final repo = WorkOrderRepository(
      session: _session,
      syncQueue: fila,
      actionFactory: SyncActionFactory(),
      localStore: aparelho,
      allowSeedOrders: false,
      creationDatabase: db,
    );
    await repo.load();
    aparelho.falhar = true;

    await expectLater(repo.registerYardArrival(_wo), throwsStateError);
    expect(await _chegadas(fila), isEmpty);
    expect(await aparelho.loadTimeline(_wo), isEmpty);

    await repo.registerYardArrival(_wo);
    expect(await _chegadas(fila), hasLength(1));
    expect(await aparelho.loadTimeline(_wo), hasLength(1));
  });
}
