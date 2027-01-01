import 'package:dio/dio.dart';

import '../../features/work_orders/domain/tow_intake_draft.dart';
import '../network/api_contracts.dart';
import '../network/api_error.dart';
import '../network/http_client.dart';
import '../network/work_order_api_codec.dart';
import 'sync_models.dart';
import 'sync_conflict_resolver.dart';
import 'sync_queue_repository.dart';
import 'sync_user_scope.dart';
import 'sync_session_changed.dart';
import 'sync_session_expired.dart';

// ── Result model ──────────────────────────────────────────────────────────────

class SyncActionResult {
  const SyncActionResult({
    required this.clientActionId,
    required this.status,
    this.resultRef,
    this.errorCode,
    this.conflictServerId,
    this.conflictNextAction,
    this.conflictRetriable,
    this.reopenedFromRunId,
    this.reopenReason,
    this.deferredByPersonalData = false,
  });

  const SyncActionResult.deferred(String clientActionId)
    : this(
        clientActionId: clientActionId,
        status: 'deferred',
        deferredByPersonalData: true,
      );

  const SyncActionResult.cutoverDeferred(String clientActionId)
    : this(
        clientActionId: clientActionId,
        status: 'deferred',
        errorCode: cutoverInProgressCode,
      );

  bool get deferredByCutover => errorCode == cutoverInProgressCode;

  final String clientActionId;

  // 'processed' | 'conflict' | 'error'
  final String status;
  final bool deferredByPersonalData;

  // Server-assigned ID for the created/updated entity (present when processed)
  final String? resultRef;

  final String? errorCode;

  // B-LEG-M02-10c — orientação do conflito (`conflict.server_id`/`next_action`/
  // `retriable` do contrato mobile_checklist_actions_sync): a resolução manual
  // lê daqui em vez de decorar strings.
  final String? conflictServerId;
  final String? conflictNextAction;
  final bool? conflictRetriable;

  // B-LEG-M02-10c — cadeia da correção vinda do recibo (`server_state.run` do
  // toChecklistRunDto): motivo declarado pela gestão ao reabrir (Q6=A) e a run
  // anterior. Chegam SEM rota nova, no replay comum.
  final String? reopenedFromRunId;
  final String? reopenReason;
}

class SyncReplayResult {
  const SyncReplayResult({
    required this.synced,
    required this.failed,
    required this.conflicts,
    this.pausedForPersonalData = false,
  });

  final List<SyncAction> synced;
  final List<SyncAction> failed;
  final List<SyncAction> conflicts;
  final bool pausedForPersonalData;
}

/// Conserva as respostas dos lotes já aceitos e adia todo o restante quando
/// a restrição passa a valer entre duas requisições.
Future<List<SyncActionResult>> sendSyncChunks(
  List<SyncAction> actions,
  int batchSize,
  Future<List<SyncActionResult>> Function(List<SyncAction>) send,
) async {
  final results = <SyncActionResult>[];
  for (var start = 0; start < actions.length; start += batchSize) {
    final end = (start + batchSize).clamp(0, actions.length);
    var firstDeferred = start;
    var cutover = false;
    try {
      final chunkResults = await send(actions.sublist(start, end));
      results.addAll(chunkResults);
      cutover = chunkResults.any((result) => result.deferredByCutover);
      if (!cutover &&
          !chunkResults.any((result) => result.deferredByPersonalData)) {
        continue;
      }
      firstDeferred = end;
    } on ApiCutoverInProgressError {
      cutover = true;
    } on ApiPersonalDataRestrictedError {
      // O lote atual também foi recusado.
    }
    results.addAll(
      actions
          .skip(firstDeferred)
          .map(
            (action) => cutover
                ? SyncActionResult.cutoverDeferred(action.clientActionId)
                : SyncActionResult.deferred(action.clientActionId),
          ),
    );
    break;
  }
  return results;
}

typedef WorkOrderSyncEntityUpdater =
    Future<void> Function(
      SyncAction action,
      SyncActionResult result,
      SyncStatus status,
    );

/// Resolve o `workOrderLocalId` de uma evidência de OS a partir do
/// `local_evidence_id` — usado para mapear FOTOS ANTIGAS (gravadas antes da
/// correção, sem `local_id` no payload) quando a criação da OS é aceita e o
/// servidor devolve o id real. Sem resolver, essas fotos ficariam "não prontas".
typedef WorkOrderEvidenceLocalResolver =
    Future<String?> Function(String localEvidenceId);

// ── Batch API interface + implementations ────────────────────────────────────

abstract class ExpenseSyncBatchApi {
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions);
}

class MockExpenseSyncBatchApi implements ExpenseSyncBatchApi {
  MockExpenseSyncBatchApi({this.results = const [], this.shouldThrow = false});

  final List<SyncActionResult> results;
  final bool shouldThrow;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    if (shouldThrow) throw const ApiNetworkError();
    return results;
  }
}

// Captures the batch passed to sendBatch — useful in tests.
class CaptureBatchApi implements ExpenseSyncBatchApi {
  CaptureBatchApi(this._handler);

  final List<SyncActionResult> Function(List<SyncAction> batch) _handler;
  List<SyncAction>? captured;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    captured = actions;
    return _handler(actions);
  }
}

class DioExpenseSyncBatchApi implements ExpenseSyncBatchApi {
  DioExpenseSyncBatchApi(this._client, {this.batchSize = 1});

  final Dio _client;
  final int batchSize;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) =>
      sendSyncChunks(actions, batchSize, _sendChunk);

  Future<List<SyncActionResult>> _sendChunk(List<SyncAction> actions) async {
    try {
      final response = await _client.post(
        ExpenseApiEndpoints.mobileExpenseSync,
        data: {'actions': actions.map(_actionToJson).toList()},
      );
      final body = response.data as Map<String, dynamic>;
      final data = body['data'];
      final dataBody = data is Map<String, dynamic> ? data : null;
      final rawResults =
          dataBody?['results'] as List<dynamic>? ??
          body['results'] as List<dynamic>? ??
          const [];
      return rawResults
          .map((r) => _resultFromJson(r as Map<String, dynamic>))
          .toList(growable: false);
    } on DioException catch (e) {
      final status = e.response?.statusCode;
      final reason = _expenseErrorReason(e.response?.data);
      final mapped = mapDioError(e);
      if (mapped is ApiCutoverInProgressError) throw mapped;
      if (status != null && reason != null && _isExpenseDomainRefusal(status)) {
        throw ExpenseSyncDomainError(status, reason);
      }
      throw mapped;
    }
  }

  Map<String, Object?> _actionToJson(SyncAction action) {
    return {
      'clientActionId': action.clientActionId,
      'tenantId': action.tenantId,
      'type': action.type,
      'payload': Map<String, Object?>.of(action.payload)
        ..remove(expenseConflictRefActionKey)
        ..remove(expenseConflictRefValueKey),
      'retryCount': action.retryCount,
      'createdAt': action.createdAt.toIso8601String(),
    };
  }

  SyncActionResult _resultFromJson(Map<String, dynamic> json) {
    return SyncActionResult(
      clientActionId: json['clientActionId'] as String,
      status: json['status'] as String,
      resultRef: json['resultRef'] as String?,
      errorCode: json['errorCode'] as String?,
    );
  }
}

Map<String, Object?> _expenseConflictPayload(
  SyncAction action,
  SyncActionResult result,
) {
  final payload = Map<String, Object?>.of(action.payload)
    ..remove('result_ref')
    ..remove(expenseConflictRefActionKey)
    ..remove(expenseConflictRefValueKey);
  final ref = result.resultRef;
  if (ref != null && ref.trim().isNotEmpty) {
    payload['result_ref'] = ref;
    if (result.errorCode == 'payload_mismatch') {
      payload[expenseConflictRefActionKey] = action.clientActionId;
      payload[expenseConflictRefValueKey] = ref;
    }
  }
  return payload;
}

String? _expenseErrorReason(Object? data) {
  if (data is! Map) return null;
  final error = data['error'];
  if (error is! Map) return null;
  final reason = error['reason'];
  return reason is String && reason.trim().isNotEmpty ? reason.trim() : null;
}

/// Só a recusa de DOMÍNIO (4xx decidido pelo servidor) vira conflito por código.
/// Indisponibilidade (5xx, inclusive o 503 `sync_busy`), sessão (401/403) e
/// limite de transporte (408/429) seguem `mapDioError`: o 503 volta a pendente
/// sem gastar tentativa, 401/403 vira "sessão sem permissão", o resto tenta de novo.
bool _isExpenseDomainRefusal(int status) =>
    status >= 400 &&
    status < 500 &&
    status != 401 &&
    status != 403 &&
    status != 408 &&
    status != 429;

class PendingBackendExpenseSyncBatchApi implements ExpenseSyncBatchApi {
  const PendingBackendExpenseSyncBatchApi();

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async =>
      const [];
}

class SessionlessExpenseSyncBatchApi implements ExpenseSyncBatchApi {
  const SessionlessExpenseSyncBatchApi();

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async =>
      const [];
}

class ExpenseSyncDomainError implements Exception {
  const ExpenseSyncDomainError(this.statusCode, this.reasonCode);

  final int statusCode;
  final String? reasonCode;
}

typedef ExpenseSyncEntityUpdater =
    Future<void> Function(
      SyncAction action,
      SyncActionResult result,
      SyncStatus status,
    );

/// B-RDV-COMPROVANTE (conserto c1 do #525, §12.6 e §13.1) — quais comprovantes deixam de
/// segurar o envio do relatório NESTE passe. A liberação é POR AÇÃO: não existe construtor
/// que solte o tenant inteiro.
class ReceiptRelease {
  const ReceiptRelease.none() : busyIds = const <String>{};
  const ReceiptRelease.busy(this.busyIds);

  /// `clientActionId` dos comprovantes tentados NESTE passe que receberam 503 do servidor.
  final Set<String> busyIds;
}

class SyncReplayService {
  const SyncReplayService({
    required SyncQueueRepository queue,
    required ExpenseSyncBatchApi api,
    this.maxRetry = 5,
    Set<String>? supportedActionTypes,
    ExpenseSyncEntityUpdater? entityUpdater,
    String? Function(String reportLocalId)? serverIdForReport,
  }) : _queue = queue,
       _api = api,
       _supportedActionTypes = supportedActionTypes,
       _entityUpdater = entityUpdater,
       _serverIdForReport = serverIdForReport;

  final SyncQueueRepository _queue;
  final ExpenseSyncBatchApi _api;
  final int maxRetry;
  final Set<String>? _supportedActionTypes;
  final ExpenseSyncEntityUpdater? _entityUpdater;
  final String? Function(String reportLocalId)? _serverIdForReport;

  bool get channelOff => _api is PendingBackendExpenseSyncBatchApi;

  /// O lote de despesa SEM liberação: nenhum comprovante deixa de segurar o envio do
  /// relatório (é o 1º lote do passe, conserto c1 do #525, §12.6 e §13.1).
  Future<SyncReplayResult> replayTenant(String tenantId) =>
      replayTenantReleasing(tenantId, const ReceiptRelease.none());

  /// O lote de despesa com [release]: os comprovantes que, NESTE passe, deixam de segurar
  /// o envio do relatório (o 2º lote de `runExpenseSyncPass`). É um método irmão, e não um
  /// parâmetro nomeado de [replayTenant], porque subclasses de teste sobrescrevem
  /// `replayTenant(String)` e um parâmetro novo quebraria a sobrescrita.
  Future<SyncReplayResult> replayTenantReleasing(
    String tenantId,
    ReceiptRelease release,
  ) async {
    if (channelOff || _api is SessionlessExpenseSyncBatchApi) {
      return const SyncReplayResult(synced: [], failed: [], conflicts: []);
    }

    // A retirada vai antes e sozinha: a recusa dela não derruba o gasto lançado de novo, que
    // já encontra desfeito na Frota o que o anterior tinha criado.
    final withdrawals = <SyncAction>[];
    for (final action in await _queue.pendingForTenant(tenantId)) {
      if (action.type != ExpenseSyncActionTypes.itemWithdraw) continue;
      final sent = await _replayPass(
        tenantId,
        release,
        withdrawalId: action.clientActionId,
      );
      if (sent.pausedForPersonalData) return sent;
      for (final settled in [...sent.synced, ...sent.conflicts]) {
        await _entityUpdater?.call(
          settled,
          SyncActionResult(
            clientActionId: settled.clientActionId,
            status: settled.status.name,
          ),
          settled.status,
        );
      }
      withdrawals.addAll([...sent.synced, ...sent.failed, ...sent.conflicts]);
    }

    final rest = await _replayRest(tenantId, release);
    List<SyncAction> settledAs(SyncStatus status) => [
      for (final action in withdrawals)
        if (action.status == status) action,
    ];
    return SyncReplayResult(
      synced: [...settledAs(SyncStatus.synced), ...rest.synced],
      failed: [...settledAs(SyncStatus.failed), ...rest.failed],
      conflicts: [...settledAs(SyncStatus.conflict), ...rest.conflicts],
      pausedForPersonalData: rest.pausedForPersonalData,
    );
  }

