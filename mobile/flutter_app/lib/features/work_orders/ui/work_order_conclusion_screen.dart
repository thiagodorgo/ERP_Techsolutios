import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/permissions/mobile_gates.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_conflict_resolver.dart';
import '../../../core/sync/sync_stalled_resolver.dart';
import '../../../core/sync/sync_user_scope.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../../campo/ui/atendimento_concluido_tela.dart';
import '../../../shared/ui/campo_kit.dart'
    show CampoCartaoTom, CampoFaixa, CampoSituacao, CampoTom, CampoVeiculo;
import '../../checklists/data/checklist_repository.dart';
import '../../checklists/domain/checklist_models.dart';
import '../../checklists/ui/checklist_navigation.dart';
import '../../prestador/data/prestador_repository.dart';
import '../../prestador/data/service_notes_store.dart';
import '../../prestador/domain/prestador_models.dart';
import '../data/work_order_repository.dart';
import '../domain/tow_intake_draft.dart';
import '../domain/work_order_conclusion.dart';
import '../domain/work_order_models.dart';
import 'tow_intake_form.dart';

// B-SAN3-15b (P10, Pergunta 3 (a)) — textos da opção A aprovada
// (docs/claude-code-handoff/screen-refs/prestador-atendimento-3opcoes.reference.html).
const _kChecklistTitulo = 'Checklist obrigatório pendente';
const _kChecklistTexto =
    'Conclua o checklist obrigatório antes de finalizar a OS.';
const _kFalha = 'Não foi possível concluir. Tente novamente.';
const _kTowFalha = 'Não foi possível enviar a pré-entrada. Tente novamente.';
const _kTowFalhaSalvar =
    'Não foi possível salvar o rascunho no aparelho. Edite um campo para tentar novamente.';
const _kTowFalhaLer =
    'Não foi possível recuperar o rascunho salvo no aparelho.';
const _kRetome = 'Retome o atendimento para concluir.';
const _kSemConexao =
    'Sem conexão. O que você fizer fica salvo no aparelho e é enviado quando '
    'o sinal voltar.';

/// F5 (tela 10) — em que pé está o envio da pré-entrada desta OS, lido da fila
/// do aparelho: `enviada` só quando o servidor aceitou a ação.
enum TowSend { naFila, comProblema, descartada, gestor, enviada, indisponivel }

class _TowSendReading {
  const _TowSendReading(this.status, this.action);
  final TowSend? status;
  final SyncAction? action;

  bool hasRevision(TowIntakeDraft? draft) {
    final payload = action?.payload;
    if (status != TowSend.enviada || draft == null || payload == null) {
      return false;
    }
    final sent = TowIntakeDraft.fromPayload(payload);
    return sent != null && !draft.hasSameFieldsAs(sent);
  }
}

/// A fila ainda vai mandar este conteúdo sozinha: esperando, enviando, ou uma
/// falha de conexão com tentativas sobrando. Recusa do servidor não entra: a
/// pessoa precisa corrigir os dados.
bool _stillQueued(SyncAction a) => switch (a.status) {
  SyncStatus.local || SyncStatus.pending || SyncStatus.syncing => true,
  SyncStatus.failed =>
    a.retryCount < kSyncMaxRetry &&
        (a.lastErrorCode == 'NETWORK_ERROR' ||
            a.lastErrorCode == 'MISSING_RESULT'),
  SyncStatus.conflict || SyncStatus.synced => false,
};

