import 'dart:io';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_conflict_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_stalled_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/tow_intake_draft.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_conclusion_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_components.dart';
import 'package:go_router/go_router.dart';

import '../../capturas/captura_helper.dart' show loadRoboto;
import '../../support/mobile_access_test_support.dart';

// B-APP-GUINCHO-ENXUTO F5 — "Conferir" e concluir: com a liberação da
// pré-entrada o guincheiro vai à conclusão; sem ela, conclui como hoje (pergunta
// ao dono em aberto). A tela diz "na fila" enquanto a ação não subiu.

const _tenant = 'tenant-bsan314';
const _wo = 'wo-bsan314';
const _cl = 'cl-bsan314';

BootstrapSession _sessao({bool comLiberacao = true}) => BootstrapSession(
  activeTenant: const TenantContext(tenantId: _tenant, displayName: 'Guincho'),
  enabledModules: const [
    EnabledModule(
      id: 'work_orders',
      title: 'Ordens de Serviço',
      route: '/work-orders',
    ),
  ],
  permissions: PermissionSet({
    'work_orders:read',
    'work_orders:status',
    'work_orders:update',
    'mobile:tow:access',
    if (comLiberacao) 'mobile:tow:intake',
  }),
);

final _session = _sessao();

const _schema = MobileChecklistSchema(
  id: 'schema-bsan314',
  checklistId: _cl,
  version: 'v1',
  title: 'Vistoria do Veículo',
  fields: [],
);

WorkOrder _towOrder({WorkOrderServiceType type = WorkOrderServiceType.tow}) =>
    WorkOrder(
      localId: _wo,
      serverId: _wo,
      tenantId: _tenant,
      code: 'OS-2891',
      title: 'Reboque leve',
      customerName: 'Indústria Alfa',
      serviceAddress: 'Av. Afonso Pena, 2000',
      status: WorkOrderStatus.inService,
      priority: WorkOrderPriority.normal,
      syncStatus: SyncStatus.synced,
      createdAt: DateTime.utc(2026, 11, 11),
      checklistId: _cl,
      serviceType: type,
      attendedVehiclePlateMasked: 'ABC-1D**',
    );

class _FakeRemoteApi implements ChecklistRemoteApi {
  _FakeRemoteApi();

  final List<RemoteChecklistRun> runs = const [];
  final bool offline = false;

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
  executedByUserId: _sessao().user.userId,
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

WorkOrderRepository _woRepo(
  BootstrapSession session,
  WorkOrder wo,
  SyncQueueRepository queue,
  TowIntakeDraftStore drafts,
) => WorkOrderRepository(
  session: session,
  syncQueue: queue,
  actionFactory: SyncActionFactory(),
  localStore: InMemoryWorkOrderLocalStore([wo]),
  towIntakeDraftStore: drafts,
);

class _SemRede extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

Widget _app(
  BootstrapSession session,
  WorkOrderRepository woRepo,
  ChecklistRepository clRepo,
  SyncQueueRepository queue, {
  required String inicio,
  required bool semRede,
  ThemeData? tema,
}) {
  final prest = PrestadorRepository(
    session: session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryPrestadorLocalStore(),
  );
  return ProviderScope(
    key: UniqueKey(),
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((ref) async => session),
      workOrderRepositoryProvider.overrideWithValue(woRepo),
      checklistRepositoryProvider.overrideWithValue(clRepo),
      prestadorRepositoryProvider.overrideWithValue(prest),
      syncQueueRepositoryProvider.overrideWithValue(queue),
      if (semRede) networkStatusProvider.overrideWith(_SemRede.new),
    ],
    child: MaterialApp.router(
      theme: tema,
      themeAnimationDuration: Duration.zero,
      routerConfig: GoRouter(
        initialLocation: inicio,
        routes: [
          GoRoute(
            path: '/work-orders/:id/execute',
            builder: (context, state) => WorkOrderExecuteScreen(
              workOrderId: state.pathParameters['id']!,
            ),
          ),
          GoRoute(
            path: '/work-orders/:id/conclusion',
            builder: (context, state) => WorkOrderConclusionScreen(
              workOrderId: state.pathParameters['id']!,
            ),
          ),
          GoRoute(
            path: '/work-orders/:id',
            builder: (context, state) =>
                const Scaffold(body: Center(child: Text('Detalhe'))),
          ),
        ],
      ),
    ),
  );
}

