enum YardReceptionField {
  bodyworkState('bodywork_state'),
  paintState('paint_state'),
  tiresState('tires_state'),
  internalObjects('internal_objects'),
  missingEquipment('missing_equipment'),
  odometerKm('odometer_km'),
  observations('observations');

  const YardReceptionField(this.requestKey);

  final String requestKey;
}

final class YardReceptionDraft {
  YardReceptionDraft._(
    this.processId,
    this.revision,
    this.fields,
    this.completedAt,
  );

  factory YardReceptionDraft.fromResponse(
    String processId,
    Object? revision,
    Object? inspection,
  ) {
    if (inspection is! Map ||
        inspection['processId'] != processId ||
        revision is! String ||
        revision.isEmpty) {
      throw const FormatException('Resposta inválida da vistoria de recepção.');
    }
    final rawCompletion = inspection['completedAt'];
    final completion = rawCompletion is String
        ? DateTime.tryParse(rawCompletion)
        : null;
    if (rawCompletion != null && completion == null) {
      throw const FormatException('Data de conclusão inválida.');
    }
    final fields = <YardReceptionField, String?>{};
    for (final field in YardReceptionField.values) {
      final value = inspection[field.name];
      if (value != null && value is! String) {
        throw const FormatException('Campo inválido da vistoria de recepção.');
      }
      fields[field] = value as String?;
    }
    return YardReceptionDraft._(
      processId,
      revision,
      Map.unmodifiable(fields),
      completion,
    );
  }

  Map<YardReceptionField, String?> changesFrom(
    Map<YardReceptionField, String?> edits,
  ) => {
    for (final entry in edits.entries)
      if (entry.value != fields[entry.key]) entry.key: entry.value,
  };

  /// A resposta mostra cada valor enviado? Sem isso o rascunho não sai da fila.
  bool applied(Map<YardReceptionField, String?> changes) =>
      changes.entries.every((entry) {
        final sent = entry.value?.trim() ?? '';
        final saved = fields[entry.key]?.trim() ?? '';
        if (entry.key == YardReceptionField.odometerKm) {
          final a = double.tryParse(sent.replaceAll(',', '.'));
          final b = double.tryParse(saved);
          if (a != null && b != null) return (a - b).abs() < 0.05;
        }
        return sent == saved;
      });

  final String processId;
  final String revision;
  final Map<YardReceptionField, String?> fields;
  final DateTime? completedAt;
}
