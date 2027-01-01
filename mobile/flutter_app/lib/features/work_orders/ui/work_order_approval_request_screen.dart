import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/network/api_error.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../core/sync/sync_models.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/mobile_kit.dart';
import '../data/work_order_repository.dart';
import '../domain/work_order_models.dart';

class WorkOrderApprovalRequestScreen extends ConsumerStatefulWidget {
  const WorkOrderApprovalRequestScreen({required this.workOrderId, super.key});

  final String workOrderId;

  @override
  ConsumerState<WorkOrderApprovalRequestScreen> createState() =>
      _WorkOrderApprovalRequestScreenState();
}

class _WorkOrderApprovalRequestScreenState
    extends ConsumerState<WorkOrderApprovalRequestScreen> {
  final _reasonController = TextEditingController();
  final _impactController = TextEditingController();
  String _urgency = 'normal';
  bool _isLoading = false;
  String? _safeError;
  bool _submitted = false;

  @override
  void dispose() {
    _reasonController.dispose();
    _impactController.dispose();
    super.dispose();
  }

  bool _allowPop = false;

  Future<void> _leave() async {
    if (_isLoading) return;
    final dirty =
        _reasonController.text.isNotEmpty ||
        _impactController.text.isNotEmpty ||
        _urgency != 'normal';
    if (dirty) {
      final discard = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Descartar o que foi escrito?'),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(context, false),
              child: const Text('Continuar escrevendo'),
            ),
            TextButton(
              onPressed: () => Navigator.pop(context, true),
              child: const Text('Descartar'),
            ),
          ],
        ),
      );
      if (discard != true || !mounted) return;
    }
    if (!mounted) return;
    setState(() => _allowPop = true);
    await WidgetsBinding.instance.endOfFrame;
    if (!mounted) return;
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/work-orders/${widget.workOrderId}');
    }
  }

  Widget _formScaffold(Widget body) => PopScope(
    canPop: _allowPop,
    onPopInvokedWithResult: (didPop, result) {
      if (!didPop) _leave();
    },
    child: ErpScaffold(
      showAppBar: false,
      body: Column(
        children: [
          MobileScreenHeader(title: 'Solicitar aprovação', onBack: _leave),
          Expanded(child: body),
        ],
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (v) => v, orElse: () => null);
    final repo = ref.watch(workOrderRepositoryProvider);

    final canUpdate = session == null
        ? false
        : const PermissionResolver().has(
            session.permissions,
            'work_orders:update',
          );

    if (!canUpdate) {
      return ErpScaffold(
        title: 'Solicitar Aprovação',
        body: const PermissionBlockedState(
          title: 'Ação não permitida',
          message: 'Fale com o administrador da sua organização.',
        ),
      );
    }

    if (_submitted) {
      return ErpScaffold(
        title: 'Aprovação Solicitada',
        body: EmptyState(
          icon: Icons.check_circle_outline,
          title: 'Pedido guardado',
          message: 'A enviar',
          action: FilledButton(
            onPressed: () => context.go('/work-orders/${widget.workOrderId}'),
            child: const Text('Voltar para a OS'),
          ),
        ),
      );
    }

    return FutureBuilder<void>(
      future: repo.load(),
      builder: (context, _) {
        final wo = repo.findById(widget.workOrderId);

        if (wo == null) {
          return ErpScaffold(
            title: 'Solicitar Aprovação',
            body: const ErrorState(message: 'Ordem de serviço não encontrada.'),
          );
        }

        return _formScaffold(
          ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Card(
                child: Padding(
                  padding: const EdgeInsets.all(12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        wo.title,
                        style: Theme.of(context).textTheme.titleMedium,
                      ),
                      Text(wo.customerName),
                      OperationalStatusChip(
                        label: wo.status.label,
                        status: wo.status.statusTone,
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: 16),
              if (_safeError != null) ...[
                SyncStatusBanner(
                  status: SyncStatus.failed,
                  message: _safeError!,
                ),
                const SizedBox(height: 12),
              ],
              TextField(
                controller: _reasonController,
                maxLines: 3,
                decoration: const InputDecoration(
                  labelText: 'Motivo *',

                  border: OutlineInputBorder(),
                ),
                enabled: !_isLoading,
              ),
              const SizedBox(height: 12),
              TextField(
                controller: _impactController,
                maxLines: 2,
                decoration: const InputDecoration(
                  labelText: 'Impacto operacional',

                  border: OutlineInputBorder(),
                ),
                enabled: !_isLoading,
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                initialValue: _urgency,
                decoration: const InputDecoration(
                  labelText: 'Urgência',
                  border: OutlineInputBorder(),
                ),
                items: const [
                  DropdownMenuItem(value: 'low', child: Text('Baixa')),
                  DropdownMenuItem(value: 'normal', child: Text('Normal')),
                  DropdownMenuItem(value: 'high', child: Text('Alta')),
                  DropdownMenuItem(value: 'critical', child: Text('Crítica')),
                ],
                onChanged: _isLoading
                    ? null
                    : (v) => setState(() => _urgency = v ?? 'normal'),
              ),
              const SizedBox(height: 16),
              FilledButton.icon(
                onPressed: _isLoading ? null : () => _doSubmit(repo),
                icon: _isLoading
                    ? const SizedBox(
                        width: 18,
                        height: 18,
                        child: CircularProgressIndicator.adaptive(
                          strokeWidth: 2,
                        ),
                      )
                    : const Icon(Icons.send_outlined),
                label: const Text('Enviar solicitação'),
              ),
            ],
          ),
        );
      },
    );
  }

  Future<void> _doSubmit(WorkOrderRepository repo) async {
    final reason = _reasonController.text.trim();
    if (reason.isEmpty) {
      setState(() => _safeError = 'O motivo é obrigatório.');
      return;
    }

    setState(() {
      _isLoading = true;
      _safeError = null;
    });

    try {
      await repo.createApprovalRequest(
        localId: widget.workOrderId,
        reason: reason,
        impact: _impactController.text.trim(),
        urgency: _urgency,
      );
      if (mounted) setState(() => _submitted = true);
    } on ArgumentError {
      setState(() => _safeError = 'O motivo é obrigatório.');
    } on ApiError catch (e) {
      setState(() => _safeError = e.safeMessage);
    } catch (_) {
      setState(
        () => _safeError =
            'Não foi possível registrar a solicitação. Tente novamente.',
      );
    } finally {
      if (mounted) setState(() => _isLoading = false);
    }
  }
}
