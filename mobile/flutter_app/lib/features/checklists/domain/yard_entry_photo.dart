// B-FECHA-VISTORIA-FOTOS (F3a) — as fotos da ENTRADA no pátio, uma por
// posição, guardadas no aparelho até o servidor confirmar que gravou.

/// A etapa do servidor desta fila. As outras (saída, documentos, reparos) não
/// são do app.
const kYardEntryPhotoStage = 'ENTRY';

/// De quem é a fila: organização E usuário. Nada é lido nem enviado fora daqui.
typedef YardPhotoOwner = ({String tenantId, String userId});

/// Uma posição que a vistoria pede. A lista vem do servidor
/// (`photo_requirements`): o app nunca decide o que é obrigatório.
class YardPhotoRequirement {
  const YardPhotoRequirement({
    required this.position,
    required this.label,
    this.howTo = '',
    this.required = false,
    this.recommended = false,
  });

  static YardPhotoRequirement? tryParse(Object? value) {
    if (value is! Map) return null;
    final position = value['position'];
    if (position is! String || position.trim().isEmpty) return null;
    final stage = value['stage'];
    if (stage != null && stage != kYardEntryPhotoStage) return null;
    final label = value['label'];
    final howTo = value['how_to'];
    return YardPhotoRequirement(
      position: position.trim(),
      label: label is String && label.trim().isNotEmpty ? label.trim() : 'Foto',
      howTo: howTo is String ? howTo.trim() : '',
      required: value['required'] == true,
      recommended: value['recommended'] == true,
    );
  }

  static List<YardPhotoRequirement> parseList(Object? value) => [
    if (value is List)
      for (final item in value) ?tryParse(item),
  ];

  final String position;
  final String label;
  final String howTo;
  final bool required;
  final bool recommended;

  Map<String, Object?> toJson() => {
    'position': position,
    'label': label,
    'stage': kYardEntryPhotoStage,
    'how_to': howTo,
    'required': required,
    'recommended': recommended,
  };
}

/// O que o aparelho sabe do processo: as posições pedidas e as que o servidor
/// já tem com foto válida (inclusive as enviadas por outra pessoa).
class YardEntryPhotoPlan {
  const YardEntryPhotoPlan({
    required this.requirements,
    required this.fetchedAt,
    this.storedPositions = const {},
  });

  final List<YardPhotoRequirement> requirements;
  final Set<String> storedPositions;
  final DateTime fetchedAt;
}

/// A situação do envio de uma foto. Só [stored] libera o arquivo do aparelho.
enum YardEntryPhotoStatus {
  /// A foto está sendo gravada no aparelho; o arquivo ainda não foi confirmado.
  saving('Guardando no aparelho'),
  pending('Aguardando envio', retriesAlone: true),
  waitingInspection('Aguardando a vistoria de recepção', retriesAlone: true),
  failed('Falha no envio, nova tentativa em breve', retriesAlone: true),
  pendingReview('Em análise', retriesAlone: true),
  scanFailed(
    'Verificação pendente, nova tentativa em breve',
    retriesAlone: true,
  ),
  stored('Enviada'),
  forbidden('Sem permissão para enviar'),
  rejected('Foto recusada'),
  conflict('Já existe outra foto. Toque para tirar de novo'),
  fileMissing('A foto não ficou guardada. Toque para tirar de novo');

  const YardEntryPhotoStatus(this.label, {this.retriesAlone = false});

  final String label;

  /// A sincronização tenta de novo sozinha. As outras esperam a pessoa.
  final bool retriesAlone;

  /// A posição conta como fotografada: a foto está no servidor ou a caminho.
  bool get fillsPosition => this == stored || retriesAlone;

  /// Ainda falta sair do aparelho, sozinha ou com a ajuda da pessoa. Conflito e
  /// recusa não: essa foto não sai mais, tira-se outra.
  bool get awaitsSend => this == saving || retriesAlone || this == forbidden;

  /// "Tentar de novo" pela pessoa. Conflito não: a mesma chave conflitaria
  /// sempre; tira-se outra foto, e esta continua guardada.
  bool get canRetryByHand => this == forbidden || this == rejected;

  static YardEntryPhotoStatus fromName(String? name) => values.firstWhere(
    (status) => status.name == name,
    // Situação gravada por versão mais nova: tenta enviar, nunca descarta.
    orElse: () => pending,
  );
}

class YardEntryPhotoDraft {
  const YardEntryPhotoDraft({
    required this.owner,
    required this.processId,
    required this.clientActionId,
    required this.position,
    required this.fileName,
    required this.mimeType,
    required this.sizeBytes,
    required this.sha256,
    required this.capturedAt,
    this.localBlobRef,
    this.status = YardEntryPhotoStatus.pending,
    this.attempts = 0,
  });

  final YardPhotoOwner owner;
  final String processId;

  /// Nasce na captura e nunca muda: é o que impede a foto dupla no servidor.
  final String clientActionId;
  final String position;
  final String fileName;
  final String mimeType;
  final int sizeBytes;
  final String sha256;
  final DateTime capturedAt;

  /// Referência opaca do arquivo; some só depois de [YardEntryPhotoStatus.stored].
  final String? localBlobRef;
  final YardEntryPhotoStatus status;
  final int attempts;

  YardEntryPhotoDraft copyWith({
    YardEntryPhotoStatus? status,
    int? attempts,
    bool clearLocalBlobRef = false,
  }) => YardEntryPhotoDraft(
    owner: owner,
    processId: processId,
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

/// "Obrigatórias: [done] de [total]".
typedef EntryPhotoProgress = ({int done, int total});

/// As posições com foto: as que o servidor já tem e as deste aparelho que estão
/// no servidor ou a caminho. Foto recusada ou presa não preenche a posição.
Set<String> filledEntryPositions(
  YardEntryPhotoPlan plan,
  Iterable<YardEntryPhotoDraft> drafts,
) => {
  ...plan.storedPositions,
  for (final draft in drafts)
    if (draft.status.fillsPosition) draft.position,
};

EntryPhotoProgress entryPhotoProgress(
  YardEntryPhotoPlan plan,
  Iterable<YardEntryPhotoDraft> drafts,
) {
  final filled = filledEntryPositions(plan, drafts);
  final required = plan.requirements.where((item) => item.required);
  return (
    done: required.where((item) => filled.contains(item.position)).length,
    total: required.length,
  );
}
