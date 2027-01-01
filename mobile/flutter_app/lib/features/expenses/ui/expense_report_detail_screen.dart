import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/bootstrap/bootstrap_repository.dart';
import '../../../core/permissions/permission_resolver.dart';
import '../../../core/sync/sync_providers.dart';
import '../../../shared/theme/ps_cores.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../../../shared/ui/ps_componentes.dart';
import '../data/expense_repository.dart';
import '../domain/expense_models.dart';
import '../services/expense_policy_evaluator.dart';
import '../services/expense_totals_calculator.dart';

class ExpenseReportDetailScreen extends ConsumerWidget {
  const ExpenseReportDetailScreen({required this.reportId, super.key});

  final String reportId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final repository = ref.watch(expenseRepositoryProvider);
    ref.watch(expenseSituationRefreshProvider);
    final session = ref
        .watch(bootstrapSessionProvider)
        .maybeWhen(data: (value) => value, orElse: () => null);

    // A tela acompanha o que muda no aparelho enquanto está aberta (retirada, situação lida).
    return ListenableBuilder(
      listenable: repository,
      builder: (context, _) => FutureBuilder<void>(
        future: repository.load(),
        builder: (context, snapshot) {
          final report = _findReport(repository.reports, reportId);

          if (report == null) {
            return const ErpScaffold(
              title: 'Prestação de Contas',
              body: Center(
                child: SingleChildScrollView(
                  child: PsEmptyState(
                    message: null,
                    icon: Icons.search_off_outlined,
                    title: 'Prestação de Contas não encontrada',
                  ),
                ),
              ),
            );
          }

          final totals = const ExpenseTotalsCalculator().calculate(report);
          final violations = const ExpensePolicyEvaluator().evaluate(
            report: report,
            policy: repository.activePolicy,
          );
          final canSubmit = const PermissionResolver().has(
            session?.permissions ?? const PermissionSet(<String>{}),
            'expense_report:submit',
          );

          return ErpScaffold(
            title: report.title,
            body: ListView(
              padding: const EdgeInsets.all(16),
              children: [
                // Status + totals header
                _TotalsHeader(report: report, totals: totals),
                _ReviewNotice(report: report),
                const SizedBox(height: 8),
                Text('Itens', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                if (report.activeItems.isEmpty)
                  PsEmptyState(
                    message: null,
                    icon: Icons.add_card_outlined,
                    title: 'Sem itens',
                  ),
                for (final item in report.activeItems)
                  _ExpenseItemCard(
                    key: ValueKey(item.localId),
                    item: item,
                    violations: violations
                        .where((v) => v.itemLocalId == item.localId)
                        .toList(),
                    onTap: () => context.go(
                      '/expenses/$reportId/items/${item.localId}/receipts',
                    ),
                    onWithdraw: repository.canWithdrawFrom(report)
                        ? () => _withdraw(context, repository, item)
                        : null,
                  ),
                if (report.items.any((item) => item.isWithdrawn))
                  _WithdrawnItems(report: report),
                if (report.status.isEditable) ...[
                  const SizedBox(height: 12),
                  FilledButton.icon(
                    onPressed: () =>
                        context.go('/expenses/$reportId/items/new'),
                    icon: const Icon(Icons.add),
                    label: const Text('Adicionar item'),
                  ),
                  if (report.activeItems.isEmpty) ...[
                    const SizedBox(height: 8),
                    Text(
                      report.status == ExpenseReportStatus.returned
                          ? 'Adicione um gasto para poder reenviar.'
                          : 'Adicione um gasto para poder enviar.',
                      textAlign: TextAlign.center,
                      style: Theme.of(context).textTheme.bodySmall,
                    ),
                  ],
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    onPressed: canSubmit && report.activeItems.isNotEmpty
                        ? () => context.go('/expenses/$reportId/submit')
                        : null,
                    icon: const Icon(Icons.send_outlined),
                    label: Text(
                      report.status == ExpenseReportStatus.returned
                          ? 'Corrigir e reenviar'
                          : 'Revisar e enviar',
                    ),
                  ),
                ],
              ],
            ),
          );
        },
      ),
    );
  }

  Future<void> _withdraw(
    BuildContext context,
    LocalExpenseRepository repository,
    ExpenseItem item,
  ) async {
    final messenger = ScaffoldMessenger.of(context);
    if (item.serverId == null) {
      messenger.showSnackBar(
        const SnackBar(
          content: Text(
            'Este gasto ainda não chegou ao servidor. Sincronize e tente de novo.',
          ),
        ),
      );
      return;
    }
    final reason = await showDialog<String>(
      context: context,
      builder: (_) => _WithdrawDialog(item: item),
    );
    if (reason == null) return;
    try {
      await repository.withdrawItem(
        reportId: reportId,
        itemId: item.localId,
        reason: reason,
      );
      messenger.showSnackBar(
        const SnackBar(
          content: Text(
            'Gasto retirado. Se precisar, lance de novo com os dados certos.',
          ),
        ),
      );
    } on StateError {
      messenger.showSnackBar(
        const SnackBar(
          content: Text('Este relatório não está mais aberto para correção.'),
        ),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// Retirada de gasto do relatório devolvido
// ---------------------------------------------------------------------------

class _WithdrawDialog extends StatefulWidget {
  const _WithdrawDialog({required this.item});

  final ExpenseItem item;

  @override
  State<_WithdrawDialog> createState() => _WithdrawDialogState();
}

class _WithdrawDialogState extends State<_WithdrawDialog> {
  final _reason = TextEditingController();

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Retirar gasto'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              '${expenseCategoryLabel(widget.item.categoryId)}'
              ' · ${formatCurrency(widget.item.amount)}',
            ),
            const SizedBox(height: 8),
            const Text(
              'O gasto sai do total e continua registrado, com o comprovante. '
              'Para corrigir, lance de novo com os dados certos.',
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _reason,
              autofocus: true,
              maxLength: 500,
              minLines: 1,
              maxLines: 3,
              decoration: const InputDecoration(
                labelText: 'Motivo (obrigatório)',
              ),
              onChanged: (_) => setState(() {}),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Voltar'),
        ),
        FilledButton(
          onPressed: _reason.text.trim().isEmpty
              ? null
              : () => Navigator.of(context).pop(_reason.text.trim()),
          child: const Text('Retirar gasto'),
        ),
      ],
    );
  }
}

