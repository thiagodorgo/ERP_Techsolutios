import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/app_entry_provider.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/evidence/evidence_picker.dart';
import '../../../core/location/gps_service.dart';
import '../../../core/network/api_error.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../core/sync/sync_action_routing.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_stalled_resolver.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../checklists/data/checklist_repository.dart';
import '../../checklists/domain/checklist_models.dart';
import '../../campo/domain/campo_os.dart';
import '../../../shared/ui/campo_kit.dart';
import '../../campo/ui/checkin_chegada_tela.dart';
import '../../checklists/ui/checklist_navigation.dart';
import '../../prestador/domain/prestador_flow.dart';
import '../data/work_order_repository.dart';
import '../domain/work_order_conclusion.dart';
import '../domain/work_order_models.dart';
import '../domain/work_order_steps.dart';
import 'abrir_no_gps_button.dart';
import 'checkin_confirm_dialog.dart';
import 'detalhe_os_view.dart'
    show detalheOsHora, detalheOsJanela, detalheOsServico;
import 'work_order_conclusion_screen.dart' show TowSend, readTowSend;
import 'work_order_detail_screen.dart' show WorkOrderConflictResolutionPanel;
import 'work_order_operational_map_screen.dart';
import 'work_order_stepper.dart';

/// A OS ainda está na chegada (antes do atendimento).
bool _antesDoAtendimento(WorkOrderStatus s) => switch (s) {
  WorkOrderStatus.scheduled ||
  WorkOrderStatus.dispatched ||
  WorkOrderStatus.enRoute ||
  WorkOrderStatus.arrived => true,
  _ => false,
};

const kCheckinChegadaNaFila =
    'Chegada salva no aparelho. Ela vai para o servidor quando o sinal '
    'voltar, e o servidor confere a placa de novo.';
const kCheckinPendente =
    'Alterações salvas no aparelho, aguardando envio ao servidor.';

// ---------------------------------------------------------------------------
// Data container for OS + checklist runs
// ---------------------------------------------------------------------------

/// B-SAN3-14 — a pré-carga das vistorias ao abrir a tela. Ela corre AO LADO da
/// leitura local (J-546, C3-F8): a tela abre com o que está no aparelho, e a
/// resposta do servidor chega depois.
enum _Refresh {
  /// O aparelho está perguntando ao servidor.
  checking,

  /// O servidor respondeu.
  done,

  /// Sem conexão: a rede estava fora ou a pergunta não saiu do aparelho.
  offline,

  /// Com conexão, a pergunta falhou (tempo esgotado, recusa): estado 10.
  failed,
}

class _ExecData {
  const _ExecData({
    required this.wo,
    required this.runs,
    required this.evidences,
    this.schemas = const {},
    this.queuedRunIds = const {},
    this.refresh = _Refresh.done,
    this.collectionDamages = 0,
  });

  final WorkOrder wo;
  final List<MobileChecklistRun> runs;
  final List<WorkOrderEvidence> evidences;

  /// C3-F1 — os modelos em cache no aparelho, por checklistId: o nome e os
  /// campos obrigatórios do subtítulo de cada cartão.
  final Map<String, MobileChecklistSchema> schemas;

  /// C3-F2 — as execuções com ação de vistoria ainda na fila do aparelho.
  final Set<String> queuedRunIds;

  final _Refresh refresh;

  /// Avarias marcadas na coleta (resumo da rota até o pátio).
  final int collectionDamages;

  bool get checking => refresh == _Refresh.checking;

  /// A pré-carga falhou COM conexão: os dados podem estar desatualizados.
  bool get refreshFailed => refresh == _Refresh.failed;

  /// O servidor não confirmou as vistorias (sem sinal ou falha).
  bool get deliveryUnverified =>
      refresh == _Refresh.offline || refresh == _Refresh.failed;

  bool isQueued(MobileChecklistRun? run) =>
      run != null && queuedRunIds.contains(run.localId);

  bool get hasQueuedTowRuns =>
      isTow && (isQueued(collectionRun) || isQueued(confirmedDelivery));

  /// Estado 8 da opção A: a entrega local que o servidor ainda não liberou
  /// tem "Atualizar" (depois de o servidor responder).
  bool get canRefreshAwaiting =>
      deliveryRun != null && refresh == _Refresh.done;

  bool get isTow => wo.serviceType == WorkOrderServiceType.tow;

  bool get isChecklistComplete =>
      runs.any((r) => r.status == MobileChecklistRunStatus.completed);

  bool get isChecklistStarted =>
      runs.any((r) => r.status == MobileChecklistRunStatus.inProgress);

  // B-SAN3-14 — as duas fases. Entre runs da mesma fase, vale a primeira
  // com serverId (R-R2-02(iv)).
  MobileChecklistRun? _pick(MobileChecklistRunKind kind) {
    final ofKind = runs.where((r) => r.kind == kind);
    return ofKind.where(_hasServerRunId).firstOrNull ?? ofKind.firstOrNull;
  }

  MobileChecklistRun? get collectionRun =>
      _pick(MobileChecklistRunKind.collection);

  MobileChecklistRun? get deliveryRun => _pick(MobileChecklistRunKind.delivery);

  /// R-R2-02(ii) — só a entrega que o SERVIDOR confirmou (com serverId)
  /// exige, trava, acende passo e libera a comparação.
  MobileChecklistRun? get confirmedDelivery =>
      _hasServerRunId(deliveryRun) ? deliveryRun : null;

  bool get isCollectionComplete => isCollectionChecklistComplete(runs);

  bool get isDeliveryComplete =>
      confirmedDelivery?.status == MobileChecklistRunStatus.completed;

  // P5 + Pergunta 2 (a): a entrega só é exigida quando existe.
  bool get deliveryRequired => confirmedDelivery != null;

  bool get deliveryGateOpen => !deliveryRequired || isDeliveryComplete;

  bool get canConclude =>
      wo.checklistId == null || (isCollectionComplete && deliveryGateOpen);

  // R-D1 — a comparação usa UM schema: só com as duas do mesmo modelo.
  bool get bothPhasesKnown =>
      collectionRun != null && confirmedDelivery != null;

  bool get sameModel =>
      collectionRun?.checklistId == confirmedDelivery?.checklistId;

  bool get canCompare => bothPhasesKnown && sameModel;

  bool get _deliveryStarted {
    final delivery = confirmedDelivery;
    if (delivery == null) return false;
    return _hasAnswers(delivery) ||
        delivery.status == MobileChecklistRunStatus.completed;
  }

  // P3 — a perna do guincho, função pura das vistorias confirmadas.
  TowLeg get towLeg => isTow
      ? deriveTowLeg(
          deliveryConfirmed: confirmedDelivery != null,
          collectionComplete: isCollectionComplete,
          deliveryStarted: _deliveryStarted,
        )
      : TowLeg.none;
}

bool _hasServerRunId(MobileChecklistRun? run) =>
    (run?.serverId?.trim() ?? '').isNotEmpty;

// R-A5 — a run pré-carregada sem resposta é "não iniciada", não "em andamento".
bool _hasAnswers(MobileChecklistRun r) => r.answers.isNotEmpty;

// ---------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------

class WorkOrderExecuteScreen extends ConsumerStatefulWidget {
  const WorkOrderExecuteScreen({required this.workOrderId, super.key});

  final String workOrderId;

