import 'checklist_models.dart';

/// B-LEG-M02-04b — comparação ENTRADA × SAÍDA **lida do servidor**
/// (`GET /api/v1/impound-processes/:processId/yard-checklist-comparison`).
/// O app NÃO recalcula a comparação; a fonte única é o servidor (E2 da
/// emenda): o status final da saída vigente diz se há divergência.

/// Uma diferença entre a entrada vigente e a saída vigente de um componente.
class YardExitDifference {
  const YardExitDifference({
    required this.componentKey,
    required this.label,
    required this.entryValue,
    required this.exitValue,
  });

  factory YardExitDifference.fromJson(Map<String, dynamic> json) {
    String text(String camel, String snake) =>
        (json[camel] ?? json[snake] ?? '').toString();
    return YardExitDifference(
      componentKey: text('componentKey', 'component_key'),
      label: text('label', 'label'),
      entryValue: text('entryValue', 'entry_value'),
      exitValue: text('exitValue', 'exit_value'),
    );
  }

  final String componentKey;
  final String label;
  final String entryValue;
  final String exitValue;
}

/// A resposta completa da comparação de saída: o núcleo da 04a + o retrato do
/// retirante da liberação ativa (E2.8) — SEM documento, testemunha ou anexo.
class YardExitComparison {
  const YardExitComparison({
    this.processId,
    this.entryRunId,
    this.exitRunId,
    this.entryStatus,
    this.exitStatus,
    this.state = 'missing_exit',
    this.differences = const [],
    this.acknowledgementStatus = 'not_required',
    this.releaseId,
    this.recipientPartyId,
    this.recipientName,
    this.recipientVersion,
    this.exitProofStatus = 'missing_exit',
  });

  factory YardExitComparison.fromJson(
    Map<String, dynamic> json, {
    String? processId,
  }) {
    String? str(String camel, String snake) {
      final value = json[camel] ?? json[snake];
      if (value == null) return null;
      final text = value.toString().trim();
      return text.isEmpty ? null : text;
    }

    int? intVal(String camel, String snake) {
      final value = json[camel] ?? json[snake];
      if (value is int) return value;
      if (value is num) return value.toInt();
      return null;
    }

    final rawDifferences = json['differences'];
    final differences = rawDifferences is List
        ? rawDifferences
              .whereType<Map>()
              .map(
                (m) =>
                    YardExitDifference.fromJson(Map<String, dynamic>.from(m)),
              )
              .toList(growable: false)
        : <YardExitDifference>[];

    return YardExitComparison(
      processId: processId,
      entryRunId: str('entryRunId', 'entry_run_id'),
      exitRunId: str('exitRunId', 'exit_run_id'),
      entryStatus: str('entryStatus', 'entry_status'),
      exitStatus: str('exitStatus', 'exit_status'),
      state: str('state', 'state') ?? 'missing_exit',
      differences: differences,
      acknowledgementStatus:
          str('acknowledgementStatus', 'acknowledgement_status') ??
          'not_required',
      releaseId: str('releaseId', 'release_id'),
      recipientPartyId: str('recipientPartyId', 'recipient_party_id'),
      recipientName: str('recipientName', 'recipient_name'),
      recipientVersion: intVal('recipientVersion', 'recipient_version'),
      exitProofStatus:
          str('exitProofStatus', 'exit_proof_status') ?? 'missing_exit',
    );
  }

  final String? processId;
  final String? entryRunId;
  final String? exitRunId;
  final String? entryStatus;
  final String? exitStatus;

  /// `comparable` | `missing_entry` | `missing_exit` | `incompatible_models`.
  final String state;

  final List<YardExitDifference> differences;

  /// `not_required` | `pending` | `acknowledged` (calculada pelo servidor).
  final String acknowledgementStatus;

  final String? releaseId;
  final String? recipientPartyId;
  final String? recipientName;
  final int? recipientVersion;

  /// Veredito da MESMA função pura do consume e do GET da liberação (A5).
  final String exitProofStatus;

  bool get hasDivergence => state == 'comparable' && differences.isNotEmpty;
  bool get missingEntry => state == 'missing_entry';
  bool get missingExit => state == 'missing_exit';
  bool get incompatibleModels => state == 'incompatible_models';

  bool get hasRecipient =>
      recipientPartyId != null && recipientPartyId!.trim().isNotEmpty;
  bool get hasActiveRelease =>
      releaseId != null && releaseId!.trim().isNotEmpty;
  bool get recipientSignaturePending =>
      exitProofStatus == 'recipient_signature_pending';
  bool get recipientChanged =>
      exitProofStatus == 'signature_recipient_changed' ||
      exitProofStatus == 'acknowledgement_recipient_changed';
  bool get refusalIncomplete => exitProofStatus == 'refusal_incomplete';
  bool get observationMissing => exitProofStatus == 'observation_missing';
  bool get satisfied => exitProofStatus == 'satisfied';
}

/// Uma divergência entre a coleta e a entrega para um campo do checklist.
class ChecklistDivergence {
  const ChecklistDivergence({
    required this.fieldId,
    required this.label,
    required this.collectionValue,
    required this.deliveryValue,
  });

  final String fieldId;
  final String label;
  final String collectionValue;
  final String deliveryValue;
}

/// Compara as respostas da coleta e da entrega, campo a campo, retornando as
/// divergências (valores que mudaram entre as duas fases).
///
/// Campos de assinatura são ignorados (a assinatura da entrega é
/// naturalmente diferente da coleta). Campos sem valor em ambas as fases
/// não geram divergência.
List<ChecklistDivergence> compareChecklistRuns({
  required MobileChecklistSchema schema,
  required MobileChecklistRun collection,
  required MobileChecklistRun delivery,
}) {
  final divergences = <ChecklistDivergence>[];
  for (final field in schema.sortedFields) {
    if (field.type == MobileChecklistFieldType.signature) continue;

    final c = collection.answers[field.id];
    final d = delivery.answers[field.id];
    final cHas = c?.hasValue ?? false;
    final dHas = d?.hasValue ?? false;
    if (!cHas && !dHas) continue;

    final cValue = cHas ? c!.displayValue : '';
    final dValue = dHas ? d!.displayValue : '';
    if (cValue != dValue) {
      divergences.add(
        ChecklistDivergence(
          fieldId: field.id,
          label: field.label,
          collectionValue: cValue.isEmpty ? '—' : cValue,
          deliveryValue: dValue.isEmpty ? '—' : dValue,
        ),
      );
    }
  }
  return divergences;
}
