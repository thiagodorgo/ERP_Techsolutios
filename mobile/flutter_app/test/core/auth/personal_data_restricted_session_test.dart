import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_http_client.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_api.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_sync_service.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_queue.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _RecordingSyncApi implements ExpenseSyncBatchApi {
  final sent = <String>[];

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    sent.addAll(actions.map((action) => action.clientActionId));
    return [
      for (final action in actions)
        SyncActionResult(
          clientActionId: action.clientActionId,
          status: 'processed',
        ),
    ];
  }
}

typedef _Replay = Future<SyncReplayResult> Function(String);

_Replay _expenseReplay(Dio dio, SyncQueueRepository queue) => SyncReplayService(
  queue: queue,
  api: DioExpenseSyncBatchApi(dio),
).replayTenant;

const _tenant = 'tenant-1';
const _owner = 'user-1';
const _restrictedCode = 'personal_data_restricted';

SyncAction _pending(String id, String type, Map<String, Object?> payload) =>
    SyncAction(
      clientActionId: id,
      tenantId: _tenant,
      userId: _owner,
      type: type,
      payload: payload,
      status: SyncStatus.pending,
      retryCount: 1,
      createdAt: DateTime.utc(2026),
    );

void _forbid(
  RequestOptions request,
  RequestInterceptorHandler handler,
  String code,
) {
  handler.reject(
    DioException.badResponse(
      statusCode: 403,
      requestOptions: request,
      response: Response<Object?>(
        requestOptions: request,
        statusCode: 403,
        data: {
          'error': {'code': code},
        },
      ),
    ),
    true,
  );
}

void _respond(
  RequestOptions request,
  RequestInterceptorHandler handler,
  Object body,
) => handler.resolve(Response<Object?>(requestOptions: request, data: body));

final _replayClient = Provider<Dio>(
  (ref) => sessionHttpClient(ref, const ApiConfig()),
);

