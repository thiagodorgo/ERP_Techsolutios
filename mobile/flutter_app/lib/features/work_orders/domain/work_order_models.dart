import 'package:equatable/equatable.dart';

import '../../../core/sync/sync_models.dart';

enum WorkOrderServiceType { tow, provider }

extension WorkOrderServiceTypeX on WorkOrderServiceType {
  String get label => switch (this) {
    WorkOrderServiceType.tow => 'Guincho',
    WorkOrderServiceType.provider => 'Prestador',
  };
}

/// B-SAN3-15b (P7) — o tipo de atendimento que o SERVIDOR manda na lista de OS (`serviceKind`): `tow` → guincho,
/// `provider` → prestador; `unknown`, ausente ou qualquer outro valor → nulo (fail-closed: sem porta especializada).
WorkOrderServiceType? workOrderServiceTypeFromApi(Object? value) =>
    switch (value) {
      'tow' => WorkOrderServiceType.tow,
      'provider' => WorkOrderServiceType.provider,
      _ => null,
    };

/// B-SAN3-26 (item 53) — como a chegada ao local ("No local") desta OS é conferida. Quem decide é o SERVIDOR, que manda
/// o modo na lista de OS (`checkinMode`); o app grava e usa, sem regra de tipo própria.
///   plate            — pede os 2 últimos caracteres da placa e compara com `checkinPlateTail`;
///   exempt           — serviço sem placa (residencial): confirma a chegada sem dígitos;
///   referenceMissing — a OS não tem placa: o guincheiro pede à base para cadastrar a placa ou registrar a chegada;
///   unknown          — o servidor ainda não disse (OS em cache de versão antiga): pede os dígitos sem comparar aqui.
enum CheckinMode { plate, exempt, referenceMissing, unknown }

CheckinMode checkinModeFromApi(Object? value) => switch (value) {
  'plate' => CheckinMode.plate,
  'exempt' => CheckinMode.exempt,
  'reference_missing' => CheckinMode.referenceMissing,
  _ => CheckinMode.unknown,
};

String checkinModeToApi(CheckinMode mode) => switch (mode) {
  CheckinMode.plate => 'plate',
  CheckinMode.exempt => 'exempt',
  CheckinMode.referenceMissing => 'reference_missing',
  CheckinMode.unknown => 'unknown',
};

enum WorkOrderStatus {
  scheduled,
  dispatched,
  enRoute,
  arrived,
  inService,
  paused,
  pendingApproval,
  completed,
  approved,
  rejected,
  exception,
  cancelled,
}

enum WorkOrderPriority { low, normal, high, critical }

extension WorkOrderStatusX on WorkOrderStatus {
  String get label => switch (this) {
    WorkOrderStatus.scheduled => 'Agendada',
    WorkOrderStatus.dispatched => 'Despachada',
    WorkOrderStatus.enRoute => 'A caminho',
    WorkOrderStatus.arrived => 'No local',
    WorkOrderStatus.inService => 'Em atendimento',
    WorkOrderStatus.paused => 'Pausada',
    WorkOrderStatus.pendingApproval => 'Ag. aprovação',
    WorkOrderStatus.completed => 'Concluída',
    WorkOrderStatus.approved => 'Aprovada',
    WorkOrderStatus.rejected => 'Rejeitada',
    WorkOrderStatus.exception => 'Exceção',
    WorkOrderStatus.cancelled => 'Cancelada',
  };

  String get statusTone => switch (this) {
    WorkOrderStatus.scheduled => 'info',
    WorkOrderStatus.dispatched => 'info',
    WorkOrderStatus.enRoute => 'purple',
    WorkOrderStatus.arrived => 'local',
    WorkOrderStatus.inService => 'local',
    WorkOrderStatus.paused => 'warning',
    WorkOrderStatus.pendingApproval => 'warning',
    WorkOrderStatus.completed => 'success',
    WorkOrderStatus.approved => 'success',
    WorkOrderStatus.rejected => 'danger',
    WorkOrderStatus.exception => 'danger',
    WorkOrderStatus.cancelled => 'danger',
  };

  bool get isFinal =>
      this == WorkOrderStatus.completed ||
      this == WorkOrderStatus.approved ||
      this == WorkOrderStatus.cancelled;

