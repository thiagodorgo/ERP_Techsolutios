import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/evidence/evidence_blob_store.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/drift_expense_local_store.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/sync/sync_action_factory.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../domain/expense_models.dart';
import '../services/expense_totals_calculator.dart';
import 'expense_local_store.dart';

class ExpenseAmountException implements Exception {
  const ExpenseAmountException(this.message);

  final String message;

  @override
  String toString() => message;
}

class ExpenseMutationResult {
  const ExpenseMutationResult({required this.report, required this.action});

  final ExpenseReport report;
  final SyncAction action;
}

class LocalExpenseRepository extends ChangeNotifier {
  LocalExpenseRepository({
    required BootstrapSession session,
    required SyncQueueRepository syncQueue,
    required SyncActionFactory actionFactory,
    required ExpenseLocalStore localStore,
    EvidenceBlobStore? blobStore,
    List<ExpenseReport> seedReports = const <ExpenseReport>[],
  }) : _session = session,
       _syncQueue = syncQueue,
       _actionFactory = actionFactory,
       _localStore = localStore,
       _blobStore = blobStore,
       _reports = seedReports;

  final BootstrapSession _session;
  final SyncQueueRepository _syncQueue;
  final SyncActionFactory _actionFactory;
  final ExpenseLocalStore _localStore;
  final EvidenceBlobStore? _blobStore;
  final _fallbackDrafts = InMemoryExpenseLocalStore();
  List<ExpenseReport> _reports;
  bool _loaded = false;
  int _reportSequence = 10;
  int _itemSequence = 10;
  int _receiptSequence = 10;

  List<ExpenseReport> get reports => List.unmodifiable(_reports);

  ExpenseDraftScope damageDraftScope(String reportId) =>
      (_session.activeTenant.tenantId, _session.user.userId, reportId);

  ExpenseDamageDraftStore get _damageDrafts {
    final store = _localStore;
    return store is ExpenseDamageDraftStore
        ? store as ExpenseDamageDraftStore
        : _fallbackDrafts;
  }

  Future<Map<DamageEvidenceSlot, EvidencePickerResult>> loadDamageEvidence(
    String reportId,
  ) => _damageDrafts.loadDamageEvidence(damageDraftScope(reportId));

  ExpenseDraftScope _maintenanceDraftScope(String reportId) =>
      damageDraftScope('$reportId/maintenance');

  Future<EvidencePickerResult?> loadMaintenanceReceipt(String reportId) async {
    final draft = await _damageDrafts.loadDamageEvidence(
      _maintenanceDraftScope(reportId),
    );
    return draft[DamageEvidenceSlot.receipt];
  }

  Future<void> saveMaintenanceReceipt(
    String reportId,
    EvidencePickerResult evidence,
  ) => _saveEvidence(
    _maintenanceDraftScope(reportId),
    DamageEvidenceSlot.receipt,
    evidence,
  );

  Future<void> saveDamageEvidence(
    String reportId,
    DamageEvidenceSlot slot,
    EvidencePickerResult evidence,
  ) => _saveEvidence(damageDraftScope(reportId), slot, evidence);

  Future<void> _saveEvidence(
    ExpenseDraftScope scope,
    DamageEvidenceSlot slot,
    EvidencePickerResult evidence,
  ) async {
    if (evidence.bytes?.isNotEmpty != true || evidence.sha256 == null) {
      throw StateError('invalid_damage_evidence');
    }
    await _damageDrafts.saveDamageEvidence(scope, slot, evidence);
  }

  Future<void> load({bool seedIfEmpty = false}) async {
    if (_loaded) {
      return;
    }

    final stored = await _localStore.loadReports();
    final demoSeed = seedIfEmpty || identical(_session, devBootstrapSession);
    if (stored.isEmpty && demoSeed) {
      _reports = _initialReports(_session);
      await _persistReports();
    } else {
      _reports = stored
          .where((report) => report.tenantId == _session.activeTenant.tenantId)
          .toList(growable: false);
    }
    _loaded = true;
    _refreshSequences();
    notifyListeners();
  }

