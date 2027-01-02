import 'dart:async';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/evidence/evidence_blob_store.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/drift_yard_entry_photo_store.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../../../core/sync/sync_providers.dart';
import '../domain/yard_entry_photo.dart';
import 'checklist_remote_api.dart';
import 'checklist_repository.dart' show checklistRemoteApiProvider;
import 'yard_entry_photo_store.dart';

// B-FECHA-VISTORIA-FOTOS (F3a) — o envio das fotos da ENTRADA por posição.
// Regra que não se quebra: o arquivo do aparelho só é apagado quando o servidor
// responde que gravou. Recusa, conflito, erro e tempo esgotado preservam.

/// O servidor respondeu, e a resposta não é a gravação da foto.
class YardEntryPhotoRefusal implements Exception {
  const YardEntryPhotoRefusal(this.statusCode, [this.reason]);

  final int statusCode;
  final String? reason;
}

/// O que o servidor tem da vistoria de recepção.
typedef YardInspectionPhotos = ({bool exists, Set<String> storedPositions});

abstract class YardEntryPhotoApi {
  Future<YardInspectionPhotos> fetchInspection(String processId);

  /// Abre a vistoria de recepção que ainda não existe. Nunca altera uma que já
  /// exista.
  Future<void> openInspection(String processId, DateTime inspectedAt);

  /// Envia a foto e devolve a situação que o servidor deu a ela.
  Future<String> upload(YardEntryPhotoDraft draft, Uint8List bytes);
}

class PendingYardEntryPhotoApi implements YardEntryPhotoApi {
  const PendingYardEntryPhotoApi();

  @override
  Future<YardInspectionPhotos> fetchInspection(String processId) =>
      Future.error(const ApiUnauthorizedError());

  @override
  Future<void> openInspection(String processId, DateTime inspectedAt) =>
      Future.error(const ApiUnauthorizedError());

  @override
  Future<String> upload(YardEntryPhotoDraft draft, Uint8List bytes) =>
      Future.error(const ApiUnauthorizedError());
}

class DioYardEntryPhotoApi implements YardEntryPhotoApi {
  const DioYardEntryPhotoApi(this._client);

  final Dio _client;

  /// Nunca é a revisão de um rascunho: se outra pessoa abriu a vistoria no
  /// meio-tempo, o servidor recusa e o que ela gravou fica como está.
  static const _noDraftKnown = 'none';

  @override
  Future<YardInspectionPhotos> fetchInspection(String processId) async {
    try {
      final response = await _client.get(
        YardEntryPhotoApiEndpoints.inspection(processId),
      );
      final photos = _asMap(response.data)['photos'];
      return (
        exists: true,
        storedPositions: {
          if (photos is List)
            for (final photo in photos.map(_asMap))
              if (photo['stage'] == kYardEntryPhotoStage &&
                  photo['status'] == _kStoredOnServer)
                if (photo['position'] case final String position) position,
        },
      );
    } on DioException catch (error) {
      final failure = _failureOf(error);
      if (failure case YardEntryPhotoRefusal(
        statusCode: 404,
        reason: 'inspection_not_found',
      )) {
        return (exists: false, storedPositions: const <String>{});
      }
      throw failure;
    }
  }

  @override
  Future<void> openInspection(String processId, DateTime inspectedAt) async {
    try {
      await _client.put(
        YardEntryPhotoApiEndpoints.inspection(processId),
        data: {
          'inspected_at': inspectedAt.toUtc().toIso8601String(),
          'expected_draft_revision': _noDraftKnown,
        },
      );
    } on DioException catch (error) {
      throw _failureOf(error);
    }
  }

