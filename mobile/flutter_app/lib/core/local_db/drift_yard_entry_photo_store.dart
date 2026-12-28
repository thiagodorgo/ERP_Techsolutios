import 'dart:convert';

import 'package:drift/drift.dart';

import '../../features/checklists/data/yard_entry_photo_store.dart';
import '../../features/checklists/domain/yard_entry_photo.dart';
import 'app_database.dart';

class DriftYardEntryPhotoStore implements YardEntryPhotoStore {
  const DriftYardEntryPhotoStore(this._db);

  final AppDatabase _db;

  @override
  Future<void> add(YardEntryPhotoDraft draft) async {
    await _db.customInsert(
      'INSERT INTO yard_entry_photo_drafts '
      '(tenant_id, user_id, client_action_id, process_id, position, file_name, '
      'mime_type, size_bytes, sha256, captured_at, local_blob_ref, status, '
      'attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      variables: [
        Variable<String>(draft.owner.tenantId),
        Variable<String>(draft.owner.userId),
        Variable<String>(draft.clientActionId),
        Variable<String>(draft.processId),
        Variable<String>(draft.position),
        Variable<String>(draft.fileName),
        Variable<String>(draft.mimeType),
        Variable<int>(draft.sizeBytes),
        Variable<String>(draft.sha256),
        Variable<int>(draft.capturedAt.toUtc().millisecondsSinceEpoch),
        Variable<String>(draft.localBlobRef),
        Variable<String>(draft.status.name),
        Variable<int>(draft.attempts),
      ],
    );
  }

  @override
  Future<void> update(YardEntryPhotoDraft draft) async {
    await _db.customUpdate(
      'UPDATE yard_entry_photo_drafts '
      'SET status = ?, attempts = ?, local_blob_ref = ? '
      'WHERE tenant_id = ? AND user_id = ? AND client_action_id = ? '
      "AND (status <> 'stored' OR ? = 'stored')",
      variables: [
        Variable<String>(draft.status.name),
        Variable<int>(draft.attempts),
        Variable<String>(draft.localBlobRef),
        Variable<String>(draft.owner.tenantId),
        Variable<String>(draft.owner.userId),
        Variable<String>(draft.clientActionId),
        Variable<String>(draft.status.name),
      ],
    );
  }

  @override
  Future<List<YardEntryPhotoDraft>> loadForProcess(
    YardPhotoOwner owner,
    String processId,
  ) => _load(
    owner,
    'AND process_id = ? ORDER BY captured_at, client_action_id',
    [Variable<String>(processId)],
  );

  @override
  Future<List<YardEntryPhotoDraft>> loadWithFile(YardPhotoOwner owner) => _load(
    owner,
    'AND local_blob_ref IS NOT NULL '
    'ORDER BY attempts, captured_at, client_action_id',
    const [],
  );

  Future<List<YardEntryPhotoDraft>> _load(
    YardPhotoOwner owner,
    String tail,
    List<Variable<Object>> variables,
  ) async {
    final rows = await _db
        .customSelect(
          'SELECT * FROM yard_entry_photo_drafts '
          'WHERE tenant_id = ? AND user_id = ? $tail',
          variables: [
            Variable<String>(owner.tenantId),
            Variable<String>(owner.userId),
            ...variables,
          ],
        )
        .get();
    return [
      for (final row in rows)
        YardEntryPhotoDraft(
          owner: owner,
          processId: row.read<String>('process_id'),
          clientActionId: row.read<String>('client_action_id'),
          position: row.read<String>('position'),
          fileName: row.read<String>('file_name'),
          mimeType: row.read<String>('mime_type'),
          sizeBytes: row.read<int>('size_bytes'),
          sha256: row.read<String>('sha256'),
          capturedAt: _instant(row.read<int>('captured_at')),
          localBlobRef: row.readNullable<String>('local_blob_ref'),
          status: YardEntryPhotoStatus.fromName(row.read<String>('status')),
          attempts: row.read<int>('attempts'),
        ),
    ];
  }

  @override
  Future<void> savePlan(
    YardPhotoOwner owner,
    String processId,
    YardEntryPhotoPlan plan,
  ) async {
    await _db.customInsert(
      'INSERT OR REPLACE INTO yard_entry_photo_plans '
      '(tenant_id, user_id, process_id, requirements_json, '
      'stored_positions_json, fetched_at) VALUES (?, ?, ?, ?, ?, ?)',
      variables: [
        Variable<String>(owner.tenantId),
        Variable<String>(owner.userId),
        Variable<String>(processId),
        Variable<String>(
          jsonEncode([for (final item in plan.requirements) item.toJson()]),
        ),
        Variable<String>(jsonEncode(plan.storedPositions.toList()..sort())),
        Variable<int>(plan.fetchedAt.toUtc().millisecondsSinceEpoch),
      ],
    );
  }

  @override
  Future<YardEntryPhotoPlan?> loadPlan(
    YardPhotoOwner owner,
    String processId,
  ) async {
    final row = await _db
        .customSelect(
          'SELECT requirements_json, stored_positions_json, fetched_at '
          'FROM yard_entry_photo_plans '
          'WHERE tenant_id = ? AND user_id = ? AND process_id = ?',
          variables: [
            Variable<String>(owner.tenantId),
            Variable<String>(owner.userId),
            Variable<String>(processId),
          ],
        )
        .getSingleOrNull();
    if (row == null) return null;
    return YardEntryPhotoPlan(
      requirements: YardPhotoRequirement.parseList(
        jsonDecode(row.read<String>('requirements_json')),
      ),
      storedPositions:
          (jsonDecode(row.read<String>('stored_positions_json')) as List)
              .whereType<String>()
              .toSet(),
      fetchedAt: _instant(row.read<int>('fetched_at')),
    );
  }

  DateTime _instant(int milliseconds) =>
      DateTime.fromMillisecondsSinceEpoch(milliseconds, isUtc: true);
}