class _WithdrawnItems extends StatelessWidget {
  const _WithdrawnItems({required this.report});

  final ExpenseReport report;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 12),
        Text(
          'Retirados, fora do total',
          style: Theme.of(context).textTheme.titleMedium,
        ),
        const SizedBox(height: 8),
        for (final item in report.items)
          if (item.withdrawnAt?.toLocal() case final at?)
            Card(
              child: ListTile(
                leading: const Icon(Icons.remove_circle_outline),
                title: Text(
                  formatCurrency(item.amount),
                  style: const TextStyle(
                    decoration: TextDecoration.lineThrough,
                  ),
                ),
                subtitle: Text(
                  '${expenseCategoryLabel(item.categoryId)}'
                  ' · retirado em ${_two(at.day)}/${_two(at.month)}'
                  '\n${item.withdrawalReason ?? 'Sem motivo informado.'}',
                ),
              ),
            ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// Situação no servidor
// ---------------------------------------------------------------------------

class _ReviewNotice extends StatelessWidget {
  const _ReviewNotice({required this.report});

  final ExpenseReport report;

  @override
  Widget build(BuildContext context) {
    final checkedAt = report.statusCheckedAt?.toLocal();
    final reason = report.reviewReason ?? 'Sem motivo informado.';
    final notice = switch (report.status) {
      ExpenseReportStatus.submitted || ExpenseReportStatus.underReview => (
        Icons.hourglass_empty,
        'Aguardando a aprovação do gestor',
        null,
      ),
      ExpenseReportStatus.returned => (
        Icons.assignment_return_outlined,
        'Devolvido para correção',
        reason,
      ),
      ExpenseReportStatus.rejected => (
        Icons.block_outlined,
        'Recusado, sem reembolso',
        reason,
      ),
      _ => null,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (notice case (final icon, final title, final message))
          Card(
            child: ListTile(
              leading: Icon(
                icon,
                color: report.status == ExpenseReportStatus.rejected
                    ? context.psCores.erro
                    : Theme.of(context).colorScheme.primary,
              ),
              title: Text(title),
              subtitle: message == null ? null : Text(message),
            ),
          ),
        if (checkedAt != null)
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 8, 4, 0),
            child: Text(
              'Situação conferida em ${_two(checkedAt.day)}/${_two(checkedAt.month)}'
              ' às ${_two(checkedAt.hour)}:${_two(checkedAt.minute)}',
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
      ],
    );
  }
}

