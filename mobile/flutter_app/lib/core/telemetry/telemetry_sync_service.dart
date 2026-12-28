import '../network/api_error.dart';
import '../sync/sync_models.dart';
import 'telemetry_api.dart';
import 'telemetry_codec.dart';
import 'telemetry_event.dart';
import 'telemetry_local_store.dart';
import 'telemetry_retry_gate.dart';

class TelemetryFlushSummary {
  const TelemetryFlushSummary({
    this.accepted = 0,
    this.alreadyApplied = 0,
    this.rejected = 0,
    this.failed = 0,
    this.generic400 = false,
  });

  final int accepted;
  final int alreadyApplied;
  final int rejected;
  final int failed;

  /// A espera por 400 genérico é controlada pela fila de telemetria.
  final bool generic400;

  /// Total efetivamente removido do buffer (estados terminais).
  int get purged => accepted + alreadyApplied + rejected;

  TelemetryFlushSummary operator +(TelemetryFlushSummary other) =>
      TelemetryFlushSummary(
        accepted: accepted + other.accepted,
        alreadyApplied: alreadyApplied + other.alreadyApplied,
        rejected: rejected + other.rejected,
        failed: failed + other.failed,
        generic400: generic400 || other.generic400,
      );
}

/// Flush em lote da telemetria (D-Ω4C-TELE-FLUTTER-IDEMP), plugado no
/// `AutoSyncCoordinator` num try/catch ISOLADO. Puxa ≤50 pendentes → POST →
/// mapeia por `clientActionId`:
///  - accepted / already_applied → purga (terminal-sucesso; idempotente);
///  - rejected → descarta SEM retry (recusa definitiva DAQUELE item);
///  - lote recusado pelo validador ou com 400 canônico → isola os itens;
///    só a recusa definitiva de um item autoriza removê-lo;
///  - 400 genérico → conserva os itens e aplica a espera persistida da fila;
///  - qualquer outra coisa (rede, prazo, 401, 403, 404, 408, 409, 429, 5xx,
///    resposta sem status, sessão vencida ou trocada; item sem resposta ou com
///    outro status) → o item fica guardado como `failed` e tenta de novo, sem
///    teto: falha passageira nunca apaga. A espera crescente é do
///    `AutoSyncCoordinator`.
class TelemetrySyncService {
  TelemetrySyncService({
    required TelemetryLocalStore store,
    required TelemetryApi api,
    this.maxBatchSize = 50,
    TelemetryRetryGate? retryGate,
    String? userId,
    bool Function()? sessionStillLive,
  }) : _store = store,
       _api = api,
       _retryGate = retryGate,
       _userId = userId,
       _sessionStillLive = sessionStillLive;

  final TelemetryLocalStore _store;
  final TelemetryApi _api;
  final int maxBatchSize;
  final TelemetryRetryGate? _retryGate;
  final String? _userId;
  final bool Function()? _sessionStillLive;

  Future<TelemetryFlushSummary> flushTenant(String tenantId) async {
    final gate = _retryGate;
    final userId = _userId;
    if (gate == null || userId == null) return _flush(tenantId);

    final retry = await gate.read(tenantId, userId);
    if (retry.waiting) return const TelemetryFlushSummary(generic400: true);
    if (_sessionStillLive?.call() == false) {
      return const TelemetryFlushSummary();
    }

    final summary = await _flush(tenantId);
    if (_sessionStillLive?.call() != false) {
      if (summary.generic400) {
        await gate.postpone(tenantId, userId, retry.minutes);
      } else if (summary.accepted > 0 || summary.alreadyApplied > 0) {
        if (retry.minutes > 0) await gate.reset(tenantId, userId);
      }
    }
    return summary;
  }

  Future<TelemetryFlushSummary> _flush(String tenantId) async {
    final pending = await _store.pendingForTenant(
      tenantId,
      limit: maxBatchSize,
    );
    if (pending.isEmpty || _sessionStillLive?.call() == false) {
      return const TelemetryFlushSummary();
    }

    List<TelemetrySyncResult> results;
    try {
      results = await _api.sendBatch(pending);
    } catch (error) {
      if (error is ApiReplayDeferredError ||
          _sessionStillLive?.call() == false) {
        return const TelemetryFlushSummary();
      }
      if (_isDefinitiveRefusal(error) ||
          (error is TelemetryUnidentifiedRefusal &&
              error.isolateBatch &&
              pending.length > 1)) {
        if (pending.length == 1) {
          await _store.remove(pending.single.localId);
          return const TelemetryFlushSummary(rejected: 1);
        }
        return _flushOneByOne(pending);
      }
      await _markAllFailed(pending, error);
      return TelemetryFlushSummary(
        failed: pending.length,
        generic400: error is TelemetryUnidentifiedRefusal,
      );
    }
    return _apply(pending, results);
  }

