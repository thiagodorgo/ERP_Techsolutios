import 'dart:convert';

import 'package:dio/dio.dart';

import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../domain/authority_session.dart';

// Mensagens FIXAS (superfície pública do app; nada de segredo ou nome/email).
const String kAuthorityLoginRefusedMessage = 'Usuário ou senha inválidos.';
const String kAuthorityChallengeFailedMessage =
    'Não foi possível confirmar o desafio. Tente de novo.';
const String kAuthorityRateLimitedMessage =
    'Muitas tentativas. Tente novamente mais tarde.';

/// Envelope do servidor: `{"data": {...}}`. Falha fechada se não for mapa.
Map<String, dynamic> _dataOf(Map<String, dynamic> envelope) {
  final data = envelope['data'];
  if (data is Map<String, dynamic>) return data;
  throw const FormatException('Envelope sem `data`.');
}

/// Desafio: `{challengeId, salt, difficulty}` (3 chaves; não há expiresAt).
AuthorityChallenge parseAuthorityChallenge(Map<String, dynamic> envelope) {
  final data = _dataOf(envelope);
  final challengeId = data['challengeId'];
  final salt = data['salt'];
  final difficulty = data['difficulty'];
  if (challengeId is! String ||
      challengeId.isEmpty ||
      salt is! String ||
      salt.isEmpty ||
      difficulty is! int ||
      difficulty < 0) {
    throw const FormatException('Desafio inválido.');
  }
  return AuthorityChallenge(
    challengeId: challengeId,
    salt: salt,
    difficulty: difficulty,
  );
}

/// Login da autoridade: devolve o token JWE opaco — e falha fechado se a casa
/// principal não for `authority`.
String parseAuthorityLoginToken(Map<String, dynamic> envelope) {
  final data = _dataOf(envelope);
  if (data['principal_kind'] != 'authority') {
    throw const FormatException('principal_kind de outra casa.');
  }
  final token = data['session'];
  if (token is! String || token.isEmpty) {
    throw const FormatException('sessão ausente.');
  }
  return token;
}

/// Bootstrap: reidrata nome, aviso, unidade e capacidades.
AuthorityBootstrap parseAuthorityBootstrap(Map<String, dynamic> envelope) {
  final data = _dataOf(envelope);
  if (data['principal_kind'] != 'authority') {
    throw const FormatException('principal_kind de outra casa.');
  }
  final authorityName = data['authorityName'];
  final locationNoticeRequired = data['locationNoticeRequired'];
  final unit = data['unit'];
  final capabilities = data['capabilities'];
  if (authorityName is! String ||
      authorityName.isEmpty ||
      locationNoticeRequired is! bool) {
    throw const FormatException('bootstrap inválido.');
  }

  String? unitId;
  if (unit is Map<String, dynamic> && unit['id'] is String) {
    unitId = unit['id'] as String;
  }

  final capabilitySet = <String>{};
  if (capabilities is List) {
    for (final capability in capabilities) {
      if (capability is String && capability.isNotEmpty) {
        capabilitySet.add(capability);
      }
    }
  }

  return AuthorityBootstrap(
    authorityName: authorityName,
    locationNoticeRequired: locationNoticeRequired,
    unitId: unitId,
    capabilities: capabilitySet,
    canUploadPhotos: data['can_upload_photos'] == true,
  );
}

/// Persistência da sessão (JSON) — chave própria, nunca a chave do funcionário.
Map<String, dynamic> authoritySessionToJson(AuthoritySession session) => {
  'token': session.token,
  'authorityName': session.authorityName,
  'locationNoticeRequired': session.locationNoticeRequired,
  'unitId': session.unitId,
  'capabilities': session.capabilities.toList()..sort(),
  'credentialKey': session.credentialKey,
  'can_upload_photos': session.canUploadPhotos,
};

AuthoritySession? authoritySessionFromJson(String raw) {
  final decoded = json.decode(raw);
  if (decoded is! Map) return null;
  final map = decoded.cast<String, dynamic>();
  final token = map['token'];
  final authorityName = map['authorityName'];
  final locationNoticeRequired = map['locationNoticeRequired'];
  final capabilities = map['capabilities'];
  if (token is! String ||
      token.isEmpty ||
      authorityName is! String ||
      authorityName.isEmpty ||
      locationNoticeRequired is! bool) {
    return null;
  }

  String? unitId;
  if (map['unitId'] is String) unitId = map['unitId'] as String;

  final capabilitySet = <String>{};
  if (capabilities is List) {
    for (final capability in capabilities) {
      if (capability is String && capability.isNotEmpty) {
        capabilitySet.add(capability);
      }
    }
  }

  return AuthoritySession(
    token: token,
    authorityName: authorityName,
    locationNoticeRequired: locationNoticeRequired,
    unitId: unitId,
    capabilities: capabilitySet,
    canUploadPhotos: map['can_upload_photos'] == true,
    credentialKey: map['credentialKey'] is String
        ? map['credentialKey'] as String
        : '',
  );
}

/// Erro de LOGIN da autoridade: 401 (credencial), 400 (desafio), 429 (limite).
ApiError mapAuthorityLoginError(DioException error) {
  final status = error.response?.statusCode;
  if (status == 401) {
    return const ApiUnauthorizedError(kAuthorityLoginRefusedMessage);
  }
  if (status == 400) {
    return const ApiServerError(
      statusCode: 400,
      safeMessage: kAuthorityChallengeFailedMessage,
    );
  }
  if (status == 429) {
    return const ApiServerError(
      statusCode: 429,
      safeMessage: kAuthorityRateLimitedMessage,
    );
  }
  return mapDioError(error);
}

/// Erro de DESAFIO: o contrato só distingue 429.
ApiError mapAuthorityChallengeError(DioException error) {
  final status = error.response?.statusCode;
  if (status == 429) {
    return const ApiServerError(
      statusCode: 429,
      safeMessage: kAuthorityRateLimitedMessage,
    );
  }
  return mapDioError(error);
}

/// Erro de sessão (bootstrap/logout): 401 = sessão inválida/expirada.
ApiError mapAuthoritySessionError(DioException error) {
  final status = error.response?.statusCode;
  if (status == 401) return const ApiSessionExpiredError();
  return mapDioError(error);
}