  @override
  Future<String> upload(YardEntryPhotoDraft draft, Uint8List bytes) async {
    try {
      final response = await _client.post(
        YardEntryPhotoApiEndpoints.photos(draft.processId),
        data: FormData.fromMap({
          'stage': kYardEntryPhotoStage,
          'position': draft.position,
          'client_action_id': draft.clientActionId,
          'file': MultipartFile.fromBytes(
            bytes,
            filename: draft.fileName,
            contentType: DioMediaType.parse(draft.mimeType),
          ),
        }),
        // Sem prazo, uma conexão que morreu prenderia a fila inteira.
        options: Options(
          contentType: 'multipart/form-data',
          sendTimeout: const Duration(minutes: 2),
        ),
      );
      final body = _asMap(response.data);
      final status = _asMap(body['data'] ?? body)['status'];
      if (status is! String) {
        throw const FormatException('Resposta sem a situação da foto.');
      }
      return status.trim();
    } on DioException catch (error) {
      throw _failureOf(error);
    }
  }

  /// Sessão e rede seguem o mapa do app; as outras recusas levam o motivo, que
  /// separa "falta a vistoria" de "a foto conflita".
  Exception _failureOf(DioException error) {
    final mapped = mapDioError(error);
    final code = error.response?.statusCode;
    final decided =
        mapped is ApiConflictError ||
        (mapped is ApiServerError && code != null);
    if (!decided) return mapped;
    final reason = _asMap(_asMap(error.response?.data)['error'])['reason'];
    return YardEntryPhotoRefusal(code!, reason is String ? reason : null);
  }
}

const _kStoredOnServer = 'stored';

class YardEntryPhotoService {
  YardEntryPhotoService({
    required YardEntryPhotoStore store,
    required EvidenceBlobStore blobStore,
    required YardEntryPhotoApi api,
    required YardPhotoOwner? owner,
    required bool Function() isCurrentSession,
    ChecklistRemoteApi? checklistApi,
    DateTime Function()? clock,
    Uuid uuid = const Uuid(),
  }) : _store = store,
       _blobStore = blobStore,
       _api = api,
       _owner = owner,
       _isCurrentSession = isCurrentSession,
       _checklistApi = checklistApi,
       _clock = clock ?? DateTime.now,
       _uuid = uuid;

  /// Depois disto a foto continua na fila, com tentativas mais espaçadas: ao
  /// abrir o app, ao voltar, com a rede de volta e a cada poucos minutos.
  static const _attemptsThatWakeSync = 5;

  /// Falhas de conexão seguidas que encerram a passada: uma só pode ser da foto.
  static const _failuresThatStop = 2;

  final YardEntryPhotoStore _store;
  final EvidenceBlobStore _blobStore;
  final YardEntryPhotoApi _api;
  final YardPhotoOwner? _owner;
  final bool Function() _isCurrentSession;
  final ChecklistRemoteApi? _checklistApi;
  final DateTime Function() _clock;
  final Uuid _uuid;

  Future<void>? _running;

  /// As fotos que ESTE processo está gravando agora. Uma linha "guardando" fora
  /// daqui é de uma captura que o fechamento do app cortou.
  static final _capturing = <String>{};

  final _changes = StreamController<void>.broadcast();

  /// Avisa que a fila mudou, para as contagens "a enviar" relerem.
  Stream<void> get changes => _changes.stream;

  void dispose() => unawaited(_changes.close());

  void _changed() {
    if (!_changes.isClosed) _changes.add(null);
  }

  /// A fila é de quem abriu a sessão, e só enquanto ela for a sessão viva.
  bool get _live => _owner != null && _isCurrentSession();

  Future<YardEntryPhotoPlan?> loadPlan(String processId) async =>
      _live ? _store.loadPlan(_owner!, processId) : null;

  Future<List<YardEntryPhotoDraft>> loadDrafts(String processId) async {
    if (!_live) return const [];
    await _recoverInterrupted();
    return _store.loadForProcess(_owner!, processId);
  }

  /// Quantas fotos desta pessoa, nesta organização, faltam sair do aparelho.
  Future<int> pendingCount(String tenantId) async {
    if (!_live || _owner!.tenantId != tenantId) return 0;
    await _recoverInterrupted();
    return (await _store.loadWithFile(
      _owner,
    )).where((draft) => draft.status.awaitsSend).length;
  }

