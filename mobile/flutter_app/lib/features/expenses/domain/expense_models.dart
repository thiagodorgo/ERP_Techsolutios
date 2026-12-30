import 'package:equatable/equatable.dart';

enum ExpenseReportStatus {
  draft,
  syncPending,
  readyToSubmit,
  submitted,
  underReview,
  returned,
  approvedManager,
  approvedFinance,
  rejected,
  scheduledForPayment,
  paid,
  cancelled,
}

enum ReceiptUploadStatus {
  local,
  pending,
  uploading,
  uploaded,
  failed,
  conflict,
}

enum ReceiptCaptureSource { camera, gallery, file, manualPlaceholder }

enum ReceiptOcrStatus { notStarted, pending, reviewed, failed, unavailable }

enum PolicyViolationSeverity { warning, blocking }

class Receipt extends Equatable {
  const Receipt({
    required this.localId,
    required this.tenantId,
    required this.captureSource,
    required this.uploadStatus,
    required this.createdAt,
    this.serverId,
    this.reportLocalId,
    this.itemLocalId,
    this.fileName = 'comprovante',
    this.mimeType = 'image/jpeg',
    this.sizeBytes = 0,
    this.localReference,
    this.sha256Hash,
    this.ocrStatus = ReceiptOcrStatus.notStarted,
    this.ocrExtractedFields,
    this.userReviewedFields,
    this.updatedAt,
  });

  final String localId;
  final String? serverId;
  final String tenantId;
  final String? reportLocalId;
  final String? itemLocalId;
  final String fileName;
  final String mimeType;
  final int sizeBytes;
  final String? localReference;
  final String? sha256Hash;
  final ReceiptCaptureSource captureSource;
  final ReceiptUploadStatus uploadStatus;
  final ReceiptOcrStatus ocrStatus;
  final Map<String, Object?>? ocrExtractedFields;
  final Map<String, Object?>? userReviewedFields;
  final DateTime createdAt;
  final DateTime? updatedAt;

  Receipt copyWith({
    String? localId,
    String? serverId,
    String? tenantId,
    String? reportLocalId,
    String? itemLocalId,
    String? fileName,
    String? mimeType,
    int? sizeBytes,
    String? localReference,
    String? sha256Hash,
    ReceiptCaptureSource? captureSource,
    ReceiptUploadStatus? uploadStatus,
    ReceiptOcrStatus? ocrStatus,
    Map<String, Object?>? ocrExtractedFields,
    Map<String, Object?>? userReviewedFields,
    DateTime? createdAt,
    DateTime? updatedAt,
  }) {
    return Receipt(
      localId: localId ?? this.localId,
      serverId: serverId ?? this.serverId,
      tenantId: tenantId ?? this.tenantId,
      reportLocalId: reportLocalId ?? this.reportLocalId,
      itemLocalId: itemLocalId ?? this.itemLocalId,
      fileName: fileName ?? this.fileName,
      mimeType: mimeType ?? this.mimeType,
      sizeBytes: sizeBytes ?? this.sizeBytes,
      localReference: localReference ?? this.localReference,
      sha256Hash: sha256Hash ?? this.sha256Hash,
      captureSource: captureSource ?? this.captureSource,
      uploadStatus: uploadStatus ?? this.uploadStatus,
      ocrStatus: ocrStatus ?? this.ocrStatus,
      ocrExtractedFields: ocrExtractedFields ?? this.ocrExtractedFields,
      userReviewedFields: userReviewedFields ?? this.userReviewedFields,
      createdAt: createdAt ?? this.createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
    );
  }

  @override
  List<Object?> get props => [
    localId,
    serverId,
    tenantId,
    reportLocalId,
    itemLocalId,
    fileName,
    mimeType,
    sizeBytes,
    localReference,
    sha256Hash,
    captureSource,
    uploadStatus,
    ocrStatus,
    ocrExtractedFields,
    userReviewedFields,
    createdAt,
    updatedAt,
  ];
}

class ExpenseItem extends Equatable {
  const ExpenseItem({
    required this.localId,
    required this.tenantId,
    required this.categoryId,
    required this.amount,
    required this.date,
    this.serverId,
    this.city,
    this.vendorName,
    this.vehicleId,
    this.fuelLiters,
    this.odometerKm,
    this.damageDescription,
    this.maintenanceDescription,
    this.receipts = const <Receipt>[],
    this.withdrawnAt,
    this.withdrawalReason,
  });

  final String localId;
  final String tenantId;
  final String categoryId;
  final double amount;
  final DateTime date;

