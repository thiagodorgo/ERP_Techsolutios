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
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/ui/web_only_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/mobile_kit.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import '../capturas/captura_helper.dart' show loadRoboto;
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
  );
}

class _Repo implements MobileBootstrapRepository {
  _Repo({this.cached, this.server, this.fail = false});

  BootstrapSession? cached;
  final BootstrapSession? server;
  final bool fail;
  int fetches = 0;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    fetches++;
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
}) async {
  final world = GateWorld(accepted: true);
  world.signIn();
  for (var i = 1; i <= queued; i++) {
    await world.queue.enqueue(_action('so-campo-$i'));
  }
  final api = _WorkOrderApi(refuse: refuse);
  final overrides = <Override>[
    // A posição 1 do mundo é o bootstrap fixo: aqui ele vem do guardado, como
    // no app, ou do servidor.
    ...world.overrides
      ..[1] = bootstrapSessionProvider.overrideWith(
        (ref) async => repo.cached ?? await repo.fetch(gateAuthState().session),
      ),
    mobileBootstrapRepositoryProvider.overrideWithValue(repo),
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

  testWidgets('T1-5b sem rede com cache antigo (sem o campo) entra como hoje', (
    tester,
  ) async {
    final repo = _Repo(cached: _boot().withOwnerKey(_owner()));
    final run = await _open(tester, repo: repo, offline: true);

    expect(gateRoute(run.container), '/');
    expect(find.byType(WebOnlyScreen), findsNothing);
  });

  testWidgets('T1-5c pergunta que falha não recusa quem não estava recusado', (
    tester,
  ) async {
    final repo = _Repo(cached: _boot().withOwnerKey(_owner()), fail: true);
    final run = await _open(tester, repo: repo);

    expect(gateRoute(run.container), '/');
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

  testWidgets('T1-6b controle: quem usa o app captura no retorno', (
    tester,
  ) async {
    final repo = _Repo(server: _boot(allowed: true));
    final run = await _open(tester, repo: repo, queued: 0);
    final starts = run.world.telemetry.starts;

    await gateResume(tester);

    expect(run.world.telemetry.starts, greaterThan(starts));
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
