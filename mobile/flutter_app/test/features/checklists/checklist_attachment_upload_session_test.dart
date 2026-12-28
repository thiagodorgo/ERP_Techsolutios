import 'dart:async';
import 'dart:typed_data';

import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:flutter_test/flutter_test.dart';

const _tenantId = 'tenant-vistoria';
const _runId = 'vistoria-local';
const _serverRunId = 'vistoria-remota';

const _stored = ChecklistAttachmentUploadResponse(
  attachmentId: 'anexo-remoto',
  status: 'stored',
);

class _UploadApi implements ChecklistAttachmentUploadApi {
  final firstStarted = Completer<void>();
  final firstResponse = Completer<ChecklistAttachmentUploadResponse>();
  final requests = <ChecklistAttachmentUploadRequest>[];

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async {
    requests.add(request);
    if (requests.length == 1) {
      firstStarted.complete();
      return firstResponse.future;
    }
    return _stored;
  }
}

class _ChecklistStore extends InMemoryChecklistLocalStore {
  void Function()? onFirstConfirmation;

  @override
  Future<void> saveAttachment(MobileChecklistAttachmentMetadata att) async {
    await super.saveAttachment(att);
    if (att.fieldId == 'campo-1' && att.uploadStatus == SyncStatus.synced) {
      onFirstConfirmation?.call();
    }
  }
}

void main() {
  group('T-AS-01 · sessão do upload binário da vistoria', () {
    late _ChecklistStore store;
    late InMemoryEvidenceBlobStore blobs;
    late _UploadApi api;
    late ChecklistAttachmentUploadService service;
    late List<MobileChecklistAttachmentMetadata> originalAttachments;
    Object? session;

    Future<MobileChecklistAttachmentMetadata> readAttachment(
      MobileChecklistAttachmentMetadata attachment,
    ) async {
      return (await store.loadAttachments(_runId, attachment.fieldId)).single;
    }

    setUp(() async {
      session = Object();
      store = _ChecklistStore();
      blobs = InMemoryEvidenceBlobStore();
      api = _UploadApi();
      service = ChecklistAttachmentUploadService(
        store: store,
        blobStore: blobs,
        api: api,
        loadOwnerCheck: (_) async {
          final startedSession = session;
          return (_, _) => startedSession != null && session == startedSession;
        },
      );
      await store.saveRun(
        MobileChecklistRun(
          localId: _runId,
          serverId: _serverRunId,
          tenantId: _tenantId,
          checklistId: 'modelo',
          workOrderId: 'os',
          schemaVersion: '1',
          status: MobileChecklistRunStatus.inProgress,
          executedByUserId: 'usuario',
          startedAt: DateTime.utc(2026, 12, 28),
          syncStatus: SyncStatus.synced,
          answers: const {},
        ),
      );
      originalAttachments = [];
      for (final number in [1, 2]) {
        final bytes = Uint8List.fromList([number, 37]);
        final blobRef = await blobs.save(bytes, contentType: 'image/jpeg');
        final attachment = MobileChecklistAttachmentMetadata(
          localId: 'anexo-$number',
          runId: _runId,
          fieldId: 'campo-$number',
          fileName: 'foto-$number.jpg',
          mimeType: 'image/jpeg',
          sizeBytes: bytes.length,
          syncStatus: SyncStatus.synced,
          localBlobRef: blobRef,
        );
        await store.saveAttachment(attachment);
        originalAttachments.add(attachment);
      }
    });

    for (final outcome in <(String, Object?)>[
      ('stored', null),
      ('erro de rede', const ApiNetworkError()),
      ('conflito', const ApiConflictError()),
      ('erro inesperado', const FormatException('resposta inválida')),
    ]) {
      final (name, error) = outcome;
      test(
        '$name tardio preserva os dois pendentes e interrompe o passe',
        () async {
          final pass = service.uploadTenant(_tenantId);
          await api.firstStarted.future;
          session = null;
          if (error == null) {
            api.firstResponse.complete(_stored);
          } else {
            api.firstResponse.completeError(error);
          }
          final result = await pass;

          expect(api.requests.map((request) => request.componentId), [
            'campo-1',
          ]);
          for (final (index, original) in originalAttachments.indexed) {
            final local = await readAttachment(original);
            expect(
              local.uploadStatus,
              SyncStatus.pending,
              reason: original.localId,
            );
            expect(local.localId, original.localId);
            expect(local.localBlobRef, original.localBlobRef);
            expect(local.serverId, isNull);
            expect(local.uploadErrorCode, isNull);
            expect(await blobs.load(original.localBlobRef!), [index + 1, 37]);
          }
          expect(result.uploaded, isEmpty);
          expect(result.failed, isEmpty);
          expect(result.conflicts, isEmpty);

          session = Object();
          final retry = await service.uploadTenant(_tenantId);
          expect(retry.uploaded.map((attachment) => attachment.localId), [
            'anexo-1',
            'anexo-2',
          ]);
          expect(api.requests.map((request) => request.componentId), [
            'campo-1',
            'campo-1',
            'campo-2',
          ]);
          final first = api.requests.first;
          final repeated = api.requests[1];
          expect(repeated.runServerId, first.runServerId);
          expect(repeated.fileName, first.fileName);
          expect(repeated.bytes, first.bytes);
        },
      );
    }

    test('sessão viva grava stored e descarta os bytes', () async {
      final pass = service.uploadTenant(_tenantId);
      await api.firstStarted.future;
      api.firstResponse.complete(_stored);
      final result = await pass;

      expect(result.uploaded.map((attachment) => attachment.localId), [
        'anexo-1',
        'anexo-2',
      ]);
      for (final original in originalAttachments) {
        final local = await readAttachment(original);
        expect(local.uploadStatus, SyncStatus.synced);
        expect(local.serverId, _stored.attachmentId);
        expect(local.localBlobRef, isNull);
        expect(await blobs.load(original.localBlobRef!), isNull);
      }
    });

    test(
      'sessão encerrada na confirmação termina a limpeza já autorizada',
      () async {
        store.onFirstConfirmation = () => session = null;
        final pass = service.uploadTenant(_tenantId);
        await api.firstStarted.future;
        api.firstResponse.complete(_stored);
        final result = await pass;

        final [first, second] = originalAttachments;
        expect(result.uploaded.map((attachment) => attachment.localId), [
          first.localId,
        ]);
        expect(api.requests.map((request) => request.componentId), [
          first.fieldId,
        ]);
        final confirmed = await readAttachment(first);
        expect(confirmed.serverId, _stored.attachmentId);
        expect(confirmed.uploadStatus, SyncStatus.synced);
        expect(confirmed.localBlobRef, isNull);
        expect(await blobs.load(first.localBlobRef!), isNull);
        expect(await readAttachment(second), same(second));
        expect(await blobs.load(second.localBlobRef!), [2, 37]);
      },
    );
  });
}
