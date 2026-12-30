import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show ProviderException;
import 'package:uuid/uuid.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/bootstrap/bootstrap_session.dart';
import '../../../core/bootstrap/bootstrap_session_match.dart';
import '../../../core/evidence/evidence_blob_store.dart';
import '../../../core/local_db/app_database.dart';
import '../../../core/local_db/database_provider.dart';
import '../../../core/local_db/drift_checklist_local_store.dart';
import '../../../core/local_db/drift_yard_entry_photo_store.dart';
import '../../../core/local_db/local_form_draft.dart';
import '../../../core/location/location_gate.dart';
import '../../../core/network/api_contracts.dart';
import '../../../core/network/api_error.dart';
import '../../../core/sync/sync_action_factory.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../core/sync/sync_replay_service.dart'
    show checklistProofAllowsBlobRemoval;
import '../../work_orders/data/work_order_local_store.dart';
import '../../work_orders/data/work_order_repository.dart'
    show workOrderLocalStoreProvider;
import '../../work_orders/domain/work_order_models.dart';
import '../domain/checklist_comparison.dart';
import '../domain/checklist_models.dart';
import '../domain/checklist_signature_answer.dart';
import '../domain/yard_entry_photo.dart';
import '../domain/yard_process_models.dart';
import 'checklist_local_store.dart';
import 'checklist_remote_api.dart';
import 'yard_entry_photo_store.dart';
import '../../../core/auth/session_http_client.dart';

enum ChecklistPullOutcome { success, cached, error, pulling }

/// Estado da resolução da run de checklist de uma OS (D-CHK-DISPATCH-CREATE).
enum ChecklistRunResolutionStatus {
  /// Run disponível para o guincheiro responder (baixada do backend ou local
  /// offline).
  ready,

  /// Nenhuma run pré-criada foi devolvida pelo backend. Pode ser OS sem
  /// checklist despachado OU falha de provisão da run (lista vazia é ambígua).
  awaitingDispatch,

  /// B-SAN3-14 (R-R2-02(i)) — sem sinal, a ENTREGA que o servidor nunca
  /// confirmou neste aparelho: nenhuma run local é criada (uma entrega local
  /// sem par ficaria presa e seguraria a OS). "Conecte-se para atualizar."
  deliveryUnverified,
}

class ChecklistRunResolution {
  const ChecklistRunResolution._(this.status, this.run, {this.offline = false});

  factory ChecklistRunResolution.ready(
    MobileChecklistRun run, {
    bool offline = false,
  }) => ChecklistRunResolution._(
    ChecklistRunResolutionStatus.ready,
    run,
    offline: offline,
  );

  factory ChecklistRunResolution.awaitingDispatch() =>
      const ChecklistRunResolution._(
        ChecklistRunResolutionStatus.awaitingDispatch,
        null,
      );

  factory ChecklistRunResolution.deliveryUnverified() =>
      const ChecklistRunResolution._(
        ChecklistRunResolutionStatus.deliveryUnverified,
        null,
        offline: true,
      );

  final ChecklistRunResolutionStatus status;
  final MobileChecklistRun? run;

  /// `true` quando a run é local (backend não alcançado): o app funciona
  /// offline e o server_run_id é gravado no próximo download com conexão.
  final bool offline;

  bool get isReady => status == ChecklistRunResolutionStatus.ready;
  bool get isAwaitingDispatch =>
      status == ChecklistRunResolutionStatus.awaitingDispatch;
  bool get isDeliveryUnverified =>
      status == ChecklistRunResolutionStatus.deliveryUnverified;
}

/// Resultado do diagnóstico de fase de [ChecklistRepository.lookupRunByKind].
/// Separa "fase inexistente" de "fase ambígua" para que a tela de comparação
/// recuse com mensagem honesta em vez de esconder a ambiguidade atrás de um
/// null genérico (P-CHK-FLUTTER-KIND-COLAPSA).
class ChecklistRunKindLookup {
  const ChecklistRunKindLookup({
    required this.run,
    required this.isAmbiguous,
    required this.hasUnknownKindRun,
  });

  /// A run da fase pedida quando existe EXATAMENTE uma; null caso contrário.
  final MobileChecklistRun? run;

  /// `true` quando a OS tem MAIS de uma run da fase pedida — escolher uma em
  /// silêncio poderia confrontar a run errada na comparação.
  final bool isAmbiguous;

  /// `true` quando a OS tem alguma run cuja fase esta versão do app não
  /// reconhece ([MobileChecklistRunKind.unknown]) — o pareamento
  /// coleta × entrega deixa de ser confiável.
  final bool hasUnknownKindRun;
}

/// B-LEG-M02-10c — o portão de localização fechado bloqueia o ENVIO da
/// correção (adoção da sucessora). O trabalho local permanece intacto: nada é
/// apagado, nada é enviado (A-08 "mantém localização obrigatória").
final class YardCorrectionLocationBlocked implements Exception {
  const YardCorrectionLocationBlocked();

  @override
  String toString() => 'YardCorrectionLocationBlocked';
}

/// B-LEG-M02-10c — o que a tela mostra da correção em PT-BR: o motivo
/// declarado pela gestão (chega pelo recibo do replay) e a existência da
/// versão anterior (A-09: sem termo técnico nem UUID visível).
class YardCorrectionInfo {
  const YardCorrectionInfo({
    this.reopenReason,
    this.hasPreviousVersion = false,
  });

  final String? reopenReason;
  final bool hasPreviousVersion;
}

class ChecklistRepository extends ChangeNotifier {
  ChecklistRepository({
    required BootstrapSession session,
    required SyncQueueRepository syncQueue,
    required SyncActionFactory actionFactory,
    required ChecklistLocalStore localStore,
    required ChecklistRemoteApi remoteApi,
    Object? completionDatabase,
    EvidenceBlobStore? blobStore,
    WorkOrderLocalStore? workOrderStore,
    YardEntryPhotoStore? entryPhotoStore,
    bool Function()? locationSendAllowed,
  }) : _session = session,
       _syncQueue = syncQueue,
       _actionFactory = actionFactory,
       _localStore = localStore,
       _remoteApi = remoteApi,
       _completionDatabase = completionDatabase,
       _blobStore = blobStore,
       _workOrderStore = workOrderStore,
       _entryPhotoStore = entryPhotoStore,
       _locationSendAllowed = locationSendAllowed;

  final BootstrapSession _session;
  final SyncQueueRepository _syncQueue;
  final SyncActionFactory _actionFactory;
  final ChecklistLocalStore _localStore;
  final ChecklistRemoteApi _remoteApi;
  final Object? _completionDatabase;
  // Blob store da foto de checklist (binário local até subir por multipart).
  // Opcional: em testes sem foto pode ser nulo (addAttachment só grava metadado).
  final EvidenceBlobStore? _blobStore;
  // B-SAN3-14 (R-A5) — a fonte das OS de guincho abertas para a pré-carga.
  // Opcional: sem ela, [prefetchRunsForOpenTowWorkOrders] não faz nada (o
  // provedor de produção sempre a monta; um teste prova isso).
  final WorkOrderLocalStore? _workOrderStore;
  // B-FECHA-VISTORIA-FOTOS — a fila das fotos da entrada: guarda as posições
  // pedidas junto do modelo e entra na marca "Aguardando envio".
  final YardEntryPhotoStore? _entryPhotoStore;
  // B-LEG-M02-10c — gate de localização do envio da correção (T-09b). Nulo =
  // sem gate (testes antigos); o provedor de produção liga ao portão do app.
  final bool Function()? _locationSendAllowed;
  final Uuid _uuid = const Uuid();

  bool get _locationBlocksSending => _locationSendAllowed?.call() == false;

  static const Set<String> _checklistActionTypes = {
    'checklist.yard_run_create',
    ChecklistSyncActionTypes.runCreate,
    ChecklistSyncActionTypes.answerUpsert,
    ChecklistSyncActionTypes.runComplete,
    ChecklistSyncActionTypes.markerCreate,
    ChecklistSyncActionTypes.divergenceCreate,
    ChecklistSyncActionTypes.acknowledgementCreate,
    ChecklistSyncActionTypes.attachmentAttach,
  };

  List<MobileChecklistTemplate> _templates = [];
  bool _loaded = false;
  bool _isPulling = false;
  DateTime? _lastPulledAt;
  String? _lastPullError;

  List<MobileChecklistTemplate> get templates => List.unmodifiable(_templates);

  bool get isPulling => _isPulling;
  DateTime? get lastPulledAt => _lastPulledAt;
  String? get lastPullError => _lastPullError;
  bool get hasCache => _templates.isNotEmpty;

  Future<void> load({bool seedIfEmpty = true}) async {
    if (_loaded) return;

    // _isPulling is set synchronously so the first build can read it.
    // notifyListeners() is deferred until after the first await to avoid
    // calling setState() during a widget build.
    _isPulling = true;

    try {
      final remote = await _remoteApi.fetchAvailableChecklists(
        tenantId: _session.activeTenant.tenantId,
      );
      for (final t in remote) {
        await _localStore.saveTemplate(t);
      }
      _templates = remote;
      _lastPulledAt = DateTime.now().toUtc();
      _lastPullError = null;
      _loaded = true;
      _isPulling = false;
      notifyListeners();
      return;
    } catch (e) {
      _lastPullError = e is ApiError
          ? e.safeMessage
          : 'Não foi possível atualizar os modelos de checklist agora.';
      _isPulling = false;
      // fall through to local cache / seed
    }

    final stored = await _localStore.loadTemplates(
      _session.activeTenant.tenantId,
    );
    if (stored.isEmpty && seedIfEmpty) {
      final seeds = _seedTemplates(_session);
      final schemas = _seedSchemas(_session);
      for (final t in seeds) {
        await _localStore.saveTemplate(t);
      }
      for (final s in schemas) {
        await _localStore.saveSchema(s);
      }
      _templates = seeds;
    } else {
      _templates = stored;
    }
    _loaded = true;
    notifyListeners();
  }

  Future<ChecklistPullOutcome> refresh() async {
    if (_isPulling) return ChecklistPullOutcome.pulling;
    _loaded = false;
    _isPulling = true;
    notifyListeners();
    try {
      final remote = await _remoteApi.fetchAvailableChecklists(
        tenantId: _session.activeTenant.tenantId,
      );
      for (final t in remote) {
        await _localStore.saveTemplate(t);
      }
      _templates = remote;
      _lastPulledAt = DateTime.now().toUtc();
      _lastPullError = null;
      _loaded = true;
      return ChecklistPullOutcome.success;
    } catch (e) {
      _lastPullError = e is ApiError
          ? e.safeMessage
          : 'Não foi possível atualizar os modelos de checklist agora.';
      _loaded = true;
      return _templates.isEmpty
          ? ChecklistPullOutcome.error
          : ChecklistPullOutcome.cached;
    } finally {
      _isPulling = false;
      notifyListeners();
    }
  }

  List<MobileChecklistTemplate> get activeTemplates =>
      _templates.where((t) => t.isActive).toList();

  Future<MobileChecklistSchema?> getSchema(String checklistId) async {
    try {
      final remote = await _remoteApi.fetchChecklistRender(checklistId);
      await _localStore.saveSchema(remote);
      return remote;
    } catch (_) {
      return _localStore.loadSchema(checklistId);
    }
  }

