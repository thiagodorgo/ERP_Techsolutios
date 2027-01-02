// As fotos da chegada não ficam presas no aparelho: saem logo depois de tiradas,
// uma falha não segura as outras, e Envios conta todas.
import 'dart:async';
import 'dart:typed_data';

import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/auto_sync_coordinator.dart';
import 'package:erp_techsolutions_mobile/core/sync/pending_count_provider.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_access.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_arrival_photos_screen.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/sync_screen.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_sync_service.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

import '../support/location_gate_test_support.dart';

class _Api implements YardEntryPhotoApi {
  final sent = <String>[];
  final failing = <String>{};
  Completer<void>? hold;

  @override
  Future<YardInspectionPhotos> fetchInspection(String processId) async =>
      (exists: true, storedPositions: const <String>{});

  @override
  Future<void> openInspection(String processId, DateTime inspectedAt) async {}

  @override
  Future<String> upload(YardEntryPhotoDraft draft, Uint8List bytes) async {
    await hold?.future;
    if (failing.contains(draft.position)) throw const ApiNetworkError();
    sent.add(draft.position);
    return 'stored';
  }
}

/// O envio das posições fora do ar.
class _Positions implements TelemetrySyncService {
  @override
  Future<TelemetryFlushSummary> flushTenant(String tenantId) async =>
      const TelemetryFlushSummary(failed: 1);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// A lista e as fotos da chegada como a fila do aparelho as vê agora.
class _Yard extends YardOperationBackend {
  _Yard(this.pending);
  final Future<int> Function() pending;

  @override
  bool get onlineOnly => false;
  @override
  bool get supportsArrivalPhotos => true;

  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async => YardOperationPage([
    YardProcessItem(
      processId: 'processo-1',
      vehiclePlate: 'ABC1D23',
      yardName: 'Pátio Sul',
      status: 'RECEPTION',
      awaitingSend: await pending() > 0,
    ),
  ]);

  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async => YardArrivalPhotos(
    requirements: const [YardPhotoRequirement(position: 'P1', label: 'Frente')],
    photos: [
      YardArrivalPhoto(
        position: 'P1',
        status: await pending() > 0 ? 'Aguardando envio' : 'Enviada',
      ),
    ],
  );

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// A passada das OS, que o teste pode prender ou fazer falhar.
class _WorkOrders extends WorkOrderSyncReplayService {
  _WorkOrders(GateWorld w, this.run)
    : super(queue: w.queue, api: const PendingBackendWorkOrderSyncBatchApi());
  final Future<void> Function() run;

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async {
    await run();
    return const SyncReplayResult(synced: [], failed: [], conflicts: []);
  }
}

class _Phone {
  _Phone() {
    world.auth.complete(gateAuthState());
    world.bootstrap.complete(
      BootstrapSession(
        mobileAppAllowed: true,
        screenAccess: const MobileScreenAccess.closed(),
        activeTenant: gateSession().activeTenant,
        enabledModules: const [],
        permissions: PermissionSet({
          'impound:read',
          'impound:record_entry_inspection',
        }),
        user: gateSession().user,
      ),
    );
    addTearDown(db.close);
  }

  final world = GateWorld(accepted: true, send: false);
  final db = AppDatabase(NativeDatabase.memory());
  final api = _Api();
  final store = InMemoryYardEntryPhotoStore();
  final blobs = InMemoryEvidenceBlobStore();
  Future<void> Function() workOrders = () async {};

  List<Override> get overrides => [
    appDatabaseProvider.overrideWithValue(db),
    yardEntryPhotoStoreProvider.overrideWithValue(store),
    yardEntryPhotoApiProvider.overrideWithValue(api),
    evidenceBlobStoreProvider.overrideWithValue(blobs),
    checklistLocalStoreProvider.overrideWithValue(
      InMemoryChecklistLocalStore(),
    ),
    workOrderSyncReplayServiceProvider.overrideWithValue(
      _WorkOrders(world, () => workOrders()),
    ),
    appEntryKnownProvider.overrideWithValue(true),
    appWebOnlyProvider.overrideWithValue(false),
    mobileScreenAccessProvider.overrideWithValue(
      const MobileScreenAccess.closed(),
    ),
    yardOperationAccessProvider.overrideWithValue(
      const YardOperationAccess(enabled: true),
    ),
  ];

