import 'package:flutter/material.dart';

import '../domain/authority_session.dart';
import 'authority_layout.dart';

/// "Perfil": nome da autoridade, aviso de localização (quando exigido) e Sair.
class AuthorityProfileScreen extends StatelessWidget {
  const AuthorityProfileScreen({
    super.key,
    required this.session,
    required this.onLogout,
  });

  final AuthoritySession session;
  final VoidCallback onLogout;

  @override
  Widget build(BuildContext context) {
    return AuthorityScaffold(
      title: 'Perfil',
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: ListTile(
              leading: const Icon(Icons.domain),
              title: const Text('Autoridade'),
              subtitle: Text(session.authorityName),
            ),
          ),
          if (session.locationNoticeRequired) ...[
            const SizedBox(height: 8),
            const Card(
              child: ListTile(
                leading: Icon(Icons.location_on_outlined),
                title: Text('Aviso de localização'),
                subtitle: Text('Leia o aviso antes de pedir a remoção.'),
              ),
            ),
          ],
          const SizedBox(height: 20),
          OutlinedButton.icon(
            onPressed: onLogout,
            icon: const Icon(Icons.logout),
            label: const Text('Sair'),
          ),
        ],
      ),
    );
  }
}
