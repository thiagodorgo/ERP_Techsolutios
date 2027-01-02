import '../../../core/network/api_error.dart';
import 'field_dispatch_execution_gate.dart';
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../shared/ui/campo_kit.dart';
import '../../../core/bootstrap/app_entry_provider.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_user_scope.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../checklists/data/checklist_repository.dart';
import '../../checklists/domain/checklist_models.dart';
import '../../checklists/ui/checklist_navigation.dart';
import '../../prestador/domain/prestador_flow.dart';
import '../data/work_order_conflict_resolution_service.dart';
import '../data/work_order_removal_photos_api.dart';
import '../data/work_order_repository.dart';
import '../data/work_order_vehicle.dart';
import '../data/work_order_yard_options.dart';
import '../domain/work_order_conclusion.dart';
import '../domain/work_order_models.dart';
import 'abrir_no_gps_button.dart';
import 'checkin_confirm_dialog.dart';
import 'detalhe_os_view.dart';
import 'new_work_order_screen.dart';
import 'work_order_vehicle_fields.dart';
import 'registry_assignment_section.dart';
import 'work_order_conclusion_screen.dart' show hasRetainedTowIntakeRevision;
import 'work_order_removal_photos.dart';
import 'work_order_operational_map_screen.dart';

// B-GUI-FID1 — os diálogos do check-in moram em `checkin_confirm_dialog.dart`; quem importava daqui continua importando.
export 'checkin_confirm_dialog.dart'
    show
        ArrivalConfirmation,
        readGpsAvailability,
        showArrivalConfirmationDialog,
        showUnableToStartSheet;

/// B-GUI-FID1 — o detalhe da OS, fiel ao desenho aprovado (`os-detalhe.png`). B-APP-TEMAS: um layout só (o
/// aprovado, antes chamado de "A"), com o tema pessoal do usuário.
///
/// A tela decide (permissão, ação, o que aparece); a vista (`detalhe_os_view.dart`) só desenha. O check-in ("Iniciar rota",
/// "Cheguei ao local" com a placa) mora agora na execução: "Iniciar atendimento" abre a execução no passo "Início",
/// sem mudar a situação da OS.
class WorkOrderDetailScreen extends StatelessWidget {
  const WorkOrderDetailScreen({
    required this.workOrderId,
    this.clock,
    super.key,
  });
  final String workOrderId;
  final DateTime Function()? clock;
  @override
  Widget build(BuildContext context) => PopScope(
    // D-26 — sem tela embaixo, o voltar do aparelho vai para a lista, como a
    // seta.
    canPop: Navigator.canPop(context),
    onPopInvokedWithResult: (left, _) {
      if (!left) context.canPop() ? context.pop() : context.go('/work-orders');
    },
    child: FieldDispatchExecutionGate(
      workOrderId: workOrderId,
      child: _WorkOrderDetailContent(workOrderId: workOrderId, clock: clock),
    ),
  );
}

class _WorkOrderDetailContent extends ConsumerStatefulWidget {
  const _WorkOrderDetailContent({required this.workOrderId, this.clock});

  final String workOrderId;

  /// O relógio do prazo restante; os testes fixam.
  final DateTime Function()? clock;

  @override
  ConsumerState<_WorkOrderDetailContent> createState() =>
      _WorkOrderDetailScreenState();
}

