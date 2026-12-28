import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../config/app_config.dart';

/// Espera por organização e pessoa após HTTP 400 sem recusa definitiva.
class TelemetryRetryGate {
  TelemetryRetryGate({
    FlutterSecureStorage storage = const FlutterSecureStorage(),
    DateTime Function()? clock,
    String appVersion = kAppVersion,
  }) : _storage = storage,
       _clock = clock ?? DateTime.now,
       _appVersion = appVersion;

  final FlutterSecureStorage _storage;
  final DateTime Function() _clock;
  final String _appVersion;
  final Map<String, String?> _unsaved = {};
  Future<void> _writes = Future<void>.value();

  String _key(String tenantId, String userId) =>
      'erp.telemetry.retry.${base64Url.encode(utf8.encode(jsonEncode([tenantId, userId])))}';

  Future<({int minutes, bool waiting})> read(
    String tenantId,
    String userId,
  ) async {
    await _writes;
    final key = _key(tenantId, userId);
    try {
      final raw = _unsaved.containsKey(key)
          ? _unsaved[key]
          : await _storage.read(key: key);
      final value = raw == null ? null : jsonDecode(raw);
      if (value case [
        String version,
        int minutes,
        int retryAt,
      ] when version == _appVersion && minutes >= 1 && minutes <= 60) {
        final remaining = retryAt - _clock().millisecondsSinceEpoch;
        return (
          minutes: minutes,
          waiting:
              remaining > 0 &&
              remaining <= Duration(minutes: minutes).inMilliseconds,
        );
      }
    } catch (_) {
      // Uma chave ilegível ou armazenamento indisponível não impede o envio.
    }
    return (minutes: 0, waiting: false);
  }

  Future<void> postpone(String tenantId, String userId, int previousMinutes) {
    final minutes = math.min(60, math.max(1, previousMinutes * 2));
    final retryAt = _clock().add(Duration(minutes: minutes));
    return _save(
      _key(tenantId, userId),
      jsonEncode([_appVersion, minutes, retryAt.millisecondsSinceEpoch]),
    );
  }

  Future<void> reset(String tenantId, String userId) =>
      _save(_key(tenantId, userId), null);

  Future<void> _save(String key, String? value) {
    // Reset de login/ação manual sucede qualquer gravação já iniciada.
    return _writes = _writes.then((_) => _write(key, value));
  }

  Future<void> _write(String key, String? value) async {
    try {
      // FlutterSecureStorage trata valor nulo como exclusão da chave.
      await _storage.write(key: key, value: value);
      _unsaved.remove(key);
    } catch (_) {
      // Se o aparelho recusar a gravação, a espera ainda vale nesta execução.
      _unsaved[key] = value;
    }
  }
}
