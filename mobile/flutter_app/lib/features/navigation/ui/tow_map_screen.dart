import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/app_entry_provider.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/navigation/navigation_launcher.dart'
    show coordenadaValida;
import '../../../core/network/connectivity_repository.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../authority/ui/authority_map_style.dart';
import '../../checklists/data/checklist_repository.dart';
import '../../work_orders/data/work_order_repository.dart';
import '../../work_orders/domain/work_order_conclusion.dart';
import '../../work_orders/domain/work_order_models.dart';
import '../../work_orders/ui/abrir_no_gps_button.dart';
import '../application/nav_providers.dart';
import '../domain/nav_contract.dart';
import 'nav_map.dart';

final _positionProvider = StreamProvider.autoDispose<NavFix>(
  (ref) => ref.watch(navFixSourceProvider).watch(),
);
final _collectionProvider = FutureProvider.autoDispose.family<bool, String>(
  (ref, id) async => isCollectionChecklistComplete(
    await ref.watch(checklistRepositoryProvider).getRunsForWorkOrder(id),
  ),
);

bool towMapOrderInProgress(WorkOrder order) => switch (order.status) {
  WorkOrderStatus.enRoute ||
  WorkOrderStatus.arrived ||
  WorkOrderStatus.inService ||
  WorkOrderStatus.paused ||
  WorkOrderStatus.pendingApproval ||
  WorkOrderStatus.exception => true,
  _ => false,
};

/// Mesma prioridade do Início, com o alcance da navegação existente.
WorkOrder? towMapOrder(
  List<WorkOrder> orders,
  BootstrapSession session, {
  String? requestedId,
}) {
  final pending =
      orders
          .where(
            (order) =>
                order.serviceType == WorkOrderServiceType.tow &&
                order.tenantId == session.activeTenant.tenantId &&
                order.assignedUserId == session.user.userId &&
                order.serverId != null &&
                !order.status.isFinal,
          )
          .toList()
        ..sort((a, b) {
          final active = (towMapOrderInProgress(a) ? 0 : 1).compareTo(
            towMapOrderInProgress(b) ? 0 : 1,
          );
          if (active != 0) return active;
          final left = a.scheduledAt;
          final right = b.scheduledAt;
          if (left == null && right != null) return 1;
          if (left != null && right == null) return -1;
          final date = left == null ? 0 : left.compareTo(right!);
          return date == 0 ? a.code.compareTo(b.code) : date;
        });
  return pending.where((o) => o.localId == requestedId).firstOrNull ??
      pending.firstOrNull;
}

class TowMapScreen extends ConsumerStatefulWidget {
  const TowMapScreen({this.workOrderId, super.key});
  final String? workOrderId;
  @override
  ConsumerState<TowMapScreen> createState() => _TowMapScreenState();
}

class _TowMapScreenState extends ConsumerState<TowMapScreen> {
  WorkOrderRepository? _repository;
  Future<void>? _loaded;
  bool _mapFailed = false;

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(bootstrapSessionProvider).asData?.value;
    final access = ref.watch(mobileScreenAccessProvider);
    if (session == null) {
      return const ErpScaffold(
        title: 'Mapa',
        body: Center(child: CircularProgressIndicator()),
      );
    }
    if (!canOpenTowMap(
      session,
      access,
      android: ref.watch(navAndroidProvider),
    )) {
      return const ErpScaffold(
        title: 'Mapa',
        body: Center(child: Text('Acesso não permitido.')),
      );
    }
    final repository = ref.watch(workOrderRepositoryProvider);
    if (_repository != repository) {
      _repository = repository;
      _loaded = repository.load();
    }
    return ErpScaffold(
      title: 'Mapa',
      body: FutureBuilder<void>(
        future: _loaded,
        builder: (context, loaded) {
          if (loaded.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (loaded.hasError) {
            return Center(
              child: TextButton(
                onPressed: () => setState(() {
                  _loaded = repository.load();
                }),
                child: const Text(
                  'Não foi possível carregar as OS. Tentar novamente',
                ),
              ),
            );
          }
          return ListenableBuilder(
            listenable: repository,
            builder: (context, _) => _content(
              context,
              session,
              towMapOrder(
                repository.workOrders,
                session,
                requestedId: widget.workOrderId,
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _content(
    BuildContext context,
    BootstrapSession session,
    WorkOrder? order,
  ) {
    final settings = ref.watch(navSettingsProvider);
    final online = ref.watch(networkStatusProvider) == NetworkStatus.online;
    final position = settings.enabled && online
        ? ref.watch(_positionProvider)
        : null;
    final fix = position?.asData?.value;
    final String? message = settings.mode == NavMode.off
        ? 'Navegação desligada pela plataforma.'
        : !settings.enabled
        ? 'Mapa sem configuração.'
        : !online
        ? 'Sem internet.'
        : position?.hasError == true
        ? 'Localização indisponível.'
        : _mapFailed
        ? 'Mapa indisponível.'
        : fix == null
        ? 'Localizando aparelho…'
        : null;
    final collectionComplete =
        order == null ||
        order.checklistId == null ||
        ref.watch(_collectionProvider(order.localId)).asData?.value == true;
    final delivery =
        order != null &&
        abrirGpsDaEntrega(order, coletaConcluida: collectionComplete);
    final active = order != null && towMapOrderInProgress(order);
    final lat = delivery ? order.destinationLatitude : order?.latitude;
    final lng = delivery ? order.destinationLongitude : order?.longitude;
    final style = settings.mode == NavMode.aws
        ? settings.mapStyleUrl
        : authorityMapStyle(
            context.psCores.altoContraste
                ? AuthorityMapTheme.highContrast
                : Theme.of(context).brightness == Brightness.dark
                ? AuthorityMapTheme.dark
                : AuthorityMapTheme.light,
          );
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        SizedBox(
          height: 300,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(12),
            child: message != null
                ? ColoredBox(
                    color: context.psCores.superficie2,
                    child: Center(
                      child: Padding(
                        padding: const EdgeInsets.all(16),
                        child: Text(message),
                      ),
                    ),
                  )
                : ref.watch(navMapBuilderProvider)(
                    NavMapSpec(
                      style: style!,
                      position: fix!.point,
                      heading: fix.headingDegrees,
                      destination: active && coordenadaValida(lat, lng)
                          ? NavPoint(lat!, lng!)
                          : null,
                      recenter: 0,
                      onFailed: () {
                        if (mounted) setState(() => _mapFailed = true);
                      },
                    ),
                  ),
          ),
        ),
        const SizedBox(height: 12),
        if (order == null)
          const Text('Nenhuma OS pendente.')
        else
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(
                    active ? 'Em andamento' : 'Próxima OS',
                    style: Theme.of(context).textTheme.labelLarge,
                  ),
                  const SizedBox(height: 4),
                  Text(
                    order.code,
                    style: Theme.of(context).textTheme.titleLarge,
                  ),
                  Text(order.status.label),
                  Text(
                    delivery
                        ? order.destinationAddress ??
                              'Destino da entrega indisponível.'
                        : order.serviceAddress,
                  ),
                  const SizedBox(height: 8),
                  if (abrirGpsNoDetalhe(order.status) || delivery)
                    AbrirNoGpsBotao(
                      wo: order,
                      entrega: delivery,
                      mostrarNavegar: message == null && !_mapFailed,
                    )
                  else
                    TextButton(
                      onPressed: () => context.push(
                        '/work-orders/${Uri.encodeComponent(order.localId)}',
                      ),
                      child: const Text('Ver OS'),
                    ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}