class _WorkOrderDetailScreenState
    extends ConsumerState<_WorkOrderDetailContent> {
  Future<void>? _load;
  int? _repoKey;
  Future<List<WorkOrderTimelineEvent>>? _historico;
  Future<_VistoriaResumo?>? _vistoria;
  String? _vistoriaDe;

  /// Voltar para a lista. Quando a OS foi aberta por cima da lista (`push`), o
  /// `pop` devolve à MESMA lista, preservando filtro, busca e posição (tLista);
  /// em teste ou link profundo (sem lista embaixo), recria a lista.
  void _back() => context.canPop() ? context.pop() : context.go('/work-orders');

  Future<void> _ensureLoad(WorkOrderRepository repo) {
    final key = identityHashCode(repo);
    if (_load == null || _repoKey != key) {
      _repoKey = key;
      _load = repo.load();
      _historico = null;
      _vistoria = null;
      _vistoriaDe = null;
    }
    return _load!;
  }

  Future<_VistoriaResumo?> _loadVistoria(
    String checklistId,
    String woId,
  ) async {
    try {
      final repo = ref.read(checklistRepositoryProvider);
      final runs = await repo.getRunsForWorkOrder(woId);
      final schema = await repo.getCachedSchema(checklistId);
      return _VistoriaResumo(
        title: schema?.title ?? 'Vistoria da OS',
        complete: runs.any(
          (r) => r.status == MobileChecklistRunStatus.completed,
        ),
        coletaConcluida: isCollectionChecklistComplete(runs),
        started: runs.any(
          (r) => r.status == MobileChecklistRunStatus.inProgress,
        ),
      );
    } catch (_) {
      return const _VistoriaResumo(
        title: 'Vistoria da OS',
        complete: false,
        started: false,
      );
    }
  }

  Future<void> _unableToStart(WorkOrder wo) => showUnableToStartSheet(
    context,
    onSubmit: (reason, note) async {
      final repo = ref.read(workOrderRepositoryProvider);
      await repo.reportUnableToStart(
        localId: wo.localId,
        reason: reason,
        note: note,
      );
      if (!mounted) return;
      context.go('/work-orders');
    },
  );

  @override
  Widget build(BuildContext context) {
    final sessionAsync = ref.watch(bootstrapSessionProvider);
    final session = sessionAsync.maybeWhen(data: (v) => v, orElse: () => null);
    final repo = ref.watch(workOrderRepositoryProvider);

    if (session == null && sessionAsync.isLoading) {
      return _Esqueleto(onBack: _back);
    }

    final canRead = session == null
        ? false
        : const PermissionResolver().has(
            session.permissions,
            'work_orders:read',
          );

    if (!canRead) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            MobileScreenHeader(title: 'Detalhe da OS', onBack: _back),
            const Expanded(
              child: PermissionBlockedState(
                title: 'Acesso não permitido',
                message: 'Fale com o administrador da sua organização.',
              ),
            ),
          ],
        ),
      );
    }

    final permissions = session.permissions;
    const resolver = PermissionResolver();
    final canStatus = resolver.has(permissions, 'work_orders:status');
    final access = ref.watch(mobileScreenAccessProvider);
    final canExecute = access.allows(MobileScreen.towExecution);
    final canInspect = access.allows(MobileScreen.towInspection);
    final canApproval = resolver.has(permissions, 'work_orders:update');
    final canAssign = resolver.has(permissions, 'work_orders:assign');
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;

    return FutureBuilder<void>(
      future: _ensureLoad(repo),
      builder: (context, loadSnapshot) => ListenableBuilder(
        listenable: repo,
        builder: (context, _) {
          final wo = repo.findById(widget.workOrderId);
          if (wo == null) {
            if (loadSnapshot.connectionState != ConnectionState.done) {
              return _Esqueleto(onBack: _back);
            }
            return ErpScaffold(
              showAppBar: false,
              body: Column(
                children: [
                  MobileScreenHeader(title: 'Detalhe da OS', onBack: _back),
                  Expanded(
                    child: EmptyState(
                      key: const Key('detalhe-os-erro'),
                      icon: Icons.error_outline,
                      title: 'Não foi possível carregar',
                      message:
                          'Esta OS não está no aparelho. Volte à lista e atualize.',
                      action: OutlinedButton.icon(
                        onPressed: _back,
                        icon: const Icon(Icons.arrow_back),
                        label: const Text('Voltar para a lista'),
                      ),
                    ),
                  ),
                ],
              ),
            );
          }

          _historico ??= repo.loadTimeline(wo.localId);
          final checklistId = wo.checklistId;
          if (canInspect && checklistId != null && _vistoriaDe != checklistId) {
            _vistoriaDe = checklistId;
            _vistoria = _loadVistoria(checklistId, wo.localId);
          }

          return FutureBuilder<List<WorkOrderTimelineEvent>>(
            future: _historico,
            builder: (context, hist) => FutureBuilder<_VistoriaResumo?>(
              future: checklistId == null ? null : _vistoria,
              builder: (context, vist) {
                final props = _props(
                  wo: wo,
                  repo: repo,
                  offline: offline,
                  canStatus: canStatus,
                  canExecute: canExecute,
                  canInspect: canInspect,
                  canApproval: canApproval,
                  canAssign: canAssign,
                  historico: hist.connectionState == ConnectionState.done
                      ? (hist.data ?? const <WorkOrderTimelineEvent>[])
                      : null,
                  vistoria: vist.data,
                );
                return DetalheOsView(props: props);
              },
            ),
          );
        },
      ),
    );
  }

  /// A linha some para quem não pode ver, para OS que ainda não chegou ao
  /// servidor e sem sessão no servidor.
  Widget? _fotosAutoridade(BootstrapSession? session, WorkOrder wo) {
    final serverId = wo.serverId;
    final api = ref.watch(workOrderRemovalPhotosApiProvider);
    if (session == null ||
        serverId == null ||
        api == null ||
        !canSeeAuthorityRemovalPhotos(session)) {
      return null;
    }
    return WorkOrderRemovalPhotos(
      // Outra OS ou outra sessão recomeçam, sem os bytes de antes.
      key: ObjectKey((api, serverId)),
      api: api,
      workOrderId: serverId,
    );
  }

  DetalheOsViewProps _props({
    required WorkOrder wo,
    required WorkOrderRepository repo,
    required bool offline,
    required bool canStatus,
    required bool canExecute,
    required bool canInspect,
    required bool canApproval,
    required bool canAssign,
    required List<WorkOrderTimelineEvent>? historico,
    required _VistoriaResumo? vistoria,
  }) {
    final status = wo.status;
    final isFinal = status.isFinal;
    final acao = isFinal
        ? DetalheOsAcao.verHistorico
        : !canStatus || !canExecute
        ? DetalheOsAcao.nenhuma
        // No local, o atendimento ainda não começou: "Iniciar atendimento" também (abre a execução no passo "Coleta").
        : (status == WorkOrderStatus.scheduled ||
              status == WorkOrderStatus.dispatched)
        ? DetalheOsAcao.iniciar
        : DetalheOsAcao.continuar;
    final execute = '/work-orders/${wo.localId}/execute';
    final checklistId = wo.checklistId;
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    return DetalheOsViewProps(
      wo: wo,
      now: (widget.clock ?? DateTime.now)(),
      // O B-GUI-D1 já entrega o veículo atendido e o prazo no
      // modelo; os cartões aparecem quando a OS os tem. A placa é mascarada até
      // a chegada ser validada, e inteira depois (decisão do dono, 30/12).
      vehicle: wo.attendedVehiclePlateForDisplay == null
          ? null
          : DetalheOsVeiculo(
              plate: wo.attendedVehiclePlateForDisplay!,
              model: wo.attendedVehicleModel,
              color: wo.attendedVehicleColor,
            ),
      slaDueAt: wo.slaDueAt,
      offline: offline,
      pendingSync: wo.syncStatus == SyncStatus.pending,
      stale:
          !offline &&
          !repo.isPulling &&
          (repo.lastPullError != null || repo.lastPullIncomplete),
      onRefresh: () => repo.refresh(),
      towIntakeRevision:
          canExecute &&
              wo.serviceType == WorkOrderServiceType.tow &&
              MobileGates.towIntake.permite(session)
          ? FutureBuilder<bool>(
              future: hasRetainedTowIntakeRevision(
                repo,
                ref.read(syncQueueRepositoryProvider),
                wo,
                session?.user.userId,
              ),
              builder: (context, snapshot) {
                if (snapshot.connectionState != ConnectionState.done ||
                    snapshot.data != true) {
                  return const SizedBox.shrink();
                }
                return Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size.fromHeight(48),
                    ),
                    onPressed: () =>
                        context.push('/work-orders/${wo.localId}/conclusion'),
                    child: const Text('Consultar revisão da pré-entrada'),
                  ),
                );
              },
            )
          : null,
      conflictPanel: wo.syncStatus == SyncStatus.conflict
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const SyncStatusBanner(
                  status: SyncStatus.conflict,
                  message:
                      'Conflito ao enviar esta OS. Os dados do aparelho foram preservados.',
                ),
                const SizedBox(height: 8),
                WorkOrderConflictResolutionPanel(
                  workOrder: wo,
                  repository: repo,
                ),
              ],
            )
          : null,
      onBack: _back,
      acao: acao,
      onAcao: switch (acao) {
        DetalheOsAcao.iniciar ||
        DetalheOsAcao.continuar => () => context.go(execute),
        _ => null,
      },
      onUnableToStart:
          canExecute && canStatus && status == WorkOrderStatus.enRoute
          ? () => _unableToStart(wo)
          : null,
      onServiceDoor:
          canExecute && !isFinal && canStatus && showsProviderServiceDoor(wo)
          ? () => context.go('/work-orders/${wo.localId}/service')
          : null,
      onApprovalRequest: !isFinal && canApproval
          ? () => context.go('/work-orders/${wo.localId}/approval-request')
          : null,
      vistoria: !canInspect
          ? null
          : DetalheOsVistoria(
              title: checklistId == null
                  ? 'Abrir as vistorias da OS'
                  : (vistoria?.title ?? 'Vistoria da OS'),
              statusLabel: checklistId == null
                  ? null
                  : vistoria == null
                  ? 'Carregando'
                  : vistoria.complete
                  ? 'Concluída'
                  : vistoria.started
                  ? 'Em andamento'
                  : 'Não iniciada',
              tone: vistoria?.complete == true
                  ? PillTone.done
                  : vistoria?.started == true
                  ? PillTone.warning
                  : PillTone.info,
              // B-SAN3-14 (P4) — a coleta, explícita, pelo helper; sem vistoria vinculada, a lista de vistorias da OS.
              onOpen: () => context.push(
                checklistId == null
                    ? '/work-orders/${wo.localId}/checklists'
                    : checklistRunLocation(
                        checklistId: checklistId,
                        workOrderId: wo.localId,
                        kind: MobileChecklistRunKind.collection,
                      ),
              ),
            ),
      gpsEntrega: abrirGpsDaEntrega(
        wo,
        coletaConcluida: vistoria?.coletaConcluida ?? false,
      ),
      historico: historico,
      localizacao: session == null
          ? const SizedBox.shrink()
          : OperationalLocationCard(session: session, workOrder: wo),
      atribuicao: canAssign
          ? RegistryAssignmentSection(workOrder: wo, canAssign: canAssign)
          : null,
      fotosAutoridade: _fotosAutoridade(session, wo),
    );
  }
}

