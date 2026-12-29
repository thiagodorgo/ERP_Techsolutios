import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../domain/authority_position.dart';
import 'authority_position_source.dart';

/// Na web o portal da autoridade não lê a posição.
AuthorityPositionSource createAuthorityPositionSource(Ref ref) =>
    const _NoPositionSource();

class _NoPositionSource implements AuthorityPositionSource {
  const _NoPositionSource();

  @override
  Future<AuthorityPositionReading> read({required bool ask}) async =>
      const AuthorityPositionReading.no(AuthorityPositionProblem.unsupported);

  @override
  Stream<AuthorityFix> updates() => const Stream.empty();

  @override
  Future<void> openSettings({required bool app}) async {}
}
