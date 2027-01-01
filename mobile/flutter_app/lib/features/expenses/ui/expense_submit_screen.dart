import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/network/connectivity_repository.dart';
import '../../../shared/ui/erp_components.dart';
import '../../../shared/ui/erp_scaffold.dart';
import '../data/expense_repository.dart';
import '../domain/expense_models.dart';
import '../services/expense_policy_evaluator.dart';
import '../services/expense_totals_calculator.dart';

class ExpenseSubmitScreen extends ConsumerWidget {
  const ExpenseSubmitScreen({required this.reportId, super.key});

  final String reportId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final repository = ref.watch(expenseRepositoryProvider);
    return FutureBuilder<void>(
      future: repository.load(),
      builder: (context, snapshot) {
        final report = repository.findReport(reportId);
        if (report == null) {
          return const ErpScaffold(
            title: 'Revisar e enviar',
            body: ErrorState(
              message: 'Prestação não encontrada. Volte para Finanças.',
            ),
          );
        }
        final totals = const ExpenseTotalsCalculator().calculate(report);
        final violations = const ExpensePolicyEvaluator().evaluate(
          report: report,
          policy: repository.activePolicy,
        );
        // Preserve the original checklist predicates, including warning-level
        // receipt/limit findings. Presentation only removes successful rows.
        final checks = <_MissingCheck>[
          if (report.title.trim().isEmpty)
            _MissingCheck('Falta título', '/expenses/$reportId'),
          if (report.activeItems.isEmpty)
            _MissingCheck('Adicione um item', '/expenses/$reportId/items/new'),
          for (final violation in violations)
            if (violation.code == 'receipt_required' ||
                violation.code == 'category_limit_exceeded' ||
                violation.severity == PolicyViolationSeverity.blocking)
              _MissingCheck(
                '${switch (violation.code) {
                  'receipt_required' => 'Falta recibo',
                  'category_limit_exceeded' => 'Acima do limite',
                  _ => 'Conferir este gasto',
                }} · ${_itemLabel(report, violation.itemLocalId)}',
                '/expenses/$reportId/items/${violation.itemLocalId}/receipts',
              ),
          if (!report.status.isEditable)
            _MissingCheck('Prestação já enviada', '/expenses/$reportId'),
        ];
        return ErpScaffold(
          title: 'Revisar e enviar',
          body: SingleChildScrollView(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text('Total', style: Theme.of(context).textTheme.labelSmall),
                Text(
                  formatCurrency(totals.total),
                  style: Theme.of(context).textTheme.headlineSmall,
                ),
                if (checks.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(
                    '${checks.length} ${checks.length == 1 ? 'pendência' : 'pendências'}',
                  ),
                  Card(
                    child: Column(
                      children: [
                        for (final check in checks)
                          ListTile(
                            leading: const Icon(Icons.error_outline),
                            title: Text(check.label),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: () => context.go(check.path),
                          ),
                      ],
                    ),
                  ),
                ],
                const SizedBox(height: 12),
                FilledButton.icon(
                  onPressed: checks.isNotEmpty
                      ? null
                      : () async {
                          final offline =
                              ref.read(networkStatusProvider) ==
                              NetworkStatus.offline;
                          await ref
                              .read(expenseRepositoryProvider)
                              .submitReport(reportId);
                          if (context.mounted) {
                            context.go('/expenses/$reportId');
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  offline
                                      ? 'Guardado. Vai quando a internet voltar.'
                                      : 'Enviado para aprovação',
                                ),
                              ),
                            );
                          }
                        },
                  icon: const Icon(Icons.send_outlined),
                  label: const Text('Enviar para aprovação'),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  String _itemLabel(ExpenseReport report, String? id) {
    final index = report.activeItems.indexWhere((item) => item.localId == id);
    if (index < 0) return 'Prestação';
    return expenseCategoryLabel(report.activeItems[index].categoryId);
  }
}

class _MissingCheck {
  const _MissingCheck(this.label, this.path);
  final String label;
  final String path;
}
