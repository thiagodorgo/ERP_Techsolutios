// B-APP-ACEITE-DESPACHO — "Aceite da OS": o técnico aceita ou recusa, com motivo, a OS que a central mandou.
//
// Referência aprovada: docs/claude-code-handoff/screen-refs/mobile/app-aceite-despacho.reference.html (390x812, três
// temas). Tela-modelo: a do portão de localização (cabeçalho, divisor, lista rolável, botão de 48 com cantos de 10 e
// barra fixa no rodapé). As cores saem do tema ativo (`Theme.of(context).colorScheme`), para os três temas pessoais.
//
// Nada aparece como aceito antes de a central confirmar: a resposta vai para a fila do aparelho e o estado da tela
// segue a fila (guardada → enviando → aceita/recusada/não aplicada).
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../core/bootstrap/app_entry_provider.dart';
import 'abrir_no_gps_button.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../data/field_dispatch_repository.dart';
import '../domain/field_dispatch_models.dart';
import '../data/work_order_repository.dart';
import '../domain/work_order_models.dart';

/// Dispara um passe de envio depois de guardar a resposta. Nos testes, um substituto sem rede.
final fieldDispatchSyncKickProvider = Provider<void Function()>(
  (ref) => () {
    unawaited(ref.read(autoSyncCoordinatorProvider.notifier).triggerManual());
  },
);

/// D-24 — a OS chegou sem os dados: busca a lista uma vez por despacho, para a
/// caixa e para a tela de aceite juntas.
final dispatchOrderFetcherProvider = Provider<DispatchOrderFetcher>(
  (ref) => DispatchOrderFetcher(ref.watch(workOrderRepositoryProvider)),
);

class DispatchOrderFetcher {
  DispatchOrderFetcher(this._orders);

  final WorkOrderRepository _orders;
  final _running = <String, Future<void>>{};
  final _asked = <String>{};

  /// A busca em curso deste despacho, ou `null` se ela já foi feita.
  Future<void>? fetch(String dispatchId) {
    if (!_orders.hasRemote) return null;
    if (!_asked.add(dispatchId)) return _running[dispatchId];
    // Com chaves: devolver o próprio `Future` aqui o faria esperar por si.
    return _running[dispatchId] = _pull().whenComplete(() {
      _running.remove(dispatchId);
    });
  }

  Future<void> _pull() async {
    // Uma busca começada antes de a OS chegar pode não trazê-la: espera e
    // busca de novo.
    while (_orders.isPulling) {
      final done = Completer<void>();
      void listen() {
        if (!_orders.isPulling && !done.isCompleted) done.complete();
      }

      _orders.addListener(listen);
      await done.future;
      _orders.removeListener(listen);
    }
    await _orders.refresh();
  }
}

/// O intervalo em que a tela relê a OS sozinha.
const fieldDispatchAutoRefresh = Duration(minutes: 15);

/// Ler e responder exige as duas permissões; sem elas a tela mostra "Acesso não permitido".
bool canDecideFieldDispatch(BootstrapSession? session) {
  if (session == null) return false;
  const resolver = PermissionResolver();
  return resolver.has(session.permissions, 'field_dispatch:read') &&
      resolver.has(session.permissions, 'field_dispatch:update');
}

class FieldDispatchDecisionScreen extends ConsumerStatefulWidget {
  const FieldDispatchDecisionScreen({
    required this.dispatchId,
    this.clock,
    super.key,
  });

  final String dispatchId;
  final DateTime Function()? clock;

  @override
  ConsumerState<FieldDispatchDecisionScreen> createState() =>
      _FieldDispatchDecisionScreenState();
}