  /// Local runs belonging to the active organization and executor.
  Future<List<MobileChecklistRun>> getRunsForWorkOrder(
    String workOrderId,
  ) async {
    final tenantId = _session.activeTenant.tenantId;
    final userId = _session.user.userId;
    if (tenantId.trim().isEmpty || userId.trim().isEmpty) return const [];

    final runs = await _localStore.loadRunsForWorkOrder(workOrderId);
    return runs
        .where(
          (run) => run.tenantId == tenantId && run.executedByUserId == userId,
        )
        .toList();
  }

  /// Caches a server-selected yard form for one process and the current user.
  /// A cached shell has no create action until the field worker starts it.
  Future<MobileChecklistRun> cacheYardAvailability(String processId) async {
    final api = _remoteApi;
    if (api is! YardChecklistRemoteApi) throw const ApiNetworkError();
    final availability = await (api as YardChecklistRemoteApi)
        .fetchYardAvailability(processId);
    if (availability.processId != processId ||
        availability.template.status != 'active') {
      throw const ApiConflictError();
    }
    final tenantId = _session.activeTenant.tenantId;
    await _localStore.saveTemplate(
      MobileChecklistTemplate(
        id: availability.template.id,
        tenantId: tenantId,
        title: availability.template.title,
        description: availability.template.description,
        isRequired: availability.template.isRequired,
        schemaVersion: availability.template.schemaVersion,
        status: availability.template.status,
      ),
    );
    await _localStore.saveSchema(availability.schema);
    await _cacheEntryPhotoRequirements(availability);
    // B-LEG-M02-10c — com a correção adotada existem DUAS runs locais do
    // mesmo ator/processo (a original concluída e a sucessora em andamento):
    // a corrente é a em andamento mais recente, nunca a encerrada.
    final existing = _pickCurrentYardRun(
      (await getRunsForWorkOrder(
        processId,
      )).where((r) => r.kind == MobileChecklistRunKind.yardEntry).toList(),
    );
    if (existing != null) return existing;
    final run = _buildLocalRun(
      checklistId: availability.template.id,
      workOrderId: processId,
      schemaVersion: availability.schema.version,
      kind: MobileChecklistRunKind.yardEntry,
    );
    await _localStore.saveRun(run);
    notifyListeners();
    return run;
  }

  Future<void> _cacheEntryPhotoRequirements(
    YardChecklistAvailability availability,
  ) async {
    final store = _entryPhotoStore;
    final requirements = availability.photoRequirements;
    if (store == null || requirements == null) return;
    final owner = _entryPhotoOwner;
    final known = await store.loadPlan(owner, availability.processId);
    await store.savePlan(
      owner,
      availability.processId,
      YardEntryPhotoPlan(
        requirements: requirements,
        storedPositions: known?.storedPositions ?? const {},
        fetchedAt: DateTime.now().toUtc(),
      ),
    );
  }

  YardPhotoOwner get _entryPhotoOwner => (
    tenantId: _session.activeTenant.tenantId.trim(),
    userId: _session.user.userId.trim(),
  );

  /// Starts an already cached yard form, including without network access.
  /// The server resolves the template again from the process; the local ID is
  /// kept only for queue dependencies and never sent as authority.
  Future<MobileChecklistRun> startYardRun(String processId) async {
    final tenantId = _session.activeTenant.tenantId;
    final userId = _session.user.userId;
    final run = _pickCurrentYardRun(
      (await getRunsForWorkOrder(processId))
          .where(
            (r) =>
                r.kind == MobileChecklistRunKind.yardEntry &&
                r.status == MobileChecklistRunStatus.inProgress,
          )
          .toList(),
    );
    if (run == null) throw const ApiNetworkError();
    final alreadyQueued = (await _syncQueue.actionsForTenant(tenantId)).any(
      (a) =>
          a.type == 'checklist.yard_run_create' &&
          a.payload['local_run_id'] == run.localId &&
          a.userId == userId,
    );
    if (!alreadyQueued && run.serverId == null) {
      await _syncQueue.enqueue(
        _actionFactory.create(
          tenantId: tenantId,
          userId: userId,
          type: 'checklist.yard_run_create',
          payload: {
            'process_id': processId,
            'phase': 'entry',
            'local_run_id': run.localId,
          },
        ),
      );
    }
    notifyListeners();
    return run;
  }

  /// B-LEG-M02-03c (R-03c-ENFILEIRA) — prepara a vistoria de ENTRADA do pátio
  /// ANTES de navegar: pré-carga do modelo publicado (com rede), retomada da
  /// run local `yardEntry` e criação `checklist.yard_run_create` persistida na
  /// fila quando a run ainda não tem `serverId`. Offline no clique, usa só a
  /// run e o schema já gravados; sem cache válido, lança e NÃO cria run vazia.
  /// Run concluída com `serverId` vazio (órfã da sonda da crítica): recupera a
  /// criação com o MESMO `local_run_id`, sem reabrir nem duplicar nada.
  Future<MobileChecklistRun> prepareYardEntryRun(String processId) async {
    await load();
    // B-LEG-M02-10c — a run corrente do ator: com correção adotada, a
    // sucessora em andamento vence a original concluída (inclusive offline).
    final existing = _pickCurrentYardRun(
      (await getRunsForWorkOrder(
        processId,
      )).where((r) => r.kind == MobileChecklistRunKind.yardEntry).toList(),
    );
    if (existing != null &&
        existing.status == MobileChecklistRunStatus.completed) {
      // B-LEG-M02-10c (Q6=A) — a gestão pode ter reaberto esta vistoria:
      // procura a sucessora e a ADOTA sem apagar a original. Sem rede, não dá
      // para saber agora: segue na versão encerrada (estado honesto) e o
      // trabalho local fica intacto. Portão de localização fechado: não envia.
      if (!_locationBlocksSending) {
        try {
          final adotada = await adoptYardCorrectionRun(processId);
          if (adotada != null) return adotada;
        } on ApiError {
          // offline/erro de leitura: mantém o comportamento da 03c abaixo.
        }
      }
      if (!_hasServerRunId(existing)) {
        await _ensureYardCreateAction(existing, processId);
        notifyListeners();
      }
      return existing;
    }
    MobileChecklistRun run;
    try {
      run = await cacheYardAvailability(processId);
    } on ApiError {
      if (existing == null) rethrow;
      final schema = await _localStore.loadSchema(existing.checklistId);
      if (schema == null) rethrow;
      run = existing;
    }
    await _ensureYardCreateAction(run, processId);
    notifyListeners();
    return run;
  }

  /// Garante UMA ação de criação persistida para a run local (idempotente por
  /// organização/usuário/run, inclusive em retry/conflito: ação já existente
  /// em qualquer status não se duplica).
  Future<void> _ensureYardCreateAction(
    MobileChecklistRun run,
    String processId,
  ) async {
    if (_hasServerRunId(run)) return;
    final tenantId = _session.activeTenant.tenantId;
    final userId = _session.user.userId;
    final alreadyQueued = (await _syncQueue.actionsForTenant(tenantId)).any(
      (a) =>
          a.type == 'checklist.yard_run_create' &&
          a.payload['local_run_id'] == run.localId &&
          a.userId == userId,
    );
    if (alreadyQueued) return;
    await _syncQueue.enqueue(
      _actionFactory.create(
        tenantId: tenantId,
        userId: userId,
        type: 'checklist.yard_run_create',
        payload: {
          'process_id': processId,
          'phase': _yardRunPhase(run),
          'local_run_id': run.localId,
        },
      ),
    );
  }

  // ── B-LEG-M02-04b — camada de dados da vistoria de SAÍDA ─────────────────
  //
  // A saída reusa a fila offline e o envio idempotente (`client_action_id`)
  // da entrada; o que muda é a fase (`exit` → `custody_exit`), a assinatura/
  // ciência de quem retira e a comparação lida do servidor.

  /// Fase de sync de uma run de pátio, declarada pelo próprio kind.
  String _yardRunPhase(MobileChecklistRun run) =>
      run.kind == MobileChecklistRunKind.yardExit ? 'exit' : 'entry';

  bool _isYardRunKind(MobileChecklistRunKind kind) =>
      kind == MobileChecklistRunKind.yardEntry ||
      kind == MobileChecklistRunKind.yardExit;

  /// Caches o formulário de SAÍDA selecionado pelo servidor (`?phase=exit`),
  /// mesmo contrato da entrada. Sem ação de criação até o campo iniciar.
  Future<MobileChecklistRun> cacheYardExitAvailability(String processId) async {
    final api = _remoteApi;
    if (api is! YardChecklistRemoteApi) throw const ApiNetworkError();
    final availability = await (api as YardChecklistRemoteApi)
        .fetchYardExitAvailability(processId);
    if (availability.processId != processId ||
        availability.template.status != 'active') {
      throw const ApiConflictError();
    }
    final tenantId = _session.activeTenant.tenantId;
    await _localStore.saveTemplate(
      MobileChecklistTemplate(
        id: availability.template.id,
        tenantId: tenantId,
        title: availability.template.title,
        description: availability.template.description,
        isRequired: availability.template.isRequired,
        schemaVersion: availability.template.schemaVersion,
        status: availability.template.status,
      ),
    );
    await _localStore.saveSchema(availability.schema);
    final existing = _pickCurrentYardRun(
      (await getRunsForWorkOrder(
        processId,
      )).where((r) => r.kind == MobileChecklistRunKind.yardExit).toList(),
    );
    if (existing != null) return existing;
    final run = _buildLocalRun(
      checklistId: availability.template.id,
      workOrderId: processId,
      schemaVersion: availability.schema.version,
      kind: MobileChecklistRunKind.yardExit,
    );
    await _localStore.saveRun(run);
    notifyListeners();
    return run;
  }

  /// Inicia a vistoria de SAÍDA já em cache, inclusive sem rede.
  Future<MobileChecklistRun> startYardExitRun(String processId) async {
    final run = _pickCurrentYardRun(
      (await getRunsForWorkOrder(processId))
          .where(
            (r) =>
                r.kind == MobileChecklistRunKind.yardExit &&
                r.status == MobileChecklistRunStatus.inProgress,
          )
          .toList(),
    );
    if (run == null) throw const ApiNetworkError();
    await _ensureYardCreateAction(run, processId);
    notifyListeners();
    return run;
  }

  /// Prepara a vistoria de SAÍDA ANTES de navegar (espelho da entrada):
  /// pré-carga do modelo publicado, retomada da run local `yardExit` e
  /// criação `checklist.yard_run_create` (phase=exit) persistida na fila.
  /// Offline no clique usa só o que já está gravado; sem cache válido, LANÇA
  /// e não cria run vazia (nada some sem internet — A-08).
  Future<MobileChecklistRun> prepareYardExitRun(String processId) async {
    await load();
    final existing = _pickCurrentYardRun(
      (await getRunsForWorkOrder(
        processId,
      )).where((r) => r.kind == MobileChecklistRunKind.yardExit).toList(),
    );
    if (existing != null &&
        existing.status == MobileChecklistRunStatus.completed) {
      // Portão de localização fechado: não envia; o trabalho local fica.
      if (!_locationBlocksSending && !_hasServerRunId(existing)) {
        await _ensureYardCreateAction(existing, processId);
        notifyListeners();
      }
      return existing;
    }
    MobileChecklistRun run;
    try {
      run = await cacheYardExitAvailability(processId);
    } on ApiError {
      if (existing == null) rethrow;
      final schema = await _localStore.loadSchema(existing.checklistId);
      if (schema == null) rethrow;
      run = existing;
    }
    await _ensureYardCreateAction(run, processId);
    notifyListeners();
    return run;
  }

