// B-CADASTROS-COMPLETOS (F11) — a jornada dos dados pessoais no app, em
// memória, contra transporte sintético (sem navegador e sem banco local).
//
// Cobre: T-22 (lembrete em todo login pendente, fecha e trabalha), T-23
// (rotas após o prazo, atualização parcial, liberação, erro de rede, volta ao
// app), T-24 (item de fila mantido no bloqueio e na liberação) e T-27
// (administrador único segue a mesma regra: vê só a tela de completar,
// completa e volta a administrar — Q-2=B).
//
// Vermelho-controle: M-23 (retirar a restrição no roteador) derruba "T-23 ·
// rotas após o prazo"; M-28 (barrar a própria tela de complementação do
// último administrador) derruba "T-27 · administrador único".
import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/network/auth_interceptor.dart';
import 'package:erp_techsolutions_mobile/core/network/http_client.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_http_client.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/personal_data_screen.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../support/location_gate_test_support.dart';
import '../support/mobile_access_test_support.dart';

const _loginPath = '/api/v1/auth/login';
const _patchPath = '/api/v1/users/me/personal-data';
const _refreshPath = '/api/v1/auth/refresh';

const _email = 'pessoa.exemplo@teste.local';
const _outraEmail = 'outra.pessoa@teste.local';

const _cpf = '12345678909';
const _fone = '41999990000';

class _Reply {
  const _Reply(this.status, this.body);
  final int status;
  final Map<String, Object?> body;
}

class _FnAdapter implements HttpClientAdapter {
  _FnAdapter(this.handle);

  final FutureOr<_Reply> Function(RequestOptions options) handle;
  final requests = <RequestOptions>[];

  int count(String path) => requests.where((r) => r.path == path).length;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    // Cópia do que saiu: a renovação repete o MESMO pedido com outro token.
    requests.add(options.copyWith(headers: Map.of(options.headers)));
    final reply = options.path == '/api/v1/auth/logout'
        ? const _Reply(200, {})
        : await handle(options);
    return ResponseBody.fromString(
      jsonEncode(reply.body),
      reply.status,
      headers: {
        Headers.contentTypeHeader: ['application/json; charset=utf-8'],
      },
    );
  }

  @override
  void close({bool force = false}) {}
}

Map<String, Object?> _loginJson({
  required String accessToken,
  String email = _email,
  String userId = 'usr-001',
  Map<String, Object?>? personalData,
  List<String> roles = const ['field_technician'],
  List<String> permissions = const ['work_orders:read'],
}) => {
  'data': {
    'authenticated': true,
    'accessToken': accessToken,
    'refreshToken': 'ref-$accessToken',
    'expiresIn': 900,
    'user': {
      'id': userId,
      'email': email,
      'tenant_id': 'ten-001',
      'permissions': permissions,
    },
    'roles': [
      for (final r in roles) {'id': 'r-$r', 'key': r, 'name': r},
    ],
    'must_change_password': false,
    'personalData': ?personalData,
  },
};

Map<String, Object?> _progressoJson({
  required List<String> falta,
  required bool bloqueado,
  DateTime? prazo,
}) => {
  'falta': falta,
  'prazoEm':
      (prazo ??
              DateTime.now().toUtc().add(Duration(hours: bloqueado ? -1 : 40)))
          .toIso8601String(),
  'bloqueado': bloqueado,
};

Map<String, Object?> _sessaoEmitidaJson({
  String accessToken = 'acc-novo',
  List<String> roles = const ['field_technician'],
  List<String> permissions = const ['work_orders:read'],
}) => {
  'accessToken': accessToken,
  'expiresIn': 900,
  'roles': roles,
  'permissions': permissions,
  'must_change_password': false,
};

Map<String, Object?> _patchJson({
  required bool completed,
  required Map<String, Object?> personalData,
  Map<String, Object?>? sessao,
}) => {
  'data': {
    'completed': completed,
    'personalData': personalData,
    'session': ?sessao,
  },
};