class _FieldDispatchDecisionScreenState
    extends ConsumerState<FieldDispatchDecisionScreen> {
  FieldDispatchRepository? _currentRepo;
  String? _currentDispatchId;
  int _readGeneration = 0;
  Future<FieldDispatchView>? _future;
  FieldDispatchView? _last;
  DateTime? _loadedAt;
  bool _busy = false;
  String? _actionError;
  Timer? _timer;
  StreamSubscription<void>? _queueChanges;

  DateTime _now() => (widget.clock ?? DateTime.now)().toUtc();

  @override
  void initState() {
    super.initState();
    final queue = ref.read(syncQueueRepositoryProvider);
    if (queue is ObservableSyncQueue) {
      _queueChanges = (queue as ObservableSyncQueue).changes.listen(
        (_) => _reload(),
      );
    }
  }

  @override
  void dispose() {
    _timer?.cancel();
    _queueChanges?.cancel();
    super.dispose();
  }

  void _reload() {
    if (!mounted) return;
    setState(() {
      _readGeneration++;
      _future = null;
    });
  }

  void _bindDispatch(FieldDispatchRepository? repo) {
    if (identical(_currentRepo, repo) &&
        _currentDispatchId == widget.dispatchId) {
      return;
    }
    _currentRepo = repo;
    _currentDispatchId = widget.dispatchId;
    _readGeneration++;
    _future = null;
    _last = null;
    _loadedAt = null;
    _timer?.cancel();
    _timer = repo == null
        ? null
        : Timer.periodic(fieldDispatchAutoRefresh, (_) => _reload());
  }

  Future<FieldDispatchView> _load(FieldDispatchRepository repo) async {
    final generation = ++_readGeneration;
    final view = await repo.loadView(widget.dispatchId);
    if (mounted && generation == _readGeneration) {
      _last = view;
      _loadedAt = _now();
      if (view.dispatch?.trackingStatus ==
          FieldDispatchTrackingStatus.finished) {
        _timer?.cancel();
      }
      if (view.workOrder == null &&
          view.dispatch != null &&
          view.state != FieldDispatchViewState.gone) {
        unawaited(
          ref
              .read(dispatchOrderFetcherProvider)
              .fetch(view.dispatch!.id)
              ?.then((_) => _reload()),
        );
      }
    }
    return view;
  }

  Future<void> _decide(
    FieldDispatchRepository repo,
    FieldDispatchView view,
    FieldDispatchDecision decision, {
    String? reason,
  }) async {
    final dispatch = view.dispatch;
    if (dispatch == null || _busy) return;
    setState(() {
      _busy = true;
      _actionError = null;
    });
    try {
      await repo.decide(
        dispatch: dispatch,
        decision: decision,
        reasonText: reason,
      );
      ref.read(fieldDispatchSyncKickProvider)();
    } on FieldDispatchDecisionBlocked catch (error) {
      _actionError = error.message;
    } finally {
      if (mounted) {
        setState(() {
          _busy = false;
          _future = null;
        });
      }
    }
  }

  Future<void> _openDecline(
    FieldDispatchRepository repo,
    FieldDispatchView view,
  ) async {
    final reason = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => const FieldDispatchDeclineSheet(),
    );
    if (reason == null || !mounted) return;
    await _decide(repo, view, FieldDispatchDecision.decline, reason: reason);
  }

  @override
  Widget build(BuildContext context) {
    final allowed = canDecideFieldDispatch(
      ref
          .watch(bootstrapSessionProvider)
          .maybeWhen(data: (v) => v, orElse: () => null),
    );
    final repo = ref.watch(fieldDispatchRepositoryProvider);
    _bindDispatch(allowed ? repo : null);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;

    Widget page(FieldDispatchView? view, Widget body) {
      final cs = Theme.of(context).colorScheme;
      return Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          _Header(state: view?.state),
          Divider(height: 1, color: cs.outlineVariant),
          Expanded(child: body),
          if (view != null && repo != null)
            _Footer(
              view: view,
              busy: _busy,
              onAccept: () => _decide(repo, view, FieldDispatchDecision.accept),
              onDecline: () => _openDecline(repo, view),
            ),
        ],
      );
    }

    Widget decision(FieldDispatchView view) => page(
      view,
      _DecisionBody(
        view: view,
        offline: offline,
        loadedAt: _loadedAt,
        now: _now(),
        actionError: _actionError,
      ),
    );

    final Widget content;
    if (!allowed) {
      content = page(
        null,
        const _CenteredState(
          key: Key('dispatch-access-denied'),
          icon: Icons.lock_outline,
          title: 'Acesso não permitido',
          message:
              'Seu perfil não pode aceitar nem recusar OS. Fale com o '
              'administrador da sua organização.',
        ),
      );
    } else if (repo == null) {
      content = page(null, const _LoadingState());
    } else {
      _future ??= _load(repo);
      content = FutureBuilder<FieldDispatchView>(
        future: _future,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            final last = _last;
            return last == null
                ? page(null, const _LoadingState())
                : decision(last);
          }
          if (snapshot.hasError || snapshot.data == null) {
            return page(
              null,
              _CenteredState(
                key: const Key('dispatch-load-error'),
                icon: Icons.cloud_off_outlined,
                title: 'Não foi possível carregar a OS',
                message:
                    'Nenhuma resposta foi enviada. Confira a internet e tente '
                    'de novo.',
                actionLabel: 'Tentar de novo',
                onAction: _reload,
              ),
            );
          }
          return decision(snapshot.data!);
        },
      );
    }

    return Scaffold(
      backgroundColor: Theme.of(context).scaffoldBackgroundColor,
      body: SafeArea(child: content),
    );
  }
}

