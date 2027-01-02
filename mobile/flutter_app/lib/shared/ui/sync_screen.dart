import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'campo_kit.dart';
import '../../core/bootstrap/bootstrap_repository.dart';
import '../../core/evidence/evidence_upload_gate.dart';
import '../../core/network/api_contracts.dart';
import '../../core/network/connectivity_repository.dart';
import '../../core/sync/auto_sync_coordinator.dart';
import '../../core/sync/sync_action_labels.dart';
import '../../core/sync/sync_action_presentation.dart';
import '../../core/sync/sync_action_routing.dart';
import '../../core/sync/sync_conflict_resolver.dart';
import '../../core/sync/sync_models.dart';
import '../../core/sync/sync_providers.dart';
import '../../core/sync/sync_resolution_side_effects.dart';
import '../../core/sync/sync_stalled_resolver.dart';
import '../../core/sync/sync_user_scope.dart';
import '../../features/checklists/data/yard_entry_photo_upload.dart';
import '../../features/work_orders/data/work_order_conflict_resolution_service.dart';
import '../../features/work_orders/data/work_order_repository.dart';
import '../../features/work_orders/data/work_order_vehicle.dart';
import '../../features/work_orders/data/work_order_yard_options.dart';
import '../../features/work_orders/ui/work_order_detail_screen.dart';
import '../../features/yard_operation/yard_plates.dart';
import '../theme/ps_cores.dart';
import '../theme/ps_letra.dart';
import 'erp_components.dart';
import 'erp_scaffold.dart';
import 'mobile_kit.dart';

class SyncScreen extends ConsumerStatefulWidget {
  const SyncScreen({super.key});

  @override
  ConsumerState<SyncScreen> createState() => _SyncScreenState();
}

class _SyncScreenState extends ConsumerState<SyncScreen> {
  int _reloadKey = 0;