  ExpensePolicy get activePolicy {
    return ExpensePolicy(
      tenantId: _session.activeTenant.tenantId,
      version: _session.expensePolicy.version,
      categoryLimits: _session.expensePolicy.categoryLimits,
      receiptRequiredCategories:
          _session.expensePolicy.receiptRequiredCategories,
    );
  }

  List<ExpenseCategorySnapshot> get categories => _session.expenseCategories;

  ExpenseReport? findReport(String localId) {
    for (final report in _reports) {
      if (report.localId == localId) {
        return report;
      }
    }
    return null;
  }

  /// Os relatórios desta pessoa que já estão no servidor e ainda podem mudar de situação.
  List<ExpenseReport> get reportsToFollow => [
    for (final report in _reports)
      if (report.serverId != null &&
          report.employeeId == _session.user.userId &&
          report.status != ExpenseReportStatus.paid &&
          report.status != ExpenseReportStatus.cancelled)
        report,
  ];

  /// Troca cada relatório pela versão com a situação do servidor; o que mudou durante a consulta
  /// fica como está.
  Future<void> applySituations(Map<ExpenseReport, ExpenseReport> next) async {
    if (!_reports.any(next.containsKey)) return;
    _reports = [for (final report in _reports) next[report] ?? report];
    notifyListeners();
    await _persistReports();
  }

  String? serverIdForReport(String localId) => findReport(localId)?.serverId;

  Future<void> markReportSynced(String localId, String serverId) async {
    await load();
    final report = findReport(localId);
    if (report == null || report.serverId == serverId) return;
    await _replace(report.copyWith(serverId: serverId));
  }

  Future<ExpenseMutationResult> createReport({
    required String title,
    required double advanceAmount,
    String? costCenter,
  }) async {
    await load();
    final localId = 'PC-local-${_reportSequence++}';
    final createdAt = DateTime.now().toUtc();
    final report = ExpenseReport(
      localId: localId,
      title: title.trim().isEmpty
          ? 'Prestação de Contas de campo'
          : title.trim(),
      tenantId: _session.activeTenant.tenantId,
      employeeId: _session.user.userId,
      policyVersion: _session.expensePolicy.version,
      status: ExpenseReportStatus.syncPending,
      advance: ExpenseAdvance(
        tenantId: _session.activeTenant.tenantId,
        amount: advanceAmount,
      ),
      createdAt: createdAt,
    );
    final action = _actionFactory.create(
      tenantId: report.tenantId,
      type: ExpenseSyncActionTypes.reportCreate,
      payload: {
        'local_id': report.localId,
        'title': report.title,
        'employee_id': report.employeeId,
        'policy_version': report.policyVersion,
        'advance_amount': advanceAmount,
        'employeeUserId': report.employeeId,
        'periodStart': createdAt.toIso8601String(),
        'periodEnd': createdAt.toIso8601String(),
        'origin': 'mobile',
        'cost_center': costCenter,
        'advanceAmount': advanceAmount,
      },
    );

    _reports = [report, ..._reports];
    notifyListeners();
    await _persistReports();
    await _syncQueue.enqueue(action);
    return ExpenseMutationResult(report: report, action: action);
  }

