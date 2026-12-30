import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:file_selector/file_selector.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'evidence_blob_store_contract.dart';
import 'evidence_picker.dart';

/// A seleção de documentos pertence somente à evidência avulsa da OS.
class EvidenceDocumentPicker {
  const EvidenceDocumentPicker({this.open = _open});

  final Future<XFile?> Function() open;

  static Future<XFile?> _open() => openFile(
    acceptedTypeGroups: const [
      XTypeGroup(
        label: 'PDF',
        extensions: ['pdf'],
        mimeTypes: ['application/pdf'],
        uniformTypeIdentifiers: ['com.adobe.pdf'],
      ),
    ],
  );

  Future<EvidencePickerResult?> pickPdf() async {
    final file = await open();
    if (file == null) return null;
    if (await file.length() > evidenceMaxFileSizeBytes) {
      throw const EvidenceTooLargeException();
    }
    final Uint8List bytes = await file.readAsBytes();
    if (bytes.length > evidenceMaxFileSizeBytes) {
      throw const EvidenceTooLargeException();
    }
    if (bytes.length < 5 || String.fromCharCodes(bytes.take(5)) != '%PDF-') {
      throw const FormatException('Escolha um arquivo PDF válido.');
    }
    return EvidencePickerResult(
      fileName: file.name.isEmpty ? 'documento.pdf' : file.name,
      mimeType: 'application/pdf',
      sizeBytes: bytes.length,
      captureSource: EvidenceCaptureSource.gallery,
      sha256: sha256.convert(bytes).toString(),
      bytes: bytes,
    );
  }
}

final evidenceDocumentPickerProvider = Provider<EvidenceDocumentPicker>(
  (ref) => const EvidenceDocumentPicker(),
);

Future<EvidencePickerResult?> pickWorkOrderEvidence(
  BuildContext context, {
  required EvidencePickerService images,
  required EvidenceDocumentPicker documents,
}) async {
  final source = await showModalBottomSheet<String>(
    context: context,
    builder: (sheet) => SafeArea(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final option in const [
            ('camera', Icons.camera_alt_outlined, 'Câmera'),
            ('gallery', Icons.photo_library_outlined, 'Galeria'),
            ('pdf', Icons.picture_as_pdf_outlined, 'Arquivo PDF (até 10 MB)'),
          ])
            ListTile(
              leading: Icon(option.$2),
              title: Text(option.$3),
              onTap: () => Navigator.of(sheet).pop(option.$1),
            ),
        ],
      ),
    ),
  );
  return switch (source) {
    'camera' => images.pickImage(EvidenceCaptureSource.camera),
    'gallery' => images.pickImage(EvidenceCaptureSource.gallery),
    'pdf' => documents.pickPdf(),
    _ => null,
  };
}
