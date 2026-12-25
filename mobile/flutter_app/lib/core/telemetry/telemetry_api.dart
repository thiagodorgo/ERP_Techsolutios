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
    // Um proxy pode devolver 400/422 em HTML ou sem corpo. Sem o motivo
    // estruturado do contrato, não há evidência para descartar o evento.
    if ((status == 400 || status == 422) &&
        (reason is! String || !_reasonShape.hasMatch(reason))) {
      return const ApiServerError(statusCode: 0);
    }
    if (status == 400 && reason == 'invalid_request') {
      return const TelemetryUnidentifiedRefusal();
    }
    // Falta o cadastro do profissional: vale para o usuário, não para um item.
    if (status == 422 && reason == 'operator_profile_required') {
      return const ApiServerError(statusCode: 0);
    }
    return mapDioError(error);
  }
}

final _reasonShape = RegExp(r'^[a-z][a-z0-9_]{0,63}$');
