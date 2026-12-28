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

/// Flush em lote da telemetria (D-Î©4C-TELE-FLUTTER-IDEMP), plugado no
/// `AutoSyncCoordinator` num try/catch ISOLADO. Puxa ≤50 pendentes → POST →
/// mapeia por `clientActionId`:
///  - accepted / already_applied → purga (terminal-sucesso; idempotente);
///  - rejected → descarta SEM retry (recusa definitiva DAQUELE item);
///  - lote recusado pelo validador ou com 400 canônico → isola os itens;
///    só a recusa definitiva de um item autoriza removê-lo;
///  - 400 genérico → conserva os itens e aplica a espera persistida da fila;
///  - sessão vencida ou trocada → interrompe o passe e mantém os itens
///    que ainda não tiveram a resposta aplicada;
///  - qualquer outra coisa (rede, prazo, 401, 403, 404, 408, 409, 429, 5xx,
///    resposta sem status; item sem resposta ou com outro status) → o item
///    fica guardado como `failed` e tenta de novo, sem teto. A espera
///    crescente é do `AutoSyncCoordinator`.
class TelemetrySyncService {
  TelemetrySyncService({
    required TelemetryLocalStore store,
    required TelemetryApi api,
    this.maxBatchSize = 50,
    TelemetryRetryGate? retryGate,
    String? userId,
    String? sessionTenantId,
    bool Function()? sessionStillLive,
  }) : _store = store,
       _api = api,
       _retryGate = retryGate,
       _userId = userId,
       _sessionTenantId = sessionTenantId,
       _sessionStillLive = sessionStillLive;

  final TelemetryLocalStore _store;
  final TelemetryApi _api;
  final int maxBatchSize;
  final TelemetryRetryGate? _retryGate;
  final String? _userId;
  final String? _sessionTenantId;
  final bool Function()? _sessionStillLive;

  bool get _hasLiveSession => _sessionStillLive?.call() ?? true;

  Future<TelemetryFlushSummary> flushTenant(String tenantId) async {
    final userId = _userId;
    if (userId == null ||
        userId.isEmpty ||
        (_sessionTenantId != null && tenantId != _sessionTenantId) ||
        !_hasLiveSession) {
      return const TelemetryFlushSummary();
    }

    final gate = _retryGate;
    if (gate == null) return _flush(tenantId, userId);

    final retry = await gate.read(tenantId, userId);
    if (!_hasLiveSession) return const TelemetryFlushSummary();
    if (retry.waiting) return const TelemetryFlushSummary(generic400: true);

    final summary = await _flush(tenantId, userId);
    if (_hasLiveSession) {
      if (summary.generic400) {
        await gate.postpone(tenantId, userId, retry.minutes);
      } else if (summary.accepted > 0 || summary.alreadyApplied > 0) {
        if (retry.minutes > 0) await gate.reset(tenantId, userId);
      }
    }
    return summary;
  }

  Future<TelemetryFlushSummary> _flush(String tenantId, String userId) async {
    final pending = await _store.pendingForTenant(
      tenantId,
      userId: userId,
      limit: maxBatchSize,
    );
    if (pending.isEmpty || !_hasLiveSession) {
      return const TelemetryFlushSummary();
    }

    List<TelemetrySyncResult> results;
    try {
      results = await _api.sendBatch(pending);
    } catch (error) {
      if (!_hasLiveSession || error is ApiReplayDeferredError) {
        return const TelemetryFlushSummary();
      }
      if (_isDefinitiveRefusal(error) ||
          (error is TelemetryUnidentifiedRefusal &&
              error.isolateBatch &&
              pending.length > 1)) {
        if (pending.length == 1) {
          await _remove(pending.single, userId);
          return const TelemetryFlushSummary(rejected: 1);
        }
        return _flushOneByOne(pending, userId);
      }
      final failed = await _markAllFailed(pending, error, userId);
      return TelemetryFlushSummary(
        failed: failed,
        generic400: error is TelemetryUnidentifiedRefusal,
      );
    }
    if (!_hasLiveSession) return const TelemetryFlushSummary();
    return _apply(pending, results, userId);
  }

  /// O servidor recusou o conteúdo do lote: cada item vai sozinho, para o ruim
  /// não prender os outros. Falha de outro tipo interrompe o reenvio e nada do
  /// que falta é apagado.
  Future<TelemetryFlushSummary> _flushOneByOne(
    List<TelemetryEvent> pending,
    String userId,
  ) async {
    var total = const TelemetryFlushSummary();
    for (var i = 0; i < pending.length; i++) {
      if (!_hasLiveSession) return total;
      final event = pending[i];
      List<TelemetrySyncResult> results;
      try {
        results = await _api.sendBatch([event]);
      } catch (error) {
        if (!_hasLiveSession || error is ApiReplayDeferredError) return total;
        if (_isDefinitiveRefusal(error)) {
          await _remove(event, userId);
          total += const TelemetryFlushSummary(rejected: 1);
        } else if (error is TelemetryUnidentifiedRefusal) {
          final failed = await _markAllFailed([event], error, userId);
          total += TelemetryFlushSummary(failed: failed, generic400: true);
        } else {
          final failed = await _markAllFailed(
            pending.sublist(i),
            error,
            userId,
          );
          return total + TelemetryFlushSummary(failed: failed);
        }
        continue;
      }
      if (!_hasLiveSession) return total;
      total += await _apply([event], results, userId);
    }
    return total;
  }

  bool _isDefinitiveRefusal(Object error) =>
      error is ApiServerError &&
      (error.statusCode == 400 || error.statusCode == 422);

  Future<void> _remove(TelemetryEvent event, String userId) =>
      _store.remove(event.localId, event.tenantId, userId);

  Future<int> _markAllFailed(
    List<TelemetryEvent> events,
    Object error,
    String userId,
  ) async {
    final mapped = _mapError(error);
    var failed = 0;
    for (final event in events) {
      await _markFailed(event, userId, mapped.code, mapped.safeMessage);
      failed++;
      if (!_hasLiveSession) break;
    }
    return failed;
  }

  Future<TelemetryFlushSummary> _apply(
    List<TelemetryEvent> sent,
    List<TelemetrySyncResult> results,
    String userId,
  ) async {
    final resultMap = {
      for (final result in results) result.clientActionId: result,
    };
    var accepted = 0;
    var alreadyApplied = 0;
    var rejected = 0;
    var failed = 0;

    for (final event in sent) {
      switch (resultMap[event.clientActionId]?.status) {
        case null:
          // Sem resposta do servidor → retry (pode ser lote parcial/transiente).
          await _markFailed(
            event,
            userId,
            'MISSING_RESULT',
            'Evento de telemetria sem resposta do servidor.',
          );
          failed++;
        case 'accepted':
          await _remove(event, userId);
          accepted++;
        case 'already_applied':
          await _remove(event, userId);
          alreadyApplied++;
        case 'rejected':
          // Terminal: descarta sem retry (ex.: tracking_consent_required).
          await _remove(event, userId);
          rejected++;
        default:
          await _markFailed(
            event,
            userId,
            'SERVER_ERROR',
            'Falha ao processar telemetria. Tente novamente.',
          );
          failed++;
      }
      if (!_hasLiveSession) break;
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
    String userId,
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
      userId,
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
