// B-LOC-GATE-APP — o portão de localização no app de produção.
//
// Plano `plano-B-LOC-GATE-APP.md` §6.1 e Emendas 1 a 3. Todos os casos montam
// o app de produção ([ErpMobileApp], com `appRouterProvider` e o `redirect`
// de verdade), com a sessão, o bootstrap, o registro do aceite e a porta de
// localização falsos (`test/support/location_gate_test_support.dart`). Nada
// aqui lê o código-fonte para provar comportamento, salvo a metade de T27 que
// é, por natureza, sobre o código (o roteador sem portão não é citado em
// `lib/`).
import 'dart:async';
import 'dart:io';
import 'dart:ui' show SemanticsAction, Tristate;

import 'package:erp_techsolutions_mobile/app/router.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_providers.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/auth/change_password_screen.dart';
import 'package:erp_techsolutions_mobile/features/auth/login_screen.dart';
import 'package:erp_techsolutions_mobile/features/auth/splash_screen.dart';
import 'package:erp_techsolutions_mobile/features/expenses/ui/expense_list_screen.dart';
import 'package:erp_techsolutions_mobile/features/location/ui/location_consent_screen.dart';
import 'package:erp_techsolutions_mobile/features/location/ui/location_gate_screen.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_list_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/home_screen.dart';
import 'package:erp_techsolutions_mobile/shared/ui/profile_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:go_router/go_router.dart';

import '../capturas/captura_helper.dart' show loadRoboto;
import '../support/location_gate_test_support.dart';

const _public = <String>{
  '/splash',
  '/login',
  '/change-password',
  '/location-gate',
};

const _primary = Key('location-gate-primary-action');
const _highlight = Key('location-gate-highlight');

const _neutralText = 'Conferindo a localização…';
const _offlineNotice =
    'Aceite guardado. Será registrado na sua organização quando houver conexão.';

/// Nenhuma tela protegida montada e nenhuma leitura do aparelho feita por ela.
void _noProtectedScreen(GateWorld world) {
  expect(find.byType(HomeScreen), findsNothing);
  expect(find.byType(ExpenseListScreen), findsNothing);
  expect(find.byType(ProfileScreen), findsNothing);
  expect(find.byType(WorkOrderListScreen), findsNothing);
  expect(find.byType(LocationConsentScreen), findsNothing);
  expect(world.expenses.loads, 0);
}

/// Só a abertura ou o portão estão na tela.
void _onlySplashOrGate() {
  final splash = find.byType(SplashScreen).evaluate().isNotEmpty;
  final gate = find.byType(LocationGateScreen).evaluate().isNotEmpty;
  expect(splash || gate, isTrue, reason: 'só a abertura ou o portão');
}

Future<ProviderContainer> _open(
  WidgetTester tester,
  GateWorld world, {
  bool signIn = true,
  void Function()? eachFrame,
}) {
  if (signIn) world.signIn();
  return pumpGateApp(tester, world, eachFrame: eachFrame);
}

/// Todas as rotas reais do roteador montado.
List<String> _routerPaths(GoRouter router) {
  final paths = <String>[];
  void walk(List<RouteBase> routes, String parent) {
    for (final route in routes) {
      var base = parent;
      if (route is GoRoute) {
        base = route.path.startsWith('/')
            ? route.path
            : (parent.endsWith('/')
                  ? '$parent${route.path}'
                  : '$parent/${route.path}');
        paths.add(base);
      }
      walk(route.routes, base);
    }
  }

  walk(router.configuration.routes, '');
  return paths;
}

/// A rota com os parâmetros trocados por valores concretos.
String _concrete(String path) =>
    path.replaceAllMapped(RegExp(r':(\w+)'), (m) => 'b129-${m[1]}');

Future<void> _tapPrimary(WidgetTester tester) async {
  await tester.ensureVisible(find.byKey(_primary));
  await tester.pump();
  await tester.tap(find.byKey(_primary));
  await settleGate(tester, frames: 15);
}

/// T18: toda rota fora das 4 públicas termina no portão.
Future<void> _everyProtectedRouteEndsAtGate(
  WidgetTester tester,
  ProviderContainer container,
  GateWorld world,
) async {
  final router = container.read(appRouterProvider);
  final paths = _routerPaths(router);
  expect(paths.length, greaterThan(30), reason: 'percorre o roteador real');
  expect(
    paths.where((p) => p.contains(':')),
    isNotEmpty,
    reason: 'inclui rota com parâmetro',
  );
  var protected = 0;
  for (final path in paths) {
    if (kRotasForaDoPortao.contains(path)) continue;
    protected++;
    await gateGo(tester, container, _concrete(path));
    expect(gateRoute(container), '/location-gate', reason: 'rota $path');
    _noProtectedScreen(world);
  }
  expect(protected, paths.length - 4);
}

