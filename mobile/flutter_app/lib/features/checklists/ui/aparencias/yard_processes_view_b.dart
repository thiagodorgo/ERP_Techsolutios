import 'package:flutter/material.dart';

import '../../../../shared/theme/erp_mobile_theme.dart';
import '../../../../shared/ui/erp_scaffold.dart';
import '../../../../shared/ui/mobile_kit.dart';
import '../../domain/yard_process_models.dart';
import '../yard_processes_screen.dart';

/// B-LEG-M02-03c — opção B, "Busca pela placa em destaque, com etapas"
/// (maquete `entradaB`): a pergunta "qual veículo?", o campo da placa no topo
/// e as três etapas da vistoria visíveis desde o início; abaixo, linhas de uma
/// altura. Só desenha; tudo chega em [props].
class YardProcessesViewB extends StatelessWidget {
  const YardProcessesViewB({required this.props, super.key});

  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final p = props;
    return ErpScaffold(
      key: const Key('aparencia-vistoria-patio-B'),
      showAppBar: false,
      body: Column(
        children: [
          YardProcessesHeader(onBack: p.onBack, onRefresh: p.onRefresh),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
              children: [
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(14),
                    border: Border.all(color: ErpMobileTheme.cardBorder),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const MobileShortSteps(
                        labels: ['Veículo', 'Itens', 'Assinaturas'],
                        current: 0,
                      ),
                      const SizedBox(height: 14),
                      const Text(
                        'Qual veículo você vai vistoriar?',
                        style: TextStyle(
                          fontSize: 17,
                          fontWeight: FontWeight.w800,
                          color: ErpMobileTheme.ink,
                        ),
                      ),
                      const SizedBox(height: 4),
                      const Text(
                        'O tipo do veículo escolhe o formulário: carro, moto, '
                        'caminhão ou reboque.',
                        style: TextStyle(
                          fontSize: 13,
                          color: ErpMobileTheme.inkMuted,
                        ),
                      ),
                      const SizedBox(height: 12),
                      YardSearchField(
                        value: p.search,
                        onChanged: p.onSearch,
                        grande: true,
                      ),
                    ],
                  ),
                ),
                YardAvisos(props: p),
                YardSectionTitle(text: 'Entradas sem vistoria', count: p.total),
                if (p.items.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 24),
                    child: Text(
                      'Nenhuma placa encontrada neste aparelho.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: ErpMobileTheme.inkMuted),
                    ),
                  ),
                for (final item in p.items) _YardRowB(item: item, props: p),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _YardRowB extends StatelessWidget {
  const _YardRowB({required this.item, required this.props});

  final YardProcessItem item;
  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final canCreate = props.canCreate;
    return Material(
      color: Colors.white,
      child: InkWell(
        key: Key('yard-row-${item.processId}'),
        onTap: canCreate ? () => props.onVistoriar(item.processId) : null,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 44),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            child: Row(
              children: [
                Icon(item.typeIcon, size: 18, color: ErpMobileTheme.ink),
                const SizedBox(width: 10),
                Expanded(
                  child: Text(
                    item.plateLabel,
                    style: const TextStyle(
                      fontSize: 15,
                      fontWeight: FontWeight.w800,
                      color: ErpMobileTheme.ink,
                    ),
                  ),
                ),
                Text(
                  item.enteredLabel(props.now),
                  style: const TextStyle(
                    fontSize: 12,
                    color: ErpMobileTheme.inkFaint,
                  ),
                ),
                const SizedBox(width: 8),
                MobilePill(
                  label: item.situationLabel,
                  tone: item.situationTone,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}
