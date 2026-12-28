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
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_test/flutter_test.dart';

const _tenant = 'tenant-a';
const _user = 'technician-a';
const _dispatchId = 'dispatch-a';
const _workOrderId = 'os-a';

FieldDispatchSummary _dispatch({String id = _dispatchId}) =>
    FieldDispatchSummary(
      id: id,
      workOrderId: _workOrderId,
      operatorUserId: _user,
      status: 'assigned',
      createdAt: DateTime.utc(2026, 12, 27),
      updatedAt: DateTime.utc(2026, 12, 27),
    );

class _Remote implements FieldDispatchRemoteApi {
  List<FieldDispatchSummary> items = [_dispatch()];
  ApiError? inboxError;
  bool complete = true;

  @override
  Future<({List<FieldDispatchSummary> items, bool complete})>
  fetchMine() async {
    final error = inboxError;
    if (error != null) throw error;
    return (items: items, complete: complete);
  }

  @override
  Future<FieldDispatchSummary?> fetchOne(String dispatchId) async =>
      items.where((item) => item.id == dispatchId).firstOrNull;
}

void main() {
  late _Remote remote;
  late InMemorySyncQueueRepository queue;
  late InMemoryWorkOrderLocalStore store;
  late FieldDispatchRepository repository;

  FieldDispatchRepository forSession({
    String tenantId = _tenant,
    String userId = _user,
  }) => FieldDispatchRepository(
    tenantId: tenantId,
    userId: userId,
    queue: queue,
    actionFactory: SyncActionFactory(),
    workOrders: store,
    remote: remote,
  );

  Future<SyncAction> accept(FieldDispatchSummary dispatch) => repository.decide(
    dispatch: dispatch,
    decision: FieldDispatchDecision.accept,
  );

  Future<void> expectPreserved(SyncAction action) async {
    final saved = (await queue.actionsForTenant(action.tenantId)).single;
    expect(saved.clientActionId, action.clientActionId);
    expect(saved.userId, action.userId);
    expect(saved.status, action.status);
    expect(saved.payload, action.payload);
  }

  setUp(() {
    FieldDispatchRepository.clearCacheForTest();
    remote = _Remote();
    queue = InMemorySyncQueueRepository();
    store = InMemoryWorkOrderLocalStore();
    repository = forSession();
  });

  test('T-07B-02: falha de rede mantém a decisão pendente na caixa', () async {
    final order = WorkOrder(
      localId: 'os-local-a',
      serverId: _workOrderId,
      tenantId: _tenant,
      code: 'OS-1',
      title: 'Remoção',
      customerName: 'Cliente de teste',
      serviceAddress: 'Endereço de teste',
      status: WorkOrderStatus.scheduled,
      priority: WorkOrderPriority.high,
      syncStatus: SyncStatus.synced,
      createdAt: DateTime.utc(2026, 12, 27),
    );
    await store.saveWorkOrder(order);
    remote.items.add(_dispatch(id: 'dispatch-sem-resposta'));
    expect(await repository.loadInbox(), hasLength(2));
    final view = await repository.loadView(_dispatchId);
    final action = await accept(view.dispatch!);
    remote.inboxError = const ApiNetworkError();

    final item = (await forSession().loadInbox()).single;
    expect(item.dispatch.id, _dispatchId);
    expect(item.dispatch.workOrderId, _workOrderId);
    expect(item.workOrder, order);
    expect(item.dispatch.status, 'assigned');
    expect(item.state, FieldDispatchViewState.queued);
    expect(item.action?.clientActionId, action.clientActionId);
    await expectPreserved(action);
  });

  test('T-07B-02: sem cache da OS a falha e a ação são preservadas', () async {
    final view = await repository.loadView(_dispatchId);
    final action = await accept(view.dispatch!);
    FieldDispatchRepository.clearCacheForTest();
    const error = ApiTimeoutError();
    remote.inboxError = error;

    await expectLater(repository.loadInbox(), throwsA(same(error)));
    await expectPreserved(action);
  });

  test('T-07B-03: outra identidade ou organização não usa o cache', () async {
    final view = await repository.loadView(_dispatchId);
    final action = await accept(view.dispatch!);
    const error = ApiNetworkError();
    remote.inboxError = error;

    await expectLater(
      forSession(userId: 'technician-b').loadInbox(),
      throwsA(same(error)),
    );
    final otherTenant = forSession(tenantId: 'tenant-b');
    final otherAction = await otherTenant.decide(
      dispatch: view.dispatch!,
      decision: FieldDispatchDecision.accept,
    );
    await expectLater(otherTenant.loadInbox(), throwsA(same(error)));
    await expectPreserved(action);
    await expectPreserved(otherAction);
  });

  test('T-07B-03: ação sem autoria não torna o cache elegível', () async {
    await repository.loadView(_dispatchId);
    final action = SyncActionFactory().create(
      tenantId: _tenant,
      type: FieldDispatchSyncActionTypes.decision,
      payload: {
        'dispatch_id': _dispatchId,
        'work_order_id': _workOrderId,
        'expected_status': 'assigned',
        'decision': 'accept',
      },
    );
    await queue.enqueue(action);
    const error = ApiNetworkError();
    remote.inboxError = error;

    expect(action.userId, isNull);
    await expectLater(repository.loadInbox(), throwsA(same(error)));
    await expectPreserved(action);
  });

  test('T-07B-03: erro de autorização prevalece sobre o cache', () async {
    final view = await repository.loadView(_dispatchId);
    final action = await accept(view.dispatch!);

    for (final error in [
      const ApiForbiddenError(),
      const ApiSessionExpiredError(),
      const ApiSessionChangedError(),
    ]) {
      remote.inboxError = error;
      await expectLater(repository.loadInbox(), throwsA(same(error)));
    }
    await expectPreserved(action);
  });

  test('T-07B-03: lista remota vazia prevalece sobre o cache', () async {
    expect(await repository.loadInbox(), hasLength(1));
    final action = await accept(remote.items.single);
    remote.items = [];

    expect(await repository.loadInbox(), isEmpty);
    await expectPreserved(action);
  });

  test('T-07B-03: timeout após lista completa vazia não repõe a OS', () async {
    final item = (await repository.loadInbox()).single;
    final action = await accept(item.dispatch);
    remote.items = [];
    expect(await repository.loadInbox(), isEmpty);

    const error = ApiTimeoutError();
    remote.inboxError = error;
    await expectLater(forSession().loadInbox(), throwsA(same(error)));
    await expectPreserved(action);
  });

  test('T-07B-03: lista parcial e outra sessão preservam o cache', () async {
    final item = (await repository.loadInbox()).single;
    final action = await accept(item.dispatch);
    remote.items = [];
    expect(await forSession(tenantId: 'tenant-b').loadInbox(), isEmpty);
    remote.complete = false;
    expect(await repository.loadInbox(), isEmpty);

    remote.inboxError = const ApiTimeoutError();
    final cached = (await repository.loadInbox()).single;
    expect(cached.dispatch.id, _dispatchId);
    expect(cached.action?.clientActionId, action.clientActionId);
    expect(cached.state, FieldDispatchViewState.queued);
  });

  for (final (status, ref, errorCode, state) in [
    ('processed', 'accepted', null, FieldDispatchViewState.accepted),
    (
      'conflict',
      null,
      fieldDispatchAssignmentChangedCode,
      FieldDispatchViewState.assignmentChangedPendingReview,
    ),
  ]) {
    test('T-07B-01: o recibo $status governa o estado local', () async {
      final view = await repository.loadView(_dispatchId);
      final action = await accept(view.dispatch!);
      final api = CaptureFieldDispatchBatchApi(
        (batch) => [
          SyncActionResult(
            clientActionId: batch.single.clientActionId,
            status: status,
            resultRef: ref,
            errorCode: errorCode,
          ),
        ],
      );
      await FieldDispatchSyncReplayService(
        queue: queue,
        api: api,
      ).replayTenant(_tenant);

      expect(
        api.capturedBatches.single.single.clientActionId,
        action.clientActionId,
      );
      expect((await repository.loadView(_dispatchId)).state, state);
      final items = await repository.loadInbox();
      const error = ApiTimeoutError();
      remote.inboxError = error;
      if (state == FieldDispatchViewState.accepted) {
        expect(items, isEmpty);
        await expectLater(repository.loadInbox(), throwsA(same(error)));
      } else {
        expect(items.single.state, state);
        final cached = (await repository.loadInbox()).single;
        expect(cached.state, state);
        expect(cached.action?.clientActionId, action.clientActionId);
        expect(cached.action?.lastErrorCode, errorCode);
      }
    });
  }
}