  /// Comparação ENTRADA × SAÍDA lida do servidor (fonte única — E2).
  Future<YardExitComparison> fetchYardExitComparison(String processId) async {
    final api = _remoteApi;
    if (api is! YardChecklistRemoteApi) throw const ApiNetworkError();
    return (api as YardChecklistRemoteApi).fetchYardExitComparison(processId);
  }

  // ── B-LEG-M02-10c — correção da vistoria de pátio (Q6=A) ─────────────────
  //
  // A gestão reabre a vistoria concluída (10a/10d); o campo NUNCA reabre. O
  // app ADOTA a sucessora pela leitura já contratada (`state` da
  // disponibilidade 03a) e preserva o trabalho offline: o pedido fica na fila
  // como `checklist.yard_run_create` chaveado por tenant+usuário+
  // client_action_id (o replay idêntico retorna a MESMA run — `already_applied`
  // ou `adopt_existing_run_and_continue` — e nenhum reenvio duplicado cria
  // segunda versão), e o que estava preso na run travada reenvia sem perda.

  /// A run corrente do ator para o processo: em andamento primeiro, depois a
  /// mais recente. Com uma run só (fluxo 03b/03c) o resultado não muda.
  MobileChecklistRun? _pickCurrentYardRun(List<MobileChecklistRun> mine) {
    if (mine.isEmpty) return null;
    final ordenadas = [...mine]
      ..sort((a, b) {
        final aAtiva = a.status == MobileChecklistRunStatus.inProgress ? 0 : 1;
        final bAtiva = b.status == MobileChecklistRunStatus.inProgress ? 0 : 1;
        if (aAtiva != bAtiva) return aAtiva.compareTo(bAtiva);
        return b.startedAt.compareTo(a.startedAt);
      });
    return ordenadas.first;
  }

  /// Adota a sucessora criada pela gestão, preservando a original (prova
  /// concluída: nada é apagado nem editado). Devolve `null` quando o servidor
  /// não tem run corrente ativa para adotar. Portão de localização fechado →
  /// [YardCorrectionLocationBlocked] ANTES de qualquer chamada de rede
  /// (T-09b): o trabalho local permanece como está.
  Future<MobileChecklistRun?> adoptYardCorrectionRun(String processId) async {
    if (_locationBlocksSending) throw const YardCorrectionLocationBlocked();
    final api = _remoteApi;
    if (api is! YardChecklistRemoteApi) throw const ApiNetworkError();
    final availability = await (api as YardChecklistRemoteApi)
        .fetchYardAvailability(processId);
    if (availability.processId != processId ||
        availability.template.status != 'active') {
      throw const ApiConflictError();
    }
    final stateRunId = availability.stateRunId?.trim() ?? '';
    final stateStatus = availability.stateStatus?.trim() ?? '';
    if (stateRunId.isEmpty ||
        stateStatus.isEmpty ||
        stateStatus == 'not_started' ||
        _isTerminalRunStatus(stateStatus)) {
      return null;
    }
    final tenantId = _session.activeTenant.tenantId;
    final mine = (await getRunsForWorkOrder(
      processId,
    )).where((r) => r.kind == MobileChecklistRunKind.yardEntry).toList();
    // Replay idêntico / nova sessão: a sucessora já adotada é a MESMA run
    // (nenhuma segunda versão local nasce do reenvio).
    final jaAdotada = mine
        .where((r) => (r.serverId?.trim() ?? '') == stateRunId)
        .firstOrNull;
    final original = _pickOriginalForCorrection(mine, stateRunId);
    if (jaAdotada != null) {
      // Crash entre gravar a run e enfileirar o pedido: recupera sem duplicar.
      await _enqueueCorrectionAction(jaAdotada, original, processId);
      return jaAdotada;
    }
    await _localStore.saveTemplate(
      MobileChecklistTemplate(
        id: availability.template.id,
        tenantId: tenantId,
        title: availability.template.title,
        description: availability.template.description,
        isRequired: availability.template.isRequired,
        schemaVersion: availability.template.schemaVersion,
        status: availability.template.status,
      ),
    );
    await _localStore.saveSchema(availability.schema);
    var sucessora = _buildLocalRun(
      checklistId: availability.template.id,
      workOrderId: processId,
      schemaVersion: availability.schema.version,
      kind: MobileChecklistRunKind.yardEntry,
      serverId: stateRunId,
    );
    // A-05: a versão reaberta copia as respostas permitidas; a assinatura da
    // correção NÃO se forja — o campo assina de novo.
    final semeadas = _seedCorrectionAnswers(original);
    if (semeadas.isNotEmpty) {
      sucessora = sucessora.copyWith(answers: semeadas);
    }
    await _localStore.saveRun(sucessora);
    await _enqueueCorrectionAction(sucessora, original, processId);
    notifyListeners();
    return sucessora;
  }

  MobileChecklistRun? _pickOriginalForCorrection(
    List<MobileChecklistRun> mine,
    String stateRunId,
  ) {
    final candidatas =
        mine.where((r) => (r.serverId?.trim() ?? '') != stateRunId).toList()
          ..sort((a, b) => b.startedAt.compareTo(a.startedAt));
    return candidatas.firstOrNull;
  }

  Map<String, MobileChecklistAnswer> _seedCorrectionAnswers(
    MobileChecklistRun? original,
  ) {
    if (original == null) return const {};
    final semeadas = <String, MobileChecklistAnswer>{};
    for (final entrada in original.answers.entries) {
      if (MobileChecklistSignatureAnswer.tryDecode(entrada.value.textValue) !=
          null) {
        continue;
      }
      semeadas[entrada.key] = entrada.value;
    }
    return semeadas;
  }

  /// O pedido da correção na fila local: UMA ação por run adotada, chaveada
  /// por tenant+usuário+client_action_id (idempotência durável do contrato
  /// 03a). O vínculo da original viaja no payload (persistido; sem schema
  /// novo) para a tela mostrar a cadeia de versões.
  Future<void> _enqueueCorrectionAction(
    MobileChecklistRun run,
    MobileChecklistRun? original,
    String processId,
  ) async {
    final tenantId = _session.activeTenant.tenantId;
    final userId = _session.user.userId;
    final jaEnfileirada = (await _syncQueue.actionsForTenant(tenantId)).any(
      (a) =>
          a.type == 'checklist.yard_run_create' &&
          a.payload['local_run_id'] == run.localId &&
          a.userId == userId,
    );
    if (jaEnfileirada) return;
    await _syncQueue.enqueue(
      _actionFactory.create(
        tenantId: tenantId,
        userId: userId,
        type: 'checklist.yard_run_create',
        payload: {
          'process_id': processId,
          'phase': 'entry',
          'local_run_id': run.localId,
          'correction': true,
          if (original != null) 'original_local_run_id': original.localId,
        },
      ),
    );
  }

  /// O que a tela mostra da correção (A-09, PT-BR, sem UUID): o motivo
  /// declarado pela gestão — quando o recibo do replay já o trouxe — e a
  /// existência da versão anterior. `null` quando a run não é uma correção.
  Future<YardCorrectionInfo?> yardCorrectionInfo(String localRunId) async {
    final run = await _localStore.loadRun(localRunId);
    if (run == null) return null;
    final serverId = run.serverId?.trim() ?? '';
    String? motivo;
    var temAnterior = false;
    for (final a in await _syncQueue.actionsForTenant(run.tenantId)) {
      if (!_checklistActionTypes.contains(a.type)) continue;
      final mesmaRun =
          a.payload['local_run_id'] == localRunId ||
          (serverId.isNotEmpty && a.payload['server_run_id'] == serverId);
      if (!mesmaRun) continue;
      motivo ??= a.payload['reopen_reason'] as String?;
      if (a.payload['reopened_from_run_id'] != null ||
          a.payload['original_local_run_id'] != null) {
        temAnterior = true;
      }
    }
    if (motivo == null && !temAnterior) return null;
    return YardCorrectionInfo(
      reopenReason: motivo,
      hasPreviousVersion: temAnterior,
    );
  }

  /// Orientação honesta quando uma ação da run está presa em conflito: o
  /// trabalho está guardado no aparelho e a saída é manual. Nunca anuncia
  /// conclusão (T-08c). `null` quando não há bloqueio visível.
  Future<String?> yardRunBlockedNotice(String localRunId) async {
    final tenantId = _session.activeTenant.tenantId;
    for (final a in await _syncQueue.actionsForTenant(tenantId)) {
      if (a.status != SyncStatus.conflict) continue;
      if (a.payload['local_run_id'] != localRunId) continue;
      final orientacao =
          a.payload['conflict_next_action'] as String? ?? a.lastErrorCode;
      switch (orientacao) {
        case 'stop_retrying_and_request_run_reopen':
          return 'A vistoria foi concluída no servidor e não aceita mais '
              'mudanças. Seu trabalho está guardado no aparelho. A gestão '
              'precisa reabrir a vistoria para você continuar.';
        case 'adopt_existing_run_and_continue':
          return null; // a adoção resolve sozinha no próximo passe
        case 'drop_duplicate_or_create_new_client_action_id':
          return 'Há um registro duplicado na fila. Abra "Sincronização" '
              'para resolver.';
        default:
          return 'Há um registro desta vistoria em conflito, aguardando sua '
              'decisão. Abra "Sincronização" para resolver.';
      }
    }
    return null;
  }

  /// Resolver o conflito e REENVIAR SEM PERDA (§1 da fatia): com a sucessora
  /// adotada, o trabalho que ficou preso na run travada (conflito, falha ou
  /// ainda pendente contra a run concluída) volta para a fila endereçado a
  /// ela, e a foto que o servidor não confirmou `stored` segue para upload
  /// pela sucessora — o blob só sai pelo critério do predicado central
  /// `checklist_reopen_blob_retention`. Devolve o número de itens reenviados;
  /// `0` quando ainda não há sucessora adotada (nada a fazer, nada some).
  Future<int> reattachConflictedWorkToCorrection(String processId) async {
    final tenantId = _session.activeTenant.tenantId;
    final mine = (await getRunsForWorkOrder(
      processId,
    )).where((r) => r.kind == MobileChecklistRunKind.yardEntry).toList();
    final sucessora = _pickCurrentYardRun(mine);
    if (sucessora == null ||
        sucessora.status != MobileChecklistRunStatus.inProgress ||
        !_hasServerRunId(sucessora)) {
      return 0;
    }
    final originals =
        mine
            .where(
              (r) =>
                  r.localId != sucessora.localId &&
                  r.status == MobileChecklistRunStatus.completed,
            )
            .toList()
          ..sort((a, b) => b.startedAt.compareTo(a.startedAt));
    final origem = originals.firstOrNull;
    if (origem == null) return 0;

    var reenviados = 0;
    final reenviaveis = {..._checklistActionTypes}
      ..remove('checklist.yard_run_create');
    DateTime? conclusaoReaplicada;
    for (final a in await _syncQueue.actionsForTenant(tenantId)) {
      if (!reenviaveis.contains(a.type)) continue;
      if (a.payload['local_run_id'] != origem.localId) continue;
      if (a.status != SyncStatus.conflict &&
          a.status != SyncStatus.failed &&
          a.status != SyncStatus.pending) {
        continue;
      }
      await _syncQueue.update(
        a.copyWith(
          status: SyncStatus.pending,
          retryCount: 0,
          clearLastErrorCode: true,
          clearLastSafeError: true,
          payload: {
            ...a.payload,
            'local_run_id': sucessora.localId,
            'server_run_id': sucessora.serverId,
            'reattached_from_run_id': origem.localId,
          },
        ),
      );
      if (a.type == ChecklistSyncActionTypes.runComplete) {
        final concluidoEm = a.payload['completed_at'];
        conclusaoReaplicada = concluidoEm is String
            ? DateTime.tryParse(concluidoEm)
            : null;
      }
      reenviados++;
    }
    // A intenção de conclusão reaplicada na sucessora (espelha completeRun:
    // marca local e o servidor confirma no replay). Sem isso o app reabriria
    // a tarefa já concluída pelo campo e duplicaria a conclusão.
    if (conclusaoReaplicada != null) {
      await _localStore.saveRun(
        sucessora.copyWith(
          status: MobileChecklistRunStatus.completed,
          completedAt: conclusaoReaplicada,
        ),
      );
    }
    // Fotos presas na original: a retenção é a central — só o que o servidor
    // já confirmou `stored` não reenvia (e o blob residual só sai por esse
    // critério); todo o resto PRESERVA ação e blob (T-09a, M-12).
    for (final att in await _localStore.loadAttachmentsPendingUpload()) {
      if (att.runId != origem.localId) continue;
      if (checklistProofAllowsBlobRemoval(_serverUploadStatusOf(att))) {
        final ref = att.localBlobRef;
        if (ref != null) await _blobStore?.delete(ref);
        continue;
      }
      await _localStore.saveAttachment(
        MobileChecklistAttachmentMetadata(
          localId: att.localId,
          runId: sucessora.localId,
          fieldId: att.fieldId,
          fileName: att.fileName,
          mimeType: att.mimeType,
          sizeBytes: att.sizeBytes,
          checksum: att.checksum,
          captureSource: att.captureSource,
          syncStatus: att.syncStatus,
          localBlobRef: att.localBlobRef,
          uploadStatus: SyncStatus.pending,
        ),
      );
      reenviados++;
    }
    notifyListeners();
    return reenviados;
  }

