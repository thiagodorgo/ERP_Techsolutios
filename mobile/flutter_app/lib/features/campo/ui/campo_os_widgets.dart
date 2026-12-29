import 'package:flutter/material.dart';

import '../domain/campo_os.dart';
import 'campo_kit.dart';

/// Topo da OS: código, prioridade, serviço, cliente e solicitante.
class CampoTopoOs extends StatelessWidget {
  const CampoTopoOs({required this.os, this.selo, super.key});

  final CampoOs os;

  /// Selo à direita do código (situação). Se nulo, usa a prioridade.
  final CampoSelo? selo;

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    final t = Theme.of(context).textTheme;
    final s =
        selo ??
        (os.prioridade == null
            ? null
            : CampoSelo(os.prioridade!, CampoTom.erro));
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                os.codigo,
                overflow: TextOverflow.ellipsis,
                style: t.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                  fontFamily: 'monospace',
                ),
              ),
            ),
            if (s != null) Flexible(child: CampoChip(s.texto, tom: s.tom)),
          ],
        ),
        const SizedBox(height: 6),
        Row(
          children: [
            Icon(Icons.build_outlined, size: 16, color: c.onSurfaceVariant),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                os.servico,
                style: t.bodyMedium?.copyWith(color: c.onSurfaceVariant),
              ),
            ),
          ],
        ),
        const SizedBox(height: 4),
        Text(
          os.cliente,
          style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700),
        ),
        Text(
          os.solicitante,
          style: t.bodySmall?.copyWith(color: c.onSurfaceVariant),
        ),
      ],
    );
  }
}

/// Distância com "Abrir no GPS" (app v1 sem mapa: abre o navegador do
/// aparelho; o guincheiro volta ao app e toca "Cheguei no local").
class CampoCartaoGps extends StatelessWidget {
  const CampoCartaoGps({
    required this.distancia,
    this.rotulo = 'Distância até o endereço',
    this.mostrarAjuda = true,
    this.onAbrirGps,
    this.botao,
    super.key,
  });

  /// Botão "Abrir no GPS" de quem sabe abrir o app de navegação; nulo usa o
  /// [BotaoAbrirGps] com [onAbrirGps].
  final Widget? botao;
  final String distancia;
  final String rotulo;
  final bool mostrarAjuda;
  final VoidCallback? onAbrirGps;

  @override
  Widget build(BuildContext context) {
    final c = Theme.of(context).colorScheme;
    return CampoCartao(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          CampoInfoLinha(
            icone: Icons.navigation_outlined,
            tom: CampoTom.sucesso,
            rotulo: rotulo,
            valor: distancia,
            trailing: botao == null
                ? BotaoAbrirGps(onPressed: onAbrirGps)
                : null,
          ),
          // O botão que abre o navegador vai embaixo: ao lado ele espreme o
          // texto em telas de 360 dp ou com letra grande.
          if (botao != null)
            Align(alignment: Alignment.centerRight, child: botao),
          if (mostrarAjuda)
            Text(
              'O GPS do aparelho abre com o endereço. Ao chegar, volte ao app e toque em Cheguei no local.',
              style: Theme.of(
                context,
              ).textTheme.bodySmall?.copyWith(color: c.onSurfaceVariant),
            ),
        ],
      ),
    );
  }
}

class BotaoAbrirGps extends StatelessWidget {
  const BotaoAbrirGps({this.onPressed, super.key});

  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) => Semantics(
    label: 'Abrir o endereço no GPS do aparelho',
    button: true,
    excludeSemantics: true,
    child: TextButton(
      style: TextButton.styleFrom(
        minimumSize: const Size(campoAlvoMinimo, campoAlvoMinimo),
      ),
      onPressed: onPressed ?? () {},
      child: const Text('Abrir no GPS'),
    ),
  );
}
