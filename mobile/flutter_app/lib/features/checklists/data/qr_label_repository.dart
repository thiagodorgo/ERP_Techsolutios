import 'package:dio/dio.dart';

import '../../../core/network/api_contracts.dart';
import '../../../core/network/http_client.dart';

final class YardQrLabel {
  const YardQrLabel._(this.code);

  final String code;

  String displayPlate(String? plate) {
    final normalized = plate?.trim().toUpperCase();
    if (normalized != null && normalized.isNotEmpty) return normalized;

    // Mesma convenção da etiqueta web, calculada sobre todo o código recebido.
    final suffix = code.codeUnits.fold(
      0,
      (value, unit) => (value * 31 + unit) % 100,
    );
    return 'S/PL ${suffix.toString().padLeft(2, '0')}';
  }
}

final class YardQrLabelRepository {
  const YardQrLabelRepository(this._client);

  final Dio _client;

  Future<YardQrLabel> issue(
    String processId, {
    CancelToken? cancelToken,
  }) async {
    try {
      final response = await _client.get<Object?>(
        YardQrLabelApiEndpoints.issue(processId),
        cancelToken: cancelToken,
        options: Options(
          followRedirects: false,
          validateStatus: (status) => status == 200,
        ),
      );
      if (response.data case {
        'data': {'code': final String code},
      } when code.trim().isNotEmpty) {
        return YardQrLabel._(code);
      }
      throw const FormatException('Resposta inválida da emissão de etiqueta.');
    } on DioException catch (error) {
      if (CancelToken.isCancel(error)) rethrow;
      throw mapDioError(error);
    }
  }
}