  String? _serverUploadStatusOf(MobileChecklistAttachmentMetadata att) {
    if (att.uploadStatus == SyncStatus.synced) return 'stored';
    return switch (att.uploadErrorCode) {
      'PENDING_REVIEW' => 'pending_review',
      'SCAN_FAILED' => 'scan_failed',
      'UPLOAD_REJECTED' => 'rejected',
      _ => null,
    };
  }

  /// B-SAN3-14 (J-546, C3-F1) — o modelo em cache no aparelho, sem rede. A
  /// tela de execução abre com ele (nome e campos obrigatórios); a pré-carga
  /// é quem atualiza o cache.
  Future<MobileChecklistSchema?> getCachedSchema(String checklistId) =>
      _localStore.loadSchema(checklistId);

  /// B-SAN3-14 (J-546, C3-F2) — as execuções desta OS que ainda têm ação de
  /// vistoria ou foto na fila do aparelho, pelo id local. É o que a tela
  /// mostra como "Salvo no aparelho" e "Na fila". Só lê o aparelho.
  Future<Set<String>> localRunIdsWithPendingActions(String workOrderId) async {
    final tenantId = _session.activeTenant.tenantId;
    final runIds = {
      for (final run in await getRunsForWorkOrder(workOrderId)) run.localId,
    };
    if (runIds.isEmpty) return const {};
    final pending = <String>{};
    for (final action in await _syncQueue.pendingForTenant(tenantId)) {
      if (!_checklistActionTypes.contains(action.type)) continue;
      final localRunId = action.payload['local_run_id'];
      if (localRunId is String && runIds.contains(localRunId)) {
        pending.add(localRunId);
      }
    }
    for (final att in await _localStore.loadAttachmentsPendingUpload()) {
      if (runIds.contains(att.runId)) pending.add(att.runId);
    }
    return pending;
  }

  /// B-LEG-M02-03c — a lista estreita de custódias do pátio, com a marca LOCAL
  /// "Aguardando envio" por processo (ação/foto na fila deste ator/organização).
  /// A marca vale acima da situação do servidor. Atualizar a lista NUNCA apaga
  /// run, resposta, anexo nem item da fila (E3c-M.4, T-20).
  Future<YardProcessPage> listYardProcesses({
    String? status,
    List<String>? entryInspectionStatuses,
    String? search,
    int limit = 20,
    int offset = 0,
  }) async {
    final api = _remoteApi;
    if (api is! YardChecklistRemoteApi) throw const ApiNetworkError();
    final page = await (api as YardChecklistRemoteApi).fetchYardProcesses(
      status: status,
      entryInspectionStatuses: entryInspectionStatuses,
      search: search,
      limit: limit,
      offset: offset,
    );
    final tenantId = _session.activeTenant.tenantId;
    final userId = _session.user.userId;
    final photoProcesses = {
      for (final draft
          in await _entryPhotoStore?.loadWithFile(_entryPhotoOwner) ??
              const <YardEntryPhotoDraft>[])
        if (draft.status.awaitsSend) draft.processId,
    };
    final items = <YardProcessItem>[];
    for (final item in page.items) {
      final pending = await localRunIdsWithPendingActions(item.processId);
      items.add(
        item.copyWith(
          awaitingSend:
              pending.isNotEmpty || photoProcesses.contains(item.processId),
        ),
      );
    }
    final localPending = <String>{...photoProcesses};
    for (final action in await _syncQueue.pendingForTenant(tenantId)) {
      if (!_checklistActionTypes.contains(action.type)) continue;
      final localRunId = action.payload['local_run_id'];
      if (localRunId is! String) continue;
      final run = await _localStore.loadRun(localRunId);
      if (run != null &&
          run.tenantId == tenantId &&
          run.executedByUserId == userId &&
          run.kind == MobileChecklistRunKind.yardEntry) {
        localPending.add(run.workOrderId);
      }
    }
    for (final att in await _localStore.loadAttachmentsPendingUpload()) {
      final run = await _localStore.loadRun(att.runId);
      if (run != null &&
          run.tenantId == tenantId &&
          run.executedByUserId == userId &&
          run.kind == MobileChecklistRunKind.yardEntry) {
        localPending.add(run.workOrderId);
      }
    }
    return YardProcessPage(
      items: items,
      total: page.total,
      limit: page.limit,
      offset: page.offset,
      localPendingProcessCount: localPending.length,
    );
  }

  /// D-CHK-DISPATCH-CREATE — o guincheiro NÃO cria a run: o despacho a cria e o
  /// app a BAIXA. Este método resolve a run que o guincheiro deve responder:
  ///
  /// - backend devolve a run pré-criada → grava o server_run_id na run local e
  ///   carimba as ações já enfileiradas dessa run (offline → syncável); `ready`.
  /// - backend devolve lista vazia → `awaitingDispatch` (sem checklist despachado
  ///   OU falha de provisão — a lista vazia é AMBÍGUA). NÃO cria run nem enfileira
  ///   `runCreate`.
  /// - backend inalcançável (offline) → retoma/cria uma run local para trabalhar
  ///   offline (SEM `runCreate`); o server_run_id chega no próximo download.
  Future<ChecklistRunResolution> resolveRunForWorkOrder({
    required String checklistId,
    required String workOrderId,
    required String schemaVersion,
    MobileChecklistRunKind kind = MobileChecklistRunKind.collection,
  }) async {
    final locaisDoModelo = (await getRunsForWorkOrder(
      workOrderId,
    )).where((r) => r.checklistId == checklistId && r.kind == kind).toList();
    // B-LEG-M02-10c — na vistoria de pátio podem coexistir a original
    // concluída e a sucessora da correção: a tela abre a corrente (em
    // andamento, mais recente). Nas fases de OS o comportamento não muda.
    final existingLocal = kind == MobileChecklistRunKind.yardEntry
        ? _pickCurrentYardRun(locaisDoModelo)
        : locaisDoModelo.firstOrNull;

    List<RemoteChecklistRun>? remote;
    try {
      remote = await _remoteApi.fetchRunsForWorkOrder(
        workOrderId,
        checklistId: checklistId,
      );
    } catch (_) {
      remote = null; // offline / erro de rede
    }

    if (remote != null) {
      final match = _pickPreCreatedRun(remote, checklistId, kind);
      if (match == null || match.id.isEmpty) {
        // Lista vazia = aguardando despacho (ou provisão falhou). Se já existe
        // uma run local desta OS/fase, mantém-la usável. B-SAN3-14
        // (R-R2-02(iii)): a ENTREGA local sem par fica guardada, não pronta —
        // respostas e fila intactas, e ela não segura a OS.
        if (existingLocal != null && !_isDelivery(kind)) {
          return ChecklistRunResolution.ready(existingLocal);
        }
        return ChecklistRunResolution.awaitingDispatch();
      }

      // Grava o server_run_id (run existente ou nova). SEM runCreate.
      final run = existingLocal != null
          ? existingLocal.copyWith(serverId: match.id)
          : _buildLocalRun(
              checklistId: checklistId,
              workOrderId: workOrderId,
              schemaVersion: schemaVersion,
              kind: kind,
              serverId: match.id,
            );
      await _localStore.saveRun(run);
      await _stampServerRunIdOnQueue(run.localId, match.id);
      notifyListeners();
      return ChecklistRunResolution.ready(run);
    }

    // B-SAN3-14 (R-R2-02(i)) — sem sinal, a entrega só abre se o servidor já
    // a confirmou neste aparelho (run local com server_run_id).
    if (_isUnverifiedDelivery(kind, existingLocal)) {
      return ChecklistRunResolution.deliveryUnverified();
    }

    // Offline: retoma ou cria uma run local para não bloquear o campo.
    if (existingLocal != null) {
      return ChecklistRunResolution.ready(existingLocal, offline: true);
    }
    final run = _buildLocalRun(
      checklistId: checklistId,
      workOrderId: workOrderId,
      schemaVersion: schemaVersion,
      kind: kind,
    );
    await _localStore.saveRun(run);
    notifyListeners();
    return ChecklistRunResolution.ready(run, offline: true);
  }

