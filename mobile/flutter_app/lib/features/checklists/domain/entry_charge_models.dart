import '../../../core/sync/sync_models.dart';

enum EntryChargeBillingMode {
  unit('UNIT', 'Unidade'),
  distance('DISTANCE', 'Distância'),
  hourly('HOURLY', 'Hora'),
  amount('AMOUNT', 'Valor');

  const EntryChargeBillingMode(this.wire, this.label);

  final String wire;
  final String label;

  static EntryChargeBillingMode? fromWire(Object? value) {
    for (final mode in values) {
      if (mode.wire == value) return mode;
    }
    return null;
  }
}

class EntryChargeOption {
  const EntryChargeOption({
    required this.serviceCatalogId,
    required this.name,
    required this.billingMode,
    this.freeAllowance,
    this.quantityCap,
  });

  factory EntryChargeOption.fromJson(Map<String, dynamic> json) {
    final id = _nonEmpty(
      json['serviceCatalogId'] ?? json['service_catalog_id'],
    );
    final name = _nonEmpty(
      json['serviceCatalogName'] ?? json['service_catalog_name'],
    );
    final mode = EntryChargeBillingMode.fromWire(
      json['billingMode'] ?? json['billing_mode'],
    );
    if (id == null || name == null || mode == null) {
      throw const FormatException('invalid_entry_charge_option');
    }
    return EntryChargeOption(
      serviceCatalogId: id,
      name: name,
      billingMode: mode,
      freeAllowance: _nonEmpty(json['freeAllowance'] ?? json['free_allowance']),
      quantityCap: _nonEmpty(json['quantityCap'] ?? json['quantity_cap']),
    );
  }

  final String serviceCatalogId;
  final String name;
  final EntryChargeBillingMode billingMode;
  final String? freeAllowance;
  final String? quantityCap;
}

class EntryChargeDraftItem {
  const EntryChargeDraftItem({
    required this.serviceCatalogId,
    required this.billingMode,
    this.informedQuantity,
    this.unitAmount,
  });

  final String serviceCatalogId;
  final EntryChargeBillingMode billingMode;
  final String? informedQuantity;
  final String? unitAmount;

  Map<String, Object?> toWire() {
    final wire = <String, Object?>{'service_catalog_id': serviceCatalogId};
    final quantity = _nonEmpty(informedQuantity);
    final amount = _nonEmpty(unitAmount);
    if (quantity != null) wire['informed_quantity'] = quantity;
    if (amount != null) wire['unit_amount'] = amount;
    // kind omitido: servidor assume ADDITIONAL
    return wire;
  }
}

bool canConfirmEntryComposition(Iterable<EntryChargeDraftItem> items) =>
    items.isNotEmpty;

class EntryChargeReceipt {
  const EntryChargeReceipt({
    required this.registered,
    required this.itemCount,
    this.createdAt,
  });

  factory EntryChargeReceipt.fromJson(Map<String, dynamic> json) =>
      EntryChargeReceipt(
        registered: json['registered'] == true,
        itemCount: (json['itemCount'] ?? json['item_count']) is num
            ? ((json['itemCount'] ?? json['item_count']) as num).toInt()
            : 0,
        createdAt: DateTime.tryParse(
          (json['createdAt'] ?? json['created_at'])?.toString() ?? '',
        ),
      );

  final bool registered;
  final int itemCount;
  final DateTime? createdAt;
}

class EntryChargeDraft {
  const EntryChargeDraft({required this.options, required this.receipt});

  final List<EntryChargeOption> options;
  final EntryChargeReceipt receipt;
}

class EntryChargeSubmitResult {
  const EntryChargeSubmitResult({
    required this.receipt,
    this.idempotentReplay = false,
  });

  final EntryChargeReceipt receipt;
  final bool idempotentReplay;
}

class EntryChargeApiException implements Exception {
  const EntryChargeApiException({
    required this.statusCode,
    required this.reason,
    required this.safeMessage,
  });

  final int? statusCode;
  final String reason;
  final String safeMessage;
}

class EntryChargeReplayOutcome {
  const EntryChargeReplayOutcome({required this.action, this.receipt});

  final SyncAction action;
  final EntryChargeReceipt? receipt;
}

String? _nonEmpty(Object? value) {
  final text = value?.toString().trim();
  return text == null || text.isEmpty ? null : text;
}