  @override
  ConsumerState<WorkOrderExecuteScreen> createState() =>
      _WorkOrderExecuteScreenState();
}

class _WorkOrderExecuteScreenState
    extends ConsumerState<WorkOrderExecuteScreen> {
  bool _isLoading = false;
  String? _safeError;
  Future<_ExecData>? _dataFuture;
  int? _repoKey;

  // B-SAN3-14 (R-A5; J-546, C3-F8) — a pré-carga roda uma vez ao abrir a tela,
  // e de novo em "Atualizar" ou quando o sinal volta. Ela nunca segura a
  // leitura do aparelho: quando responde, a tela relê o aparelho.
  _Refresh _refresh = _Refresh.done;
  bool _refreshStarted = false;
  int _refreshRound = 0;

  Future<_ExecData> _ensureFuture(
    WorkOrderRepository woRepo,
    ChecklistRepository clRepo,
  ) {
    final key = identityHashCode(woRepo) ^ identityHashCode(clRepo);
    if (_dataFuture == null || _repoKey != key) {
      if (_repoKey != key) _refreshStarted = false;
      _repoKey = key;
      _dataFuture = _loadData(woRepo, clRepo);
    }
    return _dataFuture!;
  }

  Future<_ExecData> _loadData(
    WorkOrderRepository woRepo,
    ChecklistRepository clRepo,
  ) async {
    await woRepo.load();
    final wo = woRepo.findById(widget.workOrderId);
    if (wo == null) throw StateError('Ordem de serviço não encontrada.');
    final towWithChecklist =
        wo.checklistId != null && wo.serviceType == WorkOrderServiceType.tow;
    if (towWithChecklist && !_refreshStarted) {
      _refreshStarted = true;
      _startRefresh(clRepo, wo);
    }
    final runs = wo.checklistId != null
        ? await clRepo.getRunsForWorkOrder(widget.workOrderId)
        : <MobileChecklistRun>[];
    final evidences = await woRepo.loadEvidence(widget.workOrderId);
    final schemas = <String, MobileChecklistSchema>{};
    var queued = const <String>{};
    if (towWithChecklist) {
      for (final id in {wo.checklistId!, for (final r in runs) r.checklistId}) {
        final schema = await clRepo.getCachedSchema(id);
        if (schema != null) schemas[id] = schema;
      }
      queued = await clRepo.localRunIdsWithPendingActions(widget.workOrderId);
    }
    // A mesma escolha de _ExecData.collectionRun (a com serverId primeiro).
    final coletas = runs.where(
      (r) => r.kind == MobileChecklistRunKind.collection,
    );
    final coleta =
        coletas.where(_hasServerRunId).firstOrNull ?? coletas.firstOrNull;
    final damages = towWithChecklist && coleta != null
        ? (await clRepo.getMarkers(coleta.localId)).length
        : 0;
    return _ExecData(
      wo: wo,
      collectionDamages: damages,
      runs: runs,
      evidences: evidences,
      schemas: schemas,
      queuedRunIds: queued,
      refresh: towWithChecklist ? _refresh : _Refresh.done,
    );
  }

  // Sem conexão conhecida, nem pergunta; com conexão, pergunta em segundo
  // plano. A resposta mais nova é a que vale.
  void _startRefresh(ChecklistRepository clRepo, WorkOrder wo) {
    final round = ++_refreshRound;
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) {
      _refresh = _Refresh.offline;
      return;
    }
    _refresh = _Refresh.checking;
    unawaited(_runRefresh(clRepo, wo, round));
  }

  Future<void> _runRefresh(
    ChecklistRepository clRepo,
    WorkOrder wo,
    int round,
  ) async {
    _Refresh outcome;
    try {
      await clRepo.prefetchRunsForWorkOrder(
        wo.localId,
        serverWorkOrderId: wo.serverId,
      );
      outcome = _Refresh.done;
    } on ApiNetworkError {
      outcome = _Refresh.offline;
    } catch (_) {
      outcome = _Refresh.failed;
    }
    if (!mounted || round != _refreshRound) return;
    // Relê o aparelho; o FutureBuilder mantém o dado anterior enquanto isso.
    setState(() {
      _refresh = outcome;
      _dataFuture = null;
    });
  }

  // "Atualizar" e a volta do sinal: pergunta de novo ao servidor.
  void _refreshNow() => setState(() {
    _refreshStarted = false;
    _dataFuture = null;
  });

  void _openChecklist(WorkOrder wo) =>
      _openRun(wo.checklistId!, wo.localId, MobileChecklistRunKind.collection);

  void _openRun(
    String checklistId,
    String workOrderId,
    MobileChecklistRunKind kind,
  ) {
    setState(() => _dataFuture = null);
    context.push(
      checklistRunLocation(
        checklistId: checklistId,
        workOrderId: workOrderId,
        kind: kind,
      ),
    );
  }

  // B-APP-PONTA-A-PONTA FP-3 — guarda a chegada no aparelho e só então abre a
  // vistoria de entrega. Sem conseguir guardar, avisa e não segue.
  Future<void> _registerYardArrival(
    WorkOrderRepository repo,
    String checklistId,
    String localId,
  ) async {
    if (_isLoading) return;
    setState(() {
      _isLoading = true;
      _safeError = null;
    });
    var registered = false;
    try {
      await repo.registerYardArrival(localId);
      registered = true;
    } catch (_) {
      if (mounted) {
        setState(
          () => _safeError =
              'Não foi possível registrar a chegada. Tente novamente.',
        );
      }
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
    if (registered && mounted) {
      _openRun(checklistId, localId, MobileChecklistRunKind.delivery);
    }
  }

  // B-SAN3-16 (P7, Pergunta 3 = A) — "Solicitar aprovação" leva ao pedido de aprovação que o servidor recebe (a mesma
  // rota do detalhe da OS). Não enfileira mudança de status: o servidor não tem "aguardando aprovação".
  void _openApprovalRequest(WorkOrder wo) =>
      context.go('/work-orders/${wo.localId}/approval-request');

  void _openComparison(_ExecData data) {
    context.push(
      checklistComparisonLocation(
        checklistId: data.collectionRun!.checklistId,
        workOrderId: data.wo.localId,
      ),
    );
  }

  Future<void> _doTransition(
    WorkOrderRepository repo,
    WorkOrder wo,
    WorkOrderStatus next,
  ) async {
    setState(() {
      _isLoading = true;
      _safeError = null;
    });
    try {
      await repo.updateStatus(wo.localId, next);
      if (mounted) context.go('/work-orders/${widget.workOrderId}');
    } on StateError catch (e) {
      setState(() => _safeError = e.message);
    } on ApiError catch (e) {
      setState(() => _safeError = e.safeMessage);
    } catch (_) {
      setState(
        () =>
            _safeError = 'Não foi possível alterar o status. Tente novamente.',
      );
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  Future<void> _attachEvidence(WorkOrderRepository woRepo) async {
    if (!mounted) return;
    final source = await showEvidenceSourcePicker(context);
    if (source == null || !mounted) return;
    final picker = ref.read(evidencePickerProvider);
    final EvidencePickerResult? result;
    try {
      result = await picker.pickImage(source);
    } on EvidenceTooLargeException {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(const SnackBar(content: Text(kEvidenceTooLargeMessage)));
      }
      return;
    }
    if (result == null || !mounted) return;
    try {
      await woRepo.attachEvidence(
        workOrderLocalId: widget.workOrderId,
        fileName: result.fileName,
        mimeType: result.mimeType,
        sizeBytes: result.sizeBytes,
        captureSource: result.captureSource.name,
        checksum: result.sha256,
        bytes: result.bytes,
      );
      setState(() => _dataFuture = null);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Erro ao registrar evidência: $e')),
        );
      }
    }
  }

  /// F5 — com a liberação da pré-entrada o guincheiro a preenche na conclusão;
  /// sem ela, conclui como hoje.
  Future<void> _concluir(
    WorkOrderRepository repo,
    _ExecData data,
    BootstrapSession? session,
  ) async {
    if (data.isTow && MobileGates.towIntake.permite(session)) {
      context.go('/work-orders/${widget.workOrderId}/conclusion');
      return;
    }
    await _doComplete(repo, data);
  }

  Future<void> _doComplete(WorkOrderRepository repo, _ExecData data) async {
    // B-SAN3-15b (P8) — o prestador conclui pela tela de conclusão: um caminho só, para o
    // diagnóstico e o serviço executado irem na mensagem. Nada é enfileirado aqui.
    final viaConclusion = isProviderFlow(data.wo);
    if (viaConclusion) {
      context.go('/work-orders/${widget.workOrderId}/conclusion');
      return;
    }
    setState(() {
      _isLoading = true;
      _safeError = null;
    });
    try {
      await repo.completeWorkOrder(
        data.wo.localId,
        checklistComplete: data.isCollectionComplete,
        deliveryComplete: data.deliveryGateOpen,
      );
      if (mounted) context.go('/work-orders/${widget.workOrderId}');
    } on StateError catch (e) {
      setState(() => _safeError = e.message);
    } on ApiError catch (e) {
      setState(() => _safeError = e.safeMessage);
    } catch (_) {
      setState(
        () => _safeError = 'Não foi possível concluir a OS. Tente novamente.',
      );
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }

  // ---------------------------------------------------------------------------
  // B-GUI-FID1 — o check-in, a 1ª etapa da execução (antes vivia no detalhe da OS). A regra é a de hoje, gravada na
  // F0 (`bguifid1_f0_caracterizacao_test.dart`): as mesmas mudanças de situação, a mesma conferência da placa.
  // ---------------------------------------------------------------------------

  Future<void> _checkinStatus(
    WorkOrder wo,
    WorkOrderStatus next, {
    String? lastDigits,
  }) async {
    setState(() => _isLoading = true);
    try {
      await ref
          .read(workOrderRepositoryProvider)
          .updateStatus(wo.localId, next, lastDigits: lastDigits);
    } on StateError catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(e.message.toString())));
    } finally {
      if (mounted) {
        setState(() {
          _isLoading = false;
          _dataFuture = null;
        });
      }
    }
  }

  /// "Cheguei ao local": o GPS é lido antes de abrir o diálogo da placa; quem confere a placa é o servidor.
  Future<void> _checkinArrive(WorkOrder wo) async {
    final gpsOk = await readGpsAvailability(ref);
    if (!mounted) return;
    final confirmation = await showArrivalConfirmationDialog(
      context,
      wo,
      gpsOk: gpsOk,
    );
    if (confirmation == null || !mounted) return;
    await _checkinStatus(
      wo,
      WorkOrderStatus.arrived,
      lastDigits: confirmation.lastDigits,
    );
  }

  Future<void> _checkinUnableToStart(WorkOrder wo) => showUnableToStartSheet(
    context,
    onSubmit: (reason, note) async {
      await ref
          .read(workOrderRepositoryProvider)
          .reportUnableToStart(localId: wo.localId, reason: reason, note: note);
      if (!mounted) return;
      context.go('/work-orders');
    },
  );

  /// MB-4c — a tela aprovada de chegada. Só desenha: as escritas, o diálogo da
  /// placa e a folha "Não foi possível iniciar" são os mesmos de antes.
  Widget _checkinView({
    required _ExecData data,
    required WorkOrderStatus status,
    required bool offline,
    required WorkOrderRepository woRepo,
  }) {
    final wo = data.wo;
    final etapa = switch (status) {
      WorkOrderStatus.enRoute => CheckinEtapa.rota,
      WorkOrderStatus.arrived => CheckinEtapa.noLocal,
      _ => CheckinEtapa.iniciar,
    };
    final noLocal = etapa == CheckinEtapa.noLocal;
    final pendente = wo.syncStatus == SyncStatus.pending;
    final telefone = wo.customerPhone?.trim();
    final chegada = wo.arrivedAt;
    final semGps = ref.watch(gpsAvailableProvider).asData?.value == false;
    return CheckinChegadaTela(
      os: CampoOs(
        codigo: wo.code,
        servico: detalheOsServico(wo),
        cliente: wo.customerName,
        veiculo: CampoVeiculo(
          placa: wo.attendedVehiclePlateMasked,
          tipo: null,
          modelo: wo.attendedVehicleModel,
          cor: wo.attendedVehicleColor,
        ),
        endereco: wo.serviceAddress,
        janela: detalheOsJanela(wo.scheduledAt, wo.slaDueAt) ?? '',
        contatoTelefone: telefone == null || telefone.isEmpty ? null : telefone,
      ),
      etapa: etapa,
      guincho: wo.serviceType == WorkOrderServiceType.tow,
      passo: workOrderActiveStepIndex(wo.serviceType, wo.status),
      situacao: offline ? CampoSituacao.offline : CampoSituacao.normal,
      naFila: 0,
      minutosAtualizado: null,
      seloTexto: noLocal && pendente ? 'No local · na fila' : null,
      horaChegada: chegada == null ? null : detalheOsHora(chegada),
      localizacaoDesligada: semGps,
      envioPendente: !pendente
          ? null
          : noLocal
          ? kCheckinChegadaNaFila
          : kCheckinPendente,
      botaoGps: noLocal
          ? null
          : AbrirNoGpsBotao(
              key: const Key('abrir-gps-checkin'),
              wo: wo,
              compacto: true,
            ),
      avisos: [
        if (wo.syncStatus == SyncStatus.conflict) ...[
          WorkOrderConflictResolutionPanel(workOrder: wo, repository: woRepo),
          const SizedBox(height: 12),
        ],
        if (_safeError != null)
          CampoFaixa(
            tom: CampoTom.erro,
            icone: Icons.error_outline,
            texto: _safeError!,
          ),
      ],
      ocupado: _isLoading,
      onVoltar: () => context.go('/work-orders/${widget.workOrderId}'),
      onVerFila: () => context.push('/sync'),
      onIniciar: () => _checkinStatus(wo, WorkOrderStatus.enRoute),
      onCheguei: () => _checkinArrive(wo),
      onComecar: () => _checkinStatus(wo, WorkOrderStatus.inService),
      onNaoFoiPossivel: etapa == CheckinEtapa.rota
          ? () => _checkinUnableToStart(wo)
          : null,
    );
  }

  @override
  Widget build(BuildContext context) {
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (v) => v, orElse: () => null);
    final canInspect = ref
        .watch(mobileScreenAccessProvider)
        .allows(MobileScreen.towInspection);
    final woRepo = ref.watch(workOrderRepositoryProvider);
    final clRepo = ref.watch(checklistRepositoryProvider);
    final networkOffline =
        ref.watch(networkStatusProvider) == NetworkStatus.offline;
    // Quando o sinal volta, a seção pergunta de novo ao servidor.
    ref.listen<NetworkStatus>(networkStatusProvider, (prev, next) {
      final waiting =
          _refresh == _Refresh.offline || _refresh == _Refresh.failed;
      if (next == NetworkStatus.online && _refreshStarted && waiting) {
        _refreshNow();
      }
    });

    final canStatus = session == null
        ? false
        : const PermissionResolver().has(
            session.permissions,
            'work_orders:status',
          );

    // B-SAN3-16 (CRIT5-04) — pedir aprovação exige `work_orders:update`, a mesma permissão da tela de pedido e do lote no
    // servidor. Sem ela o botão some (nunca um 2º "Ação não permitida" nesta tela).
    final canApprovalRequest = session == null
        ? false
        : const PermissionResolver().has(
            session.permissions,
            'work_orders:update',
          );

    if (!canStatus) {
      return ErpScaffold(
        showAppBar: false,
        body: Column(
          children: [
            MobileScreenHeader(
              title: 'Atendimento',
              onBack: () => context.go('/work-orders/${widget.workOrderId}'),
            ),
            const Expanded(
              child: PermissionBlockedState(
                title: 'Ação não permitida',
                message:
                    'Seu perfil não tem permissão para alterar o status desta OS. Fale com o administrador da sua organização.',
              ),
            ),
          ],
        ),
      );
    }

    return FutureBuilder<_ExecData>(
      future: _ensureFuture(woRepo, clRepo),
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          final msg = snapshot.error is StateError
              ? (snapshot.error as StateError).message
              : 'Erro ao carregar OS.';
          return ErpScaffold(
            showAppBar: false,
            body: Column(
              children: [
                MobileScreenHeader(
                  title: 'Atendimento',
                  onBack: () =>
                      context.go('/work-orders/${widget.workOrderId}'),
                ),
                Expanded(child: ErrorState(message: msg)),
              ],
            ),
          );
        }

        if (!snapshot.hasData) {
          return const ErpScaffold(
            showAppBar: false,
            body: Center(child: CircularProgressIndicator.adaptive()),
          );
        }

        final data = snapshot.data!;
        final wo = data.wo;
        final allTransitions = wo.status.allowedTransitions.toList();
        // B-SAN3-16 (P7) — "Ag. aprovação", "Aprovada" e "Exceção" não existem no servidor (o lote os recusa,
        // `invalid_status`): saem dos botões de status. O pedido de aprovação tem botão próprio, abaixo.
        final regularTransitions = allTransitions
            .where((t) => t != WorkOrderStatus.completed)
            .where((t) => !kStatusSemEquivalenteNoServidor.contains(t.name))
            .toList();
        final canComplete = allTransitions.contains(WorkOrderStatus.completed);
        // C3-F2 — sem conexão: a rede está fora, ou a pré-carga não saiu.
        final offline = networkOffline || data.refresh == _Refresh.offline;

        // B-GUI-FID1 — antes do atendimento, a execução abre no check-in ("Início", "Rota de coleta", "Coleta").
        if (_antesDoAtendimento(wo.status)) {
          return _checkinView(
            data: data,
            status: wo.status,
            offline: offline,
            woRepo: woRepo,
          );
        }
        return ErpScaffold(
          showAppBar: false,
          body: Column(
            children: [
              LayoutBuilder(
                builder: (context, constraints) => MobileScreenHeader(
                  title: 'Atendimento',
                  subtitle: '${wo.code} · ${wo.customerName}',
                  onBack: () =>
                      context.go('/work-orders/${widget.workOrderId}'),
                  trailing: ConstrainedBox(
                    constraints: BoxConstraints(
                      maxWidth: constraints.maxWidth / 3,
                    ),
                    child: MobilePill(
                      label: wo.status.label,
                      tone: pillToneFromStatus(wo.status.statusTone),
                    ),
                  ),
                ),
              ),
              if (offline)
                const Padding(
                  padding: EdgeInsets.fromLTRB(16, 8, 16, 0),
                  child: NetworkStatusBanner(
                    key: ValueKey('bsan314-sem-conexao'),
                    status: NetworkStatus.offline,
                    offlineMessage: _kSemConexao,
                  ),
                ),
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.all(16),
                  children: [
                    if (wo.syncStatus == SyncStatus.pending ||
                        data.hasQueuedTowRuns)
                      const SyncStatusBanner(
                        status: SyncStatus.pending,
                        message:
                            'Alterações locais aguardando sincronização com o servidor.',
                      ),
                    if (data.isTow && MobileGates.towIntake.permite(session))
                      _TowSendBanner(wo: wo),
                    const SizedBox(height: 8),
                    Card(
                      child: ListTile(
                        leading: const Icon(Icons.build_outlined),
                        title: Text('${wo.code} · ${wo.title}'),
                        // O selo vai abaixo do texto: ao lado, ele espreme
                        // o título numa coluna de poucas letras.
                        subtitle: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(wo.customerName),
                            const SizedBox(height: 6),
                            OperationalStatusChip(
                              label: wo.status.label,
                              status: wo.status.statusTone,
                            ),
                          ],
                        ),
                      ),
                    ),
                    const SizedBox(height: 12),
                    Card(
                      child: Padding(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 12,
                        ),
                        child: WorkOrderStepper(
                          serviceType: wo.serviceType,
                          status: wo.status,
                          towLeg: data.towLeg,
                        ),
                      ),
                    ),
                    if (data.towLeg == TowLeg.deliveryRoute &&
                        !wo.status.isFinal) ...[
                      const SizedBox(height: 8),
                      _RotaPatioCard(
                        wo: wo,
                        avarias: data.collectionDamages,
                        onChegou: () => _registerYardArrival(
                          woRepo,
                          data.confirmedDelivery!.checklistId,
                          wo.localId,
                        ),
                      ),
                    ],
                    if (data.towLeg != TowLeg.deliveryRoute &&
                        abrirGpsDaEntrega(
                          wo,
                          coletaConcluida: data.isCollectionComplete,
                        )) ...[
                      const SizedBox(height: 8),
                      _EntregaGpsCard(wo: wo),
                    ],
                    const SizedBox(height: 8),
                    OperationalLocationCard(session: session, workOrder: wo),
                    const SizedBox(height: 8),
                    if (_safeError != null)
                      SyncStatusBanner(
                        status: SyncStatus.failed,
                        message: _safeError!,
                      ),
                    const SizedBox(height: 8),
                    if (wo.status.isFinal)
                      Card(
                        child: ListTile(
                          leading: const Icon(Icons.check_circle_outline),
                          title: Text('OS ${wo.status.label.toLowerCase()}'),
                          subtitle: const Text(
                            'Status final — sem transições possíveis.',
                          ),
                        ),
                      )
                    else if (allTransitions.isEmpty)
                      const Card(
                        child: ListTile(
                          leading: Icon(Icons.block_outlined),
                          title: Text('Nenhuma transição disponível'),
                          subtitle: Text(
                            'Este status não permite alterações no momento.',
                          ),
                        ),
                      )
                    else ...[
                      if (canInspect &&
                          wo.checklistId != null &&
                          data.isTow) ...[
                        _TowChecklistSection(
                          data: data,
                          offline: offline,
                          onOpenCollection: () => _openRun(
                            data.collectionRun?.checklistId ?? wo.checklistId!,
                            wo.localId,
                            MobileChecklistRunKind.collection,
                          ),
                          onOpenDelivery: () => _openRun(
                            data.confirmedDelivery!.checklistId,
                            wo.localId,
                            MobileChecklistRunKind.delivery,
                          ),
                          onCompare: () => _openComparison(data),
                          onRefresh: _refreshNow,
                        ),
                        // C3-F11 — com a seção, o vão até "Próxima ação" é o
                        // da opção A (28 px do botão Comparar, 30 do cartão).
                        const SizedBox(height: 26),
                      ] else if (canInspect && wo.checklistId != null) ...[
                        Text(
                          'Checklist',
                          style: Theme.of(context).textTheme.titleSmall,
                        ),
                        const SizedBox(height: 8),
                        _ChecklistStatusCard(
                          data: data,
                          onOpen: () => _openChecklist(wo),
                        ),
                        const SizedBox(height: 16),
                      ],
                      if (regularTransitions.isNotEmpty) ...[
                        Text(
                          'Próxima ação',
                          style: Theme.of(context).textTheme.titleSmall,
                        ),
                        const SizedBox(height: 8),
                        for (final next in regularTransitions)
                          Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: _TransitionButton(
                              workOrder: wo,
                              targetStatus: next,
                              isLoading: _isLoading,
                              onPressed: () => _doTransition(woRepo, wo, next),
                            ),
                          ),
                        if (canApprovalRequest &&
                            allTransitions.contains(
                              WorkOrderStatus.pendingApproval,
                            ))
                          OutlinedButton.icon(
                            onPressed: () => _openApprovalRequest(wo),
                            icon: const Icon(Icons.approval_outlined),
                            label: const Text('Solicitar aprovação'),
                          ),
                        const SizedBox(height: 8),
                      ],
                      if (canComplete) ...[
                        const Divider(),
                        const SizedBox(height: 8),
                        Text(
                          data.isTow ? 'Conferir' : 'Concluir OS',
                          style: Theme.of(context).textTheme.titleSmall,
                        ),
                        const SizedBox(height: 8),
                        if (data.isTow) _ConferirLinhas(data: data),
                        if (!data.canConclude) ...[
                          Card(
                            color: Theme.of(context).colorScheme.errorContainer,
                            child: ListTile(
                              leading: Icon(
                                Icons.warning_amber_outlined,
                                color: Theme.of(context).colorScheme.error,
                              ),
                              title: Text(
                                _lockTitle(data),
                                style: TextStyle(
                                  color: Theme.of(
                                    context,
                                  ).colorScheme.onErrorContainer,
                                ),
                              ),
                              subtitle: Text(
                                _lockMessage(data),
                                style: TextStyle(
                                  color: Theme.of(
                                    context,
                                  ).colorScheme.onErrorContainer,
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(height: 8),
                        ],
                        // Estado 7 da opção A: sem a resposta do servidor e sem
                        // entrega no aparelho, a conclusão pode ser recusada.
                        if (data.isTow &&
                            data.deliveryUnverified &&
                            data.confirmedDelivery == null) ...[
                          const SyncStatusBanner(
                            key: ValueKey('bsan314-aviso-nao-verificada'),
                            status: SyncStatus.pending,
                            icon: Icons.info_outline,
                            message: _kAvisoNaoVerificada,
                          ),
                          const SizedBox(height: 8),
                        ],
                        // Estado 6 (C3-F2): sem sinal, entrega concluída e na
                        // fila; a OS conclui depois que a entrega subir.
                        if (data.isTow &&
                            offline &&
                            data.isDeliveryComplete &&
                            data.isQueued(data.confirmedDelivery)) ...[
                          const SyncStatusBanner(
                            key: ValueKey('bsan314-aviso-fila'),
                            status: SyncStatus.pending,
                            message: _kAvisoFilaConclusao,
                          ),
                          const SizedBox(height: 8),
                        ],
                        SizedBox(
                          width: double.infinity,
                          child: FilledButton.icon(
                            onPressed: _isLoading || !data.canConclude
                                ? null
                                : () => _concluir(woRepo, data, session),
                            icon: _isLoading
                                ? const SizedBox(
                                    width: 18,
                                    height: 18,
                                    child: CircularProgressIndicator.adaptive(
                                      strokeWidth: 2,
                                    ),
                                  )
                                : const Icon(Icons.check_circle_outline),
                            label: const Text('Concluir OS'),
                            style: FilledButton.styleFrom(
                              backgroundColor: data.canConclude
                                  ? context.psCores.sucesso
                                  : null,
                              foregroundColor: data.canConclude
                                  ? context.psCores.superficie
                                  : null,
                            ),
                          ),
                        ),
                      ],
                    ],
                    const SizedBox(height: 16),
                    const Divider(),
                    const SizedBox(height: 8),
                    Text(
                      'Evidências',
                      style: Theme.of(context).textTheme.titleSmall,
                    ),
                    const SizedBox(height: 8),
                    _EvidenceSection(
                      evidences: data.evidences,
                      isLoading: _isLoading,
                      onAdd: () => _attachEvidence(woRepo),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

// B-SAN3-14 — textos da opção A aprovada
// (docs/claude-code-handoff/screen-refs/execucao-guincho-3opcoes.reference.html).
const _kSemConexao =
    'Sem conexão. O que você fizer fica salvo no aparelho e é enviado quando '
    'o sinal voltar.';
const _kAvisoNaoVerificada =
    'Sem sinal, o aparelho não confirma se esta OS tem vistoria de entrega. '
    'Se tiver, a conclusão só é aceita depois dela.';
const _kAvisoFilaConclusao =
    'A vistoria de entrega e a conclusão da OS ficam na fila. Quando o sinal '
    'voltar, a entrega é enviada primeiro e a OS conclui logo depois.';
const _kDadosDesatualizados =
    'Não foi possível atualizar as vistorias agora. Os dados podem estar '
    'desatualizados.';

// B-SAN3-14 — o aviso da trava diz qual vistoria falta (guincho); o fluxo do
// prestador mantém o texto de hoje.
String _lockTitle(_ExecData data) {
  if (!data.isTow) return 'Checklist obrigatório pendente';
  return data.isCollectionComplete
      ? 'Vistoria de entrega pendente'
      : 'Vistoria de coleta pendente';
}

String _lockMessage(_ExecData data) {
  if (!data.isTow) {
    return 'Conclua o checklist obrigatório antes de finalizar a OS.';
  }
  return data.isCollectionComplete
      ? 'Conclua a vistoria de entrega antes de concluir a OS.'
      : 'Conclua a vistoria de coleta antes de concluir a OS.';
}

// ---------------------------------------------------------------------------
// B-SAN3-14 — Vistorias do guincho (opção A aprovada: os cartões de hoje, um
// por fase, a comparação e a trava no lugar de sempre). Maquete:
// docs/claude-code-handoff/screen-refs/execucao-guincho-3opcoes.reference.html
// ---------------------------------------------------------------------------

/// FP-3a — os demais momentos da entrega (sem o cartão da rota): o pátio e o
/// "Abrir no GPS" até ele.
class _EntregaGpsCard extends StatelessWidget {
  const _EntregaGpsCard({required this.wo});

  final WorkOrder wo;

  @override
  Widget build(BuildContext context) {
    final endereco = wo.destinationAddress?.trim() ?? '';
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(
              'Entrega no pátio',
              style: Theme.of(context).textTheme.titleSmall,
            ),
            const SizedBox(height: 8),
            Text(endereco.isEmpty ? 'Pátio sem endereço informado' : endereco),
            const SizedBox(height: 8),
            AbrirNoGpsBotao(
              key: const Key('abrir-gps-entrega'),
              wo: wo,
              entrega: true,
            ),
          ],
        ),
      ),
    );
  }
}

/// F4 — a perna "coleta feita, falta chegar ao pátio": o destino, o GPS, o
/// resumo do que vai no guincho e o passo seguinte (a vistoria de entrega).
class _RotaPatioCard extends ConsumerWidget {
  const _RotaPatioCard({
    required this.wo,
    required this.avarias,
    required this.onChegou,
  });

  final WorkOrder wo;
  final int avarias;
  final VoidCallback onChegou;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final chegada = ref.watch(yardArrivalProvider(wo.localId)).value;
    final titulo = Theme.of(context).textTheme.titleSmall;
    final endereco = wo.destinationAddress?.trim() ?? '';
    final veiculo = wo.attendedVehicleModel?.trim() ?? '';
    return Card(
      key: const ValueKey('rota-patio'),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text('A caminho do pátio', style: titulo),
            const SizedBox(height: 8),
            Text(endereco.isEmpty ? 'Pátio sem endereço informado' : endereco),
            const SizedBox(height: 8),
            AbrirNoGpsBotao(wo: wo, entrega: true),
            const SizedBox(height: 12),
            if (veiculo.isNotEmpty) Text('Veículo: $veiculo'),
            Text(
              avarias == 0
                  ? 'Nenhuma avaria marcada na coleta'
                  : avarias == 1
                  ? '1 avaria marcada na coleta'
                  : '$avarias avarias marcadas na coleta',
            ),
            const SizedBox(height: 12),
            if (chegada != null) ...[
              Text('Chegada registrada às ${_horaDaChegada(chegada)}'),
              const SizedBox(height: 8),
              if (chegada.status == SyncStatus.conflict ||
                  isStalledAction(chegada)) ...[
                const SyncStatusBanner(
                  status: SyncStatus.failed,
                  message: 'A chegada não foi enviada. Veja em Sincronização.',
                ),
                const SizedBox(height: 12),
              ] else if (chegada.status != SyncStatus.synced) ...[
                const SyncStatusBanner(
                  status: SyncStatus.pending,
                  message:
                      'Alterações locais aguardando sincronização com o servidor.',
                ),
                const SizedBox(height: 12),
              ],
            ],
            FilledButton.icon(
              key: const ValueKey('rota-patio-cheguei'),
              style: FilledButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
              onPressed: onChegou,
              icon: const Icon(Icons.flag_outlined),
              label: const Text('Cheguei no pátio'),
            ),
          ],
        ),
      ),
    );
  }
}