class _VistoriaResumo {
  const _VistoriaResumo({
    required this.title,
    required this.complete,
    required this.started,
    this.coletaConcluida = false,
  });

  final bool coletaConcluida;

  final String title;
  final bool complete;
  final bool started;
}

/// O carregamento (§7): o esqueleto do bloco branco e dos cartões.
class _Esqueleto extends StatelessWidget {
  const _Esqueleto({required this.onBack});

  final VoidCallback onBack;

  @override
  Widget build(BuildContext context) {
    Widget caixa(double h, {double? w, double r = 8}) => Container(
      width: w,
      height: h,
      margin: const EdgeInsets.only(bottom: 12),
      decoration: BoxDecoration(
        color: context.psCores.borda,
        borderRadius: BorderRadius.circular(r),
      ),
    );
    return ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          MobileScreenHeader(title: 'Detalhe da OS', onBack: onBack),
          Expanded(
            child: Semantics(
              key: const Key('detalhe-os-carregando'),
              label: 'Carregando a OS',
              child: ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  Align(
                    alignment: Alignment.centerLeft,
                    child: caixa(16, w: 84),
                  ),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: caixa(24, w: 190, r: 99),
                  ),
                  Align(
                    alignment: Alignment.centerLeft,
                    child: caixa(20, w: 150),
                  ),
                  caixa(76, r: 14),
                  caixa(150, r: 14),
                  caixa(58, r: 12),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// O cartão de conflito (o de hoje, com as 3 saídas; B-SAN3-26: "Chegada não confirmada")
// ---------------------------------------------------------------------------

class WorkOrderConflictResolutionPanel extends ConsumerStatefulWidget {
  const WorkOrderConflictResolutionPanel({
    required this.workOrder,
    required this.repository,
    super.key,
  });

  final WorkOrder workOrder;
  final WorkOrderRepository repository;

  @override
  ConsumerState<WorkOrderConflictResolutionPanel> createState() =>
      _WorkOrderConflictResolutionPanelState();
}

class _WorkOrderConflictResolutionPanelState
    extends ConsumerState<WorkOrderConflictResolutionPanel> {
  bool _resolving = false;

  @override
  Widget build(BuildContext context) {
    final service = ref.watch(workOrderConflictResolutionServiceProvider);
    return FutureBuilder<List<SyncAction>>(
      future: service.conflictsForWorkOrder(
        tenantId: widget.workOrder.tenantId,
        localId: widget.workOrder.localId,
      ),
      builder: (context, snapshot) {
        final conflicts = snapshot.data ?? const <SyncAction>[];
        // B-SAN3-26 (C26-02, N-02) — chegada recusada pela placa: o cartão mostra o motivo e UMA saída.
        final checkinRedo = conflicts.any(isCheckinRefusalAction);
        if (checkinRedo) return _checkinRedoCard(context, service, conflicts);
        // B-REQUISITOS-OS-PATIO-APP — a criação voltou por causa do pátio: UMA saída, escolher o pátio.
        final yardAction = conflicts.where(isYardChoiceConflict).firstOrNull;
        if (yardAction != null) return _yardCard(context, yardAction);
        final vehicleAction = conflicts
            .where(isVehicleChoiceConflict)
            .firstOrNull;
        if (vehicleAction != null) {
          return _vehicleCard(context, vehicleAction);
        }
        final safeMessage = _firstSafeMessage(conflicts);
        final canAcceptServer = conflicts.any(_hasRemoteReference);

        return CampoCartaoTom(
          key: const Key('work-order-conflict-resolution-card'),
          tom: CampoTom.erro,
          builder: (context) => Padding(
            padding: const EdgeInsets.all(12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  children: [
                    const Icon(Icons.warning_amber_outlined),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Esta OS mudou na central',
                        style: Theme.of(context).textTheme.titleSmall,
                      ),
                    ),
                    const OperationalStatusChip(
                      label: 'Conflito',
                      status: 'danger',
                    ),
                  ],
                ),
                const SizedBox(height: 8),
                Text(
                  'Situação no aparelho: ${detalheOsSituacao(widget.workOrder.status)}',
                ),
                if (safeMessage != null) Text(safeMessage),
                const SizedBox(height: 12),
                FilledButton.icon(
                  key: const Key('work-order-conflict-keep-local'),
                  onPressed: _resolving
                      ? null
                      : () => _resolve(
                          service,
                          WorkOrderConflictResolution.keepLocalAndRetry,
                        ),
                  icon: const Icon(Icons.refresh),
                  label: const Text('Ficar com a minha'),
                ),
                const SizedBox(height: 8),
                OutlinedButton.icon(
                  key: const Key('work-order-conflict-accept-server'),
                  onPressed: _resolving || !canAcceptServer
                      ? null
                      : () => _resolve(
                          service,
                          WorkOrderConflictResolution.acceptServer,
                          clientActionId: conflicts
                              .firstWhere(_hasRemoteReference)
                              .clientActionId,
                        ),
                  icon: const Icon(Icons.cloud_download_outlined),
                  label: const Text('Ficar com a da central'),
                ),
                const SizedBox(height: 8),
                TextButton.icon(
                  key: const Key('work-order-conflict-manual-review'),
                  onPressed: _resolving
                      ? null
                      : () => _resolve(
                          service,
                          WorkOrderConflictResolution.manualReview,
                        ),
                  icon: const Icon(Icons.fact_check_outlined),
                  label: const Text('Pedir à central'),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _yardCard(BuildContext context, SyncAction action) {
    return CampoCartaoTom(
      key: const Key('work-order-yard-conflict-card'),
      tom: CampoTom.erro,
      builder: (context) => Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.warning_amber_outlined),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Falta o pátio desta OS',
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                ),
                const OperationalStatusChip(
                  label: 'Conflito',
                  status: 'danger',
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(yardConflictText(action)),
            const SizedBox(height: 12),
            FilledButton.icon(
              key: const Key('work-order-yard-choose'),
              onPressed: _resolving ? null : () => _chooseYard(action),
              icon: const Icon(Icons.warehouse_outlined),
              label: const Text('Escolher o pátio'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _chooseYard(SyncAction action) async {
    setState(() => _resolving = true);
    try {
      await chooseWorkOrderYard(context, ref, action);
    } finally {
      if (mounted) setState(() => _resolving = false);
    }
  }

  /// F25 — a criação voltou por causa do veículo: UMA saída, responder e reenviar.
  Widget _vehicleCard(BuildContext context, SyncAction action) {
    return CampoCartaoTom(
      key: const Key('work-order-vehicle-conflict-card'),
      tom: CampoTom.erro,
      builder: (context) => Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.warning_amber_outlined),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Falta o veículo desta OS',
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                ),
                const OperationalStatusChip(
                  label: 'Conflito',
                  status: 'danger',
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(vehicleConflictText(action)),
            const SizedBox(height: 12),
            FilledButton.icon(
              key: const Key('work-order-vehicle-answer'),
              onPressed: _resolving ? null : () => _answerVehicle(action),
              icon: const Icon(Icons.directions_car_outlined),
              label: const Text('Informar o veículo'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _answerVehicle(SyncAction action) async {
    setState(() => _resolving = true);
    try {
      await answerWorkOrderVehicle(context, ref, action);
    } finally {
      if (mounted) setState(() => _resolving = false);
    }
  }

  Widget _checkinRedoCard(
    BuildContext context,
    WorkOrderConflictResolutionService service,
    List<SyncAction> conflicts,
  ) {
    final refused = conflicts.firstWhere(isCheckinRefusalAction);
    return CampoCartaoTom(
      key: const Key('work-order-checkin-redo-card'),
      tom: CampoTom.erro,
      builder: (context) => Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.warning_amber_outlined),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Chegada não confirmada',
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                ),
                const OperationalStatusChip(
                  label: 'Conflito',
                  status: 'danger',
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              checkinRefusalMessage(refused.lastErrorCode),
              key: const Key('work-order-checkin-redo-reason'),
            ),
            const SizedBox(height: 12),
            FilledButton.icon(
              key: const Key('work-order-checkin-redo'),
              onPressed: _resolving ? null : () => _redoCheckin(service),
              icon: const Icon(Icons.pin_outlined),
              label: const Text('Confirmar a placa de novo'),
            ),
          ],
        ),
      ),
    );
  }

  /// B-SAN3-26 — desfaz a chegada recusada e reabre o diálogo da placa. O GPS é lido e o diálogo é aberto ANTES de o
  /// repositório recarregar: ao recarregar, a OS deixa de estar em conflito e este cartão sai da tela.
  Future<void> _redoCheckin(WorkOrderConflictResolutionService service) async {
    final repository = widget.repository;
    final gps = readGpsAvailability(ref);
    setState(() => _resolving = true);
    try {
      final restored = await service.undoRefusedCheckin(
        tenantId: widget.workOrder.tenantId,
        localId: widget.workOrder.localId,
      );
      final gpsOk = await gps;
      if (restored == null || !mounted) {
        await repository.refreshLocalState();
        return;
      }
      final dialog = showArrivalConfirmationDialog(
        context,
        restored,
        gpsOk: gpsOk,
      );
      await repository.refreshLocalState();
      final confirmation = await dialog;
      if (confirmation == null) return;
      await repository.updateStatus(
        restored.localId,
        WorkOrderStatus.arrived,
        lastDigits: confirmation.lastDigits,
      );
    } on StateError catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message.toString())));
    } finally {
      if (mounted) setState(() => _resolving = false);
    }
  }

  bool _hasRemoteReference(SyncAction action) {
    for (final key in const ['result_ref', 'server_id', 'work_order_id']) {
      final value = action.payload[key];
      if (value is String &&
          value.trim().isNotEmpty &&
          !value.toLowerCase().startsWith('wo-local-')) {
        return true;
      }
    }
    return false;
  }

  String? _firstSafeMessage(List<SyncAction> conflicts) {
    for (final action in conflicts) {
      final message = action.lastSafeError;
      if (message == 'Conflito remoto exige decisão manual.') {
        return 'Escolha Ficar com a minha para reenviar ou Ficar com a da central para atualizar a OS.';
      }
      if (message != null && message.trim().isNotEmpty) return message;
    }
    return null;
  }

  Future<void> _resolve(
    WorkOrderConflictResolutionService service,
    WorkOrderConflictResolution resolution, {
    String? clientActionId,
  }) async {
    setState(() => _resolving = true);
    try {
      await service.resolve(
        tenantId: widget.workOrder.tenantId,
        localId: widget.workOrder.localId,
        resolution: resolution,
        clientActionId: clientActionId,
      );
      await widget.repository.refreshLocalState();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Decisão de conflito registrada.')),
      );
    } on StateError catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.message.toString())));
    } on ApiError catch (error) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(error.safeMessage)));
    } finally {
      if (mounted) setState(() => _resolving = false);
    }
  }
}

