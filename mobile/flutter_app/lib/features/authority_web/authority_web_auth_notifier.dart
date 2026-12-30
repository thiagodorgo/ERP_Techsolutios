import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/theme/theme_mode_notifier.dart';
import '../authority/domain/authority_session.dart';
import '../authority/state/authority_auth_notifier.dart';

class AuthorityWebAuthNotifier extends AuthorityAuthNotifier {
  /// O 401 invalida a sessão local sem fazer outro pedido autenticado.
  Future<void> expireSession({AuthoritySession? expected}) async {
    if (!ref.mounted ||
        (expected != null &&
            !identical(state.asData?.value.session, expected))) {
      return;
    }
    final clearing = ref.read(authoritySessionStorageProvider).clear();
    state = const AsyncData(AuthorityAuthState.unauthenticated());
    ref.invalidate(themeModeStoreProvider);
    ref.invalidate(authorityRemovalStoreProvider);
    await clearing;
  }

  @override
  Future<void> logout() async {
    final session = state.asData?.value.session;
    final repository = ref.read(authorityRepositoryProvider);
    await expireSession();
    if (session == null) return;
    try {
      await repository.logout(session.token);
    } catch (_) {
      // A aba já foi limpa, inclusive quando a revogação falha sem rede.
    }
  }
}
