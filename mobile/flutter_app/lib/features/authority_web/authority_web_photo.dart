import 'package:crypto/crypto.dart';
import 'package:flutter/painting.dart';
import 'package:image_picker/image_picker.dart';

import '../../core/evidence/evidence_blob_store_contract.dart';
import '../../core/evidence/evidence_picker.dart';
import 'authority_web_url_stub.dart'
    if (dart.library.js_interop) 'authority_web_url_js.dart';

/// A escolha de foto no navegador da autoridade (FP-9 F7): os bytes ficam só na
/// memória e o endereço temporário é revogado logo depois da leitura.
class AuthorityWebPhotoPicker implements EvidencePickerService {
  const AuthorityWebPhotoPicker({
    this.pick = _pick,
    this.revokeObjectUrl = revokeBrowserUrl,
  });

  final Future<XFile?> Function(ImageSource source) pick;
  final void Function(String url) revokeObjectUrl;

  // Sem redimensionar: o redimensionamento criaria um segundo endereço que a
  // tela não alcança para revogar.
  static Future<XFile?> _pick(ImageSource source) =>
      ImagePicker().pickImage(source: source);

  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async {
    XFile? file;
    try {
      file = await pick(
        source == EvidenceCaptureSource.camera
            ? ImageSource.camera
            : ImageSource.gallery,
      );
    } catch (_) {
      return null;
    }
    if (file == null) return null;
    final url = file.path;
    try {
      final bytes = await file.readAsBytes();
      if (bytes.isEmpty) return null;
      if (bytes.length > evidenceMaxFileSizeBytes) {
        throw const EvidenceTooLargeException();
      }
      return EvidencePickerResult(
        fileName: 'foto',
        mimeType: 'image/jpeg',
        sizeBytes: bytes.length,
        captureSource: source,
        sha256: sha256.convert(bytes).toString(),
        bytes: bytes,
      );
    } finally {
      revokeObjectUrl(url);
    }
  }
}

/// Na web, nenhuma foto decodificada fica guardada depois que a tela sai.
void keepNoDecodedPhotos() => PaintingBinding.instance.imageCache
  ..maximumSize = 0
  ..clear();
