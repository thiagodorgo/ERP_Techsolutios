import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/permissions/mobile_gates.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../state/authority_auth_notifier.dart';
import 'authority_layout.dart';
import 'authority_requests_list.dart';

/// "Meus pedidos" em tela própria (a mesma lista do Início).
class AuthorityMyRequestsScreen extends ConsumerWidget {
  const AuthorityMyRequestsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final session = ref.watch(
      authorityAuthStateProvider.select((v) => v.asData?.value.session),
    );
    final allowed =
        session != null &&
        AuthorityMobileGates.meusPedidos.permite(session.capabilities);
    return AuthorityScaffold(
      title: 'Meus pedidos',
      destination: AuthorityDestination.home,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (allowed)
            const AuthorityRequestsList()
          else
            const PsEmptyState(
              icon: Icons.lock_outline,
              title: 'Acesso não permitido',
              message: 'Sua credencial não pode ver pedidos. Fale com o pátio.',
            ),
        ],
      ),
    );
  }
}