/// A hora do aparelho no toque, no fuso do aparelho.
String _horaDaChegada(SyncAction chegada) {
  final ocorrida =
      DateTime.tryParse('${chegada.payload['occurred_at']}') ??
      chegada.createdAt;
  final local = ocorrida.toLocal();
  return '${local.hour.toString().padLeft(2, '0')}:'
      '${local.minute.toString().padLeft(2, '0')}';
}

/// F5 (tela 9) — o que já está feito antes de concluir, com dados reais.
class _ConferirLinhas extends ConsumerWidget {
  const _ConferirLinhas({required this.data});

  final _ExecData data;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final chegada = ref.watch(yardArrivalProvider(data.wo.localId)).value;
    final linhas = [
      if (data.wo.checklistId != null)
        'Vistoria de coleta: ${data.isCollectionComplete ? 'concluída' : 'pendente'}',
      if (data.deliveryRequired)
        'Vistoria de entrega: ${data.isDeliveryComplete ? 'concluída' : 'pendente'}',
      data.hasQueuedTowRuns ||
              data.wo.syncStatus == SyncStatus.pending ||
              (chegada != null && chegada.status != SyncStatus.synced)
          ? 'Envio: há itens na fila'
          : 'Envio: nada na fila',
    ];
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        key: const ValueKey('conferir-linhas'),
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [for (final linha in linhas) Text(linha)],
      ),
    );
  }
}