  Future<ExpenseMutationResult> addItem({
    required String reportId,
    required String categoryId,
    required double amount,
    required String city,
    required String vendorName,
    String? vehicleId,
    String? fuelLiters,
    String? odometerKm,
    String? damageDescription,
    String? maintenanceDescription,
    String? notes,
    EvidencePickerResult? maintenanceReceipt,
    bool attachReceiptPlaceholder = false,
    Map<DamageEvidenceSlot, EvidencePickerResult> damageEvidence = const {},
  }) async {
    await load();
    final report = findReport(reportId);
    if (report == null) {
      throw ArgumentError.value(reportId, 'reportId', 'Report not found');
    }

    final cents = expenseCents(amount);
    if (cents == null) {
      throw const ExpenseAmountException(
        'Informe um valor em centavos inteiros dentro do limite do relatório.',
      );
    }
    final currentTotal = expenseItemsTotalCents(report.activeItems);
    if (currentTotal == null) {
      throw const ExpenseAmountException(
        'O total do relatório deve ter centavos inteiros.',
      );
    }
    final nextTotal = currentTotal + cents;
    if (expenseCents(nextTotal / 100) != nextTotal) {
      throw const ExpenseAmountException(
        'O total do relatório excede o limite de precisão.',
      );
    }

    final itemLocalId = 'item-local-${_itemSequence++}';
    final spentAt = DateTime.now().toUtc();
    final isMaintenance = categoryId == 'maintenance';
    if (isMaintenance &&
        (maintenanceReceipt == null ||
            _trimmedOrNull(maintenanceDescription) == null)) {
      throw StateError('invalid_maintenance_draft');
    }
    final evidenceToPersist = isMaintenance
        ? {DamageEvidenceSlot.receipt: maintenanceReceipt!}
        : damageEvidence;
    final receipts = <Receipt>[];
    if (evidenceToPersist.isNotEmpty) {
      final blobStore = _blobStore;
      if ((!isMaintenance &&
              (categoryId != 'damage' ||
                  !DamageEvidenceSlot.values.every(
                    damageEvidence.containsKey,
                  ))) ||
          report.employeeId != _session.user.userId ||
          blobStore == null) {
        throw StateError('invalid_expense_evidence_draft');
      }
      for (final evidence in evidenceToPersist.values) {
        final bytes = evidence.bytes!;
        final reference = await blobStore.save(
          bytes,
          contentType: evidence.mimeType,
        );
        receipts.add(
          Receipt(
            localId: 'receipt-local-${_receiptSequence++}',
            tenantId: report.tenantId,
            reportLocalId: report.localId,
            itemLocalId: itemLocalId,
            fileName: evidence.fileName,
            mimeType: evidence.mimeType,
            sizeBytes: bytes.length,
            localReference: reference,
            sha256Hash: evidence.sha256,
            captureSource:
                evidence.captureSource == EvidenceCaptureSource.camera
                ? ReceiptCaptureSource.camera
                : ReceiptCaptureSource.gallery,
            uploadStatus: ReceiptUploadStatus.pending,
            createdAt: spentAt,
          ),
        );
      }
    }
    final item = ExpenseItem(
      localId: itemLocalId,
      tenantId: report.tenantId,
      categoryId: categoryId,
      amount: amount,
      date: spentAt,
      city: city.trim().isEmpty ? null : city.trim(),
      vendorName: vendorName.trim().isEmpty ? null : vendorName.trim(),
      vehicleId: _trimmedOrNull(vehicleId),
      fuelLiters: _trimmedOrNull(fuelLiters),
      odometerKm: _trimmedOrNull(odometerKm),
      damageDescription: _trimmedOrNull(damageDescription),
      maintenanceDescription: _trimmedOrNull(maintenanceDescription),
      receipts: receipts.isNotEmpty
          ? receipts
          : attachReceiptPlaceholder
          ? [
              Receipt(
                localId: 'receipt-local-${_receiptSequence++}',
                tenantId: report.tenantId,
                reportLocalId: report.localId,
                itemLocalId: itemLocalId,
                captureSource: ReceiptCaptureSource.manualPlaceholder,
                uploadStatus: ReceiptUploadStatus.local,
                createdAt: DateTime.now().toUtc(),
              ),
            ]
          : const <Receipt>[],
    );

    final updated = report.copyWith(
      // O devolvido continua devolvido, com o motivo à vista, até ser reenviado.
      status: report.status == ExpenseReportStatus.returned
          ? ExpenseReportStatus.returned
          : ExpenseReportStatus.syncPending,
      items: [...report.items, item],
      updatedAt: DateTime.now().toUtc(),
    );
    final action = _actionFactory.create(
      tenantId: report.tenantId,
      type: ExpenseSyncActionTypes.itemCreate,
      userId: receipts.isEmpty ? null : report.employeeId,
      payload: {
        'local_id': itemLocalId,
        'report_local_id': report.localId,
        if (report.serverId != null) 'report_id': report.serverId,
        'category_key': categoryId,
        'spent_at': spentAt.toIso8601String(),
        'amount': amount,
        'city': item.city,
        'vendor_name': item.vendorName,
        if (item.vehicleId != null) 'vehicle_id': item.vehicleId,
        if (item.fuelLiters != null) 'fuel_liters': item.fuelLiters,
        if (item.odometerKm != null) 'odometer_km': item.odometerKm,
        if (item.damageDescription != null)
          'damage_description': item.damageDescription,
        if (item.maintenanceDescription != null)
          'maintenance_description': item.maintenanceDescription,
        if (_trimmedOrNull(notes) case final String value) 'notes': value,
        'receipt_placeholder': attachReceiptPlaceholder,
      },
    );
    if (receipts.isNotEmpty) {
      try {
        final persisted = await _commitEvidence(
          updated,
          item,
          action,
          evidenceToPersist,
          isMaintenance
              ? _maintenanceDraftScope(report.localId)
              : damageDraftScope(report.localId),
        );
        return ExpenseMutationResult(report: persisted, action: action);
      } catch (_) {
        if (_localStore is DriftExpenseLocalStore) {
          await _discardEvidenceCopies(receipts);
        }
        rethrow;
      }
    }
    await _replace(updated);
    await _syncQueue.enqueue(action);
    return ExpenseMutationResult(report: updated, action: action);
  }

