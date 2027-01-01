import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/bootstrap/app_entry_provider.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../core/sync/sync_user_scope.dart';
import '../../../core/sync/unsent_provider.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../checklists/data/checklist_repository.dart';
import '../../checklists/data/yard_entry_photo_upload.dart';
import '../../work_orders/data/work_order_repository.dart';
import '../../../shared/theme/ps_letra.dart';

/// O que esta pessoa ainda tem no aparelho para enviar, na organização atual:
/// as ações da fila e as fotos cujo arquivo ainda não subiu (essas não têm ação
/// própria depois que os dados foram enviados).
final webOnlyPendingProvider =
    FutureProvider.autoDispose<({List<SyncAction> actions, int photos})>((
      ref,
    ) async {
      final userId = ref.watch(currentSyncUserIdProvider);
      final session = (await ref.watch(bootstrapSessionProvider.future));
      final queue = ref.watch(syncQueueRepositoryProvider);
      if (queue case final ObservableSyncQueue observable) {
        final changes = observable.changes.listen((_) => ref.invalidateSelf());
        ref.onDispose(changes.cancel);
      }
      // Uma passada terminou: relê a fila.
      ref.watch(autoSyncCoordinatorProvider);
      final tenantId = session.activeTenant.tenantId;
      final all = await queue.actionsForTenant(tenantId);
      final actions = partitionByUser(all, userId).mine
          .where(
            (a) =>
                a.status != SyncStatus.synced && a.status != SyncStatus.local,
          )
          .toList(growable: false);

      // Foto da OS com a ação de dados ainda na fila já está contada na ação.
      final queued = {
        for (final a in all)
          if (a.status != SyncStatus.synced) a.clientActionId,
      };
      var photos = 0;
      final evidence = await ref
          .read(workOrderLocalStoreProvider)
          .loadAllEvidence();
      for (final item in evidence) {
        if (item.tenantId == tenantId &&
            item.localBlobRef != null &&
            item.uploadStatus != SyncStatus.synced &&
            !queued.contains(item.localId) &&
            countWorkOrderPhotoForUser(item, all, userId)) {
          photos++;
        }
      }
      // Foto da vistoria: mesma conta, pela ação que a anexou.
      final queuedAttachments = {
        for (final a in all)
          if (a.status != SyncStatus.synced)
            if (a.payload['local_att_id'] case final String id) id,
      };
      final checklists = ref.read(checklistLocalStoreProvider);
      for (final att in await checklists.loadAttachmentsPendingUpload()) {
        if (queuedAttachments.contains(att.localId)) continue;
        final run = await checklists.loadRun(att.runId);
        if (run != null &&
            run.tenantId == tenantId &&
            countChecklistPhotoForUser(att, run, all, userId)) {
          photos++;
        }
      }
      // As fotos da entrada do pátio têm fila própria.
      final entryPhotos = ref.watch(yardEntryPhotoServiceProvider);
      final photoChanges = entryPhotos.changes.listen(
        (_) => ref.invalidateSelf(),
      );
      ref.onDispose(photoChanges.cancel);
      photos += await entryPhotos.pendingCount(tenantId);
      photos += await ref.watch(unsentRepairPhotosProvider(tenantId).future);
      return (actions: actions, photos: photos);
    }, retry: (_, _) => null);

/// B-APP-SO-CAMPO: a única tela de quem usa o sistema pela web. Envia sozinha o
/// que ficou no aparelho, mostra o que falta e deixa sair. Nada é apagado.
class WebOnlyScreen extends ConsumerStatefulWidget {
  const WebOnlyScreen({super.key});

  @override
  ConsumerState<WebOnlyScreen> createState() => _WebOnlyScreenState();
}

class _WebOnlyScreenState extends ConsumerState<WebOnlyScreen> {
  @override
  void initState() {
    super.initState();
    unawaited(Future<void>(_send));
  }

  Future<void> _send() async {
    if (!mounted) return;
    if (ref.read(networkStatusProvider) == NetworkStatus.offline) return;
    try {
      // A passada só roda com o bootstrap lido.
      await ref.read(bootstrapSessionProvider.future);
    } catch (_) {
      return;
    }
    if (!mounted) return;
    await ref.read(autoSyncCoordinatorProvider.notifier).triggerManual();
    if (mounted) ref.invalidate(webOnlyPendingProvider);
  }

