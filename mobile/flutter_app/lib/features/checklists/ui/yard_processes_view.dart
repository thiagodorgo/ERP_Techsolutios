import 'package:flutter/material.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../domain/yard_process_models.dart';
import 'yard_processes_screen.dart';

/// B-LEG-M02-03c — opção A, "Lista de cartões das custódias" (maquete
/// `entradaA`): um cartão por veículo sob custódia, placa em destaque, tipo
/// (que escolhe o formulário), entrada e situação. Cartão inteiro tocável
/// (44 px ou mais), sem botão dentro. Só desenha; tudo chega em [props].
class YardProcessesView extends StatelessWidget {
  const YardProcessesView({required this.props, this.onEntryPhotos, super.key});

  final YardProcessesViewProps props;

  /// "Fotos" da entrada do processo. Nulo: a pessoa não envia fotos.
  final ValueChanged<String>? onEntryPhotos;

  @override
  Widget build(BuildContext context) {
    final p = props;
    return ErpScaffold(
      key: const Key('vistoria-patio'),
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
                  Padding(
                    padding: EdgeInsets.symmetric(vertical: 24),
                    child: Text(
                      'Nenhuma placa encontrada neste aparelho.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: context.psCores.textoMudo),
                    ),
                  ),
                for (final item in p.items)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _YardCard(
                      item: item,
                      props: p,
                      onEntryPhotos: onEntryPhotos,
                    ),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _YardCard extends StatelessWidget {
  const _YardCard({
    required this.item,
    required this.props,
    required this.onEntryPhotos,
  });

  final YardProcessItem item;
  final ValueChanged<String>? onEntryPhotos;
  final YardProcessesViewProps props;

  @override
  Widget build(BuildContext context) {
    final canCreate = props.canCreate;
    final expanded = props.aberta == item.processId;
    final openPhotos = onEntryPhotos;
    return Material(
      color: context.psCores.superficie,
      borderRadius: BorderRadius.circular(14),
      child: InkWell(
        key: Key('yard-card-${item.processId}'),
        onTap: canCreate && !props.preparing
            ? () => props.onVistoriar(item.processId)
            : null,
        borderRadius: BorderRadius.circular(14),
        child: Container(
          constraints: const BoxConstraints(minHeight: 44),
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(14),
            border: Border.all(color: context.psCores.borda),
          ),
          child: Column(
            children: [
              Row(
                children: [
                  Container(
                    width: 40,
                    height: 40,
                    decoration: BoxDecoration(
                      color: context.psCores.superficie2,
                      borderRadius: BorderRadius.circular(10),
                    ),
                    child: Icon(
                      item.typeIcon,
                      size: 22,
                      color: context.psCores.texto,
                    ),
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
                                style: TextStyle(
                                  fontSize: PsLetra.tituloCartao,
                                  fontWeight: FontWeight.w800,
                                  color: context.psCores.texto,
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
                          style: TextStyle(
                            fontSize: PsLetra.rotulo,
                            color: context.psCores.textoMudo,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '${item.enteredLabel(props.now)} · ${item.yardLabel}',
                          style: TextStyle(
                            fontSize: PsLetra.legenda,
                            color: context.psCores.textoMudo,
                          ),
                        ),
                      ],
                    ),
                  ),
                  IconButton(
                    key: Key('yard-expand-${item.processId}'),
                    tooltip: expanded ? 'Recolher ações' : 'Mostrar ações',
                    onPressed: () => props.onToggle(item.processId),
                    icon: Icon(
                      expanded ? Icons.expand_less : Icons.expand_more,
                      size: 20,
                      color: context.psCores.textoMudo,
                    ),
                  ),
                ],
              ),
              if (expanded && (canCreate || props.canCharge)) ...[
                const SizedBox(height: 12),
                Row(
                  children: [
                    if (canCreate)
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: props.preparing
                              ? null
                              : () => props.onVistoriar(item.processId),
                          icon: const Icon(Icons.fact_check_outlined, size: 18),
                          label: const Text('Vistoriar'),
                        ),
                      ),
                    if (canCreate && props.canCharge) const SizedBox(width: 8),
                    if (props.canCharge && item.processId.trim().isNotEmpty)
                      Expanded(
                        child: FilledButton.icon(
                          key: Key('entry-charge-${item.processId}'),
                          onPressed: () => props.onEntryCharges(item),
                          style: FilledButton.styleFrom(
                            minimumSize: const Size.fromHeight(44),
                          ),
                          icon: const Icon(
                            Icons.receipt_long_outlined,
                            size: 18,
                          ),
                          label: const Text('Itens de cobrança'),
                        ),
                      ),
                  ],
                ),
              ],
              if (expanded && openPhotos != null) ...[
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  key: Key('entry-photos-${item.processId}'),
                  onPressed: () => openPhotos(item.processId),
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size.fromHeight(48),
                  ),
                  icon: const Icon(Icons.photo_camera_outlined, size: 18),
                  label: const Text('Fotos'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