  Future<void> _discardEvidenceCopies(List<Receipt> receipts) async {
    for (final receipt in receipts) {
      try {
        await _blobStore!.delete(receipt.localReference!);
      } catch (_) {
        // O rascunho SQLite mantém os bytes mesmo se a limpeza do cofre falhar.
      }
    }
  }

  Future<ExpenseReport> _commitEvidence(
    ExpenseReport report,
    ExpenseItem item,
    SyncAction create,
    Map<DamageEvidenceSlot, EvidencePickerResult> expected,
    ExpenseDraftScope draftScope,
  ) async {
    final scope = damageDraftScope(report.localId);
    final actions = [
      create,
      for (final receipt in item.receipts)
        _actionFactory.create(
          tenantId: report.tenantId,
          type: ExpenseSyncActionTypes.receiptAttach,
          userId: scope.$2,
          payload: {
            'report_local_id': report.localId,
            'item_local_id': item.localId,
            'receipt_local_id': receipt.localId,
            'file_name': receipt.fileName,
            'mime_type': receipt.mimeType,
            'size_bytes': receipt.sizeBytes,
            'sha256': receipt.sha256Hash,
          },
        ),
    ];
    late ExpenseReport persisted;
    late List<ExpenseReport> savedReports;
    Future<void> write() async {
      final current = await _damageDrafts.loadDamageEvidence(draftScope);
      if (!expected.entries.every(
        (entry) =>
            current[entry.key]?.sha256 == entry.value.sha256 &&
            current[entry.key]?.fileName == entry.value.fileName,
      )) {
        throw StateError('damage_draft_changed');
      }
      final allReports = await _localStore.loadReports();
      final existing = allReports.firstWhere(
        (candidate) =>
            candidate.localId == scope.$3 &&
            candidate.tenantId == scope.$1 &&
            candidate.employeeId == scope.$2,
      );
      if (existing.items.any((entry) => entry.localId == item.localId)) {
        throw StateError('damage_draft_item_exists');
      }
      persisted = existing.copyWith(
        status: report.status,
        items: [...existing.items, item],
        updatedAt: report.updatedAt,
      );
      savedReports = [
        for (final candidate in allReports)
          if (identical(candidate, existing)) persisted else candidate,
      ];
      await _localStore.saveReports(savedReports);
      await _damageDrafts.clearDamageEvidence(draftScope);
    }

    final store = _localStore;
    final queue = _syncQueue;
    if (store is DriftExpenseLocalStore) {
      if (queue is! TransactionalSyncQueue ||
          !queue.canCommitWith(store.database)) {
        throw StateError('damage_draft_db_mismatch');
      }
      await queue.enqueueAllWithin(actions, write);
    } else {
      for (final action in actions) {
        await queue.enqueue(action);
      }
      await write();
    }
    _reports = savedReports
        .where((entry) => entry.tenantId == scope.$1)
        .toList();
    notifyListeners();
    return persisted;
  }