// ── Cabeçalho ────────────────────────────────────────────────────────────────

class _Header extends StatelessWidget {
  const _Header({required this.state});

  final FieldDispatchViewState? state;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final pill = state == null ? null : statePill(state!);
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 4, 16, 4),
      child: Row(
        children: [
          IconButton(
            key: const Key('dispatch-back'),
            tooltip: 'Voltar para as OS',
            constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
            icon: Icon(Icons.arrow_back, color: cs.onSurface),
            onPressed: () =>
                context.canPop() ? context.pop() : context.go('/work-orders'),
          ),
          const SizedBox(width: 4),
          Expanded(
            child: Text(
              'Aceite da OS',
              style: TextStyle(
                fontSize: PsLetra.tituloTela,
                fontWeight: FontWeight.w700,
                color: cs.onSurface,
              ),
            ),
          ),
          if (pill != null) DispatchPill(label: pill.$1, tone: pill.$2),
        ],
      ),
    );
  }
}

enum DispatchTone { warning, neutral, info, success, danger }

/// O rótulo e o tom do selo de cada estado (os mesmos da referência).
(String, DispatchTone)? statePill(FieldDispatchViewState state) =>
    switch (state) {
      FieldDispatchViewState.awaiting => ('Aguardando', DispatchTone.warning),
      FieldDispatchViewState.queued => ('Na fila', DispatchTone.neutral),
      FieldDispatchViewState.sending => ('Enviando', DispatchTone.info),
      FieldDispatchViewState.accepted => ('Aceita', DispatchTone.success),
      FieldDispatchViewState.declined => ('Recusada', DispatchTone.danger),
      FieldDispatchViewState.assignmentChangedPendingReview ||
      FieldDispatchViewState.notApplied => (
        'Não aplicada',
        DispatchTone.warning,
      ),
      FieldDispatchViewState.gone => null,
    };

Color _toneColor(ColorScheme cs, PsCores p, DispatchTone t) => switch (t) {
  DispatchTone.warning => p.atencao,
  DispatchTone.neutral => cs.onSurfaceVariant,
  DispatchTone.info => cs.primary,
  DispatchTone.success => p.sucesso,
  DispatchTone.danger => p.erro,
};

Color _toneBackground(ColorScheme cs, PsCores p, DispatchTone t) =>
    Color.alphaBlend(_toneColor(cs, p, t).withValues(alpha: 0.14), cs.surface);

class DispatchPill extends StatelessWidget {
  const DispatchPill({required this.label, required this.tone, super.key});

  final String label;
  final DispatchTone tone;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Container(
      key: Key('dispatch-pill-$label'),
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 3),
      decoration: BoxDecoration(
        color: _toneBackground(cs, context.psCores, tone),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: PsLetra.legenda,
          fontWeight: FontWeight.w700,
          color: cs.onSurface,
        ),
      ),
    );
  }
}

// ── Corpo ────────────────────────────────────────────────────────────────────

