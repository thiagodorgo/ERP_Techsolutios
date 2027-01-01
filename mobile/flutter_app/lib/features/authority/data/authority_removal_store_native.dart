import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

import '../../../core/sync/sync_action_store.dart';
import '../../../core/sync/sync_models.dart';
import '../domain/authority_removal.dart';
import 'authority_removal_store.dart';

class FileAuthorityRemovalStore implements AuthorityRemovalStore {
  FileAuthorityRemovalStore({Future<Directory> Function()? directory})
    : _directory = directory ?? getApplicationDocumentsDirectory;

  static const String queueFileName = 'authority_queue.json';
  static const String snapshotFileName = 'authority_my_requests.json';

  final Future<Directory> Function() _directory;

  Future<File> _file(String name) async =>
      File('${(await _directory()).path}/$name');

  Future<Object?> _read(String name) async {
    final file = await _file(name);
    if (!await file.exists()) return null;
    try {
      return jsonDecode(await file.readAsString());
    } on FormatException {
      await file.rename(
        '${file.path}.ilegivel-${DateTime.now().millisecondsSinceEpoch}',
      );
      return null;
    }
  }

  Future<void> _write(String name, Object value) async {
    final file = await _file(name);
    await file.parent.create(recursive: true);
    final temporary = File('${file.path}.tmp');
    await temporary.writeAsString(jsonEncode(value), flush: true);
    await temporary.rename(file.path);
  }

  @override
  Future<List<SyncAction>> loadQueue() async {
    final decoded = await _read(queueFileName);
    if (decoded is! List) return const <SyncAction>[];
    return _decodeQueue(decoded);
  }

  // Durante o import, leitura ou decodificação inválida deve falhar sem
  // mover o arquivo e sem declarar a fila já importada.
  Future<List<SyncAction>> readQueueForImport() async {
    final file = await _file(queueFileName);
    try {
      return _decodeQueue(jsonDecode(await file.readAsString()) as List);
    } on PathNotFoundException {
      return const <SyncAction>[];
    }
  }

  List<SyncAction> _decodeQueue(List<dynamic> decoded) => [
    for (final item in decoded)
      SyncActionCodec.fromJson(item as Map<String, dynamic>),
  ];

  @override
  Future<void> saveQueue(List<SyncAction> actions) => _write(queueFileName, [
    for (final action in actions) SyncActionCodec.toJson(action),
  ]);

  Future<Map<String, dynamic>> _snapshots() async {
    final decoded = await _read(snapshotFileName);
    return decoded is Map<String, dynamic> ? decoded : <String, dynamic>{};
  }

  @override
  Future<AuthoritySnapshot?> readSnapshot(String owner) async {
    final raw = (await _snapshots())[owner];
    if (raw is! Map) return null;
    final updatedAt = DateTime.tryParse('${raw['updated_at']}');
    final items = raw['items'];
    if (updatedAt == null || items is! List) return null;
    return AuthoritySnapshot(
      updatedAt: updatedAt,
      items: [
        for (final item in items.whereType<Map>())
          AuthorityRequestItem.fromServer(item),
      ],
    );
  }

  @override
  Future<void> writeSnapshot(String owner, AuthoritySnapshot snapshot) async {
    final all = await _snapshots();
    all[owner] = {
      'updated_at': snapshot.updatedAt.toIso8601String(),
      'items': [for (final item in snapshot.items) item.toJson()],
    };
    await _write(snapshotFileName, all);
  }

  @override
  Future<void> clearSnapshot(String owner) async {
    final all = await _snapshots();
    if (all.remove(owner) == null) return;
    await _write(snapshotFileName, all);
  }
}