  /// Só o autor retira gasto, e só do relatório devolvido.
  bool canWithdrawFrom(ExpenseReport report) =>
      report.status == ExpenseReportStatus.returned &&
      report.employeeId == _session.user.userId;

  /// Tira o gasto do relatório devolvido, com motivo. A linha e os comprovantes ficam no aparelho;
  /// a retirada espera na fila até haver sinal e é o servidor quem desfaz o lançamento na Frota.
  Future<void> withdrawItem({
    required String reportId,
    required String itemId,
    required String reason,
  }) async {
    await load();
    final report = findReport(reportId);
    final item = report?.items
        .where((entry) => entry.localId == itemId)
        .firstOrNull;
    final why = reason.trim();
    if (report == null || item == null || !canWithdrawFrom(report)) {
      throw StateError('withdrawal_not_allowed');
    }
    if (why.isEmpty) throw StateError('withdrawal_reason_required');
    if (report.serverId == null || item.serverId == null) {
      throw StateError('withdrawal_item_not_sent');
    }
    if (item.isWithdrawn) return;

    // Marca antes de qualquer espera: o segundo toque já encontra o gasto retirado.
    final marked = settleWithdrawal(
      report.localId,
      item.localId,
      withdrawnAt: DateTime.now().toUtc(),
      reason: why,
    );
    try {
      await _syncQueue.enqueue(
        _actionFactory.create(
          tenantId: report.tenantId,
          type: ExpenseSyncActionTypes.itemWithdraw,
          payload: {
            'report_local_id': report.localId,
            'item_local_id': item.localId,
            'report_id': report.serverId,
            'item_id': item.serverId,
            'reason': why,
          },
        ),
      );
    } catch (_) {
      // Sem a retirada na fila, o servidor nunca saberia dela: o gasto volta ao relatório.
      await settleWithdrawal(report.localId, item.localId);
      rethrow;
    }
    await marked;
  }

  /// Marca o gasto como retirado; sem [withdrawnAt], devolve ao relatório o que o servidor recusou retirar.
  Future<void> settleWithdrawal(
    String reportLocalId,
    String itemLocalId, {
    DateTime? withdrawnAt,
    String? reason,
  }) async {
    final report = findReport(reportLocalId);
    if (report == null) return;
    await _replace(
      report.copyWith(
        items: [
          for (final item in report.items)
            if (item.localId != itemLocalId)
              item
            else if (withdrawnAt == null)
              item.copyWith(clearWithdrawal: true)
            else if (item.isWithdrawn)
              item
            else
              item.copyWith(withdrawnAt: withdrawnAt, withdrawalReason: reason),
        ],
        updatedAt: DateTime.now().toUtc(),
      ),
    );
  }

  Future<ExpenseMutationResult> submitReport(String reportId) async {
    await load();
    final report = findReport(reportId);
    if (report == null) {
      throw ArgumentError.value(reportId, 'reportId', 'Report not found');
    }

    // Também barra o segundo toque: o primeiro já deixou o relatório enviado.
    if (!report.status.isEditable) throw StateError('report_not_editable');
    if (report.items.isNotEmpty && report.activeItems.isEmpty) {
      throw StateError('report_empty');
    }

    final submitted = report.copyWith(
      status: ExpenseReportStatus.submitted,
      clearReviewReason: true,
      updatedAt: DateTime.now().toUtc(),
    );
    await _replace(submitted);

    final action = _actionFactory.create(
      tenantId: report.tenantId,
      type: ExpenseSyncActionTypes.reportSubmit,
      payload: {
        'report_local_id': report.localId,
        if (report.serverId != null) 'report_id': report.serverId,
        'policy_version': report.policyVersion,
        'submitted_at': DateTime.now().toUtc().toIso8601String(),
      },
    );
    await _syncQueue.enqueue(action);
    return ExpenseMutationResult(report: submitted, action: action);
  }

