import 'dart:async';

import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_interrupted_reclaim.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_reclaim_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/entry_charge_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/entry_charge_models.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/yard_processes_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

class _Online extends NetworkStatusNotifier {
  @override
  NetworkStatus build() => NetworkStatus.online;
}

class _UnavailableList extends Fake implements ChecklistRepository {}

class _Auth extends AuthNotifier {
  @override
  int epoch = 0;

  @override
  Future<AuthState> build() async => _session('a');

  AuthState _session(String user, [String token = 'token']) =>
      AuthState.forSession(
        AuthSession(
          tokens: AuthTokens(accessToken: token, expiresAt: DateTime.utc(2030)),
          user: AuthUser(
            sub: user,
            email: 'a@example.invalid',
            tenantId: _tenant,
            tenantRole: 'manager',
            tenantRoles: const ['manager'],
            permissions: const [],
            scope: 'tenant',
          ),
          sessionNonce: 'nonce',
        ),
      );

  void leave() {
    epoch++;
    state = const AsyncData(AuthState(status: AuthStatus.unauthenticated));
  }

  void enter() {
    epoch++;
    state = AsyncData(_session('a'));
  }

  void renew() {
    state = AsyncData(_session('a', 'fresh'));
  }

  void changeOwner() {
    state = AsyncData(_session('b'));
  }
}

class _Queue extends InMemorySyncQueueRepository {
  void Function()? afterSyncing;

  @override
  Future<void> update(SyncAction action) async {
    await super.update(action);
    if (action.status == SyncStatus.syncing) afterSyncing?.call();
  }
}

class _Api extends PendingEntryChargeRemoteApi {
  void Function()? onReceipt;
  final calls = <String>[];
  final registered = <String, EntryChargeReceipt>{};
  final started = Completer<void>();
  final release = Completer<void>();
  bool conflict = false;
  int reads = 0;
  final receipt = EntryChargeReceipt(
    registered: true,
    itemCount: 1,
    createdAt: DateTime.utc(2026),
  );

  @override
  Future<EntryChargeReceipt> fetchReceipt(String processId) async {
    reads++;
    onReceipt?.call();
    return receipt;
  }

  @override
  Future<EntryChargeSubmitResult> register({
    required String processId,
    required String clientActionId,
    required List<EntryChargeDraftItem> items,
  }) async {
    calls.add(clientActionId);
    if (calls.length == 1) {
      started.complete();
      await release.future;
      if (conflict) {
        throw const EntryChargeApiException(
          statusCode: 409,
          reason: 'entry_composition_already_registered',
          safeMessage: 'Já registrada.',
        );
      }
    }
    return EntryChargeSubmitResult(
      receipt: registered.putIfAbsent(clientActionId, () => receipt),
    );
  }
}

final _tenant = devBootstrapSession.activeTenant.tenantId;

