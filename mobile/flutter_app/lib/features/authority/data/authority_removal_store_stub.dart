import '../../../core/sync/sync_models.dart';
import 'authority_removal_store.dart';

/// O navegador só usa os stores em memória instalados pela composição web.
class FileAuthorityRemovalStore implements AuthorityRemovalStore {
  FileAuthorityRemovalStore({Object? directory});
  static const queueFileName = 'authority_queue.json';
  static const snapshotFileName = 'authority_my_requests.json';
  Never _unavailable() =>
      throw UnsupportedError('Armazenamento de arquivo indisponível.');
  @override
  Future<List<SyncAction>> loadQueue() async => _unavailable();
  Future<List<SyncAction>> readQueueForImport() async => _unavailable();
  @override
  Future<void> saveQueue(List<SyncAction> actions) async => _unavailable();
  @override
  Future<AuthoritySnapshot?> readSnapshot(String owner) async => _unavailable();
  @override
  Future<void> writeSnapshot(String owner, AuthoritySnapshot snapshot) async =>
      _unavailable();
  @override
  Future<void> clearSnapshot(String owner) async => _unavailable();
}