Future<_TowSendReading> _readTowSend(
  SyncQueueRepository queue,
  WorkOrder wo,
  String? userId,
) async {
  if (userId == null || userId.trim().isEmpty) {
    return const _TowSendReading(TowSend.indisponivel, null);
  }
  try {
    final actions = (await queue.actionsForTenant(wo.tenantId))
        .where(
          (a) =>
              a.type == WorkOrderSyncActionTypes.towIntake &&
              a.payload['local_id'] == wo.localId &&
              isOwnedBy(a, userId),
        )
        .toList();
    if (actions.isEmpty) return const _TowSendReading(null, null);
    // Uma repetição recusada não desfaz o aceite da primeira ação.
    final accepted = actions.where(
      (a) => a.status == SyncStatus.synced && a.lastErrorCode == null,
    );
    if (accepted.isNotEmpty) {
      return _TowSendReading(TowSend.enviada, accepted.first);
    }
    // Envio ainda na fila vale mais que uma recusa posterior.
    final queued = actions.where(_stillQueued).toList();
    final last = (queued.isEmpty ? actions : queued).reduce(
      (a, b) => b.createdAt.isBefore(a.createdAt) ? a : b,
    );
    if (queued.isNotEmpty) return _TowSendReading(TowSend.naFila, last);
    final status = switch (last.status) {
      SyncStatus.synced when last.lastErrorCode == syncDiscardedErrorCode =>
        TowSend.descartada,
      SyncStatus.synced
          when last.lastErrorCode == syncServerVersionKeptErrorCode =>
        TowSend.gestor,
      SyncStatus.synced ||
      SyncStatus.failed ||
      SyncStatus.conflict => TowSend.comProblema,
      // Os demais estados já saíram acima como envio na fila.
      _ => TowSend.naFila,
    };
    return _TowSendReading(status, last);
  } catch (_) {
    return const _TowSendReading(TowSend.indisponivel, null);
  }
}

Future<TowSend?> readTowSend(
  SyncQueueRepository queue,
  WorkOrder wo,
  String? userId,
) async => (await _readTowSend(queue, wo, userId)).status;

Future<bool> hasRetainedTowIntakeRevision(
  WorkOrderRepository repository,
  SyncQueueRepository queue,
  WorkOrder wo,
  String? userId,
) async {
  final reading = await _readTowSend(queue, wo, userId);
  if (reading.status != TowSend.enviada) return false;
  final draft = await repository.loadTowIntakeDraft(wo.localId);
  return reading.hasRevision(draft);
}

String? _towSendMessage(TowSend? status) => switch (status) {
  TowSend.descartada =>
    'A pré-entrada não foi enviada porque foi descartada. Confira os dados e envie novamente.',
  TowSend.gestor =>
    'A pré-entrada não foi enviada porque foi mantida a versão do gestor. Confira os dados e envie novamente.',
  TowSend.comProblema =>
    'A pré-entrada não foi enviada. Confira os dados e envie novamente.',
  TowSend.indisponivel =>
    'Não foi possível consultar o envio. Abra esta tela novamente.',
  _ => null,
};

/// O que a conclusão mostra, lido do aparelho.
class _ConclusionData {
  const _ConclusionData({
    required this.wo,
    required this.summary,
    required this.materials,
    required this.checklistComplete,
    required this.showChecklistWarning,
    this.photos,
  });

  final WorkOrder wo;
  final WorkOrderConclusionSummary summary;
  final List<WorkOrderMaterial> materials;
  final bool checklistComplete;
  final bool showChecklistWarning;

  /// Fotos desta OS no aparelho; nulo quando a leitura falhou.
  final int? photos;
}

/// Conclusão do atendimento do prestador: o cartão "Comissão" só com o texto, "Tempo" e "Peças", o resumo, o aviso do
/// checklist obrigatório (antes de qualquer toque) e a sincronização silenciosa.
class WorkOrderConclusionScreen extends ConsumerStatefulWidget {
  const WorkOrderConclusionScreen({required this.workOrderId, super.key});

  final String workOrderId;

  @override
  ConsumerState<WorkOrderConclusionScreen> createState() =>
      _WorkOrderConclusionScreenState();
}

