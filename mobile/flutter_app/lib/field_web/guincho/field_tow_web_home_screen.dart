import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/network/connectivity_repository.dart';

import '../../features/checklists/data/checklist_remote_api.dart';
import '../../features/checklists/domain/checklist_models.dart';
import '../../features/checklists/ui/checklist_partes.dart';
import '../../features/work_orders/domain/field_dispatch_models.dart';
import '../../features/work_orders/domain/tow_intake_draft.dart';
import '../../features/work_orders/domain/work_order_models.dart';
import '../../features/work_orders/ui/abrir_no_gps_simples.dart';
import '../../features/work_orders/ui/tow_intake_form.dart';
import '../../shared/theme/ps_cores.dart';
import '../../shared/ui/pending_work.dart';
import '../../shared/ui/session_list_refresh.dart';
import 'field_tow_web_api.dart';
import 'field_tow_web_inspection_screen.dart';

export 'field_tow_web_api.dart';

/// The field shell injects its memory-only session and authenticated Dio.
/// A missing injection stays closed; importing native auth would pull in Drift.
final fieldTowWebApiProvider = Provider.autoDispose<FieldTowWebApi?>(
  (ref) => null,
);

String fieldTowWebSafeError(Object error) => error is FieldTowWebError
    ? error.message
    : 'Não foi possível confirmar. Confira sua conexão e atualize.';

/// Mounted inside the field web shell. This screen never starts mobile sync.
class FieldTowWebHomeScreen extends ConsumerWidget {
  const FieldTowWebHomeScreen({this.api, super.key});
  final FieldTowWebApi? api;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final api = this.api ?? ref.watch(fieldTowWebApiProvider);
    if (api == null || !api.allowed) {
      return const Scaffold(
        body: Center(child: Text('Sem acesso à operação de guincho.')),
      );
    }
    // Replacing the session disposes every form and all transient photo data.
    return _TowHome(key: ObjectKey(api), api: api);
  }
}

class _TowHome extends StatefulWidget {
  const _TowHome({required this.api, super.key});
  final FieldTowWebApi api;
  @override
  State<_TowHome> createState() => _TowHomeState();
}

class _TowHomeState extends State<_TowHome> with PendingWorkState<_TowHome> {
  List<WorkOrder> _orders = [];
  List<FieldDispatchSummary> _dispatches = [];
  List<RemoteChecklistRun> _runs = [];
  WorkOrder? _selected;
  bool _loading = true;
  bool _busy = false;
  bool _intake = false;
  String? _error;
  String? _confirmation;
  StreamSubscription<NetworkStatus>? _networkSubscription;
  bool _offline = false;
  final _drafts = <String, TowIntakeDraft>{};
  TowIntakeDraft get _draft =>
      _drafts[_selected?.serverId] ?? const TowIntakeDraft.empty();
  @override
  bool get hasPendingWork => _drafts.isNotEmpty;
  late final SessionListRefresh _refresh;

  @override
  void initState() {
    super.initState();
    _refresh = SessionListRefresh(_refreshList);
    widget.api.connectivity.fetchCurrent().then(_networkChanged);
    _networkSubscription = widget.api.connectivity.statusStream.listen(
      _networkChanged,
    );
    _load();
  }

  void _networkChanged(NetworkStatus status) {
    if (!mounted) return;
    final online = status == NetworkStatus.online;
    setState(() => _offline = !online);
    _refresh.setOnline(online);
  }

  @override
  void dispose() {
    _refresh.dispose();
    _networkSubscription?.cancel();
    super.dispose();
  }

  Future<void> _refreshList() async {
    if (_loading || _busy || !mounted) return;
    try {
      final orders = await widget.api.orders();
      final dispatches = widget.api.canReadDispatch
          ? await widget.api.dispatches()
          : <FieldDispatchSummary>[];
      if (!mounted) return;
      setState(() {
        _orders = orders;
        _dispatches = dispatches;
      });
    } catch (error) {
      if (mounted) setState(() => _error = fieldTowWebSafeError(error));
    }
  }

