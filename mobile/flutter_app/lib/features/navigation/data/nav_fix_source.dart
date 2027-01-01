import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../../../core/location/geolocator_device_location_provider.dart';
import '../../../core/location/location_consent_store.dart';
import '../../../core/location/location_tracking_settings.dart';
import '../domain/nav_contract.dart';

abstract class NavFixSource {
  Stream<NavFix> watch();
}

typedef NavSignalTimerFactory = Timer Function(Duration, void Function());

/// O consumidor mostra este aviso e mantém o último desenho como histórico;
/// não recebe uma coordenada sintética para alimentar o motor.
class NavSignalUnavailable implements Exception {
  const NavSignalUnavailable();
  String get message => 'Sinal de localização indisponível. Aguarde o GPS.';
  @override
  String toString() => message;
}

class GeolocatorNavFixSource implements NavFixSource {
  GeolocatorNavFixSource({
    required this.port,
    required this.consentStore,
    this.signalTimeout = const Duration(seconds: 15),
    DateTime Function()? clock,
    NavSignalTimerFactory? timerFactory,
    this.platform = TargetPlatform.android,
  }) : clock = clock ?? DateTime.now,
       timerFactory = timerFactory ?? Timer.new;

  final GeolocatorLocationPort port;
  final LocationConsentStore consentStore;
  final Duration signalTimeout;
  final DateTime Function() clock;
  final NavSignalTimerFactory timerFactory;
  final TargetPlatform platform;

  geo.LocationSettings get settings {
    final existing = locationTrackingSettings(platform);
    if (existing is geo.AndroidSettings) {
      return geo.AndroidSettings(
        accuracy: geo.LocationAccuracy.bestForNavigation,
        distanceFilter: 0,
        intervalDuration: const Duration(seconds: 1),
        foregroundNotificationConfig: existing.foregroundNotificationConfig,
      );
    }
    return existing;
  }

  @override
  Stream<NavFix> watch() {
    late StreamController<NavFix> controller;
    StreamSubscription<void>? positions;
    StreamSubscription<geo.ServiceStatus>? service;
    Timer? watchdog;
    var cancelled = false;
    var warned = false;
    final changes = consentStore is LocationConsentChangeSource
        ? (consentStore as LocationConsentChangeSource).changes
        : null;

    void warn() {
      if (!cancelled && !warned) {
        warned = true;
        controller.addError(const NavSignalUnavailable());
      }
    }

    Future<void> cleanup() async {
      cancelled = true;
      watchdog?.cancel();
      await positions?.cancel();
      await service?.cancel();
    }

    Future<bool> allowed() async {
      if (!await consentStore.hasAcceptedManualCapture()) return false;
      final permission = await port.checkPermission();
      return permission == geo.LocationPermission.whileInUse ||
          permission == geo.LocationPermission.always;
    }

    Future<void> recheck() async {
      try {
        final accepted = await allowed();
        if (cancelled) return;
        if (!accepted) {
          warn();
          await cleanup();
          await controller.close();
        }
      } catch (_) {
        if (!cancelled) {
          warn();
          await cleanup();
          await controller.close();
        }
      }
    }

    void consentChanged() => unawaited(recheck());

    Future<void> open() async {
      try {
        changes?.addListener(consentChanged);
        if (!await allowed() || !await port.isLocationServiceEnabled()) {
          warn();
          await controller.close();
          return;
        }
        if (cancelled) return;
        final updates = port;
        if (updates is! LocationUpdatesGeolocatorPort) {
          warn();
          await controller.close();
          return;
        }
        watchdog = timerFactory(signalTimeout, warn);
        if (port is LocationGateGeolocatorPort) {
          service = (port as LocationGateGeolocatorPort)
              .serviceStatusStream()
              .listen((status) {
                if (status == geo.ServiceStatus.disabled) warn();
              }, onError: (Object _) => warn());
        }
        // asyncMap conserva a ordem e verifica o aceite antes de CADA fix.
        positions = (updates as LocationUpdatesGeolocatorPort)
            .positionUpdates(settings)
            .asyncMap((position) async {
              if (cancelled) return;
              if (!await allowed()) {
                warn();
                // Não aguardar o cancelamento do próprio asyncMap aqui.
                unawaited(recheck());
                return;
              }
              if (cancelled) return;
              final age = clock().difference(position.timestamp);
              if (!position.latitude.isFinite ||
                  !position.longitude.isFinite ||
                  position.latitude.abs() > 90 ||
                  position.longitude.abs() > 180 ||
                  !position.accuracy.isFinite ||
                  position.accuracy < 0 ||
                  position.accuracy > 80 ||
                  !position.speed.isFinite ||
                  !position.heading.isFinite ||
                  age > signalTimeout ||
                  age < const Duration(seconds: -5)) {
                warn();
                return;
              }
              warned = false;
              watchdog?.cancel();
              watchdog = timerFactory(signalTimeout, warn);
              controller.add(
                NavFix(
                  point: NavPoint(position.latitude, position.longitude),
                  accuracyMeters: position.accuracy,
                  speedMps: position.speed,
                  headingDegrees: position.heading,
                  at: position.timestamp,
                ),
              );
            })
            .listen(
              (_) {},
              onError: (Object _) => warn(),
              onDone: () {
                warn();
                unawaited(controller.close());
              },
            );
      } catch (_) {
        if (!cancelled) {
          warn();
          await controller.close();
        }
      }
    }

    controller = StreamController<NavFix>(
      onListen: () => unawaited(open()),
      onPause: () => positions?.pause(),
      onResume: () => positions?.resume(),
      onCancel: () async {
        changes?.removeListener(consentChanged);
        await cleanup();
      },
    );
    return controller.stream;
  }
}
