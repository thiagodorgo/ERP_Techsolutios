import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import 'field_vehicle_qr_reader.dart';

FieldVehicleQrReader createFieldVehicleQrReader() => _DeviceReader();

/// O único arquivo do app que importa a biblioteca da câmera. O leitor vem
/// embarcado no app: lê sem internet, inclusive no primeiro uso.
final class _DeviceReader implements FieldVehicleQrReader {
  _DeviceReader() {
    _camera.addListener(_syncTorch);
  }

  final _camera = MobileScannerController(
    autoStart: false,
    formats: const [BarcodeFormat.qrCode],
    // Sem cópia da imagem: só o texto volta da câmera.
    returnImage: false,
  );
  final _torch = ValueNotifier<bool?>(null);

  @override
  late final Stream<String> codes = _camera.barcodes
      .handleError((Object _) {})
      .where((capture) => capture.barcodes.isNotEmpty)
      // Código sem texto também é consultado: recebe a recusa de sempre.
      .map((capture) => capture.barcodes.first.rawValue ?? '');

  @override
  ValueListenable<bool?> get torch => _torch;

  void _syncTorch() {
    final state = _camera.value;
    _torch.value =
        !state.isRunning || state.torchState == TorchState.unavailable
        ? null
        : state.torchState == TorchState.on;
  }

  @override
  Widget preview() => MobileScanner(
    controller: _camera,
    // Os avisos são da tela; os da biblioteca vêm em inglês.
    errorBuilder: (_, _) => const SizedBox.expand(),
    placeholderBuilder: (_) => const SizedBox.expand(),
  );

  @override
  Future<FieldVehicleQrOpening> open() async {
    try {
      await _camera.start();
      return switch (_camera.value.error?.errorCode) {
        null when _camera.value.isRunning => FieldVehicleQrOpening.opened,
        MobileScannerErrorCode.permissionDenied =>
          FieldVehicleQrOpening.permissionDenied,
        _ => FieldVehicleQrOpening.unavailable,
      };
    } catch (_) {
      return FieldVehicleQrOpening.unavailable;
    }
  }

  @override
  Future<void> stop() => _quietly(_camera.stop);

  @override
  Future<void> toggleTorch() => _quietly(_camera.toggleTorch);

  @override
  Future<void> close() async {
    _camera.removeListener(_syncTorch);
    await _quietly(_camera.dispose);
    _torch.dispose();
  }

  static Future<void> _quietly(Future<void> Function() action) async {
    try {
      await action();
    } catch (_) {
      // A câmera já estava parada ou foi tomada por outro aplicativo.
    }
  }
}
