import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart' show MethodChannel;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_queue.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_removals_controller.dart';

const _ref = 'e05a7b26-32ec-481e-96d8-1d0394458656';
const _otherRef = 'a853a641-e815-4d1d-a50f-d4033e328dcd';
const _photoRef = '19f14dab-6af4-4879-855a-a03ea9a363b2';
const _draft = AuthorityRemovalDraft(location: 'Rua A');

AuthorityRemovalPhotoInput _capture([int value = 1]) =>
    AuthorityRemovalPhotoInput(
      Uint8List.fromList([value, 2, 3]),
      'foto.jpg',
      'image/jpeg',
    );

class _Server {
  _Server() {
    final portal = Dio();
    repository = AuthorityRepository(erpDio: Dio(), portalDio: portal);
    portal.interceptors.add(InterceptorsWrapper(onRequest: _handle));
  }

  late final AuthorityRepository repository;
  final parents = <Map<String, Object?>>[];
  final photos = <({String path, String token, String id, List<int> bytes})>[];
  bool legacy = false;
  bool parentOffline = false;
  String status = 'stored';
  String target = _ref;
  int? uploadError;
  Completer<void>? pauseUpload;
  final uploadStarted = Completer<void>();

  Future<void> _handle(
    RequestOptions options,
    RequestInterceptorHandler handler,
  ) async {
    void respond(Map<String, Object?> data) => handler.resolve(
      Response(requestOptions: options, statusCode: 200, data: {'data': data}),
    );
    void reject(int? code) => handler.reject(
      DioException(
        requestOptions: options,
        type: code == null
            ? DioExceptionType.receiveTimeout
            : DioExceptionType.badResponse,
        response: code == null
            ? null
            : Response(requestOptions: options, statusCode: code),
      ),
    );

    final token = options.headers[kAuthoritySessionHeader] as String;
    expect(
      options.headers.keys.map((key) => key.toLowerCase()),
      isNot(contains('authorization')),
    );
    if (options.method == 'GET') {
      respond({'items': []});
    } else if (options.path == kAuthorityRemovalsPath) {
      parents.add(
        Map<String, Object?>.of(options.data as Map<String, Object?>),
      );
      if (parentOffline) {
        reject(null);
        return;
      }
      respond({
        'received': true,
        'joined': true,
        'request': null,
        if (!legacy) 'photo_target_ref': target,
      });
    } else {
      final form = options.data as FormData;
      expect(options.contentType, Headers.multipartFormDataContentType);
      expect(form.fields.single.key, 'photo_client_action_id');
      final file = form.files.single;
      expect(file.key, 'file');
      expect(file.value.filename, 'foto.jpg');
      expect(file.value.contentType.toString(), 'image/jpeg');
      final bytes = await file.value
          .finalize()
          .expand((chunk) => chunk)
          .toList();
      photos.add((
        path: options.path,
        token: token,
        id: form.fields.single.value,
        bytes: bytes,
      ));
      if (!uploadStarted.isCompleted) uploadStarted.complete();
      await pauseUpload?.future;
      if (uploadError case final code?) {
        reject(code == 0 ? null : code);
      } else {
        respond({'status': status, 'photo_ref': _photoRef});
      }
    }
  }

  Future<AuthoritySendFailure?> drain(
    AuthorityRemovalQueue queue, {
    String owner = 'a',
    bool Function()? stillOwner,
  }) => queue.drain(
    owner,
    stillOwner: stillOwner ?? () => true,
    send: (body) => repository.sendRemoval('session-$owner', body),
    sendPhoto: (target, id, photo) =>
        repository.sendRemovalPhoto('session-$owner', target, id, photo),
  );
}

class _FailingQueueStore extends InMemoryAuthorityRemovalStore {
  bool Function(List<SyncAction>)? fail;
  @override
  Future<void> saveQueue(List<SyncAction> actions) async {
    if (fail?.call(actions) ?? false) {
      throw const FileSystemException('Gravação indisponível');
    }
    await super.saveQueue(actions);
  }
}

class _BlobStore extends InMemoryEvidenceBlobStore {
  bool failSave = false;
  bool failDelete = false;
  final deleted = <String>[];
  final staged = <String>[];
  int saved = 0;