// ---------------------------------------------------------------------------
// "Escolher o pátio" (B-REQUISITOS-OS-PATIO-APP): a saída do conflito de pátio, aqui e na Sincronização
// ---------------------------------------------------------------------------

/// A pessoa escolhe, a MESMA ação volta para a fila com o pátio e, com internet, segue na hora. Devolve `true` quando a
/// escolha foi gravada; [onSynced] roda quando o envio termina.
///
/// Tudo o que vem depois do diálogo é lido antes dele: ao gravar, a OS sai de "conflito" e o cartão some da tela.
Future<bool> chooseWorkOrderYard(
  BuildContext context,
  WidgetRef ref,
  SyncAction action, {
  VoidCallback? onSynced,
}) async {
  final service = ref.read(workOrderConflictResolutionServiceProvider);
  final repository = ref.read(workOrderRepositoryProvider);
  final sync = ref.read(autoSyncCoordinatorProvider.notifier);
  final container = ProviderScope.containerOf(context, listen: false);
  final messenger = ScaffoldMessenger.maybeOf(context);
  void say(String text) =>
      messenger?.showSnackBar(SnackBar(content: Text(text)));

  final yard = await showDialog<WorkOrderYardOption>(
    context: context,
    builder: (_) => _WorkOrderYardDialog(action: action),
  );
  if (yard == null) return false;

  final bool saved;
  try {
    saved = await service.chooseYardAndRetry(
      tenantId: action.tenantId,
      clientActionId: action.clientActionId,
      yard: yard,
    );
  } on SyncOwnershipError {
    say('Só quem criou esta OS pode escolher o pátio.');
    return false;
  }
  await repository.refreshLocalState();
  if (!saved) {
    say('Esta OS já não espera o pátio.');
    return false;
  }

  if (container.read(networkStatusProvider) == NetworkStatus.offline) {
    say('Pátio guardado. A OS segue quando a internet voltar.');
    return true;
  }
  say('Pátio guardado. Enviando a OS.');
  unawaited(
    sync.triggerManual().then((_) async {
      await repository.refreshLocalState();
      onSynced?.call();
    }),
  );
  return true;
}