  /// B-RDV-COMPROVANTE — id do item no servidor (gravado quando `item.create`
  /// processa no lote); o upload multipart do comprovante o exige na URL.
  final String? serverId;
  final String? city;
  final String? vendorName;
  final String? vehicleId;
  final String? fuelLiters;
  final String? odometerKm;
  final String? damageDescription;
  final String? maintenanceDescription;
  final List<Receipt> receipts;

  /// Retirado do relatório devolvido: a linha e os comprovantes ficam, fora do total.
  final DateTime? withdrawnAt;
  final String? withdrawalReason;

  bool get isWithdrawn => withdrawnAt != null;

  ExpenseItem copyWith({
    String? localId,
    String? tenantId,
    String? categoryId,
    double? amount,
    DateTime? date,
    String? serverId,
    String? city,
    String? vendorName,
    String? vehicleId,
    String? fuelLiters,
    String? odometerKm,
    String? damageDescription,
    String? maintenanceDescription,
    List<Receipt>? receipts,
    DateTime? withdrawnAt,
    String? withdrawalReason,
    bool clearWithdrawal = false,
  }) {
    return ExpenseItem(
      localId: localId ?? this.localId,
      tenantId: tenantId ?? this.tenantId,
      categoryId: categoryId ?? this.categoryId,
      amount: amount ?? this.amount,
      date: date ?? this.date,
      serverId: serverId ?? this.serverId,
      city: city ?? this.city,
      vendorName: vendorName ?? this.vendorName,
      vehicleId: vehicleId ?? this.vehicleId,
      fuelLiters: fuelLiters ?? this.fuelLiters,
      odometerKm: odometerKm ?? this.odometerKm,
      damageDescription: damageDescription ?? this.damageDescription,
      maintenanceDescription:
          maintenanceDescription ?? this.maintenanceDescription,
      receipts: receipts ?? this.receipts,
      withdrawnAt: clearWithdrawal ? null : withdrawnAt ?? this.withdrawnAt,
      withdrawalReason: clearWithdrawal
          ? null
          : withdrawalReason ?? this.withdrawalReason,
    );
  }

  @override
  List<Object?> get props => [
    localId,
    tenantId,
    categoryId,
    amount,
    date,
    city,
    vendorName,
    vehicleId,
    fuelLiters,
    odometerKm,
    damageDescription,
    maintenanceDescription,
    receipts,
    serverId,
    withdrawnAt,
    withdrawalReason,
  ];
}

class ExpenseAdvance extends Equatable {
  const ExpenseAdvance({required this.tenantId, required this.amount});

  final String tenantId;
  final double amount;

  @override
  List<Object?> get props => [tenantId, amount];
}

class ExpenseReport extends Equatable {
  const ExpenseReport({
    required this.localId,
    required this.tenantId,
    required this.employeeId,
    required this.policyVersion,
    required this.status,
    this.title = 'Prestação de Contas',
    this.serverId,
    this.items = const <ExpenseItem>[],
    this.advance,
    this.createdAt,
    this.updatedAt,
    this.reviewReason,
    this.statusCheckedAt,
  });

  final String localId;
  final String? serverId;
  final String title;
  final String tenantId;
  final String employeeId;
  final String policyVersion;
  final ExpenseReportStatus status;
  final List<ExpenseItem> items;
  final ExpenseAdvance? advance;
  final DateTime? createdAt;
  final DateTime? updatedAt;

  /// Por que o relatório foi devolvido ou recusado, nas palavras de quem avaliou.
  final String? reviewReason;

  /// Quando a situação foi lida no servidor pela última vez.
  final DateTime? statusCheckedAt;

  bool belongsToTenant(String activeTenantId) => tenantId == activeTenantId;

  /// Os gastos que contam no total, na política e no envio.
  List<ExpenseItem> get activeItems => [
    for (final item in items)
      if (!item.isWithdrawn) item,
  ];

  ExpenseReport copyWith({
    String? localId,
    String? serverId,
    String? title,
    String? tenantId,
    String? employeeId,
    String? policyVersion,
    ExpenseReportStatus? status,
    List<ExpenseItem>? items,
    ExpenseAdvance? advance,
    DateTime? createdAt,
    DateTime? updatedAt,
    String? reviewReason,
    bool clearReviewReason = false,
    DateTime? statusCheckedAt,
  }) {
    return ExpenseReport(
      localId: localId ?? this.localId,
      serverId: serverId ?? this.serverId,
      title: title ?? this.title,
      tenantId: tenantId ?? this.tenantId,
      employeeId: employeeId ?? this.employeeId,
      policyVersion: policyVersion ?? this.policyVersion,
      status: status ?? this.status,
      items: items ?? this.items,
      advance: advance ?? this.advance,
      createdAt: createdAt ?? this.createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
      reviewReason: clearReviewReason
          ? null
          : (reviewReason ?? this.reviewReason),
      statusCheckedAt: statusCheckedAt ?? this.statusCheckedAt,
    );
  }

