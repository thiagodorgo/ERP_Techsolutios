import 'dart:async';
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
import '../../core/sync/auto_sync_coordinator.dart';
import 'yard_fleet.dart';
import 'yard_operation_backend.dart';
import 'yard_operation_http.dart';

YardOperationBackend createYardOperationBackend(Ref ref) {
  final session = ref.watch(bootstrapSessionProvider).requireValue;
  final backend = NativeYardOperationBackend(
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
    onPhotoSaved: () =>
        ref.read(autoSyncCoordinatorProvider.notifier).sendEntryPhotos(),
    blobs: ref.watch(evidenceBlobStoreProvider),
  );
  ref.onDispose(backend.stop);
  return backend;
}

class NativeYardOperationBackend extends YardOperationBackend {
  NativeYardOperationBackend(
    this.repository,
    this.remote,
    this.cache, {
    this.photos,
    this.blobs,
    this.onPhotoSaved,
  });
  final ChecklistRepository repository;
  final DioYardOperationBackend remote;
  final YardOperationListCache cache;
  final YardEntryPhotoService? photos;
  final EvidenceBlobStore? blobs;

  /// A foto guardada no aparelho já pode sair.
  final Future<void> Function()? onPhotoSaved;
  final _downloads = <String, Completer<void>>{};
  int _round = 0;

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
      } on ApiUnauthorizedError {
        rethrow;
      } on ApiError {
        // Sem rede ou servidor fora: usa o plano já baixado.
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
        final status = error.response?.statusCode;
        if (status != null && status < 500) rethrow;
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
    unawaited(onPhotoSaved?.call());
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
        unawaited(_downloadModels(page.items));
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

  /// Os modelos descem depois de a lista aparecer, um de cada vez. Uma lista
  /// nova interrompe a descida da anterior.
  Future<void> _downloadModels(List<YardProcessItem> items) async {
    final round = ++_round;
    for (final item in items) {
      if (round != _round) return;
      // A vistoria deste veículo já está baixando o mesmo modelo.
      if (_downloads.containsKey(item.processId)) continue;
      try {
        await _exclusive(
          item.processId,
          () => repository.cacheYardAvailability(item.processId),
        );
      } catch (_) {
        // A lista pode ser lida sem haver modelo publicado para um item.
        // Sem modelo baixado, a tela recusa abrir offline, sem inventar um.
      }
    }
  }

  /// Uma descida por veículo: duas ao mesmo tempo criariam duas vistorias.
  Future<T> _exclusive<T>(String processId, Future<T> Function() run) async {
    while (_downloads[processId] != null) {
      await _downloads[processId]!.future;
    }
    final done = Completer<void>();
    _downloads[processId] = done;
    try {
      return await run();
    } finally {
      _downloads.remove(processId);
      done.complete();
    }
  }

  /// A sessão acabou: nenhum outro modelo desce.
  void stop() => _round++;

  @override
  Future<Widget> inspection(String processId) async {
    // O motor local cria a vistoria; quem só consulta lê a do servidor.
    if (!canCreateInspection) return remote.inspection(processId);
    // O motor existente guarda respostas, imagens e assinatura na fila local.
    final run = await _exclusive(
      processId,
      () => repository.prepareYardEntryRun(processId),
    );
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
