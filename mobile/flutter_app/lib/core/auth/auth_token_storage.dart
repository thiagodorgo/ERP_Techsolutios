import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../../features/auth/auth_models.dart';

// Key constants — values written here are never logged
class _K {
  static const accessToken = 'erp.access_token';
  static const refreshToken = 'erp.refresh_token';
  static const tokenExpiryMs = 'erp.token_expiry_ms';
  static const userJson = 'erp.user_safe_json';
  static const bootstrapJson = 'erp.bootstrap_json';
  static const sessionNonce = 'erp.session_nonce';
  static const pendingRevocations = 'erp.pending_revocations';
  static const listenTokens = 'erp.listen_tokens';
}

/// B-APP-SESSAO-RENOVA (D11): um token do "Sair" que o servidor ainda não
/// respondeu de forma definitiva. O `id` separa dois itens do mesmo token.
class PendingRevocation {
  const PendingRevocation({required this.id, required this.token});

  factory PendingRevocation.fromJson(Map<String, dynamic> j) =>
      PendingRevocation(id: j['id'] as String, token: j['token'] as String);

  final String id;
  final String token;

  Map<String, String> toJson() => {'id': id, 'token': token};

  @override
  bool operator ==(Object other) =>
      other is PendingRevocation && other.id == id && other.token == token;

  @override
  int get hashCode => Object.hash(id, token);
}

abstract class AuthTokenStorage {
  Future<void> saveSession(AuthSession session);
  Future<AuthSession?> loadSession();
  Future<void> clearSession();
  Future<void> saveBootstrapJson(String json);
  Future<String?> loadBootstrapJson();
  Future<void> clearBootstrap();

  /// A fila do "Sair" sem servidor (D11). O `clearSession()` não a apaga.
  Future<List<PendingRevocation>> loadPendingRevocations();
  Future<void> savePendingRevocations(List<PendingRevocation> entries);
  Future<Map<String, String>> loadListenTokens();
  Future<void> saveListenTokens(Map<String, String> tokensByTenant);
}

class SecureAuthTokenStorage implements AuthTokenStorage {
  const SecureAuthTokenStorage(this._storage);

  final FlutterSecureStorage _storage;

  @override
  Future<void> saveSession(AuthSession session) async {
    await _storage.write(
      key: _K.accessToken,
      value: session.tokens.accessToken,
    );
    await _storage.write(
      key: _K.tokenExpiryMs,
      value: session.tokens.expiresAt.millisecondsSinceEpoch.toString(),
    );
    if (session.tokens.refreshToken != null) {
      await _storage.write(
        key: _K.refreshToken,
        value: session.tokens.refreshToken,
      );
    }
    // Store only safe user metadata — no password, no raw JWT payload, no private paths
    await _storage.write(
      key: _K.userJson,
      value: jsonEncode({
        ..._userToSafeJson(session.user),
        if (session.personalData != null)
          'personalData': session.personalData!.toJson(),
      }),
    );
    // dart format off
    if (session.sessionNonce != null) await _storage.write(key: _K.sessionNonce, value: session.sessionNonce); // a sessão guardada leva o identificador
    // dart format on
  }

  @override
  Future<AuthSession?> loadSession() async {
    final accessToken = await _storage.read(key: _K.accessToken);
    if (accessToken == null || accessToken.isEmpty) return null;

    final expiryMs = await _storage.read(key: _K.tokenExpiryMs);
    if (expiryMs == null) return null;

    final userJsonStr = await _storage.read(key: _K.userJson);
    if (userJsonStr == null) return null;

    try {
      final expiresAt = DateTime.fromMillisecondsSinceEpoch(
        int.parse(expiryMs),
        isUtc: true,
      );
      final userJson = jsonDecode(userJsonStr) as Map<String, dynamic>;
      final user = _userFromSafeJson(userJson);
      final refreshToken = await _storage.read(key: _K.refreshToken);
      // dart format off
      final sessionNonce = await _storage.read(key: _K.sessionNonce); // o identificador volta com a sessão
      // dart format on

      return AuthSession(
        tokens: AuthTokens(
          accessToken: accessToken,
          refreshToken: refreshToken,
          expiresAt: expiresAt,
        ),
        user: user,
        sessionNonce: sessionNonce,
        personalData: PersonalDataStatus.fromJson(userJson['personalData']),
      );
    } catch (_) {
      // Corrupted storage — clear silently and force re-login
      await clearSession();
      return null;
    }
  }

