// B-FECHA-M11-05R (F3) — "esqueci a senha" no app de campo: o botão do Entrar
// abre uma folha com SÓ o e-mail, envia UMA requisição anônima e mostra o mesmo
// recado exista ou não a conta (o servidor responde sempre 202 e declara se a
// entrega está ligada). Sem conexão, avisa e NÃO enfileira. O pedido nunca vai
// para a fila offline.
//
// Todo HTTP passa por um adaptador falso por caminho (sem rede real). E-mail e
// senhas fictícios, só deste arquivo. Vermelho-controle: sem o bloco o botão
// abria só o AlertDialog "Solicite ao administrador…". Mutação M-07: o corpo do
// POST vira `{'email': ''}` no repositório.
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/theme/ps_cores.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../support/location_gate_test_support.dart';

import '../support/contraste_test_support.dart';

// ── Dados fictícios ──────────────────────────────────────────────────────────

const _email = 'marina.costa@techsolutions.example';
const _recoveryPath = '/api/v1/auth/password-recovery/request';

Map<String, dynamic> _resposta({required bool deliveryEnabled}) => {
  'data': {
    'accepted': true,
    'delivery_enabled': deliveryEnabled,
    'message':
        'If the account is eligible, recovery instructions will be sent.',
  },
};

// ── Adaptador HTTP falso (sem rede real) ─────────────────────────────────────

class _RouteAdapter implements HttpClientAdapter {
  _RouteAdapter(this.replies);

  final Map<String, _Reply> replies;
  final List<RequestOptions> requests = [];
  bool networkDown = false;

