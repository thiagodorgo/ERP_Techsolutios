// FP-10 (B-APP-TELA-AVISOS) — a tela de notificações do app de campo.
//
// T-10-1 toca no sino do Início e chega à tela pelo roteador de PRODUÇÃO
// (`ErpMobileApp`, no arnês do portão). Mutação M-10-1: sem a rota
// `/notifications` na tabela de produção, T-10-1 cai.
import 'dart:async';
import 'dart:io';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_notices_cache.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/network/connectivity_repository.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/notifications/data/notices_repository.dart';
import 'package:erp_techsolutions_mobile/features/notifications/domain/app_notice.dart';
import 'package:erp_techsolutions_mobile/features/notifications/state/notices_controller.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

import '../../support/location_gate_test_support.dart';

final _agora = DateTime(2026, 12, 28, 14, 12);
const _scope = NoticesScope(tenantId: gateTenant, userId: gateUser);
const _podeTudo = {
  'work_orders:read',
  'field_location:send',
  'notifications:read',
  'notifications:update',
};

Map<String, Object?> _item(
  String id,
  String title, {
  String type = 'work_order.unable_to_start',
  String severity = 'info',
  String status = 'unread',
  Duration ago = const Duration(minutes: 5),
  String? workOrderId,
}) => {
  'id': id,
  'tenantId': gateTenant,
  'type': type,
  'title': title,
  'message': 'Texto do aviso $id.',
  'severity': severity,
  'status': status,
  'createdAt': _agora.subtract(ago).toUtc().toIso8601String(),
  'metadata': {'workOrderId': ?workOrderId},
};

List<AppNotice> _avisos() => decodeNotices({
  'data': [
    _item('a1', 'OS com impedimento', workOrderId: 'srv-1'),
    _item(
      'a2',
      'Estoque baixo',
      type: 'inventory.low_stock',
      severity: 'critical',
      ago: const Duration(hours: 1),
    ),
    _item(
      'a3',
      'Senha alterada',
      type: 'account.password_changed',
      status: 'read',
      ago: const Duration(days: 1),
    ),
  ],
});

class _Api implements NoticesApi {
  List<AppNotice> notices = _avisos();
  Object? failure;
  Object? markFailure;
  Completer<void>? hold;
  int fetches = 0;
  final List<String> marked = [];

  @override
  Future<List<AppNotice>> fetch() async {
    fetches++;
    await hold?.future;
    final error = failure;
    if (error != null) throw error;
    return notices;
  }

  @override
  Future<void> markRead(String noticeId) async {
    final error = markFailure;
    if (error != null) throw error;
    marked.add(noticeId);
  }

  @override
  Future<void> markAllRead() => markRead('*');
}

class _Cache implements NoticesCache {
  final Map<NoticesScope, SavedNotices> saved = {};

  @override
  Future<SavedNotices?> load(NoticesScope scope) async => saved[scope];

  @override
  Future<void> save(NoticesScope scope, SavedNotices value) async =>
      saved[scope] = value;

  @override
  Future<void> clear(NoticesScope scope) async => saved.remove(scope);
}

class _Network extends NetworkStatusNotifier {
  _Network(this.inicial);
  final NetworkStatus inicial;

  @override
  NetworkStatus build() => inicial;
}

/// O Início lê a sessão por aqui; o arnês do portão não a troca.
class _Bootstrap extends BootstrapNotifier {
  _Bootstrap(this.session);
  final Future<BootstrapSession> session;

  @override
  Future<BootstrapSession> build() => session;
}

class _World extends GateWorld {
  _World({this.permissions = _podeTudo, this.offline = false})
    : super(accepted: true, cacheBootstrap: true);

  final Set<String> permissions;
  final bool offline;
  final avisos = _Api();
  final cache = _Cache();

  @override
  void signIn([AuthStatus status = AuthStatus.authenticated]) {
    auth.complete(gateAuthState(status));
    final base = gateSession();
    bootstrap.complete(
      BootstrapSession(
        activeTenant: base.activeTenant,
        enabledModules: base.enabledModules,
        permissions: PermissionSet(permissions),
        mobileAppAllowed: base.mobileAppAllowed,
        screenAccess: base.screenAccess,
        user: base.user,
      ),
    );
  }

