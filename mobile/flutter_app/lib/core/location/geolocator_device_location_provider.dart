import 'dart:async';

import 'package:flutter/foundation.dart' show defaultTargetPlatform;
import 'package:flutter/widgets.dart' show AppLifecycleState, WidgetsBinding;
import 'package:geolocator/geolocator.dart' as geo;

import 'device_location_provider.dart';
import 'field_location_models.dart';
import 'location_consent_store.dart';
import 'location_tracking_settings.dart';
import 'position_updates_hub.dart';

abstract class GeolocatorLocationPort {
  Future<bool> isLocationServiceEnabled();
  Future<geo.LocationPermission> checkPermission();
  Future<geo.LocationPermission> requestPermission();
  Future<geo.Position> getCurrentPosition({
    geo.LocationSettings? locationSettings,
  });
  Future<bool> openAppSettings();
}

/// Capacidades adicionais usadas pelo portão. Separadas da porta histórica
/// para não quebrar implementações de captura que usam `implements`.
abstract interface class LocationGateGeolocatorPort {
  Stream<geo.ServiceStatus> serviceStatusStream();
  Future<geo.LocationAccuracyStatus> locationAccuracy();
  Future<bool> openLocationSettings();
}

/// Posições contínuas, para o trabalho seguir com o app minimizado. Separada
/// da porta histórica pelo mesmo motivo do portão.
abstract interface class LocationUpdatesGeolocatorPort {
  Stream<geo.Position> positionUpdates(geo.LocationSettings settings);
}

class NativeGeolocatorLocationPort
    implements
        GeolocatorLocationPort,
        LocationGateGeolocatorPort,
        LocationUpdatesGeolocatorPort {
  const NativeGeolocatorLocationPort();

  // Um por aparelho: a captura e a navegação dividem o mesmo fluxo.
  static final _updates = PositionUpdatesHub(
    open: (settings) =>
        geo.Geolocator.getPositionStream(locationSettings: settings),
    inForeground: () =>
        WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed,
  );

  @override
  Future<bool> isLocationServiceEnabled() {
    return geo.Geolocator.isLocationServiceEnabled();
  }

  @override
  Stream<geo.Position> positionUpdates(geo.LocationSettings settings) {
    return _updates.watch(settings);
  }

  @override
  Stream<geo.ServiceStatus> serviceStatusStream() {
    return geo.Geolocator.getServiceStatusStream();
  }

  @override
  Future<geo.LocationPermission> checkPermission() {
    return geo.Geolocator.checkPermission();
  }

  @override
  Future<geo.LocationPermission> requestPermission() {
    return geo.Geolocator.requestPermission();
  }

  @override
  Future<geo.LocationAccuracyStatus> locationAccuracy() {
    return geo.Geolocator.getLocationAccuracy();
  }

  @override
  Future<geo.Position> getCurrentPosition({
    geo.LocationSettings? locationSettings,
  }) {
    return geo.Geolocator.getCurrentPosition(
      locationSettings: locationSettings,
    );
  }

  @override
  Future<bool> openAppSettings() {
    return geo.Geolocator.openAppSettings();
  }

  @override
  Future<bool> openLocationSettings() {
    return geo.Geolocator.openLocationSettings();
  }
}

/// Leitura avulsa para um fluxo com aceite próprio. Consulta o aceite
/// imediatamente antes de entregar a leitura à porta do sensor.
Future<geo.Position?> readConsentedDevicePosition({
  required GeolocatorLocationPort port,
  required bool Function() hasConsent,
  required geo.LocationSettings settings,
}) async {
  if (!hasConsent()) return null;
  return port.getCurrentPosition(locationSettings: settings);
}

