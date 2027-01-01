import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_conflict_resolution_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_presentation.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_routing.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_resolution_side_effects.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_conflict_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

SyncAction _conflict(String id, {String type = 'work_order.status_update'}) =>
    SyncAction(
      clientActionId: id,
      tenantId: 'tenant-demo',
      userId: 'u-b122',
      type: type,
      payload: const {'local_id': 'wo-x', 'server_id': 'server-x'},
      status: SyncStatus.conflict,
      createdAt: DateTime.utc(2026, 7, 1),
      retryCount: 2,
      lastErrorCode: 'CONFLICT',
      lastSafeError: 'Conflito detectado.',
    );

Widget _wrap(InMemorySyncActionStore store) {
  final order = WorkOrder(
    localId: 'wo-x',
    serverId: 'server-x',
    tenantId: 'tenant-demo',
    code: 'OS-X',
    title: 'Atendimento',
    customerName: 'Cliente',
    serviceAddress: 'Rua Um',
    status: WorkOrderStatus.arrived,
    priority: WorkOrderPriority.normal,
    syncStatus: SyncStatus.conflict,
    createdAt: DateTime.utc(2026, 7, 1),
  );
  final orders = InMemoryWorkOrderLocalStore([order]);

  final router = GoRouter(
    initialLocation: '/sync',
    routes: [
      GoRoute(
        path: '/',
        builder: (_, _) => const Scaffold(body: Text('Início de teste')),
      ),
      GoRoute(path: '/sync', builder: (_, _) => const SyncScreen()),
    ],
  );
  return ProviderScope(
    overrides: [
      syncActionStoreProvider.overrideWithValue(store),
      currentSyncUserIdProvider.overrideWithValue('u-b122'),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      workOrderLocalStoreProvider.overrideWithValue(orders),
      workOrderConflictResolutionServiceProvider.overrideWithValue(
        WorkOrderConflictResolutionService(
          queue: PersistentSyncQueueRepository(store),
          store: orders,
          fetchServerOrder: (_) async =>
              order.copyWith(tenantId: '', status: WorkOrderStatus.dispatched),
        ),
      ),
      bootstrapSessionProvider.overrideWith((_) async => devBootstrapSession),
    ],
    child: MaterialApp.router(routerConfig: router),
  );
}

