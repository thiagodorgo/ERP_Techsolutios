import 'package:equatable/equatable.dart';

enum AuthStatus {
  unauthenticated,
  authenticating,
  authenticated,
  expired,
  offlineCached,
  error,

  /// B-USERS-ACESSO-SEG (T2): a pessoa entrou com a senha provisória. A sessão
  /// só serve para trocar a senha: NÃO conta como autenticada, fica só em
  /// memória e não aciona bootstrap, sincronização nem telemetria.
  passwordChangeRequired,
  personalDataRestricted,
  secondFactorRequired,
}

enum SecondFactorPurpose { verify, enroll }

class SecondFactorChallenge extends Equatable {
  const SecondFactorChallenge({
    required this.token,
    required this.purpose,
    required this.expiresIn,
  });

  final String token;
  final SecondFactorPurpose purpose;
  final Duration expiresIn;

  @override
  List<Object?> get props => [token, purpose, expiresIn];
}

class AuthTokens extends Equatable {
  const AuthTokens({
    required this.accessToken,
    required this.expiresAt,
    this.refreshToken,
  });

  final String accessToken;
  final String? refreshToken;
  final DateTime expiresAt;

  bool get isExpired => DateTime.now().toUtc().isAfter(expiresAt);

  @override
  List<Object?> get props => [accessToken, expiresAt, refreshToken];
}

class AuthUser extends Equatable {
  const AuthUser({
    required this.sub,
    required this.email,
    required this.tenantId,
    required this.tenantRole,
    required this.tenantRoles,
    required this.permissions,
    required this.scope,
  });

  final String sub;
  final String email;
  final String tenantId;
  final String tenantRole;
  final List<String> tenantRoles;
  final List<String> permissions;
  final String scope;

  @override
  List<Object?> get props => [
    sub,
    email,
    tenantId,
    tenantRole,
    tenantRoles,
    permissions,
    scope,
  ];
}

class PersonalDataStatus extends Equatable {
  const PersonalDataStatus({
    required this.missingFields,
    required this.deadline,
    required this.blocked,
  });

  static PersonalDataStatus? fromJson(Object? json) {
    if (json is! Map || json['bloqueado'] is! bool) return null;
    final fields = json['falta'];
    final deadline = json['prazoEm'];
    return PersonalDataStatus(
      missingFields: fields is List
          ? List.unmodifiable(fields.whereType<String>())
          : const [],
      deadline: deadline is String ? DateTime.tryParse(deadline) : null,
      blocked: json['bloqueado'] as bool,
    );
  }

  final List<String> missingFields;

  /// Prazo para exibição. A autorização vem de [blocked], do servidor.
  final DateTime? deadline;
  final bool blocked;

  Map<String, Object?> toJson() => {
    'falta': missingFields,
    'prazoEm': deadline?.toIso8601String(),
    'bloqueado': blocked,
  };

  @override
  List<Object?> get props => [missingFields, deadline, blocked];
}

class AuthSession extends Equatable {
  const AuthSession({
    required this.tokens,
    required this.user,
    this.mustChangePassword = false,
    this.sessionNonce,
    this.personalData,
  });

  final AuthTokens tokens;
  final AuthUser user;
  final PersonalDataStatus? personalData;

  /// B-APP-SESSAO-RENOVA (D6c): identificador desta sessão, um uuid gerado a
  /// cada login. A renovação o mantém. É ele que separa duas sessões da mesma
  /// pessoa na mesma organização (o dono do cache do bootstrap). `null` numa
  /// sessão antiga, gravada antes do identificador existir.
  final String? sessionNonce;

  /// B-USERS-ACESSO-SEG (T2): sessão RESTRITA, aberta com a senha provisória.
  /// Só o `login()` do repositório remoto liga esta marca, e só quando a
  /// resposta do login traz `must_change_password: true` (RQ-2(b)). Sessão
  /// guardada, renovada ou de desenvolvimento nasce inteira (`false`).
  final bool mustChangePassword;

  bool get isExpired => tokens.isExpired;

  AuthSession withPersonalData(PersonalDataStatus? status) => AuthSession(
    tokens: tokens,
    user: user,
    mustChangePassword: mustChangePassword,
    sessionNonce: sessionNonce,
    personalData: status,
  );

  @override
  List<Object?> get props => [
    tokens,
    user,
    mustChangePassword,
    sessionNonce,
    personalData,
  ];
}

class AuthState extends Equatable {
  const AuthState({
    required this.status,
    this.session,
    this.safeError,
    this.safeNotice,
    this.expiredOwnerSub,
    this.secondFactorChallenge,
  });

  final AuthStatus status;
  final AuthSession? session;

  /// B-APP-SESSAO-RENOVA (D8): na sessão que expirou, o usuário dono dela. A
  /// fila de sincronização continua dele até o novo login.
  final String? expiredOwnerSub;

  // Safe human-readable message — never contains tokens, passwords, or paths
  final String? safeError;

  /// B-USERS-ACESSO-SEG (T2): aviso de sucesso para o login (texto fixo, ex.:
  /// "Senha alterada. Entre com a nova senha."). Nunca vem do servidor.
  final String? safeNotice;
  final SecondFactorChallenge? secondFactorChallenge;

  factory AuthState.awaitingSecondFactor(SecondFactorChallenge challenge) {
    return AuthState(
      status: AuthStatus.secondFactorRequired,
      secondFactorChallenge: challenge,
    );
  }

  factory AuthState.forSession(AuthSession session, {bool offline = false}) {
    final AuthStatus status;
    if (session.mustChangePassword) {
      status = AuthStatus.passwordChangeRequired;
    } else if (session.personalData?.blocked == true) {
      status = AuthStatus.personalDataRestricted;
    } else {
      status = offline ? AuthStatus.offlineCached : AuthStatus.authenticated;
    }
    return AuthState(status: status, session: session);
  }

  PersonalDataStatus? get personalData => session?.personalData;

  bool get isPersonalDataRestricted =>
      status == AuthStatus.personalDataRestricted;

  bool get isAuthenticated =>
      status == AuthStatus.authenticated || status == AuthStatus.offlineCached;

  /// B-USERS-ACESSO-SEG (T2): a sessão restrita da senha provisória.
  bool get isPasswordChangeRequired =>
      status == AuthStatus.passwordChangeRequired;

  AuthState copyWith({
    AuthStatus? status,
    AuthSession? session,
    String? safeError,
    String? safeNotice,
    bool clearSession = false,
    bool clearError = false,
    bool clearNotice = false,
    SecondFactorChallenge? secondFactorChallenge,
    bool clearSecondFactorChallenge = false,
  }) {
    return AuthState(
      status: status ?? this.status,
      session: clearSession ? null : (session ?? this.session),
      safeError: clearError ? null : (safeError ?? this.safeError),
      safeNotice: clearNotice ? null : (safeNotice ?? this.safeNotice),
      expiredOwnerSub: expiredOwnerSub,
      secondFactorChallenge: clearSecondFactorChallenge
          ? null
          : (secondFactorChallenge ?? this.secondFactorChallenge),
    );
  }

  @override
  List<Object?> get props => [
    status,
    session,
    safeError,
    safeNotice,
    expiredOwnerSub,
    secondFactorChallenge,
  ];
}
