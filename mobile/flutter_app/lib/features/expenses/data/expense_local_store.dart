import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

import '../../../core/evidence/evidence_picker.dart';
import '../domain/expense_models.dart';

typedef ExpenseDraftScope = (String tenant, String user, String report);

enum DamageEvidenceSlot { photo, receipt }

abstract interface class ExpenseDamageDraftStore {
  Future<Map<DamageEvidenceSlot, EvidencePickerResult>> loadDamageEvidence(
    ExpenseDraftScope scope,
  );
  Future<void> saveDamageEvidence(
    ExpenseDraftScope scope,
    DamageEvidenceSlot slot,
    EvidencePickerResult evidence,
  );
  Future<void> clearDamageEvidence(ExpenseDraftScope scope);
}

abstract class ExpenseLocalStore {
  Future<List<ExpenseReport>> loadReports();
  Future<void> saveReports(List<ExpenseReport> reports);
}

class InMemoryExpenseLocalStore
    implements ExpenseLocalStore, ExpenseDamageDraftStore {
  InMemoryExpenseLocalStore([
    List<ExpenseReport> seed = const <ExpenseReport>[],
  ]) : _reports = List<ExpenseReport>.from(seed);

  List<ExpenseReport> _reports;
  final _damage =
      <ExpenseDraftScope, Map<DamageEvidenceSlot, EvidencePickerResult>>{};

  @override
  Future<Map<DamageEvidenceSlot, EvidencePickerResult>> loadDamageEvidence(
    ExpenseDraftScope scope,
  ) async => Map.unmodifiable(_damage[scope] ?? {});

  @override
  Future<void> saveDamageEvidence(
    ExpenseDraftScope scope,
    DamageEvidenceSlot slot,
    EvidencePickerResult evidence,
  ) async {
    (_damage[scope] ??= {})[slot] = evidence;
  }

  @override
  Future<void> clearDamageEvidence(ExpenseDraftScope scope) async {
    _damage.remove(scope);
  }

  @override
  Future<List<ExpenseReport>> loadReports() async {
    return List.unmodifiable(_reports);
  }

  @override
  Future<void> saveReports(List<ExpenseReport> reports) async {
    _reports = List<ExpenseReport>.from(reports);
  }
}

class JsonFileExpenseLocalStore implements ExpenseLocalStore {
  JsonFileExpenseLocalStore.appDocuments({
    this.fileName = 'expense_reports.json',
  }) : _file = null;

  JsonFileExpenseLocalStore.file(File file) : _file = file, fileName = null;

  final File? _file;
  final String? fileName;

  @override
  Future<List<ExpenseReport>> loadReports() async {
    final file = await _resolveFile();
    if (!await file.exists()) {
      return const <ExpenseReport>[];
    }

    final content = await file.readAsString();
    if (content.trim().isEmpty) {
      return const <ExpenseReport>[];
    }

    final decoded = jsonDecode(content) as List<dynamic>;
    return decoded
        .map(
          (item) => ExpenseReportCodec.fromJson(item as Map<String, dynamic>),
        )
        .toList(growable: false);
  }

  @override
  Future<void> saveReports(List<ExpenseReport> reports) async {
    final file = await _resolveFile();
    await file.parent.create(recursive: true);
    final encoded = reports
        .map(ExpenseReportCodec.toJson)
        .toList(growable: false);
    await file.writeAsString(jsonEncode(encoded), flush: true);
  }

  Future<File> _resolveFile() async {
    final fixed = _file;
    if (fixed != null) {
      return fixed;
    }

    final directory = await getApplicationDocumentsDirectory();
    return File('${directory.path}/${fileName ?? 'expense_reports.json'}');
  }
}

class ExpenseReportCodec {
  const ExpenseReportCodec._();

  static Map<String, Object?> toJson(ExpenseReport report) {
    return {
      'local_id': report.localId,
      'server_id': report.serverId,
      'title': report.title,
      'tenant_id': report.tenantId,
      'employee_id': report.employeeId,
      'policy_version': report.policyVersion,
      'status': report.status.name,
      'items': report.items.map(_itemToJson).toList(growable: false),
      'advance': report.advance == null
          ? null
          : {
              'tenant_id': report.advance!.tenantId,
              'amount': report.advance!.amount,
            },
      'created_at': report.createdAt?.toIso8601String(),
      'updated_at': report.updatedAt?.toIso8601String(),
      'review_reason': report.reviewReason,
      'status_checked_at': report.statusCheckedAt?.toIso8601String(),
    };
  }

  static ExpenseReport fromJson(Map<String, dynamic> json) {
    final advance = json['advance'] as Map<String, dynamic>?;
    return ExpenseReport(
      localId: json['local_id'] as String,
      serverId: json['server_id'] as String?,
      title: json['title'] as String? ?? 'Prestação de Contas',
      tenantId: json['tenant_id'] as String,
      employeeId: json['employee_id'] as String,
      policyVersion: json['policy_version'] as String,
      status: ExpenseReportStatus.values.byName(json['status'] as String),
      items: ((json['items'] as List<dynamic>?) ?? const <dynamic>[])
          .map((item) => _itemFromJson(item as Map<String, dynamic>))
          .toList(growable: false),
      advance: advance == null
          ? null
          : ExpenseAdvance(
              tenantId: advance['tenant_id'] as String,
              amount: (advance['amount'] as num).toDouble(),
            ),
      createdAt: json['created_at'] == null
          ? null
          : DateTime.parse(json['created_at'] as String),
      updatedAt: json['updated_at'] == null
          ? null
          : DateTime.parse(json['updated_at'] as String),
      reviewReason: json['review_reason'] as String?,
      statusCheckedAt: json['status_checked_at'] == null
          ? null
          : DateTime.parse(json['status_checked_at'] as String),
    );
  }

