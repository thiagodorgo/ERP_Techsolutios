// B-APP-ACEITE-DESPACHO — a fila e o envio da resposta do técnico à OS recebida.
//
// T-02: uma resposta só por OS, guardada de forma durável (sobrevive a reabrir o banco) e enviada com o MESMO
//       client_action_id depois do reinício.
// T-04: o conflito `assignment_changed_pending_review` fica guardado e o app não reenvia sozinho.
// Codec: só as chaves do contrato saem do aparelho; cada desfecho do servidor cai no balde certo.
import 'dart:io';

import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/field_dispatch_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/field_dispatch_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/field_dispatch_models.dart';
import 'package:flutter_test/flutter_test.dart';

const _tenant = 'tenant-aceite';
const _eu = '7a000000-0000-4000-8000-000000000001';
const _despacho = '7d000000-0000-4000-8000-0000000000a1';
const _os = '7e000000-0000-4000-8000-0000000000b1';

FieldDispatchSummary _summary({String status = 'assigned', String? op}) =>
    FieldDispatchSummary(
      id: _despacho,
      workOrderId: _os,
      operatorUserId: op ?? _eu,
      status: status,
      createdAt: DateTime.utc(2026, 12, 18, 14, 5),
      updatedAt: DateTime.utc(2026, 12, 18, 14, 5),
    );

class _Remote implements FieldDispatchRemoteApi {
  _Remote(this.one);

  FieldDispatchSummary? one;

  @override
  Future<({List<FieldDispatchSummary> items, bool complete})>
  fetchMine() async => (items: [?one], complete: true);

  @override
  Future<FieldDispatchSummary?> fetchOne(String dispatchId) async => one;
}

FieldDispatchRepository _repo(SyncQueueRepository queue, {_Remote? remote}) =>
    FieldDispatchRepository(
      tenantId: _tenant,
      userId: _eu,
      queue: queue,
      actionFactory: SyncActionFactory(),
      workOrders: InMemoryWorkOrderLocalStore(),
      remote: remote ?? _Remote(_summary()),
    );

SyncActionResult _result(
  String id,
  String status, {
  String? code,
  String? ref,
}) => SyncActionResult(
  clientActionId: id,
  status: status,
  errorCode: code,
  resultRef: ref,
);