  Future<SyncReplayResult> _replayRest(
    String tenantId,
    ReceiptRelease release,
  ) async {
    final first = await _replayPass(tenantId, release);
    final createdReport = first.synced.any(
      (action) => action.type == ExpenseSyncActionTypes.reportCreate,
    );
    if (first.pausedForPersonalData || !createdReport) return first;

    final second = await _replayPass(tenantId, release);
    return SyncReplayResult(
      synced: [...first.synced, ...second.synced],
      failed: [...first.failed, ...second.failed],
      conflicts: [...first.conflicts, ...second.conflicts],
      pausedForPersonalData: second.pausedForPersonalData,
    );
  }

  /// Com [withdrawalId], só essa retirada; sem ele, tudo o que não é retirada.
  Future<SyncReplayResult> _replayPass(
    String tenantId,
    ReceiptRelease release, {
    String? withdrawalId,
  }) async {
    final pending = await _queue.pendingForTenant(tenantId);

    final synced = <SyncAction>[];
    final failed = <SyncAction>[];
    final conflicts = <SyncAction>[];
    final eligible = <SyncAction>[];

    for (final action in pending) {
      if (action.status == SyncStatus.conflict) continue;
      if (action.type == ExpenseSyncActionTypes.itemWithdraw
          ? action.clientActionId != withdrawalId
          : withdrawalId != null) {
        continue;
      }

      if (action.type == ExpenseSyncActionTypes.receiptAttach) {
        // B-RDV-COMPROVANTE: com o canal multipart LIGADO (o conjunto suportado
        // contem o tipo), o comprovante NAO e deste replay — fica pendente para
        // o expense_receipt_sync. Sem o canal (conjunto antigo/nulo), conflito
        // visivel como antes.
        final receiptChannelOn =
            _supportedActionTypes?.contains(
              ExpenseSyncActionTypes.receiptAttach,
            ) ??
            false;
        if (receiptChannelOn) continue;
        final next = action.copyWith(
          status: SyncStatus.conflict,
          lastErrorCode: 'UNSUPPORTED_ACTION',
          lastSafeError:
              'Comprovante fica no aparelho até a integração de comprovantes; '
              'Versão do gestor encerra este item.',
        );
        await _queue.update(next);
        conflicts.add(next);
        continue;
      }

      if (!(_supportedActionTypes?.contains(action.type) ?? true)) continue;
      if (action.retryCount >= maxRetry) continue;

      if (action.type == ExpenseSyncActionTypes.itemCreate &&
          _readString(action.payload['report_local_id']) != null &&
          _readString(action.payload['category_key']) == null) {
        final next = _domainConflict(action, 'LEGACY_ITEM_INCOMPLETE');
        await _queue.update(next);
        conflicts.add(next);
        continue;
      }

      final prepared = await _prepareForBackend(tenantId, action, release);
      if (prepared == null) continue;
      eligible.add(prepared);
    }

    if (eligible.isEmpty) {
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
      );
    }

    // Um único lote por passada, na ordem em que as ações vieram da fila.
    final syncing = [
      for (final action in eligible)
        action.copyWith(status: SyncStatus.syncing),
    ];
    for (final action in syncing) {
      await _queue.update(action);
    }

    List<SyncActionResult> results;
    try {
      results = await _api.sendBatch(syncing);
      // dart format off
    } on ApiSessionExpiredError { // sessão morta: lote de despesa
      // dart format on
      for (final action in syncing) {
        await _queue.update(backToPendingSessionExpired(action));
      }
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
      );
    } on ApiReplayDeferredError catch (error) {
      for (final action in syncing) {
        await _queue.update(backToPendingDeferred(action, error));
      }
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
        pausedForPersonalData: error is ApiPersonalDataRestrictedError,
      );
    } on ApiServerError catch (error) {
      if (error.statusCode == 503) {
        for (final action in syncing) {
          final next = action.copyWith(
            status: SyncStatus.pending,
            lastErrorCode: 'SYNC_BUSY',
            lastSafeError: 'Servidor ocupado; o envio será refeito.',
          );
          await _queue.update(next);
        }
        return SyncReplayResult(
          synced: synced,
          failed: failed,
          conflicts: conflicts,
        );
      }
      if (error.statusCode == 422 || error.statusCode == 404) {
        for (final action in syncing) {
          final next = _domainConflict(action, 'EXPENSE_NOT_FOUND');
          await _queue.update(next);
          conflicts.add(next);
        }
        return SyncReplayResult(
          synced: synced,
          failed: failed,
          conflicts: conflicts,
        );
      }
      for (final action in syncing) {
        final next = _failWithRetry(action);
        await _queue.update(next);
        failed.add(next);
      }
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
      );
    } on ApiUnauthorizedError catch (_) {
      for (final action in syncing) {
        final next = action.copyWith(
          status: SyncStatus.conflict,
          lastErrorCode: 'SESSION_FORBIDDEN',
          lastSafeError:
              'Sua sessão não tem permissão para enviar despesas. '
              'Entre de novo e use Minha versão.',
        );
        await _queue.update(next);
        conflicts.add(next);
      }
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
      );
    } on ApiConflictError catch (_) {
      for (final action in syncing) {
        final next = _domainConflict(action, 'STATUS_NOT_EDITABLE');
        await _queue.update(next);
        conflicts.add(next);
      }
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
      );
    } on ExpenseSyncDomainError catch (error) {
      for (final action in syncing) {
        final next = _domainConflict(action, error.reasonCode);
        await _queue.update(next);
        conflicts.add(next);
      }
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
      );
    } on ApiError catch (_) {
      for (final action in syncing) {
        final next = _failWithRetry(action);
        await _queue.update(next);
        failed.add(next);
      }
      return SyncReplayResult(
        synced: synced,
        failed: failed,
        conflicts: conflicts,
      );
    }

    final resultMap = {for (final r in results) r.clientActionId: r};
    final paused = results.any((result) => result.deferredByPersonalData);
    if (paused) {
      final originalById = {
        for (final action in pending) action.clientActionId: action,
      };
      for (final action in syncing) {
        if (resultMap[action.clientActionId]?.deferredByPersonalData == true) {
          final original = originalById[action.clientActionId]!;
          await _queue.update(original.copyWith(status: SyncStatus.pending));
        }
      }
    }

    for (final action in syncing) {
      final result = resultMap[action.clientActionId];
      if (result?.deferredByPersonalData == true) continue;
      if (result?.deferredByCutover == true) {
        await _queue.update(
          backToPendingDeferred(action, const ApiCutoverInProgressError()),
        );
        continue;
      }
      final SyncAction next;

      if (result == null) {
        next = action.copyWith(
          status: SyncStatus.failed,
          retryCount: action.retryCount + 1,
          lastErrorCode: 'MISSING_RESULT',
          lastSafeError: 'Ação sem resposta do servidor.',
        );
      } else {
        next = switch (result.status) {
          'processed' => action.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
            clearLastErrorCode: true,
            clearLastSafeError: true,
            payload: result.resultRef != null
                ? {...action.payload, 'result_ref': result.resultRef}
                : action.payload,
          ),
          'conflict' => action.copyWith(
            status: SyncStatus.conflict,
            lastErrorCode: result.errorCode ?? 'CONFLICT',
            lastSafeError: _expenseConflictText(result.errorCode),
            // Uma referência em conflito pode ser de outra ação/relatório;
            // preserva-se para verificação, nunca como versão confirmada.
            payload: _expenseConflictPayload(action, result),
          ),
          'ignored' => action.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
            clearLastErrorCode: true,
            clearLastSafeError: true,
            payload: result.resultRef != null
                ? {...action.payload, 'result_ref': result.resultRef}
                : action.payload,
          ),
          _ => action.copyWith(
            status: SyncStatus.failed,
            retryCount: action.retryCount + 1,
            lastErrorCode: result.errorCode ?? 'SERVER_ERROR',
            lastSafeError: 'Erro ao processar ação. Tente novamente.',
          ),
        };
      }

      await _queue.update(next);

      if (action.type == ExpenseSyncActionTypes.reportCreate &&
          next.status == SyncStatus.synced &&
          result?.resultRef != null) {
        await _entityUpdater?.call(action, result!, next.status);
        await _mapDependentReportActions(
          tenantId: tenantId,
          userId: action.userId,
          reportLocalId: _readString(action.payload['local_id']),
          serverId: result!.resultRef!,
        );
      } else if (action.type == ExpenseSyncActionTypes.itemCreate &&
          next.status == SyncStatus.synced &&
          result?.resultRef != null) {
        await _entityUpdater?.call(action, result!, next.status);
      }

      switch (next.status) {
        case SyncStatus.synced:
          synced.add(next);
        case SyncStatus.conflict:
          conflicts.add(next);
        default:
          failed.add(next);
      }
    }

    return SyncReplayResult(
      synced: synced,
      failed: failed,
      conflicts: conflicts,
      pausedForPersonalData: paused,
    );
  }

  Future<SyncAction?> _prepareForBackend(
    String tenantId,
    SyncAction action,
    ReceiptRelease release,
  ) async {
    // A retirada já nasce com o relatório e o gasto do servidor.
    if (action.type == ExpenseSyncActionTypes.reportCreate ||
        action.type == ExpenseSyncActionTypes.itemWithdraw) {
      return action;
    }

    if (action.type != ExpenseSyncActionTypes.itemCreate &&
        action.type != ExpenseSyncActionTypes.reportSubmit) {
      return null;
    }

    final reportLocalId = _readString(action.payload['report_local_id']);
    if (reportLocalId == null) {
      // Ação sintética/legada sem âncora de relatório: preserva o lote antigo.
      return action;
    }

    if (action.type == ExpenseSyncActionTypes.reportSubmit &&
        await _hasUnsyncedDependents(tenantId, reportLocalId, release)) {
      // Adiado: sem gastar tentativa e sem mudar estado (sai num lote seguinte).
      return null;
    }

    if (action.type == ExpenseSyncActionTypes.itemCreate &&
        await _hasUnsentWithdrawal(tenantId, reportLocalId)) {
      return null;
    }

    final existingReportId = _readString(action.payload['report_id']);
    if (existingReportId != null && !_isLocalExpenseId(existingReportId)) {
      return action;
    }

    final resolved = _serverIdForReport?.call(reportLocalId);
    if (resolved == null || _isLocalExpenseId(resolved)) return null;

    return action.copyWith(payload: {...action.payload, 'report_id': resolved});
  }

  Future<bool> _hasUnsentWithdrawal(
    String tenantId,
    String reportLocalId,
  ) async => (await _queue.actionsForTenant(tenantId)).any(
    (action) =>
        action.type == ExpenseSyncActionTypes.itemWithdraw &&
        action.status != SyncStatus.synced &&
        action.status != SyncStatus.conflict &&
        _readString(action.payload['report_local_id']) == reportLocalId,
  );

  /// O envio do relatório espera os dependentes do MESMO `report_local_id`: todo item que não
  /// esteja `synced` e todo comprovante que segure o envio pelo predicado `_receiptHoldsSubmit`
  /// (B-RDV-COMPROVANTE, conserto c1, §12.6 e §13.1).
  Future<bool> _hasUnsyncedDependents(
    String tenantId,
    String reportLocalId,
    ReceiptRelease release,
  ) async {
    final actions = await _queue.actionsForTenant(tenantId);
    for (final action in actions) {
      if (_readString(action.payload['report_local_id']) != reportLocalId) {
        continue;
      }
      if (action.type == ExpenseSyncActionTypes.itemCreate ||
          action.type == ExpenseSyncActionTypes.itemWithdraw) {
        if (action.status != SyncStatus.synced) return true;
        continue;
      }
      if (action.type == ExpenseSyncActionTypes.receiptAttach &&
          _receiptHoldsSubmit(action, release)) {
        return true;
      }
    }
    return false;
  }

  /// §13.1 — o comprovante segura o envio do relatório, salvo três saídas. Nenhuma ação da
  /// fila nasce `local`; `pending`, `failed` (esgotado inclusive: só sai pelo "Tentar de
  /// novo") e `syncing` seguram.
  bool _receiptHoldsSubmit(SyncAction r, ReceiptRelease release) {
    // L1 — subiu
    if (r.status == SyncStatus.synced) return false;
    // L2 — recusado: não tem saída no app
    if (r.status == SyncStatus.conflict) return false;
    // L4 — tentado neste passe, terminou em 503
    if (release.busyIds.contains(r.clientActionId)) return false;
    // L5 — não tentado, em curso, falhou, esgotado: segura
    return true;
  }

  bool _isLocalExpenseId(String value) {
    final normalized = value.trim().toLowerCase();
    return normalized.startsWith('pc-local-') ||
        normalized.startsWith('local-') ||
        normalized.startsWith('tmp-');
  }

  SyncAction _failWithRetry(SyncAction action) {
    return action.copyWith(
      status: SyncStatus.failed,
      retryCount: action.retryCount + 1,
      lastErrorCode: 'NETWORK_ERROR',
      lastSafeError: 'Falha de conexão. Tente novamente.',
    );
  }

  SyncAction _domainConflict(SyncAction action, String? reason) {
    return action.copyWith(
      status: SyncStatus.conflict,
      lastErrorCode: reason ?? 'CONFLICT',
      lastSafeError: _domainConflictText(reason),
    );
  }

  Future<void> _mapDependentReportActions({
    required String tenantId,
    required String? userId,
    required String? reportLocalId,
    required String serverId,
  }) async {
    if (reportLocalId == null || reportLocalId.trim().isEmpty) return;
    if (serverId.trim().isEmpty) return;

    final actions = await _queue.actionsForTenant(tenantId);
    for (final action in actions) {
      if (action.userId != userId) continue;
      if (action.type != ExpenseSyncActionTypes.itemCreate &&
          action.type != ExpenseSyncActionTypes.reportSubmit) {
        continue;
      }
      if (_readString(action.payload['report_local_id']) != reportLocalId) {
        continue;
      }
      if (_readString(action.payload['report_id']) != null) continue;

      await _queue.update(
        action.copyWith(payload: {...action.payload, 'report_id': serverId}),
      );
    }
  }
}

