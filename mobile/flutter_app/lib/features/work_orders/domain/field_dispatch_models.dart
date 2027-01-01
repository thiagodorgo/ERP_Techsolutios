// B-APP-ACEITE-DESPACHO — o técnico aceita ou recusa, com motivo, a OS que a central mandou para ele.
//
// O despacho é a "OS recebida" na tela (o app diz "OS", nunca "despacho"). Nada aparece como aceito antes de o servidor
// confirmar: a resposta vai para a fila do aparelho e só vira "Aceita"/"Recusada" com o recibo do servidor.

/// Os status do despacho em que o técnico ainda pode responder (os mesmos que o servidor aceita em `expected_status`).
const fieldDispatchDecidableStatuses = <String>{'assigned', 'reassigned'};

/// O código fechado do motivo de recusa, igual ao do servidor.
const fieldDispatchDeclineReasonCode = 'dispatch_declined_by_technician';

/// O tamanho máximo do motivo de recusa, igual ao do servidor.
const fieldDispatchReasonMaxLength = 500;

/// O conflito em que a OS passou para outra pessoa antes de a resposta chegar à central.
const fieldDispatchAssignmentChangedCode = 'assignment_changed_pending_review';

enum FieldDispatchDecision { accept, decline }

enum FieldDispatchTrackingStatus {
  active,
  stale,
  unavailable,
  finished;

  static FieldDispatchTrackingStatus? fromWire(Object? value) =>
      switch (value) {
        'active' => active,
        'stale' => stale,
        'unavailable' => unavailable,
        'finished' => finished,
        _ => null,
      };
}

extension FieldDispatchDecisionWire on FieldDispatchDecision {
  String get wire =>
      this == FieldDispatchDecision.accept ? 'accept' : 'decline';

  static FieldDispatchDecision? parse(Object? value) => switch (value) {
    'accept' => FieldDispatchDecision.accept,
    'decline' => FieldDispatchDecision.decline,
    _ => null,
  };
}

/// O despacho como o servidor o devolve (lista e detalhe da Operação de Campo).
class FieldDispatchSummary {
  const FieldDispatchSummary({
    required this.id,
    required this.workOrderId,
    required this.operatorUserId,
    required this.status,
    required this.createdAt,
    required this.updatedAt,
    this.observation,
    this.acceptedAt,
    this.failedAt,
    this.trackingStatus,
    this.towVehiclePlate,
    this.towVehicleModel,
  });

  final String id;
  final String workOrderId;
  final String operatorUserId;
  final String status;
  final DateTime createdAt;
  final DateTime updatedAt;
  final String? observation;
  final DateTime? acceptedAt;
  final DateTime? failedAt;
  final FieldDispatchTrackingStatus? trackingStatus;
  final String? towVehiclePlate;
  final String? towVehicleModel;

  String? get towVehicleLabel => towVehiclePlate == null
      ? null
      : 'Viatura: $towVehiclePlate${towVehicleModel == null ? '' : ' · $towVehicleModel'}';

  bool get awaitsDecision => fieldDispatchDecidableStatuses.contains(status);

  static FieldDispatchSummary? fromJson(Object? raw) {
    if (raw is! Map) return null;
    final json = Map<String, dynamic>.from(raw);
    final id = _string(json['id']);
    final workOrderId = _string(json['workOrderId']);
    final status = _string(json['status']);
    final createdAt = _date(json['createdAt']);
    if (id == null || workOrderId == null || status == null) return null;
    if (createdAt == null) return null;
    final vehicle = json['towVehicle'] is Map
        ? json['towVehicle'] as Map
        : null;
    return FieldDispatchSummary(
      id: id,
      workOrderId: workOrderId,
      operatorUserId: _string(json['operatorUserId']) ?? '',
      status: status,
      createdAt: createdAt,
      updatedAt: _date(json['updatedAt']) ?? createdAt,
      observation: _string(json['observation']),
      acceptedAt: _date(json['acceptedAt']),
      failedAt: _date(json['failedAt']),
      towVehiclePlate: _string(vehicle?['plate']),
      towVehicleModel: _string(vehicle?['model']),
      trackingStatus: FieldDispatchTrackingStatus.fromWire(
        json['trackingStatus'],
      ),
    );
  }
}

/// O estado da tela de resposta, na ordem em que a tela os decide.
enum FieldDispatchViewState {
  /// Nada guardado no aparelho e a OS espera resposta.
  awaiting,

  /// A resposta está guardada no aparelho e ainda não chegou à central.
  queued,

  /// A resposta está sendo enviada agora.
  sending,

  /// A central recebeu o aceite.
  accepted,

  /// A central recebeu a recusa.
  declined,

  /// A OS passou para outra pessoa antes de a resposta chegar (`assignment_changed_pending_review`).
  assignmentChangedPendingReview,

  /// A central não aplicou a resposta por outro motivo (a OS saiu do técnico, outra carga com o mesmo id).
  notApplied,

  /// A OS não está mais com o técnico, e nenhuma resposta dele estava na fila.
  gone,
}

String? _string(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

DateTime? _date(Object? value) {
  final text = _string(value);
  return text == null ? null : DateTime.tryParse(text)?.toUtc();
}
