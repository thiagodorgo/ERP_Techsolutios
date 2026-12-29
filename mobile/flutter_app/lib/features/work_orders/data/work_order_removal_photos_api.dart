import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/network/api_contracts.dart';
import '../../../shared/ui/ps_fotos.dart';
import 'work_order_repository.dart' show remoteAuthModeProvider;

/// Leitura das fotos que a autoridade mandou no pedido desta OS. O servidor
/// confere o papel, as chaves e a atribuição atual em CADA pedido.
class WorkOrderRemovalPhotosApi {
  WorkOrderRemovalPhotosApi(this._dio);

  final Dio _dio;

  Future<List<String>> photoRefs(String workOrderId) async {
    try {
      final response = await _dio.get<Object?>(
        WorkOrderApiEndpoints.authorityRemovalPhotos(workOrderId),
      );
      final envelope = response.data;
      final list = envelope is Map ? envelope['data'] : null;
      if (list is! List) throw const PsPhotoError(PsPhotoFailure.failed);
      return [
        for (final item in list.whereType<Map>())
          if (item['photo_ref'] case final String ref) ref,
      ];
    } on DioException catch (error) {
      throw psPhotoErrorFrom(error);
    }
  }

  Future<Uint8List> photoBytes(String workOrderId, String photoRef) async {
    try {
      final response = await _dio.get<List<int>>(
        '${WorkOrderApiEndpoints.authorityRemovalPhotos(workOrderId)}/$photoRef',
        options: Options(responseType: ResponseType.bytes),
      );
      final bytes = response.data;
      if (bytes == null || bytes.isEmpty) {
        throw const PsPhotoError(PsPhotoFailure.failed);
      }
      return Uint8List.fromList(bytes);
    } on DioException catch (error) {
      throw psPhotoErrorFrom(error);
    }
  }
}

/// Nulo sem sessão no servidor (modo local): não há o que ler.
final workOrderRemovalPhotosApiProvider = Provider<WorkOrderRemovalPhotosApi?>((
  ref,
) {
  if (!ref.watch(remoteAuthModeProvider)) return null;
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) return null;
  return WorkOrderRemovalPhotosApi(sessionHttpClient(ref, config));
});