  // P-Ω3F6-STATUS-BYPASS — 'cancelled' NÃO é mais transição iniciável pelo campo: o cancelamento exige uma
  // DECISÃO FINANCEIRA e só acontece pelo POST /work-orders/:id/cancel no console (o backend recusa 422
  // 'cancel_via_status_forbidden' no /status legado que a fila offline usava). O técnico de campo não arbitra
  // cobrança; o botão "Cancelar" some do app junto com o fechamento do bypass.
  Set<WorkOrderStatus> get allowedTransitions => switch (this) {
    WorkOrderStatus.scheduled => {WorkOrderStatus.dispatched},
    WorkOrderStatus.dispatched => {WorkOrderStatus.enRoute},
    WorkOrderStatus.enRoute => {WorkOrderStatus.arrived},
    WorkOrderStatus.arrived => {WorkOrderStatus.inService},
    WorkOrderStatus.inService => {
      WorkOrderStatus.paused,
      WorkOrderStatus.completed,
      WorkOrderStatus.pendingApproval,
      WorkOrderStatus.exception,
    },
    WorkOrderStatus.paused => {WorkOrderStatus.inService},
    WorkOrderStatus.pendingApproval => {
      WorkOrderStatus.approved,
      WorkOrderStatus.rejected,
    },
    WorkOrderStatus.rejected => {WorkOrderStatus.inService},
    WorkOrderStatus.exception => {WorkOrderStatus.inService},
    WorkOrderStatus.completed ||
    WorkOrderStatus.approved ||
    WorkOrderStatus.cancelled => {},
  };

  bool canTransitionTo(WorkOrderStatus next) =>
      allowedTransitions.contains(next);
}

extension WorkOrderPriorityX on WorkOrderPriority {
  String get label => switch (this) {
    WorkOrderPriority.low => 'Baixa',
    WorkOrderPriority.normal => 'Normal',
    WorkOrderPriority.high => 'Alta',
    WorkOrderPriority.critical => 'Crítica',
  };

  String get statusTone => switch (this) {
    WorkOrderPriority.low => 'info',
    WorkOrderPriority.normal => 'info',
    WorkOrderPriority.high => 'warning',
    WorkOrderPriority.critical => 'danger',
  };
}

class WorkOrder extends Equatable {
  const WorkOrder({
    required this.localId,
    required this.tenantId,
    required this.code,
    required this.title,
    required this.customerName,
    required this.serviceAddress,
    required this.status,
    required this.priority,
    required this.syncStatus,
    required this.createdAt,
    this.customerDocument,
    this.customerPhone,
    this.serverId,
    this.latitude,
    this.longitude,
    this.assignedUserId,
    this.scheduledAt,
    this.startedAt,
    this.arrivedAt,
    this.completedAt,
    this.checklistId,
    this.updatedAt,
    this.serviceType,
    this.vehicleId,
    this.vehiclePlate,
    this.teamId,
    this.teamName,
    this.checkinMode = CheckinMode.unknown,
    this.checkinPlateTail,
    this.destinationAddress,
    this.destinationLatitude,
    this.destinationLongitude,
    this.attendedVehiclePlateMasked,
    this.attendedVehicleModel,
    this.attendedVehicleColor,
    this.slaDueAt,
  });

  final String localId;
  final String? serverId;
  final String tenantId;
  final String code;
  final String title;
  final String customerName;
  final String? customerDocument;
  final String? customerPhone;
  final String serviceAddress;
  final double? latitude;
  final double? longitude;
  final WorkOrderStatus status;
  final WorkOrderPriority priority;
  final String? assignedUserId;
  final DateTime? scheduledAt;
  final DateTime? startedAt;
  final DateTime? arrivedAt;
  final DateTime? completedAt;
  final String? checklistId;
  final SyncStatus syncStatus;
  final DateTime createdAt;
  final DateTime? updatedAt;
  final WorkOrderServiceType? serviceType;

  // D1 (viatura/equipe): vínculo opcional de viatura e equipe à OS. Snapshot
  // local para exibição offline; o sync envia apenas os IDs (vehicle_id/team_id).
  final String? vehicleId;
  final String? vehiclePlate;
  final String? teamId;
  final String? teamName;

  // B-SAN3-26 — o modo do check-in e só os 2 caracteres finais da placa do veículo atendido (o servidor nunca manda a
  // placa inteira na lista). `vehiclePlate`, acima, é a VIATURA, não o veículo atendido.
  final CheckinMode checkinMode;
  final String? checkinPlateTail;

