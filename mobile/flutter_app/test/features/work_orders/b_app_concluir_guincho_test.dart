import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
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

// B-APP-GUINCHO-ENXUTO F5 — "Conferir" e concluir: com a liberação da
// pré-entrada o guincheiro vai à conclusão; sem ela, conclui como hoje (pergunta
// ao dono em aberto). A tela diz "na fila" enquanto a ação não subiu.

const _tenant = 'tenant-bsan314';
const _wo = 'wo-bsan314';
const _cl = 'cl-bsan314';
const _clOutro = 'cl-bsan314-entrega';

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
    );

class _FakeRemoteApi implements ChecklistRemoteApi {
  _FakeRemoteApi({this.runs = const [], this.offline = false});

  final List<RemoteChecklistRun> runs;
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

RemoteChecklistRun _remote(
  String id,
  MobileChecklistRunKind kind, {
  String status = 'in_progress',
  String checklistId = _cl,
}) => RemoteChecklistRun(
  id: id,
  checklistId: checklistId,
  status: status,
  kind: kind,
);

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
  executedByUserId: 'u-bsan314',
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

FilledButton _botaoConcluir(WidgetTester t) => t.widget<FilledButton>(
  find.ancestor(
    of: find.text('Concluir OS').last,
    matching: find.byWidgetPredicate((w) => w is FilledButton),
  ),
);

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
    final cl = _checklists(
      await _storeWith(runs ?? [_collectionDone()]),
      _FakeRemoteApi(),
    );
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

  testWidgets('T5-1 — com a liberação, "Concluir OS" vai à pré-entrada', (
    t,
  ) async {
    await abrir(t);

    expect(find.text('Conferir'), findsOneWidget);
    expect(find.text('Vistoria de coleta: concluída'), findsOneWidget);
    await t.tap(find.text('Concluir OS').last);
    await t.pumpAndSettle();

    expect(_formulario, findsOneWidget);
    expect(await fila(), isEmpty, reason: 'nada antes do formulário');
  });

  testWidgets('T5-2 — sem a liberação, conclui como hoje', (t) async {
    await abrir(t, comLiberacao: false);

    await t.tap(find.text('Concluir OS').last);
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

    expect(find.text('Vistoria de entrega: pendente'), findsOneWidget);
    expect(_botaoConcluir(t).onPressed, isNull);
    await t.tap(find.text('Concluir OS').last, warnIfMissed: false);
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

    expect(find.textContaining('Pré-entrada na fila'), findsOneWidget);
    // "Ela será enviada" é a promessa da fila; o que não pode é dizer que já foi.
    expect(find.text('Pré-entrada enviada'), findsNothing);
    expect(find.textContaining('já chegou'), findsNothing);

    // Na tela de atendimento, o mesmo estado.
    await abrir(t, semRede: true);
    expect(find.textContaining('Pré-entrada na fila'), findsOneWidget);
    expect(find.text('Pré-entrada enviada'), findsNothing);

    // Aceita pelo servidor (a ação fica "synced"), a tela diz enviada.
    final acao = (await fila()).single;
    await queue.update(acao.copyWith(status: SyncStatus.synced));
    await abrir(t, inicio: _conclusao);
    expect(find.text('Pré-entrada enviada'), findsOneWidget);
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

      final titulo = find.textContaining('${_towOrder().code} · ');
      final cartoes = <Finder>[
        find.ancestor(of: titulo, matching: find.byType(Card)).first,
        find.byKey(const ValueKey('bsan314-fase-coleta')),
        find.byKey(const ValueKey('bsan314-fase-entrega')),
      ];
      for (final cartao in cartoes) {
        final bloco = find.descendant(
          of: cartao,
          matching: find.byType(ListTile),
        );
        final selo = t.getRect(
          find.descendant(
            of: cartao,
            matching: find.byType(OperationalStatusChip),
          ),
        );
        final textos = find.descendant(of: bloco, matching: find.byType(Text));
        final primeiro = t.getRect(textos.first);
        expect(
          selo.top,
          greaterThanOrEqualTo(primeiro.bottom),
          reason: 'o selo fica abaixo do texto',
        );
        // Sem o selo ao lado, o texto tem a largura do cartão.
        expect(
          t.renderObject<RenderParagraph>(textos.first).constraints.maxWidth,
          greaterThan(220),
        );
      }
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
      final rotulo = find.text(WorkOrderStatus.paused.label);
      final botao = find
          .ancestor(of: rotulo, matching: find.byType(Material))
          .first;
      final fundo = t.widget<Material>(botao).color!;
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