  Future<void> _resolveConflict(
    SyncAction action,
    ConflictChoice choice,
  ) async {
    if (choice == ConflictChoice.useServer &&
        action.type.startsWith('work_order.') &&
        action.payload['local_id'] is String) {
      try {
        await ref
            .read(workOrderConflictResolutionServiceProvider)
            .resolve(
              tenantId: action.tenantId,
              localId: action.payload['local_id'] as String,
              resolution: WorkOrderConflictResolution.acceptServer,
              clientActionId: action.clientActionId,
            );
        await ref.read(workOrderRepositoryProvider).refreshLocalState();
      } catch (_) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(
              content: Text(
                'Não foi possível atualizar a OS. Tente novamente.',
              ),
            ),
          );
        }
      }
      if (mounted) setState(() => _reloadKey++);
      return;
    }
    final queue = ref.read(syncQueueRepositoryProvider);
    final resolved = resolveConflictAction(
      action,
      choice,
      resolvedAt: DateTime.now().toUtc(),
    );
    await queue.update(resolved);
    await ref.read(syncResolutionSideEffectsProvider).apply(action, resolved);
    if (mounted) setState(() => _reloadKey++);
  }

  Future<void> _retryExpenseCollision(SyncAction action) async {
    final messenger = ScaffoldMessenger.maybeOf(context);
    final queued = await ref
        .read(expenseConflictRecoveryProvider)
        .retry(action);
    messenger?.showSnackBar(
      SnackBar(
        content: Text(
          queued
              ? 'Despesa guardada. Aguarde o envio.'
              : 'Não foi possível confirmar esta despesa no relatório. Ela continua guardada. Confira a conexão e procure suporte.',
        ),
      ),
    );
    if (mounted) setState(() => _reloadKey++);
  }

  /// B-SAN3-26 (C26R2-02) — a chegada recusada pela placa (e as ações de status que vieram depois dela, na mesma OS)
  /// tem UMA saída aqui, a mesma do cartão da OS: desfazer a chegada para o guincheiro confirmar a placa de novo.
  /// "Minha versão" reenviaria a mesma recusa; "Versão do gestor" aposentaria só uma ação, sem reverter a OS.
  Future<void> _redoCheckin(SyncAction action, String workOrderLocalId) async {
    final service = ref.read(workOrderConflictResolutionServiceProvider);
    final messenger = ScaffoldMessenger.maybeOf(context);
    final repositoryAlive = ref.exists(workOrderRepositoryProvider);
    final repository = repositoryAlive
        ? ref.read(workOrderRepositoryProvider)
        : null;
    await service.undoRefusedCheckin(
      tenantId: action.tenantId,
      localId: workOrderLocalId,
    );
    await repository?.refreshLocalState();
    messenger?.showSnackBar(
      const SnackBar(
        content: Text(
          'Chegada desfeita. Abra a OS e confirme a placa de novo.',
        ),
      ),
    );
    if (mounted) setState(() => _reloadKey++);
  }

  /// B-REQUISITOS-OS-PATIO-APP — a OS que voltou por causa do pátio tem UMA saída: escolher o pátio.
  Future<void> _chooseYard(SyncAction action) async {
    void reload() {
      if (mounted) setState(() => _reloadKey++);
    }

    await chooseWorkOrderYard(context, ref, action, onSynced: reload);
    reload();
  }

  Future<void> _answerVehicle(SyncAction action) async {
    void reload() {
      if (mounted) setState(() => _reloadKey++);
    }

    await answerWorkOrderVehicle(context, ref, action, onSynced: reload);
    reload();
  }

  /// Aplica "Tentar de novo"/"Descartar" sobre a versão FRESCA da ação: uma
  /// passada concorrente pode ter mudado o item enquanto o cartão estava na
  /// tela. Se ele não está mais encalhado, só recarrega.
  Future<void> _resolveStalled(SyncAction action, StalledChoice choice) async {
    final queue = ref.read(syncQueueRepositoryProvider);
    final channelOff = ref.read(expenseSyncChannelOffProvider);
    SyncAction? fresh;
    for (final a in await queue.actionsForTenant(action.tenantId)) {
      if (a.clientActionId == action.clientActionId) fresh = a;
    }
    if (fresh != null &&
        presentSyncAction(fresh, expenseChannelOff: channelOff) ==
            SyncPresentation.stalled) {
      final resolved = resolveStalledAction(
        fresh,
        choice,
        resolvedAt: DateTime.now().toUtc(),
      );
      await queue.update(resolved);
      await ref.read(syncResolutionSideEffectsProvider).apply(fresh, resolved);
    }
    if (mounted) setState(() => _reloadKey++);
  }

  Future<void> _assumeLegacy(SyncAction action, String userId) async {
    final queue = ref.read(syncQueueRepositoryProvider);
    final all = await queue.actionsForTenant(action.tenantId);
    SyncAction? fresh;
    for (final a in all) {
      if (a.clientActionId == action.clientActionId) fresh = a;
    }
    if (fresh != null &&
        canAssumeLegacyAction(fresh, userId, allTenantActions: all)) {
      await queue.update(
        assignActionToUser(fresh, userId, allTenantActions: all),
      );
    }
    if (mounted) setState(() => _reloadKey++);
  }

  /// Reenvia o registro da foto (mesma chave: o servidor não duplica). O aceite
  /// limpa o código antigo e o arquivo sobe; a recusa aparece na fila.
  Future<void> _retryPhoto(SyncAction action) async {
    final queue = ref.read(syncQueueRepositoryProvider);
    final userId = ref.read(currentSyncUserIdProvider);
    for (final fresh in await queue.actionsForTenant(action.tenantId)) {
      if (fresh.clientActionId != action.clientActionId) continue;
      if (fresh.status != SyncStatus.synced || !isOwnedBy(fresh, userId)) break;
      await queue.update(
        fresh.copyWith(
          status: SyncStatus.pending,
          retryCount: 0,
          clearLastErrorCode: true,
          clearLastSafeError: true,
          clearProcessedAt: true,
        ),
      );
    }
    if (mounted) setState(() => _reloadKey++);
  }

  Future<void> _discardLegacy(SyncAction action) async {
    final queue = ref.read(syncQueueRepositoryProvider);
    SyncAction? fresh;
    for (final a in await queue.actionsForTenant(action.tenantId)) {
      if (a.clientActionId == action.clientActionId) fresh = a;
    }
    if (fresh != null &&
        fresh.userId == null &&
        fresh.status != SyncStatus.synced) {
      final updated = discardLegacyAction(
        fresh,
        discardedAt: DateTime.now().toUtc(),
      );
      if (updated != fresh) {
        await queue.update(updated);
      }
    }
    if (mounted) setState(() => _reloadKey++);
  }

  /// Confirmação do descarte (P25). Reutilizável pelo cartão do legado.
  Future<bool> _confirmDiscard(BuildContext context, SyncAction action) async {
    final id = action.clientActionId;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Descartar este item?'),
        content: Text(
          '«${_actionLabel(action)}» de ${_domainLabel(action.type)} '
          'deixa de ser enviado e fica marcado como Descartado neste aparelho. '
          'O que você registrou continua guardado no aparelho. Se o item '
          'chegou ao servidor antes da falha, o registro continua lá.',
        ),
        actions: [
          TextButton(
            key: Key('stalled-discard-cancel-$id'),
            onPressed: () => Navigator.of(dialogContext).pop(false),
            child: const Text('Cancelar'),
          ),
          FilledButton(
            key: Key('stalled-discard-confirm-$id'),
            onPressed: () => Navigator.of(dialogContext).pop(true),
            child: const Text('Descartar'),
          ),
        ],
      ),
    );
    return confirmed ?? false;
  }

  @override
  Widget build(BuildContext context) {
    final networkStatus = ref.watch(networkStatusProvider);
    final autoSync = ref.watch(autoSyncCoordinatorProvider);
    final sessionState = ref.watch(bootstrapSessionProvider);
    final session = sessionState.maybeWhen(data: (v) => v, orElse: () => null);
    final queue = ref.watch(syncQueueRepositoryProvider);
    final userId = ref.watch(currentSyncUserIdProvider);
    final channelOff = ref.watch(expenseSyncChannelOffProvider);
    final entryPhotos = session == null
        ? 0
        : ref
                  .watch(
                    pendingEntryPhotosProvider(session.activeTenant.tenantId),
                  )
                  .value ??
              0;
    SyncPresentation present(SyncAction a) =>
        presentSyncAction(a, expenseChannelOff: channelOff);

    final (networkLabel, networkTone) = switch (networkStatus) {
      NetworkStatus.online => ('Online', PillTone.done),
      NetworkStatus.offline => ('Offline', PillTone.danger),
      NetworkStatus.checking => ('Verificando conexão', PillTone.warning),
      NetworkStatus.unknown => ('Conexão desconhecida', PillTone.neutral),
    };

    return ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          // Header fiel ao prototipo (sincronizacao.png): titulo + pill de
          // conectividade Online/Offline.
          MobileScreenHeader(
            title: 'Envios',
            onBack: () => context.canPop() ? context.pop() : context.go('/'),
            trailing: MobilePill(label: networkLabel, tone: networkTone),
          ),
          Expanded(
            child: FutureBuilder<List<SyncAction>>(
              key: ValueKey(_reloadKey),
              future: session == null
                  ? null
                  : queue.actionsForTenant(session.activeTenant.tenantId),
              builder: (context, snapshot) {
                if (sessionState.hasError || snapshot.hasError) {
                  return Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        const Text('Não foi possível carregar a fila.'),
                        TextButton(
                          onPressed: () {
                            if (sessionState.hasError) {
                              ref.invalidate(bootstrapSessionProvider);
                            }
                            setState(() => _reloadKey++);
                          },
                          child: const Text('Tentar novamente'),
                        ),
                      ],
                    ),
                  );
                }
                if (session == null ||
                    snapshot.connectionState != ConnectionState.done) {
                  return const Center(child: Text('Carregando fila...'));
                }
                final actions = snapshot.data ?? const <SyncAction>[];
                final part = partitionByUser(actions, userId);
                final othersAwaiting = part.others
                    .where((a) => a.status != SyncStatus.synced)
                    .toList();
                final legacyAwaiting = part.legacy
                    .where((a) => a.status != SyncStatus.synced)
                    .toList();
                final counts = SyncPresentationCounts.fromActions(
                  part.mine,
                  expenseChannelOff: channelOff,
                );
                final grouped = _groupByDomain(part.mine);
                final conflicts = part.mine
                    .where((a) => present(a) == SyncPresentation.conflict)
                    .toList();
                // B-SAN3-26 (C26R2-02) — as ações presas a uma chegada recusada pela placa.
                final checkinRedoIds = checkinRedoAffectedActionIds(conflicts);
                final stalled = part.mine
                    .where((a) => present(a) == SyncPresentation.stalled)
                    .toList();

                return RefreshIndicator(
                  onRefresh: () async {
                    await ref
                        .read(autoSyncCoordinatorProvider.notifier)
                        .triggerManual();
                    if (mounted) setState(() => _reloadKey++);
                  },
                  child: ListView(
                    padding: const EdgeInsets.all(16),
                    children: [
                      // ── Connectivity ──────────────────────────────────────────────
                      NetworkStatusBanner(status: networkStatus),
                      const SizedBox(height: 12),

                      // ── Backend-pending notice ────────────────────────────────────
                      if (channelOff) ...[
                        const _BackendPendingNotice(),
                        const SizedBox(height: 12),
                      ],

                      // ── Summary KPI row ───────────────────────────────────────────
                      if (counts.pending +
                              counts.synced +
                              counts.errors +
                              counts.conflicts +
                              entryPhotos >
                          0) ...[
                        _SummaryRow(counts: counts, entryPhotos: entryPhotos),
                        const SizedBox(height: 12),
                      ],

                      // ── Conflitos (resolucao manual) ──────────────────────────────
                      if (conflicts.isNotEmpty) ...[
                        for (final c in conflicts)
                          if (checkinRedoIds[c.clientActionId]
                              case final String workOrderLocalId)
                            _ConflictCard(
                              action: c,
                              keyPrefix: 'conflict',
                              leftKeyName: 'none',
                              rightKeyName: 'checkin-redo',
                              title:
                                  'Chegada não confirmada · ${_domainLabel(c.type)}',
                              body: isCheckinRefusalAction(c)
                                  ? '${checkinRefusalMessage(c.lastErrorCode)} '
                                        'Desfaça a chegada e confirme a placa na OS.'
                                  : 'Depende da chegada recusada desta OS. '
                                        'Desfaça a chegada e confirme a placa na OS.',
                              leftLabel: '',
                              rightLabel: 'Confirmar a placa de novo',
                              showLeft: false,
                              onLeft: () {},
                              onRight: () => _redoCheckin(c, workOrderLocalId),
                            )
                          else if (isYardChoiceConflict(c))
                            _ConflictCard(
                              action: c,
                              keyPrefix: 'conflict',
                              leftKeyName: 'none',
                              rightKeyName: 'choose-yard',
                              title: 'Falta o pátio · ${_domainLabel(c.type)}',
                              body: _creationConflictBody(
                                c,
                                yardConflictText(c),
                              ),
                              leftLabel: '',
                              rightLabel: 'Escolher o pátio',
                              showLeft: false,
                              onLeft: () {},
                              onRight: () => _chooseYard(c),
                            )
                          else if (isVehicleChoiceConflict(c))
                            _ConflictCard(
                              action: c,
                              keyPrefix: 'conflict',
                              leftKeyName: 'none',
                              rightKeyName: 'answer-vehicle',
                              title:
                                  'Falta o veículo · ${_domainLabel(c.type)}',
                              body: _creationConflictBody(
                                c,
                                vehicleConflictText(c),
                              ),
                              leftLabel: '',
                              rightLabel: 'Informar o veículo',
                              showLeft: false,
                              onLeft: () {},
                              onRight: () => _answerVehicle(c),
                            )
                          else if (isCreationWithoutServerVersion(c))
                            _ConflictCard(
                              action: c,
                              keyPrefix: 'conflict',
                              leftKeyName: 'none',
                              rightKeyName: 'resend',
                              title:
                                  'Envio não confirmado · ${_domainLabel(c.type)}',
                              body: _creationConflictBody(
                                c,
                                ExpenseSyncActionTypes.supported.contains(
                                      c.type,
                                    )
                                    ? _kExpenseNotConfirmed
                                    : c.type == WorkOrderSyncActionTypes.create
                                    ? _kCreationNotConfirmed
                                    : _kRecordNotConfirmed,
                              ),
                              leftLabel: '',
                              rightLabel: 'Enviar de novo',
                              showLeft: false,
                              onLeft: () {},
                              onRight: () =>
                                  ExpenseSyncActionTypes.supported.contains(
                                        c.type,
                                      ) &&
                                      const {
                                        'payload_mismatch',
                                        'legacy_payload_unverifiable',
                                        'receipt_unverifiable',
                                        'receipt_ambiguous',
                                        'action_owned_by_other_actor',
                                      }.contains(c.lastErrorCode)
                                  ? _retryExpenseCollision(c)
                                  : _resolveConflict(
                                      c,
                                      ConflictChoice.keepMine,
                                    ),
                            )
                          else
                            _ConflictCard(
                              action: c,
                              keyPrefix: 'conflict',
                              leftKeyName: 'keep-mine',
                              rightKeyName: 'use-server',
                              title: 'Conflito · ${_domainLabel(c.type)}',
                              body:
                                  '${_actionLabel(c)} — ${c.type.startsWith('work_order.') && c.lastSafeError == 'Conflito remoto exige decisão manual.' ? 'Escolha Minha versão para reenviar ou Da central para atualizar a OS.' : c.lastSafeError ?? 'Alterado na central.'} Sua versão está no aparelho.',
                              leftLabel: 'Minha versão',
                              rightLabel: 'Da central',
                              onLeft: () =>
                                  _resolveConflict(c, ConflictChoice.keepMine),
                              onRight: () =>
                                  _resolveConflict(c, ConflictChoice.useServer),
                            ),
                        const SizedBox(height: 12),
                      ],

                      // ── Envios encalhados (tentar de novo / descartar) ──────────
                      if (stalled.isNotEmpty) ...[
                        for (final s in stalled)
                          _ConflictCard(
                            action: s,
                            keyPrefix: 'stalled',
                            leftKeyName: 'discard',
                            rightKeyName: 'retry',
                            title:
                                'Envio não concluído · ${_domainLabel(s.type)}',
                            // B-SAN3-16 (P5): o não enviável diz a causa, não "N tentativas".
                            body: s.lastErrorCode == syncUnroutableErrorCode
                                ? '${_actionLabel(s)}: ${s.lastSafeError ?? syncUnroutableVersionMessage}'
                                : '${_actionLabel(s)}: não enviado; guardado no aparelho.'
                                      '${canDiscardSyncAction(s.type) ? '' : _nonDiscardableMessage(s.type)}',
                            leftLabel: 'Descartar',
                            rightLabel: 'Tentar de novo',
                            showLeft: canDiscardSyncAction(s.type),
                            onLeft: () async {
                              if (await _confirmDiscard(context, s)) {
                                await _resolveStalled(s, StalledChoice.discard);
                              }
                            },
                            onRight: () =>
                                _resolveStalled(s, StalledChoice.retry),
                          ),
                        const SizedBox(height: 12),
                      ],

                      // ── Ações de outro usuário (somente contagem) ───────────────
                      if (othersAwaiting.isNotEmpty) ...[
                        Container(
                          key: const Key('other-users-sync-notice'),
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: context.psCores.superficie2,
                            border: Border.all(color: context.psCores.borda),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(
                                Icons.person_outline,
                                color: context.psCores.textoMudo,
                                size: 18,
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  othersAwaiting.length == 1
                                      ? '1 ação de outro usuário neste aparelho aguarda o login dele.'
                                      : '${othersAwaiting.length} ações de outro usuário neste aparelho aguardam o login dele.',
                                  style: TextStyle(
                                    color: context.psCores.texto,
                                    fontSize: PsLetra.rotulo,
                                    fontWeight: FontWeight.w500,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 12),
                      ],

                      // ── Fotos guardadas cujo arquivo não foi enviado ──────────
                      _UnsentPhotos(
                        tenantId: session.activeTenant.tenantId,
                        actions: actions,
                        userId: userId,
                        onAssume: (a) => _assumeLegacy(a, userId!),
                        onRetry: _retryPhoto,
                      ),

                      // ── Lançamentos legados sem usuário ─────────────────────────
                      if (legacyAwaiting.isNotEmpty) ...[
                        Container(
                          key: const Key('legacy-sync-notice'),
                          padding: const EdgeInsets.all(12),
                          decoration: BoxDecoration(
                            color: context.psCores.atencaoFundo,
                            border: Border.all(color: context.psCores.atencao),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Icon(
                                Icons.history_outlined,
                                color: context.psCores.textoSobreEstado(
                                  context.psCores.atencao,
                                ),
                                size: 18,
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  '${legacyAwaiting.length} ${legacyAwaiting.length == 1 ? 'registro sem dono' : 'registros sem dono'}. Assuma se foi você.',
                                  style: TextStyle(
                                    color: context.psCores.textoSobreEstado(
                                      context.psCores.atencao,
                                    ),
                                    fontSize: PsLetra.rotulo,
                                  ),
                                ),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 8),
                        for (final l in legacyAwaiting)
                          Builder(
                            builder: (context) {
                              final canAssume = canAssumeLegacyAction(
                                l,
                                userId,
                                allTenantActions: actions,
                              );
                              final blockedOtherEmployeeExpense =
                                  userId != null &&
                                  ExpenseSyncActionTypes.supported.contains(
                                    l.type,
                                  ) &&
                                  !canAssume;
                              final canDiscard =
                                  !blockedOtherEmployeeExpense &&
                                  canDiscardSyncAction(l.type);
                              return _ConflictCard(
                                compact: true,
                                action: l,
                                keyPrefix: 'legacy',
                                leftKeyName: 'discard',
                                rightKeyName: 'assume',
                                title: _actionLabel(l),
                                body: blockedOtherEmployeeExpense
                                    ? 'De outro usuário: só ele pode assumir.'
                                    : canDiscard
                                    ? ''
                                    : _legacyNonDiscardableMessage(
                                        l.type,
                                      ).trim(),
                                leftLabel: 'Descartar',
                                rightLabel: 'Assumir',
                                showLeft: canDiscard,
                                showRight: canAssume,
                                onLeft: () async {
                                  if (await _confirmDiscard(context, l)) {
                                    await _discardLegacy(l);
                                  }
                                },
                                onRight: () {
                                  if (userId != null) {
                                    _assumeLegacy(l, userId);
                                  }
                                },
                              );
                            },
                          ),
                        const SizedBox(height: 12),
                      ],

                      // ── Auto-sync state ───────────────────────────────────────────
                      _AutoSyncCard(autoSync: autoSync),
                      const SizedBox(height: 10),

                      // ── Primary action ────────────────────────────────────────────
                      FilledButton.icon(
                        onPressed: autoSync.isRunning
                            ? null
                            : () => ref
                                  .read(autoSyncCoordinatorProvider.notifier)
                                  .triggerManual(),
                        icon: autoSync.isRunning
                            ? SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: context.psCores.sobreAcao,
                                ),
                              )
                            : const Icon(Icons.sync),
                        label: Text(
                          autoSync.isRunning ? 'Enviando…' : 'Enviar agora',
                        ),
                      ),
                      const SizedBox(height: 20),

                      // ── Domain groups ─────────────────────────────────────────────
                      if (entryPhotos > 0)
                        _GroupHeader(
                          title: 'Fotos da chegada',
                          icon: Icons.photo_camera_outlined,
                          pending: entryPhotos,
                        ),
                      if (entryPhotos == 0 &&
                          part.mine.isEmpty &&
                          othersAwaiting.isEmpty &&
                          legacyAwaiting.isEmpty)
                        const Center(child: Text('Tudo enviado'))
                      else
                        for (final entry in grouped.entries)
                          _DomainGroup(
                            domain: entry.key,
                            actions: entry.value,
                            present: present,
                          ),
                    ],
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );
  }

  /// Groups actions by domain label, preserving insertion order.
  Map<String, List<SyncAction>> _groupByDomain(List<SyncAction> actions) {
    final map = <String, List<SyncAction>>{};
    for (final a in actions) {
      final domain = _domainLabel(a.type);
      map.putIfAbsent(domain, () => []).add(a);
    }
    return map;
  }
}

const _kExpenseNotConfirmed =
    'Despesa não confirmada; guardada no aparelho. Confira o relatório.';

const _kCreationNotConfirmed = 'OS não confirmada; guardada no aparelho.';

const _kRecordNotConfirmed = 'Registro não confirmado; guardado no aparelho.';

/// Fatia A — texto do cartão encalhado quando a ação não oferece "Descartar".
String _nonDiscardableMessage(String type) =>
    type == WorkOrderSyncActionTypes.create
    ? ' Esta OS não pode ser descartada: fica guardada neste aparelho até ser enviada.'
    : ' Despesas não podem ser descartadas: o lançamento fica guardado até ser enviado.';

/// Fatia A — texto do cartão legado (sem dono) quando a criação de OS não oferece "Descartar".
String _legacyNonDiscardableMessage(String type) =>
    type == WorkOrderSyncActionTypes.create
    ? ' Esta OS não pode ser descartada: toque Assumir para vinculá-la ao seu usuário.'
    : ' Despesas não podem ser descartadas: toque Assumir para vincular ao seu usuário.';

/// B-FOTO-PRESA (#1165) — foto de OS sem id remoto ainda não pode subir; ela
/// continua guardada como pendente e a tela explica o motivo sem termo técnico.
String? _pendingPhotoReason(SyncAction action) {
  if (action.type != EvidenceSyncActionTypes.workOrderPhoto) return null;
  if (action.status != SyncStatus.pending) return null;
  final workOrderId = action.payload['work_order_id'];
  if (workOrderId is String && workOrderId.trim().isNotEmpty) return null;
  return 'Aguardando a confirmação da OS para enviar a foto.';
}

/// Diz QUAL OS está no cartão (título e cliente digitados pela pessoa) e o motivo.
String _creationConflictBody(SyncAction action, String reason) {
  final os = [
    for (final key in const ['title', 'customer_name'])
      if (action.payload[key] case final String text when text.isNotEmpty) text,
  ].join(' · ');
  return os.isEmpty ? reason : '$os. $reason';
}

String? _unsentPhotoText(String? code) => switch (code) {
  photoWaitingRecord => 'Aguardando o envio dos dados desta foto.',
  photoUnclaimed =>
    'Foto gravada sem usuário. Se foi você quem tirou, toque Assumir para enviar.',
  photoOtherUser => 'Foto de outro usuário: será enviada quando ele entrar.',
  photoDiscarded => 'Envio descartado. A foto continua neste aparelho.',
  photoCheckRecord =>
    'O envio desta foto precisa ser confirmado. Toque Tentar de novo.',
  photoRecordMissing || photoUnreadable || 'LOCAL_STATUS_INVALID' =>
    'Não foi possível enviar esta foto. Ela continua neste aparelho; avise o suporte.',
  _ => null,
};

/// Uma linha por foto com envio pulado: o motivo e, quando há, a saída.
class _UnsentPhotos extends ConsumerWidget {
  const _UnsentPhotos({
    required this.tenantId,
    required this.actions,
    required this.userId,
    required this.onAssume,
    required this.onRetry,
  });

  final String tenantId;
  final List<SyncAction> actions;
  final String? userId;
  final void Function(SyncAction) onAssume;
  final void Function(SyncAction) onRetry;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    // A leitura fica dentro do futuro: armazenamento indisponível vira aviso,
    // nunca derruba a Sincronização.
    return FutureBuilder(
      future: () async {
        return ref.read(workOrderLocalStoreProvider).loadAllEvidence();
      }(),
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return const Text('Não foi possível conferir as fotos guardadas.');
        }
        final rows = <Widget>[];
        for (final item in snapshot.data ?? const []) {
          if (item.tenantId != tenantId ||
              item.uploadStatus == SyncStatus.synced) {
            continue;
          }
          final text = _unsentPhotoText(item.uploadErrorCode);
          if (text == null) continue;
          final action = photoActionFor(item, actions);
          VoidCallback? onTap;
          var label = '';
          if (action != null && action.status == SyncStatus.synced) {
            if (item.uploadErrorCode == photoUnclaimed &&
                canAssumeLegacyAction(action, userId)) {
              label = 'Assumir';
              onTap = () => onAssume(action);
            } else if (item.uploadErrorCode == photoCheckRecord &&
                isOwnedBy(action, userId)) {
              label = 'Tentar de novo';
              onTap = () => onRetry(action);
            }
          }
          rows.add(
            Card(
              key: Key('unsent-photo-${item.localId}'),
              margin: const EdgeInsets.only(bottom: 8),
              child: ListTile(
                dense: true,
                leading: const Icon(Icons.photo_outlined, size: 18),
                title: const Text(
                  'Foto da OS não enviada',
                  style: TextStyle(fontSize: PsLetra.tituloCartao),
                ),
                subtitle: Text(
                  text,
                  style: const TextStyle(fontSize: PsLetra.legenda),
                ),
                trailing: onTap == null
                    ? null
                    : TextButton(onPressed: onTap, child: Text(label)),
              ),
            ),
          );
        }
        return Column(children: rows);
      },
    );
  }
}