/// F5 (tela 10) — o estado real do envio da pré-entrada, visto na fila.
class _TowSendBanner extends ConsumerWidget {
  const _TowSendBanner({required this.wo});

  final WorkOrder wo;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final queue = ref.watch(syncQueueRepositoryProvider);
    return FutureBuilder<TowSend?>(
      future: readTowSend(
        queue,
        wo,
        ref.watch(bootstrapSessionProvider).asData?.value.user.userId,
      ),
      builder: (context, snapshot) => switch (snapshot.data) {
        TowSend.naFila => const SyncStatusBanner(
          status: SyncStatus.pending,
          message: 'Pré-entrada na fila',
        ),
        TowSend.comProblema => const SyncStatusBanner(
          status: SyncStatus.failed,
          message: 'A pré-entrada não foi enviada. Abra a conclusão.',
        ),
        TowSend.descartada => const SyncStatusBanner(
          status: SyncStatus.failed,
          message:
              'A pré-entrada não foi enviada porque foi descartada. Abra a conclusão.',
        ),
        TowSend.gestor => const SyncStatusBanner(
          status: SyncStatus.failed,
          message:
              'A pré-entrada não foi enviada porque foi mantida a versão do gestor. Abra a conclusão.',
        ),
        TowSend.indisponivel => const SizedBox.shrink(),
        TowSend.enviada => const SyncStatusBanner(
          status: SyncStatus.synced,
          message: 'Pré-entrada enviada',
        ),
        null => const SizedBox.shrink(),
      },
    );
  }
}