  @override
  List<Override> get overrides => [
    for (final (i, o) in super.overrides.indexed)
      if (i != 11 && i != 13) o,
    networkStatusProvider.overrideWith(
      () => _Network(offline ? NetworkStatus.offline : NetworkStatus.online),
    ),
    workOrderLocalStoreProvider.overrideWithValue(
      InMemoryWorkOrderLocalStore([
        WorkOrder(
          localId: 'os-local-1',
          serverId: 'srv-1',
          tenantId: gateTenant,
          code: 'OS-1042',
          title: 'Guincho leve',
          customerName: 'Mariana Costa',
          serviceAddress: 'Av. das Palmeiras, 470',
          status: WorkOrderStatus.scheduled,
          priority: WorkOrderPriority.normal,
          syncStatus: SyncStatus.synced,
          createdAt: _agora,
          scheduledAt: _agora,
        ),
      ]),
    ),
    bootstrapNotifierProvider.overrideWith(() => _Bootstrap(bootstrap.future)),
    noticesApiProvider.overrideWithValue(avisos),
    noticesCacheProvider.overrideWithValue(cache),
    noticesClockProvider.overrideWithValue(() => _agora),
  ];
}

/// Entra no app e chega ao Início.
Future<ProviderContainer> _entrar(WidgetTester tester, _World world) async {
  world.signIn();
  final container = await pumpGateApp(tester, world);
  await settleGate(tester, frames: 30);
  expect(gateRoute(container), '/');
  expect(find.textContaining(gateOrganizationName), findsOneWidget);
  return container;
}

/// Entra no app e abre a tela pelo endereço de produção.
Future<ProviderContainer> _abrir(WidgetTester tester, _World world) async {
  final container = await _entrar(tester, world);
  unawaited(container.read(appRouterProvider).push('/notifications'));
  await settleGate(tester, frames: 30);
  return container;
}

Finder _naoLidas() => find.bySemanticsLabel(RegExp('Não lida(?!s)'));