/// O título e o subtítulo do cartão de estado (textos da referência aprovada).
(String, String) stateTexts(FieldDispatchView view, {required DateTime now}) {
  final action = view.action;
  final dispatch = view.dispatch;
  final received = dispatch == null ? null : _hhmm(dispatch.createdAt);
  final actionAt = action == null ? null : _hhmm(action.createdAt);
  final processedAt = action?.processedAt == null
      ? null
      : _hhmm(action!.processedAt!);
  return switch (view.state) {
    FieldDispatchViewState.awaiting => (
      'Aguardando sua resposta',
      'Recebida às $received',
    ),
    FieldDispatchViewState.queued => (
      view.decision == FieldDispatchDecision.decline
          ? 'Recusa guardada neste aparelho'
          : 'Aceite guardado neste aparelho',
      'A enviar',
    ),
    FieldDispatchViewState.sending => ('Enviando sua resposta…', ''),
    FieldDispatchViewState.accepted => (
      'OS aceita às ${processedAt ?? actionAt ?? _hhmm(dispatch?.acceptedAt ?? now)}',
      '',
    ),
    FieldDispatchViewState.declined => (
      'OS recusada às ${processedAt ?? actionAt ?? '--:--'}',
      'Motivo enviado',
    ),
    FieldDispatchViewState.assignmentChangedPendingReview => (
      'Sua resposta não foi aplicada',
      'Esta OS passou para outra pessoa antes de o seu '
          '${view.decision == FieldDispatchDecision.decline ? 'pedido de recusa' : 'aceite'} '
          '($actionAt) chegar à central.',
    ),
    FieldDispatchViewState.notApplied => (
      'Sua resposta não foi aplicada',
      action?.lastSafeError ?? 'A central não aplicou a sua resposta.',
    ),
    FieldDispatchViewState.gone => (
      const {'cancelled', 'failed'}.contains(dispatch?.status)
          ? 'Este envio foi encerrado'
          : 'Confira a OS na lista',
      'Volte à lista de OS para conferir o atendimento atual.',
    ),
  };
}

IconData _stateIcon(FieldDispatchViewState state) => switch (state) {
  FieldDispatchViewState.awaiting => Icons.schedule,
  FieldDispatchViewState.queued => Icons.inventory_2_outlined,
  FieldDispatchViewState.sending => Icons.sync,
  FieldDispatchViewState.accepted => Icons.check_circle_outline,
  FieldDispatchViewState.declined => Icons.cancel_outlined,
  FieldDispatchViewState.assignmentChangedPendingReview ||
  FieldDispatchViewState.notApplied => Icons.report_gmailerrorred_outlined,
  FieldDispatchViewState.gone => Icons.info_outline,
};

String _hhmm(DateTime at) {
  final local = at.toLocal();
  return '${local.hour.toString().padLeft(2, '0')}:'
      '${local.minute.toString().padLeft(2, '0')}';
}

class _DecisionBody extends StatelessWidget {
  const _DecisionBody({
    required this.view,
    required this.offline,
    required this.loadedAt,
    required this.now,
    required this.actionError,
  });

