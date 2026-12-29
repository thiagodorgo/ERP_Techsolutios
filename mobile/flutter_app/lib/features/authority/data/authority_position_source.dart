import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../domain/authority_position.dart';
import 'authority_position_source_stub.dart'
    if (dart.library.io) 'authority_position_source_native.dart'
    as platform
    show createAuthorityPositionSource;

/// O resultado de uma leitura: a posição ou o motivo de não haver.
class AuthorityPositionReading {
  const AuthorityPositionReading.at(AuthorityFix this.fix) : problem = null;

  const AuthorityPositionReading.no(AuthorityPositionProblem this.problem)
    : fix = null;

  final AuthorityFix? fix;
  final AuthorityPositionProblem? problem;
}

/// A posição do aparelho, atrás de uma interface trocável (nos testes e na web
/// não há sensor).
abstract interface class AuthorityPositionSource {
  /// [ask] pede a permissão de novo mesmo que já tenha sido pedida.
  Future<AuthorityPositionReading> read({required bool ask});

  /// Posições do aparelho após uma leitura autorizada.
  Stream<AuthorityFix> updates();

  /// Abre os ajustes do aparelho: os do app ([app]) ou os de localização.
  Future<void> openSettings({required bool app});
}

final authorityPositionSourceProvider = Provider<AuthorityPositionSource>(
  (ref) => platform.createAuthorityPositionSource(ref),
);
