import 'dart:convert';

import 'package:drift/drift.dart';

import '../../features/work_orders/data/work_order_yard_options.dart';
import 'app_database.dart';

class DriftWorkOrderYardOptionsCache implements WorkOrderYardOptionsCache {
  DriftWorkOrderYardOptionsCache(this._db);

  final AppDatabase _db;

  @override
  Future<SavedWorkOrderYards?> load(WorkOrderYardScope scope) async {
    final rows = await _db
        .customSelect(
          'SELECT yards_json, fetched_at FROM work_order_yard_options_cache '
          'WHERE tenant_id = ? AND user_id = ?',
          variables: [
            Variable<String>(scope.tenantId),
            Variable<String>(scope.userId),
          ],
        )
        .get();
    if (rows.isEmpty) return null;
    final raw = jsonDecode(rows.single.read<String>('yards_json')) as List;
    return SavedWorkOrderYards(
      yards: [
        for (final item in raw.cast<Map<String, dynamic>>())
          WorkOrderYardOption(
            id: item['id'] as String,
            name: item['name'] as String,
          ),
      ],
      fetchedAt: DateTime.fromMillisecondsSinceEpoch(
        rows.single.read<int>('fetched_at'),
        isUtc: true,
      ),
    );
  }

  @override
  Future<void> save(
    WorkOrderYardScope scope,
    List<WorkOrderYardOption> yards,
    DateTime fetchedAt,
  ) async {
    await _db.customInsert(
      'INSERT OR REPLACE INTO work_order_yard_options_cache '
      '(tenant_id, user_id, yards_json, fetched_at) VALUES (?, ?, ?, ?)',
      variables: [
        Variable<String>(scope.tenantId),
        Variable<String>(scope.userId),
        Variable<String>(
          jsonEncode([
            for (final yard in yards) {'id': yard.id, 'name': yard.name},
          ]),
        ),
        Variable<int>(fetchedAt.toUtc().millisecondsSinceEpoch),
      ],
    );
  }

  @override
  Future<void> clear(WorkOrderYardScope scope) async {
    await _db.customStatement(
      'DELETE FROM work_order_yard_options_cache WHERE tenant_id = ? AND user_id = ?',
      [scope.tenantId, scope.userId],
    );
  }
}
