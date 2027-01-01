import 'package:flutter/material.dart';

import 'theme_selector.dart';

Future<void> showAppearance(BuildContext context, {bool keptOnDevice = true}) =>
    showModalBottomSheet<void>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      builder: (context) => SingleChildScrollView(
        padding: const EdgeInsets.all(20),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Aparência',
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                ),
                IconButton(
                  tooltip: 'Fechar',
                  onPressed: () => Navigator.pop(context),
                  icon: const Icon(Icons.close),
                ),
              ],
            ),
            const SizedBox(height: 12),
            ThemeSelector(keptOnDevice: keptOnDevice),
          ],
        ),
      ),
    );

/// Acesso da operação nativa, sem alterar o conteúdo da tela do pátio.
class OperationAppearance extends StatelessWidget {
  const OperationAppearance({required this.child, super.key});
  final Widget child;

  @override
  Widget build(BuildContext context) => Scaffold(
    body: child,
    bottomNavigationBar: SafeArea(
      top: false,
      child: TextButton.icon(
        onPressed: () => showAppearance(context),
        icon: const Icon(Icons.contrast),
        label: const Text('Aparência'),
        style: TextButton.styleFrom(minimumSize: const Size.fromHeight(48)),
      ),
    ),
  );
}
