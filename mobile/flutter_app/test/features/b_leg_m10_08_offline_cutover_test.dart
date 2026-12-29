import 'dart:async';
import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:flutter_test/flutter_test.dart';

class _UploadApi implements ChecklistAttachmentUploadApi {
  _UploadApi(this.reply);

  final Object reply;
  final requests = <ChecklistAttachmentUploadRequest>[];

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async {
    requests.add(request);
    if (reply case final String status) {
      return ChecklistAttachmentUploadResponse(
        attachmentId: 'anexo-servidor',
        status: status,
      );
    }
    throw reply;
  }
}

void main() {
  group('M10-08 08c Flutter T-C07 · anexo de checklist', () {
    for (final (label, reply, expectedStatus) in [
      ('pending_review', 'pending_review', SyncStatus.pending),
      ('scan_failed', 'scan_failed', SyncStatus.failed),
      ('rejected', 'rejected', SyncStatus.failed),
      ('erro', const ApiNetworkError(), SyncStatus.failed),
      ('timeout', TimeoutException('sem recibo'), SyncStatus.failed),
      ('stored', 'stored', SyncStatus.synced),
      ('uploaded', 'uploaded', SyncStatus.failed),
    ]) {
      test('$label mantém a foto até a confirmação definitiva', () async {
        const tenant = 'organizacao-sintetica';
        final store = InMemoryChecklistLocalStore();
        final blobs = InMemoryEvidenceBlobStore();
        final api = _UploadApi(reply);
        final service = ChecklistAttachmentUploadService(
          store: store,
          blobStore: blobs,
          api: api,
        );
        await store.saveRun(
          MobileChecklistRun(
            localId: 'vistoria-local',
            serverId: 'vistoria-servidor',
            tenantId: tenant,
            checklistId: 'modelo',
            workOrderId: 'ordem',
            schemaVersion: '1',
            status: MobileChecklistRunStatus.inProgress,
            executedByUserId: 'usuario',
            startedAt: DateTime.utc(2026, 12, 28),
            syncStatus: SyncStatus.synced,
            answers: const {},
          ),
        );

        final bytes = Uint8List.fromList([1, 2, 3]);
        final blobRef = await blobs.save(bytes, contentType: 'image/jpeg');
        await store.saveAttachment(
          MobileChecklistAttachmentMetadata(
            localId: 'anexo-local',
            runId: 'vistoria-local',
            fieldId: 'foto',
            fileName: 'foto.jpg',
            mimeType: 'image/jpeg',
            sizeBytes: bytes.length,
            syncStatus: SyncStatus.synced,
            localBlobRef: blobRef,
          ),
        );

        final outcome = await service.uploadTenant(tenant);
        final saved = (await store.loadAttachments(
          'vistoria-local',
          'foto',
        )).single;
        final request = api.requests.single;
        expect(request.runServerId, 'vistoria-servidor');
        expect(request.bytes, bytes);
        expect(saved.uploadStatus, expectedStatus);
        if (expectedStatus == SyncStatus.synced) {
          expect(outcome.uploaded.single.localId, saved.localId);
          expect(outcome.failed, isEmpty);
          expect(saved.serverId, 'anexo-servidor');
          expect(saved.localBlobRef, isNull);
          expect(await blobs.load(blobRef), isNull);
        } else {
          expect(outcome.uploaded, isEmpty);
          expect(outcome.failed.single.localId, saved.localId);
          expect(saved.localBlobRef, blobRef);
          expect(await blobs.load(blobRef), bytes);
          if (label == 'uploaded') {
            expect(saved.serverId, 'anexo-servidor');
            expect(saved.uploadedAt, isNull);
            final retry = await service.uploadTenant(tenant);
            expect(retry.uploaded, isEmpty);
            expect(api.requests, hasLength(2));
            expect(api.requests.last.bytes, bytes);
            expect(retry.failed.single.localBlobRef, blobRef);
            expect(await blobs.load(blobRef), bytes);
          }
        }
      });
    }
  });
}