void main() {
  setUp(FieldDispatchRepository.clearCacheForTest);

  group('codec', () {
    const codec = FieldDispatchSyncCodec();

    test('o tipo e a rota são os do contrato do servidor', () {
      expect(FieldDispatchSyncActionTypes.decision, 'field_dispatch_decision');
      expect(
        FieldDispatchApiEndpoints.sync,
        '/api/v1/mobile/sync/dispatch-actions',
      );
    });

    test('só as chaves do contrato saem do aparelho', () {
      final action = SyncAction(
        clientActionId: 'c-1',
        tenantId: _tenant,
        userId: _eu,
        type: FieldDispatchSyncActionTypes.decision,
        payload: const {
          'dispatch_id': _despacho,
          'decision': 'decline',
          'expected_status': 'assigned',
          'reason_code': fieldDispatchDeclineReasonCode,
          'reason_text': 'Guincho quebrado',
          'work_order_id': _os,
          fieldDispatchServerStatusKey: 'failed',
        },
        status: SyncStatus.pending,
        createdAt: DateTime.utc(2026, 12, 18),
      );
      final body = codec.encodeRequest([action]);
      final sent = ((body['actions']! as List).single as Map)['payload'] as Map;
      expect(sent.keys.toSet(), {
        'dispatch_id',
        'decision',
        'expected_status',
        'reason_code',
        'reason_text',
      });
      expect(sent.containsKey('tenant_id'), isFalse);
      expect(body.containsKey('tenant_id'), isFalse);
    });

    test('cada desfecho do servidor cai no balde certo', () {
      final out = codec.decodeResponse({
        'data': {
          'results': [
            {
              'client_action_id': 'a',
              'status': 'applied',
              'dispatch': {'status': 'accepted'},
            },
            {'client_action_id': 'b', 'status': 'already_applied'},
            {
              'client_action_id': 'c',
              'status': 'conflict',
              'conflict': {
                'conflict_type': fieldDispatchAssignmentChangedCode,
                'next_action': 'await_supervisor_review',
                'retriable': false,
              },
            },
            {
              'client_action_id': 'd',
              'status': 'rejected',
              'error': {'reason': 'not_assigned_to_actor'},
            },
            {
              'client_action_id': 'e',
              'status': 'retryable',
              'error': {'reason': 'temporarily_unavailable'},
            },
          ],
        },
      });
      final byId = {for (final r in out) r.clientActionId: r};
      expect(byId['a']!.status, 'processed');
      expect(byId['a']!.resultRef, 'accepted');
      expect(byId['b']!.status, 'ignored');
      expect(byId['c']!.status, 'conflict');
      expect(byId['c']!.errorCode, fieldDispatchAssignmentChangedCode);
      expect(byId['c']!.conflictRetriable, isFalse);
      expect(byId['d']!.status, 'conflict');
      expect(byId['d']!.errorCode, 'not_assigned_to_actor');
      expect(byId['e']!.status, 'retryable');
    });
  });

  group('replay', () {
    test(
      'aplicado → synced com o status do servidor; nada vira aceito antes',
      () async {
        final queue = InMemorySyncQueueRepository();
        final repo = _repo(queue);
        await repo.decide(
          dispatch: _summary(),
          decision: FieldDispatchDecision.accept,
        );
        var view = await repo.loadView(_despacho);
        expect(view.state, FieldDispatchViewState.queued);

        final api = CaptureFieldDispatchBatchApi(
          (batch) => [
            _result(batch.single.clientActionId, 'processed', ref: 'accepted'),
          ],
        );
        await FieldDispatchSyncReplayService(
          queue: queue,
          api: api,
        ).replayTenant(_tenant);
        final saved = (await queue.actionsForTenant(_tenant)).single;
        expect(saved.status, SyncStatus.synced);
        expect(saved.payload[fieldDispatchServerStatusKey], 'accepted');
        view = await repo.loadView(_despacho);
        expect(view.state, FieldDispatchViewState.accepted);
      },
    );

    test(
      'T-04: conflito de troca de técnico fica guardado e não é reenviado sozinho',
      () async {
        final queue = InMemorySyncQueueRepository();
        final repo = _repo(queue);
        await repo.decide(
          dispatch: _summary(),
          decision: FieldDispatchDecision.accept,
        );
        final api = CaptureFieldDispatchBatchApi(
          (batch) => [
            _result(
              batch.single.clientActionId,
              'conflict',
              code: fieldDispatchAssignmentChangedCode,
            ),
          ],
        );
        final service = FieldDispatchSyncReplayService(queue: queue, api: api);
        await service.replayTenant(_tenant);
        await service.replayTenant(_tenant);
        await service.replayTenant(_tenant);
        expect(
          api.capturedBatches,
          hasLength(1),
          reason: 'o app não tenta de novo sozinho',
        );
        final saved = (await queue.actionsForTenant(_tenant)).single;
        expect(saved.status, SyncStatus.conflict);
        expect(saved.lastErrorCode, fieldDispatchAssignmentChangedCode);
        final view = await repo.loadView(_despacho);
        expect(
          view.state,
          FieldDispatchViewState.assignmentChangedPendingReview,
        );
        await expectLater(
          repo.decide(
            dispatch: _summary(),
            decision: FieldDispatchDecision.decline,
            reasonText: 'x',
          ),
          throwsA(isA<FieldDispatchDecisionBlocked>()),
          reason: 'a resposta guardada para a central revisar não se troca',
        );
      },
    );

    test(
      'temporário → volta à fila e sai de novo no passe seguinte; rede caída → falha reenviável',
      () async {
        final queue = InMemorySyncQueueRepository();
        await _repo(
          queue,
        ).decide(dispatch: _summary(), decision: FieldDispatchDecision.accept);
        var call = 0;
        final api = CaptureFieldDispatchBatchApi((batch) {
          call++;
          return [
            _result(
              batch.single.clientActionId,
              call == 1 ? 'retryable' : 'processed',
              ref: 'accepted',
            ),
          ];
        });
        final service = FieldDispatchSyncReplayService(queue: queue, api: api);
        await service.replayTenant(_tenant);
        var saved = (await queue.actionsForTenant(_tenant)).single;
        expect(saved.status, SyncStatus.pending);
        expect(saved.retryCount, 1);
        await service.replayTenant(_tenant);
        saved = (await queue.actionsForTenant(_tenant)).single;
        expect(saved.status, SyncStatus.synced);
        expect(
          api.capturedBatches.map((b) => b.single.clientActionId).toSet(),
          hasLength(1),
          reason: 'o reenvio usa o mesmo client_action_id',
        );

        final q2 = InMemorySyncQueueRepository();
        await _repo(
          q2,
        ).decide(dispatch: _summary(), decision: FieldDispatchDecision.accept);
        await FieldDispatchSyncReplayService(
          queue: q2,
          api: _ThrowingApi(),
        ).replayTenant(_tenant);
        final failed = (await q2.actionsForTenant(_tenant)).single;
        expect(failed.status, SyncStatus.failed);
        expect(failed.retryCount, 1);
      },
    );
  });

  test(
    'T-02: uma resposta só, durável depois de reabrir o banco, enviada com o mesmo id',
    () async {
      final dir = await Directory.systemTemp.createTemp('aceite-t02-');
      addTearDown(() => dir.delete(recursive: true));
      final path = '${dir.path}${Platform.pathSeparator}app.sqlite';

      final db1 = AppDatabase(NativeDatabase(File(path)));
      final queue1 = PersistentSyncQueueRepository(DriftSyncActionStore(db1));
      final first = await _repo(queue1).decide(
        dispatch: _summary(),
        decision: FieldDispatchDecision.decline,
        reasonText: '  Pneu furado no caminho  ',
      );
      await expectLater(
        _repo(
          queue1,
        ).decide(dispatch: _summary(), decision: FieldDispatchDecision.accept),
        throwsA(isA<FieldDispatchDecisionBlocked>()),
      );
      await db1.close();

      final db2 = AppDatabase(NativeDatabase(File(path)));
      addTearDown(db2.close);
      final queue2 = PersistentSyncQueueRepository(DriftSyncActionStore(db2));
      final stored = await queue2.actionsForTenant(_tenant);
      expect(stored, hasLength(1));
      expect(stored.single.clientActionId, first.clientActionId);
      expect(stored.single.payload['reason_text'], 'Pneu furado no caminho');
      expect(
        stored.single.payload['reason_code'],
        fieldDispatchDeclineReasonCode,
      );

      final view = await _repo(queue2).loadView(_despacho);
      expect(view.state, FieldDispatchViewState.queued);

      final api = CaptureFieldDispatchBatchApi(
        (batch) => [
          _result(batch.single.clientActionId, 'processed', ref: 'failed'),
        ],
      );
      await FieldDispatchSyncReplayService(
        queue: queue2,
        api: api,
      ).replayTenant(_tenant);
      expect(
        api.capturedBatches.single.single.clientActionId,
        first.clientActionId,
      );
      expect(
        (await _repo(queue2).loadView(_despacho)).state,
        FieldDispatchViewState.declined,
      );
    },
  );

  test(
    'motivo: vazio, só espaços e acima de 500 são recusados no aparelho',
    () async {
      final queue = InMemorySyncQueueRepository();
      final repo = _repo(queue);
      for (final bad in ['', '   ', 'x' * 501]) {
        await expectLater(
          repo.decide(
            dispatch: _summary(),
            decision: FieldDispatchDecision.decline,
            reasonText: bad,
          ),
          throwsA(isA<FieldDispatchDecisionBlocked>()),
        );
      }
      expect(await queue.actionsForTenant(_tenant), isEmpty);
      await repo.decide(
        dispatch: _summary(),
        decision: FieldDispatchDecision.decline,
        reasonText: 'y' * 500,
      );
      expect(await queue.actionsForTenant(_tenant), hasLength(1));
    },
  );

  test('a OS que não é mais do técnico não aceita resposta nova', () async {
    final queue = InMemorySyncQueueRepository();
    final repo = _repo(queue, remote: _Remote(null));
    expect((await repo.loadView(_despacho)).state, FieldDispatchViewState.gone);
    await expectLater(
      repo.decide(
        dispatch: _summary(op: '7a000000-0000-4000-8000-000000000099'),
        decision: FieldDispatchDecision.accept,
      ),
      throwsA(isA<FieldDispatchDecisionBlocked>()),
    );
    await expectLater(
      repo.decide(
        dispatch: _summary(status: 'accepted'),
        decision: FieldDispatchDecision.accept,
      ),
      throwsA(isA<FieldDispatchDecisionBlocked>()),
    );
    expect(await queue.actionsForTenant(_tenant), isEmpty);
  });
}

class _ThrowingApi implements FieldDispatchSyncBatchApi {
  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async =>
      throw const ApiNetworkError();
}
