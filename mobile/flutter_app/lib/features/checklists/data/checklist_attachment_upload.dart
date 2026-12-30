import 'dart:typed_data';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/evidence/evidence_blob_store.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/drift_checklist_local_store.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../domain/checklist_models.dart';
import '../domain/checklist_signature_answer.dart';
import 'checklist_local_store.dart';
import '../../../core/auth/session_http_client.dart';

// PR-B (D-CHK-DISPATCH-CREATE) — o BINÁRIO da foto de checklist NÃO cabe no JSON
// de sync: o `attachment.attach` é só o metadado/ordenação. O binário sobe pelo
// multipart POST /mobile/checklist-runs/:runId/attachments, contra o
// server_run_id baixado. Espelha EvidenceBinaryUploadService.

class ChecklistAttachmentUploadRequest {
  const ChecklistAttachmentUploadRequest({
    required this.runServerId,
    required this.componentId,
    required this.fileName,
    required this.mimeType,
    required this.bytes,
    this.metadata = const {},
    this.acknowledgementSignature = false,
  });

  /// server_run_id — o `:runId` do endpoint multipart.
  final String runServerId;
  final String componentId;
  final String fileName;
  final String mimeType;
  final Uint8List bytes;
  final Map<String, String> metadata;
  final bool acknowledgementSignature;
}

class ChecklistAttachmentUploadResponse {
  const ChecklistAttachmentUploadResponse({
    required this.attachmentId,
    required this.status,
    this.acceptedByLegacyServer = false,
  });

  final String attachmentId;

  /// Estado explícito do armazenamento, quando informado pelo servidor.
  final String status;
  final bool acceptedByLegacyServer;

  factory ChecklistAttachmentUploadResponse.fromBody(
    Object? body, {
    int? statusCode,
    ChecklistAttachmentUploadRequest? request,
  }) {
    final outer = _asMap(body);
    final data = _asMap(outer['data'] ?? outer);
    final id = (data['id'] as String?)?.trim();
    if (id == null || id.isEmpty) {
      throw const FormatException('Invalid checklist attachment response');
    }
    return ChecklistAttachmentUploadResponse(
      attachmentId: id,
      status: (data['status'] as String?)?.trim() ?? '',
      acceptedByLegacyServer:
          statusCode == 201 &&
          request != null &&
          !data.containsKey('status') &&
          data['runId'] == request.runServerId &&
          data['componentId'] == request.componentId,
    );
  }
}

abstract class ChecklistAttachmentUploadApi {
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  );
}

class PendingChecklistAttachmentUploadApi
    implements ChecklistAttachmentUploadApi {
  const PendingChecklistAttachmentUploadApi();

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) => Future.error(const ApiUnauthorizedError());
}

class DioChecklistAttachmentUploadApi implements ChecklistAttachmentUploadApi {
  const DioChecklistAttachmentUploadApi(this._client);

  final Dio _client;

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async {
    try {
      final form = FormData.fromMap({
        // O backend (busboy) exige o campo `componentId` + o arquivo `file`.
        'componentId': request.componentId,
        if (request.metadata.isNotEmpty)
          'metadata': jsonEncode(request.metadata),
        'file': MultipartFile.fromBytes(
          request.bytes,
          filename: request.fileName,
          contentType: DioMediaType.parse(request.mimeType),
        ),
      });
      final response = await _client.post(
        request.acknowledgementSignature
            ? '${ChecklistApiEndpoints.run(request.runServerId)}/acknowledgement-signature'
            : ChecklistApiEndpoints.attachments(request.runServerId),
        data: form,
        options: Options(contentType: 'multipart/form-data'),
      );
      return ChecklistAttachmentUploadResponse.fromBody(
        response.data,
        statusCode: response.statusCode,
        request: request,
      );
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }
}

class ChecklistAttachmentUploadResult {
  const ChecklistAttachmentUploadResult({
    required this.uploaded,
    required this.failed,
    required this.conflicts,
  });

  final List<MobileChecklistAttachmentMetadata> uploaded;
  final List<MobileChecklistAttachmentMetadata> failed;
  final List<MobileChecklistAttachmentMetadata> conflicts;
}

typedef ChecklistAttachmentOwnerCheck =
    bool Function(
      MobileChecklistRun run,
      MobileChecklistAttachmentMetadata attachment,
    );

class ChecklistAttachmentUploadService {
  const ChecklistAttachmentUploadService({
    required ChecklistLocalStore store,
    required EvidenceBlobStore blobStore,
    required ChecklistAttachmentUploadApi api,
    Future<ChecklistAttachmentOwnerCheck> Function(String tenantId)?
    loadOwnerCheck,
  }) : _store = store,
       _loadOwnerCheck = loadOwnerCheck,
       _blobStore = blobStore,
       _api = api;

