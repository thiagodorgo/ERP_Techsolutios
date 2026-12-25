import 'dart:io';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_user_scope.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_test/flutter_test.dart';

// B-FOTO-PRESA (#1165) — a janela "aceite persistido → mapeamento da foto"
// (sync_replay_service.dart 1445→1449). Se o app morre (ou o passo erra) depois
// de gravar o aceite da criação e antes de ligar `work_order_id` na foto, a
// criação fica `synced` (nunca volta a `pending`) e a foto fica presa para
// sempre. O conserto: no início de cada sincronização, toda criação já aceita
// com resultado conhecido religa as fotos que ainda não têm OS. Repetir não
// muda nada, não troca dono e não mistura OS.

WorkOrder _order(String localId) => WorkOrder(
  localId: localId,
  serverId: null,
  tenantId: 'org',
  code: 'OS-$localId',
  title: 't',
  customerName: 'c',
  serviceAddress: 'r',
  status: WorkOrderStatus.scheduled,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 11),
);

SyncAction _criacao({
  String id = 'create-1',
  String localId = 'wo-1',
  String? userId = 'u',
  SyncStatus status = SyncStatus.pending,
  String? resultRef,
}) => SyncAction(
  clientActionId: id,
  tenantId: 'org',
  userId: userId,
  type: WorkOrderSyncActionTypes.create,
  payload: {'local_id': localId, 'title': 't', 'result_ref': ?resultRef},
  status: status,
  createdAt: DateTime.utc(2026, 6, 11),
);

// Foto NOVA: carrega `local_id` (a OS que a dona) e `local_evidence_id`.
SyncAction _fotoNova({
  String id = 'ev-1',
  String localId = 'wo-1',
  String? userId = 'u',
}) => SyncAction(
  clientActionId: id,
  tenantId: 'org',
  userId: userId,
  type: EvidenceSyncActionTypes.workOrderPhoto,
  payload: {
    'local_id': localId,
    'local_evidence_id': id,
    'kind': 'photo',
    'file_name': 'f.jpg',
    'content_type': 'image/jpeg',
    'size_bytes': 4,
  },
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 11),
);

// Foto ANTIGA: sem dono e sem `local_id` (só `local_evidence_id`, resolvido pelo store).
SyncAction _fotoAntiga({String id = 'ev-1'}) => SyncAction(
  clientActionId: id,
  tenantId: 'org',
  userId: null,
  type: EvidenceSyncActionTypes.workOrderPhoto,
  payload: {
    'local_evidence_id': id,
    'kind': 'photo',
    'file_name': 'f.jpg',
    'content_type': 'image/jpeg',
    'size_bytes': 4,
  },
  status: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 11),
);

CaptureWorkOrderBatchApi _apiOk() => CaptureWorkOrderBatchApi(
  (batch) => [
    for (final a in batch)
      SyncActionResult(
        clientActionId: a.clientActionId,
        status: 'processed',
        resultRef: 'srv-${a.payload['local_id']}',
      ),
  ],
);

UserScopedSyncQueueRepository _escopada(
  InMemorySyncQueueRepository raw,
  String uid,
) => UserScopedSyncQueueRepository(queue: raw, currentUserId: () => uid);

/// Fila que aceita passar as leituras/gravações à [inner], mas lança [failure]
/// na PRIMEIRA gravação que casa com [trigger] — o proxy do processo morto (ou
/// do passo que erra) entre o aceite (gravado) e a gravação da foto mapeada.
class _InterruptQueue implements SyncQueueRepository {
  _InterruptQueue(this._inner, {required this.trigger, required this.failure});

  final SyncQueueRepository _inner;
  final bool Function(SyncAction action) trigger;
  final Object Function() failure;
  bool _spent = false;

  @override
  Future<void> enqueue(SyncAction action) => _inner.enqueue(action);

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) =>
      _inner.pendingForTenant(tenantId);

  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) =>
      _inner.actionsForTenant(tenantId);

  @override
  Future<void> update(SyncAction action) async {
    if (!_spent && trigger(action)) {
      _spent = true;
      throw failure();
    }
    await _inner.update(action);
  }
}

WorkOrderSyncReplayService _servico({
  required SyncQueueRepository queue,
  required InMemoryWorkOrderLocalStore store,
  Future<String?> Function(String localEvidenceId)? resolver,
}) => WorkOrderSyncReplayService(
  queue: queue,
  api: _apiOk(),
  entityUpdater: buildWorkOrderSyncEntityUpdater(store, queue: queue),
  canRecoverCreation: (action) => action.userId == 'u',
  evidenceLocalResolver:
      resolver ??
      ((localEvidenceId) async =>
          (await store.findEvidence(localEvidenceId))?.workOrderLocalId),
);

