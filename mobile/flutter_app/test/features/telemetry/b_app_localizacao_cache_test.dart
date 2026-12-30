import 'dart:async';

import 'package:erp_techsolutions_mobile/app/app.dart';
import 'package:erp_techsolutions_mobile/core/auth/session_renewal.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/app_entry_provider.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../capturas/captura_helper.dart' show loadRoboto;
import '../../support/location_gate_test_support.dart';

BootstrapSession _bootstrap({
  required String owner,
  required bool? allowed,
  bool send = true,
  String role = 'field_technician',
}) {
  final fixture = gateSession(send: send);
  return BootstrapSession(
    activeTenant: fixture.activeTenant,
    enabledModules: fixture.enabledModules,
    permissions: fixture.permissions,
    user: AuthenticatedUser(
      userId: fixture.user.userId,
      email: fixture.user.email,
      tenantRole: role,
      tenantRoles: [role],
      scope: fixture.user.scope,
    ),
    mobileAppAllowed: allowed,
    screenAccess: allowed == true
        ? fixture.screenAccess
        : const MobileScreenAccess.closed(),
  ).withOwnerKey(owner);
}

class _HeldBootstrap implements MobileBootstrapRepository {
  _HeldBootstrap(this.cached);

  BootstrapSession? cached;
  final reply = Completer<BootstrapSession>();
  int fetches = 0;

  @override
  Future<BootstrapSession> fetch(AuthSession? session) async {
    fetches++;
    final response = await reply.future;
    await cache(response);
    return response;
  }

  @override
  Future<BootstrapSession?> restoreCached() async => cached;

  @override
  Future<void> cache(BootstrapSession session) async => cached = session;

  @override
  Future<void> clearCache() async => cached = null;
}

Future<ProviderContainer> _open(
  WidgetTester tester,
  GateWorld world,
  _HeldBootstrap repo, {
  AuthState? auth,
}) async {
  world.auth.complete(auth ?? gateAuthState());
  // Mantém a leitura do bootstrap, o portão e o roteador de produção.
  final container = ProviderContainer(
    overrides: [
      ...world.overrides.where(
        (override) => override.origin != bootstrapSessionProvider,
      ),
      mobileBootstrapRepositoryProvider.overrideWithValue(repo),
    ],
  );
  addTearDown(container.dispose);
  tester.view.physicalSize = const Size(1170, 2436);
  tester.view.devicePixelRatio = 3;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
  await tester.pumpWidget(
    UncontrolledProviderScope(
      container: container,
      child: const ErpMobileApp(),
    ),
  );
  await tester.pump();
  await tester.pump(const Duration(seconds: 3));
  await settleGate(tester);
  expect(repo.fetches, greaterThan(0));
  expect(repo.reply.isCompleted, isFalse);
  return container;
}

void main() {
  final owner = sessionKeyOf(gateAuthState().session!);

  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  testWidgets(
    'P-1187 técnico começa antes da resposta e segue minimizado até a recusa',
    (tester) async {
      final world = GateWorld(accepted: true);
      final repo = _HeldBootstrap(_bootstrap(owner: owner, allowed: true));
      final container = await _open(tester, world, repo);

      expect(container.read(locationGateProvider).isOpen, isTrue);
      expect(container.read(appEntryKnownProvider), isFalse);
      final foregroundStarts = world.telemetry.starts;

      gateLifecycle(tester, AppLifecycleState.paused);
      await settleGate(tester);
      expect(repo.reply.isCompleted, isFalse);
      expect(
        (foregroundStarts, world.telemetry.isCapturing, world.telemetry.starts),
        (1, true, 1),
        reason: 'uma captura em primeiro plano, ainda ativa ao minimizar',
      );

      repo.reply.complete(_bootstrap(owner: owner, allowed: false));
      await tester.pump();
      expect(world.telemetry.isCapturing, isFalse);
      expect(world.telemetry.stops, 1);
      await settleGate(tester);
      expect(gateRoute(container), '/web-only');

      await gateResume(tester);
      expect(world.telemetry.starts, 1);
    },
  );

  testWidgets('escritório com recusa guardada nunca começa', (tester) async {
    final world = GateWorld(accepted: true);
    const role = 'operator';
    final technician = gateAuthState().session!;
    final office = AuthState(
      status: AuthStatus.authenticated,
      session: AuthSession(
        tokens: technician.tokens,
        user: AuthUser(
          sub: gateUser,
          email: 'operador@exemplo.com',
          tenantId: gateTenant,
          tenantRole: role,
          tenantRoles: const [role],
          permissions: const ['field_location:send'],
          scope: 'tenant',
        ),
      ),
    );
    final denied = _bootstrap(
      owner: sessionKeyOf(office.session!),
      allowed: false,
      role: role,
    );
    final repo = _HeldBootstrap(denied);
    final container = await _open(tester, world, repo, auth: office);

    expect(gateRoute(container), '/web-only');
    expect(world.telemetry.starts, 0);

    gateLifecycle(tester, AppLifecycleState.paused);
    repo.reply.complete(denied);
    await settleGate(tester);
    await gateResume(tester);
    expect(world.telemetry.starts, 0);
    expect(world.telemetry.isCapturing, isFalse);
  });

  testWidgets('cache sem o campo aguarda a resposta', (tester) async {
    final world = GateWorld(accepted: true);
    final repo = _HeldBootstrap(_bootstrap(owner: owner, allowed: null));
    final container = await _open(tester, world, repo);

    expect(container.read(locationGateProvider).isOpen, isTrue);
    expect(container.read(appEntryKnownProvider), isFalse);
    expect(world.telemetry.starts, 0);

    repo.reply.complete(_bootstrap(owner: owner, allowed: true));
    await settleGate(tester);
    expect(world.telemetry.starts, 1);
  });

  testWidgets('autorização guardada de outra sessão não antecipa a captura', (
    tester,
  ) async {
    final world = GateWorld(accepted: true);
    final repo = _HeldBootstrap(
      _bootstrap(owner: '${owner}sessao-anterior', allowed: true),
    );
    final container = await _open(tester, world, repo);

    expect(container.read(appEntryKnownProvider), isFalse);
    expect(world.telemetry.starts, 0);
  });

  testWidgets('portão fechado impede o início com autorização guardada', (
    tester,
  ) async {
    final world = GateWorld();
    final repo = _HeldBootstrap(_bootstrap(owner: owner, allowed: true));
    final container = await _open(tester, world, repo);

    expect(container.read(locationGateProvider).isOpen, isFalse);
    expect(world.telemetry.starts, 0);
  });

  testWidgets('início antecipado exige field_location:send', (tester) async {
    final world = GateWorld(accepted: true, send: false);
    final repo = _HeldBootstrap(
      _bootstrap(owner: owner, allowed: true, send: false),
    );
    final container = await _open(tester, world, repo);

    expect(container.read(locationGateProvider).isOpen, isTrue);
    expect(container.read(appEntryKnownProvider), isFalse);
    expect(world.telemetry.starts, 0);
  });
}