void main() {
  testWidgets(
    'aceite3 N1 Da central seleciona segundo conflito sem encerrar primeiro',
    (t) async {
      final first = _conflict('first');
      final second = _conflict('second');
      final store = InMemorySyncActionStore([first, second]);
      await t.pumpWidget(_wrap(store));
      await t.pumpAndSettle();
      final choice = find.byKey(const Key('conflict-use-server-second'));
      await t.ensureVisible(choice);
      await t.tap(choice);
      await t.pumpAndSettle();
      final actions = {for (final a in await store.load()) a.clientActionId: a};
      expect(actions['first'], first);
      expect(actions['second']!.status, SyncStatus.synced);
      expect(actions['second']!.lastErrorCode, syncServerVersionKeptErrorCode);
      expect(find.byKey(const Key('conflict-card-first')), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    },
  );

  testWidgets('L5 Envios aberto como raiz volta ao início', (t) async {
    await t.pumpWidget(_wrap(InMemorySyncActionStore()));
    await t.pumpAndSettle();
    await t.tap(find.byTooltip('Voltar'));
    await t.pumpAndSettle();
    expect(find.text('Início de teste'), findsOneWidget);
  });
  testWidgets('L5 Envios vazio não exibe blocos zerados', (t) async {
    await t.pumpWidget(_wrap(InMemorySyncActionStore()));
    await t.pumpAndSettle();
    expect(find.text('Envios'), findsOneWidget);
    expect(find.text('Tudo enviado'), findsOneWidget);
    expect(find.text('Erros'), findsNothing);
    expect(find.text('Conflitos'), findsNothing);
    expect(find.text('Enviados'), findsNothing);
    expect(find.text('Enviar agora'), findsOneWidget);
  });
  testWidgets('L5 um erro exibe só seu bloco', (t) async {
    await t.pumpWidget(
      _wrap(
        InMemorySyncActionStore([
          _conflict('erro').copyWith(status: SyncStatus.failed, retryCount: 0),
        ]),
      ),
    );
    await t.pumpAndSettle();
    expect(find.text('Erros'), findsOneWidget);
    expect(find.text('Conflitos'), findsNothing);
    expect(find.text('Enviados'), findsNothing);
    expect(find.text('1 erro'), findsOneWidget);
    expect(find.text('Não enviado'), findsOneWidget);
  });
  testWidgets('L5 três legados têm um aviso e três ações por item', (t) async {
    final store = InMemorySyncActionStore([
      for (var i = 0; i < 3; i++)
        SyncAction(
          clientActionId: 'legado-$i',
          tenantId: 'tenant-demo',
          type: InventorySyncActionTypes.materialAdd,
          payload: const {},
          status: SyncStatus.pending,
          createdAt: DateTime.utc(2026),
        ),
    ]);
    t.view.physicalSize = const Size(390, 1600);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.resetPhysicalSize);
    addTearDown(t.view.resetDevicePixelRatio);
    await t.pumpWidget(_wrap(store));
    await t.pumpAndSettle();
    expect(
      find.text('3 registros sem dono. Assuma se foi você.'),
      findsOneWidget,
    );
    for (var i = 0; i < 3; i++) {
      expect(find.byKey(Key('legacy-card-legado-$i')), findsOneWidget);
      expect(find.byKey(Key('legacy-assume-legado-$i')), findsOneWidget);
      expect(find.byKey(Key('legacy-discard-legado-$i')), findsOneWidget);
    }
    await t.tap(find.byKey(const Key('legacy-assume-legado-0')));
    await t.pumpAndSettle();
    expect((await store.load()).first.userId, 'u-b122');
    expect((await store.load()).length, 3);
  });
  // ── Group 1: resolvedor puro ─────────────────────────────────────────────
  group('B-122 resolveConflictAction', () {
    test('1. keepMine volta para pending e limpa erros/retry', () {
      final resolved = resolveConflictAction(
        _conflict('a'),
        ConflictChoice.keepMine,
      );
      expect(resolved.status, SyncStatus.pending);
      expect(resolved.retryCount, 0);
      expect(resolved.lastErrorCode, isNull);
      expect(resolved.lastSafeError, isNull);
    });

    test('2. useServer marca como synced', () {
      final resolved = resolveConflictAction(
        _conflict('a'),
        ConflictChoice.useServer,
        resolvedAt: DateTime.utc(2026, 7, 2),
      );
      expect(resolved.status, SyncStatus.synced);
      expect(resolved.processedAt, DateTime.utc(2026, 7, 2));
      expect(resolved.lastErrorCode, syncServerVersionKeptErrorCode);
    });

    test('3. acao sem conflito e retornada inalterada', () {
      final pending = _conflict('a').copyWith(status: SyncStatus.pending);
      final resolved = resolveConflictAction(pending, ConflictChoice.keepMine);
      expect(identical(resolved, pending), isTrue);
    });
  });

  test('versão do gestor segue processada e compensa material', () async {
    final before = _conflict(
      'material',
      type: InventorySyncActionTypes.materialAdd,
    ).copyWith(payload: const {'material_local_id': 'm1', 'quantity': 3});
    final after = resolveConflictAction(before, ConflictChoice.useServer);
    expect(
      presentSyncAction(after, expenseChannelOff: false),
      SyncPresentation.synced,
    );
    final counts = SyncPresentationCounts.fromActions([
      after,
    ], expenseChannelOff: false);
    expect(
      [counts.pending, counts.errors, counts.conflicts, counts.synced],
      [0, 0, 0, 1],
    );
    expect(routeOf(after), SyncActionRoute.replay);
    var compensated = 0;
    int? delta;
    SyncStatus? status;
    await SyncResolutionSideEffects(
      InMemorySyncQueueRepository(),
      materialCompensator: (a) async {
        expect(a, before);
        compensated++;
      },
      materialUpdater: (id, value, {quantityDelta}) async {
        expect(id, 'm1');
        status = value;
        delta = quantityDelta;
      },
    ).apply(before, after);
    expect(compensated, 1);
    expect(delta, -3);
    expect(status, SyncStatus.synced);
  });

  // ── Group 2: card de conflito na SyncScreen ──────────────────────────────
  group('B-122 SyncScreen conflito manual', () {
    testWidgets('4. exibe card de conflito com as duas opcoes', (t) async {
      final store = InMemorySyncActionStore([_conflict('c1')]);
      await t.pumpWidget(_wrap(store));
      await t.pumpAndSettle();

      expect(find.byKey(const Key('conflict-card-c1')), findsOneWidget);
      expect(find.text('Minha versão'), findsOneWidget);
      expect(find.text('Da central'), findsOneWidget);
    });

    testWidgets('5. "Minha versao" resolve para pending e some o card', (
      t,
    ) async {
      final store = InMemorySyncActionStore([_conflict('c1')]);
      await t.pumpWidget(_wrap(store));
      await t.pumpAndSettle();

      await t.tap(find.byKey(const Key('conflict-keep-mine-c1')));
      await t.pumpAndSettle();

      expect(find.byKey(const Key('conflict-card-c1')), findsNothing);
      final actions = await store.load();
      expect(actions.first.status, SyncStatus.pending);
    });

    testWidgets('6. "Versao do gestor" resolve para synced', (t) async {
      final store = InMemorySyncActionStore([_conflict('c1')]);
      await t.pumpWidget(_wrap(store));
      await t.pumpAndSettle();

      await t.tap(find.byKey(const Key('conflict-use-server-c1')));
      await t.pumpAndSettle();

      expect(find.byKey(const Key('conflict-card-c1')), findsNothing);
      final actions = await store.load();
      expect(actions.first.status, SyncStatus.synced);
    });
  });
}
