import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_error.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/sync/sync_models.dart';
import '../data/authority_removal_store.dart';
import '../domain/authority_removal.dart';
import '../domain/authority_session.dart';
import 'authority_auth_notifier.dart';

/// "Meus pedidos" se atualiza sozinho neste intervalo (fixo).
const Duration kAuthorityRefreshInterval = Duration(minutes: 15);

/// O que a tela desenha, sempre de UMA credencial.
class AuthorityRemovalsState {
  const AuthorityRemovalsState({
    this.loading = true,
    this.refreshing = false,
    this.local = const [],
    this.server = const [],
    this.updatedAt,
    this.failure,
    this.storageFailed = false,
    this.pendingPhotos = const {},
    this.joinedIds = const {},
  });

  /// Envios que o servidor juntou a um pedido já em andamento (`client_action_id`).
  final Set<String> joinedIds;

  final bool loading;
  final bool refreshing;

  /// A fila desta credencial (pendentes, não enviados e recém-enviados).
  final List<SyncAction> local;

  /// O último "Meus pedidos" do servidor.
  final List<AuthorityRequestItem> server;
  final DateTime? updatedAt;

  /// Por que a última atualização parou.
  final AuthoritySendFailure? failure;

  /// O aparelho não deixou ler ou gravar a fila.
  final bool storageFailed;

  /// Fotos guardadas no aparelho que ainda vão, por `client_action_id`.
  final Map<String, int> pendingPhotos;

  bool get sessionEnded => failure == AuthoritySendFailure.sessionEnded;

  int get waitingCount =>
      local.where((a) => a.status == SyncStatus.pending).length;

  /// Fila e servidor numa lista só, casados por `client_action_id`.
  List<AuthorityRequestItem> get items {
    final known = {for (final item in server) ?item.clientActionId};
    final mine = [
      for (final action in local.reversed)
        if (action.status != SyncStatus.synced ||
            !known.contains(action.clientActionId))
          _fromAction(action),
    ];
    final replaced = {for (final item in mine) item.clientActionId};
    return [
      ...mine,
      ...server.where((item) => !replaced.contains(item.clientActionId)),
    ];
  }

  static AuthorityRequestItem _fromAction(SyncAction action) {
    String? text(String key) => action.payload[key] as String?;
    return AuthorityRequestItem(
      clientActionId: action.clientActionId,
      plate: text('plate'),
      location: text('location'),
      reason: text('reason'),
      requestedAt: action.createdAt,
      situation: switch (action.status) {
        SyncStatus.synced => AuthorityRequestSituation.sent,
        SyncStatus.failed => AuthorityRequestSituation.failed,
        _ => AuthorityRequestSituation.waiting,
      },
    );
  }

  AuthorityRemovalsState copyWith({
    bool? loading,
    bool? refreshing,
    List<SyncAction>? local,
    List<AuthorityRequestItem>? server,
    DateTime? updatedAt,
    AuthoritySendFailure? failure,
    bool clearFailure = false,
    bool? storageFailed,
    Map<String, int>? pendingPhotos,
    Set<String>? joinedIds,
  }) => AuthorityRemovalsState(
    loading: loading ?? this.loading,
    refreshing: refreshing ?? this.refreshing,
    local: local ?? this.local,
    server: server ?? this.server,
    updatedAt: updatedAt ?? this.updatedAt,
    failure: clearFailure ? null : (failure ?? this.failure),
    storageFailed: storageFailed ?? this.storageFailed,
    pendingPhotos: pendingPhotos ?? this.pendingPhotos,
    joinedIds: joinedIds ?? this.joinedIds,
  );
}

final authorityRemovalsProvider =
    NotifierProvider<AuthorityRemovalsController, AuthorityRemovalsState>(
      AuthorityRemovalsController.new,
    );

class AuthorityRemovalsController extends Notifier<AuthorityRemovalsState> {
  AuthoritySession? _session;
  AuthoritySession? _pausedSession;

  /// Sobe a cada troca de sessão: resposta antiga não pinta a tela nova.
  int _generation = 0;

  @override
  AuthorityRemovalsState build() {
    final session = ref.watch(authorityAuthStateProvider.select(_liveSession));
    _session = session;
    if (!identical(_pausedSession, session)) _pausedSession = null;
    final generation = ++_generation;
    if (session == null) {
      return const AuthorityRemovalsState(loading: false);
    }

    final timer = Timer.periodic(
      kAuthorityRefreshInterval,
      (_) => unawaited(sync()),
    );
    ref.onDispose(timer.cancel);
    ref.listen(networkStatusProvider, (previous, next) {
      if (next == NetworkStatus.online && previous != NetworkStatus.online) {
        unawaited(sync());
      }
    });
    Future.microtask(() => _start(session, generation));
    return const AuthorityRemovalsState();
  }

  static AuthoritySession? _liveSession(AsyncValue<AuthorityAuthState> auth) =>
      auth.isLoading ? null : auth.asData?.value.session;

  // A sessão muda antes de o Riverpod reconstruir este controlador.
  bool _current(int generation, AuthoritySession session) =>
      ref.mounted &&
      generation == _generation &&
      identical(session, _liveSession(ref.read(authorityAuthStateProvider)));

