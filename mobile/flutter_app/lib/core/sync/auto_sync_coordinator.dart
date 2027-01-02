import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../features/auth/auth_models.dart';
import '../../features/checklists/data/checklist_attachment_upload.dart';
import '../../features/checklists/data/checklist_repository.dart';
import '../../features/checklists/data/yard_entry_photo_upload.dart';
import '../../features/repair_photos/data/repair_photo_sync.dart';
import '../../features/work_orders/data/field_dispatch_repository.dart';
import '../auth/auth_notifier.dart';
import '../bootstrap/bootstrap_repository.dart';
import '../bootstrap/bootstrap_session.dart';
import '../bootstrap/bootstrap_session_match.dart';
import '../location/location_consent_providers.dart';
import '../network/api_error.dart';
import '../network/connectivity_repository.dart';
import '../telemetry/telemetry_providers.dart';
import 'arrival_cadence.dart';
import 'expense_sync_pass.dart';
import 'sync_action_routing.dart';
import 'sync_models.dart';
import 'sync_providers.dart';
import 'sync_stalled_resolver.dart';
import 'sync_user_scope.dart';

// ── State ─────────────────────────────────────────────────────────────────────

class AutoSyncState {
  const AutoSyncState({
    this.isRunning = false,
    this.lastSyncAt,
    this.lastSafeError,
  });

  final bool isRunning;
  final DateTime? lastSyncAt;

  // Human-readable error — never contains tokens, passwords or private paths
  final String? lastSafeError;

  bool get hasError => lastSafeError != null;

  AutoSyncState copyWith({
    bool? isRunning,
    DateTime? lastSyncAt,
    String? lastSafeError,
    bool clearError = false,
  }) {
    return AutoSyncState(
      isRunning: isRunning ?? this.isRunning,
      lastSyncAt: lastSyncAt ?? this.lastSyncAt,
      lastSafeError: clearError ? null : (lastSafeError ?? this.lastSafeError),
    );
  }
}

// ── Coordinator ───────────────────────────────────────────────────────────────

/// B-APP-ORG (T-a): quanto a troca de organização espera a passada em curso
/// terminar. Estourou: a troca não acontece e a porta reabre.
const kSessionChangeHoldTimeout = Duration(seconds: 30);

/// Listens to [networkStatusProvider] and triggers a sync pass for all domains
/// when connectivity transitions from offline → online.
///
/// Prevents concurrent runs via [_running] flag.
/// Sync errors produce a safe message — tokens never appear in state.
///
/// B-APP-SESSAO-RENOVA (D8): a passada é da sessão que a começou. A época da
/// sessão é guardada no início e conferida depois de cada domínio: mudou
/// (expirou, "Sair", login de outra pessoa), a passada para, e só a expiração
/// vira mensagem. Depois de uma sessão morta, o novo login roda uma passada
/// sozinho.
///
/// B-APP-ORG (T-a e T-c, itens 69 e 70): a troca de sessão fecha a porta
/// ([holdForSessionChange]) e espera a passada em curso parar no próximo
/// limite de domínio; e a passada só roda quando o bootstrap é da sessão viva.
class AutoSyncCoordinator extends Notifier<AutoSyncState> {
  bool _running = false;

  /// T-a: a porta fechada pela troca de sessão. Nenhuma passada começa, e a
  /// passada em curso para no próximo limite de domínio.
  bool _held = false;

  /// T-a: completa quando a passada em curso termina (`_running == false`).
  Completer<void>? _passEnded;

  /// T-a: fecha a porta e espera a passada em curso terminar, até [timeout].
  /// `true`: nenhuma passada em curso, pode trocar. `false`: o prazo estourou;
  /// a porta reabre e a troca não deve acontecer.
  Future<bool> holdForSessionChange({
    Duration timeout = kSessionChangeHoldTimeout,
  }) async {
    _held = true;
    if (!_running) return true;
    final ended = _passEnded ??= Completer<void>();
    try {
      await ended.future.timeout(timeout);
      return true;
    } on TimeoutException {
      _held = false; // a troca não acontece: a porta reabre
      return false;
    }
  }

