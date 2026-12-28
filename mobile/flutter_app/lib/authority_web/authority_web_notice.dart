import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/authority/state/authority_auth_notifier.dart';

const kAuthorityWebAccessEnded =
    'O seu acesso terminou. Entre de novo para continuar.';

/// O aviso da tela de entrar quando o acesso acaba sem a pessoa tocar em Sair.
final authorityWebNoticeProvider =
    NotifierProvider<AuthorityWebNotice, String?>(AuthorityWebNotice.new);

class AuthorityWebNotice extends Notifier<String?> {
  bool _leaving = false;

  @override
  String? build() {
    ref.listen(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
      (previous, next) {
        if (next != null) {
          state = null;
        } else if (previous != null) {
          state = _leaving ? null : kAuthorityWebAccessEnded;
          _leaving = false;
        }
      },
    );
    return null;
  }

  Future<void> leave() {
    _leaving = true;
    return ref.read(authorityAuthStateProvider.notifier).logout();
  }
}