  Future<void> _start(AuthoritySession session, int generation) async {
    if (!_current(generation, session)) return;
    try {
      final queue = ref.read(authorityRemovalQueueProvider);
      final local = await queue.actionsOf(session.credentialKey);
      if (!_current(generation, session)) return;
      final pending = await queue.pendingPhotosOf(session.credentialKey);
      if (!_current(generation, session)) return;
      final snapshot = await queue.store.readSnapshot(session.credentialKey);
      if (!_current(generation, session)) return;
      state = state.copyWith(
        local: local,
        pendingPhotos: pending,
        server: snapshot?.items,
        updatedAt: snapshot?.updatedAt,
      );
    } catch (_) {
      if (!_current(generation, session)) return;
      state = state.copyWith(storageFailed: true);
    }
    await sync();
  }

  /// Grava o pedido no aparelho e tenta enviar. `null` = não deu para gravar.
  Future<String?> submit(
    AuthorityRemovalDraft draft, {
    List<AuthorityRemovalPhotoInput> photos = const [],
    void Function(int count)? onPhotosNotSaved,
  }) async {
    final session = _session;
    final generation = _generation;
    if (session == null ||
        !session.allows('request_removal') ||
        !_current(generation, session)) {
      return null;
    }
    final queue = ref.read(authorityRemovalQueueProvider);
    final SyncAction action;
    var photosNotSaved = 0;
    try {
      action = await queue.enqueue(
        session.credentialKey,
        draft,
        photos: photos,
        onPhotosNotSaved: (count) => photosNotSaved = count,
      );
    } catch (_) {
      if (_current(generation, session)) {
        state = state.copyWith(storageFailed: true);
      }
      return null;
    }
    // A gravação já confirmou a chave. A sincronização relê a fila depois.
    if (_current(generation, session)) {
      final savedPhotos = photos.length - photosNotSaved;
      state = state.copyWith(
        local: [...state.local, action],
        pendingPhotos: savedPhotos == 0
            ? null
            : {...state.pendingPhotos, action.clientActionId: savedPhotos},
        storageFailed: false,
      );
      onPhotosNotSaved?.call(photosNotSaved);
      unawaited(sync());
    }
    return action.clientActionId;
  }

  void markJoined(String clientActionId) =>
      state = state.copyWith(joinedIds: {...state.joinedIds, clientActionId});

  Future<void> retry(String clientActionId) async {
    final session = _session;
    final generation = _generation;
    if (session == null || !_current(generation, session)) return;
    await ref
        .read(authorityRemovalQueueProvider)
        .retry(
          session.credentialKey,
          clientActionId,
          stillOwner: () => _current(generation, session),
        );
    if (_current(generation, session)) await sync();
  }

  /// Envia o que está na fila e relê "Meus pedidos".
  Future<void> sync() async {
    final session = _session;
    final generation = _generation;
    if (session == null ||
        identical(_pausedSession, session) ||
        !_current(generation, session)) {
      return;
    }

    bool stillOwner() =>
        _current(generation, session) && !identical(_pausedSession, session);

    Future<T> request<T>(Future<T> Function() send) async {
      try {
        return await send();
      } catch (error) {
        if (_current(generation, session) &&
            (error is ApiSessionChangedError ||
                error is AuthoritySendError &&
                    error.failure == AuthoritySendFailure.sessionEnded)) {
          // A fila pode ter outra passada à espera desta mesma credencial.
          _pausedSession = session;
        }
        rethrow;
      }
    }

    final owner = session.credentialKey;
    final queue = ref.read(authorityRemovalQueueProvider);
    final repository = ref.read(authorityRepositoryProvider);
    state = state.copyWith(refreshing: true);
    try {
      AuthoritySendFailure? failure;
      if (session.allows('request_removal')) {
        failure = await queue.drain(
          owner,
          stillOwner: stillOwner,
          send: (body) async {
            final receipt = await request(
              () => repository.sendRemoval(session.token, body),
            );
            if (receipt.joined && stillOwner()) {
              markJoined('${body['client_action_id']}');
            }
            return receipt;
          },
          sendPhoto: (target, id, photo) => request(
            () => repository.sendRemovalPhoto(session.token, target, id, photo),
          ),
        );
      }
      if (!_current(generation, session)) return;
      // Com o envio recusado por sessão, a leitura também seria.
      if (stillOwner() && session.allows('my_requests')) {
        try {
          final startedAt = DateTime.now().toUtc();
          final server = await request(
            () =>
                repository.myRequests(session.token, stillCurrent: stillOwner),
          );
          if (!stillOwner()) return;
          final snapshot = AuthoritySnapshot(
            updatedAt: DateTime.now().toUtc(),
            items: server,
          );
          await queue.writeSnapshot(owner, snapshot, stillOwner: stillOwner);
          if (!stillOwner()) return;
          await queue.pruneSent(owner, startedAt, stillOwner: stillOwner);
          if (!stillOwner()) return;
          state = state.copyWith(server: server, updatedAt: snapshot.updatedAt);
          // A lista acabou de chegar: não está desatualizada.
          if (failure == AuthoritySendFailure.transient) failure = null;
        } on ApiSessionChangedError {
          failure = AuthoritySendFailure.sessionEnded;
        } on AuthoritySendError catch (error) {
          failure = error.failure;
        }
      }
      final local = await queue.actionsOf(owner);
      if (!_current(generation, session)) return;
      final pending = await queue.pendingPhotosOf(owner);
      if (!_current(generation, session)) return;
      if (identical(_pausedSession, session)) {
        failure = AuthoritySendFailure.sessionEnded;
      }
      state = state.copyWith(
        loading: false,
        refreshing: false,
        local: local,
        pendingPhotos: pending,
        failure: failure,
        clearFailure: failure == null,
        storageFailed: false,
      );
    } catch (_) {
      if (!_current(generation, session)) return;
      state = state.copyWith(
        loading: false,
        refreshing: false,
        storageFailed: true,
      );
    }
  }
}