class _TowChecklistSection extends StatelessWidget {
  const _TowChecklistSection({
    required this.data,
    required this.offline,
    required this.onOpenCollection,
    required this.onOpenDelivery,
    required this.onCompare,
    required this.onRefresh,
  });

  final _ExecData data;
  final bool offline;
  final VoidCallback onOpenCollection;
  final VoidCallback onOpenDelivery;
  final VoidCallback onCompare;
  final VoidCallback onRefresh;

  @override
  Widget build(BuildContext context) {
    final collection = data.collectionRun;
    final delivery = data.confirmedDelivery;
    final refresh = offline ? null : onRefresh;
    // C3-F11 — os vãos são os da opção A: 8 px do título ao primeiro bloco, 6
    // entre os cartões e 6 até o "Comparar" (o botão tem 2 px de área de toque
    // em cima e embaixo); os cartões da seção não levam a margem do tema.
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('Vistorias', style: Theme.of(context).textTheme.titleSmall),
        const SizedBox(height: 8),
        if (data.refreshFailed && delivery != null) ...[
          StaleDataBanner(
            key: const ValueKey('bsan314-desatualizado'),
            message: _kDadosDesatualizados,
            onRefresh: refresh,
          ),
          const SizedBox(height: 6),
        ],
        _PhaseCard(
          key: const ValueKey('bsan314-fase-coleta'),
          title: 'Coleta',
          subtitle: _phaseSubtitle(
            collection,
            collection?.checklistId ?? data.wo.checklistId!,
            data,
          ),
          pill: _queuePill(collection, data),
          status: _phaseStatus(collection),
          actionLabel: _phaseAction(collection, 'coleta'),
          actionIcon: _phaseActionIcon(collection),
          onAction: onOpenCollection,
        ),
        const SizedBox(height: 6),
        if (delivery != null)
          _PhaseCard(
            key: const ValueKey('bsan314-fase-entrega'),
            title: 'Entrega',
            subtitle: _phaseSubtitle(delivery, delivery.checklistId, data),
            pill: _queuePill(delivery, data),
            status: _phaseStatus(delivery),
            actionLabel: _phaseAction(delivery, 'entrega'),
            actionIcon: _phaseActionIcon(delivery),
            onAction: onOpenDelivery,
            note: data.isDeliveryComplete
                ? null
                : 'Obrigatória para concluir a OS',
          )
        else
          _PhaseCard(
            key: const ValueKey('bsan314-fase-entrega'),
            title: 'Entrega',
            icon: _unconfirmedDeliveryIcon(data),
            status: _unconfirmedDeliveryStatus(data),
            subtitle: _unconfirmedDeliveryMessage(data),
            actionLabel: data.canRefreshAwaiting ? 'Atualizar' : null,
            actionIcon: Icons.refresh_outlined,
            onAction: refresh,
          ),
        if (data.canCompare) ...[
          const SizedBox(height: 4),
          SizedBox(
            width: double.infinity,
            child: OutlinedButton.icon(
              key: const ValueKey('bsan314-comparar'),
              onPressed: onCompare,
              icon: const Icon(Icons.compare_arrows_outlined),
              label: const Text('Comparar coleta × entrega'),
            ),
          ),
        ] else
          const SizedBox(height: 4),
      ],
    );
  }
}

