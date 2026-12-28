// B-APP-SESSAO-RENOVA (item 68 do portão) — os tipos da renovação da sessão.
import '../../features/auth/auth_models.dart';

/// D6c: a chave da SESSÃO (`sub|organização|identificador do login`): o dono
/// do bootstrap guardado. Duas sessões da mesma pessoa na mesma organização
/// têm chaves diferentes.
// dart format off
String sessionKeyOf(AuthSession s) => '${s.user.sub}|${s.user.tenantId}|${s.sessionNonce ?? ''}'; // a chave é da sessão, não só da pessoa
// dart format on

/// O dono de uma sessão (`sub|organização`), inclusive sob restrição de dados
/// pessoais. Diferente da [sessionKeyOf], não muda a cada login: responde só
/// "de quem é este token".
String sessionOwnerOf(AuthSession s) => '${s.user.sub}|${s.user.tenantId}';

/// A renovação recebeu uma resposta que o app não conseguiu ler, ou o
/// aparelho falhou ao guardar a sessão. É falha LOCAL: a sessão não expira
/// por isso; só a recusa do servidor expira (D3).
final class SessionRenewalLocalError implements Exception {
  const SessionRenewalLocalError();

  @override
  String toString() => 'SessionRenewalLocalError';
}

/// O desfecho de um pedido de renovação depois de um 401 (D3). O
/// interceptador decide o que fazer com o pedido que falhou por ele.
sealed class SessionRenewalOutcome {
  const SessionRenewalOutcome();
}

/// A sessão foi renovada (agora ou por outro pedido): repete com este token.
final class SessionRenewed extends SessionRenewalOutcome {
  const SessionRenewed(this.accessToken, {this.owner});

  final String accessToken;

  /// De quem é [accessToken] (`sessionOwnerOf`). O interceptador só repete o
  /// pedido se for o mesmo dono do pedido.
  final String? owner;
}

/// O servidor recusou a renovação: a sessão expirou, e o app vai ao login.
final class SessionDead extends SessionRenewalOutcome {
  const SessionDead();
}

/// O pedido é de outra sessão (outra época) ou não há sessão autenticada:
/// nunca usa o token da sessão atual.
final class SessionSuperseded extends SessionRenewalOutcome {
  const SessionSuperseded();
}

/// O servidor não foi alcançado (rede, tempo esgotado, 5xx): a sessão fica, e
/// o pedido falha como "sem conexão".
final class SessionUnreachable extends SessionRenewalOutcome {
  const SessionUnreachable();
}

/// Falha local (armazenamento, resposta ilegível): a sessão fica, com relato.
final class SessionRenewalFailed extends SessionRenewalOutcome {
  const SessionRenewalFailed();
}
