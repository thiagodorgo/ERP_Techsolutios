import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../core/sync/sync_queue_repository.dart';
import '../domain/work_order_models.dart';
import '../data/field_dispatch_repository.dart';
import '../data/work_order_repository.dart';
import 'field_dispatch_decision_screen.dart';

/// Reutiliza o aceite em todas as entradas do detalhe e do atendimento.
class FieldDispatchExecutionGate extends ConsumerStatefulWidget {
  const FieldDispatchExecutionGate({
    required this.workOrderId,
    required this.child,
    super.key,
  });
  final String workOrderId;
  final Widget child;

  @override
  ConsumerState<FieldDispatchExecutionGate> createState() => _GateState();
}

class _GateState extends ConsumerState<FieldDispatchExecutionGate> {
  Future<FieldDispatchOrderBlock?>? _check;
  Object? _scope;
  bool _waitingForAcceptance = false;
  StreamSubscription<void>? _changes;

  @override
  void dispose() {
    _changes?.cancel();
    super.dispose();
  }

  Future<FieldDispatchOrderBlock?> _load(
    WorkOrderRepository orders,
    FieldDispatchRepository dispatches,
  ) async {
    await orders.load();
    final order = orders.findById(widget.workOrderId);
    final serverId = order?.serverId;
    if (serverId == null || order!.status.isFinal) return null;
    return dispatches.blockForOrder(serverId);
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(bootstrapSessionProvider).asData?.value;
    if (!canDecideFieldDispatch(session)) return widget.child;
    final dispatches = ref.watch(fieldDispatchRepositoryProvider);
    if (dispatches == null || !dispatches.hasRemote) return widget.child;
    final orders = ref.watch(workOrderRepositoryProvider);
    final scope = (orders, dispatches, widget.workOrderId);
    if (_scope != scope) {
      _scope = scope;
      _waitingForAcceptance = false;
      _check = null;
      _changes?.cancel();
      final queue = ref.read(syncQueueRepositoryProvider);
      if (queue is ObservableSyncQueue) {
        _changes = (queue as ObservableSyncQueue).changes.listen((_) {
          if (mounted && _waitingForAcceptance) {
            setState(() => _check = null);
          }
        });
      }
    }
    _check ??= _load(orders, dispatches);
    return FutureBuilder<FieldDispatchOrderBlock?>(
      future: _check,
      builder: (context, snapshot) {
        if (snapshot.connectionState != ConnectionState.done) {
          return const Scaffold(
            body: Center(child: CircularProgressIndicator()),
          );
        }
        if (snapshot.hasError) {
          return _blocked(
            icon: Icons.sync_problem,
            title: 'Não foi possível conferir o aceite',
            message: 'Atualize para continuar.',
          );
        }
        final block = snapshot.data;
        final dispatchId = block?.awaitingId;
        _waitingForAcceptance = block != null;
        if (dispatchId != null) {
          return FieldDispatchDecisionScreen(dispatchId: dispatchId);
        }
        if (block != null) {
          return _blocked(
            icon: Icons.block_outlined,
            title: 'Você não tem despacho ativo nesta OS',
            message: 'Fale com a central.',
          );
        }
        return widget.child;
      },
    );
  }

  Widget _blocked({
    required IconData icon,
    required String title,
    required String message,
  }) => Scaffold(
    appBar: AppBar(
      leading: BackButton(
        onPressed: () {
          if (context.canPop()) {
            context.pop();
          } else {
            context.go('/work-orders');
          }
        },
      ),
    ),
    body: SafeArea(
      child: EmptyState(
        icon: icon,
        title: title,
        message: message,
        action: OutlinedButton(
          onPressed: () => setState(() => _check = null),
          child: const Text('Atualizar'),
        ),
      ),
    ),
  );
}
