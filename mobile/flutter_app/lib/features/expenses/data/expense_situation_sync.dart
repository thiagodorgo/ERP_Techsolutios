import 'dart:async';

import 'package:dio/dio.dart';

import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/http_client.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../domain/expense_models.dart';
import 'expense_repository.dart';

/// A situação de um relatório no servidor, com o motivo quando ele foi devolvido ou recusado.
class ExpenseSituation {
  const ExpenseSituation({
    required this.reportId,
    required this.status,
    this.reason,
  });

  final String reportId;
  final ExpenseReportStatus status;
  final String? reason;
}

abstract interface class ExpenseSituationApi {
  Future<List<ExpenseSituation>> fetch(List<String> reportIds);
}

/// Sem sessão, nada é consultado e a última situação conhecida continua.
class PendingExpenseSituationApi implements ExpenseSituationApi {
  const PendingExpenseSituationApi();

  @override
  Future<List<ExpenseSituation>> fetch(List<String> reportIds) =>
      Future.error(const ApiUnauthorizedError());
}

class DioExpenseSituationApi implements ExpenseSituationApi {
  const DioExpenseSituationApi(this._client);

  final Dio _client;

  @override
  Future<List<ExpenseSituation>> fetch(List<String> reportIds) async {
    try {
      final response = await _client.get<Map<String, dynamic>>(
        ExpenseApiEndpoints.expenseReports,
        queryParameters: {
          'view': 'own',
          'report_ids': reportIds.join(','),
          'limit': expenseSituationBatch,
        },
      );
      return [
        for (final row in response.data!['items'] as List<dynamic>)
          ?_fromJson(row as Map<String, dynamic>),
      ];
    } on DioException catch (error) {
      throw mapDioError(error);
    }
  }

  /// Situação que esta versão não conhece fica de fora: o aparelho mantém a última.
  static ExpenseSituation? _fromJson(Map<String, dynamic> json) {
    final status = _statusByServerName[json['status']];
    if (status == null) return null;
    final decision = json['lastDecision'] as Map<String, dynamic>?;
    return ExpenseSituation(
      reportId: json['id'] as String,
      status: status,
      reason: decision?['reason'] as String?,
    );
  }
}

/// O servidor aceita até 50 relatórios por consulta.
const expenseSituationBatch = 50;

final _statusByServerName = {
  for (final status in ExpenseReportStatus.values)
    if (status != ExpenseReportStatus.syncPending)
      status.name.replaceAllMapped(
        RegExp('[A-Z]'),
        (letter) => '_${letter[0]!.toLowerCase()}',
      ): status,
};

/// Lê no servidor a situação dos relatórios já enviados por esta pessoa e a traz para o aparelho.
///
/// O que ainda espera na fila vence a resposta: um reenvio que não saiu nunca é desfeito. Quando o
/// relatório volta devolvido, o item e a foto que o servidor recusou por ele estar enviado retornam
/// à fila com a MESMA chave, então nada se perde nem é lançado de novo.
class ExpenseSituationSyncService {
  ExpenseSituationSyncService({
    required SyncQueueRepository queue,
    required LocalExpenseRepository repository,
    required ExpenseSituationApi api,
    bool Function()? isCurrent,
    DateTime Function()? now,
  }) : _queue = queue,
       _repository = repository,
       _api = api,
       _isCurrent = isCurrent ?? (() => true),
       _now = now ?? (() => DateTime.now().toUtc());

  final SyncQueueRepository _queue;
  final LocalExpenseRepository _repository;
  final ExpenseSituationApi _api;
  final bool Function() _isCurrent;
  final DateTime Function() _now;
  Completer<void>? _running;

  /// Melhor esforço: sem sinal ou com falha, fica a última situação conhecida, com a hora dela.
  Future<void> refresh(String tenantId) async {
    final running = _running;
    if (running != null) return running.future;
    final done = _running = Completer<void>();
    try {
      await _refresh(tenantId);
    } finally {
      _running = null;
      done.complete();
    }
  }

  Future<void> _refresh(String tenantId) async {
    if (_api is PendingExpenseSituationApi) return;
    try {
      await _repository.load();
      final reports = _repository.reportsToFollow;
      for (
        var start = 0;
        start < reports.length;
        start += expenseSituationBatch
      ) {
        await _refreshBatch(
          tenantId,
          reports.skip(start).take(expenseSituationBatch).toList(),
        );
      }
    } catch (_) {
      // A próxima passada consulta de novo.
    }
  }

  Future<void> _refreshBatch(
    String tenantId,
    List<ExpenseReport> reports,
  ) async {
    // Lida antes e depois: o reenvio pode sair da fila, ou chegar a ela, com a consulta em curso.
    final waiting = await _waiting(tenantId);
    final answer = {
      for (final row in await _api.fetch([
        for (final report in reports) report.serverId!,
      ]))
        row.reportId: row,
    };
    waiting.addAll(await _waiting(tenantId));
    if (!_isCurrent()) return;

    final checkedAt = _now();
    final next = <ExpenseReport, ExpenseReport>{};
    for (final report in reports) {
      final situation = answer[report.serverId];
      if (situation == null) continue;
      final types = [
        for (final (reportId, type) in waiting)
          if (reportId == report.localId) type,
      ];
      if (types.contains(ExpenseSyncActionTypes.reportSubmit)) continue;
      if (situation.status == ExpenseReportStatus.draft && types.isNotEmpty) {
        continue;
      }
      next[report] = report.withSituation(
        situation.status,
        reason: situation.reason,
        checkedAt: checkedAt,
      );
    }
    await _repository.applySituations(next);

    for (final report in next.values) {
      if (report.status == ExpenseReportStatus.returned) {
        await _requeueLocked(tenantId, report.localId);
      }
    }
  }

  Future<Set<(String?, String)>> _waiting(String tenantId) async => {
    for (final action in await _queue.actionsForTenant(tenantId))
      if (action.status != SyncStatus.synced &&
          action.status != SyncStatus.conflict)
        (action.payload['report_local_id'] as String?, action.type),
  };

  Future<void> _requeueLocked(String tenantId, String reportLocalId) async {
    for (final action in await _queue.actionsForTenant(tenantId)) {
      if (action.status != SyncStatus.conflict ||
          action.payload['report_local_id'] != reportLocalId) {
        continue;
      }
      final isReceipt =
          action.type == ExpenseSyncActionTypes.receiptAttach &&
          action.lastErrorCode == 'RECEIPT_REPORT_LOCKED';
      final isItem =
          action.type == ExpenseSyncActionTypes.itemCreate &&
          action.lastErrorCode?.toLowerCase() == 'status_not_editable';
      if (!isReceipt && !isItem) continue;
      await _queue.update(
        action.copyWith(
          status: SyncStatus.pending,
          retryCount: 0,
          clearLastErrorCode: true,
          clearLastSafeError: true,
          clearProcessedAt: true,
        ),
      );
      final receiptLocalId = action.payload['receipt_local_id'];
      if (isReceipt && receiptLocalId is String) {
        await _repository.markReceiptUploadPending(
          reportLocalId,
          receiptLocalId,
        );
      }
    }
  }
}