  /// AUTO-SYNC (junta PR-B): baixa o `server_run_id` das runs iniciadas 100%
  /// offline que ainda estão SEM serverId mas já têm ações/fotos de checklist
  /// pendentes. Religa o download ANTES do replay — sem depender de o guincheiro
  /// REABRIR a tela. Para cada run pendente sem serverId, dispara
  /// [resolveRunForWorkOrder] (que baixa a run pré-criada e carimba o
  /// server_run_id nas ações enfileiradas). Falha de rede numa run é isolada:
  /// resolveRunForWorkOrder trata offline sem lançar.
  Future<void> downloadPendingRuns() async {
    final tenantId = _session.activeTenant.tenantId;
    final userId = _session.user.userId;

    // Creation is a separate first step: dependent answers and attachment
    // metadata are not eligible for replay until the server ID is durable.
    final api = _remoteApi;
    if (api is YardCorrectionRemoteApi) {
      // B-LEG-M02-10c — caminho rico: o recibo distingue criar, repetir
      // (already_applied) e ADOTAR a sucessora da gestão
      // (adopt_existing_run_and_continue), e o conflito terminal fica na fila
      // com a orientação do contrato para a resolução manual.
      for (final action in await _syncQueue.pendingForTenant(tenantId)) {
        if (action.type != 'checklist.yard_run_create' ||
            action.status == SyncStatus.conflict ||
            action.userId != _session.user.userId) {
          continue;
        }
        // T-09b: com o portão de localização fechado o pedido de correção NÃO
        // viaja — ação e trabalho seguem guardados no aparelho.
        if (action.payload['correction'] == true && _locationBlocksSending) {
          continue;
        }
        final localRunId = action.payload['local_run_id'];
        final processId = action.payload['process_id'];
        if (localRunId is! String || processId is! String) continue;
        final run = await _localStore.loadRun(localRunId);
        if (run == null ||
            run.tenantId != tenantId ||
            run.executedByUserId != action.userId ||
            !_isYardRunKind(run.kind) ||
            run.workOrderId != processId) {
          continue;
        }
        try {
          final yardApi = api as YardCorrectionRemoteApi;
          final outcome = run.kind == MobileChecklistRunKind.yardExit
              ? await yardApi.createOrAdoptYardExitRun(
                  processId: processId,
                  clientActionId: action.clientActionId,
                )
              : await yardApi.createOrAdoptYardRun(
                  processId: processId,
                  clientActionId: action.clientActionId,
                );
          await _localStore.saveRun(
            run.copyWith(serverId: outcome.serverRunId),
          );
          await _stampServerRunIdOnQueue(localRunId, outcome.serverRunId);
          await _syncQueue.update(
            action.copyWith(
              status: SyncStatus.synced,
              processedAt: DateTime.now().toUtc(),
              payload: {
                ...action.payload,
                'server_run_id': outcome.serverRunId,
                if (outcome.reopenReason != null)
                  'reopen_reason': outcome.reopenReason!,
                if (outcome.reopenedFromRunId != null)
                  'reopened_from_run_id': outcome.reopenedFromRunId!,
              },
            ),
          );
        } on YardRunConflict catch (conflito) {
          // Conflito fica na fila (resolução manual); nada é apagado.
          await _syncQueue.update(
            action.copyWith(
              status: SyncStatus.conflict,
              payload: {
                ...action.payload,
                'conflict_type': conflito.conflictType,
                'conflict_next_action': conflito.nextAction,
                if (conflito.serverRunId != null)
                  'conflict_server_id': conflito.serverRunId!,
              },
            ),
          );
        } on ApiConflictError {
          await _syncQueue.update(action.copyWith(status: SyncStatus.conflict));
        } on ApiError {
          // Timeout and rejection leave the action and every local blob intact.
        }
      }
    } else if (api is YardChecklistRemoteApi) {
      for (final action in await _syncQueue.pendingForTenant(tenantId)) {
        if (action.type != 'checklist.yard_run_create' ||
            action.status == SyncStatus.conflict ||
            action.userId != _session.user.userId) {
          continue;
        }
        final localRunId = action.payload['local_run_id'];
        final processId = action.payload['process_id'];
        if (localRunId is! String || processId is! String) continue;
        final run = await _localStore.loadRun(localRunId);
        if (run == null ||
            run.tenantId != tenantId ||
            run.executedByUserId != action.userId ||
            !_isYardRunKind(run.kind) ||
            run.workOrderId != processId) {
          continue;
        }
        try {
          final yardApi = api as YardChecklistRemoteApi;
          final serverId = run.kind == MobileChecklistRunKind.yardExit
              ? await yardApi.createYardExitRun(
                  processId: processId,
                  clientActionId: action.clientActionId,
                )
              : await yardApi.createYardRun(
                  processId: processId,
                  clientActionId: action.clientActionId,
                );
          await _localStore.saveRun(run.copyWith(serverId: serverId));
          await _stampServerRunIdOnQueue(localRunId, serverId);
          await _syncQueue.update(
            action.copyWith(
              status: SyncStatus.synced,
              processedAt: DateTime.now().toUtc(),
            ),
          );
        } on ApiConflictError {
          await _syncQueue.update(action.copyWith(status: SyncStatus.conflict));
        } on ApiError {
          // Timeout and rejection leave the action and every local blob intact.
        }
      }
    }

    // Runs locais referenciadas por ações de checklist pendentes...
    final localRunIds = <String>{};
    for (final action in await _syncQueue.pendingForTenant(tenantId)) {
      if (action.userId != userId ||
          !_checklistActionTypes.contains(action.type)) {
        continue;
      }
      final localRunId = action.payload['local_run_id'];
      if (localRunId is String && localRunId.isNotEmpty) {
        localRunIds.add(localRunId);
      }
    }
    // ...e por fotos ainda pendentes de upload (binário no blob store local).
    for (final att in await _localStore.loadAttachmentsPendingUpload()) {
      if (att.runId.isNotEmpty) localRunIds.add(att.runId);
    }

    for (final localRunId in localRunIds) {
      final run = await _localStore.loadRun(localRunId);
      if (run == null ||
          run.tenantId != tenantId ||
          run.executedByUserId != userId) {
        continue;
      }
      if (_isYardRunKind(run.kind)) continue;
      final serverId = run.serverId?.trim();
      if (serverId != null && serverId.isNotEmpty) continue; // já baixada

      await resolveRunForWorkOrder(
        checklistId: run.checklistId,
        workOrderId: run.workOrderId,
        schemaVersion: run.schemaVersion,
        kind: run.kind,
      );
    }
  }

  // Desambigua a run pré-criada quando a OS trocou de checklist entre despachos
  // (>1 run). Prefere a run do checklist vigente; entre elas, a não-terminal.
  //
  // B-SAN3-14 (R-A2) — casa SÓ por (modelo, fase). Sem par, não há serverId:
  // nunca há fallback para a lista inteira nem "primeira não terminal" entre
  // fases (sem isso, a entrega herdava o serverId da coleta).
  RemoteChecklistRun? _pickPreCreatedRun(
    List<RemoteChecklistRun> runs,
    String checklistId,
    MobileChecklistRunKind kind,
  ) {
    if (runs.isEmpty) return null;
    final sameModel = runs.where((r) => r.checklistId == checklistId);
    final matching = sameModel.where((r) => r.kind == kind).toList();
    if (matching.isEmpty) return null;
    return matching.firstWhere(
      (r) => r.status == null || !_isTerminalRunStatus(r.status!),
      orElse: () => matching.first,
    );
  }

  bool _isDelivery(MobileChecklistRunKind kind) =>
      kind == MobileChecklistRunKind.delivery;

  bool _hasServerRunId(MobileChecklistRun? run) =>
      (run?.serverId?.trim() ?? '').isNotEmpty;

  bool _isUnverifiedDelivery(
    MobileChecklistRunKind kind,
    MobileChecklistRun? existingLocal,
  ) => _isDelivery(kind) && !_hasServerRunId(existingLocal);

  /// B-SAN3-14 (R-A5, R-R2-04) — PRÉ-CARGA: baixa TODAS as execuções da OS
  /// (lista com `roleAware=1`, sem `checklistId`) e deixa a coleta e a
  /// entrega no aparelho antes da estrada, com o modelo em cache. Para cada
  /// execução remota: fase desconhecida ou status fora de `in_progress` pula;
  /// a run local da mesma (OS, modelo, fase) que já tem serverId não é
  /// tocada; a que não tem recebe o serverId (respostas, fase e fila
  /// preservadas); sem run local, nasce uma com o serverId. Nunca duplica,
  /// nunca apaga, e o `role` do servidor nunca muda a fase de uma run local.
  Future<void> prefetchRunsForWorkOrder(
    String workOrderId, {
    String? serverWorkOrderId,
  }) async {
    final remote = await _remoteApi.fetchRunsForWorkOrder(
      serverWorkOrderId ?? workOrderId,
    );
    final locals = await getRunsForWorkOrder(workOrderId);
    var changed = false;
    for (final remoteRun in remote) {
      if (remoteRun.id.trim().isEmpty) continue;
      if (remoteRun.kind == MobileChecklistRunKind.unknown) continue;
      if (!_isPrefetchable(remoteRun.status)) continue;
      final existing = _localForPhase(locals, remoteRun);
      if (_hasServerRunId(existing)) continue;
      if (existing != null) {
        await _adoptServerRunId(existing, remoteRun.id);
        changed = true;
        continue;
      }
      await getSchema(remoteRun.checklistId);
      final schema = await _localStore.loadSchema(remoteRun.checklistId);
      final prefetched = _buildLocalRun(
        checklistId: remoteRun.checklistId,
        workOrderId: workOrderId,
        schemaVersion: schema?.version ?? '',
        kind: remoteRun.kind,
        serverId: remoteRun.id,
      );
      await _localStore.saveRun(prefetched);
      changed = true;
    }
    if (changed) notifyListeners();
  }

  /// B-SAN3-14 (R-A5) — a pré-carga no passe de sync: um GET por OS de
  /// guincho aberta (fora de concluída, aprovada, recusada e cancelada), com
  /// vistoria e sem a entrega já casada. A falha de uma OS não para as outras.
  Future<void> prefetchRunsForOpenTowWorkOrders() async {
    final store = _workOrderStore;
    if (store == null) return;
    final tenantId = _session.activeTenant.tenantId;
    for (final wo in await store.loadWorkOrders()) {
      if (wo.tenantId != tenantId || !_isOpenTowWorkOrder(wo)) continue;
      final locals = await getRunsForWorkOrder(wo.localId);
      final hasMatchedDelivery = locals.any(
        (r) => _isDelivery(r.kind) && _hasServerRunId(r),
      );
      if (hasMatchedDelivery) continue;
      try {
        await prefetchRunsForWorkOrder(
          wo.localId,
          serverWorkOrderId: wo.serverId,
        );
      } catch (_) {
        // Sem sinal ou recusa numa OS: as outras seguem; a tela avisa.
      }
    }
  }

  bool _isOpenTowWorkOrder(WorkOrder wo) =>
      wo.serviceType == WorkOrderServiceType.tow &&
      wo.checklistId != null &&
      !_closedWorkOrderStatuses.contains(wo.status);

  static const Set<WorkOrderStatus> _closedWorkOrderStatuses = {
    WorkOrderStatus.completed,
    WorkOrderStatus.approved,
    WorkOrderStatus.rejected,
    WorkOrderStatus.cancelled,
  };

  bool _isPrefetchable(String? status) =>
      status == null || status == 'in_progress';

  MobileChecklistRun? _localForPhase(
    List<MobileChecklistRun> locals,
    RemoteChecklistRun remote,
  ) {
    final sameModel = locals.where((r) => r.checklistId == remote.checklistId);
    return sameModel.where((r) => r.kind == remote.kind).firstOrNull;
  }

  // Grava o serverId sobre a run CARREGADA DO STORE (respostas e fase como
  // estão) e carimba as ações já enfileiradas dela.
  Future<void> _adoptServerRunId(
    MobileChecklistRun run,
    String serverRunId,
  ) async {
    final stored = await _localStore.loadRun(run.localId) ?? run;
    await _localStore.saveRun(stored.copyWith(serverId: serverRunId));
    await _stampServerRunIdOnQueue(run.localId, serverRunId);
  }

  bool _isTerminalRunStatus(String status) =>
      status == 'completed' || status == 'completed_with_divergence';

  MobileChecklistRun _buildLocalRun({
    required String checklistId,
    required String workOrderId,
    required String schemaVersion,
    required MobileChecklistRunKind kind,
    String? serverId,
  }) {
    // Prefixo c_/e_ para rastrear a fase (coleta/entrega) no id local.
    // B-LEG-M02-04b — x_ marca a saída do pátio (kind yardExit).
    final prefix = switch (kind) {
      MobileChecklistRunKind.delivery => 'e',
      MobileChecklistRunKind.yardExit => 'x',
      _ => 'c',
    };
    return MobileChecklistRun(
      localId: 'clrun-${prefix}_${_uuid.v4()}',
      serverId: serverId,
      tenantId: _session.activeTenant.tenantId,
      checklistId: checklistId,
      workOrderId: workOrderId,
      schemaVersion: schemaVersion,
      status: MobileChecklistRunStatus.inProgress,
      kind: kind,
      executedByUserId: _session.user.userId,
      startedAt: DateTime.now().toUtc(),
      syncStatus: SyncStatus.pending,
      answers: const {},
    );
  }

