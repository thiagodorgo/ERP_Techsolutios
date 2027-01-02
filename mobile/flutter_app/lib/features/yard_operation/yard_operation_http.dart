import 'package:dio/dio.dart';
import 'dart:typed_data';
import 'package:flutter/widgets.dart';
import '../../core/evidence/evidence_picker.dart';
import '../../core/network/api_contracts.dart';

import '../checklists/data/checklist_remote_api.dart';
import 'yard_fleet.dart';
import 'yard_operation_backend.dart';
import 'yard_online_inspection_screen.dart';

Map<String, dynamic> yardResponseData(Object? body) {
  if (body is! Map) throw const FormatException('Resposta inválida.');
  final data = body['data'] ?? body;
  if (data is! Map) throw const FormatException('Resposta inválida.');
  return Map<String, dynamic>.from(data);
}

String yardStoredAttachmentId(
  Response<dynamic> response, {
  required String runId,
  required String componentId,
}) {
  final data = yardResponseData(response.data);
  final id = data['id'];
  final stored = data['status'] == 'stored';
  final legacyStored =
      response.statusCode == 201 &&
      !data.containsKey('status') &&
      data['runId'] == runId &&
      data['componentId'] == componentId;
  if (id is! String || id.trim().isEmpty || (!stored && !legacyStored)) {
    throw const FormatException('Armazenamento não confirmado.');
  }
  return id;
}

/// Recebe exclusivamente o cliente já autenticado da casca, sem guardar token,
/// bootstrap ou evidências no navegador. A API decide o pátio e as permissões.
class DioYardOperationBackend extends YardOperationBackend {
  DioYardOperationBackend(
    this.client, {
    required this.permissions,
    required this.isOnline,
  });
  final Dio client;
  final Set<String> permissions;
  final bool Function() isOnline;

  @override
  bool get onlineOnly => true;
  @override
  bool get supportsArrivalPhotos =>
      permissions.contains('impound:record_entry_inspection') ||
      permissions.contains('screen:patios:processo:fotos');
  @override
  bool get canCompare =>
      permissions.contains('impound:read') &&
      permissions.contains('checklist_runs:read');
  @override
  bool get canCreateInspection =>
      permissions.contains('impound:yard_checklist_create');
  @override
  bool get canReadInspection =>
      permissions.contains('impound:read') &&
      permissions.contains('checklist_runs:read');

  @override
  bool get canViewFleet =>
      permissions.contains('impound:read') &&
      permissions.contains('impound:receive');

  /// O servidor devolve só a frota dos pátios desta pessoa.
  @override
  Future<YardFleet> fleet() async {
    if (!canViewFleet) throw YardFleetFailure.denied;
    if (!isOnline()) throw YardFleetFailure.offline;
    try {
      return YardFleet.fromJson(
        yardResponseData((await client.get('/api/v1/mobile/yard-fleet')).data),
      );
    } on DioException catch (error) {
      throw switch (error.response?.statusCode) {
        401 || 403 => YardFleetFailure.denied,
        null => YardFleetFailure.offline,
        _ => YardFleetFailure.failed,
      };
    }
  }

  @override
  Future<YardArrivalPhotos> arrivalPhotos(
    String processId, {
    required bool online,
  }) async {
    requireOnline();
    if (!supportsArrivalPhotos) {
      throw StateError('Sem permissão para fotos da chegada.');
    }
    final available = await DioChecklistRemoteApi(
      client,
    ).fetchYardAvailability(processId);
    return YardArrivalPhotos(
      requirements: available.photoRequirements ?? [],
      photos: await storedArrivalPhotos(processId),
    );
  }

  Future<List<YardArrivalPhoto>> storedArrivalPhotos(String processId) async {
    requireOnline();
    if (!permissions.contains('impound:read')) {
      throw StateError('Sem permissão para ver fotos.');
    }
    final photos = <YardArrivalPhoto>[];
    try {
      final response = (await client.get(
        YardEntryPhotoApiEndpoints.inspection(processId),
      )).data;
      final list = response is Map ? response['photos'] : null;
      if (list is List) {
        for (final p in list.whereType<Map>()) {
          if (p['stage'] == 'ENTRY' &&
              p['position'] is String &&
              p['status'] == 'stored') {
            photos.add(
              YardArrivalPhoto(
                position: p['position'] as String,
                status: 'Enviada',
                serverId: p['id'] is String ? p['id'] as String : null,
              ),
            );
          }
        }
      }
    } on DioException catch (error) {
      final body = error.response?.data;
      final detail = body is Map ? body['error'] : null;
      if (error.response?.statusCode != 404 ||
          detail is! Map ||
          detail['reason'] != 'inspection_not_found') {
        rethrow;
      }
    }
    return photos;
  }

