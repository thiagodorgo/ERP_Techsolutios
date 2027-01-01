import 'package:flutter/material.dart';

import '../../../shared/theme/ps_cores.dart';

import '../domain/campo_os.dart';
import '../../../shared/ui/campo_kit.dart';

/// Topo da OS: código, prioridade, serviço, cliente e solicitante.
class CampoTopoOs extends StatelessWidget {
  const CampoTopoOs({required this.os, this.selo, super.key});

  final CampoOs os;

  /// Selo à direita do código (situação). Se nulo, usa a prioridade.
  final CampoSelo? selo;

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    final t = Theme.of(context).textTheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (os.prioridade != null) ...[
          CampoChip(os.prioridade!, tom: CampoTom.erro),
          const SizedBox(height: 6),
        ],
        Row(
          children: [
            Icon(Icons.build_outlined, size: 16, color: c.textoMudo),
            const SizedBox(width: 6),
            Expanded(
              child: Text(
                os.servico,
                style: t.bodyMedium?.copyWith(color: c.textoMudo),
              ),
            ),
          ],
        ),
        const SizedBox(height: 4),
        Text(
          os.cliente,
          style: t.titleMedium?.copyWith(fontWeight: FontWeight.w700),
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
    return CampoCartao(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(rotulo, style: Theme.of(context).textTheme.titleLarge),
          if (distancia.isNotEmpty) Text(distancia),
          Align(
            alignment: Alignment.centerRight,
            child: botao ?? BotaoAbrirGps(onPressed: onAbrirGps),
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
