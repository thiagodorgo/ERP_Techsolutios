import 'package:flutter/material.dart';

import '../../../shared/theme/erp_mobile_theme.dart';
import 'authority_layout.dart';

/// "Pedir remoção": a ação primária da fatia a. O envio real é de uma fatia
/// posterior; aqui a tela existe, sem superfície de aprovação e sem overflow.
class AuthorityRequestRemovalScreen extends StatelessWidget {
  const AuthorityRequestRemovalScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return AuthorityScaffold(
      title: 'Pedir remoção',
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            'Solicite a remoção do seu veículo do pátio.',
            style: const TextStyle(
              color: ErpMobileTheme.inkMuted,
              fontSize: 15,
            ),
          ),
          const SizedBox(height: 20),
          FilledButton.icon(
            onPressed: () {
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(content: Text('Disponível em breve.')),
              );
            },
            icon: const Icon(Icons.outbox_outlined),
            label: const Text('Pedir remoção'),
          ),
        ],
      ),
    );
  }
}
