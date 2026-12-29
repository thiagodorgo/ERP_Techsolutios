import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../../../core/location/geolocator_device_location_provider.dart';
import '../domain/authority_position.dart';
import 'authority_position_source.dart';

AuthorityPositionSource createAuthorityPositionSource(Ref ref) =>
    DeviceAuthorityPositionSource(const NativeGeolocatorLocationPort());

/// A posição pelo mesmo acesso ao GPS que o app já usa. Uma leitura por vez,
/// sem rastrear.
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
      return AuthorityPositionReading.at(
        AuthorityFix(
          latitude: position.latitude,
          longitude: position.longitude,
          accuracy: position.accuracy,
        ),
      );
    } catch (_) {
      return const AuthorityPositionReading.no(
        AuthorityPositionProblem.unavailable,
      );
    }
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