String? _readString(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

String _expenseConflictText(String? code) {
  return switch (code) {
    'action_owned_by_other_actor' =>
      'Este lançamento já foi enviado por outro usuário.',
    'payload_mismatch' => 'Este lançamento já foi recebido com outro conteúdo.',
    'receipt_unverifiable' ||
    'receipt_ambiguous' ||
    'legacy_payload_unverifiable' =>
      'O servidor não consegue confirmar este lançamento antigo; decida manualmente.',
    _ => 'Conflito remoto exige decisão manual.',
  };
}

String _domainConflictText(String? reason) {
  return switch (reason) {
    'status_not_editable' ||
    'locked' => 'Este lançamento não pode mais ser alterado no servidor.',
    'empty_report' =>
      'Este relatório está vazio; adicione um item antes de enviar.',
    'fleet_effect_advanced' =>
      'A Frota ou o Financeiro já deu andamento a este gasto. Ele continua no relatório; fale com o gestor.',
    'period_closed' =>
      'O mês deste gasto já foi fechado. Ele continua no relatório; fale com o gestor.',
    'status_not_withdrawable' =>
      'O relatório não está mais devolvido; o gasto continua nele.',
    'item_already_withdrawn' => 'Este gasto já foi retirado do relatório.',
    'work_order_not_found' =>
      'A ordem de serviço associada não foi encontrada.',
    'unsupported_action' => 'Este tipo de envio ainda não é suportado.',
    'EXPENSE_NOT_FOUND' => 'Este lançamento não foi encontrado no servidor.',
    'LEGACY_ITEM_INCOMPLETE' => 'Lançamento antigo incompleto; refaça o item.',
    _ => 'O servidor recusou este lançamento.',
  };
}

// ── Work order batch API ─────────────────────────────────────────────────────

abstract class WorkOrderSyncBatchApi {
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions);
}

class MockWorkOrderSyncBatchApi implements WorkOrderSyncBatchApi {
  MockWorkOrderSyncBatchApi({
    this.results = const [],
    this.shouldThrow = false,
  });

  final List<SyncActionResult> results;
  final bool shouldThrow;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    if (shouldThrow) throw const ApiNetworkError();
    return results;
  }
}

class CaptureWorkOrderBatchApi implements WorkOrderSyncBatchApi {
  CaptureWorkOrderBatchApi(this._handler);

  final List<SyncActionResult> Function(List<SyncAction> batch) _handler;
  List<SyncAction>? captured;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    captured = actions;
    return _handler(actions);
  }
}

class PendingBackendWorkOrderSyncBatchApi implements WorkOrderSyncBatchApi {
  const PendingBackendWorkOrderSyncBatchApi();

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async =>
      const <SyncActionResult>[];
}

class WorkOrderSyncCodec {
  const WorkOrderSyncCodec({String Function()? batchIdFactory})
    : _batchIdFactory = batchIdFactory;

  final String Function()? _batchIdFactory;

  Map<String, Object?> encodeRequest(List<SyncAction> actions) {
    return {
      'client_batch_id': _batchIdFactory?.call() ?? _buildBatchId(actions),
      'actions': actions.map(_encodeAction).toList(growable: false),
    };
  }

