import 'package:flutter/material.dart';

import '../../../shared/ui/mobile_kit.dart';

/// B-LEG-M02-03c — a lista de custódias do pátio que entra na vistoria sem OS.
/// Contrato `mobile_yard_processes@2026-12-11.leg-m02-03c0` (fatia 03c-0).

/// Q-03C-STATUS-PROCESSO = A (dono, 12/12): a lista mostra só custódia ativa.
const kYardListProcessStatus = 'ACTIVE_CUSTODY';

/// A situação da vistoria de ENTRADA como a tela a mostra (Q-03C-SITUACAO).
enum YardEntrySituation {
  aVistoriar,
  emAndamento,
  concluida,
  cancelada;

  String get label => switch (this) {
    YardEntrySituation.aVistoriar => 'A vistoriar',
    YardEntrySituation.emAndamento => 'Em andamento',
    YardEntrySituation.concluida => 'Concluída',
    YardEntrySituation.cancelada => 'Cancelada',
  };

  PillTone get tone => switch (this) {
    YardEntrySituation.aVistoriar => PillTone.warning,
    YardEntrySituation.emAndamento => PillTone.info,
    YardEntrySituation.concluida => PillTone.done,
    YardEntrySituation.cancelada => PillTone.neutral,
  };
}

/// O rótulo da pendência LOCAL (fila do aparelho), que vale acima do servidor.
const kYardAwaitingSendLabel = 'Aguardando envio';

YardEntrySituation situationFromStatus(String? status) => switch (status) {
  'in_progress' => YardEntrySituation.emAndamento,
  'completed' ||
  'completed_with_divergence' ||
  'pending_acknowledgement' => YardEntrySituation.concluida,
  'cancelled' => YardEntrySituation.cancelada,
  _ => YardEntrySituation.aVistoriar,
};

/// O filtro `entry_inspection_status` de cada bloco da opção C (E-EIX.2).
List<String> entryInspectionFilterFor(YardEntrySituation bloco) =>
    switch (bloco) {
      YardEntrySituation.aVistoriar => const ['none'],
      YardEntrySituation.emAndamento => const ['in_progress'],
      YardEntrySituation.concluida => const [
        'completed',
        'completed_with_divergence',
        'pending_acknowledgement',
      ],
      YardEntrySituation.cancelada => const ['cancelled'],
    };

/// Os blocos clicáveis da opção C (E-EIX.2 + E3c-M.4). "Aguardando envio" é
/// LOCAL (fila do aparelho); os outros três espelham a situação do servidor.
enum YardListBlock {
  aVistoriar,
  emAndamento,
  concluida,
  aguardandoEnvio;

  String get label => switch (this) {
    YardListBlock.aVistoriar => 'A vistoriar',
    YardListBlock.emAndamento => 'Em andamento',
    YardListBlock.concluida => 'Concluída',
    YardListBlock.aguardandoEnvio => kYardAwaitingSendLabel,
  };
}

/// A linha pertence ao bloco? "Aguardando envio" pela marca local; os demais
/// pela situação do servidor (a marca local vale acima só no RÓTULO da linha).
bool yardItemInBlock(
  YardProcessItem item,
  YardListBlock block,
) => switch (block) {
  YardListBlock.aguardandoEnvio => item.awaitingSend,
  YardListBlock.aVistoriar => item.situation == YardEntrySituation.aVistoriar,
  YardListBlock.emAndamento => item.situation == YardEntrySituation.emAndamento,
  YardListBlock.concluida => item.situation == YardEntrySituation.concluida,
};

/// Um item da lista estreita. Todo campo opcional tolera `null` (T-19).
class YardProcessItem {
  const YardProcessItem({
    required this.processId,
    this.status,
    this.vehiclePlate,
    this.vehicleInspectionType,
    this.branchId,
    this.uopId,
    this.yardId,
    this.hasServiceOrder = false,
    this.enteredAt,
    this.yardName,
    this.branchName,
    this.uopName,
    this.entryInspectionRunId,
    this.entryInspectionStatus,
    this.awaitingSend = false,
  });

