import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_document_picker.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:file_selector/file_selector.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('PDF do seletor preserva bytes, nome, tamanho e SHA', () async {
    final bytes = Uint8List.fromList('%PDF-1.7\n%%EOF'.codeUnits);
    final picker = EvidenceDocumentPicker(
      open: () async => XFile.fromData(bytes, name: 'documento.pdf'),
    );
    final result = (await picker.pickPdf())!;
    expect(result.mimeType, 'application/pdf');
    expect(result.fileName, 'documento.pdf');
    expect(result.bytes, bytes);
    expect(result.sizeBytes, bytes.length);
    expect(result.sha256, hasLength(64));
  });

  test('cancelar o seletor não produz evidência', () async {
    expect(
      await EvidenceDocumentPicker(open: () async => null).pickPdf(),
      isNull,
    );
  });

  test('PDF no limite de 10 MB passa; um byte acima é recusado', () async {
    Uint8List pdf(int length) =>
        Uint8List(length)..setAll(0, '%PDF-'.codeUnits);
    final limit = await EvidenceDocumentPicker(
      open: () async =>
          XFile.fromData(pdf(evidenceMaxFileSizeBytes), name: 'limite.pdf'),
    ).pickPdf();
    expect(limit!.sizeBytes, evidenceMaxFileSizeBytes);
    await expectLater(
      EvidenceDocumentPicker(
        open: () async => XFile.fromData(
          pdf(evidenceMaxFileSizeBytes + 1),
          name: 'grande.pdf',
        ),
      ).pickPdf(),
      throwsA(isA<EvidenceTooLargeException>()),
    );
  });

  test('arquivo sem conteúdo PDF é recusado', () async {
    await expectLater(
      EvidenceDocumentPicker(
        open: () async => XFile.fromData(
          Uint8List.fromList('outro'.codeUnits),
          name: 'documento.pdf',
        ),
      ).pickPdf(),
      throwsFormatException,
    );
  });

  test('codec PDF mantém client_action_id e metadados na retomada', () {
    final action = SyncAction(
      clientActionId: 'pdf-action',
      tenantId: 'tenant-local-only',
      type: EvidenceSyncActionTypes.workOrderPhoto,
      payload: const {
        'work_order_id': 'wo-1',
        'file_name': 'documento.pdf',
        'content_type': 'application/pdf',
        'size_bytes': 100,
      },
      status: SyncStatus.pending,
      createdAt: DateTime.utc(2026, 12, 30),
    );
    const codec = EvidenceSyncCodec(batchIdFactory: _batch);
    final first = codec.encodeRequest([action]);
    expect(codec.encodeRequest([action]), first);
    final encoded = (first['actions'] as List).single as Map;
    expect(encoded['client_evidence_id'], action.clientActionId);
    expect((encoded['payload'] as Map)['content_type'], 'application/pdf');
  });
  test(
    'PDF fica restrito à evidência avulsa, assinaturas continuam como imagem',
    () {
      for (final type in [
        EvidenceSyncActionTypes.workOrderSignature,
        EvidenceSyncActionTypes.fieldPhoto,
      ]) {
        final action = SyncAction(
          clientActionId: 'pdf-not-allowed',
          tenantId: 'tenant-local-only',
          type: type,
          payload: const {
            'work_order_id': 'wo-1',
            'file_name': 'documento.pdf',
            'content_type': 'application/pdf',
            'size_bytes': 100,
            'signer_name': 'Responsável',
          },
          status: SyncStatus.pending,
          createdAt: DateTime.utc(2026, 12, 30),
        );
        expect(
          () => const EvidenceSyncCodec().encodeRequest([action]),
          throwsArgumentError,
        );
      }
    },
  );
}

String _batch() => 'batch';
