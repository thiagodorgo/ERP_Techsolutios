import 'dart:async';

import 'package:erp_techsolutions_mobile/app/app.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_codec.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/unsent_provider.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/ui/web_only_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart' show loadRoboto;
import 'package:erp_techsolutions_mobile/features/repair_photos/data/repair_photos_repository.dart';
import 'package:erp_techsolutions_mobile/features/repair_photos/domain/repair_photo_models.dart';

import '../support/location_gate_test_support.dart';

// B-APP-SO-CAMPO (F1 + emenda F1-E1) — quem o servidor diz que usa só a web vê
// só `/web-only`, sem localização nova, e o que estava na fila SAI do aparelho
// pelo coordenador de verdade.

BootstrapSession _boot({bool? allowed}) {
  final s = gateSession();
  return BootstrapSession(
    activeTenant: s.activeTenant,
    enabledModules: s.enabledModules,
    permissions: s.permissions,
    user: s.user,
    mobileAppAllowed: allowed,
    screenAccess: allowed == true
        ? s.screenAccess
        : const MobileScreenAccess.closed(),
  );
}

class _Repo implements MobileBootstrapRepository {
  _Repo({this.cached, this.server, this.fail = false, this.hold});

  BootstrapSession? cached;
  final BootstrapSession? server;
  final bool fail;

  /// Servidor que ainda não respondeu: a pergunta espera aqui.
  final Completer<void>? hold;
  int fetches = 0;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    fetches++;
    await hold?.future;
    if (fail) throw Exception('sem resposta');
    cached = server!.withOwnerKey(sessionKeyOf(session!));
    return cached!;
  }

  @override
  Future<BootstrapSession?> restoreCached() async => cached;

  @override
  Future<void> cache(BootstrapSession session) async => cached = session;

  @override
  Future<void> clearCache() async => cached = null;
}

/// O "servidor" da fila de OS: aceita tudo, menos o que o teste marcar.
class _WorkOrderApi implements WorkOrderSyncBatchApi {
  _WorkOrderApi({this.refuse = const {}});

  final Set<String> refuse;
  final List<String> received = [];

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async => [
    for (final a in actions)
      () {
        received.add(a.clientActionId);
        return SyncActionResult(
          clientActionId: a.clientActionId,
          status: refuse.contains(a.clientActionId) ? 'failed' : 'processed',
          errorCode: refuse.contains(a.clientActionId) ? 'recusada' : null,
        );
      }(),
  ];
}

class _NoExpense extends SyncReplayService {
  _NoExpense(GateWorld w)
    : super(queue: w.queue, api: MockExpenseSyncBatchApi());

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async =>
      const SyncReplayResult(synced: [], failed: [], conflicts: []);
}

class _NoEvidence extends EvidenceSyncReplayService {
  _NoEvidence(GateWorld w)
    : super(queue: w.queue, api: const PendingEvidenceSyncBatchApi());

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async =>
      const SyncReplayResult(synced: [], failed: [], conflicts: []);
}

class _NoChecklist extends ChecklistSyncReplayService {
  _NoChecklist(GateWorld w)
    : super(queue: w.queue, api: MockChecklistSyncBatchApi());

  @override
  Future<SyncReplayResult> replayTenant(String tenantId) async =>
      const SyncReplayResult(synced: [], failed: [], conflicts: []);
}

SyncAction _action(String id) => SyncAction(
  clientActionId: id,
  tenantId: gateTenant,
  userId: gateUser,
  type: WorkOrderSyncActionTypes.statusUpdate,
  payload: const {
    'local_id': '11111111-2222-4333-8444-555555555555',
    'server_id': '11111111-2222-4333-8444-555555555555',
    'new_status': 'completed',
  },
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 12, 25, 8),
);

/// Posição do store de OS na lista do mundo (substituído aqui).
const _worldWorkOrderStore = 13;

class _Run {
  _Run(this.world, this.repo, this.api, this.container);

  final GateWorld world;
  final _Repo repo;
  final _WorkOrderApi api;
  final ProviderContainer container;

  Future<List<SyncAction>> left() async => [
    for (final a in await world.queue.actionsForTenant(gateTenant))
      if (a.status != SyncStatus.synced) a,
  ];
}

