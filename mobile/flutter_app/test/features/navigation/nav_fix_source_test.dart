import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart' as geo;
import 'package:erp_techsolutions_mobile/core/location/geolocator_device_location_provider.dart';
import 'package:erp_techsolutions_mobile/core/location/location_consent_store.dart';
import 'package:erp_techsolutions_mobile/features/navigation/data/nav_fix_source.dart';
import 'package:erp_techsolutions_mobile/features/navigation/domain/nav_contract.dart';

class ConsentFake extends ChangeNotifier
    implements LocationConsentStore, LocationConsentChangeSource {
  bool accepted = true;
  bool get listening => hasListeners;
  @override
  Listenable get changes => this;
  void revoke() {
    accepted = false;
    notifyListeners();
  }

  @override
  Future<bool> hasAcceptedManualCapture() async => accepted;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class LocationFake
    implements
        GeolocatorLocationPort,
        LocationUpdatesGeolocatorPort,
        LocationGateGeolocatorPort {
  final updates = StreamController<geo.Position>();
  final services = StreamController<geo.ServiceStatus>();
  geo.LocationPermission permission = geo.LocationPermission.whileInUse;
  bool enabled = true;
  int requested = 0;
  int watched = 0;
  geo.LocationSettings? settings;
  Completer<geo.LocationPermission>? checking;
  Completer<bool>? checkingService;
  @override
  Future<geo.LocationPermission> checkPermission() async =>
      checking == null ? permission : await checking!.future;
  @override
  Future<geo.LocationPermission> requestPermission() async {
    requested++;
    return permission;
  }

  @override
  Future<bool> isLocationServiceEnabled() async =>
      checkingService == null ? enabled : await checkingService!.future;
  @override
  Stream<geo.Position> positionUpdates(geo.LocationSettings settings) {
    watched++;
    this.settings = settings;
    return updates.stream;
  }

  @override
  Stream<geo.ServiceStatus> serviceStatusStream() => services.stream;
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

geo.Position position(DateTime at, {double accuracy = 5, double lat = -23.5}) =>
    geo.Position(
      latitude: lat,
      longitude: -46.6,
      timestamp: at,
      accuracy: accuracy,
      altitude: 0,
      altitudeAccuracy: 0,
      heading: 90,
      headingAccuracy: 1,
      speed: 12,
      speedAccuracy: 1,
    );

class _EventTurn {
  Future<void> pump() => Future<void>(() {});
}

void _streamTest(
  String name,
  Future<void> Function(_EventTurn) body, {
  Timeout? timeout,
}) => test(name, () => body(_EventTurn()), timeout: timeout);

class _SignalTimer implements Timer {
  _SignalTimer(this.callback);
  final void Function() callback;
  bool _active = true;
  int _tick = 0;
  void fire() {
    if (!_active) return;
    _active = false;
    _tick++;
    callback();
  }

  @override
  void cancel() => _active = false;
  @override
  bool get isActive => _active;
  @override
  int get tick => _tick;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final now = DateTime.utc(2027);

  for (final gate in ['permissão', 'serviço']) {
    _streamTest('conferência: revogação durante consulta de $gate', (t) async {
      final port = LocationFake();
      if (gate == 'permissão') {
        port.checking = Completer<geo.LocationPermission>();
      } else {
        port.checkingService = Completer<bool>();
      }
      final consent = ConsentFake();
      final errors = <Object>[];
      final sub = GeolocatorNavFixSource(
        port: port,
        consentStore: consent,
      ).watch().listen((_) => fail('sem posição'), onError: errors.add);
      await t.pump();
      consent.revoke();
      if (gate == 'permissão') {
        port.checking!.complete(geo.LocationPermission.whileInUse);
      } else {
        port.checkingService!.complete(true);
      }
      await t.pump();
      try {
        expect(port.watched, 0);
        expect(port.updates.hasListener, isFalse);
        expect(port.services.hasListener, isFalse);
        expect(consent.listening, isFalse);
        expect(errors.single, isA<NavSignalUnavailable>());
        expect(port.requested, 0);
      } finally {
        await sub.cancel();
      }
    }, timeout: const Timeout(Duration(seconds: 30)));
  }

  _streamTest('fix real conserva coordenadas, hora, precisão e movimento', (
    t,
  ) async {
    final port = LocationFake();
    final source = GeolocatorNavFixSource(
      port: port,
      consentStore: ConsentFake(),
      clock: () => now,
    );
    final fixes = <NavFix>[];
    final sub = source.watch().listen(fixes.add);
    await t.pump();
    final settings = port.settings! as geo.AndroidSettings;
    expect(settings.intervalDuration, const Duration(seconds: 1));
    expect(settings.foregroundNotificationConfig, isNotNull);
    expect(settings.foregroundNotificationConfig!.enableWakeLock, isFalse);
    port.updates.add(position(now));
    await t.pump();
    final fix = fixes.single;
    expect(fix.point.latitude, -23.5);
    expect(fix.point.longitude, -46.6);
    expect(fix.at, now);
    expect(fix.accuracyMeters, 5);
    expect(fix.speedMps, 12);
    expect(fix.headingDegrees, 90);
    expect(port.requested, 0);
    await sub.cancel();
    expect(port.updates.hasListener, isFalse);
    expect(port.services.hasListener, isFalse);
  }, timeout: const Timeout(Duration(seconds: 30)));

  for (final block in ['consentimento', 'permissão', 'serviço']) {
    _streamTest('sem $block não abre sensor nem pede permissão', (t) async {
      final port = LocationFake();
      final consent = ConsentFake();
      if (block == 'consentimento') consent.accepted = false;
      if (block == 'permissão') port.permission = geo.LocationPermission.denied;
      if (block == 'serviço') port.enabled = false;
      final errors = <Object>[];
      final fixes = <NavFix>[];
      final sub = GeolocatorNavFixSource(
        port: port,
        consentStore: consent,
      ).watch().listen(fixes.add, onError: errors.add);
      await t.pump();
      expect(fixes, isEmpty);
      expect(errors.single, isA<NavSignalUnavailable>());
      expect(port.watched, 0);
      expect(port.requested, 0);
      await sub.cancel();
    }, timeout: const Timeout(Duration(seconds: 30)));
  }

  _streamTest('sinal perdido, inválido ou antigo avisa sem inventar fix', (
    t,
  ) async {
    final port = LocationFake();
    late _SignalTimer watchdog;
    final errors = <Object>[];
    final fixes = <NavFix>[];
    final sub = GeolocatorNavFixSource(
      port: port,
      consentStore: ConsentFake(),
      clock: () => now,
      timerFactory: (duration, callback) {
        expect(duration, const Duration(seconds: 15));
        return watchdog = _SignalTimer(callback);
      },
    ).watch().listen(fixes.add, onError: errors.add);
    await t.pump();
    watchdog.fire();
    await t.pump();
    expect(errors, hasLength(1));
    expect(fixes, isEmpty);
    port.updates.add(position(now));
    await t.pump();
    port.updates.add(position(now, accuracy: 500));
    port.updates.add(position(now.subtract(const Duration(minutes: 1))));
    port.updates.add(position(now, lat: double.nan));
    port.updates.addError(StateError('gps'));
    await t.pump();
    expect(errors, hasLength(2));
    expect(fixes, hasLength(1));
    port.updates.add(position(now));
    await t.pump();
    port.services.add(geo.ServiceStatus.disabled);
    await t.pump();
    expect(errors, hasLength(3));
    expect(fixes, hasLength(2));
    await sub.cancel();
  }, timeout: const Timeout(Duration(seconds: 30)));

  _streamTest('revogação cancela sensor mesmo sem chegar nova posição', (
    t,
  ) async {
    final port = LocationFake();
    final consent = ConsentFake();
    final errors = <Object>[];
    final sub = GeolocatorNavFixSource(
      port: port,
      consentStore: consent,
    ).watch().listen((_) => fail('sem posição'), onError: errors.add);
    await t.pump();
    consent.revoke();
    await t.pump();
    expect(errors.single, isA<NavSignalUnavailable>());
    expect(port.updates.hasListener, isFalse);
    expect(port.services.hasListener, isFalse);
    expect(consent.listening, isFalse);
    await sub.cancel();
  }, timeout: const Timeout(Duration(seconds: 30)));

  _streamTest('sair durante consulta não deixa sensor abrir depois', (t) async {
    final port = LocationFake()..checking = Completer<geo.LocationPermission>();
    final sub = GeolocatorNavFixSource(
      port: port,
      consentStore: ConsentFake(),
    ).watch().listen((_) => fail('sem posição'));
    await t.pump();
    await sub.cancel();
    port.checking!.complete(geo.LocationPermission.whileInUse);
    await t.pump();
    expect(port.watched, 0);
    expect(port.requested, 0);
  }, timeout: const Timeout(Duration(seconds: 30)));
}
