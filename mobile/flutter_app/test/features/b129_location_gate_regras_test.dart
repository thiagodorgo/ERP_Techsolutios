// @dart=3.11

import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_gate.dart';

void main() {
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