  // Carimba o server_run_id nas ações de checklist já enfileiradas desta run
  // (offline → elegíveis para replay). Espelha _mapDependentActions da OS.
  Future<void> _stampServerRunIdOnQueue(
    String localRunId,
    String serverRunId,
  ) async {
    if (serverRunId.trim().isEmpty) return;
    final tenantId = _session.activeTenant.tenantId;
    final actions = await _syncQueue.actionsForTenant(tenantId);
    for (final action in actions) {
      if (!_checklistActionTypes.contains(action.type)) continue;
      if (action.payload['local_run_id'] != localRunId) continue;
      final current = action.payload['server_run_id'];
      if (current is String && current.trim().isNotEmpty) continue;
      await _syncQueue.update(
        action.copyWith(
          payload: {...action.payload, 'server_run_id': serverRunId},
        ),
      );
    }
  }

  // O guincheiro NÃO cria a run no servidor. Cria/retoma apenas o scaffold LOCAL
  // (offline-first) para segurar as respostas até o server_run_id chegar — SEM
  // enfileirar `runCreate` (D-CHK-DISPATCH-CREATE). O fluxo de coleta/entrega usa
  // resolveRunForWorkOrder (que também baixa a run do despacho); este atalho é
  // hoje exercitado sobretudo pelos testes e serve de fallback offline puro.
  Future<MobileChecklistRun> getOrStartRun({
    required String checklistId,
    required String workOrderId,
    required String schemaVersion,
    MobileChecklistRunKind kind = MobileChecklistRunKind.collection,
  }) async {
    final existing = await getRunsForWorkOrder(workOrderId);
    final inProgress = existing
        .where(
          (r) =>
              r.checklistId == checklistId &&
              r.kind == kind &&
              r.status == MobileChecklistRunStatus.inProgress,
        )
        .firstOrNull;
    if (inProgress != null) return inProgress;

    final run = _buildLocalRun(
      checklistId: checklistId,
      workOrderId: workOrderId,
      schemaVersion: schemaVersion,
      kind: kind,
    );
    await _localStore.saveRun(run);
    notifyListeners();
    return run;
  }

  Future<String?> _serverRunIdFor(String localRunId) async {
    final run = await _localStore.loadRun(localRunId);
    final serverId = run?.serverId?.trim();
    return (serverId != null && serverId.isNotEmpty) ? serverId : null;
  }

  /// Diagnóstico da fase (coleta/entrega) na OS. Distingue "não existe" de
  /// "mais de uma run da MESMA fase" (ambiguidade real) e expõe se a OS tem
  /// run de fase não identificada — a comparação coleta × entrega produz o
  /// resumo de divergências que vira prova jurídica do estado do veículo,
  /// então aqui nunca se devolve palpite (P-CHK-FLUTTER-KIND-COLAPSA).
  Future<ChecklistRunKindLookup> lookupRunByKind({
    required String workOrderId,
    required MobileChecklistRunKind kind,
  }) async {
    final runs = await getRunsForWorkOrder(workOrderId);
    final hasUnknownKindRun = runs.any(
      (r) => r.kind == MobileChecklistRunKind.unknown,
    );
    // `unknown` não é uma fase — é a ausência de identificação. Não casa com
    // coleta, com entrega, nem consigo mesmo: duas runs "unknown" podem ser
    // fases DIFERENTES que esta versão do app não sabe distinguir.
    if (kind == MobileChecklistRunKind.unknown) {
      return ChecklistRunKindLookup(
        run: null,
        isAmbiguous: false,
        hasUnknownKindRun: hasUnknownKindRun,
      );
    }
    final matches = runs.where((r) => r.kind == kind).toList();
    // Mais de uma run da mesma fase conhecida (ex.: vínculo manual do
    // operador somado ao checklist legado da OS) é ambiguidade real:
    // escolher em silêncio poderia confrontar a entrega contra a run errada
    // e fabricar divergência. Devolve "ambíguo" e a UI recusa comparar.
    if (matches.length > 1) {
      return ChecklistRunKindLookup(
        run: null,
        isAmbiguous: true,
        hasUnknownKindRun: hasUnknownKindRun,
      );
    }
    return ChecklistRunKindLookup(
      run: matches.firstOrNull,
      isAmbiguous: false,
      hasUnknownKindRun: hasUnknownKindRun,
    );
  }

  /// Retorna o run de uma fase específica (coleta/entrega) da OS, se houver
  /// EXATAMENTE um. Devolve null quando a fase não existe, quando é ambígua
  /// (>1 run da mesma fase) ou quando `kind` é [MobileChecklistRunKind.unknown]
  /// — nunca um palpite por ordem de inserção.
  Future<MobileChecklistRun?> getRunByKind({
    required String workOrderId,
    required MobileChecklistRunKind kind,
  }) async => (await lookupRunByKind(workOrderId: workOrderId, kind: kind)).run;

  /// Registra divergências entre coleta e entrega e enfileira para sync.
  /// A divergência é um FLAG de estado da run no backend (component_id +
  /// observação); o app resume as diferenças numa observação legível.
  Future<void> recordDivergences({
    required String runId,
    required List<ChecklistDivergence> divergences,
  }) async {
    if (divergences.isEmpty) return;
    final serverRunId = await _serverRunIdFor(runId);
    final action = _actionFactory.create(
      tenantId: _session.activeTenant.tenantId,
      type: ChecklistSyncActionTypes.divergenceCreate,
      payload: {
        'local_run_id': runId,
        if (serverRunId != null && serverRunId.isNotEmpty)
          'server_run_id': serverRunId,
        'divergence_count': divergences.length,
        'field_ids': divergences.map((d) => d.fieldId).toList(),
        // Componente âncora + observação que o backend exige (handler
        // divergence_create). Usa o primeiro campo divergente como âncora.
        'component_id': divergences.first.fieldId,
        'observation': _buildDivergenceObservation(divergences),
      },
    );
    await _syncQueue.enqueue(action);
    notifyListeners();
  }

  String _buildDivergenceObservation(List<ChecklistDivergence> divergences) {
    final parts = divergences.map(
      (d) =>
          '${d.label}: coleta "${d.collectionValue}" -> '
          'entrega "${d.deliveryValue}"',
    );
    return 'Divergências (${divergences.length}): ${parts.join('; ')}';
  }

  Future<void> saveAnswer({
    required String runId,
    required MobileChecklistAnswer answer,
  }) async {
    final run = await _localStore.loadRun(runId);
    if (run == null) return;

    final updated = run.copyWith(
      answers: Map<String, MobileChecklistAnswer>.from(run.answers)
        ..[answer.fieldId] = answer,
    );
    await _localStore.saveRun(updated);

    final serverRunId = run.serverId?.trim();
    await _syncQueue.enqueue(_answerAction(runId, serverRunId, answer));
    notifyListeners();
  }

  SyncAction _answerAction(
    String runId,
    String? serverRunId,
    MobileChecklistAnswer answer, {
    String? userId,
  }) {
    return _actionFactory.create(
      tenantId: _session.activeTenant.tenantId,
      userId: userId,
      type: ChecklistSyncActionTypes.answerUpsert,
      payload: {
        'local_run_id': runId,
        if (serverRunId != null && serverRunId.isNotEmpty)
          'server_run_id': serverRunId,
        'field_id': answer.fieldId,
        'answered_at': answer.answeredAt.toIso8601String(),
        if (answer.boolValue != null) 'bool_value': answer.boolValue,
        if (answer.choiceValue != null && answer.choiceValue!.isNotEmpty)
          'choice_value': answer.choiceValue,
        if (answer.multiChoiceValues != null &&
            answer.multiChoiceValues!.isNotEmpty)
          'multi_choice_values': answer.multiChoiceValues,
        if (answer.textValue != null && answer.textValue!.isNotEmpty)
          'text_value': answer.textValue,
        if (answer.numberValue != null) 'number_value': answer.numberValue,
        if (answer.observationText != null &&
            answer.observationText!.isNotEmpty)
          'observation_text': answer.observationText,
      },
    );
  }

  Future<void> completeRun({
    required String runId,
    required MobileChecklistSchema schema,
  }) async {
    final run = await _localStore.loadRun(runId);
    if (run == null) throw ArgumentError('Run não encontrado: $runId');

    final pending = schema.requiredFields
        .where((f) => !(run.answers[f.id]?.hasValue ?? false))
        .toList();
    if (pending.isNotEmpty) {
      throw StateError(
        'Campos obrigatórios pendentes: ${pending.map((f) => f.label).join(', ')}',
      );
    }

    final now = DateTime.now().toUtc();
    final completed = run.copyWith(
      status: MobileChecklistRunStatus.completed,
      completedAt: now,
      syncStatus: SyncStatus.pending,
    );

    // has_divergence REAL (junta PR-B): o app conhece as divergências desta run
    // (recordDivergences enfileirou um divergence_create). Reportar `false` fixo
    // fazia o `complete` REBAIXAR pending_acknowledgement→completed e a ciência
    // subsequente 409-perder. Aqui o complete carrega o estado verdadeiro.
    final hasDivergence = await _runHasDivergence(runId);

    final serverRunId = run.serverId?.trim();
    final action = _actionFactory.create(
      tenantId: _session.activeTenant.tenantId,
      type: ChecklistSyncActionTypes.runComplete,
      payload: {
        'local_run_id': runId,
        if (serverRunId != null && serverRunId.isNotEmpty)
          'server_run_id': serverRunId,
        'completed_at': now.toIso8601String(),
        'answer_count': run.answers.length,
        'has_divergence': hasDivergence,
      },
    );
    final queue = _syncQueue;
    final database = _completionDatabase;
    if (database != null &&
        queue is TransactionalSyncQueue &&
        queue.canCommitWith(database)) {
      await queue.enqueueAllWithin([
        action,
      ], () => _localStore.saveRun(completed));
    } else {
      await _localStore.saveRun(completed);
      await queue.enqueue(action);
    }
    notifyListeners();
  }

  // Uma run tem divergência quando existe (na fila) uma ação divergence_create
  // referenciando-a (por local_run_id ou pelo server_run_id já baixado).
  Future<bool> _runHasDivergence(String localRunId) async {
    final tenantId = _session.activeTenant.tenantId;
    final serverRunId = await _serverRunIdFor(localRunId);
    final actions = await _syncQueue.actionsForTenant(tenantId);
    return actions.any((a) {
      if (a.type != ChecklistSyncActionTypes.divergenceCreate) return false;
      if (a.payload['local_run_id'] == localRunId) return true;
      if (serverRunId != null && a.payload['server_run_id'] == serverRunId) {
        return true;
      }
      return false;
    });
  }

