import 'dart:convert';
import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_codec.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/ui/checklist_run_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/erp_scaffold.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../support/location_gate_test_support.dart';

Map<String, dynamic> bootstrapPayload({Map<String, dynamic>? access}) => {
  'user': {
    'sub': 'tech',
    'email': 'tech@example.test',
    'tenantId': 'tenant',
    'tenantRole': 'field_technician',
    'tenantRoles': ['field_technician'],
  },
  'permissions': <String>[],
  'access': ?access,
};

void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));
  test('T-06 · guarda no cache o catálogo recebido na sessão', () {
    final session = bootstrapSessionFromJson(
      bootstrapPayload(
        access: {
          'channel': {
            'mobile_app': {'allowed': true},
            'tow_app': {'allowed': true},
          },
          'home': 'mobile.workOrders',
          'screens': ['mobile.workOrders'],
        },
      ),
    ).withOwnerKey('session');
    final cached = BootstrapSessionCodec.encode(session);
    expect(jsonDecode(cached)['access'], {
      'towAllowed': true,
      'home': 'mobile.workOrders',
      'screens': ['mobile.workOrders'],
    });
    expect(BootstrapSessionCodec.decode(cached), session);
  });
  test('T-06 · legado, catálogo inválido e canal negado fecham as telas', () {
    final old = bootstrapSessionFromJson(bootstrapPayload());
    expect(old.screenAccess.allowedHome, isNull);
    expect(old.screenAccess.allows(MobileScreen.workOrders), isFalse);
    for (final access in [
      {
        'channel': {
          'tow_app': {'allowed': false},
        },
        'home': 'mobile.workOrders',
        'screens': ['mobile.workOrders'],
      },
      {
        'channel': {
          'tow_app': {'allowed': true},
        },
        'home': 'mobile.workOrders',
        'screens': ['mobile.workOrders', 1],
      },
      {
        'channel': {
          'tow_app': {'allowed': true},
        },
        'home': 'mobile.workOrders',
        'screens': ['mobile.futureScreen'],
      },
    ]) {
      final session = bootstrapSessionFromJson(
        bootstrapPayload(access: access),
      );
      expect(session.screenAccess.allowedHome, isNull);
      expect(session.screenAccess.allows(MobileScreen.workOrders), isFalse);
    }
    final oldCache = jsonDecode(BootstrapSessionCodec.encode(old)) as Map;
    oldCache.remove('access');
    expect(
      BootstrapSessionCodec.decode(
        jsonEncode(oldCache),
      ).screenAccess.allowedHome,
      isNull,
    );
  });

  test('T-06 · resposta antiga e canal web não liberam telas', () async {
    final access = _screenSession([MobileScreen.workOrders]).screenAccess;
    for (final entry in <MobileAppEntry>[
      (key: 'sessao-anterior', allowed: true, access: access),
      (key: 'sessao-atual', allowed: false, access: access),
    ]) {
      final container = ProviderContainer(
        overrides: [
          sessionKeyProvider.overrideWithValue('sessao-atual'),
          appEntryProvider.overrideWith((_) => Stream.value(entry)),
        ],
      );
      addTearDown(container.dispose);
      final subscription = container.listen(appEntryProvider, (_, _) {});
      addTearDown(subscription.close);
      expect(await container.read(appEntryProvider.future), entry);
      expect(
        container
            .read(mobileScreenAccessProvider)
            .allows(MobileScreen.workOrders),
        isFalse,
      );
    }
  });

  testWidgets('T-06 · abas Início e OS seguem o mesmo catálogo', (
    tester,
  ) async {
    final allowed = _screenSession([MobileScreen.workOrders]);
    final router = GoRouter(
      routes: [
        GoRoute(
          path: '/',
          builder: (_, _) => ErpScaffold(
            body: const SizedBox(),
            permissions: allowed.permissions,
          ),
        ),
      ],
    );
    addTearDown(router.dispose);
    final access = ValueNotifier<MobileScreenAccess>(allowed.screenAccess);
    addTearDown(access.dispose);
    final selection = Provider<MobileScreenAccess>((ref) {
      void listener() => ref.invalidateSelf();
      access.addListener(listener);
      ref.onDispose(() => access.removeListener(listener));
      return access.value;
    });
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          mobileScreenAccessProvider.overrideWith(
            (ref) => ref.watch(selection),
          ),
        ],
        child: MaterialApp.router(routerConfig: router),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Início'), findsOneWidget);
    expect(find.text('OS'), findsOneWidget);

    access.value = const MobileScreenAccess.closed();
    await tester.pumpAndSettle();
    expect(find.text('Início'), findsNothing);
    expect(find.text('OS'), findsNothing);
    expect(find.text('Perfil'), findsOneWidget);
  });

  testWidgets('T-06 · revogação durante a vistoria offline preserva o envio', (
    tester,
  ) async {
    final db = AppDatabase.openInMemory();
    addTearDown(db.close);
    final world = GateWorld(accepted: true);
    final allowed = _screenSession([
      MobileScreen.workOrders,
      MobileScreen.towInspection,
    ]);
    final revoked = _screenSession([MobileScreen.workOrders]);
    final boot = _BootstrapRepository(allowed, allowed);
    final store = InMemoryChecklistLocalStore();
    final blobs = InMemoryEvidenceBlobStore();
    final batch = _ChecklistBatch();
    final checklist = ChecklistRepository(
      session: allowed,
      syncQueue: world.queue,
      actionFactory: SyncActionFactory(currentUserId: () => gateUser),
      localStore: store,
      remoteApi: PendingBackendChecklistRemoteApi(),
      blobStore: blobs,
    );
    addTearDown(checklist.dispose);
    await store.saveSchema(
      const MobileChecklistSchema(
        id: 'schema',
        checklistId: 'vistoria',
        version: '1',
        title: 'Vistoria',
        fields: [],
      ),
    );
    final draft = await checklist.getOrStartRun(
      checklistId: 'vistoria',
      workOrderId: 'os-1',
      schemaVersion: '1',
      kind: MobileChecklistRunKind.collection,
    );
    await store.saveRun(draft.copyWith(serverId: 'server-run'));
    world.signIn();
    final container = ProviderContainer(
      overrides: [
        ...world.overrides,
        appDatabaseProvider.overrideWithValue(db),
        // O teste envia à mão, para conferir a fila entre a revogação e o envio.
        autoSyncCoordinatorProvider.overrideWith(_SyncSoAMao.new),
        locationGateProvider.overrideWith(_OpenLocationGate.new),
        mobileBootstrapRepositoryProvider.overrideWithValue(boot),
        checklistRepositoryProvider.overrideWithValue(checklist),
        checklistSyncBatchApiProvider.overrideWithValue(batch),
      ],
    );
    addTearDown(container.dispose);
    final network = container.read(networkStatusProvider.notifier);
    network.setOffline();

    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: container,
        child: Consumer(
          builder: (_, ref, _) =>
              MaterialApp.router(routerConfig: ref.watch(appRouterProvider)),
        ),
      ),
    );
    await settleGate(tester);
    expect(container.read(appEntryKnownProvider), isTrue);
    await tester.pump(const Duration(milliseconds: 2300));
    await settleGate(tester);
    expect(gateRoute(container), '/');
    const inspection = '/checklists/vistoria/run?workOrderId=os-1';
    await gateGo(tester, container, inspection);
    expect(gateRoute(container), '/checklists/vistoria/run');
    expect(find.byType(ChecklistRunScreen), findsOneWidget);

    await gateGo(tester, container, '$inspection&kind=custody_yard');
    expect(gateRoute(container), '/');
    await gateGo(tester, container, inspection);
    expect(gateRoute(container), '/checklists/vistoria/run');

    await checklist.saveAnswer(
      runId: draft.localId,
      answer: MobileChecklistAnswer(
        fieldId: 'km',
        numberValue: 12345,
        answeredAt: DateTime.utc(2026, 12, 29),
      ),
    );
    final bytes = Uint8List.fromList([0, 1, 127, 255]);
    final photo = await checklist.addAttachment(
      runId: draft.localId,
      fieldId: 'foto',
      fileName: 'foto.jpg',
      mimeType: 'image/jpeg',
      bytes: bytes,
    );
    final pending = await world.queue.pendingForTenant(gateTenant);
    final ids = pending.map((action) => action.clientActionId).toSet();
    expect(ids, isNotEmpty);
    final other = pending.first.copyWith(
      clientActionId: 'different-owner',
      userId: 'other-user',
    );
    await world.queue.enqueue(other);

    boot.response = revoked;
    network.setOnline();
    await settleGate(tester);
    expect(
      container
          .read(mobileScreenAccessProvider)
          .allows(MobileScreen.towInspection),
      isFalse,
    );
    expect(gateRoute(container), '/');
    expect(find.byType(ChecklistRunScreen), findsNothing);
    await gateGo(
      tester,
      container,
      inspection,
      eachFrame: () {
        expect(find.byType(ChecklistRunScreen), findsNothing);
      },
    );
    expect(gateRoute(container), '/');
    await gateGo(tester, container, '/work-orders/os-1/execute');
    expect(gateRoute(container), '/');

    final saved = await store.loadRun(draft.localId);
    expect(saved?.answers['km']?.numberValue, 12345);
    expect(await blobs.load(photo.localBlobRef!), orderedEquals(bytes));
    expect(
      (await world.queue.pendingForTenant(
        gateTenant,
      )).map((a) => a.clientActionId),
      unorderedEquals([...ids, other.clientActionId]),
    );
    final replay = await container
        .read(checklistSyncReplayServiceProvider)
        .replayTenant(gateTenant);
    expect(replay.synced.map((a) => a.clientActionId), unorderedEquals(ids));
    expect(batch.sent, unorderedEquals(ids));
    expect(await world.queue.pendingForTenant(gateTenant), [other]);

    final upload = _ChecklistPhotoUpload();
    final uploads = await ChecklistAttachmentUploadService(
      store: store,
      blobStore: blobs,
      api: upload,
    ).uploadTenant(gateTenant);
    expect(uploads.uploaded.single.localId, photo.localId);
    expect(upload.requests.single.bytes, orderedEquals(bytes));
    expect(await blobs.load(photo.localBlobRef!), isNull);
  });
}

