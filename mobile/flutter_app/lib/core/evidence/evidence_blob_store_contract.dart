import 'dart:typed_data';

import 'package:uuid/uuid.dart';

const evidenceMaxFileSizeBytes = 10 * 1024 * 1024;

/// Reserva uma referência antes de gravar o arquivo, para a fila já saber o
/// nome dele se o app fechar no meio.
String newEvidenceBlobRef([Uuid uuid = const Uuid()]) =>
    'evidence-blob:${uuid.v4()}';

abstract class EvidenceBlobStore {
  /// [ref] é a referência já reservada com [newEvidenceBlobRef]; sem ela, o
  /// cofre cria uma. O arquivo só aparece na referência depois de completo.
  Future<String> save(
    Uint8List bytes, {
    required String contentType,
    String? ref,
  });
  Future<Uint8List?> load(String localBlobRef);
  Future<void> delete(String localBlobRef);
}