/// Bootstrap sem rede, da organização da sessão (molde do bapporg_troca_telas).
class _Boot implements MobileBootstrapRepository {
  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    if (session == null) throw const ApiUnauthorizedError();
    final u = session.user;
    final ctx = TenantContext(
      tenantId: u.tenantId,
      displayName: 'Pátio Exemplo',
      userRole: u.tenantRole,
    );
    return BootstrapSession(
      mobileAppAllowed: true,
      screenAccess: towMobileScreenAccess,
      activeTenant: ctx,
      availableTenants: [ctx],
      enabledModules: const [],
      permissions: PermissionSet(u.permissions.toSet()),
      user: AuthenticatedUser(
        userId: u.sub,
        email: u.email,
        name: 'Pessoa Exemplo',
        tenantRole: u.tenantRole,
        tenantRoles: u.tenantRoles,
        scope: u.scope,
      ),
    ).withOwnerKey(sessionKeyOf(session));
  }

  @override
  Future<BootstrapSession?> restoreCached() async => null;

  @override
  Future<void> cache(BootstrapSession session) async {}

  @override
  Future<void> clearCache() async {}
}

class _Harness {
  _Harness({
    required this.container,
    required this.adapter,
    required this.store,
    required this.patchBodies,
  });

  final ProviderContainer container;
  final _FnAdapter adapter;
  final InMemorySyncActionStore store;

  /// O corpo de cada PATCH, lido ANTES do transformador (Map cru do cliente).
  final List<Object?> patchBodies;

  GoRouter get router => container.read(appRouterProvider);
  String get path => router.routerDelegate.currentConfiguration.uri.path;
  AuthState get auth => container.read(authStateProvider).requireValue;

  Future<List<SyncAction>> fila() => store.load();
}

SyncAction _pendente(String id) => SyncAction(
  clientActionId: id,
  tenantId: 'ten-001',
  userId: 'usr-001',
  type: ExpenseSyncActionTypes.reportCreate,
  payload: {'local_id': id, 'title': 'Despesa'},
  status: SyncStatus.pending,
  retryCount: 0,
  createdAt: DateTime.utc(2026, 12, 27),
);

Future<_Harness> _pumpApp(
  WidgetTester tester, {
  required FutureOr<_Reply> Function(RequestOptions options) handle,
  List<SyncAction> fila = const [],
}) async {
  tester.view.physicalSize = const Size(1170, 2436);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  FlutterSecureStorage.setMockInitialValues({});

  final adapter = _FnAdapter(handle);
  final patchBodies = <Object?>[];
  final authDio = Dio(BaseOptions(baseUrl: 'https://teste.local'))
    ..httpClientAdapter = adapter;
  final storage = InMemoryAuthTokenStorage();
  final repo = DioAuthRepository(client: authDio, storage: storage);
  final store = InMemorySyncActionStore(fila);
  final container = ProviderContainer(
    overrides: [
      ...locationGateOpenOverrides,
      authTokenStorageProvider.overrideWithValue(storage),
      authRepositoryProvider.overrideWithValue(repo),
      // O mesmo cliente do produto (porta de sessão), só com a rede trocada.
      personalDataTransportProvider.overrideWith(
        (ref) => (config) {
          final dio = sessionHttpClient(ref, config)
            ..httpClientAdapter = adapter;
          dio.interceptors.add(
            InterceptorsWrapper(
              onRequest: (options, handler) {
                patchBodies.add(options.data);
                handler.next(options);
              },
            ),
          );
          return dio;
        },
      ),
      mobileBootstrapRepositoryProvider.overrideWithValue(_Boot()),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(const []),
      ),
      checklistLocalStoreProvider.overrideWithValue(
        InMemoryChecklistLocalStore(),
      ),
      currentSyncUserIdProvider.overrideWithValue('usr-001'),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(store),
    ],
  );
  addTearDown(container.dispose);
  container.listen(appEntryKnownProvider, (_, _) {});

  final h = _Harness(
    container: container,
    adapter: adapter,
    store: store,
    patchBodies: patchBodies,
  );
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp.router(
        theme: ErpMobileTheme.light(),
        routerConfig: h.router,
      ),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 2400)); // o splash se move só
  await tester.pump();
  expect(h.path, '/login');
  return h;
}