  List<SyncActionResult> decodeResponse(Object? rawBody) {
    final outer = _asStringMap(rawBody);
    final data = _asStringMap(outer['data'] ?? outer);
    final results = <SyncActionResult>[
      for (final item in _listOfMaps(data['accepted']))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'processed',
            resultRef: _resultRef(item),
          ),
      for (final item in _listOfMaps(
        data['already_applied'] ?? data['alreadyApplied'],
      ))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'ignored',
            resultRef: _resultRef(item),
          ),
      for (final item in _listOfMaps(data['rejected']))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'failed',
            errorCode: _errorCode(item) ?? 'WORK_ORDER_REJECTED',
          ),
      for (final item in _listOfMaps(data['conflicts']))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'conflict',
            resultRef: _resultRef(item),
            errorCode: _conflictCode(item) ?? 'WORK_ORDER_CONFLICT',
          ),
    ];

    if (results.isNotEmpty) return results;

    final legacy = data['results'] ?? outer['results'];
    return _listOfMaps(legacy)
        .where((item) => _clientActionId(item) != null)
        .map(_legacyResultFromJson)
        .toList(growable: false);
  }

  String _buildBatchId(List<SyncAction> actions) {
    if (actions.isEmpty) return 'work-order-batch-empty';
    final first = actions.first;
    return 'work-order-batch-${first.createdAt.toUtc().millisecondsSinceEpoch}-${first.clientActionId}';
  }

  Map<String, Object?> _encodeAction(SyncAction action) => {
    'client_action_id': action.clientActionId,
    'type': _backendActionType(action),
    'local_created_at': action.createdAt.toUtc().toIso8601String(),
    'payload': _backendPayload(action),
  };

  String _backendActionType(SyncAction action) {
    return switch (action.type) {
      WorkOrderSyncActionTypes.statusUpdate => 'work_order.status_change',
      _ => action.type,
    };
  }

  Map<String, Object?> _backendPayload(SyncAction action) {
    return switch (action.type) {
      WorkOrderSyncActionTypes.create => _createPayload(action.payload),
      WorkOrderSyncActionTypes.statusUpdate => _statusPayload(action.payload),
      WorkOrderSyncActionTypes.assign => _assignPayload(action.payload),
      WorkOrderSyncActionTypes.approvalRequest => _approvalPayload(
        action.payload,
      ),
      WorkOrderSyncActionTypes.unableToStart => _unableToStartPayload(
        action.payload,
      ),
      WorkOrderSyncActionTypes.yardArrival => _yardArrivalPayload(
        action.payload,
      ),
      WorkOrderSyncActionTypes.towIntake => _towIntakePayload(action.payload),
      _ => const {},
    };
  }

  Map<String, Object?> _createPayload(Map<String, Object?> source) {
    final localId = _readNonEmptyString(source['local_id']);
    final title = _readNonEmptyString(source['title']);
    final customerName = _readNonEmptyString(source['customer_name']);
    final serviceAddress = _readNonEmptyString(source['service_address']);
    final scheduledAt = _readNonEmptyString(source['scheduled_at']);
    final description = _readNonEmptyString(source['description']);
    final priority = _readNonEmptyString(source['priority']);
    final yardId = _readNonEmptyString(source['yard_id']);

    return Map.unmodifiable(
      <String, Object?>{
        'client_id': localId,
        'title': title,
        'description': description,
        'customer_name': customerName,
        'service_address': serviceAddress,
        'priority': priority == null ? null : _backendPriority(priority),
        'scheduled_at': scheduledAt,
        'yard_id': yardId,
        'service_details': _createServiceDetails(source),
        'metadata': const {'source': 'mobile_local_create'},
      }..removeWhere((_, value) => value == null),
    );
  }

  /// Veículo declarado na Nova OS (F25). Fila antiga, sem resposta, vai sem o campo e o servidor é quem cobra.
  Map<String, Object?>? _createServiceDetails(Map<String, Object?> source) {
    final isVehicle = source['is_vehicle'];
    if (isVehicle is! bool) return null;
    final plate = _readNonEmptyString(source['plate']);
    return {'is_vehicle': isVehicle, 'plate': ?(isVehicle ? plate : null)};
  }

  Map<String, Object?> _statusPayload(Map<String, Object?> source) {
    final explicitWorkOrderId = _readNonEmptyString(source['work_order_id']);
    final workOrderId =
        _readNonEmptyString(source['server_id']) ??
        (explicitWorkOrderId != null &&
                !_isLocalWorkOrderId(explicitWorkOrderId)
            ? explicitWorkOrderId
            : null);
    final status = _readNonEmptyString(source['new_status']);
    final previousStatus = _readNonEmptyString(source['previous_status']);
    final occurredAt = _readNonEmptyString(source['occurred_at']);
    final localId = _readNonEmptyString(source['local_id']);
    final message = _readNonEmptyString(source['message']);

    final metadata = <String, Object?>{'source': 'mobile_offline'};
    if (localId != null) metadata['local_id'] = localId;
    if (previousStatus != null) {
      metadata['previous_status'] = _backendStatus(previousStatus);
    }
    if (occurredAt != null) metadata['occurred_at'] = occurredAt;

    final payload = <String, Object?>{'metadata': metadata};
    if (workOrderId != null) payload['work_order_id'] = workOrderId;
    if (status != null) payload['status'] = _backendStatus(status);
    if (message != null) payload['message'] = message;
    // B-SAN3-26 — os 2 caracteres da placa digitados na chegada; o servidor confere (só `last_digits`, string).
    final checkinConfirmation = _checkinConfirmationPayload(
      source['checkin_confirmation'],
    );
    if (checkinConfirmation != null) {
      payload['checkin_confirmation'] = checkinConfirmation;
    }

    return Map.unmodifiable(payload);
  }

  Map<String, Object?>? _checkinConfirmationPayload(Object? value) {
    if (value is! Map) return null;
    final lastDigits = value['last_digits'];
    if (lastDigits is! String) return null;
    return Map.unmodifiable(<String, Object?>{'last_digits': lastDigits});
  }

  // D1 (seleção viatura/equipe): assign carrega operator_id (obrigatório no
  // backend) + vehicle_id/team_id opcionais. tenant/token/path nunca vão no
  // payload — apenas os campos permitidos.
  //
  // B-O6R-11d (Q1 = A, `D-DONO-TODAS-RECOMENDACOES-1111`) — sem `user_id`, o servidor apagava o usuário atribuído da
  // OS (CL11D-02); e o técnico que a ação carrega é o que o aparelho conhecia QUANDO a enfileirou. Por isso a ação
  // manda `user_id` e DECLARA `expected_technician_id`: se a gestão trocou o técnico antes do envio, o servidor
  // responde conflito (`technician_changed_since_action`), e a ação fica em conflito para decisão manual (B-107).
  // A derivação é na hora do envio, e cobre também as ações já enfileiradas (o repositório não muda).
  Map<String, Object?> _assignPayload(Map<String, Object?> source) {
    final explicitWorkOrderId = _readNonEmptyString(source['work_order_id']);
    final workOrderId =
        _readNonEmptyString(source['server_id']) ??
        (explicitWorkOrderId != null &&
                !_isLocalWorkOrderId(explicitWorkOrderId)
            ? explicitWorkOrderId
            : null);
    final operatorId = _readNonEmptyString(source['operator_id']);
    final userId = _readNonEmptyString(source['user_id']) ?? operatorId;
    final vehicleId = _readNonEmptyString(source['vehicle_id']);
    final teamId = _readNonEmptyString(source['team_id']);
    final message = _readNonEmptyString(source['message']);
    final localId = _readNonEmptyString(source['local_id']);
    final occurredAt = _readNonEmptyString(source['occurred_at']);

    final metadata = <String, Object?>{'source': 'mobile_offline'};
    if (localId != null) metadata['local_id'] = localId;
    if (occurredAt != null) metadata['occurred_at'] = occurredAt;

    final payload = <String, Object?>{'metadata': metadata};
    if (workOrderId != null) payload['work_order_id'] = workOrderId;
    if (operatorId != null) payload['operator_id'] = operatorId;
    if (userId != null) payload['user_id'] = userId;
    if (userId != null) payload['expected_technician_id'] = userId;
    if (vehicleId != null) payload['vehicle_id'] = vehicleId;
    if (teamId != null) payload['team_id'] = teamId;
    if (message != null) payload['message'] = message;

    return Map.unmodifiable(payload);
  }

  // B-SAN3-16 (P1) — o pedido de aprovação sai com a LISTA FECHADA do contrato `2026-11-14.b-san3-16`: a OS, o
  // motivo, o impacto e a urgência, mais os metadados de origem. Nunca o id de quem pediu, organização, token ou
  // caminho (§2.8: o ator vem do token). O texto é cortado nos limites do contrato (CRIT16-02 (a)); a linha do tempo
  // local guarda o texto inteiro.
  Map<String, Object?> _approvalPayload(Map<String, Object?> source) {
    final explicitWorkOrderId = _readNonEmptyString(source['work_order_id']);
    final workOrderId =
        _readNonEmptyString(source['server_id']) ??
        (explicitWorkOrderId != null &&
                !_isLocalWorkOrderId(explicitWorkOrderId)
            ? explicitWorkOrderId
            : null);
    final localId = _readNonEmptyString(source['local_id']);
    final requestedAt = _readNonEmptyString(source['requested_at']);

    final metadata = <String, Object?>{'source': 'mobile_offline'};
    if (localId != null) metadata['local_id'] = localId;
    if (requestedAt != null) metadata['requested_at'] = requestedAt;

    return Map.unmodifiable(
      <String, Object?>{
        'work_order_id': workOrderId,
        'reason': _cut(source['reason'], 500),
        'impact': _cut(source['impact'], 1000),
        'urgency': _readNonEmptyString(source['urgency']),
        'metadata': metadata,
      }..removeWhere((_, value) => value == null),
    );
  }

  // B-SAN3-16 (P1) — o "não consegui iniciar" sai com a OS, o motivo e a observação, mais os metadados de origem.
  // Nunca `reported_by_user_id`. Motivo até 200 e observação até 1000.
  Map<String, Object?> _unableToStartPayload(Map<String, Object?> source) {
    final explicitWorkOrderId = _readNonEmptyString(source['work_order_id']);
    final workOrderId =
        _readNonEmptyString(source['server_id']) ??
        (explicitWorkOrderId != null &&
                !_isLocalWorkOrderId(explicitWorkOrderId)
            ? explicitWorkOrderId
            : null);
    final localId = _readNonEmptyString(source['local_id']);
    final occurredAt = _readNonEmptyString(source['occurred_at']);

    final metadata = <String, Object?>{'source': 'mobile_offline'};
    if (localId != null) metadata['local_id'] = localId;
    if (occurredAt != null) metadata['occurred_at'] = occurredAt;

    return Map.unmodifiable(
      <String, Object?>{
        'work_order_id': workOrderId,
        'reason': _cut(source['reason'], 200),
        'note': _cut(source['note'], 1000),
        'metadata': metadata,
      }..removeWhere((_, value) => value == null),
    );
  }

  // B-APP-PONTA-A-PONTA FP-3 — a chegada ao pátio sai só com a OS e a hora do
  // aparelho. Quem chegou vem do token, nunca do corpo.
  Map<String, Object?> _yardArrivalPayload(Map<String, Object?> source) {
    final workOrderId = _readNonEmptyString(source['server_id']);
    final localId = _readNonEmptyString(source['local_id']);
    final occurredAt = _readNonEmptyString(source['occurred_at']);
    return Map.unmodifiable(<String, Object?>{
      'work_order_id': ?workOrderId,
      'metadata': <String, Object?>{
        'source': 'mobile_offline',
        'local_id': ?localId,
        'occurred_at': ?occurredAt,
      },
    });
  }

  // B-LEG-M10-03b (R4, §4.1) — a pré-entrada do guincheiro sai EXATAMENTE com o allowlist do backend
  // (`work_order_id`, `version`, `drv_number`, `vehicle`, `driver`, `owner`, `call`). Sem `metadata`, tenant,
  // token, dinheiro ou storage: qualquer chave extra é recusada (`unknown_intake_key`). A versão é fixa.
  Map<String, Object?> _towIntakePayload(Map<String, Object?> source) {
    final explicitWorkOrderId = _readNonEmptyString(source['work_order_id']);
    final workOrderId =
        _readNonEmptyString(source['server_id']) ??
        (explicitWorkOrderId != null &&
                !_isLocalWorkOrderId(explicitWorkOrderId)
            ? explicitWorkOrderId
            : null);

    final payload = <String, Object?>{
      'version': TowIntakeContract.version,
      'work_order_id': workOrderId,
      'drv_number': _readNonEmptyString(source['drv_number']),
      'vehicle': _towIntakeVehicle(source['vehicle']),
      'driver': _towIntakePerson(source['driver']),
      'owner': _towIntakePerson(source['owner']),
      'call': _towIntakeCall(source['call']),
    }..removeWhere((_, value) => value == null);

    return Map.unmodifiable(payload);
  }

  Map<String, Object?>? _towIntakeVehicle(Object? value) {
    final map = _asStringMap(value);
    if (map.isEmpty) return null;
    return Map.unmodifiable(
      <String, Object?>{
        'plate': _readNonEmptyString(map['plate']),
        'brand': _readNonEmptyString(map['brand']),
        'model': _readNonEmptyString(map['model']),
        'color': _readNonEmptyString(map['color']),
        'chassis': _readNonEmptyString(map['chassis']),
        'renavam': _readNonEmptyString(map['renavam']),
      }..removeWhere((_, v) => v == null),
    );
  }

  Map<String, Object?>? _towIntakePerson(Object? value) {
    final map = _asStringMap(value);
    if (map.isEmpty) return null;
    return Map.unmodifiable(
      <String, Object?>{
        'name': _readNonEmptyString(map['name']),
        'document': _readNonEmptyString(map['document']),
        'phone': _readNonEmptyString(map['phone']),
      }..removeWhere((_, v) => v == null),
    );
  }

  Map<String, Object?>? _towIntakeCall(Object? value) {
    final map = _asStringMap(value);
    if (map.isEmpty) return null;
    final call = <String, Object?>{
      'called_at': _readNonEmptyString(map['called_at']),
      'arrival_at': _readNonEmptyString(map['arrival_at']),
      'origin': _readNonEmptyString(map['origin']),
      'destination': _readNonEmptyString(map['destination']),
      'notes': _readNonEmptyString(map['notes']),
      'latitude': _readNum(map['latitude']),
      'longitude': _readNum(map['longitude']),
    }..removeWhere((_, v) => v == null);
    return call.isEmpty ? null : Map.unmodifiable(call);
  }

  num? _readNum(Object? value) => value is num && value.isFinite ? value : null;

  // B-SAN3-16 — corta o texto no limite do contrato sem partir um par substituto (UTF-16) ao meio. O servidor conta o
  // tamanho na mesma unidade (`String.length`/`length` nos dois lados); vazio não viaja.
  String? _cut(Object? value, int max) {
    final text = _readNonEmptyString(value);
    if (text == null || text.length <= max) return text;
    final last = text.codeUnitAt(max - 1);
    final end = last >= 0xD800 && last <= 0xDBFF ? max - 1 : max;
    return text.substring(0, end);
  }

  String _backendPriority(String priority) {
    return switch (priority) {
      'normal' => 'medium',
      'critical' => 'urgent',
      _ => priority,
    };
  }

  // B-O6R-11d — a fila fala o vocabulário do backend pelo codec único, com o resultado IDÊNTICO ao de d5ec1696 para
  // os 12 status (T10, T10b). O que não tem tradução segue cru (`P-MOBILE-CODEC-FILA-STATUS-CRU`, `B-SAN3-16`).
  String _backendStatus(String status) => workOrderStatusNameToApi(status);

  String? _readNonEmptyString(Object? value) =>
      value is String && value.trim().isNotEmpty ? value.trim() : null;

  Map<String, dynamic> _asStringMap(Object? value) {
    if (value is Map<String, dynamic>) return value;
    if (value is Map) return Map<String, dynamic>.from(value);
    return const {};
  }

  List<Map<String, dynamic>> _listOfMaps(Object? value) {
    if (value is! List) return const [];
    return value
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList(growable: false);
  }

  SyncActionResult _legacyResultFromJson(Map<String, dynamic> json) {
    final status = _readNonEmptyString(json['status']) ?? 'failed';
    return SyncActionResult(
      clientActionId: _clientActionId(json)!,
      status: switch (status) {
        'accepted' => 'processed',
        'already_applied' || 'alreadyApplied' => 'ignored',
        'rejected' => 'failed',
        _ => status,
      },
      resultRef:
          _readNonEmptyString(json['resultRef']) ??
          _readNonEmptyString(json['result_ref']),
      errorCode:
          _readNonEmptyString(json['errorCode']) ??
          _readNonEmptyString(json['error_code']),
    );
  }

  String? _clientActionId(Map<String, dynamic> item) =>
      _readNonEmptyString(item['client_action_id']) ??
      _readNonEmptyString(item['clientActionId']);

  String? _resultRef(Map<String, dynamic> item) {
    final serverState = _asStringMap(
      item['server_state'] ?? item['serverState'],
    );
    final workOrder = _asStringMap(
      serverState['work_order'] ?? serverState['workOrder'],
    );
    final conflict = _asStringMap(item['conflict']);
    return _readNonEmptyString(item['result_ref']) ??
        _readNonEmptyString(item['resultRef']) ??
        _readNonEmptyString(item['work_order_id']) ??
        _readNonEmptyString(item['workOrderId']) ??
        _readNonEmptyString(conflict['server_id']) ??
        _readNonEmptyString(conflict['serverId']) ??
        _readNonEmptyString(serverState['id']) ??
        _readNonEmptyString(serverState['work_order_id']) ??
        _readNonEmptyString(serverState['workOrderId']) ??
        _readNonEmptyString(workOrder['id']);
  }

  String? _errorCode(Map<String, dynamic> item) {
    final error = _asStringMap(item['error']);
    return _readNonEmptyString(error['reason']) ??
        _readNonEmptyString(error['code']) ??
        _readNonEmptyString(item['error_code']) ??
        _readNonEmptyString(item['errorCode']);
  }

  String? _conflictCode(Map<String, dynamic> item) {
    final conflict = _asStringMap(item['conflict']);
    return _readNonEmptyString(conflict['conflict_type']) ??
        _readNonEmptyString(conflict['conflictType']) ??
        _errorCode(item);
  }
}

class DioWorkOrderSyncBatchApi implements WorkOrderSyncBatchApi {
  DioWorkOrderSyncBatchApi(this._client, {WorkOrderSyncCodec? codec})
    : _codec = codec ?? const WorkOrderSyncCodec();

  final Dio _client;
  final WorkOrderSyncCodec _codec;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    try {
      final response = await _client.post(
        WorkOrderApiEndpoints.mobileWorkOrderSync,
        data: _codec.encodeRequest(actions),
      );
      return _codec.decodeResponse(response.data);
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }
}

