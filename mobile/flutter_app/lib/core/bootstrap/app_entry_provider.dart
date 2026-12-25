import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_notifier.dart';
import '../network/connectivity_repository.dart';
import 'bootstrap_repository.dart';
import 'bootstrap_session.dart';

/// B-APP-SO-CAMPO: quem usa o app e quem só usa a web é o servidor que diz
/// (`access.channel.mobile_app`). O app pergunta uma vez por sessão com rede,
/// mesmo com bootstrap guardado (o cache sozinho não basta); sem rede, ou se a
/// pergunta falhar, vale o que está guardado. Campo ausente não recusa.
///
/// Não limpa o cache do bootstrap nem toca fila, evidência ou rascunho: o envio
/// do que está no aparelho depende da sessão da organização.
final appEntryProvider = FutureProvider<({String key, bool? allowed})?>((
  ref,
) async {
  final key = ref.watch(sessionKeyProvider);
  final offline = ref.watch(
    networkStatusProvider.select((s) => s == NetworkStatus.offline),
  );
  if (key == null) return null;
  final session = ref.read(authStateProvider).asData?.value.session;
  if (session == null) return null;
  final repo = ref.watch(mobileBootstrapRepositoryProvider);

  BootstrapSession? saved;
  try {
    final cached = await repo.restoreCached();
    if (cached != null && bootstrapBelongsTo(cached, session)) saved = cached;
    if (offline) return (key: key, allowed: saved?.mobileAppAllowed);
    // Sem bootstrap guardado, o da sessão acabou de vir do servidor: a pergunta
    // é ele, sem um segundo pedido.
    final asked = saved == null
        ? await ref.read(bootstrapSessionProvider.future)
        : await repo.fetch(session);
    return (key: key, allowed: asked.mobileAppAllowed);
  } catch (_) {
    return (key: key, allowed: saved?.mobileAppAllowed);
  }
}, retry: (_, _) => null);

/// `true` = a sessão viva só usa o sistema pela web.
final appWebOnlyProvider = Provider<bool>((ref) {
  final key = ref.watch(sessionKeyProvider);
  if (key == null) return false;
  final answer = ref.watch(appEntryProvider).value;
  if (answer != null && answer.key == key) return answer.allowed == false;
  return false;
});
