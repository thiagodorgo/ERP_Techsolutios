// G-02 — o dono do token: a conclusão atrasada do segundo fator de A nunca
// publica nem grava por cima de B, e o 401 de um pedido de B nunca se repete
// com o token de outra pessoa ou de outra organização, inclusive na sessão
// restrita (em que a chave viva é nula).
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/auth/personal_data_completion_client.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_http_client.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bsessao_renova_test.dart' show ArmazenamentoInstavel;

typedef _Pedido = ({String path, String? token});

class _Servidor implements HttpClientAdapter {
  _Servidor(this.responder);

  final FutureOr<ResponseBody> Function(RequestOptions o, String? token)
  responder;
  final pedidos = <_Pedido>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final header = options.headers['Authorization'] as String?;
    final token = header?.replaceFirst('Bearer ', '');
    pedidos.add((path: options.path, token: token));
    return responder(options, token);
  }

  @override
  void close({bool force = false}) {}
}

ResponseBody _json(int status, Object body) => ResponseBody.fromString(
  jsonEncode(body),
  status,
  headers: {
    Headers.contentTypeHeader: [Headers.jsonContentType],
  },
);

Map<String, Object?> _corpoSessao(String sub) => {
  'data': {
    'access_token': 'token-$sub',
    'refresh_token': 'renova-$sub',
    'expires_in': 900,
    'user': {'id': sub, 'email': '$sub@t1.test', 'tenant_id': 't1'},
    'roles': [
      {'key': 'field_technician'},
    ],
    'personalData': {
      'falta': ['cpf'],
      'prazoEm': null,
      'bloqueado': true,
    },
  },
};

AuthSession _restrita(String sub, {String tenant = 't1', String? token}) =>
    AuthSession(
      tokens: AuthTokens(
        accessToken: token ?? 'token-$sub',
        refreshToken: 'renova-$sub',
        expiresAt: DateTime.utc(2100),
      ),
      user: AuthUser(
        sub: sub,
        email: '$sub@$tenant.test',
        tenantId: tenant,
        tenantRole: 'field_technician',
        tenantRoles: const ['field_technician'],
        permissions: const [],
        scope: 'tenant',
      ),
      sessionNonce: 'n-$sub-$tenant',
      personalData: const PersonalDataStatus(
        missingFields: ['cpf'],
        deadline: null,
        blocked: true,
      ),
    );

/// Troca a sessão SEM mudar a época: isola a conferência do dono no reenvio de
/// qualquer outra defesa (a época, a chave viva).
class _NotifierTrocavel extends AuthNotifier {
  void trocarSemMudarEpoca(AuthSession s) =>
      state = AsyncData(AuthState.forSession(s));
}

final _cliente = Provider<Dio>(
  (ref) => sessionHttpClient(
    ref,
    const ApiConfig(baseUrl: 'http://t', accessToken: 'token-b'),
  ),
);

