import 'dart:async';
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
import 'package:erp_techsolutions_mobile/features/checklists/data/yard_entry_photo_upload.dart';
import 'package:erp_techsolutions_mobile/features/checklists/domain/yard_entry_photo.dart';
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

  /// Segura a descida do modelo; os veículos vêm de [ids].
  Completer<void>? gate;
  List<String> ids = ['process'];
  @override
  Future<YardProcessPage> fetchYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) async {
    if (failure != null) throw failure!;
    return YardProcessPage(
      items: [
        for (final id in ids)
          YardProcessItem(
            processId: id,
            vehiclePlate: 'ABC1D23',
            status: 'RECEPTION',
          ),
      ],
      total: ids.length,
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
    await gate?.future;
    return YardChecklistAvailability(
      processId: processId,
      template: const MobileChecklistTemplate(
        id: 'template',
        tenantId: '',
        title: 'Chegada',
        isRequired: true,
        schemaVersion: '1',
        status: 'active',
      ),
      schema: const MobileChecklistSchema(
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

class _Plan implements YardEntryPhotoService {
  ApiError? failure;
  @override
  Future<void> refreshPlan(String processId) async {
    if (failure != null) throw failure!;
  }

  @override
  Future<YardEntryPhotoPlan?> loadPlan(String processId) async =>
      YardEntryPhotoPlan(
        requirements: const [
          YardPhotoRequirement(
            position: 'front',
            label: 'Frente',
            required: true,
          ),
        ],
        storedPositions: const {},
        fetchedAt: DateTime.utc(2027),
      );
  @override
  Future<List<YardEntryPhotoDraft>> loadDrafts(String processId) async => [];
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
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
  test(
    'a lista aparece antes dos modelos, e abrir espera o que desce',
    () async {
      remote
        ..gate = Completer<void>()
        ..ids = ['process', 'outro'];
      final page = await backend
          .list(online: true)
          .timeout(const Duration(seconds: 1));
      expect(page.items.length, 2);
      expect(remote.prefetched, 1);

      final opening = backend.inspection('process');
      await pumpEventQueue();
      expect(remote.prefetched, 1, reason: 'uma descida por veículo');
      remote.gate!.complete();
      await opening;
      await pumpEventQueue();
      expect((await repository.getRunsForWorkOrder('process')).length, 1);
      expect((await repository.getRunsForWorkOrder('outro')).length, 1);
    },
  );
  test('uma lista nova interrompe a descida da anterior', () async {
    remote
      ..gate = Completer<void>()
      ..ids = ['a', 'b', 'c'];
    await backend.list(online: true).timeout(const Duration(seconds: 1));
    remote.ids = [];
    await backend.list(online: true);
    remote.gate!.complete();
    await pumpEventQueue();
    expect(remote.prefetched, 1);
  });
  test(
    'servidor fora usa as posições já baixadas; acesso negado não',
    () async {
      final plan = _Plan();
      final dio = Dio()
        ..interceptors.add(
          InterceptorsWrapper(
            onRequest: (o, h) => h.reject(
              DioException(
                requestOptions: o,
                type: DioExceptionType.badResponse,
                response: Response(requestOptions: o, statusCode: 503),
              ),
            ),
          ),
        );
      final photos = NativeYardOperationBackend(
        repository,
        DioYardOperationBackend(
          dio,
          permissions: {'impound:read', 'impound:record_entry_inspection'},
          isOnline: () => true,
        ),
        cache,
        photos: plan,
      );
      for (final failure in const [
        ApiServerError(statusCode: 503),
        ApiNetworkError(),
        ApiTimeoutError(),
      ]) {
        plan.failure = failure;
        final result = await photos.arrivalPhotos('process', online: true);
        expect(result.requirements.single.position, 'front');
      }
      plan.failure = const ApiForbiddenError();
      await expectLater(
        photos.arrivalPhotos('process', online: true),
        throwsA(isA<ApiForbiddenError>()),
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
