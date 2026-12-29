import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:drift/drift.dart' hide isNull;
import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_token_storage.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_attachment_upload.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';

class _Schema24 extends GeneratedDatabase {
  _Schema24(super.e);

  @override
  int get schemaVersion => 24;

  @override
  Iterable<TableInfo<Table, dynamic>> get allTables => const [];

  // As tabelas vêm da versão anterior à migração para o schema 25.
  @override
  MigrationStrategy get migration => MigrationStrategy(
    onCreate: (m) async {
      await m.database.customStatement('''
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
    ''');
      await m.database.customStatement('''
        CREATE TABLE checklist_attachments (
          local_id TEXT NOT NULL PRIMARY KEY,
          run_id TEXT NOT NULL,
          field_id TEXT NOT NULL,
          file_name TEXT NOT NULL,
          mime_type TEXT NOT NULL,
          size_bytes INTEGER NOT NULL,
          checksum TEXT,
          sync_status TEXT NOT NULL,
          local_blob_ref TEXT,
          upload_status TEXT NOT NULL DEFAULT 'pending',
          attachment_server_id TEXT,
          uploaded_at INTEGER,
          upload_error_code TEXT
        )
      ''');
      await m.database.customStatement('''
        CREATE TABLE checklist_runs (
          local_id TEXT NOT NULL PRIMARY KEY,
          server_id TEXT,
          tenant_id TEXT NOT NULL,
          checklist_id TEXT NOT NULL,
          work_order_id TEXT NOT NULL,
          schema_version TEXT NOT NULL,
          status TEXT NOT NULL,
          executed_by_user_id TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          completed_at INTEGER,
          sync_status TEXT NOT NULL,
          answers_json TEXT NOT NULL DEFAULT '{}',
          kind TEXT NOT NULL DEFAULT 'collection'
        )
      ''');
    },
  );
}

class _UploadAfterUpgrade implements ChecklistAttachmentUploadApi {
  final requests = <ChecklistAttachmentUploadRequest>[];

  @override
  Future<ChecklistAttachmentUploadResponse> upload(
    ChecklistAttachmentUploadRequest request,
  ) async {
    requests.add(request);
    if (requests.length == 2) throw TimeoutException('sem recibo');
    return ChecklistAttachmentUploadResponse(
      attachmentId: 'anexo-servidor',
      status: requests.length == 1 ? 'pending_review' : 'stored',
    );
  }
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
      await FileEvidenceBlobStore(
        rootPath: temp.path,
      ).save(bytes, contentType: 'image/jpeg', ref: ref);
      final old = _Schema24(NativeDatabase(dbFile));
      try {
        await old.customStatement(
          '''
        INSERT INTO sync_actions
          (client_action_id, tenant_id, type, payload_json, status, created_at,
           retry_count, last_error_code, last_safe_error, user_id)
        VALUES
          ('pendente', ?, 'checklist_attachment.attach', ?, 'pending', 1, 0, NULL, NULL, ?),
          ('conflito', ?, 'checklist_run.complete', '{}', 'conflict', 2, 1,
           'version_conflict', 'revisar vistoria', ?)
      ''',
          [
            tenant,
            jsonEncode({
              'local_att_id': 'foto-local',
              'local_run_id': 'vistoria-local',
              'field_id': 'foto',
              'file_name': 'foto.jpg',
              'mime_type': 'image/jpeg',
              'size_bytes': bytes.length,
            }),
            user,
            tenant,
            user,
          ],
        );
        await old.customStatement(
          '''
          INSERT INTO checklist_attachments
            (local_id, run_id, field_id, file_name, mime_type, size_bytes,
             sync_status, local_blob_ref, upload_status)
          VALUES ('foto-local', 'vistoria-local', 'foto', 'foto.jpg', 'image/jpeg', ?, 'pending', ?, 'pending')
        ''',
          [bytes.length, ref],
        );
        await old.customStatement(
          '''
          INSERT INTO checklist_runs
            (local_id, server_id, tenant_id, checklist_id, work_order_id,
             schema_version, status, executed_by_user_id, started_at, sync_status)
          VALUES ('vistoria-local', 'vistoria-servidor', ?, 'modelo', 'ordem',
                  '1', 'inProgress', ?, 1, 'synced')
        ''',
          [tenant, user],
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
      expect(pending.type, ChecklistSyncActionTypes.attachmentAttach);
      expect(conflict.type, ChecklistSyncActionTypes.runComplete);
      final checklist = DriftChecklistLocalStore(current);
      final blobs = FileEvidenceBlobStore(rootPath: temp.path);
      Future<String?> readRef() async => (await checklist.loadAttachments(
        'vistoria-local',
        'foto',
      )).single.localBlobRef;
      final attachment = (await checklist.loadAttachments(
        'vistoria-local',
        'foto',
      )).single;
      expect(attachment.localId, pending.payload['local_att_id']);
      expect(await readRef(), ref);
      expect(await blobs.load(ref), bytes);

      final api = _UploadAfterUpgrade();
      final upload = ChecklistAttachmentUploadService(
        store: checklist,
        blobStore: blobs,
        api: api,
      );
      for (final status in [SyncStatus.pending, SyncStatus.failed]) {
        final result = await upload.uploadTenant(session.user.tenantId);
        expect(result.uploaded, isEmpty);
        expect(result.failed.single.uploadStatus, status);
        expect(await readRef(), ref);
        expect(await blobs.load(ref), bytes);
      }
      final result = await upload.uploadTenant(session.user.tenantId);
      expect(result.uploaded.single.serverId, 'anexo-servidor');
      expect(await readRef(), isNull);
      expect(await blobs.load(ref), isNull);
      expect(
        (await upload.uploadTenant(session.user.tenantId)).uploaded,
        isEmpty,
      );
      expect(api.requests.map((request) => request.runServerId), [
        'vistoria-servidor',
        'vistoria-servidor',
        'vistoria-servidor',
      ]);
      for (final request in api.requests) {
        expect(request.bytes, bytes);
      }
    },
  );
}