const _rascunho = TowIntakeDraft(
  drvNumber: 'DRV-0001',
  vehicle: TowIntakeVehicle(
    plate: 'ABC1D23',
    brand: 'VW',
    model: 'Gol',
    color: 'Prata',
  ),
  driver: TowIntakePerson(name: 'Ana Motorista'),
  owner: TowIntakePerson(name: 'Bruno Dono'),
);

const _conclusao = '/work-orders/$_wo/conclusion';
const _execucao = '/work-orders/$_wo/execute';
final _formulario = find.byKey(const ValueKey('tow-intake-single-layout'));

/// Razão de contraste (WCAG) entre duas cores opacas.
double _contraste(Color a, Color b) {
  final x = a.computeLuminance(), y = b.computeLuminance();
  return (x > y ? x + 0.05 : y + 0.05) / (x > y ? y + 0.05 : x + 0.05);
}

void main() {
  setUpAll(loadRoboto);
  late InMemorySyncQueueRepository queue;
  late InMemoryTowIntakeDraftStore drafts;

  setUp(() {
    queue = InMemorySyncQueueRepository();
    drafts = InMemoryTowIntakeDraftStore();
  });

  Future<List<SyncAction>> fila() => queue.actionsForTenant(_tenant);

  Future<WorkOrderRepository> abrir(
    WidgetTester t, {
    bool comLiberacao = true,
    List<MobileChecklistRun>? runs,
    List<MobileChecklistMarker> markers = const [],
    String inicio = _execucao,
    bool semRede = false,
    Size tela = const Size(800, 4000),
    ThemeData? tema,
  }) async {
    t.view.physicalSize = tela;
    t.view.devicePixelRatio = 1.0;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    final session = _sessao(comLiberacao: comLiberacao);
    final repo = _woRepo(session, _towOrder(), queue, drafts);
    final store = await _storeWith(runs ?? [_collectionDone()]);
    for (final marker in markers) {
      await store.saveMarker(marker);
    }
    final cl = _checklists(store, _FakeRemoteApi());
    await t.pumpWidget(
      _app(
        session,
        repo,
        cl,
        queue,
        inicio: inicio,
        semRede: semRede,
        tema: tema,
      ),
    );
    await t.pumpAndSettle();
    return repo;
  }

  testWidgets('G1 descarte não é aceite e mantém formulário', (t) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    final action = (await fila()).single.copyWith(
      status: SyncStatus.failed,
      retryCount: 5,
    );
    await queue.update(resolveStalledAction(action, StalledChoice.discard));
    drafts = InMemoryTowIntakeDraftStore();
    await abrir(t, inicio: _conclusao);
    expect(find.byKey(const Key('tow-intake-sent')), findsNothing);
    expect(_formulario, findsOneWidget);
    expect(find.text('ABC1D23'), findsWidgets);
    expect(find.textContaining('não foi enviada'), findsWidgets);
  });

  testWidgets('N1 na fila não permite outro toque', (t) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    await abrir(t, inicio: _conclusao);
    final button = t.widget<FilledButton>(
      find.byKey(const Key('tow-intake-submit')),
    );
    expect(button.onPressed, isNull);
  });

  test('G1 versão do gestor deixa marca persistente', () async {
    final action = SyncAction(
      clientActionId: 'a',
      tenantId: _tenant,
      userId: _session.user.userId,
      type: WorkOrderSyncActionTypes.towIntake,
      payload: const {'local_id': _wo},
      status: SyncStatus.conflict,
      createdAt: DateTime.utc(2026),
    );
    final resolved = resolveConflictAction(action, ConflictChoice.useServer);
    expect(resolved.status, SyncStatus.synced);
    expect(resolved.lastErrorCode, 'sync_server_version_kept');
  });

  testWidgets('G1 gestor recupera rascunho e explica nas duas telas', (
    t,
  ) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    final action = (await fila()).single.copyWith(status: SyncStatus.conflict);
    await queue.update(resolveConflictAction(action, ConflictChoice.useServer));
    drafts = InMemoryTowIntakeDraftStore();
    await abrir(t, inicio: _conclusao);
    expect(find.byKey(const Key('tow-intake-sent')), findsNothing);
    expect(find.text('ABC1D23'), findsWidgets);
    expect(find.textContaining('Versão do gestor'), findsWidgets);
    await abrir(t);
    expect(find.text('Pré-entrada enviada'), findsNothing);
    expect(find.textContaining('Versão do gestor'), findsOneWidget);
  });

  for (final status in [SyncStatus.failed, SyncStatus.conflict]) {
    testWidgets('N3 $status não é aceite', (t) async {
      final repo = await abrir(t, inicio: _conclusao);
      await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
      await queue.update((await fila()).single.copyWith(status: status));
      drafts = InMemoryTowIntakeDraftStore();
      await abrir(t, inicio: _conclusao);
      expect(find.byKey(const Key('tow-intake-sent')), findsNothing);
      expect(find.textContaining('não foi enviada'), findsWidgets);
      expect(find.text('ABC1D23'), findsWidgets);
      await abrir(t);
      expect(find.text('Pré-entrada enviada'), findsNothing);
      expect(find.textContaining('não foi enviada'), findsOneWidget);
    });
  }

  testWidgets('N3 ação mais nova na fila prevalece sobre falha antiga', (
    t,
  ) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    final action = (await fila()).single;
    await queue.update(
      action.copyWith(
        status: SyncStatus.failed,
        createdAt: DateTime.utc(2026, 1),
      ),
    );
    await queue.enqueue(
      action.copyWith(clientActionId: 'nova', createdAt: DateTime.utc(2026, 2)),
    );
    await abrir(t, inicio: _conclusao);
    expect(find.textContaining('Pré-entrada a enviar'), findsOneWidget);
    expect(find.textContaining('não foi enviada'), findsNothing);
  });

  testWidgets('N1 recusa de repetição não apaga aceite anterior', (t) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    final action = (await fila()).single;
    await queue.update(
      action.copyWith(
        status: SyncStatus.synced,
        createdAt: DateTime.utc(2026, 1),
      ),
    );
    await queue.enqueue(
      action.copyWith(
        clientActionId: 'repeticao',
        status: SyncStatus.failed,
        createdAt: DateTime.utc(2026, 2),
      ),
    );
    await abrir(t, inicio: _conclusao);
    expect(find.byKey(const Key('tow-intake-sent')), findsOneWidget);
    expect(find.textContaining('não foi enviada'), findsNothing);
    expect(
      find.text('O pátio ainda precisa conferir e receber o veículo.'),
      findsOneWidget,
    );
    expect(find.text('Receber veículo'), findsNothing);
  });

  testWidgets('N2 outra OS e outra pessoa não aparecem', (t) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    final action = (await fila()).single;
    await queue.update(action.copyWith(userId: 'outra-pessoa'));
    await queue.enqueue(
      action.copyWith(
        clientActionId: 'outra-os',
        payload: {...action.payload, 'local_id': 'outra-os'},
      ),
    );
    await abrir(t, inicio: _conclusao);
    expect(find.byKey(const Key('tow-intake-sent')), findsNothing);
    expect(find.textContaining('Pré-entrada a enviar'), findsNothing);
    await abrir(t);
    expect(find.textContaining('Pré-entrada a enviar'), findsNothing);
  });

  testWidgets('N1 toque duplo enfileira uma ação', (t) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.saveTowIntakeDraft(_wo, _rascunho);
    await abrir(t, inicio: _conclusao);
    await t.tap(find.byKey(const Key('tow-intake-submit')));
    await t.tap(find.byKey(const Key('tow-intake-submit')));
    await t.pumpAndSettle();
    expect(
      (await fila()).where((a) => a.type == WorkOrderSyncActionTypes.towIntake),
      hasLength(1),
    );
  });

  testWidgets('N3 reinício lê arquivo da fila e recupera payload', (t) async {
    late List<SyncAction> reloaded;
    await t.runAsync(() async {
      final dir = await Directory.systemTemp.createTemp('tow-intake-test-');
      final file = File('${dir.path}/fila.json');
      stderr.writeln('CRIADO: pasta ${dir.path}');
      stderr.writeln('CRIADO: arquivo ${file.path}');
      final q1 = PersistentSyncQueueRepository(
        JsonFileSyncActionStore.file(file),
      );
      final r1 = _woRepo(
        _session,
        _towOrder(),
        q1,
        InMemoryTowIntakeDraftStore(),
      );
      await r1.load();
      await r1.completeTowWorkOrderWithIntake(_wo, _rascunho);
      final action = (await q1.actionsForTenant(
        _tenant,
      )).single.copyWith(status: SyncStatus.conflict);
      await q1.update(resolveConflictAction(action, ConflictChoice.useServer));
      final afterRestart = PersistentSyncQueueRepository(
        JsonFileSyncActionStore.file(file),
      );
      reloaded = await afterRestart.actionsForTenant(_tenant);
      expect(
        await readTowSend(afterRestart, _towOrder(), _session.user.userId),
        TowSend.gestor,
      );
    });
    // O retrato lido do arquivo alimenta a tela; a E/S real foi concluída fora
    // do relógio falso do teste de widget.
    final q2 = PersistentSyncQueueRepository(InMemorySyncActionStore(reloaded));
    final r2 = _woRepo(
      _session,
      _towOrder(),
      q2,
      InMemoryTowIntakeDraftStore(),
    );
    final cl = _checklists(
      await _storeWith([_collectionDone()]),
      _FakeRemoteApi(),
    );
    t.view.physicalSize = const Size(800, 4000);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(
      _app(_session, r2, cl, q2, inicio: _conclusao, semRede: false),
    );
    await t.pumpAndSettle();
    expect(find.byKey(const Key('tow-intake-sent')), findsNothing);
    expect(find.text('ABC1D23'), findsWidgets);
    expect(find.textContaining('Versão do gestor'), findsWidgets);
  });

  testWidgets('N3 avarias vêm da coleta confirmada e não da local', (t) async {
    await abrir(
      t,
      runs: [
        _local(
          'local-coleta',
          MobileChecklistRunKind.collection,
          status: MobileChecklistRunStatus.completed,
        ),
        _local(
          'servidor-coleta',
          MobileChecklistRunKind.collection,
          serverId: 'servidor',
          status: MobileChecklistRunStatus.completed,
        ),
        _local('entrega', MobileChecklistRunKind.delivery, serverId: 'entrega'),
      ],
      markers: const [
        MobileChecklistMarker(
          localId: 'a',
          runId: 'local-coleta',
          type: 'damage',
          syncStatus: SyncStatus.synced,
        ),
        MobileChecklistMarker(
          localId: 'b',
          runId: 'servidor-coleta',
          type: 'damage',
          syncStatus: SyncStatus.synced,
        ),
        MobileChecklistMarker(
          localId: 'c',
          runId: 'servidor-coleta',
          type: 'damage',
          syncStatus: SyncStatus.synced,
        ),
      ],
    );
    expect(find.text('2 avarias marcadas na coleta'), findsOneWidget);
    expect(find.text('1 avaria marcada na coleta'), findsNothing);
  });

  bool travados(WidgetTester t, bool esperado) {
    final campos = t
        .widgetList<EditableText>(
          find.descendant(of: _formulario, matching: find.byType(EditableText)),
        )
        .toList();
    expect(campos, hasLength(13));
    expect(campos.map((c) => c.readOnly).toSet(), {esperado});
    return true;
  }

  testWidgets('envio na fila trava os campos; descarte devolve a edição', (
    t,
  ) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    await abrir(t, inicio: _conclusao);
    travados(t, true);
    expect(find.textContaining('aguarde para editar'), findsOneWidget);
    final action = (await fila()).single.copyWith(
      status: SyncStatus.failed,
      retryCount: kSyncMaxRetry,
    );
    await queue.update(resolveStalledAction(action, StalledChoice.discard));
    await t.pumpAndSettle();
    travados(t, false);
    expect(find.text('ABC1D23'), findsWidgets);
    expect(find.textContaining('aguarde para editar'), findsNothing);
  });

  for (final caso in [
    (
      nome: 'falha de rede com reenvio',
      codigo: 'NETWORK_ERROR',
      n: 1,
      fila: true,
    ),
    (
      nome: 'resposta ausente com reenvio',
      codigo: 'MISSING_RESULT',
      n: 1,
      fila: true,
    ),
    (
      nome: 'falha de rede esgotada',
      codigo: 'NETWORK_ERROR',
      n: 5,
      fila: false,
    ),
    (nome: 'recusa do servidor', codigo: 'SERVER_FAILED', n: 1, fila: false),
  ]) {
    testWidgets('edição e botão: ${caso.nome}', (t) async {
      final repo = await abrir(t, inicio: _conclusao);
      await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
      await queue.update(
        (await fila()).single.copyWith(
          status: SyncStatus.failed,
          retryCount: caso.n,
          lastErrorCode: caso.codigo,
        ),
      );
      await abrir(t, inicio: _conclusao);
      travados(t, caso.fila);
      final botao = t.widget<FilledButton>(
        find.byKey(const Key('tow-intake-submit')),
      );
      expect(botao.onPressed == null, caso.fila);
    });
  }

  testWidgets('N1 ação antiga na fila segura o botão apesar de recusa nova', (
    t,
  ) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    final action = (await fila()).single;
    await queue.update(action.copyWith(createdAt: DateTime.utc(2026, 1)));
    await queue.enqueue(
      action.copyWith(
        clientActionId: 'nova',
        status: SyncStatus.conflict,
        createdAt: DateTime.utc(2026, 2),
      ),
    );
    await abrir(t, inicio: _conclusao);
    travados(t, true);
  });

  testWidgets('T5-1 — com a liberação, "Concluir OS" vai à pré-entrada', (
    t,
  ) async {
    await abrir(t);

    expect(find.text('Conferir'), findsNothing);
    expect(find.text('Vistoria de coleta · concluída'), findsOneWidget);
    await t.tap(find.text('Concluir OS').last);
    await t.pumpAndSettle();

    expect(_formulario, findsOneWidget);
    expect(await fila(), isEmpty, reason: 'nada antes do formulário');
  });

  testWidgets('T5-2 — sem a liberação, pergunta e conclui uma vez (D-34)', (
    t,
  ) async {
    await abrir(t, comLiberacao: false);

    await t.tap(find.text('Concluir OS').last);
    await t.pumpAndSettle();
    expect(await fila(), isEmpty, reason: 'um toque não conclui');
    expect(find.text('Concluir a OS-2891?'), findsOneWidget);
    expect(find.text('Placa ABC-1D**'), findsOneWidget);

    await t.tap(find.text('Voltar'));
    await t.pumpAndSettle();
    expect(await fila(), isEmpty);
    expect(find.text('Concluir a OS-2891?'), findsNothing);

    await t.tap(find.text('Concluir OS').last);
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('confirmar-conclusao')));
    await t.tap(
      find.byKey(const Key('confirmar-conclusao')),
      warnIfMissed: false,
    );
    await t.pumpAndSettle();

    expect((await fila()).map((a) => a.type), [
      WorkOrderSyncActionTypes.statusUpdate,
    ]);
    expect(find.text('Detalhe'), findsOneWidget);
    expect(_formulario, findsNothing);
  });

  testWidgets('T5-3 — entrega pendente: botão desligado e nada na fila', (
    t,
  ) async {
    await abrir(
      t,
      runs: [
        _collectionDone(),
        _local('clrun-e_1', MobileChecklistRunKind.delivery, serverId: 'srv-e'),
      ],
    );

    expect(find.text('Concluir OS'), findsNothing);
    expect(find.text('Cheguei no pátio'), findsOneWidget);
    await t.pumpAndSettle();
    expect(await fila(), isEmpty);
    expect(_formulario, findsNothing);
  });

  testWidgets('T5-4 — o rascunho sobrevive a sair, voltar e enfileirar', (
    t,
  ) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.saveTowIntakeDraft(_wo, _rascunho);
    await abrir(t, inicio: _conclusao);
    expect(find.text('ABC1D23'), findsWidgets, reason: 'voltou preenchido');

    // envio pelo botão da tela (é ele que não pode apagar o rascunho)
    await t.tap(find.byKey(const Key('tow-intake-submit')));
    await t.pumpAndSettle();
    expect((await fila()).map((a) => a.type), [
      WorkOrderSyncActionTypes.towIntake,
    ]);
    await abrir(t, inicio: _conclusao);

    expect(
      (await repo.loadTowIntakeDraft(_wo))?.vehicle.plate,
      'ABC1D23',
      reason: 'rascunho mantido',
    );
    expect(find.text('ABC1D23'), findsWidgets, reason: 'rascunho mantido');
    expect(find.byKey(const Key('tow-intake-enqueued')), findsOneWidget);
  });

  testWidgets('T5-5 — sem rede diz "na fila" e nunca "enviada"', (t) async {
    final repo = await abrir(t, inicio: _conclusao);
    await repo.completeTowWorkOrderWithIntake(_wo, _rascunho);
    await abrir(t, inicio: _conclusao, semRede: true);

    expect(find.textContaining('Pré-entrada a enviar'), findsOneWidget);
    // "Ela será enviada" é a promessa da fila; o que não pode é dizer que já foi.
    expect(find.byKey(const Key('tow-intake-sent')), findsNothing);
    expect(find.textContaining('já chegou'), findsNothing);

    // Na tela de atendimento, o mesmo estado.
    await abrir(t, semRede: true);
    expect(find.textContaining('Pré-entrada a enviar'), findsOneWidget);
    expect(find.text('Pré-entrada enviada'), findsNothing);

    // Aceita pelo servidor (a ação fica "synced"), a tela diz enviada.
    final acao = (await fila()).single;
    await queue.update(acao.copyWith(status: SyncStatus.synced));
    await abrir(t, inicio: _conclusao);
    expect(find.byKey(const Key('tow-intake-sent')), findsOneWidget);
    expect(_formulario, findsNothing);
    await abrir(t);
    expect(find.text('Pré-entrada enviada'), findsOneWidget);
  });

  for (final escala in const [1.0, 1.3, 2.0]) {
    testWidgets('selo abaixo do texto nos cartões, letra a $escala', (t) async {
      t.platformDispatcher.textScaleFactorTestValue = escala;
      addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
      await abrir(
        t,
        semRede: true,
        tela: const Size(390, 4000),
        tema: ErpMobileTheme.light(),
      );

      expect(find.textContaining('${_towOrder().code} · '), findsOneWidget);
      expect(find.text('Vistoria de coleta · concluída'), findsOneWidget);
      expect(find.byKey(const ValueKey('conferir-linhas')), findsNothing);
      expect(find.text('Concluir OS'), findsOneWidget);
      final coleta = find.descendant(
        of: find.byKey(const ValueKey('bsan314-fase-coleta')),
        matching: find.byType(ListTile),
      );
      expect(t.widget<ListTile>(coleta).onTap, isNotNull);
      final entrega = find.byKey(const ValueKey('bsan314-fase-entrega'));
      final selo = t.getRect(
        find.descendant(
          of: entrega,
          matching: find.byType(OperationalStatusChip),
        ),
      );
      final textos = find.descendant(of: entrega, matching: find.byType(Text));
      expect(selo.top, greaterThanOrEqualTo(t.getRect(textos.first).bottom));
      expect(
        t.renderObject<RenderParagraph>(textos.first).constraints.maxWidth,
        greaterThan(220),
      );
      expect(t.takeException(), isNull);
    });
  }

  testWidgets('os botões de mudança de status têm contraste de 4,5 nos três '
      'temas', (t) async {
    for (final tema in [
      ErpMobileTheme.light(),
      ErpMobileTheme.dark(),
      ErpMobileTheme.highContrast(),
    ]) {
      await abrir(t, tema: tema);
      final rotulo = find.text('Pausar atendimento');
      final botao = find
          .ancestor(of: rotulo, matching: find.byType(Material))
          .first;
      final fundo = Color.alphaBlend(
        t.widget<Material>(botao).color!,
        Theme.of(t.element(rotulo)).scaffoldBackgroundColor,
      );
      final letra = DefaultTextStyle.of(t.element(rotulo)).style.color!;
      expect(
        _contraste(letra, fundo),
        greaterThanOrEqualTo(4.5),
        reason: '$letra sobre $fundo',
      );
      await t.pumpWidget(const SizedBox.shrink());
    }
  });
}
