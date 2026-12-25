import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/expense_conflict_recovery.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:flutter_test/flutter_test.dart';

SyncAction _item() => SyncAction(
  clientActionId: 'chave-antiga',
  tenantId: 'org',
  userId: 'u',
  type: ExpenseSyncActionTypes.itemCreate,
  payload: const {
    'local_id': 'item-local',
    'report_local_id': 'rel-local',
    'report_id': 'report-b',
    'result_ref': 'item-a',
    expenseConflictRefActionKey: 'chave-antiga',
    expenseConflictRefValueKey: 'item-a',
    'category_key': 'fuel',
    'spent_at': '2026-06-11T10:00:00.000Z',
    'amount': 120,
  },
  status: SyncStatus.conflict,
  createdAt: DateTime.utc(2026, 6, 11),
  lastErrorCode: 'payload_mismatch',
);

Dio _api(Object body, {void Function()? onRequest}) {
  final dio = Dio(BaseOptions(baseUrl: 'http://127.0.0.1:65438'));
  dio.interceptors.add(
    InterceptorsWrapper(
      onRequest: (request, handler) {
        onRequest?.call();
        handler.resolve(
          Response(requestOptions: request, statusCode: 200, data: body),
        );
      },
    ),
  );
  return dio;
}

class _StoreFalha extends InMemorySyncActionStore {
  _StoreFalha(super.seed);
  @override
  Future<void> save(List<SyncAction> actions) async =>
      throw StateError('falha ao salvar');
}

