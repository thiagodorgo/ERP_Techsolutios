import 'sync_action_store.dart';
import 'sync_models.dart';

class JsonFileSyncActionStore implements SyncActionStore {
  JsonFileSyncActionStore.appDocuments({this.fileName = 'sync_actions.json'});
  JsonFileSyncActionStore.file(Object file) : fileName = null;
  final String? fileName;
  Never _unavailable() =>
      throw UnsupportedError('Armazenamento de arquivo indisponível.');
  @override
  Future<List<SyncAction>> load() async => _unavailable();
  @override
  Future<void> save(List<SyncAction> actions) async => _unavailable();
}