// ── Conflict card (resolucao manual) ─────────────────────────────────────────

// Um só cartão de decisão: serve ao conflito (Minha versão / Versão do gestor),
// ao envio encalhado (Descartar / Tentar de novo) e ao legado sem usuário
// (Descartar / Assumir).
class _ConflictCard extends StatelessWidget {
  const _ConflictCard({
    required this.action,
    required this.keyPrefix,
    required this.leftKeyName,
    required this.rightKeyName,
    required this.title,
    required this.body,
    required this.leftLabel,
    required this.rightLabel,
    required this.onLeft,
    required this.onRight,
    this.compact = false,
    this.showLeft = true,
    this.showRight = true,
  });

  final SyncAction action;
  final String keyPrefix;
  final String leftKeyName;
  final String rightKeyName;
  final String title;
  final String body;
  final String leftLabel;
  final String rightLabel;
  final bool compact;
  final bool showLeft;
  final bool showRight;
  final VoidCallback onLeft;
  final VoidCallback onRight;

  @override
  Widget build(BuildContext context) {
    final id = action.clientActionId;
    if (compact) {
      return Padding(
        key: Key('$keyPrefix-card-$id'),
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Text(title, style: Theme.of(context).textTheme.titleSmall),
            if (body.isNotEmpty)
              Text(body, style: Theme.of(context).textTheme.bodySmall),
            if (showLeft || showRight)
              Row(
                children: [
                  if (showLeft)
                    Expanded(
                      child: OutlinedButton(
                        key: Key('$keyPrefix-$leftKeyName-$id'),
                        onPressed: onLeft,
                        child: Text(leftLabel),
                      ),
                    ),
                  if (showLeft && showRight) const SizedBox(width: 8),
                  if (showRight)
                    Expanded(
                      child: FilledButton(
                        key: Key('$keyPrefix-$rightKeyName-$id'),
                        onPressed: onRight,
                        child: Text(rightLabel),
                      ),
                    ),
                ],
              ),
          ],
        ),
      );
    }
    return CampoCartaoTom(
      key: Key('$keyPrefix-card-$id'),
      tom: CampoTom.erro,
      builder: (context) => Padding(
        padding: const EdgeInsets.all(12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.warning_amber_outlined),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    title,
                    style: Theme.of(context).textTheme.titleSmall,
                  ),
                ),
              ],
            ),
            if (body.isNotEmpty) ...[
              const SizedBox(height: 4),
              Text(body, style: Theme.of(context).textTheme.bodySmall),
            ],
            if (showLeft || showRight) ...[
              const SizedBox(height: 12),
              Row(
                children: [
                  if (showLeft)
                    Expanded(
                      child: OutlinedButton(
                        key: Key('$keyPrefix-$leftKeyName-$id'),
                        onPressed: onLeft,
                        child: Text(leftLabel),
                      ),
                    ),
                  if (showLeft && showRight) const SizedBox(width: 8),
                  if (showRight)
                    Expanded(
                      child: FilledButton(
                        key: Key('$keyPrefix-$rightKeyName-$id'),
                        onPressed: onRight,
                        child: Text(rightLabel),
                      ),
                    ),
                ],
              ),
            ],
          ],
        ),
      ),
    );
  }
}

