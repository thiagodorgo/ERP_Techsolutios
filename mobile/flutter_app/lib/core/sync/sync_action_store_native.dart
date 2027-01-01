import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

import 'sync_action_store.dart';
import 'sync_models.dart';

class JsonFileSyncActionStore implements SyncActionStore {
  JsonFileSyncActionStore.appDocuments({this.fileName = 'sync_actions.json'})
    : _file = null;

  JsonFileSyncActionStore.file(File file) : _file = file, fileName = null;

  final File? _file;
  final String? fileName;

  @override
  Future<List<SyncAction>> load() async {
    final file = await _resolveFile();
    if (!await file.exists()) {
      return const <SyncAction>[];
    }

    final content = await file.readAsString();
    if (content.trim().isEmpty) {
      return const <SyncAction>[];
    }

    final decoded = jsonDecode(content) as List<dynamic>;
    return decoded
        .map((item) => SyncActionCodec.fromJson(item as Map<String, dynamic>))
        .toList(growable: false);
  }

  @override
  Future<void> save(List<SyncAction> actions) async {
    final file = await _resolveFile();
    await file.parent.create(recursive: true);
    final encoded = actions.map(SyncActionCodec.toJson).toList(growable: false);
    await file.writeAsString(jsonEncode(encoded), flush: true);
  }

  Future<File> _resolveFile() async {
    final fixed = _file;
    if (fixed != null) {
      return fixed;
    }

    final directory = await getApplicationDocumentsDirectory();
    return File('${directory.path}/${fileName ?? 'sync_actions.json'}');
  }
}
