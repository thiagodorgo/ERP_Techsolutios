import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/field_web/field_web_session.dart';
import 'package:flutter_test/flutter_test.dart';

class Transport implements HttpClientAdapter {
  final requests = <RequestOptions>[];
  int refreshStatus = 200;
  int bootstrapStatus = 200;
  bool expired = false;
  String tenant = 'org-test';
  bool yard = true;
  bool tow = false;
  int loginStatus = 200;
  int switchStatus = 200;
  bool mfa = false;
  bool restricted = false;

  Map<String, dynamic> loginBody([String? org]) => {
    'data': {
      'accessToken': 'access-${org ?? tenant}',
      'refreshToken': 'refresh-test',
      'expiresIn': 3600,
      'user': {
        'id': 'user-test',
        'email': 'test@example.invalid',
        'tenant_id': org ?? tenant,
      },
      'roles': [
        {'key': 'yard_operator'},
      ],
    },
  };

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? stream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    var status = 200;
    Map<String, dynamic> body = {};
    switch (options.path) {
      case '/api/v1/auth/login':
        status = mfa ? 401 : loginStatus;
        body = mfa
            ? {
                'error': {
                  'code': 'MFA_REQUIRED',
                  'challenge_token': 'challenge-test',
                  'challenge_expires_in': 300,
                },
              }
            : loginBody();
        if (restricted) body['data']['must_change_password'] = true;
      case '/api/v1/auth/mfa/verify':
        body = loginBody();
      case '/api/v1/auth/refresh':
        status = refreshStatus;
        body = {
          'data': {
            'accessToken': 'renewed-test',
            'refreshToken': 'renewed-refresh',
            'expiresIn': 3600,
          },
        };
      case '/api/v1/auth/active-tenant':
        status = switchStatus;
        if (status != 200) break;
        tenant = (options.data as Map)['tenantId'] as String;
        body = loginBody(tenant);
        body['data']['tenant'] = {'id': tenant};
        body['data']['roles'] = ['yard_operator'];
      case '/api/v1/mobile/bootstrap':
        status = bootstrapStatus;
        body = {
          'data': {
            'tenant': {'id': tenant},
            'user': {'id': 'user-test'},
            'permissions': ['impound:read'],
            'available_tenants': [
              {'tenantId': 'org-test', 'displayName': 'Organização teste'},
              {'tenantId': 'org-next', 'displayName': 'Outra organização'},
            ],
            'access': {
              if (tow) ...{
                'channel': {
                  'tow_app': {'allowed': true, 'reason': null},
                },
                'tow': {
                  'driver': {'id': 'test-driver'},
                },
                'screens': ['mobile.workOrders'],
              },
              'yard': {
                'enabled': yard,
                'yards': [
                  {'id': 'yard-test', 'name': 'Pátio teste'},
                ],
              },
            },
          },
        };
      case '/protected':
        if (expired &&
            options.headers['Authorization'] != 'Bearer renewed-test') {
          status = 401;
        }
    }
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: ['application/json'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Future<FieldWebSession> enter(
  Transport transport, {
  bool Function()? online,
}) async {
  final session = FieldWebSession(
    config: const ApiConfig(baseUrl: 'https://api.example.invalid'),
    adapter: transport,
    isOnline: online ?? () => true,
  );
  addTearDown(session.dispose);
  await session.login(email: 'test@example.invalid', password: 'test-only');
  return session;
}

void main() {
  test('T-06 mesmo login remoto, bootstrap e sessão só na aba', () async {
    final transport = Transport();
    final session = await enter(transport);
    expect(session.authenticated, isTrue);
    expect(session.access?.home, '/patio');
    expect(transport.requests.first.path, '/api/v1/auth/login');
    expect(transport.requests.first.data, {
      'email': 'test@example.invalid',
      'password': 'test-only',
    });
    expect(
      transport.requests[1].headers['Authorization'],
      'Bearer access-org-test',
    );
    final other = FieldWebSession(config: session.config, isOnline: () => true);
    addTearDown(other.dispose);
    expect(other.authenticated, isFalse);
    expect(other.access, isNull);
  });
  test('T-07 401 renova pela mesma porta e repete com token vivo', () async {
    final transport = Transport()..expired = true;
    final session = await enter(transport);
    final response = await session.createClient().get('/protected');
    expect(response.statusCode, 200);
    expect(
      transport.requests.where((r) => r.path == '/api/v1/auth/refresh'),
      hasLength(1),
    );
    expect(session.session?.tokens.accessToken, 'renewed-test');
  });
  test('T-08 refresh revogado limpa dados e retorna ao login', () async {
    final transport = Transport()
      ..expired = true
      ..refreshStatus = 401;
    final session = await enter(transport);
    await expectLater(
      session.createClient().get('/protected'),
      throwsA(isA<DioException>()),
    );
    expect(session.authenticated, isFalse);
    expect(session.access, isNull);
    expect(session.notice, fieldWebExpired);
  });
  test(
    'T-09 sair limpa imediatamente e pede revogação; cliente antigo não envia',
    () async {
      final transport = Transport();
      final session = await enter(transport);
      final client = session.createClient();
      final leaving = session.logout();
      expect(session.authenticated, isFalse);
      expect(session.access, isNull);
      await leaving;
      expect(transport.requests.last.path, '/api/v1/auth/logout');
      final count = transport.requests.length;
      await expectLater(client.get('/protected'), throwsA(isA<DioException>()));
      expect(transport.requests.length, count);
    },
  );
  test(
    'T-10 offline não envia nem mantém acesso após bootstrap recusado',
    () async {
      var online = true;
      final transport = Transport();
      final session = await enter(transport, online: () => online);
      online = false;
      final count = transport.requests.length;
      await expectLater(
        session.createClient().post('/protected'),
        throwsA(isA<DioException>()),
      );
      expect(transport.requests.length, count);
      online = true;
      transport.bootstrapStatus = 403;
      await expectLater(session.reloadAccess(), throwsA(anything));
      expect(session.access, isNull);
    },
  );
  test(
    'T-11 troca só para organização oferecida e descarta cliente anterior',
    () async {
      final transport = Transport();
      final session = await enter(transport);
      final oldClient = session.createClient();
      await expectLater(
        session.switchOrganization('unknown'),
        throwsA(anything),
      );
      expect(
        transport.requests.where((r) => r.path == '/api/v1/auth/active-tenant'),
        isEmpty,
      );
      await session.switchOrganization('org-next');
      expect(session.session?.user.tenantId, 'org-next');
      expect(session.access?.home, '/patio');
      final count = transport.requests.length;
      await expectLater(
        oldClient.get('/protected'),
        throwsA(isA<DioException>()),
      );
      expect(transport.requests.length, count);
    },
  );
  test(
    'T-12 conta autenticada sem operação não entra pelo nome do perfil',
    () async {
      final session = await enter(Transport()..yard = false);
      expect(session.authenticated, isTrue);
      expect(session.access?.home, '/sem-acesso');
    },
  );
  test('T-16 segundo fator não abre bootstrap antes da confirmação', () async {
    final transport = Transport()..mfa = true;
    final session = FieldWebSession(
      config: const ApiConfig(baseUrl: 'https://api.example.invalid'),
      adapter: transport,
      isOnline: () => true,
    );
    addTearDown(session.dispose);
    await expectLater(
      session.login(email: 'test@example.invalid', password: 'test-only'),
      throwsA(anything),
    );
    expect(session.authenticated, isFalse);
    expect(session.challenge, isNotNull);
    expect(transport.requests, hasLength(1));
    await session.verifySecondFactor('123456');
    expect(session.authenticated, isTrue);
    expect(session.challenge, isNull);
    expect(session.access?.home, '/patio');
  });
  test('T-17 senha recusada e senha provisória não abrem operação', () async {
    for (final transport in [
      Transport()..loginStatus = 401,
      Transport()..restricted = true,
    ]) {
      final session = FieldWebSession(
        config: const ApiConfig(baseUrl: 'https://api.example.invalid'),
        adapter: transport,
        isOnline: () => true,
      );
      addTearDown(session.dispose);
      await expectLater(
        session.login(email: 'test@example.invalid', password: 'test-only'),
        throwsA(anything),
      );
      expect(session.authenticated, isFalse);
      expect(session.access, isNull);
      expect(
        transport.requests.where((r) => r.path == '/api/v1/mobile/bootstrap'),
        isEmpty,
      );
    }
  });
  test('T-18 sem conexão ou configuração válida o login não envia', () async {
    for (final online in [true, false]) {
      final transport = Transport();
      final session = FieldWebSession(
        config: const ApiConfig(),
        adapter: transport,
        isOnline: () => online,
        configurationError: online ? 'not-configured' : null,
      );
      addTearDown(session.dispose);
      await expectLater(
        session.login(email: 'test@example.invalid', password: 'test-only'),
        throwsA(anything),
      );
      expect(transport.requests, isEmpty);
      expect(session.authenticated, isFalse);
    }
  });
  test('T-19 troca recusada preserva sessão e acesso anterior', () async {
    final transport = Transport()..switchStatus = 403;
    final session = await enter(transport);
    await expectLater(
      session.switchOrganization('org-next'),
      throwsA(anything),
    );
    expect(session.session?.user.tenantId, 'org-test');
    expect(session.access?.home, '/patio');
    expect(session.busy, isFalse);
  });
  test('T-25 cliente autenticado só envia para a origem da API', () async {
    final transport = Transport();
    final session = await enter(transport);
    final sent = transport.requests.length;
    await expectLater(
      session.createClient().get('https://outside.example.invalid/resource'),
      throwsA(isA<DioException>()),
    );
    expect(transport.requests.length, sent);
  });
}
