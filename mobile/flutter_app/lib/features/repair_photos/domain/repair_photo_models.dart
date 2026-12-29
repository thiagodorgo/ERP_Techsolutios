// B-RAP-REPARO-REAPRESENTACAO (F3, só a camada de dados) — as 18 posições de
// reparo e a fila offline das fotos. Espelha a vistoria de entrada
// (`yard_entry_photo.dart`): a foto nasce na captura com uma chave própria,
// guarda o arquivo no aparelho e só sai quando o servidor confirma `stored`.

/// A etapa de reparo no servidor.
const kRepairPhotoStage = 'REPAIRS';

/// As 18 posições contratadas. Lista LITERAL e independente (G1): jamais
/// derivar o esperado da própria lista de produção do servidor. Qualquer
/// posição fora desta lista — pedida pelo app ou ecoada pelo servidor — falha
/// fechada.
const kRepairPhotoPositions = <String>[
  'PHOTO_01',
  'PHOTO_02',
  'PHOTO_03',
  'PHOTO_04',
  'PHOTO_05',
  'PHOTO_06',
  'PHOTO_07',
  'PHOTO_08',
  'PHOTO_09',
  'PHOTO_10',
  'PHOTO_11',
  'PHOTO_12',
  'PHOTO_13',
  'PHOTO_14',
  'PHOTO_15',
  'PHOTO_16',
  'PHOTO_17',
  'PHOTO_18',
];

/// Rótulo de exibição de uma posição: "Reparo 1" a "Reparo 18".
String repairPositionLabel(String position) {
  final index = kRepairPhotoPositions.indexOf(position);
  if (index < 0) return position;
  return 'Reparo ${index + 1}';
}

/// De quem é a fila: organização E usuário. Nada é lido nem enviado fora daqui.
typedef RepairPhotoOwner = ({String tenantId, String userId});

/// A situação do envio de uma foto de reparo. Só [stored] libera o arquivo do
/// aparelho; todas as demais conservam o blob e ficam visíveis.
enum RepairPhotoStatus {
  /// A foto está sendo gravada no aparelho; o arquivo ainda não foi confirmado.
  saving('Guardando no aparelho'),

  /// Aguardando a próxima passada de sincronização.
  pending('Aguardando envio', retriesAlone: true),

  /// Falha transitória (erro do servidor, timeout); nova tentativa em breve.
  failed('Falha no envio, nova tentativa em breve', retriesAlone: true),

  /// Em análise pelo servidor; a foto continua guardada.
  pendingReview('Em análise', retriesAlone: true),

  /// Verificação pendente; nova tentativa em breve.
  scanFailed(
    'Verificação pendente, nova tentativa em breve',
    retriesAlone: true,
  ),

  /// Confirmada pelo servidor: a foto saiu do aparelho.
  stored('Enviada'),

  /// Sem permissão para enviar (403): a pessoa precisa agir.
  forbidden('Sem permissão para enviar'),

  /// O servidor recusou a foto (inválida/recusada): a pessoa precisa agir.
  rejected('Foto recusada'),

  /// Já existe outra foto nesta posição (409): resolução pela pessoa.
  conflict('Já existe outra foto nesta posição'),

  /// A foto não foi guardada no aparelho: tirar de novo.
  fileMissing('A foto não foi guardada. Tire de novo');

  const RepairPhotoStatus(this.label, {this.retriesAlone = false});

  final String label;

  /// A sincronização tenta de novo sozinha. As outras esperam a pessoa.
  final bool retriesAlone;

  /// A posição conta como em progresso (no servidor ou a caminho).
  bool get fillsPosition => this == stored || retriesAlone;

  /// Ainda falta sair do aparelho, sozinha ou com a ajuda da pessoa.
  bool get awaitsSend => this == saving || retriesAlone || this == forbidden;

  /// "Tentar de novo" pela pessoa (recusa ou sem permissão corrigida).
  bool get canRetryByHand => this == forbidden || this == rejected;

  static RepairPhotoStatus fromName(String? name) => values.firstWhere(
    (status) => status.name == name,
    // Situação gravada por versão mais nova: tenta enviar, nunca descarta.
    orElse: () => pending,
  );
}

