import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../shared/ui/theme_selector.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../domain/authority_session.dart';
import '../state/authority_auth_notifier.dart';
import '../state/authority_removals_controller.dart';
import 'authority_layout.dart';

/// "Perfil": órgão, aviso de localização (quando exigido), o tema pessoal e
/// Sair, que avisa quando há pedido ainda no aparelho.
class AuthorityProfileScreen extends ConsumerWidget {
  const AuthorityProfileScreen({
    super.key,
    required this.session,
    required this.onLogout,
  });

  final AuthoritySession session;
  final VoidCallback onLogout;

  Future<void> _leave(BuildContext context, int waiting) async {
    if (waiting == 0) return onLogout();
    final leave = await showModalBottomSheet<bool>(
      context: context,
      builder: (sheet) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                'Sair com $waiting '
                '${waiting == 1 ? 'pedido' : 'pedidos'} no aparelho?',
                style: Theme.of(sheet).textTheme.titleMedium,
              ),
              const SizedBox(height: 8),
              const Text(
                'O que ainda não foi enviado fica guardado e vai quando você '
                'entrar de novo neste aparelho.',
              ),
              const SizedBox(height: 16),
              PsPrimaryButton(
                label: 'Ficar',
                onPressed: () => Navigator.pop(sheet, false),
              ),
              const SizedBox(height: 8),
              PsSecondaryButton(
                label: 'Sair mesmo assim',
                onPressed: () => Navigator.pop(sheet, true),
              ),
            ],
          ),
        ),
      ),
    );
    if (leave == true) onLogout();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final waiting = ref.watch(
      authorityRemovalsProvider.select((s) => s.waitingCount),
    );
    final queue = ref.watch(authorityOfflineQueueProvider);
    void leave() => unawaited(_leave(context, waiting));
    return AuthorityScaffold(
      title: 'Perfil',
      destination: AuthorityDestination.profile,
      child: AuthorityPage(
        children: [
          if (session.allows('profile')) ...[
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
            const PsSectionTitle('Aparência'),
            ThemeSelector(keptOnDevice: queue),
          ] else
            const PsEmptyState(
              icon: Icons.lock_outline,
              title: 'Acesso não permitido',
              message:
                  'Sua credencial não pode ver o perfil. Fale com o pátio.',
            ),
          const SizedBox(height: 16),
          if (!queue) ...[
            Text(
              'Em computador que outras pessoas usam, toque em Sair ao '
              'terminar.',
              style: TextStyle(
                fontSize: PsMedidas.letra13,
                color: context.psCores.textoMudo,
              ),
            ),
            const SizedBox(height: 8),
          ],
          AuthorityKeyboardAction(
            onPressed: leave,
            child: PsSecondaryButton(
              label: 'Sair',
              icon: Icons.logout,
              onPressed: leave,
            ),
          ),
        ],
      ),
    );
  }
}
