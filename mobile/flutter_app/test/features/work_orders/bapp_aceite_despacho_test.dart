// B-APP-ACEITE-DESPACHO — a tela "Aceite da OS" e o destaque na lista.
//
// T-05d: a recusa exige motivo (vazio recusado, contador N/500, texto aparado).
// T-06:  sem `field_dispatch:read` + `field_dispatch:update`, "Acesso não permitido" e nenhum destaque.
// T-07:  390x812 nos três temas pessoais, sem estouro de layout e com alvos de toque ≥ 48.
// T-08:  a matriz de estados da referência aprovada.
// T-09:  a referência aprovada (`app-aceite-despacho.reference.html`, 390x812) é a fonte dos textos.
import 'dart:io';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/field_dispatch_execution_gate.dart';

import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';

import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/session_list_refresh.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_detail_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_execute_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';

import '../../capturas/captura_helper.dart';
import '../../support/mobile_access_test_support.dart';
import 'package:erp_techsolutions_mobile/core/navigation/navigation_launcher.dart'
    as nav;
import 'package:flutter/services.dart';

import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/field_dispatch_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/field_dispatch_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/field_dispatch_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/field_dispatch_decision_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/field_dispatch_inbox.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

class _Maps implements nav.NavigationLauncher {
  nav.NavigationDestination? destination;
  @override
  Future<nav.NavigationLaunchResult> open(nav.NavigationDestination d) async {
    destination = d;
    return nav.NavigationLaunchResult.opened;
  }
}

const _tenant = 'tenant-aceite';
const _eu = '7a000000-0000-4000-8000-000000000001';
const _despacho = '7d000000-0000-4000-8000-0000000000a1';
const _os = '7e000000-0000-4000-8000-0000000000b1';
const _referencia =
    '../../docs/claude-code-handoff/screen-refs/mobile/app-aceite-despacho.reference.html';

const _permissoesTecnico = {
  'work_orders:read',
  'field_dispatch:read',
  'field_dispatch:update',
};

BootstrapSession _session(Set<String> permissions) => BootstrapSession(
  activeTenant: const TenantContext(
    tenantId: _tenant,
    displayName: 'Organização de Teste',
  ),
  enabledModules: const [],
  permissions: PermissionSet(permissions),
  user: const AuthenticatedUser(
    userId: _eu,
    email: 'tecnico@teste.local',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

FieldDispatchSummary _summary({
  String id = _despacho,
  String status = 'assigned',
  String? observation = 'Chave com o porteiro.',
  DateTime? updatedAt,
}) => FieldDispatchSummary(
  id: id,
  workOrderId: _os,
  operatorUserId: _eu,
  status: status,
  observation: observation,
  createdAt: DateTime.utc(2027),
  updatedAt: updatedAt ?? DateTime.utc(2027),
);

WorkOrder _order({String? color = 'Prata'}) => WorkOrder(
  localId: 'wo-local-aceite',
  serverId: _os,
  tenantId: _tenant,
  code: 'OS-2412',
  title: 'Remoção',
  customerName: 'Cliente de Teste',
  serviceAddress: 'Rua das Flores, 100',
  status: WorkOrderStatus.scheduled,
  priority: WorkOrderPriority.high,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 18),
  attendedVehiclePlateMasked: 'ABC-***4',
  attendedVehicleModel: 'Sedan',
  attendedVehicleColor: color,
  slaDueAt: DateTime.utc(2027, 1, 1, 16),
);

class _OrderRemote extends PendingBackendWorkOrderRemoteApi {
  List<WorkOrder> items = [];
  int reads = 0;
  ApiError? error;
  @override
  Future<List<WorkOrder>> fetchWorkOrders({String? tenantId}) async {
    reads++;
    if (error case final failure?) throw failure;
    return items;
  }
}

class _Remote implements FieldDispatchRemoteApi {
  _Remote({
    this.one,
    List<FieldDispatchSummary>? mine,
    this.fail = false,
    this.error,
  }) : mine = mine ?? [?one];

  FieldDispatchSummary? one;
  List<FieldDispatchSummary> mine;
  bool fail;
  ApiError? error;
  int detailReads = 0;

  @override
  Future<({List<FieldDispatchSummary> items, bool complete})>
  fetchMine() async {
    if (fail) throw error ?? const ApiNetworkError();
    return (items: mine, complete: true);
  }

  @override
  Future<FieldDispatchSummary?> fetchOne(String dispatchId) async {
    detailReads++;
    if (fail) throw error ?? const ApiNetworkError();
    return one;
  }
}

class _Offline extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.offline;
}

class _Arnes {
  _Arnes({
    _Remote? remote,
    this.permissions = _permissoesTecnico,
    this.offline = false,
    this.allowExecution = true,
    this.ordersRemote,
    bool withOrder = true,
    WorkOrder? order,
  }) : remote = remote ?? _Remote(one: _summary()) {
    if (withOrder) store.saveWorkOrder(order ?? _order());
  }

  final _Remote remote;
  final WorkOrderRemoteApi? ordersRemote;
  final Set<String> permissions;
  final bool offline;
  final bool allowExecution;
  final queue = InMemorySyncQueueRepository();
  final store = InMemoryWorkOrderLocalStore();
  int kicks = 0;

  FieldDispatchRepository get repo => FieldDispatchRepository(
    tenantId: _tenant,
    userId: _eu,
    queue: queue,
    actionFactory: SyncActionFactory(),
    workOrders: store,
    remote: remote,
  );

