import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../data/work_order_vehicle.dart';

/// "É um serviço de veículo?" (sem resposta marcada) e, se for, a placa. Vale na Nova OS e no conflito de veículo.
class WorkOrderVehicleFields extends StatelessWidget {
  const WorkOrderVehicleFields({
    required this.isVehicle,
    required this.onAnswer,
    required this.plateController,
    this.enabled = true,
    super.key,
  });

  final bool? isVehicle;
  final ValueChanged<bool> onAnswer;
  final TextEditingController plateController;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        FormField<bool>(
          // Renasce quando a resposta muda, para o aviso de falta sumir junto.
          key: ValueKey('work-order-vehicle-$isVehicle'),
          initialValue: isVehicle,
          validator: (value) =>
              value == null ? WorkOrderVehicleContract.answerRequired : null,
          builder: (field) => InputDecorator(
            decoration: InputDecoration(
              labelText: WorkOrderVehicleContract.question,
              errorText: field.errorText,
              border: InputBorder.none,
              contentPadding: EdgeInsets.zero,
            ),
            child: Wrap(
              spacing: 8,
              children: [
                for (final (value, label) in const [
                  (true, 'Sim'),
                  (false, 'Não'),
                ])
                  ChoiceChip(
                    key: Key('work-order-vehicle-${value ? 'yes' : 'no'}'),
                    label: Text(label),
                    selected: field.value == value,
                    materialTapTargetSize: MaterialTapTargetSize.padded,
                    onSelected: enabled
                        ? (_) {
                            field.didChange(value);
                            onAnswer(value);
                          }
                        : null,
                  ),
              ],
            ),
          ),
        ),
        if (isVehicle == true) ...[
          const SizedBox(height: 12),
          TextFormField(
            key: const Key('work-order-vehicle-plate'),
            controller: plateController,
            enabled: enabled,
            textCapitalization: TextCapitalization.characters,
            inputFormatters: [LengthLimitingTextInputFormatter(10)],
            decoration: const InputDecoration(
              labelText: WorkOrderVehicleContract.plateLabel,
              hintText: 'Ex.: ABC1D23',
            ),
            validator: (v) => (v == null || v.trim().isEmpty)
                ? WorkOrderVehicleContract.plateMissing
                : null,
          ),
        ],
      ],
    );
  }
}