  /// O app fechou no meio de uma captura: com o arquivo inteiro no aparelho, a
  /// foto entra na fila; sem ele, a posição pede outra foto.
  Future<void> _recoverInterrupted() async {
    for (final draft in await _store.loadWithFile(_owner!)) {
      if (draft.status != YardEntryPhotoStatus.saving ||
          _capturing.contains(draft.clientActionId)) {
        continue;
      }
      final bytes = await _blobStore.load(draft.localBlobRef!);
      await _store.update(
        draft.copyWith(
          status: bytes == null
              ? YardEntryPhotoStatus.fileMissing
              : YardEntryPhotoStatus.pending,
        ),
      );
    }
  }

  /// Busca as posições pedidas e as que o servidor já tem, e guarda no aparelho.
  Future<void> refreshPlan(String processId) async {
    final api = _checklistApi;
    if (!_live || api is! YardChecklistRemoteApi) {
      throw const ApiNetworkError();
    }
    final available = await (api as YardChecklistRemoteApi)
        .fetchYardAvailability(processId);
    final inspection = await _api.fetchInspection(processId);
    if (!_live) return;
    final known = await _store.loadPlan(_owner!, processId);
    await _store.savePlan(
      _owner,
      processId,
      YardEntryPhotoPlan(
        requirements: available.photoRequirements ?? known?.requirements ?? [],
        storedPositions: inspection.storedPositions,
        fetchedAt: _clock().toUtc(),
      ),
    );
  }

  /// Guarda a foto no aparelho. Refazer a posição cria outra foto; a anterior
  /// que ainda não subiu continua guardada e também sobe.
  ///
  /// A linha da fila vem ANTES do arquivo, já com o nome dele: se o app fechar
  /// entre as duas gravações, [_recoverInterrupted] acha a foto e o dono dela.
  Future<void> capture({
    required String processId,
    required String position,
    required EvidencePickerResult picked,
  }) async {
    final bytes = picked.bytes;
    if (!_live) throw StateError(kSessionChangedMessage);
    if (bytes == null) throw ArgumentError('Foto sem conteúdo.');
    final draft = YardEntryPhotoDraft(
      owner: _owner!,
      processId: processId,
      clientActionId: _uuid.v4(),
      position: position,
      fileName: picked.fileName,
      mimeType: picked.mimeType,
      sizeBytes: picked.sizeBytes,
      sha256: picked.sha256 ?? '',
      capturedAt: _clock().toUtc(),
      localBlobRef: newEvidenceBlobRef(_uuid),
      status: YardEntryPhotoStatus.saving,
    );
    _capturing.add(draft.clientActionId);
    try {
      await _store.add(draft);
      await _blobStore.save(
        bytes,
        contentType: picked.mimeType,
        ref: draft.localBlobRef,
      );
      await _store.update(draft.copyWith(status: YardEntryPhotoStatus.pending));
    } finally {
      _capturing.remove(draft.clientActionId);
      _changed();
    }
  }

  /// "Tentar de novo": a mesma foto, com a mesma chave.
  Future<void> retry(YardEntryPhotoDraft draft) async {
    if (!_live || draft.owner != _owner || !draft.status.canRetryByHand) return;
    await _store.update(draft.copyWith(status: YardEntryPhotoStatus.pending));
    _changed();
  }

  /// Há foto que justifica uma passada automática? [tired] inclui as que já
  /// falharam várias vezes.
  Future<bool> hasPendingUpload(String tenantId, {bool tired = false}) async {
    if (!_live || _owner!.tenantId != tenantId) return false;
    await _recoverInterrupted();
    return (await _store.loadWithFile(_owner)).any(
      (draft) =>
          draft.status == YardEntryPhotoStatus.stored ||
          (draft.status.retriesAlone &&
              (tired || draft.attempts < _attemptsThatWakeSync)),
    );
  }

