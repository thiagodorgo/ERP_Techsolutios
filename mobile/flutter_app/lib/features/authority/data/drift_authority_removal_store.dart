import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/local_db/app_database.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/sync/sync_action_store.dart';
import '../../../core/sync/sync_models.dart';
import 'authority_removal_store.dart';

AuthorityRemovalStore createAuthorityRemovalStore(Ref ref) =>
    DriftAuthorityRemovalStore(
      ref.watch(appDatabaseProvider),
      FileAuthorityRemovalStore(),
    );

class DriftAuthorityRemovalStore implements AuthorityRemovalStore {
  DriftAuthorityRemovalStore(this._db, this._files);

  final AppDatabase _db;
  final FileAuthorityRemovalStore _files;

  @override
  Future<List<SyncAction>> loadQueue() => _db.transaction(() async {
    await _importLegacyQueue();
    final rows = await _db.customSelect('''
      SELECT action_json FROM authority_queue_actions ORDER BY position
    ''').get();
    return [
      for (final row in rows)
        SyncActionCodec.fromJson(
          jsonDecode(row.read<String>('action_json')) as Map<String, dynamic>,
        ),
    ];
  });

  @override
  Future<void> saveQueue(List<SyncAction> actions) => _db.transaction(() async {
    await _importLegacyQueue();
    await _db.customStatement('DELETE FROM authority_queue_actions');
    await _insertActions(actions);
  });

  // Chamado dentro da transação da fila: o marcador só fica gravado quando
  // todas as ações foram importadas. O arquivo de origem fica intacto.
  Future<void> _importLegacyQueue() async {
    final marker = await _db
        .customSelect('SELECT id FROM authority_queue_import WHERE id = 1')
        .getSingleOrNull();
    if (marker != null) return;

    final actions = await _files.readQueueForImport();
    await _insertActions(actions);
    await _db.customStatement('INSERT INTO authority_queue_import VALUES (1)');
  }

  Future<void> _insertActions(List<SyncAction> actions) async {
    for (var position = 0; position < actions.length; position++) {
      await _db.customStatement(
        'INSERT INTO authority_queue_actions (position, action_json) VALUES (?, ?)',
        [position, jsonEncode(SyncActionCodec.toJson(actions[position]))],
      );
    }
  }

  @override
  Future<AuthoritySnapshot?> readSnapshot(String owner) =>
      _files.readSnapshot(owner);

  @override
  Future<void> writeSnapshot(String owner, AuthoritySnapshot snapshot) =>
      _files.writeSnapshot(owner, snapshot);

  @override
  Future<void> clearSnapshot(String owner) => _files.clearSnapshot(owner);
}