class GeolocatorDeviceLocationProvider
    implements
        DeviceLocationProvider,
        DeviceLocationStatusReader,
        ContinuousLocationTracker {
  GeolocatorDeviceLocationProvider({
    required GeolocatorLocationPort port,
    required LocationConsentStore consentStore,
    this.timeout = const Duration(seconds: 12),
    DateTime Function()? clock,
  }) : _port = port,
       _consentStore = consentStore,
       _clock = clock ?? DateTime.now;

  final GeolocatorLocationPort _port;
  final LocationConsentStore _consentStore;
  final Duration timeout;
  final DateTime Function() _clock;

  /// Uma posição do fluxo contínuo vale como "a de agora" por duas cadências.
  static const _updateFreshness = Duration(minutes: 2);

  StreamSubscription<geo.Position>? _updates;
  void Function()? _onPosition;
  int _trackingCycle = 0;
  geo.Position? _lastUpdate;
  DateTime? _lastUpdateAt;

  @override
  void startTracking({void Function()? onPosition}) {
    _onPosition = onPosition;
    final port = _port;
    if (port is! LocationUpdatesGeolocatorPort) return;
    unawaited(
      _openUpdates(port as LocationUpdatesGeolocatorPort, ++_trackingCycle),
    );
  }

  Future<void> _openUpdates(
    LocationUpdatesGeolocatorPort port,
    int cycle,
  ) async {
    try {
      // O mesmo portão da leitura avulsa: sem aceite e sem permissão, nada
      // é pedido ao aparelho.
      if (!await _consentStore.hasAcceptedManualCapture()) return;
      if (_permissionUnavailable(await _port.checkPermission()) != null) return;
      // Parou (ou outro pedido começou) durante a conferência.
      if (cycle != _trackingCycle || _updates != null) return;
      _updates = port
          .positionUpdates(locationTrackingSettings(defaultTargetPlatform))
          .listen(
            (position) {
              _lastUpdate = position;
              _lastUpdateAt = _clock();
              _onPosition?.call();
            },
            onError: (Object _) {
              _lastUpdate = null;
            },
          );
    } catch (_) {
      // Sem o fluxo contínuo a captura segue pela leitura avulsa.
    }
  }

  @override
  void stopTracking() {
    _onPosition = null;
    _trackingCycle++;
    final updates = _updates;
    _updates = null;
    _lastUpdate = null;
    _lastUpdateAt = null;
    if (updates != null) unawaited(updates.cancel());
  }

  geo.Position? _recentUpdate() {
    final at = _lastUpdateAt;
    if (at == null || _clock().difference(at) > _updateFreshness) return null;
    return _lastUpdate;
  }

  @override
  Future<DeviceLocationStatus> status() async {
    final consentAccepted = await _consentStore.hasAcceptedManualCapture();
    if (!consentAccepted) {
      return const DeviceLocationStatus(
        consentAccepted: false,
        safeMessage: 'Aceite a captura manual antes de pedir permissão nativa.',
      );
    }

    final serviceEnabled = await _port.isLocationServiceEnabled();
    final permission = await _port.checkPermission();
    return DeviceLocationStatus(
      consentAccepted: true,
      serviceEnabled: serviceEnabled,
      permissionLabel: _permissionLabel(permission),
      safeMessage: _statusMessage(serviceEnabled, permission),
      settingsAvailable: permission == geo.LocationPermission.deniedForever,
    );
  }

  @override
  Future<bool> openAppSettings() {
    return _port.openAppSettings();
  }

  @override
  Future<DeviceLocationResult> currentLocation() async {
    if (!await _consentStore.hasAcceptedManualCapture()) {
      return DeviceLocationResult.unavailable(
        'Aceite a captura manual de localização antes de pedir permissão nativa.',
      );
    }

    if (!await _port.isLocationServiceEnabled()) {
      return DeviceLocationResult.unavailable(
        'Serviço de localização desligado. Ative a localização do dispositivo e tente novamente.',
      );
    }

    var permission = await _port.checkPermission();
    if (permission == geo.LocationPermission.denied) {
      permission = await _port.requestPermission();
    }

    final unavailable = _permissionUnavailable(permission);
    if (unavailable != null) {
      return DeviceLocationResult.unavailable(unavailable);
    }

    // Um só fluxo: com as posições contínuas ligadas, a leitura usa a última
    // delas em vez de pedir outra ao aparelho.
    final recent = _recentUpdate();
    if (recent != null) {
      return DeviceLocationResult.available(_fixFromPosition(recent));
    }

    try {
      final position = await _port.getCurrentPosition(
        locationSettings: geo.LocationSettings(
          accuracy: geo.LocationAccuracy.high,
          timeLimit: timeout,
        ),
      );
      return DeviceLocationResult.available(_fixFromPosition(position));
    } on TimeoutException {
      return DeviceLocationResult.unavailable(
        'Tempo limite ao obter a localização. Tente novamente com o app aberto.',
      );
    } on geo.LocationServiceDisabledException {
      return DeviceLocationResult.unavailable(
        'Serviço de localização desligado. Ative a localização do dispositivo e tente novamente.',
      );
    } on geo.PermissionDeniedException {
      return DeviceLocationResult.unavailable(
        'Permissão de localização negada. Autorize o uso durante o app aberto para enviar o ponto operacional.',
      );
    } catch (_) {
      return DeviceLocationResult.unavailable(
        'Não foi possível obter a localização do dispositivo.',
      );
    }
  }

  FieldLocationFix _fixFromPosition(geo.Position position) {
    return FieldLocationFix(
      latitude: position.latitude,
      longitude: position.longitude,
      accuracyMeters: _nonNegative(position.accuracy),
      headingDegrees: _heading(position.heading),
      speedMetersPerSecond: _nonNegative(position.speed),
      recordedAt: position.timestamp.toUtc(),
    );
  }
}

String? _permissionUnavailable(geo.LocationPermission permission) {
  return switch (permission) {
    geo.LocationPermission.whileInUse || geo.LocationPermission.always => null,
    geo.LocationPermission.denied =>
      'Permissão de localização negada. Autorize o uso durante o app aberto para enviar o ponto operacional.',
    geo.LocationPermission.deniedForever =>
      'Permissão de localização negada permanentemente. Abra as configurações do app para permitir uso durante o app aberto.',
    geo.LocationPermission.unableToDetermine =>
      'Não foi possível determinar a permissão de localização.',
  };
}

String _permissionLabel(geo.LocationPermission permission) {
  return switch (permission) {
    geo.LocationPermission.denied => 'Negada',
    geo.LocationPermission.deniedForever => 'Negada permanentemente',
    geo.LocationPermission.whileInUse => 'Permitida durante o uso',
    geo.LocationPermission.always => 'Permitida',
    geo.LocationPermission.unableToDetermine => 'Indeterminada',
  };
}

String? _statusMessage(bool serviceEnabled, geo.LocationPermission permission) {
  if (!serviceEnabled) {
    return 'Serviço de localização desligado.';
  }
  return _permissionUnavailable(permission);
}

double? _nonNegative(double value) {
  if (!value.isFinite || value < 0) return null;
  return value;
}

double? _heading(double value) {
  if (!value.isFinite || value < 0 || value > 360) return null;
  return value;
}