Future<void> _applyAuthAction(
  WidgetTester tester,
  Future<void> Function() action,
) async {
  var finished = false;
  final pending = action().whenComplete(() => finished = true);
  await tester.pumpAndSettle();
  expect(finished, isTrue, reason: 'o transporte sintético deve responder');
  await pending;
}

Future<void> _entrar(
  WidgetTester tester,
  _Harness h, {
  String email = _email,
}) async {
  await _applyAuthAction(tester, () async {
    await h.container.read(authStateProvider.future);
    await h.container
        .read(authStateProvider.notifier)
        .login(email: email, password: 'senha-123');
  });
}

Future<void> _sair(WidgetTester tester, _Harness h) => _applyAuthAction(
  tester,
  () => h.container.read(authStateProvider.notifier).logout(),
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  testWidgets(
    'T-22 · lembrete abre em todo login pendente, mostra o que falta e quanto '
    'resta, fecha e trabalha e permite salvar no próprio lembrete',
    (tester) async {
      var seq = 0;
      final h = await _pumpApp(
        tester,
        handle: (options) {
          if (options.path == _patchPath) {
            return _Reply(
              200,
              _patchJson(
                completed: false,
                personalData: _progressoJson(
                  falta: const ['phone'],
                  bloqueado: false,
                ),
              ),
            );
          }
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-${++seq}',
                personalData: _progressoJson(
                  falta: const ['cpf', 'phone'],
                  bloqueado: false,
                ),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/');
      expect(find.byType(PersonalDataReminderDialog), findsOneWidget);
      expect(find.byKey(PersonalDataScreen.fieldKey('cpf')), findsOneWidget);
      expect(find.byKey(PersonalDataScreen.fieldKey('phone')), findsOneWidget);
      // quanto resta das 48 h (prazo em ~40 h)
      expect(
        find.descendant(
          of: find.byType(PersonalDataReminderDialog),
          matching: find.textContaining('horas para completar seus dados'),
        ),
        findsOneWidget,
      );

      // Fechar e trabalhar: o lembrete some e o app segue.
      await tester.tap(find.byKey(PersonalDataScreen.laterButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(PersonalDataReminderDialog), findsNothing);
      expect(h.path, '/');
      expect(find.byType(HomeScreen), findsOneWidget);

      // Navegar no mesmo login não reabre o lembrete.
      h.router.go('/sync');
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(h.path, '/sync');
      expect(find.byType(PersonalDataReminderDialog), findsNothing);
      h.router.go('/');
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(find.byType(PersonalDataReminderDialog), findsNothing);

      // NOVO login pendente: o lembrete abre de novo (todo login).
      await _sair(tester, h);
      await _entrar(tester, h);
      expect(h.path, '/');
      expect(find.byType(PersonalDataReminderDialog), findsOneWidget);

      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('cpf')),
        _cpf,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
      expect(h.path, '/');
      expect(find.byType(PersonalDataReminderDialog), findsOneWidget);
      expect(find.byKey(PersonalDataScreen.fieldKey('cpf')), findsNothing);
      expect(find.byKey(PersonalDataScreen.fieldKey('phone')), findsOneWidget);
      expect(h.patchBodies.single, {'cpf': _cpf});
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'T-23 · rotas após o prazo: sessão restrita só abre a tela de completar, '
    'sem encerrar a sessão e sem descartar a fila (M-23)',
    (tester) async {
      final item = _pendente('offline-1');
      final h = await _pumpApp(
        tester,
        fila: [item],
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-1',
                personalData: _progressoJson(
                  falta: const ['cpf', 'phone'],
                  bloqueado: true,
                ),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/personal-data');
      expect(find.byType(PersonalDataScreen), findsOneWidget);
      expect(h.auth.status, AuthStatus.personalDataRestricted);
      // bloqueado não ganha lembrete: ganha a tela
      expect(find.byType(PersonalDataReminderDialog), findsNothing);

      // Qualquer rota volta para a tela de completar.
      for (final rota in ['/work-orders', '/profile', '/', '/sync']) {
        h.router.go(rota);
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 400));
        expect(h.path, '/personal-data', reason: 'rota $rota deve voltar');
      }

      // A sessão não foi encerrada e a fila offline continua intacta.
      expect(h.auth.session, isNotNull);
      expect(await h.fila(), [item]);
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'T-23/T-24 · completar tudo libera na mesma resposta, volta ao app, some '
    'no novo login e mantém o item de fila',
    (tester) async {
      final item = _pendente('offline-1');
      var bloqueado = true;
      final h = await _pumpApp(
        tester,
        fila: [item],
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: bloqueado ? 'acc-1' : 'acc-2',
                personalData: bloqueado
                    ? _progressoJson(
                        falta: const ['cpf', 'phone'],
                        bloqueado: true,
                      )
                    : null,
              ),
            );
          }
          if (options.path == _patchPath) {
            bloqueado = false;
            return _Reply(
              200,
              _patchJson(
                completed: true,
                personalData: _progressoJson(falta: const [], bloqueado: false),
                sessao: _sessaoEmitidaJson(accessToken: 'acc-novo'),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/personal-data');
      final before = h.auth.session!;
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('cpf')),
        _cpf,
      );
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('phone')),
        _fone,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      // O PATCH levou só os campos faltantes preenchidos.
      expect(h.adapter.count(_patchPath), 1);
      final patch = h.adapter.requests.singleWhere((r) => r.path == _patchPath);
      expect(patch.headers['Authorization'], 'Bearer acc-1');
      expect(Map<String, Object?>.from(h.patchBodies.single! as Map), {
        'cpf': _cpf,
        'phone': _fone,
      });

      // Liberação na MESMA resposta: sessão emitida aplicada, sem novo login.
      expect(h.auth.status, AuthStatus.authenticated);
      expect(h.auth.session!.tokens.accessToken, 'acc-novo');
      expect(h.auth.session!.sessionNonce, before.sessionNonce);
      expect(h.auth.session!.user.sub, before.user.sub);
      expect(h.auth.session!.user.tenantId, before.user.tenantId);
      expect(h.auth.session!.tokens.refreshToken, before.tokens.refreshToken);
      expect(h.path, '/'); // volta ao app
      expect(find.byType(PersonalDataReminderDialog), findsNothing);

      // A fila offline sobreviveu ao bloqueio e à liberação.
      expect(await h.fila(), [item]);

      // Pop-up não volta no novo login depois de completar.
      await _sair(tester, h);
      await _entrar(tester, h);
      expect(h.path, '/');
      expect(h.auth.status, AuthStatus.authenticated);
      expect(find.byType(PersonalDataReminderDialog), findsNothing);
      expect(await h.fila(), [item]);
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'T-23 · atualização parcial: sai só o campo preenchido, a tela segue com '
    'o que falta e completar o resto libera',
    (tester) async {
      var patches = 0;
      final h = await _pumpApp(
        tester,
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-1',
                personalData: _progressoJson(
                  falta: const ['cpf', 'phone'],
                  bloqueado: true,
                ),
              ),
            );
          }
          if (options.path == _patchPath) {
            patches++;
            if (patches == 1) {
              return _Reply(
                200,
                _patchJson(
                  completed: false,
                  personalData: _progressoJson(
                    falta: const ['phone'],
                    bloqueado: true,
                  ),
                ),
              );
            }
            return _Reply(
              200,
              _patchJson(
                completed: true,
                personalData: _progressoJson(falta: const [], bloqueado: false),
                sessao: _sessaoEmitidaJson(),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/personal-data');

      // Salva SÓ o CPF: o corpo do PATCH não leva `phone`.
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('cpf')),
        _cpf,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      expect(Map<String, Object?>.from(h.patchBodies.first! as Map), {
        'cpf': _cpf,
      });
      expect(h.auth.status, AuthStatus.personalDataRestricted);
      expect(h.path, '/personal-data');
      expect(find.byKey(PersonalDataScreen.fieldKey('cpf')), findsNothing);
      expect(find.byKey(PersonalDataScreen.fieldKey('phone')), findsOneWidget);
      expect(find.byKey(PersonalDataScreen.noticeKey), findsOneWidget);

      // Completa o que falta: só o campo restante sai, e libera.
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('phone')),
        _fone,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(Map<String, Object?>.from(h.patchBodies.last! as Map), {
        'phone': _fone,
      });
      expect(h.auth.status, AuthStatus.authenticated);
      expect(h.path, '/');
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'T-23 · erro de rede no salvamento: a tela fica, sessão e fila intactas, '
    'tentar de novo funciona',
    (tester) async {
      final item = _pendente('offline-1');
      var falhar = true;
      final h = await _pumpApp(
        tester,
        fila: [item],
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-1',
                personalData: _progressoJson(
                  falta: const ['cpf'],
                  bloqueado: true,
                ),
              ),
            );
          }
          if (options.path == _patchPath) {
            if (falhar) {
              throw DioException.connectionError(
                requestOptions: options,
                reason: 'Rede indisponível no transporte sintético',
              );
            }
            return _Reply(
              200,
              _patchJson(
                completed: true,
                personalData: _progressoJson(falta: const [], bloqueado: false),
                sessao: _sessaoEmitidaJson(),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('cpf')),
        _cpf,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      expect(find.byKey(PersonalDataScreen.bannerKey), findsOneWidget);
      expect(find.textContaining('Não foi possível conectar'), findsOneWidget);
      expect(h.auth.status, AuthStatus.personalDataRestricted);
      expect(h.path, '/personal-data');
      expect(await h.fila(), [item]);

      // Tentar de novo, com a rede de volta, libera.
      falhar = false;
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));
      expect(h.auth.status, AuthStatus.authenticated);
      expect(h.path, '/');
      expect(await h.fila(), [item]);
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'T-23 · promessa antiga após troca de conta não altera o novo contexto',
    (tester) async {
      final gate = Completer<_Reply>();
      final patchStarted = Completer<RequestOptions>();
      var conta = 'a';
      final h = await _pumpApp(
        tester,
        handle: (options) {
          if (options.path == _loginPath) {
            if (conta == 'a') {
              return _Reply(
                200,
                _loginJson(
                  accessToken: 'acc-A',
                  personalData: _progressoJson(
                    falta: const ['cpf'],
                    bloqueado: true,
                  ),
                ),
              );
            }
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-B',
                email: _outraEmail,
                userId: 'usr-002',
              ),
            );
          }
          if (options.path == _patchPath) {
            patchStarted.complete(options);
            return gate.future;
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/personal-data');
      final pending = h.container
          .read(authStateProvider.notifier)
          .savePersonalData(cpf: _cpf);
      await tester.pumpAndSettle();
      expect(patchStarted.isCompleted, isTrue);
      final patch = await patchStarted.future;
      expect(patch.headers['Authorization'], 'Bearer acc-A');

      // Troca de conta com o salvamento ainda em voo.
      conta = 'b';
      await _sair(tester, h);
      await _entrar(tester, h, email: _outraEmail);
      expect(h.auth.session!.tokens.accessToken, 'acc-B');
      expect(h.path, '/');

      // A promessa antiga resolve: o novo contexto não muda.
      gate.complete(
        _Reply(
          200,
          _patchJson(
            completed: true,
            personalData: _progressoJson(falta: const [], bloqueado: false),
            sessao: _sessaoEmitidaJson(accessToken: 'acc-A2'),
          ),
        ),
      );
      await tester.pumpAndSettle();
      expect(await pending, PersonalDataSaveStatus.superseded);
      expect(h.auth.session!.tokens.accessToken, 'acc-B');
      expect(h.auth.status, AuthStatus.authenticated);
      expect(h.path, '/');
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'T-27 · administrador único vencido vê só a tela de completar, completa e '
    'volta a administrar (M-28)',
    (tester) async {
      var bloqueado = true;
      final h = await _pumpApp(
        tester,
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-1',
                roles: const ['admin'],
                permissions: const ['users.manage', 'work_orders:read'],
                personalData: bloqueado
                    ? _progressoJson(falta: const ['cpf'], bloqueado: true)
                    : null,
              ),
            );
          }
          if (options.path == _patchPath) {
            bloqueado = false;
            return _Reply(
              200,
              _patchJson(
                completed: true,
                personalData: _progressoJson(falta: const [], bloqueado: false),
                sessao: _sessaoEmitidaJson(
                  roles: const ['admin'],
                  permissions: const ['users.manage', 'work_orders:read'],
                ),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      // Mesma regra, sem exceção: o administrador único vencido cai na tela de
      // completar — e a tela NÃO está barrada para ele.
      expect(h.path, '/personal-data');
      expect(find.byType(PersonalDataScreen), findsOneWidget);

      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('cpf')),
        _cpf,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      // Completou: liberado na mesma resposta, volta a administrar.
      expect(h.auth.status, AuthStatus.authenticated);
      expect(h.auth.session!.user.permissions, contains('users.manage'));
      expect(h.path, '/');
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  // ── CONSERTO J1-1: o token vencido no salvamento dos dados pessoais ──────
  // O PATCH de complementação segue o mesmo caminho de renovação das outras
  // chamadas autenticadas (AuthRefreshInterceptor / renewAfterUnauthorized):
  // 401 → renova UMA vez na porta do app inteiro → repete com o token novo;
  // renovação recusada → volta ao login; nunca duas renovações em paralelo.

  test('J1-1 · o PATCH dos dados pessoais usa a porta com renovação', () {
    final container = ProviderContainer(
      overrides: [
        authTokenStorageProvider.overrideWithValue(InMemoryAuthTokenStorage()),
      ],
    );
    addTearDown(container.dispose);
    final dio = container.read(personalDataTransportProvider)(
      const ApiConfig(accessToken: 'acc-1'),
    );
    expect(dio.interceptors.whereType<AuthRefreshInterceptor>(), hasLength(1));
  });

  test('sessão restrita: só o PATCH dos dados pessoais sai', () async {
    final adapter = _FnAdapter((_) => const _Reply(200, {}));
    final dio = createAuthenticatedHttpClient(
      const ApiConfig(baseUrl: 'https://teste.local', accessToken: 'acc-1'),
      renew: (_, _) async => const SessionDead(),
      expire: (_) async {},
      currentAccessToken: () => null,
      currentEpoch: () => 0,
      personalDataRestricted: () => true,
    )..httpClientAdapter = adapter;
    addTearDown(dio.close);

    await dio.patch<Object?>(_patchPath, data: {'cpf': _cpf});
    expect(adapter.requests.single.headers['Authorization'], 'Bearer acc-1');

    for (final (method, path) in [
      ('GET', _patchPath),
      ('POST', _patchPath),
      ('PATCH', '$_patchPath/outra'),
      ('PATCH', '/api/v1/work-orders/os-1'),
      ('GET', '/api/v1/work-orders'),
    ]) {
      await expectLater(
        dio.request<Object?>(path, options: Options(method: method)),
        throwsA(
          isA<DioException>().having(
            (e) => e.error,
            'error',
            isA<ApiPersonalDataRestrictedError>(),
          ),
        ),
        reason: '$method $path',
      );
    }
    expect(adapter.requests, hasLength(1));
  });

  testWidgets(
    'J1-1 · token vencido renovável: o salvamento renova uma vez, repete com '
    'o token novo e segue para o app',
    (tester) async {
      final item = _pendente('offline-1');
      final h = await _pumpApp(
        tester,
        fila: [item],
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-1',
                personalData: _progressoJson(
                  falta: const ['cpf', 'phone'],
                  bloqueado: true,
                ),
              ),
            );
          }
          if (options.path == _refreshPath) {
            return const _Reply(200, {
              'data': {
                'accessToken': 'acc-2',
                'refreshToken': 'ref-acc-2',
                'expiresIn': 900,
              },
            });
          }
          if (options.path == _patchPath) {
            if (options.headers['Authorization'] != 'Bearer acc-2') {
              return const _Reply(401, {}); // token de acesso vencido
            }
            return _Reply(
              200,
              _patchJson(
                completed: true,
                personalData: _progressoJson(falta: const [], bloqueado: false),
                sessao: _sessaoEmitidaJson(accessToken: 'acc-novo'),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/personal-data');
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('cpf')),
        _cpf,
      );
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('phone')),
        _fone,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pumpAndSettle();

      // Renovou UMA vez e repetiu o PATCH com o token novo.
      expect(h.adapter.count(_refreshPath), 1);
      expect(h.adapter.count(_patchPath), 2);
      final patches = h.adapter.requests.where((r) => r.path == _patchPath);
      expect(patches.first.headers['Authorization'], 'Bearer acc-1');
      expect(patches.last.headers['Authorization'], 'Bearer acc-2');
      // A repetição leva o mesmo corpo: só os campos faltantes preenchidos.
      expect(h.patchBodies.map((b) => Map<String, Object?>.from(b! as Map)), [
        {'cpf': _cpf, 'phone': _fone},
        {'cpf': _cpf, 'phone': _fone},
      ]);

      // Completou e seguiu: a sessão emitida aplicada sobre a renovada.
      expect(h.auth.status, AuthStatus.authenticated);
      expect(h.auth.session!.tokens.accessToken, 'acc-novo');
      expect(h.auth.session!.tokens.refreshToken, 'ref-acc-2');
      expect(h.path, '/');
      expect(find.byType(PersonalDataReminderDialog), findsNothing);
      expect(await h.fila(), [item]);
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'J1-1 · renovação recusada: não repete o token vencido e volta ao login '
    'com a fila intacta',
    (tester) async {
      final item = _pendente('offline-1');
      final h = await _pumpApp(
        tester,
        fila: [item],
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-1',
                personalData: _progressoJson(
                  falta: const ['cpf'],
                  bloqueado: true,
                ),
              ),
            );
          }
          if (options.path == _refreshPath) {
            return const _Reply(401, {}); // o servidor recusa a renovação
          }
          if (options.path == _patchPath) {
            return const _Reply(401, {}); // token de acesso vencido
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/personal-data');
      await tester.enterText(
        find.byKey(PersonalDataScreen.fieldKey('cpf')),
        _cpf,
      );
      await tester.tap(find.byKey(PersonalDataScreen.saveButtonKey));
      await tester.pumpAndSettle();

      // Uma renovação só, e nenhum segundo PATCH com o token morto.
      expect(h.adapter.count(_refreshPath), 1);
      expect(h.adapter.count(_patchPath), 1);
      // Renovação recusada: sai para o login, sem descartar a fila.
      expect(h.auth.status, AuthStatus.expired);
      expect(h.path, '/login');
      expect(await h.fila(), [item]);
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );

  testWidgets(
    'J1-1 · nunca duas renovações em paralelo: dois salvamentos com 401 '
    'compartilham a mesma renovação',
    (tester) async {
      final h = await _pumpApp(
        tester,
        handle: (options) {
          if (options.path == _loginPath) {
            return _Reply(
              200,
              _loginJson(
                accessToken: 'acc-1',
                personalData: _progressoJson(
                  falta: const ['cpf', 'phone'],
                  bloqueado: true,
                ),
              ),
            );
          }
          if (options.path == _refreshPath) {
            return const _Reply(200, {
              'data': {
                'accessToken': 'acc-2',
                'refreshToken': 'ref-acc-2',
                'expiresIn': 900,
              },
            });
          }
          if (options.path == _patchPath) {
            if (options.headers['Authorization'] != 'Bearer acc-2') {
              return const _Reply(401, {});
            }
            return _Reply(
              200,
              _patchJson(
                completed: false,
                personalData: _progressoJson(
                  falta: const ['phone'],
                  bloqueado: true,
                ),
              ),
            );
          }
          return const _Reply(404, {});
        },
      );

      await _entrar(tester, h);
      expect(h.path, '/personal-data');
      final notifier = h.container.read(authStateProvider.notifier);
      List<PersonalDataSaveStatus>? results;
      final both = Future.wait([
        notifier.savePersonalData(cpf: _cpf),
        notifier.savePersonalData(phone: _fone),
      ]).then((r) => results = r);
      await tester.pumpAndSettle();
      await both;

      // Uma renovação só para os dois 401; os dois PATCHes repetidos.
      expect(h.adapter.count(_refreshPath), 1);
      expect(h.adapter.count(_patchPath), 4);
      expect(results, [
        PersonalDataSaveStatus.partial,
        PersonalDataSaveStatus.partial,
      ]);
      expect(h.auth.session!.tokens.accessToken, 'acc-2');
      expect(h.auth.status, AuthStatus.personalDataRestricted);
    },
    timeout: const Timeout(Duration(seconds: 35)),
  );
}