  /// O servidor recusou o conteúdo do lote: cada item vai sozinho, para o ruim
  /// não prender os outros. Falha de outro tipo interrompe o reenvio e nada do
  /// que falta é apagado.
  Future<TelemetryFlushSummary> _flushOneByOne(
    List<TelemetryEvent> pending,
  ) async {
    var total = const TelemetryFlushSummary();
    for (var i = 0; i < pending.length; i++) {
      if (_sessionStillLive?.call() == false) return total;
      final event = pending[i];
      List<TelemetrySyncResult> results;
      try {
        results = await _api.sendBatch([event]);
      } catch (error) {
        if (error is ApiReplayDeferredError ||
            _sessionStillLive?.call() == false) {
          return total;
        }
        if (_isDefinitiveRefusal(error)) {
          await _store.remove(event.localId);
          total += const TelemetryFlushSummary(rejected: 1);
        } else if (error is TelemetryUnidentifiedRefusal) {
          await _markAllFailed([event], error);
          total += const TelemetryFlushSummary(failed: 1, generic400: true);
        } else {
          final left = pending.sublist(i);
          await _markAllFailed(left, error);
          return total + TelemetryFlushSummary(failed: left.length);
        }
        continue;
      }
      total += await _apply([event], results);
    }
    return total;
  }

  bool _isDefinitiveRefusal(Object error) =>
      error is ApiServerError &&
      (error.statusCode == 400 || error.statusCode == 422);

  Future<void> _markAllFailed(List<TelemetryEvent> events, Object error) async {
    final mapped = _mapError(error);
    for (final event in events) {
      await _markFailed(event, mapped.code, mapped.safeMessage);
    }
  }

  Future<TelemetryFlushSummary> _apply(
    List<TelemetryEvent> sent,
    List<TelemetrySyncResult> results,
  ) async {
    final resultMap = {
      for (final result in results) result.clientActionId: result,
    };
    var accepted = 0;
    var alreadyApplied = 0;
    var rejected = 0;
    var failed = 0;

    for (final event in sent) {
      final result = resultMap[event.clientActionId];
      if (result == null) {
        // Sem resposta do servidor → retry (pode ser lote parcial/transiente).
        await _markFailed(
          event,
          'MISSING_RESULT',
          'Evento de telemetria sem resposta do servidor.',
        );
        failed++;
        continue;
      }

      switch (result.status) {
        case 'accepted':
          await _store.remove(event.localId);
          accepted++;
        case 'already_applied':
          await _store.remove(event.localId);
          alreadyApplied++;
        case 'rejected':
          // Terminal: descarta sem retry (ex.: tracking_consent_required).
          await _store.remove(event.localId);
          rejected++;
        default:
          await _markFailed(
            event,
            'SERVER_ERROR',
            'Falha ao processar telemetria. Tente novamente.',
          );
          failed++;
      }
    }

    return TelemetryFlushSummary(
      accepted: accepted,
      alreadyApplied: alreadyApplied,
      rejected: rejected,
      failed: failed,
    );
  }

  /// `retryCount` é só diagnóstico: não tira nada da fila.
  Future<void> _markFailed(
    TelemetryEvent event,
    String code,
    String safeMessage,
  ) async {
    await _store.markFailedIfPresent(
      event.copyWith(
        syncStatus: SyncStatus.failed,
        retryCount: event.retryCount + 1,
        lastErrorCode: code,
        lastSafeError: safeMessage,
      ),
    );
  }
}

({String code, String safeMessage}) _mapError(Object error) {
  if (error is ApiNetworkError || error is ApiTimeoutError) {
    return (
      code: 'NETWORK_ERROR',
      safeMessage: 'Falha de conexão. Tente novamente.',
    );
  }
  if (error is ApiServerError &&
      error.statusCode >= 400 &&
      error.statusCode < 500) {
    return (code: 'VALIDATION_ERROR', safeMessage: error.safeMessage);
  }
  if (error is ApiError) {
    return (code: 'SYNC_ERROR', safeMessage: error.safeMessage);
  }
  return (
    code: 'SYNC_ERROR',
    safeMessage: 'Não foi possível sincronizar a telemetria.',
  );
}
