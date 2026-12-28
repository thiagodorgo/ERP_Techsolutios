import 'dart:convert';

import 'package:drift/drift.dart';

import '../../features/notifications/data/notices_repository.dart';
import '../../features/notifications/domain/app_notice.dart';
import 'app_database.dart';

class DriftNoticesCache implements NoticesCache {
  DriftNoticesCache(this._db);

  final AppDatabase _db;

  @override
  Future<SavedNotices?> load(NoticesScope scope) async {
    final rows = await _db
        .customSelect(
          'SELECT notices_json, fetched_at FROM notices_cache '
          'WHERE tenant_id = ? AND user_id = ?',
          variables: [
            Variable<String>(scope.tenantId),
            Variable<String>(scope.userId),
          ],
        )
        .get();
    if (rows.isEmpty) return null;
    final raw = jsonDecode(rows.single.read<String>('notices_json')) as List;
    return SavedNotices(
      notices: [for (final item in raw) ?AppNotice.tryParse(item)],
      fetchedAt: DateTime.fromMillisecondsSinceEpoch(
        rows.single.read<int>('fetched_at'),
        isUtc: true,
      ),
    );
  }

  @override
  Future<void> save(NoticesScope scope, SavedNotices saved) async {
    await _db.customInsert(
      'INSERT OR REPLACE INTO notices_cache '
      '(tenant_id, user_id, notices_json, fetched_at) VALUES (?, ?, ?, ?)',
      variables: [
        Variable<String>(scope.tenantId),
        Variable<String>(scope.userId),
        Variable<String>(
          jsonEncode([for (final notice in saved.notices) notice.toJson()]),
        ),
        Variable<int>(saved.fetchedAt.toUtc().millisecondsSinceEpoch),
      ],
    );
  }

  @override
  Future<void> clear(NoticesScope scope) async {
    await _db.customStatement(
      'DELETE FROM notices_cache WHERE tenant_id = ? AND user_id = ?',
      [scope.tenantId, scope.userId],
    );
  }
}