typedef _PhaseStatus = (String label, String tone);

_PhaseStatus _phaseStatus(MobileChecklistRun? run) {
  if (run == null) return ('Não iniciada', 'info');
  if (run.status == MobileChecklistRunStatus.completed) {
    return ('Concluída', 'success');
  }
  if (run.status == MobileChecklistRunStatus.inProgress && _hasAnswers(run)) {
    return ('Em andamento', 'warning');
  }
  return ('Não iniciada', 'info');
}

String _phaseAction(MobileChecklistRun? run, String phase) {
  final (label, _) = _phaseStatus(run);
  return switch (label) {
    'Concluída' => 'Ver vistoria de $phase',
    'Em andamento' => 'Continuar vistoria de $phase',
    _ => 'Abrir vistoria de $phase',
  };
}

// C3-F4 — o ícone diz a ação, como na opção A: ver (concluída), continuar
// (lápis) e abrir (lista).
IconData _phaseActionIcon(MobileChecklistRun? run) {
  final (label, _) = _phaseStatus(run);
  return switch (label) {
    'Concluída' => Icons.check_circle_outline,
    'Em andamento' => Icons.edit_outlined,
    _ => Icons.checklist_outlined,
  };
}

// C3-F1 — o subtítulo da opção A: o nome do modelo e "N de M obrigatórios",
// do modelo em cache no aparelho. Sem o modelo em cache, sem subtítulo.
String? _phaseSubtitle(
  MobileChecklistRun? run,
  String checklistId,
  _ExecData data,
) {
  final schema = data.schemas[checklistId];
  if (schema == null) return null;
  final required = schema.requiredFields;
  if (required.isEmpty) return schema.title;
  final answered = run == null
      ? 0
      : required.where((f) => run.answers[f.id]?.hasValue ?? false).length;
  return '${schema.title}\n$answered de ${required.length} obrigatórios';
}