  /// B-RDV-COMPROVANTE (G.3 do plano): com `bytes`, o comprovante grava o blob local
  /// (`uploadStatus: pending`) e ENFILEIRA `expense_receipt.attach` para o replay
  /// multipart (`expense_receipt_sync.dart`). Sem `bytes` (placeholder antigo),
  /// continua local-only e devolve `null`.
  Future<SyncAction?> attachReceiptPlaceholder({
    required String reportLocalId,
    required String itemLocalId,
    String fileName = 'comprovante',
    String mimeType = 'image/jpeg',
    ReceiptCaptureSource captureSource = ReceiptCaptureSource.manualPlaceholder,
    Uint8List? bytes,
    String? sha256,
  }) async {
    await load();
    final report = findReport(reportLocalId);
    if (report == null) {
      throw ArgumentError.value(
        reportLocalId,
        'reportLocalId',
        'Report not found',
      );
    }

    ExpenseItem? target;
    for (final i in report.items) {
      if (i.localId == itemLocalId) {
        target = i;
        break;
      }
    }
    if (target == null) {
      throw ArgumentError.value(itemLocalId, 'itemLocalId', 'Item not found');
    }

    final blobStore = _blobStore;
    final hasUploadableFile =
        bytes != null &&
        bytes.isNotEmpty &&
        sha256 != null &&
        blobStore != null;
    final localReference = hasUploadableFile
        ? await blobStore.save(bytes, contentType: mimeType)
        : null;

    final receipt = Receipt(
      localId: 'receipt-local-${_receiptSequence++}',
      tenantId: report.tenantId,
      reportLocalId: reportLocalId,
      itemLocalId: itemLocalId,
      fileName: fileName,
      mimeType: mimeType,
      sizeBytes: bytes?.length ?? 0,
      localReference: localReference,
      sha256Hash: hasUploadableFile ? sha256 : null,
      captureSource: captureSource,
      uploadStatus: hasUploadableFile
          ? ReceiptUploadStatus.pending
          : ReceiptUploadStatus.local,
      createdAt: DateTime.now().toUtc(),
    );

    final updatedItem = target.copyWith(
      receipts: [...target.receipts, receipt],
    );
    final updated = report.copyWith(
      items: [
        for (final i in report.items)
          if (i.localId == itemLocalId) updatedItem else i,
      ],
      updatedAt: DateTime.now().toUtc(),
    );
    await _replace(updated);

    if (!hasUploadableFile) return null;

    final action = _actionFactory.create(
      tenantId: report.tenantId,
      type: ExpenseSyncActionTypes.receiptAttach,
      payload: {
        'report_local_id': reportLocalId,
        'item_local_id': itemLocalId,
        'receipt_local_id': receipt.localId,
        'file_name': fileName,
        'mime_type': mimeType,
        'size_bytes': bytes.length,
        'sha256': sha256,
      },
    );
    await _syncQueue.enqueue(action);
    return action;
  }

  /// B-RDV-COMPROVANTE — o `serverId` do ITEM gravado quando `item.create` processa no lote.
  Future<void> markItemSynced(
    String reportLocalId,
    String itemLocalId,
    String serverId,
  ) async {
    await load();
    final report = findReport(reportLocalId);
    if (report == null) return;
    ExpenseItem? target;
    for (final i in report.items) {
      if (i.localId == itemLocalId) {
        target = i;
        break;
      }
    }
    if (target == null || target.serverId == serverId) return;
    final updated = report.copyWith(
      items: [
        for (final i in report.items)
          if (i.localId == itemLocalId) i.copyWith(serverId: serverId) else i,
      ],
    );
    await _replace(updated);
  }

