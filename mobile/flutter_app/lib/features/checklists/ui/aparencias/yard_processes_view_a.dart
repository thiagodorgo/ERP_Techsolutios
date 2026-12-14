import 'package:flutter/material.dart';

import '../../../../shared/theme/erp_mobile_theme.dart';
import '../../../../shared/ui/erp_scaffold.dart';
import '../../../../shared/ui/mobile_kit.dart';
import '../../domain/yard_process_models.dart';
import '../yard_processes_screen.dart';

/// B-LEG-M02-03c — opção A, "Lista de cartões das custódias" (maquete
/// `entradaA`): um cartão por veículo sob custódia, placa em destaque, tipo
/// (que escolhe o formulário), entrada e situação. Cartão inteiro tocável
/// (44 px ou mais), sem botão dentro. Só desenha; tudo chega em [props].
class YardProcessesViewA extends StatelessWidget {
  const YardProcessesViewA({required this.props, super.key});

  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final p = props;
    return ErpScaffold(
      key: const Key('aparencia-vistoria-patio-A'),
      showAppBar: false,
      body: Column(
        children: [
          YardProcessesHeader(onBack: p.onBack, onRefresh: p.onRefresh),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
              children: [
                YardSearchField(value: p.search, onChanged: p.onSearch),
                YardAvisos(props: p),
                YardSectionTitle(text: 'Custódias do pátio', count: p.total),
                if (p.items.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 24),
                    child: Text(
                      'Nenhuma placa encontrada neste aparelho.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: ErpMobileTheme.inkMuted),
                    ),
                  ),
                for (final item in p.items)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _YardCardA(item: item, props: p),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _YardCardA extends StatelessWidget {
  const _YardCardA({required this.item, required this.props});

  final YardProcessItem item;
  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final canCreate = props.canCreate;
    return Material(
      color: Colors.white,
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        key: Key('yard-card-${item.processId}'),
        onTap: canCreate ? () => props.onVistoriar(item.processId) : null,
        borderRadius: BorderRadius.circular(14),
        child: Container(
          constraints: const BoxConstraints(minHeight: 44),
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: ErpMobileTheme.cardBorder),
          ),
          child: Row(
            children: [
              Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(
                  color: const Color(0xFFF1F5F9),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Icon(item.typeIcon, size: 22, color: ErpMobileTheme.ink),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            item.plateLabel,
                            style: const TextStyle(
                              fontSize: 16,
                              fontWeight: FontWeight.w800,
                              color: ErpMobileTheme.ink,
                            ),
                          ),
                        ),
                        MobilePill(
                          label: item.situationLabel,
                          tone: item.situationTone,
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '${item.typeLabel} · ${item.formLabel}',
                      style: const TextStyle(
                        fontSize: 13,
                        color: ErpMobileTheme.inkMuted,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${item.enteredLabel(props.now)} · ${item.yardLabel}',
                      style: const TextStyle(
                        fontSize: 12,
                        color: ErpMobileTheme.inkFaint,
                      ),
                    ),
                  ],
                ),
              ),
              if (canCreate)
                const Icon(
                  Icons.chevron_right,
                  size: 18,
                  color: ErpMobileTheme.inkFaint,
                ),
            ],
          ),
        ),
      ),
    );
  }
}
