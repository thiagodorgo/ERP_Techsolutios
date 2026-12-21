import 'package:dio/dio.dart';

import '../../../core/network/http_client.dart';
import '../domain/authority_session.dart';
import 'authority_codec.dart';

/// Cliente HTTP da superfície móvel da autoridade: JSON comum, SEM
/// `Authorization`. O token da sessão viaja SÓ no header `x-authority-session`.
Dio createAuthorityErpHttpClient() {
  return Dio(
    BaseOptions(
      baseUrl: kDefaultApiBaseUrl,
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 15),
      headers: const {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    ),
  );
}

Dio createAuthorityPortalHttpClient() {
  return Dio(
    BaseOptions(
      baseUrl: kDefaultPortalBaseUrl,
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 15),
      headers: const {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    ),
  );
}

/// Headers de um pedido autenticado da autoridade: `x-authority-session` e mais
/// nada. NUNCA `Authorization`.
Map<String, String> authoritySessionHeaders(String token) => {
  'Content-Type': 'application/json',
  'Accept': 'application/json',
  kAuthoritySessionHeader: token,
};

class AuthorityRepository {
  AuthorityRepository({required Dio erpDio, required Dio portalDio})
    : _erpDio = erpDio,
      _portalDio = portalDio;

  final Dio _erpDio;
  final Dio _portalDio;

  Future<AuthorityChallenge> requestChallenge() async {
    try {
      final response = await _portalDio.post(
        '/portal/v1/authority-mobile/challenge',
      );
      return parseAuthorityChallenge(response.data);
    } on DioException catch (error) {
      throw mapAuthorityChallengeError(error);
    }
  }

  Future<String> login({
    required String username,
    required String password,
    required String challengeId,
    required String solution,
  }) async {
    try {
      final response = await _erpDio.post(
        '/api/v1/auth/login',
        data: {
          'username': username,
          'password': password,
          'challengeId': challengeId,
          'solution': solution,
        },
      );
      return parseAuthorityLoginToken(response.data);
    } on DioException catch (error) {
      throw mapAuthorityLoginError(error);
    }
  }

  Future<AuthorityBootstrap> bootstrap(String token) async {
    try {
      final response = await _portalDio.post(
        '/portal/v1/authority-mobile/bootstrap',
        options: Options(headers: authoritySessionHeaders(token)),
      );
      return parseAuthorityBootstrap(response.data);
    } on DioException catch (error) {
      throw mapAuthoritySessionError(error);
    }
  }

  Future<void> logout(String token) async {
    try {
      await _portalDio.post(
        '/portal/v1/authority-mobile/logout',
        options: Options(headers: authoritySessionHeaders(token)),
      );
    } on DioException catch (error) {
      throw mapAuthoritySessionError(error);
    }
  }
}
