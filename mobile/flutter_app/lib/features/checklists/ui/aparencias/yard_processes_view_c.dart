import 'package:flutter/material.dart';

import '../../../../shared/theme/erp_mobile_theme.dart';
import '../../../../shared/ui/erp_scaffold.dart';
import '../../../../shared/ui/mobile_kit.dart';
import '../../domain/yard_process_models.dart';
import '../yard_processes_screen.dart';

/// B-LEG-M02-03c — opção C, "Blocos que filtram e linhas que abrem" (maquete
/// `entradaC` + E-EIX.2): quatro blocos clicáveis (a vistoriar, em andamento,
/// concluída — totais do servidor — e aguardando envio, conta do aparelho),
/// uma linha aberta por vez, e o botão "Vistoriar" no detalhe aberto. Só
/// desenha; tudo chega em [props].
class YardProcessesViewC extends StatelessWidget {
  const YardProcessesViewC({required this.props, super.key});

  final YardProcessesViewProps props;

  Color _colorFor(YardListBlock block) => switch (block) {
    YardListBlock.aVistoriar => ErpMobileTheme.warning,
    YardListBlock.emAndamento => ErpMobileTheme.info,
    YardListBlock.concluida => ErpMobileTheme.success,
    YardListBlock.aguardandoEnvio => ErpMobileTheme.purple,
  };

  IconData _iconFor(YardListBlock block) => switch (block) {
    YardListBlock.aVistoriar => Icons.radio_button_unchecked,
    YardListBlock.emAndamento => Icons.assignment_outlined,
    YardListBlock.concluida => Icons.check_circle_outline,
    YardListBlock.aguardandoEnvio => Icons.cloud_upload_outlined,
  };

  int _valueFor(YardListBlock block) => switch (block) {
    YardListBlock.aVistoriar =>
      props.totals[YardEntrySituation.aVistoriar] ?? 0,
    YardListBlock.emAndamento =>
      props.totals[YardEntrySituation.emAndamento] ?? 0,
    YardListBlock.concluida => props.totals[YardEntrySituation.concluida] ?? 0,
    YardListBlock.aguardandoEnvio => props.pendingCount,
  };

  @override
  Widget build(BuildContext context) {
    final p = props;
    return ErpScaffold(
      key: const Key('aparencia-vistoria-patio-C'),
      showAppBar: false,
      body: Column(
        children: [
          YardProcessesHeader(onBack: p.onBack, onRefresh: p.onRefresh),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
              children: [
                YardSearchField(value: p.search, onChanged: p.onSearch),
                const SizedBox(height: 12),
                Row(
                  children: [
                    for (final block in YardListBlock.values) ...[
                      Expanded(
                        child: MobileStatTile(
                          key: Key('yard-bloco-${block.name}'),
                          icon: _iconFor(block),
                          value: '${_valueFor(block)}',
                          label: block.label,
                          color: _colorFor(block),
                          selected: p.filtro == block,
                          onTap: () => p.onFilter(block),
                        ),
                      ),
                      if (block != YardListBlock.values.last)
                        const SizedBox(width: 8),
                    ],
                  ],
                ),
                if (p.filtro != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Row(
                      children: [
                        Expanded(
                          child: Text(
                            'Filtro: ${p.filtro!.label}',
                            style: const TextStyle(
                              fontSize: 13,
                              color: ErpMobileTheme.inkMuted,
                            ),
                          ),
                        ),
                        TextButton(
                          onPressed: () => p.onFilter(p.filtro!),
                          child: const Text('Limpar'),
                        ),
                      ],
                    ),
                  ),
                YardAvisos(props: p),
                YardSectionTitle(
                  text: 'Custódias do pátio',
                  count: p.items.length,
                ),
                if (p.items.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 24),
                    child: Text(
                      'Nenhuma placa encontrada neste aparelho.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: ErpMobileTheme.inkMuted),
                    ),
                  ),
                for (final item in p.items) ...[
                  _YardRowC(item: item, props: p),
                  if (p.aberta == item.processId)
                    _YardDetailC(item: item, props: p),
                ],
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _YardRowC extends StatelessWidget {
  const _YardRowC({required this.item, required this.props});

  final YardProcessItem item;
  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final aberta = props.aberta == item.processId;
    return Material(
      color: Colors.white,
      child: InkWell(
        key: Key('yard-linha-${item.processId}'),
        onTap: () => props.onToggle(item.processId),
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
                  '${item.typeLabel} · ${item.enteredLabel(props.now)}',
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
                Icon(
                  aberta ? Icons.expand_less : Icons.chevron_right,
                  size: 16,
                  color: ErpMobileTheme.inkFaint,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _YardDetailC extends StatelessWidget {
  const _YardDetailC({required this.item, required this.props});

  final YardProcessItem item;
  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final p = props;
    return Container(
      key: Key('yard-detalhe-${item.processId}'),
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
      decoration: const BoxDecoration(
        color: Color(0xFFF8FAFC),
        border: Border(
          left: BorderSide(color: ErpMobileTheme.cardBorder),
          right: BorderSide(color: ErpMobileTheme.cardBorder),
          bottom: BorderSide(color: ErpMobileTheme.cardBorder),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 16,
            runSpacing: 8,
            children: [
              _YardKv('Formulário', item.typeLabel),
              _YardKv('Entrada', item.enteredLabel(p.now)),
              _YardKv('Pátio', item.yardLabel),
              _YardKv('Setor', item.branchLabel),
              _YardKv('UOP', item.uopLabel),
              _YardKv('Vistoria', item.situationLabel),
            ],
          ),
          if (p.canCreate) ...[
            const SizedBox(height: 12),
            SizedBox(
              height: 44,
              child: FilledButton(
                key: Key('yard-vistoriar-${item.processId}'),
                onPressed: p.preparing
                    ? null
                    : () => p.onVistoriar(item.processId),
                style: FilledButton.styleFrom(
                  backgroundColor: ErpMobileTheme.primary,
                ),
                child: p.preparing
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Vistoriar'),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _YardKv extends StatelessWidget {
  const _YardKv(this.label, this.value);

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Text(
          label,
          style: const TextStyle(fontSize: 11, color: ErpMobileTheme.inkFaint),
        ),
        Text(
          value,
          style: const TextStyle(
            fontSize: 13,
            fontWeight: FontWeight.w600,
            color: ErpMobileTheme.ink,
          ),
        ),
      ],
    );
  }
}
