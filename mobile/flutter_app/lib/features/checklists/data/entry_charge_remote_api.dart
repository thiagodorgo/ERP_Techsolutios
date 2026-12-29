import 'package:dio/dio.dart';

import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../domain/entry_charge_models.dart';

Map<String, Object?> entryChargeWireItem(EntryChargeDraftItem item) {
  final wire = <String, Object?>{'service_catalog_id': item.serviceCatalogId};
  final quantity = item.informedQuantity?.trim();
  final amount = item.unitAmount?.trim();
  if (quantity != null && quantity.isNotEmpty) {
    wire['informed_quantity'] = quantity;
  }
  if (amount != null && amount.isNotEmpty) wire['unit_amount'] = amount;
  // kind omitido: servidor assume ADDITIONAL
  return wire;
}

abstract class EntryChargeRemoteApi {
  Future<List<EntryChargeOption>> fetchOptions(String processId);
  Future<EntryChargeReceipt> fetchReceipt(String processId);
  Future<EntryChargeSubmitResult> register({
    required String processId,
    required String clientActionId,
    required List<EntryChargeDraftItem> items,
  });
}

class PendingEntryChargeRemoteApi implements EntryChargeRemoteApi {
  const PendingEntryChargeRemoteApi();

  Never _offline() => throw const EntryChargeApiException(
    statusCode: null,
    reason: 'offline',
    safeMessage: 'Sem conexão. A tentativa continua salva no aparelho.',
  );

  @override
  Future<List<EntryChargeOption>> fetchOptions(String processId) async =>
      _offline();

  @override
  Future<EntryChargeReceipt> fetchReceipt(String processId) async => _offline();

  @override
  Future<EntryChargeSubmitResult> register({
    required String processId,
    required String clientActionId,
    required List<EntryChargeDraftItem> items,
  }) async => _offline();
}

class DioEntryChargeRemoteApi implements EntryChargeRemoteApi {
  DioEntryChargeRemoteApi(this._dio, {bool Function() Function()? beginSession})
    : _beginSession = beginSession;

  final Dio _dio;
  final bool Function() Function()? _beginSession;

  @override
  Future<List<EntryChargeOption>> fetchOptions(String processId) async {
    try {
      final response = await _dio.get<Object?>(
        EntryChargeApiEndpoints.options(processId),
      );
      final raw = _data(response.data)['items'];
      if (raw is! List) return const <EntryChargeOption>[];
      return [
        for (final value in raw)
          if (value is Map)
            EntryChargeOption.fromJson(Map<String, dynamic>.from(value)),
      ];
    } on DioException catch (error) {
      throw _mapError(error);
    }
  }

  @override
  Future<EntryChargeReceipt> fetchReceipt(String processId) async {
    try {
      final response = await _dio.get<Object?>(
        EntryChargeApiEndpoints.composition(processId),
      );
      return EntryChargeReceipt.fromJson(_data(response.data));
    } on DioException catch (error) {
      throw _mapError(error);
    }
  }

  @override
  Future<EntryChargeSubmitResult> register({
    required String processId,
    required String clientActionId,
    required List<EntryChargeDraftItem> items,
  }) async {
    final alive = _beginSession?.call() ?? () => true;
    if (!alive()) throw const ApiSessionChangedError();
    try {
      final response = await _dio.post<Object?>(
        EntryChargeApiEndpoints.composition(processId),
        data: <String, Object?>{
          'client_action_id': clientActionId,
          'items': [for (final item in items) entryChargeWireItem(item)],
        },
      );
      if (!alive()) throw const ApiSessionChangedError();
      final data = _data(response.data);
      final receipt = await fetchReceipt(processId);
      if (!alive()) throw const ApiSessionChangedError();
      return EntryChargeSubmitResult(
        receipt: receipt,
        idempotentReplay: data['idempotentReplay'] == true,
      );
    } on DioException catch (error) {
      throw _mapError(error);
    }
  }

  Map<String, dynamic> _data(Object? body) {
    if (body is! Map) return const <String, dynamic>{};
    final outer = Map<String, dynamic>.from(body);
    final inner = outer['data'];
    return inner is Map ? Map<String, dynamic>.from(inner) : outer;
  }

  Exception _mapError(DioException error) {
    final mapped = mapDioError(error);
    if (mapped is ApiPersonalDataRestrictedError) return mapped;
    final status = error.response?.statusCode;
    final body = error.response?.data;
    final outer = body is Map ? Map<String, dynamic>.from(body) : const {};
    final rawError = outer['error'];
    final details = rawError is Map
        ? Map<String, dynamic>.from(rawError)
        : outer;
    final reason = details['reason']?.toString().trim();
    return EntryChargeApiException(
      statusCode: status,
      reason: reason == null || reason.isEmpty
          ? (status == null ? 'network_error' : 'request_rejected')
          : reason,
      safeMessage: _safeMessage(status, reason),
    );
  }

  String _safeMessage(int? status, String? reason) {
    if (status == null) {
      return 'Sem conexão. A tentativa continua salva no aparelho.';
    }
    if (status == 401) return 'Sua sessão expirou. Entre novamente.';
    if (status == 403) return 'Seu perfil não pode registrar esta cobrança.';
    if (status == 404) {
      return 'Este processo não está disponível para o seu pátio.';
    }
    if (status == 422) {
      return 'Revise os itens informados. A tentativa continua salva.';
    }
    if (reason == 'entry_composition_already_registered') {
      return 'A entrada deste processo já foi registrada por outra pessoa. '
          'Confira o registro existente e descarte esta tentativa somente se '
          'ela não deve mais ser enviada.';
    }
    if (reason == 'idempotency_key_reused') {
      return 'Esta tentativa conflita com outro envio. Revise os itens e '
          'descarte esta tentativa para criar uma nova.';
    }
    return 'Não foi possível enviar agora. A tentativa continua salva.';
  }
}
