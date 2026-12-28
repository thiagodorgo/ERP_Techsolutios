import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/auth_interceptor.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_session_storage.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_removals_controller.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _draft = AuthorityRemovalDraft(plate: 'ABC1D23', location: 'Rua A');
const _target = '0f8fad5b-d9cb-469f-a165-70867728950e';

AuthoritySession _session(String owner, String token) => AuthoritySession(
  token: token,
  authorityName: 'Autoridade',
  locationNoticeRequired: false,
  capabilities: const {'request_removal', 'my_requests'},
  credentialKey: owner,
);

class _Auth extends AuthorityAuthNotifier {
  @override
  Future<AuthorityAuthState> build() async =>
      AuthorityAuthState.authenticated(_session('dono', 'anterior'));

  void enter(String owner) => state = AsyncData(
    AuthorityAuthState.authenticated(_session(owner, 'novo')),
  );
}

class _Store extends InMemoryAuthorityRemovalStore {
  final snapshotStarted = Completer<void>();
  Completer<void>? snapshotResponse;

  @override
  Future<void> writeSnapshot(String owner, AuthoritySnapshot snapshot) async {
    final gate = snapshotResponse;
    if (gate != null && !gate.isCompleted) {
      snapshotStarted.complete();
      await gate.future;
    }
    await super.writeSnapshot(owner, snapshot);
  }
}

class _Fixture {
  _Fixture() {
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (options, handler) {
          final response = Response<Object?>(
            requestOptions: options,
            statusCode: 200,
          );
          if (options.path.endsWith('/logout')) {
            final gate = logoutResponse;
            if (gate == null) {
              handler.resolve(response);
            } else {
              logoutStarted.complete();
              unawaited(gate.future.then((_) => handler.resolve(response)));
            }
          } else if (options.path.endsWith('/photos')) {
            photos.add((options.data as FormData).fields.single.value);
            final gate = photoResponse;
            if (gate != null && !gate.isCompleted) {
              photoStarted.complete();
              unawaited(
                gate.future.then((_) {
                  handler.resolve(
                    response
                      ..data = {
                        'data': {'status': 'stored'},
                      },
                  );
                }),
              );
            } else {
              handler.resolve(
                response
                  ..data = {
                    'data': {'status': 'stored'},
                  },
              );
            }
          } else if (options.method == 'GET') {
            reads++;
            final gate = listResponse;
            if (gate != null && !gate.isCompleted) {
              listStarted.complete();
              unawaited(
                gate.future.then((_) {
                  handler.resolve(
                    response
                      ..data = {
                        'data': {'items': [], 'next_cursor': 'next'},
                      },
                  );
                }),
              );
            } else {
              handler.resolve(
                response
                  ..data = {
                    'data': {'items': []},
                  },
              );
            }
          } else {
            final id = (options.data as Map)['client_action_id'] as String;
            sends.add(id);
            final gate = removalResponse;
            if (gate != null && !gate.isCompleted) {
              removalStarted.complete();
              unawaited(
                gate.future.then((code) {
                  if (code == 0) {
                    handler.reject(
                      DioException(
                        requestOptions: options,
                        error: const SessionChangedLocalError(),
                      ),
                    );
                  } else if (code == 200) {
                    accepted.add(id);
                    handler.resolve(response..data = _receipt);
                  } else {
                    handler.reject(
                      DioException.badResponse(
                        statusCode: code,
                        requestOptions: options,
                        response: Response(
                          requestOptions: options,
                          statusCode: code,
                        ),
                      ),
                    );
                  }
                }),
              );
            } else {
              accepted.add(id);
              handler.resolve(response..data = _receipt);
            }
          }
        },
      ),
    );
    container = ProviderContainer(
      overrides: [
        authorityAuthStateProvider.overrideWith(() => auth),
        authorityRepositoryProvider.overrideWithValue(
          AuthorityRepository(erpDio: dio, portalDio: dio),
        ),
        authoritySessionStorageProvider.overrideWithValue(
          InMemoryAuthoritySessionStorage(),
        ),
        authorityRemovalStoreProvider.overrideWithValue(store),
        evidenceBlobStoreProvider.overrideWithValue(blobs),
      ],
    );
    addTearDown(() => dio.close(force: true));
    addTearDown(container.dispose);
  }

  static const _receipt = {
    'data': {'received': true, 'photo_target_ref': _target},
  };
  final dio = Dio();
  final auth = _Auth();
  final store = _Store();
  final blobs = InMemoryEvidenceBlobStore();
  final sends = <String>[];
  final accepted = <String>{};
  final photos = <String>[];
  final logoutStarted = Completer<void>();
  Completer<void>? logoutResponse;
  final removalStarted = Completer<void>();
  final photoStarted = Completer<void>();
  final listStarted = Completer<void>();
  Completer<int>? removalResponse;
  Completer<void>? photoResponse;
  Completer<void>? listResponse;
  int reads = 0;
  late final ProviderContainer container;

  AuthorityRemovalsController get controller =>
      container.read(authorityRemovalsProvider.notifier);

  Future<void> start() async {
    await container.read(authorityAuthStateProvider.future);
    final ready = Completer<void>();
    container.listen(authorityRemovalsProvider, (_, next) {
      if (!ready.isCompleted && !next.loading && !next.refreshing) {
        ready.complete();
      }
    });
    await ready.future;
    reads = 0;
  }

  Future<SyncAction> enqueue({
    List<AuthorityRemovalPhotoInput> photos = const [],
  }) => container
      .read(authorityRemovalQueueProvider)
      .enqueue('dono', _draft, photos: photos);
}

