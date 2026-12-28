import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

// A biblioteca da câmera só existe no aparelho (Android e iOS). No navegador
// entra o leitor vazio, sem importar a biblioteca (J-BIBLIOTECAS-QR-2812).
import 'field_vehicle_qr_reader_none.dart'
    if (dart.library.io) 'field_vehicle_qr_reader_device.dart';

/// O resultado de abrir a câmera.
enum FieldVehicleQrOpening { opened, permissionDenied, unavailable }

/// O leitor da etiqueta: abre a câmera, entrega o texto lido e mais nada.
/// Nenhuma imagem sai daqui.
abstract interface class FieldVehicleQrReader {
  /// O texto de cada leitura. A câmera repete o mesmo código.
  Stream<String> get codes;

  /// A lanterna: ligada, desligada ou `null` quando o aparelho não tem.
  ValueListenable<bool?> get torch;

  /// A imagem da câmera. Fica montada enquanto o leitor existir.
  Widget preview();

  /// Abre a câmera e, se preciso, pede a permissão ao aparelho. Nunca lança.
  Future<FieldVehicleQrOpening> open();

  /// Para a câmera; [open] volta a abrir. Nunca lança.
  Future<void> stop();

  Future<void> toggleTorch();

  /// Solta a câmera. O leitor não volta a ser usado.
  Future<void> close();
}

/// Um leitor novo por tela.
final fieldVehicleQrReaderFactoryProvider =
    Provider<FieldVehicleQrReader Function()>(
      (ref) => createFieldVehicleQrReader,
    );