BootstrapSession _screenSession(List<MobileScreen> screens) {
  final fixture = gateSession();
  return BootstrapSession(
    activeTenant: fixture.activeTenant,
    user: fixture.user,
    enabledModules: fixture.enabledModules,
    permissions: fixture.permissions,
    mobileAppAllowed: true,
    screenAccess: MobileScreenAccess.fromFields(
      towAllowed: true,
      home: MobileScreen.workOrders.id,
      screens: screens.map((screen) => screen.id).toList(),
    ),
  ).withOwnerKey(sessionKeyOf(gateAuthState().session!));
}

class _BootstrapRepository implements MobileBootstrapRepository {
  _BootstrapRepository(this.cached, this.response);
  BootstrapSession? cached;
  BootstrapSession response;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    final latest = response;
    await cache(latest);
    return latest;
  }

  @override
  Future<BootstrapSession?> restoreCached() async => cached;

  @override
  Future<void> cache(BootstrapSession session) async => cached = session;

  @override
  Future<void> clearCache() async => cached = null;
}

class _ChecklistBatch implements ChecklistSyncBatchApi {
  final sent = <String>[];

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async => [
    for (final action in actions)
      SyncActionResult(
        clientActionId: _record(action.clientActionId),
        status: 'processed',
      ),
  ];

  String _record(String id) {
    sent.add(id);
    return id;
  }
}

class _ChecklistPhotoUpload implements ChecklistAttachmentUploadApi {
  final requests = <ChecklistAttachmentUploadRequest>[];

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async {
    requests.add(request);
    return const ChecklistAttachmentUploadResponse(
      attachmentId: 'server-photo',
      status: 'stored',
    );
  }
}

class _SyncSoAMao extends AutoSyncCoordinator {
  @override
  AutoSyncState build() => const AutoSyncState();

  @override
  Future<void> syncAutomatic() async {}

  @override
  Future<void> syncIfPending({
    bool positions = true,
    bool tired = false,
  }) async {}
}

class _OpenLocationGate extends LocationGateNotifier {
  @override
  LocationGateState build() =>
      const LocationGateState(status: LocationGateStatus.aberto, applies: true);

  @override
  Future<void> recheck() async {}
}