const b107BackendWorkOrderActionTypes = {
  WorkOrderSyncActionTypes.create,
  WorkOrderSyncActionTypes.statusUpdate,
  // D1 (seleção viatura/equipe): assign é replay-elegível (precisa de serverId
  // real + operator_id).
  WorkOrderSyncActionTypes.assign,
  // B-SAN3-16 (item 5) — os 2 pedidos do técnico: dependentes da OS no servidor (saem depois do `create`), com motivo.
  WorkOrderSyncActionTypes.approvalRequest,
  WorkOrderSyncActionTypes.unableToStart,
  // B-APP-PONTA-A-PONTA FP-3: a chegada ao pátio (precisa só do id real da OS).
  WorkOrderSyncActionTypes.yardArrival,
  // B-LEG-M10-03b (R4) — a pré-entrada do guincheiro é replay-elegível (precisa do serverId real da OS).
  WorkOrderSyncActionTypes.towIntake,
};

// B-SAN3-16 — o grupo dos dependentes do replay de OS é DERIVADO do conjunto (todo tipo de envio menos a criação): tipo
// novo no conjunto entra no grupo sem uma segunda lista para esquecer.
final _dependentWorkOrderActionTypes = b107BackendWorkOrderActionTypes
    .difference(const {WorkOrderSyncActionTypes.create});

const b103BackendWorkOrderActionTypes = b107BackendWorkOrderActionTypes;

bool b103WorkOrderActionReadyForBackend(SyncAction action) {
  if (!b107BackendWorkOrderActionTypes.contains(action.type)) {
    return false;
  }

  if (action.type == WorkOrderSyncActionTypes.create) {
    return _readBackendWorkOrderId(action.payload['local_id']) != null &&
        _readBackendWorkOrderId(action.payload['title']) != null;
  }

  final serverId = _readBackendWorkOrderId(action.payload['server_id']);
  final workOrderId = _readBackendWorkOrderId(action.payload['work_order_id']);
  final hasRealWorkOrderId =
      serverId != null ||
      (workOrderId != null && !_isLocalWorkOrderId(workOrderId));

  // assign exige o operador atual (operator_id) além do id remoto da OS.
  if (action.type == WorkOrderSyncActionTypes.assign) {
    return hasRealWorkOrderId &&
        _readBackendWorkOrderId(action.payload['operator_id']) != null;
  }

  // B-SAN3-16 — os 2 pedidos do técnico exigem o motivo, além do id remoto da OS.
  if (action.type == WorkOrderSyncActionTypes.approvalRequest ||
      action.type == WorkOrderSyncActionTypes.unableToStart) {
    return hasRealWorkOrderId && workOrderActionHasReason(action);
  }

  return hasRealWorkOrderId;
}

/// B-SAN3-16 (P1, CRIT16-09) — o pedido de aprovação e o "não consegui iniciar" só saem com motivo: sem ele, o servidor
/// recusaria sempre (`required_field`). A varredura de rotas usa a mesma regra para marcá-los como não enviáveis.
bool workOrderActionHasReason(SyncAction action) =>
    _readBackendWorkOrderId(action.payload['reason']) != null;

String? _readBackendWorkOrderId(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

bool _isLocalWorkOrderId(String value) {
  final normalized = value.trim().toLowerCase();
  return normalized.startsWith('wo-local-') ||
      normalized.startsWith('local-') ||
      normalized.startsWith('tmp-');
}

class WorkOrderSyncReplayService {
  const WorkOrderSyncReplayService({
    required SyncQueueRepository queue,
    required WorkOrderSyncBatchApi api,
    this.maxRetry = 5,
    WorkOrderSyncEntityUpdater? entityUpdater,
    TowIntakeDraftStore? towIntakeDraftStore,
    WorkOrderEvidenceLocalResolver? evidenceLocalResolver,
    bool Function(SyncAction)? canRecoverCreation,
  }) : _queue = queue,
       _api = api,
       _entityUpdater = entityUpdater,
       _towIntakeDraftStore = towIntakeDraftStore,
       _evidenceLocalResolver = evidenceLocalResolver,
       _canRecoverCreation = canRecoverCreation;

  final SyncQueueRepository _queue;
  final WorkOrderSyncBatchApi _api;
  final int maxRetry;
  final WorkOrderSyncEntityUpdater? _entityUpdater;
  final TowIntakeDraftStore? _towIntakeDraftStore;
  final WorkOrderEvidenceLocalResolver? _evidenceLocalResolver;
  final bool Function(SyncAction)? _canRecoverCreation;

  TowIntakeDraftStore get _intakeDraftStore =>
      _towIntakeDraftStore ?? sharedTowIntakeDraftStore;

  Future<SyncReplayResult> replayTenant(String tenantId) async {
    // B-FOTO-PRESA (#1165) — religa fotos (e demais dependentes) que ficaram
    // sem id remoto porque o app morreu (ou o passo errou) entre o aceite da
    // criação (persistido) e o mapeamento. Toda criação já aceita com resultado
    // conhecido volta a injetar o id nos dependentes que ainda não o têm.
    await _relinkStalledDependents(tenantId);

    final createResult = await _replayEligible(
      tenantId,
      actionTypes: const {WorkOrderSyncActionTypes.create},
    );
    if (createResult.pausedForPersonalData) return createResult;
    final dependentResult = await _replayEligible(
      tenantId,
      actionTypes: _dependentWorkOrderActionTypes,
    );
    return SyncReplayResult(
      synced: [...createResult.synced, ...dependentResult.synced],
      failed: [...createResult.failed, ...dependentResult.failed],
      conflicts: [...createResult.conflicts, ...dependentResult.conflicts],
      pausedForPersonalData: dependentResult.pausedForPersonalData,
    );
  }

  Future<SyncReplayResult> _replayEligible(
    String tenantId, {
    required Set<String> actionTypes,
  }) async {
    final eligible = (await _queue.pendingForTenant(tenantId))
        .where((a) => actionTypes.contains(a.type))
        .where((a) => a.status != SyncStatus.conflict)
        .where((a) => a.retryCount < maxRetry)
        .where(b103WorkOrderActionReadyForBackend)
        .toList(growable: false);

    if (eligible.isEmpty) {
      return const SyncReplayResult(synced: [], failed: [], conflicts: []);
    }

    final syncing = [
      for (final a in eligible) a.copyWith(status: SyncStatus.syncing),
    ];
    for (final a in syncing) {
      await _queue.update(a);
    }

    List<SyncActionResult> results;
    try {
      results = await _api.sendBatch(syncing);
      // dart format off
    } on ApiSessionExpiredError { // sessão morta: lote de OS
      // dart format on
      for (final a in syncing) {
        await _queue.update(backToPendingSessionExpired(a));
      }
      return const SyncReplayResult(synced: [], failed: [], conflicts: []);
    } on ApiReplayDeferredError catch (error) {
      for (final a in syncing) {
        await _queue.update(backToPendingDeferred(a, error));
      }
      return SyncReplayResult(
        synced: const [],
        failed: const [],
        conflicts: const [],
        pausedForPersonalData: error is ApiPersonalDataRestrictedError,
      );
    } catch (_) {
      final failed = <SyncAction>[];
      for (final a in syncing) {
        final f = a.copyWith(
          status: SyncStatus.failed,
          retryCount: a.retryCount + 1,
          lastErrorCode: 'NETWORK_ERROR',
          lastSafeError: 'Falha de conexão. Tente novamente.',
        );
        await _queue.update(f);
        failed.add(f);
      }
      return SyncReplayResult(
        synced: const [],
        failed: failed,
        conflicts: const [],
      );
    }

    final resultMap = {for (final r in results) r.clientActionId: r};
    final synced = <SyncAction>[];
    final failed = <SyncAction>[];
    final conflicts = <SyncAction>[];

    for (final a in syncing) {
      final result = resultMap[a.clientActionId];
      if (result?.deferredByCutover == true) {
        await _queue.update(
          backToPendingDeferred(a, const ApiCutoverInProgressError()),
        );
        continue;
      }
      final SyncAction next;

      if (result == null) {
        next = a.copyWith(
          status: SyncStatus.failed,
          retryCount: a.retryCount + 1,
          lastErrorCode: 'MISSING_RESULT',
          lastSafeError: 'Ação sem resposta do servidor.',
        );
      } else {
        final resultId = _readBackendWorkOrderId(result.resultRef);
        final createNeedsResultRef =
            a.type == WorkOrderSyncActionTypes.create &&
            (result.status == 'processed' || result.status == 'ignored') &&
            (resultId == null || _isLocalWorkOrderId(resultId));
        next = switch (result.status) {
          'processed' when createNeedsResultRef => a.copyWith(
            status: SyncStatus.failed,
            retryCount: a.retryCount + 1,
            lastErrorCode: 'MISSING_RESULT_REF',
            lastSafeError: 'Criação sem identificador remoto.',
          ),
          'processed' => a.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
            clearLastErrorCode: true,
            clearLastSafeError: true,
            payload: result.resultRef != null
                ? {...a.payload, 'result_ref': result.resultRef}
                : a.payload,
          ),
          'ignored' when createNeedsResultRef => a.copyWith(
            status: SyncStatus.failed,
            retryCount: a.retryCount + 1,
            lastErrorCode: 'MISSING_RESULT_REF',
            lastSafeError: 'Criação sem identificador remoto.',
          ),
          'ignored' => a.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
            clearLastErrorCode: true,
            clearLastSafeError: true,
            payload: result.resultRef != null
                ? {...a.payload, 'result_ref': result.resultRef}
                : a.payload,
          ),
          'conflict' => a.copyWith(
            status: SyncStatus.conflict,
            lastErrorCode: result.errorCode ?? 'CONFLICT',
            lastSafeError: 'Abra Envio e escolha: Minha versão ou Da central.',
            payload: result.resultRef != null
                ? {...a.payload, 'result_ref': result.resultRef}
                : a.payload,
          ),
          'failed' => a.copyWith(
            status: SyncStatus.failed,
            retryCount: a.retryCount + 1,
            lastErrorCode: result.errorCode ?? 'SERVER_FAILED',
            lastSafeError: 'Servidor recusou a ação.',
          ),
          _ => a.copyWith(
            status: SyncStatus.failed,
            retryCount: a.retryCount + 1,
            lastErrorCode: result.errorCode ?? 'SERVER_ERROR',
            lastSafeError: 'Erro ao processar ação. Tente novamente.',
          ),
        };
      }

      await _queue.update(next);
      if (a.type == WorkOrderSyncActionTypes.create &&
          next.status == SyncStatus.synced &&
          result?.resultRef != null) {
        await _mapDependentActions(
          tenantId: tenantId,
          localId: _readBackendWorkOrderId(a.payload['local_id']),
          serverId: result!.resultRef!,
        );
      }
      if (result != null &&
          (next.status == SyncStatus.synced ||
              next.status == SyncStatus.failed ||
              next.status == SyncStatus.conflict)) {
        await _entityUpdater?.call(a, result, next.status);
      }

      // EM-M1003-B-R5 — política única de retenção/limpeza da pré-entrada: só o
      // aceite compatível (`processed`/`ignored` → synced) limpa o rascunho do
      // escopo confirmado; falha/conflito/timeout/5xx PRESERVA fila e draft.
      await _applyTowIntakeDraftPolicy(a, result, next);

      switch (next.status) {
        case SyncStatus.synced:
          synced.add(next);
        case SyncStatus.conflict:
          conflicts.add(next);
        default:
          failed.add(next);
      }
    }

    return SyncReplayResult(
      synced: synced,
      failed: failed,
      conflicts: conflicts,
    );
  }

  /// B-FOTO-PRESA (#1165) — a janela "aceite persistido → mapeamento" do
  /// [_replayEligible] (1445→1449) deixa a foto presa para sempre se o app
  /// morre (ou o passo erra) no meio: a criação já está `synced` e nunca volta
  /// a `pending`, então o mapeamento não roda mais. Aqui, toda criação já
  /// aceita com resultado conhecido repete o mapeamento para os dependentes que
  /// ainda estão sem id (`work_order_id` na foto de OS, `server_id` nos demais).
  /// Idempotente: [_mapDependentActions] só age no campo ainda vazio, não troca
  /// dono (`userId` intacto) e não mistura OS (casa por `local_id`/resolver).
  /// Falha de uma religação não bloqueia a sincronização: a foto segue pendente
  /// (e a tela mostra o motivo), e a passada seguinte tenta de novo.
  Future<void> _relinkStalledDependents(String tenantId) async {
    final actions = await _queue.actionsForTenant(tenantId);
    for (final create in actions) {
      if (create.type != WorkOrderSyncActionTypes.create) continue;
      if (create.status != SyncStatus.synced) continue;
      final serverId = _readBackendWorkOrderId(create.payload['result_ref']);
      final localId = _readBackendWorkOrderId(create.payload['local_id']);
      if (serverId == null ||
          localId == null ||
          (create.lastErrorCode != null &&
              create.lastErrorCode != syncServerVersionKeptErrorCode) ||
          _isLocalWorkOrderId(serverId)) {
        continue;
      }
      // A fila expõe ações de todas as pessoas para religar dependentes; a
      // própria OS, porém, só pode ser recuperada pelo dono da sessão.
      if (_canRecoverCreation?.call(create) ?? false) {
        try {
          await _entityUpdater?.call(
            create,
            SyncActionResult(
              clientActionId: create.clientActionId,
              status: 'processed',
              resultRef: serverId,
            ),
            SyncStatus.synced,
          );
        } catch (_) {
          // Mantém a OS local para uma próxima tentativa, sem impedir fotos.
        }
      }
      try {
        await _mapDependentActions(
          tenantId: tenantId,
          localId: localId,
          serverId: serverId,
        );
      } catch (_) {
        // Religação falhou (ex.: resolver do store indisponível): a foto fica
        // pendente e a tela de sincronização explica o motivo. Não aborta o
        // replay das demais ações nem dos demais domínios.
      }
    }
  }

  Future<void> _mapDependentActions({
    required String tenantId,
    required String? localId,
    required String serverId,
  }) async {
    if (localId == null || serverId.trim().isEmpty) return;
    final actions = await _queue.actionsForTenant(tenantId);
    for (final action in actions) {
      if (action.type == WorkOrderSyncActionTypes.create) continue;

      // Foto de OS: refere a OS por `work_order_id` (o id REAL). A criação aceita
      // injeta o id que o servidor devolveu; sem ele a foto fica "não pronta" para
      // sempre e o arquivo nunca sobe. Vale para a foto nova (com `local_id`) e para
      // a antiga (só `local_evidence_id`, resolvida pelo store).
      if (action.type == EvidenceSyncActionTypes.workOrderPhoto) {
        final photoWorkOrderId = _readBackendWorkOrderId(
          action.payload['work_order_id'],
        );
        if (photoWorkOrderId != null) continue;
        final ownerLocalId = action.payload['local_id'];
        String? resolved;
        if (ownerLocalId is String && ownerLocalId.trim().isNotEmpty) {
          resolved = ownerLocalId;
        } else {
          try {
            resolved = await _resolveEvidenceLocal(action);
          } catch (_) {
            // Uma foto ilegível permanece intacta e não bloqueia as demais.
            continue;
          }
        }
        if (resolved != localId) continue;
        await _queue.update(
          action.copyWith(
            payload: {...action.payload, 'work_order_id': serverId},
          ),
        );
        continue;
      }

      if (action.payload['local_id'] != localId ||
          _readBackendWorkOrderId(action.payload['server_id']) != null) {
        continue;
      }
      await _queue.update(
        action.copyWith(payload: {...action.payload, 'server_id': serverId}),
      );
    }
  }

  /// Resolve o `workOrderLocalId` de uma foto antiga (sem `local_id` no payload)
  /// a partir do `local_evidence_id`. Sem resolver cadastrado, a foto antiga não
  /// é mapeada (e permanece "não pronta", como hoje).
  Future<String?> _resolveEvidenceLocal(SyncAction action) async {
    final resolver = _evidenceLocalResolver;
    if (resolver == null) return null;
    final localEvidenceId = action.payload['local_evidence_id'];
    if (localEvidenceId is! String || localEvidenceId.trim().isEmpty) {
      return null;
    }
    return resolver(localEvidenceId.trim());
  }

  /// EM-M1003-B-R5 — decide, com o resultado TIPADO do replay (nunca "HTTP 2xx
  /// ou ausência de erro"), se o rascunho da pré-entrada é limpo ou preservado.
  Future<void> _applyTowIntakeDraftPolicy(
    SyncAction action,
    SyncActionResult? result,
    SyncAction next,
  ) async {
    if (action.type != WorkOrderSyncActionTypes.towIntake) return;

    final accepted =
        result != null &&
        (result.status == 'processed' || result.status == 'ignored') &&
        next.status == SyncStatus.synced;
    if (accepted) {
      await clearAcceptedTowIntakeDraft(
        action,
      ); // EM-M1003-B-R5:clear-accepted-only
      return;
    }

    return preserveTowIntakeFailure(action); // EM-M1003-B-R5:preserve-failure
  }

  /// Limpa SOMENTE o rascunho do `(tenantId, userId, workOrderLocalId)` que o
  /// próprio `action` carrega, quando os campos ainda são os mesmos enviados.
  /// O recibo de uma revisão anterior preserva qualquer edição posterior.
  Future<void> clearAcceptedTowIntakeDraft(SyncAction action) async {
    final localId = _readBackendWorkOrderId(action.payload['local_id']);
    final userId = _normalizeUserIdForDraft(action.userId);
    final tenantId = action.tenantId.trim();
    final sent = TowIntakeDraft.fromPayload(action.payload);
    if (localId == null || userId == null || tenantId.isEmpty || sent == null) {
      return;
    }

    await _intakeDraftStore.clearIfMatches(
      TowIntakeScope(
        tenantId: tenantId,
        userId: userId,
        workOrderLocalId: localId,
      ),
      sent,
    );
  }

  /// Falha no replay NÃO é sucesso implícito: a fila já registrou o status de
  /// falha e o rascunho do escopo fica intacto para nova tentativa. Nenhum
  /// `clear` vive neste caminho — é a fronteira que T-R5-06 aponta.
  Future<void> preserveTowIntakeFailure(SyncAction action) async {
    // Nada a fazer por design: a pré-entrada já está preservada na fila e no
    // store (CA-R5-06). O aceite compatível é o único caminho que limpa.
  }
}

