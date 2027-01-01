import 'dart:convert';
import 'dart:typed_data';
import 'package:dio/dio.dart';

import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/auth/session_http_client.dart';
import '../../core/local_db/database_provider.dart';
import '../../core/local_db/local_form_draft.dart';
import '../../core/network/connectivity_repository.dart';
import '../../core/network/http_client.dart';
import '../../core/network/api_error.dart';
import '../checklists/data/checklist_repository.dart';
import '../checklists/data/yard_entry_photo_upload.dart';
import '../../core/evidence/evidence_picker.dart';
import '../../core/evidence/evidence_blob_store.dart';
import '../checklists/domain/checklist_models.dart';
import '../checklists/domain/yard_process_models.dart';
import '../checklists/ui/checklist_run_screen.dart';
import 'yard_fleet.dart';
import 'yard_operation_backend.dart';
import 'yard_operation_http.dart';

YardOperationBackend createYardOperationBackend(Ref ref) {
  final session = ref.watch(bootstrapSessionProvider).requireValue;
  return NativeYardOperationBackend(
    ref.watch(checklistRepositoryProvider),
    DioYardOperationBackend(
      sessionHttpClient(ref, const ApiConfig()),
      permissions: session.permissions.permissions,
      isOnline: () => ref.read(networkStatusProvider) == NetworkStatus.online,
    ),
    NativeYardOperationListCache(
      LocalFormDraft(
        ref.watch(appDatabaseProvider),
        session,
        form: 'yard_operation',
        recordId: 'arrivals',
        fieldId: 'list',
      ),
    ),
    photos: ref.watch(yardEntryPhotoServiceProvider),
    blobs: ref.watch(evidenceBlobStoreProvider),
  );
}

class NativeYardOperationBackend extends YardOperationBackend {
  NativeYardOperationBackend(
    this.repository,
    this.remote,
    this.cache, {
    this.photos,
    this.blobs,
  });
  final ChecklistRepository repository;
  final DioYardOperationBackend remote;
  final YardOperationListCache cache;
  final YardEntryPhotoService? photos;
  final EvidenceBlobStore? blobs;

  @override
  bool get supportsArrivalPhotos =>
      photos != null && remote.supportsArrivalPhotos;
  @override
  bool get canCompare => remote.canCompare;
  @override
  bool get canCreateInspection => remote.canCreateInspection;
  @override
  bool get canReadInspection => remote.canReadInspection;
  @override
  bool get canViewFleet => remote.canViewFleet;
  // Posição de veículo não fica guardada no aparelho.
  @override
  Future<YardFleet> fleet() => remote.fleet();
  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async {
    if (!supportsArrivalPhotos) {
      throw StateError('Sem permissão para fotos da chegada.');
    }
    final service = photos!;
    if (online) {
      try {
        await service.refreshPlan(processId);
      } on ApiNetworkError {
        /* Usa o plano já baixado. */
      } on ApiTimeoutError {
        /* Usa o plano já baixado. */
      }
    }
    final plan = await service.loadPlan(processId);
    if (plan == null) {
      throw StateError('Conecte-se para baixar as posições das fotos.');
    }
    var stored = <YardArrivalPhoto>[];
    if (online && remote.isOnline()) {
      try {
        stored = await remote.storedArrivalPhotos(processId);
      } on DioException catch (error) {
        if (error.response != null) rethrow;
      }
    }
    return YardArrivalPhotos(
      requirements: plan.requirements,
      photos: [
        ...stored,
        for (final position in plan.storedPositions)
          if (!stored.any((photo) => photo.position == position))
            YardArrivalPhoto(position: position, status: 'Enviada'),
        for (final draft in await service.loadDrafts(processId))
          if (draft.localBlobRef != null ||
              !stored.any((photo) => photo.position == draft.position))
            YardArrivalPhoto(
              position: draft.position,
              status: draft.status.label,
              bytes: draft.localBlobRef == null
                  ? null
                  : await blobs?.load(draft.localBlobRef!),
            ),
      ],
    );
  }

  @override
  Future<Uint8List> loadArrivalPhoto(String processId, String photoId) =>
      remote.loadArrivalPhoto(processId, photoId);