  Widget app(Widget home, {ThemeData? theme}) {
    final router = GoRouter(
      initialLocation: '/x',
      routes: [
        GoRoute(path: '/x', builder: (_, _) => home),
        GoRoute(path: '/work-orders', builder: (_, _) => const Text('lista')),
        GoRoute(path: '/sync', builder: (_, _) => const Text('fila')),
        GoRoute(
          path: '/work-orders/:id',
          builder: (_, _) => const Text('detalhe'),
        ),
        GoRoute(
          path: '/work-orders/:id/execute',
          builder: (_, _) => const Text('atendimento'),
        ),
        GoRoute(
          path: '/received-work-orders/:id',
          builder: (_, s) =>
              FieldDispatchDecisionScreen(dispatchId: s.pathParameters['id']!),
        ),
      ],
    );
    return ProviderScope(
      overrides: [
        if (allowExecution)
          towMobileScreenOverride
        else
          mobileScreenAccessProvider.overrideWithValue(
            MobileScreenAccess.fromFields(
              towAllowed: true,
              home: 'mobile.workOrders',
              screens: ['mobile.workOrders'],
            ),
          ),
        bootstrapSessionProvider.overrideWith(
          (_) async => _session(permissions),
        ),
        checklistRepositoryProvider.overrideWithValue(
          ChecklistRepository(
            session: _session(permissions),
            syncQueue: queue,
            actionFactory: SyncActionFactory(),
            localStore: InMemoryChecklistLocalStore(),
            remoteApi: const PendingBackendChecklistRemoteApi(),
          ),
        ),
        workOrderLocalStoreProvider.overrideWithValue(store),
        expenseLocalStoreProvider.overrideWithValue(
          InMemoryExpenseLocalStore(),
        ),
        workOrderRepositoryProvider.overrideWithValue(
          WorkOrderRepository(
            session: _session(permissions),
            syncQueue: queue,
            actionFactory: SyncActionFactory(),
            localStore: store,
            allowSeedOrders: false,
            remoteApi: ordersRemote,
          ),
        ),
        fieldDispatchRepositoryProvider.overrideWithValue(repo),
        syncQueueRepositoryProvider.overrideWithValue(queue),
        fieldDispatchSyncKickProvider.overrideWithValue(() => kicks++),
        if (offline) networkStatusProvider.overrideWith(_Offline.new),
      ],
      child: RepaintBoundary(
        key: capturaKey,
        child: MaterialApp.router(
          debugShowCheckedModeBanner: false,
          theme: theme ?? ErpMobileTheme.light(),
          routerConfig: router,
        ),
      ),
    );
  }

  Future<void> open(WidgetTester t, {ThemeData? theme}) async {
    t.view.physicalSize = const Size(390, 812);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(
      app(
        const FieldDispatchDecisionScreen(dispatchId: _despacho),
        theme: theme,
      ),
    );
    await t.pumpAndSettle();
  }

  Future<SyncAction> queued() async =>
      (await queue.actionsForTenant(_tenant)).single;
}

Future<void> _markQueued(_Arnes a, SyncStatus status, {String? code}) async {
  final action = await a.repo.decide(
    dispatch: _summary(),
    decision: FieldDispatchDecision.accept,
  );
  await a.queue.update(
    action.copyWith(
      status: status,
      lastErrorCode: code,
      processedAt: status == SyncStatus.synced ? DateTime.now().toUtc() : null,
    ),
  );
}

