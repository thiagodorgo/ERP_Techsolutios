import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_notifier.dart';
import '../network/connectivity_repository.dart';
import 'bootstrap_repository.dart';
import 'bootstrap_session.dart';

typedef MobileAppEntry = ({
  String key,
  bool? allowed,
  MobileScreenAccess? access,
});

/// B-APP-SO-CAMPO: quem usa o app e quem só usa a web é o servidor que diz
/// (`access.channel.mobile_app`). O app pergunta uma vez por sessão com rede,
/// mesmo com bootstrap guardado (o cache sozinho não basta); sem rede, ou se a
/// pergunta falhar, vale o que está guardado. Campo ausente não recusa.
///
/// Recusa guardada desta pessoa e organização já vale enquanto se pergunta: só
/// um "pode" do servidor libera.
///
/// Não limpa o cache do bootstrap nem toca fila, evidência ou rascunho: o envio
/// do que está no aparelho depende da sessão da organização.
final appEntryProvider = StreamProvider<MobileAppEntry?>((ref) async* {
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
  MobileAppEntry cachedAnswer() =>
      (key: key, allowed: saved?.mobileAppAllowed, access: saved?.screenAccess);
  try {
    final cached = await repo.restoreCached();
    if (!ref.mounted) return;
    if (cached != null && bootstrapBelongsTo(cached, session)) saved = cached;
    if (offline) {
      yield cachedAnswer();
      return;
    }
    if (saved?.mobileAppAllowed == false) yield cachedAnswer();
    // Sem bootstrap guardado, o da sessão acabou de vir do servidor: a pergunta
    // é ele, sem um segundo pedido.
    final asked = saved == null
        ? await ref.read(bootstrapSessionProvider.future)
        : await repo.fetch(session);
    if (!ref.mounted) return;
    if (!bootstrapBelongsTo(asked, session)) {
      yield (key: key, allowed: null, access: null);
      return;
    }
    // Resposta sem o campo não desfaz a recusa guardada.
    yield (
      key: key,
      allowed: asked.mobileAppAllowed ?? saved?.mobileAppAllowed,
      access: asked.screenAccess,
    );
  } catch (_) {
    yield cachedAnswer();
  }
}, retry: (_, _) => null);

/// `true` = já se sabe se a sessão viva usa o app ou só a web. Sem rede e sem
/// resposta guardada também conta: a pergunta terminou.
final appEntryKnownProvider = Provider<bool>((ref) {
  final key = ref.watch(sessionKeyProvider);
  final answer = ref.watch(appEntryProvider).value;
  return key != null && answer != null && answer.key == key;
});

/// `true` = a sessão viva só usa o sistema pela web.
final appWebOnlyProvider = Provider<bool>((ref) {
  final key = ref.watch(sessionKeyProvider);
  if (key == null) return false;
  final answer = ref.watch(appEntryProvider).value;
  if (answer != null && answer.key == key) return answer.allowed == false;
  return false;
});

/// Só a resposta da sessão viva pode liberar uma tela.
final mobileScreenAccessProvider = Provider<MobileScreenAccess>((ref) {
  final key = ref.watch(sessionKeyProvider);
  final answer = ref.watch(appEntryProvider).value;
  if (key != null && answer?.key == key && answer?.allowed == true) {
    return answer?.access ?? const MobileScreenAccess.closed();
  }
  return const MobileScreenAccess.closed();
});
