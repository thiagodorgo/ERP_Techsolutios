// B-APP-AUTORIDADE-a — domínio da sessão móvel da autoridade: um token JWE
// OPACO (nunca interpretado no app) mais o bootstrap reidratado (nome, aviso de
// localização, unidade e capacidades). A FONTE das capacidades é o bootstrap.

/// M-16: as capacidades da fatia a — EXATAMENTE 3, nesta ordem.
const List<String> authorityMobileCapabilities = [
  'request_removal',
  'my_requests',
  'profile',
];

/// M-03: os verbos do outro papel (decidir a liberação), negados POR PRESENÇA
/// (a ausência no app é estrutural; a rota reafirma com 403).
const List<String> authorityMobileForbiddenActions = [
  'approve',
  'reject',
  'release',
];

/// Transporte da sessão móvel: `x-authority-session`, NUNCA `Authorization`.
const String kAuthoritySessionHeader = 'x-authority-session';

class AuthorityChallenge {
  const AuthorityChallenge({
    required this.challengeId,
    required this.salt,
    required this.difficulty,
  });

  final String challengeId;
  final String salt;
  final int difficulty;
}

/// O que o `bootstrap` devolve (a fonte das capacidades do principal).
class AuthorityBootstrap {
  const AuthorityBootstrap({
    required this.authorityName,
    required this.locationNoticeRequired,
    required this.capabilities,
    this.unitId,
    this.canUploadPhotos = false,
  });

  final String authorityName;
  final bool locationNoticeRequired;
  final String? unitId;
  final Set<String> capabilities;
  final bool canUploadPhotos;

  bool allows(String capability) => capabilities.contains(capability);
}

/// A sessão autenticada completa (token + bootstrap reidratado).
class AuthoritySession {
  const AuthoritySession({
    required this.token,
    required this.authorityName,
    required this.locationNoticeRequired,
    required this.capabilities,
    this.unitId,
    this.canUploadPhotos = false,
    this.credentialKey = '',
  });

  /// Sessão vazia, usada apenas onde não há um provider para reidratar (rota de
  /// teste sem ProviderScope). `allows()` falha fechado para toda capacidade.
  static const AuthoritySession empty = AuthoritySession(
    token: '',
    authorityName: '',
    locationNoticeRequired: false,
    capabilities: <String>{},
  );

  final String token;
  final String authorityName;
  final bool locationNoticeRequired;
  final String? unitId;
  final Set<String> capabilities;
  final bool canUploadPhotos;

  /// Dono da fila e do retrato no aparelho: resumo do usuário digitado no
  /// login (o token muda a cada entrada; o dono não). Nunca sai do aparelho.
  final String credentialKey;

  bool allows(String capability) => capabilities.contains(capability);

  AuthorityBootstrap get bootstrap => AuthorityBootstrap(
    authorityName: authorityName,
    locationNoticeRequired: locationNoticeRequired,
    unitId: unitId,
    capabilities: capabilities,
    canUploadPhotos: canUploadPhotos,
  );
}
