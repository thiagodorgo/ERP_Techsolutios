// D-55 — a sessão se renova no meio da vistoria e a tela não muda.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:erp_techsolutions_mobile/features/auth/auth_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../capturas/captura_helper.dart' show loadRoboto;
import '../support/location_gate_test_support.dart';

AuthState _session({String token = 'tok-renovado', String user = gateUser}) =>
    AuthState(
      status: AuthStatus.authenticated,
      session: AuthSession(
        tokens: AuthTokens(
          accessToken: token,
          expiresAt: DateTime.utc(2099, 2),
        ),
        user: AuthUser(
          sub: user,
          email: 'guincheiro.portao@exemplo.com',
          tenantId: gateTenant,
          tenantRole: 'field_technician',
          tenantRoles: const ['field_technician'],
          permissions: const ['field_location:send'],
          scope: 'tenant',
        ),
      ),
    );

void _publish(ProviderContainer c, AuthState state) =>
    (c.read(authStateProvider.notifier) as GateFakeAuth).setAuthState(state);

Future<void> _drain() async {
  for (var i = 0; i < 30; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

final _checklists = checklistLocalStoreProvider.overrideWithValue(
  InMemoryChecklistLocalStore(),
);

const _inspection =
    '/checklists/cl-1/run?workOrderId=os-1&kind=vehicle_collection';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUpAll(loadRoboto);
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  testWidgets('a vistoria continua na tela quando a sessão se renova', (
    t,
  ) async {
    final world = GateWorld(accepted: true)..signIn();
    final c = await pumpGateApp(t, world, extraOverrides: [_checklists]);
    await gateGo(t, c, _inspection);
    expect(gateRoute(c), '/checklists/cl-1/run');

    // No aparelho, a leitura do aceite e da localização leva alguns quadros.
    final held = Completer<LocationConsentStatus>();
    final accepted = await world.store.status();
    world.store.heldStatus = held.future;
    final routes = <String>{};
    _publish(c, _session());
    await settleGate(t, eachFrame: () => routes.add(gateRoute(c)));
    world.store.heldStatus = null;
    held.complete(accepted);
    await settleGate(t, eachFrame: () => routes.add(gateRoute(c)));

    expect(routes, {'/checklists/cl-1/run'});
  });

  for (final cause in ['localização negada', 'aceite retirado']) {
    testWidgets('$cause na renovação continua fechando', (t) async {
      final world = GateWorld(accepted: true)..signIn();
      final c = await pumpGateApp(t, world, extraOverrides: [_checklists]);
      await gateGo(t, c, _inspection);
      if (cause == 'localização negada') {
        world.port.permission = geo.LocationPermission.denied;
      } else {
        world.store.forced = const LocationConsentStatus(
          hasOwner: true,
          granted: false,
          needsReconfirm: false,
          serverState: LocationConsentServerState.none,
        );
      }
      _publish(c, _session());
      await settleGate(t);
      expect(gateRoute(c), '/location-gate');
    });
  }

  group('o portão', () {
    Future<ProviderContainer> open(GateWorld world) async {
      world.signIn();
      final c = ProviderContainer(overrides: world.overrides);
      addTearDown(c.dispose);
      c.listen(locationGateProvider, (_, _) {});
      await _drain();
      expect(c.read(locationGateProvider).isOpen, isTrue);
      return c;
    }

    test('fica aberto enquanto confere a mesma sessão', () async {
      final world = GateWorld(accepted: true);
      final c = await open(world);
      final held = Completer<LocationConsentStatus>();
      world.store.heldStatus = held.future;
      _publish(c, _session());
      expect(c.read(locationGateProvider).isOpen, isTrue);
      await _drain();
      expect(c.read(locationGateProvider).isOpen, isTrue);
    });

    test('fica aberto enquanto os dados da sessão recarregam', () async {
      final world = GateWorld(accepted: true);
      final c = await open(world);
      c.invalidate(bootstrapSessionProvider);
      expect(c.read(bootstrapSessionProvider).isLoading, isTrue);
      expect(c.read(locationGateProvider).isOpen, isTrue);
      await _drain();
      expect(c.read(locationGateProvider).isOpen, isTrue);
    });

    test('outra pessoa confere de novo, fechado', () async {
      final world = GateWorld(accepted: true);
      final c = await open(world);
      world.store.heldStatus = Completer<LocationConsentStatus>().future;
      _publish(c, _session(user: 'outra-pessoa'));
      expect(c.read(locationGateProvider).isOpen, isFalse);
      await _drain();
      expect(c.read(locationGateProvider).isOpen, isFalse);
    });

    test('sair e entrar com a mesma chave confere de novo, fechado', () async {
      final world = GateWorld(accepted: true);
      final c = await open(world);
      world.store.heldStatus = Completer<LocationConsentStatus>().future;
      _publish(c, const AuthState(status: AuthStatus.unauthenticated));
      expect(c.read(locationGateProvider).applies, isFalse);
      _publish(c, _session());
      expect(c.read(locationGateProvider).isOpen, isFalse);
    });

    test(
      'depois de fechar, a renovação não reabre antes de conferir',
      () async {
        final world = GateWorld(accepted: true);
        final c = await open(world);
        world.port.serviceEnabled = false;
        await c.read(locationGateProvider.notifier).recheck();
        expect(c.read(locationGateProvider).isOpen, isFalse);
        world.store.heldStatus = Completer<LocationConsentStatus>().future;
        _publish(c, _session());
        expect(c.read(locationGateProvider).isOpen, isFalse);
      },
    );
  });
}