void main() {
  group('conclusão atrasada do segundo fator de A', () {
    late Completer<ResponseBody> confirmacaoDeA;
    late ArmazenamentoInstavel storage;
    late ProviderContainer app;
    late bool loginRecusado;

    AuthNotifier notifier() => app.read(authStateProvider.notifier);
    AuthState estado() => app.read(authStateProvider).requireValue;

    setUp(() async {
      confirmacaoDeA = Completer();
      storage = ArmazenamentoInstavel();
      loginRecusado = false;
      final dio = Dio(BaseOptions(baseUrl: 'http://t'));
      dio.httpClientAdapter = _Servidor((o, _) {
        if (o.path == '/api/v1/auth/mfa/verify') return confirmacaoDeA.future;
        final email = (o.data as Map)['email'] as String;
        if (email.startsWith('b')) {
          return loginRecusado
              ? _json(401, {'error': <String, Object?>{}})
              : _json(200, _corpoSessao('b'));
        }
        return _json(401, {
          'error': {
            'code': 'MFA_REQUIRED',
            'challenge_token': 'desafio-a',
            'challenge_expires_in': 300,
          },
        });
      });
      app = ProviderContainer(
        overrides: [
          authTokenStorageProvider.overrideWithValue(storage),
          authRepositoryProvider.overrideWithValue(
            DioAuthRepository(client: dio, storage: storage),
          ),
        ],
      );
      addTearDown(app.dispose);
      await app.read(authStateProvider.future);
      await notifier().login(email: 'a@t1.test', password: 'senha-a');
      expect(estado().status, AuthStatus.secondFactorRequired);
    });

    test('no prazo, publica e guarda A', () async {
      final confirmacao = notifier().verifySecondFactor('123456');
      confirmacaoDeA.complete(_json(200, _corpoSessao('a')));
      await confirmacao;

      expect(estado().session?.user.sub, 'a');
      expect((await storage.loadSession())?.user.sub, 'a');
    });

    test('depois da entrada de B: B fica na tela e no aparelho', () async {
      final confirmacao = notifier().verifySecondFactor('123456');
      await notifier().login(email: 'b@t1.test', password: 'senha-b');
      confirmacaoDeA.complete(_json(200, _corpoSessao('a')));
      await confirmacao;

      expect(estado().session?.user.sub, 'b');
      expect((await storage.loadSession())?.user.sub, 'b');
      expect(storage.gravados, isNot(contains('renova-a')));
    });

    test('recusada depois da entrada de B: não derruba B', () async {
      final confirmacao = notifier().verifySecondFactor('123456');
      await notifier().login(email: 'b@t1.test', password: 'senha-b');
      confirmacaoDeA.complete(
        _json(401, {
          'error': {'code': 'invalid_mfa_code'},
        }),
      );
      await confirmacao;

      expect(estado().session?.user.sub, 'b');
    });

    test('depois da desistência: ninguém entra', () async {
      final confirmacao = notifier().verifySecondFactor('123456');
      notifier().dismissSecondFactor();
      confirmacaoDeA.complete(_json(200, _corpoSessao('a')));
      await confirmacao;

      expect(estado().status, AuthStatus.unauthenticated);
      expect(await storage.loadSession(), isNull);
    });

    test('superada durante a gravação por um login recusado: A não fica '
        'guardada', () async {
      final portao = storage.portaoGravacao = Completer<void>();
      final confirmacao = notifier().verifySecondFactor('123456');
      confirmacaoDeA.complete(_json(200, _corpoSessao('a')));
      while (storage.gravacoes == 0) {
        await Future<void>.delayed(const Duration(milliseconds: 1));
      }
      loginRecusado = true;
      final loginDeB = notifier().login(email: 'b@t1.test', password: 'x');
      storage.portaoGravacao = null;
      portao.complete();
      await confirmacao;
      await loginDeB;

      expect(app.read(authStateProvider).hasError, isTrue);
      expect(await storage.loadSession(), isNull);
    });
  });

  group('401 de um pedido de B, na sessão restrita', () {
    late _Servidor servidor;
    late ProviderContainer app;

    /// Manda o PATCH de B; o servidor troca a sessão para [nova] enquanto
    /// responde 401 ao token de B. Devolve o status visto por quem pediu.
    Future<int?> pedirComTroca(AuthSession nova) async {
      final storage = InMemoryAuthTokenStorage();
      await storage.saveSession(_restrita('b'));
      servidor = _Servidor((o, token) {
        if (token != 'token-b') return _json(200, <String, Object?>{});
        (app.read(authStateProvider.notifier) as _NotifierTrocavel)
            .trocarSemMudarEpoca(nova);
        return _json(401, {'error': <String, Object?>{}});
      });
      app = ProviderContainer(
        overrides: [
          authStateProvider.overrideWith(_NotifierTrocavel.new),
          authTokenStorageProvider.overrideWithValue(storage),
          authRepositoryProvider.overrideWithValue(
            LocalDevAuthRepository(storage: storage),
          ),
        ],
      );
      addTearDown(app.dispose);
      final aberto = await app.read(authStateProvider.future);
      expect(aberto.isPersonalDataRestricted, isTrue);
      final dio = app.read(_cliente)..httpClientAdapter = servidor;
      try {
        final r = await dio.patch<Object?>(
          kPersonalDataCompletionPath,
          data: {'cpf': '52998224725'},
        );
        return r.statusCode;
      } on DioException catch (e) {
        return e.response?.statusCode;
      }
    }

    test('com a sessão trocada para A: não reenvia, devolve o 401', () async {
      expect(await pedirComTroca(_restrita('a')), 401);
      expect(servidor.pedidos.map((p) => p.token), ['token-b']);
    });

    test('com a sessão de B em outra organização: não reenvia', () async {
      final outra = _restrita('b', tenant: 't2', token: 'token-b-t2');
      expect(await pedirComTroca(outra), 401);
      expect(servidor.pedidos.map((p) => p.token), ['token-b']);
    });

    test('com o token de B já renovado: reenvia uma vez', () async {
      final renovada = _restrita('b', token: 'token-b2');
      expect(await pedirComTroca(renovada), 200);
      expect(servidor.pedidos.map((p) => p.token), ['token-b', 'token-b2']);
    });
  });
}
