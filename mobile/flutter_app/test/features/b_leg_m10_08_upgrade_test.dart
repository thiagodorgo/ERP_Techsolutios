import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:drift/drift.dart';
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _Schema24 extends GeneratedDatabase {
  _Schema24(super.e);

  @override
  int get schemaVersion => 24;

  @override
  Iterable<TableInfo<Table, dynamic>> get allTables => const [];

  // The queue table from the parent of the schema-25 migration.
  @override
  MigrationStrategy get migration => MigrationStrategy(
    onCreate: (m) => m.database.customStatement('''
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
        last_safe_error TEXT,
        user_id TEXT
      )
    '''),
  );
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test(
    'M10-08 08c Flutter T-C09: upgrade preserva sessão, fila, conflito e blob',
    () async {
      const tenant = 'organizacao-sintetica';
      const user = 'usuario-sintetico';
      const ref = 'evidence-blob:00000000-0000-4000-8000-000000000001';
      final expiresAt = DateTime.utc(2099, 1, 1);
      FlutterSecureStorage.setMockInitialValues({
        'erp.access_token': 'sessao-sintetica',
        'erp.refresh_token': 'renovacao-sintetica',
        'erp.token_expiry_ms': expiresAt.millisecondsSinceEpoch.toString(),
        'erp.user_safe_json': jsonEncode({
          'sub': user,
          'email': 'usuario@example.invalid',
          'tenantId': tenant,
          'tenantRole': 'field_technician',
          'tenantRoles': ['field_technician'],
          'permissions': <String>[],
          'scope': 'tenant',
        }),
      });

      final temp = await Directory.systemTemp.createTemp('m10-upgrade-');
      final dbFile = File('${temp.path}/erp_mobile.db');
      final bytes = Uint8List.fromList([17, 43, 81]);
      await FileEvidenceBlobStore(rootPath: temp.path)
          .save(bytes, contentType: 'image/jpeg', ref: ref);
      final old = _Schema24(NativeDatabase(dbFile));
      try {
        await old.customStatement(
          '''
        INSERT INTO sync_actions
          (client_action_id, tenant_id, type, payload_json, status, created_at,
           retry_count, last_error_code, last_safe_error, user_id)
        VALUES
          ('pendente', ?, 'evidence.create', ?, 'pending', 1, 0, NULL, NULL, ?),
          ('conflito', ?, 'checklist.complete', '{}', 'conflict', 2, 1,
           'version_conflict', 'revisar vistoria', ?)
      ''',
          [
            tenant,
            jsonEncode({'local_blob_ref': ref}),
            user,
            tenant,
            user,
          ],
        );
        final oldVersion = await old
            .customSelect('PRAGMA user_version')
            .getSingle();
        expect(oldVersion.read<int>('user_version'), 24);
      } finally {
        await old.close();
      }

      final current = AppDatabase(NativeDatabase(dbFile));
      addTearDown(current.close);
      final newVersion = await current
          .customSelect('PRAGMA user_version')
          .getSingle();
      expect(newVersion.read<int>('user_version'), current.schemaVersion);
      expect(current.schemaVersion, greaterThan(24));

      const storage = SecureAuthTokenStorage(FlutterSecureStorage());
      final session = (await storage.loadSession())!;
      expect(session.user.tenantId, tenant);
      expect(session.user.sub, user);
      expect(session.tokens.accessToken, 'sessao-sintetica');
      expect(session.tokens.refreshToken, 'renovacao-sintetica');
      expect(session.tokens.expiresAt, expiresAt);

      final queue = PersistentSyncQueueRepository(
        DriftSyncActionStore(current),
      );
      final actions = await queue.pendingForTenant(session.user.tenantId);
      expect(actions.map((action) => action.clientActionId), [
        'pendente',
        'conflito',
      ]);
      final [pending, conflict] = actions;
      expect(pending.userId, session.user.sub);
      expect(pending.status, SyncStatus.pending);
      expect(conflict.userId, session.user.sub);
      expect(conflict.status, SyncStatus.conflict);
      expect(conflict.retryCount, 1);
      expect(conflict.lastErrorCode, 'version_conflict');
      expect(conflict.lastSafeError, 'revisar vistoria');
      expect(pending.payload['local_blob_ref'], ref);
      expect(await FileEvidenceBlobStore(rootPath: temp.path).load(ref), bytes);
    },
  );
}