  Future<MobileChecklistMarker> addMarker({
    required String runId,
    required String type,
    String? fieldId,
    String? label,
    String? description,
    String? positionLabel,
  }) async {
    final normalizedLabel = label?.trim();
    final normalizedDescription = description?.trim();
    final normalizedPositionLabel = positionLabel?.trim();
    final normalizedFieldId = fieldId?.trim();
    // FAIL-SAFE (junta PR-B): o backend EXIGE component_id no marker_create
    // (parseRequiredString → 400 required_field). Sem ele o marcador seria
    // enfileirado e rejeitado, sumindo em silêncio após o maxRetry = data-loss.
    // Bloqueia ANTES de gravar/enfileirar para o campo tratar (a tela mostra um
    // aviso e não abre o diálogo sem componente âncora).
    if (normalizedFieldId == null || normalizedFieldId.isEmpty) {
      throw ArgumentError.value(
        fieldId,
        'fieldId',
        'component_id (campo do mapa de danos) e obrigatório para registrar '
            'um marcador — o backend rejeita marcador sem componente âncora.',
      );
    }
    final marker = MobileChecklistMarker(
      localId: 'clmark-local-${_uuid.v4()}',
      runId: runId,
      type: type,
      label: normalizedLabel != null && normalizedLabel.isNotEmpty
          ? normalizedLabel
          : null,
      description:
          normalizedDescription != null && normalizedDescription.isNotEmpty
          ? normalizedDescription
          : null,
      positionLabel:
          normalizedPositionLabel != null && normalizedPositionLabel.isNotEmpty
          ? normalizedPositionLabel
          : null,
      syncStatus: SyncStatus.pending,
    );
    await _localStore.saveMarker(marker);

    final serverRunId = await _serverRunIdFor(runId);
    final action = _actionFactory.create(
      tenantId: _session.activeTenant.tenantId,
      type: ChecklistSyncActionTypes.markerCreate,
      payload: {
        'local_marker_id': marker.localId,
        'local_run_id': runId,
        if (serverRunId != null && serverRunId.isNotEmpty)
          'server_run_id': serverRunId,
        // Componente âncora que o backend exige (handler marker_create).
        // Garantido não-vazio pelo fail-safe acima.
        'field_id': normalizedFieldId,
        'type': type,
        if (normalizedLabel != null && normalizedLabel.isNotEmpty)
          'label': normalizedLabel,
        if (normalizedDescription != null && normalizedDescription.isNotEmpty)
          'description': normalizedDescription,
        if (normalizedPositionLabel != null &&
            normalizedPositionLabel.isNotEmpty)
          'position_label': normalizedPositionLabel,
      },
    );
    await _syncQueue.enqueue(action);
    notifyListeners();
    return marker;
  }

  Future<List<MobileChecklistMarker>> getMarkers(String runId) =>
      _localStore.loadMarkers(runId);

  Future<MobileChecklistAcknowledgement> acknowledge({
    required String runId,
    required String acknowledgedByName,
    required String acknowledgedByRole,
    Uint8List? signatureBytes,
  }) async {
    MobileChecklistAttachmentMetadata? signature;
    if (signatureBytes != null) {
      final run = await _localStore.loadRun(runId);
      final schema = run == null
          ? null
          : await _localStore.loadSchema(run.checklistId);
      if (run == null ||
          run.tenantId != _session.activeTenant.tenantId ||
          schema == null ||
          schema.fields.isEmpty ||
          _blobStore == null ||
          signatureBytes.isEmpty ||
          acknowledgedByName.trim().isEmpty ||
          acknowledgedByRole.trim().isEmpty) {
        throw StateError('Informe nome, papel e assinatura da ciência.');
      }
      signature = await _prepareAttachment(
        runId: runId,
        fieldId: schema.fields.first.id,
        fileName: 'ciencia.png',
        mimeType: 'image/png',
        captureSource: 'acknowledgement_signature',
        bytes: signatureBytes,
      );
    }
    final ack = MobileChecklistAcknowledgement(
      localId: 'clack-local-${_uuid.v4()}',
      runId: runId,
      acknowledgedByName: acknowledgedByName,
      acknowledgedByRole: acknowledgedByRole,
      acknowledgedAt: DateTime.now().toUtc(),
      confirmed: true,
      syncStatus: SyncStatus.pending,
    );

    final serverRunId = await _serverRunIdFor(runId);
    final action = _actionFactory.create(
      tenantId: _session.activeTenant.tenantId,
      userId: _session.user.userId,
      type: ChecklistSyncActionTypes.acknowledgementCreate,
      payload: {
        'local_ack_id': ack.localId,
        if (signature != null) ...{
          'local_signature_attachment_id': signature.localId,
          'signature_field_id': signature.fieldId,
        },
        'local_run_id': runId,
        if (serverRunId != null && serverRunId.isNotEmpty)
          'server_run_id': serverRunId,
        'acknowledged_by_role': acknowledgedByRole,
        'acknowledged_at': ack.acknowledgedAt.toIso8601String(),
        'confirmed': true,
        // Mensagem que o backend exige (handler acknowledgement_create).
        'message': _buildAcknowledgementMessage(
          acknowledgedByName,
          acknowledgedByRole,
        ),
      },
    );
    Future<void> save() async {
      if (signature != null) await _localStore.saveAttachment(signature);
      await _localStore.saveAcknowledgement(ack);
    }

    final queue = _syncQueue;
    final db = _completionDatabase;
    if (db != null &&
        queue is TransactionalSyncQueue &&
        queue.canCommitWith(db)) {
      await queue.enqueueAllWithin([action], save);
    } else {
      await save();
      await queue.enqueue(action);
    }
    notifyListeners();
    return ack;
  }

  String _buildAcknowledgementMessage(String name, String role) {
    final trimmedName = name.trim();
    final who = trimmedName.isEmpty ? 'responsável' : trimmedName;
    final trimmedRole = role.trim();
    return trimmedRole.isEmpty
        ? 'Ciência registrada por $who.'
        : 'Ciência registrada por $who ($trimmedRole).';
  }

  /// B-LEG-M02-04b — ciência da SAÍDA do retirante da liberação ativa.
  /// Carrega a identidade de quem retira (`recipientPartyId`/`recipientVersion`
  /// que a tela mostrou) e, na recusa, o motivo + duas testemunhas distintas
  /// (Q4=A). A recusa sem motivo é recusada AQUI, antes de enfileirar (o
  /// servidor devolveria 422 `yard_exit_refusal_incomplete`, e a fila não pode
  /// guardar um pedido que nasce inválido).
  Future<MobileChecklistAcknowledgement> acknowledgeYardExit({
    required String runId,
    required String acknowledgedByName,
    required String acknowledgedByRole,
    required String? recipientPartyId,
    required int? recipientVersion,
    String? observation,
    bool refused = false,
    String? refusalReason,
    List<String> witnesses = const [],
  }) async {
    _assertYardExitAcknowledgementValid(
      refused: refused,
      refusalReason: refusalReason,
      witnesses: witnesses,
    );

    final ack = MobileChecklistAcknowledgement(
      localId: 'clack-local-${_uuid.v4()}',
      runId: runId,
      acknowledgedByName: acknowledgedByName,
      acknowledgedByRole: acknowledgedByRole,
      acknowledgedAt: DateTime.now().toUtc(),
      confirmed: !refused,
      syncStatus: SyncStatus.pending,
    );
    await _localStore.saveAcknowledgement(ack);

    final serverRunId = await _serverRunIdFor(runId);
    final trimmedPartyId = recipientPartyId?.trim();
    final action = _actionFactory.create(
      tenantId: _session.activeTenant.tenantId,
      type: ChecklistSyncActionTypes.acknowledgementCreate,
      payload: {
        'local_ack_id': ack.localId,
        'local_run_id': runId,
        if (serverRunId != null && serverRunId.isNotEmpty)
          'server_run_id': serverRunId,
        'message': _buildAcknowledgementMessage(
          acknowledgedByName,
          acknowledgedByRole,
        ),
        if (observation != null && observation.trim().isNotEmpty)
          'observation': observation.trim(),
        if (trimmedPartyId != null && trimmedPartyId.isNotEmpty)
          'recipient_party_id': trimmedPartyId,
        'recipient_version': ?recipientVersion,
        'refused': refused,
        if (refused) 'refusal_reason': (refusalReason ?? '').trim(),
        if (refused && witnesses.isNotEmpty) 'witnesses': witnesses,
      },
    );
    await _syncQueue.enqueue(action);
    notifyListeners();
    return ack;
  }

  /// B-LEG-M02-04b — a recusa falha fechada sem motivo (não-vazio) e sem duas
  /// testemunhas distintas (Q4=A, `decisoes-dono.md:480`).
  void _assertYardExitAcknowledgementValid({
    required bool refused,
    required String? refusalReason,
    required List<String> witnesses,
  }) {
    if (!refused) return;
    final motivo = (refusalReason ?? '').trim();
    if (motivo.isEmpty) {
      throw ArgumentError.value(
        refusalReason,
        'refusalReason',
        'A recusa de assinar exige um motivo.',
      );
    }
    final distinct = witnesses
        .map((w) => w.trim())
        .where((w) => w.isNotEmpty)
        .toSet();
    if (distinct.length < 2) {
      throw ArgumentError(
        'A recusa de assinar exige duas testemunhas distintas.',
      );
    }
  }

  Future<MobileChecklistAcknowledgement?> getAcknowledgement(String runId) =>
      _localStore.loadAcknowledgement(runId);

  /// Registra a foto do checklist. O METADADO vai pelo sync (ordenação/vínculo);
  /// o BINÁRIO (`bytes`) é gravado no blob store local e sobe depois pelo
  /// multipart POST /mobile/checklist-runs/:runId/attachments (offline-first).
  Future<MobileChecklistAttachmentMetadata> addAttachment({
    required String runId,
    required String fieldId,
    required String fileName,
    required String mimeType,
    int sizeBytes = 0,
    String? checksum,
    String? captureSource,
    Uint8List? bytes,
  }) async {
    final attachment = await _prepareAttachment(
      runId: runId,
      fieldId: fieldId,
      fileName: fileName,
      mimeType: mimeType,
      sizeBytes: sizeBytes,
      checksum: checksum,
      captureSource: captureSource,
      bytes: bytes,
    );
    await _localStore.saveAttachment(attachment);
    final serverRunId = await _serverRunIdFor(runId);
    await _syncQueue.enqueue(_attachmentAction(attachment, serverRunId));
    notifyListeners();
    return attachment;
  }

  Future<MobileChecklistAttachmentMetadata> _prepareAttachment({
    required String runId,
    required String fieldId,
    required String fileName,
    required String mimeType,
    int sizeBytes = 0,
    String? checksum,
    String? captureSource,
    Uint8List? bytes,
  }) async {
    final normalizedChecksum = checksum?.trim();
    final normalizedCaptureSource = captureSource?.trim();

    // Grava o binário localmente (se veio e há blob store) para subir por
    // multipart quando houver conexão. O blob opaco só é apagado após stored.
    String? localBlobRef;
    var effectiveSize = sizeBytes;
    if (bytes != null && bytes.isNotEmpty && _blobStore != null) {
      localBlobRef = await _blobStore.save(bytes, contentType: mimeType);
      effectiveSize = bytes.length;
    }

    return MobileChecklistAttachmentMetadata(
      localId: 'clatt-local-${_uuid.v4()}',
      runId: runId,
      fieldId: fieldId,
      fileName: fileName,
      mimeType: mimeType,
      sizeBytes: effectiveSize,
      checksum: normalizedChecksum != null && normalizedChecksum.isNotEmpty
          ? normalizedChecksum
          : null,
      captureSource:
          normalizedCaptureSource != null && normalizedCaptureSource.isNotEmpty
          ? normalizedCaptureSource
          : null,
      syncStatus: SyncStatus.pending,
      localBlobRef: localBlobRef,
      uploadStatus: SyncStatus.pending,
    );
  }

  SyncAction _attachmentAction(
    MobileChecklistAttachmentMetadata attachment,
    String? serverRunId, {
    String? userId,
  }) => _actionFactory.create(
    tenantId: _session.activeTenant.tenantId,
    userId: userId,
    type: ChecklistSyncActionTypes.attachmentAttach,
    payload: {
      'local_att_id': attachment.localId,
      'local_run_id': attachment.runId,
      if (serverRunId != null && serverRunId.isNotEmpty)
        'server_run_id': serverRunId,
      'field_id': attachment.fieldId,
      'file_name': attachment.fileName,
      'mime_type': attachment.mimeType,
      'size_bytes': attachment.sizeBytes,
      'checksum': ?attachment.checksum,
      'capture_source': ?attachment.captureSource,
    },
  );