  final FieldDispatchView view;
  final bool offline;
  final DateTime? loadedAt;
  final DateTime now;
  final String? actionError;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final (title, subtitle) = stateTexts(view, now: now);
    final order = view.workOrder;
    final dispatch = view.dispatch;
    final towVehicleLabel = dispatch?.towVehicleLabel;
    final minutes = loadedAt == null
        ? 0
        : now.difference(loadedAt!).inMinutes.clamp(0, 9999);
    return ListView(
      key: const Key('dispatch-body'),
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 16),
      children: [
        if (offline)
          const _Notice(
            key: Key('dispatch-offline'),
            icon: Icons.cloud_off_outlined,
            tone: DispatchTone.neutral,
            message: 'Sem conexão · resposta guardada no aparelho',
          ),
        if (view.stale)
          const _Notice(
            key: Key('dispatch-stale'),
            icon: Icons.update,
            tone: DispatchTone.warning,
            message: 'A OS pode ter mudado na central.',
          ),
        if (actionError != null)
          _Notice(
            key: const Key('dispatch-action-error'),
            icon: Icons.error_outline,
            tone: DispatchTone.danger,
            message: actionError!,
          ),
        if (view.state == FieldDispatchViewState.awaiting)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Text(subtitle, style: TextStyle(color: cs.onSurfaceVariant)),
          )
        else
          Semantics(
            liveRegion: true,
            child: _Card(
              key: Key('dispatch-state-${view.state.name}'),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(_stateIcon(view.state), color: cs.primary, size: 22),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          title,
                          style: TextStyle(
                            fontSize: PsLetra.tituloCartao,
                            fontWeight: FontWeight.w700,
                            color: cs.onSurface,
                          ),
                        ),
                        if (subtitle.isNotEmpty) ...[
                          const SizedBox(height: 4),
                          Text(
                            subtitle,
                            style: TextStyle(
                              fontSize: PsLetra.rotulo,
                              height: 1.35,
                              color: cs.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                ],
              ),
            ),
          ),
        if (view.state == FieldDispatchViewState.assignmentChangedPendingReview)
          _Notice(
            key: const Key('dispatch-conflict-note'),
            icon: Icons.inventory_2_outlined,
            tone: DispatchTone.warning,
            message:
                'O seu '
                '${view.decision == FieldDispatchDecision.decline ? 'pedido de recusa' : 'aceite'} '
                'fica guardado no aparelho para a central revisar. O app não '
                'tenta de novo sozinho.',
          ),
        const SizedBox(height: 10),
        _OsCard(order: order),
        const SizedBox(height: 12),
        if (towVehicleLabel?.trim().isNotEmpty == true)
          _Card(
            child: Text(
              towVehicleLabel!,
              key: const Key('dispatch-tow-vehicle'),
              style: TextStyle(
                color: cs.onSurface,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
        if (order != null) ...[
          const SizedBox(height: 10),
          _PlaceCard(order: order),
          const SizedBox(height: 10),
          _VehicleCard(order: order),
        ],
        if (dispatch?.observation != null) ...[
          const SizedBox(height: 10),
          _Section(
            key: const Key('dispatch-observation'),
            title: 'Observação da central',
            child: Text(
              dispatch!.observation!,
              style: TextStyle(fontSize: PsLetra.corpo, color: cs.onSurface),
            ),
          ),
        ],
        if (view.state == FieldDispatchViewState.declined &&
            view.action?.payload['reason_text'] is String) ...[
          const SizedBox(height: 10),
          _Section(
            key: const Key('dispatch-sent-reason'),
            title: 'Motivo que você enviou',
            child: Text(
              view.action!.payload['reason_text']! as String,
              style: TextStyle(fontSize: PsLetra.corpo, color: cs.onSurface),
            ),
          ),
        ],
        const SizedBox(height: 12),
        Text(
          'Atualizado há $minutes min',
          key: const Key('dispatch-updated'),
          textAlign: TextAlign.center,
          style: TextStyle(
            fontSize: PsLetra.legenda,
            color: cs.onSurfaceVariant,
          ),
        ),
      ],
    );
  }
}

class _OsCard extends StatelessWidget {
  const _OsCard({required this.order});