  Future<ProviderContainer> container({List<Override> extra = const []}) async {
    final c = ProviderContainer(
      overrides: [...world.overrides, ...overrides, ...extra],
    );
    addTearDown(c.dispose);
    await c.read(authStateProvider.future);
    await c.read(bootstrapSessionProvider.future);
    c.listen(autoSyncCoordinatorProvider, (_, _) {});
    return c;
  }

  static EvidencePickerResult image() => EvidencePickerResult(
    fileName: 'foto.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 2,
    captureSource: EvidenceCaptureSource.camera,
    bytes: Uint8List.fromList([1, 2]),
  );

  Future<void> shoot(ProviderContainer c, String position) => c
      .read(yardOperationBackendProvider)
      .saveArrivalPhoto(
        processId: 'processo-1',
        position: position,
        clientActionId: position,
        picked: image(),
      );

  Future<void> keep(ProviderContainer c, Iterable<int> positions) async {
    for (final i in positions) {
      await c
          .read(yardEntryPhotoServiceProvider)
          .capture(processId: 'processo-1', position: 'P$i', picked: image());
    }
  }
}

Future<void> _settle() async {
  for (var i = 0; i < 60; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

List<String> _positions(int from, int to) => [
  for (var i = from; i <= to; i++) 'P$i',
];

void main() {
  test('a foto sai logo depois de tirada, sem esperar outro toque', () async {
    final phone = _Phone();
    final c = await phone.container();
    await phone.shoot(c, 'P1');
    await _settle();
    expect(phone.api.sent, ['P1']);
  });

  test('as fotos tiradas durante um envio demorado saem ao fim dele', () async {
    final phone = _Phone();
    final c = await phone.container();
    final slow = Completer<void>();
    phone.workOrders = () => slow.future;
    final pass = c.read(autoSyncCoordinatorProvider.notifier).syncAutomatic();
    await _settle();
    for (final position in _positions(1, 9)) {
      await phone.shoot(c, position);
    }
    expect(phone.api.sent, isEmpty);
    slow.complete();
    await pass;
    await _settle();
    expect(phone.api.sent, _positions(1, 9));
    expect(await c.read(pendingCountForActiveSessionProvider.future), 0);
  });

  test('a falha da 3ª foto não segura as outras 8, e ela sai na próxima '
      'tentativa sem perder o arquivo', () async {
    final phone = _Phone();
    final c = await phone.container();
    final sync = c.read(autoSyncCoordinatorProvider.notifier);
    await phone.keep(c, [for (var i = 1; i <= 11; i++) i]);
    phone.api.failing.add('P3');
    await sync.syncIfPending();
    expect(phone.api.sent, [..._positions(1, 2), ..._positions(4, 11)]);
    final stuck = (await phone.store.loadWithFile((
      tenantId: gateTenant,
      userId: gateUser,
    ))).single;
    expect(stuck.position, 'P3');
    expect(stuck.status, YardEntryPhotoStatus.pending);
    expect(await phone.blobs.load(stuck.localBlobRef!), isNotNull);

    phone.api.failing.clear();
    await sync.syncIfPending();
    expect(phone.api.sent.last, 'P3');
    expect(await phone.blobs.load(stuck.localBlobRef!), isNull);
  });

  test(
    'sem servidor, a passada para na segunda falha seguida e guarda tudo',
    () async {
      final phone = _Phone();
      final c = await phone.container();
      await phone.keep(c, [1, 2, 3, 4]);
      phone.api.failing.addAll(_positions(1, 4));
      await c.read(autoSyncCoordinatorProvider.notifier).syncIfPending();
      final drafts = await phone.store.loadWithFile((
        tenantId: gateTenant,
        userId: gateUser,
      ));
      expect(drafts, hasLength(4));
      expect(drafts.where((draft) => draft.attempts > 0), hasLength(2));
    },
  );

  test('a falha no envio das OS não segura as fotos', () async {
    final phone = _Phone();
    final c = await phone.container();
    phone.workOrders = () => throw const ApiNetworkError();
    await phone.keep(c, [1, 2]);
    await c.read(autoSyncCoordinatorProvider.notifier).syncIfPending();
    expect(phone.api.sent, _positions(1, 2));
  });

  test('a espera do envio das posições não segura as fotos', () async {
    final phone = _Phone();
    final c = await phone.container(
      extra: [telemetrySyncServiceProvider.overrideWithValue(_Positions())],
    );
    final sync = c.read(autoSyncCoordinatorProvider.notifier);
    await sync.syncAutomatic();
    await phone.keep(c, [1, 2]);
    await sync.syncIfPending();
    expect(phone.api.sent, _positions(1, 2));
  });

  test('a troca de organização não espera a fila inteira de fotos', () async {
    final phone = _Phone();
    final c = await phone.container();
    final sync = c.read(autoSyncCoordinatorProvider.notifier);
    await phone.keep(c, [1, 2, 3]);
    final hold = phone.api.hold = Completer<void>();
    final pass = sync.syncIfPending();
    await _settle();
    final held = sync.holdForSessionChange();
    hold.complete();
    expect(await held, isTrue);
    await pass;
    expect(phone.api.sent, ['P1']);
    sync.releaseAfterSessionChange();
    await sync.syncIfPending();
    expect(phone.api.sent, _positions(1, 3));
  });

  test('9 fotos presas contam 9 em Envios', () async {
    final phone = _Phone();
    final c = await phone.container();
    await phone.keep(c, [for (var i = 1; i <= 9; i++) i]);
    expect(await c.read(pendingCountForActiveSessionProvider.future), 9);
  });

  testWidgets('a tela Envios mostra as 9 fotos e não diz "Tudo enviado"', (
    tester,
  ) async {
    final phone = _Phone();
    final c = await phone.container();
    await phone.keep(c, [for (var i = 1; i <= 9; i++) i]);
    await tester.pumpWidget(
      UncontrolledProviderScope(
        container: c,
        child: const MaterialApp(home: SyncScreen()),
      ),
    );
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 20));
    }
    expect(find.text('Fotos da chegada'), findsOneWidget);
    expect(find.text('9 a enviar'), findsOneWidget);
    expect(find.text('Tudo enviado'), findsNothing);
  });

