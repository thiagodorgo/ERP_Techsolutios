// B-PADRAO-MOBILE fatia MB-1, teste T-02 — as cores destes pontos lêem o TEMA
// ATIVO (escuro e alto contraste), não o `PsCores.claro` fixo.
//
// Plano: `plano-B-PADRAO-MOBILE.md` §3 (CA-01/CA-02), T-02. Cada ponto tem um
// teste que percorre `AppThemeMode.dark` e `AppThemeMode.highContrast` e compara
// a cor renderizada com o token do `mode.cores` correspondente.
//
// Mutações que este arquivo pega: M-02 — trocar `context.psCores` por
// `PsCores.claro` em qualquer um dos 8 pontos (a cor renderizada deixa de
// acompanhar o tema e o teste falha nos dois modos).
//
// Os três arneses (Entrar, Comissões e Estoque) são clones com nomes próprios
// (`_Login*`, `_Com*`, `_abrirStock`) para não colidirem entre si neste arquivo.
// Os pontos de Check-in e Detalhe são montados direto, sem provedor.

import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
// Arnesse do Entrar.
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_event.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_providers.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_local_store.dart';
import 'package:erp_techsolutions_mobile/features/expenses/data/expense_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
// Arnesse de Comissões.
import 'package:erp_techsolutions_mobile/features/commissions/data/commission_patio_clients.dart';
import 'package:erp_techsolutions_mobile/features/commissions/data/commissions_by_patio.dart'
    as commission;
import 'package:erp_techsolutions_mobile/features/commissions/state/commissions_controller.dart';
import 'package:erp_techsolutions_mobile/features/commissions/ui/commissions_screen.dart';
import 'package:erp_techsolutions_mobile/features/commissions/ui/finance_section_switch.dart';
// Arnesse do Estoque.
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_local_store.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/prestador_repository.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/technician_stock_cache.dart';
import 'package:erp_techsolutions_mobile/features/prestador/data/technician_stock_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/prestador/domain/prestador_models.dart';
import 'package:erp_techsolutions_mobile/features/prestador/ui/estoque_tecnico_screen.dart';
// Folhas de Check-in e Detalhe.
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/checkin_chegada_view.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/detalhe_os_view.dart';
import 'package:erp_techsolutions_mobile/shared/theme/erp_mobile_theme.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

import '../support/location_gate_test_support.dart';

// ── O tema ativo ─────────────────────────────────────────────────────────────

ThemeData _tema(AppThemeMode mode) => switch (mode) {
  AppThemeMode.dark => ErpMobileTheme.dark(),
  AppThemeMode.highContrast => ErpMobileTheme.highContrast(),
  AppThemeMode.light => ErpMobileTheme.light(),
};

// ── Dados compartilhados das folhas ──────────────────────────────────────────

const _tenant = 'tenant-tema';

WorkOrder _wo({DateTime? scheduledAt}) => WorkOrder(
  localId: 'wo-tema',
  tenantId: _tenant,
  code: 'WO-1001',
  title: 'Guincho de veículo leve',
  customerName: 'Ana Lima',
  customerPhone: '(11) 99999-0000',
  serviceAddress: 'Av. Paulista, 1000',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 11, 20),
  scheduledAt: scheduledAt,
);

DetalheOsViewProps _detalheProps(WorkOrder wo, {DateTime? slaDueAt}) =>
    DetalheOsViewProps(
      wo: wo,
      now: DateTime(2026, 11, 21, 14),
      onBack: () {},
      onMap: () {},
      acao: DetalheOsAcao.verHistorico,
      historico: const [],
      localizacao: const SizedBox.shrink(),
      slaDueAt: slaDueAt,
    );

CheckinChegadaViewProps _checkinProps(WorkOrder wo) => CheckinChegadaViewProps(
  wo: wo,
  fase: CheckinFase.inicio,
  onBack: () {},
  stepper: const SizedBox.shrink(),
  onPrimary: () {},
);

