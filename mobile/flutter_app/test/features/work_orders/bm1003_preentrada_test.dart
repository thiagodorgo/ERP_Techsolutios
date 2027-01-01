import 'dart:async';
import 'dart:io';
// B-LEG-M10-03b (R5) — bateria Flutter da pré-entrada do guincheiro.
//
// T-R5-01, T-R5-04..T-R5-10 (T-R5-02/03 são testes de servidor em tests/*.ts).
// Cada teste carrega o nome EXATO do plano (T-R5-nn). As mutações de controle
// M-R5-01..10 (backend) e as de Flutter apontam para as âncoras que estes
// testes protegem: gate `MobileGates.towIntake`, payload allowlist do
// `WorkOrderSyncCodec`, escopo do rascunho, política de retenção/limpeza do
// replay e o layout único sem `AppAppearance`.
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/permissions/mobile_gates.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/campo/ui/atendimento_concluido_tela.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/tow_intake_draft.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/tow_intake_form.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_conclusion_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../../support/mobile_access_test_support.dart';
import '../../capturas/captura_helper.dart'
    show capturaKey, capturar, fixarTela, temaDe, loadRoboto, loadMaterialIcons;

const _tenant = 'tenant-m1003';
const _localId = 'wo-tow';
const _serverId = 'server-wo-tow';

const _baseKeys = <String>{
  'work_orders:read',
  'work_orders:status',
  'work_orders:update',
};
const _towAccessKey = 'mobile:tow:access';
const _towIntakeKey = 'mobile:tow:intake';

Set<String> _fullPerms() => {..._baseKeys, _towAccessKey, _towIntakeKey};
Set<String> _noIntakePerms() => {..._baseKeys, _towAccessKey};
Set<String> _noAccessPerms() => {..._baseKeys, _towIntakeKey};

BootstrapSession _session({
  String tenantId = _tenant,
  String userId = 'employee-1',
  required Set<String> permissions,
}) => BootstrapSession(
  activeTenant: TenantContext(
    tenantId: tenantId,
    displayName: 'Tenant $tenantId',
  ),
  enabledModules: const [
    EnabledModule(
      id: 'work_orders',
      title: 'Ordens de Serviço',
      route: '/work-orders',
    ),
  ],
  permissions: PermissionSet(permissions),
  user: AuthenticatedUser(
    userId: userId,
    email: 'tecnico@tenant.demo',
    tenantRole: 'tow_operator',
    tenantRoles: const ['tow_operator'],
    scope: 'tenant',
  ),
);

WorkOrder _wo({
  String tenantId = _tenant,
  String localId = _localId,
  String? serverId = _serverId,
}) => WorkOrder(
  localId: localId,
  tenantId: tenantId,
  code: 'OS-$localId',
  title: 'Guincho ordem',
  customerName: 'Cliente Guincho',
  serviceAddress: 'Rua A',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 1),
  serverId: serverId,
  serviceType: WorkOrderServiceType.tow,
);

TowIntakeDraft _validDraft() => const TowIntakeDraft(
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

TowIntakeScope _scope({
  String tenantId = _tenant,
  String userId = 'employee-1',
  String workOrderLocalId = _localId,
}) => TowIntakeScope(
  tenantId: tenantId,
  userId: userId,
  workOrderLocalId: workOrderLocalId,
);

WorkOrderRepository _repo({
  required BootstrapSession session,
  SyncQueueRepository? queue,
  TowIntakeDraftStore? draftStore,
  List<WorkOrder>? seed,
  WorkOrderLocalStore? localStore,
}) => WorkOrderRepository(
  session: session,
  syncQueue: queue ?? InMemorySyncQueueRepository(),
  actionFactory: SyncActionFactory(),
  localStore: localStore ?? InMemoryWorkOrderLocalStore(),
  seedWorkOrders: seed ?? [_wo()],
  towIntakeDraftStore: draftStore,
);

Widget _wrap(
  WorkOrderRepository repo,
  BootstrapSession session, {
  SyncQueueRepository? queue,
  ThemeData? theme,
  double scale = 1,
}) {
  final prestRepo = PrestadorRepository(
    session: session,
    syncQueue: InMemorySyncQueueRepository(),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryPrestadorLocalStore(),
  );
  final router = GoRouter(
    initialLocation: '/work-orders/$_localId/conclusion',
    routes: [
      GoRoute(
        path: '/work-orders/:id',
        builder: (_, s) =>
            WorkOrderDetailScreen(workOrderId: s.pathParameters['id']!),
      ),
      GoRoute(
        path: '/work-orders/:id/execute',
        builder: (_, _) => const Scaffold(body: Text('Atendimento de volta')),
      ),
      GoRoute(
        path: '/work-orders/:id/conclusion',
        builder: (_, s) =>
            WorkOrderConclusionScreen(workOrderId: s.pathParameters['id']!),
      ),
    ],
  );
  return ProviderScope(
    overrides: [
      towMobileScreenOverride,
      bootstrapSessionProvider.overrideWith((_) async => session),
      workOrderRepositoryProvider.overrideWithValue(repo),
      if (queue != null) syncQueueRepositoryProvider.overrideWithValue(queue),
      prestadorRepositoryProvider.overrideWithValue(prestRepo),
    ],
    child: MaterialApp.router(
      routerConfig: router,
      theme: theme,
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: TextScaler.linear(scale)),
        child: child!,
      ),
    ),
  );
}