String? _normalizeUserIdForDraft(String? value) {
  final trimmed = value?.trim();
  if (trimmed == null || trimmed.isEmpty) return null;
  return trimmed;
}

// ── Checklist batch API ───────────────────────────────────────────────────────

abstract class ChecklistSyncBatchApi {
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions);
}

class MockChecklistSyncBatchApi implements ChecklistSyncBatchApi {
  MockChecklistSyncBatchApi({
    this.results = const [],
    this.shouldThrow = false,
  });

  final List<SyncActionResult> results;
  final bool shouldThrow;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    if (shouldThrow) throw const ApiNetworkError();
    return results;
  }
}

// Captures the batch passed to sendBatch — useful in tests.
class CaptureChecklistBatchApi implements ChecklistSyncBatchApi {
  CaptureChecklistBatchApi(this._handler);

  final List<SyncActionResult> Function(List<SyncAction>) _handler;
  List<SyncAction>? captured;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    captured = actions;
    return _handler(actions);
  }
}

// Safe stub: returns empty results until the backend endpoint is available.
class PendingBackendChecklistSyncBatchApi implements ChecklistSyncBatchApi {
  const PendingBackendChecklistSyncBatchApi();

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async =>
      const <SyncActionResult>[];
}

class ChecklistSyncCodec {
  const ChecklistSyncCodec({String Function()? batchIdFactory})
    : _batchIdFactory = batchIdFactory;

  final String Function()? _batchIdFactory;

  Map<String, Object?> encodeRequest(List<SyncAction> actions) {
    return {
      'client_batch_id': _batchIdFactory?.call() ?? _buildBatchId(actions),
      'actions': actions.map(_encodeAction).toList(growable: false),
    };
  }

