import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload_gate.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_interrupted_reclaim.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_reclaim_service.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/entry_charge_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

SyncAction _action({
  required String id,
  required String type,
  Map<String, Object?>? payload,
}) {
  return SyncAction(
    clientActionId: id,
    tenantId: 'tenant-local-only',
    type: type,
    payload:
        payload ??
        {
          'work_order_id': 'wo-server-1',
          'file_name': 'panel.jpg',
          'content_type': 'image/jpeg',
          'size_bytes': 2048,
          'sha256': 'abc123',
        },
    status: SyncStatus.pending,
    createdAt: DateTime.utc(2026, 6, 15, 12),
  );
}

EvidenceSyncBatchResponse _response({
  List<EvidenceSyncItemResult> accepted = const [],
  List<EvidenceSyncItemResult> rejected = const [],
  List<EvidenceSyncItemResult> conflicts = const [],
  List<EvidenceSyncItemResult> alreadyApplied = const [],
}) {
  return EvidenceSyncBatchResponse(
    clientBatchId: 'batch-test',
    summary: EvidenceSyncSummary(
      received:
          accepted.length +
          rejected.length +
          conflicts.length +
          alreadyApplied.length,
      accepted: accepted.length,
      rejected: rejected.length,
      conflicts: conflicts.length,
      alreadyApplied: alreadyApplied.length,
    ),
    accepted: accepted,
    rejected: rejected,
    conflicts: conflicts,
    alreadyApplied: alreadyApplied,
  );
}

class _FakeEvidenceApi implements EvidenceSyncBatchApi {
  _FakeEvidenceApi(this.response);

  final EvidenceSyncBatchResponse response;
  int sendCount = 0;
  List<SyncAction>? captured;

  @override
  Future<EvidenceSyncBatchResponse> sendBatch(List<SyncAction> actions) async {
    sendCount++;
    captured = actions;
    return response;
  }
}

