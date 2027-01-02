import 'dart:async';

import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/config/app_config.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_repository.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/domain/repair_photo_models.dart';
import 'package:erp_techsolutions_mobile/shared/ui/profile_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_store.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

// ---------------------------------------------------------------------------
// Fake fixed network status notifier (overrides build to return desired status)
// ---------------------------------------------------------------------------

class _FixedNetworkStatusNotifier extends NetworkStatusNotifier {
  _FixedNetworkStatusNotifier(this._fixedStatus);
  final NetworkStatus _fixedStatus;

  @override
  NetworkStatus build() => _fixedStatus;
}

// ---------------------------------------------------------------------------
// Fake connectivity source
// ---------------------------------------------------------------------------

class _FakeConnectivitySource implements ConnectivitySource {
  _FakeConnectivitySource([NetworkStatus initial = NetworkStatus.online])
    : _current = initial;

  NetworkStatus _current;
  final _controller = StreamController<NetworkStatus>.broadcast();

  void emit(NetworkStatus status) {
    _current = status;
    _controller.add(status);
  }

  @override
  Stream<NetworkStatus> get statusStream => _controller.stream;

  @override
  Future<NetworkStatus> fetchCurrent() async => _current;

  void dispose() => _controller.close();
}

// ---------------------------------------------------------------------------
// Fake auth notifier (extends AuthNotifier so type matches overrideWith)
// ---------------------------------------------------------------------------

class _FakeAuthNotifier extends AuthNotifier {
  _FakeAuthNotifier(this._state);

  final AuthState _state;
  bool logoutCalled = false;

  @override
  Future<AuthState> build() async => _state;

  @override
  Future<void> logout() async {
    logoutCalled = true;
    state = const AsyncValue.data(
      AuthState(status: AuthStatus.unauthenticated),
    );
  }
}

// ---------------------------------------------------------------------------
// Fake replay services (prevent Drift dependency in Profile tests)
// ---------------------------------------------------------------------------

class _NullQueue implements SyncQueueRepository {
  @override
  Future<void> enqueue(SyncAction action) async {}
  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async => const [];
  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) async => const [];
  @override
  Future<void> update(SyncAction action) async {}
}

class _ProfileQueue extends _NullQueue {
  _ProfileQueue(this.actions);
  final List<SyncAction> actions;
  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) async => actions;
}

/// A leitura da fila falha, ou nunca responde.
class _BrokenQueue extends _NullQueue {
  _BrokenQueue({required this.hangs});
  final bool hangs;
  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) => hangs
      ? Completer<List<SyncAction>>().future
      : Future.error(StateError('fila ilegível'));
}

class _NoopSyncReplayService extends SyncReplayService {
  _NoopSyncReplayService()
    : super(queue: _NullQueue(), api: MockExpenseSyncBatchApi());

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async =>
      const SyncReplayResult(synced: [], failed: [], conflicts: []);
}

class _NoopChecklistSyncReplayService extends ChecklistSyncReplayService {
  _NoopChecklistSyncReplayService()
    : super(queue: _NullQueue(), api: MockChecklistSyncBatchApi());

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async =>
      const SyncReplayResult(synced: [], failed: [], conflicts: []);
}

class _NoopWorkOrderSyncReplayService extends WorkOrderSyncReplayService {
  _NoopWorkOrderSyncReplayService()
    : super(queue: _NullQueue(), api: MockWorkOrderSyncBatchApi());

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async =>
      const SyncReplayResult(synced: [], failed: [], conflicts: []);
}

class _NoopEvidenceSyncReplayService extends EvidenceSyncReplayService {
  _NoopEvidenceSyncReplayService()
    : super(queue: _NullQueue(), api: const PendingEvidenceSyncBatchApi());

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async =>
      const SyncReplayResult(synced: [], failed: [], conflicts: []);
}

class _CountingSync extends SyncReplayService {
  _CountingSync(this._onCall)
    : super(queue: _NullQueue(), api: MockExpenseSyncBatchApi());