  final WorkOrder? order;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final o = order;
    if (o == null) {
      return _Card(
        key: const Key('dispatch-os-card'),
        child: Text(
          'Os dados da OS chegam na próxima atualização da sua lista.',
          style: TextStyle(fontSize: PsLetra.corpo, color: cs.onSurfaceVariant),
        ),
      );
    }
    return _Card(
      key: const Key('dispatch-os-card'),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                o.code,
                style: TextStyle(
                  fontSize: PsLetra.legenda,
                  fontWeight: FontWeight.w700,
                  color: cs.primary,
                ),
              ),
              const Spacer(),
              if (o.priority == WorkOrderPriority.high ||
                  o.priority == WorkOrderPriority.critical)
                DispatchPill(
                  label: o.priority.label,
                  tone:
                      o.priority == WorkOrderPriority.critical ||
                          o.priority == WorkOrderPriority.high
                      ? DispatchTone.danger
                      : DispatchTone.neutral,
                ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            o.serviceType?.label ?? o.title,
            style: TextStyle(
              fontSize: PsLetra.tituloCartao,
              fontWeight: FontWeight.w700,
              color: cs.onSurface,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            o.customerName,
            style: TextStyle(
              fontSize: PsLetra.rotulo,
              color: cs.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }
}

class _VehicleCard extends StatelessWidget {
  const _VehicleCard({required this.order});

  final WorkOrder order;

  @override
  Widget build(BuildContext context) {
    // Sem ícone: só os campos (referência aprovada). Antes da chegada, a placa sai mascarada.
    final fields = <(String, String)>[
      if (order.attendedVehiclePlateForDisplay?.trim().isNotEmpty == true)
        ('Placa', order.attendedVehiclePlateForDisplay!),
      if (order.attendedVehicleModel?.trim().isNotEmpty == true)
        ('Modelo', order.attendedVehicleModel!),
      if (order.attendedVehicleColor?.trim().isNotEmpty == true)
        ('Cor', order.attendedVehicleColor!),
    ];
    if (fields.isEmpty) return const SizedBox.shrink();
    return _Section(
      key: const Key('dispatch-vehicle'),
      title: 'Veículo',
      child: LayoutBuilder(
        builder: (context, constraints) => Wrap(
          spacing: 12,
          runSpacing: 12,
          children: [
            for (final f in fields)
              SizedBox(
                width: (constraints.maxWidth - 12) / 2,
                child: _Field(label: f.$1, value: f.$2),
              ),
          ],
        ),
      ),
    );
  }
}

class _PlaceCard extends StatelessWidget {
  const _PlaceCard({required this.order});

  final WorkOrder order;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final scheduled = order.scheduledAt;
    return _Section(
      key: const Key('dispatch-place'),
      title: 'Local',
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            order.serviceAddress,
            style: TextStyle(fontSize: PsLetra.corpo, color: cs.onSurface),
          ),
          if (order.slaDueAt != null)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text('Prazo: até ${_hhmm(order.slaDueAt!)}'),
            ),
          if (scheduled != null)
            Padding(
              padding: const EdgeInsets.only(top: 4),
              child: Text(
                'Agendada para ${scheduled.toLocal().day.toString().padLeft(2, '0')}/'
                '${scheduled.toLocal().month.toString().padLeft(2, '0')} às '
                '${_hhmm(scheduled)}',
                style: TextStyle(
                  fontSize: PsLetra.rotulo,
                  color: cs.onSurfaceVariant,
                ),
              ),
            ),
          const SizedBox(height: 6),
          Align(
            alignment: Alignment.centerLeft,
            child: AbrirNoGpsBotao(
              key: const Key('dispatch-open-gps'),
              wo: order,
              mostrarNavegar: false,
            ),
          ),
        ],
      ),
    );
  }
}

// ── Rodapé ───────────────────────────────────────────────────────────────────

class _Footer extends ConsumerWidget {
  const _Footer({
    required this.view,
    required this.busy,
    required this.onAccept,
    required this.onDecline,
  });