  @override
  Future<void> clearSession() async {
    // Uma chave que falha não impede as outras de saírem.
    Object? falha;
    for (final key in const [
      _K.accessToken,
      _K.refreshToken,
      _K.tokenExpiryMs,
      _K.userJson,
      _K.sessionNonce,
    ]) {
      try {
        await _erase(key);
      } catch (error) {
        falha ??= error;
      }
    }
    if (falha != null) throw falha;
  }

  /// Apaga a chave; se o cofre falhar duas vezes, grava vazio por cima, que
  /// [loadSession] lê como "sem sessão". Só lança se nem isso for possível.
  Future<void> _erase(String key) async {
    for (var tentativa = 0; tentativa < 2; tentativa++) {
      try {
        return await _storage.delete(key: key);
      } catch (_) {
        // Tenta de novo e, por fim, grava vazio.
      }
    }
    await _storage.write(key: key, value: '');
  }

  @override
  Future<void> saveBootstrapJson(String json) async {
    await _storage.write(key: _K.bootstrapJson, value: json);
  }

  @override
  Future<String?> loadBootstrapJson() => _storage.read(key: _K.bootstrapJson);

  @override
  Future<void> clearBootstrap() => _storage.delete(key: _K.bootstrapJson);

  @override
  Future<List<PendingRevocation>> loadPendingRevocations() async {
    final raw = await _storage.read(key: _K.pendingRevocations);
    if (raw == null) return const [];
    return (jsonDecode(raw) as List<dynamic>)
        .map((e) => PendingRevocation.fromJson(e as Map<String, dynamic>))
        .toList();
  }

  @override
  Future<void> savePendingRevocations(List<PendingRevocation> entries) async {
    // dart format off
    await _storage.write(key: _K.pendingRevocations, value: jsonEncode(entries.map((e) => e.toJson()).toList())); // a fila sobrevive ao fechar o app
    // dart format on
  }

  @override
  Future<Map<String, String>> loadListenTokens() async {
    final raw = await _storage.read(key: _K.listenTokens);
    if (raw == null) return const {};
    final decoded = jsonDecode(raw) as Map<String, dynamic>;
    return decoded.map((key, value) => MapEntry(key, value as String));
  }

  @override
  Future<void> saveListenTokens(Map<String, String> tokensByTenant) =>
      _storage.write(key: _K.listenTokens, value: jsonEncode(tokensByTenant));

  Map<String, Object?> _userToSafeJson(AuthUser user) => {
    'sub': user.sub,
    'email': user.email,
    'tenantId': user.tenantId,
    'tenantRole': user.tenantRole,
    'tenantRoles': user.tenantRoles,
    'permissions': user.permissions,
    'scope': user.scope,
    // NOT stored: password, full JWT payload, private paths, raw tokens beyond accessToken
  };

  AuthUser _userFromSafeJson(Map<String, dynamic> j) => AuthUser(
    sub: j['sub'] as String,
    email: j['email'] as String,
    tenantId: j['tenantId'] as String,
    tenantRole: j['tenantRole'] as String,
    tenantRoles: (j['tenantRoles'] as List<dynamic>).cast<String>(),
    permissions: (j['permissions'] as List<dynamic>).cast<String>(),
    scope: j['scope'] as String,
  );
}

class InMemoryAuthTokenStorage implements AuthTokenStorage {
  AuthSession? _session;
  String? _bootstrapJson;

  @override
  Future<void> saveSession(AuthSession session) async => _session = session;

  @override
  Future<AuthSession?> loadSession() async => _session;

  @override
  Future<void> clearSession() async => _session = null;

  @override
  Future<void> saveBootstrapJson(String json) async => _bootstrapJson = json;

  @override
  Future<String?> loadBootstrapJson() async => _bootstrapJson;

  @override
  Future<void> clearBootstrap() async => _bootstrapJson = null;

  List<PendingRevocation> _pendingRevocations = const [];
  Map<String, String> _listenTokens = const {};

  @override
  Future<List<PendingRevocation>> loadPendingRevocations() async =>
      List.of(_pendingRevocations);

  @override
  Future<void> savePendingRevocations(List<PendingRevocation> entries) async =>
      _pendingRevocations = List.of(entries);

  @override
  Future<Map<String, String>> loadListenTokens() async => Map.of(_listenTokens);

  @override
  Future<void> saveListenTokens(Map<String, String> tokensByTenant) async =>
      _listenTokens = Map.of(tokensByTenant);
}
