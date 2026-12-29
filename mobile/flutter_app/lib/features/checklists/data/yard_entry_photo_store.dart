import '../domain/yard_entry_photo.dart';

/// A fila local das fotos da entrada (B-FECHA-VISTORIA-FOTOS, F3a). Toda leitura
/// e toda escrita levam organização e usuário. Não existe operação de apagar.
abstract class YardEntryPhotoStore {
  /// Guarda a foto nova. Repetir a mesma chave é erro, nunca sobrescrita.
  Future<void> add(YardEntryPhotoDraft draft);

  /// Grava situação, tentativas e referência do arquivo da foto [draft]. Foto já
  /// gravada no servidor nunca volta a outra situação.
  Future<void> update(YardEntryPhotoDraft draft);

  Future<List<YardEntryPhotoDraft>> loadForProcess(
    YardPhotoOwner owner,
    String processId,
  );

  /// As fotos que ainda têm arquivo no aparelho, das menos tentadas para as
  /// mais tentadas: uma foto com problema não segura as outras.
  Future<List<YardEntryPhotoDraft>> loadWithFile(YardPhotoOwner owner);

  Future<void> savePlan(
    YardPhotoOwner owner,
    String processId,
    YardEntryPhotoPlan plan,
  );

  Future<YardEntryPhotoPlan?> loadPlan(YardPhotoOwner owner, String processId);
}

class InMemoryYardEntryPhotoStore implements YardEntryPhotoStore {
  final Map<(YardPhotoOwner, String), YardEntryPhotoDraft> _drafts = {};
  final Map<(YardPhotoOwner, String), YardEntryPhotoPlan> _plans = {};

  @override
  Future<void> add(YardEntryPhotoDraft draft) async {
    final key = (draft.owner, draft.clientActionId);
    if (_drafts.containsKey(key)) throw StateError('Foto já guardada.');
    _drafts[key] = draft;
  }

  @override
  Future<void> update(YardEntryPhotoDraft draft) async {
    final key = (draft.owner, draft.clientActionId);
    final current = _drafts[key];
    if (current == null) return;
    if (current.status == YardEntryPhotoStatus.stored &&
        draft.status != YardEntryPhotoStatus.stored) {
      return;
    }
    _drafts[key] = draft;
  }

  @override
  Future<List<YardEntryPhotoDraft>> loadForProcess(
    YardPhotoOwner owner,
    String processId,
  ) async => [
    for (final draft in _drafts.values)
      if (draft.owner == owner && draft.processId == processId) draft,
  ]..sort((a, b) => a.capturedAt.compareTo(b.capturedAt));

  @override
  Future<List<YardEntryPhotoDraft>> loadWithFile(YardPhotoOwner owner) async =>
      [
        for (final draft in _drafts.values)
          if (draft.owner == owner && draft.localBlobRef != null) draft,
      ]..sort((a, b) {
        final attempts = a.attempts.compareTo(b.attempts);
        return attempts != 0 ? attempts : a.capturedAt.compareTo(b.capturedAt);
      });

  @override
  Future<void> savePlan(
    YardPhotoOwner owner,
    String processId,
    YardEntryPhotoPlan plan,
  ) async => _plans[(owner, processId)] = plan;

  @override
  Future<YardEntryPhotoPlan?> loadPlan(
    YardPhotoOwner owner,
    String processId,
  ) async => _plans[(owner, processId)];
}
