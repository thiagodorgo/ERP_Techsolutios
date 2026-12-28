import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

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
  });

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
  }) => AuthorityRemovalsState(
    loading: loading ?? this.loading,
    refreshing: refreshing ?? this.refreshing,
    local: local ?? this.local,
    server: server ?? this.server,
    updatedAt: updatedAt ?? this.updatedAt,
    failure: clearFailure ? null : (failure ?? this.failure),
    storageFailed: storageFailed ?? this.storageFailed,
  );
}

final authorityRemovalsProvider =
    NotifierProvider<AuthorityRemovalsController, AuthorityRemovalsState>(
      AuthorityRemovalsController.new,
    );

class AuthorityRemovalsController extends Notifier<AuthorityRemovalsState> {
  AuthoritySession? _session;

  /// Sobe a cada troca de sessão: resposta antiga não pinta a tela nova.
  int _generation = 0;

  @override
  AuthorityRemovalsState build() {
    final session = ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    );
    _session = session;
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

  bool _current(int generation) => ref.mounted && generation == _generation;

  Future<void> _start(AuthoritySession session, int generation) async {
    if (!_current(generation)) return;
    try {
      final queue = ref.read(authorityRemovalQueueProvider);
      final local = await queue.actionsOf(session.credentialKey);
      final snapshot = await queue.store.readSnapshot(session.credentialKey);
      if (!_current(generation)) return;
      state = state.copyWith(
        local: local,
        server: snapshot?.items,
        updatedAt: snapshot?.updatedAt,
      );
    } catch (_) {
      if (!_current(generation)) return;
      state = state.copyWith(storageFailed: true);
    }
    await sync();
  }

  /// Grava o pedido no aparelho e tenta enviar. `null` = não deu para gravar.
  Future<String?> submit(
    AuthorityRemovalDraft draft, {
    List<AuthorityRemovalPhotoInput> photos = const [],
  }) async {
    final session = _session;
    if (session == null || !session.allows('request_removal')) return null;
    final generation = _generation;
    final queue = ref.read(authorityRemovalQueueProvider);
    final SyncAction action;
    try {
      action = await queue.enqueue(
        session.credentialKey,
        draft,
        photos: photos,
      );
    } catch (_) {
      if (_current(generation)) state = state.copyWith(storageFailed: true);
      return null;
    }
    // A gravação já confirmou a chave. A sincronização relê a fila depois.
    if (_current(generation)) {
      state = state.copyWith(
        local: [...state.local, action],
        storageFailed: false,
      );
      unawaited(sync());
    }
    return action.clientActionId;
  }

  Future<void> retry(String clientActionId) async {
    final session = _session;
    if (session == null) return;
    await ref
        .read(authorityRemovalQueueProvider)
        .retry(session.credentialKey, clientActionId);
    await sync();
  }

  /// Envia o que está na fila e relê "Meus pedidos".
  Future<void> sync() async {
    final session = _session;
    if (session == null) return;
    final generation = _generation;
    final owner = session.credentialKey;
    final queue = ref.read(authorityRemovalQueueProvider);
    final repository = ref.read(authorityRepositoryProvider);
    state = state.copyWith(refreshing: true);
    try {
      AuthoritySendFailure? failure;
      if (session.allows('request_removal')) {
        failure = await queue.drain(
          owner,
          stillOwner: () => _current(generation),
          send: (body) => repository.sendRemoval(session.token, body),
          sendPhoto: (target, id, photo) =>
              repository.sendRemovalPhoto(session.token, target, id, photo),
        );
      }
      if (!_current(generation)) return;
      // Com o envio recusado por sessão, a leitura também seria.
      if (failure != AuthoritySendFailure.sessionEnded &&
          session.allows('my_requests')) {
        try {
          final startedAt = DateTime.now().toUtc();
          final server = await repository.myRequests(session.token);
          if (!_current(generation)) return;
          final snapshot = AuthoritySnapshot(
            updatedAt: DateTime.now().toUtc(),
            items: server,
          );
          await queue.store.writeSnapshot(owner, snapshot);
          await queue.pruneSent(owner, startedAt);
          if (!_current(generation)) return;
          state = state.copyWith(server: server, updatedAt: snapshot.updatedAt);
          // A lista acabou de chegar: não está desatualizada.
          if (failure == AuthoritySendFailure.transient) failure = null;
        } on AuthoritySendError catch (error) {
          failure = error.failure;
        }
      }
      final local = await queue.actionsOf(owner);
      if (!_current(generation)) return;
      state = state.copyWith(
        loading: false,
        refreshing: false,
        local: local,
        failure: failure,
        clearFailure: failure == null,
        storageFailed: false,
      );
    } catch (_) {
      if (!_current(generation)) return;
      state = state.copyWith(
        loading: false,
        refreshing: false,
        storageFailed: true,
      );
    }
  }
}