Future<_Run> _open(
  WidgetTester tester, {
  required _Repo repo,
  Set<String> refuse = const {},
  int queued = 2,
  bool offline = false,
  List<WorkOrderEvidence> evidence = const [],
  List<SyncAction> receipts = const [],
  List<MobileChecklistAttachmentMetadata> attachments = const [],
  List<YardEntryPhotoDraft> entryPhotos = const [],
  List<RepairPhotoDraft> repairPhotos = const [],
  String runAuthor = gateUser,
}) async {
  final world = GateWorld(accepted: true);
  world.signIn();
  for (var i = 1; i <= queued; i++) {
    await world.queue.enqueue(_action('so-campo-$i'));
  }
  for (final receipt in receipts) {
    await world.queue.enqueue(receipt);
  }
  final api = _WorkOrderApi(refuse: refuse);
  final workOrders = InMemoryWorkOrderLocalStore();
  for (final item in evidence) {
    await workOrders.saveEvidence(item);
  }
  final checklists = InMemoryChecklistLocalStore();
  if (attachments.isNotEmpty) {
    await checklists.saveRun(_checklistRun(runAuthor));
    for (final item in attachments) {
      await checklists.saveAttachment(item);
    }
  }
  final repairStore = InMemoryRepairPhotoStore();
  for (final photo in repairPhotos) {
    await repairStore.add(photo);
  }
  final photoStore = InMemoryYardEntryPhotoStore();
  for (final photo in entryPhotos) {
    await photoStore.add(photo);
  }
  final overrides = <Override>[
    yardEntryPhotoStoreProvider.overrideWithValue(photoStore),
    repairPhotoStoreProvider.overrideWithValue(repairStore),
    // A posição 1 do mundo é o bootstrap fixo: aqui ele vem do guardado, como
    // no app, ou do servidor.
    ...(world.overrides..removeAt(_worldWorkOrderStore))
      ..[1] = bootstrapSessionProvider.overrideWith((ref) async {
        // Como o real: guardado de outra pessoa não serve.
        final session = gateAuthState().session!;
        final cached = repo.cached;
        return cached != null && bootstrapBelongsTo(cached, session)
            ? cached
            : await repo.fetch(session);
      }),
    mobileBootstrapRepositoryProvider.overrideWithValue(repo),
    workOrderLocalStoreProvider.overrideWithValue(workOrders),
    checklistLocalStoreProvider.overrideWithValue(checklists),
    syncReplayServiceProvider.overrideWithValue(_NoExpense(world)),
    workOrderSyncReplayServiceProvider.overrideWithValue(
      WorkOrderSyncReplayService(queue: world.queue, api: api),
    ),
    checklistSyncReplayServiceProvider.overrideWithValue(_NoChecklist(world)),
    evidenceSyncReplayServiceProvider.overrideWithValue(_NoEvidence(world)),
    evidenceBinaryUploadServiceProvider.overrideWithValue(
      EvidenceBinaryUploadService(
        canUpload: (_) async => true,
        store: InMemoryWorkOrderLocalStore(),
        blobStore: InMemoryEvidenceBlobStore(),
        api: const PendingEvidenceUploadApi(),
      ),
    ),
  ];
  tester.view.physicalSize = const Size(1170, 2436);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  final container = ProviderContainer(overrides: overrides);
  addTearDown(container.dispose);
  if (offline) {
    container.read(networkStatusProvider.notifier).setOffline();
  }
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: const ErpMobileApp(),
    ),
  );
  for (var i = 0; i < 24; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
  await settleGate(tester, frames: 30);
  return _Run(world, repo, api, container);
}

WorkOrderEvidence _evidence(String id) => WorkOrderEvidence(
  localId: id,
  serverId: 'srv-$id',
  workOrderLocalId: '11111111-2222-4333-8444-555555555555',
  tenantId: gateTenant,
  fileName: '$id.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 3,
  captureSource: 'camera',
  syncStatus: SyncStatus.synced,
  localBlobRef: 'blob-$id',
  createdAt: DateTime.utc(2026, 12, 25, 8),
);

