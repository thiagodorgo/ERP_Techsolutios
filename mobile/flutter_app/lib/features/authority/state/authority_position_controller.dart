import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/connectivity_repository.dart';
import '../data/authority_position_source.dart';
import '../domain/authority_position.dart';
import '../domain/authority_session.dart';
import 'authority_auth_notifier.dart';

class AuthorityPositionState {
  const AuthorityPositionState({
    this.locating = false,
    this.fix,
    this.problem,
    this.noticeRequired = false,
    this.address,
  });

  final bool locating;

  /// A última posição lida (com problema, só serve de área do mapa).
  final AuthorityFix? fix;
  final AuthorityPositionProblem? problem;

  /// O aviso de localização do portal ainda não foi aceito: nada é lido.
  final bool noticeRequired;
  final String? address;

  /// A posição vale agora (o ponto azul aparece).
  bool get hasPosition => fix != null && problem == null && !noticeRequired;

  /// O que preenche o local do pedido.
  String? get suggestion => hasPosition ? address ?? fix!.readable : null;
}

/// A posição do celular para o Início e o pedido. Só existe na memória, é lida
/// apenas por quem pode pedir remoção após o aviso e pode ser usada para
/// achar o endereço, centralizar o mapa e preencher o pedido.
final authorityPositionProvider =
    NotifierProvider<AuthorityPositionController, AuthorityPositionState>(
      AuthorityPositionController.new,
    );

/// Enquanto o cartão do Início está visível e sem rede, acompanha apenas o GPS.
final authorityOfflinePositionUpdatesProvider =
    StreamProvider.autoDispose<AuthorityFix>((ref) {
      final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
      final allowed = ref.watch(
        authorityPositionProvider.select((position) => position.hasPosition),
      );
      if (!offline || !allowed) return const Stream.empty();
      return ref.watch(authorityPositionSourceProvider).updates();
    });

class AuthorityPositionController extends Notifier<AuthorityPositionState> {
  AuthoritySession? _session;
  int _generation = 0;
  bool _reading = false;

  /// A posição do endereço que está na tela, ou em consulta.
  AuthorityFix? _addressed;

  @override
  AuthorityPositionState build() {
    _session = ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    );
    _generation++;
    _reading = false;
    _addressed = null;
    ref.listen(networkStatusProvider, (_, next) {
      if (next == NetworkStatus.online) unawaited(_lookup());
    });
    // A sessão pode chegar depois da tela: lê quando ela chegar.
    if (_session != null) {
      scheduleMicrotask(() {
        if (ref.mounted) unawaited(refresh());
      });
    }
    return const AuthorityPositionState();
  }

  Future<void> refresh({bool ask = false}) async {
    final session = _session;
    if (session == null ||
        !session.allows('request_removal') ||
        !ref.read(authorityOfflineQueueProvider)) {
      return;
    }
    if (session.locationNoticeRequired) {
      state = const AuthorityPositionState(noticeRequired: true);
      return;
    }
    if (_reading) return;
    _reading = true;
    final generation = _generation;
    state = AuthorityPositionState(
      locating: true,
      fix: state.fix,
      problem: state.problem,
      address: state.address,
    );
    final reading = await ref
        .read(authorityPositionSourceProvider)
        .read(ask: ask);
    if (!ref.mounted || generation != _generation) return;
    _reading = false;
    final fix = reading.fix;
    if (fix == null) {
      state = AuthorityPositionState(fix: state.fix, problem: reading.problem);
      _addressed = null;
      return;
    }
    _acceptFix(fix);
    await _lookup();
  }

  void updateOfflineFix(AuthorityFix fix) {
    if (!state.hasPosition ||
        ref.read(networkStatusProvider) != NetworkStatus.offline) {
      return;
    }
    _acceptFix(fix);
  }

  void _acceptFix(AuthorityFix fix) {
    final addressed = _addressed;
    final samePlace =
        addressed != null &&
        addressed.metersTo(fix) <= kAuthoritySamePlaceMeters;
    if (!samePlace) _addressed = null;
    state = AuthorityPositionState(
      fix: fix,
      address: samePlace ? state.address : null,
    );
  }

  Future<void> _lookup() async {
    final session = _session;
    final fix = state.fix;
    if (session == null ||
        !state.hasPosition ||
        state.address != null ||
        _addressed != null ||
        ref.read(networkStatusProvider) == NetworkStatus.offline) {
      return;
    }
    final generation = _generation;
    _addressed = fix;
    final address = await ref
        .read(authorityRepositoryProvider)
        .addressFor(session.token, fix!.latitude, fix.longitude);
    // Resposta de outra credencial ou de um lugar que já ficou para trás.
    if (!ref.mounted ||
        generation != _generation ||
        !identical(_addressed, fix)) {
      return;
    }
    if (address == null) {
      // Sem resposta, a próxima leitura tenta de novo.
      _addressed = null;
      return;
    }
    state = AuthorityPositionState(
      locating: state.locating,
      fix: state.fix,
      address: address,
    );
  }
}