Future<SyncAction> _acao(InMemorySyncQueueRepository raw, String id) async =>
    (await raw.actionsForTenant(
      'org',
    )).singleWhere((a) => a.clientActionId == id);

class _ListaRemota implements WorkOrderRemoteApi {
  @override
  Future<List<WorkOrder>> fetchWorkOrders({String? tenantId}) async => [
    _order(
      'remota',
    ).copyWith(serverId: 'srv-wo-1', syncStatus: SyncStatus.synced),
  ];
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError();
}

const _sessao = BootstrapSession(
  activeTenant: TenantContext(tenantId: 'org', displayName: 'Organização'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read'}),
);

void main() {
  group('B-FOTO-PRESA — a passada seguinte religa a foto presa', () {
    for (final bad in [
      _criacao(
        status: SyncStatus.synced,
        resultRef: 'srv-outra-os',
      ).copyWith(lastErrorCode: 'DISCARDED_BY_TECHNICIAN'),
      _criacao(status: SyncStatus.synced, resultRef: 'wo-local-falso'),
    ]) {
      test(
        'não religa foto com criação descartada ou referência local: ${bad.lastErrorCode ?? bad.payload['result_ref']}',
        () async {
          final raw = InMemorySyncQueueRepository();
          final store = InMemoryWorkOrderLocalStore([_order('wo-1')]);
          await raw.enqueue(bad);
          await raw.enqueue(_fotoNova());
          await _servico(
            queue: _escopada(raw, 'u'),
            store: store,
          ).replayTenant('org');
          expect((await _acao(raw, 'ev-1')).payload['work_order_id'], isNull);
          expect((await store.loadWorkOrders()).single.serverId, isNull);
        },
      );
    }
    test(
      'aceite com referência local não confirma criação nem vincula foto',
      () async {
        final raw = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore([_order('wo-1')]);
        await raw.enqueue(_criacao());
        await raw.enqueue(_fotoNova());
        final queue = _escopada(raw, 'u');
        final service = WorkOrderSyncReplayService(
          queue: queue,
          api: CaptureWorkOrderBatchApi(
            (batch) => [
              for (final a in batch)
                SyncActionResult(
                  clientActionId: a.clientActionId,
                  status: 'processed',
                  resultRef: 'wo-local-falso',
                ),
            ],
          ),
          entityUpdater: buildWorkOrderSyncEntityUpdater(store, queue: queue),
          canRecoverCreation: (a) => a.userId == 'u',
        );
        await service.replayTenant('org');
        expect((await _acao(raw, 'create-1')).status, SyncStatus.failed);
        expect((await _acao(raw, 'ev-1')).payload['work_order_id'], isNull);
        expect((await store.loadWorkOrders()).single.serverId, isNull);
      },
    );
    test(
      'interrupção após aceite persiste e religa somente foto correta ao reabrir SQLite',
      () async {
        final directory = await Directory.systemTemp.createTemp(
          'campo-reaberto-',
        );
        final file = File(
          '${directory.path}${Platform.pathSeparator}app.sqlite',
        );
        final firstDb = AppDatabase(NativeDatabase(file));
        final firstStore = DriftWorkOrderLocalStore(firstDb);
        final firstRaw = PersistentSyncQueueRepository(
          DriftSyncActionStore(firstDb),
        );
        final firstQueue = UserScopedSyncQueueRepository(
          queue: firstRaw,
          currentUserId: () => 'u',
        );
        await firstStore.saveWorkOrder(_order('wo-1'));
        await firstRaw.enqueue(_criacao());
        await firstRaw.enqueue(_fotoNova());
        await firstRaw.enqueue(_fotoNova(id: 'foto-outra-os', localId: 'wo-2'));
        final interrupt = _InterruptQueue(
          firstQueue,
          trigger: (a) =>
              a.clientActionId == 'ev-1' && a.payload['work_order_id'] != null,
          failure: () => StateError('interrupção após aceite'),
        );
        await expectLater(
          WorkOrderSyncReplayService(
            queue: interrupt,
            api: _apiOk(),
            entityUpdater: buildWorkOrderSyncEntityUpdater(
              firstStore,
              queue: firstQueue,
            ),
            canRecoverCreation: (a) => a.userId == 'u',
          ).replayTenant('org'),
          throwsStateError,
        );
        final before = await firstRaw.actionsForTenant('org');
        expect(
          before.singleWhere((a) => a.clientActionId == 'create-1').status,
          SyncStatus.synced,
        );
        expect(
          before
              .singleWhere((a) => a.clientActionId == 'ev-1')
              .payload['work_order_id'],
          isNull,
        );
        await firstDb.close();

        final secondDb = AppDatabase(NativeDatabase(file));
        addTearDown(secondDb.close);
        final secondStore = DriftWorkOrderLocalStore(secondDb);
        final secondRaw = PersistentSyncQueueRepository(
          DriftSyncActionStore(secondDb),
        );
        final secondQueue = UserScopedSyncQueueRepository(
          queue: secondRaw,
          currentUserId: () => 'u',
        );
        final resumed = WorkOrderSyncReplayService(
          queue: secondQueue,
          api: _apiOk(),
          entityUpdater: buildWorkOrderSyncEntityUpdater(
            secondStore,
            queue: secondQueue,
          ),
          canRecoverCreation: (a) => a.userId == 'u',
        );
        await resumed.replayTenant('org');
        await resumed.replayTenant('org');
        final actions = await secondRaw.actionsForTenant('org');
        expect(
          actions.where((a) => a.clientActionId == 'create-1'),
          hasLength(1),
        );
        expect(
          actions
              .singleWhere((a) => a.clientActionId == 'ev-1')
              .payload['work_order_id'],
          'srv-wo-1',
        );
        expect(
          actions
              .singleWhere((a) => a.clientActionId == 'foto-outra-os')
              .payload['work_order_id'],
          isNull,
        );
        expect(
          (await secondStore.loadWorkOrders()).single.serverId,
          'srv-wo-1',
        );
        expect(
          (await secondStore.loadWorkOrders()).single.syncStatus,
          SyncStatus.synced,
        );
      },
    );

    test('recuperação liga o id sem apagar conflito local anterior', () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([
        _order('wo-1').copyWith(syncStatus: SyncStatus.conflict),
      ]);
      await raw.enqueue(
        _criacao(status: SyncStatus.synced, resultRef: 'srv-wo-1'),
      );
      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');
      final row = (await store.loadWorkOrders()).single;
      expect(row.serverId, 'srv-wo-1');
      expect(row.syncStatus, SyncStatus.conflict);
    });

    test('OS recuperada não duplica na atualização remota repetida', () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([_order('wo-1')]);
      await raw.enqueue(
        _criacao(status: SyncStatus.synced, resultRef: 'srv-wo-1'),
      );
      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');
      final repository = WorkOrderRepository(
        session: _sessao,
        syncQueue: raw,
        actionFactory: SyncActionFactory(),
        localStore: store,
        remoteApi: _ListaRemota(),
        allowSeedOrders: false,
      );
      expect(await repository.refresh(), WorkOrderPullOutcome.success);
      expect(await repository.refresh(), WorkOrderPullOutcome.success);
      final orders = await store.loadWorkOrders();
      expect(orders, hasLength(1));
      expect(orders.single.localId, 'wo-1');
      expect(orders.single.serverId, 'srv-wo-1');
    });

    test(
      'não recupera OS do outro dono nem apaga conflito posterior',
      () async {
        final raw = InMemorySyncQueueRepository();
        final store = InMemoryWorkOrderLocalStore([
          _order('wo-1').copyWith(syncStatus: SyncStatus.conflict),
          _order('wo-2'),
        ]);
        await raw.enqueue(
          _criacao(status: SyncStatus.synced, resultRef: 'srv-wo-1'),
        );
        await raw.enqueue(
          _criacao(
            id: 'create-2',
            localId: 'wo-2',
            userId: 'outro',
            status: SyncStatus.synced,
            resultRef: 'srv-wo-2',
          ),
        );
        await raw.enqueue(
          SyncAction(
            clientActionId: 'posterior',
            tenantId: 'org',
            userId: 'u',
            type: WorkOrderSyncActionTypes.statusUpdate,
            payload: const {'local_id': 'wo-1'},
            status: SyncStatus.conflict,
            createdAt: DateTime.utc(2026, 6, 11),
          ),
        );
        await _servico(
          queue: _escopada(raw, 'u'),
          store: store,
        ).replayTenant('org');
        final orders = await store.loadWorkOrders();
        final minha = orders.singleWhere((o) => o.localId == 'wo-1');
        final outra = orders.singleWhere((o) => o.localId == 'wo-2');
        expect(minha.serverId, 'srv-wo-1');
        expect(minha.syncStatus, SyncStatus.conflict);
        expect(outra.serverId, isNull);
      },
    );

    test('foto NOVA · app fechou no meio: o aceite fica gravado, a foto não, e '
        'a sincronização seguinte religa', () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([_order('wo-1')]);
      await raw.enqueue(_criacao());
      await raw.enqueue(_fotoNova());

      // Passada 1: a criação é aceita e gravada `synced`; o processo morre na
      // gravação da foto mapeada (único passo que faltava do mapeamento).
      final interrupt = _InterruptQueue(
        _escopada(raw, 'u'),
        trigger: (a) => a.type == EvidenceSyncActionTypes.workOrderPhoto,
        failure: () => StateError('processo morreu no meio do mapeamento'),
      );
      Object? erro1;
      try {
        await _servico(queue: interrupt, store: store).replayTenant('org');
      } catch (e) {
        erro1 = e;
      }
      expect(
        (await _acao(raw, 'create-1')).status,
        SyncStatus.synced,
        reason: 'o aceite foi persistido antes da morte (erro1=$erro1)',
      );
      expect((await _acao(raw, 'ev-1')).payload['work_order_id'], isNull);

      // Passada 2: app reaberto, tudo saudável.
      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');

      final foto = await _acao(raw, 'ev-1');
      expect(foto.payload['work_order_id'], 'srv-wo-1');
      final original = (await store.loadWorkOrders()).singleWhere(
        (o) => o.localId == 'wo-1',
      );
      expect(
        original.serverId,
        'srv-wo-1',
        reason: 'retomada também deve ligar a própria OS aceita',
      );
      expect(original.syncStatus, SyncStatus.synced);

      expect(foto.userId, 'u', reason: 'a religação não troca o dono');
      expect(b104EvidenceActionReadyForBackend(foto), isTrue);
    });

    test('foto ANTIGA · app fechou no meio: a religação resolve a foto legada '
        'pelo store e não inventa dono', () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([_order('wo-1')]);
      await store.saveEvidence(
        WorkOrderEvidence(
          localId: 'ev-1',
          workOrderLocalId: 'wo-1',
          tenantId: 'org',
          fileName: 'f.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 4,
          captureSource: 'camera',
          syncStatus: SyncStatus.pending,
          uploadStatus: SyncStatus.pending,
          createdAt: DateTime.utc(2026, 6, 11),
        ),
      );
      await raw.enqueue(_criacao());
      await raw.enqueue(_fotoAntiga());

      // Passada 1: a morte acontece no resolver — o único await entre o aceite
      // e a gravação da foto antiga mapeada.
      var chamadas = 0;
      Object? erro1;
      try {
        await _servico(
          queue: _escopada(raw, 'u'),
          store: store,
          resolver: (id) async {
            chamadas++;
            if (chamadas == 1) {
              throw StateError('processo morreu no meio do mapeamento');
            }
            return (await store.findEvidence(id))?.workOrderLocalId;
          },
        ).replayTenant('org');
      } catch (e) {
        erro1 = e;
      }
      expect(
        (await _acao(raw, 'create-1')).status,
        SyncStatus.synced,
        reason: 'o aceite foi persistido antes da morte (erro1=$erro1)',
      );
      expect((await _acao(raw, 'ev-1')).payload['work_order_id'], isNull);

      // Passada 2: app reaberto, resolver saudável.
      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');

      final foto = await _acao(raw, 'ev-1');
      expect(foto.payload['work_order_id'], 'srv-wo-1');
      expect(
        foto.userId,
        isNull,
        reason: 'mapear a foto antiga não dá dono a ela',
      );
      expect(b104EvidenceActionReadyForBackend(foto), isTrue);
    });

    test('foto NOVA · erro no passo (gravação da foto falha): a sincronização '
        'seguinte religa sem perder a foto', () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([_order('wo-1')]);
      await raw.enqueue(_criacao());
      await raw.enqueue(_fotoNova());

      final interrupt = _InterruptQueue(
        _escopada(raw, 'u'),
        trigger: (a) => a.type == EvidenceSyncActionTypes.workOrderPhoto,
        failure: () => StateError('falha ao gravar a foto na fila'),
      );
      Object? erro1;
      try {
        await _servico(queue: interrupt, store: store).replayTenant('org');
      } catch (e) {
        erro1 = e;
      }
      expect(
        erro1,
        isNotNull,
        reason: 'o passo relatou o erro (a criação segue synced)',
      );
      expect((await _acao(raw, 'create-1')).status, SyncStatus.synced);
      expect((await _acao(raw, 'ev-1')).payload['work_order_id'], isNull);
      expect(
        (await _acao(raw, 'ev-1')).status,
        SyncStatus.pending,
        reason: 'nada é apagado; a foto segue na fila',
      );

      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');

      final foto = await _acao(raw, 'ev-1');
      expect(foto.payload['work_order_id'], 'srv-wo-1');
      expect(foto.status, SyncStatus.pending);
      expect(b104EvidenceActionReadyForBackend(foto), isTrue);
    });

    test('foto ANTIGA · erro no passo (resolver falha uma vez): a tendência '
        'seguinte religa e repete sem efeito', () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([_order('wo-1')]);
      await store.saveEvidence(
        WorkOrderEvidence(
          localId: 'ev-1',
          workOrderLocalId: 'wo-1',
          tenantId: 'org',
          fileName: 'f.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 4,
          captureSource: 'camera',
          syncStatus: SyncStatus.pending,
          uploadStatus: SyncStatus.pending,
          createdAt: DateTime.utc(2026, 6, 11),
        ),
      );
      await raw.enqueue(_criacao());
      await raw.enqueue(_fotoAntiga());

      var chamadas = 0;
      Object? erro1;
      try {
        await _servico(
          queue: _escopada(raw, 'u'),
          store: store,
          resolver: (id) async {
            chamadas++;
            if (chamadas == 1) {
              throw StateError('falha ao ler a foto antiga');
            }
            return (await store.findEvidence(id))?.workOrderLocalId;
          },
        ).replayTenant('org');
      } catch (e) {
        erro1 = e;
      }
      expect(erro1, isNull, reason: 'falha de leitura isolada por foto');
      expect((await _acao(raw, 'create-1')).status, SyncStatus.synced);
      expect((await _acao(raw, 'ev-1')).payload['work_order_id'], isNull);

      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');
      var foto = await _acao(raw, 'ev-1');
      expect(foto.payload['work_order_id'], 'srv-wo-1');
      expect(foto.userId, isNull);

      // Repetir não muda nada (idempotente).
      final congelada = foto;
      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');
      foto = await _acao(raw, 'ev-1');
      expect(foto, congelada);
    });

    test('religação não mistura OS nem sobrescreve foto já mapeada, e repete '
        'sem efeito', () async {
      final raw = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([
        _order('wo-1'),
        _order('wo-2'),
      ]);
      await store.saveEvidence(
        WorkOrderEvidence(
          localId: 'ev-b',
          workOrderLocalId: 'wo-1',
          tenantId: 'org',
          fileName: 'f.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: 4,
          captureSource: 'camera',
          syncStatus: SyncStatus.pending,
          uploadStatus: SyncStatus.pending,
          createdAt: DateTime.utc(2026, 6, 11),
        ),
      );

      // Duas criações já aceitas, cada uma com o SEU id remoto.
      await raw.enqueue(
        _criacao(
          id: 'create-1',
          localId: 'wo-1',
          status: SyncStatus.synced,
          resultRef: 'srv-wo-1',
        ),
      );
      await raw.enqueue(
        _criacao(
          id: 'create-2',
          localId: 'wo-2',
          status: SyncStatus.synced,
          resultRef: 'srv-wo-2',
        ),
      );
      // A: foto nova JÁ mapeada (não pode ser sobrescrita).
      await raw.enqueue(
        _fotoNova(id: 'ev-a', localId: 'wo-1').copyWith(
          payload: {
            'local_id': 'wo-1',
            'local_evidence_id': 'ev-a',
            'work_order_id': 'srv-wo-1',
          },
        ),
      );
      // B: foto antiga (sem dono) da OS wo-1, ainda sem id.
      await raw.enqueue(_fotoAntiga(id: 'ev-b'));
      // C: foto nova da OS wo-2, ainda sem id.
      await raw.enqueue(_fotoNova(id: 'ev-c', localId: 'wo-2'));

      final fotoA0 = await _acao(raw, 'ev-a');
      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');

      expect(
        (await _acao(raw, 'ev-a')),
        fotoA0,
        reason: 'foto já mapeada não muda',
      );
      expect((await _acao(raw, 'ev-b')).payload['work_order_id'], 'srv-wo-1');
      expect(
        (await _acao(raw, 'ev-b')).userId,
        isNull,
        reason: 'religar não dá dono à foto antiga',
      );
      expect(
        (await _acao(raw, 'ev-c')).payload['work_order_id'],
        'srv-wo-2',
        reason: 'cada foto recebe o id da SUA OS',
      );
      expect((await _acao(raw, 'ev-c')).userId, 'u');

      // Repete sem efeito.
      final b1 = await _acao(raw, 'ev-b');
      final c1 = await _acao(raw, 'ev-c');
      await _servico(
        queue: _escopada(raw, 'u'),
        store: store,
      ).replayTenant('org');
      expect((await _acao(raw, 'ev-b')), b1);
      expect((await _acao(raw, 'ev-c')), c1);
    });
  });
}
