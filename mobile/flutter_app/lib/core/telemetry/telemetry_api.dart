import 'package:dio/dio.dart';

import '../network/api_contracts.dart';
import '../network/api_error.dart';
import '../network/http_client.dart';
import 'telemetry_codec.dart';
import 'telemetry_event.dart';

/// Cliente HTTP da telemetria — POST em lote para `/api/v1/mobile/telemetry`.
abstract class TelemetryApi {
  Future<List<TelemetrySyncResult>> sendBatch(List<TelemetryEvent> events);
}

/// 400 genérico do servidor (`invalid_request`): é a resposta dele a qualquer
/// erro não tratado, então não prova que um item é ruim. O lote é reenviado
/// item a item e nada é apagado.
class TelemetryUnidentifiedRefusal implements Exception {
  const TelemetryUnidentifiedRefusal();
}

/// Stub seguro: enquanto não há token (não autenticado), não envia — devolve
/// vazio para que os eventos permaneçam `pending` no buffer (offline-first).
class PendingTelemetryApi implements TelemetryApi {
  const PendingTelemetryApi();

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async => const <TelemetrySyncResult>[];
}

class DioTelemetryApi implements TelemetryApi {
  DioTelemetryApi(this._client, {TelemetryCodec? codec})
    : _codec = codec ?? const TelemetryCodec();

  final Dio _client;
  final TelemetryCodec _codec;

  @override
  Future<List<TelemetrySyncResult>> sendBatch(
    List<TelemetryEvent> events,
  ) async {
    try {
      final response = await _client.post(
        TelemetryApiEndpoints.mobileTelemetry,
        data: _codec.encodeRequest(events),
      );
      return _codec.decodeResponse(response.data);
    } on DioException catch (error) {
      throw _mapRefusal(error);
    }
  }

  Exception _mapRefusal(DioException error) {
    final status = error.response?.statusCode;
    final data = error.response?.data;
    final body = data is Map ? data['error'] : null;
    final reason = body is Map ? body['reason'] : null;
    final code = body is Map ? body['code'] : null;
    if (status == 400 && code == 'BAD_REQUEST' && reason == 'invalid_request') {
      return const TelemetryUnidentifiedRefusal();
    }
    // Apenas o contrato do validador prova que o dado de um item é inválido.
    // Erros de envelope, perfil e respostas de intermediários ficam na fila.
    if ((status == 400 || status == 422) &&
        !(status == 422 &&
            code == 'TELEMETRY_VALIDATION' &&
            _itemValidationReasons.contains(reason))) {
      return const ApiServerError(statusCode: 0);
    }
    return mapDioError(error);
  }
}

const _itemValidationReasons = <String>{
  'invalid_event_type',
  'invalid_coordinate',
  'invalid_battery',
  'invalid_signal_type',
  'invalid_sdk_int',
  'invalid_number',
  'invalid_uuid',
  'required_field',
  'invalid_date',
};
