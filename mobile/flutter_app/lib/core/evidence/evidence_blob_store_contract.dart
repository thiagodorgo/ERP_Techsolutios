import 'dart:typed_data';

const evidenceMaxFileSizeBytes = 10 * 1024 * 1024;

abstract class EvidenceBlobStore {
  Future<String> save(Uint8List bytes, {required String contentType});
  Future<Uint8List?> load(String localBlobRef);
  Future<void> delete(String localBlobRef);
}