  @override
  Future<String> saveArrivalPhoto({
    required String processId,
    required String position,
    required String clientActionId,
    required EvidencePickerResult picked,
  }) async {
    if (!supportsArrivalPhotos) {
      throw StateError('Sem permissão para fotos da chegada.');
    }
    await photos!.capture(
      processId: processId,
      position: position,
      picked: picked,
    );
    return 'queued';
  }

  @override
  bool get onlineOnly => false;
  @override
  bool get canReceive => remote.canReceive;

  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async {
    // Uma chave por consulta: a pesquisa por placa não substitui a lista geral.
    final key = jsonEncode([search.trim(), offset]);
    final saved = await cache.load();
    if (online) {
      try {
        final page = await repository.listYardProcesses(
          search: search,
          offset: offset,
        );
        final rows = [
          for (final i in page.items)
            {
              'process_id': i.processId,
              'status': i.status,
              'vehicle_plate': i.vehiclePlate,
              'yard_name': i.yardName,
              'yard_id': i.yardId,
              'vehicle_inspection_type': i.vehicleInspectionType,
              'entry_inspection_status': i.entryInspectionStatus,
            },
        ];
        await cache.save({
          ...saved,
          key: jsonEncode({
            'items': rows,
            'more': offset + rows.length < page.total,
          }),
        });
        for (final item in page.items) {
          try {
            await repository.cacheYardAvailability(item.processId);
          } on ApiError {
            // A lista pode ser lida sem haver modelo publicado para um item.
            // Sem modelo baixado, a tela recusa abrir offline, sem inventar um.
          }
        }
        return YardOperationPage(
          page.items,
          hasMore: offset + rows.length < page.total,
        );
      } on ApiNetworkError {
        if (!saved.containsKey(key)) rethrow;
      } on ApiTimeoutError {
        if (!saved.containsKey(key)) rethrow;
      }
    }
    final encoded = saved[key];
    if (encoded == null && saved.isEmpty) {
      throw StateError('Conecte-se para baixar os veículos.');
    }
    final data = encoded == null
        ? <String, dynamic>{
            'items': [
              for (final entry in saved.values)
                ...(jsonDecode(entry) as Map<String, dynamic>)['items'] as List,
            ],
            'more': false,
          }
        : jsonDecode(encoded) as Map<String, dynamic>;
    final items = <YardProcessItem>[];
    final seen = <String>{};
    final plate = search.toUpperCase().replaceAll(RegExp('[^A-Z0-9]'), '');
    for (final row in data['items'] as List) {
      final item = YardProcessItem.fromJson(
        Map<String, dynamic>.from(row as Map),
      );
      if (!seen.add(item.processId)) continue;
      if (plate.isNotEmpty &&
          !(item.vehiclePlate ?? '')
              .toUpperCase()
              .replaceAll(RegExp('[^A-Z0-9]'), '')
              .contains(plate)) {
        continue;
      }
      items.add(
        item.copyWith(
          awaitingSend: (await repository.localRunIdsWithPendingActions(
            item.processId,
          )).isNotEmpty,
        ),
      );
    }
    return YardOperationPage(
      items,
      cached: true,
      hasMore: data['more'] == true,
    );
  }

  @override
  Future<Widget> inspection(String processId) async {
    // O motor local cria a vistoria; quem só consulta lê a do servidor.
    if (!canCreateInspection) return remote.inspection(processId);
    // O motor existente guarda respostas, imagens e assinatura na fila local.
    final run = await repository.prepareYardEntryRun(processId);
    return ChecklistRunScreen(
      checklistId: run.checklistId,
      workOrderId: processId,
      kind: MobileChecklistRunKind.yardEntry,
    );
  }

  @override
  Future<List<YardCollectionValue>?> compare(String processId) =>
      remote.compare(processId);
  @override
  Future<YardReception> reception(String processId) =>
      remote.reception(processId);
  @override
  Future<void> receive(String processId) => remote.receive(processId);
}

class NativeYardOperationListCache implements YardOperationListCache {
  NativeYardOperationListCache(this.draft);
  final LocalFormDraft draft;
  @override
  Future<Map<String, String>> load() => draft.load();
  @override
  Future<void> save(Map<String, String> values) => draft.save(values);
}