  LocalFormDraft? signatureDraft(String runId, String fieldId) {
    final database = _completionDatabase;
    if (database is! AppDatabase) return null;
    return LocalFormDraft(
      database,
      _session,
      form: 'checklist_signature',
      recordId: runId,
      fieldId: fieldId,
    );
  }

  Future<MobileChecklistAnswer> confirmSignature({
    required String runId,
    required String fieldId,
    required String role,
    required String name,
    required Uint8List bytes,
  }) async {
    final run = await _localStore.loadRun(runId);
    final userId = _session.user.userId;
    if (run == null ||
        run.tenantId != _session.activeTenant.tenantId ||
        run.executedByUserId != userId) {
      throw StateError('Vistoria indisponível.');
    }
    final database = _completionDatabase;
    final queue = _syncQueue;
    final draft = signatureDraft(runId, fieldId);
    if (draft != null &&
        (queue is! TransactionalSyncQueue || !queue.canCommitWith(database!))) {
      throw StateError('O banco da vistoria e o da fila precisam ser o mesmo.');
    }

    if (bytes.isEmpty || _blobStore == null) {
      throw StateError('Não foi possível guardar a imagem da assinatura.');
    }
    final attachment = await _prepareAttachment(
      runId: runId,
      fieldId: fieldId,
      fileName: 'assinatura.png',
      mimeType: 'image/png',
      sizeBytes: bytes.length,
      captureSource: 'signature_pad',
      bytes: bytes,
    );
    final answer = MobileChecklistAnswer(
      fieldId: fieldId,
      textValue: MobileChecklistSignatureAnswer(
        status: 'signed',
        role: role,
        name: name,
        attachmentId: attachment.localId,
      ).encode(),
      answeredAt: DateTime.now(),
    );
    final serverRunId = run.serverId?.trim();
    final attachmentAction = _attachmentAction(
      attachment,
      serverRunId,
      userId: userId,
    );
    if (draft == null) {
      await _localStore.saveAttachment(attachment);
      await queue.enqueue(attachmentAction);
      await saveAnswer(runId: runId, answer: answer);
      return answer;
    }

    try {
      await (queue as TransactionalSyncQueue).enqueueAllWithin(
        [
          attachmentAction,
          _answerAction(runId, serverRunId, answer, userId: userId),
        ],
        () async {
          final current = await _localStore.loadRun(runId);
          if (current == null ||
              current.tenantId != run.tenantId ||
              current.executedByUserId != userId) {
            throw StateError('Vistoria indisponível.');
          }
          await _localStore.saveAttachment(attachment);
          await _localStore.saveRun(
            current.copyWith(answers: {...current.answers, fieldId: answer}),
          );
          await draft.clear();
        },
      );
    } catch (_) {
      final reference = attachment.localBlobRef;
      if (reference != null) {
        try {
          await _blobStore.delete(reference);
        } catch (_) {
          // O erro do banco é o que precisa chegar a quem está assinando.
        }
      }
      rethrow;
    }
    notifyListeners();
    return answer;
  }
}

// ---------------------------------------------------------------------------
// Providers
// ---------------------------------------------------------------------------

final checklistLocalStoreProvider = Provider<ChecklistLocalStore>((ref) {
  final db = ref.watch(appDatabaseProvider);
  return DriftChecklistLocalStore(db);
});

final checklistRemoteApiProvider = Provider<ChecklistRemoteApi>((ref) {
  final config = ref.watch(authenticatedApiConfigProvider);
  if (config.accessToken == null) {
    return const PendingBackendChecklistRemoteApi();
  }
  return DioChecklistRemoteApi(sessionHttpClient(ref, config));
});

final checklistRepositoryProvider = Provider<ChecklistRepository>((ref) {
  final session = ref
      .watch(bootstrapSessionProvider)
      .maybeWhen(data: (v) => v, orElse: () => devBootstrapSession);
  final localStore = ref.watch(checklistLocalStoreProvider);

  ChecklistRepository build({
    WorkOrderLocalStore? workOrderStore,
    YardEntryPhotoStore? entryPhotoStore,
  }) => ChecklistRepository(
    session: session,
    syncQueue: ref.watch(syncQueueRepositoryProvider),
    actionFactory: ref.watch(syncActionFactoryProvider),
    localStore: localStore,
    completionDatabase: localStore is DriftChecklistLocalStore
        ? ref.watch(appDatabaseProvider)
        : null,
    // troca: sem API com bootstrap de outra sessão
    remoteApi:
        bootstrapMatchesLiveSession(
          session,
          ref.read(authStateProvider).asData?.value,
        )
        ? ref.watch(checklistRemoteApiProvider)
        : const PendingBackendChecklistRemoteApi(),
    blobStore: ref.watch(evidenceBlobStoreProvider),
    workOrderStore: workOrderStore,
    entryPhotoStore: entryPhotoStore,
    // B-LEG-M02-10c (T-09b): o envio da correção exige o portão de
    // localização ABERTO — o mesmo predicado do roteador, lido no momento
    // do envio. Sem leitura do portão, falha fechado (não envia).
    locationSendAllowed: () {
      try {
        return ref.read(locationGateProvider).isOpen;
      } catch (_) {
        return false;
      }
    },
  );

  // Sem o banco local (só em teste) não há fila de fotos da entrada.
  YardEntryPhotoStore? entryPhotoStore;
  try {
    entryPhotoStore = DriftYardEntryPhotoStore(ref.watch(appDatabaseProvider));
  } catch (error) {
    if (!_isMissingProviderOverride(error)) rethrow;
  }

  // B-SAN3-14 (R-A5) — a fonte das OS de guincho para a pré-carga do passe de
  // sync. O app sempre monta o banco local (`appDatabaseProvider`); só um
  // teste que monta este provedor sem o banco cai no ramo de baixo, e aí a
  // pré-carga fica desligada. Qualquer outra falha atravessa.
  try {
    return build(
      workOrderStore: ref.watch(workOrderLocalStoreProvider),
      entryPhotoStore: entryPhotoStore,
    );
  } catch (error) {
    if (!_isMissingProviderOverride(error)) rethrow;
    return build(entryPhotoStore: entryPhotoStore);
  }
});

// `UnimplementedError` é o "este provedor tem de ser sobrescrito" da casa
// (ex.: `appDatabaseProvider`); o Riverpod o embrulha em `ProviderException`.
bool _isMissingProviderOverride(Object error) {
  var current = error;
  while (current is ProviderException) {
    current = current.exception;
  }
  return current is UnimplementedError;
}

// ---------------------------------------------------------------------------
// Demo seeds (simulates schema published by backend/admin)
// ---------------------------------------------------------------------------

List<MobileChecklistTemplate> _seedTemplates(BootstrapSession session) {
  final tenantId = session.activeTenant.tenantId;
  return [
    MobileChecklistTemplate(
      id: 'cl-seed-1',
      tenantId: tenantId,
      title: 'Checklist de Instalação',
      description: 'Verificação pré e pós instalação de equipamento',
      isRequired: true,
      schemaVersion: 'v1',
      status: 'active',
    ),
    MobileChecklistTemplate(
      id: 'cl-seed-2',
      tenantId: tenantId,
      title: 'Vistoria de Veículo',
      description: 'Registro de condições do veículo antes da saída',
      isRequired: false,
      schemaVersion: 'v1',
      status: 'active',
    ),
  ];
}

List<MobileChecklistSchema> _seedSchemas(BootstrapSession session) {
  return [
    const MobileChecklistSchema(
      id: 'schema-seed-1',
      checklistId: 'cl-seed-1',
      version: 'v1',
      title: 'Checklist de Instalação',
      instructions:
          'Preencha todos os campos obrigatórios antes de concluir o checklist.',
      fields: [
        MobileChecklistField(
          id: 'f-serial',
          type: MobileChecklistFieldType.text,
          label: 'Número de série do equipamento',
          required: true,
          order: 1,
        ),
        MobileChecklistField(
          id: 'f-voltage',
          type: MobileChecklistFieldType.number,
          label: 'Tensão medida (V)',
          required: false,
          order: 2,
        ),
        MobileChecklistField(
          id: 'f-grounding',
          type: MobileChecklistFieldType.boolean,
          label: 'Aterramento verificado',
          required: false,
          order: 3,
        ),
        MobileChecklistField(
          id: 'f-condition',
          type: MobileChecklistFieldType.singleChoice,
          label: 'Condição do local',
          required: false,
          order: 4,
          options: [
            MobileChecklistFieldOption(value: 'good', label: 'Bom'),
            MobileChecklistFieldOption(value: 'regular', label: 'Regular'),
            MobileChecklistFieldOption(value: 'bad', label: 'Ruim'),
          ],
        ),
        MobileChecklistField(
          id: 'f-checks',
          type: MobileChecklistFieldType.multiChoice,
          label: 'Itens verificados',
          required: false,
          order: 5,
          options: [
            MobileChecklistFieldOption(
              value: 'power',
              label: 'Alimentação elétrica',
            ),
            MobileChecklistFieldOption(
              value: 'network',
              label: 'Cabeamento de rede',
            ),
            MobileChecklistFieldOption(
              value: 'fixation',
              label: 'Fixação mecânica',
            ),
          ],
        ),
        MobileChecklistField(
          id: 'f-photo',
          type: MobileChecklistFieldType.photoUpload,
          label: 'Foto do equipamento instalado',
          required: false,
          order: 6,
        ),
        MobileChecklistField(
          id: 'f-before-after',
          type: MobileChecklistFieldType.beforeAfter,
          label: 'Estado antes e depois',
          required: false,
          order: 7,
        ),
        MobileChecklistField(
          id: 'f-obs',
          type: MobileChecklistFieldType.observation,
          label: 'Observações gerais',
          required: false,
          order: 8,
        ),
      ],
    ),
    const MobileChecklistSchema(
      id: 'schema-seed-2',
      checklistId: 'cl-seed-2',
      version: 'v1',
      title: 'Vistoria de Veículo',
      fields: [
        MobileChecklistField(
          id: 'f-vehicle-type',
          type: MobileChecklistFieldType.vehicleSelector,
          label: 'Tipo de veículo',
          required: true,
          order: 1,
          options: [
            MobileChecklistFieldOption(value: 'sedan', label: 'Sedan'),
            MobileChecklistFieldOption(value: 'pickup', label: 'Picape'),
            MobileChecklistFieldOption(value: 'van', label: 'Van'),
            MobileChecklistFieldOption(value: 'truck', label: 'Caminhão'),
            MobileChecklistFieldOption(
              value: 'motorcycle',
              label: 'Motocicleta',
            ),
            MobileChecklistFieldOption(value: 'bus', label: 'Ônibus'),
          ],
        ),
        MobileChecklistField(
          id: 'f-damage',
          type: MobileChecklistFieldType.damageMap,
          label: 'Mapa de danos',
          required: false,
          order: 2,
        ),
        MobileChecklistField(
          id: 'f-ack',
          type: MobileChecklistFieldType.acknowledgement,
          label: 'Ciência do motorista',
          required: false,
          order: 3,
        ),
        MobileChecklistField(
          id: 'f-signature',
          type: MobileChecklistFieldType.signature,
          label: 'Assinatura',
          required: false,
          order: 4,
        ),
      ],
    ),
  ];
}