  // B-GUI-D1 — o destino (entrega), o veículo atendido e o prazo, como o servidor manda na lista de OS. A coordenada da
  // COLETA fica em `latitude`/`longitude`, acima. `attendedVehiclePlateMasked` é a placa SEM os 2 finais (`ABC1D**`):
  // o fim só existe em `checkinPlateTail`. Tela nenhuma lê estes dois direto: use [attendedVehiclePlateForDisplay].
  final String? destinationAddress;
  final double? destinationLatitude;
  final double? destinationLongitude;
  final String? attendedVehiclePlateMasked;
  final String? attendedVehicleModel;
  final String? attendedVehicleColor;
  final DateTime? slaDueAt;

  /// A chegada ao local está comprovada? Em conflito (o servidor pode ter recusado a chegada) não está, até resolver.
  /// Lista fechada, sem caso padrão: situação nova não compila até alguém decidir.
  bool get _arrivalValidated =>
      syncStatus != SyncStatus.conflict &&
      switch (status) {
        WorkOrderStatus.scheduled ||
        WorkOrderStatus.dispatched ||
        WorkOrderStatus.enRoute => false,
        // Só se chega a estas passando por "No local", no app e no servidor (a lista do servidor não traz `arrivedAt`).
        WorkOrderStatus.arrived ||
        WorkOrderStatus.inService ||
        WorkOrderStatus.paused ||
        WorkOrderStatus.completed => true,
        // Estas não provam a chegada por si: só com a hora dela.
        WorkOrderStatus.pendingApproval ||
        WorkOrderStatus.approved ||
        WorkOrderStatus.rejected ||
        WorkOrderStatus.exception ||
        WorkOrderStatus.cancelled => arrivedAt != null,
      };

  /// Decisão do dono (30/12) — o ÚNICO ponto que decide como a placa do veículo atendido aparece. Os asteriscos servem
  /// só para provar que o guincheiro chegou e vê o veículo: antes da chegada, mascarada; depois de validada, inteira.
  /// Sem o final guardado (modo `unknown`), segue mascarada: o app não inventa placa.
  String? get attendedVehiclePlateForDisplay {
    final masked = attendedVehiclePlateMasked;
    final tail = checkinPlateTail?.trim().toUpperCase();
    if (masked == null || tail == null || !_arrivalValidated) return masked;
    if (!RegExp(r'^[^*]+\*\*$').hasMatch(masked) ||
        !RegExp(r'^[A-Z0-9]{2}$').hasMatch(tail)) {
      return masked;
    }
    return '${masked.substring(0, masked.length - 2)}$tail';
  }

  WorkOrder copyWith({
    String? localId,
    String? serverId,
    String? tenantId,
    String? code,
    String? title,
    String? customerName,
    String? customerDocument,
    String? customerPhone,
    String? serviceAddress,
    double? latitude,
    double? longitude,
    WorkOrderStatus? status,
    WorkOrderPriority? priority,
    String? assignedUserId,
    DateTime? scheduledAt,
    DateTime? startedAt,
    DateTime? arrivedAt,
    DateTime? completedAt,
    String? checklistId,
    SyncStatus? syncStatus,
    DateTime? createdAt,
    DateTime? updatedAt,
    WorkOrderServiceType? serviceType,
    String? vehicleId,
    String? vehiclePlate,
    String? teamId,
    String? teamName,
    CheckinMode? checkinMode,
    String? checkinPlateTail,
    String? destinationAddress,
    double? destinationLatitude,
    double? destinationLongitude,
    String? attendedVehiclePlateMasked,
    String? attendedVehicleModel,
    String? attendedVehicleColor,
    DateTime? slaDueAt,
    bool clearServerId = false,
    bool clearAssignedUserId = false,
    bool clearServiceType = false,
    bool clearVehicle = false,
    bool clearTeam = false,
    bool clearArrivedAt = false,
    bool clearStartedAt = false,
  }) {
    return WorkOrder(
      localId: localId ?? this.localId,
      serverId: clearServerId ? null : (serverId ?? this.serverId),
      tenantId: tenantId ?? this.tenantId,
      code: code ?? this.code,
      title: title ?? this.title,
      customerName: customerName ?? this.customerName,
      customerDocument: customerDocument ?? this.customerDocument,
      customerPhone: customerPhone ?? this.customerPhone,
      serviceAddress: serviceAddress ?? this.serviceAddress,
      latitude: latitude ?? this.latitude,
      longitude: longitude ?? this.longitude,
      status: status ?? this.status,
      priority: priority ?? this.priority,
      assignedUserId: clearAssignedUserId
          ? null
          : (assignedUserId ?? this.assignedUserId),
      scheduledAt: scheduledAt ?? this.scheduledAt,
      startedAt: clearStartedAt ? null : (startedAt ?? this.startedAt),
      arrivedAt: clearArrivedAt ? null : (arrivedAt ?? this.arrivedAt),
      completedAt: completedAt ?? this.completedAt,
      checklistId: checklistId ?? this.checklistId,
      syncStatus: syncStatus ?? this.syncStatus,
      createdAt: createdAt ?? this.createdAt,
      updatedAt: updatedAt ?? this.updatedAt,
      serviceType: clearServiceType ? null : (serviceType ?? this.serviceType),
      vehicleId: clearVehicle ? null : (vehicleId ?? this.vehicleId),
      vehiclePlate: clearVehicle ? null : (vehiclePlate ?? this.vehiclePlate),
      teamId: clearTeam ? null : (teamId ?? this.teamId),
      teamName: clearTeam ? null : (teamName ?? this.teamName),
      checkinMode: checkinMode ?? this.checkinMode,
      checkinPlateTail: checkinPlateTail ?? this.checkinPlateTail,
      // B-GUI-D1 — uma linha por campo (a forma exigida pela emenda 1.1, §2; âncoras de mutação).
      // dart format off
      destinationAddress: destinationAddress ?? this.destinationAddress,
      destinationLatitude: destinationLatitude ?? this.destinationLatitude,
      destinationLongitude: destinationLongitude ?? this.destinationLongitude,
      attendedVehiclePlateMasked: attendedVehiclePlateMasked ?? this.attendedVehiclePlateMasked,
      attendedVehicleModel: attendedVehicleModel ?? this.attendedVehicleModel,
      attendedVehicleColor: attendedVehicleColor ?? this.attendedVehicleColor,
      slaDueAt: slaDueAt ?? this.slaDueAt,
      // dart format on
    );
  }