void main() {
  testWidgets('T-10-1 o sino do Início abre a tela e o voltar retorna', (
    t,
  ) async {
    final container = await _entrar(t, _World());

    final sino = find.byTooltip('Notificações');
    expect(sino, findsOneWidget);
    expect(t.getSize(sino).width, greaterThanOrEqualTo(44));
    expect(t.getSize(sino).height, greaterThanOrEqualTo(44));
    await t.tap(sino);
    await settleGate(t, frames: 30);

    expect(find.text('Notificações'), findsOneWidget);
    expect(find.text('OS com impedimento'), findsOneWidget);
    expect(find.text('Hoje'), findsOneWidget);
    expect(find.text('Ontem'), findsOneWidget);
    expect(find.text('5 min'), findsOneWidget);
    expect(find.text('Não lidas · 2'), findsOneWidget);

    await t.tap(find.byTooltip('Voltar'));
    await settleGate(t, frames: 30);
    expect(gateRoute(container), '/');
    expect(sino, findsOneWidget);
  });

  testWidgets('T-10-2 sem a permissão: nem atalho, nem pedido ao servidor', (
    t,
  ) async {
    final world = _World(
      permissions: {'work_orders:read', 'field_location:send'},
    );
    final container = await _entrar(t, world);
    expect(find.byTooltip('Notificações'), findsNothing);

    unawaited(container.read(appRouterProvider).push('/notifications'));
    await settleGate(t, frames: 30);
    expect(find.text('Acesso não permitido'), findsOneWidget);
    expect(world.avisos.fetches, 0);
  });

  testWidgets('T-10-3 o servidor nega: sem acesso, e nada fica guardado', (
    t,
  ) async {
    final world = _World();
    world.cache.saved[_scope] = SavedNotices(
      notices: _avisos(),
      fetchedAt: _agora.toUtc(),
    );
    world.avisos.failure = const ApiForbiddenError();
    await _abrir(t, world);
    expect(find.text('Acesso não permitido'), findsOneWidget);
    expect(find.text('OS com impedimento'), findsNothing);
    expect(world.cache.saved, isEmpty);
  });

  testWidgets('T-10-4 carregando é diferente de "nenhuma notificação"', (
    t,
  ) async {
    final world = _World();
    world.avisos
      ..notices = const []
      ..hold = Completer<void>();
    await _abrir(t, world);
    expect(find.bySemanticsLabel('Carregando'), findsOneWidget);
    expect(find.text('Nenhuma notificação'), findsNothing);

    world.avisos.hold!.complete();
    await settleGate(t);
    expect(find.bySemanticsLabel('Carregando'), findsNothing);
    expect(find.text('Nenhuma notificação'), findsOneWidget);
  });

  testWidgets('T-10-5 erro sem nada guardado: "Tentar de novo" recarrega', (
    t,
  ) async {
    final world = _World();
    world.avisos.failure = const ApiNetworkError();
    await _abrir(t, world);
    expect(
      find.text('Não foi possível carregar as notificações'),
      findsOneWidget,
    );
    expect(find.text('Nenhuma notificação'), findsNothing);

    world.avisos.failure = null;
    await t.tap(find.text('Tentar de novo'));
    await settleGate(t);
    expect(find.text('OS com impedimento'), findsOneWidget);
  });

  testWidgets(
    'T-10-6 erro com lista guardada: mostra a lista e diz que é velha',
    (t) async {
      final world = _World();
      world.cache.saved[_scope] = SavedNotices(
        notices: _avisos(),
        fetchedAt: _agora.subtract(const Duration(hours: 2)).toUtc(),
      );
      world.avisos.failure = const ApiNetworkError();
      await _abrir(t, world);
      expect(find.text('OS com impedimento'), findsOneWidget);
      expect(
        find.textContaining('Pode haver aviso novo na central.'),
        findsOneWidget,
      );
    },
  );

  testWidgets('T-10-7 sem internet: os avisos guardados, sem marcar', (
    t,
  ) async {
    final world = _World(offline: true);
    world.cache.saved[_scope] = SavedNotices(
      notices: _avisos(),
      fetchedAt: _agora.subtract(const Duration(hours: 2)).toUtc(),
    );
    await _abrir(t, world);
    expect(
      find.textContaining('estes são os avisos já baixados'),
      findsOneWidget,
    );
    expect(find.text('OS com impedimento'), findsOneWidget);
    expect(find.text('Marcar todas lidas'), findsNothing);
    expect(world.avisos.fetches, 0);
  });

  testWidgets('T-10-8 sem internet e nada guardado: não diz "nenhuma"', (
    t,
  ) async {
    await _abrir(t, _World(offline: true));
    expect(find.text('Sem conexão'), findsOneWidget);
    expect(find.text('Nenhuma notificação'), findsNothing);
  });

  testWidgets('T-10-9 marcar todas: some o contador; recusa devolve', (
    t,
  ) async {
    final world = _World();
    world.avisos.markFailure = const ApiNetworkError();
    await _abrir(t, world);
    expect(_naoLidas(), findsNWidgets(2));

    await t.tap(find.text('Marcar todas lidas'));
    await settleGate(t);
    expect(_naoLidas(), findsNWidgets(2));
    expect(
      find.text('Não foi possível marcar como lidas. Tente de novo.'),
      findsOneWidget,
    );

    world.avisos.markFailure = null;
    await t.tap(find.text('Marcar todas lidas'));
    await settleGate(t);
    expect(world.avisos.marked, ['*']);
    expect(_naoLidas(), findsNothing);
    expect(find.text('Marcar todas lidas'), findsNothing);
    expect(world.cache.saved[_scope]!.notices.every((n) => n.isRead), isTrue);
  });

  testWidgets('T-10-10 tocar no aviso de OS marca como lido e abre a OS', (
    t,
  ) async {
    final world = _World();
    final container = await _abrir(t, world);
    await t.tap(find.text('OS com impedimento'));
    await settleGate(t, frames: 30);
    expect(world.avisos.marked, ['a1']);
    expect(
      container
          .read(appRouterProvider)
          .routerDelegate
          .currentConfiguration
          .last
          .matchedLocation,
      '/work-orders/os-local-1',
    );
  });

  testWidgets('T-10-11 aviso sem OS no aparelho abre o detalhe do aviso', (
    t,
  ) async {
    final world = _World();
    await _abrir(t, world);
    await t.tap(find.text('Estoque baixo'));
    await settleGate(t, frames: 30);
    expect(find.text('Estoque baixo'), findsNWidgets(2));
    expect(find.text('28/12/2026 às 13:12'), findsOneWidget);
    await t.tap(find.text('Fechar'));
    await settleGate(t, frames: 30);
    expect(find.text('Estoque baixo'), findsOneWidget);
    expect(world.avisos.marked, ['a2']);
  });

  testWidgets('T-10-12 filtros: não lidas, por assunto e filtro sem aviso', (
    t,
  ) async {
    final world = _World();
    world.avisos.notices = _avisos().where((n) => n.id != 'a2').toList();
    await _abrir(t, world);
    await t.tap(find.text('Não lidas · 1'));
    await settleGate(t);
    expect(find.text('OS com impedimento'), findsOneWidget);
    expect(find.text('Senha alterada'), findsNothing);

    final estoque = find.widgetWithText(InkWell, 'Estoque');
    await t.ensureVisible(estoque);
    await t.tap(estoque);
    await settleGate(t);
    expect(find.text('Nenhum aviso neste filtro'), findsOneWidget);
    await t.tap(find.text('Ver todas'));
    await settleGate(t);
    expect(find.text('Senha alterada'), findsOneWidget);
  });

  testWidgets('T-10-13 sem a permissão de marcar, nada tenta marcar', (
    t,
  ) async {
    final world = _World(
      permissions: _podeTudo.difference({'notifications:update'}),
    );
    await _abrir(t, world);
    expect(find.text('Marcar todas lidas'), findsNothing);
    await t.tap(find.text('Estoque baixo'));
    await settleGate(t, frames: 30);
    expect(world.avisos.marked, isEmpty);
  });

  testWidgets('T-10-14 a lista se atualiza sozinha a cada 15 minutos', (
    t,
  ) async {
    final world = _World();
    await _abrir(t, world);
    final antes = world.avisos.fetches;
    await t.pump(const Duration(minutes: 15));
    await settleGate(t);
    expect(world.avisos.fetches, antes + 1);
  });

  group('leitura da resposta', () {
    test('resposta sem lista ou só com itens ilegíveis é erro', () {
      expect(() => decodeNotices(null), throwsFormatException);
      expect(() => decodeNotices({'data': 'x'}), throwsFormatException);
      expect(
        () => decodeNotices({
          'data': [<String, Object?>{}],
        }),
        throwsFormatException,
      );
      expect(decodeNotices({'data': <Object?>[]}), isEmpty);
    });

    test('a OS oculta pelo servidor não ganha destino', () {
      final notice = decodeNotices({
        'data': [_item('x', 'OS')],
      }).single;
      expect(notice.workOrderId, isNull);
      expect(notice.topic, NoticeTopic.workOrder);
    });

    test('os três pedidos usam o endereço do servidor', () async {
      final requests = <String>[];
      final dio = Dio(BaseOptions(baseUrl: 'http://servidor.teste'))
        ..interceptors.add(
          InterceptorsWrapper(
            onRequest: (o, h) {
              requests.add('${o.method} ${o.uri.path}?${o.uri.query}');
              h.resolve(
                Response(requestOptions: o, data: {'data': <Object?>[]}),
              );
            },
          ),
        );
      final api = DioNoticesApi(dio);
      await api.fetch();
      await api.markRead('a/1');
      await api.markAllRead();
      expect(requests, [
        'GET /api/v1/notifications?limit=100',
        'POST /api/v1/notifications/a%2F1/read?',
        'POST /api/v1/notifications/read-all?',
      ]);
    });
  });

  group('avisos no aparelho', () {
    test('guarda por organização e pessoa, e apaga só o que é dela', () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final cache = DriftNoticesCache(db);
      const outra = NoticesScope(tenantId: 'outra', userId: gateUser);
      final saved = SavedNotices(notices: _avisos(), fetchedAt: _agora.toUtc());
      await cache.save(_scope, saved);
      expect(await cache.load(outra), isNull);
      await cache.clear(outra);
      final lido = await cache.load(_scope);
      expect(lido!.fetchedAt, saved.fetchedAt);
      expect(
        [for (final n in lido.notices) (n.id, n.isRead, n.workOrderId)],
        [('a1', false, 'srv-1'), ('a2', false, null), ('a3', true, null)],
      );
      await cache.clear(_scope);
      expect(await cache.load(_scope), isNull);
    });

    test('a subida 21 → 22 cria a tabela', () async {
      final dir = await Directory.systemTemp.createTemp('erp_avisos_v21');
      addTearDown(() => dir.delete(recursive: true));
      final file = File('${dir.path}/erp_mobile.db');
      final antigo = AppDatabase(NativeDatabase(file));
      await antigo.customStatement('DROP TABLE notices_cache');
      await antigo.customStatement('PRAGMA user_version = 21');
      await antigo.close();
      final db = AppDatabase(NativeDatabase(file));
      addTearDown(db.close);
      expect(await DriftNoticesCache(db).load(_scope), isNull);
      final version = await db.customSelect('PRAGMA user_version').getSingle();
      expect(version.read<int>('user_version'), 29);
    });
  });
}
