import 'package:flutter/material.dart' hide NavigationDestination;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/navigation/navigation_launcher.dart';
import '../../../shared/theme/ps_letra.dart';
import '../domain/work_order_models.dart';

/// O texto amigável do erro (CA-05): nada de URL, endereço ou exceção no texto
/// nem em log.
const kAbrirGpsSemApp =
    'Não foi possível abrir o app de navegação. Confira se há um app de mapas '
    'instalado.';

/// A OS mostra o botão "Abrir no GPS" só nas situações em que o guincheiro
/// ainda se dirige ao local (CA-07): agendada, despachada ou em rota.
bool abrirGpsNoDetalhe(WorkOrderStatus s) => switch (s) {
  WorkOrderStatus.scheduled ||
  WorkOrderStatus.dispatched ||
  WorkOrderStatus.enRoute => true,
  _ => false,
};

/// FP-3a — a perna de ENTREGA do guincho: o veículo já está no guincho e o
/// destino é o pátio. Com vistoria vinculada, só depois da coleta concluída;
/// sem vistoria, o aparelho não tem outro sinal e vale o atendimento.
bool abrirGpsDaEntrega(WorkOrder wo, {required bool coletaConcluida}) =>
    wo.serviceType == WorkOrderServiceType.tow &&
    (wo.checklistId == null || coletaConcluida) &&
    switch (wo.status) {
      WorkOrderStatus.inService ||
      WorkOrderStatus.paused ||
      WorkOrderStatus.exception => true,
      _ => false,
    };

/// O botão reutilizável "Abrir no GPS" (B-GUI-15), sem nada nativo, para servir
/// também à porta web: lê o lançador do provider,
/// desliga enquanto abre (trava o duplo toque) e mostra o SnackBar na falha.
/// Desligado e com o apoio "Sem endereço para abrir no GPS" quando a OS não
/// tem destino.
class AbrirNoGpsSimples extends ConsumerStatefulWidget {
  const AbrirNoGpsSimples({
    required this.wo,
    this.entrega = false,
    this.compacto = false,
    super.key,
  });

  /// `true`: o botão de texto ao lado da distância (tela de chegada).
  final bool compacto;

  final WorkOrder wo;

  /// `true`: o destino é o da ENTREGA (o pátio); `false`: o da coleta.
  final bool entrega;

  NavigationDestination get destino => entrega
      ? NavigationDestination.entregaDe(wo)
      : NavigationDestination.coletaDe(wo);

  @override
  ConsumerState<AbrirNoGpsSimples> createState() => _AbrirNoGpsSimplesState();
}

class _AbrirNoGpsSimplesState extends ConsumerState<AbrirNoGpsSimples> {
  bool _abrindo = false;

  Future<void> _abrir() async {
    if (_abrindo) return;
    final destino = widget.destino;
    if (!destino.temDestino) return;
    setState(() => _abrindo = true);
    final resultado = await ref.read(navigationLauncherProvider).open(destino);
    if (!mounted) return;
    setState(() => _abrindo = false);
    if (resultado == NavigationLaunchResult.noApp) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text(kAbrirGpsSemApp)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final destino = widget.destino;
    final semDestino = !destino.temDestino;
    if (widget.compacto) {
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: semDestino || _abrindo ? null : _abrir,
            child: const Text('Abrir no GPS'),
          ),
          if (semDestino)
            const Text(
              'Sem endereço para abrir no GPS',
              key: Key('abrir-gps-sem-endereco'),
              style: TextStyle(fontSize: PsLetra.legenda),
            ),
        ],
      );
    }
    return Semantics(
      button: true,
      label: 'Abrir no GPS',
      enabled: !semDestino && !_abrindo,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              onPressed: semDestino || _abrindo ? null : _abrir,
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              icon: const Icon(Icons.navigation_outlined),
              label: const Text('Abrir no GPS'),
            ),
          ),
          if (semDestino)
            const Padding(
              padding: EdgeInsets.fromLTRB(4, 4, 4, 0),
              child: Text(
                'Sem endereço para abrir no GPS',
                key: Key('abrir-gps-sem-endereco'),
                style: TextStyle(fontSize: PsLetra.legenda),
              ),
            ),
        ],
      ),
    );
  }
}