  testWidgets('foto que já falhou muitas vezes sai quando o app volta', (
    tester,
  ) async {
    final phone = _Phone();
    final c = await pumpGateApp(
      tester,
      phone.world,
      extraOverrides: phone.overrides,
    );
    await phone.keep(c, [1]);
    phone.api.failing.add('P1');
    for (var i = 0; i < 6; i++) {
      await tester.pump(const Duration(minutes: 1));
      await settleGate(tester);
    }
    expect(phone.api.sent, isEmpty);
    phone.api.failing.clear();
    gateLifecycle(tester, AppLifecycleState.paused);
    await tester.pump();
    await gateResume(tester);
    expect(phone.api.sent, ['P1']);
  });

  testWidgets('a câmera em cima do app não desliga o envio de cada minuto', (
    tester,
  ) async {
    final phone = _Phone();
    final c = await pumpGateApp(
      tester,
      phone.world,
      extraOverrides: phone.overrides,
    );
    for (var i = 1; i <= 3; i++) {
      gateLifecycle(tester, AppLifecycleState.inactive);
      gateLifecycle(tester, AppLifecycleState.paused);
      await tester.pump(const Duration(seconds: 15));
      await gateResume(tester);
      await phone.keep(c, [i]);
    }
    await tester.pump(const Duration(minutes: 1));
    await settleGate(tester);
    expect(phone.api.sent, _positions(1, 3));
  });

  testWidgets('a lista e as fotos releem a situação quando o envio termina', (
    tester,
  ) async {
    final phone = _Phone();
    late final ProviderContainer c;
    final yard = _Yard(
      () => c.read(yardEntryPhotoServiceProvider).pendingCount(gateTenant),
    );
    c = await phone.container(
      extra: [yardOperationBackendProvider.overrideWithValue(yard)],
    );
    await phone.keep(c, [1]);
    Future<void> frames() async {
      for (var i = 0; i < 10; i++) {
        await tester.pump(const Duration(milliseconds: 20));
      }
    }

    for (final screen in [
      const YardOperationHomeScreen(),
      YardArrivalPhotosScreen(processId: 'processo-1', backend: yard),
    ]) {
      await phone.keep(c, [1]);
      await tester.pumpWidget(
        UncontrolledProviderScope(
          container: c,
          child: MaterialApp(key: UniqueKey(), home: screen),
        ),
      );
      await frames();
      expect(find.textContaining('Aguardando envio'), findsOneWidget);
      await c.read(autoSyncCoordinatorProvider.notifier).syncIfPending();
      await frames();
      expect(find.textContaining('Aguardando envio'), findsNothing);
    }
  });
}