void main() {
  _sessionReplayTests();
  _chargeReceiptSessionTests();

  group('B-098F evidence request contract', () {
    const codec = EvidenceSyncCodec(batchIdFactory: _fixedBatchId);

    test('serializes snake_case envelope expected by backend', () {
      final request = codec.encodeRequest([
        _action(id: 'evidence-1', type: EvidenceSyncActionTypes.workOrderPhoto),
      ]);
      final actions = request['actions'] as List<Object?>;
      final action = actions.single as Map<String, Object?>;

      expect(request['client_batch_id'], 'batch-fixed');
      expect(action['client_evidence_id'], 'evidence-1');
      expect(action['type'], EvidenceSyncActionTypes.workOrderPhoto);
      expect(action['local_created_at'], '2026-06-15T12:00:00.000Z');
      expect(action['payload'], isA<Map<String, Object?>>());
    });

    test('supports all six B-098F action types', () {
      final actions = [
        _action(id: 'wo-photo', type: EvidenceSyncActionTypes.workOrderPhoto),
        _action(
          id: 'wo-signature',
          type: EvidenceSyncActionTypes.workOrderSignature,
          payload: {
            'work_order_id': 'wo-1',
            'file_name': 'signature.png',
            'content_type': 'image/png',
            'size_bytes': 1024,
            'sha256': 'signature-hash',
            'signer_name': 'Cliente',
          },
        ),
        _action(
          id: 'wo-note',
          type: EvidenceSyncActionTypes.workOrderObservation,
          payload: {'work_order_id': 'wo-1', 'note': 'Painel isolado.'},
        ),
        _action(
          id: 'field-photo',
          type: EvidenceSyncActionTypes.fieldPhoto,
          payload: {
            'file_name': 'field.jpg',
            'content_type': 'image/jpeg',
            'size_bytes': 2048,
            'sha256': 'field-hash',
          },
        ),
        _action(
          id: 'field-signature',
          type: EvidenceSyncActionTypes.fieldSignature,
          payload: {
            'file_name': 'field-signature.png',
            'content_type': 'image/png',
            'size_bytes': 1024,
            'signer_name': 'Responsavel local',
          },
        ),
        _action(
          id: 'field-note',
          type: EvidenceSyncActionTypes.fieldObservation,
          payload: {'caption': 'Portao fechado.'},
        ),
      ];

      final request = codec.encodeRequest(actions);
      expect(request['actions'], hasLength(6));
    });

    test('allowlist removes tenant, binary, base64 and local paths', () {
      final request = codec.encodeRequest([
        _action(
          id: 'safe-evidence',
          type: EvidenceSyncActionTypes.workOrderPhoto,
          payload: {
            'tenant_id': 'spoofed',
            'tenantId': 'spoofed',
            'work_order_id': 'wo-1',
            'file_name': 'safe.jpg',
            'content_type': 'image/jpeg',
            'size_bytes': 2048,
            'sha256': 'safe-hash',
            'base64': 'forbidden',
            'file_data': [1, 2, 3],
            'local_path': r'C:\private\safe.jpg',
            'path': '/private/safe.jpg',
            'caption': 'Antes da manutencao',
            'gps': {'lat': -23.55, 'lng': -46.63, 'token': 'forbidden'},
          },
        ),
      ]);
      final action = (request['actions'] as List).single as Map;
      final payload = Map<String, Object?>.from(action['payload'] as Map);
      final serialized = payload.toString();

      expect(payload['work_order_id'], 'wo-1');
      expect(payload['caption'], 'Antes da manutencao');
      expect(serialized, isNot(contains('tenant')));
      expect(serialized, isNot(contains('base64')));
      expect(serialized, isNot(contains('file_data')));
      expect(serialized, isNot(contains('local_path')));
      expect(serialized, isNot(contains('private')));
      expect(serialized, isNot(contains('token')));
    });

    test('rejects photo metadata above 10 MB', () {
      expect(
        () => codec.encodeRequest([
          _action(
            id: 'large-evidence',
            type: EvidenceSyncActionTypes.fieldPhoto,
            payload: {
              'file_name': 'large.jpg',
              'content_type': 'image/jpeg',
              'size_bytes': evidenceMaxFileSizeBytes + 1,
            },
          ),
        ]),
        throwsArgumentError,
      );
    });
  });

  group('B-098F evidence response parser', () {
    const codec = EvidenceSyncCodec();

    test('reads body.data summary and all result buckets', () {
      final response = codec.decodeResponse({
        'data': {
          'client_batch_id': 'batch-1',
          'summary': {
            'received': 4,
            'accepted': 1,
            'rejected': 1,
            'conflicts': 1,
            'already_applied': 1,
          },
          'accepted': [
            {
              'client_evidence_id': 'accepted-1',
              'status': 'accepted',
              'evidence_id': 'server-evidence-1',
            },
          ],
          'rejected': [
            {
              'client_evidence_id': 'rejected-1',
              'status': 'rejected',
              'error': {'reason': 'required_field'},
            },
          ],
          'conflicts': [
            {
              'client_evidence_id': 'conflict-1',
              'status': 'conflict',
              'conflict': {'conflict_type': 'idempotency_payload_mismatch'},
            },
          ],
          'already_applied': [
            {
              'client_evidence_id': 'applied-1',
              'status': 'already_applied',
              'server_state': {'evidence_id': 'server-evidence-2'},
            },
          ],
        },
      });

      expect(response.clientBatchId, 'batch-1');
      expect(response.summary.received, 4);
      expect(response.accepted.single.evidenceId, 'server-evidence-1');
      expect(response.rejected.single.errorCode, 'required_field');
      expect(
        response.conflicts.single.errorCode,
        'idempotency_payload_mismatch',
      );
      expect(response.alreadyApplied.single.evidenceId, 'server-evidence-2');
    });

    test('tolerates camelCase result fields', () {
      final response = codec.decodeResponse({
        'data': {
          'clientBatchId': 'batch-camel',
          'summary': {'received': 1, 'alreadyApplied': 1},
          'alreadyApplied': [
            {
              'clientEvidenceId': 'camel-1',
              'status': 'alreadyApplied',
              'evidenceId': 'server-camel',
            },
          ],
        },
      });

      expect(response.clientBatchId, 'batch-camel');
      expect(response.summary.alreadyApplied, 1);
      expect(response.alreadyApplied.single.clientEvidenceId, 'camel-1');
    });
  });

  group('B-098F evidence replay', () {
    test('accepted and already_applied are idempotent success', () async {
      const tenantId = 'tenant-local-only';
      const replayedId = 'applied-1';
      final queue = InMemorySyncQueueRepository();
      await queue.enqueue(
        _action(id: 'accepted-1', type: EvidenceSyncActionTypes.workOrderPhoto),
      );
      await queue.enqueue(
        _action(id: replayedId, type: EvidenceSyncActionTypes.fieldPhoto),
      );
      final api = _FakeEvidenceApi(
        _response(
          accepted: const [
            EvidenceSyncItemResult(
              clientEvidenceId: 'accepted-1',
              status: EvidenceSyncItemStatus.accepted,
              evidenceId: 'server-1',
            ),
          ],
          alreadyApplied: const [
            EvidenceSyncItemResult(
              clientEvidenceId: replayedId,
              status: EvidenceSyncItemStatus.alreadyApplied,
              evidenceId: 'server-2',
            ),
          ],
        ),
      );

      final service = EvidenceSyncReplayService(queue: queue, api: api);
      final first = await service.replayTenant(tenantId);

      final originalActions = await queue.actionsForTenant(tenantId);
      final replayedAction = originalActions.singleWhere(
        (action) => action.clientActionId == replayedId,
      );
      expect(replayedAction.status, SyncStatus.synced, reason: replayedId);
      expect(first.synced, hasLength(2));
      expect(first.failed, isEmpty);
      expect(first.conflicts, isEmpty);
      expect(
        first.synced.every((action) => action.processedAt != null),
        isTrue,
      );
      expect(api.sendCount, 1);
      expect(
        api.captured!.map((action) => action.clientActionId),
        unorderedEquals(['accepted-1', replayedId]),
      );

      final second = await service.replayTenant(tenantId);

      expect(api.sendCount, 1);
      expect(second.synced, isEmpty);
      expect(second.failed, isEmpty);
      expect(second.conflicts, isEmpty);
      final remainingActions = await queue.actionsForTenant(tenantId);
      expect(
        remainingActions.map((action) => action.clientActionId),
        unorderedEquals(['accepted-1', replayedId]),
      );
      expect(remainingActions.map((action) => action.status), [
        SyncStatus.synced,
        SyncStatus.synced,
      ]);
    });

    test('conflict remains manual and is not retried automatically', () async {
      final queue = InMemorySyncQueueRepository();
      await queue.enqueue(
        _action(id: 'conflict-1', type: EvidenceSyncActionTypes.fieldPhoto),
      );
      final firstApi = _FakeEvidenceApi(
        _response(
          conflicts: const [
            EvidenceSyncItemResult(
              clientEvidenceId: 'conflict-1',
              status: EvidenceSyncItemStatus.conflict,
              errorCode: 'idempotency_payload_mismatch',
            ),
          ],
        ),
      );
      final service = EvidenceSyncReplayService(queue: queue, api: firstApi);

      final first = await service.replayTenant('tenant-local-only');
      expect(first.conflicts.single.status, SyncStatus.conflict);
      expect(first.conflicts.single.lastSafeError, contains('decisão manual'));

      final secondApi = _FakeEvidenceApi(_response());
      final second = await EvidenceSyncReplayService(
        queue: queue,
        api: secondApi,
      ).replayTenant('tenant-local-only');
      expect(secondApi.captured, isNull);
      expect(second.conflicts, isEmpty);
    });

    test('rejected action becomes failed with safe error', () async {
      final queue = InMemorySyncQueueRepository();
      await queue.enqueue(
        _action(id: 'rejected-1', type: EvidenceSyncActionTypes.fieldPhoto),
      );
      final api = _FakeEvidenceApi(
        _response(
          rejected: const [
            EvidenceSyncItemResult(
              clientEvidenceId: 'rejected-1',
              status: EvidenceSyncItemStatus.rejected,
              errorCode: 'required_field',
            ),
          ],
        ),
      );

      final result = await EvidenceSyncReplayService(
        queue: queue,
        api: api,
      ).replayTenant('tenant-local-only');

      expect(result.failed.single.status, SyncStatus.failed);
      expect(result.failed.single.retryCount, 1);
      expect(result.failed.single.lastErrorCode, 'required_field');
      expect(result.failed.single.lastSafeError, isNot(contains('token')));
    });
  });

  test('evidence endpoint matches B-098E backend contract', () {
    expect(EvidenceApiEndpoints.sync, '/api/v1/mobile/sync/evidence-actions');
  });
}