/// Monta uma folha sozinha no tema `mode`, sem provedor.
Future<void> _montaFolha(
  WidgetTester tester,
  AppThemeMode mode,
  Widget folha,
) async {
  tester.view.physicalSize = const Size(390, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  await tester.pumpWidget(
    MaterialApp(
      theme: _tema(mode),
      home: Scaffold(body: folha),
    ),
  );
  await tester.pumpAndSettle();
}

/// O contêiner do ícone de uma `_LinhaIcone` (raio 10). É o único contêiner
/// com esse raio dentro do cartão do Detalhe.
Finder _bolhaDoIcone(Finder icon) => find.ancestor(
  of: icon,
  matching: find.byWidgetPredicate(
    (w) =>
        w is Container &&
        w.decoration is BoxDecoration &&
        (w.decoration! as BoxDecoration).borderRadius ==
            BorderRadius.circular(10),
  ),
);

Color _cor(WidgetTester tester, Finder finder) =>
    (tester.widget<Container>(finder).decoration! as BoxDecoration).color!;

// ── Arnesse do Entrar (clone) ────────────────────────────────────────────────

const _lEmail = 'ana.lima@guinchoexemplo.com.br';
const _lSenha = 'SenhaFicticia#1';
const _lPath = '/api/v1/auth/login';
const _lIdA = '0b6a3c1e-0000-4000-8000-00000000000a';
const _lIdB = '0b6a3c1e-0000-4000-8000-00000000000b';
const _lNomes = {_lIdA: 'Guincho Norte', _lIdB: 'Guincho Sul'};

Map<String, String> _loginOrg(String id) => {'id': id, 'name': _lNomes[id]!};

Map<String, Object?> _loginEscolha(List<Object?> tenants) => {
  'error': {
    'code': 'TENANT_SELECTION_REQUIRED',
    'message': 'Credential matches more than one organization. Choose one.',
    'tenants': tenants,
  },
};

Map<String, Object?> _loginEntrou(String tenantId) => {
  'data': {
    'authenticated': true,
    'accessToken': 'tok-$tenantId',
    'refreshToken': 'ref-$tenantId',
    'expiresIn': 900,
    'user': {'id': 'usr-$tenantId', 'email': _lEmail, 'tenant_id': tenantId},
    'tenant': {'id': tenantId, 'name': _lNomes[tenantId]},
    'must_change_password': false,
    'roles': const [
      {'id': 'r1', 'key': 'field_technician', 'name': 'Técnico'},
    ],
    'permissions': const ['work_orders:read'],
  },
};

class _LoginReply {
  const _LoginReply(this.status, this.body, {this.gate});
  final int status;
  final Map<String, Object?> body;
  final Completer<void>? gate;
}

class _LoginServer implements HttpClientAdapter {
  _LoginServer(this.replies);

  final List<_LoginReply> replies;
  final List<RequestOptions> requests = [];

  List<RequestOptions> get logins =>
      requests.where((r) => r.path == _lPath).toList();

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    final i = logins.length - 1;
    final reply = options.path == _lPath && i < replies.length
        ? replies[i]
        : const _LoginReply(500, {
            'error': {'code': 'SEM_RESPOSTA'},
          });
    await reply.gate?.future;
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

class _LoginCountingStorage extends InMemoryAuthTokenStorage {
  int saves = 0;

  @override
  Future<void> saveSession(AuthSession session) async {
    saves++;
    await super.saveSession(session);
  }
}

class _LoginNoTelemetry implements TelemetryCaptureService {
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

class _LoginBoot implements MobileBootstrapRepository {
  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    if (session == null) throw const ApiUnauthorizedError();
    final id = session.user.tenantId;
    return BootstrapSession(
      activeTenant: TenantContext(
        tenantId: id,
        displayName: _lNomes[id]!,
        userRole: 'field_technician',
      ),
      availableTenants: [
        TenantContext(
          tenantId: id,
          displayName: _lNomes[id]!,
          userRole: 'field_technician',
        ),
      ],
      enabledModules: const [],
      permissions: const PermissionSet({'work_orders:read'}),
      user: AuthenticatedUser(
        userId: session.user.sub,
        email: _lEmail,
        tenantRole: 'field_technician',
        tenantRoles: const ['field_technician'],
        scope: 'tenant',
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

Future<void> _abreLogin(
  WidgetTester tester,
  List<_LoginReply> replies, {
  required AppThemeMode mode,
}) async {
  tester.view.physicalSize = const Size(1170, 2436);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);

  final server = _LoginServer(replies);
  final dio = Dio(BaseOptions(baseUrl: 'https://teste.local'))
    ..transformer = SyncTransformer()
    ..httpClientAdapter = server;
  final storage = _LoginCountingStorage();
  final container = ProviderContainer(
    overrides: [
      ...locationGateOpenOverrides,
      authTokenStorageProvider.overrideWithValue(storage),
      authRepositoryProvider.overrideWithValue(
        DioAuthRepository(client: dio, storage: storage),
      ),
      telemetryCaptureServiceProvider.overrideWithValue(_LoginNoTelemetry()),
      mobileBootstrapRepositoryProvider.overrideWithValue(_LoginBoot()),
      remoteAuthModeProvider.overrideWithValue(true),
      workOrderRemoteApiProvider.overrideWithValue(null),
      workOrderLocalStoreProvider.overrideWithValue(
        InMemoryWorkOrderLocalStore(),
      ),
      expenseLocalStoreProvider.overrideWithValue(InMemoryExpenseLocalStore()),
      syncActionStoreProvider.overrideWithValue(InMemorySyncActionStore()),
    ],
  );
  addTearDown(container.dispose);
  final router = container.read(appRouterProvider);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp.router(theme: _tema(mode), routerConfig: router),
    ),
  );
  await tester.pump(const Duration(milliseconds: 2300));
  await tester.pumpAndSettle();
  expect(find.byType(LoginScreen), findsOneWidget);
}

Future<void> _entraLogin(WidgetTester tester) async {
  final campos = find.byType(TextField);
  await tester.enterText(campos.at(0), _lEmail);
  await tester.enterText(campos.at(1), _lSenha);
  await tester.tap(find.byKey(const Key('login-entrar')));
  await tester.pumpAndSettle();
}

Finder _linhaLogin(String id) => find.byKey(Key('login-escolha-$id'));

// ── Arnesse de Comissões (clone) ─────────────────────────────────────────────

final class _ComTokens {
  Future<String?> tokenForPatio(String patioId) async => 'tok-$patioId';
}

final class _ComClients implements CommissionPatioClients {
  _ComClients({required this.tokens, required this.server});

  final _ComTokens tokens;
  final _ComServer server;

  @override
  Future<Dio?> clientFor(String patioId) async {
    final token = await tokens.tokenForPatio(patioId);
    if (token == null || token.isEmpty) return null;
    final dio = Dio(
      BaseOptions(
        baseUrl: 'https://api.invalid',
        headers: {'Authorization': 'Bearer $token'},
      ),
    );
    dio.httpClientAdapter = server;
    return dio;
  }
}

typedef _ComMonth = ({String cents, int count});

final class _ComPatio {
  _ComPatio({required this.months});

  final Map<int, _ComMonth> months;
  final List<Map<String, Object?>> items = const <Map<String, Object?>>[];

  (int, String)? failure;
}

final class _ComServer implements HttpClientAdapter {
  _ComServer(this.patios);

  final Map<String, _ComPatio> patios;

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    final token = (options.headers['Authorization'] as String).substring(
      'Bearer tok-'.length,
    );
    final patio = patios[token]!;
    final failure = patio.failure;
    if (failure != null) {
      return _comJson(failure.$1, {
        'error': {'reason': failure.$2},
      });
    }
    if (options.path == commission.commissionCalculationsMinePath) {
      return _comJson(200, {
        'items': patio.items,
        'pagination': {'limit': 100, 'offset': 0, 'total': patio.items.length},
      });
    }
    final from = DateTime.parse(
      options.queryParameters['from'] as String,
    ).toLocal();
    final month = patio.months[from.month] ?? (cents: '0', count: 0);
    return _comJson(200, {
      'data': {
        'items': [
          if (month.count > 0)
            {
              'payeeId': 'payee-1',
              'totalCents': month.cents,
              'count': month.count,
            },
        ],
        'totalCents': month.cents,
      },
    });
  }

  @override
  void close({bool force = false}) {}
}

ResponseBody _comJson(int status, Map<String, Object?> body) =>
    ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: ['application/json; charset=utf-8'],
      },
    );