// ── Backend pending notice ───────────────────────────────────────────────────

class _BackendPendingNotice extends StatelessWidget {
  const _BackendPendingNotice();

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: context.psCores.atencaoFundo,
        border: Border.all(color: context.psCores.atencao),
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(
            Icons.info_outline,
            color: context.psCores.textoSobreEstado(context.psCores.atencao),
            size: 18,
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Envio de despesas ainda não ativado',
                  style: TextStyle(
                    fontWeight: FontWeight.w600,
                    color: context.psCores.textoSobreEstado(
                      context.psCores.atencao,
                    ),
                    fontSize: PsLetra.corpo,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  'Despesas guardadas no aparelho. Fale com a central.',
                  style: TextStyle(
                    color: context.psCores.textoSobreEstado(
                      context.psCores.atencao,
                    ),
                    fontSize: PsLetra.legenda,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

// ── Summary KPI row ──────────────────────────────────────────────────────────

class _SummaryRow extends StatelessWidget {
  const _SummaryRow({required this.counts, required this.entryPhotos});

  final SyncPresentationCounts counts;
  final int entryPhotos;

  @override
  Widget build(BuildContext context) {
    final pending = counts.pending + entryPhotos;
    final chips = <Widget>[
      if (pending > 0)
        _KpiChip(
          label: 'A enviar',
          value: pending,
          color: context.psCores.atencao,
        ),
      if (counts.synced > 0)
        _KpiChip(
          label: 'Enviados',
          value: counts.synced,
          color: context.psCores.sucesso,
        ),
      if (counts.errors > 0)
        _KpiChip(
          label: 'Erros',
          value: counts.errors,
          color: context.psCores.erro,
        ),
      if (counts.conflicts > 0)
        _KpiChip(
          label: 'Conflitos',
          value: counts.conflicts,
          color: context.psCores.erro,
        ),
    ];
    return Row(
      children: [
        for (var i = 0; i < chips.length; i++) ...[
          if (i > 0) const SizedBox(width: 8),
          chips[i],
        ],
      ],
    );
  }
}

class _KpiChip extends StatelessWidget {
  const _KpiChip({
    required this.label,
    required this.value,
    required this.color,
  });

  final String label;
  final int value;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 10),
        decoration: BoxDecoration(
          color: value > 0 ? color.withAlpha(18) : context.psCores.superficie2,
          borderRadius: BorderRadius.circular(8),
          border: Border.all(
            color: value > 0 ? color.withAlpha(80) : context.psCores.borda,
          ),
        ),
        child: Column(
          children: [
            Text(
              '$value',
              style: TextStyle(
                fontSize: PsLetra.tituloTela,
                fontWeight: FontWeight.w700,
                color: value > 0 ? color : context.psCores.textoMudo,
              ),
            ),
            Text(
              label,
              style: TextStyle(
                fontSize: PsLetra.legenda,
                color: value > 0 ? color : context.psCores.textoMudo,
              ),
              textAlign: TextAlign.center,
            ),
          ],
        ),
      ),
    );
  }
}

