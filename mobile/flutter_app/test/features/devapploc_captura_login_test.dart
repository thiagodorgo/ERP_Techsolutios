import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';

import '../support/location_gate_test_support.dart';
import '../capturas/captura_helper.dart' show loadRoboto;

void main() {
  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));
  testWidgets('login com portão aberto inicia captura sem minimizar', (
    tester,
  ) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(tester, world);
    expect(container.read(locationGateProvider).isOpen, isTrue);
    expect(world.telemetry.starts, 1);
  });
  testWidgets('Sair para a captura iniciada em primeiro plano', (tester) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(tester, world);
    await gateResume(tester);
    expect(world.telemetry.starts, greaterThan(0));
    final stopsBeforeLogout = world.telemetry.stops;
    await container.read(authStateProvider.notifier).logout();
    expect(world.telemetry.stops, greaterThan(stopsBeforeLogout));
  });

  testWidgets('portão fechado para a captura em primeiro plano', (
    tester,
  ) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(tester, world);
    await gateResume(tester);
    expect(world.telemetry.starts, greaterThan(0));
    final stopsBeforeClose = world.telemetry.stops;
    world.port.serviceEnabled = false;
    await container.read(locationGateProvider.notifier).recheck();
    await settleGate(tester);
    expect(container.read(locationGateProvider).isOpen, isFalse);
    expect(world.telemetry.stops, greaterThan(stopsBeforeClose));
  });
  testWidgets('sessão expirada para a captura', (tester) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(tester, world);
    await gateResume(tester);
    expect(world.telemetry.starts, greaterThan(0));
    final stops = world.telemetry.stops;
    (container.read(authStateProvider.notifier) as GateFakeAuth).setAuthState(
      gateAuthState(AuthStatus.expired),
    );
    expect(world.telemetry.stops, greaterThan(stops));
  });

  testWidgets('outra organização não usa bootstrap da anterior', (
    tester,
  ) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(tester, world);
    await gateResume(tester);
    expect(world.telemetry.starts, greaterThan(0));
    final starts = world.telemetry.starts;
    final stops = world.telemetry.stops;
    final old = gateAuthState().session!;
    final user = old.user;
    (container.read(authStateProvider.notifier) as GateFakeAuth).setAuthState(
      AuthState(
        status: AuthStatus.authenticated,
        session: AuthSession(
          tokens: old.tokens,
          user: AuthUser(
            sub: user.sub,
            email: user.email,
            tenantId: 'outra-organizacao',
            tenantRole: user.tenantRole,
            tenantRoles: user.tenantRoles,
            permissions: user.permissions,
            scope: user.scope,
          ),
        ),
      ),
    );
    expect(world.telemetry.stops, greaterThan(stops));
    expect(world.telemetry.starts, starts);
  });

  testWidgets(
    'ir ao fundo após inactive não registra desconexão: a captura segue',
    (tester) async {
      final world = GateWorld(accepted: true)..signIn();
      await pumpGateApp(tester, world);
      gateLifecycle(tester, AppLifecycleState.inactive);
      gateLifecycle(tester, AppLifecycleState.paused);
      expect(world.telemetry.isCapturing, isTrue);
      expect(world.telemetry.disconnects, 0);
    },
  );
  testWidgets('primeiro login começa a capturar ao confirmar o aviso', (
    tester,
  ) async {
    final world = GateWorld()..signIn();
    final container = await pumpGateApp(tester, world);
    expect(
      container.read(locationGateProvider).status,
      LocationGateStatus.avisoPendente,
      reason:
          'rota ${gateRoute(container)}, leituras ${world.store.statusCalls}',
    );
    expect(gateRoute(container), '/location-gate');
    expect(world.telemetry.starts, 0);
    await tester.ensureVisible(
      find.byKey(const Key('location-gate-primary-action')),
    );
    await tester.pump();
    await tester.tap(find.byKey(const Key('location-gate-primary-action')));
    await settleGate(tester, frames: 30);
    expect(container.read(locationGateProvider).isOpen, isTrue);
    expect(world.telemetry.starts, 1);
  });
  testWidgets('minimizado mantém uma única captura ao voltar', (tester) async {
    final world = GateWorld(accepted: true)..signIn();
    await pumpGateApp(tester, world);
    expect(world.telemetry.isCapturing, isTrue);
    expect(world.telemetry.starts, 1);
    gateLifecycle(tester, AppLifecycleState.inactive);
    gateLifecycle(tester, AppLifecycleState.hidden);
    gateLifecycle(tester, AppLifecycleState.paused);
    expect(world.telemetry.isCapturing, isTrue);
    expect(world.telemetry.starts, 1);
    gateLifecycle(tester, AppLifecycleState.resumed);
    await settleGate(tester);
    expect(world.telemetry.isCapturing, isTrue);
    expect(world.telemetry.starts, 1);
  });

  testWidgets('Sair minimizado para a captura', (tester) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(tester, world);
    gateLifecycle(tester, AppLifecycleState.inactive);
    gateLifecycle(tester, AppLifecycleState.paused);
    expect(world.telemetry.isCapturing, isTrue);
    await container.read(authStateProvider.notifier).logout();
    expect(world.telemetry.isCapturing, isFalse);
  });

  testWidgets('sessão expirada minimizado para a captura', (tester) async {
    final world = GateWorld(accepted: true)..signIn();
    final container = await pumpGateApp(tester, world);
    gateLifecycle(tester, AppLifecycleState.inactive);
    gateLifecycle(tester, AppLifecycleState.paused);
    expect(world.telemetry.isCapturing, isTrue);
    (container.read(authStateProvider.notifier) as GateFakeAuth).setAuthState(
      gateAuthState(AuthStatus.expired),
    );
    expect(world.telemetry.isCapturing, isFalse);
  });

  testWidgets('a captura não nasce com o app minimizado', (tester) async {
    final world = GateWorld(accepted: true);
    final container = await pumpGateApp(tester, world);
    expect(world.telemetry.starts, 0);
    gateLifecycle(tester, AppLifecycleState.inactive);
    gateLifecycle(tester, AppLifecycleState.paused);
    world.signIn();
    await settleGate(tester, frames: 30);
    expect(world.telemetry.starts, 0);
    gateLifecycle(tester, AppLifecycleState.resumed);
    await settleGate(tester, frames: 30);
    expect(container.read(locationGateProvider).isOpen, isTrue);
    expect(world.telemetry.starts, 1);
  });

  testWidgets('voltar ao app registra a conexão de novo', (tester) async {
    final world = GateWorld(accepted: true)..signIn();
    await pumpGateApp(tester, world);
    final connects = world.telemetry.connects;
    gateLifecycle(tester, AppLifecycleState.inactive);
    gateLifecycle(tester, AppLifecycleState.paused);
    gateLifecycle(tester, AppLifecycleState.resumed);
    await settleGate(tester);
    expect(world.telemetry.connects, greaterThan(connects));
  });
}
