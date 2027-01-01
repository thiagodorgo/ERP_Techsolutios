import 'dart:async';

import 'package:flutter/material.dart' hide NavigationDestination;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/navigation/navigation_launcher.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../authority/ui/authority_map_style.dart';
import '../../checklists/data/checklist_repository.dart';
import '../../work_orders/data/work_order_repository.dart';
import '../../work_orders/domain/work_order_conclusion.dart';
import '../../work_orders/domain/work_order_models.dart';
import '../../work_orders/ui/abrir_no_gps_button.dart';
import '../application/nav_controller.dart';
import '../application/nav_providers.dart';
import '../domain/nav_contract.dart';
import '../domain/nav_settings.dart';
import 'nav_map.dart';

const navCarWarning = 'Rota para carro. Confira altura, largura e peso.';

final _navOrderProvider = FutureProvider.autoDispose.family<WorkOrder?, String>(
  (ref, id) async {
    final repository = ref.watch(workOrderRepositoryProvider);
    await repository.load();
    return repository.findById(id);
  },
);

final _collectionCompleteProvider = FutureProvider.autoDispose
    .family<bool, String>((ref, id) async {
      final runs = await ref
          .watch(checklistRepositoryProvider)
          .getRunsForWorkOrder(id);
      return isCollectionChecklistComplete(runs);
    });

class NavScreen extends ConsumerWidget {
  const NavScreen({required this.workOrderId, required this.leg, super.key});
  final String workOrderId;
  final NavLeg leg;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final bootstrap = ref.watch(bootstrapSessionProvider);
    final loadedOrder = ref.watch(_navOrderProvider(workOrderId));
    final order = loadedOrder.asData?.value;
    final session = bootstrap.asData?.value;
    final settings = ref.watch(navSettingsProvider);
    final collectionComplete =
        order?.checklistId == null ||
        (leg == NavLeg.dropoff &&
            ref.watch(_collectionCompleteProvider(workOrderId)).asData?.value ==
                true);
    if (bootstrap.isLoading || loadedOrder.isLoading) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (order == null ||
        session == null ||
        !canNavigate(
          order,
          session,
          android: ref.watch(navAndroidProvider),
          settings: settings,
        ) ||
        !(leg == NavLeg.pickup
            ? abrirGpsNoDetalhe(order.status)
            : abrirGpsDaEntrega(order, coletaConcluida: collectionComplete))) {
      return Scaffold(
        appBar: AppBar(title: const Text('Navegação')),
        body: const Center(
          child: Text('Navegação indisponível para esta ordem de serviço.'),
        ),
      );
    }
    return NavJourneyView(
      key: ValueKey(
        '${order.localId}:${leg.name}:${session.activeTenant.tenantId}:${session.user.userId}:${settings.mode.name}',
      ),
      order: order,
      leg: leg,
      settings: settings,
    );
  }
}

class NavJourneyView extends ConsumerStatefulWidget {
  const NavJourneyView({
    required this.order,
    required this.leg,
    required this.settings,
    this.controller,
    super.key,
  });
  final WorkOrder order;
  final NavLeg leg;
  final NavSettings settings;
  final NavController? controller;
  @override
  ConsumerState<NavJourneyView> createState() => NavJourneyViewState();
}