const _comX = commission.CommissionPatio(id: 'x', name: 'Pátio Central');
const _comY = commission.CommissionPatio(id: 'y', name: 'Pátio Norte');

final _comNow = DateTime(2026, 11, 21, 14, 32);

Future<void> _comPump(
  WidgetTester tester,
  _ComServer server, {
  required AppThemeMode mode,
}) async {
  tester.view.physicalSize = const Size(390, 2400);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.reset);
  final repository = commission.CommissionByPatioRepository(
    patioClients: _ComClients(tokens: _ComTokens(), server: server),
  );
  final container = ProviderContainer(
    overrides: [
      commissionPatiosProvider.overrideWithValue(const [
        CommissionPatioEntry(patio: _comX, isCurrent: true),
        CommissionPatioEntry(patio: _comY, isCurrent: false),
      ]),
      commissionRepositoryProvider.overrideWithValue(repository),
      commissionClockProvider.overrideWithValue(() => _comNow),
    ],
  );
  addTearDown(container.dispose);
  final router = GoRouter(
    initialLocation: commissionsRoutePath,
    routes: [
      GoRoute(
        path: '/expenses',
        builder: (context, state) => const Scaffold(body: Text('despesas')),
      ),
      GoRoute(
        path: commissionsRoutePath,
        builder: (context, state) => const CommissionsScreen(),
      ),
    ],
  );
  addTearDown(router.dispose);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: MaterialApp.router(theme: _tema(mode), routerConfig: router),
    ),
  );
  await tester.pumpAndSettle();
}