void _chargeReceiptSessionTests() {
  for (final heldMethod in ['POST', 'GET']) {
    test(
      'P-APP-ENCARGO-GET-APOS-SAIR segura o recibo com $heldMethod em voo',
      () async {
        final auth = _SessionAuth();
        final queue = InMemorySyncQueueRepository();
        final dio = Dio();
        addTearDown(dio.close);
        final started = Completer<void>();
        final released = Completer<void>();
        final requests = <String>[];
        dio.interceptors.add(
          InterceptorsWrapper(
            onRequest: (options, handler) async {
              requests.add(options.method);
              if (options.method == heldMethod) {
                started.complete();
                await released.future;
              }
              handler.resolve(
                Response<Object?>(
                  requestOptions: options,
                  statusCode: options.method == 'POST' ? 201 : 200,
                  data: {'registered': true, 'item_count': 1},
                ),
              );
            },
          ),
        );
        final api = DioEntryChargeRemoteApi(
          dio,
          beginSession: () {
            final epoch = auth.epoch;
            return () => auth.epoch == epoch;
          },
        );
        final container = ProviderContainer(
          overrides: [
            authStateProvider.overrideWith(() => auth),
            syncQueueRepositoryProvider.overrideWithValue(queue),
            entryChargeRemoteApiProvider.overrideWithValue(api),
          ],
        );
        addTearDown(container.dispose);
        await container.read(authStateProvider.future);
        final action = _action(
          id: 'entry-charge',
          type: EntryChargeSyncActionTypes.compositionCreate,
          payload: {
            'process_id': 'process',
            'items': [
              {'service_catalog_id': 'service', 'informed_quantity': '2'},
            ],
          },
        ).copyWith(userId: 'evidence-owner', retryCount: 2);
        await queue.enqueue(action);
        final pass = container
            .read(entryChargeSyncReplayServiceProvider)
            .replayTenant(_tenant);
        await started.future;
        auth.leave();
        released.complete();
        expect(await pass, isEmpty);
        expect(requests, ['POST', if (heldMethod == 'GET') 'GET']);
        expect(await queue.actionsForTenant(_tenant), [action]);
      },
    );
  }
}

