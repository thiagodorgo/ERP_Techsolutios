import 'package:flutter/material.dart';

class FieldOperationChoiceScreen extends StatelessWidget {
  const FieldOperationChoiceScreen({
    required this.tow,
    required this.yard,
    required this.onTow,
    required this.onYard,
    super.key,
  });
  final bool tow;
  final bool yard;
  final VoidCallback onTow;
  final VoidCallback onYard;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Escolha a operação')),
    body: SafeArea(
      child: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (tow)
                  FilledButton.icon(
                    onPressed: onTow,
                    style: FilledButton.styleFrom(
                      minimumSize: const Size.fromHeight(64),
                    ),
                    icon: const Icon(Icons.local_shipping_outlined),
                    label: const Text('Operação do guincho'),
                  ),
                if (tow && yard) const SizedBox(height: 16),
                if (yard)
                  FilledButton.icon(
                    onPressed: onYard,
                    style: FilledButton.styleFrom(
                      minimumSize: const Size.fromHeight(64),
                    ),
                    icon: const Icon(Icons.fact_check_outlined),
                    label: const Text('Operação do pátio'),
                  ),
              ],
            ),
          ),
        ),
      ),
    ),
  );
}
