// B-REQUISITOS-OS-PATIO-APP — a subida 20 → 21 do banco do aparelho: nasce a lista de pátios, e a fila não enviada e a
// OS criada sem internet pela versão anterior ficam idênticas, linha por linha.
import 'dart:io';

import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../features/work_orders/b_requisitos_os_patio_app_test.dart'
    show patioConflict, patioOrder, patioTenant, patioUser;

Future<List<Map<String, Object?>>> _rows(AppDatabase db, String table) async =>
    [
      for (final row in await db.customSelect('SELECT * FROM $table').get())
        row.data,
    ];

Future<int> _version(AppDatabase db) async =>
    (await db.customSelect('PRAGMA user_version').getSingle()).read<int>(
      'user_version',
    );

void main() {
  /// O banco da versão 20, com fila e OS. [keepTable] = aparelho que já teve a 21 e voltou para a 20.
  Future<(String, List<Object>)> bancoDaVersao20({
    required bool keepTable,
  }) async {
    final dir = await Directory.systemTemp.createTemp('erp_os_patio_v20');
    addTearDown(() => dir.delete(recursive: true));
    final path = '${dir.path}/erp_mobile.db';
    final db = AppDatabase(NativeDatabase(File(path)));
    await DriftWorkOrderLocalStore(
      db,
    ).saveWorkOrder(patioOrder('wo-local-acao-1', sync: SyncStatus.pending));
    await DriftSyncActionStore(db).save([
      patioConflict(status: SyncStatus.pending),
      patioConflict(id: 'acao-2'),
      patioConflict(id: 'acao-3', status: SyncStatus.failed),
    ]);
    if (keepTable) {
      await db.customStatement(
        'INSERT INTO work_order_yard_options_cache '
        "VALUES ('$patioTenant', '$patioUser', '[]', 1)",
      );
    } else {
      await db.customStatement('DROP TABLE work_order_yard_options_cache');
    }
    await db.customStatement('PRAGMA user_version = 20');
    final before = <Object>[
      await _rows(db, 'sync_actions'),
      await _rows(db, 'work_orders'),
    ];
    await db.close();
    return (path, before);
  }

  for (final keepTable in [false, true]) {
    test(
      keepTable
          ? 'M2 aparelho que voltou da 21 para a 20 sobe de novo sem quebrar'
          : 'M1 20 → 21 cria a lista de pátios e não toca a fila nem a OS',
      () async {
        final (path, before) = await bancoDaVersao20(keepTable: keepTable);
        final db = AppDatabase(NativeDatabase(File(path)));
        addTearDown(db.close);
        expect(await _version(db), 21);
        expect(await _rows(db, 'sync_actions'), before[0]);
        expect(before[0] as List, hasLength(3));
        expect(await _rows(db, 'work_orders'), before[1]);
        expect(before[1] as List, hasLength(1));
        expect(
          await _rows(db, 'work_order_yard_options_cache'),
          hasLength(keepTable ? 1 : 0),
        );
      },
    );
  }

  test('M3 instalação nova já nasce com a lista de pátios', () async {
    final db = AppDatabase.openInMemory();
    addTearDown(db.close);
    expect(await _rows(db, 'work_order_yard_options_cache'), isEmpty);
    final keys = await db
        .customSelect(
          "SELECT name FROM pragma_table_info('work_order_yard_options_cache') "
          'WHERE pk > 0 ORDER BY pk',
        )
        .get();
    expect(keys.map((r) => r.read<String>('name')), ['tenant_id', 'user_id']);
  });
}
