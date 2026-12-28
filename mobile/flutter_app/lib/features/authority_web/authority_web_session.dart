import 'package:flutter_riverpod/misc.dart' show Override;

import '../authority/data/authority_session_storage.dart';
import '../authority/state/authority_auth_notifier.dart';

/// Instale no ProviderScope raiz do entrypoint web da autoridade.
/// Cada raiz cria seu próprio armazenamento em memória para a sessão da aba.
Override authorityWebSessionStorageOverride() {
  return authoritySessionStorageProvider.overrideWith(
    (ref) => InMemoryAuthoritySessionStorage(),
  );
}