  /// F70-1: a passada disparada pela troca concluída; completa na hora quando
  /// nenhuma foi disparada.
  Future<void> _passAfterSessionChange = Future<void>.value();

  /// F70-1: a passada que a última troca concluída disparou (ou um futuro já
  /// completo). Quem precisa saber que ela terminou espera este futuro.
  Future<void> get passAfterSessionChange => _passAfterSessionChange;

  /// T-a: reabre a porta, em qualquer desfecho da troca.
  ///
  /// F70-1 (B-APP-ORG): com a troca CONCLUÍDA, [switchedTo] é a organização de
  /// destino. Se a sessão viva é dela, dispara UMA passada para a sessão viva:
  /// o que ficou pendente nessa organização, dessa pessoa, sai sem precisar de
  /// "Sincronizar agora" ("são enviados quando você voltar"). A passada é a de
  /// sempre (T-b, T-c, época e fila por usuário): leva só o que é da sessão
  /// viva. Troca recusada ou que falhou ([switchedTo] nulo): nada dispara.
  void releaseAfterSessionChange({String? switchedTo}) {
    _held = false;
    if (switchedTo == null) return;
    _passAfterSessionChange = _triggerAfterSessionChange(switchedTo);
  }

  /// F70-1: a passada da troca concluída, só quando a sessão viva é a da
  /// organização de destino, autenticada, e com rede.
  Future<void> _triggerAfterSessionChange(String switchedTo) async {
    final live = ref.read(authStateProvider).asData?.value;
    if (live == null || live.status != AuthStatus.authenticated) return;
    // dart format off
    if (live.session?.user.tenantId != switchedTo) return; // a sessão viva não é a do destino: nada dispara
    // dart format on
    await _passForLiveSession();
  }

  bool _resumeWhenAuthenticated = false;

  /// Uma passada leve (só posições ou só fotos da chegada) está em curso.
  bool _lightPass = false;

  /// Uma passada completa foi pedida enquanto a leve rodava.
  bool _fullRequested = false;

  /// Uma foto da chegada foi tirada enquanto outra passada rodava.
  bool _photosRequested = false;

  int _positionFailures = 0;
  DateTime? _positionRetryAt;

  /// Época da sessão que falhou: entrar de novo ou trocar de organização não
  /// herda a espera.
  int? _positionRetryEpoch;

  /// Relógio da espera entre tentativas (trocado nos testes).
  DateTime Function() clock = DateTime.now;

  /// Depois de falhar o envio das posições, as tentativas automáticas (a
  /// captura, a passada de um minuto, a volta ao app e a rede voltando)
  /// esperam cada vez mais (2, 4 e no máximo 5 minutos): sem laço.
  /// Nada é apagado por falhar.
  bool get _waitingToRetry =>
      _positionRetryAt != null &&
      _positionRetryEpoch == _currentEpoch() &&
      clock().isBefore(_positionRetryAt!);

  void _resetRetryWait() {
    _positionFailures = 0;
    _positionRetryAt = null;
  }

  /// Sem a permissão de enviar localização o servidor recusa o lote inteiro
  /// (403): os eventos ficam guardados e nada é pedido.
  static bool _maySendTelemetry(BootstrapSession session) =>
      session.permissions.contains('field_location:send');

  Future<void> _flushPositions(BootstrapSession session) async {
    if (_waitingToRetry || !_maySendTelemetry(session)) return;
    final tenantId = session.activeTenant.tenantId;
    final epoch = _currentEpoch();
    if (_positionRetryEpoch != epoch) _resetRetryWait();
    final summary = await ref
        .read(telemetrySyncServiceProvider)
        .flushTenant(tenantId);
    if (!ref.mounted || !_passStillValid(epoch)) return;
    if (summary.generic400 || summary.failed == 0) {
      _resetRetryWait();
      return;
    }
    _positionFailures++;
    _positionRetryEpoch = epoch;
    final minutes = 1 << _positionFailures.clamp(1, 3);
    _positionRetryAt = clock().add(
      Duration(minutes: minutes > 5 ? 5 : minutes),
    );
  }

