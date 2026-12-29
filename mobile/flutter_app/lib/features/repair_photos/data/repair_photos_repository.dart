import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/evidence/evidence_blob_store.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/drift_repair_photo_store.dart';
import '../../../core/network/api_error.dart';
import '../../../core/sync/sync_providers.dart';
import '../domain/repair_photo_models.dart';
import 'repair_photos_api.dart';

/// A fila local das fotos de reparo (F3, só dados). Toda leitura e escrita
/// levam organização e usuário; NÃO existe operação de apagar foto (G5).
abstract class RepairPhotoStore {
  /// Guarda a foto nova. Repetir a mesma chave é erro, nunca sobrescrita.
  Future<void> add(RepairPhotoDraft draft);

  /// Grava situação, tentativas e referência do arquivo. Foto já gravada no
  /// servidor nunca volta a outra situação.
  Future<void> update(RepairPhotoDraft draft);

  Future<List<RepairPhotoDraft>> loadForPresentation(
    RepairPhotoOwner owner,
    String presentationId,
  );

  /// As fotos que ainda têm arquivo no aparelho, das menos tentadas para as
  /// mais tentadas: uma foto com problema não segura as outras.
  Future<List<RepairPhotoDraft>> loadWithFile(RepairPhotoOwner owner);
}

/// Implementação em memória para testes.
class InMemoryRepairPhotoStore implements RepairPhotoStore {
  final Map<(RepairPhotoOwner, String), RepairPhotoDraft> _drafts = {};

  @override
  Future<void> add(RepairPhotoDraft draft) async {
    final key = (draft.owner, draft.clientActionId);
    if (_drafts.containsKey(key)) throw StateError('Foto já guardada.');
    _drafts[key] = draft;
  }

  @override
  Future<void> update(RepairPhotoDraft draft) async {
    final key = (draft.owner, draft.clientActionId);
    final current = _drafts[key];
    if (current == null) return;
    if (current.status == RepairPhotoStatus.stored &&
        draft.status != RepairPhotoStatus.stored) {
      return;
    }
    _drafts[key] = draft;
  }

  @override
  Future<List<RepairPhotoDraft>> loadForPresentation(
    RepairPhotoOwner owner,
    String presentationId,
  ) async => [
    for (final draft in _drafts.values)
      if (draft.owner == owner && draft.presentationId == presentationId) draft,
  ]..sort((a, b) => a.capturedAt.compareTo(b.capturedAt));

  @override
  Future<List<RepairPhotoDraft>> loadWithFile(RepairPhotoOwner owner) async =>
      [
        for (final draft in _drafts.values)
          if (draft.owner == owner && draft.localBlobRef != null) draft,
      ]..sort((a, b) {
        final attempts = a.attempts.compareTo(b.attempts);
        return attempts != 0 ? attempts : a.capturedAt.compareTo(b.capturedAt);
      });
}

/// A camada de dados voltada à tela e à sincronização: lista apresentações,
/// captura (grava o blob NO APARELHO antes de qualquer ação) e tenta de novo.
class RepairPhotosRepository {
  RepairPhotosRepository({
    required RepairPhotoStore store,
    required EvidenceBlobStore blobStore,
    required RepairPhotosApi api,
    required RepairPhotoOwner? owner,
    required bool Function() isCurrentSession,
    Uuid uuid = const Uuid(),
    DateTime Function()? clock,
  }) : _store = store,
       _blobStore = blobStore,
       _api = api,
       _owner = owner,
       _isCurrentSession = isCurrentSession,
       _uuid = uuid,
       _clock = clock ?? DateTime.now;

  final RepairPhotoStore _store;
  final EvidenceBlobStore _blobStore;
  final RepairPhotosApi _api;
  final RepairPhotoOwner? _owner;
  final bool Function() _isCurrentSession;
  final Uuid _uuid;
  final DateTime Function() _clock;

  final _changes = StreamController<void>.broadcast();
  final _capturing = <String>{};
  Future<void>? _recovery;

  /// Avisa que a fila mudou, para as contagens "a enviar" relerem.
  Stream<void> get changes => _changes.stream;

  void dispose() => unawaited(_changes.close());

  void _changed() {
    if (!_changes.isClosed) _changes.add(null);
  }

  /// A fila é de quem abriu a sessão, e só enquanto ela for a sessão viva.
  bool get live => _owner != null && _isCurrentSession();

  RepairPhotoStore get store => _store;
  EvidenceBlobStore get blobStore => _blobStore;
  RepairPhotosApi get api => _api;
  RepairPhotoOwner? get owner => _owner;

  /// A lista de apresentações. O servidor é a autoridade; a tela mostra só as
  /// abertas (`RepairPresentation.isOpenForRepair`) e o upload de fechada é
  /// recusado pelo servidor (409 `repair_presentation_closed`).
  Future<List<RepairPresentation>> loadPresentations() =>
      _api.fetchPresentations();

  Future<List<RepairPhotoDraft>> loadDrafts(String presentationId) async {
    if (!live) return const [];
    await _recover();
    if (!live) return const [];
    final drafts = await _store.loadForPresentation(_owner!, presentationId);
    return live ? drafts : const [];
  }

