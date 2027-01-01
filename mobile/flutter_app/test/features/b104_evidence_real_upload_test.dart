import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/auth/auth_notifier.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_picker.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_sync.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_upload.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_sync_action_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/drift_work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/permissions/permission_resolver.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_local_store.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/data/work_order_repository.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/domain/work_order_models.dart';
import 'package:drift/native.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:erp_techsolutions_mobile/features/work_orders/ui/work_order_evidence_screen.dart';
// ignore: depend_on_referenced_packages
import 'package:sqlite3/sqlite3.dart' as sqlite3;

void main() {
  testWidgets('L3-18 falha no reenvio mantém o arquivo no aparelho', (
    tester,
  ) async {
    final database = AppDatabase.openInMemory();
    addTearDown(database.close);
    final queue = _FailRetryQueue();
    final blobs = InMemoryEvidenceBlobStore();
    final order = _order(serverId: 'os-remota');
    final store = InMemoryWorkOrderLocalStore([order]);
    final repository = WorkOrderRepository(
      session: _session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: store,
      evidenceBlobStore: blobs,
      creationDatabase: database,
    );
    addTearDown(repository.dispose);
    await repository.load();
    final bytes = Uint8List.fromList([1, 2, 3]);
    final evidence = await repository.attachEvidence(
      workOrderLocalId: order.localId,
      fileName: 'foto.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      captureSource: 'camera',
      bytes: bytes,
    );
    final action = (await queue.pendingForTenant(_tenantId)).single;
    await queue.update(action.copyWith(status: SyncStatus.failed));
    queue.failUpdate = true;
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          bootstrapSessionProvider.overrideWith((_) async => _session),
          workOrderRepositoryProvider.overrideWithValue(repository),
        ],
        child: MaterialApp(
          home: WorkOrderEvidenceScreen(
            workOrderId: order.localId,
            code: order.code,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.tap(find.text('Reenviar'));
    await tester.pumpAndSettle();
    expect(
      find.text('Não foi possível reenviar. O arquivo continua no aparelho.'),
      findsOneWidget,
    );
    final saved = (await repository.loadEvidence(order.localId)).single;
    expect(saved.localId, evidence.localId);
    expect(await blobs.load(saved.localBlobRef!), bytes);
    expect(saved.syncStatus, SyncStatus.failed);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  test('migração 28 preserva foto pendente e ação sem descrição', () async {
    final file = await _legacyDatabaseFile(0);
    final db = AppDatabase(NativeDatabase(file));
    final ordem = _order(serverId: 'os-remota');
    await db.customStatement(
      'ALTER TABLE work_order_evidence DROP COLUMN caption',
    );
    await db.customStatement(
      "INSERT INTO work_order_evidence (local_id, work_order_local_id, tenant_id, "
      "file_name, mime_type, size_bytes, capture_source, sync_status, created_at) "
      "VALUES ('evidencia-pendente', ?, ?, 'painel.jpg', 'image/jpeg', 3, "
      "'camera', 'pending', 1)",
      [ordem.localId, ordem.tenantId],
    );
    await db.customStatement(
      "INSERT INTO sync_actions (tenant_id, user_id, type, payload_json, "
      "status, client_action_id, created_at, retry_count) "
      "VALUES (?, 'usuario', ?, ?, 'pending', 'evidencia-pendente', 1, 0)",
      [
        ordem.tenantId,
        EvidenceSyncActionTypes.workOrderPhoto,
        '{"kind":"photo"}',
      ],
    );
    await db.customStatement('PRAGMA user_version = 28');
    await db.close();

    final upgraded = AppDatabase(NativeDatabase(file));
    addTearDown(upgraded.close);
    final evidence = await DriftWorkOrderLocalStore(
      upgraded,
    ).findEvidence('evidencia-pendente');
    expect(evidence?.fileName, 'painel.jpg');
    expect(evidence?.syncStatus, SyncStatus.pending);
    expect(evidence?.caption, isNull);
    final action = await upgraded
        .customSelect(
          "SELECT type, payload_json FROM sync_actions "
          "WHERE client_action_id = 'evidencia-pendente'",
        )
        .getSingle();
    expect(action.read<String>('type'), EvidenceSyncActionTypes.workOrderPhoto);
    expect(action.read<String>('payload_json'), '{"kind":"photo"}');
  });

  test(
    'rascunho de evidência reabre e confirma uma ação com a descrição',
    () async {
      final file = await _legacyDatabaseFile(0);
      final firstDb = AppDatabase(NativeDatabase(file));
      final firstQueue = PersistentSyncQueueRepository(
        DriftSyncActionStore(firstDb),
      );
      final order = _order(serverId: 'os-remota');
      await DriftWorkOrderLocalStore(firstDb).saveWorkOrder(order);
      FileEvidenceBlobStore openBlobs() =>
          FileEvidenceBlobStore(rootPath: file.parent.path);
      WorkOrderRepository novoRepositorio(
        AppDatabase db,
        SyncQueueRepository queue, {
        WorkOrderRemoteApi? remoteApi,
      }) => WorkOrderRepository(
        session: _session,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: DriftWorkOrderLocalStore(db),
        evidenceBlobStore: openBlobs(),
        creationDatabase: db,
        remoteApi: remoteApi,
      );
      final initial = novoRepositorio(firstDb, firstQueue);
      await initial.load();
      final bytes = Uint8List.fromList([1, 2, 3]);
      final draft = await initial.attachEvidence(
        workOrderLocalId: order.localId,
        fileName: 'painel.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: bytes.length,
        captureSource: 'camera',
        bytes: bytes,
        draft: true,
      );
      await initial
          .evidenceDescriptionDraft(order.localId, draft.localId)!
          .save({'description': 'Foto em edição'});
      final before = await firstQueue.actionsForTenant(_tenantId);
      initial.dispose();
      await firstDb.close();
      expect(before, isEmpty);

      final db = AppDatabase(NativeDatabase(file));
      addTearDown(db.close);
      final queue = PersistentSyncQueueRepository(DriftSyncActionStore(db));
      final reopened = novoRepositorio(
        db,
        queue,
        remoteApi: const _EmptyWorkOrdersApi(),
      );
      addTearDown(reopened.dispose);
      await reopened.refreshLocalState();
      expect(await reopened.refresh(), WorkOrderPullOutcome.success);
      expect(reopened.findById(order.localId)?.localId, order.localId);
      expect(await queue.actionsForTenant(_tenantId), isEmpty);
      final saved = (await reopened.loadEvidence(order.localId)).single;
      expect(saved.localId, draft.localId);
      expect(saved.syncStatus, SyncStatus.local);
      final descriptionDraft = reopened.evidenceDescriptionDraft(
        order.localId,
        saved.localId,
      )!;
      expect(await descriptionDraft.load(), {'description': 'Foto em edição'});
      expect(await openBlobs().load(saved.localBlobRef!), bytes);
      Future<void> confirm(String caption) => reopened.submitEvidenceDraft(
        workOrderLocalId: order.localId,
        evidenceId: draft.localId,
        caption: caption,
      );
      await expectLater(confirm(' '), throwsArgumentError);
      expect(await queue.actionsForTenant(_tenantId), isEmpty);
      await confirm('  Foto do painel  ');
      await confirm('Outra descrição');
      expect(await descriptionDraft.load(), isEmpty);
      final pending = (await queue.pendingForTenant(_tenantId)).single;
      expect(pending.clientActionId, draft.localId);
      expect(pending.type, EvidenceSyncActionTypes.workOrderPhoto);
      expect(pending.payload['caption'], 'Foto do painel');
      final completed = (await reopened.loadEvidence(order.localId)).single;
      expect(completed.caption, pending.payload['caption']);
      expect(completed.localBlobRef, saved.localBlobRef);
      expect(completed.syncStatus, SyncStatus.pending);

      await queue.update(
        pending.copyWith(status: SyncStatus.failed, retryCount: 5),
      );
      expect(
        (await reopened.loadEvidence(order.localId)).single.syncStatus,
        SyncStatus.failed,
      );
      await reopened.retryEvidence(order.localId, draft.localId);
      final retry = (await queue.pendingForTenant(_tenantId)).single;
      expect(retry.clientActionId, pending.clientActionId);
      expect(retry.payload, pending.payload);
      expect(retry.retryCount, 0);
    },
  );

  testWidgets('a tela da OS reabre o rascunho e conclui a mesma foto', (
    tester,
  ) async {
    final database = AppDatabase.openInMemory();
    addTearDown(database.close);
    final queue = InMemorySyncQueueRepository();
    final blobs = InMemoryEvidenceBlobStore();
    final order = _order(serverId: 'os-remota');
    final store = InMemoryWorkOrderLocalStore([order]);
    final repository = WorkOrderRepository(
      session: _session,
      syncQueue: queue,
      actionFactory: SyncActionFactory(),
      localStore: store,
      evidenceBlobStore: blobs,
      creationDatabase: database,
    );
    addTearDown(repository.dispose);
    await repository.load();
    final bytes = Uint8List.fromList([1, 2, 3]);
    final draft = await repository.attachEvidence(
      workOrderLocalId: order.localId,
      fileName: 'painel.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      captureSource: 'camera',
      bytes: bytes,
      draft: true,
    );
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          bootstrapSessionProvider.overrideWith((_) async => _session),
          workOrderRepositoryProvider.overrideWithValue(repository),
        ],
        child: MaterialApp(
          home: WorkOrderEvidenceScreen(
            workOrderId: order.localId,
            code: order.code,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Anexar'), findsOneWidget);
    await tester.tap(find.text('Rascunho'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextFormField), 'Painel fotografado');
    await tester.tap(find.text('Voltar'));
    await tester.pumpAndSettle();
    expect(await queue.pendingForTenant(_tenantId), isEmpty);
    await tester.tap(find.text('Rascunho'));
    await tester.pumpAndSettle();
    expect(find.text('Painel fotografado'), findsOneWidget);
    await tester.tap(find.text('Salvar'));
    await tester.pumpAndSettle();
    expect(find.text('Rascunho'), findsNothing);
    expect(find.text('Painel fotografado'), findsOneWidget);
    expect(
      (await queue.pendingForTenant(_tenantId)).single.clientActionId,
      draft.localId,
    );
    expect(find.textContaining('atualiza sozinho a cada 15 min'), findsNothing);
    final confirmed = (await repository.loadEvidence(order.localId)).single;
    await store.saveEvidence(
      confirmed.copyWith(uploadStatus: SyncStatus.synced),
    );
    expect(find.text('Armazenado'), findsNothing);
    await tester.pump(const Duration(minutes: 15));
    await tester.pumpAndSettle();
    expect(find.text('Armazenado'), findsOneWidget);

    await tester.pumpWidget(
      ProviderScope(
        key: UniqueKey(),
        overrides: [
          bootstrapSessionProvider.overrideWith(
            (_) async => const BootstrapSession(
              activeTenant: TenantContext(
                tenantId: _tenantId,
                displayName: 'Tenant A',
              ),
              enabledModules: [],
              permissions: PermissionSet({'work_orders:read'}),
            ),
          ),
          workOrderRepositoryProvider.overrideWithValue(repository),
        ],
        child: MaterialApp(
          home: WorkOrderEvidenceScreen(
            workOrderId: order.localId,
            code: order.code,
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(find.text('Armazenado'), findsOneWidget);
    expect(find.text('Anexar'), findsNothing);
  });

  for (final column in ['sync_status', 'upload_status']) {
    test(
      'status ilegível $column em uma foto não bloqueia upload das outras',
      () async {
        final db = AppDatabase(NativeDatabase.memory());
        addTearDown(db.close);
        final store = DriftWorkOrderLocalStore(db);
        final blobs = InMemoryEvidenceBlobStore();
        final bytes = Uint8List.fromList([1, 2, 3]);
        final badBlob = await blobs.save(bytes, contentType: 'image/jpeg');
        final goodBlob = await blobs.save(bytes, contentType: 'image/jpeg');
        final bad = _evidence(
          serverId: 'srv-bad',
          checksum: sha256.convert(bytes).toString(),
          localBlobRef: badBlob,
        );
        final good = bad.copyWith(
          localId: 'good',
          serverId: 'srv-good',
          localBlobRef: goodBlob,
        );
        await store.saveEvidence(bad);
        await store.saveEvidence(good);
        await db.customStatement(
          "UPDATE work_order_evidence SET $column = 'valor_legado_invalido' WHERE local_id = 'woevid-local-104'",
        );
        final api = _FakeEvidenceUploadApi();
        final result = await EvidenceBinaryUploadService(
          store: store,
          blobStore: blobs,
          api: api,
          canUpload: (_) async => true,
        ).uploadTenant(_tenantId);
        expect(result.uploaded.map((e) => e.localId), ['good']);
        expect(api.requests.single.evidenceId, 'srv-good');
        final unreadable = (await store.findEvidence(bad.localId))!;
        expect(unreadable.uploadStatus, SyncStatus.conflict);
        expect(unreadable.uploadErrorCode, 'LOCAL_STATUS_INVALID');
        expect(await blobs.load(badBlob), bytes);
        final raw = await db
            .customSelect(
              "SELECT $column FROM work_order_evidence WHERE local_id = 'woevid-local-104'",
            )
            .getSingle();
        expect(raw.read<String>(column), 'valor_legado_invalido');
      },
    );
  }
  test('metadado aceito limpa erro antigo antes de autorizar foto', () async {
    final queue = InMemorySyncQueueRepository();
    final action = SyncAction(
      clientActionId: 'foto',
      tenantId: _tenantId,
      userId: 'pessoa-a',
      type: EvidenceSyncActionTypes.workOrderPhoto,
      payload: const {
        'work_order_id': 'os-remota',
        'local_evidence_id': 'foto',
        'kind': 'photo',
        'file_name': 'foto.jpg',
        'content_type': 'image/jpeg',
        'size_bytes': 3,
      },
      status: SyncStatus.pending,
      createdAt: DateTime.utc(2026),
      lastErrorCode: 'NETWORK_ERROR',
      lastSafeError: 'Falha de conexão.',
    );
    await queue.enqueue(action);
    await EvidenceSyncReplayService(
      queue: queue,
      api: const _FakeEvidenceSyncApi(EvidenceSyncItemStatus.accepted),
    ).replayTenant(_tenantId);
    final saved = (await queue.actionsForTenant(_tenantId)).single;
    expect(saved.status, SyncStatus.synced);
    expect(saved.payload['evidence_id'], 'evidence:tenant-a:foto');
    expect(saved.lastErrorCode, isNull);
    expect(saved.lastSafeError, isNull);
  });
  test('troca de sessão durante leitura de blob não altera a foto', () async {
    final store = InMemoryWorkOrderLocalStore();
    final evidence = _evidence(serverId: 'srv-foto');
    await store.saveEvidence(evidence);
    final blobs = _HeldMissingBlob();
    final api = _FakeEvidenceUploadApi();
    var allowed = true;
    final upload = EvidenceBinaryUploadService(
      store: store,
      blobStore: blobs,
      api: api,
      canUpload: (_) async => allowed,
    ).uploadTenant(_tenantId);
    await blobs.entered.future;
    allowed = false;
    blobs.release.complete();
    final result = await upload;
    expect(result.failed, isEmpty);
    expect(api.requests, isEmpty);
    expect(
      (await store.findEvidence(evidence.localId))!.uploadStatus,
      SyncStatus.pending,
    );
    expect(
      (await store.findEvidence(evidence.localId))!.uploadErrorCode,
      isNull,
    );
  });

  test('upload de foto só usa a sessão dona do recibo de metadados', () async {
    final db = AppDatabase(NativeDatabase.memory());
    addTearDown(db.close);
    final store = DriftWorkOrderLocalStore(db);
    final blobs = InMemoryEvidenceBlobStore();
    final bytes = Uint8List.fromList([4, 2, 0]);
    final blob = await blobs.save(bytes, contentType: 'image/jpeg');
    final evidence = _evidence(
      serverId: 'evidence:tenant-a:woevid-local-104',
      sizeBytes: bytes.length,
      checksum: sha256.convert(bytes).toString(),
      localBlobRef: blob,
    );
    await store.saveEvidence(evidence);
    final queue = InMemorySyncQueueRepository();
    await queue.enqueue(
      SyncAction(
        clientActionId: evidence.localId,
        tenantId: _tenantId,
        userId: 'pessoa-a',
        type: EvidenceSyncActionTypes.workOrderPhoto,
        payload: {
          'local_evidence_id': evidence.localId,
          'evidence_id': evidence.serverId,
        },
        status: SyncStatus.synced,
        createdAt: DateTime.utc(2026),
      ),
    );
    final apiB = _FakeEvidenceUploadApi(conflict: true);
    final b = ProviderContainer(
      overrides: [
        appDatabaseProvider.overrideWithValue(db),
        syncQueueRepositoryProvider.overrideWithValue(queue),
        currentSyncUserIdProvider.overrideWithValue('pessoa-b'),
        sessionKeyProvider.overrideWithValue('sessao-b'),
        bootstrapSessionProvider.overrideWith((_) async => _session),
        evidenceBlobStoreProvider.overrideWithValue(blobs),
        evidenceUploadApiProvider.overrideWithValue(apiB),
      ],
    );
    addTearDown(b.dispose);
    await b.read(bootstrapSessionProvider.future);
    await b.read(evidenceBinaryUploadServiceProvider).uploadTenant(_tenantId);
    expect(apiB.requests, isEmpty, reason: 'outra pessoa não envia a foto');
    expect(
      (await store.findEvidence(evidence.localId))!.uploadStatus,
      SyncStatus.pending,
    );
    expect(await blobs.load(blob), bytes);

    final apiA = _FakeEvidenceUploadApi();
    final a = ProviderContainer(
      overrides: [
        appDatabaseProvider.overrideWithValue(db),
        syncQueueRepositoryProvider.overrideWithValue(queue),
        currentSyncUserIdProvider.overrideWithValue('pessoa-a'),
        sessionKeyProvider.overrideWithValue('sessao-a'),
        bootstrapSessionProvider.overrideWith((_) async => _session),
        evidenceBlobStoreProvider.overrideWithValue(blobs),
        evidenceUploadApiProvider.overrideWithValue(apiA),
      ],
    );
    addTearDown(a.dispose);
    await a.read(bootstrapSessionProvider.future);
    final original = (await queue.actionsForTenant(_tenantId)).single;
    for (final notConfirmed in [
      original.copyWith(userId: 'pessoa-b'),
      original.copyWith(status: SyncStatus.pending),
      original.copyWith(type: EvidenceSyncActionTypes.fieldPhoto),
      original.copyWith(payload: {'evidence_id': 'outro-recibo'}),
    ]) {
      await queue.update(notConfirmed);
      await a.read(evidenceBinaryUploadServiceProvider).uploadTenant(_tenantId);
      expect(apiA.requests, isEmpty);
      expect(
        (await store.findEvidence(evidence.localId))!.uploadStatus,
        SyncStatus.pending,
      );
      expect(await blobs.load(blob), bytes);
    }
    await queue.update(original);
    await a.read(evidenceBinaryUploadServiceProvider).uploadTenant(_tenantId);
    await a.read(evidenceBinaryUploadServiceProvider).uploadTenant(_tenantId);
    expect(apiA.requests, hasLength(1));
    expect(
      (await store.findEvidence(evidence.localId))!.uploadStatus,
      SyncStatus.synced,
    );
  });
  test('B-104.1 picker carrega bytes sem expor path/base64 no resultado', () {
    final bytes = Uint8List.fromList([1, 2, 3, 4]);
    final result = EvidencePickerResult(
      fileName: 'panel.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: bytes.length,
      captureSource: EvidenceCaptureSource.camera,
      sha256: sha256.convert(bytes).toString(),
      bytes: bytes,
    );

    expect(result.bytes, bytes);
    final safeFields = [
      result.fileName,
      result.mimeType,
      result.sizeBytes.toString(),
      result.captureSource.name,
      result.sha256,
    ].join('|');
    expect(safeFields, isNot(contains('base64')));
    expect(safeFields, isNot(contains('file_data')));
    expect(safeFields, isNot(contains('local_path')));
    expect(safeFields, isNot(contains('C:\\')));
    expect(result.fileName, isNot(contains('/')));
  });

  test(
    'B-104.2 blob store usa referencia opaca e preserva bytes localmente',
    () async {
      final store = InMemoryEvidenceBlobStore();
      final bytes = Uint8List.fromList([9, 8, 7]);

      final ref = await store.save(bytes, contentType: 'image/png');
      final loaded = await store.load(ref);
      await store.delete(ref);

      expect(ref, startsWith('evidence-blob:'));
      expect(ref, isNot(contains('/')));
      expect(ref, isNot(contains('\\')));
      expect(loaded, bytes);
      expect(await store.load(ref), isNull);
    },
  );

  test(
    'B-104.3 attachEvidence salva blob e enfileira somente metadados seguros',
    () async {
      final queue = InMemorySyncQueueRepository();
      final blobStore = InMemoryEvidenceBlobStore();
      final wo = _order(serverId: 'wo-server-104');
      final repo = WorkOrderRepository(
        session: _session,
        syncQueue: queue,
        actionFactory: SyncActionFactory(),
        localStore: InMemoryWorkOrderLocalStore([wo]),
        evidenceBlobStore: blobStore,
      );
      final bytes = Uint8List.fromList([1, 1, 2, 3, 5]);
      await repo.load();

      final evidence = await repo.attachEvidence(
        workOrderLocalId: wo.localId,
        fileName: 'panel.jpg',
        mimeType: 'image/jpeg',
        sizeBytes: bytes.length,
        captureSource: 'camera',
        bytes: bytes,
      );
      final actions = await queue.pendingForTenant(_tenantId);
      final payload = actions.single.payload;
      final serialized = payload.toString();

      expect(evidence.localBlobRef, startsWith('evidence-blob:'));
      expect(evidence.uploadStatus, SyncStatus.pending);
      expect(payload['local_evidence_id'], evidence.localId);
      expect(payload['work_order_id'], 'wo-server-104');
      expect(serialized, isNot(contains('base64')));
      expect(serialized, isNot(contains('file_data')));
      expect(serialized, isNot(contains('local_path')));
      expect(serialized, isNot(contains('path')));
      expect(serialized, isNot(contains('tenant_id')));
      expect(serialized, isNot(contains('evidence-blob:')));
    },
  );

  test(
    'B-104.4 metadata accepted e already_applied liberam upload pendente',
    () async {
      final queue = InMemorySyncQueueRepository();
      final store = InMemoryWorkOrderLocalStore([
        _order(serverId: 'wo-server-104'),
      ]);
      final evidence = _evidence(
        serverId: null,
        syncStatus: SyncStatus.pending,
      );
      await store.saveEvidence(evidence);
      final action = SyncActionFactory().create(
        tenantId: _tenantId,
        clientActionId: evidence.localId,
        type: EvidenceSyncActionTypes.workOrderPhoto,
        payload: {
          'local_evidence_id': evidence.localId,
          'work_order_id': 'wo-server-104',
          'file_name': evidence.fileName,
          'content_type': evidence.mimeType,
          'size_bytes': evidence.sizeBytes,
          'sha256': evidence.checksum,
        },
      );
      await queue.enqueue(action);

      final first = await EvidenceSyncReplayService(
        queue: queue,
        api: _FakeEvidenceSyncApi(EvidenceSyncItemStatus.accepted),
        entityUpdater: buildEvidenceSyncEntityUpdater(store),
      ).replayTenant(_tenantId);

      await store.saveEvidence(
        (await store.findEvidence(
          evidence.localId,
        ))!.copyWith(syncStatus: SyncStatus.pending),
      );
      final replayQueue = InMemorySyncQueueRepository();
      await replayQueue.enqueue(action.copyWith(status: SyncStatus.pending));
      final replay = await EvidenceSyncReplayService(
        queue: replayQueue,
        api: _FakeEvidenceSyncApi(EvidenceSyncItemStatus.alreadyApplied),
        entityUpdater: buildEvidenceSyncEntityUpdater(store),
      ).replayTenant(_tenantId);
      final updated = await store.findEvidence(evidence.localId);

      expect(first.synced.length, 1);
      expect(replay.synced.length, 1);
      expect(updated!.serverId, 'evidence:tenant-a:${evidence.localId}');
      expect(updated.syncStatus, SyncStatus.synced);
      expect(updated.uploadStatus, SyncStatus.pending);
    },
  );

  test(
    'B-104.5 upload binario envia multipart controlado e marca synced',
    () async {
      final store = InMemoryWorkOrderLocalStore([
        _order(serverId: 'wo-server-104'),
      ]);
      final blobStore = InMemoryEvidenceBlobStore();
      final bytes = Uint8List.fromList([4, 2, 0]);
      final ref = await blobStore.save(bytes, contentType: 'image/jpeg');
      final evidence = _evidence(
        serverId: 'evidence:tenant-a:woevid-local-104',
        sizeBytes: bytes.length,
        checksum: sha256.convert(bytes).toString(),
        localBlobRef: ref,
      );
      await store.saveEvidence(evidence);
      final api = _FakeEvidenceUploadApi();

      final result = await EvidenceBinaryUploadService(
        canUpload: (_) async => true,
        store: store,
        blobStore: blobStore,
        api: api,
      ).uploadTenant(_tenantId);
      final uploaded = await store.findEvidence(evidence.localId);

      expect(result.uploaded.length, 1);
      expect(api.requests.single.evidenceId, evidence.serverId);
      expect(api.requests.single.clientEvidenceId, evidence.localId);
      expect(api.requests.single.bytes, bytes);
      expect(uploaded!.uploadStatus, SyncStatus.synced);
      expect(uploaded.uploadErrorCode, isNull);
      expect(await blobStore.load(ref), isNull);
    },
  );

  test(
    'B-104.6 conflito de upload vira conflito manual sem perder evidencia',
    () async {
      final store = InMemoryWorkOrderLocalStore([
        _order(serverId: 'wo-server-104'),
      ]);
      final blobStore = InMemoryEvidenceBlobStore();
      final bytes = Uint8List.fromList([6, 6, 6]);
      final ref = await blobStore.save(bytes, contentType: 'image/jpeg');
      final evidence = _evidence(
        serverId: 'evidence:tenant-a:woevid-local-104',
        sizeBytes: bytes.length,
        checksum: sha256.convert(bytes).toString(),
        localBlobRef: ref,
      );
      await store.saveEvidence(evidence);

      final result = await EvidenceBinaryUploadService(
        canUpload: (_) async => true,
        store: store,
        blobStore: blobStore,
        api: _FakeEvidenceUploadApi(conflict: true),
      ).uploadTenant(_tenantId);
      final updated = await store.findEvidence(evidence.localId);

      expect(result.conflicts.length, 1);
      expect(updated!.uploadStatus, SyncStatus.conflict);
      expect(updated.uploadErrorCode, 'UPLOAD_CONFLICT');
      expect(updated.fileName, evidence.fileName);
      expect(updated.localBlobRef, ref);
    },
  );

  test('B-104.7 endpoint mobile de upload permanece registrado', () {
    expect(EvidenceApiEndpoints.upload, '/api/v1/mobile/evidence-uploads');
  });

  test('B-104.8 upgrade Drift schema 3 -> 5 nao duplica colunas', () async {
    await _expectLegacyEvidenceUpgrade(fromVersion: 3);
  });

  test('B-104.9 upgrade Drift schema 4 -> 5 preserva upload fields', () async {
    await _expectLegacyEvidenceUpgrade(fromVersion: 4);
  });
}

class _EmptyWorkOrdersApi extends PendingBackendWorkOrderRemoteApi
    implements WalkingWorkOrderRemoteApi {
  const _EmptyWorkOrdersApi();

  @override
  Future<WorkOrderFetchResult> fetchAssignedOpenWorkOrders({
    String? tenantId,
  }) async => const WorkOrderFetchResult(orders: [], complete: true);
}

const _tenantId = 'tenant-a';

const _session = BootstrapSession(
  activeTenant: TenantContext(tenantId: _tenantId, displayName: 'Tenant A'),
  enabledModules: [],
  permissions: PermissionSet({'work_orders:read', 'work_orders:update'}),
);

WorkOrder _order({String? serverId}) => WorkOrder(
  localId: 'wo-local-104',
  serverId: serverId,
  tenantId: _tenantId,
  code: 'OS-104',
  title: 'B-104 evidence upload',
  customerName: 'Cliente B104',
  serviceAddress: 'Rua B104, 1',
  status: WorkOrderStatus.inService,
  priority: WorkOrderPriority.normal,
  syncStatus: SyncStatus.synced,
  createdAt: DateTime.utc(2026, 6, 17),
);

WorkOrderEvidence _evidence({
  String? serverId,
  SyncStatus syncStatus = SyncStatus.synced,
  int sizeBytes = 3,
  String checksum = 'checksum',
  String? localBlobRef = 'evidence-blob:test-ref',
}) => WorkOrderEvidence(
  localId: 'woevid-local-104',
  serverId: serverId,
  workOrderLocalId: 'wo-local-104',
  tenantId: _tenantId,
  fileName: 'panel.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: sizeBytes,
  captureSource: 'camera',
  checksum: checksum,
  syncStatus: syncStatus,
  uploadStatus: SyncStatus.pending,
  createdAt: DateTime.utc(2026, 6, 17, 12),
  localBlobRef: localBlobRef,
);

class _FakeEvidenceSyncApi implements EvidenceSyncBatchApi {
  const _FakeEvidenceSyncApi(this.status);

  final EvidenceSyncItemStatus status;

  @override
  Future<EvidenceSyncBatchResponse> sendBatch(List<SyncAction> actions) async {
    final item = EvidenceSyncItemResult(
      clientEvidenceId: actions.single.clientActionId,
      status: status,
      evidenceId: 'evidence:tenant-a:${actions.single.clientActionId}',
    );
    return EvidenceSyncBatchResponse(
      clientBatchId: 'batch-b104',
      summary: EvidenceSyncSummary(
        received: 1,
        accepted: status == EvidenceSyncItemStatus.accepted ? 1 : 0,
        rejected: 0,
        conflicts: 0,
        alreadyApplied: status == EvidenceSyncItemStatus.alreadyApplied ? 1 : 0,
      ),
      accepted: status == EvidenceSyncItemStatus.accepted ? [item] : const [],
      rejected: const [],
      conflicts: const [],
      alreadyApplied: status == EvidenceSyncItemStatus.alreadyApplied
          ? [item]
          : const [],
    );
  }
}

class _HeldMissingBlob implements EvidenceBlobStore {
  final entered = Completer<void>();
  final release = Completer<void>();
  @override
  Future<Uint8List?> load(String localBlobRef) async {
    entered.complete();
    await release.future;
    return null;
  }

  @override
  Future<void> delete(String localBlobRef) async {}
  @override
  Future<String> save(
    Uint8List bytes, {
    required String contentType,
    String? ref,
  }) async => 'unused';
}

class _FakeEvidenceUploadApi implements EvidenceUploadApi {
  _FakeEvidenceUploadApi({this.conflict = false});

  final bool conflict;
  final List<EvidenceUploadRequest> requests = [];

  @override
  Future<EvidenceUploadResponse> upload(EvidenceUploadRequest request) async {
    requests.add(request);
    if (conflict) throw const ApiConflictError();
    return EvidenceUploadResponse(
      evidenceId: request.evidenceId,
      fileId: 'file-104',
      status: 'stored',
      sizeBytes: request.sizeBytes,
      contentType: request.contentType,
      sha256: request.sha256,
      uploadedAt: DateTime.utc(2026, 6, 17, 13),
    );
  }
}

Future<void> _expectLegacyEvidenceUpgrade({required int fromVersion}) async {
  final file = await _legacyDatabaseFile(fromVersion);
  final db = AppDatabase(NativeDatabase(file));
  addTearDown(db.close);
  final store = DriftWorkOrderLocalStore(db);
  final uploadedAt = DateTime.utc(2026, 6, 17, 14);
  final evidence = WorkOrderEvidence(
    localId: 'woevid-legacy-$fromVersion',
    serverId: 'evidence:tenant-a:woevid-legacy-$fromVersion',
    workOrderLocalId: 'wo-local-104',
    tenantId: _tenantId,
    fileName: 'legacy.jpg',
    mimeType: 'image/jpeg',
    sizeBytes: 123,
    captureSource: 'camera',
    checksum: 'a' * 64,
    syncStatus: SyncStatus.synced,
    uploadStatus: SyncStatus.failed,
    createdAt: DateTime.utc(2026, 6, 17, 12),
    uploadedAt: uploadedAt,
    uploadErrorCode: 'UPLOAD_VALIDATION',
    localBlobRef: 'evidence-blob:legacy-ref',
  );

  await store.saveEvidence(evidence);
  final loaded = await store.findEvidence(evidence.localId);

  expect(loaded, isNotNull);
  expect(loaded!.serverId, evidence.serverId);
  expect(loaded.uploadStatus, SyncStatus.failed);
  expect(loaded.uploadedAt, uploadedAt);
  expect(loaded.uploadErrorCode, 'UPLOAD_VALIDATION');
  expect(loaded.localBlobRef, 'evidence-blob:legacy-ref');
}

Future<File> _legacyDatabaseFile(int version) async {
  final directory = await Directory.systemTemp.createTemp(
    'b104-drift-$version-',
  );
  addTearDown(() => directory.delete(recursive: true));
  final file = File('${directory.path}/legacy.sqlite');
  final db = sqlite3.sqlite3.open(file.path);
  try {
    if (version == 4) {
      db.execute('''
CREATE TABLE work_order_evidence (
  local_id TEXT NOT NULL PRIMARY KEY,
  work_order_local_id TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  capture_source TEXT NOT NULL,
  checksum TEXT,
  sync_status TEXT NOT NULL,
  created_at INTEGER NOT NULL
)''');
    }
    db.execute('PRAGMA user_version = $version');
  } finally {
    db.close();
  }
  return file;
}

class _FailRetryQueue extends InMemorySyncQueueRepository {
  bool failUpdate = false;
  @override
  Future<void> update(SyncAction action) async {
    if (failUpdate) throw StateError('falha-interna-de-reenvio');
    await super.update(action);
  }
}