  final void Function() _onCall;

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async {
    _onCall();
    return const SyncReplayResult(synced: [], failed: [], conflicts: []);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Not const: AuthTokens has DateTime, which cannot be const.
AuthState _authenticatedState() => AuthState(
  status: AuthStatus.authenticated,
  session: AuthSession(
    tokens: AuthTokens(
      accessToken: 'acc-test',
      expiresAt: DateTime(2099, 12, 31),
    ),
    user: const AuthUser(
      sub: 'u-test',
      email: 'tecnico@tenant.test',
      tenantId: 'tenant-demo',
      tenantRole: 'field_technician',
      tenantRoles: ['field_technician'],
      permissions: ['dashboard:read'],
      scope: 'tenant',
    ),
  ),
);

GoRouter _router() => GoRouter(
  initialLocation: '/profile',
  routes: [
    GoRoute(
      path: '/sync',
      builder: (_, _) => const Scaffold(body: Text('Envios de teste')),
    ),
    GoRoute(
      path: '/profile',
      builder: (context, state) => const ProfileScreen(),
    ),
    GoRoute(
      path: '/login',
      builder: (context, state) =>
          const Scaffold(body: Center(child: Text('Login'))),
    ),
  ],
);

/// O que a conta de envios lê no aparelho, em memória.
List<Override> get _deviceStores => [
  workOrderLocalStoreProvider.overrideWithValue(InMemoryWorkOrderLocalStore()),
  checklistLocalStoreProvider.overrideWithValue(InMemoryChecklistLocalStore()),
  expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
  yardEntryPhotoStoreProvider.overrideWithValue(InMemoryYardEntryPhotoStore()),
  evidenceBlobStoreProvider.overrideWithValue(InMemoryEvidenceBlobStore()),
];

/// Minimal overrides for ProfileScreen widget tests.
Widget _profileApp({
  AuthState? authState,
  BootstrapSession session = devBootstrapSession,
  NetworkStatus networkStatus = NetworkStatus.online,
  List<SyncAction> queued = const [],
  SyncQueueRepository? queue,
  AuthNotifier? auth,
}) {
  final state = authState ?? _authenticatedState();
  return ProviderScope(
    overrides: [
      ..._deviceStores,
      syncQueueRepositoryProvider.overrideWithValue(
        queue ?? _ProfileQueue(queued),
      ),
      repairPhotoStoreProvider.overrideWithValue(InMemoryRepairPhotoStore()),
      authStateProvider.overrideWith(() => auth ?? _FakeAuthNotifier(state)),
      bootstrapSessionProvider.overrideWith((ref) async => session),
      networkStatusProvider.overrideWith(
        () => _FixedNetworkStatusNotifier(networkStatus),
      ),
      syncReplayServiceProvider.overrideWithValue(_NoopSyncReplayService()),
      workOrderSyncReplayServiceProvider.overrideWithValue(
        _NoopWorkOrderSyncReplayService(),
      ),
      checklistSyncReplayServiceProvider.overrideWithValue(
        _NoopChecklistSyncReplayService(),
      ),
      evidenceSyncReplayServiceProvider.overrideWithValue(
        _NoopEvidenceSyncReplayService(),
      ),
      evidenceBinaryUploadServiceProvider.overrideWithValue(
        EvidenceBinaryUploadService(
          canUpload: (_) async => true,
          store: InMemoryWorkOrderLocalStore(),
          blobStore: InMemoryEvidenceBlobStore(),
          api: const PendingEvidenceUploadApi(),
        ),
      ),
    ],
    child: MaterialApp.router(routerConfig: _router()),
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

void main() {
  // ── Group 1: ManualConnectivitySource (unit) ─────────────────────────────
  group('ManualConnectivitySource', () {
    test('t01 — fetchCurrent returns initial status', () async {
      final source = _FakeConnectivitySource(NetworkStatus.offline);
      expect(await source.fetchCurrent(), NetworkStatus.offline);
      source.dispose();
    });

    test('t02 — emitting online updates stream and fetchCurrent', () async {
      final source = _FakeConnectivitySource(NetworkStatus.offline);
      final received = <NetworkStatus>[];
      final sub = source.statusStream.listen(received.add);

      source.emit(NetworkStatus.online);
      await Future.delayed(Duration.zero);

      expect(received, [NetworkStatus.online]);
      expect(await source.fetchCurrent(), NetworkStatus.online);

      await sub.cancel();
      source.dispose();
    });

    test('t03 — emitting multiple statuses delivers all in order', () async {
      final source = _FakeConnectivitySource();
      final received = <NetworkStatus>[];
      final sub = source.statusStream.listen(received.add);

      source.emit(NetworkStatus.offline);
      source.emit(NetworkStatus.checking);
      source.emit(NetworkStatus.online);
      await Future.delayed(Duration.zero);

      expect(received, [
        NetworkStatus.offline,
        NetworkStatus.checking,
        NetworkStatus.online,
      ]);

      await sub.cancel();
      source.dispose();
    });
  });

  // ── Group 2: connectivityBridgeProvider ──────────────────────────────────
  group('connectivityBridgeProvider', () {
    test(
      't04 — connectivitySourceProvider is overrideável — bridge uses fake source',
      () async {
        final fakeSource = _FakeConnectivitySource(NetworkStatus.offline);

        final container = ProviderContainer(
          overrides: [connectivitySourceProvider.overrideWithValue(fakeSource)],
        );
        addTearDown(container.dispose);

        container.read(connectivityBridgeProvider);
        await Future.delayed(Duration.zero); // fetchCurrent completes

        expect(container.read(networkStatusProvider), NetworkStatus.offline);

        fakeSource.dispose();
      },
    );

    test(
      't05 — bridge propagates stream event to networkStatusProvider',
      () async {
        final fakeSource = _FakeConnectivitySource(NetworkStatus.online);

        final container = ProviderContainer(
          overrides: [connectivitySourceProvider.overrideWithValue(fakeSource)],
        );
        addTearDown(container.dispose);

        container.read(connectivityBridgeProvider);
        await Future.delayed(Duration.zero);

        fakeSource.emit(NetworkStatus.offline);
        await Future.delayed(Duration.zero);

        expect(container.read(networkStatusProvider), NetworkStatus.offline);

        fakeSource.dispose();
      },
    );

    test(
      't06 — auto sync fires when bridge transitions offline → online',
      () async {
        int syncCount = 0;
        final fakeSource = _FakeConnectivitySource(NetworkStatus.online);

        final container = ProviderContainer(
          overrides: [
            connectivitySourceProvider.overrideWithValue(fakeSource),
            bootstrapSessionProvider.overrideWith(
              (ref) async => devBootstrapSession,
            ),
            syncReplayServiceProvider.overrideWithValue(
              _CountingSync(() => syncCount++),
            ),
            workOrderSyncReplayServiceProvider.overrideWithValue(
              _NoopWorkOrderSyncReplayService(),
            ),
            checklistSyncReplayServiceProvider.overrideWithValue(
              _NoopChecklistSyncReplayService(),
            ),
            evidenceSyncReplayServiceProvider.overrideWithValue(
              _NoopEvidenceSyncReplayService(),
            ),
            evidenceBinaryUploadServiceProvider.overrideWithValue(
              EvidenceBinaryUploadService(
                canUpload: (_) async => true,
                store: InMemoryWorkOrderLocalStore(),
                blobStore: InMemoryEvidenceBlobStore(),
                api: const PendingEvidenceUploadApi(),
              ),
            ),
          ],
        );
        addTearDown(container.dispose);

        container.read(connectivityBridgeProvider);
        container.read(autoSyncCoordinatorProvider);
        await container.read(bootstrapSessionProvider.future);

        fakeSource.emit(NetworkStatus.offline);
        await Future.delayed(Duration.zero);
        fakeSource.emit(NetworkStatus.online);
        await Future.delayed(Duration.zero);
        await Future.delayed(Duration.zero);

        expect(syncCount, greaterThan(0));

        fakeSource.dispose();
      },
    );
  });

  // ── Group 3: ProfileScreen widget tests ──────────────────────────────────
  group('ProfileScreen', () {
    testWidgets('t07 — shows email and tenant role (rotulo PT-BR)', (
      tester,
    ) async {
      await tester.pumpWidget(_profileApp());
      await tester.pumpAndSettle();
      await tester.pump();
      await tester.pumpAndSettle();

      expect(find.textContaining('tecnico@tenant.demo'), findsWidgets);
      // B-122: o papel aparece como rotulo de negocio, nunca claim tecnica.
      expect(find.textContaining('Técnico de Campo'), findsOneWidget);
      expect(find.textContaining('field_technician'), findsNothing);
    });

    testWidgets('t08 — shows tenant display name', (tester) async {
      await tester.pumpWidget(_profileApp());
      await tester.pumpAndSettle();
      await tester.pump();
      await tester.pumpAndSettle();

      expect(find.textContaining('Organização Demonstração'), findsOneWidget);
    });

    testWidgets('t09 — does NOT show technical auth mode (B-122)', (
      tester,
    ) async {
      await tester.pumpWidget(_profileApp());
      await tester.pumpAndSettle();
      await tester.pump();
      await tester.pumpAndSettle();

      expect(kIsRemoteAuth, isFalse);

      // B-122: modo de autenticacao e dado tecnico — fora do Perfil
      // (disponivel apenas em Diagnostico, dev-only).
      await tester.drag(find.byType(ListView), const Offset(0, -5000));
      await tester.pumpAndSettle();
      expect(find.textContaining('Local (desenvolvimento)'), findsNothing);
      expect(find.textContaining('Modo de autenticacao'), findsNothing);
    });

    testWidgets('t10 — Envios sem pendências com rede', (tester) async {
      final fila = <SyncAction>[];
      await tester.pumpWidget(
        _profileApp(networkStatus: NetworkStatus.online, queued: fila),
      );
      await tester.pumpAndSettle();
      await tester.pump();
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(find.text('Envios'), 200.0);
      expect(find.text('Tudo enviado'), findsOneWidget);
      expect(find.text('Online'), findsNothing);
      await tester.ensureVisible(
        find.ancestor(of: find.text('Envios'), matching: find.byType(ListTile)),
      );
      await tester.pumpAndSettle();
      await tester.tap(find.text('Envios'));
      await tester.pumpAndSettle();
      expect(find.text('Envios de teste'), findsOneWidget);
      fila.add(
        SyncAction(
          clientActionId: 'nova',
          tenantId: 'tenant-demo',
          userId: 'u-test',
          type: 'work_order.status_update',
          payload: const {},
          status: SyncStatus.pending,
          createdAt: DateTime.utc(2026),
        ),
      );
      GoRouter.of(tester.element(find.text('Envios de teste'))).pop();
      await tester.pumpAndSettle();
      expect(find.text('1 a enviar'), findsOneWidget);
    });

    testWidgets('t11 — Envios conta trabalho guardado sem rede', (
      tester,
    ) async {
      await tester.pumpWidget(
        _profileApp(
          networkStatus: NetworkStatus.offline,
          queued: [
            SyncAction(
              clientActionId: 'guardada',
              tenantId: 'tenant-demo',
              userId: 'u-test',
              type: 'work_order.status_update',
              payload: const {},
              status: SyncStatus.pending,
              createdAt: DateTime.utc(2026),
            ),
          ],
        ),
      );
      await tester.pumpAndSettle();
      await tester.pump();
      await tester.pumpAndSettle();

      await tester.scrollUntilVisible(find.text('Envios'), 200.0);
      expect(find.text('1 a enviar'), findsOneWidget);
      expect(find.text('Offline'), findsNothing);
    });

    testWidgets('t12 — does NOT render access token value', (tester) async {
      await tester.pumpWidget(_profileApp());
      await tester.pumpAndSettle();
      await tester.pump();
      await tester.pumpAndSettle();

      // Scroll through entire list to force all lazy items to build
      await tester.drag(find.byType(ListView), const Offset(0, -5000));
      await tester.pumpAndSettle();

      expect(find.textContaining('acc-test'), findsNothing);
      expect(find.textContaining('Bearer'), findsNothing);
    });

    for (final pending in [false, true]) {
      testWidgets('t13 — sair do Perfil com reparo pendente: $pending', (
        tester,
      ) async {
        final notifier = _FakeAuthNotifier(_authenticatedState());
        final repairs = InMemoryRepairPhotoStore();
        if (pending) {
          await repairs.add(
            RepairPhotoDraft(
              owner: (tenantId: 'tenant-demo', userId: 'u-test'),
              processId: 'process',
              presentationId: 'presentation',
              clientActionId: 'action',
              position: 'PHOTO_01',
              fileName: 'foto.jpg',
              mimeType: 'image/jpeg',
              sizeBytes: 2,
              sha256: '',
              capturedAt: DateTime.utc(2026, 12, 29),
              localBlobRef: 'evidence-blob:12345678',
            ),
          );
        }

        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              ..._deviceStores,
              syncQueueRepositoryProvider.overrideWithValue(_NullQueue()),
              authStateProvider.overrideWith(() => notifier),
              repairPhotoStoreProvider.overrideWithValue(repairs),
              bootstrapSessionProvider.overrideWith(
                (ref) async => devBootstrapSession,
              ),
              syncReplayServiceProvider.overrideWithValue(
                _NoopSyncReplayService(),
              ),
              workOrderSyncReplayServiceProvider.overrideWithValue(
                _NoopWorkOrderSyncReplayService(),
              ),
              checklistSyncReplayServiceProvider.overrideWithValue(
                _NoopChecklistSyncReplayService(),
              ),
              evidenceSyncReplayServiceProvider.overrideWithValue(
                _NoopEvidenceSyncReplayService(),
              ),
            ],
            child: MaterialApp.router(routerConfig: _router()),
          ),
        );
        await tester.pumpAndSettle();
        await tester.pump();
        await tester.pumpAndSettle();

        await tester.drag(find.byType(ListView), const Offset(0, -800));
        await tester.pumpAndSettle();
        await tester.ensureVisible(find.widgetWithText(FilledButton, 'Sair'));
        await tester.pumpAndSettle();
        await tester.tap(find.widgetWithText(FilledButton, 'Sair'));
        await tester.pumpAndSettle();

        if (pending) {
          expect(find.text('1 envio não subiu'), findsOneWidget);
          expect(notifier.logoutCalled, isFalse);
          await tester.tap(find.text('Cancelar'));
          await tester.pumpAndSettle();
          expect(notifier.logoutCalled, isFalse);

          await tester.tap(find.widgetWithText(FilledButton, 'Sair'));
          await tester.pumpAndSettle();
          await tester.tap(find.text('Sair mesmo assim'));
          await tester.pumpAndSettle();
        }
        expect(notifier.logoutCalled, isTrue);
        expect(
          (await repairs.loadWithFile((
            tenantId: 'tenant-demo',
            userId: 'u-test',
          ))).length,
          pending ? 1 : 0,
        );
      });
    }

    group('D-58 — sair com envios parados', () {
      Future<void> tapExit(WidgetTester t) async {
        await t.ensureVisible(find.widgetWithText(FilledButton, 'Sair'));
        await t.pump(const Duration(milliseconds: 300));
        await t.tap(find.widgetWithText(FilledButton, 'Sair'));
        await t.pump();
        await t.pump(const Duration(seconds: 6));
        await t.pump(const Duration(milliseconds: 300));
      }

      testWidgets('dois recusados avisam, e sair não apaga nada', (t) async {
        final auth = _FakeAuthNotifier(_authenticatedState());
        final fila = [
          for (final id in ['a', 'b'])
            SyncAction(
              clientActionId: id,
              tenantId: 'tenant-demo',
              userId: 'u-test',
              type: 'checklist.answer',
              payload: const {},
              status: SyncStatus.failed,
              retryCount: 5,
              createdAt: DateTime.utc(2027),
            ),
        ];
        await t.pumpWidget(_profileApp(queued: fila, auth: auth));
        await t.pumpAndSettle();
        await tapExit(t);
        expect(auth.logoutCalled, isFalse);
        expect(find.text('2 envios não subiram'), findsOneWidget);
        await t.tap(find.text('Sair mesmo assim'));
        await t.pumpAndSettle();
        expect(auth.logoutCalled, isTrue);
        expect(fila.map((a) => a.status), [
          SyncStatus.failed,
          SyncStatus.failed,
        ]);
      });

      for (final hangs in [false, true]) {
        testWidgets(
          'conta ${hangs ? 'presa' : 'com erro'} avisa e deixa sair',
          (t) async {
            final auth = _FakeAuthNotifier(_authenticatedState());
            await t.pumpWidget(
              _profileApp(
                queue: _BrokenQueue(hangs: hangs),
                auth: auth,
              ),
            );
            await t.pump();
            await t.pump(const Duration(milliseconds: 300));
            await tapExit(t);
            expect(auth.logoutCalled, isFalse);
            expect(
              find.text('Não foi possível conferir os envios'),
              findsOneWidget,
            );
            await t.tap(find.text('Sair mesmo assim'));
            await t.pump(const Duration(milliseconds: 300));
            await t.pump(const Duration(milliseconds: 300));
            expect(auth.logoutCalled, isTrue);
          },
        );
      }
    });

    testWidgets('t14 — expired session shows warning and login button', (
      tester,
    ) async {
      final expiredState = AuthState(
        status: AuthStatus.expired,
        safeError: 'Sua sessão expirou. Faça login novamente.',
      );

      await tester.pumpWidget(_profileApp(authState: expiredState));
      await tester.pumpAndSettle();

      expect(find.textContaining('Sessão expirada'), findsOneWidget);
      expect(find.textContaining('Sua sessão expirou'), findsOneWidget);
      expect(find.text('Fazer login novamente'), findsOneWidget);
      expect(find.textContaining('Bearer'), findsNothing);
    });

    testWidgets('t15 — avatar shows initials from email', (tester) async {
      await tester.pumpWidget(_profileApp());
      await tester.pumpAndSettle();
      await tester.pump();
      await tester.pumpAndSettle();

      // email = 'tecnico@tenant.test' → first part = 'tecnico' → 'TE'
      expect(find.text('TE'), findsOneWidget);
    });
  });
}