  @override
  List<Object?> get props => [
    localId,
    serverId,
    tenantId,
    code,
    title,
    customerName,
    customerDocument,
    customerPhone,
    serviceAddress,
    latitude,
    longitude,
    status,
    priority,
    assignedUserId,
    scheduledAt,
    startedAt,
    arrivedAt,
    completedAt,
    checklistId,
    syncStatus,
    createdAt,
    updatedAt,
    serviceType,
    vehicleId,
    vehiclePlate,
    teamId,
    teamName,
    checkinMode,
    checkinPlateTail,
    destinationAddress,
    destinationLatitude,
    destinationLongitude,
    attendedVehiclePlateMasked,
    attendedVehicleModel,
    attendedVehicleColor,
    slaDueAt,
  ];
}

enum WorkOrderTimelineEventType {
  created,
  statusChanged,
  assigned,
  arrivedOnSite,
  serviceStarted,
  paused,
  resumed,
  approvalRequested,
  approvalGranted,
  approvalDenied,
  completed,
  cancelled,
  exceptionRaised,
  note,
}

extension WorkOrderTimelineEventTypeX on WorkOrderTimelineEventType {
  String get label => switch (this) {
    WorkOrderTimelineEventType.created => 'Criada',
    WorkOrderTimelineEventType.statusChanged => 'Status alterado',
    WorkOrderTimelineEventType.assigned => 'Atribuida',
    WorkOrderTimelineEventType.arrivedOnSite => 'Chegada ao local',
    WorkOrderTimelineEventType.serviceStarted => 'Atendimento iniciado',
    WorkOrderTimelineEventType.paused => 'Pausada',
    WorkOrderTimelineEventType.resumed => 'Retomada',
    WorkOrderTimelineEventType.approvalRequested => 'Aprovação solicitada',
    WorkOrderTimelineEventType.approvalGranted => 'Aprovado',
    WorkOrderTimelineEventType.approvalDenied => 'Reprovado',
    WorkOrderTimelineEventType.completed => 'Concluída',
    WorkOrderTimelineEventType.cancelled => 'Cancelada',
    WorkOrderTimelineEventType.exceptionRaised => 'Exceção registrada',
    WorkOrderTimelineEventType.note => 'Observação',
  };
}

class WorkOrderTimelineEvent extends Equatable {
  const WorkOrderTimelineEvent({
    required this.localId,
    required this.workOrderLocalId,
    required this.tenantId,
    required this.eventType,
    required this.occurredAt,
    this.actorUserId,
    this.note,
    this.fromStatus,
    this.toStatus,
    this.syncStatus = SyncStatus.local,
  });

  final String localId;
  final String workOrderLocalId;
  final String tenantId;
  final WorkOrderTimelineEventType eventType;
  final DateTime occurredAt;
  final String? actorUserId;
  final String? note;
  final WorkOrderStatus? fromStatus;
  final WorkOrderStatus? toStatus;
  final SyncStatus syncStatus;

