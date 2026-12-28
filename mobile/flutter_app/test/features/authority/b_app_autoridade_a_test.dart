import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/core/auth/mobile_principal.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_notifier.dart';
import 'package:erp_techsolutions_mobile/core/theme/theme_mode_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/core/permissions/mobile_gates.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_codec.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_removal.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_session_storage.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_pow.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_layout.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_my_requests_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/ps_componentes.dart';

DioException _dioError(int statusCode) {
  return DioException(
    requestOptions: RequestOptions(path: '/api/v1/auth/login'),
    response: Response<dynamic>(
      requestOptions: RequestOptions(path: '/api/v1/auth/login'),
      statusCode: statusCode,
      data: {
        'error': {'code': 'X'},
      },
    ),
    type: DioExceptionType.badResponse,
  );
}

const _sessaoCompleta = AuthoritySession(
  token: 'jwe',
  authorityName: 'Zona Oeste',
  locationNoticeRequired: true,
  unitId: 'u-1',
  capabilities: {'request_removal', 'my_requests', 'profile'},
  credentialKey: 'dono-a',
);

class _SessaoFixa extends AuthorityAuthNotifier {
  @override
  Future<AuthorityAuthState> build() async =>
      const AuthorityAuthState.authenticated(_sessaoCompleta);
}

class _SemPedidos extends AuthorityRepository {
  _SemPedidos() : super(erpDio: Dio(), portalDio: Dio());

  @override
  Future<List<AuthorityRequestItem>> myRequests(
    String token, {
    bool Function()? stillCurrent,
  }) async => const [];
}

