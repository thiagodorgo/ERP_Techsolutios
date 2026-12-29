import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/auth/session_http_client.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../domain/field_vehicle_qr.dart';

// Configure ERP_WEB_ORIGIN quando o console e a API usam origens distintas.
const _configuredWebOrigin = String.fromEnvironment('ERP_WEB_ORIGIN');
final _labelCode = RegExp(r'^v1\.[A-Za-z0-9_-]{48}\.[A-Za-z0-9_-]{43}$');
final _printedLabel = RegExp(
  r'^(https?://[^/?#@\\]+)/patios/processos/qr/([^/?#]+)$',
);

String? _httpOrigin(String value) {
  final uri = Uri.tryParse(value);
  if (uri == null ||
      (uri.scheme != 'https' && uri.scheme != 'http') ||
      uri.host.isEmpty ||
      uri.userInfo.isNotEmpty) {
    return null;
  }
  return uri.origin;
}

final fieldVehicleQrControllerProvider =
    Provider.autoDispose<FieldVehicleQrController>((ref) {
      final sessionKey = ref.watch(sessionKeyProvider);
      final config = ref.watch(authenticatedApiConfigProvider);
      final auth = ref.read(authStateProvider.notifier);
      final epoch = auth.epoch;
      final client = sessionHttpClient(ref, config);
      final controller = FieldVehicleQrController(
        FieldVehicleQrRepository(client),
        sessionIsCurrent: () =>
            sessionKey != null &&
            auth.liveSessionKey == sessionKey &&
            auth.epoch == epoch,
      );
      ref.onDispose(() {
        controller.dispose();
        client.close(force: true);
      });
      return controller;
    });

final class FieldVehicleQrRepository {
  const FieldVehicleQrRepository(
    this._client, {
    String webOrigin = _configuredWebOrigin,
  }) : _webOrigin = webOrigin;

  final Dio _client;
  final String _webOrigin;

  String? _codeFromScan(String decodedCode) {
    if (_labelCode.hasMatch(decodedCode)) return decodedCode;

    final label = _printedLabel.firstMatch(decodedCode);
    if (label == null) return null;
    final origin = _httpOrigin(label[1]!);
    final expected = _httpOrigin(
      _webOrigin.isEmpty ? _client.options.baseUrl : _webOrigin,
    );
    final code = label[2]!;
    return origin != null && origin == expected && _labelCode.hasMatch(code)
        ? code
        : null;
  }

  Future<FieldVehicleQrResult> resolve(
    String decodedCode, {
    CancelToken? cancelToken,
  }) async {
    final code = _codeFromScan(decodedCode);
    if (code == null) return const FieldVehicleNotFound();

    try {
      final response = await _client.post<Object?>(
        WorkOrderApiEndpoints.fieldVehicleResolveQr,
        data: {'code': code},
        cancelToken: cancelToken,
        options: Options(
          followRedirects: false,
          validateStatus: (status) => status == 200 || status == 404,
        ),
      );

      if (response.statusCode == 404) return const FieldVehicleNotFound();
      return switch (response.data) {
        {'data': {'attendedVehicle': null}} => const FieldVehicleFound(null),
        {
          'data': {
            'attendedVehicle': {
              'plateMasked': final String? plateMasked,
              'model': final String? model,
              'color': final String? color,
            },
          },
        } =>
          FieldVehicleFound(
            FieldVehicle(plateMasked: plateMasked, model: model, color: color),
          ),
        _ => const FieldVehicleRetryable(FieldVehicleRetryReason.unavailable),
      };
    } on DioException catch (error) {
      return switch (mapDioError(error)) {
        ApiSessionExpiredError() ||
        ApiSessionChangedError() => const FieldVehicleSessionUnavailable(),
        ApiNetworkError() => const FieldVehicleRetryable(
          FieldVehicleRetryReason.offline,
        ),
        _ => const FieldVehicleRetryable(FieldVehicleRetryReason.unavailable),
      };
    }
  }
}

/// Escopo de uma tela de leitura em uma sessão. O scanner entrega texto a
/// [onDecodedCode] e pode chamar [clear] ao abandonar a consulta.
final class FieldVehicleQrController extends ChangeNotifier {
  FieldVehicleQrController(
    this._repository, {
    required bool Function() sessionIsCurrent,
  }) : _sessionIsCurrent = sessionIsCurrent;

  final FieldVehicleQrRepository _repository;
  final bool Function() _sessionIsCurrent;
  CancelToken? _pending;
  FieldVehicleQrResult? _result;
  bool _disposed = false;

  bool get isLoading => _sessionIsCurrent() && _pending != null;
  FieldVehicleQrResult? get result => _sessionIsCurrent() ? _result : null;

  Future<void> onDecodedCode(String decodedCode) async {
    if (_disposed || !_sessionIsCurrent() || _pending != null) return;

    final request = CancelToken();
    _result = null;
    _pending = request;
    notifyListeners();

    final outcome = await _repository.resolve(
      decodedCode,
      cancelToken: request,
    );
    if (!identical(_pending, request)) return;

    _pending = null;
    _result = _sessionIsCurrent() ? outcome : null;
    notifyListeners();
  }

  void clear() {
    if (_disposed) return;
    _reset();
    notifyListeners();
  }

  void _reset() {
    final pending = _pending;
    _pending = null;
    _result = null;
    pending?.cancel();
  }

  @override
  void dispose() {
    _disposed = true;
    _reset();
    super.dispose();
  }
}
