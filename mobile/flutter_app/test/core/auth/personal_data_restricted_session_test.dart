import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_replay_service.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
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

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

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
