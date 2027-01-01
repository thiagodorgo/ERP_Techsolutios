import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/auth/auth_models.dart';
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
/// pergunta falhar, vale o que está guardado. Campo ausente NÃO libera: só um
/// "pode" explícito do servidor entra no app (fail-closed).
///
/// Recusa guardada desta pessoa e organização já vale enquanto se pergunta: só
/// um "pode" do servidor libera.
///
/// Não limpa o cache do bootstrap nem toca fila, evidência ou rascunho: o envio
/// do que está no aparelho depende da sessão da organização.
final appEntryProvider = StreamProvider<MobileAppEntry?>((ref) {
  final key = ref.watch(sessionKeyProvider);
  final offline = ref.watch(
    networkStatusProvider.select((s) => s == NetworkStatus.offline),
  );
  final session = ref.read(authStateProvider).asData?.value.session;
  if (key == null || session == null) {
    return Stream<MobileAppEntry?>.value(null);
  }
  final repo = ref.watch(mobileBootstrapRepositoryProvider);
  return _entryAnswers(
    ref,
    key: key,
    offline: offline,
    session: session,
    repo: repo,
  );
}, retry: (_, _) => null);

Stream<MobileAppEntry> _entryAnswers(
  Ref ref, {
  required String key,
  required bool offline,
  required AuthSession session,
  required MobileBootstrapRepository repo,
}) async* {
  if (!ref.mounted) return;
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
    // Uma falha anterior não vale como resposta: pergunta de novo.
    if (saved == null && ref.exists(bootstrapSessionProvider)) {
      final last = ref.read(bootstrapSessionProvider);
      if (last.hasError && !last.isLoading) {
        ref.invalidate(bootstrapSessionProvider);
      }
    }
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
    if (ref.mounted) yield cachedAnswer();
  }
}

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

/// Só a resposta da sessão viva pode liberar uma tela.
final mobileScreenAccessProvider = Provider<MobileScreenAccess>((ref) {
  final key = ref.watch(sessionKeyProvider);
  final answer = ref.watch(appEntryProvider).value;
  if (key != null && answer?.key == key && answer?.allowed == true) {
    return answer?.access ?? const MobileScreenAccess.closed();
  }
  return const MobileScreenAccess.closed();
});
