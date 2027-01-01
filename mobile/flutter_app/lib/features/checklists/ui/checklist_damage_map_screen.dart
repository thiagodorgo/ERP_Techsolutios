import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../data/checklist_repository.dart';
import '../domain/checklist_models.dart';
import 'vehicle_asset_helper.dart';

class ChecklistDamageMapScreen extends ConsumerStatefulWidget {
  const ChecklistDamageMapScreen({
    required this.checklistId,
    required this.runId,
    required this.componentId,
    this.vehicleType = 'sedan',
    super.key,
  });

  final String checklistId;
  final String runId;
  final String vehicleType;

  /// Id do campo de mapa de danos (component_id que o backend EXIGE no marcador).
  /// Obrigatório (não-opcional): sem ele o marcador seria rejeitado (400) e
  /// perderia-se em silêncio. Pode chegar vazio via deep-link — a tela então
  /// bloqueia o registro e avisa (ver [_addMarker]).
  final String? componentId;

  @override
  ConsumerState<ChecklistDamageMapScreen> createState() =>
      _ChecklistDamageMapScreenState();
}

class _ChecklistDamageMapScreenState
    extends ConsumerState<ChecklistDamageMapScreen> {
  List<MobileChecklistMarker> _markers = [];
  bool _loading = true;
  String _activeView = 'left';

  @override
  void initState() {
    super.initState();
    _loadMarkers();
  }

  Future<void> _loadMarkers() async {
    final repo = ref.read(checklistRepositoryProvider);
    final markers = await repo.getMarkers(widget.runId);
    if (mounted) {
      setState(() {
        _markers = markers;
        _loading = false;
      });
    }
  }

  Future<void> _addMarker() async {
    // FAIL-SAFE (junta PR-B): o backend exige component_id. Sem ele o marcador
    // seria rejeitado e sumiria — bloqueia ANTES de abrir o diálogo e avisa.
    final componentId = widget.componentId?.trim();
    if (componentId == null || componentId.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Abra as avarias pela vistoria.')),
      );
      return;
    }

    final result = await showModalBottomSheet<_MarkerInput>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (ctx) => _AddMarkerSheet(view: _activeView),
    );
    if (result == null || !mounted) return;

    final repo = ref.read(checklistRepositoryProvider);
    final marker = await repo.addMarker(
      runId: widget.runId,
      type: result.type,
      fieldId: componentId,
      label: result.label,
      // O servidor guarda `description ?? position_label ?? label`: o tipo e o
      // lado precisam ir na descrição.
      description: result.description,
      positionLabel: result.positionLabel,
    );
    setState(() => _markers = [..._markers, marker]);
  }

  @override
  Widget build(BuildContext context) {
    return ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          MobileScreenHeader(
            title: 'Marcar avarias',
            onBack: () => Navigator.of(context).maybePop(),
          ),
          Expanded(
            child: _loading
                ? const Center(child: CircularProgressIndicator())
                : Column(
                    children: [
                      _VehicleViewSelector(
                        vehicleType: widget.vehicleType,
                        activeView: _activeView,
                        onViewChanged: (v) => setState(() => _activeView = v),
                      ),
                      _VehicleImage(
                        vehicleType: widget.vehicleType,
                        view: _activeView,
                      ),
                      Expanded(
                        child: _markers.isEmpty
                            ? const Center(
                                child: Text('Nenhuma avaria marcada'),
                              )
                            : ListView.separated(
                                padding: const EdgeInsets.all(16),
                                itemCount: _markers.length,
                                separatorBuilder: (_, _) =>
                                    const SizedBox(height: 8),
                                itemBuilder: (_, i) =>
                                    _MarkerCard(marker: _markers[i]),
                              ),
                      ),
                      SafeArea(
                        top: false,
                        child: Padding(
                          padding: const EdgeInsets.all(16),
                          child: SizedBox(
                            width: double.infinity,
                            height: 56,
                            child: FilledButton.icon(
                              onPressed: _addMarker,
                              icon: const Icon(Icons.add),
                              label: const Text('Marcar avaria'),
                            ),
                          ),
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

// ---------------------------------------------------------------------------
// Vehicle view selector (4 thumbnails)
// ---------------------------------------------------------------------------

class _VehicleViewSelector extends StatelessWidget {
  const _VehicleViewSelector({
    required this.vehicleType,
    required this.activeView,
    required this.onViewChanged,
  });

  final String vehicleType;
  final String activeView;
  final void Function(String) onViewChanged;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      // Quebra a linha em vez de cortar: com a letra do aparelho aumentada, as
      // quatro vistas não cabem lado a lado.
      child: Wrap(
        alignment: WrapAlignment.spaceEvenly,
        spacing: 4,
        runSpacing: 8,
        children: VehicleAssetHelper.views.map((view) {
          final selected = activeView == view;
          return GestureDetector(
            onTap: () => onViewChanged(view),
            child: AnimatedContainer(
              duration: const Duration(milliseconds: 150),
              padding: const EdgeInsets.all(4),
              decoration: BoxDecoration(
                border: Border.all(
                  color: selected
                      ? Theme.of(context).colorScheme.primary
                      : context.psCores.borda,
                  width: selected ? 2 : 1,
                ),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Column(
                children: [
                  SizedBox(
                    width: 52,
                    height: 38,
                    child: FundoDoDesenho(
                      child: Image.asset(
                        VehicleAssetHelper.assetPath(vehicleType, view),
                        fit: BoxFit.contain,
                        errorBuilder: (_, _, _) => Icon(
                          Icons.directions_car_outlined,
                          color: context.psCores.textoMudo,
                          size: 20,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    VehicleAssetHelper.viewLabels[view] ?? view,
                    style: TextStyle(
                      fontSize: PsLetra.legenda,
                      color: selected
                          ? Theme.of(context).colorScheme.primary
                          : context.psCores.textoMudo,
                      fontWeight: selected
                          ? FontWeight.w700
                          : FontWeight.normal,
                    ),
                  ),
                ],
              ),
            ),
          );
        }).toList(),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Vehicle image (main view)
// ---------------------------------------------------------------------------

class _VehicleImage extends StatelessWidget {
  const _VehicleImage({required this.vehicleType, required this.view});

  final String vehicleType;
  final String view;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: FundoDoDesenho(
          child: Image.asset(
            VehicleAssetHelper.assetPath(vehicleType, view),
            width: double.infinity,
            height: 120,
            fit: BoxFit.contain,
            errorBuilder: (_, _, _) => Container(
              height: 120,
              color: Theme.of(context).colorScheme.surfaceContainerHighest,
              child: Center(
                child: Icon(
                  Icons.directions_car_outlined,
                  size: 48,
                  color: Theme.of(context).colorScheme.outline,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Marker card
// ---------------------------------------------------------------------------

class _MarkerCard extends StatelessWidget {
  const _MarkerCard({required this.marker});

  final MobileChecklistMarker marker;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: ListTile(
        leading: const Icon(Icons.warning_amber_outlined),
        title: Text(marker.label ?? marker.type),
        subtitle: marker.description != null ? Text(marker.description!) : null,
        trailing: marker.positionLabel != null
            ? Chip(label: Text(marker.positionLabel!))
            : null,
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Folha "Que avaria é essa?"
// ---------------------------------------------------------------------------

class _MarkerInput {
  const _MarkerInput({
    required this.type,
    required this.label,
    required this.description,
    required this.positionLabel,
  });

  final String type;
  final String label;
  final String description;
  final String positionLabel;
}

/// Como o lado vai na descrição, por vista.
const _ladoPorVista = {
  'left': 'lado esquerdo',
  'right': 'lado direito',
  'front': 'frente',
  'back': 'traseira',
};

class _AddMarkerSheet extends StatefulWidget {
  const _AddMarkerSheet({required this.view});

  final String view;

  @override
  State<_AddMarkerSheet> createState() => _AddMarkerSheetState();
}

class _AddMarkerSheetState extends State<_AddMarkerSheet> {
  final _detalheCtrl = TextEditingController();

  @override
  void dispose() {
    _detalheCtrl.dispose();
    super.dispose();
  }

  void _marcar(String tipo) {
    final detalhe = _detalheCtrl.text.trim();
    final base = '$tipo, ${_ladoPorVista[widget.view] ?? widget.view}';
    Navigator.of(context).pop(
      _MarkerInput(
        type: 'damage',
        label: tipo,
        description: detalhe.isEmpty ? base : '$base: $detalhe',
        positionLabel:
            VehicleAssetHelper.viewLabels[widget.view] ?? widget.view,
      ),
    );
  }

  Widget _botaoTipo(BuildContext context, String tipo, PillTone tom) {
    final (fundo, frente) = MobilePill.colorsFor(tom, context.psCores);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 4),
      child: FilledButton(
        style: FilledButton.styleFrom(
          minimumSize: const Size.fromHeight(48),
          padding: const EdgeInsets.symmetric(horizontal: 4),
          backgroundColor: fundo,
          foregroundColor: frente,
          // No escuro e no alto contraste o fundo some: a borda mostra o botão.
          side: BorderSide(color: frente),
        ),
        onPressed: () => _marcar(tipo),
        child: Text(tipo, textAlign: TextAlign.center),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final c = context.psCores;
    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        16,
        0,
        16,
        16 + MediaQuery.viewInsetsOf(context).bottom,
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text('Avaria', style: Theme.of(context).textTheme.titleLarge),
          Text(
            '${VehicleAssetHelper.viewLabels[widget.view] ?? widget.view} '
            'do veículo',
            style: TextStyle(color: c.textoMudo),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _detalheCtrl,
            decoration: const InputDecoration(
              labelText: 'Detalhe (opcional)',
              border: OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 12),
          Row(
            children: [
              for (final (tipo, tom) in const [
                ('Amassado', PillTone.danger),
                ('Risco', PillTone.warning),
                ('Quebrado', PillTone.purple),
              ])
                Expanded(child: _botaoTipo(context, tipo, tom)),
            ],
          ),
          const SizedBox(height: 8),
          TextButton(
            onPressed: () => Navigator.of(context).pop(),
            child: const Text('Voltar'),
          ),
        ],
      ),
    );
  }
}
