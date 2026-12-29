import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/network/connectivity_bridge.dart';
import '../../core/network/connectivity_repository.dart';
import '../authority/domain/authority_removal.dart';
import '../authority/domain/authority_session.dart';
import '../authority/state/authority_auth_notifier.dart';
import '../authority/state/authority_removals_controller.dart';
import 'authority_web_auth_notifier.dart';
import 'authority_web_online_submission.dart';

class AuthorityWebRemovalsController extends AuthorityRemovalsController {
  final _uuid = const Uuid();
  AuthoritySession? _session;
  int _generation = 0;
  int _lastRead = 0;
  int? _submittingGeneration;
  AuthorityRemovalDraft? _lastDraft;
  String? _lastId;

  @override
  AuthorityRemovalsState build() {
    final session = ref.watch(
      authorityAuthStateProvider.select((value) => value.asData?.value.session),
    );
    _session = session;
    final generation = ++_generation;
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
  }) async {
    // O navegador ainda não envia fotos: recusa em vez de perdê-las calado.
    if (photos.isNotEmpty) {
      state = state.copyWith(failure: AuthoritySendFailure.rejected);
      return null;
    }
    final session = _session;
    final generation = _generation;
    if (session == null ||
        !session.allows('request_removal') ||
        _submittingGeneration == generation ||
        !_current(generation)) {
      return null;
    }

    final id = _sameDraft(draft) ? _lastId! : _uuid.v4();
    _lastDraft = draft;
    _lastId = id;
    _submittingGeneration = generation;
    try {
      final repository = ref.read(authorityRepositoryProvider);
      final submission =
          AuthorityWebOnlineSubmission<Map<String, Object?>, void>(
            ref.read(connectivitySourceProvider),
            (body) async {
              if (_current(generation)) {
                await repository.sendRemoval(session.token, body);
              }
            },
          );
      final result = await submission.submit({
        ...draft.toPayload(),
        'client_action_id': id,
      });
      if (!_current(generation)) return null;
      if (result is SubmissionSent<void>) {
        _clearPendingSubmission();
        state = state.copyWith(clearFailure: true);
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

  /// A web só envia pelo formulário. A lista não tem ações de fila para repetir.
  @override
  Future<void> retry(String clientActionId) async {}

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