  /// Quantas fotos desta pessoa, nesta organização, faltam sair do aparelho.
  Future<int> pendingCount(String tenantId) async {
    final owner = _owner;
    if (owner == null || !_isCurrentSession() || owner.tenantId != tenantId) {
      return 0;
    }
    final drafts = await draftsWithFile();
    return drafts.where((draft) => draft.status.awaitsSend).length;
  }

  /// As fotos ainda com arquivo no aparelho, para a passada de sincronização.
  Future<List<RepairPhotoDraft>> draftsWithFile() async {
    if (!live) return const [];
    await _recover();
    if (!live) return const [];
    final drafts = await _store.loadWithFile(_owner!);
    return live ? drafts : const [];
  }

  /// Grava a foto NO APARELHO ANTES de qualquer ação; só então entra na fila.
  /// A chave nasce aqui, na captura (G2): retry e reinício não duplicam.
  Future<RepairPhotoDraft> capture({
    required RepairPresentation presentation,
    required String position,
    required EvidencePickerResult picked,
  }) async {
    final bytes = picked.bytes;
    if (!live) throw StateError(kSessionChangedMessage);
    if (bytes == null || bytes.isEmpty) {
      throw ArgumentError('Foto sem conteúdo.');
    }
    // G5: só imagem. PDF (ou qualquer outro tipo) é recusado ANTES de enviar.
    if (!picked.mimeType.startsWith('image/')) {
      throw ArgumentError.value(
        picked.mimeType,
        'mimeType',
        'Reparo aceita somente imagem.',
      );
    }
    // G1: a posição pedida tem de ser uma das 18 contratadas (falha fechada).
    if (!kRepairPhotoPositions.contains(position)) {
      throw ArgumentError.value(position, 'position', 'Posição desconhecida.');
    }
    final draft = RepairPhotoDraft(
      owner: _owner!,
      processId: presentation.processId,
      presentationId: presentation.id,
      clientActionId: _uuid.v4(),
      position: position,
      fileName: picked.fileName,
      mimeType: picked.mimeType,
      sizeBytes: picked.sizeBytes,
      sha256: picked.sha256 ?? '',
      capturedAt: _clock().toUtc(),
      localBlobRef: newEvidenceBlobRef(_uuid),
      status: RepairPhotoStatus.saving,
    );
    // A linha da fila vem ANTES do arquivo: se o app fechar entre as duas
    // gravações, [_recoverInterrupted] acha a foto e o dono dela.
    _capturing.add(draft.clientActionId);
    try {
      await _store.add(draft);
      try {
        await _blobStore.save(
          bytes,
          contentType: picked.mimeType,
          ref: draft.localBlobRef,
        );
      } catch (_) {
        await _store.update(
          draft.copyWith(status: RepairPhotoStatus.fileMissing),
        );
        rethrow;
      }
      final saved = draft.copyWith(status: RepairPhotoStatus.pending);
      await _store.update(saved);
      return saved;
    } finally {
      _capturing.remove(draft.clientActionId);
      _changed();
    }
  }

  /// "Tentar de novo": a mesma foto, com a mesma chave (G2).
  Future<void> retry(RepairPhotoDraft draft) async {
    if (!live || draft.owner != _owner || !draft.status.canRetryByHand) return;
    await _store.update(draft.copyWith(status: RepairPhotoStatus.pending));
    _changed();
  }

  Future<void> _recover() =>
      _recovery ??= _recoverInterrupted().whenComplete(() => _recovery = null);

  /// O app fechou no meio de uma captura: com o arquivo inteiro no aparelho, a
  /// foto entra na fila; sem ele, a posição pede outra foto.
  Future<void> _recoverInterrupted() async {
    for (final draft in await _store.loadWithFile(_owner!)) {
      if (!live) return;
      if (draft.status != RepairPhotoStatus.saving ||
          _capturing.contains(draft.clientActionId)) {
        continue;
      }
      final bytes = await _blobStore.load(draft.localBlobRef!);
      if (!live) return;
      await _store.update(
        draft.copyWith(
          status: bytes == null
              ? RepairPhotoStatus.fileMissing
              : RepairPhotoStatus.pending,
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

final repairPhotoStoreProvider = Provider<RepairPhotoStore>((ref) {
  return DriftRepairPhotoStore(ref.watch(appDatabaseProvider));
});

final repairPhotosRepositoryProvider = Provider<RepairPhotosRepository>((ref) {
  final userId = ref.watch(currentSyncUserIdProvider);
  final sessionKey = ref.watch(sessionKeyProvider);
  final auth = ref.watch(authStateProvider.notifier);
  final tenantId = ref.watch(
    authStateProvider.select(
      (async) => async.asData?.value.session?.user.tenantId.trim(),
    ),
  );
  final repository = RepairPhotosRepository(
    store: ref.watch(repairPhotoStoreProvider),
    blobStore: ref.watch(evidenceBlobStoreProvider),
    api: ref.watch(repairPhotosApiProvider),
    owner:
        userId == null ||
            sessionKey == null ||
            tenantId == null ||
            tenantId.isEmpty
        ? null
        : (tenantId: tenantId, userId: userId),
    isCurrentSession: () => ref.mounted && auth.liveSessionKey == sessionKey,
  );
  ref.onDispose(repository.dispose);
  return repository;
});