// ── Auto-sync card ───────────────────────────────────────────────────────────

class _AutoSyncCard extends StatelessWidget {
  const _AutoSyncCard({required this.autoSync});

  final AutoSyncState autoSync;

  @override
  Widget build(BuildContext context) {
    final lastSync = autoSync.lastSyncAt;
    final subtitle = autoSync.hasError
        ? autoSync.lastSafeError!
        : lastSync != null
        ? 'Último envio: ${_formatDate(lastSync)}'
        : 'Sem envio registrado';

    return Card(
      child: ListTile(
        leading: autoSync.isRunning
            ? const SizedBox(
                width: 22,
                height: 22,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : Icon(
                autoSync.hasError
                    ? Icons.error_outline
                    : Icons.cloud_sync_outlined,
                color: autoSync.hasError
                    ? context.psCores.erro
                    : context.psCores.textoMudo,
              ),
        title: Text(autoSync.isRunning ? 'Enviando…' : 'Envio automático'),
        subtitle: Text(
          subtitle,
          style: TextStyle(
            color: autoSync.hasError ? context.psCores.erro : null,
            fontSize: PsLetra.legenda,
          ),
        ),
        trailing: autoSync.isRunning
            ? null
            : Icon(
                Icons.check_circle_outline,
                color: autoSync.lastSyncAt != null && !autoSync.hasError
                    ? context.psCores.sucesso
                    : context.psCores.textoMudo,
                size: 20,
              ),
      ),
    );
  }

  String _formatDate(DateTime dt) => _fmtDate(dt);
}

// ── Domain group ─────────────────────────────────────────────────────────────

class _DomainGroup extends StatelessWidget {
  const _DomainGroup({
    required this.domain,
    required this.actions,
    required this.present,
  });

