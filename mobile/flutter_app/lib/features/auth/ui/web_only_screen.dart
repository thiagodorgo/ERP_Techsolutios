import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/auth/auth_notifier.dart';
import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/connectivity_repository.dart';
import '../../../core/sync/auto_sync_coordinator.dart';
import '../../../core/sync/sync_models.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../core/sync/sync_user_scope.dart';
import '../../../shared/theme/ps_cores.dart';

/// O que esta pessoa ainda tem no aparelho para enviar, na organização atual.
final webOnlyPendingProvider = FutureProvider.autoDispose<List<SyncAction>>((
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
  final all = await queue.actionsForTenant(session.activeTenant.tenantId);
  return partitionByUser(all, userId).mine
      .where(
        (a) => a.status != SyncStatus.synced && a.status != SyncStatus.local,
      )
      .toList(growable: false);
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

  @override
  Widget build(BuildContext context) {
    final pending = ref.watch(webOnlyPendingProvider).value;
    final sending = ref.watch(autoSyncCoordinatorProvider).isRunning;
    final offline = ref.watch(networkStatusProvider) == NetworkStatus.offline;
    final reasons = <String>{
      for (final a in pending ?? const <SyncAction>[])
        if (a.lastSafeError case final String reason) reason,
    };
    final cores = context.psCores;

    // Sem a barra de abas do técnico: daqui só se envia e se sai.
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(24),
          children: [
            const SizedBox(height: 48),
            Icon(Icons.computer_outlined, size: 56, color: cores.acao),
            const SizedBox(height: 16),
            Text(
              'Seu perfil usa o sistema pela web',
              textAlign: TextAlign.center,
              style: TextStyle(
                fontSize: 20,
                fontWeight: FontWeight.w800,
                color: cores.texto,
              ),
            ),
            const SizedBox(height: 8),
            Text(
              'Entre pelo computador. Este aplicativo é do técnico de campo.',
              textAlign: TextAlign.center,
              style: TextStyle(color: cores.textoMudo),
            ),
            const SizedBox(height: 24),
            if (pending != null)
              Text(
                switch (pending.length) {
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
