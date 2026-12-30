import 'dart:io';

import 'package:drift/drift.dart' hide isNull;
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/features/authority/data/authority_removal_store.dart';
import 'package:erp_techsolutions_mobile/features/authority/state/authority_auth_notifier.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

// ===========================================================================
// PR-B (junta) — teste de MIGRAÇÃO REAL do onUpgrade.
//
// Até aqui NENHUM teste exercitava `onUpgrade`: todos usam `openInMemory()`
// (= onCreate fresco em schema 13), por isso a bola-preta da migração passava
// verde. Aqui semeamos o arquivo sqlite num schema ANTIGO (user_version 1 ou 2)
// e abrimos a AppDatabase real (schema 13) sobre o MESMO arquivo → dispara o
// onUpgrade de verdade. O bug: como as constantes de CREATE já trazem as colunas
// novas, o CREATE fresco (from<3 p/ checklist, from<2 p/ work_orders) + o ALTER
// ADD COLUMN posterior duplicariam a coluna → "duplicate column name" → o banco
// nem abre. As guardas `from>=3`/`from>=2` consertam isso.
// ===========================================================================

// DB "legado" — só serve para gravar o arquivo num schema antigo com as tabelas
// da época (sem as colunas adicionadas depois). Fecha e a AppDatabase reabre.
class _LegacyDb extends GeneratedDatabase {
  _LegacyDb(super.e, {required this.legacyVersion, required this.onCreateSql});

  final int legacyVersion;
  final List<String> onCreateSql;

  @override
  int get schemaVersion => legacyVersion;

  @override
  Iterable<TableInfo<Table, dynamic>> get allTables => const [];

  @override
  MigrationStrategy get migration => MigrationStrategy(
    onCreate: (m) async {
      for (final stmt in onCreateSql) {
        await m.database.customStatement(stmt);
      }
    },
  );
}

// work_orders da ERA schema 2 — SEM service_type/customer_*/vehicle_*/team_*
// (essas colunas foram adicionadas via ALTER nos schemas 7/10/11).
const _legacyWorkOrders = '''
CREATE TABLE work_orders (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  tenant_id TEXT NOT NULL,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  service_address TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  assigned_user_id TEXT,
  scheduled_at INTEGER,
  started_at INTEGER,
  arrived_at INTEGER,
  completed_at INTEGER,
  checklist_id TEXT,
  sync_status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
)''';

const _legacyWorkOrderTimeline = '''
CREATE TABLE work_order_timeline (
  local_id TEXT NOT NULL PRIMARY KEY,
  work_order_local_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  occurred_at INTEGER NOT NULL,
  actor_user_id TEXT,
  note TEXT,
  from_status TEXT,
  to_status TEXT,
  sync_status TEXT NOT NULL
)''';

const _legacySyncActions = '''
CREATE TABLE sync_actions (
  client_action_id TEXT NOT NULL PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  processed_at INTEGER,
  retry_count INTEGER NOT NULL,
  last_error_code TEXT,
  last_safe_error TEXT
)''';

// B-SAN3-26 — work_orders da ERA schema 15: todas as colunas de hoje MENOS as duas do check-in.
const _v15WorkOrders = '''
CREATE TABLE work_orders (
  local_id TEXT NOT NULL PRIMARY KEY,
  server_id TEXT,
  tenant_id TEXT NOT NULL,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  customer_name TEXT NOT NULL,
  customer_document TEXT,
  customer_phone TEXT,
  service_address TEXT NOT NULL,
  latitude REAL,
  longitude REAL,
  status TEXT NOT NULL,
  priority TEXT NOT NULL,
  assigned_user_id TEXT,
  scheduled_at INTEGER,
  started_at INTEGER,
  arrived_at INTEGER,
  completed_at INTEGER,
  checklist_id TEXT,
  sync_status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  service_type TEXT,
  vehicle_id TEXT,
  vehicle_plate TEXT,
  team_id TEXT,
  team_name TEXT
)''';

const _v15Row =
    "INSERT INTO work_orders (local_id, server_id, tenant_id, code, title, customer_name, "
    "service_address, status, priority, sync_status, created_at) VALUES "
    "('wo-v15', 'srv-v15', 'tenant-v15', 'OS-1515', 'OS antiga', 'Cliente', 'Rua', "
    "'enRoute', 'normal', 'synced', 1762819200000)";

Future<Set<String>> _columns(GeneratedDatabase db, String table) async {
  final rows = await db.customSelect("PRAGMA table_info('$table')").get();
  return rows.map((r) => r.read<String>('name')).toSet();
}

