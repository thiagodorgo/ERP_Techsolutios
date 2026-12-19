import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../../core/permissions/mobile_gates.dart';
import '../../../shared/theme/erp_mobile_theme.dart';
import '../domain/authority_session.dart';
import 'authority_layout.dart';

/// Início da autoridade: 3 entradas derivadas das capacidades (CA-02). Falta de
/// capacidade = entrada ausente (fail-closed), nunca desabilitada.
class AuthorityHomeScreen extends StatelessWidget {
  const AuthorityHomeScreen({super.key, this.session = AuthoritySession.empty});

  final AuthoritySession session;

  @override
  Widget build(BuildContext context) {
    final capabilities = session.capabilities;
    return AuthorityScaffold(
      title: 'Início',
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Text(
            session.authorityName,
            style: const TextStyle(color: ErpMobileTheme.inkMuted),
          ),
          const SizedBox(height: 16),
          if (AuthorityMobileGates.pedirRemocao.permite(capabilities))
            AuthorityEntryTile(
              icon: Icons.outbox_outlined,
              label: 'Pedir remoção',
              onTap: () => context.go('/authority/request-removal'),
            ),
          if (AuthorityMobileGates.meusPedidos.permite(capabilities)) ...[
            const SizedBox(height: 8),
            AuthorityEntryTile(
              icon: Icons.history,
              label: 'Meus pedidos',
              onTap: () => context.go('/authority/my-requests'),
            ),
          ],
          if (AuthorityMobileGates.perfil.permite(capabilities)) ...[
            const SizedBox(height: 8),
            AuthorityEntryTile(
              icon: Icons.person_outline,
              label: 'Perfil',
              onTap: () => context.go('/authority/profile'),
            ),
          ],
        ],
      ),
    );
  }
}