void _replayRegressionTests() {
  final cases =
      <
        ({
          String name,
          String type,
          Map<String, Object?> payload,
          _Replay Function(Dio, SyncQueueRepository) replay,
        })
      >[
        (
          name: 'despesa',
          type: ExpenseSyncActionTypes.reportCreate,
          payload: {'local_id': 'report-1', 'title': 'Despesa'},
          replay: _expenseReplay,
        ),
        (
          name: 'vistoria',
          type: ChecklistSyncActionTypes.runComplete,
          payload: {'server_run_id': 'run-1'},
          replay: (dio, queue) => ChecklistSyncReplayService(
            queue: queue,
            api: DioChecklistSyncBatchApi(dio),
          ).replayTenant,
        ),
        (
          name: 'evidência de foto',
          type: EvidenceSyncActionTypes.workOrderPhoto,
          payload: {
            'work_order_id': 'server-1',
            'file_name': 'foto.jpg',
            'content_type': 'image/jpeg',
            'size_bytes': 10,
          },
          replay: (dio, queue) => EvidenceSyncReplayService(
            queue: queue,
            api: DioEvidenceSyncBatchApi(dio),
          ).replayTenant,
        ),
        (
          name: 'status de OS',
          type: WorkOrderSyncActionTypes.statusUpdate,
          payload: {'server_id': 'server-1', 'new_status': 'completed'},
          replay: (dio, queue) => WorkOrderSyncReplayService(
            queue: queue,
            api: DioWorkOrderSyncBatchApi(dio),
          ).replayTenant,
        ),
        (
          name: 'km de abastecimento',
          type: ExpenseSyncActionTypes.itemCreate,
          payload: {
            'report_id': 'server-report',
            'report_local_id': 'report-1',
            'category_key': 'fuel',
            'odometer_km': '12345',
          },
          replay: _expenseReplay,
        ),
      ];

  ProviderContainer openApp(
    InMemorySyncActionStore store,
    bool Function() blocked,
  ) {
    FlutterSecureStorage.setMockInitialValues({});
    const storage = SecureAuthTokenStorage(FlutterSecureStorage());
    final authClient = Dio();
    addTearDown(authClient.close);
    authClient.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          final personalData = {
            'falta': blocked() ? ['cpf'] : <String>[],
            'prazoEm': '2099-01-01T00:00:00.000Z',
            'bloqueado': blocked(),
          };
          if (request.path == '/api/v1/me') {
            _respond(request, handler, {
              'data': {'personalData': personalData},
            });
            return;
          }
          expect(request.path, '/api/v1/auth/login');
          _respond(request, handler, {
            'data': {
              'accessToken': 'access',
              'expiresIn': 900,
              'user': {
                'id': _owner,
                'tenant_id': _tenant,
                'email': 'user@example.test',
              },
              'personalData': {
                ...personalData,
                'falta': ['cpf'],
              },
            },
          });
        },
      ),
    );
    final container = ProviderContainer(
      overrides: [
        authTokenStorageProvider.overrideWithValue(storage),
        authRepositoryProvider.overrideWithValue(
          DioAuthRepository(client: authClient, storage: storage),
        ),
        syncActionStoreProvider.overrideWithValue(store),
      ],
    );
    addTearDown(container.dispose);
    return container;
  }

  for (final entry in cases) {
    test('G1 · ${entry.name}: 403 restrito preserva e retoma a ação', () async {
      final item = _pending('offline-1', entry.type, entry.payload);
      final other = item.copyWith(
        clientActionId: 'other-owner',
        userId: 'user-2',
      );
      final store = InMemorySyncActionStore([item, other]);
      var blocked = false;
      final app = openApp(store, () => blocked);
      await app.read(authStateProvider.future);
      final auth = app.read(authStateProvider.notifier);
      await auth.login(email: 'user@example.test', password: 'test-password');
      final client = app.read(_replayClient);
      addTearDown(client.close);
      final sent = <String>[];
      client.interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) {
            final data = request.data as Map;
            final action = (data['actions'] as List).single as Map;
            final id =
                (action['client_action_id'] ??
                        action['clientActionId'] ??
                        action['client_evidence_id'])
                    as String;
            sent.add(id);
            if (blocked) {
              _forbid(request, handler, _restrictedCode);
              return;
            }
            _respond(request, handler, {
              'data': {
                'results': [
                  {'clientActionId': id, 'status': 'processed'},
                ],
                'accepted': [
                  {
                    'client_evidence_id': id,
                    'evidence_id': 'photo-1',
                    'client_action_id': id,
                  },
                ],
              },
            });
          },
        ),
      );
      final replay = entry.replay(
        client,
        app.read(replaySyncQueueRepositoryProvider),
      );
      blocked = true;
      await replay(_tenant);
      expect(await store.load(), unorderedEquals([item, other]));
      expect(
        app.read(authStateProvider).requireValue.status,
        AuthStatus.personalDataRestricted,
      );
      expect(
        app.read(authStateProvider).requireValue.personalData?.missingFields,
        ['cpf'],
      );
      await replay(_tenant);
      expect(sent, ['offline-1']);

      blocked = false;
      await auth.reloadPersonalDataStatus();
      expect(app.read(authStateProvider).requireValue.isAuthenticated, isTrue);
      await replay(_tenant);
      await replay(_tenant);
      expect(sent, ['offline-1', 'offline-1']);
      final saved = await store.load();
      expect(
        saved.singleWhere((action) => action.userId == _owner).status,
        SyncStatus.synced,
      );
      expect(saved.singleWhere((action) => action.userId == 'user-2'), other);
    });
  }

  test(
    'G1 · autoridade: pausa a fila da credencial com a mesma chave',
    () async {
      final store = InMemoryAuthorityRemovalStore();
      final item = _pending('offline-1', kAuthorityRemovalActionType, {
        'client_action_id': 'offline-1',
      });
      final second = item.copyWith(
        clientActionId: 'offline-2',
        payload: {'client_action_id': 'offline-2'},
      );
      await store.saveQueue([item, second]);
      final queue = AuthorityRemovalQueue(
        store,
        blobStore: InMemoryEvidenceBlobStore(),
      );
      final client = Dio();
      addTearDown(client.close);
      var blocked = true;
      final sent = <String>[];
      client.interceptors.add(
        InterceptorsWrapper(
          onRequest: (request, handler) {
            sent.add((request.data as Map)['client_action_id'] as String);
            if (blocked) {
              _forbid(request, handler, _restrictedCode);
              return;
            }
            handler.resolve(
              Response<Object?>(
                requestOptions: request,
                statusCode: 200,
                data: {
                  'data': {'received': true},
                },
              ),
            );
          },
        ),
      );
      final repository = AuthorityRepository(erpDio: client, portalDio: client);
      Future<void> drain() => queue.drain(
        _owner,
        stillOwner: () => true,
        send: (body) => repository.sendRemoval('authority-token', body),
      );
      await drain();
      expect(await store.loadQueue(), [item, second]);
      expect(sent, ['offline-1']);
      blocked = false;
      await drain();
      await drain();
      expect(sent, ['offline-1', 'offline-1', 'offline-2']);
      expect((await store.loadQueue()).map((action) => action.status), [
        SyncStatus.synced,
        SyncStatus.synced,
      ]);
    },
  );

  test('G1 · lote de despesa mantém o aceite anterior ao 403', () async {
    final first = _pending('accepted', ExpenseSyncActionTypes.reportCreate, {
      'local_id': 'report-local',
    });
    final second = _pending('denied', ExpenseSyncActionTypes.reportCreate, {});
    final third = second.copyWith(clientActionId: 'untouched');
    final dependent = _pending('dependent', ExpenseSyncActionTypes.itemCreate, {
      'report_local_id': 'report-local',
      'category_key': 'fuel',
    });
    final store = InMemorySyncActionStore([first, second, third, dependent]);
    var blocked = false;
    var denySecond = true;
    final app = openApp(store, () => blocked);
    await app.read(authStateProvider.future);
    final auth = app.read(authStateProvider.notifier);
    await auth.login(email: 'user@example.test', password: 'test-password');
    final client = app.read(_replayClient);
    addTearDown(client.close);
    final sent = <String>[];
    client.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          final actions = (request.data as Map)['actions'] as List;
          final id = (actions.single as Map)['clientActionId'] as String;
          sent.add(id);
          if (denySecond && id == second.clientActionId) {
            blocked = true;
            _forbid(request, handler, _restrictedCode);
            return;
          }
          _respond(request, handler, {
            'results': [
              {
                'clientActionId': id,
                'status': 'processed',
                if (id == first.clientActionId) 'resultRef': 'server-report',
              },
            ],
          });
        },
      ),
    );
    final replay = _expenseReplay(
      client,
      app.read(replaySyncQueueRepositoryProvider),
    );
    final paused = await replay(_tenant);
    expect(paused.synced.map((a) => a.clientActionId), ['accepted']);
    expect(
      await store.load(),
      containsAll([
        second,
        third,
        dependent.copyWith(
          payload: {...dependent.payload, 'report_id': 'server-report'},
        ),
      ]),
    );
    expect(sent, ['accepted', 'denied']);
    blocked = false;
    denySecond = false;
    await auth.reloadPersonalDataStatus();
    await replay(_tenant);
    await replay(_tenant);
    expect(sent, ['accepted', 'denied', 'denied', 'untouched', 'dependent']);
  });

  test('G1 · foto binária mantém o arquivo e a chave até o aceite', () async {
    final store = InMemoryWorkOrderLocalStore();
    final blobs = InMemoryEvidenceBlobStore();
    final bytes = Uint8List.fromList([1, 2]);
    final blob = await blobs.save(bytes, contentType: 'image/jpeg');
    const checksum = 'test-checksum';
    await store.saveEvidence(
      WorkOrderEvidence(
        localId: 'photo-local',
        workOrderLocalId: 'work-order-local',
        tenantId: _tenant,
        fileName: 'photo.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: bytes.length,
        captureSource: 'camera',
        syncStatus: SyncStatus.synced,
        createdAt: DateTime.utc(2026),
        checksum: checksum,
        serverId: 'photo-server',
        uploadStatus: SyncStatus.pending,
        localBlobRef: blob,
      ),
    );
    final client = Dio();
    addTearDown(client.close);
    var blocked = true;
    final sent = <String>[];
    client.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          sent.add(
            Map.fromEntries(
              (request.data as FormData).fields,
            )['client_evidence_id']!,
          );
          if (blocked) {
            _forbid(request, handler, _restrictedCode);
            return;
          }
          _respond(request, handler, {
            'data': {
              'evidence_id': 'photo-server',
              'file_id': 'file-1',
              'status': 'stored',
              'size_bytes': bytes.length,
              'mime_type': 'image/jpeg',
              'sha256': checksum,
              'uploaded_at': '2026-12-28T04:00:00Z',
            },
          });
        },
      ),
    );
    final upload = EvidenceBinaryUploadService(
      store: store,
      blobStore: blobs,
      api: DioEvidenceUploadApi(client),
      canUpload: (_) async => true,
    );
    await upload.uploadTenant(_tenant);
    expect(
      (await store.findEvidence('photo-local'))?.uploadStatus,
      SyncStatus.pending,
    );
    expect(await blobs.load(blob), bytes);
    blocked = false;
    await upload.uploadTenant(_tenant);
    await upload.uploadTenant(_tenant);
    expect(sent, ['photo-local', 'photo-local']);
    expect(
      (await store.findEvidence('photo-local'))?.uploadStatus,
      SyncStatus.synced,
    );
  });

  test('G1 · telemetria de km mantém o evento intacto até o aceite', () async {
    final event = TelemetryEvent(
      localId: 'local-position',
      userId: _owner,
      tenantId: _tenant,
      clientActionId: 'offline-position',
      eventType: TelemetryEventType.heartbeat,
      capturedAt: DateTime.utc(2026),
      syncStatus: SyncStatus.pending,
      retryCount: 1,
      createdAt: DateTime.utc(2026),
      latitude: -23.5,
      longitude: -46.6,
    );
    final store = InMemoryTelemetryLocalStore([event]);
    final client = Dio();
    addTearDown(client.close);
    var blocked = true;
    final sent = <String>[];
    client.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          final events = (request.data as Map)['events'] as List;
          final id = (events.single as Map)['client_action_id'] as String;
          sent.add(id);
          if (blocked) {
            _forbid(request, handler, _restrictedCode);
            return;
          }
          _respond(request, handler, {
            'results': [
              {'client_action_id': id, 'status': 'accepted'},
            ],
          });
        },
      ),
    );
    final replay = TelemetrySyncService(
      userId: _owner,
      store: store,
      api: DioTelemetryApi(client),
    );
    await replay.flushTenant(_tenant);
    expect(await store.eventsForTenant(_tenant), [event]);
    blocked = false;
    await replay.flushTenant(_tenant);
    await replay.flushTenant(_tenant);
    expect(sent, ['offline-position', 'offline-position']);
    expect(await store.eventsForTenant(_tenant), isEmpty);
  });

  test('G1 · 403 comum continua conflito SESSION_FORBIDDEN', () async {
    final item = _pending('offline-1', ExpenseSyncActionTypes.reportCreate, {});
    final store = InMemorySyncActionStore([item]);
    final app = openApp(store, () => false);
    await app.read(authStateProvider.future);
    await app
        .read(authStateProvider.notifier)
        .login(email: 'user@example.test', password: 'test-password');
    final client = app.read(_replayClient);
    addTearDown(client.close);
    client.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) => _forbid(request, handler, 'forbidden'),
      ),
    );
    final result = await _expenseReplay(
      client,
      app.read(replaySyncQueueRepositoryProvider),
    )(_tenant);
    expect(result.conflicts.single.lastErrorCode, 'SESSION_FORBIDDEN');
    expect((await store.load()).single.status, SyncStatus.conflict);
    expect(app.read(authStateProvider).requireValue.isAuthenticated, isTrue);
  });
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  _replayRegressionTests();

  test('T-24: sessão restrita segura a fila do dono até a liberação', () async {
    FlutterSecureStorage.setMockInitialValues({});
    const storage = SecureAuthTokenStorage(FlutterSecureStorage());
    final action = SyncAction(
      clientActionId: 'offline-report',
      tenantId: 'tenant-1',
      userId: 'user-1',
      type: ExpenseSyncActionTypes.reportCreate,
      payload: const {'local_id': 'report-1', 'title': 'Despesa'},
      status: SyncStatus.pending,
      createdAt: DateTime.utc(2026),
    );
    final otherOwner = action.copyWith(
      clientActionId: 'other-owner',
      userId: 'user-2',
    );
    final store = InMemorySyncActionStore([action, otherOwner]);
    final sync = _RecordingSyncApi();
    Map<String, Object?>? personalData = {
      'falta': ['cpf'],
      'prazoEm': '2099-01-01T00:00:00.000Z',
      'bloqueado': true,
    };
    var meForbidden = true;
    var meReads = 0;
    final client = Dio();
    addTearDown(client.close);
    client.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) {
          if (request.path == '/api/v1/me') {
            meReads++;
            expect(request.headers['Authorization'], 'Bearer access');
            final response = Response<Object?>(
              requestOptions: request,
              statusCode: meForbidden ? 403 : 200,
              data: meForbidden
                  ? {
                      'error': {'code': 'personal_data_restricted'},
                    }
                  : {
                      'data': {'personalData': personalData},
                    },
            );
            if (meForbidden) {
              handler.reject(
                DioException.badResponse(
                  statusCode: 403,
                  requestOptions: request,
                  response: response,
                ),
              );
            } else {
              handler.resolve(response);
            }
            return;
          }
          expect(request.path, '/api/v1/auth/login');
          handler.resolve(
            Response<Object?>(
              requestOptions: request,
              data: {
                'data': {
                  'accessToken': 'access',
                  'expiresIn': 900,
                  'user': {
                    'id': 'user-1',
                    'tenant_id': 'tenant-1',
                    'email': 'user@example.test',
                  },
                  'personalData': ?personalData,
                },
              },
            ),
          );
        },
      ),
    );
    ProviderContainer openApp() {
      final container = ProviderContainer(
        overrides: [
          authTokenStorageProvider.overrideWithValue(storage),
          authRepositoryProvider.overrideWithValue(
            DioAuthRepository(client: client, storage: storage),
          ),
          syncActionStoreProvider.overrideWithValue(store),
          syncBatchApiProvider.overrideWithValue(sync),
        ],
      );
      addTearDown(container.dispose);
      return container;
    }

    Future<void> login(ProviderContainer container) async {
      await container.read(authStateProvider.future);
      await container
          .read(authStateProvider.notifier)
          .login(email: 'user@example.test', password: 'test-password');
    }

    Future<void> replay(ProviderContainer container) async {
      await container.read(syncReplayServiceProvider).replayTenant('tenant-1');
    }

    final first = openApp();
    await login(first);
    await replay(first);
    expect(sync.sent, isEmpty);
    expect(await store.load(), [action, otherOwner]);
    final restricted = first.read(authStateProvider).requireValue;
    expect(restricted.status, AuthStatus.personalDataRestricted);
    expect(restricted.isPasswordChangeRequired, isFalse);
    expect(restricted.session?.user.sub, 'user-1');
    expect(first.read(sessionKeyProvider), isNull);

    final reopened = openApp();
    final restored = await reopened.read(authStateProvider.future);
    expect(meReads, 1);
    expect(restored.personalData, restricted.personalData);
    expect(restored.personalData?.missingFields, ['cpf']);
    expect(restored.personalData?.deadline, DateTime.utc(2099));
    await replay(reopened);
    expect(sync.sent, isEmpty);
    expect(await store.load(), [action, otherOwner]);

    meForbidden = false;
    personalData = {
      'falta': ['phone'],
      'prazoEm': '2000-01-01T00:00:00.000Z',
      'bloqueado': false,
    };
    await login(reopened);
    final advisory = reopened.read(authStateProvider).requireValue;
    expect(advisory.isAuthenticated, isTrue);
    expect(advisory.personalData?.missingFields, ['phone']);
    expect(advisory.personalData?.deadline, DateTime.utc(2000));
    expect(await store.load(), [action, otherOwner]);
    await replay(reopened);
    expect(sync.sent, ['offline-report']);
    final queue = await store.load();
    expect(
      queue
          .singleWhere((item) => item.clientActionId == 'offline-report')
          .status,
      SyncStatus.synced,
    );
    expect(queue.singleWhere((item) => item.userId == 'user-2'), otherOwner);

    final notifier = reopened.read(authStateProvider.notifier);
    personalData = {
      ...personalData,
      'falta': ['cpf', 'phone'],
    };
    await notifier.reloadPersonalDataStatus();
    expect(
      reopened.read(authStateProvider).requireValue.personalData?.missingFields,
      ['cpf', 'phone'],
    );
    meForbidden = true;
    await notifier.reloadPersonalDataStatus();
    final blockedAgain = reopened.read(authStateProvider).requireValue;
    expect(blockedAgain.isPersonalDataRestricted, isTrue);
    expect(blockedAgain.personalData?.missingFields, ['cpf', 'phone']);
    expect(reopened.read(sessionKeyProvider), isNull);

    personalData = null;
    await login(reopened);
    final legacy = reopened.read(authStateProvider).requireValue;
    expect(legacy.isAuthenticated, isTrue);
    expect(legacy.personalData, isNull);
  });
}
