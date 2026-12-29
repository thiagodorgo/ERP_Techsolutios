import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:geolocator/geolocator.dart' as geo;

import '../../../core/location/geolocator_device_location_provider.dart';
import '../domain/authority_position.dart';
import '../domain/authority_session.dart';
import '../state/authority_auth_notifier.dart';
import 'authority_position_source.dart';

AuthorityPositionSource createAuthorityPositionSource(Ref ref) =>
    DeviceAuthorityPositionSource(
      const NativeGeolocatorLocationPort(),
      () => ref.mounted && ref.read(authorityOfflineQueueProvider)
          ? ref.read(authorityAuthStateProvider).asData?.value.session
          : null,
    );

/// A posição pelo mesmo acesso ao GPS que o app já usa.
class DeviceAuthorityPositionSource implements AuthorityPositionSource {
  DeviceAuthorityPositionSource(this._port, this._currentSession);

  final GeolocatorLocationPort _port;
  final AuthoritySession? Function() _currentSession;

  AuthoritySession? _consentingSession() {
    final session = _currentSession();
    return session != null &&
            session.allows('request_removal') &&
            !session.locationNoticeRequired
        ? session
        : null;
  }

  /// O aparelho só é perguntado sozinho uma vez; depois, pelo botão.
  bool _asked = false;

  @override
  Future<AuthorityPositionReading> read({required bool ask}) async {
    final session = _consentingSession();
    if (session == null) return _unavailable;
    bool hasConsent() => identical(_consentingSession(), session);

    try {
      if (!await _port.isLocationServiceEnabled()) {
        return const AuthorityPositionReading.no(
          AuthorityPositionProblem.serviceOff,
        );
      }
      var permission = await _port.checkPermission();
      if (permission == geo.LocationPermission.denied && (ask || !_asked)) {
        if (!hasConsent()) return _unavailable;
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
      if (!_hasNativePermission(permission)) {
        return _unavailable;
      }
      final position = await readConsentedDevicePosition(
        port: _port,
        hasConsent: hasConsent,
        settings: const geo.LocationSettings(
          accuracy: geo.LocationAccuracy.high,
          timeLimit: Duration(seconds: 12),
        ),
      );
      if (position == null || !hasConsent()) return _unavailable;
      return AuthorityPositionReading.at(_fix(position));
    } catch (_) {
      return _unavailable;
    }
  }

  static bool _hasNativePermission(geo.LocationPermission permission) =>
      permission == geo.LocationPermission.whileInUse ||
      permission == geo.LocationPermission.always;

  static const _unavailable = AuthorityPositionReading.no(
    AuthorityPositionProblem.unavailable,
  );

  static AuthorityFix _fix(geo.Position position) => AuthorityFix(
    latitude: position.latitude,
    longitude: position.longitude,
    accuracy: position.accuracy,
  );

  @override
  Stream<AuthorityFix> updates() async* {
    final port = _port;
    final session = _consentingSession();
    if (session == null || port is! LocationUpdatesGeolocatorPort) return;
    final permission = await port.checkPermission();
    if (!_hasNativePermission(permission) ||
        !identical(_consentingSession(), session)) {
      return;
    }
    yield* (port as LocationUpdatesGeolocatorPort)
        .positionUpdates(
          const geo.LocationSettings(accuracy: geo.LocationAccuracy.high),
        )
        .takeWhile((_) => identical(_consentingSession(), session))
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
