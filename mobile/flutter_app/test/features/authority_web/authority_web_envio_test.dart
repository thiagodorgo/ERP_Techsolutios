import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/config/server_config.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_bridge.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_removals_controller.dart';
import 'package:erp_techsolutions_mobile/features/authority_web/authority_web_photo.dart';
import 'package:erp_techsolutions_mobile/features/authority_web/authority_web_scope.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const draft = AuthorityRemovalDraft(plate: 'ABC1D23');
const row = {'plate': 'ABC1D23', 'situation': 'received'};
const received = {'received': true};

class AuthorityWebTestTab {
  AuthorityWebTestTab({
    NetworkStatus initial = NetworkStatus.online,
    EvidencePickerService photoPicker = const AuthorityWebPhotoPicker(),
  }) : network = ManualConnectivitySource(initial) {
    final dio = Dio();
    dio.interceptors.add(
      InterceptorsWrapper(
        onRequest: (request, handler) async {
          calls.add(request);
          try {
            final data = await respond(request);
            handler.resolve(
              Response<Object?>(
                requestOptions: request,
                statusCode: 200,
                data: {'data': data},
              ),
            );
          } on DioException catch (error) {
            handler.reject(error);
          }
        },
      ),
    );
    container = ProviderContainer(
      overrides: [
        ...authorityWebOverrides(photoPicker: photoPicker),
        connectivitySourceProvider.overrideWithValue(network),
        authorityConfigurationErrorProvider.overrideWithValue(null),
        currentSyncUserIdProvider.overrideWithValue(null),
        authorityRepositoryProvider.overrideWithValue(
          AuthorityRepository(erpDio: dio, portalDio: dio),
        ),
      ],
    );
    container.read(connectivityBridgeProvider);
    addTearDown(() {
      container.dispose();
      network.dispose();
      dio.close(force: true);
    });
  }

  final ManualConnectivitySource network;
  final calls = <RequestOptions>[];
  late final ProviderContainer container;
  FutureOr<Map<String, Object?>> Function(RequestOptions) respond = (request) =>
      switch (request.path) {
        '/portal/v1/authority-mobile/challenge' => {
          'challengeId': 'desafio',
          'salt': 'sal',
          'difficulty': 1,
        },
        '/api/v1/auth/login' => {
          'principal_kind': 'authority',
          'session': 'token',
        },
        '/portal/v1/authority-mobile/bootstrap' => {
          'principal_kind': 'authority',
          'authorityName': 'Autoridade',
          'locationNoticeRequired': false,
          'capabilities': ['request_removal', 'my_requests'],
        },
        kAuthorityRemovalsPath when request.method == 'GET' => {
          'items': [row],
        },
        kAuthorityRemovalsPath => received,
        _ => {},
      };

  AuthorityRemovalsController get controller =>
      container.read(authorityRemovalsProvider.notifier);
  AuthorityRemovalsState get state => container.read(authorityRemovalsProvider);
  Iterable<RequestOptions> get gets =>
      calls.where((r) => r.path == kAuthorityRemovalsPath && r.method == 'GET');
  Iterable<RequestOptions> get posts => calls.where(
    (r) => r.path == kAuthorityRemovalsPath && r.method == 'POST',
  );
  List<String> get keys =>
      posts.map((r) => r.data['client_action_id'] as String).toList();

  Future<void> settle() async {
    await container.pump();
    await Future<void>.delayed(Duration.zero);
  }

  Future<void> waitForState(bool Function(AuthorityRemovalsState) ready) async {
    final done = Completer<void>();
    final subscription = container.listen(authorityRemovalsProvider, (_, next) {
      if (ready(next) && !done.isCompleted) done.complete();
    }, fireImmediately: true);
    try {
      await done.future;
    } finally {
      subscription.close();
    }
  }

  Future<void> authenticate(
    String token, {
    bool canUploadPhotos = false,
  }) async {
    await container
        .read(authoritySessionStorageProvider)
        .write(
          AuthoritySession(
            token: token,
            authorityName: token,
            credentialKey: token,
            locationNoticeRequired: false,
            capabilities: const {'request_removal', 'my_requests'},
            canUploadPhotos: canUploadPhotos,
          ),
        );
    container.invalidate(authorityAuthStateProvider);
    await container.read(authorityAuthStateProvider.future);
    await waitForState((state) => !state.loading);
  }
}

DioException responseError(RequestOptions request, int status) =>
    DioException.badResponse(
      statusCode: status,
      requestOptions: request,
      response: Response<void>(requestOptions: request, statusCode: status),
    );

