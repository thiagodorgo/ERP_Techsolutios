import 'field_location_models.dart';

abstract class DeviceLocationProvider {
  Future<DeviceLocationResult> currentLocation();
}

abstract class DeviceLocationStatusReader {
  Future<DeviceLocationStatus> status();
  Future<bool> openAppSettings();
}

/// Mantém a posição chegando durante o trabalho, também com o app minimizado
/// ou a tela apagada. Não grava nada: só mantém o aparelho entregando posições;
/// quem captura e guarda continua sendo o serviço de telemetria, por
/// [DeviceLocationProvider.currentLocation].
abstract interface class ContinuousLocationTracker {
  /// [onPosition] avisa cada posição que chega, sem entregá-la.
  void startTracking({void Function()? onPosition});
  void stopTracking();
}

class DeviceLocationStatus {
  const DeviceLocationStatus({
    required this.consentAccepted,
    this.serviceEnabled,
    this.permissionLabel = 'Não verificada',
    this.safeMessage,
    this.settingsAvailable = false,
  });

  final bool consentAccepted;
  final bool? serviceEnabled;
  final String permissionLabel;
  final String? safeMessage;
  final bool settingsAvailable;
}

class DeviceLocationResult {
  const DeviceLocationResult._({
    required this.isAvailable,
    this.fix,
    this.safeMessage,
  });

  factory DeviceLocationResult.available(FieldLocationFix fix) {
    return DeviceLocationResult._(isAvailable: true, fix: fix);
  }

  factory DeviceLocationResult.unavailable([String? safeMessage]) {
    return DeviceLocationResult._(
      isAvailable: false,
      safeMessage:
          safeMessage ?? 'Não foi possível obter a localização deste aparelho.',
    );
  }

  final bool isAvailable;
  final FieldLocationFix? fix;
  final String? safeMessage;
}

class PendingDeviceLocationProvider implements DeviceLocationProvider {
  const PendingDeviceLocationProvider();

  @override
  Future<DeviceLocationResult> currentLocation() async {
    return DeviceLocationResult.unavailable();
  }
}
