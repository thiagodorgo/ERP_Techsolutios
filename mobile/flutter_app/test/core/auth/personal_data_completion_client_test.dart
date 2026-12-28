import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/auth/personal_data_completion_client.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bsessao_renova_test.dart' show TransporteDaRenovacao, sessaoGuardada;

const _path = '/api/v1/users/me/personal-data';
const _fullProgress = {
  'falta': <String>[],
  'prazoEm': null,
  'bloqueado': false,
};

void main() {
  late InMemoryAuthTokenStorage storage;
  late Dio dio;
  late _ResponseAdapter response;
  late TransporteDaRenovacao transport;
  late PersonalDataCompletionClient client;

  setUp(() async {
    storage = InMemoryAuthTokenStorage();
    final session = sessaoGuardada(acesso: 'token-atual');
    await storage.saveSession(session);
    dio = createAuthenticatedHttpClient(
      const ApiConfig(baseUrl: 'https://teste.local'),
      renew: (_, _) async => const SessionDead(),
      expire: (_) async {},
      currentAccessToken: () => session.tokens.accessToken,
      currentEpoch: () => 0,
    );
    response = _ResponseAdapter();
    transport = TransporteDaRenovacao(response);
    dio.httpClientAdapter = transport;
    client = PersonalDataCompletionClient(dio);
  });

  tearDown(() => dio.close(force: true));

  test(
    'envio parcial conserva a sessão e devolve apenas o que falta',
    () async {
      final previous = await storage.loadSession();
      response.body = {
        'data': {
          'completed': false,
          'personalData': {
            'falta': ['cpf', 'email'],
            'prazoEm': '2027-01-02T12:00:00.000Z',
            'bloqueado': true,
          },
        },
      };

      final saved = await client.save(phone: '11900000000');

      expect(saved, isA<PersonalDataPartial>());
      expect(saved.progress.missingFields, ['cpf', 'email']);
      expect(saved.progress.deadline, DateTime.utc(2027, 1, 2, 12));
      expect(saved.progress.blocked, isTrue);
      final request = response.requests.single;
      expect(request.method, 'PATCH');
      expect(request.path, _path);
      expect(request.headers['Authorization'], 'Bearer token-atual');
      expect(request.data, {'phone': '11900000000'});
      expect(await storage.loadSession(), same(previous));
    },
  );

  test(
    'resposta completa devolve a sessão plena intacta ao coordenador',
    () async {
      final previous = await storage.loadSession();
      response.body = {
        'data': {
          'completed': true,
          'personalData': _fullProgress,
          'session': {
            'accessToken': 'novo-token-pleno',
            'access_token': 'novo-token-pleno',
            'expiresIn': 900,
            'roles': ['field_technician', 'yard_operator'],
            'permissions': ['work_orders:read', 'vehicles:read'],
            'must_change_password': false,
          },
        },
      };

      final saved = await client.save(
        cpf: '529.982.247-25',
        phone: '11900000000',
        name: 'Nome de Teste',
        email: 'teste@example.test',
      );

      expect(saved, isA<PersonalDataCompleted>());
      final session = (saved as PersonalDataCompleted).session;
      expect(session.accessToken, 'novo-token-pleno');
      expect(session.expiresIn, 900);
      expect(session.roles, ['field_technician', 'yard_operator']);
      expect(session.permissions, ['work_orders:read', 'vehicles:read']);
      expect(session.mustChangePassword, isFalse);
      expect(saved.progress.missingFields, isEmpty);
      expect(saved.progress.deadline, isNull);
      expect(saved.progress.blocked, isFalse);
      expect(response.requests.single.data, {
        'cpf': '529.982.247-25',
        'phone': '11900000000',
        'name': 'Nome de Teste',
        'email': 'teste@example.test',
      });
      expect(await storage.loadSession(), same(previous));
    },
  );

  for (final (status, code, failure) in [
    (409, 'cpf_already_used', PersonalDataFailure.cpfAlreadyUsed),
    (422, 'cpf_invalido', PersonalDataFailure.invalidCpf),
    (422, 'invalid_personal_data', PersonalDataFailure.invalidData),
    (422, 'email_confirmation_mismatch', PersonalDataFailure.emailMismatch),
    (409, 'personal_data_not_pending', PersonalDataFailure.notPending),
  ]) {
    test('recusa $code preserva a sessão', () async {
      final previous = await storage.loadSession();
      response.status = status;
      response.body = {
        'error': {'code': code, 'reason': code},
      };

      await expectLater(
        client.save(cpf: '529.982.247-25'),
        throwsA(
          isA<PersonalDataValidationError>().having(
            (error) => error.failure,
            'failure',
            failure,
          ),
        ),
      );
      expect(response.requests, hasLength(1));
      expect(await storage.loadSession(), same(previous));
    });
  }

  test('resposta completa sem sessão é falha de contrato', () async {
    final previous = await storage.loadSession();
    response.body = {
      'data': {'completed': true, 'personalData': _fullProgress},
    };

    await expectLater(
      client.save(name: 'Nome de Teste'),
      throwsFormatException,
    );
    expect(await storage.loadSession(), same(previous));
  });

  test('transporte sem conexão mantém o erro de rede da API', () async {
    transport.modo = 'recusa';

    await expectLater(
      client.save(name: 'Nome de Teste'),
      throwsA(isA<ApiNetworkError>()),
    );
    expect(transport.envios, ['recusa $_path']);
  });

  test('sessão expirada mantém a recusa de autenticação da API', () async {
    response.status = 401;
    response.body = {
      'error': {'code': 'UNAUTHORIZED', 'reason': 'authentication_required'},
    };

    await expectLater(
      client.save(name: 'Nome de Teste'),
      throwsA(isA<ApiSessionExpiredError>()),
    );
    expect(response.requests, hasLength(1));
  });
}

class _ResponseAdapter implements HttpClientAdapter {
  int status = 200;
  Map<String, Object?> body = {};
  final requests = <RequestOptions>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}