void main() {
  group(
    'B-APP-AUTORIDADE-a — T-01/M-01 (principal tipado + PoW, fail-closed)',
    () {
      test('identificador com @ é funcionário; sem @ é autoridade', () {
        expect(
          loginPrincipalKindFor('operador@empresa.com'),
          PrincipalKind.employee,
        );
        expect(
          loginPrincipalKindFor('fiscal.da.zona'),
          PrincipalKind.authority,
        );
      });

      test(
        'principal_kind desconhecido/nulo LANÇA (nunca vira employee por omissão)',
        () {
          expect(() => principalKindFromJson('employe'), throwsFormatException);
          expect(() => principalKindFromJson(null), throwsFormatException);
          expect(() => principalKindFromJson({'x': 1}), throwsFormatException);
        },
      );

      test('principal_kind conhecido decodifica', () {
        expect(principalKindFromJson('authority'), PrincipalKind.authority);
        expect(principalKindFromJson('employee'), PrincipalKind.employee);
      });

      test('PoW: digest é espelho do servidor sha256("salt:solution")', () {
        expect(
          authorityPowDigest('abc', '7'),
          sha256.convert(utf8.encode('abc:7')).toString(),
        );
        expect(
          authorityHasLeadingZeroNibbles(authorityPowDigest('abc', '0'), 0),
          isTrue,
        );
      });

      test(
        'PoW: solver acha solução válida e respeita o teto de iterações',
        () {
          const salt = 'teste-solto';
          const difficulty = 3;
          final solution = authoritySolveChallenge(salt, difficulty);
          expect(solution, isNotNull);
          expect(
            authorityHasLeadingZeroNibbles(
              authorityPowDigest(salt, solution!),
              difficulty,
            ),
            isTrue,
          );
          expect(authoritySolveChallenge(salt, 40, maxIterations: 100), isNull);
        },
      );

      test(
        'mapeamento de erro: 401/400/429 → mensagens fixas; resto → fallback',
        () {
          final unauthorized = mapAuthorityLoginError(_dioError(401));
          expect(unauthorized, isA<ApiUnauthorizedError>());
          expect(unauthorized.safeMessage, kAuthorityLoginRefusedMessage);

          final challengeFail = mapAuthorityLoginError(_dioError(400));
          expect(challengeFail, isA<ApiServerError>());
          expect(
            (challengeFail as ApiServerError).safeMessage,
            kAuthorityChallengeFailedMessage,
          );

          final rateLimited = mapAuthorityLoginError(_dioError(429));
          expect(rateLimited, isA<ApiServerError>());
          expect(
            (rateLimited as ApiServerError).safeMessage,
            kAuthorityRateLimitedMessage,
          );

          final server = mapAuthorityLoginError(_dioError(500));
          expect(server, isA<ApiServerError>());
        },
      );

      test('sessão sobrevive a round-trip JSON no armazenamento', () async {
        final storage = InMemoryAuthoritySessionStorage();
        const session = AuthoritySession(
          token: 'jwe',
          authorityName: 'Zona Oeste',
          locationNoticeRequired: false,
          capabilities: {'request_removal'},
        );
        await storage.write(session);
        final restored = await storage.read();
        expect(restored, isNotNull);
        expect(restored!.token, 'jwe');
        expect(restored.authorityName, 'Zona Oeste');
        expect(restored.capabilities, {'request_removal'});
        await storage.clear();
        expect(await storage.read(), isNull);
      });
    },
  );

  group(
    'B-APP-AUTORIDADE-a — T-02/M-02 (sessão só em x-authority-session)',
    () {
      test('headers levam x-authority-session e NUNCA Authorization', () {
        final headers = authoritySessionHeaders('token-jwe');
        expect(headers[kAuthoritySessionHeader], 'token-jwe');
        expect(headers.containsKey('Authorization'), isFalse);
      });

      test('cliente da autoridade não injeta Authorization', () {
        final erpDio = createAuthorityErpHttpClient();
        final portalDio = createAuthorityPortalHttpClient();
        expect(erpDio.options.baseUrl, kDefaultApiBaseUrl);
        expect(portalDio.options.baseUrl, kDefaultPortalBaseUrl);
        expect(erpDio.options.headers.containsKey('Authorization'), isFalse);
        expect(portalDio.options.headers.containsKey('Authorization'), isFalse);
      });

      test(
        'login usa ERP; challenge, bootstrap e logout usam portal',
        () async {
          final erpDio = createAuthorityErpHttpClient();
          final portalDio = createAuthorityPortalHttpClient();
          final chamadas = <Uri>[];

          void instalarDubles(Dio dio) {
            dio.interceptors.add(
              InterceptorsWrapper(
                onRequest: (options, handler) {
                  chamadas.add(options.uri);
                  Map<String, dynamic> data;
                  if (options.path.endsWith('/challenge')) {
                    data = {
                      'data': {
                        'challengeId': 'c-1',
                        'salt': 'salt',
                        'difficulty': 0,
                      },
                    };
                  } else if (options.path.endsWith('/auth/login')) {
                    data = {
                      'data': {'principal_kind': 'authority', 'session': 'jwe'},
                    };
                  } else if (options.path.endsWith('/bootstrap')) {
                    data = {
                      'data': {
                        'principal_kind': 'authority',
                        'authorityName': 'Autoridade',
                        'locationNoticeRequired': false,
                        'unit': {'id': 'u-1'},
                        'capabilities': ['profile'],
                      },
                    };
                  } else {
                    data = {
                      'data': {'revoked': true},
                    };
                  }
                  handler.resolve(
                    Response<dynamic>(
                      requestOptions: options,
                      statusCode: 200,
                      data: data,
                    ),
                  );
                },
              ),
            );
          }

          instalarDubles(erpDio);
          instalarDubles(portalDio);
          final repository = AuthorityRepository(
            erpDio: erpDio,
            portalDio: portalDio,
          );
          await repository.requestChallenge();
          await repository.login(
            username: 'autoridade',
            password: 'senha',
            challengeId: 'c-1',
            solution: '0',
          );
          await repository.bootstrap('jwe');
          await repository.logout('jwe');

          expect(chamadas.map((uri) => uri.toString()).toList(), [
            '$kDefaultPortalBaseUrl/portal/v1/authority-mobile/challenge',
            '$kDefaultApiBaseUrl/api/v1/auth/login',
            '$kDefaultPortalBaseUrl/portal/v1/authority-mobile/bootstrap',
            '$kDefaultPortalBaseUrl/portal/v1/authority-mobile/logout',
          ]);
        },
      );
    },
  );

  group('B-APP-AUTORIDADE-a — T-03 (capacidades + negação estrutural)', () {
    test('capacidades da fatia a: request_removal, my_requests, profile', () {
      expect(authorityMobileCapabilities, [
        'request_removal',
        'my_requests',
        'profile',
      ]);
    });

    test('verbos de decisão do outro papel são negados POR PRESENÇA', () {
      expect(authorityMobileForbiddenActions, ['approve', 'reject', 'release']);
      expect(
        authorityMobileCapabilities.toSet().intersection(
          authorityMobileForbiddenActions.toSet(),
        ),
        isEmpty,
      );
    });

    test('bootstrap só habilita o que veio; allows() é fail-closed', () {
      final bootstrap = parseAuthorityBootstrap(const {
        'data': {
          'principal_kind': 'authority',
          'authorityName': 'Zona Oeste',
          'locationNoticeRequired': true,
          'unit': {'id': 'u-1'},
          'capabilities': ['request_removal', 'profile'],
        },
      });
      expect(bootstrap.capabilities, {'request_removal', 'profile'});
      expect(bootstrap.allows('request_removal'), isTrue);
      expect(bootstrap.allows('my_requests'), isFalse);
      expect(bootstrap.allows('approve'), isFalse);
      expect(
        AuthorityMobileGates.pedirRemocao.permite(bootstrap.capabilities),
        isTrue,
      );
      expect(
        AuthorityMobileGates.meusPedidos.permite(bootstrap.capabilities),
        isFalse,
      );
    });

    test('bootstrap com principal_kind errado lança (fail-closed)', () {
      expect(
        () => parseAuthorityBootstrap(const {
          'data': {
            'principal_kind': 'employee',
            'authorityName': 'X',
            'locationNoticeRequired': false,
            'capabilities': <String>[],
          },
        }),
        throwsFormatException,
      );
    });

    test('login devolve o token opaco; principal_kind errado lança', () {
      expect(
        parseAuthorityLoginToken(const {
          'data': {'principal_kind': 'authority', 'session': 'jwe'},
        }),
        'jwe',
      );
      expect(
        () => parseAuthorityLoginToken(const {
          'data': {'principal_kind': 'employee', 'session': 'jwe'},
        }),
        throwsFormatException,
      );
    });
  });

  group(
    'B-APP-AUTORIDADE-a — T-08/M-08 (48dp, 390×812 sem overflow, tema único)',
    () {
      const session = AuthoritySession(
        token: 'jwe',
        authorityName: 'Zona Oeste',
        locationNoticeRequired: true,
        unitId: 'u-1',
        capabilities: {'request_removal', 'my_requests', 'profile'},
      );

      Future<void> pumpAt390(WidgetTester tester, Widget widget) async {
        tester.view.physicalSize = const Size(390, 812);
        tester.view.devicePixelRatio = 1.0;
        addTearDown(tester.view.resetPhysicalSize);
        addTearDown(tester.view.resetDevicePixelRatio);
        await tester.pumpWidget(
          ProviderScope(
            overrides: [
              authorityAuthStateProvider.overrideWith(_SessaoFixa.new),
              authorityRemovalStoreProvider.overrideWithValue(
                InMemoryAuthorityRemovalStore(),
              ),
              authorityRepositoryProvider.overrideWithValue(_SemPedidos()),
              themeModeStoreProvider.overrideWithValue(
                InMemoryThemeModeStore(),
              ),
            ],
            child: MaterialApp(theme: AuthorityTheme.pessoal(), home: widget),
          ),
        );
        await tester.pumpAndSettle();
      }

      test('âncora do plano: kAuthorityMinTouchTarget == 48.0', () {
        expect(kAuthorityMinTouchTarget, 48.0);
      });

      testWidgets('home: 3 entradas em 48dp+, sem overflow em 390×812', (
        tester,
      ) async {
        await pumpAt390(tester, const AuthorityHomeScreen(session: session));
        expect(tester.takeException(), isNull);
        for (final label in ['Pedir remoção', 'Perfil']) {
          expect(find.text(label), findsWidgets);
        }
        expect(find.text('Meus pedidos'), findsOneWidget);
        expect(find.byType(NavigationDestination), findsNWidgets(3));
        expect(
          tester.getSize(find.byType(PsPrimaryButton)).height,
          greaterThanOrEqualTo(48.0),
        );
      });

      testWidgets('pedir remoção: ação primária >= 48dp, sem overflow', (
        tester,
      ) async {
        await pumpAt390(tester, const AuthorityRequestRemovalScreen());
        expect(tester.takeException(), isNull);
        expect(find.byType(PsPrimaryButton), findsOneWidget);
        expect(
          tester.getSize(find.byType(PsPrimaryButton)).height,
          greaterThanOrEqualTo(48.0),
        );
      });

      testWidgets('meus pedidos: estado vazio, sem overflow', (tester) async {
        await pumpAt390(tester, const AuthorityMyRequestsScreen());
        expect(tester.takeException(), isNull);
        expect(find.textContaining('ainda não pediu remoção'), findsOneWidget);
      });

      testWidgets('perfil: nome + aviso + sair >= 48dp, sem overflow', (
        tester,
      ) async {
        await pumpAt390(
          tester,
          AuthorityProfileScreen(session: session, onLogout: () {}),
        );
        expect(tester.takeException(), isNull);
        expect(find.text('Zona Oeste'), findsOneWidget);
        expect(find.text('Aviso de localização'), findsOneWidget);
        expect(find.text('Sair'), findsOneWidget);
        expect(
          tester.getSize(find.byType(PsSecondaryButton)).height,
          greaterThanOrEqualTo(48.0),
        );
      });
    },
  );
}