String _fixedBatchId() => 'batch-fixed';

const _tenant = 'tenant-local-only';

class _SessionAuth extends AuthNotifier {
  @override
  int epoch = 0;

  @override
  Future<AuthState> build() async => _session('token');

  AuthState _session(String token) => AuthState.forSession(
    AuthSession(
      tokens: AuthTokens(accessToken: token, expiresAt: DateTime.utc(2030)),
      user: const AuthUser(
        sub: 'evidence-owner',
        email: 'owner@example.invalid',
        tenantId: _tenant,
        tenantRole: 'manager',
        tenantRoles: ['manager'],
        permissions: [],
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
    state = AsyncData(_session('token'));
  }

  void renew() => state = AsyncData(_session('renewed-token'));
}

class _ObservedQueue extends PersistentSyncQueueRepository {
  _ObservedQueue() : super(InMemorySyncActionStore());

  Future<void> Function(SyncAction)? afterMark;
  void Function()? afterAck;
  final marked = <String>[];

  @override
  Future<void> update(SyncAction action) async {
    await super.update(action);
    if (action.status == SyncStatus.synced) afterAck?.call();
    if (action.status == SyncStatus.syncing) {
      marked.add(action.clientActionId);
      await afterMark?.call(action);
    }
  }
}

class _PhotoUploadApi implements EvidenceUploadApi {
  final uploaded = <String>[];
  String status = 'pending_review';

  @override
  Future<EvidenceUploadResponse> upload(EvidenceUploadRequest request) async {
    uploaded.add(request.evidenceId);
    return EvidenceUploadResponse(
      evidenceId: request.evidenceId,
      fileId: 'file',
      status: status,
      sizeBytes: request.sizeBytes,
      contentType: request.contentType,
      sha256: request.sha256,
      uploadedAt: DateTime.utc(2026),
    );
  }
}

class _HeldEvidenceApi implements EvidenceSyncBatchApi {
  final sent = <List<String>>[];
  final started = Completer<void>();
  final released = Completer<void>();
  bool failFirst = false;

  @override
  Future<EvidenceSyncBatchResponse> sendBatch(List<SyncAction> actions) async {
    sent.add([for (final action in actions) action.clientActionId]);
    if (sent.length == 1) {
      started.complete();
      await released.future;
      if (failFirst) throw StateError('transport failed');
    }
    return _response(
      accepted: [
        for (final action in actions)
          EvidenceSyncItemResult(
            clientEvidenceId: action.clientActionId,
            status: EvidenceSyncItemStatus.accepted,
            evidenceId: 'server-${action.clientActionId}',
          ),
      ],
    );
  }
}

class _CountingEvidenceStore extends DriftWorkOrderLocalStore {
  _CountingEvidenceStore(super.db);

  int lookups = 0;

  @override
  Future<WorkOrderEvidence?> findEvidence(String localId) {
    lookups++;
    return super.findEvidence(localId);
  }
}

void _sessionReplayTests() {
  group('T-AV-1 evidências com sessão viva', () {
    late ProviderContainer container;
    late _SessionAuth auth;
    late _ObservedQueue queue;
    late _HeldEvidenceApi api;
    late _CountingEvidenceStore store;
    late InMemoryEvidenceBlobStore blobs;
    late List<SyncAction> actions;
    late Map<String, String> blobRefs;
    final bytes = Uint8List.fromList([1, 2, 3]);
    const ids = ['photo-1', 'photo-2'];

    Future<SyncReplayResult> replay() =>
        container.read(evidenceSyncReplayServiceProvider).replayTenant(_tenant);

    Future<void> expectPending() async {
      expect(await queue.actionsForTenant(_tenant), actions);
      for (final id in ids) {
        final evidence = (await store.findEvidence(id))!;
        expect(evidence.localId, id);
        expect(evidence.serverId, isNull);
        expect(evidence.syncStatus, SyncStatus.pending);
        expect(evidence.uploadStatus, SyncStatus.pending);
        expect(evidence.localBlobRef, blobRefs[id]);
        expect(await blobs.load(blobRefs[id]!), bytes);
      }
    }

    Future<void> expectConfirmed() async {
      final queued = await queue.actionsForTenant(_tenant);
      expect(queued.map((action) => action.clientActionId), ids);
      expect(queued.map((action) => action.retryCount), [2, 2]);
      expect(
        queued.map((action) => action.status),
        everyElement(SyncStatus.synced),
      );
      for (final id in ids) {
        final evidence = (await store.findEvidence(id))!;
        expect(evidence.serverId, 'server-$id');
        expect(evidence.syncStatus, SyncStatus.synced);
        expect(evidence.uploadStatus, SyncStatus.pending);
        expect(evidence.localBlobRef, blobRefs[id]);
        expect(await blobs.load(blobRefs[id]!), bytes);
      }
    }

    setUp(() async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      store = _CountingEvidenceStore(db);
      auth = _SessionAuth();
      queue = _ObservedQueue();
      api = _HeldEvidenceApi();
      blobs = InMemoryEvidenceBlobStore();
      container = ProviderContainer(
        overrides: [
          appDatabaseProvider.overrideWithValue(db),
          authStateProvider.overrideWith(() => auth),
          syncQueueRepositoryProvider.overrideWithValue(queue),
          evidenceSyncBatchApiProvider.overrideWithValue(api),
        ],
      );
      addTearDown(container.dispose);
      await container.read(authStateProvider.future);
      actions = [];
      blobRefs = {};
      for (final id in ids) {
        final blob = await blobs.save(bytes, contentType: 'image/jpeg');
        blobRefs[id] = blob;
        final action = _action(
          id: id,
          type: EvidenceSyncActionTypes.workOrderPhoto,
        );
        final owned = action.copyWith(
          userId: 'evidence-owner',
          retryCount: 2,
          payload: {...action.payload, 'local_evidence_id': id},
        );
        actions.add(owned);
        await queue.enqueue(owned);
        await store.saveEvidence(
          WorkOrderEvidence(
            localId: id,
            workOrderLocalId: 'wo-local-1',
            tenantId: _tenant,
            fileName: 'photo.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: bytes.length,
            captureSource: 'camera',
            syncStatus: SyncStatus.pending,
            createdAt: owned.createdAt,
            localBlobRef: blob,
            checksum: 'fixture-checksum',
          ),
        );
      }
    });

    test(
      'R-AV reinício reaproveita a foto aceita e preserva conflito remoto',
      () async {
        final first = actions.first;
        await queue.update(first.copyWith(status: SyncStatus.syncing));
        final conflict = actions.last.copyWith(
          status: SyncStatus.conflict,
          lastErrorCode: 'EVIDENCE_CONFLICT',
        );
        await queue.update(conflict);
        final receipt = EvidenceSyncItemResult(
          clientEvidenceId: first.clientActionId,
          status: EvidenceSyncItemStatus.alreadyApplied,
          evidenceId: 'server-photo-1',
        );
        final remote = _FakeEvidenceApi(_response(alreadyApplied: [receipt]));
        final service = EvidenceSyncReplayService(
          queue: queue,
          api: remote,
          entityUpdater: buildEvidenceSyncEntityUpdater(store),
        );
        await SyncQueueReclaimService(
          queue: queue,
          expenseChannelOff: () => false,
        ).reclaimTenant(_tenant);
        final result = await service.replayTenant(_tenant);
        expect(remote.sendCount, 1);
        expect(remote.captured!.single.clientActionId, first.clientActionId);
        expect(remote.captured!.single.payload, first.payload);
        expect(result.synced.single.retryCount, first.retryCount);
        expect(
          (await store.findEvidence(ids.first))!.serverId,
          receipt.evidenceId,
        );
        expect(await blobs.load(blobRefs[ids.first]!), bytes);
        expect((await queue.actionsForTenant(_tenant)).last, conflict);
        await service.replayTenant(_tenant);
        expect(remote.sendCount, 1);
      },
    );

    test(
      'G1 reinício com recibo persistido e fila sem pendências envia a foto',
      () async {
        final persisted = InMemorySyncActionStore([
          for (final action in actions)
            action.copyWith(
              status: SyncStatus.synced,
              payload: {
                ...action.payload,
                'evidence_id': 'server-${action.clientActionId}',
              },
            ),
        ]);
        final restarted = PersistentSyncQueueRepository(persisted);
        final service = EvidenceSyncReplayService(
          queue: restarted,
          api: api,
          entityUpdater: buildEvidenceSyncEntityUpdater(store),
          pendingReceiptIds: store.pendingEvidenceReceiptIds,
        );
        await service.replayTenant(_tenant);
        expect(api.sent, isEmpty);
        for (final id in ids) {
          final photo = (await store.findEvidence(id))!;
          expect(photo.serverId, 'server-$id');
          expect(photo.syncStatus, SyncStatus.synced);
          expect(await blobs.load(blobRefs[id]!), bytes);
        }
        final upload = _PhotoUploadApi()..status = 'stored';
        await EvidenceBinaryUploadService(
          store: store,
          blobStore: blobs,
          api: upload,
          canUpload: (item) async =>
              photoUploadBlockReason(
                item,
                await restarted.actionsForTenant(_tenant),
                'evidence-owner',
              ) ==
              null,
        ).uploadTenant(_tenant);
        expect(
          upload.uploaded,
          unorderedEquals(['server-photo-1', 'server-photo-2']),
        );
        for (final id in ids) {
          expect(await blobs.load(blobRefs[id]!), isNull);
        }
        store.lookups = 0;
        await service.replayTenant(_tenant);
        expect(store.lookups, 0);
        expect(api.sent, isEmpty);
      },
    );

    for (final uploaded in [false, true]) {
      test(
        uploaded
            ? 'G1 uploaded preserva as fotos após sair e entrar de novo'
            : 'G1 recupera o recibo gravado e envia as duas fotos',
        () async {
          queue.afterAck = () {
            queue.afterAck = null;
            auth.leave();
          };
          api.released.complete();
          expect((await replay()).synced, isEmpty);
          final saved = await queue.actionsForTenant(_tenant);
          expect(saved.first.status, SyncStatus.synced);
          expect(saved.first.payload['evidence_id'], 'server-photo-1');
          expect(saved.last, actions.last);
          expect((await store.findEvidence(ids.first))!.serverId, isNull);
          await replay();
          expect((await store.findEvidence(ids.first))!.serverId, isNull);

          auth.enter();
          await replay();
          expect(api.sent, [
            ids,
            [ids.last],
          ]);
          final upload = _PhotoUploadApi()
            ..status = uploaded ? 'uploaded' : 'pending_review';
          EvidenceBinaryUploadService uploader() => EvidenceBinaryUploadService(
            store: store,
            blobStore: blobs,
            api: upload,
            canUpload: (item) async =>
                photoUploadBlockReason(
                  item,
                  await queue.actionsForTenant(_tenant),
                  'evidence-owner',
                ) ==
                null,
          );
          await uploader().uploadTenant(_tenant);
          expect(
            upload.uploaded,
            unorderedEquals(['server-photo-1', 'server-photo-2']),
          );
          if (uploaded) {
            auth.leave();
            expect((await replay()).synced, isEmpty);
            auth.enter();
            await replay();
            await uploader().uploadTenant(_tenant);
            expect(api.sent, [
              ids,
              [ids.last],
            ]);
            expect(
              upload.uploaded,
              unorderedEquals(['server-photo-1', 'server-photo-2']),
            );
            for (final id in ids) {
              final evidence = (await store.findEvidence(id))!;
              expect(evidence.uploadStatus, SyncStatus.synced);
              expect(evidence.uploadedAt, DateTime.utc(2026));
              expect(evidence.localBlobRef, blobRefs[id]);
              expect(await blobs.load(blobRefs[id]!), bytes);
            }
            return;
          }
          await expectConfirmed();
          upload.status = 'stored';
          await uploader().uploadTenant(_tenant);
          await replay();
          await uploader().uploadTenant(_tenant);
          expect(upload.uploaded, hasLength(4));
          for (final id in ids) {
            expect(await blobs.load(blobRefs[id]!), isNull);
            expect(
              (await store.findEvidence(id))!.uploadStatus,
              SyncStatus.synced,
            );
          }
        },
      );
    }

    test(
      'G1 preserva foto de outro titular e decisão local mais nova',
      () async {
        await queue.update(
          actions.first.copyWith(
            userId: 'other-owner',
            status: SyncStatus.synced,
            payload: {...actions.first.payload, 'evidence_id': 'remote-1'},
          ),
        );
        await queue.update(
          actions.last.copyWith(
            status: SyncStatus.synced,
            payload: {...actions.last.payload, 'evidence_id': 'remote-2'},
          ),
        );
        final photo = (await store.findEvidence(ids.last))!;
        await store.saveEvidence(
          photo.copyWith(syncStatus: SyncStatus.conflict),
        );
        await replay();
        expect(api.sent, isEmpty);
        expect((await store.findEvidence(ids.first))!.serverId, isNull);
        expect(
          (await store.findEvidence(ids.last))!.syncStatus,
          SyncStatus.conflict,
        );
      },
    );

    test('Sair na preparação restaura só o item marcado, sem enviar', () async {
      queue.afterMark = (action) async {
        auth.leave();
        // O reclaim pode alcançar a marca enquanto a passada está suspensa.
        await queue.update(reclaimInterruptedSyncing([action]).single);
      };
      expect((await replay()).synced, isEmpty);
      expect(queue.marked, [ids.first]);
      expect(api.sent, isEmpty);
      await expectPending();
    });

    for (final reenterBeforeReply in [false, true]) {
      test(
        'Sair em lote de dois; reentrada antes da resposta=$reenterBeforeReply',
        () async {
          final pass = replay();
          await api.started.future;
          auth.leave();
          if (reenterBeforeReply) auth.enter();
          api.released.complete();
          final result = await pass;
          expect(result.synced, isEmpty);
          expect(result.failed, isEmpty);
          expect(result.conflicts, isEmpty);
          expect(api.sent, [ids]);
          await expectPending();

          if (!reenterBeforeReply) {
            expect((await replay()).synced, isEmpty);
            expect(api.sent, [ids]);
            auth.enter();
          }
          expect(
            (await replay()).synced.map((action) => action.clientActionId),
            ids,
          );
          await replay();
          expect(api.sent, [ids, ids]);
          await expectConfirmed();
        },
      );
    }

    test('renovar mantém o lote vivo e dois gatilhos enviam uma vez', () async {
      final first = replay();
      final second = replay();
      await api.started.future;
      auth.renew();
      api.released.complete();
      await Future.wait([first, second]);
      expect(api.sent, [ids]);
      await expectConfirmed();
    });

    test('troca de senha retém só a passada em curso', () async {
      final pass = replay();
      await api.started.future;
      auth.epoch++;
      api.released.complete();
      expect((await pass).synced, isEmpty);
      await expectPending();
      await replay();
      expect(api.sent, [ids, ids]);
      await expectConfirmed();
    });

    test('erro tardio de transporte não gasta tentativa após Sair', () async {
      api.failFirst = true;
      final pass = replay();
      await api.started.future;
      auth.leave();
      api.released.complete();
      expect((await pass).failed, isEmpty);
      expect(api.sent, [ids]);
      await expectPending();
    });
  });
}
