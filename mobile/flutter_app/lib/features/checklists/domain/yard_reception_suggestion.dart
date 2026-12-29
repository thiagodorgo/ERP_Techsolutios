import 'checklist_models.dart';
import 'yard_reception_draft.dart';

/// Sugestões dos dados da recepção tiradas do checklist de entrada concluído
/// neste aparelho. Espelha as regras do servidor
/// (`impound.entry-suggestion.ts`), pelo rótulo do item do formulário padrão,
/// que é o que o app recebe. Item com outro rótulo, sem resposta ou sem
/// equivalente fica sem sugestão: pintura e objetos internos nunca são
/// sugeridos, e item sem resposta nunca vira "sem avaria".
Map<YardReceptionField, String> suggestReception(
  MobileChecklistSchema schema,
  Map<String, MobileChecklistAnswer> answers,
) {
  final tires = <String>[];
  final missing = <String>[];
  final bodywork = <String>[];
  for (final field in schema.fields) {
    final value = answers[field.id]?.choiceValue;
    if (value != 'A' && value != 'N') continue;
    final label = _normalize(field.label);
    final state = value == 'A' ? 'Avariado' : 'Não';
    if (_equipment.contains(label)) {
      if (value == 'N') missing.add(field.label);
    } else if (_wheels.hasMatch(label)) {
      tires.add('${field.label}: $state');
    } else if (_exterior.hasMatch(label) && value == 'A') {
      bodywork.add('${field.label}: $state');
    }
  }
  return {
    if (bodywork.isNotEmpty)
      YardReceptionField.bodyworkState: bodywork.join('; '),
    if (tires.isNotEmpty) YardReceptionField.tiresState: tires.join('; '),
    if (missing.isNotEmpty)
      YardReceptionField.missingEquipment: missing.join('; '),
  };
}

String _normalize(String label) => label.trim().toLowerCase();

const _equipment = {
  'estepe',
  'triangulo',
  'macaco',
  'chave rodas',
  'chave roda',
  'extintor',
};

final _wheels = RegExp(r'^(pneus?|rodas?)\b');

final _exterior = RegExp(
  r'^(retrovisor|espelho retrovisor|farol|seta|lanterna|alerta|paralama|'
  r'parabrisa|limp parabrisa|vidros?|lateral|parachoque|capo|porta|antena|'
  r'placa|calotas|manete|escapamento|frisos laterais)\b|^(teto|grade)$',
);
