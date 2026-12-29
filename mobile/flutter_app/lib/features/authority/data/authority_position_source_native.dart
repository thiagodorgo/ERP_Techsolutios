import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../../../core/location/geolocator_device_location_provider.dart';
import '../domain/authority_position.dart';
import 'authority_position_source.dart';

AuthorityPositionSource createAuthorityPositionSource(Ref ref) =>
    DeviceAuthorityPositionSource(const NativeGeolocatorLocationPort());

/// A posição pelo mesmo acesso ao GPS que o app já usa.
class DeviceAuthorityPositionSource implements AuthorityPositionSource {
  DeviceAuthorityPositionSource(this._port);

  final GeolocatorLocationPort _port;

  /// O aparelho só é perguntado sozinho uma vez; depois, pelo botão.
  bool _asked = false;

  @override
  Future<AuthorityPositionReading> read({required bool ask}) async {
    try {
      if (!await _port.isLocationServiceEnabled()) {
        return const AuthorityPositionReading.no(
          AuthorityPositionProblem.serviceOff,
        );
      }
      var permission = await _port.checkPermission();
      if (permission == geo.LocationPermission.denied && (ask || !_asked)) {
        _asked = true;
        permission = await _port.requestPermission();
      }
      if (permission == geo.LocationPermission.deniedForever) {
        return const AuthorityPositionReading.no(
          AuthorityPositionProblem.deniedForever,
        );
      }
      if (permission == geo.LocationPermission.denied) {
        return const AuthorityPositionReading.no(
          AuthorityPositionProblem.denied,
        );
      }
      final position = await _port.getCurrentPosition(
        locationSettings: const geo.LocationSettings(
          accuracy: geo.LocationAccuracy.high,
          timeLimit: Duration(seconds: 12),
        ),
      );
      return AuthorityPositionReading.at(_fix(position));
    } catch (_) {
      return const AuthorityPositionReading.no(
        AuthorityPositionProblem.unavailable,
      );
    }
  }

  static AuthorityFix _fix(geo.Position position) => AuthorityFix(
    latitude: position.latitude,
    longitude: position.longitude,
    accuracy: position.accuracy,
  );

  @override
  Stream<AuthorityFix> updates() {
    final port = _port;
    if (port is! LocationUpdatesGeolocatorPort) return const Stream.empty();
    return (port as LocationUpdatesGeolocatorPort)
        .positionUpdates(
          const geo.LocationSettings(accuracy: geo.LocationAccuracy.high),
        )
        .map(_fix);
  }

  @override
  Future<void> openSettings({required bool app}) async {
    final port = _port;
    if (app) {
      await port.openAppSettings();
    } else if (port is LocationGateGeolocatorPort) {
      await (port as LocationGateGeolocatorPort).openLocationSettings();
    }
  }
}
