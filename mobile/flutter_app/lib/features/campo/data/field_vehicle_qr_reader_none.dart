import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'field_vehicle_qr_reader.dart';

FieldVehicleQrReader createFieldVehicleQrReader() => _NoReader();

/// Onde não há leitor (navegador): a tela mostra "Câmera indisponível".
final class _NoReader implements FieldVehicleQrReader {
  final _torch = ValueNotifier<bool?>(null);

  @override
  Stream<String> get codes => const Stream.empty();

  @override
  ValueListenable<bool?> get torch => _torch;

  @override
  Widget preview() => const SizedBox.shrink();

  @override
  Future<FieldVehicleQrOpening> open() async =>
      FieldVehicleQrOpening.unavailable;

  @override
  Future<void> stop() async {}

  @override
  Future<void> toggleTorch() async {}

  @override
  Future<void> close() async => _torch.dispose();
}