String _two(int value) => value.toString().padLeft(2, '0');

// ---------------------------------------------------------------------------
// Totals header
// ---------------------------------------------------------------------------

class _TotalsHeader extends StatelessWidget {
  const _TotalsHeader({required this.report, required this.totals});

  final ExpenseReport report;
  final ExpenseTotals totals;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: _AmountCell(
                    label: 'Total',
                    value: formatCurrency(totals.total),
                  ),
                ),
                Flexible(
                  child: Align(
                    alignment: Alignment.centerRight,
                    child: OperationalStatusChip(
                      label: report.status.label,
                      status: report.status.statusTone,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Row(
              children: [
                Expanded(
                  child: _AmountCell(
                    label: 'Adiantamento',
                    value: formatCurrency(totals.advance),
                  ),
                ),
                Expanded(
                  child: _AmountCell(
                    label: settlementLabel(totals),
                    value: formatCurrency(totals.difference),
                    highlight: totals.kind == ExpenseSettlementKind.receivable
                        ? context.psCores.sucesso
                        : totals.kind == ExpenseSettlementKind.refundable
                        ? context.psCores.erro
                        : null,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _AmountCell extends StatelessWidget {
  const _AmountCell({required this.label, required this.value, this.highlight});

  final String label;
  final String value;
  final Color? highlight;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: Theme.of(context).textTheme.labelSmall),
        Text(
          value,
          style: Theme.of(context).textTheme.titleSmall?.copyWith(
            color: highlight,
            fontWeight: FontWeight.w700,
          ),
        ),
      ],
    );
  }
}

// ---------------------------------------------------------------------------
// Item card with inline policy tags
// ---------------------------------------------------------------------------

class _ExpenseItemCard extends StatelessWidget {
  const _ExpenseItemCard({
    required this.item,
    required this.violations,
    required this.onTap,
    this.onWithdraw,
    super.key,
  });

  final ExpenseItem item;
  final List<PolicyViolation> violations;
  final VoidCallback onTap;
  final VoidCallback? onWithdraw;

  @override
  Widget build(BuildContext context) {
    final hasBlocking = violations.any(
      (v) => v.severity == PolicyViolationSeverity.blocking,
    );

    return Card(
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(8),
        child: Padding(
          padding: const EdgeInsets.all(12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(
                    Icons.payments_outlined,
                    color: hasBlocking
                        ? context.psCores.erro
                        : Theme.of(context).colorScheme.primary,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Wrap(
                          spacing: 6,
                          runSpacing: 4,
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text(
                              formatCurrency(item.amount),
                              style: Theme.of(context).textTheme.titleSmall
                                  ?.copyWith(fontWeight: FontWeight.w700),
                            ),
                            for (final code
                                in violations.map((v) => v.code).toSet())
                              _PolicyTag(
                                label: _violationLabel(code),
                                status:
                                    violations.any(
                                      (v) =>
                                          v.code == code &&
                                          v.severity ==
                                              PolicyViolationSeverity.blocking,
                                    )
                                    ? 'danger'
                                    : 'warning',
                                icon: Icons.warning_amber_outlined,
                              ),
                          ],
                        ),
                        Text(
                          '${expenseCategoryLabel(item.categoryId)}'
                          '${item.vendorName != null ? ' · ${item.vendorName}' : ''}',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                      ],
                    ),
                  ),
                  const Icon(Icons.chevron_right, size: 18),
                ],
              ),
              if (onWithdraw != null)
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton.icon(
                    onPressed: onWithdraw,
                    icon: const Icon(Icons.remove_circle_outline),
                    label: const Text('Retirar gasto'),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }

  String _violationLabel(String code) => switch (code) {
    'category_limit_exceeded' => 'Acima do limite',
    'receipt_required' => 'Falta recibo',
    _ => 'Conferir este gasto',
  };
}

class _PolicyTag extends StatelessWidget {
  const _PolicyTag({
    required this.label,
    required this.status,
    required this.icon,
  });

  final String label;
  final String status;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return OperationalStatusChip(label: label, status: status);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

ExpenseReport? _findReport(List<ExpenseReport> reports, String reportId) {
  for (final report in reports) {
    if (report.localId == reportId) return report;
  }
  return null;
}
