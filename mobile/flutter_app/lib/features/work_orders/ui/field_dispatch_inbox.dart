// B-APP-ACEITE-DESPACHO — o destaque, no alto da lista de OS, da OS que a central mandou e espera resposta.
//
// Referência aprovada: tela "lista" de app-aceite-despacho.reference.html — cartão com borda amarela, "Recebida às
// HH:MM", sem janela que abre sozinha. Três ou mais viram um bloco só ("3 OS esperando
// resposta"). Só aparece para quem pode ler E responder (`field_dispatch:read` + `field_dispatch:update`).
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/theme/ps_letra.dart';
import '../data/field_dispatch_repository.dart';
import '../domain/work_order_models.dart';
import 'field_dispatch_decision_screen.dart';

class FieldDispatchInbox extends ConsumerStatefulWidget {
  const FieldDispatchInbox({this.refreshToken = 0, super.key});

  /// Muda quando a lista é puxada para atualizar.
  final int refreshToken;

  @override
  ConsumerState<FieldDispatchInbox> createState() => _FieldDispatchInboxState();
}

class _FieldDispatchInboxState extends ConsumerState<FieldDispatchInbox> {
  Future<List<FieldDispatchInboxItem>>? _future;
  List<FieldDispatchInboxItem> _last = const [];
  bool _expanded = false;
  Timer? _timer;
  StreamSubscription<void>? _queueChanges;

  @override
  void initState() {
    super.initState();
    _timer = Timer.periodic(fieldDispatchAutoRefresh, (_) => _reload());
    final queue = ref.read(syncQueueRepositoryProvider);
    if (queue is ObservableSyncQueue) {
      _queueChanges = (queue as ObservableSyncQueue).changes.listen(
        (_) => _reload(),
      );
    }
  }

  @override
  void didUpdateWidget(covariant FieldDispatchInbox oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.refreshToken != widget.refreshToken) _reload();
  }

  @override
  void dispose() {
    _timer?.cancel();
    _queueChanges?.cancel();
    super.dispose();
  }

  void _reload() {
    if (!mounted) return;
    setState(() => _future = null);
  }

  Future<List<FieldDispatchInboxItem>> _load(
    FieldDispatchRepository repo,
  ) async {
    try {
      final items = await repo.loadInbox();
      _last = items;
      if (mounted) {
        final fetcher = ref.read(dispatchOrderFetcherProvider);
        for (final item in items) {
          if (item.workOrder != null) continue;
          unawaited(fetcher.fetch(item.dispatch.id)?.then((_) => _reload()));
        }
      }
      return items;
    } catch (_) {
      // Sem rede: fica o último destaque que o aparelho conhecia.
      return _last;
    }
  }

  @override
  Widget build(BuildContext context) {
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (v) => v, orElse: () => null);
    if (session == null) return const SizedBox.shrink();
    final allowed = canDecideFieldDispatch(session);
    final repo = ref.watch(fieldDispatchRepositoryProvider);
    if (!allowed || repo == null || !repo.hasRemote) {
      return const SizedBox.shrink();
    }
    _future ??= _load(repo);
    return FutureBuilder<List<FieldDispatchInboxItem>>(
      future: _future,
      initialData: _last,
      builder: (context, snapshot) {
        final items = snapshot.data ?? const <FieldDispatchInboxItem>[];
        if (items.isEmpty) return const SizedBox.shrink();
        if (items.length >= 3 && !_expanded) {
          return Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
            child: _InboxCard(
              key: const Key('dispatch-inbox-block'),
              title: '${items.length} OS esperando resposta',
              subtitle: 'OS recebidas',
              pill: null,
              onTap: () => setState(() => _expanded = true),
            ),
          );
        }
        return Padding(
          padding: const EdgeInsets.fromLTRB(16, 10, 16, 0),
          child: Column(
            children: [
              for (final item in items) ...[
                _InboxCard(
                  key: Key('dispatch-inbox-${item.dispatch.id}'),
                  title: _title(item),
                  subtitle: _subtitle(item),
                  pill: statePill(item.state),
                  onTap: () =>
                      context.push('/received-work-orders/${item.dispatch.id}'),
                ),
                const SizedBox(height: 8),
              ],
            ],
          ),
        );
      },
    );
  }

  String _title(FieldDispatchInboxItem item) {
    final order = item.workOrder;
    if (order == null) return 'OS recebida da central';
    return '${order.code} · ${order.serviceType?.label ?? order.title}';
  }

  String _subtitle(FieldDispatchInboxItem item) {
    final at = item.dispatch.createdAt.toLocal();
    final hhmm =
        '${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';
    final order = item.workOrder;
    if (order != null) {
      final due = order.slaDueAt?.toLocal();
      return [
        order.customerName,
        order.serviceAddress,
        if (due != null)
          'Prazo: até ${due.hour.toString().padLeft(2, '0')}:${due.minute.toString().padLeft(2, '0')}',
      ].where((value) => value.trim().isNotEmpty).join(' · ');
    }
    return 'Recebida às $hhmm';
  }
}

class _InboxCard extends StatelessWidget {
  const _InboxCard({
    required this.title,
    required this.subtitle,
    required this.pill,
    required this.onTap,
    super.key,
  });

  final String title;
  final String subtitle;
  final (String, DispatchTone)? pill;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final cs = Theme.of(context).colorScheme;
    return Material(
      color: cs.surface,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: Container(
          constraints: const BoxConstraints(minHeight: 56),
          padding: const EdgeInsets.fromLTRB(14, 12, 10, 12),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: context.psCores.atencao, width: 1.5),
          ),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      title,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: PsLetra.tituloCartao,
                        fontWeight: FontWeight.w700,
                        color: cs.onSurface,
                      ),
                    ),
                    const SizedBox(height: 3),
                    Text(
                      subtitle,
                      style: TextStyle(
                        fontSize: PsLetra.rotulo,
                        color: cs.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              if (pill != null) ...[
                const SizedBox(width: 8),
                DispatchPill(label: pill!.$1, tone: pill!.$2),
              ],
              Icon(Icons.chevron_right, color: cs.onSurfaceVariant),
            ],
          ),
        ),
      ),
    );
  }
}