class _WorkOrderConclusionScreenState
    extends ConsumerState<WorkOrderConclusionScreen> {
  Future<_ConclusionData>? _future;
  WorkOrderRepository? _repo;
  String? _loadedWorkOrderId;
  PrestadorRepository? _prestRepo;
  bool _completing = false;
  bool _done = false;
  bool _partsOpen = false;
  String? _error;

  // B-LEG-M10-03b (R4) — a pré-entrada do guincheiro, na conclusão da OS.
  TowIntakeDraft? _towDraft;
  bool _towCompleting = false;
  StreamSubscription<void>? _towQueueSubscription;
  int _towReadGeneration = 0;
  String? _towError;
  _TowSendReading _towReading = const _TowSendReading(null, null);
  TowSend? get _towSend => _towReading.status;

  String? get _towUserId =>
      ref.read(bootstrapSessionProvider).asData?.value.user.userId;

  Future<TowSend?> _refreshTowSend(WorkOrder wo) async {
    final generation = ++_towReadGeneration;
    final repo = _repo;
    final reading = await _readTowSend(
      ref.read(syncQueueRepositoryProvider),
      wo,
      _towUserId,
    );
    if (!mounted || generation != _towReadGeneration) {
      return TowSend.indisponivel;
    }
    if (reading.status != _towSend) {
      var draft = _towDraft;
      String? readError;
      if (reading.status == TowSend.enviada && repo != null) {
        try {
          draft = await repo.loadTowIntakeDraft(wo.localId) ?? draft;
        } catch (_) {
          readError = _kTowFalhaLer;
        }
      }
      if (!mounted || generation != _towReadGeneration) {
        return TowSend.indisponivel;
      }
      setState(() {
        _towReading = reading;
        _towDraft = draft;
        if (readError != null) _towError = readError;
      });
    }
    return reading.status;
  }

  @override
  void dispose() {
    _towQueueSubscription?.cancel();
    super.dispose();
  }

  Future<_ConclusionData> _ensure(
    WorkOrderRepository woRepo,
    PrestadorRepository prestRepo,
  ) {
    _prestRepo = prestRepo;
    if (_repo != woRepo || _loadedWorkOrderId != widget.workOrderId) {
      _repo = woRepo;
      _loadedWorkOrderId = widget.workOrderId;
      _towDraft = null;
      _towCompleting = false;
      _towReading = const _TowSendReading(null, null);
      _towError = null;
      _towReadGeneration++;
      unawaited(_towQueueSubscription?.cancel());
      _towQueueSubscription = null;
      _future = _load(woRepo, prestRepo);
    }
    return _future!;
  }

  bool _isCurrentOrder(WorkOrderRepository repo, String workOrderId) =>
      mounted && identical(_repo, repo) && widget.workOrderId == workOrderId;

  Future<_ConclusionData> _load(
    WorkOrderRepository woRepo,
    PrestadorRepository prestRepo,
  ) async {
    final workOrderId = widget.workOrderId;
    await woRepo.load();
    final wo = woRepo.findById(workOrderId);
    if (wo == null) throw StateError('Ordem de serviço não encontrada.');
    // B-LEG-M10-03b (R5) — só guincho com o gate liberado abre a pré-entrada;
    // o rascunho salvo vira o ponto de partida do formulário único.
    final tow =
        _isCurrentOrder(woRepo, workOrderId) &&
        wo.serviceType == WorkOrderServiceType.tow &&
        MobileGates.towIntake.permite(
          ref
              .read(bootstrapSessionProvider)
              .maybeWhen(data: (v) => v, orElse: () => null),
        );
    if (tow) {
      final queue = ref.read(syncQueueRepositoryProvider);
      final userId = _towUserId;
      TowIntakeDraft? savedDraft;
      try {
        savedDraft = await woRepo.loadTowIntakeDraft(workOrderId);
      } catch (_) {
        if (_isCurrentOrder(woRepo, workOrderId)) {
          _towError = _kTowFalhaLer;
        }
      }
      final reading = await _readTowSend(queue, wo, userId);
      if (_isCurrentOrder(woRepo, workOrderId)) {
        _towReading = reading;
        if (_towError == null) {
          final payload = reading.action?.payload;
          _towDraft =
              savedDraft ??
              (payload == null ? null : TowIntakeDraft.fromPayload(payload)) ??
              const TowIntakeDraft.empty();
        }
        if (queue is ObservableSyncQueue) {
          _towQueueSubscription = (queue as ObservableSyncQueue).changes.listen(
            (_) => unawaited(_refreshTowSend(wo)),
          );
        }
      }
    }
    final materials = await prestRepo.loadMaterials(workOrderId);
    final runs = await _checklistRuns(wo);
    // Decisão 1.C — a vistoria medida pelas execuções do aparelho, pela regra da tela Atendimento.
    final checklistDone = isCollectionChecklistComplete(runs);
    final checklistComplete = wo.checklistId == null || checklistDone;
    final showChecklistWarning = wo.checklistId != null && !checklistDone;
    // Só o número real; leitura que falha deixa o texto sem número.
    int? photos;
    try {
      photos = (await woRepo.loadEvidence(workOrderId))
          .where(
            (e) =>
                e.syncStatus != SyncStatus.local &&
                e.mimeType.startsWith('image/'),
          )
          .length;
    } catch (_) {}
    return _ConclusionData(
      photos: photos,
      wo: wo,
      summary: WorkOrderConclusionSummary.fromWorkOrder(
        wo,
        materialsCount: materials.length,
      ),
      materials: materials,
      checklistComplete: checklistComplete,
      showChecklistWarning: showChecklistWarning,
    );
  }

  /// CRIT-04 (Emenda 5.1 §4) — a única leitura das execuções do checklist: por `ref.read`, e só na OS com checklist.
  Future<List<MobileChecklistRun>> _checklistRuns(WorkOrder wo) async {
    if (wo.checklistId == null) return const [];
    return ref
        .read(checklistRepositoryProvider)
        .getRunsForWorkOrder(wo.localId);
  }

  /// O resumo refeito com a OS do aparelho (o "Tempo" depois de concluir; o checklist depois de abri-lo).
  Future<void> _reloadSummary() async {
    final repo = _repo;
    final prestRepo = _prestRepo;
    if (repo == null || prestRepo == null) return;
    final future = _load(repo, prestRepo);
    // J-564 C3-02: corpo de bloco. Com a seta, o callback devolveria o Future e o `setState` lançaria (em depuração).
    setState(() {
      _future = future;
    });
    await future;
  }

  Future<void> _openChecklist(WorkOrder wo) async {
    await context.push(
      checklistRunLocation(
        checklistId: wo.checklistId!,
        workOrderId: wo.localId,
        kind: MobileChecklistRunKind.collection,
      ),
    );
    if (!mounted) return;
    return _reloadSummary();
  }

  /// Sincronização silenciosa: enfileira a conclusão sem bloquear a UI.
  Future<void> _conclude(_ConclusionData data) async {
    setState(() {
      _completing = true;
      _error = null;
    });
    try {
      // B-SAN3-15b (P9) — o diagnóstico e o serviço executado vão na mensagem da conclusão.
      final notes = await _prestRepo?.loadServiceNotes(widget.workOrderId);
      // B-SAN3-14 (D2) — a trava da entrega fica com o valor conservador de antes (só pesa no guincho, que
      // conclui pela tela Atendimento).
      await _repo!.completeWorkOrder(
        widget.workOrderId,
        checklistComplete: data.checklistComplete,
        deliveryComplete: data.wo.checklistId == null,
        message: serviceConclusionMessage(notes),
      );
      if (mounted) setState(() => _done = true);
      await _reloadSummary();
    } on StateError catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (_) {
      if (mounted) setState(() => _error = _kFalha);
    } finally {
      if (mounted) setState(() => _completing = false);
    }
  }

  final Set<Future<void>> _towSaves = {};
  bool _leaving = false;

  Future<void> _saveTowDraft(TowIntakeDraft draft) {
    final saving = _persistTowDraft(draft);
    _towSaves.add(saving);
    saving.whenComplete(() => _towSaves.remove(saving));
    return saving;
  }

  Future<void> _leaveConclusion() async {
    if (_leaving || _towCompleting) return;
    _leaving = true;
    try {
      while (_towSaves.isNotEmpty) {
        await Future.wait(_towSaves.toList());
      }
      if (!mounted) return;
      if (_towError == _kTowFalhaSalvar) {
        final leave = await showDialog<bool>(
          context: context,
          builder: (context) => AlertDialog(
            title: const Text(
              'Rascunho não salvo · sair e descartar as alterações?',
            ),
            actions: [
              TextButton(
                onPressed: () => Navigator.pop(context, false),
                child: const Text('Ficar'),
              ),
              TextButton(
                onPressed: () => Navigator.pop(context, true),
                child: const Text('Sair'),
              ),
            ],
          ),
        );
        if (leave != true || !mounted) return;
      }
      context.go('/work-orders/${widget.workOrderId}/execute');
    } finally {
      _leaving = false;
    }
  }

  Widget _page({required String title, required Widget body}) => PopScope(
    canPop: false,
    onPopInvokedWithResult: (didPop, _) {
      if (!didPop) _leaveConclusion();
    },
    child: ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          MobileScreenHeader(title: title, onBack: _leaveConclusion),
          Expanded(child: body),
        ],
      ),
    ),
  );

  Future<void> _persistTowDraft(TowIntakeDraft draft) async {
    final repo = _repo;
    if (repo == null) return;
    final workOrderId = widget.workOrderId;
    setState(() => _towDraft = draft);
    try {
      await repo.saveTowIntakeDraft(workOrderId, draft);
      if (_isCurrentOrder(repo, workOrderId) &&
          identical(_towDraft, draft) &&
          (_towError == _kTowFalhaSalvar || _towError == _kTowFalhaLer)) {
        setState(() => _towError = null);
      }
    } catch (_) {
      if (_isCurrentOrder(repo, workOrderId) && identical(_towDraft, draft)) {
        setState(() => _towError = _kTowFalhaSalvar);
      }
    }
  }

  /// B-LEG-M10-03b (R4) — concluir a pré-entrada: enfileira
  /// `work_order.tow_complete_with_intake` e fica "na fila". O rascunho é
  /// preservado (o replay só limpa quando o servidor aceita).
  Future<void> _concludeTow(_ConclusionData data) async {
    final repo = _repo;
    final draft = _towDraft;
    if (repo == null || draft == null || _towCompleting) return;
    final workOrderId = widget.workOrderId;
    setState(() {
      _towCompleting = true;
      _towError = null;
    });
    try {
      final current = await _refreshTowSend(data.wo);
      if (!_isCurrentOrder(repo, workOrderId)) return;
      if (current == TowSend.naFila ||
          current == TowSend.enviada ||
          current == TowSend.indisponivel) {
        return;
      }
      await repo.completeTowWorkOrderWithIntake(workOrderId, draft);
      if (_isCurrentOrder(repo, workOrderId)) await _refreshTowSend(data.wo);
    } on StateError catch (e) {
      if (_isCurrentOrder(repo, workOrderId)) {
        setState(() => _towError = e.message);
      }
    } catch (_) {
      if (_isCurrentOrder(repo, workOrderId)) {
        setState(() => _towError = _kTowFalha);
      }
    } finally {
      if (_isCurrentOrder(repo, workOrderId)) {
        setState(() => _towCompleting = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final woRepo = ref.watch(workOrderRepositoryProvider);
    final prestRepo = ref.watch(prestadorRepositoryProvider);
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (v) => v, orElse: () => null);
    return FutureBuilder<_ConclusionData>(
      key: ValueKey((woRepo, widget.workOrderId)),
      future: _ensure(woRepo, prestRepo),
      builder: (context, snapshot) {
        if (snapshot.hasError && !snapshot.hasData) {
          final error = snapshot.error;
          return _page(
            title: 'Conclusão',
            body: ErrorState(
              message: error is StateError
                  ? error.message
                  : 'Não foi possível abrir a conclusão do atendimento.',
              onRetry: () => setState(() {
                _future = _load(woRepo, prestRepo)..ignore();
              }),
            ),
          );
        }
        if (!snapshot.hasData) {
          return _page(
            title: 'Conclusão',
            body: Center(child: CircularProgressIndicator.adaptive()),
          );
        }
        final data = snapshot.data!;
        // B-LEG-M10-03b (R4) — guincho + gate `mobile:tow:intake` aberto: a
        // conclusão vira a pré-entrada; senão, o fluxo do prestador de sempre.
        final tow =
            data.wo.serviceType == WorkOrderServiceType.tow &&
            MobileGates.towIntake.permite(session);
        if (tow) {
          return _towBody(context, data, offline: offline);
        }
        if (_done) return _receipt(context, data, offline: offline);
        return _page(
          title: 'Conclusão',
          body: _body(context, data, offline: offline),
        );
      },
    );
  }

  /// B-LEG-M10-03b (R5) — o corpo da pré-entrada no formulário único.
  ///
  /// O `TowIntakeForm` é a única
  /// composição visual (CA-R5-08) e usa os tokens do tema ativo (CA-R5-09).
  Widget _towBody(
    BuildContext context,
    _ConclusionData data, {
    required bool offline,
  }) {
    final draft = _towDraft;
    if (draft == null) {
      return _page(
        title: 'Pré-entrada',
        body: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            const Text(_kTowFalhaLer, key: Key('tow-intake-error')),
            FilledButton(
              onPressed: () => setState(() {
                _loadedWorkOrderId = null;
              }),
              child: const Text('Tentar de novo'),
            ),
          ],
        ),
      );
    }
    final retainedRevision = _towReading.hasRevision(draft);
    if (_towSend == TowSend.enviada && !retainedRevision) {
      final completedAt = data.wo.completedAt?.toLocal();
      final localizations = MaterialLocalizations.of(context);
      return AtendimentoConcluidoTela(
        key: const Key('tow-intake-sent'),
        tipo: TipoAtendimento.guincho,
        codigoOs: data.wo.code,
        finalizadoEm: completedAt == null
            ? null
            : '${localizations.formatCompactDate(completedAt)} · '
                  '${localizations.formatTimeOfDay(TimeOfDay.fromDateTime(completedAt))}',
        servico: data.summary.service,
        cliente: data.summary.customer,
        minutosAtualizado: null,
        avisos: [
          const CampoFaixa(
            tom: CampoTom.informacao,
            icone: Icons.local_shipping_outlined,
            texto: 'O pátio ainda precisa conferir e receber o veículo.',
          ),
          if (_towError != null)
            CampoFaixa(
              tom: CampoTom.erro,
              icone: Icons.error_outline,
              texto: _towError!,
            ),
        ],
        onOk: () => context.go('/work-orders/${widget.workOrderId}'),
      );
    }
    final queueSituation = switch (_towSend) {
      TowSend.naFila => CampoSituacao.fila,
      TowSend.comProblema => CampoSituacao.falha,
      _ => null,
    };
    return _page(
      title: 'Pré-entrada',
      body: TowIntakeForm(
        key: retainedRevision ? const ValueKey('tow-intake-accepted') : null,
        workOrderCode: data.wo.code,
        draft: draft,
        onChanged: _saveTowDraft,
        onSubmit: () => _concludeTow(data),
        offline: offline,
        pendingSync: _towSend == TowSend.naFila,
        queueHeader: queueSituation == null
            ? null
            : AtendimentoConcluidoCabecalho(
                tipo: TipoAtendimento.guincho,
                codigoOs: data.wo.code,
                situacao: queueSituation,
              ),
        busy: _towCompleting || _towSend == TowSend.indisponivel,
        safeError: _towError ?? _towSendMessage(_towSend),
        onReturnAfterAcceptance: retainedRevision
            ? () => context.go('/work-orders/${widget.workOrderId}')
            : null,
      ),
    );
  }

  /// MB-4h — depois de concluir, o recibo aprovado. A comissão continua só com
  /// o texto (nenhum valor), e o envio pendente não prende o "OK".
  Widget _receipt(
    BuildContext context,
    _ConclusionData data, {
    required bool offline,
  }) {
    final s = data.summary;
    return AtendimentoConcluidoTela(
      key: const Key('conclusion-synced'),
      tipo: data.wo.serviceType == WorkOrderServiceType.tow
          ? TipoAtendimento.guincho
          : TipoAtendimento.prestador,
      codigoOs: data.wo.code,
      servico: s.service,
      cliente: s.customer,
      veiculo: data.wo.attendedVehiclePlateForDisplay == null
          ? null
          : CampoVeiculo(
              placa: data.wo.attendedVehiclePlateForDisplay,
              tipo: null,
              modelo: data.wo.attendedVehicleModel,
              cor: data.wo.attendedVehicleColor,
            ),
      tempo: s.elapsed == null ? null : s.elapsedLabel,
      pecas: data.materials.isEmpty ? null : '${s.materialsCount}',
      fotos: data.photos,
      situacao: offline ? CampoSituacao.offline : CampoSituacao.fila,
      filaNoRodape: false,
      minutosAtualizado: null,
      onOk: () => context.go('/work-orders/${widget.workOrderId}'),
    );
  }

  Widget _body(
    BuildContext context,
    _ConclusionData data, {
    required bool offline,
  }) {
    final s = data.summary;
    // J-564 C3-01 — "Concluir atendimento" só se oferece quando a OS pode ir para concluída; pausada, a tela diz o
    // que fazer.
    final canComplete = data.wo.status.canTransitionTo(
      WorkOrderStatus.completed,
    );
    final paused = data.wo.status == WorkOrderStatus.paused;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (offline) ...[
          const NetworkStatusBanner(
            key: ValueKey('conclusion-offline'),
            status: NetworkStatus.offline,
            offlineMessage: _kSemConexao,
          ),
          const SizedBox(height: 12),
        ],
        // Tempo e Peças
        Row(
          children: [
            if (s.elapsed != null)
              Expanded(
                child: _StatCard(
                  icon: Icons.timer_outlined,
                  caption: 'Tempo',
                  value: s.elapsedLabel,
                ),
              ),
            if (s.elapsed != null &&
                (data.wo.serviceType == WorkOrderServiceType.provider ||
                    s.materialsCount > 0))
              const SizedBox(width: 10),
            if (data.wo.serviceType == WorkOrderServiceType.provider ||
                s.materialsCount > 0)
              Expanded(
                child: _StatCard(
                  key: const Key('conclusion-parts'),
                  icon: Icons.inventory_2_outlined,
                  caption: 'Peças',
                  value: '${s.materialsCount}',
                  expanded: data.materials.isEmpty ? null : _partsOpen,
                  onTap: data.materials.isEmpty
                      ? null
                      : () => setState(() => _partsOpen = !_partsOpen),
                ),
              ),
          ],
        ),
        if (_partsOpen && data.materials.isNotEmpty) ...[
          const SizedBox(height: 8),
          Card(
            key: const Key('conclusion-parts-list'),
            child: Column(
              children: [
                for (final m in data.materials)
                  ListTile(
                    key: Key('conclusion-part-${m.sku}'),
                    dense: true,
                    leading: const Icon(Icons.inventory_2_outlined, size: 18),
                    title: Text(m.name),
                    subtitle: Text(m.sku),
                    trailing: Text(
                      '${m.quantity} ${m.unit}',
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ),
              ],
            ),
          ),
        ],
        const SizedBox(height: 12),
        // Resumo (decisão 1.D: sem a linha do bem atendido no prestador)
        Card(
          child: Column(
            children: [
              _SummaryRow(label: 'Serviço', value: s.service),
              _SummaryRow(label: 'Cliente', value: s.customer),
              if (s.assetLabel != null && s.assetValue != null)
                _SummaryRow(label: s.assetLabel!, value: s.assetValue ?? ''),
            ],
          ),
        ),
        const SizedBox(height: 16),
        if (data.showChecklistWarning) ...[
          CampoCartaoTom(
            key: const Key('conclusion-checklist-warning'),
            tom: CampoTom.erro,
            builder: (context) => Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    leading: Icon(Icons.warning_amber_outlined),
                    title: Text(_kChecklistTitulo),
                    subtitle: Text(_kChecklistTexto),
                  ),
                  OutlinedButton.icon(
                    key: const Key('conclusion-open-checklist'),
                    onPressed: () => _openChecklist(data.wo),
                    icon: const Icon(Icons.checklist_outlined),
                    label: const Text('Abrir checklist'),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 8),
        ],
        if (!canComplete) ...[
          Card(
            key: const Key('conclusion-cannot-complete'),
            child: ListTile(
              leading: Icon(
                paused ? Icons.pause_circle_outline : Icons.info_outline,
              ),
              title: Text(paused ? _kRetome : workOrderCannotCompleteMessage),
            ),
          ),
          const SizedBox(height: 8),
        ],
        if (_error != null) ...[
          SyncStatusBanner(status: SyncStatus.failed, message: _error!),
          const SizedBox(height: 8),
        ],
        SizedBox(
          width: double.infinity,
          child: FilledButton.icon(
            key: const Key('conclude-button'),
            onPressed: _completing || data.showChecklistWarning || !canComplete
                ? null
                : () => _conclude(data),
            icon: _completing
                ? const SizedBox(
                    width: 18,
                    height: 18,
                    child: CircularProgressIndicator.adaptive(strokeWidth: 2),
                  )
                : const Icon(Icons.check_circle_outline),
            label: const Text('Concluir atendimento'),
          ),
        ),
      ],
    );
  }
}