  @override
  Future<Uint8List> loadArrivalPhoto(String processId, String photoId) async {
    requireOnline();
    if (!permissions.contains('impound:read')) {
      throw StateError('Sem permissão para ver fotos.');
    }
    final response = await client.get<List<int>>(
      '${YardEntryPhotoApiEndpoints.photos(processId)}/${Uri.encodeComponent(photoId)}/download',
      options: Options(responseType: ResponseType.bytes),
    );
    final bytes = response.data;
    if (bytes == null || bytes.isEmpty) {
      throw const FormatException('Foto indisponível.');
    }
    return Uint8List.fromList(bytes);
  }

  @override
  Future<String> saveArrivalPhoto({
    required String processId,
    required String position,
    required String clientActionId,
    required EvidencePickerResult picked,
  }) async {
    requireOnline();
    if (!supportsArrivalPhotos) {
      throw StateError('Sem permissão para fotos da chegada.');
    }
    if (picked.bytes == null) throw StateError('Foto sem conteúdo.');
    try {
      await client.get(YardEntryPhotoApiEndpoints.inspection(processId));
    } on DioException catch (error) {
      final body = error.response?.data;
      final detail = body is Map ? body['error'] : null;
      if (error.response?.statusCode != 404 ||
          detail is! Map ||
          detail['reason'] != 'inspection_not_found') {
        rethrow;
      }
      requireOnline();
      await client.put(
        YardEntryPhotoApiEndpoints.inspection(processId),
        data: {
          'inspected_at': DateTime.now().toUtc().toIso8601String(),
          'expected_draft_revision': 'none',
        },
      );
    }
    requireOnline();
    final data = yardResponseData(
      (await client.post(
        YardEntryPhotoApiEndpoints.photos(processId),
        data: FormData.fromMap({
          'stage': 'ENTRY',
          'position': position,
          'client_action_id': clientActionId,
          'file': MultipartFile.fromBytes(
            picked.bytes!,
            filename: picked.fileName,
            contentType: DioMediaType.parse(picked.mimeType),
          ),
        }),
      )).data,
    );
    final status = data['status'];
    if (status is! String) {
      throw const FormatException('Confirmação da foto ausente.');
    }
    return status;
  }

  @override
  bool get canReceive =>
      permissions.contains('impound:receive') &&
      permissions.contains('impound:transition');

  void requireOnline() {
    if (!isOnline()) throw StateError('Conecte-se à internet.');
  }

  @override
  Future<YardOperationPage> list({
    required bool online,
    String search = '',
    int offset = 0,
  }) async {
    requireOnline();
    if (!online) throw StateError('Conecte-se à internet.');
    // Sem status=ACTIVE_CUSTODY: a chegada também está em RECEPTION.
    final page = await DioChecklistRemoteApi(
      client,
    ).fetchYardProcesses(search: search, offset: offset);
    return YardOperationPage(
      page.items,
      hasMore: page.offset + page.items.length < page.total,
    );
  }

  @override
  Future<Widget> inspection(String processId) async {
    requireOnline();
    return YardOnlineInspectionScreen(
      client: client,
      processId: processId,
      isOnline: isOnline,
      permissions: permissions,
      canCreate: canCreateInspection,
      canUpdate: permissions.contains('checklist_runs:update'),
    );
  }

  @override
  Future<YardReception> reception(String processId) async {
    requireOnline();
    final data = yardResponseData(
      (await client.get(
        '/api/v1/impound-processes/${Uri.encodeComponent(processId)}',
      )).data,
    );
    return YardReception(
      canReceive: canReceive && data['canReceiveVehicle'] == true,
      confirmed: data['status'] == 'ACTIVE_CUSTODY',
    );
  }