  factory YardProcessItem.fromJson(Map<String, dynamic> json) =>
      YardProcessItem(
        processId: (json['process_id'] as String?) ?? '',
        status: json['status'] as String?,
        vehiclePlate: json['vehicle_plate'] as String?,
        vehicleInspectionType: json['vehicle_inspection_type'] as String?,
        branchId: json['branch_id'] as String?,
        uopId: json['uop_id'] as String?,
        yardId: json['yard_id'] as String?,
        hasServiceOrder: json['has_service_order'] as bool? ?? false,
        enteredAt: DateTime.tryParse((json['entered_at'] as String?) ?? ''),
        yardName: json['yard_name'] as String?,
        branchName: json['branch_name'] as String?,
        uopName: json['uop_name'] as String?,
        entryInspectionRunId: json['entry_inspection_run_id'] as String?,
        entryInspectionStatus: json['entry_inspection_status'] as String?,
      );

  final String processId;
  final String? status;
  final String? vehiclePlate;
  final String? vehicleInspectionType;
  final String? branchId;
  final String? uopId;
  final String? yardId;
  final bool hasServiceOrder;
  final DateTime? enteredAt;
  final String? yardName;
  final String? branchName;
  final String? uopName;
  final String? entryInspectionRunId;
  final String? entryInspectionStatus;

  /// Marca LOCAL: o processo tem ação/foto na fila deste aparelho (E3c-M.4).
  final bool awaitingSend;

  YardProcessItem copyWith({bool? awaitingSend}) => YardProcessItem(
    processId: processId,
    status: status,
    vehiclePlate: vehiclePlate,
    vehicleInspectionType: vehicleInspectionType,
    branchId: branchId,
    uopId: uopId,
    yardId: yardId,
    hasServiceOrder: hasServiceOrder,
    enteredAt: enteredAt,
    yardName: yardName,
    branchName: branchName,
    uopName: uopName,
    entryInspectionRunId: entryInspectionRunId,
    entryInspectionStatus: entryInspectionStatus,
    awaitingSend: awaitingSend ?? this.awaitingSend,
  );

  String get plateLabel => vehiclePlate ?? 'Sem placa';

  String get typeLabel => switch (vehicleInspectionType) {
    'CAR' => 'Automóvel',
    'MOTORCYCLE' => 'Motocicleta',
    'TRUCK' => 'Caminhão',
    'TRAILER' => 'Reboque',
    _ => 'Tipo não informado',
  };

  String get formLabel => switch (vehicleInspectionType) {
    'CAR' => 'formulário de carro',
    'MOTORCYCLE' => 'formulário de moto',
    'TRUCK' => 'formulário de caminhão',
    'TRAILER' => 'formulário de reboque',
    _ => 'formulário pelo tipo do veículo',
  };

  String get yardLabel => yardName ?? 'Sem cadastro';
  String get branchLabel => branchName ?? 'Sem cadastro';
  String get uopLabel => uopName ?? 'Sem cadastro';

  YardEntrySituation get situation =>
      situationFromStatus(entryInspectionStatus);

  /// A pendência do aparelho vale acima da situação do servidor (T-20); depois,
  /// onde o carro está. Só na recepção a vistoria é a situação.
  String get situationLabel {
    if (awaitingSend) return kYardAwaitingSendLabel;
    final place = _placeLabel;
    if (place == null) return situation.label;
    return situation == YardEntrySituation.emAndamento
        ? '$place · Vistoria em andamento'
        : place;
  }

