import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:erp_techsolutions_mobile/core/bootstrap/bootstrap_session.dart';
import 'package:erp_techsolutions_mobile/core/evidence/evidence_blob_store.dart';
import 'package:erp_techsolutions_mobile/core/network/api_error.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_action_factory.dart';
import 'package:erp_techsolutions_mobile/core/sync/sync_queue_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_local_store.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_remote_api.dart';
import 'package:erp_techsolutions_mobile/features/checklists/data/checklist_repository.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_comparison.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/checklist_models.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_process_models.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_backend_native.dart';
import 'package:erp_techsolutions_mobile/features/yard_operation/yard_operation_http.dart';
import 'package:flutter_test/flutter_test.dart';

class _Cache implements YardOperationListCache {
  Map<String, String> values = {};
  @override
  Future<Map<String, String>> load() async => {...values};
  @override
  Future<void> save(Map<String, String> values) async {
    this.values = {...values};
  }
}

class _Remote extends PendingBackendChecklistRemoteApi
    implements YardChecklistRemoteApi {
  ApiError? failure;
  int prefetched = 0;
  @override
  Future<YardProcessPage> fetchYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) async {
    if (failure != null) throw failure!;
    return const YardProcessPage(
      items: [
        YardProcessItem(
          processId: 'process',
          vehiclePlate: 'ABC1D23',
          status: 'RECEPTION',
        ),
      ],
      total: 1,
      limit: 20,
      offset: 0,
    );
  }

  @override
  Future<YardChecklistAvailability> fetchYardAvailability(
    String processId,
  ) async {
    if (failure != null) throw failure!;
    prefetched++;
    return const YardChecklistAvailability(
      processId: 'process',
      template: MobileChecklistTemplate(
        id: 'template',
        tenantId: '',
        title: 'Chegada',
        isRequired: true,
        schemaVersion: '1',
        status: 'active',
      ),
      schema: MobileChecklistSchema(
        id: 'schema',
        checklistId: 'template',
        version: '1',
        title: 'Chegada',
        fields: [
          MobileChecklistField(
            id: 'text',
            type: MobileChecklistFieldType.text,
            label: 'Observação',
            required: true,
            order: 0,
          ),
          MobileChecklistField(
            id: 'photo',
            type: MobileChecklistFieldType.photoUpload,
            label: 'Foto',
            required: false,
            order: 1,
          ),
          MobileChecklistField(
            id: 'signature',
            type: MobileChecklistFieldType.signature,
            label: 'Assinatura',
            required: false,
            order: 2,
            metadata: {'signatureRole': 'inspector'},
          ),
        ],
      ),
    );
  }

  @override
  Future<String> createYardRun({
    required String processId,
    required String clientActionId,
  }) async => 'server-run';
  @override
  Future<String> createYardExitRun({
    required String processId,
    required String clientActionId,
  }) async => throw UnimplementedError();
  @override
  Future<YardChecklistAvailability> fetchYardExitAvailability(
    String processId,
  ) async => throw UnimplementedError();
  @override
  Future<YardExitComparison> fetchYardExitComparison(String processId) async =>
      throw UnimplementedError();
}

void main() {
  late _Remote remote;
  late _Cache cache;
  late InMemoryChecklistLocalStore store;
  late InMemorySyncQueueRepository queue;
  late InMemoryEvidenceBlobStore blobs;
  late ChecklistRepository repository;
  late NativeYardOperationBackend backend;
  setUp(() {
    remote = _Remote();
    cache = _Cache();
    store = InMemoryChecklistLocalStore();
    queue = InMemorySyncQueueRepository();
    blobs = InMemoryEvidenceBlobStore();
    repository = ChecklistRepository(
      session: devBootstrapSession,
      syncQueue: queue,
      actionFactory: SyncActionFactory(
        currentUserId: () => devBootstrapSession.user.userId,
      ),
      localStore: store,
      remoteApi: remote,
      blobStore: blobs,
      allowSeedTemplates: false,
    );
    backend = NativeYardOperationBackend(
      repository,
      DioYardOperationBackend(
        Dio(),
        permissions: {'impound:yard_checklist_create'},
        isOnline: () => false,
      ),
      cache,
    );
  });
  test(
    'T-25 lista baixa modelo e permite abrir vistoria offline sem criar outro motor',
    () async {
      await backend.list(online: true);
      expect(remote.prefetched, 1);
      remote.failure = const ApiNetworkError();
      await backend.inspection('process');
      final runs = await repository.getRunsForWorkOrder('process');
      expect(runs.single.kind, MobileChecklistRunKind.yardEntry);
      expect(
        (await queue.actionsForTenant(
          devBootstrapSession.activeTenant.tenantId,
        )).single.type,
        'checklist.yard_run_create',
      );
    },
  );
  test('T-26 busca local por placa usa apenas a lista guardada', () async {
    await backend.list(online: true);
    remote.failure = const ApiNetworkError();
    final page = await backend.list(online: false, search: 'ABC-1D23');
    expect(page.cached, true);
    expect(page.items.single.vehiclePlate, 'ABC1D23');
    expect((await backend.list(online: false, search: 'ZZZ')).items, isEmpty);
  });
  test(
    'T-27 servidor recusou acesso: não disfarça 403 com cache antigo',
    () async {
      await backend.list(online: true);
      remote.failure = const ApiForbiddenError();
      await expectLater(
        backend.list(online: true),
        throwsA(isA<ApiForbiddenError>()),
      );
      expect(cache.values, isNotEmpty);
    },
  );
  test(
    'T-28 atualização e retorno offline conservam resposta, foto, assinatura e fila',
    () async {
      await backend.list(online: true);
      remote.failure = const ApiNetworkError();
      await backend.inspection('process');
      final run = (await repository.getRunsForWorkOrder('process')).single;
      await repository.saveAnswer(
        runId: run.localId,
        answer: MobileChecklistAnswer(
          fieldId: 'text',
          textValue: 'Conferido sem rede',
          answeredAt: DateTime.utc(2027),
        ),
      );
      final photoBytes = Uint8List.fromList([1, 2, 3, 4]);
      final photo = await repository.addAttachment(
        runId: run.localId,
        fieldId: 'photo',
        fileName: 'foto.jpg',
        mimeType: 'image/jpeg',
        bytes: photoBytes,
      );
      await repository.confirmSignature(
        runId: run.localId,
        fieldId: 'signature',
        role: 'inspector',
        name: 'Vistoriador de teste',
        bytes: Uint8List.fromList([5, 6, 7]),
      );
      final before = await queue.actionsForTenant(
        devBootstrapSession.activeTenant.tenantId,
      );
      remote.failure = null;
      await backend.list(online: true);
      final offline = await backend.list(online: false);
      expect(offline.items.single.awaitingSend, true);
      final restored = await store.loadRun(run.localId);
      expect(restored!.answers['text']!.textValue, 'Conferido sem rede');
      expect(restored.answers['signature']!.textValue, contains('signed'));
      expect(await blobs.load(photo.localBlobRef!), photoBytes);
      expect(
        await queue.actionsForTenant(devBootstrapSession.activeTenant.tenantId),
        before,
      );
    },
  );
}
