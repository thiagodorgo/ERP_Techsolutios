import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/config/server_config.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_session_storage.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('endereço exige URL HTTP absoluta e bem formada', () {
    for (final value in [
      '',
      ' ',
      'api.exemplo.test',
      '/api',
      'ftp://api.exemplo.test',
      'http://',
      'http://host:abc',
      'http://host:99999',
      'https://user:pass@host',
      'https://host/caminho?x=1',
      'https://host/#fragmento',
      'https://host com espaco',
    ]) {
      expect(isValidServerAddress(value), isFalse, reason: value);
    }
    for (final value in [
      'https://api.exemplo.test',
      'https://api.exemplo.test/api/v1',
      'http://10.0.2.2:3000',
      'http://localhost:3000',
    ]) {
      expect(isValidServerAddress(value), isTrue, reason: value);
    }
  });

  test('hosts locais são identificados sem confundir endereços externos', () {
    for (final host in [
      'localhost',
      'LOCALHOST.',
      '127.0.0.1',
      '127.0.0.2',
      '127.255.255.255',
      '0.0.0.0',
      '10.0.2.2',
      '10.0.3.2',
      '::1',
      '0:0:0:0:0:0:0:1',
      '::ffff:10.0.2.2',
      '::ffff:7f00:2',
      '::ffff:0.0.0.0',
    ]) {
      expect(isLocalServerHost(host), isTrue, reason: host);
    }
    for (final host in [
      'api.exemplo.com.br',
      'localhost.exemplo.com.br',
      '128.0.0.2',
      '10.0.2.3',
      '::2',
      '2001:db8::1',
      '::ffff:10.0.2.3',
    ]) {
      expect(isLocalServerHost(host), isFalse, reason: host);
    }
  });

  test('sem servidor, não restaura nem aceita login de funcionário', () async {
    final storage = InMemoryAuthTokenStorage();
    final local = LocalDevAuthRepository(storage: storage);
    await local.login(email: 'demo@example.test', password: 'demo');
    final container = ProviderContainer(
      overrides: [
        authTokenStorageProvider.overrideWithValue(storage),
        authRepositoryProvider.overrideWithValue(local),
        serverConfigurationErrorProvider.overrideWithValue(kServerAddressError),
      ],
    );
    addTearDown(container.dispose);
    expect(
      (await container.read(authStateProvider.future)).isAuthenticated,
      isFalse,
    );
    await container
        .read(authStateProvider.notifier)
        .login(email: 'demo@example.test', password: 'demo');
    expect(
      container.read(authStateProvider).error,
      isA<ApiIntegrationUnavailableError>(),
    );
  });

  test('sem servidor, não restaura nem aceita entrada da autoridade', () async {
    final storage = InMemoryAuthoritySessionStorage();
    await storage.write(
      const AuthoritySession(
        token: 'teste',
        authorityName: 'Autoridade',
        locationNoticeRequired: false,
        capabilities: {},
      ),
    );
    final container = ProviderContainer(
      overrides: [
        authoritySessionStorageProvider.overrideWithValue(storage),
        serverConfigurationErrorProvider.overrideWithValue(kServerAddressError),
      ],
    );
    addTearDown(container.dispose);
    expect(
      (await container.read(authorityAuthStateProvider.future)).isAuthenticated,
      isFalse,
    );
    await expectLater(
      container
          .read(authorityAuthStateProvider.notifier)
          .login(username: 'autoridade', password: 'demo'),
      throwsA(isA<ApiIntegrationUnavailableError>()),
    );
  });
}