Widget _wrapForm({
  required ThemeData theme,
  TowIntakeDraft draft = const TowIntakeDraft.empty(),
}) => MaterialApp(
  theme: theme,
  home: Scaffold(
    body: TowIntakeForm(
      workOrderCode: 'OS-M1003',
      draft: draft,
      onChanged: (_) {},
      onSubmit: () {},
      offline: false,
      pendingSync: false,
      busy: false,
    ),
  ),
);

class _SlowDraftStore extends InMemoryTowIntakeDraftStore {
  final gate = Completer<void>();
  @override
  Future<void> save(TowIntakeScope scope, TowIntakeDraft draft) async {
    await gate.future;
    await super.save(scope, draft);
  }
}

class _FailingDraftStore extends InMemoryTowIntakeDraftStore {
  @override
  Future<void> save(TowIntakeScope scope, TowIntakeDraft draft) async {
    throw StateError('falha interna da plataforma');
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  _judgeDraftReadFailure();

  test(
    'reabertura recupera rascunho parcial e só o aceite limpa seu escopo',
    () async {
      FlutterSecureStorage.setMockInitialValues({});
      const storage = FlutterSecureStorage();
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final queue = InMemorySyncQueueRepository();
      final results = <SyncActionResult>[];
      final api = MockWorkOrderSyncBatchApi(results: results);

      ProviderContainer open({
        String tenantId = _tenant,
        String userId = 'employee-1',
      }) {
        final container = ProviderContainer(
          overrides: [
            appDatabaseProvider.overrideWithValue(db),
            towMobileScreenOverride,
            bootstrapSessionProvider.overrideWith(
              (_) async => _session(
                tenantId: tenantId,
                userId: userId,
                permissions: _fullPerms(),
              ),
            ),
            syncQueueRepositoryProvider.overrideWithValue(queue),
            replaySyncQueueRepositoryProvider.overrideWithValue(queue),
            workOrderSyncBatchApiProvider.overrideWithValue(api),
            workOrderLocalStoreProvider.overrideWithValue(
              InMemoryWorkOrderLocalStore([_wo(tenantId: tenantId)]),
            ),
          ],
        );
        return container;
      }

      final partial = const TowIntakeDraft.empty().copyWith(
        vehicle: const TowIntakeVehicle(
          plate: 'ABC1',
          brand: '',
          model: '',
          color: '',
          chassis: 'CHASSI',
        ),
        driver: const TowIntakePerson(name: '', document: '123', phone: '555'),
        owner: const TowIntakePerson(name: '', phone: '777'),
        call: const TowIntakeCall(
          notes: 'Em andamento',
          latitude: -23,
          longitude: -46.5,
        ),
      );
      final expected = partial.toEnqueuePayload(_serverId);
      final first = open();
      try {
        await first.read(bootstrapSessionProvider.future);
        final repository = first.read(workOrderRepositoryProvider);
        await repository.saveTowIntakeDraft(_localId, partial);
        await repository.saveTowIntakeDraft('outra-os', partial);
        expect(await queue.actionsForTenant(_tenant), isEmpty);
      } finally {
        first.dispose();
      }

      final reopened = open();
      addTearDown(reopened.dispose);
      await reopened.read(bootstrapSessionProvider.future);
      final repository = reopened.read(workOrderRepositoryProvider);
      final recovered = await repository.loadTowIntakeDraft(_localId);
      expect(recovered?.toEnqueuePayload(_serverId), expected);
      expect(recovered!.isValid, isFalse);
      expect(
        await storage.readAll(),
        hasLength(2),
        reason: 'o rascunho deve sobreviver ao processo',
      );

      final otherScopes = [
        open(userId: 'employee-2'),
        open(tenantId: 'outra-organizacao'),
      ];
      for (final scope in otherScopes) {
        addTearDown(scope.dispose);
        await scope.read(bootstrapSessionProvider.future);
        final other = scope.read(workOrderRepositoryProvider);
        expect(await other.loadTowIntakeDraft(_localId), isNull);
        await other.saveTowIntakeDraft(_localId, partial);
      }

      await repository.load();
      final pending = await repository.completeTowWorkOrderWithIntake(
        _localId,
        _validDraft(),
      );
      final actionId = pending.action.clientActionId;
      final replay = reopened.read(workOrderSyncReplayServiceProvider);

      results.add(
        SyncActionResult(
          clientActionId: actionId,
          status: 'failed',
          errorCode: '403',
        ),
      );
      expect(
        (await replay.replayTenant(_tenant)).failed.single.lastErrorCode,
        '403',
      );
      expect(
        (await repository.loadTowIntakeDraft(
          _localId,
        ))?.toEnqueuePayload(_serverId),
        _validDraft().toEnqueuePayload(_serverId),
      );

      results
        ..clear()
        ..add(
          const SyncActionResult(
            clientActionId: 'outra-acao',
            status: 'processed',
          ),
        );
      expect(
        (await replay.replayTenant(_tenant)).failed.single.lastErrorCode,
        'MISSING_RESULT',
      );
      expect(await repository.loadTowIntakeDraft(_localId), isNotNull);

      results
        ..clear()
        ..add(
          SyncActionResult(
            clientActionId: actionId,
            status: 'processed',
            resultRef: 'server-ref-1',
          ),
        );
      expect(
        (await replay.replayTenant(_tenant)).synced.single.clientActionId,
        actionId,
      );
      expect(await repository.loadTowIntakeDraft(_localId), isNull);
      expect(
        (await repository.loadTowIntakeDraft(
          'outra-os',
        ))?.toEnqueuePayload(_serverId),
        expected,
      );
      for (final scope in otherScopes) {
        final other = scope.read(workOrderRepositoryProvider);
        expect(
          (await other.loadTowIntakeDraft(
            _localId,
          ))?.toEnqueuePayload(_serverId),
          expected,
        );
      }
    },
  );

  for (final theme in AppThemeMode.values) {
    for (final scale in [1.0, 1.5]) {
      testWidgets('captura L2 preentrada completa ${theme.name} $scale', (
        t,
      ) async {
        await t.runAsync(loadRoboto);
        await t.runAsync(loadMaterialIcons);
        fixarTela(t, const Size(390, 812));
        final session = _session(permissions: _fullPerms());
        final queue = InMemorySyncQueueRepository();
        final repo = _repo(
          session: session,
          queue: queue,
          localStore: InMemoryWorkOrderLocalStore([_wo()]),
          draftStore: InMemoryTowIntakeDraftStore(),
        );
        await t.pumpWidget(
          RepaintBoundary(
            key: capturaKey,
            child: _wrap(
              repo,
              session,
              queue: queue,
              theme: temaDe(theme),
              scale: scale,
            ),
          ),
        );
        await t.pumpAndSettle();
        expect(t.takeException(), isNull);
        expect(
          find.byType(TowIntakeForm),
          findsOneWidget,
          reason: t
              .widgetList<Text>(find.byType(Text))
              .map((widget) => widget.data ?? '')
              .join(' | '),
        );
        await capturar(
          t,
          '${Platform.environment['L2_CAPTURE_PHASE'] ?? 'depois'}-preentrada-completa-${theme.name}-$scale',
          pixelRatio: 1,
        );
      });
    }
  }

  testWidgets('L2-32 aguarda gravacao antes de sair', (t) async {
    final session = _session(permissions: _fullPerms());
    final queue = InMemorySyncQueueRepository();
    final store = _SlowDraftStore();
    final repo = _repo(
      session: session,
      queue: queue,
      draftStore: store,
      localStore: InMemoryWorkOrderLocalStore([_wo()]),
    );
    await t.pumpWidget(_wrap(repo, session, queue: queue));
    await t.pumpAndSettle();
    final plate = find.byWidgetPredicate(
      (widget) =>
          widget is TextField && widget.decoration?.labelText == 'Placa *',
    );
    await t.enterText(plate, 'ABC1');
    await t.pump();
    await t.tap(find.byTooltip('Voltar'));
    await t.pumpAndSettle();
    expect(find.text('Atendimento de volta'), findsNothing);
    expect(find.text('ABC1'), findsOneWidget);
    store.gate.complete();
    await t.pumpAndSettle();
    expect(find.text('Atendimento de volta'), findsOneWidget);
    expect((await repo.loadTowIntakeDraft(_localId))?.vehicle.plate, 'ABC1');
  });

  testWidgets('L2-32 voltar pelo topo preserva o texto digitado', (t) async {
    final session = _session(permissions: _fullPerms());
    final queue = InMemorySyncQueueRepository();
    final store = InMemoryTowIntakeDraftStore();
    final repo = _repo(
      session: session,
      queue: queue,
      draftStore: store,
      localStore: InMemoryWorkOrderLocalStore([_wo()]),
    );
    await t.pumpWidget(_wrap(repo, session, queue: queue));
    await t.pumpAndSettle();
    final plate = find.byWidgetPredicate(
      (widget) =>
          widget is TextField && widget.decoration?.labelText == 'Placa *',
    );
    await t.enterText(plate, 'ABC1');
    await t.pump();
    await t.tap(find.byTooltip('Voltar'));
    await t.pumpAndSettle();
    expect(find.text('Atendimento de volta'), findsOneWidget);
    expect((await repo.loadTowIntakeDraft(_localId))?.vehicle.plate, 'ABC1');
  });

  testWidgets('falha no autosave aparece sem apagar o campo editado', (
    t,
  ) async {
    final session = _session(permissions: _fullPerms());
    final queue = InMemorySyncQueueRepository();
    final repo = WorkOrderRepository(
      session: session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: InMemoryWorkOrderLocalStore([_wo()]),
      towIntakeDraftStore: _FailingDraftStore(),
    );
    await t.pumpWidget(_wrap(repo, session, queue: queue));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('tow-intake-single-layout')), findsOneWidget);
    final plate = find.byWidgetPredicate(
      (widget) =>
          widget is TextField && widget.decoration?.labelText == 'Placa *',
    );
    expect(plate, findsOneWidget);
    await t.enterText(plate, 'ABC1');
    await t.pumpAndSettle();

    expect(find.byKey(const Key('tow-intake-error')), findsOneWidget);
    expect(find.text('ABC1'), findsOneWidget);
    expect(find.textContaining('falha interna'), findsNothing);
    expect(await queue.actionsForTenant(_tenant), isEmpty);
    await t.tap(find.byTooltip('Voltar'));
    await t.pumpAndSettle();
    expect(
      find.text('Rascunho não salvo · sair e descartar as alterações?'),
      findsOneWidget,
    );
    await t.tap(find.text('Ficar'));
    await t.pumpAndSettle();
    expect(find.text('ABC1'), findsOneWidget);
  });

  testWidgets('gesto de preentrada fica oculto sem as duas permissoes', (
    t,
  ) async {
    // Sem as DUAS chaves, o gate nega (uma chave só não abre).
    final noIntake = _session(permissions: _noIntakePerms());
    final noAccess = _session(permissions: _noAccessPerms());
    final full = _session(permissions: _fullPerms());
    expect(MobileGates.towIntake.permite(noIntake), isFalse);
    expect(MobileGates.towIntake.permite(noAccess), isFalse);
    expect(MobileGates.towIntake.permite(full), isTrue);

    // GUI: só a chave de acesso (sem `mobile:tow:intake`) mantém a pré-entrada
    // oculta — a OS de guincho segue a conclusão comum, sem o formulário único.
    final repo = _repo(
      session: noIntake,
      draftStore: InMemoryTowIntakeDraftStore(),
    );
    await t.pumpWidget(_wrap(repo, noIntake));
    await t.pumpAndSettle();
    expect(
      find.byKey(const ValueKey('tow-intake-single-layout')),
      findsNothing,
    );
  });

  test(
    'offline enfileira tow intake v1 allowlisted sem tenant dinheiro ou storage',
    () async {
      final store = InMemoryTowIntakeDraftStore();
      final queue = InMemorySyncQueueRepository();
      final repo = _repo(
        session: _session(permissions: _fullPerms()),
        queue: queue,
        draftStore: store,
      );

      await repo.completeTowWorkOrderWithIntake(_localId, _validDraft());

      final actions = await queue.actionsForTenant(_tenant);
      expect(actions, hasLength(1));
      final action = actions.single;
      expect(action.type, WorkOrderSyncActionTypes.towIntake);
      expect(action.payload['version'], TowIntakeContract.version);
      expect(action.payload['local_id'], _localId);

      final hostileSource = action.copyWith(
        payload: Map<String, Object?>.unmodifiable({
          ...action.payload,
          'tenant_id': 'tenant-hostile',
        }),
      );
      final encoded = const WorkOrderSyncCodec().encodeRequest([hostileSource]);
      final wireAction =
          (encoded['actions'] as List).single as Map<String, Object?>;
      expect(wireAction['type'], 'work_order.tow_complete_with_intake');

      final payload = wireAction['payload'] as Map<String, Object?>;
      expect(payload.keys.toSet(), {
        'version',
        'work_order_id',
        'drv_number',
        'vehicle',
        'driver',
        'owner',
      });
      expect(payload['version'], TowIntakeContract.version);
      expect(payload['work_order_id'], _serverId);
      for (final banned in const [
        'tenant_id',
        'local_id',
        'metadata',
        'money',
        'storage',
      ]) {
        expect(
          payload.containsKey(banned),
          isFalse,
          reason: 'chave $banned não pode viajar',
        );
      }

      final vehicle = payload['vehicle'] as Map<String, Object?>;
      expect(vehicle.keys.toSet(), {'plate', 'brand', 'model', 'color'});
      expect(vehicle['plate'], 'ABC1D23');
    },
  );

  test(
    'troca de organizacao usuario ou OS nao mistura draft nem reenvia fila',
    () async {
      final sharedStore = InMemoryTowIntakeDraftStore();

      final sessionA = _session(
        tenantId: 'tenant-alpha',
        permissions: _fullPerms(),
      );
      final repoA = _repo(
        session: sessionA,
        draftStore: sharedStore,
        seed: [_wo(tenantId: 'tenant-alpha')],
      );
      await repoA.saveTowIntakeDraft(_localId, _validDraft());

      // Outra organização (mesmo usuário e mesma OS local) não vê o rascunho.
      final sessionB = _session(
        tenantId: 'tenant-beta',
        permissions: _fullPerms(),
      );
      final repoB = _repo(
        session: sessionB,
        draftStore: sharedStore,
        seed: [_wo(tenantId: 'tenant-beta')],
      );
      expect(await repoB.loadTowIntakeDraft(_localId), isNull);

      // Mesma organização, outro usuário: não vê.
      final sessionC = _session(
        tenantId: 'tenant-alpha',
        userId: 'operator-2',
        permissions: _fullPerms(),
      );
      final repoC = _repo(
        session: sessionC,
        draftStore: sharedStore,
        seed: [_wo(tenantId: 'tenant-alpha')],
      );
      expect(await repoC.loadTowIntakeDraft(_localId), isNull);

      // Mesma organização + usuário, OUTRA OS: não vê.
      expect(await repoA.loadTowIntakeDraft('wo-outra'), isNull);

      // A OS certa no escopo certo vê.
      final saved = await repoA.loadTowIntakeDraft(_localId);
      expect(saved, isNotNull);
      expect(saved!.drvNumber, 'DRV-0001');

      // Filas isoladas: enfileirar em A não reenvia em B.
      final queueA = InMemorySyncQueueRepository();
      final queueB = InMemorySyncQueueRepository();
      final repoQA = _repo(
        session: sessionA,
        queue: queueA,
        draftStore: sharedStore,
        seed: [_wo(tenantId: 'tenant-alpha')],
      );
      await repoQA.completeTowWorkOrderWithIntake(_localId, _validDraft());
      expect(await queueA.pendingForTenant('tenant-alpha'), hasLength(1));
      expect(await queueB.pendingForTenant('tenant-beta'), isEmpty);
    },
  );

  test(
    'offline 403 conflito timeout e 5xx preservam fila e rascunho',
    () async {
      Future<({InMemoryTowIntakeDraftStore store, List<SyncAction> actions})>
      run({String? status, String? errorCode, bool shouldThrow = false}) async {
        final store = InMemoryTowIntakeDraftStore();
        final queue = InMemorySyncQueueRepository();
        final repo = _repo(
          session: _session(permissions: _fullPerms()),
          queue: queue,
          draftStore: store,
        );
        await repo.completeTowWorkOrderWithIntake(_localId, _validDraft());
        final action = (await queue.actionsForTenant(_tenant)).single;
        final api = MockWorkOrderSyncBatchApi(
          results: [
            SyncActionResult(
              clientActionId: action.clientActionId,
              status: status ?? 'failed',
              errorCode: errorCode,
            ),
          ],
          shouldThrow: shouldThrow,
        );
        final service = WorkOrderSyncReplayService(
          queue: queue,
          api: api,
          towIntakeDraftStore: store,
        );
        await service.replayTenant(_tenant);
        return (store: store, actions: await queue.actionsForTenant(_tenant));
      }

      // Timeout/offline (exceção genérica): fila falha, rascunho intacto.
      final offline = await run(shouldThrow: true);
      expect(offline.actions.single.status, SyncStatus.failed);
      expect(offline.actions.single.lastErrorCode, 'NETWORK_ERROR');
      expect(await offline.store.load(_scope()), isNotNull);

      // 403: recusa do servidor.
      final forbidden = await run(errorCode: '403');
      expect(forbidden.actions.single.status, SyncStatus.failed);
      expect(forbidden.actions.single.lastErrorCode, '403');
      expect(await forbidden.store.load(_scope()), isNotNull);

      // Conflito: decisão manual.
      final conflict = await run(status: 'conflict', errorCode: 'CONFLICT');
      expect(conflict.actions.single.status, SyncStatus.conflict);
      expect(await conflict.store.load(_scope()), isNotNull);

      // 5xx.
      final serverError = await run(errorCode: 'HTTP_503');
      expect(serverError.actions.single.status, SyncStatus.failed);
      expect(await serverError.store.load(_scope()), isNotNull);
    },
  );

  test(
    'accepted ou already applied compativel limpa somente o draft correto',
    () async {
      // processed para uma ação e MISSING_RESULT para a outra: só a primeira é
      // limpa; a segunda (sem resposta compatível) preserva o rascunho.
      final store = InMemoryTowIntakeDraftStore();
      final queue = InMemorySyncQueueRepository();
      final repo = _repo(
        session: _session(permissions: _fullPerms()),
        queue: queue,
        draftStore: store,
        seed: [
          _wo(),
          _wo(localId: 'wo-tow-2', serverId: 'server-wo-tow-2'),
        ],
      );
      await repo.completeTowWorkOrderWithIntake(_localId, _validDraft());
      await repo.completeTowWorkOrderWithIntake(
        'wo-tow-2',
        _validDraft().copyWith(drvNumber: 'DRV-0002'),
      );

      final actions = await queue.actionsForTenant(_tenant);
      final first = actions.firstWhere(
        (a) => a.payload['local_id'] == _localId,
      );
      final api = MockWorkOrderSyncBatchApi(
        results: [
          SyncActionResult(
            clientActionId: first.clientActionId,
            status: 'processed',
            resultRef: 'server-ref-1',
          ),
        ],
      );
      final service = WorkOrderSyncReplayService(
        queue: queue,
        api: api,
        towIntakeDraftStore: store,
      );
      await service.replayTenant(_tenant);

      expect(
        await store.load(_scope(workOrderLocalId: _localId)),
        isNull,
        reason: 'accepted limpa SOMENTE o escopo da ação aceita',
      );
      expect(
        await store.load(_scope(workOrderLocalId: 'wo-tow-2')),
        isNotNull,
        reason: 'sem resposta compatível, o rascunho alheio não é tocado',
      );

      // already applied (ignored) compatível também limpa.
      final store2 = InMemoryTowIntakeDraftStore();
      final queue2 = InMemorySyncQueueRepository();
      final repo2 = _repo(
        session: _session(permissions: _fullPerms()),
        queue: queue2,
        draftStore: store2,
      );
      await repo2.completeTowWorkOrderWithIntake(_localId, _validDraft());
      final action2 = (await queue2.actionsForTenant(_tenant)).single;
      final service2 = WorkOrderSyncReplayService(
        queue: queue2,
        api: MockWorkOrderSyncBatchApi(
          results: [
            SyncActionResult(
              clientActionId: action2.clientActionId,
              status: 'ignored',
            ),
          ],
        ),
        towIntakeDraftStore: store2,
      );
      await service2.replayTenant(_tenant);
      expect(await store2.load(_scope()), isNull);
    },
  );

  test('recibo da pré-entrada preserva revisão local posterior', () async {
    FlutterSecureStorage.setMockInitialValues({});
    const store = SecureTowIntakeDraftStore(FlutterSecureStorage());
    final queue = InMemorySyncQueueRepository();
    final repo = _repo(
      session: _session(permissions: _fullPerms()),
      queue: queue,
      draftStore: store,
    );
    final sent = _validDraft();
    await repo.completeTowWorkOrderWithIntake(_localId, sent);
    final action = (await queue.actionsForTenant(_tenant)).single;
    final revised = sent.copyWith(drvNumber: 'DRV-REVISADO');
    await repo.saveTowIntakeDraft(_localId, revised);

    final result = await WorkOrderSyncReplayService(
      queue: queue,
      api: MockWorkOrderSyncBatchApi(
        results: [
          SyncActionResult(
            clientActionId: action.clientActionId,
            status: 'processed',
            resultRef: 'server-ref-1',
          ),
        ],
      ),
      towIntakeDraftStore: store,
    ).replayTenant(_tenant);

    expect(result.synced.single.clientActionId, action.clientActionId);
    expect((await store.load(_scope()))?.drvNumber, 'DRV-REVISADO');
  });

  testWidgets('MB-4h: a conclusão abre o recibo aprovado só após o aceite', (
    tester,
  ) async {
    FlutterSecureStorage.setMockInitialValues({});
    const store = SecureTowIntakeDraftStore(FlutterSecureStorage());
    final session = _session(permissions: _fullPerms());
    final queue = InMemorySyncQueueRepository();
    final localStore = InMemoryWorkOrderLocalStore([_wo()]);
    final existing = _repo(
      session: session,
      queue: queue,
      draftStore: store,
      localStore: localStore,
    );
    await existing.load();
    await existing.completeTowWorkOrderWithIntake(_localId, _validDraft());
    final action = (await queue.actionsForTenant(_tenant)).single;

    final reopened = _repo(
      session: session,
      queue: queue,
      draftStore: store,
      localStore: localStore,
    );
    await tester.pumpWidget(_wrap(reopened, session, queue: queue));
    await tester.pumpAndSettle();
    expect(find.byType(AtendimentoConcluidoTela), findsNothing);
    expect(find.text('Concluído no aparelho'), findsOneWidget);
    expect(
      tester.widget<TowIntakeForm>(find.byType(TowIntakeForm)).pendingSync,
      isTrue,
    );
    expect(
      tester.widget<TowIntakeForm>(find.byType(TowIntakeForm)).draft.drvNumber,
      'DRV-0001',
    );

    await queue.update(
      action.copyWith(
        status: SyncStatus.failed,
        lastErrorCode: 'VALIDATION_ERROR',
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byType(AtendimentoConcluidoTela), findsNothing);
    expect(find.text('Conclusão não aceita'), findsOneWidget);
    expect(find.text('Concluído no aparelho'), findsNothing);
    expect(
      tester.widget<TowIntakeForm>(find.byType(TowIntakeForm)).pendingSync,
      isFalse,
    );
    expect(
      tester.widget<TowIntakeForm>(find.byType(TowIntakeForm)).safeError,
      contains('não foi enviada'),
    );
    expect((await store.load(_scope()))?.drvNumber, 'DRV-0001');

    await queue.update(action.copyWith(status: SyncStatus.synced));
    await tester.pumpAndSettle();
    expect(find.byType(AtendimentoConcluidoTela), findsOneWidget);
    expect(find.text('Atendimento concluído'), findsOneWidget);
    expect(find.byType(TowIntakeForm), findsNothing);
    expect(find.text('Finalizado em'), findsNothing);
    final kept = (await queue.actionsForTenant(_tenant)).single;
    expect(kept.clientActionId, action.clientActionId);
    expect(kept.type, action.type);
    expect(kept.payload, action.payload);

    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(find.byType(WorkOrderDetailScreen), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    final denied = _session(permissions: _noIntakePerms());
    await tester.pumpWidget(
      _wrap(
        _repo(
          session: denied,
          queue: queue,
          draftStore: store,
          localStore: localStore,
        ),
        denied,
        queue: queue,
      ),
    );
    await tester.pumpAndSettle();
    expect(find.byType(AtendimentoConcluidoTela), findsNothing);
    expect(find.byType(TowIntakeForm), findsNothing);
  });

  testWidgets('MB-4h: o recibo de produção cabe nos três temas e escalas', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(390, 812));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final session = _session(permissions: _fullPerms());
    final queue = InMemorySyncQueueRepository();
    final repo = _repo(
      session: session,
      queue: queue,
      localStore: InMemoryWorkOrderLocalStore([_wo()]),
    );
    await repo.load();
    await repo.completeTowWorkOrderWithIntake(_localId, _validDraft());
    final action = (await queue.actionsForTenant(_tenant)).single;
    await queue.update(action.copyWith(status: SyncStatus.synced));

    for (final theme in [
      ErpMobileTheme.light(),
      ErpMobileTheme.dark(),
      ErpMobileTheme.highContrast(),
    ]) {
      for (final scale in [1.0, 1.3, 2.0]) {
        await tester.pumpWidget(const SizedBox.shrink());
        await tester.pumpWidget(
          _wrap(repo, session, queue: queue, theme: theme, scale: scale),
        );
        await tester.pumpAndSettle();
        final receipt = find.byType(AtendimentoConcluidoTela);
        expect(receipt, findsOneWidget);
        expect(
          MediaQuery.textScalerOf(tester.element(receipt)).scale(10),
          closeTo(scale * 10, 0.001),
        );
        expect(
          tester.getSize(find.widgetWithText(FilledButton, 'OK')).height,
          greaterThanOrEqualTo(48),
        );
        expect(tester.takeException(), isNull);
      }
    }
  });

  testWidgets('aceite encerra envio e deixa revisão posterior consultável', (
    tester,
  ) async {
    final session = _session(permissions: _fullPerms());
    final queue = InMemorySyncQueueRepository();
    final store = InMemoryTowIntakeDraftStore();
    final repo = WorkOrderRepository(
      session: session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: InMemoryWorkOrderLocalStore([_wo()]),
      seedWorkOrders: [_wo()],
      towIntakeDraftStore: store,
    );
    final sent = _validDraft();
    await repo.completeTowWorkOrderWithIntake(_localId, sent);
    final action = (await queue.actionsForTenant(_tenant)).single;
    final revised = sent.copyWith(drvNumber: 'DRV-REVISADO');
    await repo.saveTowIntakeDraft(_localId, revised);
    await WorkOrderSyncReplayService(
      queue: queue,
      api: MockWorkOrderSyncBatchApi(
        results: [
          SyncActionResult(
            clientActionId: action.clientActionId,
            status: 'processed',
            resultRef: 'server-ref-1',
          ),
        ],
      ),
      towIntakeDraftStore: store,
    ).replayTenant(_tenant);

    expect(
      await readTowSend(queue, _wo(), session.user.userId),
      TowSend.enviada,
    );
    expect((await store.load(_scope()))?.drvNumber, 'DRV-REVISADO');
    await tester.pumpWidget(_wrap(repo, session, queue: queue));
    await tester.pumpAndSettle();

    // O estado anterior já mostrava o recibo; o defeito era esconder a revisão.
    expect(
      find.text('Pré-entrada enviada').evaluate().isNotEmpty ||
          find
              .byKey(const Key('tow-intake-retained-revision'))
              .evaluate()
              .isNotEmpty,
      isTrue,
      reason: 'a tela deve mostrar o primeiro aceite da pré-entrada',
    );

    expect(
      find.byKey(const Key('tow-intake-retained-revision')),
      findsOneWidget,
    );
    final form = tester.widget<TowIntakeForm>(find.byType(TowIntakeForm));
    expect(form.draft.drvNumber, 'DRV-REVISADO');
    final fields = tester.widgetList<EditableText>(find.byType(EditableText));
    expect(fields, isNotEmpty);
    expect(fields.every((field) => field.readOnly), isTrue);
    expect(find.byKey(const Key('tow-intake-submit')), findsNothing);
    expect((await store.load(_scope()))?.drvNumber, 'DRV-REVISADO');
    expect(await queue.actionsForTenant(_tenant), hasLength(1));

    final back = find.text('Voltar à OS');
    await tester.scrollUntilVisible(
      back,
      300,
      scrollable: find.byType(Scrollable).first,
    );
    await tester.tap(back);
    await tester.pumpAndSettle();
    final consult = find.text('Consultar revisão da pré-entrada');
    expect(consult, findsOneWidget);
    await tester.ensureVisible(consult);
    await tester.tap(consult);
    await tester.pumpAndSettle();
    expect(
      find.byKey(const Key('tow-intake-retained-revision')),
      findsOneWidget,
    );
    expect(find.byKey(const Key('tow-intake-submit')), findsNothing);
  });

  testWidgets('preentrada usa um unico layout independente de AppAppearance', (
    t,
  ) async {
    for (final theme in [
      ErpMobileTheme.light(),
      ErpMobileTheme.dark(),
      ErpMobileTheme.highContrast(),
    ]) {
      await t.pumpWidget(_wrapForm(theme: theme, draft: _validDraft()));
      await t.pumpAndSettle();

      expect(
        find.byKey(const ValueKey('tow-intake-single-layout')),
        findsOneWidget,
      );
      expect(find.byKey(const ValueKey('tow-intake-layout-a')), findsNothing);
      expect(find.byKey(const ValueKey('tow-intake-layout-b')), findsNothing);
      expect(find.byKey(const ValueKey('tow-intake-layout-c')), findsNothing);
    }
  });

  testWidgets(
    'layout usa tokens nos temas claro escuro e alto contraste em 390x812',
    (t) async {
      t.view.physicalSize = const Size(390, 812);
      t.view.devicePixelRatio = 1.0;
      addTearDown(t.view.resetPhysicalSize);
      addTearDown(t.view.resetDevicePixelRatio);

      final scrollable = find
          .descendant(
            of: find.byKey(const ValueKey('tow-intake-single-layout')),
            matching: find.byType(Scrollable),
          )
          .first;

      for (final theme in [
        ErpMobileTheme.light(),
        ErpMobileTheme.dark(),
        ErpMobileTheme.highContrast(),
      ]) {
        await t.pumpWidget(_wrapForm(theme: theme, draft: _validDraft()));
        await t.pumpAndSettle();
        await t.scrollUntilVisible(
          find.byKey(const Key('tow-intake-submit')),
          300,
          scrollable: scrollable,
        );
        await t.pumpAndSettle();

        expect(t.takeException(), isNull);

        final scheme = theme.colorScheme;
        final button = t.widget<FilledButton>(
          find.byKey(const Key('tow-intake-submit')),
        );
        expect(button.onPressed, isNotNull);
        final bg = button.style?.backgroundColor?.resolve(const {});
        expect(
          bg,
          scheme.primary,
          reason: 'a cor de fundo segue o theme ativo',
        );

        final size = t.getSize(find.byKey(const Key('tow-intake-submit')));
        expect(size.width, greaterThanOrEqualTo(44));
        expect(size.height, greaterThanOrEqualTo(44));
      }
    },
  );

  test(
    'campos obrigatorios bloqueiam enqueue e conclusao nao confirma recepcao',
    () async {
      expect(const TowIntakeDraft.empty().missingFields, hasLength(7));
      expect(const TowIntakeDraft.empty().isValid, isFalse);
      expect(_validDraft().isValid, isTrue);

      final queue = InMemorySyncQueueRepository();
      final repo = _repo(
        session: _session(permissions: _fullPerms()),
        queue: queue,
        draftStore: InMemoryTowIntakeDraftStore(),
      );

      // Rascunho vazio e cada campo obrigatório em falta: enqueue bloqueado.
      final invalidDrafts = <String, TowIntakeDraft>{
        'vazio': const TowIntakeDraft.empty(),
        'drvNumber': _validDraft().copyWith(drvNumber: ''),
        'vehicle.plate': _validDraft().copyWith(
          vehicle: _validDraft().vehicle.copyWith(plate: ''),
        ),
        'vehicle.brand': _validDraft().copyWith(
          vehicle: _validDraft().vehicle.copyWith(brand: ''),
        ),
        'vehicle.model': _validDraft().copyWith(
          vehicle: _validDraft().vehicle.copyWith(model: ''),
        ),
        'vehicle.color': _validDraft().copyWith(
          vehicle: _validDraft().vehicle.copyWith(color: ''),
        ),
        'driver.name': _validDraft().copyWith(
          driver: _validDraft().driver.copyWith(name: ''),
        ),
        'owner.name': _validDraft().copyWith(
          owner: _validDraft().owner.copyWith(name: ''),
        ),
      };
      for (final entry in invalidDrafts.entries) {
        await expectLater(
          repo.completeTowWorkOrderWithIntake(_localId, entry.value),
          throwsA(isA<StateError>()),
          reason: 'campo obrigatório em falta (${entry.key}) deve bloquear',
        );
        expect(await queue.pendingForTenant(_tenant), isEmpty);
      }

      // Válida: enfileira SÓ a pré-entrada; a conclusão NÃO confirma recepção.
      final result = await repo.completeTowWorkOrderWithIntake(
        _localId,
        _validDraft(),
      );
      expect(result.workOrder.status, WorkOrderStatus.inService);
      expect(repo.findById(_localId)!.status, WorkOrderStatus.inService);

      final actions = await queue.actionsForTenant(_tenant);
      expect(actions, hasLength(1));
      expect(actions.single.type, WorkOrderSyncActionTypes.towIntake);
      expect(
        actions.where((a) => a.type == WorkOrderSyncActionTypes.statusUpdate),
        isEmpty,
        reason:
            'a pré-entrada não gera status_update (quem conclui é o servidor)',
      );
    },
  );
}