  /// Envia o que está na fila desta organização e deste usuário. Uma passada
  /// por vez: a segunda chamada espera a primeira e envia o que sobrou.
  /// [shouldStop] é lido antes de cada foto.
  Future<void> uploadTenant(
    String tenantId, {
    bool Function()? shouldStop,
  }) async {
    while (_running != null) {
      await _running;
    }
    if (!_live || _owner!.tenantId != tenantId) return;
    final done = Completer<void>();
    _running = done.future;
    try {
      await _uploadAll(shouldStop ?? () => false);
    } finally {
      _running = null;
      done.complete();
      _changed();
    }
  }

  Future<void> _uploadAll(bool Function() shouldStop) async {
    // Por processo: nulo = a vistoria existe; senão, a situação das fotos dele.
    final inspections = <String, YardEntryPhotoStatus?>{};
    final tried = <String>{};
    var failures = 0;
    await _recoverInterrupted();

    // Relê a fila a cada foto: a que foi tirada durante o envio também sai.
    Future<YardEntryPhotoDraft?> nextDraft() async {
      for (final draft in await _store.loadWithFile(_owner!)) {
        if (draft.status != YardEntryPhotoStatus.saving &&
            tried.add(draft.clientActionId)) {
          return draft;
        }
      }
      return null;
    }

    for (
      var draft = await nextDraft();
      draft != null;
      draft = await nextDraft()
    ) {
      if (!_live || shouldStop()) return;
      final blobRef = draft.localBlobRef;
      if (blobRef == null) continue;
      if (draft.status == YardEntryPhotoStatus.stored) {
        // O app fechou entre a confirmação e a limpeza: termina a limpeza.
        await _discardFile(draft, blobRef);
        continue;
      }
      if (!draft.status.retriesAlone) continue;

      YardEntryPhotoStatus next;
      var disconnected = false;
      try {
        final bytes = await _blobStore.load(blobRef);
        if (bytes == null) {
          next = YardEntryPhotoStatus.fileMissing;
        } else {
          if (!inspections.containsKey(draft.processId)) {
            inspections[draft.processId] = await _ensureInspection(draft);
          }
          final blocked = inspections[draft.processId];
          if (!_live) return;
          next = blocked ?? _statusOf(await _api.upload(draft, bytes));
        }
      } on ApiReplayDeferredError {
        return; // o pedido nem saiu do aparelho: nada muda
      } on ApiForbiddenError {
        next = YardEntryPhotoStatus.forbidden;
      } on ApiUnauthorizedError {
        return; // sessão encerrada: a foto espera o próximo login desta pessoa
      } on ApiNetworkError {
        next = draft.status; // sem conexão: continua aguardando
        disconnected = true;
      } on ApiTimeoutError {
        next = YardEntryPhotoStatus.failed;
        disconnected = true;
      } on YardEntryPhotoRefusal catch (refusal) {
        next = _statusOfRefusal(refusal);
      } catch (_) {
        next = YardEntryPhotoStatus.failed;
      }
      // A resposta chegou a outra sessão: a foto fica como estava, e o reenvio
      // com a mesma chave recebe a mesma resposta.
      if (!_live) return;
      final saved = draft.copyWith(status: next, attempts: draft.attempts + 1);
      await _store.update(saved);
      if (next == YardEntryPhotoStatus.stored) {
        await _discardFile(saved, blobRef);
      }
      _changed();
      failures = disconnected ? failures + 1 : 0;
      if (failures == _failuresThatStop) return;
    }
  }

  /// A foto só entra com a vistoria de recepção aberta. Nulo: está aberta.
  Future<YardEntryPhotoStatus?> _ensureInspection(
    YardEntryPhotoDraft draft,
  ) async {
    if ((await _api.fetchInspection(draft.processId)).exists) return null;
    if (!_live) return YardEntryPhotoStatus.waitingInspection;
    try {
      await _api.openInspection(draft.processId, draft.capturedAt);
      return null;
    } on YardEntryPhotoRefusal catch (refusal) {
      if (refusal.statusCode != 409) rethrow;
      // Outra pessoa abriu no meio-tempo: a vistoria dela é a que vale.
      return (await _api.fetchInspection(draft.processId)).exists
          ? null
          : YardEntryPhotoStatus.waitingInspection;
    }
  }