  List<SyncActionResult> decodeResponse(Object? rawBody) {
    final outer = _asStringMap(rawBody);
    final data = _asStringMap(outer['data'] ?? outer);
    final results = <SyncActionResult>[
      for (final item in _listOfMaps(data['accepted']))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'processed',
            resultRef: _resultRef(item),
            reopenedFromRunId: _reopenedFromRunId(item),
            reopenReason: _reopenReason(item),
          ),
      for (final item in _listOfMaps(
        data['already_applied'] ?? data['alreadyApplied'],
      ))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'ignored',
            resultRef: _resultRef(item),
            reopenedFromRunId: _reopenedFromRunId(item),
            reopenReason: _reopenReason(item),
          ),
      for (final item in _listOfMaps(data['rejected']))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'failed',
            errorCode: _errorCode(item) ?? 'CHECKLIST_REJECTED',
          ),
      for (final item in _listOfMaps(data['conflicts']))
        if (_clientActionId(item) != null)
          SyncActionResult(
            clientActionId: _clientActionId(item)!,
            status: 'conflict',
            errorCode: _conflictCode(item) ?? 'CHECKLIST_CONFLICT',
            conflictServerId: _conflictServerId(item),
            conflictNextAction: _conflictNextAction(item),
            conflictRetriable: _conflictRetriable(item),
          ),
    ];

    if (results.isNotEmpty) return results;

    final legacy = data['results'] ?? outer['results'];
    return _listOfMaps(legacy)
        .where((item) => _clientActionId(item) != null)
        .map(_legacyResultFromJson)
        .toList(growable: false);
  }

  String _buildBatchId(List<SyncAction> actions) {
    if (actions.isEmpty) return 'checklist-batch-empty';
    final first = actions.first;
    return 'checklist-batch-${first.createdAt.toUtc().millisecondsSinceEpoch}-${first.clientActionId}';
  }

  Map<String, Object?> _encodeAction(SyncAction action) => {
    'client_action_id': action.clientActionId,
    'type': _backendActionType(action),
    'local_created_at': action.createdAt.toUtc().toIso8601String(),
    'payload': _backendPayload(action),
  };

  String _backendActionType(SyncAction action) {
    return switch (action.type) {
      ChecklistSyncActionTypes.answerUpsert =>
        _hasAnswerValue(action.payload)
            ? 'checklist.item_answer'
            : _noteOnly(action.payload)
            ? 'checklist.item_note'
            : 'checklist.item_answer',
      ChecklistSyncActionTypes.runComplete => 'checklist.complete',
      // P0b — CADA tipo do ciclo do guincheiro vira o tipo canônico
      // `checklist.*` que o backend aceita (antes caíam no genérico com o type
      // cru e o efeito se perdia em silêncio).
      ChecklistSyncActionTypes.markerCreate => 'checklist.marker_create',
      ChecklistSyncActionTypes.divergenceCreate =>
        'checklist.divergence_create',
      ChecklistSyncActionTypes.acknowledgementCreate =>
        'checklist.acknowledgement_create',
      ChecklistSyncActionTypes.attachmentAttach =>
        'checklist.attachment_attach',
      _ => action.type,
    };
  }

  Map<String, Object?> _backendPayload(SyncAction action) {
    return switch (action.type) {
      'checklist.yard_run_create' => {
        'process_id': action.payload['process_id'],
        // B-LEG-M02-04b — a fase é a declarada ao criar a run (entry/exit);
        // nunca mais um `entry` fixo que rebaixaria a vistoria de saída.
        'phase': action.payload['phase'] == 'exit' ? 'exit' : 'entry',
      },
      ChecklistSyncActionTypes.answerUpsert => _answerPayload(
        action.payload,
        noteOnly: _noteOnly(action.payload),
      ),
      ChecklistSyncActionTypes.runComplete => _completePayload(action.payload),
      ChecklistSyncActionTypes.markerCreate => _markerPayload(action.payload),
      ChecklistSyncActionTypes.divergenceCreate => _divergencePayload(
        action.payload,
      ),
      ChecklistSyncActionTypes.acknowledgementCreate => _acknowledgementPayload(
        action.payload,
      ),
      ChecklistSyncActionTypes.attachmentAttach => _attachmentPayload(
        action.payload,
      ),
      _ => _sanitizeMap(action.payload),
    };
  }

  // server_run_id baixado (D-CHK-DISPATCH-CREATE) → run_id do backend. O
  // local_run_id vai como fallback (resolveRunId aceita ambos) e em metadata.
  String? _serverRunId(Map<String, Object?> source) =>
      _readNonEmptyString(source['server_run_id']) ??
      _readNonEmptyString(source['run_id']);

  Map<String, Object?> _syncMetadata(Map<String, Object?> source) {
    final localRunId = _readNonEmptyString(source['local_run_id']);
    return <String, Object?>{
      'source': 'mobile_offline',
      if (localRunId != null && localRunId.isNotEmpty)
        'local_run_id': localRunId,
    };
  }

  Map<String, Object?> _markerPayload(Map<String, Object?> source) {
    final localRunId = _readNonEmptyString(source['local_run_id']);
    return Map.unmodifiable(
      <String, Object?>{
        'run_id': _serverRunId(source),
        'local_run_id': localRunId,
        'component_id':
            _readNonEmptyString(source['component_id']) ??
            _readNonEmptyString(source['field_id']),
        'marker_type':
            _readNonEmptyString(source['marker_type']) ??
            _readNonEmptyString(source['type']) ??
            'damage',
        'description': _readNonEmptyString(source['description']),
        'position_label': _readNonEmptyString(source['position_label']),
        'label': _readNonEmptyString(source['label']),
        'local_marker_id': _readNonEmptyString(source['local_marker_id']),
        'metadata': _syncMetadata(source),
      }..removeWhere((_, value) => value == null),
    );
  }

  Map<String, Object?> _divergencePayload(Map<String, Object?> source) {
    final localRunId = _readNonEmptyString(source['local_run_id']);
    return Map.unmodifiable(
      <String, Object?>{
        'run_id': _serverRunId(source),
        'local_run_id': localRunId,
        'component_id':
            _readNonEmptyString(source['component_id']) ??
            _readNonEmptyString(source['field_id']),
        'observation':
            _readNonEmptyString(source['observation']) ??
            _readNonEmptyString(source['note']),
        'metadata': _syncMetadata(source),
      }..removeWhere((_, value) => value == null),
    );
  }

  Map<String, Object?> _acknowledgementPayload(Map<String, Object?> source) {
    final localRunId = _readNonEmptyString(source['local_run_id']);
    // B-LEG-M02-04b — a ciência da SAÍDA carrega a identidade do retirante e a
    // recusa documentada (motivo + testemunhas). O backend lê esses campos em
    // camelCase dentro de `metadata` (checklist.service.ts acknowledgeRun).
    final metadata = <String, Object?>{
      ..._syncMetadata(source),
      if (_readNonEmptyString(source['signature_attachment_id']) != null)
        'signatureAttachmentId': source['signature_attachment_id'],
      if (_readNonEmptyString(source['recipient_party_id']) != null)
        'recipientPartyId': _readNonEmptyString(source['recipient_party_id']),
      if (source['recipient_version'] is int)
        'recipientVersion': source['recipient_version'],
      if (source['refused'] == true) 'refused': true,
      if (_readNonEmptyString(source['refusal_reason']) != null)
        'refusalReason': _readNonEmptyString(source['refusal_reason']),
      if (source['witnesses'] is List &&
          (source['witnesses'] as List).isNotEmpty)
        'witnesses': List<Object?>.from(source['witnesses'] as List),
    };
    return Map.unmodifiable(
      <String, Object?>{
        'run_id': _serverRunId(source),
        'local_run_id': localRunId,
        'message':
            _readNonEmptyString(source['message']) ??
            _readNonEmptyString(source['observation']),
        'observation': _readNonEmptyString(source['observation']),
        'metadata': metadata,
      }..removeWhere((_, value) => value == null),
    );
  }

  Map<String, Object?> _attachmentPayload(Map<String, Object?> source) {
    final localRunId = _readNonEmptyString(source['local_run_id']);
    final sizeBytes = source['size_bytes'];
    return Map.unmodifiable(
      <String, Object?>{
        'run_id': _serverRunId(source),
        'local_run_id': localRunId,
        'component_id':
            _readNonEmptyString(source['component_id']) ??
            _readNonEmptyString(source['field_id']),
        'local_att_id': _readNonEmptyString(source['local_att_id']),
        'file_name': _readNonEmptyString(source['file_name']),
        'mime_type': _readNonEmptyString(source['mime_type']),
        'size_bytes': sizeBytes is num ? sizeBytes : null,
        'metadata': _syncMetadata(source),
      }..removeWhere((_, value) => value == null),
    );
  }

  Map<String, Object?> _answerPayload(
    Map<String, Object?> source, {
    required bool noteOnly,
  }) {
    final metadata = <String, Object?>{
      'source': 'mobile_offline',
      if (_readNonEmptyString(source['answered_at']) != null)
        'answered_at': _readNonEmptyString(source['answered_at']),
      if (_readNonEmptyString(source['local_run_id']) != null)
        'local_run_id': _readNonEmptyString(source['local_run_id']),
    };
    final observation = _readNonEmptyString(source['observation_text']);
    if (!noteOnly && observation != null) {
      metadata['note'] = observation;
    }

    final payload = <String, Object?>{
      'run_id':
          _readNonEmptyString(source['server_run_id']) ??
          _readNonEmptyString(source['run_id']),
      'component_id':
          _readNonEmptyString(source['component_id']) ??
          _readNonEmptyString(source['field_id']),
      'metadata': metadata,
    };

    if (noteOnly) {
      payload['note'] = observation;
    } else {
      payload['value'] = _extractAnswerValue(source);
    }

    return Map.unmodifiable(payload..removeWhere((_, value) => value == null));
  }

  Map<String, Object?> _completePayload(Map<String, Object?> source) {
    final metadata = <String, Object?>{
      if (_readNonEmptyString(source['completed_at']) != null)
        'completed_at': _readNonEmptyString(source['completed_at']),
      if (source['answer_count'] is num) 'answer_count': source['answer_count'],
      if (_readNonEmptyString(source['local_run_id']) != null)
        'local_run_id': _readNonEmptyString(source['local_run_id']),
    };

    return Map.unmodifiable(
      {
        'run_id':
            _readNonEmptyString(source['server_run_id']) ??
            _readNonEmptyString(source['run_id']),
        'has_divergence': source['has_divergence'] == true,
        'metadata': metadata,
      }..removeWhere((_, value) => value == null),
    );
  }

  bool _noteOnly(Map<String, Object?> payload) {
    return !_hasAnswerValue(payload) &&
        _readNonEmptyString(payload['observation_text']) != null;
  }

  bool _hasAnswerValue(Map<String, Object?> payload) =>
      _extractAnswerValue(payload) != null;

  Object? _extractAnswerValue(Map<String, Object?> payload) {
    if (payload.containsKey('bool_value')) return payload['bool_value'];
    if (payload.containsKey('number_value')) return payload['number_value'];
    if (_readNonEmptyString(payload['choice_value']) != null) {
      return _readNonEmptyString(payload['choice_value']);
    }
    final multi = payload['multi_choice_values'];
    if (multi is List && multi.isNotEmpty) return List<Object?>.from(multi);
    if (_readNonEmptyString(payload['text_value']) != null) {
      return _readNonEmptyString(payload['text_value']);
    }
    return null;
  }

  Map<String, Object?> _sanitizeMap(Map<String, Object?> source) {
    final result = <String, Object?>{};
    for (final entry in source.entries) {
      if (_isForbiddenKey(entry.key)) continue;
      final value = _sanitizeValue(entry.value);
      if (value != null) result[entry.key] = value;
    }
    return Map.unmodifiable(result);
  }

  Object? _sanitizeValue(Object? value) {
    if (value is Map) {
      return _sanitizeMap(Map<String, Object?>.from(value));
    }
    if (value is List) {
      return value.map(_sanitizeValue).whereType<Object>().toList();
    }
    return value;
  }

  bool _isForbiddenKey(String key) {
    final normalized = key.toLowerCase();
    return normalized == 'tenantid' ||
        normalized == 'tenant_id' ||
        normalized == 'accesstoken' ||
        normalized == 'authorization' ||
        normalized == 'token' ||
        normalized == 'path' ||
        normalized == 'local_path' ||
        normalized == 'base64' ||
        normalized == 'file_data' ||
        normalized == 'binary' ||
        normalized == 'bearer';
  }

  String? _readNonEmptyString(Object? value) =>
      value is String && value.trim().isNotEmpty ? value.trim() : null;

  Map<String, dynamic> _asStringMap(Object? value) {
    if (value is Map<String, dynamic>) return value;
    if (value is Map) return Map<String, dynamic>.from(value);
    return const {};
  }

  List<Map<String, dynamic>> _listOfMaps(Object? value) {
    if (value is! List) return const [];
    return value
        .whereType<Map>()
        .map((item) => Map<String, dynamic>.from(item))
        .toList(growable: false);
  }

  SyncActionResult _legacyResultFromJson(Map<String, dynamic> json) {
    return SyncActionResult(
      clientActionId: _clientActionId(json)!,
      status: _readNonEmptyString(json['status']) ?? 'failed',
      resultRef:
          _readNonEmptyString(json['resultRef']) ??
          _readNonEmptyString(json['result_ref']),
      errorCode:
          _readNonEmptyString(json['errorCode']) ??
          _readNonEmptyString(json['error_code']),
    );
  }

  String? _clientActionId(Map<String, dynamic> item) =>
      _readNonEmptyString(item['client_action_id']) ??
      _readNonEmptyString(item['clientActionId']);

  String? _resultRef(Map<String, dynamic> item) {
    final serverState = _asStringMap(
      item['server_state'] ?? item['serverState'],
    );
    final run = _asStringMap(serverState['run']);
    return _readNonEmptyString(item['result_ref']) ??
        _readNonEmptyString(item['resultRef']) ??
        _readNonEmptyString(item['server_run_id']) ??
        _readNonEmptyString(item['checklist_run_id']) ??
        _readNonEmptyString(serverState['id']) ??
        _readNonEmptyString(run['id']);
  }

  String? _errorCode(Map<String, dynamic> item) {
    final error = _asStringMap(item['error']);
    return _readNonEmptyString(error['reason']) ??
        _readNonEmptyString(error['code']) ??
        _readNonEmptyString(item['error_code']) ??
        _readNonEmptyString(item['errorCode']);
  }

  String? _conflictCode(Map<String, dynamic> item) {
    final conflict = _asStringMap(item['conflict']);
    return _readNonEmptyString(conflict['conflict_type']) ??
        _readNonEmptyString(conflict['conflictType']) ??
        _errorCode(item);
  }

  // B-LEG-M02-10c — orientação do conflito (a resolução manual lê o
  // `next_action` do contrato em vez de decorar strings) e cadeia da correção:
  // o recibo `server_state.run` (toChecklistRunDto) já devolve o motivo e a
  // run anterior da reabertura feita pela gestão (Q6=A), sem rota nova.
  String? _conflictServerId(Map<String, dynamic> item) =>
      _readNonEmptyString(_asStringMap(item['conflict'])['server_id']);

  String? _conflictNextAction(Map<String, dynamic> item) =>
      _readNonEmptyString(_asStringMap(item['conflict'])['next_action']) ??
      _readNonEmptyString(_asStringMap(item['conflict'])['nextAction']);

  bool? _conflictRetriable(Map<String, dynamic> item) {
    final value = _asStringMap(item['conflict'])['retriable'];
    return value is bool ? value : null;
  }

  Map<String, dynamic> _runStateOf(Map<String, dynamic> item) => _asStringMap(
    _asStringMap(item['server_state'] ?? item['serverState'])['run'],
  );

  String? _reopenedFromRunId(Map<String, dynamic> item) {
    final run = _runStateOf(item);
    return _readNonEmptyString(run['reopenedFromRunId']) ??
        _readNonEmptyString(run['reopened_from_run_id']);
  }

  String? _reopenReason(Map<String, dynamic> item) {
    final run = _runStateOf(item);
    return _readNonEmptyString(run['reopenReason']) ??
        _readNonEmptyString(run['reopen_reason']);
  }
}

class DioChecklistSyncBatchApi implements ChecklistSyncBatchApi {
  DioChecklistSyncBatchApi(this._client, {ChecklistSyncCodec? codec})
    : _codec = codec ?? const ChecklistSyncCodec();

  final Dio _client;
  final ChecklistSyncCodec _codec;

  @override
  Future<List<SyncActionResult>> sendBatch(List<SyncAction> actions) async {
    try {
      final response = await _client.post(
        ChecklistApiEndpoints.mobileChecklistSync,
        data: _codec.encodeRequest(actions),
      );
      return _codec.decodeResponse(response.data);
    } on DioException catch (e) {
      throw mapDioError(e);
    }
  }
}

// ── Checklist replay service ──────────────────────────────────────────────────

const _checklistActionTypes = {
  ChecklistSyncActionTypes.runCreate,
  ChecklistSyncActionTypes.answerUpsert,
  ChecklistSyncActionTypes.runComplete,
  ChecklistSyncActionTypes.markerCreate,
  ChecklistSyncActionTypes.divergenceCreate,
  ChecklistSyncActionTypes.acknowledgementCreate,
  ChecklistSyncActionTypes.attachmentAttach,
};