Finder _comInBlock(String patioId, Finder matching) => find.descendant(
  of: find.byKey(ValueKey('commission-block-$patioId')),
  matching: matching,
);

// ── Arnesse do Estoque (clone) ───────────────────────────────────────────────

const _stockTenant = 'tenant-tema';
const _stockWoId = 'wo-tema';

const _stockSession = BootstrapSession(
  activeTenant: TenantContext(
    tenantId: _stockTenant,
    displayName: 'Organização',
  ),
  enabledModules: [],
  permissions: PermissionSet({
    'inventory_items:read',
    'work_orders:read',
    'work_orders:status',
  }),
  user: AuthenticatedUser(
    userId: 'user-tema',
    email: 'tecnico@tema.demo',
    tenantRole: 'field_technician',
    tenantRoles: ['field_technician'],
    scope: 'tenant',
  ),
);

const _stockCustodia = TechnicianStockCustody(
  kind: 'professional',
  label: 'Ana Souza',
);

const _stockUm = TechnicianStockItem(
  sku: 'PEC-0001',
  name: 'Disjuntor',
  available: 1,
  unit: 'un',
);
const _stockUmEMeio = TechnicianStockItem(
  sku: 'PEC-0002',
  name: 'Cabo flexível',
  available: 1.5,
  unit: 'm',
);
const _stockDois = TechnicianStockItem(
  sku: 'PEC-0003',
  name: 'Contator',
  available: 2,
  unit: 'un',
);
const _stockMeio = TechnicianStockItem(
  sku: 'PEC-0004',
  name: 'Cola epóxi',
  available: 0.5,
  unit: 'un',
);

const _stockLista = [_stockUm, _stockUmEMeio, _stockDois, _stockMeio];

class _StockApi implements TechnicianStockRemoteApi {
  _StockApi(this._handler);

  final Future<TechnicianStockResponse> Function() _handler;

  @override
  Future<TechnicianStockResponse> fetchTechnicianStock() => _handler();
}

Future<void> _abrirStock(WidgetTester t, {required AppThemeMode mode}) async {
  t.view.physicalSize = const Size(800, 2400);
  t.view.devicePixelRatio = 1.0;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);

  final cache = InMemoryTechnicianStockCache();
  final repo = PrestadorRepository(
    session: _stockSession,
    syncQueue: PersistentSyncQueueRepository(InMemorySyncActionStore([])),
    actionFactory: SyncActionFactory(),
    localStore: InMemoryPrestadorLocalStore(),
    stockRemoteApi: _StockApi(
      () async => TechnicianStockResponse(
        items: _stockLista,
        custody: _stockCustodia,
        generatedAt: DateTime.utc(2026, 11, 14, 9),
      ),
    ),
    stockCache: cache,
    allowDemoStock: false,
  );
  await t.pumpWidget(
    ProviderScope(
      key: UniqueKey(),
      overrides: [
        bootstrapSessionProvider.overrideWith((_) async => _stockSession),
        prestadorRepositoryProvider.overrideWithValue(repo),
      ],
      child: MaterialApp.router(
        theme: _tema(mode),
        routerConfig: GoRouter(
          initialLocation: '/work-orders/$_stockWoId/technician-stock',
          routes: [
            GoRoute(
              path: '/work-orders/:id/technician-stock',
              builder: (_, s) =>
                  EstoqueTecnicoScreen(workOrderId: s.pathParameters['id']!),
            ),
          ],
        ),
      ),
    ),
  );
  await t.pumpAndSettle();
}

// ── Os 8 pontos ──────────────────────────────────────────────────────────────