class _WorkOrderYardDialog extends ConsumerStatefulWidget {
  const _WorkOrderYardDialog({required this.action});

  final SyncAction action;

  @override
  ConsumerState<_WorkOrderYardDialog> createState() =>
      _WorkOrderYardDialogState();
}

class _WorkOrderYardDialogState extends ConsumerState<_WorkOrderYardDialog> {
  String? _chosenId;

  @override
  Widget build(BuildContext context) {
    final yard = watchWorkOrderYards(ref).effectiveYard(_chosenId);
    return AlertDialog(
      title: const Text('Escolher o pátio'),
      scrollable: true,
      content: SizedBox(
        width: double.maxFinite,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(yardConflictText(widget.action)),
            const SizedBox(height: 16),
            WorkOrderYardField(
              chosenId: _chosenId,
              onChosen: (id) => setState(() => _chosenId = id),
              unavailableMessage:
                  'Não foi possível carregar os seus pátios. Conecte à internet e tente de novo.',
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancelar'),
        ),
        FilledButton(
          key: const Key('work-order-yard-confirm'),
          onPressed: yard == null
              ? null
              : () => Navigator.of(context).pop(yard),
          child: const Text('Enviar com este pátio'),
        ),
      ],
    );
  }
}

/// F25 — a saída do conflito de veículo, no detalhe da OS e na Sincronização. A MESMA ação volta para a fila com a
/// resposta e, com internet, segue na hora.
Future<bool> answerWorkOrderVehicle(
  BuildContext context,
  WidgetRef ref,
  SyncAction action, {
  VoidCallback? onSynced,
}) async {
  final service = ref.read(workOrderConflictResolutionServiceProvider);
  final repository = ref.read(workOrderRepositoryProvider);
  final sync = ref.read(autoSyncCoordinatorProvider.notifier);
  final container = ProviderScope.containerOf(context, listen: false);
  final messenger = ScaffoldMessenger.maybeOf(context);
  void say(String text) =>
      messenger?.showSnackBar(SnackBar(content: Text(text)));

  final answer = await showDialog<({bool isVehicle, String plate})>(
    context: context,
    builder: (_) => _WorkOrderVehicleDialog(action: action),
  );
  if (answer == null) return false;

  final bool saved;
  try {
    saved = await service.answerVehicleAndRetry(
      tenantId: action.tenantId,
      clientActionId: action.clientActionId,
      isVehicle: answer.isVehicle,
      plate: answer.plate,
    );
  } on SyncOwnershipError {
    say('Só quem criou esta OS pode informar o veículo.');
    return false;
  }
  await repository.refreshLocalState();
  if (!saved) {
    say('Esta OS já não espera o veículo.');
    return false;
  }

  if (container.read(networkStatusProvider) == NetworkStatus.offline) {
    say('Veículo guardado. A OS segue quando a internet voltar.');
    return true;
  }
  say('Veículo guardado. Enviando a OS.');
  unawaited(
    sync.triggerManual().then((_) async {
      await repository.refreshLocalState();
      onSynced?.call();
    }),
  );
  return true;
}

