import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../navigation/application/nav_providers.dart';
import '../domain/work_order_models.dart';
import 'abrir_no_gps_simples.dart';

export 'abrir_no_gps_simples.dart'
    show abrirGpsDaEntrega, abrirGpsNoDetalhe, kAbrirGpsSemApp;

/// No aplicativo, o "Abrir no GPS" ganha ao lado o "Navegar" (D-DONO-0101).
class AbrirNoGpsBotao extends ConsumerWidget {
  const AbrirNoGpsBotao({
    required this.wo,
    this.entrega = false,
    this.compacto = false,
    this.mostrarNavegar = true,
    super.key,
  });

  final WorkOrder wo;
  final bool entrega;
  final bool compacto;
  final bool mostrarNavegar;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final gps = AbrirNoGpsSimples(wo: wo, entrega: entrega, compacto: compacto);
    if (!mostrarNavegar || !ref.watch(navAndroidProvider)) return gps;
    final session = ref.watch(bootstrapSessionProvider).asData?.value;
    final settings = ref.watch(navSettingsProvider);
    final naPerna = entrega
        ? abrirGpsDaEntrega(wo, coletaConcluida: true)
        : abrirGpsNoDetalhe(wo.status);
    if (!naPerna ||
        session == null ||
        !canNavigate(wo, session, android: true, settings: settings)) {
      return gps;
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        FilledButton.icon(
          style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(56)),
          onPressed: () => context.push(
            '/work-orders/${Uri.encodeComponent(wo.localId)}/navigate?leg=${entrega ? 'dropoff' : 'pickup'}',
          ),
          icon: const Icon(Icons.map_outlined),
          label: const Text('Navegar'),
        ),
        gps,
      ],
    );
  }
}
