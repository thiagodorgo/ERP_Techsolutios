// @dart=3.11

import 'package:erp_techsolutions_mobile/core/location/geolocator_device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../support/location_gate_test_support.dart';

/// A porta histórica, sem leitura de precisão.
class _PlainPort implements GeolocatorLocationPort {
  @override
  Future<bool> isLocationServiceEnabled() async => true;

  @override
  Future<geo.LocationPermission> checkPermission() async =>
      geo.LocationPermission.whileInUse;

  @override
  Future<geo.LocationPermission> requestPermission() async =>
      geo.LocationPermission.whileInUse;

  @override
  Future<geo.Position> getCurrentPosition({
    geo.LocationSettings? locationSettings,
  }) async => throw UnimplementedError('o portão não captura posição');

  @override
  Future<bool> openAppSettings() async => true;
}

Future<void> _drain() async {
  for (var i = 0; i < 30; i++) {
    await Future<void>.delayed(Duration.zero);
  }
}

/// O portão de verdade (o `Notifier`), num container com o mundo falso.
Future<ProviderContainer> _gate(GateWorld world, {bool signIn = true}) async {
  if (signIn) world.signIn();
  final container = ProviderContainer(overrides: world.overrides);
  addTearDown(container.dispose);
  container.listen(locationGateProvider, (_, _) {});
  await _drain();
  return container;
}