class _WorkOrderVehicleDialog extends StatefulWidget {
  const _WorkOrderVehicleDialog({required this.action});

  final SyncAction action;

  @override
  State<_WorkOrderVehicleDialog> createState() =>
      _WorkOrderVehicleDialogState();
}

class _WorkOrderVehicleDialogState extends State<_WorkOrderVehicleDialog> {
  final _formKey = GlobalKey<FormState>();
  late final _plate = TextEditingController(
    text:
        widget.action.payload[WorkOrderVehicleContract.plateField] as String? ??
        '',
  );
  late bool? _isVehicle =
      widget.action.payload[WorkOrderVehicleContract.flagField] as bool?;

  @override
  void dispose() {
    _plate.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Informar o veículo'),
      scrollable: true,
      content: SizedBox(
        width: double.maxFinite,
        child: Form(
          key: _formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(vehicleConflictText(widget.action)),
              const SizedBox(height: 16),
              WorkOrderVehicleFields(
                isVehicle: _isVehicle,
                onAnswer: (value) => setState(() => _isVehicle = value),
                plateController: _plate,
              ),
            ],
          ),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancelar'),
        ),
        FilledButton(
          key: const Key('work-order-vehicle-confirm'),
          onPressed: () {
            if (!_formKey.currentState!.validate()) return;
            Navigator.of(
              context,
            ).pop((isVehicle: _isVehicle!, plate: _plate.text.trim()));
          },
          child: const Text('Enviar'),
        ),
      ],
    );
  }
}

String vehicleConflictText(SyncAction action) =>
    WorkOrderVehicleContract.conflictMessage(action.lastErrorCode) ??
    'Informe se esta OS é de veículo.';

/// O motivo do conflito em linguagem de quem usa, com o nome do pátio recusado quando o aparelho o conhece.
String yardConflictText(SyncAction action) {
  final name = WorkOrderYardContract.yardNameOf(action.payload);
  if (action.lastErrorCode == WorkOrderYardContract.yardNotAvailable &&
      name != null) {
    return 'O pátio "$name" não está disponível para você. Escolha outro.';
  }
  return WorkOrderYardContract.conflictMessage(action.lastErrorCode) ??
      'Escolha o pátio responsável por esta OS.';
}