  static Map<String, Object?> _itemToJson(ExpenseItem item) {
    return {
      'local_id': item.localId,
      // B-RDV-COMPROVANTE (conserto c1, §2(d)3): o id do item no servidor persiste no codec.
      'server_id': item.serverId,
      'tenant_id': item.tenantId,
      'category_id': item.categoryId,
      'amount': item.amount,
      'date': item.date.toIso8601String(),
      'city': item.city,
      'vendor_name': item.vendorName,
      'vehicle_id': item.vehicleId,
      'fuel_liters': item.fuelLiters,
      'odometer_km': item.odometerKm,
      'damage_description': item.damageDescription,
      'maintenance_description': item.maintenanceDescription,
      'receipts': item.receipts.map(_receiptToJson).toList(growable: false),
      'withdrawn_at': item.withdrawnAt?.toIso8601String(),
      'withdrawal_reason': item.withdrawalReason,
    };
  }

  static ExpenseItem _itemFromJson(Map<String, dynamic> json) {
    return ExpenseItem(
      localId: json['local_id'] as String,
      // JSON de antes do conserto não tem a chave: `null`, sem erro.
      serverId: json['server_id'] as String?,
      tenantId: json['tenant_id'] as String,
      categoryId: json['category_id'] as String,
      amount: (json['amount'] as num).toDouble(),
      date: DateTime.parse(json['date'] as String),
      city: json['city'] as String?,
      vendorName: json['vendor_name'] as String?,
      vehicleId: json['vehicle_id'] as String?,
      fuelLiters: json['fuel_liters'] as String?,
      odometerKm: json['odometer_km'] as String?,
      damageDescription: json['damage_description'] as String?,
      maintenanceDescription: json['maintenance_description'] as String?,
      receipts: ((json['receipts'] as List<dynamic>?) ?? const <dynamic>[])
          .map((receipt) => _receiptFromJson(receipt as Map<String, dynamic>))
          .toList(growable: false),
      withdrawnAt: json['withdrawn_at'] == null
          ? null
          : DateTime.parse(json['withdrawn_at'] as String),
      withdrawalReason: json['withdrawal_reason'] as String?,
    );
  }

  static Map<String, Object?> _receiptToJson(Receipt receipt) {
    return {
      'local_id': receipt.localId,
      'server_id': receipt.serverId,
      'tenant_id': receipt.tenantId,
      'report_local_id': receipt.reportLocalId,
      'item_local_id': receipt.itemLocalId,
      'file_name': receipt.fileName,
      'mime_type': receipt.mimeType,
      'size_bytes': receipt.sizeBytes,
      'local_reference': receipt.localReference,
      'sha256_hash': receipt.sha256Hash,
      'capture_source': receipt.captureSource.name,
      'upload_status': receipt.uploadStatus.name,
      'ocr_status': receipt.ocrStatus.name,
      'ocr_extracted_fields': receipt.ocrExtractedFields,
      'user_reviewed_fields': receipt.userReviewedFields,
      'created_at': receipt.createdAt.toIso8601String(),
      'updated_at': receipt.updatedAt?.toIso8601String(),
    };
  }

  static Receipt _receiptFromJson(Map<String, dynamic> json) {
    // backward compat: sha256 was the previous field name
    final sha256Hash = (json['sha256_hash'] ?? json['sha256']) as String?;

    final captureSourceStr = json['capture_source'] as String?;
    final captureSource = captureSourceStr != null
        ? ReceiptCaptureSource.values.byName(captureSourceStr)
        : ReceiptCaptureSource.manualPlaceholder;

    final uploadStatusStr = json['upload_status'] as String;
    // backward compat: pendingUpload was renamed to pending
    final uploadStatus = uploadStatusStr == 'pendingUpload'
        ? ReceiptUploadStatus.pending
        : ReceiptUploadStatus.values.byName(uploadStatusStr);

    final ocrStatusStr = json['ocr_status'] as String?;
    final ocrStatus = ocrStatusStr != null
        ? ReceiptOcrStatus.values.byName(ocrStatusStr)
        : ReceiptOcrStatus.notStarted;

    final createdAtStr = json['created_at'] as String?;
    final createdAt = createdAtStr != null
        ? DateTime.parse(createdAtStr)
        : DateTime.utc(2026, 1, 1);

    return Receipt(
      localId: json['local_id'] as String,
      serverId: json['server_id'] as String?,
      tenantId: json['tenant_id'] as String,
      reportLocalId: json['report_local_id'] as String?,
      itemLocalId: json['item_local_id'] as String?,
      fileName: json['file_name'] as String? ?? 'comprovante',
      mimeType: json['mime_type'] as String? ?? 'image/jpeg',
      sizeBytes: (json['size_bytes'] as num?)?.toInt() ?? 0,
      localReference: json['local_reference'] as String?,
      sha256Hash: sha256Hash,
      captureSource: captureSource,
      uploadStatus: uploadStatus,
      ocrStatus: ocrStatus,
      ocrExtractedFields: json['ocr_extracted_fields'] == null
          ? null
          : Map<String, Object?>.from(json['ocr_extracted_fields'] as Map),
      userReviewedFields: json['user_reviewed_fields'] == null
          ? null
          : Map<String, Object?>.from(json['user_reviewed_fields'] as Map),
      createdAt: createdAt,
      updatedAt: json['updated_at'] == null
          ? null
          : DateTime.parse(json['updated_at'] as String),
    );
  }
}