void main() {
  testWidgets(
    'Entrar/escolha: usa a cor do tema ativo no escuro e no alto contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        final gate = Completer<void>();
        await _abreLogin(tester, [
          _LoginReply(409, _loginEscolha([_loginOrg(_lIdA), _loginOrg(_lIdB)])),
          _LoginReply(200, _loginEntrou(_lIdB), gate: gate),
        ], mode: mode);
        await _entraLogin(tester);
        await tester.tap(_linhaLogin(_lIdB));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 20));

        // A linha escolhida (Em "Entrando") tem o Material da pilha info.
        final material = find.ancestor(
          of: _linhaLogin(_lIdB),
          matching: find.byWidgetPredicate(
            (w) => w is Material && w.shape is RoundedRectangleBorder,
          ),
        );
        expect(material, findsOneWidget);
        expect(
          tester.widget<Material>(material).color,
          mode.cores.informacaoFundo,
        );

        gate.complete();
        await tester.pumpAndSettle();
      }
    },
  );

  testWidgets(
    'Comissões/cabeçalho do pátio: usa a cor do tema ativo no escuro e no alto '
    'contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        final server = _ComServer({
          'x': _ComPatio(months: {11: (cents: '1000', count: 1)}),
          'y': _ComPatio(months: {11: (cents: '550', count: 1)}),
        });
        await _comPump(tester, server, mode: mode);

        final icon = _comInBlock('x', find.byIcon(Icons.home_work_outlined));
        expect(icon, findsOneWidget);
        final bolha = find.ancestor(
          of: icon,
          matching: find.byWidgetPredicate(
            (w) =>
                w is Container &&
                w.decoration is BoxDecoration &&
                (w.decoration! as BoxDecoration).shape == BoxShape.circle,
          ),
        );
        expect(bolha, findsOneWidget);
        expect(
          (tester.widget<Container>(bolha).decoration! as BoxDecoration).color,
          mode.cores.informacaoFundo,
        );
      }
    },
  );

  testWidgets(
    'Estoque/ícone da linha: usa a cor do tema ativo no escuro e no alto '
    'contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        await _abrirStock(tester, mode: mode);

        final icons = find.byIcon(Icons.inventory_2_outlined);
        expect(icons, findsNWidgets(4));
        // A tela aprovada não fixa cor no ícone da linha: ele herda o ícone do
        // tema ativo (a mesma prova de que não há `PsCores.claro` fixo).
        final ctx = tester.element(icons.first);
        expect(IconTheme.of(ctx).color, mode.cores.texto);
      }
    },
  );

  testWidgets(
    'Check-in/contato: usa a cor do tema ativo no escuro e no alto contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        await _montaFolha(
          tester,
          mode,
          CheckinContatoCard(props: _checkinProps(_wo())),
        );

        final avatar = find.descendant(
          of: find.byKey(const Key('checkin-contato')),
          matching: find.byType(CircleAvatar),
        );
        expect(avatar, findsOneWidget);
        expect(
          tester.widget<CircleAvatar>(avatar).backgroundColor,
          mode.cores.informacaoFundo,
        );
      }
    },
  );

  testWidgets(
    'Detalhe/serviço: usa a cor do tema ativo no escuro e no alto contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        await _montaFolha(
          tester,
          mode,
          DetalheOsHero(props: _detalheProps(_wo())),
        );

        final box = find.byKey(const Key('detalhe-os-servico'));
        expect(box, findsOneWidget);
        expect(
          (tester.widget<Container>(box).decoration! as BoxDecoration).color,
          mode.cores.informacaoFundo,
        );
      }
    },
  );

  testWidgets(
    'Detalhe/Endereço: usa a cor do tema ativo no escuro e no alto contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        await _montaFolha(
          tester,
          mode,
          DetalheOsLocalCard(props: _detalheProps(_wo())),
        );

        final bolha = _bolhaDoIcone(find.byIcon(Icons.location_on_outlined));
        expect(bolha, findsOneWidget);
        expect(_cor(tester, bolha), mode.cores.informacaoFundo);
      }
    },
  );

  testWidgets(
    'Detalhe/Janela: usa a cor do tema ativo no escuro e no alto contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        await _montaFolha(
          tester,
          mode,
          DetalheOsLocalCard(
            props: _detalheProps(
              _wo(scheduledAt: DateTime.utc(2026, 11, 21, 8)),
              slaDueAt: DateTime.utc(2026, 11, 21, 16),
            ),
          ),
        );

        final bolha = _bolhaDoIcone(find.byIcon(Icons.schedule_outlined));
        expect(bolha, findsOneWidget);
        expect(_cor(tester, bolha), mode.cores.atencaoFundo);
      }
    },
  );

  testWidgets(
    'Detalhe/contato: usa a cor do tema ativo no escuro e no alto contraste',
    (tester) async {
      for (final mode in const [AppThemeMode.dark, AppThemeMode.highContrast]) {
        await _montaFolha(
          tester,
          mode,
          DetalheOsContatoCard(props: _detalheProps(_wo())),
        );

        final avatar = find.descendant(
          of: find.byKey(const Key('detalhe-os-contato')),
          matching: find.byType(CircleAvatar),
        );
        expect(avatar, findsOneWidget);
        expect(
          tester.widget<CircleAvatar>(avatar).backgroundColor,
          mode.cores.superficie2,
        );
      }
    },
  );
}