  /// A situação lida no servidor. O motivo só vale para o devolvido e o recusado.
  ExpenseReport withSituation(
    ExpenseReportStatus status, {
    required DateTime checkedAt,
    String? reason,
  }) {
    final explained =
        status == ExpenseReportStatus.returned ||
        status == ExpenseReportStatus.rejected;
    return copyWith(
      status: status,
      reviewReason: reason,
      clearReviewReason: !explained || reason == null,
      statusCheckedAt: checkedAt,
    );
  }

  @override
  List<Object?> get props => [
    localId,
    serverId,
    title,
    tenantId,
    employeeId,
    policyVersion,
    status,
    items,
    advance,
    createdAt,
    updatedAt,
    reviewReason,
    statusCheckedAt,
  ];
}

class ExpensePolicy extends Equatable {
  const ExpensePolicy({
    required this.tenantId,
    required this.version,
    required this.categoryLimits,
    required this.receiptRequiredCategories,
  });

  final String tenantId;
  final String version;
  final Map<String, double> categoryLimits;
  final Set<String> receiptRequiredCategories;

  @override
  List<Object?> get props => [
    tenantId,
    version,
    categoryLimits,
    receiptRequiredCategories,
  ];
}

class PolicyViolation extends Equatable {
  const PolicyViolation({
    required this.code,
    required this.message,
    required this.severity,
    required this.itemLocalId,
  });

  final String code;
  final String message;
  final PolicyViolationSeverity severity;
  final String itemLocalId;

  @override
  List<Object?> get props => [code, message, severity, itemLocalId];
}

/// O nome do tipo de gasto na tela, igual ao do servidor.
String expenseCategoryLabel(String id) => switch (id) {
  'fuel' => 'Combustível',
  'meal' => 'Alimentação',
  'hotel' => 'Hotel',
  'toll' => 'Pedágio',
  'parking' => 'Estacionamento',
  'transport' => 'Transporte',
  'materials' => 'Materiais emergenciais',
  'damage' => 'Dano',
  'maintenance' => 'Manutenção',
  _ => 'Outros',
};

extension ExpenseReportStatusLabels on ExpenseReportStatus {
  /// Só estas situações aceitam item, comprovante e envio, aqui e no servidor.
  bool get isEditable => switch (this) {
    ExpenseReportStatus.draft ||
    ExpenseReportStatus.syncPending ||
    ExpenseReportStatus.readyToSubmit ||
    ExpenseReportStatus.returned => true,
    _ => false,
  };

  String get label {
    return switch (this) {
      ExpenseReportStatus.draft => 'Rascunho',
      ExpenseReportStatus.syncPending => 'Sync pendente',
      ExpenseReportStatus.readyToSubmit => 'Pronto',
      ExpenseReportStatus.submitted => 'Enviado',
      ExpenseReportStatus.underReview => 'Em análise',
      ExpenseReportStatus.returned => 'Devolvido',
      ExpenseReportStatus.approvedManager => 'Aprovado pelo gestor',
      ExpenseReportStatus.approvedFinance => 'Aprovado pelo financeiro',
      ExpenseReportStatus.rejected => 'Recusado',
      ExpenseReportStatus.scheduledForPayment => 'Pagamento agendado',
      ExpenseReportStatus.paid => 'Pago',
      ExpenseReportStatus.cancelled => 'Cancelado',
    };
  }

  String get statusTone {
    return switch (this) {
      ExpenseReportStatus.draft => 'info',
      ExpenseReportStatus.syncPending => 'warning',
      ExpenseReportStatus.readyToSubmit => 'info',
      ExpenseReportStatus.submitted => 'info',
      ExpenseReportStatus.underReview => 'warning',
      ExpenseReportStatus.returned => 'warning',
      ExpenseReportStatus.approvedManager => 'success',
      ExpenseReportStatus.approvedFinance => 'success',
      ExpenseReportStatus.rejected => 'danger',
      ExpenseReportStatus.scheduledForPayment => 'info',
      ExpenseReportStatus.paid => 'success',
      ExpenseReportStatus.cancelled => 'danger',
    };
  }
}
