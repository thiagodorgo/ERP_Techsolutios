import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/network/connectivity_bridge.dart';
import '../../core/network/connectivity_repository.dart';
import '../authority/data/authority_photo_upload.dart';
import '../authority/domain/authority_removal.dart';
import '../authority/domain/authority_session.dart';
import '../authority/state/authority_auth_notifier.dart';
import '../authority/state/authority_removals_controller.dart';
import 'authority_web_auth_notifier.dart';
import 'authority_web_online_submission.dart';

typedef AuthorityWebPendingPhoto = ({
  String id,
  int number,
  AuthorityRemovalPhotoInput photo,
});

class _PhotoAttempt {
  _PhotoAttempt(this.requestId, this.targetRef, this.pending);

  final String requestId;
  final String targetRef;
  final AuthorityWebPendingPhoto pending;
  bool sending = false;
}

class AuthorityWebRemovalsController extends AuthorityRemovalsController {
  final _uuid = const Uuid();
  AuthoritySession? _session;
  int _generation = 0;
  int _lastRead = 0;
  int? _submittingGeneration;
  AuthorityRemovalDraft? _lastDraft;
  String? _lastId;
  final _photoAttempts = <String, _PhotoAttempt>{};

  @override
  AuthorityRemovalsState build() {
    final session = ref.watch(
      authorityAuthStateProvider.select((value) => value.asData?.value.session),
    );
    _session = session;
    final generation = ++_generation;
    _photoAttempts.clear();
    ref.onDispose(_photoAttempts.clear);
    _clearPendingSubmission();
    if (session == null || !session.allows('my_requests')) {
      return const AuthorityRemovalsState(loading: false);
    }

    final timer = Timer.periodic(
      kAuthorityRefreshInterval,
      (_) => unawaited(sync()),
    );
    ref.onDispose(timer.cancel);
    ref.listen(networkStatusProvider, (previous, next) {
      if (next == NetworkStatus.online && previous != NetworkStatus.online) {
        unawaited(onConnectionBack());
      }
    });
    Future.microtask(() async {
      if (_current(generation) && state.loading && !state.refreshing) {
        await sync();
      }
    });
    return const AuthorityRemovalsState();
  }

  bool _current(int generation) =>
      ref.mounted &&
      generation == _generation &&
      identical(
        _session,
        ref.read(authorityAuthStateProvider).asData?.value.session,
      );

  bool _sameDraft(AuthorityRemovalDraft draft) {
    final previous = _lastDraft;
    return previous != null &&
        previous.plate == draft.plate &&
        previous.location == draft.location &&
        previous.reason == draft.reason;
  }

  void _clearPendingSubmission() {
    _lastDraft = null;
    _lastId = null;
  }

  @override
  Future<String?> submit(
    AuthorityRemovalDraft draft, {
    void Function(int count)? onPhotosNotSaved,
    List<AuthorityRemovalPhotoInput> photos = const [],
    bool Function(String requestId)? onRequestReceived,
  }) async {
    final session = _session;
    final generation = _generation;
    if (session == null ||
        !session.allows('request_removal') ||
        _submittingGeneration == generation ||
        !_current(generation)) {
      return null;
    }
    if (photos.length > 4) {
      state = state.copyWith(failure: AuthoritySendFailure.rejected);
      return null;
    }

    final captured = List<AuthorityRemovalPhotoInput>.of(
      photos,
      growable: false,
    );
    final id = _sameDraft(draft) ? _lastId! : _uuid.v4();
    _lastDraft = draft;
    _lastId = id;
    _submittingGeneration = generation;
    try {
      final repository = ref.read(authorityRepositoryProvider);
      final submission =
          AuthorityWebOnlineSubmission<
            Map<String, Object?>,
            AuthorityRemovalReceipt?
          >(ref.read(connectivitySourceProvider), (body) async {
            if (!_current(generation)) return null;
            return repository.sendRemoval(session.token, body);
          });
      final result = await submission.submit({
        ...draft.toPayload(),
        'client_action_id': id,
      });
      if (!_current(generation)) return null;
      if (result case SubmissionSent<AuthorityRemovalReceipt?>(
        value: final receipt?,
      )) {
        _clearPendingSubmission();
        state = state.copyWith(clearFailure: true);
        if (receipt.joined) markJoined(id);
        final stored = onRequestReceived?.call(id) == false
            ? 0
            : await _uploadPhotos(
                session,
                generation,
                id,
                receipt.photoTargetRef,
                captured,
              );
        if (!_current(generation)) return null;
        onPhotosNotSaved?.call(captured.length - stored);
        unawaited(sync());
        return id;
      }
      state = state.copyWith(failure: AuthoritySendFailure.transient);
    } on AuthoritySendError catch (error) {
      if (!_current(generation)) return null;
      if (error.failure == AuthoritySendFailure.sessionEnded) {
        await _expireSession();
      } else {
        if (error.failure == AuthoritySendFailure.rejected) {
          _clearPendingSubmission();
        }
        state = state.copyWith(failure: error.failure);
      }
    } catch (_) {
      if (!_current(generation)) return null;
      state = state.copyWith(failure: AuthoritySendFailure.transient);
    } finally {
      if (_submittingGeneration == generation) _submittingGeneration = null;
    }
    return null; // sem confirmação
  }