  String? serverIdForItem(String reportLocalId, String itemLocalId) {
    final report = findReport(reportLocalId);
    if (report == null) return null;
    for (final item in report.items) {
      if (item.localId == itemLocalId) return item.serverId;
    }
    return null;
  }

  Receipt? receiptByLocalId(
    String reportLocalId,
    String itemLocalId,
    String receiptLocalId,
  ) {
    for (final receipt in receiptsForItem(reportLocalId, itemLocalId)) {
      if (receipt.localId == receiptLocalId) return receipt;
    }
    return null;
  }

  List<Receipt> receiptsForItem(String reportLocalId, String itemLocalId) {
    final report = findReport(reportLocalId);
    if (report == null) return const <Receipt>[];
    for (final item in report.items) {
      if (item.localId == itemLocalId) return item.receipts;
    }
    return const <Receipt>[];
  }

  List<Receipt> receiptsForReport(String reportLocalId) {
    final report = findReport(reportLocalId);
    if (report == null) return const <Receipt>[];
    return [for (final item in report.items) ...item.receipts];
  }

  Future<void> markReceiptUploadPending(
    String reportLocalId,
    String receiptLocalId,
  ) async {
    await _updateReceiptStatus(
      reportLocalId,
      receiptLocalId,
      (r) => r.copyWith(
        uploadStatus: ReceiptUploadStatus.pending,
        updatedAt: DateTime.now().toUtc(),
      ),
    );
  }

  Future<void> markReceiptUploadFailed(
    String reportLocalId,
    String receiptLocalId,
  ) async {
    await _updateReceiptStatus(
      reportLocalId,
      receiptLocalId,
      (r) => r.copyWith(
        uploadStatus: ReceiptUploadStatus.failed,
        updatedAt: DateTime.now().toUtc(),
      ),
    );
  }

  /// B-RDV-COMPROVANTE — marcador genérico de status do envio (uploading,
  /// pending de novo no 503, conflict nas recusas), pela MESMA via dos irmãos.
  Future<void> markReceiptUploadStatus(
    String reportLocalId,
    String receiptLocalId,
    ReceiptUploadStatus status,
  ) async {
    await _updateReceiptStatus(
      reportLocalId,
      receiptLocalId,
      (r) =>
          r.copyWith(uploadStatus: status, updatedAt: DateTime.now().toUtc()),
    );
  }

  Future<void> markReceiptUploaded(
    String reportLocalId,
    String receiptLocalId, {
    required String serverId,
  }) async {
    await _updateReceiptStatus(
      reportLocalId,
      receiptLocalId,
      (r) => r.copyWith(
        serverId: serverId,
        uploadStatus: ReceiptUploadStatus.uploaded,
        updatedAt: DateTime.now().toUtc(),
      ),
    );
  }

  Future<void> markReceiptOcrReviewed(
    String reportLocalId,
    String receiptLocalId, {
    Map<String, Object?>? reviewedFields,
  }) async {
    await _updateReceiptStatus(
      reportLocalId,
      receiptLocalId,
      (r) => r.copyWith(
        ocrStatus: ReceiptOcrStatus.reviewed,
        userReviewedFields: reviewedFields ?? r.userReviewedFields,
        updatedAt: DateTime.now().toUtc(),
      ),
    );
  }

  Future<void> _updateReceiptStatus(
    String reportLocalId,
    String receiptLocalId,
    Receipt Function(Receipt) update,
  ) async {
    await load();
    final report = findReport(reportLocalId);
    if (report == null) return;

    final updatedItems = <ExpenseItem>[];
    var found = false;
    for (final item in report.items) {
      final updatedReceipts = <Receipt>[];
      var itemChanged = false;
      for (final receipt in item.receipts) {
        if (receipt.localId == receiptLocalId) {
          updatedReceipts.add(update(receipt));
          found = true;
          itemChanged = true;
        } else {
          updatedReceipts.add(receipt);
        }
      }
      updatedItems.add(
        itemChanged ? item.copyWith(receipts: updatedReceipts) : item,
      );
    }

    if (!found) {
      return;
    }

    await _replace(
      report.copyWith(items: updatedItems, updatedAt: DateTime.now().toUtc()),
    );
  }