const b102BackendChecklistActionTypes = {
  ChecklistSyncActionTypes.answerUpsert,
  ChecklistSyncActionTypes.runComplete,
};

bool b102ChecklistActionReadyForBackend(SyncAction action) {
  if (!b102BackendChecklistActionTypes.contains(action.type)) {
    return false;
  }

  final serverRunId = _readBackendRunId(action.payload['server_run_id']);
  if (serverRunId != null) return true;

  final runId = _readBackendRunId(action.payload['run_id']);
  return runId != null && !runId.startsWith('clrun-local-');
}

// PR-B (D-CHK-DISPATCH-CREATE) — o ciclo COMPLETO do guincheiro é replay-elegível
// (answer/note/complete/marker/divergence/ack/attachment), MENOS `run.create`
// (a run é criada pelo despacho, não pelo guincheiro). A elegibilidade exige o
// server_run_id baixado (sem ele, a ação fica pendente até o download carimbar).
const backendChecklistActionTypes = {
  ChecklistSyncActionTypes.answerUpsert,
  ChecklistSyncActionTypes.runComplete,
  ChecklistSyncActionTypes.markerCreate,
  ChecklistSyncActionTypes.divergenceCreate,
  ChecklistSyncActionTypes.acknowledgementCreate,
  ChecklistSyncActionTypes.attachmentAttach,
};

bool checklistActionReadyForBackend(SyncAction action) {
  if (!backendChecklistActionTypes.contains(action.type)) {
    return false;
  }

  final serverRunId = _readBackendRunId(action.payload['server_run_id']);
  if (serverRunId != null) return true;

  // Um run_id explícito não-local (uuid do servidor) também é aceito. Ids locais
  // têm prefixo `clrun-` (clrun-c_/clrun-e_/clrun-local-).
  final runId = _readBackendRunId(action.payload['run_id']);
  return runId != null && !runId.startsWith('clrun-');
}

String? _readBackendRunId(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

// Conflitos de checklist que NÃO são terminais: são corridas de ordem que se
// resolvem numa nova tentativa (mapeadas para `failed`, limitado por maxRetry),
// em vez de prender a ação em `conflict` para sempre. O backend envia o código
// no conflict_type (ex.: ACKNOWLEDGEMENT_NOT_REQUIRED / acknowledgement_not_required).
const _retryableChecklistConflictCodes = {'acknowledgement_not_required'};

bool _isRetryableChecklistConflict(String? errorCode) {
  if (errorCode == null) return false;
  return _retryableChecklistConflictCodes.contains(errorCode.toLowerCase());
}

/// B-LEG-M02-10c — RETENÇÃO CENTRAL DA PROVA da vistoria de pátio na correção
/// (reabertura pela gestão, Q6=A): erro, timeout, conflito, `rejected`,
/// `pending_review` e `scan_failed` PRESERVAM a ação na fila e o blob local;
/// SOMENTE o status de servidor `stored` permite remover o blob. É o mesmo
/// critério do upload multipart (§B-108), nomeado aqui como regra única do
/// fluxo de correção — nenhum reenvio "resolve" apagando prova.
const checklistReopenBlobRetention = 'checklist_reopen_blob_retention';

bool checklistProofAllowsBlobRemoval(String? serverStatus) =>
    serverStatus == 'stored';

/// B-LEG-M02-10c — carimba no payload da ação o que o recibo do servidor
/// trouxe e o aparelho precisa lembrar: o id da entidade criada, a cadeia da
/// correção (motivo + versão anterior, do `server_state.run`) e a orientação
/// do conflito (`next_action`/`server_id`) para a resolução manual. Sem novo
/// schema: o payload da fila já é persistido.
Map<String, Object?> _stampReceipt(SyncAction action, SyncActionResult result) {
  final stamp = <String, Object?>{
    if (result.resultRef != null) 'result_ref': result.resultRef!,
    if (result.reopenReason != null) 'reopen_reason': result.reopenReason!,
    if (result.reopenedFromRunId != null)
      'reopened_from_run_id': result.reopenedFromRunId!,
    if (result.conflictNextAction != null)
      'conflict_next_action': result.conflictNextAction!,
    if (result.conflictServerId != null)
      'conflict_server_id': result.conflictServerId!,
  };
  if (stamp.isEmpty) return action.payload;
  return {...action.payload, ...stamp};
}

class ChecklistSyncReplayService {
  const ChecklistSyncReplayService({
    required SyncQueueRepository queue,
    required ChecklistSyncBatchApi api,
    this.maxRetry = 5,
    this.beginSession,
    this.recoveryQueue,
    this.prepareAction,
    Set<String>? supportedActionTypes,
    bool Function(SyncAction action)? extraEligibility,
  }) : _queue = queue,
       _api = api,
       _supportedActionTypes = supportedActionTypes ?? _checklistActionTypes,
       _extraEligibility = extraEligibility;

  final SyncQueueRepository _queue;
  final ChecklistSyncBatchApi _api;
  final int maxRetry;
  final bool Function() Function()? beginSession;
  final SyncQueueRepository? recoveryQueue;
  final Future<SyncAction?> Function(SyncAction action)? prepareAction;
  final Set<String> _supportedActionTypes;
  final bool Function(SyncAction action)? _extraEligibility;

  static const _empty = SyncReplayResult(synced: [], failed: [], conflicts: []);

  Future<SyncReplayResult> _defer(
    List<SyncAction> marked, [
    SyncAction Function(SyncAction)? toPending,
  ]) async {
    for (final action in marked) {
      await restoreInterruptedReplay(
        recoveryQueue ?? _queue,
        action,
        toPending?.call(action) ?? action.copyWith(status: SyncStatus.pending),
      );
    }
    return _empty;
  }

  Future<SyncReplayResult> replayTenant(String tenantId) async {
    final alive = beginSession?.call() ?? () => true;
    if (!alive()) return _empty;
    final marked = <SyncAction>[];
    try {
      return await _replay(tenantId, alive, marked);
    } on SyncOwnershipError {
      if (alive()) rethrow;
      return await _defer(marked);
    }
  }

  Future<SyncReplayResult> _replay(
    String tenantId,
    bool Function() alive,
    List<SyncAction> marked,
  ) async {
    final all = await _queue.pendingForTenant(tenantId);
    final eligible = all
        .where((a) => _supportedActionTypes.contains(a.type))
        .where((a) => a.status != SyncStatus.conflict)
        .where((a) => a.retryCount < maxRetry)
        .where((a) => _extraEligibility?.call(a) ?? true)
        .toList();

    if (eligible.isEmpty) return _empty;

    // ORDEM DO LOTE (junta PR-B): o backend processa o batch NA ORDEM do array.
    // Ordenar por created_at garante divergence → ack → complete na sequência em
    // que o guincheiro os produziu — sem isso, o `complete` podia ser processado
    // antes do `divergence`/`ack` (rebaixando pending_acknowledgement→completed)
    // e a ciência 409-perder. Ordenação ESTÁVEL: empates de created_at preservam
    // a ordem do store (que já vem por created_at, rowid).
    final indexed = eligible.asMap().entries.toList()
      ..sort((a, b) {
        final byTime = a.value.createdAt.compareTo(b.value.createdAt);
        return byTime != 0 ? byTime : a.key.compareTo(b.key);
      });
    final ordered = <SyncAction>[];
    for (final entry in indexed) {
      final prepared = prepareAction == null
          ? entry.value
          : await prepareAction!(entry.value);
      if (!alive()) return _empty;
      if (prepared != null) ordered.add(prepared);
    }
    if (ordered.isEmpty) return _empty;

    final syncing = [
      for (final a in ordered) a.copyWith(status: SyncStatus.syncing),
    ];
    for (final a in syncing) {
      if (!alive()) return _defer(marked);
      await _queue.update(a);
      marked.add(a);
    }
    if (!alive()) return _defer(marked);

    List<SyncActionResult> results;
    try {
      results = await _api.sendBatch(syncing);
      // dart format off
    } on ApiSessionExpiredError { // sessão morta: lote de checklist
      // dart format on
      return _defer(marked, backToPendingSessionExpired);
    } on ApiReplayDeferredError catch (error) {
      for (final a in syncing) {
        if (!alive()) return _defer(marked);
        await _queue.update(backToPendingDeferred(a, error));
      }
      return const SyncReplayResult(synced: [], failed: [], conflicts: []);
    } on SyncOwnershipError {
      rethrow;
    } catch (_) {
      final failed = <SyncAction>[];
      for (final a in syncing) {
        if (!alive()) return _defer(marked);
        final f = a.copyWith(
          status: SyncStatus.failed,
          retryCount: a.retryCount + 1,
          lastErrorCode: 'NETWORK_ERROR',
          lastSafeError: 'Falha de conexão. Tente novamente.',
        );
        await _queue.update(f);
        failed.add(f);
      }
      return SyncReplayResult(
        synced: const [],
        failed: failed,
        conflicts: const [],
      );
    }

    final resultMap = {for (final r in results) r.clientActionId: r};
    final synced = <SyncAction>[];
    final failed = <SyncAction>[];
    final conflicts = <SyncAction>[];

    for (final a in syncing) {
      if (!alive()) return _defer(marked);
      final result = resultMap[a.clientActionId];
      if (result?.deferredByCutover == true) {
        await _queue.update(
          backToPendingDeferred(a, const ApiCutoverInProgressError()),
        );
        continue;
      }
      final SyncAction next;

      if (result == null) {
        next = a.copyWith(
          status: SyncStatus.failed,
          retryCount: a.retryCount + 1,
          lastErrorCode: 'MISSING_RESULT',
          lastSafeError: 'Ação sem resposta do servidor.',
        );
      } else {
        next = switch (result.status) {
          'processed' => a.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
            clearLastErrorCode: true,
            clearLastSafeError: true,
            payload: _stampReceipt(a, result),
          ),
          // NÃO-TERMINAL (junta PR-B): 409 ACKNOWLEDGEMENT_NOT_REQUIRED é uma
          // corrida de ordem (o ack chegou antes de a run virar
          // pending_acknowledgement), não um conflito que exige decisão manual.
          // Marcar `conflict` prenderia a ciência PARA SEMPRE (o replay exclui
          // ações em conflito). Mapeia para `failed` → re-tenta (limitado por
          // maxRetry); no próximo passe o divergence/ordem já foi aplicado.
          'conflict' when _isRetryableChecklistConflict(result.errorCode) =>
            a.copyWith(
              status: SyncStatus.failed,
              retryCount: a.retryCount + 1,
              lastErrorCode: result.errorCode ?? 'CONFLICT',
              lastSafeError:
                  'Aguardando etapa anterior. Nova tentativa em '
                  'breve.',
            ),
          'conflict' => a.copyWith(
            status: SyncStatus.conflict,
            lastErrorCode: result.errorCode ?? 'CONFLICT',
            lastSafeError: 'Conflito remoto exige decisão manual.',
            // B-LEG-M02-10c — a orientação do contrato fica na ação para a
            // resolução manual ler (ex.: stop_retrying_and_request_run_reopen).
            payload: _stampReceipt(a, result),
          ),
          'failed' => a.copyWith(
            status: SyncStatus.failed,
            retryCount: a.retryCount + 1,
            lastErrorCode: result.errorCode ?? 'SERVER_FAILED',
            lastSafeError: 'Servidor recusou a ação.',
          ),
          'ignored' => a.copyWith(
            status: SyncStatus.synced,
            processedAt: DateTime.now().toUtc(),
            clearLastErrorCode: true,
            clearLastSafeError: true,
            payload: _stampReceipt(a, result),
          ),
          _ => a.copyWith(
            status: SyncStatus.failed,
            retryCount: a.retryCount + 1,
            lastErrorCode: result.errorCode ?? 'SERVER_ERROR',
            lastSafeError: 'Erro ao processar ação. Tente novamente.',
          ),
        };
      }

      if (!alive()) return _defer(marked);
      await _queue.update(next);

      switch (next.status) {
        case SyncStatus.synced:
          synced.add(next);
        case SyncStatus.conflict:
          conflicts.add(next);
        default:
          failed.add(next);
      }
    }

    return SyncReplayResult(
      synced: synced,
      failed: failed,
      conflicts: conflicts,
    );
  }
}
