import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../domain/authority_session.dart';
import 'authority_codec.dart';

/// Guarda a sessão da autoridade numa chave PRÓPRIA — nunca na chave do
/// funcionário. As duas sessões coexistem sem se sobrescrever.
abstract interface class AuthoritySessionStorage {
  Future<AuthoritySession?> read();
  Future<void> write(AuthoritySession session);
  Future<void> clear();
}

final class SecureAuthoritySessionStorage implements AuthoritySessionStorage {
  const SecureAuthoritySessionStorage(this._storage);

  static const String _key = 'erp.authority.session.v1';
  final FlutterSecureStorage _storage;

  @override
  Future<AuthoritySession?> read() async {
    final raw = await _storage.read(key: _key);
    if (raw == null || raw.isEmpty) return null;
    return authoritySessionFromJson(raw);
  }

  @override
  Future<void> write(AuthoritySession session) async {
    await _storage.write(
      key: _key,
      value: json.encode(authoritySessionToJson(session)),
    );
  }

  @override
  Future<void> clear() async {
    await _storage.delete(key: _key);
  }
}

/// Para testes, sem canal de plataforma.
final class InMemoryAuthoritySessionStorage implements AuthoritySessionStorage {
  InMemoryAuthoritySessionStorage();

  String? _raw;

  @override
  Future<AuthoritySession?> read() async {
    final raw = _raw;
    if (raw == null) return null;
    return authoritySessionFromJson(raw);
  }

  @override
  Future<void> write(AuthoritySession session) async {
    _raw = json.encode(authoritySessionToJson(session));
  }

  @override
  Future<void> clear() async {
    _raw = null;
  }
}