  Future<void> _replace(ExpenseReport updated) async {
    _reports = [
      for (final report in _reports)
        if (report.localId == updated.localId) updated else report,
    ];
    notifyListeners();
    await _persistReports();
  }

  Future<void> _persistReports() async {
    final allReports = await _localStore.loadReports();
    final otherTenants = allReports
        .where((report) => report.tenantId != _session.activeTenant.tenantId)
        .toList(growable: false);
    await _localStore.saveReports([...otherTenants, ..._reports]);
  }

  void _refreshSequences() {
    for (final report in _reports) {
      final reportNumber = _suffixNumber(report.localId, 'PC-local-');
      if (reportNumber >= _reportSequence) {
        _reportSequence = reportNumber + 1;
      }

      for (final item in report.items) {
        final itemNumber = _suffixNumber(item.localId, 'item-local-');
        if (itemNumber >= _itemSequence) {
          _itemSequence = itemNumber + 1;
        }

        for (final receipt in item.receipts) {
          final receiptNumber = _suffixNumber(
            receipt.localId,
            'receipt-local-',
          );
          if (receiptNumber >= _receiptSequence) {
            _receiptSequence = receiptNumber + 1;
          }
        }
      }
    }
  }
}

final expenseLocalStoreProvider = Provider<ExpenseLocalStore>(
  (ref) => DriftExpenseLocalStore(ref.watch(appDatabaseProvider)),
);

final expenseRepositoryProvider = Provider<LocalExpenseRepository>((ref) {
  final session = ref
      .watch(bootstrapSessionProvider)
      .maybeWhen(data: (value) => value, orElse: () => devBootstrapSession);

  return LocalExpenseRepository(
    session: session,
    syncQueue: ref.watch(syncQueueRepositoryProvider),
    actionFactory: ref.watch(syncActionFactoryProvider),
    localStore: ref.watch(expenseLocalStoreProvider),
    blobStore: ref.watch(evidenceBlobStoreProvider),
  );
});

int _suffixNumber(String value, String prefix) {
  if (!value.startsWith(prefix)) {
    return 0;
  }
  return int.tryParse(value.substring(prefix.length)) ?? 0;
}

String? _trimmedOrNull(String? value) {
  final trimmed = value?.trim();
  return trimmed == null || trimmed.isEmpty ? null : trimmed;
}

List<ExpenseReport> _initialReports(BootstrapSession session) {
  final tenantId = session.activeTenant.tenantId;
  return [
    ExpenseReport(
      localId: 'PC-local-1',
      title: 'Prestação de Contas atendimento OS-1042',
      tenantId: tenantId,
      employeeId: session.user.userId,
      policyVersion: session.expensePolicy.version,
      status: ExpenseReportStatus.returned,
      advance: ExpenseAdvance(tenantId: tenantId, amount: 80),
      items: [
        ExpenseItem(
          localId: 'item-local-1',
          tenantId: tenantId,
          categoryId: 'fuel',
          amount: 184.90,
          date: DateTime.utc(2026, 6, 11),
          city: 'Sao Paulo',
          vendorName: 'Posto Demo',
        ),
      ],
    ),
    ExpenseReport(
      localId: 'PC-local-2',
      title: 'Prestação de Contas manutenção preventiva',
      tenantId: tenantId,
      employeeId: session.user.userId,
      policyVersion: session.expensePolicy.version,
      status: ExpenseReportStatus.approvedManager,
      advance: ExpenseAdvance(tenantId: tenantId, amount: 120),
      items: [
        ExpenseItem(
          localId: 'item-local-2',
          tenantId: tenantId,
          categoryId: 'meal',
          amount: 42,
          date: DateTime.utc(2026, 6, 10),
          city: 'Campinas',
          vendorName: 'Restaurante Demo',
        ),
      ],
    ),
  ];
}