LocationGateStatus _status(ProviderContainer c) =>
    c.read(locationGateProvider).status;

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const accepted = LocationConsentStatus(
    hasOwner: true,
    granted: true,
    needsReconfirm: false,
    serverState: LocationConsentServerState.registered,
    kind: LocationConsentDecisionKind.granted,
    textVersion: locationConsentTextVersion,
  );
  const oldNotice = LocationConsentStatus(
    hasOwner: true,
    granted: true,
    needsReconfirm: false,
    serverState: LocationConsentServerState.registered,
    kind: LocationConsentDecisionKind.granted,
    textVersion: '2026-11.b-san3-17.v1',
  );
  const notAccepted = LocationConsentStatus(
    hasOwner: true,
    granted: false,
    needsReconfirm: false,
    serverState: LocationConsentServerState.none,
  );

  group('R1 tabela aviso × permissão × precisão × localização', () {
    const consents = <String, LocationConsentStatus>{
      'aceito': accepted,
      'antigo': oldNotice,
      'nao-aceito': notAccepted,
    };
    const permissions = <String, geo.LocationPermission>{
      'durante-uso': geo.LocationPermission.whileInUse,
      'sempre': geo.LocationPermission.always,
      'negada': geo.LocationPermission.denied,
      'negada-sempre': geo.LocationPermission.deniedForever,
      'indeterminada': geo.LocationPermission.unableToDetermine,
    };
    const accuracies = <String, geo.LocationAccuracyStatus?>{
      'exata': geo.LocationAccuracyStatus.precise,
      'aproximada': geo.LocationAccuracyStatus.reduced,
      'desconhecida': geo.LocationAccuracyStatus.unknown,
    };
    const services = <String, bool>{'ligada': true, 'desligada': false};

    for (final consent in consents.entries) {
      for (final permission in permissions.entries) {
        for (final accuracy in accuracies.entries) {
          for (final service in services.entries) {
            test(
              '${consent.key}/${permission.key}/${accuracy.key}/${service.key}',
              () {
                final actual = evaluateLocationGate(
                  consent: consent.value,
                  permission: permission.value,
                  accuracy: accuracy.value,
                  serviceEnabled: service.value,
                );
                final expected = _expected(
                  consent: consent.value,
                  permission: permission.value,
                  accuracy: accuracy.value,
                  serviceEnabled: service.value,
                );
                expect(actual, expected);
              },
            );
          }
        }
      }
    }
  });

  test('R2 durante o uso e sempre abrem nas mesmas condições', () {
    for (final permission in const [
      geo.LocationPermission.whileInUse,
      geo.LocationPermission.always,
    ]) {
      expect(
        evaluateLocationGate(
          consent: accepted,
          permission: permission,
          accuracy: geo.LocationAccuracyStatus.precise,
          serviceEnabled: true,
        ),
        LocationGateStatus.aberto,
      );
    }
  });

  test('R3 texto antigo nunca abre', () {
    expect(
      evaluateLocationGate(
        consent: oldNotice,
        permission: geo.LocationPermission.always,
        accuracy: geo.LocationAccuracyStatus.precise,
        serviceEnabled: true,
      ),
      LocationGateStatus.avisoPendente,
    );
  });

  test('R7 recusa da organização prevalece sobre o aceite', () {
    expect(
      evaluateLocationGate(
        consent: accepted,
        permission: geo.LocationPermission.always,
        accuracy: geo.LocationAccuracyStatus.precise,
        serviceEnabled: true,
        accessForbidden: true,
      ),
      LocationGateStatus.acessoNaoPermitido,
    );
  });

  test('R9 unknown falha fechado', () {
    expect(
      evaluateLocationGate(
        consent: accepted,
        permission: geo.LocationPermission.always,
        accuracy: geo.LocationAccuracyStatus.unknown,
        serviceEnabled: true,
      ),
      LocationGateStatus.erro,
    );
  });

  group('o portão de verdade (Notifier)', () {
    test('R2 durante o uso e sempre abrem', () async {
      for (final permission in const [
        geo.LocationPermission.whileInUse,
        geo.LocationPermission.always,
      ]) {
        final world = GateWorld(accepted: true);
        world.port.permission = permission;
        final c = await _gate(world);
        expect(_status(c), LocationGateStatus.aberto, reason: '$permission');
      }
    });

    test('R3 aceite do texto antigo não abre', () async {
      final world = GateWorld(accepted: true);
      world.store.forced = const LocationConsentStatus(
        hasOwner: true,
        granted: true,
        needsReconfirm: false,
        serverState: LocationConsentServerState.registered,
        kind: LocationConsentDecisionKind.granted,
        textVersion: gateOldNoticeVersion,
      );
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.avisoPendente);
    });

    test('R4 leitura do registro que falha dá erro, nunca aberto', () async {
      final world = GateWorld(accepted: true);
      world.store.failure = StateError('leitura do registro');
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.erro);
      expect(c.read(locationGateProvider).isOpen, isFalse);
    });

    test('R5 sem envio de localização não se aplica e não lê nada', () async {
      final world = GateWorld(send: false);
      final c = await _gate(world);
      final state = c.read(locationGateProvider);
      expect(state.applies, isFalse);
      expect(state.isOpen, isTrue);
      expect(world.store.statusCalls, 0);
      expect(world.port.readCalls, 0);
    });

    test('R5 sessão ainda não lida: aplica-se, conferindo, sem ler', () async {
      final world = GateWorld(accepted: true);
      final c = await _gate(world, signIn: false);
      final state = c.read(locationGateProvider);
      expect(state.status, LocationGateStatus.conferindo);
      expect(state.applies, isTrue);
      expect(world.store.statusCalls, 0);
      expect(world.port.readCalls, 0);
    });

    test('R6 o registro muda sem tela e o portão fecha sozinho', () async {
      final world = GateWorld(accepted: true);
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.aberto);
      final session = world.sync.captureSession(gateTenant)!;
      await world.sync.resetAfterServerRefusal(session);
      await _drain();
      expect(_status(c), LocationGateStatus.avisoPendente);
    });

    test('R9a aproximada → localização exata pendente', () async {
      final world = GateWorld(accepted: true);
      world.port.accuracy = geo.LocationAccuracyStatus.reduced;
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.localizacaoExataPendente);
    });

    test('R9b exata → aberto', () async {
      final world = GateWorld(accepted: true);
      world.port.accuracy = geo.LocationAccuracyStatus.precise;
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.aberto);
    });

    test('R9c desconhecida → erro', () async {
      final world = GateWorld(accepted: true);
      world.port.accuracy = geo.LocationAccuracyStatus.unknown;
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.erro);
    });

    test('R9c leitura da precisão que lança → erro', () async {
      final world = GateWorld(accepted: true);
      world.port.accuracyError = StateError('precisão ilegível');
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.erro);
    });

    test('R9d sem a permissão, a precisão não é lida', () async {
      for (final permission in const [
        geo.LocationPermission.denied,
        geo.LocationPermission.deniedForever,
      ]) {
        final world = GateWorld(accepted: true);
        world.port.permission = permission;
        final c = await _gate(world);
        expect(_status(c), isNot(LocationGateStatus.aberto));
        expect(world.port.accuracyCalls, 0, reason: '$permission');
      }
    });

    test('R9e porta sem leitura de precisão → erro, nunca aberto', () async {
      final world = GateWorld(accepted: true, plainPort: _PlainPort());
      final c = await _gate(world);
      expect(_status(c), LocationGateStatus.erro);
    });
  });
}

LocationGateStatus _expected({
  required LocationConsentStatus consent,
  required geo.LocationPermission permission,
  required geo.LocationAccuracyStatus? accuracy,
  required bool serviceEnabled,
}) {
  if (!consent.granted ||
      consent.textVersion != locationConsentTextVersion ||
      consent.needsReconfirm) {
    return LocationGateStatus.avisoPendente;
  }
  if (permission == geo.LocationPermission.denied) {
    return LocationGateStatus.permissaoPendente;
  }
  if (permission == geo.LocationPermission.deniedForever) {
    return LocationGateStatus.permissaoNegadaParaSempre;
  }
  if (permission != geo.LocationPermission.whileInUse &&
      permission != geo.LocationPermission.always) {
    return LocationGateStatus.erro;
  }
  if (accuracy == geo.LocationAccuracyStatus.reduced) {
    return LocationGateStatus.localizacaoExataPendente;
  }
  if (accuracy != geo.LocationAccuracyStatus.precise) {
    return LocationGateStatus.erro;
  }
  return serviceEnabled
      ? LocationGateStatus.aberto
      : LocationGateStatus.localizacaoDesligada;
}