/// O rascunho de uma foto de reparo: uma captura, uma posição, uma chave.
class RepairPhotoDraft {
  const RepairPhotoDraft({
    required this.owner,
    required this.processId,
    required this.presentationId,
    required this.clientActionId,
    required this.position,
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
    required this.sha256,
    required this.capturedAt,
    this.localBlobRef,
    this.status = RepairPhotoStatus.pending,
    this.attempts = 0,
  });

  final RepairPhotoOwner owner;
  final String processId;
  final String presentationId;

  /// Nasce na captura e nunca muda (G2): é o que impede a foto dupla no
  /// servidor entre reenvio, tentativas e reinício do app.
  final String clientActionId;
  final String position;
  final String fileName;
  final String mimeType;
  final int sizeBytes;
  final String sha256;
  final DateTime capturedAt;

  /// Referência opaca do arquivo; some só depois de [RepairPhotoStatus.stored].
  final String? localBlobRef;
  final RepairPhotoStatus status;
  final int attempts;

  RepairPhotoDraft copyWith({
    RepairPhotoStatus? status,
    int? attempts,
    bool clearLocalBlobRef = false,
  }) => RepairPhotoDraft(
    owner: owner,
    processId: processId,
    presentationId: presentationId,
    clientActionId: clientActionId,
    position: position,
    fileName: fileName,
    mimeType: mimeType,
    sizeBytes: sizeBytes,
    sha256: sha256,
    capturedAt: capturedAt,
    localBlobRef: clearLocalBlobRef ? null : localBlobRef,
    status: status ?? this.status,
    attempts: attempts ?? this.attempts,
  );
}

/// O veículo do retrato da apresentação (somente os campos que o servidor
/// envia na lista — nunca dado pessoal além do contrato).
class RepairVehicle {
  const RepairVehicle({this.plate, this.brand, this.model, this.color});

  final String? plate;
  final String? brand;
  final String? model;
  final String? color;

  static RepairVehicle? tryParse(Object? value) {
    if (value is! Map) return null;
    return RepairVehicle(
      plate: _nullableString(value['plate']),
      brand: _nullableString(value['brand']),
      model: _nullableString(value['model']),
      color: _nullableString(value['color']),
    );
  }
}

/// Uma obrigação de apresentação listada pelo servidor.
/// `state` é OPEN | OVERDUE | NOTIFIED | PRESENTED | VOIDED
/// (`impound.presentation.repository.ts:434-439`).
class RepairPresentation {
  const RepairPresentation({
    required this.id,
    required this.processId,
    required this.state,
    required this.overdue,
    this.releaseId,
    this.dueAt,
    this.version,
    this.presentedAt,
    this.voidedAt,
    this.vehicle,
    this.notificationStatus,
  });

  final String id;
  final String processId;
  final String state;
  final bool overdue;
  final String? releaseId;
  final DateTime? dueAt;
  final int? version;
  final DateTime? presentedAt;
  final DateTime? voidedAt;
  final RepairVehicle? vehicle;
  final String? notificationStatus;

  /// Só obrigação aberta aceita foto de reparo; o servidor recusa fechada
  /// com 409 `repair_presentation_closed`.
  bool get isOpenForRepair => state != 'PRESENTED' && state != 'VOIDED';

  static RepairPresentation? tryParse(Object? value) {
    if (value is! Map) return null;
    final id = _nullableString(value['id']);
    final processId = _nullableString(value['processId']);
    if (id == null || processId == null) return null;
    return RepairPresentation(
      id: id,
      processId: processId,
      state: _nullableString(value['state']) ?? 'OPEN',
      overdue: value['overdue'] == true,
      releaseId: _nullableString(value['releaseId']),
      dueAt: _nullableInstant(value['dueAt']),
      version: (value['version'] as num?)?.toInt(),
      presentedAt: _nullableInstant(value['presentedAt']),
      voidedAt: _nullableInstant(value['voidedAt']),
      vehicle: RepairVehicle.tryParse(value['vehicle']),
      notificationStatus: _notificationStatus(value['notification']),
    );
  }

  static List<RepairPresentation> parseList(Object? value) => [
    if (value is List)
      for (final item in value) ?RepairPresentation.tryParse(item),
  ];
}

String? _nullableString(Object? value) =>
    value is String && value.trim().isNotEmpty ? value.trim() : null;

DateTime? _nullableInstant(Object? value) =>
    value is String ? DateTime.tryParse(value) : null;

String? _notificationStatus(Object? value) {
  if (value is! Map) return null;
  return _nullableString(value['status']);
}