  final ChecklistLocalStore _store;
  final EvidenceBlobStore _blobStore;
  final ChecklistAttachmentUploadApi _api;
  final Future<ChecklistAttachmentOwnerCheck> Function(String tenantId)?
  _loadOwnerCheck;

  Future<ChecklistAttachmentUploadResult> uploadTenant(String tenantId) async {
    final uploaded = <MobileChecklistAttachmentMetadata>[];
    final failed = <MobileChecklistAttachmentMetadata>[];
    final conflicts = <MobileChecklistAttachmentMetadata>[];

    final attachments = await _store.loadAttachmentsPendingUpload();
    final ownsAttachment = attachments.isEmpty
        ? null
        : await _loadOwnerCheck?.call(tenantId);
    for (final att in attachments) {
      final blobRef = att.localBlobRef;
      if (blobRef == null) continue;

      // Resolve a run (tenant + server_run_id). Sem server_run_id ainda não há
      // alvo de upload (o download vai carimbá-lo depois) → deixa pendente.
      final run = await _store.loadRun(att.runId);
      if (run == null || run.tenantId != tenantId) continue;
      if (ownsAttachment?.call(run, att) == false) continue;
      final runServerId = run.serverId?.trim();
      if (runServerId == null || runServerId.isEmpty) continue;

      final bytes = await _blobStore.load(blobRef);
      if (ownsAttachment?.call(run, att) == false) continue;
      if (bytes == null) {
        final next = att.copyWith(
          uploadStatus: SyncStatus.failed,
          uploadErrorCode: 'LOCAL_BLOB_MISSING',
        );
        await _store.saveAttachment(next);
        failed.add(next);
        continue;
      }

      try {
        final signature = MobileChecklistSignatureAnswer.tryDecode(
          run.answers[att.fieldId]?.textValue,
        );
        final acknowledgement = att.captureSource == 'acknowledgement_signature'
            ? await _store.loadAcknowledgement(att.runId)
            : null;
        if (att.captureSource == 'acknowledgement_signature' &&
            acknowledgement == null) {
          continue;
        }
        final response = await _api.upload(
          ChecklistAttachmentUploadRequest(
            runServerId: runServerId,
            componentId: att.fieldId,
            fileName: att.fileName,
            mimeType: att.mimeType,
            bytes: bytes,
            acknowledgementSignature: acknowledgement != null,
            metadata: acknowledgement != null
                ? {
                    'clientActionId': att.localId,
                    'signerName': acknowledgement.acknowledgedByName,
                    'signerRole': acknowledgement.acknowledgedByRole,
                  }
                : signature?.isSigned == true
                ? {
                    'signatureStatus': 'signed',
                    'signatureRole': signature!.role,
                    'signerName': signature.name,
                  }
                : const {},
          ),
        );
        if (ownsAttachment?.call(run, att) == false) break;
        final stored = _isStoredStatus(response.status);
        if (stored || response.acceptedByLegacyServer) {
          final next = att.copyWith(
            serverId: response.attachmentId,
            uploadStatus: SyncStatus.synced,
            uploadedAt: DateTime.now().toUtc(),
            clearUploadErrorCode: true,
            clearLocalBlobRef: stored,
          );
          await _store.saveAttachment(next);
          // O 201 legado confirma a criação do anexo. Só `stored` libera
          // a cópia local (§B-108).
          if (stored) await _blobStore.delete(blobRef);
          uploaded.add(next);
        } else {
          // rejected / scan_failed / pending_review → PRESERVA o blob (não apaga,
          // não limpa a ref) para não perder a foto. pending_review re-tenta;
          // rejected/scan_failed ficam visíveis para revisão. Espelha B-108.
          final next = att.copyWith(
            serverId: response.attachmentId,
            uploadStatus: response.status == 'pending_review'
                ? SyncStatus.pending
                : SyncStatus.failed,
            uploadErrorCode: _remoteUploadStatusCode(response.status),
          );
          await _store.saveAttachment(next);
          failed.add(next);
        }
      } on ApiReplayDeferredError {
        break;
      } on ApiConflictError {
        if (ownsAttachment?.call(run, att) == false) break;
        final next = att.copyWith(
          uploadStatus: SyncStatus.conflict,
          uploadErrorCode: 'UPLOAD_CONFLICT',
        );
        await _store.saveAttachment(next);
        conflicts.add(next);
      } on ApiError catch (error) {
        if (ownsAttachment?.call(run, att) == false) break;
        final next = att.copyWith(
          uploadStatus: SyncStatus.failed,
          uploadErrorCode: _uploadErrorCode(error),
        );
        await _store.saveAttachment(next);
        failed.add(next);
      } catch (_) {
        if (ownsAttachment?.call(run, att) == false) break;
        final next = att.copyWith(
          uploadStatus: SyncStatus.failed,
          uploadErrorCode: 'UPLOAD_FAILED',
        );
        await _store.saveAttachment(next);
        failed.add(next);
      }
    }

    return ChecklistAttachmentUploadResult(
      uploaded: uploaded,
      failed: failed,
      conflicts: conflicts,
    );
  }
}

// §B-108: só a confirmação explícita de armazenamento libera o blob local.
bool _isStoredStatus(String status) => status == 'stored';

String _remoteUploadStatusCode(String status) {
  return switch (status) {
    'rejected' => 'UPLOAD_REJECTED',
    'scan_failed' => 'SCAN_FAILED',
    'pending_review' => 'PENDING_REVIEW',
    _ => 'UPLOAD_FAILED',
  };
}

String _uploadErrorCode(ApiError error) {
  return switch (error) {
    ApiUnauthorizedError() => 'UNAUTHORIZED',
    ApiNetworkError() || ApiTimeoutError() => 'NETWORK_ERROR',
    ApiServerError(:final statusCode) when statusCode == 400 =>
      'UPLOAD_VALIDATION',
    ApiServerError(:final statusCode) when statusCode == 413 =>
      'FILE_TOO_LARGE',
    ApiServerError(:final statusCode) when statusCode == 422 =>
      'UPLOAD_REJECTED',
    _ => 'UPLOAD_FAILED',
  };
}

Map<String, dynamic> _asMap(Object? value) {
  if (value is Map<String, dynamic>) return value;
  if (value is Map) return Map<String, dynamic>.from(value);
  return const {};
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

final checklistAttachmentUploadApiProvider =
    Provider<ChecklistAttachmentUploadApi>((ref) {
      final config = ref.watch(authenticatedApiConfigProvider);
      if (config.accessToken == null) {
        return const PendingChecklistAttachmentUploadApi();
      }
      return DioChecklistAttachmentUploadApi(sessionHttpClient(ref, config));
    });

final checklistAttachmentUploadServiceProvider =
    Provider<ChecklistAttachmentUploadService>((ref) {
      final owner = ref.watch(currentSyncUserIdProvider);
      final sessionKey = ref.watch(sessionKeyProvider);
      final queue = ref.watch(syncQueueRepositoryProvider);
      return ChecklistAttachmentUploadService(
        store: DriftChecklistLocalStore(ref.watch(appDatabaseProvider)),
        blobStore: ref.watch(evidenceBlobStoreProvider),
        api: ref.watch(checklistAttachmentUploadApiProvider),
        loadOwnerCheck: (tenantId) async {
          if (owner == null || sessionKey == null) return (_, _) => false;
          final actions = await queue.actionsForTenant(tenantId);
          final authors = {
            for (final action in actions)
              if (action.type == ChecklistSyncActionTypes.attachmentAttach)
                if (action.payload['local_att_id'] case final String id)
                  id: action.userId,
            for (final action in actions)
              if (action.type == ChecklistSyncActionTypes.acknowledgementCreate)
                if (action.payload['local_signature_attachment_id']
                    case final String id)
                  id: action.userId,
          };
          return (run, attachment) {
            if (!ref.mounted ||
                ref.read(sessionKeyProvider) != sessionKey ||
                ref
                        .read(authStateProvider)
                        .asData
                        ?.value
                        .session
                        ?.user
                        .tenantId !=
                    tenantId) {
              return false;
            }
            // A ação registra quem anexou a foto, inclusive em vistoria
            // compartilhada. Registros antigos só têm o autor da vistoria.
            final author = authors.containsKey(attachment.localId)
                ? authors[attachment.localId]
                : run.executedByUserId;
            return author?.trim() == owner;
          };
        },
      );
    });

/// A ciência só segue depois de o cofre confirmar a assinatura desta vistoria.
Future<SyncAction?> prepareAcknowledgementSignatureAction(
  SyncAction action,
  ChecklistLocalStore store,
) async {
  final localId = action.payload['local_signature_attachment_id'];
  if (action.type != ChecklistSyncActionTypes.acknowledgementCreate ||
      localId == null) {
    return action;
  }
  final runId = action.payload['local_run_id'];
  final fieldId = action.payload['signature_field_id'];
  if (runId is! String || fieldId is! String) return null;
  final run = await store.loadRun(runId);
  if (run?.tenantId != action.tenantId) return null;
  final attachments = await store.loadAttachments(runId, fieldId);
  final signature = attachments
      .where((att) => att.localId == localId)
      .firstOrNull;
  if (signature?.captureSource != 'acknowledgement_signature' ||
      signature?.uploadStatus != SyncStatus.synced ||
      signature?.serverId == null) {
    return null;
  }
  return action.copyWith(
    payload: {
      ...action.payload,
      'signature_attachment_id': signature!.serverId,
    },
  );
}
