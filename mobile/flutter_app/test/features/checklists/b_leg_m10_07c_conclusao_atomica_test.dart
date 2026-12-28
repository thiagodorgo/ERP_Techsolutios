import 'dart:io';
import 'dart:typed_data';

import 'package:drift/native.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_repository.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/local_db/app_database.dart';
import 'package:erp_techsolutions_mobile/core/local_db/database_provider.dart';
import 'package:erp_techsolutions_mobile/core/network/api_contracts.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_models.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_providers.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_comparison.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

const _runId = 'vistoria-entrega-local';
const _serverRunId = 'vistoria-entrega-servidor';
const _workOrderId = 'os-guincho';
const _fieldId = 'estado';
const _photoFieldId = 'foto';
const _queueError = 'falha ao gravar conclusão na fila';

String get _tenantId => devBootstrapSession.activeTenant.tenantId;
String get _userId => devBootstrapSession.user.userId;

const _schema = MobileChecklistSchema(
  id: 'vistoria-guincho',
  checklistId: 'vistoria-guincho',
  version: '1',
  title: 'Vistoria de entrega',
  fields: [
    MobileChecklistField(
      id: _fieldId,
      type: MobileChecklistFieldType.text,
      label: 'Estado do veículo',
      required: true,
      order: 1,
    ),
    MobileChecklistField(
      id: _photoFieldId,
      type: MobileChecklistFieldType.photoUpload,
      label: 'Foto do veículo',
      required: false,
      order: 2,
    ),
  ],
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late Directory directory;
  late AppDatabase database;
  late ProviderContainer providers;

  void open() {
    database = AppDatabase(
      NativeDatabase(File('${directory.path}/app.sqlite')),
    );
    providers = ProviderContainer(
      overrides: [
        appDatabaseProvider.overrideWithValue(database),
        bootstrapSessionProvider.overrideWith((_) async => devBootstrapSession),
        syncActionFactoryProvider.overrideWithValue(
          SyncActionFactory(currentUserId: () => _userId),
        ),
        evidenceBlobStoreProvider.overrideWithValue(
          FileEvidenceBlobStore(rootPath: directory.path),
        ),
      ],
    );
  }

  Future<void> close() async {
    providers.dispose();
    await database.close();
  }

  Future<void> reopen() async {
    await close();
    open();
  }

  ChecklistRepository repository() =>
      providers.read(checklistRepositoryProvider);
  Future<MobileChecklistRun> loadRun() async =>
      (await providers.read(checklistLocalStoreProvider).loadRun(_runId))!;
  Future<List<SyncAction>> loadQueue() =>
      providers.read(syncQueueRepositoryProvider).actionsForTenant(_tenantId);

  Future<void> answer(String value) => repository().saveAnswer(
    runId: _runId,
    answer: MobileChecklistAnswer(
      fieldId: _fieldId,
      textValue: value,
      answeredAt: DateTime.utc(2026, 12, 27, 9),
    ),
  );

  setUp(() async {
    directory = await Directory.systemTemp.createTemp('m10-07c-vistoria-');
    open();
    await providers
        .read(checklistLocalStoreProvider)
        .saveRun(
          MobileChecklistRun(
            localId: _runId,
            serverId: _serverRunId,
            tenantId: _tenantId,
            checklistId: _schema.checklistId,
            workOrderId: _workOrderId,
            schemaVersion: _schema.version,
            kind: MobileChecklistRunKind.delivery,
            status: MobileChecklistRunStatus.inProgress,
            executedByUserId: _userId,
            startedAt: DateTime.utc(2026, 12, 27, 8),
            syncStatus: SyncStatus.synced,
            answers: const {},
          ),
        );
    await answer('Risco na porta');
  });
  tearDown(close);

  test('T-07C-05 falha na fila mantém vistoria editável ao reabrir', () async {
    final bytes = Uint8List.fromList([255, 216, 255, 217]);
    final photo = await repository().addAttachment(
      runId: _runId,
      fieldId: _photoFieldId,
      fileName: 'porta.jpg',
      mimeType: 'image/jpeg',
      bytes: bytes,
    );
    final originalActions = await loadQueue();
    expect(originalActions, hasLength(2));
    await database.customStatement(
      'CREATE TRIGGER falha_na_conclusao BEFORE INSERT ON sync_actions '
      "WHEN NEW.type = '${ChecklistSyncActionTypes.runComplete}' "
      "BEGIN SELECT RAISE(ABORT, '$_queueError'); END",
    );

    await expectLater(
      repository().completeRun(runId: _runId, schema: _schema),
      throwsA(
        predicate((Object error) => error.toString().contains(_queueError)),
      ),
    );
    await reopen();

    final run = await loadRun();
    expect(run.status, MobileChecklistRunStatus.inProgress);
    expect(run.completedAt, isNull);
    expect(run.syncStatus, SyncStatus.synced);
    expect(run.answers[_fieldId]?.textValue, 'Risco na porta');
    final attachments = await providers
        .read(checklistLocalStoreProvider)
        .loadAttachments(_runId, _photoFieldId);
    final savedPhoto = attachments.single;
    expect(savedPhoto.localId, photo.localId);
    expect(savedPhoto.localBlobRef, photo.localBlobRef);
    expect(
      await providers
          .read(evidenceBlobStoreProvider)
          .load(savedPhoto.localBlobRef!),
      bytes,
    );
    final actions = await loadQueue();
    expect(
      {for (final action in actions) action.clientActionId: action.payload},
      {
        for (final action in originalActions)
          action.clientActionId: action.payload,
      },
    );
    await answer('Risco na porta dianteira');
    expect(
      (await loadRun()).answers[_fieldId]?.textValue,
      'Risco na porta dianteira',
    );
    await database.customStatement('DROP TRIGGER falha_na_conclusao');
    await repository().completeRun(runId: _runId, schema: _schema);
    await reopen();
    expect((await loadRun()).status, MobileChecklistRunStatus.completed);
    expect(
      (await loadQueue()).where(
        (action) => action.type == ChecklistSyncActionTypes.runComplete,
      ),
      hasLength(1),
    );
  });

  test(
    'T-07C-07 reabre a conclusão e a ação pendente com os mesmos IDs',
    () async {
      await repository().recordDivergences(
        runId: _runId,
        divergences: const [
          ChecklistDivergence(
            fieldId: _fieldId,
            label: 'Estado do veículo',
            collectionValue: 'Sem riscos',
            deliveryValue: 'Risco na porta',
          ),
        ],
      );
      final previousIds = (await loadQueue())
          .map((action) => action.clientActionId)
          .toSet();
      await repository().completeRun(runId: _runId, schema: _schema);
      final actionBeforeRestart = (await loadQueue()).singleWhere(
        (action) => !previousIds.contains(action.clientActionId),
      );
      final completedAt = (await loadRun()).completedAt;
      await reopen();

      final runs = await providers
          .read(checklistLocalStoreProvider)
          .loadRunsForWorkOrder(_workOrderId);
      final run = runs.single;
      expect(run.status, MobileChecklistRunStatus.completed);
      expect(run.syncStatus, SyncStatus.pending);
      expect(run.localId, _runId);
      expect(run.serverId, _serverRunId);
      expect(run.completedAt, completedAt);
      expect(run.answers[_fieldId]?.textValue, 'Risco na porta');

      final pending = await providers
          .read(syncQueueRepositoryProvider)
          .pendingForTenant(_tenantId);
      final completions = pending.where(
        (action) => action.type == ChecklistSyncActionTypes.runComplete,
      );
      expect(completions, hasLength(1));
      final completion = completions.single;
      expect(completion.clientActionId, actionBeforeRestart.clientActionId);
      expect(completion.tenantId, _tenantId);
      expect(completion.userId, _userId);
      expect(completion.status, SyncStatus.pending);
      final timestamp = completion.payload['completed_at'] as String;
      expect(
        DateTime.parse(timestamp).millisecondsSinceEpoch,
        completedAt!.millisecondsSinceEpoch,
      );
      expect(completion.payload, actionBeforeRestart.payload);
      expect(completion.payload, {
        'local_run_id': _runId,
        'server_run_id': _serverRunId,
        'completed_at': timestamp,
        'answer_count': 1,
        'has_divergence': true,
      });
    },
  );
}