  @override
  List<Object?> get props => [
    localId,
    workOrderLocalId,
    tenantId,
    eventType,
    occurredAt,
    actorUserId,
    note,
    fromStatus,
    toStatus,
    syncStatus,
  ];
}

class WorkOrderAssignment extends Equatable {
  const WorkOrderAssignment({
    required this.workOrderLocalId,
    required this.userId,
    required this.assignedAt,
    this.note,
  });

  final String workOrderLocalId;
  final String userId;
  final DateTime assignedAt;
  final String? note;

  @override
  List<Object?> get props => [workOrderLocalId, userId, assignedAt, note];
}

class WorkOrderApprovalRequest extends Equatable {
  const WorkOrderApprovalRequest({
    required this.workOrderLocalId,
    required this.tenantId,
    required this.reason,
    required this.impact,
    required this.urgency,
    required this.requestedAt,
    this.requestedByUserId,
  });

  final String workOrderLocalId;
  final String tenantId;
  final String reason;
  final String impact;
  final String urgency;
  final DateTime requestedAt;
  final String? requestedByUserId;

  @override
  List<Object?> get props => [
    workOrderLocalId,
    tenantId,
    reason,
    impact,
    urgency,
    requestedAt,
    requestedByUserId,
  ];
}

class WorkOrderEvidence {
  const WorkOrderEvidence({
    required this.localId,
    required this.workOrderLocalId,
    required this.tenantId,
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
    required this.captureSource,
    required this.syncStatus,
    required this.createdAt,
    this.checksum,
    this.serverId,
    this.uploadStatus = SyncStatus.pending,
    this.uploadedAt,
    this.uploadErrorCode,
    this.localBlobRef,
    this.caption,
  });

  final String localId;
  final String? serverId;
  final String workOrderLocalId;
  final String tenantId;
  final String fileName;
  final String mimeType;
  final int sizeBytes;
  final String captureSource; // 'camera' | 'gallery'
  final String? checksum;
  final SyncStatus syncStatus;
  final SyncStatus uploadStatus;
  final DateTime createdAt;
  final DateTime? uploadedAt;
  final String? uploadErrorCode;
  final String? localBlobRef;
  final String? caption;

  /// Uma referência local ainda necessária para enviar a foto retém a OS.
  bool get hasPendingPhoto =>
      localBlobRef != null &&
      uploadErrorCode != 'LOCAL_BLOB_MISSING' &&
      (uploadStatus == SyncStatus.local ||
          uploadStatus == SyncStatus.pending ||
          uploadStatus == SyncStatus.failed ||
          uploadStatus == SyncStatus.conflict);

  WorkOrderEvidence copyWith({
    String? localId,
    String? serverId,
    String? workOrderLocalId,
    String? tenantId,
    String? fileName,
    String? mimeType,
    int? sizeBytes,
    String? captureSource,
    String? checksum,
    SyncStatus? syncStatus,
    SyncStatus? uploadStatus,
    DateTime? createdAt,
    DateTime? uploadedAt,
    String? uploadErrorCode,
    String? localBlobRef,
    String? caption,
    bool clearServerId = false,
    bool clearChecksum = false,
    bool clearUploadedAt = false,
    bool clearUploadErrorCode = false,
    bool clearLocalBlobRef = false,
  }) {
    return WorkOrderEvidence(
      localId: localId ?? this.localId,
      serverId: clearServerId ? null : (serverId ?? this.serverId),
      workOrderLocalId: workOrderLocalId ?? this.workOrderLocalId,
      tenantId: tenantId ?? this.tenantId,
      fileName: fileName ?? this.fileName,
      mimeType: mimeType ?? this.mimeType,
      sizeBytes: sizeBytes ?? this.sizeBytes,
      captureSource: captureSource ?? this.captureSource,
      checksum: clearChecksum ? null : (checksum ?? this.checksum),
      syncStatus: syncStatus ?? this.syncStatus,
      uploadStatus: uploadStatus ?? this.uploadStatus,
      createdAt: createdAt ?? this.createdAt,
      uploadedAt: clearUploadedAt ? null : (uploadedAt ?? this.uploadedAt),
      uploadErrorCode: clearUploadErrorCode
          ? null
          : (uploadErrorCode ?? this.uploadErrorCode),
      caption: caption ?? this.caption,
      localBlobRef: clearLocalBlobRef
          ? null
          : (localBlobRef ?? this.localBlobRef),
    );
  }
}
