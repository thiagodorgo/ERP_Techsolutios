import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:image_picker/image_picker.dart';

import 'evidence_blob_store_contract.dart';

enum EvidenceCaptureSource { camera, gallery }

class EvidencePickerResult {
  const EvidencePickerResult({
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
    required this.captureSource,
    this.sha256,
    this.bytes,
  });

  final String fileName;
  final String mimeType;
  final int sizeBytes;
  final EvidenceCaptureSource captureSource;
  final String? sha256;
  final Uint8List? bytes;
}

/// A foto escolhida passa de [evidenceMaxFileSizeBytes]: a tela precisa avisar.
class EvidenceTooLargeException implements Exception {
  const EvidenceTooLargeException();
}

/// O aviso mostrado quando a foto passa do limite.
const kEvidenceTooLargeMessage = 'Use foto JPG ou PNG de até 10 MB';

abstract class EvidencePickerService {
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source);
}

class ImagePickerEvidenceService implements EvidencePickerService {
  const ImagePickerEvidenceService({this.pick = _pick, this.onCameraBlocked});

  final Future<XFile?> Function(ImageSource source) pick;

  /// O aparelho recusou a câmera; para quem pediu a foto, é como desistir.
  final VoidCallback? onCameraBlocked;

  static Future<XFile?> _pick(ImageSource source) => ImagePicker().pickImage(
    source: source,
    maxWidth: 1920,
    maxHeight: 1920,
    imageQuality: 85,
  );

  @override
  Future<EvidencePickerResult?> pickImage(EvidenceCaptureSource source) async {
    final imageSource = source == EvidenceCaptureSource.camera
        ? ImageSource.camera
        : ImageSource.gallery;

    XFile? file;
    try {
      file = await pick(imageSource);
    } on PlatformException catch (error) {
      if (error.code.startsWith('camera_access_')) onCameraBlocked?.call();
      return null;
    } catch (_) {
      return null;
    }
    if (file == null) return null;

    final bytes = await file.readAsBytes();
    if (bytes.isEmpty) return null;
    if (bytes.length > evidenceMaxFileSizeBytes) {
      throw const EvidenceTooLargeException();
    }
    final name = file.name.isNotEmpty
        ? file.name
        : 'evidencia-${DateTime.now().millisecondsSinceEpoch}.jpg';

    return EvidencePickerResult(
      fileName: name,
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      captureSource: source,
      sha256: sha256.convert(bytes).toString(),
      bytes: bytes,
    );
  }
}

final evidencePickerProvider = Provider<EvidencePickerService>(
  (ref) => ImagePickerEvidenceService(
    onCameraBlocked: () => ref.read(cameraBlockedProvider.notifier).report(),
  ),
);

/// Cada recusa da câmera pelo aparelho soma um; o app mostra o aviso.
class CameraBlocked extends Notifier<int> {
  @override
  int build() => 0;
  void report() => state++;
}

final cameraBlockedProvider = NotifierProvider<CameraBlocked, int>(
  CameraBlocked.new,
);

Future<EvidenceCaptureSource?> showEvidenceSourcePicker(BuildContext context) =>
    showModalBottomSheet<EvidenceCaptureSource>(
      context: context,
      builder: (ctx) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined),
              title: const Text('Câmera'),
              onTap: () => Navigator.of(ctx).pop(EvidenceCaptureSource.camera),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Galeria'),
              onTap: () => Navigator.of(ctx).pop(EvidenceCaptureSource.gallery),
            ),
          ],
        ),
      ),
    );