SyncAction _photoReceipt(WorkOrderEvidence photo, String userId) => SyncAction(
  clientActionId: photo.localId,
  tenantId: photo.tenantId,
  userId: userId,
  type: EvidenceSyncActionTypes.workOrderPhoto,
  payload: {'evidence_id': photo.serverId},
  status: SyncStatus.synced,
  createdAt: photo.createdAt,
);

Future<_Run> _openSharedDevice(WidgetTester tester) {
  final mine = _evidence('woevid-mine');
  final other = _evidence('woevid-other');
  return _open(
    tester,
    repo: _Repo(cached: _boot(allowed: false).withOwnerKey(_owner())),
    queued: 0,
    offline: true,
    evidence: [mine, other],
    receipts: [
      _photoReceipt(mine, gateUser),
      _photoReceipt(other, 'outra-pessoa'),
    ],
  );
}

MobileChecklistRun _checklistRun(String author) => MobileChecklistRun(
  localId: 'run-1',
  tenantId: gateTenant,
  checklistId: 'template-1',
  workOrderId: '11111111-2222-4333-8444-555555555555',
  schemaVersion: '1',
  status: MobileChecklistRunStatus.values.first,
  executedByUserId: author,
  startedAt: DateTime.utc(2026, 12, 25, 8),
  syncStatus: SyncStatus.synced,
  answers: const {},
);

const _attachment = MobileChecklistAttachmentMetadata(
  localId: 'clatt-1',
  runId: 'run-1',
  fieldId: 'foto',
  fileName: 'foto.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 3,
  syncStatus: SyncStatus.synced,
  localBlobRef: 'blob-clatt-1',
);

MobileChecklistAttachmentMetadata _attachmentOf(String id) =>
    MobileChecklistAttachmentMetadata(
      localId: id,
      runId: 'run-1',
      fieldId: 'foto',
      fileName: '$id.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 3,
      syncStatus: SyncStatus.synced,
      localBlobRef: 'blob-$id',
    );

SyncAction _attachReceipt(String attachmentId, String userId) => SyncAction(
  clientActionId: 'anexo-$attachmentId',
  tenantId: gateTenant,
  userId: userId,
  type: ChecklistSyncActionTypes.attachmentAttach,
  payload: {'local_att_id': attachmentId},
  status: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 12, 25, 8),
);

String _owner() => sessionKeyOf(gateAuthState().session!);

