import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../data/registry_options_remote_api.dart';
import '../data/work_order_repository.dart';
import '../domain/registry_options.dart';
import '../domain/work_order_models.dart';

/// D1 (seleção viatura/equipe): seção "Viatura e equipe" na OS.
///
/// Dois seletores (viatura/equipe) alimentados pelas listas de cadastro. Ao
/// confirmar, chama [WorkOrderRepository.assignRegistry] — que salva local
/// (otimista, syncStatus pending) e enfileira `work_order.assign`.
///
/// O envio leva SÓ o campo que a pessoa mudou. O servidor trata campo ausente
/// como "não mexer"; reenviar o valor de quando a tela abriu desfaria uma troca
/// feita lá nesse meio-tempo.
///
/// Se a OS não tem operador atribuído, os seletores ficam desabilitados com uma
/// orientação. Tudo funciona offline: a ação vai para a fila e sincroniza depois.
class RegistryAssignmentSection extends ConsumerStatefulWidget {
  const RegistryAssignmentSection({
    required this.workOrder,
    this.canAssign = true,
    super.key,
  });

  final WorkOrder workOrder;
  final bool canAssign;

  @override
  ConsumerState<RegistryAssignmentSection> createState() =>
      _RegistryAssignmentSectionState();
}

class _RegistryAssignmentSectionState
    extends ConsumerState<RegistryAssignmentSection> {
  String? _vehicleId;
  String? _teamId;

  /// O que a OS tem hoje neste aparelho: a escolha só conta como mudança quando
  /// é diferente daqui.
  String? _currentVehicleId;
  String? _currentTeamId;
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    _startFrom(widget.workOrder);
  }

  @override
  void didUpdateWidget(RegistryAssignmentSection oldWidget) {
    super.didUpdateWidget(oldWidget);
    final before = oldWidget.workOrder;
    final now = widget.workOrder;
    if (before.localId != now.localId || before.tenantId != now.tenantId) {
      _startFrom(now);
      return;
    }
    // A mesma OS veio atualizada: o campo em que ninguém mexeu acompanha o valor
    // novo; o que a pessoa já escolheu fica.
    final vehicleId = _emptyToNull(now.vehicleId);
    if (vehicleId != _emptyToNull(before.vehicleId)) {
      if (_vehicleId == _currentVehicleId) _vehicleId = vehicleId;
      _currentVehicleId = vehicleId;
    }
    final teamId = _emptyToNull(now.teamId);
    if (teamId != _emptyToNull(before.teamId)) {
      if (_teamId == _currentTeamId) _teamId = teamId;
      _currentTeamId = teamId;
    }
  }

  void _startFrom(WorkOrder workOrder) {
    _vehicleId = _currentVehicleId = _emptyToNull(workOrder.vehicleId);
    _teamId = _currentTeamId = _emptyToNull(workOrder.teamId);
  }

  bool get _hasOperator {
    final id = widget.workOrder.assignedUserId?.trim();
    return id != null && id.isNotEmpty;
  }

  static String? _emptyToNull(String? v) {
    final t = v?.trim();
    return t == null || t.isEmpty ? null : t;
  }

  static VehicleOption? _vehicleById(List<VehicleOption> list, String? id) {
    if (id == null) return null;
    for (final v in list) {
      if (v.id == id) return v;
    }
    return null;
  }

  static TeamOption? _teamById(List<TeamOption> list, String? id) {
    if (id == null) return null;
    for (final t in list) {
      if (t.id == id) return t;
    }
    return null;
  }

  /// Viatura a enviar: escolhida na lista e diferente da atual. Lista recusada
  /// ou que não carregou vem vazia, então o campo dela nunca vai no envio.
  VehicleOption? _changedVehicle(RegistryOptions options) =>
      _vehicleId == _currentVehicleId
      ? null
      : _vehicleById(options.vehicles, _vehicleId);

  TeamOption? _changedTeam(RegistryOptions options) =>
      _teamId == _currentTeamId ? null : _teamById(options.teams, _teamId);

  void _retry() => ref.invalidate(registryOptionsControllerProvider);

  Future<void> _save(RegistryOptions options) async {
    if (_saving) return;
    final vehicle = _changedVehicle(options);
    final team = _changedTeam(options);
    if (vehicle == null && team == null) return;
    final localId = widget.workOrder.localId;
    setState(() => _saving = true);
    try {
      final repo = ref.read(workOrderRepositoryProvider);
      // Campo nulo: o repositório omite a chave no envio (nunca manda null, que
      // apagaria o valor no servidor) e preserva o que a OS local já tinha.
      await repo.assignRegistry(
        localId,
        vehicleId: vehicle?.id,
        vehiclePlate: vehicle?.plate,
        teamId: team?.id,
        teamName: team?.name,
      );
      if (!mounted) return;
      // Salvo: o que foi enviado passa a ser o atual (o Salvar apaga de novo).
      if (widget.workOrder.localId == localId) {
        if (vehicle != null) _currentVehicleId = vehicle.id;
        if (team != null) _currentTeamId = team.id;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Atribuição atualizada. Aguardando sincronização.'),
        ),
      );
    } on StateError catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message)));
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    // Sem permissão de atribuição: a seção não aparece (o backend é a autoridade
    // final; a UI apenas esconde).
    if (!widget.canAssign) return const SizedBox.shrink();

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  Icons.local_shipping_outlined,
                  size: 18,
                  color: context.psCores.link,
                ),
                const SizedBox(width: 8),
                Text(
                  'Viatura e equipe',
                  style: Theme.of(context).textTheme.titleSmall,
                ),
              ],
            ),
            const SizedBox(height: 12),
            if (!_hasOperator)
              _OperatorRequiredHint()
            else
              _buildSelectors(context),
          ],
        ),
      ),
    );
  }

  Widget _buildSelectors(BuildContext context) {
    final optionsAsync = ref.watch(registryOptionsControllerProvider);
    return optionsAsync.when(
      loading: () => const Padding(
        key: Key('registry-assignment-loading'),
        padding: EdgeInsets.symmetric(vertical: 12),
        child: Center(child: CircularProgressIndicator.adaptive()),
      ),
      error: (_, _) => _buildForm(
        context,
        const RegistryOptions(
          vehicles: [],
          teams: [],
          vehiclesFailed: true,
          teamsFailed: true,
        ),
        reloading: optionsAsync.isLoading,
      ),
      data: (options) =>
          _buildForm(context, options, reloading: optionsAsync.isLoading),
    );
  }

  Widget _buildForm(
    BuildContext context,
    RegistryOptions options, {
    required bool reloading,
  }) {
    final hasCatalog =
        options.vehicles.isNotEmpty ||
        options.teams.isNotEmpty ||
        options.vehiclesDenied ||
        options.vehiclesFailed ||
        options.teamsFailed;

    // Garante que valores selecionados fora do catálogo atual não quebrem o
    // Dropdown (valor precisa existir entre os itens).
    final vehicleValue = _vehicleById(options.vehicles, _vehicleId)?.id;
    final teamValue = _teamById(options.teams, _teamId)?.id;

    if (!hasCatalog) {
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Nenhuma viatura ou equipe disponível para seleção no momento.',
            key: Key('registry-assignment-empty'),
            style: TextStyle(
              fontSize: PsLetra.corpo,
              color: context.psCores.textoMudo,
            ),
          ),
          if (widget.workOrder.vehiclePlate != null ||
              widget.workOrder.teamName != null) ...[
            const SizedBox(height: 10),
            _currentSelectionRow(),
          ],
        ],
      );
    }

    final canSave =
        !_saving &&
        (_changedVehicle(options) != null || _changedTeam(options) != null);

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (options.vehiclesDenied)
          Text(
            'Você não tem acesso às viaturas. '
            'Peça ao administrador da organização.',
            key: const Key('registry-assignment-vehicles-denied'),
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              color: context.psCores.textoMudo,
            ),
          )
        else if (options.vehiclesFailed)
          _ListLoadFailure(
            key: const Key('registry-assignment-vehicles-failed'),
            retryKey: const Key('registry-assignment-vehicles-retry'),
            message: 'A lista de viaturas não carregou.',
            onRetry: reloading ? null : _retry,
          )
        else
          DropdownButtonFormField<String>(
            key: const Key('registry-assignment-vehicle'),
            initialValue: vehicleValue,
            isExpanded: true,
            decoration: const InputDecoration(
              labelText: 'Viatura',
              prefixIcon: Icon(Icons.directions_car_outlined),
              border: OutlineInputBorder(),
            ),
            hint: const Text('Selecione a viatura'),
            items: [
              for (final v in options.vehicles)
                DropdownMenuItem<String>(value: v.id, child: Text(v.label)),
            ],
            onChanged: _saving
                ? null
                : (value) => setState(() => _vehicleId = value),
          ),
        const SizedBox(height: 12),
        if (options.teamsFailed)
          _ListLoadFailure(
            key: const Key('registry-assignment-teams-failed'),
            retryKey: const Key('registry-assignment-teams-retry'),
            message: 'A lista de equipes não carregou.',
            onRetry: reloading ? null : _retry,
          )
        else
          DropdownButtonFormField<String>(
            key: const Key('registry-assignment-team'),
            initialValue: teamValue,
            isExpanded: true,
            decoration: const InputDecoration(
              labelText: 'Equipe',
              prefixIcon: Icon(Icons.groups_outlined),
              border: OutlineInputBorder(),
            ),
            hint: const Text('Selecione a equipe'),
            items: [
              for (final t in options.teams)
                DropdownMenuItem<String>(value: t.id, child: Text(t.label)),
            ],
            onChanged: _saving
                ? null
                : (value) => setState(() => _teamId = value),
          ),
        const SizedBox(height: 14),
        SizedBox(
          width: double.infinity,
          child: FilledButton.icon(
            key: const Key('registry-assignment-save'),
            onPressed: canSave ? () => _save(options) : null,
            icon: _saving
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator.adaptive(strokeWidth: 2),
                  )
                : const Icon(Icons.check_outlined),
            label: const Text('Definir viatura e equipe'),
            style: FilledButton.styleFrom(
              minimumSize: const Size.fromHeight(48),
            ),
          ),
        ),
      ],
    );
  }

  Widget _currentSelectionRow() {
    final plate = widget.workOrder.vehiclePlate?.trim();
    final team = widget.workOrder.teamName?.trim();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (plate != null && plate.isNotEmpty)
          Text(
            'Viatura atual: $plate',
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              color: context.psCores.textoMudo,
            ),
          ),
        if (team != null && team.isNotEmpty)
          Text(
            'Equipe atual: $team',
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              color: context.psCores.textoMudo,
            ),
          ),
      ],
    );
  }
}

