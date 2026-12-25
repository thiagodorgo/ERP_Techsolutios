import '../network/api_error.dart';
import '../sync/sync_models.dart';
import 'telemetry_api.dart';
import 'telemetry_codec.dart';
import 'telemetry_event.dart';
import 'telemetry_local_store.dart';

class TelemetryFlushSummary {
  const TelemetryFlushSummary({
    this.accepted = 0,
    this.alreadyApplied = 0,
    this.rejected = 0,
    this.failed = 0,
  });

  final int accepted;
  final int alreadyApplied;
  final int rejected;
  final int failed;

  /// Total efetivamente removido do buffer (estados terminais).
  int get purged => accepted + alreadyApplied + rejected;
}

/// Flush em lote da telemetria (D-Ω4C-TELE-FLUTTER-IDEMP), plugado no
/// `AutoSyncCoordinator` num try/catch ISOLADO. Puxa ≤50 pendentes → POST →
/// mapeia por `clientActionId`:
///  - accepted / already_applied → purga (terminal-sucesso; idempotente);
///  - rejected → descarta SEM retry (recusa definitiva DAQUELE item);
///  - qualquer outra coisa (erro do lote: rede, prazo, 408, 429, 5xx, sessão
///    vencida ou trocada; item sem resposta ou com outro status) → o item fica
///    guardado como `failed` e tenta de novo, sem teto: falha passageira nunca
///    apaga. A espera crescente é do `AutoSyncCoordinator`.
class TelemetrySyncService {
  TelemetrySyncService({
    required TelemetryLocalStore store,
    required TelemetryApi api,
    this.maxBatchSize = 50,
  }) : _store = store,
       _api = api;

  final TelemetryLocalStore _store;
  final TelemetryApi _api;
  final int maxBatchSize;

  Future<TelemetryFlushSummary> flushTenant(String tenantId) async {
    final pending = await _store.pendingForTenant(
      tenantId,
      limit: maxBatchSize,
    );
    if (pending.isEmpty) return const TelemetryFlushSummary();

    List<TelemetrySyncResult> results;
    try {
      results = await _api.sendBatch(pending);
    } catch (error) {
      // dart format off
      if (error is ApiSessionChangedError) return const TelemetryFlushSummary(); // sessão trocou: telemetria
      // dart format on
      final mapped = _mapError(error);
      for (final event in pending) {
        await _markFailed(event, mapped.code, mapped.safeMessage);
      }
      return TelemetryFlushSummary(failed: pending.length);
    }

    final resultMap = {
      for (final result in results) result.clientActionId: result,
    };
    var accepted = 0;
    var alreadyApplied = 0;
    var rejected = 0;
    var failed = 0;

    for (final event in pending) {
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
    await _store.save(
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