  final FieldDispatchView view;
  final bool busy;
  final VoidCallback onAccept;
  final VoidCallback onDecline;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cs = Theme.of(context).colorScheme;
    final session = ref.watch(bootstrapSessionProvider).asData?.value;
    final canExecute =
        session != null &&
        ref
            .watch(mobileScreenAccessProvider)
            .allows(MobileScreen.towExecution) &&
        const PermissionResolver().has(
          session.permissions,
          'work_orders:status',
        );
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(10),
    );
    const bold = TextStyle(fontWeight: FontWeight.w700);
    final Widget content = switch (view.state) {
      FieldDispatchViewState.awaiting when view.dispatch != null => Row(
        children: [
          Expanded(
            flex: 2,
            child: OutlinedButton(
              key: const Key('dispatch-decline'),
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
                padding: const EdgeInsets.symmetric(horizontal: 8),
                shape: shape,
                foregroundColor: context.psCores.erro,
                side: BorderSide(color: context.psCores.erro),
                textStyle: bold,
              ),
              onPressed: busy ? null : onDecline,
              child: const Text('Recusar', maxLines: 1, softWrap: false),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            flex: 3,
            child: FilledButton.icon(
              key: const Key('dispatch-accept'),
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
                padding: const EdgeInsets.symmetric(horizontal: 8),
                shape: shape,
                textStyle: bold,
              ),
              onPressed: busy ? null : onAccept,
              icon: const Icon(Icons.check, size: 20),
              label: const Text('Aceitar OS', maxLines: 1, softWrap: false),
            ),
          ),
        ],
      ),
      FieldDispatchViewState.queued || FieldDispatchViewState.sending => Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            'Enquanto a resposta não for enviada, não dá para trocá-la.',
            key: const Key('dispatch-locked-note'),
            textAlign: TextAlign.center,
            style: TextStyle(
              fontSize: PsLetra.legenda,
              color: cs.onSurfaceVariant,
            ),
          ),
          TextButton(
            key: const Key('dispatch-open-queue'),
            style: TextButton.styleFrom(minimumSize: const Size(64, 48)),
            onPressed: () => context.go('/sync'),
            child: const Text('Ver fila de envio'),
          ),
        ],
      ),
      FieldDispatchViewState.accepted when view.workOrder != null =>
        FilledButton.icon(
          key: const Key('dispatch-open-os'),
          style: FilledButton.styleFrom(
            minimumSize: const Size.fromHeight(48),
            padding: const EdgeInsets.symmetric(horizontal: 8),
            shape: shape,
            textStyle: bold,
          ),
          onPressed: () => context.go(
            '/work-orders/${view.workOrder!.localId}${canExecute ? '/execute' : ''}',
          ),
          icon: const Icon(Icons.assignment_outlined, size: 20),
          label: const Text('Abrir atendimento'),
        ),
      FieldDispatchViewState.assignmentChangedPendingReview ||
      FieldDispatchViewState.notApplied => Text(
        'Fale com a central se precisar desta remoção.',
        key: const Key('dispatch-conflict-footer'),
        textAlign: TextAlign.center,
        style: TextStyle(fontSize: PsLetra.legenda, color: cs.onSurfaceVariant),
      ),
      _ => OutlinedButton(
        key: const Key('dispatch-back-to-list'),
        style: OutlinedButton.styleFrom(
          minimumSize: const Size.fromHeight(48),
          padding: const EdgeInsets.symmetric(horizontal: 8),
          shape: shape,
          textStyle: bold,
        ),
        onPressed: () => context.go('/work-orders'),
        child: const Text('Voltar para as OS'),
      ),
    };
    return Container(
      padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
      decoration: BoxDecoration(
        color: cs.surface,
        border: Border(top: BorderSide(color: cs.outlineVariant)),
      ),
      child: content,
    );
  }
}

// ── Recusa ───────────────────────────────────────────────────────────────────

/// "Recusar a OS": motivo obrigatório, de 1 a 500 caracteres. Devolve o motivo, ou `null` em "Voltar".
class FieldDispatchDeclineSheet extends StatefulWidget {
  const FieldDispatchDeclineSheet({super.key});

  @override
  State<FieldDispatchDeclineSheet> createState() =>
      _FieldDispatchDeclineSheetState();
}

