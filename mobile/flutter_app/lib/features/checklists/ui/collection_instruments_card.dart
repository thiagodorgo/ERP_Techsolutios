import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../domain/checklist_models.dart';

const _odometer = 'collection-odometer';
const _fuel = 'collection-fuel-level';

const _fuelOptions = [
  MobileChecklistFieldOption(value: 'empty', label: 'Vazio'),
  MobileChecklistFieldOption(value: 'quarter', label: '1/4'),
  MobileChecklistFieldOption(value: 'half', label: '1/2'),
  MobileChecklistFieldOption(value: 'three_quarters', label: '3/4'),
  MobileChecklistFieldOption(value: 'full', label: 'Cheio'),
];

String? collectionInstrumentOf(MobileChecklistField field) {
  final instrument = field.metadata?['collectionInstrument'];
  if (instrument == _odometer || instrument == _fuel) return instrument;
  // Fallback para modelos já guardados no aparelho antes da projeção de metadados.
  final label = field.label.trim().toLowerCase();
  if ((field.type == MobileChecklistFieldType.number ||
          field.type == MobileChecklistFieldType.text ||
          field.type == MobileChecklistFieldType.observation) &&
      RegExp(
        r'^(h?od[ôo]metro|quilometragem|km(?: no h?od[ôo]metro| do ve[íi]culo)?)(\s*\(km\))?$',
      ).hasMatch(label)) {
    return _odometer;
  }
  if (field.type == MobileChecklistFieldType.singleChoice &&
      RegExp(r'^(n[íi]vel d[eo] )?combust[íi]vel$').hasMatch(label)) {
    return _fuel;
  }
  return null;
}

MobileChecklistField? _fieldOf(
  List<MobileChecklistField> fields,
  String instrument,
) {
  for (final field in fields) {
    if (collectionInstrumentOf(field) == instrument) return field;
  }
  return null;
}

/// Os campos do modelo que o cartão desenha: o primeiro de cada leitura, como
/// no servidor. Um segundo campo parecido segue como pergunta comum.
Set<String> collectionInstrumentIds(List<MobileChecklistField> fields) => {
  ?_fieldOf(fields, _odometer)?.id,
  ?_fieldOf(fields, _fuel)?.id,
};

MobileChecklistSchema optionalCollectionInstruments(
  MobileChecklistSchema schema,
) {
  final ids = collectionInstrumentIds(schema.fields);
  return MobileChecklistSchema(
    id: schema.id,
    checklistId: schema.checklistId,
    version: schema.version,
    title: schema.title,
    instructions: schema.instructions,
    fields: [
      for (final field in schema.fields)
        if (field.required && ids.contains(field.id))
          MobileChecklistField(
            id: field.id,
            type: field.type,
            label: field.label,
            required: false,
            order: field.order,
            description: field.description,
            options: field.options,
            metadata: field.metadata,
          )
        else
          field,
    ],
  );
}

class CollectionInstrumentsCard extends StatelessWidget {
  const CollectionInstrumentsCard({
    required this.fields,
    required this.answers,
    required this.onAnswer,
    super.key,
  });

  final List<MobileChecklistField> fields;
  final Map<String, MobileChecklistAnswer> answers;
  final ValueChanged<MobileChecklistAnswer> onAnswer;

  @override
  Widget build(BuildContext context) {
    final odometer = _fieldOf(fields, _odometer);
    final fuel = _fieldOf(fields, _fuel);
    final odometerId = odometer?.id ?? _odometer;
    final fuelId = fuel?.id ?? _fuel;
    final odometerAnswer = answers[odometerId];
    final selected = answers[fuelId]?.choiceValue;
    final usesText = odometer?.type == MobileChecklistFieldType.text;
    final usesObservation =
        odometer?.type == MobileChecklistFieldType.observation;
    final savedOptions = <String, String>{
      for (final option
          in fuel?.options ?? const <MobileChecklistFieldOption>[])
        option.label.trim().toLowerCase(): option.value,
    };
    String choiceValue(MobileChecklistFieldOption option) =>
        savedOptions[option.label.toLowerCase()] ?? option.value;
    bool isSelected(MobileChecklistFieldOption option) =>
        selected != null &&
        [
          option.value,
          option.label,
          choiceValue(option),
        ].any((value) => value.toLowerCase() == selected.trim().toLowerCase());

    return PsCard(
      padding: const EdgeInsets.all(PsMedidas.espaco12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const MobileSectionLabel('Hodômetro e combustível'),
          const SizedBox(height: PsMedidas.espaco8),
          TextFormField(
            key: ValueKey(odometerId),
            initialValue:
                odometerAnswer?.textValue ??
                odometerAnswer?.observationText ??
                odometerAnswer?.numberValue?.toInt().toString(),
            keyboardType: TextInputType.number,
            inputFormatters: [
              FilteringTextInputFormatter.digitsOnly,
              TextInputFormatter.withFunction((oldValue, newValue) {
                if (newValue.text.isEmpty) return newValue;
                final km = int.tryParse(newValue.text);
                return km == null || km > 2147483647 ? oldValue : newValue;
              }),
            ],
            decoration: const InputDecoration(labelText: 'Km no hodômetro'),
            onChanged: (value) => onAnswer(
              MobileChecklistAnswer(
                fieldId: odometerId,
                answeredAt: DateTime.now().toUtc(),
                numberValue: usesText || usesObservation
                    ? null
                    : double.tryParse(value),
                textValue: usesText && value.isNotEmpty ? value : null,
                observationText: usesObservation && value.isNotEmpty
                    ? value
                    : null,
              ),
            ),
          ),
          const SizedBox(height: PsMedidas.espaco12),
          Text(
            'Nível de combustível',
            style: Theme.of(context).textTheme.titleSmall,
          ),
          const SizedBox(height: PsMedidas.espaco8),
          Wrap(
            spacing: PsMedidas.espaco8,
            runSpacing: PsMedidas.espaco8,
            children: [
              for (final option in _fuelOptions)
                ChoiceChip(
                  label: Text(option.label),
                  labelPadding: const EdgeInsets.symmetric(
                    horizontal: PsMedidas.espaco4,
                  ),
                  selected: isSelected(option),
                  materialTapTargetSize: MaterialTapTargetSize.padded,
                  visualDensity: VisualDensity.standard,
                  onSelected: (checked) => onAnswer(
                    MobileChecklistAnswer(
                      fieldId: fuelId,
                      choiceValue: checked ? choiceValue(option) : null,
                      answeredAt: DateTime.now().toUtc(),
                    ),
                  ),
                ),
            ],
          ),
          if (selected?.trim().toLowerCase() == 'não informado' ||
              (fuel?.options?.any(
                    (o) =>
                        o.value == selected &&
                        o.label.trim().toLowerCase() == 'não informado',
                  ) ??
                  false))
            Padding(
              padding: const EdgeInsets.only(top: PsMedidas.espaco8),
              child: Text(
                'Não informado',
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ),
        ],
      ),
    );
  }
}