  Future<void> _discardFile(YardEntryPhotoDraft draft, String blobRef) async {
    try {
      await _blobStore.delete(blobRef);
    } catch (_) {
      return; // a referência fica, e a próxima passada tenta de novo
    }
    await _store.update(draft.copyWith(clearLocalBlobRef: true));
  }
}

YardEntryPhotoStatus _statusOf(String status) {
  if (status == 'stored') return YardEntryPhotoStatus.stored;
  return switch (status) {
    'pending_review' => YardEntryPhotoStatus.pendingReview,
    'scan_failed' => YardEntryPhotoStatus.scanFailed,
    'rejected' || 'invalidated' => YardEntryPhotoStatus.rejected,
    _ => YardEntryPhotoStatus.failed,
  };
}

YardEntryPhotoStatus _statusOfRefusal(YardEntryPhotoRefusal refusal) =>
    switch (refusal) {
      YardEntryPhotoRefusal(statusCode: 409, reason: 'inspection_required') =>
        YardEntryPhotoStatus.waitingInspection,
      YardEntryPhotoRefusal(statusCode: 409) => YardEntryPhotoStatus.conflict,
      YardEntryPhotoRefusal(statusCode: 503) => YardEntryPhotoStatus.scanFailed,
      YardEntryPhotoRefusal(statusCode: 408 || 429 || >= 500) =>
        YardEntryPhotoStatus.failed,
      _ => YardEntryPhotoStatus.rejected,
    };

Map<String, Object?> _asMap(Object? value) =>
    value is Map ? Map<String, Object?>.from(value) : const {};

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

final yardEntryPhotoStoreProvider = Provider<YardEntryPhotoStore>(
  (ref) => DriftYardEntryPhotoStore(ref.watch(appDatabaseProvider)),
);

final yardEntryPhotoApiProvider = Provider<YardEntryPhotoApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) return const PendingYardEntryPhotoApi();
  return DioYardEntryPhotoApi(sessionHttpClient(ref, config));
});

/// Quantas fotos da chegada desta pessoa faltam sair do aparelho.
final pendingEntryPhotosProvider = FutureProvider.family<int, String>((
  ref,
  tenantId,
) async {
  // Quem mostra a conta a pede na montagem da tela, e ler a pessoa ali avisaria
  // outras telas no meio da montagem. Lê logo depois.
  await Future<void>.value();
  if (!ref.mounted) return 0;
  final service = ref.watch(yardEntryPhotoServiceProvider);
  final changes = service.changes.listen((_) => ref.invalidateSelf());
  ref.onDispose(changes.cancel);
  return service.pendingCount(tenantId);
}, retry: (_, _) => null);

final yardEntryPhotoServiceProvider = Provider<YardEntryPhotoService>((ref) {
  final userId = ref.watch(currentSyncUserIdProvider);
  final sessionKey = ref.watch(sessionKeyProvider);
  final tenantId = ref.watch(
    authStateProvider.select(
      (async) => async.asData?.value.session?.user.tenantId.trim(),
    ),
  );
  final service = YardEntryPhotoService(
    store: ref.watch(yardEntryPhotoStoreProvider),
    blobStore: ref.watch(evidenceBlobStoreProvider),
    api: ref.watch(yardEntryPhotoApiProvider),
    checklistApi: ref.watch(checklistRemoteApiProvider),
    owner:
        userId == null ||
            sessionKey == null ||
            tenantId == null ||
            tenantId.isEmpty
        ? null
        : (tenantId: tenantId, userId: userId),
    isCurrentSession: () =>
        ref.mounted && ref.read(sessionKeyProvider) == sessionKey,
  );
  ref.onDispose(service.dispose);
  return service;
});