// C3-F2 — a vistoria com ação ainda na fila do aparelho: "Na fila" quando
// concluída, "Salvo no aparelho" quando em andamento.
(String, PillTone)? _queuePill(MobileChecklistRun? run, _ExecData data) {
  if (!data.isQueued(run)) return null;
  return run!.status == MobileChecklistRunStatus.completed
      ? ('Na fila', PillTone.warning)
      : ('Salvo no aparelho', PillTone.info);
}

// C3-F8 — enquanto o aparelho pergunta ao servidor, a entrega que ele ainda
// não tem é "verificando", nunca "sem entrega".
_PhaseStatus _unconfirmedDeliveryStatus(_ExecData data) {
  if (data.checking) return ('Verificando', 'pending');
  if (data.deliveryUnverified) return ('Não verificada', 'pending');
  if (data.deliveryRun != null) return ('Aguardando despacho', 'pending');
  return ('Sem entrega', 'info');
}

String _unconfirmedDeliveryMessage(_ExecData data) {
  if (data.checking) {
    return 'Verificando com o servidor se esta OS tem vistoria de entrega.';
  }
  if (data.deliveryUnverified) {
    return 'Entrega não verificada — conecte-se para atualizar.';
  }
  if (data.deliveryRun != null) {
    return 'A central ainda não liberou a vistoria de entrega desta OS. '
        'Ela não impede concluir a OS.';
  }
  return 'Esta OS não tem vistoria de entrega e conclui só com a coleta, '
      'como antes.';
}

// C3-F4 — o ícone do cartão da entrega sem confirmação, como na opção A.
IconData _unconfirmedDeliveryIcon(_ExecData data) {
  if (data.checking) return Icons.sync_outlined;
  if (data.deliveryUnverified) return Icons.cloud_off_outlined;
  if (data.deliveryRun != null) return Icons.schedule_outlined;
  return Icons.info_outline;
}

class _PhaseCard extends StatelessWidget {
  const _PhaseCard({
    required this.title,
    required this.status,
    required this.onAction,
    this.icon = Icons.checklist_outlined,
    this.subtitle,
    this.pill,
    this.actionLabel,
    this.actionIcon = Icons.checklist_outlined,
    this.note,
    super.key,
  });

  final String title;
  final _PhaseStatus status;
  final IconData icon;
  final String? subtitle;
  final (String, PillTone)? pill;
  final String? actionLabel;
  final IconData actionIcon;