  Future<void> _load({String? id}) async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final orders = await widget.api.orders();
      final dispatches = widget.api.canReadDispatch
          ? await widget.api.dispatches()
          : <FieldDispatchSummary>[];
      final order = id == null ? null : await widget.api.order(id);
      final runs = order == null || !widget.api.canReadInspection
          ? <RemoteChecklistRun>[]
          : await widget.api.runs(id!);
      if (!mounted) return;
      setState(() {
        _orders = orders;
        _dispatches = dispatches;
        _selected = order;
        _runs = runs;
      });
    } catch (e) {
      if (mounted) setState(() => _error = fieldTowWebSafeError(e));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _send(
    Future<void> Function() send, {
    String? id,
    String message = 'Confirmado pelo servidor.',
  }) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
      _confirmation = null;
    });
    try {
      await send();
      if (!mounted) return;
      setState(() => _confirmation = message);
      await _load(id: id);
    } catch (e) {
      if (mounted) setState(() => _error = fieldTowWebSafeError(e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _decide(FieldDispatchSummary dispatch, bool accept) async {
    if (_busy) return;
    final reason = accept
        ? ''
        : await _ask('Recusar OS', 'Motivo da recusa', maxLength: 500);
    if (reason == null || !mounted) return;
    await _send(
      () => widget.api.decide(dispatch, accept, reason),
      message: accept
          ? 'OS aceita pelo servidor.'
          : 'Recusa confirmada pelo servidor.',
    );
  }

  Future<String?> _ask(String title, String label, {int? maxLength}) =>
      showDialog<String>(
        context: context,
        builder: (_) =>
            _TowTextDialog(title: title, label: label, maxLength: maxLength),
      );

  Future<void> _status(WorkOrder order, WorkOrderStatus next) async {
    String? tail;
    if (next == WorkOrderStatus.arrived &&
        order.checkinMode != CheckinMode.exempt) {
      // A placa fica à vista; só os 2 finais são asteriscos.
      final plate = order.attendedVehiclePlateMasked;
      tail = await _ask(
        plate == null ? 'Confirmar chegada' : 'Confirmar chegada · $plate',
        'Dois últimos caracteres da placa',
        maxLength: 2,
      );
      if (tail == null || !mounted) return;
    }
    await _send(
      () => widget.api.changeStatus(order, next, tail: tail),
      id: order.serverId,
    );
  }

  Future<void> _inspect(RemoteChecklistRun run) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => FieldTowWebInspectionScreen(api: widget.api, run: run),
      ),
    );
    if (mounted) await _load(id: _selected?.serverId);
  }

  @override
  Widget build(BuildContext context) {
    final order = _selected;
    final locked = _busy || _loading;
    final screen = Scaffold(
      appBar: AppBar(
        title: Text(order == null ? 'Minhas OS' : order.code),
        leading: order == null
            ? null
            : BackButton(
                onPressed: locked
                    ? null
                    : () {
                        setState(() {
                          _selected = null;
                          _intake = false;
                          _confirmation = null;
                        });
                      },
              ),
        actions: [
          IconButton(
            tooltip: 'Atualizar',
            onPressed: locked ? null : () => _load(id: order?.serverId),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: Center(
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 880),
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              if (_loading) const LinearProgressIndicator(),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 12),
                  child: Text(
                    _error!,
                    key: const Key('tow-web-error'),
                    style: TextStyle(color: context.psCores.erro),
                  ),
                ),
              if (_confirmation != null)
                Text(_confirmation!, key: const Key('tow-web-confirmed')),
              if (_offline)
                const Text(
                  'Sem internet. Os envios estão indisponíveis; nada será guardado para envio posterior.',
                ),
              if (order == null) ...[
                for (final dispatch in _dispatches.where(
                  (d) => d.awaitsDecision,
                ))
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Text(
                            'OS recebida · ${_orders.where((o) => o.serverId == dispatch.workOrderId).firstOrNull?.code ?? 'Abra os detalhes abaixo'}',
                          ),
                          if (dispatch.observation != null)
                            Text(dispatch.observation!),
                          if (widget.api.canDecide &&
                              dispatch.operatorUserId ==
                                  widget.api.session.user.userId)
                            Wrap(
                              spacing: 12,
                              children: [
                                FilledButton(
                                  onPressed: locked
                                      ? null
                                      : () => _decide(dispatch, true),
                                  child: const Text('Aceitar OS'),
                                ),
                                OutlinedButton(
                                  onPressed: locked
                                      ? null
                                      : () => _decide(dispatch, false),
                                  child: const Text('Recusar OS'),
                                ),
                              ],
                            ),
                        ],
                      ),
                    ),
                  ),
                if (!_loading && _orders.isEmpty)
                  const Padding(
                    padding: EdgeInsets.all(24),
                    child: Text('Nenhuma OS atribuída a você.'),
                  ),
                for (final item in _orders)
                  Card(
                    child: ListTile(
                      minVerticalPadding: 16,
                      title: Text(item.code),
                      subtitle: Text('${item.title}\n${item.status.label}'),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: locked
                          ? null
                          : () {
                              _intake = false;
                              _confirmation = null;
                              _load(id: item.serverId);
                            },
                    ),
                  ),
              ] else ...[
                Text(
                  order.title,
                  style: Theme.of(context).textTheme.titleLarge,
                ),
                Text(order.status.label),
                if (VistoriaVeiculoCard.temDados(
                  order.attendedVehiclePlateForDisplay,
                  order.attendedVehicleModel,
                  order.attendedVehicleColor,
                ))
                  VistoriaVeiculoCard(
                    placa: order.attendedVehiclePlateForDisplay,
                    modelo: order.attendedVehicleModel,
                    cor: order.attendedVehicleColor,
                  ),
                Text(order.serviceAddress),
                if (abrirGpsNoDetalhe(order.status))
                  AbrirNoGpsSimples(wo: order),
                if (widget.api.canExecute) ...[
                  if (order.status == WorkOrderStatus.dispatched)
                    FilledButton(
                      onPressed: locked
                          ? null
                          : () => _status(order, WorkOrderStatus.enRoute),
                      child: const Text('Saí para o local'),
                    ),
                  if (order.status == WorkOrderStatus.enRoute)
                    FilledButton(
                      onPressed: locked
                          ? null
                          : () => _status(order, WorkOrderStatus.arrived),
                      child: const Text('Cheguei ao local'),
                    ),
                  if (order.status == WorkOrderStatus.arrived)
                    FilledButton(
                      onPressed: locked
                          ? null
                          : () => _status(order, WorkOrderStatus.inService),
                      child: const Text('Iniciar atendimento'),
                    ),
                ],
                for (final run in _runs.where(
                  (r) =>
                      r.kind == MobileChecklistRunKind.collection ||
                      r.kind == MobileChecklistRunKind.delivery,
                ))
                  if (widget.api.canReadInspection)
                    OutlinedButton(
                      onPressed: locked ? null : () => _inspect(run),
                      child: Text(
                        'Vistoria de ${run.kind == MobileChecklistRunKind.collection ? 'coleta' : 'entrega'} · ${run.status ?? 'Em andamento'}',
                      ),
                    ),
                if (abrirGpsDaEntrega(
                  order,
                  coletaConcluida: _runs.any(
                    (r) =>
                        r.kind == MobileChecklistRunKind.collection &&
                        const {
                          'completed',
                          'completed_with_divergence',
                        }.contains(r.status),
                  ),
                )) ...[
                  AbrirNoGpsSimples(wo: order, entrega: true),
                  if (widget.api.canExecute)
                    OutlinedButton(
                      onPressed: locked
                          ? null
                          : () => _send(
                              () => widget.api.yardArrival(order),
                              id: order.serverId,
                            ),
                      child: const Text('Cheguei no pátio'),
                    ),
                ],
                if (widget.api.canComplete &&
                    order.status.canTransitionTo(
                      WorkOrderStatus.completed,
                    )) ...[
                  if (!_intake)
                    FilledButton(
                      onPressed: locked
                          ? null
                          : () => setState(() => _intake = true),
                      child: const Text('Concluir com a pré-entrada'),
                    ),
                  if (_intake)
                    TowIntakeForm(
                      embedded: true,
                      workOrderCode: order.code,
                      draft: _draft,
                      onChanged: (d) =>
                          setState(() => _drafts[order.serverId!] = d),
                      onSubmit: () => _send(
                        () async {
                          await widget.api.complete(order, _draft);
                          if (mounted) _drafts.remove(order.serverId);
                        },
                        id: order.serverId,
                        message:
                            'OS concluída e pré-entrada confirmada pelo servidor.',
                      ),
                      offline: false,
                      pendingSync: false,
                      busy: locked,
                    ),
                ],
              ],
              if (_busy)
                const Padding(
                  padding: EdgeInsets.all(12),
                  child: Text('Aguardando confirmação do servidor…'),
                ),
            ],
          ),
        ),
      ),
    );
    return protectPendingWork(screen);
  }
}

class _TowTextDialog extends StatefulWidget {
  const _TowTextDialog({
    required this.title,
    required this.label,
    this.maxLength,
  });
  final String title;
  final String label;
  final int? maxLength;
  @override
  State<_TowTextDialog> createState() => _TowTextDialogState();
}

class _TowTextDialogState extends State<_TowTextDialog>
    with PendingWorkState<_TowTextDialog> {
  @override
  bool get hasPendingWork => _controller.text.isNotEmpty;

  final _controller = TextEditingController();
  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => protectPendingWork(
    AlertDialog(
      constraints: const BoxConstraints(maxWidth: 600),
      title: Text(widget.title),
      content: SizedBox(
        width: 520,
        child: TextField(
          controller: _controller,
          autofocus: true,
          maxLength: widget.maxLength,
          decoration: InputDecoration(labelText: widget.label),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.maybePop(context),
          child: const Text('Voltar'),
        ),
        FilledButton(
          onPressed: () => Navigator.pop(context, _controller.text.trim()),
          child: const Text('Confirmar'),
        ),
      ],
    ),
    checkOnPop: true,
  );
}