Future<int> _userVersion(GeneratedDatabase db) async {
  final row = await db.customSelect('PRAGMA user_version').getSingle();
  return row.read<int>('user_version');
}

Future<String> _seedLegacyDb(
  Directory dir, {
  required int version,
  required List<String> ddl,
}) async {
  final path = '${dir.path}/erp_mobile.db';
  final legacy = _LegacyDb(
    NativeDatabase(File(path)),
    legacyVersion: version,
    onCreateSql: ddl,
  );
  // Força o open → roda onCreate → grava user_version = version.
  await legacy.customSelect('SELECT 1').get();
  expect(await _userVersion(legacy), version);
  await legacy.close();
  return path;
}

void main() {
  test(
    'v27 → v28 cria fila de reparo e preserva o rascunho de recepção',
    () async {
      final dir = Directory.systemTemp.createTempSync(
        'd22reparo-2812-upgrade-',
      );
      addTearDown(() => dir.delete(recursive: true));
      final file = File('${dir.path}/erp.sqlite');
      final old = _LegacyDb(
        NativeDatabase(file),
        legacyVersion: 27,
        onCreateSql: [
          'CREATE TABLE yard_reception_drafts ('
              'id INTEGER PRIMARY KEY AUTOINCREMENT, tenant_id TEXT NOT NULL, '
              'user_id TEXT NOT NULL, process_id TEXT NOT NULL, '
              'revision TEXT NOT NULL, edits_json TEXT NOT NULL)',
          "INSERT INTO yard_reception_drafts VALUES (1, 'org', 'user', 'proc', 'r1', '{}')",
        ],
      );
      expect(await _userVersion(old), 27);
      await old.close();

      final db = AppDatabase(NativeDatabase(file));
      addTearDown(db.close);
      expect(await _userVersion(db), 33);
      expect(await _columns(db, 'repair_photo_drafts'), {
        'tenant_id',
        'user_id',
        'client_action_id',
        'process_id',
        'presentation_id',
        'position',
        'file_name',
        'mime_type',
        'size_bytes',
        'sha256',
        'captured_at',
        'local_blob_ref',
        'status',
        'attempts',
      });
      final row = await db
          .customSelect('SELECT * FROM yard_reception_drafts')
          .getSingle();
      expect(row.data, {
        'id': 1,
        'tenant_id': 'org',
        'user_id': 'user',
        'process_id': 'proc',
        'revision': 'r1',
        'edits_json': '{}',
      });
    },
  );
  test('v25 abre rascunho de dano preservando a fila do aparelho', () async {
    final dir = await Directory.systemTemp.createTemp('erp_mig_v25');
    addTearDown(() async {
      if (await dir.exists()) await dir.delete(recursive: true);
    });
    final path = await _seedLegacyDb(
      dir,
      version: 25,
      ddl: const [
        'CREATE TABLE sync_actions (client_action_id TEXT NOT NULL PRIMARY KEY)',
        "INSERT INTO sync_actions (client_action_id) VALUES ('pendente-antiga')",
      ],
    );
    final db = AppDatabase(NativeDatabase(File(path)));
    addTearDown(db.close);
    expect(await _userVersion(db), 33);
    expect(
      await _columns(db, 'expense_damage_draft'),
      containsAll(['tenant_id', 'user_id', 'report_id', 'slot', 'bytes']),
    );
    final queued = await db
        .customSelect('SELECT client_action_id FROM sync_actions')
        .get();
    expect(queued.single.read<String>('client_action_id'), 'pendente-antiga');
  });

  final binding = TestWidgetsFlutterBinding.ensureInitialized();

  for (final version in [19, 23]) {
    test(
      'T-Y5-AUT-B$version: fila da autoridade sobrevive ao upgrade e à reabertura',
      () async {
        final dir = await Directory.systemTemp.createTemp('authority-upgrade-');
        addTearDown(() => dir.delete(recursive: true));
        const channel = MethodChannel('plugins.flutter.io/path_provider');
        final messenger = binding.defaultBinaryMessenger;
        messenger.setMockMethodCallHandler(channel, (_) async => dir.path);
        addTearDown(() => messenger.setMockMethodCallHandler(channel, null));

        final path = await _seedLegacyDb(
          dir,
          version: version,
          ddl: [
            '''CREATE TABLE expense_items (
          local_id TEXT NOT NULL PRIMARY KEY, tenant_id TEXT NOT NULL,
          report_local_id TEXT NOT NULL, category_id TEXT NOT NULL,
          amount REAL NOT NULL, date INTEGER NOT NULL, city TEXT,
          vendor_name TEXT, server_id TEXT
          ${version == 23 ? ', vehicle_id TEXT, fuel_liters TEXT, odometer_km TEXT, damage_description TEXT' : ''}
        )''',
            "INSERT INTO expense_items (local_id, tenant_id, report_local_id, category_id, amount, date) VALUES ('old', 'tenant', 'report', 'fuel', 25, 0)",
            '''CREATE TABLE telemetry_events (
          local_id TEXT NOT NULL PRIMARY KEY, tenant_id TEXT NOT NULL,
          client_action_id TEXT NOT NULL, event_type TEXT NOT NULL,
          captured_at INTEGER NOT NULL, latitude REAL, longitude REAL,
          accuracy_meters REAL, speed_kmh REAL, signal_type TEXT,
          app_version TEXT, work_order_id TEXT, refusal_reason TEXT,
          sync_status TEXT NOT NULL, retry_count INTEGER NOT NULL DEFAULT 0,
          last_error_code TEXT, last_safe_error TEXT, created_at INTEGER NOT NULL,
          synced_at INTEGER ${version == 23 ? ', user_id TEXT' : ''}
        )''',
            "INSERT INTO telemetry_events (local_id, tenant_id, client_action_id, event_type, captured_at, sync_status, created_at) VALUES ('old', 'tenant', 'event', 'heartbeat', 0, 'pending', 0)",
          ],
        );
        final createdAt = DateTime.utc(2026, 12, 25);
        final processedAt = DateTime.utc(2026, 12, 26);
        final actions = [
          SyncAction(
            clientActionId: 'parent',
            tenantId: 'a',
            userId: 'a',
            type: kAuthorityRemovalActionType,
            payload: const {'plate': 'ABC1D23', 'client_action_id': 'parent'},
            status: SyncStatus.pending,
            createdAt: createdAt,
            retryCount: 2,
            lastErrorCode: 'offline',
            lastSafeError: 'Sem rede',
          ),
          SyncAction(
            clientActionId: 'photo-pending',
            tenantId: 'a',
            userId: 'a',
            type: kAuthorityRemovalPhotoActionType,
            payload: const {
              'parent_action_id': 'parent',
              'blob_ref': 'evidence-blob:pending-photo',
              'file_name': 'photo.jpg',
              'content_type': 'image/jpeg',
            },
            status: SyncStatus.pending,
            createdAt: createdAt,
          ),
          SyncAction(
            clientActionId: 'photo-stored',
            tenantId: 'a',
            userId: 'a',
            type: kAuthorityRemovalPhotoActionType,
            payload: const {
              'parent_action_id': 'parent',
              'blob_ref': 'evidence-blob:confirmed-photo',
              'photo_target_ref': 'receipt',
              'file_name': 'confirmed.jpg',
              'content_type': 'image/jpeg',
            },
            status: SyncStatus.synced,
            createdAt: createdAt,
            processedAt: processedAt,
          ),
          SyncAction(
            clientActionId: 'other-owner',
            tenantId: 'b',
            userId: 'b',
            type: kAuthorityRemovalActionType,
            payload: const {'plate': 'DEF4G56'},
            status: SyncStatus.pending,
            createdAt: createdAt,
          ),
        ];
        final legacy = FileAuthorityRemovalStore(directory: () async => dir);
        await legacy.saveQueue(actions);
        final file = File(
          '${dir.path}/${FileAuthorityRemovalStore.queueFileName}',
        );
        final original = await file.readAsBytes();

        ProviderContainer open(AppDatabase db) => ProviderContainer.test(
          overrides: [appDatabaseProvider.overrideWithValue(db)],
        );

        final first = AppDatabase(NativeDatabase(File(path)));
        try {
          // A versão anterior não tem a tabela e continuaria lendo o JSON.
          if ((await _columns(first, 'authority_queue_actions')).isNotEmpty) {
            await first.customStatement('''CREATE TRIGGER reject_second_action
            BEFORE INSERT ON authority_queue_actions WHEN NEW.position = 1
            BEGIN SELECT RAISE(ABORT, 'falha de gravação simulada'); END''');
          }
          await expectLater(
            open(first).read(authorityRemovalStoreProvider).loadQueue(),
            throwsA(
              predicate<Object>(
                (error) =>
                    error.toString().contains('falha de gravação simulada'),
              ),
            ),
          );
          expect(
            await first
                .customSelect('SELECT * FROM authority_queue_actions')
                .get(),
            isEmpty,
          );
          expect(await file.readAsBytes(), original);
          await first.customStatement('DROP TRIGGER reject_second_action');
        } finally {
          await first.close();
        }

        final reopened = AppDatabase(NativeDatabase(File(path)));
        try {
          final app = open(reopened);
          final store = app.read(authorityRemovalStoreProvider);
          expect(await _userVersion(reopened), 33);
          expect(await store.loadQueue(), actions);
          final queue = app.read(authorityRemovalQueueProvider);
          expect(await queue.actionsOf('a'), [actions[0]]);
          expect(await queue.actionsOf('b'), [actions[3]]);
          expect(await file.readAsBytes(), original);
          if (version == 19) {
            expect(
              await _columns(reopened, 'work_order_yard_options_cache'),
              contains('yards_json'),
            );
            expect(
              await _columns(reopened, 'notices_cache'),
              contains('notices_json'),
            );
          }
          expect(
            await _columns(reopened, 'expense_items'),
            contains('damage_description'),
          );
          expect(
            (await reopened
                    .customSelect('SELECT amount FROM expense_items')
                    .getSingle())
                .read<double>('amount'),
            25,
          );
          expect(
            (await reopened
                    .customSelect(
                      'SELECT user_id, sync_status FROM telemetry_events',
                    )
                    .getSingle())
                .data,
            {'user_id': null, 'sync_status': 'pending'},
          );
          await store.saveQueue(actions.skip(1).toList());
        } finally {
          await reopened.close();
        }

        final restarted = AppDatabase(NativeDatabase(File(path)));
        try {
          final store = open(restarted).read(authorityRemovalStoreProvider);
          expect(await store.loadQueue(), actions.skip(1).toList());
          expect(await file.readAsBytes(), original);
          const unreadable = '{incompleto';
          await file.writeAsString(unreadable);
          expect(await store.loadQueue(), actions.skip(1).toList());
          expect(await file.readAsString(), unreadable);
        } finally {
          await restarted.close();
        }
      },
    );
  }

  test(
    'schema 2 → 13: onUpgrade não crasha; colunas da checklist_attachments presentes',
    () async {
      final dir = await Directory.systemTemp.createTemp('erp_mig_v2');
      addTearDown(() async {
        if (await dir.exists()) await dir.delete(recursive: true);
      });

      final path = await _seedLegacyDb(
        dir,
        version: 2,
        ddl: const [
          _legacySyncActions,
          _legacyWorkOrders,
          _legacyWorkOrderTimeline,
        ],
      );

      // Abre a AppDatabase real (schema 13) sobre o mesmo arquivo → onUpgrade.
      // Se a migração crashar ("duplicate column name"), a 1ª query lança.
      final db = AppDatabase(NativeDatabase(File(path)));
      addTearDown(db.close);

      final attCols = await _columns(db, 'checklist_attachments');
      expect(
        attCols,
        containsAll(<String>[
          'local_blob_ref',
          'upload_status',
          'attachment_server_id',
          'uploaded_at',
          'upload_error_code',
        ]),
      );

      // As colunas ALTERadas do work_orders também chegam (schema-2 não as tinha).
      final woCols = await _columns(db, 'work_orders');
      expect(
        woCols,
        containsAll(<String>[
          'service_type',
          'customer_document',
          'customer_phone',
          'vehicle_id',
          'vehicle_plate',
          'team_id',
          'team_name',
        ]),
      );

      // checklist_runs.kind (ALTER do schema 8) presente.
      expect(await _columns(db, 'checklist_runs'), contains('kind'));

      expect(await _userVersion(db), 33);
    },
  );

  test(
    'schema 1 → 13: CREATE fresco (work_orders/checklist) + ALTER não duplicam coluna',
    () async {
      // No schema 1 NÃO existem work_orders nem tabelas de checklist: o onUpgrade
      // as cria FRESCAS (já completas) em from<2/from<3. Sem as guardas, o ALTER
      // posterior duplicaria a coluna e a migração falharia. Este é o caminho que
      // realmente exercita o conserto das OUTRAS tabelas.
      final dir = await Directory.systemTemp.createTemp('erp_mig_v1');
      addTearDown(() async {
        if (await dir.exists()) await dir.delete(recursive: true);
      });

      final path = await _seedLegacyDb(
        dir,
        version: 1,
        ddl: const [_legacySyncActions],
      );

      final db = AppDatabase(NativeDatabase(File(path)));
      addTearDown(db.close);

      // Migração não crashou e as colunas estão presentes (via CREATE completo).
      expect(
        await _columns(db, 'checklist_attachments'),
        containsAll(<String>[
          'local_blob_ref',
          'upload_status',
          'attachment_server_id',
          'uploaded_at',
          'upload_error_code',
        ]),
      );
      expect(
        await _columns(db, 'work_orders'),
        containsAll(<String>[
          'service_type',
          'vehicle_id',
          'team_id',
          // B-SAN3-26 — nascem no CREATE fresco e o ALTER da v16 não as duplica.
          'checkin_mode',
          'checkin_plate_tail',
        ]),
      );
      expect(await _columns(db, 'checklist_runs'), contains('kind'));
      expect(await _userVersion(db), 33);
    },
  );

  group('B-SAN3-26 M4 — banco local v15 → v16 (modo do check-in)', () {
    test(
      'v15 com OS → v16: a linha fica, as duas colunas novas nascem nulas e o modo lido é unknown',
      () async {
        final dir = await Directory.systemTemp.createTemp('erp_mig_v15');
        addTearDown(() async {
          if (await dir.exists()) await dir.delete(recursive: true);
        });
        final path = await _seedLegacyDb(
          dir,
          version: 15,
          ddl: const [_v15WorkOrders, _v15Row],
        );

        final db = AppDatabase(NativeDatabase(File(path)));
        addTearDown(db.close);

        expect(
          await _columns(db, 'work_orders'),
          containsAll(<String>['checkin_mode', 'checkin_plate_tail']),
        );
        final rows = await db
            .customSelect(
              "SELECT local_id, checkin_mode, checkin_plate_tail FROM work_orders",
            )
            .get();
        expect(rows, hasLength(1));
        expect(rows.single.read<String>('local_id'), 'wo-v15');
        expect(rows.single.readNullable<String>('checkin_mode'), isNull);
        expect(rows.single.readNullable<String>('checkin_plate_tail'), isNull);
        final orders = await DriftWorkOrderLocalStore(db).loadWorkOrders();
        expect(orders.single.checkinMode, CheckinMode.unknown);
        expect(orders.single.checkinPlateTail, isNull);
        expect(await _userVersion(db), 33);
      },
    );

    test(
      'v15 que já tem as colunas (app novo aberto, devolvido ao antigo e reaberto) → v16 sem "duplicate column"',
      () async {
        final dir = await Directory.systemTemp.createTemp('erp_mig_v15b');
        addTearDown(() async {
          if (await dir.exists()) await dir.delete(recursive: true);
        });
        final path = await _seedLegacyDb(
          dir,
          version: 15,
          ddl: const [
            _v15WorkOrders,
            'ALTER TABLE work_orders ADD COLUMN checkin_mode TEXT',
            'ALTER TABLE work_orders ADD COLUMN checkin_plate_tail TEXT',
            _v15Row,
          ],
        );

        final db = AppDatabase(NativeDatabase(File(path)));
        addTearDown(db.close);

        expect(
          await _columns(db, 'work_orders'),
          containsAll(<String>['checkin_mode', 'checkin_plate_tail']),
        );
        expect(await _userVersion(db), 33);
      },
    );

    test('o store grava e lê o modo e o fim da placa', () async {
      final db = AppDatabase.openInMemory();
      addTearDown(db.close);
      final store = DriftWorkOrderLocalStore(db);
      await store.saveWorkOrder(
        WorkOrder(
          localId: 'wo-1',
          tenantId: 't',
          code: 'OS-1',
          title: 'OS',
          customerName: 'C',
          serviceAddress: 'R',
          status: WorkOrderStatus.enRoute,
          priority: WorkOrderPriority.normal,
          syncStatus: SyncStatus.synced,
          createdAt: DateTime.utc(2026, 11, 11),
          checkinMode: CheckinMode.referenceMissing,
          checkinPlateTail: null,
        ),
      );
      await store.saveWorkOrder(
        WorkOrder(
          localId: 'wo-2',
          tenantId: 't',
          code: 'OS-2',
          title: 'OS',
          customerName: 'C',
          serviceAddress: 'R',
          status: WorkOrderStatus.enRoute,
          priority: WorkOrderPriority.normal,
          syncStatus: SyncStatus.synced,
          createdAt: DateTime.utc(2026, 11, 11),
          checkinMode: CheckinMode.plate,
          checkinPlateTail: '23',
        ),
      );
      final porId = {
        for (final o in await store.loadWorkOrders()) o.localId: o,
      };
      expect(porId['wo-1']!.checkinMode, CheckinMode.referenceMissing);
      expect(porId['wo-2']!.checkinMode, CheckinMode.plate);
      expect(porId['wo-2']!.checkinPlateTail, '23');
    });
  });
}