  final String domain;
  final List<SyncAction> actions;
  final SyncPresentation Function(SyncAction) present;

  @override
  Widget build(BuildContext context) {
    final presentations = actions.map(present).toList();
    final pending = presentations
        .where(
          (p) =>
              p == SyncPresentation.pending ||
              p == SyncPresentation.awaitingBackend,
        )
        .length;
    final failed = presentations
        .where(
          (p) => p == SyncPresentation.failed || p == SyncPresentation.stalled,
        )
        .length;
    final conflicts = presentations
        .where((p) => p == SyncPresentation.conflict)
        .length;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _GroupHeader(
          title: domain,
          icon: _domainIcon(domain),
          pending: pending,
          failed: failed,
          conflicts: conflicts,
        ),
        for (final action in actions)
          _ActionRow(action: action, presentation: present(action)),
        const SizedBox(height: 8),
      ],
    );
  }
}

/// O nome do grupo e quantos itens dele estão em cada situação.
class _GroupHeader extends StatelessWidget {
  const _GroupHeader({
    required this.title,
    required this.icon,
    this.pending = 0,
    this.failed = 0,
    this.conflicts = 0,
  });

  final String title;
  final IconData icon;
  final int pending;
  final int failed;
  final int conflicts;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      // Sem largura para tudo, as contagens descem para a linha de baixo.
      child: SizedBox(
        width: double.infinity,
        child: Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: 8,
          runSpacing: 4,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(icon, size: 16, color: context.psCores.textoMudo),
                const SizedBox(width: 6),
                Flexible(
                  child: Text(
                    title,
                    style: const TextStyle(
                      fontWeight: FontWeight.w700,
                      fontSize: PsLetra.tituloCartao,
                    ),
                  ),
                ),
              ],
            ),
            Wrap(
              spacing: 4,
              runSpacing: 4,
              children: [
                if (pending > 0)
                  _StatusPill(
                    label: '$pending a enviar',
                    color: context.psCores.atencao,
                  ),
                if (failed > 0)
                  _StatusPill(
                    label: failed == 1 ? '1 erro' : '$failed erros',
                    color: context.psCores.erro,
                  ),
                if (conflicts > 0)
                  _StatusPill(
                    label: conflicts == 1
                        ? '1 conflito'
                        : '$conflicts conflitos',
                    color: context.psCores.erro,
                  ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _StatusPill extends StatelessWidget {
  const _StatusPill({required this.label, required this.color});

  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
      decoration: BoxDecoration(
        color: context.psCores.fundoDe(color),
        borderRadius: BorderRadius.circular(4),
        border: Border.all(color: color),
      ),
      child: Text(
        label,
        style: TextStyle(
          fontSize: PsLetra.legenda,
          color: context.psCores.textoSobreFundoDe(color),
          fontWeight: FontWeight.w600,
        ),
      ),
    );
  }
}

class _ActionRow extends ConsumerWidget {
  const _ActionRow({required this.action, required this.presentation});

  final SyncAction action;
  final SyncPresentation presentation;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final processId = action.type == yardRunCreateActionType
        ? action.payload['process_id']
        : null;
    final plate = processId is String
        ? (ref.watch(yardPlatesProvider).value ?? const {})[processId]
        : null;
    final hasError =
        presentation == SyncPresentation.failed ||
        presentation == SyncPresentation.stalled ||
        presentation == SyncPresentation.conflict;
    final awaiting = presentation == SyncPresentation.awaitingBackend;
    final discarded = presentation == SyncPresentation.discarded;

    return Card(
      margin: const EdgeInsets.only(bottom: 6),
      color: hasError ? context.psCores.erroFundo : null,
      child: ListTile(
        dense: true,
        textColor: hasError && context.psCores.altoContraste
            ? context.psCores.sobreAcao
            : null,
        iconColor: hasError && context.psCores.altoContraste
            ? context.psCores.sobreAcao
            : null,
        visualDensity: VisualDensity.compact,
        leading: Icon(_statusIcon(presentation), size: 18),
        title: Text(
          plate == null
              ? _actionLabel(action)
              : '${_actionLabel(action)} · $plate',
          style: const TextStyle(fontSize: PsLetra.tituloCartao),
        ),
        subtitle: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              _formatDate(action.createdAt),
              style: const TextStyle(fontSize: PsLetra.legenda),
            ),
            if (_pendingPhotoReason(action) case final String motivo)
              Text(
                motivo,
                style: TextStyle(
                  fontSize: PsLetra.legenda,
                  color: context.psCores.textoMudo,
                ),
              ),
            if (action.lastSafeError != null && !awaiting)
              Text(
                // O texto guardado pode citar a "Versão do gestor", que esta criação não tem.
                isYardChoiceConflict(action)
                    ? yardConflictText(action)
                    : isVehicleChoiceConflict(action)
                    ? vehicleConflictText(action)
                    : isCreationWithoutServerVersion(action)
                    ? (ExpenseSyncActionTypes.supported.contains(action.type)
                          ? _kExpenseNotConfirmed
                          : _kCreationNotConfirmed)
                    : action.lastSafeError!,
                style: TextStyle(
                  fontSize: PsLetra.legenda,
                  color: hasError
                      ? context.psCores.textoSobreEstado(context.psCores.erro)
                      : (discarded
                            ? context.psCores.textoMudo
                            : context.psCores.erro),
                ),
              ),
            // B-SAN3-16 (C3-02): o não enviável nunca foi enviado; a linha mostra a causa acima, não "Tentativa N".
            if (action.retryCount > 0 &&
                !awaiting &&
                !discarded &&
                action.lastErrorCode != syncUnroutableErrorCode)
              Text(
                'Tentativa ${action.retryCount}',
                style: TextStyle(
                  fontSize: PsLetra.legenda,
                  color: hasError
                      ? context.psCores.textoSobreEstado(context.psCores.erro)
                      : context.psCores.textoMudo,
                ),
              ),
          ],
        ),
        trailing: OperationalStatusChip(
          label: _statusLabel(presentation),
          status: _toneForSync(presentation),
        ),
      ),
    );
  }

  String _formatDate(DateTime dt) => _fmtDate(dt);

  IconData _statusIcon(SyncPresentation p) => switch (p) {
    SyncPresentation.awaitingBackend => Icons.schedule,
    SyncPresentation.discarded => Icons.remove_circle_outline,
    SyncPresentation.stalled => Icons.error_outline,
    SyncPresentation.synced => Icons.check_circle_outline,
    SyncPresentation.failed => Icons.error_outline,
    SyncPresentation.conflict => Icons.warning_amber_outlined,
    SyncPresentation.syncing => Icons.sync,
    SyncPresentation.pending => Icons.schedule,
    SyncPresentation.local => Icons.storage_outlined,
  };

  String _statusLabel(SyncPresentation p) => switch (p) {
    SyncPresentation.awaitingBackend => 'A enviar',
    SyncPresentation.discarded => 'Descartado',
    SyncPresentation.stalled => 'Não enviado',
    SyncPresentation.synced => 'Enviado',
    SyncPresentation.failed => 'Não enviado',
    SyncPresentation.conflict => 'Conflito',
    SyncPresentation.syncing => 'Enviando',
    SyncPresentation.pending => 'A enviar',
    SyncPresentation.local => 'No aparelho',
  };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