  @override
  Future<void> receive(String processId) async {
    requireOnline();
    if (!canReceive || !(await reception(processId)).canReceive) {
      throw StateError('Recepção não liberada.');
    }
    requireOnline();
    final result = yardResponseData(
      (await client.post(
        '/api/v1/impound-processes/${Uri.encodeComponent(processId)}/transitions',
        data: {'to': 'ACTIVE_CUSTODY'},
      )).data,
    );
    if (result['status'] != 'ACTIVE_CUSTODY') {
      throw StateError('Confirmação não recebida.');
    }
  }

  @override
  Future<List<YardCollectionValue>?> compare(String processId) async {
    requireOnline();
    if (!canCompare) throw StateError('Sem permissão para comparar vistorias.');
    final body = (await client.get(
      '/api/v1/impound-processes/${Uri.encodeComponent(processId)}/checklist-runs',
    )).data;
    // A lista vem na raiz; respostas com `data` continuam aceitas.
    final data = body is Map ? body['data'] ?? body : null;
    final list = data is List ? data : (data is Map ? data['items'] : null);
    if (list is! List) throw const FormatException('Vistorias indisponíveis.');
    final runs = list
        .whereType<Map>()
        .where(
          (r) =>
              r['supersededByRunId'] == null &&
              (r['currentRunId'] == null || r['currentRunId'] == r['id']),
        )
        .toList();
    final collection = runs.where((r) => r['role'] == 'collection').toList();
    final arrival = runs.where((r) => r['role'] == 'custody_yard').toList();
    if (collection.isEmpty) return null;
    if (arrival.isEmpty) throw const YardArrivalMissing();
    // Nunca escolher entre versões ambíguas nem tratar falta como igualdade.
    if (collection.length != 1 || arrival.length != 1) {
      throw StateError('Não foi possível identificar as vistorias vigentes.');
    }
    final before = await _comparison(collection.single['id'] as String);
    final after = await _comparison(arrival.single['id'] as String);
    return compareYardCollection(before, after);
  }

  Future<Map<String, dynamic>> _comparison(String id) async {
    requireOnline();
    return yardResponseData(
      (await client.get(
        '/api/v1/mobile/checklist-runs/${Uri.encodeComponent(id)}/comparison',
      )).data,
    );
  }
}

/// Compara somente a mesma chave semântica e o mesmo tipo, mesmo quando a
/// entrada e a coleta foram publicadas em modelos diferentes. Sem par, mostra
/// ausência em vez de fabricar igualdade.
List<YardCollectionValue> compareYardCollection(
  Map<String, dynamic> before,
  Map<String, dynamic> after,
) {
  Map<String, ({String label, String type, String value})> values(
    Map<String, dynamic> source,
  ) {
    final template = source['template'];
    if (template is! Map ||
        template['components'] is! List ||
        source['answers'] is! List) {
      throw const FormatException('Modelo indisponível.');
    }
    final answers = {
      for (final a in (source['answers'] as List).whereType<Map>())
        a['componentId']: a['value'],
    };
    final result = <String, ({String label, String type, String value})>{};
    for (final c in (template['components'] as List).whereType<Map>()) {
      if (c['type'] == 'signature' || c['type'] == 'acknowledgement') continue;
      final key = c['componentKey'];
      if (key is! String || key.isEmpty || result.containsKey(key)) {
        throw const FormatException('Campo ambíguo.');
      }
      result[key] = (
        label: '${c['label'] ?? key}',
        type: '${c['type']}',
        value: '${answers[c['id']] ?? 'Não respondido'}',
      );
    }
    return result;
  }

  final collection = values(before);
  final arrival = values(after);
  return [
    for (final key in {...collection.keys, ...arrival.keys})
      YardCollectionValue(
        arrival[key]?.label ?? collection[key]!.label,
        collection[key]?.value ?? 'Sem campo correspondente',
        collection[key] != null &&
                arrival[key] != null &&
                collection[key]!.type != arrival[key]!.type
            ? 'Tipo de resposta diferente; comparação indisponível'
            : arrival[key]?.value ?? 'Sem campo correspondente',
      ),
  ];
}