  /// Nulo: na recepção, ou a lista guardada não trouxe a situação do carro.
  String? get _placeLabel => switch (status) {
    null || 'RECEPTION' => null,
    'IN_REMOVAL' => 'A caminho: registre a chegada no site',
    'ACTIVE_CUSTODY' ||
    'RELEASE_IN_PROGRESS' ||
    'AUCTION_ELIGIBLE' ||
    'AUCTION_PREP' ||
    'LOTTED' ||
    'AUCTIONED' ||
    'JUDICIAL_HOLD' => 'No pátio',
    'RELEASED_FOR_REPAIR' => 'Liberado para reparo',
    'RELEASED' => 'Liberado',
    'AUCTION_CLOSED' => 'Leilão encerrado',
    'DIRECT_RECYCLING' => 'Reciclagem direta',
    'TRANSFERRED_OUT' => 'Transferido',
    'RELEASED_BY_COURT' => 'Ordem judicial',
    'CANCELLED' => 'Anulado',
    'CLOSED' => 'Encerrado',
    _ => 'Situação no site',
  };

  PillTone get situationTone => awaitingSend ? PillTone.purple : situation.tone;

  IconData get typeIcon => switch (vehicleInspectionType) {
    'CAR' => Icons.directions_car_outlined,
    'MOTORCYCLE' => Icons.two_wheeler_outlined,
    'TRUCK' => Icons.local_shipping_outlined,
    'TRAILER' => Icons.fire_truck_outlined,
    _ => Icons.help_outline,
  };

  String enteredLabel(DateTime now) {
    final at = enteredAt;
    if (at == null) return 'Sem data de entrada';
    final local = at.toLocal();
    final hhmm =
        '${local.hour.toString().padLeft(2, '0')}:${local.minute.toString().padLeft(2, '0')}';
    final today = DateTime(now.year, now.month, now.day);
    final day = DateTime(local.year, local.month, local.day);
    if (day == today) return 'Hoje, $hhmm';
    if (day == today.subtract(const Duration(days: 1))) return 'Ontem, $hhmm';
    return '${local.day.toString().padLeft(2, '0')}/${local.month.toString().padLeft(2, '0')} $hhmm';
  }
}

/// Uma página da lista. O `total` é o do servidor (nunca soma de página).
class YardProcessPage {
  const YardProcessPage({
    required this.items,
    required this.total,
    required this.limit,
    required this.offset,
    this.localPendingProcessCount = 0,
  });

  final List<YardProcessItem> items;
  final int total;
  final int limit;
  final int offset;

  /// Processos com pendência na fila DESTE aparelho (dado local, não servidor).
  final int localPendingProcessCount;
}

/// O que as 3 aparências da lista recebem pronto do contêiner. As vistas SÓ
/// desenham: permissão, dados e ações chegam decididos (`yard_processes_screen`).
class YardProcessesViewProps {
  const YardProcessesViewProps({
    required this.items,
    required this.total,
    required this.now,
    required this.canCreate,
    required this.canCharge,
    required this.onBack,
    required this.onRefresh,
    required this.onSearch,
    required this.onToggle,
    required this.onVistoriar,
    required this.onEntryCharges,
    required this.onFilter,
    this.totals = const {},
    this.pendingCount = 0,
    this.aberta,
    this.filtro,
    this.search = '',
    this.offline = false,
    this.stale = false,
    this.localSearch = false,
    this.preparing = false,
    this.prepareError,
    this.loadedAt,
  });

  final List<YardProcessItem> items;
  final int total;
  final DateTime now;
  final bool canCreate;
  final bool canCharge;

  /// Os `total` de UMA chamada por bloco da opção C (E-EIX.2).
  final Map<YardEntrySituation, int> totals;

  /// O bloco "Aguardando envio": conta da fila do aparelho.
  final int pendingCount;

  final String? aberta;
  final String search;
  final bool offline;
  final bool stale;

  /// Sem rede, a busca roda só sobre o que está carregado (a tela diz isso).
  final bool localSearch;
  final bool preparing;
  final String? prepareError;
  final DateTime? loadedAt;

  final VoidCallback onBack;
  final VoidCallback onRefresh;
  final ValueChanged<String> onSearch;
  final ValueChanged<String> onToggle;
  final ValueChanged<String> onVistoriar;
  final ValueChanged<YardProcessItem> onEntryCharges;

  /// O bloco da opção C que está filtrando (nulo = todos). [onFilter] troca.
  final YardListBlock? filtro;
  final ValueChanged<YardListBlock> onFilter;
}