class _ReadOnceFailingDraftStore implements TowIntakeDraftStore {
  _ReadOnceFailingDraftStore(this.delegate);
  final TowIntakeDraftStore delegate;
  bool failNextRead = true;

  @override
  Future<TowIntakeDraft?> load(TowIntakeScope scope) async {
    if (failNextRead) {
      failNextRead = false;
      throw StateError(
        'armazenamento temporariamente indisponível para leitura',
      );
    }
    return delegate.load(scope);
  }

  @override
  Future<void> save(TowIntakeScope scope, TowIntakeDraft draft) =>
      delegate.save(scope, draft);

  @override
  Future<void> clearIfMatches(TowIntakeScope scope, TowIntakeDraft sent) =>
      delegate.clearIfMatches(scope, sent);
}

void _judgeDraftReadFailure() {
  testWidgets('juiz: falha de leitura nao permite perda de campos salvos', (
    tester,
  ) async {
    FlutterSecureStorage.setMockInitialValues({});
    const secure = SecureTowIntakeDraftStore(FlutterSecureStorage());
    final session = _session(permissions: _fullPerms());
    final queue = InMemorySyncQueueRepository();
    final repo = WorkOrderRepository(
      session: session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: InMemoryWorkOrderLocalStore([_wo()]),
      towIntakeDraftStore: _ReadOnceFailingDraftStore(secure),
    );
    final original = const TowIntakeDraft.empty().copyWith(
      vehicle: const TowIntakeVehicle(
        plate: 'ABC1',
        brand: '',
        model: '',
        color: 'AZUL',
      ),
      driver: const TowIntakePerson(name: 'MOTORISTA SALVO'),
    );
    await repo.saveTowIntakeDraft(_localId, original);
    await tester.pumpWidget(_wrap(repo, session, queue: queue));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('tow-intake-error')), findsOneWidget);
    final plate = find.byWidgetPredicate(
      (widget) =>
          widget is TextField && widget.decoration?.labelText == 'Placa *',
    );
    expect(plate, findsNothing);
    await tester.tap(find.text('Tentar de novo'));
    await tester.pumpAndSettle();
    expect(find.text('ABC1'), findsOneWidget);
    await tester.enterText(plate, 'DEF2');
    await tester.pumpAndSettle();

    final reopened = WorkOrderRepository(
      session: session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: InMemoryWorkOrderLocalStore([_wo()]),
      towIntakeDraftStore: SecureTowIntakeDraftStore(
        const FlutterSecureStorage(),
      ),
    );
    final saved = await reopened.loadTowIntakeDraft(_localId);
    expect(saved?.vehicle.plate, 'DEF2');
    expect(saved?.vehicle.color, 'AZUL');
    expect(saved?.driver.name, 'MOTORISTA SALVO');
  });
}
