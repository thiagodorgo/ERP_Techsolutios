/// O endereço da leitura da etiqueta no app.
const fieldVehicleQrRoutePath = '/vehicle-label';

/// A única projeção de veículo que o fluxo de QR recebe.
final class FieldVehicle {
  const FieldVehicle({
    required this.plateMasked,
    required this.model,
    required this.color,
  });

  final String? plateMasked;
  final String? model;
  final String? color;
}

sealed class FieldVehicleQrResult {
  const FieldVehicleQrResult();
}

final class FieldVehicleFound extends FieldVehicleQrResult {
  const FieldVehicleFound(this.vehicle);

  final FieldVehicle? vehicle;
}

final class FieldVehicleNotFound extends FieldVehicleQrResult {
  const FieldVehicleNotFound();
}

enum FieldVehicleRetryReason { offline, unavailable }

final class FieldVehicleRetryable extends FieldVehicleQrResult {
  const FieldVehicleRetryable(this.reason);

  final FieldVehicleRetryReason reason;
}

final class FieldVehicleSessionUnavailable extends FieldVehicleQrResult {
  const FieldVehicleSessionUnavailable();
}
