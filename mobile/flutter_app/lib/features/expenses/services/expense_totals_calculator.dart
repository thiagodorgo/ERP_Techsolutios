import '../domain/expense_models.dart';

// Corresponde ao limite de NUMERIC(20, 6) no servidor.
const expenseAmountLimitInCents = 10000000000000000;

int? expenseCents(double amount) {
  if (!amount.isFinite ||
      amount < 0 ||
      amount >= expenseAmountLimitInCents / 100) {
    return null;
  }
  final cents = (amount * 100).round();
  return cents / 100 == amount ? cents : null;
}

int? expenseItemsTotalCents(Iterable<ExpenseItem> items) {
  var total = 0;
  for (final item in items) {
    final cents = expenseCents(item.amount);
    if (cents == null) return null;
    total += cents;
  }
  return total;
}

enum ExpenseSettlementKind { receivable, refundable, zero }

class ExpenseTotals {
  const ExpenseTotals({
    required this.total,
    required this.advance,
    required this.difference,
    required this.kind,
  });

  final double total;
  final double advance;
  final double difference;
  final ExpenseSettlementKind kind;
}

class ExpenseTotalsCalculator {
  const ExpenseTotalsCalculator();

  ExpenseTotals calculate(ExpenseReport report) {
    final totalCents = expenseItemsTotalCents(report.items);
    // Relatórios antigos podem ter valores fracionários. Preserve-os na leitura.
    final total = totalCents != null
        ? totalCents / 100
        : report.items.fold<double>(0, (sum, item) => sum + item.amount);
    final advance = report.advance?.amount ?? 0;
    final advanceCents = expenseCents(advance);
    final difference = totalCents != null && advanceCents != null
        ? (totalCents - advanceCents) / 100
        : total - advance;

    final kind = switch (difference.compareTo(0)) {
      1 => ExpenseSettlementKind.receivable,
      -1 => ExpenseSettlementKind.refundable,
      _ => ExpenseSettlementKind.zero,
    };

    return ExpenseTotals(
      total: total,
      advance: advance,
      difference: difference.abs(),
      kind: kind,
    );
  }
}