void main() {
  // A Roboto do repositório, como no aparelho: com a fonte de teste (1 em por
  // letra) o cartão de OS do Início transborda 8 px a 390 de largura, o que
  // não acontece no aparelho e não é deste bloco (`mobile_kit.dart`).
  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  group('T18 — a propriedade nas rotas reais', () {
    test('a lista de rotas fora do portão tem exatamente as 4', () {
      expect(kRotasForaDoPortao, equals(_public));
      expect(kRotasForaDoPortao, hasLength(4));
    });

    testWidgets('(i) sessão carregando', (tester) async {
      final world = GateWorld();
      final c = await _open(tester, world, signIn: false);
      await _everyProtectedRouteEndsAtGate(tester, c, world);
      expect(find.text(_neutralText), findsOneWidget);
    });

    testWidgets('(ii) sessão conhecida e portão conferindo', (tester) async {
      final world = GateWorld(accepted: true);
      world.store.heldStatus = Completer<LocationConsentStatus>().future;
      final c = await _open(tester, world);
      await _everyProtectedRouteEndsAtGate(tester, c, world);
      expect(find.text(_neutralText), findsOneWidget);
    });

    testWidgets('(iii) portão fechado (sem aceite)', (tester) async {
      final world = GateWorld();
      final c = await _open(tester, world);
      await _everyProtectedRouteEndsAtGate(tester, c, world);
      expect(find.text('Falta ler o aviso'), findsOneWidget);
    });
  });

  testWidgets('T1 com sessão e sem aceite, nenhuma rota protegida abre', (
    tester,
  ) async {
    final world = GateWorld();
    final c = await _open(tester, world);
    expect(gateRoute(c), '/location-gate');
    for (final route in const [
      '/',
      '/profile',
      '/expenses',
      '/location',
      '/field-map',
      '/work-orders/b129-os',
    ]) {
      await gateGo(tester, c, route);
      expect(gateRoute(c), '/location-gate', reason: route);
      _noProtectedScreen(world);
    }
  });

  group('T20 — sessão carregando, rota funda', () {
    Future<ProviderContainer> prelude(
      WidgetTester tester,
      GateWorld world,
    ) async {
      void frame() {
        _noProtectedScreen(world);
        _onlySplashOrGate();
      }

      final c = await _open(tester, world, signIn: false, eachFrame: frame);
      expect(gateRoute(c), '/location-gate');
      for (final route in const [
        '/expenses',
        '/',
        '/profile',
        '/work-orders',
        '/work-orders/b129-os',
      ]) {
        await gateGo(tester, c, route, eachFrame: frame);
        expect(gateRoute(c), '/location-gate', reason: route);
      }
      expect(find.text(_neutralText), findsOneWidget);
      return c;
    }

    testWidgets('(a) sem sessão → login', (tester) async {
      final world = GateWorld(accepted: true);
      final c = await prelude(tester, world);
      world.auth.complete(const AuthState(status: AuthStatus.unauthenticated));
      await settleGate(tester, frames: 15);
      expect(gateRoute(c), '/login');
      expect(find.byType(LoginScreen), findsOneWidget);
      _noProtectedScreen(world);
    });

    testWidgets('(b) com sessão e portão liberado → início', (tester) async {
      final world = GateWorld(accepted: true);
      final c = await prelude(tester, world);
      world.signIn();
      await settleGate(tester, frames: 20);
      expect(gateRoute(c), '/');
      expect(find.byType(HomeScreen), findsOneWidget);
    });

    testWidgets('(c) com sessão e sem aceite → fica no portão, em bloqueio', (
      tester,
    ) async {
      final world = GateWorld();
      final c = await prelude(tester, world);
      world.signIn();
      await settleGate(tester, frames: 20);
      expect(gateRoute(c), '/location-gate');
      expect(find.text(_neutralText), findsNothing);
      expect(find.text('Falta ler o aviso'), findsOneWidget);
      expect(find.text('Entendi'), findsOneWidget);
      _noProtectedScreen(world);
    });
  });

  group('T21 — sessão restaurada sem rede (offlineCached)', () {
    testWidgets('sem aceite, a rota protegida termina no portão', (
      tester,
    ) async {
      final world = GateWorld();
      world.signIn(AuthStatus.offlineCached);
      final c = await _open(tester, world, signIn: false);
      await gateGo(tester, c, '/expenses');
      expect(gateRoute(c), '/location-gate');
      _noProtectedScreen(world);
    });

    testWidgets('com aceite e tudo certo, o início abre sem rede', (
      tester,
    ) async {
      final world = GateWorld(accepted: true);
      world.signIn(AuthStatus.offlineCached);
      final c = await _open(tester, world, signIn: false);
      expect(gateRoute(c), '/');
      expect(find.byType(HomeScreen), findsOneWidget);
      expect(world.api.attempts, 0);
    });
  });

  testWidgets('T22 sessão com erro → login, nenhuma tela protegida', (
    tester,
  ) async {
    final world = GateWorld(accepted: true);
    final c = await _open(
      tester,
      world,
      signIn: false,
      eachFrame: () => _noProtectedScreen(world),
    );
    world.auth.completeError(StateError('sessão ilegível'));
    await settleGate(tester, frames: 15);
    await gateGo(tester, c, '/expenses');
    expect(gateRoute(c), '/login');
    _noProtectedScreen(world);
    await gateGo(tester, c, '/location-gate');
    expect(gateRoute(c), '/login');
  });

  testWidgets('T23 a forma neutra não mostra nem lê nada', (tester) async {
    final world = GateWorld();
    await world.queue.enqueue(gateWorkAction('b129-t23-1', 'work_order'));
    await world.queue.enqueue(gateWorkAction('b129-t23-2', 'expense'));
    final c = await _open(tester, world, signIn: false);
    await gateGo(tester, c, '/location-gate');
    expect(gateRoute(c), '/location-gate');
    expect(find.text(_neutralText), findsOneWidget);
    expect(find.text('Sair da conta'), findsNothing);
    expect(find.textContaining('registro'), findsNothing);
    expect(find.textContaining(gateOrganizationName), findsNothing);
    expect(world.port.readCalls, 0);
    expect(world.port.requestCalls, 0);
    expect(world.store.statusCalls, 0);
    expect(world.queue.pendingReads, 0);
    expect(world.queue.actionReads, 0);
  });

  test('T23 o espião conta os dois leitores e preserva a fila', () async {
    final queue = CountingGateQueue();
    final action = gateWorkAction('b129-t23-contador', 'work_order');
    await queue.enqueue(action);
    expect(queue.pendingReads, 0);
    expect(queue.actionReads, 0);
    expect(await queue.pendingForTenant(action.tenantId), [action]);
    expect(queue.pendingReads, 1);
    expect(await queue.actionsForTenant(action.tenantId), [action]);
    expect(queue.actionReads, 1);
  });

  test('T23/P742 a vista não mantém os botões antigos sem uso', () {
    final source = File(
      'lib/features/location/ui/location_consent_view.dart',
    ).readAsStringSync();
    expect(source, isNot(contains('class LocationConsentPermitButton')));
    expect(source, isNot(contains('class LocationConsentDeclineButton')));
  });

  testWidgets('T24 o splash dentro da janela cai na forma neutra', (
    tester,
  ) async {
    final world = GateWorld(accepted: true);
    final c = await _open(
      tester,
      world,
      signIn: false,
      eachFrame: () {
        expect(find.byType(HomeScreen), findsNothing);
        _onlySplashOrGate();
      },
    );
    expect(gateRoute(c), '/location-gate');
    expect(find.text(_neutralText), findsOneWidget);
    world.signIn();
    await settleGate(tester, frames: 20);
    expect(gateRoute(c), '/');
  });

  testWidgets('T7 portão conferindo nunca deixa passar', (tester) async {
    final world = GateWorld(accepted: true);
    world.store.heldStatus = Completer<LocationConsentStatus>().future;
    final c = await _open(
      tester,
      world,
      eachFrame: () => _noProtectedScreen(world),
    );
    expect(gateRoute(c), '/location-gate');
    expect(find.text(_neutralText), findsOneWidget);
    await gateGo(tester, c, '/');
    expect(gateRoute(c), '/location-gate');
    _noProtectedScreen(world);
  });

  group('T12 — troca de senha e login vêm antes do portão', () {
    testWidgets('senha provisória → troca de senha', (tester) async {
      final world = GateWorld();
      world.auth.complete(gateAuthState(AuthStatus.passwordChangeRequired));
      final c = await _open(tester, world, signIn: false);
      expect(gateRoute(c), '/change-password');
      await gateGo(tester, c, '/location-gate');
      expect(gateRoute(c), '/change-password');
      expect(find.byType(ChangePasswordScreen), findsOneWidget);
    });

    testWidgets('sem sessão → login, inclusive pedindo o portão', (
      tester,
    ) async {
      final world = GateWorld();
      world.auth.complete(const AuthState(status: AuthStatus.unauthenticated));
      final c = await _open(tester, world, signIn: false);
      expect(gateRoute(c), '/login');
      await gateGo(tester, c, '/location-gate');
      expect(gateRoute(c), '/login');
      await gateGo(tester, c, '/');
      expect(gateRoute(c), '/login');
    });
  });

  testWidgets('T2 "Entendi" grava o aviso novo e segue para a permissão', (
    tester,
  ) async {
    final world = GateWorld();
    world.port.permission = geo.LocationPermission.denied;
    final c = await _open(tester, world);
    expect(find.text('Falta ler o aviso'), findsOneWidget);
    expect(find.text('Entendi'), findsOneWidget);

    await _tapPrimary(tester);
    final status = await world.store.status();
    expect(status.granted, isTrue);
    expect(status.textVersion, gateNewNoticeVersion);
    expect(world.api.decisions, hasLength(1));
    expect(world.api.decisions.single.granted, isTrue);
    expect(world.api.decisions.single.textVersion, gateNewNoticeVersion);
    expect(gateRoute(c), '/location-gate');
    expect(
      find.text('Falta permitir a localização neste aparelho'),
      findsOneWidget,
    );
    expect(find.text('Permitir a localização'), findsOneWidget);

    await _tapPrimary(tester);
    expect(world.port.requestCalls, 1);
    expect(gateRoute(c), '/');
  });

  group('T3 — pedir a permissão só quando o aparelho ainda pergunta', () {
    testWidgets('negada: "Permitir a localização" pede 1 vez', (tester) async {
      final world = GateWorld(accepted: true);
      world.port.permission = geo.LocationPermission.denied;
      world.port.permissionAfterRequest = geo.LocationPermission.denied;
      final c = await _open(tester, world);
      expect(find.text('Permitir a localização'), findsOneWidget);
      await _tapPrimary(tester);
      expect(world.port.requestCalls, 1);
      expect(world.port.appSettingsCalls, 0);
      expect(gateRoute(c), '/location-gate');
    });

    testWidgets('negada para sempre: abre as configurações e não pede', (
      tester,
    ) async {
      final world = GateWorld(accepted: true);
      world.port.permission = geo.LocationPermission.deniedForever;
      final c = await _open(tester, world);
      expect(
        find.text('A localização está bloqueada para este app'),
        findsOneWidget,
      );
      expect(find.text('Abrir as configurações do aparelho'), findsOneWidget);
      await _tapPrimary(tester);
      expect(world.port.appSettingsCalls, 1);
      expect(world.port.requestCalls, 0);

      world.port.permission = geo.LocationPermission.whileInUse;
      await gateResume(tester);
      expect(gateRoute(c), '/');
    });
  });

  testWidgets('T5 localização do aparelho desligada', (tester) async {
    final world = GateWorld(accepted: true);
    world.port.serviceEnabled = false;
    final c = await _open(tester, world);
    expect(
      find.text('A localização do aparelho está desligada'),
      findsOneWidget,
    );
    expect(find.text('Ligar a localização'), findsOneWidget);
    await _tapPrimary(tester);
    expect(world.port.locationSettingsCalls, 1);
    expect(world.port.appSettingsCalls, 0);
    expect(world.port.requestCalls, 0);

    world.port.serviceEnabled = true;
    world.port.serviceStatuses.add(geo.ServiceStatus.enabled);
    await settleGate(tester, frames: 15);
    expect(gateRoute(c), '/');
  });

  group('T6 — revogação com o app aberto', () {
    testWidgets('(a) a Privacidade não retira; revogação recebida fecha', (
      tester,
    ) async {
      final world = GateWorld(accepted: true);
      final c = await _open(tester, world);
      expect(gateRoute(c), '/');
      await gateGo(tester, c, '/location');
      expect(find.byType(LocationConsentScreen), findsOneWidget);
      expect(find.byKey(const Key('consent-revoke')), findsNothing);
      await world.sync.revoke(gateTenant);
      c.invalidate(locationConsentStatusProvider);
      await settleGate(tester, frames: 20);
      expect(gateRoute(c), '/location-gate');
      expect(
        find.text('O app fica bloqueado até você confirmar o aviso.'),
        findsOneWidget,
      );
    });

    testWidgets('(b) permissão tirada e volta ao app', (tester) async {
      final world = GateWorld(accepted: true);
      final c = await _open(tester, world);
      expect(gateRoute(c), '/');
      world.port.permission = geo.LocationPermission.denied;
      await gateResume(tester);
      expect(gateRoute(c), '/location-gate');
      expect(
        find.text('Falta permitir a localização neste aparelho'),
        findsOneWidget,
      );
    });

    testWidgets('(c) localização desligada com o app na frente', (
      tester,
    ) async {
      final world = GateWorld(accepted: true);
      final c = await _open(tester, world);
      expect(gateRoute(c), '/');
      world.port.serviceEnabled = false;
      world.port.serviceStatuses.add(geo.ServiceStatus.disabled);
      await settleGate(tester, frames: 15);
      expect(gateRoute(c), '/location-gate');
    });

    testWidgets('(d) permissão tirada e a pessoa navega', (tester) async {
      final world = GateWorld(accepted: true);
      final c = await _open(tester, world);
      expect(gateRoute(c), '/');
      world.port.permission = geo.LocationPermission.denied;
      await gateGo(tester, c, '/profile');
      await settleGate(tester);
      expect(gateRoute(c), '/location-gate');
      expect(find.byType(ProfileScreen), findsNothing);
    });
  });

  group('T9 — aceitar sem rede', () {
    testWidgets('o aceite fica guardado e sai no passe seguinte', (
      tester,
    ) async {
      final world = GateWorld();
      world.api.offline = true;
      world.port.permission = geo.LocationPermission.denied;
      world.port.permissionAfterRequest = geo.LocationPermission.denied;
      await _open(tester, world);
      expect(find.text(_offlineNotice), findsNothing);

      await _tapPrimary(tester);
      expect(
        find.text('Falta permitir a localização neste aparelho'),
        findsOneWidget,
      );
      expect(find.text(_offlineNotice), findsOneWidget);
      expect(world.api.decisions, isEmpty);

      world.api.offline = false;
      expect(await world.sync.settleDecision(gateTenant), isTrue);
      expect(world.api.decisions, hasLength(1));
      expect(world.api.decisions.single.textVersion, gateNewNoticeVersion);
    });

    testWidgets('com a permissão em ordem, aceitar sem rede abre o início', (
      tester,
    ) async {
      final world = GateWorld();
      world.api.offline = true;
      final c = await _open(tester, world);
      await _tapPrimary(tester);
      expect(gateRoute(c), '/');
      expect(world.api.decisions, isEmpty);
    });
  });

  testWidgets('T14 "Sair da conta" leva ao login', (tester) async {
    final world = GateWorld();
    final c = await _open(tester, world);
    final logout = find.text('Sair da conta');
    await tester.ensureVisible(logout);
    await tester.pump();
    await tester.tap(logout);
    await settleGate(tester, frames: 15);
    expect(world.logouts, 1);
    expect(gateRoute(c), '/login');
  });

  testWidgets('T13 quem não envia localização entra sem portão', (
    tester,
  ) async {
    final world = GateWorld(send: false);
    final c = await _open(tester, world);
    expect(gateRoute(c), '/');
    expect(find.byType(HomeScreen), findsOneWidget);
    expect(world.port.readCalls, 0);
    expect(world.store.statusCalls, 0);
  });

  testWidgets('T17 a faixa da condição vem antes do botão, sem rolar', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final world = GateWorld();
    await _open(tester, world);

    final highlight = tester.getRect(find.byKey(_highlight));
    final primary = tester.getRect(find.byKey(_primary));
    expect(highlight.bottom, lessThanOrEqualTo(primary.top));
    expect(primary.bottom, lessThanOrEqualTo(812));
    expect(primary.height, greaterThanOrEqualTo(48));
    final node = tester.getSemantics(find.byKey(_primary));
    expect(node.flagsCollection.isButton, isTrue);
    expect(node.flagsCollection.isFocused, isNot(Tristate.none));
    expect(node.getSemanticsData().hasAction(SemanticsAction.tap), isTrue);
    expect(node.label, 'Entendi');

    final logout = find.ancestor(
      of: find.text('Sair da conta'),
      matching: find.byType(TextButton),
    );
    expect(tester.getSize(logout).height, greaterThanOrEqualTo(48));
    semantics.dispose();
  });

  testWidgets('T19 "Tentar de novo" no erro relê', (tester) async {
    final world = GateWorld(accepted: true);
    world.store.failure = StateError('leitura do registro');
    final c = await _open(tester, world);
    expect(gateRoute(c), '/location-gate');
    expect(
      find.text('Não foi possível conferir a localização'),
      findsOneWidget,
    );
    expect(find.text('Tentar de novo'), findsOneWidget);

    world.store.failure = null;
    await _tapPrimary(tester);
    expect(gateRoute(c), '/');
  });

  testWidgets('T25 localização aproximada bloqueia; exata abre na volta', (
    tester,
  ) async {
    final world = GateWorld(accepted: true);
    world.port.accuracy = geo.LocationAccuracyStatus.reduced;
    final c = await _open(tester, world);
    for (final route in const ['/', '/expenses', '/work-orders']) {
      await gateGo(tester, c, route);
      expect(gateRoute(c), '/location-gate', reason: route);
    }
    expect(find.text('A localização exata está desligada'), findsOneWidget);
    await _tapPrimary(tester);
    expect(world.port.appSettingsCalls, 1);
    expect(world.port.requestCalls, 0);
    expect(world.telemetry.starts, 0);

    world.port.accuracy = geo.LocationAccuracyStatus.precise;
    await gateResume(tester);
    expect(gateRoute(c), '/');
    expect(world.telemetry.starts, 1);
  });

  group('T26 — cair para aproximada com o app aberto', () {
    testWidgets('volta ao app → portão', (tester) async {
      final world = GateWorld(accepted: true);
      final c = await _open(tester, world);
      expect(gateRoute(c), '/');
      expect(world.telemetry.isCapturing, isTrue);
      final starts = world.telemetry.starts;
      final stops = world.telemetry.stops;
      world.port.accuracy = geo.LocationAccuracyStatus.reduced;
      await gateResume(tester);
      expect(gateRoute(c), '/location-gate');
      expect(world.telemetry.starts, starts);
      expect(world.telemetry.stops, greaterThan(stops));
      expect(world.telemetry.isCapturing, isFalse);
    });

    testWidgets('navegar → portão', (tester) async {
      final world = GateWorld(accepted: true);
      final c = await _open(tester, world);
      world.port.accuracy = geo.LocationAccuracyStatus.reduced;
      await gateGo(tester, c, '/profile');
      await settleGate(tester);
      expect(gateRoute(c), '/location-gate');
    });
  });

  testWidgets('o portão aberto não relê o registro sem parar', (tester) async {
    final world = GateWorld(accepted: true);
    final c = await _open(tester, world);
    expect(gateRoute(c), '/');
    final reads = world.store.statusCalls;
    expect(reads, lessThan(GateConsentStore.readCap ~/ 3));
    await settleGate(tester, frames: 30);
    expect(world.store.statusCalls, reads);
  });

  group('T27 — o roteador de produção', () {
    testWidgets('o app monta o roteador com o portão', (tester) async {
      final world = GateWorld(accepted: true);
      final c = await _open(tester, world);
      final app = tester.widget<MaterialApp>(find.byType(MaterialApp).first);
      expect(identical(app.routerConfig, c.read(appRouterProvider)), isTrue);
    });

    test('o roteador sem portão só aparece na própria declaração', () {
      final uses = <String>[];
      final word = RegExp(r'\bappRouter\b');
      for (final entity in Directory('lib').listSync(recursive: true)) {
        if (entity is! File || !entity.path.endsWith('.dart')) continue;
        final lines = entity.readAsLinesSync();
        for (var i = 0; i < lines.length; i++) {
          if (word.hasMatch(lines[i])) uses.add('${entity.path}:${i + 1}');
        }
      }
      expect(uses, hasLength(1), reason: uses.join('\n'));
      expect(
        uses.single.replaceAll(r'\', '/'),
        contains('lib/app/router.dart'),
      );
    });
  });
}