  /// Passada leve: envia só as posições guardadas, logo depois de cada captura.
  /// Sem rede fica guardado; respeita a troca de organização, a passada em
  /// curso e a sessão viva.
  Future<void> sendPositions() async {
    if (_held || _running || _waitingToRetry) return;
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) return;
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    if (session == null || !_passSessionStillLive(session)) return;
    _running = true;
    _lightPass = true;
    final epoch = _currentEpoch();
    try {
      final tenantId = session.activeTenant.tenantId;
      final settled = await ref
          .read(locationConsentSyncProvider)
          .settleDecision(tenantId);
      // dart format off
      if (!settled || !ref.mounted || _held || !_passStillValid(epoch) || !_passSessionStillLive(session)) return;
      // dart format on
      await _flushPositions(session);
    } catch (_) {
      // Fica guardado; a próxima captura ou a passada de um minuto tenta.
    } finally {
      _endPass();
    }
  }

  /// Passada leve: envia só as fotos da chegada, logo depois de cada captura.
  /// Com outra passada em curso, sai assim que ela terminar.
  Future<void> sendEntryPhotos() async {
    if (_held) return;
    if (_running) {
      _photosRequested = true;
      return;
    }
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) return;
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    if (session == null || !_passSessionStillLive(session)) return;
    _running = true;
    _lightPass = true;
    final epoch = _currentEpoch();
    state = state.copyWith(isRunning: true, clearError: true);
    try {
      await _uploadEntryPhotos(session.activeTenant.tenantId);
    } finally {
      if (ref.mounted) {
        if (_passStillValid(epoch)) {
          state = state.copyWith(
            isRunning: false,
            lastSyncAt: DateTime.now().toUtc(),
          );
        } else {
          _stopSuperseded();
        }
      }
      _endPass();
    }
  }

  Future<void> _uploadEntryPhotos(String tenantId) async {
    try {
      await ref
          .read(yardEntryPhotoServiceProvider)
          .uploadTenant(tenantId, shouldStop: () => _held);
    } catch (_) {
      // Falha isolada: as fotos continuam guardadas para a próxima passada.
    }
  }

  /// T-a: quem espera a troca fica sabendo que a passada terminou; o que foi
  /// pedido durante ela sai agora.
  void _endPass() {
    _running = false;
    _lightPass = false;
    final ended = _passEnded;
    _passEnded = null;
    ended?.complete();
    final full = _fullRequested;
    final photos = _photosRequested;
    _fullRequested = _photosRequested = false;
    if (!ref.mounted) return;
    if (full) {
      unawaited(_triggerSync());
    } else if (photos) {
      unawaited(sendEntryPhotos());
    }
  }

  /// O que justifica a passada de um minuto: a ação que uma passada automática
  /// ainda consegue enviar. Rascunho bloqueado de vez (esgotado no teto de
  /// tentativas ou marcado UNROUTABLE — `failed` com `retryCount >= kSyncMaxRetry`)
  /// e conflito esperam a pessoa no "Envio não concluído"; não tentam a cada
  /// minuto.
  static bool _wakesAutomaticResend(SyncAction action) =>
      action.status == SyncStatus.pending ||
      (action.status == SyncStatus.failed && !isStalledAction(action));

  int _pendingPasses = 0;

  /// A vez da passada de um minuto. Com a passada leve em curso (o ponto que
  /// acabou de chegar saindo), espera ela terminar: o resto da fila não perde a
  /// vez. A cada cinco, tenta também as fotos que já falharam várias vezes.
  Future<void> pendingPass() async {
    final tired = ++_pendingPasses % 5 == 0;
    if (_lightPass) {
      final epoch = _currentEpoch();
      await (_passEnded ??= Completer<void>()).future;
      if (!ref.mounted || !_passStillValid(epoch)) return;
    }
    await syncIfPending(tired: tired);
  }

  /// A passada de um minuto: só roda quando há o que enviar. As fotos da
  /// chegada não esperam as posições; [tired] tenta também as que já falharam
  /// várias vezes.
  Future<void> syncIfPending({
    bool positions = true,
    bool tired = false,
  }) async {
    if (_held || _running) return;
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) return;
    final session = ref.read(bootstrapSessionProvider).asData?.value;
    if (session == null) return;
    final tenantId = session.activeTenant.tenantId;
    try {
      final photos = await ref
          .read(yardEntryPhotoServiceProvider)
          .hasPendingUpload(tenantId, tired: tired);
      if (photos && ref.mounted) await sendEntryPhotos();
    } catch (_) {}
    if (!ref.mounted || _held || _running || _waitingToRetry) return;
    var pending = false;
    try {
      final queued = await ref
          .read(syncQueueRepositoryProvider)
          .pendingForTenant(tenantId);
      if (!ref.mounted) return;
      pending = partitionByUser(
        queued,
        ref.read(currentSyncUserIdProvider),
      ).mine.any(_wakesAutomaticResend);
    } catch (_) {}
    if (!pending && ref.mounted) {
      try {
        pending = await ref
            .read(repairPhotoSyncServiceProvider)
            .hasPendingUpload(tenantId);
      } catch (_) {}
    }
    if (!pending && positions && ref.mounted && _maySendTelemetry(session)) {
      final userId = ref.read(currentSyncUserIdProvider);
      if (userId == null) return;
      try {
        final stored = await ref
            .read(telemetryLocalStoreProvider)
            .pendingForTenant(tenantId, userId: userId, limit: 1);
        pending = stored.isNotEmpty;
      } catch (_) {}
    }
    if (pending && ref.mounted) await _triggerSync();
  }

  @override
  AutoSyncState build() {
    ref.listen<NetworkStatus>(networkStatusProvider, (prev, next) {
      if (prev == NetworkStatus.offline && next == NetworkStatus.online) {
        _triggerSync();
      }
    });
    ref.listen<AuthStatus?>(
      authStateProvider.select((async) => async.asData?.value.status),
      (prev, next) {
        if (next == AuthStatus.expired ||
            next == AuthStatus.personalDataRestricted) {
          _resumeWhenAuthenticated = true;
        }
        if (_resumeWhenAuthenticated && next == AuthStatus.authenticated) {
          unawaited(_resumeAfterAuthentication());
        }
      },
    );
    return const AutoSyncState();
  }

  int _currentEpoch() => ref.read(authStateProvider.notifier).epoch;

  // dart format off
  bool _passStillValid(int epoch) => epoch == _currentEpoch(); // a passada é da sessão que a começou
  // dart format on

  bool get _sessionExpired =>
      ref.read(authStateProvider).asData?.value.status == AuthStatus.expired;

  /// D8: a época mudou no meio da passada. Para sem tocar em mais nada; a
  /// mensagem só quando a sessão expirou ("Sair" e outra pessoa: calada).
  void _stopSuperseded() {
    state = _sessionExpired
        ? state.copyWith(
            isRunning: false,
            lastSafeError: kSessionExpiredMessage,
          )
        : state.copyWith(isRunning: false, clearError: true);
  }

  /// Espera a passada antiga devolver à fila o que a sessão não pôde enviar.
  Future<void> _resumeAfterAuthentication() async {
    _resumeWhenAuthenticated = false;
    final epoch = _currentEpoch();
    if (_running) {
      await (_passEnded ??= Completer<void>()).future;
    }
    if (!ref.mounted || !_passStillValid(epoch)) return;
    await _passForLiveSession();
  }

  /// Uma passada da sessão viva, com rede, depois do bootstrap dela (o novo
  /// login depois de sessão morta, D8; e a troca concluída, F70-1). A sessão
  /// mudou no meio da espera: nada dispara.
  Future<void> _passForLiveSession() async {
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) return;
    final epoch = _currentEpoch();
    // O bootstrap segue a chave da sessão na microtarefa seguinte (D6).
    await Future<void>.delayed(Duration.zero);
    if (!ref.mounted) return;
    try {
      await ref.read(bootstrapSessionProvider.future);
    } catch (_) {
      return;
    }
    if (!ref.mounted || !_passStillValid(epoch)) return;
    await _triggerSync();
  }

  /// Manually request a sync pass (e.g. from a button tap): o toque tenta as
  /// posições na hora.
  Future<void> triggerManual() async {
    if (_held) return;
    if (_lightPass) {
      final epoch = _currentEpoch();
      await (_passEnded ??= Completer<void>()).future;
      if (!ref.mounted || !_passStillValid(epoch)) return;
    }
    await _triggerSync(manual: true);
  }

  /// A passada que o app pede sozinho (abrir e voltar): respeita a espera.
  Future<void> syncAutomatic() => _triggerSync();

  /// T-c: o bootstrap da passada ainda é da sessão viva.
  bool _passSessionStillLive(BootstrapSession? passSession) =>
      passSession == null ||
      bootstrapMatchesLiveSession(
        passSession,
        ref.read(authStateProvider).asData?.value,
      );

  Future<void> _triggerSync({bool manual = false}) async {
    if (_held) return;
    if (_running) {
      if (_lightPass) _fullRequested = true;
      return;
    }
    _running = true;
    final epoch = _currentEpoch();
    BootstrapSession? passSession;
    var passStarted = false;
    // D8: a guarda entre domínios: a sessão mudou, a passada para aqui.
    // B-APP-ORG: também quando a troca pediu para parar (T-a) ou o bootstrap
    // da passada deixou de ser da sessão viva (T-c).
    bool superseded() {
      // F70-1: o coordenador saiu de cena (container descartado): para sem
      // tocar em mais nada.
      if (!ref.mounted) return true;
      // dart format off
      if (_passStillValid(epoch) && !_held && _passSessionStillLive(passSession)) return false;
      // dart format on
      _stopSuperseded();
      return true;
    }

    state = state.copyWith(isRunning: true, clearError: true);
    try {
      if (manual) {
        _resetRetryWait();
        final user = ref.read(authStateProvider).asData?.value.session?.user;
        if (user != null) {
          await ref
              .read(telemetryRetryGateProvider)
              .reset(user.tenantId, user.sub);
        }
        if (superseded()) return;
      }
      final session = ref.read(bootstrapSessionProvider).asData?.value;
      if (session == null) {
        // Not authenticated — skip silently, reset running flag
        state = state.copyWith(isRunning: false);
        return;
      }
      passSession = session;
      final liveAuth = ref.read(authStateProvider).asData?.value;
      // dart format off
      if (!bootstrapMatchesLiveSession(session, liveAuth)) return; // T-c: bootstrap de outra sessão, a passada não roda
      // dart format on
      passStarted = true;
      final tenantId = session.activeTenant.tenantId;

      try {
        await ref.read(syncQueueReclaimServiceProvider).reclaimTenant(tenantId);
      } catch (_) {
        // Resgate falho nao bloqueia os demais dominios de sincronizacao.
      }
      if (superseded()) return;
      // B-SAN3-16 (P5): o que nao tem como sair vira erro visivel, com saida.
      try {
        await ref.read(syncActionRoutingSweepProvider).sweepTenant(tenantId);
      } catch (_) {}
      if (superseded()) return;
      // As fotos da entrada no pátio, por posição: antes dos domínios cuja
      // falha encerra a passada.
      await _uploadEntryPhotos(tenantId);
      if (superseded()) return;

      try {
        await ref.read(fieldLocationSyncServiceProvider).syncTenant(tenantId);
      } catch (_) {
        // Field Location falha isolada nao deve bloquear os demais dominios.
      }
      if (superseded()) return;
      // Ω4C PR-13 — flush da telemetria (buffer Drift dedicado). Try/catch
      // ISOLADO: falha aqui nunca entanga OS/checklist/RDV.
      try {
        final consentSync = ref.read(locationConsentSyncProvider);
        if (await consentSync.settleDecision(tenantId)) {
          if (superseded()) return;
          await _flushPositions(session);
        }
      } catch (_) {
        // Telemetria falha isolada nao deve bloquear os demais dominios.
      }
      if (superseded()) return;
      // B-APP-ACEITE-DESPACHO — a resposta do tecnico a OS recebida.
      try {
        await ref
            .read(fieldDispatchSyncReplayServiceProvider)
            .replayTenant(tenantId);
      } catch (_) {
        // Resposta a OS falha isolada nao bloqueia os demais dominios.
      }
      if (superseded()) return;
      // Work order status sync
      await ref.read(workOrderSyncReplayServiceProvider).replayTenant(tenantId);
      if (superseded()) return;
      try {
        await ref
            .read(inventorySyncReplayServiceProvider)
            .replayTenant(tenantId);
      } catch (_) {
        // Material falho nao bloqueia vistoria, evidencia nem despesa.
      }
      if (superseded()) return;
      // B-SAN3-14 (R-A5) — a coleta e a entrega das OS de guincho no aparelho.
      try {
        final checklistRepo = ref.read(checklistRepositoryProvider);
        await checklistRepo.prefetchRunsForOpenTowWorkOrders();
      } catch (_) {
        // Pré-carga falha isolada não bloqueia os demais domínios.
      }
      if (superseded()) return;
      // Checklist: baixa o server_run_id das runs iniciadas 100% offline ANTES
      // do replay (junta PR-B). Religa o download sem depender de o guincheiro
      // reabrir a tela — as ações offline carimbadas viram replay-elegíveis já
      // neste passe. Falha isolada não bloqueia os demais domínios.
      try {
        await ref.read(checklistRepositoryProvider).downloadPendingRuns();
      } catch (_) {
        // Download de run pendente falho não bloqueia o replay/telemetria.
      }
      if (superseded()) return;
      // Checklist sync
      await ref.read(checklistSyncReplayServiceProvider).replayTenant(tenantId);
      if (superseded()) return;
      // Checklist photo binary upload (multipart contra o server_run_id baixado)
      try {
        await ref
            .read(checklistAttachmentUploadServiceProvider)
            .uploadTenant(tenantId);
      } catch (_) {
        // Falha isolada do upload de foto nao bloqueia os demais dominios.
      }
      if (superseded()) return;
      try {
        await ref.read(repairPhotoSyncServiceProvider).uploadTenant(tenantId);
      } catch (_) {
        // Falha no reparo não bloqueia as demais filas.
      }
      if (superseded()) return;
      // Evidence metadata sync
      await ref.read(evidenceSyncReplayServiceProvider).replayTenant(tenantId);
      if (superseded()) return;
      // Evidence binary upload
      await ref
          .read(evidenceBinaryUploadServiceProvider)
          .uploadTenant(tenantId);
      if (superseded()) return;
      // RDV/expense sync + comprovante (B-RDV-COMPROVANTE, conserto c1): lote →
      // upload multipart → lote. Os ids de servidor do relatorio e do item nascem
      // no lote; o envio do relatorio espera a vez do comprovante e sai no 2o lote
      // do MESMO passe. A falha do 1o lote propaga como antes; o upload e o 2o
      // lote sao isolados; o blob so morre quando o servidor confirma.
      await runExpenseSyncPass(
        tenantId,
        replay: ref.read(syncReplayServiceProvider),
        receipts: () => ref.read(expenseReceiptSyncServiceProvider),
        situations: () => ref.read(expenseSituationSyncServiceProvider),
      );
      if (superseded()) return;

      state = state.copyWith(
        isRunning: false,
        lastSyncAt: DateTime.now().toUtc(),
        clearError: true,
      );
    } catch (e) {
      // D8: erro de um domínio depois de a época mudar não vira mensagem.
      if (superseded()) return;
      state = state.copyWith(isRunning: false, lastSafeError: _safeMessage(e));
    } finally {
      // T-c: a passada que não rodou também deixa de estar "em andamento".
      if (ref.mounted && passSession != null && !passStarted) {
        state = state.copyWith(isRunning: false);
      }
      _endPass();
    }
  }

  String _safeMessage(Object e) {
    if (e is ApiError) return e.safeMessage;
    return 'Falha na sincronização. Tente novamente.';
  }
}

/// A cadência da passada de um minuto, ligada junto com a captura.
final pendingPassCadenceProvider = Provider<ArrivalCadence>((ref) {
  final cadence = ArrivalCadence(
    interval: const Duration(minutes: 1),
    clock: () => ref.read(autoSyncCoordinatorProvider.notifier).clock(),
    run: () =>
        unawaited(ref.read(autoSyncCoordinatorProvider.notifier).pendingPass()),
  );
  ref.onDispose(cadence.stop);
  return cadence;
});

final autoSyncCoordinatorProvider =
    NotifierProvider<AutoSyncCoordinator, AutoSyncState>(
      AutoSyncCoordinator.new,
    );