class NavJourneyViewState extends ConsumerState<NavJourneyView>
    with WidgetsBindingObserver {
  late final NavController _controller;
  int _recenter = 0;
  bool _mapFailed = false;
  bool _leaving = false;
  bool _openingGps = false;
  bool _showCarWarning = true;
  NavRoute? _warningRoute;
  NavPoint? _warningOrigin;
  int _warningRecalculations = 0;

  Future<void> _openGps() async {
    if (_openingGps) return;
    final destination = widget.leg == NavLeg.dropoff
        ? NavigationDestination.entregaDe(widget.order)
        : NavigationDestination.coletaDe(widget.order);
    if (!destination.temDestino) return;
    setState(() => _openingGps = true);
    try {
      final result = await ref
          .read(navigationLauncherProvider)
          .open(destination);
      if (mounted && result == NavigationLaunchResult.noApp) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text(kAbrirGpsSemApp)));
      }
    } finally {
      if (mounted) setState(() => _openingGps = false);
    }
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _controller =
        widget.controller ??
        NavController(
          workOrderId: widget.order.serverId!,
          leg: widget.leg,
          engine: ref.read(navEngineProvider)(),
          routes: ref.read(navRouteSourceProvider),
          fixes: ref.read(navFixSourceProvider),
          voice: ref.read(navVoiceProvider)(
            (message) => _controller.reportDeviceWarning(message),
          ),
          awake: ref.read(navScreenAwakeProvider),
          online: ref.read(networkStatusProvider) == NetworkStatus.online,
        );
    _controller.start();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    if (widget.controller == null) {
      _controller.dispose();
    } else {
      unawaited(_controller.close());
    }
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.detached) {
      unawaited(_controller.close());
    } else {
      _controller.setForeground(state == AppLifecycleState.resumed);
    }
  }

  Future<void> _leave({bool arrived = false}) async {
    if (_leaving) return;
    _leaving = true;
    // A saída não fica presa ao sintetizador ou ao serviço nativo. O cleanup
    // continua com a viagem fechada e sem novas posições/instruções.
    unawaited(_controller.close());
    if (!mounted) return;
    if (arrived) {
      context.go(
        '/work-orders/${Uri.encodeComponent(widget.order.localId)}/execute?chegada=${widget.leg == NavLeg.pickup ? '1' : 'entrega'}',
      );
    } else if (context.canPop()) {
      context.pop();
    } else {
      context.go('/work-orders/${Uri.encodeComponent(widget.order.localId)}');
    }
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(
      networkStatusProvider,
      (_, next) => _controller.setOnline(next == NetworkStatus.online),
    );
    final canConfirmArrival =
        ref
            .watch(bootstrapSessionProvider)
            .asData
            ?.value
            .permissions
            .contains('work_orders:status') ??
        false;
    return AnimatedBuilder(
      animation: _controller,
      builder: (context, _) {
        final route = _controller.route;
        final progress = _controller.progress;
        if (route != _warningRoute ||
            _controller.recalculations != _warningRecalculations) {
          _warningRoute = route;
          _warningRecalculations = _controller.recalculations;
          _warningOrigin = progress?.snapped;
          _showCarWarning = true;
        } else if (_warningOrigin != null &&
            progress != null &&
            (progress.snapped.latitude != _warningOrigin!.latitude ||
                progress.snapped.longitude != _warningOrigin!.longitude)) {
          _showCarWarning = false;
        }
        final canMap = route != null && progress != null;
        final theme = Theme.of(context);
        final style = widget.settings.mode == NavMode.aws
            ? widget.settings.mapStyleUrl!
            : authorityMapStyle(
                context.psCores.altoContraste
                    ? AuthorityMapTheme.highContrast
                    : theme.brightness == Brightness.dark
                    ? AuthorityMapTheme.dark
                    : AuthorityMapTheme.light,
              );
        final next = progress?.nextStep;
        final panel = _guidance(
          progress,
          next,
          canConfirmArrival: canConfirmArrival,
        );
        return PopScope(
          canPop: false,
          onPopInvokedWithResult: (didPop, _) {
            if (!didPop) unawaited(_leave());
          },
          child: Scaffold(
            appBar: AppBar(
              title: Text(
                widget.leg == NavLeg.pickup
                    ? 'Ir para a coleta'
                    : 'Ir para o pátio',
              ),
              leading: IconButton(
                tooltip: 'Sair da navegação',
                onPressed: () => _leave(),
                icon: const Icon(Icons.close),
              ),
              actions: [
                if (!_showCarWarning)
                  IconButton(
                    tooltip: navCarWarning,
                    icon: const Icon(Icons.warning_amber_outlined),
                    onPressed: () => showDialog<void>(
                      context: context,
                      builder: (context) => AlertDialog(
                        content: const Text(navCarWarning),
                        actions: [
                          TextButton(
                            onPressed: () => Navigator.pop(context),
                            child: const Text('Fechar'),
                          ),
                        ],
                      ),
                    ),
                  ),
                IconButton(
                  tooltip: 'Abrir no GPS',
                  onPressed: _openingGps ? null : _openGps,
                  icon: const Icon(Icons.navigation_outlined),
                ),
                IconButton(
                  tooltip: _controller.muted ? 'Ativar voz' : 'Silenciar voz',
                  onPressed: _controller.toggleMuted,
                  icon: Icon(
                    _controller.muted ? Icons.volume_off : Icons.volume_up,
                  ),
                ),
              ],
            ),
            body: SafeArea(
              child: Column(
                children: [
                  if (_showCarWarning)
                    Padding(
                      padding: const EdgeInsets.all(8),
                      child: Text(
                        navCarWarning,
                        style: theme.textTheme.bodySmall,
                      ),
                    ),
                  if (!_controller.online)
                    const _Notice(
                      'Sem internet · seguindo a rota já carregada',
                    ),
                  if (_controller.message != null)
                    _Notice(_controller.message!),
                  if (_controller.phase == NavPhase.error &&
                      route != null &&
                      _controller.canRetry)
                    TextButton(
                      onPressed: _controller.retry,
                      child: const Text('Retomar localização'),
                    ),
                  if (progress?.status == NavStatus.weakSignal)
                    const _Notice('Sinal de GPS fraco'),
                  if (_mapFailed)
                    const _Notice('Mapa não carregou · siga as orientações'),
                  Expanded(
                    child: canMap
                        ? LayoutBuilder(
                            builder: (context, constraints) {
                              final map = Stack(
                                children: [
                                  Positioned.fill(
                                    child: ref.watch(navMapBuilderProvider)(
                                      NavMapSpec(
                                        style: style,
                                        route: route,
                                        position: progress.snapped,
                                        heading: _controller.heading,
                                        recenter: _recenter,
                                        onFailed: () {
                                          if (mounted && !_mapFailed) {
                                            setState(() => _mapFailed = true);
                                          }
                                        },
                                      ),
                                    ),
                                  ),
                                  Positioned(
                                    right: 12,
                                    bottom: 12,
                                    child: IconButton.filled(
                                      tooltip: 'Recentralizar',
                                      onPressed: () =>
                                          setState(() => _recenter++),
                                      icon: const Icon(Icons.my_location),
                                      constraints: const BoxConstraints(
                                        minWidth: 48,
                                        minHeight: 48,
                                      ),
                                    ),
                                  ),
                                ],
                              );
                              return constraints.maxWidth >
                                      constraints.maxHeight
                                  ? Row(
                                      children: [
                                        SizedBox(
                                          width: constraints.maxWidth * .42,
                                          child: SingleChildScrollView(
                                            child: panel,
                                          ),
                                        ),
                                        Expanded(child: map),
                                      ],
                                    )
                                  : Column(
                                      children: [
                                        panel,
                                        Expanded(child: map),
                                      ],
                                    );
                            },
                          )
                        : Center(
                            child: SingleChildScrollView(
                              child: Column(
                                mainAxisSize: MainAxisSize.min,
                                children: [
                                  if (_controller.phase == NavPhase.locating ||
                                      _controller.phase == NavPhase.loading)
                                    const CircularProgressIndicator(),
                                  Padding(
                                    padding: const EdgeInsets.all(16),
                                    child: Text(switch (_controller.phase) {
                                      NavPhase.locating =>
                                        'Aguardando sua posição…',
                                      NavPhase.loading => 'Carregando rota…',
                                      _ => 'Nenhuma rota carregada.',
                                    }),
                                  ),
                                  if (_controller.phase == NavPhase.error &&
                                      _controller.canRetry)
                                    FilledButton(
                                      onPressed: _controller.retry,
                                      child: const Text('Tentar novamente'),
                                    ),
                                ],
                              ),
                            ),
                          ),
                  ),
                  // Fora do mapa: atribuição nunca fica sob cartões ou botões.
                  if (route != null)
                    Padding(
                      padding: const EdgeInsets.all(6),
                      child: Text(
                        '${widget.settings.mode == NavMode.open ? '$kAuthorityMapAttribution · ' : ''}${route.attribution}',
                        style: theme.textTheme.bodySmall,
                        textAlign: TextAlign.center,
                      ),
                    ),
                  if (_mapFailed || _controller.phase == NavPhase.error)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(12, 4, 12, 8),
                      child: AbrirNoGpsBotao(
                        wo: widget.order,
                        entrega: widget.leg == NavLeg.dropoff,
                        mostrarNavegar: false,
                      ),
                    ),
                ],
              ),
            ),
          ),
        );
      },
    );
  }

  Widget _guidance(
    NavState? progress,
    NavStep? step, {
    required bool canConfirmArrival,
  }) {
    final arrived = _controller.phase == NavPhase.arrived;
    final eta = DateTime.now().add(
      Duration(seconds: (progress?.remainingSeconds ?? 0).ceil()),
    );
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        mainAxisSize: MainAxisSize.min,
        children: [
          if (!arrived)
            Text(
              _distance(progress?.metersToNextStep ?? 0),
              // Grande para ler de relance dirigindo.
              style: Theme.of(
                context,
              ).textTheme.displaySmall?.copyWith(fontWeight: FontWeight.bold),
            ),
          Row(
            children: [
              Icon(_maneuverIcon(step), size: 48),
              const SizedBox(width: 12),
              Expanded(
                child: Text(
                  arrived ? 'Você chegou ao destino' : maneuverText(step),
                  style: const TextStyle(
                    fontSize: PsLetra.tituloTela,
                    fontWeight: FontWeight.bold,
                  ),
                ),
              ),
            ],
          ),
          if (!arrived) ...[
            if (step?.roadName case final String road) Text(road),
            const SizedBox(height: 12),
            Text(
              '${_distance(progress?.remainingMeters ?? 0)} · ${((progress?.remainingSeconds ?? 0) / 60).ceil()} min · chega ${eta.hour.toString().padLeft(2, '0')}:${eta.minute.toString().padLeft(2, '0')}',
            ),
          ],
          if (arrived) ...[
            FilledButton(
              onPressed: () => _leave(arrived: true),
              child: Text(
                !canConfirmArrival
                    ? 'Voltar ao atendimento'
                    : widget.leg == NavLeg.pickup
                    ? 'Cheguei ao local'
                    : 'Cheguei no pátio',
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice(this.text);
  final String text;
  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
    child: Text(text, textAlign: TextAlign.center),
  );
}

String _distance(double meters) => meters >= 1000
    ? '${(meters / 1000).toStringAsFixed(1)} km'
    : '${meters.round()} m';

String maneuverText(NavStep? step) => switch (step?.type) {
  'other' => 'Siga a sinalização',
  'arrive' => 'Chegue ao destino',
  'u_turn' => 'Faça o retorno',
  'roundabout_enter' => 'Entre na rotatória',
  'roundabout_exit' =>
    step?.exitNumber == null
        ? 'Saia da rotatória'
        : 'Pegue a saída ${step!.exitNumber}',
  'exit_highway' => 'Saia da rodovia',
  'enter_highway' => 'Entre na rodovia',
  'turn' || 'keep' || 'ramp' => switch (step?.modifier) {
    'left' || 'sharp_left' || 'slight_left' => 'Siga à esquerda',
    'right' || 'sharp_right' || 'slight_right' => 'Siga à direita',
    _ => 'Siga em frente',
  },
  _ => 'Siga em frente',
};

IconData _maneuverIcon(NavStep? step) => switch (step?.modifier) {
  'left' || 'sharp_left' || 'slight_left' => Icons.turn_left,
  'right' || 'sharp_right' || 'slight_right' => Icons.turn_right,
  _ =>
    step?.type == 'u_turn'
        ? Icons.u_turn_left
        : step?.type == 'arrive'
        ? Icons.flag
        : Icons.straight,
};