void main() {
  test(
    'relatório B sem referência de A: nova chave atômica, replay único',
    () async {
      final db = AppDatabase(NativeDatabase.memory());
      addTearDown(db.close);
      final queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
      final original = _item();
      await queue.enqueue(original);
      final other = original.copyWith(
        clientActionId: 'outra',
        type: ExpenseSyncActionTypes.receiptAttach,
      );
      await queue.enqueue(other);
      var ids = 0;
      final service = ExpenseConflictRecovery(
        queue: queue,
        client: _api({
          'data': {'id': 'report-b', 'items': <Object>[]},
        }),
        allowed: (_) => true,
        newId: () => 'nova-${++ids}',
      );
      final attempts = await Future.wait([
        service.retry(original),
        service.retry(original),
      ]);
      expect(attempts.where((v) => v), hasLength(1));
      var actions = await queue.actionsForTenant('org');
      expect(actions, hasLength(2));
      expect(actions.singleWhere((a) => a.clientActionId == 'outra'), other);
      final retry = actions.singleWhere((a) => a.clientActionId != 'outra');
      expect(retry.clientActionId, startsWith('nova-'));
      expect(retry.status, SyncStatus.pending);
      expect(
        retry.payload,
        {...original.payload}
          ..remove('result_ref')
          ..remove(expenseConflictRefActionKey)
          ..remove(expenseConflictRefValueKey),
      );
      expect(retry.userId, original.userId);
      var sends = 0;
      final api = CaptureBatchApi((batch) {
        sends += batch.length;
        return [
          for (final a in batch)
            SyncActionResult(
              clientActionId: a.clientActionId,
              status: 'processed',
              resultRef: 'item-b',
            ),
        ];
      });
      final replay = SyncReplayService(
        queue: queue,
        api: api,
        supportedActionTypes: const {ExpenseSyncActionTypes.itemCreate},
      );
      await replay.replayTenant('org');
      await replay.replayTenant('org');
      expect(sends, 1);
      actions = await queue.actionsForTenant('org');
      expect(
        actions
            .singleWhere((a) => a.clientActionId == retry.clientActionId)
            .status,
        SyncStatus.synced,
      );
      expect(
        actions
            .singleWhere((a) => a.clientActionId == retry.clientActionId)
            .payload['result_ref'],
        'item-b',
      );
    },
  );

  test(
    'referência no relatório B, resposta incompleta ou relatório errado: preserva',
    () async {
      for (final body in [
        {
          'data': {
            'id': 'report-b',
            'items': [
              {'id': 'ITEM-A', 'reportId': 'report-b'},
            ],
          },
        },
        {
          'data': {'id': 'report-b'},
        },
        {
          'data': {'id': 'report-a', 'items': <Object>[]},
        },
        {
          'data': {
            'id': 'report-b',
            'items': [
              {'id': 'outro'},
            ],
          },
        },
        {
          'data': {
            'id': 'report-b',
            'items': [
              {'id': 'outro', 'reportId': 'report-a'},
            ],
          },
        },
      ]) {
        final queue = InMemorySyncQueueRepository();
        final original = _item();
        await queue.enqueue(original);
        final recovery = ExpenseConflictRecovery(
          queue: queue,
          client: _api(body),
          allowed: (_) => true,
          newId: () => 'nova',
        );
        expect(await recovery.retry(original), isFalse, reason: '$body');
        expect((await queue.actionsForTenant('org')).single, original);
      }
    },
  );

  test('sessão troca durante consulta: não altera fila', () async {
    final queue = InMemorySyncQueueRepository();
    final original = _item();
    await queue.enqueue(original);
    var active = true;
    final recovery = ExpenseConflictRecovery(
      queue: queue,
      client: _api({
        'data': {'id': 'report-b', 'items': <Object>[]},
      }, onRequest: () => active = false),
      allowed: (_) => active,
      newId: () => 'nova',
    );
    expect(await recovery.retry(original), isFalse);
    expect((await queue.actionsForTenant('org')).single, original);
  });

  test('sem chave ou comprovação, e tipos diferentes, preserva', () async {
    final variants = [
      _item().copyWith(payload: const {'local_id': 'item-local'}),
      _item().copyWith(type: ExpenseSyncActionTypes.reportCreate),
      _item().copyWith(lastErrorCode: 'legacy_payload_unverifiable'),
    ];
    for (final original in variants) {
      final queue = InMemorySyncQueueRepository();
      await queue.enqueue(original);
      final recovery = ExpenseConflictRecovery(
        queue: queue,
        client: _api({
          'data': {'id': 'report-b', 'items': <Object>[]},
        }),
        allowed: (_) => true,
        newId: () => 'nova',
      );
      expect(await recovery.retry(original), isFalse);
      expect((await queue.actionsForTenant('org')).single, original);
    }
  });
  test(
    'referência antiga não comprovada usa mesma chave antes de criar outra',
    () async {
      final oldPayload = {..._item().payload}
        ..remove(expenseConflictRefActionKey)
        ..remove(expenseConflictRefValueKey);
      final old = _item().copyWith(payload: oldPayload);
      final queue = InMemorySyncQueueRepository();
      await queue.enqueue(old);
      final recovery = ExpenseConflictRecovery(
        queue: queue,
        client: _api({
          'data': {'id': 'report-b', 'items': <Object>[]},
        }),
        allowed: (_) => true,
        newId: () => 'nova',
      );
      expect(await recovery.retry(old), isTrue);
      var action = (await queue.actionsForTenant('org')).single;
      expect(action.clientActionId, 'chave-antiga');
      expect(action.status, SyncStatus.pending);
      expect(action.payload.containsKey('result_ref'), isFalse);
      final api = CaptureBatchApi(
        (batch) => [
          for (final a in batch)
            SyncActionResult(
              clientActionId: a.clientActionId,
              status: 'conflict',
              errorCode: 'payload_mismatch',
              resultRef: 'item-a',
            ),
        ],
      );
      await SyncReplayService(
        queue: queue,
        api: api,
        supportedActionTypes: const {ExpenseSyncActionTypes.itemCreate},
      ).replayTenant('org');
      action = (await queue.actionsForTenant('org')).single;
      expect(action.status, SyncStatus.conflict);
      expect(action.payload[expenseConflictRefActionKey], 'chave-antiga');
      expect(action.payload[expenseConflictRefValueKey], 'item-a');
      expect(await recovery.retry(action), isTrue);
      action = (await queue.actionsForTenant('org')).single;
      expect(action.clientActionId, 'nova');
      expect(action.status, SyncStatus.pending);
    },
  );
  test(
    'falha de gravação ou consulta não retira despesa do aparelho',
    () async {
      final original = _item();
      final store = _StoreFalha([original]);
      final queue = PersistentSyncQueueRepository(store);
      final recovery = ExpenseConflictRecovery(
        queue: queue,
        client: _api({
          'data': {'id': 'report-b', 'items': <Object>[]},
        }),
        allowed: (_) => true,
        newId: () => 'nova',
      );
      expect(await recovery.retry(original), isFalse);
      expect((await store.load()).single, original);
      final raw = InMemorySyncQueueRepository();
      await raw.enqueue(original);
      final dio = Dio(BaseOptions(baseUrl: 'http://127.0.0.1:65438'));
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) => handler.reject(
            DioException(
              requestOptions: request,
              type: DioExceptionType.connectionError,
            ),
          ),
        ),
      );
      expect(
        await ExpenseConflictRecovery(
          queue: raw,
          client: dio,
          allowed: (_) => true,
        ).retry(original),
        isFalse,
      );
      expect((await raw.actionsForTenant('org')).single, original);
    },
  );

  test(
    'nova recusa sem referência limpa a anterior e não envia marcadores locais',
    () async {
      final action = _item().copyWith(status: SyncStatus.pending);
      final queue = InMemorySyncQueueRepository();
      await queue.enqueue(action);
      final dio = Dio(BaseOptions(baseUrl: 'http://127.0.0.1:65438'));
      dio.interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) {
            final body = request.data as Map;
            final sent = (body['actions'] as List).single as Map;
            final payload = sent['payload'] as Map;
            expect(payload.containsKey(expenseConflictRefActionKey), isFalse);
            expect(payload.containsKey(expenseConflictRefValueKey), isFalse);
            handler.resolve(
              Response(
                requestOptions: request,
                statusCode: 200,
                data: {
                  'data': {
                    'results': [
                      {
                        'clientActionId': 'chave-antiga',
                        'status': 'conflict',
                        'errorCode': 'payload_mismatch',
                      },
                    ],
                  },
                },
              ),
            );
          },
        ),
      );
      await SyncReplayService(
        queue: queue,
        api: DioExpenseSyncBatchApi(dio),
        supportedActionTypes: const {ExpenseSyncActionTypes.itemCreate},
      ).replayTenant('org');
      final after = (await queue.actionsForTenant('org')).single;
      expect(after.status, SyncStatus.conflict);
      expect(after.payload.containsKey('result_ref'), isFalse);
      expect(after.payload.containsKey(expenseConflictRefActionKey), isFalse);
      expect(after.payload.containsKey(expenseConflictRefValueKey), isFalse);
    },
  );
}
