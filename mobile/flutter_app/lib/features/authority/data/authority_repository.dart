import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:uuid/uuid.dart';

import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../../../shared/ui/ps_fotos.dart';
import '../domain/authority_removal.dart';
import '../domain/authority_session.dart';
import 'authority_codec.dart';

const String kAuthorityRemovalsPath = '/portal/v1/authority-mobile/removals';

/// Teto de páginas de "Meus pedidos" lidas de uma vez (50 por página).
const int kAuthorityMaxRequestPages = 5;

AuthoritySendError mapAuthorityRemovalError(DioException error) {
  return AuthoritySendError(switch (error.response?.statusCode) {
    401 => AuthoritySendFailure.sessionEnded,
    429 => AuthoritySendFailure.rateLimited,
    400 || 413 => AuthoritySendFailure.rejected,
    _ => AuthoritySendFailure.transient,
  });
}

/// A galeria nativa mantém o aviso de acesso negado; a web encerra a sessão.
class AuthorityPhotoSessionEnded extends PsPhotoError {
  const AuthorityPhotoSessionEnded() : super(PsPhotoFailure.denied);
}

PsPhotoError _photoError(DioException error) =>
    error.response?.statusCode == 401
    ? const AuthorityPhotoSessionEnded()
    : psPhotoErrorFrom(error);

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

  /// Pedir remoção. Só 200 com `received: true` conta como enviado.
  Future<AuthorityRemovalReceipt> sendRemoval(
    String token,
    Map<String, Object?> body,
  ) async {
    try {
      final response = await _portalDio.post(
        kAuthorityRemovalsPath,
        data: body,
        options: Options(headers: authoritySessionHeaders(token)),
      );
      final envelope = response.data;
      final data = envelope is Map ? envelope['data'] : null;
      if (response.statusCode != 200 ||
          data is! Map ||
          data['received'] != true) {
        throw const AuthoritySendError(AuthoritySendFailure.transient);
      }
      final target = data['photo_target_ref'];
      return AuthorityRemovalReceipt(
        joined: data['joined'] == true,
        photoTargetRef: target is String && Uuid.isValidUUID(fromString: target)
            ? target
            : null,
      );
    } on DioException catch (error) {
      final apiError = mapDioError(error);
      if (apiError is ApiReplayDeferredError) throw apiError;
      throw mapAuthorityRemovalError(error);
    }
  }

  Future<String> sendRemovalPhoto(
    String token,
    String photoTargetRef,
    String photoClientActionId,
    AuthorityRemovalPhotoInput photo,
  ) async {
    try {
      final response = await _portalDio.post(
        '$kAuthorityRemovalsPath/$photoTargetRef/photos',
        data: FormData.fromMap({
          'photo_client_action_id': photoClientActionId,
          'file': MultipartFile.fromBytes(
            photo.bytes,
            filename: photo.fileName,
            contentType: DioMediaType.parse(photo.contentType),
          ),
        }),
        options: Options(
          headers: {
            'Accept': 'application/json',
            kAuthoritySessionHeader: token,
          },
          contentType: Headers.multipartFormDataContentType,
        ),
      );
      final envelope = response.data;
      final data = envelope is Map ? envelope['data'] : null;
      final status = data is Map ? data['status'] : null;
      if (response.statusCode != 200 || status is! String) {
        throw const AuthoritySendError(AuthoritySendFailure.transient);
      }
      return status;
    } on DioException catch (error) {
      if (error.response?.statusCode == 403) {
        throw const AuthoritySendError(AuthoritySendFailure.rejected);
      }
      final apiError = mapDioError(error);
      if (apiError is ApiReplayDeferredError) throw apiError;
      throw mapAuthorityRemovalError(error);
    }
  }

  /// O endereço de onde o celular está. Sem resposta, sem endereço: nada aqui
  /// impede o pedido.
  Future<String?> addressFor(
    String token,
    double latitude,
    double longitude,
  ) async {
    try {
      final response = await _portalDio.post(
        '/portal/v1/authority-mobile/location/address',
        data: {'latitude': latitude, 'longitude': longitude},
        options: Options(headers: authoritySessionHeaders(token)),
      );
      final envelope = response.data;
      final data = envelope is Map ? envelope['data'] : null;
      final address = data is Map ? data['address'] : null;
      return address is String && address.trim().isNotEmpty
          ? address.trim()
          : null;
    } catch (_) {
      return null;
    }
  }

  /// As fotos de um pedido desta credencial (só a referência de cada uma).
  Future<List<String>> photoRefs(String token, String photoTargetRef) async {
    try {
      final response = await _portalDio.get(
        '$kAuthorityRemovalsPath/$photoTargetRef/photos',
        options: Options(headers: authoritySessionHeaders(token)),
      );
      final envelope = response.data;
      final list = envelope is Map ? envelope['data'] : null;
      if (list is! List) {
        throw const PsPhotoError(PsPhotoFailure.failed);
      }
      return [
        for (final item in list.whereType<Map>())
          if (item['photo_ref'] case final String ref) ref,
      ];
    } on DioException catch (error) {
      throw _photoError(error);
    }
  }

  Future<Uint8List> photoBytes(
    String token,
    String photoTargetRef,
    String photoRef,
  ) async {
    try {
      final response = await _portalDio.get<List<int>>(
        '$kAuthorityRemovalsPath/$photoTargetRef/photos/$photoRef',
        options: Options(
          headers: {kAuthoritySessionHeader: token},
          responseType: ResponseType.bytes,
        ),
      );
      final bytes = response.data;
      if (bytes == null || bytes.isEmpty) {
        throw const PsPhotoError(PsPhotoFailure.failed);
      }
      return Uint8List.fromList(bytes);
    } on DioException catch (error) {
      throw _photoError(error);
    }
  }

  /// "Meus pedidos" da própria credencial, do mais novo para o mais antigo.
  Future<List<AuthorityRequestItem>> myRequests(
    String token, {
    bool Function()? stillCurrent,
  }) async {
    final items = <AuthorityRequestItem>[];
    String? cursor;
    try {
      for (var page = 0; page < kAuthorityMaxRequestPages; page++) {
        if (stillCurrent?.call() == false) throw const ApiSessionChangedError();
        final response = await _portalDio.get(
          kAuthorityRemovalsPath,
          queryParameters: {'limit': 50, 'cursor': ?cursor},
          options: Options(headers: authoritySessionHeaders(token)),
        );
        final envelope = response.data;
        final data = envelope is Map ? envelope['data'] : null;
        final list = data is Map ? data['items'] : null;
        if (list is! List) {
          throw const AuthoritySendError(AuthoritySendFailure.transient);
        }
        items.addAll(
          list.whereType<Map>().map(AuthorityRequestItem.fromServer),
        );
        final next = data is Map ? data['next_cursor'] : null;
        if (next is! String || next.isEmpty) break;
        cursor = next;
      }
    } on DioException catch (error) {
      final apiError = mapDioError(error);
      if (apiError is ApiSessionChangedError) throw apiError;
      throw mapAuthorityRemovalError(error);
    }
    return items;
  }
}