void main() {
  late ProviderContainer container;
  late _Auth auth;
  late _Api api;
  late _Queue queue;
  late List<SyncAction> actions;

  // Os dois gatilhos de YardProcessesScreen leem o provider a cada chamada.
  Future<List<EntryChargeReplayOutcome>> trigger() => container
      .read(entryChargeSyncReplayServiceProvider)
      .replayTenant(_tenant);

  Future<void> prepare() async {
    auth = _Auth();
    api = _Api();
    queue = _Queue();
    container = ProviderContainer(
      overrides: [
        authStateProvider.overrideWith(() => auth),
        bootstrapSessionProvider.overrideWith((_) async => devBootstrapSession),
        networkStatusProvider.overrideWith(_Online.new),
        checklistRepositoryProvider.overrideWithValue(_UnavailableList()),
        syncQueueRepositoryProvider.overrideWithValue(queue),
        entryChargeRemoteApiProvider.overrideWithValue(api),
      ],
    );
    addTearDown(container.dispose);
    await container.read(authStateProvider.future);
    actions = [
      for (final process in ['p1', 'p2'])
        SyncActionFactory()
            .create(
              tenantId: _tenant,
              userId: 'a',
              type: EntryChargeSyncActionTypes.compositionCreate,
              payload: {
                'process_id': process,
                'items': [
                  {'service_catalog_id': 's', 'informed_quantity': '2'},
                ],
              },
            )
            .copyWith(retryCount: 2),
    ];
    for (final action in actions) {
      await queue.enqueue(action);
    }
  }

  setUp(prepare);

  for (final conflict in [true, false]) {
    test(
      'T-AE-1 Sair em voo, 409=$conflict, retoma com a mesma chave',
      () async {
        api.conflict = conflict;
        final batch = trigger();
        await api.started.future;
        auth.leave();
        api.release.complete();
        expect(await batch, isEmpty);
        expect(api.reads, 0);
        expect(api.calls, [actions.first.clientActionId]);
        expect(await queue.actionsForTenant(_tenant), actions);
        auth.enter();
        await trigger();
        expect(api.calls, [
          actions.first.clientActionId,
          ...actions.map((a) => a.clientActionId),
        ]);
        expect(
          (await queue.actionsForTenant(_tenant)).map((a) => a.status),
          everyElement(SyncStatus.synced),
        );
      },
    );
  }

  test('R-AE reinício recupera o recibo sem duplicar o encargo', () async {
    final original = actions.first;
    final serverReceipt = EntryChargeReceipt(
      registered: true,
      itemCount: 1,
      createdAt: DateTime.utc(2025),
    );
    await queue.update(original.copyWith(status: SyncStatus.syncing));
    // O POST foi aceito, mas o processo morreu antes de gravar o retorno.
    api.registered[original.clientActionId] = serverReceipt;
    await queue.update(
      actions.last.copyWith(
        status: SyncStatus.conflict,
        lastErrorCode: 'entry_composition_already_registered',
      ),
    );
    final conflict = (await queue.actionsForTenant(_tenant)).last;
    await SyncQueueReclaimService(
      queue: queue,
      expenseChannelOff: () => false,
    ).reclaimTenant(_tenant);
    api.release.complete();
    final resumed = await trigger();
    expect(api.calls, hasLength(1));
    expect(api.calls, [original.clientActionId]);
    expect(api.registered, hasLength(1));
    expect(resumed.single.receipt, same(serverReceipt));
    expect(resumed.single.action.status, SyncStatus.synced);
    expect(resumed.single.action.retryCount, original.retryCount);
    expect((await queue.actionsForTenant(_tenant)).last, conflict);
    expect(await trigger(), isEmpty);
    expect(api.calls, hasLength(1));
  });

  test('409 vivo mantém conflito e consulta o recibo', () async {
    api.conflict = true;
    api.release.complete();
    final outcomes = await trigger();
    expect(outcomes.first.action.status, SyncStatus.conflict);
    expect(outcomes.first.receipt, same(api.receipt));
    expect(api.reads, 1);
    expect(outcomes.last.action.status, SyncStatus.synced);
  });

  test('renovação durante dois gatilhos envia cada item uma vez', () async {
    final batch = trigger();
    await api.started.future;
    auth.renew();
    expect(await trigger(), isEmpty);
    api.release.complete();
    expect(await batch, hasLength(2));
    expect(api.calls, actions.map((a) => a.clientActionId));
  });

  test('troca de senha com mesmo dono interrompe só esta passada', () async {
    final batch = trigger();
    await api.started.future;
    auth.epoch++;
    final marked = (await queue.actionsForTenant(_tenant)).first;
    await queue.update(reclaimInterruptedSyncing([marked]).single);
    api.release.complete();
    expect(await batch, isEmpty);
    expect(await queue.actionsForTenant(_tenant), actions);
    expect(await trigger(), hasLength(2));
  });

  test(
    'dono diferente na mesma época interrompe sem alterar ação alheia',
    () async {
      final batch = trigger();
      await api.started.future;
      auth.changeOwner();
      final other = actions.first.copyWith(
        userId: 'b',
        status: SyncStatus.syncing,
      );
      await queue.update(other);
      api.release.complete();
      expect(await batch, isEmpty);
      expect(await queue.actionsForTenant(_tenant), [other, actions.last]);
      expect(api.calls, hasLength(1));
    },
  );
  test('Sair enquanto marca envio impede até o primeiro POST', () async {
    queue.afterSyncing = auth.leave;
    expect(await trigger(), isEmpty);
    expect(api.calls, isEmpty);
    expect(await queue.actionsForTenant(_tenant), actions);
  });

  test('Sair no GET descarta o recibo e restaura a tentativa', () async {
    api.conflict = true;
    api.onReceipt = auth.leave;
    api.release.complete();
    expect(await trigger(), isEmpty);
    expect(api.reads, 1);
    expect(api.calls, hasLength(1));
    expect(await queue.actionsForTenant(_tenant), actions);
  });

  test('outro conflito do mesmo dono é preservado', () async {
    final batch = trigger();
    await api.started.future;
    auth.leave();
    final revised = actions.first.copyWith(
      status: SyncStatus.conflict,
      lastErrorCode: 'review',
    );
    await queue.update(revised);
    api.release.complete();
    expect(await batch, isEmpty);
    expect(await queue.actionsForTenant(_tenant), [revised, actions.last]);
  });
  testWidgets('pátio: atualização e gatilho da folha compartilham a passada', (
    tester,
  ) async {
    final router = GoRouter(
      routes: [
        GoRoute(path: '/', builder: (_, _) => const YardProcessesScreen()),
      ],
    );
    addTearDown(router.dispose);
    // O container e os Completers devem nascer no relógio do tester.
    await prepare();
    await container.read(bootstrapSessionProvider.future);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pump();
    await tester.pump(yardProcessesAutoRefresh);
    expect(api.calls, [actions.first.clientActionId]);
    expect(await trigger(), isEmpty);
    auth.leave();
    api.conflict = true;
    api.release.complete();
    await tester.pump();
    expect(await queue.actionsForTenant(_tenant), actions);
    expect(api.reads, 0);
    expect(api.calls, hasLength(1));
    await tester.pumpWidget(const SizedBox.shrink());
  });
}
