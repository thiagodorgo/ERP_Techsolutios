// B-APP-AUTORIDADE-a (CA-01) — o principal do app deixa de ser "funcionário
// sempre": a sessão móvel pode ser de dois tipos. O tipo é decidido por um ÚNICO
// atributo (o identificador digitado no login), nunca por um seletor de conta ou
// por uma string solta. Todo lugar que fala de principal lê esta união selada.

/// Tipo do principal autenticado no app.
enum PrincipalKind { employee, authority }

/// União selada do principal móvel. O router escolhe a home pelo [kind], nunca
/// por string ou por presença de um campo opcional.
sealed class MobilePrincipal {
  const MobilePrincipal();

  PrincipalKind get kind;
}

/// Principal funcionário (fluxo existente, inalterado).
final class EmployeePrincipal extends MobilePrincipal {
  const EmployeePrincipal();

  @override
  PrincipalKind get kind => PrincipalKind.employee;
}

/// Principal autoridade (fatia a — APENAS remoção).
final class AuthorityPrincipal extends MobilePrincipal {
  const AuthorityPrincipal();

  @override
  PrincipalKind get kind => PrincipalKind.authority;
}

/// Lê o `principal_kind` do servidor FALHANDO FECHADO: valor ausente, nulo ou
/// desconhecido LANÇA — nunca vira `employee` por omissão.
PrincipalKind principalKindFromJson(Object? value) {
  if (value == 'authority') return PrincipalKind.authority;
  if (value == 'employee') return PrincipalKind.employee;
  throw const FormatException('principal_kind desconhecido ou ausente.');
}

/// O campo ÚNICO do formulário decide o principal (CA-01): com `@` é e-mail do
/// funcionário; sem `@` é nome de usuário da autoridade.
PrincipalKind loginPrincipalKindFor(String identifier) {
  if (identifier.contains('@')) return PrincipalKind.employee;
  return PrincipalKind.authority;
}