  Future<int> _uploadPhotos(
    AuthoritySession session,
    int generation,
    String requestId,
    String? targetRef,
    List<AuthorityRemovalPhotoInput> photos,
  ) async {
    if (photos.isEmpty || !session.canUploadPhotos || targetRef == null) {
      return 0;
    }

    final attempts = [
      for (final (index, photo) in photos.indexed)
        _PhotoAttempt(requestId, targetRef, (
          id: _uuid.v4(),
          number: index + 1,
          photo: photo,
        )),
    ];
    _photoAttempts.addEntries(
      attempts.map((attempt) => MapEntry(attempt.pending.id, attempt)),
    );
    var stored = 0;
    for (final attempt in attempts) {
      if (!_current(generation) ||
          !_photoAttempts.containsKey(attempt.pending.id)) {
        break;
      }
      if (await _sendPhoto(session, generation, attempt)) stored++;
    }
    return stored;
  }

  /// Só o resultado do pedido corrente mostra as fotos sem confirmação.
  List<AuthorityWebPendingPhoto> pendingPhotosFor(String requestId) => [
    for (final attempt in _photoAttempts.values)
      if (attempt.requestId == requestId) attempt.pending,
  ];

  /// A tela deixa de ter acesso às fotos assim que é fechada.
  void discardPhotosFor(String requestId) => _photoAttempts.removeWhere(
    (_, attempt) => attempt.requestId == requestId,
  );

  @override
  Future<void> retry(String clientActionId) async {
    final attempt = _photoAttempts[clientActionId];
    final session = _session;
    if (attempt == null || session == null || !session.canUploadPhotos) return;
    await _sendPhoto(session, _generation, attempt);
  }

  Future<bool> _sendPhoto(
    AuthoritySession session,
    int generation,
    _PhotoAttempt attempt,
  ) async {
    final id = attempt.pending.id;
    bool current() => _current(generation) && _photoAttempts[id] == attempt;
    if (!current() || attempt.sending) return false;
    attempt.sending = true;
    try {
      final connectivity = ref.read(connectivitySourceProvider);
      if (await connectivity.fetchCurrent() != NetworkStatus.online ||
          !current()) {
        return false;
      }
      final status = await ref
          .read(authorityRepositoryProvider)
          .sendRemovalPhoto(
            session.token,
            attempt.targetRef,
            id,
            attempt.pending.photo,
          );
      if (!current() || !authorityPhotoStored(status)) return false;
      _photoAttempts.remove(id);
      return true;
    } on AuthoritySendError catch (error) {
      if (error.failure == AuthoritySendFailure.sessionEnded &&
          _current(generation)) {
        await _expireSession();
      }
      return false;
    } catch (_) {
      // Uma resposta perdida deixa a mesma foto disponível para reenvio manual.
      return false;
    } finally {
      attempt.sending = false;
    }
  }

  Future<void> onConnectionBack() => sync();

  @override
  Future<void> sync() async {
    final session = _session;
    final generation = _generation;
    if (session == null ||
        !session.allows('my_requests') ||
        !_current(generation)) {
      return;
    }

    final read = ++_lastRead;
    bool stillCurrent() => _current(generation) && read == _lastRead;

    state = state.copyWith(refreshing: true);
    var failure = AuthoritySendFailure.transient;
    try {
      final connectivity = ref.read(connectivitySourceProvider);
      if (await connectivity.fetchCurrent() == NetworkStatus.online &&
          stillCurrent()) {
        final items = await ref
            .read(authorityRepositoryProvider)
            .myRequests(session.token, stillCurrent: stillCurrent);
        if (!stillCurrent()) return;
        state = state.copyWith(
          refreshing: false,
          loading: false,
          server: items,
          updatedAt: DateTime.now().toUtc(),
          clearFailure: true,
        );
        return;
      }
    } on AuthoritySendError catch (error) {
      if (!_current(generation)) return;
      // Até um GET anterior da mesma sessão pode informar que ela acabou.
      if (error.failure == AuthoritySendFailure.sessionEnded) {
        await _expireSession();
        return;
      }
      failure = error.failure;
    } catch (_) {
      // Uma falha de rede preserva a última lista recebida e a hora dela.
    }

    if (!stillCurrent()) return;
    state = state.copyWith(refreshing: false, loading: false, failure: failure);
  }

  Future<void> _expireSession() {
    final auth = ref.read(authorityAuthStateProvider.notifier);
    return (auth as AuthorityWebAuthNotifier).expireSession();
  }
}
