import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_notifier.dart';
import '../network/connectivity_repository.dart';
import 'bootstrap_repository.dart';
import 'bootstrap_session.dart';

/// B-APP-SO-CAMPO: quem usa o app e quem só usa a web é o servidor que diz
/// (`access.channel.mobile_app`). O app pergunta uma vez por sessão com rede,
/// mesmo com bootstrap guardado (o cache sozinho não basta); sem rede, ou se a
/// pergunta falhar, vale o que está guardado. Campo ausente NÃO libera: só um
/// "pode" explícito do servidor entra no app (fail-closed).
///
/// Recusa guardada desta pessoa e organização já vale enquanto se pergunta: só
/// um "pode" do servidor libera.
///
/// Não limpa o cache do bootstrap nem toca fila, evidência ou rascunho: o envio
/// do que está no aparelho depende da sessão da organização.
final appEntryProvider = StreamProvider<({String key, bool? allowed})?>((
  ref,
) async* {
  final key = ref.watch(sessionKeyProvider);
  final offline = ref.watch(
    networkStatusProvider.select((s) => s == NetworkStatus.offline),
  );
  final session = ref.read(authStateProvider).asData?.value.session;
  if (key == null || session == null) {
    yield null;
    return;
  }
  final repo = ref.watch(mobileBootstrapRepositoryProvider);

  BootstrapSession? saved;
  try {
    final cached = await repo.restoreCached();
    if (cached != null && bootstrapBelongsTo(cached, session)) saved = cached;
    if (offline) {
      yield (key: key, allowed: saved?.mobileAppAllowed);
      return;
    }
    if (saved?.mobileAppAllowed == false) yield (key: key, allowed: false);
    // Sem bootstrap guardado, o da sessão acabou de vir do servidor: a pergunta
    // é ele, sem um segundo pedido.
    final asked = saved == null
        ? await ref.read(bootstrapSessionProvider.future)
        : await repo.fetch(session);
    // Resposta sem o campo não desfaz a recusa guardada.
    yield (
      key: key,
      allowed: asked.mobileAppAllowed ?? saved?.mobileAppAllowed,
    );
  } catch (_) {
    yield (key: key, allowed: saved?.mobileAppAllowed);
  }
}, retry: (_, _) => null);

/// `true` = já se sabe o que a sessão viva faz (app ou só web); sem rede e sem
/// resposta guardada também conta: a pergunta terminou e, sem o campo, não entra.
final appEntryKnownProvider = Provider<bool>((ref) {
  final key = ref.watch(sessionKeyProvider);
  final answer = ref.watch(appEntryProvider).value;
  return key != null && answer != null && answer.key == key;
});

/// `true` = a sessão viva só usa o sistema pela web. Campo ausente (null) conta
/// como recusa: sem a decisão explícita do servidor, não se entra no app.
final appWebOnlyProvider = Provider<bool>((ref) {
  final key = ref.watch(sessionKeyProvider);
  if (key == null) return false;
  final answer = ref.watch(appEntryProvider).value;
  if (answer != null && answer.key == key) return answer.allowed != true;
  return false;
});
