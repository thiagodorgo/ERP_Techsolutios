import 'dart:async';
import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload_gate.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter_test/flutter_test.dart';

const _tenant = 'org';
const _photoId = 'foto';
final _bytes = Uint8List.fromList([4, 2, 1]);
final _uploadedAt = DateTime.utc(2026, 12, 27, 12);

void main() {
  final stores = <String, WorkOrderLocalStore Function()>{
    'Drift': () {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      return DriftWorkOrderLocalStore(db);
    },
    'memória': InMemoryWorkOrderLocalStore.new,
  };

  for (final entry in stores.entries) {
    group(entry.key, () {
      late WorkOrderLocalStore store;
      late InMemoryEvidenceBlobStore blobs;
      late WorkOrderEvidence photo;

      setUp(() async {
        store = entry.value();
        blobs = InMemoryEvidenceBlobStore();
        photo = WorkOrderEvidence(
          localId: _photoId,
          serverId: 'evidencia-servidor',
          workOrderLocalId: 'os',
          tenantId: _tenant,
          fileName: 'foto.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: _bytes.length,
          captureSource: 'camera',
          checksum: 'checksum',
          syncStatus: SyncStatus.synced,
          createdAt: DateTime.utc(2026, 12, 27),
          localBlobRef: await blobs.save(_bytes, contentType: 'image/jpeg'),
        );
        await store.saveEvidence(photo);
      });

      EvidenceBinaryUploadService uploader({
        required bool allowed,
        Future<String?> Function(WorkOrderEvidence)? skipReason,
      }) => EvidenceBinaryUploadService(
        store: store,
        blobStore: blobs,
        api: const _StoredUploadApi(),
        canUpload: (_) async => allowed,
        skipReason: skipReason,
      );

      Future<WorkOrderEvidence> readPhoto() async =>
          (await store.findEvidence(_photoId))!;

      test('motivo atrasado preserva confirmação do uploader', () async {
        final started = Completer<void>();
        final reason = Completer<String?>();
        final skipped = uploader(
          allowed: false,
          skipReason: (_) {
            started.complete();
            return reason.future;
          },
        ).uploadTenant(_tenant);

        late WorkOrderEvidence confirmed;
        try {
          await started.future;
          final upload = await uploader(allowed: true).uploadTenant(_tenant);
          confirmed = upload.uploaded.single;
          expect(confirmed.uploadStatus, SyncStatus.synced);
          expect(confirmed.uploadedAt, _uploadedAt);
        } finally {
          reason.complete(photoWaitingRecord);
          await skipped;
        }

        final current = await readPhoto();
        expect(current.uploadStatus, SyncStatus.synced);
        expect(current.uploadedAt, _uploadedAt);
        expect(current.uploadErrorCode, isNull);
        expect(current.serverId, confirmed.serverId);
        expect(current.localBlobRef, confirmed.localBlobRef);
        expect(current.captureSource, confirmed.captureSource);
        expect(current.createdAt, confirmed.createdAt);
        expect(await blobs.load(photo.localBlobRef!), isNull);
      });

      test('motivo atrasado preserva nova referência ainda pendente', () async {
        final started = Completer<void>();
        final reason = Completer<String?>();
        final skipped = uploader(
          allowed: false,
          skipReason: (_) {
            started.complete();
            return reason.future;
          },
        ).uploadTenant(_tenant);

        late String newRef;
        try {
          await started.future;
          newRef = await blobs.save(_bytes, contentType: photo.mimeType);
          await store.saveEvidence(photo.copyWith(localBlobRef: newRef));
        } finally {
          reason.complete(photoWaitingRecord);
          await skipped;
        }

        final current = await readPhoto();
        expect(current.uploadStatus, SyncStatus.pending);
        expect(current.localBlobRef, newRef);
        expect(current.uploadErrorCode, isNull);
        expect(await blobs.load(newRef), _bytes);
      });

      test('motivo de espera preserva diagnóstico de blob ausente', () async {
        await blobs.delete(photo.localBlobRef!);
        final upload = await uploader(allowed: true).uploadTenant(_tenant);
        expect(upload.failed.single.uploadErrorCode, 'LOCAL_BLOB_MISSING');

        await uploader(
          allowed: false,
          skipReason: (_) async => photoWaitingRecord,
        ).uploadTenant(_tenant);

        final current = await readPhoto();
        expect(current.uploadStatus, SyncStatus.failed);
        expect(current.uploadErrorCode, 'LOCAL_BLOB_MISSING');
        expect(current.uploadedAt, isNull);
        expect(current.localBlobRef, photo.localBlobRef);
      });

      test(
        'foto pendente atual registra o motivo e conserva os bytes',
        () async {
          final result = await uploader(
            allowed: false,
            skipReason: (_) async => photoWaitingRecord,
          ).uploadTenant(_tenant);

          final current = await readPhoto();
          expect(result.uploaded, isEmpty);
          expect(current.uploadErrorCode, photoWaitingRecord);
          expect(current.uploadStatus, photo.uploadStatus);
          expect(current.syncStatus, photo.syncStatus);
          expect(current.serverId, photo.serverId);
          expect(current.uploadedAt, photo.uploadedAt);
          expect(current.captureSource, photo.captureSource);
          expect(current.localBlobRef, photo.localBlobRef);
          expect(await blobs.load(photo.localBlobRef!), _bytes);
        },
      );
    });
  }
}

class _StoredUploadApi implements EvidenceUploadApi {
  const _StoredUploadApi();

  @override
  Future<EvidenceUploadResponse> upload(EvidenceUploadRequest request) async =>
      EvidenceUploadResponse(
        evidenceId: request.evidenceId,
        fileId: 'arquivo-servidor',
        status: 'stored',
        sizeBytes: request.sizeBytes,
        contentType: request.contentType,
        sha256: request.sha256,
        uploadedAt: _uploadedAt,
      );
}
