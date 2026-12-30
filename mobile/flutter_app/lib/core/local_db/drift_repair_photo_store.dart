import 'package:drift/drift.dart';

import '../../features/repair_photos/data/repair_photos_repository.dart';
import '../../features/repair_photos/domain/repair_photo_models.dart';
import 'app_database.dart';

class DriftRepairPhotoStore implements RepairPhotoStore {
  const DriftRepairPhotoStore(this._db);

  final AppDatabase _db;

  @override
  Future<void> add(RepairPhotoDraft draft) async {
    await _db.customInsert(
      'INSERT INTO repair_photo_drafts '
      '(tenant_id, user_id, client_action_id, process_id, presentation_id, position, file_name, '
      'mime_type, size_bytes, sha256, captured_at, local_blob_ref, status, '
      'attempts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      variables: [
        Variable<String>(draft.owner.tenantId),
        Variable<String>(draft.owner.userId),
        Variable<String>(draft.clientActionId),
        Variable<String>(draft.processId),
        Variable<String>(draft.presentationId),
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
  Future<void> update(RepairPhotoDraft draft) async {
    await _db.customUpdate(
      'UPDATE repair_photo_drafts '
      'SET status = ?, attempts = ?, local_blob_ref = CASE '
      "WHEN ? = 'stored' AND ? IS NULL THEN NULL ELSE local_blob_ref END "
      'WHERE tenant_id = ? AND user_id = ? AND client_action_id = ? '
      "AND (status <> 'stored' OR ? = 'stored')",
      variables: [
        Variable<String>(draft.status.name),
        Variable<int>(draft.attempts),
        Variable<String>(draft.status.name),
        Variable<String>(draft.localBlobRef),
        Variable<String>(draft.owner.tenantId),
        Variable<String>(draft.owner.userId),
        Variable<String>(draft.clientActionId),
        Variable<String>(draft.status.name),
      ],
    );
  }

  @override
  Future<List<RepairPhotoDraft>> loadForPresentation(
    RepairPhotoOwner owner,
    String presentationId,
  ) => _load(
    owner,
    'AND presentation_id = ? ORDER BY captured_at, client_action_id',
    [Variable<String>(presentationId)],
  );

  @override
  Future<List<RepairPhotoDraft>> loadWithFile(RepairPhotoOwner owner) => _load(
    owner,
    'AND local_blob_ref IS NOT NULL '
    'ORDER BY attempts, captured_at, client_action_id',
    const [],
  );

  Future<List<RepairPhotoDraft>> _load(
    RepairPhotoOwner owner,
    String tail,
    List<Variable<Object>> variables,
  ) async {
    final rows = await _db
        .customSelect(
          'SELECT * FROM repair_photo_drafts '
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
        RepairPhotoDraft(
          owner: owner,
          processId: row.read<String>('process_id'),
          presentationId: row.read<String>('presentation_id'),
          clientActionId: row.read<String>('client_action_id'),
          position: row.read<String>('position'),
          fileName: row.read<String>('file_name'),
          mimeType: row.read<String>('mime_type'),
          sizeBytes: row.read<int>('size_bytes'),
          sha256: row.read<String>('sha256'),
          capturedAt: DateTime.fromMillisecondsSinceEpoch(
            row.read<int>('captured_at'),
            isUtc: true,
          ),
          localBlobRef: row.readNullable<String>('local_blob_ref'),
          status: RepairPhotoStatus.fromName(row.read<String>('status')),
          attempts: row.read<int>('attempts'),
        ),
    ];
  }
}
