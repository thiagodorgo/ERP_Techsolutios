import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_error.dart';
import '../../../core/network/connectivity_repository.dart';
import '../data/notices_repository.dart';
import '../domain/app_notice.dart';

/// A hora do aparelho; o teste troca por uma hora fixa.
final noticesClockProvider = Provider<DateTime Function()>(
  (ref) => DateTime.now,
);

/// De onde vieram os avisos que a tela mostra.
enum NoticesSource {
  /// Nada para mostrar ainda.
  loading,

  /// Resposta do servidor de agora.
  live,

  /// Lista na tela enquanto a resposta nova não chega.
  updating,

  /// Guardados no aparelho, sem internet.
  savedOffline,

  /// Havia internet, mas a atualização falhou: fica a última lista.
  savedAfterFailure,

  /// Sem internet e nada guardado.
  offlineEmpty,

  /// Sem resposta do servidor e nada guardado.
  failed,

  /// O perfil não pode ler avisos.
  forbidden,
}

class NoticesState {
  const NoticesState(
    this.source, {
    this.notices = const [],
    this.fetchedAt,
    this.canMark = false,
  });

  final NoticesSource source;
  final List<AppNotice> notices;
  final DateTime? fetchedAt;

  /// Marcar como lida: exige a permissão e internet.
  final bool canMark;

  int get unread => notices.where((n) => !n.isRead).length;

  /// Existe uma lista (do servidor ou guardada), mesmo vazia.
  bool get hasList => fetchedAt != null;
}

/// FP-10 — a lista de avisos: primeiro o que está no aparelho; depois, com
/// internet, a resposta do servidor.
class NoticesController extends Notifier<NoticesState> {
  NoticesRepository? _repository;
  bool _offline = false;

  /// Cada leitura nova invalida a anterior: resposta atrasada é descartada.
  int _run = 0;

  /// Os avisos marcados aqui. Uma lista que o servidor montou antes da marca
  /// não os devolve a "não lida".
  final Set<String> _readHere = {};

  @override
  NoticesState build() {
    final previous = _repository;
    final repository = ref.watch(noticesRepositoryProvider);
    _repository = repository;
    _offline = ref.watch(
      networkStatusProvider.select((s) => s == NetworkStatus.offline),
    );
    final run = ++_run;
    if (repository == null) return const NoticesState(NoticesSource.loading);
    if (!repository.canRead) {
      return const NoticesState(NoticesSource.forbidden);
    }
    _open(run, repository);
    // A internet que cai ou volta não apaga a lista que está na tela.
    final shown = identical(previous, repository) ? stateOrNull : null;
    return shown ?? const NoticesState(NoticesSource.loading);
  }

  bool _stale(int run) => !ref.mounted || run != _run;

  Future<void> _open(int run, NoticesRepository repository) async {
    final saved = await repository.loadSaved();
    if (_stale(run)) return;
    await _load(run, repository, saved);
  }

  /// Pede a lista de novo ao servidor (puxar, "Tentar de novo" e o relógio).
  Future<void> refresh() async {
    final repository = _repository;
    if (repository == null || !repository.canRead) return;
    final current = state;
    final fetchedAt = current.fetchedAt;
    await _load(
      ++_run,
      repository,
      fetchedAt == null
          ? await repository.loadSaved()
          : SavedNotices(notices: current.notices, fetchedAt: fetchedAt),
    );
  }

  Future<void> _load(
    int run,
    NoticesRepository repository,
    SavedNotices? saved,
  ) async {
    if (_stale(run)) return;
    if (_offline) {
      _show(
        saved == null ? NoticesSource.offlineEmpty : NoticesSource.savedOffline,
        saved,
      );
      return;
    }
    _show(
      saved == null ? NoticesSource.loading : NoticesSource.updating,
      saved,
    );
    final failure = saved == null
        ? NoticesSource.failed
        : NoticesSource.savedAfterFailure;
    final api = repository.api;
    if (api == null) return _show(failure, saved);
    final List<AppNotice> notices;
    try {
      notices = await api.fetch();
    } on ApiForbiddenError {
      await repository.clear();
      if (!_stale(run)) _show(NoticesSource.forbidden, null);
      return;
    } catch (_) {
      if (!_stale(run)) {
        _show(
          failure,
          saved == null
              ? null
              : SavedNotices(
                  notices: state.notices,
                  fetchedAt: saved.fetchedAt,
                ),
        );
      }
      return;
    }
    if (_stale(run)) return;
    final fresh = SavedNotices(
      notices: _withMarks(notices),
      fetchedAt: ref.read(noticesClockProvider)().toUtc(),
    );
    _show(NoticesSource.live, fresh);
    await repository.save(fresh);
  }

  void _show(NoticesSource source, SavedNotices? saved) {
    final repository = _repository;
    state = NoticesState(
      source,
      notices: List.unmodifiable(saved?.notices ?? const <AppNotice>[]),
      fetchedAt: saved?.fetchedAt,
      canMark:
          !_offline &&
          repository != null &&
          repository.canUpdate &&
          repository.api != null,
    );
  }

  List<AppNotice> _withMarks(List<AppNotice> notices) => [
    for (final n in notices)
      _readHere.contains(n.id) ? n.copyWith(isRead: true) : n,
  ];

  /// Marca um aviso como lido. `false` quando o servidor não confirmou: o
  /// aviso volta a "não lida".
  Future<bool> markRead(String noticeId) =>
      _mark({noticeId}, (api) => api.markRead(noticeId));

  Future<bool> markAllRead() => _mark({
    for (final n in state.notices)
      if (!n.isRead) n.id,
  }, (api) => api.markAllRead());

  Future<bool> _mark(
    Set<String> ids,
    Future<void> Function(NoticesApi api) send,
  ) async {
    final repository = _repository;
    final api = repository?.api;
    if (repository == null || api == null || !state.canMark) return false;
    final marked = {
      for (final n in state.notices)
        if (ids.contains(n.id) && !n.isRead) n.id,
    };
    if (marked.isEmpty) return true;
    _readHere.addAll(marked);
    _apply(marked, isRead: true);
    try {
      await send(api);
    } catch (_) {
      _readHere.removeAll(marked);
      if (ref.mounted && identical(_repository, repository)) {
        _apply(marked, isRead: false);
      }
      return false;
    }
    if (!ref.mounted || !identical(_repository, repository)) return true;
    final fetchedAt = state.fetchedAt;
    if (fetchedAt != null) {
      await repository.save(
        SavedNotices(notices: state.notices, fetchedAt: fetchedAt),
      );
    }
    return true;
  }

  void _apply(Set<String> ids, {required bool isRead}) {
    final current = state;
    state = NoticesState(
      current.source,
      notices: List.unmodifiable([
        for (final n in current.notices)
          ids.contains(n.id) ? n.copyWith(isRead: isRead) : n,
      ]),
      fetchedAt: current.fetchedAt,
      canMark: current.canMark,
    );
  }
}

final noticesControllerProvider =
    NotifierProvider.autoDispose<NoticesController, NoticesState>(
      NoticesController.new,
    );
