import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:erp_techsolutions_mobile/core/auth/mobile_principal.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/core/permissions/mobile_gates.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_codec.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_repository.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_session_storage.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_pow.dart';
import 'package:erp_techsolutions_mobile/features/authority/domain/authority_session.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_home_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_layout.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_my_requests_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_profile_screen.dart';
import 'package:erp_techsolutions_mobile/features/authority/ui/authority_request_removal_screen.dart';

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
        final dio = createAuthorityHttpClient();
        expect(dio.options.baseUrl, kDefaultApiBaseUrl);
        expect(dio.options.headers.containsKey('Authorization'), isFalse);
      });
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
          MaterialApp(theme: AuthorityTheme.pessoal(), home: widget),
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
        for (final label in ['Pedir remoção', 'Meus pedidos', 'Perfil']) {
          expect(find.text(label), findsOneWidget);
        }
        final tiles = find.byType(AuthorityEntryTile);
        expect(tiles, findsNWidgets(3));
        for (var i = 0; i < 3; i++) {
          expect(
            tester.getSize(tiles.at(i)).height,
            greaterThanOrEqualTo(48.0),
          );
        }
      });

      testWidgets('pedir remoção: ação primária >= 48dp, sem overflow', (
        tester,
      ) async {
        await pumpAt390(tester, const AuthorityRequestRemovalScreen());
        expect(tester.takeException(), isNull);
        expect(find.byType(FilledButton), findsOneWidget);
        expect(
          tester.getSize(find.byType(FilledButton)).height,
          greaterThanOrEqualTo(48.0),
        );
      });

      testWidgets('meus pedidos: estado vazio, sem overflow', (tester) async {
        await pumpAt390(tester, const AuthorityMyRequestsScreen());
        expect(tester.takeException(), isNull);
        expect(find.textContaining('ainda não tem pedidos'), findsOneWidget);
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
        expect(find.byType(OutlinedButton), findsOneWidget);
        expect(
          tester.getSize(find.byType(OutlinedButton)).height,
          greaterThanOrEqualTo(48.0),
        );
      });
    },
  );
}
