import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../domain/repair_photo_models.dart';

/// Os endpoints do servidor usados pela camada de dados de fotos de reparo.
class RepairPhotosApiEndpoints {
  const RepairPhotosApiEndpoints._();

  static const presentations = '/api/v1/impound-presentations';

  /// O multipart EXISTENTE de fotos da vistoria aceita `stage=REPAIRS`
  /// (`impound.service.ts addInspectionPhoto`).
  static String photos(String processId) =>
      '/api/v1/impound-processes/${Uri.encodeComponent(processId)}'
      '/inspection/photos';
}

/// Os cinco campos do envio multipart da foto de reparo.
class RepairPhotoUploadRequest {
  const RepairPhotoUploadRequest({
    required this.processId,
    required this.presentationId,
    required this.clientActionId,
    required this.position,
    required this.fileName,
    required this.mimeType,
    required this.bytes,
  });

  final String processId;
  final String presentationId;
  final String clientActionId;
  final String position;
  final String fileName;
  final String mimeType;
  final Uint8List bytes;
}

/// O que o servidor respondeu ao envio: a situação da foto e o id gravado.
class RepairPhotoUploadResponse {
  const RepairPhotoUploadResponse({required this.id, required this.status});

  final String id;

  /// `stored`, `rejected`, `scan_failed` ou `pending_review`.
  final String status;
}

abstract class RepairPhotosApi {
  Future<List<RepairPresentation>> fetchPresentations();

  Future<RepairPhotoUploadResponse> upload(RepairPhotoUploadRequest request);
}

class PendingRepairPhotosApi implements RepairPhotosApi {
  const PendingRepairPhotosApi();

  @override
  Future<List<RepairPresentation>> fetchPresentations() =>
      Future.error(const ApiUnauthorizedError());

  @override
  Future<RepairPhotoUploadResponse> upload(RepairPhotoUploadRequest request) =>
      Future.error(const ApiUnauthorizedError());
}

class DioRepairPhotosApi implements RepairPhotosApi {
  const DioRepairPhotosApi(this._client);

  final Dio _client;

  @override
  Future<List<RepairPresentation>> fetchPresentations() async {
    try {
      final response = await _client.get(
        RepairPhotosApiEndpoints.presentations,
      );
      return RepairPresentation.parseList(_asMap(response.data)['items']);
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }

  @override
  Future<RepairPhotoUploadResponse> upload(
    RepairPhotoUploadRequest request,
  ) async {
    try {
      final form = FormData.fromMap({
        'stage': kRepairPhotoStage,
        'position': request.position,
        'presentation_id': request.presentationId,
        'client_action_id': request.clientActionId,
        'file': MultipartFile.fromBytes(
          request.bytes,
          filename: request.fileName,
          contentType: DioMediaType.parse(request.mimeType),
        ),
      });
      final response = await _client.post(
        RepairPhotosApiEndpoints.photos(request.processId),
        data: form,
        options: Options(contentType: 'multipart/form-data'),
      );
      final body = _asMap(response.data);
      final data = _asMap(body['data'] ?? body);
      final status = (data['status'] as String?)?.trim();
      if (status == null || status.isEmpty) {
        throw const FormatException('Resposta sem a situação da foto.');
      }
      // G1: a posição ecoada pelo servidor tem de ser uma das 18 contratadas;
      // posição desconhecida falha fechada.
      final echoedPosition = (data['position'] as String?)?.trim();
      if (echoedPosition != null &&
          !kRepairPhotoPositions.contains(echoedPosition)) {
        throw FormatException('Posição desconhecida: $echoedPosition');
      }
      return RepairPhotoUploadResponse(
        id: (data['id'] as String?)?.trim() ?? '',
        status: status,
      );
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }
}

Map<String, Object?> _asMap(Object? value) =>
    value is Map ? Map<String, Object?>.from(value) : const {};

final repairPhotosApiProvider = Provider<RepairPhotosApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingRepairPhotosApi();
  }
  return DioRepairPhotosApi(sessionHttpClient(ref, config));
});