void main() {
  for (final status in ['cancelled', 'failed']) {
    testWidgets(
      'aceite3 G2 tela direta $status não afirma que a OS mudou de pessoa',
      (t) async {
        final a = _Arnes(
          remote: _Remote(one: _summary(status: status)),
        );
        await a.open(t);
        expect(find.text('Esta OS não está mais com você'), findsNothing);
        expect(find.text('Este envio foi encerrado'), findsOneWidget);
        expect(find.text('Voltar para as OS'), findsOneWidget);
        await t.pumpWidget(const SizedBox());
      },
    );
  }
  for (final code in ['dispatch_not_found', 'not_assigned_to_actor']) {
    test(
      'aceite3 G2 resposta $code fala do envio sem inferir titularidade da OS',
      () {
        expect(
          fieldDispatchConflictText(code),
          isNot(contains('Esta OS não está mais com você')),
        );
        expect(
          fieldDispatchConflictText(code),
          contains('Confira a OS na lista.'),
        );
      },
    );
  }

  testWidgets(
    'aceite3 legado sem retrato não usa relógio local para liberar reatribuição',
    (t) async {
      final a = _Arnes(
        remote: _Remote(one: _summary(status: 'reassigned')),
      );
      await a.queue.enqueue(
        SyncAction(
          clientActionId: 'legacy',
          tenantId: _tenant,
          userId: _eu,
          type: FieldDispatchSyncActionTypes.decision,
          payload: const {
            'dispatch_id': _despacho,
            'expected_status': 'reassigned',
            'decision': 'accept',
            'work_order_id': _os,
          },
          status: SyncStatus.synced,
          createdAt: DateTime.utc(2030),
          processedAt: DateTime.utc(2030),
        ),
      );
      await t.pumpWidget(
        a.app(
          const FieldDispatchExecutionGate(
            workOrderId: 'wo-local-aceite',
            child: Text('execução liberada'),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Aceitar OS'), findsOneWidget);
      await t.tap(find.text('Aceitar OS'));
      await t.pumpAndSettle();
      expect(find.text('execução liberada'), findsOneWidget);
      expect(await a.queue.actionsForTenant(_tenant), hasLength(2));
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets('aceite3 N6 erro de sessão oferece voltar e atualizar', (
    t,
  ) async {
    final a = _Arnes(
      remote: _Remote(fail: true, error: const ApiUnauthorizedError()),
    );
    await t.pumpWidget(
      a.app(
        const FieldDispatchExecutionGate(
          workOrderId: 'wo-local-aceite',
          child: Text('execução liberada'),
        ),
      ),
    );
    await t.pumpAndSettle();
    expect(find.byType(BackButton), findsOneWidget);
    expect(find.text('Atualizar'), findsOneWidget);
    expect(find.text('execução liberada'), findsNothing);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets(
    'aceite3 G4 mesmo id e status mas nova atribuição pede novo aceite',
    (t) async {
      final old = _summary(status: 'reassigned');
      final next = _summary(
        status: 'reassigned',
        updatedAt: DateTime.utc(2027, 1, 2),
      );
      final a = _Arnes(remote: _Remote(one: next));
      final accepted = await a.repo.decide(
        dispatch: old,
        decision: FieldDispatchDecision.accept,
      );
      await a.queue.update(accepted.copyWith(status: SyncStatus.synced));
      await t.pumpWidget(
        a.app(
          const FieldDispatchExecutionGate(
            workOrderId: 'wo-local-aceite',
            child: Text('execução liberada'),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Aceitar OS'), findsOneWidget);
      await t.tap(find.text('Aceitar OS'));
      await t.pumpAndSettle();
      final all = await a.queue.actionsForTenant(_tenant);
      expect(all, hasLength(2));
      expect(
        all.last.payload['dispatch_updated_at'],
        next.updatedAt.toIso8601String(),
      );
      expect(find.text('execução liberada'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets('aceite3 N3 volta ao app atualiza caixa junto com a lista', (
    t,
  ) async {
    final orders = _OrderRemote();
    final a = _Arnes(
      remote: _Remote(mine: []),
      withOrder: false,
      ordersRemote: orders,
    );
    await t.pumpWidget(
      a.app(HomeScreen(session: _session(_permissoesTecnico))),
    );
    await t.pumpAndSettle();
    final before = orders.reads;
    a.remote.mine = [_summary()];
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    // Uma da lista e uma da OS recebida que ainda não está no aparelho (D-24).
    expect(orders.reads, before + 2);
    expect(find.byKey(const Key('dispatch-inbox-$_despacho')), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });

  group('aceite3 regressões do parecer', () {
    Widget gate() => const FieldDispatchExecutionGate(
      workOrderId: 'wo-local-aceite',
      child: Text('execução liberada'),
    );
    for (final status in [
      'on_route',
      'arrived',
      'in_service',
      'completed',
      'cancelled',
    ]) {
      testWidgets('G2 $status próprio não significa outra pessoa', (t) async {
        final a = _Arnes(
          remote: _Remote(one: _summary(status: status)),
        );
        await t.pumpWidget(a.app(gate()));
        await t.pumpAndSettle();
        expect(find.text('execução liberada'), findsOneWidget);
        expect(find.text('Esta OS não está mais com você'), findsNothing);
        await t.pumpWidget(const SizedBox());
      });
    }
    for (final known in [false, true]) {
      testWidgets('G1 sem rede, aceite confirmado conhecido=$known', (t) async {
        final a = _Arnes(
          remote: _Remote(one: _summary(status: 'accepted')),
        );
        if (known) await a.repo.loadInbox();
        a.remote.fail = true;
        await t.pumpWidget(a.app(gate()));
        await t.pumpAndSettle();
        expect(find.text('execução liberada'), findsOneWidget);
        await t.pumpWidget(const SizedBox());
      });
    }
    testWidgets('G1 sem rede e sem despacho usa a OS local', (t) async {
      final a = _Arnes(remote: _Remote(mine: []));
      a.remote.fail = true;
      await t.pumpWidget(a.app(gate()));
      await t.pumpAndSettle();
      expect(find.text('execução liberada'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });
    testWidgets(
      'G1 aguardando conhecido offline pede aceite e libera após guardar',
      (t) async {
        final a = _Arnes(offline: true);
        await a.repo.loadInbox();
        a.remote.fail = true;
        await t.pumpWidget(a.app(gate()));
        await t.pumpAndSettle();
        expect(find.text('Aceitar OS'), findsOneWidget);
        await t.tap(find.text('Aceitar OS'));
        await t.pumpAndSettle();
        expect(find.text('execução liberada'), findsOneWidget);
        expect((await a.queued()).status, SyncStatus.pending);
        await t.pumpWidget(const SizedBox());
      },
    );
    testWidgets('G4 A-B-A mesmo id reatribuído exige nova resposta', (t) async {
      final a = _Arnes(
        remote: _Remote(one: _summary(status: 'reassigned')),
      );
      await _markQueued(a, SyncStatus.synced);
      await t.pumpWidget(a.app(gate()));
      await t.pumpAndSettle();
      expect(find.text('Aceitar OS'), findsOneWidget);
      await t.tap(find.text('Aceitar OS'));
      await t.pumpAndSettle();
      final actions = await a.queue.actionsForTenant(_tenant);
      expect(actions, hasLength(2));
      expect(actions.last.payload['expected_status'], 'reassigned');
      expect(actions.last.payload['dispatch_id'], _despacho);
      expect(actions.last.status, SyncStatus.pending);
      expect(find.text('execução liberada'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });
    testWidgets('G4 id novo não reaproveita aceite da mesma OS', (t) async {
      final next = _summary(id: '7d000000-0000-4000-8000-0000000000a2');
      final a = _Arnes(remote: _Remote(one: next));
      await _markQueued(a, SyncStatus.synced);
      await t.pumpWidget(a.app(gate()));
      await t.pumpAndSettle();
      expect(find.text('Aceitar OS'), findsOneWidget);
      await t.tap(find.text('Aceitar OS'));
      await t.pumpAndSettle();
      final actions = await a.queue.actionsForTenant(_tenant);
      expect(actions, hasLength(2));
      expect(actions.last.payload['dispatch_id'], next.id);
      expect(find.text('execução liberada'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });
  });

  group('D-24 — OS recebida sem os dados', () {
    testWidgets('a tela de aceite busca e mostra cliente e endereço', (
      t,
    ) async {
      final orders = _OrderRemote()..items = [_order()];
      final a = _Arnes(withOrder: false, ordersRemote: orders);
      await a.open(t);
      expect(find.text('Cliente de Teste'), findsOneWidget);
      expect(find.textContaining('Rua das Flores, 100'), findsOneWidget);
      expect(orders.reads, 1);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('a caixa busca e mostra a OS', (t) async {
      final orders = _OrderRemote()..items = [_order()];
      final a = _Arnes(withOrder: false, ordersRemote: orders);
      await t.pumpWidget(a.app(const Scaffold(body: FieldDispatchInbox())));
      await t.pumpAndSettle();
      expect(find.text('OS recebida da central'), findsNothing);
      expect(find.textContaining('OS-2412'), findsOneWidget);
      expect(orders.reads, 1);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('sem internet fica o texto e pede uma vez só', (t) async {
      final orders = _OrderRemote()..error = const ApiNetworkError();
      final a = _Arnes(withOrder: false, ordersRemote: orders);
      await a.open(t);
      await t.pump(fieldDispatchAutoRefresh);
      await t.pumpAndSettle();
      expect(
        find.text('Os dados da OS chegam na próxima atualização da sua lista.'),
        findsOneWidget,
      );
      expect(orders.reads, 1);
      await t.pumpWidget(const SizedBox());
    });
  });

  group('D-46 — OS recusada', () {
    const bloqueio = 'Você não tem despacho ativo nesta OS';
    const outro = '7d000000-0000-4000-8000-0000000000b7';
    Widget gate() => const FieldDispatchExecutionGate(
      workOrderId: 'wo-local-aceite',
      child: Text('execução liberada'),
    );

    testWidgets('não deixa iniciar o atendimento', (t) async {
      final a = _Arnes(
        remote: _Remote(one: _summary(status: 'failed')),
      );
      await t.pumpWidget(
        a.app(const WorkOrderExecuteScreen(workOrderId: 'wo-local-aceite')),
      );
      await t.pumpAndSettle();
      expect(find.text('Iniciar atendimento'), findsNothing);
      expect(find.text(bloqueio), findsOneWidget);
      expect(find.text('Fale com a central.'), findsOneWidget);
      expect(await a.queue.actionsForTenant(_tenant), isEmpty);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('despacho novo reabre ao atualizar', (t) async {
      final a = _Arnes(
        remote: _Remote(one: _summary(status: 'failed')),
      );
      await t.pumpWidget(a.app(gate()));
      await t.pumpAndSettle();
      expect(find.text(bloqueio), findsOneWidget);
      a.remote.one = _summary(id: outro);
      a.remote.mine = [_summary(status: 'failed'), a.remote.one!];
      await t.tap(find.text('Atualizar'));
      await t.pumpAndSettle();
      expect(find.text('Aceitar OS'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('outro despacho ativo libera', (t) async {
      final a = _Arnes(
        remote: _Remote(
          mine: [
            _summary(status: 'failed', updatedAt: DateTime.utc(2027, 1, 3)),
            _summary(id: outro, status: 'accepted'),
          ],
        ),
      );
      await t.pumpWidget(a.app(gate()));
      await t.pumpAndSettle();
      expect(find.text('execução liberada'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });

    for (final status in [SyncStatus.pending, SyncStatus.synced]) {
      testWidgets('sem internet, a recusa guardada ($status) trava', (t) async {
        final a = _Arnes(offline: true);
        final action = await a.repo.decide(
          dispatch: _summary(),
          decision: FieldDispatchDecision.decline,
          reasonText: 'Guincho quebrado',
        );
        final saved = action.copyWith(status: status);
        await a.queue.update(saved);
        a.remote.fail = true;
        await t.pumpWidget(a.app(gate()));
        await t.pumpAndSettle();
        expect(find.text('execução liberada'), findsNothing);
        expect(find.text(bloqueio), findsOneWidget);
        expect((await a.queued()).status, status);
        await t.pumpWidget(const SizedBox());
      });
    }
  });

  testWidgets(
    'p01 b aceite confirmado preserva edição quando outra ação entra na fila',
    (t) async {
      final a = _Arnes(
        remote: _Remote(one: _summary(status: 'accepted')),
      );
      await t.pumpWidget(
        a.app(
          const FieldDispatchExecutionGate(
            workOrderId: 'wo-local-aceite',
            child: Scaffold(body: TextField(key: Key('edicao-em-andamento'))),
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.enterText(
        find.byKey(const Key('edicao-em-andamento')),
        'Anotação em andamento',
      );
      await a.queue.enqueue(
        SyncAction(
          clientActionId: 'outra-acao',
          tenantId: _tenant,
          userId: _eu,
          type: 'work_order.status_update',
          payload: const {'local_id': 'outra-os'},
          status: SyncStatus.pending,
          createdAt: DateTime.utc(2027),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('Anotação em andamento'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets(
    'p01 b aceite guardado libera execução antes e depois do recibo',
    (t) async {
      final a = _Arnes();
      await _markQueued(a, SyncStatus.pending);
      await t.pumpWidget(
        a.app(
          const FieldDispatchExecutionGate(
            workOrderId: 'wo-local-aceite',
            child: Text('execução liberada'),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('execução liberada'), findsOneWidget);
      await a.queue.update(
        (await a.queued()).copyWith(status: SyncStatus.synced),
      );
      await t.pumpAndSettle();
      expect(find.text('execução liberada'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );
  testWidgets(
    'p01 b falha de rede ao conferir aceite preserva a execução local',
    (t) async {
      final a = _Arnes(remote: _Remote(one: _summary(), fail: true));
      await t.pumpWidget(
        a.app(
          const FieldDispatchExecutionGate(
            workOrderId: 'wo-local-aceite',
            child: Text('execução liberada'),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text('execução liberada'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets('p01 a Home Atualizar consulta OS recebida', (t) async {
    final orders = _OrderRemote();
    final a = _Arnes(
      remote: _Remote(mine: []),
      withOrder: false,
      ordersRemote: orders,
    );
    await t.pumpWidget(
      a.app(HomeScreen(session: _session(_permissoesTecnico))),
    );
    await t.pumpAndSettle();
    expect(find.text('Nenhuma OS agora'), findsOneWidget);
    final before = orders.reads;
    orders.items = [_order()];
    a.remote.mine = [_summary()];
    await t.tap(find.text('Atualizar'));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('dispatch-inbox-$_despacho')), findsOneWidget);
    expect(orders.reads, before + 1);
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('p01 a Home recebe OS pelo relógio existente', (t) async {
    final orders = _OrderRemote();
    final a = _Arnes(
      remote: _Remote(mine: []),
      withOrder: false,
      ordersRemote: orders,
    );
    await t.pumpWidget(
      a.app(HomeScreen(session: _session(_permissoesTecnico))),
    );
    await t.pumpAndSettle();
    final before = orders.reads;
    orders.items = [_order()];
    a.remote.mine = [_summary()];
    await t.pump(workOrderListAutoRefresh);
    await t.pumpAndSettle();
    expect(find.byKey(const Key('dispatch-inbox-$_despacho')), findsOneWidget);
    expect(orders.reads, before + 1);
    await t.pumpWidget(const SizedBox());
  });
  for (final execute in [false, true]) {
    testWidgets(
      'p01 b ${execute ? "execute" : "detalhe"} exige aceite confirmado',
      (t) async {
        final a = _Arnes();
        await t.pumpWidget(
          a.app(
            execute
                ? const WorkOrderExecuteScreen(workOrderId: 'wo-local-aceite')
                : const WorkOrderDetailScreen(workOrderId: 'wo-local-aceite'),
          ),
        );
        await t.pumpAndSettle();
        expect(find.text('Aceite da OS'), findsOneWidget);
        expect(find.text('Iniciar atendimento'), findsNothing);
        await t.pumpWidget(const SizedBox());
      },
    );
  }

  setUpAll(() async {
    await loadRoboto();
    if (capturasDir != null) {
      await loadMaterialIcons();
    }
  });
  testWidgets('T-J5-08 · a chegada encerra a atualização do rastreamento', (
    tester,
  ) async {
    FieldDispatchSummary tracking(String state) =>
        FieldDispatchSummary.fromJson({
          'id': _despacho,
          'workOrderId': _os,
          'operatorUserId': _eu,
          'status': 'in_service',
          'createdAt': '2026-12-28T12:00:00Z',
          'trackingStatus': state,
        })!;

    final remote = _Remote(one: tracking('active'));
    final harness = _Arnes(remote: remote);
    await harness.open(tester);
    expect(find.text('Rastreamento ativo'), findsNothing);

    remote.one = tracking('finished');
    await tester.pump(fieldDispatchAutoRefresh);
    await tester.pumpAndSettle();
    expect(find.text('Rastreamento encerrado'), findsNothing);

    final reads = remote.detailReads;
    await tester.pump(fieldDispatchAutoRefresh);
    await tester.pumpAndSettle();
    expect(remote.detailReads, reads);
  });

  setUp(FieldDispatchRepository.clearCacheForTest);

  testWidgets('L1-06 GPS abre mapas sem copiar endereço', (t) async {
    final maps = _Maps();
    final calls = <MethodCall>[];
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        calls.add(call);
        return null;
      },
    );
    addTearDown(
      () => t.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      ),
    );
    final a = _Arnes();
    await t.pumpWidget(
      ProviderScope(
        overrides: [nav.navigationLauncherProvider.overrideWithValue(maps)],
        child: a.app(const FieldDispatchDecisionScreen(dispatchId: _despacho)),
      ),
    );
    await t.pumpAndSettle();
    await t.scrollUntilVisible(
      find.byKey(const Key('dispatch-open-gps')),
      200,
      scrollable: find
          .descendant(
            of: find.byKey(const Key('dispatch-body')),
            matching: find.byType(Scrollable),
          )
          .first,
    );
    await t.tap(find.byKey(const Key('dispatch-open-gps')));
    await t.pumpAndSettle();
    expect(
      {
        'endereco': maps.destination?.endereco,
        'copiou': calls.any((call) => call.method == 'Clipboard.setData'),
      },
      {'endereco': _order().serviceAddress, 'copiou': false},
    );
  });

  for (final execute in [false, true]) {
    testWidgets('L1-08 abrir atendimento com execução $execute', (t) async {
      final a = _Arnes(
        remote: _Remote(one: _summary(status: 'accepted')),
        permissions: {..._permissoesTecnico, if (execute) 'work_orders:status'},
      );
      await _markQueued(a, SyncStatus.synced);
      await a.open(t);
      await t.tap(find.byKey(const Key('dispatch-open-os')));
      await t.pumpAndSettle();
      expect(find.text(execute ? 'atendimento' : 'detalhe'), findsOneWidget);
    });
  }
  testWidgets('L1-08 tela sem execução mantém o detalhe', (t) async {
    final a = _Arnes(
      remote: _Remote(one: _summary(status: 'accepted')),
      permissions: {..._permissoesTecnico, 'work_orders:status'},
      allowExecution: false,
    );
    await _markQueued(a, SyncStatus.synced);
    await a.open(t);
    await t.tap(find.byKey(const Key('dispatch-open-os')));
    await t.pumpAndSettle();
    expect(find.text('detalhe'), findsOneWidget);
  });
  for (final width in [360.0, 390.0]) {
    for (final entry in {
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'contraste': ErpMobileTheme.highContrast(),
    }.entries) {
      testWidgets('L1-07 recusa em uma linha $width ${entry.key} letra 1.5', (
        t,
      ) async {
        final a = _Arnes();
        await a.open(t, theme: entry.value);
        t.view.physicalSize = Size(width, 812);
        t.platformDispatcher.textScaleFactorTestValue = 1.5;
        addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
        await t.pumpAndSettle();
        final decline = find.byKey(const Key('dispatch-decline'));
        final text = t.widget<Text>(
          find.descendant(of: decline, matching: find.text('Recusar')),
        );
        expect(text.maxLines, 1);
        expect(t.getSize(decline).height, greaterThanOrEqualTo(48));
        expect(
          t.getSize(decline).width /
              t.getSize(find.byKey(const Key('dispatch-accept'))).width,
          closeTo(2 / 3, .01),
        );
        expect(t.takeException(), isNull);
        if (capturasDir != null) {
          await capturar(
            t,
            'aceite-${entry.key}-${width.toInt()}-150',
            pixelRatio: 1,
          );
        }
      });
    }
  }
  testWidgets('L1-11 veículo sem cor não desenha o campo nem tipo de serviço', (
    t,
  ) async {
    final a = _Arnes(order: _order(color: null));
    await a.open(t);
    expect(find.text('Cor'), findsNothing);
    expect(find.text('Tipo'), findsNothing);
    expect(find.text('Modelo'), findsOneWidget);
    expect(find.text('Sedan'), findsOneWidget);
  });
  group('T-08 matriz de estados', () {
    testWidgets(
      'aguardando: Aceitar OS e Recusar, observação, veículo sem ícone',
      (t) async {
        final a = _Arnes();
        await a.open(t);
        expect(find.byKey(const Key('dispatch-state-awaiting')), findsNothing);
        expect(find.text('Aguardando sua resposta'), findsNothing);
        expect(find.textContaining('Recebida às'), findsOneWidget);
        expect(find.textContaining('Sem prazo'), findsNothing);
        expect(find.text('Aceite da OS'), findsOneWidget);
        expect(
          find.byKey(const Key('dispatch-pill-Aguardando')),
          findsOneWidget,
        );
        expect(find.text('Aceitar OS'), findsOneWidget);
        expect(find.text('Recusar'), findsOneWidget);
        expect(find.text('Observação da central'), findsOneWidget);
        expect(find.text('ABC-***4'), findsOneWidget);
        expect(find.text('Abrir no GPS'), findsOneWidget);
        expect(
          find.descendant(
            of: find.byKey(const Key('dispatch-vehicle')),
            matching: find.byType(Icon),
          ),
          findsNothing,
        );
        expect(find.textContaining('Despacho'), findsNothing);
        expect(find.textContaining('despacho'), findsNothing);
      },
    );

    testWidgets(
      'aceitar guarda UMA ação e mostra "guardado", nunca "Aceita" antes do recibo',
      (t) async {
        final a = _Arnes();
        await a.open(t);
        await t.tap(find.byKey(const Key('dispatch-accept')));
        await t.pumpAndSettle();
        final action = await a.queued();
        expect(action.type, FieldDispatchSyncActionTypes.decision);
        expect(action.payload['decision'], 'accept');
        expect(action.payload['expected_status'], 'assigned');
        expect(action.payload.containsKey('reason_text'), isFalse);
        expect(a.kicks, 1);
        expect(find.byKey(const Key('dispatch-state-queued')), findsOneWidget);
        expect(find.text('Aceite guardado neste aparelho'), findsOneWidget);
        expect(find.byKey(const Key('dispatch-pill-Na fila')), findsOneWidget);
        expect(find.byKey(const Key('dispatch-pill-Aceita')), findsNothing);
        expect(find.byKey(const Key('dispatch-accept')), findsNothing);
        expect(
          find.text(
            'Enquanto a resposta não for enviada, não dá para trocá-la.',
          ),
          findsOneWidget,
        );
        expect(find.text('Ver fila de envio'), findsOneWidget);
      },
    );

    testWidgets('enviando', (t) async {
      final a = _Arnes();
      await _markQueued(a, SyncStatus.syncing);
      await a.open(t);
      expect(find.byKey(const Key('dispatch-state-sending')), findsOneWidget);
      expect(find.text('Enviando sua resposta…'), findsOneWidget);
    });

    testWidgets('aceita: só depois do recibo, com "Abrir a OS"', (t) async {
      final a = _Arnes(
        remote: _Remote(one: _summary(status: 'accepted')),
      );
      await _markQueued(a, SyncStatus.synced);
      await a.open(t);
      expect(find.byKey(const Key('dispatch-state-accepted')), findsOneWidget);
      expect(find.textContaining('OS aceita às'), findsOneWidget);
      expect(find.text('A central já recebeu a sua resposta.'), findsNothing);
      expect(find.byKey(const Key('dispatch-accepted-note')), findsNothing);
      expect(find.text('Abrir atendimento'), findsOneWidget);
    });

    testWidgets('conflito: troca de técnico, guardado, sem reenvio sozinho', (
      t,
    ) async {
      final a = _Arnes(remote: _Remote(one: null));
      await _markQueued(
        a,
        SyncStatus.conflict,
        code: fieldDispatchAssignmentChangedCode,
      );
      await a.open(t);
      expect(
        find.byKey(const Key('dispatch-state-assignmentChangedPendingReview')),
        findsOneWidget,
      );
      expect(find.text('Sua resposta não foi aplicada'), findsOneWidget);
      expect(find.textContaining('passou para outra pessoa'), findsOneWidget);
      expect(
        find.textContaining('O app não tenta de novo sozinho'),
        findsOneWidget,
      );
      expect(
        find.byKey(const Key('dispatch-pill-Não aplicada')),
        findsOneWidget,
      );
      expect(find.byKey(const Key('dispatch-accept')), findsNothing);
      expect(
        find.text('Fale com a central se precisar desta remoção.'),
        findsOneWidget,
      );
    });

    testWidgets(
      'leitura sem envio: confira a OS na lista sem inferir outra pessoa',
      (t) async {
        final a = _Arnes(remote: _Remote(one: null));
        await a.open(t);
        expect(find.byKey(const Key('dispatch-state-gone')), findsOneWidget);
        expect(find.text('Confira a OS na lista'), findsOneWidget);
        expect(find.byKey(const Key('dispatch-accept')), findsNothing);
        expect(find.text('Voltar para as OS'), findsOneWidget);
      },
    );

    testWidgets('erro: sem rede e sem nada no aparelho', (t) async {
      final a = _Arnes(remote: _Remote(one: _summary(), fail: true));
      await a.open(t);
      expect(find.byKey(const Key('dispatch-load-error')), findsOneWidget);
      expect(find.text('Não foi possível carregar a OS'), findsOneWidget);
      expect(find.text('Tentar de novo'), findsOneWidget);
      expect(find.byKey(const Key('dispatch-accept')), findsNothing);
    });

    testWidgets(
      'desatualizado e sem conexão: mostra o que o aparelho sabia, com os avisos',
      (t) async {
        final remote = _Remote(one: _summary());
        final a = _Arnes(remote: remote, offline: true);
        await a.repo.loadView(_despacho);
        remote.fail = true;
        await a.open(t);
        expect(find.byKey(const Key('dispatch-state-awaiting')), findsNothing);
        expect(find.text('A OS pode ter mudado na central.'), findsOneWidget);
        expect(find.byKey(const Key('dispatch-offline')), findsOneWidget);
        await t.scrollUntilVisible(
          find.byKey(const Key('dispatch-updated')),
          200,
          scrollable: find.byType(Scrollable).first,
        );
        expect(find.text('Atualizado há 0 min'), findsOneWidget);
      },
    );
  });

  group('T-05d recusa', () {
    testWidgets('motivo obrigatório, contador N/500, texto aparado', (t) async {
      final a = _Arnes();
      await a.open(t);
      await t.tap(find.byKey(const Key('dispatch-decline')));
      await t.pumpAndSettle();
      expect(find.text('Recusar a OS'), findsOneWidget);
      expect(find.text('Motivo da recusa (obrigatório)'), findsOneWidget);
      expect(find.text('0/500'), findsOneWidget);

      await t.tap(find.byKey(const Key('dispatch-decline-confirm')));
      await t.pumpAndSettle();
      expect(find.text('Escreva o motivo para recusar.'), findsOneWidget);
      expect(await a.queue.actionsForTenant(_tenant), isEmpty);

      await t.enterText(
        find.byKey(const Key('dispatch-decline-reason')),
        'z' * 600,
      );
      await t.pump();
      expect(find.text('500/500'), findsOneWidget);

      await t.enterText(
        find.byKey(const Key('dispatch-decline-reason')),
        '  Guincho em manutenção  ',
      );
      await t.tap(find.byKey(const Key('dispatch-decline-confirm')));
      await t.pumpAndSettle();
      final action = await a.queued();
      expect(action.payload['decision'], 'decline');
      expect(action.payload['reason_code'], fieldDispatchDeclineReasonCode);
      expect(action.payload['reason_text'], 'Guincho em manutenção');
      expect(find.text('Recusa guardada neste aparelho'), findsOneWidget);
    });

    testWidgets('Voltar fecha sem guardar nada', (t) async {
      final a = _Arnes();
      await a.open(t);
      await t.tap(find.byKey(const Key('dispatch-decline')));
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('dispatch-decline-cancel')));
      await t.pumpAndSettle();
      expect(await a.queue.actionsForTenant(_tenant), isEmpty);
      expect(find.byKey(const Key('dispatch-state-awaiting')), findsNothing);
      expect(find.byKey(const Key('dispatch-accept')), findsOneWidget);
    });
  });

  group('T-06 acesso', () {
    for (final faltando in ['field_dispatch:read', 'field_dispatch:update']) {
      testWidgets('sem $faltando: acesso não permitido e nenhum destaque', (
        t,
      ) async {
        final a = _Arnes(
          permissions: {..._permissoesTecnico}..remove(faltando),
        );
        await a.open(t);
        expect(find.byKey(const Key('dispatch-access-denied')), findsOneWidget);
        expect(find.text('Acesso não permitido'), findsOneWidget);
        expect(find.byKey(const Key('dispatch-accept')), findsNothing);

        await t.pumpWidget(a.app(const FieldDispatchInbox()));
        await t.pumpAndSettle();
        expect(find.textContaining('toque para responder'), findsNothing);
      });
    }

    testWidgets(
      'com as duas: o destaque aparece no alto da lista e abre a tela',
      (t) async {
        final a = _Arnes();
        t.view.physicalSize = const Size(390, 812);
        t.view.devicePixelRatio = 1;
        addTearDown(t.view.resetPhysicalSize);
        addTearDown(t.view.resetDevicePixelRatio);
        await t.pumpWidget(a.app(const FieldDispatchInbox()));
        await t.pumpAndSettle();
        expect(find.textContaining('toque para responder'), findsNothing);
        expect(find.textContaining(_order().customerName), findsWidgets);
        expect(find.textContaining(_order().serviceAddress), findsWidgets);
        expect(find.textContaining('OS-2412'), findsOneWidget);
        await t.tap(find.byKey(const Key('dispatch-inbox-$_despacho')));
        await t.pumpAndSettle();
        expect(find.text('Aceite da OS'), findsOneWidget);
      },
    );

    testWidgets('três ou mais viram um bloco só', (t) async {
      final a = _Arnes(
        remote: _Remote(
          mine: [
            for (var i = 1; i <= 3; i++)
              _summary(id: '7d000000-0000-4000-8000-00000000000$i'),
          ],
        ),
      );
      await t.pumpWidget(a.app(const FieldDispatchInbox()));
      await t.pumpAndSettle();
      expect(find.text('3 OS esperando resposta'), findsOneWidget);
    });
  });

  group('k01-appvis — Recusar e Aceitar cabem em uma linha', () {
    for (final largura in const [360.0, 390.0]) {
      for (final letra in const [1.0, 1.3]) {
        testWidgets('$largura px, letra $letra', (t) async {
          t.platformDispatcher.textScaleFactorTestValue = letra;
          addTearDown(t.platformDispatcher.clearTextScaleFactorTestValue);
          await _Arnes().open(t);
          t.view.physicalSize = Size(largura, 812);
          await t.pumpAndSettle();
          expect(t.takeException(), isNull);
          for (final key in ['dispatch-decline', 'dispatch-accept']) {
            final texto = t.renderObject<RenderParagraph>(
              find.descendant(
                of: find.byKey(Key(key)),
                matching: find.byWidgetPredicate(
                  (w) =>
                      w is RichText &&
                      w.text.toPlainText().contains(RegExp('[A-Za-z]{3}')),
                ),
              ),
            );
            // O botão não fixa família: no aparelho é a Roboto, e aqui a fonte
            // de teste tem letras largas demais. Mede a palavra com a Roboto
            // no espaço que o botão dá ao texto.
            final pintor = TextPainter(
              text: TextSpan(
                text: texto.text.toPlainText(),
                style: (texto.text as TextSpan).style!.copyWith(
                  fontFamily: 'Roboto',
                ),
              ),
              textDirection: TextDirection.ltr,
              textScaler: texto.textScaler,
            )..layout();
            expect(
              pintor.width,
              lessThanOrEqualTo(texto.constraints.maxWidth),
              reason: key,
            );
            pintor.dispose();
          }
        });
      }
    }
  });

  group('T-07 390x812 nos três temas', () {
    final temas = {
      'claro': ErpMobileTheme.light(),
      'escuro': ErpMobileTheme.dark(),
      'alto contraste': ErpMobileTheme.highContrast(),
    };
    for (final entry in temas.entries) {
      testWidgets('${entry.key}: sem estouro e toque ≥ 48', (t) async {
        final a = _Arnes();
        await a.open(t, theme: entry.value);
        if (capturasDir != null) {
          await capturar(t, 'aceite-${entry.key}-390', pixelRatio: 1);
        }
        expect(t.takeException(), isNull);
        for (final key in [
          'dispatch-accept',
          'dispatch-decline',
          'dispatch-back',
        ]) {
          final size = t.getSize(find.byKey(Key(key)));
          expect(size.height, greaterThanOrEqualTo(48), reason: key);
        }
        // A altura visual do botão é 48, não só a área de toque que o Material acolchoa.
        final aceitar = t.widget<ButtonStyleButton>(
          find.byKey(const Key('dispatch-accept')),
        );
        final recusar = t.widget<ButtonStyleButton>(
          find.byKey(const Key('dispatch-decline')),
        );
        for (final b in [aceitar, recusar]) {
          expect(
            b.style!.minimumSize!.resolve(<WidgetState>{})!.height,
            greaterThanOrEqualTo(48),
          );
        }
        final gps = t.getSize(find.byKey(const Key('dispatch-open-gps')));
        expect(gps.height, greaterThanOrEqualTo(48));
        // As cores do cartão saem do tema ativo.
        final scheme = entry.value.colorScheme;
        final card = t.widget<Container>(
          find
              .descendant(
                of: find.byKey(const Key('dispatch-place')),
                matching: find.byType(Container),
              )
              .first,
        );
        final decoration = card.decoration! as BoxDecoration;
        expect(decoration.color, scheme.surface);
      });
    }
  });

  test('T-09: a referência aprovada é 390x812 e traz os textos da tela', () {
    final html = File(_referencia).readAsStringSync();
    expect(html, contains('390x812'));
    for (final texto in [
      'Aceite da OS',
      'Aceitar OS',
      'Recusar a OS',
      'Motivo da recusa (obrigatório)',
      'Escreva o motivo para recusar.',
      'Aguardando sua resposta',
      'Ver fila de envio',
      'Abrir no GPS',
      'Esta OS não está mais com você',
      'Não foi possível carregar a OS',
      'A OS pode ter mudado na central.',
    ]) {
      expect(html, contains(texto), reason: texto);
    }
  });
}