class _FieldDispatchDeclineSheetState extends State<FieldDispatchDeclineSheet> {
  final _controller = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _submit() {
    final text = _controller.text.trim();
    if (text.isEmpty) {
      setState(() => _error = 'Escreva o motivo para recusar.');
      return;
    }
    Navigator.of(context).pop(text);
  }

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    final shape = RoundedRectangleBorder(
      borderRadius: BorderRadius.circular(10),
    );
    return Padding(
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
          Text(
            'Recusar a OS',
            style: TextStyle(
              fontSize: PsLetra.tituloCartao,
              fontWeight: FontWeight.w700,
              color: cs.onSurface,
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            key: const Key('dispatch-decline-reason'),
            controller: _controller,
            maxLength: fieldDispatchReasonMaxLength,
            maxLines: 4,
            minLines: 3,
            autofocus: true,
            onChanged: (_) {
              if (_error != null) setState(() => _error = null);
            },
            buildCounter:
                (
                  context, {
                  required currentLength,
                  required isFocused,
                  maxLength,
                }) => Text(
                  '$currentLength/$fieldDispatchReasonMaxLength',
                  key: const Key('dispatch-decline-counter'),
                  style: TextStyle(
                    fontSize: PsLetra.legenda,
                    color: cs.onSurfaceVariant,
                  ),
                ),
            decoration: InputDecoration(
              labelText: 'Motivo da recusa (obrigatório)',
              errorText: _error,
              border: const OutlineInputBorder(),
            ),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              Expanded(
                child: OutlinedButton(
                  key: const Key('dispatch-decline-cancel'),
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size.fromHeight(48),
                    shape: shape,
                  ),
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text('Voltar'),
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: FilledButton(
                  key: const Key('dispatch-decline-confirm'),
                  style: FilledButton.styleFrom(
                    minimumSize: const Size.fromHeight(48),
                    shape: shape,
                    backgroundColor: context.psCores.erro,
                    foregroundColor: context.psCores.sobreCheio,
                    textStyle: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                  onPressed: _submit,
                  child: const Text('Recusar OS'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

// ── Peças ────────────────────────────────────────────────────────────────────

class _Card extends StatelessWidget {
  const _Card({required this.child, super.key});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: cs.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: cs.outlineVariant),
      ),
      child: child,
    );
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, required this.child, super.key});

  final String title;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return _Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Text(
            title,
            style: TextStyle(
              fontSize: PsLetra.legenda,
              fontWeight: FontWeight.w700,
              letterSpacing: 0.3,
              color: cs.onSurfaceVariant,
            ),
          ),
          const SizedBox(height: 8),
          child,
        ],
      ),
    );
  }
}

class _Field extends StatelessWidget {
  const _Field({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        Text(
          label,
          style: TextStyle(
            fontSize: PsLetra.legenda,
            color: cs.onSurfaceVariant,
          ),
        ),
        Text(
          value,
          maxLines: 1,
          overflow: TextOverflow.ellipsis,
          style: TextStyle(
            fontSize: PsLetra.rotulo,
            fontWeight: FontWeight.w600,
            color: cs.onSurface,
          ),
        ),
      ],
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({
    required this.icon,
    required this.tone,
    required this.message,
    super.key,
  });

  final IconData icon;
  final DispatchTone tone;
  final String message;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Container(
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: _toneBackground(cs, context.psCores, tone),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18, color: cs.onSurface),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: TextStyle(
                fontSize: PsLetra.corpo,
                height: 1.35,
                color: cs.onSurface,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _LoadingState extends StatelessWidget {
  const _LoadingState();

  @override
  Widget build(BuildContext context) => const Center(
    key: Key('dispatch-loading'),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        CircularProgressIndicator(),
        SizedBox(height: 12),
        Text('Carregando a OS…'),
      ],
    ),
  );
}

class _CenteredState extends StatelessWidget {
  const _CenteredState({
    required this.icon,
    required this.title,
    required this.message,
    this.actionLabel,
    this.onAction,
    super.key,
  });

  final IconData icon;
  final String title;
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 40, color: cs.onSurfaceVariant),
            const SizedBox(height: 12),
            Text(
              title,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: PsLetra.tituloCartao,
                fontWeight: FontWeight.w700,
                color: cs.onSurface,
              ),
            ),
            const SizedBox(height: 6),
            Text(
              message,
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: PsLetra.corpo,
                color: cs.onSurfaceVariant,
              ),
            ),
            if (actionLabel != null && onAction != null) ...[
              const SizedBox(height: 14),
              FilledButton(
                key: const Key('dispatch-retry'),
                style: FilledButton.styleFrom(
                  minimumSize: const Size(160, 48),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(10),
                  ),
                ),
                onPressed: onAction,
                child: Text(actionLabel!),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Só para a lista de OS: a mensagem de erro de leitura sem jargão.
String fieldDispatchSafeError(Object error) =>
    error is ApiError ? error.safeMessage : 'Não foi possível carregar.';
