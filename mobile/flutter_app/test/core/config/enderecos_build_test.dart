import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/config/app_config.dart';
import 'package:erp_techsolutions_mobile/core/config/server_config.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_session_storage.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  const locais = [
    'https://localhost.',
    'https://127.0.0.2',
    'https://0.0.0.0',
    'https://10.0.2.2',
    'https://10.0.3.2',
    'https://[::1]',
    'https://[0:0:0:0:0:0:0:1]',
    'https://[::ffff:10.0.2.2]',
  ];

  test('API ausente usa emulador em desenvolvimento local ou remoto', () {
    if (!const bool.hasEnvironment('API_BASE_URL')) {
      expect(kDefaultApiBaseUrl, kIsDevMode ? 'http://10.0.2.2:3000' : '');
    }
  });

  test('portal sem parâmetro só usa emulador em desenvolvimento', () {
    if (!const bool.hasEnvironment('PORTAL_BASE_URL')) {
      expect(kDefaultPortalBaseUrl, kIsDevMode ? 'http://10.0.2.2:3100' : '');
    }
  });

  test('produção bloqueia endereços locais na API e no portal', () {
    if (kIsDevMode) return;
    final container = ProviderContainer();
    addTearDown(container.dispose);
    if (locais.contains(kDefaultApiBaseUrl)) {
      expect(
        container.read(serverConfigurationErrorProvider),
        kServerAddressError,
      );
    }
    if (locais.contains(kDefaultPortalBaseUrl)) {
      expect(
        container.read(authorityConfigurationErrorProvider),
        kServerAddressError,
      );
    }
  });

  test('T-ORIG-01: provider valida origem da API no build de produção', () {
    if (kIsDevMode || !kIsRemoteAuth) return;
    final container = ProviderContainer();
    addTearDown(container.dispose);
    final address = kDefaultApiBaseUrl;
    if (address == 'https://api.exemplo.com.br' ||
        address == 'https://api.exemplo.com.br/') {
      expect(container.read(serverConfigurationErrorProvider), isNull);
    } else if (address == 'http://api.exemplo.com.br' ||
        address == 'https://api.exemplo.com.br/api/v1' ||
        address == 'https://api.exemplo.com.br/api/v1/') {
      expect(
        container.read(serverConfigurationErrorProvider),
        kServerAddressError,
      );
    }
  });

  test('configuração real não aceita API http em produção', () {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    if (!kIsDevMode && kDefaultApiBaseUrl.startsWith('http://')) {
      expect(
        container.read(serverConfigurationErrorProvider),
        kServerAddressError,
      );
    }
    if (kIsDevMode &&
        kIsRemoteAuth &&
        kDefaultApiBaseUrl == 'http://10.0.2.2:3000') {
      expect(container.read(serverConfigurationErrorProvider), isNull);
    }
  });

  test(
    'API http em produção impede os dois tipos de entrada sem rede',
    () async {
      if (kIsDevMode || !kDefaultApiBaseUrl.startsWith('http://')) return;
      var acessoRepo = false;
      final container = ProviderContainer(
        overrides: [
          authRepositoryProvider.overrideWith((ref) {
            acessoRepo = true;
            throw StateError('não deveria criar repositório');
          }),
          authorityRepositoryProvider.overrideWith((ref) {
            acessoRepo = true;
            throw StateError('não deveria criar repositório');
          }),
        ],
      );
      addTearDown(container.dispose);
      expect(
        (await container.read(authStateProvider.future)).isAuthenticated,
        isFalse,
      );
      expect(
        (await container.read(
          authorityAuthStateProvider.future,
        )).isAuthenticated,
        isFalse,
      );
      await container
          .read(authStateProvider.notifier)
          .login(email: 'demo@example.test', password: 'teste');
      expect(
        container.read(authStateProvider).error,
        isA<ApiIntegrationUnavailableError>(),
      );
      await container
          .read(authStateProvider.notifier)
          .login(email: 'autoridade', password: 'teste');
      expect(
        container.read(authStateProvider).error,
        isA<ApiIntegrationUnavailableError>(),
      );
      expect(acessoRepo, isFalse);
    },
  );

  test(
    'portal inválido bloqueia só autoridade antes de criar repositório',
    () async {
      final apiValida =
          kDefaultApiBaseUrl.startsWith('https://') &&
          !locais.contains(kDefaultApiBaseUrl) &&
          (Uri.parse(kDefaultApiBaseUrl).path.isEmpty ||
              Uri.parse(kDefaultApiBaseUrl).path == '/');
      final portal = Uri.tryParse(kDefaultPortalBaseUrl);
      final portalInvalido =
          locais.contains(kDefaultPortalBaseUrl) ||
          portal == null ||
          !isValidServerAddress(kDefaultPortalBaseUrl) ||
          portal.scheme != 'https' ||
          portal.host.isEmpty ||
          portal.host == '10.0.2.2' ||
          portal.host == '10.0.3.2' ||
          portal.host == 'localhost' ||
          portal.host == '127.0.0.1' ||
          portal.host == '::1' ||
          portal.host == '[::1]';
      if (kIsDevMode || !apiValida) return;
      final config = ProviderContainer();
      addTearDown(config.dispose);
      expect(
        config.read(authorityConfigurationErrorProvider),
        portalInvalido ? kServerAddressError : null,
      );
      if (!portalInvalido) return;
      var repositorioCriado = false;
      final storage = InMemoryAuthTokenStorage();
      final repo = LocalDevAuthRepository(storage: storage);
      final authorityStorage = InMemoryAuthoritySessionStorage();
      await authorityStorage.write(
        const AuthoritySession(
          token: 'teste',
          authorityName: 'Autoridade',
          locationNoticeRequired: false,
          capabilities: {},
        ),
      );
      final container = ProviderContainer(
        overrides: [
          authTokenStorageProvider.overrideWithValue(storage),
          authRepositoryProvider.overrideWithValue(repo),
          authoritySessionStorageProvider.overrideWithValue(authorityStorage),
          authorityRepositoryProvider.overrideWith((ref) {
            repositorioCriado = true;
            throw StateError('não deveria criar o repositório');
          }),
        ],
      );
      addTearDown(container.dispose);
      expect(container.read(serverConfigurationErrorProvider), isNull);
      expect(
        (await container.read(
          authorityAuthStateProvider.future,
        )).isAuthenticated,
        isFalse,
      );
      expect(await authorityStorage.read(), isNotNull);
      await container.read(authStateProvider.future);
      await container
          .read(authStateProvider.notifier)
          .login(email: 'autoridade', password: 'teste');
      expect(
        container.read(authStateProvider).error,
        isA<ApiIntegrationUnavailableError>(),
      );
      expect(repositorioCriado, isFalse);
      await container
          .read(authStateProvider.notifier)
          .login(email: 'demo@example.test', password: 'demo');
      expect(
        container.read(authStateProvider).asData?.value.isAuthenticated,
        isTrue,
      );
    },
  );

  testWidgets('formulário mostra aviso ao tentar entrada da autoridade', (
    tester,
  ) async {
    if (kIsDevMode ||
        kDefaultApiBaseUrl != 'https://api.exemplo.com.br' ||
        kDefaultPortalBaseUrl.isNotEmpty) {
      return;
    }
    var repositorioCriado = false;
    final storage = InMemoryAuthTokenStorage();
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authTokenStorageProvider.overrideWithValue(storage),
          authRepositoryProvider.overrideWithValue(
            LocalDevAuthRepository(storage: storage),
          ),
          authoritySessionStorageProvider.overrideWithValue(
            InMemoryAuthoritySessionStorage(),
          ),
          authorityRepositoryProvider.overrideWith((ref) {
            repositorioCriado = true;
            throw StateError('não deveria criar o repositório');
          }),
        ],
        child: MaterialApp(
          theme: ErpMobileTheme.light(),
          home: const LoginScreen(),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text(kServerAddressError), findsNothing);
    await tester.enterText(find.byType(TextField).at(0), 'autoridade');
    await tester.enterText(find.byType(TextField).at(1), 'teste');
    await tester.ensureVisible(find.byKey(const Key('login-entrar')));
    await tester.tap(find.byKey(const Key('login-entrar')));
    await tester.pumpAndSettle();
    expect(find.text(kServerAddressError), findsOneWidget);
    expect(repositorioCriado, isFalse);
  });
  test(
    'autoridade entra com endereços válidos e realiza as três chamadas',
    () async {
      final producaoValida =
          !kIsDevMode &&
          kDefaultApiBaseUrl == 'https://api.exemplo.com.br' &&
          kDefaultPortalBaseUrl == 'https://portal.exemplo.com.br';
      final devLocal =
          kIsDevMode &&
          kDefaultApiBaseUrl == 'http://10.0.2.2:3000' &&
          kDefaultPortalBaseUrl == 'http://10.0.2.2:3100';
      if (!producaoValida && !devLocal) return;
      final erp = createAuthorityErpHttpClient();
      final portal = createAuthorityPortalHttpClient();
      final chamadas = <String>[];
      void instalar(Dio dio) {
        dio.interceptors.add(
          InterceptorsWrapper(
            onRequest: (opcoes, handler) {
              chamadas.add(opcoes.path);
              final Map<String, dynamic> data;
              if (opcoes.path.endsWith('/challenge')) {
                data = {
                  'data': {
                    'challengeId': 'c-1',
                    'salt': 'salt',
                    'difficulty': 0,
                  },
                };
              } else if (opcoes.path.endsWith('/auth/login')) {
                data = {
                  'data': {'principal_kind': 'authority', 'session': 'jwe'},
                };
              } else {
                data = {
                  'data': {
                    'principal_kind': 'authority',
                    'authorityName': 'Autoridade',
                    'locationNoticeRequired': false,
                    'unit': {'id': 'u-1'},
                    'capabilities': ['profile'],
                  },
                };
              }
              handler.resolve(
                Response<dynamic>(
                  requestOptions: opcoes,
                  statusCode: 200,
                  data: data,
                ),
              );
            },
          ),
        );
      }

      instalar(erp);
      instalar(portal);
      final storage = InMemoryAuthTokenStorage();
      final container = ProviderContainer(
        overrides: [
          authTokenStorageProvider.overrideWithValue(storage),
          authRepositoryProvider.overrideWithValue(
            LocalDevAuthRepository(storage: storage),
          ),
          authoritySessionStorageProvider.overrideWithValue(
            InMemoryAuthoritySessionStorage(),
          ),
          authorityRepositoryProvider.overrideWithValue(
            AuthorityRepository(erpDio: erp, portalDio: portal),
          ),
        ],
      );
      addTearDown(container.dispose);
      await container.read(authStateProvider.future);
      await container
          .read(authStateProvider.notifier)
          .login(email: 'autoridade', password: 'teste');
      expect(
        (await container.read(
          authorityAuthStateProvider.future,
        )).isAuthenticated,
        isTrue,
      );
      expect(chamadas, [
        '/portal/v1/authority-mobile/challenge',
        '/api/v1/auth/login',
        '/portal/v1/authority-mobile/bootstrap',
      ]);
    },
  );
}