  @override
  Future<String> save(
    Uint8List bytes, {
    required String contentType,
    String? ref,
  }) async {
    if (failSave) throw const FileSystemException('Blob indisponível');
    saved++;
    final savedRef = await super.save(
      bytes,
      contentType: contentType,
      ref: ref,
    );
    staged.add(savedRef);
    return savedRef;
  }

  @override
  Future<void> delete(String localBlobRef) async {
    if (failDelete) throw const FileSystemException('Limpeza indisponível');
    deleted.add(localBlobRef);
    await super.delete(localBlobRef);
  }
}

class _Session extends AuthorityAuthNotifier {
  @override
  Future<AuthorityAuthState> build() async =>
      const AuthorityAuthState.authenticated(
        AuthoritySession(
          token: 'session-a',
          authorityName: 'Autoridade',
          locationNoticeRequired: false,
          capabilities: {'request_removal'},
          credentialKey: 'a',
        ),
      );
}

Future<SyncAction> _photo(AuthorityRemovalStore store, String owner) async =>
    (await store.loadQueue()).singleWhere(
      (action) =>
          action.type == kAuthorityRemovalPhotoActionType &&
          action.userId == owner,
    );

String _blob(SyncAction photo) => photo.payload['blob_ref'] as String;

void main() {
  final binding = TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'troca de sessão durante foto preserva blob e chave de reenvio',
    () async {
      final store = InMemoryAuthorityRemovalStore();
      final blobs = _BlobStore();
      final queue = AuthorityRemovalQueue(store, blobStore: blobs);
      final server = _Server();
      await queue.enqueue('a', _draft, photos: [_capture()]);

      final original = await _photo(store, 'a');
      await expectLater(
        queue.drain(
          'a',
          stillOwner: () => true,
          send: (body) => server.repository.sendRemoval('session-a', body),
          sendPhoto: (_, _, _) async => throw const ApiSessionChangedError(),
        ),
        completion(isNull),
      );
      final pending = await _photo(store, 'a');
      expect(pending.clientActionId, original.clientActionId);
      expect(pending.status, SyncStatus.pending);
      expect(await blobs.load(_blob(pending)), [1, 2, 3]);
      expect(blobs.deleted, isEmpty);

      expect(await server.drain(queue), isNull);
      expect(server.parents, hasLength(1));
      expect(server.photos.single.id, original.clientActionId);
      expect(server.photos.single.bytes, [1, 2, 3]);
      expect(blobs.deleted, [_blob(original)]);
    },
  );

  test('T-B2-03: recibo unido com request nulo entrega a referência', () async {
    final server = _Server();
    final receipt = await server.repository.sendRemoval('session-a', {
      'client_action_id': 'a',
    });
    expect(receipt.photoTargetRef, _ref);
    server.target = '../wrong';
    expect(
      (await server.repository.sendRemoval('session-a', {})).photoTargetRef,
      isNull,
    );
  });

  test('a fila do app usa o cofre real por padrão', () async {
    final dir = await Directory.systemTemp.createTemp('authority-app-blob-');
    addTearDown(() => dir.delete(recursive: true));
    const channel = MethodChannel('plugins.flutter.io/path_provider');
    binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (
      call,
    ) async {
      expect(call.method, 'getApplicationDocumentsDirectory');
      return dir.path;
    });
    addTearDown(
      () => binding.defaultBinaryMessenger.setMockMethodCallHandler(
        channel,
        null,
      ),
    );

    final store = FileAuthorityRemovalStore(directory: () async => dir);
    ProviderContainer app() => ProviderContainer.test(
      overrides: [authorityRemovalStoreProvider.overrideWithValue(store)],
    );

    final appBeforeRestart = app();
    await appBeforeRestart
        .read(authorityRemovalQueueProvider)
        .enqueue('a', _draft, photos: [_capture()]);
    final blob = _blob(await _photo(store, 'a'));
    final disk = FileEvidenceBlobStore(rootPath: dir.path);
    expect(await disk.load(blob), [1, 2, 3]);

    final server = _Server();
    final reopenedQueue = app().read(authorityRemovalQueueProvider);
    expect(await server.drain(reopenedQueue), isNull);
    expect(server.photos.single.bytes, [1, 2, 3]);
    expect(await disk.load(blob), isNull);
  });

  test(
    'T-B2-03: captura offline, recibo e foto sobrevivem ao reinício e prune',
    () async {
      final dir = await Directory.systemTemp.createTemp('authority-b2-');
      final server = _Server()..parentOffline = true;
      AuthorityRemovalQueue reopen() => AuthorityRemovalQueue(
        FileAuthorityRemovalStore(directory: () async => dir),
        blobStore: FileEvidenceBlobStore(rootPath: dir.path),
      );

      var queue = reopen();
      final parent = await queue.enqueue('a', _draft, photos: [_capture()]);
      final child = await _photo(queue.store, 'a');
      final fileBlobs = FileEvidenceBlobStore(rootPath: dir.path);
      expect(await fileBlobs.load(_blob(child)), [1, 2, 3]);
      expect(await server.drain(queue), AuthoritySendFailure.transient);
      expect(server.photos, isEmpty);

      queue = reopen();
      server
        ..parentOffline = false
        ..uploadError = 0;
      expect(await server.drain(queue), AuthoritySendFailure.transient);
      expect(server.parents, [parent.payload, parent.payload]);
      expect(parent.payload, {
        'location': 'Rua A',
        'client_action_id': parent.clientActionId,
      });
      expect(
        (await _photo(queue.store, 'a')).payload['photo_target_ref'],
        _ref,
      );
      await queue.pruneSent('a', DateTime.utc(9999));
      expect(await queue.actionsOf('a'), isEmpty);

      queue = reopen();
      server.uploadError = null;
      expect(await server.drain(queue), isNull);
      expect(server.photos, hasLength(2));
      final first = server.photos[0];
      final retry = server.photos[1];
      expect(
        (retry.path, retry.token, retry.id),
        (first.path, first.token, first.id),
      );
      expect(retry.bytes, first.bytes);
      expect(server.photos.first.id, child.clientActionId);
      expect(server.photos.first.path, '$kAuthorityRemovalsPath/$_ref/photos');
      expect(server.photos.first.bytes, [1, 2, 3]);
      expect(await fileBlobs.load(_blob(child)), isNull);
      expect(await queue.store.loadQueue(), isEmpty);
      await server.drain(reopen());
      expect(server.photos, hasLength(2));
    },
  );

  test(
    'T-B2-03: falha ao criar a fila descarta só as fotos desta tentativa',
    () async {
      final store = _FailingQueueStore();
      final blobs = _BlobStore();
      final queue = AuthorityRemovalQueue(store, blobStore: blobs);
      await queue.enqueue('a', _draft, photos: [_capture()]);
      final existing = await store.loadQueue();
      final original = _blob(await _photo(store, 'a'));

      store.fail = (actions) => actions.length > existing.length;
      await expectLater(
        queue.enqueue('b', _draft, photos: [_capture(4), _capture(5)]),
        throwsA(isA<FileSystemException>()),
      );

      expect(await store.loadQueue(), existing);
      expect(await blobs.load(original), [1, 2, 3]);
      expect(blobs.staged, hasLength(3));
      for (final ref in blobs.staged.skip(1)) {
        expect(await blobs.load(ref), isNull);
      }
    },
  );

  test('T-B2-03: falha ao gravar o recibo retém pai, blob e IDs', () async {
    final server = _Server();
    final store = _FailingQueueStore();
    final blobs = _BlobStore();
    AuthorityRemovalQueue reopen() =>
        AuthorityRemovalQueue(store, blobStore: blobs);
    final parent = await reopen().enqueue('a', _draft, photos: [_capture()]);
    final photo = await _photo(store, 'a');
    store.fail = (actions) =>
        actions.any((a) => a.payload['photo_target_ref'] == _ref);

    await expectLater(
      server.drain(reopen()),
      throwsA(isA<FileSystemException>()),
    );
    await reopen().pruneSent('a', DateTime.utc(9999));
    expect(await reopen().actionsOf('a'), [parent]);
    expect(await _photo(store, 'a'), photo);
    expect(await blobs.load(_blob(photo)), [1, 2, 3]);
    expect(server.photos, isEmpty);

    store.fail = null;
    expect(await server.drain(reopen()), isNull);
    expect(server.parents, [parent.payload, parent.payload]);
    expect(server.photos.single.id, photo.clientActionId);
  });

  test(
    'T-B2-03: servidor legado mantém dependentes e confirma pedido sem fotos',
    () async {
      final server = _Server()..legacy = true;
      final store = InMemoryAuthorityRemovalStore();
      final blobs = _BlobStore();
      final queue = AuthorityRemovalQueue(store, blobStore: blobs);
      final withPhoto = await queue.enqueue('a', _draft, photos: [_capture()]);
      final noPhotos = await queue.enqueue('a', const AuthorityRemovalDraft());
      final photo = await _photo(store, 'a');

      expect(await server.drain(queue), isNull);
      final parents = await queue.actionsOf('a');
      expect(parents, hasLength(2));
      expect(parents.first, withPhoto);
      expect(parents.last.clientActionId, noPhotos.clientActionId);
      expect(parents.last.status, SyncStatus.synced);
      expect(await blobs.load(_blob(photo)), [1, 2, 3]);
      expect(server.photos, isEmpty);

      await queue.pruneSent('a', DateTime.utc(9999));
      server.legacy = false;
      expect(await server.drain(queue), isNull);
      expect(server.parents.last, withPhoto.payload);
      expect(server.photos.single.id, photo.clientActionId);
    },
  );

  test(
    'T-07: rejected, scan_failed e erros HTTP ou de sessão preservam o blob',
    () async {
      final server = _Server();
      final store = InMemoryAuthorityRemovalStore();
      final blobs = _BlobStore();
      final queue = AuthorityRemovalQueue(store, blobStore: blobs);
      await queue.enqueue('a', _draft, photos: [_capture()]);
      final photo = await _photo(store, 'a');

      for (final status in [
        'rejected',
        'scan_failed',
        'timeout',
        'unexpected',
      ]) {
        server.status = status;
        await server.drain(queue);
        expect(await blobs.load(_blob(photo)), [1, 2, 3], reason: status);
        expect(
          (await _photo(store, 'a')).status,
          SyncStatus.pending,
          reason: status,
        );
      }
      for (final code in [
        0,
        400,
        401,
        403,
        404,
        409,
        413,
        422,
        429,
        500,
        503,
      ]) {
        server.uploadError = code;
        final failure = await server.drain(queue);
        if (code == 401) expect(failure, AuthoritySendFailure.sessionEnded);
        if (code == 403) {
          expect(failure, AuthoritySendFailure.rejected);
          expect((await queue.actionsOf('a')).single.status, SyncStatus.synced);
        }
        expect(await blobs.load(_blob(photo)), [1, 2, 3], reason: 'HTTP $code');
      }
      expect(blobs.deleted, isEmpty);

      server
        ..status = 'stored'
        ..uploadError = null;
      expect(await server.drain(queue), isNull);
      expect(await blobs.load(_blob(photo)), isNull);
      expect(blobs.deleted, [_blob(photo)]);
      expect(server.parents, hasLength(1));
      expect(server.photos.map((p) => p.id).toSet(), {photo.clientActionId});
    },
  );

  test(
    'T-B2-03: troca de titular durante upload impede limpar pela sessão antiga',
    () async {
      final server = _Server()..pauseUpload = Completer<void>();
      final store = InMemoryAuthorityRemovalStore();
      final blobs = _BlobStore();
      final queue = AuthorityRemovalQueue(store, blobStore: blobs);
      await queue.enqueue('a', _draft, photos: [_capture(4)]);
      await queue.enqueue('b', _draft, photos: [_capture(5)]);
      final a = await _photo(store, 'a');
      final b = await _photo(store, 'b');

      var current = true;
      final oldSession = server.drain(queue, stillOwner: () => current);
      await server.uploadStarted.future;
      current = false;
      server.pauseUpload!.complete();
      await oldSession;
      expect((await _photo(store, 'a')).status, SyncStatus.pending);
      expect(await blobs.load(_blob(a)), [4, 2, 3]);
      expect(await blobs.load(_blob(b)), [5, 2, 3]);

      server.target = _otherRef;
      expect(await server.drain(queue, owner: 'b'), isNull);
      final uploaded = server.photos.last;
      expect(uploaded.path, '$kAuthorityRemovalsPath/$_otherRef/photos');
      expect(uploaded.token, 'session-b');
      expect(uploaded.id, b.clientActionId);
      expect(uploaded.bytes, [5, 2, 3]);
      expect(await blobs.load(_blob(a)), [4, 2, 3]);
      expect(await server.drain(queue), isNull);
      expect(server.photos.last.id, a.clientActionId);
      expect(server.photos.last.path, '$kAuthorityRemovalsPath/$_ref/photos');
    },
  );

  test(
    'T-B2-03: stored gravado antes da limpeza, que é retomada sem reupload',
    () async {
      final server = _Server();
      final store = _FailingQueueStore();
      final blobs = _BlobStore();
      AuthorityRemovalQueue reopen() =>
          AuthorityRemovalQueue(store, blobStore: blobs);
      await reopen().enqueue('a', _draft, photos: [_capture()]);
      final photo = await _photo(store, 'a');
      store.fail = (actions) => actions.any(
        (a) =>
            a.type == kAuthorityRemovalPhotoActionType &&
            a.status == SyncStatus.synced,
      );

      await expectLater(
        server.drain(reopen()),
        throwsA(isA<FileSystemException>()),
      );
      expect(await blobs.load(_blob(photo)), [1, 2, 3]);
      expect(blobs.deleted, isEmpty);

      store.fail = null;
      blobs.failDelete = true;
      await expectLater(
        server.drain(reopen()),
        throwsA(isA<FileSystemException>()),
      );
      expect((await _photo(store, 'a')).status, SyncStatus.synced);
      expect(await blobs.load(_blob(photo)), [1, 2, 3]);
      expect(server.photos, hasLength(2));

      blobs.failDelete = false;
      expect(await server.drain(reopen()), isNull);
      expect(await server.drain(reopen()), isNull);
      expect(server.photos, hasLength(2));
      expect(blobs.deleted, [_blob(photo)]);
      expect(await _photoEntries(store), isEmpty);
    },
  );

  test(
    'C-63: submit grava antes da chave, respeita o teto e distingue falha da fila e da foto',
    () async {
      final server = _Server()..parentOffline = true;
      final store = _FailingQueueStore();
      final blobs = _BlobStore();
      final container = ProviderContainer.test(
        overrides: [
          authorityAuthStateProvider.overrideWith(_Session.new),
          authorityRepositoryProvider.overrideWithValue(server.repository),
          authorityRemovalStoreProvider.overrideWithValue(store),
          evidenceBlobStoreProvider.overrideWithValue(blobs),
        ],
      );
      await container.read(authorityAuthStateProvider.future);
      container.read(networkStatusProvider.notifier).setOffline();
      final controller = container.read(authorityRemovalsProvider.notifier);
      final five = List.generate(5, _capture);
      expect(await controller.submit(_draft, photos: five), isNull);
      expect(blobs.saved, 0);

      final capture = _capture();
      store.fail = (actions) => actions.isNotEmpty;
      expect(await controller.submit(_draft, photos: [capture]), isNull);
      expect(await store.loadQueue(), isEmpty);

      store.fail = null;
      final id = await controller.submit(
        _draft,
        photos: [for (var index = 1; index <= 4; index++) _capture(index)],
      );
      expect(id, isNotNull);
      final entries = (await _photoEntries(store)).toList();
      expect(entries, hasLength(4));
      expect(
        entries.map((entry) => entry.clientActionId).toSet(),
        hasLength(4),
      );
      expect(entries.map(_blob).toSet(), hasLength(4));
      for (final (index, entry) in entries.indexed) {
        expect(entry.payload['parent_action_id'], id);
        expect(await blobs.load(_blob(entry)), [index + 1, 2, 3]);
      }
      expect(container.read(authorityRemovalsProvider).items, hasLength(1));

      blobs.failSave = true;
      int? photosNotSaved;
      final withoutPhoto = await controller.submit(
        _draft,
        photos: [capture],
        onPhotosNotSaved: (count) => photosNotSaved = count,
      );
      expect(withoutPhoto, isNotNull);
      expect(photosNotSaved, 1);
      expect(
        (await store.loadQueue())
            .singleWhere((action) => action.clientActionId == withoutPhoto)
            .type,
        kAuthorityRemovalActionType,
      );
      expect(await _photoEntries(store), hasLength(4));
      await controller.sync();
    },
  );
}

Future<Iterable<SyncAction>> _photoEntries(AuthorityRemovalStore store) async =>
    (await store.loadQueue()).where(
      (a) => a.type == kAuthorityRemovalPhotoActionType,
    );