void main() {
  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  testWidgets('T1-4a com cache e rede: vai para /web-only e a fila zera sem '
      'toque nenhum', (tester) async {
    final repo = _Repo(
      cached: _boot().withOwnerKey(_owner()),
      server: _boot(allowed: false),
    );
    final run = await _open(tester, repo: repo);

    expect(gateRoute(run.container), '/web-only');
    expect(find.text('Seu perfil usa o sistema pela web'), findsOneWidget);
    // Quem é da web não vê nem toca as abas do técnico.
    expect(find.byType(MobileBottomNav), findsNothing);
    expect(repo.fetches, 1);
    expect(run.api.received, containsAll(['so-campo-1', 'so-campo-2']));
    expect(await run.left(), isEmpty);
    expect(find.text('Nada a enviar'), findsOneWidget);

    for (final route in const ['/', '/sync', '/profile', '/work-orders']) {
      await gateGo(tester, run.container, route);
      expect(gateRoute(run.container), '/web-only', reason: route);
      expect(find.byType(HomeScreen), findsNothing);
    }
  });

  testWidgets('T1-4b depois de Sair e entrar (sem cache): o bootstrap '
      'responde e a fila zera', (tester) async {
    final repo = _Repo(server: _boot(allowed: false));
    final run = await _open(tester, repo: repo);

    expect(gateRoute(run.container), '/web-only');
    expect(await run.left(), isEmpty);

    await tester.tap(find.byKey(const Key('web-only-logout')));
    await settleGate(tester);
    expect(run.world.logouts, 1);
  });

  testWidgets('T1-4c item recusado fica no aparelho, com o motivo na tela', (
    tester,
  ) async {
    final repo = _Repo(server: _boot(allowed: false));
    final run = await _open(tester, repo: repo, refuse: {'so-campo-2'});

    expect((await run.left()).map((a) => a.clientActionId), ['so-campo-2']);
    expect(find.text('1 item ainda a enviar'), findsOneWidget);
    expect(find.textContaining('Servidor recusou'), findsOneWidget);
    expect(find.byKey(const Key('web-only-send')), findsOneWidget);
  });

  testWidgets('T1-5a sem rede com recusa guardada continua em /web-only, e '
      'nada é apagado', (tester) async {
    final repo = _Repo(cached: _boot(allowed: false).withOwnerKey(_owner()));
    final run = await _open(tester, repo: repo, offline: true);

    expect(gateRoute(run.container), '/web-only');
    expect(repo.fetches, 0);
    expect(await run.left(), hasLength(2));
    expect(find.text('2 itens ainda a enviar'), findsOneWidget);
    expect(repo.cached, isNotNull);
  });

  testWidgets('T1-5b sem rede com cache antigo (sem o campo) NÃO entra: vai a '
      '/web-only e a fila não se perde', (tester) async {
    final repo = _Repo(cached: _boot().withOwnerKey(_owner()));
    final run = await _open(tester, repo: repo, offline: true);

    expect(gateRoute(run.container), '/web-only');
    expect(find.text('Seu perfil usa o sistema pela web'), findsOneWidget);
    expect(find.byType(WebOnlyScreen), findsOneWidget);
    expect(await run.left(), hasLength(2));
    expect(find.text('2 itens ainda a enviar'), findsOneWidget);
    expect(repo.fetches, 0);
  });

  testWidgets('T1-5c pergunta que falha com cache sem o campo não libera: '
      'fica em /web-only', (tester) async {
    final repo = _Repo(cached: _boot().withOwnerKey(_owner()), fail: true);
    final run = await _open(tester, repo: repo);

    expect(gateRoute(run.container), '/web-only');
    expect(find.byType(WebOnlyScreen), findsOneWidget);
  });

  testWidgets('N1 recusa guardada vale enquanto o servidor não responde, e a '
      'fila continua saindo', (tester) async {
    final hold = Completer<void>();
    final repo = _Repo(
      cached: _boot(allowed: false).withOwnerKey(_owner()),
      server: _boot(allowed: true),
      hold: hold,
    );
    final run = await _open(tester, repo: repo);

    expect(repo.fetches, 1);
    expect(gateRoute(run.container), '/web-only');
    await gateResume(tester);
    expect(run.world.telemetry.starts, 0);
    expect(await run.left(), isEmpty);

    // Só o "pode" do servidor libera.
    hold.complete();
    await settleGate(tester, frames: 30);
    expect(gateRoute(run.container), '/');
  });

  testWidgets('N1 recusa guardada continua quando a pergunta falha ou volta '
      'sem o campo', (tester) async {
    for (final fail in [true, false]) {
      final repo = _Repo(
        cached: _boot(allowed: false).withOwnerKey(_owner()),
        server: _boot(),
        fail: fail,
      );
      final run = await _open(tester, repo: repo);

      expect(gateRoute(run.container), '/web-only', reason: 'fail=$fail');
      await tester.pumpWidget(const SizedBox());
    }
  });

  testWidgets('N1 recusa de outra pessoa não vale para quem entrou', (
    tester,
  ) async {
    final repo = _Repo(
      cached: _boot(allowed: false).withOwnerKey('outra-pessoa'),
      server: _boot(allowed: true),
      hold: Completer<void>(),
    );
    final run = await _open(tester, repo: repo);

    // Sem resposta ainda, segue o caminho de sempre (aqui, o portão do GPS).
    expect(gateRoute(run.container), isNot('/web-only'));
  });

  testWidgets('N2 a contagem inclui foto da OS e foto da vistoria ainda não '
      'enviadas', (tester) async {
    final repo = _Repo(server: _boot(allowed: false));
    final run = await _open(
      tester,
      repo: repo,
      queued: 0,
      evidence: [_evidence('woevid-1')],
      attachments: [_attachment],
    );

    expect(gateRoute(run.container), '/web-only');
    expect(find.text('2 itens ainda a enviar'), findsOneWidget);
    expect(find.text('Nada a enviar'), findsNothing);
  });

  testWidgets('T-07C-03 web-only conta só a foto de OS da sessão', (
    tester,
  ) async {
    final run = await _openSharedDevice(tester);
    final pending = await run.container.read(webOnlyPendingProvider.future);
    expect(pending.actions, isEmpty);
    expect(pending.photos, 1);
    expect(find.text('1 item ainda a enviar'), findsOneWidget);
  });

  testWidgets('T-07C-03 unsent conta só a foto de OS da sessão', (
    tester,
  ) async {
    final run = await _openSharedDevice(tester);
    final pending = await run.container.read(unsentProvider(gateTenant).future);
    expect(pending.count, 1);
  });

  testWidgets('aparelho dividido: a foto da vistoria conta só para quem a '
      'anexou, e a sem dono continua contando', (tester) async {
    final run = await _open(
      tester,
      repo: _Repo(cached: _boot(allowed: false).withOwnerKey(_owner())),
      queued: 0,
      offline: true,
      attachments: [
        for (final id in ['minha', 'de-outra', 'sem-dono', 'sem-recibo'])
          _attachmentOf(id),
      ],
      receipts: [
        _attachReceipt('minha', gateUser),
        _attachReceipt('de-outra', 'outra-pessoa'),
        _attachReceipt('sem-dono', '  '),
      ],
    );
    // Sem recibo vale quem fez a vistoria, que aqui é a pessoa da sessão.
    expect((await run.container.read(webOnlyPendingProvider.future)).photos, 3);
    expect(
      (await run.container.read(unsentProvider(gateTenant).future)).count,
      3,
    );
    expect(find.text('3 itens ainda a enviar'), findsOneWidget);
  });

  testWidgets('aparelho dividido: sem recibo, a foto da vistoria de outra '
      'pessoa não conta para esta', (tester) async {
    final run = await _open(
      tester,
      repo: _Repo(cached: _boot(allowed: false).withOwnerKey(_owner())),
      queued: 0,
      offline: true,
      attachments: [_attachmentOf('antiga')],
      runAuthor: 'outra-pessoa',
    );
    expect((await run.container.read(webOnlyPendingProvider.future)).photos, 0);
    expect(
      (await run.container.read(unsentProvider(gateTenant).future)).count,
      0,
    );
  });

  testWidgets('fotos da entrada do pátio entram em "a enviar": só as desta '
      'pessoa, nesta organização, que ainda podem sair', (tester) async {
    YardEntryPhotoDraft foto(
      String chave,
      YardEntryPhotoStatus status, {
      String tenant = gateTenant,
      String user = gateUser,
      String? ref = 'evidence-blob:12345678',
    }) => YardEntryPhotoDraft(
      owner: (tenantId: tenant, userId: user),
      processId: 'processo-1',
      clientActionId: chave,
      position: 'FRONT',
      fileName: 'frente.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 2,
      sha256: '',
      capturedAt: DateTime.utc(2026, 12, 28),
      localBlobRef: ref,
      status: status,
    );
    final run = await _open(
      tester,
      repo: _Repo(cached: _boot(allowed: false).withOwnerKey(_owner())),
      queued: 0,
      offline: true,
      entryPhotos: [
        foto('a', YardEntryPhotoStatus.pending),
        foto('b', YardEntryPhotoStatus.forbidden),
        foto('c', YardEntryPhotoStatus.stored, ref: null),
        foto('d', YardEntryPhotoStatus.conflict),
        foto('e', YardEntryPhotoStatus.pending, user: 'outra-pessoa'),
        foto('f', YardEntryPhotoStatus.pending, tenant: 'outra-organizacao'),
      ],
    );
    expect((await run.container.read(webOnlyPendingProvider.future)).photos, 2);
    expect(
      (await run.container.read(unsentProvider(gateTenant).future)).count,
      2,
    );
    expect(find.text('2 itens ainda a enviar'), findsOneWidget);
  });

  testWidgets('saída conta apenas o reparo pendente da sessão', (tester) async {
    RepairPhotoDraft photo(String organization, String user) =>
        RepairPhotoDraft(
          owner: (tenantId: organization, userId: user),
          processId: 'process',
          presentationId: 'presentation',
          clientActionId: 'same-action',
          position: 'PHOTO_01',
          fileName: 'repair.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 2,
          sha256: '',
          capturedAt: DateTime.utc(2026, 12, 29),
          localBlobRef: 'evidence-blob:12345678',
        );

    final run = await _open(
      tester,
      repo: _Repo(cached: _boot(allowed: false).withOwnerKey(_owner())),
      queued: 0,
      offline: true,
      repairPhotos: [
        photo(gateTenant, gateUser),
        photo(gateTenant, 'other-user'),
        photo('other-org', gateUser),
      ],
    );
    expect((await run.container.read(webOnlyPendingProvider.future)).photos, 1);
    expect(
      (await run.container.read(unsentProvider(gateTenant).future)).count,
      1,
    );
    expect(find.text('1 item ainda a enviar'), findsOneWidget);
  });

  testWidgets('N2 recibo antigo sem dono mantém a foto de OS na contagem', (
    tester,
  ) async {
    final photo = _evidence('woevid-legacy');
    final run = await _open(
      tester,
      repo: _Repo(cached: _boot(allowed: false).withOwnerKey(_owner())),
      queued: 0,
      offline: true,
      evidence: [photo],
      receipts: [_photoReceipt(photo, '  ')],
    );
    expect((await run.container.read(webOnlyPendingProvider.future)).photos, 1);
    expect(
      (await run.container.read(unsentProvider(gateTenant).future)).count,
      1,
    );
  });

  testWidgets('N2 a foto com envio de dados ainda na fila conta uma vez só', (
    tester,
  ) async {
    final repo = _Repo(cached: _boot(allowed: false).withOwnerKey(_owner()));
    await _open(
      tester,
      repo: repo,
      queued: 1,
      offline: true,
      evidence: [_evidence('so-campo-1')],
    );

    expect(find.text('1 item ainda a enviar'), findsOneWidget);
  });

  testWidgets(
    'T1-6 em /web-only nada de localização, na entrada e no retorno',
    (tester) async {
      final repo = _Repo(server: _boot(allowed: false));
      final run = await _open(tester, repo: repo);
      final starts = run.world.telemetry.starts;
      final connects = run.world.telemetry.connects;

      await gateResume(tester);

      // Nem na entrada nem no retorno: a captura nunca começa. (O portão de
      // localização pode só consultar a permissão; ler posição é a captura.)
      expect(starts, 0);
      expect(connects, 0);
      expect(run.world.telemetry.starts, 0);
      expect(run.world.telemetry.connects, 0);
    },
  );

  testWidgets('T1-6b controle: quem usa o app captura desde a entrada e segue '
      'capturando no retorno', (tester) async {
    final repo = _Repo(server: _boot(allowed: true));
    final run = await _open(tester, repo: repo, queued: 0);
    expect(run.world.telemetry.starts, greaterThan(0));
    final connects = run.world.telemetry.connects;

    await gateResume(tester);

    expect(run.world.telemetry.isCapturing, isTrue);
    expect(run.world.telemetry.connects, greaterThan(connects));
  });

  testWidgets('T1-6c a recusa que chega com o app aberto desliga a captura, e '
      'o retorno não a religa', (tester) async {
    final repo = _Repo(
      cached: _boot().withOwnerKey(_owner()),
      server: _boot(allowed: false),
    );
    final run = await _open(tester, repo: repo, queued: 0);
    expect(run.world.telemetry.isCapturing, isFalse);
    final starts = run.world.telemetry.starts;

    await gateResume(tester);

    expect(run.world.telemetry.isCapturing, isFalse);
    expect(run.world.telemetry.starts, starts);
  });

  test('o campo sobrevive ao cache e vem da resposta do servidor', () {
    for (final allowed in [true, false, null]) {
      final decoded = BootstrapSessionCodec.decode(
        BootstrapSessionCodec.encode(_boot(allowed: allowed)),
      );
      expect(decoded.mobileAppAllowed, allowed);
    }
    Map<String, dynamic> body(Object? access) => {
      'data': {
        'feature_flags': <String, dynamic>{},
        'tenant': {'id': 't', 'name': 'T'},
        'user': {'id': 'u', 'email': 'u@exemplo.com'},
        'access': ?access,
      },
    };
    expect(
      bootstrapSessionFromJson(
        body({
          'channel': {
            'mobile_app': {'allowed': false, 'reason': 'web_only'},
          },
        }),
      ).mobileAppAllowed,
      false,
    );
    expect(bootstrapSessionFromJson(body(null)).mobileAppAllowed, isNull);
  });
}
