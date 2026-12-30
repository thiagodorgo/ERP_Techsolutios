import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/network/api_error.dart';
import '../domain/repair_photo_models.dart';
import 'repair_photos_api.dart';
import 'repair_photos_repository.dart';

// B-RAP-REPARO-REAPRESENTACAO (F3, só dados) — o ciclo de envio offline das
// fotos de reparo. Espelha `ChecklistAttachmentUploadService.uploadTenant`
// (`checklist_attachment_upload.dart:129-305`) e `YardEntryPhotoService._uploadAll`.
// Regra que não se quebra: o arquivo do aparelho só é apagado quando o
// servidor responde `stored`. Recusa, conflito, erro e tempo esgotado
// preservam o blob e ficam visíveis.

class RepairPhotoSyncService {
  RepairPhotoSyncService({required RepairPhotosRepository repository})
    : _repository = repository;

  static const _attemptsThatWakeSync = 5;

  final RepairPhotosRepository _repository;

  Future<void>? _running;

  /// Há foto que justifica uma passada automática?
  Future<bool> hasPendingUpload(String tenantId) async {
    if (!_repository.live || _repository.owner!.tenantId != tenantId) {
      return false;
    }
    final drafts = await _repository.draftsWithFile();
    return drafts.any(
      (draft) =>
          draft.status == RepairPhotoStatus.stored ||
          (draft.status.retriesAlone && draft.attempts < _attemptsThatWakeSync),
    );
  }

  /// Quantas fotos desta pessoa, nesta organização, faltam sair do aparelho.
  Future<int> pendingCount(String tenantId) =>
      _repository.pendingCount(tenantId);

  /// Envia o que está na fila desta organização e deste usuário. Uma passada
  /// por vez: a segunda chamada espera a primeira e envia o que sobrou.
  Future<void> uploadTenant(String tenantId) async {
    while (_running != null) {
      await _running;
    }
    if (!_repository.live || _repository.owner!.tenantId != tenantId) return;
    final done = Completer<void>();
    _running = done.future;
    try {
      await _uploadAll();
    } finally {
      _running = null;
      done.complete();
    }
  }

  Future<void> _uploadAll() async {
    for (final draft in await _repository.draftsWithFile()) {
      if (!_repository.live) return;
      final blobRef = draft.localBlobRef;
      if (blobRef == null) continue;
      if (draft.status == RepairPhotoStatus.stored) {
        // O app fechou entre a confirmação e a limpeza: termina a limpeza.
        await _discardFile(draft, blobRef);
        continue;
      }
      if (!draft.status.retriesAlone) continue;

      RepairPhotoStatus next;
      var stop = false;
      try {
        final bytes = await _repository.blobStore.load(blobRef);
        if (!_repository.live) return;
        if (bytes == null) {
          next = RepairPhotoStatus.fileMissing;
        } else {
          final response = await _repository.api.upload(
            RepairPhotoUploadRequest(
              processId: draft.processId,
              presentationId: draft.presentationId,
              clientActionId: draft.clientActionId,
              position: draft.position,
              fileName: draft.fileName,
              mimeType: draft.mimeType,
              bytes: bytes,
            ),
          );
          next = _statusOf(response.status);
        }
      } on ApiReplayDeferredError {
        return; // o pedido nem saiu do aparelho: nada muda
      } on ApiForbiddenError {
        next = RepairPhotoStatus.forbidden;
      } on ApiUnauthorizedError {
        return; // sessão encerrada: a foto espera o próximo login desta pessoa
      } on ApiNetworkError {
        next = draft.status; // sem conexão: continua aguardando
        stop = true;
      } on ApiConflictError {
        next = RepairPhotoStatus.conflict;
      } on ApiServerError catch (error) {
        next = _statusOfServerError(error.statusCode);
      } on ApiTimeoutError {
        next = RepairPhotoStatus.failed; // tempo esgotado: preserva e retenta
      } catch (_) {
        next = RepairPhotoStatus.failed;
      }
      // A resposta chegou a outra sessão: a foto fica como estava, e o reenvio
      // com a mesma chave recebe a mesma resposta.
      if (!_repository.live) return;
      final saved = draft.copyWith(status: next, attempts: draft.attempts + 1);
      await _repository.store.update(saved);
      if (next == RepairPhotoStatus.stored) {
        await _discardFile(saved, blobRef);
      }
      if (stop) return;
    }
  }

  RepairPhotoStatus _statusOf(String status) {
    if (status == 'stored') return RepairPhotoStatus.stored;
    return switch (status) {
      'pending_review' => RepairPhotoStatus.pendingReview,
      'scan_failed' => RepairPhotoStatus.scanFailed,
      'rejected' || 'invalidated' => RepairPhotoStatus.rejected,
      _ => RepairPhotoStatus.failed,
    };
  }

  /// A recusa por HTTP também conserva o blob e fica visível.
  RepairPhotoStatus _statusOfServerError(int statusCode) =>
      switch (statusCode) {
        // Portão de verificação indisponível: tenta de novo sozinha.
        503 => RepairPhotoStatus.scanFailed,
        // Demais 5xx: falha transitória.
        >= 500 => RepairPhotoStatus.failed,
        // 400/404/422: recusa definitiva, a pessoa resolve.
        _ => RepairPhotoStatus.rejected,
      };

  Future<void> _discardFile(RepairPhotoDraft draft, String blobRef) async {
    try {
      await _repository.blobStore.delete(blobRef);
    } catch (_) {
      return; // a referência fica, e a próxima passada tenta de novo
    }
    await _repository.store.update(draft.copyWith(clearLocalBlobRef: true));
  }
}

final repairPhotoSyncServiceProvider = Provider<RepairPhotoSyncService>((ref) {
  return RepairPhotoSyncService(
    repository: ref.watch(repairPhotosRepositoryProvider),
  );
});