  void _retry() {
    ref.invalidate(bootstrapSessionProvider);
    ref.invalidate(appEntryProvider);
  }

  @override
  Widget build(BuildContext context) {
    final pending = ref.watch(webOnlyPendingProvider).value;
    final sending = ref.watch(autoSyncCoordinatorProvider).isRunning;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final reasons = <String>{
      for (final a in pending?.actions ?? const <SyncAction>[])
        if (a.lastSafeError case final String reason) reason,
    };
    final cores = context.psCores;
    final bootstrap = ref.watch(bootstrapSessionProvider);
    // O servidor não respondeu: não é recusa, e a pessoa precisa poder tentar.
    final semResposta =
        ref.watch(appEntryProvider).value?.allowed == null &&
        bootstrap.hasError;
    // Sem resposta e sem nada guardado, só resta tentar de novo ou sair.
    final temEnvio =
        !semResposta ||
        (pending != null && pending.actions.length + pending.photos > 0);
    final webOnly = !semResposta && ref.watch(appWebOnlyProvider);

    // Sem a barra de abas do técnico: daqui só se envia e se sai.
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(24),
          children: [
            const SizedBox(height: 48),
            Icon(
              semResposta ? Icons.cloud_off_outlined : Icons.computer_outlined,
              size: 56,
              color: semResposta ? cores.erro : cores.acao,
            ),
            const SizedBox(height: 16),
            Text(
              semResposta
                  ? 'Erro ao carregar sistema'
                  : webOnly
                  ? 'Seu perfil usa o sistema pela web'
                  : 'Nenhuma tela inicial disponível',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: PsLetra.tituloTela,
                fontWeight: FontWeight.w800,
                color: cores.texto,
              ),
            ),
            const SizedBox(height: 8),
            Text(
              semResposta
                  ? 'Verifique sua conexão e tente novamente.'
                  : webOnly
                  ? 'Entre pelo computador. Este aplicativo é do técnico de campo.'
                  : 'Você pode enviar o trabalho guardado neste aparelho.',
              textAlign: TextAlign.center,
              style: TextStyle(color: cores.textoMudo),
            ),
            const SizedBox(height: 24),
            if (semResposta) ...[
              FilledButton.icon(
                key: const Key('web-only-retry'),
                onPressed: bootstrap.isLoading ? null : _retry,
                icon: const Icon(Icons.refresh),
                label: const Text('Tentar novamente'),
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                ),
              ),
              const SizedBox(height: 12),
            ],
            if (pending != null && temEnvio)
              Text(
                switch (pending.actions.length + pending.photos) {
                  0 => 'Nada a enviar',
                  1 => '1 item ainda a enviar',
                  final n => '$n itens ainda a enviar',
                },
                key: const Key('web-only-pending'),
                textAlign: TextAlign.center,
                style: TextStyle(
                  fontWeight: FontWeight.w700,
                  color: cores.texto,
                ),
              ),
            for (final reason in reasons) ...[
              const SizedBox(height: 8),
              Text(
                reason,
                textAlign: TextAlign.center,
                style: TextStyle(color: cores.erro),
              ),
            ],
            if (temEnvio) ...[
              const SizedBox(height: 16),
              FilledButton.icon(
                key: const Key('web-only-send'),
                onPressed: sending || offline ? null : _send,
                icon: const Icon(Icons.sync),
                label: Text(sending ? 'Enviando…' : 'Enviar agora'),
                style: FilledButton.styleFrom(
                  minimumSize: const Size.fromHeight(48),
                ),
              ),
            ],
            if (offline) ...[
              const SizedBox(height: 8),
              Text(
                'Sem conexão. O que falta continua guardado no aparelho.',
                textAlign: TextAlign.center,
                style: TextStyle(color: cores.textoMudo),
              ),
            ],
            const SizedBox(height: 12),
            OutlinedButton.icon(
              key: const Key('web-only-logout'),
              onPressed: () => ref.read(authStateProvider.notifier).logout(),
              icon: const Icon(Icons.logout),
              label: const Text('Sair'),
              style: OutlinedButton.styleFrom(
                minimumSize: const Size.fromHeight(48),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