void main() {
  final photo = AuthorityRemovalPhotoInput(
    Uint8List.fromList([1, 2, 3]),
    'foto.jpg',
    'image/jpeg',
  );

  test('F7: anexa ao recibo e conta apenas as fotos armazenadas', () async {
    const target = '19f14dab-6af4-4879-855a-a03ea9a363b2';
    const photoPath = '$kAuthorityRemovalsPath/$target/photos';
    final tab = AuthorityWebTestTab();
    await tab.authenticate('sessao', canUploadPhotos: true);
    final photoKeys = <String>[];
    tab.respond = (request) async {
      if (request.method == 'GET') return {'items': []};
      if (request.path == kAuthorityRemovalsPath) {
        return {...received, 'photo_target_ref': target};
      }
      expect(request.path, photoPath);
      expect(request.headers[kAuthoritySessionHeader], 'sessao');
      final body = request.data as FormData;
      expect(body.fields.single.key, 'photo_client_action_id');
      photoKeys.add(body.fields.single.value);
      expect(body.files.single.key, 'file');
      expect(body.files.single.value.contentType.toString(), 'image/jpeg');
      expect(
        await body.files.single.value
            .finalize()
            .expand((bytes) => bytes)
            .toList(),
        [1, 2, 3],
      );
      return {'status': photoKeys.length == 1 ? 'rejected' : 'stored'};
    };
    final results = <int>[];
    final id = await tab.controller.submit(
      draft,
      photos: [photo, photo],
      onPhotosNotSaved: results.add,
    );

    expect(id, isNotNull);
    expect(tab.keys, [id]);
    expect(photoKeys.toSet(), hasLength(2));
    expect(photoKeys, isNot(contains(id)));
    expect(results, [1]);
    expect(tab.state.local, isEmpty);
  });

  test('F7: sem concessão de foto o pedido segue sem anexos', () async {
    final tab = AuthorityWebTestTab();
    await tab.authenticate('sessao');
    tab.respond = (request) => request.method == 'GET'
        ? {'items': []}
        : {
            ...received,
            'photo_target_ref': '19f14dab-6af4-4879-855a-a03ea9a363b2',
          };
    final results = <int>[];
    final result = await tab.controller.submit(
      draft,
      photos: [photo],
      onPhotosNotSaved: results.add,
    );

    expect(result, isNotNull);
    expect(tab.keys, [result]);
    expect(tab.calls.where((r) => r.path.endsWith('/photos')), isEmpty);
    expect(results, [1]);
  });

  test(
    'F7: troca de sessão encerra o envio das fotos da sessão anterior',
    () async {
      final tab = AuthorityWebTestTab();
      await tab.authenticate('antiga', canUploadPhotos: true);
      final firstPhoto = Completer<void>();
      final photoResponse = Completer<Map<String, Object?>>();
      tab.respond = (request) {
        if (request.method == 'GET') return {'items': []};
        if (request.path == kAuthorityRemovalsPath) {
          return {
            ...received,
            'photo_target_ref': '19f14dab-6af4-4879-855a-a03ea9a363b2',
          };
        }
        if (!firstPhoto.isCompleted) firstPhoto.complete();
        return photoResponse.future;
      };
      final results = <int>[];
      final sending = tab.controller.submit(
        draft,
        photos: [photo, photo],
        onPhotosNotSaved: results.add,
      );
      await Future.any<void>([firstPhoto.future, sending.then<void>((_) {})]);
      expect(firstPhoto.isCompleted, isTrue);

      await tab.authenticate('nova', canUploadPhotos: true);
      photoResponse.complete({'status': 'stored'});
      expect(await sending, isNull);
      final uploads = tab.calls.where((r) => r.path.endsWith('/photos'));
      expect(uploads.single.headers[kAuthoritySessionHeader], 'antiga');
      expect(results, isEmpty);
    },
  );

  test('sem internet nada sai, e a volta da internet só relê', () async {
    final tab = AuthorityWebTestTab(initial: NetworkStatus.offline);
    await tab.authenticate('credencial');
    expect(await tab.controller.submit(draft), isNull);
    expect(tab.calls, isEmpty);

    final transport = Completer<String>();
    tab.respond = (request) {
      if (!transport.isCompleted) transport.complete(request.method);
      return request.method == 'GET'
          ? {
              'items': [row],
            }
          : received;
    };
    tab.network.emit(NetworkStatus.online);
    expect(await transport.future, 'GET');
    await tab.waitForState((state) => !state.refreshing);
    expect(tab.posts, isEmpty);
    expect(tab.gets, hasLength(1));
    expect(tab.state.items.single.plate, draft.plate);
    expect(tab.state.local, isEmpty);
    expect(tab.state.waitingCount, 0);
  });

  test('mesmo rascunho, mesma chave; rascunho novo, chave nova', () async {
    final tab = AuthorityWebTestTab();
    await tab.authenticate('credencial');
    final recorded = <String>{};
    var effects = 0;
    tab.respond = (request) {
      if (request.method == 'GET') return {'items': []};
      if (recorded.add(request.data['client_action_id'] as String)) {
        effects++;
        if (effects == 1) {
          throw DioException.receiveTimeout(
            timeout: Duration.zero,
            requestOptions: request,
          );
        }
      }
      return received;
    };
    expect(await tab.controller.submit(draft), isNull);
    expect(effects, 1);
    expect(
      await tab.controller.submit(
        const AuthorityRemovalDraft(plate: 'ABC1D23'),
      ),
      tab.keys.first,
    );
    expect(tab.keys, [tab.keys.first, tab.keys.first]);
    expect(effects, 1);

    const changed = AuthorityRemovalDraft(plate: 'ABC1D23', reason: 'Vistoria');
    final changedId = await tab.controller.submit(changed);
    expect(changedId, tab.keys.last);
    expect(tab.keys.last, isNot(tab.keys.first));
    expect(tab.keys, hasLength(3));
    expect(effects, 2);
  });

  test(
    'dois formulários iguais confirmados têm duas chaves e dois efeitos',
    () async {
      final tab = AuthorityWebTestTab();
      await tab.authenticate('credencial');
      final effects = <String>{};
      tab.respond = (request) {
        if (request.method == 'GET') return {'items': []};
        final added = effects.add(request.data['client_action_id'] as String);
        return {'received': true, 'already_applied': !added};
      };

      final first = await tab.controller.submit(draft);
      final second = await tab.controller.submit(
        const AuthorityRemovalDraft(plate: 'ABC1D23'),
      );

      expect(tab.keys, [first, second]);
      expect(effects, hasLength(2));
      expect(second, isNot(first));
    },
  );

  test('recusa definitiva encerra a chave do formulário', () async {
    final tab = AuthorityWebTestTab();
    await tab.authenticate('credencial');
    tab.respond = (request) => throw responseError(request, 400);

    expect(await tab.controller.submit(draft), isNull);
    expect(tab.state.failure, AuthoritySendFailure.rejected);
    final rejectedKey = tab.keys.single;

    tab.respond = (request) =>
        request.method == 'GET' ? {'items': []} : received;
    final next = await tab.controller.submit(draft);
    expect(tab.keys, [rejectedKey, next]);
    expect(next, isNot(rejectedKey));
  });

  test('sem confirmação o pedido não aparece como enviado', () async {
    final tab = AuthorityWebTestTab();
    tab.respond = (request) => {'items': []};
    await tab.authenticate('credencial');

    for (final send in <Map<String, Object?> Function(RequestOptions)>[
      (_) => {'received': false},
      (_) => {},
      (request) => throw responseError(request, 503),
      (request) => throw DioException.connectionError(
        requestOptions: request,
        reason: 'sem saída',
      ),
      (request) => throw DioException.receiveTimeout(
        timeout: Duration.zero,
        requestOptions: request,
      ),
    ]) {
      tab.respond = (request) =>
          request.method == 'GET' ? {'items': []} : send(request);
      expect(await tab.controller.submit(draft), isNull);
      expect(tab.state.items, isEmpty);
      expect(tab.state.local, isEmpty);
    }
    expect(tab.posts, hasLength(5));
    expect(tab.posts.every((r) => r.data['plate'] == draft.plate), isTrue);
    await tab.controller.retry(tab.keys.first);
    expect(tab.posts, hasLength(5));
  });

  test('sem internet a lista fica com a hora da atualização', () async {
    final tab = AuthorityWebTestTab();
    await tab.authenticate('credencial');
    final updatedAt = tab.state.updatedAt;
    expect(updatedAt, isNotNull);
    expect(tab.state.items.single.plate, draft.plate);
    tab.network.emit(NetworkStatus.offline);
    await tab.settle();
    await tab.controller.sync();
    expect(tab.gets, hasLength(1));
    expect(tab.state.items.single.plate, draft.plate);
    expect(tab.state.updatedAt, updatedAt);
    expect(tab.state.failure, AuthoritySendFailure.transient);
    expect(AuthorityWebTestTab().state.items, isEmpty);
  });

  test('toque duplo durante o POST produz um único envio', () async {
    final tab = AuthorityWebTestTab();
    await tab.authenticate('credencial');
    final started = Completer<void>();
    final response = Completer<Map<String, Object?>>();
    tab.respond = (request) {
      if (request.method == 'GET') return {'items': []};
      started.complete();
      return response.future;
    };
    final first = tab.controller.submit(draft);
    await Future.any<void>([started.future, first.then<void>((_) {})]);
    expect(started.isCompleted, isTrue);
    expect(await tab.controller.submit(draft), isNull);
    expect(tab.posts, hasLength(1));
    response.complete(received);
    expect(await first, tab.keys.single);
    expect(tab.state.local, isEmpty);
  });

  test('POST em voo pertence à sessão que o iniciou', () async {
    final tab = AuthorityWebTestTab();
    await tab.authenticate('antiga');
    final oldStarted = Completer<void>();
    final newStarted = Completer<void>();
    final oldResponse = Completer<Map<String, Object?>>();
    final newResponse = Completer<Map<String, Object?>>();
    tab.respond = (request) {
      if (request.method == 'GET') return {'items': []};
      if (request.headers[kAuthoritySessionHeader] == 'antiga') {
        oldStarted.complete();
        return oldResponse.future;
      }
      if (!newStarted.isCompleted) {
        newStarted.complete();
        return newResponse.future;
      }
      return received;
    };

    final oldSubmission = tab.controller.submit(draft);
    await oldStarted.future;
    await tab.authenticate('nova');
    final newSubmission = tab.controller.submit(draft);
    await Future.any<void>([
      newStarted.future,
      newSubmission.then<void>((_) {}),
    ]);

    oldResponse.complete(received);
    expect(await oldSubmission, isNull);
    expect(newStarted.isCompleted, isTrue);
    expect(await tab.controller.submit(draft), isNull);
    expect(tab.keys, hasLength(2));
    expect(tab.keys.first, isNot(tab.keys.last));
    newResponse.complete(received);
    expect(await newSubmission, tab.keys.last);
  });

  for (final method in ['GET', 'POST']) {
    test('401 no $method descarta a sessão e a lista', () async {
      final tab = AuthorityWebTestTab();
      await tab.authenticate('credencial');
      expect(tab.state.items, isNotEmpty);
      tab.respond = (request) => throw responseError(request, 401);
      if (method == 'GET') {
        await tab.controller.sync();
      } else {
        expect(await tab.controller.submit(draft), isNull);
      }
      expect(
        await tab.container.read(authoritySessionStorageProvider).read(),
        isNull,
      );
      expect(
        (await tab.container.read(authorityAuthStateProvider.future)).session,
        isNull,
      );
      expect(tab.state.items, isEmpty);
      expect(tab.state.updatedAt, isNull);
      expect(tab.calls.where((r) => r.path.endsWith('/logout')), isEmpty);
    });
  }

  test('GET atrasado não substitui a lista da nova credencial', () async {
    final tab = AuthorityWebTestTab();
    await tab.authenticate('antiga');
    final started = Completer<void>();
    final response = Completer<Map<String, Object?>>();
    tab.respond = (request) {
      if (request.headers[kAuthoritySessionHeader] == 'antiga') {
        started.complete();
        return response.future;
      }
      return {
        'items': [
          {'plate': 'NOVA'},
        ],
      };
    };
    final oldGet = tab.controller.sync();
    await started.future;
    await tab.authenticate('nova');
    expect(tab.state.items.single.plate, 'NOVA');
    response.complete({
      'items': [
        {'plate': 'ANTIGA'},
      ],
    });
    await oldGet;
    expect(tab.state.items.single.plate, 'NOVA');
  });

  test(
    'logout invalida POST pendente antes da resposta de revogação',
    () async {
      final tab = AuthorityWebTestTab();
      await tab.authenticate('credencial');
      final response = Completer<Map<String, Object?>>();
      final logout = Completer<Map<String, Object?>>();
      final logoutStarted = Completer<void>();
      final postStarted = Completer<void>();
      tab.respond = (request) {
        if (request.path.endsWith('/logout')) {
          logoutStarted.complete();
          return logout.future;
        }
        postStarted.complete();
        return response.future;
      };
      final pending = tab.controller.submit(draft);
      await postStarted.future;
      expect(tab.posts, hasLength(1));
      final leaving = tab.container
          .read(authorityAuthStateProvider.notifier)
          .logout();
      await logoutStarted.future;
      response.complete(received);
      expect(await pending, isNull);
      expect(tab.state.items, isEmpty);
      logout.complete({});
      await leaving;
    },
  );
}
