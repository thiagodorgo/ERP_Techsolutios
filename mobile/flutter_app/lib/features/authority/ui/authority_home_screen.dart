import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_medidas.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../domain/authority_session.dart';
import '../state/authority_auth_notifier.dart';
import '../state/authority_removals_controller.dart';
import 'authority_layout.dart';
import 'authority_requests_list.dart';

/// Início da autoridade (maquete): quem está logado, "Pedir remoção" e "Meus
/// pedidos". Falta de capacidade = entrada ausente, nunca desabilitada.
class AuthorityHomeScreen extends ConsumerWidget {
  const AuthorityHomeScreen({super.key, this.session = AuthoritySession.empty});

  final AuthoritySession session;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final c = context.psCores;
    final capabilities = session.capabilities;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final queue = ref.watch(authorityOfflineQueueProvider);
    void request() => context.go('/authority/request-removal');
    final waiting = ref.watch(
      authorityRemovalsProvider.select((s) => s.waitingCount),
    );
    return AuthorityScaffold(
      title: 'Início',
      destination: AuthorityDestination.home,
      capabilities: capabilities,
      child: AuthorityPage(
        children: [
          PsCard(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        session.authorityName,
                        style: TextStyle(
                          fontSize: PsMedidas.letra16,
                          fontWeight: FontWeight.w700,
                          color: c.texto,
                        ),
                      ),
                    ),
                    PsSituationLabel(
                      offline ? 'Sem conexão' : 'Online',
                      tone: offline ? PillTone.warning : PillTone.done,
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  queue
                      ? '$waiting ${waiting == 1 ? 'pedido' : 'pedidos'} '
                            'a sincronizar'
                      : 'O acesso vale até você sair ou fechar esta aba.',
                  style: TextStyle(
                    fontSize: PsMedidas.letra13,
                    color: c.textoMudo,
                  ),
                ),
              ],
            ),
          ),
          if (AuthorityMobileGates.pedirRemocao.permite(capabilities)) ...[
            const SizedBox(height: 12),
            AuthorityKeyboardAction(
              onPressed: request,
              child: PsPrimaryButton(
                label: 'Pedir remoção',
                icon: Icons.local_shipping_outlined,
                onPressed: request,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              queue
                  ? 'Placa, local e motivo. Funciona sem internet.'
                  : 'Placa, local e motivo. O envio precisa de internet.',
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: PsMedidas.letra13, color: c.textoMudo),
            ),
          ],
          if (AuthorityMobileGates.meusPedidos.permite(capabilities))
            const AuthorityRequestsList(),
        ],
      ),
    );
  }
}