class _StatCard extends StatelessWidget {
  const _StatCard({
    required this.icon,
    required this.caption,
    required this.value,
    this.expanded,
    this.onTap,
    super.key,
  });

  final IconData icon;
  final String caption;
  final String value;

  /// Com [onTap], o cartão abre e fecha uma lista: [expanded] diz o estado (leitores de tela).
  final bool? expanded;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final content = Padding(
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                icon,
                size: 14,
                color: Theme.of(context).colorScheme.primary,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  caption,
                  style: Theme.of(context).textTheme.labelSmall,
                ),
              ),
              if (onTap != null)
                Icon(
                  expanded == true ? Icons.expand_less : Icons.expand_more,
                  size: 16,
                ),
            ],
          ),
          const SizedBox(height: 8),
          Text(
            value,
            style: Theme.of(
              context,
            ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
          ),
        ],
      ),
    );
    if (onTap == null) return Card(child: content);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: Semantics(
        button: true,
        expanded: expanded,
        label: '$caption: $value',
        child: InkWell(onTap: onTap, child: content),
      ),
    );
  }
}

class _SummaryRow extends StatelessWidget {
  const _SummaryRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return ListTile(
      dense: true,
      title: Text(label, style: Theme.of(context).textTheme.labelSmall),
      subtitle: Text(
        value,
        style: Theme.of(
          context,
        ).textTheme.bodyMedium?.copyWith(fontWeight: FontWeight.w700),
      ),
    );
  }
}
