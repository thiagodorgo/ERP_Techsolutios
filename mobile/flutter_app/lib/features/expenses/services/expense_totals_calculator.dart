import '../domain/expense_models.dart';

// Corresponde ao limite de NUMERIC(20, 6) no servidor.
const expenseAmountLimitInCents = 10000000000000000;

// A coluna antiga admite seis casas decimais. Some suas unidades antes de
// conferir os centavos, pois dois itens legados podem se complementar.
final _decimalAmount = RegExp(r'^(\d+)(?:\.(\d{1,6}))?$');
final _unitsPerCent = BigInt.from(10000);

BigInt? _expenseUnits(double amount) {
  if (amount == 0) return BigInt.zero;
  final match = _decimalAmount.firstMatch(amount.toString());
  if (match == null) return null;
  final fraction = (match.group(2) ?? '').padRight(6, '0');
  return BigInt.parse('${match.group(1)}$fraction');
}

int? _wholeCents(BigInt units) {
  if (units.remainder(_unitsPerCent) != BigInt.zero) return null;
  final cents = units ~/ _unitsPerCent;
  return cents.isValidInt ? cents.toInt() : null;
}

int? expenseCents(double amount) {
  final units = _expenseUnits(amount);
  if (units == null) return null;
  final cents = _wholeCents(units);
  return cents != null && cents < expenseAmountLimitInCents ? cents : null;
}

int? expenseItemsTotalCents(Iterable<ExpenseItem> items) {
  var total = BigInt.zero;
  for (final item in items) {
    final units = _expenseUnits(item.amount);
    if (units == null) return null;
    total += units;
  }
  return _wholeCents(total);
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
    final totalCents = expenseItemsTotalCents(report.activeItems);
    // Relatórios antigos podem ter valores fracionários. Preserve-os na leitura.
    final total = totalCents != null
        ? totalCents / 100
        : report.activeItems.fold<double>(0, (sum, item) => sum + item.amount);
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