  int count(String path) => requests.where((r) => r.path == path).length;
  String? bodyOf(String path) => requests.where((r) => r.path == path).isEmpty
      ? null
      : jsonEncode(requests.firstWhere((r) => r.path == path).data);

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    if (networkDown) {
      throw DioException(
        requestOptions: options,
        type: DioExceptionType.connectionError,
      );
    }
    final reply = replies[options.path] ?? const _Reply(404, {});
    return ResponseBody.fromString(
      reply.raw ?? jsonEncode(reply.body),
      reply.status,
      headers: {
        Headers.contentTypeHeader: [reply.contentType],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

class _Reply {
  const _Reply(this.status, this.body)
    : raw = null,
      contentType = 'application/json; charset=utf-8';
  const _Reply.raw(this.status, String this.raw, this.contentType)
    : body = const {};
  final int status;
  final Map<String, dynamic> body;
  final String? raw;
  final String contentType;
}

Dio _dio(_RouteAdapter adapter) {
  final dio = Dio(BaseOptions(baseUrl: 'https://teste.local'));
  dio.transformer = SyncTransformer();
  dio.httpClientAdapter = adapter;
  return dio;
}

// ── Dublês de fila e telemetria ───────────────────────────────────────────────

class _RecordingSyncQueue implements SyncQueueRepository {
  final List<SyncAction> enqueued = [];

  @override
  Future<void> enqueue(SyncAction action) async => enqueued.add(action);

  @override
  Future<List<SyncAction>> pendingForTenant(String tenantId) async => [];

  @override
  Future<List<SyncAction>> actionsForTenant(String tenantId) async => [];

  @override
  Future<void> update(SyncAction action) async {}
}

class _SpyTelemetry implements TelemetryCaptureService {
  @override
  Future<TelemetryEvent?> recordAppConnect({required String tenantId}) async =>
      null;

  @override
  Future<TelemetryEvent?> recordAppDisconnect({
    required String tenantId,
  }) async => null;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Harness {
  _Harness({
    required this.adapter,
    required this.repo,
    required this.queue,
    required this.container,
  });

  final _RouteAdapter adapter;
  final DioAuthRepository repo;
  final _RecordingSyncQueue queue;
  final ProviderContainer container;

  GoRouter get router => container.read(appRouterProvider);
}

_Harness _harness(Map<String, _Reply> replies) {
  final adapter = _RouteAdapter(replies);
  final repo = DioAuthRepository(
    client: _dio(adapter),
    storage: InMemoryAuthTokenStorage(),
  );
  final queue = _RecordingSyncQueue();
  final container = ProviderContainer(
    overrides: [
      ...locationGateOpenOverrides,
      authRepositoryProvider.overrideWithValue(repo),
      syncQueueRepositoryProvider.overrideWithValue(queue),
      telemetryCaptureServiceProvider.overrideWithValue(_SpyTelemetry()),
    ],
  );
  return _Harness(
    adapter: adapter,
    repo: repo,
    queue: queue,
    container: container,
  );
}

Future<_Harness> _pumpApp(
  WidgetTester tester,
  Map<String, _Reply> replies, {
  ThemeData? theme,
}) async {
  tester.view.physicalSize = const Size(1170, 2436);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final h = _harness(replies);
  addTearDown(h.container.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: h.container,
      child: MaterialApp.router(
        theme: theme ?? ErpMobileTheme.light(),
        routerConfig: h.router,
      ),
    ),
  );
  await tester.pump(const Duration(milliseconds: 2300));
  await tester.pumpAndSettle();
  expect(find.byType(LoginScreen), findsOneWidget);
  return h;
}

Future<void> _abrirFolha(WidgetTester tester) async {
  await tester.tap(find.widgetWithText(TextButton, 'Esqueci minha senha'));
  await tester.pumpAndSettle();
}

void main() {
  test(
    'repositório: UMA requisição só com o e-mail e o estado da entrega do servidor',
    () async {
      final h = _harness({
        _recoveryPath: _Reply(200, _resposta(deliveryEnabled: true)),
      });
      addTearDown(h.container.dispose);

      final ligado = await h.repo.requestPasswordRecovery(email: _email);

      expect(ligado, isTrue, reason: 'delivery_enabled=true → entrega ligada');
      expect(h.adapter.count(_recoveryPath), 1, reason: 'UMA requisição');
      expect(
        h.adapter.bodyOf(_recoveryPath),
        '{"email":"$_email"}',
        reason: 'o corpo leva SÓ o e-mail, sem organização',
      );
      expect(h.queue.enqueued, isEmpty, reason: 'nada entra na fila offline');
    },
  );

  test(
    'repositório: entrega desligada devolve false; erro de rede vira ApiNetworkError',
    () async {
      final desligado = _harness({
        _recoveryPath: _Reply(200, _resposta(deliveryEnabled: false)),
      });
      addTearDown(desligado.container.dispose);
      expect(
        await desligado.repo.requestPasswordRecovery(email: _email),
        isFalse,
      );

      final semRede = _harness({
        _recoveryPath: _Reply(200, _resposta(deliveryEnabled: true)),
      });
      addTearDown(semRede.container.dispose);
      semRede.adapter.networkDown = true;
      await expectLater(
        semRede.repo.requestPasswordRecovery(email: _email),
        throwsA(isA<ApiNetworkError>()),
      );
      expect(semRede.queue.enqueued, isEmpty);
    },
  );

  const json = 'application/json; charset=utf-8';
  const html = 'text/html; charset=utf-8';
  for (final (nome, corpo, tipo) in [
    ('corpo vazio', '', json),
    ('corpo vazio sem JSON', '', html),
    ('HTML de um intermediário', '<html><body>ok</body></html>', html),
    ('HTML rotulado como JSON', '<html><body>ok</body></html>', json),
  ]) {
    test('repositório: 200 com $nome é falha, nunca "enviado"', () async {
      final h = _harness({_recoveryPath: _Reply.raw(200, corpo, tipo)});
      addTearDown(h.container.dispose);
      await expectLater(
        h.repo.requestPasswordRecovery(email: _email),
        throwsA(isA<ApiError>()),
      );
      expect(h.adapter.count(_recoveryPath), 1, reason: 'UMA requisição');
    });
  }

  test(
    'repositório: 200 com objeto sem o estado da entrega não promete envio',
    () async {
      for (final corpo in ['{}', '{"data":null}', '{"data":{}}']) {
        final h = _harness({_recoveryPath: _Reply.raw(200, corpo, json)});
        addTearDown(h.container.dispose);
        expect(
          await h.repo.requestPasswordRecovery(email: _email),
          isFalse,
          reason: corpo,
        );
      }
    },
  );

  testWidgets('tela: 200 com HTML mostra a falha, sem o aviso de envio', (
    tester,
  ) async {
    final h = await _pumpApp(tester, {
      _recoveryPath: const _Reply.raw(200, '<html></html>', html),
    });
    await _abrirFolha(tester);
    await tester.enterText(find.byKey(const Key('recuperar-email')), _email);
    await tester.tap(find.byKey(const Key('recuperar-enviar')));
    await tester.pumpAndSettle();
    expect(h.adapter.count(_recoveryPath), 1);
    expect(find.text(kRecoveryRequestErrorMessage), findsOneWidget);
    expect(find.text(kRecoverySentMessage), findsNothing);
  });

  testWidgets(
    'tela: a folha envia o e-mail e mostra o recado uniforme; sem rede, avisa e não enfileira',
    (tester) async {
      final h = await _pumpApp(tester, {
        _recoveryPath: _Reply(200, _resposta(deliveryEnabled: true)),
      });

      await _abrirFolha(tester);
      expect(find.byKey(const Key('recuperar-email')), findsOneWidget);
      await tester.enterText(find.byKey(const Key('recuperar-email')), _email);
      await tester.tap(find.byKey(const Key('recuperar-enviar')));
      await tester.pumpAndSettle();

      expect(h.adapter.count(_recoveryPath), 1, reason: 'UMA requisição');
      expect(
        find.text(kRecoverySentMessage),
        findsOneWidget,
        reason: 'o recado uniforme (entrega ligada) aparece',
      );
      expect(
        find.text('Confira a sua caixa de entrada'),
        findsOneWidget,
        reason:
            'depois de enviar com a entrega ligada, o subtítulo aponta '
            'para a caixa de entrada (o campo some)',
      );
      expect(h.queue.enqueued, isEmpty, reason: 'nada entra na fila offline');

      // Sem conexão: a folha avisa e não tenta de novo.
      h.container.read(networkStatusProvider.notifier).setOffline();
      await tester.pumpAndSettle();
      await tester.tap(find.byKey(const Key('recuperar-fechar')));
      await tester.pumpAndSettle();
      await _abrirFolha(tester);
      await tester.enterText(find.byKey(const Key('recuperar-email')), _email);
      await tester.tap(find.byKey(const Key('recuperar-enviar')));
      await tester.pumpAndSettle();

      expect(
        find.text(kRecoveryOfflineMessage),
        findsOneWidget,
        reason: 'sem conexão, avisa',
      );
      expect(
        h.adapter.count(_recoveryPath),
        1,
        reason: 'não fez nova requisição',
      );
      expect(h.queue.enqueued, isEmpty, reason: 'e nada entra na fila offline');
    },
  );

  testWidgets(
    'tela: entrega desligada diz a verdade, sem mandar esperar um e-mail',
    (tester) async {
      final h = await _pumpApp(tester, {
        _recoveryPath: _Reply(200, _resposta(deliveryEnabled: false)),
      });

      await _abrirFolha(tester);
      await tester.enterText(find.byKey(const Key('recuperar-email')), _email);
      await tester.tap(find.byKey(const Key('recuperar-enviar')));
      await tester.pumpAndSettle();

      expect(h.adapter.count(_recoveryPath), 1);
      expect(
        find.text(kRecoveryDeliveryOffMessage),
        findsOneWidget,
        reason: 'a tela diz a verdade quando o envio está desligado',
      );
      expect(
        find.text('Peça ao administrador a redefinição do seu acesso'),
        findsOneWidget,
        reason: 'com a entrega desligada, o subtítulo não promete um link',
      );
      expect(
        find.byIcon(Icons.warning_amber_rounded),
        findsOneWidget,
        reason: 'o recado da entrega desligada usa o tom de atenção, com ícone',
      );
      final aviso = tester.widget<Container>(
        find.byKey(const Key('recuperar-aviso')),
      );
      expect(
        (aviso.decoration! as BoxDecoration).color,
        PsCores.claro.atencaoFundo,
        reason: 'o recado da entrega desligada NÃO é o verde de sucesso',
      );
    },
  );

  for (final ligada in [true, false]) {
    testWidgets(
      'tela: o recado com a entrega ${ligada ? 'ligada' : 'desligada'} se lê nos '
      'três temas',
      (tester) async {
        for (final tema in [
          ErpMobileTheme.light(),
          ErpMobileTheme.dark(),
          ErpMobileTheme.highContrast(),
        ]) {
          await tester.pumpWidget(const SizedBox.shrink());
          await _pumpApp(tester, {
            _recoveryPath: _Reply(200, _resposta(deliveryEnabled: ligada)),
          }, theme: tema);
          await _abrirFolha(tester);
          await tester.enterText(
            find.byKey(const Key('recuperar-email')),
            _email,
          );
          await tester.tap(find.byKey(const Key('recuperar-enviar')));
          await tester.pumpAndSettle();
          expect(
            ilegiveis(tester, find.byKey(const Key('recuperar-aviso'))),
            isEmpty,
          );
        }
      },
    );
  }

  // ── A8 do ensaio ───────────────────────────────────────────────────────────

  testWidgets('A8: o campo aceita usuário e a recuperação não o recebe', (
    tester,
  ) async {
    final h = await _pumpApp(tester, {
      _recoveryPath: _Reply(200, _resposta(deliveryEnabled: true)),
    });
    expect(find.text('E-mail ou usuário'), findsOneWidget);
    expect(find.byTooltip('Mostrar senha'), findsOneWidget);
    await tester.enterText(find.byType(TextField).at(0), 'agente.exemplo');
    await _abrirFolha(tester);
    final campo = find.byKey(const Key('recuperar-email'));
    expect(tester.widget<TextField>(campo).controller!.text, isEmpty);

    await tester.enterText(campo, 'agente.exemplo');
    await tester.tap(find.byKey(const Key('recuperar-enviar')));
    await tester.pumpAndSettle();
    expect(h.adapter.count(_recoveryPath), 0);
    expect(
      find.text(
        'Digite um e-mail. Autoridade: peça um novo link a quem fez o seu '
        'cadastro.',
      ),
      findsOneWidget,
    );
  });

  testWidgets('A8: e-mail já digitado continua indo para a recuperação', (
    tester,
  ) async {
    await _pumpApp(tester, {});
    await tester.enterText(find.byType(TextField).at(0), _email);
    await _abrirFolha(tester);
    expect(
      tester
          .widget<TextField>(find.byKey(const Key('recuperar-email')))
          .controller!
          .text,
      _email,
    );
  });
}