String _fmtDate(DateTime dt) {
  final l = dt.toLocal();
  final dd = l.day.toString().padLeft(2, '0');
  final mm = l.month.toString().padLeft(2, '0');
  final hh = l.hour.toString().padLeft(2, '0');
  final min = l.minute.toString().padLeft(2, '0');
  return '$dd/$mm $hh:$min';
}

String _domainLabel(String actionType) => syncDomainLabel(actionType);

IconData _domainIcon(String domain) => switch (domain) {
  'Checklists' => Icons.checklist_outlined,
  'Despesas (RDV)' => Icons.receipt_long_outlined,
  'Ordens de Serviço' => Icons.engineering_outlined,
  'Estoque' => Icons.inventory_2_outlined,
  _ => Icons.sync_outlined,
};

String _actionLabel(SyncAction action) =>
    syncActionLabel(action.type, action.payload);

String _toneForSync(SyncPresentation p) => switch (p) {
  SyncPresentation.awaitingBackend => 'info',
  SyncPresentation.discarded => 'info',
  SyncPresentation.stalled => 'danger',
  SyncPresentation.synced => 'success',
  SyncPresentation.failed => 'danger',
  SyncPresentation.conflict => 'danger',
  SyncPresentation.syncing => 'info',
  SyncPresentation.pending => 'warning',
  SyncPresentation.local => 'info',
};