/// No lugar do seletor cuja lista não carregou: diz o que houve e deixa tentar
/// de novo. O valor da OS não muda.
class _ListLoadFailure extends StatelessWidget {
  const _ListLoadFailure({
    required this.message,
    required this.retryKey,
    required this.onRetry,
    super.key,
  });

  final String message;
  final Key retryKey;

  /// Nulo enquanto a nova busca está em andamento.
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          message,
          style: TextStyle(
            fontSize: PsLetra.corpo,
            color: context.psCores.textoMudo,
          ),
        ),
        TextButton.icon(
          key: retryKey,
          onPressed: onRetry,
          icon: const Icon(Icons.refresh, size: 18),
          label: Text(onRetry == null ? 'Carregando…' : 'Tentar de novo'),
          style: TextButton.styleFrom(
            minimumSize: const Size(48, 48),
            padding: const EdgeInsets.symmetric(horizontal: 8),
          ),
        ),
      ],
    );
  }
}

class _OperatorRequiredHint extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    // Tokens de tema (espelha SyncStatusBanner) — funciona em light/dark/alto contraste.
    return Container(
      key: const Key('registry-assignment-operator-hint'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: context.psCores.atencaoFundo,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: context.psCores.atencao),
      ),
      child: Row(
        children: [
          Icon(
            Icons.info_outline,
            size: 16,
            color: context.psCores.textoSobreEstado(context.psCores.atencao),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              'Atribua um operador antes de definir viatura/equipe.',
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                fontWeight: FontWeight.w600,
                color: context.psCores.textoSobreEstado(
                  context.psCores.atencao,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
