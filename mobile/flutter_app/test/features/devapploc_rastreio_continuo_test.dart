// devapploc3 — a localização segue com o app minimizado: um só fluxo de
// captura (serviço real + adaptador real), com o aparelho dublado.
// O que só um aparelho real prova (o aviso do Android, o indicador do iPhone e
// a entrega de posições com a tela apagada) não é coberto aqui.
import 'dart:async';

import 'package:erp_techsolutions_mobile/core/location/geolocator_device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/core/location/location_tracking_settings.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_capture_service.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_local_store.dart';
import 'package:erp_techsolutions_mobile/core/telemetry/telemetry_signal_source.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;

geo.Position _position(double latitude) => geo.Position(
  latitude: latitude,
  longitude: -46.6,
  timestamp: DateTime.utc(2026, 12, 25, 12),
  accuracy: 5,
  altitude: 0,
  altitudeAccuracy: 0,
  heading: 0,
  headingAccuracy: 0,
  speed: 0,
  speedAccuracy: 0,
);

class _Port implements GeolocatorLocationPort, LocationUpdatesGeolocatorPort {
  geo.LocationPermission permission = geo.LocationPermission.whileInUse;
  int opened = 0;
  int cancelled = 0;
  int reads = 0;
  StreamController<geo.Position>? updates;

  @override
  Stream<geo.Position> positionUpdates(geo.LocationSettings settings) {
    opened++;
    updates = StreamController<geo.Position>(
      sync: true,
      onCancel: () => cancelled++,
    );
    return updates!.stream;
  }

  @override
  Future<bool> isLocationServiceEnabled() async => true;
  @override
  Future<geo.LocationPermission> checkPermission() async => permission;
  @override
  Future<geo.LocationPermission> requestPermission() async => permission;
  @override
  Future<geo.Position> getCurrentPosition({
    geo.LocationSettings? locationSettings,
  }) async {
    reads++;
    return _position(-23.0);
  }

  @override
  Future<bool> openAppSettings() async => true;
}

class _Consent implements LocationConsentStore {
  _Consent(this.accepted);
  bool accepted;

  @override
  Future<bool> hasAcceptedManualCapture() async => accepted;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

Future<void> _pump() => Future<void>.delayed(Duration.zero);

void main() {
  late _Port port;
  late _Consent consent;
  var now = DateTime.utc(2026, 12, 25, 12);
  late GeolocatorDeviceLocationProvider provider;
  var canSend = true;

  setUp(() {
    port = _Port();
    consent = _Consent(true);
    canSend = true;
    now = DateTime.utc(2026, 12, 25, 12);
    provider = GeolocatorDeviceLocationProvider(
      port: port,
      consentStore: consent,
      clock: () => now,
    );
  });

  TelemetryCaptureService service() => TelemetryCaptureService(
    store: InMemoryTelemetryLocalStore(),
    deviceLocationProvider: provider,
    consentStore: consent,
    signalSource: const FixedTelemetrySignalSource(null),
    currentUserId: () => 'operator',
    hasLocationSendPermission: () => canSend,
  );

  test('start abre um só fluxo; stop encerra; novo start reabre', () async {
    final capture = service()..start(() => 't1');
    await _pump();
    capture.start(() => 't1');
    await _pump();
    expect(port.opened, 1);
    capture.stop();
    await _pump();
    expect(port.cancelled, 1);
    capture.start(() => 't1');
    await _pump();
    expect(port.opened, 2);
    capture.stop();
  });

  test('stop antes de o fluxo abrir: nada fica ligado', () async {
    service()
      ..start(() => 't1')
      ..stop();
    await _pump();
    expect(port.opened, 0);
  });

  test('sem aceite, sem permissão do aparelho ou sem permissão de enviar, '
      'o fluxo não abre', () async {
    consent.accepted = false;
    final first = service()..start(() => 't1');
    await _pump();
    consent.accepted = true;
    port.permission = geo.LocationPermission.denied;
    first.stop();
    first.start(() => 't1');
    await _pump();
    port.permission = geo.LocationPermission.whileInUse;
    canSend = false;
    first.stop();
    first.start(() => 't1');
    await _pump();
    expect(port.opened, 0);
    first.stop();
  });

  test('com o fluxo ligado a captura usa a posição dele, sem segundo pedido; '
      'velha demais ou depois do stop, volta à leitura avulsa', () async {
    provider.startTracking();
    await _pump();
    port.updates!.add(_position(-10));

    expect((await provider.currentLocation()).fix!.latitude, -10);
    expect(port.reads, 0);

    now = now.add(const Duration(minutes: 3));
    expect((await provider.currentLocation()).fix!.latitude, -23);
    expect(port.reads, 1);

    port.updates!.add(_position(-11));
    provider.stopTracking();
    expect((await provider.currentLocation()).fix!.latitude, -23);
    expect(port.reads, 2);
  });

  test('Android liga o serviço com aviso fixo sem termo técnico; iPhone liga '
      'as atualizações com indicador', () {
    final android =
        locationTrackingSettings(TargetPlatform.android) as geo.AndroidSettings;
    expect(android.intervalDuration, const Duration(seconds: 60));
    expect(
      android.foregroundNotificationConfig!.notificationText,
      'Localização ligada durante o trabalho',
    );
    expect(android.foregroundNotificationConfig!.setOngoing, isTrue);
    expect(android.foregroundNotificationConfig!.enableWakeLock, isFalse);

    final ios =
        locationTrackingSettings(TargetPlatform.iOS) as geo.AppleSettings;
    expect(ios.allowBackgroundLocationUpdates, isTrue);
    expect(ios.showBackgroundLocationIndicator, isTrue);
    expect(ios.pauseLocationUpdatesAutomatically, isFalse);
  });
}