  /// Nulo desabilita a ação (por exemplo, "Atualizar" sem conexão).
  final VoidCallback? onAction;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final (label, tone) = status;
    final queue = pill;
    return Card(
      margin: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ListTile(
            titleAlignment: ListTileTitleAlignment.top,
            leading: Icon(icon),
            // P-APP-TEMA-SUCESSO-TERTIARY: o título no tom da opção A.
            title: Text(title, style: TextStyle(color: context.psCores.texto)),
            subtitle: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (subtitle != null)
                  Text(
                    subtitle!,
                    style: TextStyle(
                      fontSize: PsLetra.rotulo,
                      height: 19 / 13.5,
                      color: context.psCores.textoMudo,
                    ),
                  ),
                const SizedBox(height: 4),
                // O selo abaixo do texto, junto do selo da fila.
                Wrap(
                  spacing: 8,
                  runSpacing: 4,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    OperationalStatusChip(label: label, status: tone),
                    if (queue != null)
                      MobilePill(label: queue.$1, tone: queue.$2),
                  ],
                ),
              ],
            ),
          ),
          if (note != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 10),
              child: Row(
                children: [
                  // C3-F3 — a nota da trava nos tokens de atenção da opção A.
                  Icon(
                    Icons.lock_outline,
                    size: 16,
                    color: context.psCores.atencao,
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      note!,
                      style: TextStyle(
                        fontSize: PsLetra.legenda,
                        height: 17 / 12.5,
                        color: context.psCores.atencao,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          if (actionLabel != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
              child: SizedBox(
                width: double.infinity,
                child: OutlinedButton.icon(
                  onPressed: onAction,
                  icon: Icon(actionIcon),
                  label: Text(actionLabel!),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Checklist status card
// ---------------------------------------------------------------------------

class _ChecklistStatusCard extends StatelessWidget {
  const _ChecklistStatusCard({required this.data, required this.onOpen});

  final _ExecData data;
  final VoidCallback onOpen;

  @override
  Widget build(BuildContext context) {
    final isComplete = data.isChecklistComplete;
    final isStarted = data.isChecklistStarted;
    final statusLabel = isComplete
        ? 'Concluído'
        : isStarted
        ? 'Em andamento'
        : 'Não iniciado';
    final statusTone = isComplete
        ? 'success'
        : isStarted
        ? 'warning'
        : 'info';
    final buttonLabel = isComplete
        ? 'Ver checklist'
        : isStarted
        ? 'Continuar checklist'
        : 'Abrir checklist';

    return Card(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ListTile(
            leading: const Icon(Icons.checklist_outlined),
            title: Text('Checklist: ${data.wo.checklistId}'),
            subtitle: Align(
              alignment: Alignment.centerLeft,
              child: OperationalStatusChip(
                label: statusLabel,
                status: statusTone,
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
            child: SizedBox(
              width: double.infinity,
              child: OutlinedButton.icon(
                onPressed: onOpen,
                icon: Icon(
                  isComplete
                      ? Icons.check_circle_outline
                      : Icons.checklist_outlined,
                ),
                label: Text(buttonLabel),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Transition button
// ---------------------------------------------------------------------------

class _TransitionButton extends StatelessWidget {
  const _TransitionButton({
    required this.workOrder,
    required this.targetStatus,
    required this.isLoading,
    required this.onPressed,
  });

  final WorkOrder workOrder;
  final WorkOrderStatus targetStatus;
  final bool isLoading;
  final VoidCallback onPressed;

  @override
  Widget build(BuildContext context) {
    final icon = _iconFor(targetStatus);
    return FilledButton.icon(
      onPressed: isLoading ? null : onPressed,
      icon: isLoading
          ? const SizedBox(
              width: 18,
              height: 18,
              child: CircularProgressIndicator.adaptive(strokeWidth: 2),
            )
          : Icon(icon),
      label: Text(targetStatus.label),
      style: FilledButton.styleFrom(
        backgroundColor: _colorFor(targetStatus, context),
        foregroundColor: context.psCores.superficie,
      ),
    );
  }

  IconData _iconFor(WorkOrderStatus s) => switch (s) {
    WorkOrderStatus.dispatched => Icons.send_outlined,
    WorkOrderStatus.enRoute => Icons.directions_car_outlined,
    WorkOrderStatus.arrived => Icons.location_on_outlined,
    WorkOrderStatus.inService => Icons.build_outlined,
    WorkOrderStatus.paused => Icons.pause_outlined,
    WorkOrderStatus.completed => Icons.check_circle_outline,
    WorkOrderStatus.pendingApproval => Icons.approval_outlined,
    WorkOrderStatus.cancelled => Icons.cancel_outlined,
    WorkOrderStatus.exception => Icons.warning_amber_outlined,
    _ => Icons.arrow_forward_outlined,
  };

  Color _colorFor(WorkOrderStatus s, BuildContext context) => switch (s) {
    WorkOrderStatus.completed ||
    WorkOrderStatus.approved => context.psCores.sucesso,
    WorkOrderStatus.cancelled ||
    WorkOrderStatus.exception => context.psCores.erro,
    _ => context.psCores.link,
  };
}

// ---------------------------------------------------------------------------
// Evidence section
// ---------------------------------------------------------------------------

class _EvidenceSection extends StatelessWidget {
  const _EvidenceSection({
    required this.evidences,
    required this.isLoading,
    required this.onAdd,
  });

  final List<WorkOrderEvidence> evidences;
  final bool isLoading;
  final VoidCallback onAdd;

  // Mapeia o estado real da evidência para o pill/faixa semânticos do
  // protótipo (evidencias.png): Armazenado verde, Pendente sync âmbar,
  // Salvo no aparelho azul, Falha/Conflito vermelho.
  (String, PillTone, Color) _stateFor(WorkOrderEvidence e, PsCores c) {
    if (e.uploadStatus == SyncStatus.synced) {
      return ('Armazenado', PillTone.done, c.sucesso);
    }
    return switch (e.syncStatus) {
      SyncStatus.synced => ('Enviando', PillTone.purple, c.pendente),
      SyncStatus.failed => ('Falha no envio', PillTone.danger, c.erro),
      SyncStatus.conflict => ('Conflito', PillTone.danger, c.erro),
      SyncStatus.local => ('Salvo no aparelho', PillTone.info, c.informacao),
      _ => ('Pendente sync', PillTone.scheduled, c.atencao),
    };
  }

  String _sizeLabel(int bytes) {
    if (bytes >= 1024 * 1024) {
      return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    }
    if (bytes >= 1024) return '${(bytes / 1024).toStringAsFixed(0)} KB';
    return '$bytes B';
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (final e in evidences)
          Builder(
            builder: (context) {
              final (label, tone, accent) = _stateFor(e, context.psCores);
              return Container(
                margin: const EdgeInsets.only(bottom: 8),
                decoration: BoxDecoration(
                  color: context.psCores.superficie,
                  borderRadius: BorderRadius.circular(14),
                  border: Border.all(color: context.psCores.borda),
                ),
                clipBehavior: Clip.antiAlias,
                child: IntrinsicHeight(
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Container(width: 4, color: accent),
                      Expanded(
                        child: Padding(
                          padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
                          child: Row(
                            children: [
                              Container(
                                width: 36,
                                height: 36,
                                decoration: BoxDecoration(
                                  color: context.psCores.superficie2,
                                  shape: BoxShape.circle,
                                ),
                                child: Icon(
                                  e.captureSource == 'camera'
                                      ? Icons.camera_alt_outlined
                                      : Icons.photo_library_outlined,
                                  size: 17,
                                  color: context.psCores.textoMudo,
                                ),
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      e.fileName,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(
                                        fontSize: PsLetra.rotulo,
                                        fontWeight: FontWeight.w700,
                                        color: context.psCores.texto,
                                      ),
                                    ),
                                    const SizedBox(height: 2),
                                    Text(
                                      '${e.captureSource == 'camera' ? 'Câmera' : 'Galeria'}'
                                      ' · ${_sizeLabel(e.sizeBytes)}',
                                      style: TextStyle(
                                        fontSize: PsLetra.legenda,
                                        color: context.psCores.textoMudo,
                                      ),
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 8),
                              MobilePill(label: label, tone: tone),
                            ],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              );
            },
          ),
        if (evidences.isNotEmpty) const SizedBox(height: 8),
        SizedBox(
          width: double.infinity,
          child: OutlinedButton.icon(
            onPressed: isLoading ? null : onAdd,
            icon: const Icon(Icons.camera_alt_outlined),
            label: const Text('Registrar evidência'),
          ),
        ),
      ],
    );
  }
}