void main() {
  for (final result in [400, 200]) {
    test(
      'logout com dois pedidos e resposta tardia $result preserva os dois',
      () async {
        final fixture = _Fixture();
        await fixture.start();
        final first = await fixture.enqueue();
        final second = await fixture.enqueue();
        fixture.removalResponse = Completer<int>();
        final sync = fixture.controller.sync();
        await fixture.removalStarted.future;

        await fixture.auth.logout();
        fixture.removalResponse!.complete(result);
        await sync;

        final actions = await fixture.store.loadQueue();
        expect(fixture.sends, [first.clientActionId]);
        expect(actions.map((action) => action.clientActionId), [
          first.clientActionId,
          second.clientActionId,
        ]);
        expect(actions.map((action) => action.status), [
          SyncStatus.pending,
          SyncStatus.pending,
        ]);
        expect(actions.map((action) => action.retryCount), [0, 0]);
        expect(fixture.reads, 0);
        expect(await fixture.store.readSnapshot('dono'), isNull);

        fixture.auth.enter('dono');
        await fixture.controller.sync();
        expect(fixture.sends, [
          first.clientActionId,
          first.clientActionId,
          second.clientActionId,
        ]);
        expect(fixture.accepted, {first.clientActionId, second.clientActionId});
      },
    );
  }

  test(
    'troca de credencial durante envio preserva pendências da anterior',
    () async {
      final fixture = _Fixture();
      await fixture.start();
      final first = await fixture.enqueue();
      await fixture.enqueue();
      fixture.removalResponse = Completer<int>();
      final sync = fixture.controller.sync();
      await fixture.removalStarted.future;

      fixture.auth.enter('outra');
      fixture.removalResponse!.complete(400);
      await sync;

      expect(fixture.sends, [first.clientActionId]);
      final actions = await fixture.store.loadQueue();
      expect(actions.map((action) => action.userId), ['dono', 'dono']);
      expect(actions.map((action) => action.status), [
        SyncStatus.pending,
        SyncStatus.pending,
      ]);
    },
  );

  test(
    'logout com foto em voo mantém a chave e o arquivo para repetir',
    () async {
      final fixture = _Fixture();
      await fixture.start();
      final photo = AuthorityRemovalPhotoInput(
        Uint8List.fromList([1, 2, 3]),
        'foto.jpg',
        'image/jpeg',
      );
      await fixture.enqueue(photos: [photo, photo]);
      fixture.photoResponse = Completer<void>();
      final sync = fixture.controller.sync();
      await fixture.photoStarted.future;
      final queuedPhotos = (await fixture.store.loadQueue())
          .where((action) => action.type == kAuthorityRemovalPhotoActionType)
          .toList();

      await fixture.auth.logout();
      fixture.photoResponse!.complete();
      await sync;

      expect(fixture.photos, [queuedPhotos.first.clientActionId]);
      final remaining = (await fixture.store.loadQueue()).where(
        (action) => action.type == kAuthorityRemovalPhotoActionType,
      );
      expect(
        remaining.map((action) => action.clientActionId),
        queuedPhotos.map((action) => action.clientActionId),
      );
      for (final action in remaining) {
        expect(action.status, SyncStatus.pending);
        expect(
          await fixture.blobs.load(action.payload['blob_ref'] as String),
          photo.bytes,
        );
      }
      expect(fixture.reads, 0);
    },
  );

  test(
    'logout interrompe o lote enquanto a revogação remota está em voo',
    () async {
      final fixture = _Fixture();
      await fixture.start();
      final first = await fixture.enqueue();
      await fixture.enqueue();
      fixture.removalResponse = Completer<int>();
      fixture.logoutResponse = Completer<void>();
      final sync = fixture.controller.sync();
      await fixture.removalStarted.future;

      final logout = fixture.auth.logout();
      await fixture.logoutStarted.future;
      final sessionDuringLogout = fixture.container
          .read(authorityAuthStateProvider)
          .asData
          ?.value
          .session;
      fixture.removalResponse!.complete(400);
      await sync;
      fixture.logoutResponse!.complete();
      await logout;

      expect(sessionDuringLogout, isNull);
      expect(fixture.sends, [first.clientActionId]);
      final actions = await fixture.store.loadQueue();
      expect(actions.map((action) => action.status), [
        SyncStatus.pending,
        SyncStatus.pending,
      ]);
    },
  );

  for (final result in [0, 401]) {
    test('pausa de sessão $result impede outro envio e Meus pedidos', () async {
      final fixture = _Fixture();
      await fixture.start();
      final first = await fixture.enqueue();
      await fixture.enqueue();
      fixture.removalResponse = Completer<int>();
      final sync = fixture.controller.sync();
      await fixture.removalStarted.future;
      final concurrent = fixture.controller.sync();

      fixture.removalResponse!.complete(result);
      await Future.wait([sync, concurrent]);
      await fixture.controller.sync();

      expect(fixture.sends, [first.clientActionId]);
      final actions = await fixture.store.loadQueue();
      expect(actions.map((action) => action.status), [
        SyncStatus.pending,
        SyncStatus.pending,
      ]);
      expect(actions.map((action) => action.retryCount), [0, 0]);
      expect(fixture.reads, 0);
    });
  }

  test(
    'logout durante Meus pedidos impede outra página e novo instantâneo',
    () async {
      final fixture = _Fixture();
      await fixture.start();
      fixture.listResponse = Completer<void>();
      final sync = fixture.controller.sync();
      await fixture.listStarted.future;

      await fixture.auth.logout();
      fixture.listResponse!.complete();
      await sync;

      expect(fixture.reads, 1);
      expect(await fixture.store.readSnapshot('dono'), isNull);
    },
  );

  test(
    'logout durante gravação do instantâneo impede limpeza da fila',
    () async {
      final fixture = _Fixture();
      await fixture.start();
      final previous = await fixture.enqueue();
      await fixture.store.saveQueue([
        previous.copyWith(
          status: SyncStatus.synced,
          processedAt: DateTime.utc(2000),
        ),
      ]);
      fixture.store.snapshotResponse = Completer<void>();
      final sync = fixture.controller.sync();
      await fixture.store.snapshotStarted.future;

      final locallySignedOut = Completer<void>();
      fixture.container.listen(authorityAuthStateProvider, (_, next) {
        if (next.asData?.value.session == null &&
            !locallySignedOut.isCompleted) {
          locallySignedOut.complete();
        }
      });
      final logout = fixture.auth.logout();
      await locallySignedOut.future;
      fixture.store.snapshotResponse!.complete();
      await Future.wait([sync, logout]);

      expect(
        (await fixture.store.loadQueue()).single.clientActionId,
        previous.clientActionId,
      );
      expect(await fixture.store.readSnapshot('dono'), isNull);
    },
  );
}
